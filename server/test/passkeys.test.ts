import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { socialRouter } from '../src/social';
import { SoftKey } from './softkey';

/**
 * Passkeys and security keys, against authenticators in software that make
 * real keys and real signatures (see softkey.ts). Nothing here is mocked: the
 * server's own checks decide every case.
 */
let db: core.Db;
let server: Server;
let base: string;

const WEB = 'http://web.test';
const PASSWORD = 'correct horse battery';

interface Opts {
  body?: unknown;
  cookie?: string;
  mobile?: boolean;
  token?: string;
}

async function call(method: string, path: string, opts: Opts = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.mobile) headers['x-florin-client'] = 'mobile';
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${base}/api${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: any = text ? JSON.parse(text) : null;
  const cookie = res.headers.getSetCookie().find((c) => c.startsWith('florin_session=') && !c.startsWith('florin_session=;'))?.split(';')[0];
  return { status: res.status, data, cookie };
}
const post = (path: string, body: unknown, opts: Opts = {}) => call('POST', path, { ...opts, body });

let people = 0;
/** A new account with a password, signed in. */
async function person() {
  const email = `person${++people}@example.com`;
  const res = await post('/auth/signup', { email, name: `Person ${people}`, password: PASSWORD });
  expect(res.status).toBe(201);
  return { email, cookie: res.cookie!, id: res.data.user.id as string };
}

/** Put `key` on the account behind `cookie`. */
async function register(cookie: string, key: SoftKey, kind: 'passkey' | 'security_key', name = 'My key') {
  const begun = await post('/account/keys/options', { kind }, { cookie });
  expect(begun.status).toBe(200);
  return post('/account/keys', { ticket: begun.data.ticket, name, response: key.create(begun.data.options) }, { cookie });
}

const passkey = () => new SoftKey({ origin: WEB, userVerification: true, discoverable: true, transports: ['internal'] });
const yubikey = () => new SoftKey({ origin: WEB, counts: true });

/** Password, then the key. Returns the result of the last step. */
async function logInWithKey(email: string, key: SoftKey, opts: Opts = {}) {
  const first = await post('/auth/login', { email, password: PASSWORD }, opts);
  const ticket = first.data.secondStep.ticket as string;
  const asked = await post('/auth/second-step/options', { ticket });
  return post('/auth/second-step/verify', { ticket, response: key.get(asked.data.options) }, opts);
}

beforeAll(async () => {
  db = await core.connect();
  await core.migrate(db);
  const deps: Deps = {
    db,
    webUrl: WEB,
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    model: null,
    ask: null,
    messaging: { configured: false, lineNumber: null, assign: async () => null },
  };
  // the social router owns /api/auth/handoff, which the phone app's sign-ins end with
  server = createApp(deps, { root: [socialRouter(deps, {})] }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  await db?.close();
});

describe('passkeys', () => {
  it('registers a passkey and signs in with it, with no email or password', async () => {
    const me = await person();
    const key = passkey();
    const added = await register(me.cookie, key, 'passkey', 'MacBook');
    expect(added.status).toBe(201);
    expect(added.data.credential).toMatchObject({ kind: 'passkey', name: 'MacBook' });
    // a passkey is not a second step, so no recovery codes come with it
    expect(added.data.recoveryCodes).toBeUndefined();

    const begun = await post('/auth/passkey/options', {});
    // the browser is not told whose passkey to ask for
    expect(begun.data.options.allowCredentials ?? []).toEqual([]);
    expect(begun.data.options.userVerification).toBe('required');
    expect(begun.data.options.rpId).toBe('web.test');

    const done = await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: key.get(begun.data.options) });
    expect(done.status).toBe(201);
    expect(done.data.user.email).toBe(me.email);
    expect((await call('GET', '/me', { cookie: done.cookie })).data.user.id).toBe(me.id);

    const listed = await call('GET', '/account/security', { cookie: me.cookie });
    expect(listed.data).toMatchObject({ hasPassword: true, providers: [], securityKeys: [], recoveryCodesLeft: 0 });
    expect(listed.data.passkeys).toHaveLength(1);
    expect(listed.data.passkeys[0].lastUsedAt).not.toBeNull();
    // what the account screen gets never includes key material
    expect(JSON.stringify(listed.data)).not.toMatch(/publicKey|credentialId/);
  });

  it('will not register a passkey whose device did not check its owner', async () => {
    const me = await person();
    const res = await register(me.cookie, new SoftKey({ origin: WEB, discoverable: true }), 'passkey');
    expect(res.status).toBe(400);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.passkeys).toEqual([]);
  });

  it('refuses a key that answers from another site', async () => {
    const me = await person();
    const phished = new SoftKey({ origin: 'http://web.test.evil.example', userVerification: true, discoverable: true });
    expect((await register(me.cookie, phished, 'passkey')).status).toBe(400);
  });

  it('checks each challenge once', async () => {
    const me = await person();
    const key = passkey();
    await register(me.cookie, key, 'passkey');
    const begun = await post('/auth/passkey/options', {});
    const answer = key.get(begun.data.options);
    expect((await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: answer })).status).toBe(201);
    // the same answer again, and an answer to a ticket that was never issued
    expect((await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: answer })).status).toBe(401);
    expect((await post('/auth/passkey/verify', { ticket: randomBytes(32).toString('base64url'), response: answer })).status).toBe(401);
  });

  it('does not sign anyone in with a passkey it has never seen', async () => {
    const begun = await post('/auth/passkey/options', {});
    const stranger = passkey();
    stranger.create({ challenge: 'x', rp: { id: 'web.test' }, user: { id: 'nobody' } });
    const res = await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: stranger.get(begun.data.options) });
    expect(res.status).toBe(401);
    expect(res.cookie).toBeUndefined();
  });

  it('needs a session to add a key, and the session that asked', async () => {
    expect((await post('/account/keys/options', { kind: 'passkey' })).status).toBe(401);
    const [a, b] = [await person(), await person()];
    const begun = await post('/account/keys/options', { kind: 'passkey' }, { cookie: a.cookie });
    const res = await post('/account/keys', { ticket: begun.data.ticket, name: 'Mine now', response: passkey().create(begun.data.options) }, { cookie: b.cookie });
    expect(res.status).toBe(400);
    expect((await call('GET', '/account/security', { cookie: b.cookie })).data.passkeys).toEqual([]);
  });

  it('does not register the same key twice', async () => {
    const me = await person();
    const key = passkey();
    expect((await register(me.cookie, key, 'passkey')).status).toBe(201);
    const begun = await post('/account/keys/options', { kind: 'passkey' }, { cookie: me.cookie });
    expect(begun.data.options.excludeCredentials).toHaveLength(1);
    expect(() => key.create(begun.data.options)).toThrow(/already registered/);
  });

  it('renames and removes a passkey, but keeps the last way into an account', async () => {
    const me = await person();
    const [first, second] = [passkey(), passkey()];
    const one = (await register(me.cookie, first, 'passkey', 'One')).data.credential;
    const two = (await register(me.cookie, second, 'passkey', 'Two')).data.credential;

    expect((await call('PATCH', `/account/keys/${one.id}`, { cookie: me.cookie, body: { name: 'Laptop' } })).status).toBe(204);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.passkeys.map((k: { name: string }) => k.name)).toEqual(['Laptop', 'Two']);

    // someone else cannot remove it
    const other = await person();
    expect((await call('DELETE', `/account/keys/${one.id}`, { cookie: other.cookie })).status).toBe(404);

    // with the password gone, as after joining a Google identity and then losing it, one passkey must stay
    await db.query(`update users set password_hash = null where id = $1`, [me.id]);
    expect((await call('DELETE', `/account/keys/${one.id}`, { cookie: me.cookie })).status).toBe(200);
    const last = await call('DELETE', `/account/keys/${two.id}`, { cookie: me.cookie });
    expect(last.status).toBe(409);
    expect(last.data.error.message).toMatch(/only way into your account/);

    // the removed passkey no longer signs in; the kept one does
    const begun = await post('/auth/passkey/options', {});
    expect((await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: first.get(begun.data.options) })).status).toBe(401);
    const again = await post('/auth/passkey/options', {});
    expect((await post('/auth/passkey/verify', { ticket: again.data.ticket, response: second.get(again.data.options) })).status).toBe(201);
  });
});

describe('a security key as the second step', () => {
  it('hands over recovery codes with the first key, and asks for a key after the password from then on', async () => {
    const me = await person();
    const key = yubikey();
    const added = await register(me.cookie, key, 'security_key', 'YubiKey 5C');
    expect(added.status).toBe(201);
    expect(added.data.recoveryCodes).toHaveLength(10);
    expect(added.data.recoveryCodes[0]).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    // only hashes are kept
    const stored = await db.query<{ code_hash: string }>(`select code_hash from recovery_codes where user_id = $1`, [me.id]);
    expect(stored.map((r) => r.code_hash)).not.toContain(added.data.recoveryCodes[0]);

    // a spare key does not replace the codes
    expect((await register(me.cookie, yubikey(), 'security_key', 'Spare')).data.recoveryCodes).toBeUndefined();

    const first = await post('/auth/login', { email: me.email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.cookie).toBeUndefined();
    expect(first.data.user).toBeUndefined();
    const ticket = first.data.secondStep.ticket;
    // the ticket is not a session
    expect((await call('GET', '/me', { token: ticket })).status).toBe(401);

    const asked = await post('/auth/second-step/options', { ticket });
    expect(asked.data.options.allowCredentials).toHaveLength(2);
    expect(asked.data.options.userVerification).toBe('discouraged');
    expect(asked.data).toMatchObject({ recoveryCodes: true, toApp: false });

    const done = await post('/auth/second-step/verify', { ticket, response: key.get(asked.data.options) });
    expect(done.status).toBe(201);
    expect(done.data.user.email).toBe(me.email);
    expect((await call('GET', '/me', { cookie: done.cookie })).status).toBe(200);
    // the ticket is spent
    expect((await post('/auth/second-step/options', { ticket })).status).toBe(401);
  });

  it('still refuses a wrong password, and says no more than before', async () => {
    const me = await person();
    await register(me.cookie, yubikey(), 'security_key');
    const res = await post('/auth/login', { email: me.email, password: 'not the password' });
    expect(res.status).toBe(401);
    expect(res.data.secondStep).toBeUndefined();
  });

  it('refuses a key that belongs to someone else, and a key it has never seen', async () => {
    const [me, other] = [await person(), await person()];
    const [mine, theirs] = [yubikey(), yubikey()];
    await register(me.cookie, mine, 'security_key');
    await register(other.cookie, theirs, 'security_key');

    const ticket = (await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep.ticket;
    const asked = await post('/auth/second-step/options', { ticket });
    // their key, made to answer my challenge
    const forged = theirs.get({ challenge: asked.data.options.challenge, rpId: 'web.test', allowCredentials: theirs.ids });
    const res = await post('/auth/second-step/verify', { ticket, response: forged });
    expect(res.status).toBe(401);
    expect(res.cookie).toBeUndefined();

    // and a key nobody registered
    const again = await post('/auth/second-step/options', { ticket });
    const stranger = yubikey();
    stranger.create({ challenge: 'x', rp: { id: 'web.test' }, user: { id: 'nobody' } });
    const unknown = stranger.get({ challenge: again.data.options.challenge, rpId: 'web.test', allowCredentials: stranger.ids });
    expect((await post('/auth/second-step/verify', { ticket, response: unknown })).status).toBe(401);

    // my own key still finishes the same sign-in
    const last = await post('/auth/second-step/options', { ticket });
    expect((await post('/auth/second-step/verify', { ticket, response: mine.get(last.data.options) })).status).toBe(201);
  });

  it('gives up on a sign-in after too many wrong answers', async () => {
    const me = await person();
    const key = yubikey();
    const codes = (await register(me.cookie, key, 'security_key')).data.recoveryCodes as string[];
    const ticket = (await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep.ticket;
    for (let i = 0; i < 6; i += 1) {
      const res = await post('/auth/second-step/recovery', { ticket, code: 'AAAA-AAAA-AAAA' });
      expect(res.status).toBe(401);
      expect(res.data.error.message).toMatch(/not right/);
    }
    // the seventh try ends it, even with a real code
    const res = await post('/auth/second-step/recovery', { ticket, code: codes[0] });
    expect(res.status).toBe(401);
    expect(res.data.error.message).toMatch(/Too many tries/);
    // the code itself was not spent, and a fresh sign-in still works
    expect((await logInWithKey(me.email, key)).status).toBe(201);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.recoveryCodesLeft).toBe(10);
  });

  it('accepts a recovery code once in place of a key', async () => {
    const me = await person();
    const codes = (await register(me.cookie, yubikey(), 'security_key')).data.recoveryCodes as string[];
    const signIn = async (code: string) => {
      const ticket = (await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep.ticket;
      return post('/auth/second-step/recovery', { ticket, code });
    };
    // typed in lower case and without the dashes
    const used = await signIn(codes[3]!.toLowerCase().replaceAll('-', ''));
    expect(used.status).toBe(201);
    expect(used.cookie).toBeDefined();
    expect((await signIn(codes[3]!)).status).toBe(401);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.recoveryCodesLeft).toBe(9);

    // a new set replaces the old one
    const fresh = await post('/account/recovery-codes', {}, { cookie: me.cookie });
    expect(fresh.data.codes).toHaveLength(10);
    expect((await signIn(codes[4]!)).status).toBe(401);
    expect((await signIn(fresh.data.codes[0])).status).toBe(201);
  });

  it('refuses a key whose counter went backwards, which is what a copy of a key looks like', async () => {
    const me = await person();
    const key = yubikey();
    await register(me.cookie, key, 'security_key');
    expect((await logInWithKey(me.email, key)).status).toBe(201);
    expect((await logInWithKey(me.email, key)).status).toBe(201);
    key.counter = 1;
    expect((await logInWithKey(me.email, key)).status).toBe(401);
  });

  it('lets a passkey sign in on its own even when the account has a security key, and answer the second step', async () => {
    const me = await person();
    const [pass, hard] = [passkey(), yubikey()];
    await register(me.cookie, pass, 'passkey');
    await register(me.cookie, hard, 'security_key');

    const begun = await post('/auth/passkey/options', {});
    const direct = await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: pass.get(begun.data.options) });
    expect(direct.status).toBe(201);
    expect(direct.cookie).toBeDefined();

    expect((await logInWithKey(me.email, pass)).status).toBe(201);
  });

  it('does not let a security key stand in for a passkey', async () => {
    const me = await person();
    // a hardware key that happens to keep credentials on itself and check a PIN, registered as a second step only
    const hard = new SoftKey({ origin: WEB, userVerification: true, discoverable: true, counts: true });
    await register(me.cookie, hard, 'security_key');
    const begun = await post('/auth/passkey/options', {});
    const res = await post('/auth/passkey/verify', { ticket: begun.data.ticket, response: hard.get(begun.data.options) });
    expect(res.status).toBe(401);
    expect(res.cookie).toBeUndefined();
  });

  it('ends the second step, and its recovery codes, when the last security key is removed', async () => {
    const me = await person();
    const [one, two] = [
      (await register(me.cookie, yubikey(), 'security_key')).data.credential,
      (await register(me.cookie, yubikey(), 'security_key')).data.credential,
    ];
    expect((await call('DELETE', `/account/keys/${one.id}`, { cookie: me.cookie })).data).toEqual({ secondStepEnded: false });
    expect((await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep).toBeDefined();

    expect((await call('DELETE', `/account/keys/${two.id}`, { cookie: me.cookie })).data).toEqual({ secondStepEnded: true });
    const res = await post('/auth/login', { email: me.email, password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.cookie).toBeDefined();
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.recoveryCodesLeft).toBe(0);
    // and no codes without a key to stand in for
    expect((await post('/account/recovery-codes', {}, { cookie: me.cookie })).status).toBe(409);
  });
});

describe('the phone app', () => {
  const verifier = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  it('passes the second step in the browser and gets its session through a single-use code', async () => {
    const me = await person();
    const key = yubikey();
    await register(me.cookie, key, 'security_key');

    const first = await post('/auth/login', { email: me.email, password: PASSWORD }, { mobile: true });
    expect(first.data.token).toBeUndefined();
    const ticket = first.data.secondStep.ticket;

    const sent = await post('/auth/browser-step', { purpose: 'second_step', ticket, redirect: 'florin://auth', challenge }, { mobile: true });
    // the ticket rides in the fragment, which browsers do not send to servers or keep in logs
    expect(sent.data.url).toBe(`${WEB}/login/verify#ticket=${ticket}`);

    // the web page, in the system browser
    const asked = await post('/auth/second-step/options', { ticket });
    expect(asked.data.toApp).toBe(true);
    const done = await post('/auth/second-step/verify', { ticket, response: key.get(asked.data.options) });
    expect(done.status).toBe(200);
    expect(done.cookie).toBeUndefined();
    const back = new URL(done.data.redirect);
    expect(back.protocol).toBe('florin:');

    // the app that began it swaps the code for its session, once
    const code = back.searchParams.get('code')!;
    const session = await post('/auth/handoff', { code, verifier }, { mobile: true });
    expect(session.status).toBe(201);
    expect((await call('GET', '/me', { token: session.data.token })).data.user.id).toBe(me.id);
    expect((await post('/auth/handoff', { code, verifier }, { mobile: true })).status).toBe(401);
  });

  it('signs in with a passkey through the browser', async () => {
    const me = await person();
    const key = passkey();
    await register(me.cookie, key, 'passkey');

    const sent = await post('/auth/browser-step', { purpose: 'passkey', redirect: 'florin://auth', challenge }, { mobile: true });
    const ticket = new URL(sent.data.url).hash.replace('#ticket=', '');
    expect(sent.data.url).toBe(`${WEB}/login/passkey#ticket=${ticket}`);

    const begun = await post('/auth/passkey/options', { ticket });
    expect(begun.data.ticket).toBe(ticket);
    const done = await post('/auth/passkey/verify', { ticket, response: key.get(begun.data.options) });
    expect(done.cookie).toBeUndefined();
    // another app that caught the link has the code but not the secret it is bound to
    const code = new URL(done.data.redirect).searchParams.get('code')!;
    expect((await post('/auth/handoff', { code, verifier: 'x'.repeat(40) }, { mobile: true })).status).toBe(401);
  });

  it('signs the app in through the web sign-in page', async () => {
    const me = await person();
    const sent = await post('/auth/browser-step', { purpose: 'sign_in', redirect: 'florin://auth', challenge }, { mobile: true });
    expect(sent.status).toBe(200);
    const page = new URL(sent.data.url);
    expect(`${page.origin}${page.pathname}`).toBe(`${WEB}/app/sign-in`);
    expect(page.searchParams.get('redirect')).toBe('florin://auth');
    expect(page.searchParams.get('challenge')).toBe(challenge);

    // nobody signed in on the web: nothing to hand over
    expect((await post('/auth/app-handoff', { redirect: 'florin://auth', challenge })).status).toBe(401);

    // signed in on the web page, it hands the session back to the app
    const done = await post('/auth/app-handoff', { redirect: 'florin://auth', challenge }, { cookie: me.cookie });
    expect(done.status).toBe(200);
    const back = new URL(done.data.redirect);
    expect(back.protocol).toBe('florin:');
    const code = back.searchParams.get('code')!;
    const session = await post('/auth/handoff', { code, verifier }, { mobile: true });
    expect(session.status).toBe(201);
    expect((await call('GET', '/me', { token: session.data.token })).data.user.id).toBe(me.id);
    expect((await post('/auth/handoff', { code, verifier }, { mobile: true })).status).toBe(401);
  });

  it('hands a web session only to the app, and only to a person', async () => {
    const me = await person();
    expect((await post('/auth/browser-step', { purpose: 'sign_in', redirect: 'https://evil.example/', challenge }, { mobile: true })).status).toBe(400);
    expect((await post('/auth/app-handoff', { redirect: 'https://evil.example/', challenge }, { cookie: me.cookie })).status).toBe(400);
    const key = await core.issueToken(db, { userId: me.id, kind: 'api_token', scopes: ['ledger:read'], name: 'script' });
    expect((await post('/auth/app-handoff', { redirect: 'florin://auth', challenge }, { token: key.token })).status).toBe(403);
  });

  it('will not send a finished sign-in anywhere but the app', async () => {
    const res = await post('/auth/browser-step', { purpose: 'passkey', redirect: 'https://evil.example/', challenge }, { mobile: true });
    expect(res.status).toBe(400);
    const second = await post('/auth/browser-step', { purpose: 'second_step', redirect: 'florin://auth', challenge }, { mobile: true });
    expect(second.status).toBe(400);
  });
});
