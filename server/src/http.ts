import type { Slack } from './slack';
import type { Researcher } from './research';
import type { FileStore } from './storage';
import type { Jobs } from './jobs';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import {
  ALL_SCOPES,
  audit,
  type Channel,
  type Ctx,
  ctxFromToken,
  type Db,
  FlorinError,
  isEmailVerified,
  isSuperuser,
  issueToken,
  listCompanies,
  type AccountPlacer,
  type CategoryMatcher,
  type ModelSuggester,
  type ModelProvider,
  type TransactionFileParser,
  resolveToken,
  type ResolvedToken,
  type User,
} from '@florin/core';
import { ZodError, type ZodType } from 'zod';
import type { Ask } from './model';
import type { Billing } from './billing';
import type { SendMail } from './email';
import type { Turnstile } from './turnstile';

/** What every route can reach. Built once at startup, replaced freely in tests. */
export interface Deps {
  db: Db;
  quickBooks?: { clientId: string; secret: string; environment: 'sandbox' | 'production' };
  webUrl: string;
  apiUrl: string;
  /** The MCP server's address as clients are told it; defaults to apiUrl + /mcp. */
  mcpUrl?: string;
  production: boolean;
  /** Sign-in and sign-up attempts allowed per address per minute. Default 20. */
  authAttemptsPerMinute?: number;
  /** Accounts made and sign-in attempts allowed per address per day. Default 10 and 100. */
  authPerDay?: { signups: number; logins: number };
  /**
   * Take the caller's address from Cloudflare's CF-Connecting-IP header when it carries one, in place of
   * what X-Forwarded-For says. Only for a server that cannot be reached except through Cloudflare.
   */
  trustCloudflare?: boolean;
  /** Cloudflare Turnstile, asked of browsers that sign in or sign up with a password. Unset, nothing is asked. */
  turnstile?: Turnstile;
  /**
   * The domain passkeys and security keys are bound to. Default: the web app's host. A key made for one
   * domain does not work on another, so set this to the registrable domain before moving the app to a subdomain of it.
   */
  passkeyRpId?: string;
  /** Finds the icon on a company's website and returns it as a data URL; null when there is none worth keeping. */
  fetchIcon?: (website: string) => Promise<string | null>;
  /** Reads a company's website and says what the business does, in a few sentences; null when it learns nothing. */
  research?: Researcher;
  model: ModelSuggester | null;
  /** Says where a new account belongs in the chart, from its name. Unset, nothing is suggested. */
  placeAccount?: AccountPlacer;
  /** Pairs QuickBooks categories with the chart, as a first pass. Unset, the person pairs them all. */
  matchCategories?: CategoryMatcher;
  /** Auto-parses arbitrary uploaded transaction files (CSV/TSV/XLSX/OFX/PDF) with AI. */
  parseTransactions?: TransactionFileParser;
  /** Syncs and website reading after a request is answered. Default: run inside this process. */
  jobs?: Jobs;
  /** Answers a question with the agent loop; null when no model is configured. */
  ask: Ask | null;
  /**
   * Checks a company's own key, and the model when one is named, with the provider before they are kept:
   * what is wrong, or null. Unset, nothing is checked.
   */
  checkModelKey?: (provider: ModelProvider, key: string | null, model: string | null) => Promise<string | null>;
  /** The model a company's own key runs when it names none, by provider, to show as the default. */
  defaultModels?: Record<ModelProvider, string>;
  /** Whether the server has a key of its own, for companies that bring none. */
  serverModelKey?: boolean;
  /** Paying for a plan, through Stripe. Unset, there is nothing to buy and nothing is held back. */
  billing?: Billing;
  /** Where team logs go: a Slack bot and the channel for migration requests. Unset, nothing is posted. */
  slack?: { bot: Slack; migrations: string; users?: string };
  /** Optional delivery for confirmation links. Invitations always require a verified address. */
  sendMail?: SendMail;
  /** Where files are kept: R2, or this machine's disk in development. Unset, nothing can be uploaded. */
  files?: FileStore;
  messaging: {
    configured: boolean;
    lineNumber: string | null;
    /** The number a phone should text; null when Photon cannot say. */
    assign: (handle: string) => Promise<string | null>;
    /** The Telegram bot: whether there is one, and its username for t.me links. */
    telegram?: { configured: boolean; username: () => Promise<string | null> };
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

export const isMobile = (req: Request): boolean => req.headers['x-florin-client'] === 'mobile';

/**
 * Sign `user` in: a new session, as an httpOnly cookie for a browser and as a token in the answer for the
 * phone app, which keeps it in the keychain. Returns what the client is told.
 */
export async function openSession(deps: Deps, req: Request, res: Response, user: User): Promise<Record<string, unknown>> {
  const session = await issueToken(deps.db, {
    userId: user.id,
    kind: 'session',
    scopes: ALL_SCOPES,
    name: isMobile(req) ? 'Mobile app' : 'Web',
    ttlSeconds: 60 * 60 * 24 * 30,
  });
  if (!isMobile(req)) setSessionCookie(res, session.token, deps.production);
  return {
    user: (await isSuperuser(deps.db, user.id)) ? { ...user, superuser: true } : user,
    companies: await listCompanies(deps.db, user.id),
    ...(await emailToConfirm(deps, user)),
    ...(isMobile(req) ? { token: session.token } : {}),
  };
}

/** `confirmEmail` is the address still waiting for its link, when this server can send one. */
export async function emailToConfirm(deps: Deps, user: User): Promise<{ confirmEmail?: string }> {
  if (!deps.sendMail || (await isEmailVerified(deps.db, user.id))) return {};
  return { confirmEmail: user.email };
}

/** A link back into the phone app: its own scheme, or Expo Go's while developing. Anything else is refused. */
export function appRedirect(value: unknown, production: boolean, scheme = 'florin'): string | null {
  if (typeof value !== 'string' || value.length > 300) return null;
  if (value.startsWith(`${scheme}://`)) return value;
  return !production && value.startsWith('exp://') ? value : null;
}

export const withParams = (url: string, params: Record<string, string>): string =>
  `${url}${url.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;

/**
 * A small fixed-window limiter. In-memory: one process. Keyed by the caller's address unless `keyOf` says
 * otherwise; a request `keyOf` gives no key for is let through. `opts.message` replaces what the caller is
 * told; a limiter with `opts.name` writes one log line per key each time it is reached.
 */
export function rateLimit(
  max: number,
  windowMs: number,
  keyOf: (req: Request) => string | null = (req) => req.ip ?? 'unknown',
  opts: { message?: string; name?: string } = {},
): RequestHandler {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req, _res, next) => {
    const key = keyOf(req);
    if (key === null) return next();
    const now = Date.now();
    const hit = hits.get(key);
    if (!hit || hit.reset < now) {
      hits.set(key, { n: 1, reset: now + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    } else if (++hit.n > max) {
      if (opts.name && hit.n === max + 1) console.warn(`${opts.name} limit reached for ${key}`);
      throw new FlorinError('rate_limited', opts.message ?? 'Too many attempts. Wait a minute and try again.');
    }
    next();
  };
}

/** Resolve the caller from a bearer token (mobile, API) or the session cookie (web). */
export function authenticate(deps: Deps): RequestHandler {
  return async (req, _res, next) => {
    const fromHeader = bearer(req);
    const token = fromHeader ?? cookie(req, SESSION_COOKIE);
    if (token) {
      // a company route also needs the caller's role there: read it in the same query
      const companyId = /^\/c\/([^/]+)/.exec(req.path)?.[1];
      const resolved = await resolveToken(deps.db, token, { companyId });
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

/** How long after signing in a person may change how they sign in without doing it again. */
export const RECENT_SIGN_IN_MS = 30 * 60 * 1000;

/**
 * People only, and only soon after they signed in. Adding a passkey, removing a security key or making new
 * recovery codes would turn a stolen session into a way in that outlasts it.
 */
export const requireRecentSignIn: RequestHandler = (req, res, next) => {
  requireSession(req, res, () => {
    if (Date.now() - req.auth!.confirmedAt.getTime() > RECENT_SIGN_IN_MS) {
      throw new FlorinError('forbidden', 'Confirm your password first. This keeps a borrowed session from changing how you sign in.');
    }
    next();
  });
};

function channelOf(req: Request): Channel {
  if (req.auth?.kind !== 'session') return 'api';
  return req.headers['x-florin-client'] === 'mobile' ? 'mobile' : 'web';
}

/** How often one super user's look at one company is written to that company's audit log. */
const SUPPORT_VIEW_EVERY_MS = 30 * 60 * 1000;
const supportViews = new Map<string, number>();

/**
 * Build the company context for /api/c/:companyId routes. A super user who is not a member gets in only
 * where the company allows customer service to, and then only to read: every other method is refused here,
 * whatever the route. Their visit is written to the company's audit log.
 */
export function companyContext(deps: Deps): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw new FlorinError('unauthorized', 'Sign in to continue.');
    const ctx = await ctxFromToken(deps.db, req.auth, String(req.params.companyId), channelOf(req), { support: true });
    if (ctx.support) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        throw new FlorinError('forbidden', 'Customer service can look at these books but not change them.');
      }
      const key = `${ctx.userId}:${ctx.companyId}`;
      const now = Date.now();
      if (now - (supportViews.get(key) ?? 0) > SUPPORT_VIEW_EVERY_MS) {
        supportViews.set(key, now);
        if (supportViews.size > 10_000) for (const [k, at] of supportViews) if (now - at > SUPPORT_VIEW_EVERY_MS) supportViews.delete(k);
        await audit(ctx, 'support.viewed', 'company', ctx.companyId);
      }
    }
    req.ctx = ctx;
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
