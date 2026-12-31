import { z } from 'zod';
import { all, pool, type Db, type Q } from './db';

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const hours = z.tuple([hhmm, hhmm]).refine(([from, to]) => from < to, 'The start must be before the end').nullable(); // null = open all day
const n = (min: number, max: number) => z.number().int().min(min).max(max);
/** Every amount, time and limit is a setting, not code (golden rule 13). Defaults are the master document's. */
export const SETTINGS = {
  release_mode: { def: 'AUTO' as 'AUTO' | 'MANUAL', schema: z.enum(['AUTO', 'MANUAL']), label: 'Monthly token release' },
  meal_hours: { def: { BREAKFAST: null, LUNCH: null, SNACKS: null } as Record<'BREAKFAST' | 'LUNCH' | 'SNACKS', [string, string] | null>,
    schema: z.object({ BREAKFAST: hours, LUNCH: hours, SNACKS: hours }), label: 'Serving hours' },
  quantity_limit: { def: 20, schema: n(1, 100), label: 'Most of one item in one order' },
  card_expiry_minutes: { def: 15, schema: n(1, 240), label: 'Colour card turns grey after (minutes)' },
  cabin_accept_minutes: { def: 10, schema: n(1, 240), label: 'Refund a cabin order not accepted within (minutes)' },
  review_hold_minutes: { def: 30, schema: n(1, 240), label: 'Release a held payment after (minutes)' },
  request_email_minutes: { def: 60, schema: n(1, 1440), label: 'Email an unanswered request after (minutes)' },
  request_auto_hours: { def: 24, schema: n(1, 168), label: 'Auto-approve a request after (hours)' },
  request_max_paise: { def: 20_000, schema: n(100, 1_000_000), label: 'Most per verbal request (paise)' },
  request_max_open: { def: 3, schema: n(1, 50), label: 'Open requests per person' },
  request_max_per_day: { def: 5, schema: n(1, 100), label: 'Requests per person per day' },
  dispute_hours: { def: 72, schema: n(1, 720), label: 'Dispute window (hours)' },
  weekly_off: { def: [0, 6] as number[], schema: z.array(n(0, 6)).max(6), label: 'Weekly off days (0 = Sunday)' },
  day_close_time: { def: '23:00', schema: hhmm, label: 'Mark accepted cabin orders delivered at' },
  price_needs_approval: { def: false as boolean, schema: z.boolean(), label: 'HR must approve price changes' },
  card_balance_seconds: { def: 5, schema: n(0, 30), label: 'Show balance on counter tablet after card PIN (seconds, 0 = never)' },
  menu_reminder_time: { def: '08:00', schema: hhmm, label: 'Remind the caterer if no menu is published by' },
  due_limit_paise: { def: 0, schema: n(0, 10_000_000), label: 'Most one person can owe the canteen (0 = no limit)' },
  caterer_session_hours: { def: 12, schema: n(1, 24), label: 'Counter device stays signed in (hours)' },
};
export type Settings = { [K in keyof typeof SETTINGS]: (typeof SETTINGS)[K]['def'] };
export type SettingKey = keyof Settings;

export async function getSettings(q: Q = pool): Promise<Settings> {
  const rows = await all<{ key: SettingKey; value: unknown }>(q, `SELECT DISTINCT ON (key) key, value FROM settings
    WHERE effective_from <= now() ORDER BY key, effective_from DESC`);
  const out = Object.fromEntries(Object.entries(SETTINGS).map(([k, s]) => [k, s.def])) as Settings;
  for (const r of rows) if (r.key in SETTINGS) (out as Record<string, unknown>)[r.key] = r.value;
  return out;
}
export async function saveSetting(db: Db, key: SettingKey, value: unknown, userId: string) {
  const parsed = SETTINGS[key].schema.parse(value);
  await db.query('INSERT INTO settings (key, value, changed_by) VALUES ($1, $2, $3)', [key, JSON.stringify(parsed), userId]);
  return parsed;
}
