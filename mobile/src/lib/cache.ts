/**
 * What the server last said, kept in memory so a screen opens on it instead of waiting. Several screens can
 * read one answer, and a request already on its way is shared rather than sent twice.
 *
 * Never written to the phone: these are somebody's books. It is emptied when they sign out or change company.
 */
export interface Query<T> {
  /** Names the answer. Two queries with one key must ask for the same thing. */
  key: string;
  load: () => Promise<T>;
}

interface Entry {
  data: unknown;
  has: boolean;
  /** What the answer, or the request on its way, is current for; undefined when it has to be asked again. */
  version: number | undefined;
  pending: Promise<unknown> | null;
}

let entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();

function emit(key: string) {
  listeners.get(key)?.forEach((listener) => listener());
}

function entryFor(key: string): Entry {
  let entry = entries.get(key);
  if (!entry) {
    entry = { data: null, has: false, version: undefined, pending: null };
    entries.set(key, entry);
  }
  return entry;
}

export function subscribe(key: string, listener: () => void): () => void {
  const set = listeners.get(key) ?? new Set();
  set.add(listener);
  listeners.set(key, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(key);
  };
}

/** The last answer, or null if there is none yet. */
export function peek<T>(key: string): T | null {
  const entry = entries.get(key);
  return entry?.has ? (entry.data as T) : null;
}

export function put<T>(key: string, data: T): void {
  const entry = entryFor(key);
  entry.data = data;
  entry.has = true;
  emit(key);
}

/**
 * The answer for `version`: the one already here, the one on its way, or a new request. `force` always asks
 * again. An older, slower answer never replaces a newer one, and a failed request leaves the last answer alone.
 */
export function fetchQuery<T>(query: Query<T>, version: number, force = false): Promise<T> {
  const entry = entryFor(query.key);
  if (!force && entry.version === version) {
    if (entry.pending) return entry.pending as Promise<T>;
    if (entry.has) return Promise.resolve(entry.data as T);
  }
  const pending: Promise<T> = query.load().then(
    (data) => {
      // emptied or asked again since: this answer is nobody's
      if (entries.get(query.key) === entry && entry.pending === pending) {
        entry.pending = null;
        put(query.key, data);
      }
      return data;
    },
    (err: unknown) => {
      if (entry.pending === pending) {
        entry.pending = null;
        entry.version = undefined;
      }
      throw err;
    },
  );
  entry.version = version;
  entry.pending = pending;
  return pending;
}

/** Forget everything, including whatever is still on its way. */
export function resetCache(): void {
  entries = new Map();
}
