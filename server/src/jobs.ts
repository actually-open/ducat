import * as core from '@florin/core';
import type { RequestHandler } from 'express';
import { Inngest, type InngestFunction, NonRetriableError } from 'inngest';
import { serve } from 'inngest/express';
import { describeError, runNow, type Step, worthRetrying } from './model';
import type { Researcher } from './research';

/**
 * Work that happens after a request has been answered: bank syncs, and reading a company's website.
 *
 * Two ways to run it, the same to callers. With Inngest configured, each job is an event: Inngest calls back
 * into this server at /api/inngest to run it, step by step, so a deploy or crash part-way resumes from the last
 * finished step, a failure is retried, and a bank connection never syncs twice at once however many webhooks
 * arrive. Without Inngest (tests, a laptop, a self-hosted copy) the same work runs inside this process, which
 * is what Ducat did before: nothing survives a restart, and one process is assumed.
 *
 * Answering a text is a job too. Under Inngest every model call and tool call is its own step, so a deploy in
 * the middle of an answer picks up where it was, a model that is down or slow is asked again, and an answer
 * that fails every try still sends the person a text saying so rather than nothing.
 */

/** A text to answer: the phone it came from and Photon's id for it. What it says is read from the messages kept. */
export interface ReplyRequest {
  linkId: string;
  messageId: string;
}

/** What answers texts; Photon, wired in after both are made. */
export interface Replier {
  /** Answer one text, checkpointing each piece with `step`. Throws when it is worth trying again. */
  answer(request: ReplyRequest, step: Step): Promise<void>;
  /** Every try failed: tell the person. */
  failed(request: ReplyRequest): Promise<void>;
}
export interface Jobs {
  readonly kind: 'inline' | 'inngest';
  /**
   * Sync one connection soon. `reason` names who asked, for the audit log. `from` (YYYY-MM-DD) re-reads from that
   * day on providers that can, to pick up anything a webhook or the cursor missed; storing is idempotent.
   */
  sync(input: { companyId: string; connectionId: string; reason: string; from?: string }): Promise<void>;
  /** Read a company's website and keep what it says the business does. */
  research(input: { companyId: string; name: string; website: string }): Promise<void>;
  /** Answer a text: one at a time for each phone, in the order they arrive. */
  reply(request: ReplyRequest): Promise<void>;
  /** Start any schedules this process runs itself; returns a stop. */
  start(): () => void;
  /** Mounted at /api/inngest when Inngest runs the jobs. */
  handler?: RequestHandler;
  /** The Inngest functions, by id, for tests that run one. */
  functions?: Record<string, InngestFunction.Any>;
}

export interface JobDeps {
  db: core.Db;
  model: core.ModelSuggester | null;
  research?: Researcher;
  /** Scheduled syncs: a connection synced less than this long ago is left alone. Default five minutes. */
  syncEveryMs?: number;
  /** Set once Photon exists. */
  replier?: Replier;
  log?: (message: string) => void;
}

/** How many times an answer is tried before the person is told it failed. */
export const REPLY_RETRIES = 3;

/** How many days a daily pass reads again. */
export const DAILY_DAYS = 30;
/** Transactions categorized per step: one model call's worth. */
const BATCH = 40;

const daysAgo = (days: number, now = new Date()): string => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

/** The next 07:00 UTC after `now`: the daily pass runs then, before the US working day. */
export function nextDailyRun(now = new Date()): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 7));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

async function saveResearch(deps: JobDeps, input: { companyId: string; name: string; website: string }): Promise<void> {
  const about = await deps.research?.({ companyId: input.companyId, name: input.name, website: input.website });
  if (about) await core.setCompanyAboutFromWebsite(deps.db, input.companyId, input.website, about);
}

/** Jobs in this process: each connection syncs one at a time, and a request for one already syncing runs once after it. */
export function inlineJobs(deps: JobDeps): Jobs {
  const log = deps.log ?? ((m: string) => console.log(`[jobs] ${m}`));
  const running = new Map<string, { again: { reason: string; from?: string } | null }>();

  const runSync = async (companyId: string, connectionId: string, reason: string, from?: string): Promise<void> => {
    try {
      const outcome = await core.syncConnection(core.systemCtx(deps.db, companyId, reason), connectionId, { model: deps.model, from });
      if (outcome.newTransactions > 0) log(`${reason}: ${outcome.newTransactions} new for connection ${connectionId}`);
    } catch (err) {
      // syncConnection has already recorded the error on the connection
      log(`${reason}: connection ${connectionId} failed: ${(err as Error).message}`);
    }
  };

  const sync: Jobs['sync'] = async ({ companyId, connectionId, reason, from }) => {
    const current = running.get(connectionId);
    if (current) {
      // the one waiting keeps the furthest look back asked for
      const earliest = [current.again?.from, from].filter(Boolean).sort()[0];
      current.again = { reason, from: earliest };
      return;
    }
    const state: { again: { reason: string; from?: string } | null } = { again: null };
    running.set(connectionId, state);
    void (async () => {
      try {
        let next: { reason: string; from?: string } | null = { reason, from };
        while (next) {
          state.again = null;
          await runSync(companyId, connectionId, next.reason, next.from);
          next = state.again;
        }
      } finally {
        running.delete(connectionId);
      }
    })();
  };

  const sweep = async (label: string, opts: { syncedBefore?: Date; from?: string }): Promise<void> => {
    try {
      for (const c of await core.connectionsToSync(deps.db, { syncedBefore: opts.syncedBefore })) {
        await sync({ companyId: c.company_id, connectionId: c.id, reason: label, from: opts.from });
      }
    } catch (err) {
      log(`${label} failed: ${(err as Error).message}`);
    }
  };

  const threads = new Map<string, Promise<void>>();
  const answer = async (request: ReplyRequest): Promise<void> => {
    const replier = deps.replier;
    if (!replier) return;
    try {
      await replier.answer(request, runNow);
    } catch (err) {
      log(`reply to ${request.messageId} failed: ${(err as Error).message}`);
      await replier.failed(request).catch((e) => log(`failure reply to ${request.messageId} failed: ${(e as Error).message}`));
    }
  };

  return {
    kind: 'inline',
    sync,
    research: async (input) => {
      void saveResearch(deps, input).catch(() => undefined);
    },
    reply: (request) => {
      // after the text before it from the same phone, so answers go out in order
      const next = (threads.get(request.linkId) ?? Promise.resolve()).then(() => answer(request));
      threads.set(request.linkId, next);
      void next.finally(() => {
        if (threads.get(request.linkId) === next) threads.delete(request.linkId);
      });
      return next;
    },
    start() {
      const everyMs = deps.syncEveryMs ?? 5 * 60_000;
      // the polling fallback: webhooks make most syncs immediate; this catches providers without them
      const poll = setInterval(() => void sweep('Scheduled sync', { syncedBefore: new Date(Date.now() - everyMs) }), Math.min(everyMs, 60_000));
      poll.unref?.();
      let daily: NodeJS.Timeout | undefined;
      const scheduleDaily = (): void => {
        daily = setTimeout(() => {
          void sweep('Daily sync', { from: daysAgo(DAILY_DAYS) });
          scheduleDaily();
        }, nextDailyRun().getTime() - Date.now());
        daily.unref?.();
      };
      scheduleDaily();
      return () => {
        clearInterval(poll);
        if (daily) clearTimeout(daily);
      };
    },
  };
}

/** Jobs run by Inngest. Its functions are served from this process at /api/inngest. */
export function inngestJobs(
  deps: JobDeps,
  config: { eventKey?: string; signingKey?: string; dev?: string },
): Jobs {
  const isDev = Boolean(config.dev);
  const log = deps.log ?? ((m: string) => console.log(`[jobs] ${m}`));
  const inngest = new Inngest({
    id: 'ducat',
    eventKey: config.eventKey,
    signingKey: config.signingKey,
    isDev,
    // INNGEST_DEV may be the dev server's address rather than 1
    ...(isDev && /^https?:\/\//.test(config.dev!) ? { baseUrl: config.dev } : {}),
  });

  const syncFn = inngest.createFunction(
    {
      id: 'sync-connection',
      name: 'Sync a bank connection',
      triggers: [{ event: 'ducat/connection.sync' }],
      // one sync per connection at a time; the rest wait their turn
      concurrency: { key: 'event.data.connectionId', limit: 1 },
      // a burst of webhooks for one connection becomes one sync, at most a minute late; a re-read is kept apart
      debounce: { key: 'event.data.connectionId + "-" + event.data.from', period: '5s', timeout: '1m' },
      retries: 4,
    },
    async ({ event, step }) => {
      const { companyId, connectionId, reason, from } = event.data as { companyId: string; connectionId: string; reason: string; from: string };
      const ctx = core.systemCtx(deps.db, companyId, reason);
      const fetched = await step.run('fetch from the bank', async () => {
        try {
          return await core.fetchConnection(ctx, connectionId, { from: from || undefined });
        } catch (err) {
          // a bank that was slow or down is worth asking again; refused credentials or a removed connection are not
          if ((err as { retryable?: unknown }).retryable === true) throw err;
          throw new NonRetriableError((err as Error).message, { cause: err });
        }
      });
      let posted = 0;
      // each batch is its own step: a deploy part-way through history picks up at the next batch
      for (let i = 0; i < fetched.fresh.length; i += BATCH) {
        const batch = fetched.fresh.slice(i, i + BATCH);
        const done = await step.run(`categorize ${i + 1}-${i + batch.length}`, async () => {
          const r = await core.categorizeTransactions(ctx, batch, { model: deps.model, quiet: fetched.quiet || undefined });
          return { posted: r.posted.length, queued: r.queued.length };
        });
        posted += done.posted;
      }
      await step.run('finish', () => core.finishSync(ctx, fetched, posted));
      return { newTransactions: fetched.fresh.length, posted };
    },
  );

  const scheduled = inngest.createFunction(
    { id: 'scheduled-sync', name: 'Sync connections due a sync', triggers: [{ cron: '*/5 * * * *' }] },
    async ({ step }) => {
      const due = await step.run('find connections due', () =>
        // a little under five minutes, so a connection synced by the last pass is due again on this one
        core.connectionsToSync(deps.db, { syncedBefore: new Date(Date.now() - (deps.syncEveryMs ?? 5 * 60_000) + 30_000) }),
      );
      if (due.length) {
        await step.sendEvent(
          'sync each',
          due.map((c) => ({ name: 'ducat/connection.sync', data: { companyId: c.company_id, connectionId: c.id, reason: 'Scheduled sync', from: '' } })),
        );
      }
      return { connections: due.length };
    },
  );

  const daily = inngest.createFunction(
    { id: 'daily-sync', name: `Read the last ${DAILY_DAYS} days of every connection again`, triggers: [{ cron: '0 7 * * *' }] },
    async ({ step }) => {
      // inside a step, so a run replayed after midnight still uses the day it started on
      const { all, from } = await step.run('find connections', async () => ({
        all: await core.connectionsToSync(deps.db),
        from: daysAgo(DAILY_DAYS),
      }));
      if (all.length) {
        await step.sendEvent(
          'sync each',
          all.map((c) => ({
            name: 'ducat/connection.sync',
            // the same connection and day sent twice is one event: a cron that fires twice does not sync twice
            id: `daily-${c.id}-${from}`,
            data: { companyId: c.company_id, connectionId: c.id, reason: 'Daily sync', from },
          })),
        );
      }
      return { connections: all.length, from };
    },
  );

  const research = inngest.createFunction(
    {
      id: 'research-company',
      name: "Read a company's website",
      triggers: [{ event: 'ducat/company.research' }],
      // a website changed twice in a minute is read once, at its latest
      debounce: { key: 'event.data.companyId', period: '30s' },
      retries: 2,
    },
    async ({ event, step }) => {
      const input = event.data as { companyId: string; name: string; website: string };
      await step.run('read and save', () => saveResearch(deps, input));
    },
  );

  const reply = inngest.createFunction(
    {
      id: 'imessage-reply',
      name: 'Answer a text',
      triggers: [{ event: 'ducat/imessage.reply' }],
      // one answer at a time per phone, so a second text waits for the first and sees its answer
      concurrency: { key: 'event.data.linkId', limit: 1 },
      idempotency: 'event.data.messageId',
      retries: REPLY_RETRIES,
      timeouts: { finish: '30m' },
      onFailure: async ({ event, error }) => {
        const request = event.data.event.data as ReplyRequest;
        log(`reply to ${request.messageId} failed for good: ${error.message}`);
        await deps.replier?.failed(request);
      },
    },
    async ({ event, step }) => {
      const replier = deps.replier;
      if (!replier) throw new NonRetriableError('Nothing here answers texts.');
      const request = event.data as ReplyRequest;
      await replier.answer(request, (id, run) =>
        step.run(id, async () => {
          try {
            return await run();
          } catch (err) {
            // a request the model refused goes the same way every time: no use trying it again
            if (!worthRetrying(err)) throw new NonRetriableError(describeError(err), { cause: err });
            throw err;
          }
        }) as Promise<Awaited<ReturnType<typeof run>>>,
      );
    },
  );

  const send = async (name: string, data: Record<string, string>, id?: string): Promise<void> => {
    await inngest.send({ name, data, ...(id ? { id } : {}) });
  };

  return {
    kind: 'inngest',
    sync: ({ companyId, connectionId, reason, from }) => send('ducat/connection.sync', { companyId, connectionId, reason, from: from ?? '' }),
    research: (input) => send('ducat/company.research', input),
    // the event id makes a text Photon hands over twice one answer
    reply: (request) => send('ducat/imessage.reply', { ...request }, `reply-${request.messageId}`),
    start: () => () => undefined,
    handler: serve({ client: inngest, functions: [syncFn, scheduled, daily, research, reply] }),
    functions: { 'sync-connection': syncFn, 'scheduled-sync': scheduled, 'daily-sync': daily, 'research-company': research, 'imessage-reply': reply },
  };
}

/** Inngest when it is configured, this process otherwise. */
export function createJobs(deps: JobDeps, config: { eventKey?: string; signingKey?: string; dev?: string }): Jobs {
  return (config.eventKey && config.signingKey) || config.dev ? inngestJobs(deps, config) : inlineJobs(deps);
}
