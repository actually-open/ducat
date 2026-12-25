import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isoToday } from '@florin/shared';
import { monthLabel, plural, splitAccountName } from '../lib/format';
import { useDocumentTitle, useQuery } from '../lib/hooks';
import { q } from '../lib/queries';
import { quickBooksStarted, setQuickBooksStarted } from '../lib/quickbooks-start';
import quickBooksLogo from '../assets/providers/quickbooks.svg';
import { useCompany } from '../state/company';
import { useCanImportQuickBooks } from './QuickBooksBanner';
import { useSession } from '../state/session';
import { HomeChart } from './HomeChart';
import { Icon } from '../ui/Icon';
import { Card, EmptyState, IconButton, LinkButton, Loadable, Money, PageHeader } from '../ui/primitives';

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 5) return 'Good evening';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function Home() {
  const { api, company, currency, money, path, versions } = useCompany();
  const { session } = useSession();
  useDocumentTitle(company.name);
  const [showEmpty, setShowEmpty] = useState(false);

  const cash = useQuery(...q.cash(api, versions));
  const connections = useQuery(...q.connections(api, versions));
  const activity = useQuery(...q.activity(api, versions));

  const counts = company.counts;
  const untouched =
    connections.data !== undefined &&
    connections.data.connections.length === 0 &&
    counts.posted + counts.needs_review + counts.pending + counts.proposed + counts.excluded === 0 &&
    cash.data !== undefined &&
    cash.data.totalCash === 0 &&
    (activity.data?.length ?? 0) <= 1;

  const firstName = session?.user.name.split(/\s+/)[0] ?? '';

  if (untouched) return <GetStarted />;

  return (
    <>
      <PageHeader
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        actions={
          <Link to={path('build')} className="home-own">
            <span className="home-own-icon">
              <Icon name="hammer" size={17} />
            </span>
            <span className="home-own-text">
              <span className="home-own-ask">Don’t like our dashboard?</span>
              <span className="home-own-do">Build your own</span>
            </span>
            <Icon name="chevronRight" size={15} className="faint" />
          </Link>
        }
      />
      <FromQuickBooks />

      <div className="home-top">
        <Card className="home-cash">
          <Loadable query={cash} skeleton={<div className="skeleton-block" style={{ height: 500 }} />}>
            {(c) => <HomeChart cash={c} />}
          </Loadable>
        </Card>

        <Card
          title="Accounts"
          flush
          className="home-accounts-card"
          actions={
            <Link to={path('accounts')} className="card-link">
              Manage
            </Link>
          }
        >
          <Loadable query={cash} rows={4}>
            {(c) => {
              const sorted = [...c.accounts].sort((x, y) => y.balance - x.balance);
              const holding = sorted.filter((a) => a.balance !== 0);
              const empty = sorted.filter((a) => a.balance === 0);
              // with nothing in any of them there is nothing to fold away
              const rows = holding.length === 0 || showEmpty ? sorted : holding;
              if (sorted.length === 0) {
                return (
                  <EmptyState icon="bank" title="No bank accounts yet" action={<LinkButton to={path('accounts')} size="sm">Add account</LinkButton>}>
                    Link a bank and its balance shows here.
                  </EmptyState>
                );
              }
              return (
                <>
                  <ul className="home-accounts">
                    {rows.map((a) => {
                      const { base, mask } = splitAccountName(a.name);
                      const share = c.totalCash > 0 ? Math.max(0, Math.min(1, a.balance / c.totalCash)) : 0;
                      return (
                        <li key={a.accountId}>
                          <Link to={path(`chart/${a.accountId}`)} className="home-account">
                            <span className="home-account-line">
                              <span className="home-account-name">
                                {base}
                                {mask && <span className="home-account-mask">{mask}</span>}
                              </span>
                              <Money value={a.balance} currency={currency} muted={a.balance === 0} />
                            </span>
                            {a.balance > 0 && (
                              <span className="home-account-bar" aria-hidden="true">
                                <span style={{ width: `${Math.max(2, share * 100)}%` }} />
                              </span>
                            )}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                  {holding.length > 0 && empty.length > 0 && (
                    <button type="button" className="home-accounts-more" aria-expanded={showEmpty} onClick={() => setShowEmpty((v) => !v)}>
                      {showEmpty ? 'Hide' : 'Show'} {plural(empty.length, 'empty account')}
                    </button>
                  )}
                </>
              );
            }}
          </Loadable>
        </Card>
      </div>

      <Loadable query={cash} skeleton={<div className="home-stats">{[0, 1, 2].map((i) => <div key={i} className="home-stat skeleton-block" style={{ height: 104 }} />)}</div>}>
        {(c) => {
          const month = monthLabel(isoToday().slice(0, 7)).split(' ')[0];
          const burn = c.averageMonthlyNet;
          const runway =
            c.runwayMonths != null ? (c.runwayMonths >= 36 ? '3+ years' : `${c.runwayMonths.toFixed(1)} months`) : burn < 0 ? 'Out of cash' : burn === 0 ? 'Too early to say' : 'Not burning';
          const runwayHow =
            'From the average of the last three full months, leaving out money raised or borrowed.' +
            (c.cashTransactionsInReview > 0 ? ' Provisional: a deposit still in review counts as income unless it is suggested as money raised or borrowed.' : '');
          return (
            <div className="home-stats">
              <div className="home-stat">
                <p className="stat-label">Money in</p>
                <p className="home-stat-value num">{money(Math.abs(c.thisMonth.moneyIn))}</p>
                <p className="home-stat-sub">{month} so far</p>
              </div>
              <div className="home-stat">
                <p className="stat-label">Money out</p>
                <p className="home-stat-value num">{money(Math.abs(c.thisMonth.moneyOut))}</p>
                <p className="home-stat-sub">
                  Net <Money value={c.thisMonth.net} currency={currency} colored sign className={c.thisMonth.net < 0 ? 'neg' : undefined} />
                </p>
              </div>
              <div className="home-stat" title={runwayHow}>
                <p className="stat-label">Runway</p>
                <p className="home-stat-value">{runway}</p>
                <p className="home-stat-sub">
                  {burn < 0 ? <>Burning <span className="num">{money(-burn)}</span> a month</> : burn > 0 ? <>Up <span className="num">{money(burn)}</span> a month</> : 'No full month to average yet'}
                </p>
              </div>
            </div>
          );
        }}
      </Loadable>
    </>
  );
}

/**
 * For a company moving from QuickBooks. A new company always sees it; once a bank is connected it stays only for
 * someone who took it up, until the import is done or they put it away.
 */
function FromQuickBooks({ fresh = false }: { fresh?: boolean }) {
  const { company, path } = useCompany();
  const allowed = useCanImportQuickBooks();
  const [started, setStarted] = useState(() => quickBooksStarted(company.id));
  if (!allowed || (!fresh && !started)) return null;
  return (
    <Card className="from-qb">
      <img src={quickBooksLogo} alt="" width={34} height={34} />
      <p className="from-qb-text">
        <strong>{fresh ? 'Coming from QuickBooks?' : 'Finish moving from QuickBooks.'}</strong>{' '}
        {fresh ? 'Connect your bank, then bring your categories and splits over.' : 'Bring your categories and splits over to your bank transactions.'}
      </p>
      <LinkButton to={path('transactions/quickbooks')} variant="primary" icon="arrowRight" onClick={() => setQuickBooksStarted(company.id, true)}>
        Import from QuickBooks
      </LinkButton>
      {!fresh && (
        <IconButton
          icon="x"
          label="Dismiss"
          onClick={() => {
            setQuickBooksStarted(company.id, false);
            setStarted(false);
          }}
        />
      )}
    </Card>
  );
}

/** A brand-new company with nothing in it: offer the ways to begin. */
function GetStarted() {
  const { company, path } = useCompany();
  const offersQuickBooks = useCanImportQuickBooks();

  return (
    <>
      <PageHeader title={`Welcome to ${company.name}`} />
      <FromQuickBooks fresh />
      <div className="grid grid-2 start-grid">
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="bank" size={20} />
          </span>
          <h2 className="start-title">Connect a bank</h2>
          <p className="muted">Link a bank, card or payment processor. Transactions arrive on their own and Ducat suggests a category for each.</p>
          {/* one filled button to a page: the QuickBooks offer's, where there is one */}
          <LinkButton to={path('accounts')} variant={offersQuickBooks ? 'secondary' : 'primary'} icon="plug">
            Connect a bank
          </LinkButton>
        </Card>
        <Card className="start-card">
          <span className="start-icon">
            <Icon name="download" size={20} />
          </span>
          <h2 className="start-title">Import a CSV</h2>
          <p className="muted">Have a statement export? Paste it or upload the file and Ducat reads the dates, descriptions and amounts.</p>
          <LinkButton to={path('accounts?import=1')} icon="arrowRight">
            Import a statement
          </LinkButton>
        </Card>
      </div>
      <Card className="start-more" title="Once transactions are in">
        <ul className="start-list">
          <li>
            <Icon name="sparkle" size={16} />
            <span>
              <strong>Let Claude do the first pass.</strong> Connect Claude to these books and it proposes a category for everything waiting; you
              approve the batch.{' '}
              <Link to={path('api-keys')} className="link">
                Set up Claude
              </Link>
            </span>
          </li>
          <li>
            <Icon name="phone" size={16} />
            <span>
              <strong>Do your books by text.</strong> Link iMessage or Telegram and ask Ducat about your books, or approve what is waiting, by text.{' '}
              <Link to={path('settings/channels')} className="link">
                Set up a channel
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
