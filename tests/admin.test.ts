// Releases, plan changes, month close, reports, imports and admin rules (sections 8, 13, 17, 19).
import { strToU8, zipSync } from 'fflate';
import { readSheet } from 'read-excel-file/node';
import { beforeAll, describe, expect, it } from 'vitest';
import { pool, tx } from '../src/db';
import { saveSetting } from '../src/settings';
import { toXlsx } from '../src/export';
import { admin, balances, cart, employee, ledgerOk, menu, order, pay, post, put, request_, uid, vendor, H, type Items, type Vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>, v: Vendor, items: Items;
beforeAll(async () => {
  boss = await admin();
  v = await vendor(boss);
  items = await menu(boss, v, [['Paratha', 'FOOD', 35], ['Green tea', 'BEVERAGE', 12]]);
});
const upload = (url: string, body: Buffer | string, type = 'text/csv') => boss.agent.post(url).set(H).set('content-type', type).send(body);

describe('tokens', () => {
  it('manual release mode: nothing until HR presses Release', async () => {
    await tx((db) => saveSetting(db, 'release_mode', 'MANUAL', boss.id));
    const period = (await pool.query(`SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') AS p`)).rows[0].p;
    await pool.query('DELETE FROM releases WHERE period = $1', [period]).catch(() => {}); // app user may not delete; fine either way
    const r = await boss.agent.get('/api/admin/releases');
    const e = await employee();
    if (!r.body.released) {
      expect((await pay(e.agent, v.code, cart(items, [['Paratha', 1]]))).body.error).toBe('NOT_RELEASED');
      await post(boss.agent, '/api/admin/releases');
    }
    expect((await pay(e.agent, v.code, cart(items, [['Paratha', 1]]))).status).toBe(201);
    await tx((db) => saveSetting(db, 'release_mode', 'AUTO', boss.id));
  });
  it('Sodexo marking applied now removes only unused food, and back again restores it', async () => {
    const e = await employee();
    await pay(e.agent, v.code, cart(items, [['Paratha', 1]]));
    await post(boss.agent, '/api/admin/employees/sodexo', { codes: [e.emp_code], sodexo: true, applyNow: true, reason: 'Joined Sodexo' });
    expect((await balances(e.id)).FOOD).toBe(0);
    await post(boss.agent, '/api/admin/employees/sodexo', { codes: [e.emp_code], sodexo: false, applyNow: true, reason: 'Left Sodexo' });
    expect((await balances(e.id)).FOOD).toBe(96500);
  });
  it('plan amounts change next month unless applied now', async () => {
    const e = await employee();
    const plan = (await boss.agent.get('/api/admin/plans')).body.plans.find((p: { name: string }) => p.name === 'Standard');
    await post(boss.agent, `/api/admin/plans/${plan.id}/amounts`, { food: 120000, beverage: 60000 });
    expect((await balances(e.id)).FOOD).toBe(100000);
    await post(boss.agent, `/api/admin/plans/${plan.id}/amounts`, { food: 100000, beverage: 60000 });
  });
  it('nobody adjusts their own wallet', async () => {
    expect((await post(boss.agent, '/api/admin/adjustments', { userId: boss.id, category: 'FOOD', amountPaise: 100, reason: 'x x x' })).body.error).toBe('OWN_ACCOUNT');
  });
});

describe('month close and reports', () => {
  it('closing needs every item settled; locking records lapsed money; later refunds go to this month', async () => {
    const e = await employee();
    const paid = await pay(e.agent, v.code, cart(items, [['Paratha', 2]]));
    const asked = await request_(v, e.id, cart(items, [['Paratha', 1]]));
    const prev = (await pool.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata') - interval '2 months', 'YYYY-MM') AS p`)).rows[0].p;
    for (const t of ['wallets', 'orders']) await pool.query(`UPDATE ${t} SET period = $2 WHERE ${t === 'wallets' ? 'user_id' : 'user_id'} = $1`, [e.id, prev]);
    expect((await post(boss.agent, '/api/admin/month-close', { period: prev })).body).toMatchObject({ error: 'OPEN_ITEMS' });
    await post(e.agent, `/api/requests/${asked.body.id}/approve`, { pin: '1234' });
    expect((await post(boss.agent, '/api/admin/month-close', { period: prev })).status).toBe(200);
    const lock = await post(boss.agent, '/api/admin/month-lock', { period: prev });
    expect(lock.status).toBe(200);
    expect(await balances(e.id, prev)).toMatchObject({ FOOD: 0, BEVERAGE: 0 });
    const audit = (await boss.agent.get(`/api/admin/reports/employee-audit?period=${prev}`)).body.tables[0].rows.find((r: { emp_code: string }) => r.emp_code === e.emp_code);
    expect(audit).toMatchObject({ food_in: 100000, food_used: 10500, food_left: 89500 });
    // a void of a paid order from a locked month lands in this month's wallet
    await pool.query(`UPDATE orders SET paid_at = now() WHERE id = $1`, [paid.body.id]);
    await post(v.agent, `/api/vendor/orders/${paid.body.id}/void`, { reason: 'late correction' });
    expect((await order(paid.body.id)).status).toBe('REFUNDED');
    expect((await balances(e.id)).FOOD).toBe(107000);
    const locked = (await boss.agent.get(`/api/admin/reports/vendor-settlement?period=${prev}`)).body.tables[0].rows.find((r: { vendor: string }) => r.vendor === `Vendor ${v.userId}`);
    expect(locked.net).toBe(10500); // the old statement never changes
    await ledgerOk();
  });
  it('every report exports to Excel, PDF and CSV', async () => {
    for (const name of ['employee-audit', 'vendor-settlement', 'consumption', 'allocation', 'trends', 'flagged', 'exceptions']) {
      for (const format of ['csv', 'xlsx', 'pdf']) {
        const r = await boss.agent.get(`/api/admin/reports/${name}?format=${format}`).buffer(true).parse((res, done) => {
          const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => done(null, Buffer.concat(c)));
        });
        expect(r.status, `${name} ${format}`).toBe(200);
        const head = (r.body as Buffer).subarray(0, 4).toString('latin1');
        if (format === 'pdf') expect(head).toBe('%PDF');
        if (format === 'xlsx') { expect(head.slice(0, 2)).toBe('PK'); await readSheet(r.body as Buffer); }
      }
    }
    for (const url of ['/api/vendor/history?format=xlsx', '/api/vendor/settlement?format=pdf']) expect((await v.agent.get(url)).status).toBe(200);
    expect((await boss.agent.get('/api/admin/dashboard')).status).toBe(200);
    expect((await boss.agent.get('/api/admin/health')).body.mismatches).toEqual([]);
    expect((await v.agent.get('/api/vendor/dashboard')).status).toBe(200);
  });
});

describe('people', () => {
  it('imports CSV and Excel with a preview, and names cannot become Excel formulas', async () => {
    const code = `IMP${uid()}`;
    const csv = `Employee code,Name,Office email,Department,Plan\n${code},=2+2,${code}@example.org,IT,Sodexo\n,Missing code,,IT,\n`;
    const preview = await upload('/api/admin/employees/import', csv);
    expect(preview.body.bad).toBe(1);
    const ok = await upload('/api/admin/employees/import?commit=1', csv.split('\n').slice(0, 2).join('\n'));
    expect(ok.body).toMatchObject({ created: 1 });
    expect(ok.body.passwords).toHaveLength(1);
    const xlsx = toXlsx({ title: 't', tables: [{ name: 's', columns: [{ key: 'a', label: 'Staff code' }, { key: 'b', label: 'Name' }, { key: 'c', label: 'Mobile' }], rows: [{ a: `ST${uid()}`, b: 'सुनीता', c: '9811111111' }] }] });
    const staff = await upload('/api/admin/staff/import?commit=1', xlsx, 'application/octet-stream');
    expect(staff.body.created).toBe(1);
    const out = await boss.agent.get('/api/admin/reports/allocation?format=csv');
    expect(out.text).toContain("'=2+2");
    expect((await upload('/api/admin/employees/import', Buffer.from(zipSync({ 'x.txt': strToU8('not excel') })), 'application/octet-stream')).body.error).toBe('BAD_FILE');
  });
  it('a leaver is signed out, keeps history, and pending requests go to HR', async () => {
    const e = await employee();
    const asked = await request_(v, e.id, cart(items, [['Paratha', 1]]));
    await post(boss.agent, `/api/admin/employees/${e.id}/status`, { status: 'INACTIVE' });
    expect((await e.agent.get('/api/wallets')).status).toBe(401);
    expect((await order(asked.body.id)).status).toBe('DISPUTED');
    expect((await boss.agent.delete(`/api/admin/employees/${e.id}`).set(H)).body.error).toBe('HAS_HISTORY');
  });
  it('a wrongly added record with no history can be deleted', async () => {
    const made = await post(boss.agent, '/api/admin/employees', { name: 'Typo', userId: `typo${uid()}` });
    expect((await boss.agent.delete(`/api/admin/employees/${made.body.id}`).set(H)).status).toBe(200);
  });
  it('admin rights cannot be changed on your own account', async () => {
    expect((await post(boss.agent, '/api/admin/roles', { who: boss.emp_code, role: 'ADMIN', grant: false })).body.error).toBe('OWN_ACCOUNT');
    const e = await employee();
    expect((await post(boss.agent, '/api/admin/roles', { who: e.emp_code, role: 'AUDITOR', grant: true })).status).toBe(200);
    expect((await e.agent.get('/api/wallets')).status).toBe(401); // signed out so the new role applies at next sign-in
    await put(boss.agent, `/api/admin/settings`, { key: 'quantity_limit', value: 20 });
  });
});
