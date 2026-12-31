// The worker: every 30 s it runs due timers and sends queued messages. All state is in the database,
// claimed with FOR UPDATE SKIP LOCKED, and every job checks the current status, so running twice is safe.
import { audit } from './audit';
import { runBackup } from './backup';
import { config } from './config';
import { all, one, pool, tx, type Db } from './db';
import { log } from './log';
import { currentPeriod, ensureAllWallets, isReleased, refund } from './money';
import { notify, notifyAdmins, sendOutbox } from './notify';
import { backText, live, lockOrder, reviewDecision, rupees, setStatus } from './orders';
import { schedule, type JobType } from './queue';
import { applyProposal, autoApprove, emailReminder } from './requests';
import { getSettings, type Settings } from './settings';
import { addDays, istAt, istDate } from './time';
import { activateContract } from './vendor';

export async function balanceMismatches() {
  return all(pool, `SELECT w.id, u.name, w.period, w.category FROM wallets w JOIN users u ON u.id = w.user_id
    WHERE w.balance_paise <> (SELECT coalesce(sum(amount_paise), 0) FROM ledger l WHERE l.wallet_id = w.id)
       OR w.reserved_paise <> (SELECT coalesce(sum(amount_paise), 0) FROM holds h WHERE h.wallet_id = w.id AND released_at IS NULL)`);
}

const handlers: Record<JobType, (db: Db, ref: string) => Promise<Date | void>> = {
  request_email: emailReminder,
  request_auto: autoApprove,
  proposal_timeout: async (db, id) => {
    const o = await lockOrder(db, id);
    if (o.status === 'CHANGE_PROPOSED' || o.status === 'REJECT_PROPOSED') await applyProposal(db, o, null);
  },
  review_timeout: async (db, id) => {
    if ((await lockOrder(db, id)).status === 'UNDER_REVIEW') await reviewDecision(db, id, null, false, 'No answer from HR in time.');
  },
  cabin_timeout: async (db, id) => {
    const o = await lockOrder(db, id);
    if (o.status !== 'PLACED') return;
    const back = await refund(db, o, null, null, 'Not accepted in time');
    await setStatus(db, id, 'CANCELLED', 'The canteen did not accept it in time');
    await notify(db, [o.user_id], { subject: 'Order cancelled', message: `The canteen did not accept your order. ${backText(back, o)}`, orderId: id, link: '/orders' });
    live(db, o.user_id, o.contract_id);
  },
  balance_check: async (db) => {
    const bad = await balanceMismatches();
    if (bad.length) await notifyAdmins(db, { subject: 'Balance mismatch', message: `${bad.length} wallet(s) do not match the ledger. Stop and check: ${bad.slice(0, 5).map((b) => `${b.name} ${b.period}`).join(', ')}`, channels: ['APP', 'EMAIL'] });
  },
  backup: async () => { await runBackup(); },
  contract_reminder: async (db, ref) => {
    const c = await one(db, `SELECT c.ends_at, v.name, c.status FROM contracts c JOIN vendors v ON v.id = c.vendor_id WHERE c.id = $1`, [ref.split(':')[0]]);
    if (!c || c.status === 'CLOSED' || istDate(c.ends_at) !== ref.split(':')[2]) return; // extended or gone
    await notifyAdmins(db, { subject: 'Vendor contract ending', message: `The contract with ${c.name} ends on ${istDate(c.ends_at)}. Extend it or schedule the next vendor.`, link: '/admin/vendors' });
  },
};

async function runOne(): Promise<boolean> {
  let job: { id: string; job_type: JobType; ref_key: string } | undefined;
  try {
    return await tx(async (db) => {
      job = await one(db, `SELECT id, job_type, ref_key FROM jobs WHERE done_at IS NULL AND due_at <= now() AND attempts < 20
        ORDER BY due_at LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!job) return false;
      const again = await handlers[job.job_type](db, job.ref_key);
      if (again) await db.query('UPDATE jobs SET due_at = $2 WHERE id = $1', [job.id, again]);
      else await db.query('UPDATE jobs SET done_at = now(), last_error = NULL WHERE id = $1', [job.id]);
      return true;
    });
  } catch (e) {
    if (!job) throw e;
    log.error({ err: (e as Error).message, job: job.job_type, ref: job.ref_key }, 'job failed');
    const r = await one(pool, `UPDATE jobs SET attempts = attempts + 1, last_error = $2, due_at = now() + make_interval(mins => least(attempts + 1, 60))
      WHERE id = $1 RETURNING attempts`, [job.id, (e as Error).message.slice(0, 500)]);
    if (r.attempts === 5) await notifyAdmins(pool, { subject: 'A scheduled job keeps failing', message: `${job.job_type}: ${(e as Error).message.slice(0, 200)}`, link: '/admin/health' });
    return true;
  }
}
export async function runDueJobs(max = 500) { for (let i = 0; i < max && (await runOne()); i++); }

export async function monthlyRelease() {
  const period = await currentPeriod();
  if (!(await isReleased(pool, period))) return; // manual mode: HR presses Release
  await ensureAllWallets();
  if ((await getSettings()).release_mode !== 'AUTO') return;
  const first = await one(pool, `INSERT INTO releases (period, mode) VALUES ($1, 'AUTO') ON CONFLICT (period) DO NOTHING RETURNING period`, [period]);
  if (!first) return;
  const t = await one(pool, `SELECT count(DISTINCT user_id)::int AS people, coalesce(sum(allocated_paise), 0)::int AS paise FROM wallets WHERE period = $1`, [period]);
  await notifyAdmins(pool, { subject: 'Monthly tokens released', message: `${period}: ${t.people} people, ${rupees(t.paise)}.`, link: '/admin/coupons', channels: ['APP'] });
}

/** Section 12.4: at 11 pm, accepted cabin orders not yet marked are marked delivered. */
export async function dayClose(s: Settings, now = new Date()) {
  const today = istDate(now);
  const cutoff = istAt(today, s.day_close_time) <= now ? istAt(today, s.day_close_time) : istAt(addDays(today, -1), s.day_close_time);
  const rows = await all(pool, `SELECT id FROM orders WHERE channel IN ('CABIN','PICKUP') AND status IN ('ACCEPTED','READY','OUT_FOR_DELIVERY') AND created_at < $1`, [cutoff]);
  for (const r of rows) await tx(async (db) => {
    const o = await lockOrder(db, r.id);
    if (!['ACCEPTED', 'READY', 'OUT_FOR_DELIVERY'].includes(o.status)) return;
    await db.query(`UPDATE orders SET status = 'DELIVERED', delivered_at = now(), updated_at = now() WHERE id = $1`, [o.id]);
    await notify(db, [o.user_id], { subject: 'Order marked delivered', message: `Not received? Report it within ${s.dispute_hours} hours.`, orderId: o.id, link: '/orders' });
    live(db, o.user_id, o.contract_id);
  });
}

let lastRelease = 0;
export async function recurring() {
  const s = await getSettings();
  if (Date.now() - lastRelease > 5 * 60_000) { lastRelease = Date.now(); await monthlyRelease(); }
  for (const c of await all(pool, `SELECT id FROM contracts WHERE status = 'SCHEDULED' AND starts_at <= now()`))
    await tx(async (db) => { await activateContract(db, c.id, null); await audit(db, null, 'SCHEDULED_SWITCH', 'contract', c.id); });
  for (const c of await all(pool, `SELECT id, ends_at FROM contracts WHERE status IN ('ACTIVE','CLOSING') AND ends_at > now() AND ends_at < now() + interval '30 days'`)) {
    const days = [1, 7, 30].find((d) => c.ends_at.getTime() - Date.now() <= d * 86_400_000);
    if (days) await schedule(pool, 'contract_reminder', `${c.id}:${days}:${istDate(c.ends_at)}`, new Date());
  }
  await dayClose(s);
  const today = istDate();
  await schedule(pool, 'balance_check', today, istAt(today, '02:00'));
  if (config.backupDir) await schedule(pool, 'backup', today, istAt(today, '01:00'));
}

let timer: NodeJS.Timeout | undefined;
let busy: Promise<void> | null = null;
export function tick() {
  busy ??= (async () => {
    try { await recurring(); await runDueJobs(); await sendOutbox(); }
    catch (e) { log.error({ err: (e as Error).message }, 'worker pass failed (will retry)'); }
    finally { busy = null; }
  })();
  return busy;
}
export function startWorker() { void tick(); timer = setInterval(() => void tick(), 30_000); }
export async function stopWorker() { clearInterval(timer); await busy; }
