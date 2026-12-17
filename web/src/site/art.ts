import florence from '../assets/paintings/florence.webp';
import panorama from '../assets/landing/florence-panorama.webp';
import terrace from '../assets/florence.jpg';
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

// Thomas Cole, View of Florence (1837). Cleveland Museum of Art, CC0, accession 1961.39.
const sunset = { src: florence, focus: '85% 52%' };
const arno = { src: panorama, focus: '20% 62%' };
const duomo = { src: terrace, focus: '54% 53%' };

export function painting(path: string) {
  const section = path.split('/')[1];
  if (path === '/services/business-taxes' || path.startsWith('/product/') || path.startsWith('/integrations/')) {
    return { src: panorama, focus: 'center min(0px, 50% + 96px)', daylight: true };
  }
  if (path === '/services/verified-books' || path === '/industries/crypto') return duomo;
  if (section === 'tools' || section === 'product' || section === 'integrations') return arno;
  if (section === 'guides' || section === 'glossary') return duomo;
  return sunset;
}
