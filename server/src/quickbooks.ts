import { isDeepStrictEqual } from 'node:util';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import * as core from '@florin/core';
import { body, ctxOf, rateLimit, requireSession, type Deps } from './http';
import { describeError } from './model';
import { migrationConnectedMessage, migrationMessage } from './slack';
import { connection, connectUrl, disconnectQuickBooks, finishConnection, scanOnline } from './providers/quickbooks';

export function quickBooksCallback(deps: Deps): RequestHandler {
  return async (req, res) => {
    const state = z.string().regex(/^[a-f0-9]{64}$/).parse(req.query.state);
    const [saved] = await deps.db.query<{ company_id: string }>(
      `delete from quickbooks_oauth_states where state_hash=$1 and session_id=$2 and expires_at>now() returning company_id`,
      [core.qbDigest(state), req.auth!.tokenId],
    );
    if (!saved) return core.fail('forbidden', 'Invalid or expired QuickBooks sign-in. Start again from Transactions.');
    const ctx = await core.ctxFromToken(deps.db, req.auth!, saved.company_id, 'web');
    core.requireQbUser(ctx);
    const url = `${deps.webUrl}/c/${ctx.companyId}/transactions/quickbooks`;
    res.set('Referrer-Policy', 'no-referrer');
    if (req.query.error) return res.redirect(url + '?connection=cancelled');
    const realm = z.string().regex(/^\d{1,32}$/).parse(req.query.realmId);
    const code = z.string().min(1).max(4096).parse(req.query.code);
    try {
      await finishConnection(deps, ctx, realm, code);
      await tellTeamConnected(deps, ctx);
      res.redirect(url + '?connection=connected');
    } catch {
      res.redirect(url + '?connection=failed');
    }
  };
}

const uuid = z.string().uuid();
const named = z.object({ name: z.string().min(1).max(1000), id: uuid });
const mapping = z.object({
  bank: z.string().min(1).max(1000), sourceAccountId: uuid, categories: z.array(named).max(1000),
  tracking: z.array(named.extend({ kind: z.enum(['class', 'department']) })).max(1000),
});
const selection = z.object({
  mapping, batch: uuid,
  decisions: z.array(z.object({
    key: z.string().min(1).max(300), transactionId: uuid, action: z.enum(['apply', 'keep']),
    usePayee: z.boolean(), useMemo: z.boolean(), revision: z.string().length(64),
  })).min(1).max(100),
});

/** A company that asked the team for help has now connected QuickBooks: the team can start. */
async function tellTeamConnected(deps: Deps, ctx: core.Ctx): Promise<void> {
  if (!deps.slack || !(await core.migrationRequest(ctx))) return;
  const linked = await connection(ctx);
  const [company] = await deps.db.query<{ name: string }>(`select name from companies where id = $1`, [ctx.companyId]);
  if (!linked || !company) return;
  const m = migrationConnectedMessage({ id: ctx.companyId, name: company.name }, linked, deps.webUrl);
  await deps.slack.bot.post(deps.slack.migrations, m.text, m.blocks);
}

/** Apply one approved batch, after reading the days it covers from QuickBooks Online again. */
async function applyBatch(deps: Deps, ctx: core.Ctx, id: string, input: core.QbBatch): Promise<core.QbRun> {
  const run = await core.quickBooksRun(ctx, id);
  if (run.source.online && !run.receipt) {
    const keys = new Set(input.decisions.map(d => d.key));
    const byKey = (rows: core.QbRow[]) => rows.filter(row => keys.has(row.key)).sort((a, b) => a.key.localeCompare(b.key));
    const approved = byKey(run.source.rows);
    const days = approved.map(row => row.date).sort();
    if (!days.length) core.fail('conflict', 'This match is no longer eligible.');
    const latest = await scanOnline(deps, ctx, { ...run.source.online, from: days[0]!, to: days.at(-1)! });
    if (!isDeepStrictEqual(JSON.parse(JSON.stringify(byKey(latest.rows))), approved)) {
      core.fail('conflict', 'QuickBooks changed since this preview. Start a new scan.');
    }
  }
  return core.applyQuickBooks(ctx, run.id, input.batch, input.mapping, input.decisions);
}

/** What the MCP import tools need from the server: QuickBooks Online and the model. */
export function quickBooksTools(deps: Deps): NonNullable<core.ToolEnv['quickBooks']> {
  return {
    status: async ctx => ({ configured: !!deps.quickBooks, connection: await connection(ctx) }),
    scan: async (ctx, from, to) => {
      const linked = await connection(ctx);
      if (!linked) return core.fail('conflict', 'Connect QuickBooks Online first, in Ducat under Transactions, Import from QuickBooks.');
      return core.stageQuickBooks(ctx, await scanOnline(deps, ctx, { connectionId: linked.id, from, to }));
    },
    apply: (ctx, id, batch) => applyBatch(deps, ctx, id, batch),
    match: deps.matchCategories ? request => deps.matchCategories!(request).catch(err => {
      console.error('category matching failed', describeError(err));
      return null;
    }) : null,
  };
}

export function quickBooksRoutes(deps: Deps) {
  const r = Router();
  const limit = rateLimit(20, 60_000, req => req.auth!.user.id);
  // a long history goes in, and comes back out, a hundred matches at a time
  const batches = rateLimit(120, 60_000, req => req.auth!.user.id);
  r.use(requireSession, (req, _res, next) => {
    core.requireQbUser(ctxOf(req));
    next();
  });
  r.get('/', async (req, res) => {
    const ctx = ctxOf(req);
    res.json({
      configured: !!deps.quickBooks, connection: await connection(ctx), ...await core.quickBooksHistory(ctx),
      help: await core.migrationRequest(ctx),
    });
  });
  /** Asks the Ducat team to do the import. The team hears about it in Slack. */
  r.post('/help', limit, async (req, res) => {
    const { note } = body(req, z.object({ note: z.string().max(2000).nullish() }));
    const request = await core.requestMigration(ctxOf(req), note ?? null);
    if (deps.slack) {
      const m = migrationMessage(request, deps.webUrl);
      await deps.slack.bot.post(deps.slack.migrations, m.text, m.blocks);
    }
    res.status(201).json({ id: request.id, created: request.created, note: request.note });
  });
  r.post('/connect', limit, async (req, res) => {
    res.json({ url: await connectUrl(deps, ctxOf(req), req.auth!.tokenId) });
  });
  r.delete('/connection', limit, async (req, res) => {
    await disconnectQuickBooks(deps, ctxOf(req));
    res.sendStatus(204);
  });
  r.post('/runs', limit, async (req, res) => {
    const input = body(req, z.union([
      z.object({ label: z.string().trim().min(1).max(250), csv: z.string().min(1).max(3_000_000) }),
      z.object({ connectionId: uuid, from: z.iso.date(), to: z.iso.date() }),
    ]));
    const ctx = ctxOf(req);
    const source = 'csv' in input ? core.quickBooksExport(input.csv, input.label) : await scanOnline(deps, ctx, input);
    res.status(201).json(await core.stageQuickBooks(ctx, source));
  });
  r.get('/runs/:id', async (req, res) => {
    res.json(await core.quickBooksRun(ctxOf(req), uuid.parse(req.params.id)));
  });
  r.post('/runs/:id/preview', batches, async (req, res) => {
    res.json(await core.previewQuickBooks(ctxOf(req), uuid.parse(req.params.id), body(req, mapping)));
  });
  /** A first pass at the mapping, for the person to check. A model that is down is no reason to stop an import. */
  r.post('/runs/:id/suggest', limit, async (req, res) => {
    const ctx = ctxOf(req);
    const run = uuid.parse(req.params.id);
    const { categories } = body(req, z.object({ categories: z.array(z.string().min(1).max(1000)).max(1000) }));
    let failed = false;
    const ask: core.CategoryMatcher | null = deps.matchCategories ? request => deps.matchCategories!(request).catch(err => {
      console.error('category matching failed', describeError(err));
      failed = true;
      return null;
    }) : null;
    res.json({ ...await core.suggestQuickBooksMapping(ctx, run, categories, ask), failed });
  });
  r.post('/runs/:id/apply', batches, async (req, res) => {
    const ctx = ctxOf(req);
    res.json(await applyBatch(deps, ctx, uuid.parse(req.params.id), body(req, selection)));
  });
  r.post('/runs/:id/undo', batches, async (req, res) => {
    body(req, z.object({ confirm: z.literal(true) }));
    res.json(await core.undoQuickBooks(ctxOf(req), uuid.parse(req.params.id)));
  });
  return r;
}
