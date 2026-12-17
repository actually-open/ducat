import { type Connection, type SourceTransaction, transactionNetworks } from '@florin/shared';
import type { ImageSourcePropType } from 'react-native';

/** Each provider's and well-known bank's own mark, kept in the app so it shows at once and offline. */
export const PROVIDER_LOGOS: Record<string, ImageSourcePropType> = {
  mercury: require('../../assets/providers/mercury.png'),
  meow: require('../../assets/providers/meow.png'),
  brex: require('../../assets/providers/brex.png'),
  ramp: require('../../assets/providers/ramp.png'),
  stripe: require('../../assets/providers/stripe.png'),
  stripe_treasury: require('../../assets/providers/stripe.png'),
  shopify: require('../../assets/providers/shopify.png'),
  whop: require('../../assets/providers/whop.png'),
  coinbase: require('../../assets/providers/coinbase.png'),
  slash: require('../../assets/providers/slash.png'),
  rho: require('../../assets/providers/rho.png'),
  // any bank through Plaid: a bank, not Plaid's own mark
  plaid: require('../../assets/providers/bank.png'),
  chase: require('../../assets/providers/chase.png'),
  bankofamerica: require('../../assets/providers/bankofamerica.png'),
  citi: require('../../assets/providers/citi.png'),
  wellsfargo: require('../../assets/providers/wellsfargo.png'),
  amex: require('../../assets/providers/amex.png'),
  'chain-ethereum': require('../../assets/providers/ethereum.png'),
  'chain-base': require('../../assets/providers/base.png'),
  'chain-arbitrum': require('../../assets/providers/arbitrum.png'),
  'chain-polygon': require('../../assets/providers/polygon.png'),
  'chain-bsc': require('../../assets/providers/bnb.png'),
  'chain-optimism': require('../../assets/providers/optimism.png'),
  'chain-hyperevm': require('../../assets/providers/hyperliquid.png'),
  'chain-avalanche': require('../../assets/providers/avalanche.png'),
  'chain-tempo': require('../../assets/providers/tempo.png'),
  'chain-solana': require('../../assets/providers/solana.png'),
};

/** Each chain a wallet can be on, and the name a wallet connection starts with, as on the web. */
const CHAINS: [string, string][] = [
  ['ethereum', 'Ethereum'],
  ['base', 'Base'],
  ['arbitrum', 'Arbitrum'],
  ['polygon', 'Polygon'],
  ['bsc', 'BNB Chain'],
  ['optimism', 'Optimism'],
  ['hyperevm', 'Hyperliquid'],
  ['avalanche', 'Avalanche'],
  ['tempo', 'Tempo'],
  ['solana', 'Solana'],
];

/** Banks reached through Plaid whose mark the app keeps, by how Plaid names them. */
const BANKS: [RegExp, string][] = [
  [/\bchase\b|\bjp ?morgan\b/i, 'chase'],
  [/\bbank of america\b|\bmerrill\b/i, 'bankofamerica'],
  [/\bciti(bank)?\b/i, 'citi'],
  [/\bwells fargo\b/i, 'wellsfargo'],
  [/\bamerican express\b|\bamex\b/i, 'amex'],
  [/\bmercury\b/i, 'mercury'],
  [/\bbrex\b/i, 'brex'],
  [/\bramp\b/i, 'ramp'],
];

/** The marks of the blockchains a transaction was on. */
export const chainLogos = (txn: Pick<SourceTransaction, 'crypto' | 'onchain'>): ImageSourcePropType[] =>
  transactionNetworks(txn).map((n) => PROVIDER_LOGOS[`chain-${n}`]).filter((l): l is ImageSourcePropType => l != null);

/** The mark of the blockchain a transaction is on, for one that has no vendor's logo of its own, as on the web. */
export const chainLogo = (txn: Pick<SourceTransaction, 'logo' | 'onchain'>): ImageSourcePropType | undefined =>
  !txn.logo && txn.onchain?.network ? PROVIDER_LOGOS[`chain-${txn.onchain.network}`] : undefined;

/**
 * The mark kept in the app for a connection: its provider's, or for a bank through Plaid the bank's. Undefined
 * when the app keeps none, and the server's logo for it (its website's icon) is shown instead.
 */
export function connectionLogo(c: Pick<Connection, 'provider' | 'displayName'>): ImageSourcePropType | undefined {
  // a wallet is named for its chain: "Base wallet 0x12…34"
  if (c.provider === 'wallet') {
    const chain = CHAINS.find(([, name]) => c.displayName.startsWith(`${name} `))?.[0];
    return chain ? PROVIDER_LOGOS[`chain-${chain}`] : undefined;
  }
  if (c.provider === 'plaid') {
    const bank = BANKS.find(([pattern]) => pattern.test(c.displayName))?.[1];
    return bank ? PROVIDER_LOGOS[bank] : undefined;
  }
  return PROVIDER_LOGOS[c.provider];
}
