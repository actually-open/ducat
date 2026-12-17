import arbitrum from '../assets/providers/arbitrum.png';
import avalanche from '../assets/providers/avalanche.png';
import base from '../assets/providers/base.svg';
import bnb from '../assets/providers/bnb.png';
import ethereum from '../assets/providers/ethereum.svg';
import hyperliquid from '../assets/providers/hyperliquid.svg';
import optimism from '../assets/providers/optimism.png';
import polygon from '../assets/providers/polygon.png';
import solana from '../assets/providers/solana.png';
import tempo from '../assets/providers/tempo.png';

/** Each blockchain's own mark, by its network id. */
export const CHAIN_LOGO: Record<string, string> = {
  ethereum,
  base,
  arbitrum,
  polygon,
  bsc: bnb,
  optimism,
  hyperevm: hyperliquid,
  avalanche,
  tempo,
  solana,
};
