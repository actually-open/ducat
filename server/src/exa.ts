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
