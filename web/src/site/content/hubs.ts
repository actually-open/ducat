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
    h1: 'Accounting software your AI can work in',
    lede: 'A real double-entry ledger at the center, with an AI accountant, your own agents and your team all working in the same books.',
    children: paths(PRODUCT),
  },
  {
    kind: 'hub', path: '/services', name: 'Services',
    title: 'Accounting Services: Review, Taxes and M&A',
    description: 'When you want a person involved: monthly bookkeeping review and sign-off, business tax preparation and books ready for due diligence.',
    h1: 'For when you want a person involved',
    lede: 'Ducat’s AI keeps the books. These services put a professional’s eyes on them when it counts.',
    children: paths(SERVICES),
  },
  {
    kind: 'hub', path: '/industries', name: 'Industries',
    title: 'Bookkeeping Software by Industry',
    description: 'How Ducat handles bookkeeping for startups, e-commerce, agencies, crypto companies, law firms, recruiters and owners of several businesses.',
    h1: 'Bookkeeping for the business you run',
    lede: 'The ledger is the same. What goes wrong in it depends on how you make money.',
    children: paths(INDUSTRIES),
  },
  {
    kind: 'hub', path: '/integrations', name: 'Integrations',
    title: 'Integrations: Banks, Cards, Stripe and Crypto',
    description: 'Connect Mercury, Brex, Ramp, Stripe, Shopify, Coinbase, crypto wallets and thousands of banks to Ducat, or bring categories from QuickBooks.',
    h1: 'Connect the places your money lives',
    lede: 'Ducat reads your accounts and never moves money. Up to 3 connections are free.',
    children: paths(INTEGRATIONS),
  },
  {
    kind: 'hub', path: '/guides', name: 'Guides',
    title: 'Bookkeeping Guides for Small Businesses',
    description: 'Plain guides to bookkeeping: the basics, month-end close, Stripe payouts, cash or accrual, leaving QuickBooks and getting ready for diligence.',
    h1: 'Bookkeeping guides',
    lede: 'Short answers first, then the detail, with numbers worked through.',
    children: paths(GUIDES),
  },
  {
    kind: 'hub', path: '/tools', name: 'Calculators',
    title: 'Free Business Finance Calculators',
    description: 'Free calculators for small businesses: startup runway and burn, break-even point, gross margin and markup, and Stripe fees. No sign-up.',
    h1: 'Free business calculators',
    lede: 'Quick answers with the formula shown. No sign-up, and what you type stays in your browser.',
    children: paths(TOOLS),
  },
  {
    kind: 'hub', path: '/glossary', name: 'Glossary',
    title: 'Accounting Glossary: Terms With Examples',
    description: `${TERMS.length} accounting and finance terms in plain English, each with an example and, where there is one, the formula.`,
    h1: 'Accounting glossary',
    lede: 'The terms that come up in your books, each with an example.',
    children: paths(TERMS),
  },
];

export const PRICING: PricingPage = {
  kind: 'pricing', path: '/pricing', name: 'Pricing',
  title: 'Pricing: Free Bookkeeping Software, Pro at $50',
  description: 'Ducat is free with your own AI agent. Pro is $50 a month with our AI included. Verified is $250 a month and a person signs off on your books.',
  h1: 'Free software. Pay for help if you want it.',
  lede: 'Keep your books for $0 with your own AI. Pay when you want ours, or a person’s review.',
  faq: [
    { question: 'Is Ducat really free?', answer: 'Yes. The Free plan has the ledger, reports, close and up to 3 connections. You bring your own AI agent or API key, and that provider may charge you separately.' },
    { question: 'What counts as a connection?', answer: 'Each live link to a bank, card, payment processor or crypto wallet. CSV imports do not count.' },
    { question: 'Can I change plans?', answer: 'Yes. If you go from Pro to Free, your first 3 connections keep syncing and the others are paused. Your books stay.' },
    { question: 'Are plans per user or per company?', answer: 'Per company.' },
    { question: 'What does the $250 plan add?', answer: 'A person reviews your books and signs off on them every month. Everything in Pro is included.' },
  ],
};
