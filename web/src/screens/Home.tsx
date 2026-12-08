import { Link, useNavigate } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import type { AuditEvent } from '@florin/shared';
import { client } from '../lib/api';
import { auditActionLabel, channelLabel, monthLabel, plural, timeAgo } from '../lib/format';
import { useAction, useDocumentTitle, useQuery } from '../lib/hooks';
import { useCompany } from '../state/company';
import { useSession } from '../state/session';
import { CashTrendChart, InOutBars } from '../ui/charts';
import { Icon, type IconName } from '../ui/Icon';
import { BigMoney, Button, Card, cx, EmptyState, FormError, LinkButton, Loadable, Money, PageHeader, SkeletonRows } from '../ui/primitives';

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Good evening';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

const ACTOR_ICON: Record<string, IconName> = { user: 'check', agent: 'sparkle', rule: 'rules', system: 'refresh' };

function activityLine(event: AuditEvent, money: (n: number) => string): { title: string; to: string | null } {
  const detail = (event.detail ?? {}) as Record<string, unknown>;
  let title = auditActionLabel(event.action);
  if (event.action === 'entry.posted' && typeof detail.entryNumber === 'number') {
    title = `Posted entry #${detail.entryNumber}${typeof detail.total === 'number' ? ` for ${money(detail.total)}` : ''}`;
  } else if (typeof detail.summary === 'string') title = `${title}: ${detail.summary}`;
  else if (typeof detail.name === 'string') title = `${title}: ${detail.name}`;
  const to =
    event.objectId && event.objectType === 'entry'
      ? `ledger/${event.objectId}`
      : event.objectId && event.objectType === 'proposal'
        ? `proposals/${event.objectId}`
        : event.objectType === 'rule'
          ? 'rules'
          : event.objectType === 'period'
            ? 'close'
            : null;
  return { title, to };
}

export function Home() {
  const { api, company, currency, money, path, versions } = useCompany();
  const { session } = useSession();
  useDocumentTitle(company.name);

  const cash = useQuery(() => api.reports.cash(), [api, versions.entries, versions.transactions]);
  const connections = useQuery(() => api.connections(), [api, versions.connections, versions.transactions, versions.entries]);
  const activity = useQuery(() => api.audit({ limit: 6 }), [api, versions.entries, versions.proposals, versions.rules, versions.periods, versions.accounts]);

  const counts = company.counts;
  const untouched =
    connections.data !== undefined &&
    connections.data.connections.length === 0 &&
    counts.posted + counts.needs_review + counts.pending + counts.proposed + counts.excluded === 0 &&
    cash.data !== undefined &&
    cash.data.totalCash === 0 &&
    (activity.data?.length ?? 0) <= 1;

  const firstName = session?.user.name.split(/\s+/)[0] ?? '';
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  if (untouched) return <GetStarted />;

  const attention: { key: string; icon: IconName; tone: 'accent' | 'warn' | 'neg'; title: string; detail?: string; to: string }[] = [];
  if (counts.needs_review > 0) {
    attention.push({
      key: 'review',
      icon: 'inbox',
      tone: 'accent',
      title: `${plural(counts.needs_review, 'transaction')} ${counts.needs_review === 1 ? 'needs' : 'need'} a category`,
      detail: 'Review suggestions or pick a category.',
      to: path('transactions'),
    });
  }
  if (counts.openProposals > 0) {
    attention.push({
      key: 'proposals',
      icon: 'proposals',
      tone: 'accent',
      title: `${plural(counts.openProposals, 'proposal')} waiting for your review`,
      detail: 'Changes your agents would like to make.',
      to: path('proposals'),
    });
  }
  for (const c of connections.data?.connections ?? []) {
    if (c.status === 'error') {
      attention.push({
        key: `conn-${c.id}`,
        icon: 'alert',
        tone: 'neg',
        title: `${c.displayName} stopped syncing`,
        detail: c.lastError ?? undefined,
        to: path('settings/connections'),
      });
    }
  }
  for (const b of connections.data?.balances ?? []) {
    if (b.difference != null && b.difference !== 0) {
      attention.push({
        key: `bal-${b.sourceAccountId}`,
        icon: 'bank',
        tone: 'warn',
        title: `${b.name} is off by ${money(Math.abs(b.difference))}`,
        detail: `The bank reports ${money(b.reported ?? 0)}; the ledger plus unposted activity comes to ${money(b.ledger + b.unposted)}.`,
        to: path('settings/connections'),
      });
    }
  }

  return (
    <>
      <PageHeader title={`${greeting()}${firstName ? `, ${firstName}` : ''}`} subtitle={today} />

      <Card className="cash-card">
        <Loadable query={cash} skeleton={<div className="skeleton-block" style={{ height: 320 }} />}>
          {(c) => {
            const first = c.trend[0];
            const change = first ? c.totalCash - first.cash : 0;
            return (
              <>
                <div className="cash-head">
                  <div>
                    <p className="stat-label">Total cash</p>
                    <BigMoney value={c.totalCash} currency={currency} />
                    {first && (
                      <p className="cash-change">
                        <span className={cx('num', change > 0 && 'pos')}>{money(change, { sign: true })}</span>
                        <span className="muted"> over the last 90 days</span>
                      </p>
                    )}
                    {c.cashTransactionsInReview > 0 && (
                      <p className="cash-note">
                        What your banks hold today.{' '}
                        <Link to={path('transactions')} className="link">
                          {plural(c.cashTransactionsInReview, 'bank transaction')}
                        </Link>{' '}
                        ({money(c.cashNotYetPosted, { sign: true })} net) {c.cashTransactionsInReview === 1 ? 'is' : 'are'} still in review, so not in the ledger yet.
                      </p>
                    )}
                  </div>
                  <div className="cash-accounts">
                    {c.accounts.map((a) => (
                      <Link key={a.accountId} to={path(`accounts/${a.accountId}`)} className="cash-account">
                        <span className="cash-account-name">{a.name}</span>
                        <Money value={a.balance} currency={currency} />
                      </Link>
                    ))}
                  </div>
                </div>
                <CashTrendChart points={c.trend} currency={currency} />
              </>
            );
          }}
        </Loadable>
      </Card>

      <div className="grid grid-3">
        <Card title={`In and out, ${monthLabel(isoToday().slice(0, 7)).split(' ')[0]}`}>
          <Loadable query={cash} rows={2}>
            {(c) => (
              <>
                <InOutBars moneyIn={c.thisMonth.moneyIn} moneyOut={c.thisMonth.moneyOut} currency={currency} />
                <div className="stat-foot">
                  <span className="muted">Net this month</span>
                  <Money value={c.thisMonth.net} currency={currency} colored sign />
                </div>
              </>
            )}
          </Loadable>
        </Card>
        <Card title="Runway">
          <Loadable query={cash} rows={2}>
            {(c) => (
              <>
                <p className="stat-value">
                  {c.runwayMonths != null
                    ? c.runwayMonths >= 36
                      ? '3+ years'
                      : `${c.runwayMonths.toFixed(1)} months`
                    : c.averageMonthlyNet < 0
                      ? 'Out of cash'
                      : c.averageMonthlyNet === 0
                        ? 'Too early to say'
                        : 'Not burning'}
                </p>
                <p className="muted stat-note">
                  {c.runwayMonths != null
                    ? 'At the average burn of the last three full months.'
                    : c.averageMonthlyNet < 0
                      ? 'Cash is at or below zero while money is still going out.'
                      : c.averageMonthlyNet === 0
                        ? 'There is no full month of activity to average yet.'
                        : 'Cash has grown on average over the last three full months.'}
                  {c.cashTransactionsInReview > 0 && ' Provisional: a deposit still in review counts as income unless it is suggested as money raised or borrowed.'}
                </p>
                <div className="stat-foot">
                  <span className="muted">{c.averageMonthlyNet < 0 ? 'Average monthly burn' : 'Average monthly net'}</span>
                  <Money value={c.averageMonthlyNet < 0 ? -c.averageMonthlyNet : c.averageMonthlyNet} currency={currency} colored={c.averageMonthlyNet > 0} sign={c.averageMonthlyNet > 0} />
                </div>
              </>
            )}
          </Loadable>
        </Card>
        <Card title="Cards owed">
          <Loadable query={cash} rows={2}>
            {(c) => (
              <>
                <p className="stat-value num">{money(Math.abs(c.creditCardsOwed))}</p>
                <p className="muted stat-note">
                  {c.creditCardsOwed > 0
                    ? c.cardsNotYetPosted > 0
                      ? `Across credit cards. Includes ${money(c.cardsNotYetPosted)} still in review, so not in the ledger yet.`
                      : 'Across credit cards.'
                    : c.creditCardsOwed < 0
                      ? 'In credit: payments are ahead of the charges.'
                      : 'Nothing owed on credit cards.'}
                </p>
                <div className="stat-foot">
                  <span className="muted">Cash after cards</span>
                  <Money value={c.totalCash - c.creditCardsOwed} currency={currency} />
                </div>
              </>
            )}
          </Loadable>
        </Card>
      </div>

      <div className="grid grid-2">
        <Card title="Needs your attention" flush>
          {connections.loading ? (
            <SkeletonRows rows={3} />
          ) : attention.length === 0 ? (
            <EmptyState icon="check" title="You are all caught up">
              Nothing is waiting for review and every connection agrees with the books.
            </EmptyState>
          ) : (
            <ul className="attention">
              {attention.map((item) => (
                <li key={item.key}>
                  <Link to={item.to} className="attention-item">
                    <span className={cx('attention-icon', `tone-${item.tone}`)}>
                      <Icon name={item.icon} size={16} />
                    </span>
                    <span className="attention-text">
                      <span className="attention-title">{item.title}</span>
                      {item.detail && <span className="attention-detail">{item.detail}</span>}
                    </span>
                    <Icon name="chevronRight" size={15} className="faint" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Recent activity" flush actions={<Link to={path('ledger')} className="card-link">Open ledger</Link>}>
          <Loadable query={activity} rows={5}>
            {(events) =>
              events.length === 0 ? (
                <EmptyState icon="history" title="No activity yet">
                  Entries, approvals and rule changes will show up here as they happen.
                </EmptyState>
              ) : (
                <ul className="activity">
                  {events.map((event) => {
                    const line = activityLine(event, (n) => money(n));
                    const body = (
                      <>
                        <span className="activity-icon">
                          <Icon name={ACTOR_ICON[event.actorKind] ?? 'dot'} size={14} />
                        </span>
                        <span className="activity-text">
                          <span className="activity-title">{line.title}</span>
                          <span className="activity-detail">
                            {event.actorLabel} · {channelLabel(event.channel)}
                          </span>
                        </span>
                        <time className="activity-time" dateTime={event.createdAt}>
                          {timeAgo(event.createdAt)}
                        </time>
                      </>
                    );
                    return (
                      <li key={event.id}>
                        {line.to ? (
                          <Link to={path(line.to)} className="activity-item">
                            {body}
                          </Link>
                        ) : (
                          <div className="activity-item">{body}</div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </Loadable>
        </Card>
      </div>
    </>
  );
}

/** A brand-new company with nothing in it: offer the three ways to begin. */
function GetStarted() {
  const { company, path } = useCompany();
  const { refresh } = useSession();
  const navigate = useNavigate();
  const action = useAction();

  const loadDemo = () =>
    action.run(async () => {
      const demo = await client.createCompany(`${company.name} (demo)`.slice(0, 120), true);
      await refresh();
      navigate(`/c/${demo.id}`);
    });

  return (
    <>
      <PageHeader title={`Welcome to ${company.name}`} />
      <div className="grid grid-3 start-grid">
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="bank" size={20} />
          </span>
          <h2 className="start-title">Connect a bank</h2>
          <p className="muted">Link a bank, card or payment processor. Transactions arrive on their own and Ducat suggests a category for each.</p>
          <LinkButton to={path('settings/connections')} variant="primary" icon="plug">
            Connect a bank
          </LinkButton>
        </Card>
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="download" size={20} />
          </span>
          <h2 className="start-title">Import a CSV</h2>
          <p className="muted">Have a statement export? Paste it or upload the file and Ducat reads the dates, descriptions and amounts.</p>
          <LinkButton to={path('settings/connections?import=1')} icon="arrowRight">
            Import a statement
          </LinkButton>
        </Card>
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="sparkle" size={20} />
          </span>
          <h2 className="start-title">Load demo data</h2>
          <p className="muted">
            Look around first. This creates a separate company, “{company.name} (demo)”, with three months of made-up activity, so your real books
            stay clean.
          </p>
          <Button onClick={() => void loadDemo()} busy={action.busy}>
            {action.busy ? 'Building demo company' : 'Load demo data'}
          </Button>
          <FormError message={action.error} />
        </Card>
      </div>
      <Card className="start-more" title="Once transactions are in">
        <ul className="start-list">
          <li>
            <Icon name="sparkle" size={16} />
            <span>
              <strong>Let Claude do the first pass.</strong> Connect Claude to these books and it proposes a category for everything waiting; you
              approve the batch.{' '}
              <Link to={path('settings/agents')} className="link">
                Set up Claude
              </Link>
            </span>
          </li>
          <li>
            <Icon name="phone" size={16} />
            <span>
              <strong>Do your books by text.</strong> Link your phone and Ducat texts you when something needs a category; reply to answer.{' '}
              <Link to={path('settings/imessage')} className="link">
                Set up iMessage
              </Link>
            </span>
          </li>
          <li>
            <Icon name="rules" size={16} />
            <span>
              <strong>Teach it once.</strong> Categorize a vendor and Ducat suggests the same for the rest; a rule makes it automatic.{' '}
              <Link to={path('rules')} className="link">
                Rules
              </Link>
            </span>
          </li>
        </ul>
      </Card>
    </>
  );
}
