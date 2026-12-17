import type { AccountType } from './accounts';

/**
 * Vendors most small companies pay, and the account in the starting chart they usually
 * belong to. This is the fallback when there is no rule, no history and no model: it turns
 * "150 transactions, choose a category for each" into "accept what looks right".
 *
 * A match is a suggestion, never a posting on its own under the default policies: the
 * confidence stays under AUTO_POST_CONFIDENCE.
 */
interface Known {
  /** Tested against the lowercased merchant name and bank description. */
  pattern: RegExp;
  /** Code in DEFAULT_CHART. The suggestion is dropped if the company has no such account of this type. */
  code: string;
  type: AccountType;
  /** Money out, or money in. */
  direction: 'out' | 'in';
  confidence?: number;
  /** Said in place of "<vendor> is usually <account>" when that would read oddly. */
  why?: string;
}

const out = (code: string, type: AccountType, pattern: RegExp, confidence?: number, why?: string): Known => ({
  pattern,
  code,
  type,
  direction: 'out',
  confidence,
  why,
});
const inn = (code: string, type: AccountType, pattern: RegExp, confidence?: number): Known => ({
  pattern,
  code,
  type,
  direction: 'in',
  confidence,
});

/** Checked in order, so the specific comes before the general ("uber eats" before "uber"). */
const KNOWN: Known[] = [
  // payroll
  out('6010', 'expense', /\b(gusto|rippling|adp|justworks|paychex|paylocity|paycom|paycor|trinet|insperity)\b.*\btax/),
  out('6000', 'expense', /\b(gusto|rippling|adp|justworks|paychex|paylocity|paycom|paycor|trinet|insperity|dayforce|ceridian|onpay|surepayroll|deel)\b|\bpayroll\b/),
  out('6020', 'expense', /\b(guideline|human interest|justworks benefits|kaiser|blue cross|blue shield|aetna|cigna|unitedhealth)/),
  // hosting and infrastructure
  out(
    '5100',
    'cogs',
    /\b(amazon web services|aws|vercel|datadog|heroku|digitalocean|digital ocean|cloudflare|google cloud|gcp|netlify|render\.com|fly\.io|mongodb|supabase|snowflake|planetscale|linode|azure|twilio|sendgrid|algolia|fastly|neon\.tech)\b/,
  ),
  // what a connected processor says each line is, in its own words (see the providers): nothing to guess.
  // Before fees: a refund "of the setup fee" is a refund
  out('4900', 'income', /^(stripe|shopify payments|whop) (refund|dispute|chargeback)\b(?! won)/, 0.95, 'A refund or chargeback takes back a sale.'),
  out('5200', 'cogs', /\b(stripe|paypal|square|braintree|shopify|whop)\b.*\bfees?\b/, 0.95, 'A payment processor\'s fee is a cost of the sale, not revenue.'),
  // advertising, before the software names it shares a company with
  out('6300', 'expense', /\b(meta ads|facebook ads|facebk|fb ads|google ads|adwords|linkedin ads|twitter ads|x ads|tiktok ads|reddit ads|bing ads|mailchimp|klaviyo)\b/),
  // meals, before travel so "uber eats" is not a ride
  out('6410', 'expense', /\b(doordash|uber\s*eats|grubhub|seamless|caviar|postmates|starbucks|blue bottle|chipotle|sweetgreen|philz|peets|dunkin|mcdonald|panera|ezcater)/),
  out(
    '6400',
    'expense',
    /\b(delta air|united airlines|american airlines|southwest|jetblue|alaska air|british airways|lufthansa|uber|lyft|waymo|curb mobility|ride ?with ?via|via transportation|marriott|hilton|hyatt|airbnb|expedia|booking\.com|hertz|avis|enterprise rent|amtrak|navan|tripactions)\b/,
  ),
  // software
  out(
    '6200',
    'expense',
    /\b(figma|slack|notion|github|gitlab|linear|google workspace|gsuite|g suite|zoom|atlassian|jira|dropbox|adobe|microsoft|1password|openai|anthropic|chatgpt|cursor|intercom|hubspot|salesforce|zendesk|docusign|calendly|loom|miro|airtable|asana|canva|sentry|posthog|mixpanel|amplitude|zapier|retool|quickbooks|xero|superhuman|webflow|typeform|apple\.com\/bill)\b/,
  ),
  // internet and phone: an office cost, in a chart with no account of their own
  out(
    '6500',
    'expense',
    /\b(comcast|xfinity|spectrum(?! health)|charter comm|verizon|vzwrlss|at&t|t-mobile|frontier comm|ftr\*|cox comm|google fiber|starlink|centurylink|optimum (online|cable|internet)|sonic\.net|windstream|astound|ziply|metronet|brightspeed|hughesnet|viasat)\b/,
    0.7,
  ),
  // office
  out('6500', 'expense', /\b(wework|regus|industrious|rent)\b/),
  out('6510', 'expense', /\b(staples|office depot|officemax|ikea|best buy|apple store|b&h photo)\b/),
  out('6510', 'expense', /\b(amazon|amzn)\b/, 0.6),
  // professional services, insurance, fees, taxes
  out('6610', 'expense', /\b(bookkeep|accounting|cpa|pilot\.com|bench accounting)\b/),
  out('6600', 'expense', /\b(legal|llp|law (firm|office|group)|attorney|clerky|stripe atlas)\b/),
  out('6700', 'expense', /\b(insurance|vouch|embroker|hiscox|the hartford)\b/),
  out('6800', 'expense', /\b(wire fee|monthly (service|maintenance) fee|service charge|overdraft|bank fee|foreign transaction fee)\b/),
  // what a wallet's sync calls its fees and its income (see the wallet provider)
  { ...out('6820', 'expense', /\bnetwork fee\b/, 0.95), why: 'A fee paid to the blockchain for a transaction.' },
  out('6810', 'expense', /\b(irs|franchise tax|secretary of state|state tax|dept of revenue|department of revenue)\b/),
  // money in
  // money raised is equity, not sales: a guess at the account, for the owner to confirm
  {
    ...inn('3100', 'equity', /\b(seed|series [a-f]|safe note|financing|investment|investors?|capital contribution|venture)\b/, 0.6),
    why: 'Looks like money raised, which is equity rather than income.',
  },
  { ...inn('7200', 'other_income', /^crypto income\b/, 0.9), why: 'Staking, rewards or an airdrop the wallet received.' },
  inn('7000', 'other_income', /\binterest\b/),
  // a fee the processor gave back, a sale it took, a chargeback the company won
  { ...inn('5200', 'cogs', /^(stripe|shopify) (?!charge|payment).*\bfees? on\b/, 0.95), why: 'A processing fee given back.' },
  { ...inn('4900', 'income', /^(stripe dispute|shopify payments chargeback) won\b|^(stripe|shopify payments) refund failed\b/, 0.95), why: 'A refund or chargeback that came back.' },
  { ...inn('4000', 'income', /^(stripe (charge|payment)|shopify payments charge|whop sale)\b/, 0.95), why: 'A sale taken through the payment processor.' },
  inn('4000', 'income', /\b(stripe|paypal|square|shopify|braintree)\b/, 0.7),
  // only Whop's own sale lines: a refund of something bought on Whop is money in too, and is not revenue
  inn('4000', 'income', /\bwhop sale\b/, 0.7),
];

export interface KnownMerchant {
  code: string;
  type: AccountType;
  confidence: number;
  why?: string;
}

/** The usual account for a well-known vendor, or null when Ducat does not recognize it. */
export function knownMerchant(t: { merchantName: string | null; description: string; amount: number }): KnownMerchant | null {
  const text = `${t.merchantName ?? ''} ${t.description}`.toLowerCase().trim();
  const direction = t.amount < 0 ? 'out' : 'in';
  for (const k of KNOWN) {
    if (k.direction === direction && k.pattern.test(text)) {
      return { code: k.code, type: k.type, confidence: k.confidence ?? 0.75, why: k.why };
    }
  }
  return null;
}

/**
 * Websites of businesses many companies pay or are paid by, so a transaction from one can show its
 * logo even when the bank sends nothing but a name. Checked in order against the lowercased merchant
 * name and description: the specific before the general ("united health" before "united").
 */
const SITES: [RegExp, string][] = [
  // health, dental and vision insurers: the specific before the general ("anthem blue cross" before "blue cross")
  [/\bunited ?health|\buhc\b|\boptum\b/, 'uhc.com'],
  [/\banthem\b|\belevance\b/, 'anthem.com'],
  [/\bblue shield of ca|\bblueshieldca\b|\bblue shield ca\b/, 'blueshieldca.com'],
  [/\bblue ?cross\b|\bblue ?shield\b|\bbcbs\b/, 'bcbs.com'],
  [/\baetna\b/, 'aetna.com'],
  [/\bcigna\b/, 'cigna.com'],
  [/\bhumana\b/, 'humana.com'],
  [/\bkaiser\b/, 'kaiserpermanente.org'],
  [/\boscar (health|insurance)\b|\bhioscar\b/, 'hioscar.com'],
  [/\bambetter\b/, 'ambetterhealth.com'],
  [/\bmolina\b/, 'molinahealthcare.com'],
  [/\bhealth ?net\b/, 'healthnet.com'],
  [/\bmetlife\b|\bmetropolitan life\b/, 'metlife.com'],
  [/\bprincipal (life|financial)\b/, 'principal.com'],
  [/\bdelta dental\b/, 'deltadental.com'],
  [/\bvsp\b|\bvision service plan\b/, 'vsp.com'],
  [/\bunum\b/, 'unum.com'],
  [/\bunited airlines\b/, 'united.com'],
  [/\bstripe\b/, 'stripe.com'],
  [/\bbrex\b/, 'brex.com'],
  [/\bramp\b/, 'ramp.com'],
  [/\bmercury\b/, 'mercury.com'],
  // payroll, HR and benefits: their logos are kept in the repository (server/assets/logos)
  [/\bgusto\b/, 'gusto.com'],
  [/\brippling\b/, 'rippling.com'],
  [/\bdeel\b/, 'deel.com'],
  [/\bjustworks\b/, 'justworks.com'],
  [/\badp\b|\bautomatic data processing\b/, 'adp.com'],
  [/\bworkday\b/, 'workday.com'],
  [/\bpaylocity\b/, 'paylocity.com'],
  [/\bpaychex\b/, 'paychex.com'],
  [/\bpaycom\b/, 'paycom.com'],
  [/\bpaycor\b/, 'paycor.com'],
  [/\btrinet\b|\bzenefits\b/, 'trinet.com'],
  [/\binsperity\b/, 'insperity.com'],
  [/\bdayforce\b|\bceridian\b/, 'dayforce.com'],
  [/\bukg\b|\bultimate software\b|\bkronos\b/, 'ukg.com'],
  [/\bbamboo ?hr\b/, 'bamboohr.com'],
  [/\bonpay\b/, 'onpay.com'],
  [/\bpatriot software\b/, 'patriotsoftware.com'],
  [/\bsurepayroll\b|\bsure payroll\b/, 'surepayroll.com'],
  [/\bnamely\b/, 'namely.com'],
  [/\bpapaya global\b/, 'papayaglobal.com'],
  [/\bvelocity global\b/, 'velocityglobal.com'],
  [/\bmultiplier tech/, 'usemultiplier.com'],
  [/\boyster ?hr\b/, 'oysterhr.com'],
  [/\bremote (technology|europe)\b|\bremote\.com\b/, 'remote.com'],
  [/\bguideline\b/, 'guideline.com'],
  [/\bhuman interest\b/, 'humaninterest.com'],
  [/\bguardian life\b|\bguardian (dental|vision|ins)|\bthe guardian\b.*\bins\b/, 'guardianlife.com'],
  // payments and transfers: their logos are kept in the repository (server/assets/logos)
  [/\bvenmo\b/, 'venmo.com'],
  [/\bpaypal\b/, 'paypal.com'],
  [/\bcash ?app\b|\bsquare cash\b/, 'cash.app'],
  [/\bsquare\b/, 'squareup.com'],
  [/\bzelle\b/, 'zellepay.com'],
  [/\btransferwise\b|\bwise (inc|us|payments|europe)\b|\bwise\.com\b/, 'wise.com'],
  [/\badyen\b/, 'adyen.com'],
  [/\bbill\.com\b|\bbilldotcom\b|\bbill com\b/, 'bill.com'],
  [/\bpayoneer\b/, 'payoneer.com'],
  [/\bcheckout\.com\b/, 'checkout.com'],
  [/\baffirm\b/, 'affirm.com'],
  [/\bklarna\b/, 'klarna.com'],
  [/\bafterpay\b/, 'afterpay.com'],
  [/\bpaddle\.(com|net)\b/, 'paddle.com'],
  [/\bauthorize\.net\b/, 'authorize.net'],
  [/\bshopify\b/, 'shopify.com'],
  [/\bamazon web services|\baws\b/, 'aws.amazon.com'],
  [/\bamazon|\bamzn\b/, 'amazon.com'],
  [/\bgoogle fiber\b/, 'fiber.google.com'],
  [/\bgoogle\b|\bgsuite\b/, 'google.com'],
  [/\bmicrosoft\b|\bmsft\b|\bazure\b/, 'microsoft.com'],
  [/\bapple\b|\bitunes\b/, 'apple.com'],
  [/\bgithub\b/, 'github.com'],
  [/\bgitlab\b/, 'gitlab.com'],
  [/\bslack\b/, 'slack.com'],
  [/\bnotion\b/, 'notion.so'],
  [/\bfigma\b/, 'figma.com'],
  [/\blinear\b/, 'linear.app'],
  [/\bvercel\b/, 'vercel.com'],
  [/\brender\.com\b|\brender services\b/, 'render.com'],
  [/\bcloudflare\b/, 'cloudflare.com'],
  [/\bdigitalocean\b/, 'digitalocean.com'],
  [/\bheroku\b/, 'heroku.com'],
  [/\bopenai\b|\bchatgpt\b/, 'openai.com'],
  [/\banthropic\b|\bclaude\.ai\b/, 'anthropic.com'],
  [/\bzoom\b/, 'zoom.us'],
  [/\batlassian\b|\bjira\b/, 'atlassian.com'],
  [/\badobe\b/, 'adobe.com'],
  [/\bdropbox\b/, 'dropbox.com'],
  [/\bdocusign\b/, 'docusign.com'],
  [/\bhubspot\b/, 'hubspot.com'],
  [/\bsalesforce\b/, 'salesforce.com'],
  [/\bintercom\b/, 'intercom.com'],
  [/\btwilio\b/, 'twilio.com'],
  [/\bsendgrid\b/, 'sendgrid.com'],
  [/\bmailchimp\b/, 'mailchimp.com'],
  [/\bairtable\b/, 'airtable.com'],
  [/\bcalendly\b/, 'calendly.com'],
  [/\bloom\b/, 'loom.com'],
  [/\bdatadog\b/, 'datadoghq.com'],
  [/\bsentry\b/, 'sentry.io'],
  [/\bposthog\b/, 'posthog.com'],
  [/\bplanetscale\b/, 'planetscale.com'],
  [/\bsupabase\b/, 'supabase.com'],
  [/\bnpm\b/, 'npmjs.com'],
  [/\bcarta\b/, 'carta.com'],
  [/\bwework\b/, 'wework.com'],
  [/\buber eats\b/, 'ubereats.com'],
  [/\buber\b/, 'uber.com'],
  [/\blyft\b/, 'lyft.com'],
  [/\bwaymo\b/, 'waymo.com'],
  [/\bride ?with ?via\b|\bvia transportation\b/, 'ridewithvia.com'],
  [/\bcurb mobility\b|\bcurb taxi\b|\bgocurb\b/, 'gocurb.com'],
  [/\bdoordash\b/, 'doordash.com'],
  [/\bairbnb\b/, 'airbnb.com'],
  [/\bdelta air\b/, 'delta.com'],
  // internet and phone
  [/\bcomcast\b|\bxfinity\b/, 'xfinity.com'],
  [/\bverizon\b|\bvzwrlss\b/, 'verizon.com'],
  [/\bat&t\b|\batt\*|\batt (bill|payment|mobility|uverse)\b/, 'att.com'],
  [/\bt-?mobile\b/, 't-mobile.com'],
  [/\bfrontier air/, 'flyfrontier.com'],
  [/\bfrontier\b|\bftr\*/, 'frontier.com'],
  [/\bspectrum\b(?! health)|\bcharter comm/, 'spectrum.com'],
  [/\bcox comm|\bcox (cable|internet|business)\b/, 'cox.com'],
  [/\bstarlink\b/, 'starlink.com'],
  [/\bcenturylink\b/, 'centurylink.com'],
  [/\boptimum (online|cable|internet|mobile|business)\b|\baltice\b/, 'optimum.com'],
  [/\bsonic\.net\b|\bsonic internet\b/, 'sonic.com'],
  [/\bwindstream\b|\bkinetic by windstream\b/, 'windstream.com'],
  [/\bastound\b|\brcn\b|\bgrande comm|\bwave broadband\b/, 'astound.com'],
  [/\bziply\b/, 'ziplyfiber.com'],
  [/\bmetronet\b/, 'metronet.com'],
  [/\bbrightspeed\b/, 'brightspeed.com'],
  [/\bhughesnet\b/, 'hughesnet.com'],
  [/\bviasat\b/, 'viasat.com'],
  [/\bcoinbase\b/, 'coinbase.com'],
  [/\bkraken\b/, 'kraken.com'],
  [/\bcircle internet\b/, 'circle.com'],
];

/** A host name and nothing else: no scheme, port, path or user. */
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The host of a website given as "uber.com", "www.uber.com" or "https://www.uber.com/us". */
export function siteHost(website: unknown): string | null {
  if (typeof website !== 'string' || website.trim() === '') return null;
  try {
    const host = new URL(/^https?:\/\//i.test(website) ? website : `https://${website.trim()}`).hostname.toLowerCase().replace(/^www\./, '');
    return HOST.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** An https address, kept only when it is one. */
const httpsUrl = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
};

export interface MerchantLogo {
  /** A company upload served under /api, or an HTTPS image the bank sent. */
  url: string | null;
  /** The business's website, to find its icon on when there is no url. */
  domain: string | null;
}

/**
 * Businesses whose logo is always the one kept in the repository (server/assets/logos), whatever the bank sends:
 * the bank's is out of date (xAI is part of SpaceX now; x.ai leads to spacexsi.com) or not the mark people know
 * (Slack's in colour, not white on a tile). Whole words only: "ngrok" is not Grok.
 */
const PINNED: [RegExp, string][] = [
  [/\bx\.?ai\b|\bgrok\b/, 'x.ai'],
  [/\bslack\b/, 'slack.com'],
  // the site's own icon is an SVG that phones drew badly: the mark is kept as a PNG
  [/\bopen ?ai\b|\bchatgpt\b/, 'openai.com'],
];

/**
 * Where to find the logo of whoever a transaction was with: a pinned one, else one the bank sent (Plaid sends a
 * logo and a website for many), else the website of a business Ducat recognizes. Null when there is none.
 */
export function merchantLogo(t: { merchantName: string | null; description: string; raw?: unknown }): MerchantLogo | null {
  const named = `${t.merchantName ?? ''} ${t.description}`.toLowerCase();
  const pinned = PINNED.find(([pattern]) => pattern.test(named))?.[1];
  if (pinned) return { url: null, domain: pinned };
  const raw = t.raw && typeof t.raw === 'object' && !Array.isArray(t.raw) ? (t.raw as Record<string, any>) : {};
  const counterparty = Array.isArray(raw.counterparties) ? raw.counterparties.find((c: any) => c && typeof c === 'object') : null;
  const url = httpsUrl(raw.logo_url) ?? httpsUrl(counterparty?.logo_url);
  let domain = siteHost(raw.website) ?? siteHost(counterparty?.website);
  if (!domain) domain = SITES.find(([pattern]) => pattern.test(named))?.[1] ?? null;
  return url || domain ? { url, domain } : null;
}
