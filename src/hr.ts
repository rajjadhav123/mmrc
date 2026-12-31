// Sections 17-19 and 27: dashboard, reviews, disputes, plans, month close, vendors, reports, settings, audit, health.
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from './audit';
import { endSessions, me, requireAuth, requireRole } from './auth';
import { config } from './config';
import { all, one, pool, tx } from './db';
import { HttpError, notFound, refuse } from './errors';
import { exportReport } from './export';
import { id } from './employee';
import { balanceMismatches } from './jobs';
import { applyPlanNow, currentPeriod, ensureAllWallets, isReleased, lapse, lockMoney } from './money';
import { mailConfigured, notify } from './notify';
import { cards, reviewDecision } from './orders';
import { REPORTS } from './reports';
import { decideDispute, sendStuckToHr } from './requests';
import { getSettings, saveSetting, SETTINGS, type SettingKey } from './settings';
import { istDate, nextPeriod } from './time';
import { activateContract, closeContract, createContract, newQr, openItems, qrSvg, qrUrl, scheduleSwitch } from './vendor';

export const hrRoutes = Router();
const hr = [requireAuth, requireRole('ADMIN')] as const;
const read = [requireAuth, requireRole('ADMIN', 'AUDITOR')] as const;
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const format = z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json');
const OPEN_ORDER = `('PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED')`;

hrRoutes.get('/api/admin/dashboard', ...read, async (_req, res) => {
  const period = await currentPeriod();
  const s = await getSettings();
  const [money, today, pending, contracts, outbox, jobs, admins, mismatched] = await Promise.all([
    one(pool, `SELECT coalesce(sum(l.amount_paise) FILTER (WHERE l.entry_type IN ('ALLOCATION','ADJUSTMENT','CARRY')), 0)::int AS issued,
      coalesce(-sum(l.amount_paise) FILTER (WHERE l.entry_type IN ('DEBIT','REFUND')), 0)::int AS used,
      (SELECT coalesce(sum(balance_paise), 0)::int FROM wallets WHERE period = $1) AS remaining
      FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE w.period = $1`, [period]),
    one(pool, `SELECT count(*)::int AS orders, coalesce(sum((SELECT -sum(amount_paise) FROM ledger WHERE order_id = o.id)), 0)::int AS value
      FROM orders o WHERE o.created_at >= date_trunc('day', now(), 'Asia/Kolkata')`),
    one(pool, `SELECT (SELECT count(*)::int FROM orders WHERE status = 'UNDER_REVIEW') AS reviews, (SELECT count(*)::int FROM disputes WHERE status = 'OPEN') AS disputes,
      (SELECT count(*)::int FROM items WHERE approval = 'PENDING' OR pending_price_paise IS NOT NULL) AS items`),
    all(pool, `SELECT v.name, c.status, c.ends_at FROM contracts c JOIN vendors v ON v.id = c.vendor_id WHERE c.status <> 'CLOSED'`),
    one(pool, `SELECT count(*) FILTER (WHERE channel = 'EMAIL' AND sent_at IS NULL AND created_at < now() - interval '10 minutes')::int AS stuck FROM notifications WHERE sent_at IS NULL`),
    one(pool, `SELECT count(*)::int AS failed FROM jobs WHERE done_at IS NULL AND attempts > 0`),
    one(pool, `SELECT count(DISTINCT u.id)::int AS n FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'ADMIN' WHERE u.status = 'ACTIVE'`),
    balanceMismatches(),
  ]);
  const alerts: { text: string; link: string }[] = [];
  const add = (text: string, link: string) => alerts.push({ text, link });
  if (mismatched.length) add(`${mismatched.length} wallet balance(s) do not match the ledger. Stop and investigate.`, '/admin/health');
  if (!contracts.some((c) => ['ACTIVE', 'CLOSING'].includes(c.status) && c.ends_at > new Date())) add('No vendor is live: nobody can pay. Add or extend a vendor.', '/admin/vendors');
  for (const c of contracts) if (c.ends_at.getTime() - Date.now() < 30 * 86_400_000) add(`${c.name}: contract ends ${istDate(c.ends_at)}.`, '/admin/vendors');
  if (!(await isReleased(pool, period))) add(`Tokens for ${period} are not released yet.`, '/admin/coupons');
  if (await one(pool, `SELECT 1 FROM payment_qrs WHERE status = 'PENDING' LIMIT 1`)) add('A canteen payment QR is waiting for your approval.', '/admin/vendors');
  if (!mailConfigured()) add('Email is not set up: reminders are waiting and nothing is auto-approved.', '/admin/health');
  if (outbox.stuck && mailConfigured()) add(`${outbox.stuck} email(s) could not be sent yet.`, '/admin/health');
  if (jobs.failed) add(jobs.failed === 1 ? 'A scheduled job is failing.' : `${jobs.failed} scheduled jobs are failing.`, '/admin/health');
  if (admins.n < 2) add('Add a second HR admin (the plan needs at least two).', '/admin/settings');
  const disk = await statfs(config.dataDir).catch(() => statfs('.'));
  if (disk.bavail * disk.bsize < 2e9) add('Less than 2 GB of disk space is free on the server.', '/admin/health');
  if (!s.meal_hours.LUNCH) add('Serving hours are not set: meals can be ordered at any time.', '/admin/settings');
  res.json({ period, money, today, pending, alerts });
});

// ---- held and flagged payments ----
hrRoutes.get('/api/admin/reviews', ...hr, async (_req, res) => {
  const rows = await cards(pool, `WHERE o.status = 'UNDER_REVIEW' ORDER BY o.created_at`, []);
  const flags = await all(pool, 'SELECT order_id, measure, value FROM order_flags WHERE order_id = ANY($1::bigint[])', [rows.map((r) => r.id)]);
  res.json(rows.map((r) => ({ ...r, flags: flags.filter((f) => f.order_id === r.id) })));
});
hrRoutes.post('/api/admin/reviews/:id/:decision', ...hr, async (req, res) => {
  const decision = z.enum(['approve', 'reject']).parse(req.params.decision);
  const { note } = z.object({ note: z.string().trim().max(200).default('') }).parse(req.body ?? {});
  await tx((db) => reviewDecision(db, id.parse(req.params.id), me(res).id, decision === 'approve', note || (decision === 'approve' ? 'Approved by HR' : 'Not approved by HR')));
  res.json({ ok: true });
});

hrRoutes.get('/api/admin/disputes', ...hr, async (_req, res) => {
  res.json(await all(pool, `SELECT d.id, d.reason, d.created_at, r.name AS raised_by, o.id AS order_id, o.txn_id, o.status, o.channel, o.total_paise, o.due_paise AS due, o.helper_name, o.note,
      o.created_at AS ordered_at, o.paid_at, o.delivered_at, (SELECT min(sent_at) FROM notifications n WHERE n.order_id = o.id AND n.channel = 'EMAIL') AS emailed_at,
      u.name, u.emp_code, v.name AS vendor,
      (SELECT json_agg(json_build_object('name', item_name, 'qty', qty, 'proposed', proposed_qty, 'price', unit_price_paise, 'category', category) ORDER BY id) FROM order_items WHERE order_id = o.id) AS items,
      (SELECT json_object_agg(category, paise) FROM (SELECT w.category, -sum(l.amount_paise)::int AS paise FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE l.order_id = o.id GROUP BY 1) x) AS charged,
      (SELECT json_object_agg(category, paise) FROM (SELECT w.category, sum(h.amount_paise)::int AS paise FROM holds h JOIN wallets w ON w.id = h.wallet_id WHERE h.order_id = o.id AND h.released_at IS NULL GROUP BY 1) x) AS held
    FROM disputes d JOIN orders o ON o.id = d.order_id JOIN users u ON u.id = o.user_id JOIN users r ON r.id = d.raised_by
    JOIN contracts c ON c.id = o.contract_id JOIN vendors v ON v.id = c.vendor_id WHERE d.status = 'OPEN' ORDER BY d.created_at`));
});
hrRoutes.post('/api/admin/disputes/:id/decide', ...hr, async (req, res) => {
  const amount = z.number().int().min(0).max(1_000_000).optional();
  const b = z.object({ food: amount, beverage: amount, due: amount, reason: z.string().trim().min(3, 'Give a reason').max(300) }).parse(req.body);
  await decideDispute(id.parse(req.params.id), me(res).id, { ...(b.food !== undefined && { FOOD: b.food }), ...(b.beverage !== undefined && { BEVERAGE: b.beverage }) }, b.reason, b.due);
  res.json({ ok: true });
});

hrRoutes.get('/api/admin/stuck-requests', ...hr, async (_req, res) => {
  const s = await getSettings();
  res.json(await cards(pool, `WHERE o.channel = 'VERBAL' AND o.status = 'PENDING' AND o.created_at <= now() - make_interval(hours => $1) ORDER BY o.created_at`, [s.request_auto_hours]));
});
hrRoutes.post('/api/admin/stuck-requests/:id', ...hr, async (req, res) => {
  await sendStuckToHr(id.parse(req.params.id), me(res).id);
  res.json({ ok: true });
});

// ---- coupon plans and monthly release (section 8.4) ----
hrRoutes.get('/api/admin/plans', ...hr, async (_req, res) => {
  const period = await currentPeriod();
  const at = (p: string) => all(pool, `SELECT DISTINCT ON (plan_id, category) plan_id, category, amount_paise FROM plan_amounts WHERE from_period <= $1 ORDER BY plan_id, category, from_period DESC`, [p]);
  const [plans, now, next, people] = await Promise.all([all(pool, 'SELECT id, name FROM plans ORDER BY id'), at(period), at(nextPeriod(period)),
    all(pool, `SELECT coalesce((SELECT plan_id FROM employee_plans e WHERE e.user_id = u.id AND e.from_period <= $1 ORDER BY from_period DESC LIMIT 1), (SELECT id FROM plans WHERE name = 'Standard')) AS plan_id, count(*)::int AS n
      FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.status = 'ACTIVE' GROUP BY 1`, [period])]);
  const amounts = (rows: typeof now, plan: string) => Object.fromEntries(rows.filter((r) => r.plan_id === plan).map((r) => [r.category, r.amount_paise]));
  res.json({ period, next: nextPeriod(period), plans: plans.map((p) => ({ ...p, now: amounts(now, p.id), upcoming: amounts(next, p.id), people: people.find((x) => x.plan_id === p.id)?.n ?? 0 })) });
});
hrRoutes.post('/api/admin/plans/:id/amounts', ...hr, async (req, res) => {
  const planId = id.parse(req.params.id);
  const paise = z.number().int().min(0).max(1_000_000);
  const b = z.object({ food: paise, beverage: paise, applyNow: z.boolean().default(false), reason: z.string().trim().max(200).default('') }).parse(req.body);
  if (b.applyNow && !b.reason) throw new HttpError(400, 'REASON_REQUIRED');
  const plan = await one(pool, 'SELECT id, name FROM plans WHERE id = $1', [planId]);
  if (!plan) throw notFound();
  if (plan.name === 'Sodexo / Pluxee' && b.food > 0) throw refuse('SODEXO_NO_FOOD'); // G4: Sodexo holders get only tea/coffee
  const period = await currentPeriod();
  await tx(async (db) => {
    for (const from of b.applyNow ? [period, nextPeriod(period)] : [nextPeriod(period)])
      for (const [category, amount] of [['FOOD', b.food], ['BEVERAGE', b.beverage]] as const)
        await db.query(`INSERT INTO plan_amounts (plan_id, category, from_period, amount_paise) VALUES ($1, $2, $3, $4)
          ON CONFLICT (plan_id, category, from_period) DO UPDATE SET amount_paise = EXCLUDED.amount_paise`, [planId, category, from, amount]);
    await audit(db, me(res).id, 'PLAN_AMOUNTS', 'plan', planId, undefined, b);
  });
  if (b.applyNow) {
    const users = await all(pool, `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.status = 'ACTIVE' AND u.id <> $3
      AND coalesce((SELECT plan_id FROM employee_plans e WHERE e.user_id = u.id AND e.from_period <= $1 ORDER BY from_period DESC LIMIT 1), (SELECT id FROM plans WHERE name = 'Standard')) = $2`, [period, planId, me(res).id]);
    for (const u of users) await tx(async (db) => { await lockMoney(db, u.id); await applyPlanNow(db, u.id, me(res).id, b.reason); });
  }
  res.json({ ok: true });
});

hrRoutes.get('/api/admin/releases', ...hr, async (_req, res) => {
  const period = await currentPeriod();
  const preview = await one(pool, `WITH emp AS (SELECT u.id, coalesce((SELECT plan_id FROM employee_plans e WHERE e.user_id = u.id AND e.from_period <= $1 ORDER BY from_period DESC LIMIT 1),
        (SELECT id FROM plans WHERE name = 'Standard')) AS plan_id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.status = 'ACTIVE'),
      amt AS (SELECT DISTINCT ON (plan_id, category) plan_id, category, amount_paise FROM plan_amounts WHERE from_period <= $1 ORDER BY plan_id, category, from_period DESC)
    SELECT count(DISTINCT emp.id)::int AS people, coalesce(sum(amount_paise) FILTER (WHERE category = 'FOOD'), 0)::int AS food,
      coalesce(sum(amount_paise) FILTER (WHERE category = 'BEVERAGE'), 0)::int AS beverage FROM emp JOIN amt USING (plan_id)`, [period]);
  const row = await one(pool, `SELECT r.mode, r.released_at, u.name AS by FROM releases r LEFT JOIN users u ON u.id = r.released_by WHERE r.period = $1`, [period]);
  res.json({ period, mode: (await getSettings()).release_mode, released: await isReleased(pool, period), record: row ?? null, preview });
});
/** Manual mode: HR presses Release. Pressing twice can never credit twice. */
hrRoutes.post('/api/admin/releases', ...hr, async (_req, res) => {
  const period = await currentPeriod();
  const first = await tx(async (db) => {
    const r = await db.query(`INSERT INTO releases (period, mode, released_by) VALUES ($1, 'MANUAL', $2) ON CONFLICT (period) DO NOTHING`, [period, me(res).id]);
    if (r.rowCount) await audit(db, me(res).id, 'RELEASE', 'period', period);
    return !!r.rowCount;
  });
  await ensureAllWallets();
  res.json({ ok: true, already: !first });
});

// ---- month close and lock (section 19) ----
async function openCount(period: string) {
  return (await one(pool, `SELECT (SELECT count(*) FROM orders WHERE period = $1 AND status IN ${OPEN_ORDER})::int
    + (SELECT count(*) FROM disputes d JOIN orders o ON o.id = d.order_id WHERE o.period = $1 AND d.status = 'OPEN' AND o.status NOT IN ${OPEN_ORDER})::int AS n`, [period])).n as number;
}
hrRoutes.get('/api/admin/months', ...read, async (_req, res) => {
  const current = await currentPeriod();
  const rows = await all(pool, `SELECT p.period, c.closed_at, c.locked_at FROM (SELECT DISTINCT period FROM wallets UNION SELECT $1) p LEFT JOIN month_closures c ON c.period = p.period
    ORDER BY p.period DESC LIMIT 12`, [current]);
  res.json(await Promise.all(rows.map(async (r) => ({ ...r, ended: r.period < current, open: await openCount(r.period) }))));
});
hrRoutes.post('/api/admin/month-close', ...hr, async (req, res) => {
  const { period } = z.object({ period: month }).parse(req.body);
  if (period >= (await currentPeriod())) throw refuse('MONTH_NOT_OVER');
  const open = await openCount(period);
  if (open) throw refuse('OPEN_ITEMS', { open });
  await tx(async (db) => {
    await db.query('INSERT INTO month_closures (period, closed_at, closed_by) VALUES ($1, now(), $2) ON CONFLICT (period) DO NOTHING', [period, me(res).id]);
    await audit(db, me(res).id, 'MONTH_CLOSE', 'period', period);
  });
  res.json({ ok: true });
});
hrRoutes.post('/api/admin/month-lock', ...hr, async (req, res) => {
  const { period } = z.object({ period: month }).parse(req.body);
  if (await openCount(period)) throw refuse('OPEN_ITEMS');
  const lapsed = await tx(async (db) => {
    const r = await db.query('UPDATE month_closures SET locked_at = now(), locked_by = $2 WHERE period = $1 AND locked_at IS NULL', [period, me(res).id]);
    if (!r.rowCount) throw refuse((await one(db, 'SELECT 1 FROM month_closures WHERE period = $1', [period])) ? 'ALREADY_LOCKED' : 'NOT_CLOSED');
    const n = await lapse(db, period, me(res).id);
    await audit(db, me(res).id, 'MONTH_LOCK', 'period', period, undefined, { wallets: n });
    return n;
  });
  res.json({ ok: true, lapsed });
});

// ---- vendors, contracts and QR codes (section 18) ----
hrRoutes.get('/api/admin/vendors', ...hr, async (_req, res) => {
  res.json(await all(pool, `SELECT v.id, v.name, v.contact, v.phone, v.email,
      (SELECT string_agg(u.username, ', ') FROM vendor_users vu JOIN users u ON u.id = vu.user_id WHERE vu.vendor_id = v.id) AS login,
      (SELECT bool_or(u.status = 'ACTIVE') FROM vendor_users vu JOIN users u ON u.id = vu.user_id WHERE vu.vendor_id = v.id) AS "loginActive",
      (SELECT json_agg(json_build_object('id', u.id::text, 'userId', u.username) ORDER BY u.id) FROM vendor_users vu JOIN users u ON u.id = vu.user_id WHERE vu.vendor_id = v.id) AS logins,
      c.id AS "contractId", c.status, c.starts_at AS "startsAt", c.ends_at AS "endsAt", q.counter_code AS code
    FROM vendors v LEFT JOIN LATERAL (SELECT * FROM contracts WHERE vendor_id = v.id AND status <> 'CLOSED' ORDER BY (status = 'SCHEDULED'), id DESC LIMIT 1) c ON true
    LEFT JOIN qr_codes q ON q.contract_id = c.id AND q.revoked_at IS NULL ORDER BY (c.status IS NULL), v.name`));
});
/** Immediate switch: this vendor goes live now; the old QR stops in the same step. */
hrRoutes.post('/api/admin/vendors/:id/go-live', ...hr, async (req, res) => {
  const vendorId = id.parse(req.params.id);
  const code = await tx(async (db) => {
    let c = await one(db, `SELECT id FROM contracts WHERE vendor_id = $1 AND status IN ('SCHEDULED','DRAFT') ORDER BY id DESC LIMIT 1`, [vendorId]);
    if (!c) {
      if (await one(db, `SELECT 1 FROM contracts WHERE vendor_id = $1 AND status IN ('ACTIVE','CLOSING') AND now() < ends_at`, [vendorId])) throw refuse('ALREADY_LIVE');
      c = { id: await createContract(db, vendorId, new Date(), new Date(Date.now() + 365 * 86_400_000)) };
    }
    await activateContract(db, c.id, me(res).id);
    return (await one(db, 'SELECT counter_code FROM qr_codes WHERE contract_id = $1 AND revoked_at IS NULL', [c.id])).counter_code;
  });
  res.json({ code });
});
hrRoutes.post('/api/admin/vendors/:id/schedule', ...hr, async (req, res) => {
  const b = z.object({ startsAt: z.coerce.date(), endsAt: z.coerce.date() }).parse(req.body);
  const contractId = await tx((db) => scheduleSwitch(db, id.parse(req.params.id), b.startsAt, b.endsAt, me(res).id));
  res.status(201).json({ contractId });
});
hrRoutes.get('/api/admin/contracts/:id/open', ...hr, async (req, res) => { res.json(await openItems(pool, id.parse(req.params.id))); });
hrRoutes.get('/api/admin/contracts/:id/poster', ...hr, async (req, res) => {
  const c = await one(pool, `SELECT v.name AS vendor, k.name AS canteen, q.token, q.counter_code AS code FROM contracts c JOIN vendors v ON v.id = c.vendor_id
    JOIN canteens k ON k.id = c.canteen_id JOIN qr_codes q ON q.contract_id = c.id AND q.revoked_at IS NULL WHERE c.id = $1`, [id.parse(req.params.id)]);
  if (!c) throw notFound();
  const url = qrUrl(c.token);
  res.json({ vendor: c.vendor, canteen: c.canteen, code: c.code, url, svg: await qrSvg(url) });
});
hrRoutes.post('/api/admin/contracts/:id/:action', ...hr, async (req, res) => {
  const contractId = id.parse(req.params.id);
  const action = z.enum(['extend', 'closing', 'suspend', 'resume', 'end', 'qr', 'cancel']).parse(req.params.action);
  const b = z.object({ endsAt: z.coerce.date().optional(), reason: z.string().trim().max(200).optional() }).parse(req.body ?? {});
  await tx(async (db) => {
    const c = await one(db, 'SELECT status, starts_at, ends_at, canteen_id FROM contracts WHERE id = $1 FOR UPDATE', [contractId]);
    if (!c) throw notFound();
    if (c.status === 'CLOSED') throw refuse('CONTRACT_CLOSED'); // closed is final
    const need = (...s: string[]) => { if (!s.includes(c.status)) throw refuse('WRONG_STATE'); };
    const set = (status: string) => db.query('UPDATE contracts SET status = $2 WHERE id = $1', [contractId, status]);
    if (action === 'extend') {
      if (!b.endsAt || b.endsAt <= new Date() || b.endsAt <= c.starts_at) throw refuse('BAD_DATES');
      await db.query('UPDATE contracts SET ends_at = $2 WHERE id = $1', [contractId, b.endsAt]); // same QR keeps working
    }
    if (action === 'closing') { need('ACTIVE'); await set('CLOSING'); }
    if (action === 'suspend') { need('ACTIVE', 'CLOSING'); await set('SUSPENDED'); }
    if (action === 'resume') { need('SUSPENDED', 'CLOSING'); await set('ACTIVE'); }
    if (action === 'qr') await newQr(db, contractId);
    if (action === 'end') { if (!b.reason) throw new HttpError(400, 'REASON_REQUIRED'); await closeContract(db, contractId, me(res).id, true); }
    if (action === 'cancel') { // a scheduled switch that will not happen
      need('SCHEDULED', 'DRAFT');
      await db.query('UPDATE qr_codes SET revoked_at = now() WHERE contract_id = $1 AND revoked_at IS NULL', [contractId]);
      await db.query(`UPDATE contracts SET status = 'CLOSED', closed_at = now() WHERE id = $1`, [contractId]);
      await db.query(`UPDATE contracts SET status = 'ACTIVE' WHERE canteen_id = $1 AND status = 'CLOSING'`, [c.canteen_id]);
    }
    await audit(db, me(res).id, `CONTRACT_${action.toUpperCase()}`, 'contract', contractId, { status: c.status, endsAt: c.ends_at }, b);
  });
  res.json({ ok: true });
});
/** After the last settlement: the old vendor's logins are switched off (records are kept). */
hrRoutes.post('/api/admin/vendors/:id/:login', ...hr, async (req, res) => {
  const vendorId = id.parse(req.params.id);
  const enable = z.enum(['disable-login', 'enable-login']).parse(req.params.login) === 'enable-login';
  await tx(async (db) => {
    if (!enable) {
      if (await one(db, `SELECT 1 FROM contracts WHERE vendor_id = $1 AND status <> 'CLOSED'`, [vendorId])) throw refuse('CONTRACT_OPEN');
      if (await one(db, `SELECT 1 FROM disputes d JOIN orders o ON o.id = d.order_id JOIN contracts c ON c.id = o.contract_id WHERE c.vendor_id = $1 AND d.status = 'OPEN'`, [vendorId])) throw refuse('OPEN_ITEMS');
    }
    const staff = await all(db, 'SELECT user_id FROM vendor_users WHERE vendor_id = $1', [vendorId]);
    if (!staff.length) throw notFound();
    for (const s of staff) {
      await db.query('UPDATE users SET status = $2 WHERE id = $1', [s.user_id, enable ? 'ACTIVE' : 'INACTIVE']);
      if (!enable) await endSessions(db, s.user_id, 'VENDOR_CLOSED');
    }
    await audit(db, me(res).id, enable ? 'VENDOR_LOGIN_ON' : 'VENDOR_LOGIN_OFF', 'vendor', vendorId);
  });
  res.json({ ok: true });
});

hrRoutes.get('/api/admin/reports/:name', ...read, async (req, res) => {
  const q = z.object({ period: month.optional(), format }).parse(req.query);
  const build = REPORTS[z.string().parse(req.params.name)];
  if (!build) throw notFound();
  await exportReport(res, q.format, await build(q.period || (await currentPeriod())));
});

// ---- settings, limits and holidays (golden rule 13) ----
hrRoutes.get('/api/admin/settings', ...hr, async (_req, res) => {
  const values = await getSettings();
  res.json(Object.entries(SETTINGS).map(([key, s]) => ({ key, label: s.label, value: values[key as SettingKey], def: s.def })));
});
hrRoutes.put('/api/admin/settings', ...hr, async (req, res) => {
  const b = z.object({ key: z.enum(Object.keys(SETTINGS) as [SettingKey, ...SettingKey[]]), value: z.unknown() }).parse(req.body);
  await tx(async (db) => {
    const before = (await getSettings(db))[b.key];
    const after = await saveSetting(db, b.key, b.value, me(res).id);
    await audit(db, me(res).id, 'SETTING', 'setting', b.key, before, after);
  });
  if (b.key === 'release_mode' && b.value === 'AUTO') await ensureAllWallets();
  res.json({ ok: true });
});
hrRoutes.get('/api/admin/risk-rules', ...hr, async (_req, res) => { res.json(await all(pool, 'SELECT id, measure, channel, at_least, action, active FROM risk_rules ORDER BY measure, channel, at_least')); });
hrRoutes.put('/api/admin/risk-rules', ...hr, async (req, res) => {
  const b = z.object({ id: id.optional(), measure: z.enum(['BEV_ORDER', 'BEV_30MIN', 'BEV_DAY', 'BEV_CUPS']), channel: z.enum(['ANY', 'COUNTER', 'CABIN', 'PICKUP', 'VERBAL']),
    atLeast: z.number().int().positive(), action: z.enum(['FLAG', 'REVIEW', 'BLOCK']), active: z.boolean() }).parse(req.body);
  await tx(async (db) => {
    const before = b.id ? await one(db, 'SELECT * FROM risk_rules WHERE id = $1', [b.id]) : undefined;
    if (b.id && !before) throw notFound();
    const p = [b.measure, b.channel, b.atLeast, b.action, b.active];
    const r = b.id ? await one(db, 'UPDATE risk_rules SET measure = $1, channel = $2, at_least = $3, action = $4, active = $5 WHERE id = $6 RETURNING id', [...p, b.id])
      : await one(db, 'INSERT INTO risk_rules (measure, channel, at_least, action, active) VALUES ($1, $2, $3, $4, $5) RETURNING id', p);
    await audit(db, me(res).id, 'RISK_RULE', 'risk_rule', r.id, before, b);
  });
  res.json({ ok: true });
});
hrRoutes.get('/api/admin/holidays', ...hr, async (_req, res) => { res.json(await all(pool, `SELECT to_char(day, 'YYYY-MM-DD') AS day, name FROM holidays WHERE day >= current_date - 60 ORDER BY day`)); });
hrRoutes.post('/api/admin/holidays', ...hr, async (req, res) => {
  const b = z.object({ day: z.iso.date(), name: z.string().trim().min(1).max(80) }).parse(req.body);
  await tx(async (db) => {
    await db.query('INSERT INTO holidays (day, name) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET name = $2', [b.day, b.name]);
    await audit(db, me(res).id, 'HOLIDAY', 'holiday', b.day, undefined, b);
  });
  res.status(201).json({ ok: true });
});
hrRoutes.delete('/api/admin/holidays/:day', ...hr, async (req, res) => {
  const day = z.iso.date().parse(req.params.day);
  await tx(async (db) => { await db.query('DELETE FROM holidays WHERE day = $1', [day]); await audit(db, me(res).id, 'HOLIDAY_REMOVED', 'holiday', day); });
  res.json({ ok: true });
});

hrRoutes.get('/api/admin/audit', ...read, async (req, res) => {
  const q = z.object({ q: z.string().max(60).optional(), from: z.iso.date().optional(), format }).parse(req.query);
  const rows = await all(pool, `SELECT to_char(a.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon YYYY HH24:MI:SS') AS "when", coalesce(u.name, 'System') AS who, a.action, a.entity, a.entity_id AS id,
      coalesce(a.before_json::text, '') AS before, coalesce(a.after_json::text, '') AS after FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
    WHERE ($1::text IS NULL OR a.action ILIKE $1 OR u.name ILIKE $1 OR a.entity ILIKE $1) AND ($2::date IS NULL OR a.created_at >= $2::date) ORDER BY a.id DESC LIMIT 1000`,
    [q.q ? `%${q.q}%` : null, q.from ?? null]);
  await exportReport(res, q.format, { title: 'Audit log', tables: [{ name: 'Audit', rows, columns: [{ key: 'when', label: 'When' }, { key: 'who', label: 'Who' }, { key: 'action', label: 'Action' },
    { key: 'entity', label: 'Record' }, { key: 'id', label: 'ID' }, { key: 'before', label: 'Before', wide: true }, { key: 'after', label: 'After', wide: true }] }] });
});

hrRoutes.get('/api/admin/health', ...read, async (_req, res) => {
  const [jobs, mail, failing, mismatches] = await Promise.all([
    one(pool, `SELECT max(done_at) FILTER (WHERE job_type = 'backup') AS "lastBackup", max(done_at) FILTER (WHERE job_type = 'balance_check') AS "lastBalanceCheck" FROM jobs`),
    one(pool, `SELECT max(sent_at) FILTER (WHERE channel = 'EMAIL') AS "lastEmail", count(*) FILTER (WHERE sent_at IS NULL AND channel <> 'APP')::int AS waiting,
      count(*) FILTER (WHERE sent_at IS NULL AND ((channel = 'PUSH' AND attempts >= 10) OR (channel = 'EMAIL' AND created_at < now() - interval '30 days')))::int AS "gaveUp" FROM notifications`),
    all(pool, `SELECT job_type AS job, ref_key AS ref, attempts, last_error AS error FROM jobs WHERE done_at IS NULL AND attempts > 0 ORDER BY id DESC LIMIT 20`),
    balanceMismatches(),
  ]);
  const disk = await statfs(config.dataDir).catch(() => statfs('.'));
  res.json({ database: true, ...jobs, ...mail, failingJobs: failing, mismatches, mailConfigured: mailConfigured(), backupConfigured: !!config.backupDir,
    pushConfigured: !!config.vapid, microsoftSignIn: !!config.entra, diskFreeGb: Math.round((disk.bavail * disk.bsize) / 1e9),
    certExpires: config.tls ? new X509Certificate(readFileSync(config.tls.cert)).validTo : null, node: process.version });
});
