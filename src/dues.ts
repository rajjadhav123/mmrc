// v9: the employee's own share is paid straight to the caterer (UPI QR or cash). The app only records it:
// it never moves this money, and it never touches the wallets or MMRC's settlement. Each order can be paid alone.
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import decodeQR from 'qr/decode.js';
import sharp from 'sharp';
import { z } from 'zod';
import { audit } from './audit';
import { me, requireAuth, requireRole } from './auth';
import { all, one, pool, tx, type Db, type Q } from './db';
import { OWED, PAYS, TO_RETURN } from './due-sql';
import { HttpError, notFound, refuse } from './errors';
import { exportReport, type Report } from './export';
import { photoDir } from './menu';
import { lockMoney } from './money';
import { notify, notifyAdmins } from './notify';
import { live, rupees, vendorOf } from './orders';

export const dueRoutes = Router();
const emp = [requireAuth, requireRole('EMPLOYEE')] as const;
const cat = [requireAuth, requireRole('CATERER')] as const;
const hr = [requireAuth, requireRole('ADMIN')] as const;
const id = z.string().regex(/^\d{1,18}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

export type DueRow = { id: string; txn_id: string; when: string; status: string; user_id: string; name: string; emp_code: string | null;
  department: string | null; designation: string | null; cabin: string | null; vendor_id: string; vendor: string; contract_id: string; items: string;
  total_paise: number; pays: number; owed: number; to_return: number; claim: number | null; ref: string | null; claimed: boolean };
const ROWS = (where: string) => `SELECT o.id, o.txn_id, to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI') AS "when", o.status,
    o.user_id, u.name, u.emp_code, u.department, u.designation, u.cabin, c.vendor_id, v.name AS vendor, o.contract_id, o.total_paise,
    ${PAYS} AS pays, ${OWED} AS owed, ${TO_RETURN} AS to_return, o.due_claim_paise AS claim, o.due_claim_ref AS ref, o.due_claim_at IS NOT NULL AS claimed,
    (SELECT string_agg(coalesce(proposed_qty, qty) || ' × ' || item_name, ', ' ORDER BY id) FROM order_items WHERE order_id = o.id) AS items
  FROM orders o JOIN contracts c ON c.id = o.contract_id JOIN vendors v ON v.id = c.vendor_id JOIN users u ON u.id = o.user_id
  WHERE (o.due_paise > 0 OR o.due_paid_paise > 0) AND ${where}`;
// a claim stays listed even if the order was then cancelled: that money may have been sent and must go back
const UNSETTLED = `(${OWED} > 0 OR ${TO_RETURN} > 0 OR o.due_claim_at IS NOT NULL)`;
const staffOf = async (q: Q, vendorId: string) => (await all<{ user_id: string }>(q, 'SELECT user_id FROM vendor_users WHERE vendor_id = $1', [vendorId])).map((r) => r.user_id);

/** The unpaid list for one vendor (or all, for HR), as the Excel / PDF the caterer collects from. */
export async function duesReport(period: string | null, vendorId: string | null): Promise<Report> {
  const rows = await all<DueRow>(pool, `${ROWS(`($1::text IS NULL OR o.period = $1) AND ($2::bigint IS NULL OR c.vendor_id = $2) AND ${UNSETTLED}`)}
    ORDER BY u.name, u.id, o.created_at`, [period, vendorId]);
  const people = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    const key = `${r.user_id}:${r.vendor_id}`;
    const p = people.get(key) ?? { name: r.name, code: r.emp_code, department: r.department, designation: r.designation, cabin: r.cabin, vendor: r.vendor, orders: 0, owed: 0, says: 0, back: 0 };
    p.orders = (p.orders as number) + 1;
    p.owed = (p.owed as number) + r.owed;
    if (r.claimed) p.says = (p.says as number) + r.claim!;
    p.back = (p.back as number) + r.to_return;
    people.set(key, p);
  }
  const col = (key: string, label: string, extra: object = {}) => ({ key, label, ...extra });
  return { title: `Money to collect ${period ?? '- all unpaid'}`, tables: [
    { name: 'By employee', rows: [...people.values()], columns: [col('name', 'Employee', { wide: true }), col('code', 'Code'), col('department', 'Department'),
      col('designation', 'Designation'), col('cabin', 'Cabin'), ...(vendorId ? [] : [col('vendor', 'Vendor')]), col('orders', 'Orders'),
      col('owed', 'To collect', { money: true }), col('says', 'Says paid', { money: true }), col('back', 'To return', { money: true })] },
    { name: 'By order', rows, columns: [col('when', 'Date'), col('txn_id', 'Transaction'), col('name', 'Employee'), col('emp_code', 'Code'),
      col('items', 'Items', { wide: true }), col('total_paise', 'Order', { money: true }), col('owed', 'To collect', { money: true }), col('ref', 'UPI ref')] },
  ] };
}

// ---- employee ----
dueRoutes.get('/api/dues', ...emp, async (_req, res) => {
  const rows = await all<DueRow>(pool, `${ROWS(`o.user_id = $1 AND ${UNSETTLED}`)} ORDER BY o.created_at`, [me(res).id]);
  const vendorIds = [...new Set(rows.map((r) => r.vendor_id))]; // old dues stay with the vendor who served them
  const qrs = await all(pool, `SELECT vendor_id, upi_id AS "upiId", payee_name AS payee, image FROM payment_qrs WHERE status = 'APPROVED' AND vendor_id = ANY($1::bigint[])`, [vendorIds]);
  res.json({ total: rows.reduce((a, r) => a + r.owed, 0), vendors: vendorIds.map((v) => ({
    vendorId: v, vendor: rows.find((r) => r.vendor_id === v)!.vendor, qr: qrs.find((q) => q.vendor_id === v) ?? null, orders: rows.filter((r) => r.vendor_id === v) })) });
});

/** "I have paid": only a claim until the caterer finds the money. */
dueRoutes.post('/api/dues/claim', ...emp, async (req, res) => {
  const b = z.object({ orderIds: z.array(id).min(1).max(200), ref: z.string().trim().regex(/^$|^\d{12}$/, 'The UPI reference has 12 digits').default('') }).parse(req.body);
  const u = me(res);
  await tx(async (db) => {
    await lockMoney(db, u.id);
    const rows = await all<DueRow>(db, `${ROWS('o.user_id = $1 AND o.id = ANY($2::bigint[])')} FOR UPDATE OF o`, [u.id, b.orderIds]);
    if (rows.length !== new Set(b.orderIds).size) throw notFound();
    if (rows.some((r) => r.claimed)) throw refuse('ALREADY_CLAIMED');
    if (rows.some((r) => r.owed <= 0)) throw refuse('NOTHING_DUE');
    if (new Set(rows.map((r) => r.vendor_id)).size > 1) throw refuse('ONE_CANTEEN');
    if (b.ref && (await one(db, 'SELECT 1 FROM orders WHERE due_claim_ref = $1 LIMIT 1', [b.ref]))) throw refuse('REF_USED');
    for (const r of rows) await db.query('UPDATE orders SET due_claim_paise = $2, due_claim_ref = $3, due_claim_at = now(), updated_at = now() WHERE id = $1', [r.id, r.owed, b.ref || null]);
    const total = rows.reduce((a, r) => a + r.owed, 0);
    await notify(db, await staffOf(db, rows[0].vendor_id), { subject: 'Payment to check', link: '/dues', channels: ['APP', 'PUSH'],
      message: `${u.name} says they paid ${rupees(total)}${b.ref ? ` (UPI ref ${b.ref})` : ''}. Check your UPI app, then confirm.` });
    live(db, u.id, rows[0].contract_id);
  });
  res.status(201).json({ ok: true });
});

// ---- caterer ----
dueRoutes.get('/api/vendor/dues', ...cat, async (req, res) => {
  const q = z.object({ month: month.optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const vendorId = await vendorOf(pool, me(res).id);
  if (q.format !== 'json') return void (await exportReport(res, q.format, await duesReport(q.month ?? null, vendorId)));
  res.json(await all(pool, `${ROWS(`c.vendor_id = $1 AND ($2::text IS NULL OR o.period = $2) AND ${UNSETTLED}`)} ORDER BY u.name, u.id, o.created_at`, [vendorId, q.month ?? null]));
});

const DONE = {
  received: (p: string) => ({ subject: 'Payment received', message: `The canteen received ${p}.` }),
  'not-received': (p: string) => ({ subject: 'Payment not found', message: `The canteen did not find your payment of ${p}. It is still outstanding.` }),
  returned: (p: string) => ({ subject: 'Money returned', message: `The canteen recorded that it returned ${p} to you.` }),
};
/** A closed vendor may still do this: it is money owed to them. */
dueRoutes.post('/api/vendor/dues/:action', ...cat, async (req, res) => {
  const action = z.enum(['received', 'not-received', 'returned']).parse(req.params.action);
  const b = z.object({ orderIds: z.array(id).min(1).max(500), method: z.enum(['UPI', 'CASH']).optional() }).parse(req.body);
  const actor = me(res).id;
  const vendorId = await vendorOf(pool, actor);
  await tx(async (db) => {
    const owners = await all<{ user_id: string }>(db, `SELECT DISTINCT o.user_id FROM orders o JOIN contracts c ON c.id = o.contract_id
      WHERE o.id = ANY($1::bigint[]) AND c.vendor_id = $2 ORDER BY o.user_id`, [b.orderIds, vendorId]);
    for (const o of owners) await lockMoney(db, o.user_id);
    const rows = await all<DueRow>(db, `${ROWS('c.vendor_id = $1 AND o.id = ANY($2::bigint[])')} ORDER BY o.user_id, o.id FOR UPDATE OF o`, [vendorId, b.orderIds]);
    if (rows.length !== new Set(b.orderIds).size) throw notFound();
    const told = new Map<string, { paise: number; contract: string }>();
    for (const r of rows) {
      let paise = 0;
      if (action === 'received') {
        paise = r.claimed ? r.claim! : r.owed;
        if (paise > 0) await db.query(`UPDATE orders SET due_paid_paise = due_paid_paise + $2, due_method = $3, due_paid_at = now(),
          due_claim_paise = NULL, due_claim_at = NULL, updated_at = now() WHERE id = $1`, [r.id, paise, b.method ?? (r.claimed ? 'UPI' : 'CASH')]);
      } else if (action === 'not-received' && r.claimed) {
        paise = r.claim!;
        await db.query('UPDATE orders SET due_claim_paise = NULL, due_claim_ref = NULL, due_claim_at = NULL, updated_at = now() WHERE id = $1', [r.id]);
      } else if (action === 'returned' && r.to_return > 0) {
        paise = r.to_return;
        await db.query('UPDATE orders SET due_paid_paise = due_paid_paise - $2, updated_at = now() WHERE id = $1', [r.id, paise]);
      }
      if (!paise) continue;
      await audit(db, actor, `DUE_${action.toUpperCase().replace('-', '_')}`, 'order', r.id, undefined, { paise, method: b.method, ref: r.ref });
      told.set(r.user_id, { paise: (told.get(r.user_id)?.paise ?? 0) + paise, contract: r.contract_id });
    }
    if (!told.size) throw refuse('NOTHING_DUE');
    for (const [userId, t] of told) {
      await notify(db, [userId], { ...DONE[action](rupees(t.paise)), link: '/dues', channels: ['APP', 'PUSH'] });
      live(db, userId, t.contract);
    }
  });
  res.json({ ok: true });
});

// ---- the caterer's UPI QR: uploaded by the counter, shown to employees only after HR approves it ----
/** undefined: the picture could not be read; null: it is a QR, but not a payment QR. */
async function readUpi(png: Buffer) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let text: string;
  try { text = decodeQR({ width: info.width, height: info.height, data }); } catch { return undefined; }
  if (!/^upi:\/\/pay\?/i.test(text)) return null;
  const q = new URL(text).searchParams;
  return { upiId: q.get('pa') ?? '', payee: (q.get('pn') ?? '').trim().slice(0, 60) };
}
dueRoutes.get('/api/vendor/payment-qr', ...cat, async (_req, res) => {
  res.json(await all(pool, `SELECT id, upi_id AS "upiId", payee_name AS payee, image, status FROM payment_qrs
    WHERE vendor_id = $1 AND status IN ('PENDING','APPROVED') ORDER BY id DESC`, [await vendorOf(pool, me(res).id)]));
});
dueRoutes.post('/api/vendor/payment-qr', ...cat, express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '12mb' }), async (req, res) => {
  const typed = z.object({ upiId: z.string().trim().max(100).regex(/^$|^[\w.-]{2,}@[a-zA-Z][\w.]+$/, 'A UPI ID looks like name@bank').default(''),
    payee: z.string().trim().max(60).default('') }).parse(req.query);
  const vendorId = await vendorOf(pool, me(res).id);
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'BAD_IMAGE');
  const image = await sharp(req.body, { limitInputPixels: 60_000_000 }).rotate().resize(1000, 1000, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' }).png().toBuffer().catch(() => { throw new HttpError(400, 'BAD_IMAGE'); });
  const found = await readUpi(image);
  if (found === null) throw refuse('NOT_UPI_QR');
  if (found && typed.upiId && typed.upiId.toLowerCase() !== found.upiId.toLowerCase()) throw refuse('UPI_MISMATCH', { found: found.upiId });
  const upiId = found?.upiId || typed.upiId, payee = found?.payee || typed.payee;
  if (!upiId || !payee) throw refuse('NEEDS_UPI');
  await mkdir(photoDir, { recursive: true });
  const file = `${randomUUID()}.png`;
  await writeFile(path.join(photoDir, file), image);
  await tx(async (db) => {
    await db.query(`UPDATE payment_qrs SET status = 'REPLACED' WHERE vendor_id = $1 AND status = 'PENDING'`, [vendorId]);
    await db.query('INSERT INTO payment_qrs (vendor_id, upi_id, payee_name, image, read_from_qr, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6)',
      [vendorId, upiId, payee, file, !!found?.upiId, me(res).id]);
    await audit(db, me(res).id, 'UPLOAD_PAYMENT_QR', 'vendor', vendorId, undefined, { upiId });
    await notifyAdmins(db, { subject: 'Payment QR to approve', message: `A canteen uploaded a payment QR for ${upiId}.`, link: '/admin/vendors', channels: ['APP', 'PUSH'] });
  });
  res.status(201).json({ upiId, payee });
});
dueRoutes.get('/api/admin/payment-qrs', ...hr, async (_req, res) => {
  res.json(await all(pool, `SELECT q.id, v.name AS vendor, q.upi_id AS "upiId", q.payee_name AS payee, q.image, q.read_from_qr AS "readFromQr",
      u.username AS "uploadedBy", (SELECT upi_id FROM payment_qrs x WHERE x.vendor_id = q.vendor_id AND x.status = 'APPROVED') AS current
    FROM payment_qrs q JOIN vendors v ON v.id = q.vendor_id JOIN users u ON u.id = q.uploaded_by WHERE q.status = 'PENDING' ORDER BY q.id`));
});
dueRoutes.post('/api/admin/payment-qrs/:id/:decision', ...hr, async (req, res) => {
  const qrId = id.parse(req.params.id);
  const approve = z.enum(['approve', 'reject']).parse(req.params.decision) === 'approve';
  await tx(async (db: Db) => {
    const q = await one(db, `SELECT vendor_id, upi_id FROM payment_qrs WHERE id = $1 AND status = 'PENDING' FOR UPDATE`, [qrId]);
    if (!q) throw refuse('ALREADY_DECIDED');
    if (approve) await db.query(`UPDATE payment_qrs SET status = 'REPLACED' WHERE vendor_id = $1 AND status = 'APPROVED'`, [q.vendor_id]);
    await db.query('UPDATE payment_qrs SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1', [qrId, approve ? 'APPROVED' : 'REJECTED', me(res).id]);
    await audit(db, me(res).id, approve ? 'APPROVE_PAYMENT_QR' : 'REJECT_PAYMENT_QR', 'vendor', q.vendor_id, undefined, { upiId: q.upi_id });
    await notify(db, await staffOf(db, q.vendor_id), { subject: approve ? 'Payment QR approved' : 'Payment QR rejected', link: '/qr', channels: ['APP'],
      message: approve ? 'Employees can now pay you with it.' : 'HR rejected the payment QR. Upload the correct one.' });
  });
  res.json({ ok: true });
});
