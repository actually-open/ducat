/**
 * Transactions that happened on a blockchain: which network, which transaction hash, and where to look it up.
 * Everything here is pure, so the same table serves the importer, the API and the tools.
 */

/** Where a transaction sits on a chain, and the link to see it there. */
export interface OnchainRef {
  /** Canonical network id such as 'ethereum', 'base', 'solana', 'bitcoin'; null when only a hash is known. */
  network: string | null;
  /** Display name, e.g. 'Ethereum'; null when network is null. */
  networkName: string | null;
  /** The transaction hash / signature / txid; null when only the network is known. */
  hash: string | null;
  /** Full link to the transaction on a block explorer, or null when no trustworthy link can be made. */
  explorerUrl: string | null;
  /** e.g. 'Etherscan'; null when explorerUrl is null. */
  explorerName: string | null;
}

/** The shape a hash takes on a family of chains: a link is only made from a hash that fits its network. */
type HashFamily = 'evm' | 'hex64' | 'solana' | 'base58' | 'other';

const BASE58 = '1-9A-HJ-NP-Za-km-z';

const HASH: Record<HashFamily, RegExp> = {
  evm: /^0x[0-9a-fA-F]{64}$/,
  // bitcoin-style txids: 64 hex digits, no prefix
  hex64: /^[0-9a-fA-F]{64}$/,
  // a 64-byte signature in base58
  solana: new RegExp(`^[${BASE58}]{80,90}$`),
  // a 32-byte digest in base58 (Sui, NEAR)
  base58: new RegExp(`^[${BASE58}]{32,50}$`),
  other: /^[A-Za-z0-9_\-=+/.:]{16,128}$/,
};

/** Any hash worth keeping at all: one unbroken token of a believable length. */
const SANE_HASH = /^[A-Za-z0-9_\-=+/.:]{16,128}$/;

interface NetworkDef {
  id: string;
  name: string;
  /** Other things people and exports call it, EVM chain ids included. */
  aliases: string[];
  family: HashFamily;
  explorer: string;
  /** The explorer's page for one transaction; the hash arrives URL-encoded. */
  tx: (hash: string) => string;
  /** The explorer's page for one address or account; the address arrives URL-encoded. */
  address: (address: string) => string;
}

const at = (base: string) => (hash: string) => `${base}${hash}`;

const NETWORKS: NetworkDef[] = [
  { id: 'ethereum', name: 'Ethereum', aliases: ['eth', 'mainnet', 'ethereum mainnet', 'eth mainnet', 'erc20', '1'], family: 'evm', explorer: 'Etherscan', tx: at('https://etherscan.io/tx/') , address: at('https://etherscan.io/address/') },
  { id: 'base', name: 'Base', aliases: ['base mainnet', '8453'], family: 'evm', explorer: 'BaseScan', tx: at('https://basescan.org/tx/') , address: at('https://basescan.org/address/') },
  { id: 'hyperevm', name: 'Hyperliquid', aliases: ['hyperliquid', 'hyper evm', 'hyperevm', 'hype', '999'], family: 'evm', explorer: 'HyperEVMScan', tx: at('https://hyperevmscan.io/tx/') , address: at('https://hyperevmscan.io/address/') },
  { id: 'tempo', name: 'Tempo', aliases: ['tempo mainnet', '4217'], family: 'evm', explorer: 'Tempo Explorer', tx: at('https://explore.tempo.xyz/tx/') , address: at('https://explore.tempo.xyz/address/') },
  { id: 'arbitrum', name: 'Arbitrum', aliases: ['arb', 'arbitrum one', 'arb1', '42161'], family: 'evm', explorer: 'Arbiscan', tx: at('https://arbiscan.io/tx/') , address: at('https://arbiscan.io/address/') },
  { id: 'optimism', name: 'Optimism', aliases: ['op', 'op mainnet', 'optimism mainnet', '10'], family: 'evm', explorer: 'Optimism Etherscan', tx: at('https://optimistic.etherscan.io/tx/') , address: at('https://optimistic.etherscan.io/address/') },
  { id: 'polygon', name: 'Polygon', aliases: ['matic', 'pol', 'polygon pos', 'polygon mainnet', '137'], family: 'evm', explorer: 'PolygonScan', tx: at('https://polygonscan.com/tx/') , address: at('https://polygonscan.com/address/') },
  { id: 'bsc', name: 'BNB Chain', aliases: ['bnb', 'bnb smart chain', 'binance smart chain', 'bep20', '56'], family: 'evm', explorer: 'BscScan', tx: at('https://bscscan.com/tx/') , address: at('https://bscscan.com/address/') },
  { id: 'avalanche', name: 'Avalanche', aliases: ['avax', 'avalanche c-chain', 'avalanche c chain', 'c-chain', '43114'], family: 'evm', explorer: 'Snowtrace', tx: at('https://snowtrace.io/tx/') , address: at('https://snowtrace.io/address/') },
  { id: 'linea', name: 'Linea', aliases: ['linea mainnet', '59144'], family: 'evm', explorer: 'LineaScan', tx: at('https://lineascan.build/tx/') , address: at('https://lineascan.build/address/') },
  { id: 'scroll', name: 'Scroll', aliases: ['scroll mainnet', '534352'], family: 'evm', explorer: 'ScrollScan', tx: at('https://scrollscan.com/tx/') , address: at('https://scrollscan.com/address/') },
  { id: 'blast', name: 'Blast', aliases: ['blast mainnet', '81457'], family: 'evm', explorer: 'BlastScan', tx: at('https://blastscan.io/tx/') , address: at('https://blastscan.io/address/') },
  { id: 'gnosis', name: 'Gnosis', aliases: ['gnosis chain', 'xdai', '100'], family: 'evm', explorer: 'GnosisScan', tx: at('https://gnosisscan.io/tx/') , address: at('https://gnosisscan.io/address/') },
  { id: 'celo', name: 'Celo', aliases: ['celo mainnet', '42220'], family: 'evm', explorer: 'CeloScan', tx: at('https://celoscan.io/tx/') , address: at('https://celoscan.io/address/') },
  { id: 'zksync', name: 'zkSync Era', aliases: ['zksync era', 'zk sync', '324'], family: 'evm', explorer: 'zkSync Explorer', tx: at('https://explorer.zksync.io/tx/') , address: at('https://explorer.zksync.io/address/') },
  { id: 'solana', name: 'Solana', aliases: ['sol', 'solana mainnet', 'spl'], family: 'solana', explorer: 'Solscan', tx: at('https://solscan.io/tx/') , address: at('https://solscan.io/account/') },
  { id: 'bitcoin', name: 'Bitcoin', aliases: ['btc', 'bitcoin mainnet'], family: 'hex64', explorer: 'mempool.space', tx: at('https://mempool.space/tx/') , address: at('https://mempool.space/address/') },
  { id: 'litecoin', name: 'Litecoin', aliases: ['ltc'], family: 'hex64', explorer: 'Litecoin Space', tx: at('https://litecoinspace.org/tx/') , address: at('https://litecoinspace.org/address/') },
  { id: 'dogecoin', name: 'Dogecoin', aliases: ['doge'], family: 'hex64', explorer: 'Blockchair', tx: at('https://blockchair.com/dogecoin/transaction/') , address: at('https://blockchair.com/dogecoin/address/') },
  { id: 'tron', name: 'Tron', aliases: ['trx', 'trc20', 'tron mainnet'], family: 'hex64', explorer: 'Tronscan', tx: at('https://tronscan.org/#/transaction/') , address: at('https://tronscan.org/#/address/') },
  { id: 'sui', name: 'Sui', aliases: ['sui mainnet'], family: 'base58', explorer: 'Suiscan', tx: at('https://suiscan.xyz/mainnet/tx/') , address: at('https://suiscan.xyz/mainnet/account/') },
  { id: 'aptos', name: 'Aptos', aliases: ['apt', 'aptos mainnet'], family: 'evm', explorer: 'Aptos Explorer', tx: (hash) => `https://explorer.aptoslabs.com/txn/${hash}?network=mainnet` , address: (address) => `https://explorer.aptoslabs.com/account/${address}?network=mainnet` },
  { id: 'near', name: 'NEAR', aliases: ['near protocol', 'near mainnet'], family: 'base58', explorer: 'NearBlocks', tx: at('https://nearblocks.io/txns/') , address: at('https://nearblocks.io/address/') },
  { id: 'stellar', name: 'Stellar', aliases: ['xlm', 'stellar mainnet'], family: 'hex64', explorer: 'StellarExpert', tx: at('https://stellar.expert/explorer/public/tx/') , address: at('https://stellar.expert/explorer/public/account/') },
  { id: 'xrp', name: 'XRP Ledger', aliases: ['xrpl', 'ripple', 'xrp ledger'], family: 'hex64', explorer: 'XRPScan', tx: at('https://xrpscan.com/tx/') , address: at('https://xrpscan.com/account/') },
];

const squash = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

const BY_ID = new Map(NETWORKS.map((n) => [n.id, n]));
const BY_NAME = new Map<string, string>();
for (const n of NETWORKS) for (const key of [n.id, n.name, ...n.aliases]) BY_NAME.set(squash(key), n.id);

/** The networks a picker can offer, in the order they are listed above. */
export const ONCHAIN_NETWORKS: { id: string; name: string }[] = NETWORKS.map((n) => ({ id: n.id, name: n.name }));

/** The canonical id for whatever an export or a person called the network ("ETH", "Arbitrum One", "eip155:8453"), or null. */
export function normalizeNetwork(text: string | null | undefined): string | null {
  if (!text) return null;
  const key = squash(text.trim().replace(/^eip155:/i, ''));
  if (!key) return null;
  const direct = BY_NAME.get(key);
  if (direct) return direct;
  // "Polygon network", "Base chain", "Solana mainnet-beta"
  const trimmed = key.replace(/(mainnetbeta|mainnet|network|blockchain|chain)$/, '');
  return (trimmed && BY_NAME.get(trimmed)) || null;
}

/** Whether a hash is one unbroken token of a believable length: the bar for storing it at all. */
export function isSaneHash(hash: string): boolean {
  return SANE_HASH.test(hash);
}

/**
 * Everything worth showing for a network and/or a hash. A link is made only when the hash has the shape
 * the network's transactions have; a hash shaped like an EVM one with no network to go by links to
 * Blockscan, which searches every EVM chain.
 */
export function onchainRef(input: { network?: string | null; hash?: string | null } | null | undefined): OnchainRef | null {
  const hash = input?.hash?.trim() || null;
  const typed = input?.network?.trim() || null;
  if (!hash && !typed) return null;

  let def = BY_ID.get(normalizeNetwork(typed) ?? '') ?? null;
  // a base58 signature this long is Solana's and nothing else's
  if (!def && !typed && hash && HASH.solana.test(hash)) def = BY_ID.get('solana')!;

  if (def) {
    const linked = hash !== null && HASH[def.family].test(hash);
    return {
      network: def.id,
      networkName: def.name,
      hash,
      explorerUrl: linked ? def.tx(encodeURIComponent(hash!)) : null,
      explorerName: linked ? def.explorer : null,
    };
  }
  const evm = hash !== null && HASH.evm.test(hash);
  return {
    network: typed,
    networkName: typed,
    hash,
    explorerUrl: evm ? `https://blockscan.com/tx/${encodeURIComponent(hash!)}` : null,
    explorerName: evm ? 'Blockscan' : null,
  };
}

/** The shape an address takes, by the family of its chain's hashes; a link is made only from an address that fits. */
const ADDRESS: Partial<Record<HashFamily, RegExp>> = {
  evm: /^0x[0-9a-fA-F]{40}$/,
  solana: new RegExp(`^[${BASE58}]{32,44}$`),
};
const SANE_ADDRESS = /^[A-Za-z0-9_\-.:]{2,128}$/;

/** The block explorer's page for an address on a network, or null when the network is unknown or the address does not fit it. */
export function addressExplorer(network: string | null | undefined, address: string | null | undefined): { url: string; name: string } | null {
  const def = BY_ID.get(normalizeNetwork(network) ?? '');
  const value = address?.trim();
  if (!def || !value) return null;
  const shape = ADDRESS[def.id === 'aptos' ? 'other' : def.family] ?? SANE_ADDRESS;
  if (!shape.test(value)) return null;
  return { url: def.address(encodeURIComponent(value)), name: def.explorer };
}

/** Words in a bank description that name an EVM chain plainly enough to trust. "Base" and "OP" alone do not. */
const EVM_HINTS: [RegExp, string][] = [
  [/\b(ethereum|etherscan)\b/i, 'ethereum'],
  [/\b(basescan|base (mainnet|network|chain)|on base)\b/i, 'base'],
  [/\b(arbitrum|arbiscan)\b/i, 'arbitrum'],
  [/\boptimism\b/i, 'optimism'],
  [/\b(polygon|polygonscan)\b/i, 'polygon'],
  [/\b(bsc|bscscan|bnb chain|binance smart chain)\b/i, 'bsc'],
  [/\b(avalanche|snowtrace)\b/i, 'avalanche'],
  [/\b(linea|lineascan)\b/i, 'linea'],
  [/\bzksync\b/i, 'zksync'],
];

const EVM_IN_TEXT = /(?<![0-9a-zA-Z])0x[0-9a-fA-F]{64}(?![0-9a-zA-Z])/;
const SOLANA_IN_TEXT = new RegExp(`(?<![0-9A-Za-z])[${BASE58}]{86,88}(?![0-9A-Za-z])`);
const HEX64_IN_TEXT = /(?<![0-9a-zA-Z])[0-9a-fA-F]{64}(?![0-9a-zA-Z])/;

/**
 * Find a transaction hash in free text such as a bank's description. Deliberately cautious: an EVM hash
 * (0x and 64 hex digits), a Solana signature, or 64 bare hex digits only beside the word bitcoin.
 */
export function detectOnchain(text: string | null | undefined): { network: string | null; hash: string } | null {
  if (!text) return null;
  const evm = EVM_IN_TEXT.exec(text);
  if (evm) {
    const hint = EVM_HINTS.find(([pattern]) => pattern.test(text));
    return { network: hint ? hint[1] : null, hash: evm[0] };
  }
  const sol = SOLANA_IN_TEXT.exec(text);
  // real signatures mix cases and digits; a long run of one kind is something else
  if (sol && /[0-9]/.test(sol[0]) && /[a-z]/.test(sol[0]) && /[A-Z]/.test(sol[0])) return { network: 'solana', hash: sol[0] };
  if (/\b(bitcoin|btc)\b/i.test(text)) {
    const btc = HEX64_IN_TEXT.exec(text);
    if (btc) return { network: 'bitcoin', hash: btc[0] };
  }
  return null;
}
