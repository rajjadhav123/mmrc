// One test for each golden rule of section 6 not already covered by T1-T36, and the vendor read-only rule.
import { describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db';
import { saveSetting } from '../src/settings';
import { istAt, istDate, istPeriod } from '../src/time';
import { admin, cart, employee, menu, pay, post, put, request_, vendor } from './helpers';

describe('golden rules', () => {
  it('1: all money columns are whole paise', async () => {
    const r = await pool.query(`SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND column_name LIKE '%paise%'`);
    expect(r.rows.length).toBeGreaterThan(8);
    expect(r.rows.every((c) => c.data_type === 'integer')).toBe(true);
  });
  it('12: stored in UTC, days and months follow India', async () => {
    expect((await pool.query('SHOW timezone')).rows[0].TimeZone).toBe('UTC');
    const justAfterMidnightIST = new Date('2026-12-31T18:31:00Z');
    expect([istDate(justAfterMidnightIST), istPeriod(justAfterMidnightIST)]).toEqual(['2027-01-01', '2027-01']);
    expect(istAt('2027-01-01', '00:00').toISOString()).toBe('2026-12-31T18:30:00.000Z');
  });
  it('13 and 14: limits are settings, and HR and caterer changes are audited', async () => {
    const boss = await admin();
    const v = await vendor(boss);
    const items = await menu(boss, v, [['Chole', 'FOOD', 60]]);
    await put(boss.agent, '/api/admin/settings', { key: 'request_max_paise', value: 5000 });
    const e = await employee();
    expect((await request_(v, e.id, cart(items, [['Chole', 1]]))).body.error).toBe('REQUEST_TOO_BIG');
    await put(boss.agent, '/api/admin/settings', { key: 'request_max_paise', value: 20000 });
    expect((await put(boss.agent, '/api/admin/settings', { key: 'meal_hours', value: { BREAKFAST: ['12:00', '09:00'], LUNCH: null, SNACKS: null } })).status).toBe(400);
    const log = await pool.query(`SELECT action FROM audit_log WHERE actor_id = $1 OR entity_id = $2`, [boss.id, items.Chole.id]);
    expect(log.rows.map((r) => r.action)).toEqual(expect.arrayContaining(['SETTING', 'APPROVE_ITEM', 'SET_MENU', 'PROPOSE_ITEM']));
  });
  it('17: a refused payment never reaches the counter screen', async () => {
    const boss = await admin();
    const v = await vendor(boss);
    const items = await menu(boss, v, [['Kaapi', 'BEVERAGE', 100]]);
    const e = await employee();
    expect((await pay(e.agent, v.code, cart(items, [['Kaapi', 1]]))).body.error).toBe('LIMIT_BLOCKED');
    const screen = await v.agent.get('/api/vendor/counter');
    expect(screen.body.orders.filter((o: { user_id: string }) => o.user_id === e.id)).toEqual([]);
  });
  it('a vendor whose contract has ended can read but not change anything', async () => {
    const boss = await admin();
    const x = await vendor(boss);
    const items = await menu(boss, x, [['Kheer', 'FOOD', 30]]);
    await tx((db) => saveSetting(db, 'price_needs_approval', false, boss.id));
    await vendor(boss); // the next vendor goes live
    expect((await post(x.agent, '/api/vendor/menu', { itemId: items.Kheer.id, available: true })).body.error).toBe('CONTRACT_CLOSED');
    expect((await x.agent.get('/api/vendor/history')).status).toBe(200);
  });
});
