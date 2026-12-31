// `npm run setup` (new install) or `npm run migrate` (upgrade: keeps data and the admin password).
import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import argon2 from 'argon2';
import webpush from 'web-push';
import { connect, createDatabaseIfMissing, migrate } from './migrate';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
const keepAdmin = process.argv.includes('--keep-admin');

if (!existsSync(envFile)) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pw = encodeURIComponent((await rl.question('Type your PostgreSQL password, then press Enter: ')).trim());
  rl.close();
  await (await connect(`postgres://postgres:${pw}@localhost:5432/postgres`)).end(); // stops here if wrong
  const app = randomBytes(12).toString('hex');
  writeFileSync(envFile, `NODE_ENV=development\nUV_THREADPOOL_SIZE=8\nMIGRATE_URL=postgres://postgres:${pw}@localhost:5432/cafe
DATABASE_URL=postgres://cafe_app:${app}@localhost:5432/cafe\nAPP_DB_PASSWORD=${app}\nHASH_SECRET=${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
}

/** pg_dump is not on the PATH on Windows: find the newest PostgreSQL install. */
function findPgBin() {
  const base = 'C:\\Program Files\\PostgreSQL';
  if (process.platform !== 'win32' || !existsSync(base)) return '';
  const version = readdirSync(base).filter((v) => existsSync(path.join(base, v, 'bin', 'pg_dump.exe'))).sort((a, b) => Number(b) - Number(a))[0];
  return version ? path.join(base, version, 'bin') : '';
}
let env = readFileSync(envFile, 'utf8');
if (/^ENABLE_TEST_LOGIN=true\s*$/m.test(env)) {
  env = env.replace(/^ENABLE_TEST_LOGIN=true\s*$/m, '# test login removed: it must never run in production');
  console.log('Removed ENABLE_TEST_LOGIN from .env (tests set it themselves).');
}
const add = (key: string, value: string, note = '') => {
  if (new RegExp(`^#?\\s*${key}=`, 'm').test(env)) return;
  env = `${env.replace(/\n*$/, '\n')}${note ? `# ${note}\n` : ''}${key}=${value}\n`;
};
const keys = webpush.generateVAPIDKeys();
add('APP_BASE_URL', 'http://localhost:3000', 'The address phones use to open the app (printed in QR codes). Use https:// in real use.');
add('VAPID_PUBLIC_KEY', keys.publicKey, 'Push notifications');
add('VAPID_PRIVATE_KEY', keys.privateKey);
add('BACKUP_DIR', 'backups', 'Nightly pg_dump; point this at another machine or network share');
add('LOG_DIR', 'logs', 'Daily log files, kept 185 days (CERT-In asks for 180)');
if (findPgBin()) add('PG_BIN', findPgBin());
writeFileSync(envFile, env);
process.loadEnvFile(envFile);

const url = process.env.MIGRATE_URL!;
await createDatabaseIfMissing(url);
const applied = await migrate(url);
console.log(applied.length ? `Database updated: ${applied.join(', ')}` : 'Database already up to date.');

const db = await connect(url);
await db.query(`ALTER ROLE cafe_app PASSWORD '${process.env.APP_DB_PASSWORD!.replace(/'/g, "''")}'`);
if (!keepAdmin) {
  // running setup again gives admin a new temporary password (use this if it is lost)
  const temp = randomBytes(9).toString('base64url');
  const hash = await argon2.hash(temp, { secret: Buffer.from(process.env.HASH_SECRET!), memoryCost: 19_456, timeCost: 2, parallelism: 1 });
  const { rows } = await db.query(`INSERT INTO users (account_type, username, name, password_hash, must_change) VALUES ('LOCAL', 'admin', 'HR Admin', $1, true)
    ON CONFLICT (username) DO UPDATE SET password_hash = $1, must_change = true, pw_fails = 0, pw_locked_until = NULL, status = 'ACTIVE' RETURNING id`, [hash]);
  await db.query(`INSERT INTO user_roles VALUES ($1, 'ADMIN'), ($1, 'EMPLOYEE') ON CONFLICT DO NOTHING`, [rows[0].id]);
  console.log(`\nDONE\nUser ID: admin\nTemporary password: ${temp}\n`);
}
// the first Super Admin's office email lets them use Microsoft sign-in (section 7)
if (process.env.ADMIN_EMAIL) await db.query(`UPDATE users SET email = $1 WHERE username = 'admin' AND email IS NULL`, [process.env.ADMIN_EMAIL.trim()]);
await db.end();
console.log('Start the app with: npm start');
