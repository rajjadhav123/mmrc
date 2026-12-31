// v9: what the person owes the canteen (order by order), and their own Café Card.
import { useState } from 'react';
import { t } from './i18n';
import { api, rs, useAction, useLoad } from './lib';
import { CafeCard, Printable } from './print';
import { Btn, Confirm, Empty, Field, Loaded, Notice } from './ui';

type Due = { id: string; when: string; items: string; owed: number; to_return: number; claimed: boolean; claim: number | null };
type Vendor = { vendorId: string; vendor: string; qr: { upiId: string; payee: string; image: string } | null; orders: Due[] };

export function Dues() {
  const q = useLoad<{ total: number; vendors: Vendor[] }>('/api/dues', { live: true });
  return <>
    <h1>{t('outstanding')}</h1>
    <Loaded q={q}>{(d) => d.vendors.length
      ? <><p className="hint">{t('payCanteen')}: <b>{rs(d.total)}</b></p>{d.vendors.map((v) => <PayVendor key={v.vendorId} v={v} reload={() => void q.reload()} />)}</>
      : <Empty>Nothing to pay.</Empty>}</Loaded>
  </>;
}

/** Tick the orders to pay now; the rest stay for later. */
function PayVendor({ v, reload }: { v: Vendor; reload: () => void }) {
  const [later, setLater] = useState<Record<string, boolean>>({});
  const [ref, setRef] = useState('');
  const [copied, setCopied] = useState(false);
  const a = useAction();
  const open = v.orders.filter((o) => o.owed > 0 && !o.claimed);
  const picked = open.filter((o) => !later[o.id]);
  const sum = picked.reduce((n, o) => n + o.owed, 0);
  return <section className="box">
    <h2>{v.vendor}</h2>
    <ul className="dues">{v.orders.map((o) => <li key={o.id}><label>
      <input type="checkbox" disabled={!open.includes(o)} checked={open.includes(o) && !later[o.id]} onChange={(e) => setLater({ ...later, [o.id]: !e.target.checked })} />
      <span>{o.items}<small>{o.when}{o.claimed && ' · marked paid, the canteen is checking'}{o.claimed && !o.owed && ' (the order was cancelled, so it has to come back to you)'}{o.to_return > 0 && ' · the canteen has to return this'}</small></span>
      <b>{rs(o.owed || o.to_return || (o.claim ?? 0))}</b></label></li>)}</ul>
    {open.length > 0 && (v.qr ? <div className="upi">
      <img src={`/photos/${v.qr.image}`} alt={`UPI QR of ${v.qr.payee}`} />
      <p><b>{v.qr.payee}</b><br />{v.qr.upiId}</p>
      <div className="actions">
        <a className="btn ghost" href={`/photos/${v.qr.image}`} download="canteen-upi-qr.png">Save QR</a>
        <Btn kind="ghost" onClick={() => void navigator.clipboard?.writeText(v.qr!.upiId).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy UPI ID'}</Btn>
      </div>
      <p className="hint">To pay from this phone, save the QR and open it from the gallery in GPay or PhonePe. Check the name, pay {rs(sum)}, then tap the button below. Cash at the counter also works.</p>
      <form onSubmit={(e) => { e.preventDefault(); void a.run(async () => { await api('/api/dues/claim', { body: { orderIds: picked.map((o) => o.id), ref } }); setRef(''); reload(); return 'Sent to the canteen to check.'; }); }}>
        <Field label="UPI reference, 12 digits (optional)"><input value={ref} onChange={(e) => setRef(e.target.value.replace(/\D/g, '').slice(0, 12))} inputMode="numeric" /></Field>
        <button className="btn primary wide" disabled={a.busy || !sum}>{t('havePaid')} {rs(sum)}</button>
      </form>
    </div> : <Notice>Pay the canteen in cash at the counter; they will mark it here.</Notice>)}
    {a.error && <Notice kind="error">{a.error}</Notice>}{a.done && <Notice kind="ok">{a.done}</Notice>}
  </section>;
}

type Card = { state: 'NONE' | 'READY' | 'PRINTED' | 'BLOCKED'; name: string; empCode: string; svg?: string };

/** A picture of the card, so it stays on the phone even when the system is down. */
async function saveCard(c: Card) {
  const qr = new Image();
  qr.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(c.svg!.replace('<svg', '<svg width="520" height="520"'))}`;
  await qr.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 1011; canvas.height = 638; // 85.6 × 54 mm at 300 dpi
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, 1011, 638);
  g.drawImage(qr, 40, 59, 520, 520);
  g.fillStyle = '#5b4595'; g.font = 'bold 52px sans-serif'; g.fillText('MMRC Café', 600, 200);
  g.fillStyle = '#1f2430'; g.font = 'bold 40px sans-serif'; g.fillText(c.name, 600, 310, 380);
  g.font = '40px sans-serif'; g.fillText(c.empCode, 600, 380, 380);
  const a = document.createElement('a');
  a.href = canvas.toDataURL('image/png'); a.download = 'mmrc-cafe-card.png'; a.click();
}

export function MyCard() {
  const q = useLoad<Card>('/api/me/card');
  const a = useAction();
  const [print, setPrint] = useState(false);
  const make = (replace: boolean) => void a.run(async () => { await api('/api/me/card', { body: { replace } }); await q.reload(); });
  return <>
    <h1>{t('myCard')}</h1>
    <Loaded q={q}>{(c) => <>
      {c.state === 'READY' && <>
        <CafeCard name={c.name} empCode={c.empCode} svg={c.svg!} />
        <div className="actions"><Btn onClick={() => void a.run(() => saveCard(c))}>Save to phone</Btn><Btn kind="ghost" onClick={() => setPrint(true)}>Print</Btn></div>
        <p className="hint">Show it at the counter and type your PIN there. Keep a saved copy: if the app is down, the canteen can note your staff code from it.</p>
        {print && <Printable onClose={() => setPrint(false)}><CafeCard name={c.name} empCode={c.empCode} svg={c.svg!} /></Printable>}
      </>}
      {c.state === 'NONE' && <><p>Get your card once. It stays in your account.</p><Btn className="wide" busy={a.busy} onClick={() => make(false)}>Get my card</Btn></>}
      {c.state === 'PRINTED' && <><p>HR gave you a printed card. To see a card here you need a new one, and the printed one will stop working.</p><Confirm label="Make a new card" busy={a.busy} onConfirm={() => make(true)} /></>}
      {c.state === 'BLOCKED' && <Notice kind="warn">Your card was blocked. Ask HR for a new one.</Notice>}
    </>}</Loaded>
    {a.error && <Notice kind="error">{a.error}</Notice>}
  </>;
}
