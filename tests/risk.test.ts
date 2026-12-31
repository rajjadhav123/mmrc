// T28-T30: unusual tea/coffee payments (section 10).
import { beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { runDueJobs } from '../src/jobs';
import { admin, balances, cart, employee, menu, order, pay, post, vendor, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Coffee', 'BEVERAGE', 10], ['Cold coffee', 'BEVERAGE', 30]]);
});
const toCabin = (a: Parameters<typeof pay>[0], c: object) => pay(a, '', c, { code: undefined, channel: 'CABIN', cabin: 'B-204' });

describe('limits', () => {
  it('T28 ₹100 of coffee at once is blocked, nothing taken, attempt recorded', async () => {
    const e = await employee();
    const r = await pay(e.agent, v.code, cart(items, [['Coffee', 10]]));
    expect(r.body).toMatchObject({ error: 'LIMIT_BLOCKED', detail: { atLeast: 10000 } });
    expect((await balances(e.id)).BEVERAGE).toBe(60000);
    expect((await pool.query('SELECT 1 FROM payment_attempts WHERE user_id = $1', [e.id])).rowCount).toBe(1);
  });
  it('T29 four ₹30 payments at once: three paid (two flagged), the fourth blocked', async () => {
    const e = await employee();
    const r = await Promise.all([1, 2, 3, 4].map(() => pay(e.agent, v.code, cart(items, [['Cold coffee', 1]]))));
    const paid = r.filter((x) => x.status === 201);
    expect(paid).toHaveLength(3);
    expect(paid.filter((x) => x.body.flagged)).toHaveLength(2);
    expect(r.find((x) => x.status === 409)!.body.error).toBe('LIMIT_BLOCKED');
  });
  it('T30 a ₹100 meeting order to the cabin waits for HR instead of being blocked', async () => {
    const e = await employee();
    const r = await toCabin(e.agent, cart(items, [['Coffee', 10]]));
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('UNDER_REVIEW');
    expect(await balances(e.id)).toMatchObject({ BEVERAGE: 50000, BEVERAGE_held: 10000 });
    expect((await post(boss.agent, `/api/admin/reviews/${r.body.id}/approve`)).status).toBe(200);
    expect((await order(r.body.id)).status).toBe('PLACED');
    expect(await balances(e.id)).toMatchObject({ BEVERAGE: 50000, BEVERAGE_held: 0 });
  });
  it('a held payment nobody answers is released after 30 minutes', async () => {
    const e = await employee();
    const r = await toCabin(e.agent, cart(items, [['Coffee', 10]]));
    await pool.query(`UPDATE jobs SET due_at = now() WHERE ref_key = $1`, [r.body.id]);
    await runDueJobs();
    expect((await order(r.body.id)).status).toBe('CANCELLED');
    expect(await balances(e.id)).toMatchObject({ BEVERAGE: 60000, BEVERAGE_held: 0 });
  });
  it('HR cannot approve their own held payment', async () => {
    const r = await toCabin(boss.agent, cart(items, [['Coffee', 10]]));
    expect((await post(boss.agent, `/api/admin/reviews/${r.body.id}/approve`)).body.error).toBe('OWN_ORDER');
  });
});
