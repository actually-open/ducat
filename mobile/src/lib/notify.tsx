import type { Href } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export interface Notice {
  id: number;
  tone: 'info' | 'success' | 'error';
  title: string;
  body?: string;
  /** Where tapping the banner goes. */
  href?: Href;
  /** One thing to do about it, shown as a button on the banner. */
  action?: { label: string; onPress: () => void };
  /** A second, under the first. */
  secondAction?: { label: string; onPress: () => void };
}

interface NotifyValue {
  notice: Notice | null;
  notify: (notice: Omit<Notice, 'id'>) => void;
  dismiss: () => void;
}

const NotifyContext = createContext<NotifyValue | null>(null);

export function useNotify(): NotifyValue {
  const value = useContext(NotifyContext);
  if (!value) throw new Error('useNotify must be used inside NotifyProvider');
  return value;
}

/** One banner at a time; a newer one replaces the one showing. */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const nextId = useRef(1);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setNotice(null);
  }, []);

  const notify = useCallback((input: Omit<Notice, 'id'>) => {
    if (timer.current) clearTimeout(timer.current);
    setNotice({ ...input, id: nextId.current++ });
    // confirmations pass quickly; errors and anything that leads somewhere stay long enough to read and tap
    timer.current = setTimeout(() => setNotice(null), input.tone === 'error' || input.href || input.action ? 8000 : 4000);
  }, []);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const value = useMemo(() => ({ notice, notify, dismiss }), [notice, notify, dismiss]);
  return <NotifyContext.Provider value={value}>{children}</NotifyContext.Provider>;
}
