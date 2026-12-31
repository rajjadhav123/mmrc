// T22 and T23: the server is killed (not shut down) in the middle of work.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { admin, balances, cart, employee, ledgerOk, menu, request_, vendor } from './helpers';

const PORT = 3917;
const base = `http://127.0.0.1:${PORT}`;
async function server(): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) return p;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}
const stop = (p: ChildProcess) => new Promise((r) => { p.once('exit', r); p.kill('SIGKILL'); });
const login = async (email: string) => {
  const r = await fetch(`${base}/auth/test-login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 't' }, body: JSON.stringify({ email }) });
  return r.headers.getSetCookie()[0].split(';')[0];
};

describe('restarts', () => {
  it('T22 a killed server leaves every payment either fully charged or not at all', async () => {
    const boss = await admin();
    const v = await vendor(boss);
    const items = await menu(boss, v, [['Misal', 'FOOD', 45]]);
    const people = await Promise.all(Array.from({ length: 8 }, () => employee()));
    const p = await server();
    const cookies = await Promise.all(people.map((e) => login(e.email)));
    const keys: { user: string; cookie: number; key: string }[] = [];
    const calls = people.flatMap((e, i) => [1, 2, 3].map(() => {
      const key = randomUUID();
      keys.push({ user: e.id, cookie: i, key });
      return fetch(`${base}/api/orders`, { method: 'POST', headers: { cookie: cookies[i], 'content-type': 'application/json', 'x-requested-with': 't', 'idempotency-key': key },
        body: JSON.stringify({ code: v.code, pin: '1234', ...cart(items, [['Misal', 1]]) }) }).catch(() => null);
    }));
    // kill as soon as the first few payments are saved, while others are still running
    for (let i = 0; i < 500; i++) {
      const n = (await pool.query('SELECT count(*)::int AS n FROM orders WHERE user_id = ANY($1)', [people.map((e) => e.id)])).rows[0].n;
      if (n >= 3) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    await stop(p);
    await Promise.all(calls);
    const rows = (await pool.query(`SELECT o.id, o.user_id, o.total_paise, (SELECT coalesce(-sum(amount_paise), 0)::int FROM ledger WHERE order_id = o.id) AS taken
      FROM orders o WHERE o.user_id = ANY($1)`, [people.map((e) => e.id)])).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.taken === r.total_paise)).toBe(true);
    for (const e of people) expect((await balances(e.id)).FOOD).toBe(100000 - 4500 * rows.filter((r) => r.user_id === e.id).length);
    await ledgerOk();
    // after the restart the phone asks again with the same key: it learns the true result and is never charged twice
    const again = await server();
    const k = keys[0];
    const cookie = await login(people[k.cookie].email);
    const known = await fetch(`${base}/api/orders/by-key/${k.key}`, { headers: { cookie } });
    expect([200, 404]).toContain(known.status);
    const before = (await balances(k.user)).FOOD;
    const retry = await fetch(`${base}/api/orders`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 't', 'idempotency-key': k.key },
      body: JSON.stringify({ code: v.code, pin: '1234', ...cart(items, [['Misal', 1]]) }) });
    expect(retry.status).toBe(201);
    expect((await balances(k.user)).FOOD).toBe(known.status === 200 ? before : before - 4500);
    await stop(again);
    console.log(`    T22: ${rows.length} of ${keys.length} payments were saved before the kill; all consistent`);
  });
  it('T23 timers survive a restart', async () => {
    const boss = await admin();
    const v = await vendor(boss);
    const items = await menu(boss, v, [['Pohe', 'FOOD', 20]]);
    const e = await employee();
    const r = await request_(v, e.id, cart(items, [['Pohe', 1]]));
    await pool.query(`UPDATE jobs SET due_at = now() WHERE ref_key = $1 AND job_type = 'request_email'`, [r.body.id]);
    const p = await server(); // a fresh process picks the due timer up from the database
    let sent = 0;
    for (let i = 0; i < 100 && !sent; i++) {
      sent = (await pool.query(`SELECT 1 FROM notifications WHERE order_id = $1 AND channel = 'EMAIL'`, [r.body.id])).rowCount ?? 0;
      await new Promise((res) => setTimeout(res, 100));
    }
    await stop(p);
    expect(sent).toBe(1);
  });
});
