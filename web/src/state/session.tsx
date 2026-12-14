import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import type { Session } from '@florin/shared';
import { ApiError } from '@florin/shared';
import { client, onUnauthorized } from '../lib/api';
import { createQueryClient } from '../lib/query';

interface SessionValue {
  /** True until the first /me answer. */
  loading: boolean;
  /** Set when the server could not be reached at all, as opposed to "not signed in". */
  error: unknown;
  session: Session | null;
  setSession: (session: Session | null) => void;
  refresh: () => Promise<Session | null>;
  /** Resolves false if the server could not confirm logout. Local data is always cleared. */
  signOut: () => Promise<boolean>;
  /** True after sign-out or expiry, so the next person never inherits the previous user's destination. */
  signedOut: boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

/** Remount the whole private tree on identity changes. Late callbacks only hold the discarded client. */
function SessionQueries({ children }: { children: ReactNode }) {
  const [cache] = useState(createQueryClient);
  useLayoutEffect(() => () => cache.clear(), [cache]);
  return <QueryClientProvider client={cache}>{children}</QueryClientProvider>;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(undefined);
  const version = useRef(0);
  const ended = useRef(false);
  const channel = useRef<BroadcastChannel | null>(null);

  const setSession = useCallback((next: Session | null) => {
    version.current++;
    ended.current = !next;
    setSignedOut(!next);
    setSessionState(next);
    setError(undefined);
    setLoading(false);
  }, []);

  const refresh = useCallback(async (): Promise<Session | null> => {
    // A callback from an unmounted screen must not restore a session while logout is in flight.
    if (ended.current) return null;
    const request = ++version.current;
    try {
      const next = await client.me();
      if (request !== version.current) return null;
      setSession(next);
      return next;
    } catch (err) {
      if (request !== version.current) return null;
      // An initial anonymous visit may still have a deep link. A signed-in 401 ends the session below.
      setError(err instanceof ApiError && err.status === 401 ? undefined : err);
      setLoading(false);
      return null;
    }
  }, [setSession]);

  useEffect(() => {
    if (!signedOut) return;
    try {
      // These preferences contain connection IDs. Keep device-wide appearance preferences.
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('ducat.connection.')) localStorage.removeItem(key);
      }
    } catch {
      // Browser storage may be disabled.
    }
  }, [signedOut]);

  useEffect(() => {
    // The cookie is shared by every open tab. Keep their in-memory caches in sync on logout.
    if (typeof BroadcastChannel !== 'undefined') {
      channel.current = new BroadcastChannel('ducat.session');
      channel.current.onmessage = (event) => {
        if (event.data === 'signed-out') setSession(null);
      };
    }
    void refresh();
    return () => {
      channel.current?.close();
      channel.current = null;
    };
  }, [refresh, setSession]);

  const endSession = useCallback(() => {
    setSession(null);
    channel.current?.postMessage('signed-out');
  }, [setSession]);

  const userId = session?.user.id;
  useLayoutEffect(() => {
    if (!userId) return;
    onUnauthorized(() => endSession());
    return () => onUnauthorized(undefined);
  }, [userId, endSession]);

  const signOut = useCallback(async () => {
    endSession();
    setLoading(true);
    try {
      await client.logOut();
      return true;
    } catch (err) {
      setError(err);
      return false;
    } finally {
      setLoading(false);
    }
  }, [endSession]);

  const value = useMemo(
    () => ({ loading, error, session, setSession, refresh, signOut, signedOut }),
    [loading, error, session, setSession, refresh, signOut, signedOut],
  );
  return (
    <SessionContext.Provider value={value}>
      <SessionQueries key={session?.user.id ?? 'anonymous'}>{children}</SessionQueries>
    </SessionContext.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** Only a path on this site may follow a sign-in; anything else falls back to home. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  if (next.startsWith('/login') || next.startsWith('/signup')) return '/';
  return next;
}
