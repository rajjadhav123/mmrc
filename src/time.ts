// India has one time zone (UTC+5:30, no daylight saving). Times are stored in UTC.
const IST = 330 * 60_000;
export const istDate = (d = new Date()) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
export const istTime = (d = new Date()) => new Date(d.getTime() + IST).toISOString().slice(11, 16);
export const istPeriod = (d = new Date()) => istDate(d).slice(0, 7);
export const istAt = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+05:30`);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
export const nextPeriod = (p: string) => { const [y, m] = p.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };
/** SQL for "this month" and "today" in India. now() is fixed for the whole transaction. */
export const PERIOD_SQL = `to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`;
export const TODAY_SQL = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
