import * as core from '@florin/core';
import type { RequestHandler } from 'express';
import { Inngest, type InngestFunction, NonRetriableError } from 'inngest';
import { serve } from 'inngest/express';
import { type Ask, canAsk, describeError, runNow, type Step, worthRetrying } from './model';
import type { VendorSiteFinder } from './exa';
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
  /** Search for the websites of vendors a company has that have none kept yet, for their logos. */
  vendorSites(input: { companyId: string }): Promise<void>;
  /** A company's wallets are being read or recalculated: once that is done, bring in and book what it changed. */
  recalculated(input: { companyId: string }): Promise<void>;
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
  /** Scheduled syncs: a connection synced less than this long ago is left alone. Default six hours. */
  syncEveryMs?: number;
  /** Set once Photon exists. */
  replier?: Replier;
  /** Runs a scheduled prompt against the books. */
  ask?: Ask | null;
  /** Delivers a scheduled prompt's output to a linked messaging channel. */
  deliverSchedule?: (schedule: core.Schedule, output: string) => Promise<string | null>;
  /** Finds a vendor's website by its name (Exa). Without it no vendor is searched for. */
  findVendorSite?: VendorSiteFinder;
  log?: (message: string) => void;
}

/** How many times an answer is tried before the person is told it failed. */
export const REPLY_RETRIES = 3;

/**
 * How often a connection is read without being told to. Plaid, Mercury and Stripe say when there is something new, and
 * anyone can press Sync, so this only catches what those miss, and the providers that never say.
 */
export const SYNC_EVERY_MS = 6 * 60 * 60_000;

/** How often what wallets hold is read again. Their history is read once a day. */
export const BALANCES_EVERY_MS = 60 * 60_000;

/** How often a recalculation is asked whether it is done, and for how long before the daily check is left to it. */
export const RECALCULATION_POLL_MS = 15_000;
const RECALCULATION_POLLS = 120;
/** Awaken starts recalculating some seconds after it has read a wallet, so it is done once it has been quiet twice running. */
const RECALCULATION_QUIET = 2;

/** How many days a daily pass reads again. */
export const DAILY_DAYS = 30;
/** Transactions categorized per step: one model call's worth. */
const BATCH = 40;
/** Missed transactions a company's sweep takes at once; the next sweep, five minutes on, takes the next. */
const SWEEP = 400;

const daysAgo = (days: number, now = new Date()): string => new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);

/** The next 07:00 UTC after `now`: the daily pass runs then, before the US working day. */
export function nextDailyRun(now = new Date()): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 7));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/** Vendors searched for in one go: a first sync's worth. The rest wait for the next pass. */
export const VENDORS_PER_PASS = 50;
const VENDOR_CONCURRENCY = 4;

/**
 * Search once for the website of each vendor with none kept yet: a company's, or every company's without companyId.
 * What a search finds, a site or nothing, is kept and never asked again; a search that failed is not kept, so the
 * next pass tries it again. That is what makes this heal itself: a missed run, a crash or Exa being down only
 * delays a logo to the next pass.
 */
export async function findVendorSites(
  deps: Pick<JobDeps, 'db' | 'findVendorSite' | 'log'>,
  opts: { companyId?: string; limit?: number } = {},
): Promise<{ searched: number; found: number; failed: number }> {
  const find = deps.findVendorSite;
  const done = { searched: 0, found: 0, failed: 0 };
  if (!find) return done;
  const todo = await core.vendorsToFind(deps.db, { companyId: opts.companyId, limit: opts.limit ?? VENDORS_PER_PASS });
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      // a search that keeps failing is down: leave the rest for the next pass
      if (done.failed >= 5 && done.found === 0 && done.searched === 0) return;
      const vendor = todo[next++]!;
      try {
        const domain = await find(vendor.name);
        await core.saveVendorSite(deps.db, vendor.key, domain);
        done.searched++;
        if (domain) done.found++;
      } catch (err) {
        done.failed++;
        if (done.failed === 1) deps.log?.(`vendor website search failed: ${(err as Error).message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(VENDOR_CONCURRENCY, todo.length) }, worker));
  return done;
}

async function saveResearch(deps: JobDeps, input: { companyId: string; name: string; website: string }): Promise<void> {
  const about = await deps.research?.({ companyId: input.companyId, name: input.name, website: input.website });
  if (about) await core.setCompanyAboutFromWebsite(deps.db, input.companyId, input.website, about);
}

/** Execute one claimed schedule run using `ask` (with durable `step` when under Inngest) and deliver the result. */
export async function executeScheduleRun(
  deps: Pick<JobDeps, 'db' | 'ask' | 'deliverSchedule' | 'log'>,
  schedule: core.Schedule,
  runId: string,
  step: Step = runNow,
): Promise<{ status: 'ok' | 'error'; deliveredVia?: string | null }> {
  if (!deps.ask || !(await step('check model access', () => canAsk(deps.ask!, schedule.companyId)))) {
    const error = 'No AI model is configured for this company.';
    await step('record error', () => core.finishScheduleRun(deps.db, runId, schedule.id, { status: 'error', error }));
    return { status: 'error' };
  }
  let role: core.Role = 'accountant';
  if (schedule.userId) {
    const memberRole = await step('check creator access', () => core.membership(deps.db, schedule.userId!, schedule.companyId));
    if (!memberRole || memberRole === 'viewer') {
      const error = !memberRole
        ? 'Schedule creator is no longer a member of this company.'
        : 'Schedule creator no longer has permission to run schedules.';
      await step('record error', () => core.finishScheduleRun(deps.db, runId, schedule.id, { status: 'error', error }));
      return { status: 'error' };
    }
    role = memberRole;
  }
  const base = core.systemCtx(deps.db, schedule.companyId, `Schedule: ${schedule.name}`);
  const ctx: core.Ctx = {
    ...base,
    userId: schedule.userId ?? undefined,
    role,
    scopes: new Set<core.Scope>(['ledger:read', 'ledger:propose']),
    actor: { kind: 'agent', id: `schedule:${schedule.id}`, label: `Schedule: ${schedule.name}`, channel: 'system' },
  };
  let output: string | null = null;
  try {
    const style = schedule.channel === 'none' ? 'markdown' : 'text';
    output = await deps.ask(ctx, schedule.prompt, {
      style,
      step,
      context: `This is an automated scheduled run ("${schedule.name}", cron "${schedule.cron}", time zone ${schedule.timeZone}).`,
    });
    const deliveredVia =
      schedule.channel !== 'none' && deps.deliverSchedule
        ? await step('deliver output', () => deps.deliverSchedule!(schedule, output!))
        : null;
    await step('record run', () => core.finishScheduleRun(deps.db, runId, schedule.id, { status: 'ok', output: output!, deliveredVia }));
    return { status: 'ok', deliveredVia };
  } catch (err) {
    const error = describeError(err);
    await step('record error', () => core.finishScheduleRun(deps.db, runId, schedule.id, { status: 'error', error, output }));
    deps.log?.(`schedule ${schedule.id} failed: ${error}`);
    return { status: 'error' };
  }
}

/** Jobs in this process: each connection syncs one at a time, and a request for one already syncing runs once after it. */
export function inlineJobs(deps: JobDeps): Jobs {
  const log = deps.log ?? ((m: string) => console.log(`[jobs] ${m}`));
  const running = new Map<string, { again: { reason: string; from?: string } | null }>();

  // one vendor search at a time in this process; a company asked for again while it runs goes once more after
  let vendorChain: Promise<void> = Promise.resolve();
  const vendorsWaiting = new Set<string>();
  const searchVendors = (companyId: string | null): Promise<void> => {
    const key = companyId ?? '*';
    if (vendorsWaiting.has(key)) return vendorChain;
    vendorsWaiting.add(key);
    vendorChain = vendorChain.then(async () => {
      vendorsWaiting.delete(key);
      try {
        // every company's at once on the daily pass, a few searches' worth each
        const r = await findVendorSites({ ...deps, log }, { companyId: companyId ?? undefined, limit: companyId ? VENDORS_PER_PASS : VENDORS_PER_PASS * 10 });
        if (r.searched > 0) log(`vendor websites: ${r.found} found of ${r.searched} searched${companyId ? ` for ${companyId}` : ''}`);
      } catch (err) {
        log(`vendor websites failed: ${(err as Error).message}`);
      }
    });
    return vendorChain;
  };

  const runSync = async (companyId: string, connectionId: string, reason: string, from?: string): Promise<void> => {
    try {
      const outcome = await core.syncConnection(core.systemCtx(deps.db, companyId, reason), connectionId, { model: deps.model, from });
      if (outcome.newTransactions > 0) log(`${reason}: ${outcome.newTransactions} new for connection ${connectionId}`);
      // a vendor seen for the first time gets its website looked for now, not tomorrow
      if (outcome.newTransactions > 0) void searchVendors(companyId);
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

  let refreshing = false;
  const refreshWallets = async (): Promise<void> => {
    // a pass still going does this one's work too
    if (refreshing) return;
    refreshing = true;
    try {
      for (const w of await core.walletsToRefresh(deps.db)) {
        // one that fails keeps the balance it has until the next pass
        await core
          .refreshBalances(core.systemCtx(deps.db, w.company_id, 'Wallet balances'), w.id)
          .catch((err) => log(`wallet balances: connection ${w.id} failed: ${(err as Error).message}`));
      }
    } catch (err) {
      log(`wallet balances failed: ${(err as Error).message}`);
    } finally {
      refreshing = false;
    }
  };

  // companies whose recalculation is being waited for; one linked to again meanwhile goes round once more
  const recalculations = new Map<string, boolean>();
  const bookRecalculated = async (companyId: string): Promise<void> => {
    if (recalculations.has(companyId)) {
      recalculations.set(companyId, true);
      return;
    }
    recalculations.set(companyId, false);
    try {
      do {
        recalculations.set(companyId, false);
        for (let i = 0, quiet = 0; i < RECALCULATION_POLLS; i++) {
          quiet = (await core.cryptoRecalculating(companyId)) ? 0 : quiet + 1;
          if (quiet >= RECALCULATION_QUIET) break;
          await new Promise((resolve) => setTimeout(resolve, RECALCULATION_POLL_MS).unref?.());
        }
        await core.bookRecalculated(core.systemCtx(deps.db, companyId, 'Recalculated'), { model: deps.model });
      } while (recalculations.get(companyId));
    } catch (err) {
      log(`booking a recalculation failed for ${companyId}: ${(err as Error).message}`);
    } finally {
      recalculations.delete(companyId);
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
    vendorSites: async ({ companyId }) => {
      void searchVendors(companyId);
    },
    recalculated: async ({ companyId }) => {
      void bookRecalculated(companyId);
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
      const everyMs = deps.syncEveryMs ?? SYNC_EVERY_MS;
      // the polling fallback: webhooks make most syncs immediate; this catches providers without them
      const poll = setInterval(() => void sweep('Scheduled sync', { syncedBefore: new Date(Date.now() - everyMs) }), Math.min(everyMs, 60_000));
      poll.unref?.();
      const balances = setInterval(() => void refreshWallets(), BALANCES_EVERY_MS);
      balances.unref?.();
      let checkingSchedules = false;
      const runDueSchedules = async (): Promise<void> => {
        if (checkingSchedules) return;
        checkingSchedules = true;
        try {
          const now = new Date();
          for (const s of await core.dueSchedules(deps.db, now)) {
            const claimed = await core.claimScheduleRun(deps.db, s.id, now);
            if (claimed) await executeScheduleRun(deps, claimed.schedule, claimed.run.id);
          }
        } catch (err) {
          log(`scheduled prompts failed: ${(err as Error).message}`);
        } finally {
          checkingSchedules = false;
        }
      };
      // on the quarter hour, as the Inngest function is: schedules only fall due then
      const tickMs = core.SCHEDULE_TICK_MINUTES * 60_000;
      let schedulesTimer: NodeJS.Timeout | undefined;
      const scheduleTick = (): void => {
        schedulesTimer = setTimeout(() => {
          void runDueSchedules();
          scheduleTick();
        }, tickMs - (Date.now() % tickMs) + 1000);
        schedulesTimer.unref?.();
      };
      scheduleTick();
      let daily: NodeJS.Timeout | undefined;
      const scheduleDaily = (): void => {
        daily = setTimeout(() => {
          void sweep('Daily sync', { from: daysAgo(DAILY_DAYS) });
          // and any vendor still without a website, from whatever was missed
          void searchVendors(null);
          scheduleDaily();
        }, nextDailyRun().getTime() - Date.now());
        daily.unref?.();
      };
      scheduleDaily();
      return () => {
        clearInterval(poll);
        clearInterval(balances);
        if (schedulesTimer) clearTimeout(schedulesTimer);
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
      // a vendor seen for the first time gets its website looked for now, not tomorrow
      if (fetched.fresh.length > 0) {
        await step.sendEvent('find vendor websites', { name: 'ducat/vendor-sites.find', data: { companyId } });
      }
      return { newTransactions: fetched.count, posted };
    },
  );

  const scheduled = inngest.createFunction(
    { id: 'scheduled-sync', name: 'Sync connections due a sync', triggers: [{ cron: '*/5 * * * *' }] },
    async ({ step }) => {
      const due = await step.run('find connections due', () =>
        // looked at every five minutes, for new connections still arriving; the rest are due every few hours.
        // a little under the interval, so one synced on time by an earlier pass is due again on time
        core.connectionsToSync(deps.db, { syncedBefore: new Date(Date.now() - (deps.syncEveryMs ?? SYNC_EVERY_MS) + 30_000) }),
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

  /**
   * Transactions the categorizer never reached (a sync that stopped part way through a long history) are picked up
   * here, a few hundred a company every few minutes, until none are left. One run a company at a time, so two never
   * categorize the same line.
   *
   * The pass itself never runs twice at once and is not tried again when it fails: a slow or failed pass is skipped,
   * and the next one five minutes on does its work, rather than passes piling up on the database.
   */
  const backlog = inngest.createFunction(
    {
      id: 'categorize-backlog',
      name: 'Categorize what a sync missed, and correct what Ducat got wrong',
      triggers: [{ cron: '*/5 * * * *' }],
      singleton: { mode: 'skip' },
      retries: 0,
    },
    async ({ step }) => {
      const companies = await step.run('find companies with a backlog', async () => [
        ...new Set([...(await core.companiesWithUncategorized(deps.db)), ...(await core.companiesToHeal(deps.db))]),
      ]);
      if (companies.length) {
        await step.sendEvent(
          'sweep each',
          companies.map((companyId) => ({ name: 'ducat/categorize.backlog', data: { companyId } })),
        );
      }
      return { companies: companies.length };
    },
  );
  const sweep = inngest.createFunction(
    {
      id: 'categorize-backlog-company',
      name: "Categorize a company's missed transactions",
      triggers: [{ event: 'ducat/categorize.backlog' }],
      concurrency: { key: 'event.data.companyId', limit: 1 },
      retries: 2,
    },
    async ({ event, step }) => {
      const { companyId } = event.data as { companyId: string };
      const ctx = core.systemCtx(deps.db, companyId, 'Categorizing transactions a sync missed');
      const ids = await step.run('find missed transactions', () => core.uncategorizedIds(ctx, SWEEP));
      let posted = 0;
      for (let i = 0; i < ids.length; i += BATCH) {
        const batch = ids.slice(i, i + BATCH);
        const done = await step.run(`categorize ${i + 1}-${i + batch.length}`, async () => {
          const r = await core.categorizeTransactions(ctx, batch, { model: deps.model, quiet: true });
          return r.posted.length;
        });
        posted += done;
      }
      // then what Ducat posted on its own and something surer now disagrees with: rebooked
      const healed = await step.run('correct automatic postings', async () => {
        const r = await core.healAutomaticPostings(ctx, SWEEP);
        return { checked: r.checked, corrected: r.corrected.length };
      });
      // a full batch means there is more: go straight on rather than wait five minutes for the next pass, so a
      // history of thousands clears in minutes
      if (ids.length === SWEEP || healed.checked === SWEEP) {
        await step.sendEvent('carry on', { name: 'ducat/categorize.backlog', data: { companyId } });
      }
      return { looked: ids.length, posted, healed: healed.corrected };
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

  const walletBalances = inngest.createFunction(
    // away from the daily pass at 07:00, which reads them too
    { id: 'wallet-balances', name: 'Read what wallets hold again', triggers: [{ cron: '30 * * * *' }], singleton: { mode: 'skip' } },
    async ({ step }) => {
      const due = await step.run('find wallets due', () => core.walletsToRefresh(deps.db));
      if (due.length) {
        await step.sendEvent(
          'refresh each',
          due.map((w) => ({ name: 'ducat/wallet.balances', data: { companyId: w.company_id, connectionId: w.id } })),
        );
      }
      return { wallets: due.length };
    },
  );
  const walletBalance = inngest.createFunction(
    {
      id: 'wallet-balance',
      name: "Read one wallet connection's balances",
      triggers: [{ event: 'ducat/wallet.balances' }],
      // a few at a time, so an hour's wallets do not all ask Awaken at once
      concurrency: { limit: 3 },
      // one that fails keeps the balance it has, and the next hour asks again
      retries: 1,
    },
    async ({ event, step }) => {
      const { companyId, connectionId } = event.data as { companyId: string; connectionId: string };
      return step.run('read balances', () => core.refreshBalances(core.systemCtx(deps.db, companyId, 'Wallet balances'), connectionId));
    },
  );

  const recalculated = inngest.createFunction(
    {
      id: 'crypto-recalculated',
      name: 'Book what a crypto recalculation changed',
      triggers: [{ event: 'ducat/crypto.recalculated' }],
      // several links in a row end in one recalculation, so they are waited for and booked together
      debounce: { key: 'event.data.companyId', period: '5s' },
      concurrency: { key: 'event.data.companyId', limit: 1 },
      retries: 3,
    },
    async ({ event, step }) => {
      const { companyId } = event.data as { companyId: string };
      for (let i = 0, quiet = 0; i < RECALCULATION_POLLS; i++) {
        quiet = (await step.run(`still going ${i + 1}`, () => core.cryptoRecalculating(companyId))) ? 0 : quiet + 1;
        if (quiet >= RECALCULATION_QUIET) break;
        await step.sleep(`wait ${i + 1}`, RECALCULATION_POLL_MS);
      }
      return step.run('book what changed', () => core.bookRecalculated(core.systemCtx(deps.db, companyId, 'Recalculated'), { model: deps.model }));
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

  /** Search a company's vendors, or every company's (companyId ''), a batch a step until none is left or the day's share is done. */
  const searchVendors = async (step: { run: (id: string, fn: () => Promise<unknown>) => Promise<unknown> }, companyId: string | undefined, batches: number) => {
    let searched = 0;
    let found = 0;
    for (let i = 0; i < batches; i++) {
      const r = (await step.run(`search vendors ${i + 1}`, () => findVendorSites({ ...deps, log }, { companyId }))) as Awaited<
        ReturnType<typeof findVendorSites>
      >;
      searched += r.searched;
      found += r.found;
      // fewer than a full batch left, or the search is down: stop until the next pass
      if (r.searched + r.failed < VENDORS_PER_PASS || r.searched === 0) break;
    }
    return { searched, found };
  };

  const vendorSites = inngest.createFunction(
    {
      id: 'vendor-sites',
      name: "Find new vendors' websites",
      triggers: [{ event: 'ducat/vendor-sites.find' }],
      // one search pass at a time, so a burst of syncs does not ask Exa for the same vendor twice
      concurrency: { limit: 1 },
      debounce: { key: 'event.data.companyId', period: '30s', timeout: '5m' },
      retries: 2,
    },
    async ({ event, step }) => searchVendors(step, (event.data as { companyId: string }).companyId || undefined, 4),
  );

  const dailyVendorSites = inngest.createFunction(
    { id: 'daily-vendor-sites', name: "Find every vendor's website still missing", triggers: [{ cron: '30 7 * * *' }], concurrency: { limit: 1 } },
    async ({ step }) => searchVendors(step, undefined, 20),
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

  const scheduledPrompts = inngest.createFunction(
    {
      id: 'scheduled-prompts',
      name: 'Dispatch due cron schedules',
      // every quarter hour: a schedule's minute is held to 0, 15, 30 or 45, so nothing is due in between
      triggers: [{ cron: '*/15 * * * *' }],
      singleton: { mode: 'skip' },
      retries: 0,
    },
    async ({ step }) => {
      const due = await step.run('find due schedules', async () => {
        const list = await core.dueSchedules(deps.db, new Date());
        return list.map((s) => ({ scheduleId: s.id, scheduledFor: s.nextRunAt ?? '' }));
      });
      if (due.length) {
        await step.sendEvent(
          'run each schedule',
          due.map((d) => ({
            name: 'ducat/schedule.run',
            id: `schedule-due-${d.scheduleId}-${d.scheduledFor}`,
            data: { scheduleId: d.scheduleId },
          })),
        );
      }
      return { dispatched: due.length };
    },
  );

  const runScheduleFn = inngest.createFunction(
    {
      id: 'run-schedule',
      name: 'Run a scheduled prompt',
      triggers: [{ event: 'ducat/schedule.run' }],
      concurrency: { key: 'event.data.scheduleId', limit: 1 },
      retries: 2,
      timeouts: { finish: '15m' },
    },
    async ({ event, step }) => {
      const { scheduleId } = event.data as { scheduleId: string };
      const claimed = await step.run('claim schedule run', () => core.claimScheduleRun(deps.db, scheduleId, new Date()));
      if (!claimed) return { status: 'skipped' as const };
      return executeScheduleRun(deps, claimed.schedule, claimed.run.id, (id, run) =>
        step.run(id, async () => {
          try {
            return await run();
          } catch (err) {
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
    recalculated: ({ companyId }) => send('ducat/crypto.recalculated', { companyId }),
    vendorSites: ({ companyId }) => send('ducat/vendor-sites.find', { companyId }),
    start: () => () => undefined,
    handler: serve({ client: inngest, functions: [syncFn, scheduled, backlog, sweep, daily, walletBalances, walletBalance, recalculated, research, reply, vendorSites, dailyVendorSites, scheduledPrompts, runScheduleFn] }),
    functions: {
      'sync-connection': syncFn,
      'scheduled-sync': scheduled,
      'daily-sync': daily,
      'wallet-balances': walletBalances,
      'wallet-balance': walletBalance,
      'crypto-recalculated': recalculated,
      'research-company': research,
      'imessage-reply': reply,
      'vendor-sites': vendorSites,
      'daily-vendor-sites': dailyVendorSites,
      'scheduled-prompts': scheduledPrompts,
      'run-schedule': runScheduleFn,
    },
  };
}

/** Inngest when it is configured, this process otherwise. */
export function createJobs(deps: JobDeps, config: { eventKey?: string; signingKey?: string; dev?: string }): Jobs {
  const jobs = (config.eventKey && config.signingKey) || config.dev ? inngestJobs(deps, config) : inlineJobs(deps);
  // a wallet's sync that ends before Awaken is done is finished by the same wait a recalculation has
  core.onWalletArriving((companyId) => jobs.recalculated({ companyId }));
  return jobs;
}
