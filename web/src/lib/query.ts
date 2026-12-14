import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@florin/shared';
import { createContext, useContext } from 'react';

/**
 * Each signed-in session has its own cache. A page seen before opens at once and refreshes behind the scenes;
 * the live event stream and invalidate() mark what changed, so nothing waits on a timer to be right.
 */
export const createQueryClient = () => new QueryClient({
  defaultOptions: {
    queries: {
      // what the event stream has not said changed is good for a minute; after that it is shown and refreshed
      staleTime: 60_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: true,
      // a 4xx will not get better by asking again
      retry: (failures, error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
    },
  },
});

/**
 * A topic's version, as the company state hands it out. Put in a query's deps it says which topics the query
 * reads: it is left out of the cache key, and a change to the topic refreshes the query where it stands.
 */
export interface Version {
  readonly topic: string;
  readonly n: number;
}
export const isVersion = (v: unknown): v is Version =>
  typeof v === 'object' && v !== null && 'topic' in v && 'n' in v && Object.keys(v).length === 2;

/** What every key starts with: the company being looked at, so two companies never share an entry. */
export const QueryScope = createContext<string>('');
export const useQueryScope = (): string => useContext(QueryScope);

const objectIds = new WeakMap<object, number>();
let nextObjectId = 0;

/** A dep as it goes into a key: a client by what it is for, any other object by its identity. */
function keyPart(dep: unknown): unknown {
  if (dep === null || dep === undefined || typeof dep !== 'object') return typeof dep === 'function' ? `fn:${dep.toString()}` : dep;
  if ('cacheKey' in dep && typeof (dep as { cacheKey: unknown }).cacheKey === 'string') return (dep as { cacheKey: string }).cacheKey;
  if (Array.isArray(dep)) return dep.map(keyPart);
  let id = objectIds.get(dep);
  if (id === undefined) objectIds.set(dep, (id = ++nextObjectId));
  return `obj:${id}`;
}

/**
 * The cache key for a fetch: the scope, the fetch's own source (the same call from two screens shares one
 * entry) and what it is asked for. Versions are left out; they are the topics it reads.
 */
export function queryKeyOf(scope: string, fn: () => unknown, deps: readonly unknown[]): { key: unknown[]; topics: string[] } {
  const topics: string[] = [];
  const parts: unknown[] = [];
  for (const dep of deps) {
    if (isVersion(dep)) topics.push(dep.topic);
    else parts.push(keyPart(dep));
  }
  return { key: [scope, fn.toString(), ...parts], topics };
}

/** Fetch ahead of a visit, into the same entry the screen will read; does nothing when it is already fresh. */
export function prefetch(queryClient: QueryClient, scope: string, fn: () => Promise<unknown>, deps: readonly unknown[]): Promise<void> {
  const { key, topics } = queryKeyOf(scope, fn, deps);
  return queryClient.prefetchQuery({ queryKey: key, queryFn: fn, meta: { topics } });
}

/**
 * Refresh every query that reads one of these topics: those on screen now, the rest when next shown. Not held
 * to one scope: the company's own queries sit outside it, and marking another company's entries stale costs
 * nothing until they are looked at.
 */
export function invalidateTopics(queryClient: QueryClient, topics: readonly string[]): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: (q) => ((q.meta?.topics as string[] | undefined) ?? []).some((t) => topics.includes(t)),
  });
}
