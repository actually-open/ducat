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

/** What one product area, service, kind of business or integration is. */
export interface LandingPage extends Base {
  kind: 'landing';
  lede: string;
  /** Which picture of the app to show under the opening. */
  shot?: 'home' | 'transactions' | 'review';
  /** Three or four short points. */
  points: Item[];
  /** What goes wrong today, and what Ducat does about it. */
  fixes?: { title: string; rows: { problem: string; answer: string }[] };
  sections: { title: string; text?: string; items?: Item[] }[];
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

export interface PricingPage extends Base {
  kind: 'pricing';
  lede: string;
  faq: Faq[];
}

export type Page = LandingPage | HubPage | Guide | Term | PricingPage;
