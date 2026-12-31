// The only place that changes balances. Every change writes a ledger line in the same transaction
// (golden rules 1-3, 6-8). Callers must call lockMoney(db, userId) first, so one person's money moves one step at a time.
import { all, one, pool, tx, type Db, type Q } from './db';
import { refuse } from './errors';
import { notify } from './notify';
import { getSettings } from './settings';
import { PERIOD_SQL } from './time';

export type Category = 'FOOD' | 'BEVERAGE';
export type Amounts = Partial<Record<Category, number>>;
export type Wallet = { id: string; category: Category; period: string; allocated_paise: number; balance_paise: number; reserved_paise: number };

const CATEGORIES = ['FOOD', 'BEVERAGE'] as const;
/** v9 (HR): an item's own wallet pays first, then the other one; what is left over is the employee's own to pay. */
export function split(totals: Amounts, free: Amounts) {
  const left: Amounts = { ...free }, rest: Amounts = { ...totals }, take: Amounts = {};
  for (const own of [true, false]) for (const item of CATEGORIES) {
    const wallet: Category = own ? item : item === 'FOOD' ? 'BEVERAGE' : 'FOOD';
    const x = Math.min(rest[item] ?? 0, left[wallet] ?? 0);
    if (x > 0) { rest[item]! -= x; left[wallet]! -= x; take[wallet] = (take[wallet] ?? 0) + x; }
  }
  return { take, due: (rest.FOOD ?? 0) + (rest.BEVERAGE ?? 0), dueBev: rest.BEVERAGE ?? 0 };
}
export const lockMoney = (db: Db, userId: string) => db.query(`SELECT pg_advisory_xact_lock(hashtextextended('money:' || $1::text, 0))`, [userId]);
export const currentPeriod = async (q: Q = pool): Promise<string> => (await one(q, `SELECT ${PERIOD_SQL} AS p`)).p;

/** What this person is entitled to in a month, from their coupon plan (section 8). */
export const entitled = (q: Q, userId: string, period: string) => all<{ category: Category; amount_paise: number }>(q,
  `SELECT DISTINCT ON (category) category, amount_paise FROM plan_amounts
   WHERE from_period <= $2 AND plan_id = coalesce(
     (SELECT plan_id FROM employee_plans WHERE user_id = $1 AND from_period <= $2 ORDER BY from_period DESC LIMIT 1),
     (SELECT id FROM plans WHERE name = 'Standard'))
   ORDER BY category, from_period DESC`, [userId, period]);

export async function isReleased(q: Q, period: string) {
  if ((await getSettings(q)).release_mode === 'AUTO') return true;
  return !!(await one(q, 'SELECT 1 FROM releases WHERE period = $1', [period]));
}
const activeEmployee = (q: Q, userId: string) => one(q, `SELECT 1 FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
  WHERE u.id = $1 AND u.status = 'ACTIVE'`, [userId]);

/** The wallet row for a month, created empty if missing, and locked until the transaction ends. */
export async function walletFor(db: Db, userId: string, period: string, category: Category): Promise<Wallet> {
  await db.query(`INSERT INTO wallets (user_id, category, period, allocated_paise, balance_paise) VALUES ($1, $2, $3, 0, 0)
    ON CONFLICT (user_id, period, category) DO NOTHING`, [userId, category, period]);
  return (await one<Wallet>(db, 'SELECT * FROM wallets WHERE user_id = $1 AND period = $2 AND category = $3 FOR UPDATE', [userId, period, category]))!;
}
export const lockWallets = (db: Db, userId: string, period: string) =>
  all<Wallet>(db, 'SELECT * FROM wallets WHERE user_id = $1 AND period = $2 ORDER BY category FOR UPDATE', [userId, period]);

/** Idempotent monthly allocation: the unique index on the ledger makes a second credit impossible. */
export async function allocate(db: Db, userId: string, period: string) {
  if (!(await activeEmployee(db, userId)) || !(await isReleased(db, period))) return;
  let credited = 0;
  for (const e of await entitled(db, userId, period)) {
    if (e.amount_paise <= 0) continue;
    const w = await walletFor(db, userId, period, e.category);
    const added = await db.query(`INSERT INTO ledger (wallet_id, entry_type, amount_paise, balance_after_paise) VALUES ($1, 'ALLOCATION', $2, $3)
      ON CONFLICT (wallet_id) WHERE entry_type = 'ALLOCATION' DO NOTHING RETURNING id`, [w.id, e.amount_paise, w.balance_paise + e.amount_paise]);
    if (!added.rowCount) continue;
    await db.query('UPDATE wallets SET balance_paise = balance_paise + $2, allocated_paise = $2 WHERE id = $1', [w.id, e.amount_paise]);
    credited += e.amount_paise;
  }
  if (credited) await notify(db, [userId], { subject: 'Tokens added', message: `₹${credited / 100} of tokens for ${period} are in your wallet.`, channels: ['APP'] });
}

/** Creates this month's wallets on first use (cheap check first, lock only when something is missing). */
export async function ensureWallets(userId: string) {
  const period = await currentPeriod();
  if (!(await activeEmployee(pool, userId)) || !(await isReleased(pool, period))) return;
  const have = new Set((await all(pool, `SELECT w.category FROM wallets w JOIN ledger l ON l.wallet_id = w.id AND l.entry_type = 'ALLOCATION'
    WHERE w.user_id = $1 AND w.period = $2`, [userId, period])).map((r) => r.category));
  if ((await entitled(pool, userId, period)).some((e) => e.amount_paise > 0 && !have.has(e.category)))
    await tx(async (db) => { await lockMoney(db, userId); await allocate(db, userId, period); });
}
export async function ensureAllWallets() {
  const users = await all<{ id: string }>(pool, `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.status = 'ACTIVE'`);
  for (const u of users) await ensureWallets(u.id);
}

/** Adds `delta` to the balance and writes the ledger line. A wallet can never go below zero or below money on hold. */
async function post(db: Db, walletId: string, delta: number, type: string, orderId: string | null, actorId: string | null, reason: string | null = null) {
  const w = await one(db, 'UPDATE wallets SET balance_paise = balance_paise + $2 WHERE id = $1 AND balance_paise + $2 >= reserved_paise RETURNING balance_paise',
    [walletId, delta]);
  if (!w) throw refuse('INSUFFICIENT');
  await db.query(`INSERT INTO ledger (wallet_id, order_id, entry_type, amount_paise, balance_after_paise, actor_id, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [walletId, orderId, type, delta, w.balance_paise, actorId, reason]);
}
export const debit = (db: Db, walletId: string, paise: number, orderId: string, actorId: string | null) => post(db, walletId, -paise, 'DEBIT', orderId, actorId);

/** Reserve now, charge or release later (verbal requests and held payments). */
export async function hold(db: Db, walletId: string, orderId: string, paise: number) {
  const r = await db.query('UPDATE wallets SET reserved_paise = reserved_paise + $2 WHERE id = $1 AND balance_paise - reserved_paise >= $2', [walletId, paise]);
  if (!r.rowCount) throw refuse('INSUFFICIENT');
  await db.query('INSERT INTO holds (order_id, wallet_id, amount_paise) VALUES ($1, $2, $3)', [orderId, walletId, paise]);
}
export async function releaseHolds(db: Db, orderId: string) {
  const held = await all<{ wallet_id: string; amount_paise: number; category: Category }>(db,
    `UPDATE holds h SET released_at = now() FROM wallets w WHERE w.id = h.wallet_id AND h.order_id = $1 AND h.released_at IS NULL
     RETURNING h.wallet_id, h.amount_paise, w.category`, [orderId]);
  for (const h of held) await db.query('UPDATE wallets SET reserved_paise = reserved_paise - $2 WHERE id = $1', [h.wallet_id, h.amount_paise]);
  return held;
}
/** Releases the hold and charges the final amount (never more than was reserved). null = charge all of it. */
export async function captureHolds(db: Db, orderId: string, amounts: Amounts | null, actorId: string | null) {
  const held = await releaseHolds(db, orderId);
  for (const c of Object.keys(amounts ?? {}) as Category[])
    if ((amounts![c] ?? 0) > 0 && !held.some((h) => h.category === c)) throw refuse('OVER_RESERVE');
  for (const h of held) {
    const amount = amounts ? amounts[h.category] ?? 0 : h.amount_paise;
    if (amount < 0 || amount > h.amount_paise) throw refuse('OVER_RESERVE');
    if (amount > 0) await debit(db, h.wallet_id, amount, orderId, actorId);
  }
}

/** Net money actually taken for an order, per wallet category (debits minus refunds). */
export async function netCharged(q: Q, orderId: string): Promise<Amounts> {
  const rows = await all<{ category: Category; paise: number }>(q, `SELECT w.category, -sum(l.amount_paise)::int AS paise
    FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE l.order_id = $1 GROUP BY w.category`, [orderId]);
  return Object.fromEntries(rows.map((r) => [r.category, r.paise]));
}
/** Section 8.4: a refund returns to the month it came from; if that month has ended, to this month's wallet. */
export async function refund(db: Db, order: { id: string; user_id: string; period: string }, amounts: Amounts | null, actorId: string | null, reason: string) {
  const net = await netCharged(db, order.id);
  const period = await currentPeriod(db);
  let total = 0;
  for (const category of Object.keys(net).sort() as Category[]) {
    const amount = amounts ? amounts[category] ?? 0 : net[category]!;
    if (amount < 0 || amount > net[category]!) throw refuse('OVER_REFUND');
    if (amount === 0) continue;
    const w = await walletFor(db, order.user_id, order.period === period ? order.period : period, category);
    await post(db, w.id, amount, 'REFUND', order.id, actorId, reason);
    total += amount;
  }
  return total;
}
/** HR correction on this month's wallet: reason mandatory, ledger keeps who did it. */
export async function adjust(db: Db, userId: string, category: Category, paise: number, actorId: string, reason: string) {
  const period = await currentPeriod(db);
  await allocate(db, userId, period);
  const w = await walletFor(db, userId, period, category);
  await post(db, w.id, paise, 'ADJUSTMENT', null, actorId, reason);
}
/** "Apply now" after a plan or amount change (section 8.4): adds or removes only unused money, as a logged adjustment. */
export async function applyPlanNow(db: Db, userId: string, actorId: string, reason: string) {
  const period = await currentPeriod(db);
  await allocate(db, userId, period); // categories not yet given this month come at the new amounts
  if (!(await activeEmployee(db, userId)) || !(await isReleased(db, period))) return;
  const want = Object.fromEntries((await entitled(db, userId, period)).map((e) => [e.category, e.amount_paise]));
  for (const w of await lockWallets(db, userId, period)) {
    const had = (await one(db, `SELECT coalesce(sum(amount_paise), 0)::int AS n FROM ledger WHERE wallet_id = $1
      AND (entry_type = 'ALLOCATION' OR (entry_type = 'ADJUSTMENT' AND reason LIKE 'Plan change:%'))`, [w.id]))!.n;
    const diff = (want[w.category] ?? 0) - had;
    const change = diff > 0 ? diff : -Math.min(-diff, w.balance_paise - w.reserved_paise);
    if (change) await post(db, w.id, change, 'ADJUSTMENT', null, actorId, `Plan change: ${reason}`);
  }
}
/** Month lock: unused money is written off as LAPSE, so balances still equal the ledger. */
export async function lapse(db: Db, period: string, actorId: string) {
  const wallets = await all<Wallet>(db, 'SELECT * FROM wallets WHERE period = $1 AND balance_paise > 0 ORDER BY user_id, category FOR UPDATE', [period]);
  for (const w of wallets) {
    if (w.reserved_paise > 0) throw refuse('OPEN_ITEMS');
    await post(db, w.id, -w.balance_paise, 'LAPSE', null, actorId, `Unused in ${period}`);
  }
  return wallets.length;
}
