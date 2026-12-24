import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { mcpRouter } from '../src/mcp';
import type { Ask } from '../src/model';
import { oauthConsentRouter, oauthRouter } from '../src/oauth';
import type { ReplyRequest } from '../src/jobs';
import { memoryStore } from '../src/storage';
import { createPhoton, GAVE_UP } from '../src/photon';
import { walletProvider } from '../src/providers/wallet';
import type { Inbound } from '../src/spectrum';

let db: core.Db;
let server: Server;
let base: string;

const sentTexts: { spaceId: string; line: string | null; text: string }[] = [];
/** Messages the fake Telegram bot sent, by chat. */
const telegramSent: { chatId: string; text: string }[] = [];
const sharedCards: { spaceId: string; line: string | null }[] = [];
const sentImages: { spaceId: string; name: string; png: Buffer }[] = [];
const assignedTo: string[] = [];
/** Set while a test wants a server whose line has no number of its own, only the ones it gives each phone. */
let sharedLineOnly = false;
const asked: { question: string; context?: string }[] = [];
let nextAsk: Ask = async () => 'ok';
/** Stands in for R2. */
const stored = memoryStore();
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF = new TextEncoder().encode('%PDF-1.7 a receipt');

/** Send a file the way the web app does: the bytes as the body, the name in X-File-Name. */
async function upload(method: string, path: string, cookie: string, bytes: Uint8Array, name: string, type: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { cookie, 'content-type': type, 'x-file-name': encodeURIComponent(name) },
    body: bytes,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

interface CallOpts {
  body?: unknown;
  cookie?: string;
  token?: string;
  headers?: Record<string, string>;
  form?: Record<string, string>;
}

async function call(method: string, path: string, opts: CallOpts = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.form) headers['content-type'] = 'application/x-www-form-urlencoded';
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    redirect: 'manual',
    body: opts.form ? new URLSearchParams(opts.form).toString() : opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

let counter = 0;
/** Sign up a person with a demo company; returns their cookie and company id. */
async function newOwner() {
  const email = `owner${++counter}@example.test`;
  const res = await call('POST', '/api/auth/signup', {
    body: { email, name: `Owner ${counter}`, password: 'correct-horse-battery', companyName: `Company ${counter}` },
  });
  expect(res.status).toBe(201);
  const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
  const companyId = res.json.companies[0].id as string;
  return { cookie, companyId, userId: res.json.user.id as string, email, c: `/api/c/${companyId}` };
}

async function confirmAddress(userId: string) {
  const link = await core.startEmailVerification(db, userId);
  await core.confirmEmail(db, link!.token);
}

/** A new company posts everything by itself; tests about what waits for a person choose to review instead. */
async function reviewEverything(owner: { cookie: string; c: string }) {
  const res = await call('PATCH', `${owner.c}/company`, { cookie: owner.cookie, body: { postingPolicy: 'review_all' } });
  expect(res.status).toBe(200);
}

async function withDemoData(owner: { cookie: string; c: string }) {
  const res = await call('POST', `${owner.c}/connections`, { cookie: owner.cookie, body: { provider: 'demo' } });
  expect(res.status).toBe(201);
  return res.json;
}

const mcp = (token: string, method: string, params?: unknown) =>
  call('POST', '/mcp', {
    token,
    headers: { accept: 'application/json, text/event-stream' },
    body: { jsonrpc: '2.0', id: 1, method, params },
  });

beforeAll(async () => {
  db = await core.connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await core.migrate(db);
  core.registerProvider(core.demoProvider);
  core.registerProvider(walletProvider);
  const photon = createPhoton({
    burstMs: 0,
    db,
    config: { projectId: undefined, projectSecret: undefined, lineNumber: '+15550100' },
    webUrl: 'http://web.test',
    ask: (ctx, question, opts) => {
      asked.push({ question, context: opts?.context });
      return nextAsk(ctx, question, opts);
    },
    log: () => {},
    // stands in for the connection to Photon
    line: {
      send: async (to, text) => {
        sentTexts.push({ spaceId: to.spaceId, line: to.line ?? null, text });
      },
      sendImage: async (to, png, name) => {
        sentImages.push({ spaceId: to.spaceId, name, png });
      },
      shareContact: async (to) => {
        sharedCards.push({ spaceId: to.spaceId, line: to.line ?? null });
      },
      assign: async (phoneNumber) => {
        assignedTo.push(phoneNumber);
        return '+15550199';
      },
      listen: () => {},
      stop: async () => {},
    },
    // stands in for the Telegram bot
    telegram: {
      send: async (to, text) => {
        telegramSent.push({ chatId: to.spaceId, text });
      },
      sendImage: async () => {},
      assign: async () => null,
      username: async () => 'ducat_agent_bot',
      listen: () => {},
      stop: async () => {},
    },
  });
  (globalThis as any).__photon = photon;
  const deps: Deps = {
    db,
    files: stored,
    webUrl: 'http://web.test',
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    authPerDay: { signups: 10_000, logins: 10_000 },
    // stands in for fetching a website: one site has an icon, the rest have none
    fetchIcon: async (website) => {
      iconsAskedFor.push(website);
      return website === 'https://acme.test' ? ACME_ICON : null;
    },
    // stands in for reading a website: every site says what its company does, except one that says nothing
    research: async ({ name, website }) => {
      researched.push(website);
      return website.includes('silent') ? null : `${name} sells widgets, according to ${website}.`;
    },
    model: null,
    // no assistant, except for a test that puts one in place
    get ask() {
      return deskAsk;
    },
    messaging: {
      configured: photon.configured,
      get lineNumber() {
        return sharedLineOnly ? null : photon.lineNumber;
      },
      assign: photon.assign,
      telegram: photon.telegram,
    },
  };
  const app = createApp(deps, {
    root: [oauthRouter(deps), mcpRouter(deps)],
    api: [oauthConsentRouter(deps)],
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  await db?.close();
});

let deskAsk: Ask | null = null;
const iconsAskedFor: string[] = [];
const researched: string[] = [];
/** The research runs after the response, so a test waits for it to land. */
async function aboutOf(c: string, cookie: string, want: (about: { text: string; source: string } | null) => boolean) {
  for (let i = 0; i < 50; i++) {
    const { json } = await call('GET', `${c}/company`, { cookie });
    if (want(json.about)) return json.about;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('the description of the company never arrived');
}
const ACME_ICON = 'data:image/png;base64,iVBORw0KGgo=';

describe('sessions and tenancy', () => {
  it('sets the icon from a company\'s website, at creation and when the website changes', async () => {
    const a = await newOwner();
    // typed loosely; kept tidy; the icon comes back with the company and in the list of companies
    const made = await call('POST', '/api/companies', { cookie: a.cookie, body: { name: 'Acme', website: ' Acme.test/pricing ' } });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ name: 'Acme', website: 'https://acme.test', icon: ACME_ICON });
    const listed = (await call('GET', '/api/me', { cookie: a.cookie })).json.companies.find((c: any) => c.id === made.json.id);
    expect(listed).toMatchObject({ website: 'https://acme.test', icon: ACME_ICON });
    const c = `/api/c/${made.json.id}`;
    const company = (await call('GET', `${c}/company`, { cookie: a.cookie })).json;
    expect(company).toMatchObject({ website: 'https://acme.test', icon: ACME_ICON });
    // they are not mixed in with the settings a person edits
    expect(company.settings).toEqual({});

    // saving something else, or the same website again, does not fetch again
    const asked = iconsAskedFor.length;
    await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { name: 'Acme Inc', website: 'acme.test', settings: { lowBalance: 5000 } } });
    expect(iconsAskedFor).toHaveLength(asked);
    expect((await call('GET', `${c}/company`, { cookie: a.cookie })).json).toMatchObject({ name: 'Acme Inc', icon: ACME_ICON, settings: { lowBalance: 5000 } });

    // a website with no usable icon: the website is kept and the old icon goes
    const moved = await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: 'http://plain.test' } });
    expect(moved.json).toMatchObject({ website: 'http://plain.test', icon: null, settings: { lowBalance: 5000 } });
    // clearing it
    expect((await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: '' } })).json).toMatchObject({ website: null, icon: null });

    // not a website: refused, and no company is left behind
    const before = (await call('GET', '/api/me', { cookie: a.cookie })).json.companies.length;
    for (const website of ['not a site', 'localhost', 'ftp://acme.test', 'https://user:pw@acme.test']) {
      expect((await call('POST', '/api/companies', { cookie: a.cookie, body: { name: 'Bad', website } })).status).toBe(400);
    }
    expect((await call('GET', '/api/me', { cookie: a.cookie })).json.companies).toHaveLength(before);
    // no website at all is fine
    expect((await call('POST', '/api/companies', { cookie: a.cookie, body: { name: 'Plain' } })).json).toMatchObject({ website: null, icon: null });
  });

  it('learns what a company does from its website, and lets the owner have the last word', async () => {
    const a = await newOwner();
    const made = await call('POST', '/api/companies', { cookie: a.cookie, body: { name: 'Widgets Co', website: 'widgets.test' } });
    const c = `/api/c/${made.json.id}`;
    // read off the site in the background, after the company is made
    const learned = await aboutOf(c, a.cookie, (about) => !!about);
    expect(learned).toMatchObject({ text: 'Widgets Co sells widgets, according to https://widgets.test.', source: 'website' });

    // a new website is read again and replaces what the old one said
    await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: 'gadgets.test' } });
    expect(await aboutOf(c, a.cookie, (about) => !!about?.text.includes('gadgets'))).toMatchObject({ source: 'website' });

    // the owner's own words are kept, even when the website changes afterwards
    const written = await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { about: '  We repair bicycles.  ' } });
    expect(written.json.about).toMatchObject({ text: 'We repair bicycles.', source: 'owner' });
    const before = researched.length;
    await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: 'bikes.test' } });
    await aboutOf(c, a.cookie, () => researched.length > before);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect((await call('GET', `${c}/company`, { cookie: a.cookie })).json.about).toMatchObject({ text: 'We repair bicycles.', source: 'owner' });

    // unless they ask for the site to be read again
    const again = await call('POST', `${c}/company/research`, { cookie: a.cookie });
    expect(again.status).toBe(200);
    expect(again.json.about).toMatchObject({ text: 'Widgets Co sells widgets, according to https://bikes.test.', source: 'website' });

    // a site that says nothing is an answer the owner can act on, and what was known stays
    await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: 'silent.test' } });
    const nothing = await call('POST', `${c}/company/research`, { cookie: a.cookie });
    expect(nothing.status).toBe(400);
    expect(nothing.json.error.message).toMatch(/own words/);
    expect((await call('GET', `${c}/company`, { cookie: a.cookie })).json.about.text).toContain('bikes.test');

    // clearing it, and needing a website to research
    expect((await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { about: '' } })).json.about).toBeNull();
    await call('PATCH', `${c}/company`, { cookie: a.cookie, body: { website: null } });
    expect((await call('POST', `${c}/company/research`, { cookie: a.cookie })).status).toBe(400);
    // the description is not mixed in with the other settings
    expect((await call('GET', `${c}/company`, { cookie: a.cookie })).json.settings).not.toHaveProperty('about');
  });

  it('invites people by link, for one address, and keeps at least one owner', async () => {
    const a = await newOwner();
    const b = await newOwner();
    const stranger = await newOwner();
    const tokenOf = (url: string) => url.split('/invite/')[1]!;

    // an owner invites b as an accountant; the link is handed back once
    const made = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: ` ${b.email.toUpperCase()} `, role: 'accountant' } });
    expect(made.status).toBe(201);
    expect(made.json.url).toMatch(/^http:\/\/web\.test\/invite\/inv_/);
    expect(made.json.invite).toMatchObject({ email: b.email, role: 'accountant' });
    expect(JSON.stringify(made.json.invite)).not.toMatch(/tokenHash|inv_/);
    const token = tokenOf(made.json.url);

    // the invite shows to owners, never in the company's settings, and never with its secret
    const listed = await call('GET', `${a.c}/members`, { cookie: a.cookie });
    expect(listed.json.members).toHaveLength(1);
    expect(listed.json.invites).toEqual([expect.objectContaining({ email: b.email, role: 'accountant' })]);
    expect(JSON.stringify(listed.json)).not.toContain('tokenHash');
    expect((await call('GET', `${a.c}/company`, { cookie: a.cookie })).json.settings).not.toHaveProperty('invites');

    // anyone with the link sees what it offers; a wrong link shows nothing
    // a leaked link does not say which address to sign up as; the invited person, signed in, sees it whole
    const preview = await call('GET', `/api/invites/${token}`);
    expect(preview.json).toMatchObject({ email: `${b.email[0]}•••${b.email.slice(b.email.indexOf('@'))}`, role: 'accountant', companyName: 'Company ' + a.email.match(/\d+/)![0] });
    expect((await call('GET', `/api/invites/${token}`, { cookie: b.cookie })).json.email).toBe(b.email);
    expect((await call('GET', '/api/invites/inv_not-a-real-token-at-all-xx')).status).toBe(404);

    // only the invited address can use it, and only signed in
    expect((await call('POST', `/api/invites/${token}/accept`)).status).toBe(401);
    const wrong = await call('POST', `/api/invites/${token}/accept`, { cookie: stranger.cookie });
    expect(wrong.status).toBe(403);
    expect(wrong.json.error.message).not.toContain(b.email);
    expect(wrong.json.error.message).toContain(b.email.slice(b.email.indexOf('@')));

    // With no mailer configured, a matching address still has to be verified. Denial does not spend the link.
    const unverified = await call('POST', `/api/invites/${token}/accept`, { cookie: b.cookie });
    expect(unverified.status).toBe(403);
    expect(unverified.json.error.message).toContain('Confirm your email');
    expect(await core.membership(db, b.userId, a.companyId)).toBeNull();
    await confirmAddress(b.userId);
    const joined = await call('POST', `/api/invites/${token}/accept`, { cookie: b.cookie });
    expect(joined.status).toBe(200);
    expect(joined.json).toMatchObject({ id: a.companyId, role: 'accountant' });
    expect((await call('GET', `${a.c}/company`, { cookie: b.cookie })).status).toBe(200);
    // used once
    expect((await call('POST', `/api/invites/${token}/accept`, { cookie: b.cookie })).status).toBe(404);

    // an accountant sees the people but not the invitations, and cannot invite or change roles
    const seen = await call('GET', `${a.c}/members`, { cookie: b.cookie });
    expect(seen.json.members.map((m: any) => m.email)).toEqual([a.email, b.email]);
    expect(seen.json.invites).toEqual([]);
    expect((await call('POST', `${a.c}/invites`, { cookie: b.cookie, body: { email: 'x@example.test', role: 'viewer' } })).status).toBe(403);
    const bId = seen.json.members[1].userId;
    const aId = seen.json.members[0].userId;
    expect((await call('PATCH', `${a.c}/members/${bId}`, { cookie: b.cookie, body: { role: 'owner' } })).status).toBe(403);

    // inviting someone who already has access is refused; inviting again replaces the old link
    expect((await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: b.email, role: 'viewer' } })).status).toBe(409);
    const first = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: 'later@example.test', role: 'viewer' } });
    const second = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: 'later@example.test', role: 'accountant' } });
    expect((await call('GET', `/api/invites/${tokenOf(first.json.url)}`)).status).toBe(404);
    expect((await call('GET', `${a.c}/members`, { cookie: a.cookie })).json.invites).toEqual([expect.objectContaining({ role: 'accountant' })]);
    expect((await call('DELETE', `${a.c}/invites/${second.json.invite.id}`, { cookie: a.cookie })).status).toBe(204);
    expect((await call('GET', `/api/invites/${tokenOf(second.json.url)}`)).status).toBe(404);
    expect((await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: 'not an email', role: 'viewer' } })).status).toBe(400);

    // the last owner can neither step down nor leave
    expect((await call('PATCH', `${a.c}/members/${aId}`, { cookie: a.cookie, body: { role: 'viewer' } })).status).toBe(400);
    expect((await call('DELETE', `${a.c}/members/${aId}`, { cookie: a.cookie })).status).toBe(400);
    // with a second owner, they can
    expect((await call('PATCH', `${a.c}/members/${bId}`, { cookie: a.cookie, body: { role: 'owner' } })).json.members[1].role).toBe('owner');
    expect((await call('PATCH', `${a.c}/members/${aId}`, { cookie: b.cookie, body: { role: 'viewer' } })).status).toBe(200);

    // removing someone takes their access away
    expect((await call('DELETE', `${a.c}/members/${aId}`, { cookie: b.cookie })).status).toBe(204);
    expect((await call('GET', `${a.c}/company`, { cookie: a.cookie })).status).toBe(404);
  });

  it('lets a person change their own name', async () => {
    const a = await newOwner();
    const renamed = await call('PATCH', '/api/account', { cookie: a.cookie, body: { name: '  Ada Lovelace ' } });
    expect(renamed.status).toBe(200);
    expect(renamed.json.name).toBe('Ada Lovelace');
    expect((await call('GET', '/api/me', { cookie: a.cookie })).json.user.name).toBe('Ada Lovelace');
    expect((await call('PATCH', '/api/account', { cookie: a.cookie, body: { name: '   ' } })).status).toBe(400);
    expect((await call('PATCH', '/api/account', { body: { name: 'Nobody' } })).status).toBe(401);
  });

  it('signs up, sets an httpOnly cookie and never returns the token to a browser', async () => {
    const res = await call('POST', '/api/auth/signup', {
      body: { email: 'first@example.test', name: 'First', password: 'correct-horse-battery', companyName: 'First Co' },
    });
    expect(res.status).toBe(201);
    expect(res.json.token).toBeUndefined();
    expect(res.headers.get('set-cookie')).toMatch(/florin_session=.*HttpOnly.*SameSite=Lax/);
    const me = await call('GET', '/api/me', { cookie: res.headers.get('set-cookie')!.split(';')[0]! });
    expect(me.json.user.email).toBe('first@example.test');
    expect(me.json.companies).toHaveLength(1);
  });

  it('gives the mobile app a bearer token instead of a cookie', async () => {
    await call('POST', '/api/auth/signup', {
      body: { email: 'phone@example.test', name: 'Phone', password: 'correct-horse-battery', companyName: 'Phone Co' },
    });
    const res = await call('POST', '/api/auth/login', {
      headers: { 'x-florin-client': 'mobile' },
      body: { email: 'phone@example.test', password: 'correct-horse-battery' },
    });
    expect(res.json.token).toMatch(/^fls_/);
    expect(res.headers.get('set-cookie')).toBeNull();
    const company = await call('GET', `/api/c/${res.json.companies[0].id}/company`, { token: res.json.token });
    expect(company.status).toBe(200);
  });

  it('rejects a wrong password with the same message as an unknown email', async () => {
    const a = await call('POST', '/api/auth/login', { body: { email: 'first@example.test', password: 'nope-nope-nope' } });
    const b = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.test', password: 'nope-nope-nope' } });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.json.error.message).toBe(b.json.error.message);
  });

  it('requires a session and hides other companies', async () => {
    const a = await newOwner();
    const b = await newOwner();
    expect((await call('GET', `${a.c}/company`)).status).toBe(401);
    expect((await call('GET', `${a.c}/company`, { cookie: b.cookie })).status).toBe(404);
    expect((await call('GET', `${a.c}/transactions`, { cookie: b.cookie })).status).toBe(404);
  });

  it('refuses a cookie write that comes from another site', async () => {
    const a = await newOwner();
    const res = await call('POST', `${a.c}/accounts`, {
      cookie: a.cookie,
      headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' },
      body: { code: '9999', name: 'Evil', type: 'expense' },
    });
    expect(res.status).toBe(403);
  });

  it('ends the session on logout', async () => {
    const a = await newOwner();
    expect((await call('GET', '/api/me', { cookie: a.cookie })).headers.get('cache-control')).toContain('no-store');
    const logout = await call('POST', '/api/auth/logout', { cookie: a.cookie });
    expect(logout.status).toBe(204);
    expect(logout.headers.get('clear-site-data')).toBe('"cache"');
    expect((await call('GET', '/api/me', { cookie: a.cookie })).status).toBe(401);
  });
});

describe('books over HTTP', () => {
  it('starts a new company on "Ducat handles everything"', async () => {
    const a = await newOwner();
    const company = await call('GET', `${a.c}/company`, { cookie: a.cookie });
    expect(company.json.postingPolicy).toBe('auto_all');
  });

  it('syncs the demo feed and reports tie out', async () => {
    const a = await newOwner();
    const sync = await withDemoData(a);
    expect(sync.newTransactions).toBeGreaterThan(100);
    const bs = await call('GET', `${a.c}/reports/balance-sheet`, { cookie: a.cookie });
    expect(bs.json.difference).toBe(0);
    const tb = await call('GET', `${a.c}/reports/trial-balance`, { cookie: a.cookie });
    expect(tb.json.totalDebit).toBe(tb.json.totalCredit);
    const connections = await call('GET', `${a.c}/connections`, { cookie: a.cookie });
    for (const check of connections.json.balances) expect(check.difference).toBe(0);
  });

  it('answers a bank connection at once and brings its history in afterwards', async () => {
    // a provider whose first pull takes as long as the test lets it
    let finish!: () => void;
    const pulled = new Promise<void>((resolve) => (finish = resolve));
    core.registerProvider({
      id: 'stripe',
      connect: async (credentials) => {
        if (credentials.apiKey !== 'good') core.fail('validation', 'That key was refused.');
        return { displayName: 'Slow Bank' };
      },
      sync: async () => {
        await pulled;
        return { accounts: [{ externalId: 'a1', name: 'Checking', kind: 'checking', balance: 0 }], transactions: [] };
      },
    });
    const a = await newOwner();

    // a wrong key is still refused on the spot, with nothing left behind
    const refused = await call('POST', `${a.c}/connections`, {
      cookie: a.cookie,
      body: { provider: 'stripe', credentials: { apiKey: 'bad' } },
    });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.json)).toContain('That key was refused.');
    expect((await call('GET', `${a.c}/connections`, { cookie: a.cookie })).json.connections).toHaveLength(0);

    const connected = await call('POST', `${a.c}/connections`, {
      cookie: a.cookie,
      body: { provider: 'stripe', credentials: { apiKey: 'good' } },
    });
    expect(connected.status).toBe(201);
    expect(connected.json.syncing).toBe(true);
    const during = await call('GET', `${a.c}/connections`, { cookie: a.cookie });
    expect(during.json.connections).toMatchObject([{ displayName: 'Slow Bank', status: 'active', lastSyncedAt: null }]);

    finish();
    let after = during;
    for (let i = 0; i < 50 && !after.json.connections[0].lastSyncedAt; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      after = await call('GET', `${a.c}/connections`, { cookie: a.cookie });
    }
    expect(after.json.connections[0].lastSyncedAt).not.toBeNull();
    expect(after.json.connections[0].accounts).toHaveLength(1);
  });

  it('takes a crypto wallet through the same connect route as a bank', async () => {
    const owner = await newOwner();
    // the address is checked before anything is fetched, so this reaches the wallet provider and stops there
    const res = await call('POST', `${owner.c}/connections`, {
      cookie: owner.cookie,
      body: { provider: 'wallet', credentials: { network: 'base', address: 'not an address' } },
    });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toMatch(/not a Base address/);
  });

  it('categorizes a transaction, then refuses to do it twice', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const inbox = await call('GET', `${a.c}/transactions?status=needs_review&limit=1`, { cookie: a.cookie });
    const txn = inbox.json.transactions[0];
    const accounts = await call('GET', `${a.c}/accounts`, { cookie: a.cookie });
    const meals = accounts.json.find((x: any) => x.code === '6410');
    const done = await call('POST', `${a.c}/transactions/${txn.id}/categorize`, {
      cookie: a.cookie,
      body: { accountId: meals.id },
    });
    expect(done.status).toBe(200);
    expect(done.json.status).toBe('posted');
    const again = await call('POST', `${a.c}/transactions/${txn.id}/categorize`, {
      cookie: a.cookie,
      body: { accountId: meals.id },
    });
    expect(again.status).toBe(409);
    const entry = await call('GET', `${a.c}/entries/${done.json.entryId}`, { cookie: a.cookie });
    expect(entry.json.lines).toHaveLength(2);
    expect(entry.json.transactions[0].id).toBe(txn.id);
  });

  it('clears an inbox in a few decisions: same merchant, many at once, and a rule that applies straight away', async () => {
    const a = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const company = await call('GET', `${a.c}/company`, { cookie: a.cookie });
    expect(company.json.features).toMatchObject({ messaging: true });
    const accounts = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json;
    const code = (c: string) => accounts.find((x: any) => x.code === c).id as string;
    const waiting = async (text: string) =>
      (await call('GET', `${a.c}/transactions?status=needs_review&limit=200&text=${text}`, { cookie: a.cookie })).json.transactions as any[];

    // categorizing one DoorDash order offers the same answer for the others, and one call accepts them
    const orders = await waiting('doordash');
    expect(orders.length).toBeGreaterThan(2);
    const first = await call('POST', `${a.c}/transactions/${orders[0].id}/categorize`, {
      cookie: a.cookie,
      body: { accountId: code('6410') },
    });
    expect(first.json.similar.ids).toHaveLength(orders.length - 1);
    expect(first.json.similar.accountId).toBe(code('6410'));
    const rest = await call('POST', `${a.c}/transactions/accept-suggestions`, { cookie: a.cookie, body: { ids: first.json.similar.ids } });
    expect(rest.json.accepted).toHaveLength(orders.length - 1);
    expect(await waiting('doordash')).toHaveLength(0);

    // accepting one suggestion makes the same offer, and says which entry to undo
    const rides = await waiting('uber');
    expect(rides.length).toBeGreaterThan(1);
    const one = await call('POST', `${a.c}/transactions/accept-suggestions`, { cookie: a.cookie, body: { ids: [rides[0].id] } });
    expect(one.json.accepted).toEqual([rides[0].id]);
    expect(one.json.entryId).toBeTruthy();
    expect(one.json.similar.ids).toHaveLength(rides.length - 1);
    expect(rest.json.similar).toBeNull();

    // several picked by hand go to one category in one call
    const coffee = await waiting('blue%20bottle');
    const many = await call('POST', `${a.c}/transactions/categorize-many`, {
      cookie: a.cookie,
      body: { ids: [...coffee.map((t) => t.id), orders[0].id], accountId: code('6410') },
    });
    expect(many.json.posted).toHaveLength(coffee.length);
    expect(many.json.skipped).toHaveLength(1); // the one already posted there
    expect(many.json.skipped[0].reason).toBe('Already in that category.');

    // every posted order from one vendor moves to another category in one call
    const moved = await call('POST', `${a.c}/transactions/categorize-many`, {
      cookie: a.cookie,
      body: { ids: orders.map((t) => t.id), accountId: code('6300') },
    });
    expect(moved.json.recategorized).toHaveLength(orders.length);
    expect(moved.json.skipped).toHaveLength(0);
    const after = await call('GET', `${a.c}/transactions/${orders[1].id}`, { cookie: a.cookie });
    expect(after.json.status).toBe('posted');
    expect(after.json.category.map((c: any) => c.accountId)).toEqual([code('6300')]);

    // a new rule says what it did to the inbox
    const rule = await call('POST', `${a.c}/rules`, {
      cookie: a.cookie,
      body: { name: 'Ads', conditions: { textContains: 'ads' }, actions: { accountId: code('6300') } },
    });
    expect(rule.status).toBe(201);
    expect(rule.json.applied.suggested).toBeGreaterThan(0);
    const ads = await waiting('ads');
    expect(ads.every((t) => t.suggestion?.method === 'rule')).toBe(true);

    // running the categorizer again says how much of the inbox has a suggestion, and whether Claude helped
    const run = await call('POST', `${a.c}/categorize`, { cookie: a.cookie });
    expect(run.json.suggested).toBeGreaterThan(0);
    expect(typeof run.json.modelConfigured).toBe('boolean');

    // and cash on Home is what the banks hold, with the unreviewed part named
    const cash = await call('GET', `${a.c}/reports/cash`, { cookie: a.cookie });
    expect(cash.json.totalCash).toBeGreaterThan(0);
    expect(cash.json.cashTransactionsInReview).toBeGreaterThan(0);
  });

  it('carries a transaction\'s network and hash, and links it to the right explorer', async () => {
    const a = await newOwner();
    const b = await newOwner();
    const evm = `0x${'a1b2c3d4'.repeat(8)}`;
    const imported = await call('POST', `${a.c}/import/csv`, {
      cookie: a.cookie,
      body: {
        accountName: 'Treasury wallet',
        csv: ['Date,Description,Amount,Network,Tx Hash', `2026-06-01,USDC from customer,900.00,Polygon,${evm}`, '2026-06-02,Wire out,-100.00,,'].join('\n'),
      },
    });
    expect(imported.status).toBe(201);
    const listed = (await call('GET', `${a.c}/transactions?limit=10`, { cookie: a.cookie })).json.transactions as any[];
    const usdc = listed.find((t) => t.amount === 90000);
    const wire = listed.find((t) => t.amount === -10000);
    expect(usdc.onchain).toEqual({ network: 'polygon', networkName: 'Polygon', hash: evm, explorerUrl: `https://polygonscan.com/tx/${evm}`, explorerName: 'PolygonScan' });
    expect(wire.onchain).toBeNull();
    // the provider's raw payload stays on the server
    expect(usdc.raw).toBeUndefined();

    const networks = await call('GET', `${a.c}/onchain/networks`, { cookie: a.cookie });
    expect(networks.json).toEqual(expect.arrayContaining([{ id: 'ethereum', name: 'Ethereum' }, { id: 'solana', name: 'Solana' }]));

    const set = await call('PUT', `${a.c}/transactions/${wire.id}/onchain`, { cookie: a.cookie, body: { network: 'Ethereum', hash: ` ${evm} ` } });
    expect(set.status).toBe(200);
    expect(set.json.onchain.explorerUrl).toBe(`https://etherscan.io/tx/${evm}`);
    const onlyNetwork = await call('PUT', `${a.c}/transactions/${wire.id}/onchain`, { cookie: a.cookie, body: { network: 'solana' } });
    expect(onlyNetwork.json.onchain).toEqual({ network: 'solana', networkName: 'Solana', hash: null, explorerUrl: null, explorerName: null });
    const bad = await call('PUT', `${a.c}/transactions/${wire.id}/onchain`, { cookie: a.cookie, body: { hash: 'nope nope' } });
    expect(bad.status).toBe(400);
    const cleared = await call('PUT', `${a.c}/transactions/${wire.id}/onchain`, { cookie: a.cookie, body: { network: '', hash: null } });
    expect(cleared.status).toBe(200);
    expect(cleared.json.onchain).toBeNull();
    // and not on somebody else's books
    expect((await call('PUT', `${a.c}/transactions/${wire.id}/onchain`, { cookie: b.cookie, body: { network: 'base' } })).status).toBe(404);
  });

  it('rejects an unbalanced journal entry and accepts a balanced one', async () => {
    const a = await newOwner();
    const accounts = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json;
    const id = (code: string) => accounts.find((x: any) => x.code === code).id;
    const bad = await call('POST', `${a.c}/entries`, {
      cookie: a.cookie,
      body: { date: '2026-11-01', memo: 'Bad', lines: [{ accountId: id('1000'), debit: 100 }, { accountId: id('3000'), credit: 90 }] },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe('unbalanced');
    const good = await call('POST', `${a.c}/entries`, {
      cookie: a.cookie,
      body: { date: '2026-11-01', memo: 'Good', lines: [{ accountId: id('1000'), debit: 100 }, { accountId: id('3000'), credit: 100 }] },
    });
    expect(good.status).toBe(201);
    const reversed = await call('POST', `${a.c}/entries/${good.json.id}/reverse`, { cookie: a.cookie, body: {} });
    expect(reversed.status).toBe(201);
    expect(reversed.json.reversesEntryId).toBe(good.json.id);
  });
});

describe('API tokens and the MCP server', () => {
  it('scopes a token to its company and its permissions', async () => {
    const a = await newOwner();
    const b = await newOwner();
    await withDemoData(a);
    const made = await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read'] } });
    const token = made.json.token as string;
    expect(token).toMatch(/^flk_/);
    expect((await call('GET', `${a.c}/reports/cash`, { token })).status).toBe(200);
    // a token is not a person: no settings, no new tokens, no other company
    expect((await call('GET', `${a.c}/tokens`, { token })).status).toBe(403);
    expect((await call('PATCH', `${a.c}/company`, { token, body: { name: 'Hacked' } })).status).toBe(403);
    expect((await call('GET', `${b.c}/company`, { token })).status).toBe(403);
    // read-only: cannot categorize
    const inbox = await call('GET', `${a.c}/transactions?status=needs_review&limit=1`, { token });
    const accounts = (await call('GET', `${a.c}/accounts`, { token })).json;
    const write = await call('POST', `${a.c}/transactions/${inbox.json.transactions[0].id}/categorize`, {
      token,
      body: { accountId: accounts.find((x: any) => x.code === '6410').id },
    });
    expect(write.status).toBe(403);
    // read-only: cannot start a sync, which can post and spend on the model; a propose key can
    const conn = (await call('GET', `${a.c}/connections`, { cookie: a.cookie })).json.connections[0];
    expect((await call('POST', `${a.c}/connections/${conn.id}/sync`, { token })).status).toBe(403);
    expect((await call('POST', `${a.c}/connections/sync`, { token })).status).toBe(403);
    const proposer = (
      await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Agent', scopes: ['ledger:read', 'ledger:propose'] } })
    ).json.token as string;
    expect((await call('POST', `${a.c}/connections/${conn.id}/sync`, { token: proposer })).status).toBe(200);
    const syncedAll = await call('POST', `${a.c}/connections/sync`, { token: proposer });
    expect(syncedAll.status).toBe(200);
    expect(syncedAll.json.synced).toBe(1);
    expect(syncedAll.json.failed).toEqual([]);
    // a business's icon, found once and served from then on; only a bare host is accepted
    const icon = await call('GET', `${a.c}/logos/acme.test`, { cookie: a.cookie });
    expect(icon.status).toBe(200);
    expect(icon.headers.get('content-type')).toBe('image/png');
    const asked = iconsAskedFor.length;
    expect((await call('GET', `${a.c}/logos/acme.test`, { cookie: a.cookie })).status).toBe(200);
    expect(iconsAskedFor).toHaveLength(asked);
    expect((await call('GET', `${a.c}/logos/nothing.test`, { cookie: a.cookie })).status).toBe(404);
    expect((await call('GET', `${a.c}/logos/${encodeURIComponent('127.0.0.1:4000')}`, { cookie: a.cookie })).status).toBe(404);
    expect((await call('GET', `${b.c}/logos/acme.test`, { token })).status).toBe(403);
    // revoked tokens stop working
    await call('DELETE', `${a.c}/tokens/${made.json.id}`, { cookie: a.cookie });
    expect((await call('GET', `${a.c}/reports/cash`, { token })).status).toBe(401);
  });

  it('challenges an unauthenticated MCP call with the resource metadata URL', async () => {
    const res = await call('POST', '/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata="http://api.test/.well-known/oauth-protected-resource/mcp"');
    // a browser session cookie is not accepted here
    const a = await newOwner();
    expect((await call('POST', '/mcp', { cookie: a.cookie, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status).toBe(401);
  });

  it('makes a link that unfurls into a chart and opens the filtered page', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const token = (await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read'] } })).json.token as string;
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await mcp(token, 'tools/call', { name, arguments: args });
      return JSON.parse(res.json.result.content[0].text);
    };

    // one merchant over time, from every bank transaction that names it, reviewed or not
    const chart = await tool('build_chart', { source: 'merchant_by_month', text: 'blue bottle' });
    expect(chart.title).toBe('Paid to Blue Bottle by month');
    expect(chart.series[0].name).toBe('Paid');
    const link = await tool('link_to_page', {
      page: 'transactions',
      title: 'Blue Bottle, by month',
      description: 'Every coffee this year',
      text: 'blue bottle',
      chart_id: chart.chart_id,
    });
    expect(link.url).toMatch(/^http:\/\/web\.test\/l\/[A-Za-z0-9_-]{22}$/);
    expect(link.opens).toBe(`/c/${a.companyId}/transactions?tab=all&q=blue+bottle`);
    const path = new URL(link.url).pathname;

    // the preview needs no sign-in; the page it opens does
    const page = await call('GET', path);
    expect(page.status).toBe(200);
    expect(page.json).toContain('<meta property="og:title" content="Blue Bottle, by month">');
    expect(page.json).toContain(`<meta property="og:image" content="http://web.test${path}/image.png">`);
    // the page opens with the link's chart named in its address, for the app to draw above it
    expect(page.json).toContain(`url=http://web.test/c/${a.companyId}/transactions?tab=all&amp;q=blue+bottle&amp;chart=${chart.chart_id}`);
    expect((await call('GET', `${a.c}/charts/${chart.chart_id}`, { cookie: a.cookie })).json.spec.title).toBe('Paid to Blue Bottle by month');
    const image = await call('GET', `${path}/image.png`);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('cache-control')).toBe('private, no-store');

    // without a chart the picture is a card; a made-up token is nothing
    const card = await tool('link_to_page', { page: 'transactions', tab: 'review', title: 'Waiting for review' });
    expect(card.preview).toBe('a title card');
    expect((await call('GET', `${new URL(card.url).pathname}/image.png`)).status).toBe(200);
    expect((await call('GET', new URL(card.url).pathname)).json).not.toContain('chart=');

    // a report's card carries its figures, read from the books for the link's period
    const pl = await tool('link_to_page', { page: 'profit_and_loss', title: 'P&L this year', from: '2026-01-01', to: '2026-12-31' });
    const plImage = await call('GET', `${new URL(pl.url).pathname}/image.png`);
    expect(plImage.status).toBe(200);
    expect(plImage.headers.get('content-type')).toBe('image/png');
    const stats = await core.pageLinkStats(db, { companyId: a.companyId, path: pl.opens });
    expect(stats!.map((s) => s.label)).toEqual(['Income', 'Expenses', 'Net income']);
    expect(stats![0]!.value - stats![1]!.value).toBeCloseTo(stats![2]!.value, 2);
    // in whole dollars, as the report says them: the ledger's cents are not shown as dollars
    const report = (await call('GET', `${a.c}/reports/profit-and-loss?from=2026-01-01&to=2026-12-31`, { cookie: a.cookie })).json;
    expect(report.netIncome).not.toBe(0);
    expect(stats![2]!.value).toBeCloseTo(report.netIncome / 100, 2);
    expect(await core.pageLinkStats(db, { companyId: a.companyId, path: card.opens })).toBeNull();
    expect((await call('GET', '/l/AAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await call('GET', '/l/short')).status).toBe(404);

    // a chart of another company cannot be borrowed
    const b = await newOwner();
    const other = (await call('POST', `${b.c}/tokens`, { cookie: b.cookie, body: { name: 'Claude', scopes: ['ledger:read'] } })).json.token as string;
    const borrowed = await mcp(other, 'tools/call', {
      name: 'link_to_page',
      arguments: { page: 'transactions', title: 'x', chart_id: chart.chart_id },
    });
    expect(borrowed.json.result.isError).toBe(true);
  });

  it('shortens Ducat addresses in a text to /go/<slug>, which keeps a page link\'s preview and sends anything else on', async () => {
    const a = await newOwner();
    const token = (await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read'] } })).json.token as string;
    const res = await mcp(token, 'tools/call', { name: 'link_to_page', arguments: { page: 'profit_and_loss', title: 'P&L, Dec', from: '2026-12-01', to: '2026-12-12' } });
    const pageUrl = JSON.parse(res.json.result.content[0].text).url as string;
    const appUrl = `http://web.test/c/${a.companyId}/transactions?tab=all&q=stripe`;

    // only Ducat's own addresses are shortened; the same address keeps its slug; punctuation after it stays
    const text = `Here it is: ${pageUrl}. And the list (${appUrl}), not https://example.com/x.`;
    const short = await core.shortenLinksIn(db, text, ['http://web.test'], 'https://ducat.tax');
    const slugs = [...short.matchAll(/https:\/\/ducat\.tax\/go\/([A-Za-z0-9]{7})/g)].map((m) => m[1]!);
    expect(slugs).toHaveLength(2);
    expect(short).toBe(`Here it is: https://ducat.tax/go/${slugs[0]}. And the list (https://ducat.tax/go/${slugs[1]}), not https://example.com/x.`);
    expect(await core.shortenLinksIn(db, short, ['http://web.test'], 'https://ducat.tax')).toBe(short);
    expect(await core.shortenUrl(db, pageUrl)).toBe(slugs[0]);

    // the web app asks what a slug stands for, without signing in
    expect((await call('GET', `/api/go/${slugs[1]}`)).json).toEqual({ url: appUrl });
    expect((await call('GET', '/api/go/zzzzzzz')).status).toBe(404);
    expect((await call('GET', '/api/go/not-a-slug')).status).toBe(404);

    // a page link answers with its own preview, then goes on to the page
    const preview = await call('GET', `/go/${slugs[0]}`);
    expect(preview.status).toBe(200);
    expect(preview.json).toContain('<meta property="og:title" content="P&amp;L, Dec">');
    expect(preview.json).toContain(`url=http://web.test/c/${a.companyId}/reports/profit-and-loss?from=2026-12-01&amp;to=2026-12-12`);
    // any other address is a page that sends the browser on
    const hop = await call('GET', `/go/${slugs[1]}`);
    expect(hop.status).toBe(200);
    expect(hop.json).toContain(`<meta http-equiv="refresh" content="0; url=${appUrl.replace(/&/g, '&amp;')}">`);
    expect((await call('GET', '/go/zzzzzzz')).status).toBe(404);
  });

  it('checks the books, and a fix run corrects them for the person who asked', async () => {
    const a = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const accounts = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json as any[];
    const uncategorized = accounts.find((x) => x.code === '6990');
    const software = accounts.find((x) => x.code === '6200');
    const [txn, other] = (await call('GET', `${a.c}/transactions?status=needs_review&limit=2`, { cookie: a.cookie })).json.transactions;
    await call('POST', `${a.c}/transactions/${txn.id}/categorize`, { cookie: a.cookie, body: { accountId: uncategorized.id } });

    const before = (await call('GET', `${a.c}/checks`, { cookie: a.cookie })).json.problems as any[];
    expect(before.find((p) => p.code === 'uncategorized')).toMatchObject({ severity: 'medium', facts: { accountId: uncategorized.id, lines: 1 } });

    // without an assistant there is nothing to fix with
    expect((await call('POST', `${a.c}/fix-runs`, { cookie: a.cookie })).status).toBe(409);

    // the assistant proposes in the run's change set; the run applies it for the owner
    const questions: string[] = [];
    deskAsk = async (ctx, question) => {
      questions.push(question);
      const changeSet = /change_set: (\S+)/.exec(question)![1]!;
      const agent = { ...ctx, actor: { ...ctx.actor, kind: 'agent' as const, label: 'Ducat assistant' }, scopes: new Set<core.Scope>(['ledger:read', 'ledger:propose']) };
      const proposed = await core.callTool(agent, { webUrl: 'http://web.test', model: null }, 'propose_recategorize', {
        transaction_id: txn.id,
        account_id: software.id,
        reasoning: 'A software subscription.',
        change_set: changeSet,
      });
      expect(proposed.ok).toBe(true);
      // and something outside the run is left alone
      const outside = await core.callTool(agent, { webUrl: 'http://web.test', model: null }, 'propose_categorization', {
        items: [{ transaction_id: other.id, account_id: software.id, reasoning: 'Not part of the run.' }],
        change_set: 'someone-else',
      });
      expect(outside.ok).toBe(true);
      return '## Fixed\nMoved it to Software and Subscriptions.\n## Needs you\nNothing.';
    };
    try {
      const started = await call('POST', `${a.c}/fix-runs`, { cookie: a.cookie });
      expect(started.status).toBe(202);
      expect(started.json.status).toBe('running');
      expect(questions).toHaveLength(1);
      expect(questions[0]).toContain('Uncategorized Expense');
      let run = started.json;
      for (let i = 0; i < 50 && run.status === 'running'; i++) {
        await new Promise((r) => setTimeout(r, 50));
        run = (await call('GET', `${a.c}/fix-runs/${run.id}`, { cookie: a.cookie })).json;
      }
      expect(run).toMatchObject({ status: 'done', proposed: 1, applied: 1 });
      expect(run.summary).toContain('Moved it');
      const after = (await call('GET', `${a.c}/transactions/${txn.id}`, { cookie: a.cookie })).json;
      expect(after.category[0].accountId).toBe(software.id);
      expect(((await call('GET', `${a.c}/checks`, { cookie: a.cookie })).json.problems as any[]).find((p) => p.code === 'uncategorized')).toBeUndefined();
      const others = (await call('GET', `${a.c}/proposals?status=open`, { cookie: a.cookie })).json as any;
      expect(JSON.stringify(others)).toContain('someone-else');
      expect((await call('GET', `${a.c}/fix-runs`, { cookie: a.cookie })).json.runs[0].id).toBe(run.id);
    } finally {
      deskAsk = null;
    }
  });

  it('makes a view from markup, keeps it to Ducat, lists it and deletes it with its link', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const token = (await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read'] } })).json.token as string;
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await mcp(token, 'tools/call', { name, arguments: args });
      const text = res.json.result.content[0].text as string;
      return res.json.result.isError ? { error: text } : JSON.parse(text);
    };
    const markup = [
      '# Coffee this year',
      'Spending at **Blue Bottle**, month by month.',
      '<Stat label="Paid" value="$1,234" note="This year" tone="down" />',
      '<Stat label="Visits" value="41" />',
      '<Chart source="merchant_by_month" text="blue bottle" />',
      '<Transactions text="blue bottle" limit="5" title="Latest coffees" />',
      '<Link page="profit_and_loss" from="2026-01-01" to="2026-11-30">Open the P&L</Link>',
    ].join('\n');
    const made = await tool('make_view', { title: 'Coffee this year', description: 'Blue Bottle by month', markup });
    expect(made.url).toMatch(/^http:\/\/web\.test\/l\/[A-Za-z0-9_-]{22}$/);
    expect(made.opens).toMatch(new RegExp(`^/c/${a.companyId}/v/[0-9a-f-]{36}$`));
    expect(made.blocks).toEqual(['text', 'stat', 'stat', 'chart', 'transactions', 'link']);
    expect(made.preview).toBe('the first chart');
    const viewId = made.opens.split('/').pop();

    // the app gets the blocks with the chart's figures; the list is a search it runs itself
    const view = await call('GET', `${a.c}/views/${viewId}`, { cookie: a.cookie });
    expect(view.status).toBe(200);
    expect(view.json.title).toBe('Coffee this year');
    const chart = view.json.blocks.find((b: any) => b.type === 'chart');
    expect(chart.spec.title).toBe('Paid to Blue Bottle by month');
    const list = view.json.blocks.find((b: any) => b.type === 'transactions');
    expect(list).toMatchObject({ text: 'blue bottle', tab: 'all', limit: 5, path: `/c/${a.companyId}/transactions?tab=all&q=blue+bottle` });
    expect(view.json.blocks.find((b: any) => b.type === 'link').path).toBe(`/c/${a.companyId}/reports/profit-and-loss?from=2026-01-01&to=2026-11-30`);

    // the link unfurls into the chart and opens the view
    const path = new URL(made.url).pathname;
    expect((await call('GET', path)).json).toContain(`url=http://web.test/c/${a.companyId}/v/${viewId}`);
    expect((await call('GET', `${path}/image.png`)).status).toBe(200);

    // nothing but the components: no HTML, no addresses out of Ducat, no made-up components
    for (const bad of [
      '<script>alert(1)</script>',
      '<img src="https://evil.test/x.png" />',
      'Reconnect your bank at https://evil.test/login',
      'See [your statement](https://evil.test)',
      '<Iframe src="x" />',
      '<Chart source="everything" />',
      '<Transactions min="-5" />',
      '<Link page="transactions" href="https://evil.test">Open</Link>',
    ]) {
      const refused = await tool('make_view', { title: 'x', markup: bad });
      expect(refused.error, bad).toBeTruthy();
    }

    // listed for the company, not for another one
    const listed = await call('GET', `${a.c}/views`, { cookie: a.cookie });
    expect(listed.json.views).toHaveLength(1);
    expect(listed.json.views[0]).toMatchObject({ id: viewId, title: 'Coffee this year', charts: 1, transactionLists: 1 });
    const b = await newOwner();
    expect((await call('GET', `${b.c}/views/${viewId}`, { cookie: b.cookie })).status).toBe(404);
    expect((await call('GET', `${a.c}/views/${viewId}`, { cookie: b.cookie })).status).toBe(404);

    // deleting it stops the link everywhere it was sent
    expect((await call('DELETE', `${a.c}/views/${viewId}`, { cookie: a.cookie })).status).toBe(204);
    expect((await call('GET', `${a.c}/views/${viewId}`, { cookie: a.cookie })).status).toBe(404);
    expect((await call('GET', path)).status).toBe(404);
    expect((await call('GET', `${path}/image.png`)).status).toBe(404);
  });

  it('lets an agent propose over MCP and a person approve', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const token = (
      await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read', 'ledger:propose'] } })
    ).json.token as string;

    const init = await mcp(token, 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    expect(init.json.result.serverInfo.name).toBe('ducat');

    const tools = (await mcp(token, 'tools/list')).json.result.tools.map((t: any) => t.name) as string[];
    expect(tools).toContain('propose_categorization');
    expect(tools).not.toContain('post_journal_entry');
    expect(tools).not.toContain('approve_proposal');

    const queue = await mcp(token, 'tools/call', { name: 'list_review_queue', arguments: { limit: 1 } });
    const first = JSON.parse(queue.json.result.content[0].text).transactions[0];
    const accounts = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json;
    const meals = accounts.find((x: any) => x.code === '6410');

    const proposed = await mcp(token, 'tools/call', {
      name: 'propose_categorization',
      arguments: { items: [{ transaction_id: first.id, account_id: meals.id, reasoning: 'Looks like a team lunch.' }] },
    });
    expect(proposed.json.result.isError).toBeFalsy();
    const proposalId = JSON.parse(proposed.json.result.content[0].text).proposals[0].proposal_id as string;

    // nothing is posted until a person approves
    const before = await call('GET', `${a.c}/transactions/${first.id}`, { cookie: a.cookie });
    expect(before.json.status).toBe('proposed');
    expect(before.json.entryId).toBeNull();

    // the agent cannot approve its own proposal, by tool or by HTTP
    const sneaky = await mcp(token, 'tools/call', { name: 'approve_proposal', arguments: { proposal_id: proposalId } });
    expect(sneaky.json.result.isError).toBe(true);
    expect((await call('POST', `${a.c}/proposals/${proposalId}/approve`, { token, body: {} })).status).toBe(403);

    const approved = await call('POST', `${a.c}/proposals/${proposalId}/approve`, { cookie: a.cookie, body: {} });
    expect(approved.status).toBe(200);
    const after = await call('GET', `${a.c}/transactions/${first.id}`, { cookie: a.cookie });
    expect(after.json.status).toBe('posted');
    const entry = await call('GET', `${a.c}/entries/${after.json.entryId}`, { cookie: a.cookie });
    expect(JSON.stringify(entry.json)).toContain('Claude');
  });
});

describe('OAuth for MCP clients', () => {
  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  };

  async function register(redirect = 'https://claude.ai/api/mcp/auth_callback') {
    const res = await call('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: [redirect] } });
    expect(res.status).toBe(201);
    return { clientId: res.json.client_id as string, redirect };
  }

  it('publishes discovery metadata', async () => {
    const resource = await call('GET', '/.well-known/oauth-protected-resource/mcp');
    expect(resource.json.resource).toBe('http://api.test/mcp');
    const meta = await call('GET', '/.well-known/oauth-authorization-server');
    expect(meta.json.code_challenge_methods_supported).toEqual(['S256']);
    expect(meta.json.registration_endpoint).toBe('http://api.test/oauth/register');
  });

  it('refuses dangerous redirect URIs at registration', async () => {
    for (const uri of ['javascript:alert(1)', 'http://evil.test/cb', 'data:text/html,x', 'not a url']) {
      const res = await call('POST', '/oauth/register', { body: { redirect_uris: [uri] } });
      expect(res.status, uri).toBe(400);
    }
  });

  it('runs the whole code flow and the token works on /mcp', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const { clientId, redirect } = await register();
    const { verifier, challenge } = pkce();

    const authorize = await call(
      'GET',
      `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=S256&state=xyz&scope=ledger:read%20ledger:propose`,
    );
    expect(authorize.status).toBe(302);
    expect(authorize.headers.get('location')).toMatch(/^http:\/\/web\.test\/oauth\/consent\?/);

    const info = await call('GET', `/api/oauth/request?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirect)}`, {
      cookie: a.cookie,
    });
    expect(info.json.clientName).toBe('Claude');
    expect(info.json.redirectHost).toBe('claude.ai');

    const decision = await call('POST', '/api/oauth/approve', {
      cookie: a.cookie,
      body: { clientId, redirectUri: redirect, codeChallenge: challenge, state: 'xyz', approve: true, companyId: a.companyId, scopes: ['ledger:read', 'ledger:propose'] },
    });
    const back = new URL(decision.json.redirectTo);
    expect(back.origin + back.pathname).toBe(redirect);
    expect(back.searchParams.get('state')).toBe('xyz');
    const code = back.searchParams.get('code')!;

    // wrong verifier burns nothing useful for the attacker and returns invalid_grant
    const wrong = await call('POST', '/oauth/token', {
      form: { grant_type: 'authorization_code', code, code_verifier: 'wrong-verifier', client_id: clientId, redirect_uri: redirect },
    });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error).toBe('invalid_grant');
    // and the code is now spent, even for the right verifier
    const spent = await call('POST', '/oauth/token', {
      form: { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect },
    });
    expect(spent.status).toBe(400);

    // a fresh code, exchanged properly
    const second = await call('POST', '/api/oauth/approve', {
      cookie: a.cookie,
      body: { clientId, redirectUri: redirect, codeChallenge: challenge, approve: true, companyId: a.companyId },
    });
    const code2 = new URL(second.json.redirectTo).searchParams.get('code')!;
    const tokens = await call('POST', '/oauth/token', {
      form: { grant_type: 'authorization_code', code: code2, code_verifier: verifier, client_id: clientId, redirect_uri: redirect },
    });
    expect(tokens.status).toBe(200);
    expect(tokens.json.token_type).toBe('Bearer');
    expect(tokens.json.scope).toBe('ledger:read ledger:propose');

    const list = await mcp(tokens.json.access_token, 'tools/list');
    expect(list.status).toBe(200);
    expect(list.json.result.tools.length).toBeGreaterThan(10);
    // a refresh token is not an access token
    expect((await mcp(tokens.json.refresh_token, 'tools/list')).status).toBe(401);

    // refresh rotates: the old refresh token dies
    const refreshed = await call('POST', '/oauth/token', {
      form: { grant_type: 'refresh_token', refresh_token: tokens.json.refresh_token, client_id: clientId },
    });
    expect(refreshed.status).toBe(200);
    const replay = await call('POST', '/oauth/token', {
      form: { grant_type: 'refresh_token', refresh_token: tokens.json.refresh_token, client_id: clientId },
    });
    expect(replay.status).toBe(400);
  });

  it('will not issue a code for a company the person is not in, or post scope to a non-owner', async () => {
    const a = await newOwner();
    const b = await newOwner();
    const { clientId, redirect } = await register();
    const { challenge } = pkce();
    const res = await call('POST', '/api/oauth/approve', {
      cookie: b.cookie,
      body: { clientId, redirectUri: redirect, codeChallenge: challenge, approve: true, companyId: a.companyId },
    });
    expect(res.status).toBe(400);
    const wrongRedirect = await call('POST', '/api/oauth/approve', {
      cookie: a.cookie,
      body: { clientId, redirectUri: 'https://evil.test/cb', codeChallenge: challenge, approve: true, companyId: a.companyId },
    });
    expect(wrongRedirect.status).toBe(400);
    const denied = await call('POST', '/api/oauth/approve', {
      cookie: a.cookie,
      body: { clientId, redirectUri: redirect, codeChallenge: challenge, approve: false },
    });
    expect(new URL(denied.json.redirectTo).searchParams.get('error')).toBe('access_denied');
  });

  it('does not redirect to an unregistered address', async () => {
    const { clientId } = await register();
    const res = await call(
      'GET',
      `/oauth/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent('https://evil.test/cb')}&code_challenge=abc&code_challenge_method=S256`,
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('location')).toBeNull();
  });
});

describe('charts', () => {
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  it('draws each named source from the ledger and serves it as a picture', async () => {
    const a = await newOwner();
    await withDemoData(a);
    for (const source of core.CHART_SOURCES) {
      // one merchant over time needs a name; it says which way the money went
      const body = source === 'merchant_by_month' ? { source, text: 'blue bottle' } : { source };
      const made = await call('POST', `${a.c}/charts`, { cookie: a.cookie, body });
      expect(made.status, source).toBe(201);
      expect(made.json.chart.spec.source).toBe(source === 'merchant_by_month' ? 'merchant_out_by_month' : source);
      expect(made.json.chart.spec.series[0].points.length, source).toBeGreaterThan(0);
      expect(made.json.imageUrl).toBe(`http://web.test/api/c/${a.companyId}/charts/${made.json.chart.id}/image.png`);
    }
    const cash = await call('POST', `${a.c}/charts`, { cookie: a.cookie, body: { source: 'cash_trend', title: 'Cash on hand' } });
    expect(cash.json.chart.spec).toMatchObject({ kind: 'area', title: 'Cash on hand', unit: 'money', currency: 'USD' });
    expect(cash.json.chart.createdBy).toMatch(/^Owner \d+$/);

    const revReport = await call('GET', `${a.c}/reports/revenue-by-day`, { cookie: a.cookie });
    expect(revReport.status).toBe(200);
    expect(revReport.json.accounts.length).toBeGreaterThan(0);
    expect(revReport.json.days.length).toBe(365);
    expect(revReport.json.days.reduce((s: number, d: { total: number }) => s + d.total, 0)).toBe(revReport.json.total);
    for (const d of revReport.json.days) {
      expect(d.byAccount.length).toBe(revReport.json.accounts.length);
      expect(d.byAccount.reduce((s: number, v: number) => s + v, 0)).toBe(d.total);
    }

    const again = await call('GET', `${a.c}/charts/${cash.json.chart.id}`, { cookie: a.cookie });
    expect(again.json.spec).toEqual(cash.json.chart.spec);

    const image = await fetch(`${base}${a.c}/charts/${cash.json.chart.id}/image.png`, { headers: { cookie: a.cookie } });
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('cache-control')).toContain('no-store');
    expect(Buffer.from(await image.arrayBuffer()).subarray(0, 8).equals(PNG)).toBe(true);

    // another company cannot see it
    const b = await newOwner();
    expect((await call('GET', `${b.c}/charts/${cash.json.chart.id}`, { cookie: b.cookie })).status).toBe(404);
    expect((await fetch(`${base}${b.c}/charts/${cash.json.chart.id}/image.png`, { headers: { cookie: b.cookie } })).status).toBe(404);
    expect((await call('GET', `${a.c}/charts/not-a-chart`, { cookie: a.cookie })).status).toBe(404);
  });

  it('takes a chart of its own figures and refuses one it cannot draw', async () => {
    const a = await newOwner();
    const months = ['2026-01', '2026-02'];
    const made = await call('POST', `${a.c}/charts`, {
      cookie: a.cookie,
      body: { kind: 'column', title: 'Head count', unit: 'number', source: 'cash_trend', series: [{ name: 'People', points: months.map((x, i) => ({ x, y: i + 3 })) }] },
    });
    expect(made.status).toBe(201);
    // a spec is kept as given, even when it names a source
    expect(made.json.chart.spec).toMatchObject({ title: 'Head count', unit: 'number', series: [{ name: 'People' }] });
    expect(made.json.chart.spec.currency).toBeUndefined();

    const twoBars = await call('POST', `${a.c}/charts`, {
      cookie: a.cookie,
      body: { kind: 'bar', title: 'x', series: [{ name: 'A', points: [{ x: 'a', y: 1 }] }, { name: 'B', points: [{ x: 'a', y: 1 }] }] },
    });
    expect(twoBars.status).toBe(400);
    expect((await call('POST', `${a.c}/charts`, { cookie: a.cookie, body: { source: 'horoscope' } })).status).toBe(400);
    // a company with nothing posted gets a reason, not a chart of zeros
    const empty = await call('POST', `${a.c}/charts`, { cookie: a.cookie, body: { source: 'income_and_expenses_by_month' } });
    expect(empty.status).toBe(404);
    expect(empty.json.error.message).toMatch(/^Nothing posted for income and expenses/);
  });
});

describe('files', () => {
  it('links a private vendor logo to the company and its transactions, replaces it and restores the default', async () => {
    const a = await newOwner();
    const b = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const vendorId = await core.ensureContact(db, a.companyId, 'Slack');
    await core.ensureContact(db, b.companyId, 'Slack');
    const path = `${a.c}/vendors/${vendorId}/logo`;
    const put = (bytes: Uint8Array, cookie = a.cookie) => upload('PUT', path, cookie, bytes, 'logo.png', 'image/png');
    const vendor = async (owner = a) => {
      const { json } = await call('GET', `${owner.c}/vendors`, { cookie: owner.cookie });
      return (json.vendors as core.Vendor[]).find((v) => v.name === 'Slack')!;
    };
    const transactions = async () => (await call('GET', `${a.c}/transactions?text=Slack`, { cookie: a.cookie })).json.transactions as core.SourceTransaction[];
    const keys = () => [...stored.files.keys()].filter((k) => k.startsWith(`companies/${a.companyId}/vendor-logos/`));
    const original = { url: null, domain: 'slack.com' };
    expect((await vendor()).logo).toEqual(original);
    expect((await put(PDF)).status).toBe(400);
    expect((await put(new Uint8Array(5 * 1024 * 1024 + 1))).status).toBe(413);
    expect(keys()).toHaveLength(0);

    const first = await put(PNG);
    expect(first.status).toBe(200);
    const url = first.json.logoUrl;
    expect(url).toMatch(/^\/api\/c\/[0-9a-f-]+\/vendor-logos\/[0-9a-f-]+$/);
    expect((await vendor()).logo).toEqual({ url, domain: null });
    expect((await vendor(b)).logo).toEqual(original);
    const lines = await transactions();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((t) => t.logo?.url === url)).toBe(true);
    const [key] = keys();
    expect(Buffer.from(stored.files.get(key!)!.body).subarray(0, 4).toString()).toBe('DCF1');
    const opened = await fetch(`${base}${url}`, { headers: { cookie: a.cookie } });
    expect(opened.headers.get('content-type')).toBe('image/png');
    expect(opened.headers.get('cache-control')).toContain('no-store');
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(PNG);
    expect((await call('GET', url)).status).toBe(401);
    expect((await call('GET', url.replace(a.c, b.c), { cookie: b.cookie })).status).toBe(404);
    expect((await upload('PUT', path.replace(a.c, b.c), b.cookie, PNG, 'logo.png', 'image/png')).status).toBe(404);
    expect((await call('DELETE', path.replace(a.c, b.c), { cookie: b.cookie })).status).toBe(404);

    // A viewer can open the company's image but cannot change it.
    await confirmAddress(b.userId);
    const invite = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: b.email, role: 'viewer' } });
    await call('POST', `/api/invites/${invite.json.url.split('/invite/')[1]}/accept`, { cookie: b.cookie });
    expect((await call('GET', url, { cookie: b.cookie })).status).toBe(200);
    expect((await put(PNG, b.cookie)).status).toBe(403);
    expect((await call('DELETE', path, { cookie: b.cookie })).status).toBe(403);

    const second = await put(PNG);
    expect(second.status).toBe(200);
    expect(second.json.logoUrl).not.toBe(url);
    expect((await vendor()).logo?.url).toBe(second.json.logoUrl);
    expect((await call('GET', url, { cookie: a.cookie })).status).toBe(404);
    expect(stored.files.has(key!)).toBe(false);
    expect(keys()).toHaveLength(1);
    expect((await call('DELETE', path, { cookie: a.cookie })).status).toBe(204);
    expect(keys()).toHaveLength(0);
    expect((await vendor()).logo).toEqual(original);
    expect((await transactions())[0]!.logo).toEqual(original);
  });

  it('uses the posted vendor and keeps one uploaded image across merges', async () => {
    const a = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const put = (id: string) => upload('PUT', `${a.c}/vendors/${id}/logo`, a.cookie, PNG, 'logo.png', 'image/png');
    const merge = (keepId: string, other: string) =>
      call('POST', `${a.c}/vendors/merge`, { cookie: a.cookie, body: { keepId, mergeIds: [other] } });
    const alias = await core.ensureContact(db, a.companyId, 'Slack');
    const posted = await core.ensureContact(db, a.companyId, 'Software Co');
    const keep = await core.ensureContact(db, a.companyId, 'Software Inc');
    expect((await put(await core.ensureContact(db, a.companyId, 'Customer', 'customer'))).status).toBe(404);
    const aliasUrl = (await put(alias)).json.logoUrl;
    const postedUrl = (await put(posted)).json.logoUrl;
    expect(postedUrl).toBeTruthy();
    const lines = (await call('GET', `${a.c}/transactions?text=Slack`, { cookie: a.cookie })).json.transactions;
    const txn = `${a.c}/transactions/${lines[0].id}`;
    const accountId = (await core.accountByCode(db, a.companyId, '6200')).id;
    const categorized = await call('POST', `${txn}/categorize`, { cookie: a.cookie, body: { accountId, contactName: 'Software Co' } });
    expect(categorized.json.logo.url).toBe(postedUrl);
    expect((await merge(keep, posted)).json).toEqual({ merged: 1 });
    expect((await merge(keep, alias)).json).toEqual({ merged: 1 });
    expect((await put(alias)).status).toBe(404);
    expect((await call('GET', txn, { cookie: a.cookie })).json.logo.url).toBe(postedUrl);
    expect((await call('GET', `${a.c}/transactions/${lines[1].id}`, { cookie: a.cookie })).json.logo.url).toBe(postedUrl);
    expect((await call('GET', aliasUrl, { cookie: a.cookie })).status).toBe(404);
    expect([...stored.files.keys()].filter((k) => k.includes(a.companyId))).toHaveLength(1);
  });

  it('keeps a profile picture that the person and the people they work with can see, and no one else', async () => {
    const a = await newOwner();
    const b = await newOwner();
    const stranger = await newOwner();

    // only a picture, judged by its bytes and not by what the browser says it is
    expect((await upload('PUT', '/api/account/avatar', a.cookie, PDF, 'me.png', 'image/png')).status).toBe(400);
    const put = await upload('PUT', '/api/account/avatar', a.cookie, PNG, 'me.png', 'image/png');
    expect(put.status).toBe(200);
    expect(put.json.avatarUrl).toMatch(/^\/api\/users\/[0-9a-f-]+\/avatar\?v=/);
    const me = await call('GET', '/api/me', { cookie: a.cookie });
    expect(me.json.user.avatarUrl).toBe(put.json.avatarUrl);

    // the bucket holds only sealed bytes, told nothing of what they are
    const inBucket = [...stored.files.values()].at(-1)!;
    expect(Buffer.from(inBucket.body).subarray(0, 4).toString()).toBe('DCF1');
    expect(Buffer.from(inBucket.body).includes(Buffer.from(PNG))).toBe(false);
    expect(inBucket.contentType).toBe('application/octet-stream');

    const picture = await fetch(`${base}${put.json.avatarUrl}`, { headers: { cookie: a.cookie } });
    expect(picture.status).toBe(200);
    expect(picture.headers.get('cache-control')).toContain('no-store');
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await picture.arrayBuffer())).toEqual(PNG);

    // someone in a company with them sees it, in People too; someone who is not, does not
    expect((await call('GET', put.json.avatarUrl, { cookie: stranger.cookie })).status).toBe(404);
    await confirmAddress(b.userId);
    const made = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: b.email, role: 'viewer' } });
    expect((await call('POST', `/api/invites/${made.json.url.split('/invite/')[1]}/accept`, { cookie: b.cookie })).status).toBeLessThan(300);
    expect((await call('GET', put.json.avatarUrl, { cookie: b.cookie })).status).toBe(200);
    const members = (await call('GET', `${a.c}/members`, { cookie: b.cookie })).json.members as any[];
    expect(members.find((m) => m.email === a.email).avatarUrl).toBe(put.json.avatarUrl);
    expect(members.find((m) => m.email === b.email).avatarUrl).toBeNull();

    // a new picture replaces the old one in storage; removing it leaves initials
    const keys = () => [...stored.files.keys()].filter((k) => k.startsWith('users/'));
    const before = keys().length;
    const again = await upload('PUT', '/api/account/avatar', a.cookie, PNG, 'me2.png', 'image/png');
    expect(again.json.avatarUrl).not.toBe(put.json.avatarUrl);
    expect(keys().length).toBe(before);
    expect((await call('DELETE', '/api/account/avatar', { cookie: a.cookie })).status).toBe(204);
    expect((await call('GET', '/api/me', { cookie: a.cookie })).json.user.avatarUrl).toBeNull();
    expect(keys().length).toBe(before - 1);
  });

  it('deletes a person’s account, their books and their stored files, and ends the session', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const txn = (await call('GET', `${a.c}/transactions?limit=1`, { cookie: a.cookie })).json.transactions[0];
    expect((await upload('POST', `${a.c}/transactions/${txn.id}/files`, a.cookie, PDF, 'receipt.pdf', 'application/pdf')).status).toBe(201);
    expect((await upload('PUT', '/api/account/avatar', a.cookie, PNG, 'me.png', 'image/png')).status).toBe(200);
    const keys = () => [...stored.files.keys()].filter((k) => k.includes(a.companyId) || k.startsWith('users/'));
    const before = keys().length;
    expect(before).toBeGreaterThanOrEqual(2);

    const preview = await call('GET', '/api/account/deletion', { cookie: a.cookie });
    expect(preview.json).toEqual([expect.objectContaining({ id: a.companyId, erased: true })]);

    // not without saying so
    expect((await call('DELETE', '/api/account', { cookie: a.cookie })).status).toBe(400);
    const gone = await call('DELETE', '/api/account', { cookie: a.cookie, body: { confirm: 'delete' } });
    expect(gone.status).toBe(204);
    expect(gone.headers.get('set-cookie')).toMatch(/florin_session=;/);
    expect(keys().length).toBe(before - 2);
    expect((await call('GET', '/api/me', { cookie: a.cookie })).status).toBe(401);
    expect((await call('POST', '/api/auth/login', { body: { email: a.email, password: 'correct-horse-battery' } })).status).toBe(401);
  });

  it('attaches files to a transaction, for that company only', async () => {
    const a = await newOwner();
    const other = await newOwner();
    await withDemoData(a);
    const txn = (await call('GET', `${a.c}/transactions?limit=1`, { cookie: a.cookie })).json.transactions[0];

    const added = await upload('POST', `${a.c}/transactions/${txn.id}/files`, a.cookie, PDF, 'Blue Bottle receipt.pdf', 'application/pdf');
    expect(added.status).toBe(201);
    expect(added.json).toMatchObject({ name: 'Blue Bottle receipt.pdf', contentType: 'application/pdf', size: PDF.byteLength });
    // a file that is neither a picture, a PDF, CSV nor text is turned away
    expect((await upload('POST', `${a.c}/transactions/${txn.id}/files`, a.cookie, Uint8Array.from([1, 2, 3]), 'x.exe', 'application/octet-stream')).status).toBe(400);

    const listed = await call('GET', `${a.c}/transactions/${txn.id}/files`, { cookie: a.cookie });
    expect(listed.json).toHaveLength(1);
    expect(listed.json[0].uploadedBy).toBe(a.email.replace(/^owner(\d+)@.*$/, 'Owner $1'));
    const opened = await fetch(`${base}${a.c}/files/${added.json.id}`, { headers: { cookie: a.cookie } });
    expect(opened.status).toBe(200);
    expect(opened.headers.get('cache-control')).toContain('no-store');
    expect(opened.headers.get('content-type')).toBe('application/pdf');

    // another company cannot see it or attach to it
    expect((await call('GET', `${other.c}/files/${added.json.id}`, { cookie: other.cookie })).status).toBe(404);
    expect((await upload('POST', `${other.c}/transactions/${txn.id}/files`, other.cookie, PDF, 'r.pdf', 'application/pdf')).status).toBe(404);

    expect((await call('DELETE', `${a.c}/files/${added.json.id}`, { cookie: a.cookie })).status).toBe(204);
    expect((await call('GET', `${a.c}/transactions/${txn.id}/files`, { cookie: a.cookie })).json).toEqual([]);
    expect([...stored.files.keys()].some((k) => k.includes(added.json.id))).toBe(false);
  });

  it('lets an agent attach a file over MCP, and only with a token that can propose', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const txn = (await call('GET', `${a.c}/transactions?limit=1`, { cookie: a.cookie })).json.transactions[0];
    const tokenFor = async (scopes: string[]) =>
      (await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes } })).json.token as string;
    const proposer = await tokenFor(['ledger:read', 'ledger:propose']);
    const reader = await tokenFor(['ledger:read']);
    const attach = (token: string, args: Record<string, unknown>) => mcp(token, 'tools/call', { name: 'attach_file', arguments: args });
    const body = Buffer.from(PDF).toString('base64');

    const res = await attach(proposer, { transaction_id: txn.id, file_name: 'invoice.pdf', content_base64: body });
    expect(res.json.result.isError).toBeFalsy();
    const out = JSON.parse(res.json.result.content[0].text);
    expect(out.file).toMatchObject({ name: 'invoice.pdf', content_type: 'application/pdf', size_bytes: PDF.byteLength });
    expect(out.link).toBe(`http://web.test/c/${a.companyId}/transactions?tab=all&txn=${txn.id}`);

    // the same file people see, opening to the same bytes
    const opened = await fetch(`${base}${a.c}/files/${out.file.id}`, { headers: { cookie: a.cookie } });
    expect(new Uint8Array(await opened.arrayBuffer())).toEqual(PDF);
    const listed = await mcp(reader, 'tools/call', { name: 'list_transaction_files', arguments: { transaction_id: txn.id } });
    expect(JSON.parse(listed.json.result.content[0].text).files.map((f: any) => f.name)).toEqual(['invoice.pdf']);

    // a picture sent as a data URL is fine; an unknown kind and a read-only token are not
    const png = await attach(proposer, { transaction_id: txn.id, file_name: 'photo', content_base64: `data:image/png;base64,${Buffer.from(PNG).toString('base64')}` });
    expect(JSON.parse(png.json.result.content[0].text).file.content_type).toBe('image/png');
    const exe = await attach(proposer, { transaction_id: txn.id, file_name: 'x.exe', content_base64: Buffer.from([1, 2, 3]).toString('base64') });
    expect(exe.json.result.isError).toBe(true);
    const listedTools = await mcp(reader, 'tools/list', {});
    expect(listedTools.json.result.tools.map((t: any) => t.name)).not.toContain('attach_file');
  });
});

describe('iMessage through Photon', () => {
  let n = 0;
  const photon = () => (globalThis as any).__photon as ReturnType<typeof createPhoton>;

  /** A text arriving from Photon, the way the connection in spectrum.ts hands it over. */
  const text = (from: string, body: string, id = `spc-msg-${++n}-${Date.now()}`): Inbound => ({
    id,
    text: body,
    senderId: `+1555000${from}`,
    spaceId: `any;-;+1555000${from}`,
    group: false,
    line: 'shared',
  });
  const deliver = (message: Inbound) => photon().receive(message);

  const settle = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  it('stops queued and future alerts on both channels when a member leaves or is removed', async () => {
    const a = await newOwner();
    const b = await newOwner();
    await confirmAddress(b.userId);
    const pair = async (company: typeof a, cookie: string, provider: core.MessagingProvider, sender: string) => {
      const created = await call('POST', `${company.c}/messaging/link`, { cookie, body: { channel: provider === 'photon' ? 'imessage' : 'telegram' } });
      expect(created.status).toBe(201);
      const linked = await core.claimLink(db, created.json.linkCode, { senderId: sender, handle: null, spaceId: sender }, provider);
      return linked!.id;
    };
    const retained = await pair(b, b.cookie, 'photon', 'own-destination');
    const owner = await pair(a, a.cookie, 'photon', 'owner-destination');
    const alert = () => core.emit(db, a.companyId, 'balance.low', { accountName: 'Shared', balance: 1000, floor: 50000 });
    for (const cookie of [a.cookie, b.cookie]) {
      const made = await call('POST', `${a.c}/invites`, { cookie: a.cookie, body: { email: b.email, role: 'viewer' } });
      const token = made.json.url.split('/invite/')[1];
      expect((await call('POST', `/api/invites/${token}/accept`, { cookie: b.cookie })).status).toBe(200);
      const phone = await pair(a, b.cookie, 'photon', 'removed-phone');
      const chat = await pair(a, b.cookie, 'telegram', 'removed-chat');
      const pending = await call('POST', `${a.c}/messaging/link`, { cookie: b.cookie, body: {} });
      await alert();
      expect((await call('DELETE', `${a.c}/members/${b.userId}`, { cookie })).status).toBe(204);
      await alert();
      await photon().dispatch();
      const rows = await db.query<{ status: string }>('select status from messaging_links where id = any($1::uuid[])', [[phone, chat, pending.json.id]]);
      expect(rows.map((r) => r.status)).toEqual(['revoked', 'revoked', 'revoked']);
      expect((await core.linkedPhones(db, a.companyId)).map((l) => l.id)).toEqual([owner]);
      expect(await core.findLink(db, retained)).not.toBeNull();
    }
    expect(sentTexts.filter((m) => m.spaceId === 'owner-destination')).toHaveLength(4);
    expect(sentTexts.some((m) => m.spaceId === 'removed-phone')).toBe(false);
    expect(telegramSent.some((m) => m.chatId === 'removed-chat')).toBe(false);
  });

  it('ignores texts in a group chat', async () => {
    const before = sentTexts.length;
    await deliver({ ...text('0001', 'what is my cash balance?'), group: true });
    expect(sentTexts.length).toBe(before);
  });

  it('tells an unknown number nothing about any company', async () => {
    const before = sentTexts.length;
    await deliver(text('0002', 'what is my cash balance?'));
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.text).toContain('not linked');
    expect(sentTexts.at(-1)!.spaceId).toBe('any;-;+15550000002');
    expect(asked.some((q) => q.question.includes('cash balance'))).toBe(false);

    // and only one hint an hour, however often they text
    await deliver(text('0002', 'hello?'));
    expect(sentTexts.length).toBe(before + 1);
  });

  it('keeps iMessage preferences on the signed-in person’s link and validates alerts', async () => {
    const a = await newOwner();
    const { json: link } = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { timeZone: 'America/Los_Angeles' } });
    expect(link.settings).toEqual({ timeZone: 'America/Los_Angeles' });
    const path = `${a.c}/messaging/${link.id}`;
    const settings = { replyLength: 'brief', recap: 'weekly', insights: true, watches: [{ merchant: 'AWS', amount: 500000 }] };
    const saved = await call('PATCH', path, { cookie: a.cookie, body: settings });
    expect(saved.json.settings).toMatchObject({ ...settings, timeZone: 'America/Los_Angeles' });
    const invalid = await call('PATCH', path, { cookie: a.cookie, body: { watches: [{ merchant: 'AWS', amount: -1 }] } });
    expect(invalid.status).toBe(400);
    const other = await newOwner();
    expect((await call('PATCH', `${other.c}/messaging/${link.id}`, { cookie: other.cookie, body: { recap: 'off' } })).status).toBe(404);
    expect((await call('GET', `${a.c}/messaging`, { cookie: a.cookie })).json.links[0].settings).toMatchObject(settings);
  });

  it('links a phone with a code, answers questions, and gates approval by text', async () => {
    const a = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550003' } });
    expect(link.status).toBe(201);
    expect(link.json.linkCode).toMatch(/^DUCAT-[A-Z0-9]{6}$/);
    expect(link.json.textTo).toBe('+15550199');
    expect(assignedTo.at(-1)).toBe('+15550003');

    let before = sentTexts.length;
    await deliver(text('0003', `hi ${link.json.linkCode.toLowerCase()}`));
    // one welcome, with a useful first question and pause controls
    await settle(() => sentTexts.length > before);
    const welcome = sentTexts.slice(before);
    expect(welcome).toHaveLength(1);
    expect(welcome.every((t) => t.spaceId === 'any;-;+15550000003' && t.line === 'shared')).toBe(true);
    // the number this phone was given is kept, so it can be shown later without asking for it again
    const asked = assignedTo.length;
    const mine = await call('GET', `${a.c}/messaging`, { cookie: a.cookie });
    expect(mine.json.textTo).toBe('+15550199');
    expect(mine.json.links[0]).toMatchObject({ status: 'linked', settings: { textTo: '+15550199', line: 'shared' } });
    expect(assignedTo.length).toBe(asked);
    expect(welcome[0]!.text).toContain('linked to');
    expect(welcome[0]!.text).toContain('this week');
    expect(welcome[0]!.text).toContain('STOP');
    // a shared line shows Photon's identity, not Ducat's, so no contact card goes out on one
    expect(sharedCards.some((c) => c.spaceId === 'any;-;+15550000003')).toBe(false);

    // a question goes to the agent with this company's context
    let seen: core.Ctx | null = null;
    nextAsk = async (ctx) => {
      seen = ctx;
      return 'Cash is fine.';
    };
    before = sentTexts.length;
    await deliver(text('0003', 'how much cash do we have?'));
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.text).toBe('Cash is fine.');

    // Photon delivers at least once: the same text again is not answered again
    const repeat = text('0003', 'and what about receivables?');
    nextAsk = async () => 'Receivables are fine.';
    before = sentTexts.length;
    await deliver(repeat);
    await deliver(repeat);
    await settle(() => sentTexts.length > before);
    expect(sentTexts.length).toBe(before + 1);
    expect(seen!.companyId).toBe(a.companyId);
    expect(seen!.actor.channel).toBe('imessage');

    // make a small proposal as an agent, then try to approve it by text
    const token = (
      await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read', 'ledger:propose'] } })
    ).json.token as string;
    const meals = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json.find((x: any) => x.code === '6410');
    const queue = await mcp(token, 'tools/call', { name: 'list_review_queue', arguments: { limit: 50 } });
    const small = JSON.parse(queue.json.result.content[0].text).transactions.find(
      (t: any) => Math.abs(Number(t.amount)) < 100,
    );
    const proposed = await mcp(token, 'tools/call', {
      name: 'propose_categorization',
      arguments: { items: [{ transaction_id: small.id, account_id: meals.id, reasoning: 'Coffee.' }] },
    });
    const proposalId = JSON.parse(proposed.json.result.content[0].text).proposals[0].proposal_id as string;

    // the model tries to approve although the person only asked a question: refused
    let outcome = '';
    nextAsk = async (ctx, _q, opts) => {
      const tool = opts!.extraTools![0]!;
      outcome = await tool.run(ctx, { proposal_id: proposalId }, { webUrl: 'http://web.test' }).then(
        () => 'approved',
        (err) => `refused: ${(err as Error).message}`,
      );
      return outcome;
    };
    before = sentTexts.length;
    await deliver(text('0003', 'what is that coffee charge?'));
    await settle(() => sentTexts.length > before);
    expect(outcome).toMatch(/^refused/);
    expect((await call('GET', `${a.c}/proposals/${proposalId}`, { cookie: a.cookie })).json.status).toBe('open');

    // the person says approve: it goes through, recorded as their decision
    before = sentTexts.length;
    await deliver(text('0003', 'approve'));
    await settle(() => sentTexts.length > before);
    expect(outcome).toBe('approved');
    const done = (await call('GET', `${a.c}/proposals/${proposalId}`, { cookie: a.cookie })).json;
    expect(done.status).toBe('approved');

    // STOP pauses alerts, START resumes
    before = sentTexts.length;
    await deliver(text('0003', 'STOP'));
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.text).toContain('Paused');
    const links = await call('GET', `${a.c}/messaging`, { cookie: a.cookie });
    expect(links.json.links[0].settings.paused).toBe(true);
  });

  it('shares Ducat\'s contact card after the welcome on a dedicated line', async () => {
    const a = await newOwner();
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550007' } });
    const before = sentTexts.length;
    await deliver({ ...text('0007', link.json.linkCode), line: '+15550100' });
    await settle(() => sharedCards.some((c) => c.spaceId === 'any;-;+15550000007'));
    expect(sentTexts.length - before).toBe(1);
    expect(sharedCards.filter((c) => c.spaceId === 'any;-;+15550000007')).toEqual([{ spaceId: 'any;-;+15550000007', line: '+15550100' }]);
  });

  it('approves and rejects a batch of proposals by text when the owner says so', async () => {
    const a = await newOwner();
    await reviewEverything(a);
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550006' } });
    let before = sentTexts.length;
    await deliver(text('0006', link.json.linkCode));
    await settle(() => sentTexts.length > before);

    // an agent proposes three categorizations as one change set
    const token = (
      await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'Claude', scopes: ['ledger:read', 'ledger:propose'] } })
    ).json.token as string;
    const revenue = (await call('GET', `${a.c}/accounts`, { cookie: a.cookie })).json.find((x: any) => x.type === 'income');
    const queue = await mcp(token, 'tools/call', { name: 'list_review_queue', arguments: { limit: 50 } });
    const [t1, t2, t3, t4] = JSON.parse(queue.json.result.content[0].text).transactions;
    const proposed = await mcp(token, 'tools/call', {
      name: 'propose_categorization',
      arguments: { change_set: 'revenue-review', items: [t1, t2, t3].map((t: any) => ({ transaction_id: t.id, account_id: revenue.id, reasoning: 'Revenue.' })) },
    });
    expect(proposed.json.result.content[0].text).not.toContain('error');
    const [p1, p2, p3] = JSON.parse(proposed.json.result.content[0].text).proposals.map((p: any) => p.proposal_id as string);
    // a limit far below the batch: it holds journal entries, not categorizations
    await db.query(`update companies set settings = settings || '{"messageApprovalLimit": 1}'::jsonb where id = $1`, [a.companyId]);

    const results: unknown[] = [];
    const use = (name: string, input: Record<string, unknown>, first?: () => Promise<unknown>) => {
      nextAsk = async (ctx, _q, opts) => {
        await first?.();
        const tool = opts!.extraTools!.find((t) => t.name === name);
        if (!tool && opts!.readOnly) {
          results.push('refused: read-only turn');
          return 'No changes.';
        }
        if (!tool) throw new Error(`Missing tool ${name}`);
        results.push(await tool.run(ctx, input, { webUrl: 'http://web.test' }).catch((err) => `refused: ${(err as Error).message}`));
        return 'Done.';
      };
    };
    const say = async (body: string) => {
      before = sentTexts.length;
      await deliver(text('0006', body));
      await settle(() => sentTexts.length > before);
    };
    const status = async (id: string) => (await call('GET', `${a.c}/proposals/${id}`, { cookie: a.cookie })).json.status;

    // "don't approve" is not a yes
    use('approve_proposals_by_text', { change_set: 'revenue-review' });
    await say("don't approve those yet");
    expect(results.at(-1)).toMatch(/^refused/);
    expect(await status(p1)).toBe('open');

    // "no, that one is a transfer": that one is rejected, nothing posts
    use('reject_proposals_by_text', { proposal_ids: [p1], reason: 'It is a transfer.' });
    await say('No, the first one is a transfer');
    expect(results.at(-1)).toEqual({ rejected: 1 });
    expect(await status(p1)).toBe('rejected');

    // "just approve them": the rest of the change set at once, however large, but not what was added after
    let late = '';
    use('approve_proposals_by_text', { change_set: 'revenue-review' }, async () => {
      await new Promise((r) => setTimeout(r, 5));
      const res = await mcp(token, 'tools/call', {
        name: 'propose_categorization',
        arguments: { change_set: 'revenue-review', items: [{ transaction_id: t4.id, account_id: revenue.id, reasoning: 'Late.' }] },
      });
      late = JSON.parse(res.json.result.content[0].text).proposals[0].proposal_id;
    });
    await say('Just approve them');
    expect(results.at(-1)).toEqual({ approved: 2 });
    expect([await status(p2), await status(p3)]).toEqual(['approved', 'approved']);
    expect(await status(late)).toBe('open');
  });

  it('hands a text to the jobs to answer, and texts the person when every try failed', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550005' } });
    let before = sentTexts.length;
    await deliver(text('0005', link.json.linkCode));
    await settle(() => sentTexts.length > before);

    const queued: ReplyRequest[] = [];
    photon().useQueue(async (request) => void queued.push(request));
    try {
      before = sentTexts.length;
      const first = text('0005', 'how much cash?');
      const second = text('0005', 'and receivables?');
      await deliver(first);
      // a second text while the first waits: it is not part of the first one's thread
      await deliver(second);
      expect(queued.map((q) => q.messageId)).toEqual([first.id, second.id]);
      expect(sentTexts.length).toBe(before);

      nextAsk = async (_ctx, _q, opts) => {
        expect(opts!.step).toBeDefined();
        return 'Cash is fine.';
      };
      const ids: string[] = [];
      await photon().replier.answer(queued[0]!, (id, run) => (ids.push(id), run()));
      expect(ids).toEqual(['read the request', 'read the thread', 'handle attachments and commands', 'send the reply']);
      expect(sentTexts.at(-1)!.text).toBe('Cash is fine.');
      expect(asked.at(-1)!.context).not.toContain('and receivables?');

      // a text Photon never delivered from this phone is not answered, whatever the event says
      before = sentTexts.length;
      await photon().replier.answer({ linkId: queued[0]!.linkId, messageId: 'spc-forged' }, (_id, run) => run());
      expect(sentTexts.length).toBe(before);

      // the model is down: the job is left to try again, and after the last try the person hears so
      nextAsk = async () => {
        throw new Error('socket hang up');
      };
      before = sentTexts.length;
      await expect(photon().replier.answer(queued[1]!, (_id, run) => run())).rejects.toThrow('socket hang up');
      // the second text's thread has the first one's answer, sent after the second arrived
      expect(asked.at(-1)!.question).toBe('and receivables?');
      expect(asked.at(-1)!.context).toContain('You: Cash is fine.');
      expect(sentTexts.length).toBe(before);
      await photon().replier.failed(queued[1]!);
      expect(sentTexts.at(-1)!.text).toBe(GAVE_UP);
    } finally {
      photon().useQueue(undefined);
    }

    // answered here, with no jobs: a failure still gets a text
    nextAsk = async () => {
      throw new Error('socket hang up');
    };
    before = sentTexts.length;
    await deliver(text('0005', 'cash again?'));
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.text).toBe(GAVE_UP);
  });

  it('answers a text left unanswered by a process that stopped, once, and takes no texts while stopping', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550008' } });
    let before = sentTexts.length;
    await deliver(text('0008', link.json.linkCode));
    await settle(() => sentTexts.length > before);
    const mine = () => sentTexts.filter((t) => t.spaceId === 'any;-;+15550000008');

    // a deploy stopped the process answering these: they were kept, and nothing was sent after them
    const phone = (await core.findLinkBySender(db, '+15550000008'))!;
    await core.recordMessage(db, phone, 'in', 'Why were payroll taxes so high?', { externalId: 'spc-lost-1' });
    await core.recordMessage(db, phone, 'in', 'Hello?', { externalId: 'spc-lost-2' });

    // not yet: an answer may still be on its way
    nextAsk = async () => 'Recovered answer.';
    before = mine().length;
    await photon().recover();
    expect(mine().length).toBe(before);

    // once it has waited, the latest text is answered, with the one before it in its thread
    await photon().recover({ olderThanMs: 0 });
    expect(mine().length).toBe(before + 1);
    expect(mine().at(-1)!.text).toBe('Recovered answer.');
    const recovered = asked.filter((q) => q.question === 'Hello?').at(-1)!;
    expect(recovered.context).toContain('Them: Why were payroll taxes so high?');

    // only once
    await photon().recover({ olderThanMs: 0 });
    expect(mine().length).toBe(before + 1);

    // while stopping, a new text is left for the instance taking over: not taken, so it can still be answered
    const stopping = createPhoton({
      db,
      config: { projectId: undefined, projectSecret: undefined, lineNumber: undefined },
      webUrl: 'http://web.test',
      ask: async () => 'From the old instance.',
      log: () => {},
      line: { send: async () => {}, sendImage: async () => {}, assign: async () => null, listen: () => {}, stop: async () => {} },
    });
    await stopping.drain(1000);
    const late = text('0008', 'what is my cash balance?');
    await stopping.receive(late);
    expect(await core.firstDelivery(db, 'photon', late.id)).toBe(true);
  });

  it('links a Telegram chat with a code, answers there, and sends its alerts there', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const chat = '700000001';
    const tg = (body: string, id = `${chat}:${++n}`): Inbound => ({ id, text: body, senderId: '4242', spaceId: chat, group: false, line: null, handle: '@ada' });
    const inChat = () => telegramSent.filter((m) => m.chatId === chat);

    const info = await call('GET', `${a.c}/messaging`, { cookie: a.cookie });
    expect(info.json.telegram).toEqual({ configured: true, username: 'ducat_agent_bot' });
    const company = await call('GET', `${a.c}/company`, { cookie: a.cookie });
    expect(company.json.features).toMatchObject({ telegram: true });

    // an iMessage code is for iMessage: sent to the bot, it links nothing
    const phoneCode = (await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: {} })).json.linkCode as string;
    await photon().receive(tg(`/start ${phoneCode}`), 'telegram');
    expect(inChat().at(-1)!.text).toContain('not linked');

    // the Telegram code comes with a link that opens the bot with the code in it
    const started = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { channel: 'telegram' } });
    expect(started.status).toBe(201);
    expect(started.json.provider).toBe('telegram');
    expect(started.json.openUrl).toBe(`https://t.me/ducat_agent_bot?start=${started.json.linkCode}`);
    let before = inChat().length;
    await photon().receive(tg(`/start ${started.json.linkCode}`), 'telegram');
    expect(inChat().slice(before).map((m) => m.text)).toEqual(expect.arrayContaining(['Hello, this is Ducat!']));
    const linked = (await call('GET', `${a.c}/messaging`, { cookie: a.cookie })).json.links.find((l: any) => l.id === started.json.id);
    expect(linked).toMatchObject({ status: 'linked', provider: 'telegram', handle: '@ada' });

    // a question is answered in the chat, and what the assistant does is recorded as through Telegram
    let seen: core.Ctx | null = null;
    nextAsk = async (ctx) => {
      seen = ctx;
      return 'Cash is fine.';
    };
    const textsBefore = sentTexts.length;
    await photon().receive(tg('how much cash do we have?'), 'telegram');
    expect(inChat().at(-1)!.text).toBe('Cash is fine.');
    expect(seen!.actor.channel).toBe('telegram');
    expect(sentTexts.length).toBe(textsBefore);

    // /start again just says hello; /stop pauses alerts
    await photon().receive(tg('/start'), 'telegram');
    expect(inChat().at(-1)!.text).toContain('You are linked to');
    await photon().receive(tg('/stop'), 'telegram');
    expect(inChat().at(-1)!.text).toContain('Paused');
    await photon().receive(tg('/start@ducat_agent_bot'), 'telegram');
    await photon().receive(tg('START'), 'telegram');
    expect(inChat().at(-1)!.text).toBe('Alerts are back on.');

    // an alert goes to the chat, not to a phone
    before = inChat().length;
    await core.emit(db, a.companyId, 'balance.low', { accountName: 'Checking', balance: 1000, floor: 500000 });
    await photon().dispatch();
    expect(inChat().length).toBe(before + 1);
    expect(inChat().at(-1)!.text).toContain('Low balance');
    expect(sentTexts.length).toBe(textsBefore);
  });

  it('sends a chart as a picture and shows what it is doing as a reaction', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550004' } });
    let before = sentTexts.length;
    await deliver(text('0004', link.json.linkCode));
    await settle(() => sentTexts.length > before);

    // the model builds a chart, sends it, then answers; each tool shows as a reaction
    const reactions: string[] = [];
    const status = {
      react: async (emoji: string) => void reactions.push(emoji),
      clear: async () => void reactions.push('cleared'),
      typing: async (on: boolean) => void reactions.push(on ? 'typing' : 'stopped typing'),
    };
    nextAsk = async (ctx, _q, opts) => {
      await opts!.onStatus!('build_chart');
      const chart = await core.createChart(ctx, await core.chartFromSource(ctx, { source: 'cash_trend' }));
      await opts!.onStatus!('get_chart_image');
      await opts!.onImage!({ png: Buffer.from('png'), name: 'cash.png', chartId: chart.id, title: chart.spec.title });
      return 'Here is your cash over the last 90 days.';
    };
    const images = sentImages.length;
    before = sentTexts.length;
    await deliver({ ...text('0004', 'chart my cash'), status });
    await settle(() => sentTexts.length > before);
    expect(sentImages.length).toBe(images + 1);
    expect(sentImages.at(-1)).toMatchObject({ spaceId: 'any;-;+15550000004', name: 'cash.png' });
    expect(sentTexts.at(-1)!.text).toBe('Here is your cash over the last 90 days.');
    // the last reaction is left on their text
    expect(reactions).toEqual(['👀', 'typing', '📊', '📊', 'stopped typing']);

    // the picture is in the thread the assistant reads next time
    const thread = await call('GET', `${a.c}/messaging`, { cookie: a.cookie });
    expect(thread.status).toBe(200);
    const rows = await db.query<{ body: string }>(
      `select body from messages where link_id = $1 and direction = 'out' order by created_at desc limit 2`,
      [thread.json.links[0].id],
    );
    expect(rows.map((r) => r.body)).toContain('[chart] Cash');
  });

  it('turns a new event into one text for a linked phone, and stays quiet when paused', async () => {
    const a = await newOwner();
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: {} });
    let before = sentTexts.length;
    await deliver(text('0004', link.json.linkCode));
    await settle(() => sentTexts.length > before);

    await photon().dispatch(); // drain whatever earlier tests left behind
    before = sentTexts.length;
    // transactions and proposals are never texted, however many arrive: they wait in the app
    await core.emit(db, a.companyId, 'transaction.needs_input', {
      transactionId: null,
      amount: -128_400,
      date: '2026-12-07',
      description: 'ACME SUPPLY CO',
      sourceAccountName: 'Checking',
    });
    await core.emit(db, a.companyId, 'transaction.new', { transactionId: null, amount: 5_494_741, description: 'Payment', sourceAccountName: 'Checking' });
    for (const summary of ['Categorize as Employee Benefits', 'Categorize as Bank Fees']) {
      await core.emit(db, a.companyId, 'proposal.created', { proposalId: null, summary, changeSet: null, actor: 'Claude (for Mo)', channel: 'mcp' });
    }
    await photon().dispatch();
    expect(sentTexts.length).toBe(before);

    // the rare things are: cash running low
    await core.emit(db, a.companyId, 'balance.low', { accountName: 'Checking', balance: 1000, floor: 500000 });
    await photon().dispatch();
    expect(sentTexts.length).toBe(before + 1);
    expect(sentTexts.at(-1)!.text).toContain('Low balance: Checking');
    expect(sentTexts.at(-1)!.spaceId).toBe('any;-;+15550000004');

    // dispatching again sends nothing: each event is claimed once
    await photon().dispatch();
    expect(sentTexts.length).toBe(before + 1);

    // a fix run's proposals are not texted: one text when the run ends
    for (let i = 0; i < 6; i++) {
      await core.emit(db, a.companyId, 'proposal.created', { proposalId: null, summary: 'Categorize', changeSet: 'fix-202612110042', actor: 'Ducat assistant', channel: 'api' });
    }
    await core.emit(db, a.companyId, 'fix.finished', { runId: null, status: 'done', proposed: 6, applied: 6, channel: 'web' });
    await photon().dispatch();
    expect(sentTexts.length).toBe(before + 2);
    expect(sentTexts.at(-1)!.text).toContain('Fixed the books: 6 changes applied');
    before += 2;

    // this phone was linked without a number of its own being kept, so the line's is the one to text
    const asked = assignedTo.length;
    expect((await call('GET', `${a.c}/messaging`, { cookie: a.cookie })).json.textTo).toBe('+15550100');
    expect(assignedTo.length).toBe(asked);
    // on a line with no number of its own, the phone's is asked for once, then remembered
    sharedLineOnly = true;
    try {
      expect((await call('GET', `${a.c}/messaging`, { cookie: a.cookie })).json.textTo).toBe('+15550199');
      expect((await call('GET', `${a.c}/messaging`, { cookie: a.cookie })).json.textTo).toBe('+15550199');
    } finally {
      sharedLineOnly = false;
    }
    expect(assignedTo.length).toBe(asked + 1);
    expect(assignedTo.at(-1)).toBe('+15550000004');

    await deliver(text('0004', 'stop'));
    await settle(() => sentTexts.length > before + 1);
    const afterStop = sentTexts.length;
    await core.emit(db, a.companyId, 'balance.low', { accountName: 'Checking', balance: 1000, floor: 500000 });
    await photon().dispatch();
    expect(sentTexts.length).toBe(afterStop);
  });
});

describe('customer service', () => {
  it('lets a super user read a company only while its owner allows it, and never change it', async () => {
    const owner = await newOwner();
    const staff = await newOwner();
    const stranger = await newOwner();

    // off by default, and being a super user opens nothing by itself
    expect((await call('GET', `${owner.c}/company`, { cookie: owner.cookie })).json.supportAccess).toBe(false);
    expect((await call('GET', '/api/me', { cookie: staff.cookie })).json.user.superuser).toBeUndefined();
    expect(await core.setSuperuser(db, staff.email.toUpperCase(), true)).toBe(true);
    expect(await core.setSuperuser(db, 'nobody@example.test', true)).toBe(false);
    expect((await call('GET', '/api/me', { cookie: staff.cookie })).json.user.superuser).toBe(true);
    expect((await call('GET', `${owner.c}/company`, { cookie: staff.cookie })).status).toBe(404);
    expect((await call('GET', `${owner.c}/transactions`, { cookie: staff.cookie })).status).toBe(404);
    expect((await call('GET', `${owner.c}/events/stream`, { cookie: staff.cookie })).status).toBe(404);
    const hidden = await call('GET', '/api/support/companies', { cookie: staff.cookie });
    expect(hidden.status).toBe(200);
    expect(hidden.json.map((c: any) => c.id)).not.toContain(owner.companyId);

    // the list is for super users alone
    expect((await call('GET', '/api/support/companies', { cookie: stranger.cookie })).status).toBe(404);
    expect((await call('GET', '/api/support/companies')).status).toBe(401);

    // only an owner turns it on; a super user cannot turn it on for themselves
    expect((await call('PATCH', `${owner.c}/company`, { cookie: staff.cookie, body: { supportAccess: true } })).status).toBe(404);
    const on = await call('PATCH', `${owner.c}/company`, { cookie: owner.cookie, body: { supportAccess: true } });
    expect(on.status).toBe(200);
    expect(on.json.supportAccess).toBe(true);
    expect(on.json.support).toBeUndefined();

    // now the super user can find it and read it, as customer service
    const listed = await call('GET', `/api/support/companies?q=${encodeURIComponent(owner.email)}`, { cookie: staff.cookie });
    expect(listed.json).toEqual([expect.objectContaining({ id: owner.companyId, owners: [owner.email] })]);
    const seen = await call('GET', `${owner.c}/company`, { cookie: staff.cookie });
    expect(seen.status).toBe(200);
    expect(seen.json).toMatchObject({ role: 'viewer', support: true });
    expect((await call('GET', `${owner.c}/transactions`, { cookie: staff.cookie })).status).toBe(200);
    expect((await call('GET', `${owner.c}/reports/trial-balance`, { cookie: staff.cookie })).status).toBe(200);

    // and change nothing, the setting included
    for (const [method, path, body] of [
      ['PATCH', '/company', { name: 'Taken over' }],
      ['PATCH', '/company', { supportAccess: true }],
      ['POST', '/invites', { email: staff.email, role: 'owner' }],
      ['POST', '/tokens', { name: 'mine', scopes: ['ledger:read'] }],
      ['POST', '/connections', { provider: 'demo' }],
      ['POST', '/ask', { question: 'hello' }],
      ['DELETE', `/members/${owner.userId}`, undefined],
    ] as const) {
      const res = await call(method, `${owner.c}${path}`, { cookie: staff.cookie, body });
      expect([method, path, res.status]).toEqual([method, path, 403]);
    }
    expect((await call('GET', `${owner.c}/company`, { cookie: owner.cookie })).json.name).not.toBe('Taken over');
    expect(await core.membership(db, staff.userId, owner.companyId)).toBeNull();
    expect((await call('GET', '/api/me', { cookie: staff.cookie })).json.companies.map((c: any) => c.id)).not.toContain(owner.companyId);

    // someone who is not a super user gets nothing from the setting
    expect((await call('GET', `${owner.c}/company`, { cookie: stranger.cookie })).status).toBe(404);

    // an API key of the super user's own is no way in: people only
    const key = await call('POST', `${staff.c}/tokens`, { cookie: staff.cookie, body: { name: 'key', scopes: ['ledger:read'] } });
    expect(key.status).toBe(201);
    expect((await call('GET', `${owner.c}/company`, { token: key.json.token })).status).toBe(403);

    // the owner sees the setting change and the visit in the audit log
    const log = await call('GET', `${owner.c}/audit`, { cookie: owner.cookie });
    const actions = log.json.map((e: any) => e.action);
    expect(actions).toContain('support.access_allowed');
    expect(log.json.find((e: any) => e.action === 'support.viewed')).toMatchObject({ actorLabel: expect.stringContaining('Ducat support') });
    expect(actions.filter((a: string) => a === 'support.viewed')).toHaveLength(1);

    // off again: closed at once, and gone from the list
    const off = await call('PATCH', `${owner.c}/company`, { cookie: owner.cookie, body: { supportAccess: false } });
    expect(off.json.supportAccess).toBe(false);
    expect((await call('GET', `${owner.c}/company`, { cookie: staff.cookie })).status).toBe(404);
    expect((await call('GET', `${owner.c}/transactions`, { cookie: staff.cookie })).status).toBe(404);
    expect((await call('GET', '/api/support/companies', { cookie: staff.cookie })).json.map((c: any) => c.id)).not.toContain(owner.companyId);

    // taking super user status away closes it too, even with the setting on
    await call('PATCH', `${owner.c}/company`, { cookie: owner.cookie, body: { supportAccess: true } });
    expect((await call('GET', `${owner.c}/company`, { cookie: staff.cookie })).status).toBe(200);
    await core.setSuperuser(db, staff.email, false);
    expect((await call('GET', `${owner.c}/company`, { cookie: staff.cookie })).status).toBe(404);
    expect((await call('GET', '/api/support/companies', { cookie: staff.cookie })).status).toBe(404);
  });

  it('keeps the setting with owners', async () => {
    const owner = await newOwner();
    const other = await newOwner();
    await db.query(`insert into memberships (user_id, company_id, role) values ($1, $2, 'accountant')`, [other.userId, owner.companyId]);
    expect((await call('PATCH', `${owner.c}/company`, { cookie: other.cookie, body: { supportAccess: true } })).status).toBe(403);
    expect((await call('GET', `${owner.c}/company`, { cookie: owner.cookie })).json.supportAccess).toBe(false);
  });
});

describe('taxes', () => {
  const year = new Date().getUTCFullYear() - 1;

  it('is for the people working on the return, and keeps tax IDs and documents sealed', async () => {
    const a = await newOwner();
    const other = await newOwner();
    const t = `${a.c}/taxes`;
    const first = await call('GET', `${t}/${year}`, { cookie: a.cookie });
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    expect(first.json).toMatchObject({ year, stage: 'books', einLast4: null, can: { edit: true, sign: true, review: false } });
    expect((await call('GET', t, { cookie: other.cookie })).status).not.toBe(200);
    expect((await call('GET', t)).status).toBe(401);

    const ein = await call('PUT', `${t}/${year}/ein`, { cookie: a.cookie, body: { ein: '12-3454821' } });
    expect(ein.json.einLast4).toBe('4821');
    expect(JSON.stringify(ein.json)).not.toContain('123454821');
    expect((await call('POST', `${t}/${year}/reveal`, { cookie: a.cookie, body: {} })).json).toEqual({ taxId: '123454821' });
    expect((await call('PUT', `${t}/${year}/ein`, { cookie: a.cookie, body: { ein: '12' } })).status).toBe(400);

    const bad = await call('PATCH', `${t}/${year}/details`, { cookie: a.cookie, body: { ein: '123454821' } });
    expect(bad.status).toBe(400);
    const good = await call('PATCH', `${t}/${year}/details`, { cookie: a.cookie, body: { legalName: 'Acme, Inc.', formationState: 'DE' } });
    expect(good.json.returns.map((r: any) => r.key)).toEqual(['US', 'DE-franchise']);

    const up = await upload('POST', `${t}/${year}/documents/prior_return`, a.cookie, PDF, '1120.pdf', 'application/pdf');
    expect(up.status).toBe(200);
    const doc = up.json.documents[0];
    expect(doc).toMatchObject({ name: '1120.pdf', kind: 'prior_return' });
    const read = await fetch(`${base}${t}/${year}/documents/${doc.id}`, { headers: { cookie: a.cookie } });
    expect(Buffer.from(await read.arrayBuffer())).toEqual(Buffer.from(PDF));
    expect((await call('GET', `${other.c}/taxes/${year}/documents/${doc.id}`, { cookie: other.cookie })).status).toBe(404);
    // nor through the route for receipts
    expect((await call('GET', `${a.c}/files/${doc.id}`, { cookie: a.cookie })).status).toBe(404);
    expect((await upload('POST', `${t}/${year}/documents/passport`, a.cookie, PDF, 'x.pdf', 'application/pdf')).status).toBe(400);
    expect((await call('DELETE', `${t}/${year}/documents/${doc.id}`, { cookie: a.cookie })).json.documents).toEqual([]);
  });

  it('gives an API token the status and the suggestions, never the return', async () => {
    const a = await newOwner();
    await call('PUT', `${a.c}/taxes/${year}/ein`, { cookie: a.cookie, body: { ein: '12-3454821' } });
    const token = (await call('POST', `${a.c}/tokens`, { cookie: a.cookie, body: { name: 'bot', scopes: ['ledger:read', 'ledger:propose', 'ledger:post'] } })).json.token as string;
    expect((await call('GET', `${a.c}/taxes/${year}`, { token })).status).toBe(403);
    expect((await call('POST', `${a.c}/taxes/${year}/reveal`, { token, body: {} })).status).toBe(403);
    const status = await mcp(token, 'tools/call', { name: 'get_tax_status', arguments: { year } });
    expect(status.status).toBe(200);
    expect(JSON.stringify(status.json)).toContain('openItems');
    expect(JSON.stringify(status.json)).not.toContain('4821');
  });
});
