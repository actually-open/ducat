/**
 * What a merchant on a bank statement is, from a web search through Exa.
 *
 * A bank line like "SSBTRUSTOPS" or "PILOT.COM INC" says little to a model on its own; a few lines
 * from the web about who that is ("Pilot is a bookkeeping and tax service for startups") is usually
 * enough to pick the account. Only the merchant's name leaves this server: never an amount, a date
 * or anything about the company whose books these are.
 */

const EXA_SEARCH = 'https://api.exa.ai/search';
/** What one lookup may cost in time; the categorizer goes on without it. */
const TIMEOUT_MS = 8_000;
/** Lookups at once, and per categorizer request: a first sync can bring hundreds of merchants. */
const CONCURRENCY = 5;
const MAX_PER_REQUEST = 30;
/** Merchants do not change what they are often; a miss is kept too, so it is not asked again soon. */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX = 5_000;
const SNIPPET_MAX = 600;

/** Merchant name -> a few sentences about it, for the names the web had something on. */
export type MerchantLookup = (names: string[]) => Promise<Map<string, string>>;

/**
 * The part of a bank line that names the merchant: "SSBTRUSTOPS; P/R ..." -> "SSBTRUSTOPS",
 * "SQ *BLUE BOTTLE 1234" -> "SQ BLUE BOTTLE". Empty for lines that name nobody.
 */
export function merchantQueryName(raw: string): string {
  const name = raw
    .split(/[;|]/)[0]!
    .replace(/[#*]/g, ' ')
    .replace(/\b\d[\d-]{3,}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return name.length >= 3 && /[a-z]/i.test(name) ? name.slice(0, 80) : '';
}

interface ExaResult {
  title?: string | null;
  url?: string;
  highlights?: string[];
}

export function createExaLookup(apiKey: string, log: (message: string) => void = () => {}, fetcher: typeof fetch = fetch): MerchantLookup {
  const cache = new Map<string, { text: string | null; until: number }>();

  async function lookup(name: string): Promise<string | null> {
    const response = await fetcher(EXA_SEARCH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        query: `${name} company`,
        objective: `Identify the business that appears on bank and card statements as "${name}": what it sells or what service it provides, so a bookkeeper can tell what a payment to or from it is for. Prefer the company's own site or a business directory over news.`,
        type: 'auto',
        // three pages say what a business is; more only costs tokens in the categorizer's prompt
        numResults: 3,
        contents: { highlights: true },
      }),
    });
    if (!response.ok) throw new Error(`Exa returned ${response.status}`);
    const body = (await response.json()) as { results?: ExaResult[] };
    const lines = (body.results ?? [])
      .map((r) => {
        const host = r.url ? new URL(r.url).hostname.replace(/^www\./, '') : '';
        const said = (r.highlights ?? []).join(' ').replace(/\s+/g, ' ').trim();
        const head = [r.title?.trim(), host && `(${host})`].filter(Boolean).join(' ');
        return head && said ? `${head}: ${said}` : head || said;
      })
      .filter((line) => line.length > 0);
    const text = lines.join('\n').slice(0, SNIPPET_MAX).trim();
    return text || null;
  }

  return async (names) => {
    const out = new Map<string, string>();
    const now = Date.now();
    const wanted: string[] = [];
    for (const name of new Set(names.map((n) => n.trim()).filter(Boolean))) {
      const hit = cache.get(name.toLowerCase());
      if (hit && hit.until > now) {
        if (hit.text) out.set(name, hit.text);
      } else if (wanted.length < MAX_PER_REQUEST) {
        wanted.push(name);
      }
    }
    let next = 0;
    let failures = 0;
    const worker = async () => {
      while (next < wanted.length) {
        const name = wanted[next++]!;
        try {
          const text = await lookup(name);
          remember(name, text);
          if (text) out.set(name, text);
        } catch (err) {
          // a failure is not a miss: the next run may ask again
          failures++;
          if (failures === 1) log(`merchant lookup failed: ${(err as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, wanted.length) }, worker));
    return out;
  };

  function remember(name: string, text: string | null) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
    cache.set(name.toLowerCase(), { text, until: Date.now() + (text ? TTL_MS : MISS_TTL_MS) });
  }
}

/** Finds a vendor's own website from its name, or null when the web has none that is plainly its own. Throws when the search failed. */
export type VendorSiteFinder = (name: string) => Promise<string | null>;

/** Sites that are about a business rather than its own: a logo from one of these would be the wrong one. */
const NOT_ITS_OWN =
  /(^|\.)(linkedin|crunchbase|facebook|instagram|twitter|x|youtube|tiktok|wikipedia|wikidata|yelp|bbb|zoominfo|dnb|bloomberg|pitchbook|glassdoor|indeed|opencorporates|bizapedia|manta|yellowpages|mapquest|tripadvisor|google|apple|amazon|github|medium|reddit|cbinsights|owler|rocketreach|apollo|craft|tracxn|ycombinator|producthunt|g2|capterra|trustpilot)\.[a-z.]+$/;

/** Words in a bank line that say nothing about which business it is. */
const FILLER = new Set(['inc', 'llc', 'ltd', 'corp', 'co', 'com', 'the', 'and', 'sq', 'tst', 'pos', 'www', 'pmt', 'payment', 'purchase', 'debit', 'card', 'online', 'usa', 'us', 'svc', 'services', 'company']);

/**
 * Whether a website plausibly belongs to the business named: some word of the name is in the site's own name, or
 * the site's name is in the name ("PILOT.COM INC" and pilot.com, "SQ *BLUE BOTTLE" and bluebottlecoffee.com).
 * A search always answers with something; this keeps a stranger's logo off a transaction.
 */
export function siteMatchesName(host: string, name: string): boolean {
  const label = host.split('.').slice(0, -1).join('').replace(/[^a-z0-9]/g, '');
  if (label.length < 2) return false;
  const words = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !FILLER.has(w));
  const squeezed = words.join('');
  return words.some((w) => label.includes(w)) || (label.length >= 4 && squeezed.includes(label));
}

/** Exa's company search, asked for one vendor's own website. Only the vendor's name leaves this server. */
export function createExaSiteFinder(apiKey: string, fetcher: typeof fetch = fetch): VendorSiteFinder {
  return async (raw) => {
    const name = merchantQueryName(raw);
    if (!name) return null;
    const response = await fetcher(EXA_SEARCH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        query: `${name} official website`,
        category: 'company',
        type: 'auto',
        numResults: 5,
      }),
    });
    if (!response.ok) throw new Error(`Exa returned ${response.status}`);
    const body = (await response.json()) as { results?: ExaResult[] };
    for (const r of body.results ?? []) {
      let host: string;
      try {
        host = new URL(r.url ?? '').hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        continue;
      }
      if (NOT_ITS_OWN.test(host)) continue;
      if (siteMatchesName(host, name)) return host;
    }
    return null;
  };
}
