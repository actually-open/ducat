import type { AddressInfo } from 'node:net';
import * as core from '@florin/core';
import { InngestTestEngine } from '@inngest/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { DAILY_DAYS, inlineJobs, inngestJobs, nextDailyRun, SYNC_EVERY_MS, type Replier, type ReplyRequest } from '../src/jobs';

let db: core.Db;
let companyId: string;

beforeAll(async () => {
  db = await core.connect({});
  await core.migrate(db);
  const user = await core.signUp(db, { email: 'jobs@example.test', name: 'Jo', password: 'correct-horse-battery' });
  companyId = (await core.createCompany(db, user.id, { name: 'Jobs Co', postingPolicy: 'review_all' })).id;
});

afterAll(async () => {
  await db.close();
});

describe('background jobs', () => {
  it('runs the daily pass at the next 07:00 UTC', () => {
    expect(nextDailyRun(new Date('2026-12-10T06:59:00Z')).toISOString()).toBe('2026-12-10T07:00:00.000Z');
    expect(nextDailyRun(new Date('2026-12-10T07:00:00Z')).toISOString()).toBe('2026-12-11T07:00:00.000Z');
    expect(DAILY_DAYS).toBe(30);
  });

  it('reads a wallet once a day, and leaves one that fails alone for hours, while banks go on every few minutes', async () => {
    let calls = 0;
    let fails = false;
    core.registerProvider({
      id: 'wallet',
      connect: async () => ({ displayName: 'Solana wallet' }),
      sync: async () => {
        calls++;
        if (fails) throw Object.assign(new Error('Solscan is limiting how often we can ask.'), { retryable: true });
        return { accounts: [], transactions: [], cursor: 'c' };
      },
    });
    const ctx = core.systemCtx(db, companyId, 'Test');
    const { id } = await core.createConnection({ ...ctx, actor: { kind: 'user', id: 'u', label: 'Owner', channel: 'web' } } as core.Ctx, { provider: 'wallet', credentials: {} });
    const has = async (opts: { syncedBefore?: Date }) => (await core.connectionsToSync(db, opts)).some((c) => c.id === id);
    const due = () => has({ syncedBefore: new Date(Date.now() - 5 * 60_000) });
    const later = (hours: number) =>
      db.query(
        `update connections set last_synced_at = last_synced_at - make_interval(hours => $2), last_attempted_at = last_attempted_at - make_interval(hours => $2) where id = $1`,
        [id, hours],
      );

    expect(await due()).toBe(true);
    await core.syncConnection(ctx, id);
    await later(23);
    expect(await due()).toBe(false);
    // the daily pass takes every connection
    expect(await has({})).toBe(true);
    await later(3);
    expect(await due()).toBe(true);

    // it is a day since it last worked, but it was asked for just now
    fails = true;
    await expect(core.syncConnection(ctx, id)).rejects.toThrow(/limiting/);
    expect(await due()).toBe(false);
    await later(7);
    expect(await due()).toBe(true);
    expect(calls).toBe(2);

    // a bank synced as long ago as the wallet was is due
    await db.query(`update connections set provider = 'meow', last_error = null, last_synced_at = now() - interval '10 minutes', last_attempted_at = now() where id = $1`, [id]);
    await db.query(`update connections set last_attempted_at = last_synced_at where id = $1`, [id]);
    expect(await due()).toBe(true);
    await db.query(`delete from connections where id = $1`, [id]);
  });

  it('reads what a wallet holds every hour, without touching its history or calling it broken', async () => {
    let worth = 100;
    let fails = false;
    core.registerProvider({
      id: 'wallet',
      connect: async () => ({ displayName: 'Base wallet' }),
      sync: async () => ({ accounts: [{ externalId: 'base:0x1', name: 'Base wallet', kind: 'wallet', balance: 100, holdings: [] }], transactions: [], cursor: 'c' }),
      balances: async (_credentials, cursor) => {
        expect(cursor).toBe('c');
        if (fails) throw new Error('DeBank did not answer in time.');
        return [
          { externalId: 'base:0x1', balance: worth, holdings: [{ token: 'native', symbol: 'ETH', amount: 0.5, value: worth }] },
          // never synced: not an account here
          { externalId: 'base:0x2', balance: 5, holdings: null },
        ];
      },
    });
    const ctx = core.systemCtx(db, companyId, 'Test');
    const { id } = await core.createConnection({ ...ctx, actor: { kind: 'user', id: 'u', label: 'Owner', channel: 'web' } } as core.Ctx, { provider: 'wallet', credentials: {} });
    const due = async () => (await core.walletsToRefresh(db)).some((w) => w.id === id);
    const read = async () => (await db.query<Record<string, any>>(`select * from source_accounts where connection_id = $1`, [id]))[0]!;
    const told = async () => (await core.listEvents(db, companyId, 0, 10_000)).filter((e) => e.type === 'connection.balances' && e.payload.connectionId === id).length;
    const later = () => db.query(`update source_accounts set reported_balance_at = now() - interval '1 hour' where connection_id = $1`, [id]);

    // the first sync reads the balance itself
    expect(await due()).toBe(false);
    await core.syncConnection(ctx, id);
    expect(await due()).toBe(false);
    await later();
    expect(await due()).toBe(true);
    const [before] = await db.query<Record<string, any>>(`select * from connections where id = $1`, [id]);

    worth = 250;
    const jobs = inngestJobs({ db, model: null }, { dev: '1' });
    const hourly = new InngestTestEngine({ function: jobs.functions!['wallet-balances']!, steps: [{ id: 'refresh each', handler: () => ({ ids: [] }) }] });
    const pass = await hourly.execute({ events: [{ name: 'inngest/scheduled.timer', data: { cron: '30 * * * *' } }] as never });
    expect(pass.result).toEqual({ wallets: 1 });
    const one = () =>
      new InngestTestEngine({ function: jobs.functions!['wallet-balance']! }).execute({ events: [{ name: 'ducat/wallet.balances', data: { companyId, connectionId: id } }] as never });
    expect((await one()).result).toEqual({ read: 2, changed: 1 });
    expect(Number((await read()).reported_balance)).toBe(250);
    expect((await read()).holdings).toEqual([{ token: 'native', symbol: 'ETH', amount: 0.5, value: 250 }]);
    expect(await due()).toBe(false);
    expect(await told()).toBe(1);

    // the same again is not news, though it was read
    await later();
    expect((await one()).result).toEqual({ read: 2, changed: 0 });
    expect(await told()).toBe(1);
    expect(await due()).toBe(false);

    // a failure leaves the balance and the connection as they were
    await later();
    fails = true;
    expect((await one()).error).toBeTruthy();
    expect(Number((await read()).reported_balance)).toBe(250);
    const [after] = await db.query<Record<string, any>>(`select * from connections where id = $1`, [id]);
    expect(after).toEqual(before);

    await db.query(`update connections set status = 'disconnected', credentials = null where id = $1`, [id]);
    expect(await due()).toBe(false);
    expect(await core.refreshBalances(ctx, id)).toEqual({ read: 0, changed: 0 });
  });

  it('reads a bank every few hours, but a new one every few minutes until its history is in', async () => {
    const [row] = await db.query<{ id: string }>(
      `insert into connections (company_id, provider, display_name, sync_cursor, last_synced_at, last_attempted_at, history_synced_at)
       values ($1, 'brex', 'Brex', 'c', now() - interval '1 hour', now() - interval '1 hour', now()) returning id`, [companyId]);
    const due = async () => (await core.connectionsToSync(db, { syncedBefore: new Date(Date.now() - SYNC_EVERY_MS) })).some((c) => c.id === row!.id);
    const set = (sql: string) => db.query(`update connections set ${sql} where id = $1`, [row!.id]);
    expect(await due()).toBe(false);
    // its older years are still to be read
    await set(`history_synced_at = null`);
    expect(await due()).toBe(true);
    await set(`last_attempted_at = now()`);
    expect(await due()).toBe(false);
    // one that keeps failing is not asked again every few minutes
    await set(`last_error = 'Sign in again.', last_attempted_at = now() - interval '1 hour'`);
    expect(await due()).toBe(false);
    await set(`last_attempted_at = now() - interval '7 hours', last_synced_at = now() - interval '7 hours'`);
    expect(await due()).toBe(true);
    await db.query(`delete from connections where id = $1`, [row!.id]);
  });

  it('syncs a connection one at a time in this process, folding a burst into one more sync', async () => {
    const calls: { from?: string }[] = [];
    let release: () => void = () => undefined;
    let hold = false;
    core.registerProvider({
      id: 'meow',
      history: true,
      connect: async () => ({ displayName: 'Slow Bank' }),
      sync: async (_credentials, _cursor, opts) => {
        calls.push({ from: opts?.from });
        if (hold) {
          hold = false;
          await new Promise<void>((r) => (release = r));
        }
        return {
          accounts: [{ externalId: 'slow-chk', name: 'Checking', kind: 'checking', balance: 0 }],
          transactions: [{ accountExternalId: 'slow-chk', transaction: { externalId: 's1', postedDate: '2026-04-01', amount: -500, description: 'COFFEE' } }],
          cursor: 'c',
        };
      },
    });
    const owner = core.systemCtx(db, companyId, 'Test');
    const { id } = await core.createConnection({ ...owner, actor: { kind: 'user', id: 'u', label: 'Owner', channel: 'web' } } as core.Ctx, {
      provider: 'meow',
      credentials: { token: 'x' },
    });
    // the first sync has run once already, so a later `from` reaches the provider rather than the one-time history read
    await core.syncConnection(owner, id);
    await db.query(`update connections set history_synced_at = now() where id = $1`, [id]);
    calls.length = 0;
    hold = true;

    const jobs = inlineJobs({ db, model: null, log: () => undefined });
    await jobs.sync({ companyId, connectionId: id, reason: 'Webhook' });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // while it runs: three more requests, one asking to look back 30 days
    await jobs.sync({ companyId, connectionId: id, reason: 'Webhook' });
    await jobs.sync({ companyId, connectionId: id, reason: 'Daily sync', from: '2026-11-10' });
    await jobs.sync({ companyId, connectionId: id, reason: 'Webhook' });
    release();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([{ from: undefined }, { from: '2026-11-10' }]);
    const [row] = await db.query<{ n: string }>(`select count(*) as n from source_transactions where company_id = $1`, [companyId]);
    expect(Number(row!.n)).toBe(1);
  });

  it('serves its functions to Inngest at /api/inngest', async () => {
    const jobs = inngestJobs({ db, model: null }, { dev: '1' });
    expect(jobs.kind).toBe('inngest');
    const app = createApp({
      db,
      webUrl: 'http://web.test',
      apiUrl: 'http://api.test',
      production: false,
      model: null,
      ask: null,
      jobs,
      messaging: { configured: false, lineNumber: null, assign: async () => null },
    });
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/inngest`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { function_count?: number };
      // the failure handler for answering texts is a function of its own; scheduled-prompts + run-schedule add two
      expect(body.function_count).toBe(15);
    } finally {
      server.close();
    }
  });

  it('runs a sync on Inngest as checkpointed steps: fetch, categorize in batches, finish', async () => {
    let fail: Error | null = null;
    core.registerProvider({
      id: 'mercury',
      history: true,
      connect: async () => ({ displayName: 'Step Bank' }),
      sync: async () => {
        if (fail) throw fail;
        return {
          accounts: [{ externalId: 'step-chk', name: 'Checking', kind: 'checking', balance: 0 }],
          transactions: Array.from({ length: 45 }, (_, i) => ({
            accountExternalId: 'step-chk',
            transaction: { externalId: `step-${i}`, postedDate: '2026-05-01', amount: -(100 + i), description: `VENDOR ${i}` },
          })),
          cursor: 'c',
        };
      },
    });
    const owner = { ...core.systemCtx(db, companyId, 'Test'), actor: { kind: 'user', id: 'u', label: 'Owner', channel: 'web' } } as core.Ctx;
    const { id } = await core.createConnection(owner, { provider: 'mercury', credentials: { token: 'x' } });
    const jobs = inngestJobs({ db, model: null }, { dev: '1' });
    // a fresh engine per run: one keeps the step results of its last run
    const engine = () =>
      new InngestTestEngine({ function: jobs.functions!['sync-connection']!, steps: [{ id: 'find vendor websites', handler: () => ({ ids: [] }) }] });
    const event = { name: 'ducat/connection.sync', data: { companyId, connectionId: id, reason: 'Webhook', from: '' } };

    const first = await engine().execute({ events: [event] as never });
    expect(first.result).toEqual({ newTransactions: 45, posted: 0 });
    const steps = (first.ctx as unknown as { step: { run: { mock: { calls: unknown[][] } } } }).step.run.mock.calls.map((c) => c[0]);
    expect(steps).toEqual(['fetch from the bank', 'categorize 1-40', 'categorize 41-45', 'finish']);
    // new transactions may bring vendors never seen: their websites are looked for next
    const sentEvents = (first.ctx as unknown as { step: { sendEvent: { mock: { calls: unknown[][] } } } }).step.sendEvent.mock.calls;
    expect(sentEvents.map((c) => c[1])).toEqual([{ name: 'ducat/vendor-sites.find', data: { companyId } }]);

    // run again: the bank's ids match what is stored, so nothing new
    const again = await engine().execute({ events: [event] as never });
    expect(again.result).toEqual({ newTransactions: 0, posted: 0 });
    const [row] = await db.query<{ n: string }>(
      `select count(*) as n from source_transactions t join source_accounts a on a.id = t.source_account_id where a.connection_id = $1`,
      [id],
    );
    expect(Number(row!.n)).toBe(45);

    // refused credentials are not tried again; a bank that was down is
    fail = new Error('Mercury refused the token.');
    expect((await engine().execute({ events: [event] as never })).error).toMatchObject({ name: 'NonRetriableError' });
    fail = Object.assign(new Error('Mercury did not answer in time.'), { retryable: true });
    expect((await engine().execute({ events: [event] as never })).error).toMatchObject({ message: 'Mercury did not answer in time.' });
    expect((await engine().execute({ events: [event] as never })).error).not.toMatchObject({ name: 'NonRetriableError' });
  });

  it('sends one sync a day per connection, keyed so a repeated cron does not sync twice', async () => {
    const jobs = inngestJobs({ db, model: null }, { dev: '1' });
    let sent: { id?: string; data: { from: string; connectionId: string } }[] = [];
    const t = new InngestTestEngine({
      function: jobs.functions!['daily-sync']!,
      steps: [{ id: 'sync each', handler: () => ({ ids: [] }) }],
    });
    const run = await t.execute({ events: [{ name: 'inngest/scheduled.timer', data: { cron: '0 7 * * *' } }] as never });
    const result = run.result as { connections: number; from: string };
    expect(result.connections).toBeGreaterThanOrEqual(2);
    sent = (run.ctx as unknown as { step: { sendEvent: { mock: { calls: unknown[][] } } } }).step.sendEvent.mock.calls[0]![1] as typeof sent;
    expect(sent).toHaveLength(result.connections);
    expect(sent[0]!.data.from).toBe(result.from);
    expect(sent[0]!.id).toBe(`daily-${sent[0]!.data.connectionId}-${result.from}`);
  });

  it('answers texts from one phone one after another, and says so when an answer fails', async () => {
    const order: string[] = [];
    const told: string[] = [];
    let release: () => void = () => undefined;
    const replier: Replier = {
      answer: async (request) => {
        order.push(`start ${request.messageId}`);
        if (request.messageId === 'first') await new Promise<void>((r) => (release = r));
        if (request.messageId === 'broken') throw new Error('model down');
        order.push(`end ${request.messageId}`);
      },
      failed: async (request) => void told.push(request.messageId),
    };
    const jobs = inlineJobs({ db, model: null, replier, log: () => undefined });
    const ask = (messageId: string, linkId = 'link-a'): ReplyRequest => ({ linkId, messageId });
    const first = jobs.reply(ask('first'));
    const second = jobs.reply(ask('second'));
    const other = jobs.reply(ask('other phone', 'link-b'));
    await other;
    expect(order).toEqual(['start first', 'start other phone', 'end other phone']);
    release();
    await Promise.all([first, second]);
    expect(order.slice(3)).toEqual(['end first', 'start second', 'end second']);

    await jobs.reply(ask('broken'));
    expect(told).toEqual(['broken']);
  });

  it('answers a text on Inngest with every piece checkpointed, one text at a time per phone', async () => {
    const seen: { request: ReplyRequest; result: unknown }[] = [];
    const replier: Replier = {
      answer: async (request, step) => {
        const thought = await step('think 1', async () => ({ text: 'Cash is fine.' }));
        await step('send the reply', async () => void seen.push({ request, result: thought }));
      },
      failed: async () => undefined,
    };
    const jobs = inngestJobs({ db, model: null, replier, log: () => undefined }, { dev: '1' });
    const fn = jobs.functions!['imessage-reply']!;
    const opts = (fn as unknown as { opts: Record<string, any> }).opts;
    expect(opts.concurrency).toEqual({ key: 'event.data.linkId', limit: 1 });
    expect(opts.idempotency).toBe('event.data.messageId');
    expect(opts.retries).toBeGreaterThan(0);

    const request = { linkId: 'link-a', messageId: 'spc-1' };
    const run = await new InngestTestEngine({ function: fn }).execute({ events: [{ name: 'ducat/imessage.reply', data: request }] as never });
    const steps = (run.ctx as unknown as { step: { run: { mock: { calls: unknown[][] } } } }).step.run.mock.calls.map((c) => c[0]);
    expect(steps).toEqual(['think 1', 'send the reply']);
    expect(seen).toEqual([{ request, result: { text: 'Cash is fine.' } }]);
  });

  it('texts the person when every try at an answer has failed', async () => {
    const told: ReplyRequest[] = [];
    const replier: Replier = { answer: async () => undefined, failed: async (request) => void told.push(request) };
    const jobs = inngestJobs({ db, model: null, replier, log: () => undefined }, { dev: '1' });
    const onFailure = (jobs.functions!['imessage-reply'] as unknown as { opts: { onFailure: (ctx: unknown) => Promise<void> } }).opts.onFailure;
    const request = { linkId: 'link-a', messageId: 'spc-2' };
    await onFailure({ event: { data: { event: { data: request } } }, error: new Error('model down') });
    expect(told).toEqual([request]);
  });
});
