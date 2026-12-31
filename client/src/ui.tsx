import { useEffect, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode } from 'react';
import { rs, useAction } from './lib';

export function Btn({ busy, kind = 'primary', className = '', children, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean; kind?: string }) {
  return <button type="button" {...p} className={`btn ${kind} ${className}`} disabled={p.disabled || busy}>{busy ? 'Please wait…' : children}</button>;
}
/** Destructive or money actions need a second tap (no browser pop-ups). */
export function Confirm({ label, sure = 'Tap again to confirm', onConfirm, kind = 'ghost', busy }: { label: string; sure?: string; onConfirm: () => void; kind?: string; busy?: boolean }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  return <Btn kind={armed ? 'danger' : kind} busy={busy} onClick={() => { if (armed) { setArmed(false); onConfirm(); } else setArmed(true); }}>{armed ? sure : label}</Btn>;
}
export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'error' | 'ok' | 'warn'; children: ReactNode }) =>
  <p className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export function Loaded<T>({ q, children }: { q: { data?: T; error?: string }; children: (d: T) => ReactNode }) {
  if (q.data !== undefined) return <>{q.error && <Notice kind="warn">{q.error}</Notice>}{children(q.data)}</>;
  return q.error ? <Notice kind="error">{q.error}</Notice> : <p className="empty">Loading…</p>;
}
// the hint stays outside the <label>, so screen readers announce just the field's name
export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) =>
  <div className="field"><label><span>{label}</span>{children}</label>{hint && <small>{hint}</small>}</div>;
export const PinInput = ({ value, onChange, label, auto }: { value: string; onChange: (v: string) => void; label: string; auto?: boolean }) =>
  <Field label={label}><input className="pin" type="password" inputMode="numeric" autoComplete="off" autoFocus={auto} maxLength={4} pattern="\d{4}" required
    value={value} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} /></Field>;
type Data = Record<string, string>;
/** A form that cannot be sent twice, shows the server's message, and clears after success. */
export function Form({ onSubmit, submit, children, title, reset = true, kind }: { onSubmit: (d: Data, f: HTMLFormElement) => Promise<string | void>; submit: string; children: ReactNode; title?: string; reset?: boolean; kind?: string }) {
  const a = useAction();
  return <form className="form" onSubmit={async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = e.currentTarget;
    const data = Object.fromEntries(new FormData(f)) as Data;
    if (await a.run(() => onSubmit(data, f)) && reset) f.reset();
  }}>
    {title && <h2>{title}</h2>}
    <fieldset disabled={a.busy}>{children}<button className={`btn ${kind ?? 'primary'}`}>{a.busy ? 'Please wait…' : submit}</button></fieldset>
    {a.error && <Notice kind="error">{a.error}</Notice>}
    {a.done && <Notice kind="ok">{a.done}</Notice>}
  </form>;
}
export const Table = ({ head, rows, empty = 'Nothing here yet.' }: { head: ReactNode[]; rows: { key: string | number; cells: ReactNode[] }[]; empty?: string }) =>
  rows.length ? <div className="scroll"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r) => <tr key={r.key}>{r.cells.map((c, i) => <td key={i}>{c}</td>)}</tr>)}</tbody></table></div> : <Empty>{empty}</Empty>;
export const Panel = ({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) =>
  <section className="panel"><header><h2>{title}</h2><Btn kind="ghost" onClick={onClose}>Close</Btn></header>{children}</section>;
export const Tabs = <T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, ReactNode][] }) =>
  <div className="tabs" role="tablist">{options.map(([k, label]) => <button type="button" role="tab" aria-selected={k === value} key={k} onClick={() => onChange(k)}>{label}</button>)}</div>;
export const Bars = ({ data, money }: { data: { label: string; value: number }[]; money?: boolean }) => {
  const max = Math.max(1, ...data.map((d) => d.value));
  return data.length ? <ul className="bars">{data.map((d) => <li key={d.label}><span>{d.label}</span><i style={{ width: `${(100 * d.value) / max}%` }} /><b>{money ? rs(d.value) : d.value}</b></li>)}</ul> : <Empty>No sales yet.</Empty>;
};
const PATHS: Record<string, string> = {
  food: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z',
  tea: 'M4 8h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6V8Zm13 1h2a3 3 0 0 1 0 6h-2.3M7 2v3M11 2v3M3 22h16',
  ok: 'M4 12.5 9.5 18 20 6', no: 'M6 6l12 12M18 6 6 18', wait: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2',
  home: 'M3 11 12 4l9 7v9H15v-6H9v6H3Z', user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM4 21c1-4 4-6 8-6s7 2 8 6',
  bell: 'M6 17V11a6 6 0 1 1 12 0v6l2 2H4l2-2Zm4 4h4', scan: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M4 12h16',
};
export const Icon = ({ name }: { name: keyof typeof PATHS }) =>
  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

export type Report = { title: string; tables: { name: string; columns: { key: string; label: string; money?: boolean }[]; rows: Record<string, unknown>[] }[] };
export const ReportView = ({ report }: { report: Report }) => <>{report.tables.map((tb) => <section key={tb.name}>
  <h2>{tb.name}</h2>
  <Table head={tb.columns.map((c) => c.label)} empty="Nothing in this period." rows={tb.rows.map((r, i) => ({ key: i,
    cells: tb.columns.map((c) => (c.money && typeof r[c.key] === 'number' ? rs(r[c.key] as number) : String(r[c.key] ?? ''))) }))} />
</section>)}</>;
export const Downloads = ({ url }: { url: string }) => <p className="downloads">Download: {['xlsx', 'pdf', 'csv'].map((f) =>
  <a key={f} href={`${url}${url.includes('?') ? '&' : '?'}format=${f}`} download>{f === 'xlsx' ? 'Excel' : f.toUpperCase()}</a>)}</p>;
