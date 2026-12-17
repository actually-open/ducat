import type { Demo } from '../types';

/** A worked example for a page's opening, by the page's address. The figures are made up and add up. */
export const DEMOS: Record<string, Demo> = {
  '/product/text-your-accountant': {
    kind: 'chat', title: 'Ducat on iMessage',
    lines: [
      { from: 'you', text: 'what did we spend last month?' },
      { from: 'ducat', text: '$48,210 in November, up $3,900 from October. Payroll was $31,000 of it.' },
      { from: 'you', text: 'without payroll?' },
      { from: 'ducat', text: '$17,210. The biggest change was AWS, up $2,600.' },
    ],
  },
  '/product/month-end-close': {
    kind: 'steps', title: 'Closing November',
    steps: [
      { text: 'Every transaction reviewed', note: '214 posted', done: true },
      { text: 'Transfers matched', note: '9 pairs', done: true },
      { text: 'Checking reconciled', note: 'Difference $0.00', done: true },
      { text: 'Card reconciled', note: 'Statement needed', done: false },
      { text: 'Lock the month', done: false },
    ],
  },
  '/product/catch-up-bookkeeping': {
    kind: 'table', title: 'Charges by merchant',
    rows: [
      { label: 'AWS · 14 charges', value: 'Hosting' },
      { label: 'Gusto · 28 charges', value: 'Payroll' },
      { label: 'Delta · 11 charges', value: 'Travel' },
      { label: 'Figma · 14 charges', value: 'Software' },
    ],
    total: { label: '67 transactions', value: '4 decisions' },
  },
  '/services/verified-books': {
    kind: 'steps', title: 'November review',
    steps: [
      { text: 'Transactions categorized', done: true },
      { text: 'Exceptions approved', done: true },
      { text: 'Books reviewed', done: true },
      { text: 'Signed off', note: 'Ducat team', done: true },
    ],
  },
  '/services/business-taxes': {
    kind: 'filing', title: 'Business tax return', company: 'Northwind Labs', year: 2025,
  },
  '/services/mergers-and-acquisitions': {
    kind: 'trail', title: 'Legal fees in March',
    steps: [
      { label: 'Profit and loss, March', value: 'Legal fees  $18,400' },
      { label: 'Journal entry', value: 'Debit Legal fees, credit Checking' },
      { label: 'Bank transaction', value: 'Wire, March 14  −$18,400.00' },
      { label: 'Receipt', value: 'invoice-2041.pdf' },
      { label: 'Approved by', value: 'Dana, March 15' },
    ],
  },
  '/industries/startups': {
    kind: 'table', title: 'Cash and runway',
    rows: [
      { label: 'Cash in all accounts', value: '$1,240,000' },
      { label: 'Monthly receipts', value: '$38,000' },
      { label: 'Monthly spending', value: '$118,000' },
      { label: 'Net burn', value: '$80,000 a month' },
    ],
    total: { label: 'Runway', value: '15.5 months' },
  },
  '/industries/ecommerce': {
    kind: 'table', title: 'Inside one Shopify payout',
    rows: [
      { label: 'Sales', value: '$12,480.00' },
      { label: 'Processing fees', value: '−$391.92' },
      { label: 'Refunds', value: '−$640.00' },
      { label: 'Chargeback', value: '−$85.00' },
    ],
    total: { label: 'Reaches your bank', value: '$11,363.08' },
  },
  '/industries/agencies': {
    kind: 'bars', title: 'Margin by client', unit: '%',
    rows: [
      { label: 'Northwind · $60,000 in fees', value: 52 },
      { label: 'Larkspur · $42,000 in fees', value: 38 },
      { label: 'Halden · $75,000 in fees', value: 11 },
    ],
    note: 'Halden paid the most in fees but generated just $8,250 in gross profit.',
  },
  '/industries/crypto': {
    kind: 'table', title: 'Contractor payment',
    rows: [
      { label: '5,000 USDC to a contractor', value: '−$5,000.00' },
      { label: 'Network fee', value: '−$0.02' },
      { label: 'Category', value: 'Contractors' },
    ],
    total: { label: 'Wallet, in dollars', value: '−$5,000.02' },
  },
  '/industries/law-firms': {
    kind: 'table', title: 'Operating account, November',
    rows: [
      { label: 'Fees received', value: '$86,000' },
      { label: 'Salaries', value: '−$41,000' },
      { label: 'Rent and research', value: '−$9,500' },
      { label: 'Client costs advanced', value: '$3,200' },
    ],
    total: { label: 'Before partner draws', value: '$35,500' },
  },
  '/industries/recruiting': {
    kind: 'bars', title: 'Net fees by desk', unit: '$',
    rows: [
      { label: 'Engineering', value: 84000 },
      { label: 'Finance', value: 31500 },
      { label: 'Sales', value: 22000 },
    ],
    note: 'The three desks earned $137,500 after commissions this quarter.',
  },
  '/industries/multi-entity': {
    kind: 'table', title: 'One company pays for another',
    rows: [
      { label: 'Holding Co · Due from Studio', value: '$4,000' },
      { label: 'Studio LLC · Due to Holding', value: '−$4,000' },
    ],
    total: { label: 'Difference', value: '$0' },
    note: 'When the two do not cancel out, one set of books is missing an entry.',
  },
  '/integrations/mercury': {
    kind: 'table', title: 'Mercury balances',
    rows: [
      { label: 'Checking', value: '$48,200.00' },
      { label: 'Savings', value: '$125,000.00' },
      { label: 'Treasury', value: '$240,000.00' },
    ],
    total: { label: 'Total balance', value: '$413,200.00' },
  },
  '/integrations/brex': {
    kind: 'table', title: 'Brex card statement',
    rows: [
      { label: 'Purchases', value: '$4,820.00' },
      { label: 'Refunds', value: '−$320.00' },
      { label: 'Rewards credit', value: '−$35.00' },
    ],
    total: { label: 'Card payment', value: '$4,465.00' },
  },
  '/integrations/ramp': {
    kind: 'table', title: 'Ramp activity',
    rows: [
      { label: 'Figma · Software', value: '$180.00' },
      { label: 'Delta · Travel', value: '$620.00' },
      { label: 'Cash back', value: '−$12.00' },
    ],
    total: { label: 'Net charges', value: '$788.00' },
  },
  '/integrations/coinbase': {
    kind: 'table', title: 'Coinbase Business',
    rows: [
      { label: 'US dollars', value: '$25,000.00' },
      { label: 'USDC', value: '$12,500.00' },
      { label: 'Ethereum', value: '$3,240.00' },
    ],
    total: { label: 'Total in USD', value: '$40,740.00' },
  },
  '/integrations/crypto-wallets': {
    kind: 'trail', title: 'Ethereum payment',
    steps: [
      { label: 'From', value: 'Operations wallet · 0x42…9f7a' },
      { label: 'Transfer', value: '2,400 USDC' },
      { label: 'Network fee', value: '$1.28' },
      { label: 'Posted to Contractors', value: '$2,400.00' },
    ],
  },
  '/integrations/banks': {
    kind: 'table', title: 'Checking account',
    rows: [
      { label: 'Opening balance', value: '$31,400.00' },
      { label: 'Deposits', value: '+$16,900.00' },
      { label: 'Withdrawals', value: '−$8,425.00' },
    ],
    total: { label: 'Closing balance', value: '$39,875.00' },
  },
  '/integrations/stripe': {
    kind: 'table', title: 'Inside one Stripe payout',
    rows: [
      { label: 'Charges', value: '$1,000.00' },
      { label: 'Fees', value: '−$32.00' },
      { label: 'Refund', value: '−$100.00' },
    ],
    total: { label: 'Payout to checking', value: '$868.00' },
  },
  '/integrations/shopify': {
    kind: 'trail', title: 'Shopify order #1042',
    steps: [
      { label: 'Order charge', value: 'Sales  $120.00' },
      { label: 'Processing fee', value: 'Fees  −$3.78' },
      { label: 'Held at Shopify', value: '$116.22' },
      { label: 'Payout', value: 'Matched to your bank deposit' },
    ],
  },
  '/integrations/claude': {
    kind: 'chat', title: 'Claude',
    lines: [
      { from: 'you', text: 'Go through the review queue.' },
      { from: 'ducat', text: 'I proposed categories for 31 of 34 transactions. I need help with two transfers and a $2,400 payment to a new vendor.' },
      { from: 'you', text: 'That one is legal.' },
      { from: 'ducat', text: 'I put it under Legal fees. The 32 entries are ready for review.' },
    ],
  },
  '/integrations/quickbooks': {
    kind: 'table', title: 'Category mapping',
    rows: [
      { label: 'Computer & Internet', value: 'Software' },
      { label: 'Legal & Professional', value: 'Professional fees' },
      { label: 'Ask My Accountant', value: 'You decide' },
    ],
  },
};
