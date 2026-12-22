import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as core from '@florin/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { createBilling } from '../src/billing';
import type { Deps } from '../src/http';
import { createModels, DEFAULT_MODEL } from '../src/model';
import { mediaReader } from '../src/text-media';
import { formOf, type Params, type StripeApi } from '../src/stripe-api';

/** Stands in for Stripe: what was asked of it, and the subscriptions it would answer with. */
const calls: { method: string; path: string; params: any }[] = [];
let subscriptions: any[] = [];
let openSessions: { id: string }[] = [];
let down = false;
let customers = 0;

const subscription = (plan: string, over: object = {}) => ({
  id: `sub_${plan}`,
  status: 'active',
  current_period_end: 1_900_000_000,
  cancel_at_period_end: false,
  cancel_at: null,
  items: { data: [{ id: `si_${plan}`, price: { id: `price_${plan}`, metadata: { ducat_plan: plan } } }] },
  ...over,
});

const answer = async (method: string, path: string, params: Params = {}): Promise<any> => {
  if (down) throw new core.FlorinError('validation', 'Stripe is having trouble.');
  calls.push({ method, path, params });
  if (path === '/v1/prices') return { data: [{ id: 'price_pro', lookup_key: 'ducat_pro_monthly' }, { id: 'price_verified', lookup_key: 'ducat_verified_monthly' }] };
  if (path === '/v1/billing_portal/configurations') return { data: [{ id: 'bpc_other' }, { id: 'bpc_ducat', metadata: { ducat_setup: '1' } }] };
  if (path === '/v1/customers') return { id: `cus_${++customers}` };
  if (path === '/v1/subscriptions') return { data: subscriptions };
  if (path === '/v1/checkout/sessions') return method === 'GET' ? { data: openSessions } : { url: 'https://checkout.stripe.test/pay' };
  if (path === '/v1/billing_portal/sessions') return { url: 'https://billing.stripe.test/portal' };
  return {};
};
const stripe: StripeApi = {
  get: (path, query) => answer('GET', path, query),
  post: (path, params) => answer('POST', path, params),
  del: (path) => answer('DELETE', path),
};
const called = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);

let db: core.Db;
let server: Server;
let base: string;
let n = 0;

async function call(method: string, path: string, cookie?: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}

async function newOwner() {
  const res = await call('POST', '/api/auth/signup', undefined, { email: `pay${++n}@example.test`, name: 'Payer', password: 'correct-horse-battery', companyName: `Pays ${n}` });
  const companyId = res.json.companies[0].id as string;
  const ctx = core.systemCtx(db, companyId);
  const owner: core.Ctx = { ...ctx, actor: { kind: 'user', label: 'Payer', channel: 'web' } };
  return { cookie: res.headers.get('set-cookie')!.split(';')[0]!, companyId, c: `/api/c/${companyId}`, ctx, owner };
}
/** Connect a bank, by default one with a login of its own. */
async function connect(o: { c: string; cookie: string }, token = `login-${++n}`): Promise<string> {
  const res = await call('POST', `${o.c}/connections`, o.cookie, { provider: 'mercury', credentials: { token } });
  expect(res.status).toBe(201);
  return res.json.connectionId;
}
const plan = async (o: { c: string; cookie: string }) => (await call('GET', `${o.c}/company`, o.cookie)).json;

const bank: core.Provider = {
  id: 'mercury',
  connect: async (credentials: Record<string, string>) => ({ displayName: 'Mercury', externalId: credentials.token }),
  sync: async () => ({ accounts: [], transactions: [], cursor: 'x' }),
} as unknown as core.Provider;

/** The customer Stripe knows this company by, made the way a first checkout makes it. */
async function checkedOut(o: Awaited<ReturnType<typeof newOwner>>, p: 'pro' | 'verified' = 'pro') {
  expect((await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: p })).status).toBe(200);
  return (await core.stripeCustomer(db, o.companyId))!;
}
async function hook(customer: string, secret = 'whsec_test') {
  const body = JSON.stringify({ id: 'evt_1', type: 'customer.subscription.updated', data: { object: { customer } } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return call('POST', '/webhooks/billing', undefined, body, { 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${v1}` });
}

beforeAll(async () => {
  db = await core.connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await core.migrate(db);
  core.registerProvider(core.demoProvider);
  core.registerProvider(bank);
  core.enforcePlans(true);
  const billing = createBilling({ db, stripe, webhookSecret: 'whsec_test', webUrl: 'http://web.test' });
  const deps: Deps = {
    db,
    billing,
    webUrl: 'http://web.test',
    apiUrl: 'http://api.test',
    production: false,
    authAttemptsPerMinute: 10_000,
    authPerDay: { signups: 10_000, logins: 10_000 },
    model: null,
    ask: null,
    serverModelKey: true,
    messaging: { configured: false, lineNumber: null, assign: async () => null },
  };
  server = createApp(deps, { root: [billing.webhooks] }).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  core.enforcePlans(false);
  server?.close();
  await db?.close();
});
beforeEach(() => {
  calls.length = 0;
  subscriptions = [];
  openSessions = [];
  down = false;
});

describe('the free plan', () => {
  it('is where a company starts: three live connections, and no AI on Ducat’s account', async () => {
    const o = await newOwner();
    const company = await plan(o);
    expect(company.plan).toEqual({ plan: 'free', enforced: true, graceUntil: null, connectionLimit: 3, pastDue: false, periodEnd: null, cancels: false, hasBilling: false });
    expect(company.features.banks).toBe(true);
    expect((await call('GET', `${o.c}/company/model`, o.cookie)).json.serverHasKey).toBe(false);

    // a file and the sample data are no live connection
    await core.createConnection(o.owner, { provider: 'demo' });
    const first = await connect(o);
    await connect(o);
    expect((await plan(o)).features.banks).toBe(true);
    await connect(o);
    expect((await plan(o)).features.banks).toBe(false);
    const refused = await call('POST', `${o.c}/connections`, o.cookie, { provider: 'mercury', credentials: { token: 'x' } });
    expect(refused.status).toBe(402);
    expect(refused.json.error).toMatchObject({ code: 'payment_required', message: expect.stringMatching(/includes 3 connections/) });
    expect((await call('POST', `${o.c}/plaid/link-token`, o.cookie, {})).status).toBe(402);
    expect((await call('POST', `${o.c}/plaid/hosted-link`, o.cookie, { redirectUri: 'ducat://back' })).status).toBe(402);

    // disconnecting one makes room
    await core.disconnect(o.owner, first);
    expect((await plan(o)).features.banks).toBe(true);
    await connect(o);
    expect((await plan(o)).features.banks).toBe(false);
  });

  it('lets a broken login be connected again at the limit, in its old place', async () => {
    const o = await newOwner();
    const ids = [await connect(o, 'login-a'), await connect(o, 'login-b'), await connect(o, 'login-c')];
    await db.query(`update connections set status = 'error' where id = $1`, [ids[0]]);
    const again = await connect(o, 'login-a');
    expect((await core.listConnections(o.ctx)).map((c) => c.id)).toEqual([again, ids[1], ids[2]]);
    await db.query(`update connections set status = 'error' where id = $1`, [again]);
    // a broken one is no way to a fourth
    expect((await call('POST', `${o.c}/connections`, o.cookie, { provider: 'mercury', credentials: { token: 'login-d' } })).status).toBe(402);
    expect((await core.listConnections(o.ctx))).toHaveLength(3);
  });

  it('keeps the first three syncing after Pro, and pauses the rest until there is room', async () => {
    const o = await newOwner();
    const pays = (p: core.Plan) => core.applySubscription(db, o.companyId, { plan: p, status: null, periodEnd: null, cancels: false });
    await pays('pro');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await connect(o));
    const syncing = async () => {
      const due = new Set((await core.connectionsToSync(db)).map((c) => c.id));
      return ids.map((id) => due.has(id));
    };
    const paused = async () => Object.fromEntries((await core.listConnections(o.ctx)).map((c) => [c.id, c.paused]));
    expect(await syncing()).toEqual([true, true, true, true, true]);

    await pays('free');
    expect(await syncing()).toEqual([true, true, true, false, false]);
    expect(await paused()).toEqual({ [ids[0]!]: false, [ids[1]!]: false, [ids[2]!]: false, [ids[3]!]: true, [ids[4]!]: true });
    await core.syncConnection(o.ctx, ids[0]!);
    await expect(core.syncConnection(o.ctx, ids[3]!)).rejects.toThrow(/paused/);
    expect(await core.connectionCovered(db, ids[4]!)).toBe(false);

    await core.disconnect(o.owner, ids[1]!);
    expect(await syncing()).toEqual([true, false, true, true, false]);
    await pays('pro');
    expect(await syncing()).toEqual([true, false, true, true, true]);
  });

  it('still takes a CSV', async () => {
    const o = await newOwner();
    const res = await call('POST', `${o.c}/import/csv`, o.cookie, { accountName: 'Checking', csv: 'Date,Description,Amount\n2026-11-02,Coffee,-4.50\n' });
    expect(res.status).toBe(201);
  });

  it('runs AI on the company’s own key and never on Ducat’s, voice notes included', async () => {
    const o = await newOwner();
    const asked: string[] = [];
    const network = (async (_url: unknown, init: RequestInit) => {
      asked.push(new Headers(init.headers as Record<string, string>).get('authorization') ?? '');
      return new Response(JSON.stringify({ text: 'hello' }), { status: 200 });
    }) as unknown as typeof fetch;
    const models = createModels(db, { key: 'server-key', model: DEFAULT_MODEL, webUrl: 'http://web.test' });
    const media = mediaReader(models, 'server-key', network);

    expect(await models.resolve(db, o.companyId)).toBeNull();
    await expect(models.ask(o.ctx, 'How is cash?')).rejects.toThrow(/plan that includes AI/);
    await expect(media.transcribe(o.ctx, Buffer.from('x'), 'm4a')).rejects.toThrow(/Voice notes need/);
    expect(asked).toEqual([]);

    const { owner } = o;
    await core.setModelSettings(owner, { provider: 'openrouter', key: 'sk-or-own' });
    expect((await models.resolve(db, o.companyId))!.own).toBe(true);
    await core.setModelSettings(owner, { key: null });

    await core.applySubscription(db, o.companyId, { plan: 'pro', status: 'active', periodEnd: null, cancels: false });
    expect((await models.resolve(db, o.companyId))!.own).toBe(false);
    await media.transcribe(o.ctx, Buffer.from('x'), 'm4a');
    expect(asked).toEqual(['Bearer server-key']);
  });
});

describe('the grace period', () => {
  it('gives companies that were here first 30 days of Pro, from the first start only', async () => {
    const before = await newOwner();
    await core.startEnforcingPlans(db);
    const after = await newOwner();
    const models = createModels(db, { key: 'server-key', model: DEFAULT_MODEL, webUrl: 'http://web.test' });

    const company = await plan(before);
    expect(company.plan.plan).toBe('free');
    expect(Date.parse(company.plan.graceUntil) - Date.now()).toBeGreaterThan(29.9 * 86_400_000);
    expect(company.features.banks).toBe(true);
    expect((await models.resolve(db, before.companyId))!.own).toBe(false);
    expect(company.plan.connectionLimit).toBeNull();
    for (let i = 0; i < 3; i++) await connect(before);
    const fourth = await connect(before);
    const due = async () => (await core.connectionsToSync(db)).some((c) => c.id === fourth);
    expect(await due()).toBe(true);

    expect((await plan(after)).plan.graceUntil).toBeNull();
    expect((await plan(after)).plan.connectionLimit).toBe(3);

    // 31 days on, and a restart in between does not begin it again
    await db.query(`update plan_enforcement set since = since - interval '31 days'`);
    await db.query(`update companies set created_at = created_at - interval '31 days' where id = $1`, [before.companyId]);
    await core.startEnforcingPlans(db);
    expect((await plan(before)).plan.graceUntil).toBeNull();
    expect((await plan(before)).features.banks).toBe(false);
    expect(await models.resolve(db, before.companyId)).toBeNull();
    expect(await due()).toBe(false);
  });
});

describe('paying', () => {
  it('sends an owner to checkout, with room for a code and no card asked for when nothing is owed', async () => {
    const o = await newOwner();
    openSessions = [{ id: 'cs_old' }];
    const res = await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: 'verified' });
    expect(res.json).toEqual({ url: 'https://checkout.stripe.test/pay' });
    expect(called('POST', '/v1/checkout/sessions')[0]!.params).toMatchObject({
      mode: 'subscription',
      line_items: [{ price: 'price_verified', quantity: 1 }],
      allow_promotion_codes: true,
      payment_method_collection: 'if_required',
    });
    // an older checkout can no longer be paid as well
    expect(called('POST', '/v1/checkout/sessions/cs_old/expire')).toHaveLength(1);
    // going to checkout buys nothing by itself
    expect((await plan(o)).plan).toMatchObject({ plan: 'free', hasBilling: true });
    expect((await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: 'free' })).status).toBe(400);
  });

  it('opens what the plan includes when Stripe says it is paid, and stops it when it ends', async () => {
    const o = await newOwner();
    const customer = await checkedOut(o);
    subscriptions = [subscription('pro')];
    const back = await call('POST', `${o.c}/billing/refresh`, o.cookie);
    expect(back.json.plan).toMatchObject({ plan: 'pro', periodEnd: new Date(1_900_000_000_000).toISOString() });
    expect(back.json.features.banks).toBe(true);
    expect((await call('GET', `${o.c}/company/model`, o.cookie)).json.serverHasKey).toBe(true);

    for (let i = 0; i < 3; i++) await connect(o);
    const fourth = await connect(o);
    const due = async () => (await core.connectionsToSync(db)).some((c) => c.id === fourth);
    expect(await due()).toBe(true);

    // the card failing is not the end: Stripe tries again
    subscriptions = [subscription('pro', { status: 'past_due' })];
    expect((await hook(customer)).status).toBe(200);
    expect((await plan(o)).plan).toMatchObject({ plan: 'pro', pastDue: true });

    subscriptions = [subscription('pro', { status: 'canceled' })];
    expect((await hook(customer)).status).toBe(200);
    expect((await plan(o)).plan).toMatchObject({ plan: 'free', periodEnd: null, hasBilling: true });
    expect(await due()).toBe(false);
    await expect(core.syncConnection(o.ctx, fourth)).rejects.toThrow(/paused/);
    // it is still there, not broken
    expect(await core.listConnections(o.ctx)).toContainEqual(expect.objectContaining({ id: fourth, status: 'active', paused: true }));
  });

  it('changes a plan on the subscription there is, never with a second one', async () => {
    const o = await newOwner();
    await checkedOut(o);
    subscriptions = [subscription('pro')];
    calls.length = 0;
    const res = await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: 'verified' });
    expect(res.json.url).toBe('https://billing.stripe.test/portal');
    expect(called('POST', '/v1/checkout/sessions')).toEqual([]);
    expect(called('POST', '/v1/billing_portal/sessions')[0]!.params).toMatchObject({
      configuration: 'bpc_ducat',
      flow_data: { subscription_update_confirm: { subscription: 'sub_pro', items: [{ id: 'si_pro', price: 'price_verified', quantity: 1 }] } },
    });
    expect((await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: 'pro' })).status).toBe(409);
  });

  it('goes straight to cancelling when asked, and to the overview once the plan is cancelled', async () => {
    const o = await newOwner();
    await checkedOut(o);
    subscriptions = [subscription('pro')];
    const sent = async (data: object) => {
      calls.length = 0;
      expect((await call('POST', `${o.c}/billing/portal`, o.cookie, data)).status).toBe(200);
      return called('POST', '/v1/billing_portal/sessions')[0]!.params as Record<string, unknown>;
    };
    expect(await sent({ cancel: true })).toMatchObject({ flow_data: { type: 'subscription_cancel', subscription_cancel: { subscription: 'sub_pro' } } });
    expect(await sent({})).not.toHaveProperty('flow_data');
    subscriptions = [{ ...subscription('pro'), cancel_at_period_end: true }];
    expect(await sent({ cancel: true })).not.toHaveProperty('flow_data');
  });

  it('ignores subscriptions to anything else the Stripe account sells', async () => {
    const o = await newOwner();
    await checkedOut(o);
    subscriptions = [{ ...subscription('pro'), items: { data: [{ id: 'si_x', price: { id: 'price_x', metadata: {} } }] } }];
    expect((await call('POST', `${o.c}/billing/refresh`, o.cookie)).json.plan.plan).toBe('free');
  });

  it('is for owners', async () => {
    const o = await newOwner();
    await db.query(`update memberships set role = 'accountant' where company_id = $1`, [o.companyId]);
    expect((await call('POST', `${o.c}/billing/checkout`, o.cookie, { plan: 'pro' })).status).toBe(403);
    expect((await call('POST', `${o.c}/billing/portal`, o.cookie)).status).toBe(403);
  });

  it('believes only webhooks signed by Stripe, and asks for one again when it could not be applied', async () => {
    const o = await newOwner();
    const customer = await checkedOut(o);
    subscriptions = [subscription('pro')];
    expect((await hook(customer, 'whsec_wrong')).status).toBe(400);
    expect((await plan(o)).plan.plan).toBe('free');
    down = true;
    expect((await hook(customer)).status).toBeGreaterThanOrEqual(400);
    down = false;
    expect((await hook(customer)).status).toBe(200);
    expect((await plan(o)).plan.plan).toBe('pro');
    expect((await hook('cus_someone_else')).status).toBe(200);
  });

  it('ends the subscription before an account is deleted, and keeps the account if it cannot', async () => {
    const o = await newOwner();
    await checkedOut(o);
    subscriptions = [subscription('pro')];
    down = true;
    expect((await call('DELETE', '/api/account', o.cookie, { confirm: 'delete' })).status).toBe(400);
    down = false;
    expect((await plan(o)).name).toMatch(/Pays/);
    expect((await call('DELETE', '/api/account', o.cookie, { confirm: 'delete' })).status).toBe(204);
    expect(called('DELETE', '/v1/subscriptions/sub_pro')).toHaveLength(1);
  });
});

it('writes nested parameters the way Stripe reads them', () => {
  expect(formOf({ a: { b: 1 }, c: [{ d: true }, 'x'], e: undefined })).toEqual({ 'a[b]': '1', 'c[0][d]': 'true', 'c[1]': 'x' });
});
