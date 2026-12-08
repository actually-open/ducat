import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  type Channel,
  type Ctx,
  ctxFromToken,
  type Db,
  FlorinError,
  type ModelSuggester,
  resolveToken,
  type ResolvedToken,
} from '@florin/core';
import { ZodError, type ZodType } from 'zod';
import type { Ask } from './model';

/** What every route can reach. Built once at startup, replaced freely in tests. */
export interface Deps {
  db: Db;
  webUrl: string;
  apiUrl: string;
  production: boolean;
  /** Sign-in and sign-up attempts allowed per address per minute. Default 20. */
  authAttemptsPerMinute?: number;
  model: ModelSuggester | null;
  /** Answers a question with the agent loop; null when no model is configured. */
  ask: Ask | null;
  messaging: {
    configured: boolean;
    lineNumber: string | null;
    /** Reserve the number a handle should text; null when Photon cannot say. */
    assign: (handle: string, key: string) => Promise<string | null>;
  };
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: ResolvedToken;
      ctx?: Ctx;
      rawBody?: Buffer;
    }
  }
}

export const SESSION_COOKIE = 'florin_session';

function cookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export function bearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return null;
}

export function setSessionCookie(res: Response, token: string, production: boolean): void {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${60 * 60 * 24 * 30}`,
  ];
  if (production) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response): void {
  res.append('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/** Resolve the caller from a bearer token (mobile, API) or the session cookie (web). */
export function authenticate(deps: Deps): RequestHandler {
  return async (req, _res, next) => {
    const fromHeader = bearer(req);
    const token = fromHeader ?? cookie(req, SESSION_COOKIE);
    if (token) {
      const resolved = await resolveToken(deps.db, token);
      if (resolved && resolved.kind !== 'oauth_refresh') {
        req.auth = resolved;
        // a cookie-authenticated write must come from our own pages
        if (!fromHeader && req.method !== 'GET' && req.method !== 'HEAD') {
          const site = req.headers['sec-fetch-site'];
          const origin = req.headers.origin;
          const foreignSite = site && site !== 'same-origin' && site !== 'same-site' && site !== 'none';
          const foreignOrigin = origin && origin !== deps.webUrl && origin !== deps.apiUrl;
          if (foreignSite || (foreignOrigin && site !== 'same-origin')) {
            throw new FlorinError('forbidden', 'Cross-site request refused.');
          }
        }
      }
    }
    next();
  };
}

export const requireAuth: RequestHandler = (req, _res, next) => {
  if (!req.auth) throw new FlorinError('unauthorized', 'Sign in to continue.');
  next();
};

/** People only: browser and mobile sessions, never an API or OAuth token. */
export const requireSession: RequestHandler = (req, _res, next) => {
  if (!req.auth) throw new FlorinError('unauthorized', 'Sign in to continue.');
  if (req.auth.kind !== 'session') throw new FlorinError('forbidden', 'This needs a signed-in session, not an API token.');
  next();
};

function channelOf(req: Request): Channel {
  if (req.auth?.kind !== 'session') return 'api';
  return req.headers['x-florin-client'] === 'mobile' ? 'mobile' : 'web';
}

/** Build the company context for /api/c/:companyId routes. */
export function companyContext(deps: Deps): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw new FlorinError('unauthorized', 'Sign in to continue.');
    req.ctx = await ctxFromToken(deps.db, req.auth, String(req.params.companyId), channelOf(req));
    next();
  };
}

export const ctxOf = (req: Request): Ctx => {
  if (!req.ctx) throw new FlorinError('unauthorized', 'Sign in to continue.');
  return req.ctx;
};

export function body<T>(req: Request, schema: ZodType<T>): T {
  return schema.parse(req.body ?? {});
}

export const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

export const int = (value: unknown): number | undefined => {
  const s = str(value);
  if (s === undefined) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

export const bool = (value: unknown): boolean | undefined => {
  const s = str(value);
  return s === undefined ? undefined : s === 'true' || s === '1';
};

export function errorHandler(production: boolean) {
  // four arguments mark this as an Express error handler
  return (err: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof FlorinError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err instanceof ZodError) {
      const message = err.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
      res.status(400).json({ error: { code: 'validation', message } });
      return;
    }
    const e = err as { status?: number; type?: string; message?: string };
    if (e?.type === 'entity.parse.failed' || e?.type === 'entity.too.large') {
      res.status(e.status ?? 400).json({ error: { code: 'validation', message: 'Request body could not be read.' } });
      return;
    }
    console.error(err);
    res.status(500).json({
      error: { code: 'internal', message: production ? 'Something went wrong.' : (e?.message ?? 'Something went wrong.') },
    });
  };
}
