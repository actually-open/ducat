import { isIP } from 'node:net';
import express, { type Express, type Request, Router } from 'express';
import * as core from '@florin/core';
import { z } from 'zod';
import {
  authenticate,
  bearer,
  body,
  clearSessionCookie,
  type Deps,
  emailToConfirm,
  errorHandler,
  openSession,
  rateLimit,
  requireSession,
  SESSION_COOKIE,
} from './http';
import { humanCheck } from './turnstile';
import { sendPasswordReset, sendVerification } from './email';
import { iconSoon } from './favicon';
import { pageLinkRouter } from './page-links';
import { shortLinkRouter } from './short-links';
import { inlineJobs } from './jobs';
import { passkeyRoutes } from './passkeys';
import { companyRoutes } from './routes';
import { quickBooksCallback } from './quickbooks';
import { AVATAR_KINDS, incoming, MAX_AVATAR, noStore, rawBody, sendStored, storeAndRecord } from './files';
import { securityHeaders, serveWeb } from './webhost';
import { tellTeamSignedUp } from './slack';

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

export function createApp(deps: Deps, mounts: Mounts = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // routers reach the jobs through deps; without Inngest they run in this process
  deps.jobs ??= inlineJobs({ db: deps.db, model: deps.model, research: deps.research });
  const jobs = deps.jobs;
  if (deps.production) app.set('trust proxy', 1);
  if (deps.trustCloudflare) {
    // every use of req.ip (the attempt limits, Turnstile) then sees the address Cloudflare saw
    const usual = Object.getOwnPropertyDescriptor(express.request, 'ip')!.get as (this: Request) => string | undefined;
    Object.defineProperty(app.request, 'ip', {
      configurable: true,
      get(this: Request) {
        const seen = this.headers['cf-connecting-ip'];
        const address = typeof seen === 'string' ? seen.trim() : '';
        return isIP(address) ? address : usual.call(this);
      },
    });
  }
  app.use(securityHeaders(deps.production));

  // The web app may call with its cookie. Any other origin (the mobile app's
  // web preview, a script) gets no credentials, so only a bearer token works.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      if (origin === deps.webUrl) res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-florin-client, mcp-protocol-version');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // a file attached over MCP arrives as base64 inside the JSON, so that route takes more
  app.use('/mcp', express.json({ limit: '28mb' }));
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

  // Inngest calls in here to run each job's steps; the SDK checks the request is signed with the signing key
  if (jobs.handler) app.use('/api/inngest', jobs.handler);

  for (const router of mounts.root ?? []) app.use(router);
  // links the assistant sends: a preview for anyone holding one, then the app; short ones first, as they hand on to page links
  app.use(shortLinkRouter(deps));
  app.use(pageLinkRouter(deps));

  const api = Router();
  api.use((_req, res, next) => {
    // Protected responses must not outlive the signed-in session in a browser's HTTP cache.
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  api.use(authenticate(deps));
  api.get('/quickbooks/callback', requireSession, quickBooksCallback(deps));

  const startSession = async (req: Request, res: express.Response, user: core.User): Promise<void> => {
    res.status(201).json(await openSession(deps, req, res, user));
  };

  const attempts = rateLimit(deps.authAttemptsPerMinute ?? 20, 60_000);
  // and per account, so guesses at one password spread over many addresses still run out
  const perAccount = rateLimit(10, 15 * 60_000, (req) =>
    typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : null,
  );
  // and per day, so a patient script at one address runs out too. In memory like the rest: a restart starts the day over.
  const DAY = 24 * 60 * 60_000;
  const perDay = (name: string, max: number) =>
    rateLimit(max, DAY, undefined, { name, message: 'Too many attempts from this network today. Try again tomorrow.' });
  const signupsPerDay = perDay('daily sign-up', deps.authPerDay?.signups ?? 10);
  const loginsPerDay = perDay('daily sign-in', deps.authPerDay?.logins ?? 100);
  // browsers prove a person is there before a password is looked at; see turnstile.ts. What comes with no
  // token and no browser headers (the phone app, or a script posing as it) gets a much smaller day.
  const humanSignup = humanCheck(deps.turnstile, perDay('daily unchecked sign-up', 3));
  const humanLogin = humanCheck(deps.turnstile, perDay('daily unchecked sign-in', 20));
  api.get('/auth/settings', (_req, res) => {
    res.json({ turnstileSiteKey: deps.turnstile?.siteKey ?? null });
  });
  api.post('/auth/signup', attempts, signupsPerDay, humanSignup, async (req, res) => {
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
    tellTeamSignedUp(deps.slack, { name: user.name, email: user.email, via: 'Email and password', company: input.companyName });
    // the link goes out with the account; a mail service that is down does not stop anyone signing up
    if (deps.sendMail) {
      await sendVerification(deps.db, deps.sendMail, deps.webUrl, user.id).catch((err) => console.error('confirmation email failed', err));
    }
    await startSession(req, res, user);
  });

  // ---------------------------------------------------------------- confirming an email address
  // the link's token is all it takes: the link may be opened on a phone where nobody is signed in
  api.post('/auth/email/confirm', attempts, async (req, res) => {
    const input = body(req, z.object({ token: z.string().min(20).max(200) }));
    const user = await core.confirmEmail(deps.db, input.token);
    res.json({ email: user.email });
  });
  const resends = rateLimit(3, 10 * 60_000, (req) => req.auth?.user.id ?? req.ip ?? 'unknown');
  api.post('/account/email/send', requireSession, resends, async (req, res) => {
    if (!deps.sendMail) throw new core.FlorinError('conflict', 'This server cannot send email yet.');
    const sent = await sendVerification(deps.db, deps.sendMail, deps.webUrl, req.auth!.user.id);
    res.json({ sent, email: req.auth!.user.email });
  });
  // ---------------------------------------------------------------- forgotten passwords
  // the same answer for every address, sent before the mail goes out, so neither words nor timing say who has an account
  api.post('/auth/password/forgot', attempts, perAccount, async (req, res) => {
    const input = body(req, z.object({ email: z.string().email() }));
    if (!deps.sendMail) throw new core.FlorinError('conflict', 'This server cannot send email yet.');
    res.json({ sent: true });
    void sendPasswordReset(deps.db, deps.sendMail, deps.webUrl, input.email).catch((err) => console.error('password reset email failed', err));
  });
  api.post('/auth/password/reset', attempts, async (req, res) => {
    const input = body(req, z.object({ token: z.string().min(20).max(200), password: z.string().min(10).max(200) }));
    const user = await core.resetPassword(deps.db, input.token, input.password);
    res.json({ email: user.email });
  });
  api.post('/auth/login', attempts, perAccount, loginsPerDay, humanLogin, async (req, res) => {
    const input = body(req, z.object({ email: z.string().email(), password: z.string().min(1) }));
    const user = await core.logIn(deps.db, input.email, input.password);
    // an account with a security key is not signed in by its password alone
    if (await core.needsSecondStep(deps.db, user.id)) {
      const ticket = await core.createStep(deps.db, { purpose: 'second_step', userId: user.id, data: { via: 'password' } });
      res.json({ secondStep: { ticket } });
      return;
    }
    await startSession(req, res, user);
  });
  api.use(passkeyRoutes(deps, attempts));
  api.post('/auth/logout', async (req, res) => {
    const token = bearer(req) ?? /(?:^|;\s*)florin_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (token && req.auth?.kind === 'session') await core.revokeTokenValue(deps.db, decodeURIComponent(token));
    clearSessionCookie(res);
    res.set('Clear-Site-Data', '"cache"');
    res.status(204).end();
  });
  api.get('/me', async (req, res) => {
    if (!req.auth) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'Sign in to continue.' } });
      return;
    }
    const all = await core.listCompanies(deps.db, req.auth.user.id);
    res.json({
      user: {
        ...req.auth.user,
        avatarUrl: await core.avatarOf(deps.db, req.auth.user.id),
        ...(req.auth.kind === 'session' && req.auth.superuser ? { superuser: true } : {}),
      },
      companies: req.auth.companyId ? all.filter((c) => c.id === req.auth!.companyId) : all,
      ...(await emailToConfirm(deps, req.auth.user)),
    });
  });
  api.patch('/account', requireSession, async (req, res) => {
    const input = body(req, z.object({ name: z.string().min(1).max(120) }));
    res.json(await core.renameUser(deps.db, req.auth!.user.id, input.name));
  });
  // a profile picture: a PNG, JPEG, WebP or GIF up to 5 MB, as the request body
  api.put('/account/avatar', requireSession, rawBody(MAX_AVATAR), async (req, res) => {
    const store = deps.files ?? noStore();
    const userId = req.auth!.user.id;
    const file = incoming(req, (kind) => AVATAR_KINDS.has(kind), 'a profile picture');
    const storageKey = core.avatarKey(userId, file.id);
    const { avatarUrl, replaced } = await storeAndRecord(store, storageKey, file, (stored) => core.setAvatar(deps.db, userId, stored));
    if (replaced) await store.delete(replaced).catch(() => undefined);
    res.json({ avatarUrl });
  });
  api.delete('/account/avatar', requireSession, async (req, res) => {
    const replaced = await core.clearAvatar(deps.db, req.auth!.user.id);
    if (replaced) await deps.files?.delete(replaced).catch(() => undefined);
    res.status(204).end();
  });
  // what deleting the account would take with it, for the confirmation
  api.get('/account/deletion', requireSession, async (req, res) => {
    res.json(await core.accountDeletionPreview(deps.db, req.auth!.user.id));
  });
  // a person deletes their own account, and the books only they own; the body guards against a stray request
  api.delete('/account', requireSession, async (req, res) => {
    body(req, z.object({ confirm: z.literal('delete') }));
    const channel = req.headers['x-florin-client'] === 'mobile' ? 'mobile' : 'web';
    // first, while the companies still say whose subscription is whose: nobody may be charged for deleted books
    if (deps.billing) {
      const going = (await core.accountDeletionPreview(deps.db, req.auth!.user.id)).filter((c) => c.erased).map((c) => c.id);
      await deps.billing.cancelAll(going);
    }
    const { storageKeys } = await core.deleteAccount(deps.db, req.auth!.user.id, channel);
    for (const key of storageKeys) await deps.files?.delete(key).catch((err) => console.error('could not delete a stored file', key, err));
    clearSessionCookie(res);
    res.status(204).end();
  });
  // a person's picture, for them and for anyone in a company with them; its address changes with the picture
  api.get('/users/:userId/avatar', requireSession, async (req, res) => {
    const found = await core.avatarForViewer(deps.db, req.auth!.user.id, String(req.params.userId));
    if (!found || !deps.files) core.fail('not_found', 'No picture.');
    await sendStored(res, deps.files!, found!, { inline: true });
  });
  api.post('/companies', requireSession, async (req, res) => {
    const input = body(req, z.object({ name: z.string().min(1).max(120), website: z.string().max(300).optional() }));
    const company = await core.createCompany(deps.db, req.auth!.user.id, { name: input.name, website: input.website });
    const website = company.website;
    const icon = website ? await iconSoon(deps.fetchIcon, website, (found) => core.setCompanyIcon(deps.db, company.id, website, found)) : null;
    // what the company does is read off the same site, for the categorizer; it lands on its own a little later
    if (website) await jobs.research({ companyId: company.id, name: company.name, website }).catch(() => undefined);
    res.status(201).json({ ...company, icon });
  });

  // an invitation link: anyone holding it may see what it offers; accepting needs the invited person signed in
  api.get('/invites/:token', async (req, res) => {
    const preview = await core.previewInvite(deps.db, String(req.params.token));
    if (!preview) throw new core.FlorinError('not_found', 'This invitation has expired, been used or been revoked. Ask for a new one.');
    // Keep the recipient's address private on previews.
    const forThem = req.auth?.user.email.trim().toLowerCase() === preview.email;
    res.json(forThem ? preview : { ...preview, email: core.maskEmail(preview.email) });
  });
  api.post('/invites/:token/accept', requireSession, async (req, res) => {
    // The membership transaction checks the verified address even when mail delivery is unavailable.
    const { companyId } = await core.acceptInvite(deps.db, req.auth!.user, String(req.params.token));
    const company = (await core.listCompanies(deps.db, req.auth!.user.id)).find((c) => c.id === companyId);
    res.json(company);
  });

  // customer service: the companies that allow it to see their books, for a super user to find one. To anyone
  // else there is no such page.
  api.get('/support/companies', requireSession, async (req, res) => {
    if (!req.auth!.superuser) throw new core.FlorinError('not_found', 'No such endpoint.');
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : undefined;
    res.json(await core.listSupportCompanies(deps.db, req.auth!.user.id, q));
  });

  for (const router of mounts.api ?? []) api.use(router);
  api.use('/c/:companyId', companyRoutes(deps));
  api.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'No such endpoint.' } });
  });

  app.use('/api', api);

  if (mounts.webDir) serveWeb(app, mounts.webDir);

  app.use(errorHandler(deps.production));
  return app;
}

export { SESSION_COOKIE };
