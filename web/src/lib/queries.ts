import type { CompanyClient } from '@florin/shared';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { Topic } from '../state/company';
import { isoToday, yearOfDays, yearOfMonths } from '@florin/shared';
import { startOfFiscalYear } from './dates';
import { prefetch, type Version } from './query';

/**
 * The fetches the main screens open with, written once so a screen and a prefetch ahead of it land on the same
 * cache entry: each returns the fetch and its deps, ready to spread into useQuery or prefetch.
 */
type Versions = Record<Topic, Version>;
type Def<T> = [() => Promise<T>, unknown[]];

export const TRANSACTIONS_PAGE = 50;
export const PROPOSALS_PAGE = 50;

export const q = {
  cash: (api: CompanyClient, v: Versions) => [() => api.reports.cash(), [api, v.entries, v.transactions, v.connections]] as Def<Awaited<ReturnType<CompanyClient['reports']['cash']>>>,
  connections: (api: CompanyClient, v: Versions) =>
    [() => api.connections(), [api, v.connections, v.transactions, v.entries]] as Def<Awaited<ReturnType<CompanyClient['connections']>>>,
  checks: (api: CompanyClient, v: Versions) => [() => api.checks(), [api, v.connections, v.transactions, v.entries]] as Def<Awaited<ReturnType<CompanyClient['checks']>>>,
  activity: (api: CompanyClient, v: Versions) =>
    [() => api.audit({ limit: 6 }), [api, v.entries, v.proposals, v.rules, v.periods, v.accounts]] as Def<Awaited<ReturnType<CompanyClient['audit']>>>,
  transactions: (
    api: CompanyClient,
    v: Versions,
    f: {
      status?: string;
      text?: string;
      from?: string;
      to?: string;
      sourceAccountId?: string;
      ruleText?: string;
      direction?: 'in' | 'out';
      minAmount?: number;
      maxAmount?: number;
      page: number;
    },
  ) =>
    [
      () =>
        api.transactions({
          status: f.status as never,
          text: f.text,
          from: f.from,
          to: f.to,
          sourceAccountId: f.sourceAccountId,
          ruleText: f.ruleText,
          direction: f.direction,
          minAmount: f.minAmount,
          maxAmount: f.maxAmount,
          limit: TRANSACTIONS_PAGE,
          offset: (f.page - 1) * TRANSACTIONS_PAGE,
        }),
      [api, f.status, f.text, f.from, f.to, f.sourceAccountId, f.ruleText, f.direction, f.minAmount, f.maxAmount, f.page, v.transactions],
    ] as Def<Awaited<ReturnType<CompanyClient['transactions']>>>,
  transferCandidates: (api: CompanyClient, v: Versions) =>
    [() => api.transferCandidates(), [api, v.transactions]] as Def<Awaited<ReturnType<CompanyClient['transferCandidates']>>>,
  proposals: (api: CompanyClient, v: Versions, status: 'open' | 'approved' | 'rejected', limit: number) =>
    [() => api.proposals({ status, limit }), [api, status, limit, v.proposals]] as Def<Awaited<ReturnType<CompanyClient['proposals']>>>,
  profitAndLoss: (
    api: CompanyClient,
    v: Versions,
    f: {
      from: string;
      to: string;
      byMonth: boolean;
      by?: 'class' | 'department';
      classId?: string;
      departmentId?: string;
      compare?: 'previous_period' | 'previous_year';
    },
  ) =>
    [
      () => api.reports.profitAndLoss(f),
      [api, f.from, f.to, f.byMonth, f.by, f.classId, f.departmentId, f.compare, v.entries],
    ] as Def<Awaited<ReturnType<CompanyClient['reports']['profitAndLoss']>>>,
  revenueByDay: (api: CompanyClient, v: Versions, f: { from: string; to: string }) =>
    [() => api.reports.revenueByDay(f), [api, f.from, f.to, v.entries]] as Def<
      Awaited<ReturnType<CompanyClient['reports']['revenueByDay']>>
    >,
  transaction: (api: CompanyClient, v: Versions, id: string) =>
    [() => api.transaction(id), [api, id, v.transactions]] as Def<Awaited<ReturnType<CompanyClient['transaction']>>>,
  proposal: (api: CompanyClient, v: Versions, id: string) =>
    [() => api.proposal(id), [api, id, v.proposals]] as Def<Awaited<ReturnType<CompanyClient['proposal']>>>,
  rules: (api: CompanyClient, v: Versions) => [() => api.rules(), [api, v.rules, v.transactions]] as Def<Awaited<ReturnType<CompanyClient['rules']>>>,
};

/**
 * Fetch one definition ahead of use, once the pointer has rested on it a moment: a sweep down a list asks for
 * nothing, the row it stops on is fetched. A failure is left for the screen to show.
 */
export function useWarmQuery() {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (scope: string, def: Def<unknown>, delay = 120): void => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void prefetch(queryClient, scope, def[0], def[1]).catch(() => undefined), delay);
  };
}

/** What each main page opens with, as it first opens (no filters), and the code it runs. */
export function preloadPage(
  queryClient: QueryClient,
  page: string,
  scope: string,
  api: CompanyClient,
  v: Versions,
  ctx: { fiscalYearStartMonth: number; canPost: boolean },
): void {
  const run = (def: Def<unknown>) => void prefetch(queryClient, scope, def[0], def[1]).catch(() => undefined);
  switch (page) {
    case '':
      run(q.cash(api, v));
      run(q.connections(api, v));
      run(q.checks(api, v));
      run(q.activity(api, v));
      // Home's revenue, profit and spending charts, so their pills open at once
      run(q.revenueByDay(api, v, yearOfDays(isoToday())));
      run(q.profitAndLoss(api, v, yearOfMonths(isoToday())));
      break;
    case 'transactions':
      run(q.transactions(api, v, { status: 'needs_review', page: 1 }));
      run(q.connections(api, v));
      if (ctx.canPost) run(q.transferCandidates(api, v));
      break;
    case 'proposals':
      run(q.proposals(api, v, 'open', PROPOSALS_PAGE));
      break;
    case 'accounts':
      run(q.connections(api, v));
      break;
    case 'rules':
      run(q.rules(api, v));
      run(q.connections(api, v));
      break;
    case 'reports': {
      void import('../screens/Reports');
      const today = isoToday();
      run(q.profitAndLoss(api, v, { from: startOfFiscalYear(today, ctx.fiscalYearStartMonth), to: today, byMonth: false }));
      break;
    }
    case 'views':
      void import('../screens/View');
      break;
    case 'taxes':
      void import('../screens/taxes/Taxes');
      break;
    case 'api-keys':
      void import('../screens/ApiKeys');
      break;
  }
}
