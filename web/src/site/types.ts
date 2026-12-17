import type { CalculatorId } from './calculators';
import type { Screen } from './productScreens';

/** The public pages around the front page: what each one says, as data. SitePage draws them. */

export interface Faq {
  question: string;
  answer: string;
}

export interface Item {
  title: string;
  text: string;
  amount?: string;
}

export type Feature = Item & { screen: Screen };

interface Base {
  /** The address, without the host or a trailing slash. */
  path: string;
  /** What links to it call it. */
  name: string;
  /** The search result's title, without the brand. With " | Ducat" it should stay near 60 characters. */
  title: string;
  /** The search result's text: one or two sentences, at most 160 characters, and no two pages the same. */
  description: string;
  h1: string;
}

export type Amount = { label: string; value: string };
export type Exchange = { question: string; answer: string; detail?: Amount };

export type Demo =
  | { kind: 'screen'; title: string; screen: Screen }
  | { kind: 'match'; title: string; rows: Amount[]; total: Amount; before: string; after: string }
  | { kind: 'chat'; title: string; examples: Exchange[] }
  | { kind: 'compare'; title: string; rows: { name: string; label: string; share: number; result: string; note: string }[] }
  | { kind: 'runway' };

/** What one product area, service, kind of business or integration is. */
export interface LandingPage extends Base {
  kind: 'landing';
  lede: string;
  /** The product screenshot to show in place of a worked example. */
  shot?: 'home' | 'transactions' | 'review';
  /** Annotations for the product screenshot. */
  points?: Item[];
  tour?: { title: string; steps: Feature[] };
  conversation?: { title: string; examples: Exchange[] };
  sections: (
    | { title: string; screen: Screen; items: Item[] }
    | { title: string; items: Feature[]; link?: { path: string; label: string } }
  )[];
  faq: Faq[];
}

/** A page that lists the others under it. */
export interface HubPage extends Base {
  kind: 'hub';
  lede: string;
  children: string[];
}

export interface Guide extends Base {
  kind: 'guide';
  /** ISO dates. */
  published: string;
  updated: string;
  /** The answer, up front. */
  lede: string;
  sections: { title: string; text?: string[]; list?: string[]; after?: string }[];
  faq: Faq[];
}

export interface Term extends Base {
  kind: 'term';
  term: string;
  /** The definition. */
  lede: string;
  /** Why it matters, or how it works. */
  body: string;
  formula?: string;
  example: string;
  /** Where it turns up in Ducat. */
  inDucat?: { text: string; path: string };
}

export interface ToolPage extends Base {
  kind: 'tool';
  lede: string;
  calculator: CalculatorId;
  formula: string;
  notes: string[];
  faq: Faq[];
}

export interface PricingPage extends Base {
  kind: 'pricing';
  lede: string;
  faq: Faq[];
}

export type Page = LandingPage | HubPage | Guide | Term | ToolPage | PricingPage;
