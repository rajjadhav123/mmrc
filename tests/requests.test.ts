// T12-T17 and the verbal-order rules (section 15).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { runDueJobs, balanceMismatches } from '../src/jobs';
import { sendOutbox, setMailer } from '../src/notify';
import { saveSetting } from '../src/settings';
import { tx } from '../src/db';
import { admin, balances, cart, employee, menu, order, post, put, request_, vendor, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
const sent: string[] = [];
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Thali', 'FOOD', 80], ['Idli', 'FOOD', 30], ['Chai', 'BEVERAGE', 10]]);
  await tx((db) => saveSetting(db, 'weekly_off', [], boss.id)); // the clock tests must not depend on the weekday
  setMailer(async (to) => { sent.push(to); });
});
afterAll(async () => { setMailer(null); expect(await balanceMismatches()).toEqual([]); });

const raise = async (want: [string, number][] = [['Thali', 1]]) => {
  const e = await employee();
  const r = await request_(v, e.id, cart(items, want));
  expect(r.status).toBe(201);
  return { e, id: r.body.id as string };
};
const due = (id: string, type: string) => pool.query(`UPDATE jobs SET due_at = now() - interval '1 second' WHERE ref_key = $1 AND job_type = $2`, [id, type]);
const age = async (id: string) => {
  await pool.query(`UPDATE orders SET created_at = now() - interval '25 hours' WHERE id = $1`, [id]);
  await pool.query(`UPDATE notifications SET sent_at = now() - interval '24 hours' WHERE order_id = $1 AND channel = 'EMAIL' AND sent_at IS NOT NULL`, [id]);
};

describe('verbal requests', () => {
  it('T12 no answer: email after 1 hour, one charge after 24 hours', async () => {
    const { e, id } = await raise();
    expect(await balances(e.id)).toMatchObject({ FOOD_held: 8000 });
    await due(id, 'request_email');
    await runDueJobs();
    await sendOutbox();
    expect(sent).toContain(e.email);
    await age(id);
    await due(id, 'request_auto');
    await runDueJobs();
    await runDueJobs();
    expect((await order(id)).status).toBe('AUTO_APPROVED');
    expect(await balances(e.id)).toMatchObject({ FOOD: 92000, FOOD_held: 0 });
  });
  it('T13 if the email never went out, nothing is charged and HR is alerted', async () => {
    const { e, id } = await raise();
    setMailer(async () => { throw new Error('mail server down'); });
    await due(id, 'request_email');
    await runDueJobs();
    await sendOutbox();
    await age(id);
    await due(id, 'request_auto');
    await runDueJobs();
    expect((await order(id)).status).toBe('PENDING');
    expect(await balances(e.id)).toMatchObject({ FOOD_held: 8000 });
    expect((await pool.query(`SELECT 1 FROM notifications WHERE order_id = $1 AND subject = 'Auto-approval is waiting'`, [id])).rowCount).toBeGreaterThan(0);
    setMailer(async (to) => { sent.push(to); });
  });
  it('T14 opening the email link changes nothing', async () => {
    const { e, id } = await raise();
    await e.agent.get('/requests');
    await e.agent.get('/api/requests');
    expect((await order(id)).status).toBe('PENDING');
  });
  it('T15 raised last month, approved now: last month’s wallet is charged', async () => {
    const { e, id } = await raise();
    const prev = (await pool.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata') - interval '1 month', 'YYYY-MM') AS p`)).rows[0].p;
    await pool.query('UPDATE wallets SET period = $2 WHERE user_id = $1', [e.id, prev]);
    await pool.query('UPDATE orders SET period = $2 WHERE id = $1', [id, prev]);
    expect((await post(e.agent, `/api/requests/${id}/approve`, { pin: '1234' })).status).toBe(200);
    expect(await balances(e.id, prev)).toMatchObject({ FOOD: 92000, FOOD_held: 0 });
    expect((await balances(e.id)).FOOD).toBe(100000);
  });
  it('T16 approve and auto-approve at the same moment charge once', async () => {
    const { e, id } = await raise();
    await due(id, 'request_email'); await runDueJobs(); await sendOutbox(); await age(id); await due(id, 'request_auto');
    const [a] = await Promise.all([post(e.agent, `/api/requests/${id}/approve`, { pin: '1234' }), runDueJobs()]);
    expect([200, 409]).toContain(a.status);
    expect(await balances(e.id)).toMatchObject({ FOOD: 92000, FOOD_held: 0 });
    const debits = await pool.query(`SELECT count(*)::int AS n FROM ledger WHERE order_id = $1 AND entry_type = 'DEBIT'`, [id]);
    expect(debits.rows[0].n).toBe(1);
  });
  it('T17 rejected, canteen sends to HR: money stays reserved until HR decides', async () => {
    const { e, id } = await raise();
    expect((await post(e.agent, `/api/requests/${id}/reject`, { reason: 'I did not ask' })).status).toBe(200);
    expect((await post(v.agent, `/api/vendor/requests/${id}/escalate`)).status).toBe(200);
    expect(await balances(e.id)).toMatchObject({ FOOD_held: 8000 });
    const d = (await boss.agent.get('/api/admin/disputes')).body.find((x: { order_id: string }) => x.order_id === id);
    expect((await post(boss.agent, `/api/admin/disputes/${d.id}/decide`, { food: 9000, reason: 'too much' })).body.error).toBe('OVER_RESERVE');
    expect((await post(boss.agent, `/api/admin/disputes/${d.id}/decide`, { food: 4000, reason: 'half agreed' })).status).toBe(200);
    expect((await order(id)).status).toBe('APPROVED');
    expect(await balances(e.id)).toMatchObject({ FOOD: 96000, FOOD_held: 0 });
  });
  it('a change lowers the bill only after the canteen accepts', async () => {
    const { e, id } = await raise([['Idli', 3]]);
    const item = (await e.agent.get('/api/requests')).body.find((o: { id: string }) => o.id === id).items[0];
    expect((await post(e.agent, `/api/requests/${id}/change`, { lines: [{ id: item.id, qty: 4 }] })).body.error).toBe('BAD_CHANGE');
    expect((await post(e.agent, `/api/requests/${id}/change`, { lines: [{ id: item.id, qty: 1 }] })).status).toBe(200);
    expect(await balances(e.id)).toMatchObject({ FOOD_held: 9000 });
    expect((await post(v.agent, `/api/vendor/requests/${id}/accept`)).status).toBe(200);
    expect(await balances(e.id)).toMatchObject({ FOOD: 97000, FOOD_held: 0 });
  });
  it('a rejection the canteen ignores takes effect after 24 hours', async () => {
    const { e, id } = await raise();
    await post(e.agent, `/api/requests/${id}/reject`);
    await due(id, 'proposal_timeout');
    await runDueJobs();
    expect((await order(id)).status).toBe('REJECTED');
    expect(await balances(e.id)).toMatchObject({ FOOD: 100000, FOOD_held: 0 });
  });
  it('an auto-approval can be disputed and HR can reverse it', async () => {
    const { e, id } = await raise();
    await due(id, 'request_email'); await runDueJobs(); await sendOutbox(); await age(id); await due(id, 'request_auto'); await runDueJobs();
    expect((await post(e.agent, `/api/orders/${id}/dispute`, { reason: 'Never got it' })).status).toBe(201);
    const d = (await boss.agent.get('/api/admin/disputes')).body.find((x: { order_id: string }) => x.order_id === id);
    await post(boss.agent, `/api/admin/disputes/${d.id}/decide`, { food: 0, reason: 'confirmed' });
    expect((await order(id)).status).toBe('REFUNDED');
    expect((await balances(e.id)).FOOD).toBe(100000);
  });
  it('limits and switches protect the employee', async () => {
    const e = await employee();
    const big = await request_(v, e.id, cart(items, [['Thali', 3]]));
    expect(big.body.error).toBe('REQUEST_TOO_BIG');
    for (let i = 0; i < 3; i++) expect((await request_(v, e.id, cart(items, [['Chai', 1]]))).status).toBe(201);
    expect((await request_(v, e.id, cart(items, [['Chai', 1]]))).body.error).toBe('TOO_MANY_OPEN');
    const f = await employee();
    await put(f.agent, '/api/me/helpers', { helpers: [{ name: 'Suresh' }] });
    await put(f.agent, '/api/me/profile', { listedHelpersOnly: true });
    expect((await request_(v, f.id, cart(items, [['Chai', 1]]), 'Ramesh')).body.error).toBe('HELPER_NOT_LISTED');
    expect((await request_(v, f.id, cart(items, [['Chai', 1]]), 'suresh')).status).toBe(201);
    await put(f.agent, '/api/me/profile', { allowVerbal: false });
    expect((await request_(v, f.id, cart(items, [['Chai', 1]]), 'Suresh')).body.error).toBe('VERBAL_BLOCKED');
    await put(f.agent, '/api/me/profile', { allowVerbal: true, awayUntil: '2999-01-01' });
    expect((await request_(v, f.id, cart(items, [['Chai', 1]]), 'Suresh')).body.error).toBe('AWAY');
  });
});
