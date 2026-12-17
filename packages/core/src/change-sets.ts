import { audit, emit } from './audit';
import { type Ctx, fail, requirePropose, requireRead } from './ctx';
import { ledgerImpact, type LedgerImpact } from './impact';
import { closedThrough } from './periods';
import { listProposals, type ProposalKind } from './proposals';
import type { CategorizeInput } from './transactions';

/**
 * A change set is a batch of proposals reviewed and approved together, all or nothing. These are the parts about
 * the whole of one: what it adds up to, and proposing one change across many posted transactions.
 */

export interface ChangeSetImpact extends LedgerImpact {
  changeSet: string;
  open: number;
  kinds: { kind: ProposalKind; count: number }[];
  /** Transactions by where they go: largest amount first. */
  moves: { from: string | null; to: string; count: number; amount: number }[];
  /** New rules and chart of accounts changes, which move no money themselves. */
  other: string[];
}

/** Proposals in one set that are worked out; more than any tool puts in one. */
const MAX_SET = 2000;

/** What approving every open proposal in a change set would do to the books. Nothing is written. */
export async function changeSetImpact(ctx: Ctx, changeSet: string): Promise<ChangeSetImpact> {
  requireRead(ctx);
  const open = await listProposals(ctx, { status: 'open', changeSet, limit: MAX_SET });
  if (!open.length) fail('not_found', `No open proposals in change set "${changeSet}".`);
  const net = new Map<string, number>();
  const add = (accountId: string, amount: number) => net.set(accountId, (net.get(accountId) ?? 0) + amount);
  for (const p of open) {
    // the months even out: in the end the prepaid account is empty and the whole payment is in the expense
    if (p.kind === 'unamortize') continue;
    if (p.kind === 'amortize') {
      for (const l of p.preview.slice(0, 1)) {
        add(l.accountId, l.debit - l.credit);
        add(p.payload.expenseAccountId, l.credit - l.debit);
      }
      continue;
    }
    for (const l of p.preview) add(l.accountId, l.debit - l.credit);
  }
  // a posted transaction's entry is reversed first
  const replaced = open.filter((p) => (p.kind === 'recategorize' || p.kind === 'amortize') && p.transactionId).map((p) => p.transactionId!);
  if (replaced.length) {
    const old = await ctx.db.query<{ account_id: string; net: number }>(
      `select l.account_id, sum(l.debit - l.credit) as net
         from source_transactions t join entry_lines l on l.company_id = t.company_id and l.entry_id = t.entry_id
        where t.company_id = $1 and t.id = any($2::uuid[]) group by 1`,
      [ctx.companyId, replaced],
    );
    for (const r of old) add(r.account_id, -Number(r.net));
  }
  const accounts = await ctx.db.query<{ id: string; code: string; name: string; type: string; subtype: string | null }>(
    `select id, code, name, type, subtype from accounts where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, [...net.keys()]],
  );
  const nameOf = new Map(accounts.map((a) => [a.id, a.name]));
  const kinds = new Map<ProposalKind, number>();
  const moves = new Map<string, ChangeSetImpact['moves'][number]>();
  for (const p of open) {
    kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + 1);
    if (!p.subject) continue;
    const splits = (p.payload?.splits as { accountId: string }[] | undefined)?.map((s) => nameOf.get(s.accountId)).filter(Boolean);
    const category = p.subject.to ?? (splits?.length ? [...new Set(splits)].sort().join(', ') : null);
    if (!category) continue;
    // a change that keeps the category is about who it was with
    const to = category === p.subject.from && p.payload?.contactName ? `${category} · ${p.payload.contactName}` : category;
    const key = JSON.stringify([p.subject.from, to]);
    const move = moves.get(key) ?? { from: p.subject.from, to, count: 0, amount: 0 };
    move.count++;
    move.amount += Math.abs(p.subject.amount);
    moves.set(key, move);
  }
  return {
    changeSet,
    open: open.length,
    kinds: [...kinds].map(([kind, count]) => ({ kind, count })),
    moves: [...moves.values()].sort((a, b) => b.amount - a.amount),
    other: open.filter((p) => p.kind === 'rule' || p.kind === 'account_change').map((p) => p.summary),
    ...ledgerImpact(accounts.map((a) => ({ ...a, net: net.get(a.id) ?? 0 }))),
  };
}

export interface BulkChangeFilter {
  /** Only transactions with this vendor or customer now, by its exact name. */
  vendor?: string;
  /** Only transactions, or the parts of split ones, in this account now. */
  fromAccountId?: string;
  text?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface BulkChangeResult {
  changeSet: string;
  matched: number;
  proposed: number;
  totalAmount: number;
  skipped: { reason: string; count: number }[];
}

/**
 * Propose moving every posted transaction that matches to another account, another vendor, or both, as one change
 * set. Splits, memos, tags, classes and departments stay as they are. Nothing posts until the set is approved.
 */
export async function proposeBulkChange(
  ctx: Ctx,
  filter: BulkChangeFilter,
  change: { accountId?: string; vendor?: string },
  opts: { changeSet: string; reasoning?: string | null },
): Promise<BulkChangeResult> {
  requirePropose(ctx);
  const changeSet = opts.changeSet?.trim();
  if (!changeSet || changeSet.length > 80) fail('validation', 'Give the change set a name of up to 80 characters.');
  const vendor = change.vendor?.trim();
  if (!change.accountId && !vendor) fail('validation', 'Say what to change: a new account, a new vendor, or both.');
  if (!filter.vendor?.trim() && !filter.fromAccountId && !filter.text?.trim()) {
    fail('validation', 'Say which transactions: a vendor, the account they are in now, or text in the description.');
  }
  const accounts = await ctx.db.query<{ id: string; name: string; is_active: boolean; subtype: string | null }>(
    `select id, name, is_active, subtype from accounts where company_id = $1`,
    [ctx.companyId],
  );
  const target = accounts.find((a) => a.id === change.accountId);
  if (change.accountId && !target) fail('validation', 'That account does not exist. Use list_accounts to find valid ids.');
  if (target && !target.is_active) fail('validation', `Account "${target.name}" is inactive.`);
  const limit = Math.min(Math.max(filter.limit ?? 500, 1), 500);
  const like = filter.text?.trim() ? `%${filter.text.trim().replace(/[\\%_]/g, '\\$&')}%` : null;

  return ctx.db.tx(async (tx) => {
    const rows = await tx.query<Record<string, any>>(
      `select t.id, t.amount, t.posted_date::text as date, coalesce(nullif(t.merchant_name, ''), t.description) as label,
              e.memo, e.entry_date::text as entry_date, sa.ledger_account_id,
              t.crypto_transaction_id is not null as crypto,
              (select count(*)::int from source_transactions o where o.company_id = t.company_id and o.entry_id = t.entry_id) as booked,
              exists (select 1 from amortization_schedules s where s.transaction_id = t.id and s.status = 'active') as spread,
              (select json_agg(json_build_object('accountId', l.account_id, 'amount', l.debit + l.credit, 'debit', l.debit, 'memo', l.memo,
                        'tags', l.tags, 'classId', l.class_id, 'departmentId', l.department_id,
                        'contact', (select k.name from contacts c join contacts k on k.id = coalesce(c.merged_into, c.id) where c.id = l.contact_id)) order by l.line_no)
                 from entry_lines l where l.entry_id = t.entry_id) as lines,
              count(*) over ()::int as total
         from source_transactions t
         join source_accounts sa on sa.id = t.source_account_id
         join journal_entries e on e.company_id = t.company_id and e.id = t.entry_id
        where t.company_id = $1 and t.status = 'posted'
          and ($2::text is null or exists (
                select 1 from entry_lines l join contacts c on c.id = l.contact_id join contacts k on k.id = coalesce(c.merged_into, c.id)
                 where l.entry_id = t.entry_id and lower(k.name) = lower($2)))
          and ($3::uuid is null or exists (select 1 from entry_lines l where l.entry_id = t.entry_id and l.account_id = $3 and l.account_id <> sa.ledger_account_id))
          and ($4::text is null or t.description ilike $4 or t.merchant_name ilike $4)
          and ($5::date is null or t.posted_date >= $5) and ($6::date is null or t.posted_date <= $6)
        order by t.posted_date desc, t.id limit $7`,
      [ctx.companyId, filter.vendor?.trim() || null, filter.fromAccountId ?? null, like, filter.from ?? null, filter.to ?? null, limit],
    );
    const through = await closedThrough(ctx, tx);
    const moneyAccount = new Set(accounts.filter((a) => ['bank', 'credit_card', 'processor', 'clearing'].includes(a.subtype ?? '')).map((a) => a.id));
    const skipped = new Map<string, number>();
    const skip = (reason: string, count = 1) => skipped.set(reason, (skipped.get(reason) ?? 0) + count);
    const proposals: { transactionId: string; payload: { transactionId: string } & CategorizeInput; summary: string; amount: number }[] = [];
    for (const r of rows) {
      const category = (r.lines as Record<string, any>[]).filter((l) => l.accountId !== r.ledger_account_id);
      const total = Math.abs(Number(r.amount));
      const side = Number(r.amount) < 0;
      if (through && (r.date <= through || r.entry_date <= through)) { skip('in a closed month'); continue; }
      if (r.crypto) { skip('crypto, which is categorized on its own'); continue; }
      if (r.spread) { skip('spread over months'); continue; }
      if (r.booked > 1 || category.some((l) => moneyAccount.has(l.accountId))) { skip('a transfer between your own accounts'); continue; }
      if (category.reduce((sum, l) => sum + Number(l.amount), 0) !== total || category.some((l) => Number(l.debit) > 0 !== side)) {
        skip('booked with other lines'); continue;
      }
      const contact = category.map((l) => l.contact).find(Boolean) ?? r.lines.map((l: any) => l.contact).find(Boolean) ?? null;
      const moves = (l: Record<string, any>) => !!change.accountId && (!filter.fromAccountId || l.accountId === filter.fromAccountId);
      if (change.accountId === r.ledger_account_id) { skip('paid from that account'); continue; }
      if (!category.some((l) => moves(l) && l.accountId !== change.accountId) && (!vendor || vendor === contact)) { skip('already that way'); continue; }
      proposals.push({
        transactionId: r.id,
        amount: total,
        summary: `Change ${r.label} to ${[target?.name, vendor].filter(Boolean).join(', ')}`,
        payload: {
          transactionId: r.id,
          // one line is the usual case, and reads better in a review than a split of one
          ...(category.length === 1
            ? { accountId: moves(category[0]!) ? change.accountId! : category[0]!.accountId, classId: category[0]!.classId, departmentId: category[0]!.departmentId,
                ...(category[0]!.memo ? { splits: [{ accountId: moves(category[0]!) ? change.accountId! : category[0]!.accountId, amount: total, memo: category[0]!.memo }] } : {}) }
            : { splits: category.map((l) => ({ accountId: moves(l) ? change.accountId! : l.accountId, amount: Number(l.amount), memo: l.memo, classId: l.classId, departmentId: l.departmentId })) }),
          contactName: vendor || contact,
          memo: r.memo,
          tags: [...new Set(category.flatMap((l) => l.tags ?? []))],
        },
      });
    }
    const matched = rows[0]?.total ?? 0;
    if (matched > rows.length) skip(`past the ${limit} taken at once`, matched - rows.length);
    if (proposals.length) {
      await tx.query(
        `update proposals set status = 'superseded', updated_at = now()
          where company_id = $1 and status = 'open' and source_transaction_id = any($2::uuid[])`,
        [ctx.companyId, proposals.map((p) => p.transactionId)],
      );
      const made = await tx.query<{ id: string }>(
        `insert into proposals (company_id, change_set, kind, summary, reasoning, payload, source_transaction_id, actor_kind, actor_id, actor_label, channel)
         select $1, $2, 'recategorize', r.summary, $3, r.payload, r."transactionId", $4, $5, $6, $7
           from jsonb_to_recordset($8::jsonb) as r(summary text, payload jsonb, "transactionId" uuid) returning id`,
        [ctx.companyId, changeSet, opts.reasoning ?? null, ctx.actor.kind, ctx.actor.id ?? null, ctx.actor.label, ctx.actor.channel, JSON.stringify(proposals)],
      );
      const summary = `Change ${proposals.length} ${proposals.length === 1 ? 'transaction' : 'transactions'} to ${[target?.name, vendor].filter(Boolean).join(', ')}`;
      await audit(ctx, 'change_set.proposed', 'change_set', null, { changeSet, filter, change, proposed: proposals.length }, tx);
      await emit(tx, ctx.companyId, 'proposal.created', {
        proposalId: made[0]!.id, kind: 'recategorize', summary, changeSet, actor: ctx.actor.label, channel: ctx.actor.channel,
      });
    }
    return {
      changeSet,
      matched,
      proposed: proposals.length,
      totalAmount: proposals.reduce((sum, p) => sum + p.amount, 0),
      skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    };
  });
}
