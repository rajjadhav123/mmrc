// Sections 11, 12, 16 and 24: placing orders and moving them between states. Every money step is one transaction.
import { randomInt } from 'node:crypto';
import { audit } from './audit';
import { priceItems, type Counter, type Line } from './counter';
import { afterCommit, all, one, pool, tx, type Db, type Q } from './db';
import { forbidden, notFound, refuse } from './errors';
import { publish } from './events';
import { allocate, captureHolds, currentPeriod, debit, hold, isReleased, lockMoney, lockWallets, refund, releaseHolds, split, type Amounts, type Category } from './money';
import { OWED, PAYS, TO_RETURN } from './due-sql';
import { notify, notifyAdmins } from './notify';
import { after, schedule } from './queue';
import { riskCheck } from './risk';
import { getSettings, type Settings } from './settings';
import { istDate } from './time';

export type Basket = Category | 'MIXED';
export type Cart = { items: { id: string; qty: number }[]; expectedTotalPaise: number; shownType: Basket; expectedDuePaise?: number };
export type Channel = 'COUNTER' | 'CABIN' | 'PICKUP' | 'VERBAL';
type NewOrder = Cart & {
  userId: string; createdBy: string; key: string; channel: Channel; method: 'PHONE' | 'CARD' | 'CATERER';
  cabin?: string | null; floor?: string | null; helperName?: string | null;
  check?: (totalPaise: number) => Promise<void>; // extra rules (verbal requests), run while the money is locked
};
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;
export const itemText = (lines: { name: string; qty: number }[]) => lines.map((l) => `${l.qty} × ${l.name}`).join(', ');
/** What happened to the money when an order is undone. */
export const backText = (back: number, o: { due_paise: number; due_paid_paise: number }) =>
  `${back || !o.due_paise ? `${rupees(back)} is back in your wallet.` : 'Nothing was taken from your wallet.'}${
    o.due_paid_paise ? ` The canteen must return the ${rupees(o.due_paid_paise)} you paid it.` : o.due_paise ? ` You do not have to pay the canteen ${rupees(o.due_paise)}.` : ''}`;

/** Sends a live update to the employee and the vendor's counter screens after the change is saved. */
export function live(db: Db, userId: string, contractId: string) {
  afterCommit(db, async () => {
    const staff = await all<{ user_id: string }>(pool, 'SELECT vu.user_id FROM vendor_users vu JOIN contracts c ON c.vendor_id = vu.vendor_id WHERE c.id = $1', [contractId]);
    publish([userId, ...staff.map((s) => s.user_id)], 'ORDER');
  });
}

export async function createOrder(db: Db, o: NewOrder, counter: Counter): Promise<{ id: string; replay: boolean }> {
  // lock order: contract first, then the person's money, so a vendor switch-over cannot deadlock a payment
  const contract = await one(db, `SELECT id, vendor_id, status FROM contracts WHERE id = $1 AND status IN ('ACTIVE','CLOSING')
    AND now() >= starts_at AND now() < ends_at FOR SHARE`, [counter.contract_id]);
  await lockMoney(db, o.userId); // this person's payments now wait in line
  const old = await one(db, 'SELECT id, user_id, channel FROM orders WHERE created_by = $1 AND idempotency_key = $2', [o.createdBy, o.key]);
  if (old) {
    if (old.user_id !== o.userId || old.channel !== o.channel) throw refuse('KEY_REUSED');
    return { id: old.id, replay: true }; // same request sent again: charged once
  }
  if (!contract) throw refuse('VENDOR_GONE');
  if (o.channel === 'VERBAL' && contract.status === 'CLOSING') throw refuse('CLOSING');
  if (!(await one(db, `SELECT 1 FROM users WHERE id = $1 AND status = 'ACTIVE'`, [o.userId]))) throw forbidden('NOT_ACTIVE');
  const period = await currentPeriod(db);
  const s = await getSettings(db);
  const lines = await priceItems(db, contract.vendor_id, o.items, s);
  const totals: Amounts = {};
  for (const l of lines) totals[l.category] = (totals[l.category] ?? 0) + l.unit_price_paise * l.qty;
  const categories = (Object.keys(totals) as Category[]).sort();
  const total = categories.reduce((a, c) => a + totals[c]!, 0);
  const basket: Basket = categories.length > 1 ? 'MIXED' : categories[0];
  if (total !== o.expectedTotalPaise) throw refuse('PRICE_CHANGED', { total });
  if (basket !== o.shownType) throw refuse('CATEGORY_MISMATCH', { basket });
  let wallets = await lockWallets(db, o.userId, period);
  if ((['FOOD', 'BEVERAGE'] as const).some((c) => !wallets.some((w) => w.category === c && w.allocated_paise > 0))) {
    await allocate(db, o.userId, period); // first use this month
    wallets = await lockWallets(db, o.userId, period);
  }
  await o.check?.(total);
  // v9: the item's own wallet, then the other wallet, then the person's own money
  const { take, due, dueBev } = split(totals, Object.fromEntries(wallets.map((w) => [w.category, w.balance_paise - w.reserved_paise])));
  if (due) {
    if (!(await isReleased(db, period))) throw refuse('NOT_RELEASED'); // HR's delay must not become a personal debt
    if (o.channel === 'VERBAL') throw refuse('INSUFFICIENT', { short: due }); // nobody else can put a debt in your name
    if (due > (o.expectedDuePaise ?? 0)) throw refuse('DUE_CHANGED', { due }); // never owe without agreeing to the amount
    if (s.due_limit_paise) {
      const owed: number = (await one(db, `SELECT coalesce(sum(${OWED}), 0)::int AS n FROM orders o WHERE o.user_id = $1 AND o.due_paise > 0`, [o.userId])).n;
      if (owed + due > s.due_limit_paise) throw refuse('DUE_LIMIT', { limit: s.due_limit_paise, owed });
    }
  }
  const tokenBev = (totals.BEVERAGE ?? 0) - dueBev;
  const risk = await riskCheck(db, o.userId, o.channel, tokenBev,
    tokenBev ? lines.filter((l) => l.category === 'BEVERAGE').reduce((n, l) => n + l.qty, 0) : 0);
  if (risk.action === 'BLOCK') {
    const hit = risk.hits.find((h) => h.action === 'BLOCK')!;
    throw refuse('LIMIT_BLOCKED', { measure: hit.measure, atLeast: hit.at_least });
  }
  const review = risk.action === 'REVIEW';
  const status = review ? 'UNDER_REVIEW' : o.channel === 'VERBAL' ? 'PENDING' : o.channel === 'COUNTER' ? 'PAID' : 'PLACED';
  const pickup = o.channel === 'PICKUP' ? String(randomInt(10_000)).padStart(4, '0') : null;
  const id: string = (await one(db, `INSERT INTO orders (token_no, user_id, contract_id, basket_type, status, flagged, total_paise, period,
      created_by, idempotency_key, channel, method, cabin, floor, pickup_code, helper_name, paid_at, due_paise, due_bev_paise)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, CASE WHEN $5 IN ('PAID','PLACED') THEN now() END,$17,$18) RETURNING id`,
    [0, o.userId, contract.id, basket, status, risk.hits.length > 0, total, period, o.createdBy, o.key, o.channel, o.method,
      o.cabin ?? null, o.floor ?? null, pickup, o.helperName ?? null, due, dueBev])).id;
  for (const l of lines) await db.query('INSERT INTO order_items (order_id, item_id, item_name, category, unit_price_paise, qty, meal_slot) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [id, l.item_id, l.name, l.category, l.unit_price_paise, l.qty, l.meal_slot]);
  for (const w of wallets) {
    const paise = take[w.category];
    if (!paise) continue;
    if (status === 'UNDER_REVIEW' || status === 'PENDING') await hold(db, w.id, id, paise);
    else await debit(db, w.id, paise, id, o.createdBy);
  }
  for (const h of risk.hits) await db.query('INSERT INTO order_flags (order_id, measure, value) VALUES ($1, $2, $3)', [id, h.measure, h.value]);
  await announce(db, id, status, o.userId, lines, total, s, due);
  if (status === 'PAID' || status === 'PLACED') {
    const staff = (await all<{ user_id: string }>(db, 'SELECT user_id FROM vendor_users WHERE vendor_id = $1', [contract.vendor_id])).map((r) => r.user_id);
    await notify(db, staff, { subject: status === 'PAID' ? 'New payment' : 'New order', message: `${itemText(lines)} (${rupees(total)})${due ? `: collect ${rupees(due)}` : ''}`, orderId: id, link: '/counter', channels: ['PUSH'] });
  }
  if (status !== 'UNDER_REVIEW' && risk.hits.length) await notifyAdmins(db, { subject: 'Large tea/coffee payment', message: `${itemText(lines)} (${rupees(total)}) was flagged.`, orderId: id, link: '/admin/reviews', channels: ['APP'] });
  // the daily token number last: its counter row is shared by everyone paying now, so hold it briefly
  await db.query(`WITH n AS (INSERT INTO token_counters (contract_id, day, last_no) VALUES ($1, (now() AT TIME ZONE 'Asia/Kolkata')::date, 1)
    ON CONFLICT (contract_id, day) DO UPDATE SET last_no = token_counters.last_no + 1 RETURNING last_no) UPDATE orders SET token_no = n.last_no FROM n WHERE orders.id = $2`, [contract.id, id]);
  live(db, o.userId, contract.id);
  return { id, replay: false };
}

/** Timers and messages that follow from an order's new status. */
export async function announce(db: Db, id: string, status: string, userId: string, lines: { name: string; qty: number }[], total: number, s: Settings, due = 0) {
  const what = `${itemText(lines)} (${rupees(total)})`;
  const own = due ? ` Pay ${rupees(due)} of it to the canteen, now or later.` : '';
  if (status === 'PAID') await notify(db, [userId], { subject: due ? 'Order confirmed' : 'Payment done', message: due ? `Your order: ${what}.${own}` : `You paid for ${what}.`, orderId: id, link: '/orders' });
  if (status === 'PLACED') {
    await schedule(db, 'cabin_timeout', id, after(s.cabin_accept_minutes));
    await notify(db, [userId], { subject: 'Order placed', message: `Your order: ${what}.${own}`, orderId: id, link: '/orders' });
  }
  if (status === 'UNDER_REVIEW') {
    await schedule(db, 'review_timeout', id, after(s.review_hold_minutes));
    await notify(db, [userId], { subject: 'Waiting for HR approval', message: `${what} is held for HR approval. Do not collect it yet.`, orderId: id, link: '/orders' });
    await notifyAdmins(db, { subject: 'A payment needs your review', message: `${what} is waiting for approval.`, orderId: id, link: '/admin/reviews', channels: ['APP', 'EMAIL', 'PUSH'] });
  }
  if (status === 'PENDING') {
    await schedule(db, 'request_email', id, after(s.request_email_minutes));
    await schedule(db, 'request_auto', id, after(s.request_auto_hours * 60));
    await notify(db, [userId], { subject: 'Approve an order in your name', message: `The canteen recorded ${what} for you. Approve, change or reject it.`, orderId: id, link: `/requests` });
  }
}

export type OrderRow = { id: string; user_id: string; contract_id: string; vendor_id: string; status: string; channel: Channel; period: string;
  served_at: Date | null; paid_at: Date | null; delivered_at: Date | null; pickup_code: string | null; pickup_fails: number; total_paise: number; contract_status: string;
  due_paise: number; due_paid_paise: number };

/** Locks the person's money and then the order (always in that order, so no deadlocks). */
export async function lockOrder(db: Db, orderId: string): Promise<OrderRow> {
  const o = await one(db, 'SELECT user_id FROM orders WHERE id = $1', [orderId]);
  if (!o) throw notFound();
  await lockMoney(db, o.user_id);
  return (await one<OrderRow>(db, `SELECT o.*, c.vendor_id, c.status AS contract_status FROM orders o JOIN contracts c ON c.id = o.contract_id
    WHERE o.id = $1 FOR UPDATE OF o`, [orderId]))!;
}
export function expectStatus(o: OrderRow, ...statuses: string[]) { if (!statuses.includes(o.status)) throw refuse('ALREADY_DECIDED', { status: o.status }); }
export const setStatus = (db: Db, id: string, status: string, note?: string) =>
  db.query('UPDATE orders SET status = $2, note = coalesce($3, note), updated_at = now() WHERE id = $1', [id, status, note ?? null]);

export async function vendorOf(q: Q, userId: string): Promise<string> {
  const v = await one(q, 'SELECT vendor_id FROM vendor_users WHERE user_id = $1', [userId]);
  if (!v) throw forbidden();
  return v.vendor_id;
}
/** A caterer may only touch their own vendor's orders, and only until that contract is closed. */
export async function ownVendorOrder(db: Db, orderId: string, catererId: string) {
  const o = await lockOrder(db, orderId);
  if (o.vendor_id !== (await vendorOf(db, catererId))) throw notFound();
  if (o.contract_status === 'CLOSED') throw refuse('CONTRACT_CLOSED');
  return o;
}

export const serve = (orderId: string, catererId: string) => tx(async (db) => {
  const o = await ownVendorOrder(db, orderId, catererId);
  if (o.channel !== 'COUNTER') throw refuse('NOT_COUNTER');
  expectStatus(o, 'PAID');
  if (o.served_at) throw refuse('ALREADY_SERVED');
  await db.query('UPDATE orders SET served_at = now(), updated_at = now() WHERE id = $1', [o.id]);
  await audit(db, catererId, 'SERVED', 'order', o.id);
  live(db, o.user_id, o.contract_id);
});

/** Section 12.3: a wrong counter payment can be voided the same day, with a reason. */
export const voidPayment = (orderId: string, catererId: string, reason: string) => tx(async (db) => {
  const o = await ownVendorOrder(db, orderId, catererId);
  if (o.channel !== 'COUNTER') throw refuse('NOT_COUNTER');
  expectStatus(o, 'PAID');
  if (istDate(o.paid_at!) !== istDate()) throw refuse('TOO_LATE');
  const back = await refund(db, o, null, catererId, `Voided: ${reason}`);
  await setStatus(db, o.id, 'REFUNDED', reason);
  await audit(db, catererId, 'VOID', 'order', o.id, { status: 'PAID' }, { status: 'REFUNDED', reason });
  await notify(db, [o.user_id], { subject: 'Payment cancelled', message: `${backText(back, o)} Reason: ${reason}`, orderId: o.id, link: '/orders' });
  live(db, o.user_id, o.contract_id);
});

/** Cabin and pickup orders: Placed, Accepted (preparing), Ready, Out for delivery (cabin), Delivered, or Rejected with a refund. */
export async function cabinStep(orderId: string, catererId: string, step: 'accept' | 'ready' | 'out' | 'deliver' | 'reject', input: { code?: string; reason?: string }) {
  const result = await tx(async (db) => {
    const o = await ownVendorOrder(db, orderId, catererId);
    if (o.channel !== 'CABIN' && o.channel !== 'PICKUP') throw refuse('NOT_CABIN');
    let message = '';
    if (step === 'accept') { expectStatus(o, 'PLACED'); await setStatus(db, o.id, 'ACCEPTED'); message = 'The canteen accepted your order.'; }
    if (step === 'ready') { expectStatus(o, 'ACCEPTED'); await setStatus(db, o.id, 'READY'); message = o.channel === 'PICKUP' ? 'Your order is ready to collect.' : 'Your food is ready.'; }
    if (step === 'out') {
      if (o.channel !== 'CABIN') throw refuse('NOT_CABIN');
      expectStatus(o, 'READY'); await setStatus(db, o.id, 'OUT_FOR_DELIVERY'); message = 'Your order is out for delivery.';
    }
    if (step === 'deliver') {
      expectStatus(o, 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY');
      if (o.channel === 'PICKUP') {
        const locked = await one(db, 'SELECT 1 FROM orders WHERE id = $1 AND pickup_fails >= 5 AND updated_at > now() - interval \'15 minutes\'', [o.id]);
        if (locked) return { error: 'PICKUP_LOCKED' };
        if (input.code !== o.pickup_code) {
          await db.query('UPDATE orders SET pickup_fails = CASE WHEN pickup_fails >= 5 THEN 1 ELSE pickup_fails + 1 END, updated_at = now() WHERE id = $1', [o.id]);
          return { error: 'WRONG_CODE' }; // committed, so the wrong try is counted
        }
      }
      await db.query('UPDATE orders SET status = \'DELIVERED\', delivered_at = now(), updated_at = now() WHERE id = $1', [o.id]);
      message = 'Your order was delivered. If you did not get it, report it within 72 hours.';
    }
    if (step === 'reject') {
      expectStatus(o, 'PLACED', 'ACCEPTED');
      const reason = input.reason?.trim() || 'Not available';
      const back = await refund(db, o, null, catererId, `Rejected: ${reason}`);
      await setStatus(db, o.id, 'REJECTED', reason);
      message = `Your order was rejected (${reason}). ${backText(back, o)}`;
    }
    await audit(db, catererId, `ORDER_${step.toUpperCase()}`, 'order', o.id);
    await notify(db, [o.user_id], { subject: step === 'reject' ? 'Order rejected' : 'Order update', message, orderId: o.id, link: '/orders' });
    live(db, o.user_id, o.contract_id);
    return { error: null };
  });
  if (result.error) throw refuse(result.error);
}

export const cancelOrder = (orderId: string, userId: string) => tx(async (db) => {
  const o = await lockOrder(db, orderId);
  if (o.user_id !== userId) throw notFound();
  if (o.channel !== 'CABIN' && o.channel !== 'PICKUP') throw refuse('NOT_CABIN');
  expectStatus(o, 'PLACED'); // only while nobody has started on it
  const back = await refund(db, o, null, userId, 'Cancelled by employee');
  await setStatus(db, o.id, 'CANCELLED', 'Cancelled by employee');
  await notify(db, [userId], { subject: 'Order cancelled', message: backText(back, o), orderId: o.id, link: '/orders' });
  live(db, o.user_id, o.contract_id);
});

/** HR approves or rejects a held payment; actor null = nobody answered in time. */
export async function reviewDecision(db: Db, orderId: string, actorId: string | null, approve: boolean, note: string) {
  const o = await lockOrder(db, orderId);
  expectStatus(o, 'UNDER_REVIEW');
  if (actorId === o.user_id) throw forbidden('OWN_ORDER');
  const lines = await all<{ name: string; qty: number }>(db, 'SELECT item_name AS name, qty FROM order_items WHERE order_id = $1', [o.id]);
  const s = await getSettings(db);
  if (!approve) {
    await releaseHolds(db, o.id);
    await setStatus(db, o.id, 'CANCELLED', note);
    await notify(db, [o.user_id], { subject: 'Payment not approved', message: `Nothing was taken. ${note}`, orderId: o.id, link: '/orders' });
  } else if (o.channel === 'VERBAL') {
    await setStatus(db, o.id, 'PENDING'); // money stays reserved until the employee answers
    await announce(db, o.id, 'PENDING', o.user_id, lines, o.total_paise, s);
  } else {
    await captureHolds(db, o.id, null, actorId ?? o.user_id);
    const status = o.channel === 'COUNTER' ? 'PAID' : 'PLACED';
    await db.query('UPDATE orders SET status = $2, paid_at = now(), updated_at = now() WHERE id = $1', [o.id, status]);
    await announce(db, o.id, status, o.user_id, lines, o.total_paise, s, o.due_paise);
  }
  await db.query('UPDATE order_flags SET reviewed_by = $2, reviewed_at = now(), note = $3 WHERE order_id = $1', [o.id, actorId, note]);
  if (actorId) await audit(db, actorId, approve ? 'REVIEW_APPROVE' : 'REVIEW_REJECT', 'order', o.id, undefined, { note });
  live(db, o.user_id, o.contract_id);
}

// ---- reading ----
const CARD = (extra = '') => `SELECT o.id, o.txn_id, o.token_no, o.channel, o.method, o.status, o.basket_type, o.total_paise, o.flagged,
  o.served_at, o.created_at, o.paid_at, o.delivered_at, o.updated_at, o.cabin, o.floor, o.helper_name, o.note, o.period, o.user_id,
  u.name, u.emp_code, u.designation, v.name AS vendor, k.name AS canteen ${extra},
  o.due_paise AS due, ${PAYS} AS pays, ${OWED} AS owed, ${TO_RETURN} AS to_return, o.due_claim_at IS NOT NULL AS claimed,
  (SELECT json_agg(json_build_object('id', i.id::text, 'itemId', i.item_id::text, 'name', i.item_name, 'category', i.category, 'qty', i.qty,
     'price', i.unit_price_paise, 'proposed', i.proposed_qty) ORDER BY i.id) FROM order_items i WHERE i.order_id = o.id) AS items
  FROM orders o JOIN users u ON u.id = o.user_id JOIN contracts c ON c.id = o.contract_id
  JOIN vendors v ON v.id = c.vendor_id JOIN canteens k ON k.id = c.canteen_id`;
export const cards = (q: Q, where: string, p: unknown[]) => all(q, `${CARD()} ${where}`, p);
export const card = async (q: Q, id: string) => (await cards(q, 'WHERE o.id = $1', [id]))[0];
/** The owner also sees the pickup code, the wallet lines and any dispute. The caterer never does. */
export const ownCards = (q: Q, where: string, p: unknown[]) => all(q, `${CARD(`, o.pickup_code,
  (SELECT json_agg(json_build_object('category', w.category, 'type', l.entry_type, 'paise', l.amount_paise, 'after', l.balance_after_paise) ORDER BY l.id)
     FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE l.order_id = o.id) AS money,
  (SELECT d.status FROM disputes d WHERE d.order_id = o.id ORDER BY d.id DESC LIMIT 1) AS dispute,
  (SELECT d.decision FROM disputes d WHERE d.order_id = o.id AND d.status = 'DECIDED' ORDER BY d.id DESC LIMIT 1) AS decision`)} ${where}`, p);
