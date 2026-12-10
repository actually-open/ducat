import { type CSSProperties, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import florence from '../assets/florence.jpg';
import awaken from '../assets/landing/awaken.png';
import claude from '../assets/landing/claude.svg';
import income from '../assets/landing/income.jpg';
import bridge from '../assets/landing/landscape-2.jpg';
import river from '../assets/landing/landscape-5.jpg';
import hills from '../assets/landing/landscape-6.jpg';
import payments from '../assets/landing/payments.jpg';
import summary from '../assets/landing/summary.jpg';
import { useDocumentTitle } from '../lib/hooks';
import { Icon, type IconName, Mark } from '../ui/Icon';
import '../styles/landing.css';

// The site's front page, for anyone who is not signed in. Someone who is goes straight to their books.
//
// Look: the brand guidelines' palette only (ink, off-white, beige, greige, gold), a serif for headlines,
// Italian landscapes used large, tight Old Master crops where the work happens. No small label sits above
// a headline anywhere on the page.
//
// Voice: plain and specific. A headline names what the product is or does, the sentence under it says
// how, and a limit is stated where it applies.

type Point = { icon: IconName; title: string; text: string };

/**
 * The places the books can be worked from, in the order the page cycles through them. `word` is what the
 * headline says; `mark` is the colour of the stroke under it; the third fact under the hero shows `logo`
 * or `icon` in step.
 */
const PLACES: { word: string; mark: string; logo?: string; icon?: IconName }[] = [
  { word: 'Claude', mark: 'rgba(217, 119, 87, 0.5)', logo: claude },
  { word: 'iMessage', mark: 'rgba(52, 199, 89, 0.38)', icon: 'message' },
  { word: 'your phone', mark: 'rgba(213, 191, 144, 0.6)', icon: 'phone' },
  { word: 'the web', mark: 'rgba(30, 30, 27, 0.2)', icon: 'globe' },
];

const FACTS: Point[] = [
  {
    icon: 'ledger',
    title: 'A real double-entry ledger',
    text: 'Every entry balances, and nothing posted can be edited. A correction is a reversal and a new entry.',
  },
  {
    icon: 'proposals',
    title: 'Agents propose, you approve',
    text: 'Your AI drafts the entry and says why. Nothing it proposes reaches the books until a person says yes.',
  },
  { icon: 'globe', title: 'Wherever you already are', text: 'On the web, on your phone, inside Claude, and over iMessage.' },
];

const STEPS: { art: string; title: string; text: string }[] = [
  {
    art: payments,
    title: 'Connect your accounts',
    text: 'Mercury, Brex, and Stripe connect with a key. Other banks come in through Plaid, and a CSV covers the rest.',
  },
  {
    art: income,
    title: 'Review instead of typing',
    text: 'Your rules, then your history, then Claude categorize each transaction. You look at the ones that need a person.',
  },
  {
    art: summary,
    title: 'Close the month',
    text: 'Lock the period when it is right. Your profit and loss, balance sheet, trial balance, and cash are already there.',
  },
];

/** The parts of a set of books, each with the detail that matters. `tone` picks the icon's colours from the palette. */
const PARTS: { icon: IconName; tone: 'gold' | 'ink' | 'sand'; title: string; text: string; note: string }[] = [
  { icon: 'bank', tone: 'gold', title: 'Bank and card feeds', text: 'Every account in one place, synced as money moves.', note: 'Mercury · Brex · Stripe · Plaid · CSV' },
  { icon: 'sparkle', tone: 'ink', title: 'Categorization', text: 'Sorted before you look, with the reason shown.', note: 'Rules · History · Claude' },
  { icon: 'ledger', tone: 'sand', title: 'Journal entries', text: 'Post, split, and reverse by hand when the feed is not enough.', note: 'Balanced, or refused' },
  { icon: 'reports', tone: 'sand', title: 'Reports', text: 'Current the moment a transaction posts.', note: 'P&L · Balance sheet · Trial balance · Cash' },
  { icon: 'close', tone: 'gold', title: 'Month-end close', text: 'Lock a period so nothing changes behind you.', note: 'Enforced in the database' },
  { icon: 'message', tone: 'ink', title: 'Alerts by text', text: 'A message when a large amount moves, a balance runs low, or a bank connection breaks.', note: 'iMessage' },
];

const CONTROLS: Point[] = [
  {
    icon: 'ledger',
    title: 'Every entry balances',
    text: 'Money is stored as whole cents. An entry that does not balance is refused by the database itself, not only by the app.',
  },
  {
    icon: 'close',
    title: 'Posted is permanent',
    text: 'Nothing posted can be edited or deleted, and a locked period takes no new entries. Corrections are reversals, so the history stays whole.',
  },
  {
    icon: 'history',
    title: 'Every change is signed',
    text: 'Each change records who made it and where they made it: the web, the phone, Claude, iMessage, or the API.',
  },
];

const SHARING: Point[] = [
  {
    icon: 'plug',
    title: 'Connect Claude',
    text: 'Add Ducat to Claude as a connector. On the consent screen you choose the company and what Claude may do there.',
  },
  {
    icon: 'proposals',
    title: 'Proposals, not postings',
    text: 'An agent can read the books and propose. Each proposal shows what it would post and why, then waits for you.',
  },
  {
    icon: 'message',
    title: 'Approve by text',
    text: 'Reply "approve" over iMessage, up to a limit you set. Revoke an agent and its access ends at once.',
  },
];

const SOURCES: { icon: IconName; name: string }[] = [
  { icon: 'bank', name: 'Mercury' },
  { icon: 'card', name: 'Brex' },
  { icon: 'swap', name: 'Stripe' },
  { icon: 'bank', name: 'Plaid' },
  { icon: 'download', name: 'CSV import' },
  { icon: 'sparkle', name: 'Claude' },
  { icon: 'message', name: 'iMessage' },
];

const SUPPORTED = [
  'A double-entry ledger with a chart of accounts, journal entries, and reversals.',
  'Bank and card feeds from Mercury, Brex, Stripe, and Plaid, and CSV import.',
  'Categorization by rules, history, and Claude, with a review inbox.',
  'Profit and loss, balance sheet, trial balance, and cash reports.',
  'Month-end close with locked periods.',
  'More than one company on one sign-in.',
];

const NOT_YET = [
  'Invoicing and bills. Ducat records what your bank and processor report.',
  'Payroll, inventory, and sales tax.',
  'Receipts and attachments on a transaction.',
  'Inviting teammates to a company.',
  'Tax filing. Your accountant files from the reports.',
];

/** A picture of a day in the books, not live data. `via` is where the category came from; `wait` rows need a person. */
const DAY: { date: string; who: string; account: string; category: string; via: 'Rule' | 'History' | 'Claude'; amount: string; wait?: boolean; inflow?: boolean }[] = [
  { date: 'Nov 12', who: 'Amazon Web Services', account: 'Mercury Checking', category: 'Hosting', via: 'Rule', amount: '−$2,418.20' },
  { date: 'Nov 12', who: 'Gusto', account: 'Mercury Checking', category: 'Payroll', via: 'History', amount: '−$18,240.00' },
  { date: 'Nov 11', who: 'Stripe payout', account: 'Mercury Checking', category: 'Sales', via: 'Rule', amount: '+$12,904.55', inflow: true },
  { date: 'Nov 11', who: 'Delta Air Lines', account: 'Brex Card', category: 'Travel', via: 'Claude', amount: '−$612.40', wait: true },
  { date: 'Nov 10', who: 'WeWork', account: 'Brex Card', category: 'Rent', via: 'Claude', amount: '−$4,300.00', wait: true },
  { date: 'Nov 10', who: 'Figma', account: 'Brex Card', category: 'Software', via: 'History', amount: '−$540.00' },
];

const SIDEBAR: { icon: IconName; label: string; count?: number; on?: boolean }[] = [
  { icon: 'home', label: 'Home' },
  { icon: 'inbox', label: 'Transactions', count: 2, on: true },
  { icon: 'ledger', label: 'Ledger' },
  { icon: 'accounts', label: 'Accounts' },
  { icon: 'reports', label: 'Reports' },
  { icon: 'proposals', label: 'Proposals', count: 1 },
  { icon: 'rules', label: 'Rules' },
  { icon: 'close', label: 'Close' },
];

/** Counts up every couple of seconds, so the headline and the icon change together. Still for people who ask for less motion. */
function useTurn(): number {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => setTurn((n) => n + 1), 2200);
    return () => clearInterval(timer);
  }, []);
  return turn;
}

/** The headline's last words: each place in turn, over a stroke of its own colour. */
function Rotating({ turn }: { turn: number }) {
  const words = PLACES.map((p) => p.word);
  const at = turn % PLACES.length;
  return (
    // Read out once as a plain list, not announced again at every change.
    <span className="lp-rotate" aria-label={`${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}`}>
      <span key={at} aria-hidden style={{ '--mark': PLACES[at]!.mark } as CSSProperties}>
        {words[at]}.
      </span>
    </span>
  );
}

function Points({ points }: { points: Point[] }) {
  return (
    <div className="lp-points">
      {points.map((p) => (
        <div key={p.title} className="lp-point">
          <span className="lp-ico">
            <Icon name={p.icon} size={18} />
          </span>
          <div>
            <h3>{p.title}</h3>
            <p>{p.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The small line beside the brand that says whose product this is. Opens Awaken's site in a new tab. */
function ByAwaken() {
  return (
    <a className="lp-by" href="https://awaken.tax" target="_blank" rel="noopener">
      by <img src={awaken} alt="" width={13} height={13} />
      <b>Awaken</b>
    </a>
  );
}

/** The product, drawn: the sidebar, a day's transactions with where each category came from, and what is waiting. */
function ProductPicture() {
  return (
    <figure className="lp-shot" aria-label="An example of a day in Ducat: transactions already categorized, two waiting for review, and one proposal from Claude">
      <div className="lp-app" aria-hidden>
        <div className="lp-app-side">
          <div className="lp-app-co">
            <Mark size={22} />
            Northwind Labs
          </div>
          {SIDEBAR.map((item) => (
            <div key={item.label} className={`lp-app-nav${item.on ? ' is-on' : ''}`}>
              <Icon name={item.icon} size={16} />
              {item.label}
              {item.count ? <i>{item.count}</i> : null}
            </div>
          ))}
        </div>
        <div className="lp-app-main">
          <div className="lp-app-head">
            <h3>Transactions</h3>
            <span>2 need review</span>
          </div>
          <div className="lp-app-table">
            {DAY.map((row) => (
              <div key={row.who} className={`lp-app-tr${row.wait ? ' is-wait' : ''}`}>
                <span className="lp-app-date">{row.date}</span>
                <span className="lp-app-what">
                  <b>{row.who}</b>
                  <small>{row.account}</small>
                </span>
                <span className="lp-app-cat">
                  {row.category}
                  <span className={`lp-tag${row.via === 'Claude' ? ' lp-tag-gold' : ''}`}>{row.via}</span>
                </span>
                <span className={`lp-app-amt${row.inflow ? ' is-in' : ''}`}>{row.amount}</span>
                <span className="lp-app-act">
                  {row.wait ? (
                    <span className="lp-app-pill">Approve</span>
                  ) : (
                    <>
                      <Icon name="check" size={14} /> Posted
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="lp-app-rail">
          <div className="lp-app-stat">
            <span>Cash across accounts</span>
            <b>$284,120</b>
          </div>
          <div className="lp-app-stat">
            <span>Net income, November</span>
            <b>$48,210</b>
          </div>
          <div className="lp-app-prop">
            <span>
              <Icon name="sparkle" size={14} /> Claude proposes
            </span>
            <p>Move $14,400 of the annual Figma plan from Software to Prepaid expenses.</p>
            <div>
              <span className="lp-app-pill">Approve</span>
              <span className="lp-app-pill lp-app-pill-quiet">Decline</span>
            </div>
          </div>
        </div>
      </div>
    </figure>
  );
}

export function LandingPage() {
  useDocumentTitle('Books you and your AI agent can both work');
  const turn = useTurn();
  const place = PLACES[turn % PLACES.length]!;

  return (
    <div className="lp">
      <header className="lp-nav">
        {/* The mark, the name, and under the name whose company it is. */}
        <div className="lp-lockup">
          <a className="lp-brand" href="/" onClick={(e) => (e.preventDefault(), window.scrollTo({ top: 0, behavior: 'smooth' }))}>
            <Mark size={36} />
            <span className="lp-lockup-name">Ducat</span>
          </a>
          <ByAwaken />
        </div>
        <nav aria-label="Sections">
          <a href="#how">How it works</a>
          <a href="#controls">Controls</a>
          <a href="#coverage">Coverage</a>
        </nav>
        <div className="lp-nav-actions">
          <Link className="lp-link" to="/login">
            Sign in
          </Link>
          <Link className="lp-btn lp-btn-primary" to="/signup">
            Start now
          </Link>
        </div>
      </header>

      <main>
        <section className="lp-hero">
          <div className="lp-hero-text">
            <h1>
              Do your books{' '}
              <span className="lp-keep">
                from <Rotating turn={turn} />
              </span>
            </h1>
            <p className="lp-lede">
              The first accounting software built for your AI agent. A real double-entry ledger, with your banks connected and Claude doing the
              first pass on every transaction.
            </p>
            <p className="lp-lede">Your agent proposes. You decide what goes in the books.</p>
            <div className="lp-cta">
              <Link className="lp-btn lp-btn-primary lp-big" to="/signup">
                Start now
              </Link>
              <Link className="lp-btn lp-big" to="/login">
                Sign in
              </Link>
            </div>
            <p className="lp-fine">No credit card. Open a sample company to look around first.</p>
          </div>

          <div className="lp-hero-art">
            <img src={florence} alt="A painted view over Florence" />
            {/* A picture of the product, not live data. */}
            <div className="lp-card" aria-label="An example of what Ducat shows after your bank feed comes in">
              <div className="lp-card-head">Here's what came in</div>
              <div className="lp-row">
                <span className="lp-mark">AW</span>
                <span className="lp-row-text">
                  <b>AWS</b> Hosting
                </span>
                <span className="lp-amount">$2,418.20</span>
                <span className="lp-tag">Rule</span>
              </div>
              <div className="lp-row">
                <span className="lp-mark">GU</span>
                <span className="lp-row-text">
                  <b>Gusto</b> Payroll
                </span>
                <span className="lp-amount">$18,240.00</span>
                <span className="lp-tag">History</span>
              </div>
              <div className="lp-row">
                <span className="lp-mark">DL</span>
                <span className="lp-row-text">
                  <b>Delta</b> Travel
                </span>
                <span className="lp-amount">$612.40</span>
                <span className="lp-tag lp-tag-gold">Claude</span>
              </div>
              <div className="lp-total">
                <span>Cash across accounts</span>
                <b>$284,120</b>
              </div>
            </div>
          </div>
        </section>

        <section className="lp-band" aria-label="In short">
          {FACTS.map((f, i) => (
            <div key={f.title} className="lp-point">
              <span className="lp-ico">
                {i === FACTS.length - 1 ? (
                  // Each place's own mark in turn, in step with the headline.
                  <span key={place.word} className="lp-ico-turn">
                    {place.logo ? <img src={place.logo} alt="" /> : <Icon name={place.icon ?? f.icon} size={18} />}
                  </span>
                ) : (
                  <Icon name={f.icon} size={18} />
                )}
              </span>
              <div>
                <h3>{f.title}</h3>
                <p>{f.text}</p>
              </div>
            </div>
          ))}
        </section>

        <section className="lp-section" id="how">
          <h2>From a bank feed to closed books.</h2>
          <p className="lp-sub">Connect what you have. Ducat does the sorting, the data entry, and the math.</p>
          <ProductPicture />
          <section className="lp-awaken" aria-label="Built by the Awaken team">
            <h2>
              <img src={awaken} alt="" width={26} height={26} />
              <span>
                Built by the{' '}
                <a href="https://awaken.tax" target="_blank" rel="noreferrer">
                  Awaken
                </a>{' '}
                team.
              </span>
            </h2>
            <div className="lp-awaken-stats">
              <div>
                <b>40,000</b>
                <span>crypto taxpayers served</span>
              </div>
              <div>
                <b>Billions of $</b>
                <span>in capital gains reconciled</span>
              </div>
            </div>
          </section>
          <h2 className="lp-steps-head">How it works.</h2>
          <div className="lp-steps">
            {STEPS.map((s) => (
              <article key={s.title}>
                <img src={s.art} alt="" loading="lazy" />
                <h3>{s.title}</h3>
                <p>{s.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="lp-section lp-follows" id="handles">
          <h2>Built for more than a bank feed.</h2>
          <p className="lp-sub">Ducat keeps the whole set of books, from the first transaction to the month you close.</p>
          <div className="lp-kinds">
            {PARTS.map((k) => (
              <article key={k.title}>
                <span className={`lp-ico lp-ico-${k.tone}`}>
                  <Icon name={k.icon} size={20} />
                </span>
                <h3>{k.title}</h3>
                <p>{k.text}</p>
                <small>{k.note}</small>
              </article>
            ))}
          </div>
          <p className="lp-fine lp-kinds-note">
            Ducat is bookkeeping today, not invoicing or payroll. <a href="#coverage">See what's supported</a>.
          </p>
        </section>

        <section className="lp-dark" id="controls">
          <div className="lp-dark-inner">
            <div className="lp-dark-text">
              <h2>Built so the books can't quietly change.</h2>
              <p className="lp-sub">The rules an auditor cares about are enforced where the data lives.</p>
              <Points points={CONTROLS} />
            </div>
            <img className="lp-dark-art" src={river} alt="A painted view of Florence across the river" loading="lazy" />
          </div>
        </section>

        <section className="lp-section lp-split">
          <img src={bridge} alt="A painted view of the Ponte Vecchio" loading="lazy" />
          <div>
            <h2>Give your agent the books. Keep the last word.</h2>
            <p className="lp-sub">Share only what's needed, and see everything that's done with it.</p>
            <Points points={SHARING} />
          </div>
        </section>

        <section className="lp-section" id="coverage">
          <h2>What Ducat supports today.</h2>
          <p className="lp-sub">The bookkeeping a small company needs every month first. Ducat says what it leaves out.</p>
          <ul className="lp-sources" aria-label="What Ducat connects to">
            {SOURCES.map((s) => (
              <li key={s.name}>
                <Icon name={s.icon} size={16} />
                {s.name}
              </li>
            ))}
          </ul>
          <div className="lp-today">
            <div>
              <h3>
                <span className="lp-ico">
                  <Icon name="check" size={18} />
                </span>
                Supported
              </h3>
              <ul className="lp-list">
                {SUPPORTED.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>
                <span className="lp-ico">
                  <Icon name="info" size={18} />
                </span>
                Not yet supported
              </h3>
              <ul className="lp-list">
                {NOT_YET.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section className="lp-close">
          <img src={hills} alt="" loading="lazy" />
          <div>
            <h2>Ready to get started?</h2>
            <p>Create an account and connect a bank, or open a sample company with three months of activity already in it.</p>
            <Link className="lp-btn lp-big lp-on-art" to="/signup">
              Start now
            </Link>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <span className="lp-brand">
          <Mark size={24} /> Ducat
        </span>
        <ByAwaken />
        <span className="lp-foot-links">
          <Link className="lp-link" to="/login">
            Sign in
          </Link>
          <Link className="lp-link" to="/signup">
            Create an account
          </Link>
          <Link className="lp-link" to="/privacy">
            Privacy
          </Link>
          <Link className="lp-link" to="/terms">
            Terms
          </Link>
        </span>
        <span className="lp-fine">© {new Date().getFullYear()} Ducat. Ducat keeps your books. It isn't tax or accounting advice.</span>
      </footer>
    </div>
  );
}
