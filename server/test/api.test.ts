import { createHash, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as core from '@florin/core';
import { Webhook } from 'standardwebhooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import type { Deps } from '../src/http';
import { mcpRouter } from '../src/mcp';
import type { Ask } from '../src/model';
import { oauthConsentRouter, oauthRouter } from '../src/oauth';
import { createPhoton } from '../src/photon';

let db: core.Db;
let server: Server;
let base: string;

const WEBHOOK_SECRET = `whsec_${Buffer.from('florin-test-webhook-secret-0001').toString('base64')}`;
const sentTexts: { path: string; body: any; key: string }[] = [];
const asked: { question: string; context?: string }[] = [];
let nextAsk: Ask = async () => 'ok';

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
  return { cookie, companyId, email, c: `/api/c/${companyId}` };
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
  const photon = createPhoton({
    db,
    config: { apiKey: 'test-key', projectId: 'proj_1', webhookSecret: WEBHOOK_SECRET, agentId: undefined, lineNumber: '+15550100' },
    webUrl: 'http://web.test',
    ask: (ctx, question, opts) => {
      asked.push({ question, context: opts?.context });
      return nextAsk(ctx, question, opts);
    },
    log: () => {},
    fetch: (async (url: string, init: RequestInit) => {
      sentTexts.push({
        path: new URL(url).pathname,
        body: JSON.parse(String(init.body)),
        key: (init.headers as Record<string, string>)['idempotency-key']!,
      });
      return new Response(JSON.stringify({ status: 'dispatched', assignedPhoneNumber: '+15550199' }), { status: 202 });
    }) as typeof fetch,
  });
  (globalThis as any).__photon = photon;
  const deps: Deps = {
    db,
    webUrl: 'http://web.test',
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    model: null,
    ask: null,
    messaging: { configured: photon.configured, lineNumber: photon.lineNumber, assign: photon.assign },
  };
  const app = createApp(deps, {
    root: [oauthRouter(deps), mcpRouter(deps), photon.router],
    api: [oauthConsentRouter(deps)],
  });
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server?.close();
  await db?.close();
});

describe('sessions and tenancy', () => {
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
    expect((await call('POST', '/api/auth/logout', { cookie: a.cookie })).status).toBe(204);
    expect((await call('GET', '/api/me', { cookie: a.cookie })).status).toBe(401);
  });
});

describe('books over HTTP', () => {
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
    expect(many.json.skipped).toHaveLength(1); // the one already posted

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

describe('iMessage through Photon', () => {
  const hook = new Webhook(WEBHOOK_SECRET);
  let n = 0;

  async function deliver(message: Record<string, unknown>, opts: { id?: string; tamper?: boolean } = {}) {
    const id = opts.id ?? `msg_${++n}_${Date.now()}`;
    const payload = JSON.stringify({ type: 'message.received', data: { object: { id: `pho_msg_${id}`, ...message } } });
    const timestamp = new Date();
    const response = await fetch(`${base}/webhooks/photon`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'webhook-id': id,
        'webhook-timestamp': String(Math.floor(timestamp.getTime() / 1000)),
        'webhook-signature': hook.sign(id, timestamp, payload),
      },
      body: opts.tamper ? payload.replace('message.received', 'message.receivedX') : payload,
    });
    return response.status;
  }

  const text = (from: string, body: string) => ({
    platform: 'imessage',
    content: { type: 'text', format: 'plain', text: body },
    sentBy: { id: `pho_usr_${from}`, handle: `+1555${from}`, kind: 'human' },
    receivedBy: { id: 'pho_usr_agent', handle: '+15550100', kind: 'agent' },
    space: { id: `pho_spc_${from}`, kind: 'direct' },
    status: 'received',
  });

  const settle = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  };

  it('rejects a tampered delivery', async () => {
    const before = sentTexts.length;
    expect(await deliver(text('0001', 'hello'), { tamper: true })).toBe(400);
    expect(sentTexts.length).toBe(before);
  });

  it('tells an unknown number nothing about any company', async () => {
    const before = sentTexts.length;
    expect(await deliver(text('0002', 'what is my cash balance?'))).toBe(200);
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.body.content.text).toContain('not linked');
    expect(asked.some((q) => q.question.includes('cash balance'))).toBe(false);
  });

  it('links a phone with a code, answers questions, and gates approval by text', async () => {
    const a = await newOwner();
    await withDemoData(a);
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: { handle: '+15550003' } });
    expect(link.status).toBe(201);
    expect(link.json.linkCode).toMatch(/^DUCAT-[A-Z0-9]{6}$/);
    expect(link.json.textTo).toBe('+15550199');

    let before = sentTexts.length;
    await deliver(text('0003', `hi ${link.json.linkCode.toLowerCase()}`));
    await settle(() => sentTexts.length > before);
    const welcome = sentTexts.at(-1)!;
    expect(welcome.path).toBe('/v1/projects/proj_1/messages');
    expect(welcome.body.spaceId).toBe('pho_spc_0003');
    expect(welcome.body.senderId).toBe('pho_usr_agent');
    expect(welcome.body.content.text).toContain('Linked to');

    // a question goes to the agent with this company's context
    let seen: core.Ctx | null = null;
    nextAsk = async (ctx) => {
      seen = ctx;
      return 'Cash is fine.';
    };
    before = sentTexts.length;
    await deliver(text('0003', 'how much cash do we have?'));
    await settle(() => sentTexts.length > before);
    expect(sentTexts.at(-1)!.body.content.text).toBe('Cash is fine.');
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
    expect(sentTexts.at(-1)!.body.content.text).toContain('Paused');
    const links = await call('GET', `${a.c}/messaging`, { cookie: a.cookie });
    expect(links.json.links[0].settings.paused).toBe(true);
  });

  it('turns a new event into one text for a linked phone, and stays quiet when paused', async () => {
    const photon = (globalThis as any).__photon as ReturnType<typeof createPhoton>;
    const a = await newOwner();
    const link = await call('POST', `${a.c}/messaging/link`, { cookie: a.cookie, body: {} });
    let before = sentTexts.length;
    await deliver(text('0004', link.json.linkCode));
    await settle(() => sentTexts.length > before);

    await photon.dispatch(); // drain whatever earlier tests left behind
    before = sentTexts.length;
    await core.emit(db, a.companyId, 'transaction.needs_input', {
      transactionId: null,
      amount: -128_400,
      date: '2026-12-07',
      description: 'ACME SUPPLY CO',
      sourceAccountName: 'Checking',
    });
    await photon.dispatch();
    expect(sentTexts.length).toBe(before + 1);
    expect(sentTexts.at(-1)!.body.content.text).toContain('$1,284.00 went to ACME SUPPLY CO');
    expect(sentTexts.at(-1)!.body.spaceId).toBe('pho_spc_0004');

    // dispatching again sends nothing: each event is claimed once
    await photon.dispatch();
    expect(sentTexts.length).toBe(before + 1);

    await deliver(text('0004', 'stop'));
    await settle(() => sentTexts.length > before + 1);
    const afterStop = sentTexts.length;
    await core.emit(db, a.companyId, 'balance.low', { accountName: 'Checking', balance: 1000, floor: 500000 });
    await photon.dispatch();
    expect(sentTexts.length).toBe(afterStop);
  });
});
