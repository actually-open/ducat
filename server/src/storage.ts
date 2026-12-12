import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { AwsClient } from 'aws4fetch';

/**
 * Where files are kept: a private Cloudflare R2 bucket, spoken to over its S3 API with signed requests. The bucket
 * is never public. The server puts each file itself (so the bucket needs no CORS rules), and a person reading one
 * is sent to a link signed for a few minutes.
 *
 *   PUT    https://<account>.r2.cloudflarestorage.com/<bucket>/<key>   (signed headers)
 *   DELETE the same
 *   GET    the same, signed in the query (X-Amz-Expires, X-Amz-Signature), with response-content-type and
 *          response-content-disposition so the browser shows or saves it as it should
 */

export interface FileStore {
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  /** A link that reads the file for `expiresIn` seconds. */
  signedUrl(key: string, opts: { contentType: string; filename?: string; inline: boolean; expiresIn?: number }): Promise<string>;
  delete(key: string): Promise<void>;
  /** The bytes, for a store with no links of its own to hand out (one on this machine): the server sends them itself. */
  read?(key: string): Promise<Uint8Array | null>;
}

export interface R2Config {
  accessKeyId?: string;
  secretAccessKey?: string;
  bucket?: string;
  /** The account's S3 endpoint, https://<account id>.r2.cloudflarestorage.com; made from the account id when not given. */
  endpoint?: string;
  accountId?: string;
}

/** The settings still missing for R2, by name; empty when it can be used. */
export function r2Missing(config: R2Config): string[] {
  const missing: string[] = [];
  if (!config.accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!config.secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (!config.bucket) missing.push('R2_BUCKET');
  if (!config.endpoint && !config.accountId) missing.push('R2_ACCOUNT_ID (or R2_ENDPOINT)');
  return missing;
}

/** A header value that names a file for download, plain and UTF-8 both (RFC 6266). */
export function contentDisposition(inline: boolean, filename?: string): string {
  const kind = inline ? 'inline' : 'attachment';
  if (!filename) return kind;
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

export function r2Store(config: R2Config, fetcher: typeof fetch = fetch): FileStore {
  const missing = r2Missing(config);
  if (missing.length) throw new Error(`R2 needs ${missing.join(', ')}.`);
  const client = new AwsClient({ accessKeyId: config.accessKeyId!, secretAccessKey: config.secretAccessKey!, service: 's3', region: 'auto' });
  const base = (config.endpoint ?? `https://${config.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, '');
  // each part of the key escaped on its own, so "/" still separates them
  const urlOf = (key: string) => `${base}/${encodeURIComponent(config.bucket!)}/${key.split('/').map(encodeURIComponent).join('/')}`;

  const send = async (request: Request, what: string) => {
    const res = await fetcher(await client.sign(request));
    if (!res.ok && !(request.method === 'DELETE' && res.status === 404)) {
      throw new Error(`R2 ${what} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
  };

  return {
    async put(key, body, contentType) {
      await send(new Request(urlOf(key), { method: 'PUT', body, headers: { 'content-type': contentType, 'content-length': String(body.byteLength) } }), 'upload');
    },
    async signedUrl(key, { contentType, filename, inline, expiresIn = 300 }) {
      const url = new URL(urlOf(key));
      url.searchParams.set('X-Amz-Expires', String(expiresIn));
      url.searchParams.set('response-content-type', contentType);
      url.searchParams.set('response-content-disposition', contentDisposition(inline, filename));
      const signed = await client.sign(new Request(url, { method: 'GET' }), { aws: { signQuery: true } });
      return signed.url;
    },
    async delete(key) {
      await send(new Request(urlOf(key), { method: 'DELETE' }), 'delete');
    },
  };
}

/** Kept in memory, for tests. */
export function memoryStore(): FileStore & { files: Map<string, { body: Uint8Array; contentType: string }> } {
  const files = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    files,
    async put(key, body, contentType) {
      files.set(key, { body, contentType });
    },
    async signedUrl() {
      throw new Error('A memory store has no links; read the file instead.');
    },
    async delete(key) {
      files.delete(key);
    },
    async read(key) {
      return files.get(key)?.body ?? null;
    },
  };
}

/** Kept on this machine's disk, for a laptop without R2. Never used in production, whose disk is wiped on deploy. */
export function diskStore(dir: string): FileStore {
  const pathOf = (key: string) => {
    const full = resolve(dir, ...key.split('/').map((part) => decodeURIComponent(part).replace(/[\\/]/g, '_')));
    if (!full.startsWith(resolve(dir) + sep)) throw new Error('Bad file key.');
    return full;
  };
  return {
    async put(key, body) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
    },
    async signedUrl() {
      throw new Error('A disk store has no links; read the file instead.');
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
    async read(key) {
      return readFile(pathOf(key)).catch(() => null);
    },
  };
}
/** What a file's first bytes say it is, for the kinds people upload; null for anything else. */
export function sniff(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png';
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif';
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (starts(0x25, 0x50, 0x44, 0x46)) return 'application/pdf';
  // HEIC/HEIF, which iPhones take photos in: "ftyp" then a brand
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (/^(heic|heix|hevc|mif1|msf1)$/.test(brand)) return 'image/heic';
  }
  return null;
}
