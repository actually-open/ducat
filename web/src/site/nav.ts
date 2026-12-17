/** Keep navigation separate from the page content so the app can recognize public URLs cheaply. */
export interface NavGroup {
  label: string;
  path?: string;
  feature: { path: string; label: string };
  links: { path: string; label: string; text: string }[];
}

export const NAV: NavGroup[] = [
  {
    label: 'Product',
    path: '/product',
    feature: { path: '/product', label: 'Explore Ducat' },
    links: [
      { path: '/product/ai-bookkeeping', label: 'AI bookkeeping', text: 'Review categories suggested from past transactions.' },
      { path: '/product/ai-agents', label: 'AI agents', text: 'Let Claude, Codex or another agent work in your ledger.' },
      { path: '/product/text-your-accountant', label: 'Text your accountant', text: 'Ask questions and send receipts by iMessage or Telegram.' },
      { path: '/product/reporting', label: 'Financial reports', text: 'Trace any total back to the transactions behind it.' },
      { path: '/product/month-end-close', label: 'Month-end close', text: 'Reconcile your accounts and lock the month.' },
      { path: '/product/catch-up-bookkeeping', label: 'Catch-up bookkeeping', text: 'Sort a backlog of charges by merchant.' },
    ],
  },
  {
    label: 'Services',
    path: '/services',
    feature: { path: '/services', label: 'All services' },
    links: [
      { path: '/services/business-taxes', label: 'Business tax filing', text: 'We prepare and file your return.' },
      { path: '/services/verified-books', label: 'Verified books', text: 'Our team reviews each month.' },
      { path: '/services/mergers-and-acquisitions', label: 'Mergers & acquisitions', text: 'Prepare your books for a buyer.' },
    ],
  },
  {
    label: 'Industries',
    path: '/industries',
    feature: { path: '/industries', label: 'All industries' },
    links: [
      { path: '/industries/startups', label: 'Startups', text: 'Track burn and runway between funding rounds.' },
      { path: '/industries/ecommerce', label: 'E-commerce', text: 'Match Shopify and Stripe payouts to bank deposits.' },
      { path: '/industries/agencies', label: 'Agencies', text: 'Compare margins across clients and teams.' },
      { path: '/industries/crypto', label: 'Crypto', text: 'Keep wallets and bank accounts in the same ledger.' },
      { path: '/industries/law-firms', label: 'Law firms', text: 'Track operating costs and client reimbursements.' },
      { path: '/industries/recruiting', label: 'Recruiting firms', text: 'Compare placement fees and commissions by desk.' },
      { path: '/industries/multi-entity', label: 'Multiple companies', text: 'Switch between separate ledgers with one sign-in.' },
    ],
  },
  {
    label: 'Resources',
    feature: { path: '/guides/month-end-close-checklist', label: 'Month-end checklist' },
    links: [
      { path: '/guides', label: 'Guides', text: 'Bookkeeping guides with worked examples' },
      { path: '/glossary', label: 'Glossary', text: 'Accounting terms and formulas' },
      { path: '/tools', label: 'Calculators', text: 'Runway, break-even, margin and fees' },
      { path: '/integrations', label: 'Integrations', text: 'Connect your business accounts' },
      { path: '/integrations/quickbooks', label: 'Switch from QuickBooks', text: 'Import your categories and payees' },
    ],
  },
];

const SITE = /^\/(product|services|industries|integrations|guides|glossary|tools|pricing)(\/|$)/;

export const isSitePath = (pathname: string): boolean => SITE.test(pathname);
