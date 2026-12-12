import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  connect,
  createCompany,
  type Db,
  decryptCredentials,
  encryptCredentials,
  forgetSecretsKeys,
  initEncryption,
  type KeyWrapper,
  masterKeyOf,
  migrate,
  openFile,
  rewrapFileKeys,
  sealFile,
  setAvatar,
  signUp,
  useKeyWrapper,
} from '../src';

/**
 * Encryption with AWS KMS, against a stand-in that behaves as KMS does where it matters: a key that never leaves
 * it, and an encryption context that must match exactly for a key to unwrap.
 */
function fakeKms(): KeyWrapper & { calls: string[] } {
  const master = randomBytes(32);
  const calls: string[] = [];
  const seal = (plain: Buffer, context: Record<string, string>) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', master, iv);
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  };
  return {
    calls,
    describe: 'fake KMS',
    async generate(context) {
      calls.push(`generate ${context.purpose}`);
      const plain = randomBytes(32);
      return { plain: Buffer.from(plain), wrapped: seal(plain, context) };
    },
    async wrap(plain, context) {
      calls.push(`wrap ${context.purpose}`);
      return seal(plain, context);
    },
    async unwrap(wrapped, context) {
      calls.push(`unwrap ${context.purpose}`);
      const raw = Buffer.from(wrapped, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', master, raw.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    },
  };
}

const plain = new TextEncoder().encode('Figma invoice, $1,200.00');
let db: Db;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});
afterEach(() => {
  useKeyWrapper('files', undefined);
  useKeyWrapper('secrets', undefined);
  forgetSecretsKeys();
});
afterAll(async () => {
  await db.close();
});

describe('file keys wrapped by KMS', () => {
  it('asks KMS for each file key, and opens the file only as the file it was sealed for', async () => {
    const kms = fakeKms();
    useKeyWrapper('files', kms);
    const sealed = await sealFile('file-a', plain);
    expect(sealed.wrappedKey.startsWith('v2.kms.')).toBe(true);
    expect(masterKeyOf(sealed.wrappedKey)).toBe('kms');
    expect(await openFile('file-a', sealed.body, sealed.wrappedKey)).toEqual(plain);
    expect(kms.calls).toEqual(['generate ducat-file', 'unwrap ducat-file']);
    // KMS refuses to unwrap the key for any other file
    await expect(openFile('file-b', sealed.body, sealed.wrappedKey)).rejects.toThrow();

    // a server without KMS set up cannot open it, and says why
    useKeyWrapper('files', null);
    await expect(openFile('file-a', sealed.body, sealed.wrappedKey)).rejects.toThrow(/KMS_FILES_KEY_ID/);
  });

  it('moves file keys from the old master key to KMS at start, leaving the stored bytes alone', async () => {
    const user = await signUp(db, { email: `kms${Date.now()}@example.com`, name: 'Kms', password: 'correct horse battery' });
    const id = crypto.randomUUID();
    const old = await sealFile(id, plain);
    expect(old.wrappedKey.startsWith('v1.')).toBe(true);
    await setAvatar(db, user.id, { id, name: 'me.png', contentType: 'image/png', size: plain.byteLength, storageKey: `users/x/${id}`, wrappedKey: old.wrappedKey });

    useKeyWrapper('files', fakeKms());
    expect((await rewrapFileKeys(db)).rewrapped).toBeGreaterThanOrEqual(1);
    const [row] = await db.query<{ wrapped_key: string }>(`select wrapped_key from files where id = $1`, [id]);
    expect(row!.wrapped_key.startsWith('v2.kms.')).toBe(true);
    expect(await openFile(id, old.body, row!.wrapped_key)).toEqual(plain);
    expect((await rewrapFileKeys(db)).rewrapped).toBe(0);
  });
});

describe('the secrets key wrapped by KMS', () => {
  // one KMS key for the whole block, as one deployment has: the secrets key made first is read back after
  const kms = fakeKms();
  it('makes one secrets key, seals new secrets under it, and moves old ones to it', async () => {
    const user = await signUp(db, { email: `secrets${Date.now()}@example.com`, name: 'Secrets', password: 'correct horse battery' });
    const company = await createCompany(db, user.id, { name: 'Sealed Co' });
    // an AI key sealed the old way, before KMS
    const before = encryptCredentials({ key: 'sk-old' });
    expect(before.startsWith('v1.')).toBe(true);
    await db.query(`update companies set model_key = $2 where id = $1`, [company.id, before]);

    useKeyWrapper('secrets', kms);
    // set up but not yet read from KMS: nothing is sealed the old way by mistake
    expect(() => encryptCredentials({ key: 'x' })).toThrow(/has not been read from KMS/);

    const first = await initEncryption(db);
    expect(first.secretsKey).toMatchObject({ made: true });
    expect(first.resealed).toBeGreaterThanOrEqual(1);
    const [row] = await db.query<{ model_key: string }>(`select model_key from companies where id = $1`, [company.id]);
    expect(row!.model_key.startsWith(`v2.${first.secretsKey!.id}.`)).toBe(true);
    expect(decryptCredentials(row!.model_key)).toEqual({ key: 'sk-old' });

    // only the wrapped key is stored
    const [stored] = await db.query<{ wrapped: string }>(`select wrapped from encryption_keys where id = $1`, [first.secretsKey!.id]);
    expect(stored!.wrapped).not.toContain(first.secretsKey!.id);

    // a new process reads the same key back, and there is nothing left to move
    forgetSecretsKeys();
    expect(() => decryptCredentials(row!.model_key)).toThrow(/is not loaded/);
    const again = await initEncryption(db);
    expect(again).toMatchObject({ secretsKey: { id: first.secretsKey!.id, made: false }, resealed: 0 });
    expect(decryptCredentials(row!.model_key)).toEqual({ key: 'sk-old' });
    expect(kms.calls.filter((c) => c.startsWith('generate'))).toHaveLength(1);
  });

  it('refuses a secret moved to another key id, and will not start with the wrong KMS key', async () => {
    useKeyWrapper('secrets', kms);
    const { secretsKey } = await initEncryption(db);
    const sealed = encryptCredentials({ accessToken: 'tok' });
    const parts = sealed.split('.');
    parts[1] = 'someotherkey';
    expect(() => decryptCredentials(parts.join('.'))).toThrow();
    expect(decryptCredentials(sealed)).toEqual({ accessToken: 'tok' });
    expect(secretsKey).not.toBeNull();

    // another KMS key cannot unwrap the stored secrets key, so the server stops rather than sealing anything
    forgetSecretsKeys();
    useKeyWrapper('secrets', fakeKms());
    await expect(initEncryption(db)).rejects.toThrow();
  });
});
