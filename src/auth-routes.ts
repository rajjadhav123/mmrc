import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { audit } from './audit';
import { checkPin, endSessions, hash, isLocalRequest, me, requireAuth, requireRole, startSession, verify } from './auth';
import { config } from './config';
import { one, pool, tx } from './db';
import { forbidden, HttpError, notFound, refuse } from './errors';
import { getSettings } from './settings';

export const authRoutes = Router();
const pin = z.string().regex(/^\d{4}$/, 'PIN must be 4 digits');
// cookies are Secure in production, so a plain-http sign-in would fail silently: say why instead
const httpsOnly = (req: Request) => { if (!config.isDev && !req.secure) throw new HttpError(400, 'HTTPS_REQUIRED'); };

authRoutes.get('/api/auth/options', (req, res) => {
  res.json({ microsoft: !!config.entra, password: true, testLogin: config.testLogin && isLocalRequest(req) });
});

authRoutes.post(['/auth/login', '/auth/caterer'], async (req, res) => {
  httpsOnly(req);
  const b = z.object({ userId: z.string().trim().toLowerCase().min(1).max(60), password: z.string().min(1).max(200) }).parse(req.body);
  // count the try before checking the password, so parallel guesses cannot slip past the lock
  const u = await one(pool, `UPDATE users SET pw_fails = CASE WHEN pw_locked_until IS NULL THEN pw_fails + 1 ELSE 1 END,
      pw_locked_until = CASE WHEN pw_locked_until IS NULL AND pw_fails >= 4 THEN now() + interval '15 minutes' END
    WHERE username = $1 AND password_hash IS NOT NULL AND status = 'ACTIVE' AND (pw_locked_until IS NULL OR pw_locked_until < now())
    RETURNING id, password_hash, account_type, array(SELECT role FROM user_roles WHERE user_id = users.id) AS roles`, [b.userId]);
  if (!u || !(await verify(u.password_hash, b.password))) throw new HttpError(401, 'LOGIN_FAILED');
  await pool.query('UPDATE users SET pw_fails = 0, pw_locked_until = NULL WHERE id = $1', [u.id]);
  // once Microsoft sign-in is live, HR can switch off employee passwords (admins and caterers keep them)
  if (!config.employeePasswordLogin && u.account_type !== 'CATERER' && !u.roles.includes('ADMIN')) throw forbidden('USE_MICROSOFT');
  await startSession(res, u.id, req.get('user-agent'), 'PASSWORD');
  res.json({ ok: true });
});

/** Section 13.1: a one-time code, only for support staff accounts (never for accounts with a password). */
authRoutes.post('/auth/activate', async (req, res) => {
  httpsOnly(req);
  const b = z.object({ empCode: z.string().trim().min(1).max(30), code: z.string().max(20), pin }).parse(req.body);
  const userId = await tx(async (db) => {
    const a = await one(db, `SELECT a.id, a.code_hash, u.id AS user_id FROM activation_codes a JOIN users u ON u.id = a.user_id
      WHERE lower(u.emp_code) = lower($1) AND u.account_type = 'LOCAL' AND u.password_hash IS NULL AND u.status = 'ACTIVE'
        AND a.used_at IS NULL AND a.expires_at > now() AND a.attempts < 5 ORDER BY a.id DESC LIMIT 1 FOR UPDATE OF a`, [b.empCode]);
    if (!a) return null;
    await db.query('UPDATE activation_codes SET attempts = attempts + 1 WHERE id = $1', [a.id]);
    if (!(await verify(a.code_hash, b.code.replace(/\s/g, '').toUpperCase()))) return null; // commit the counted try
    await db.query('UPDATE activation_codes SET used_at = now() WHERE id = $1', [a.id]);
    await db.query('UPDATE users SET pin_hash = $1, pin_fails = 0, pin_locked_until = NULL WHERE id = $2', [await hash(b.pin), a.user_id]);
    await audit(db, a.user_id, 'ACTIVATED', 'user', a.user_id);
    return a.user_id as string;
  });
  if (!userId) throw new HttpError(401, 'BAD_CODE');
  await startSession(res, userId, req.get('user-agent'), 'ACTIVATION');
  res.json({ ok: true });
});

authRoutes.post('/auth/logout', requireAuth, async (req, res) => {
  const endpoint = z.object({ endpoint: z.string().max(1000).optional() }).parse(req.body ?? {}).endpoint;
  if (endpoint) await pool.query('DELETE FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, me(res).id]);
  await tx((db) => endSessions(db, me(res).id, 'LOGOUT'));
  res.clearCookie('sid', { path: '/' }).json({ ok: true });
});

/** Development only, and only from this computer: a stand-in until Microsoft sign-in is registered. */
authRoutes.post('/auth/test-login', async (req, res) => {
  if (!config.testLogin || !isLocalRequest(req)) throw notFound();
  const { email } = z.object({ email: z.email() }).parse(req.body);
  const u = await one(pool, `SELECT id FROM users WHERE lower(email) = lower($1) AND account_type = 'M365' AND status = 'ACTIVE'`, [email]);
  if (!u) throw forbidden('NOT_REGISTERED');
  await startSession(res, u.id, req.get('user-agent'), 'TEST');
  res.json({ ok: true });
});

// ---- Microsoft 365 (Entra ID), authorization code with PKCE; tokens stay on the server ----
let msal: ConfidentialClientApplication | null = null;
const client = () => (msal ??= new ConfidentialClientApplication({ auth: { clientId: config.entra!.clientId,
  authority: `https://login.microsoftonline.com/${config.entra!.tenant}`, clientSecret: config.entra!.secret } }));
const redirectUri = () => `${config.baseUrl}/auth/callback`;
export const m365 = { // replaced by tests
  async start(state: string, challenge: string, reauth: boolean) {
    return client().getAuthCodeUrl({ scopes: ['openid', 'profile', 'email'], redirectUri: redirectUri(), state,
      codeChallenge: challenge, codeChallengeMethod: 'S256', ...(reauth ? { prompt: 'login' } : {}) });
  },
  async claims(code: string, verifier: string): Promise<Record<string, string>> {
    const r = await client().acquireTokenByCode({ code, scopes: ['openid', 'profile', 'email'], redirectUri: redirectUri(), codeVerifier: verifier });
    return r.idTokenClaims as Record<string, string>;
  },
};
const stateCookie = { httpOnly: true, secure: !config.isDev, sameSite: 'lax' as const, maxAge: 600_000, path: '/auth' };

authRoutes.get('/auth/microsoft', async (req, res) => {
  if (!config.entra) throw notFound();
  const crypto = new CryptoProvider();
  const { verifier, challenge } = await crypto.generatePkceCodes();
  const state = crypto.createNewGuid();
  res.cookie('m365', JSON.stringify({ verifier, state }), stateCookie);
  res.redirect(await m365.start(state, challenge, req.query.reauth === '1'));
});

authRoutes.get('/auth/callback', async (req, res) => {
  if (!config.entra) throw notFound();
  let saved: { verifier?: string; state?: string } = {};
  try { saved = JSON.parse(req.cookies.m365 ?? '{}'); } catch { /* bad cookie */ }
  res.clearCookie('m365', stateCookie);
  const { code, state } = req.query as Record<string, string | undefined>;
  if (!code || !state || state !== saved.state) return res.redirect('/?error=SIGN_IN_FAILED');
  const claims = await m365.claims(code, saved.verifier!).catch(() => null);
  if (!claims) return res.redirect('/?error=SIGN_IN_FAILED');
  const email = claims.email || claims.preferred_username || '';
  // only people on HR's list: matched by their Microsoft ID, or the first time by office email
  const u = (await one(pool, `SELECT id FROM users WHERE entra_oid = $1 AND status = 'ACTIVE'`, [claims.oid]))
    ?? (email ? await one(pool, `UPDATE users SET entra_oid = $2 WHERE lower(email) = lower($1) AND entra_oid IS NULL
        AND account_type <> 'CATERER' AND status = 'ACTIVE' RETURNING id`, [email, claims.oid]) : undefined);
  if (!u) return res.redirect('/?error=NOT_REGISTERED');
  await startSession(res, u.id, req.get('user-agent'), 'M365');
  res.redirect('/');
});

// ---- the signed-in person ----
authRoutes.get('/api/me', requireAuth, async (_req, res) => {
  const u = me(res);
  const vendor = u.accountType === 'CATERER'
    ? (await one(pool, 'SELECT v.name FROM vendor_users vu JOIN vendors v ON v.id = vu.vendor_id WHERE vu.user_id = $1', [u.id]))?.name : undefined;
  const { sessionId: _s, ...safe } = u;
  res.json({ ...safe, vendor, cardMinutes: (await getSettings()).card_expiry_minutes });
});

authRoutes.post('/api/change-password', requireAuth, async (req, res) => {
  const u = me(res);
  const b = z.object({ password: z.string().min(10).max(200), current: z.string().max(200).optional() }).parse(req.body);
  const row = await one(pool, 'SELECT password_hash FROM users WHERE id = $1', [u.id]);
  if (!row?.password_hash) throw refuse('NO_PASSWORD');
  if (!u.mustChange && !(b.current && (await verify(row.password_hash, b.current)))) throw forbidden('WRONG_PASSWORD');
  if (await verify(row.password_hash, b.password)) throw refuse('SAME_PASSWORD');
  await tx(async (db) => {
    await db.query('UPDATE users SET password_hash = $1, must_change = false, pw_fails = 0, pw_locked_until = NULL WHERE id = $2', [await hash(b.password), u.id]);
    await audit(db, u.id, 'PASSWORD_CHANGED', 'user', u.id);
  });
  res.json({ ok: true });
});

authRoutes.post('/api/me/pin', requireAuth, requireRole('EMPLOYEE'), async (req, res) => {
  const b = z.object({ pin }).parse(req.body);
  const r = await pool.query('UPDATE users SET pin_hash = $1, pin_fails = 0, pin_locked_until = NULL WHERE id = $2 AND pin_hash IS NULL', [await hash(b.pin), me(res).id]);
  if (!r.rowCount) throw refuse('PIN_ALREADY_SET');
  res.status(201).json({ ok: true });
});

/** Change with the current PIN, or (forgotten PIN) right after signing in again with Microsoft or password. */
authRoutes.put('/api/me/pin', requireAuth, requireRole('EMPLOYEE'), async (req, res) => {
  const u = me(res);
  const b = z.object({ pin, current: pin.optional() }).parse(req.body);
  if (b.current) await checkPin(u.id, b.current);
  else if (!(u.freshSignIn && (u.method === 'M365' || u.method === 'PASSWORD' || u.method === 'TEST'))) throw forbidden('SIGN_IN_AGAIN');
  await tx(async (db) => {
    await db.query('UPDATE users SET pin_hash = $1, pin_fails = 0, pin_locked_until = NULL WHERE id = $2', [await hash(b.pin), u.id]);
    await audit(db, u.id, 'PIN_CHANGED', 'user', u.id);
  });
  res.json({ ok: true });
});
