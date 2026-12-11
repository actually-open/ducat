import * as core from '@florin/core';

/**
 * Live events for every open stream on this process, read with one query per company per tick.
 *
 * Each stream used to poll the events table on its own every 1.5s, so fifty open tabs or phones held the
 * whole connection pool between them. Now the streams of one company share a poller, which reads from
 * the oldest cursor among them and hands each stream the events past its own.
 */

const POLL_MS = 1500;
const KEEP_ALIVE_MS = 15_000;

export interface Subscriber {
  /** The last event id this stream has been sent. */
  last: number;
  send(event: core.FlorinEvent): void;
  keepAlive(): void;
}

interface Company {
  db: core.Db;
  subscribers: Set<Subscriber>;
  timer: ReturnType<typeof setInterval>;
  busy: boolean;
  quietTicks: number;
}

const companies = new Map<string, Company>();

async function tick(companyId: string, company: Company): Promise<void> {
  if (company.busy || company.subscribers.size === 0) return;
  company.busy = true;
  try {
    const from = Math.min(...[...company.subscribers].map((s) => s.last));
    const events = await core.listEvents(company.db, companyId, from);
    let sent = false;
    for (const s of company.subscribers) {
      for (const e of events) {
        if (e.id <= s.last) continue;
        s.send(e);
        s.last = e.id;
        sent = true;
      }
    }
    company.quietTicks = sent ? 0 : company.quietTicks + 1;
    if (company.quietTicks * POLL_MS >= KEEP_ALIVE_MS) {
      company.quietTicks = 0;
      for (const s of company.subscribers) s.keepAlive();
    }
  } catch {
    // the next tick retries
  } finally {
    company.busy = false;
  }
}

/** Start sending a company's events to a stream. Returns the call that stops it. */
export function subscribe(db: core.Db, companyId: string, subscriber: Subscriber): () => void {
  let company = companies.get(companyId);
  if (!company) {
    const created: Company = {
      db,
      subscribers: new Set(),
      busy: false,
      quietTicks: 0,
      timer: setInterval(() => void tick(companyId, created), POLL_MS),
    };
    created.timer.unref?.();
    companies.set(companyId, created);
    company = created;
  }
  company.subscribers.add(subscriber);
  return () => {
    const current = companies.get(companyId);
    if (!current) return;
    current.subscribers.delete(subscriber);
    if (current.subscribers.size === 0) {
      clearInterval(current.timer);
      companies.delete(companyId);
    }
  };
}
