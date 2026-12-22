import type { Request, RequestHandler } from 'express';
import { FlorinError } from '@florin/core';

/**
 * Cloudflare Turnstile: a check, run by the sign-in and sign-up pages before they send a password, that a
 * person's browser is asking and not a script. The page gets a token from Cloudflare (usually without showing
 * anything) and sends it along; the server asks Cloudflare whether the token is good. A token works once and
 * for five minutes.
 *
 * Settings: TURNSTILE_SITE_KEY (public, given to the page) and TURNSTILE_SECRET_KEY. With neither, a
 * development server uses Cloudflare's test keys, which always pass, and a production server checks nothing.
 */
export interface Turnstile {
  /** The public key the page renders the widget with. */
  siteKey: string;
  /** Whether Cloudflare vouches for this token, from this address. */
  verify(token: string, ip: string | undefined): Promise<boolean>;
}

/** Cloudflare's published test keys: an invisible widget that always passes, and a secret that accepts it. */
export const TURNSTILE_TEST = { siteKey: '1x00000000000000000000BB', secretKey: '1x0000000000000000000000000000000AA' };

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function turnstile(siteKey: string, secretKey: string, opts: { lenientWhenUnreachable?: boolean } = {}): Turnstile {
  return {
    siteKey,
    async verify(token, ip) {
      const form = new URLSearchParams({ secret: secretKey, response: token });
      if (ip) form.set('remoteip', ip);
      try {
        const res = await fetch(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(8000) });
        const answer = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
        if (!answer.success) console.warn('Turnstile refused a token:', (answer['error-codes'] ?? []).join(', ') || `HTTP ${res.status}`);
        return answer.success === true;
      } catch (err) {
        // a laptop with no network can still sign in to its own server; a production server lets nobody past unchecked
        if (opts.lenientWhenUnreachable) {
          console.warn('Turnstile could not be reached; letting this attempt through (development only).');
          return true;
        }
        console.error('Turnstile could not be reached', err);
        return false;
      }
    },
  };
}

/**
 * Whether a browser sent this. Browsers put Origin on every POST a page makes and cannot be told not to, so a
 * page cannot skip the check; the phone app sends neither header and has no page to run the widget in. A script
 * can leave the headers out as easily, so whatever comes without them and without a token is not let through
 * freely: it goes to `unchecked`, a far smaller allowance per address than a vouched-for caller gets.
 */
const fromBrowser = (req: Request): boolean => Boolean(req.get('origin') || req.get('sec-fetch-site'));

/**
 * Refuse a sign-in or sign-up whose Turnstile token is not good, and a browser's that carries none. Anything
 * else with no token (the phone app, a script) is handed to `unchecked`, which decides how much of that one
 * address may do. A no-op when Turnstile is not set up.
 */
export function humanCheck(check: Turnstile | undefined, unchecked?: RequestHandler): RequestHandler {
  return async (req, res, next) => {
    if (!check) return next();
    const token: unknown = req.body?.turnstile;
    const sent = token !== undefined && token !== null && token !== '';
    if (!sent && !fromBrowser(req)) return unchecked ? unchecked(req, res, next) : next();
    if (typeof token !== 'string' || !token || token.length > 2048 || !(await check.verify(token, req.ip))) {
      throw new FlorinError('validation', 'We could not confirm this is a person’s browser. Reload the page and try again.');
    }
    next();
  };
}
