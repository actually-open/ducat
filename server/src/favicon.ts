import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

/**
 * Finding a company's icon on its website.
 *
 * The address is typed by a person, so the server is being asked to fetch something of a stranger's
 * choosing. Two things follow. It only ever connects to public addresses: a website that names, resolves
 * to or redirects to this machine, the local network or a cloud metadata address is refused, and the check
 * is made on the address actually connected to, so a name cannot pass it and then resolve elsewhere. And
 * what comes back is not trusted: it must be a small image by its own bytes, whatever the site calls it.
 */

const PAGE_LIMIT = 512 * 1024;
const ICON_LIMIT = 64 * 1024;
/** How long a connection may sit idle. */
const REQUEST_TIMEOUT_MS = 8000;
/** Everything, start to finish. Nobody waits on this: a slow site's icon simply arrives later. */
const BUDGET_MS = 25_000;
const MAX_REDIRECTS = 4;
const MAX_CANDIDATES = 4;

const notPublic = new net.BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  notPublic.addSubnet(prefix, bits, 'ipv4');
}
for (const [prefix, bits] of [
  ['::', 96], // unspecified, loopback, and the old IPv4-compatible form (::10.0.0.1)
  ['64:ff9b::', 96], // IPv4 reached through NAT64
  ['64:ff9b:1::', 48], // local-use NAT64
  ['100::', 64], // discard
  ['2001::', 32], // Teredo, which carries an IPv4 address inside
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4, which carries an IPv4 address inside
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10], // the old site-local range
  ['ff00::', 8],
] as const) {
  notPublic.addSubnet(prefix, bits, 'ipv6');
}

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return false;
  // IPv4 written as IPv6 ("::ffff:127.0.0.1"): no website needs it, and it is a classic way round a check like this
  if (family === 6 && /^(0*:)*:?ffff:/i.test(address)) return false;
  return !notPublic.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

class Refused extends Error {}

interface Fetched {
  url: URL;
  status: number;
  body: Buffer;
  /** True when the response was longer than the limit and was cut off there. */
  cut: boolean;
}

interface Options {
  /** Tests fetch from a server on this machine. Never set outside them. */
  allowPrivate?: boolean;
}

function get(url: URL, limit: number, deadline: number, opts: Options, stopAfter?: string): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return reject(new Refused('not a web address'));
    if (url.username || url.password) return reject(new Refused('credentials in the address'));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!opts.allowPrivate) {
      if (url.port && url.port !== '80' && url.port !== '443') return reject(new Refused('unusual port'));
      // a literal address is never looked up, so it is checked here
      if (net.isIP(host) && !isPublicAddress(host)) return reject(new Refused('not a public address'));
    }
    const left = deadline - Date.now();
    if (left <= 0) return reject(new Refused('out of time'));

    const request = (url.protocol === 'https:' ? https : http).request(
      url,
      {
        method: 'GET',
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; icon-fetcher)', accept: '*/*' },
        timeout: Math.min(REQUEST_TIMEOUT_MS, left),
        // every address the name resolves to is checked, and the connection is made to one that passed
        lookup: (hostname, options, callback) => {
          dnsLookup(hostname, { ...(options as object), all: true }, (err, found) => {
            if (err) return callback(err, '', 0);
            const all = found as unknown as LookupAddress[];
            const usable = opts.allowPrivate ? all : all.filter((a) => isPublicAddress(a.address));
            if (usable.length === 0) return callback(new Refused('not a public address'), '', 0);
            if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
            callback(null, usable[0]!.address, usable[0]!.family);
          });
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let cut = false;
        const finish = () => resolve({ url, status: res.statusCode ?? 0, body: Buffer.concat(chunks), cut });
        const location = res.headers.location;
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && location) {
          res.resume();
          try {
            return resolve({ url: new URL(location, url), status: res.statusCode, body: Buffer.alloc(0), cut: false });
          } catch {
            return reject(new Refused('bad redirect'));
          }
        }
        res.on('data', (chunk: Buffer) => {
          if (cut) return;
          const room = limit - size;
          if (chunk.length > room) {
            chunks.push(chunk.subarray(0, room));
            cut = true;
            res.destroy();
            finish();
            return;
          }
          chunks.push(chunk);
          size += chunk.length;
          // a page's icons are in its head: there is no need to wait for the rest of it
          if (stopAfter) {
            const tail = Buffer.concat(chunks.slice(-2)).toString('latin1').toLowerCase();
            if (tail.includes(stopAfter)) {
              cut = true;
              res.destroy();
              finish();
            }
          }
        });
        res.on('end', () => !cut && finish());
        res.on('error', (err) => !cut && reject(err));
      },
    );
    request.on('timeout', () => request.destroy(new Refused('timed out')));
    request.on('error', reject);
    request.end();
  });
}

/** Follow redirects by hand, so every hop is held to the same rules as the first. */
async function fetchFollowing(start: URL, limit: number, deadline: number, opts: Options, stopAfter?: string): Promise<Fetched | null> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await get(url, limit, deadline, opts, stopAfter);
    if (res.status >= 300 && res.status < 400) {
      url = res.url;
      continue;
    }
    return res.status === 200 ? res : null;
  }
  return null;
}

/** What kind of image these bytes are, going by the bytes alone; null for anything else. */
export function sniffImage(body: Buffer): string | null {
  if (body.length < 12) return null;
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (body.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  if (body.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0]))) return 'image/x-icon';
  if (body.subarray(0, 4).toString('latin1') === 'RIFF' && body.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const text = body.toString('utf8').replace(/^﻿/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(text)) {
    // a drawing only: nothing that runs, loads or embeds something else
    // also a prefixed element (<x:script>), an encoded character (&#106;avascript:) or an entity, which a
    // browser reads as one of the above
    if (/<script|<[\w.-]+:(script|foreignObject|iframe|embed|object|handler|use)\b|<foreignObject|<iframe|<embed|<object|<handler|\son\w+\s*=|javascript:|&#|<!ENTITY|<use[^>]+href\s*=\s*["']?https?:/i.test(text)) return null;
    return 'image/svg+xml';
  }
  return null;
}

interface Candidate {
  url: URL;
  score: number;
}

/** The icons a page offers in its head, best first. A size of about 128px is ideal for a small tile. */
export function iconCandidates(html: string, page: URL): URL[] {
  const found: Candidate[] = [];
  const base = /<base\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(html)?.[1];
  let root = page;
  try {
    if (base) root = new URL(base, page);
  } catch {
    root = page;
  }
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const attr = (name: string): string | null => {
      const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
      return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null;
    };
    const rel = (attr('rel') ?? '').toLowerCase().split(/\s+/);
    const href = attr('href');
    if (!href || !(rel.includes('icon') || rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed'))) continue;
    let url: URL;
    try {
      url = new URL(href.replace(/&amp;/g, '&'), root);
    } catch {
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const sizes = (attr('sizes') ?? '').toLowerCase();
    const type = (attr('type') ?? '').toLowerCase();
    const declared = Math.max(0, ...[...sizes.matchAll(/(\d+)x(\d+)/g)].map((m) => Number(m[1])));
    const svg = type.includes('svg') || /\.svg($|\?)/i.test(url.pathname) || sizes === 'any';
    const size = declared || (rel.includes('icon') ? (svg ? 128 : /\.ico($|\?)/i.test(url.pathname) ? 16 : 32) : 180);
    // big enough to be sharp on a small tile comes first, nearest 128px; anything smaller after, largest first
    found.push({ url, score: size >= 64 ? 10_000 - Math.abs(size - 128) : size });
  }
  found.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return found.map((c) => c.url).filter((u) => !seen.has(u.href) && !!seen.add(u.href));
}

/**
 * Returns a function that finds the icon on a website and hands it back as a data URL, or null when
 * the site cannot be reached, offers nothing, or offers something that is not a small image.
 */
export function createIconFetcher(opts: Options = {}): (website: string) => Promise<string | null> {
  return async (website) => {
    const deadline = Date.now() + BUDGET_MS;
    let site: URL;
    try {
      site = new URL(website);
    } catch {
      return null;
    }
    const vetted = async (url: URL): Promise<string | null> => {
      const res = await fetchFollowing(url, ICON_LIMIT + 1, deadline, opts).catch(() => null);
      if (!res || res.cut || res.body.length > ICON_LIMIT) return null;
      const type = sniffImage(res.body);
      return type ? `data:${type};base64,${res.body.toString('base64')}` : null;
    };

    const page = await fetchFollowing(site, PAGE_LIMIT, deadline, opts, '</head>').catch(() => null);
    // the page may have moved (to www, say): icons are looked for where it ended up
    const home = page?.url ?? site;
    const offered = page ? iconCandidates(page.body.toString('utf8'), home).slice(0, MAX_CANDIDATES) : [];
    for (const url of [...offered, new URL('/favicon.ico', home)]) {
      const icon = await vetted(url);
      if (icon) return icon;
    }
    return null;
  };
}

/**
 * Returns a function that reads one public web page and hands back its HTML, or null when it cannot be
 * reached or is not a page. Held to the same rules as the icon: public addresses only, every redirect
 * checked, and no more than `PAGE_LIMIT` read.
 */
export function createPageFetcher(opts: Options = {}): (address: string, budgetMs?: number) => Promise<{ url: string; html: string } | null> {
  return async (address, budgetMs = BUDGET_MS) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return null;
    }
    const res = await fetchFollowing(url, PAGE_LIMIT, Date.now() + budgetMs, opts).catch(() => null);
    if (!res) return null;
    const html = res.body.toString('utf8');
    // an image or a download is not something to read
    if (!/<(html|head|body|title|meta|div|p)\b/i.test(html.slice(0, 20_000))) return null;
    return { url: res.url.toString(), html };
  };
}

/** How long a request waits for the icon before answering without it. */
const GRACE_MS = 2500;

/**
 * Look for a website's icon and, when one turns up, hand it to `save`. A site that answers quickly has
 * its icon back in time to be returned; a slow one is left to finish on its own, and null is returned
 * for now.
 */
export async function iconSoon(
  fetchIcon: ((website: string) => Promise<string | null>) | undefined,
  website: string,
  save: (icon: string) => Promise<void>,
  graceMs = GRACE_MS,
): Promise<string | null> {
  if (!fetchIcon) return null;
  const work = fetchIcon(website)
    .then(async (icon) => {
      if (icon) await save(icon);
      return icon;
    })
    // a site that cannot be reached, or has nothing usable, is no reason to fail anything
    .catch(() => null);
  let timer: NodeJS.Timeout | undefined;
  const grace = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), graceMs);
  });
  try {
    return await Promise.race([work, grace]);
  } finally {
    clearTimeout(timer);
  }
}
