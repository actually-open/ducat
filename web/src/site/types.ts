import type { CalculatorId } from './calculators';

/** The public pages around the front page: what each one says, as data. SitePage draws them. */

export interface Faq {
  question: string;
  answer: string;
}

export interface Item {
  title: string;
  text: string;
}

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

/** A worked example shown alongside the feature descriptions. */
export type Demo = { title: string } & (
  | { kind: 'table'; rows: { label: string; value: string }[]; total?: { label: string; value: string }; note?: string }
  | { kind: 'filing'; company: string; year: number }
  | { kind: 'bars'; unit: '%' | '$'; rows: { label: string; value: number }[]; note: string }
  | { kind: 'steps'; steps: { text: string; note?: string; done: boolean }[] }
  | { kind: 'trail'; steps: { label: string; value: string }[] }
  | { kind: 'chat'; lines: { from: 'you' | 'ducat'; text: string }[] }
);

/** What one product area, service, kind of business or integration is. */
export interface LandingPage extends Base {
  kind: 'landing';
  lede: string;
  /** The product screenshot to show in place of a worked example. */
  shot?: 'home' | 'transactions' | 'review';
  /** Three or four short points. */
  points: Item[];
  /** What goes wrong today, and what Ducat does about it. */
  fixes?: { title: string; rows: { problem: string; answer: string }[] };
  sections: {
    title: string;
    text?: string;
    items?: Item[];
    steps?: string[];
    link?: { path: string; label: string };
  }[];
  faq: Faq[];
  related: string[];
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
  related: string[];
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
  related: string[];
}

export interface ToolPage extends Base {
  kind: 'tool';
  lede: string;
  calculator: CalculatorId;
  formula: string;
  notes: string[];
  faq: Faq[];
  related: string[];
}

export interface PricingPage extends Base {
  kind: 'pricing';
  lede: string;
  faq: Faq[];
}

export type Page = LandingPage | HubPage | Guide | Term | ToolPage | PricingPage;
