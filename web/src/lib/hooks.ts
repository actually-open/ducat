import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { errorMessage } from './api';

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
 * Fetch on mount and whenever `deps` change. The previous result stays on
 * screen while the next one loads, and a slow response never overwrites a
 * newer one.
 */
/**
 * quiet: deps that fetch again without showing it, such as the version a live event bumps; a list that
 * dimmed on every event flashes while a sync or a fix run is sending them.
 */
export function useQuery<T>(fn: () => Promise<T>, deps: readonly unknown[], enabled = true, quiet: readonly unknown[] = []): Query<T> {
  const [state, setState] = useState<{ data?: T; error?: unknown; busy: boolean; shown?: boolean }>({ busy: enabled });
  const seq = useRef(0);
  const latest = useRef(fn);
  latest.current = fn;
  const lastDeps = useRef<readonly unknown[] | null>(null);

  const run = useCallback(async (shown = true) => {
    const id = ++seq.current;
    setState((s) => ({ ...s, busy: true, shown }));
    try {
      const data = await latest.current();
      if (id === seq.current) setState({ data, busy: false });
    } catch (error) {
      if (id === seq.current) setState((s) => ({ data: s.data, error, busy: false }));
    }
  }, []);

  useEffect(() => {
    // only a change to what is asked for shows; a change to a quiet dep alone refreshes in place
    const was = lastDeps.current;
    const changed = !was || was.length !== deps.length || deps.some((d, i) => !Object.is(d, was[i]));
    lastDeps.current = deps;
    if (enabled) void run(changed);
    return () => {
      seq.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, ...quiet, enabled, run]);

  const setData = useCallback((data: T) => setState({ data, busy: false }), []);

  return {
    data: state.data,
    error: state.data === undefined ? state.error : undefined,
    loading: state.busy && state.data === undefined && state.error === undefined,
    refreshing: state.busy && state.data !== undefined && state.shown !== false,
    reload: () => run(true),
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
