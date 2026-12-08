import { join } from 'node:path';
import express, { type Express, type Request, type RequestHandler, Router } from 'express';
import * as core from '@florin/core';
import { z } from 'zod';
import { loadDemoData } from './demo';
import {
  authenticate,
  bearer,
  body,
  clearSessionCookie,
  type Deps,
  errorHandler,
  requireSession,
  SESSION_COOKIE,
  setSessionCookie,
} from './http';
import { companyRoutes } from './routes';

/** Extra routers (MCP, OAuth, webhooks) mounted at the root before the error handler. */
export interface Mounts {
  root?: Router[];
  /** Mounted under /api, after authentication. */
  api?: Router[];
  /**
   * A built web app (web/dist) to serve from the same origin. Anything that is not the API, a webhook or
   * a file gets index.html, because the app routes in the browser.
   */
  webDir?: string;
}

/** A small fixed-window limiter for sign-in and sign-up. In-memory: one process. */
function rateLimit(max: number, windowMs: number): RequestHandler {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req, _res, next) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const hit = hits.get(key);
    if (!hit || hit.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    } else if (++hit.n > max) {
      throw new core.FlorinError('rate_limited', 'Too many attempts. Wait a minute and try again.');
    }
    next();
  };
}

const isMobile = (req: Request): boolean => req.headers['x-florin-client'] === 'mobile';

export function createApp(deps: Deps, mounts: Mounts = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  if (deps.production) app.set('trust proxy', 1);

  // The web app may call with its cookie. Any other origin (the mobile app's
  // web preview, a script) gets no credentials, so only a bearer token works.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (origin === deps.webUrl) res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-florin-client, mcp-protocol-version');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(
    express.json({
      limit: '6mb',
      // webhooks verify signatures over the exact bytes received
      verify: (req, _res, buf) => {
        (req as Request).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: false }));

  app.get('/health', async (_req, res) => {
    await deps.db.query('select 1');
    res.json({ ok: true });
  });

  for (const router of mounts.root ?? []) app.use(router);

  const api = Router();
  api.use(authenticate(deps));

  const startSession = async (req: Request, res: express.Response, user: core.User): Promise<void> => {
    const session = await core.issueToken(deps.db, {
      userId: user.id,
      kind: 'session',
      scopes: core.ALL_SCOPES,
      name: isMobile(req) ? 'Mobile app' : 'Web',
      ttlSeconds: 60 * 60 * 24 * 30,
    });
    // browsers get an httpOnly cookie; the mobile app keeps the token in the keychain
    if (!isMobile(req)) setSessionCookie(res, session.token, deps.production);
    res.status(201).json({
      user,
      companies: await core.listCompanies(deps.db, user.id),
      ...(isMobile(req) ? { token: session.token } : {}),
    });
  };

  const attempts = rateLimit(deps.authAttemptsPerMinute ?? 20, 60_000);
  api.post('/auth/signup', attempts, async (req, res) => {
    const input = body(
      req,
      z.object({
        email: z.string().email(),
        name: z.string().min(1).max(120),
        password: z.string().min(10).max(200),
        companyName: z.string().min(1).max(120).optional(),
      }),
    );
    const user = await core.signUp(deps.db, input);
    if (input.companyName) await core.createCompany(deps.db, user.id, { name: input.companyName });
    await startSession(req, res, user);
  });
  api.post('/auth/login', attempts, async (req, res) => {
    const input = body(req, z.object({ email: z.string().email(), password: z.string().min(1) }));
    await startSession(req, res, await core.logIn(deps.db, input.email, input.password));
  });
  api.post('/auth/logout', async (req, res) => {
    const token = bearer(req) ?? /(?:^|;\s*)florin_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (token && req.auth?.kind === 'session') await core.revokeTokenValue(deps.db, decodeURIComponent(token));
    clearSessionCookie(res);
    res.status(204).end();
  });
  api.get('/me', async (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Sign in to continue.' } });
      return;
    }
    const all = await core.listCompanies(deps.db, req.auth.user.id);
    res.json({
      user: req.auth.user,
      companies: req.auth.companyId ? all.filter((c) => c.id === req.auth!.companyId) : all,
    });
  });
  api.post('/companies', requireSession, async (req, res) => {
    const input = body(req, z.object({ name: z.string().min(1).max(120), demo: z.boolean().optional() }));
    const user = req.auth!.user;
    const company = await core.createCompany(deps.db, user.id, { name: input.name });
    if (input.demo) {
      const ctx = await core.ctxFromToken(deps.db, req.auth!, company.id, 'web');
      await loadDemoData(ctx, deps.model);
    }
    res.status(201).json(company);
  });

  for (const router of mounts.api ?? []) api.use(router);
  api.use('/c/:companyId', companyRoutes(deps));
  api.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'No such endpoint.' } });
  });

  app.use('/api', api);

  if (mounts.webDir) {
    const index = join(mounts.webDir, 'index.html');
    // Vite names built assets by their content, so they never change; the page that names them must stay fresh
    app.use('/assets', express.static(join(mounts.webDir, 'assets'), { immutable: true, maxAge: '1y' }), (_req, res) => {
      // an asset from an older build: say so, rather than answer with the page
      res.status(404).end();
    });
    app.use(express.static(mounts.webDir, { index: false }));
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.accepts('html')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(index);
    });
  }

  app.use(errorHandler(deps.production));
  return app;
}

export { SESSION_COOKIE };
