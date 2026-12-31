// Section 9: the colour card. Colour is never used alone: each card also has the word, an icon and its own layout.
import { useEffect, useState, type ReactNode } from 'react';
import { t, type Key } from './i18n';
import { clock, rs, serverNow } from './lib';
import { Icon } from './ui';

export type Item = { id: string; itemId: string; name: string; category: 'FOOD' | 'BEVERAGE'; qty: number; price: number; proposed: number | null };
export type Order = { id: string; txn_id: string; token_no: number; channel: string; method: string; status: string; basket_type: 'FOOD' | 'BEVERAGE' | 'MIXED';
  total_paise: number; flagged: boolean; served_at: string | null; created_at: string; paid_at: string | null; delivered_at: string | null; cabin: string | null; floor: string | null;
  helper_name: string | null; note: string | null; name: string; emp_code: string | null; designation: string | null; vendor: string; canteen: string; period: string; user_id: string;
  pickup_code?: string | null; due?: number; pays?: number; owed?: number; to_return?: number; claimed?: boolean; items: Item[]; money?: { category: 'FOOD' | 'BEVERAGE'; type: string; paise: number; after: number }[] | null; dispute?: string | null; decision?: string | null };

export function cardState(o: Order, now: number, minutes: number) {
  if (['CANCELLED', 'REFUNDED', 'REJECTED'].includes(o.status)) return { kind: 'NO', icon: 'no', label: t('notPaid'), note: t('doNotServe') } as const;
  if (o.status === 'UNDER_REVIEW') return { kind: 'REVIEW', icon: 'wait', label: t('waiting'), note: t('doNotServe') } as const;
  if (o.served_at) return { kind: 'DONE', icon: 'ok', label: t('served'), note: t('doNotServe') } as const;
  if (o.paid_at && now - Date.parse(o.paid_at) > minutes * 60_000) return { kind: 'DONE', icon: 'wait', label: t('old', { n: minutes }), note: t('doNotServe') } as const;
  if (o.basket_type === 'MIXED') return { kind: 'MIXED', icon: 'ok', label: t('mixed'), note: t('serveBoth') } as const;
  return o.basket_type === 'FOOD'
    ? { kind: 'FOOD', icon: 'food', label: t('food'), note: t('serveFood') } as const
    : { kind: 'BEVERAGE', icon: 'tea', label: t('tea'), note: t('serveDrinks') } as const;
}
export function useNow(every = 1000) {
  const [now, set] = useState(serverNow);
  useEffect(() => { const i = setInterval(() => set(serverNow()), every); return () => clearInterval(i); }, [every]);
  return now;
}
const Items = ({ items }: { items: Item[] }) => <ul className="lines">{items.map((i) => <li key={i.id}><b>{i.proposed ?? i.qty} ×</b> {i.name}</li>)}</ul>;

let cardMinutes = 15;
export const setCardMinutes = (m: number) => { cardMinutes = m; };
export function ColourCard({ o, minutes = cardMinutes, children }: { o: Order; minutes?: number; children?: ReactNode }) {
  const now = useNow();
  const s = cardState(o, now, minutes);
  const half = (c: 'FOOD' | 'BEVERAGE') => <div className={`half ${c}`}>
    <span className="word"><Icon name={c === 'FOOD' ? 'food' : 'tea'} />{t(c === 'FOOD' ? 'food' : 'tea')}</span><Items items={o.items.filter((i) => i.category === c)} /></div>;
  return <article className={`ticket ${s.kind}`} aria-label={`${s.label}, ${t('token')} ${o.token_no}`}>
    <header><Icon name={s.icon} /><strong>{s.label}</strong></header>
    {(s.kind === 'FOOD' || s.kind === 'BEVERAGE' || s.kind === 'MIXED') && <div className="moving" aria-hidden="true"><Icon name="ok" /></div>}
    <p className="order-note">{s.note}</p>
    {s.kind === 'MIXED' ? <>{half('FOOD')}{half('BEVERAGE')}</> : <Items items={o.items} />}
    {o.flagged && s.kind !== 'NO' && <p className="flag">{t('largeOrder')}</p>}
    {!!o.pays && s.kind !== 'NO' && <p className="own">{t(!o.owed ? 'ownPaid' : o.claimed ? 'saysPaid' : 'toPay', { n: rs(o.owed || o.pays) })}</p>}
    <footer>
      <div className="stub"><small>{t('token')}</small><b>{o.token_no}</b></div>
      <div><p className="who">{o.name}{o.method === 'CARD' && ' · card'}</p><p>{rs(o.total_paise)} · {o.vendor}</p><p className="txn">{o.txn_id}</p><p className="clock">{clock(now)}</p></div>
    </footer>
    {children && <div className="ticket-actions">{children}</div>}
  </article>;
}
const STEPS = { CABIN: ['PLACED', 'ACCEPTED', 'READY', 'OUT_FOR_DELIVERY', 'DELIVERED'], PICKUP: ['PLACED', 'ACCEPTED', 'READY', 'DELIVERED'] };
/** Cabin and pickup progress, step by step (v9). */
export function Track({ o }: { o: Order }) {
  if (o.channel !== 'CABIN' && o.channel !== 'PICKUP') return null;
  const steps = STEPS[o.channel];
  const at = steps.indexOf(o.status);
  if (at < 0) return null; // cancelled, rejected, refunded or waiting for HR: the status chip says so
  const pickup = o.channel === 'PICKUP';
  const label: Record<string, Key> = { PLACED: 'stepPlaced', ACCEPTED: 'stepPreparing', READY: pickup ? 'stepToCollect' : 'stepReady', OUT_FOR_DELIVERY: 'stepOnWay', DELIVERED: pickup ? 'stepCollected' : 'stepDelivered' };
  return <ol className="track">{steps.map((step, i) => <li key={step} className={i <= at ? 'done' : ''} aria-current={i === at ? 'step' : undefined}>{t(label[step]!)}</li>)}</ol>;
}
export const STATUS: Record<string, string> = { PAID: 'Paid', PLACED: 'Placed', ACCEPTED: 'Accepted', READY: 'Ready', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered', UNDER_REVIEW: 'Waiting for HR',
  PENDING: 'Waiting for you', CHANGE_PROPOSED: 'Change sent', REJECT_PROPOSED: 'Rejection sent', DISPUTED: 'With HR', APPROVED: 'Approved', AUTO_APPROVED: 'Auto-approved',
  CANCELLED: 'Cancelled', REJECTED: 'Rejected', REFUNDED: 'Refunded' };
export const Status = ({ s }: { s: string }) => <span className={`chip s-${s}`}>{STATUS[s] ?? s}</span>;
