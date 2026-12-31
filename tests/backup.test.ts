// T25: a backup can be restored, and the restored balances match the ledger.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runBackup, verifyRestore } from '../src/backup';
import { config } from '../src/config';
import { pool } from '../src/db';

const dumpMajor = () => { try { return Number(execFileSync(config.pgBin ? path.join(config.pgBin, 'pg_dump') : 'pg_dump', ['--version']).toString().match(/(\d+)\.\d+/)![1]); } catch { return 0; } };
const serverMajor = async () => Math.floor(Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num) / 10000);

describe('backups', () => {
  it('T25 back up, restore into a scratch database and compare', async (t) => {
    if (dumpMajor() < (await serverMajor())) return t.skip(); // needs pg_dump of the server's version (set PG_BIN)
    Object.assign(config, { backupDir: await mkdtemp(path.join(os.tmpdir(), 'cafe-backup-')) });
    for (let d = 1; d <= 35; d++) await writeFile(path.join(config.backupDir!, `cafe-2001-01-${String(d).padStart(2, '0')}T00-00-00-000Z.dump`), 'old');
    const file = await runBackup();
    const r = await verifyRestore(file);
    expect(r).toMatchObject({ wrong: 0 });
    expect(r.ledger).toBeGreaterThanOrEqual(0);
    const kept = await readdir(config.backupDir!);
    expect(kept.length).toBeLessThanOrEqual(30 + 12);
    expect(kept).toContain(path.basename(file));
  });
});
