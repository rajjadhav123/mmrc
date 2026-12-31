import { useEffect, useMemo, useState } from 'react';
import { ColourCard, Status, Track, type Order } from './card';
import { LangPicker, ChangePassword } from './auth';
import { t, errorText } from './i18n';
import { api, ApiError, dayText, go, month, newKey, rs, stored, useAction, useLoad, useRoute, when } from './lib';
import { MenuPicker, shareOf, Split, summary, Totals, type Cart, type MenuItem } from './picker';
import { Scanner } from './scan';
import { Btn, Confirm, Empty, Field, Form, Icon, Loaded, Notice, PinInput, Tabs } from './ui';

export type Me = { id: string; name: string; roles: string[]; mustChange: boolean; hasPin: boolean; hasPassword: boolean; supportStaff: boolean;
  accountType: string; language: string; empCode: string | null; cabin: string | null; floor: string | null; method: string; freshSignIn: boolean; vendor?: string; cardMinutes: number };
type Wallets = { period: string; resetOn: string; daysLeft: number; released: boolean; outstanding: number; waiting: number; plan: string[]; wallets: { category: 'FOOD' | 'BEVERAGE'; available: number; reserved: number; allocated: number }[] };
type Menu = { code: string; vendor: string; canteen: string; items: MenuItem[] };

function WalletCards({ w }: { w: Wallets }) {
  const usedUp = w.released && !w.wallets.some((x) => x.available > 0);
  return <>
    {!w.released && <Notice kind="warn">This month’s tokens are not released yet.</Notice>}
    <div className="wallets">{(['FOOD', 'BEVERAGE'] as const).map((c) => {
      const x = w.wallets.find((y) => y.category === c);
      if (!x && !w.plan.includes(c)) return null;
      return <section key={c} className={`wallet ${c}`}>
        <h2><Icon name={c === 'FOOD' ? 'food' : 'tea'} />{t(c === 'FOOD' ? 'food' : 'tea')}</h2>
        <p className="big">{rs(x?.available ?? 0)}</p>
        <p className="small">{x?.reserved ? `${rs(x.reserved)} ${t('onHold')}` : `of ${rs(x?.allocated ?? 0)}`}</p>
      </section>;
    })}
      {(w.outstanding > 0 || usedUp) && <button type="button" className="wallet OWN" onClick={() => go('/dues')}>
        <h2><Icon name="wait" />{t('outstanding')}</h2>
        <p className="big">{rs(w.outstanding)}</p>
        <p className="small">{w.waiting ? t('waitingFor', { n: rs(w.waiting) }) : t('payCanteen')}</p>
      </button>}
    </div>
    {usedUp && <p className="hint">{t('usedUp')}</p>}
    <p className="hint">{t('newTokens')} {dayText(w.resetOn)} · {w.daysLeft} {t('daysLeft')}</p>
  </>;
}

export function Home({ me }: { me: Me }) {
  const wallets = useLoad<Wallets>('/api/wallets', { live: true });
  const latest = useLoad<Order | null>('/api/orders/latest', { live: true, every: 10_000 });
  const requests = useLoad<Order[]>('/api/requests', { live: true, every: 30_000 });
  const open = useLoad<Order[]>('/api/orders?open=1', { live: true, every: 30_000 });
  const ahead = (open.data ?? []).filter((o) => o.channel !== 'COUNTER');
  const [ask, setAsk] = useState(() => 'Notification' in window && 'PushManager' in window && Notification.permission === 'default' && !stored('push-asked'));
  const push = useAction();
  return <>
    <p className="greeting">{me.name}</p>
    {ask && <div className="box"><p>{t('notifications')}: know at once when a helper orders in your name.</p><div className="actions">
      <Btn busy={push.busy} onClick={() => void push.run(async () => { await enablePush(); setAsk(false); })}>{t('notifications')}</Btn>
      <Btn kind="ghost" onClick={() => { stored('push-asked', '1'); setAsk(false); }}>Not now</Btn></div>
      {push.error && <Notice kind="warn">{push.error}</Notice>}</div>}
    {!!requests.data?.length && <button className="alert-row" onClick={() => go('/requests')}><Icon name="bell" />{requests.data.length} {t('requests').toLowerCase()} waiting</button>}
    <Loaded q={wallets}>{(w) => <WalletCards w={w} />}</Loaded>
    <Btn className="wide hero" onClick={() => go('/pay')}><Icon name="scan" />{t('scanPay')}</Btn>
    <Btn kind="ghost" className="wide" onClick={() => go('/order')}>{t('orderAhead')}</Btn>
    <Btn kind="ghost" className="wide" onClick={() => go('/mycard')}>{t('myCard')}</Btn>
    {latest.data && <ColourCard o={latest.data} />}
    {ahead.map((o) => <button key={o.id} className="row-card" onClick={() => go('/orders')}>
      <span><b>{o.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}</b><small>{o.channel === 'PICKUP' ? `Pickup code ${o.pickup_code}` : `To cabin ${o.cabin}`}</small></span><Status s={o.status} />
      <Track o={o} />
    </button>)}
  </>;
}

/** PIN entry and the payment itself. The same key is reused on retry, so it can never charge twice. `own` is what the person agrees to pay themselves. */
function PayButton({ body, keyFor, onPaid, onStale, label, extra, own = 0 }: { body: object; keyFor: string; onPaid: (o: Order) => void; onStale: () => void; label: string; extra?: object; own?: number }) {
  const [pin, setPin] = useState('');
  const [told, setTold] = useState<number>(); // the server's figure, if the balance changed under us
  useEffect(() => setTold(undefined), [keyFor]);
  const a = useAction();
  const key = useMemo(newKey, [keyFor]);
  const pay = () => a.run(async () => {
    try { onPaid(await api<Order>('/api/orders', { body: { ...body, ...extra, pin, expectedDuePaise: told ?? own }, key })); }
    catch (e) {
      setPin('');
      const code = (e as ApiError).code;
      if (code === 'OFFLINE') { // did it go through? ask before saying anything
        const done = await api<Order>(`/api/orders/by-key/${key}`).catch(() => null);
        if (done) return onPaid(done);
        throw new Error('No connection. Nothing is charged twice: tap Pay again when the network is back.');
      }
      if (code === 'DUE_CHANGED') setTold((e as ApiError).detail?.due);
      if (['PRICE_CHANGED', 'ITEM_GONE', 'NOT_SERVING', 'CATEGORY_MISMATCH'].includes(code)) onStale();
      throw e;
    }
  });
  return <form className="pay-box" onSubmit={(e) => { e.preventDefault(); if (pin.length === 4) void pay(); }}>
    <PinInput label={t('enterPin')} value={pin} onChange={setPin} />
    <button className="btn primary wide" disabled={a.busy || pin.length !== 4}>{a.busy ? 'Paying…' : label}</button>
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </form>;
}

/** After an order with an own share: pay now, or leave it for later. */
const After = ({ o, next }: { o: Order; next: () => void }) => o.owed
  ? <div className="actions"><Btn className="big" onClick={() => go('/dues')}>{t('payNow')} · {rs(o.owed)}</Btn><Btn kind="ghost" onClick={next}>{t('payLater')}</Btn></div>
  : <Btn className="wide" onClick={next}>{t('done')}</Btn>;

export function Pay() {
  const { query } = useRoute();
  const wallets = useLoad<Wallets>('/api/wallets', { live: true });
  const [menu, setMenu] = useState<Menu>();
  const [by, setBy] = useState<{ qr?: string; code?: string }>(query.get('q') ? { qr: query.get('q')! } : {});
  const [cart, setCart] = useState<Cart>({});
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [paid, setPaid] = useState<Order>();
  const [reload, setReload] = useState(0);
  const [scan, setScan] = useState(0);
  const last = useLoad<Order[]>('/api/orders?channel=COUNTER');
  useEffect(() => {
    if (!by.qr && !by.code) return;
    setError('');
    api<Menu>(by.qr ? `/api/qr/${encodeURIComponent(by.qr)}` : `/api/counters/${encodeURIComponent(by.code!)}`)
      .then(setMenu).catch((e) => { setError(errorText(e)); setMenu(undefined); setBy({}); });
  }, [by, reload]);

  const scanned = (text: string) => {
    let token = '';
    try { token = new URL(text).searchParams.get('q') ?? ''; } catch { /* not a link */ }
    if (token) setBy({ qr: token });
    else if (/^[A-Z2-9]{6}$/i.test(text)) setBy({ code: text });
    else setError('That is not a canteen QR code.');
  };
  if (paid) return <><ColourCard o={paid} /><After o={paid} next={() => go('/')} /></>;
  if (!menu) return <>
    <h1>{t('scanTitle')}</h1>
    {error && <Notice kind="error">{error}</Notice>}
    {!by.qr && !by.code && (error
      ? <Btn className="wide" onClick={() => { setError(''); setScan((n) => n + 1); }}><Icon name="scan" />Scan again</Btn>
      : <Scanner key={scan} onResult={scanned} />)}
    <form className="code-form" onSubmit={(e) => { e.preventDefault(); if (code.trim()) setBy({ code: code.trim() }); }}>
      <Field label={t('typeCode')}><input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={6} autoCapitalize="characters" /></Field>
      <button className="btn ghost">{t('continue')}</button>
    </form>
  </>;

  const s = summary(menu.items, cart);
  const own = wallets.data?.released ? shareOf(s.food, s.tea, wallets.data.wallets).own : 0;
  const previous = last.data?.find((o) => o.status === 'PAID');
  const repeatable = previous?.items.every((i) => menu.items.some((m) => m.id === i.itemId && m.eligible));
  return <>
    <header className="counter-head"><div><h1>{menu.vendor}</h1><p>{menu.canteen}</p></div><Btn kind="ghost" onClick={() => go('/')}>{t('back')}</Btn></header>
    {previous && repeatable && !s.total && <Btn kind="ghost" className="wide" onClick={() => setCart(Object.fromEntries(previous.items.map((i) => [i.itemId, i.qty])))}>
      {t('repeat')}: {previous.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}</Btn>}
    <MenuPicker items={menu.items} cart={cart} setCart={setCart} />
    {s.total > 0 && <section className="checkout">
      <Totals food={s.food} tea={s.tea} />
      {wallets.data?.released && <Split food={s.food} tea={s.tea} wallets={wallets.data.wallets} />}
      <PayButton own={own} label={`${t(own ? 'order' : 'pay')} ${rs(s.total)}`} keyFor={JSON.stringify(cart) + menu.code} extra={by.qr ? { qr: by.qr } : { code: menu.code }}
        body={{ channel: 'COUNTER', ...s.body }} onPaid={setPaid} onStale={() => setReload((n) => n + 1)} />
    </section>}
  </>;
}

export function OrderAhead({ me }: { me: Me }) {
  const menu = useLoad<Menu>('/api/menu/today');
  const [cart, setCart] = useState<Cart>({});
  const [channel, setChannel] = useState<'CABIN' | 'PICKUP'>('CABIN');
  const [cabin, setCabin] = useState(me.cabin ?? ''), [floor, setFloor] = useState(me.floor ?? '');
  const [done, setDone] = useState<Order>();
  const wallets = useLoad<Wallets>('/api/wallets', { live: true });
  if (done) return <section className="success">
    <Icon name={done.status === 'UNDER_REVIEW' ? 'wait' : 'ok'} />
    <h1>{done.status === 'UNDER_REVIEW' ? t('waiting') : 'Order placed'}</h1>
    {done.status === 'UNDER_REVIEW' && <p>Large tea/coffee orders wait for HR. You will be told.</p>}
    {done.pickup_code && <><p>Give this pickup code to the person collecting:</p><p className="pickup">{done.pickup_code}</p></>}
    <p>{done.items.map((i) => `${i.qty} × ${i.name}`).join(', ')} · {rs(done.total_paise)}</p>
    {!!done.owed && <p className="own">{t('toPay', { n: rs(done.owed) })}</p>}
    <After o={done} next={() => go('/orders')} />
  </section>;
  return <Loaded q={menu}>{(m) => {
    const s = summary(m.items, cart);
    const own = wallets.data?.released ? shareOf(s.food, s.tea, wallets.data.wallets).own : 0;
    return <>
      <h1>{t('orderAhead')}</h1><p className="hint">{m.vendor} · {m.canteen}</p>
      <MenuPicker items={m.items} cart={cart} setCart={setCart} />
      {s.total > 0 && <section className="checkout">
        <Totals food={s.food} tea={s.tea} />
        {wallets.data?.released && <Split food={s.food} tea={s.tea} wallets={wallets.data.wallets} />}
        <Tabs value={channel} onChange={setChannel} options={[['CABIN', 'Deliver to my cabin'], ['PICKUP', 'Someone will collect']]} />
        {channel === 'CABIN' && <div className="two"><Field label={t('cabin')}><input value={cabin} onChange={(e) => setCabin(e.target.value)} maxLength={40} required /></Field>
          <Field label="Floor"><input value={floor} onChange={(e) => setFloor(e.target.value)} maxLength={40} /></Field></div>}
        {channel === 'CABIN' && !cabin.trim() ? <Notice>Enter your cabin number to continue.</Notice> :
          <PayButton own={own} label={`${t(own ? 'order' : 'pay')} ${rs(s.total)}`} keyFor={JSON.stringify(cart) + channel} onPaid={setDone} onStale={() => void menu.reload()}
            body={{ channel, ...s.body, ...(channel === 'CABIN' ? { cabin, floor } : {}) }} />}
      </section>}
    </>;
  }}</Loaded>;
}

function Receipt({ o, reload }: { o: Order; reload: () => void }) {
  const a = useAction();
  const [reason, setReason] = useState('');
  const taken = -(o.money ?? []).reduce((n, m) => n + m.paise, 0);
  const canDispute = !o.dispute && (o.status === 'AUTO_APPROVED' || (o.status === 'DELIVERED' && o.channel !== 'COUNTER'));
  const moving = (o.channel === 'CABIN' || o.channel === 'PICKUP') && ['PLACED', 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY'].includes(o.status);
  return <details className="receipt" open={moving || undefined}>
    <summary><span><b>{o.items.map((i) => `${i.proposed ?? i.qty} × ${i.name}`).join(', ')}</b><small>{when(o.created_at)} · {o.vendor}</small></span>
      <span className="right"><b>{rs(o.status === 'PENDING' || o.status === 'UNDER_REVIEW' ? o.total_paise : taken + (o.pays ?? 0))}</b><Status s={o.status} />{!!o.owed && <span className="chip due">{rs(o.owed)} due</span>}</span></summary>
    <Track o={o} />
    <dl>
      <div><dt>Transaction</dt><dd>{o.txn_id}</dd></div>
      <div><dt>{t('token')}</dt><dd>{o.token_no}</dd></div>
      <div><dt>Counter</dt><dd>{o.vendor}, {o.canteen}</dd></div>
      {(taken > 0 || !!o.pays) && <div><dt>Approved by</dt><dd>{o.status === 'AUTO_APPROVED' ? 'Automatically (no answer)' : o.method === 'CARD' ? 'Café Card PIN' : o.channel !== 'VERBAL' ? 'Your PIN' : o.decision ? 'HR' : o.items.some((i) => i.proposed !== null) ? 'The canteen accepted your change' : 'Your PIN'}</dd></div>}
      <div><dt>Type</dt><dd>{({ COUNTER: o.method === 'CARD' ? 'Café Card at counter' : 'Counter', CABIN: `Cabin ${o.cabin ?? ''}`, PICKUP: 'Pickup', VERBAL: `Collected by ${o.helper_name}` } as Record<string, string>)[o.channel]}</dd></div>
      {o.items.map((i) => <div key={i.id}><dt>{i.qty} × {i.name}{i.proposed !== null && ` → ${i.proposed}`}</dt><dd>{rs(i.price * i.qty)}</dd></div>)}
      {(o.money ?? []).map((m, n) => <div key={n}><dt>{m.category === 'FOOD' ? t('food') : t('tea')} {m.type.toLowerCase()}</dt><dd>{rs(Math.abs(m.paise))} · {t('balance').toLowerCase()} {rs(m.after)}</dd></div>)}
      {!!o.pays && <div><dt>You pay the canteen</dt><dd>{rs(o.pays)} · {!o.owed ? 'paid' : o.claimed ? 'canteen is checking' : 'not paid yet'}</dd></div>}
      {!!o.to_return && <div><dt>Canteen has to return</dt><dd>{rs(o.to_return)}</dd></div>}
      {o.note && <div><dt>Note</dt><dd>{o.note}</dd></div>}
      {o.dispute && <div><dt>Report</dt><dd>{o.dispute === 'OPEN' ? 'HR is deciding' : o.decision}</dd></div>}
      {o.pickup_code && ['PLACED', 'ACCEPTED', 'READY'].includes(o.status) && <div><dt>Pickup code</dt><dd className="pickup">{o.pickup_code}</dd></div>}
    </dl>
    {!!o.owed && !o.claimed && <Btn onClick={() => go('/dues')}>{t('payNow')}</Btn>}
    {o.status === 'PLACED' && <Confirm label="Cancel order" busy={a.busy} onConfirm={() => void a.run(async () => { await api(`/api/orders/${o.id}/cancel`, { method: 'POST' }); reload(); })} />}
    {canDispute && <form className="inline" onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await api(`/api/orders/${o.id}/dispute`, { body: { reason } }); reload(); return 'Sent to HR.'; }); }}>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={o.status === 'DELIVERED' ? 'Not received? Tell HR what happened' : 'Why is this wrong?'} minLength={3} required />
      <button className="btn ghost">Report to HR</button></form>}
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
  </details>;
}

export function Orders() {
  const [period, setPeriod] = useState(month());
  const [category, setCategory] = useState(''), [channel, setChannel] = useState('');
  const q = new URLSearchParams(Object.entries({ period, category, channel }).filter(([, v]) => v));
  const list = useLoad<Order[]>(`/api/orders?${q}`, { live: true });
  return <>
    <h1>{t('orders')}</h1>
    <div className="filters">
      <input type="month" aria-label="Month" value={period} max={month()} onChange={(e) => setPeriod(e.target.value)} />
      <select aria-label="Wallet" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Both wallets</option><option value="FOOD">{t('food')}</option><option value="BEVERAGE">{t('tea')}</option></select>
      <select aria-label="Type" value={channel} onChange={(e) => setChannel(e.target.value)}><option value="">All types</option><option value="COUNTER">Counter</option><option value="CABIN">Cabin</option><option value="PICKUP">Pickup</option><option value="VERBAL">By helper</option><option value="REFUND">Refunds</option></select>
    </div>
    <p className="downloads">Statement: <a href={`/api/statement?period=${period}&format=pdf`} download>PDF</a> <a href={`/api/statement?period=${period}&format=xlsx`} download>Excel</a></p>
    <Loaded q={list}>{(orders) => orders.length ? <>{orders.map((o) => <Receipt key={o.id} o={o} reload={() => void list.reload()} />)}</> : <Empty>No orders match.</Empty>}</Loaded>
  </>;
}

function RequestCard({ o, reload }: { o: Order; reload: () => void }) {
  const [mode, setMode] = useState<'' | 'approve' | 'change' | 'reject'>('');
  const [pin, setPin] = useState(''), [reason, setReason] = useState('');
  const [qty, setQty] = useState<Record<string, number>>(Object.fromEntries(o.items.map((i) => [i.id, i.qty])));
  const a = useAction();
  const send = (path: string, body: object) => void a.run(async () => { await api(`/api/requests/${o.id}/${path}`, { body }); setPin(''); reload(); });
  const newTotal = o.items.reduce((n, i) => n + i.price * qty[i.id], 0);
  return <section className="request">
    <header><div><b>{rs(o.total_paise)}</b><small>{when(o.created_at)} · {o.vendor} · collected by {o.helper_name}</small></div><Status s={o.status} /></header>
    <ul className="lines">{o.items.map((i) => <li key={i.id}><b>{i.proposed ?? i.qty} ×</b> {i.name} <small>{rs(i.price)}</small>
      {mode === 'change' && <span className="stepper">
        <button type="button" onClick={() => setQty({ ...qty, [i.id]: Math.max(0, qty[i.id] - 1) })} aria-label={`Less ${i.name}`}>−</button><output>{qty[i.id]}</output>
        <button type="button" onClick={() => setQty({ ...qty, [i.id]: Math.min(i.qty, qty[i.id] + 1) })} aria-label={`More ${i.name}`}>+</button></span>}
    </li>)}</ul>
    {o.status === 'PENDING' ? <>
      {!mode && <div className="actions"><Btn onClick={() => setMode('approve')}>Approve</Btn><Btn kind="ghost" onClick={() => setMode('change')}>Change</Btn><Btn kind="danger-ghost" onClick={() => setMode('reject')}>Reject</Btn></div>}
      {mode === 'approve' && <form onSubmit={(e) => { e.preventDefault(); send('approve', { pin }); }}><PinInput label={t('enterPin')} value={pin} onChange={setPin} auto />
        <button className="btn primary wide" disabled={a.busy || pin.length !== 4}>Approve {rs(o.total_paise)}</button></form>}
      {mode === 'change' && <><p>New total: <b>{rs(newTotal)}</b></p><Btn className="wide" busy={a.busy} onClick={() => send('change', { lines: o.items.map((i) => ({ id: i.id, qty: qty[i.id] })) })}>Send change to the canteen</Btn></>}
      {mode === 'reject' && <><input placeholder="Reason (for example: I did not order)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <Btn kind="danger" className="wide" busy={a.busy} onClick={() => send('reject', { reason })}>Reject</Btn></>}
      {mode && <Btn kind="ghost" onClick={() => setMode('')}>{t('back')}</Btn>}
    </> : <p className="hint">{o.status === 'DISPUTED' ? 'HR will decide. The money stays on hold.' : o.status === 'UNDER_REVIEW' ? 'Waiting for HR to check a large tea/coffee order.' : 'Waiting for the canteen to answer. The money stays on hold.'}</p>}
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </section>;
}
export function Requests() {
  const list = useLoad<Order[]>('/api/requests', { live: true, every: 20_000 });
  return <><h1>{t('requests')}</h1>
    <Loaded q={list}>{(rs_) => rs_.length ? <>{rs_.map((o) => <RequestCard key={o.id} o={o} reload={() => void list.reload()} />)}</> : <Empty>No orders are waiting for your answer.</Empty>}</Loaded></>;
}

export async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser cannot show notifications. On iPhone, first add the app to the home screen.');
  const { key } = await api<{ key: string | null }>('/api/push/key');
  if (!key) throw new Error('Notifications are not set up on the server yet.');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications were not allowed.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '='));
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
  await api('/api/push/subscribe', { body: sub.toJSON() });
}

export function Profile({ me, refresh, signOut }: { me: Me; refresh: () => void; signOut: () => void }) {
  const p = useLoad<Record<string, any>>('/api/me/profile');
  const helpers = useLoad<{ name: string; empCode: string | null }[]>('/api/me/helpers');
  const push = useAction();
  const [current, setCurrent] = useState(''), [pin, setPin] = useState(''), [again, setAgain] = useState('');
  const canReset = me.freshSignIn && me.method !== 'ACTIVATION';
  return <>
    <h1>{t('profile')}</h1>
    <LangPicker onChange={() => { void api('/api/me/profile', { method: 'PUT', body: { language: document.documentElement.lang } }).then(refresh); }} />
    <Loaded q={p}>{(d) => <>
      <p className="who-line"><b>{d.name}</b><br />{[d.emp_code, d.designation, d.department, d.email].filter(Boolean).join(' · ')}</p>
      <Form title="Cabin and requests" submit={t('save')} reset={false} onSubmit={async (f) => {
        await api('/api/me/profile', { method: 'PUT', body: { cabin: f.cabin, floor: f.floor, mobile: f.mobile, awayUntil: f.awayUntil, allowVerbal: !!f.allowVerbal, listedHelpersOnly: !!f.listedHelpersOnly } });
        return 'Saved.';
      }}>
        <div className="two"><Field label={t('cabin')}><input name="cabin" defaultValue={d.cabin ?? ''} maxLength={40} /></Field><Field label="Floor"><input name="floor" defaultValue={d.floor ?? ''} maxLength={40} /></Field></div>
        <Field label="Mobile"><input name="mobile" defaultValue={d.mobile ?? ''} inputMode="tel" /></Field>
        <label className="check"><input type="checkbox" name="allowVerbal" defaultChecked={d.allowVerbal} /> Allow orders in my name by a helper</label>
        <label className="check"><input type="checkbox" name="listedHelpersOnly" defaultChecked={d.listedHelpersOnly} /> Only my listed helpers</label>
        <Field label="I am away until (no requests can be made)"><input type="date" name="awayUntil" defaultValue={d.awayUntil ?? ''} /></Field>
      </Form>
    </>}</Loaded>
    <Loaded q={helpers}>{(h) => <Form title="Trusted helpers (up to 3)" submit={t('save')} reset={false} onSubmit={async (f) => {
      await api('/api/me/helpers', { method: 'PUT', body: { helpers: [0, 1, 2].map((i) => ({ name: f[`name${i}`].trim(), empCode: f[`code${i}`].trim() })).filter((x) => x.name) } });
      return 'Saved.';
    }}>{[0, 1, 2].map((i) => <div className="two" key={i}>
      <input name={`name${i}`} aria-label={`Helper ${i + 1} name`} placeholder={`Helper ${i + 1} name`} defaultValue={h[i]?.name ?? ''} maxLength={60} />
      <input name={`code${i}`} aria-label={`Helper ${i + 1} staff code`} placeholder="Staff code (optional)" defaultValue={h[i]?.empCode ?? ''} maxLength={30} />
    </div>)}</Form>}</Loaded>
    <Form title="Change payment PIN" submit={t('save')} onSubmit={async () => {
      if (pin !== again) throw new Error(t('pinMismatch'));
      await api('/api/me/pin', { method: 'PUT', body: { pin, ...(current ? { current } : {}) } });
      setCurrent(''); setPin(''); setAgain('');
      return 'PIN changed.';
    }}>
      {!canReset && <PinInput label="Current PIN" value={current} onChange={setCurrent} />}
      <PinInput label={t('choosePin')} value={pin} onChange={setPin} />
      <PinInput label={t('confirmPin')} value={again} onChange={setAgain} />
      {!canReset && !me.supportStaff && <p className="hint">Forgot it? Sign out, sign in again, then change the PIN within 5 minutes.</p>}
    </Form>
    {me.hasPassword && <ChangePassword mustChange={false} onDone={refresh} />}
    <section><h2>{t('notifications')}</h2>
      <Btn kind="ghost" busy={push.busy} onClick={() => void push.run(async () => { await enablePush(); return 'Notifications are on.'; })}>{t('notifications')}</Btn>
      {push.error && <Notice kind="warn">{push.error}</Notice>}{push.done && <Notice kind="ok">{push.done}</Notice>}
      <p className="hint">{t('addHome')}</p>
    </section>
    <Btn kind="ghost" className="wide" onClick={signOut}>{t('signOut')}</Btn>
  </>;
}
