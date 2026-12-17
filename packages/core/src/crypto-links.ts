import { audit } from './audit';
import { type CryptoTransactionView, getCryptoTransaction } from './crypto-ledger';
import { getProvider, syncConnection } from './connections';
import { type Ctx, fail, requirePost } from './ctx';
import type { ModelSuggester } from './categorizer';
import type { Db } from './db';

/**
 * Two crypto transactions that are one move of the company's own money: a send from one wallet and its arrival in
 * another, or on another chain (a bridge). Awaken keeps the link and recalculates, so the cost carries over instead
 * of the send counting as a sale. Ducat then books again what that changed, like any other recalculation.
 *
 * Until it has, both keep what they were booked as, with no ledger version, so the next look at Awaken's ledger reads
 * them again even if nothing in them moved.
 */

interface Row {
  id: string;
  awaken_key: string;
  chain: string | null;
  status: string;
  raw: { link?: { id: string; type: string } | null } | null;
}

async function load(db: Db, companyId: string, ids: string[]): Promise<Row[]> {
  const rows = await db.query<Row>(
    `select id, awaken_key, chain, status, raw from crypto_transactions where company_id = $1 and id = any($2::uuid[])`,
    [companyId, ids],
  );
  return ids.map((id) => rows.find((r) => r.id === id) ?? fail('not_found', `No crypto transaction ${id}.`));
}

const provider = () => {
  const p = getProvider('wallet');
  return p.link && p.unlink ? { link: p.link, unlink: p.unlink } : fail('validation', 'Linking crypto transactions is not available on this server.');
};

/** Links a send and its arrival, in either order. On one chain it is a transfer between wallets; across two, a bridge. */
export async function linkCrypto(ctx: Ctx, ids: [string, string]): Promise<CryptoTransactionView> {
  requirePost(ctx);
  if (ids[0] === ids[1]) fail('validation', 'Choose two different transactions to link.');
  const [a, b] = (await load(ctx.db, ctx.companyId, ids)) as [Row, Row];
  if ([a, b].some((t) => t.status === 'excluded')) fail('conflict', 'One of these is not in the books, so there is nothing to link.');
  const type = a.chain === b.chain ? 'internal_transfer' : 'bridge';
  const link = await provider().link({ type, keys: [a.awaken_key, b.awaken_key] }, { companyId: ctx.companyId });
  // either side may have been linked to another before: that one is let go
  const old = [a, b].map((t) => t.raw?.link?.id).filter((id): id is string => !!id && id !== link.id);
  await ctx.db.tx(async (tx) => {
    if (old.length) await changed(tx, ctx.companyId, `raw->'link'->>'id' = any($3::text[])`, old, null);
    await changed(tx, ctx.companyId, `id = any($3::uuid[])`, [a.id, b.id], link);
    await audit(ctx, 'crypto.linked', 'crypto_transaction', a.id, { with: b.id, type }, tx);
  });
  return getCryptoTransaction(ctx, a.id);
}

/** Takes a link apart, whichever side is given. */
export async function unlinkCrypto(ctx: Ctx, id: string): Promise<CryptoTransactionView> {
  requirePost(ctx);
  const [t] = (await load(ctx.db, ctx.companyId, [id])) as [Row];
  const link = t.raw?.link;
  if (!link) fail('conflict', 'This transaction is not linked to another.');
  await provider().unlink(t.awaken_key, { companyId: ctx.companyId });
  await ctx.db.tx(async (tx) => {
    await changed(tx, ctx.companyId, `raw->'link'->>'id' = any($3::text[])`, [link!.id], null);
    await audit(ctx, 'crypto.unlinked', 'crypto_transaction', id, { type: link!.type }, tx);
  });
  return getCryptoTransaction(ctx, id);
}

const changed = (tx: Db, companyId: string, which: string, values: string[], link: { id: string; type: string } | null) =>
  tx.query(
    `update crypto_transactions set ledger_version = null, updated_at = now(),
            raw = coalesce(raw, '{}'::jsonb) || jsonb_build_object('link', $2::jsonb, 'recalculating', now())
      where company_id = $1 and ${which}`,
    [companyId, link ? JSON.stringify(link) : 'null', values],
  );

/** Whether Awaken is still reading this company's wallets, or recalculating. */
export async function cryptoRecalculating(companyId: string): Promise<boolean> {
  return (await getProvider('wallet').recalculating?.({ companyId })) ?? false;
}

/** Once it has: every wallet reads what changed, and it is booked again. One wallet failing does not stop the others. */
export async function bookRecalculated(ctx: Ctx, opts: { model?: ModelSuggester | null } = {}): Promise<{ wallets: number; failed: number }> {
  const wallets = await ctx.db.query<{ id: string }>(
    `select id from connections where company_id = $1 and provider = 'wallet' and status in ('active', 'error') order by id`,
    [ctx.companyId],
  );
  let failed = 0;
  let last = -1;
  const sync = async (id: string) =>
    // the sync records its own error on the connection; its daily check reads what this one missed
    (await syncConnection(ctx, id, { model: opts.model, recalculated: true }).catch(() => (failed++, null)))?.newTransactions ?? 0;
  for (const [i, w] of wallets.entries()) if (await sync(w.id)) last = i;
  // what one wallet brought in may have moved money in a wallet read before it, whose row is still to come
  for (const w of wallets.slice(0, Math.max(last, 0))) await sync(w.id);
  if (!failed) {
    await ctx.db.query(`update crypto_transactions set raw = raw - 'recalculating' where company_id = $1 and raw ? 'recalculating'`, [ctx.companyId]);
  }
  return { wallets: wallets.length, failed };
}
