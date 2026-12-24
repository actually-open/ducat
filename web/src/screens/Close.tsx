import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { CloseStep, Period, PeriodStatus } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { dateTime, fullDay, monthLabel, plural } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { Icon } from '../ui/Icon';
import { useConfirm, useToast } from '../ui/overlay';
import { ReconcileCard } from './Reconcile';
import { Badge, Button, Card, cx, EmptyState, ErrorState, Field, Notice, PageHeader, SkeletonRows, Textarea, type Tone } from '../ui/primitives';

/** The day after a date, for a range that starts after the last close. */
const dayAfter = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

const STATUS_LABEL: Record<PeriodStatus, string> = { open: 'Open', locked: 'Closed' };
const STATUS_TONE: Record<PeriodStatus, Tone> = { open: 'neutral', locked: 'pos' };

/** Where a step with nothing per account is worked on, and what the link says. */
const STEP_LINK: Record<string, { to: (p: Period) => string; label: (step: CloseStep) => string }> = {
  feeds: { to: () => 'accounts', label: () => 'Fix connections' },
  review_queue: { to: (p) => `transactions?tab=review&to=${p.end}`, label: (s) => (s.count ? `Categorize ${plural(s.count, 'transaction')}` : 'Open the inbox') },
  proposals: { to: () => 'proposals', label: (s) => (s.count ? `Decide ${plural(s.count, 'proposal')}` : 'Open proposals') },
};

export function Close() {
  const { month: monthParam } = useParams();
  const { api, company, versions, invalidate, canPost, path, refreshCompany, money } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [changing, setChanging] = useState<'close' | 'reopen' | 'fix' | null>(null);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [reconciling, setReconciling] = useState<string | null>(null);

  const periods = useQuery(() => api.periods(), [api, versions.periods, versions.entries]);
  const today = isoToday();
  // closed months run without gaps, so the next one to close is the oldest open month that has ended
  const ended = (p: Period) => p.end < today;
  const nextToClose = [...(periods.data ?? [])].reverse().find((p) => p.status === 'open' && ended(p));
  const month = monthParam ?? nextToClose?.month ?? periods.data?.[0]?.month;
  const period = periods.data?.find((p) => p.month === month);
  useDocumentTitle(period ? `Close ${monthLabel(period.month)}` : 'Close');

  const status = useQuery(
    () => api.closeStatus(month!),
    [api, month, versions.periods, versions.entries, versions.transactions, versions.proposals, versions.connections],
    !!month && /^\d{4}-\d{2}$/.test(month),
  );

  // Closing a month closes every open month before it, so the quickest close is the latest month whose checklist
  // is already done: looked up once, and offered when it is later than the month on screen.
  const latestEnded = (periods.data ?? []).filter((p) => p.status === 'open' && ended(p)).sort((a, b) => b.month.localeCompare(a.month))[0];
  const latestStatus = useQuery(
    () => api.closeStatus(latestEnded!.month),
    [api, latestEnded?.month, versions.periods, versions.entries, versions.transactions, versions.proposals, versions.connections],
    !!latestEnded && !!month && latestEnded.month > month,
  );
  const readyThrough =
    latestEnded && month && latestEnded.month > month && latestStatus.data && latestStatus.data.steps.every((s) => s.done || s.key === 'lock')
      ? latestEnded
      : null;

  if (monthParam && !/^\d{4}-\d{2}$/.test(monthParam)) return <Navigate to={path('close')} replace />;

  const steps = status.data?.steps ?? [];
  const remaining = steps.filter((s) => !s.done).length;
  // closing is itself the last step, so it does not count against closing
  const blocking = steps.filter((s) => !s.done && s.key !== 'lock').length;
  const isEnded = period ? ended(period) : false;
  const closesFrom = period && nextToClose && nextToClose.month < period.month ? nextToClose : null;
  const label = period ? monthLabel(period.month) : '';
  const closeLabel = closesFrom ? `Close ${monthLabel(closesFrom.month)} to ${label}` : `Close ${label}`;
  const laterClosed = period ? (periods.data ?? []).filter((p) => p.status === 'locked' && p.month > period.month).length : 0;

  const after = async () => {
    invalidate('periods', 'proposals', 'transactions');
    await refreshCompany();
  };

  const close = async () => {
    if (!period) return;
    const ok = await confirm({
      title: `${closeLabel}?`,
      body: (
        <>
          <p>
            {closesFrom ? `${monthLabel(closesFrom.month)} through ${label} become` : `${label} becomes`} final: nothing dated in{' '}
            {closesFrom ? 'them' : 'it'} can be posted, reversed or recategorized, and the assistant and the fixer stop working on {closesFrom ? 'them' : 'it'}.
            Open proposals dated in {closesFrom ? 'them' : 'it'} are withdrawn. An admin can reopen with a reason.
          </p>
          {blocking > 0 && (
            <p className="warn-text">
              {plural(blocking, 'checklist item')} {blocking === 1 ? 'is' : 'are'} not done. Your note is kept with the close.
            </p>
          )}
        </>
      ),
      confirmLabel: blocking > 0 ? 'Close anyway' : 'Close',
      danger: blocking > 0,
    });
    if (!ok) return;
    setChanging('close');
    try {
      await api.closeThrough(period.month, note.trim() || undefined);
      setNote('');
      await after();
      toast({ tone: 'success', title: `The books are closed through ${fullDay(period.end)}` });
    } catch (err) {
      toast({ tone: 'error', title: `${label} could not be closed`, body: errorMessage(err) });
    } finally {
      setChanging(null);
    }
  };

  const reopen = async () => {
    if (!period || !reason.trim()) return;
    const ok = await confirm({
      title: `Reopen ${label}?`,
      body: (
        <p>
          Entries dated in {label} can be posted and reversed again
          {laterClosed > 0 ? `, and the ${plural(laterClosed, 'closed month')} after it reopen too, since closed months cannot have gaps` : ''}. Reports you have
          already shared may change. Everyone linked by text is told why.
        </p>
      ),
      confirmLabel: 'Reopen',
      danger: true,
    });
    if (!ok) return;
    setChanging('reopen');
    try {
      await api.reopenPeriod(period.month, reason.trim());
      setReason('');
      await after();
      toast({ tone: 'success', title: `${label} is open again` });
    } catch (err) {
      toast({ tone: 'error', title: `${label} could not be reopened`, body: errorMessage(err) });
    } finally {
      setChanging(null);
    }
  };

  const fix = async () => {
    if (!period) return;
    setChanging('fix');
    try {
      await api.startFix(period.month);
      navigate(path('fix'));
    } catch (err) {
      toast({ tone: 'error', title: `${label} could not be fixed`, body: errorMessage(err) });
    } finally {
      setChanging(null);
    }
  };

  return (
    <>
      <PageHeader
        title="Close"
        subtitle={
          company.closedThrough
            ? `The books are final through ${fullDay(company.closedThrough)}. The assistant reads closed months but never changes them.`
            : 'Nothing is closed yet. Closing a month makes it final: nothing in it changes, and the assistant stops working on it.'
        }
      />

      {readyThrough && canPost && (
        <Notice
          tone="pos"
          icon="check"
          title={`Everything through ${monthLabel(readyThrough.month)} is ready to close`}
          action={
            <Button size="sm" variant="primary" onClick={() => navigate(path(`close/${readyThrough.month}`))}>
              Go to {monthLabel(readyThrough.month)}
            </Button>
          }
        >
          Closing {monthLabel(readyThrough.month)} closes every open month before it in one step.
        </Notice>
      )}

      {periods.loading ? (
        <Card flush>
          <SkeletonRows rows={5} />
        </Card>
      ) : periods.error !== undefined ? (
        <Card>
          <ErrorState error={periods.error} onRetry={() => void periods.reload()} />
        </Card>
      ) : !periods.data || periods.data.length === 0 ? (
        <Card>
          <EmptyState icon="close" title="No months to close yet">
            Months appear here once there are entries in the ledger.
          </EmptyState>
        </Card>
      ) : (
        <div className="close-layout">
          <Card flush className="close-months">
            <ul className="month-list">
              {periods.data.map((p) => (
                <li key={p.month}>
                  <Link to={path(`close/${p.month}`)} className={cx('month-item', p.month === month && 'is-active')} aria-current={p.month === month ? 'page' : undefined}>
                    <span className="month-item-text">
                      <span className="month-item-name">{monthLabel(p.month)}</span>
                      <span className="muted small">
                        {plural(p.entryCount, 'entry', 'entries')}
                        {p.end >= today ? ' · in progress' : ''}
                      </span>
                    </span>
                    <Badge tone={STATUS_TONE[p.status]}>
                      {p.status === 'locked' && <Icon name="close" size={11} />}
                      {STATUS_LABEL[p.status]}
                    </Badge>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>

          <div className="close-detail">
            {!period ? (
              <Card>
                <EmptyState icon="search" title="There is no such month">
                  Choose a month from the list.
                </EmptyState>
              </Card>
            ) : (
              <>
                <Card>
                  <div className="close-head">
                    <div>
                      <h2 className="close-title">{monthLabel(period.month)}</h2>
                      <p className="muted">
                        {fullDay(period.start)} to {fullDay(period.end)} · {plural(period.entryCount, 'entry', 'entries')}
                        {period.lockedAt ? ` · closed ${dateTime(period.lockedAt)}` : ''}
                      </p>
                    </div>
                    <Badge tone={STATUS_TONE[period.status]}>{STATUS_LABEL[period.status]}</Badge>
                  </div>
                  {canPost && period.status === 'open' && isEnded && (
                    <div className="close-form">
                      {blocking > 0 && (
                        <Field label="Note" hint="Why it is fine to close with steps left. Kept with the close." optional>
                          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="$1,200 left in Uncategorized, waiting on receipts" />
                        </Field>
                      )}
                      <div className="close-actions">
                        <Button icon="sparkle" onClick={() => void fix()} busy={changing === 'fix'} disabled={!!changing}>
                          Fix {closesFrom ? `through ${label}` : label}
                        </Button>
                        <Button variant="primary" icon="close" onClick={() => void close()} busy={changing === 'close'} disabled={!!changing}>
                          {closeLabel}
                        </Button>
                      </div>
                    </div>
                  )}
                  {period.status === 'open' && !isEnded && <p className="muted small close-hint">This month has not ended, so it cannot be closed yet.</p>}
                  {canPost && period.status === 'locked' && (
                    <div className="close-form">
                      <Field label="Reopen" hint={laterClosed > 0 ? `The ${plural(laterClosed, 'closed month')} after it reopen too.` : 'Say why, for everyone who relies on these books.'}>
                        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="A Brex statement for this month arrived late" />
                      </Field>
                      <div className="close-actions">
                        <Button onClick={() => void reopen()} busy={changing === 'reopen'} disabled={!!changing || !reason.trim()}>
                          Reopen {label}
                        </Button>
                      </div>
                    </div>
                  )}
                </Card>

                {period.status === 'locked' && (
                  <Notice tone="pos" icon="close" title={`${label} is closed`}>
                    Nothing dated in it can change, and the assistant and the fixer leave it alone. A correction goes in the first open month.
                    {period.closeNote ? ` Closed with a note: ${period.closeNote}` : ''}
                  </Notice>
                )}
                {period.status === 'open' && period.reopenReason && (
                  <Notice tone="warn" icon="alert" title={`Reopened${period.reopenedAt ? ` ${dateTime(period.reopenedAt)}` : ''}`}>
                    {period.reopenReason}
                  </Notice>
                )}

                <Card
                  flush
                  title="Checklist"
                  actions={steps.length > 0 && <span className="muted small">{remaining === 0 ? 'All done' : `${steps.length - remaining} of ${steps.length} done`}</span>}
                >
                  {status.loading ? (
                    <SkeletonRows rows={5} height={60} />
                  ) : status.error !== undefined ? (
                    <ErrorState error={status.error} onRetry={() => void status.reload()} />
                  ) : (
                    <ol className={cx('checklist', status.refreshing && 'is-refreshing')}>
                      {steps.map((step) => {
                        const link = STEP_LINK[step.key];
                        const canFix = !step.done && step.owner === 'agent' && canPost && period.status === 'open' && isEnded;
                        // a step only names who acts while it is open: on a done one the label reads like an alert
                        const showOwner = !step.done && step.key !== 'lock';
                        return (
                          <li key={step.key} className={cx('check-step', step.done && 'is-done')}>
                            <span className="check-mark" aria-label={step.done ? 'Done' : 'Not done'}>
                              {step.done && <Icon name="check" size={13} strokeWidth={2.2} />}
                            </span>
                            <div className="check-step-text">
                              <p className="check-step-title">{step.title}</p>
                              <p className="muted">{step.detail}</p>
                              {!step.done && step.key === 'suspense' && (step.items?.length ?? 0) > 0 && (
                                <ul className="check-items">
                                  {step.items!.map((item) => (
                                    <li key={item.accountId}>
                                      <span className="check-item-name">
                                        <span className="faint">{item.code}</span> {item.name}
                                      </span>
                                      <span className="check-item-amount">
                                        {money(Math.abs(item.amount ?? 0))}
                                        {item.lines ? <span className="faint"> · {plural(item.lines, 'line')}</span> : null}
                                      </span>
                                      <Link to={path(`ledger?account=${item.accountId}&to=${period.end}${company.closedThrough ? `&from=${dayAfter(company.closedThrough)}` : ''}`)} className="link small">
                                        Review and recategorize
                                      </Link>
                                    </li>
                                  ))}
                                </ul>
                              )}
                              {!step.done && step.key === 'reconcile' && (step.items?.length ?? 0) > 0 && (
                                <div className="check-actions">
                                  {step.items!.map((item) => (
                                    <Button key={item.accountId} size="sm" onClick={() => setReconciling(item.accountId)} disabled={!canPost}>
                                      Reconcile {item.name}
                                    </Button>
                                  ))}
                                </div>
                              )}
                              {(canFix || (!step.done && link)) && (
                                <div className="check-actions">
                                  {!step.done && link && (
                                    <Link to={path(link.to(period))} className="btn btn-secondary btn-sm">
                                      <span>{link.label(step)}</span>
                                    </Link>
                                  )}
                                  {canFix && (
                                    <Button size="sm" variant="ghost" icon="sparkle" onClick={() => void fix()} busy={changing === 'fix'} disabled={!!changing}>
                                      Have the agent propose fixes
                                    </Button>
                                  )}
                                </div>
                              )}
                            </div>
                            <div className="check-step-side">
                              {showOwner && (
                                <Badge tone={step.owner === 'agent' ? 'accent' : 'neutral'} title={step.owner === 'agent' ? 'An agent can do this as proposals for you to approve' : 'This step needs a person'}>
                                  {step.owner === 'agent' ? 'Agent can help' : 'Needs you'}
                                </Badge>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </Card>

                <div id="statements">
                  <ReconcileCard period={period} needed={status.data?.reconcileNeeded} openId={reconciling} onOpen={setReconciling} />
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
