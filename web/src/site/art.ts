import florence from '../assets/paintings/florence.webp';
import rome from '../assets/paintings/rome.webp';
import gulf from '../assets/paintings/gulf.webp';
import harvest from '../assets/paintings/harvest.webp';
import palace from '../assets/paintings/palace.webp';
import piazza from '../assets/paintings/san-marco.webp';
import umbria from '../assets/paintings/umbria.webp';
import cervara from '../assets/paintings/cervara.webp';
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

// Cleveland Museum of Art, Open Access (CC0). Each accession number links back to the original.
// For open skies, keep the horizon at 40% and carry the sky colour into any space above the image.
const PAINTINGS = {
  florence: {
    src: florence, accession: '1961.39', title: 'View of Florence', artist: 'Thomas Cole', year: '1837',
    focus: '89% 40%', sky: '#bcb8b0',
  },
  gulf: {
    src: gulf, accession: '1983.14', title: 'View of the Gulf of Pozzuoli from Solfatara', artist: 'Philipp Hackert', year: '1803',
    focus: '63% 56%',
  },
  rome: {
    src: rome, accession: '1970.55', title: 'View of Rome', artist: 'Pierre Henri de Valenciennes', year: 'c. 1782–84',
    focus: '51% 40%', sky: '#a3bace',
  },
  harvest: {
    src: harvest, accession: '1915.688', title: 'Harvest on the Roman Campagna', artist: 'John Gadsby Chapman', year: '1868',
    focus: '64% 40%', sky: '#dfd6c6',
  },
  palace: {
    src: palace, accession: '1985.56', title: 'The Doge’s Palace, Venice', artist: 'Richard Parkes Bonington', year: '1826',
    focus: '65% 68%',
  },
  piazza: {
    src: piazza, accession: '1962.169', title: 'Piazza San Marco, Venice', artist: 'Bernardo Bellotto', year: 'c. 1740',
    focus: '28% 46%',
  },
  umbria: {
    src: umbria, accession: '1915.88', title: 'The Umbrian Valley, Italy', artist: 'Frederick Gottwald', year: '1914',
    focus: '36% 30%',
  },
  cervara: {
    src: cervara, accession: '1963.91', title: 'La Cervara, the Roman Campagna', artist: 'Jean Baptiste Camille Corot', year: 'c. 1830–31',
    focus: '65% 40%', sky: '#92adc4',
  },
};

const ART: Record<string, keyof typeof PAINTINGS> = {
  '/product': 'florence',
  '/product/ai-bookkeeping': 'rome',
  '/product/text-your-accountant': 'palace',
  '/product/ai-agents': 'gulf',
  '/product/reporting': 'florence',
  '/product/month-end-close': 'harvest',
  '/product/catch-up-bookkeeping': 'piazza',
  '/services': 'piazza',
  '/services/business-taxes': 'gulf',
  '/services/mergers-and-acquisitions': 'palace',
  '/services/verified-books': 'harvest',
  '/industries': 'harvest',
  '/industries/startups': 'florence',
  '/industries/ecommerce': 'palace',
  '/industries/agencies': 'umbria',
  '/industries/crypto': 'gulf',
  '/industries/law-firms': 'piazza',
  '/industries/recruiting': 'cervara',
  '/industries/multi-entity': 'rome',
  '/integrations': 'piazza',
  '/integrations/quickbooks': 'rome',
  '/integrations/claude': 'umbria',
  '/integrations/stripe': 'florence',
  '/integrations/shopify': 'palace',
  '/integrations/mercury': 'cervara',
  '/integrations/coinbase': 'gulf',
  '/integrations/brex': 'harvest',
  '/integrations/crypto-wallets': 'palace',
  '/integrations/banks': 'florence',
  '/guides': 'umbria',
  '/guides/small-business-bookkeeping-basics': 'palace',
  '/guides/bookkeeping-vs-accounting': 'cervara',
  '/guides/month-end-close-checklist': 'harvest',
  '/guides/due-diligence-bookkeeping-checklist': 'piazza',
  '/guides/how-to-use-claude-for-bookkeeping': 'rome',
  '/guides/how-to-record-stripe-payouts': 'gulf',
  '/guides/how-to-switch-from-quickbooks': 'florence',
  '/glossary': 'rome',
  '/tools': 'gulf',
  '/tools/runway-calculator': 'florence',
  '/tools/gross-margin-calculator': 'harvest',
  '/tools/break-even-calculator': 'cervara',
  '/pricing': 'florence',
};

export function painting(path: string) {
  return PAINTINGS[ART[path] ?? ART[path.slice(0, path.lastIndexOf('/'))] ?? 'florence'];
}
