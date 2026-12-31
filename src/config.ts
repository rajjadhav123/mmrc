import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // works from any folder
const env = process.env;
const nodeEnv = env.NODE_ENV || 'production';
const isDev = nodeEnv === 'development' || nodeEnv === 'test';
const port = Number(env.PORT || 3000);
if (!env.HASH_SECRET) throw new Error('HASH_SECRET is missing. Run: npm run setup');
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is missing. Run: npm run setup');
if (!isDev && env.ENABLE_TEST_LOGIN === 'true') throw new Error('ENABLE_TEST_LOGIN is not allowed in production. Remove it from .env.');

export const config = {
  env: nodeEnv, isDev, port,
  baseUrl: (env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  databaseUrl: env.DATABASE_URL,
  ownerUrl: env.MIGRATE_URL,
  hashSecret: Buffer.from(env.HASH_SECRET),
  testLogin: isDev && env.ENABLE_TEST_LOGIN === 'true',
  employeePasswordLogin: env.EMPLOYEE_PASSWORD_LOGIN !== 'false',
  entra: env.ENTRA_TENANT_ID && env.ENTRA_CLIENT_ID && env.ENTRA_CLIENT_SECRET
    ? { tenant: env.ENTRA_TENANT_ID, clientId: env.ENTRA_CLIENT_ID, secret: env.ENTRA_CLIENT_SECRET } : null,
  mail: { // Microsoft Graph from one mailbox; 'console' is for development only
    transport: env.MAIL_FROM && (env.MAIL_CLIENT_SECRET || env.ENTRA_CLIENT_SECRET) ? 'graph' as const
      : isDev && env.MAIL_TRANSPORT === 'console' ? 'console' as const : 'none' as const,
    from: env.MAIL_FROM ?? '', tenant: env.MAIL_TENANT_ID || env.ENTRA_TENANT_ID || '',
    clientId: env.MAIL_CLIENT_ID || env.ENTRA_CLIENT_ID || '', secret: env.MAIL_CLIENT_SECRET || env.ENTRA_CLIENT_SECRET || '',
    itEmail: env.IT_EMAIL ?? '',
  },
  vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || 'mailto:admin@example.com' } : null,
  dataDir: path.resolve(root, env.DATA_DIR || 'data'),
  backupDir: env.BACKUP_DIR ? path.resolve(root, env.BACKUP_DIR) : null,
  pgBin: env.PG_BIN || '',
  logDir: env.LOG_DIR ? path.resolve(root, env.LOG_DIR) : null,
  tls: env.TLS_CERT && env.TLS_KEY ? { cert: env.TLS_CERT, key: env.TLS_KEY } : null,
  trustProxy: env.TRUST_PROXY ? Number(env.TRUST_PROXY) : 0,
};
