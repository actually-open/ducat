import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { isoToday, parseMoney } from '@florin/shared';
import type { Entry, EntryBody } from '@florin/shared';
import { isNotFound } from '../lib/api';
import { isIsoDay } from '../lib/dates';
import { actorName, actorKindLabel, auditActionLabel, channelLabel, dateTime, day, decimal, fullDay, sourceTypeLabel, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery, useQueryParams } from '../lib/hooks';
import { useCompany } from '../state/company';
import { AccountPicker } from '../ui/AccountPicker';
import { Icon } from '../ui/Icon';
import { Modal, useToast } from '../ui/overlay';
import {
  Badge,
  Button,
  Card,
  cx,
  DebouncedSearch,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  FormError,
  IconButton,
  Input,
  LinkButton,
  Money,
  Notice,
  PageHeader,
  Pagination,
  SkeletonRows,
} from '../ui/primitives';

const PAGE = 50;
const LEDGER_COLUMNS = ['No.', 'Date', 'Memo', 'Source', 'Posted by', 'Amount'];

/** 'Marketing, Software ← Demo Card': what was debited, then what was credited. */
function lineSummary(entry: Entry): string {
  const names = (side: 'debit' | 'credit') => [...new Set(entry.lines.filter((l) => l[side] > 0).map((l) => l.accountName))];
  const debits = names('debit');
  const credits = names('credit');
  const short = (list: string[]) => (list.length > 2 ? `${list.slice(0, 2).join(', ')} +${list.length - 2}` : list.join(', '));
  return `${short(debits)}  ←  ${short(credits)}`;
}

/** Who proposed an entry that a person then approved, read from the entry's own explanation. */
const proposer = (e: { explanation: string | null }): string | null => /^Proposed by (.+?) via /.exec(e.explanation ?? '')?.[1] ?? null;

export function Ledger() {
  useDocumentTitle('Ledger');
  const { api, accounts, versions, currency, canPost, path } = useCompany();
  const navigate = useNavigate();
  const [params, setParams] = useQueryParams();

  const q = params.get('q') ?? '';
  const from = isIsoDay(params.get('from')) ? params.get('from')! : '';
  const to = isIsoDay(params.get('to')) ? params.get('to')! : '';
  const accountId = params.get('account') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const filtered = !!(q || from || to || accountId);

  const list = useQuery(
    () =>
      api.entries({
        text: q || undefined,
        from: from || undefined,
        to: to || undefined,
        accountId: accountId || undefined,
        limit: PAGE,
        offset: (page - 1) * PAGE,
      }),
    [api, q, from, to, accountId, page],
    true,
    [versions.entries],
  );
  const commitSearch = useCallback((value: string) => setParams({ q: value.trim(), page: null }), [setParams]);
  const entries = list.data?.entries ?? [];

  return (
    <>
      <PageHeader
        title="Ledger"
        actions={
          canPost && (
            <LinkButton to={path('ledger/new')} variant="primary" icon="plus">
              New journal entry
            </LinkButton>
          )
        }
      />

      <div className="toolbar">
        <DebouncedSearch value={q} onCommit={commitSearch} placeholder="Search memo, contact or account" width={230} />
        <span className="toolbar-picker">
          <AccountPicker accounts={accounts} value={accountId || null} onChange={(id) => setParams({ account: id, page: null })} placeholder="Any account" />
          {accountId && <IconButton icon="x" label="Clear account filter" onClick={() => setParams({ account: null, page: null })} />}
        </span>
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

      <Card flush className="table-card">
        {list.loading ? (
          <SkeletonRows rows={10} />
        ) : list.error !== undefined ? (
          <ErrorState error={list.error} onRetry={() => void list.reload()} />
        ) : entries.length === 0 ? (
          filtered ? (
            <EmptyState columns={LEDGER_COLUMNS} icon="search" title="No entries match these filters">
              Try a shorter search or a wider date range.
            </EmptyState>
          ) : (
            <EmptyState
              columns={LEDGER_COLUMNS}
              icon="ledger"
              title="The ledger is empty"
              action={
                canPost && (
                  <LinkButton to={path('ledger/new')} variant="primary" icon="plus">
                    New journal entry
                  </LinkButton>
                )
              }
            >
              Entries appear here as transactions are categorized, proposals are approved, or you post one by hand.
            </EmptyState>
          )
        ) : (
          <div className={cx('table-scroll', list.refreshing && 'is-refreshing')}>
            <table className="table">
              <thead>
                <tr>
                  <th className="col-number">No.</th>
                  <th className="col-date">Date</th>
                  <th>Memo</th>
                  <th className="col-source">Source</th>
                  <th>Posted by</th>
                  <th className="num col-amount">Amount</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr
                    key={e.id}
                    className="row-click"
                    tabIndex={0}
                    onClick={() => navigate(path(`ledger/${e.id}`))}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter') navigate(path(`ledger/${e.id}`));
                    }}
                  >
                    <td className="col-number muted num-left">#{e.entryNumber}</td>
                    <td className="col-date muted nowrap">{day(e.date)}</td>
                    <td className="txn-desc">
                      <span className="txn-title">
                        {e.memo || 'No memo'}
                        {e.reversedByEntryId && <Badge tone="warn">Reversed</Badge>}
                        {e.reversesEntryId && <Badge>Reversal</Badge>}
                      </span>
                      <span className="txn-sub">{lineSummary(e)}</span>
                    </td>
                    <td className="col-source muted nowrap">{sourceTypeLabel(e.sourceType)}</td>
                    <td className="nowrap">
                      <span className="actor">
                        <Icon name={e.actorKind === 'agent' || proposer(e) ? 'sparkle' : e.actorKind === 'rule' ? 'rules' : e.actorKind === 'user' ? 'check' : 'refresh'} size={13} />
                        {actorName(e.actorLabel)}
                        {proposer(e) && <span className="muted">, proposed by {proposer(e)}</span>}
                      </span>
                    </td>
                    <td className="num col-amount">
                      <Money value={e.total} currency={currency} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination offset={(page - 1) * PAGE} limit={PAGE} total={list.data?.total ?? 0} noun="entry" onChange={(offset) => setParams({ page: offset === 0 ? null : String(offset / PAGE + 1) }, false)} />
      </Card>
    </>
  );
}

// ------------------------------------------------------------------ entry detail

/** A link to another entry by id, labelled with its number once that is known. */
function EntryRef({ id }: { id: string }) {
  const { api, path } = useCompany();
  const entry = useQuery(() => api.entry(id), [api, id]);
  return (
    <Link to={path(`ledger/${id}`)} className="link">
      {entry.data ? `Entry #${entry.data.entryNumber}` : 'View the entry'}
    </Link>
  );
}

export function EntryDetail() {
  const { entryId = '' } = useParams();
  return <EntryDetailInner key={entryId} entryId={entryId} />;
}

function EntryDetailInner({ entryId }: { entryId: string }) {
  const { api, versions, currency, canPost, path } = useCompany();
  const query = useQuery(() => api.entry(entryId), [api, entryId, versions.entries]);
  const entry = query.data;
  const [reversing, setReversing] = useState(false);
  useDocumentTitle(entry ? `Entry #${entry.entryNumber}` : 'Entry');

  if (query.loading) {
    return (
      <>
        <PageHeader title="Entry" back={{ to: path('ledger'), label: 'Ledger' }} />
        <Card flush>
          <SkeletonRows rows={5} />
        </Card>
      </>
    );
  }
  if (!entry) {
    return (
      <>
        <PageHeader title="Entry" back={{ to: path('ledger'), label: 'Ledger' }} />
        <Card>
          {isNotFound(query.error) ? (
            <EmptyState icon="search" title="This entry does not exist">
              It may belong to another company, or the link may be wrong.
            </EmptyState>
          ) : (
            <ErrorState error={query.error} onRetry={() => void query.reload()} />
          )}
        </Card>
      </>
    );
  }

  const totalDebit = entry.lines.reduce((sum, l) => sum + l.debit, 0);
  const totalCredit = entry.lines.reduce((sum, l) => sum + l.credit, 0);

  return (
    <>
      <PageHeader
        back={{ to: path('ledger'), label: 'Ledger' }}
        title={
          <span className="title-row">
            Entry #{entry.entryNumber}
            {entry.reversedByEntryId && <Badge tone="warn">Reversed</Badge>}
            {entry.reversesEntryId && <Badge>Reversal</Badge>}
          </span>
        }
        subtitle={entry.memo || 'No memo'}
        actions={
          canPost &&
          !entry.reversedByEntryId &&
          // a reversal is itself the correction; undoing it means posting the entry again
          !entry.reversesEntryId && (
            <Button icon="reverse" onClick={() => setReversing(true)}>
              Reverse
            </Button>
          )
        }
      />

      {entry.reversedByEntryId && (
        <Notice tone="warn" title="This entry has been reversed">
          It no longer affects any balance. The correction is <EntryRef id={entry.reversedByEntryId} />.
        </Notice>
      )}
      {entry.reversesEntryId && (
        <Notice title="This entry is a reversal">
          It cancels <EntryRef id={entry.reversesEntryId} />.
        </Notice>
      )}

      <div className="detail-grid">
        <div className="detail-main">
          <Card flush title="Lines">
            <div className="table-scroll">
              <table className="table table-lines">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Contact and memo</th>
                    <th className="num">Debit</th>
                    <th className="num">Credit</th>
                  </tr>
                </thead>
                <tbody>
                  {entry.lines.map((line) => (
                    <tr key={line.id}>
                      <td>
                        <Link to={path(`chart/${line.accountId}`)} className="account-link">
                          <span className="picker-code">{line.accountCode}</span>
                          {line.accountName}
                        </Link>
                      </td>
                      <td className="muted">
                        {[line.contactName, line.memo].filter(Boolean).join(' · ') || '—'}
                        {line.tags.map((tag) => (
                          <Badge key={tag}>{tag}</Badge>
                        ))}
                        {line.className && <Badge title="Class">{line.className}</Badge>}
                        {line.departmentName && <Badge title="Department">{line.departmentName}</Badge>}
                      </td>
                      <td className="num">
                        <Money value={line.debit} currency={currency} blankZero />
                      </td>
                      <td className="num">
                        <Money value={line.credit} currency={currency} blankZero />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>
                      <span className="balanced">
                        <Icon name="check" size={14} />
                        {totalDebit === totalCredit ? 'Debits equal credits' : 'Totals'}
                      </span>
                    </td>
                    <td className="num">
                      <Money value={totalDebit} currency={currency} />
                    </td>
                    <td className="num">
                      <Money value={totalCredit} currency={currency} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </Card>

          {entry.transactions.length > 0 && (
            <Card flush title={entry.transactions.length === 1 ? 'Bank transaction' : 'Bank transactions'}>
              <ul className="linked-list">
                {entry.transactions.map((t) => (
                  <li key={t.id}>
                    <Link to={path(`transactions?tab=all&txn=${t.id}`)} className="linked-item">
                      <Icon name={t.sourceAccountKind === 'credit_card' ? 'card' : 'bank'} size={16} />
                      <span className="linked-text">
                        <span>{t.merchantName ?? t.description}</span>
                        <span className="muted small">
                          {day(t.date)} · {t.sourceAccountName}
                        </span>
                      </span>
                      <Money value={t.amount} currency={t.currency || currency} colored />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="History">
            {entry.history.length === 0 ? (
              <p className="muted">No history was recorded for this entry.</p>
            ) : (
              <ol className="timeline">
                {entry.history.map((event) => (
                  <li key={event.id} className="timeline-item">
                    <span className="timeline-dot" />
                    <div>
                      <p className="timeline-title">{auditActionLabel(event.action)}</p>
                      <p className="muted small">
                        {actorName(event.actorLabel)} ({actorKindLabel(event.actorKind).toLowerCase()}) · {channelLabel(event.channel)} ·{' '}
                        <time dateTime={event.createdAt} title={timeAgo(event.createdAt)}>
                          {dateTime(event.createdAt)}
                        </time>
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <aside className="detail-side">
          <Card title="Details">
            <Facts
              items={[
                { label: 'Date', value: fullDay(entry.date) },
                { label: 'Amount', value: <Money value={entry.total} currency={currency} /> },
                { label: 'Source', value: sourceTypeLabel(entry.sourceType) },
                {
                  label: 'Posted by',
                  value: (
                    <span className="stack-end">
                      <span>{actorName(entry.actorLabel)}</span>
                      <Badge tone={entry.actorKind === 'agent' ? 'accent' : 'neutral'}>{actorKindLabel(entry.actorKind)}</Badge>
                    </span>
                  ),
                },
                { label: 'Through', value: channelLabel(entry.channel) },
                { label: 'Posted', value: dateTime(entry.createdAt) },
                ...(entry.reversesEntryId ? [{ label: 'Reverses', value: <EntryRef id={entry.reversesEntryId} /> }] : []),
                ...(entry.reversedByEntryId ? [{ label: 'Reversed by', value: <EntryRef id={entry.reversedByEntryId} /> }] : []),
              ]}
            />
            {entry.explanation && (
              <div className="explanation">
                <p className="section-label">Why</p>
                <p>{entry.explanation}</p>
              </div>
            )}
          </Card>
        </aside>
      </div>

      {reversing && <ReverseModal entry={entry} onClose={() => setReversing(false)} />}
    </>
  );
}

function ReverseModal({ entry, onClose }: { entry: Entry; onClose: () => void }) {
  const { api, invalidate, path, money } = useCompany();
  const navigate = useNavigate();
  const toast = useToast();
  const [date, setDate] = useState(isoToday());
  const [memo, setMemo] = useState('');
  const action = useAction();

  const submit = () =>
    action.run(async () => {
      const reversal = await api.reverseEntry(entry.id, { date, memo: memo.trim() || undefined });
      invalidate('entries', 'transactions');
      toast({ tone: 'success', title: `Entry #${entry.entryNumber} reversed`, body: `The reversal is entry #${reversal.entryNumber}.` });
      onClose();
      navigate(path(`ledger/${reversal.id}`));
    });

  return (
    <Modal
      title={`Reverse entry #${entry.entryNumber}?`}
      description={`This posts a new entry for ${money(entry.total)} with the debits and credits swapped. Both entries stay in the ledger, and this one is marked as reversed.`}
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} busy={action.busy} disabled={!isIsoDay(date)}>
            Post reversal
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Date of the reversal" hint="Use a date in an open period.">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} data-autofocus />
        </Field>
        <Field label="Memo" optional>
          <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder={`Reversal of entry #${entry.entryNumber}`} />
        </Field>
        {entry.sourceType === 'bank' && (
          <Notice>This entry came from a bank transaction. Reversing it sends that transaction back to the review inbox.</Notice>
        )}
        <FormError message={action.error} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ new entry

interface DraftLine {
  key: number;
  accountId: string | null;
  debit: string;
  credit: string;
  memo: string;
}

const blankLine = (key: number): DraftLine => ({ key, accountId: null, debit: '', credit: '', memo: '' });
const cents = (text: string): number | null => (text.trim() ? parseMoney(text) : 0);

export function NewEntry() {
  useDocumentTitle('New journal entry');
  const { api, accounts, invalidate, currency, money, path, canPost } = useCompany();
  const navigate = useNavigate();
  const toast = useToast();
  const [date, setDate] = useState(isoToday());
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([blankLine(1), blankLine(2)]);
  const nextKey = useRef(3);
  // one key per form, so a double submit or a retry cannot post twice
  const idempotencyKey = useMemo(() => `web-${crypto.randomUUID()}`, []);
  const action = useAction();

  const update = (key: number, patch: Partial<DraftLine>) => setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const parsed = lines.map((l) => ({ ...l, d: cents(l.debit), c: cents(l.credit) }));
  const used = parsed.filter((l) => l.accountId || l.debit.trim() || l.credit.trim() || l.memo.trim());
  const totalDebit = parsed.reduce((sum, l) => sum + (l.d ?? 0), 0);
  const totalCredit = parsed.reduce((sum, l) => sum + (l.c ?? 0), 0);
  const difference = totalDebit - totalCredit;

  /** Mistakes worth flagging on the line itself, as opposed to a line that is simply unfinished. */
  const lineError = (l: (typeof parsed)[number]): string | null => {
    if (l.d === null || l.c === null) return 'Enter amounts as numbers, like 1,250.00.';
    if (l.d < 0 || l.c < 0) return 'Amounts cannot be negative. Use the other column instead.';
    if (l.d > 0 && l.c > 0) return 'A line is either a debit or a credit, not both.';
    return null;
  };
  const lineProblem = (l: (typeof parsed)[number]): string | null => {
    const error = lineError(l);
    if (error) return error;
    if (!l.accountId) return 'Every line needs an account.';
    if (l.d === 0 && l.c === 0) return 'Every line needs a debit or a credit.';
    return null;
  };
  const problems = used.map(lineProblem);
  const firstProblem = problems.find(Boolean) ?? null;
  const balanced = difference === 0 && totalDebit > 0;
  const ready = isIsoDay(date) && used.length >= 2 && !firstProblem && balanced;

  const blocker = !isIsoDay(date)
    ? 'Choose a date.'
    : used.length < 2
      ? 'An entry needs at least two lines.'
      : firstProblem
        ? firstProblem
        : totalDebit === 0
          ? 'Enter the amounts.'
          : difference !== 0
            ? `Out of balance by ${money(Math.abs(difference))}: ${difference > 0 ? 'credits are short' : 'debits are short'}.`
            : null;

  const submit = () => {
    if (!ready) return;
    void action.run(async () => {
      const body: EntryBody = {
        date,
        memo: memo.trim(),
        idempotencyKey,
        lines: used.map((l) => ({
          accountId: l.accountId!,
          debit: l.d ?? 0,
          credit: l.c ?? 0,
          memo: l.memo.trim() || null,
        })),
      };
      const entry = await api.postEntry(body);
      invalidate('entries');
      toast({ tone: 'success', title: `Entry #${entry.entryNumber} posted` });
      navigate(path(`ledger/${entry.id}`));
    });
  };

  const normalize = (key: number, field: 'debit' | 'credit', text: string) => {
    const value = text.trim() ? parseMoney(text) : null;
    if (value != null && value !== 0) update(key, { [field]: decimal(Math.abs(value)), [field === 'debit' ? 'credit' : 'debit']: '' });
    else if (value === 0) update(key, { [field]: '' });
  };

  if (!canPost) {
    return (
      <>
        <PageHeader title="New journal entry" back={{ to: path('ledger'), label: 'Ledger' }} />
        <Card>
          <EmptyState icon="close" title="You have view-only access">
            Ask an owner or accountant of this company to post entries.
          </EmptyState>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="New journal entry"
        back={{ to: path('ledger'), label: 'Ledger' }}
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Card>
          <div className="entry-head">
            <Field label="Date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
            </Field>
            <Field label="Memo" className="grow">
              <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="What this entry records" autoFocus />
            </Field>
          </div>
        </Card>

        <Card flush title="Lines" className="entry-lines-card">
          <div className="entry-lines">
            <div className="entry-line entry-line-head">
              <span>Account</span>
              <span>Line memo</span>
              <span className="num">Debit</span>
              <span className="num">Credit</span>
              <span />
            </div>
            {lines.map((line, index) => {
              const p = parsed[index]!;
              const isUsed = used.includes(p);
              const problem = isUsed ? lineError(p) : null;
              return (
                <div key={line.key} className={cx('entry-line', problem && 'has-problem')}>
                  <AccountPicker
                    accounts={accounts}
                    value={line.accountId}
                    onChange={(id) => update(line.key, { accountId: id })}
                    placeholder="Choose an account"
                    label={`Account for line ${index + 1}`}
                    invalid={!!problem && !line.accountId}
                  />
                  <Input value={line.memo} onChange={(e) => update(line.key, { memo: e.target.value })} placeholder="Optional" aria-label={`Memo for line ${index + 1}`} />
                  <Input
                    className="num"
                    inputMode="decimal"
                    placeholder="0.00"
                    aria-label={`Debit for line ${index + 1}`}
                    value={line.debit}
                    onChange={(e) => update(line.key, { debit: e.target.value })}
                    onBlur={(e) => normalize(line.key, 'debit', e.target.value)}
                  />
                  <Input
                    className="num"
                    inputMode="decimal"
                    placeholder="0.00"
                    aria-label={`Credit for line ${index + 1}`}
                    value={line.credit}
                    onChange={(e) => update(line.key, { credit: e.target.value })}
                    onBlur={(e) => normalize(line.key, 'credit', e.target.value)}
                  />
                  <IconButton icon="x" label={`Remove line ${index + 1}`} disabled={lines.length <= 2} onClick={() => setLines((list) => list.filter((l) => l.key !== line.key))} />
                  {problem && <p className="entry-line-problem">{problem}</p>}
                </div>
              );
            })}
            <div className="entry-line entry-line-foot">
              <span>
                <Button
                  size="sm"
                  variant="ghost"
                  icon="plus"
                  onClick={() => {
                    const key = nextKey.current++;
                    // offer the balancing amount on the side that is short
                    const line = blankLine(key);
                    if (difference > 0) line.credit = decimal(difference);
                    else if (difference < 0) line.debit = decimal(-difference);
                    setLines((list) => [...list, line]);
                  }}
                >
                  Add a line
                </Button>
              </span>
              <span className="entry-total-label">Totals</span>
              <span className="num entry-total">{money(totalDebit)}</span>
              <span className="num entry-total">{money(totalCredit)}</span>
              <span />
            </div>
          </div>
        </Card>

        <div className="entry-submit">
          <div className={cx('balance-state', balanced ? 'is-balanced' : totalDebit + totalCredit > 0 ? 'is-off' : '')} role="status">
            <Icon name={balanced ? 'check' : 'info'} size={16} />
            <span>
              {balanced
                ? `Balanced at ${money(totalDebit)}`
                : totalDebit + totalCredit === 0
                  ? 'Enter at least one debit and one credit.'
                  : `Out of balance by ${money(Math.abs(difference))}. ${difference > 0 ? 'Add credits' : 'Add debits'} to match.`}
            </span>
          </div>
          <div className="entry-submit-actions">
            <FormError message={action.error} />
            <LinkButton to={path('ledger')} variant="ghost">
              Cancel
            </LinkButton>
            <Button variant="primary" type="submit" busy={action.busy} disabled={!ready} title={blocker ?? undefined}>
              Post entry
            </Button>
          </div>
        </div>
        {!ready && blocker && balanced && <p className="muted small entry-blocker">{blocker}</p>}
      </form>
    </>
  );
}
