// Section 16: everything the counter does. A caterer only ever sees their own vendor's data, never balances.
import { createHash } from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { Router } from 'express';
import { z } from 'zod';
import { checkPin, me, requireAuth, requireRole } from './auth';
import { menuFor, vendorCounter } from './counter';
import { all, one, pool, tx } from './db';
import { HttpError, refuse } from './errors';
import { cart, id, recordAttempt, requestKey } from './employee';
import { exportReport } from './export';
import { currentPeriod, ensureWallets } from './money';
import { cabinStep, card, cards, createOrder, serve, vendorOf, voidPayment } from './orders';
import { PAYS } from './due-sql';
import { settlement } from './reports';
import { catererRequest, createRequest, CAN_NOTIFY } from './requests';
import { getSettings } from './settings';
import { istDate, istTime } from './time';
import { qrSvg, qrUrl } from './vendor';

export const caterer = Router();
const cat = [requireAuth, requireRole('CATERER')] as const;
const OPEN_REQUESTS = `('PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED','UNDER_REVIEW')`;
const myOrders = 'c.vendor_id = $1';

caterer.get('/api/vendor/counter', ...cat, async (_req, res) => {
  const vendorId = await vendorOf(pool, me(res).id);
  const counter = await vendorCounter(pool, vendorId);
  const s = await getSettings();
  const today = `date_trunc('day', now(), 'Asia/Kolkata')`;
  const [waiting, done, queue, requests, menu, next] = await Promise.all([
    cards(pool, `WHERE ${myOrders} AND o.channel = 'COUNTER' AND o.status IN ('PAID','UNDER_REVIEW') AND o.served_at IS NULL AND o.created_at >= ${today} ORDER BY o.created_at`, [vendorId]),
    cards(pool, `WHERE ${myOrders} AND o.channel = 'COUNTER' AND (o.served_at IS NOT NULL OR o.status NOT IN ('PAID','UNDER_REVIEW')) AND o.created_at >= ${today} ORDER BY o.updated_at DESC LIMIT 20`, [vendorId]),
    cards(pool, `WHERE ${myOrders} AND o.channel IN ('CABIN','PICKUP') AND o.status IN ('PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','UNDER_REVIEW') ORDER BY o.created_at`, [vendorId]),
    cards(pool, `WHERE ${myOrders} AND o.channel = 'VERBAL' AND o.status IN ${OPEN_REQUESTS} ORDER BY o.created_at DESC`, [vendorId]),
    one(pool, `SELECT 1 FROM menu_entries m JOIN items i ON i.id = m.item_id WHERE i.vendor_id = $1 AND m.menu_date = (now() AT TIME ZONE 'Asia/Kolkata')::date AND m.available LIMIT 1`, [vendorId]),
    one(pool, `SELECT status FROM contracts WHERE vendor_id = $1 ORDER BY (status <> 'CLOSED') DESC, id DESC LIMIT 1`, [vendorId]),
  ]);
  res.json({ code: counter?.code ?? null, contractStatus: next?.status ?? null, orders: [...waiting, ...done], queue, requests,
    menuPublished: !!menu, menuDue: istTime() >= s.menu_reminder_time, cardExpiryMinutes: s.card_expiry_minutes });
});

caterer.post('/api/vendor/orders/:id/:step', ...cat, async (req, res) => {
  const orderId = id.parse(req.params.id);
  const step = z.enum(['served', 'void', 'accept', 'ready', 'out', 'deliver', 'reject']).parse(req.params.step);
  const b = z.object({ reason: z.string().trim().max(200).optional(), code: z.string().max(4).optional() }).parse(req.body ?? {});
  if (step === 'served') await serve(orderId, me(res).id);
  else if (step === 'void') { if (!b.reason) throw new HttpError(400, 'REASON_REQUIRED'); await voidPayment(orderId, me(res).id, b.reason); }
  else await cabinStep(orderId, me(res).id, step, b);
  res.json({ ok: true });
});

caterer.get('/api/vendor/employees', ...cat, async (req, res) => {
  const q = z.string().trim().min(2).max(60).parse(req.query.q);
  await vendorOf(pool, me(res).id);
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  res.json(await all(pool, `SELECT u.id, u.name, u.emp_code, u.department, u.designation, u.cabin, ${CAN_NOTIFY} AS "canNotify",
      u.allow_verbal AS "allowVerbal", coalesce(u.away_until > now(), false) AS away, u.listed_helpers_only AS "listedOnly",
      array(SELECT name FROM helpers h WHERE h.user_id = u.id AND h.active ORDER BY h.id) AS helpers
    FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
    WHERE u.status = 'ACTIVE' AND (u.name ILIKE $1 OR u.emp_code ILIKE $1) ORDER BY u.name LIMIT 10`, [like]));
});

/** Today's menu with what this employee's plan allows (never their balance). */
caterer.get('/api/vendor/employees/:id/menu', ...cat, async (req, res) => {
  const userId = id.parse(req.params.id);
  const counter = await vendorCounter(pool, await vendorOf(pool, me(res).id));
  if (!counter) throw refuse('NO_VENDOR');
  await ensureWallets(userId);
  res.json({ items: await menuFor(pool, counter.vendor_id, await getSettings()) });
});

caterer.post('/api/vendor/requests', ...cat, async (req, res) => {
  const b = cart.extend({ userId: id, helperName: z.string().trim().min(1).max(60) }).parse(req.body);
  const key = requestKey.parse(req.get('idempotency-key'));
  try {
    const r = await createRequest(me(res).id, { ...b, key });
    res.status(201).json(await card(pool, r.id));
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) await recordAttempt(b.userId, me(res).id, e);
    throw e;
  }
});
caterer.post('/api/vendor/requests/:id/:action', ...cat, async (req, res) => {
  const action = z.enum(['cancel', 'accept', 'escalate']).parse(req.params.action);
  const { note } = z.object({ note: z.string().trim().max(300).default('') }).parse(req.body ?? {});
  await catererRequest(id.parse(req.params.id), me(res).id, action, note);
  res.json({ ok: true });
});

// ---- Café Card (section 13.2 B) ----
export const cardHash = (token: string) => createHash('sha256').update(token).digest('hex');
async function cardUser(raw: string) {
  const token = raw.trim().replace(/^MMRC-CARD:/i, '');
  const u = await one(pool, `SELECT u.id, u.name, u.emp_code, u.status, c.revoked_at FROM cafe_cards c JOIN users u ON u.id = c.user_id WHERE c.token_hash = $1`, [cardHash(token)]);
  if (!u) throw refuse('BAD_CARD');
  if (u.revoked_at) throw refuse('CARD_BLOCKED');
  if (u.status !== 'ACTIVE') throw refuse('NOT_ACTIVE');
  return u as { id: string; name: string; emp_code: string };
}
const cardLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'RATE_LIMITED' } });

caterer.post('/api/vendor/card/lookup', ...cat, cardLimit, async (req, res) => {
  const { card: raw } = z.object({ card: z.string().max(200) }).parse(req.body);
  const u = await cardUser(raw);
  const counter = await vendorCounter(pool, await vendorOf(pool, me(res).id));
  if (!counter) throw refuse('NO_VENDOR');
  await ensureWallets(u.id);
  res.json({ name: u.name, empCode: u.emp_code, items: await menuFor(pool, counter.vendor_id, await getSettings()) });
});

caterer.post('/api/vendor/card/pay', ...cat, cardLimit, async (req, res) => {
  const b = cart.extend({ card: z.string().max(200), pin: z.string().regex(/^\d{4}$/) }).parse(req.body);
  const key = requestKey.parse(req.get('idempotency-key'));
  const staff = me(res).id;
  const u = await cardUser(b.card);
  const prior = await one(pool, 'SELECT id, user_id FROM orders WHERE created_by = $1 AND idempotency_key = $2', [staff, key]);
  if (prior) { // a second tap: show the first payment, do not charge again
    if (prior.user_id !== u.id) throw refuse('KEY_REUSED');
    return res.status(201).json({ order: await card(pool, prior.id), balances: [], seconds: 0 });
  }
  const counter = await vendorCounter(pool, await vendorOf(pool, staff));
  if (!counter) throw refuse('NO_VENDOR');
  await checkPin(u.id, b.pin);
  let orderId: string;
  try {
    orderId = (await tx((db) => createOrder(db, { userId: u.id, createdBy: staff, key, channel: 'COUNTER', method: 'CARD',
      items: b.items, expectedTotalPaise: b.expectedTotalPaise, expectedDuePaise: b.expectedDuePaise, shownType: b.shownType }, counter))).id;
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) await recordAttempt(u.id, staff, e);
    throw e;
  }
  const { card_balance_seconds: seconds } = await getSettings();
  const balances = seconds ? await all(pool, `SELECT category, balance_paise - reserved_paise AS available FROM wallets WHERE user_id = $1 AND period = $2 ORDER BY category DESC`,
    [u.id, await currentPeriod()]) : [];
  res.status(201).json({ order: await card(pool, orderId), balances, seconds });
});

caterer.get('/api/vendor/qr', ...cat, async (_req, res) => {
  const counter = await vendorCounter(pool, await vendorOf(pool, me(res).id));
  if (!counter) return res.json({ code: null });
  const url = qrUrl(counter.token);
  res.json({ vendor: counter.vendor, canteen: counter.canteen, code: counter.code, url, svg: await qrSvg(url) });
});

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
caterer.get('/api/vendor/history', ...cat, async (req, res) => {
  const q = z.object({ from: day.optional(), to: day.optional(), q: z.string().max(60).optional(), status: z.string().max(20).optional(),
    channel: z.enum(['COUNTER', 'CABIN', 'PICKUP', 'VERBAL']).optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const vendorId = await vendorOf(pool, me(res).id);
  const from = q.from || `${istDate().slice(0, 7)}-01`;
  const to = q.to || istDate();
  const rows = await all(pool, `SELECT to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') AS "when", o.txn_id AS txn, o.token_no AS token,
      u.name, u.emp_code AS code, initcap(o.channel) AS type, i.items, o.total_paise AS amount,
      (SELECT coalesce(-sum(amount_paise), 0)::int FROM ledger WHERE order_id = o.id) AS taken, ${PAYS} AS own, initcap(replace(o.status, '_', ' ')) AS status
    FROM orders o JOIN contracts c ON c.id = o.contract_id JOIN users u ON u.id = o.user_id
    CROSS JOIN LATERAL (SELECT string_agg(qty || ' × ' || item_name, ', ' ORDER BY id) AS items FROM order_items WHERE order_id = o.id) i
    WHERE c.vendor_id = $1 AND (o.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $2 AND $3
      AND ($4::text IS NULL OR u.name ILIKE $4 OR u.emp_code ILIKE $4 OR o.txn_id ILIKE $4 OR i.items ILIKE $4 OR (o.total_paise / 100)::text = $7)
      AND ($5::text IS NULL OR o.status = $5) AND ($6::text IS NULL OR o.channel = $6)
    ORDER BY o.created_at DESC LIMIT 2000`,
    [vendorId, from, to, q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null, q.status || null, q.channel ?? null, q.q ?? null]);
  await exportReport(res, q.format, { title: `Sales history ${from} to ${to}`, tables: [{ name: 'History', rows, columns: [
    { key: 'when', label: 'Date' }, { key: 'txn', label: 'Transaction' }, { key: 'token', label: 'Token' }, { key: 'name', label: 'Employee' }, { key: 'code', label: 'Code' },
    { key: 'type', label: 'Type' }, { key: 'items', label: 'Items', wide: true }, { key: 'amount', label: 'Amount', money: true }, { key: 'taken', label: 'From tokens', money: true }, { key: 'own', label: 'Employee pays', money: true }, { key: 'status', label: 'Status' }] }] });
});

caterer.get('/api/vendor/dashboard', ...cat, async (_req, res) => {
  const v = await vendorOf(pool, me(res).id);
  // sales: tokens charged minus refunds (ledger), plus what employees pay themselves, by the day the order was placed
  const PAID = `WITH p AS (SELECT o.id, o.created_at AT TIME ZONE 'Asia/Kolkata' AS t, (SELECT coalesce(-sum(amount_paise), 0)::int FROM ledger l WHERE l.order_id = o.id) + ${PAYS} AS net
    FROM orders o JOIN contracts c ON c.id = o.contract_id WHERE c.vendor_id = $1 AND o.created_at > now() - interval '62 days')`;
  const now = `(now() AT TIME ZONE 'Asia/Kolkata')`;
  const [sales, items, split, hours, daily, weekdays, open] = await Promise.all([
    one(pool, `${PAID} SELECT coalesce(sum(net) FILTER (WHERE t::date = ${now}::date), 0)::int AS today, coalesce(sum(net) FILTER (WHERE t > ${now}::date - 6), 0)::int AS week,
      coalesce(sum(net) FILTER (WHERE date_trunc('month', t) = date_trunc('month', ${now})), 0)::int AS month FROM p`, [v]),
    all(pool, `${PAID} SELECT i.item_name AS label, sum(coalesce(i.proposed_qty, i.qty))::int AS value FROM p JOIN order_items i ON i.order_id = p.id
      WHERE p.net > 0 AND date_trunc('month', p.t) = date_trunc('month', ${now}) GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, [v]),
    // by what was sold, not by which wallet paid: either wallet can now pay for either
    all(pool, `${PAID} SELECT CASE i.category WHEN 'FOOD' THEN 'Food' ELSE 'Tea/coffee' END AS label, sum(coalesce(i.proposed_qty, i.qty) * i.unit_price_paise)::int AS value FROM p
      JOIN order_items i ON i.order_id = p.id WHERE p.net > 0 AND date_trunc('month', p.t) = date_trunc('month', ${now}) GROUP BY 1 ORDER BY 1`, [v]),
    all(pool, `${PAID} SELECT to_char(t, 'HH24') AS label, count(*)::int AS value FROM p WHERE net > 0 AND t > ${now} - interval '30 days' GROUP BY 1 ORDER BY 1`, [v]),
    all(pool, `${PAID} SELECT to_char(d, 'DD Mon') AS label, coalesce(sum(p.net), 0)::int AS value FROM generate_series(${now}::date - 13, ${now}::date, interval '1 day') d
      LEFT JOIN p ON p.t::date = d::date GROUP BY d ORDER BY d`, [v]),
    all(pool, `${PAID} SELECT to_char(t::date, 'Dy') AS label, round(count(*)::numeric / greatest(count(DISTINCT t::date), 1), 1)::float AS value FROM p
      WHERE net > 0 GROUP BY 1, extract(isodow FROM t::date) ORDER BY extract(isodow FROM t::date)`, [v]),
    one(pool, `SELECT count(*) FILTER (WHERE o.status IN ('PENDING','CHANGE_PROPOSED','REJECT_PROPOSED'))::int AS requests,
      (SELECT count(*)::int FROM disputes d JOIN orders o2 ON o2.id = d.order_id JOIN contracts c2 ON c2.id = o2.contract_id WHERE d.status = 'OPEN' AND c2.vendor_id = $1) AS disputes
      FROM orders o JOIN contracts c ON c.id = o.contract_id WHERE c.vendor_id = $1`, [v]),
  ]);
  res.json({ sales, items, split, hours, daily, weekdays, open });
});

caterer.get('/api/vendor/settlement', ...cat, async (req, res) => {
  const q = z.object({ period: z.string().regex(/^\d{4}-\d{2}$/).optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  await exportReport(res, q.format, await settlement(q.period || (await currentPeriod()), await vendorOf(pool, me(res).id)));
});

