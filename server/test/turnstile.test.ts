import type { Request, RequestHandler } from 'express';
import { describe, expect, it } from 'vitest';
import { rateLimit } from '../src/http';
import { humanCheck, type Turnstile } from '../src/turnstile';

const check: Turnstile = { siteKey: 'site', verify: async (token) => token === 'good' };

/** Run the middleware on a made-up request: what it did. */
async function run(
  turnstile: Turnstile | undefined,
  headers: Record<string, string>,
  body: unknown,
  unchecked?: RequestHandler,
): Promise<'passed' | string> {
  const req = { body, ip: '203.0.113.9', get: (name: string) => headers[name.toLowerCase()] } as unknown as Request;
  try {
    let passed = false;
    await humanCheck(turnstile, unchecked)(req, {} as never, () => {
      passed = true;
    });
    return passed ? 'passed' : 'stopped';
  } catch (err) {
    return (err as Error).message;
  }
}

describe('Turnstile on sign-in and sign-up', () => {
  const browser = { origin: 'https://ducat.tax' };

  it('lets a browser through only with a token Cloudflare vouches for', async () => {
    expect(await run(check, browser, { email: 'a@b.co', turnstile: 'good' })).toBe('passed');
    expect(await run(check, browser, { email: 'a@b.co', turnstile: 'forged' })).toMatch(/could not confirm/);
    expect(await run(check, browser, { email: 'a@b.co' })).toMatch(/could not confirm/);
    expect(await run(check, { 'sec-fetch-site': 'same-origin' }, {})).toMatch(/could not confirm/);
  });

  it('does not ask the phone app, which has no page to run the widget in', async () => {
    expect(await run(check, {}, { email: 'a@b.co' })).toBe('passed');
  });

  it('holds whatever comes with no token and no browser headers to a small allowance', async () => {
    const unchecked = rateLimit(2, 60_000, undefined, { message: 'Try again tomorrow.' });
    expect(await run(check, {}, { email: 'a@b.co' }, unchecked)).toBe('passed');
    expect(await run(check, {}, { email: 'a@b.co' }, unchecked)).toBe('passed');
    expect(await run(check, {}, { email: 'a@b.co' }, unchecked)).toBe('Try again tomorrow.');
    // a browser with a good token is not counted against it
    expect(await run(check, browser, { turnstile: 'good' }, unchecked)).toBe('passed');
  });

  it('checks a token that comes without browser headers rather than waving it through', async () => {
    expect(await run(check, {}, { turnstile: 'forged' })).toMatch(/could not confirm/);
    expect(await run(check, {}, { turnstile: 'good' })).toBe('passed');
  });

  it('asks nothing when Turnstile is not set up', async () => {
    expect(await run(undefined, browser, {})).toBe('passed');
  });
});
