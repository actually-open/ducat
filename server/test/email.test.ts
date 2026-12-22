import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { type Mail, resendMailer, verificationMail } from '../src/email';
import type { Deps } from '../src/http';

let db: core.Db;
let server: Server;
let base: string;
const sent: Mail[] = [];
let n = 0;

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
    sendMail: async (mail) => {
      sent.push(mail);
    },
  };
  server = createApp(deps).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  await db?.close();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (res: globalThis.Response): Promise<any> => res.json();
const call = (method: string, path: string, body?: unknown, cookie?: string) =>
  fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function signUp(companyName?: string) {
  n += 1;
  const email = `person${n}@example.test`;
  const res = await call('POST', '/auth/signup', { email, name: `Person ${n}`, password: 'correct-horse-battery', ...(companyName ? { companyName } : {}) });
  expect(res.status).toBe(201);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  return { email, cookie, session: await json(res) };
}

const tokenIn = (mail: Mail): string => /#token=([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;
const lastTo = (email: string): Mail => sent.filter((m) => m.to === email).at(-1)!;

describe('confirming an email address', () => {
  it('sends a link at sign-up, and the link confirms the address', async () => {
    const { email, cookie, session } = await signUp();
    expect(session.confirmEmail).toBe(email);
    const mail = lastTo(email);
    expect(mail.subject).toBe('Confirm your email for Ducat');
    expect(mail.text).toContain('http://web.test/verify-email#token=');
    expect((await json(await call('GET', '/me', undefined, cookie))).confirmEmail).toBe(email);

    const confirmed = await call('POST', '/auth/email/confirm', { token: tokenIn(mail) });
    expect(confirmed.status).toBe(200);
    expect((await json(confirmed)).email).toBe(email);
    expect((await json(await call('GET', '/me', undefined, cookie))).confirmEmail).toBeUndefined();

    // used once
    expect((await call('POST', '/auth/email/confirm', { token: tokenIn(mail) })).status).toBe(404);
    // and nothing more is sent to a confirmed address
    expect((await json(await call('POST', '/account/email/send', {}, cookie))).sent).toBe(false);
  });

  it('refuses a made-up link', async () => {
    expect((await call('POST', '/auth/email/confirm', { token: 'x'.repeat(43) })).status).toBe(404);
  });

  it('sends a fresh link on request, and limits how often', async () => {
    const { email, cookie } = await signUp();
    const before = sent.filter((m) => m.to === email).length;
    expect((await json(await call('POST', '/account/email/send', {}, cookie))).sent).toBe(true);
    expect(sent.filter((m) => m.to === email).length).toBe(before + 1);
    await call('POST', '/account/email/send', {}, cookie);
    await call('POST', '/account/email/send', {}, cookie);
    expect((await call('POST', '/account/email/send', {}, cookie)).status).toBe(429);
  });

  it('does not let an unconfirmed account accept an invitation for its address', async () => {
    const owner = await signUp('Invites Co');
    await call('POST', '/auth/email/confirm', { token: tokenIn(lastTo(owner.email)) });
    const company = owner.session.companies[0].id;
    const invitee = await signUp();
    const made = await json(await call('POST', `/c/${company}/invites`, { email: invitee.email, role: 'viewer' }, owner.cookie));
    const token = made.url.split('/invite/')[1];

    const early = await call('POST', `/invites/${token}/accept`, {}, invitee.cookie);
    expect(early.status).toBe(403);
    expect((await json(early)).error.message).toContain('Confirm your email');

    await call('POST', '/auth/email/confirm', { token: tokenIn(lastTo(invitee.email)) });
    const joined = await call('POST', `/invites/${token}/accept`, {}, invitee.cookie);
    expect(joined.status).toBe(200);
    expect((await json(joined)).id).toBe(company);
  });
});

describe('the email itself', () => {
  it('escapes the name and keeps the token out of the query string', () => {
    const mail = verificationMail('https://books.ducat.tax/', { id: 'u', email: 'a@b.test', name: '<b>Eve</b> Smith' }, 'tok');
    expect(mail.html).not.toContain('<b>Eve</b>');
    expect(mail.html).toContain('&lt;b&gt;Eve&lt;/b&gt;');
    expect(mail.text).toContain('https://books.ducat.tax/verify-email#token=tok');
  });

  it('goes to Resend with the key as a bearer token, and reports a refusal without the key', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = resendMailer('re_secret', 'Ducat <hello@ducat.tax>', (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 });
    }) as typeof fetch);
    await ok({ to: 'a@b.test', subject: 'Hi', text: 't', html: 'h' });
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer re_secret');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ from: 'Ducat <hello@ducat.tax>', to: ['a@b.test'], subject: 'Hi' });

    const refused = resendMailer('re_secret', 'Ducat <hello@ducat.tax>', (async () =>
      new Response(JSON.stringify({ message: 'The domain is not verified.' }), { status: 403 })) as unknown as typeof fetch);
    const err = await refused({ to: 'a@b.test', subject: 'Hi', text: 't', html: 'h' }).catch((e: Error) => e);
    expect(String(err)).toContain('The domain is not verified.');
    expect(String(err)).not.toContain('re_secret');
  });
});

describe('resetting a forgotten password', () => {
  const waitForMail = async (email: string, subject: string): Promise<Mail> => {
    for (let i = 0; i < 50; i++) {
      const mail = sent.filter((m) => m.to === email && m.subject === subject).at(-1);
      if (mail) return mail;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`no "${subject}" email for ${email}`);
  };

  it('emails a link that sets a new password once, and signs out every session', async () => {
    const { email, cookie } = await signUp();
    const asked = await call('POST', '/auth/password/forgot', { email: email.toUpperCase() });
    expect(asked.status).toBe(200);
    const mail = await waitForMail(email, 'Reset your Ducat password');
    expect(mail.text).toContain('http://web.test/reset-password#token=');

    expect((await call('POST', '/auth/password/reset', { token: tokenIn(mail), password: 'short' })).status).toBe(400);
    const reset = await call('POST', '/auth/password/reset', { token: tokenIn(mail), password: 'a brand new password' });
    expect(reset.status).toBe(200);
    expect((await json(reset)).email).toBe(email);

    // the old session is over, the old password is gone, the new one works, and the link was for one use
    expect((await call('GET', '/me', undefined, cookie)).status).toBe(401);
    expect((await call('POST', '/auth/login', { email, password: 'correct-horse-battery' })).status).toBe(401);
    expect((await call('POST', '/auth/login', { email, password: 'a brand new password' })).status).toBe(201);
    expect((await call('POST', '/auth/password/reset', { token: tokenIn(mail), password: 'another new password' })).status).toBe(404);
  });

  it('answers the same for an address with no account, and sends nothing', async () => {
    const before = sent.length;
    const res = await call('POST', '/auth/password/forgot', { email: 'nobody-here@example.test' });
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ sent: true });
    await new Promise((r) => setTimeout(r, 100));
    expect(sent.length).toBe(before);
  });
});
