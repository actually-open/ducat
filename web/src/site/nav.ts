/**
 * The tabs across the top of every public page, and the addresses they cover. Kept apart from the pages' own
 * words, so that the app can tell a public address from its own without loading all of them.
 */

export interface NavGroup {
  label: string;
  /** The page that lists everything in the group. */
  path?: string;
  links: { path: string; label: string; text: string }[];
}

export const NAV: NavGroup[] = [
  {
    label: 'Product',
    path: '/product',
    links: [
      { path: '/product/ai-bookkeeping', label: 'AI bookkeeping', text: 'Categorized and posted for you' },
      { path: '/product/ai-agents', label: 'AI agents', text: 'Claude, Codex and others, over MCP' },
      { path: '/product/text-your-accountant', label: 'Text your accountant', text: 'iMessage and Telegram' },
      { path: '/product/reporting', label: 'Reporting', text: 'P&L, balance sheet and cash' },
      { path: '/product/month-end-close', label: 'Month-end close', text: 'A checklist to a locked month' },
      { path: '/product/catch-up-bookkeeping', label: 'Catch-up bookkeeping', text: 'Clean up months of backlog' },
    ],
  },
  {
    label: 'Services',
    path: '/services',
    links: [
      { path: '/services/verified-books', label: 'Verified books', text: 'A person signs off every month' },
      { path: '/services/business-taxes', label: 'Business taxes', text: 'A return prepared from your books' },
      { path: '/services/mergers-and-acquisitions', label: 'Mergers & acquisitions', text: 'Books ready for diligence' },
    ],
  },
  {
    label: 'Industries',
    path: '/industries',
    links: [
      { path: '/industries/startups', label: 'Startups', text: 'Burn, runway and investor questions' },
      { path: '/industries/ecommerce', label: 'E-commerce', text: 'Sales, fees and payouts, untangled' },
      { path: '/industries/agencies', label: 'Agencies', text: 'Margin by client or team' },
      { path: '/industries/crypto', label: 'Crypto', text: 'Wallets and banks in one ledger' },
      { path: '/industries/law-firms', label: 'Law firms', text: 'Operating books, kept current' },
      { path: '/industries/recruiting', label: 'Recruiting firms', text: 'Cash between placements' },
      { path: '/industries/multi-entity', label: 'Multiple companies', text: 'Separate books, one sign-in' },
    ],
  },
  {
    label: 'Resources',
    links: [
      { path: '/guides', label: 'Guides', text: 'Bookkeeping, explained plainly' },
      { path: '/glossary', label: 'Glossary', text: 'Accounting terms with examples' },
      { path: '/tools', label: 'Calculators', text: 'Runway, break-even, margin, fees' },
      { path: '/integrations', label: 'Integrations', text: 'Banks, cards, processors, wallets' },
      { path: '/integrations/quickbooks', label: 'Coming from QuickBooks', text: 'Bring your categories along' },
    ],
  },
];

const SITE = /^\/(product|services|industries|integrations|guides|glossary|tools|pricing)(\/|$)/;

/** Whether an address is one of the public pages, and not the app's. */
export const isSitePath = (pathname: string): boolean => SITE.test(pathname);
