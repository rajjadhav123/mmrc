// Section 10: unusual tea/coffee payments, checked inside the payment while the person's money is locked.
import { all, one, type Db } from './db';

export type Action = 'OK' | 'FLAG' | 'REVIEW' | 'BLOCK';
export async function riskCheck(db: Db, userId: string, channel: string, beveragePaise: number, cups: number) {
  if (!beveragePaise) return { action: 'OK' as Action, hits: [] };
  // only tea/coffee paid with tokens counts: what a person pays from their own pocket is not limited
  const past = (await one<{ half: number; day: number }>(db, `SELECT
      coalesce(sum(x.paise) FILTER (WHERE o.created_at >= now() - interval '30 minutes'), 0)::int AS half,
      coalesce(sum(x.paise) FILTER (WHERE o.created_at >= date_trunc('day', now(), 'Asia/Kolkata')), 0)::int AS day
    FROM orders o CROSS JOIN LATERAL (SELECT greatest(coalesce(sum(i.unit_price_paise * i.qty), 0) - o.due_bev_paise, 0) AS paise
      FROM order_items i WHERE i.order_id = o.id AND i.category = 'BEVERAGE') x
    WHERE o.user_id = $1 AND o.created_at >= now() - interval '25 hours' AND o.status NOT IN ('CANCELLED','REJECTED','REFUNDED')`, [userId]))!;
  const value: Record<string, number> = { BEV_ORDER: beveragePaise, BEV_30MIN: beveragePaise + past.half, BEV_DAY: beveragePaise + past.day, BEV_CUPS: cups };
  // a rule for this channel replaces the 'ANY' rule at the same level
  const rules = await all<{ measure: string; at_least: number; action: Action }>(db, `SELECT DISTINCT ON (measure, at_least) measure, at_least, action
    FROM risk_rules WHERE active AND channel IN ($1, 'ANY') ORDER BY measure, at_least, (channel = 'ANY'), id DESC`, [channel]);
  const hits = rules.filter((r) => value[r.measure] >= r.at_least).map((r) => ({ ...r, value: value[r.measure] }));
  const action = (['BLOCK', 'REVIEW', 'FLAG'] as const).find((a) => hits.some((h) => h.action === a)) ?? 'OK';
  return { action: action as Action, hits };
}
