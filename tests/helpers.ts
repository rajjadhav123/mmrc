import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect } from 'vitest';
import { app } from '../src/app';
import { hash } from '../src/auth';
import { all, one, pool } from '../src/db';
import { balanceMismatches } from '../src/jobs';
import { ensureWallets } from '../src/money';

export const H = { 'x-requested-with': 'test' };
export type Agent = ReturnType<typeof request.agent>;
export const uid = () => randomUUID().slice(0, 8);
export const post = (a: Agent, url: string, body: object = {}) => a.post(url).set(H).send(body);
export const put = (a: Agent, url: string, body: object = {}) => a.put(url).set(H).send(body);

async function user(roles: string[], extra: Record<string, unknown> = {}) {
  const tag = uid();
  const u = { name: `Person ${tag}`, emp_code: `E${tag}`, email: `${tag}@example.org`, account_type: 'M365', pin: '1234', ...extra };
  const id = (await one(pool, `INSERT INTO users (account_type, emp_code, name, email, pin_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [u.account_type, u.emp_code, u.name, u.email, u.pin ? await hash(String(u.pin)) : null])).id as string;
  for (const r of roles) await pool.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [id, r]);
  return { id, ...(u as { name: string; emp_code: string; email: string }) };
}
export async function login(email: string) {
  const agent = request.agent(app);
  expect((await post(agent, '/auth/test-login', { email })).status).toBe(200);
  return agent;
}
export async function employee(o: { sodexo?: boolean } = {}) {
  const u = await user(['EMPLOYEE']);
  if (o.sodexo) await pool.query(`INSERT INTO employee_plans SELECT $1, '2000-01', id FROM plans WHERE name = 'Sodexo / Pluxee'`, [u.id]);
  return { ...u, agent: await login(u.email) };
}
export async function admin() {
  const u = await user(['ADMIN', 'EMPLOYEE']);
  return { ...u, agent: await login(u.email) };
}

export type Vendor = Awaited<ReturnType<typeof vendor>>;
export async function vendor(boss: Awaited<ReturnType<typeof admin>>, goLive = true) {
  const userId = `c${uid()}`;
  const made = await post(boss.agent, '/api/admin/caterers', { vendor: `Vendor ${userId}`, userId });
  expect(made.status).toBe(201);
  await pool.query('UPDATE users SET must_change = false WHERE username = $1', [userId]);
  const agent = request.agent(app);
  expect((await post(agent, '/auth/login', { userId, password: made.body.password })).status).toBe(200);
  const vendorId = (await one(pool, 'SELECT vendor_id FROM vendor_users vu JOIN users u ON u.id = vu.user_id WHERE username = $1', [userId])).vendor_id as string;
  let code = '';
  if (goLive) code = (await post(boss.agent, `/api/admin/vendors/${vendorId}/go-live`)).body.code;
  const token = code ? (await one(pool, 'SELECT token FROM qr_codes WHERE counter_code = $1', [code])).token as string : '';
  return { agent, vendorId, userId, code, token };
}

export type Items = Record<string, { id: string; price: number; category: 'FOOD' | 'BEVERAGE' }>;
export async function menu(boss: Awaited<ReturnType<typeof admin>>, v: Vendor, list: [string, 'FOOD' | 'BEVERAGE', number][]): Promise<Items> {
  const out: Items = {};
  for (const [name, category, price] of list) {
    const r = await post(v.agent, '/api/vendor/items', { name, category, price });
    expect(r.status).toBe(201);
    await post(boss.agent, `/api/admin/items/${r.body.id}/approve`, { category });
    expect((await post(v.agent, '/api/vendor/menu', { itemId: r.body.id, available: true })).status).toBe(200);
    out[name] = { id: r.body.id, price: price * 100, category };
  }
  return out;
}
export function cart(items: Items, want: [string, number][]) {
  const lines = want.map(([n, qty]) => ({ ...items[n], qty }));
  const cats = new Set(lines.map((l) => l.category));
  return { items: lines.map((l) => ({ id: l.id, qty: l.qty })), expectedTotalPaise: lines.reduce((a, l) => a + l.price * l.qty, 0),
    shownType: cats.size > 1 ? 'MIXED' : [...cats][0] };
}
export const pay = (a: Agent, code: string, c: object, extra: object = {}, key: string = randomUUID()) =>
  a.post('/api/orders').set(H).set('idempotency-key', key).send({ code, pin: '1234', ...c, ...extra });
export const request_ = (v: Vendor, userId: string, c: object, helperName = 'Ramesh') =>
  v.agent.post('/api/vendor/requests').set(H).set('idempotency-key', randomUUID()).send({ userId, helperName, ...c });

export async function balances(userId: string, period?: string) {
  await ensureWallets(userId);
  const rows = await all(pool, `SELECT category, balance_paise - reserved_paise AS free, reserved_paise AS held FROM wallets
    WHERE user_id = $1 AND period = coalesce($2, to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'))`, [userId, period ?? null]);
  return Object.fromEntries(rows.flatMap((r) => [[r.category, r.free], [`${r.category}_held`, r.held]])) as Record<string, number>;
}
export const setFood = async (boss: Awaited<ReturnType<typeof admin>>, userId: string, rupees: number) => {
  const b = await balances(userId);
  await post(boss.agent, '/api/admin/adjustments', { userId, category: 'FOOD', amountPaise: rupees * 100 - b.FOOD, reason: 'test setup' });
};
export const setTea = async (boss: Awaited<ReturnType<typeof admin>>, userId: string, rupees: number) => {
  const b = await balances(userId);
  await post(boss.agent, '/api/admin/adjustments', { userId, category: 'BEVERAGE', amountPaise: rupees * 100 - b.BEVERAGE, reason: 'test setup' });
};
export const ledgerOk = async () => expect(await balanceMismatches()).toEqual([]);
export const order = (id: string) => one(pool, 'SELECT * FROM orders WHERE id = $1', [id]);
