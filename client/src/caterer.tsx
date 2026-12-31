// The counter screens (section 16): big buttons, few words, tablet first.
import { useEffect, useRef, useState } from 'react';
import { ColourCard, Status, cardState, useNow, type Order } from './card';
import { getLang, t, type Lang } from './i18n';
import { api, ApiError, chime, clock, enableSound, go, month, newKey, rs, say, stored, useAction, useLoad, when } from './lib';
import { MenuPicker, summary, Totals, type Cart, type MenuItem } from './picker';
import { enablePush } from './employee';
import { BackupSheet, Poster, Printable } from './print';
import { Scanner } from './scan';
import { Bars, Btn, Confirm, Downloads, Empty, Field, Form, Loaded, Notice, PinInput, ReportView, Table, Tabs, type Report } from './ui';

type Screen = { code: string | null; contractStatus: string | null; orders: Order[]; queue: Order[]; requests: Order[]; menuPublished: boolean; menuDue: boolean; cardExpiryMinutes: number };
const items = (o: Order) => o.items.map((i) => `${i.proposed ?? i.qty} × ${i.name}`).join(', ');

function announce(o: Order, lang: Lang) {
  const kind = o.status === 'UNDER_REVIEW' ? 'REVIEW' : o.basket_type;
  chime(kind);
  const list = o.items.map((i) => `${i.qty} ${i.name}`).join(', ');
  const word = { en: ['Token', 'Waiting for HR. Do not serve.', 'to collect'], hi: ['टोकन', 'HR की मंज़ूरी बाकी। न दें।', 'लेना बाकी'], mr: ['टोकन', 'HR मंजुरी बाकी. देऊ नका.', 'घेणे बाकी'] }[lang];
  setTimeout(() => say(kind === 'REVIEW' ? `${word[0]} ${o.token_no}. ${word[1]}` : `${word[0]} ${o.token_no}: ${list}${o.owed ? `. ${rs(o.owed)} ${word[2]}` : ''}`, lang), 700);
}

/** The employee's own share, collected right from the order (v9). */
function Collect({ o, reload }: { o: Order; reload: () => void }) {
  const a = useAction();
  const act = (what: 'received' | 'not-received', method?: 'UPI' | 'CASH') => void a.run(async () => { await api(`/api/vendor/dues/${what}`, { body: { orderIds: [o.id], method } }); reload(); });
  if (!o.owed) return null;
  return <div className="actions">
    <b>{o.claimed ? `Says ${rs(o.owed)} paid` : `Collect ${rs(o.owed)}`}</b>
    {o.claimed
      ? <><Confirm kind="primary" label="Received" busy={a.busy} onConfirm={() => act('received')} /><Confirm label="Not received" busy={a.busy} onConfirm={() => act('not-received')} /></>
      : <><Confirm label="Got UPI" busy={a.busy} onConfirm={() => act('received', 'UPI')} /><Confirm label="Got cash" busy={a.busy} onConfirm={() => act('received', 'CASH')} /></>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </div>;
}

function Actions({ o, reload }: { o: Order; reload: () => void }) {
  const a = useAction();
  const [reason, setReason] = useState(''), [code, setCode] = useState('');
  const [more, setMore] = useState('');
  const act = (step: string, body: object = {}) => void a.run(async () => { await api(`/api/vendor/orders/${o.id}/${step}`, { body }); setMore(''); reload(); });
  const counter = o.channel === 'COUNTER';
  return <div className="actions-col">
    <Collect o={o} reload={reload} />
    {counter && o.status === 'PAID' && !o.served_at && (cardState(o, Date.now(), 1e9).kind !== 'DONE') && <div className="actions">
      <Btn className="big" busy={a.busy} onClick={() => act('served')}>Served</Btn><Btn kind="ghost" onClick={() => setMore(more ? '' : 'void')}>Void</Btn></div>}
    {o.status === 'PLACED' && <div className="actions"><Btn className="big" busy={a.busy} onClick={() => act('accept')}>Accept</Btn><Btn kind="ghost" onClick={() => setMore(more ? '' : 'reject')}>Reject</Btn></div>}
    {o.status === 'ACCEPTED' && <div className="actions"><Btn busy={a.busy} onClick={() => act('ready')}>Ready</Btn>{o.channel === 'CABIN' && <Btn kind="ghost" onClick={() => act('deliver')}>Delivered</Btn>}<Btn kind="ghost" onClick={() => setMore(more ? '' : 'reject')}>Reject</Btn></div>}
    {(o.status === 'ACCEPTED' || o.status === 'READY') && o.channel === 'PICKUP' && <form className="inline" onSubmit={(e) => { e.preventDefault(); act('deliver', { code }); setCode(''); }}>
      <input aria-label="Pickup code" placeholder="Pickup code" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required />
      <button className="btn primary" disabled={a.busy || code.length !== 4}>Hand over</button></form>}
    {o.status === 'READY' && o.channel === 'CABIN' && <div className="actions"><Btn className="big" busy={a.busy} onClick={() => act('out')}>Out for delivery</Btn><Btn kind="ghost" onClick={() => act('deliver')}>Delivered</Btn></div>}
    {o.status === 'OUT_FOR_DELIVERY' && <Btn className="big" busy={a.busy} onClick={() => act('deliver')}>Delivered</Btn>}
    {more && <form className="inline" onSubmit={(e) => { e.preventDefault(); act(more, { reason }); }}>
      <input aria-label="Reason" placeholder={more === 'void' ? 'Why cancel this payment?' : 'Reason (for example: sold out)'} value={reason} onChange={(e) => setReason(e.target.value)} required />
      <button className="btn danger" disabled={a.busy}>{more === 'void' ? 'Refund' : 'Reject'}</button></form>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </div>;
}

function RequestRow({ o, reload }: { o: Order; reload: () => void }) {
  const a = useAction();
  const act = (step: string) => void a.run(async () => { await api(`/api/vendor/requests/${o.id}/${step}`, { method: 'POST' }); reload(); });
  return <article className="queue-card">
    <header><b>{o.name}</b><Status s={o.status} /></header>
    <ul className="lines">{o.items.map((i) => <li key={i.id}><b>{i.qty} ×</b> {i.name}{i.proposed !== null && i.proposed !== i.qty && <mark> → {i.proposed}</mark>}</li>)}</ul>
    <p>{rs(o.total_paise)} · helper {o.helper_name} · {when(o.created_at)}</p>
    {o.note && <p>“{o.note}”</p>}
    {o.status === 'UNDER_REVIEW' && <Notice kind="warn">HR is checking this large order. Do not serve yet.</Notice>}
    {o.status === 'PENDING' && <><p className="hint">Waiting for {o.name}. You may serve: the money is reserved.</p><Confirm label="Cancel request" onConfirm={() => act('cancel')} busy={a.busy} /></>}
    {(o.status === 'CHANGE_PROPOSED' || o.status === 'REJECT_PROPOSED') && <div className="actions">
      <Confirm kind="primary" label={o.status === 'CHANGE_PROPOSED' ? 'Accept change' : 'Accept rejection'} onConfirm={() => act('accept')} busy={a.busy} />
      <Confirm label="Send to HR" onConfirm={() => act('escalate')} busy={a.busy} /></div>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </article>;
}

export function Live({ online }: { online: boolean }) {
  const q = useLoad<Screen>('/api/vendor/counter', { live: true, every: 5_000 });
  const [sound, setSound] = useState(false);
  const [voice, setVoice] = useState<Lang>((stored('voice') as Lang) || getLang());
  const seen = useRef<Set<string> | null>(null);
  const now = useNow(5_000);
  const push = useAction();
  useEffect(() => {
    if (!q.data) return;
    const fresh = [...q.data.orders.filter((o) => (o.status === 'PAID' || o.status === 'UNDER_REVIEW') && !o.served_at), ...q.data.queue];
    const ids = fresh.map((o) => `${o.id}:${o.status === 'UNDER_REVIEW' ? 'r' : ''}`);
    if (seen.current && sound) fresh.forEach((o, i) => { if (!seen.current!.has(ids[i])) announce(o, voice); });
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  }, [q.data]);

  return <>
    {(!online || q.error) && <div className="offline" role="alert">Offline: {t('offline')}</div>}
    <div className="counter-bar">
      {q.data && (q.data.code ? <p>Counter code <b className="code">{q.data.code}</b></p> : <Notice kind="warn">{q.data.contractStatus === 'SCHEDULED' ? 'Your contract has not started yet.' : 'Your counter is not live. Ask HR.'}</Notice>)}
      <span className="clock">{clock(now)}</span>
      <Btn kind={sound ? 'primary' : 'ghost'} onClick={() => { enableSound(); setSound(!sound); if (!sound) chime('FOOD'); }}>{sound ? 'Sound on' : 'Turn sound on'}</Btn>
      <Btn kind="ghost" busy={push.busy} onClick={() => void push.run(async () => { await enablePush(); return 'Notifications on'; })}>Notifications</Btn>
      {push.done}{push.error && <Notice kind="warn">{push.error}</Notice>}
      <select aria-label="Voice language" value={voice} onChange={(e) => { setVoice(e.target.value as Lang); stored('voice', e.target.value); }}><option value="en">English voice</option><option value="hi">हिन्दी आवाज़</option><option value="mr">मराठी आवाज</option></select>
    </div>
    <Loaded q={q}>{(d) => {
      const fresh = (o: Order) => o.status === 'UNDER_REVIEW' || (o.status === 'PAID' && !o.served_at && now - Date.parse(o.paid_at!) <= d.cardExpiryMinutes * 60_000);
      const serve = d.orders.filter(fresh), late = d.orders.filter((o) => o.status === 'PAID' && !o.served_at && !fresh(o)), done = d.orders.filter((o) => !fresh(o) && !late.includes(o));
      return <>
        {!d.menuPublished && d.menuDue && <Notice kind="warn">No menu published today. <button className="link" onClick={() => go('/menu')}>Publish today’s menu</button></Notice>}
        <section><h2>To serve ({serve.length})</h2>
          {serve.length ? <div className="grid">{serve.map((o) => <ColourCard key={o.id} o={o} minutes={d.cardExpiryMinutes}><Actions o={o} reload={() => void q.reload()} /></ColourCard>)}</div> : <Empty>No payments waiting.</Empty>}</section>
        {d.queue.length > 0 && <section><h2>Cabin and pickup ({d.queue.length})</h2><div className="grid">{d.queue.map((o) => <article key={o.id} className={`queue-card ${o.basket_type}`}>
          <header><b>#{o.token_no} {o.name}</b><Status s={o.status} /></header>
          <p>{o.channel === 'CABIN' ? `Cabin ${o.cabin}${o.floor ? `, floor ${o.floor}` : ''}` : 'Pickup'} · {o.designation}</p>
          <ul className="lines">{o.items.map((i) => <li key={i.id}><b>{i.qty} ×</b> {i.name}</li>)}</ul>
          <p>{rs(o.total_paise)} · {when(o.created_at)}</p>
          {o.status === 'UNDER_REVIEW' ? <Notice kind="warn">{t('waiting')}. {t('doNotServe')}.</Notice> : <Actions o={o} reload={() => void q.reload()} />}
        </article>)}</div></section>}
        {d.requests.length > 0 && <section><h2>Verbal requests ({d.requests.length})</h2><div className="grid">{d.requests.map((o) => <RequestRow key={o.id} o={o} reload={() => void q.reload()} />)}</div></section>}
        {late.length > 0 && <section><h2>Paid but not collected ({late.length})</h2><Notice>Check the person before serving. Void to give the money back.</Notice><div className="grid">{late.map((o) => <ColourCard key={o.id} o={o} minutes={d.cardExpiryMinutes}>
          <Confirm label="Served" sure="Serve this old payment?" onConfirm={() => void api(`/api/vendor/orders/${o.id}/served`, { method: 'POST' }).finally(() => q.reload())} />
          <Confirm label="Void and refund" onConfirm={() => void api(`/api/vendor/orders/${o.id}/void`, { body: { reason: 'Not collected' } }).finally(() => q.reload())} />
        </ColourCard>)}</div></section>}
        {done.length > 0 && <details className="done-list"><summary>Done today ({done.length})</summary><Table head={['Token', 'Name', 'Items', 'Amount', 'Status']}
          rows={done.map((o) => ({ key: o.id, cells: [o.token_no, o.name, items(o), `${rs(o.total_paise)}${o.owed ? ` · collect ${rs(o.owed)}` : ''}`, o.served_at ? 'Served' : <Status s={o.status} />] }))} /></details>}
      </>;
    }}</Loaded>
  </>;
}

const SLOTS = [['BREAKFAST', 'Breakfast'], ['LUNCH', 'Lunch'], ['SNACKS', 'Evening snacks'], ['ALL_DAY', 'All day (tea, coffee)']] as [string, string][];
type VendorItem = { id: string; name: string; category: 'FOOD' | 'BEVERAGE'; photo: string | null; default_paise: number; price_paise: number | null; available: boolean; also_in: string[] };
export function MenuToday() {
  const [slot, setSlot] = useState('ALL_DAY');
  const q = useLoad<VendorItem[]>(`/api/vendor/menu?slot=${slot}`);
  const a = useAction();
  const save = (i: VendorItem, price: string, available: boolean) => void a.run(async () => {
    await api('/api/vendor/menu', { body: { itemId: i.id, price: Number(price), available, slot } });
    await q.reload();
  });
  return <>
    <h1>Today’s menu</h1>
    <Tabs value={slot} onChange={setSlot} options={SLOTS} />
    <Btn kind="ghost" busy={a.busy} onClick={() => void a.run(async () => { const r = await api<{ copied: number }>('/api/vendor/menu/copy', { method: 'POST' }); await q.reload(); return `Copied ${r.copied} items from the last day you published.`; })}>Copy previous day</Btn>
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    <Loaded q={q}>{(list) => list.length ? <ul className="menu edit">{list.map((i) => <li key={`${slot}-${i.id}`}>
      <span className="item"><b>{i.name}</b><small>{i.category === 'FOOD' ? 'Food' : 'Tea/coffee'}{i.also_in.length > 0 && ` · also on ${i.also_in.map((s) => SLOTS.find((x) => x[0] === s)?.[1]).join(', ')}`}</small></span>
      <form className="inline" onSubmit={(e) => { e.preventDefault(); const price = new FormData(e.currentTarget).get('price') as string; save(i, price, true); }}>
        ₹<input name="price" aria-label={`Price of ${i.name}`} type="number" min="1" max="5000" step="0.5" defaultValue={(i.price_paise ?? i.default_paise) / 100} required />
        <button className={`btn ${i.available ? 'ghost' : 'primary'}`} disabled={a.busy}>{i.available ? 'Update' : 'Put on menu'}</button>
        {i.available && <Btn kind="danger-ghost" busy={a.busy} onClick={(e) => save(i, String(((i.price_paise ?? i.default_paise) / 100)), false)}>Sold out</Btn>}
      </form>
      <span className={`dot ${i.available ? 'on' : ''}`}>{i.available ? 'On menu' : 'Not on menu'}</span>
    </li>)}</ul> : <Empty>No approved items yet. Propose items first; HR approves them.</Empty>}</Loaded>
  </>;
}

type Item = { id: string; name: string; category: string; price_paise: number; pending_price_paise: number | null; photo: string | null; approval: string };
export function Items() {
  const q = useLoad<Item[]>('/api/vendor/items', { live: true });
  const a = useAction();
  return <>
    <h1>Item list</h1>
    <Form title="Propose a new item" submit="Send to HR" onSubmit={async (d) => { await api('/api/vendor/items', { body: d }); await q.reload(); return 'Sent. It can be sold after HR approves it.'; }}>
      <div className="two"><Field label="Item name"><input name="name" required maxLength={80} /></Field>
        <Field label="Type" hint="HR checks this. It cannot change later."><select name="category"><option value="FOOD">Food</option><option value="BEVERAGE">Tea / coffee</option></select></Field></div>
      <Field label="Price (₹)"><input name="price" type="number" min="1" max="5000" step="0.5" required /></Field>
    </Form>
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
    <Loaded q={q}>{(list) => <ul className="menu edit">{list.map((i) => <li key={i.id} className={i.approval === 'RETIRED' ? 'off' : ''}>
      {i.photo ? <img src={`/photos/${i.photo}`} alt="" /> : <span className={`thumb ${i.category}`} />}
      <span className="item"><b>{i.name}</b><small>{i.category === 'FOOD' ? 'Food' : 'Tea/coffee'} · {rs(i.price_paise)} · {({ PENDING: 'Waiting for HR', APPROVED: 'Approved', RETIRED: 'Retired' } as Record<string, string>)[i.approval]}{i.pending_price_paise && ` · new price ${rs(i.pending_price_paise)} waiting`}</small></span>
      {i.approval !== 'RETIRED' && <div className="actions">
        <form className="inline" onSubmit={(e) => { e.preventDefault(); const price = new FormData(e.currentTarget).get('price'); void a.run(async () => { const r = await api<{ waiting: boolean }>(`/api/vendor/items/${i.id}`, { method: 'PUT', body: { price } }); await q.reload(); return r.waiting ? 'Sent to HR.' : 'Saved.'; }); }}>
          <input name="price" type="number" min="1" max="5000" step="0.5" aria-label={`Default price of ${i.name}`} defaultValue={i.price_paise / 100} /><button className="btn ghost">Save price</button></form>
        <label className="btn ghost file">Photo<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) void a.run(async () => { await api(`/api/vendor/items/${i.id}/photo`, { raw: f }); await q.reload(); return 'Photo saved.'; }); e.target.value = ''; }} /></label>
        <Confirm label="Retire" onConfirm={() => void a.run(async () => { await api(`/api/vendor/items/${i.id}/retire`, { method: 'POST' }); await q.reload(); })} />
      </div>}
    </li>)}</ul>}</Loaded>
  </>;
}

type CardInfo = { name: string; empCode: string; items: MenuItem[] };
export function StaffCard() {
  const [card, setCard] = useState(''), [info, setInfo] = useState<CardInfo>(), [typed, setTyped] = useState('');
  const [cart, setCart] = useState<Cart>({}), [pin, setPin] = useState('');
  const [scan, setScan] = useState(0);
  const [paid, setPaid] = useState<{ order: Order; balances: { category: string; available: number }[]; seconds: number }>();
  const [left, setLeft] = useState(0);
  const [own, setOwn] = useState<number>(); // what this person must agree to pay themselves
  const [sheet, setSheet] = useState(false);
  const a = useAction();
  const key = useRef(newKey());
  const reset = () => { setCard(''); setInfo(undefined); setCart({}); setPin(''); setPaid(undefined); setTyped(''); setOwn(undefined); key.current = newKey(); };
  const lookup = (raw: string) => void a.run(async () => { const r = await api<CardInfo>('/api/vendor/card/lookup', { body: { card: raw } }); setCard(raw); setInfo(r); key.current = newKey(); });
  useEffect(() => { if (!paid?.seconds) return; setLeft(paid.seconds); const i = setInterval(() => setLeft((n) => n - 1), 1000); return () => clearInterval(i); }, [paid]);
  if (paid) return <>
    {left > 0 && paid.balances.length > 0 && <Notice kind="info">Balance for {paid.order.name}: {paid.balances.map((b) => `${b.category === 'FOOD' ? 'food' : 'tea/coffee'} ${rs(b.available)}`).join(' · ')} (hides in {left}s)</Notice>}
    <ColourCard o={paid.order}><Btn kind="ghost" onClick={() => void api(`/api/vendor/orders/${paid.order.id}/served`, { method: 'POST' }).then(reset).catch(reset)}>Served</Btn></ColourCard>
    <Btn className="wide" onClick={reset}>Next card</Btn>
  </>;
  if (!info) return <>
    <h1>Staff card</h1>
    {a.error ? <Btn className="wide" onClick={() => { a.setError(''); setTyped(''); setScan((n) => n + 1); }}>Scan again</Btn>
      : <Scanner key={scan} onResult={lookup} hint="Hold the Café Card in front of the camera." />}
    <form className="code-form" onSubmit={(e) => { e.preventDefault(); if (typed) lookup(typed); }}>
      <Field label="Or use a handheld QR scanner here"><input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" /></Field><button className="btn ghost">Find</button></form>
    {a.error && <Notice kind="error">{a.error}</Notice>}
    <Btn kind="ghost" onClick={() => setSheet(true)}>Print the “system down” sheet</Btn>
    {sheet && <Printable onClose={() => setSheet(false)}><BackupSheet /></Printable>}
  </>;
  const s = summary(info.items, cart);
  return <>
    <header className="counter-head"><div><h1>{info.name}</h1><p>{info.empCode}</p></div><Btn kind="ghost" onClick={reset}>Cancel</Btn></header>
    <MenuPicker items={info.items} cart={cart} setCart={(f) => { setCart(f); setOwn(undefined); key.current = newKey(); }} />
    {s.total > 0 && <section className="checkout"><Totals food={s.food} tea={s.tea} />
      <p className="turn">Turn the tablet to {info.name} to type the PIN</p>
      <form onSubmit={(e) => { e.preventDefault(); void a.run(async () => {
        try { setPaid(await api('/api/vendor/card/pay', { body: { card, pin, ...s.body, expectedDuePaise: own }, key: key.current })); }
        catch (e) { if ((e as ApiError).code !== 'DUE_CHANGED') throw e; setOwn((e as ApiError).detail?.due); }
        finally { setPin(''); }
      }); }}>
        {!!own && <Notice kind="warn">Tokens are not enough: {info.name} pays {rs(own)} themselves, now or later. They type the PIN again to agree.</Notice>}
        <PinInput label={t('enterPin')} value={pin} onChange={setPin} />
        <button className="btn primary wide" disabled={a.busy || pin.length !== 4}>{a.busy ? 'Paying…' : `${own ? 'Agree and order' : t('pay')} ${rs(s.total)}`}</button>
      </form>
    </section>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </>;
}

type Found = { id: string; name: string; emp_code: string; department: string | null; designation: string | null; cabin: string | null; canNotify: boolean; allowVerbal: boolean; away: boolean; listedOnly: boolean; helpers: string[] };
export function NewRequest() {
  const [q, setQ] = useState(''), [term, setTerm] = useState('');
  const [who, setWho] = useState<Found>();
  const [helper, setHelper] = useState('');
  const [cart, setCart] = useState<Cart>({});
  const [sent, setSent] = useState('');
  const key = useRef(newKey());
  const a = useAction();
  useEffect(() => { const i = setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(i); }, [q]);
  const found = useLoad<Found[]>(term.length >= 2 ? `/api/vendor/employees?q=${encodeURIComponent(term)}` : null);
  const menu = useLoad<{ items: MenuItem[] }>(who ? `/api/vendor/employees/${who.id}/menu` : null);
  const reset = () => { setWho(undefined); setHelper(''); setCart({}); setQ(''); setTerm(''); key.current = newKey(); };
  const blocked = who && (!who.canNotify ? 'cannot be told about requests (they order in person with their card)' : !who.allowVerbal ? 'does not allow orders by helpers' : who.away ? 'is marked away' : '');
  return <>
    <h1>New request (a helper orders for someone)</h1>
    {sent && <Notice kind="ok">{sent}</Notice>}
    {!who ? <>
      <Field label="Employee name or code"><input value={q} onChange={(e) => { setQ(e.target.value); setSent(''); }} autoFocus /></Field>
      {found.data && <ul className="results">{found.data.map((f) => <li key={f.id}><button onClick={() => setWho(f)}><b>{f.name}</b><small>{[f.emp_code, f.designation, f.department, f.cabin && `cabin ${f.cabin}`].filter(Boolean).join(' · ')}</small></button></li>)}
        {!found.data.length && <Empty>No active employee matches.</Empty>}</ul>}
    </> : <>
      <header className="counter-head"><div><h2>{who.name}</h2><p>{[who.emp_code, who.designation, who.department].filter(Boolean).join(' · ')}</p></div><Btn kind="ghost" onClick={reset}>Change</Btn></header>
      {blocked ? <Notice kind="warn">{who.name} {blocked}.</Notice> : <>
        <Field label="Who is collecting?" hint={who.listedOnly ? 'Only their listed helpers are accepted.' : undefined}>
          <input list="helpers" value={helper} onChange={(e) => setHelper(e.target.value)} maxLength={60} required />
          <datalist id="helpers">{who.helpers.map((h) => <option key={h} value={h} />)}</datalist></Field>
        <Loaded q={menu}>{(m) => {
          const s = summary(m.items, cart);
          return <><MenuPicker items={m.items} cart={cart} setCart={(f) => { setCart(f); key.current = newKey(); }} />
            {s.total > 0 && <section className="checkout"><Totals food={s.food} tea={s.tea} />
              <Btn className="wide" busy={a.busy} disabled={!helper.trim()} onClick={() => void a.run(async () => {
                const r = await api<Order>('/api/vendor/requests', { body: { userId: who.id, helperName: helper.trim(), ...s.body }, key: key.current });
                setSent(r.status === 'UNDER_REVIEW' ? `Sent to HR first: do not serve until approved (token ${r.token_no}).` : `Money reserved. ${who.name} has been asked. You may serve.`);
                reset();
              })}>Send request {rs(s.total)}</Btn></section>}</>;
        }}</Loaded></>}
      {a.error && <Notice kind="error">{a.error}</Notice>}
    </>}
  </>;
}

/** The caterer's own GPay / PhonePe QR, used when employees pay from their own pocket. HR approves every change. */
function PaymentQr() {
  const q = useLoad<{ id: string; upiId: string; payee: string; image: string; status: string }[]>('/api/vendor/payment-qr', { live: true });
  const a = useAction();
  const [upiId, setUpiId] = useState(''), [payee, setPayee] = useState('');
  return <section className="box upi">
    <h2>Your GPay / PhonePe QR</h2>
    <p className="hint">Upload the QR picture (a screenshot is fine). HR checks it, then employees see it.</p>
    <Loaded q={q}>{(list) => <>{list.map((x) => <div key={x.id}><img src={`/photos/${x.image}`} alt="UPI QR" /><p><b>{x.status === 'APPROVED' ? 'In use' : 'Waiting for HR'}</b><br />{x.payee} · {x.upiId}</p></div>)}</>}</Loaded>
    <details><summary>Picture not read? Type the UPI ID too</summary>
      <div className="two"><Field label="UPI ID"><input value={upiId} onChange={(e) => setUpiId(e.target.value.trim())} /></Field><Field label="Name shown in UPI"><input value={payee} onChange={(e) => setPayee(e.target.value)} maxLength={60} /></Field></div></details>
    <label className="btn primary file">Upload QR picture<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) void a.run(async () => { const r = await api<{ upiId: string }>(`/api/vendor/payment-qr?${new URLSearchParams({ upiId, payee })}`, { raw: f }); await q.reload(); return `Sent to HR: ${r.upiId}`; }); e.target.value = ''; }} /></label>
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
  </section>;
}

type DueRow = { id: string; when: string; user_id: string; name: string; emp_code: string | null; department: string | null; cabin: string | null; items: string; owed: number; to_return: number; claimed: boolean; claim: number | null; ref: string | null };
/** Money to collect from employees, order by order, with the Excel / PDF list (v9). */
export function Dues() {
  const [period, setPeriod] = useState('');
  const url = `/api/vendor/dues${period ? `?month=${period}` : ''}`;
  const q = useLoad<DueRow[]>(url, { live: true });
  return <>
    <h1>Money to collect</h1>
    <div className="filters"><input type="month" aria-label="Month" value={period} max={month()} onChange={(e) => setPeriod(e.target.value)} />
      <Btn kind={period ? 'ghost' : 'primary'} onClick={() => setPeriod('')}>All unpaid</Btn></div>
    <Downloads url={url} />
    <Loaded q={q}>{(rows) => {
      const people = [...new Set(rows.map((r) => r.user_id))].map((u) => rows.filter((r) => r.user_id === u));
      const total = rows.reduce((n, r) => n + r.owed, 0);
      return people.length ? <><p>{people.length} {people.length === 1 ? 'person' : 'people'} · <b>{rs(total)}</b></p>{people.map((list) => <PersonDues key={list[0].user_id} rows={list} reload={() => void q.reload()} />)}</> : <Empty>Nothing to collect.</Empty>;
    }}</Loaded>
  </>;
}
function PersonDues({ rows, reload }: { rows: DueRow[]; reload: () => void }) {
  const p = rows[0];
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const a = useAction();
  const picked = rows.filter((r) => !skip[r.id]);
  const owing = picked.filter((r) => r.owed > 0), claims = picked.filter((r) => r.claimed), back = picked.filter((r) => r.to_return > 0);
  const unclaimed = owing.filter((r) => !r.claimed);
  const sum = (list: DueRow[], k: 'owed' | 'to_return' | 'claim' = 'owed') => list.reduce((n, r) => n + (r[k] ?? 0), 0);
  const act = (what: string, list: DueRow[], method?: 'UPI' | 'CASH') => void a.run(async () => { await api(`/api/vendor/dues/${what}`, { body: { orderIds: list.map((r) => r.id), method } }); setSkip({}); reload(); });
  return <section className="box">
    <header className="counter-head"><div><h2>{p.name}</h2><p>{[p.emp_code, p.department, p.cabin && `cabin ${p.cabin}`].filter(Boolean).join(' · ')}</p></div><h2>{rs(sum(rows))}</h2></header>
    <ul className="dues">{rows.map((r) => <li key={r.id}><label>
      <input type="checkbox" checked={!skip[r.id]} onChange={(e) => setSkip({ ...skip, [r.id]: !e.target.checked })} />
      <span>{r.items}<small>{r.when}{r.claimed && ` · says paid${r.ref ? `, ref ${r.ref}` : ''}`}{r.claimed && !r.owed && ' · order cancelled: if the money came, mark it received, then return it'}{r.to_return > 0 && ' · cancelled after payment: return the money'}</small></span>
      <b>{rs(r.owed || r.to_return || (r.claim ?? 0))}</b></label></li>)}</ul>
    <div className="actions">
      {claims.length > 0 && <><Confirm kind="primary" label={`Received ${rs(sum(claims, 'claim'))} by UPI`} busy={a.busy} onConfirm={() => act('received', claims)} /><Confirm label="Not received" busy={a.busy} onConfirm={() => act('not-received', claims)} /></>}
      {unclaimed.length > 0 && <><Confirm label={`Got ${rs(sum(owing))} cash`} busy={a.busy} onConfirm={() => act('received', owing, 'CASH')} /><Confirm label={`Got ${rs(sum(owing))} UPI`} busy={a.busy} onConfirm={() => act('received', owing, 'UPI')} /></>}
      {back.length > 0 && <Confirm label={`Returned ${rs(sum(back, 'to_return'))}`} busy={a.busy} onConfirm={() => act('returned', back)} />}
    </div>
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </section>;
}

export function MyQr() {
  const q = useLoad<{ code: string | null; vendor: string; canteen: string; svg: string; url: string }>('/api/vendor/qr');
  const [print, setPrint] = useState(false);
  return <><Loaded q={q}>{(d) => d.code ? <>
    <div className="my-qr"><h1>Scan to pay</h1><div className="qr" dangerouslySetInnerHTML={{ __html: d.svg }} /><p className="code">{d.code}</p><p>{d.vendor}</p></div>
    {d.url.includes('localhost') && <Notice kind="warn">This QR points to “localhost”: phones cannot open it. Set APP_BASE_URL in .env.</Notice>}
    <div className="actions"><Btn onClick={() => void document.querySelector('.my-qr')?.requestFullscreen?.()}>Full screen</Btn><Btn kind="ghost" onClick={() => setPrint(true)}>Print A4 poster</Btn></div>
    {print && <Printable onClose={() => setPrint(false)}><Poster {...d} code={d.code} /></Printable>}
  </> : <Notice kind="warn">Your counter is not live.</Notice>}</Loaded>
    <PaymentQr /></>;
}

export function History() {
  const [f, setF] = useState({ from: `${month()}-01`, to: '', q: '', status: '', channel: '' });
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const list = useLoad<Report>(`/api/vendor/history?${query}`);
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return <>
    <h1>History</h1>
    <div className="filters"><input type="date" aria-label="From" value={f.from} onChange={set('from')} /><input type="date" aria-label="To" value={f.to} onChange={set('to')} />
      <input placeholder="Name, code, item, amount or transaction" value={f.q} onChange={set('q')} />
      <select aria-label="Type" value={f.channel} onChange={set('channel')}><option value="">All types</option><option value="COUNTER">Counter</option><option value="CABIN">Cabin</option><option value="PICKUP">Pickup</option><option value="VERBAL">Verbal</option></select>
      <select aria-label="Status" value={f.status} onChange={set('status')}><option value="">All statuses</option>{['PAID', 'PLACED', 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED', 'PENDING', 'APPROVED', 'AUTO_APPROVED', 'CANCELLED', 'REJECTED', 'REFUNDED', 'DISPUTED'].map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ').toLowerCase()}</option>)}</select></div>
    <Downloads url={`/api/vendor/history?${query}`} />
    <Loaded q={list}>{(r) => <ReportView report={r} />}</Loaded>
  </>;
}

type Dash = { sales: { today: number; week: number; month: number }; items: { label: string; value: number }[]; split: { label: string; value: number }[]; hours: { label: string; value: number }[]; daily: { label: string; value: number }[]; weekdays: { label: string; value: number }[]; open: { requests: number; disputes: number } };
export function VendorDashboard() {
  const q = useLoad<Dash>('/api/vendor/dashboard');
  return <><h1>Sales</h1><Loaded q={q}>{(d) => <>
    <div className="stats">{([['Today', d.sales.today], ['Last 7 days', d.sales.week], ['This month', d.sales.month]] as [string, number][]).map(([k, v]) => <div key={k}><small>{k}</small><b>{rs(v)}</b></div>)}
      <div><small>Open requests</small><b>{d.open.requests}</b></div><div><small>Disputes</small><b>{d.open.disputes}</b></div></div>
    <div className="charts"><section><h2>Top items this month</h2><Bars data={d.items} /></section><section><h2>Food and tea/coffee</h2><Bars data={d.split} money /></section>
      <section><h2>Last 14 days</h2><Bars data={d.daily} money /></section><section><h2>Peak hours (30 days)</h2><Bars data={d.hours.map((h) => ({ ...h, label: `${h.label}:00` }))} /></section>
      <section><h2>Average orders by weekday</h2><Bars data={d.weekdays} /></section></div>
  </>}</Loaded></>;
}

export function Settlement() {
  const [period, setPeriod] = useState(month());
  const q = useLoad<Report>(`/api/vendor/settlement?period=${period}`);
  return <><h1>Settlement</h1><input type="month" aria-label="Month" value={period} max={month()} onChange={(e) => setPeriod(e.target.value)} />
    <Downloads url={`/api/vendor/settlement?period=${period}`} />
    <Loaded q={q}>{(r) => <ReportView report={r} />}</Loaded></>;
}
