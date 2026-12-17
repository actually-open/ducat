import { ApiError, formatMoney, type Company, type FlorinEvent } from '@florin/shared';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { fetchQuery, peek, resetCache } from './cache';
import { useNotify } from './notify';
import { queries } from './queries';
import { useApi } from './session';

const POLL_MS = 5000;
/** The API returns at most this many events per call; a full page means there are more. */
const EVENT_PAGE = 200;

interface LiveValue {
  /** The selected company with its counts; null until the first load. */
  company: Company | null;
  currency: string;
  reviewCount: number;
  proposalCount: number;
  /** Viewers can look but not post. */
  canPost: boolean;
  /** Each is bumped when events say that kind of thing changed; use as an effect dependency. */
  transactionsVersion: number;
  proposalsVersion: number;
  ledgerVersion: number;
  /** Bumped by either: for what shows both the bank feed and where it stands in the ledger. */
  booksVersion: number;
  /** False after a poll fails, until one succeeds. */
  online: boolean;
  refreshCounts: () => Promise<void>;
  /** Optimistic nudge, corrected by the next refresh. */
  adjustCounts: (delta: { review?: number; proposals?: number }) => void;
}

const LiveContext = createContext<LiveValue | null>(null);

export function useLive(): LiveValue {
  const value = useContext(LiveContext);
  if (!value) throw new Error('useLive must be used inside LiveProvider');
  return value;
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { notify } = useNotify();
  const [company, setCompany] = useState<Company | null>(() => peek<Company>(queries.company(api).key));
  const [delta, setDelta] = useState({ review: 0, proposals: 0 });
  const [versions, setVersions] = useState({ transactions: 0, proposals: 0, ledger: 0 });
  const [online, setOnline] = useState(true);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const cursor = useRef<number | null>(null);

  const refreshCounts = useCallback(async () => {
    try {
      const next = await api.get();
      setCompany(next);
      setDelta({ review: 0, proposals: 0 });
    } catch {
      // counts are a convenience; the screens surface their own load errors
    }
  }, [api]);

  const adjustCounts = useCallback<LiveValue['adjustCounts']>((d) => {
    setDelta((cur) => ({ review: cur.review + (d.review ?? 0), proposals: cur.proposals + (d.proposals ?? 0) }));
  }, []);

  // this provider is keyed by company: the first counts may already be here from the launch screen, and what was
  // kept for a company goes when it does, since its events stop being followed
  useEffect(() => {
    fetchQuery(queries.company(api), 0).then(setCompany, () => undefined);
    return resetCache;
  }, [api]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => sub.remove();
  }, []);

  const currency = company?.baseCurrency ?? 'USD';

  const handle = useCallback(
    (events: FlorinEvent[]) => {
      if (events.length === 0) return;
      let transactions = false;
      let proposals = false;
      let ledger = false;
      let balances = false;
      const needsInput: FlorinEvent[] = [];
      const proposed: FlorinEvent[] = [];
      for (const e of events) {
        if (e.type.startsWith('transaction.') || e.type === 'connection.synced' || e.type === 'books.restored' || e.type === 'wallet.deleted') transactions = true;
        if (e.type.startsWith('proposal.')) proposals = true;
        // what a wallet is worth shows in the cash summary and on Accounts, which both follow the ledger's version
        if (e.type === 'connection.balances') balances = true;
        if (e.type === 'entry.posted' || e.type === 'books.restored' || e.type === 'wallet.deleted' || e.type === 'transaction.posted' || e.type === 'proposal.resolved') ledger = true;
        if (e.type === 'transaction.needs_input') needsInput.push(e);
        if (e.type === 'proposal.created') proposed.push(e);
      }
      if (transactions || proposals || ledger || balances) {
        setVersions((v) => ({
          transactions: v.transactions + (transactions ? 1 : 0),
          proposals: v.proposals + (proposals ? 1 : 0),
          ledger: v.ledger + (ledger || balances ? 1 : 0),
        }));
      }
      if (transactions || proposals) void refreshCounts();

      if (proposed.length > 0 && needsInput.length > 0) {
        notify({
          tone: 'info',
          title: 'New activity',
          body: `${count(proposed.length, 'proposal')} and ${count(needsInput.length, 'transaction')} need you`,
          href: '/',
        });
      } else if (proposed.length === 1) {
        const p = proposed[0]!.payload ?? {};
        notify({
          tone: 'info',
          title: `${p.actor ?? 'An agent'} proposed a change`,
          body: typeof p.summary === 'string' ? p.summary : undefined,
          href: '/review?show=proposals',
        });
      } else if (proposed.length > 1) {
        notify({ tone: 'info', title: `${proposed.length} new proposals`, body: 'Waiting for your approval', href: '/review?show=proposals' });
      } else if (needsInput.length === 1) {
        const p = needsInput[0]!.payload ?? {};
        const amount = typeof p.amount === 'number' ? formatMoney(p.amount, currency, { sign: true }) : null;
        notify({
          tone: 'info',
          title: 'Needs a category',
          body: [p.description, amount, p.sourceAccountName].filter(Boolean).join(' · '),
          href: typeof p.transactionId === 'string' ? `/transaction/${p.transactionId}` : '/review',
        });
      } else if (needsInput.length > 1) {
        notify({
          tone: 'info',
          title: `${needsInput.length} transactions need a category`,
          body: 'Open Review to categorize them',
          href: '/review?show=transactions',
        });
      }
    },
    [currency, notify, refreshCounts],
  );
  // the poll loop reads the newest handler without restarting when it changes
  const handleRef = useRef(handle);
  handleRef.current = handle;

  useEffect(() => {
    if (!foreground) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        if (cursor.current === null) {
          // first call: learn where the stream is, without replaying history
          cursor.current = (await fetchQuery(queries.events(api), 0)).latest;
        } else {
          let more = true;
          while (more && !stopped) {
            const batch = await api.events(cursor.current);
            if (stopped) return;
            cursor.current = Math.max(cursor.current, batch.latest);
            handleRef.current(batch.events);
            more = batch.events.length >= EVENT_PAGE;
          }
        }
        if (!stopped) setOnline(true);
      } catch (err) {
        // a 401 signs the user out through the client; anything else is a blip
        if (!stopped && !(err instanceof ApiError && err.status === 401)) setOnline(false);
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    void tick();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [api, foreground]);

  const value = useMemo<LiveValue>(
    () => ({
      company,
      currency,
      reviewCount: Math.max(0, (company?.counts.needs_review ?? 0) + delta.review),
      proposalCount: Math.max(0, (company?.counts.openProposals ?? 0) + delta.proposals),
      canPost: company ? company.role !== 'viewer' : true,
      transactionsVersion: versions.transactions,
      proposalsVersion: versions.proposals,
      ledgerVersion: versions.ledger,
      booksVersion: versions.transactions + versions.ledger,
      online,
      refreshCounts,
      adjustCounts,
    }),
    [company, currency, delta, versions, online, refreshCounts, adjustCounts],
  );

  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
