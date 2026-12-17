import { formatMoney, type Account, type RuleOffer, type SimilarWaiting, type SourceTransaction, transactionTitle } from '@florin/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { fetchQuery, peek } from './cache';
import { useLive } from './live';
import { useNotify } from './notify';
import { queries, REVIEW_PAGE as PAGE } from './queries';
import { describeError, useApi } from './session';

/** Upper bound on a silent refresh, so a long scroll does not turn into a huge request. */
const REFRESH_CAP = 200;

export type Resolution =
  | { kind: 'accept' }
  | { kind: 'categorize'; account: Pick<Account, 'id' | 'name'> }
  | { kind: 'exclude' };

interface ReviewValue {
  items: SourceTransaction[];
  /** How many are waiting on the server, including those not loaded yet. */
  total: number;
  /** True until the first page arrives. */
  loading: boolean;
  refreshing: boolean;
  loadingMore: boolean;
  error: string | null;
  hasMore: boolean;
  refresh: () => Promise<void>;
  loadMore: () => void;
  /** Remove the transaction from the inbox now and tell the server; put it back if that fails. */
  resolve: (txn: SourceTransaction, resolution: Resolution) => void;
  accounts: Account[] | null;
  accountsError: string | null;
  loadAccounts: () => void;
}

const ReviewContext = createContext<ReviewValue | null>(null);

export function useReview(): ReviewValue {
  const value = useContext(ReviewContext);
  if (!value) throw new Error('useReview must be used inside ReviewProvider');
  return value;
}

/** Newest first; ties keep a stable order by id. */
function byNewest(a: SourceTransaction, b: SourceTransaction): number {
  return a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function ReviewProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { adjustCounts, refreshCounts, transactionsVersion } = useLive();
  const { notify } = useNotify();

  // the first page may already be here from the launch screen
  const [ahead] = useState(() => peek<{ transactions: SourceTransaction[]; total: number }>(queries.review(api).key));
  const [items, setItems] = useState<SourceTransaction[]>(ahead?.transactions ?? []);
  const [total, setTotal] = useState(ahead?.total ?? 0);
  const [loading, setLoading] = useState(!ahead);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);

  /** Ids sent to the server and not yet confirmed; a refresh must not bring them back. */
  const inFlight = useRef(new Set<string>());
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const busy = useRef(false);
  const accountsLoading = useRef(false);

  /** Re-read from the top, keeping about as many rows as are on screen. */
  const reload = useCallback(async (first = false) => {
    const limit = Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length));
    const page = first
      ? await fetchQuery(queries.review(api), 0)
      : await api.transactions({ status: 'needs_review', limit, offset: 0 });
    const fresh = page.transactions.filter((t) => !inFlight.current.has(t.id));
    setItems(fresh);
    setTotal(Math.max(fresh.length, page.total - (page.transactions.length - fresh.length)));
    setError(null);
  }, [api]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([reload(), refreshCounts()]);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRefreshing(false);
    }
  }, [reload, refreshCounts]);

  // first load, then a quiet re-read whenever events say transactions changed
  useEffect(() => {
    let cancelled = false;
    reload(transactionsVersion === 0)
      .catch((err) => {
        if (!cancelled) setError(describeError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload, transactionsVersion]);

  const hasMore = items.length < total;

  const loadMore = useCallback(() => {
    if (busy.current || itemsRef.current.length >= total) return;
    busy.current = true;
    setLoadingMore(true);
    // rows being resolved right now still count on the server, so skip past them too
    const offset = itemsRef.current.length + inFlight.current.size;
    api
      .transactions({ status: 'needs_review', limit: PAGE, offset })
      .then((page) => {
        setItems((cur) => {
          const seen = new Set(cur.map((t) => t.id));
          const added = page.transactions.filter((t) => !seen.has(t.id) && !inFlight.current.has(t.id));
          return [...cur, ...added];
        });
        setTotal(Math.max(0, page.total - inFlight.current.size));
        setError(null);
      })
      .catch((err) => setError(describeError(err)))
      .finally(() => {
        busy.current = false;
        setLoadingMore(false);
      });
  }, [api, total]);

  /** Post everything else waiting from the same merchant to the category just chosen. */
  const postRest = useCallback(
    (similar: SimilarWaiting) => {
      const ids = similar.ids.filter((id) => !inFlight.current.has(id));
      if (ids.length === 0) return;
      for (const id of ids) inFlight.current.add(id);
      const gone = new Set(ids);
      setItems((cur) => cur.filter((t) => !gone.has(t.id)));
      setTotal((n) => Math.max(0, n - ids.length));
      adjustCounts({ review: -ids.length });
      const settle = () => {
        for (const id of ids) inFlight.current.delete(id);
      };
      api
        .acceptSuggestions(ids)
        .then((result) => {
          settle();
          const n = result.accepted.length;
          notify({
            tone: n ? 'success' : 'error',
            title: n ? `Posted ${n} to ${similar.accountName}` : 'Nothing was posted',
            body: result.skipped.length ? `${result.skipped.length} skipped: ${result.skipped[0]!.reason}` : similar.merchant,
          });
          // whatever was skipped is still waiting: read the inbox again rather than guess
          if (result.skipped.length) void refresh();
        })
        .catch((err) => {
          settle();
          notify({ tone: 'error', title: `Not saved: ${similar.merchant}`, body: describeError(err) });
          void refresh();
        });
    },
    [api, adjustCounts, notify, refresh],
  );

  /** Make the rule offered after a decision: it goes to work on what is waiting straight away. */
  const makeRule = useCallback(
    (offer: RuleOffer) => {
      api
        .createRule({ name: offer.name, conditions: offer.conditions, actions: { accountId: offer.accountId } })
        .then((made) => {
          const { posted, suggested } = made.applied;
          notify({
            tone: 'success',
            title: `Rule made: ${offer.conditions.textContains} goes to ${offer.accountName}`,
            body: posted ? `Posted ${posted} waiting` : suggested ? `Suggested for ${suggested} waiting` : 'From now on',
          });
          if (posted || suggested) void refresh();
        })
        .catch((err) => notify({ tone: 'error', title: 'The rule was not made', body: describeError(err) }));
    },
    [api, notify, refresh],
  );

  const resolve = useCallback<ReviewValue['resolve']>(
    (txn, resolution) => {
      if (inFlight.current.has(txn.id)) return;
      inFlight.current.add(txn.id);
      setItems((cur) => cur.filter((t) => t.id !== txn.id));
      setTotal((n) => Math.max(0, n - 1));
      adjustCounts({ review: -1 });

      const name = transactionTitle(txn);
      const what = `${name} · ${formatMoney(txn.amount, txn.currency, { sign: true })}`;

      const request: Promise<{ done: string; similar?: SimilarWaiting | null; rule?: RuleOffer | null }> =
        resolution.kind === 'exclude'
          ? api.exclude(txn.id).then(() => ({ done: 'Excluded from the books' }))
          : resolution.kind === 'categorize'
            ? api
                .categorize(txn.id, { accountId: resolution.account.id })
                .then((posted) => ({ done: `Categorized as ${resolution.account.name}`, similar: posted.similar, rule: posted.rule }))
            : api.acceptSuggestions([txn.id]).then((result) => {
                if (!result.accepted.includes(txn.id)) {
                  throw new Error(result.skipped.find((s) => s.id === txn.id)?.reason ?? 'The suggestion could not be accepted.');
                }
                return {
                  done: txn.suggestion?.accountName ? `Categorized as ${txn.suggestion.accountName}` : 'Suggestion accepted',
                  similar: result.similar,
                  rule: result.rule,
                };
              });

      request
        .then(({ done, similar, rule }) => {
          inFlight.current.delete(txn.id);
          const more = similar?.ids.length ?? 0;
          const postAll = similar ? { label: more === 1 ? 'Post it too' : `Post all ${more}`, onPress: () => postRest(similar) } : undefined;
          // the rule that would make this decision every time, offered, never made unasked
          const always = rule ? { label: 'Always do this', onPress: () => makeRule(rule) } : undefined;
          notify({
            tone: 'success',
            title: done,
            // one decision can clear the rest from that merchant
            body:
              [similar ? `${more} more from ${similar.merchant} ${more === 1 ? 'is' : 'are'} waiting.` : '', rule ? `Put ${rule.conditions.textContains} in ${rule.accountName} every time?` : '']
                .filter(Boolean)
                .join(' ') || what,
            action: postAll ?? always,
            secondAction: postAll ? always : undefined,
          });
        })
        .catch((err) => {
          inFlight.current.delete(txn.id);
          // back where it was, so nothing looks handled that is not
          setItems((cur) => (cur.some((t) => t.id === txn.id) ? cur : [...cur, txn].sort(byNewest)));
          setTotal((n) => n + 1);
          adjustCounts({ review: 1 });
          notify({ tone: 'error', title: `Not saved: ${name}`, body: describeError(err), href: `/transaction/${txn.id}` });
        });
    },
    [api, adjustCounts, notify, postRest, makeRule],
  );

  const loadAccounts = useCallback(() => {
    if (accountsLoading.current) return;
    accountsLoading.current = true;
    setAccountsError(null);
    api
      .accounts()
      .then(setAccounts)
      .catch((err) => setAccountsError(describeError(err)))
      .finally(() => {
        accountsLoading.current = false;
      });
  }, [api]);

  const value = useMemo<ReviewValue>(
    () => ({
      items,
      total,
      loading,
      refreshing,
      loadingMore,
      error,
      hasMore,
      refresh,
      loadMore,
      resolve,
      accounts,
      accountsError,
      loadAccounts,
    }),
    [items, total, loading, refreshing, loadingMore, error, hasMore, refresh, loadMore, resolve, accounts, accountsError, loadAccounts],
  );

  return <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>;
}
