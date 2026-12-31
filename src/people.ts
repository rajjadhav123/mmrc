// Sections 13 and 17: employees, support staff, activation codes, Café Cards, imports and admin roles.
import { randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import { readSheet } from 'read-excel-file/node';
import { z } from 'zod';
import { audit } from './audit';
import { endSessions, hash, me, requireAuth, requireRole } from './auth';
import { cardText, newCard } from './cards';
import { config } from './config';
import { all, one, pool, tx, type Db } from './db';
import { HttpError, notFound, refuse } from './errors';
import { id } from './employee';
import { adjust, applyPlanNow, currentPeriod, lockMoney, releaseHolds } from './money';
import { admins, notify } from './notify';
import { nextPeriod } from './time';
import { qrSvg } from './vendor';

export const people = Router();
const hr = [requireAuth, requireRole('ADMIN')] as const;
const short = z.string().trim().max(80);
const code = z.string().trim().regex(/^[A-Za-z0-9._-]{2,30}$/, 'Code: 2 to 30 letters, digits . _ -');
const planName = z.enum(['Standard', 'Sodexo / Pluxee']);
const email = z.union([z.email(), z.literal('')]).optional();
const mobile = z.string().trim().regex(/^$|^[0-9+ -]{8,15}$/, 'Enter a phone number').optional();
const newPassword = () => randomBytes(9).toString('base64url');

const PLAN_AT = (period: string) => `coalesce((SELECT p.name FROM employee_plans ep JOIN plans p ON p.id = ep.plan_id WHERE ep.user_id = u.id AND ep.from_period <= '${period}' ORDER BY ep.from_period DESC LIMIT 1), 'Standard')`;
async function setPlan(db: Db, userId: string, plan: string, from: string) {
  await db.query(`INSERT INTO employee_plans (user_id, from_period, plan_id) SELECT $1, $2, id FROM plans WHERE name = $3
    ON CONFLICT (user_id, from_period) DO UPDATE SET plan_id = EXCLUDED.plan_id`, [userId, from, plan]);
}
/** Plan changes start next month, or now with a reason (only unused money is touched). */
async function changePlan(db: Db, userId: string, plan: string, applyNow: boolean, actor: string, reason: string) {
  const period = await currentPeriod(db);
  if (applyNow) { await lockMoney(db, userId); await setPlan(db, userId, plan, period); }
  await setPlan(db, userId, plan, nextPeriod(period));
  if (applyNow) await applyPlanNow(db, userId, actor, reason);
}

const tellOtherAdmins = async (db: Db, by: { id: string; name: string }, what: string) =>
  notify(db, (await admins(db)).filter((a) => a !== by.id), { subject: 'Please check', message: `${by.name} issued ${what}.`, link: '/admin/audit', channels: ['APP'] });

async function userById(db: Db | typeof pool, userId: string) {
  const u = await one(db, `SELECT u.id, u.name, u.emp_code, u.email, u.account_type, u.status, u.password_hash IS NOT NULL AS has_pw
    FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE' WHERE u.id = $1`, [userId]);
  if (!u) throw notFound();
  return u;
}
const supportStaff = (u: { account_type: string; has_pw: boolean }) => u.account_type === 'LOCAL' && !u.has_pw;

// ---- employees (office) ----
people.get('/api/admin/employees', ...hr, async (req, res) => {
  const q = z.object({ q: z.string().max(60).optional(), status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']).optional() }).parse(req.query);
  const period = await currentPeriod();
  res.json(await all(pool, `SELECT u.id, u.emp_code, u.name, u.email, u.designation, u.department, u.cabin, u.mobile, u.status, u.username, u.account_type,
      u.pin_hash IS NOT NULL AS "hasPin", ${PLAN_AT(period)} AS plan, ${PLAN_AT(nextPeriod(period))} AS "nextPlan",
      array(SELECT role FROM user_roles WHERE user_id = u.id) AS roles
    FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
    WHERE (u.account_type <> 'LOCAL' OR u.password_hash IS NOT NULL) AND u.status = coalesce($2, u.status)
      AND ($1::text IS NULL OR u.name ILIKE $1 OR u.emp_code ILIKE $1 OR u.email ILIKE $1 OR u.department ILIKE $1)
    ORDER BY u.status, u.name LIMIT 500`, [q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null, q.status ?? null]));
});

const employeeFields = z.object({ name: short.min(1), userId: code.transform((s) => s.toLowerCase()), sodexo: z.coerce.boolean().default(false),
  email, designation: short.optional(), department: short.optional(), cabin: short.optional(), mobile });

/** Creates an office employee. Until Microsoft sign-in is registered they get a temporary password. */
async function createEmployee(db: Db, b: z.infer<typeof employeeFields>, actor: string) {
  const password = config.entra && b.email ? null : newPassword();
  const userId = (await one(db, `INSERT INTO users (account_type, username, emp_code, password_hash, must_change, name, email, designation, department, cabin, mobile)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [password ? 'LOCAL' : 'M365', password ? b.userId : null, b.userId, password ? await hash(password) : null, !!password, b.name,
      b.email || null, b.designation || null, b.department || null, b.cabin || null, b.mobile || null])).id as string;
  await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'EMPLOYEE')`, [userId]);
  if (b.sodexo) await setPlan(db, userId, 'Sodexo / Pluxee', await currentPeriod(db));
  await audit(db, actor, 'CREATE_EMPLOYEE', 'user', userId, undefined, { ...b });
  return { id: userId, userId: b.userId, password };
}
people.post('/api/admin/employees', ...hr, async (req, res) => {
  const b = employeeFields.parse(req.body);
  res.status(201).json(await tx((db) => createEmployee(db, b, me(res).id)));
});

people.put('/api/admin/employees/:id', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const b = z.object({ name: short.min(1), email, designation: short.optional(), department: short.optional(), cabin: short.optional(), mobile }).parse(req.body);
  await tx(async (db) => {
    const before = await one(db, 'SELECT name, email, designation, department, cabin, mobile FROM users WHERE id = $1', [userId]);
    await userById(db, userId);
    await db.query(`UPDATE users SET name = $2, email = $3, designation = $4, department = $5, cabin = $6, mobile = $7 WHERE id = $1`,
      [userId, b.name, b.email || null, b.designation || null, b.department || null, b.cabin || null, b.mobile || null]);
    await audit(db, me(res).id, 'EDIT_USER', 'user', userId, before, b);
  });
  res.json({ ok: true });
});

/** Leavers (section 17): sessions and card stop at once, pending requests go to HR, history is kept. */
people.post('/api/admin/employees/:id/status', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const { status } = z.object({ status: z.enum(['ACTIVE', 'INACTIVE', 'ARCHIVED']) }).parse(req.body);
  if (userId === me(res).id) throw refuse('OWN_ACCOUNT');
  await tx(async (db) => {
    await lockMoney(db, userId);
    const u = await userById(db, userId);
    await db.query('UPDATE users SET status = $2 WHERE id = $1', [userId, status]);
    if (status !== 'ACTIVE') {
      await endSessions(db, userId, 'DEACTIVATED');
      await db.query('UPDATE cafe_cards SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await db.query('UPDATE activation_codes SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
      await db.query('DELETE FROM push_subscriptions WHERE user_id = $1', [userId]);
      const open = await all(db, `SELECT id, status FROM orders WHERE user_id = $1 AND status IN ('PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','UNDER_REVIEW') FOR UPDATE`, [userId]);
      for (const o of open) {
        if (o.status === 'UNDER_REVIEW') {
          await releaseHolds(db, o.id);
          await db.query(`UPDATE orders SET status = 'CANCELLED', note = 'Account deactivated', updated_at = now() WHERE id = $1`, [o.id]);
        } else {
          await db.query(`UPDATE orders SET status = 'DISPUTED', updated_at = now() WHERE id = $1`, [o.id]);
          await db.query(`INSERT INTO disputes (order_id, raised_by, reason) VALUES ($1, $2, 'Account deactivated with this request open')`, [o.id, me(res).id]);
        }
      }
    }
    await audit(db, me(res).id, 'SET_STATUS', 'user', userId, { status: u.status }, { status });
  });
  res.json({ ok: true });
});

/** Only a wrongly added record with no history can be deleted; everything else is archived. */
people.delete('/api/admin/employees/:id', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  if (userId === me(res).id) throw refuse('OWN_ACCOUNT');
  await tx(async (db) => {
    const u = await userById(db, userId);
    const history = await one(db, `SELECT 1 WHERE EXISTS (SELECT 1 FROM orders WHERE user_id = $1 OR created_by = $1)
      OR EXISTS (SELECT 1 FROM ledger l JOIN wallets w ON w.id = l.wallet_id WHERE w.user_id = $1) OR EXISTS (SELECT 1 FROM audit_log WHERE actor_id = $1)
      OR EXISTS (SELECT 1 FROM cafe_cards WHERE user_id = $1) OR EXISTS (SELECT 1 FROM payment_attempts WHERE user_id = $1)`, [userId]);
    if (history) throw refuse('HAS_HISTORY');
    for (const t of ['sessions', 'activation_codes', 'employee_plans', 'helpers', 'push_subscriptions', 'notifications', 'wallets', 'user_roles'])
      await db.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
    await db.query('DELETE FROM users WHERE id = $1', [userId]);
    await audit(db, me(res).id, 'DELETE_USER', 'user', userId, { name: u.name, code: u.emp_code });
  });
  res.json({ ok: true });
});

people.post('/api/admin/employees/:id/reset-pin', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  await tx(async (db) => {
    await userById(db, userId);
    await db.query('UPDATE users SET pin_hash = NULL, pin_fails = 0, pin_locked_until = NULL WHERE id = $1', [userId]);
    await audit(db, me(res).id, 'RESET_PIN', 'user', userId);
    await notify(db, [userId], { subject: 'PIN reset', message: 'HR reset your payment PIN. Set a new one when you next open the app. If you did not ask for this, tell HR.', channels: ['APP', 'EMAIL'] });
  });
  res.json({ ok: true });
});
people.post('/api/admin/employees/:id/password', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const password = newPassword();
  await tx(async (db) => {
    const u = await userById(db, userId);
    if (supportStaff(u) || u.account_type === 'M365') throw refuse('NO_PASSWORD');
    await db.query('UPDATE users SET password_hash = $2, must_change = true, pw_fails = 0, pw_locked_until = NULL WHERE id = $1', [userId, await hash(password)]);
    await endSessions(db, userId, 'PASSWORD_RESET');
    await audit(db, me(res).id, 'RESET_PASSWORD', 'user', userId);
  });
  res.json({ password });
});
people.post('/api/admin/sessions/:userId/revoke', ...hr, async (req, res) => {
  const userId = id.parse(req.params.userId);
  await tx(async (db) => { await endSessions(db, userId, 'ADMIN'); await audit(db, me(res).id, 'SIGN_OUT_USER', 'user', userId); });
  res.json({ ok: true });
});

people.post('/api/admin/employees/sodexo', ...hr, async (req, res) => {
  const b = z.object({ codes: z.array(z.string().trim().min(1).max(30)).min(1).max(5000), sodexo: z.boolean(), applyNow: z.boolean().default(false), reason: z.string().trim().max(200).default('') }).parse(req.body);
  if (b.applyNow && !b.reason) throw new HttpError(400, 'REASON_REQUIRED');
  const found = await all(pool, `SELECT u.id, lower(u.emp_code) AS code FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
    WHERE lower(u.emp_code) = ANY($1) AND u.id <> $2`, [b.codes.map((c) => c.toLowerCase()), me(res).id]);
  for (const u of found) await tx(async (db) => {
    await changePlan(db, u.id, b.sodexo ? 'Sodexo / Pluxee' : 'Standard', b.applyNow, me(res).id, b.reason || 'Sodexo marking');
    await audit(db, me(res).id, 'SET_PLAN', 'user', u.id, undefined, { sodexo: b.sodexo, applyNow: b.applyNow, reason: b.reason });
  });
  const got = new Set(found.map((f) => f.code));
  res.json({ updated: found.length, notFound: b.codes.filter((c) => !got.has(c.toLowerCase())) });
});

// ---- support staff (section 13) ----
const staffFields = z.object({ name: short.min(1), empCode: code, mobile, worksFor: short.optional(), plan: planName.default('Standard'),
  language: z.enum(['en', 'hi', 'mr']).default('mr'), email });
async function createStaff(db: Db, b: z.infer<typeof staffFields>, actor: string) {
  const userId = (await one(db, `INSERT INTO users (account_type, emp_code, name, mobile, works_for, language, email) VALUES ('LOCAL', $1, $2, $3, $4, $5, $6) RETURNING id`,
    [b.empCode, b.name, b.mobile || null, b.worksFor || null, b.language, b.email || null])).id as string;
  await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'EMPLOYEE')`, [userId]);
  if (b.plan !== 'Standard') await setPlan(db, userId, b.plan, await currentPeriod(db));
  await audit(db, actor, 'CREATE_STAFF', 'user', userId, undefined, { ...b });
  return userId;
}
people.post('/api/admin/staff', ...hr, async (req, res) => {
  const b = staffFields.parse(req.body);
  res.status(201).json({ id: await tx((db) => createStaff(db, b, me(res).id)) });
});
people.get('/api/admin/staff', ...hr, async (req, res) => {
  const q = z.string().max(60).optional().parse(req.query.q);
  const period = await currentPeriod();
  res.json(await all(pool, `SELECT u.id, u.emp_code, u.name, u.mobile, u.works_for AS "worksFor", u.language, u.email, u.status,
      ${PLAN_AT(period)} AS plan, ${PLAN_AT(nextPeriod(period))} AS "nextPlan",
      EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.method = 'ACTIVATION') AS activated,
      (SELECT to_char(issued_at, 'DD Mon YYYY') FROM cafe_cards c WHERE c.user_id = u.id AND c.revoked_at IS NULL) AS card
    FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
    WHERE u.account_type = 'LOCAL' AND u.password_hash IS NULL AND ($1::text IS NULL OR u.name ILIKE $1 OR u.emp_code ILIKE $1 OR u.works_for ILIKE $1)
    ORDER BY u.status, u.name LIMIT 500`, [q ? `%${q.replace(/[\\%_]/g, '\\$&')}%` : null]));
});
people.put('/api/admin/staff/:id', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const b = staffFields.omit({ empCode: true }).parse(req.body);
  await tx(async (db) => {
    const u = await userById(db, userId);
    if (!supportStaff(u)) throw notFound();
    await db.query('UPDATE users SET name = $2, mobile = $3, works_for = $4, language = $5, email = $6 WHERE id = $1',
      [userId, b.name, b.mobile || null, b.worksFor || null, b.language, b.email || null]);
    const now = (await one(db, `SELECT ${PLAN_AT(nextPeriod(await currentPeriod(db)))} AS plan FROM users u WHERE u.id = $1`, [userId])).plan;
    if (now !== b.plan) await changePlan(db, userId, b.plan, false, me(res).id, 'Edited');
    await audit(db, me(res).id, 'EDIT_USER', 'user', userId, undefined, b);
  });
  res.json({ ok: true });
});

/** A one-time code (48 h) for support staff only. It never reaches accounts that have a password. */
people.post('/api/admin/staff/:id/activation', ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const { sendEmail } = z.object({ sendEmail: z.boolean().default(false) }).parse(req.body ?? {});
  const activation = randomBytes(4).toString('hex').toUpperCase();
  const u = await tx(async (db) => {
    const u = await userById(db, userId);
    if (!supportStaff(u) || u.status !== 'ACTIVE') throw notFound();
    await db.query('UPDATE activation_codes SET expires_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await db.query(`INSERT INTO activation_codes (user_id, code_hash, expires_at, created_by) VALUES ($1, $2, now() + interval '48 hours', $3)`,
      [userId, await hash(activation), me(res).id]);
    await endSessions(db, userId, 'NEW_CODE'); // new or lost phone: the old one is signed out
    await audit(db, me(res).id, 'ISSUE_CODE', 'user', userId);
    await tellOtherAdmins(db, me(res), `an activation code for ${u.name} (${u.emp_code})`);
    if (sendEmail && u.email) await notify(db, [userId], { subject: 'Your activation code', channels: ['EMAIL'], link: `/activate?emp=${encodeURIComponent(u.emp_code)}`,
      message: `Hello ${u.name}. Your MMRC Café code is ${activation} (staff code ${u.emp_code}). It works once, for 48 hours.` });
    return u;
  });
  const url = `${config.baseUrl}/activate?emp=${encodeURIComponent(u.emp_code)}`;
  res.status(201).json({ code: activation, expiresInHours: 48, name: u.name, empCode: u.emp_code, url, svg: await qrSvg(url) });
});

/** Café Card: the QR holds only a random code. The PIN is set now, at the HR desk. Also a backup card for any employee. */
people.post(['/api/admin/staff/:id/card', '/api/admin/employees/:id/card'], ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  const { pin } = z.object({ pin: z.string().regex(/^\d{4}$/, 'PIN must be 4 digits') }).parse(req.body);
  let seed = '';
  const u = await tx(async (db) => {
    const u = await userById(db, userId);
    if (u.status !== 'ACTIVE') throw refuse('NOT_ACTIVE');
    seed = await newCard(db, userId, me(res).id); // the old card stops at once
    await db.query('UPDATE users SET pin_hash = $2, pin_fails = 0, pin_locked_until = NULL WHERE id = $1', [userId, await hash(pin)]);
    await audit(db, me(res).id, 'ISSUE_CARD', 'user', userId);
    await tellOtherAdmins(db, me(res), `a Café Card for ${u.name} (${u.emp_code})`);
    await notify(db, [userId], { subject: 'New Café Card', message: 'HR issued a Café Card for you. Any older card no longer works.', channels: ['APP', 'EMAIL'] });
    return u;
  });
  const card = cardText(seed);
  res.status(201).json({ card, svg: await qrSvg(card), name: u.name, empCode: u.emp_code });
});
people.post(['/api/admin/staff/:id/card/block', '/api/admin/employees/:id/card/block'], ...hr, async (req, res) => {
  const userId = id.parse(req.params.id);
  await tx(async (db) => {
    const r = await db.query('UPDATE cafe_cards SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    if (!r.rowCount) throw notFound();
    await audit(db, me(res).id, 'BLOCK_CARD', 'user', userId);
  });
  res.json({ ok: true });
});

// ---- import from Excel or CSV (preview first, then commit) ----
export function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === ',' || (c === ';' && rows.length === 0 && !s.split('\n')[0].includes(','))) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; rows.push(row); row = []; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const HEADERS: Record<string, string> = { employeecode: 'code', empcode: 'code', code: 'code', staffcode: 'code', userid: 'code', name: 'name', fullname: 'name',
  officeemail: 'email', email: 'email', designation: 'designation', department: 'department', cabin: 'cabin', mobile: 'mobile', phone: 'mobile',
  plan: 'plan', couponplan: 'plan', worksfor: 'worksFor', language: 'language', sodexo: 'plan' };
const planOf = (v: string) => (/^(sodexo|pluxee|sodexo ?\/ ?pluxee|yes|y)$/i.test(v) ? 'Sodexo / Pluxee' : /^(|standard|no|n)$/i.test(v) ? 'Standard' : null);

async function readRows(body: Buffer): Promise<string[][]> {
  if (body.subarray(0, 2).toString() === 'PK') {
    const rows = await readSheet(body).catch(() => { throw new HttpError(400, 'BAD_FILE'); });
    return rows.map((r) => r.map((c) => (c === null || c === undefined ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : String(c))));
  }
  return parseCsv(body.toString('utf8'));
}

function importRoute(path: string, kind: 'employee' | 'staff') {
  people.post(path, ...hr, express.raw({ type: () => true, limit: '2mb' }), async (req, res) => {
    const commit = req.query.commit === '1';
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'BAD_FILE');
    const [header, ...data] = await readRows(req.body);
    const keys = (header ?? []).map((h) => HEADERS[h.toLowerCase().replace(/[^a-z]/g, '')]);
    if (!keys.includes('code') || !keys.includes('name')) throw new HttpError(400, 'BAD_HEADER');
    if (data.length > 5000) throw new HttpError(400, 'TOO_MANY_ROWS');
    const seen = new Set<string>();
    const existing = new Map((await all(pool, `SELECT u.id, lower(u.emp_code) AS code, u.account_type, u.password_hash IS NOT NULL AS has_pw FROM users u WHERE u.emp_code IS NOT NULL`)).map((u) => [u.code, u]));
    const emails = new Map((await all(pool, 'SELECT lower(email) AS email, lower(emp_code) AS code FROM users WHERE email IS NOT NULL')).map((u) => [u.email, u.code]));
    const rows = data.map((r, i) => {
      const o: Record<string, string> = {};
      keys.forEach((k, j) => { if (k) o[k] = (r[j] ?? '').trim(); });
      const errors: string[] = [];
      const key = (o.code ?? '').toLowerCase();
      if (!code.safeParse(o.code ?? '').success) errors.push('Bad or missing code');
      else if (seen.has(key)) errors.push('Code appears twice');
      seen.add(key);
      if (!o.name) errors.push('Name is missing');
      if (o.email && !z.email().safeParse(o.email).success) errors.push('Bad email');
      if (o.email && emails.has(o.email.toLowerCase()) && emails.get(o.email.toLowerCase()) !== key) errors.push('Email belongs to someone else');
      if (o.email) emails.set(o.email.toLowerCase(), key);
      const plan = planOf(o.plan ?? '');
      if (!plan) errors.push('Plan must be Standard or Sodexo');
      const old = existing.get(key);
      if (old && supportStaff(old) !== (kind === 'staff')) errors.push(kind === 'staff' ? 'This code is an office employee' : 'This code is a support staff member');
      if (old?.account_type === 'CATERER') errors.push('This code is a caterer login');
      return { line: i + 2, ...o, plan: plan ?? o.plan, action: old ? 'update' : 'new', id: old?.id as string | undefined, errors };
    });
    const bad = rows.filter((r) => r.errors.length).length;
    if (!commit) return res.json({ rows: rows.map(({ id: _id, ...r }) => r), bad });
    if (bad) throw refuse('IMPORT_HAS_ERRORS', { bad });
    const passwords: { code: string; name: string; password: string }[] = [];
    let created = 0, updated = 0;
    for (const r of rows as (typeof rows[number] & Record<string, string>)[]) {
      await tx(async (db) => {
        if (!r.id && kind === 'staff') {
          await createStaff(db, staffFields.parse({ name: r.name, empCode: r.code, mobile: r.mobile, worksFor: r.worksFor, plan: r.plan, email: r.email,
            language: ['en', 'hi', 'mr'].includes(r.language) ? r.language : 'mr' }), me(res).id);
          created++;
        } else if (!r.id) {
          const c = await createEmployee(db, employeeFields.parse({ name: r.name, userId: r.code, sodexo: r.plan !== 'Standard', email: r.email,
            designation: r.designation, department: r.department, cabin: r.cabin, mobile: r.mobile }), me(res).id);
          if (c.password) passwords.push({ code: c.userId, name: r.name, password: c.password });
          created++;
        } else {
          await db.query(`UPDATE users SET name = $2, email = coalesce(nullif($3, ''), email), designation = coalesce(nullif($4, ''), designation),
            department = coalesce(nullif($5, ''), department), cabin = coalesce(nullif($6, ''), cabin), mobile = coalesce(nullif($7, ''), mobile),
            works_for = coalesce(nullif($8, ''), works_for) WHERE id = $1`,
            [r.id, r.name, r.email ?? '', r.designation ?? '', r.department ?? '', r.cabin ?? '', r.mobile ?? '', r.worksFor ?? '']);
          if (keys.includes('plan')) {
            const cur = (await one(db, `SELECT ${PLAN_AT(nextPeriod(await currentPeriod(db)))} AS plan FROM users u WHERE u.id = $1`, [r.id])).plan;
            if (cur !== r.plan) await changePlan(db, r.id, r.plan, false, me(res).id, 'Import');
          }
          await audit(db, me(res).id, 'IMPORT_UPDATE', 'user', r.id);
          updated++;
        }
      });
    }
    res.json({ created, updated, passwords });
  });
}
importRoute('/api/admin/employees/import', 'employee');
importRoute('/api/admin/staff/import', 'staff');

// ---- admins and auditors (section 7: at least two admins) ----
people.get('/api/admin/admins', ...hr, async (_req, res) => {
  res.json(await all(pool, `SELECT u.id, u.name, coalesce(u.emp_code, u.username) AS "userId", u.email, u.status, array_agg(r.role ORDER BY r.role) AS roles
    FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role IN ('ADMIN','AUDITOR') GROUP BY u.id ORDER BY u.name`));
});
people.post('/api/admin/roles', ...hr, async (req, res) => {
  const b = z.object({ who: z.string().trim().min(1).max(120), role: z.enum(['ADMIN', 'AUDITOR']), grant: z.boolean() }).parse(req.body);
  const u = await one(pool, `SELECT id, name FROM users WHERE account_type <> 'CATERER' AND (lower(emp_code) = lower($1) OR lower(username) = lower($1) OR lower(email) = lower($1))`, [b.who]);
  if (!u) throw notFound();
  if (u.id === me(res).id) throw refuse('OWN_ACCOUNT'); // nobody changes their own admin rights
  await tx(async (db) => {
    if (b.grant) await db.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING', [u.id, b.role]);
    else {
      await db.query('DELETE FROM user_roles WHERE user_id = $1 AND role = $2', [u.id, b.role]);
      if (!(await one(db, `SELECT 1 FROM user_roles r JOIN users x ON x.id = r.user_id WHERE r.role = 'ADMIN' AND x.status = 'ACTIVE'`))) throw refuse('LAST_ADMIN');
    }
    await endSessions(db, u.id, 'ROLE_CHANGED');
    await audit(db, me(res).id, b.grant ? 'GRANT_ROLE' : 'REVOKE_ROLE', 'user', u.id, undefined, { role: b.role });
  });
  res.json({ ok: true, name: u.name });
});

// ---- manual wallet corrections ----
people.post('/api/admin/adjustments', ...hr, async (req, res) => {
  const b = z.object({ userId: id, category: z.enum(['FOOD', 'BEVERAGE']), amountPaise: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0, 'Enter an amount'),
    reason: z.string().trim().min(3, 'Give a reason').max(200) }).parse(req.body);
  if (b.userId === me(res).id) throw refuse('OWN_ACCOUNT');
  await tx(async (db) => {
    await lockMoney(db, b.userId);
    await userById(db, b.userId);
    await adjust(db, b.userId, b.category, b.amountPaise, me(res).id, b.reason);
    await audit(db, me(res).id, 'ADJUSTMENT', 'user', b.userId, undefined, b);
    await notify(db, [b.userId], { subject: 'Wallet corrected', message: `HR ${b.amountPaise > 0 ? 'added' : 'removed'} ₹${Math.abs(b.amountPaise) / 100} (${b.category === 'FOOD' ? 'food' : 'tea/coffee'}): ${b.reason}`, channels: ['APP', 'EMAIL'] });
  });
  res.json({ ok: true });
});
