import { useCallback, useEffect, useRef, useState } from 'react';

import { describeError } from './session';

interface Loaded<T> {
  data: T | null;
  /** Set when the latest attempt failed; earlier data, if any, is kept. */
  error: string | null;
  /** True until the first attempt settles. */
  loading: boolean;
  /** True during a pull-to-refresh. */
  refreshing: boolean;
  refresh: () => Promise<void>;
  setData: (update: (current: T | null) => T | null) => void;
}

/**
 * Load on mount, quietly again whenever `version` changes, and on demand.
 * A slower, older response never overwrites a newer one.
 */
export function useLoad<T>(load: () => Promise<T>, version: unknown = 0): Loaded<T> {
  const [data, setDataState] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const loadRef = useRef(load);
  loadRef.current = load;
  const sequence = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async () => {
    const mine = ++sequence.current;
    try {
      const next = await loadRef.current();
      if (mounted.current && mine === sequence.current) {
        setDataState(next);
        setError(null);
      }
    } catch (err) {
      if (mounted.current && mine === sequence.current) setError(describeError(err));
    }
  }, []);

  useEffect(() => {
    void run().finally(() => {
      if (mounted.current) setLoading(false);
    });
  }, [run, version]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await run();
    if (mounted.current) setRefreshing(false);
  }, [run]);

  const setData = useCallback((update: (current: T | null) => T | null) => setDataState(update), []);

  return { data, error, loading, refreshing, refresh, setData };
}
