// Section 20. Messages are saved in the same transaction as the event (outbox); email and push are sent
// later with retries, so a failed email never undoes a payment.
import webpush from 'web-push';
import { config } from './config';
import { afterCommit, all, one, pool, type Db, type Q } from './db';
import { publish } from './events';
import { log } from './log';

export type Channel = 'APP' | 'PUSH' | 'EMAIL';
type Note = { subject: string; message: string; link?: string; orderId?: string | null; channels?: Channel[] };

export async function notify(db: Db | Q, userIds: (string | null | undefined)[], n: Note) {
  const ids = [...new Set(userIds.filter(Boolean))] as string[];
  for (const id of ids) {
    const u = await one(db, 'SELECT email FROM users WHERE id = $1', [id]);
    for (const channel of n.channels ?? ['APP', 'PUSH']) {
      if (channel === 'EMAIL' && !u?.email) continue;
      if (channel === 'PUSH' && !config.vapid) continue;
      await db.query(`INSERT INTO notifications (user_id, order_id, channel, subject, message, link, sent_at)
        VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $3 = 'APP' THEN now() END)`,
        [id, n.orderId ?? null, channel, n.subject, n.message, n.link ?? null]);
    }
  }
  const send = () => { publish(ids, 'NOTICE', { subject: n.subject }); if (!n.channels || n.channels.some((c) => c !== 'APP')) soon(); };
  if ('release' in db) afterCommit(db as Db, send); else send();
}
export const admins = async (q: Q) => (await all<{ id: string }>(q,
  `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id AND r.role = 'ADMIN' WHERE u.status = 'ACTIVE'`)).map((r) => r.id);
export async function notifyAdmins(db: Db | Q, n: Note) {
  const channels = n.channels ?? ['APP', 'EMAIL'];
  await notify(db, await admins(db), { ...n, channels });
  if (config.mail.itEmail && channels.includes('EMAIL'))
    await db.query(`INSERT INTO notifications (to_email, channel, subject, message) VALUES ($1, 'EMAIL', $2, $3)`, [config.mail.itEmail, n.subject, n.message]);
}

// ---- sending ----
let kick: NodeJS.Timeout | null = null; // send push and email promptly instead of at the next 30 s pass
const soon = () => { if (config.env === 'test' || kick) return; kick = setTimeout(() => { kick = null; void sendOutbox().catch((e) => log.warn(e.message)); }, 500); };
type Mail = (to: string, subject: string, text: string) => Promise<void>;
let token: { value: string; until: number } | null = null;
const graph: Mail = async (to, subject, text) => {
  const m = config.mail;
  if (!token || token.until < Date.now()) {
    const r = await fetch(`https://login.microsoftonline.com/${m.tenant}/oauth2/v2.0/token`, { method: 'POST',
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: m.clientId, client_secret: m.secret, scope: 'https://graph.microsoft.com/.default' }),
      signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Graph sign-in failed (${r.status})`);
    const j = await r.json() as { access_token: string; expires_in: number };
    token = { value: j.access_token, until: Date.now() + (j.expires_in - 120) * 1000 };
  }
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(m.from)}/sendMail`, { method: 'POST',
    headers: { authorization: `Bearer ${token.value}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ message: { subject, body: { contentType: 'Text', content: text }, toRecipients: [{ emailAddress: { address: to } }] }, saveToSentItems: false }) });
  if (r.status !== 202) throw new Error(`Graph sendMail failed (${r.status})`);
};
let mailer: Mail | null = config.mail.transport === 'graph' ? graph
  : config.mail.transport === 'console' ? async (to, subject) => log.info({ to, subject }, 'email (console only)') : null;
export const setMailer = (m: Mail | null) => { mailer = m; }; // for tests
export const mailConfigured = () => !!mailer;

if (config.vapid) webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);

async function push(userId: string, title: string, body: string, url: string) {
  const subs = await all<{ id: string; subscription: webpush.PushSubscription }>(pool, 'SELECT id, subscription FROM push_subscriptions WHERE user_id = $1', [userId]);
  for (const s of subs) {
    try { await webpush.sendNotification(s.subscription, JSON.stringify({ title, body, url }), { TTL: 3600 }); }
    catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await pool.query('DELETE FROM push_subscriptions WHERE id = $1', [s.id]); // browser unsubscribed
      else throw e;
    }
  }
}
/** Sends queued email and push, oldest first. Email waits (never marked sent) until a mailer is configured. */
export async function sendOutbox(limit = 50) {
  for (let i = 0; i < limit; i++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const row = await one(client, `SELECT n.*, u.email FROM notifications n LEFT JOIN users u ON u.id = n.user_id
        WHERE n.sent_at IS NULL AND n.channel <> 'APP' AND n.send_after <= now() AND n.created_at > now() - interval '30 days'
          AND (n.channel = 'EMAIL' OR (n.attempts < 10 AND n.created_at > now() - interval '7 days'))
          ${mailer ? '' : `AND n.channel <> 'EMAIL'`} ORDER BY n.id LIMIT 1 FOR UPDATE OF n SKIP LOCKED`);
      if (!row) { await client.query('COMMIT'); return; }
      try {
        const url = row.link ? config.baseUrl + row.link : config.baseUrl;
        if (row.channel === 'EMAIL') await mailer!(row.to_email ?? row.email, `MMRC Café: ${row.subject}`, `${row.message}\n\n${url}\n`);
        else await push(row.user_id, row.subject, row.message, row.link ?? '/');
        await client.query('UPDATE notifications SET sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1', [row.id]);
      } catch (e) {
        log.warn({ err: (e as Error).message, id: row.id }, 'message not sent, will retry');
        await client.query(`UPDATE notifications SET attempts = attempts + 1, last_error = $2,
          send_after = now() + make_interval(mins => least(power(2, least(attempts, 6))::int, 60)) WHERE id = $1`, [row.id, (e as Error).message.slice(0, 300)]);
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  }
}
