import { dollars, percent } from '../calculators';
import type { Demo } from '../types';

const clientFees = [
  { name: 'Northwind', fees: 60000, costs: 28800 },
  { name: 'Larkspur', fees: 42000, costs: 26040 },
  { name: 'Halden', fees: 75000, costs: 66750 },
];
const desks = [
  { name: 'Engineering', fees: 84000 },
  { name: 'Finance', fees: 31500 },
  { name: 'Sales', fees: 22000 },
];
const totalFees = desks.reduce((sum, desk) => sum + desk.fees, 0);

/** Sample books. Each document follows the annotations on its page. */
export const DEMOS: Record<string, Demo> = {
  '/integrations/ramp': {
    kind: 'statement', title: 'Where did the $788 go?', card: 'Ramp', caption: 'Ramp statement',
    rows: [
      { label: 'Figma', value: '$180.00' },
      { label: 'Delta', value: '$620.00' },
      { label: 'Cash back', value: '−$12.00' },
    ],
    total: { label: 'Amount paid', value: '$788.00' },
  },
  '/integrations/brex': {
    kind: 'statement', title: 'Inside a Brex payment.', card: 'Brex', caption: 'Brex statement',
    rows: [
      { label: 'Purchases', value: '$4,820.00' },
      { label: 'Refunds', value: '−$320.00' },
      { label: 'Rewards credit', value: '−$35.00' },
    ],
    total: { label: 'Amount paid', value: '$4,465.00' },
  },
  '/integrations/mercury': {
    kind: 'statement', title: 'How much cash do we have?', caption: 'Mercury balances',
    rows: [
      { label: 'Checking', value: '$48,200' },
      { label: 'Savings', value: '$125,000' },
      { label: 'Treasury', value: '$240,000' },
    ],
    total: { label: 'Total balance', value: '$413,200' },
  },
  '/integrations/coinbase': {
    kind: 'statement', title: 'What’s in the account?', caption: 'Coinbase Business',
    rows: [
      { label: 'US dollars', value: '$25,000' },
      { label: 'USDC', value: '$12,500' },
      { label: 'Ethereum', value: '$3,240' },
    ],
    total: { label: 'Total in USD', value: '$40,740' },
  },
  '/integrations/banks': {
    kind: 'statement', title: 'Check the closing balance.', caption: 'Business checking',
    rows: [
      { label: 'Opening balance', value: '$31,400' },
      { label: 'Deposits', value: '+$16,900' },
      { label: 'Withdrawals', value: '−$8,425' },
    ],
    total: { label: 'Closing balance', value: '$39,875' },
  },
  '/integrations/quickbooks': {
    kind: 'statement', title: 'Keep the categories you know.', caption: 'Import preview',
    rows: [
      { label: 'Matching entries', value: '218' },
      { label: 'Review needed', value: '12' },
      { label: 'Duplicates skipped', value: '5' },
    ],
    total: { label: 'Rows checked', value: '235' },
  },
  '/integrations/crypto-wallets': {
    kind: 'statement', title: 'Follow a wallet payment.', caption: 'Ethereum payment',
    rows: [
      { label: 'From', value: '0x42…9f7a' },
      { label: 'Contractor', value: '2,400 USDC' },
      { label: 'Network fee', value: '$1.28' },
    ],
    total: { label: 'Total in USD', value: '$2,401.28' },
  },
  '/integrations/stripe': {
    kind: 'match', title: 'How $1,000 becomes $868.',
    rows: [
      { label: 'Charges', value: '$1,000.00' },
      { label: 'Fees', value: '−$32.00' },
      { label: 'Refund', value: '−$100.00' },
    ],
    total: { label: 'Bank deposit', value: '$868.00' },
    before: 'Your bank shows an $868 deposit. From that line alone, you can’t tell how much customers paid.',
    after: 'Ducat records $1,000 in sales, the fee and the refund separately. The $868 payout moves money from Stripe to checking.',
  },
  '/integrations/shopify': {
    kind: 'match', title: 'Follow order #1042 to the bank.',
    rows: [
      { label: 'Order #1042', value: '$120.00' },
      { label: 'Processing fee', value: '−$3.78' },
    ],
    total: { label: 'Bank deposit', value: '$116.22' },
    before: 'The customer paid $120. Your bank statement shows $116.22 from Shopify Payments.',
    after: 'Ducat matches the deposit to the payout. Your books show the full $120 sale and a separate $3.78 processing fee.',
  },
  '/integrations/claude': {
    kind: 'chat', title: 'Try a question for Claude.',
    examples: [
      { question: 'What’s waiting for review?', answer: 'I suggested categories for 31 of 34 charges. Two transfers and a $2,400 payment to a new vendor still need your input.', detail: { label: 'Ready to review', value: '31 entries' } },
      { question: 'Where did our cash go?', answer: 'Payroll was $31,000 of the $48,210 you spent in November. Hosting rose $2,600 from October.', detail: { label: 'November spending', value: '$48,210' } },
      { question: 'Can you group that by vendor?', answer: 'I made a view with a chart of monthly spending and a list of the five largest vendors. Open any total to see the charges.' },
    ],
  },
  '/product/text-your-accountant': {
    kind: 'chat', title: 'Ask about a charge.',
    examples: [
      { question: 'Why did Ramp take $788?', answer: 'You spent $180 on Figma and $620 on a Delta flight. Ramp applied $12 in cash back.', detail: { label: 'Ramp payment', value: '$788.00' } },
      { question: 'Did we pay twice?', answer: 'No. The $788 withdrawal paid your Ramp balance. I matched those two entries so each purchase counts once.', detail: { label: 'Bank withdrawal', value: '$788.00' } },
      { question: 'What was the Delta charge?', answer: 'That was a flight on your Ramp card. It’s under travel. Text me a photo of the receipt and I’ll find the charge for you to confirm.', detail: { label: 'Delta · Travel', value: '$620.00' } },
    ],
  },
  '/product/month-end-close': {
    kind: 'folio', title: 'Can we close November?', period: 'November',
    sheets: [
      { heading: 'Review queue', rows: [{ label: 'Transactions', value: '214 posted' }, { label: 'Transfers', value: '9 matched' }, { label: 'Card statement', value: 'Missing' }] },
      { heading: 'Reconciliation', rows: [{ label: 'Statement', value: '$48,200' }, { label: 'Checking', value: '$48,200' }, { label: 'Difference', value: '$0.00' }] },
      { heading: 'Month-end close', rows: [{ label: 'Accounts', value: 'Reconciled' }, { label: 'Open items', value: 'None' }, { label: 'November', value: 'Locked' }] },
    ],
  },
  '/product/catch-up-bookkeeping': {
    kind: 'statement', title: '67 charges, four decisions.', caption: 'Grouped by merchant',
    rows: [
      { label: 'AWS · Hosting', value: '14 charges' },
      { label: 'Gusto · Payroll', value: '28 charges' },
      { label: 'Delta · Travel', value: '11 charges' },
      { label: 'Figma · Software', value: '14 charges' },
    ],
    total: { label: 'Transactions', value: '67' },
  },
  '/services/business-taxes': {
    kind: 'folio', title: 'From your books to a filed return.', period: '2025',
    sheets: [
      { heading: 'Year-end books', rows: [{ label: 'Company', value: 'Northwind Labs' }, { label: 'Tax year', value: '2025' }, { label: 'Status', value: 'In review' }] },
      { heading: 'Business tax return', rows: [{ label: 'Company', value: 'Northwind Labs' }, { label: 'Prepared by', value: 'Ducat' }, { label: 'Status', value: 'Draft' }] },
      { heading: 'Business tax return', rows: [{ label: 'Company', value: 'Northwind Labs' }, { label: 'Prepared by', value: 'Ducat' }, { label: 'Status', value: 'Filed' }] },
    ],
  },
  '/services/verified-books': {
    kind: 'folio', title: 'Who checks the numbers?', period: 'November',
    sheets: [
      { heading: 'Monthly review', rows: [{ label: 'Charges reviewed', value: '214' }, { label: 'Transfers matched', value: '9' }, { label: 'Open items', value: '2' }] },
      { heading: 'Entry history', rows: [{ label: 'Expense', value: 'Software' }, { label: 'Receipt', value: 'Attached' }, { label: 'Reviewed by', value: 'Ducat team' }] },
      { heading: 'November books', rows: [{ label: 'Accounts', value: 'Reconciled' }, { label: 'Open items', value: 'None' }, { label: 'Status', value: 'Signed off' }] },
    ],
  },
  '/services/mergers-and-acquisitions': {
    kind: 'folio', title: 'What’s behind $18,400 in legal fees?', period: 'March',
    sheets: [
      { heading: 'Profit and loss', rows: [{ label: 'Period', value: 'March' }, { label: 'Legal fees', value: '$18,400' }, { label: 'Period status', value: 'Closed' }] },
      { heading: 'Journal entry', rows: [{ label: 'Debit · Legal fees', value: '$18,400' }, { label: 'Credit · Checking', value: '$18,400' }, { label: 'Bank wire', value: 'March 14' }] },
      { heading: 'Invoice #2041', rows: [{ label: 'Amount', value: '$18,400' }, { label: 'Approved by', value: 'Dana' }, { label: 'Approved on', value: 'March 15' }] },
    ],
  },
  '/industries/startups': { kind: 'runway' },
  '/industries/ecommerce': {
    kind: 'match', title: 'Inside a Shopify payout.',
    rows: [
      { label: 'Sales', value: '$12,480.00' },
      { label: 'Processing fees', value: '−$391.92' },
      { label: 'Refunds', value: '−$640.00' },
      { label: 'Chargeback', value: '−$85.00' },
    ],
    total: { label: 'Bank deposit', value: '$11,363.08' },
    before: 'The deposit is $1,116.92 less than your sales. Which orders came back, and what did Shopify keep?',
    after: 'Ducat matches the payout to your bank deposit. You can see how much you refunded and what you paid in fees.',
  },
  '/industries/crypto': {
    kind: 'statement', title: 'What did the transfer cost?', caption: 'Contractor payment',
    rows: [
      { label: 'Network', value: 'Ethereum' },
      { label: 'Payment', value: '5,000 USDC' },
      { label: 'Network fee', value: '$0.02' },
    ],
    total: { label: 'Total in USD', value: '$5,000.02' },
  },
  '/industries/law-firms': {
    kind: 'statement', title: 'Before partners take a draw.', caption: 'Operating income',
    rows: [
      { label: 'Fees earned', value: '$86,000' },
      { label: 'Salaries', value: '−$41,000' },
      { label: 'Rent and research', value: '−$9,500' },
    ],
    total: { label: 'Net income', value: '$35,500' },
  },
  '/industries/multi-entity': {
    kind: 'match', title: 'One company pays for another.',
    rows: [
      { label: 'Holding Co · Due from', value: '$4,000' },
      { label: 'Studio LLC · Due to', value: '−$4,000' },
    ],
    total: { label: 'Difference', value: '$0' },
    before: 'Holding Co paid a $4,000 bill for Studio LLC. Check both ledgers to see what Studio owes.',
    after: 'The receivable in Holding Co agrees with the payable in Studio LLC. You can remove the two balances when you combine reports.',
  },
  '/industries/agencies': {
    kind: 'compare', title: 'Margin by client',
    rows: clientFees.map(({ name, fees, costs }) => {
      const profit = fees - costs;
      const share = profit / fees;
      return { name, share, label: percent(share), result: dollars(profit), note: `${name} · gross profit on ${dollars(fees)} in fees` };
    }),
  },
  '/industries/recruiting': {
    kind: 'compare', title: 'Net fees by desk',
    rows: desks.map(({ name, fees }) => {
      const share = fees / totalFees;
      return { name, share, label: dollars(fees), result: percent(share), note: `${name} · share of ${dollars(totalFees)} this quarter` };
    }),
  },
};
