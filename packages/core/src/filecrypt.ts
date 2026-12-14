import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { developing } from './connections';
import type { Db } from './db';
import { keyWrapper } from './kms';

/**
 * Envelope encryption for stored files. Each file is sealed with its own random 256-bit data key
 * (AES-256-GCM), and only the sealed bytes go to the bucket. The data key is itself sealed ("wrapped") with a
 * master key that never leaves the server, and kept in the file's row. So the bucket alone reads nothing, the
 * database alone reads nothing, and changing the master key means rewrapping small keys, never re-uploading
 * files.
 *
 * The file's id is bound into both seals as associated data, so a sealed file or key moved to another row
 * fails to open.
 *
 * With KMS (KMS_FILES_KEY_ID, see kms.ts) each data key is wrapped by AWS KMS, and comes back "v2.kms.<blob>":
 * the master key is then in KMS and never on the server, and each file opened is one request in CloudTrail.
 * Keys wrapped before KMS was set up are moved to it at start (rewrapFileKeys).
 *
 * Without KMS, a master key held by the server, "v1.<fingerprint>...":
 *   FILES_MASTER_KEY            the current one (32+ random bytes, base64). Unset, one is derived from
 *                               FLORIN_SECRET_KEY, so a server that has that already encrypts.
 *   FILES_MASTER_KEYS_PREVIOUS  earlier ones, comma-separated, still read while their keys are rewrapped.
 * Each wrapped key names its master key by a fingerprint, never the key.
 */

/** The first bytes of every sealed file: "DCF" and a format version. */
const MAGIC = Buffer.from('DCF1');
const IV = 12;
const TAG = 16;

interface MasterKey {
  id: string;
  key: Buffer;
}

const fingerprint = (key: Buffer): string => createHash('sha256').update('ducat file master key').update(key).digest('hex').slice(0, 16);

function masterFrom(secret: string): MasterKey {
  const key = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), 'ducat files v1', 32));
  return { id: fingerprint(key), key };
}

function derived(): MasterKey {
  const secret = process.env.FLORIN_SECRET_KEY;
  if (secret) return masterFrom(secret);
  if (!developing()) throw new Error('FILES_MASTER_KEY or FLORIN_SECRET_KEY must be set to store files.');
  // development only, like the credentials key: fixed so files stay readable across restarts
  return masterFrom('florin-development-key');
}

/** The master key new files are wrapped with, and every one that can still be read. */
export function masterKeys(): { current: MasterKey; all: MasterKey[] } {
  const current = process.env.FILES_MASTER_KEY ? masterFrom(process.env.FILES_MASTER_KEY) : derived();
  const previous = (process.env.FILES_MASTER_KEYS_PREVIOUS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map(masterFrom);
  // the key FLORIN_SECRET_KEY gives is always readable, so moving to a FILES_MASTER_KEY of its own loses nothing
  const fallback = process.env.FILES_MASTER_KEY && (process.env.FLORIN_SECRET_KEY || developing()) ? [derived()] : [];
  const all = [current, ...previous, ...fallback].filter((k, i, list) => list.findIndex((o) => o.id === k.id) === i);
  return { current, all };
}

function gcmSeal(key: Buffer, plain: Uint8Array, aad: string): { iv: Buffer; body: Buffer; tag: Buffer } {
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return { iv, body, tag: cipher.getAuthTag() };
}

function gcmOpen(key: Buffer, iv: Buffer, body: Buffer, tag: Buffer, aad: string): Buffer {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/** A data key wrapped with a master key: "v1.<master fingerprint>.<iv>.<tag>.<sealed key>". */
function wrap(dataKey: Buffer, fileId: string, master: MasterKey): string {
  const { iv, body, tag } = gcmSeal(master.key, dataKey, `ducat file key:${fileId}`);
  return ['v1', master.id, iv.toString('base64'), tag.toString('base64'), body.toString('base64')].join('.');
}

function unwrap(wrapped: string, fileId: string): Buffer {
  const [version, masterId, iv, tag, body] = wrapped.split('.');
  if (version !== 'v1' || !masterId || !iv || !tag || !body) throw new Error('Unreadable file key.');
  const master = masterKeys().all.find((k) => k.id === masterId);
  if (!master) throw new Error(`The master key this file was sealed with (${masterId}) is not configured.`);
  return gcmOpen(master.key, Buffer.from(iv, 'base64'), Buffer.from(body, 'base64'), Buffer.from(tag, 'base64'), `ducat file key:${fileId}`);
}

/** Which master key a wrapped key names: a fingerprint, or "kms". */
export const masterKeyOf = (wrapped: string): string | undefined => wrapped.split('.')[1];

/** What KMS is told each file key is for: the file it belongs to, so it opens for no other. */
const fileContext = (fileId: string) => ({ purpose: 'ducat-file', file: fileId });
const KMS_PREFIX = 'v2.kms.';

async function unwrapAny(wrapped: string, fileId: string): Promise<Buffer> {
  if (!wrapped.startsWith(KMS_PREFIX)) return unwrap(wrapped, fileId);
  const kms = keyWrapper('files');
  if (!kms) throw new Error('This file key is wrapped by KMS, and KMS is not set up here (KMS_FILES_KEY_ID).');
  return kms.unwrap(wrapped.slice(KMS_PREFIX.length), fileContext(fileId));
}

/** Seal a file under a new data key: the bytes for the bucket, and the wrapped key for its row. */
export async function sealFile(fileId: string, plain: Uint8Array): Promise<{ body: Uint8Array; wrappedKey: string }> {
  const kms = keyWrapper('files');
  const made = kms ? await kms.generate(fileContext(fileId)) : null;
  const dataKey = made ? made.plain : randomBytes(32);
  try {
    const { iv, body, tag } = gcmSeal(dataKey, plain, `ducat file:${fileId}`);
    return {
      body: new Uint8Array(Buffer.concat([MAGIC, iv, body, tag])),
      wrappedKey: made ? `${KMS_PREFIX}${made.wrapped}` : wrap(dataKey, fileId, masterKeys().current),
    };
  } finally {
    dataKey.fill(0);
  }
}

/** Open what sealFile made. Throws if a byte was changed, or the file or key belongs to another row. */
export async function openFile(fileId: string, sealed: Uint8Array, wrappedKey: string): Promise<Uint8Array> {
  const bytes = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (bytes.byteLength < MAGIC.length + IV + TAG || !bytes.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Not a sealed file.');
  const dataKey = await unwrapAny(wrappedKey, fileId);
  try {
    const iv = bytes.subarray(MAGIC.length, MAGIC.length + IV);
    const body = bytes.subarray(MAGIC.length + IV, bytes.byteLength - TAG);
    const tag = bytes.subarray(bytes.byteLength - TAG);
    return new Uint8Array(gcmOpen(dataKey, iv, body, tag, `ducat file:${fileId}`));
  } finally {
    dataKey.fill(0);
  }
}

/**
 * Wrap every file key that is not under the current master key with the current one: KMS when it is set up,
 * else FILES_MASTER_KEY. Only the small keys in the database change; the files in the bucket stay as they are.
 * Run at start, so moving to KMS is: set KMS_FILES_KEY_ID and deploy, keeping the old master key until the log
 * says every key moved. Rotating a master key without KMS is: set the new FILES_MASTER_KEY, put the old one in
 * FILES_MASTER_KEYS_PREVIOUS, deploy, then drop the old one.
 */
export async function rewrapFileKeys(db: Db): Promise<{ rewrapped: number; unreadable: number }> {
  const kms = keyWrapper('files');
  const current = kms ? null : masterKeys().current;
  const rows = await db.query<{ id: string; wrapped_key: string }>(
    `select id, wrapped_key from files where wrapped_key is not null and split_part(wrapped_key, '.', 2) <> $1`,
    [current ? current.id : 'kms'],
  );
  let rewrapped = 0;
  let unreadable = 0;
  for (const row of rows) {
    let dataKey: Buffer;
    try {
      dataKey = await unwrapAny(row.wrapped_key, row.id);
    } catch {
      unreadable += 1;
      continue;
    }
    try {
      // only if no one else rewrapped it meanwhile
      const next = kms ? `${KMS_PREFIX}${await kms.wrap(dataKey, fileContext(row.id))}` : wrap(dataKey, row.id, current!);
      await db.query(`update files set wrapped_key = $3 where id = $1 and wrapped_key = $2`, [row.id, row.wrapped_key, next]);
      rewrapped += 1;
    } finally {
      dataKey.fill(0);
    }
  }
  return { rewrapped, unreadable };
}
