import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import { fetchQuery, peek, put, subscribe, type Query } from './cache';
import { describeError } from './session';

interface Loaded<T> {
  data: T | null;
  /** Set when the latest attempt failed; earlier data, if any, is kept. */
  error: string | null;
  /** True until there is something to show or the first attempt settles. */
  loading: boolean;
  /** True during a pull-to-refresh. */
  refreshing: boolean;
  refresh: () => Promise<void>;
  setData: (update: (current: T | null) => T | null) => void;
}

/**
 * The answer to a query, from the cache when it is there (see cache.ts), quietly asked again whenever `version`
 * changes, and on demand. Every screen reading the same query sees the same answer change.
 */
export function useLoad<T>(query: Query<T>, version = 0): Loaded<T> {
  const { key } = query;
  const read = () => peek<T>(key);
  const data = useSyncExternalStore(
    useCallback((listener) => subscribe(key, listener), [key]),
    read,
    read,
  );
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let current = true;
    fetchQuery(query, version)
      .then(
        () => current && setError(null),
        (err: unknown) => current && setError(describeError(err)),
      )
      .finally(() => current && setSettled(true));
    return () => {
      current = false;
    };
    // the key says what the query asks for
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await fetchQuery(query, version, true);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
    setRefreshing(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);

  const setData = useCallback((update: (current: T | null) => T | null) => put(key, update(peek<T>(key))), [key]);

  return { data, error, loading: data === null && !settled, refreshing, refresh, setData };
}
