import { decryptCredentials, encryptCredentials, sealedUnderCurrentKey } from './connections';
import type { Db } from './db';
import { initSecretsKeys } from './secretkeys';

/** Every column that holds a sealed secret, by table, and the column of its key. */
const SEALED: { table: string; column: string }[] = [
  { table: 'connections', column: 'credentials' },
  { table: 'quickbooks_connections', column: 'credentials' },
  { table: 'companies', column: 'model_key' },
  { table: 'totp_authenticators', column: 'secret' },
  { table: 'tax_profiles', column: 'ein' },
  { table: 'tax_owners', column: 'tax_id' },
];

/**
 * Read the secrets key from KMS, then seal again under it whatever was sealed under another key (the one
 * FLORIN_SECRET_KEY gives, or an older KMS key). Run once at start, before serving. Without KMS it does nothing.
 * A value no key here opens is left alone and counted, so a missing key is reported, never written over.
 */
export async function initEncryption(db: Db): Promise<{ secretsKey: { id: string; made: boolean } | null; resealed: number; unreadable: number }> {
  const secretsKey = await initSecretsKeys(db);
  let resealed = 0;
  let unreadable = 0;
  if (!secretsKey) return { secretsKey, resealed, unreadable };
  for (const { table, column } of SEALED) {
    const rows = await db.query<{ id: string; value: string }>(`select id, ${column} as value from ${table} where ${column} is not null`);
    for (const row of rows) {
      if (sealedUnderCurrentKey(row.value)) continue;
      let plain: Record<string, string>;
      try {
        plain = decryptCredentials(row.value);
      } catch {
        unreadable += 1;
        continue;
      }
      // only if nothing changed it meanwhile
      await db.query(`update ${table} set ${column} = $3 where id = $1 and ${column} = $2`, [row.id, row.value, encryptCredentials(plain)]);
      resealed += 1;
    }
  }
  return { secretsKey, resealed, unreadable };
}
