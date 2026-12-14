import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Db, masterKeyOf, masterKeys, migrate, openFile, rewrapFileKeys, sealFile, setAvatar, signUp } from '../src';

const plain = new TextEncoder().encode('Blue Bottle, $12.40, paid by card');
const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe('sealing files with keys of their own', () => {
  it('opens what it sealed, and nothing in the sealed bytes gives it away', async () => {
    const a = await sealFile('file-a', plain);
    expect(await openFile('file-a', a.body, a.wrappedKey)).toEqual(plain);
    expect(Buffer.from(a.body).includes(Buffer.from('Blue Bottle'))).toBe(false);
    // the same file sealed twice shares neither bytes nor key
    const again = await sealFile('file-a', plain);
    expect(Buffer.from(again.body).equals(Buffer.from(a.body))).toBe(false);
    expect(again.wrappedKey).not.toBe(a.wrappedKey);
    expect(masterKeyOf(a.wrappedKey)).toBe(masterKeys().current.id);
  });

  it('refuses a changed byte, a key from another file, or a file moved to another row', async () => {
    const a = await sealFile('file-a', plain);
    const b = await sealFile('file-b', plain);
    const flipped = a.body.slice();
    flipped[20] = flipped[20]! ^ 1;
    await expect(openFile('file-a', flipped, a.wrappedKey)).rejects.toThrow();
    await expect(openFile('file-a', a.body, b.wrappedKey)).rejects.toThrow();
    await expect(openFile('file-b', a.body, a.wrappedKey)).rejects.toThrow();
    await expect(openFile('file-a', plain, a.wrappedKey)).rejects.toThrow('Not a sealed file.');
  });

  it('reads files under an earlier master key, and not once that key is gone', async () => {
    process.env.FILES_MASTER_KEY = 'first-master-key-0123456789abcdef';
    const a = await sealFile('file-a', plain);
    process.env.FILES_MASTER_KEY = 'second-master-key-0123456789abcde';
    process.env.FILES_MASTER_KEYS_PREVIOUS = 'first-master-key-0123456789abcdef';
    expect(await openFile('file-a', a.body, a.wrappedKey)).toEqual(plain);
    delete process.env.FILES_MASTER_KEYS_PREVIOUS;
    await expect(openFile('file-a', a.body, a.wrappedKey)).rejects.toThrow(/is not configured/);
  });
});

describe('rotating the master key', () => {
  let db: Db;
  beforeAll(async () => {
    db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
    await migrate(db);
  });
  afterAll(async () => {
    await db.close();
  });

  it('rewraps each file key under the new master key, leaving the stored bytes alone', async () => {
    process.env.FILES_MASTER_KEY = 'old-master-key-0123456789abcdefgh';
    const user = await signUp(db, { email: `sealed${Date.now()}@example.com`, name: 'Sealed', password: 'correct horse battery' });
    const id = crypto.randomUUID();
    const sealed = await sealFile(id, plain);
    await setAvatar(db, user.id, { id, name: 'me.png', contentType: 'image/png', size: plain.byteLength, storageKey: `users/x/${id}`, wrappedKey: sealed.wrappedKey });

    process.env.FILES_MASTER_KEY = 'new-master-key-0123456789abcdefgh';
    process.env.FILES_MASTER_KEYS_PREVIOUS = 'old-master-key-0123456789abcdefgh';
    const result = await rewrapFileKeys(db);
    expect(result.rewrapped).toBeGreaterThanOrEqual(1);
    const [row] = await db.query<{ wrapped_key: string }>(`select wrapped_key from files where id = $1`, [id]);
    expect(masterKeyOf(row!.wrapped_key)).toBe(masterKeys().current.id);

    // the old master key can go: the same bytes open with the rewrapped key alone
    delete process.env.FILES_MASTER_KEYS_PREVIOUS;
    expect(await openFile(id, sealed.body, row!.wrapped_key)).toEqual(plain);
    expect((await rewrapFileKeys(db)).rewrapped).toBe(0);
  });
});
