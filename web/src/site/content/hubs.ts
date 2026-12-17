import { FILING } from '../home';
import type { HubPage, PricingPage } from '../types';
import { GUIDES } from './guides';
import { INDUSTRIES } from './industries';
import { INTEGRATIONS } from './integrations';
import { PRODUCT } from './product';
import { SERVICES } from './services';
import { TERMS } from './glossary';
import { TOOLS } from './tools';

const paths = (pages: { path: string }[]) => pages.map((p) => p.path);

export const HUBS: HubPage[] = [
  {
    kind: 'hub', path: '/product', name: 'Product',
    title: 'AI Accounting Software: Product Overview',
    description: 'See what Ducat does: AI bookkeeping, an MCP server for agents, accounting by text, live reports and a month-end close on a double-entry ledger.',
    h1: 'Inside Ducat',
    lede: 'Follow a transaction from the moment it reaches your bank to the day you close the books.',
    children: paths(PRODUCT),
  },
  {
    kind: 'hub', path: '/services', name: 'Services',
    title: 'Bookkeeping Review, Tax Filing and M&A Services',
    description: 'Ducat reviews your books each month, prepares and files your business tax return and helps you get ready for due diligence.',
    h1: 'Bookkeeping and tax filing',
    lede: 'Our team can review your books each month, file your business tax return and help you prepare for a sale.',
    children: paths(SERVICES),
  },
  {
    kind: 'hub', path: '/industries', name: 'Industries',
    title: 'Bookkeeping Software by Industry',
    description: 'How Ducat handles bookkeeping for startups, e-commerce, agencies, crypto companies, law firms, recruiters and owners of several businesses.',
    h1: 'Ducat by industry',
    lede: 'See how businesses like yours record sales, track costs and prepare for tax filing.',
    children: paths(INDUSTRIES),
  },
  {
    kind: 'hub', path: '/integrations', name: 'Integrations',
    title: 'Integrations: Banks, Cards, Stripe and Crypto',
    description: 'Connect Mercury, Brex, Ramp, Stripe, Shopify, Coinbase, crypto wallets and thousands of banks to Ducat, or bring categories from QuickBooks.',
    h1: 'Integrations',
    lede: 'Connect accounts, import past work or give an agent access to your books. Ducat can read your account activity but can’t move money.',
    children: paths(INTEGRATIONS),
  },
  {
    kind: 'hub', path: '/guides', name: 'Guides',
    title: 'Bookkeeping Guides for Small Businesses',
    description: 'Plain guides to bookkeeping: the basics, month-end close, Stripe payouts, cash or accrual, leaving QuickBooks and getting ready for diligence.',
    h1: 'Bookkeeping guides',
    lede: 'Start with the basics or go straight to the task at hand, from recording a payout to closing the month.',
    children: paths(GUIDES),
  },
  {
    kind: 'hub', path: '/tools', name: 'Calculators',
    title: 'Free Business Finance Calculators',
    description: 'Free calculators for small businesses: startup runway and burn, break-even point, gross margin and markup, and Stripe fees. No sign-up.',
    h1: 'Business calculators',
    lede: 'Try different prices, costs and budgets. Your numbers stay in your browser.',
    children: paths(TOOLS),
  },
  {
    kind: 'hub', path: '/glossary', name: 'Glossary',
    title: 'Accounting Glossary: Terms With Examples',
    description: `${TERMS.length} accounting and finance terms in plain English, each with an example and, where there is one, the formula.`,
    h1: 'Accounting glossary',
    lede: 'Look up a term and see how it works with an example.',
    children: paths(TERMS),
  },
];

export const PRICING: PricingPage = {
  kind: 'pricing', path: '/pricing', name: 'Pricing',
  title: 'Bookkeeping Plans and Business Tax Filing',
  description: 'Compare Free, Pro ($50 a month) and Verified ($250 a month). Ducat also offers business tax preparation and filing by an enrolled tax professional.',
  h1: 'Pricing',
  lede: 'Every plan includes the ledger, financial reports and month-end close. Prices are per company.',
  faq: [
    { question: 'Is Ducat really free?', answer: 'Yes. The Free plan has the ledger, reports, close and up to 3 connections. You bring your own AI agent or API key, and that provider may charge you separately.' },
    { question: 'What counts as a connection?', answer: 'Each live link to a bank, card, payment processor or crypto wallet. CSV imports do not count.' },
    { question: 'Can I change plans?', answer: 'Yes. If you go from Pro to Free, your first 3 connections keep syncing and the others are paused. Your books stay.' },
    FILING,
    { question: 'What does the $250 plan add?', answer: 'A person reviews your books and signs off on them every month. Everything in Pro is included.' },
  ],
};
