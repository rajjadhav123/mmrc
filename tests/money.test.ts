// Section 29: T1-T11, T24, T27 and the golden rules that the database itself enforces.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { ensureAllWallets } from '../src/money';
import { admin, balances, cart, employee, ledgerOk, menu, pay, post, request_, setFood, setTea, uid, vendor, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Dosa', 'FOOD', 40], ['Coffee', 'BEVERAGE', 15], ['Lunch', 'FOOD', 600], ['Vada', 'FOOD', 10], ['Meal', 'FOOD', 20]]);
});
afterAll(ledgerOk); // T24: every balance equals its ledger total

describe('wallets', () => {
  it('T1 mixed order debits both wallets', async () => {
    const e = await employee();
    const r = await pay(e.agent, v.code, cart(items, [['Dosa', 1], ['Coffee', 1]]));
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'PAID', basket_type: 'MIXED', total_paise: 5500 });
    expect(r.body.txn_id).toMatch(/^MC-\d{8}-\d{6}$/);
    expect(await balances(e.id)).toMatchObject({ FOOD: 96000, BEVERAGE: 58500 });
  });
  it('T2 and T3 (HR, v9) when one wallet is short the other covers it', async () => {
    const e = await employee();
    await setFood(boss, e.id, 30);
    const r = await pay(e.agent, v.code, cart(items, [['Dosa', 1], ['Coffee', 1]]));
    expect(r.body).toMatchObject({ status: 'PAID', pays: 0 });
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 57500 }); // ₹15 coffee and ₹10 of the dosa
    expect((await pay(e.agent, v.code, cart(items, [['Dosa', 1]]))).status).toBe(201);
    expect((await balances(e.id)).BEVERAGE).toBe(53500);
  });
  it('T4 (HR, v9) a Sodexo holder buys food with tea tokens and still gets no food wallet', async () => {
    const e = await employee({ sodexo: true });
    expect((await pay(e.agent, v.code, cart(items, [['Dosa', 1]]))).status).toBe(201);
    expect(await balances(e.id)).toMatchObject({ BEVERAGE: 56000 });
    expect((await balances(e.id)).FOOD).toBeUndefined();
  });
  it('T5 the same request sent again charges once', async () => {
    const e = await employee();
    const key = `k-${uid()}-${uid()}`;
    const [a, b] = await Promise.all([pay(e.agent, v.code, cart(items, [['Dosa', 1]]), {}, key), pay(e.agent, v.code, cart(items, [['Dosa', 1]]), {}, key)]);
    const c = await pay(e.agent, v.code, cart(items, [['Dosa', 1]]), {}, key);
    expect([a.status, b.status, c.status]).toEqual([201, 201, 201]);
    expect(new Set([a.body.id, b.body.id, c.body.id]).size).toBe(1);
    expect((await balances(e.id)).FOOD).toBe(96000);
  });
  it('T6 and T7 simultaneous payments never overspend', async () => {
    const e = await employee(); // ₹1,000 + ₹600: room for two ₹600 lunches, not three
    const three = await Promise.all([1, 2, 3].map(() => pay(e.agent, v.code, cart(items, [['Lunch', 1]]))));
    expect(three.map((r) => r.status).sort()).toEqual([201, 201, 409]);
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 40000 });
    await setFood(boss, e.id, 30);
    await setTea(boss, e.id, 20);
    const twenty = await Promise.all(Array.from({ length: 20 }, () => pay(e.agent, v.code, cart(items, [['Vada', 1]]))));
    expect(twenty.filter((r) => r.status === 201)).toHaveLength(5);
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 0 });
  });
  it('T8 money on hold cannot be spent again', async () => {
    const e = await employee();
    await setFood(boss, e.id, 60);
    await setTea(boss, e.id, 0);
    expect((await request_(v, e.id, cart(items, [['Dosa', 1], ['Vada', 1]]))).status).toBe(201); // reserves ₹50
    expect(await balances(e.id)).toMatchObject({ FOOD: 1000, FOOD_held: 5000 });
    expect((await pay(e.agent, v.code, cart(items, [['Meal', 1]]))).body).toMatchObject({ error: 'DUE_CHANGED', detail: { due: 1000 } });
  });
  it('T9 and T10 the server price is used, and old receipts keep their price', async () => {
    const e = await employee();
    const wrong = { ...cart(items, [['Dosa', 1]]), expectedTotalPaise: 100 };
    expect((await pay(e.agent, v.code, wrong)).body).toMatchObject({ error: 'PRICE_CHANGED', detail: { total: 4000 } });
    const r = await pay(e.agent, v.code, cart(items, [['Dosa', 1]]));
    await post(v.agent, '/api/vendor/menu', { itemId: items.Dosa.id, price: 45, available: true });
    const again = await e.agent.get(`/api/orders/${r.body.id}`);
    expect(again.body.items[0].price).toBe(4000);
    await post(v.agent, '/api/vendor/menu', { itemId: items.Dosa.id, price: 40, available: true });
  });
  it('T11 releasing twice, or catching up later, credits once', async () => {
    const e = await employee();
    await Promise.all([ensureAllWallets(), ensureAllWallets()]);
    await post(boss.agent, '/api/admin/releases');
    await post(boss.agent, '/api/admin/releases');
    const n = await pool.query(`SELECT count(*)::int AS n FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE w.user_id = $1 AND l.entry_type = 'ALLOCATION'`, [e.id]);
    expect(n.rows[0].n).toBe(2); // one per wallet
    expect(await balances(e.id)).toMatchObject({ FOOD: 100000, BEVERAGE: 60000 });
  });
  it('T27 a tea/coffee payment shown as Food is refused', async () => {
    const e = await employee();
    const r = await pay(e.agent, v.code, { ...cart(items, [['Coffee', 1]]), shownType: 'FOOD' });
    expect(r.body).toMatchObject({ error: 'CATEGORY_MISMATCH', detail: { basket: 'BEVERAGE' } });
    expect((await balances(e.id)).BEVERAGE).toBe(60000);
    const log = await pool.query('SELECT reason_code FROM payment_attempts WHERE user_id = $1', [e.id]);
    expect(log.rows).toEqual([{ reason_code: 'CATEGORY_MISMATCH' }]);
  });
});

describe('the database itself refuses bad changes', () => {
  it('ledger and audit log are append-only, even for the app user', async () => {
    await expect(pool.query('UPDATE ledger SET amount_paise = 0')).rejects.toThrow(/permission|append-only/);
    await expect(pool.query('DELETE FROM audit_log')).rejects.toThrow(/permission|append-only/);
  });
  it('a wallet cannot go below zero', async () => {
    await expect(pool.query('UPDATE wallets SET balance_paise = -1')).rejects.toThrow(/check constraint/);
  });
  it('an approved item cannot change category or name, or be reopened', async () => {
    await expect(pool.query(`UPDATE items SET category = 'BEVERAGE' WHERE id = $1`, [items.Dosa.id])).rejects.toThrow(/category/);
    await expect(pool.query(`UPDATE items SET name = 'Coffee' WHERE id = $1`, [items.Dosa.id])).rejects.toThrow(/fixed/);
    await expect(pool.query(`UPDATE items SET approval = 'PENDING' WHERE id = $1`, [items.Dosa.id])).rejects.toThrow(/fixed/);
  });
});
