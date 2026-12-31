// Items need HR approval with a fixed category (D7); caterers publish today's menu per meal.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import express, { Router, type RequestHandler } from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import { audit } from './audit';
import { endSessions, hash, me, requireAuth, requireRole } from './auth';
import { config } from './config';
import { SLOTS } from './counter';
import { all, one, pool, tx } from './db';
import { HttpError, notFound, refuse } from './errors';
import { id } from './employee';
import { notify, notifyAdmins } from './notify';
import { vendorOf } from './orders';
import { getSettings } from './settings';
import { TODAY_SQL } from './time';

export const menuRoutes = Router();
/** Section 18: after a contract has closed, that vendor can read its records but not change anything. */
const stillTrading: RequestHandler = async (_req, res, next) => {
  const vendorId = await vendorOf(pool, me(res).id);
  const ended = await one(pool, `SELECT 1 WHERE EXISTS (SELECT 1 FROM contracts WHERE vendor_id = $1 AND status = 'CLOSED')
    AND NOT EXISTS (SELECT 1 FROM contracts WHERE vendor_id = $1 AND status <> 'CLOSED')`, [vendorId]);
  if (ended) throw refuse('CONTRACT_CLOSED');
  next();
};
const cat = [requireAuth, requireRole('CATERER')] as const;
const write = [requireAuth, requireRole('CATERER'), stillTrading] as const;
const hr = [requireAuth, requireRole('ADMIN')] as const;
const paise = z.coerce.number().min(1).max(5000).transform((r) => Math.round(r * 100));
const name = z.string().trim().min(1).max(80);
const category = z.enum(['FOOD', 'BEVERAGE']);
const slot = z.enum(SLOTS);
export const photoDir = path.join(config.dataDir, 'photos');

// HR creates a vendor with its counter login
menuRoutes.post('/api/admin/caterers', ...hr, async (req, res) => {
  const b = z.object({ vendor: name, userId: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, 'User ID: 3 to 30 letters, digits . _ -'),
    contact: z.string().trim().max(80).default(''), phone: z.string().trim().max(20).default(''), email: z.union([z.email(), z.literal('')]).default('') }).parse(req.body);
  const password = randomBytes(9).toString('base64url');
  await tx(async (db) => {
    const uid = (await one(db, `INSERT INTO users (account_type, username, password_hash, must_change, name) VALUES ('CATERER', $1, $2, true, $3) RETURNING id`,
      [b.userId, await hash(password), b.vendor])).id;
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'CATERER')`, [uid]);
    const vid = (await one(db, 'INSERT INTO vendors (name, contact, phone, email) VALUES ($1, $2, $3, $4) RETURNING id', [b.vendor, b.contact || null, b.phone || null, b.email || null])).id;
    await db.query('INSERT INTO vendor_users (user_id, vendor_id) VALUES ($1, $2)', [uid, vid]);
    await audit(db, me(res).id, 'CREATE_VENDOR', 'vendor', vid, undefined, { name: b.vendor });
  });
  res.status(201).json({ userId: b.userId, password });
});

/** Section 14: the counter tablet and the owner's phone each need their own login. */
menuRoutes.post('/api/admin/vendors/:id/logins', ...hr, async (req, res) => {
  const vendorId = id.parse(req.params.id);
  const { userId } = z.object({ userId: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, 'User ID: 3 to 30 letters, digits . _ -') }).parse(req.body);
  const password = randomBytes(9).toString('base64url');
  await tx(async (db) => {
    const v = await one(db, `SELECT v.name, bool_or(u.status = 'ACTIVE') AS active FROM vendors v JOIN vendor_users vu ON vu.vendor_id = v.id
      JOIN users u ON u.id = vu.user_id WHERE v.id = $1 GROUP BY v.id`, [vendorId]);
    if (!v) throw notFound();
    if (!v.active) throw refuse('NOT_ACTIVE');
    const uid = (await one(db, `INSERT INTO users (account_type, username, password_hash, must_change, name) VALUES ('CATERER', $1, $2, true, $3) RETURNING id`,
      [userId, await hash(password), v.name])).id;
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'CATERER')`, [uid]);
    await db.query('INSERT INTO vendor_users (user_id, vendor_id) VALUES ($1, $2)', [uid, vendorId]);
    await audit(db, me(res).id, 'ADD_VENDOR_LOGIN', 'vendor', vendorId, undefined, { userId });
  });
  res.status(201).json({ userId, password });
});
menuRoutes.post('/api/admin/vendor-logins/:userId/password', ...hr, async (req, res) => {
  const userId = id.parse(req.params.userId);
  const password = randomBytes(9).toString('base64url');
  await tx(async (db) => {
    const r = await db.query(`UPDATE users SET password_hash = $2, must_change = true, pw_fails = 0, pw_locked_until = NULL
      WHERE id = $1 AND account_type = 'CATERER'`, [userId, await hash(password)]);
    if (!r.rowCount) throw notFound();
    await endSessions(db, userId, 'PASSWORD_RESET');
    await audit(db, me(res).id, 'RESET_PASSWORD', 'user', userId);
  });
  res.json({ password });
});

const ITEM = 'id, name, category, price_paise, pending_price_paise, photo_path AS photo, approval';
menuRoutes.post('/api/vendor/items', ...write, async (req, res) => {
  const b = z.object({ name, category, price: paise }).parse(req.body);
  const vendorId = await vendorOf(pool, me(res).id);
  if (await one(pool, `SELECT 1 FROM items WHERE vendor_id = $1 AND lower(name) = lower($2) AND approval <> 'RETIRED'`, [vendorId, b.name])) throw refuse('ALREADY_EXISTS');
  const itemId = await tx(async (db) => {
    const r = await one(db, 'INSERT INTO items (vendor_id, name, category, price_paise) VALUES ($1, $2, $3, $4) RETURNING id', [vendorId, b.name, b.category, b.price]);
    await audit(db, me(res).id, 'PROPOSE_ITEM', 'item', r.id, undefined, b);
    await notifyAdmins(db, { subject: 'New item to approve', message: b.name, link: '/admin/items', channels: ['APP'] });
    return r.id;
  });
  res.status(201).json({ id: itemId });
});
menuRoutes.get('/api/vendor/items', ...cat, async (_req, res) => {
  res.json(await all(pool, `SELECT ${ITEM} FROM items WHERE vendor_id = $1 ORDER BY (approval = 'RETIRED'), category, name`, [await vendorOf(pool, me(res).id)]));
});

async function ownItem(userId: string, itemId: string) {
  const vendorId = await vendorOf(pool, userId);
  const item = await one(pool, `SELECT ${ITEM}, vendor_id FROM items WHERE id = $1`, [itemId]);
  if (!item || item.vendor_id !== vendorId) throw notFound();
  return item;
}
menuRoutes.put('/api/vendor/items/:id', ...write, async (req, res) => {
  const { price } = z.object({ price: paise }).parse(req.body);
  const item = await ownItem(me(res).id, id.parse(req.params.id));
  const needs = (await getSettings()).price_needs_approval && item.approval === 'APPROVED';
  await tx(async (db) => {
    await db.query(`UPDATE items SET ${needs ? 'pending_price_paise' : 'price_paise'} = $2 WHERE id = $1`, [item.id, price]);
    await audit(db, me(res).id, needs ? 'PROPOSE_PRICE' : 'SET_PRICE', 'item', item.id, { price: item.price_paise }, { price });
    if (needs) await notifyAdmins(db, { subject: 'Price change to approve', message: item.name, link: '/admin/items', channels: ['APP'] });
  });
  res.json({ ok: true, waiting: needs });
});
const retire = (userId: string, itemId: string) => tx(async (db) => {
  await db.query(`UPDATE items SET approval = 'RETIRED' WHERE id = $1`, [itemId]);
  await audit(db, userId, 'RETIRE_ITEM', 'item', itemId);
});
menuRoutes.post('/api/vendor/items/:id/retire', ...write, async (req, res) => {
  const item = await ownItem(me(res).id, id.parse(req.params.id));
  await retire(me(res).id, item.id);
  res.json({ ok: true });
});

/** Photos: images only, size limited, decoded and re-encoded so nothing hidden survives (section 26). */
menuRoutes.post('/api/vendor/items/:id/photo', ...write, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '12mb' }), async (req, res) => {
  const item = await ownItem(me(res).id, id.parse(req.params.id));
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'BAD_IMAGE');
  const image = await sharp(req.body, { limitInputPixels: 60_000_000 }).rotate().resize(640, 640, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 78 }).toBuffer().catch(() => { throw new HttpError(400, 'BAD_IMAGE'); });
  await mkdir(photoDir, { recursive: true });
  const file = `${randomUUID()}.webp`;
  await writeFile(path.join(photoDir, file), image);
  await tx(async (db) => {
    await db.query('UPDATE items SET photo_path = $2 WHERE id = $1', [item.id, file]);
    await audit(db, me(res).id, 'SET_PHOTO', 'item', item.id);
  });
  if (item.photo) await rm(path.join(photoDir, path.basename(item.photo)), { force: true });
  res.status(201).json({ photo: file });
});

// ---- HR approval ----
menuRoutes.get('/api/admin/items', ...hr, async (req, res) => {
  const status = z.enum(['PENDING', 'APPROVED', 'RETIRED']).default('PENDING').parse(req.query.status);
  res.json(await all(pool, `SELECT i.id, i.name, i.category, i.price_paise, i.pending_price_paise, i.photo_path AS photo, i.approval, v.name AS vendor
    FROM items i JOIN vendors v ON v.id = i.vendor_id WHERE i.approval = $1 OR ($1 = 'PENDING' AND i.pending_price_paise IS NOT NULL AND i.approval = 'APPROVED')
    ORDER BY v.name, i.category, i.name`, [status]));
});
menuRoutes.post('/api/admin/items/:id/approve', ...hr, async (req, res) => {
  const b = z.object({ category }).parse(req.body);
  const itemId = id.parse(req.params.id);
  await tx(async (db) => {
    const r = await one(db, `UPDATE items SET category = $2, approval = 'APPROVED', approved_by = $3 WHERE id = $1 AND approval = 'PENDING' RETURNING name, vendor_id`,
      [itemId, b.category, me(res).id]);
    if (!r) throw notFound();
    await audit(db, me(res).id, 'APPROVE_ITEM', 'item', itemId, undefined, b);
    const staff = (await all(db, 'SELECT user_id FROM vendor_users WHERE vendor_id = $1', [r.vendor_id])).map((x) => x.user_id);
    await notify(db, staff, { subject: 'Item approved', message: `${r.name} can now be put on the menu.`, link: '/menu', channels: ['APP'] });
  });
  res.json({ ok: true });
});
menuRoutes.post('/api/admin/items/:id/reject', ...hr, async (req, res) => {
  const itemId = id.parse(req.params.id);
  await tx(async (db) => {
    if (!(await db.query(`UPDATE items SET approval = 'RETIRED' WHERE id = $1 AND approval = 'PENDING'`, [itemId])).rowCount) throw notFound();
    await audit(db, me(res).id, 'REJECT_ITEM', 'item', itemId);
  });
  res.json({ ok: true });
});
menuRoutes.post('/api/admin/items/:id/retire', ...hr, async (req, res) => { await retire(me(res).id, id.parse(req.params.id)); res.json({ ok: true }); });
menuRoutes.post('/api/admin/items/:id/price', ...hr, async (req, res) => {
  const { approve } = z.object({ approve: z.boolean() }).parse(req.body);
  const itemId = id.parse(req.params.id);
  await tx(async (db) => {
    const r = await db.query(`UPDATE items SET ${approve ? 'price_paise = pending_price_paise,' : ''} pending_price_paise = NULL WHERE id = $1 AND pending_price_paise IS NOT NULL`, [itemId]);
    if (!r.rowCount) throw notFound();
    // menus published today must not keep a price HR has not accepted
    if (approve) await db.query(`UPDATE menu_entries m SET price_paise = i.price_paise, updated_at = now() FROM items i WHERE i.id = m.item_id AND i.id = $1 AND m.menu_date = ${TODAY_SQL}`, [itemId]);
    await audit(db, me(res).id, approve ? 'APPROVE_PRICE' : 'REJECT_PRICE', 'item', itemId);
  });
  res.json({ ok: true });
});

// ---- the daily menu ----
menuRoutes.get('/api/vendor/menu', ...cat, async (req, res) => {
  const meal = slot.default('ALL_DAY').parse(req.query.slot);
  res.json(await all(pool, `SELECT i.id, i.name, i.category, i.photo_path AS photo, i.price_paise AS default_paise, m.price_paise, coalesce(m.available, false) AS available,
      array(SELECT meal_slot FROM menu_entries x WHERE x.item_id = i.id AND x.menu_date = ${TODAY_SQL} AND x.available AND x.meal_slot <> $2) AS also_in
    FROM items i LEFT JOIN menu_entries m ON m.item_id = i.id AND m.menu_date = ${TODAY_SQL} AND m.meal_slot = $2
    WHERE i.vendor_id = $1 AND i.approval = 'APPROVED' ORDER BY i.category, i.name`, [await vendorOf(pool, me(res).id), meal]));
});
menuRoutes.post('/api/vendor/menu', ...write, async (req, res) => {
  const b = z.object({ itemId: id, price: paise.optional(), available: z.boolean(), slot: slot.default('ALL_DAY') }).parse(req.body);
  const item = await ownItem(me(res).id, b.itemId);
  if (item.approval !== 'APPROVED') throw notFound();
  const price = b.price ?? item.price_paise;
  if (price !== item.price_paise && (await getSettings()).price_needs_approval) throw refuse('PRICE_NEEDS_APPROVAL');
  await tx(async (db) => {
    await db.query(`INSERT INTO menu_entries (item_id, menu_date, meal_slot, price_paise, available) VALUES ($1, ${TODAY_SQL}, $2, $3, $4)
      ON CONFLICT (item_id, menu_date, meal_slot) DO UPDATE SET price_paise = $3, available = $4, updated_at = now()`, [b.itemId, b.slot, price, b.available]);
    await audit(db, me(res).id, 'SET_MENU', 'item', b.itemId, undefined, { slot: b.slot, price, available: b.available });
  });
  res.json({ ok: true });
});
/** Copy the most recent earlier day (not just yesterday, so it works after a Sunday or holiday). */
menuRoutes.post('/api/vendor/menu/copy', ...write, async (_req, res) => {
  const vendorId = await vendorOf(pool, me(res).id);
  const copied = await tx(async (db) => {
    const r = await db.query(`INSERT INTO menu_entries (item_id, menu_date, meal_slot, price_paise)
      SELECT m.item_id, ${TODAY_SQL}, m.meal_slot, CASE WHEN $2 THEN i.price_paise ELSE m.price_paise END
      FROM menu_entries m JOIN items i ON i.id = m.item_id WHERE i.vendor_id = $1 AND i.approval = 'APPROVED' AND m.available AND m.menu_date =
        (SELECT max(m2.menu_date) FROM menu_entries m2 JOIN items i2 ON i2.id = m2.item_id WHERE i2.vendor_id = $1 AND m2.menu_date < ${TODAY_SQL})
      ON CONFLICT (item_id, menu_date, meal_slot) DO NOTHING`, [vendorId, (await getSettings(db)).price_needs_approval]);
    await audit(db, me(res).id, 'COPY_MENU', 'vendor', vendorId, undefined, { items: r.rowCount });
    return r.rowCount ?? 0;
  });
  res.json({ ok: true, copied });
});
