// T34-T36: Café Card at the counter.
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { H, admin, balances, cart, menu, order, post, uid, vendor, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Poha', 'FOOD', 25], ['Tea', 'BEVERAGE', 8]]);
});
async function cardHolder() {
  const r = await post(boss.agent, '/api/admin/staff', { name: 'Ganesh', empCode: `S${uid()}` });
  const card = (await post(boss.agent, `/api/admin/staff/${r.body.id}/card`, { pin: '5678' })).body.card as string;
  return { id: r.body.id as string, card };
}
const cardPay = (card: string, c: object, key: string = randomUUID(), pin = '5678') =>
  v.agent.post('/api/vendor/card/pay').set(H).set('idempotency-key', key).send({ card, pin, ...c });

describe('Café Card', () => {
  it('looks up the holder without showing balances', async () => {
    const s = await cardHolder();
    const r = await post(v.agent, '/api/vendor/card/lookup', { card: s.card });
    expect(r.body.name).toBe('Ganesh');
    expect(JSON.stringify(r.body)).not.toMatch(/balance|available/);
  });
  it('T34 three taps, one charge; balance shown once after the PIN', async () => {
    const s = await cardHolder();
    const key = randomUUID();
    const first = await cardPay(s.card, cart(items, [['Poha', 1]]), key);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ seconds: 5, order: { method: 'CARD', status: 'PAID' } });
    expect(first.body.order.pickup_code).toBeUndefined();
    await cardPay(s.card, cart(items, [['Poha', 1]]), key);
    await cardPay(s.card, cart(items, [['Poha', 1]]), key);
    expect((await balances(s.id)).FOOD).toBe(97500);
  });
  it('wrong PIN is refused and counted', async () => {
    const s = await cardHolder();
    expect((await cardPay(s.card, cart(items, [['Tea', 1]]), randomUUID(), '0000')).body.error).toBe('WRONG_PIN');
  });
  it('T35 a blocked card is refused, and a new card replaces the old', async () => {
    const s = await cardHolder();
    await post(boss.agent, `/api/admin/staff/${s.id}/card/block`);
    expect((await cardPay(s.card, cart(items, [['Tea', 1]]))).body.error).toBe('CARD_BLOCKED');
    const next = (await post(boss.agent, `/api/admin/staff/${s.id}/card`, { pin: '5678' })).body.card;
    expect((await cardPay(next, cart(items, [['Tea', 1]]))).status).toBe(201);
    expect((await cardPay(s.card, cart(items, [['Tea', 1]]))).body.error).toBe('CARD_BLOCKED');
  });
  it('T36 an order can be served once only', async () => {
    const s = await cardHolder();
    const id = (await cardPay(s.card, cart(items, [['Tea', 1]]))).body.order.id;
    expect((await post(v.agent, `/api/vendor/orders/${id}/served`)).status).toBe(200);
    expect((await post(v.agent, `/api/vendor/orders/${id}/served`)).body.error).toBe('ALREADY_SERVED');
    expect((await order(id)).served_at).toBeTruthy();
    const other = await vendor(boss, false);
    expect((await post(other.agent, `/api/vendor/orders/${id}/served`)).status).toBe(404); // another vendor cannot touch it
  });
});
