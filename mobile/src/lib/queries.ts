import { isoToday, yearOfDays, yearOfMonths, type Client, type CompanyClient, type SourceTransaction } from '@florin/shared';

import { fetchQuery, type Query } from './cache';

/** One page of the Transactions screen. Home's short list is the top of the first one. */
export const TRANSACTIONS_PAGE = 30;
/** One page of the Review inbox. */
export const REVIEW_PAGE = 25;

const query = <T>(key: string, load: () => Promise<T>): Query<T> => ({ key, load });

/** What the screens open on. Asked for from the launch screen, and shared by every screen that shows it. */
export const queries = {
  me: (client: Client) => query('me', () => client.me()),
  security: (client: Client) => query('security', () => client.accountSecurity()),
  company: (api: CompanyClient) => query(`${api.id}/company`, () => api.get()),
  /** Where the event stream is now. */
  events: (api: CompanyClient) => query(`${api.id}/events`, () => api.events()),
  cash: (api: CompanyClient) => query(`${api.id}/cash`, () => api.reports.cash()),
  /** Profit and loss for this month and the eleven before it, for Home's profit and spending charts. */
  profit: (api: CompanyClient) => query(`${api.id}/profit`, () => api.reports.profitAndLoss(yearOfMonths(isoToday()))),
  /** Daily revenue by revenue sub-account for the past year, for Home's revenue chart. */
  revenue: (api: CompanyClient) => query(`${api.id}/revenue`, () => api.reports.revenueByDay(yearOfDays(isoToday()))),
  connections: (api: CompanyClient) => query(`${api.id}/connections`, () => api.connections()),
  transactions: (api: CompanyClient) =>
    query(`${api.id}/transactions`, () => api.transactions({ limit: TRANSACTIONS_PAGE, offset: 0 })),
  review: (api: CompanyClient) =>
    query(`${api.id}/review`, () => api.transactions({ status: 'needs_review', limit: REVIEW_PAGE, offset: 0 })),
  proposals: (api: CompanyClient) => query(`${api.id}/proposals`, () => api.proposals({ status: 'open' })),
  messaging: (api: CompanyClient) => query(`${api.id}/messaging`, () => api.messaging()),
};

/** The transaction a list row was showing, left for its screen to open on. */
export const openedKey = (api: CompanyClient, id: SourceTransaction['id']) => `${api.id}/transaction/${id}`;

/**
 * Ask for what every tab opens on. Run while the launch screen is up, beside the check that the session still
 * stands; a request that fails is asked again by the screen that needs it.
 */
export function preload(client: Client, api: CompanyClient): void {
  const all: Query<unknown>[] = [
    // first, so anything that happens while the rest load is still news
    queries.events(api),
    queries.company(api),
    queries.cash(api),
    queries.transactions(api),
    queries.review(api),
    queries.connections(api),
    queries.proposals(api),
    queries.profit(api),
    queries.revenue(api),
    queries.messaging(api),
    queries.security(client),
  ];
  for (const q of all) fetchQuery(q, 0).catch(() => undefined);
}
