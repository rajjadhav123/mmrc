import type { Q } from './db';
/** Golden rule 14: every admin and caterer change is logged. */
export const audit = (db: Q, actor: string | null, action: string, entity: string, id: string | number, before?: unknown, after?: unknown) =>
  db.query('INSERT INTO audit_log (actor_id, action, entity, entity_id, before_json, after_json) VALUES ($1, $2, $3, $4, $5, $6)',
    [actor, action, entity, String(id), before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after)]);
