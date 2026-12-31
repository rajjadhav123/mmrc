// API calls, routing, live updates and formatting shared by every screen.
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './i18n';

export class ApiError extends Error {
  constructor(public code: string, public status: number, public detail?: Record<string, any>) { super(code); }
}
let skew = 0; // the tablet's clock may be wrong: card times follow the server
export const serverNow = () => Date.now() + skew;
let signedOut: (code: string) => void = () => {};
export const onSignedOut = (f: (code: string) => void) => { signedOut = f; };

type Opts = { method?: string; body?: unknown; raw?: Blob; key?: string; background?: boolean };
export async function api<T = any>(url: string, o: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'mmrc-cafe' };
  if (o.body !== undefined) headers['content-type'] = 'application/json';
  if (o.raw) headers['content-type'] = o.raw.type || 'application/octet-stream';
  if (o.key) headers['idempotency-key'] = o.key;
  if (o.background) headers['x-background'] = '1';
  let res: Response;
  try {
    res = await fetch(url, { method: o.method ?? (o.body !== undefined || o.raw ? 'POST' : 'GET'), headers, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
  } catch { throw new ApiError('OFFLINE', 0); }
  const at = Number(res.headers.get('x-server-time'));
  if (at) skew = at - Date.now();
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    const code = data?.error ?? (res.status === 429 ? 'RATE_LIMITED' : 'SERVER_ERROR');
    if (res.status === 401 && (code === 'SIGN_IN' || code === 'SIGNED_IN_ELSEWHERE')) signedOut(code);
    throw new ApiError(code, res.status, data?.detail);
  }
  return data as T;
}
/** Unique per payment. Works on plain http too (crypto.randomUUID needs https). */
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

// ---- routing ----
export function useRoute() {
  const read = () => ({ path: location.pathname, query: new URLSearchParams(location.search) });
  const [route, set] = useState(read);
  useEffect(() => { const f = () => set(read()); addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  return route;
}
export function go(to: string, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', to);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo(0, 0);
}

// ---- live updates (Server-Sent Events) ----
type Event = { type: string };
const listeners = new Set<(e: Event) => void>();
export function connectEvents(status: (online: boolean) => void) {
  let source: EventSource;
  let retry: number | undefined;
  let closed = false;
  const open = () => {
    source = new EventSource('/api/events');
    source.onopen = () => { status(true); listeners.forEach((f) => f({ type: 'ORDER' })); };
    source.onmessage = (m) => {
      const e = JSON.parse(m.data) as Event;
      if (e.type === 'SIGNED_IN_ELSEWHERE') signedOut('SIGNED_IN_ELSEWHERE');
      if (e.type === 'SIGNED_OUT') signedOut('SIGN_IN');
      listeners.forEach((f) => f(e));
    };
    source.onerror = () => {
      status(false);
      if (source.readyState !== EventSource.CLOSED || closed) return;
      api('/api/me', { background: true }).catch(() => {}); // a 401 here signs out
      retry = window.setTimeout(open, 5000);
    };
  };
  open();
  return () => { closed = true; clearTimeout(retry); source.close(); };
}
export function useEvent(types: string[], fn: () => void) {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    const h = (e: Event) => { if (types.includes(e.type)) latest.current(); };
    listeners.add(h);
    return () => { listeners.delete(h); };
  }, []);
}

// ---- data loading and actions ----
export function useLoad<T = any>(url: string | null, o: { every?: number; live?: boolean } = {}) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const latest = useRef(url);
  latest.current = url;
  const reload = useCallback(async (background = false) => {
    const u = latest.current;
    if (!u) return;
    try { const d = await api<T>(u, { background }); if (latest.current === u) { setData(d); setError(undefined); } }
    catch (e) { if (latest.current === u) setError(errorText(e)); }
  }, []);
  useEffect(() => { setData(undefined); setError(undefined); void reload(); }, [url]);
  useEffect(() => {
    if (!o.every) return;
    const t = setInterval(() => { if (!document.hidden) void reload(true); }, o.every);
    return () => clearInterval(t);
  }, [o.every]);
  useEvent(o.live ? ['ORDER', 'NOTICE'] : [], () => void reload(true));
  return { data, error, reload };
}
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const running = useRef(false); // a double tap must not send twice
  const run = async (fn: () => Promise<string | void>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true); setError(''); setDone('');
    try { const m = await fn(); if (m) setDone(m); return true; }
    catch (e) { setError(errorText(e)); return false; }
    finally { running.current = false; setBusy(false); }
  };
  return { busy, error, done, run, setError };
}

// ---- formatting (always India time, whatever the device says) ----
export const rs = (paise: number) => `${paise < 0 ? '−' : ''}₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...o });
export const when = (d: string | number) => fmt({ day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(d));
export const clock = (d: number) => fmt({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
export const dayText = (d: string) => fmt({ day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00+05:30`));
export const month = () => new Date(serverNow() + 330 * 60_000).toISOString().slice(0, 7);

// ---- counter sounds and voice (section 9.1); browsers allow sound only after a tap ----
let audio: AudioContext | null = null;
export function enableSound() { audio ??= new AudioContext(); void audio.resume(); }
const TUNES: Record<string, number[]> = { FOOD: [523, 784], BEVERAGE: [392, 392], MIXED: [523, 659, 784], REVIEW: [220, 196] };
export function chime(kind: string) {
  if (!audio) return;
  (TUNES[kind] ?? TUNES.FOOD).forEach((f, i) => {
    const o = audio!.createOscillator(), g = audio!.createGain(), at = audio!.currentTime + i * 0.22;
    o.type = kind === 'REVIEW' ? 'square' : 'sine';
    o.frequency.value = f;
    g.gain.setValueAtTime(0.001, at);
    g.gain.exponentialRampToValueAtTime(0.3, at + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, at + 0.2);
    o.connect(g).connect(audio!.destination);
    o.start(at); o.stop(at + 0.21);
  });
}
export function say(text: string, lang: 'en' | 'hi' | 'mr') {
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN' }[lang];
  speechSynthesis.speak(u);
}
export const stored = (key: string, value?: string) => {
  try { if (value !== undefined) localStorage.setItem(key, value); return localStorage.getItem(key); } catch { return null; }
};
