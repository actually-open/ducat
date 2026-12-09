import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, createDataSource, normalizeDatabaseUrl, sourceOf } from '../src';

const base = 'postgresql://app:s%40cret@db.example.test:5432/books';

describe('normalizeDatabaseUrl', () => {
  it('leaves a URL without sslrootcert=system alone', () => {
    for (const url of [
      base,
      `${base}?sslmode=require`,
      `${base}?sslmode=verify-full&sslrootcert=/etc/ssl/ca.pem`,
      `${base}?application_name=system`,
    ]) {
      expect(normalizeDatabaseUrl(url)).toBe(url);
    }
  });

  it('drops sslrootcert=system and asks for full verification', () => {
    expect(normalizeDatabaseUrl(`${base}?sslmode=verify-full&sslrootcert=system`)).toBe(`${base}?sslmode=verify-full`);
    expect(normalizeDatabaseUrl(`${base}?sslrootcert=system`)).toBe(`${base}?sslmode=verify-full`);
    expect(normalizeDatabaseUrl(`${base}?sslrootcert=system&sslmode=require&application_name=ducat`)).toBe(
      `${base}?application_name=ducat&sslmode=verify-full`,
    );
  });

  it('gives node-postgres a URL it can open, with the certificate still checked', () => {
    const url = `${base}?sslmode=verify-full&sslrootcert=system`;
    // the URL as the host hands it out: read as a path to a file named "system"
    expect(() => new pg.Client({ connectionString: url })).toThrow(/ENOENT/);

    const client = new pg.Client({ connectionString: normalizeDatabaseUrl(url) });
    const { ssl, host, password, database } = (client as any).connectionParameters;
    expect(ssl).toEqual({});
    expect(ssl.rejectUnauthorized).toBeUndefined();
    expect({ host, password, database }).toEqual({ host: 'db.example.test', password: 's@cret', database: 'books' });
  });

  it('is applied to the application pool and to the migration data source', async () => {
    const db = await connectPostgres(`${base}?sslmode=verify-full&sslrootcert=system`);
    try {
      const source = sourceOf(db);
      expect(source).toEqual({ kind: 'postgres', url: `${base}?sslmode=verify-full` });
      expect((createDataSource(source).options as { url?: string }).url).toBe(`${base}?sslmode=verify-full`);
    } finally {
      await db.close();
    }
  });
});
