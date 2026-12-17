import bridge from '../assets/landing/landscape-2.jpg';
import river from '../assets/landing/landscape-5.jpg';
import hills from '../assets/landing/landscape-6.jpg';
import city from '../assets/florence.jpg';
import ledger from '../assets/landing/income.jpg';
import coins from '../assets/landing/payments.jpg';
import book from '../assets/landing/summary.jpg';
import stripe from '../assets/providers/stripe.svg';
import shopify from '../assets/providers/shopify.svg';
import quickbooks from '../assets/providers/quickbooks.svg';
import mercury from '../assets/providers/mercury.svg';
import brex from '../assets/providers/brex.svg';
import ramp from '../assets/providers/ramp.svg';
import coinbase from '../assets/providers/coinbase.svg';
import ethereum from '../assets/providers/ethereum.svg';
import bank from '../assets/providers/bank.svg';
import claude from '../assets/agents/claude.svg';

export const LOGOS: Record<string, string> = {
  '/integrations/stripe': stripe,
  '/integrations/shopify': shopify,
  '/integrations/quickbooks': quickbooks,
  '/integrations/mercury': mercury,
  '/integrations/brex': brex,
  '/integrations/ramp': ramp,
  '/integrations/coinbase': coinbase,
  '/integrations/crypto-wallets': ethereum,
  '/integrations/banks': bank,
  '/integrations/claude': claude,
};

const ART: Record<string, string> = {
  '/product': ledger,
  '/product/ai-bookkeeping': bridge,
  '/product/text-your-accountant': river,
  '/product/ai-agents': hills,
  '/product/reporting': city,
  '/product/month-end-close': book,
  '/product/catch-up-bookkeeping': bridge,
  '/services': bridge,
  '/services/business-taxes': river,
  '/services/mergers-and-acquisitions': city,
  '/services/verified-books': ledger,
  '/industries': river,
  '/industries/startups': city,
  '/industries/ecommerce': bridge,
  '/industries/agencies': hills,
  '/industries/crypto': coins,
  '/industries/law-firms': book,
  '/industries/recruiting': river,
  '/industries/multi-entity': bridge,
  '/integrations': bridge,
  '/integrations/quickbooks': book,
  '/integrations/claude': hills,
  '/integrations/stripe': river,
  '/integrations/shopify': hills,
  '/guides': hills,
  '/guides/small-business-bookkeeping-basics': ledger,
  '/guides/bookkeeping-vs-accounting': book,
  '/guides/month-end-close-checklist': river,
  '/guides/due-diligence-bookkeeping-checklist': city,
  '/guides/how-to-use-claude-for-bookkeeping': bridge,
  '/guides/how-to-record-stripe-payouts': coins,
  '/guides/how-to-switch-from-quickbooks': ledger,
  '/glossary': book,
  '/tools': coins,
  '/tools/runway-calculator': hills,
  '/tools/gross-margin-calculator': river,
  '/tools/break-even-calculator': bridge,
};

export function painting(path: string) {
  return ART[path] ?? ART[path.slice(0, path.lastIndexOf('/'))] ?? river;
}
