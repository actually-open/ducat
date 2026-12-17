import { type Request, type Response, Router } from 'express';
import { z } from 'zod';
import * as core from '@florin/core';
import { incoming, MAX_ATTACHMENT, noStore, opensInline, rawBody, sendStored, storeAndRecord } from './files';
import { body, ctxOf, type Deps, rateLimit, requireSession } from './http';

const uuid = z.string().uuid();
const money = z.number().int();

/** What core checks in full; here only that a JSON object came. */
const object = z.record(z.string(), z.unknown());

/**
 * Corporate tax returns, under /api/c/:companyId/taxes. Signed-in people only: an API token or an agent has the
 * read-only status and the two suggestion tools instead (core/tools.ts). Every change answers with the whole year,
 * so the page is never a step behind.
 */
export function taxRoutes(deps: Deps): Router {
  const r = Router({ mergeParams: true });
  r.use(requireSession);
  // nothing about a tax return is kept by a browser or a proxy
  r.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const year = (req: Request) => z.coerce.number().int().parse(req.params.year);
  const id = (req: Request) => uuid.parse(req.params.id);
  const done = async (req: Request, res: Response, change: (ctx: core.Ctx, year: number) => Promise<unknown>) => {
    const y = year(req);
    await change(ctxOf(req), y);
    res.json(await core.getTaxYear(ctxOf(req), y));
  };

  r.get('/', async (req, res) => void res.json(await core.getTaxYear(ctxOf(req))));
  r.get('/:year', async (req, res) => void res.json(await core.getTaxYear(ctxOf(req), year(req))));

  r.patch('/:year/details', (req, res) => done(req, res, (ctx, y) => core.saveTaxDetails(ctx, y, body(req, object) as core.TaxDetailsInput)));
  r.patch('/:year/answers', (req, res) => done(req, res, (ctx, y) => core.saveTaxAnswers(ctx, y, body(req, object) as core.TaxAnswersInput)));
  r.put('/:year/ein', (req, res) => done(req, res, (ctx, y) => core.setTaxEin(ctx, y, body(req, z.object({ ein: z.string().max(20) })).ein)));
  r.post('/:year/reveal', rateLimit(20, 60_000, (req) => req.auth?.user.id ?? null), async (req, res) => {
    const { ownerId } = body(req, z.object({ ownerId: uuid.optional() }));
    res.json({ taxId: await core.revealTaxId(ctxOf(req), year(req), ownerId) });
  });

  r.post('/:year/owners', (req, res) => done(req, res, (ctx, y) => core.saveTaxOwner(ctx, y, body(req, object) as core.TaxOwnerInput)));
  r.put('/:year/owners/:id', (req, res) => done(req, res, (ctx, y) => core.saveTaxOwner(ctx, y, body(req, object) as core.TaxOwnerInput, id(req))));
  r.delete('/:year/owners/:id', (req, res) => done(req, res, (ctx, y) => core.removeTaxOwner(ctx, y, id(req))));

  r.put('/:year/preparer', (req, res) =>
    done(req, res, (ctx, y) => core.setTaxPreparer(ctx, y, body(req, z.object({ preparer: z.object({ name: z.string(), email: z.string() }).nullable() })).preparer)),
  );

  r.put('/:year/returns/:key', (req, res) =>
    done(req, res, (ctx, y) =>
      core.saveTaxReturn(ctx, y, String(req.params.key), body(req, z.object({ handling: z.enum(['ducat', 'other_preparer', 'not_needed']).optional(), answers: object.optional() }))),
    ),
  );
  r.post('/:year/returns/:key/filing', (req, res) => done(req, res, (ctx, y) => core.recordTaxFiling(ctx, y, String(req.params.key), body(req, object) as core.TaxFilingInput)));

  r.put('/:year/mappings', (req, res) =>
    done(req, res, (ctx, y) => core.approveTaxMappings(ctx, y, body(req, z.object({ rows: z.array(z.object({ accountId: uuid, line: z.string().max(40) })).min(1).max(500) })).rows)),
  );

  r.post('/:year/adjustments', (req, res) =>
    done(req, res, (ctx, y) => core.proposeTaxAdjustment(ctx, y, body(req, z.object({ label: z.string(), amount: money, reason: z.string() })))),
  );
  r.put('/:year/adjustments/:key', (req, res) => {
    const key = z.union([uuid, z.string().regex(/^auto:[a-z_]{1,40}$/)]).parse(req.params.key);
    return done(req, res, (ctx, y) =>
      core.decideTaxAdjustment(ctx, y, key, body(req, z.object({ status: z.enum(['proposed', 'approved', 'declined']), amount: money.optional(), reason: z.string().max(2000).optional() }))),
    );
  });

  r.post('/:year/projects', (req, res) => done(req, res, (ctx, y) => core.saveTaxRdProject(ctx, y, body(req, object) as core.TaxRdProjectInput)));
  r.put('/:year/projects/:id', (req, res) => done(req, res, (ctx, y) => core.saveTaxRdProject(ctx, y, body(req, object) as core.TaxRdProjectInput, id(req))));
  r.post('/:year/projects/:id/decide', (req, res) =>
    done(req, res, (ctx, y) => core.decideTaxRdProject(ctx, y, id(req), body(req, z.object({ status: z.enum(['draft', 'qualified', 'excluded']) })).status)),
  );
  r.delete('/:year/projects/:id', (req, res) => done(req, res, (ctx, y) => core.removeTaxRdProject(ctx, y, id(req))));
  r.post('/:year/costs', (req, res) => done(req, res, (ctx, y) => core.addTaxRdCost(ctx, y, body(req, object) as core.TaxRdCostInput)));
  r.delete('/:year/costs/:id', (req, res) => done(req, res, (ctx, y) => core.removeTaxRdCost(ctx, y, id(req))));

  r.post('/:year/questions', (req, res) => done(req, res, (ctx, y) => core.askTaxQuestion(ctx, y, body(req, z.object({ body: z.string() })).body)));
  r.post('/:year/questions/:id/answer', (req, res) => done(req, res, (ctx, y) => core.answerTaxQuestion(ctx, y, id(req), body(req, z.object({ answer: z.string() })).answer)));

  r.post('/:year/package', (req, res) => done(req, res, (ctx, y) => core.prepareTaxPackage(ctx, y)));
  r.get('/:year/package', async (req, res) => void res.json(await core.downloadTaxPackage(ctxOf(req), year(req))));
  r.post('/:year/package/review', (req, res) =>
    done(req, res, (ctx, y) =>
      core.reviewTaxPackage(ctx, y, body(req, z.object({ packageId: uuid, credential: z.enum(['ea', 'cpa', 'attorney']), confirm: z.boolean(), expectedDue: money }))),
    ),
  );
  r.post('/:year/package/sign', (req, res) =>
    done(req, res, (ctx, y) =>
      core.signTaxPackage(ctx, y, body(req, z.object({ packageId: uuid, hash: z.string().length(64), name: z.string(), title: z.string(), examined: z.boolean(), authorize: z.boolean() }))),
    ),
  );

  r.post(
    '/:year/documents/:kind',
    async (req, _res, next) => {
      // refused before the bytes are read
      await core.requireTaxWorker(ctxOf(req), year(req), String(req.params.kind));
      next();
    },
    rawBody(MAX_ATTACHMENT),
    (req, res) =>
      done(req, res, async (ctx, y) => {
        const store = deps.files ?? noStore();
        const file = incoming(req, () => true, 'kept with a tax return');
        await storeAndRecord(store, core.taxDocumentKey(ctx.companyId, y, file.id), file, (stored) => core.addTaxDocument(ctx, y, String(req.params.kind), stored));
      }),
  );
  r.get('/:year/documents/:id', async (req, res) => {
    const file = await core.getTaxDocument(ctxOf(req), year(req), id(req));
    await sendStored(res, deps.files ?? noStore(), file, { inline: opensInline(file.contentType) });
  });
  r.delete('/:year/documents/:id', (req, res) =>
    done(req, res, async (ctx, y) => {
      const key = await core.removeTaxDocument(ctx, y, id(req));
      await deps.files?.delete(key).catch(() => undefined);
    }),
  );

  return r;
}
