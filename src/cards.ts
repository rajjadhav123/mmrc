// Café Cards (section 13). v9: the QR is made from a seed plus the server secret, so the owner can open it
// again in the app. The database alone cannot rebuild it, and paying with it still needs the PIN.
import { createHmac, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { audit } from './audit';
import { me, requireAuth, requireRole } from './auth';
import { cardHash } from './caterer';
import { config } from './config';
import { all, one, pool, tx, type Db } from './db';
import { refuse } from './errors';
import { qrSvg } from './vendor';

const tokenFor = (seed: string) => createHmac('sha256', config.hashSecret).update(`cafe-card:${seed}`).digest('base64url');
export const cardText = (seed: string) => `MMRC-CARD:${tokenFor(seed)}`;
const picture = (seed: string) => qrSvg(cardText(seed));

/** Makes a new card; any older one stops at once. */
export async function newCard(db: Db, userId: string, issuedBy: string) {
  const seed = randomBytes(18).toString('base64url');
  await db.query('UPDATE cafe_cards SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await db.query('INSERT INTO cafe_cards (user_id, token_hash, issued_by, seed) VALUES ($1, $2, $3, $4)', [userId, cardHash(tokenFor(seed)), issuedBy, seed]);
  return seed;
}

export const cardRoutes = Router();
const emp = [requireAuth, requireRole('EMPLOYEE')] as const;
const hr = [requireAuth, requireRole('ADMIN')] as const;

/** NONE: no card yet. READY: shown here. PRINTED: an older HR card that cannot be shown. BLOCKED: ask HR. */
async function myCard(userId: string) {
  const u = await one(pool, 'SELECT name, emp_code, department FROM users WHERE id = $1', [userId]);
  const rows = await all<{ seed: string | null; revoked_at: Date | null }>(pool, 'SELECT seed, revoked_at FROM cafe_cards WHERE user_id = $1', [userId]);
  const current = rows.find((r) => !r.revoked_at);
  const who = { name: u.name as string, empCode: (u.emp_code ?? '') as string, department: u.department as string | null };
  if (!current) return { ...who, state: rows.length ? 'BLOCKED' : 'NONE' };
  if (!current.seed) return { ...who, state: 'PRINTED' };
  return { ...who, state: 'READY', svg: await picture(current.seed) };
}
cardRoutes.get('/api/me/card', ...emp, async (_req, res) => { res.json(await myCard(me(res).id)); });
cardRoutes.post('/api/me/card', ...emp, async (req, res) => {
  const { replace } = z.object({ replace: z.boolean().default(false) }).parse(req.body ?? {});
  const userId = me(res).id;
  await tx(async (db) => {
    await db.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]); // a double tap makes one card
    const rows = await all<{ seed: string | null; revoked_at: Date | null }>(db, 'SELECT seed, revoked_at FROM cafe_cards WHERE user_id = $1', [userId]);
    const current = rows.find((r) => !r.revoked_at);
    if (!current && rows.length) throw refuse('CARD_BLOCKED'); // HR blocked it: only HR gives a new one
    if (current && (current.seed || !replace)) return;
    await newCard(db, userId, userId);
    await audit(db, userId, 'ISSUE_OWN_CARD', 'user', userId);
  });
  res.status(201).json(await myCard(userId));
});

/** One print job for everyone who has a PIN. Old printed cards and blocked cards are left as they are. */
cardRoutes.post('/api/admin/cards/print', ...hr, async (_req, res) => {
  const result = await tx(async (db) => {
    const people = await all<{ id: string; name: string; emp_code: string | null; pin: boolean; seed: string | null; live: boolean; ever: boolean }>(db,
      `SELECT u.id, u.name, u.emp_code, u.pin_hash IS NOT NULL AS pin, c.seed, c.id IS NOT NULL AS live,
         EXISTS (SELECT 1 FROM cafe_cards x WHERE x.user_id = u.id) AS ever
       FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'EMPLOYEE'
       LEFT JOIN cafe_cards c ON c.user_id = u.id AND c.revoked_at IS NULL WHERE u.status = 'ACTIVE' ORDER BY u.name, u.id`);
    const cards: { name: string; empCode: string; seed: string }[] = [];
    const skipped = { noPin: 0, oldPrinted: 0, blocked: 0 };
    for (const p of people) {
      if (!p.pin) skipped.noPin++;
      else if (p.live && !p.seed) skipped.oldPrinted++;
      else if (!p.live && p.ever) skipped.blocked++;
      else cards.push({ name: p.name, empCode: p.emp_code ?? '', seed: p.seed ?? (await newCard(db, p.id, me(res).id)) });
    }
    await audit(db, me(res).id, 'PRINT_CARDS', 'user', 'all', undefined, { count: cards.length });
    return { cards, skipped };
  });
  res.json({ skipped: result.skipped, cards: await Promise.all(result.cards.map(async (c) => ({ name: c.name, empCode: c.empCode, svg: await picture(c.seed) }))) });
});
