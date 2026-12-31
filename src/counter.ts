// Which vendor may take orders right now (golden rule 10), and today's menu priced on the server (rule 5).
import { all, one, type Db, type Q } from './db';
import { refuse } from './errors';
import type { Category } from './money';
import type { Settings } from './settings';
import { istTime, TODAY_SQL } from './time';

export type Counter = { contract_id: string; vendor_id: string; vendor: string; canteen: string; code: string; token: string; status: string };
const FROM = `FROM qr_codes q JOIN contracts c ON c.id = q.contract_id JOIN vendors v ON v.id = c.vendor_id JOIN canteens k ON k.id = c.canteen_id`;
const COLS = `c.id AS contract_id, c.vendor_id, v.name AS vendor, k.name AS canteen, q.counter_code AS code, q.token, c.status`;
export const LIVE = `q.revoked_at IS NULL AND c.status IN ('ACTIVE','CLOSING') AND now() >= c.starts_at AND now() < c.ends_at`;

/** The counter behind a scanned QR token or typed code, or a clear reason why it cannot be used. */
export async function findCounter(q: Q, by: { code?: string; token?: string }): Promise<Counter> {
  const [col, value] = by.token ? ['q.token', by.token] : ['q.counter_code', (by.code ?? '').trim().toUpperCase()];
  const live = await one<Counter>(q, `SELECT ${COLS} ${FROM} WHERE ${col} = $1 AND ${LIVE}`, [value]);
  if (live) return live;
  const old = await one(q, `SELECT q.revoked_at, c.status, c.starts_at > now() AS early, c.ends_at <= now() AS ended ${FROM} WHERE ${col} = $1`, [value]);
  if (!old) throw refuse('NO_COUNTER');
  if (old.status === 'SUSPENDED') throw refuse('SUSPENDED');
  if (['SCHEDULED', 'DRAFT'].includes(old.status) || old.early) throw refuse('NOT_YET_LIVE');
  if (old.revoked_at && ['ACTIVE', 'CLOSING'].includes(old.status) && !old.ended) throw refuse('QR_REPLACED');
  throw refuse('VENDOR_GONE');
}
/** Cabin and pickup orders have no QR: they go to the main canteen's live vendor. */
export async function mainCounter(q: Q): Promise<Counter> {
  const c = await one<Counter>(q, `SELECT ${COLS} ${FROM} WHERE k.id = (SELECT min(id) FROM canteens) AND ${LIVE} ORDER BY c.id DESC LIMIT 1`);
  if (!c) throw refuse('NO_VENDOR');
  return c;
}
export const vendorCounter = (q: Q, vendorId: string) => one<Counter>(q,
  `SELECT ${COLS} ${FROM} WHERE c.vendor_id = $1 AND ${LIVE} ORDER BY c.id DESC LIMIT 1`, [vendorId]);

export const SLOTS = ['BREAKFAST', 'LUNCH', 'SNACKS', 'ALL_DAY'] as const;
/** Tea/coffee (ALL_DAY) is always open; other meals follow HR's serving hours. */
export const openSlots = (hours: Settings['meal_hours'], now = istTime()) =>
  SLOTS.filter((s) => s === 'ALL_DAY' || !hours[s] || (now >= hours[s]![0] && now < hours[s]![1]));

export type Line = { item_id: string; name: string; category: Category; unit_price_paise: number; qty: number; meal_slot: string };
export async function priceItems(db: Db, vendorId: string, items: { id: string; qty: number }[], s: Settings): Promise<Line[]> {
  const qty = new Map<string, number>();
  for (const i of items) qty.set(i.id, (qty.get(i.id) ?? 0) + i.qty); // the same item twice is one line
  if ([...qty.values()].some((n) => n > s.quantity_limit)) throw refuse('QUANTITY_LIMIT', { limit: s.quantity_limit });
  const found = await all<{ id: string; name: string; category: Category; price: number; open: boolean; slot: string }>(db,
    `SELECT DISTINCT ON (i.id) i.id, i.name, i.category, m.price_paise AS price, m.meal_slot = ANY($3) AS open, m.meal_slot AS slot
     FROM items i JOIN menu_entries m ON m.item_id = i.id AND m.menu_date = ${TODAY_SQL} AND m.available
     WHERE i.id = ANY($1::bigint[]) AND i.vendor_id = $2 AND i.approval = 'APPROVED'
     ORDER BY i.id, (m.meal_slot = ANY($3)) DESC, (m.meal_slot = 'ALL_DAY'), m.updated_at DESC`, [[...qty.keys()], vendorId, openSlots(s.meal_hours)]);
  return [...qty].map(([id, n]) => {
    const item = found.find((f) => f.id === id);
    if (!item) throw refuse('ITEM_GONE', { id });
    if (!item.open) throw refuse('NOT_SERVING', { name: item.name });
    return { item_id: id, name: item.name, category: item.category, unit_price_paise: item.price, qty: n, meal_slot: item.slot };
  });
}

/** What can be ordered now. v9: every item, because either wallet, or the person's own money, can pay for it. */
export async function menuFor(q: Q, vendorId: string, s: Settings) {
  const items = await all(q, `SELECT DISTINCT ON (i.category, i.name, i.id) i.id, i.name, i.category, m.price_paise, i.photo_path AS photo
    FROM items i JOIN menu_entries m ON m.item_id = i.id AND m.menu_date = ${TODAY_SQL} AND m.available AND m.meal_slot = ANY($2)
    WHERE i.vendor_id = $1 AND i.approval = 'APPROVED' ORDER BY i.category, i.name, i.id, (m.meal_slot = 'ALL_DAY'), m.updated_at DESC`,
    [vendorId, openSlots(s.meal_hours)]);
  return items.map((i) => ({ ...i, eligible: true })); // 'BEVERAGE' sorts first: tea and coffee on top
}
