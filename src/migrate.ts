// Creates the database if needed and runs new migration files once each, in order.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
export async function connect(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}
export async function createDatabaseIfMissing(ownerUrl: string) {
  const u = new URL(ownerUrl);
  const name = decodeURIComponent(u.pathname.slice(1));
  u.pathname = '/postgres';
  const server = await connect(u.toString());
  if (!(await server.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount) await server.query(`CREATE DATABASE "${name.replace(/"/g, '')}"`);
  await server.end();
}
export async function migrate(ownerUrl: string) {
  const db = await connect(ownerUrl);
  const applied: string[] = [];
  try {
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)');
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if ((await db.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).rowCount) continue;
      await db.query('BEGIN');
      try {
        await db.query(readFileSync(path.join(dir, name), 'utf8'));
        await db.query('INSERT INTO schema_migrations VALUES ($1)', [name]);
        await db.query('COMMIT');
      } catch (e) {
        await db.query('ROLLBACK');
        throw new Error(`Migration ${name} failed: ${(e as Error).message}`);
      }
      applied.push(name);
    }
    const dbName = (await db.query('SELECT current_database() AS d')).rows[0].d;
    await db.query(`ALTER DATABASE "${dbName}" SET timezone TO 'UTC'`); // times are stored in UTC (golden rule 12)
  } finally {
    await db.end();
  }
  return applied;
}
export const latestMigration = () => readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().at(-1)!;
