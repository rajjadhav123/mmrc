import { connect, createDatabaseIfMissing, migrate } from '../src/migrate';

export default async function setup() {
  process.loadEnvFile('.env');
  const owner = new URL(process.env.MIGRATE_URL!);
  owner.pathname = '/postgres';
  const admin = await connect(owner.toString());
  await admin.query('DROP DATABASE IF EXISTS cafe_test WITH (FORCE)');
  await admin.end();
  owner.pathname = '/cafe_test';
  await createDatabaseIfMissing(owner.toString());
  await migrate(owner.toString());
}
