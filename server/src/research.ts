/**
 * Learning what a company does from its own website, so the categorizer knows whose books these are:
 * whether a payout from a processor is revenue, whether hosting is a cost of what it sells, and so on.
 *
 * The pages are read by the same fetcher as the icon (public addresses only), reduced to their text,
 * and handed to the model as data. What comes back is a few plain sentences kept with the company; an
 * owner can rewrite them. Without a model the site's own description of itself is used as it stands.
 */

export interface SiteText {
  url: string;
  title: string | null;
  /** The page's own summary of itself, from its meta tags. */
  description: string | null;
  /** The words on the page, without markup, scripts or styles. */
  text: string;
}

/** The most text of one page handed on. A home page says what a company does well inside this. */
const TEXT_LIMIT = 6000;
/** The longest profile kept, whoever wrote it. */
export const ABOUT_LIMIT = 1500;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', copy: '©', reg: '®', trade: '™' };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1]?.toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : ' ';
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const tidy = (text: string): string => decode(text).replace(/\s+/g, ' ').trim();

function meta(html: string, names: string[]): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const key = /\b(?:name|property)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1]?.toLowerCase();
    if (!key || !names.includes(key)) continue;
    const content = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = tidy(content?.[1] ?? content?.[2] ?? content?.[3] ?? '');
    if (value) return value;
  }
  return null;
}

/** A page reduced to what a person would read on it. */
export function readablePage(html: string, url: string): SiteText {
  const title = tidy(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '') || meta(html, ['og:title', 'twitter:title']);
  const description = meta(html, ['description', 'og:description', 'twitter:description']);
  const body = /<body\b[^>]*>([\s\S]*)/i.exec(html)?.[1] ?? html;
  const text = tidy(
    body
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      // a block ending is a pause in the text, not nothing
      .replace(/<\/(p|div|section|article|li|h[1-6]|tr|header|footer|nav)\s*>|<br\b[^>]*>/gi, '. ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/(\s*\.){2,}/g, '.')
    .slice(0, TEXT_LIMIT);
  return { url, title: title || null, description, text };
}

export interface ResearchInput {
  /** Whose website this is: a company may run on its own model key. */
  companyId?: string;
  name: string;
  website: string;
  pages: SiteText[];
}

/** Writes the profile from what the pages say; null when it has nothing to say. The model step, injected. */
export type Describer = (input: ResearchInput) => Promise<string | null>;

/** What is known about a company from its website, in a few sentences, or null when the site gave nothing. */
export type Researcher = (company: { companyId?: string; name: string; website: string }) => Promise<string | null>;

export function createResearcher(
  fetchPage: (address: string, budgetMs?: number) => Promise<{ url: string; html: string } | null>,
  describe: Describer | null,
): Researcher {
  return async ({ companyId, name, website }) => {
    const home = await fetchPage(website);
    if (!home) return null;
    const pages = [readablePage(home.html, home.url)];
    // most companies say it plainest on an "about" page; one try, and no harm if there is none
    const about = await fetchPage(new URL('/about', home.url).toString(), 8000).catch(() => null);
    if (about && about.url !== home.url) {
      const page = readablePage(about.html, about.url);
      if (page.text.length > 200 && page.text !== pages[0]!.text) pages.push(page);
    }
    if (!pages.some((p) => p.description || p.text.length > 80)) return null;

    if (describe) {
      const written = await describe({ companyId, name, website, pages }).catch(() => null);
      if (written?.trim()) return written.trim().slice(0, ABOUT_LIMIT);
    }
    // no model, or it had nothing: the site's own line about itself is still worth keeping
    const own = pages[0]!.description ?? pages[0]!.title;
    return own ? own.slice(0, 400) : null;
  };
}

/**
 * Read a company's website in the background and hand what was learned to `save`. Nothing waits on it
 * and nothing fails because of it: a site that cannot be read just leaves the company undescribed.
 */
export function researchLater(research: Researcher | undefined, company: { name: string; website: string }, save: (about: string) => Promise<unknown>): void {
  if (!research) return;
  void research(company)
    .then((about) => (about ? save(about) : undefined))
    .catch(() => undefined);
}
