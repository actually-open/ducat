import { createHash, createHmac, createPrivateKey, createPublicKey, type JsonWebKey, randomBytes, sign, timingSafeEqual, verify } from 'node:crypto';
import { type Request, type Response, Router } from 'express';
import * as core from '@florin/core';
import { z } from 'zod';
import { appRedirect as appLink, body, type Deps, rateLimit, setSessionCookie, withParams } from './http';
import { tellTeamSignedUp } from './slack';

/**
 * Sign-in with Google or Apple (OpenID Connect, authorization-code flow).
 *
 * The browser goes to /api/auth/<provider>/start, on to the provider, and back
 * to /api/auth/<provider>/callback, where the provider's id token is verified
 * and exchanged for a Ducat session. The web app gets its session cookie and
 * a redirect; the phone app, which runs the same flow in a system browser
 * sheet, gets a single-use code on its own URL scheme and swaps it for a
 * session token at /api/auth/handoff.
 */


/**
 * Whether the provider's word on an email address is enough to join an account that already uses it. Apple
 * checks the addresses it hands out. Google says email_verified for any address someone once confirmed, but
 * only owns the answer for Gmail and for Workspace domains (hd); an address at any other domain may since
 * have passed to someone else, so Google's guidance is not to link on it.
 */
export function vouchesForEmail(provider: 'google' | 'apple', claims: Record<string, unknown>): boolean {
  const verified = claims.email_verified === true || claims.email_verified === 'true';
  if (!verified) return false;
  if (provider === 'apple') return true;
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  return /@(gmail|googlemail)\.com$/.test(email) || (typeof claims.hd === 'string' && claims.hd !== '');
}

export interface SocialConfig {
  google?: { clientId: string; clientSecret: string };
  apple?: {
    /** The Services ID, for example com.example.florin.web. */
    clientId: string;
    teamId: string;
    keyId: string;
    /** The .p8 key's contents (PEM). */
    privateKey: string;
  };
  /** The phone app's URL scheme. */
  appScheme?: string;
  fetch?: typeof fetch;
}

interface Provider {
  id: core.IdentityProvider;
  name: string;
  issuers: string[];
  audience: string;
  jwksUrl: string;
  /** Apple posts the callback as a form from its own site, so the state cookie must be sent cross-site. */
  postsCallback: boolean;
  authorizeUrl(p: { redirectUri: string; state: string; nonce: string; challenge: string }): string;
  /** Swap the authorization code for an id token. */
  exchange(p: { code: string; redirectUri: string; verifier: string }): Promise<string>;
}

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');
const s256 = (value: string): string => createHash('sha256').update(value).digest('base64url');

/** Why a sign-in did not finish, as a short code the apps turn into a sentence. */
class SocialError extends Error {
  constructor(public code: 'cancelled' | 'not_configured' | 'failed' | 'email_exists' | 'no_email' | 'expired') {
    super(code);
  }
}

function providers(config: SocialConfig, doFetch: typeof fetch): Partial<Record<core.IdentityProvider, Provider>> {
  const tokenRequest = async (url: string, form: Record<string, string>): Promise<string> => {
    const res = await doFetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
    });
    const json = (await res.json().catch(() => ({}))) as { id_token?: unknown };
    if (!res.ok || typeof json.id_token !== 'string') throw new SocialError('failed');
    return json.id_token;
  };

  const out: Partial<Record<core.IdentityProvider, Provider>> = {};

  const google = config.google;
  if (google) {
    out.google = {
      id: 'google',
      name: 'Google',
      issuers: ['https://accounts.google.com', 'accounts.google.com'],
      audience: google.clientId,
      jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
      postsCallback: false,
      authorizeUrl: ({ redirectUri, state, nonce, challenge }) =>
        `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
          client_id: google.clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: 'openid email profile',
          state,
          nonce,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          prompt: 'select_account',
        })}`,
      exchange: ({ code, redirectUri, verifier }) =>
        tokenRequest('https://oauth2.googleapis.com/token', {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: google.clientId,
          client_secret: google.clientSecret,
          code_verifier: verifier,
        }),
    };
  }

  const apple = config.apple;
  if (apple) {
    // Apple has no fixed client secret: each request is signed with the team's key.
    const clientSecret = (): string => {
      const now = Math.floor(Date.now() / 1000);
      const head = b64url(JSON.stringify({ alg: 'ES256', kid: apple.keyId }));
      const claims = b64url(
        JSON.stringify({ iss: apple.teamId, iat: now, exp: now + 300, aud: 'https://appleid.apple.com', sub: apple.clientId }),
      );
      const signature = sign('sha256', Buffer.from(`${head}.${claims}`), {
        key: createPrivateKey(apple.privateKey.replace(/\\n/g, '\n')),
        dsaEncoding: 'ieee-p1363',
      });
      return `${head}.${claims}.${b64url(signature)}`;
    };
    out.apple = {
      id: 'apple',
      name: 'Apple',
      issuers: ['https://appleid.apple.com'],
      audience: apple.clientId,
      jwksUrl: 'https://appleid.apple.com/auth/keys',
      postsCallback: true,
      authorizeUrl: ({ redirectUri, state, nonce }) =>
        `https://appleid.apple.com/auth/authorize?${new URLSearchParams({
          client_id: apple.clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          // asking for name or email makes Apple answer with a form post
          response_mode: 'form_post',
          scope: 'name email',
          state,
          nonce,
        })}`,
      exchange: ({ code, redirectUri }) =>
        tokenRequest('https://appleid.apple.com/auth/token', {
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: apple.clientId,
          client_secret: clientSecret(),
        }),
    };
  }
  return out;
}

/** Checks an id token's signature against the provider's published keys, then its claims. */
function idTokenVerifier(doFetch: typeof fetch) {
  const cache = new Map<string, { keys: (JsonWebKey & { kid?: string })[]; at: number }>();
  const keysFor = async (url: string, kid: string) => {
    let entry = cache.get(url);
    // refetch when stale, or when the provider has rotated to a key we have not seen
    if (!entry || Date.now() - entry.at > 3_600_000 || !entry.keys.some((k) => k.kid === kid)) {
      const res = await doFetch(url);
      const json = (await res.json().catch(() => ({}))) as { keys?: (JsonWebKey & { kid?: string })[] };
      if (!res.ok || !Array.isArray(json.keys)) throw new SocialError('failed');
      entry = { keys: json.keys, at: Date.now() };
      cache.set(url, entry);
    }
    return entry.keys.find((k) => k.kid === kid);
  };

  return async (token: string, provider: Provider, nonce: string): Promise<Record<string, unknown>> => {
    const [head, payload, signature] = token.split('.');
    if (!head || !payload || !signature) throw new SocialError('failed');
    let header: { alg?: string; kid?: string };
    let claims: Record<string, unknown>;
    try {
      header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
      claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new SocialError('failed');
    }
    if (header.alg !== 'RS256' || !header.kid) throw new SocialError('failed');
    const jwk = await keysFor(provider.jwksUrl, header.kid);
    if (!jwk) throw new SocialError('failed');
    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${head}.${payload}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(signature, 'base64url'),
    );
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const now = Date.now() / 1000;
    if (
      !ok ||
      !provider.issuers.includes(String(claims.iss)) ||
      !audience.includes(provider.audience) ||
      typeof claims.exp !== 'number' ||
      claims.exp < now - 60 ||
      claims.nonce !== nonce ||
      typeof claims.sub !== 'string'
    ) {
      throw new SocialError('failed');
    }
    return claims;
  };
}

const COOKIE = 'florin_oauth';
const EPHEMERAL_COOKIE_KEY = randomBytes(32);

function cookieSigningKey(): Buffer {
  const secret = process.env.FLORIN_SECRET_KEY;
  return secret ? createHash('sha256').update('florin-oauth-cookie:').update(secret).digest() : EPHEMERAL_COOKIE_KEY;
}

function signPending(pending: Pending): string {
  const payload = b64url(JSON.stringify(pending));
  const sig = createHmac('sha256', cookieSigningKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** What the start step remembers in the browser until the provider sends it back. */
interface Pending {
  provider: core.IdentityProvider;
  state: string;
  nonce: string;
  verifier: string;
  client: 'web' | 'mobile';
  /** Web: the path to land on afterwards. */
  next: string;
  /** Mobile: where to send the code, and the hash of the secret that redeems it. */
  redirect?: string;
  challenge?: string;
}

function readPending(req: Request): Pending | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k !== COOKIE) continue;
    try {
      const raw = decodeURIComponent(v.join('='));
      const dot = raw.lastIndexOf('.');
      if (dot <= 0) return null;
      const payload = raw.slice(0, dot);
      const sig = Buffer.from(raw.slice(dot + 1), 'base64url');
      const expected = createHmac('sha256', cookieSigningKey()).update(payload).digest();
      if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
      return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Pending;
    } catch {
      return null;
    }
  }
  return null;
}

/** Only ever a path on our own site: never a way to bounce someone elsewhere. */
const safeNext = (value: unknown): string =>
  typeof value === 'string' && /^\/(?![/\\])[^\s]*$/.test(value) && value.length < 500 ? value : '/';

export function socialRouter(deps: Deps, config: SocialConfig): Router {
  const doFetch = config.fetch ?? fetch;
  const available = providers(config, doFetch);
  const verifyIdToken = idTokenVerifier(doFetch);
  const scheme = config.appScheme ?? 'florin';
  const router = Router();

  // The browser must come back to the host it left from, because that host holds the cookie made in /start
  // and is where the session cookie has to land: the web app's own address (which forwards /api here) for
  // the web app, this server's address for the phone app.
  const callbackUrl = (id: string, client: 'web' | 'mobile'): string =>
    `${client === 'mobile' ? deps.apiUrl : deps.webUrl}/api/auth/${id}/callback`;
  const cookieAttrs = (provider: Provider | undefined, maxAge: number): string =>
    [
      'Path=/api/auth',
      'HttpOnly',
      `Max-Age=${maxAge}`,
      ...(provider?.postsCallback ? ['SameSite=None', 'Secure'] : ['SameSite=Lax', ...(deps.production ? ['Secure'] : [])]),
    ].join('; ');

  const appRedirect = (value: unknown): string | null => appLink(value, deps.production, scheme);

  /** Send the person back to wherever the sign-in began, saying why it stopped. */
  const giveUp = (res: Response, pending: Pick<Pending, 'client' | 'redirect'> | null, code: SocialError['code'], provider: string): void => {
    const mobileTarget = pending?.client === 'mobile' ? appRedirect(pending.redirect) : null;
    const target = mobileTarget ?? `${deps.webUrl}/login`;
    res.redirect(303, withParams(target, { error: code, provider }));
  };

  router.get('/api/auth/providers', (_req, res) => {
    // In production only what works is listed. While developing, the rest are listed too, switched off, so the
    // sign-in pages can show the buttons and say what is missing.
    res.json({
      providers: (['google', 'apple'] as const)
        .map((id) => ({ id, name: id === 'google' ? 'Google' : 'Apple', enabled: !!available[id] }))
        .filter((p) => p.enabled || !deps.production),
    });
  });

  router.get('/api/auth/:provider/start', (req, res, next) => {
    const id = req.params.provider;
    if (id !== 'google' && id !== 'apple') return next();
    const mobile = req.query.client === 'mobile';
    const redirect = mobile ? appRedirect(req.query.redirect) : null;
    const challenge = typeof req.query.challenge === 'string' && /^[A-Za-z0-9_-]{43}$/.test(req.query.challenge) ? req.query.challenge : null;
    if (mobile && (!redirect || !challenge)) {
      res.status(400).json({ error: { code: 'validation', message: 'The app did not say where to return to.' } });
      return;
    }
    const provider = available[id];
    if (!provider) return giveUp(res, mobile ? { client: 'mobile', redirect: redirect! } : null, 'not_configured', id);

    const pending: Pending = {
      provider: id,
      state: b64url(randomBytes(24)),
      nonce: b64url(randomBytes(24)),
      verifier: b64url(randomBytes(32)),
      client: mobile ? 'mobile' : 'web',
      next: safeNext(req.query.next),
      ...(mobile ? { redirect: redirect!, challenge: challenge! } : {}),
    };
    res.append('Set-Cookie', `${COOKIE}=${signPending(pending)}; ${cookieAttrs(provider, 600)}`);
    res.redirect(
      303,
      provider.authorizeUrl({
        redirectUri: callbackUrl(id, pending.client),
        state: pending.state,
        nonce: pending.nonce,
        challenge: s256(pending.verifier),
      }),
    );
  });

  const callback = async (req: Request, res: Response, next: () => void): Promise<void> => {
    const id = req.params.provider;
    if (id !== 'google' && id !== 'apple') return next();
    const provider = available[id];
    const params = (req.method === 'POST' ? req.body : req.query) as Record<string, unknown>;
    const pending = readPending(req);
    res.append('Set-Cookie', `${COOKIE}=; ${cookieAttrs(provider, 0)}`);

    try {
      if (!provider) throw new SocialError('not_configured');
      // the state must match the one this browser was given: otherwise someone else began this sign-in
      if (!pending || pending.provider !== id || typeof params.state !== 'string' || params.state !== pending.state) {
        throw new SocialError('expired');
      }
      if (typeof params.error === 'string') throw new SocialError(/cancel|denied/.test(params.error) ? 'cancelled' : 'failed');
      if (typeof params.code !== 'string') throw new SocialError('failed');

      const idToken = await provider.exchange({ code: params.code, redirectUri: callbackUrl(id, pending.client), verifier: pending.verifier });
      const claims = await verifyIdToken(idToken, provider, pending.nonce);

      // Apple sends the person's name once, with the first callback, outside the token
      let name = typeof claims.name === 'string' ? claims.name : null;
      if (!name && typeof params.user === 'string') {
        try {
          const given = (JSON.parse(params.user) as { name?: { firstName?: string; lastName?: string } }).name;
          name = [given?.firstName, given?.lastName].filter(Boolean).join(' ') || null;
        } catch {
          // no name; the email's local part stands in
        }
      }

      let result: core.IdentitySignIn;
      try {
        result = await core.signInWithIdentity(deps.db, {
          provider: id,
          subject: claims.sub as string,
          email: typeof claims.email === 'string' ? claims.email : null,
          emailVerified: vouchesForEmail(id, claims),
          name,
        });
      } catch (err) {
        if (err instanceof core.FlorinError) throw new SocialError(err.code === 'conflict' ? 'email_exists' : 'no_email');
        throw err;
      }

      if (result.created) tellTeamSignedUp(deps.slack, { name: result.user.name, email: result.user.email, via: provider.name });
      const validRedirect = pending.client === 'mobile' ? appRedirect(pending.redirect) : null;
      const toApp = Boolean(validRedirect && pending.challenge);
      const nextPath = safeNext(pending.next);
      // An account with a security key is asked for it here too. The web app's verify page takes over, and
      // sends the person on to where this sign-in was headed: the page they wanted, or back into the phone app.
      if (await core.needsSecondStep(deps.db, result.user.id)) {
        const ticket = await core.createStep(deps.db, {
          purpose: 'second_step',
          userId: result.user.id,
          data: {
            via: id,
            ...(result.linked ? { linked: id } : {}),
            ...(toApp ? { redirect: validRedirect!, handoff: pending.challenge! } : { next: nextPath }),
          },
        });
        res.redirect(303, `${deps.webUrl}/login/verify#ticket=${ticket}`);
        return;
      }

      if (toApp) {
        const code = await core.createHandoff(deps.db, result.user.id, pending.challenge!);
        res.redirect(303, withParams(validRedirect!, { code, ...(result.linked ? { linked: id } : {}) }));
        return;
      }
      const session = await core.issueToken(deps.db, {
        userId: result.user.id,
        kind: 'session',
        scopes: core.ALL_SCOPES,
        name: `Web (${provider.name})`,
        ttlSeconds: 60 * 60 * 24 * 30,
      });
      setSessionCookie(res, session.token, deps.production);
      const landing = `${deps.webUrl}${nextPath}`;
      res.redirect(303, result.linked ? withParams(landing, { linked: id }) : landing);
    } catch (err) {
      if (!(err instanceof SocialError)) console.error(`[social] ${id} sign-in failed`, err);
      giveUp(res, pending, err instanceof SocialError ? err.code : 'failed', id);
    }
  };
  router.get('/api/auth/:provider/callback', callback);
  router.post('/api/auth/:provider/callback', callback);

  // the phone app swaps the code from its redirect for a session token
  const handoffLimit = rateLimit(30, 60_000);
  router.post('/api/auth/handoff', handoffLimit, async (req, res) => {
    const input = body(req, z.object({ code: z.string().min(20).max(200), verifier: z.string().min(20).max(200) }));
    const user = await core.redeemHandoff(deps.db, input.code, input.verifier);
    const session = await core.issueToken(deps.db, {
      userId: user.id,
      kind: 'session',
      scopes: core.ALL_SCOPES,
      name: 'Mobile app',
      ttlSeconds: 60 * 60 * 24 * 30,
    });
    res.status(201).json({ user, companies: await core.listCompanies(deps.db, user.id), token: session.token });
  });

  return router;
}
