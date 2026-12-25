import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router, type Request, type Response } from 'express';
import * as core from '@florin/core';
import { z } from 'zod';
import { renderChartPng } from './chart-image';
import { subscribe } from './event-hub';
import { iconSoon } from './favicon';
import { iconAsPng } from './icon-png';
import { body, bool, companyContext, ctxOf, type Deps, int, rateLimit, requireSession, str } from './http';
import { attachToTransaction, AVATAR_KINDS, incoming, MAX_ATTACHMENT, MAX_AVATAR, noStore, opensInline, rawBody, sendStored, storeAndRecord } from './files';
import { canAsk, describeError, ownerActionTools } from './model';
import { plaidHostedLink, plaidHostedResult, plaidLinkToken, providerInfo } from './providers';
import { startFix } from './fixer';
import { quickBooksRoutes } from './quickbooks';
import { taxRoutes } from './taxes';

const uuid = z.string().uuid();
const cents = z.number().int();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Icons found so far, by host: what was found, or null for a site that offered none. Kept a day. */
const LOGO_TTL_MS = 24 * 3600_000;
const LOGO_CACHE_MAX = 2000;
const logos = new Map<string, { at: number; icon: Promise<{ type: string; body: Buffer } | null> }>();

/**
 * Logos kept in the repository (assets/logos/<host>.png), for businesses whose own site will not hand
 * an icon to a server or hands only a blurry one: payroll and benefits providers most of all.
 */
const BUNDLED = (() => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'logos');
  const found = new Map<string, Buffer>();
  try {
    for (const file of readdirSync(dir)) {
      if (file.endsWith('.png')) found.set(file.slice(0, -4), readFileSync(join(dir, file)));
    }
  } catch {
    // no folder: every logo comes from the site
  }
  return found;
})();

function logoOf(
  fetchIcon: ((website: string) => Promise<string | null>) | undefined,
  domain: string,
): Promise<{ type: string; body: Buffer } | null> {
  const bundled = BUNDLED.get(domain);
  if (bundled) return Promise.resolve({ type: 'image/png', body: bundled });
  if (!fetchIcon) return Promise.resolve(null);
  const hit = logos.get(domain);
  if (hit && Date.now() - hit.at < LOGO_TTL_MS) return hit.icon;
  // one request per site at a time: the same promise serves everyone asking meanwhile
  const icon = fetchIcon(`https://${domain}`)
    .then((data) => {
      const m = data && /^data:([^;,]+);base64,(.*)$/s.exec(data);
      return m ? { type: m[1]!, body: Buffer.from(m[2]!, 'base64') } : null;
    })
    .catch(() => null);
  if (logos.size >= LOGO_CACHE_MAX) logos.delete(logos.keys().next().value!);
  logos.set(domain, { at: Date.now(), icon });
  return icon;
}

const categorize = z.object({
  accountId: uuid.optional(),
  splits: z
    .array(z.object({ accountId: uuid, amount: cents.positive(), memo: z.string().nullish(), classId: uuid.nullish(), departmentId: uuid.nullish() }))
    .optional(),
  contactName: z.string().nullish(),
  memo: z.string().nullish(),
  tags: z.array(z.string()).optional(),
  /** A class and a department for the category side, for a company that keeps them. */
  classId: uuid.nullish(),
  departmentId: uuid.nullish(),
  /** For a transaction in a closed month: post the correction on this date in an open month. */
  postOn: day.nullish(),
});

const entryInput = z.object({
  date: day,
  memo: z.string().default(''),
  idempotencyKey: z.string().max(120).nullish(),
  lines: z
    .array(
      z.object({
        accountId: uuid,
        debit: cents.nonnegative().default(0),
        credit: cents.nonnegative().default(0),
        contactName: z.string().nullish(),
        memo: z.string().nullish(),
        tags: z.array(z.string()).optional(),
        classId: uuid.nullish(),
        departmentId: uuid.nullish(),
      }),
    )
    .min(2),
});

const ruleInput = z.object({
  name: z.string().min(1),
  priority: z.number().int().optional(),
  conditions: z.object({
    textContains: z.string().optional(),
    amountMin: cents.optional(),
    amountMax: cents.optional(),
    direction: z.enum(['in', 'out']).optional(),
    sourceAccountId: uuid.optional(),
  }),
  actions: z.object({
    accountId: uuid,
    contactName: z.string().optional(),
    tags: z.array(z.string()).optional(),
    memo: z.string().optional(),
  }),
});

const statuses = ['pending', 'needs_review', 'proposed', 'posted', 'excluded'] as const;

/** Everything under /api/c/:companyId. Each handler is a thin shell over a core call. */
export function companyRoutes(deps: Deps): Router {
  const r = Router({ mergeParams: true });
  r.use(companyContext(deps));
  r.use('/quickbooks', quickBooksRoutes(deps));
  r.use('/taxes', taxRoutes(deps));
  const id = (req: Request, name = 'id'): string => String(req.params[name]);
  // What costs a model call, a bank's API or a fetch of someone's website is limited per person, so a
  // leaked key or a loop in a client cannot run up the bill or the banks' quotas.
  const byPerson = (req: Request): string => req.auth?.user.id ?? req.ip ?? 'unknown';
  const askLimit = rateLimit(30, 60_000, byPerson);
  const heavyLimit = rateLimit(10, 60_000, byPerson);
  const syncAllLimit = rateLimit(2, 60_000, byPerson);
  const logoLimit = rateLimit(300, 60_000, byPerson);

  // ------------------------------------------------------------ company
  const companyView = async (ctx: core.Ctx) => {
    const [company, counts, openProposals, claude, ask, banks, plan] = await Promise.all([
      core.getCompany(ctx),
      core.reviewCounts(ctx),
      core.countProposals(ctx, { status: 'open' }),
      core.modelAvailable(deps.model, ctx.companyId),
      canAsk(deps.ask, ctx.companyId),
      core.mayAddConnection(ctx.db, ctx.companyId),
      core.planStatus(ctx.db, ctx.companyId),
    ]);
    return {
      ...company,
      role: ctx.role,
      // someone from customer service looking in, not a member: the apps say so
      ...(ctx.support ? { support: true } : {}),
      counts: { ...counts, openProposals },
      plan,
      // what this server is set up to do, and the plan allows, so the apps can say so before someone tries
      features: { claude, ask, banks, messaging: deps.messaging.configured, telegram: !!deps.messaging.telegram?.configured },
    };
  };
  r.get('/company', async (req, res) => {
    res.json(await companyView(ctxOf(req)));
  });
  r.patch('/company', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const { website, about, ...patch } = body(
      req,
      z.object({
        name: z.string().min(1).optional(),
        website: z.string().max(300).nullable().optional(),
        /** What the business does, in the owner's words; null or empty clears it. */
        about: z.string().max(core.ABOUT_MAX).nullable().optional(),
        postingPolicy: z.enum(['review_all', 'auto_confident', 'auto_all']).optional(),
        fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
        /** IANA time zone for the team (e.g. America/Los_Angeles); null or empty clears it. */
        timeZone: z.string().max(100).nullable().optional(),
        /** Whether Ducat's customer service may look at these books. */
        supportAccess: z.boolean().optional(),
        settings: z
          .object({
            lowBalance: cents.nonnegative().optional(),
            messageApprovalLimit: cents.nonnegative().optional(),
          })
          .optional(),
      }),
    );
    const next = website === undefined ? undefined : website?.trim() ? core.normalizeWebsite(website) : null;
    await core.updateCompany(ctx, patch);
    // a new website means a new icon; the same one keeps the icon it has
    if (next !== undefined && next !== (await core.getCompany(ctx)).website) {
      await core.setCompanyWebsite(ctx.db, ctx.companyId, next);
      if (next) await iconSoon(deps.fetchIcon, next, (icon) => core.setCompanyIcon(ctx.db, ctx.companyId, next, icon));
      // a different site may describe a different business; an owner's own words are left alone
      if (next) {
        const { name } = await core.getCompany(ctx);
        await deps.jobs?.research({ companyId: ctx.companyId, name, website: next }).catch(() => undefined);
      }
    }
    if (about !== undefined) await core.setCompanyAbout(ctx, about);
    res.json(await companyView(ctx));
  });
  // ------------------------------------------------------------ plan and billing
  const billing = () => deps.billing ?? core.fail('conflict', 'Payments are not set up on this server.');
  /** Where to go to pay for a plan, or to confirm a change of plan: a page of Stripe's. */
  r.post('/billing/checkout', requireSession, heavyLimit, async (req, res) => {
    const { plan } = body(req, z.object({ plan: z.enum(['pro', 'verified']) }));
    res.json(await billing().checkout(ctxOf(req), plan));
  });
  /** Stripe's page for the card, the invoices and cancelling. */
  r.post('/billing/portal', requireSession, heavyLimit, async (req, res) => {
    const { cancel } = body(req, z.object({ cancel: z.boolean().optional() }));
    res.json(await billing().portal(ctxOf(req), { cancel }));
  });
  /** Back from Stripe: ask it what the company pays for now, rather than wait for its webhook. */
  r.post('/billing/refresh', requireSession, heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    core.requireRead(ctx);
    await billing().refresh(ctx.companyId);
    res.json(await companyView(ctx));
  });
  // ------------------------------------------------------------ AI integrations
  const modelView = async (ctx: core.Ctx) => ({
    ...(await core.getModelSettings(ctx)),
    defaultModels: deps.defaultModels ?? null,
    // Ducat's own account, where the plan includes it
    serverHasKey: !!deps.serverModelKey && (await core.mayUseDucatAi(ctx.db, ctx.companyId)),
  });
  /** The company's own AI integration: which provider, whether there is a key (never the key), and the model. */
  r.get('/company/model', requireSession, async (req, res) => {
    res.json(await modelView(ctxOf(req)));
  });
  r.put('/company/model', requireSession, heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    if (ctx.role !== 'owner') throw new core.FlorinError('forbidden', 'Only an owner can change the company’s AI integrations.');
    const input = body(
      req,
      z.object({
        provider: z.enum(['openrouter', 'anthropic', 'openai']).optional(),
        /** A new key; null removes the integration; left out, the key stays. */
        key: z.string().max(300).nullable().optional(),
        /** The model to use; null or empty for the provider's default. */
        model: z.string().max(300).nullable().optional(),
      }),
    );
    if (input.key !== null) {
      const own = await core.companyModelKey(ctx.db, ctx.companyId);
      const provider = input.provider ?? own?.provider;
      if (!provider) throw new core.FlorinError('validation', 'Choose OpenRouter, Claude or ChatGPT.');
      const key = input.key?.trim() || null;
      const model = input.model?.trim() || null;
      if (model) {
        const problem = core.modelIdProblem(provider, model);
        if (problem) throw new core.FlorinError('validation', problem);
      }
      // a model is checked against the key it will run on: a new one, or the one kept for the same provider
      const runsOn = key ?? (own?.provider === provider ? own.key : null);
      if (deps.checkModelKey && (key || model)) {
        const problem = await deps.checkModelKey(provider, runsOn, model);
        if (problem) throw new core.FlorinError('validation', problem);
      }
    }
    await core.setModelSettings(ctx, input);
    res.json(await modelView(ctx));
  });

  // ------------------------------------------------------------ people
  r.get('/members', requireSession, async (req, res) => {
    res.json(await core.listMembers(ctxOf(req)));
  });
  r.post('/invites', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(req, z.object({ email: z.string().max(254), role: z.enum(['owner', 'accountant', 'viewer']) }));
    const { invite, token } = await core.createInvite(ctx, input);
    // the secret is in this answer once; only its hash is kept
    res.status(201).json({ invite, url: `${deps.webUrl.replace(/\/$/, '')}/invite/${token}` });
  });
  r.delete('/invites/:inviteId', requireSession, async (req, res) => {
    await core.revokeInvite(ctxOf(req), String(req.params.inviteId));
    res.status(204).end();
  });
  r.patch('/members/:userId', requireSession, async (req, res) => {
    const input = body(req, z.object({ role: z.enum(['owner', 'accountant', 'viewer']) }));
    await core.setMemberRole(ctxOf(req), String(req.params.userId), input.role);
    res.json(await core.listMembers(ctxOf(req)));
  });
  r.delete('/members/:userId', requireSession, async (req, res) => {
    await core.removeMember(ctxOf(req), String(req.params.userId));
    res.status(204).end();
  });

  /** Read the company's website again and rewrite what is known about the business from it. */
  r.post('/company/research', requireSession, heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    if (ctx.role !== 'owner') throw new core.FlorinError('forbidden', 'Only an owner can change company settings.');
    const company = await core.getCompany(ctx);
    if (!company.website) throw new core.FlorinError('validation', 'Add the company’s website first.');
    if (!deps.research) throw new core.FlorinError('validation', 'This server cannot read websites.');
    const text = await deps.research({ companyId: ctx.companyId, name: company.name, website: company.website });
    if (!text) throw new core.FlorinError('validation', 'Ducat could not learn anything from that website. Describe the business in your own words instead.');
    await core.setCompanyAboutFromWebsite(ctx.db, ctx.companyId, company.website, text, true);
    res.json(await companyView(ctx));
  });

  // ------------------------------------------------------------ accounts
  r.get('/accounts', async (req, res) => {
    res.json(
      await core.listAccounts(ctxOf(req), {
        asOf: str(req.query.asOf),
        includeInactive: bool(req.query.includeInactive),
      }),
    );
  });
  r.post('/accounts', async (req, res) => {
    const input = body(
      req,
      z.object({
        code: z.string().min(1),
        name: z.string().min(1),
        type: z.enum(core.ACCOUNT_TYPES as [core.AccountType, ...core.AccountType[]]),
        subtype: z.string().nullish(),
        parentId: uuid.nullish(),
        description: z.string().nullish(),
      }),
    );
    res.status(201).json(await core.createAccount(ctxOf(req), input));
  });
  /** Where an account with this name would go in the chart, to fill in the form for adding it; null with no model. */
  r.post('/accounts/suggest', askLimit, async (req, res) => {
    const input = body(req, z.object({ name: z.string().trim().min(1).max(120) }));
    // a model that is down or slow is no reason to stop someone adding an account by hand
    const suggestion = await core.suggestAccountPlacement(ctxOf(req), input.name, deps.placeAccount).catch((err) => {
      if (err instanceof core.FlorinError) throw err;
      console.error('account placement failed', describeError(err));
      return null;
    });
    res.json({ suggestion });
  });
  r.patch('/accounts/:id', async (req, res) => {
    const patch = body(
      req,
      z.object({ name: z.string().min(1).optional(), description: z.string().nullish(), isActive: z.boolean().optional() }),
    );
    res.json(await core.updateAccount(ctxOf(req), id(req), patch));
  });

  // ------------------------------------------------------------ transactions
  r.get('/transactions', async (req, res) => {
    const status = str(req.query.status)
      ?.split(',')
      .filter((s): s is core.TxnStatus => (statuses as readonly string[]).includes(s));
    res.json(
      await core.listTransactions(ctxOf(req), {
        status: status?.length ? status : undefined,
        // the review inbox is what waits for a person: a payout on its way to the bank does not
        excludeInTransit: status?.length === 1 && status[0] === 'needs_review',
        text: str(req.query.text),
        from: str(req.query.from),
        to: str(req.query.to),
        sourceAccountId: str(req.query.sourceAccountId),
        ruleText: str(req.query.ruleText),
        direction: req.query.direction === 'in' || req.query.direction === 'out' ? req.query.direction : undefined,
        minAmount: int(req.query.minAmount),
        maxAmount: int(req.query.maxAmount),
        wholeCrypto: true,
        limit: int(req.query.limit),
        offset: int(req.query.offset),
      }),
    );
  });
  /** What is waiting, by what the transactions have in common: one decision for each group. */
  r.get('/transactions/groups', async (req, res) => {
    res.json(await core.reviewGroups(ctxOf(req)));
  });
  r.post('/transactions/groups/categorize', async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(
      req,
      z.object({ text: z.string().min(3).max(200), direction: z.enum(['in', 'out']), accountId: uuid, makeRule: z.boolean().optional() }),
    );
    res.json(await core.categorizeGroup(ctx, { ...input, postOn: await core.firstOpenDay(ctx) }));
  });
  r.get('/transactions/:id', async (req, res) => {
    res.json(await core.getTransaction(ctxOf(req), id(req)));
  });
  r.post('/transactions/:id/categorize', async (req, res) => {
    const ctx = ctxOf(req);
    const txn = await core.categorizeTransaction(ctx, id(req), {
      ...body(req, categorize),
      explanation: `Categorized by ${ctx.actor.label}`,
    });
    // the same merchant is probably waiting elsewhere in the inbox: offer the same answer there
    res.json({ ...txn, similar: await core.suggestForSimilar(ctx, txn.id), rule: await core.ruleOfferFor(ctx, txn.id) });
  });
  /**
   * Put many transactions in one category: a waiting one is posted, a posted one is recategorized (its entry
   * reversed and booked again). One in a closed month is corrected on the first open day.
   */
  r.post('/transactions/categorize-many', async (req, res) => {
    const ctx = ctxOf(req);
    const { ids, accountId } = body(req, z.object({ ids: z.array(uuid).min(1).max(1000), accountId: uuid }));
    const posted: string[] = [];
    const recategorized: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    const [txns, through] = await Promise.all([core.getTransactions(ctx, ids), core.closedThrough(ctx)]);
    const byId = new Map(txns.map((t) => [t.id, t]));
    const openDay = await core.firstOpenDay(ctx);
    for (const txnId of ids) {
      const txn = byId.get(txnId);
      if (!txn) {
        skipped.push({ id: txnId, reason: `No transaction ${txnId} in this company.` });
        continue;
      }
      const postOn = through && openDay && txn.date <= through ? openDay : undefined;
      try {
        if (txn.status === 'posted') {
          if (txn.category.length > 0 && txn.category.every((c) => c.accountId === accountId)) {
            skipped.push({ id: txnId, reason: 'Already in that category.' });
            continue;
          }
          // one category line keeps its class and department; a split becomes one line without them
          const only = txn.category.length === 1 ? txn.category[0] : undefined;
          await core.recategorizeTransaction(ctx, txnId, {
            accountId,
            postOn,
            classId: only?.classId ?? null,
            departmentId: only?.departmentId ?? null,
            explanation: `Recategorized by ${ctx.actor.label}`,
          });
          recategorized.push(txnId);
        } else {
          await core.postCategorization(ctx, txnId, { accountId, postOn, explanation: `Categorized by ${ctx.actor.label}` });
          posted.push(txnId);
        }
      } catch (err) {
        if (!(err instanceof core.FlorinError)) throw err;
        skipped.push({ id: txnId, reason: err.message });
      }
    }
    // one transaction changed by hand: offer the rule, as categorizing one does
    const one = ids.length === 1 && posted.length + recategorized.length === 1 ? ids[0]! : null;
    res.json({ posted, recategorized, skipped, rule: one ? await core.ruleOfferFor(ctx, one) : null });
  });
  r.post('/transactions/:id/recategorize', async (req, res) => {
    const ctx = ctxOf(req);
    const txn = await core.recategorizeTransaction(ctx, id(req), {
      ...body(req, categorize),
      explanation: `Recategorized by ${ctx.actor.label}`,
    });
    // a correction by hand is the best moment to offer the rule that would have got it right
    res.json({ ...txn, rule: await core.ruleOfferFor(ctx, txn.id) });
  });
  /** Spread a payment over months: booked to a prepaid asset, then one entry a month into the expense. */
  const amortize = z.object({
    expenseAccountId: z.string().uuid(),
    months: z.number().int().min(2).max(120),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    prepaidAccountId: z.string().uuid().nullish(),
    memo: z.string().max(200).nullish(),
    contactName: z.string().max(200).nullish(),
  });
  r.post('/transactions/:id/amortize', async (req, res) => {
    res.status(201).json(await core.amortizeTransaction(ctxOf(req), id(req), body(req, amortize)));
  });
  /** The schedule spreading this transaction, or null. */
  r.get('/transactions/:id/amortization', async (req, res) => {
    res.json(await core.amortizationForTransaction(ctxOf(req), id(req)));
  });
  r.post('/amortizations/:id/undo', async (req, res) => {
    res.json(await core.undoAmortization(ctxOf(req), id(req)));
  });
  r.post('/transactions/:id/exclude', async (req, res) => {
    const { reason } = body(req, z.object({ reason: z.string().default('') }));
    res.json(await core.excludeTransaction(ctxOf(req), id(req), reason));
  });
  r.post('/transactions/:id/restore', async (req, res) => {
    res.json(await core.restoreTransaction(ctxOf(req), id(req)));
  });
  /** Which blockchain a transaction happened on and its hash; both empty clears it. */
  r.put('/transactions/:id/onchain', async (req, res) => {
    const input = body(req, z.object({ network: z.string().max(80).nullish(), hash: z.string().max(200).nullish() }));
    const network = input.network?.trim() || null;
    const hash = input.hash?.trim() || null;
    res.json(await core.setTransactionOnchain(ctxOf(req), id(req), network || hash ? { network, hash } : null));
  });
  /** The networks Ducat can link to an explorer for, for a picker. Any other name is still accepted as typed. */
  r.get('/onchain/networks', (_req, res) => {
    res.json(core.ONCHAIN_NETWORKS);
  });
  /** Accept the current suggestion for many transactions at once. */
  r.post('/transactions/accept-suggestions', async (req, res) => {
    const ctx = ctxOf(req);
    const { ids } = body(req, z.object({ ids: z.array(uuid).min(1).max(500) }));
    const accepted: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    /** Set when one category suggestion was accepted, so the caller can offer an undo. */
    let entryId: string | null = null;
    // every one read in one query up front, not one each in the loop
    const byId = new Map((await core.getTransactions(ctx, ids)).map((t) => [t.id, t]));
    for (const txnId of ids) {
      // the other half of a transfer accepted a moment ago
      if (accepted.includes(txnId)) continue;
      try {
        const txn = byId.get(txnId);
        if (!txn) throw new core.FlorinError('not_found', `No transaction ${txnId} in this company.`);
        const s = txn.suggestion;
        if (txn.status !== 'needs_review' || !s) {
          skipped.push({ id: txnId, reason: 'No suggestion to accept.' });
        } else if (s.method === 'transfer' && s.counterpartTransactionId) {
          // a payout whose deposit was booked to revenue: matching rebooks the deposit, as the suggestion said
          await core.matchTransfer(ctx, txnId, s.counterpartTransactionId, { rebookPosted: !!s.rebooksCounterpart });
          accepted.push(txnId, s.counterpartTransactionId);
        } else if (s.accountId) {
          entryId = await core.postCategorization(ctx, txnId, {
            accountId: s.accountId,
            contactName: s.contactName ?? null,
            explanation: `Suggested by ${s.method} (${s.reason}), accepted by ${ctx.actor.label}`,
          });
          accepted.push(txnId);
        } else skipped.push({ id: txnId, reason: 'No suggestion to accept.' });
      } catch (err) {
        if (!(err instanceof core.FlorinError)) throw err;
        // the other half of a transfer accepted a moment ago is not a failure
        if (!accepted.includes(txnId)) skipped.push({ id: txnId, reason: err.message });
      }
    }
    // one decision by hand: say what else is waiting from the same merchant, as categorizing does
    const single = ids.length === 1 && entryId !== null;
    res.json({
      accepted: [...new Set(accepted)],
      skipped,
      entryId: single ? entryId : null,
      similar: single ? await core.suggestForSimilar(ctx, ids[0]!) : null,
      rule: single ? await core.ruleOfferFor(ctx, ids[0]!) : null,
    });
  });
  r.get('/transfers/candidates', async (req, res) => {
    res.json(await core.findTransferCandidates(ctxOf(req)));
  });
  r.post('/transfers/match', async (req, res) => {
    const { a, b } = body(req, z.object({ a: uuid, b: uuid }));
    res.json(await core.matchTransfer(ctxOf(req), a, b));
  });

  // ------------------------------------------------------------ ledger
  r.get('/entries', async (req, res) => {
    res.json(
      await core.searchEntries(ctxOf(req), {
        from: str(req.query.from),
        to: str(req.query.to),
        text: str(req.query.text),
        accountId: str(req.query.accountId),
        contactId: str(req.query.contactId),
        tag: str(req.query.tag),
        actorKind: str(req.query.actorKind),
        sourceType: str(req.query.sourceType) as core.SourceType | undefined,
        limit: int(req.query.limit),
        offset: int(req.query.offset),
      }),
    );
  });
  r.get('/entries/:id', async (req, res) => {
    const ctx = ctxOf(req);
    const [entry, history, linked] = await Promise.all([
      core.getEntry(ctx, id(req)),
      core.getEntryHistory(ctx, id(req)),
      ctx.db.query<{ id: string }>(`select id from source_transactions where company_id = $1 and entry_id = $2`, [
        ctx.companyId,
        id(req),
      ]),
    ]);
    const transactions = await core.getTransactions(
      ctx,
      linked.map((row) => row.id),
    );
    res.json({ ...entry, history, transactions });
  });
  r.post('/entries', async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(req, entryInput);
    const lines = [];
    for (const { contactName, ...line } of input.lines) {
      lines.push({
        ...line,
        contactId: contactName ? await core.ensureContact(ctx.db, ctx.companyId, contactName) : null,
      });
    }
    res.status(201).json(await core.postEntry(ctx, { ...input, lines, sourceType: 'manual' }));
  });
  r.post('/entries/:id/reverse', async (req, res) => {
    const opts = body(req, z.object({ date: day.optional(), memo: z.string().optional() }));
    res.status(201).json(await core.reverseEntry(ctxOf(req), id(req), opts));
  });
  r.get('/contacts', async (req, res) => {
    res.json(await core.listContacts(ctxOf(req)));
  });
  /** The businesses this company pays, each with its logo and what was spent with it. */
  r.get('/vendors', async (req, res) => {
    res.json({ vendors: await core.listVendors(ctxOf(req)) });
  });
  r.put('/vendors/:id/logo', heavyLimit, rawBody(MAX_AVATAR), async (req, res) => {
    const ctx = ctxOf(req);
    const vendorId = uuid.parse(id(req));
    await core.requireEditableVendor(ctx, vendorId);
    const store = deps.files ?? noStore();
    const file = incoming(req, (kind) => AVATAR_KINDS.has(kind), 'a vendor logo');
    const key = core.vendorLogoKey(ctx.companyId, file.id);
    const replaced = await storeAndRecord(store, key, file, (stored) => core.setVendorLogo(ctx, vendorId, stored));
    if (replaced) await store.delete(replaced).catch(() => undefined);
    res.json({ logoUrl: core.vendorLogoUrl(ctx.companyId, file.id) });
  });
  r.delete('/vendors/:id/logo', async (req, res) => {
    const replaced = await core.setVendorLogo(ctxOf(req), uuid.parse(id(req)), null);
    if (replaced) await deps.files?.delete(replaced).catch(() => undefined);
    res.status(204).end();
  });
  r.get('/vendor-logos/:id', async (req, res) => {
    const file = await core.getVendorLogo(ctxOf(req), uuid.parse(id(req)));
    await sendStored(res, deps.files ?? noStore(), file, { inline: true });
  });
  /** Make several vendors one, under the name of the one kept. */
  r.post('/vendors/merge', async (req, res) => {
    const input = body(req, z.object({ keepId: z.string().uuid(), mergeIds: z.array(z.string().uuid()).min(1).max(200) }));
    const { merged, removedLogoKeys = [] } = await core.mergeVendors(ctxOf(req), input);
    await Promise.all(removedLogoKeys.map((key) => deps.files?.delete(key).catch(() => undefined)));
    res.json({ merged });
  });
  r.get('/audit', async (req, res) => {
    res.json(
      await core.listAudit(ctxOf(req), {
        objectType: str(req.query.objectType),
        objectId: str(req.query.objectId),
        limit: int(req.query.limit),
      }),
    );
  });

  // ------------------------------------------------------------ proposals
  r.get('/proposals', async (req, res) => {
    res.json(
      await core.listProposals(ctxOf(req), {
        status: str(req.query.status) as core.ProposalStatus | undefined,
        changeSet: str(req.query.changeSet),
        limit: int(req.query.limit),
      }),
    );
  });
  r.get('/proposals/:id', async (req, res) => {
    res.json(await core.getProposal(ctxOf(req), id(req)));
  });
  const decision = z.object({ comment: z.string().optional() });
  r.post('/proposals/:id/approve', async (req, res) => {
    res.json(await core.approveProposal(ctxOf(req), id(req), body(req, decision)));
  });
  r.post('/proposals/:id/reject', async (req, res) => {
    res.json(await core.rejectProposal(ctxOf(req), id(req), body(req, decision)));
  });
  r.post('/proposals/:id/comments', async (req, res) => {
    const { body: text } = body(req, z.object({ body: z.string().min(1) }));
    res.status(201).json(await core.commentOnProposal(ctxOf(req), id(req), text));
  });
  r.get('/change-sets', async (req, res) => {
    res.json(await core.openChangeSets(ctxOf(req)));
  });
  r.post('/change-sets/approve', async (req, res) => {
    const { changeSet } = body(req, z.object({ changeSet: z.string().min(1) }));
    res.json(await core.approveChangeSet(ctxOf(req), changeSet));
  });
  r.post('/change-sets/reject', async (req, res) => {
    const { changeSet, comment } = body(req, z.object({ changeSet: z.string().min(1), comment: z.string().optional() }));
    res.json({ rejected: await core.rejectChangeSet(ctxOf(req), changeSet, { comment }) });
  });
  /** What approving the whole set would do to the books. */
  r.get('/change-sets/impact', async (req, res) => {
    res.json(await core.changeSetImpact(ctxOf(req), str(req.query.changeSet) ?? ''));
  });
  /** Propose one change across many posted transactions, as a change set. */
  r.post('/change-sets/bulk', heavyLimit, async (req, res) => {
    const { changeSet, reasoning, filter, change } = body(
      req,
      z.object({
        changeSet: z.string().min(1).max(80),
        reasoning: z.string().max(2000).nullish(),
        filter: z.object({ vendor: z.string().optional(), fromAccountId: uuid.optional(), text: z.string().optional(), from: day.optional(), to: day.optional(), limit: z.number().int().min(1).max(500).optional() }),
        change: z.object({ accountId: uuid.optional(), vendor: z.string().max(200).optional() }),
      }),
    );
    res.status(201).json(await core.proposeBulkChange(ctxOf(req), filter, change, { changeSet, reasoning }));
  });

  // ------------------------------------------------------------ history
  r.get('/history', async (req, res) => {
    res.json(await core.bookHistory(ctxOf(req), { before: str(req.query.before), limit: int(req.query.limit) }));
  });
  r.post('/history/save-points', async (req, res) => {
    const { name } = body(req, z.object({ name: z.string().min(1).max(120) }));
    res.status(201).json(await core.createSavePoint(ctxOf(req), name));
  });
  /** The separate things one step of the history did, and undoing it or some of them. */
  r.get('/history/changes/:key', async (req, res) => {
    res.json(await core.historyChanges(ctxOf(req), String(req.params.key)));
  });
  r.post('/history/changes/:key/preview', async (req, res) => {
    const { only } = body(req, z.object({ only: z.array(z.string()).max(1000).optional() }));
    res.json(await core.previewUndo(ctxOf(req), String(req.params.key), only));
  });
  r.post('/history/changes/:key/undo', heavyLimit, async (req, res) => {
    const { revision, only } = body(req, z.object({ revision: z.string().min(1), only: z.array(z.string()).max(1000).optional() }));
    res.json(await core.undoChange(ctxOf(req), String(req.params.key), revision, only));
  });
  r.get('/history/restore', async (req, res) => {
    res.json(await core.previewRestore(ctxOf(req), str(req.query.point) ?? ''));
  });
  r.post('/history/restore', heavyLimit, async (req, res) => {
    const { point, revision } = body(req, z.object({ point: z.string().min(1), revision: z.string().min(1) }));
    res.json(await core.restoreBooks(ctxOf(req), point, revision));
  });

  // ------------------------------------------------------------ rules
  r.get('/rules', async (req, res) => {
    res.json(await core.listRules(ctxOf(req)));
  });
  /** A rule goes to work on what is already waiting, and says how much that was. */
  const applyRule = async (ctx: core.Ctx, rule: core.Rule) => {
    if (!rule.isActive) return { ...rule, applied: { suggested: 0, posted: 0 } };
    const result = await core.recategorizeWaiting(ctx, { matching: rule.conditions });
    return { ...rule, applied: { suggested: result.queued.length, posted: result.posted.length } };
  };
  r.post('/rules', async (req, res) => {
    const ctx = ctxOf(req);
    res.status(201).json(await applyRule(ctx, await core.createRule(ctx, body(req, ruleInput))));
  });
  r.post('/rules/preview', async (req, res) => {
    res.json(await core.previewRule(ctxOf(req), body(req, ruleInput.shape.conditions)));
  });
  r.patch('/rules/:id', async (req, res) => {
    const patch = body(req, ruleInput.partial().extend({ isActive: z.boolean().optional() }));
    const ctx = ctxOf(req);
    res.json(await applyRule(ctx, await core.updateRule(ctx, id(req), patch)));
  });
  r.delete('/rules/:id', async (req, res) => {
    await core.deleteRule(ctxOf(req), id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ reports
  const today = () => core.isoDate();
  r.get('/reports/profit-and-loss', async (req, res) => {
    const compare = str(req.query.compare);
    const by = str(req.query.by);
    res.json(
      await core.profitAndLoss(ctxOf(req), {
        from: str(req.query.from) ?? `${today().slice(0, 4)}-01-01`,
        to: str(req.query.to) ?? today(),
        byMonth: bool(req.query.byMonth),
        by: by === 'class' || by === 'department' ? by : null,
        classId: str(req.query.classId) ?? null,
        departmentId: str(req.query.departmentId) ?? null,
        compare: compare === 'previous_period' || compare === 'previous_year' ? compare : null,
      }),
    );
  });
  r.get('/reports/balance-sheet', async (req, res) => {
    res.json(await core.balanceSheet(ctxOf(req), { asOf: str(req.query.asOf) }));
  });
  r.get('/reports/trial-balance', async (req, res) => {
    res.json(await core.trialBalance(ctxOf(req), { asOf: str(req.query.asOf) }));
  });
  r.get('/reports/general-ledger', async (req, res) => {
    res.json(
      await core.generalLedger(ctxOf(req), {
        from: str(req.query.from) ?? core.startOfMonth(today()),
        to: str(req.query.to) ?? today(),
        accountId: str(req.query.accountId),
      }),
    );
  });
  r.get('/reports/cash', async (req, res) => {
    res.json(await core.cashSummary(ctxOf(req), { asOf: str(req.query.asOf) }));
  });
  r.get('/reports/spend-by-vendor', async (req, res) => {
    res.json(
      await core.spendByVendor(ctxOf(req), {
        from: str(req.query.from) ?? core.startOfMonth(today()),
        to: str(req.query.to) ?? today(),
        limit: int(req.query.limit),
      }),
    );
  });
  r.get('/reports/revenue-by-day', async (req, res) => {
    const to = str(req.query.to) ?? today();
    res.json(
      await core.revenueByDay(ctxOf(req), {
        from: str(req.query.from) ?? core.addDays(to, -364),
        to,
      }),
    );
  });

  // ------------------------------------------------------------ charts
  // A chart is kept once made, so the image link the assistant hands out keeps
  // working. Make one from a named source (figures read from the ledger) or
  // from a full spec.
  const chartUrl = (req: Request, chartId: string) =>
    `${deps.webUrl.replace(/\/$/, '')}/api/c/${ctxOf(req).companyId}/charts/${chartId}/image.png`;
  r.post('/charts', async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(
      req,
      z.union([
        // a full spec first: a spec may name its source too, and must not be read as a request for one
        core.chartSpec,
        z.object({
          source: z.enum(core.CHART_SOURCES),
          from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          top: z.number().int().min(1).max(15).optional(),
          text: z.string().max(100).optional(),
          title: z.string().max(80).optional(),
        }),
      ]),
    );
    const spec = 'series' in input ? input : await core.chartFromSource(ctx, input);
    const chart = await core.createChart(ctx, spec);
    res.status(201).json({ chart, imageUrl: chartUrl(req, chart.id) });
  });
  /** A view the assistant wrote: its blocks, with each chart's figures. Its transaction lists are searches the app runs. */
  // ------------------------------------------------------------ fixing the books
  /** What is wrong with the books now. Reads only. */
  r.get('/checks', async (req, res) => {
    const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : undefined;
    res.json({ problems: await core.checkBooks(ctxOf(req), { month }) });
  });
  /** Fix the books: the assistant corrects what it can, and it is applied for whoever asked. */
  r.post('/fix-runs', heavyLimit, async (req, res) => {
    const { month } = body(req, z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }));
    res.status(202).json(await startFix({ ask: deps.ask }, ctxOf(req), { month }));
  });
  r.get('/fix-runs', async (req, res) => {
    res.json({ runs: await core.listFixRuns(ctxOf(req)) });
  });
  r.get('/fix-runs/:id', async (req, res) => {
    res.json(await core.getFixRun(ctxOf(req), String(req.params.id)));
  });

  r.get('/views', async (req, res) => {
    res.json({ views: await core.listViews(ctxOf(req)) });
  });
  r.delete('/views/:id', async (req, res) => {
    await core.deleteView(ctxOf(req), String(req.params.id));
    res.status(204).end();
  });
  r.get('/views/:id', async (req, res) => {
    res.json(await core.getView(ctxOf(req), String(req.params.id)));
  });
  r.get('/charts/:id', async (req, res) => {
    res.json(await core.getChart(ctxOf(req), id(req)));
  });
  /**
   * A business's icon, for a transaction's logo. Only a bare host name; the icon fetcher keeps to public
   * addresses and checks that what comes back is a small image.
   */
  r.get('/logos/:domain', logoLimit, async (req, res) => {
    ctxOf(req);
    const domain = core.siteHost(String(req.params.domain));
    if (!domain || domain !== String(req.params.domain).toLowerCase()) throw new core.FlorinError('not_found', 'No logo.');
    const found = await logoOf(deps.fetchIcon, domain);
    // the phone app asks for a PNG: it cannot draw an SVG or an .ico, which the web shows as they are
    const icon = found && req.query.format === 'png' ? iconAsPng(found) : found;
    if (!icon) {
      // a site with no usable icon is asked again a day later, not on every page
      res.set('Cache-Control', 'private, max-age=86400').status(404).end();
      return;
    }
    // An icon is someone else's file. Opened on its own, an SVG is a page on this origin: the sandbox keeps
    // anything in it that the image check missed from running.
    res
      .set({
        'Cache-Control': 'private, max-age=604800',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
        'X-Content-Type-Options': 'nosniff',
      })
      .type(icon.type)
      .send(icon.body);
  });
  r.get('/charts/:id/image.png', async (req, res) => {
    const chart = await core.getChart(ctxOf(req), id(req));
    res.type('image/png').send(renderChartPng(chart.spec));
  });

  // ------------------------------------------------------------ periods and close
  r.get('/periods', async (req, res) => {
    res.json(await core.listPeriods(ctxOf(req)));
  });
  r.post('/periods/:month', requireSession, async (req, res) => {
    const { status } = body(req, z.object({ status: z.enum(['open', 'soft_closed', 'locked']) }));
    res.json(await core.setPeriodStatus(ctxOf(req), id(req, 'month'), status));
  });
  /** Close the books through a month: it and every open month before it become final. */
  r.post('/periods/:month/close', requireSession, async (req, res) => {
    const { note } = body(req, z.object({ note: z.string().max(500).optional() }));
    res.json(await core.closeThrough(ctxOf(req), id(req, 'month'), { note }));
  });
  /** Reopen a closed month and every closed month after it, with a reason. */
  r.post('/periods/:month/reopen', requireSession, async (req, res) => {
    const { reason } = body(req, z.object({ reason: z.string().min(1).max(500) }));
    res.json(await core.reopenPeriod(ctxOf(req), id(req, 'month'), reason));
  });
  r.get('/close/:month', async (req, res) => {
    res.json(await core.closeStatus(ctxOf(req), id(req, 'month')));
  });

  // ------------------------------------------------------------ reconciliations
  /** Each bank and card account with its latest statement sign-off. */
  r.get('/reconciliations/accounts', async (req, res) => {
    res.json(await core.reconcileAccounts(ctxOf(req)));
  });
  r.get('/reconciliations', async (req, res) => {
    res.json(await core.listReconciliations(ctxOf(req), { accountId: str(req.query.accountId) }));
  });
  /** What the ledger says through a statement date, before the statement's balance is entered. */
  r.get('/reconciliations/preview', async (req, res) => {
    const { accountId, statementDate } = z.object({ accountId: uuid, statementDate: day }).parse(req.query);
    res.json(await core.previewReconciliation(ctxOf(req), accountId, statementDate));
  });
  r.post('/reconciliations', requireSession, async (req, res) => {
    const input = body(
      req,
      z.object({ accountId: uuid, statementDate: day, statementBalance: cents, note: z.string().max(500).nullish() }),
    );
    res.status(201).json(await core.saveReconciliation(ctxOf(req), input));
  });
  r.delete('/reconciliations/:id', requireSession, async (req, res) => {
    await core.deleteReconciliation(ctxOf(req), id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ classes and departments
  r.get('/tracking', async (req, res) => {
    res.json(await core.listTrackingCategories(ctxOf(req), { includeInactive: bool(req.query.includeInactive) }));
  });
  r.post('/tracking', requireSession, async (req, res) => {
    const input = body(req, z.object({ kind: z.enum(['class', 'department']), name: z.string().min(1).max(80) }));
    res.status(201).json(await core.createTrackingCategory(ctxOf(req), input));
  });
  r.patch('/tracking/:id', requireSession, async (req, res) => {
    const patch = body(req, z.object({ name: z.string().min(1).max(80).optional(), isActive: z.boolean().optional() }));
    res.json(await core.updateTrackingCategory(ctxOf(req), id(req), patch));
  });
  r.delete('/tracking/:id', requireSession, async (req, res) => {
    await core.deleteTrackingCategory(ctxOf(req), id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ connections
  /** Before connecting Stripe, Shopify or Whop: its payouts the bank feed already booked as income, which connecting rebooks. */
  r.get('/connections/:provider/booked-deposits', async (req, res) => {
    const provider = z.enum(['stripe', 'shopify', 'whop']).parse(req.params.provider);
    res.json(await core.depositsBookedAsIncome(ctxOf(req), provider));
  });
  r.get('/connections', async (req, res) => {
    const ctx = ctxOf(req);
    const [connections, balances] = await Promise.all([core.listConnections(ctx), core.balanceCheck(ctx)]);
    res.json({ providers: core.availableProviders(), providerInfo: providerInfo(), connections, balances });
  });
  r.post('/connections', requireSession, heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(
      req,
      z.object({
        provider: z.enum(['mercury', 'brex', 'stripe', 'stripe_treasury', 'shopify', 'whop', 'coinbase', 'slash', 'rho', 'meow', 'ramp', 'plaid', 'demo', 'wallet']),
        credentials: z.record(z.string(), z.string()).default({}),
        displayName: z.string().optional(),
      }),
    );
    const credentials =
      input.provider === 'demo' ? { origin: core.demoOrigin(), ...input.credentials } : input.credentials;
    // createConnection has checked the credentials with the provider, so a wrong token is refused here
    const { id: connectionId } = await core.createConnection(ctx, { ...input, credentials });
    if (input.provider === 'demo') {
      res.status(201).json(await core.syncConnection(ctx, connectionId, { model: deps.model }));
      return;
    }
    // A bank's first pull can be months of history, each line categorized: far too long to hold a click for.
    // Answer now and leave it to a job; a failure is recorded on the connection, which then shows as needing attention.
    await deps.jobs!.sync({ companyId: ctx.companyId, connectionId, reason: 'First sync' });
    res.status(201).json({ connectionId, newTransactions: 0, posted: [], queued: [], needsInput: [], syncing: true });
  });
  r.post('/connections/sync', syncAllLimit, async (req, res) => {
    res.json(await core.syncAllConnections(ctxOf(req), { model: deps.model }));
  });
  r.post('/connections/:id/sync', heavyLimit, async (req, res) => {
    res.json(await core.syncConnection(ctxOf(req), id(req), { model: deps.model }));
  });
  /** Sync ledger, for a crypto wallet: read every transaction again from Awaken in batches and book what changed. */
  r.post('/connections/:id/ledger-sync', heavyLimit, async (req, res) => {
    res.json(await core.syncConnection(ctxOf(req), id(req), { model: deps.model, resyncLedger: true }));
  });
  // ------------------------------------------------------------ crypto booked from Awaken's ledger
  r.get('/crypto/accounts', async (req, res) => {
    res.json(await core.listCryptoAccounts(ctxOf(req)));
  });
  /** Where one of Awaken's accounts goes in this chart: every transaction that uses it is booked (again) to match. */
  r.patch('/crypto/accounts/:id', requireSession, async (req, res) => {
    const to = body(
      req,
      z.discriminatedUnion('target', [
        z.object({ target: z.literal('wallet') }),
        z.object({ target: z.literal('account'), accountId: z.string().uuid() }),
        z.object({ target: z.null() }),
      ]),
    );
    // others to map to the same place with it
    const { also } = body(req, z.object({ also: z.array(z.string().uuid()).max(50).default([]) }));
    res.json(await core.mapCryptoAccount(ctxOf(req), id(req), to, also));
  });
  r.get('/crypto/transactions', async (req, res) => {
    const q = z
      .object({ status: z.enum(['booked', 'needs_mapping', 'closed', 'excluded', 'unbalanced']).optional(), limit: z.coerce.number().int().min(1).max(500).optional() })
      .parse(req.query);
    res.json(await core.listCryptoTransactions(ctxOf(req), q));
  });
  r.get('/crypto/transactions/:id', async (req, res) => {
    res.json(await core.getCryptoTransaction(ctxOf(req), id(req)));
  });
  /** What crypto sent or received was for: only that side of it is booked again. */
  r.patch('/crypto/transactions/:id', async (req, res) => {
    const { accountId } = body(req, z.object({ accountId: z.string().uuid().nullable() }));
    res.json(await core.categorizeCrypto(ctxOf(req), id(req), accountId));
  });
  /** Two transactions that are one move between the company's own wallets or chains. Booked again once recalculated. */
  r.post('/crypto/links', heavyLimit, async (req, res) => {
    const { transactionIds } = body(req, z.object({ transactionIds: z.tuple([z.string().uuid(), z.string().uuid()]) }));
    const ctx = ctxOf(req);
    const linked = await core.linkCrypto(ctx, transactionIds);
    await deps.jobs?.recalculated({ companyId: ctx.companyId });
    res.status(201).json(linked);
  });
  r.delete('/crypto/links/:id', heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    const unlinked = await core.unlinkCrypto(ctx, id(req));
    await deps.jobs?.recalculated({ companyId: ctx.companyId });
    res.json(unlinked);
  });
  /** Crypto at fair value: what the wallets gained or lost since their lines came in, proposed as one entry to approve. */
  r.post('/crypto/revaluation', async (req, res) => {
    const input = body(req, z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).default({}));
    const made = await core.proposeDigitalAssetRevaluation(ctxOf(req), input);
    res.status(made.proposal ? 201 : 200).json(made);
  });
  r.patch('/connections/:id', requireSession, async (req, res) => {
    const { displayName } = body(req, z.object({ displayName: z.string().min(1).max(80) }));
    res.json(await core.renameConnection(ctxOf(req), id(req), displayName));
  });
  /** Rename an account a connection brings in, and the ledger account it posts to. */
  r.patch('/source-accounts/:id', requireSession, async (req, res) => {
    const { name } = body(req, z.object({ name: z.string().min(1).max(80) }));
    res.json(await core.renameSourceAccount(ctxOf(req), id(req), name));
  });
  r.delete('/connections/:id', requireSession, async (req, res) => {
    await core.disconnect(ctxOf(req), id(req));
    res.status(204).end();
  });
  /** Deleting a crypto wallet: what it would reverse and remove, then doing exactly that. */
  r.get('/connections/:id/deletion', requireSession, async (req, res) => {
    res.json(await core.previewWalletDeletion(ctxOf(req), id(req)));
  });
  r.post('/connections/:id/deletion', requireSession, heavyLimit, async (req, res) => {
    const { revision } = body(req, z.object({ revision: z.string().min(1).max(100) }));
    const { deleted, storageKeys } = await core.deleteWallet(ctxOf(req), id(req), revision);
    await Promise.all(storageKeys.map((key) => deps.files?.delete(key).catch(() => undefined)));
    res.json(deleted);
  });
  /** A short-lived token that opens Plaid Link in the browser; for a connection, Link repairs that login. */
  r.post('/plaid/link-token', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    core.requireHumanAdmin(ctx);
    const { connectionId } = body(req, z.object({ connectionId: uuid.optional() }));
    await (connectionId ? core.requireCoveredConnection(ctx.db, connectionId) : core.requireRoomForConnection(ctx));
    const accessToken = connectionId ? await core.plaidAccessToken(ctx, connectionId) : undefined;
    res.json({ linkToken: await plaidLinkToken(ctx.userId!, accessToken) });
  });
  /**
   * Plaid Link for the phone app, hosted by Plaid and opened in an in-app browser. It returns to the app's own
   * address when done; the app then asks for the result, which carries the public token to connect with.
   */
  r.post('/plaid/hosted-link', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    core.requireHumanAdmin(ctx);
    const { connectionId, redirectUri } = body(
      req,
      z.object({
        connectionId: uuid.optional(),
        // only back into the app: its own scheme, or Expo's while developing
        redirectUri: z.string().max(300).regex(/^(florin|ducat|exp|exps):\/\/[^\s]*$/, 'Not an address in the app.'),
      }),
    );
    await (connectionId ? core.requireCoveredConnection(ctx.db, connectionId) : core.requireRoomForConnection(ctx));
    const accessToken = connectionId ? await core.plaidAccessToken(ctx, connectionId) : undefined;
    res.json(await plaidHostedLink(ctx.userId!, redirectUri, accessToken));
  });
  r.post('/plaid/hosted-link/result', requireSession, async (req, res) => {
    core.requireHumanAdmin(ctxOf(req));
    const { linkToken } = body(req, z.object({ linkToken: z.string().min(10).max(300) }));
    res.json(await plaidHostedResult(linkToken));
  });
  /**
   * Connect a connection again without losing anything it brought in: a new key, checked with the provider
   * first, or (for Plaid, after Link's update mode) no key at all. Then it syncs.
   */
  r.post('/connections/:id/reconnect', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const { credentials } = body(req, z.object({ credentials: z.record(z.string(), z.string()).nullish() }));
    const connection = await core.reconnectConnection(ctx, id(req), credentials && Object.keys(credentials).length ? credentials : null);
    await deps.jobs!.sync({ companyId: ctx.companyId, connectionId: connection.id, reason: 'Reconnected' });
    res.json(connection);
  });
  r.post('/import/csv', heavyLimit, async (req, res) => {
    const input = body(
      req,
      z
        .object({
          accountName: z.string().min(1),
          kind: z.enum(['checking', 'savings', 'credit_card']).optional(),
          csv: z.string().min(1).max(6_000_000).optional(),
          fileData: z.string().min(1).max(8_000_000).optional(),
          mediaType: z.enum(['application/pdf', 'text/csv', 'text/plain']).optional(),
          fileName: z.string().max(260).optional(),
        })
        .refine((v) => !!(v.csv || v.fileData), { message: 'Either csv text or fileData is required.' }),
    );
    res.status(201).json(await core.importCsv(ctxOf(req), input, { model: deps.model, parser: deps.parseTransactions }));
  });
  /** Re-run the categorizer over whatever is still waiting. */
  r.post('/categorize', heavyLimit, async (req, res) => {
    const ctx = ctxOf(req);
    const result = await core.recategorizeWaiting(ctx, { model: deps.model });
    const [withSuggestion] = await ctx.db.query<{ n: number }>(
      `select count(*) as n from source_transactions
        where company_id = $1 and status = 'needs_review' and suggestion is not null`,
      [ctx.companyId],
    );
    res.json({ ...result, suggested: Number(withSuggestion?.n ?? 0), modelConfigured: await core.modelAvailable(deps.model, ctx.companyId) });
  });

  // ------------------------------------------------------------ live events
  r.get('/events', async (req, res) => {
    const ctx = ctxOf(req);
    core.requireRead(ctx);
    const after = int(req.query.after);
    if (after === undefined) {
      res.json({ latest: await core.latestEventId(ctx.db, ctx.companyId), events: [] });
      return;
    }
    const events = await core.listEvents(ctx.db, ctx.companyId, after);
    res.json({ latest: events.at(-1)?.id ?? after, events });
  });
  r.get('/events/stream', async (req: Request, res: Response) => {
    const ctx = ctxOf(req);
    core.requireRead(ctx);
    const tokenId = req.auth!.tokenId;
    /** Whether the person still belongs here and still holds the key they connected with. */
    const stillAllowed = async (): Promise<boolean> => {
      // customer service keeps the stream only while the company still allows it and they are still staff
      const [row] = await ctx.db.query(
        ctx.support
          ? `select 1 from access_tokens t join users u on u.id = t.user_id and u.is_superuser
               join companies c on c.id = $2 and c.support_access
              where t.id = $1 and t.revoked_at is null and (t.expires_at is null or t.expires_at > now())`
          : `select 1 from access_tokens t join memberships m on m.user_id = t.user_id and m.company_id = $2
              where t.id = $1 and t.revoked_at is null and (t.expires_at is null or t.expires_at > now())`,
        [tokenId, ctx.companyId],
      );
      return Boolean(row);
    };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const last = int(req.headers['last-event-id']) ?? (await core.latestEventId(ctx.db, ctx.companyId));
    res.write(`: connected\n\n`);
    const stop = subscribe(ctx.db, ctx.companyId, {
      last,
      send: (e) => res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`),
      // each keep-alive also checks the stream is still theirs: a removed member or a signed-out session stops here
      keepAlive: () => {
        stillAllowed()
          .then((ok) => {
            if (ok) res.write(`: keep-alive\n\n`);
            else {
              stop();
              res.end();
            }
          })
          .catch(() => res.write(`: keep-alive\n\n`));
      },
    });
    req.on('close', stop);
  });

  // ------------------------------------------------------------ agent access (MCP tokens)
  r.get('/tokens', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    res.json({
      mcpUrl: deps.mcpUrl ?? `${deps.apiUrl}/mcp`,
      tokens: await core.listApiTokens(ctx.db, ctx.userId!, ctx.companyId),
    });
  });
  r.post('/tokens', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(
      req,
      z.object({
        name: z.string().min(1).max(80),
        scopes: z.array(z.enum(['ledger:read', 'ledger:propose', 'ledger:post'])).min(1),
      }),
    );
    if (input.scopes.includes('ledger:post') && ctx.role !== 'owner') {
      throw new core.FlorinError('forbidden', 'Only an owner can create a token that posts to the ledger.');
    }
    if (input.scopes.includes('ledger:propose') && ctx.role === 'viewer') {
      throw new core.FlorinError('forbidden', 'A viewer can only create read-only tokens.');
    }
    const issued = await core.issueToken(ctx.db, {
      userId: ctx.userId!,
      kind: 'api_token',
      companyId: ctx.companyId,
      scopes: input.scopes,
      name: input.name,
      clientName: input.name,
    });
    await core.audit(ctx, 'token.created', 'token', issued.id, { name: input.name, scopes: input.scopes });
    res.status(201).json({ id: issued.id, token: issued.token, mcpUrl: deps.mcpUrl ?? `${deps.apiUrl}/mcp` });
  });
  r.delete('/tokens/:id', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    await core.revokeToken(ctx.db, ctx.userId!, id(req));
    await core.audit(ctx, 'token.revoked', 'token', id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ files on a transaction
  // a receipt or invoice, sent as the request body with its name in X-File-Name
  r.post('/transactions/:id/files', heavyLimit, rawBody(MAX_ATTACHMENT), async (req, res) => {
    const store = deps.files ?? noStore();
    const ctx = ctxOf(req);
    const transactionId = id(req);
    // checked before anything is stored
    await core.listAttachments(ctx, transactionId);
    core.requirePropose(ctx);
    const file = incoming(req, () => true, 'attached');
    res.status(201).json(await attachToTransaction(store, ctx, transactionId, file));
  });
  r.get('/transactions/:id/files', async (req, res) => {
    res.json(await core.listAttachments(ctxOf(req), id(req)));
  });
  r.get('/files/:id', async (req, res) => {
    const file = await core.getAttachment(ctxOf(req), id(req));
    if (!deps.files) noStore();
    await sendStored(res, deps.files!, file, { inline: opensInline(file.contentType) });
  });
  r.delete('/files/:id', async (req, res) => {
    const key = await core.removeAttachment(ctxOf(req), id(req));
    await deps.files?.delete(key).catch(() => undefined);
    res.status(204).end();
  });

  // ------------------------------------------------------------ iMessage
  // links whose number has been asked for since this server started: asking is a call to the phone line's service
  const askedTextTo = new Set<string>();
  r.get('/messaging', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const links = await core.listLinks(ctx);
    // the iMessage phone: a Telegram chat has no number to text
    const linked = links.find((l) => l.status === 'linked' && l.provider === 'photon');
    // the number this person texts: the line's own, or the one their phone was given on a shared line
    let textTo = linked?.settings.textTo ?? deps.messaging.lineNumber;
    // a phone linked on a shared line before its number was kept: ask once more and keep it this time
    if (!textTo && linked?.handle && !askedTextTo.has(linked.id)) {
      askedTextTo.add(linked.id);
      textTo = await deps.messaging.assign(linked.handle).catch(() => null);
      if (textTo) {
        await core.setLinkTextTo(ctx, linked.id, textTo);
        linked.settings = { ...linked.settings, textTo };
      }
    }
    const telegram = deps.messaging.telegram?.configured
      ? { configured: true, username: await deps.messaging.telegram.username() }
      : { configured: false, username: null };
    res.json({ configured: deps.messaging.configured, lineNumber: deps.messaging.lineNumber, textTo, telegram, links });
  });
  r.post('/messaging/link', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const { handle, channel, timeZone } = body(
      req,
      z.object({
        handle: z.string().min(3).max(120).optional(), channel: z.enum(['imessage', 'telegram']).default('imessage'),
        timeZone: z.string().max(64).refine(core.isTimeZone, 'Unknown time zone.').optional(),
      }),
    );
    if (channel === 'telegram') {
      // a link to the bot that hands it the code, so linking is one tap in Telegram
      const link = await core.createLink(ctx, 'telegram');
      const username = deps.messaging.telegram?.configured ? await deps.messaging.telegram.username() : null;
      res.status(201).json({ ...link, textTo: username ? `@${username}` : null, openUrl: username ? `https://t.me/${username}?start=${link.linkCode}` : null });
      return;
    }
    const pending = await core.createLink(ctx);
    const link = timeZone ? await core.updateLinkSettings(ctx, pending.id, { timeZone }) : pending;
    // on a shared line every phone gets its own number to text
    const assigned = handle ? await deps.messaging.assign(handle.trim()) : null;
    // kept with the link, so the number can still be shown once the phone is linked
    if (assigned) await core.setLinkTextTo(ctx, link.id, assigned);
    res.status(201).json({
      ...link,
      settings: assigned ? { ...link.settings, textTo: assigned } : link.settings,
      textTo: assigned ?? deps.messaging.lineNumber,
    });
  });
  r.patch('/messaging/:id', requireSession, async (req, res) => {
    const patch = body(
      req,
      z.object({
        paused: z.boolean().optional(),
        replyLength: z.enum(['brief', 'standard', 'detailed']).optional(),
        recap: z.enum(['off', 'daily', 'weekly']).optional(),
        insights: z.boolean().optional(),
        watches: z.array(z.object({
          merchant: z.string().trim().min(1).max(64).regex(/^[^\r\n]+$/),
          amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
          month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
        })).max(12).optional(),
        quietStart: z.number().int().min(0).max(23).optional(),
        quietEnd: z.number().int().min(0).max(23).optional(),
        // the zone the quiet hours are in; the browser sends its own
        timeZone: z.string().max(64).refine(core.isTimeZone, 'Unknown time zone.').optional(),
      }),
    );
    res.json(await core.updateLinkSettings(ctxOf(req), id(req), patch));
  });
  r.delete('/messaging/:id', requireSession, async (req, res) => {
    await core.revokeLink(ctxOf(req), id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ schedules
  r.get('/schedules', async (req, res) => {
    res.json({ schedules: await core.listSchedules(ctxOf(req)) });
  });
  r.post('/schedules', async (req, res) => {
    const input = body(
      req,
      z.object({
        name: z.string().min(1).max(120),
        prompt: z.string().min(1).max(4000),
        cron: z.string().min(1).max(100),
        timeZone: z.string().max(100).nullable().optional(),
        channel: z.enum(['auto', 'imessage', 'telegram', 'none']).optional(),
        enabled: z.boolean().optional(),
      }),
    );
    res.status(201).json(await core.createSchedule(ctxOf(req), input));
  });
  r.patch('/schedules/:id', async (req, res) => {
    const input = body(
      req,
      z.object({
        name: z.string().min(1).max(120).optional(),
        prompt: z.string().min(1).max(4000).optional(),
        cron: z.string().min(1).max(100).optional(),
        timeZone: z.string().max(100).optional(),
        channel: z.enum(['auto', 'imessage', 'telegram', 'none']).optional(),
        enabled: z.boolean().optional(),
      }),
    );
    res.json(await core.updateSchedule(ctxOf(req), id(req), input));
  });
  r.delete('/schedules/:id', async (req, res) => {
    await core.deleteSchedule(ctxOf(req), id(req));
    res.status(204).end();
  });
  r.get('/schedules/:id/runs', async (req, res) => {
    const limit = req.query.limit ? Number(req.query.limit) : 20;
    res.json({ runs: await core.listScheduleRuns(ctxOf(req), id(req), Number.isFinite(limit) ? limit : 20) });
  });

  // ------------------------------------------------------------ ask
  r.post('/ask', askLimit, async (req, res) => {
    const input = body(
      req,
      z.object({
        question: z.string().min(1).max(4000),
        history: z
          .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(64_000).transform((s) => s.slice(0, 8000)) }))
          .max(20)
          .optional(),
        /** text: the reply as a text message would get it; markdown (the default) for an app. */
        style: z.enum(['text', 'markdown']).optional(),
      }),
    );
    const ctx = ctxOf(req);
    if (!deps.ask || !(await canAsk(deps.ask, ctx.companyId))) {
      res.json({ answer: null, configured: false });
      return;
    }
    try {
      const answer = await deps.ask(ctx, input.question, {
        history: input.history,
        style: input.style ?? 'markdown',
        extraTools: ownerActionTools(ctx, input.question),
      });
      res.json({ answer, configured: true });
    } catch (err) {
      if (err instanceof core.FlorinError) throw err;
      console.error(err);
      res.status(502).json({ error: { code: 'model_unavailable', message: describeError(err) } });
    }
  });

  return r;
}
