import type { Faq, Item, LandingPage } from '../types';

interface Spec {
  slug: string;
  name: string;
  title: string;
  description: string;
  h1: string;
  lede: string;
  /** What comes into the books. */
  brings: Item[];
  /** How to connect, in order. */
  steps: string[];
  faq: Faq[];
  related: string[];
}

const SPECS: Spec[] = [
  {
    slug: 'quickbooks',
    name: 'QuickBooks',
    title: 'Import QuickBooks Categories Into Ducat',
    description: 'Moving from QuickBooks? Bring its categories, payees and classes to the bank transactions already in Ducat. Preview every change, and undo if needed.',
    h1: 'Bring your QuickBooks work with you',
    lede: 'Ducat matches QuickBooks records to the bank transactions you have connected and carries the categories over.',
    brings: [
      { title: 'Categories', text: 'QuickBooks accounts are mapped to yours, with suggestions for you to check.' },
      { title: 'Payees, classes and locations', text: 'Carry them across too, if you want them.' },
      { title: 'A preview', text: 'See the effect on categories, banks and net income before anything posts.' },
    ],
    steps: ['Connect your banks and cards to Ducat.', 'Choose Import from QuickBooks and connect QuickBooks Online, or upload a CSV or XLSX export.', 'Check the account mapping and the matches.', 'Approve what looks right. You can undo an import later.'],
    faq: [
      { question: 'Does anything change in QuickBooks?', answer: 'No. Ducat only reads from it.' },
      { question: 'Does it import journal entries?', answer: 'Not today. Payments that relied on a journal entry in QuickBooks are set aside for you, so costs are not dropped.' },
      { question: 'Can I use both for a while?', answer: 'Yes. Many people run a month or two in both and compare the reports before they switch.' },
    ],
    related: ['/guides/how-to-switch-from-quickbooks', '/product/catch-up-bookkeeping', '/pricing'],
  },
  {
    slug: 'stripe',
    name: 'Stripe',
    title: 'Stripe Bookkeeping Integration: Fees and Payouts',
    description: 'Connect Stripe to Ducat and book charges, fees, refunds, disputes and payouts as separate lines that tie to your bank deposits.',
    h1: 'Stripe, booked line by line',
    lede: 'Ducat treats your Stripe balance as an account, so revenue is gross, fees are visible and payouts match your bank.',
    brings: [
      { title: 'Charges and fees', text: 'Each charge at its full amount, with the fee on a line of its own.' },
      { title: 'Refunds and disputes', text: 'Recorded on the day they happen, so they do not disappear into a payout.' },
      { title: 'Stripe Treasury', text: 'Financial accounts held at Stripe connect as bank accounts.' },
    ],
    steps: ['In Stripe, create a restricted key with read access.', 'In Ducat, open Accounts, choose Stripe and paste the key.', 'Review the first transactions. Rules take care of the repeats.'],
    faq: [
      { question: 'Does a Stripe payout count as revenue?', answer: 'No. It moves money you already earned from Stripe to your bank. Revenue is the charge.' },
      { question: 'Does Ducat calculate MRR?', answer: 'Not as a built-in report. You can ask Ducat or your agent for Stripe income by month from the ledger.' },
    ],
    related: ['/guides/how-to-record-stripe-payouts', '/industries/ecommerce', '/industries/startups'],
  },
  {
    slug: 'shopify',
    name: 'Shopify',
    title: 'Shopify Bookkeeping Integration',
    description: 'Connect Shopify Payments to Ducat. Orders, processing fees, refunds and chargebacks are booked separately and payouts match your bank.',
    h1: 'Shopify payouts that add up',
    lede: 'Ducat reads your Shopify Payments balance and books what each payout is made of.',
    brings: [
      { title: 'Order charges', text: 'Gross amounts, before Shopify takes its fee.' },
      { title: 'Fees, refunds and chargebacks', text: 'Each on its own line, in the right month.' },
      { title: 'Payouts', text: 'Matched to the deposit in your bank as a transfer.' },
    ],
    steps: ['Create an app for your store in Shopify, with read access to Shopify Payments.', 'In Ducat, open Accounts, choose Shopify and enter the store and the app’s details.', 'Check the first payout against your bank.'],
    faq: [
      { question: 'What if I do not use Shopify Payments?', answer: 'Connect the processor you use, such as Stripe, or import a CSV. The Shopify connection reads Shopify Payments only.' },
      { question: 'Does it bring in inventory?', answer: 'No. Keep quantities in Shopify and book the monthly cost of goods sold with a journal entry.' },
    ],
    related: ['/industries/ecommerce', '/integrations/stripe', '/glossary/cost-of-goods-sold'],
  },
  {
    slug: 'mercury',
    name: 'Mercury',
    title: 'Mercury Bookkeeping Integration',
    description: 'Connect Mercury checking, savings and treasury accounts to Ducat with a read-only token and keep your books current for free.',
    h1: 'Books for your Mercury accounts',
    lede: 'Connect Mercury with a read-only token. Transactions flow in and Ducat suggests where each belongs.',
    brings: [
      { title: 'Checking and savings', text: 'Balances and transactions for every account.' },
      { title: 'Treasury', text: 'Your treasury account beside your cash.' },
      { title: 'Transfers, matched', text: 'Moves between your own accounts stay out of income and expenses.' },
    ],
    steps: ['In Mercury, open Settings, then API Tokens, and create a read-only token.', 'In Ducat, open Accounts, choose Mercury and paste it.', 'Approve the suggested categories.'],
    faq: [
      { question: 'Can Ducat send money from Mercury?', answer: 'No. A read-only token cannot move money, and Ducat has no feature that does.' },
      { question: 'How often does it update?', answer: 'Every six hours, when Mercury sends an update, or when you press Sync.' },
    ],
    related: ['/industries/startups', '/integrations/brex', '/integrations/ramp'],
  },
  {
    slug: 'brex',
    name: 'Brex',
    title: 'Brex Bookkeeping Integration',
    description: 'Bring Brex card and cash account activity into a double-entry ledger. Ducat categorizes Brex spending and you approve it.',
    h1: 'Brex spending, already sorted',
    lede: 'Connect the Brex card and cash accounts with a read-only token and stop re-entering card statements.',
    brings: [
      { title: 'Card activity', text: 'Purchases, refunds, chargebacks and rewards credits.' },
      { title: 'Cash accounts', text: 'Balances and transactions for each Brex cash account.' },
      { title: 'Card payments', text: 'Booked against what you owe, so they are not counted as spending twice.' },
    ],
    steps: ['In Brex, create a user token with read-only access to accounts and transactions.', 'In Ducat, open Accounts, choose Brex and paste the token.', 'Review the first transactions and make rules for regular vendors.'],
    faq: [
      { question: 'Does it import receipts from Brex?', answer: 'No. You can attach receipts in Ducat or text a photo of them.' },
      { question: 'Does it replace Brex’s expense tools?', answer: 'No. Keep limits and approvals in Brex. Ducat keeps the ledger.' },
    ],
    related: ['/integrations/ramp', '/integrations/mercury', '/industries/startups'],
  },
  {
    slug: 'ramp',
    name: 'Ramp',
    title: 'Ramp Bookkeeping Integration',
    description: 'Connect Ramp to Ducat to book corporate card spending, payments and cash back in a double-entry ledger with AI-suggested categories.',
    h1: 'Ramp card spending in your ledger',
    lede: 'Ducat reads your Ramp card as one account: what was spent, what was paid and the cash back you earned.',
    brings: [
      { title: 'Card transactions', text: 'Purchases and refunds, with the merchant and memo.' },
      { title: 'Payments to Ramp', text: 'Matched to the withdrawal from your bank.' },
      { title: 'Cash back', text: 'Recorded separately, so it does not hide in a lower bill.' },
    ],
    steps: ['In Ramp, create a developer app with read access to transactions, business, transfers and cash back.', 'In Ducat, open Accounts, choose Ramp and enter the app’s ID and secret.', 'Approve the suggested categories.'],
    faq: [
      { question: 'Does it bring in Ramp bill payments?', answer: 'The connection covers the corporate card. Bills paid from your bank account come in with that bank’s feed.' },
      { question: 'Can Ducat change anything in Ramp?', answer: 'No. It reads only.' },
    ],
    related: ['/integrations/brex', '/integrations/mercury', '/product/month-end-close'],
  },
  {
    slug: 'coinbase',
    name: 'Coinbase Business',
    title: 'Coinbase Business Accounting Integration',
    description: 'Connect Coinbase Business with a view-only key. Ducat books cash and crypto in dollars, and refuses a key that can trade or transfer.',
    h1: 'Coinbase Business, on the books',
    lede: 'The cash and crypto your company holds at Coinbase become accounts in your ledger, kept in dollars.',
    brings: [
      { title: 'Each balance', text: 'Dollars sit under cash and each coin has an account of its own.' },
      { title: 'Every transaction', text: 'Listed under Coinbase’s own ID, so you can look it up there.' },
      { title: 'Buys, sells and conversions', text: 'Booked as moves between your accounts.' },
    ],
    steps: ['In Coinbase, create an API key that can only view.', 'In Ducat, open Accounts, choose Coinbase Business and paste the key.', 'Review the imported activity.'],
    faq: [
      { question: 'Is it safe to share the key?', answer: 'Use a view-only key. Ducat refuses one that can trade or move money, and encrypts the key it stores.' },
      { question: 'Does it calculate capital gains?', answer: 'No. Ducat keeps the books. Awaken Tax, from the same company, calculates crypto gains and losses.' },
    ],
    related: ['/industries/crypto', '/integrations/crypto-wallets', '/services/business-taxes'],
  },
  {
    slug: 'crypto-wallets',
    name: 'Crypto wallets',
    title: 'Crypto Wallet Bookkeeping: Ethereum, Solana, Base',
    description: 'Add company wallets on Ethereum, Base, Solana and Hyperliquid to your books by public address. Transactions are priced in dollars on the day.',
    h1: 'Add a wallet with its public address',
    lede: 'Paste an address and the wallet becomes an account in your books, with each transaction valued in dollars on the day.',
    brings: [
      { title: 'Payments and swaps', text: 'One line for each transaction, at its net dollar effect.' },
      { title: 'Network fees', text: 'Gas on Ethereum, Base and Hyperliquid is kept separate.' },
      { title: 'Token holdings', text: 'See what the wallet holds and what it is worth today.' },
    ],
    steps: ['In Ducat, open Accounts and choose the network.', 'Paste the wallet’s public address.', 'Categorize the first payments and let rules handle the rest.'],
    faq: [
      { question: 'Do I need to connect or sign with my wallet?', answer: 'No. A public address is enough, and Ducat never asks for a private key or seed phrase.' },
      { question: 'How often are wallets updated?', answer: 'Once a day, or when you press Sync.' },
    ],
    related: ['/industries/crypto', '/integrations/coinbase', '/product/ai-bookkeeping'],
  },
  {
    slug: 'claude',
    name: 'Claude',
    title: 'Connect Claude to Your Accounting (MCP)',
    description: 'Use Claude as your bookkeeper. Connect it to Ducat over MCP to categorize, reconcile and report on a real ledger, with your approval on changes.',
    h1: 'Let Claude work in your books',
    lede: 'Connect Claude to Ducat and it can read the ledger, sort transactions and draft entries for you to approve.',
    brings: [
      { title: 'Answers', text: 'Ask about spending, margin or cash, and Claude reads the ledger for it.' },
      { title: 'Proposals', text: 'Claude drafts categories, transfers and journal entries, with a reason for each.' },
      { title: 'Dashboards', text: 'Have Claude build a page from your live numbers.' },
    ],
    steps: ['In Claude, add a custom connector with Ducat’s MCP address, shown in Settings.', 'Sign in to Ducat, choose a company and choose what Claude may do.', 'Ask Claude to look at your review queue.'],
    faq: [
      { question: 'Does it work with Claude Code?', answer: 'Yes. Create an API token in Ducat’s settings and add Ducat as an MCP server.' },
      { question: 'Will Claude post entries without asking?', answer: 'Only if you give it permission to post. Otherwise its changes wait as proposals.' },
    ],
    related: ['/guides/how-to-use-claude-for-bookkeeping', '/product/ai-agents', '/pricing'],
  },
  {
    slug: 'banks',
    name: 'Banks and cards',
    title: 'Bank Feeds for Bookkeeping',
    description: 'Connect thousands of banks and credit cards to Ducat through Plaid, link Mercury, Rho, Slash or Meow directly, or import a CSV from any bank.',
    h1: 'Your bank, whichever one it is',
    lede: 'Connect business banks directly, reach thousands more through Plaid, and import a CSV from anything else.',
    brings: [
      { title: 'Direct connections', text: 'Mercury, Brex, Ramp, Rho, Slash, Meow and Stripe Treasury, with a key you create.' },
      { title: 'Through Plaid', text: 'Checking, savings and credit cards at thousands of banks, by signing in to your bank.' },
      { title: 'CSV', text: 'Upload a file from the bank when there is no feed, or for older history.' },
    ],
    steps: ['In Ducat, open Accounts and choose Add account.', 'Pick your bank, or search for it.', 'Choose which accounts belong in the books.'],
    faq: [
      { question: 'How many accounts can I connect?', answer: 'Up to 3 connections on Free, and as many as you like on Pro and Verified. CSV imports are available on every plan.' },
      { question: 'Can Ducat move money?', answer: 'No. Ducat reads balances and transactions. It cannot make payments.' },
    ],
    related: ['/integrations/mercury', '/integrations/ramp', '/glossary/bank-reconciliation'],
  },
];

export const INTEGRATIONS: LandingPage[] = SPECS.map((spec) => ({
  kind: 'landing',
  path: `/integrations/${spec.slug}`,
  name: spec.name,
  title: spec.title,
  description: spec.description,
  h1: spec.h1,
  lede: spec.lede,
  points: spec.brings,
  sections: [{ title: 'How to connect', items: spec.steps.map((text, i) => ({ title: `Step ${i + 1}`, text })) }],
  faq: spec.faq,
  related: spec.related,
}));
