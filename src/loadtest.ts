// T26: a lunch rush on its own temporary database (your data is not touched). `npm run loadtest -- 30`
// 30 = people confirming in the very same second. 2,000 people over a 30-minute lunch is about 1 per second.
import { randomUUID } from 'node:crypto';

const N = Math.min(Number(process.argv[2] ?? 30), 2000);
const onDb = (url: string) => { const u = new URL(url); u.pathname = '/cafe_load'; return u.toString(); };
process.env.DATABASE_URL = onDb(process.env.DATABASE_URL!);
process.env.MIGRATE_URL = onDb(process.env.MIGRATE_URL!);
Object.assign(process.env, { NODE_ENV: 'test', ENABLE_TEST_LOGIN: 'true', TLS_CERT: '' });

const { connect, createDatabaseIfMissing, migrate } = await import('./migrate');
const server = new URL(process.env.MIGRATE_URL!); server.pathname = '/postgres';
const drop = async () => { const c = await connect(server.toString()); await c.query('DROP DATABASE IF EXISTS cafe_load WITH (FORCE)'); await c.end(); };
await drop();
await createDatabaseIfMissing(process.env.MIGRATE_URL!);
await migrate(process.env.MIGRATE_URL!);

const { app } = await import('./app');
const { pool, tx, one } = await import('./db');
const { hash } = await import('./auth');
const { activateContract, createContract } = await import('./vendor');
const { balanceMismatches } = await import('./jobs');

const vendor = (await one(pool, `INSERT INTO vendors (name) VALUES ('Load test') RETURNING id`)).id;
const contract = await tx(async (db) => { const c = await createContract(db, vendor, new Date(), new Date(Date.now() + 86_400_000)); await activateContract(db, c, null); return c; });
const { counter_code: code } = await one(pool, 'SELECT counter_code FROM qr_codes WHERE contract_id = $1 AND revoked_at IS NULL', [contract]);
const item = (await one(pool, `INSERT INTO items (vendor_id, name, category, price_paise, approval) VALUES ($1, 'Thali', 'FOOD', 6000, 'APPROVED') RETURNING id`, [vendor])).id;
await pool.query(`INSERT INTO menu_entries (item_id, menu_date, price_paise) VALUES ($1, (now() AT TIME ZONE 'Asia/Kolkata')::date, 6000)`, [item]);
const pinHash = await hash('1234');
for (let i = 0; i < N; i++) {
  const id = (await one(pool, `INSERT INTO users (account_type, name, email, pin_hash) VALUES ('M365', $1, $2, $3) RETURNING id`, [`Load ${i}`, `load${i}@example.org`, pinHash])).id;
  await pool.query(`INSERT INTO user_roles VALUES ($1, 'EMPLOYEE')`, [id]);
}
const listening = app.listen(0);
const base = `http://127.0.0.1:${(listening.address() as { port: number }).port}`;
const headers = { 'content-type': 'application/json', 'x-requested-with': 'load' };
const cookies: string[] = [];
for (let i = 0; i < N; i += 20) cookies.push(...(await Promise.all(Array.from({ length: Math.min(20, N - i) }, async (_, k) => {
  const r = await fetch(`${base}/auth/test-login`, { method: 'POST', headers, body: JSON.stringify({ email: `load${i + k}@example.org` }) });
  return r.headers.getSetCookie()[0].split(';')[0];
}))));

console.log(`${N} people paying at the same moment…`);
const started = Date.now();
const results = await Promise.all(cookies.map(async (cookie) => {
  const t = Date.now();
  const r = await fetch(`${base}/api/orders`, { method: 'POST', headers: { ...headers, cookie, 'idempotency-key': randomUUID() },
    body: JSON.stringify({ code, pin: '1234', items: [{ id: item, qty: 1 }], expectedTotalPaise: 6000, shownType: 'FOOD' }) });
  return { status: r.status, ms: Date.now() - t };
}));
const total = Date.now() - started;
const ms = results.map((r) => r.ms).sort((a, b) => a - b);
const at = (p: number) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
const failed = results.filter((r) => r.status !== 201).length;
const bad = await balanceMismatches();
console.log(`${(N / (total / 1000)).toFixed(0)} payments/s · paid ${N - failed}/${N} in ${total} ms · median ${at(0.5)} ms · 95% under ${at(0.95)} ms · slowest ${ms.at(-1)} ms · balance errors ${bad.length}`);
console.log(at(0.95) <= 2000 && !failed && !bad.length ? 'PASS: confirmations within 2 seconds' : 'FAIL: a burst this big takes longer than 2 s here. More CPU cores help most (set UV_THREADPOOL_SIZE=8 in .env).');
listening.close();
await pool.end();
await drop();
process.exit(failed || bad.length ? 1 : 0);
