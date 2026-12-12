import { randomBytes } from 'node:crypto';
import type { Db } from './db';
import { keyWrapper } from './kms';

/**
 * The secrets key: what seals bank and processor credentials, companies' AI keys and authenticator secrets.
 * With KMS set up (KMS_SECRETS_KEY_ID, see kms.ts) it is a data key made by KMS and stored only wrapped, in
 * encryption_keys. The server unwraps it once at start (initSecretsKeys) and keeps it in memory, because
 * credentials are sealed and opened in many places that cannot wait on a request each time.
 *
 * Without KMS, credentials are sealed with a key derived from FLORIN_SECRET_KEY, as before (connections.ts).
 */

interface SecretsKey {
  id: string;
  key: Buffer;
}

let loaded: { current: SecretsKey; all: Map<string, Buffer> } | null = null;

const context = (id: string) => ({ purpose: 'ducat-secrets', key: id });

/**
 * Unwrap every secrets key, making the first if there is none. Call before anything seals or opens a secret;
 * a no-op without KMS. Returns the key new secrets are sealed with, for the log.
 */
export async function initSecretsKeys(db: Db): Promise<{ id: string; made: boolean } | null> {
  const kms = keyWrapper('secrets');
  if (!kms) {
    loaded = null;
    return null;
  }
  let rows = await db.query<{ id: string; wrapped: string }>(`select id, wrapped from encryption_keys where purpose = 'secrets' order by created_at desc`);
  let made = false;
  if (!rows.length) {
    const id = randomBytes(8).toString('hex');
    const fresh = await kms.generate(context(id));
    fresh.plain.fill(0);
    // two instances starting at once: the first to insert wins, the other reads it back
    await db.query(`insert into encryption_keys (id, purpose, wrapped) values ($1, 'secrets', $2) on conflict do nothing`, [id, fresh.wrapped]);
    rows = await db.query<{ id: string; wrapped: string }>(`select id, wrapped from encryption_keys where purpose = 'secrets' order by created_at desc`);
    made = rows[0]?.id === id;
  }
  const all = new Map<string, Buffer>();
  for (const row of rows) all.set(row.id, await kms.unwrap(row.wrapped, context(row.id)));
  const id = rows[0]!.id;
  loaded = { current: { id, key: all.get(id)! }, all };
  return { id, made };
}

/** The key new secrets are sealed with, or null to seal them the old way. Throws if KMS is set up but not yet read. */
export function currentSecretsKey(): SecretsKey | null {
  if (loaded) return loaded.current;
  if (keyWrapper('secrets')) throw new Error('The secrets key has not been read from KMS yet (initSecretsKeys).');
  return null;
}

/** A secrets key by its id, to open what it sealed. */
export function secretsKey(id: string): Buffer {
  const key = loaded?.all.get(id);
  if (!key) throw new Error(`The secrets key ${id} is not loaded. Is KMS set up (KMS_SECRETS_KEY_ID), and was initSecretsKeys called?`);
  return key;
}

/** Tests only: forget the keys read, as a new process would. */
export function forgetSecretsKeys(): void {
  loaded = null;
}
