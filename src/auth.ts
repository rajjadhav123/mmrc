// Sessions (section 14), passwords and PINs.
import argon2 from 'argon2';
import type { Request, RequestHandler, Response } from 'express';
import { config } from './config';
import { afterCommit, all, one, pool, tx, type Db } from './db';
import { forbidden, HttpError } from './errors';
import { publishSessions } from './events';
import { getSettings } from './settings';

// OWASP's recommended Argon2id settings: strong, and quick enough for a lunch rush. Older hashes still verify.
export const hashOpts = { secret: config.hashSecret, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const hash = (s: string) => argon2.hash(s, hashOpts);
export const verify = (h: string, s: string) => argon2.verify(h, s, hashOpts);

export type User = { id: string; name: string; roles: string[]; mustChange: boolean; hasPin: boolean; supportStaff: boolean;
  accountType: string; hasPassword: boolean; language: string; empCode: string | null; cabin: string | null; floor: string | null;
  sessionId: string; method: string; freshSignIn: boolean };

export async function endSessions(db: Db, userId: string, reason: string) {
  const ids = (await all<{ id: string }>(db, `UPDATE sessions SET revoked_at = now(), revoked_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL RETURNING id`,
    [userId, reason])).map((r) => r.id);
  afterCommit(db, () => publishSessions(ids, reason === 'NEW_LOGIN' ? 'SIGNED_IN_ELSEWHERE' : 'SIGNED_OUT'));
}

async function policy(db: Db, userId: string) {
  const u = await one(db, `SELECT u.account_type, u.password_hash IS NOT NULL AS has_pw, u.status,
    array(SELECT role FROM user_roles WHERE user_id = u.id) AS roles FROM users u WHERE u.id = $1`, [userId]);
  if (!u || u.status !== 'ACTIVE') throw forbidden('NOT_ACTIVE');
  if (u.roles.includes('ADMIN') || u.roles.includes('AUDITOR')) return { minutes: 30, sliding: true };
  if (u.account_type === 'CATERER') return { minutes: (await getSettings(db)).caterer_session_hours * 60, sliding: false };
  if (u.account_type === 'LOCAL' && !u.has_pw) return { minutes: 90 * 24 * 60, sliding: true }; // support staff: 90 days without use
  return { minutes: 8 * 60, sliding: false };
}

export function setCookie(res: Response, id: string) {
  res.cookie('sid', id, { httpOnly: true, secure: !config.isDev, sameSite: 'strict', maxAge: 90 * 86_400_000, path: '/' });
}

/** One active session per person: the newest sign-in wins (database index one_active_session). */
export async function startSession(res: Response, userId: string, device: string | undefined, method: 'PASSWORD' | 'ACTIVATION' | 'M365' | 'TEST') {
  const id = await tx(async (db) => {
    await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const p = await policy(db, userId);
    await endSessions(db, userId, 'NEW_LOGIN');
    return (await one(db, `INSERT INTO sessions (user_id, device, expires_at, method) VALUES ($1, $2, now() + make_interval(mins => $3), $4) RETURNING id`,
      [userId, (device ?? '').slice(0, 200), p.minutes, method])).id as string;
  });
  setCookie(res, id);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const requireAuth: RequestHandler = async (req, res, next) => {
  const sid = typeof req.cookies.sid === 'string' ? req.cookies.sid : '';
  if (!UUID.test(sid)) throw new HttpError(401, 'SIGN_IN');
  const s = await one(pool, `SELECT s.id AS sid, s.revoked_reason, s.method, s.created_at > now() - interval '5 minutes' AS fresh,
      s.revoked_at IS NULL AND s.expires_at > now() AS live, s.last_seen_at < now() - interval '1 minute' AS stale,
      u.id, u.name, u.status, u.account_type, u.password_hash IS NOT NULL AS has_pw, u.must_change, u.pin_hash IS NOT NULL AS has_pin,
      u.language, u.emp_code, u.cabin, u.floor, array(SELECT role FROM user_roles WHERE user_id = u.id) AS roles
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`, [sid]);
  if (!s?.live || s.status !== 'ACTIVE') throw new HttpError(401, s?.revoked_reason === 'NEW_LOGIN' ? 'SIGNED_IN_ELSEWHERE' : 'SIGN_IN');
  const supportStaff = s.account_type === 'LOCAL' && !s.has_pw;
  const sliding = supportStaff || s.roles.includes('ADMIN') || s.roles.includes('AUDITOR');
  // background polling and the live stream must not keep an idle HR session alive
  if (sliding && s.stale && !req.headers['x-background'] && !/\/(events|stream)$/.test(req.path)) {
    const minutes = s.roles.includes('ADMIN') || s.roles.includes('AUDITOR') ? 30 : 90 * 24 * 60;
    await pool.query('UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(mins => $2) WHERE id = $1', [sid, minutes]);
  }
  res.locals.user = { id: s.id, name: s.name, roles: s.roles, mustChange: s.must_change, hasPin: s.has_pin, supportStaff, accountType: s.account_type, hasPassword: s.has_pw,
    language: s.language, empCode: s.emp_code, cabin: s.cabin, floor: s.floor, sessionId: sid, method: s.method, freshSignIn: s.fresh } satisfies User;
  next();
};
export const requireRole = (...roles: string[]): RequestHandler => (req, res, next) => {
  const u = res.locals.user as User;
  if (u.mustChange) throw forbidden('CHANGE_PASSWORD');
  if (!roles.some((r) => u.roles.includes(r))) throw forbidden();
  next();
};
export const me = (res: Response) => res.locals.user as User;
export const isLocalRequest = (req: Request) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

/** Five wrong PINs lock payments for 15 minutes. The try is counted before checking, so parallel guesses cannot slip past. */
export async function checkPin(userId: string, pin: string) {
  const u = await one(pool, `UPDATE users SET pin_fails = CASE WHEN pin_locked_until IS NULL THEN pin_fails + 1 ELSE 1 END,
      pin_locked_until = CASE WHEN pin_locked_until IS NULL AND pin_fails >= 4 THEN now() + interval '15 minutes' END
    WHERE id = $1 AND pin_hash IS NOT NULL AND (pin_locked_until IS NULL OR pin_locked_until < now()) RETURNING pin_hash`, [userId]);
  if (!u) {
    const x = await one(pool, 'SELECT pin_hash IS NULL AS none FROM users WHERE id = $1', [userId]);
    throw forbidden(x?.none ? 'PIN_NOT_SET' : 'PIN_LOCKED');
  }
  if (!(await verify(u.pin_hash, pin))) throw forbidden('WRONG_PIN');
  await pool.query('UPDATE users SET pin_fails = 0, pin_locked_until = NULL WHERE id = $1', [userId]);
}
