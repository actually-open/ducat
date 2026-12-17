import type { Screen } from '../productScreens';
import type { Faq, Item, LandingPage } from '../types';

interface Spec {
  slug: Screen | 'crypto-wallets';
  name: string;
  title: string;
  description: string;
  h1: string;
  lede: string;
  /** What comes into the books. */
  brings?: Item[];
  /** How to connect, in order. */
  steps: [Item, Item, Item];
  faq: Faq[];
}

const SPECS: Spec[] = [
  {
    slug: 'quickbooks',
    name: 'QuickBooks',
    title: 'Import QuickBooks Categories Into Ducat',
    description: 'Moving from QuickBooks? Bring its categories, payees and classes to the bank transactions already in Ducat. Preview every change, and undo if needed.',
    h1: 'Switch from QuickBooks.',
    lede: 'Match your records to the bank and keep the categories, payees and classes you’ve already assigned.',
    brings: [
      { title: 'Categories', text: 'QuickBooks accounts are mapped to yours, with suggestions for you to check.' },
      { title: 'Transaction details', text: 'Choose whether to bring over payees, classes and locations.' },
      { title: 'Import preview', text: 'See the effect on categories, banks and net income before anything posts.' },
    ],
    steps: [
      { title: 'Prepare accounts', text: 'Connect your banks and cards to Ducat.' },
      { title: 'Import your data', text: 'Choose Import from QuickBooks and connect QuickBooks Online, or upload a CSV or XLSX export.' },
      { title: 'Review matches', text: 'Check the account mapping and approve the matches. You can undo the import later.' },
    ],
    faq: [
      { question: 'Does anything change in QuickBooks?', answer: 'No. Ducat only reads from it.' },
      { question: 'Does it import journal entries?', answer: 'Not today. Payments that relied on a journal entry in QuickBooks are set aside for you, so costs are not dropped.' },
      { question: 'Can I use both for a while?', answer: 'Yes. Many people run a month or two in both and compare the reports before they switch.' },
    ],
  },
  {
    slug: 'stripe',
    name: 'Stripe',
    title: 'Stripe Bookkeeping Integration: Fees and Payouts',
    description: 'Connect Stripe to Ducat and book charges, fees, refunds, disputes and payouts as separate lines that tie to your bank deposits.',
    h1: 'Reconcile Stripe payouts.',
    lede: 'Match each bank deposit to the charges, refunds and fees that make up the payout.',
    steps: [
      { title: 'Create a key', text: 'In Stripe, create a restricted key with read access.' },
      { title: 'Link Stripe', text: 'In Ducat, open Accounts, choose Stripe and paste the key.' },
      { title: 'Review charges', text: 'Review the first transactions. Rules take care of the repeats.' },
    ],
    faq: [
      { question: 'What about refunds and disputes?', answer: 'Ducat records each refund and dispute on the day it happens.' },
      { question: 'Can I connect Stripe Treasury?', answer: 'Yes. Financial accounts held at Stripe connect as bank accounts.' },
      { question: 'Does a Stripe payout count as revenue?', answer: 'No. It moves money you already earned from Stripe to your bank. Revenue is the charge.' },
      { question: 'Does Ducat calculate MRR?', answer: 'Not as a built-in report. You can ask Ducat or your agent for Stripe income by month from the ledger.' },
    ],
  },
  {
    slug: 'shopify',
    name: 'Shopify',
    title: 'Shopify Bookkeeping Integration',
    description: 'Connect Shopify Payments to Ducat. Orders, processing fees, refunds and chargebacks are booked separately and payouts match your bank.',
    h1: 'From Shopify to your bank.',
    lede: 'See how an order becomes a deposit, including the fee Shopify kept and any refunds you issued.',
    steps: [
      { title: 'Create an app', text: 'Create an app for your store in Shopify, with read access to Shopify Payments.' },
      { title: 'Link your store', text: 'In Ducat, open Accounts, choose Shopify and enter the store and the app’s details.' },
      { title: 'Check a payout', text: 'Check the first payout against your bank.' },
    ],
    faq: [
      { question: 'Where do refunds and chargebacks go?', answer: 'Ducat records each one separately in the month it occurs, even if the original order was in an earlier month.' },
      { question: 'What if I do not use Shopify Payments?', answer: 'Connect the processor you use, such as Stripe, or import a CSV. The Shopify connection reads Shopify Payments only.' },
      { question: 'Does it bring in inventory?', answer: 'No. Keep quantities in Shopify and book the monthly cost of goods sold with a journal entry.' },
    ],
  },
  {
    slug: 'mercury',
    name: 'Mercury',
    title: 'Mercury Bookkeeping Integration',
    description: 'Connect Mercury checking, savings and treasury accounts to Ducat with a read-only token and keep your books current for free.',
    h1: 'Your Mercury accounts in one place.',
    lede: 'Use a read-only token to bring checking, savings and treasury activity into your books.',
    brings: [
      { title: 'Bank activity', text: 'Balances and transactions for every checking and savings account.' },
      { title: 'Treasury', text: 'Your treasury account beside your cash.' },
      { title: 'Transfers, matched', text: 'Moves between your own accounts stay out of income and expenses.' },
    ],
    steps: [
      { title: 'Create a token', text: 'In Mercury, open Settings, then API Tokens, and create a read-only token.' },
      { title: 'Link Mercury', text: 'In Ducat, open Accounts, choose Mercury and paste it.' },
      { title: 'Review activity', text: 'Approve the suggested categories.' },
    ],
    faq: [
      { question: 'Can Ducat send money from Mercury?', answer: 'No. A read-only token cannot move money, and Ducat has no feature that does.' },
      { question: 'How often does it update?', answer: 'Every six hours, when Mercury sends an update, or when you press Sync.' },
    ],
  },
  {
    slug: 'brex',
    name: 'Brex',
    title: 'Brex Bookkeeping Integration',
    description: 'Bring Brex card and cash account activity into a double-entry ledger. Ducat categorizes Brex spending and you approve it.',
    h1: 'Record Brex card activity.',
    lede: 'Track purchases, refunds and rewards. Match card payments to the balance so you count each expense once.',
    brings: [
      { title: 'Purchases', amount: '$4,820.00', text: 'Ducat imports your Brex card purchases alongside transactions from your Brex cash accounts.' },
      { title: 'Credits', amount: '−$355.00', text: 'A $320 refund and a $35 reward reduce your balance. Refunds, rewards and chargebacks stay separate.' },
      { title: 'Card payment', amount: '$4,465.00', text: 'The payment clears what you owe. Your expenses still add up to the original purchases less the credits.' },
    ],
    steps: [
      { title: 'Create a token', text: 'In Brex, create a user token with read-only access to accounts and transactions.' },
      { title: 'Connect Brex', text: 'In Ducat, open Accounts, choose Brex and paste the token.' },
      { title: 'Review charges', text: 'Review the first transactions and make rules for regular vendors.' },
    ],
    faq: [
      { question: 'Does it import receipts from Brex?', answer: 'No. You can attach receipts in Ducat or text a photo of them.' },
      { question: 'Does it replace Brex’s expense tools?', answer: 'No. Keep limits and approvals in Brex. Ducat keeps the ledger.' },
    ],
  },
  {
    slug: 'ramp',
    name: 'Ramp',
    title: 'Ramp Bookkeeping Integration',
    description: 'Connect Ramp to Ducat to book corporate card spending, payments and cash back in a double-entry ledger with AI-suggested categories.',
    h1: 'Track your Ramp spending.',
    lede: 'Check card purchases, repayments and cash back against the matching transactions at your bank.',
    brings: [
      { title: 'Purchases', amount: '$800.00', text: 'Ducat records your $180 Figma subscription as software and your $620 Delta flight as travel. The merchant and memo stay with each charge.' },
      { title: 'Cash back', amount: '−$12.00', text: 'The $12 credit gets its own line. You can still see the full price of each purchase.' },
      { title: 'Bank payment', amount: '$788.00', text: 'Ducat matches the $788 withdrawal to your Ramp payment. Each purchase counts once.' },
    ],
    steps: [
      { title: 'Create an app', text: 'In Ramp, create a developer app with read access to transactions, business, transfers and cash back.' },
      { title: 'Link your card', text: 'In Ducat, open Accounts, choose Ramp and enter the app’s ID and secret.' },
      { title: 'Review charges', text: 'Check how Ducat categorized your purchases. Make any changes and approve the entries.' },
    ],
    faq: [
      { question: 'Does it bring in Ramp bill payments?', answer: 'The connection covers the corporate card. Bills paid from your bank account come in with that bank’s feed.' },
      { question: 'Can Ducat change anything in Ramp?', answer: 'No. It reads only.' },
    ],
  },
  {
    slug: 'coinbase',
    name: 'Coinbase Business',
    title: 'Coinbase Business Accounting Integration',
    description: 'Connect Coinbase Business with a view-only key. Ducat books cash and crypto in dollars, and refuses a key that can trade or transfer.',
    h1: 'Connect Coinbase Business.',
    lede: 'See cash and crypto in one report. Ducat tracks each currency separately and records trades in dollars.',
    brings: [
      { title: 'Balances', text: 'Dollars sit under cash and each coin has an account of its own.' },
      { title: 'Every transaction', text: 'Listed under Coinbase’s own ID, so you can look it up there.' },
      { title: 'Trades', text: 'Ducat records purchases, sales and conversions as transfers between accounts.' },
    ],
    steps: [
      { title: 'Create a key', text: 'In Coinbase, create an API key that can only view.' },
      { title: 'Link Coinbase', text: 'In Ducat, open Accounts, choose Coinbase Business and paste the key.' },
      { title: 'Review activity', text: 'Review the imported activity.' },
    ],
    faq: [
      { question: 'Is it safe to share the key?', answer: 'Use a view-only key. Ducat refuses one that can trade or move money, and encrypts the key it stores.' },
      { question: 'Does it calculate capital gains?', answer: 'No. Ducat keeps the books. Awaken Tax, from the same company, calculates crypto gains and losses.' },
    ],
  },
  {
    slug: 'crypto-wallets',
    name: 'Crypto wallets',
    title: 'Crypto Wallet Bookkeeping: Ethereum, Solana, Base',
    description: 'Add company wallets on Ethereum, Base, Solana and Hyperliquid to your books by public address. Transactions are priced in dollars on the day.',
    h1: 'Add a wallet by public address.',
    lede: 'See what each payment was worth in dollars on the day it settled on Ethereum, Base, Solana or Hyperliquid.',
    brings: [
      { title: 'Payments and swaps', text: 'See the net dollar amount of each payment or swap.' },
      { title: 'Network fees', text: 'Gas on Ethereum, Base and Hyperliquid is kept separate.' },
      { title: 'Token holdings', text: 'See what the wallet holds and what it is worth today.' },
    ],
    steps: [
      { title: 'Select a network', text: 'In Ducat, open Accounts and choose the network.' },
      { title: 'Add your address', text: 'Paste the wallet’s public address.' },
      { title: 'Review payments', text: 'Categorize the first payments and let rules handle the rest.' },
    ],
    faq: [
      { question: 'Do I need to connect or sign with my wallet?', answer: 'No. A public address is enough, and Ducat never asks for a private key or seed phrase.' },
      { question: 'How often are wallets updated?', answer: 'Once a day, or when you press Sync.' },
    ],
  },
  {
    slug: 'claude',
    name: 'Claude',
    title: 'Connect Claude to Your Accounting (MCP)',
    description: 'Use Claude as your bookkeeper. Connect it to Ducat over MCP to categorize, reconcile and report on a real ledger, with your approval on changes.',
    h1: 'Use Claude with Ducat.',
    lede: 'Ask Claude to explain a balance or sort a month of transactions. Review its entries before they post.',
    steps: [
      { title: 'Add Ducat', text: 'In Claude, add a custom connector with Ducat’s MCP address, shown in Settings.' },
      { title: 'Choose permissions', text: 'Sign in to Ducat, choose a company and choose what Claude may do.' },
      { title: 'Try a request', text: 'Ask Claude to look at your review queue.' },
    ],
    faq: [
      { question: 'Does it work with Claude Code?', answer: 'Yes. Create an API token in Ducat’s settings and add Ducat as an MCP server.' },
      { question: 'Will Claude post entries without asking?', answer: 'Only if you give it permission to post. Otherwise its changes wait as proposals.' },
    ],
  },
  {
    slug: 'banks',
    name: 'Banks and cards',
    title: 'Bank Feeds for Bookkeeping',
    description: 'Connect thousands of banks and credit cards to Ducat through Plaid, link Mercury, Rho, Slash or Meow directly, or import a CSV from any bank.',
    h1: 'Connect banks and cards.',
    lede: 'Import balances and transactions directly or through Plaid. Use a CSV for older statements.',
    brings: [
      { title: 'Direct connections', text: 'Mercury, Brex, Ramp, Rho, Slash, Meow and Stripe Treasury, with a key you create.' },
      { title: 'Through Plaid', text: 'Checking, savings and credit cards at thousands of banks, by signing in to your bank.' },
      { title: 'CSV', text: 'Upload a file from the bank when there is no feed, or for older history.' },
    ],
    steps: [
      { title: 'Open Accounts', text: 'In Ducat, open Accounts and choose Add account.' },
      { title: 'Find your bank', text: 'Pick your bank, or search for it.' },
      { title: 'Select accounts', text: 'Choose which accounts belong in the books.' },
    ],
    faq: [
      { question: 'How many accounts can I connect?', answer: 'Up to 3 connections on Free, and as many as you like on Pro and Verified. CSV imports are available on every plan.' },
      { question: 'Can Ducat move money?', answer: 'No. Ducat reads balances and transactions. It cannot make payments.' },
    ],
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
  sections: [{
    title: spec.slug === 'quickbooks' ? 'Bring your records over.'
      : spec.slug === 'banks' ? 'Add your first account.'
      : spec.slug === 'crypto-wallets' ? 'Connect your wallet.'
      : 'Connect ' + spec.name + ' to Ducat.',
    screen: spec.slug === 'crypto-wallets' ? 'ethereum' : spec.slug,
    items: spec.steps,
  }],
  faq: spec.faq,
}));
