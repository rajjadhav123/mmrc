// T21, T31-T33 and sign-in security.
import { execFileSync } from 'node:child_process';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { m365 } from '../src/auth-routes';
import { config } from '../src/config';
import { pool } from '../src/db';
import { H, admin, employee, login, post, put, uid, vendor } from './helpers';

let boss: Awaited<ReturnType<typeof admin>>;
beforeAll(async () => { boss = await admin(); });
const newStaff = async () => {
  const empCode = `S${uid()}`;
  const r = await post(boss.agent, '/api/admin/staff', { name: 'Sunita', empCode, mobile: '9800000000', worksFor: 'HR', language: 'mr' });
  return { id: r.body.id as string, empCode, code: (await post(boss.agent, `/api/admin/staff/${r.body.id}/activation`)).body.code as string };
};

describe('access', () => {
  it('T21 roles are enforced on the server', async () => {
    const e = await employee(), v = await vendor(boss);
    for (const url of ['/api/admin/employees', '/api/admin/reports/exceptions', '/api/admin/audit', '/api/vendor/counter'])
      expect((await e.agent.get(url)).status).toBe(403);
    for (const url of ['/api/wallets', '/api/admin/dashboard']) expect((await v.agent.get(url)).status).toBe(403);
    expect((await request(app).get('/api/wallets')).status).toBe(401);
    const noHeader = await e.agent.post('/api/me/pin').send({ pin: '1111' });
    expect(noHeader.status).toBe(403); // cross-site protection
  });
  it('T31 ten sign-ins at once leave exactly one session', async () => {
    const e = await employee();
    await Promise.all(Array.from({ length: 10 }, () => login(e.email)));
    const n = await pool.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [e.id]);
    expect(n.rows[0].n).toBe(1);
  });
  it('T32 the old device is told why and stays out', async () => {
    const e = await employee();
    await login(e.email);
    const r = await e.agent.get('/api/me');
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('SIGNED_IN_ELSEWHERE');
  });
  it('T33 an activation code works once, and not after 48 hours', async () => {
    const s = await newStaff();
    const act = (code: string, empCode = s.empCode) => post(request.agent(app), '/auth/activate', { empCode, code, pin: '4321' });
    expect((await act(s.code, s.empCode.toLowerCase())).status).toBe(200); // staff code is not case sensitive
    expect((await act(s.code)).body.error).toBe('BAD_CODE');
    const t = await newStaff();
    await pool.query(`UPDATE activation_codes SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [t.id]);
    expect((await act(t.code, t.empCode)).body.error).toBe('BAD_CODE');
  });
  it('five wrong activation codes lock the code', async () => {
    const s = await newStaff();
    for (let i = 0; i < 5; i++) await post(request.agent(app), '/auth/activate', { empCode: s.empCode, code: '00000000', pin: '4321' });
    expect((await post(request.agent(app), '/auth/activate', { empCode: s.empCode, code: s.code, pin: '4321' })).status).toBe(401);
  });
  it('HR cannot take over a password account with an activation code (was possible in v6)', async () => {
    const userId = `emp${uid()}`;
    const made = await post(boss.agent, '/api/admin/employees', { name: 'Asha', userId });
    expect(made.body.password).toBeTruthy();
    expect((await post(boss.agent, `/api/admin/staff/${made.body.id}/activation`)).status).toBe(404);
  });
  it('five wrong PINs lock payments for 15 minutes', async () => {
    const e = await employee();
    const wrong = () => put(e.agent, '/api/me/pin', { pin: '2222', current: '0000' });
    for (let i = 0; i < 5; i++) expect((await wrong()).body.error).toBe('WRONG_PIN');
    expect((await put(e.agent, '/api/me/pin', { pin: '2222', current: '1234' })).body.error).toBe('PIN_LOCKED');
  });
  it('five wrong passwords lock the account', async () => {
    const userId = `emp${uid()}`;
    const { password } = (await post(boss.agent, '/api/admin/employees', { name: 'Ravi', userId })).body;
    const agent = request.agent(app);
    for (let i = 0; i < 5; i++) expect((await post(agent, '/auth/login', { userId, password: 'nope' })).status).toBe(401);
    expect((await post(agent, '/auth/login', { userId, password })).status).toBe(401);
  });
  it('a temporary password must be changed before using the app', async () => {
    const userId = `emp${uid()}`;
    const { password } = (await post(boss.agent, '/api/admin/employees', { name: 'Meena', userId })).body;
    const agent = request.agent(app);
    await post(agent, '/auth/login', { userId, password });
    expect((await agent.get('/api/wallets')).body.error).toBe('CHANGE_PASSWORD');
    expect((await post(agent, '/api/change-password', { password })).body.error).toBe('SAME_PASSWORD');
    expect((await post(agent, '/api/change-password', { password: 'a-new-password-1' })).status).toBe(200);
    expect((await agent.get('/api/wallets')).status).toBe(200);
  });
  it('Microsoft sign-in admits only people on HR’s list', async () => {
    const e = await employee();
    const saved = { entra: config.entra, start: m365.start, claims: m365.claims };
    Object.assign(config, { entra: { tenant: 't', clientId: 'c', secret: 's' } });
    m365.start = async (state) => `https://login.example/?state=${state}`;
    let claims: Record<string, string> = { oid: `oid-${uid()}`, preferred_username: e.email.toUpperCase() };
    m365.claims = async () => claims;
    try {
      const go = async () => {
        const agent = request.agent(app);
        const start = await agent.get('/auth/microsoft');
        const state = new URL(start.headers.location).searchParams.get('state');
        return { agent, back: await agent.get(`/auth/callback?code=x&state=${state}`) };
      };
      const ok = await go();
      expect(ok.back.headers.location).toBe('/');
      expect((await ok.agent.get('/api/me')).body.id).toBe(e.id);
      claims = { oid: 'stranger', preferred_username: 'stranger@example.org' };
      expect((await go()).back.headers.location).toBe('/?error=NOT_REGISTERED');
      expect((await request(app).get('/auth/callback?code=x&state=forged')).headers.location).toBe('/?error=SIGN_IN_FAILED');
    } finally { Object.assign(config, { entra: saved.entra }); m365.start = saved.start; m365.claims = saved.claims; }
  });
  it('the test login cannot be enabled in production', () => {
    expect(() => execFileSync(process.execPath, ['--import', 'tsx', '-e', `import('./src/config.ts')`],
      { env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe' })).toThrow(/ENABLE_TEST_LOGIN/);
  });
  it('unknown API addresses answer in JSON, and app links open the app', async () => {
    expect((await request(app).get('/api/nope').set(H)).body).toEqual({ error: 'NOT_FOUND' });
    const bad = await request(app).post('/auth/login').set(H).set('content-type', 'application/json').send('{oops');
    expect(bad.status).toBe(400);
  });
});
