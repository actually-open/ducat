import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Account, Company, CompanyClient, EventType, FlorinEvent } from '@florin/shared';
import { ApiError, formatMoney } from '@florin/shared';
import { useQueryClient } from '@tanstack/react-query';
import { client } from '../lib/api';
import { plural, setDefaultTimeZone } from '../lib/format';
import { useQuery } from '../lib/hooks';
import { invalidateTopics, QueryScope, type Version } from '../lib/query';
import { useToast } from '../ui/overlay';
import { EmptyState, ErrorState, LinkButton, Spinner } from '../ui/primitives';

/** Groups of data that go stale together. Screens put the versions they depend on in their query deps. */
export type Topic = 'transactions' | 'entries' | 'proposals' | 'connections' | 'periods' | 'accounts' | 'rules';

const TOPICS: Topic[] = ['transactions', 'entries', 'proposals', 'connections', 'periods', 'accounts', 'rules'];

/** Which topics a server event makes stale. */
const EVENT_TOPICS: Record<EventType, Topic[]> = {
  'transaction.new': ['transactions'],
  'transaction.needs_input': ['transactions'],
  'transaction.posted': ['transactions', 'entries'],
  'entry.posted': ['entries'],
  'proposal.created': ['proposals', 'transactions'],
  'proposal.resolved': ['proposals', 'transactions', 'entries', 'rules', 'accounts'],
  'connection.error': ['connections'],
  'connection.synced': ['connections', 'transactions'],
  'connection.balances': ['connections'],
  'balance.low': ['connections'],
  'period.locked': ['periods', 'proposals', 'transactions'],
  'period.reopened': ['periods', 'transactions'],
  'books.restored': ['transactions', 'entries', 'proposals', 'connections'],
  'wallet.deleted': ['connections', 'accounts', 'transactions', 'entries', 'proposals'],
  'fix.finished': ['proposals', 'transactions', 'entries', 'connections'],
};

interface CompanyValue {
  api: CompanyClient;
  company: Company;
  currency: string;
  /** Owners and accountants can post; viewers can only read. */
  canPost: boolean;
  isOwner: boolean;
  /** Every account, inactive ones included, for pickers and name lookups. */
  accounts: Account[];
  accountById: Map<string, Account>;
  /** Put the ones a query reads in its deps: they are its topics, and a change to one refreshes it in place. */
  versions: Record<Topic, Version>;
  /** Mark topics stale after a change made here; counts refresh too. */
  invalidate: (...topics: Topic[]) => void;
  refreshCompany: () => Promise<void>;
  setCompany: (company: Company) => void;
  /** Change the counts shown at once, ahead of the server: an optimistic update; the next refresh corrects it. */
  adjustCounts: (change: Partial<Record<keyof Company['counts'], number>>) => void;
  money: (minor: number, opts?: { sign?: boolean; compact?: boolean }) => string;
  /** Path under this company: path('transactions') -> '/c/<id>/transactions'. */
  path: (sub?: string) => string;
  /** True while the live event stream is connected. */
  live: boolean;
  /**
   * Call before a sync or import whose own result says what landed in the inbox, so the
   * live "needs your input" toast does not say it a second time with a different number.
   */
  quietInbox: () => void;
}

const CompanyContext = createContext<CompanyValue | null>(null);

export function useCompany(): CompanyValue {
  const value = useContext(CompanyContext);
  if (!value) throw new Error('useCompany must be used inside CompanyProvider');
  return value;
}

const zeroVersions = (): Record<Topic, Version> =>
  Object.fromEntries(TOPICS.map((t) => [t, { topic: t, n: 0 }])) as Record<Topic, Version>;

export function CompanyProvider({ companyId, children }: { companyId: string; children: ReactNode }) {
  const queryClient = useQueryClient();
  const api = useMemo(() => client.company(companyId), [companyId]);
  const toast = useToast();
  const [versions, setVersions] = useState(zeroVersions);

  const companyQuery = useQuery(() => api.get(), [api]);
  const accountsQuery = useQuery(() => api.accounts({ includeInactive: true }), [api, versions.accounts]);

  const reloadCompany = companyQuery.reload;
  const countsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshCountsSoon = useCallback(() => {
    if (countsTimer.current) clearTimeout(countsTimer.current);
    countsTimer.current = setTimeout(() => void reloadCompany(), 150);
  }, [reloadCompany]);
  useEffect(
    () => () => {
      if (countsTimer.current) clearTimeout(countsTimer.current);
    },
    [],
  );

  const invalidate = useCallback(
    (...topics: Topic[]) => {
      if (topics.length === 0) return;
      setVersions((v) => {
        const next = { ...v };
        for (const t of topics) next[t] = { topic: t, n: v[t].n + 1 };
        return next;
      });
      void invalidateTopics(queryClient, topics);
      refreshCountsSoon();
    },
    [queryClient, refreshCountsSoon],
  );

  // ---- live updates -------------------------------------------------------
  const [live, setLive] = useState(false);
  const inboxQuietUntil = useRef(0);
  const quietInbox = useCallback(() => {
    inboxQuietUntil.current = Date.now() + 20000;
  }, []);
  const path = useCallback((sub = '') => `/c/${companyId}${sub ? `/${sub.replace(/^\//, '')}` : ''}`, [companyId]);
  const currency = companyQuery.data?.baseCurrency ?? 'USD';
  const latest = useRef({ invalidate, toast, path, currency });
  latest.current = { invalidate, toast, path, currency };

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const source = new EventSource(api.eventStreamUrl, { withCredentials: true });
    const stale = new Set<Topic>();
    let needsInput = 0;
    let proposals: FlorinEvent[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;

    // events arrive in bursts (a sync can emit dozens), so act once per burst, and while a run keeps
    // sending them, at most every few seconds
    let lastFlush = 0;
    const flush = () => {
      timer = null;
      lastFlush = Date.now();
      const { invalidate: bump, toast: show, path: to, currency: cur } = latest.current;
      if (stale.size) bump(...stale);
      stale.clear();
      if (proposals.length === 1) {
        const p = proposals[0]!.payload ?? {};
        show({
          key: 'proposal',
          title: `New proposal from ${p.actor ?? 'an agent'}`,
          body: typeof p.summary === 'string' ? p.summary : undefined,
          action: { label: 'Review', to: to(`proposals/${p.proposalId}`) },
        });
      } else if (proposals.length > 1) {
        show({
          key: 'proposal',
          title: `${plural(proposals.length, 'new proposal')} to review`,
          action: { label: 'Review', to: to('proposals') },
        });
      }
      proposals = [];
      if (needsInput > 0 && Date.now() > inboxQuietUntil.current) {
        show({
          key: 'needs-input',
          title: needsInput === 1 ? 'A new transaction needs a category' : `${plural(needsInput, 'new transaction')} need a category`,
          action: { label: 'Open inbox', to: to('transactions?tab=review') },
        });
      }
      needsInput = 0;
      void cur;
    };

    const handle = (type: EventType) => (message: MessageEvent) => {
      let event: FlorinEvent | null = null;
      try {
        event = JSON.parse(message.data) as FlorinEvent;
      } catch {
        // an unreadable event still marks its topics stale
      }
      for (const topic of EVENT_TOPICS[type]) stale.add(topic);
      if (type === 'proposal.created' && event) proposals.push(event);
      if (type === 'transaction.needs_input') needsInput++;
      if (type === 'connection.error' && event) {
        latest.current.toast({
          tone: 'error',
          key: `conn-${event.payload?.connectionId}`,
          title: `${event.payload?.displayName ?? 'A connection'} stopped syncing`,
          body: typeof event.payload?.error === 'string' ? event.payload.error : undefined,
          action: { label: 'Accounts', to: latest.current.path('accounts') },
        });
      }
      if (type === 'balance.low' && event) {
        latest.current.toast({
          tone: 'error',
          key: 'balance-low',
          title: `${event.payload?.accountName ?? 'An account'} is running low`,
          body:
            typeof event.payload?.balance === 'number'
              ? `Balance ${formatMoney(event.payload.balance, latest.current.currency)}, below your floor of ${formatMoney(event.payload.floor ?? 0, latest.current.currency)}.`
              : undefined,
        });
      }
      if (!timer) timer = setTimeout(flush, Math.max(500, lastFlush + 3000 - Date.now()));
    };

    const types = Object.keys(EVENT_TOPICS) as EventType[];
    const handlers = types.map((type) => [type, handle(type)] as const);
    for (const [type, fn] of handlers) source.addEventListener(type, fn as EventListener);
    source.onopen = () => setLive(true);
    source.onerror = () => setLive(false);

    return () => {
      for (const [type, fn] of handlers) source.removeEventListener(type, fn as EventListener);
      source.close();
      if (timer) clearTimeout(timer);
      setLive(false);
    };
  }, [api]);

  const accounts = accountsQuery.data;
  const company = companyQuery.data;
  const setCompanyData = companyQuery.setData;

  const value = useMemo<CompanyValue | null>(() => {
    if (!company || !accounts) return null;
    return {
      api,
      company,
      currency: company.baseCurrency,
      canPost: company.role !== 'viewer',
      isOwner: company.role === 'owner',
      accounts,
      accountById: new Map(accounts.map((a) => [a.id, a])),
      versions,
      invalidate,
      refreshCompany: reloadCompany,
      // PATCH /company answers without role and counts, so keep the ones we have
      setCompany: (next) => setCompanyData({ ...company, ...next, role: company.role, counts: company.counts }),
      adjustCounts: (change) => {
        const counts = { ...company.counts } as Record<string, number>;
        for (const [k, d] of Object.entries(change)) counts[k] = Math.max(0, (counts[k] ?? 0) + (d ?? 0));
        setCompanyData({ ...company, counts: counts as Company['counts'] });
      },
      money: (minor, opts) => formatMoney(minor, company.baseCurrency, opts),
      path,
      live,
      quietInbox,
    };
  }, [api, company, accounts, versions, invalidate, reloadCompany, setCompanyData, path, live, quietInbox]);

  useEffect(() => {
    setDefaultTimeZone(company?.timeZone ?? null);
  }, [company?.timeZone]);

  if (!value) {
    const error = companyQuery.error ?? accountsQuery.error;
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) {
      // A link to a company this account is not a member of: offer a way out, not a retry.
      return (
        <div className="fullscreen-state">
          <EmptyState icon="building" title="You do not have access to this company" action={<LinkButton to="/">Go to your companies</LinkButton>}>
            It may belong to a different account, or the link may be out of date.
          </EmptyState>
        </div>
      );
    }
    if (error !== undefined) {
      return (
        <div className="fullscreen-state">
          <ErrorState
            title="This company could not be opened"
            error={error}
            onRetry={() => {
              void companyQuery.reload();
              void accountsQuery.reload();
            }}
          />
        </div>
      );
    }
    return (
      <div className="fullscreen-state">
        <Spinner size={22} />
      </div>
    );
  }

  return (
    <QueryScope.Provider value={companyId}>
      <CompanyContext.Provider value={value}>{children}</CompanyContext.Provider>
    </QueryScope.Provider>
  );
}
