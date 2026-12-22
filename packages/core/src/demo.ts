import type { Provider, ProviderAccount, SyncResult } from './connections';
import { addDays, isoDate } from './money';
import type { IncomingTransaction } from './transactions';

/**
 * A made-up bank for development, demos and tests: a checking account, a
 * savings account and a credit card for a small software company. Output is
 * deterministic for a given origin date, so syncing twice changes nothing.
 */

function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (r: () => number, lo: number, hi: number): number => Math.round(lo + r() * (hi - lo));

const SUBSCRIPTIONS: [string, number, number][] = [
  // merchant, day of month, cents
  ['Figma', 3, 45000],
  ['Slack', 4, 87500],
  ['Notion', 6, 32000],
  ['GitHub', 8, 42000],
  ['Linear', 9, 28000],
  ['Google Workspace', 2, 36000],
  ['Zoom', 11, 14990],
  ['Anthropic', 12, 240000],
  ['Vercel', 14, 60000],
  ['Datadog', 18, 131500],
];

const OCCASIONAL: [string, number, number, number][] = [
  // merchant, chance per day, low cents, high cents
  ['Delta Air Lines', 0.05, 28000, 92000],
  ['Uber', 0.18, 1400, 6800],
  ['DoorDash', 0.2, 2200, 9500],
  ['Amazon', 0.12, 1800, 42000],
  ['Meta Ads', 0.1, 25000, 180000],
  ['Google Ads', 0.1, 20000, 150000],
  ['Marriott', 0.03, 31000, 88000],
  ['Blue Bottle Coffee', 0.15, 600, 3200],
  ['Staples', 0.04, 2400, 26000],
];

interface Generated {
  account: 'checking' | 'savings' | 'card';
  txn: IncomingTransaction;
}

function generate(origin: string, through: string): Generated[] {
  const out: Generated[] = [];
  const add = (account: Generated['account'], date: string, n: number, amount: number, merchant: string, description?: string) => {
    // Deterministic non-midnight UTC time so demo transactions display realistic timestamps.
    const t = rng(`${date}:${account}:${n}:${merchant}`);
    const hour = 14 + Math.floor(t() * 9);
    const min = Math.floor(t() * 60);
    const sec = 1 + Math.floor(t() * 59);
    const occurredAt = `${date}T${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}Z`;
    out.push({
      account,
      txn: {
        externalId: `demo-${account}-${date}-${n}`,
        postedDate: date,
        occurredAt,
        amount,
        description: description ?? merchant.toUpperCase(),
        merchantName: merchant,
        pending: false,
      },
    });
  };
  add('checking', origin, 0, 85000000, 'Seed Round Wire', 'INCOMING WIRE SEED FINANCING');
  let cardOwed = 0;
  for (let day = origin; day <= through; day = addDays(day, 1)) {
    const r = rng(day);
    const dom = Number(day.slice(8, 10));
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    let n = 1;
    if (dom === 1) add('checking', day, n++, -420000, 'WeWork', 'WEWORK MEMBERSHIP');
    if (dom === 15 || dom === 28) add('checking', day, n++, -between(r, 3650000, 3950000), 'Gusto', 'GUSTO PAYROLL');
    if (dom === 16 || dom === 29) add('checking', day, n++, -between(r, 980000, 1120000), 'Gusto', 'GUSTO TAX');
    if (dom === 10) add('checking', day, n++, -between(r, 540000, 690000), 'Amazon Web Services', 'AWS');
    if (dom === 20) add('checking', day, n++, -185000, 'Pilot Legal LLP', 'ACH PILOT LEGAL LLP');
    if (dom === 22) add('checking', day, n++, -64000, 'Vouch Insurance', 'VOUCH INSURANCE PREMIUM');
    if (weekday === 2) add('checking', day, n++, between(r, 2600000, 3800000), 'Stripe', 'STRIPE TRANSFER');
    if (dom === 12 && r() < 0.8) add('checking', day, n++, between(r, 1500000, 4200000), 'Acme Corp', 'INCOMING WIRE ACME CORP INV');
    if (dom === 25) {
      add('checking', day, n++, -5000000, 'Transfer to Savings', 'ONLINE TRANSFER TO SAVINGS');
      add('savings', day, 1, 5000000, 'Transfer from Checking', 'ONLINE TRANSFER FROM CHECKING');
    }
    if (dom === 28) add('savings', day, 2, between(r, 21000, 26000), 'Interest', 'INTEREST PAID');
    if (dom === 5 && cardOwed > 0) {
      add('checking', day, n++, -cardOwed, 'Demo Card Payment', 'CARD AUTOPAY');
      add('card', day, 90, cardOwed, 'Payment Thank You', 'PAYMENT THANK YOU');
      cardOwed = 0;
    }
    let c = 1;
    for (const [merchant, when, cents] of SUBSCRIPTIONS) {
      if (dom === when) {
        add('card', day, c++, -cents, merchant);
        cardOwed += cents;
      }
    }
    for (const [merchant, chance, lo, hi] of OCCASIONAL) {
      if (r() < chance) {
        const cents = between(r, lo, hi);
        add('card', day, c++, -cents, merchant);
        cardOwed += cents;
      }
    }
  }
  return out;
}

export const demoOrigin = (daysBack = 90): string => addDays(isoDate(), -daysBack);

export const demoProvider: Provider = {
  id: 'demo',
  async connect() {
    return { displayName: 'Demo Bank', externalId: 'demo' };
  },
  async sync(credentials, cursor): Promise<SyncResult> {
    const origin = credentials.origin ?? demoOrigin();
    const through = credentials.through ?? isoDate();
    const all = generate(origin, through);
    const sum = (account: Generated['account']) =>
      all.filter((g) => g.account === account).reduce((s, g) => s + g.txn.amount, 0);
    const accounts: ProviderAccount[] = [
      { externalId: 'checking', name: 'Demo Checking', mask: '4410', kind: 'checking', balance: sum('checking') },
      { externalId: 'savings', name: 'Demo Savings', mask: '9027', kind: 'savings', balance: sum('savings') },
      { externalId: 'card', name: 'Demo Card', mask: '1881', kind: 'credit_card', balance: -sum('card') },
    ];
    return {
      accounts,
      transactions: all
        .filter((g) => !cursor || g.txn.postedDate > cursor)
        .map((g) => ({ accountExternalId: g.account, transaction: g.txn })),
      cursor: through,
    };
  },
};
