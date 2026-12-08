import { formatMoney, type Account, type SourceTransaction } from '@florin/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { useLive } from './live';
import { useNotify } from './notify';
import { describeError, useApi } from './session';

const PAGE = 25;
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
  const live = useLive();
  const { notify } = useNotify();

  const [items, setItems] = useState<SourceTransaction[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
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
  const reload = useCallback(async () => {
    const limit = Math.min(REFRESH_CAP, Math.max(PAGE, itemsRef.current.length));
    const page = await api.transactions({ status: 'needs_review', limit, offset: 0 });
    const fresh = page.transactions.filter((t) => !inFlight.current.has(t.id));
    setItems(fresh);
    setTotal(Math.max(fresh.length, page.total - (page.transactions.length - fresh.length)));
    setError(null);
  }, [api]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([reload(), live.refreshCounts()]);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRefreshing(false);
    }
  }, [reload, live.refreshCounts]);

  // first load, then a quiet re-read whenever events say transactions changed
  useEffect(() => {
    let cancelled = false;
    reload()
      .catch((err) => {
        if (!cancelled) setError(describeError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reload, live.transactionsVersion]);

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

  const resolve = useCallback<ReviewValue['resolve']>(
    (txn, resolution) => {
      if (inFlight.current.has(txn.id)) return;
      inFlight.current.add(txn.id);
      setItems((cur) => cur.filter((t) => t.id !== txn.id));
      setTotal((n) => Math.max(0, n - 1));
      live.adjustCounts({ review: -1 });

      const name = txn.merchantName ?? txn.description;
      const what = `${name} · ${formatMoney(txn.amount, txn.currency, { sign: true })}`;

      const request: Promise<string> =
        resolution.kind === 'exclude'
          ? api.exclude(txn.id).then(() => 'Excluded from the books')
          : resolution.kind === 'categorize'
            ? api.categorize(txn.id, { accountId: resolution.account.id }).then(() => `Categorized as ${resolution.account.name}`)
            : api.acceptSuggestions([txn.id]).then((result) => {
                if (!result.accepted.includes(txn.id)) {
                  throw new Error(result.skipped.find((s) => s.id === txn.id)?.reason ?? 'The suggestion could not be accepted.');
                }
                return txn.suggestion?.accountName ? `Categorized as ${txn.suggestion.accountName}` : 'Suggestion accepted';
              });

      request
        .then((done) => {
          inFlight.current.delete(txn.id);
          notify({ tone: 'success', title: done, body: what });
        })
        .catch((err) => {
          inFlight.current.delete(txn.id);
          // back where it was, so nothing looks handled that is not
          setItems((cur) => (cur.some((t) => t.id === txn.id) ? cur : [...cur, txn].sort(byNewest)));
          setTotal((n) => n + 1);
          live.adjustCounts({ review: 1 });
          notify({ tone: 'error', title: `Not saved: ${name}`, body: describeError(err), href: `/transaction/${txn.id}` });
        });
    },
    [api, live.adjustCounts, notify],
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
