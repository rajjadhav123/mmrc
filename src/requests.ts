// Section 15: a helper orders without paying first. Money is reserved, then the employee (or time) decides.
import { audit } from './audit';
import { vendorCounter } from './counter';
import { all, one, pool, tx, type Db } from './db';
import { forbidden, notFound, refuse } from './errors';
import { captureHolds, netCharged, refund, releaseHolds, split, type Amounts, type Category } from './money';
import { notify, notifyAdmins } from './notify';
import { createOrder, expectStatus, itemText, live, lockOrder, ownVendorOrder, rupees, setStatus, vendorOf, type Cart, type OrderRow } from './orders';
import { after, schedule } from './queue';
import { getSettings, type Settings } from './settings';
import { addDays, istAt, istDate, istTime, weekday } from './time';

const OPEN = `('PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED','UNDER_REVIEW')`;
/** Verbal requests only for people who can find out: an official email, or a phone they have signed in on. */
export const CAN_NOTIFY = `(u.email IS NOT NULL OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id))`;
const vendorStaff = async (db: Db, vendorId: string) => (await all<{ user_id: string }>(db, 'SELECT user_id FROM vendor_users WHERE vendor_id = $1', [vendorId])).map((r) => r.user_id);

export async function createRequest(catererId: string, input: Cart & { userId: string; helperName: string; key: string }) {
  const vendorId = await vendorOf(pool, catererId);
  const counter = await vendorCounter(pool, vendorId);
  if (!counter) throw refuse('NO_VENDOR');
  return tx(async (db) => {
    const u = await one(db, `SELECT u.id, u.status, u.allow_verbal, u.listed_helpers_only, u.away_until > now() AS away, ${CAN_NOTIFY} AS can_notify
      FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.id = $1`, [input.userId]);
    if (!u || u.status !== 'ACTIVE') throw refuse('NOT_ACTIVE');
    if (!u.can_notify) throw refuse('CANNOT_NOTIFY');
    if (u.away) throw refuse('AWAY');
    if (!u.allow_verbal) throw refuse('VERBAL_BLOCKED');
    if (u.listed_helpers_only && !(await one(db, 'SELECT 1 FROM helpers WHERE user_id = $1 AND active AND lower(name) = lower($2)', [u.id, input.helperName])))
      throw refuse('HELPER_NOT_LISTED');
    const s = await getSettings(db);
    return createOrder(db, {
      ...input, createdBy: catererId, channel: 'VERBAL', method: 'CATERER',
      check: async (total) => { // inside the money lock, so two requests cannot both slip under a limit
        if (total > s.request_max_paise) throw refuse('REQUEST_TOO_BIG', { max: s.request_max_paise });
        const n = await one(db, `SELECT count(*) FILTER (WHERE status IN ${OPEN})::int AS open,
          count(*) FILTER (WHERE created_at >= date_trunc('day', now(), 'Asia/Kolkata'))::int AS today
          FROM orders WHERE user_id = $1 AND channel = 'VERBAL'`, [input.userId]);
        if (n.open >= s.request_max_open) throw refuse('TOO_MANY_OPEN', { max: s.request_max_open });
        if (n.today >= s.request_max_per_day) throw refuse('TOO_MANY_TODAY', { max: s.request_max_per_day });
      },
    }, counter);
  });
}

async function mine(db: Db, orderId: string, userId: string) {
  const o = await lockOrder(db, orderId);
  if (o.user_id !== userId || o.channel !== 'VERBAL') throw notFound();
  expectStatus(o, 'PENDING'); // if the auto-approval got there first, the second sees "Already decided"
  return o;
}
const tellVendor = async (db: Db, o: OrderRow, subject: string, message: string) => {
  await notify(db, await vendorStaff(db, o.vendor_id), { subject, message, orderId: o.id, link: '/counter', channels: ['APP'] });
  live(db, o.user_id, o.contract_id);
};

export const approveRequest = (orderId: string, userId: string) => tx(async (db) => {
  const o = await mine(db, orderId, userId);
  await captureHolds(db, o.id, null, userId);
  await db.query(`UPDATE orders SET status = 'APPROVED', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
  await tellVendor(db, o, 'Request approved', `${rupees(o.total_paise)} approved.`);
});

export const changeRequest = (orderId: string, userId: string, lines: { id: string; qty: number }[]) => tx(async (db) => {
  const o = await mine(db, orderId, userId);
  const items = await all<{ id: string; qty: number; unit_price_paise: number }>(db, 'SELECT id, qty, unit_price_paise FROM order_items WHERE order_id = $1', [o.id]);
  const wanted = new Map(lines.map((l) => [l.id, l.qty]));
  if ([...wanted.keys()].some((id) => !items.some((i) => i.id === id))) throw refuse('BAD_CHANGE');
  const next = items.map((i) => ({ ...i, proposed: wanted.get(i.id) ?? i.qty }));
  if (next.some((i) => i.proposed > i.qty || i.proposed < 0)) throw refuse('BAD_CHANGE'); // a change can only lower the bill
  if (next.every((i) => i.proposed === i.qty)) throw refuse('NO_CHANGE');
  if (next.every((i) => i.proposed === 0)) throw refuse('USE_REJECT');
  for (const i of next) await db.query('UPDATE order_items SET proposed_qty = $2 WHERE id = $1', [i.id, i.proposed]);
  await setStatus(db, o.id, 'CHANGE_PROPOSED');
  await schedule(db, 'proposal_timeout', o.id, after(24 * 60));
  await tellVendor(db, o, 'Request changed', 'An employee changed a request. Accept it or send it to HR.');
});

export const rejectRequest = (orderId: string, userId: string, reason: string) => tx(async (db) => {
  const o = await mine(db, orderId, userId);
  await setStatus(db, o.id, 'REJECT_PROPOSED', reason || 'Not ordered by me');
  await schedule(db, 'proposal_timeout', o.id, after(24 * 60)); // money stays reserved until then (D5)
  await tellVendor(db, o, 'Request rejected', 'An employee rejected a request. Accept it or send it to HR.');
});

/** The employee's change or rejection takes effect (caterer accepts, or does nothing for 24 hours). */
export async function applyProposal(db: Db, o: OrderRow, actorId: string | null) {
  if (o.status === 'REJECT_PROPOSED') {
    await releaseHolds(db, o.id);
    await setStatus(db, o.id, 'REJECTED');
    await notify(db, [o.user_id], { subject: 'Request rejected', message: 'Nothing was taken from your wallet.', orderId: o.id, link: '/orders' });
  } else {
    const rows = await all<{ category: Category; paise: number }>(db, `SELECT category, sum(proposed_qty * unit_price_paise)::int AS paise
      FROM order_items WHERE order_id = $1 GROUP BY category`, [o.id]);
    const amounts: Amounts = Object.fromEntries(rows.map((r) => [r.category, r.paise]));
    const total = rows.reduce((a, r) => a + r.paise, 0);
    // items may have been reserved on the other wallet, so spread the new amounts over what is held
    const held = await all<{ category: Category; paise: number }>(db, `SELECT w.category, h.amount_paise AS paise FROM holds h
      JOIN wallets w ON w.id = h.wallet_id WHERE h.order_id = $1 AND h.released_at IS NULL`, [o.id]);
    await captureHolds(db, o.id, split(amounts, Object.fromEntries(held.map((h) => [h.category, h.paise]))).take, actorId);
    await db.query(`UPDATE orders SET status = 'APPROVED', total_paise = $2, paid_at = now(), updated_at = now() WHERE id = $1`, [o.id, total]);
    await notify(db, [o.user_id], { subject: 'Change accepted', message: `${rupees(total)} was taken. The rest is back in your wallet.`, orderId: o.id, link: '/orders' });
  }
  live(db, o.user_id, o.contract_id);
}

export const catererRequest = (orderId: string, catererId: string, action: 'accept' | 'escalate' | 'cancel', note = '') => tx(async (db) => {
  const o = await ownVendorOrder(db, orderId, catererId);
  if (o.channel !== 'VERBAL') throw notFound();
  if (action === 'accept') { expectStatus(o, 'CHANGE_PROPOSED', 'REJECT_PROPOSED'); await applyProposal(db, o, catererId); }
  if (action === 'escalate') {
    expectStatus(o, 'CHANGE_PROPOSED', 'REJECT_PROPOSED');
    await setStatus(db, o.id, 'DISPUTED');
    await db.query('INSERT INTO disputes (order_id, raised_by, reason) VALUES ($1, $2, $3)', [o.id, catererId, note || 'The canteen does not agree']);
    await notifyAdmins(db, { subject: 'Dispute to decide', message: 'The canteen sent a verbal request to HR.', orderId: o.id, link: '/admin/disputes' });
    await notify(db, [o.user_id], { subject: 'Sent to HR', message: 'The canteen asked HR to decide your request. Money stays on hold.', orderId: o.id, link: '/orders', channels: ['APP', 'PUSH', 'EMAIL'] });
    live(db, o.user_id, o.contract_id);
  }
  if (action === 'cancel') {
    expectStatus(o, 'PENDING', 'UNDER_REVIEW');
    await releaseHolds(db, o.id);
    await setStatus(db, o.id, 'CANCELLED', 'Cancelled by the canteen');
    await notify(db, [o.user_id], { subject: 'Request cancelled', message: 'Nothing was taken from your wallet.', orderId: o.id, link: '/orders' });
    live(db, o.user_id, o.contract_id);
  }
  await audit(db, catererId, `REQUEST_${action.toUpperCase()}`, 'order', o.id, undefined, note ? { note } : undefined);
});

/** An unanswered request older than the auto-approval time: HR takes it over and decides it like a dispute. */
export const sendStuckToHr = (orderId: string, adminId: string) => tx(async (db) => {
  const o = await lockOrder(db, orderId);
  if (o.channel !== 'VERBAL') throw notFound();
  if (o.user_id === adminId) throw forbidden('OWN_ORDER');
  expectStatus(o, 'PENDING');
  const s = await getSettings(db);
  if (!(await one(db, 'SELECT 1 FROM orders WHERE id = $1 AND created_at <= now() - make_interval(hours => $2)', [o.id, s.request_auto_hours]))) throw refuse('WRONG_STATE');
  await setStatus(db, o.id, 'DISPUTED');
  await db.query('INSERT INTO disputes (order_id, raised_by, reason) VALUES ($1, $2, $3)', [o.id, adminId, 'No answer from the employee']);
  await audit(db, adminId, 'REQUEST_TO_HR', 'order', o.id);
  await notify(db, [o.user_id], { subject: 'Sent to HR', message: 'Your unanswered request will be decided by HR. Money stays on hold.', orderId: o.id, link: '/orders', channels: ['APP', 'PUSH', 'EMAIL'] });
  await tellVendor(db, o, 'Request sent to HR', 'HR will decide an unanswered request.');
});

/** A time that falls on a weekly off day or holiday moves to the next working day, same clock time. */
export async function toWorkingDay(db: Db, at: Date, s: Settings) {
  let day = istDate(at);
  for (let i = 0; i < 30; i++) {
    if (!s.weekly_off.includes(weekday(day)) && !(await one(db, 'SELECT 1 FROM holidays WHERE day = $1', [day]))) break;
    day = addDays(day, 1);
  }
  return day === istDate(at) ? at : istAt(day, istTime(at));
}

/** Job: no answer in 24 h. Charges only if the email really went out (D4); otherwise waits and alerts HR. */
export async function autoApprove(db: Db, orderId: string): Promise<Date | void> {
  const o = await lockOrder(db, orderId);
  if (o.status !== 'PENDING') return;
  const s = await getSettings(db);
  const mail = await one<{ sent_at: Date }>(db, `SELECT sent_at FROM notifications WHERE order_id = $1 AND user_id = $2 AND channel = 'EMAIL' AND sent_at IS NOT NULL ORDER BY sent_at LIMIT 1`, [o.id, o.user_id]);
  if (!mail) {
    if (!(await one(db, `SELECT 1 FROM notifications WHERE order_id = $1 AND subject = 'Auto-approval is waiting'`, [o.id])))
      await notifyAdmins(db, { subject: 'Auto-approval is waiting', message: 'A request is unanswered but its email has not been sent, so nothing has been charged.', orderId: o.id, link: '/admin/disputes' });
    return after(30);
  }
  const created = (await one(db, 'SELECT created_at FROM orders WHERE id = $1', [o.id])).created_at as Date;
  // at least 24 h after the request, and never sooner after the email than on the normal timeline
  const due = await toWorkingDay(db, new Date(Math.max(created.getTime() + s.request_auto_hours * 3_600_000,
    mail.sent_at.getTime() + (s.request_auto_hours * 60 - s.request_email_minutes) * 60_000)), s);
  if (due.getTime() > Date.now()) return due;
  await captureHolds(db, o.id, null, null);
  await db.query(`UPDATE orders SET status = 'AUTO_APPROVED', paid_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
  await notify(db, [o.user_id], { subject: 'Request auto-approved', message: `${rupees(o.total_paise)} was taken because there was no answer. You can dispute it for ${s.dispute_hours} hours.`, orderId: o.id, link: '/orders', channels: ['APP', 'PUSH', 'EMAIL'] });
  await tellVendor(db, o, 'Request auto-approved', `${rupees(o.total_paise)} was approved automatically.`);
}

export async function emailReminder(db: Db, orderId: string) {
  const o = await lockOrder(db, orderId);
  if (o.status !== 'PENDING') return;
  const items = await all<{ name: string; qty: number }>(db, 'SELECT item_name AS name, qty FROM order_items WHERE order_id = $1', [o.id]);
  await notify(db, [o.user_id], { subject: 'Please answer an order in your name', orderId: o.id, link: '/requests', channels: ['EMAIL'],
    message: `The canteen recorded ${itemText(items)} (${rupees(o.total_paise)}) for you. Open the app, sign in and approve, change or reject it. If there is no answer it may be approved automatically.` });
}

/** "Not received" for delivered orders, or a complaint about an auto-approval, within the window. */
export const raiseDispute = (orderId: string, userId: string, reason: string) => tx(async (db) => {
  const o = await lockOrder(db, orderId);
  if (o.user_id !== userId) throw notFound();
  const s = await getSettings(db);
  const from = o.status === 'AUTO_APPROVED' ? o.paid_at : o.status === 'DELIVERED' ? o.delivered_at : null;
  if (!from || Date.now() - from.getTime() > s.dispute_hours * 3_600_000) throw refuse('DISPUTE_CLOSED');
  if (await one(db, 'SELECT 1 FROM disputes WHERE order_id = $1', [o.id])) throw refuse('ALREADY_DISPUTED');
  await db.query('INSERT INTO disputes (order_id, raised_by, reason) VALUES ($1, $2, $3)', [o.id, userId, reason]);
  await notifyAdmins(db, { subject: 'Dispute to decide', message: reason, orderId: o.id, link: '/admin/disputes' });
  await notify(db, [userId], { subject: 'Dispute received', message: 'HR will decide and tell you.', orderId: o.id, link: '/orders', channels: ['APP', 'PUSH', 'EMAIL'] });
  await tellVendor(db, o, 'Dispute raised', reason);
});

/** HR sets the final amount per wallet, and the employee's own share: never above what was reserved, charged or owed. */
export const decideDispute = (disputeId: string, adminId: string, amounts: Amounts, reason: string, due?: number) => tx(async (db) => {
  const d0 = await one(db, 'SELECT order_id FROM disputes WHERE id = $1', [disputeId]);
  if (!d0) throw notFound();
  const o = await lockOrder(db, d0.order_id);
  const d = await one(db, 'SELECT status FROM disputes WHERE id = $1 FOR UPDATE', [disputeId]);
  if (d.status !== 'OPEN') throw refuse('ALREADY_DECIDED');
  if (o.user_id === adminId) throw forbidden('OWN_ORDER');
  const own = o.status === 'DISPUTED' ? 0 : due ?? o.due_paise; // verbal orders never have an own share
  if (own > o.due_paise) throw refuse('OVER_CHARGE');
  const total = (amounts.FOOD ?? 0) + (amounts.BEVERAGE ?? 0) + own;
  let status = o.status;
  if (o.status === 'DISPUTED') {
    if (total > 0) { await captureHolds(db, o.id, amounts, adminId); status = 'APPROVED'; }
    else { await releaseHolds(db, o.id); status = 'REJECTED'; }
    await db.query(`UPDATE orders SET status = $2, total_paise = CASE WHEN $3 > 0 THEN $3 ELSE total_paise END,
      paid_at = CASE WHEN $3 > 0 THEN now() END, updated_at = now() WHERE id = $1`, [o.id, status, total]);
  } else {
    const net = await netCharged(db, o.id);
    const back: Amounts = {};
    for (const c of Object.keys(amounts) as Category[]) if ((amounts[c] ?? 0) > (net[c] ?? 0)) throw refuse('OVER_CHARGE');
    for (const c of Object.keys(net) as Category[]) back[c] = net[c]! - (amounts[c] ?? 0);
    await refund(db, o, back, adminId, `Dispute: ${reason}`);
    if (own < o.due_paise) await db.query('UPDATE orders SET due_paise = $2, due_bev_paise = least(due_bev_paise, $2) WHERE id = $1', [o.id, own]);
    if (total === 0) { status = 'REFUNDED'; await setStatus(db, o.id, status); }
  }
  await db.query(`UPDATE disputes SET status = 'DECIDED', decision = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [disputeId, reason, adminId]);
  await audit(db, adminId, 'DISPUTE_DECIDED', 'order', o.id, { status: o.status }, { status, amounts, reason });
  await notify(db, [o.user_id], { subject: 'Dispute decided', message: `Final amount ${rupees(total)}. ${reason}`, orderId: o.id, link: '/orders', channels: ['APP', 'PUSH', 'EMAIL'] });
  await tellVendor(db, o, 'Dispute decided', `Final amount ${rupees(total)}. ${reason}`);
});
