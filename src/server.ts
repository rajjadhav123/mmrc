import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { app } from './app';
import { config } from './config';
import { pool } from './db';
import { closeAll } from './events';
import { startWorker, stopWorker } from './jobs';
import { log } from './log';
import { latestMigration } from './migrate';

try {
  const ok = await pool.query('SELECT 1 FROM schema_migrations WHERE name = $1', [latestMigration()]);
  if (!ok.rowCount) throw new Error('the database is older than the code. Run: npm run migrate');
} catch (e) {
  console.error(`Cannot start: ${(e as Error).message}\nIs PostgreSQL running? Did you run npm run setup?`);
  process.exit(1);
}

const server = config.tls ? https.createServer({ cert: readFileSync(config.tls.cert), key: readFileSync(config.tls.key) }, app) : http.createServer(app);
server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} is already in use. Close the other program or set PORT in .env.` : e.message);
  process.exit(1);
});
server.listen(config.port, () => {
  log.info(`MMRC Café: ${config.baseUrl}  (${config.env})`);
  startWorker();
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  closeAll();
  server.close();
  await stopWorker();
  await pool.end();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
