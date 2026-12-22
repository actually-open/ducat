import { z } from 'zod';
import { getAccount, listAccounts } from './accounts';
import { getCompany } from './auth';
import { CHART_KINDS, CHART_SOURCES, chartFromSource, chartSeries, createChart, summarizeChart } from './charts';
import type { ModelSuggester } from './categorizer';
import { balanceCheck, importCsv, listConnections, syncConnection, type TransactionFileParser } from './connections';
import { proposeDigitalAssetRevaluation } from './crypto';
import { categorizeCrypto, getCryptoTransaction, listCryptoAccounts, listCryptoTransactions, mapCryptoAccount } from './crypto-ledger';
import { type Ctx, FlorinError, requirePost, requirePropose, requireRead, type Scope } from './ctx';
import { createPageLink, LINK_PAGES, TRANSACTION_TABS } from './links';
import { proposeTaxAdjustment, proposeTaxMapping, taxStatus } from './taxes';
import { createView } from './views';
import { listAttachments, type StoredFile } from './files';
import {
  amortizationForTransaction,
  amortizeTransaction,
  getAmortization,
  undoAmortization,
  type AmortizationSchedule,
} from './amortization';
import { checkBooks } from './fixes';
import { ensureContact, getEntry, getEntryHistory, listContacts, postEntry, searchEntries, type Entry } from './entries';
import { addMonths, isoDate, parseMoney, startOfMonth, toDecimal } from './money';
import { closedThrough, closeStatus, firstOpenDay, listPeriods } from './periods';
import {
  approveChangeSet,
  approveProposal,
  commentOnProposal,
  createProposal,
  getProposal,
  listProposals,
  rejectChangeSet,
  rejectProposal,
  updateProposal,
  type Proposal,
} from './proposals';
import { balanceSheet, cashSummary, generalLedger, profitAndLoss, spendByVendor, trialBalance } from './reports';
import {
  applyQuickBooksPlan, mapQuickBooks, planQuickBooks, undoQuickBooksScan, type QbBatch, type QbDraft,
} from './quickbooks-plan';
import { changeSetImpact, proposeBulkChange } from './change-sets';
import type { LedgerImpact } from './impact';
import { bookHistory, createSavePoint, historyChanges, previewUndo, undoChange, type UndoPreview } from './history';
import { previewRestore, restoreBooks, type RestorePreview } from './restore';
import { quickBooksHistory, requireQbUser, type QbRun, type QbStatus } from './quickbooks';
import type { CategoryMatcher } from './quickbooks-suggest';
import { createRule, listRules, previewRule } from './rules';
import { createSchedule, deleteSchedule, listScheduleRuns, listSchedules, SCHEDULE_CHANNELS, updateSchedule } from './schedules';
import {
  categorizeMatchingTransactions,
  categorizeTransaction,
  findTransferCandidates,
  listTransactions,
  reviewCounts,
  setTransactionOnchain,
  type SourceTransaction,
} from './transactions';

/**
 * The agent surface. One registry of tools, used unchanged by the MCP server
 * (Claude and other clients) and by the iMessage agent. Tools speak decimal
 * strings for money ("1234.56"); the service layer underneath uses integer
 * minor units.
 */

export interface ToolEnv {
  /** Base URL of the web app, for links back to the same object. */
  webUrl: string;
  model?: ModelSuggester | null;
  /** Optional AI parser for arbitrary transaction CSV/TSV/OFX/PDF files. */
  parseTransactions?: TransactionFileParser | null;
  /** Stores a file and attaches it to a transaction; only where the server has file storage to hand. */
  attachFile?: (ctx: Ctx, transactionId: string, file: { name: string; bytes: Uint8Array }) => Promise<StoredFile>;
  /** QuickBooks Online and category matching; only where the server can reach them. */
  quickBooks?: {
    status: (ctx: Ctx) => Promise<Pick<QbStatus, 'configured' | 'connection'>>;
    scan: (ctx: Ctx, from: string, to: string) => Promise<QbRun>;
    apply: (ctx: Ctx, runId: string, batch: QbBatch) => Promise<QbRun>;
    match: CategoryMatcher | null;
  };
  /** Stable through retries of one tool call. */
  callId?: string;
}

export interface ToolDef<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  scope: 'read' | 'propose' | 'post';
  input: S;
  run: (ctx: Ctx, input: z.infer<z.ZodObject<S>>, env: ToolEnv) => Promise<unknown>;
}

const tool = <S extends z.ZodRawShape>(def: ToolDef<S>): ToolDef<S> => def;

const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').describe(what);
const amount = (what: string) => z.string().describe(`${what} Decimal string such as "1234.56".`);
const uuid = (what: string) => z.string().uuid().describe(what);

const quickBooks = (env: ToolEnv) => {
  if (!env.quickBooks) throw new FlorinError('unavailable', 'The QuickBooks import is not available from here.');
  return env.quickBooks;
};
/** Long imports stop here and say what is left, well before a client gives up waiting. */
const IMPORT_MS = 40_000;
const scanId = uuid('The scan, from quickbooks_scan or quickbooks_status.');

const money = toDecimal;
const link = (env: ToolEnv, ctx: Ctx, path: string) => `${env.webUrl}/c/${ctx.companyId}${path}`;
const impactView = (p: LedgerImpact) => ({
  net_income_change: money(p.netIncomeChange),
  bank_change: money(p.bankChange),
  account_changes: p.accounts.slice(0, 40).map((a) => ({ account: `${a.code} ${a.name}`, change: money(a.change) })),
});
const undoView = (p: UndoPreview, env: ToolEnv, ctx: Ctx) => ({
  change_id: p.key,
  change: p.title,
  approval: p.revision,
  changes_undone: p.changes,
  skipped: p.skipped,
  entries_reversed: p.reversals,
  entries_reposted: p.reposts,
  closed_month_corrections_dated_in: p.postedIn ?? undefined,
  ...impactView(p),
  url: link(env, ctx, '/history'),
});
const restoreView = (p: RestorePreview, env: ToolEnv, ctx: Ctx) => ({
  restore_to: p.point,
  approval: p.revision,
  nothing_to_change: p.nothing,
  entries_reversed: p.reversals,
  entries_reposted: p.reposts,
  transactions_changed: p.transactionsChanged,
  back_to_review: p.backToReview,
  newer_transactions_kept: p.keptTransactions,
  ...impactView(p),
  transactions: p.transactions.slice(0, 30).map((t) => ({
    id: t.transactionId, date: t.date, description: t.description, amount: money(t.amount), from: t.from ?? 'in review', to: t.to ?? 'in review',
  })),
  closed_months_in_the_way: p.closedMonths,
  url: link(env, ctx, '/history'),
});
const amortizationView = (s: AmortizationSchedule) => ({
  schedule_id: s.id,
  transaction_id: s.transactionId,
  status: s.status,
  total: money(s.total),
  months: s.months,
  first_month: s.startMonth.slice(0, 7),
  expense_account: { id: s.expenseAccountId, name: s.expenseAccountName },
  prepaid_account: { id: s.prepaidAccountId, name: s.prepaidAccountName },
  entries: s.entries.map((e) => ({ entry_id: e.entryId, entry_number: e.entryNumber, date: e.date, amount: money(e.amount) })),
});
const fileView = (f: StoredFile) => ({
  id: f.id,
  name: f.name,
  content_type: f.contentType,
  size_bytes: f.size,
  uploaded_by: f.uploadedBy,
  uploaded_at: f.createdAt,
});

const txnView = (t: SourceTransaction) => ({
  id: t.id,
  date: t.date,
  occurred_at: t.occurredAt,
  amount: money(t.amount),
  direction: t.amount > 0 ? 'money in' : 'money out',
  description: t.description,
  merchant: t.merchantName,
  account: t.sourceAccountName,
  account_kind: t.sourceAccountKind,
  status: t.status,
  pending: t.pending,
  // a payout on its way to the bank: matched as a transfer when the deposit lands, nothing to decide
  in_transit: t.inTransit,
  category: t.category.map((c) => `${c.accountCode} ${c.accountName}`),
  entry_id: t.entryId,
  onchain: t.onchain
    ? { network: t.onchain.networkName, transaction_hash: t.onchain.hash, explorer_url: t.onchain.explorerUrl }
    : null,
  suggestion: t.suggestion
    ? {
        method: t.suggestion.method,
        account_id: t.suggestion.accountId ?? null,
        account: t.suggestion.accountName ?? null,
        confidence: t.suggestion.confidence,
        reason: t.suggestion.reason,
        counterpart_transaction_id: t.suggestion.counterpartTransactionId ?? null,
      }
    : null,
});

const entryView = (e: Entry) => ({
  id: e.id,
  number: e.entryNumber,
  date: e.date,
  memo: e.memo,
  total: money(e.total),
  source: e.sourceType,
  posted_by: `${e.actorLabel} (${e.actorKind} via ${e.channel})`,
  explanation: e.explanation,
  reverses_entry_id: e.reversesEntryId,
  reversed_by_entry_id: e.reversedByEntryId,
  lines: e.lines.map((l) => ({
    account_id: l.accountId,
    account: `${l.accountCode} ${l.accountName}`,
    debit: l.debit ? money(l.debit) : null,
    credit: l.credit ? money(l.credit) : null,
    contact: l.contactName,
    memo: l.memo,
    tags: l.tags,
  })),
});

const proposalView = (p: Proposal, env: ToolEnv, ctx: Ctx) => ({
  id: p.id,
  kind: p.kind,
  status: p.status,
  change_set: p.changeSet,
  summary: p.summary,
  reasoning: p.reasoning,
  confidence: p.confidence,
  proposed_by: `${p.actorLabel} via ${p.channel}`,
  would_post: p.preview.map((l) => ({
    account: `${l.accountCode} ${l.accountName}`,
    debit: l.debit ? money(l.debit) : null,
    credit: l.credit ? money(l.credit) : null,
  })),
  resulting_entry_id: p.resultingEntryId,
  reviewed_by: p.reviewedBy,
  comments: p.comments.map((c) => ({ from: c.actorLabel, body: c.body, at: c.createdAt })),
  payload: p.payload,
  url: link(env, ctx, `/proposals/${p.id}`),
});

const lineInput = z.object({
  account_id: uuid('Account id from list_accounts.'),
  debit: amount('Debit amount, or omit.').optional(),
  credit: amount('Credit amount, or omit.').optional(),
  contact_name: z.string().optional().describe('Customer or vendor name.'),
  memo: z.string().optional(),
});

function toLines(lines: z.infer<typeof lineInput>[]) {
  return lines.map((l) => ({
    accountId: l.account_id,
    debit: l.debit ? parseMoney(l.debit) : 0,
    credit: l.credit ? parseMoney(l.credit) : 0,
    contactName: l.contact_name ?? null,
    memo: l.memo ?? null,
  }));
}

const splitInput = z.object({
  account_id: uuid('Account id from list_accounts.'),
  amount: amount('Positive portion of the transaction.'),
  memo: z.string().optional(),
});

const categorization = {
  account_id: uuid('The income, expense or balance-sheet account to categorize to.').optional(),
  splits: z.array(splitInput).optional().describe('Use instead of account_id to split across accounts. Must add up to the transaction amount.'),
  contact_name: z.string().optional().describe('Customer or vendor. Defaults to the merchant.'),
  memo: z.string().optional(),
  post_on: date(
    'Only for a transaction in a closed month, and only when a person asked for the correction: post it on this date in the first open month instead. A person approves it.',
  ).optional(),
};

function toCategorize(i: { account_id?: string; splits?: z.infer<typeof splitInput>[]; contact_name?: string; memo?: string; post_on?: string }) {
  return {
    accountId: i.account_id,
    splits: i.splits?.map((s) => ({ accountId: s.account_id, amount: parseMoney(s.amount), memo: s.memo ?? null })),
    contactName: i.contact_name ?? null,
    memo: i.memo ?? null,
    ...(i.post_on ? { postOn: i.post_on } : {}),
  };
}

export const TOOLS: ToolDef<any>[] = [
  // ------------------------------------------------------------------ read
  tool({
    name: 'get_company',
    title: 'Company overview',
    description:
      'Start here. Returns the company profile, posting policy, connected accounts and their health, how many transactions are waiting for review, and recent period status.',
    scope: 'read',
    input: {},
    run: async (ctx, _i, env) => {
      const [company, connections, counts, periods] = await Promise.all([
        getCompany(ctx),
        listConnections(ctx),
        reviewCounts(ctx),
        listPeriods(ctx),
      ]);
      const today = company.timeZone
        ? new Intl.DateTimeFormat('sv-SE', { timeZone: company.timeZone }).format(new Date())
        : isoDate();
      return {
        name: company.name,
        base_currency: company.baseCurrency,
        fiscal_year_starts_month: company.fiscalYearStartMonth,
        time_zone: company.timeZone,
        basis: company.reportingBasis,
        posting_policy: company.postingPolicy,
        today,
        your_access: [...ctx.scopes],
        review_queue: { needs_review: counts.needs_review, proposed: counts.proposed, pending_authorizations: counts.pending },
        connections: connections.map((c) => ({
          id: c.id,
          provider: c.provider,
          name: c.displayName,
          status: c.status,
          last_synced_at: c.lastSyncedAt,
          error: c.lastError,
          accounts: c.accounts.map((a) => ({
            id: a.id,
            name: a.name,
            kind: a.kind,
            reported_balance: a.reportedBalance == null ? null : money(a.reportedBalance),
          })),
        })),
        periods: periods.slice(0, 6).map((p) => ({ month: p.month, status: p.status, entries: p.entryCount })),
        url: link(env, ctx, ''),
      };
    },
  }),
  tool({
    name: 'list_accounts',
    title: 'Chart of accounts',
    description:
      'The chart of accounts with ids, codes, types and balances as of a date. Use the ids when proposing categorizations or journal entries.',
    scope: 'read',
    input: {
      as_of: date('Balances as of this date. Defaults to today.').optional(),
      include_inactive: z.boolean().optional(),
    },
    run: async (ctx, i) =>
      (await listAccounts(ctx, { asOf: i.as_of, includeInactive: i.include_inactive })).map((a) => ({
        id: a.id,
        code: a.code,
        name: a.name,
        type: a.type,
        subtype: a.subtype,
        active: a.isActive,
        balance: money(a.balance),
      })),
  }),
  tool({
    name: 'search_transactions',
    title: 'Search bank and card transactions',
    description:
      'Source transactions from connected accounts, newest first. Filter by status (needs_review, proposed, posted, pending, excluded), text or text_any (any of several keywords, e.g. ["USDC", "USDT", "PYUSD"]), direction ("in" for deposits/receives, "out" for spend), dates (days in the company time zone), account or amount. Amounts are signed from the account: negative is money out.',
    scope: 'read',
    input: {
      status: z.enum(['needs_review', 'proposed', 'posted', 'pending', 'excluded']).optional(),
      text: z.string().optional().describe('Matches merchant or description.'),
      text_any: z.array(z.string().min(1)).max(20).optional().describe('Matches if merchant or description contains any of these strings (e.g. ["USDC", "USDT", "PYUSD", "DAI"]).'),
      direction: z.enum(['in', 'out']).optional().describe('"in" for money received/deposits (amount > 0), "out" for money spent (amount < 0).'),
      from: date('Earliest date.').optional(),
      to: date('Latest date.').optional(),
      source_account_id: uuid('A connected account id from get_company.').optional(),
      min_amount: amount('Smallest absolute amount.').optional(),
      max_amount: amount('Largest absolute amount.').optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    },
    run: async (ctx, i) => {
      const { transactions, total } = await listTransactions(ctx, {
        status: i.status,
        excludeInTransit: i.status === 'needs_review',
        text: i.text,
        textAny: i.text_any,
        direction: i.direction,
        from: i.from,
        to: i.to,
        sourceAccountId: i.source_account_id,
        minAmount: i.min_amount ? Math.abs(parseMoney(i.min_amount)) : undefined,
        maxAmount: i.max_amount ? Math.abs(parseMoney(i.max_amount)) : undefined,
        limit: i.limit ?? 50,
        offset: i.offset,
      });
      return { total, returned: transactions.length, transactions: transactions.map(txnView) };
    },
  }),
  tool({
    name: 'list_review_queue',
    title: 'Review queue',
    description:
      'Transactions waiting on a person: uncategorized ones with the current suggestion and its reason, and ones covered by an open proposal. Only open months: anything dated in a closed month is left for a person.',
    scope: 'read',
    input: { limit: z.number().int().min(1).max(200).optional() },
    run: async (ctx, i, env) => {
      const from = await firstOpenDay(ctx);
      const { transactions, total } = await listTransactions(ctx, {
        status: ['needs_review', 'proposed'],
        limit: i.limit ?? 100,
        ...(from ? { from } : {}),
      });
      return { total, closed_through: await closedThrough(ctx), transactions: transactions.map(txnView), url: link(env, ctx, '/transactions') };
    },
  }),
  tool({
    name: 'search_entries',
    title: 'Search journal entries',
    description: 'Posted journal entries with their debit and credit lines, newest first.',
    scope: 'read',
    input: {
      from: date('Earliest entry date.').optional(),
      to: date('Latest entry date.').optional(),
      text: z.string().optional().describe('Matches memo or explanation.'),
      account_id: uuid('Only entries touching this account.').optional(),
      tag: z.string().optional(),
      posted_by: z.enum(['user', 'agent', 'rule', 'system']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
    },
    run: async (ctx, i) => {
      const { entries, total } = await searchEntries(ctx, {
        from: i.from,
        to: i.to,
        text: i.text,
        accountId: i.account_id,
        tag: i.tag,
        actorKind: i.posted_by,
        limit: i.limit ?? 25,
        offset: i.offset,
      });
      return { total, returned: entries.length, entries: entries.map(entryView) };
    },
  }),
  tool({
    name: 'get_entry',
    title: 'Journal entry detail',
    description: 'One journal entry with its lines, who posted it and why, and its audit history.',
    scope: 'read',
    input: { entry_id: uuid('Journal entry id.') },
    run: async (ctx, i, env) => ({
      ...entryView(await getEntry(ctx, i.entry_id)),
      history: (await getEntryHistory(ctx, i.entry_id)).map((h) => ({
        action: h.action,
        by: h.actorLabel,
        channel: h.channel,
        at: h.createdAt,
      })),
      url: link(env, ctx, `/ledger/${i.entry_id}`),
    }),
  }),
  tool({
    name: 'run_report',
    title: 'Run a financial report',
    description:
      'Live reports computed from the ledger. profit_and_loss and general_ledger take from/to; balance_sheet and trial_balance take as_of; spend_by_vendor takes from/to. Dates default to the current month or today. A date is a day in the company time zone: a sale is counted on the day it happened there.',
    scope: 'read',
    input: {
      report: z.enum(['profit_and_loss', 'balance_sheet', 'trial_balance', 'general_ledger', 'spend_by_vendor']),
      from: date('Start of the period.').optional(),
      to: date('End of the period.').optional(),
      as_of: date('Point in time for balance_sheet and trial_balance.').optional(),
      by_month: z.boolean().optional().describe('Split profit_and_loss into monthly columns.'),
      compare: z.enum(['previous_period', 'previous_year']).optional(),
      account_id: uuid('Limit general_ledger to one account.').optional(),
    },
    run: async (ctx, i, env) => {
      // "today" is the company's day, not the server's
      const zone = (await getCompany(ctx)).timeZone;
      const today = zone ? new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date()) : isoDate();
      const from = i.from ?? startOfMonth(today);
      const to = i.to ?? today;
      const section = (s: { title: string; total: number; rows: { code: string; name: string; amount: number; columns?: number[] }[]; columns?: number[] }) => ({
        title: s.title,
        total: money(s.total),
        by_month: s.columns?.map(money),
        rows: s.rows.map((r) => ({
          account: `${r.code} ${r.name}`.trim(),
          amount: money(r.amount),
          by_month: r.columns?.map(money),
        })),
      });
      switch (i.report) {
        case 'profit_and_loss': {
          const r = await profitAndLoss(ctx, { from, to, byMonth: i.by_month, compare: i.compare ?? null });
          return {
            report: 'Profit and loss',
            from: r.from,
            to: r.to,
            basis: r.basis,
            months: r.months,
            sections: r.sections.map(section),
            gross_profit: money(r.grossProfit),
            operating_income: money(r.operatingIncome),
            net_income: money(r.netIncome),
            net_income_by_month: r.netIncomeByMonth?.map(money),
            comparison: r.comparison && {
              from: r.comparison.from,
              to: r.comparison.to,
              income: money(r.comparison.income),
              expenses: money(r.comparison.expenses),
              net_income: money(r.comparison.netIncome),
            },
            url: link(env, ctx, `/reports/profit-and-loss?from=${r.from}&to=${r.to}`),
          };
        }
        case 'balance_sheet': {
          const r = await balanceSheet(ctx, { asOf: i.as_of ?? to });
          return {
            report: 'Balance sheet',
            as_of: r.asOf,
            sections: r.sections.map(section),
            total_assets: money(r.totalAssets),
            total_liabilities: money(r.totalLiabilities),
            total_equity: money(r.totalEquity),
            balanced: r.difference === 0,
            url: link(env, ctx, `/reports/balance-sheet?asOf=${r.asOf}`),
          };
        }
        case 'trial_balance': {
          const r = await trialBalance(ctx, { asOf: i.as_of ?? to });
          return {
            report: 'Trial balance',
            as_of: r.asOf,
            rows: r.rows.map((x) => ({ account: `${x.code} ${x.name}`, debit: money(x.debit), credit: money(x.credit) })),
            total_debit: money(r.totalDebit),
            total_credit: money(r.totalCredit),
            balanced: r.balanced,
          };
        }
        case 'general_ledger': {
          const r = await generalLedger(ctx, { from, to, accountId: i.account_id, limitPerAccount: i.account_id ? 500 : 50 });
          return {
            report: 'General ledger',
            from: r.from,
            to: r.to,
            note: i.account_id ? undefined : 'Showing at most the last 50 lines per account; pass account_id for one account in full.',
            accounts: r.accounts.map((a) => ({
              account: `${a.code} ${a.name}`,
              opening_balance: money(a.openingBalance),
              closing_balance: money(a.closingBalance),
              lines: a.lines.map((l) => ({
                date: l.date,
                entry: l.entryNumber,
                entry_id: l.entryId,
                memo: l.lineMemo ?? l.memo,
                contact: l.contactName,
                debit: l.debit ? money(l.debit) : null,
                credit: l.credit ? money(l.credit) : null,
                balance: money(l.balance),
              })),
            })),
          };
        }
        case 'spend_by_vendor': {
          const rows = await spendByVendor(ctx, { from, to });
          return { report: 'Spend by vendor', from, to, vendors: rows.map((v) => ({ vendor: v.name, total: money(v.total), entries: v.count })) };
        }
      }
    },
  }),
  tool({
    name: 'get_cash_summary',
    title: 'Cash, burn and runway',
    description:
      'Cash by account, money in and out this month, average monthly net over the last three months, and runway. Cash counts bank activity still waiting in review, so it matches what the bank reports; in_review says how much of it is not in the ledger yet.',
    scope: 'read',
    input: {},
    run: async (ctx, _i, env) => {
      const c = await cashSummary(ctx);
      return {
        as_of: c.asOf,
        total_cash: money(c.totalCash),
        in_review: { transactions: c.cashTransactionsInReview, net: money(c.cashNotYetPosted) },
        accounts: c.accounts.map((a) => ({
          account: `${a.code} ${a.name}`,
          balance: money(a.balance),
          not_yet_posted: money(a.notYetPosted),
        })),
        credit_cards_owed: money(c.creditCardsOwed),
        of_which_not_yet_posted: money(c.cardsNotYetPosted),
        investments: money(c.investments.total),
        this_month: { money_in: money(c.thisMonth.moneyIn), money_out: money(c.thisMonth.moneyOut), net: money(c.thisMonth.net) },
        average_monthly_net: money(c.averageMonthlyNet),
        runway_months: c.runwayMonths,
        cash_30_days_ago: money(c.trend.at(-31)?.cash ?? c.totalCash),
        url: link(env, ctx, ''),
      };
    },
  }),
  tool({
    name: 'check_balances',
    title: 'Books versus bank',
    description:
      'Compares each connected account\'s ledger balance with the balance the institution reports. A non-zero difference means something is missing, duplicated or miscategorized. posted_on_reversed_entries counts bank lines marked posted whose entry was reversed, which nothing books.',
    scope: 'read',
    input: {},
    run: async (ctx) =>
      (await balanceCheck(ctx)).map((b) => ({
        account: b.name,
        kind: b.kind,
        bank_reports: b.reported == null ? null : money(b.reported),
        ledger: money(b.ledger),
        not_yet_posted: money(b.unposted),
        difference: b.difference == null ? null : money(b.difference),
        in_step: b.difference === 0 && b.onReversedEntries.count === 0,
        // lines marked posted that nothing books: their entry was reversed. check_books lists them.
        posted_on_reversed_entries: b.onReversedEntries.count,
        posted_on_reversed_entries_total: money(b.onReversedEntries.total),
      })),
  }),
  tool({
    name: 'find_transfer_candidates',
    title: 'Possible internal transfers',
    description: 'Pairs of unposted transactions that look like one movement between the company\'s own accounts.',
    scope: 'read',
    input: {},
    run: async (ctx) =>
      (await findTransferCandidates(ctx)).map((p) => ({ out: txnView(p.out), in: txnView(p.in), days_apart: p.daysApart })),
  }),
  tool({
    name: 'list_proposals',
    title: 'Proposals',
    description: 'Changes waiting for approval, or already decided, with reviewer comments. Check here for feedback on your earlier proposals.',
    scope: 'read',
    input: {
      status: z.enum(['open', 'approved', 'rejected', 'superseded']).optional(),
      change_set: z.string().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    run: async (ctx, i, env) =>
      (await listProposals(ctx, { status: i.status, changeSet: i.change_set, limit: i.limit ?? 50 })).map((p) => proposalView(p, env, ctx)),
  }),
  tool({
    name: 'list_rules',
    title: 'Categorization rules',
    description: 'Rules that categorize transactions automatically, with how many each has matched.',
    scope: 'read',
    input: {},
    run: async (ctx) =>
      (await listRules(ctx)).map((r) => ({
        id: r.id,
        name: r.name,
        active: r.isActive,
        conditions: r.conditions,
        account_id: r.actions.accountId,
        contact: r.actions.contactName ?? null,
        matches: r.matchCount,
      })),
  }),
  tool({
    name: 'list_contacts',
    title: 'Customers and vendors',
    description: 'Every customer and vendor with the number of entries that mention them.',
    scope: 'read',
    input: {},
    run: async (ctx) => listContacts(ctx),
  }),
  tool({
    name: 'get_close_status',
    title: 'Month-end close checklist',
    description: 'The close checklist for a month and what blocks each step. Locking a period is always done by a person.',
    scope: 'read',
    input: { month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('YYYY-MM. Defaults to last month.') },
    run: async (ctx, i) => closeStatus(ctx, i.month ?? addMonths(startOfMonth(isoDate()), -1).slice(0, 7)),
  }),

  tool({
    name: 'get_tax_status',
    title: 'Corporate tax return status',
    description:
      'Where a year’s corporate tax returns stand: what is still open, which returns there are, and the accounts and adjustments waiting for a person. Tax IDs, owners and documents are never included. A person answers questions, approves, signs and files in Ducat; you cannot.',
    scope: 'read',
    input: { year: z.number().int().optional().describe('The tax year. Defaults to the one being worked on.') },
    run: async (ctx, i, env) => {
      const s = await taxStatus(ctx, i.year);
      return { ...s, adjustmentsWaiting: s.adjustmentsWaiting.map((a) => ({ ...a, amount: money(a.amount) })), url: link(env, ctx, `/taxes/${s.year}`) };
    },
  }),
  tool({
    name: 'propose_tax_line',
    title: 'Suggest where an account goes on the tax return',
    description: 'Suggest the Form 1120 line an account belongs on, from the lines get_tax_status lists. It waits for a person to approve, and never changes a line a person has chosen.',
    scope: 'propose',
    input: { account: z.string().describe('Account code or id.'), line: z.string().describe('The key of a line from get_tax_status.'), reason: z.string().min(1).max(500) },
    run: async (ctx, i, env) => {
      const account = await getAccount(ctx, i.account);
      await proposeTaxMapping(ctx, { accountId: account.id, line: i.line, reason: i.reason });
      return { suggested: true, account: `${account.code} ${account.name}`, line: i.line, review_url: link(env, ctx, '/taxes') };
    },
  }),
  tool({
    name: 'propose_tax_adjustment',
    title: 'Suggest a difference between the books and the tax return',
    description: 'Suggest an adjustment to taxable income, with the reason. It is kept beside the books, changes no entry, and waits for a person to approve or decline it.',
    scope: 'propose',
    input: {
      year: z.number().int(),
      label: z.string().min(1).max(200),
      amount: amount('What it does to taxable income: positive raises it, negative lowers it.'),
      reason: z.string().min(1).max(2000),
    },
    run: async (ctx, i, env) => {
      await proposeTaxAdjustment(ctx, i.year, { label: i.label, amount: parseMoney(i.amount), reason: i.reason });
      return { suggested: true, review_url: link(env, ctx, `/taxes/${i.year}/adjustments`) };
    },
  }),

  tool({
    name: 'preview_change_set',
    title: 'Preview a change set',
    description:
      'What approving every open proposal in a change set would do to the books: the change in net income and in each account, and how many transactions move from where to where. Nothing posts.',
    scope: 'read',
    input: { change_set: z.string() },
    run: async (ctx, i, env) => {
      const p = await changeSetImpact(ctx, i.change_set);
      return {
        change_set: p.changeSet,
        open_proposals: p.open,
        ...impactView(p),
        moves: p.moves.slice(0, 40).map((m) => ({ ...m, amount: money(m.amount) })),
        other_changes: p.other,
        url: link(env, ctx, '/proposals'),
      };
    },
  }),
  tool({
    name: 'book_history',
    title: 'What changed the books',
    description:
      'The history of the books, newest first: each run of entries someone posted, imports, restores and named save points. To take one change back and leave the rest, pass its change_id to preview_undo, however old it is. restore_to is for putting the whole books back to just before it, or to a save point, with preview_restore.',
    scope: 'read',
    input: {
      before: z.string().optional().describe('next from an earlier call, for older changes.'),
      limit: z.number().int().min(1).max(100).optional(),
    },
    run: async (ctx, i, env) => {
      const h = await bookHistory(ctx, { before: i.before, limit: i.limit });
      return {
        earliest_restore: h.since,
        changes: h.items.map((c) => ({
          change_id: c.kind === 'save_point' ? undefined : c.key, what: c.title, kind: c.kind, by: c.actorLabel, channel: c.channel, started_at: c.startedAt, ended_at: c.endedAt,
          entries_posted: c.posted, entries_reversed: c.reversed, separate_changes: c.changes, can_undo: c.undoable, restore_to: c.point,
        })),
        next: h.next,
        url: link(env, ctx, '/history'),
      };
    },
  }),
  tool({
    name: 'build_chart',
    title: 'Make a chart',
    description:
      'Draw a chart and keep it, so it can be sent as an image (get_chart_image) or opened again. Prefer a named source: it reads the figures from the ledger itself. ' +
      'cash_trend is total cash over the last 90 days to `to`; net_income_by_month and income_and_expenses_by_month cover from..to by month; spend_by_vendor and expenses_by_account rank the largest from..to, `top` of them; ' +
      'revenue is daily revenue stacked by revenue sub-account in shades of green (from defaults to 30 days back); ' +
      'merchant_by_month is one merchant or payer over time, every bank and card transaction whose merchant or description contains `text`, by month (from defaults to a year back). ' +
      'Use source "custom" only for something no named source covers, with figures you got from other tools in this conversation, never estimated.',
    scope: 'read',
    input: {
      source: z.enum([...CHART_SOURCES, 'custom']),
      from: date('Start of the period. Defaults to the first of the month five months back.').optional(),
      to: date('End of the period. Defaults to today.').optional(),
      top: z.number().int().min(1).max(15).optional().describe('For the ranked sources: how many to show. Defaults to 8.'),
      text: z.string().max(100).optional().describe('For merchant_by_month: the name to match, such as "stripe" or "aws".'),
      title: z.string().max(80).optional().describe('A title in place of the source\'s own; required for custom.'),
      subtitle: z.string().max(120).optional().describe('For custom: the period or what the figures cover.'),
      kind: z.enum(CHART_KINDS).optional().describe('For custom: line or area over time, column for periods or a few side by side, bar for a ranked list, revenue for stacked daily bars in shades of green.'),
      unit: z.enum(['money', 'number', 'percent']).optional().describe('For custom. Money is in whole currency units, such as 1234.56.'),
      series: z.array(chartSeries).max(6).optional().describe('For custom: up to six series sharing the same labels. A label is a day (YYYY-MM-DD), a month (YYYY-MM) or a name.'),
    },
    run: async (ctx, i, env) => {
      const spec =
        i.source === 'custom'
          ? {
              kind: i.kind ?? 'column',
              title: i.title ?? 'Chart',
              subtitle: i.subtitle,
              unit: i.unit ?? 'money',
              series: i.series ?? [],
              source: 'custom',
            }
          : await chartFromSource(ctx, { source: i.source, from: i.from, to: i.to, top: i.top, text: i.text, title: i.title });
      const chart = await createChart(ctx, spec);
      return {
        chart_id: chart.id,
        title: chart.spec.title,
        subtitle: chart.spec.subtitle ?? null,
        kind: chart.spec.kind,
        unit: chart.spec.unit,
        currency: chart.spec.currency ?? null,
        series: summarizeChart(chart.spec),
        image_url: `${env.webUrl}/api/c/${ctx.companyId}/charts/${chart.id}/image.png`,
      };
    },
  }),

  tool({
    name: 'link_to_page',
    title: 'Link to a page in Ducat',
    description:
      'Make a short link that opens a page of Ducat with its filters set, for the person to tap: the transactions matching a search, a report for a period, an account, a proposal. ' +
      'In a message it unfurls into a preview: pass chart_id from build_chart and the preview is that chart, otherwise a card with the title. ' +
      'Make one when there is a page that shows what was asked, so the person can see the detail behind the answer.',
    scope: 'read',
    input: {
      page: z
        .enum(LINK_PAGES)
        .describe(
          'transactions: bank and card transactions, filtered. profit_and_loss and balance_sheet and cash: those reports. account: one ledger account and its lines. bank_accounts: connected banks and balances. proposals: waiting changes, or one with proposal_id. close: a month\'s close. entry: one journal entry. home: the overview.',
        ),
      title: z.string().min(1).max(80).describe('What the preview says, such as "Stripe payouts, 2026".'),
      description: z.string().max(160).optional().describe('One line under the title, such as "41 payouts, $1.9M in total".'),
      chart_id: uuid('A chart from build_chart, to be the preview picture.').optional(),
      tab: z.enum(TRANSACTION_TABS).optional().describe('For transactions: review is the queue waiting for a person; all is every status, the default when searching.'),
      text: z.string().max(100).optional().describe('For transactions: search the merchant and description.'),
      source_account_id: uuid('For transactions: one connected account, from get_company.').optional(),
      min_amount: z.number().positive().optional().describe('For transactions: only amounts this size or larger either way, in whole currency units.'),
      transaction_id: uuid('For transactions: open this one.').optional(),
      from: date('Start of the period.').optional(),
      to: date('End of the period.').optional(),
      as_of: date('For balance_sheet and cash: the day. Defaults to today.').optional(),
      by_month: z.boolean().optional().describe('For profit_and_loss: a column per month.'),
      month: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('For close: YYYY-MM.'),
      account_id: uuid('For account: a ledger account id from list_accounts.').optional(),
      proposal_id: uuid('For proposals: one proposal.').optional(),
      entry_id: uuid('For entry: the journal entry.').optional(),
    },
    run: async (ctx, i, env) => {
      const link = await createPageLink(ctx, {
        page: i.page,
        title: i.title,
        description: i.description,
        chartId: i.chart_id,
        tab: i.tab,
        text: i.text,
        sourceAccountId: i.source_account_id,
        minAmount: i.min_amount,
        transactionId: i.transaction_id,
        from: i.from,
        to: i.to,
        asOf: i.as_of,
        byMonth: i.by_month,
        month: i.month,
        accountId: i.account_id,
        proposalId: i.proposal_id,
        entryId: i.entry_id,
      });
      return { url: `${env.webUrl.replace(/\/$/, '')}/l/${link.token}`, opens: link.path, preview: link.chartId ? 'the chart' : 'a title card' };
    },
  }),

  tool({
    name: 'check_books',
    title: 'Check the books for problems',
    description:
      'Find what is wrong with the books now: an account that disagrees with its bank, a card showing the company is owed money, money left in Uncategorized, unmatched transfers, an old review queue. Each comes with its figures. Use it when asked whether anything is wrong, before a close, or before fixing.',
    scope: 'read',
    input: {},
    run: async (ctx) => ({ problems: await checkBooks(ctx) }),
  }),

  tool({
    name: 'make_view',
    title: 'Make a view for the answer',
    description:
      'Write a short page for this answer and get a link that opens it in Ducat: text, figures, interactive charts and lists of transactions together. ' +
      'Use it when an answer has several parts worth seeing at once (a trend and the transactions behind it, a few figures side by side); for one page of the app as it is, use link_to_page. ' +
      'In a message the link unfurls into the view\'s first chart, or a card with its title.\n\n' +
      'The markup is markdown (headings, bold, lists, short paragraphs) with these components, each on a line of its own:\n' +
      '<Stat label="Paid out" value="$162,449" note="Oct 16 to Dec 11" tone="down" />  a figure; consecutive stats sit in a row. tone (up or down) is optional.\n' +
      '<Chart source="merchant_by_month" text="stripe" from="2026-01-01" to="2026-12-11" />  an interactive chart drawn from the books; source as in build_chart (top for the spending sources, title to rename it). Or <Chart id="<chart_id>" /> for a chart from build_chart.\n' +
      '<Transactions text="stripe" from="2026-10-16" to="2026-12-11" account="<source_account_id>" min="25000" tab="all" limit="10" title="Latest payouts" />  a live list of transactions, every attribute optional; min is in whole currency units; tab is review, proposed, posted, excluded or all (the default).\n' +
      '<Link page="profit_and_loss" from="2026-11-01" to="2026-11-30">Open the P&L</Link>  a button to a page, with the pages and filters of link_to_page (text, from, to, as_of, account, min, tab, month, account_id, proposal_id, entry_id, txn, by_month).\n' +
      'Nothing else: no HTML, no scripts. Figures you write in text or a Stat must come from the tools. The title is shown as the page\'s heading, so do not repeat it. Keep it short: a line or two, then the components; ## subheadings between sections are fine.',
    scope: 'read',
    input: {
      title: z.string().min(1).max(80).describe('The view\'s heading and its preview title, such as "Stripe payouts this fall".'),
      description: z.string().max(160).optional().describe('One line under the title in the preview.'),
      markup: z.string().min(1).max(12000).describe('The view, in the markup described above.'),
    },
    run: async (ctx, i, env) => {
      const { view, link } = await createView(ctx, { title: i.title, description: i.description, markup: i.markup });
      return {
        url: `${env.webUrl.replace(/\/$/, '')}/l/${link.token}`,
        opens: link.path,
        blocks: view.blocks.map((b) => b.type),
        preview: link.chartId ? 'the first chart' : 'a title card',
      };
    },
  }),

  // ------------------------------------------------------------------ propose
  tool({
    name: 'propose_categorization',
    title: 'Propose categories for transactions',
    description:
      'Propose an account for one or many transactions in the review queue. Nothing posts until a person approves. Group related items with change_set so they are reviewed together.',
    scope: 'propose',
    input: {
      items: z
        .array(
          z.object({
            transaction_id: uuid('Transaction id from list_review_queue.'),
            ...categorization,
            reasoning: z.string().describe('One line on why this account.'),
            confidence: z.number().min(0).max(1).optional(),
          }),
        )
        .min(1)
        .max(100),
      change_set: z.string().max(80).optional().describe('A short label grouping these proposals, e.g. "october-cleanup".'),
    },
    run: async (ctx, i, env) => {
      const accounts = new Map((await listAccounts(ctx, { includeInactive: true })).map((a) => [a.id, a.name]));
      const created: unknown[] = [];
      const failed: { transaction_id: string; error: string }[] = [];
      for (const item of i.items) {
        try {
          const target = item.account_id ? accounts.get(item.account_id) : 'a split';
          const p = await createProposal(ctx, {
            kind: 'categorize',
            payload: { transactionId: item.transaction_id, ...toCategorize(item) },
            summary: `Categorize as ${target ?? 'unknown account'}`,
            reasoning: item.reasoning,
            confidence: item.confidence ?? null,
            changeSet: i.change_set ?? null,
          });
          created.push({ proposal_id: p.id, transaction_id: item.transaction_id, would_post: proposalView(p, env, ctx).would_post });
        } catch (err) {
          if (!(err instanceof FlorinError)) throw err;
          failed.push({ transaction_id: item.transaction_id, error: err.message });
        }
      }
      return {
        created: created.length,
        failed,
        proposals: created,
        next: 'A person approves these in the app. Use list_proposals to see comments or decisions.',
        url: link(env, ctx, '/proposals'),
      };
    },
  }),
  tool({
    name: 'get_crypto_transaction',
    title: 'One crypto transaction, as it was booked',
    description:
      "What moved in an on-chain transaction (tokens, amounts, value, cost basis, gain) and the balanced ledger lines for it, each with the Ducat account it is booked to (null while unmapped). A wallet's feed transaction names it as crypto_transaction_id.",
    scope: 'read',
    input: { crypto_transaction_id: uuid('From a wallet transaction, or list_crypto_transactions.') },
    run: async (ctx, i) => {
      const t = await getCryptoTransaction(ctx, i.crypto_transaction_id);
      return {
        ...t,
        payment: t.payment && { ...t.payment, amount: money(t.payment.amount) },
        transfers: t.transfers.map((x) => ({ ...x, value: x.value == null ? null : money(x.value), basis: x.basis == null ? null : money(x.basis), gain: x.gain == null ? null : money(x.gain) })),
        lines: t.lines.map((l) => ({ crypto_account: l.awakenAccount.name, ducat_account: l.account ? `${l.account.code} ${l.account.name}` : null, debit: money(l.debit), credit: money(l.credit), asset: l.assetSymbol, amount: l.amount })),
      };
    },
  }),
  tool({
    name: 'categorize_crypto_transaction',
    title: 'Say what a crypto payment was for',
    description:
      'Books what was sent to or received from outside the wallets in one crypto transaction to an account, such as a marketing expense. Its gain or loss and network fee stay where they are, and the choice holds when the cost basis is recalculated. Leave account_id null to put it back in Crypto Clearing. A swap has nothing to categorize.',
    scope: 'post',
    input: {
      crypto_transaction_id: uuid('From a wallet transaction, or list_crypto_transactions.'),
      account_id: uuid('The Ducat account it was for.').nullable(),
    },
    run: async (ctx, i) => {
      const t = await categorizeCrypto(ctx, i.crypto_transaction_id, i.account_id);
      return { id: t.id, status: t.status, entry_id: t.entryId, payment: t.payment && { ...t.payment, amount: money(t.payment.amount) } };
    },
  }),
  tool({
    name: 'list_crypto_transactions',
    title: 'Crypto transactions by status',
    description:
      'On-chain transactions booked from the crypto ledger. needs_mapping: one of its crypto accounts has no Ducat account yet (see list_crypto_accounts); closed: it falls in a closed month; unbalanced: its lines do not add up; excluded: spam, hidden or removed.',
    scope: 'read',
    input: {
      status: z.enum(['booked', 'needs_mapping', 'closed', 'excluded', 'unbalanced']).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    },
    run: async (ctx, i) => (await listCryptoTransactions(ctx, i)).map((t) => ({ ...t, value: money(t.value) })),
  }),
  tool({
    name: 'list_crypto_accounts',
    title: 'Crypto accounts and where each one goes',
    description:
      "The crypto ledger's accounts for this company's wallets, each with the Ducat account it is booked to: target wallet (the wallet's own account under Digital Assets), account (a chosen account), or null (not mapped; its transactions wait). Unmapped first.",
    scope: 'read',
    input: {},
    run: async (ctx) => listCryptoAccounts(ctx),
  }),
  tool({
    name: 'map_crypto_account',
    title: 'Map a crypto account',
    description:
      "Says where one of the crypto ledger's accounts goes in the chart of accounts. Every crypto transaction that uses it is booked, or reversed and booked again, to match. target wallet sends asset lines to each wallet's own account.",
    scope: 'post',
    input: {
      crypto_account_id: uuid('From list_crypto_accounts.'),
      target: z.enum(['wallet', 'account']).nullable(),
      account_id: uuid('The Ducat account, when target is account.').optional(),
    },
    run: async (ctx, i) => {
      if (i.target === 'account' && !i.account_id) throw new FlorinError('validation', 'Give account_id with target account.');
      const to = i.target === 'account' ? { target: 'account' as const, accountId: i.account_id! } : i.target === 'wallet' ? { target: 'wallet' as const } : { target: null };
      return mapCryptoAccount(ctx, i.crypto_account_id, to);
    },
  }),
  tool({
    name: 'sync_crypto_ledger',
    title: "Sync a wallet's ledger",
    description:
      "Reads every crypto transaction Ducat holds again from its source, 200 at a time, whatever its ledger version, along with the crypto accounts, and reads the wallets again. What changed (a recalculated cost basis, a removed transaction) is reversed and booked again. Use after cost basis is recalculated, or when the books look out of step with a wallet. connection_id is a wallet connection from list_connections.",
    scope: 'post',
    input: { connection_id: uuid('A crypto wallet connection, from list_connections.') },
    run: async (ctx, i) => {
      const r = await syncConnection(ctx, i.connection_id, { resyncLedger: true });
      return { new_transactions: r.newTransactions, ...r.ledger };
    },
  }),
  tool({
    name: 'propose_crypto_revaluation',
    title: 'Revalue crypto to what the wallets hold',
    description:
      'Crypto is kept at fair value. Proposes one journal entry that books each wallet\'s gain or loss since its lines came in to Unrealized Gain (Loss) on Digital Assets (7310), so each wallet\'s books match what it holds. Lines waiting for review are counted as booked. Nothing posts until a person approves; asking again for the same changes on the same day finds the same proposal.',
    scope: 'propose',
    input: {
      date: date('The day of the entry. Defaults to today.').optional(),
      change_set: z.string().max(80).optional(),
    },
    run: async (ctx, i, env) => {
      const r = await proposeDigitalAssetRevaluation(ctx, { date: i.date, changeSet: i.change_set });
      return {
        date: r.date,
        total: money(r.total),
        wallets: r.lines.map((l) => ({ account: l.name, holds: money(l.reported), booked: money(l.booked), change: money(l.change) })),
        proposal: r.proposal ? proposalView(r.proposal, env, ctx) : null,
        ...(r.proposal ? {} : { note: 'Every wallet already matches what it holds.' }),
      };
    },
  }),
  tool({
    name: 'propose_recategorize',
    title: 'Propose a correction to a posted transaction',
    description: 'Propose moving an already-posted transaction to a different account. Approval reverses the old entry and posts a new one; the original is never edited.',
    scope: 'propose',
    input: {
      transaction_id: uuid('A posted transaction.'),
      ...categorization,
      reasoning: z.string(),
      change_set: z.string().max(80).optional(),
    },
    run: async (ctx, i, env) =>
      proposalView(
        await createProposal(ctx, {
          kind: 'recategorize',
          payload: { transactionId: i.transaction_id, ...toCategorize(i) },
          summary: 'Recategorize a posted transaction',
          reasoning: i.reasoning,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      ),
  }),
  tool({
    name: 'propose_bulk_change',
    title: 'Propose changing many posted transactions',
    description:
      'Propose one change across every posted transaction that matches: another account, another vendor, or both, such as "everything from Acme Inc is Acme LLC" or "move GitHub from Hosting to Software". ' +
      'They go into one change set for a person to review and approve together; splits, memos, tags and classes stay. Up to 500 at once. Follow with preview_change_set and tell the person what it adds up to. ' +
      'For transactions still in the review queue use propose_bulk_categorization.',
    scope: 'propose',
    input: {
      vendor: z.string().optional().describe('Only transactions with this vendor or customer now, by exact name (see list_contacts).'),
      from_account_id: uuid('Only transactions in this account now. In a split one, only that part moves.').optional(),
      text: z.string().optional().describe('Matches the bank description or merchant.'),
      from: date('Earliest date.').optional(),
      to: date('Latest date.').optional(),
      new_account_id: uuid('The account to move them to.').optional(),
      new_vendor: z.string().max(200).optional().describe('The vendor or customer to put them under.'),
      reasoning: z.string().describe('Why, in a sentence the reviewer will read.'),
      change_set: z.string().min(1).max(80).describe('A short name for this set of changes, e.g. "github-to-software".'),
      limit: z.number().int().min(1).max(500).optional(),
    },
    run: async (ctx, i, env) => {
      const r = await proposeBulkChange(
        ctx,
        { vendor: i.vendor, fromAccountId: i.from_account_id, text: i.text, from: i.from, to: i.to, limit: i.limit },
        { accountId: i.new_account_id, vendor: i.new_vendor },
        { changeSet: i.change_set, reasoning: i.reasoning },
      );
      return { change_set: r.changeSet, matched: r.matched, proposed: r.proposed, total_amount: money(r.totalAmount), skipped: r.skipped, url: link(env, ctx, '/proposals') };
    },
  }),
  tool({
    name: 'propose_amortization',
    title: 'Propose spreading a payment over months',
    description:
      'Propose amortizing a payment for several months (an annual software plan, prepaid insurance or rent): approval books it to Prepaid Expenses and posts one entry a month, dated the last day of each, moving an equal share into the expense. Works on a transaction that is waiting for review or already posted.',
    scope: 'propose',
    input: {
      transaction_id: uuid('The payment, money going out.'),
      expense_account_id: uuid('The expense account each month goes to.'),
      months: z.number().int().min(2).max(120).describe('How many months it covers, such as 3, 6 or 12.'),
      start_date: date('Any day in the first month it covers. Usually the payment date.'),
      prepaid_account_id: uuid('The asset it waits in. Leave out for the company\'s Prepaid Expenses account.').optional(),
      memo: z.string().max(200).optional(),
      reasoning: z.string(),
      change_set: z.string().max(80).optional(),
    },
    run: async (ctx, i, env) =>
      proposalView(
        await createProposal(ctx, {
          kind: 'amortize',
          payload: {
            transactionId: i.transaction_id,
            expenseAccountId: i.expense_account_id,
            months: i.months,
            startDate: i.start_date,
            prepaidAccountId: i.prepaid_account_id ?? null,
            memo: i.memo ?? null,
          },
          summary: `Spread a payment over ${i.months} months`,
          reasoning: i.reasoning,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      ),
  }),
  tool({
    name: 'get_amortization',
    title: 'See how a payment is spread',
    description:
      'The amortization schedule spreading a payment over months, if it has one: the expense and prepaid accounts, the months, and each monthly entry with its date and amount. Give the transaction or the schedule.',
    scope: 'read',
    input: {
      transaction_id: uuid('The payment.').optional(),
      schedule_id: uuid('The schedule, if you have its id instead.').optional(),
    },
    run: async (ctx, i, env) => {
      if (!i.transaction_id && !i.schedule_id) throw new FlorinError('validation', 'Give transaction_id or schedule_id.');
      const s = i.schedule_id ? await getAmortization(ctx, i.schedule_id) : await amortizationForTransaction(ctx, i.transaction_id!);
      if (!s) return { amortized: false, transaction_id: i.transaction_id };
      return { amortized: s.status === 'active', ...amortizationView(s), link: link(env, ctx, `/transactions?tab=all&txn=${s.transactionId}`) };
    },
  }),
  tool({
    name: 'propose_undo_amortization',
    title: 'Propose undoing an amortization',
    description:
      'Propose undoing how a payment is spread over months: approval reverses every monthly entry and books the whole payment straight to the expense. ' +
      'A spread payment cannot be recategorized or reversed until this is done, so to change one, propose this, then propose the new treatment once it is approved.',
    scope: 'propose',
    input: {
      schedule_id: uuid('The schedule, from get_amortization.'),
      reasoning: z.string(),
      change_set: z.string().max(80).optional(),
    },
    run: async (ctx, i, env) => {
      const s = await getAmortization(ctx, i.schedule_id);
      if (s.status !== 'active') throw new FlorinError('conflict', 'This amortization was already undone.');
      return proposalView(
        await createProposal(ctx, {
          kind: 'unamortize',
          payload: { scheduleId: s.id, transactionId: s.transactionId, expenseAccountId: s.expenseAccountId },
          summary: `Stop spreading a payment over ${s.months} months`,
          reasoning: i.reasoning,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      );
    },
  }),
  tool({
    name: 'propose_journal_entry',
    title: 'Propose a journal entry',
    description: 'Propose a manual journal entry such as an accrual, depreciation or a correction. Debits must equal credits.',
    scope: 'propose',
    input: {
      date: date('Entry date.'),
      memo: z.string().min(1),
      lines: z.array(lineInput).min(2).max(50),
      reasoning: z.string(),
      change_set: z.string().max(80).optional(),
      idempotency_key: z.string().max(120).optional().describe('Reuse the same key when retrying so the proposal is not duplicated.'),
    },
    run: async (ctx, i, env) =>
      proposalView(
        await createProposal(ctx, {
          kind: 'journal_entry',
          payload: { date: i.date, memo: i.memo, lines: toLines(i.lines) },
          summary: i.memo,
          reasoning: i.reasoning,
          changeSet: i.change_set ?? null,
          idempotencyKey: i.idempotency_key ?? null,
        }),
        env,
        ctx,
      ),
  }),
  tool({
    name: 'propose_transfer',
    title: 'Propose matching an internal transfer',
    description: 'Propose that two transactions are the two sides of one transfer between the company\'s own accounts.',
    scope: 'propose',
    input: {
      transaction_id_a: uuid('One side.'),
      transaction_id_b: uuid('The other side.'),
      reasoning: z.string().optional(),
      change_set: z.string().max(80).optional(),
    },
    run: async (ctx, i, env) =>
      proposalView(
        await createProposal(ctx, {
          kind: 'transfer',
          payload: { transactionIdA: i.transaction_id_a, transactionIdB: i.transaction_id_b },
          summary: 'Match as an internal transfer',
          reasoning: i.reasoning ?? null,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      ),
  }),
  tool({
    name: 'propose_bulk_categorization',
    title: 'Propose categorizing all matching transactions',
    description:
      'Create categorization proposals for every unposted transaction in the review queue matching a filter (text, text_any, source_account_id, direction, dates, amounts) in one call instead of listing individual transaction IDs. Skips closed months.',
    scope: 'propose',
    input: {
      text: z.string().optional().describe('Matches merchant or description.'),
      text_any: z.array(z.string().min(1)).max(20).optional().describe('Matches if merchant or description contains any of these strings (e.g. ["USDC", "USDT", "PYUSD", "DAI"]).'),
      source_account_id: uuid('Limit to one connected account from get_company.').optional(),
      direction: z.enum(['in', 'out']).optional().describe('"in" for deposits/receives, "out" for payments/spend.'),
      from: date('Earliest date.').optional(),
      to: date('Latest date.').optional(),
      min_amount: amount('Smallest absolute amount.').optional(),
      max_amount: amount('Largest absolute amount.').optional(),
      account_id: uuid('Income, expense or balance-sheet account to categorize to.'),
      contact_name: z.string().optional(),
      memo: z.string().optional(),
      reasoning: z.string().optional(),
      change_set: z.string().max(80).optional().describe('A short label grouping these proposals, e.g. "stripe-revenue".'),
      limit: z.number().int().min(1).max(500).optional(),
    },
    run: async (ctx, i, env) => {
      const hasFilter =
        Boolean(i.text?.trim()) ||
        Boolean(i.text_any?.some((s) => s.trim())) ||
        Boolean(i.source_account_id) ||
        Boolean(i.direction) ||
        Boolean(i.from) ||
        Boolean(i.to) ||
        Boolean(i.min_amount) ||
        Boolean(i.max_amount);
      if (!hasFilter) throw new FlorinError('validation', 'Provide at least one filter before bulk-proposing.');
      const { transactions, total } = await listTransactions(ctx, {
        status: ['needs_review', 'proposed'],
        sourceAccountId: i.source_account_id,
        from: i.from,
        to: i.to,
        text: i.text,
        textAny: i.text_any,
        direction: i.direction,
        minAmount: i.min_amount ? Math.abs(parseMoney(i.min_amount)) : undefined,
        maxAmount: i.max_amount ? Math.abs(parseMoney(i.max_amount)) : undefined,
        limit: i.limit ?? 500,
      });
      const closed = await closedThrough(ctx);
      let proposed = 0;
      let totalAmount = 0;
      let skippedClosed = 0;
      const failed: { transactionId: string; date: string; description: string; error: string }[] = [];
      for (const txn of transactions) {
        if (txn.pending) continue;
        if (closed && txn.date <= closed) {
          skippedClosed++;
          continue;
        }
        try {
          await createProposal(ctx, {
            kind: 'categorize',
            payload: {
              transactionId: txn.id,
              accountId: i.account_id,
              contactName: i.contact_name,
              memo: i.memo,
            },
            summary: `Categorize ${txn.merchantName ?? txn.description} (${money(txn.amount)})`,
            reasoning: i.reasoning ?? null,
            changeSet: i.change_set ?? null,
          });
          proposed++;
          totalAmount += Math.abs(txn.amount);
        } catch (err) {
          failed.push({
            transactionId: txn.id,
            date: txn.date,
            description: txn.merchantName ?? txn.description,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      return {
        matched: total,
        proposed,
        total_amount: money(totalAmount),
        skipped_closed: skippedClosed,
        failed: failed.slice(0, 10),
        change_set: i.change_set ?? null,
        url: link(env, ctx, '/transactions'),
      };
    },
  }),
  tool({
    name: 'propose_rule',
    title: 'Propose a categorization rule',
    description: 'Propose a rule that categorizes future transactions automatically. The reply shows how many existing transactions it would have matched.',
    scope: 'propose',
    input: {
      name: z.string().min(1),
      text_contains: z.string().optional().describe('Case-insensitive match on merchant or description.'),
      direction: z.enum(['in', 'out']).optional(),
      source_account_id: uuid('Limit the rule to one connected account from get_company.').optional(),
      amount_min: amount('Smallest absolute amount.').optional(),
      amount_max: amount('Largest absolute amount.').optional(),
      account_id: uuid('Account the rule categorizes to.'),
      contact_name: z.string().optional(),
      reasoning: z.string().optional(),
      change_set: z.string().max(80).optional().describe('A short label grouping these proposals, e.g. "october-cleanup".'),
    },
    run: async (ctx, i, env) => {
      const conditions = {
        textContains: i.text_contains,
        direction: i.direction,
        sourceAccountId: i.source_account_id,
        amountMin: i.amount_min ? Math.abs(parseMoney(i.amount_min)) : undefined,
        amountMax: i.amount_max ? Math.abs(parseMoney(i.amount_max)) : undefined,
      };
      const preview = await previewRule(ctx, conditions);
      const p = await createProposal(ctx, {
        kind: 'rule',
        payload: { name: i.name, conditions, actions: { accountId: i.account_id, contactName: i.contact_name } },
        summary: `New rule: ${i.name}`,
        changeSet: i.change_set ?? null,
        reasoning: i.reasoning ?? `Would have matched ${preview.matchCount} existing transaction(s).`,
      });
      return { ...proposalView(p, env, ctx), would_match: preview.matchCount, sample: preview.sample.map((s) => ({ ...s, amount: money(s.amount) })) };
    },
  }),
  tool({
    name: 'propose_account_change',
    title: 'Propose a chart of accounts change',
    description: 'Propose creating, renaming or deactivating an account.',
    scope: 'propose',
    input: {
      op: z.enum(['create', 'rename', 'deactivate']),
      account_id: uuid('For rename and deactivate.').optional(),
      code: z.string().optional().describe('For create, e.g. "6250".'),
      name: z.string().optional().describe('For create and rename.'),
      type: z.enum(['asset', 'liability', 'equity', 'income', 'cogs', 'expense', 'other_income', 'other_expense']).optional(),
      parent_id: uuid('Optional parent account for create.').optional(),
      reasoning: z.string().optional(),
      change_set: z.string().max(80).optional().describe('A short label grouping these proposals, e.g. "october-cleanup".'),
    },
    run: async (ctx, i, env) => {
      let payload;
      if (i.op === 'create') {
        if (!i.code || !i.name || !i.type) throw new FlorinError('validation', 'create needs code, name and type.');
        payload = { op: 'create' as const, code: i.code, name: i.name, type: i.type, parentId: i.parent_id };
      } else if (i.op === 'rename') {
        if (!i.account_id || !i.name) throw new FlorinError('validation', 'rename needs account_id and name.');
        payload = { op: 'rename' as const, accountId: i.account_id, name: i.name };
      } else {
        if (!i.account_id) throw new FlorinError('validation', 'deactivate needs account_id.');
        payload = { op: 'deactivate' as const, accountId: i.account_id };
      }
      return proposalView(
        await createProposal(ctx, {
          kind: 'account_change',
          payload,
          summary: i.op === 'create' ? `Create account ${i.code} ${i.name}` : `${i.op === 'rename' ? 'Rename' : 'Deactivate'} an account`,
          reasoning: i.reasoning ?? null,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      );
    },
  }),
  tool({
    name: 'propose_reversal',
    title: 'Propose reversing an entry',
    description: 'Propose a reversing entry for a posted journal entry. The original stays in the ledger, linked to its reversal.',
    scope: 'propose',
    input: {
      entry_id: uuid('The entry to reverse.'),
      date: date('Date of the reversal. Defaults to the original date.').optional(),
      reasoning: z.string(),
      change_set: z.string().max(80).optional().describe('A short label grouping these proposals, e.g. "october-cleanup".'),
    },
    run: async (ctx, i, env) =>
      proposalView(
        await createProposal(ctx, {
          kind: 'reverse',
          payload: { entryId: i.entry_id, date: i.date },
          summary: 'Reverse a journal entry',
          reasoning: i.reasoning,
          changeSet: i.change_set ?? null,
        }),
        env,
        ctx,
      ),
  }),
  tool({
    name: 'update_proposal',
    title: 'Revise an open proposal',
    description: 'Change the summary or reasoning of an open proposal after review comments. To change what it posts, create a new proposal; the old one is superseded for the same transaction.',
    scope: 'propose',
    input: {
      proposal_id: uuid('The proposal.'),
      summary: z.string().optional(),
      reasoning: z.string().optional(),
    },
    run: async (ctx, i, env) =>
      proposalView(await updateProposal(ctx, i.proposal_id, { summary: i.summary, reasoning: i.reasoning }), env, ctx),
  }),
  tool({
    name: 'reply_to_review',
    title: 'Comment on a proposal',
    description: 'Add a comment to a proposal, for example to answer a reviewer\'s question.',
    scope: 'propose',
    input: { proposal_id: uuid('The proposal.'), body: z.string().min(1) },
    run: async (ctx, i, env) => proposalView(await commentOnProposal(ctx, i.proposal_id, i.body), env, ctx),
  }),
  tool({
    name: 'import_csv',
    title: 'Import a bank CSV',
    description:
      'Import transactions from CSV text with a header row (date, description, and amount or debit/credit). For a wallet or exchange export, optional "network" and "tx hash" columns are kept and link each row to a block explorer. They land in the review queue. Importing the same rows twice changes nothing.',
    scope: 'propose',
    input: {
      account_name: z.string().min(1).describe('Name of the bank account or card the file is from.'),
      kind: z.enum(['checking', 'savings', 'credit_card']).optional(),
      csv: z.string().min(1).describe('The CSV content.'),
    },
    run: async (ctx, i, env) => {
      const r = await importCsv(
        ctx,
        { accountName: i.account_name, kind: i.kind, csv: i.csv },
        { model: env.model, parser: env.parseTransactions },
      );
      return {
        imported: r.imported,
        duplicates_skipped: r.duplicates,
        parsed_by_ai: r.parsedByAi,
        posted_automatically: r.posted.length,
        waiting_for_review: r.queued.length,
        url: link(env, ctx, '/transactions'),
      };
    },
  }),

  // ------------------------------------------------------------------ post
  tool({
    name: 'approve_proposal',
    title: 'Approve a proposal',
    description: 'Apply an open proposal to the ledger. Needs the ledger:post scope.',
    scope: 'post',
    input: { proposal_id: uuid('The proposal.'), comment: z.string().optional() },
    run: async (ctx, i, env) => proposalView(await approveProposal(ctx, i.proposal_id, { comment: i.comment }), env, ctx),
  }),
  tool({
    name: 'approve_change_set',
    title: 'Approve a whole change set',
    description: 'Apply every open proposal in a change set, all or nothing. Needs the ledger:post scope.',
    scope: 'post',
    input: { change_set: z.string() },
    run: async (ctx, i) => {
      const done = await approveChangeSet(ctx, i.change_set);
      return { approved: done.length };
    },
  }),
  tool({
    name: 'reject_change_set',
    title: 'Reject a whole change set',
    description: 'Turn down every open proposal in a change set. Nothing posts. Needs the ledger:post scope.',
    scope: 'post',
    input: { change_set: z.string(), comment: z.string().optional() },
    run: async (ctx, i) => ({ rejected: await rejectChangeSet(ctx, i.change_set, { comment: i.comment }) }),
  }),
  tool({
    name: 'reject_proposal',
    title: 'Reject a proposal',
    description: 'Reject an open proposal with a reason. Needs the ledger:post scope.',
    scope: 'post',
    input: { proposal_id: uuid('The proposal.'), comment: z.string().optional() },
    run: async (ctx, i, env) => proposalView(await rejectProposal(ctx, i.proposal_id, { comment: i.comment }), env, ctx),
  }),
  tool({
    name: 'categorize_transaction',
    title: 'Categorize and post a transaction',
    description: 'Post a transaction from the review queue straight to the ledger. Needs the ledger:post scope; without it, use propose_categorization.',
    scope: 'post',
    input: { transaction_id: uuid('Transaction in the review queue.'), ...categorization, reasoning: z.string().optional() },
    run: async (ctx, i) =>
      txnView(
        await categorizeTransaction(ctx, i.transaction_id, {
          ...toCategorize(i),
          explanation: i.reasoning ? `${ctx.actor.label}: ${i.reasoning}` : null,
        }),
      ),
  }),
  tool({
    name: 'review_matching_transactions',
    title: 'Categorize and post all matching transactions',
    description:
      'Bulk-review and post every unposted transaction in the review queue matching a filter (text, text_any, source_account_id, direction, from/to dates, amounts) to one account in a single call. Optionally creates a categorization rule for future transactions. Needs the ledger:post scope.',
    scope: 'post',
    input: {
      text: z.string().optional().describe('Case-insensitive match on merchant or description (e.g. "Stripe").'),
      text_any: z.array(z.string().min(1)).max(20).optional().describe('Matches if merchant or description contains any of these strings (e.g. ["USDC", "USDT", "PYUSD", "DAI"]).'),
      source_account_id: uuid('Limit to one connected account from get_company.').optional(),
      direction: z.enum(['in', 'out']).optional().describe('"in" for deposits/receives (amount > 0), "out" for payments/spend (amount < 0).'),
      from: date('Earliest transaction date.').optional(),
      to: date('Latest transaction date.').optional(),
      min_amount: amount('Smallest absolute amount.').optional(),
      max_amount: amount('Largest absolute amount.').optional(),
      account_id: uuid('Ledger account to categorize matching transactions to.'),
      contact_name: z.string().optional(),
      memo: z.string().optional(),
      reasoning: z.string().optional(),
      create_rule: z.boolean().optional().describe('Also create an active rule for future matching transactions (uses text, direction, source_account_id, min/max amount).'),
      rule_name: z.string().optional().describe('Name for the rule when create_rule is true.'),
      limit: z.number().int().min(1).max(1000).optional(),
    },
    run: async (ctx, i, env) => {
      const result = await categorizeMatchingTransactions(
        ctx,
        {
          text: i.text,
          textAny: i.text_any,
          sourceAccountId: i.source_account_id,
          direction: i.direction,
          from: i.from,
          to: i.to,
          minAmount: i.min_amount ? Math.abs(parseMoney(i.min_amount)) : undefined,
          maxAmount: i.max_amount ? Math.abs(parseMoney(i.max_amount)) : undefined,
          limit: i.limit,
        },
        {
          accountId: i.account_id,
          contactName: i.contact_name,
          memo: i.memo,
          explanation: i.reasoning ? `${ctx.actor.label}: ${i.reasoning}` : null,
        },
      );
      const rulesCreated: { id: string; name: string }[] = [];
      if (i.create_rule) {
        const keywords = [...new Set((i.text_any ?? []).map((s) => s.trim()).filter(Boolean))];
        const baseConditions = {
          direction: i.direction,
          sourceAccountId: i.source_account_id,
          amountMin: i.min_amount ? Math.abs(parseMoney(i.min_amount)) : undefined,
          amountMax: i.max_amount ? Math.abs(parseMoney(i.max_amount)) : undefined,
        };
        if (keywords.length > 0 && !i.text?.trim()) {
          for (const kw of keywords) {
            const rule = await createRule(ctx, {
              name: i.rule_name?.trim() ? `${i.rule_name.trim()} (${kw})` : `${kw} rule`,
              conditions: { ...baseConditions, textContains: kw },
              actions: { accountId: i.account_id, contactName: i.contact_name },
            });
            rulesCreated.push({ id: rule.id, name: rule.name });
          }
        } else if (keywords.length === 0 && (i.text?.trim() || i.source_account_id || i.direction || i.min_amount || i.max_amount)) {
          const rule = await createRule(ctx, {
            name: i.rule_name?.trim() || `${i.text?.trim() || 'Auto'} rule`,
            conditions: { ...baseConditions, textContains: i.text?.trim() || undefined },
            actions: { accountId: i.account_id, contactName: i.contact_name },
          });
          rulesCreated.push({ id: rule.id, name: rule.name });
        }
      }
      return {
        matched: result.matched,
        posted: result.posted,
        total_amount: money(result.totalAmount),
        skipped_closed: result.skippedClosed,
        failed: result.failed.slice(0, 10),
        rule_created: rulesCreated[0] ?? null,
        rules_created: rulesCreated,
        sample: result.sample.map((s) => ({ ...s, amount: money(s.amount) })),
        url: link(env, ctx, '/transactions'),
      };
    },
  }),
  tool({
    name: 'create_rule',
    title: 'Create a categorization rule',
    description: 'Create an active rule that automatically categorizes matching future transactions. Needs the ledger:post scope.',
    scope: 'post',
    input: {
      name: z.string().min(1),
      text_contains: z.string().optional().describe('Case-insensitive match on merchant or description.'),
      direction: z.enum(['in', 'out']).optional(),
      source_account_id: uuid('Limit the rule to one connected account from get_company.').optional(),
      amount_min: amount('Smallest absolute amount.').optional(),
      amount_max: amount('Largest absolute amount.').optional(),
      account_id: uuid('Account the rule categorizes to.'),
      contact_name: z.string().optional(),
    },
    run: async (ctx, i) => {
      const rule = await createRule(ctx, {
        name: i.name,
        conditions: {
          textContains: i.text_contains,
          direction: i.direction,
          sourceAccountId: i.source_account_id,
          amountMin: i.amount_min ? Math.abs(parseMoney(i.amount_min)) : undefined,
          amountMax: i.amount_max ? Math.abs(parseMoney(i.amount_max)) : undefined,
        },
        actions: { accountId: i.account_id, contactName: i.contact_name },
      });
      return { id: rule.id, name: rule.name, active: rule.isActive, conditions: rule.conditions, account_id: rule.actions.accountId };
    },
  }),
  tool({
    name: 'list_transaction_files',
    title: 'List a transaction\'s files',
    description: 'The receipts, invoices and other files attached to a transaction, with links to open them in Ducat.',
    scope: 'read',
    input: { transaction_id: uuid('The transaction.') },
    run: async (ctx, i, env) => ({
      files: (await listAttachments(ctx, i.transaction_id)).map(fileView),
      link: link(env, ctx, `/transactions?tab=all&txn=${i.transaction_id}`),
    }),
  }),
  tool({
    name: 'attach_file',
    title: 'Attach a file to a transaction',
    description:
      'Attach a receipt, invoice or other document to a transaction, as a person would from its page. Send the file itself as base64, up to 20 MB: ' +
      'a PDF or picture (PNG, JPEG, WebP, GIF, HEIC), or a .csv or .txt file. Its kind is read from its bytes, so the name only needs the right extension for text files. ' +
      'Files are kept encrypted, and anyone in the company can open them from the transaction.',
    scope: 'propose',
    input: {
      transaction_id: uuid('The transaction to attach it to.'),
      file_name: z.string().min(1).max(200).describe('The file name, such as "figma-invoice-2026-01.pdf".'),
      content_base64: z.string().min(1).max(28_000_000).describe('The file\'s bytes, base64 encoded.'),
    },
    run: async (ctx, i, env) => {
      requirePropose(ctx);
      if (!env.attachFile) throw new FlorinError('unavailable', 'Files cannot be attached from here.');
      const base64 = i.content_base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(base64)) throw new FlorinError('validation', 'content_base64 is not base64.');
      const file = await env.attachFile(ctx, i.transaction_id, { name: i.file_name, bytes: new Uint8Array(Buffer.from(base64, 'base64')) });
      return { file: fileView(file), link: link(env, ctx, `/transactions?tab=all&txn=${i.transaction_id}`) };
    },
  }),
  tool({
    name: 'set_transaction_onchain',
    title: 'Set a transaction\'s network and hash',
    description:
      'Record which blockchain a transaction happened on and its transaction hash, so it links to a block explorer. Give either or both; give neither to clear it. Needs the ledger:post scope.',
    scope: 'post',
    input: {
      transaction_id: uuid('The transaction.'),
      network: z.string().max(40).optional().describe('The chain, e.g. ethereum, base, arbitrum, solana, bitcoin.'),
      transaction_hash: z.string().max(128).optional().describe('The transaction hash, signature or txid.'),
    },
    run: async (ctx, i) =>
      txnView(await setTransactionOnchain(ctx, i.transaction_id, i.network || i.transaction_hash ? { network: i.network, hash: i.transaction_hash } : null)),
  }),
  tool({
    name: 'amortize_transaction',
    title: 'Spread a payment over months',
    description:
      'Amortize a payment straight away, without a proposal: it is booked to Prepaid Expenses and one entry a month moves an equal share into the expense, dated the last day of each month. Needs the ledger:post scope; without it, use propose_amortization.',
    scope: 'post',
    input: {
      transaction_id: uuid('The payment, money going out.'),
      expense_account_id: uuid('The expense account each month goes to.'),
      months: z.number().int().min(2).max(120).describe('How many months it covers, such as 3, 6 or 12.'),
      start_date: date('Any day in the first month it covers. Usually the payment date.'),
      prepaid_account_id: uuid('The asset it waits in. Leave out for the company\'s Prepaid Expenses account.').optional(),
      memo: z.string().max(200).optional(),
    },
    run: async (ctx, i, env) => {
      const s = await amortizeTransaction(ctx, i.transaction_id, {
        expenseAccountId: i.expense_account_id,
        months: i.months,
        startDate: i.start_date,
        prepaidAccountId: i.prepaid_account_id ?? null,
        memo: i.memo ?? null,
      });
      return { ...amortizationView(s), link: link(env, ctx, `/transactions?tab=all&txn=${s.transactionId}`) };
    },
  }),
  tool({
    name: 'undo_amortization',
    title: 'Undo an amortization',
    description:
      'Undo a payment\'s amortization straight away: every monthly entry is reversed and the payment is booked straight to the expense. Needs the ledger:post scope; without it, use propose_undo_amortization.',
    scope: 'post',
    input: { schedule_id: uuid('The schedule, from get_amortization.') },
    run: async (ctx, i) => txnView(await undoAmortization(ctx, i.schedule_id)),
  }),
  tool({
    name: 'post_journal_entry',
    title: 'Post a journal entry',
    description: 'Post a balanced journal entry straight to the ledger. Needs the ledger:post scope; without it, use propose_journal_entry.',
    scope: 'post',
    input: {
      date: date('Entry date.'),
      memo: z.string().min(1),
      lines: z.array(lineInput).min(2).max(50),
      reasoning: z.string().optional(),
      idempotency_key: z.string().max(120).optional(),
    },
    run: async (ctx, i, env) => {
      const lines = [];
      for (const { contactName, ...l } of toLines(i.lines)) {
        lines.push({ ...l, contactId: contactName ? await ensureContact(ctx.db, ctx.companyId, contactName) : null });
      }
      const entry = await postEntry(ctx, {
        date: i.date,
        memo: i.memo,
        lines,
        explanation: i.reasoning ?? null,
        idempotencyKey: i.idempotency_key ?? null,
      });
      return { ...entryView(entry), url: link(env, ctx, `/ledger/${entry.id}`) };
    },
  }),

  // ------------------------------------------------------------ quickbooks
  tool({
    name: 'quickbooks_status',
    title: 'QuickBooks import status',
    description:
      'Whether QuickBooks Online is connected, and the recent scans and imports. A scan not yet applied stays open for 24 hours and can be used by its id, including one the same person made in Ducat. Start here for anything about importing from QuickBooks. Needs the ledger:post scope.',
    scope: 'post',
    input: {},
    run: async (ctx, _i, env) => {
      requireQbUser(ctx);
      const { configured, connection } = await quickBooks(env).status(ctx);
      const { runs } = await quickBooksHistory(ctx);
      return {
        configured,
        connected_company: connection?.name ?? null,
        runs: runs.map((r) => ({
          run_id: r.id, label: r.label, created: r.created,
          status: r.undone ? 'undone' : r.applied ? 'imported' : 'open scan', matches: r.matches,
        })),
        url: link(env, ctx, '/transactions/quickbooks'),
      };
    },
  }),
  tool({
    name: 'quickbooks_scan',
    title: 'Scan QuickBooks Online',
    description:
      'Read purchases and deposits from the connected QuickBooks Online company for a period, up to 20,000. Nothing in Ducat or QuickBooks changes. Journal entries, bills and invoices are not read. Next: quickbooks_map with the run_id.',
    scope: 'post',
    input: { from: date('First day to read.'), to: date('Last day to read.') },
    run: async (ctx, i, env) => {
      requireQbUser(ctx);
      const run = await quickBooks(env).scan(ctx, i.from, i.to);
      return { run_id: run.id, label: run.source.label, payments: run.source.rows.length, left_out: run.source.warnings.length };
    },
  }),
  tool({
    name: 'quickbooks_map',
    title: 'Map QuickBooks accounts and categories',
    description:
      'Pair a scan\'s QuickBooks banks, cards and categories with Ducat accounts. The first call drafts the pairing from earlier imports, matching names, matching payments and AI; "by" says which. Check the ones marked ai. Call again with only the corrections; they are kept. Set an id to null to leave that account or category out of the import. Next: quickbooks_preview.',
    scope: 'post',
    input: {
      run_id: scanId,
      banks: z.array(z.object({
        name: z.string().describe('The QuickBooks account, as listed.'),
        source_account_id: z.string().uuid().nullable().describe('A connected account id from get_company.'),
      })).max(200).optional(),
      categories: z.array(z.object({
        name: z.string().describe('The full QuickBooks category, as listed.'),
        account_id: z.string().uuid().nullable().describe('A ledger account id from list_accounts.'),
      })).max(1000).optional(),
      tracking: z.array(z.object({
        name: z.string(), kind: z.enum(['class', 'department']), tracking_category_id: z.string().uuid().nullable(),
      })).max(1000).optional(),
    },
    run: async (ctx, i, env) => {
      const draft: QbDraft = await mapQuickBooks(ctx, i.run_id, {
        banks: i.banks?.map((b) => ({ name: b.name, id: b.source_account_id })),
        categories: i.categories?.map((c) => ({ name: c.name, id: c.account_id })),
        tracking: i.tracking?.map((t) => ({ name: t.name, kind: t.kind, id: t.tracking_category_id })),
      }, quickBooks(env).match);
      const accounts = new Map((await listAccounts(ctx)).map((a) => [a.id, a.name]));
      const feeds = new Map((await listConnections(ctx)).flatMap((c) => c.accounts).map((a) => [a.id, a.name]));
      return {
        run_id: i.run_id,
        banks: draft.banks.map((b) => ({
          name: b.name, payments: b.payments, source_account_id: b.id, ducat_account: b.id ? feeds.get(b.id) ?? null : null, by: b.by,
        })),
        categories: draft.categories.map((c) => ({
          name: c.name, payments: c.payments, account_id: c.id, ducat_account: c.id ? accounts.get(c.id) ?? null : null, by: c.by,
        })),
        tracking: draft.tracking.map((t) => ({ name: t.name, kind: t.kind, tracking_category_id: t.id, by: t.by })),
      };
    },
  }),
  tool({
    name: 'quickbooks_preview',
    title: 'Preview a QuickBooks import',
    description:
      'Show what importing a mapped scan would change: updates, links, net income, the change to each account and the category moves behind it. Nothing posts. Payments QuickBooks books to payroll liabilities, prepaid expenses and similar accounts are held back, because the journal entries that put their cost on the profit and loss are not imported. Show the person the net income change and the largest moves, and get their go-ahead before passing "approval" to quickbooks_apply.',
    scope: 'post',
    input: {
      run_id: scanId,
      keep_account_ids: z.array(z.string().uuid()).max(200).optional().describe(
        'Ducat accounts whose transactions keep their category, such as a hosting account QuickBooks does not have. They are linked to QuickBooks without a change.'),
      include_possible: z.boolean().optional().describe(
        'Also take matches where only the amount and date within three days agree, not the payee. Off by default.'),
    },
    run: async (ctx, i, env) => {
      const p = await planQuickBooks(ctx, i.run_id, { keepAccounts: i.keep_account_ids, includePossible: i.include_possible });
      return {
        run_id: i.run_id,
        approval: p.approval,
        updates: p.updates,
        links_without_changes: p.links,
        net_income_change: money(p.netIncome),
        bank_or_card_movement: money(p.cash),
        account_changes: p.accounts.map((a) => ({ account_id: a.id, account: a.name, change: money(a.amount) })),
        largest_moves: p.moves.slice(0, 40).map((m) => ({ ...m, amount: money(m.amount) })),
        held_back: p.held.map((h) => ({ ...h, amount: money(h.amount) })),
        payments: p.counts,
        bank_transactions_not_in_quickbooks: p.unmatchedBank,
        url: link(env, ctx, '/transactions/quickbooks'),
      };
    },
  }),
  tool({
    name: 'quickbooks_apply',
    title: 'Apply a previewed QuickBooks import',
    description:
      'Post exactly what the latest quickbooks_preview showed. Changed transactions get a reversal and a new entry; bank dates and amounts never change. Runs for up to about 40 seconds, then returns what remains: call again with the same approval until remaining is 0. Only call it once a person has agreed to the preview. quickbooks_undo takes it back.',
    scope: 'post',
    input: { run_id: scanId, approval: z.string().min(1).describe('The approval from the latest quickbooks_preview.') },
    run: async (ctx, i, env) => ({
      run_id: i.run_id,
      ...await applyQuickBooksPlan(ctx, i.run_id, i.approval, quickBooks(env).apply, Date.now() + IMPORT_MS),
      url: link(env, ctx, '/transactions/quickbooks'),
    }),
  }),
  tool({
    name: 'quickbooks_undo',
    title: 'Undo a QuickBooks import',
    description:
      'Undo everything imported from a scan, restoring the earlier categories. Runs for up to about 40 seconds, then returns what remains: call again until remaining is 0. Stops if a transaction changed since or its period is closed.',
    scope: 'post',
    input: { run_id: uuid('The import, from quickbooks_status.') },
    run: async (ctx, i, env) => ({
      run_id: i.run_id, ...await undoQuickBooksScan(ctx, i.run_id, Date.now() + IMPORT_MS),
      url: link(env, ctx, '/transactions/quickbooks'),
    }),
  }),
  // ------------------------------------------------------------ history
  tool({
    name: 'create_save_point',
    title: 'Name a save point',
    description: 'Name this moment in the books, so they can be put back to it with restore_books. Make one before a large change.',
    scope: 'post',
    input: { name: z.string().min(1).max(120).describe('e.g. "Before the 2025 cleanup".') },
    run: async (ctx, i) => {
      const p = await createSavePoint(ctx, i.name);
      return { name: p.name, restore_to: p.point };
    },
  }),
  tool({
    name: 'preview_undo',
    title: 'Preview undoing one change',
    description:
      'What undoing one change from book_history would do, leaving everything done since alone: each separate thing it changed with what it goes back to, and the effect on net income and each account. Nothing posts. A thing that was changed again since is skipped; undo the later change first.',
    scope: 'post',
    input: {
      change_id: z.string().describe('A change_id from book_history.'),
      only: z.array(z.string()).max(500).optional().describe('To undo only some of it: ids from parts in an earlier preview.'),
    },
    run: async (ctx, i, env) => {
      const [p, parts] = [await previewUndo(ctx, i.change_id, i.only), await historyChanges(ctx, i.change_id, 100)];
      return {
        ...undoView(p, env, ctx),
        parts: parts
          .filter((c) => !i.only?.length || i.only.includes(c.id))
          .map((c) => ({ id: c.id, date: c.date, description: c.description, amount: money(c.amount), now: c.to ?? 'in review', goes_back_to: c.from ?? 'in review', cannot_undo: c.blocked ?? undefined })),
      };
    },
  }),
  tool({
    name: 'undo_change',
    title: 'Undo one change',
    description:
      'Undo one change from book_history exactly as preview_undo showed, all or nothing, and leave everything done since alone. Nothing is deleted, and the undo can be undone. Only call it once a person has agreed to the preview.',
    scope: 'post',
    input: {
      change_id: z.string(),
      approval: z.string().min(1).describe('The approval from the latest preview_undo, with the same only.'),
      only: z.array(z.string()).max(500).optional(),
    },
    run: async (ctx, i, env) => ({ undone: true, ...undoView(await undoChange(ctx, i.change_id, i.approval, i.only), env, ctx), approval: undefined }),
  }),
  tool({
    name: 'preview_restore',
    title: 'Preview putting the books back',
    description:
      'What putting the books back to an earlier moment would change: entries reversed and reposted, net income, each account, and the transactions that move. Nothing posts. Bank activity that arrived since stays.',
    scope: 'post',
    input: { restore_to: z.string().describe('A restore_to from book_history, or a time such as 2026-12-15T09:30:00Z.') },
    run: async (ctx, i, env) => restoreView(await previewRestore(ctx, i.restore_to), env, ctx),
  }),
  tool({
    name: 'restore_books',
    title: 'Put the books back',
    description:
      'Put the books back to an earlier moment, exactly as preview_restore showed, all or nothing. Nothing is deleted: changes since are reversed and what they replaced is posted again, so restoring to just before this restore undoes it. Only call it once a person has agreed to the preview.',
    scope: 'post',
    input: { restore_to: z.string(), approval: z.string().min(1).describe('The approval from the latest preview_restore.') },
    run: async (ctx, i, env) => ({ restored: true, ...restoreView(await restoreBooks(ctx, i.restore_to, i.approval), env, ctx), approval: undefined }),
  }),
  tool({
    name: 'list_schedules',
    title: 'List cron schedules',
    description: 'List recurring cron schedules set up for this company, including their cron expression, time zone, next run, and last run status.',
    scope: 'read',
    input: {},
    run: async (ctx) => {
      const schedules = await listSchedules(ctx);
      return {
        schedules: schedules.map((s) => ({
          id: s.id,
          name: s.name,
          prompt: s.prompt,
          cron: s.cron,
          time_zone: s.timeZone,
          channel: s.channel,
          enabled: s.enabled,
          next_run_at: s.nextRunAt,
          last_run_at: s.lastRunAt,
          last_status: s.lastStatus,
          last_error: s.lastError,
        })),
      };
    },
  }),
  tool({
    name: 'create_schedule',
    title: 'Create a cron schedule',
    description:
      'Create a recurring cron schedule that runs a prompt against the books on a 5-field cron expression (minute hour day-of-month month day-of-week, e.g. "0 9 * * 1" for Mondays at 9am) and delivers the result to the user’s linked messaging channel if configured. Schedules run on the quarter hour, so the minute must be 0, 15, 30 or 45; the most frequent is every 15 minutes. Defaults to the company time zone.',
    scope: 'propose',
    input: {
      name: z.string().min(1).max(120).describe('Short label for the schedule, e.g. "Monday cash & runway check".'),
      prompt: z.string().min(1).max(4000).describe('What Ducat should check, compute, or summarize each time the schedule fires.'),
      cron: z.string().min(1).max(100).describe('5-field cron expression (minute hour dom month dow) or @hourly/@daily/@weekly/@monthly. The minute must be 0, 15, 30 or 45.'),
      time_zone: z.string().max(100).optional().describe('IANA time zone (e.g. America/Los_Angeles). Defaults to the company time zone, or UTC.'),
      channel: z.enum(SCHEDULE_CHANNELS as [string, ...string[]]).optional().describe('Delivery channel: auto (default), imessage, telegram, or none.'),
      enabled: z.boolean().optional().describe('Whether the schedule is active immediately (default true).'),
    },
    run: async (ctx, i) => {
      const s = await createSchedule(ctx, {
        name: i.name,
        prompt: i.prompt,
        cron: i.cron,
        timeZone: i.time_zone,
        channel: i.channel as (typeof SCHEDULE_CHANNELS)[number] | undefined,
        enabled: i.enabled,
      });
      return {
        id: s.id,
        name: s.name,
        cron: s.cron,
        time_zone: s.timeZone,
        channel: s.channel,
        enabled: s.enabled,
        next_run_at: s.nextRunAt,
      };
    },
  }),
  tool({
    name: 'update_schedule',
    title: 'Update a cron schedule',
    description: 'Update a recurring cron schedule: change its name, prompt, cron expression, time zone, delivery channel, or pause/resume it with enabled.',
    scope: 'propose',
    input: {
      id: z.string().uuid(),
      name: z.string().min(1).max(120).optional(),
      prompt: z.string().min(1).max(4000).optional(),
      cron: z.string().min(1).max(100).optional().describe('5-field cron expression; the minute must be 0, 15, 30 or 45.'),
      time_zone: z.string().max(100).optional(),
      channel: z.enum(SCHEDULE_CHANNELS as [string, ...string[]]).optional(),
      enabled: z.boolean().optional(),
    },
    run: async (ctx, i) => {
      const s = await updateSchedule(ctx, i.id, {
        name: i.name,
        prompt: i.prompt,
        cron: i.cron,
        timeZone: i.time_zone,
        channel: i.channel as (typeof SCHEDULE_CHANNELS)[number] | undefined,
        enabled: i.enabled,
      });
      return {
        id: s.id,
        name: s.name,
        cron: s.cron,
        time_zone: s.timeZone,
        channel: s.channel,
        enabled: s.enabled,
        next_run_at: s.nextRunAt,
      };
    },
  }),
  tool({
    name: 'delete_schedule',
    title: 'Delete a cron schedule',
    description: 'Permanently delete a recurring cron schedule.',
    scope: 'propose',
    input: { id: z.string().uuid() },
    run: async (ctx, i) => {
      await deleteSchedule(ctx, i.id);
      return { deleted: true, id: i.id };
    },
  }),
  tool({
    name: 'list_schedule_runs',
    title: 'List schedule run history',
    description: 'List recent executions of a cron schedule, including timestamps, status, output, delivery channel, and any error.',
    scope: 'read',
    input: {
      id: z.string().uuid().describe('The schedule ID.'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    run: async (ctx, i) => {
      const runs = await listScheduleRuns(ctx, i.id, i.limit ?? 10);
      return {
        runs: runs.map((r) => ({
          id: r.id,
          scheduled_for: r.scheduledFor,
          started_at: r.startedAt,
          finished_at: r.finishedAt,
          status: r.status,
          output: r.output,
          delivered_via: r.deliveredVia,
          error: r.error,
        })),
      };
    },
  }),
];

const SCOPE_FOR: Record<ToolDef['scope'], Scope> = {
  read: 'ledger:read',
  propose: 'ledger:propose',
  post: 'ledger:post',
};

/** Tools a context may use. Posting tools are hidden unless the token can post. */
export function toolsFor(ctx: Ctx): ToolDef<any>[] {
  return TOOLS.filter((t) => {
    if (t.scope === 'read') return ctx.scopes.has('ledger:read');
    if (t.scope === 'propose') return ctx.role !== 'viewer' && (ctx.scopes.has('ledger:propose') || ctx.scopes.has('ledger:post'));
    return ctx.role !== 'viewer' && ctx.scopes.has('ledger:post');
  });
}

export function findTool(name: string): ToolDef<any> | undefined {
  return TOOLS.find((t) => t.name === name);
}

/**
 * Run a tool by name with unvalidated input. Returns a result an agent can act
 * on either way: errors come back as text that says what to fix.
 */
export async function callTool(
  ctx: Ctx,
  env: ToolEnv,
  name: string,
  rawInput: unknown,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string; code: string }> {
  const def = findTool(name);
  if (!def) return { ok: false, code: 'not_found', error: `Unknown tool "${name}".` };
  try {
    if (def.scope === 'read') requireRead(ctx);
    else if (def.scope === 'propose') requirePropose(ctx);
    else requirePost(ctx);
    const parsed = z.object(def.input).safeParse(rawInput ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      return { ok: false, code: 'validation', error: `Invalid input. ${issues}` };
    }
    return { ok: true, result: await def.run(ctx, parsed.data, env) };
  } catch (err) {
    if (err instanceof FlorinError) return { ok: false, code: err.code, error: err.message };
    throw err;
  }
}

export { SCOPE_FOR, getProposal };
