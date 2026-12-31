import pg from 'pg';
import { config } from './config';
import { log } from './log';

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
pool.on('error', (e) => log.error({ err: e.message }, 'database connection lost')); // a database restart must not crash the app

export type Db = pg.PoolClient;
export type Q = Pick<pg.Pool, 'query'>;
const hooks = new WeakMap<Db, (() => unknown)[]>();
/** Run only once the surrounding transaction is really saved (live screens, push). */
export const afterCommit = (db: Db, fn: () => unknown) => { hooks.get(db)?.push(fn); };

export async function tx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const db = await pool.connect();
    const after: (() => unknown)[] = [];
    hooks.set(db, after);
    let broken: Error | undefined;
    try {
      await db.query('BEGIN');
      const out = await fn(db);
      await db.query('COMMIT');
      for (const f of after) void Promise.resolve().then(f).catch((e) => log.error(e, 'after-commit task failed'));
      return out;
    } catch (e) {
      await db.query('ROLLBACK').catch((r: Error) => { broken = r; });
      if ((e as { code?: string }).code === '40P01' && attempt < 3) continue; // deadlock: nothing was saved, try again
      throw e;
    } finally {
      hooks.delete(db);
      db.release(broken);
    }
  }
}
export const one = async <T = any>(q: Q, sql: string, p: unknown[] = []): Promise<T | undefined> => (await q.query(sql, p)).rows[0] as T | undefined;
export const all = async <T = any>(q: Q, sql: string, p: unknown[] = []): Promise<T[]> => (await q.query(sql, p)).rows as T[];
