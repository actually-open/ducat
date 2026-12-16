import { listAccounts, type AccountType } from './accounts';
import type { Ctx } from './ctx';
import { addDays } from './money';
import { quickBooksRun, requireQbUser } from './quickbooks';

/** A first pass at pairing a scan with Ducat's accounts, for a person to check. Nothing here is saved or applied. */
export interface QbSuggestions {
  /** Banks and cards, told apart by their payments: `matched` of `checked` have the same amount and date in that Ducat account. */
  banks: { name: string; sourceAccountId: string; matched: number; checked: number }[];
  /** Categories the model is confident about. The rest are left for the person. */
  categories: { name: string; id: string }[];
}

export interface CategoryMatchRequest {
  companyId: string;
  companyName: string;
  companyAbout: string | null;
  categories: { name: string; payments: number; moneyIn: number; payees: string[] }[];
  accounts: { id: string; code: string; name: string; type: AccountType }[];
}

/** Asks a model which Ducat account each QuickBooks category is; null when there is none to ask. Its answers are checked here. */
export type CategoryMatcher = (request: CategoryMatchRequest) => Promise<{ name: string; accountId: string | null }[] | null>;

const DAYS_APART = 3;
const AT_ONCE = 60;
const MAX_CATEGORIES = 600;

async function matchBanks(ctx: Ctx, rows: { bank: string; bankKind?: string; date: string; amount: number }[]): Promise<QbSuggestions['banks']> {
  const days = rows.map((r) => r.date).sort();
  const known = await ctx.db.query<{ id: string; kind: string; date: string; amount: number }>(
    `select s.id, s.kind, t.posted_date::text as date, t.amount
       from source_transactions t join source_accounts s on s.id = t.source_account_id join connections c on c.id = s.connection_id
      where t.company_id = $1 and s.kind in ('checking','savings','credit_card','other') and s.currency = 'USD' and c.status <> 'disconnected'
        and t.posted_date between $2 and $3`,
    [ctx.companyId, addDays(days[0]!, -DAYS_APART), addDays(days.at(-1)!, DAYS_APART)],
  );
  const feeds = new Map<string, { kind: string; first: string; dates: Map<number, number[]> }>();
  for (const t of known) {
    let feed = feeds.get(t.id);
    if (!feed) feeds.set(t.id, (feed = { kind: t.kind, first: t.date, dates: new Map() }));
    if (t.date < feed.first) feed.first = t.date;
    const dates = feed.dates.get(t.amount);
    if (dates) dates.push(Date.parse(t.date));
    else feed.dates.set(t.amount, [Date.parse(t.date)]);
  }
  const found: QbSuggestions['banks'] = [];
  for (const name of new Set(rows.map((r) => r.bank))) {
    const mine = rows.filter((r) => r.bank === name);
    const scores = [...feeds]
      .filter(([, feed]) => !mine[0]!.bankKind || (mine[0]!.bankKind === 'credit_card') === (feed.kind === 'credit_card'))
      .map(([sourceAccountId, feed]) => {
        // the bank may hold fewer years than QuickBooks does: judge it only on the days it has
        const shared = mine.filter((r) => r.date >= feed.first);
        const matched = shared.filter((r) => feed.dates.get(r.amount)?.some((d) => Math.abs(d - Date.parse(r.date)) <= DAYS_APART * 86_400_000)).length;
        return { name, sourceAccountId, matched, checked: shared.length };
      })
      .sort((a, b) => b.matched - a.matched);
    const [best, next] = scores;
    // round amounts turn up in every account, so it has to be most of them, and well clear of the runner-up
    if (best && best.matched >= 3 && best.matched >= best.checked * 0.4 && best.matched >= (next?.matched ?? 0) * 2) found.push(best);
  }
  // one Ducat account is one QuickBooks account: the better evidence keeps it
  return found.filter((b) => !found.some((o) => o !== b && o.sourceAccountId === b.sourceAccountId && o.matched >= b.matched));
}

/** `wanted` are the categories still without an account. */
export async function suggestQuickBooksMapping(
  ctx: Ctx, runId: string, wanted: string[], matcher: CategoryMatcher | null | undefined,
): Promise<QbSuggestions & { asked: boolean }> {
  requireQbUser(ctx);
  const { source } = await quickBooksRun(ctx, runId);
  const uses = new Map<string, { payments: number; moneyIn: number; payees: Map<string, number> }>();
  for (const row of source.rows) {
    if (row.issue) continue;
    for (const category of new Set(row.lines.map((l) => l.category))) {
      const use = uses.get(category) ?? { payments: 0, moneyIn: 0, payees: new Map<string, number>() };
      use.payments++;
      if (row.amount > 0) use.moneyIn++;
      if (row.name) use.payees.set(row.name, (use.payees.get(row.name) ?? 0) + 1);
      uses.set(category, use);
    }
  }
  const asking = [...new Set(wanted)].filter((name) => uses.has(name)).slice(0, MAX_CATEGORIES);
  const banks = await matchBanks(ctx, source.rows);
  if (!matcher || !asking.length) return { banks, categories: [], asked: false };
  const [all, [company]] = await Promise.all([
    listAccounts(ctx),
    ctx.db.query<{ name: string; about: string | null }>(`select name, settings->'about'->>'text' as about from companies where id = $1`, [ctx.companyId]),
  ]);
  const held = new Set((await ctx.db.query<{ id: string }>(
    `select ledger_account_id as id from source_accounts where company_id = $1`, [ctx.companyId])).map((r) => r.id));
  // the same accounts an import may post to
  const accounts = all.filter((a) => a.isActive && !held.has(a.id) && !['bank', 'credit_card', 'clearing', 'processor'].includes(a.subtype ?? ''));
  const allowed = new Set(accounts.map((a) => a.id));
  const parts = Array.from({ length: Math.ceil(asking.length / AT_ONCE) }, (_, i) => asking.slice(i * AT_ONCE, (i + 1) * AT_ONCE));
  const answers = await Promise.all(parts.map((names) => matcher({
    companyId: ctx.companyId,
    companyName: company?.name ?? '',
    companyAbout: company?.about ?? null,
    categories: names.map((name) => {
      const use = uses.get(name)!;
      return {
        name, payments: use.payments, moneyIn: use.moneyIn,
        payees: [...use.payees].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([payee]) => payee.slice(0, 60)),
      };
    }),
    accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type })),
  })));
  const open = new Set(asking);
  const categories = answers.flatMap((a) => a ?? []).flatMap(({ name, accountId }) =>
    accountId && allowed.has(accountId) && open.delete(name) ? [{ name, id: accountId }] : []);
  return { banks, categories, asked: answers.some(Boolean) };
}
