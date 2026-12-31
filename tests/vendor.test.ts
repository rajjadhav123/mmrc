// T19, T20 and QR handling (section 18).
import { describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { recurring } from '../src/jobs';
import { admin, balances, cart, employee, ledgerOk, menu, order, pay, post, request_, vendor } from './helpers';

describe('vendor change', () => {
  it('T19 and T20: the old QR stops, open orders are refunded, pending requests stay answerable', async () => {
    const boss = await admin();
    const x = await vendor(boss);
    const items = await menu(boss, x, [['Upma', 'FOOD', 20]]);
    const e = await employee();
    const cabin = await pay(e.agent, '', cart(items, [['Upma', 1]]), { code: undefined, channel: 'CABIN', cabin: 'A-1' });
    const paid = await pay(e.agent, x.code, cart(items, [['Upma', 2]]));
    const asked = await request_(x, e.id, cart(items, [['Upma', 1]]));
    const rejected = await request_(x, e.id, cart(items, [['Upma', 1]]));
    await post(e.agent, `/api/requests/${rejected.body.id}/reject`);

    const y = await vendor(boss, false);
    await menu(boss, y, [['Samosa', 'FOOD', 15]]);
    const open = await boss.agent.get('/api/admin/vendors');
    const contract = open.body.find((r: { id: string }) => r.id === x.vendorId).contractId;
    expect((await boss.agent.get(`/api/admin/contracts/${contract}/open`)).body.length).toBeGreaterThanOrEqual(3);
    const live = await post(boss.agent, `/api/admin/vendors/${y.vendorId}/go-live`);
    expect(live.status).toBe(200);

    expect((await pay(e.agent, x.code, cart(items, [['Upma', 1]]))).body.error).toBe('VENDOR_GONE');
    expect((await e.agent.get(`/api/qr/${x.token}`)).body.error).toBe('VENDOR_GONE');
    expect((await order(cabin.body.id)).status).toBe('CANCELLED');
    expect((await order(paid.body.id)).status).toBe('PAID');
    expect((await order(rejected.body.id)).status).toBe('DISPUTED');
    expect((await order(asked.body.id)).status).toBe('PENDING');
    expect((await post(e.agent, `/api/requests/${asked.body.id}/approve`, { pin: '1234' })).status).toBe(200);
    expect((await post(x.agent, `/api/vendor/orders/${paid.body.id}/served`)).body.error).toBe('CONTRACT_CLOSED');
    const b = await balances(e.id);
    expect(b.FOOD).toBe(100000 - 4000 - 2000 - 2000); // paid 40, approved 20, disputed 20 on hold
    const report = await boss.agent.get('/api/admin/reports/vendor-settlement');
    const row = report.body.tables[0].rows.find((r: { vendor: string }) => r.vendor === `Vendor ${x.userId}`);
    expect(row.net).toBe(4000 + 2000);
    await ledgerOk();
  });
  it('a scheduled switch happens at its time, and a reissued QR replaces the old one', async () => {
    const boss = await admin();
    const x = await vendor(boss);
    const y = await vendor(boss, false);
    const at = new Date(Date.now() + 3600_000);
    const s = await post(boss.agent, `/api/admin/vendors/${y.vendorId}/schedule`, { startsAt: at, endsAt: new Date(at.getTime() + 86_400_000 * 30) });
    expect(s.status).toBe(201);
    const poster = await boss.agent.get(`/api/admin/contracts/${s.body.contractId}/poster`);
    const e = await employee();
    expect((await e.agent.get(`/api/counters/${poster.body.code}`)).body.error).toBe('NOT_YET_LIVE');
    expect((await e.agent.get(`/api/counters/${x.code}`)).status).toBe(200);
    await pool.query('UPDATE contracts SET starts_at = now() WHERE id = $1', [s.body.contractId]);
    await recurring();
    expect((await e.agent.get(`/api/counters/${poster.body.code}`)).status).toBe(200);
    expect((await e.agent.get(`/api/counters/${x.code}`)).body.error).toBe('VENDOR_GONE');
    await post(boss.agent, `/api/admin/contracts/${s.body.contractId}/qr`);
    expect((await e.agent.get(`/api/counters/${poster.body.code}`)).body.error).toBe('QR_REPLACED');
  });
});
