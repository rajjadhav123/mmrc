import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { one, pool } from '../src/db';
import { notify, sendOutbox, setMailer } from '../src/notify';
import { admin, balances, cart, employee, H, ledgerOk, menu, post, request_, vendor } from './helpers';

const signIn = async (userId: string, password: string) => {
  const a = request.agent((await import('../src/app')).app);
  return { a, status: (await post(a, '/auth/login', { userId, password })).status };
};

describe('v8 fixes', () => {
  it('HR resets a caterer password and adds a second login; both stay signed in', async () => {
    const boss = await admin(), v = await vendor(boss);
    const userId = `t${randomUUID().slice(0, 8)}`;
    const second = await post(boss.agent, `/api/admin/vendors/${v.vendorId}/logins`, { userId });
    expect(second.status).toBe(201);
    const phone = await signIn(userId, second.body.password);
    expect(phone.status).toBe(200);
    expect((await v.agent.get('/api/me').set(H)).status).toBe(200);
    const c = await one(pool, 'SELECT id FROM users WHERE username = $1', [v.userId]);
    const reset = await post(boss.agent, `/api/admin/vendor-logins/${c.id}/password`);
    expect(reset.status).toBe(200);
    expect((await v.agent.get('/api/me')).status).toBe(401);
    expect((await signIn(v.userId, reset.body.password)).status).toBe(200);
    expect((await phone.a.get('/api/me')).status).toBe(200);
    expect((await post(boss.agent, `/api/admin/vendor-logins/${boss.id}/password`)).status).toBe(404);
    expect((await post(v.agent, `/api/admin/vendors/${v.vendorId}/logins`, { userId: 'nope123' })).status).not.toBe(201);
  });

  it('HR can decide a request nobody answered, but not a fresh one', async () => {
    const boss = await admin(), v = await vendor(boss), e = await employee();
    const items = await menu(boss, v, [['Dosa', 'FOOD', 40]]);
    const r = await request_(v, e.id, cart(items, [['Dosa', 1]]));
    expect((await post(boss.agent, `/api/admin/stuck-requests/${r.body.id}`)).status).toBe(409);
    await pool.query(`UPDATE orders SET created_at = now() - interval '2 days' WHERE id = $1`, [r.body.id]);
    expect((await post(boss.agent, `/api/admin/stuck-requests/${r.body.id}`)).status).toBe(200);
    const d = (await boss.agent.get('/api/admin/disputes')).body.find((x: { order_id: string }) => x.order_id === r.body.id);
    expect((await post(boss.agent, `/api/admin/disputes/${d.id}/decide`, { food: 4000, reason: 'Confirmed with helper' })).status).toBe(200);
    expect(await balances(e.id)).toMatchObject({ FOOD: 96000, FOOD_held: 0 });
    await ledgerOk();
  });

  it('email is still sent after a long outage', async () => {
    const e = await employee();
    await pool.query(`UPDATE notifications SET sent_at = now() WHERE sent_at IS NULL`);
    await notify(pool, [e.id], { subject: 'Outage test', message: 'x', channels: ['EMAIL'] });
    await pool.query(`UPDATE notifications SET attempts = 40, created_at = now() - interval '8 days' WHERE subject = 'Outage test'`);
    setMailer(async () => { throw new Error('down'); });
    await sendOutbox();
    expect((await one(pool, `SELECT attempts, sent_at FROM notifications WHERE subject = 'Outage test'`))).toMatchObject({ attempts: 41, sent_at: null });
    await pool.query(`UPDATE notifications SET send_after = now() WHERE subject = 'Outage test'`);
    setMailer(async () => {});
    await sendOutbox();
    expect((await one(pool, `SELECT sent_at FROM notifications WHERE subject = 'Outage test'`)).sent_at).not.toBeNull();
    setMailer(null);
  });
});
