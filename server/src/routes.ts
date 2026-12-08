import { Router, type Request, type Response } from 'express';
import * as core from '@florin/core';
import { z } from 'zod';
import { body, bool, companyContext, ctxOf, type Deps, int, requireSession, str } from './http';
import { describeError } from './model';
import { plaidLinkToken, providerInfo } from './providers';

const uuid = z.string().uuid();
const cents = z.number().int();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const categorize = z.object({
  accountId: uuid.optional(),
  splits: z.array(z.object({ accountId: uuid, amount: cents.positive(), memo: z.string().nullish() })).optional(),
  contactName: z.string().nullish(),
  memo: z.string().nullish(),
  tags: z.array(z.string()).optional(),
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
  const id = (req: Request, name = 'id'): string => String(req.params[name]);

  // ------------------------------------------------------------ company
  const companyView = async (ctx: core.Ctx) => {
    const [company, counts] = await Promise.all([core.getCompany(ctx), core.reviewCounts(ctx)]);
    const openProposals = (await core.listProposals(ctx, { status: 'open', limit: 300 })).length;
    return {
      ...company,
      role: ctx.role,
      counts: { ...counts, openProposals },
      // what this server is set up to do, so the apps can say so before someone tries
      features: { claude: !!deps.model, ask: !!deps.ask, messaging: deps.messaging.configured },
    };
  };
  r.get('/company', async (req, res) => {
    res.json(await companyView(ctxOf(req)));
  });
  r.patch('/company', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    await core.updateCompany(
      ctx,
      body(
        req,
        z.object({
          name: z.string().min(1).optional(),
          postingPolicy: z.enum(['review_all', 'auto_confident', 'auto_all']).optional(),
          fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
          settings: z
            .object({
              alertThreshold: cents.nonnegative().optional(),
              lowBalance: cents.nonnegative().optional(),
              messageApprovalLimit: cents.nonnegative().optional(),
            })
            .optional(),
        }),
      ),
    );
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
        text: str(req.query.text),
        from: str(req.query.from),
        to: str(req.query.to),
        sourceAccountId: str(req.query.sourceAccountId),
        limit: int(req.query.limit),
        offset: int(req.query.offset),
      }),
    );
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
    res.json({ ...txn, similar: await core.suggestForSimilar(ctx, txn.id) });
  });
  /** Put many waiting transactions in one category. */
  r.post('/transactions/categorize-many', async (req, res) => {
    const ctx = ctxOf(req);
    const { ids, accountId } = body(req, z.object({ ids: z.array(uuid).min(1).max(500), accountId: uuid }));
    const posted: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    for (const txnId of ids) {
      try {
        await core.categorizeTransaction(ctx, txnId, { accountId, explanation: `Categorized by ${ctx.actor.label}` });
        posted.push(txnId);
      } catch (err) {
        if (!(err instanceof core.FlorinError)) throw err;
        skipped.push({ id: txnId, reason: err.message });
      }
    }
    res.json({ posted, skipped });
  });
  r.post('/transactions/:id/recategorize', async (req, res) => {
    const ctx = ctxOf(req);
    res.json(
      await core.recategorizeTransaction(ctx, id(req), {
        ...body(req, categorize),
        explanation: `Recategorized by ${ctx.actor.label}`,
      }),
    );
  });
  r.post('/transactions/:id/exclude', async (req, res) => {
    const { reason } = body(req, z.object({ reason: z.string().default('') }));
    res.json(await core.excludeTransaction(ctxOf(req), id(req), reason));
  });
  r.post('/transactions/:id/restore', async (req, res) => {
    res.json(await core.restoreTransaction(ctxOf(req), id(req)));
  });
  /** Accept the current suggestion for many transactions at once. */
  r.post('/transactions/accept-suggestions', async (req, res) => {
    const ctx = ctxOf(req);
    const { ids } = body(req, z.object({ ids: z.array(uuid).min(1).max(500) }));
    const accepted: string[] = [];
    const skipped: { id: string; reason: string }[] = [];
    /** Set when one category suggestion was accepted, so the caller can offer an undo. */
    let entryId: string | null = null;
    for (const txnId of ids) {
      try {
        const txn = await core.getTransaction(ctx, txnId);
        const s = txn.suggestion;
        if (txn.status !== 'needs_review' || !s) {
          skipped.push({ id: txnId, reason: 'No suggestion to accept.' });
        } else if (s.method === 'transfer' && s.counterpartTransactionId) {
          await core.matchTransfer(ctx, txnId, s.counterpartTransactionId);
          accepted.push(txnId, s.counterpartTransactionId);
        } else if (s.accountId) {
          const posted = await core.categorizeTransaction(ctx, txnId, {
            accountId: s.accountId,
            contactName: s.contactName ?? null,
            explanation: `Suggested by ${s.method} (${s.reason}), accepted by ${ctx.actor.label}`,
          });
          entryId = posted.entryId ?? null;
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
    const transactions = [];
    for (const row of linked) transactions.push(await core.getTransaction(ctx, row.id));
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
  r.post('/change-sets/approve', async (req, res) => {
    const { changeSet } = body(req, z.object({ changeSet: z.string().min(1) }));
    res.json(await core.approveChangeSet(ctxOf(req), changeSet));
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
    res.json(
      await core.profitAndLoss(ctxOf(req), {
        from: str(req.query.from) ?? `${today().slice(0, 4)}-01-01`,
        to: str(req.query.to) ?? today(),
        byMonth: bool(req.query.byMonth),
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

  // ------------------------------------------------------------ periods and close
  r.get('/periods', async (req, res) => {
    res.json(await core.listPeriods(ctxOf(req)));
  });
  r.post('/periods/:month', requireSession, async (req, res) => {
    const { status } = body(req, z.object({ status: z.enum(['open', 'soft_closed', 'locked']) }));
    res.json(await core.setPeriodStatus(ctxOf(req), id(req, 'month'), status));
  });
  r.get('/close/:month', async (req, res) => {
    res.json(await core.closeStatus(ctxOf(req), id(req, 'month')));
  });

  // ------------------------------------------------------------ connections
  r.get('/connections', async (req, res) => {
    const ctx = ctxOf(req);
    res.json({
      providers: core.availableProviders(),
      providerInfo: providerInfo(),
      connections: await core.listConnections(ctx),
      balances: await core.balanceCheck(ctx),
    });
  });
  r.post('/connections', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const input = body(
      req,
      z.object({
        provider: z.enum(['mercury', 'brex', 'stripe', 'plaid', 'demo']),
        credentials: z.record(z.string(), z.string()).default({}),
        displayName: z.string().optional(),
      }),
    );
    const credentials =
      input.provider === 'demo' ? { origin: core.demoOrigin(), ...input.credentials } : input.credentials;
    const { id: connectionId } = await core.createConnection(ctx, { ...input, credentials });
    const outcome = await core.syncConnection(ctx, connectionId, { model: deps.model });
    res.status(201).json(outcome);
  });
  r.post('/connections/:id/sync', async (req, res) => {
    res.json(await core.syncConnection(ctxOf(req), id(req), { model: deps.model }));
  });
  r.delete('/connections/:id', requireSession, async (req, res) => {
    await core.disconnect(ctxOf(req), id(req));
    res.status(204).end();
  });
  /** A short-lived token that opens Plaid Link in the browser. */
  r.post('/plaid/link-token', requireSession, async (req, res) => {
    core.requireHumanAdmin(ctxOf(req));
    res.json({ linkToken: await plaidLinkToken(ctxOf(req).userId!) });
  });
  r.post('/import/csv', async (req, res) => {
    const input = body(
      req,
      z.object({
        accountName: z.string().min(1),
        kind: z.enum(['checking', 'savings', 'credit_card']).optional(),
        csv: z.string().min(1),
      }),
    );
    res.status(201).json(await core.importCsv(ctxOf(req), input, { model: deps.model }));
  });
  /** Re-run the categorizer over whatever is still waiting. */
  r.post('/categorize', async (req, res) => {
    const ctx = ctxOf(req);
    const result = await core.recategorizeWaiting(ctx, { model: deps.model });
    const [withSuggestion] = await ctx.db.query<{ n: number }>(
      `select count(*) as n from source_transactions
        where company_id = $1 and status = 'needs_review' and suggestion is not null`,
      [ctx.companyId],
    );
    res.json({ ...result, suggested: Number(withSuggestion?.n ?? 0), modelConfigured: !!deps.model });
  });

  // ------------------------------------------------------------ live events
  r.get('/events', async (req, res) => {
    const ctx = ctxOf(req);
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
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let last = int(req.headers['last-event-id']) ?? (await core.latestEventId(ctx.db, ctx.companyId));
    res.write(`: connected\n\n`);
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const events = await core.listEvents(ctx.db, ctx.companyId, last);
        for (const e of events) {
          res.write(`id: ${e.id}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
          last = e.id;
        }
        if (events.length === 0) res.write(`: keep-alive\n\n`);
      } catch {
        // the next tick retries
      } finally {
        busy = false;
      }
    }, 1500);
    req.on('close', () => clearInterval(timer));
  });

  // ------------------------------------------------------------ agent access (MCP tokens)
  r.get('/tokens', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    res.json({
      mcpUrl: `${deps.apiUrl}/mcp`,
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
    const issued = await core.issueToken(ctx.db, {
      userId: ctx.userId!,
      kind: 'api_token',
      companyId: ctx.companyId,
      scopes: input.scopes,
      name: input.name,
      clientName: input.name,
    });
    await core.audit(ctx, 'token.created', 'token', issued.id, { name: input.name, scopes: input.scopes });
    res.status(201).json({ id: issued.id, token: issued.token, mcpUrl: `${deps.apiUrl}/mcp` });
  });
  r.delete('/tokens/:id', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    await core.revokeToken(ctx.db, ctx.userId!, id(req));
    await core.audit(ctx, 'token.revoked', 'token', id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ iMessage
  r.get('/messaging', requireSession, async (req, res) => {
    res.json({
      configured: deps.messaging.configured,
      lineNumber: deps.messaging.lineNumber,
      links: await core.listLinks(ctxOf(req)),
    });
  });
  r.post('/messaging/link', requireSession, async (req, res) => {
    const ctx = ctxOf(req);
    const { handle } = body(req, z.object({ handle: z.string().min(3).max(120).optional() }));
    const link = await core.createLink(ctx);
    // on a shared line every phone gets its own number to text
    const assigned = handle ? await deps.messaging.assign(handle.trim(), `assign-${link.id}`) : null;
    res.status(201).json({ ...link, textTo: assigned ?? deps.messaging.lineNumber });
  });
  r.patch('/messaging/:id', requireSession, async (req, res) => {
    const patch = body(
      req,
      z.object({
        paused: z.boolean().optional(),
        quietStart: z.number().int().min(0).max(23).optional(),
        quietEnd: z.number().int().min(0).max(23).optional(),
        // the zone the quiet hours are in; the browser sends its own
        timeZone: z.string().max(64).refine(core.isTimeZone, 'Unknown time zone.').optional(),
        minAmount: cents.nonnegative().optional(),
        mutedMerchants: z.array(z.string()).optional(),
      }),
    );
    res.json(await core.updateLinkSettings(ctxOf(req), id(req), patch));
  });
  r.delete('/messaging/:id', requireSession, async (req, res) => {
    await core.revokeLink(ctxOf(req), id(req));
    res.status(204).end();
  });

  // ------------------------------------------------------------ ask
  r.post('/ask', async (req, res) => {
    const input = body(
      req,
      z.object({
        question: z.string().min(1).max(4000),
        history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })).max(20).optional(),
      }),
    );
    if (!deps.ask) {
      res.json({ answer: null, configured: false });
      return;
    }
    try {
      const answer = await deps.ask(ctxOf(req), input.question, { history: input.history, style: 'markdown' });
      res.json({ answer, configured: true });
    } catch (err) {
      if (err instanceof core.FlorinError) throw err;
      console.error(err);
      res.status(502).json({ error: { code: 'model_unavailable', message: describeError(err) } });
    }
  });

  return r;
}
