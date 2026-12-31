// HR Super Admin screens (section 17), built desktop first.
import { useState } from 'react';
import { ColourCard, Status, type Order } from './card';
import { api, dayText, go, month, rs, useAction, useLoad, when } from './lib';
import { CafeCard, Poster, Printable, Slip } from './print';
import { Btn, Confirm, Downloads, Empty, Field, Form, Loaded, Notice, Panel, PinInput, ReportView, Table, Tabs, type Report } from './ui';

const r = (rupees: string | number) => Math.round(Number(rupees) * 100);
type Person = { id: string; emp_code: string; name: string; email: string | null; designation?: string | null; department?: string | null; cabin?: string | null; mobile: string | null;
  worksFor?: string | null; language?: string; status: string; plan: string; nextPlan: string; account_type?: string; hasPin?: boolean; activated?: boolean; card?: string | null; roles?: string[] };

export function AdminDashboard() {
  const q = useLoad<any>('/api/admin/dashboard', { live: true, every: 30_000 });
  return <><h1>Dashboard</h1><Loaded q={q}>{(d) => <>
    {d.alerts.length > 0 && <ul className="alerts">{d.alerts.map((a: { text: string; link: string }) => <li key={a.text}><button onClick={() => go(a.link)}>{a.text}</button></li>)}</ul>}
    <div className="stats">
      <div><small>Tokens issued {d.period}</small><b>{rs(d.money.issued)}</b></div><div><small>Used</small><b>{rs(d.money.used)}</b></div>
      <div><small>Would lapse</small><b>{rs(d.money.remaining)}</b></div><div><small>Orders today</small><b>{d.today.orders} · {rs(d.today.value)}</b></div>
    </div>
    <div className="stats">
      <button onClick={() => go('/admin/reviews')}><small>Held payments</small><b>{d.pending.reviews}</b></button>
      <button onClick={() => go('/admin/disputes')}><small>Disputes</small><b>{d.pending.disputes}</b></button>
      <button onClick={() => go('/admin/items')}><small>Items to approve</small><b>{d.pending.items}</b></button>
    </div>
  </>}</Loaded></>;
}

export function Reviews() {
  const q = useLoad<(Order & { flags: { measure: string; value: number }[] })[]>('/api/admin/reviews', { live: true, every: 10_000 });
  const flagged = useLoad<Report>('/api/admin/reports/flagged');
  const a = useAction();
  const [note, setNote] = useState('');
  const decide = (id: string, d: string) => void a.run(async () => { await api(`/api/admin/reviews/${id}/${d}`, { body: { note } }); setNote(''); await q.reload(); });
  return <><h1>Review queue</h1>
    <p className="hint">Held tea/coffee orders are released automatically if nobody answers in time.</p>
    {a.error && <Notice kind="error">{a.error}</Notice>}
    <Loaded q={q}>{(list) => list.length ? <div className="grid">{list.map((o) => <ColourCard key={o.id} o={o}>
      <p>{o.channel.toLowerCase()} · {o.flags.map((f) => (f.measure === 'BEV_CUPS' ? `${f.value} cups` : `${rs(f.value)} ${({ BEV_ORDER: 'one payment', BEV_30MIN: 'in 30 min', BEV_DAY: 'today' } as Record<string, string>)[f.measure]}`)).join(', ')}</p>
      <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="actions"><Confirm kind="primary" label="Approve" onConfirm={() => decide(o.id, 'approve')} /><Confirm label="Reject" onConfirm={() => decide(o.id, 'reject')} /></div>
    </ColourCard>)}</div> : <Empty>Nothing is waiting.</Empty>}</Loaded>
    <Loaded q={flagged}>{(rep) => <ReportView report={rep} />}</Loaded>
  </>;
}

type Dispute = { id: string; reason: string; created_at: string; raised_by: string; txn_id: string; status: string; channel: string; total_paise: number; helper_name: string | null; note: string | null; name: string; emp_code: string; vendor: string;
  items: { name: string; qty: number; proposed: number | null; price: number; category: string }[]; charged: Record<string, number> | null; held: Record<string, number> | null; due: number;
  ordered_at: string; emailed_at: string | null; paid_at: string | null; delivered_at: string | null };
function DisputeRow({ d, reload }: { d: Dispute; reload: () => void }) {
  const max = d.status === 'DISPUTED' ? d.held ?? {} : d.charged ?? {};
  const [food, setFood] = useState(String((max.FOOD ?? 0) / 100)), [tea, setTea] = useState(String((max.BEVERAGE ?? 0) / 100));
  const [own, setOwn] = useState(String(d.due / 100)); // what the employee pays the canteen themselves
  return <section className="request">
    <header><div><b>{d.name} ({d.emp_code})</b><small>{d.txn_id} · {d.vendor} · {when(d.created_at)} · raised by {d.raised_by}</small></div><Status s={d.status} /></header>
    <p>“{d.reason}”{d.note && ` · note: ${d.note}`}</p>
    <p className="hint">{[['Ordered', d.ordered_at], ['Email sent', d.emailed_at], ['Charged', d.paid_at], ['Delivered', d.delivered_at], ['Raised', d.created_at]].filter(([, at]) => at).map(([k, at]) => `${k} ${when(at!)}`).join(' → ')}{d.helper_name && ` · collected by ${d.helper_name}`}</p>
    <ul className="lines">{d.items.map((i, n) => <li key={n}><b>{i.qty} ×</b> {i.name}{i.proposed !== null && ` (employee says ${i.proposed})`} <small>{rs(i.price)} each</small></li>)}</ul>
    <Form submit="Record decision" reset={false} onSubmit={async (f) => {
      await api(`/api/admin/disputes/${d.id}/decide`, { body: { ...(max.FOOD !== undefined && { food: r(food) }), ...(max.BEVERAGE !== undefined && { beverage: r(tea) }), ...(!!d.due && { due: r(own) }), reason: f.reason } });
      reload();
    }}>
      <p>{d.status === 'DISPUTED' ? 'Money held' : 'Money taken'}: {Object.entries(max).map(([c, v]) => `${c === 'FOOD' ? 'food wallet' : 'tea/coffee wallet'} ${rs(v)}`).join(', ') || 'none'}{!!d.due && `. Own share owed to the canteen: ${rs(d.due)}`}. Set what the employee should pay:</p>
      <div className="two">{max.FOOD !== undefined && <Field label="Final from food wallet (₹)"><input type="number" step="0.5" min="0" max={max.FOOD / 100} value={food} onChange={(e) => setFood(e.target.value)} required /></Field>}
        {max.BEVERAGE !== undefined && <Field label="Final from tea/coffee wallet (₹)"><input type="number" step="0.5" min="0" max={max.BEVERAGE / 100} value={tea} onChange={(e) => setTea(e.target.value)} required /></Field>}
        {!!d.due && <Field label="Final own share (₹)"><input type="number" step="0.5" min="0" max={d.due / 100} value={own} onChange={(e) => setOwn(e.target.value)} required /></Field>}</div>
      <Field label="Reason for the decision"><input name="reason" minLength={3} required /></Field>
    </Form>
  </section>;
}
function StuckRequests({ moved }: { moved: () => void }) {
  const q = useLoad<Order[]>('/api/admin/stuck-requests', { live: true, every: 30_000 });
  const a = useAction();
  if (!q.data?.length) return null;
  return <section className="box"><h2>Unanswered requests</h2>
    {q.data.map((o) => <div className="actions" key={o.id}>
      <span>{o.name} · {o.items.map((i) => `${i.qty} × ${i.name}`).join(', ')} · {rs(o.total_paise)} · {when(o.created_at)}</span>
      <Confirm label="Decide this" onConfirm={() => void a.run(async () => { await api(`/api/admin/stuck-requests/${o.id}`, { body: {} }); await q.reload(); moved(); })} />
    </div>)}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </section>;
}
export function Disputes() {
  const q = useLoad<Dispute[]>('/api/admin/disputes', { live: true });
  return <><h1>Disputes</h1><StuckRequests moved={() => void q.reload()} /><Loaded q={q}>{(list) => list.length ? <>{list.map((d) => <DisputeRow key={d.id} d={d} reload={() => void q.reload()} />)}</> : <Empty>No open disputes.</Empty>}</Loaded></>;
}

type AdminItem = { id: string; name: string; category: string; price_paise: number; pending_price_paise: number | null; photo: string | null; approval: string; vendor: string };
export function AdminItems() {
  const [tab, setTab] = useState<'PENDING' | 'APPROVED' | 'RETIRED'>('PENDING');
  const q = useLoad<AdminItem[]>(`/api/admin/items?status=${tab}`, { live: true });
  const a = useAction();
  const act = (id: string, path: string, body: object = {}) => void a.run(async () => { await api(`/api/admin/items/${id}/${path}`, { body }); await q.reload(); });
  return <><h1>Items</h1>
    <Tabs value={tab} onChange={setTab} options={[['PENDING', 'To approve'], ['APPROVED', 'Approved'], ['RETIRED', 'Retired']]} />
    {a.error && <Notice kind="error">{a.error}</Notice>}
    <p className="hint">The type decides which wallet pays. It cannot change after approval.</p>
    <Loaded q={q}>{(list) => <Table head={['Item', 'Vendor', 'Price', 'Type', '']} rows={list.map((i) => ({ key: i.id, cells: [
      <span>{i.photo && <img className="mini" src={`/photos/${i.photo}`} alt="" />}{i.name}</span>, i.vendor,
      i.pending_price_paise ? `${rs(i.price_paise)} → ${rs(i.pending_price_paise)}` : rs(i.price_paise),
      i.approval === 'PENDING' ? <select id={`cat-${i.id}`} aria-label={`Type of ${i.name}`} defaultValue={i.category}><option value="FOOD">Food</option><option value="BEVERAGE">Tea / coffee</option></select> : i.category === 'FOOD' ? 'Food' : 'Tea / coffee',
      <div className="actions">
        {i.approval === 'PENDING' && <><Btn onClick={() => act(i.id, 'approve', { category: (document.getElementById(`cat-${i.id}`) as HTMLSelectElement).value })}>Approve</Btn><Confirm label="Reject" onConfirm={() => act(i.id, 'reject')} /></>}
        {i.approval === 'APPROVED' && i.pending_price_paise && <><Btn onClick={() => act(i.id, 'price', { approve: true })}>Accept price</Btn><Btn kind="ghost" onClick={() => act(i.id, 'price', { approve: false })}>Refuse price</Btn></>}
        {i.approval === 'APPROVED' && !i.pending_price_paise && <Confirm label="Retire" onConfirm={() => act(i.id, 'retire')} />}
      </div>] }))} />}</Loaded>
  </>;
}

function Passwords({ list }: { list: { code: string; name: string; password: string }[] }) {
  const csv = 'User ID,Name,Temporary password\n' + list.map((p) => `${p.code},"${p.name.replace(/"/g, '""')}",${p.password}`).join('\n');
  return <Notice kind="warn">{list.length} temporary password(s). They are shown only now. <a download="passwords.csv" href={URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))}>Download the list</a>, hand each person theirs privately, then delete the file.</Notice>;
}
function ImportPanel({ url, columns, reload }: { url: string; columns: string; reload: () => void }) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ rows: Record<string, any>[]; bad: number }>();
  const [result, setResult] = useState<{ created: number; updated: number; passwords: { code: string; name: string; password: string }[] }>();
  const a = useAction();
  return <details className="box"><summary>Import from Excel or CSV</summary>
    <p className="hint">First row: {columns}. You see a preview before anything is saved.</p>
    <input type="file" accept=".xlsx,.csv,text/csv" onChange={(e) => {
      const f = e.target.files?.[0]; setFile(f); setPreview(undefined); setResult(undefined);
      if (f) void a.run(async () => { setPreview(await api(`${url}?commit=0`, { raw: f })); });
    }} />
    {a.error && <Notice kind="error">{a.error}</Notice>}
    {preview && !result && <>
      <Notice kind={preview.bad ? 'warn' : 'info'}>{preview.rows.length} rows, {preview.bad} with errors.</Notice>
      <Table head={['Line', 'Code', 'Name', 'Plan', 'Action', 'Problems']} rows={preview.rows.slice(0, 300).map((x) => ({ key: x.line, cells: [x.line, x.code, x.name, x.plan, x.action, x.errors.join(', ')] }))} />
      <Btn busy={a.busy} disabled={preview.bad > 0} onClick={() => void a.run(async () => { setResult(await api(`${url}?commit=1`, { raw: file })); reload(); })}>Import {preview.rows.length} rows</Btn>
    </>}
    {result && <><Notice kind="ok">Added {result.created}, updated {result.updated}.</Notice>{result.passwords.length > 0 && <Passwords list={result.passwords} />}</>}
  </details>;
}

/** Everything HR can do for one person (section 13 and 17). */
function PersonPanel({ p, staff, close, reload }: { p: Person; staff: boolean; close: () => void; reload: () => void }) {
  const a = useAction();
  const [pin, setPin] = useState('');
  const [print, setPrint] = useState<React.ReactNode>(null);
  const [password, setPassword] = useState('');
  const base = `/api/admin/${staff ? 'staff' : 'employees'}/${p.id}`;
  const act = (url: string, body?: object, msg = 'Done.', method?: string) => void a.run(async () => { await api(url, { body: body ?? {}, method }); reload(); return msg; });
  return <Panel title={`${p.name} · ${p.emp_code ?? ''}`} onClose={close}>
    <p>Status <b>{p.status.toLowerCase()}</b> · plan {p.plan}{p.nextPlan !== p.plan && ` (next month: ${p.nextPlan})`}{p.card && ` · card issued ${p.card}`}</p>
    <Form title="Details" submit="Save details" reset={false} onSubmit={async (d) => { await api(base, { method: 'PUT', body: d }); reload(); return 'Saved.'; }}>
      <div className="two"><Field label="Name"><input name="name" defaultValue={p.name} required /></Field><Field label="Email"><input name="email" type="email" defaultValue={p.email ?? ''} /></Field></div>
      {staff ? <div className="two"><Field label="Mobile"><input name="mobile" defaultValue={p.mobile ?? ''} /></Field><Field label="Works for"><input name="worksFor" defaultValue={p.worksFor ?? ''} /></Field>
        <Field label="Language"><select name="language" defaultValue={p.language}><option value="mr">Marathi</option><option value="hi">Hindi</option><option value="en">English</option></select></Field>
        <Field label="Coupon plan (from next month)"><select name="plan" defaultValue={p.nextPlan}><option>Standard</option><option>Sodexo / Pluxee</option></select></Field></div>
        : <div className="two"><Field label="Designation"><input name="designation" defaultValue={p.designation ?? ''} /></Field><Field label="Department"><input name="department" defaultValue={p.department ?? ''} /></Field>
          <Field label="Cabin"><input name="cabin" defaultValue={p.cabin ?? ''} /></Field><Field label="Mobile"><input name="mobile" defaultValue={p.mobile ?? ''} /></Field></div>}
    </Form>
    {p.status === 'ACTIVE' && <>
      {staff && <section><h3>Phone</h3><p className="hint">Gives a one-time code; any older phone is signed out.</p>
        <div className="actions"><Btn onClick={() => void a.run(async () => { setPrint(<Slip {...await api(`${base}/activation`, { body: {} })} />); reload(); })}>New activation code and slip</Btn>
          {p.email && <Btn kind="ghost" onClick={() => void a.run(async () => { setPrint(<Slip {...await api(`${base}/activation`, { body: { sendEmail: true } })} />); return 'Code also emailed.'; })}>…and email it</Btn>}</div></section>}
      <section><h3>Café Card</h3><p className="hint">{staff ? 'For staff without a smartphone.' : 'A backup for a dead or forgotten phone.'} The person types a PIN here; it also becomes their phone PIN.</p>
        <form className="inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { setPrint(<CafeCard {...await api(`${base}/card`, { body: { pin } })} />); setPin(''); reload(); }); }}>
          <PinInput label="Card PIN" value={pin} onChange={setPin} /><button className="btn primary" disabled={a.busy || pin.length !== 4}>Issue new card</button></form>
        <Confirm label="Block card (lost)" onConfirm={() => act(`${base}/card/block`, {}, 'Card blocked.')} /></section>
    </>}
    <section><h3>Access</h3><div className="actions">
      {!staff && <Confirm label="Reset PIN" onConfirm={() => act(`/api/admin/employees/${p.id}/reset-pin`, {}, 'PIN reset. They set a new one at next use.')} />}
      {!staff && p.account_type === 'LOCAL' && <Confirm label="New temporary password" onConfirm={() => void a.run(async () => { setPassword((await api(`/api/admin/employees/${p.id}/password`, { body: {} })).password); })} />}
      <Confirm label="Sign out now" onConfirm={() => act(`/api/admin/sessions/${p.id}/revoke`, {}, 'Signed out.')} />
    </div>{password && <Notice kind="warn">New temporary password (shown once): <b className="code">{password}</b></Notice>}</section>
    <section><h3>Leaving</h3><div className="actions">
      {p.status === 'ACTIVE' ? <Confirm label="Deactivate" onConfirm={() => act(`/api/admin/employees/${p.id}/status`, { status: 'INACTIVE' }, 'Deactivated.')} />
        : <Confirm label="Reactivate" onConfirm={() => act(`/api/admin/employees/${p.id}/status`, { status: 'ACTIVE' }, 'Active again.')} />}
      {p.status !== 'ARCHIVED' && <Confirm label="Archive" onConfirm={() => act(`/api/admin/employees/${p.id}/status`, { status: 'ARCHIVED' }, 'Archived.')} />}
      <Confirm label="Delete (only if added by mistake)" onConfirm={() => void a.run(async () => { await api(`/api/admin/employees/${p.id}`, { method: 'DELETE' }); reload(); close(); })} />
    </div></section>
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    {print && <Printable onClose={() => setPrint(null)}>{print}</Printable>}
  </Panel>;
}

/** One print job for everyone, instead of sending cards one by one. */
function PrintCards() {
  const [out, setOut] = useState<{ cards: { name: string; empCode: string; svg: string }[]; skipped: { noPin: number; oldPrinted: number; blocked: number } }>();
  const [show, setShow] = useState(false);
  const a = useAction();
  return <details className="box"><summary>Café Cards for everyone</summary>
    <p className="hint">Employees can open “My Café Card” in the app themselves, so nothing has to be sent to them. Use this only for paper copies.</p>
    <Btn busy={a.busy} onClick={() => void a.run(async () => { setOut(await api('/api/admin/cards/print', { method: 'POST' })); setShow(true); })}>Prepare all cards to print</Btn>
    {out && <Notice kind="ok">{out.cards.length} cards ready. Left out: {out.skipped.noPin} with no PIN yet, {out.skipped.oldPrinted} who already have an older printed card, {out.skipped.blocked} blocked.</Notice>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
    {out && show && <Printable onClose={() => setShow(false)}><div className="card-sheet">{out.cards.map((c) => <CafeCard key={c.empCode} {...c} />)}</div></Printable>}
  </details>;
}

/** The canteen's own UPI QR goes live only after HR has checked it: it decides where employees' money goes. */
function QrApprovals() {
  const q = useLoad<{ id: string; vendor: string; upiId: string; payee: string; image: string; readFromQr: boolean; current: string | null }[]>('/api/admin/payment-qrs', { live: true });
  const a = useAction();
  const act = (id: string, decision: 'approve' | 'reject') => void a.run(async () => { await api(`/api/admin/payment-qrs/${id}/${decision}`, { method: 'POST' }); await q.reload(); });
  return <>{q.data?.map((x) => <section className="box upi" key={x.id}>
    <h2>Payment QR from {x.vendor}</h2>
    <img src={`/photos/${x.image}`} alt="UPI QR to check" />
    <p><b>{x.payee}</b><br />{x.upiId}{x.current && x.current !== x.upiId && ` (replaces ${x.current})`}</p>
    {!x.readFromQr && <Notice kind="warn">The server could not read this picture. Scan it yourself and check the UPI ID.</Notice>}
    <p className="hint">Confirm with the vendor that this is their own account before you approve.</p>
    <div className="actions"><Confirm kind="primary" label="Approve" busy={a.busy} onConfirm={() => act(x.id, 'approve')} /><Confirm label="Reject" busy={a.busy} onConfirm={() => act(x.id, 'reject')} /></div>
  </section>)}
    {a.error && <Notice kind="error">{a.error}</Notice>}</>;
}

export function Employees() {
  const [q, setQ] = useState(''), [status, setStatus] = useState('ACTIVE'), [open, setOpen] = useState<string>();
  const list = useLoad<Person[]>(`/api/admin/employees?${new URLSearchParams({ ...(q && { q }), ...(status && { status }) })}`);
  const [made, setMade] = useState<{ code: string; name: string; password: string }[]>([]);
  const reload = () => void list.reload();
  const person = list.data?.find((p) => p.id === open);
  return <><h1>Employees</h1>
    {person && <PersonPanel key={person.id} p={person} staff={false} close={() => setOpen(undefined)} reload={reload} />}
    <PrintCards />
    <details className="box"><summary>Add one employee</summary>
      <Form submit="Add employee" onSubmit={async (d) => {
        const x = await api<{ userId: string; password: string | null }>('/api/admin/employees', { body: { ...d, sodexo: !!d.sodexo } });
        if (x.password) setMade((m) => [...m, { code: x.userId, name: d.name, password: x.password! }]);
        reload();
        return x.password ? `Added. User ID ${x.userId}, temporary password ${x.password}` : 'Added. They sign in with Microsoft.';
      }}>
        <div className="two"><Field label="Name"><input name="name" required /></Field><Field label="Employee code (becomes the User ID)"><input name="userId" required /></Field>
          <Field label="Office email"><input name="email" type="email" /></Field><Field label="Designation"><input name="designation" /></Field>
          <Field label="Department"><input name="department" /></Field><Field label="Cabin"><input name="cabin" /></Field></div>
        <label className="check"><input type="checkbox" name="sodexo" /> Sodexo / Pluxee holder (tea/coffee tokens only)</label>
      </Form>
      {made.length > 0 && <Passwords list={made} />}
    </details>
    <ImportPanel url="/api/admin/employees/import" columns="Employee code, Name, Office email, Designation, Department, Cabin, Plan" reload={reload} />
    <details className="box"><summary>Mark Sodexo / Pluxee holders</summary>
      <Form submit="Update plan" onSubmit={async (d) => {
        const x = await api<{ updated: number; notFound: string[] }>('/api/admin/employees/sodexo', { body: { codes: d.codes.split(/[\s,;]+/).filter(Boolean), sodexo: d.sodexo === 'yes', applyNow: !!d.applyNow, reason: d.reason } });
        reload();
        return `Updated ${x.updated}.${x.notFound.length ? ` Not found: ${x.notFound.join(', ')}` : ''}`;
      }}>
        <Field label="Employee codes (one per line)"><textarea name="codes" rows={4} required /></Field>
        <Field label="Change to"><select name="sodexo"><option value="yes">Sodexo / Pluxee (no food tokens)</option><option value="no">Standard</option></select></Field>
        <label className="check"><input type="checkbox" name="applyNow" /> Apply this month too (only unused money changes)</label>
        <Field label="Reason (needed to apply now)"><input name="reason" /></Field>
      </Form>
    </details>
    <div className="filters"><input placeholder="Search name, code, email, department" value={q} onChange={(e) => setQ(e.target.value)} />
      <select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="ARCHIVED">Archived</option><option value="">All</option></select></div>
    <Loaded q={list}>{(rows) => <Table head={['Code', 'Name', 'Department', 'Email', 'Plan', 'PIN', '']} rows={rows.map((p) => ({ key: p.id, cells: [p.emp_code ?? '—', p.name, p.department, p.email, p.nextPlan === p.plan ? p.plan : `${p.plan} → ${p.nextPlan}`, p.hasPin ? 'Set' : 'Not set', <Btn kind="ghost" onClick={() => { setOpen(p.id); scrollTo(0, 0); }}>Manage</Btn>] }))} />}</Loaded>
  </>;
}

export function Staff() {
  const [q, setQ] = useState(''), [open, setOpen] = useState<string>();
  const list = useLoad<Person[]>(`/api/admin/staff${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  const reload = () => void list.reload();
  const person = list.data?.find((p) => p.id === open);
  return <><h1>Support staff</h1><p className="hint">Peons and other staff without Microsoft 365. They use a phone with their own PIN, or a Café Card.</p>
    {person && <PersonPanel key={person.id} p={person} staff close={() => setOpen(undefined)} reload={reload} />}
    <details className="box"><summary>Add support staff</summary>
      <Form submit="Add" onSubmit={async (d) => { const x = await api<{ id: string }>('/api/admin/staff', { body: d }); await list.reload(); setOpen(x.id); return 'Added. Now give them a phone code or a card above.'; }}>
        <div className="two"><Field label="Name"><input name="name" required /></Field><Field label="Staff code"><input name="empCode" required /></Field>
          <Field label="Mobile"><input name="mobile" inputMode="tel" /></Field><Field label="Works for (department or officer)"><input name="worksFor" /></Field>
          <Field label="Coupon plan"><select name="plan"><option>Standard</option><option>Sodexo / Pluxee</option></select></Field>
          <Field label="Language"><select name="language"><option value="mr">Marathi</option><option value="hi">Hindi</option><option value="en">English</option></select></Field>
          <Field label="Email (optional)"><input name="email" type="email" /></Field></div>
      </Form>
    </details>
    <ImportPanel url="/api/admin/staff/import" columns="Staff code, Name, Mobile, Works for, Plan, Language, Email" reload={reload} />
    <input placeholder="Search name, code or department" value={q} onChange={(e) => setQ(e.target.value)} />
    <Loaded q={list}>{(rows) => <Table head={['Code', 'Name', 'Works for', 'Plan', 'Phone', 'Card', 'Status', '']} rows={rows.map((p) => ({ key: p.id, cells: [p.emp_code, p.name, p.worksFor, p.plan, p.activated ? 'Activated' : '—', p.card ?? '—', p.status.toLowerCase(), <Btn kind="ghost" onClick={() => { setOpen(p.id); scrollTo(0, 0); }}>Manage</Btn>] }))} />}</Loaded>
  </>;
}

export function Coupons() {
  const plans = useLoad<{ period: string; next: string; plans: { id: string; name: string; people: number; now: Record<string, number>; upcoming: Record<string, number> }[] }>('/api/admin/plans');
  const release = useLoad<{ period: string; mode: string; released: boolean; record: { mode: string; released_at: string; by: string | null } | null; preview: { people: number; food: number; beverage: number } }>('/api/admin/releases');
  const a = useAction();
  const [search, setSearch] = useState(''), [who, setWho] = useState<{ id: string; name: string; emp_code: string }>();
  const people = useLoad<{ id: string; name: string; emp_code: string }[]>(search.length >= 2 && !who ? `/api/admin/employees?q=${encodeURIComponent(search)}` : null);
  const staff = useLoad<{ id: string; name: string; emp_code: string }[]>(search.length >= 2 && !who ? `/api/admin/staff?q=${encodeURIComponent(search)}` : null);
  return <><h1>Coupons</h1>
    <Loaded q={release}>{(x) => <section className="box"><h2>Release for {x.period}</h2>
      <p>Mode: <b>{x.mode === 'AUTO' ? 'Automatic on the 1st' : 'Manual'}</b> (change in Settings). {x.released ? <>Released{x.record && ` ${when(x.record.released_at)}${x.record.by ? ` by ${x.record.by}` : ''}`}.</> : 'Not released yet.'}</p>
      <p>{x.preview.people} people · food {rs(x.preview.food)} · tea/coffee {rs(x.preview.beverage)}</p>
      {!x.released && <Confirm kind="primary" label={`Release ${x.period} now`} onConfirm={() => void a.run(async () => { await api('/api/admin/releases', { method: 'POST' }); await release.reload(); return 'Released.'; })} />}
      {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    </section>}</Loaded>
    <Loaded q={plans}>{(d) => <section><h2>Coupon plans (per month)</h2>{d.plans.map((p) => <details className="box" key={p.id}>
      <summary>{p.name}: food {rs(p.now.FOOD ?? 0)}, tea/coffee {rs(p.now.BEVERAGE ?? 0)} · {p.people} people
        {(p.upcoming.FOOD !== p.now.FOOD || p.upcoming.BEVERAGE !== p.now.BEVERAGE) && ` · from ${d.next}: ${rs(p.upcoming.FOOD ?? 0)} / ${rs(p.upcoming.BEVERAGE ?? 0)}`}</summary>
      <Form submit="Change amounts" reset={false} onSubmit={async (f) => { await api(`/api/admin/plans/${p.id}/amounts`, { body: { food: r(f.food), beverage: r(f.beverage), applyNow: !!f.applyNow, reason: f.reason } }); await plans.reload(); return 'Saved.'; }}>
        <div className="two"><Field label="Food (₹)"><input name="food" type="number" min="0" defaultValue={(p.upcoming.FOOD ?? 0) / 100} required /></Field>
          <Field label="Tea/coffee (₹)"><input name="beverage" type="number" min="0" defaultValue={(p.upcoming.BEVERAGE ?? 0) / 100} required /></Field></div>
        <label className="check"><input type="checkbox" name="applyNow" /> Apply to this month too (spent money is never touched)</label>
        <Field label="Reason (needed to apply now)"><input name="reason" /></Field>
      </Form></details>)}</section>}</Loaded>
    <section className="box"><h2>Correct one wallet</h2>
      {!who ? <><Field label="Find by name or code"><input value={search} onChange={(e) => setSearch(e.target.value)} /></Field>
        <ul className="results">{[...(people.data ?? []), ...(staff.data ?? [])].slice(0, 10).map((x) => <li key={x.id}><button onClick={() => setWho(x)}>{x.name} <small>{x.emp_code}</small></button></li>)}</ul></>
        : <Form submit="Record correction" onSubmit={async (f) => { await api('/api/admin/adjustments', { body: { userId: who.id, category: f.category, amountPaise: r(f.amount), reason: f.reason } }); return 'Recorded in the ledger.'; }}>
          <p><b>{who.name}</b> <button type="button" className="link" onClick={() => setWho(undefined)}>change</button></p>
          <div className="two"><Field label="Wallet"><select name="category"><option value="FOOD">Food</option><option value="BEVERAGE">Tea / coffee</option></select></Field>
            <Field label="Amount (₹, minus to remove)"><input name="amount" type="number" step="0.5" required /></Field></div>
          <Field label="Reason"><input name="reason" minLength={3} required /></Field>
        </Form>}
    </section>
  </>;
}

type VendorRow = { id: string; name: string; contact: string | null; phone: string | null; login: string; logins: { id: string; userId: string }[] | null; loginActive: boolean; contractId: string | null; status: string | null; startsAt: string; endsAt: string; code: string | null };
const inputDate = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);
function VendorCard({ v, liveName, reload }: { v: VendorRow; liveName?: string; reload: () => void }) {
  const a = useAction();
  const [panel, setPanel] = useState<'' | 'schedule' | 'extend' | 'end'>('');
  const [poster, setPoster] = useState<any>();
  const open = useLoad<{ id: string; txn_id: string; status: string; channel: string; total_paise: number; name: string }[]>(v.contractId ? `/api/admin/contracts/${v.contractId}/open` : null);
  const act = (url: string, body: object = {}, msg = 'Done.') => void a.run(async () => { await api(url, { body }); setPanel(''); reload(); return msg; });
  const c = `/api/admin/contracts/${v.contractId}`;
  const live = v.status === 'ACTIVE' || v.status === 'CLOSING' || v.status === 'SUSPENDED';
  return <section className="box">
    <header className="counter-head"><div><h2>{v.name}</h2><p>Login {v.login}{!v.loginActive && ' (off)'}{v.contact && ` · ${v.contact} ${v.phone ?? ''}`}</p></div>{v.status ? <span className={`chip c-${v.status}`}>{v.status.toLowerCase()}</span> : <span className="chip">no contract</span>}</header>
    {v.contractId && <p>{dayText(v.startsAt.slice(0, 10))} to {dayText(v.endsAt.slice(0, 10))} {v.endsAt.slice(0, 4)} · counter code <b className="code">{v.code}</b></p>}
    {!!open.data?.length && <details><summary>{open.data.length} open orders or disputes</summary><Table head={['Transaction', 'Name', 'Type', 'Amount', 'Status']} rows={open.data.map((o) => ({ key: o.id, cells: [o.txn_id, o.name, o.channel.toLowerCase(), rs(o.total_paise), <Status s={o.status} />] }))} /></details>}
    <div className="actions">
      {!live && <Confirm kind="primary" label="Go live now" sure={liveName ? `Close ${liveName} and go live now?` : 'Go live now?'} onConfirm={() => act(`/api/admin/vendors/${v.id}/go-live`, {}, 'Live. Print the new poster.')} />}
      {!live && v.status !== 'SCHEDULED' && <Btn kind="ghost" onClick={() => setPanel(panel === 'schedule' ? '' : 'schedule')}>Schedule switch</Btn>}
      {v.contractId && <Btn kind="ghost" onClick={() => void a.run(async () => { setPoster(await api(`${c}/poster`)); })}>Print poster</Btn>}
      {live && <><Btn kind="ghost" onClick={() => setPanel(panel === 'extend' ? '' : 'extend')}>Change end date</Btn>
        <Confirm label="New QR code" sure="The old poster stops now. Sure?" onConfirm={() => act(`${c}/qr`, {}, 'New QR. Print the new poster.')} />
        {v.status === 'ACTIVE' && <Confirm label="Start closing" onConfirm={() => act(`${c}/closing`, {}, 'No new verbal requests.')} />}
        {v.status === 'SUSPENDED' ? <Confirm label="Resume" onConfirm={() => act(`${c}/resume`)} /> : <Confirm label="Suspend" onConfirm={() => act(`${c}/suspend`, {}, 'Payments paused.')} />}
        <Btn kind="danger-ghost" onClick={() => setPanel(panel === 'end' ? '' : 'end')}>End now</Btn></>}
      {v.status === 'SCHEDULED' && <Confirm label="Cancel scheduled switch" onConfirm={() => act(`${c}/cancel`)} />}
      {!v.contractId && v.login && (v.loginActive ? <Confirm label="Switch off login" onConfirm={() => act(`/api/admin/vendors/${v.id}/disable-login`)} /> : <Confirm label="Switch login back on" onConfirm={() => act(`/api/admin/vendors/${v.id}/enable-login`)} />)}
    </div>
    <details><summary>Counter logins</summary>
      <p className="hint">Give the tablet and the owner’s phone separate logins.</p>
      {v.logins?.map((l) => <div className="actions" key={l.id}><b>{l.userId}</b>
        <Confirm label="Reset password" onConfirm={() => void a.run(async () => { const x = await api<{ password: string }>(`/api/admin/vendor-logins/${l.id}/password`, { body: {} }); return `New temporary password for ${l.userId}: ${x.password} (shown only now)`; })} /></div>)}
      {v.loginActive && <Form submit="Add login" onSubmit={async (f) => { const x = await api<{ userId: string; password: string }>(`/api/admin/vendors/${v.id}/logins`, { body: f }); reload(); return `Login ${x.userId}, temporary password ${x.password} (shown only now)`; }}>
        <Field label="New login User ID"><input name="userId" required /></Field></Form>}
    </details>
    {panel === 'schedule' && <Form submit="Schedule" onSubmit={async (f) => { await api(`/api/admin/vendors/${v.id}/schedule`, { body: { startsAt: `${f.startsAt}+05:30`, endsAt: `${f.endsAt}T23:59:00+05:30` } }); setPanel(''); reload(); return 'Scheduled. Print the poster; it works from the switch time.'; }}>
      <Field label="Switch at (ideally after closing)"><input type="datetime-local" name="startsAt" min={inputDate(new Date())} required /></Field><Field label="Contract ends"><input type="date" name="endsAt" required /></Field></Form>}
    {panel === 'extend' && <Form submit="Save end date" onSubmit={async (f) => { await api(`${c}/extend`, { body: { endsAt: `${f.endsAt}T23:59:00+05:30` } }); setPanel(''); reload(); return 'Saved. The same QR keeps working.'; }}>
      <Field label="Contract ends"><input type="date" name="endsAt" defaultValue={v.endsAt.slice(0, 10)} required /></Field></Form>}
    {panel === 'end' && <Form submit="End the contract now" kind="danger" onSubmit={async (f) => { await api(`${c}/end`, { body: { reason: f.reason } }); setPanel(''); reload(); return 'Ended. Open orders refunded; requests sent to you.'; }}>
      <Field label="Reason"><input name="reason" required /></Field></Form>}
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    {poster && <Printable onClose={() => setPoster(undefined)}><Poster {...poster} /></Printable>}
  </section>;
}
export function Vendors() {
  const q = useLoad<VendorRow[]>('/api/admin/vendors');
  const [made, setMade] = useState('');
  return <><h1>Vendors and QR codes</h1>
    <QrApprovals />
    <details className="box"><summary>Add a vendor</summary>
      <Form submit="Create counter login" onSubmit={async (d) => { const x = await api<{ userId: string; password: string }>('/api/admin/caterers', { body: d }); setMade(`Counter login: ${x.userId} · temporary password: ${x.password}`); await q.reload(); }}>
        <div className="two"><Field label="Vendor name"><input name="vendor" required /></Field><Field label="Login User ID"><input name="userId" required /></Field>
          <Field label="Contact person"><input name="contact" /></Field><Field label="Phone"><input name="phone" /></Field><Field label="Email"><input name="email" type="email" /></Field></div>
      </Form></details>
    {made && <Notice kind="warn">{made} (shown only now)</Notice>}
    <Loaded q={q}>{(rows) => <>{rows.map((v) => <VendorCard key={v.id + (v.contractId ?? '')} v={v} liveName={rows.find((x) => x.status === 'ACTIVE' || x.status === 'CLOSING')?.name} reload={() => void q.reload()} />)}
      {!rows.length && <Empty>Add the caterer to start selling.</Empty>}</>}</Loaded>
  </>;
}

export function Months({ admin }: { admin: boolean }) {
  const q = useLoad<{ period: string; closed_at: string | null; locked_at: string | null; ended: boolean; open: number }[]>('/api/admin/months');
  const a = useAction();
  const act = (path: string, period: string, msg: string) => void a.run(async () => { await api(`/api/admin/${path}`, { body: { period } }); await q.reload(); return msg; });
  return <><h1>Month end</h1><p className="hint">Close after all requests and disputes are settled. Lock when the vendor agrees: unused money lapses and the figures freeze.</p>
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    <Loaded q={q}>{(rows) => <Table head={['Month', 'Open items', 'Closed', 'Locked', '']} rows={rows.map((m) => ({ key: m.period, cells: [m.period, m.open, m.closed_at ? when(m.closed_at) : '—', m.locked_at ? when(m.locked_at) : '—',
      admin && m.ended && !m.closed_at ? <Confirm label="Close month" onConfirm={() => act('month-close', m.period, 'Closed. Send the settlement to the vendor.')} />
        : admin && m.closed_at && !m.locked_at ? <Confirm label="Lock month" sure="Unused money lapses. Lock?" onConfirm={() => act('month-lock', m.period, 'Locked.')} /> : m.ended ? '' : 'In progress'] }))} />}</Loaded>
  </>;
}

const REPORTS: [string, string][] = [['employee-audit', 'Employee monthly audit'], ['vendor-settlement', 'Vendor settlement'], ['dues', 'Owed to the canteen'], ['consumption', 'Items and meals'], ['allocation', 'Allocation summary'], ['trends', 'Trends'], ['flagged', 'Flagged and refused'], ['exceptions', 'Exceptions']];
export function Reports() {
  const [name, setName] = useState('employee-audit'), [period, setPeriod] = useState(month());
  const q = useLoad<Report>(`/api/admin/reports/${name}?period=${period}`);
  return <><h1>Reports</h1>
    <div className="filters"><select aria-label="Report" value={name} onChange={(e) => setName(e.target.value)}>{REPORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <input type="month" aria-label="Month" value={period} max={month()} onChange={(e) => setPeriod(e.target.value)} /></div>
    <Downloads url={`/api/admin/reports/${name}?period=${period}`} />
    <Loaded q={q}>{(rep) => <ReportView report={rep} />}</Loaded></>;
}

type Setting = { key: string; label: string; value: any; def: any };
function SettingRow({ s, reload }: { s: Setting; reload: () => void }) {
  const [v, setV] = useState<any>(s.value);
  const a = useAction();
  const save = () => void a.run(async () => { await api('/api/admin/settings', { method: 'PUT', body: { key: s.key, value: v } }); reload(); return 'Saved.'; });
  let input;
  if (s.key === 'release_mode') input = <select value={v} onChange={(e) => setV(e.target.value)}><option value="AUTO">Automatic on the 1st</option><option value="MANUAL">HR presses Release</option></select>;
  else if (s.key === 'meal_hours') input = <span className="hours">{(['BREAKFAST', 'LUNCH', 'SNACKS'] as const).map((m) => <span key={m}>{m.toLowerCase()}
    <input type="time" aria-label={`${m} from`} value={v[m]?.[0] ?? ''} onChange={(e) => setV({ ...v, [m]: e.target.value ? [e.target.value, v[m]?.[1] ?? '23:59'] : null })} />–
    <input type="time" aria-label={`${m} to`} value={v[m]?.[1] ?? ''} onChange={(e) => setV({ ...v, [m]: e.target.value ? [v[m]?.[0] ?? '00:00', e.target.value] : null })} />
    {!v[m] && <em>any time</em>}</span>)}</span>;
  else if (s.key === 'weekly_off') input = <span className="days">{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <label key={d}><input type="checkbox" checked={v.includes(i)} onChange={(e) => setV(e.target.checked ? [...v, i] : v.filter((x: number) => x !== i))} />{d}</label>)}</span>;
  else if (typeof s.def === 'boolean') input = <input type="checkbox" checked={v} onChange={(e) => setV(e.target.checked)} />;
  else if (s.key === 'day_close_time') input = <input type="time" value={v} onChange={(e) => setV(e.target.value)} />;
  else if (s.key === 'request_max_paise') input = <span>₹<input type="number" min="1" value={v / 100} onChange={(e) => setV(r(e.target.value))} /></span>;
  else if (s.key === 'due_limit_paise') input = <span>₹<input type="number" min="0" value={v / 100} onChange={(e) => setV(r(e.target.value))} /></span>;
  else input = <input type="number" value={v} onChange={(e) => setV(Number(e.target.value))} />;
  return <li><span>{s.key === 'request_max_paise' ? 'Most per verbal request' : s.label}</span>{input}<Btn kind="ghost" busy={a.busy} onClick={save}>Save</Btn>{a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}</li>;
}
type Rule = { id?: string; measure: string; channel: string; at_least: number; action: string; active: boolean };
function RuleRow({ rule, reload }: { rule: Rule; reload: () => void }) {
  const [x, setX] = useState(rule);
  const a = useAction();
  const cups = x.measure === 'BEV_CUPS';
  return <tr><td><select aria-label="Measure" value={x.measure} onChange={(e) => setX({ ...x, measure: e.target.value })}><option value="BEV_ORDER">One payment (₹)</option><option value="BEV_30MIN">Within 30 minutes (₹)</option><option value="BEV_DAY">One day (₹)</option><option value="BEV_CUPS">Cups in one payment</option></select></td>
    <td><select aria-label="Where" value={x.channel} onChange={(e) => setX({ ...x, channel: e.target.value })}>{['ANY', 'COUNTER', 'CABIN', 'PICKUP', 'VERBAL'].map((c) => <option key={c} value={c}>{c.toLowerCase()}</option>)}</select></td>
    <td><input aria-label="At least" type="number" min="1" value={cups ? x.at_least : x.at_least / 100} onChange={(e) => setX({ ...x, at_least: cups ? Number(e.target.value) : r(e.target.value) })} /></td>
    <td><select aria-label="Action" value={x.action} onChange={(e) => setX({ ...x, action: e.target.value })}><option value="FLAG">Flag</option><option value="REVIEW">HR approval</option><option value="BLOCK">Block</option></select></td>
    <td><input aria-label="Active" type="checkbox" checked={x.active} onChange={(e) => setX({ ...x, active: e.target.checked })} /></td>
    <td><Btn kind="ghost" busy={a.busy} onClick={() => void a.run(async () => { await api('/api/admin/risk-rules', { method: 'PUT', body: { id: x.id, measure: x.measure, channel: x.channel, atLeast: x.at_least, action: x.action, active: x.active } }); reload(); return '✓'; })}>Save</Btn> {a.done}{a.error && <Notice kind="error">{a.error}</Notice>}</td></tr>;
}
export function Settings() {
  const q = useLoad<Setting[]>('/api/admin/settings');
  const rules = useLoad<Rule[]>('/api/admin/risk-rules');
  const holidays = useLoad<{ day: string; name: string }[]>('/api/admin/holidays');
  const admins = useLoad<{ id: string; name: string; userId: string; email: string | null; roles: string[]; status: string }[]>('/api/admin/admins');
  const a = useAction();
  const [adding, setAdding] = useState(false);
  return <><h1>Settings</h1><p className="hint">Changes apply at once and are written to the audit log.</p>
    <Loaded q={q}>{(list) => <ul className="settings">{list.map((s) => <SettingRow key={s.key} s={s} reload={() => void q.reload()} />)}</ul>}</Loaded>
    <h2>Unusual tea/coffee limits</h2>
    <Loaded q={rules}>{(list) => <div className="scroll"><table><thead><tr><th>Measure</th><th>Where</th><th>At least</th><th>Action</th><th>On</th><th /></tr></thead><tbody>
      {list.map((x) => <RuleRow key={x.id} rule={x} reload={() => void rules.reload()} />)}
      {adding && <RuleRow rule={{ measure: 'BEV_ORDER', channel: 'ANY', at_least: 6000, action: 'FLAG', active: true }} reload={() => { setAdding(false); void rules.reload(); }} />}
    </tbody></table></div>}</Loaded>
    <Btn kind="ghost" onClick={() => setAdding(true)}>Add a limit</Btn>
    <h2>Holidays</h2>
    <Form submit="Add holiday" onSubmit={async (d) => { await api('/api/admin/holidays', { body: d }); await holidays.reload(); }}><div className="two"><Field label="Date"><input type="date" name="day" required /></Field><Field label="Name"><input name="name" required /></Field></div></Form>
    <Loaded q={holidays}>{(list) => <Table head={['Date', 'Holiday', '']} empty="No holidays added." rows={list.map((h) => ({ key: h.day, cells: [h.day, h.name, <Confirm label="Remove" onConfirm={() => void a.run(async () => { await api(`/api/admin/holidays/${h.day}`, { method: 'DELETE' }); await holidays.reload(); })} />] }))} />}</Loaded>
    <h2>Admins and auditors</h2>
    <Form submit="Give the role" onSubmit={async (d) => { const x = await api<{ name: string }>('/api/admin/roles', { body: { ...d, grant: true } }); await admins.reload(); return `${x.name} has the role (they sign in again).`; }}>
      <div className="two"><Field label="Employee code, User ID or email"><input name="who" required /></Field><Field label="Role"><select name="role"><option value="ADMIN">Admin (HR)</option><option value="AUDITOR">Auditor (read only)</option></select></Field></div></Form>
    <Loaded q={admins}>{(list) => <Table head={['Name', 'User', 'Roles', '']} rows={list.map((x) => ({ key: x.id, cells: [x.name, x.userId ?? x.email, x.roles.join(', ').toLowerCase(), <div className="actions">{x.roles.map((role) => <Confirm key={role} label={`Remove ${role.toLowerCase()}`} onConfirm={() => void a.run(async () => { await api('/api/admin/roles', { body: { who: x.userId ?? x.email, role, grant: false } }); await admins.reload(); })} />)}</div>] }))} />}</Loaded>
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </>;
}

export function Audit() {
  const [q, setQ] = useState(''), [from, setFrom] = useState('');
  const query = new URLSearchParams({ ...(q && { q }), ...(from && { from }) }).toString();
  const rep = useLoad<Report>(`/api/admin/audit?${query}`);
  return <><h1>Audit log</h1><div className="filters"><input placeholder="Action, person or record" value={q} onChange={(e) => setQ(e.target.value)} /><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
    <Downloads url={`/api/admin/audit?${query}`} /><Loaded q={rep}>{(x) => <ReportView report={x} />}</Loaded></>;
}

export function Health() {
  const q = useLoad<Record<string, any>>('/api/admin/health', { every: 30_000 });
  const t = (v: string | null) => (v ? when(v) : 'never');
  const yes = (v: boolean) => (v ? 'Yes' : 'No');
  return <><h1>System health</h1><Loaded q={q}>{(h) => <>
    {h.mismatches.length > 0 && <Notice kind="error">{h.mismatches.length} wallet(s) do not match the ledger.</Notice>}
    <dl className="health">{[['Database', 'Connected'], ['Last balance check', t(h.lastBalanceCheck)], ['Last backup', h.backupConfigured ? t(h.lastBackup) : 'Not set up (BACKUP_DIR)'], ['Email set up', yes(h.mailConfigured)],
      ['Last email sent', t(h.lastEmail)], ['Messages waiting', h.waiting], ['Messages given up', h.gaveUp], ['Push notifications', yes(h.pushConfigured)], ['Microsoft sign-in', yes(h.microsoftSignIn)],
      ['Free disk space', `${h.diskFreeGb} GB`], ['HTTPS certificate', h.certExpires ?? 'Managed by the web server (IT)'], ['Node.js', h.node]].map(([k, v]) => <div key={k as string}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    {h.failingJobs.length > 0 && <><h2>Failing jobs</h2><Table head={['Job', 'For', 'Tries', 'Error']} rows={h.failingJobs.map((j: any) => ({ key: j.job + j.ref, cells: [j.job, j.ref, j.attempts, j.error] }))} /></>}
  </>}</Loaded></>;
}
