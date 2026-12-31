import { Router } from 'express';
import { z } from 'zod';
import { checkPin, me, requireAuth, requireRole } from './auth';
import { config } from './config';
import { OWED, PAYS } from './due-sql';
import { findCounter, mainCounter, menuFor, type Counter } from './counter';
import { all, one, pool, tx } from './db';
import { HttpError, notFound, refuse } from './errors';
import { stream } from './events';
import { currentPeriod, ensureWallets, entitled, isReleased } from './money';
import { cancelOrder, createOrder, ownCards } from './orders';
import { approveRequest, changeRequest, raiseDispute, rejectRequest } from './requests';
import { exportReport } from './export';
import { getSettings } from './settings';
import { istDate, nextPeriod } from './time';

export const employee = Router();
const emp = [requireAuth, requireRole('EMPLOYEE')] as const;
export const id = z.string().regex(/^\d{1,18}$/);
export const cart = z.object({
  items: z.array(z.object({ id, qty: z.number().int().min(1).max(100) })).min(1).max(30),
  expectedTotalPaise: z.number().int().positive(),
  shownType: z.enum(['FOOD', 'BEVERAGE', 'MIXED']),
  expectedDuePaise: z.number().int().min(0).default(0), // what the person agreed to pay from their own money
});
export const requestKey = z.string().min(8).max(100);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const pinRule = z.string().regex(/^\d{4}$/);

export const recordAttempt = (userId: string, createdBy: string, e: HttpError) =>
  pool.query('INSERT INTO payment_attempts (user_id, reason_code, detail, created_by) VALUES ($1, $2, $3, $4)',
    [userId, e.code, e.detail ? JSON.stringify(e.detail) : null, createdBy]);

employee.get(['/api/events', '/api/vendor/stream'], requireAuth, stream);

employee.get('/api/wallets', ...emp, async (_req, res) => {
  const u = me(res);
  await ensureWallets(u.id);
  const period = await currentPeriod();
  const rows = await all(pool, `SELECT category, balance_paise - reserved_paise AS available, reserved_paise AS reserved, allocated_paise AS allocated
    FROM wallets WHERE user_id = $1 AND period = $2 ORDER BY category DESC`, [u.id, period]);
  const plan = (await entitled(pool, u.id, period)).filter((e) => e.amount_paise > 0).map((e) => e.category);
  const reset = `${nextPeriod(period)}-01`;
  const own = await one(pool, `SELECT coalesce(sum(${OWED}), 0)::int AS outstanding, coalesce(sum(${OWED}) FILTER (WHERE o.due_claim_at IS NOT NULL), 0)::int AS waiting
    FROM orders o WHERE o.user_id = $1 AND o.due_paise > 0`, [u.id]);
  res.json({ ...own, period, resetOn: reset, daysLeft: Math.round((Date.parse(reset) - Date.parse(istDate())) / 86_400_000),
    released: await isReleased(pool, period), plan, wallets: rows });
});

async function menu(counter: Counter, userId: string) {
  await ensureWallets(userId);
  return { code: counter.code, vendor: counter.vendor, canteen: counter.canteen, items: await menuFor(pool, counter.vendor_id, await getSettings()) };
}
employee.get(['/api/counters/by-code/:code', '/api/counters/:code'], ...emp, async (req, res) => {
  res.json(await menu(await findCounter(pool, { code: z.string().max(12).parse(req.params.code) }), me(res).id));
});
employee.get('/api/qr/:token', ...emp, async (req, res) => {
  res.json(await menu(await findCounter(pool, { token: z.string().max(100).parse(req.params.token) }), me(res).id));
});
employee.get(['/api/menu/today', '/api/menu'], ...emp, async (_req, res) => {
  res.json(await menu(await mainCounter(pool), me(res).id));
});

const newOrder = cart.extend({
  channel: z.enum(['COUNTER', 'CABIN', 'PICKUP']).default('COUNTER'),
  code: z.string().max(12).optional(), qr: z.string().max(100).optional(), pin: pinRule,
  cabin: z.string().trim().max(40).optional(), floor: z.string().trim().max(40).optional(),
});
const receipt = async (orderId: string) => (await ownCards(pool, 'WHERE o.id = $1', [orderId]))[0];

employee.post('/api/orders', ...emp, async (req, res) => {
  const u = me(res);
  const b = newOrder.parse(req.body);
  const key = requestKey.parse(req.get('idempotency-key'));
  const prior = await one(pool, 'SELECT id, channel, user_id FROM orders WHERE created_by = $1 AND idempotency_key = $2', [u.id, key]);
  if (prior) { // the same request again (network drop): show the first result, never charge twice
    if (prior.user_id !== u.id || prior.channel !== b.channel) throw refuse('KEY_REUSED');
    return res.status(201).json(await receipt(prior.id));
  }
  if (b.channel === 'CABIN' && !b.cabin) throw new HttpError(400, 'CABIN_REQUIRED');
  const counter = b.channel === 'COUNTER' ? await findCounter(pool, b.qr ? { token: b.qr } : { code: b.code }) : await mainCounter(pool);
  await checkPin(u.id, b.pin);
  let orderId: string;
  try {
    orderId = (await tx((db) => createOrder(db, { userId: u.id, createdBy: u.id, key, channel: b.channel, method: 'PHONE',
      items: b.items, expectedTotalPaise: b.expectedTotalPaise, expectedDuePaise: b.expectedDuePaise, shownType: b.shownType, cabin: b.cabin, floor: b.floor }, counter))).id;
  } catch (e) {
    if (e instanceof HttpError && e.status === 409) await recordAttempt(u.id, u.id, e);
    throw e;
  }
  if (b.channel === 'CABIN') await pool.query('UPDATE users SET cabin = $2, floor = coalesce($3, floor) WHERE id = $1', [u.id, b.cabin, b.floor || null]);
  res.status(201).json(await receipt(orderId));
});

employee.get('/api/orders', ...emp, async (req, res) => {
  const q = z.object({ period: month.optional(), category: z.enum(['FOOD', 'BEVERAGE']).optional(),
    channel: z.enum(['COUNTER', 'CABIN', 'PICKUP', 'VERBAL', 'REFUND']).optional(), open: z.literal('1').optional() }).parse(req.query);
  res.json(await ownCards(pool, `WHERE o.user_id = $1 AND ($2::text IS NULL OR o.period = $2)
    AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND x.category = $3))
    AND ($4::text IS NULL OR o.channel = $4 OR ($4 = 'REFUND' AND EXISTS (SELECT 1 FROM ledger r WHERE r.order_id = o.id AND r.entry_type = 'REFUND')))
    AND ($5::text IS NULL OR o.status IN ('PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','UNDER_REVIEW'))
    ORDER BY o.created_at DESC LIMIT 200`, [me(res).id, q.period ?? null, q.category ?? null, q.channel ?? null, q.open ?? null]));
});

employee.get('/api/orders/latest', ...emp, async (_req, res) => {
  const minutes = (await getSettings()).card_expiry_minutes;
  const [c] = await ownCards(pool, `WHERE o.user_id = $1 AND o.channel = 'COUNTER' AND o.created_at > now() - make_interval(mins => $2)
    ORDER BY o.created_at DESC LIMIT 1`, [me(res).id, minutes]);
  res.json(c ?? null);
});

employee.get('/api/orders/by-key/:key', ...emp, async (req, res) => {
  const [c] = await ownCards(pool, 'WHERE o.created_by = $1 AND o.idempotency_key = $2 AND o.user_id = $1', [me(res).id, requestKey.parse(req.params.key)]);
  if (!c) throw notFound();
  res.json(c);
});

employee.get('/api/orders/:id', ...emp, async (req, res) => {
  const [c] = await ownCards(pool, 'WHERE o.id = $1 AND o.user_id = $2', [id.parse(req.params.id), me(res).id]);
  if (!c) throw notFound();
  res.json(c);
});

employee.post('/api/orders/:id/cancel', ...emp, async (req, res) => {
  await cancelOrder(id.parse(req.params.id), me(res).id);
  res.json({ ok: true });
});
employee.post('/api/orders/:id/dispute', ...emp, async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  await raiseDispute(id.parse(req.params.id), me(res).id, reason);
  res.status(201).json({ ok: true });
});

employee.get('/api/requests', ...emp, async (_req, res) => {
  res.json(await ownCards(pool, `WHERE o.user_id = $1 AND o.channel = 'VERBAL'
    AND o.status IN ('PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED','UNDER_REVIEW') ORDER BY o.created_at DESC`, [me(res).id]));
});
employee.post('/api/requests/:id/approve', ...emp, async (req, res) => {
  const { pin } = z.object({ pin: pinRule }).parse(req.body);
  await checkPin(me(res).id, pin);
  await approveRequest(id.parse(req.params.id), me(res).id);
  res.json({ ok: true });
});
employee.post('/api/requests/:id/change', ...emp, async (req, res) => {
  const { lines } = z.object({ lines: z.array(z.object({ id, qty: z.number().int().min(0).max(100) })).min(1).max(30) }).parse(req.body);
  await changeRequest(id.parse(req.params.id), me(res).id, lines);
  res.json({ ok: true });
});
employee.post('/api/requests/:id/reject', ...emp, async (req, res) => {
  const { reason } = z.object({ reason: z.string().trim().max(500).default('') }).parse(req.body);
  await rejectRequest(id.parse(req.params.id), me(res).id, reason);
  res.json({ ok: true });
});

employee.get('/api/statement', ...emp, async (req, res) => {
  const q = z.object({ period: month.optional(), format: z.enum(['json', 'csv', 'pdf', 'xlsx']).default('json') }).parse(req.query);
  const period = q.period ?? (await currentPeriod());
  const rows = await all(pool, `SELECT to_char(l.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') AS "when", o.txn_id AS txn,
      CASE w.category WHEN 'FOOD' THEN 'Food' ELSE 'Tea/coffee' END AS wallet, initcap(l.entry_type) AS type,
      coalesce((SELECT string_agg(qty || ' × ' || item_name, ', ') FROM order_items WHERE order_id = o.id), l.reason, '') AS details,
      l.amount_paise AS amount, l.balance_after_paise AS balance
    FROM ledger l JOIN wallets w ON w.id = l.wallet_id LEFT JOIN orders o ON o.id = l.order_id
    WHERE w.user_id = $1 AND w.period = $2 ORDER BY l.id`, [me(res).id, period]);
  // v9: the person's own money never touches a wallet, so it has its own table
  const own = await all(pool, `SELECT to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') AS "when", o.txn_id AS txn,
      (SELECT string_agg(qty || ' × ' || item_name, ', ') FROM order_items WHERE order_id = o.id) AS details, ${PAYS} AS amount, ${OWED} AS owed
    FROM orders o WHERE o.user_id = $1 AND o.period = $2 AND (o.due_paise > 0 OR o.due_paid_paise > 0) ORDER BY o.id`, [me(res).id, period]);
  await exportReport(res, q.format, { title: `Statement ${period} - ${me(res).name}`, tables: [{ name: 'Statement', rows, columns: [
    { key: 'when', label: 'Date' }, { key: 'txn', label: 'Transaction' }, { key: 'wallet', label: 'Wallet' }, { key: 'type', label: 'Type' },
    { key: 'details', label: 'Details', wide: true }, { key: 'amount', label: 'Amount (Rs)', money: true }, { key: 'balance', label: 'Balance (Rs)', money: true }] },
    ...(own.length ? [{ name: 'Your own money (paid to the canteen)', rows: own, columns: [
      { key: 'when', label: 'Date' }, { key: 'txn', label: 'Transaction' }, { key: 'details', label: 'Details', wide: true },
      { key: 'amount', label: 'Your share (Rs)', money: true }, { key: 'owed', label: 'Still to pay (Rs)', money: true }] }] : [])] });
});

employee.get('/api/me/profile', ...emp, async (_req, res) => {
  res.json(await one(pool, `SELECT name, emp_code, email, designation, department, cabin, floor, mobile, language, allow_verbal AS "allowVerbal",
    listed_helpers_only AS "listedHelpersOnly", CASE WHEN away_until > now() THEN to_char(away_until AT TIME ZONE 'Asia/Kolkata' - interval '1 second', 'YYYY-MM-DD') END AS "awayUntil"
    FROM users WHERE id = $1`, [me(res).id]));
});
employee.put('/api/me/profile', ...emp, async (req, res) => {
  const text = z.string().trim().max(40).optional();
  const b = z.object({ cabin: text, floor: text, mobile: z.string().trim().regex(/^$|^[0-9+ -]{8,15}$/, 'Enter a phone number').optional(),
    language: z.enum(['en', 'hi', 'mr']).optional(), allowVerbal: z.boolean().optional(), listedHelpersOnly: z.boolean().optional(),
    awayUntil: z.union([z.iso.date(), z.literal('')]).nullish() }).parse(req.body);
  await pool.query(`UPDATE users SET cabin = coalesce($2, cabin), floor = coalesce($3, floor), mobile = coalesce($4, mobile),
    language = coalesce($5, language), allow_verbal = coalesce($6, allow_verbal), listed_helpers_only = coalesce($7, listed_helpers_only),
    away_until = CASE WHEN $8::text IS NULL THEN away_until WHEN $8 = '' THEN NULL ELSE (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') END WHERE id = $1`,
    [me(res).id, b.cabin ?? null, b.floor ?? null, b.mobile ?? null, b.language ?? null, b.allowVerbal ?? null, b.listedHelpersOnly ?? null, b.awayUntil ?? null]);
  res.json({ ok: true });
});

employee.get('/api/me/helpers', ...emp, async (_req, res) => {
  res.json(await all(pool, `SELECT h.name, u.emp_code AS "empCode" FROM helpers h LEFT JOIN users u ON u.id = h.helper_user_id
    WHERE h.user_id = $1 AND h.active ORDER BY h.id`, [me(res).id]));
});
employee.put('/api/me/helpers', ...emp, async (req, res) => {
  const { helpers } = z.object({ helpers: z.array(z.object({ name: z.string().trim().min(1).max(60), empCode: z.string().trim().max(30).optional() })).max(3) }).parse(req.body);
  await tx(async (db) => {
    await db.query('DELETE FROM helpers WHERE user_id = $1', [me(res).id]);
    for (const h of helpers) await db.query(`INSERT INTO helpers (user_id, name, helper_user_id) VALUES ($1, $2,
      (SELECT id FROM users WHERE lower(emp_code) = lower($3)))`, [me(res).id, h.name, h.empCode || null]);
  });
  res.json({ ok: true });
});

employee.get('/api/notifications', requireAuth, async (_req, res) => {
  const items = await all(pool, `SELECT id, subject, message, link, created_at, read_at IS NULL AS unread FROM notifications
    WHERE user_id = $1 AND channel = 'APP' ORDER BY id DESC LIMIT 30`, [me(res).id]);
  res.json({ unread: items.filter((i) => i.unread).length, items });
});
employee.post('/api/notifications/read', requireAuth, async (_req, res) => {
  await pool.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND channel = 'APP' AND read_at IS NULL`, [me(res).id]);
  res.json({ ok: true });
});

// only real browser push services, so a saved "subscription" cannot make the server call internal addresses
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$/;
employee.get('/api/push/key', requireAuth, (_req, res) => { res.json({ key: config.vapid?.publicKey ?? null }); });
employee.post('/api/push/subscribe', requireAuth, async (req, res) => {
  const s = z.object({ endpoint: z.url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }).parse(req.body);
  const url = new URL(s.endpoint);
  if (url.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname)) throw refuse('BAD_PUSH_SERVICE');
  await pool.query(`INSERT INTO push_subscriptions (user_id, endpoint, subscription) VALUES ($1, $2, $3)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, subscription = $3`, [me(res).id, s.endpoint, JSON.stringify(s)]);
  res.status(201).json({ ok: true });
});
