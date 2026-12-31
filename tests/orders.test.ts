// T18 and cabin/pickup orders, voids, day close and serving hours (sections 12 and 16).
import { beforeAll, describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db';
import { dayClose, runDueJobs } from '../src/jobs';
import { getSettings, saveSetting } from '../src/settings';
import { H, admin, balances, cart, employee, ledgerOk, menu, order, pay, post, vendor, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Sandwich', 'FOOD', 50], ['Juice', 'FOOD', 30], ['Tea', 'BEVERAGE', 10]]);
});
const place = async (channel: 'CABIN' | 'PICKUP', who?: Awaited<ReturnType<typeof employee>>) => {
  const e = who ?? (await employee());
  const r = await pay(e.agent, '', cart(items, [['Sandwich', 1]]), { code: undefined, channel, cabin: 'B-101' });
  expect(r.status).toBe(201);
  return { e, id: r.body.id as string, code: r.body.pickup_code as string };
};
const step = (id: string, s: string, body: object = {}) => post(v.agent, `/api/vendor/orders/${id}/${s}`, body);

describe('cabin and pickup', () => {
  it('T18 not accepted in 10 minutes: cancelled and refunded', async () => {
    const { e, id } = await place('CABIN');
    expect((await balances(e.id)).FOOD).toBe(95000);
    await pool.query(`UPDATE jobs SET due_at = now() WHERE ref_key = $1 AND job_type = 'cabin_timeout'`, [id]);
    await runDueJobs();
    expect((await order(id)).status).toBe('CANCELLED');
    expect((await balances(e.id)).FOOD).toBe(100000);
  });
  it('accept, ready, deliver; no cancel once accepted', async () => {
    const { e, id } = await place('CABIN');
    expect((await step(id, 'accept')).status).toBe(200);
    expect((await post(e.agent, `/api/orders/${id}/cancel`)).body.error).toBe('ALREADY_DECIDED');
    expect((await step(id, 'ready')).status).toBe(200);
    expect((await step(id, 'deliver')).status).toBe(200);
    expect((await order(id)).status).toBe('DELIVERED');
    expect((await post(e.agent, `/api/orders/${id}/dispute`, { reason: 'Not received' })).status).toBe(201);
  });
  it('pickup needs the code, which the caterer is never shown', async () => {
    const { id, code } = await place('PICKUP');
    await step(id, 'accept');
    const screen = await v.agent.get('/api/vendor/counter');
    expect(JSON.stringify(screen.body)).not.toContain('pickup_code');
    const wrong = code === '0000' ? '1111' : '0000';
    expect((await step(id, 'deliver', { code: wrong })).body.error).toBe('WRONG_CODE');
    expect((await step(id, 'deliver', { code })).status).toBe(200);
  });
  it('cancel while placed, or reject by the canteen, refunds', async () => {
    const a = await place('CABIN');
    expect((await post(a.e.agent, `/api/orders/${a.id}/cancel`)).status).toBe(200);
    const b = await place('CABIN');
    expect((await step(b.id, 'reject', { reason: 'Sold out' })).status).toBe(200);
    expect((await balances(a.e.id)).FOOD).toBe(100000);
    expect((await balances(b.e.id)).FOOD).toBe(100000);
  });
  it('accepted orders are marked delivered at day close', async () => {
    const { id } = await place('CABIN');
    await step(id, 'accept');
    await pool.query(`UPDATE orders SET created_at = now() - interval '2 days' WHERE id = $1`, [id]);
    await dayClose(await getSettings());
    expect((await order(id)).status).toBe('DELIVERED');
  });
  it('a void the same day refunds; the served card cannot be reused', async () => {
    const e = await employee();
    const r = await pay(e.agent, v.code, cart(items, [['Juice', 1]]));
    expect((await step(r.body.id, 'void')).body.error).toBe('REASON_REQUIRED');
    expect((await step(r.body.id, 'void', { reason: 'wrong item' })).status).toBe(200);
    expect((await balances(e.id)).FOOD).toBe(100000);
    expect((await step(r.body.id, 'served')).body.error).toBe('ALREADY_DECIDED');
    expect((await e.agent.get('/api/orders/latest')).body.status).toBe('REFUNDED');
  });
  it('meals are sold only inside serving hours', async () => {
    const e = await employee();
    const lunchOnly = await post(v.agent, '/api/vendor/items', { name: 'Biryani', category: 'FOOD', price: 90 });
    await post(boss.agent, `/api/admin/items/${lunchOnly.body.id}/approve`, { category: 'FOOD' });
    await post(v.agent, '/api/vendor/menu', { itemId: lunchOnly.body.id, available: true, slot: 'LUNCH' });
    const hhmm = (ms: number) => new Date(Date.now() + 330 * 60_000 + ms).toISOString().slice(11, 16);
    await tx((db) => saveSetting(db, 'meal_hours', { BREAKFAST: null, LUNCH: ['00:00', '00:01'], SNACKS: null }, boss.id));
    const c = { items: [{ id: lunchOnly.body.id, qty: 1 }], expectedTotalPaise: 9000, shownType: 'FOOD' };
    if (hhmm(0) > '00:01') expect((await pay(e.agent, v.code, c)).body.error).toBe('NOT_SERVING');
    await tx((db) => saveSetting(db, 'meal_hours', { BREAKFAST: null, LUNCH: null, SNACKS: null }, boss.id));
    expect((await pay(e.agent, v.code, c)).status).toBe(201);
  });
  it('rejects a second open with the wrong QR and explains', async () => {
    const e = await employee();
    expect((await e.agent.get('/api/counters/ZZZZZZ')).body.error).toBe('NO_COUNTER');
    expect((await e.agent.get(`/api/qr/${v.token}`)).body.vendor).toContain('Vendor');
    expect((await e.agent.get('/api/menu/today').set(H)).body.items.length).toBeGreaterThan(0);
    await ledgerOk();
  });
});
