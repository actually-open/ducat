import { formatDate, formatMoney } from '@florin/shared';
import type { AccountType, RuleConditions, Scope } from '@florin/shared';

export { formatDate, formatMoney };

/** A calendar day: 'Dec 8' or 'Dec 8, 2025'. */
export const day = (iso: string | null | undefined): string => (iso ? formatDate(iso) : '—');

/** A calendar day, always with its year: 'Dec 8, 2026'. */
export function fullDay(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * A transaction's date in full, with the time where the bank gave one: 'Sunday, December 13, 2026 at 2:25:07 PM PST'.
 * A moment at exactly midnight UTC is a bank that only knows the day, so no time is shown for it.
 */
export function exactWhen(date: string, occurredAt?: string | null): string {
  const at = occurredAt ? new Date(occurredAt) : null;
  if (at && !Number.isNaN(at.getTime()) && at.getTime() % 86_400_000 !== 0) {
    const on = at.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    return `${on} at ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })}`;
  }
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** A moment in the viewer's time zone: 'Dec 8 at 2:25 PM'. */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${date} at ${time}`;
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '—';
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return dateTime(iso).split(' at ')[0] ?? '';
}

/** '2026-11' to 'November 2026' (or 'Nov 2026' when short). */
export function monthLabel(month: string, short = false): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1)).toLocaleDateString('en-US', {
    month: short ? 'short' : 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const percent = (fraction: number | null | undefined): string =>
  fraction == null ? '—' : `${Math.round(fraction * 100)}%`;

/** Minor units to a plain decimal for CSV and for editing: 123456 -> '1234.56'. */
export const decimal = (minor: number): string => (minor / 100).toFixed(2);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const ACCOUNT_TYPE_ORDER: AccountType[] = [
  'asset',
  'liability',
  'equity',
  'income',
  'cogs',
  'expense',
  'other_income',
  'other_expense',
];

export const ACCOUNT_TYPE_LABEL: Record<AccountType, string> = {
  asset: 'Assets',
  liability: 'Liabilities',
  equity: 'Equity',
  income: 'Income',
  cogs: 'Cost of goods sold',
  expense: 'Operating expenses',
  other_income: 'Other income',
  other_expense: 'Other expenses',
};

export const ACCOUNT_TYPE_SINGULAR: Record<AccountType, string> = {
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  cogs: 'Cost of goods sold',
  expense: 'Expense',
  other_income: 'Other income',
  other_expense: 'Other expense',
};

const CHANNELS: Record<string, string> = {
  web: 'Web app',
  mobile: 'Mobile app',
  mcp: 'Claude (MCP)',
  imessage: 'iMessage',
  telegram: 'Telegram',
  api: 'API',
  system: 'Automation',
};
export const channelLabel = (channel: string): string => CHANNELS[channel] ?? humanize(channel);

const ACTOR_KINDS: Record<string, string> = { user: 'Person', agent: 'AI agent', rule: 'Rule', system: 'System' };
export const actorKindLabel = (kind: string): string => ACTOR_KINDS[kind] ?? humanize(kind);

const SOURCE_TYPES: Record<string, string> = {
  manual: 'Manual entry',
  bank: 'Bank transaction',
  import: 'Import',
  proposal: 'Approved proposal',
  reversal: 'Reversal',
  opening: 'Opening balance',
  system: 'System',
  amortization: 'Amortization',
};
export const sourceTypeLabel = (type: string): string => SOURCE_TYPES[type] ?? humanize(type);

const TXN_STATUS: Record<string, string> = {
  pending: 'Pending at the bank',
  needs_review: 'Needs review',
  proposed: 'Proposed',
  posted: 'Posted',
  excluded: 'Excluded',
};
export const txnStatusLabel = (status: string): string => TXN_STATUS[status] ?? humanize(status);

const METHODS: Record<string, string> = { rule: 'Rule', history: 'History', merchant: 'Common vendor', model: 'Claude', transfer: 'Transfer' };
export const methodLabel = (method: string): string => METHODS[method] ?? humanize(method);

const PROPOSAL_KINDS: Record<string, string> = {
  categorize: 'Categorize a transaction',
  journal_entry: 'Journal entry',
  recategorize: 'Recategorize',
  transfer: 'Match a transfer',
  rule: 'New rule',
  account_change: 'Chart of accounts change',
  reverse: 'Reverse an entry',
  amortize: 'Spread a payment over months',
  unamortize: 'Stop spreading a payment',
};
export const proposalKindLabel = (kind: string): string => PROPOSAL_KINDS[kind] ?? humanize(kind);

const KINDS: Record<string, string> = {
  checking: 'Checking',
  savings: 'Savings',
  credit_card: 'Credit card',
  processor: 'Payment processor',
  other: 'Other',
  wallet: 'Crypto wallet',
};
export const sourceKindLabel = (kind: string): string => KINDS[kind] ?? humanize(kind);

export const SCOPE_LABEL: Record<Scope, string> = {
  'ledger:read': 'Read',
  'ledger:propose': 'Propose',
  'ledger:post': 'Post',
};
export const scopeLabel = (scope: string): string => SCOPE_LABEL[scope as Scope] ?? scope;

const AUDIT_ACTIONS: Record<string, string> = {
  'entry.posted': 'Posted an entry',
  'entry.reversed': 'Reversed an entry',
  'account.created': 'Added an account',
  'account.updated': 'Changed an account',
  'connection.created': 'Connected a source',
  'connection.disconnected': 'Disconnected a source',
  'import.csv': 'Imported a CSV',
  'proposal.created': 'Opened a proposal',
  'proposal.approved': 'Approved a proposal',
  'proposal.rejected': 'Rejected a proposal',
  'proposal.updated': 'Updated a proposal',
  'rule.created': 'Created a rule',
  'rule.updated': 'Changed a rule',
  'rule.deleted': 'Deleted a rule',
  'transaction.excluded': 'Excluded a transaction',
  'transaction.restored': 'Restored a transaction',
  'transaction.onchain_set': 'Set a transaction’s network or hash',
  'transaction.onchain_cleared': 'Removed a transaction’s network and hash',
  'token.created': 'Created an access token',
  'token.revoked': 'Revoked an access token',
  'oauth.granted': 'Connected an app',
  'messaging.link_started': 'Started linking a phone',
  'messaging.link_revoked': 'Unlinked a phone',
  'period.open': 'Reopened a month',
  'period.soft_closed': 'Soft-closed a month',
  'period.locked': 'Closed the books',
  'period.reopened': 'Reopened a month',
  'categorizer.model_failed': 'The categorizer could not reach the model',
  'company.updated': 'Changed company settings',
  'books.restored': 'Put the books back to an earlier version',
  'wallet.deleted': 'Deleted a crypto wallet',
  'change.undone': 'Undid a change',
  'save_point.created': 'Named a save point',
  'change_set.proposed': 'Proposed a change set',
  'tax.details_changed': 'Changed the company’s tax details',
  'tax.answers_changed': 'Answered tax questions',
  'tax.ein_changed': 'Changed the EIN',
  'tax.id_viewed': 'Looked at a full tax ID',
  'tax.owner_added': 'Added an owner to the tax details',
  'tax.owner_changed': 'Changed an owner in the tax details',
  'tax.owner_removed': 'Removed an owner from the tax details',
  'tax.preparer_chosen': 'Chose the tax professional',
  'tax.preparer_removed': 'Removed the tax professional',
  'tax.return_confirmed': 'Confirmed a tax return',
  'tax.accounts_mapped': 'Placed accounts on the tax return',
  'tax.mapping_proposed': 'Suggested a tax return line',
  'tax.adjustment_proposed': 'Suggested a tax adjustment',
  'tax.adjustment_approved': 'Approved a tax adjustment',
  'tax.adjustment_declined': 'Declined a tax adjustment',
  'tax.package_prepared': 'Prepared a tax package',
  'tax.package_reviewed': 'Approved a tax package as its professional',
  'tax.package_signed': 'Signed a tax package',
  'tax.package_downloaded': 'Downloaded a tax package',
  'tax.return_extension': 'Recorded a tax extension',
  'tax.return_filed': 'Recorded a tax filing',
  'tax.return_accepted': 'Recorded that a tax return was accepted',
  'tax.return_rejected': 'Recorded that a tax return was rejected',
  'tax.return_paid': 'Recorded a tax payment',
  'tax.document_added': 'Added a tax document',
  'tax.document_viewed': 'Opened a tax document',
  'tax.document_removed': 'Removed a tax document',
};
/** Who did it. Entries posted before the crypto ledger had this name carry its source's, and cannot be changed. */
export const actorName = (label: string): string => (label === 'Awaken ledger' ? 'Crypto ledger' : label);
export const auditActionLabel = (action: string): string => AUDIT_ACTIONS[action] ?? humanize(action.replace(/\./g, ' '));

export function humanize(text: string): string {
  const spaced = text.replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A rule's conditions as one readable line. */
export function describeConditions(c: RuleConditions, currency: string, accountName?: string): string {
  const parts: string[] = [];
  if (c.textContains) parts.push(`text contains “${c.textContains}”`);
  if (c.direction) parts.push(c.direction === 'in' ? 'money in' : 'money out');
  if (c.amountMin != null && c.amountMax != null) {
    parts.push(`${formatMoney(c.amountMin, currency)} to ${formatMoney(c.amountMax, currency)}`);
  } else if (c.amountMin != null) parts.push(`at least ${formatMoney(c.amountMin, currency)}`);
  else if (c.amountMax != null) parts.push(`at most ${formatMoney(c.amountMax, currency)}`);
  if (c.sourceAccountId) parts.push(`in ${accountName ?? 'one account'}`);
  if (parts.length === 0) return 'Matches every transaction';
  const line = parts.join(', ');
  return line.charAt(0).toUpperCase() + line.slice(1);
}

export const initials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('') || '?';

/**
 * A bank account's name and the last digits of its number, apart. Some names carry the digits twice
 * ("Mercury Checking ••5575 ••5575"); they are given once.
 */
export function splitAccountName(name: string): { base: string; mask: string | null } {
  const found = /^(.*?)((?:\s*••\s?\d{2,6})+)\s*$/.exec(name);
  if (!found || !found[1]!.trim()) return { base: name, mask: null };
  const masks = found[2]!.match(/••\s?\d{2,6}/g) ?? [];
  return { base: found[1]!.trim(), mask: masks[masks.length - 1] ?? null };
}
