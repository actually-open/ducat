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
    kind: 'table', title: 'Backlog, grouped by merchant',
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
      { text: 'Ducat’s AI categorizes the month', done: true },
      { text: 'You approve what it was unsure of', done: true },
      { text: 'A person reviews the books', done: true },
      { text: 'Signed off', note: 'By a person at Ducat', done: true },
    ],
  },
  '/services/business-taxes': {
    kind: 'steps', title: 'From books to return',
    steps: [
      { text: 'Review queue cleared', note: 'January to December', done: true },
      { text: 'Accounts reconciled', done: true },
      { text: 'Return prepared from the ledger', done: true },
      { text: 'Reviewed and filed by a professional', done: false },
    ],
  },
  '/services/mergers-and-acquisitions': {
    kind: 'trail', title: 'Where one number came from',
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
      { label: 'Average money in', value: '$38,000 a month' },
      { label: 'Average money out', value: '$118,000 a month' },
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
    kind: 'table', title: 'Margin by client, this quarter',
    rows: [
      { label: 'Northwind · $60,000 in fees', value: '52%' },
      { label: 'Larkspur · $42,000 in fees', value: '38%' },
      { label: 'Halden · $75,000 in fees', value: '11%' },
    ],
    note: 'Halden pays the most and earns you the least.',
  },
  '/industries/crypto': {
    kind: 'table', title: 'One payment from a Base wallet',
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
      { label: 'Client costs advanced', value: 'Kept apart: $3,200' },
    ],
    total: { label: 'Before partner draws', value: '$35,500' },
  },
  '/industries/recruiting': {
    kind: 'table', title: 'Fees less commissions, by desk',
    rows: [
      { label: 'Engineering', value: '$84,000' },
      { label: 'Finance', value: '$31,500' },
      { label: 'Sales', value: '$22,000' },
    ],
    total: { label: 'Third quarter', value: '$137,500' },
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
    kind: 'trail', title: 'An order, followed to the bank',
    steps: [
      { label: 'Order charge', value: 'Sales  $120.00' },
      { label: 'Processing fee', value: 'Fees  −$3.78' },
      { label: 'Held at Shopify', value: '$116.22' },
      { label: 'Payout', value: 'Matched to your bank deposit' },
    ],
  },
  '/integrations/claude': {
    kind: 'chat', title: 'Claude, connected to Ducat',
    lines: [
      { from: 'you', text: 'Go through the review queue.' },
      { from: 'ducat', text: 'I proposed categories for 31 of 34 transactions. Three need you: two transfers I cannot match, and a $2,400 payment to a new vendor.' },
      { from: 'you', text: 'That one is legal.' },
      { from: 'ducat', text: 'Changed to Legal fees. All of it is waiting for your approval.' },
    ],
  },
  '/integrations/quickbooks': {
    kind: 'table', title: 'Categories, matched for you to check',
    rows: [
      { label: 'QuickBooks: Computer & Internet', value: 'Software' },
      { label: 'QuickBooks: Legal & Professional', value: 'Professional fees' },
      { label: 'QuickBooks: Ask My Accountant', value: 'You decide' },
    ],
  },
};
