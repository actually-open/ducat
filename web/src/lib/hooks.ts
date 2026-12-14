import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery as useTanstackQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@florin/shared';
import { errorMessage } from './api';
import { isVersion, queryKeyOf, useQueryScope } from './query';

export interface Query<T> {
  data: T | undefined;
  error: unknown;
  /** True until the first result (or error) arrives. */
  loading: boolean;
  /** True while a newer result is on its way and the previous one is still shown. */
  refreshing: boolean;
  reload: () => Promise<void>;
  setData: (data: T) => void;
}

/**
 * Fetch what `fn` returns, through the app's cache: a result seen before shows at once and refreshes behind
 * it, the previous result stays on screen while a new ask loads, and a slow response never overwrites a newer
 * one. `deps` are what is asked for; a topic version among them (or in `quiet`) says which topics the query
 * reads, and a change to that topic refreshes it in place.
 */
export function useQuery<T>(fn: () => Promise<T>, deps: readonly unknown[], enabled = true, quiet: readonly unknown[] = []): Query<T> {
  const scope = useQueryScope();
  const queryClient = useQueryClient();
  const latest = useRef(fn);
  latest.current = fn;
  const { key, topics } = queryKeyOf(scope, fn, [...deps, ...quiet.filter(isVersion)]);
  const query = useTanstackQuery<T>({
    queryKey: key,
    queryFn: () => latest.current(),
    enabled,
    meta: { topics },
    placeholderData: keepPreviousData,
  });
  // a reload asked for here shows as a refresh; one the event stream started does not
  const [reloading, setReloading] = useState(false);
  const refetch = query.refetch;
  const reload = useCallback(async () => {
    setReloading(true);
    try {
      await refetch();
    } finally {
      setReloading(false);
    }
  }, [refetch]);
  const keyRef = useRef(key);
  keyRef.current = key;
  const setData = useCallback((data: T) => void queryClient.setQueryData(keyRef.current, data), [queryClient]);
  // A failed authorization check must hide the previous result even on a background refresh.
  const denied = query.error instanceof ApiError && [401, 403, 404].includes(query.error.status);
  const data = denied ? undefined : query.data;
  return {
    data,
    error: data === undefined ? (query.error ?? undefined) : undefined,
    loading: enabled && data === undefined && query.error == null,
    refreshing: data !== undefined && (query.isPlaceholderData || (reloading && query.isFetching)),
    reload,
    setData,
  };
}

/**
 * Call fn every `ms` while `active`, waiting for each call to finish before the next is scheduled, and
 * skipping turns while the tab is hidden. A fixed interval piled requests up when the server was slow.
 */
export function usePolling(fn: () => Promise<unknown>, ms: number, active: boolean): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState !== 'hidden') {
        try {
          await latest.current();
        } catch {
          // the next turn tries again
        }
      }
      if (!stopped) timer = setTimeout(tick, ms);
    };
    timer = setTimeout(tick, ms);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, ms]);
}

export function useDebounced<T>(value: T, ms = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

let overlays = 0;
/** Modals and drawers count themselves so page shortcuts stay quiet underneath them. */
export function useOverlayLock(active = true): void {
  useEffect(() => {
    if (!active) return;
    overlays++;
    return () => {
      overlays--;
    };
  }, [active]);
}
export const overlayOpen = (): boolean => overlays > 0;

const isEditable = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
};

/** Single-key page shortcuts. Ignored while typing, with a modifier held, or under an overlay. */
export function useHotkeys(keys: Record<string, (e: KeyboardEvent) => void>, enabled = true): void {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isEditable(e.target) || overlayOpen()) return;
      const handler = latest.current[e.key];
      if (handler) {
        e.preventDefault();
        handler(e);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/** The element's content-box width, tracked as it resizes. */
export function useWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(Math.round(w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/**
 * Read and write the query string as a flat record. Setting a key to '' or
 * null removes it, so default views keep clean URLs.
 */
export function useQueryParams(): [URLSearchParams, (patch: Record<string, string | null | undefined>, replace?: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const set = useCallback(
    (patch: Record<string, string | null | undefined>, replace = true) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          for (const [key, value] of Object.entries(patch)) {
            if (value == null || value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace },
      );
    },
    [setParams],
  );
  return [params, set];
}

/** Run an async action with a busy flag and a captured error message. */
export function useAction(): {
  busy: boolean;
  error: string | null;
  setError: (message: string | null) => void;
  run: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
} {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      if (alive.current) setError(errorMessage(err));
      return undefined;
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);
  return useMemo(() => ({ busy, error, setError, run }), [busy, error, run]);
}

export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    document.title = title ? `${title} · Ducat` : 'Ducat';
  }, [title]);
}
