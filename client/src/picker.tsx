// The menu with Food / Tea-Coffee / Mixed filters, used for paying, ordering ahead, card payments and requests.
import { useState } from 'react';
import { t } from './i18n';
import { rs } from './lib';
import { Empty, Icon, Tabs } from './ui';

export type MenuItem = { id: string; name: string; category: 'FOOD' | 'BEVERAGE'; price_paise: number; photo: string | null; eligible: boolean };
export type Cart = Record<string, number>;
export function summary(items: MenuItem[], cart: Cart) {
  const lines = items.filter((i) => cart[i.id] > 0).map((i) => ({ ...i, qty: cart[i.id] }));
  const sum = (c: string) => lines.filter((l) => l.category === c).reduce((a, l) => a + l.price_paise * l.qty, 0);
  const food = sum('FOOD'), tea = sum('BEVERAGE');
  const shownType = food && tea ? 'MIXED' : food ? 'FOOD' : 'BEVERAGE';
  return { lines, food, tea, total: food + tea, body: { items: lines.map((l) => ({ id: l.id, qty: l.qty })), expectedTotalPaise: food + tea, shownType } };
}
/** Which wallet pays what, and what is left for the person: the same rule the server applies (v9). */
export function shareOf(food: number, tea: number, wallets: { category: string; available: number }[]) {
  const have = (c: string) => wallets.find((w) => w.category === c)?.available ?? 0;
  const f = have('FOOD'), b = have('BEVERAGE');
  const fromFood = Math.min(food, f) + Math.min(Math.max(0, tea - b), Math.max(0, f - food));
  const fromTea = Math.min(tea, b) + Math.min(Math.max(0, food - f), Math.max(0, b - tea));
  return { fromFood, fromTea, own: food + tea - fromFood - fromTea };
}
export function Split({ food, tea, wallets }: { food: number; tea: number; wallets: { category: string; available: number }[] }) {
  const s = shareOf(food, tea, wallets);
  if (!s.own && s.fromFood === food) return null; // the ordinary case needs no explanation
  const used = [s.fromFood > 0 && `${t('food')} ${rs(s.fromFood)}`, s.fromTea > 0 && `${t('tea')} ${rs(s.fromTea)}`].filter(Boolean).join(' + ');
  return <p className="split">{used && `${t('fromWallets')}: ${used}`}{s.own > 0 && <b>{t('youPay', { n: rs(s.own) })}</b>}</p>;
}
export function MenuPicker({ items, cart, setCart }: { items: MenuItem[]; cart: Cart; setCart: (f: (c: Cart) => Cart) => void }) {
  const [filter, setFilter] = useState<'FOOD' | 'BEVERAGE' | 'MIXED'>('MIXED');
  const shown = items.filter((i) => filter === 'MIXED' || i.category === filter);
  const change = (id: string, by: number) => setCart((c) => ({ ...c, [id]: Math.max(0, Math.min(100, (c[id] ?? 0) + by)) }));
  return <>
    <Tabs value={filter} onChange={setFilter} options={[['FOOD', t('food')], ['BEVERAGE', t('tea')], ['MIXED', t('mixed')]]} />
    {shown.length === 0 && <Empty>Nothing on today’s menu here yet.</Empty>}
    <ul className="menu">{shown.map((i) => <li key={i.id} className={i.eligible ? '' : 'off'}>
      {i.photo ? <img src={`/photos/${i.photo}`} alt="" loading="lazy" /> : <span className={`thumb ${i.category}`}><Icon name={i.category === 'FOOD' ? 'food' : 'tea'} /></span>}
      <span className="item"><b>{i.name}</b><small>{rs(i.price_paise)}{!i.eligible && ` · ${t('notInPlan')}`}</small></span>
      {i.eligible && <span className="stepper">
        {cart[i.id] > 0 && <><button type="button" aria-label={`One less ${i.name}`} onClick={() => change(i.id, -1)}>−</button><output>{cart[i.id]}</output></>}
        <button type="button" aria-label={`Add ${i.name}`} onClick={() => change(i.id, 1)}>+</button>
      </span>}
    </li>)}</ul>
  </>;
}
export const Totals = ({ food, tea }: { food: number; tea: number }) => <dl className="totals">
  {food > 0 && <div><dt>{t('food')}</dt><dd>{rs(food)}</dd></div>}
  {tea > 0 && <div><dt>{t('tea')}</dt><dd>{rs(tea)}</dd></div>}
  <div className="grand"><dt>{t('total')}</dt><dd>{rs(food + tea)}</dd></div>
</dl>;
