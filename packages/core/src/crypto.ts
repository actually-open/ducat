import { createHash } from 'node:crypto';
import { accountByCode } from './accounts';
import { balanceCheck, DIGITAL_ASSET_GAINS } from './connections';
import { type Ctx, fail, requirePropose } from './ctx';
import { isoDate } from './money';
import { createProposal, type Proposal } from './proposals';

/**
 * Crypto at fair value (ASU 2023-08). A wallet's lines come into the books at what each transfer was worth that
 * day; what the wallet holds today is worth something else. The difference is a gain or loss, booked to Unrealized
 * Gain (Loss) on Digital Assets, which brings each wallet's ledger balance to what Awaken says it holds.
 *
 * Only what the books already have is measured: lines still waiting for review are counted as if posted, so a
 * revaluation does not book as a gain what is only a transaction not yet categorized.
 */

/** Less than this, in cents, is left for next time: not worth an entry of its own. */
const SMALLEST = 100;

export interface RevaluationLine {
  sourceAccountId: string;
  name: string;
  /** What the wallet holds, in cents. */
  reported: number;
  /** What the books say, with the lines waiting for review. */
  booked: number;
  /** reported - booked: a gain when positive. */
  change: number;
}

export interface Revaluation {
  date: string;
  lines: RevaluationLine[];
  /** The sum of the changes: a gain when positive. */
  total: number;
  /** The proposal for a person to approve; null when there is nothing to book. */
  proposal: Proposal | null;
}

/** What the wallets have gained or lost since their lines came in, without booking anything. */
export async function digitalAssetChanges(ctx: Ctx): Promise<RevaluationLine[]> {
  const checks = await balanceCheck(ctx);
  return checks
    .filter((c) => c.kind === 'wallet' && c.reported != null && c.difference != null && Math.abs(c.difference) >= SMALLEST)
    .map((c) => ({ sourceAccountId: c.sourceAccountId, name: c.name, reported: c.reported!, booked: c.ledger + c.unposted, change: c.difference! }));
}

/**
 * Proposes one journal entry that brings every wallet to what it holds, dated today unless told otherwise. Asking
 * twice for the same changes on the same day finds the proposal already made.
 */
export async function proposeDigitalAssetRevaluation(ctx: Ctx, opts: { date?: string; changeSet?: string | null } = {}): Promise<Revaluation> {
  requirePropose(ctx);
  const date = opts.date ?? isoDate();
  const lines = await digitalAssetChanges(ctx);
  const total = lines.reduce((sum, l) => sum + l.change, 0);
  if (lines.length === 0) return { date, lines, total, proposal: null };

  const ledgerIds = await ctx.db.query<{ id: string; ledger_account_id: string }>(
    `select id, ledger_account_id from source_accounts where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, lines.map((l) => l.sourceAccountId)],
  );
  const ledgerOf = new Map(ledgerIds.map((r) => [r.id, r.ledger_account_id]));
  const gains = await accountByCode(ctx.db, ctx.companyId, DIGITAL_ASSET_GAINS).catch(() =>
    fail('not_found', 'This chart has no Unrealized Gain (Loss) on Digital Assets account (7310). Sync a wallet to add it.'),
  );

  const money = (cents: number) => `$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const entryLines = lines.flatMap((l) => {
    const wallet = ledgerOf.get(l.sourceAccountId)!;
    const memo = `${l.name}: ${l.change > 0 ? 'gain' : 'loss'} of ${money(l.change)} to ${money(l.reported)}`;
    return l.change > 0
      ? [{ accountId: wallet, debit: l.change, memo }, { accountId: gains!.id, credit: l.change, memo }]
      : [{ accountId: gains!.id, debit: -l.change, memo }, { accountId: wallet, credit: -l.change, memo }];
  });
  const fingerprint = createHash('sha256')
    .update(lines.map((l) => `${l.sourceAccountId}:${l.change}`).join('|'))
    .digest('hex')
    .slice(0, 16);
  const proposal = await createProposal(ctx, {
    kind: 'journal_entry',
    payload: { date, memo: 'Revalue digital assets to fair value', lines: entryLines },
    summary: `${total >= 0 ? 'Gain' : 'Loss'} of ${money(total)} on digital assets, bringing ${lines.length === 1 ? lines[0]!.name : `${lines.length} wallets`} to what ${lines.length === 1 ? 'it holds' : 'they hold'}`,
    reasoning:
      'Crypto is kept at fair value (ASU 2023-08). Each wallet\'s books add up what came in and went out at that day\'s value; ' +
      'what it holds today is worth a different amount. The difference goes to Unrealized Gain (Loss) on Digital Assets.',
    changeSet: opts.changeSet ?? null,
    idempotencyKey: `digital-asset-revaluation:${date}:${fingerprint}`,
  });
  return { date, lines, total, proposal };
}
