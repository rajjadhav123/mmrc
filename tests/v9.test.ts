// v9 (HR change request): own money after tokens, per-order settlement, delivery status, cards, payment QR.
import QRCode from 'qrcode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cardText } from '../src/cards';
import { pool } from '../src/db';
import { H, admin, balances, cart, employee, ledgerOk, menu, pay, post, put, request_, setFood, setTea, vendor, type Agent, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Thali', 'FOOD', 50], ['Chai', 'BEVERAGE', 10]]);
});
afterAll(ledgerOk);

const broke = async (food = 0, tea = 0) => {
  const e = await employee();
  await setFood(boss, e.id, food);
  await setTea(boss, e.id, tea);
  return e;
};
const own = (a: Agent, want: [string, number][], due: number, extra: object = {}) => pay(a, v.code, { ...cart(items, want), expectedDuePaise: due }, extra);
const outstanding = async (a: Agent) => (await a.get('/api/wallets')).body.outstanding as number;
const collect = (action: string, orderIds: string[], method?: string) => post(v.agent, `/api/vendor/dues/${action}`, { orderIds, method });
const cabin = { channel: 'CABIN', cabin: '301' };
const step = (orderId: string, what: string) => post(v.agent, `/api/vendor/orders/${orderId}/${what}`);

describe('own money after the tokens', () => {
  it('with both wallets empty the order goes through, is owed to the canteen, and MMRC pays nothing', async () => {
    const e = await broke();
    expect((await pay(e.agent, v.code, cart(items, [['Thali', 1]]))).body).toMatchObject({ error: 'DUE_CHANGED', detail: { due: 5000 } }); // never silently
    const r = await own(e.agent, [['Thali', 1]], 5000);
    expect(r.body).toMatchObject({ status: 'PAID', pays: 5000, owed: 5000 });
    expect((await pool.query('SELECT count(*)::int AS n FROM ledger WHERE order_id = $1', [r.body.id])).rows[0].n).toBe(0);
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 0 });
    expect(await outstanding(e.agent)).toBe(5000);
  });
  it('only the part neither wallet has is owed', async () => {
    const e = await broke(20, 5);
    expect((await own(e.agent, [['Thali', 1]], 2500)).body).toMatchObject({ pays: 2500 });
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 0 });
  });
  it('a helper’s order can never create a debt', async () => {
    const e = await broke(20, 0);
    expect((await request_(v, e.id, cart(items, [['Thali', 1]]))).body).toMatchObject({ error: 'INSUFFICIENT', detail: { short: 3000 } });
  });
  it('a change to a helper’s order that used both wallets still adds up', async () => {
    const e = await broke(20, 100);
    const r = await request_(v, e.id, cart(items, [['Thali', 1], ['Chai', 2]])); // ₹20 food + ₹50 tea held
    expect(r.status).toBe(201);
    const chai = r.body.items.find((i: { name: string }) => i.name === 'Chai'), thali = r.body.items.find((i: { name: string }) => i.name === 'Thali');
    expect((await post(e.agent, `/api/requests/${r.body.id}/change`, { lines: [{ id: thali.id, qty: 1 }, { id: chai.id, qty: 1 }] })).status).toBe(200);
    expect((await post(v.agent, `/api/vendor/requests/${r.body.id}/accept`)).status).toBe(200);
    expect(await balances(e.id)).toMatchObject({ FOOD: 0, BEVERAGE: 6000, FOOD_held: 0, BEVERAGE_held: 0 });
  });
  it('each order can be paid on its own, and only the canteen can confirm', async () => {
    const e = await broke();
    const a = (await own(e.agent, [['Thali', 1]], 5000)).body.id as string, b = (await own(e.agent, [['Chai', 1]], 1000)).body.id as string;
    const ref = String(Date.now()).slice(-12);
    expect((await post(e.agent, '/api/dues/claim', { orderIds: [b], ref })).status).toBe(201);
    expect((await e.agent.get('/api/wallets')).body).toMatchObject({ outstanding: 6000, waiting: 1000 }); // a claim alone clears nothing
    expect((await post(e.agent, '/api/dues/claim', { orderIds: [a], ref })).body.error).toBe('REF_USED');
    expect((await post(e.agent, '/api/vendor/dues/received', { orderIds: [b] })).status).toBe(403);
    expect((await collect('received', [b])).status).toBe(200);
    expect(await outstanding(e.agent)).toBe(5000); // the thali is still "later"
    expect((await post(e.agent, '/api/dues/claim', { orderIds: [a] })).status).toBe(201);
    expect((await collect('not-received', [a])).status).toBe(200);
    expect((await e.agent.get('/api/dues')).body).toMatchObject({ total: 5000, vendors: [{ orders: [{ id: a, claimed: false }] }] });
    expect((await collect('received', [a], 'CASH')).status).toBe(200);
    expect(await outstanding(e.agent)).toBe(0);
    expect((await collect('received', [a])).body.error).toBe('NOTHING_DUE');
    const other = await vendor(boss, false);
    expect((await post(other.agent, '/api/vendor/dues/received', { orderIds: [a] })).status).toBe(404);
  });
  it('a paid order that is then cancelled is flagged for the canteen to return', async () => {
    const e = await broke();
    const id = (await own(e.agent, [['Thali', 1]], 5000, cabin)).body.id as string;
    await collect('received', [id], 'CASH');
    expect((await post(e.agent, `/api/orders/${id}/cancel`)).status).toBe(200);
    const row = async () => (await v.agent.get('/api/vendor/dues')).body.find((r: { id: string }) => r.id === id);
    expect(await row()).toMatchObject({ owed: 0, to_return: 5000 });
    expect((await collect('returned', [id])).status).toBe(200);
    expect(await row()).toBeUndefined();
  });
  it('money sent for an order that was then cancelled is still listed, to be returned', async () => {
    const e = await broke();
    const id = (await own(e.agent, [['Thali', 1]], 5000, cabin)).body.id as string;
    await post(e.agent, '/api/dues/claim', { orderIds: [id] });
    await post(e.agent, `/api/orders/${id}/cancel`);
    const row = async () => (await v.agent.get('/api/vendor/dues')).body.find((r: { id: string }) => r.id === id);
    expect(await row()).toMatchObject({ claimed: true, claim: 5000, owed: 0 });
    await collect('received', [id]);
    expect(await row()).toMatchObject({ claimed: false, to_return: 5000 });
  });
  it('the statement lists what the person paid from their own pocket', async () => {
    const e = await broke();
    await own(e.agent, [['Chai', 2]], 2000);
    const csv = (await e.agent.get('/api/statement?format=csv')).text;
    expect(csv).toContain('Your own money');
    expect(csv).toContain('2 × Chai');
  });
  it('the canteen and HR can download the list to collect from', async () => {
    const e = await broke();
    await own(e.agent, [['Chai', 1]], 1000);
    for (const format of ['pdf', 'xlsx', 'csv']) expect((await v.agent.get(`/api/vendor/dues?format=${format}`)).status).toBe(200);
    expect((await v.agent.get('/api/vendor/dues?format=csv')).text).toContain(e.name);
    expect((await boss.agent.get('/api/admin/reports/dues?format=csv')).text).toContain(e.name);
    expect((await boss.agent.get('/api/admin/reports/vendor-settlement?format=json')).status).toBe(200);
  });
  it('tea/coffee limits count tokens only, not what a person pays themselves', async () => {
    const e = await broke();
    expect((await own(e.agent, [['Chai', 12]], 12000)).body).toMatchObject({ status: 'PAID', flagged: false });
  });
  it('HR can cap how much one person owes; off by default', async () => {
    await put(boss.agent, '/api/admin/settings', { key: 'due_limit_paise', value: 6000 });
    const e = await broke();
    expect((await own(e.agent, [['Thali', 1]], 5000)).status).toBe(201);
    expect((await own(e.agent, [['Thali', 1]], 5000)).body).toMatchObject({ error: 'DUE_LIMIT', detail: { limit: 6000, owed: 5000 } });
    await put(boss.agent, '/api/admin/settings', { key: 'due_limit_paise', value: 0 });
  });
  it('HR can cancel the employee’s share in a dispute', async () => {
    const e = await broke();
    const id = (await own(e.agent, [['Thali', 1]], 5000, cabin)).body.id as string;
    await step(id, 'accept'); await step(id, 'ready'); await step(id, 'deliver');
    await post(e.agent, `/api/orders/${id}/dispute`, { reason: 'Not received' });
    const d = (await boss.agent.get('/api/admin/disputes')).body.find((x: { order_id: string }) => x.order_id === id);
    expect(d.due).toBe(5000);
    expect((await post(boss.agent, `/api/admin/disputes/${d.id}/decide`, { due: 0, reason: 'Canteen agrees' })).status).toBe(200);
    expect((await e.agent.get(`/api/orders/${id}`)).body).toMatchObject({ status: 'REFUNDED', owed: 0 });
  });
});

describe('delivery status', () => {
  it('cabin: preparing, ready, out for delivery, delivered', async () => {
    const e = await employee();
    const id = (await pay(e.agent, v.code, cart(items, [['Thali', 1]]), cabin)).body.id as string;
    await step(id, 'accept');
    expect((await step(id, 'out')).body.error).toBe('ALREADY_DECIDED');
    await step(id, 'ready');
    expect((await step(id, 'out')).status).toBe(200);
    expect((await e.agent.get('/api/orders?open=1')).body[0].status).toBe('OUT_FOR_DELIVERY');
    expect((await v.agent.get('/api/vendor/counter')).body.queue.map((o: { id: string }) => o.id)).toContain(id);
    expect((await step(id, 'deliver')).status).toBe(200);
  });
  it('pickup orders are never “out for delivery”', async () => {
    const e = await employee();
    const id = (await pay(e.agent, v.code, cart(items, [['Chai', 1]]), { channel: 'PICKUP' })).body.id as string;
    await step(id, 'accept'); await step(id, 'ready');
    expect((await step(id, 'out')).body.error).toBe('NOT_CABIN');
  });
});

describe('Café Card', () => {
  const seedOf = async (userId: string) => (await pool.query('SELECT seed FROM cafe_cards WHERE user_id = $1 AND revoked_at IS NULL', [userId])).rows[0]?.seed as string;
  it('an employee gets and sees their own card; the counter accepts it; own share needs a second yes', async () => {
    const e = await broke();
    expect((await e.agent.get('/api/me/card')).body.state).toBe('NONE');
    expect((await post(e.agent, '/api/me/card')).body).toMatchObject({ state: 'READY', empCode: e.emp_code });
    const seed = await seedOf(e.id);
    await post(e.agent, '/api/me/card');
    expect(await seedOf(e.id)).toBe(seed); // opening it again keeps the same card
    expect((await post(v.agent, '/api/vendor/card/lookup', { card: cardText(seed) })).body.name).toBe(e.name);
    const tap = (due: number) => v.agent.post('/api/vendor/card/pay').set(H).set('idempotency-key', `card-${seed.slice(0, 20)}`)
      .send({ card: cardText(seed), pin: '1234', ...cart(items, [['Chai', 1]]), expectedDuePaise: due });
    expect((await tap(0)).body).toMatchObject({ error: 'DUE_CHANGED', detail: { due: 1000 } });
    expect((await tap(1000)).body.order).toMatchObject({ method: 'CARD', owed: 1000 });
  });
  it('a card HR blocked stays blocked, and an old printed card is replaced only on request', async () => {
    const e = await employee();
    await post(e.agent, '/api/me/card');
    await post(boss.agent, `/api/admin/employees/${e.id}/card/block`);
    expect((await e.agent.get('/api/me/card')).body.state).toBe('BLOCKED');
    expect((await post(e.agent, '/api/me/card', { replace: true })).body.error).toBe('CARD_BLOCKED');
    const old = await employee();
    await pool.query('INSERT INTO cafe_cards (user_id, token_hash, issued_by) VALUES ($1, $2, $3)', [old.id, `v8-${old.id}`, boss.id]);
    expect((await post(old.agent, '/api/me/card')).body.state).toBe('PRINTED');
    expect((await post(old.agent, '/api/me/card', { replace: true })).body.state).toBe('READY');
  });
  it('HR prints everyone’s card in one go', async () => {
    const e = await employee();
    const r = await post(boss.agent, '/api/admin/cards/print');
    expect(r.status).toBe(200);
    expect(r.body.cards.find((c: { empCode: string }) => c.empCode === e.emp_code).svg).toContain('<svg');
    expect(r.body.skipped).toMatchObject({ blocked: expect.any(Number), noPin: expect.any(Number) });
    expect((await e.agent.get('/api/me/card')).body.state).toBe('READY');
  });
});

describe('the canteen’s UPI QR', () => {
  const upload = (png: Buffer, query = '') => v.agent.post(`/api/vendor/payment-qr${query}`).set(H).set('content-type', 'image/png').send(png);
  it('is read from the picture and shown to employees only after HR approves it', async () => {
    const e = await broke();
    await own(e.agent, [['Chai', 1]], 1000);
    const qr = await QRCode.toBuffer('upi://pay?pa=canteen@okaxis&pn=Sharma%20Caterers', { width: 500 });
    expect((await upload(await QRCode.toBuffer('https://example.org'))).body.error).toBe('NOT_UPI_QR');
    expect((await upload(qr, '?upiId=someone@else')).body.error).toBe('UPI_MISMATCH');
    expect((await upload(qr)).body).toEqual({ upiId: 'canteen@okaxis', payee: 'Sharma Caterers' });
    const shown = async () => (await e.agent.get('/api/dues')).body.vendors[0].qr;
    expect(await shown()).toBeNull();
    const [waiting] = (await boss.agent.get('/api/admin/payment-qrs')).body;
    expect(waiting).toMatchObject({ upiId: 'canteen@okaxis', readFromQr: true });
    expect((await post(e.agent, `/api/admin/payment-qrs/${waiting.id}/approve`)).status).toBe(403);
    expect((await post(boss.agent, `/api/admin/payment-qrs/${waiting.id}/approve`)).status).toBe(200);
    expect(await shown()).toMatchObject({ upiId: 'canteen@okaxis', payee: 'Sharma Caterers' });
  });
});
