import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Session } from '@florin/shared';
import { ApiError } from '@florin/shared';
import { client, onUnauthorized } from '../lib/api';

interface SessionValue {
  /** True until the first /me answer. */
  loading: boolean;
  /** Set when the server could not be reached at all, as opposed to "not signed in". */
  error: unknown;
  session: Session | null;
  setSession: (session: Session | null) => void;
  refresh: () => Promise<Session | null>;
  signOut: () => Promise<void>;
  /** True after a deliberate sign-out, so the sign-in page does not send the next person to the last one's page. */
  signedOut: boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(undefined);

  const setSession = useCallback((next: Session | null) => {
    setSessionState(next);
    if (next) setSignedOut(false);
  }, []);

  const refresh = useCallback(async (): Promise<Session | null> => {
    try {
      const next = await client.me();
      setSession(next);
      setError(undefined);
      return next;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setSession(null);
        setError(undefined);
      } else setError(err);
      return null;
    } finally {
      setLoading(false);
    }
  }, [setSession]);

  useEffect(() => {
    onUnauthorized(() => setSession(null));
    void refresh();
    return () => onUnauthorized(() => {});
  }, [refresh, setSession]);

  const signOut = useCallback(async () => {
    try {
      await client.logOut();
    } finally {
      setSignedOut(true);
      setSession(null);
    }
  }, [setSession]);

  const value = useMemo(
    () => ({ loading, error, session, setSession, refresh, signOut, signedOut }),
    [loading, error, session, setSession, refresh, signOut, signedOut],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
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
