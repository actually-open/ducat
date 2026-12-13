import { randomBytes } from 'node:crypto';
import type { Db } from './db';

/** Letters and digits that cannot be misread for each other in a text: no 0/O, 1/l/I. */
const ALPHABET = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const SLUG_LENGTH = 7;
export const SHORT_SLUG = /^[2-9a-km-zA-HJ-NP-Z]{7}$/;

function newSlug(): string {
  const bytes = randomBytes(SLUG_LENGTH * 2);
  let out = '';
  // drop the bytes that would favour the first letters, so every letter is as likely
  const limit = 256 - (256 % ALPHABET.length);
  for (const b of bytes) {
    if (b >= limit) continue;
    out += ALPHABET[b % ALPHABET.length];
    if (out.length === SLUG_LENGTH) return out;
  }
  return out.length === SLUG_LENGTH ? out : newSlug();
}

/** The slug for an address: the one it already has, or a new one. */
export async function shortenUrl(db: Db, url: string): Promise<string> {
  const [found] = await db.query<{ slug: string }>(`select slug from short_links where md5(url) = md5($1) and url = $1`, [url]);
  if (found) return found.slug;
  for (let tries = 0; tries < 5; tries++) {
    const slug = newSlug();
    const [row] = await db.query<{ slug: string }>(
      `insert into short_links (slug, url) values ($1, $2)
       on conflict do nothing
       returning slug`,
      [slug, url],
    );
    if (row) return row.slug;
    // taken: by the same address made at the same moment, or (rarely) the slug by another address
    const [again] = await db.query<{ slug: string }>(`select slug from short_links where md5(url) = md5($1) and url = $1`, [url]);
    if (again) return again.slug;
  }
  throw new Error('Could not make a short link.');
}

/** The address a slug stands for, or null. */
export async function resolveShortLink(db: Db, slug: string): Promise<string | null> {
  if (!SHORT_SLUG.test(slug)) return null;
  const [row] = await db.query<{ url: string }>(`select url from short_links where slug = $1`, [slug]);
  return row?.url ?? null;
}

/** Every http(s) address in a text, without the punctuation that ends a sentence after it. */
const URL_IN_TEXT = /https?:\/\/[^\s<>"'()]+[^\s<>"'().,;:!?]/g;

/**
 * A text with each address on one of `origins` swapped for its short form, `${shortBase}/go/<slug>`.
 * Other addresses, and ones already short, are left as written.
 */
export async function shortenLinksIn(db: Db, text: string, origins: string[], shortBase: string): Promise<string> {
  const allowed = new Set(origins.map((o) => new URL(o).origin));
  const base = shortBase.replace(/\/$/, '');
  const found = [...new Set(text.match(URL_IN_TEXT) ?? [])].filter((u) => {
    try {
      const url = new URL(u);
      return allowed.has(url.origin) && !u.startsWith(`${base}/go/`);
    } catch {
      return false;
    }
  });
  if (!found.length) return text;
  const short = new Map<string, string>();
  for (const u of found) short.set(u, `${base}/go/${await shortenUrl(db, u)}`);
  return text.replace(URL_IN_TEXT, (u) => short.get(u) ?? u);
}
