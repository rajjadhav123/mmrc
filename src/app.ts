import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { authRoutes } from './auth-routes';
import { cardRoutes } from './cards';
import { caterer } from './caterer';
import { dueRoutes } from './dues';
import { config, root } from './config';
import { pool } from './db';
import { employee } from './employee';
import { HttpError } from './errors';
import { hrRoutes } from './hr';
import { log } from './log';
import { menuRoutes, photoDir } from './menu';
import { people } from './people';

export const app = express();
app.set('trust proxy', config.trustProxy);
app.use(helmet({
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.isDev ? null : [], 'img-src': ["'self'", 'data:', 'blob:'] } },
  strictTransportSecurity: config.isDev ? false : undefined,
}));
app.use((_req, res, next) => { res.setHeader('x-server-time', String(Date.now())); next(); }); // screens correct their own clocks
app.get('/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true }); }
  catch { res.status(503).json({ ok: false }); }
});

const dist = path.join(root, 'client', 'dist');
app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
app.use(express.static(dist, { index: false }));
app.get('/logo.png', (_req, res) => { res.status(204).end(); }); // no official logo file yet: the name is shown instead
app.use('/photos', express.static(photoDir, { maxAge: '30d', fallthrough: false }));

app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
// cross-site pages cannot add a custom header, so they cannot act for a signed-in person
app.use((req, _res, next) => {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.headers['x-requested-with']) throw new HttpError(403, 'CSRF');
  next();
});
// only failed tries count, so a whole office behind one address can sign in at lunch time
app.use('/auth', rateLimit({ windowMs: 60_000, limit: 60, skipSuccessfulRequests: true, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'RATE_LIMITED' } }));
app.use('/api', (_req, res, next) => { res.setHeader('cache-control', 'no-store'); next(); });
app.use(authRoutes, employee, caterer, menuRoutes, people, hrRoutes, dueRoutes, cardRoutes);
app.use(['/api', '/auth'], (_req, res) => { res.status(404).json({ error: 'NOT_FOUND' }); });

// deep links such as /pay?q=… (scanned with the phone camera) or /requests open the app
app.use((req, res, next) => {
  if (req.method !== 'GET' || path.extname(req.path) || !req.accepts('html')) return next();
  res.sendFile('index.html', { root: dist }, (e) => { if (e) next(new Error('The app is not built yet: run npm run build')); });
});
app.use((_req, res) => { res.status(404).json({ error: 'NOT_FOUND' }); });

const onError: ErrorRequestHandler = (err, req, res, _next) => {
  if (res.headersSent) return;
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.code, detail: err.detail });
  if (err instanceof ZodError) return res.status(400).json({ error: 'BAD_INPUT', detail: { message: err.issues[0]?.message, field: err.issues[0]?.path.join('.') } });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'BAD_INPUT' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE' });
  if (err.status === 404 || err.statusCode === 404) return res.status(404).json({ error: 'NOT_FOUND' });
  if (err.code === '23505') return res.status(409).json({ error: 'ALREADY_EXISTS' });
  if (err.code === '23503') return res.status(409).json({ error: 'IN_USE' });
  if (err.code === '22P02' || err.code === '22008' || err.code === '22007') return res.status(400).json({ error: 'BAD_INPUT' });
  log.error({ err: err.stack ?? err.message, url: req.originalUrl }, 'request failed');
  res.status(500).json({ error: 'SERVER_ERROR' });
};
app.use(onError);
