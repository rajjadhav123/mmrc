// Section 18: vendor contracts and QR codes. A switch-over happens in one transaction: no gap, no overlap.
import { randomBytes, randomInt } from 'node:crypto';
import QRCode from 'qrcode';
import { audit } from './audit';
import { config } from './config';
import { all, one, type Db, type Q } from './db';
import { notFound, refuse } from './errors';
import { refund, releaseHolds } from './money';
import { notify } from './notify';
import { backText, live, lockOrder, setStatus } from './orders';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I, easy to type
export const counterCode = () => Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
export const qrUrl = (token: string) => `${config.baseUrl}/pay?q=${token}`;
export const qrSvg = (text: string) => QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });

/** Issues a new QR for a contract; any earlier one stops working at once. */
export async function newQr(db: Db, contractId: string) {
  await db.query('UPDATE qr_codes SET revoked_at = now() WHERE contract_id = $1 AND revoked_at IS NULL', [contractId]);
  const token = randomBytes(24).toString('hex');
  const code = counterCode();
  await db.query('INSERT INTO qr_codes (contract_id, token, counter_code) VALUES ($1, $2, $3)', [contractId, token, code]);
  return { token, code };
}

export async function createContract(db: Db, vendorId: string, startsAt: Date, endsAt: Date) {
  if (!(await one(db, 'SELECT 1 FROM vendors WHERE id = $1', [vendorId]))) throw notFound();
  if (endsAt <= startsAt || endsAt <= new Date()) throw refuse('BAD_DATES');
  const canteen = await one(db, 'SELECT id FROM canteens ORDER BY id LIMIT 1');
  const c = (await one(db, `INSERT INTO contracts (vendor_id, canteen_id, starts_at, ends_at, status) VALUES ($1, $2, $3, $4, 'SCHEDULED') RETURNING id`,
    [vendorId, canteen.id, startsAt, endsAt])).id as string;
  await newQr(db, c);
  return c;
}

const liveContracts = (db: Db, canteenId: string, except: string) => all<{ id: string; status: string; ends_at: Date }>(db,
  `SELECT id, status, ends_at FROM contracts WHERE canteen_id = $1 AND id <> $2 AND status IN ('ACTIVE','CLOSING','SUSPENDED') FOR UPDATE`, [canteenId, except]);

/** Puts a scheduled contract on the counter now and closes whatever was there (step 4 of section 18). */
export async function activateContract(db: Db, contractId: string, actorId: string | null) {
  const c = await one(db, 'SELECT canteen_id FROM contracts WHERE id = $1', [contractId]);
  if (!c) throw notFound();
  await db.query('SELECT 1 FROM canteens WHERE id = $1 FOR UPDATE', [c.canteen_id]); // one switch at a time
  const y = await one(db, 'SELECT status FROM contracts WHERE id = $1 FOR UPDATE', [contractId]);
  if (!['SCHEDULED', 'DRAFT'].includes(y.status)) return;
  for (const x of await liveContracts(db, c.canteen_id, contractId)) await closeContract(db, x.id, actorId, false);
  await db.query(`UPDATE contracts SET status = 'ACTIVE', starts_at = least(starts_at, now()) WHERE id = $1`, [contractId]);
  if (!(await one(db, 'SELECT 1 FROM qr_codes WHERE contract_id = $1 AND revoked_at IS NULL', [contractId]))) await newQr(db, contractId);
  await audit(db, actorId, 'CONTRACT_LIVE', 'contract', contractId);
}

/** Closes a contract: QR revoked, open orders refunded, anything the old vendor can no longer answer goes to HR. */
export async function closeContract(db: Db, contractId: string, actorId: string | null, emergency: boolean) {
  const c = await one(db, 'SELECT status FROM contracts WHERE id = $1 FOR UPDATE', [contractId]);
  if (!c) throw notFound();
  if (c.status === 'CLOSED') throw refuse('CONTRACT_CLOSED');
  await db.query('UPDATE qr_codes SET revoked_at = now() WHERE contract_id = $1 AND revoked_at IS NULL', [contractId]);
  await db.query(`UPDATE contracts SET status = 'CLOSED', closed_at = now() WHERE id = $1`, [contractId]);
  const open = await all<{ id: string; status: string }>(db, `SELECT id, status FROM orders WHERE contract_id = $1 AND status IN
    ('PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','UNDER_REVIEW','CHANGE_PROPOSED','REJECT_PROPOSED'${emergency ? `,'PENDING'` : ''}) ORDER BY user_id, id`, [contractId]);
  for (const row of open) {
    const o = await lockOrder(db, row.id);
    if (o.status !== row.status) continue;
    if (['PLACED', 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY'].includes(o.status)) {
      const back = await refund(db, o, null, actorId, 'Vendor contract closed');
      await setStatus(db, o.id, 'CANCELLED', 'The canteen vendor changed');
      await notify(db, [o.user_id], { subject: 'Order cancelled', message: `The canteen vendor changed. ${backText(back, o)}`, orderId: o.id, link: '/orders' });
    } else if (o.status === 'UNDER_REVIEW') {
      await releaseHolds(db, o.id);
      await setStatus(db, o.id, 'CANCELLED', 'The canteen vendor changed');
    } else {
      await setStatus(db, o.id, 'DISPUTED');
      await db.query('INSERT INTO disputes (order_id, raised_by, reason) VALUES ($1, $2, $3)', [o.id, actorId ?? o.user_id, 'Vendor contract closed with this request open']);
    }
    live(db, o.user_id, o.contract_id);
  }
  await audit(db, actorId, emergency ? 'CONTRACT_EMERGENCY_END' : 'CONTRACT_CLOSED', 'contract', contractId);
}

/** Step 2: HR picks a switch time. The current vendor moves to Closing until then. */
export async function scheduleSwitch(db: Db, vendorId: string, startsAt: Date, endsAt: Date, actorId: string) {
  if (await one(db, `SELECT 1 FROM contracts WHERE status = 'SCHEDULED'`)) throw refuse('ALREADY_SCHEDULED');
  const id = await createContract(db, vendorId, startsAt, endsAt);
  const canteen = (await one(db, 'SELECT canteen_id FROM contracts WHERE id = $1', [id])).canteen_id;
  // the old contract stays valid until the switch job closes it, so there is no gap
  await db.query(`UPDATE contracts SET status = 'CLOSING', ends_at = greatest(ends_at, $3::timestamptz + interval '1 day')
    WHERE canteen_id = $1 AND id <> $2 AND status = 'ACTIVE'`, [canteen, id, startsAt]);
  await audit(db, actorId, 'SWITCH_SCHEDULED', 'contract', id, undefined, { startsAt, endsAt });
  if (startsAt <= new Date()) await activateContract(db, id, actorId);
  return id;
}

export const openItems = (q: Q, contractId: string) => all(q, `SELECT o.id, o.txn_id, o.status, o.channel, o.total_paise, u.name,
    (SELECT 1 FROM disputes d WHERE d.order_id = o.id AND d.status = 'OPEN') IS NOT NULL AS dispute
  FROM orders o JOIN users u ON u.id = o.user_id WHERE o.contract_id = $1
    AND (o.status IN ('PLACED','ACCEPTED','READY','OUT_FOR_DELIVERY','UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED')
      OR EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = o.id AND d.status = 'OPEN')) ORDER BY o.id`, [contractId]);
