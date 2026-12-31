// Section 27: nightly pg_dump, keep 30 daily and 12 monthly; `--verify` restores the newest copy and checks it.
import { spawn } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from './config';

const tool = (name: string) => (config.pgBin ? path.join(config.pgBin, name) : name);
function run(name: string, args: string[], url: URL) {
  return new Promise<void>((resolve, reject) => {
    const env = { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }; // not on the command line
    const p = spawn(tool(name), args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', (e) => reject(new Error(`${name} not found (${e.message}). Set PG_BIN in .env`)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${name} failed: ${err.slice(0, 500)}`))));
  });
}
function owner() {
  if (!config.ownerUrl) throw new Error('MIGRATE_URL is missing in .env');
  return new URL(config.ownerUrl);
}
const connArgs = (u: URL, db = u.pathname.slice(1)) => ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', db];

export async function runBackup() {
  if (!config.backupDir) throw new Error('BACKUP_DIR is not set in .env');
  const u = owner();
  await mkdir(config.backupDir, { recursive: true });
  const file = path.join(config.backupDir, `cafe-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);
  await run('pg_dump', ['-Fc', '-f', file, ...connArgs(u)], u);
  await prune(config.backupDir);
  return file;
}
const dumps = async (dir: string) => (await readdir(dir)).filter((f) => /^cafe-.*\.dump$/.test(f)).sort();
async function prune(dir: string) {
  const all = (await dumps(dir)).reverse(); // newest first
  const keep = new Set(all.slice(0, 30));
  const months = new Set<string>();
  for (const f of all) { const m = f.slice(5, 12); if (months.size < 12 && !months.has(m)) { months.add(m); keep.add(f); } }
  for (const f of all) if (!keep.has(f)) await rm(path.join(dir, f));
}

/** Restores into a scratch database and checks that every balance still equals its ledger (tests T24, T25). */
export async function verifyRestore(file?: string) {
  const u = owner();
  const dir = config.backupDir!;
  const source = file ?? path.join(dir, (await dumps(dir)).at(-1) ?? '');
  const scratch = 'cafe_restore_check';
  const adminUrl = new URL(u); adminUrl.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${scratch}`);
    await run('pg_restore', ['--exit-on-error', ...connArgs(u, scratch), source], u);
    const copy = new URL(u); copy.pathname = `/${scratch}`;
    const db = new pg.Client({ connectionString: copy.toString() });
    await db.connect();
    const r = (await db.query(`SELECT (SELECT count(*) FROM orders)::int AS orders, (SELECT count(*) FROM ledger)::int AS ledger,
      (SELECT count(*) FROM wallets w WHERE w.balance_paise <> (SELECT coalesce(sum(amount_paise), 0) FROM ledger l WHERE l.wallet_id = w.id))::int AS wrong`)).rows[0];
    await db.end();
    if (r.wrong) throw new Error(`${r.wrong} wallet balances do not match the ledger in the restored copy`);
    return { file: source, ...r };
  } finally {
    await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch(() => {});
    await admin.end();
  }
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/src/backup.ts')) {
  const done = process.argv.includes('--verify')
    ? verifyRestore().then((r) => console.log(`Restore OK: ${r.file} (${r.orders} orders, ${r.ledger} ledger lines)`))
    : runBackup().then((f) => console.log(`Backup saved: ${f}`));
  done.catch((e) => { console.error((e as Error).message); process.exit(1); });
}
