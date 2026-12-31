import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/noto-sans/latin-400.css';
import '@fontsource/noto-sans/latin-ext-400.css';
import '@fontsource/noto-sans/devanagari-400.css';
import '@fontsource/noto-sans/latin-600.css';
import '@fontsource/noto-sans/latin-ext-600.css';
import '@fontsource/noto-sans/devanagari-600.css';
import '@fontsource/noto-sans/latin-700.css';
import '@fontsource/noto-sans/latin-ext-700.css';
import '@fontsource/noto-sans/devanagari-700.css';
import './styles.css';
import { Brand, ChangePassword, SetPin, SignIn } from './auth';
import { setCardMinutes } from './card';
import { Home, OrderAhead, Orders, Pay, Profile, Requests, type Me } from './employee';
import { Dues, MyCard } from './own';
import { getLang, setLang, t, type Lang } from './i18n';
import { api, connectEvents, go, onSignedOut, stored, useLoad, useRoute, when } from './lib';
import { Btn, Empty, Icon, Loaded, Notice } from './ui';

// counter and HR screens load only for the people who need them
const Cat = lazy(() => import('./caterer').then((m) => ({ default: (p: { path: string; online: boolean }) => {
  const Page = { '/dues': m.Dues, '/menu': m.MenuToday, '/items': m.Items, '/card': m.StaffCard, '/request': m.NewRequest, '/qr': m.MyQr, '/history': m.History, '/dashboard': m.VendorDashboard, '/settlement': m.Settlement }[p.path];
  return Page ? <Page /> : <m.Live online={p.online} />;
} })));
const Admin = lazy(() => import('./admin').then((m) => ({ default: (p: { path: string; admin: boolean }) => {
  const read: Record<string, () => React.ReactNode> = { '/admin': () => <m.AdminDashboard />, '/admin/months': () => <m.Months admin={p.admin} />, '/admin/reports': () => <m.Reports />, '/admin/audit': () => <m.Audit />, '/admin/health': () => <m.Health /> };
  const write: Record<string, () => React.ReactNode> = { '/admin/reviews': () => <m.Reviews />, '/admin/disputes': () => <m.Disputes />, '/admin/items': () => <m.AdminItems />, '/admin/employees': () => <m.Employees />,
    '/admin/staff': () => <m.Staff />, '/admin/coupons': () => <m.Coupons />, '/admin/vendors': () => <m.Vendors />, '/admin/settings': () => <m.Settings /> };
  return <>{(read[p.path] ?? (p.admin ? write[p.path] : undefined) ?? read['/admin'])()}</>;
} })));

const CATERER_NAV: [string, string][] = [['/counter', 'Live'], ['/dues', 'To collect'], ['/menu', 'Menu'], ['/items', 'Items'], ['/card', 'Staff card'], ['/request', 'New request'], ['/qr', 'QR codes'], ['/history', 'History'], ['/dashboard', 'Sales'], ['/settlement', 'Settlement']];
const ADMIN_NAV: [string, string, boolean][] = [['/admin', 'Dashboard', false], ['/admin/reviews', 'Reviews', true], ['/admin/disputes', 'Disputes', true], ['/admin/items', 'Items', true], ['/admin/employees', 'Employees', true],
  ['/admin/staff', 'Support staff', true], ['/admin/coupons', 'Coupons', true], ['/admin/vendors', 'Vendors', true], ['/admin/months', 'Month end', false], ['/admin/reports', 'Reports', false], ['/admin/settings', 'Settings', true], ['/admin/audit', 'Audit log', false], ['/admin/health', 'Health', false]];
const A = ({ to, path, children }: { to: string; path: string; children: React.ReactNode }) =>
  <a href={to} aria-current={path === to ? 'page' : undefined} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); go(to); } }}>{children}</a>;

function Notifications() {
  const q = useLoad<{ items: { id: string; subject: string; message: string; link: string | null; created_at: string; unread: boolean }[] }>('/api/notifications', { live: true });
  useEffect(() => { if (q.data) void api('/api/notifications/read', { method: 'POST' }).catch(() => {}); }, [q.data !== undefined]);
  return <><h1>Messages</h1><Loaded q={q}>{(d) => d.items.length ? <ul className="results">{d.items.map((n) => <li key={n.id} className={n.unread ? 'unread' : ''}>
    <button onClick={() => n.link && go(n.link)}><b>{n.subject}</b><span>{n.message}</span><small>{when(n.created_at)}</small></button></li>)}</ul> : <Empty>No messages yet.</Empty>}</Loaded></>;
}
function Bell() {
  const q = useLoad<{ unread: number }>('/api/notifications', { live: true, every: 60_000 });
  const n = q.data?.unread ?? 0;
  return <button className="bell" aria-label={`Messages${n ? `, ${n} unread` : ''}`} onClick={() => go('/notifications')}><Icon name="bell" />{n > 0 && <span>{n > 9 ? '9+' : n}</span>}</button>;
}

function App() {
  const { path, query } = useRoute();
  const [me, setMe] = useState<Me | null>();
  const [message, setMessage] = useState('');
  const [online, setOnline] = useState(true);
  const [fail, setFail] = useState(false);
  const [, redraw] = useState(0);
  const refresh = () => api<Me>('/api/me').then((m) => {
    if (!stored('lang')) setLang(m.language as Lang); else setLang(getLang());
    setCardMinutes(m.cardMinutes); setMe(m); setMessage(''); setFail(false);
    let next: string | null = null;
    try { next = sessionStorage.getItem('next'); sessionStorage.removeItem('next'); } catch { /* fine */ }
    if (next && next !== '/') go(next, true);
  }).catch((e) => { if (e.status === 401) setMe(null); else setFail(true); });
  useEffect(() => { onSignedOut((code) => { setMe(null); setMessage(code === 'SIGNED_IN_ELSEWHERE' ? code : ''); }); void refresh(); }, []);
  useEffect(() => (me ? connectEvents(setOnline) : undefined), [me?.id]);
  // signed-in people never stay on "/" (staff, HR, caterer) or on the sign-in addresses
  const home = !me ? '/' : me.roles.includes('CATERER') ? '/counter' : me.roles.some((r) => r === 'ADMIN' || r === 'AUDITOR') ? '/admin' : '/';
  const redirect = me && ((path === '/' && home !== '/' && !query.has('me')) || path === '/activate' || path === '/signin') ? home : '';
  useEffect(() => { if (redirect) go(redirect, true); }, [redirect]);

  const signOut = async () => {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    const sub = await reg?.pushManager?.getSubscription().catch(() => null);
    await api('/auth/logout', { body: { endpoint: sub?.endpoint } }).catch(() => {});
    setMe(null); setMessage(''); go('/', true);
  };
  if (fail) return <main className="narrow"><Brand /><Notice kind="error">{t('offline')}</Notice><Btn onClick={() => { setFail(false); void refresh(); }}>Try again</Btn></main>;
  if (me === undefined) return <main className="narrow"><Brand /><p className="empty">Loading…</p></main>;
  if (!me) return <SignIn message={message} onDone={() => void refresh()} />;
  if (me.mustChange) return <main className="narrow"><Brand /><ChangePassword mustChange onDone={() => void refresh()} /><Btn kind="ghost" onClick={() => void signOut()}>{t('signOut')}</Btn></main>;

  const caterer = me.roles.includes('CATERER');
  const admin = me.roles.includes('ADMIN');
  const staffArea = admin || me.roles.includes('AUDITOR');
  const employee = me.roles.includes('EMPLOYEE');
  const inAdmin = staffArea && path.startsWith('/admin');
  if (redirect) return null;
  const needsPin = employee && !me.hasPin && !inAdmin && !caterer && path !== '/notifications';
  if (needsPin) return <SetPin supportStaff={me.supportStaff} onDone={() => { void refresh(); }} />;

  let page: React.ReactNode;
  if (caterer) page = path === '/notifications' ? <Notifications /> : <Cat path={path} online={online} />;
  else if (inAdmin) page = <Admin path={path} admin={admin} />;
  else if (path === '/notifications') page = <Notifications />;
  else if (!employee) page = <Empty>This account has no employee wallet.</Empty>;
  else if (path === '/pay') page = <Pay key={query.get('q') ?? ''} />;
  else if (path === '/order') page = <OrderAhead me={me} />;
  else if (path === '/orders') page = <Orders />;
  else if (path === '/requests') page = <Requests />;
  else if (path === '/dues') page = <Dues />;
  else if (path === '/mycard') page = <MyCard />;
  else if (path === '/profile') page = <Profile me={me} refresh={() => { void refresh(); redraw((n) => n + 1); }} signOut={() => void signOut()} />;
  else page = <Home me={me} />;

  return <div className={caterer ? 'app counter' : inAdmin ? 'app admin' : 'app phone'}>
    <header className="top">
      <Brand />
      {caterer && <span className="vendor-name">{me.vendor}</span>}
      {staffArea && employee && <div className="switch"><A to="/admin" path={inAdmin ? '/admin' : ''}>HR</A><A to="/?me" path={inAdmin ? '' : '/?me'}>My café</A></div>}
      <div className="top-right"><Bell />{(caterer || inAdmin) && <Btn kind="ghost" onClick={() => void signOut()}>{t('signOut')}</Btn>}</div>
    </header>
    {!online && <div className="offline" role="alert">{t('offline')}</div>}
    {caterer && <nav className="tabs-nav">{CATERER_NAV.map(([to, label]) => <A key={to} to={to} path={path === '/' ? '/counter' : path}>{label}</A>)}</nav>}
    {inAdmin && <nav className="side">{ADMIN_NAV.filter(([, , write]) => admin || !write).map(([to, label]) => <A key={to} to={to} path={path}>{label}</A>)}</nav>}
    <main><Suspense fallback={<p className="empty">Loading…</p>}>{page}</Suspense></main>
    {!caterer && !inAdmin && employee && <nav className="bottom">
      <A to={staffArea ? '/?me' : '/'} path={path === '/' ? (staffArea ? '/?me' : '/') : ''}><Icon name="home" />{t('home')}</A>
      <A to="/orders" path={path}><Icon name="food" />{t('orders')}</A>
      <A to="/requests" path={path}><Icon name="wait" />{t('requests')}</A>
      <A to="/profile" path={path}><Icon name="user" />{t('profile')}</A>
    </nav>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
