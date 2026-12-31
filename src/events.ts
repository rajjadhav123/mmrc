// Server-Sent Events: the counter screen, request updates and "signed in elsewhere" arrive instantly.
import type { Request, Response } from 'express';
import { one, pool } from './db';

type Client = { res: Response; userId: string; sessionId: string };
const clients = new Set<Client>();
const send = (c: Client, data: unknown) => c.res.write(`data: ${JSON.stringify(data)}\n\n`);

export function stream(req: Request, res: Response) {
  const c: Client = { res, userId: res.locals.user.id, sessionId: res.locals.user.sessionId };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
  res.write('retry: 3000\n\n');
  clients.add(c);
  const beat = setInterval(async () => {
    const s = await one(pool, 'SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()', [c.sessionId]).catch(() => true);
    if (!s) { send(c, { type: 'SIGNED_OUT' }); res.end(); } else res.write(': ping\n\n');
  }, 25_000);
  req.on('close', () => { clearInterval(beat); clients.delete(c); });
}
export function publish(userIds: (string | null | undefined)[], type: string, data: Record<string, unknown> = {}) {
  for (const c of clients) if (userIds.includes(c.userId)) send(c, { type, ...data });
}
export function publishSessions(sessionIds: string[], type: string) {
  for (const c of clients) if (sessionIds.includes(c.sessionId)) { send(c, { type }); c.res.end(); clients.delete(c); }
}
export const closeAll = () => { for (const c of clients) c.res.end(); clients.clear(); };
