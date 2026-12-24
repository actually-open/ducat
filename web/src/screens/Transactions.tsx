import type React from 'react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { betweenWallets, cryptoMoves, parseMoney, transactionAccount, transactionNetworks, transactionTitle as title } from '@florin/shared';
import type { AccountType, AmortizationMonth, AmortizationSchedule, CategorizeBody, OnchainRef, RuleOffer, SimilarWaiting, SourceTransaction, TransferCandidate } from '@florin/shared';
import { errorMessage } from '../lib/api';
import { CHAIN_LOGO } from '../lib/chainLogos';
import { isIsoDay } from '../lib/dates';
import { day, decimal, exactWhen, methodLabel, percent, plural, sourceKindLabel, splitAccountName, txnStatusLabel } from '../lib/format';
import { useAction, useDocumentTitle, useHotkeys, useQuery, useQueryParams } from '../lib/hooks';
import { q as queries, useWarmQuery } from '../lib/queries';
import { useCompany } from '../state/company';
import { AccountPicker } from '../ui/AccountPicker';
import { CategoryPicker } from '../shell/AddAccount';
import { ReviewGroups } from './ReviewGroups';
import { CryptoBreakdown, TokenFlow } from './CryptoLedger';
import { TrackingSelect, useTracking } from '../lib/tracking';
import { Icon } from '../ui/Icon';
import { Drawer, Tip, useConfirm, useToast } from '../ui/overlay';
import {
  Badge,
  BigMoney,
  Button,
  Card,
  Checkbox,
  ConfidenceMeter,
  CopyButton,
  cx,
  DebouncedSearch,
  EmptyState,
  ErrorState,
  Facts,
  Field,
  FormError,
  IconButton,
  Input,
  Kbd,
  Money,
  Notice,
  PageHeader,
  Pagination,
  Segmented,
  Select,
  SkeletonRows,
  Tabs,
} from '../ui/primitives';

type Tab = 'review' | 'proposed' | 'posted' | 'excluded' | 'all';
const TAB_STATUS: Record<Tab, string | undefined> = {
  review: 'needs_review',
  proposed: 'proposed',
  posted: 'posted',
  excluded: 'excluded',
  all: undefined,
};
const PAGE = 50;
/** A transaction one category can be given to at once: waiting, proposed, or posted (recategorized). */
/** Why a payout that has left its account and not yet reached the bank asks nothing of anyone. */
const IN_TRANSIT_NOTE =
  'This is money moving between your own accounts, and the other side has not arrived yet. It is recorded as a transfer when it does. Nothing to do.';
const categorizable = (t: SourceTransaction) => t.status === 'needs_review' || t.status === 'proposed' || t.status === 'posted';
/** How many suggested transfers show before "Show all". */
const TRANSFERS_SHOWN = 3;
const isTab = (value: string | null): value is Tab => !!value && value in TAB_STATUS;

/** Spending is usually an expense and money in is usually income, so the picker lists those first. */
const SPENDING: AccountType[] = ['expense', 'cogs', 'other_expense'];
const RECEIPTS: AccountType[] = ['income', 'other_income'];
const leadTypes = (amount: number): AccountType[] => (amount < 0 ? SPENDING : RECEIPTS);

/** The marks of the blockchains a transaction was on. */
const chainMarks = (t: SourceTransaction): string[] => transactionNetworks(t).map((n) => CHAIN_LOGO[n]).filter((url): url is string => !!url);

/** Two blockchains' marks, one over the other, for a transaction that crossed from one to the other. */
function ChainPair({ marks, className }: { marks: string[]; className?: string }) {
  return (
    <span className={cx('chain-pair', className)} aria-hidden="true">
      {marks.slice(0, 2).map((url) => (
        <img key={url} src={url} alt="" />
      ))}
    </span>
  );
}

/** What the row says under its title: the tokens that moved, or the bank's words where the title is something else. */
const subtitle = (t: SourceTransaction): string | null => cryptoMoves(t) ?? (t.description.toLowerCase() !== title(t).toLowerCase() ? t.description : null);

const pairKey = (c: TransferCandidate): string => `${c.out.id}:${c.in.id}`;

/** One or two letters to stand for whoever the transaction was with, and a colour that stays the same for them. */
function avatarOf(name: string): { letters: string; hue: number } {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  const letters = ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '?';
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return { letters, hue: hash % 360 };
}

/**
 * Whoever the transaction was with: their logo when the bank sent one or their website is known, their
 * initials otherwise, and the initials again if the logo will not load.
 */
/** Raised when the logos kept in the repository change, so a browser asks again for one it was told was missing. */
const LOGO_VERSION = 5;

/**
 * True for a logo with nothing to see on the white tile it sits on: white artwork, or an empty
 * image. Those showed as a blank white square; the letters say more. A logo from another site
 * cannot be read back (the canvas is tainted), so it counts as fine.
 */
function blankLogo(img: HTMLImageElement): boolean {
  try {
    const size = 16;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return false;
    g.drawImage(img, 0, 0, size, size);
    const px = g.getImageData(0, 0, size, size).data;
    for (let i = 0; i < px.length; i += 4) {
      const alpha = px[i + 3]!;
      if (alpha < 40) continue;
      // anything darker than near-white shows on the tile
      if (Math.min(px[i]!, px[i + 1]!, px[i + 2]!) < 225) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function TxnAvatar({ name, logo, companyId }: { name: string; logo: SourceTransaction['logo']; companyId: string }) {
  const { letters, hue } = avatarOf(name);
  const src = logo?.url ?? (logo?.domain ? `/api/c/${companyId}/logos/${encodeURIComponent(logo.domain)}?v=${LOGO_VERSION}` : null);
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src) {
    return (
      <span className="txn-avatar has-logo" aria-hidden="true">
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(src)}
          onLoad={(e) => {
            // Keep the user's chosen artwork, even when it is very light.
            if (!logo?.url?.startsWith('/api/') && blankLogo(e.currentTarget)) setFailed(src);
          }}
        />
      </span>
    );
  }
  return (
    <span className="txn-avatar" style={{ '--hue': hue } as React.CSSProperties} aria-hidden="true">
      {letters}
    </span>
  );
}

/** A hash short enough for a row: its start and its end. */
const shortHash = (hash: string): string => (hash.length > 18 ? `${hash.slice(0, 8)}…${hash.slice(-6)}` : hash);

/** Where a transaction sits on a chain: a link to the explorer when one can be made, its network and hash otherwise. */
function OnchainLink({ onchain }: { onchain: OnchainRef }) {
  if (!onchain.explorerUrl)
    return (
      <span className="chain-link">
        <span className="chain-dot" aria-hidden="true" />
        {onchain.networkName && <span>{onchain.networkName}</span>}
        {onchain.hash && <span className="chain-hash">{shortHash(onchain.hash)}</span>}
      </span>
    );
  return (
    <a
      className="chain-link"
      href={onchain.explorerUrl}
      target="_blank"
      rel="noreferrer noopener"
      title={[onchain.networkName, onchain.hash].filter(Boolean).join(' · ')}
      onClick={(e) => e.stopPropagation()}
    >
      View in {onchain.explorerName ?? 'explorer'}
      <Icon name="external" size={12} />
    </a>
  );
}

/** An account the way a row names it: the name, then its last digits set quieter. */
function AccountName({ name }: { name: string }) {
  const { base, mask } = splitAccountName(name);
  return (
    <>
      {base}
      {mask && <span className="account-mask"> {mask}</span>}
    </>
  );
}

export function Transactions() {
  const warmQuery = useWarmQuery();
  useDocumentTitle('Transactions');
  const { api, accounts, company, versions, invalidate, canPost, currency, money, path, adjustCounts } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useQueryParams();

  const tab: Tab = isTab(params.get('tab')) ? (params.get('tab') as Tab) : 'posted';
  const q = params.get('q') ?? '';
  const from = isIsoDay(params.get('from')) ? params.get('from')! : '';
  const to = isIsoDay(params.get('to')) ? params.get('to')! : '';
  const account = params.get('account') ?? '';
  // in whole currency units, as a link from the assistant gives it: ?min=10000
  const min = Number(params.get('min')) > 0 ? Number(params.get('min')) : 0;
  const max = Number(params.get('max')) > 0 ? Number(params.get('max')) : 0;
  // what a rule looks for, as the link from its preview gives it
  const contains = params.get('contains') ?? '';
  const dir = params.get('dir');
  const direction = dir === 'in' || dir === 'out' ? dir : undefined;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const openId = params.get('txn');
  const filtered = !!(q || from || to || account || min || max || contains || direction);

  const list = useQuery(
    ...queries.transactions(api, versions, {
      status: TAB_STATUS[tab],
      text: q || undefined,
      from: from || undefined,
      to: to || undefined,
      sourceAccountId: account || undefined,
      ruleText: contains || undefined,
      direction,
      minAmount: min ? Math.round(min * 100) : undefined,
      maxAmount: max ? Math.round(max * 100) : undefined,
      page,
    }),
  );
  const sources = useQuery(...queries.connections(api, versions));
  const transfers = useQuery(...queries.transferCandidates(api, versions), tab === 'review' && canPost);

  const rows = useMemo(() => list.data?.transactions ?? [], [list.data]);
  const total = list.data?.total ?? 0;

  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // every transaction matching the search and filters is chosen, not only the ones on this page
  const [allMatching, setAllMatching] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [categorizing, setCategorizing] = useState(false);
  const tableRef = useRef<HTMLTableSectionElement>(null);

  // a different view starts fresh
  const viewKey = `${tab}|${q}|${from}|${to}|${account}|${min}|${max}|${contains}|${direction}|${page}`;
  useEffect(() => {
    setCursor(0);
    setSelected(new Set());
    setAllMatching(false);
  }, [viewKey]);
  useEffect(() => {
    if (cursor > rows.length - 1) setCursor(Math.max(0, rows.length - 1));
    setSelected((current) => {
      const visible = new Set(rows.map((r) => r.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [rows, cursor]);

  useEffect(() => {
    tableRef.current?.querySelector('tr[data-cursor="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  /**
   * Run a change against some rows: dim them while it runs, then refresh everything that depends on it. A change
   * that moves them to another tab (`movesTo`) takes them off this one at once, before the server answers, and
   * puts them back if it says no.
   */
  const act = useCallback(
    async (ids: string[], fn: () => Promise<string | void>, movesTo?: Tab): Promise<boolean> => {
      setBusy((b) => new Set([...b, ...ids]));
      const before = list.data;
      const leaving = movesTo && tab !== 'all' && tab !== movesTo && before ? before.transactions.filter((t) => ids.includes(t.id)) : [];
      const countKey = (t: Tab) => (t === 'review' ? 'needs_review' : t === 'all' ? null : TAB_STATUS[t]);
      const shift = (sign: 1 | -1) => {
        const from = countKey(tab);
        const to = movesTo ? countKey(movesTo) : null;
        const change: Record<string, number> = {};
        if (from) change[from] = -sign * leaving.length;
        if (to) change[to] = (change[to] ?? 0) + sign * leaving.length;
        adjustCounts(change);
      };
      if (leaving.length && before) {
        list.setData({ ...before, transactions: before.transactions.filter((t) => !ids.includes(t.id)), total: Math.max(0, before.total - leaving.length) });
        shift(1);
      }
      try {
        const message = await fn();
        if (message) toast({ tone: 'success', key: 'txn', title: message });
        invalidate('transactions', 'entries');
        return true;
      } catch (err) {
        if (leaving.length && before) {
          list.setData(before);
          shift(-1);
        }
        toast({ tone: 'error', title: 'That did not go through', body: errorMessage(err) });
        return false;
      } finally {
        setBusy((b) => {
          const next = new Set(b);
          for (const id of ids) next.delete(id);
          return next;
        });
      }
    },
    [invalidate, toast, list, tab, adjustCounts],
  );

  /** Take back a categorization made a moment ago: the entry is reversed and the transaction returns to the inbox. */
  const undo = (entryId: string | null) => {
    if (!entryId) return;
    void act([], async () => {
      await api.reverseEntry(entryId);
      // the suggestions that decision gave its neighbours go back to what they were
      await api.runCategorizer();
      return 'Undone. It is back in the inbox';
    });
  };

  /** Make the rule offered after a decision by hand: it goes to work on what is waiting straight away. */
  const makeRule = (offer: RuleOffer) =>
    void act([], async () => {
      const rule = await api.createRule({ name: offer.name, conditions: offer.conditions, actions: { accountId: offer.accountId } });
      const { posted, suggested } = rule.applied;
      const did = posted ? `, and posted ${plural(posted, 'waiting transaction')}` : suggested ? `, and suggested it for ${plural(suggested, 'waiting transaction')}` : '';
      return `Rule made: ${offer.conditions.textContains} goes to ${offer.accountName} from now on${did}`;
    });

  /** Said after one decision by hand: what else waits from that merchant, the rule that would do it every time, and Undo. */
  const postedToast = (heading: string, entryId: string | null, more: SimilarWaiting | null, rule: RuleOffer | null) => {
    // a correction has no simple way back: Undo is for something just posted from the inbox
    const undoIt = entryId ? { label: 'Undo', onClick: () => undo(entryId) } : undefined;
    const always = rule ? { label: 'Always do this', onClick: () => makeRule(rule) } : undefined;
    const waiting = more ? `${plural(more.ids.length, 'more transaction')} from ${more.merchant} ${more.ids.length === 1 ? 'is' : 'are'} waiting.` : '';
    const ruleSays = rule ? `Make a rule to put ${rule.conditions.textContains} in ${rule.accountName} every time?` : '';
    toast({
      tone: 'success',
      key: 'txn',
      title: heading,
      body: [waiting, ruleSays].filter(Boolean).join(' ') || undefined,
      action: more ? { label: more.ids.length === 1 ? 'Post it too' : `Post all ${more.ids.length}`, onClick: () => void accept(more.ids) } : (always ?? undoIt),
      secondary: more ? (always ?? undoIt) : always ? undoIt : undefined,
      tertiary: more && always ? undoIt : undefined,
    });
  };

  const categorize = (t: SourceTransaction, accountId: string, accountName: string) =>
    act([t.id], async () => {
      // a transaction in a closed month is posted on the first open day
      const postOn = company.closedThrough && t.date <= company.closedThrough ? dayAfter(company.closedThrough) : null;
      const posted = await api.categorize(t.id, { accountId, ...(postOn ? { postOn } : {}) });
      postedToast(`${title(t)} posted to ${accountName}`, posted.entryId!, posted.similar, posted.rule);
    }, 'posted');

  /** Every transaction matching the search and filters, across all pages, that a category can be given to. */
  const fetchAllMatching = async (): Promise<SourceTransaction[]> => {
    const found: SourceTransaction[] = [];
    for (let offset = 0; ; offset += 1000) {
      const batch = await api.transactions({
        status: TAB_STATUS[tab] as never,
        text: q || undefined,
        from: from || undefined,
        to: to || undefined,
        sourceAccountId: account || undefined,
        ruleText: contains || undefined,
        direction,
        minAmount: min ? Math.round(min * 100) : undefined,
        maxAmount: max ? Math.round(max * 100) : undefined,
        limit: 1000,
        offset,
      });
      found.push(...batch.transactions);
      if (batch.transactions.length < 1000 || found.length >= batch.total) break;
    }
    return found.filter(categorizable);
  };

  /** Put the chosen transactions in one category: waiting ones are posted, posted ones recategorized. */
  const categorizeMany = async (targets: SourceTransaction[], accountId: string, accountName: string, everyMatch = false) => {
    if (everyMatch) {
      const ok = await confirm({
        title: `Put all ${plural(total, 'transaction')} in ${accountName}?`,
        body: `Every transaction ${q ? `matching “${q}”` : 'in this view'}${total > rows.length ? ', on every page,' : ''} is booked to ${accountName}. Posted ones are reversed and booked again; one in a closed month is corrected in the first open month.`,
        confirmLabel: 'Recategorize all',
      });
      if (!ok) return;
    }
    await act(
      targets.map((t) => t.id),
      async () => {
        const chosen = everyMatch ? await fetchAllMatching() : targets;
        const ids = chosen.map((t) => t.id);
        const done = { posted: 0, recategorized: 0, skipped: [] as { id: string; reason: string }[], rule: null as RuleOffer | null };
        for (let i = 0; i < ids.length; i += 1000) {
          const result = await api.categorizeMany(ids.slice(i, i + 1000), accountId);
          done.posted += result.posted.length;
          done.recategorized += result.recategorized?.length ?? 0;
          done.skipped.push(...result.skipped);
          done.rule = result.rule ?? null;
        }
        const changed = done.posted + done.recategorized;
        if (done.skipped.length > 0) {
          const already = done.skipped.every((x) => x.reason === 'Already in that category.');
          toast({
            tone: changed ? 'neutral' : already ? 'success' : 'error',
            title: already ? `${plural(done.skipped.length, 'transaction')} already in ${accountName}` : `${plural(done.skipped.length, 'transaction')} skipped`,
            body: already ? undefined : done.skipped.find((x) => x.reason !== 'Already in that category.')?.reason,
          });
        }
        setSelected(new Set());
        setAllMatching(false);
        if (!changed) return undefined;
        if (done.rule && ids.length === 1) {
          postedToast(`${title(chosen[0]!)} ${done.posted ? 'posted' : 'moved'} to ${accountName}`, null, null, done.rule);
          return undefined;
        }
        const parts = [done.posted ? `posted ${plural(done.posted, 'transaction')}` : '', done.recategorized ? `recategorized ${plural(done.recategorized, 'transaction')}` : ''];
        const said = parts.filter(Boolean).join(' and ');
        return `${said.charAt(0).toUpperCase()}${said.slice(1)} to ${accountName}`;
      },
      'posted',
    );
  };

  const accept = (ids: string[]) =>
    act(ids, async () => {
      const result = await api.acceptSuggestions(ids);
      if (result.skipped.length > 0) {
        toast({
          tone: result.accepted.length ? 'neutral' : 'error',
          title: `${plural(result.skipped.length, 'transaction')} skipped`,
          body: result.skipped[0]?.reason,
        });
      }
      setSelected(new Set());
      if (result.accepted.length === 0) return undefined;
      const { entryId, similar: more, rule } = result;
      if (!entryId) return `Posted ${plural(result.accepted.length, 'transaction')}`;
      // one suggestion accepted by hand gets the same offers and the same way back as picking a category
      postedToast(more ? `Posted to ${more.accountName}` : rule ? `Posted to ${rule.accountName}` : 'Posted 1 transaction', entryId, more, rule);
      return undefined;
    }, 'posted');

  const exclude = async (targets: SourceTransaction[]) => {
    if (targets.length === 0) return;
    const ok = await confirm({
      title: targets.length === 1 ? 'Exclude this transaction?' : `Exclude ${targets.length} transactions?`,
      body:
        targets.length === 1
          ? `“${title(targets[0]!)}” for ${money(targets[0]!.amount)} will be left out of the books. You can restore it from the Excluded tab.`
          : 'They will be left out of the books. You can restore them from the Excluded tab.',
      confirmLabel: 'Exclude',
      danger: true,
    });
    if (!ok) return;
    await act(
      targets.map((t) => t.id),
      async () => {
        await Promise.all(targets.map((t) => api.exclude(t.id)));
        setSelected(new Set());
        return targets.length === 1 ? 'Transaction excluded' : `${targets.length} transactions excluded`;
      },
      'excluded',
    );
  };

  const restore = (t: SourceTransaction) =>
    act([t.id], async () => {
      await api.restore(t.id);
      return 'Restored to the review inbox';
    }, 'review');

  const match = (c: TransferCandidate) =>
    act([c.out.id, c.in.id], async () => {
      await api.matchTransfer(c.out.id, c.in.id);
      return `Matched a ${money(Math.abs(c.out.amount))} transfer`;
    });

  const matchAll = (pairs: TransferCandidate[]) =>
    act(
      pairs.flatMap((c) => [c.out.id, c.in.id]),
      async () => {
        let done = 0;
        for (const c of pairs) {
          await api.matchTransfer(c.out.id, c.in.id);
          done++;
        }
        return `Matched ${plural(done, 'transfer')}`;
      },
    );

  const linkCrypto = (ids: [string, string], rowIds: string[]) =>
    act(rowIds, async () => {
      const { link } = await api.linkCrypto(ids);
      setSelected(new Set());
      return `Linked as ${link?.type === 'bridge' ? 'a bridge' : 'a transfer'}. Your books update once the cost basis is recalculated`;
    });

  const runCategorizer = async () => {
    setCategorizing(true);
    try {
      const result = await api.runCategorizer();
      invalidate('transactions', 'entries');
      const waiting = result.queued.length;
      const parts = [
        result.posted.length ? `Posted ${plural(result.posted.length, 'transaction')}.` : '',
        waiting === 0 ? 'Nothing is waiting for review.' : `${result.suggested} of ${waiting} waiting have a suggestion.`,
        // without Claude only rules, past choices and well-known vendors can suggest anything
        !result.modelConfigured && waiting > result.suggested ? `Claude is not connected, so the other ${waiting - result.suggested} need you or a rule.` : '',
      ];
      if (result.modelError) {
        toast({ tone: 'error', key: 'categorizer', title: 'Claude could not categorize these', body: `${parts.filter(Boolean).join(' ')} Claude's error: ${result.modelError}` });
        return;
      }
      toast({
        tone: 'success',
        key: 'categorizer',
        title: result.posted.length ? `Posted ${plural(result.posted.length, 'transaction')}` : 'Suggestions are up to date',
        body: parts.filter(Boolean).slice(result.posted.length ? 1 : 0).join(' '),
      });
    } catch (err) {
      toast({ tone: 'error', title: 'The categorizer could not run', body: errorMessage(err) });
    } finally {
      setCategorizing(false);
    }
  };

  const open = (id: string | null) => setParams({ txn: id }, false);
  const commitSearch = useCallback((value: string) => setParams({ q: value.trim(), page: null }), [setParams]);
  const current = rows[cursor];
  const withSuggestion = (t: SourceTransaction) => t.status === 'needs_review' && !!t.suggestion && (!!t.suggestion.accountId || t.suggestion.method === 'transfer');
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const acceptable = selectedRows.filter(withSuggestion);
  const excludable = selectedRows.filter((r) => r.status === 'needs_review');
  const recategorizable = selectedRows.filter(categorizable);
  // two crypto transactions (a network fee is a row of the one that paid it) can be the two sides of one move
  const cryptoIds = [...new Set(selectedRows.map((r) => r.cryptoTransactionId))];
  const linkable = cryptoIds.length === 2 && cryptoIds.every((id) => id) ? (cryptoIds as [string, string]) : null;
  const selectable = tab !== 'excluded' && canPost;
  const pageSelected = rows.length > 0 && selected.size === rows.length;
  const everyMatch = allMatching && pageSelected;

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  useHotkeys({
    j: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    ArrowDown: () => setCursor((c) => Math.min(rows.length - 1, c + 1)),
    k: () => setCursor((c) => Math.max(0, c - 1)),
    ArrowUp: () => setCursor((c) => Math.max(0, c - 1)),
    Enter: () => current && open(current.id),
    x: () => current && selectable && toggle(current.id),
    a: () => current && canPost && withSuggestion(current) && !busy.has(current.id) && void accept([current.id]),
  });

  const sourceAccounts = sources.data?.connections.flatMap((c) => c.accounts) ?? [];
  // the suggested transfers follow the search and filters like the rows below them
  const shows = (t: SourceTransaction): boolean =>
    (!q || `${t.quickBooksPayee ?? ''} ${t.crypto?.title ?? ''} ${t.merchantName ?? ''} ${t.description}`.toLowerCase().includes(q.toLowerCase())) &&
    (!contains || `${t.merchantName ?? ''} ${t.description}`.toLowerCase().includes(contains.toLowerCase())) &&
    (!direction || (direction === 'in' ? t.amount > 0 : t.amount < 0)) &&
    (!min || Math.abs(t.amount) >= Math.round(min * 100)) &&
    (!max || Math.abs(t.amount) <= Math.round(max * 100)) &&
    (!account || t.sourceAccountId === account) &&
    (!from || t.date >= from) &&
    (!to || t.date <= to);
  // the column for excluding a row, only where there is a row it can be done to
  const excluding = canPost && rows.some((t) => t.status === 'needs_review');
  const candidates = (transfers.data ?? []).filter((c) => !dismissed.has(pairKey(c)) && (shows(c.out) || shows(c.in)));
  const [allTransfers, setAllTransfers] = useState(false);
  const shownCandidates = allTransfers ? candidates : candidates.slice(0, TRANSFERS_SHOWN);
  const counts = company.counts;

  return (
    <>
      <PageHeader
        title="Transactions"
        actions={
          canPost && (
            <Button icon="sparkle" onClick={() => void runCategorizer()} busy={categorizing} title="Re-run rules, history and the model over everything waiting for review">
              Run categorizer
            </Button>
          )
        }
      />

      <Tabs<Tab>
        value={tab}
        onChange={(key) => setParams({ tab: key === 'posted' ? null : key, page: null, txn: null }, false)}
        items={[
          { key: 'posted', label: 'Posted' },
          { key: 'review', label: 'Needs review', count: counts.needs_review, alert: counts.needs_review > 0 },
          { key: 'proposed', label: 'Proposed', count: counts.proposed },
          { key: 'excluded', label: 'Excluded' },
          { key: 'all', label: 'All' },
        ]}
      />

      {tab === 'review' && candidates.length > 0 && (
        <section className="transfers">
          <header className="transfers-head">
            <span className="transfers-icon">
              <Icon name="swap" size={16} />
            </span>
            <span className="transfers-text">
              <span className="transfers-title">{candidates.length === 1 ? 'One pair looks like a transfer' : `${candidates.length} pairs look like transfers`}</span>
              <span className="transfers-sub">Money moved between your own accounts. Matching books both sides at once.</span>
            </span>
            <span className="transfers-actions">
              {candidates.length > TRANSFERS_SHOWN && (
                <Button size="sm" variant="ghost" onClick={() => setAllTransfers((v) => !v)}>
                  {allTransfers ? 'Show fewer' : `Show all ${candidates.length}`}
                </Button>
              )}
              {candidates.length > 1 && (
                <Button size="sm" variant="primary" onClick={() => void matchAll(candidates)} disabled={candidates.some((c) => busy.has(c.out.id))}>
                  Match all {candidates.length}
                </Button>
              )}
            </span>
          </header>
          <ul className="transfers-list">
            {shownCandidates.map((c) => (
              <TransferRow
                key={pairKey(c)}
                candidate={c}
                busy={busy.has(c.out.id) || busy.has(c.in.id)}
                onMatch={() => void match(c)}
                onDismiss={() => setDismissed((d) => new Set([...d, pairKey(c)]))}
              />
            ))}
          </ul>
        </section>
      )}

      {tab === 'review' && !filtered && <ReviewGroups />}

      <Card flush className="table-card">
        <div className="txn-filters">
          <DebouncedSearch value={q} onCommit={commitSearch} placeholder="Search merchant or description" width={280} />
          <Select value={account} onChange={(e) => setParams({ account: e.target.value, page: null })} aria-label="Account">
            <option value="">All accounts</option>
            {sourceAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.mask && !a.name.includes(a.mask) ? ` ••${a.mask}` : ''}
              </option>
            ))}
          </Select>
          <span className="txn-dates">
            <Input type="date" value={from} max={to || undefined} onChange={(e) => setParams({ from: e.target.value, page: null })} aria-label="From date" />
            <Icon name="arrowRight" size={14} className="faint" />
            <Input type="date" value={to} min={from || undefined} onChange={(e) => setParams({ to: e.target.value, page: null })} aria-label="To date" />
          </span>
          {contains && <Badge>Text contains “{contains}”</Badge>}
          {direction && <Badge>{direction === 'in' ? 'Money in' : 'Money out'}</Badge>}
          {min > 0 && <Badge>{money(Math.round(min * 100))} or more</Badge>}
          {max > 0 && <Badge>{money(Math.round(max * 100))} or less</Badge>}
          {filtered && (
            <Button variant="ghost" size="sm" icon="x" onClick={() => setParams({ q: null, from: null, to: null, account: null, min: null, max: null, contains: null, dir: null, page: null })}>
              Clear
            </Button>
          )}
          <span className="txn-filters-count">{list.data ? plural(total, 'transaction') : ''}</span>
        </div>
        {selected.size > 0 && (
          <div className="bulk-bar">
            <span className="bulk-count">
              {everyMatch ? `All ${plural(total, 'transaction')} selected` : `${plural(selected.size, 'transaction')} selected`}
              {pageSelected && total > rows.length && (
                <button type="button" className="link bulk-all" onClick={() => setAllMatching((v) => !v)}>
                  {everyMatch ? 'Select only this page' : `Select all ${total}${q ? ` matching “${q}”` : ''}`}
                </button>
              )}
            </span>
            {(tab === 'review' || acceptable.length > 0) && !everyMatch && (
              <Button size="sm" variant="primary" icon="check" disabled={acceptable.length === 0} onClick={() => void accept(acceptable.map((r) => r.id))}>
                Accept {acceptable.length > 0 ? plural(acceptable.length, 'suggestion') : 'suggestions'}
              </Button>
            )}
            <CategoryPicker
              accounts={accounts}
              value={null}
              variant="inline"
              placeholder={recategorizable.some((r) => r.status === 'posted') || everyMatch ? 'Recategorize as…' : 'Categorize as…'}
              label={everyMatch ? `Choose one category for all ${plural(total, 'transaction')}` : `Choose one category for the ${plural(recategorizable.length, 'selected transaction')}`}
              disabled={recategorizable.length === 0}
              filter={(a) => !recategorizable.some((r) => r.ledgerAccountId === a.id)}
              lead={leadTypes(recategorizable.some((r) => r.amount > 0) && !recategorizable.some((r) => r.amount < 0) ? 1 : -1)}
              onChange={(id, a) => void categorizeMany(recategorizable, id, a.name, everyMatch)}
            />
            {linkable && !everyMatch && (
              <Button
                size="sm"
                icon="swap"
                disabled={selectedRows.some((r) => busy.has(r.id))}
                title="One sent what the other received: the cost carries over, and it does not count as a sale"
                onClick={() => void linkCrypto(linkable, selectedRows.map((r) => r.id))}
              >
                Link as {new Set(selectedRows.map((r) => r.onchain?.network)).size > 1 ? 'bridge' : 'transfer'}
              </Button>
            )}
            {(tab === 'review' || excludable.length > 0) && !everyMatch && (
              <Button size="sm" icon="eyeOff" disabled={excludable.length === 0} onClick={() => void exclude(excludable)}>
                Exclude
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSelected(new Set());
                setAllMatching(false);
              }}
            >
              Clear
            </Button>
          </div>
        )}

        {list.loading ? (
          <SkeletonRows rows={10} />
        ) : list.error !== undefined ? (
          <ErrorState error={list.error} onRetry={() => void list.reload()} />
        ) : rows.length === 0 ? (
          <TransactionsEmpty tab={tab} filtered={filtered} waiting={counts.needs_review} reviewAt={path('transactions?tab=review')} connectTo={path('accounts')} />
        ) : (
          <div className={cx('table-scroll', list.refreshing && 'is-refreshing')}>
            <table className={cx('table txn-table', !rows.some((t) => t.status === 'needs_review' || t.status === 'proposed') && 'is-settled')}>
              <thead>
                <tr>
                  {selectable && (
                    <th className="col-check">
                      <Checkbox
                        label="Select all on this page"
                        checked={pageSelected}
                        indeterminate={selected.size > 0}
                        onChange={(on) => {
                          setSelected(on ? new Set(rows.map((r) => r.id)) : new Set());
                          if (!on) setAllMatching(false);
                        }}
                      />
                    </th>
                  )}
                  <th className="col-logo" aria-hidden="true" />
                  <th>Description</th>
                  <th className="col-account">Account</th>
                  <th className="col-category">{tab === 'review' ? 'Suggested category' : 'Category'}</th>
                  {excluding && <th className="col-actions" aria-label="Actions" />}
                  <th className="num col-amount">Amount</th>
                  <th className="num col-date">Date</th>
                </tr>
              </thead>
              <tbody ref={tableRef}>
                {rows.map((t, index) => (
                  <tr
                    key={t.id}
                    data-cursor={index === cursor}
                    className={cx('row-click', index === cursor && 'is-cursor', selected.has(t.id) && 'is-selected', busy.has(t.id) && 'is-busy')}
                    onClick={() => {
                      setCursor(index);
                      open(t.id);
                    }}
                    onMouseEnter={() => warmQuery(company.id, queries.transaction(api, versions, t.id))}
                  >
                    {selectable && (
                      <td className="col-check" onClick={(e) => e.stopPropagation()}>
                        <Checkbox label={`Select ${title(t)}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                      </td>
                    )}
                    <td className="col-logo">
                      {(() => {
                        const marks = chainMarks(t);
                        if (marks.length > 1) return <ChainPair marks={marks} />;
                        return <TxnAvatar name={title(t)} logo={t.logo ?? (marks[0] ? { url: marks[0], domain: null } : null)} companyId={company.id} />;
                      })()}
                    </td>
                    <td className="txn-desc">
                      <span className="txn-who">
                        <span className="txn-who-text">
                          <span className="txn-title">
                            {title(t)}
                            {t.pending && <Badge>Pending</Badge>}
                          </span>
                          {(() => {
                            const under = subtitle(t);
                            const moves = !!t.crypto?.moves.length;
                            if (!under && !t.onchain) return null;
                            return (
                              <span className={cx('txn-sub', moves && 'is-moves')}>
                                {moves && <span className="txn-sub-text">{under}</span>}
                                {t.onchain && !betweenWallets(t) && <OnchainLink onchain={t.onchain} />}
                                {under && !moves && <span className="txn-sub-text">{under}</span>}
                              </span>
                            );
                          })()}
                        </span>
                      </span>
                    </td>
                    <td className="col-account">
                      <span className={cx('account-chip', betweenWallets(t) && 'is-route')} title={transactionAccount(t)}>
                        <Icon name={t.sourceAccountKind === 'credit_card' ? 'card' : 'bank'} size={14} />
                        <span className="account-chip-name">
                          {betweenWallets(t) ? transactionAccount(t) : <AccountName name={t.sourceAccountName} />}
                        </span>
                      </span>
                    </td>
                    <td className="col-category" onClick={(e) => e.stopPropagation()}>
                      <CategoryCell
                        txn={t}
                        canPost={canPost}
                        busy={busy.has(t.id)}
                        onAccept={() => void accept([t.id])}
                        onPick={(id, name) => void categorize(t, id, name)}
                        onRecategorize={(id, name) => void categorizeMany([t], id, name)}
                        onRestore={() => void restore(t)}
                        onOpen={() => open(t.id)}
                        proposalsTo={path('proposals')}
                      />
                    </td>
                    {excluding && (
                      <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                        {t.status === 'needs_review' && canPost && (
                          <IconButton icon="eyeOff" label="Exclude from the books" className="row-action" onClick={() => void exclude([t])} disabled={busy.has(t.id)} />
                        )}
                      </td>
                    )}
                    <td className="num col-amount">
                      {betweenWallets(t) ? (
                        <Money value={Math.abs(t.amount)} currency={t.currency || currency} className="txn-amount" />
                      ) : (
                        <Money value={t.amount} currency={t.currency || currency} colored sign={t.amount > 0} className="txn-amount" />
                      )}
                    </td>
                    <td className="num col-date muted nowrap">
                      {company.closedThrough && t.date <= company.closedThrough && (
                        <span className="closed-mark" title="In a closed month">
                          <Icon name="close" size={11} />
                        </span>
                      )}
                      <Tip text={exactWhen(t.date, t.occurredAt, company.timeZone)}>{day(t.date)}</Tip>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination offset={(page - 1) * PAGE} limit={PAGE} total={total} noun="transaction" onChange={(offset) => setParams({ page: offset === 0 ? null : String(offset / PAGE + 1) }, false)} />
      </Card>

      {rows.length > 0 && (
        <p className="shortcut-hint">
          <span>
            <Kbd>j</Kbd>
            <Kbd>k</Kbd> move
          </span>
          <span>
            <Kbd>↵</Kbd> open
          </span>
          {selectable && (
            <>
              <span>
                <Kbd>x</Kbd> select
              </span>
              {tab === 'review' && (
                <span>
                  <Kbd>a</Kbd> accept suggestion
                </span>
              )}
            </>
          )}
        </p>
      )}

      {openId && (
        <TransactionDrawer key={openId} id={openId} onClose={() => open(null)} onRuleOffer={(heading, entryId, rule) => postedToast(heading, entryId, null, rule)} />
      )}
    </>
  );
}

function TransactionsEmpty({ tab, filtered, waiting, reviewAt, connectTo }: { tab: Tab; filtered: boolean; waiting: number; reviewAt: string; connectTo: string }) {
  const columns = ['Description', 'Account', tab === 'review' ? 'Suggested category' : 'Category', 'Amount', 'Date'];
  if (filtered) {
    return (
      <EmptyState columns={columns} icon="search" title="No transactions match these filters">
        Try a shorter search or a wider date range.
      </EmptyState>
    );
  }
  if (tab === 'review') {
    return (
      <EmptyState columns={columns} icon="check" title="Inbox zero">
        Every transaction has a category. New activity from your connections will land here.
      </EmptyState>
    );
  }
  if (tab === 'proposed') {
    return (
      <EmptyState columns={columns} icon="proposals" title="No transactions have open proposals">
        When an agent proposes a category for a transaction, it waits here until someone approves or rejects it.
      </EmptyState>
    );
  }
  if (tab === 'excluded') {
    return (
      <EmptyState columns={columns} icon="eyeOff" title="Nothing is excluded">
        Excluded transactions are kept out of the books, for example duplicates or personal charges.
      </EmptyState>
    );
  }
  if (tab === 'posted' && waiting > 0) {
    return (
      <EmptyState
        columns={columns}
        icon="transactions"
        title="Nothing has been posted yet"
        action={
          <Link className="btn btn-primary" to={reviewAt}>
            <span>Review transactions</span>
          </Link>
        }
      >
        {plural(waiting, 'transaction')} {waiting === 1 ? 'needs' : 'need'} a category first.
      </EmptyState>
    );
  }
  return (
    <EmptyState
      columns={columns}
      icon="bank"
      title={tab === 'posted' ? 'Nothing has been posted yet' : 'No transactions yet'}
      action={
        <Link className="btn btn-primary" to={connectTo}>
          <span>Connect a bank</span>
        </Link>
      }
    >
      Connect a bank or card, or import a CSV, and transactions will appear here.
    </EmptyState>
  );
}

function CategoryCell({
  txn,
  canPost,
  busy,
  onAccept,
  onPick,
  onRecategorize,
  onRestore,
  onOpen,
  proposalsTo,
}: {
  txn: SourceTransaction;
  canPost: boolean;
  busy: boolean;
  onAccept: () => void;
  onPick: (accountId: string, accountName: string) => void;
  /** Move a posted transaction to another category. */
  onRecategorize: (accountId: string, accountName: string) => void;
  onRestore: () => void;
  onOpen: () => void;
  proposalsTo: string;
}) {
  const { accounts } = useCompany();
  const s = txn.suggestion;

  if (txn.status === 'posted') {
    const cats = txn.category;
    // one category is changed where it stands; a split is opened, since each part has its own account
    // a swap or a network fee in a wallet has no category of its own to change
    if (canPost && cats.length <= 1 && (!txn.cryptoTransactionId || txn.cryptoPayment)) {
      return (
        <span className="category-cell category-posted-pick">
          <CategoryPicker
            accounts={accounts}
            value={cats[0]?.accountId ?? null}
            variant="inline"
            placeholder={cats[0]?.accountName ?? 'Choose category'}
            label={`Change the category for ${title(txn)}`}
            disabled={busy}
            filter={(a) => a.id !== txn.ledgerAccountId}
            lead={leadTypes(txn.amount)}
            onChange={(id, a) => id !== cats[0]?.accountId && onRecategorize(id, a.name)}
          />
        </span>
      );
    }
    return (
      <button type="button" className="category-posted" onClick={onOpen} title="Open to see the entry or recategorize">
        {cats.length === 0 ? '—' : cats.length === 1 ? (betweenWallets(txn) ? 'Between your wallets' : cats[0]!.accountName) : `Split across ${cats.length} accounts`}
      </button>
    );
  }
  if (txn.status === 'excluded') {
    return (
      <span className="category-cell">
        <Badge>Excluded</Badge>
        {canPost && (
          <Button size="sm" variant="ghost" onClick={onRestore} disabled={busy}>
            Restore
          </Button>
        )}
      </span>
    );
  }
  if (txn.status === 'proposed') {
    return (
      <span className="category-cell">
        <Badge tone="accent">Proposal open</Badge>
        <Link to={proposalsTo} className="link small">
          Review
        </Link>
      </span>
    );
  }
  if (txn.status === 'pending') return <Badge>Pending at the bank</Badge>;

  const suggested = s && (s.accountId || s.method === 'transfer');
  // a payout on its way to the bank: it is matched when the deposit lands, so there is nothing to accept
  const inTransit = txn.inTransit && !suggested;
  return (
    <span className="category-cell">
      {inTransit && (
        <span className="suggestion" title={IN_TRANSIT_NOTE}>
          <Icon name="swap" size={13} />
          <span className="suggestion-name">Transfer in transit</span>
        </span>
      )}
      {suggested && (
        <span className="suggestion" title={`${methodLabel(s.method)}: ${s.reason}`}>
          <Icon name={s.method === 'transfer' ? 'swap' : s.method === 'rule' ? 'rules' : 'sparkle'} size={13} />
          <span className="suggestion-name">{s.method === 'transfer' ? 'Transfer' : (s.accountName ?? 'Suggested')}</span>
          <span className="suggestion-confidence">{percent(s.confidence)}</span>
        </span>
      )}
      {canPost && suggested && (
        <Button size="sm" onClick={onAccept} disabled={busy}>
          Accept
        </Button>
      )}
      {canPost ? (
        <CategoryPicker
          accounts={accounts}
          value={null}
          variant="inline"
          compact={!!suggested || inTransit}
          placeholder={suggested ? 'Choose a different category' : inTransit ? 'Choose a category instead' : 'Choose category'}
          label={`Choose a category for ${title(txn)}`}
          disabled={busy}
          filter={(a) => a.id !== txn.ledgerAccountId}
          lead={leadTypes(txn.amount)}
          onChange={(id, a) => onPick(id, a.name)}
        />
      ) : (
        !suggested && <span className="faint">Uncategorized</span>
      )}
    </span>
  );
}

/** One suggested transfer on a line: how much, from where to where, when, and the two things to do about it. */
function TransferRow({
  candidate,
  busy,
  onMatch,
  onDismiss,
}: {
  candidate: TransferCandidate;
  busy: boolean;
  onMatch: () => void;
  onDismiss: () => void;
}) {
  const { currency } = useCompany();
  const { out, in: into } = candidate;
  return (
    <li className={cx('transfer-row', busy && 'is-busy')}>
      <Money value={Math.abs(out.amount)} currency={out.currency || currency} className="transfer-row-amount" />
      <span className="transfer-row-route" title={`${title(out)} → ${title(into)}`}>
        <span className="transfer-row-account">
          <AccountName name={out.sourceAccountName} />
        </span>
        <Icon name="arrowRight" size={14} className="faint" />
        <span className="transfer-row-account">
          <AccountName name={into.sourceAccountName} />
        </span>
      </span>
      <span className="transfer-row-when">
        {day(out.date)}
        {candidate.daysApart === 0 ? '' : ` · ${plural(candidate.daysApart, 'day')} apart`}
      </span>
      <span className="transfer-row-actions">
        <Button size="sm" variant="ghost" onClick={onDismiss} disabled={busy}>
          Not a transfer
        </Button>
        <Button size="sm" onClick={onMatch} busy={busy}>
          Match
        </Button>
      </span>
    </li>
  );
}

// ------------------------------------------------------------------ detail drawer

const fileSize = (bytes: number): string =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Receipts, invoices and the like kept with a transaction. Pictures and PDFs open in a new tab; anything else downloads. */
function TransactionFiles({ txn, canEdit }: { txn: SourceTransaction; canEdit: boolean }) {
  const { api } = useCompany();
  const toast = useToast();
  const confirm = useConfirm();
  const files = useQuery(() => api.transactionFiles(txn.id), [api, txn.id]);
  const action = useAction();
  const input = useRef<HTMLInputElement>(null);
  const list = files.data ?? [];

  const attach = (chosen: File[]) =>
    action.run(async () => {
      for (const file of chosen) {
        if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name} is over 20 MB.`);
        await api.attachFile(txn.id, file, file.name);
      }
      await files.reload();
      toast({ tone: 'success', title: chosen.length === 1 ? 'File attached' : `${chosen.length} files attached` });
    });

  const remove = async (id: string, name: string) => {
    const ok = await confirm({ title: `Remove ${name}?`, body: 'The file is deleted from this transaction.', confirmLabel: 'Remove', danger: true });
    if (!ok) return;
    try {
      await api.removeFile(id);
      await files.reload();
    } catch (err) {
      toast({ tone: 'error', title: 'Could not remove that', body: errorMessage(err) });
    }
  };

  if (!canEdit && list.length === 0) return null;
  return (
    <section className="txn-files">
      <span className="section-label">Files</span>
      {list.length > 0 && (
        <ul className="txn-file-list">
          {list.map((f) => (
            <li key={f.id} className="txn-file">
              <Icon name="paperclip" size={14} />
              <a className="txn-file-name link" href={api.fileUrl(f.id)} target="_blank" rel="noreferrer noopener" title={`Open ${f.name}`}>
                {f.name}
              </a>
              <span className="faint small">{fileSize(f.size)}</span>
              {canEdit && (
                <button type="button" className="txn-file-remove" aria-label={`Remove ${f.name}`} onClick={() => void remove(f.id, f.name)}>
                  <Icon name="x" size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <>
          <input
            ref={input}
            type="file"
            multiple
            accept="image/*,application/pdf,.csv,.txt"
            hidden
            onChange={(e) => {
              const chosen = [...(e.target.files ?? [])];
              e.target.value = '';
              if (chosen.length) void attach(chosen);
            }}
          />
          <button type="button" className="onchain-add" onClick={() => input.current?.click()} disabled={action.busy}>
            <Icon name="paperclip" size={14} />
            {action.busy ? 'Attaching…' : list.length ? 'Attach another file' : 'Attach a receipt or file'}
          </button>
          {action.error && <p className="neg small">{action.error}</p>}
        </>
      )}
    </section>
  );
}

/** Say which chain a transaction happened on and give its hash, so the drawer and the row can link to it. */
function OnchainEditor({ txn }: { txn: SourceTransaction }) {
  const { api, invalidate } = useCompany();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [network, setNetwork] = useState(txn.onchain?.network ?? '');
  const [hash, setHash] = useState(txn.onchain?.hash ?? '');
  const networks = useQuery(() => api.onchainNetworks(), [api], open);
  const action = useAction();
  const known = networks.data ?? [];
  // a network typed by an import that the list does not have is still offered, so saving does not lose it
  const extra = network && !known.some((n) => n.id === network) ? [{ id: network, name: txn.onchain?.networkName ?? network }] : [];

  const save = (body: { network: string | null; hash: string | null }, done: string) =>
    action.run(async () => {
      await api.setOnchain(txn.id, body);
      invalidate('transactions');
      toast({ tone: 'success', key: 'txn', title: done });
      setOpen(false);
    });

  if (!open) {
    return (
      <button type="button" className="onchain-add" onClick={() => setOpen(true)}>
        <Icon name={txn.onchain ? 'external' : 'plus'} size={14} />
        {txn.onchain ? 'Change the network or hash' : 'This happened on a blockchain'}
      </button>
    );
  }
  return (
    <section className="form onchain-form">
      <div className="section-head">
        <span className="section-label">On-chain</span>
      </div>
      <Field label="Network" optional>
        <Select value={network} onChange={(e) => setNetwork(e.target.value)}>
          <option value="">Not sure</option>
          {[...extra, ...known].map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Transaction hash" optional>
        <Input value={hash} onChange={(e) => setHash(e.target.value)} placeholder="0x… or a signature" spellCheck={false} autoCapitalize="off" autoCorrect="off" className="mono" />
      </Field>
      <FormError message={action.error} />
      <div className="onchain-form-actions">
        {txn.onchain && (
          <Button variant="ghost" size="sm" disabled={action.busy} onClick={() => void save({ network: null, hash: null }, 'On-chain details removed')}>
            Remove
          </Button>
        )}
        <span className="spacer" />
        <Button size="sm" disabled={action.busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button
          size="sm"
          variant="primary"
          busy={action.busy}
          disabled={!network && !hash.trim()}
          onClick={() => void save({ network: network || null, hash: hash.trim() || null }, 'On-chain details saved')}
        >
          Save
        </Button>
      </div>
    </section>
  );
}

interface SplitLine {
  key: number;
  accountId: string | null;
  amount: string;
}

/** The day after the books close, which a correction to a closed transaction is dated on; null when nothing is closed. */
const dayAfter = (date: string | null) => {
  if (!date) return null;
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthOf = (date: string) => MONTH_NAMES[Number(date.slice(5, 7)) - 1]!;
/** "Mar 2027", for a schedule's months, which can cross into another year. */
const monthYear = (date: string) => `${monthOf(date).slice(0, 3)} ${date.slice(0, 4)}`;

/** The month counts offered first; anything from 2 to 120 can be typed. */
const MONTH_CHOICES = ['3', '6', '12'] as const;

/**
 * The months a payment is spread over, worked out the way the server does: the last day of each month from the
 * first, an even share each, and the cents that do not divide on the last.
 */
function amortizationPlan(total: number, months: number, startMonth: string): AmortizationMonth[] {
  if (!(total > 0) || !Number.isInteger(months) || months < 2 || months > 120 || !/^\d{4}-\d{2}$/.test(startMonth)) return [];
  const year = Number(startMonth.slice(0, 4));
  const month0 = Number(startMonth.slice(5, 7)) - 1;
  const share = Math.floor(total / months);
  return Array.from({ length: months }, (_, i) => ({
    date: new Date(Date.UTC(year, month0 + i + 1, 0)).toISOString().slice(0, 10),
    amount: i === months - 1 ? total - share * (months - 1) : share,
  }));
}

/** The choices for spreading a payment: where it goes, over how many months from when, and where it waits. */
function AmortizeFields({
  txn,
  posted,
  accountId,
  onAccount,
  prepaidId,
  onPrepaid,
  monthChoice,
  onMonthChoice,
  customMonths,
  onCustomMonths,
  startMonth,
  onStartMonth,
  plan,
}: {
  txn: SourceTransaction;
  posted: boolean;
  accountId: string | null;
  onAccount: (id: string) => void;
  prepaidId: string | null;
  onPrepaid: (id: string) => void;
  monthChoice: string;
  onMonthChoice: (choice: string) => void;
  customMonths: string;
  onCustomMonths: (value: string) => void;
  startMonth: string;
  onStartMonth: (value: string) => void;
  plan: AmortizationMonth[];
}) {
  const { accounts, money } = useCompany();
  const [showAll, setShowAll] = useState(false);
  const shown = showAll || plan.length <= 6 ? plan : [...plan.slice(0, 3), ...plan.slice(-2)];
  const expenseName = accounts.find((a) => a.id === accountId)?.name ?? 'the expense';
  const prepaidName = accounts.find((a) => a.id === prepaidId)?.name ?? 'Prepaid Expenses';
  const custom = monthChoice === 'custom';
  const badCustom = custom && customMonths.trim() !== '' && plan.length === 0;
  return (
    <>
      <p className="muted small">
        For a payment that covers several months, like an annual plan.{' '}
        {posted ? 'Its entry is reversed and it' : 'It'} goes to {prepaidName}, and each month an equal share moves into {expenseName}, dated
        the last day of the month.
      </p>
      <Field label="Expense account">
        <AccountPicker
          accounts={accounts}
          value={accountId}
          onChange={onAccount}
          filter={(a) => SPENDING.includes(a.type)}
          lead={SPENDING}
          placeholder="Where each month goes"
        />
      </Field>
      <div className="amortize-row">
        <Field label="Months">
          <div className="amortize-months">
            <Segmented
              label="Number of months"
              value={monthChoice}
              onChange={onMonthChoice}
              items={[...MONTH_CHOICES.map((m) => ({ key: m as string, label: m })), { key: 'custom', label: 'Other' }]}
            />
            {custom && (
              <Input
                className="num amortize-custom"
                inputMode="numeric"
                autoFocus
                placeholder="24"
                aria-label="Number of months"
                value={customMonths}
                onChange={(e) => onCustomMonths(e.target.value.replace(/\D/g, '').slice(0, 3))}
              />
            )}
          </div>
        </Field>
        <Field label="First month">
          <Input type="month" value={startMonth} onChange={(e) => onStartMonth(e.target.value)} aria-label="First month" />
        </Field>
      </div>
      {badCustom && <p className="field-error">Spread it over 2 to 120 months.</p>}
      <Field label="Held in" hint="The asset the payment waits in until each month is used.">
        <AccountPicker
          accounts={accounts}
          value={prepaidId}
          onChange={onPrepaid}
          filter={(a) => a.type === 'asset' && a.id !== txn.ledgerAccountId}
          placeholder="Choose an asset account"
        />
      </Field>
      {plan.length > 0 && (
        <div className="amortize-plan">
          <div className="amortize-plan-head">
            <span className="section-label">Schedule</span>
            <span className="muted small">
              {plan.length} × {money(plan[0]!.amount)}
              {plan[plan.length - 1]!.amount !== plan[0]!.amount ? ` (last ${money(plan[plan.length - 1]!.amount)})` : ''}
            </span>
          </div>
          <ol>
            {shown.map((m, i) => (
              <Fragment key={m.date}>
                {!showAll && plan.length > 6 && i === 3 && (
                  <li className="amortize-gap">
                    <button type="button" className="link" onClick={() => setShowAll(true)}>
                      {plan.length - 5} more months
                    </button>
                  </li>
                )}
                <li>
                  <span>{monthYear(m.date)}</span>
                  <span className="num">{money(m.amount)}</span>
                </li>
              </Fragment>
            ))}
          </ol>
        </div>
      )}
    </>
  );
}

/** A payment already spread over months: its schedule, each month's entry, and the way back. */
function ScheduleCard({
  schedule,
  canUndo,
  busy,
  onUndo,
}: {
  schedule: AmortizationSchedule;
  canUndo: boolean;
  busy: boolean;
  onUndo: () => void | Promise<void>;
}) {
  const { money, path } = useCompany();
  const [showAll, setShowAll] = useState(false);
  const entries = schedule.entries;
  const shown = showAll || entries.length <= 6 ? entries : [...entries.slice(0, 3), ...entries.slice(-2)];
  const last = entries[entries.length - 1];
  return (
    <section className="amortize-plan">
      <div className="amortize-plan-head">
        <span className="section-label">Spread over {schedule.months} months</span>
        {canUndo && (
          <Button size="sm" variant="ghost" busy={busy} onClick={() => void onUndo()}>
            Undo
          </Button>
        )}
      </div>
      <p className="muted small">
        Held in {schedule.prepaidAccountName} and moved into {schedule.expenseAccountName} a month at a time, from{' '}
        {monthYear(entries[0]?.date ?? schedule.startMonth)}
        {last ? ` to ${monthYear(last.date)}` : ''}.
      </p>
      <ol>
        {shown.map((e, i) => (
          <Fragment key={e.entryId}>
            {!showAll && entries.length > 6 && i === 3 && (
              <li className="amortize-gap">
                <button type="button" className="link" onClick={() => setShowAll(true)}>
                  {entries.length - 5} more months
                </button>
              </li>
            )}
            <li>
              <Link to={path(`ledger/${e.entryId}`)} className="link">
                {monthYear(e.date)}
              </Link>
              <span className="num">{money(e.amount)}</span>
            </li>
          </Fragment>
        ))}
      </ol>
    </section>
  );
}

function TransactionDrawer({
  id,
  onClose,
  onRuleOffer,
}: {
  id: string;
  onClose: () => void;
  /** Said in place of the plain confirmation when the decision made a rule worth offering. */
  onRuleOffer: (heading: string, entryId: string | null, rule: RuleOffer) => void;
}) {
  const { api, accounts, company, versions, invalidate, canPost, currency, money, path } = useCompany();
  const toast = useToast();
  const query = useQuery(...queries.transaction(api, versions, id));
  const txn = query.data;

  const [mode, setMode] = useState<'single' | 'split' | 'amortize'>('single');
  // spreading a payment over months
  const [monthChoice, setMonthChoice] = useState<string>('12');
  const [customMonths, setCustomMonths] = useState('');
  const [startMonth, setStartMonth] = useState('');
  const [prepaidId, setPrepaidId] = useState<string | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [splits, setSplits] = useState<SplitLine[]>([
    { key: 1, accountId: null, amount: '' },
    { key: 2, accountId: null, amount: '' },
  ]);
  const nextKey = useRef(3);
  const [contact, setContact] = useState('');
  const [memo, setMemo] = useState('');
  const tracking = useTracking();
  const [classId, setClassId] = useState<string | null>(null);
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [excluding, setExcluding] = useState(false);
  const action = useAction();
  const [doing, setDoing] = useState<string | null>(null);

  // start the form from what is already known about the transaction
  const seeded = useRef(false);
  useEffect(() => {
    if (!txn || seeded.current) return;
    seeded.current = true;
    if (txn.status === 'posted' && txn.category.length > 1) setMode('split');
    if (txn.status === 'posted' && txn.category.length === 1) setAccountId(txn.category[0]!.accountId);
    else if (txn.status === 'needs_review' && txn.suggestion?.accountId) setAccountId(txn.suggestion.accountId);
    if (txn.status === 'posted' && txn.category[0]) {
      setClassId(txn.category[0].classId ?? null);
      setDepartmentId(txn.category[0].departmentId ?? null);
    }
    if (txn.quickBooksPayee) setContact(txn.quickBooksPayee);
    else if (txn.suggestion?.contactName) setContact(txn.suggestion.contactName);
    else if (txn.merchantName) setContact(txn.merchantName);
    setStartMonth(txn.date.slice(0, 7));
    const prepaid =
      accounts.find((a) => a.isActive && a.type === 'asset' && a.code === '1200') ??
      accounts.find((a) => a.isActive && a.type === 'asset' && /^prepaid/i.test(a.name));
    if (prepaid) setPrepaidId(prepaid.id);
  }, [txn, accounts]);

  // a posted payment may already be spread over months; while it is, that schedule is what can be changed
  const scheduleQuery = useQuery(() => api.amortization(id), [api, id, versions.transactions, versions.entries], txn?.status === 'posted');
  const schedule = txn?.status === 'posted' ? (scheduleQuery.data ?? null) : null;
  const confirm = useConfirm();

  const magnitude = txn ? Math.abs(txn.amount) : 0;
  const splitCents = splits.map((s) => (s.amount.trim() ? parseMoney(s.amount) : 0));
  const splitTotal = splitCents.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  const remaining = magnitude - splitTotal;
  const filledSplits = splits.filter((s, i) => s.accountId && (splitCents[i] ?? 0) > 0);
  const splitValid =
    filledSplits.length >= 2 &&
    remaining === 0 &&
    splits.every((s, i) => (!s.accountId && !s.amount.trim()) || (!!s.accountId && (splitCents[i] ?? 0) > 0));

  const offer = useRef<{ entryId: string | null; rule: RuleOffer } | null>(null);
  const run = (name: string, fn: () => Promise<string>, closeAfter = true) => {
    setDoing(name);
    return action
      .run(async () => {
        offer.current = null;
        const message = await fn();
        invalidate('transactions', 'entries');
        const o = offer.current as { entryId: string | null; rule: RuleOffer } | null;
        if (o) onRuleOffer(message, o.entryId, o.rule);
        else toast({ tone: 'success', key: 'txn', title: message });
        if (closeAfter) onClose();
      })
      .finally(() => setDoing(null));
  };

  const body = (): CategorizeBody => {
    const extras = {
      contactName: contact.trim() || null,
      memo: memo.trim() || null,
      ...(postOn ? { postOn } : {}),
      ...(classId ? { classId } : {}),
      ...(departmentId ? { departmentId } : {}),
    };
    if (mode === 'split') {
      return {
        ...extras,
        splits: splits
          .map((s, i) => ({ accountId: s.accountId, amount: splitCents[i] ?? 0 }))
          .filter((s): s is { accountId: string; amount: number } => !!s.accountId && s.amount > 0),
      };
    }
    return { ...extras, accountId: accountId ?? undefined };
  };

  const months = monthChoice === 'custom' ? Number(customMonths) : Number(monthChoice);
  const plan = txn && mode === 'amortize' ? amortizationPlan(Math.abs(txn.amount), months, startMonth) : [];
  const canAmortize = !!accountId && !!prepaidId && plan.length > 0;
  const canSubmit = mode === 'single' ? !!accountId : mode === 'split' ? splitValid : canAmortize;
  const posted = txn?.status === 'posted';
  // a transaction in a closed month stays as it was there: what is done now is dated in the first open month
  const closed = !!txn && !!company.closedThrough && txn.date <= company.closedThrough;
  const postOn = closed ? dayAfter(company.closedThrough) : null;
  const unchanged =
    posted &&
    mode === 'single' &&
    txn?.category.length === 1 &&
    txn.category[0]!.accountId === accountId &&
    (txn.category[0]!.classId ?? null) === classId &&
    (txn.category[0]!.departmentId ?? null) === departmentId;
  const s = txn?.suggestion ?? null;
  // a spread payment changes through its schedule, so the categorize form steps aside while one stands
  // a wallet's row is booked from Awaken's ledger, never categorized on its own
  const editable = canPost && !txn?.cryptoTransactionId && (txn?.status === 'needs_review' || txn?.status === 'posted') && !schedule && !(posted && scheduleQuery.loading);

  const marks = txn ? chainMarks(txn) : [];
  // each chain a transaction was on has its own side of it to look up
  const explorers = (txn?.crypto?.onchain.length ? txn.crypto.onchain : txn?.onchain ? [txn.onchain] : []).flatMap((ref) => (ref.hash ? [{ ...ref, hash: ref.hash }] : []));
  const crossed = [...new Set((txn?.crypto?.wallets ?? []).map((w) => w.networkName).filter((n): n is string => !!n))];
  const networks = crossed.length ? crossed : txn?.onchain?.networkName ? [txn.onchain.networkName] : [];

  return (
    <Drawer
      title={
        txn ? (
          <span className="drawer-txn-title">
            {marks.length > 1 ? (
              <ChainPair marks={marks} className="is-title" />
            ) : (
              marks[0] && <img className="drawer-txn-chain" src={marks[0]} alt={txn.onchain?.networkName ?? ''} title={txn.onchain?.networkName ?? undefined} />
            )}
            {title(txn)}
          </span>
        ) : (
          'Transaction'
        )
      }
      widthKey="ducat.transaction.width"
      subtitle={txn ? `${day(txn.date)} · ${transactionAccount(txn)}` : undefined}
      onClose={onClose}
      footer={
        txn && editable ? (
          <>
            <FormError message={action.error} />
            {excluding ? (
              <div className="drawer-foot-actions">
                <Input
                  autoFocus
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Why? Duplicate, personal charge… (optional)"
                  aria-label="Reason for excluding"
                  className="grow"
                />
                <Button onClick={() => setExcluding(false)} disabled={action.busy}>
                  Back
                </Button>
                <Button
                  variant="danger"
                  busy={doing === 'exclude'}
                  disabled={action.busy}
                  onClick={() =>
                    void run('exclude', async () => {
                      await api.exclude(txn.id, reason.trim());
                      return 'Transaction excluded';
                    })
                  }
                >
                  Exclude
                </Button>
              </div>
            ) : (
            <div className="drawer-foot-actions">
              {txn.status === 'needs_review' && (
                <Button variant="ghost" icon="eyeOff" disabled={action.busy} onClick={() => setExcluding(true)}>
                  Exclude
                </Button>
              )}
              <span className="spacer" />
              <Button onClick={onClose} disabled={action.busy}>
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!canSubmit || action.busy || !!unchanged}
                busy={doing === 'post'}
                onClick={() =>
                  void run('post', async () => {
                    if (mode === 'amortize') {
                      await api.amortize(txn.id, {
                        expenseAccountId: accountId!,
                        months,
                        startDate: `${startMonth}-01`,
                        prepaidAccountId: prepaidId,
                        contactName: contact.trim() || null,
                        memo: memo.trim() || null,
                      });
                      return `Spread over ${months} months`;
                    }
                    const done = posted ? await api.recategorize(txn.id, body()) : await api.categorize(txn.id, body());
                    if (done.rule) offer.current = { entryId: posted ? null : done.entryId, rule: done.rule };
                    return posted ? 'Recategorized' : 'Posted to the ledger';
                  })
                }
              >
                {mode === 'amortize'
                  ? `Spread over ${plan.length || months || ''} months`
                  : postOn
                    ? `${posted ? 'Correct' : 'Post'} in ${monthOf(postOn)}`
                    : posted
                      ? 'Recategorize'
                      : 'Post'}
              </Button>
            </div>
            )}
          </>
        ) : undefined
      }
    >
      {query.loading && <SkeletonRows rows={5} height={40} />}
      {query.error !== undefined && <ErrorState error={query.error} onRetry={() => void query.reload()} title="This transaction could not be loaded" />}
      {txn && (
        <div className="drawer-sections">
          <div className="txn-hero">
            <BigMoney value={betweenWallets(txn) ? Math.abs(txn.amount) : txn.amount} currency={txn.currency || currency} size="md" />
            <Badge tone={txn.status === 'posted' ? 'pos' : txn.inTransit ? 'neutral' : txn.status === 'needs_review' ? 'warn' : txn.status === 'proposed' ? 'accent' : 'neutral'}>
              {txn.inTransit ? 'Transfer in transit' : txnStatusLabel(txn.status)}
            </Badge>
          </div>

          <TokenFlow txn={txn} />

          <Facts
            items={[
              { label: 'Date', value: exactWhen(txn.date, txn.occurredAt, company.timeZone) },
              { label: 'Account', value: betweenWallets(txn) ? transactionAccount(txn) : `${txn.sourceAccountName} · ${sourceKindLabel(txn.sourceAccountKind)}` },
              ...(txn.crypto ? [] : [{ label: 'Bank description', value: txn.description }]),
              ...(txn.merchantName ? [{ label: 'Merchant', value: txn.merchantName }] : []),
              ...(networks.length ? [{ label: networks.length > 1 ? 'Networks' : 'Network', value: networks.join(', ') }] : []),
              ...explorers.map((ref) => ({
                      label: explorers.length > 1 ? `${ref.networkName} transaction` : 'Transaction hash',
                      value: ref.explorerUrl ? (
                        <a href={ref.explorerUrl} target="_blank" rel="noreferrer noopener" className="link fact-hash-link" title={ref.hash}>
                          View in {ref.explorerName ?? 'explorer'}
                          <Icon name="external" size={12} />
                        </a>
                      ) : (
                        <span className="fact-hash">
                          <code title={ref.hash}>{shortHash(ref.hash)}</code>
                          <CopyButton text={ref.hash} label="Copy" />
                        </span>
                      ),
                    })),
              ...(posted && txn.category.length
                ? [{ label: 'Category', value: betweenWallets(txn) && txn.category.length === 1 ? 'Between your wallets' : txn.category.map((c) => `${c.accountCode} ${c.accountName}`).join(', ') }]
                : []),
              ...(txn.entryId
                ? [
                    {
                      label: 'Journal entry',
                      value: (
                        <Link to={path(`ledger/${txn.entryId}`)} className="link">
                          View the entry
                        </Link>
                      ),
                    },
                  ]
                : []),
            ]}
          />

          {txn.cryptoTransactionId && <CryptoBreakdown id={txn.cryptoTransactionId} />}
          <TransactionFiles txn={txn} canEdit={canPost} />
          {canPost && !txn.cryptoTransactionId && <OnchainEditor txn={txn} />}

          {txn.status === 'proposed' && (
            <Notice tone="accent" title="An agent has proposed how to book this" action={<Link className="btn btn-secondary btn-sm" to={path('proposals')}><span>Review proposals</span></Link>}>
              Approve or reject the proposal to move this transaction along.
            </Notice>
          )}
          {txn.status === 'pending' && <Notice>This transaction has not settled at the bank yet. It can be categorized once it does.</Notice>}
          {closed && postOn && txn.status !== 'excluded' && (
            <Notice tone="warn" icon="close" title={`${monthOf(txn.date)} is closed`}>
              {posted
                ? `Its books are final. A correction reverses it and posts the new category on ${postOn}, so ${monthOf(txn.date)} stays as it was.`
                : `It arrived after the books were closed, or was left when they closed. Posting it dates it ${postOn}, the first open day.`}
            </Notice>
          )}

          {txn.status === 'excluded' && !txn.cryptoTransactionId && (
            <Notice
              title="Excluded from the books"
              action={
                canPost ? (
                  <Button
                    size="sm"
                    busy={doing === 'restore'}
                    onClick={() =>
                      void run('restore', async () => {
                        await api.restore(txn.id);
                        return 'Restored to the review inbox';
                      })
                    }
                  >
                    Restore
                  </Button>
                ) : undefined
              }
            >
              It does not appear in any report. Restoring sends it back to the review inbox.
              <FormError message={action.error} />
            </Notice>
          )}

          {txn.inTransit && !s && <p className="muted">{IN_TRANSIT_NOTE}</p>}

          {txn.status === 'needs_review' && s && (
            <section className="suggestion-box">
              <div className="suggestion-box-head">
                <span className="section-label">Suggestion</span>
                <Badge tone="accent">{methodLabel(s.method)}</Badge>
              </div>
              <p className="suggestion-box-title">
                {s.method === 'transfer' ? 'Transfer between your accounts' : (s.accountName ?? 'No category suggested')}
              </p>
              <p className="muted">{s.reason}</p>
              <div className="suggestion-box-foot">
                <ConfidenceMeter value={s.confidence} />
                {canPost && (s.accountId || s.method === 'transfer') && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon="check"
                    disabled={action.busy}
                    busy={doing === 'accept'}
                    onClick={() =>
                      void run('accept', async () => {
                        const result = await api.acceptSuggestions([txn.id]);
                        if (result.accepted.length === 0) throw new Error(result.skipped[0]?.reason ?? 'The suggestion could not be accepted.');
                        if (result.rule) offer.current = { entryId: result.entryId, rule: result.rule };
                        return 'Suggestion accepted';
                      })
                    }
                  >
                    Accept suggestion
                  </Button>
                )}
              </div>
            </section>
          )}

          {schedule && (
            <ScheduleCard
              schedule={schedule}
              canUndo={canPost}
              busy={doing === 'undo'}
              onUndo={async () => {
                const ok = await confirm({
                  title: 'Undo the amortization?',
                  body: `The ${schedule.months} monthly entries are reversed, and the payment is booked straight to ${schedule.expenseAccountName}.`,
                  confirmLabel: 'Undo',
                });
                if (!ok) return;
                await run(
                  'undo',
                  async () => {
                    await api.undoAmortization(schedule.id);
                    return `Booked straight to ${schedule.expenseAccountName}`;
                  },
                  false,
                );
                seeded.current = false;
                setMode('single');
                await scheduleQuery.reload();
              }}
            />
          )}
          {schedule && <FormError message={action.error} />}

          {editable && (
            <section className="form">
              <div className="section-head">
                <span className="section-label">{posted ? 'Recategorize' : 'Categorize'}</span>
                <Segmented
                  label="How to categorize"
                  value={mode}
                  onChange={setMode}
                  items={[
                    { key: 'single', label: 'One category' },
                    { key: 'split', label: 'Split' },
                    ...(txn.amount < 0 ? [{ key: 'amortize' as const, label: 'Over months' }] : []),
                  ]}
                />
              </div>
              {posted && mode !== 'amortize' && (
                <p className="muted small">Posted entries are never edited. Recategorizing reverses the original entry and posts a corrected one.</p>
              )}

              {mode === 'amortize' ? (
                <AmortizeFields
                  txn={txn}
                  posted={posted}
                  accountId={accountId}
                  onAccount={setAccountId}
                  prepaidId={prepaidId}
                  onPrepaid={setPrepaidId}
                  monthChoice={monthChoice}
                  onMonthChoice={setMonthChoice}
                  customMonths={customMonths}
                  onCustomMonths={setCustomMonths}
                  startMonth={startMonth}
                  onStartMonth={setStartMonth}
                  plan={plan}
                />
              ) : mode === 'single' ? (
                <Field label="Category">
                  <CategoryPicker accounts={accounts} value={accountId} onChange={(aid) => setAccountId(aid)} filter={(a) => a.id !== txn.ledgerAccountId} lead={leadTypes(txn.amount)} placeholder="Choose a category" />
                </Field>
              ) : (
                <div className="splits">
                  {splits.map((line, index) => (
                    <div key={line.key} className="split-row">
                      <CategoryPicker
                        accounts={accounts}
                        value={line.accountId}
                        placeholder="Category"
                        label={`Category for split ${index + 1}`}
                        filter={(a) => a.id !== txn.ledgerAccountId}
                        lead={leadTypes(txn.amount)}
                        onChange={(aid) => setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, accountId: aid } : l)))}
                      />
                      <Input
                        className="num split-amount"
                        inputMode="decimal"
                        placeholder="0.00"
                        aria-label={`Amount for split ${index + 1}`}
                        value={line.amount}
                        onChange={(e) => setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, amount: e.target.value } : l)))}
                        onBlur={() => {
                          const cents = line.amount.trim() ? parseMoney(line.amount) : null;
                          if (cents != null) setSplits((list) => list.map((l) => (l.key === line.key ? { ...l, amount: decimal(Math.abs(cents)) } : l)));
                        }}
                      />
                      <IconButton icon="x" label="Remove this split" disabled={splits.length <= 2} onClick={() => setSplits((list) => list.filter((l) => l.key !== line.key))} />
                    </div>
                  ))}
                  <div className="split-foot">
                    <Button size="sm" variant="ghost" icon="plus" onClick={() => setSplits((list) => [...list, { key: nextKey.current++, accountId: null, amount: remaining > 0 ? decimal(remaining) : '' }])}>
                      Add a split
                    </Button>
                    <span className={cx('split-remaining', remaining === 0 ? 'pos' : 'warn-text')}>
                      {remaining === 0
                        ? `Adds up to ${money(magnitude)}`
                        : remaining > 0
                          ? `${money(remaining)} left to assign`
                          : `${money(-remaining)} over`}
                    </span>
                  </div>
                  {splitCents.some((c) => c === null) && <p className="field-error">Enter amounts as numbers, like 125.00.</p>}
                </div>
              )}

              {tracking.used && (
                <div className="tracking-fields">
                  <TrackingSelect kind="class" options={tracking.classes} value={classId} onChange={setClassId} />
                  <TrackingSelect kind="department" options={tracking.departments} value={departmentId} onChange={setDepartmentId} />
                </div>
              )}
              <Field label={txn.amount < 0 ? 'Vendor' : 'Customer or payer'} optional>
                <Input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Who this was with" />
              </Field>
              <Field label="Memo" optional>
                <Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="A note for the entry" />
              </Field>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
