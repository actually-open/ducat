import { useDocumentTitle } from '../lib/hooks';
import { PageHeader } from '../ui/primitives';

interface Release {
  /** ISO date, shown as "December 10, 2026" */
  date: string;
  title: string;
  summary?: string;
  items: { title: string; detail: string }[];
}

/** Newest first. One entry per release people would notice; fixes nobody saw are left out. */
const RELEASES: Release[] = [
  {
    date: '2026-12-16',
    title: 'Coinbase Business, Slash and Rho',
    summary: 'Three more places your money lives, read with a key that can only look.',
    items: [
      { title: 'Coinbase Business', detail: 'Cash and crypto held at Coinbase, each coin as an account of its own in dollars. Ducat refuses a key that can trade or move money.' },
      { title: 'Slash', detail: 'Checking and Global USD, and the balance owed on a Slash charge card, with a read-only API key.' },
      { title: 'Rho', detail: 'Checking, savings, treasury and corporate cards, with an access token from Rho.' },
      { title: 'See what a rule matches', detail: 'Open a rule and press View transactions to see everything it matches on the Transactions page.' },
    ],
  },
  {
    date: '2026-12-15',
    title: 'History and restore',
    summary: 'Put the whole books back to an earlier moment, and see what a large change adds up to before you approve it.',
    items: [
      { title: 'History', detail: 'Every change to the books, with who made it. Undo any one of them, or one thing in it, and everything since stays. Or put the whole books back to a time you pick. You see the effect first, nothing is deleted, and an undo can be undone.' },
      { title: 'Save points', detail: 'Name a moment before a large change, so it is easy to go back to.' },
      { title: 'Change sets', detail: 'Ask Claude to move a vendor, or many posted transactions at once, and it proposes one change set. See its effect on net income and every account, then approve or reject all of it.' },
      { title: 'Accounts, side by side', detail: 'Your connections are listed on the left. Click one to see what is in it on the right. A crypto wallet shows each token it holds and what it is worth.' },
      { title: 'Rules open', detail: 'Click a rule to see everything it checks and sets, and change it.' },
    ],
  },
  {
    date: '2026-12-10',
    title: 'Meow, Stripe Treasury and Ramp',
    summary: 'Three more places your money lives, read with an API key, and charts you can get by text.',
    items: [
      { title: 'Meow', detail: 'Business checking and treasury accounts, with an API key from Meow.' },
      { title: 'Stripe Treasury', detail: 'Financial accounts held at Stripe, including those of a connected account.' },
      { title: 'Ramp', detail: 'Corporate card spending, payments to Ramp and cash back, from a Ramp developer app.' },
      { title: 'Charts by iMessage', detail: 'Ask Ducat for a chart of spending, cash or anything in your books, and it texts back a picture.' },
      { title: 'A daily sync', detail: 'Every morning Ducat reads the last 30 days of each bank connection again, to pick up anything a bank sent late or changed. Syncs also carry on through updates, and a bank reconnected is never stored twice.' },
      { title: 'Fix the books', detail: 'Ducat checks the books for what is wrong (a bank that disagrees, a card showing you are owed money, money left in Uncategorized, transfers never matched) and the assistant fixes what it can in one go. Press Fix it on Home, or text Ducat "fix my books". Anything only you can do, such as connecting a card, it tells you.' },
      { title: 'Closing the books', detail: 'Close a month on the Close page and it is final: nothing dated in it changes, and the assistant, Fix and rules stop working on it. Anything that arrives late, or needs correcting, is posted in the first open month. Reopening a month takes a reason and reopens the months after it.' },
      { title: 'Rename accounts', detail: 'Rename a connection or any account under it on the Accounts page. The ledger account it posts to takes the same name.' },
      { title: 'Payroll logos', detail: 'Gusto, ADP, Workday, Paylocity, Paychex, Rippling and other payroll and benefits providers show their logos.' },
      { title: 'Allowed IPs', detail: 'For a bank connected with an API key, the connect form lists the addresses Ducat calls from, for a key you want to limit to them.' },
      { title: 'A steadier transactions list', detail: 'While a sync or fix run is working, lists update in place instead of flashing.' },
      { title: 'Views', detail: 'Ask for more than one thing at once and the assistant makes a page for the answer: figures, interactive charts and live lists of transactions, opened from its link. Every view is kept under Views, where it can be deleted, which also stops its link.' },
      { title: 'Answers with links', detail: 'Ask Ducat something by text and the answer comes with a link to the page behind it, filtered to match. Its preview is the chart, so "show me Stripe over time" arrives as a chart you can tap.' },
      { title: 'Business logos', detail: 'Transactions show the logo of the business they were with, when the bank sends one or Ducat knows the business.' },
      { title: 'Your whole history', detail: 'A new bank or card shows its last year straight away, then fetches everything before that on its next sync, without a text for each old payment.' },
      { title: 'Quieter sync failures', detail: 'A bank that is briefly slow or down is tried again on its own; you only hear about it when it needs you to reconnect.' },
      { title: 'Darker dark mode', detail: 'A deeper background, with cards and lines to match.' },
      { title: 'A new sidebar foot', detail: 'Text Ducat sits above Changelog and Collapse at the bottom of the sidebar.' },
    ],
  },
  {
    date: '2026-12-10',
    title: 'Connect your banks',
    items: [
      { title: 'Add account in sections', detail: 'Banks, credit cards, payment processors, and wallets and blockchains, with search across them all.' },
      { title: 'Other banks', detail: 'Opens Plaid straight away, for thousands of banks and cards.' },
      { title: 'Accounts open their transactions', detail: 'Click a bank account to see what moved through it.' },
    ],
  },
  {
    date: '2026-12-10',
    title: 'Taxes, crypto wallets and people',
    items: [
      { title: 'Taxes', detail: 'Ducat prepares your return from the books, and an enrolled professional files it. The page shows what still needs review.' },
      { title: 'Crypto wallets', detail: 'Ethereum, Base, Hyperliquid and Solana, priced on the day of each transaction, with network fees kept separate.' },
      { title: 'On-chain details', detail: 'Record a transaction’s network and hash, with a link to the block explorer.' },
      { title: 'People', detail: 'Invite your team by link, as an owner, accountant or viewer.' },
      { title: 'Passkeys and security keys', detail: 'Sign in with a passkey, or require a hardware key as a second step.' },
      { title: 'Build your own', detail: 'Have Claude build the dashboard you want from your live books.' },
      { title: 'Light, dark or system', detail: 'Choose a theme from the account menu.' },
    ],
  },
  {
    date: '2026-12-10',
    title: 'A new look',
    items: [
      { title: 'Sign in and sign up', detail: 'New pages, with Google, Apple, or an email and password.' },
      { title: 'A front page', detail: 'Visitors see what Ducat does; people who are signed in go straight to their books.' },
    ],
  },
  {
    date: '2026-12-08',
    title: 'Ducat',
    summary: 'Double-entry accounting that people and AI agents can both work.',
    items: [
      { title: 'A real ledger', detail: 'Every number comes from balanced journal entries, with reports for profit and loss, balance sheet and cash.' },
      { title: 'Review queue', detail: 'New transactions arrive with suggested categories. Post one, or every transaction from the same merchant, in a click.' },
      { title: 'Ducat in Claude', detail: 'Connect Claude to read your books, propose changes for your approval, or post them when you allow it.' },
      { title: 'Text Ducat', detail: 'An iMessage agent that tells you when money moves and answers questions about your books.' },
      { title: 'The iPhone app', detail: 'Review and categorize transactions, and see your cash, from your phone.' },
      { title: 'Month-end close', detail: 'A checklist that walks each month to closed.' },
    ],
  },
];

const formatDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

/** What changed in Ducat lately, newest first. */
export function Changelog() {
  useDocumentTitle('Changelog');
  return (
    <>
      <PageHeader title="Changelog" />
      <div className="changelog">
        {RELEASES.map((r) => (
          <article key={`${r.date}-${r.title}`} className="changelog-release">
            <time className="changelog-date" dateTime={r.date}>
              {formatDate(r.date)}
            </time>
            <div className="changelog-body">
              <h2>{r.title}</h2>
              {r.summary && <p className="changelog-summary">{r.summary}</p>}
              <ul>
                {r.items.map((item) => (
                  <li key={item.title}>
                    <strong>{item.title}.</strong> {item.detail}
                  </li>
                ))}
              </ul>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}
