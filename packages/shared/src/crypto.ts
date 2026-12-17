import type { SourceTransaction } from './types';

type Txn = Pick<SourceTransaction, 'merchantName' | 'description'> & Partial<Pick<SourceTransaction, 'quickBooksPayee' | 'crypto'>>;

/** What a transaction is called in a list: whoever it was with, what the wallet's explorer calls it, or the bank's words. */
export const transactionTitle = (t: Txn): string =>
  t.quickBooksPayee?.trim() || t.crypto?.title || t.merchantName?.trim() || t.description;

/** The tokens a crypto transaction moved, as one line: "−5 USDC | +4.935789 USDC". Null when there is nothing to say. */
export function cryptoMoves(t: Pick<SourceTransaction, 'crypto'>, most = 4): string | null {
  const moves = t.crypto?.moves ?? [];
  if (!moves.length) return null;
  const shown = moves.slice(0, most).map((m) => `${m.amount < 0 ? '−' : '+'}${Math.abs(m.amount).toLocaleString('en-US', { maximumFractionDigits: 6, maximumSignificantDigits: Math.abs(m.amount) < 1 ? 4 : undefined })} ${m.symbol}`);
  return [...shown, ...(moves.length > most ? [`${moves.length - most} more`] : [])].join(' | ');
}

/** True for one that moved money between two of the company's own wallets: neither earned nor spent. */
export const betweenWallets = (t: Pick<SourceTransaction, 'crypto'>): boolean => {
  const wallets = t.crypto?.wallets ?? [];
  return wallets.some((w) => w.sent) && wallets.some((w) => !w.sent);
};

/** The account a transaction is in, or for one between wallets, the way it went: "Solana wallet → Base wallet". */
export function transactionAccount(t: Pick<SourceTransaction, 'crypto' | 'sourceAccountName'>): string {
  if (!betweenWallets(t)) return t.sourceAccountName;
  const names = (sent: boolean) => t.crypto!.wallets.filter((w) => w.sent === sent).map((w) => w.name).join(', ');
  return `${names(true)} → ${names(false)}`;
}

/** The blockchains a transaction was on, by network id, each once. */
export const transactionNetworks = (t: Pick<SourceTransaction, 'crypto' | 'onchain'>): string[] => {
  const networks = [...new Set((t.crypto?.wallets ?? []).map((w) => w.network).filter((n): n is string => !!n))];
  return networks.length ? networks : t.onchain?.network ? [t.onchain.network] : [];
};
