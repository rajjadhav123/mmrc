// Timers live in the database, so a restart loses nothing (golden rule 11).
import type { Q } from './db';
export type JobType = 'request_email' | 'request_auto' | 'proposal_timeout' | 'review_timeout' | 'cabin_timeout' | 'balance_check' | 'backup' | 'contract_reminder';
export const schedule = (db: Q, type: JobType, ref: string, dueAt: Date | string) =>
  db.query(`INSERT INTO jobs (job_type, ref_key, due_at) VALUES ($1, $2, $3) ON CONFLICT (job_type, ref_key) DO NOTHING`, [type, ref, dueAt]);
export const after = (minutes: number) => new Date(Date.now() + minutes * 60_000);
