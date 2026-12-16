import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Proposal, ProposalStatus } from '@florin/shared';
import { errorMessage, isNotFound } from '../lib/api';
import { ACCOUNT_TYPE_SINGULAR, actorKindLabel, channelLabel, dateTime, day, describeConditions, fullDay, humanize, plural, proposalKindLabel, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery, useQueryParams } from '../lib/hooks';
import { q, useWarmQuery } from '../lib/queries';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { ImpactTable } from '../ui/Impact';
import { Markdown } from '../ui/Markdown';
import { Modal, useConfirm, useToast } from '../ui/overlay';
import {
  Badge,
  Button,
  Card,
  ConfidenceMeter,
  cx,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  FormError,
  Money,
  PageHeader,
  SkeletonRows,
  Spinner,
  Tabs,
  Textarea,
  type Tone,
} from '../ui/primitives';

type Tab = 'open' | 'approved' | 'rejected';
/** Proposals loaded at first; Show more loads more. */
const PAGE = 50;
const isTab = (value: string | null): value is Tab => value === 'open' || value === 'approved' || value === 'rejected';

const STATUS_TONE: Record<ProposalStatus, Tone> = { open: 'accent', approved: 'pos', rejected: 'neg', superseded: 'neutral', withdrawn: 'neutral' };
const STATUS_LABEL: Record<ProposalStatus, string> = { open: 'Open', approved: 'Approved', rejected: 'Rejected', superseded: 'Superseded', withdrawn: 'Withdrawn' };

const previewTotal = (p: Proposal): number => p.preview.reduce((sum, l) => sum + l.debit, 0);

function Proposer({ proposal }: { proposal: Proposal }) {
  return (
    <span className="proposer">
      <span className={cx('proposer-avatar', proposal.actorKind === 'agent' && 'is-agent')}>
        <Icon name={proposal.actorKind === 'agent' ? 'sparkle' : proposal.actorKind === 'rule' ? 'rules' : 'check'} size={13} />
      </span>
      <span className="proposer-name">{proposal.actorLabel}</span>
      <span className="muted">via {channelLabel(proposal.channel)}</span>
    </span>
  );
}

/** What approving the whole set would do to the books, worked out when asked for: a long set takes a moment. */
function ChangeSetImpactPanel({ changeSet }: { changeSet: string }) {
  const { api, currency, versions } = useCompany();
  const [open, setOpen] = useState(false);
  const impact = useQuery(() => api.changeSetImpact(changeSet), [api, changeSet], open, [versions.proposals, versions.entries]);
  return (
    <div className="changeset-impact">
      <Button variant="ghost" size="sm" icon={open ? 'chevronDown' : 'chevronRight'} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Effect on the books
      </Button>
      {open &&
        (impact.error !== undefined ? (
          <ErrorState error={impact.error} onRetry={() => void impact.reload()} />
        ) : impact.data ? (
          <ImpactTable impact={impact.data} currency={currency} />
        ) : (
          <SkeletonRows rows={3} />
        ))}
    </div>
  );
}

export function Proposals() {
  const warmQuery = useWarmQuery();
  useDocumentTitle('Proposals');
  const { api, company, versions, invalidate, canPost, currency, path, accountById, money, adjustCounts } = useCompany();

  /** What a batch of categorizations adds up to, by category, so it can be judged without reading every row. */
  const byCategory = (items: Proposal[]): { name: string; count: number; total: number }[] => {
    const totals = new Map<string, { name: string; count: number; total: number }>();
    for (const p of items) {
      const accountId = p.kind === 'categorize' || p.kind === 'recategorize' ? (p.payload?.accountId as string | undefined) : undefined;
      if (!accountId) continue;
      const line = p.preview.find((l) => l.accountId === accountId);
      const entry = totals.get(accountId) ?? { name: accountById.get(accountId)?.name ?? line?.accountName ?? 'Unknown', count: 0, total: 0 };
      entry.count++;
      entry.total += line ? Math.abs(line.debit - line.credit) : 0;
      totals.set(accountId, entry);
    }
    return [...totals.values()].sort((a, b) => b.total - a.total);
  };
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [params, setParams] = useQueryParams();
  const tab: Tab = isTab(params.get('status')) ? (params.get('status') as Tab) : 'open';
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [rejecting, setRejecting] = useState<Proposal | null>(null);

  // a page at a time: each proposal is built with its preview, and two hundred at once kept the page waiting
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [tab]);
  const query = useQuery(...q.proposals(api, versions, tab, limit));
  // the list is a page; a change set can be longer than what is loaded, and approving it approves all of it
  const sets = useQuery(() => api.changeSets(), [api, versions.proposals], tab === 'open');
  const sizeOf = (changeSet: string, loaded: number): number =>
    Math.max(loaded, sets.data?.find((c) => c.changeSet === changeSet)?.open ?? 0);
  /** A whole change set being approved: said on the page, since a long one takes the server a while. */
  const [approvingSet, setApprovingSet] = useState<{ changeSet: string; count: number } | null>(null);

  /** Proposals in the same change set are shown together, where the first of them appears. */
  const groups = useMemo(() => {
    const out: { changeSet: string | null; items: Proposal[] }[] = [];
    const index = new Map<string, number>();
    for (const p of query.data ?? []) {
      if (p.changeSet) {
        const at = index.get(p.changeSet);
        if (at !== undefined) {
          out[at]!.items.push(p);
          continue;
        }
        index.set(p.changeSet, out.length);
      }
      out.push({ changeSet: p.changeSet, items: [p] });
    }
    return out;
  }, [query.data]);

  // putting rows back happens after a wait, by when the counts this render saw are out of date
  const adjust = useRef(adjustCounts);
  adjust.current = adjustCounts;

  /** Take proposals off the open list at once, ahead of the server; returns how to put them back. */
  const takeOff = (ids: string[], notLoaded = 0) => {
    const before = query.data;
    if (!before || tab !== 'open') return () => undefined;
    const gone = before.filter((p) => ids.includes(p.id)).length + notLoaded;
    query.setData(before.filter((p) => !ids.includes(p.id)));
    adjustCounts({ openProposals: -gone });
    return () => {
      query.setData(before);
      adjust.current({ openProposals: gone });
    };
  };

  /** Run a decision: its rows leave the open list straight away, and come back if the server refuses it. */
  const withBusy = async (ids: string[], fn: () => Promise<void>, notLoaded = 0) => {
    setBusy((b) => new Set([...b, ...ids]));
    const putBack = takeOff(ids, notLoaded);
    try {
      await fn();
      invalidate('proposals', 'transactions', 'entries', 'rules', 'accounts');
    } catch (err) {
      putBack();
      toast({ tone: 'error', title: 'That did not go through', body: errorMessage(err) });
    } finally {
      setBusy((b) => {
        const next = new Set(b);
        for (const id of ids) next.delete(id);
        return next;
      });
    }
  };

  const approve = (p: Proposal) =>
    withBusy([p.id], async () => {
      const result = await api.approveProposal(p.id);
      toast({
        tone: 'success',
        title: 'Proposal approved',
        body: p.summary,
        action: result.resultingEntryId ? { label: 'View entry', to: path(`ledger/${result.resultingEntryId}`) } : undefined,
      });
    });

  const approveAll = async (changeSet: string, items: Proposal[]) => {
    const count = sizeOf(changeSet, items.length);
    const ok = await confirm({
      title: `Approve all ${count} proposals?`,
      body: `Everything in the change set “${changeSet}” will be applied to the ledger together${
        count > items.length ? `, including the ${count - items.length} not shown on this page yet` : ''
      }. Each posted entry can still be reversed afterwards.`,
      confirmLabel: `Approve ${count}`,
    });
    if (!ok) return;
    setApprovingSet({ changeSet, count });
    try {
      await withBusy(
        items.map((p) => p.id),
        async () => {
          const result = await api.approveChangeSet(changeSet);
          toast({ tone: 'success', title: `Approved ${plural(result.length, 'proposal')}`, body: changeSet });
        },
        count - items.length,
      );
    } finally {
      setApprovingSet(null);
    }
  };

  const rejectAll = async (changeSet: string, items: Proposal[]) => {
    const count = sizeOf(changeSet, items.length);
    const ok = await confirm({
      title: `Reject all ${count} proposals?`,
      body: `Nothing in “${changeSet}” will be applied. They are kept under Rejected.`,
      confirmLabel: `Reject ${count}`,
      danger: true,
    });
    if (!ok) return;
    await withBusy(
      items.map((p) => p.id),
      async () => {
        const { rejected } = await api.rejectChangeSet(changeSet);
        toast({ tone: 'success', title: `Rejected ${plural(rejected, 'proposal')}`, body: changeSet });
      },
      count - items.length,
    );
  };

  const row = (p: Proposal) => {
    const total = previewTotal(p);
    const subject = p.subject;
    return (
      <li key={p.id}>
        <div
          className={cx('proposal-row', busy.has(p.id) && 'is-busy')}
          role="link"
          onMouseEnter={() => warmQuery(company.id, q.proposal(api, versions, p.id))}
          tabIndex={0}
          onClick={() => navigate(path(`proposals/${p.id}`))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.target === e.currentTarget) navigate(path(`proposals/${p.id}`));
          }}
        >
          <div className="proposal-row-main">
            {subject ? (
              <>
                <p className="proposal-summary" title={`${subject.description}\n${p.summary}`}>
                  {subject.merchantName || subject.description}
                </p>
                <p className="proposal-subject">
                  <span>{day(subject.date)}</span>
                  <span className="faint">·</span>
                  <span>{subject.accountName}</span>
                  {subject.to && (
                    <>
                      <span className="faint">·</span>
                      <span className="proposal-move">
                        {subject.from ? <span className="proposal-from">{subject.from}</span> : <span className="muted">Uncategorized</span>}
                        <Icon name="arrowRight" size={12} />
                        <span className="proposal-to">{subject.to}</span>
                      </span>
                    </>
                  )}
                  {!subject.to && (
                    <>
                      <span className="faint">·</span>
                      <span>{p.summary}</span>
                    </>
                  )}
                </p>
              </>
            ) : (
              <p className="proposal-summary" title={p.summary}>
                {p.summary}
              </p>
            )}
            <p className="proposal-meta">
              <Proposer proposal={p} />
              <span className="faint">·</span>
              <time className="muted" dateTime={p.createdAt} title={dateTime(p.createdAt)}>
                {timeAgo(p.createdAt)}
              </time>
            </p>
          </div>
          <div className="proposal-row-side">
            {p.confidence != null && <ConfidenceMeter value={p.confidence} />}
            {subject ? (
              <Money value={subject.amount} currency={currency} className="proposal-amount" />
            ) : (
              total > 0 && <Money value={total} currency={currency} className="proposal-amount" />
            )}
            {p.status !== 'open' && <Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>}
            {p.status === 'open' && canPost && (
              <span className="proposal-actions" onClick={(e) => e.stopPropagation()}>
                <Button size="sm" onClick={() => setRejecting(p)} disabled={busy.has(p.id)}>
                  Reject
                </Button>
                <Button size="sm" variant="primary" onClick={() => void approve(p)} disabled={busy.has(p.id)}>
                  Approve
                </Button>
              </span>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <>
      <PageHeader
        title="Proposals"
      />
      <Tabs<Tab>
        value={tab}
        onChange={(key) => setParams({ status: key === 'open' ? null : key }, false)}
        items={[
          { key: 'open', label: 'Open', count: company.counts.openProposals },
          { key: 'approved', label: 'Approved' },
          { key: 'rejected', label: 'Rejected' },
        ]}
      />

      {approvingSet && (
        <Card>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center' }} role="status">
            <Spinner />
            <span>
              Approving {plural(approvingSet.count, 'proposal')} in “{humanize(approvingSet.changeSet)}”…{' '}
              <span className="muted">A long set can take a minute. They stay open until all of them are in.</span>
            </span>
          </div>
        </Card>
      )}
      {query.loading || (groups.length === 0 && tab === 'open' && !approvingSet && (busy.size > 0 || query.refreshing)) ? (
        <Card flush>
          <SkeletonRows rows={5} height={68} />
        </Card>
      ) : query.error !== undefined ? (
        <Card>
          <ErrorState error={query.error} onRetry={() => void query.reload()} />
        </Card>
      ) : groups.length === 0 && approvingSet ? null : groups.length === 0 ? (
        <Card>
          {tab === 'open' ? (
            <EmptyState
              icon="proposals"
              title="No open proposals"
              action={
                <Link className="btn btn-secondary" to={path('api-keys')}>
                  <span>Connect Claude</span>
                </Link>
              }
            >
              When Claude or the iMessage assistant wants to categorize a transaction, post an entry or add a rule, it shows up here for your review.
            </EmptyState>
          ) : (
            <EmptyState icon="proposals" title={`No ${tab} proposals`}>
              Proposals you {tab === 'approved' ? 'approve' : 'reject'} are kept here as a record.
            </EmptyState>
          )}
        </Card>
      ) : (
        <div className={cx('stack', query.refreshing && 'is-refreshing')}>
          {groups.map((group) =>
            group.changeSet ? (
              <Card
                key={group.changeSet}
                flush
                title={
                  <span className="changeset-title">
                    <Icon name="proposals" size={15} />
                    {humanize(group.changeSet)}
                    <span className="muted">
                      · {plural(sizeOf(group.changeSet, group.items.length), 'proposal')} from {group.items[0]!.actorLabel}
                      {sizeOf(group.changeSet, group.items.length) > group.items.length && ` · first ${group.items.length} shown`}
                    </span>
                  </span>
                }
                actions={
                  tab === 'open' &&
                  canPost &&
                  group.items.length > 1 && (
                    <>
                    <Button size="sm" onClick={() => void rejectAll(group.changeSet!, group.items)} disabled={group.items.some((p) => busy.has(p.id))}>
                      Reject all
                    </Button>
                    <Button size="sm" variant="primary" icon="check" onClick={() => void approveAll(group.changeSet!, group.items)} disabled={group.items.some((p) => busy.has(p.id))}>
                      Approve all {sizeOf(group.changeSet!, group.items.length)}
                    </Button>
                    </>
                  )
                }
              >
                {group.items.length >= 4 && byCategory(group.items).length > 0 && (
                  <div className="changeset-summary">
                    {byCategory(group.items).map((c) => (
                      <span key={c.name} className="changeset-chip">
                        <span className="changeset-chip-name">{c.name}</span>
                        <span className="muted">
                          {c.count} · {money(c.total)}
                        </span>
                      </span>
                    ))}
                  </div>
                )}
                {tab === 'open' && <ChangeSetImpactPanel changeSet={group.changeSet} />}
                <ul className="proposal-list">{group.items.map(row)}</ul>
              </Card>
            ) : (
              <Card key={group.items[0]!.id} flush>
                <ul className="proposal-list">{group.items.map(row)}</ul>
              </Card>
            ),
          )}
          {(query.data?.length ?? 0) >= limit && (
            <div className="proposals-more">
              <Button onClick={() => setLimit((n) => n + PAGE * 2)} busy={query.refreshing}>
                Show more
              </Button>
            </div>
          )}
        </div>
      )}

      {rejecting && (
        <RejectModal
          proposal={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            // the server has said yes by now: it leaves the list without waiting for the refresh
            takeOff([rejecting.id]);
            setRejecting(null);
            invalidate('proposals', 'transactions');
          }}
        />
      )}
    </>
  );
}

function RejectModal({ proposal, onClose, onDone }: { proposal: Proposal; onClose: () => void; onDone: () => void }) {
  const { api } = useCompany();
  const toast = useToast();
  const [comment, setComment] = useState('');
  const action = useAction();
  const submit = () =>
    action.run(async () => {
      await api.rejectProposal(proposal.id, comment.trim() || undefined);
      toast({ tone: 'success', title: 'Proposal rejected', body: proposal.summary });
      onDone();
    });
  return (
    <Modal
      title="Reject this proposal?"
      description={proposal.summary}
      onClose={onClose}
      busy={action.busy}
      footer={
        <>
          <Button onClick={onClose} disabled={action.busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={() => void submit()} busy={action.busy}>
            Reject
          </Button>
        </>
      }
    >
      <div className="form">
        <Field label="Why?" hint={`${proposal.actorLabel} sees this comment and can use it to do better next time.`} optional>
          <Textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="This is a personal charge, not a business expense." data-autofocus />
        </Field>
        <FormError message={action.error} />
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ detail

export function ProposalDetail() {
  const { proposalId = '' } = useParams();
  return <ProposalDetailInner key={proposalId} proposalId={proposalId} />;
}

function ProposalDetailInner({ proposalId }: { proposalId: string }) {
  const { api, versions, invalidate, canPost, currency, path, accountById } = useCompany();
  const toast = useToast();
  const query = useQuery(...q.proposal(api, versions, proposalId));
  const p = query.data;
  useDocumentTitle(p ? p.summary : 'Proposal');

  const transaction = useQuery(() => api.transaction(p!.transactionId!), [api, p?.transactionId], !!p?.transactionId);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const approving = useAction();
  const commenting = useAction();

  if (query.loading) {
    return (
      <>
        <PageHeader title="Proposal" back={{ to: path('proposals'), label: 'Proposals' }} />
        <Card flush>
          <SkeletonRows rows={5} />
        </Card>
      </>
    );
  }
  if (!p) {
    return (
      <>
        <PageHeader title="Proposal" back={{ to: path('proposals'), label: 'Proposals' }} />
        <Card>
          {isNotFound(query.error) ? (
            <EmptyState icon="search" title="This proposal does not exist">
              It may belong to another company, or the link may be wrong.
            </EmptyState>
          ) : (
            <ErrorState error={query.error} onRetry={() => void query.reload()} />
          )}
        </Card>
      </>
    );
  }

  const open = p.status === 'open';
  const totalDebit = p.preview.reduce((sum, l) => sum + l.debit, 0);
  const totalCredit = p.preview.reduce((sum, l) => sum + l.credit, 0);
  const payload = (p.payload ?? {}) as Record<string, any>;

  const approve = () =>
    approving.run(async () => {
      const result = await api.approveProposal(p.id);
      query.setData(result);
      invalidate('proposals', 'transactions', 'entries', 'rules', 'accounts');
      toast({
        tone: 'success',
        title: 'Proposal approved',
        action: result.resultingEntryId ? { label: 'View entry', to: path(`ledger/${result.resultingEntryId}`) } : undefined,
      });
    });

  const addComment = () =>
    commenting.run(async () => {
      const result = await api.commentOnProposal(p.id, comment.trim());
      query.setData(result);
      setComment('');
    });

  /** What a proposal would do when it does not post lines: a rule or a change to the chart of accounts. */
  const nonPosting = (): { label: string; value: string }[] | null => {
    if (p.kind === 'rule') {
      const target = accountById.get(payload.actions?.accountId);
      return [
        { label: 'Rule name', value: String(payload.name ?? '') },
        { label: 'When', value: describeConditions(payload.conditions ?? {}, currency) },
        { label: 'Categorize to', value: target ? `${target.code} ${target.name}` : 'An account' },
      ];
    }
    if (p.kind === 'account_change') {
      const target = accountById.get(payload.accountId);
      if (payload.op === 'create') {
        return [
          { label: 'Change', value: 'Add an account' },
          { label: 'Account', value: `${payload.code ?? ''} ${payload.name ?? ''}`.trim() },
          { label: 'Type', value: ACCOUNT_TYPE_SINGULAR[payload.type as keyof typeof ACCOUNT_TYPE_SINGULAR] ?? String(payload.type ?? '') },
        ];
      }
      if (payload.op === 'rename') {
        return [
          { label: 'Change', value: 'Rename an account' },
          { label: 'Account', value: target ? `${target.code} ${target.name}` : 'An account' },
          { label: 'New name', value: String(payload.name ?? '') },
        ];
      }
      return [
        { label: 'Change', value: 'Deactivate an account' },
        { label: 'Account', value: target ? `${target.code} ${target.name}` : 'An account' },
      ];
    }
    return null;
  };
  const facts = nonPosting();

  return (
    <>
      <PageHeader
        back={{ to: path('proposals'), label: 'Proposals' }}
        title={
          <span className="title-row">
            {p.summary}
            <Badge tone={STATUS_TONE[p.status]}>{STATUS_LABEL[p.status]}</Badge>
          </span>
        }
        subtitle={<Proposer proposal={p} />}
        actions={
          open &&
          canPost && (
            <>
              <Button onClick={() => setRejecting(true)} disabled={approving.busy}>
                Reject
              </Button>
              <Button variant="primary" icon="check" onClick={() => void approve()} busy={approving.busy}>
                Approve
              </Button>
            </>
          )
        }
      />
      <FormError message={approving.error} />

      <div className="detail-grid">
        <div className="detail-main">
          <Card flush title={open ? 'What this would post' : p.status === 'approved' ? 'What was posted' : 'What this would have posted'}>
            {p.preview.length > 0 ? (
              <div className="table-scroll">
                <table className="table table-lines">
                  <thead>
                    <tr>
                      <th>Account</th>
                      <th className="num">Debit</th>
                      <th className="num">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.preview.map((line, i) => (
                      <tr key={i}>
                        <td>
                          <Link to={path(`chart/${line.accountId}`)} className="account-link">
                            <span className="picker-code">{line.accountCode}</span>
                            {line.accountName}
                          </Link>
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
                      <td>
                        {totalDebit === totalCredit ? (
                          <span className="balanced">
                            <Icon name="check" size={14} />
                            Debits equal credits
                          </span>
                        ) : (
                          'Totals'
                        )}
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
            ) : facts ? (
              <div className="card-pad">
                <Facts items={facts} />
                <p className="muted small">This does not post an entry. It changes how Ducat is set up.</p>
              </div>
            ) : (
              <div className="card-pad">
                <p className="muted">
                  {open
                    ? 'The lines cannot be previewed right now, usually because something this proposal depends on has changed. Approving will re-check it.'
                    : 'There are no lines to show for this proposal.'}
                </p>
              </div>
            )}
            {(payload.date || payload.memo) && p.preview.length > 0 && (
              <div className="card-pad card-pad-top">
                <Facts
                  items={[
                    ...(typeof payload.date === 'string' ? [{ label: 'Entry date', value: fullDay(payload.date) }] : []),
                    ...(typeof payload.memo === 'string' && payload.memo ? [{ label: 'Memo', value: payload.memo }] : []),
                  ]}
                />
              </div>
            )}
          </Card>

          {p.reasoning && (
            <Card title="Reasoning">
              <Markdown text={p.reasoning} />
            </Card>
          )}

          {p.transactionId && (
            <Card flush title="Bank transaction">
              {transaction.data ? (
                <ul className="linked-list">
                  <li>
                    <Link to={path(`transactions?tab=all&txn=${transaction.data.id}`)} className="linked-item">
                      <Icon name={transaction.data.sourceAccountKind === 'credit_card' ? 'card' : 'bank'} size={16} />
                      <span className="linked-text">
                        <span>{transaction.data.merchantName ?? transaction.data.description}</span>
                        <span className="muted small">
                          {day(transaction.data.date)} · {transaction.data.sourceAccountName}
                        </span>
                      </span>
                      <Money value={transaction.data.amount} currency={transaction.data.currency || currency} colored />
                    </Link>
                  </li>
                </ul>
              ) : transaction.error !== undefined ? (
                <p className="card-pad muted">The linked transaction could not be loaded.</p>
              ) : (
                <SkeletonRows rows={1} />
              )}
            </Card>
          )}

          <Card title="Discussion">
            {p.comments.length === 0 ? (
              <p className="muted">No comments yet. Anything you write here is visible to the agent that made the proposal.</p>
            ) : (
              <ol className="comments">
                {p.comments.map((c) => (
                  <li key={c.id} className="comment">
                    <span className={cx('proposer-avatar', c.actorKind === 'agent' && 'is-agent')}>
                      <Icon name={c.actorKind === 'agent' ? 'sparkle' : 'message'} size={13} />
                    </span>
                    <div className="comment-body">
                      <p className="comment-head">
                        <span className="comment-author">{c.actorLabel}</span>
                        <time className="muted small" dateTime={c.createdAt} title={dateTime(c.createdAt)}>
                          {timeAgo(c.createdAt)}
                        </time>
                      </p>
                      <p className="comment-text">{c.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
            {canPost && (
              <form
                className="comment-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (comment.trim()) void addComment();
                }}
              >
                <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment" aria-label="Add a comment" />
                <div className="comment-form-foot">
                  <FormError message={commenting.error} />
                  <Button type="submit" busy={commenting.busy} disabled={!comment.trim()}>
                    Comment
                  </Button>
                </div>
              </form>
            )}
          </Card>
        </div>

        <aside className="detail-side">
          <Card title="Details">
            <Facts
              items={[
                {
                  label: 'Proposed by',
                  value: (
                    <span className="stack-end">
                      <span>{p.actorLabel}</span>
                      <Badge tone={p.actorKind === 'agent' ? 'accent' : 'neutral'}>{actorKindLabel(p.actorKind)}</Badge>
                    </span>
                  ),
                },
                { label: 'Through', value: channelLabel(p.channel) },
                { label: 'Kind', value: proposalKindLabel(p.kind) },
                { label: 'Confidence', value: <ConfidenceMeter value={p.confidence} /> },
                { label: 'Proposed', value: dateTime(p.createdAt) },
                ...(p.changeSet ? [{ label: 'Change set', value: p.changeSet }] : []),
                ...(p.reviewedBy ? [{ label: p.status === 'approved' ? 'Approved by' : 'Reviewed by', value: p.reviewedBy }] : []),
                ...(p.reviewedAt ? [{ label: 'Reviewed', value: dateTime(p.reviewedAt) }] : []),
                ...(p.resultingEntryId
                  ? [
                      {
                        label: 'Entry',
                        value: (
                          <Link className="link" to={path(`ledger/${p.resultingEntryId}`)}>
                            View the entry
                          </Link>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          </Card>
        </aside>
      </div>

      {rejecting && (
        <RejectModal
          proposal={p}
          onClose={() => setRejecting(false)}
          onDone={() => {
            setRejecting(false);
            invalidate('proposals', 'transactions');
          }}
        />
      )}
    </>
  );
}
