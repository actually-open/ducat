import { describe, expect, it } from 'vitest';
import { addressExplorer, detectOnchain, normalizeNetwork, ONCHAIN_NETWORKS, onchainRef } from '../src/onchain';

const EVM = `0x${'ab12'.repeat(16)}`;
const BTC = 'f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16';
const SOL = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';

describe('networks', () => {
  it('knows a network by its id, its name and what exports call it', () => {
    expect(normalizeNetwork('ethereum')).toBe('ethereum');
    expect(normalizeNetwork(' ETH ')).toBe('ethereum');
    expect(normalizeNetwork('Mainnet')).toBe('ethereum');
    expect(normalizeNetwork('Arbitrum One')).toBe('arbitrum');
    expect(normalizeNetwork('OP Mainnet')).toBe('optimism');
    expect(normalizeNetwork('MATIC')).toBe('polygon');
    expect(normalizeNetwork('Binance Smart Chain')).toBe('bsc');
    expect(normalizeNetwork('BNB Chain')).toBe('bsc');
    expect(normalizeNetwork('Avalanche C-Chain')).toBe('avalanche');
    expect(normalizeNetwork('sol')).toBe('solana');
    expect(normalizeNetwork('Solana Mainnet-Beta')).toBe('solana');
    expect(normalizeNetwork('BTC')).toBe('bitcoin');
    expect(normalizeNetwork('TRX')).toBe('tron');
    expect(normalizeNetwork('eip155:8453')).toBe('base');
    expect(normalizeNetwork('Base network')).toBe('base');
    expect(normalizeNetwork('Dogechain Prime')).toBeNull();
    expect(normalizeNetwork('')).toBeNull();
    expect(normalizeNetwork(null)).toBeNull();
  });

  it('lists every network once for a picker', () => {
    const ids = ONCHAIN_NETWORKS.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(['ethereum', 'base', 'arbitrum', 'solana', 'bitcoin', 'tron']));
  });
});

describe('explorer links', () => {
  it('links a hash to its network\'s explorer', () => {
    expect(onchainRef({ network: 'eth', hash: EVM })).toEqual({
      network: 'ethereum',
      networkName: 'Ethereum',
      hash: EVM,
      explorerUrl: `https://etherscan.io/tx/${EVM}`,
      explorerName: 'Etherscan',
    });
    expect(onchainRef({ network: 'Base', hash: ` ${EVM} ` })!.explorerUrl).toBe(`https://basescan.org/tx/${EVM}`);
    expect(onchainRef({ network: 'arbitrum one', hash: EVM })!.explorerUrl).toBe(`https://arbiscan.io/tx/${EVM}`);
    expect(onchainRef({ network: 'optimism', hash: EVM })!.explorerUrl).toBe(`https://optimistic.etherscan.io/tx/${EVM}`);
    expect(onchainRef({ network: 'polygon', hash: EVM })!.explorerUrl).toBe(`https://polygonscan.com/tx/${EVM}`);
    expect(onchainRef({ network: 'solana', hash: SOL })!.explorerUrl).toBe(`https://solscan.io/tx/${SOL}`);
    expect(onchainRef({ network: 'btc', hash: BTC })!.explorerUrl).toBe(`https://mempool.space/tx/${BTC}`);
    expect(onchainRef({ network: 'tron', hash: BTC })!.explorerUrl).toBe(`https://tronscan.org/#/transaction/${BTC}`);
    expect(onchainRef({ network: 'aptos', hash: EVM })!.explorerUrl).toBe(`https://explorer.aptoslabs.com/txn/${EVM}?network=mainnet`);
  });

  it('makes no link from a hash that does not fit the network', () => {
    // an EVM hash on Bitcoin, a Bitcoin txid on Ethereum, a hash cut short
    for (const [network, hash] of [['bitcoin', EVM], ['ethereum', BTC], ['ethereum', EVM.slice(0, 40)], ['solana', EVM]] as const) {
      const ref = onchainRef({ network, hash })!;
      expect(ref.network).toBe(network);
      expect(ref.hash).toBe(hash);
      expect(ref.explorerUrl).toBeNull();
      expect(ref.explorerName).toBeNull();
    }
  });

  it('keeps a network alone, and a hash alone', () => {
    expect(onchainRef({ network: 'Solana' })).toEqual({ network: 'solana', networkName: 'Solana', hash: null, explorerUrl: null, explorerName: null });
    expect(onchainRef({ hash: BTC })).toEqual({ network: null, networkName: null, hash: BTC, explorerUrl: null, explorerName: null });
    expect(onchainRef({})).toBeNull();
    expect(onchainRef({ network: '  ', hash: '' })).toBeNull();
    expect(onchainRef(null)).toBeNull();
  });

  it('sends an EVM hash with no known network to Blockscan, which searches them all', () => {
    expect(onchainRef({ hash: EVM })).toEqual({
      network: null,
      networkName: null,
      hash: EVM,
      explorerUrl: `https://blockscan.com/tx/${EVM}`,
      explorerName: 'Blockscan',
    });
    const unknown = onchainRef({ network: 'Dogechain Prime', hash: EVM })!;
    expect(unknown.network).toBe('Dogechain Prime');
    expect(unknown.networkName).toBe('Dogechain Prime');
    expect(unknown.explorerName).toBe('Blockscan');
    // an unknown network and a hash that is not EVM-shaped: nothing to link to
    expect(onchainRef({ network: 'Dogechain Prime', hash: BTC })!.explorerUrl).toBeNull();
  });

  it('takes a lone Solana signature for what it is', () => {
    expect(onchainRef({ hash: SOL })!.explorerUrl).toBe(`https://solscan.io/tx/${SOL}`);
  });

  it('never lets a hash break out of the link', () => {
    const odd = 'abc/def:ghi+jkl=mnopqrstuv';
    expect(onchainRef({ network: 'xrp', hash: odd })!.explorerUrl).toBeNull();
    expect(onchainRef({ network: 'near', hash: 'a/../../b?x=1#frag-and-more-padding-here' })!.explorerUrl).toBeNull();
  });
});

describe('address links', () => {
  it('links a wallet address to its chain\'s explorer, and only an address that fits the chain', () => {
    const evm = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
    const sol = '6Ze9BMxkzyzG1YRQvxM6pdbu8E3NVuTNsW2kR3VnoNCq';
    expect(addressExplorer('ethereum', evm)).toEqual({ url: `https://etherscan.io/address/${evm}`, name: 'Etherscan' });
    expect(addressExplorer('base', evm)).toEqual({ url: `https://basescan.org/address/${evm}`, name: 'BaseScan' });
    expect(addressExplorer('hyperevm', evm)!.url).toBe(`https://hyperevmscan.io/address/${evm}`);
    expect(addressExplorer('solana', sol)).toEqual({ url: `https://solscan.io/account/${sol}`, name: 'Solscan' });
    expect(addressExplorer('solana', evm)).toBeNull();
    expect(addressExplorer('ethereum', sol)).toBeNull();
    expect(addressExplorer('nowhere', evm)).toBeNull();
    expect(addressExplorer('ethereum', '')).toBeNull();
  });
});

describe('finding a hash in a description', () => {
  it('finds an EVM hash, and the chain when the text names one', () => {
    expect(detectOnchain(`USDC payout ${EVM}`)).toEqual({ network: null, hash: EVM });
    expect(detectOnchain(`Withdrawal on Base tx ${EVM} done`)).toEqual({ network: 'base', hash: EVM });
    expect(detectOnchain(`Arbitrum bridge ${EVM}`)).toEqual({ network: 'arbitrum', hash: EVM });
  });

  it('finds a Solana signature', () => {
    expect(detectOnchain(`SOL transfer ${SOL}`)).toEqual({ network: 'solana', hash: SOL });
  });

  it('takes 64 bare hex digits for Bitcoin only when the text says so', () => {
    expect(detectOnchain(`Wire ref ${BTC}`)).toBeNull();
    expect(detectOnchain(`BTC withdrawal ${BTC}`)).toEqual({ network: 'bitcoin', hash: BTC });
  });

  it('leaves ordinary descriptions alone', () => {
    expect(detectOnchain('STRIPE; TRANSFER; ACCRUE FINANCE INC')).toBeNull();
    expect(detectOnchain('Payment 0x1234 to vendor')).toBeNull();
    // an address is not a transaction
    expect(detectOnchain('Sent to 0x52908400098527886E0F7030069857D2E4169EE7')).toBeNull();
    // part of something longer
    expect(detectOnchain(`${EVM}ff`)).toBeNull();
    expect(detectOnchain('')).toBeNull();
    expect(detectOnchain(null)).toBeNull();
  });
});
