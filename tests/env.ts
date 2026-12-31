// Tests always use the throwaway database cafe_test, never your real one.
process.loadEnvFile('.env');
const test = (url: string) => { const u = new URL(url); u.pathname = '/cafe_test'; return u.toString(); };
if (!process.env.DATABASE_URL?.endsWith('/cafe_test')) process.env.DATABASE_URL = test(process.env.DATABASE_URL!);
if (!process.env.MIGRATE_URL?.endsWith('/cafe_test')) process.env.MIGRATE_URL = test(process.env.MIGRATE_URL!);
Object.assign(process.env, { NODE_ENV: 'test', ENABLE_TEST_LOGIN: 'true', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', ENTRA_TENANT_ID: '', MAIL_FROM: '', TLS_CERT: '', TRUST_PROXY: '' });
