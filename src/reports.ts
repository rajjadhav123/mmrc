// Section 19. All money comes from the ledger, so reports always agree with the wallets.
import { all, one, pool } from './db';
import { duesReport } from './dues';
import type { Column, Report, Table } from './export';

const col = (key: string, label: string, extra: Partial<Column> = {}): Column => ({ key, label, ...extra });
const money = (key: string, label: string) => col(key, label, { money: true });
const table = async (name: string, columns: Column[], sql: string, p: unknown[]): Promise<Table> => ({ name, columns, rows: await all(pool, sql, p) });
const DAY = (x: string) => `to_char(${x} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
const WHEN = (x: string) => `to_char(${x} AT TIME ZONE 'Asia/Kolkata', 'DD Mon HH24:MI')`;
const ITEMS = `(SELECT string_agg(coalesce(proposed_qty, qty) || ' × ' || item_name, ', ' ORDER BY id) FROM order_items WHERE order_id = o.id)`;
const NET = `(SELECT coalesce(-sum(amount_paise), 0)::int FROM ledger WHERE order_id = o.id)`;
const CHARGED = `o.status NOT IN ('CANCELLED','REJECTED','REFUNDED','UNDER_REVIEW','PENDING','CHANGE_PROPOSED','REJECT_PROPOSED','DISPUTED')`;

// an entry belongs to its order's month, unless that month was already locked: then it is a correction in the month it happened
const ENTRIES = `WITH e AS (SELECT v.id AS vendor_id, v.name AS vendor, o.txn_id, o.channel, u.emp_code, u.name, w.category, l.entry_type,
    l.amount_paise, ${DAY('l.created_at')} AS day, ${ITEMS} AS items, o.id AS order_id
  FROM ledger l JOIN orders o ON o.id = l.order_id JOIN wallets w ON w.id = l.wallet_id JOIN contracts c ON c.id = o.contract_id
  JOIN vendors v ON v.id = c.vendor_id JOIN users u ON u.id = o.user_id LEFT JOIN month_closures mc ON mc.period = o.period
  WHERE CASE WHEN mc.locked_at IS NULL OR l.created_at <= mc.locked_at THEN o.period ELSE to_char(l.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') END = $1
    AND ($2::bigint IS NULL OR v.id = $2))`;
const sum = (cat: string, type?: string) => `coalesce(-sum(amount_paise) FILTER (WHERE category = '${cat}'${type ? ` AND entry_type = '${type}'` : ''}), 0)::int`;

export async function settlement(period: string, vendorId: string | null = null): Promise<Report> {
  const p = [period, vendorId];
  return { title: `Vendor settlement ${period}`, tables: [
    await table('Payable', [col('vendor', 'Vendor', { wide: true }), money('food', 'From food wallet'), money('food_back', 'Food wallet refunds'), money('tea', 'From tea wallet'), money('tea_back', 'Tea wallet refunds'), money('net', 'Net payable')],
      `${ENTRIES} SELECT vendor, ${sum('FOOD', 'DEBIT')} AS food, -${sum('FOOD', 'REFUND')} AS food_back, ${sum('BEVERAGE', 'DEBIT')} AS tea,
        -${sum('BEVERAGE', 'REFUND')} AS tea_back, coalesce(-sum(amount_paise), 0)::int AS net FROM e GROUP BY vendor_id, vendor ORDER BY vendor`, p),
    await table('By day', [col('day', 'Date'), col('vendor', 'Vendor', { wide: true }), money('food', 'Food'), money('tea', 'Tea/coffee'), money('net', 'Net')],
      `${ENTRIES} SELECT day, vendor, ${sum('FOOD')} AS food, ${sum('BEVERAGE')} AS tea, -sum(amount_paise)::int AS net FROM e GROUP BY day, vendor ORDER BY day, vendor`, p),
    await table('Transactions', [col('day', 'Date'), col('txn_id', 'Transaction'), col('vendor', 'Vendor'), col('emp_code', 'Code'), col('name', 'Employee'), col('channel', 'Type'), col('items', 'Items', { wide: true }), money('food', 'Food'), money('tea', 'Tea/coffee'), money('net', 'Net')],
      `${ENTRIES} SELECT min(day) AS day, txn_id, vendor, emp_code, name, initcap(channel) AS channel, items, ${sum('FOOD')} AS food, ${sum('BEVERAGE')} AS tea,
        -sum(amount_paise)::int AS net FROM e GROUP BY order_id, txn_id, vendor, emp_code, name, channel, items ORDER BY order_id`, p),
  ] };
}

const employeeAudit = async (period: string): Promise<Report> => {
  const w = (cat: string, what: string) => `coalesce((SELECT ${what} FROM ledger l JOIN wallets x ON x.id = l.wallet_id WHERE x.user_id = u.id AND x.period = $1 AND x.category = '${cat}'), 0)::int`;
  const used = (cat: string) => `coalesce((SELECT -sum(l.amount_paise) FROM ledger l JOIN orders o ON o.id = l.order_id JOIN wallets x ON x.id = l.wallet_id
    WHERE o.user_id = u.id AND o.period = $1 AND x.category = '${cat}'), 0)::int`;
  const locked = !!(await one(pool, 'SELECT 1 FROM month_closures WHERE period = $1 AND locked_at IS NOT NULL', [period]));
  const left = (cat: string) => (locked ? w(cat, `-sum(l.amount_paise) FILTER (WHERE l.entry_type = 'LAPSE')`)
    : `coalesce((SELECT balance_paise FROM wallets WHERE user_id = u.id AND period = $1 AND category = '${cat}'), 0)`);
  const lapsed = locked ? 'lapsed' : 'left';
  return { title: `Employee audit ${period}`, tables: [await table('Employees', [col('emp_code', 'Code'), col('name', 'Name', { wide: true }), col('department', 'Department'), col('plan', 'Plan'),
    money('food_in', 'Food allotted'), money('food_used', 'Food used'), money('food_left', `Food ${lapsed}`), money('tea_in', 'Tea allotted'), money('tea_used', 'Tea used'), money('tea_left', `Tea ${lapsed}`), col('orders', 'Orders')],
    `SELECT u.emp_code, u.name, u.department, coalesce((SELECT p.name FROM employee_plans ep JOIN plans p ON p.id = ep.plan_id WHERE ep.user_id = u.id AND ep.from_period <= $1 ORDER BY ep.from_period DESC LIMIT 1), 'Standard') AS plan,
      ${w('FOOD', `sum(l.amount_paise) FILTER (WHERE l.entry_type IN ('ALLOCATION','ADJUSTMENT','CARRY'))`)} AS food_in, ${used('FOOD')} AS food_used, ${left('FOOD')} AS food_left,
      ${w('BEVERAGE', `sum(l.amount_paise) FILTER (WHERE l.entry_type IN ('ALLOCATION','ADJUSTMENT','CARRY'))`)} AS tea_in, ${used('BEVERAGE')} AS tea_used, ${left('BEVERAGE')} AS tea_left,
      (SELECT count(*)::int FROM orders o WHERE o.user_id = u.id AND o.period = $1 AND ${CHARGED}) AS orders
    FROM users u WHERE EXISTS (SELECT 1 FROM wallets WHERE user_id = u.id AND period = $1) ORDER BY u.name, u.id`, [period])] };
};

const consumption = async (period: string): Promise<Report> => ({ title: `Items and meals ${period}`, tables: [
  await table('Items', [col('item', 'Item', { wide: true }), col('category', 'Category'), col('slot', 'Meal'), col('qty', 'Quantity'), money('value', 'Value'), col('people', 'Employees')],
    `SELECT i.item_name AS item, CASE i.category WHEN 'FOOD' THEN 'Food' ELSE 'Tea/coffee' END AS category, initcap(replace(coalesce(i.meal_slot, 'ALL_DAY'), '_', ' ')) AS slot,
      sum(coalesce(i.proposed_qty, i.qty))::int AS qty, sum(coalesce(i.proposed_qty, i.qty) * i.unit_price_paise)::int AS value, count(DISTINCT o.user_id)::int AS people
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.period = $1 AND ${CHARGED} GROUP BY 1, 2, 3 HAVING sum(coalesce(i.proposed_qty, i.qty)) > 0 ORDER BY qty DESC, item`, [period])] });

const allocation = async (period: string): Promise<Report> => {
  const PLAN = `coalesce((SELECT p.name FROM employee_plans ep JOIN plans p ON p.id = ep.plan_id WHERE ep.user_id = w.user_id AND ep.from_period <= $1 ORDER BY ep.from_period DESC LIMIT 1), 'Standard')`;
  return { title: `Allocation summary ${period}`, tables: [
    await table('By plan', [col('plan', 'Plan', { wide: true }), col('people', 'People'), money('issued', 'Issued'), money('used', 'Used'), money('lapsed', 'Lapsed'), money('left', 'Still available')],
      `SELECT ${PLAN} AS plan, count(DISTINCT w.user_id)::int AS people,
        coalesce(sum(x.issued), 0)::int AS issued, coalesce(sum(x.used), 0)::int AS used, coalesce(sum(x.lapsed), 0)::int AS lapsed, sum(w.balance_paise)::int AS left
      FROM wallets w CROSS JOIN LATERAL (SELECT sum(amount_paise) FILTER (WHERE entry_type IN ('ALLOCATION','ADJUSTMENT','CARRY')) AS issued,
        -sum(amount_paise) FILTER (WHERE entry_type IN ('DEBIT','REFUND')) AS used, -sum(amount_paise) FILTER (WHERE entry_type = 'LAPSE') AS lapsed
        FROM ledger WHERE wallet_id = w.id) x WHERE w.period = $1 GROUP BY 1 ORDER BY 1`, [period]),
    await table('Sodexo / Pluxee holders', [col('emp_code', 'Code'), col('name', 'Name', { wide: true }), col('department', 'Department')],
      `SELECT u.emp_code, u.name, u.department FROM users u WHERE u.status = 'ACTIVE' AND (SELECT p.name FROM employee_plans ep JOIN plans p ON p.id = ep.plan_id
        WHERE ep.user_id = u.id AND ep.from_period <= $1 ORDER BY ep.from_period DESC LIMIT 1) = 'Sodexo / Pluxee' ORDER BY u.name`, [period]),
  ] };
};

const trends = async (period: string): Promise<Report> => {
  const base = `FROM orders o JOIN users u ON u.id = o.user_id WHERE o.period = $1 AND ${CHARGED}`;
  return { title: `Trends ${period}`, tables: [
    await table('Daily sales', [col('day', 'Date'), col('orders', 'Orders'), money('value', 'Value')], `SELECT ${DAY('o.created_at')} AS day, count(*)::int AS orders, sum(${NET})::int AS value ${base} GROUP BY 1 ORDER BY 1`, [period]),
    await table('Peak hours', [col('hour', 'Hour'), col('orders', 'Orders')], `SELECT to_char(o.created_at AT TIME ZONE 'Asia/Kolkata', 'HH24') || ':00' AS hour, count(*)::int AS orders ${base} GROUP BY 1 ORDER BY 1`, [period]),
    await table('Month on month', [col('month', 'Month'), col('orders', 'Orders'), money('value', 'Value')], `SELECT o.period AS month, count(*)::int AS orders, sum(${NET})::int AS value
      FROM orders o WHERE o.period <= $1 AND o.period > to_char(($1 || '-01')::date - interval '6 months', 'YYYY-MM') AND ${CHARGED} GROUP BY 1 ORDER BY 1`, [period]),
    await table('By department', [col('department', 'Department', { wide: true }), col('orders', 'Orders'), money('value', 'Value')], `SELECT coalesce(u.department, 'Not set') AS department, count(*)::int AS orders, sum(${NET})::int AS value ${base} GROUP BY 1 ORDER BY 3 DESC`, [period]),
    await table('Popular items', [col('item', 'Item', { wide: true }), col('qty', 'Quantity')], `SELECT i.item_name AS item, sum(coalesce(i.proposed_qty, i.qty))::int AS qty
      FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.period = $1 AND ${CHARGED} GROUP BY 1 ORDER BY 2 DESC LIMIT 15`, [period]),
  ] };
};

const flagged = async (period: string): Promise<Report> => ({ title: `Flagged and refused ${period}`, tables: [
  await table('Flagged payments', [col('when', 'When'), col('txn_id', 'Transaction'), col('emp_code', 'Code'), col('name', 'Employee'), col('vendor', 'Counter'), col('items', 'Items', { wide: true }), money('total_paise', 'Amount'), col('measures', 'Why', { wide: true }), col('status', 'Status'), col('reviewer', 'Reviewed by')],
    `SELECT ${WHEN('o.created_at')} AS "when", o.txn_id, u.emp_code, u.name, v.name AS vendor, ${ITEMS} AS items, o.total_paise, o.status,
      (SELECT string_agg(DISTINCT CASE measure WHEN 'BEV_ORDER' THEN 'large payment' WHEN 'BEV_30MIN' THEN '30-minute total' WHEN 'BEV_DAY' THEN 'day total' ELSE 'many cups' END, ', ') FROM order_flags WHERE order_id = o.id) AS measures,
      (SELECT r.name FROM order_flags f JOIN users r ON r.id = f.reviewed_by WHERE f.order_id = o.id LIMIT 1) AS reviewer
    FROM orders o JOIN users u ON u.id = o.user_id JOIN contracts c ON c.id = o.contract_id JOIN vendors v ON v.id = c.vendor_id WHERE o.flagged AND o.period = $1 ORDER BY o.created_at`, [period]),
  await table('Refused payments', [col('when', 'When'), col('emp_code', 'Code'), col('name', 'Employee'), col('reason_code', 'Reason'), col('detail', 'Detail', { wide: true })],
    `SELECT ${WHEN('a.created_at')} AS "when", u.emp_code, u.name, a.reason_code, a.detail::text AS detail FROM payment_attempts a JOIN users u ON u.id = a.user_id
     WHERE to_char(a.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM') = $1 ORDER BY a.created_at`, [period]),
  await table('Worth a look', [col('what', 'What', { wide: true }), col('who', 'Who', { wide: true }), col('n', 'Count')],
    `SELECT 'More than 5 teas/coffees in one order' AS what, u.name || ' (' || o.txn_id || ')' AS who, sum(i.qty)::int AS n FROM orders o JOIN users u ON u.id = o.user_id
       JOIN order_items i ON i.order_id = o.id AND i.category = 'BEVERAGE' WHERE o.period = $1 GROUP BY o.id, u.name HAVING sum(i.qty) > 5
     UNION ALL SELECT '4 or more payments within 10 minutes', u.name, max(c.n)::int FROM (SELECT user_id, count(*) OVER (PARTITION BY user_id ORDER BY created_at RANGE BETWEEN interval '10 minutes' PRECEDING AND CURRENT ROW) AS n
       FROM orders WHERE period = $1) c JOIN users u ON u.id = c.user_id WHERE c.n >= 4 GROUP BY u.id, u.name
     UNION ALL SELECT 'Counter with many rejected or disputed requests', v.name, count(*) FILTER (WHERE o.status IN ('REJECTED','DISPUTED','REJECT_PROPOSED'))::int FROM orders o
       JOIN contracts c ON c.id = o.contract_id JOIN vendors v ON v.id = c.vendor_id WHERE o.channel = 'VERBAL' AND o.period = $1 GROUP BY v.id, v.name
       HAVING count(*) FILTER (WHERE o.status IN ('REJECTED','DISPUTED','REJECT_PROPOSED')) >= greatest(3, count(*) / 5)`, [period])] });

const exceptions = async (period: string): Promise<Report> => ({ title: `Exceptions ${period}`, tables: [
  await table('Verbal requests and changes', [col('when', 'When'), col('txn_id', 'Transaction'), col('name', 'Employee'), col('helper_name', 'Collected by'), col('items', 'Items', { wide: true }), money('total_paise', 'Amount'), money('net', 'Taken'), col('status', 'Status'), col('note', 'Note')],
    `SELECT ${WHEN('o.created_at')} AS "when", o.txn_id, u.name, o.helper_name, ${ITEMS} AS items, o.total_paise, ${NET} AS net, o.status, o.note FROM orders o JOIN users u ON u.id = o.user_id
     WHERE o.period = $1 AND (o.channel = 'VERBAL' OR o.status IN ('REFUNDED','REJECTED','CANCELLED')) ORDER BY o.created_at`, [period]),
  await table('Disputes', [col('when', 'When'), col('txn_id', 'Transaction'), col('name', 'Employee'), col('reason', 'Reason', { wide: true }), col('status', 'Status'), col('decision', 'Decision', { wide: true }), col('by', 'Decided by')],
    `SELECT ${WHEN('d.created_at')} AS "when", o.txn_id, u.name, d.reason, d.status, d.decision, a.name AS by FROM disputes d JOIN orders o ON o.id = d.order_id JOIN users u ON u.id = o.user_id
     LEFT JOIN users a ON a.id = d.decided_by WHERE o.period = $1 ORDER BY d.created_at`, [period]),
  await table('Refunds, voids and adjustments', [col('when', 'When'), col('type', 'Type'), col('txn_id', 'Transaction'), col('name', 'Employee'), money('amount_paise', 'Amount'), col('reason', 'Reason', { wide: true }), col('by', 'By')],
    `SELECT ${WHEN('l.created_at')} AS "when", initcap(l.entry_type) AS type, o.txn_id, u.name, l.amount_paise, l.reason, a.name AS by FROM ledger l JOIN wallets w ON w.id = l.wallet_id
     JOIN users u ON u.id = w.user_id LEFT JOIN orders o ON o.id = l.order_id LEFT JOIN users a ON a.id = l.actor_id
     WHERE l.entry_type IN ('REFUND','ADJUSTMENT') AND w.period = $1 ORDER BY l.created_at`, [period])] });

export const REPORTS: Record<string, (period: string) => Promise<Report>> = {
  dues: (period) => duesReport(period, null), // owed by employees to the caterer; MMRC does not pay it
  'employee-audit': employeeAudit, 'vendor-settlement': (p) => settlement(p), consumption, allocation, trends, flagged, exceptions,
};
