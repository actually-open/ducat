import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { socialRouter } from '../src/social';
import { SoftKey } from './softkey';

/**
 * Sign-in with Google, against a stand-in for Google: a key pair of our own,
 * and a fetch that answers its token and key endpoints. Nothing leaves the machine.
 */
let db: core.Db;
let server: Server;
let base: string;

const CLIENT_ID = 'florin-test.apps.example';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'key-1', alg: 'RS256', use: 'sig' };
const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** What "Google" will say about the next person who signs in. */
let person: Record<string, unknown> = {};
let tokenRequests: URLSearchParams[] = [];

function idToken(claims: Record<string, unknown>): string {
  const head = b64({ alg: 'RS256', kid: 'key-1', typ: 'JWT' });
  const payload = b64({ iss: 'https://accounts.google.com', aud: CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 600, ...claims });
  return `${head}.${payload}.${sign('RSA-SHA256', Buffer.from(`${head}.${payload}`), privateKey).toString('base64url')}`;
}

/** The nonce the app sent to Google, which Google must echo inside the token. */
let sentNonce = '';
const fakeFetch = (async (url: string, init?: RequestInit) => {
  if (String(url).includes('/certs')) return new Response(JSON.stringify({ keys: [jwk] }));
  const form = new URLSearchParams(String(init?.body));
  tokenRequests.push(form);
  return new Response(JSON.stringify({ id_token: idToken({ nonce: sentNonce, ...person }) }));
}) as typeof fetch;

const get = (path: string, cookie?: string) =>
  fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });

/** Begin a sign-in: returns the state cookie and what was sent to Google. */
async function start(query = '') {
  const res = await get(`/api/auth/google/start${query}`);
  expect(res.status).toBe(303);
  const to = new URL(res.headers.get('location')!);
  sentNonce = to.searchParams.get('nonce')!;
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, to, state: to.searchParams.get('state')! };
}

/** Run a whole web sign-in as `who`; returns where the browser lands and its cookies. */
async function signIn(who: Record<string, unknown>, query = '') {
  person = who;
  const begun = await start(query);
  const res = await get(`/api/auth/google/callback?code=abc&state=${begun.state}`, begun.cookie);
  expect(res.status).toBe(303);
  const session = res.headers.getSetCookie().find((c) => c.startsWith('florin_session='))?.split(';')[0];
  return { location: res.headers.get('location')!, session };
}

beforeAll(async () => {
  db = await core.connect();
  await core.migrate(db);
  const deps: Deps = {
    db,
    webUrl: 'http://web.test',
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    authPerDay: { signups: 10_000, logins: 10_000 },
    model: null,
    ask: null,
    messaging: { configured: false, lineNumber: null, assign: async () => null },
  };
  const app = createApp(deps, {
    root: [socialRouter(deps, { google: { clientId: CLIENT_ID, clientSecret: 'secret' }, fetch: fakeFetch })],
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  await db?.close();
});

/** A response body, read loosely: these tests assert on its shape themselves. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: globalThis.Response): Promise<any> => res.json();

describe('sign-in with Google', () => {
  it('says which providers are set up', async () => {
    const res = await json(await get('/api/auth/providers'));
    expect(res.providers).toEqual([
      { id: 'google', name: 'Google', enabled: true },
      { id: 'apple', name: 'Apple', enabled: false },
    ]);
  });

  it('sends the browser to Google with a state, a nonce and a PKCE challenge', async () => {
    const { to, cookie } = await start();
    expect(to.origin + to.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(to.searchParams.get('client_id')).toBe(CLIENT_ID);
    expect(to.searchParams.get('redirect_uri')).toBe('http://web.test/api/auth/google/callback');
    expect(to.searchParams.get('scope')).toBe('openid email profile');
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    expect(to.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookie).toMatch(/^florin_oauth=/);
  });

  it('creates an account on first sign-in and recognises the person afterwards', async () => {
    tokenRequests = [];
    const first = await signIn({ sub: 'g-100', email: 'Ada@Example.test', email_verified: true, name: 'Ada Lovelace' });
    expect(first.location).toBe('http://web.test/');
    expect(tokenRequests[0]!.get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const me = await json(await get('/api/me', first.session));
    expect(me.user).toMatchObject({ email: 'ada@example.test', name: 'Ada Lovelace' });
    expect(me.companies).toEqual([]);

    // the same Google account, even after its email changes, is the same person
    const again = await signIn({ sub: 'g-100', email: 'ada.new@example.test', email_verified: true });
    const meAgain = await json(await get('/api/me', again.session));
    expect(meAgain.user.id).toBe(me.user.id);
    expect(await db.query(`select 1 from users`)).toHaveLength(1);
  });

  it('lands on the page the sign-in started from, and only on our own site', async () => {
    const ok = await signIn({ sub: 'g-100', email: 'ada@example.test', email_verified: true }, '?next=/oauth/consent%3Fid%3D1');
    expect(ok.location).toBe('http://web.test/oauth/consent?id=1');
    const evil = await signIn({ sub: 'g-100', email: 'ada@example.test', email_verified: true }, '?next=//evil.test/');
    expect(evil.location).toBe('http://web.test/');
  });

  it('refuses a callback whose state this browser was not given', async () => {
    person = { sub: 'g-200', email: 'eve@example.test', email_verified: true };
    const mine = await start();
    const res = await get(`/api/auth/google/callback?code=abc&state=someone-elses`, mine.cookie);
    expect(res.headers.get('location')).toBe('http://web.test/login?error=expired&provider=google');
    const noCookie = await get(`/api/auth/google/callback?code=abc&state=${mine.state}`);
    expect(noCookie.headers.get('location')).toBe('http://web.test/login?error=expired&provider=google');
    expect(await db.query(`select 1 from users where email = 'eve@example.test'`)).toEqual([]);
  });

  it('refuses a token that was not signed for this sign-in', async () => {
    person = { sub: 'g-300', email: 'mallory@example.test', email_verified: true, aud: 'another-app' };
    const wrongAudience = await start();
    const a = await get(`/api/auth/google/callback?code=abc&state=${wrongAudience.state}`, wrongAudience.cookie);
    expect(a.headers.get('location')).toBe('http://web.test/login?error=failed&provider=google');

    person = { sub: 'g-300', email: 'mallory@example.test', email_verified: true, nonce: 'replayed' };
    const wrongNonce = await start();
    const b = await get(`/api/auth/google/callback?code=abc&state=${wrongNonce.state}`, wrongNonce.cookie);
    expect(b.headers.get('location')).toBe('http://web.test/login?error=failed&provider=google');
    expect(await db.query(`select 1 from users where email = 'mallory@example.test'`)).toEqual([]);
  });

  it('says so when the person backs out at Google', async () => {
    const begun = await start();
    const res = await get(`/api/auth/google/callback?error=access_denied&state=${begun.state}`, begun.cookie);
    expect(res.headers.get('location')).toBe('http://web.test/login?error=cancelled&provider=google');
  });

  it('joins an existing account by verified email, and retires its password and sessions', async () => {
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'grace@example.test', name: 'Grace', password: 'correct-horse-battery' }),
    });
    const oldSession = signup.headers.get('set-cookie')!.split(';')[0]!;

    const res = await signIn({ sub: 'g-400', email: 'grace@example.test', email_verified: true, hd: 'example.test', name: 'Grace H' });
    expect(res.location).toBe('http://web.test/?linked=google');
    expect((await json(await get('/api/me', res.session))).user.name).toBe('Grace');
    // whoever set that password may not have been Grace: it and the session it opened stop working
    expect((await get('/api/me', oldSession)).status).toBe(401);
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'grace@example.test', password: 'correct-horse-battery' }),
    });
    expect(login.status).toBe(401);
  });

  it('does not join an account on an email the provider has not verified', async () => {
    await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'linus@example.test', name: 'Linus', password: 'correct-horse-battery' }),
    });
    const res = await signIn({ sub: 'g-500', email: 'linus@example.test', email_verified: false });
    expect(res.location).toBe('http://web.test/login?error=email_exists&provider=google');
    expect(res.session).toBeUndefined();
  });

  it('does not join an account on the word of Google about an address outside Gmail and Workspace', async () => {
    await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'margaret@example.test', name: 'Margaret', password: 'correct-horse-battery' }),
    });
    // verified once, but example.test is neither gmail.com nor a Workspace domain (no hd)
    const res = await signIn({ sub: 'g-510', email: 'margaret@example.test', email_verified: true });
    expect(res.location).toBe('http://web.test/login?error=email_exists&provider=google');
    expect(res.session).toBeUndefined();
  });

  it('withdraws every key whoever set the password left behind when the real owner signs in with Google', async () => {
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'hedy@example.test', name: 'Hedy', password: 'correct-horse-battery', companyName: 'Hedy Co' }),
    });
    const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    const company = (await json(signup)).companies[0].id;
    const made = await fetch(`${base}/api/c/${company}/tokens`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'left behind', scopes: ['ledger:read'] }),
    });
    const apiToken = (await json(made)).token as string;
    const asKey = () => fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${apiToken}` } });
    expect((await asKey()).status).toBe(200);

    const res = await signIn({ sub: 'g-520', email: 'hedy@example.test', email_verified: true, hd: 'example.test' });
    expect(res.location).toBe('http://web.test/?linked=google');
    expect((await asKey()).status).toBe(401);
  });

  it('adds Google to an account that confirmed its address, and leaves its password alone', async () => {
    await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'annie@example.test', name: 'Annie', password: 'correct-horse-battery' }),
    });
    await db.query(`update users set email_verified_at = now() where email = 'annie@example.test'`);
    const res = await signIn({ sub: 'g-540', email: 'annie@example.test', email_verified: true, hd: 'example.test' });
    expect(res.location).toBe('http://web.test/?linked=google');
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'annie@example.test', password: 'correct-horse-battery' }),
    });
    expect(login.status).toBe(201);
  });

  it('does not hand an account behind a security key to Google', async () => {
    const key = new SoftKey({ origin: 'http://web.test', counts: true });
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'barbara@example.test', name: 'Barbara', password: 'correct-horse-battery' }),
    });
    const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    const post = (path: string, body: unknown) =>
      fetch(`${base}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    const begun = await json(await post('/account/keys/options', { kind: 'security_key' }));
    expect((await post('/account/keys', { ticket: begun.ticket, name: 'YubiKey', response: key.create(begun.options) })).status).toBe(201);

    const res = await signIn({ sub: 'g-530', email: 'barbara@example.test', email_verified: true, hd: 'example.test' });
    expect(res.location).toBe('http://web.test/login?error=email_exists&provider=google');
    // the password still works, and still asks for the key
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'barbara@example.test', password: 'correct-horse-battery' }),
    });
    expect((await json(login)).secondStep).toBeTruthy();
  });

  it('sends a provider that is not set up back with a reason', async () => {
    const res = await get('/api/auth/apple/start');
    expect(res.headers.get('location')).toBe('http://web.test/login?error=not_configured&provider=apple');
  });
});

describe('sign-in from the phone app', () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redeem = (code: string, v: string) =>
    fetch(`${base}/api/auth/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-florin-client': 'mobile' },
      body: JSON.stringify({ code, verifier: v }),
    });

  async function phoneSignIn() {
    person = { sub: 'g-600', email: 'katherine@example.test', email_verified: true, name: 'Katherine' };
    const begun = await start(`?client=mobile&redirect=${encodeURIComponent('florin://auth')}&challenge=${challenge}`);
    const res = await get(`/api/auth/google/callback?code=abc&state=${begun.state}`, begun.cookie);
    const to = new URL(res.headers.get('location')!);
    expect(to.protocol).toBe('florin:');
    // the browser is not signed in: only the app, with its secret, gets a session
    expect(res.headers.getSetCookie().some((c) => c.startsWith('florin_session='))).toBe(false);
    return to.searchParams.get('code')!;
  }

  it('hands the app a code that it swaps, once, for a session token', async () => {
    const code = await phoneSignIn();
    const res = await redeem(code, verifier);
    expect(res.status).toBe(201);
    const session = await json(res);
    expect(session.user.email).toBe('katherine@example.test');
    const me = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${session.token}` } });
    expect(me.status).toBe(200);
    expect((await redeem(code, verifier)).status).toBe(401);
  });

  it('refuses the code to anyone without the secret the app started with', async () => {
    const code = await phoneSignIn();
    expect((await redeem(code, randomBytes(32).toString('base64url'))).status).toBe(401);
    // and a wrong guess uses the code up
    expect((await redeem(code, verifier)).status).toBe(401);
  });

  it('only returns to the app itself', async () => {
    const res = await get(`/api/auth/google/start?client=mobile&redirect=${encodeURIComponent('https://evil.test/')}&challenge=${challenge}`);
    expect(res.status).toBe(400);
  });
});

describe('an account with a security key', () => {
  const who = { sub: 'g-700', email: 'grace@example.test', email_verified: true, hd: 'example.test', name: 'Grace' };
  const key = new SoftKey({ origin: 'http://web.test', counts: true });
  const send = (path: string, body: unknown, cookie?: string) =>
    fetch(`${base}/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    });
  const ticketIn = (location: string): string => {
    expect(location.startsWith('http://web.test/login/verify#ticket=')).toBe(true);
    return location.split('#ticket=')[1]!;
  };

  it('is asked for the key after Google, and is signed in only then', async () => {
    const first = await signIn(who);
    const begun = await json(await send('/account/keys/options', { kind: 'security_key' }, first.session));
    expect((await send('/account/keys', { ticket: begun.ticket, name: 'YubiKey', response: key.create(begun.options) }, first.session)).status).toBe(201);

    const second = await signIn(who, '?next=/c/abc/reports');
    // Google vouching for the person is no longer enough: no session yet
    expect(second.session).toBeUndefined();
    const ticket = ticketIn(second.location);

    const asked = await json(await send('/auth/second-step/options', { ticket }));
    expect(asked.toApp).toBe(false);
    const done = await send('/auth/second-step/verify', { ticket, response: key.get(asked.options) });
    expect(done.status).toBe(201);
    expect(done.headers.getSetCookie().some((c) => c.startsWith('florin_session='))).toBe(true);
    // the page they were headed for survives the extra step
    expect((await json(done)).next).toBe('/c/abc/reports');
  });

  it('is asked for it on the way into the phone app too', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    person = who;
    const begun = await start(`?client=mobile&redirect=${encodeURIComponent('florin://auth')}&challenge=${challenge}`);
    const res = await get(`/api/auth/google/callback?code=abc&state=${begun.state}`, begun.cookie);
    // not back to the app yet: the web app's page for the key comes first
    const ticket = ticketIn(res.headers.get('location')!);

    const asked = await json(await send('/auth/second-step/options', { ticket }));
    expect(asked.toApp).toBe(true);
    const done = await send('/auth/second-step/verify', { ticket, response: key.get(asked.options) });
    expect(done.headers.getSetCookie().some((c) => c.startsWith('florin_session='))).toBe(false);
    const back = new URL((await json(done)).redirect);
    expect(back.protocol).toBe('florin:');
    const session = await fetch(`${base}/api/auth/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-florin-client': 'mobile' },
      body: JSON.stringify({ code: back.searchParams.get('code'), verifier }),
    });
    expect(session.status).toBe(201);
    expect((await json(session)).user.email).toBe('grace@example.test');
  });

  it('refuses a tampered or unsigned florin_oauth cookie', async () => {
    const forged = Buffer.from(
      JSON.stringify({
        provider: 'google',
        state: 'forged-state',
        nonce: 'forged-nonce',
        verifier: 'forged-verifier',
        client: 'mobile',
        next: 'https://evil.test/steal',
        redirect: 'https://evil.test/steal',
        challenge: 'x'.repeat(43),
      }),
    ).toString('base64url');
    const res = await get('/api/auth/google/callback?code=abc&state=forged-state', `florin_oauth=${forged}`);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('http://web.test/login?error=expired&provider=google');
  });
});
