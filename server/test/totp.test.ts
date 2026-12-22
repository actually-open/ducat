import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { socialRouter } from '../src/social';
import { SoftKey } from './softkey';

/**
 * Authenticator apps (TOTP) as a second step: setting one up, signing in with its codes, and how it shares the
 * second step and the recovery codes with security keys.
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
    authPerDay: { signups: 10_000, logins: 10_000 },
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


const now = () => core.totpCounter();

/** Put an authenticator app on the account. Returns its secret and what the server answered. */
async function addApp(cookie: string, name = 'Phone') {
  const begun = await post('/account/authenticators/options', {}, { cookie });
  expect(begun.status).toBe(200);
  const secret = begun.data.secret as string;
  const res = await post('/account/authenticators', { ticket: begun.data.ticket, name, code: core.totpCode(secret, now()) }, { cookie });
  return { secret, res };
}

async function logInWithCode(email: string, code: string) {
  const first = await post('/auth/login', { email, password: PASSWORD });
  const ticket = first.data.secondStep.ticket as string;
  return { ticket, res: await post('/auth/second-step/totp', { ticket, code }) };
}

describe('TOTP codes', () => {
  // RFC 6238 appendix B, SHA-1, cut to six digits
  const rfc = core.base32Encode(Buffer.from('12345678901234567890'));
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC at %i seconds', (seconds, code) => {
    expect(core.totpCode(rfc, Math.floor(seconds / 30))).toBe(code);
    expect(core.matchTotp(rfc, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it('allows one step of clock drift and no more', () => {
    const at = 1_700_000_000_000;
    const step = core.totpCounter(at);
    expect(core.matchTotp(rfc, core.totpCode(rfc, step - 1), at)).toBe(step - 1);
    expect(core.matchTotp(rfc, core.totpCode(rfc, step + 1), at)).toBe(step + 1);
    expect(core.matchTotp(rfc, core.totpCode(rfc, step - 2), at)).toBeNull();
    expect(core.matchTotp(rfc, 'abcdef', at)).toBeNull();
  });

  it('round-trips base32', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 9]);
    expect(core.base32Decode(core.base32Encode(bytes))).toEqual(bytes);
  });
});

describe('authenticator apps', () => {
  it('sets one up, turns on the second step and hands over recovery codes', async () => {
    const me = await person();
    const begun = await post('/account/authenticators/options', {}, { cookie: me.cookie });
    expect(begun.data.uri).toMatch(/^otpauth:\/\/totp\/Ducat:person\d+%40example\.com\?secret=[A-Z2-7]{32}&issuer=Ducat/);

    // a wrong first code is refused, and nothing is saved
    const wrong = await post('/account/authenticators', { ticket: begun.data.ticket, name: 'Phone', code: '000000' }, { cookie: me.cookie });
    expect(wrong.status).toBe(400);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.authenticators).toEqual([]);

    const res = await post(
      '/account/authenticators',
      { ticket: begun.data.ticket, name: 'Phone', code: core.totpCode(begun.data.secret, now()) },
      { cookie: me.cookie },
    );
    expect(res.status).toBe(201);
    expect(res.data.authenticator).toMatchObject({ name: 'Phone', lastUsedAt: null });
    expect(res.data.authenticator.secret).toBeUndefined();
    expect(res.data.recoveryCodes).toHaveLength(10);

    const security = (await call('GET', '/account/security', { cookie: me.cookie })).data;
    expect(security.authenticators).toHaveLength(1);
    expect(security.recoveryCodesLeft).toBe(10);
    expect(JSON.stringify(security)).not.toContain(begun.data.secret);

    // the secret is stored encrypted
    const [row] = await db.query<{ secret: string }>(`select secret from totp_authenticators where user_id = $1`, [me.id]);
    expect(row!.secret).not.toContain(begun.data.secret);
    expect(row!.secret.startsWith('v1.')).toBe(true);

    // the ticket is spent
    const again = await post('/account/authenticators', { ticket: begun.data.ticket, name: 'Phone', code: core.totpCode(begun.data.secret, now()) }, { cookie: me.cookie });
    expect(again.status).toBe(400);
  });

  it('asks for a code after the password, and takes each code once', async () => {
    const me = await person();
    const { secret } = await addApp(me.cookie);

    const first = await post('/auth/login', { email: me.email, password: PASSWORD });
    expect(first.data.secondStep).toBeDefined();
    const asked = await post('/auth/second-step/options', { ticket: first.data.secondStep.ticket });
    expect(asked.data).toMatchObject({ authenticator: true, securityKey: false, recoveryCodes: true });

    // the code used to set the app up is already spent
    const reused = await post('/auth/second-step/totp', { ticket: first.data.secondStep.ticket, code: core.totpCode(secret, now()) });
    expect(reused.status).toBe(401);

    const next = core.totpCode(secret, now() + 1);
    const ok = await post('/auth/second-step/totp', { ticket: first.data.secondStep.ticket, code: next });
    expect(ok.status).toBe(201);
    expect(ok.data.user.email).toBe(me.email);

    // the same code cannot open a second sign-in
    expect((await logInWithCode(me.email, next)).res.status).toBe(401);
  });

  it('refuses wrong codes and gives up after too many', async () => {
    const me = await person();
    const { secret } = await addApp(me.cookie);
    const ticket = (await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep.ticket;
    for (let i = 0; i < 6; i += 1) {
      const res = await post('/auth/second-step/totp', { ticket, code: '000000' });
      expect(res.status).toBe(401);
    }
    const res = await post('/auth/second-step/totp', { ticket, code: core.totpCode(secret, now() + 1) });
    expect(res.status).toBe(401);
    expect(res.data.error.message).toMatch(/Too many tries/);
  });

  it('shares the second step and recovery codes with security keys', async () => {
    const me = await person();
    const key = new SoftKey({ origin: WEB, counts: true });
    const begun = await post('/account/keys/options', { kind: 'security_key' }, { cookie: me.cookie });
    const added = await post('/account/keys', { ticket: begun.data.ticket, name: 'YubiKey', response: key.create(begun.data.options) }, { cookie: me.cookie });
    expect(added.data.recoveryCodes).toHaveLength(10);

    // the second method does not make a new set
    const app = await addApp(me.cookie);
    expect(app.res.data.recoveryCodes).toBeUndefined();

    const ticket = (await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep.ticket;
    expect((await post('/auth/second-step/options', { ticket })).data).toMatchObject({ authenticator: true, securityKey: true });

    // removing the key leaves the app, so the second step and the codes stay
    const removedKey = await call('DELETE', `/account/keys/${added.data.credential.id}`, { cookie: me.cookie });
    expect(removedKey.data).toEqual({ secondStepEnded: false });
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.recoveryCodesLeft).toBe(10);

    // removing the app as well ends it
    const removedApp = await call('DELETE', `/account/authenticators/${app.res.data.authenticator.id}`, { cookie: me.cookie });
    expect(removedApp.data).toEqual({ secondStepEnded: true });
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.recoveryCodesLeft).toBe(0);
    expect((await post('/auth/login', { email: me.email, password: PASSWORD })).data.secondStep).toBeUndefined();
  });

  it('renames, and only touches the owner\'s apps', async () => {
    const me = await person();
    const other = await person();
    const { res } = await addApp(me.cookie);
    const id = res.data.authenticator.id as string;
    expect((await call('PATCH', `/account/authenticators/${id}`, { cookie: me.cookie, body: { name: '1Password' } })).status).toBe(204);
    expect((await call('GET', '/account/security', { cookie: me.cookie })).data.authenticators[0].name).toBe('1Password');
    expect((await call('PATCH', `/account/authenticators/${id}`, { cookie: other.cookie, body: { name: 'Mine' } })).status).toBe(404);
    expect((await call('DELETE', `/account/authenticators/${id}`, { cookie: other.cookie })).status).toBe(404);
  });
});
