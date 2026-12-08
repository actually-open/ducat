import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { parseMoney } from '@florin/shared';
import type { AccountType, CategorizeBody, SourceTransaction, TransferCandidate } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { isIsoDay } from '../lib/dates';
import { day, decimal, methodLabel, percent, plural, sourceKindLabel, txnStatusLabel } from '../lib/format';
import { useAction, useDocumentTitle, useHotkeys, useQuery, useQueryParams } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AccountPicker } from '../ui/AccountPicker';
import { Icon } from '../ui/Icon';
import { Drawer, useConfirm, useToast } from '../ui/overlay';
import {
  Badge,
  BigMoney,
  Button,
  Card,
  Checkbox,
  ConfidenceMeter,
  cx,
  DebouncedSearch,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  FormError,
  IconButton,
  Input,
  Kbd,
  Money,
  Notice,
  PageHeader,
  Pagination,
  Segmented,
  Select,
  SkeletonRows,
  Tabs,
} from '../ui/primitives';

type Tab = 'review' | 'proposed' | 'posted' | 'excluded' | 'all';
const TAB_STATUS: Record<Tab, string | undefined> = {
  review: 'needs_review',
  proposed: 'proposed',
  posted: 'posted',
  excluded: 'excluded',
  all: undefined,
};
const PAGE = 50;
const isTab = (value: string | null): value is Tab => !!value && value in TAB_STATUS;

const title = (t: SourceTransaction): string => t.merchantName?.trim() || t.description;
/** Spending is usually an expense and money in is usually income, so the picker lists those first. */
const SPENDING: AccountType[] = ['expense', 'cogs', 'other_expense'];
const RECEIPTS: AccountType[] = ['income', 'other_income'];
const leadTypes = (amount: number): AccountType[] => (amount < 0 ? SPENDING : RECEIPTS);
const pairKey = (c: TransferCandidate): string => `${c.out.id}:${c.in.id}`;

export function Transactions() {
  useDocumentTitle('Transactions');
  const { api, accounts, company, versions, invalidate, canPost, currency, money, path } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useQueryParams();

  const tab: Tab = isTab(params.get('tab')) ? (params.get('tab') as Tab) : 'review';
  const q = params.get('q') ?? '';
  const from = isIsoDay(params.get('from')) ? params.get('from')! : '';
  const to = isIsoDay(params.get('to')) ? params.get('to')! : '';
  const account = params.get('account') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const openId = params.get('txn');
  const filtered = !!(q || from || to || account);

  const list = useQuery(
    () =>
      api.transactions({
        status: TAB_STATUS[tab],
        text: q || undefined,
        from: from || undefined,
        to: to || undefined,
        sourceAccountId: account || undefined,
        limit: PAGE,
        offset: (page - 1) * PAGE,
      }),
    [api, tab, q, from, to, account, page, versions.transactions],
  );
  const sources = useQuery(() => api.connections(), [api, versions.connections]);
  const transfers = useQuery(() => api.transferCandidates(), [api, versions.transactions], tab === 'review' && canPost);

  const rows = useMemo(() => list.data?.transactions ?? [], [list.data]);
  const total = list.data?.total ?? 0;

  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [categorizing, setCategorizing] = useState(false);
  const tableRef = useRef<HTMLTableSectionElement>(null);

  // a different view starts fresh
  const viewKey = `${tab}|${q}|${from}|${to}|${account}|${page}`;
  useEffect(() => {
    setCursor(0);
    setSelected(new Set());
  }, [viewKey]);
  useEffect(() => {
    if (cursor > rows.length - 1) setCursor(Math.max(0, rows.length - 1));
    setSelected((current) => {
      const visible = new Set(rows.map((r) => r.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [rows, cursor]);

  useEffect(() => {
    tableRef.current?.querySelector('tr[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  /** Run a change against some rows: dim them while it runs, then refresh everything that depends on it. */
  const act = useCallback(
    async (ids: string[], fn: () => Promise<string | void>): Promise<boolean> => {
      setBusy((b) => new Set([...b, ...ids]));
      try {
        const message = await fn();
        if (message) toast({ tone: 'success', key: 'txn', title: message });
        invalidate('transactions', 'entries');
        return true;
      } catch (err) {
        toast({ tone: 'error', title: 'That did not go through', body: errorMessage(err) });
        return false;
      } finally {
        setBusy((b) => {
          const next = new Set(b);
          for (const id of ids) next.delete(id);
          return next;
        });
      }
    },
    [invalidate, toast],
  );

  /** Take back a categorization made a moment ago: the entry is reversed and the transaction returns to the inbox. */
  const undo = (entryId: string | null) => {
    if (!entryId) return;
    void act([], async () => {
      await api.reverseEntry(entryId);
      // the suggestions that decision gave its neighbours go back to what they were
      await api.runCategorizer();
      return 'Undone. It is back in the inbox';
    });
  };

  const categorize = (t: SourceTransaction, accountId: string, accountName: string) =>
    act([t.id], async () => {
      const posted = await api.categorize(t.id, { accountId });
      const more = posted.similar;
      toast({
        tone: 'success',
        key: 'txn',
        title: `${title(t)} posted to ${accountName}`,
        body: more ? `${plural(more.ids.length, 'more transaction')} from ${more.merchant} ${more.ids.length === 1 ? 'is' : 'are'} waiting.` : undefined,
        action: more
          ? { label: more.ids.length === 1 ? 'Post it too' : `Post all ${more.ids.length}`, onClick: () => void accept(more.ids) }
          : { label: 'Undo', onClick: () => undo(posted.entryId) },
        secondary: more ? { label: 'Undo', onClick: () => undo(posted.entryId) } : undefined,
      });
    });

  const categorizeMany = (targets: SourceTransaction[], accountId: string, accountName: string) =>
    act(
      targets.map((t) => t.id),
      async () => {
        const result = await api.categorizeMany(
          targets.map((t) => t.id),
          accountId,
        );
        if (result.skipped.length > 0) {
          toast({
            tone: result.posted.length ? 'neutral' : 'error',
            title: `${plural(result.skipped.length, 'transaction')} skipped`,
            body: result.skipped[0]?.reason,
          });
        }
        setSelected(new Set());
        return result.posted.length ? `Posted ${plural(result.posted.length, 'transaction')} to ${accountName}` : undefined;
      },
    );

  const accept = (ids: string[]) =>
    act(ids, async () => {
      const result = await api.acceptSuggestions(ids);
      if (result.skipped.length > 0) {
        toast({
          tone: result.accepted.length ? 'neutral' : 'error',
          title: `${plural(result.skipped.length, 'transaction')} skipped`,
          body: result.skipped[0]?.reason,
        });
      }
      setSelected(new Set());
      if (result.accepted.length === 0) return undefined;
      const { entryId, similar: more } = result;
      if (!entryId) return `Posted ${plural(result.accepted.length, 'transaction')}`;
      // one suggestion accepted by hand gets the same offer and the same way back as picking a category
      toast({
        tone: 'success',
        key: 'txn',
        title: more ? `Posted to ${more.accountName}` : 'Posted 1 transaction',
        body: more ? `${plural(more.ids.length, 'more transaction')} from ${more.merchant} ${more.ids.length === 1 ? 'is' : 'are'} waiting.` : undefined,
        action: more
          ? { label: more.ids.length === 1 ? 'Post it too' : `Post all ${more.ids.length}`, onClick: () => void accept(more.ids) }
          : { label: 'Undo', onClick: () => undo(entryId) },
        secondary: more ? { label: 'Undo', onClick: () => undo(entryId) } : undefined,
      });
      return undefined;
    });

  const exclude = async (targets: SourceTransaction[]) => {
    if (targets.length === 0) return;
    const ok = await confirm({
      title: targets.length === 1 ? 'Exclude this transaction?' : `Exclude ${targets.length} transactions?`,
      body:
        targets.length === 1
          ? `“${title(targets[0]!)}” for ${money(targets[0]!.amount)} will be left out of the books. You can restore it from the Excluded tab.`
          : 'They will be left out of the books. You can restore them from the Excluded tab.',
      confirmLabel: 'Exclude',
      danger: true,
    });
    if (!ok) return;
    await act(
      targets.map((t) => t.id),
      async () => {
        for (const t of targets) await api.exclude(t.id);
        setSelected(new Set());
        return targets.length === 1 ? 'Transaction excluded' : `${targets.length} transactions excluded`;
      },
    );
  };

  const restore = (t: SourceTransaction) =>
    act([t.id], async () => {
      await api.restore(t.id);
      return 'Restored to the review inbox';
    });

  const match = (c: TransferCandidate) =>
    act([c.out.id, c.in.id], async () => {
      await api.matchTransfer(c.out.id, c.in.id);
      return `Matched a ${money(Math.abs(c.out.amount))} transfer`;
    });

  const matchAll = (pairs: TransferCandidate[]) =>
    act(
      pairs.flatMap((c) => [c.out.id, c.in.id]),
      async () => {
        let done = 0;
        for (const c of pairs) {
          await api.matchTransfer(c.out.id, c.in.id);
          done++;
        }
        return `Matched ${plural(done, 'transfer')}`;
      },
    );

  const runCategorizer = async () => {
    setCategorizing(true);
    try {
      const result = await api.runCategorizer();
      invalidate('transactions', 'entries');
      const waiting = result.queued.length;
      const parts = [
        result.posted.length ? `Posted ${plural(result.posted.length, 'transaction')}.` : '',
        waiting === 0 ? 'Nothing is waiting for review.' : `${result.suggested} of ${waiting} waiting have a suggestion.`,
        // without Claude only rules, past choices and well-known vendors can suggest anything
        !result.modelConfigured && waiting > result.suggested ? `Claude is not connected, so the other ${waiting - result.suggested} need you or a rule.` : '',
      ];
      toast({
        tone: 'success',
        key: 'categorizer',
        title: result.posted.length ? `Posted ${plural(result.posted.length, 'transaction')}` : 'Suggestions are up to date',
        body: parts.filter(Boolean).slice(result.posted.length ? 1 : 0).join(' '),
      });
    } catch (err) {
      toast({ tone: 'error', title: 'The categorizer could not run', body: errorMessage(err) });
    } finally {
      setCategorizing(false);
    }
  };

  const open = (id: string | null) => setParams({ txn: id }, false);
  const commitSearch = useCallback((value: string) => setParams({ q: value.trim(), page: null }), [setParams]);
  const current = rows[cursor];
  const withSuggestion = (t: SourceTransaction) => t.status === 'needs_review' && !!t.suggestion && (!!t.suggestion.accountId || t.suggestion.method === 'transfer');
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const acceptable = selectedRows.filter(withSuggestion);
  const excludable = selectedRows.filter((r) => r.status === 'needs_review');
  const selectable = tab === 'review' && canPost;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  useHotkeys({
    j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    Enter: () => current && open(current.id),
    x: () => current && selectable && toggle(current.id),
    a: () => current && canPost && withSuggestion(current) && !busy.has(current.id) && void accept([current.id]),
  });

  const sourceAccounts = sources.data?.connections.flatMap((c) => c.accounts) ?? [];
  // the suggested transfers follow the search and filters like the rows below them
  const shows = (t: SourceTransaction): boolean =>
    (!q || `${t.merchantName ?? ''} ${t.description}`.toLowerCase().includes(q.toLowerCase())) &&
    (!account || t.sourceAccountId === account) &&
    (!from || t.date >= from) &&
    (!to || t.date <= to);
  const candidates = (transfers.data ?? []).filter((c) => !dismissed.has(pairKey(c)) && (shows(c.out) || shows(c.in)));
  const [allTransfers, setAllTransfers] = useState(false);
  const shownCandidates = allTransfers ? candidates : candidates.slice(0, 2);
  const counts = company.counts;

  return (
    <>
      <PageHeader
        title="Transactions"
        actions={
          canPost && (
            <Button icon="sparkle" onClick={() => void runCategorizer()} busy={categorizing} title="Re-run rules, history and the model over everything waiting for review">
              Run categorizer
            </Button>
          )
        }
      />

      <Tabs<Tab>
        value={tab}
        onChange={(key) => setParams({ tab: key === 'review' ? null : key, page: null, txn: null }, false)}
        items={[
          { key: 'review', label: 'Needs review', count: counts.needs_review },
          { key: 'proposed', label: 'Proposed', count: counts.proposed },
          { key: 'posted', label: 'Posted' },
          { key: 'excluded', label: 'Excluded' },
          { key: 'all', label: 'All' },
        ]}
      />

      <div className="toolbar">
        <DebouncedSearch value={q} onCommit={commitSearch} placeholder="Search merchant or description" width={230} />
        <Select value={account} onChange={(e) => setParams({ account: e.target.value, page: null })} aria-label="Account">
          <option value="">All accounts</option>
          {sourceAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.mask ? ` ••${a.mask}` : ''}
            </option>
          ))}
        </Select>
        <label className="date-range">
          <span className="muted">From</span>
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setParams({ from: e.target.value, page: null })} aria-label="From date" />
        </label>
        <label className="date-range">
          <span className="muted">to</span>
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setParams({ to: e.target.value, page: null })} aria-label="To date" />
        </label>
        {filtered && (
          <Button variant="ghost" size="sm" onClick={() => setParams({ q: null, from: null, to: null, account: null, page: null })}>
            Clear filters
          </Button>
        )}
      </div>

      {tab === 'review' && candidates.length > 0 && (
        <div className="transfer-list">
          {candidates.length > 1 && (
            <div className="transfer-summary">
              <span>
                <Icon name="swap" size={15} /> {plural(candidates.length, 'pair')} of transactions look like transfers between your own accounts.
              </span>
              <span className="transfer-actions">
                {candidates.length > 2 && (
                  <Button size="sm" variant="ghost" onClick={() => setAllTransfers((v) => !v)}>
                    {allTransfers ? 'Show fewer' : `Show all ${candidates.length}`}
                  </Button>
                )}
                <Button size="sm" variant="primary" onClick={() => void matchAll(candidates)} disabled={candidates.some((c) => busy.has(c.out.id))}>
                  Match all {candidates.length}
                </Button>
              </span>
            </div>
          )}
          {shownCandidates.map((c) => (
            <TransferCard
              key={pairKey(c)}
              candidate={c}
              busy={busy.has(c.out.id) || busy.has(c.in.id)}
              onMatch={() => void match(c)}
              onDismiss={() => setDismissed((d) => new Set([...d, pairKey(c)]))}
            />
          ))}
        </div>
      )}

      <Card flush className="table-card">
        {selected.size > 0 && (
          <div className="bulk-bar">
            <span className="bulk-count">{plural(selected.size, 'transaction')} selected</span>
            <Button size="sm" variant="primary" icon="check" disabled={acceptable.length === 0} onClick={() => void accept(acceptable.map((r) => r.id))}>
              Accept {acceptable.length > 0 ? plural(acceptable.length, 'suggestion') : 'suggestions'}
            </Button>
            <AccountPicker
              accounts={accounts}
              value={null}
              variant="inline"
              placeholder="Categorize as…"
              label={`Choose one category for the ${plural(excludable.length, 'selected transaction')}`}
              disabled={excludable.length === 0}
              filter={(a) => !excludable.some((r) => r.ledgerAccountId === a.id)}
              lead={leadTypes(excludable.some((r) => r.amount > 0) && !excludable.some((r) => r.amount < 0) ? 1 : -1)}
              onChange={(id, a) => void categorizeMany(excludable, id, a.name)}
            />
            <Button size="sm" icon="eyeOff" disabled={excludable.length === 0} onClick={() => void exclude(excludable)}>
              Exclude
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        )}

        {list.loading ? (
          <SkeletonRows rows={10} />
        ) : list.error !== undefined ? (
          <ErrorState error={list.error} onRetry={() => void list.reload()} />
        ) : rows.length === 0 ? (
          <TransactionsEmpty tab={tab} filtered={filtered} connectTo={path('settings/connections')} />
        ) : (
          <div className={cx('table-scroll', list.refreshing && 'is-refreshing')}>
            <table className="table txn-table">
              <thead>
                <tr>
                  {selectable && (
                    <th className="col-check">
                      <Checkbox
                        label="Select all on this page"
                        checked={rows.length > 0 && selected.size === rows.length}
                        indeterminate={selected.size > 0}
                        onChange={(on) => setSelected(on ? new Set(rows.map((r) => r.id)) : new Set())}
                      />
                    </th>
                  )}
                  <th className="col-date">Date</th>
                  <th>Description</th>
                  <th className="col-account">Account</th>
                  <th className="col-category">{tab === 'review' ? 'Suggested category' : 'Category'}</th>
                  <th className="num col-amount">Amount</th>
                  <th className="col-actions" aria-label="Actions" />
                </tr>
              </thead>
              <tbody ref={tableRef}>
                {rows.map((t, index) => (
                  <tr
                    key={t.id}
                    data-cursor={index === cursor}
                    className={cx('row-click', index === cursor && 'is-cursor', selected.has(t.id) && 'is-selected', busy.has(t.id) && 'is-busy')}
                    onClick={() => {
                      setCursor(index);
                      open(t.id);
                    }}
                  >
                    {selectable && (
                      <td className="col-check" onClick={(e) => e.stopPropagation()}>
                        <Checkbox label={`Select ${title(t)}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                      </td>
                    )}
                    <td className="col-date muted nowrap">{day(t.date)}</td>
                    <td className="txn-desc">
                      <span className="txn-title">{title(t)}</span>
                      {t.merchantName && t.description.toLowerCase() !== t.merchantName.toLowerCase() && <span className="txn-sub">{t.description}</span>}
                      {t.pending && <Badge>Pending</Badge>}
                    </td>
                    <td className="col-account">
                      <span className="account-chip">
                        <Icon name={t.sourceAccountKind === 'credit_card' ? 'card' : 'bank'} size={14} />
                        <span className="account-chip-name">{t.sourceAccountName}</span>
                      </span>
                    </td>
                    <td className="col-category" onClick={(e) => e.stopPropagation()}>
                      <CategoryCell
                        txn={t}
                        canPost={canPost}
                        busy={busy.has(t.id)}
                        onAccept={() => void accept([t.id])}
                        onPick={(id, name) => void categorize(t, id, name)}
                        onRestore={() => void restore(t)}
                        onOpen={() => open(t.id)}
                        proposalsTo={path('proposals')}
                      />
                    </td>
                    <td className="num col-amount">
                      <Money value={t.amount} currency={t.currency || currency} colored />
                    </td>
                    <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                      {t.status === 'needs_review' && canPost && (
                        <IconButton icon="eyeOff" label="Exclude from the books" className="row-action" onClick={() => void exclude([t])} disabled={busy.has(t.id)} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination offset={(page - 1) * PAGE} limit={PAGE} total={total} noun="transaction" onChange={(offset) => setParams({ page: offset === 0 ? null : String(offset / PAGE + 1) }, false)} />
      </Card>

      {rows.length > 0 && (
        <p className="shortcut-hint">
          <span>
            <Kbd>j</Kbd>
            <Kbd>k</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> open
          </span>
          {selectable && (
            <>
              <span>
                <Kbd>x</Kbd> select
              </span>
              <span>
                <Kbd>a</Kbd> accept suggestion
              </span>
            </>
          )}
        </p>
      )}

      {openId && (
        <TransactionDrawer key={openId} id={openId} onClose={() => open(null)} />
      )}
    </>
  );
}

function TransactionsEmpty({ tab, filtered, connectTo }: { tab: Tab; filtered: boolean; connectTo: string }) {
  if (filtered) {
    return (
      <EmptyState icon="search" title="No transactions match these filters">
        Try a shorter search or a wider date range.
      </EmptyState>
    );
  }
  if (tab === 'review') {
    return (
      <EmptyState icon="check" title="Inbox zero">
        Every transaction has a category. New activity from your connections will land here.
      </EmptyState>
    );
  }
  if (tab === 'proposed') {
    return (
      <EmptyState icon="proposals" title="No transactions have open proposals">
        When an agent proposes a category for a transaction, it waits here until someone approves or rejects it.
      </EmptyState>
    );
  }
  if (tab === 'excluded') {
    return (
      <EmptyState icon="eyeOff" title="Nothing is excluded">
        Excluded transactions are kept out of the books, for example duplicates or personal charges.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon="bank"
      title={tab === 'posted' ? 'Nothing has been posted yet' : 'No transactions yet'}
      action={
        <Link className="btn btn-primary" to={connectTo}>
          <span>Connect a bank</span>
        </Link>
      }
    >
      Connect a bank or card, or import a CSV, and transactions will appear here.
    </EmptyState>
  );
}

function CategoryCell({
  txn,
  canPost,
  busy,
  onAccept,
  onPick,
  onRestore,
  onOpen,
  proposalsTo,
}: {
  txn: SourceTransaction;
  canPost: boolean;
  busy: boolean;
  onAccept: () => void;
  onPick: (accountId: string, accountName: string) => void;
  onRestore: () => void;
  onOpen: () => void;
  proposalsTo: string;
}) {
  const { accounts } = useCompany();
  const s = txn.suggestion;

  if (txn.status === 'posted') {
    const cats = txn.category;
    return (
      <button type="button" className="category-posted" onClick={onOpen} title="Open to see the entry or recategorize">
        {cats.length === 0 ? '—' : cats.length === 1 ? cats[0]!.accountName : `Split across ${cats.length} accounts`}
      </button>
    );
  }
  if (txn.status === 'excluded') {
    return (
      <span className="category-cell">
        <Badge>Excluded</Badge>
        {canPost && (
          <Button size="sm" variant="ghost" onClick={onRestore} disabled={busy}>
            Restore
          </Button>
        )}
      </span>
    );
  }
  if (txn.status === 'proposed') {
    return (
      <span className="category-cell">
        <Badge tone="accent">Proposal open</Badge>
        <Link to={proposalsTo} className="link small">
          Review
        </Link>
      </span>
    );
  }
  if (txn.status === 'pending') return <Badge>Pending at the bank</Badge>;

  const suggested = s && (s.accountId || s.method === 'transfer');
  return (
    <span className="category-cell">
      {suggested && (
        <span className="suggestion" title={`${methodLabel(s.method)}: ${s.reason}`}>
          <Icon name={s.method === 'transfer' ? 'swap' : s.method === 'rule' ? 'rules' : 'sparkle'} size={13} />
          <span className="suggestion-name">{s.method === 'transfer' ? 'Transfer' : (s.accountName ?? 'Suggested')}</span>
          <span className="suggestion-confidence">{percent(s.confidence)}</span>
        </span>
      )}
      {canPost && suggested && (
        <Button size="sm" onClick={onAccept} disabled={busy}>
          Accept
        </Button>
      )}
      {canPost ? (
        <AccountPicker
          accounts={accounts}
          value={null}
          variant="inline"
          compact={!!suggested}
          placeholder={suggested ? 'Choose a different category' : 'Choose category'}
          label={`Choose a category for ${title(txn)}`}
          disabled={busy}
          filter={(a) => a.id !== txn.ledgerAccountId}
          lead={leadTypes(txn.amount)}
          onChange={(id, a) => onPick(id, a.name)}
        />
      ) : (
        !suggested && <span className="faint">Uncategorized</span>
      )}
    </span>
  );
}

function TransferCard({
  candidate,
  busy,
  onMatch,
  onDismiss,
}: {
  candidate: TransferCandidate;
  busy: boolean;
  onMatch: () => void;
  onDismiss: () => void;
}) {
  const { currency } = useCompany();
  const side = (t: SourceTransaction) => (
    <div className="transfer-side">
      <Money value={t.amount} currency={t.currency || currency} colored className="transfer-amount" />
      <span className="transfer-meta">
        {t.sourceAccountName} · {day(t.date)}
      </span>
      <span className="transfer-desc">{title(t)}</span>
    </div>
  );
  return (
    <div className="transfer-card">
      <div className="transfer-head">
        <span className="transfer-label">
          <Icon name="swap" size={15} />
          These two look like a transfer
          <span className="muted">
            {candidate.daysApart === 0 ? ' · same day' : ` · ${plural(candidate.daysApart, 'day')} apart`}
          </span>
        </span>
        <span className="transfer-actions">
          <Button size="sm" variant="ghost" onClick={onDismiss} disabled={busy}>
            Not a transfer
          </Button>
          <Button size="sm" variant="primary" onClick={onMatch} busy={busy}>
            Match as transfer
          </Button>
        </span>
      </div>
      <div className="transfer-pair">
        {side(candidate.out)}
        <Icon name="arrowRight" size={16} className="faint" />
        {side(candidate.in)}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ detail drawer

interface SplitLine {
  key: number;
  accountId: string | null;
  amount: string;
}

function TransactionDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { api, accounts, versions, invalidate, canPost, currency, money, path } = useCompany();
  const toast = useToast();
  const query = useQuery(() => api.transaction(id), [api, id, versions.transactions]);
  const txn = query.data;

  const [mode, setMode] = useState<'single' | 'split'>('single');
  const [accountId, setAccountId] = useState<string | null>(null);
  const [splits, setSplits] = useState<SplitLine[]>([
    { key: 1, accountId: null, amount: '' },
    { key: 2, accountId: null, amount: '' },
  ]);
  const nextKey = useRef(3);
  const [contact, setContact] = useState('');
  const [memo, setMemo] = useState('');
  const [reason, setReason] = useState('');
  const [excluding, setExcluding] = useState(false);
  const action = useAction();
  const [doing, setDoing] = useState<string | null>(null);

  // start the form from what is already known about the transaction
  const seeded = useRef(false);
  useEffect(() => {
    if (!txn || seeded.current) return;
    seeded.current = true;
    if (txn.status === 'posted' && txn.category.length > 1) setMode('split');
    if (txn.status === 'posted' && txn.category.length === 1) setAccountId(txn.category[0]!.accountId);
    else if (txn.status === 'needs_review' && txn.suggestion?.accountId) setAccountId(txn.suggestion.accountId);
    if (txn.suggestion?.contactName) setContact(txn.suggestion.contactName);
    else if (txn.merchantName) setContact(txn.merchantName);
  }, [txn]);

  const magnitude = txn ? Math.abs(txn.amount) : 0;
  const splitCents = splits.map((s) => (s.amount.trim() ? parseMoney(s.amount) : 0));
  const splitTotal = splitCents.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  const remaining = magnitude - splitTotal;
  const filledSplits = splits.filter((s, i) => s.accountId && (splitCents[i] ?? 0) > 0);
  const splitValid =
    filledSplits.length >= 2 &&
    remaining === 0 &&
    splits.every((s, i) => (!s.accountId && !s.amount.trim()) || (!!s.accountId && (splitCents[i] ?? 0) > 0));

  const run = (name: string, fn: () => Promise<string>, closeAfter = true) => {
    setDoing(name);
    return action
      .run(async () => {
        const message = await fn();
        invalidate('transactions', 'entries');
        toast({ tone: 'success', key: 'txn', title: message });
        if (closeAfter) onClose();
      })
      .finally(() => setDoing(null));
  };

  const body = (): CategorizeBody => {
    const extras = { contactName: contact.trim() || null, memo: memo.trim() || null };
    if (mode === 'split') {
      return {
        ...extras,
        splits: splits
          .map((s, i) => ({ accountId: s.accountId, amount: splitCents[i] ?? 0 }))
          .filter((s): s is { accountId: string; amount: number } => !!s.accountId && s.amount > 0),
      };
    }
    return { ...extras, accountId: accountId ?? undefined };
  };

  const canSubmit = mode === 'single' ? !!accountId : splitValid;
  const posted = txn?.status === 'posted';
  const unchanged = posted && mode === 'single' && txn?.category.length === 1 && txn.category[0]!.accountId === accountId;
  const s = txn?.suggestion ?? null;
  const editable = canPost && (txn?.status === 'needs_review' || txn?.status === 'posted');

  return (
    <Drawer
      title={txn ? title(txn) : 'Transaction'}
      subtitle={txn ? `${day(txn.date)} · ${txn.sourceAccountName}` : undefined}
      onClose={onClose}
      footer={
        txn && editable ? (
          <>
            <FormError message={action.error} />
            {excluding ? (
              <div className="drawer-foot-actions">
                <Input
                  autoFocus
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why? Duplicate, personal charge… (optional)"
                  aria-label="Reason for excluding"
                  className="grow"
                />
                <Button onClick={() => setExcluding(false)} disabled={action.busy}>
                  Back
                </Button>
                <Button
                  variant="danger"
                  busy={doing === 'exclude'}
                  disabled={action.busy}
                  onClick={() =>
                    void run('exclude', async () => {
                      await api.exclude(txn.id, reason.trim());
                      return 'Transaction excluded';
                    })
                  }
                >
                  Exclude
                </Button>
              </div>
            ) : (
            <div className="drawer-foot-actions">
              {txn.status === 'needs_review' && (
                <Button variant="ghost" icon="eyeOff" disabled={action.busy} onClick={() => setExcluding(true)}>
                  Exclude
                </Button>
              )}
              <span className="spacer" />
              <Button onClick={onClose} disabled={action.busy}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!canSubmit || action.busy || !!unchanged}
                busy={doing === 'post'}
                onClick={() =>
                  void run('post', async () => {
                    if (posted) await api.recategorize(txn.id, body());
                    else await api.categorize(txn.id, body());
                    return posted ? 'Recategorized' : 'Posted to the ledger';
                  })
                }
              >
                {posted ? 'Recategorize' : 'Post'}
              </Button>
            </div>
            )}
          </>
        ) : undefined
      }
    >
      {query.loading && <SkeletonRows rows={5} height={40} />}
      {query.error !== undefined && <ErrorState error={query.error} onRetry={() => void query.reload()} title="This transaction could not be loaded" />}
      {txn && (
        <div className="drawer-sections">
          <div className="txn-hero">
            <BigMoney value={txn.amount} currency={txn.currency || currency} size="md" />
            <Badge tone={txn.status === 'posted' ? 'pos' : txn.status === 'needs_review' ? 'warn' : txn.status === 'proposed' ? 'accent' : 'neutral'}>
              {txnStatusLabel(txn.status)}
            </Badge>
          </div>

          <Facts
            items={[
              { label: 'Date', value: day(txn.date) },
              { label: 'Account', value: `${txn.sourceAccountName} · ${sourceKindLabel(txn.sourceAccountKind)}` },
              { label: 'Bank description', value: txn.description },
              ...(txn.merchantName ? [{ label: 'Merchant', value: txn.merchantName }] : []),
              ...(posted && txn.category.length
                ? [{ label: 'Category', value: txn.category.map((c) => `${c.accountCode} ${c.accountName}`).join(', ') }]
                : []),
              ...(txn.entryId
                ? [
                    {
                      label: 'Journal entry',
                      value: (
                        <Link to={path(`ledger/${txn.entryId}`)} className="link">
                          View the entry
                        </Link>
                      ),
                    },
                  ]
                : []),
            ]}
          />

          {txn.status === 'proposed' && (
            <Notice tone="accent" title="An agent has proposed how to book this" action={<Link className="btn btn-secondary btn-sm" to={path('proposals')}><span>Review proposals</span></Link>}>
              Approve or reject the proposal to move this transaction along.
            </Notice>
          )}
          {txn.status === 'pending' && <Notice>This transaction has not settled at the bank yet. It can be categorized once it does.</Notice>}

          {txn.status === 'excluded' && (
            <Notice
              title="Excluded from the books"
              action={
                canPost ? (
                  <Button
                    size="sm"
                    busy={doing === 'restore'}
                    onClick={() =>
                      void run('restore', async () => {
                        await api.restore(txn.id);
                        return 'Restored to the review inbox';
                      })
                    }
                  >
                    Restore
                  </Button>
                ) : undefined
              }
            >
              It does not appear in any report. Restoring sends it back to the review inbox.
              <FormError message={action.error} />
            </Notice>
          )}

          {txn.status === 'needs_review' && s && (
            <section className="suggestion-box">
              <div className="suggestion-box-head">
                <span className="section-label">Suggestion</span>
                <Badge tone="accent">{methodLabel(s.method)}</Badge>
              </div>
              <p className="suggestion-box-title">
                {s.method === 'transfer' ? 'Transfer between your accounts' : (s.accountName ?? 'No category suggested')}
              </p>
              <p className="muted">{s.reason}</p>
              <div className="suggestion-box-foot">
                <ConfidenceMeter value={s.confidence} />
                {canPost && (s.accountId || s.method === 'transfer') && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon="check"
                    disabled={action.busy}
                    busy={doing === 'accept'}
                    onClick={() =>
                      void run('accept', async () => {
                        const result = await api.acceptSuggestions([txn.id]);
                        if (result.accepted.length === 0) throw new Error(result.skipped[0]?.reason ?? 'The suggestion could not be accepted.');
                        return 'Suggestion accepted';
                      })
                    }
                  >
                    Accept suggestion
                  </Button>
                )}
              </div>
            </section>
          )}

          {editable && (
            <section className="form">
              <div className="section-head">
                <span className="section-label">{posted ? 'Recategorize' : 'Categorize'}</span>
                <Segmented
                  label="How to categorize"
                  value={mode}
                  onChange={setMode}
                  items={[
                    { key: 'single', label: 'One category' },
                    { key: 'split', label: 'Split' },
                  ]}
                />
              </div>
              {posted && (
                <p className="muted small">Posted entries are never edited. Recategorizing reverses the original entry and posts a corrected one.</p>
              )}

              {mode === 'single' ? (
                <Field label="Category">
                  <AccountPicker accounts={accounts} value={accountId} onChange={(aid) => setAccountId(aid)} filter={(a) => a.id !== txn.ledgerAccountId} lead={leadTypes(txn.amount)} placeholder="Choose a category" />
                </Field>
              ) : (
                <div className="splits">
                  {splits.map((line, index) => (
                    <div key={line.key} className="split-row">
                      <AccountPicker
                        accounts={accounts}
                        value={line.accountId}
                        placeholder="Category"
                        label={`Category for split ${index + 1}`}
                        filter={(a) => a.id !== txn.ledgerAccountId}
                        lead={leadTypes(txn.amount)}
                        onChange={(aid) => setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, accountId: aid } : l)))}
                      />
                      <Input
                        className="num split-amount"
                        inputMode="decimal"
                        placeholder="0.00"
                        aria-label={`Amount for split ${index + 1}`}
                        value={line.amount}
                        onChange={(e) => setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, amount: e.target.value } : l)))}
                        onBlur={() => {
                          const cents = line.amount.trim() ? parseMoney(line.amount) : null;
                          if (cents != null) setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, amount: decimal(Math.abs(cents)) } : l)));
                        }}
                      />
                      <IconButton icon="x" label="Remove this split" disabled={splits.length <= 2} onClick={() => setSplits((list) => list.filter((l) => l.key !== line.key))} />
                    </div>
                  ))}
                  <div className="split-foot">
                    <Button size="sm" variant="ghost" icon="plus" onClick={() => setSplits((list) => [...list, { key: nextKey.current++, accountId: null, amount: remaining > 0 ? decimal(remaining) : '' }])}>
                      Add a split
                    </Button>
                    <span className={cx('split-remaining', remaining === 0 ? 'pos' : 'warn-text')}>
                      {remaining === 0
                        ? `Adds up to ${money(magnitude)}`
                        : remaining > 0
                          ? `${money(remaining)} left to assign`
                          : `${money(-remaining)} over`}
                    </span>
                  </div>
                  {splitCents.some((c) => c === null) && <p className="field-error">Enter amounts as numbers, like 125.00.</p>}
                </div>
              )}

              <Field label={txn.amount < 0 ? 'Vendor' : 'Customer or payer'} optional>
                <Input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Who this was with" />
              </Field>
              <Field label="Memo" optional>
                <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="A note for the entry" />
              </Field>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
