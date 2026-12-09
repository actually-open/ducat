import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';

/**
 * The only database surface the rest of Ducat sees. Two implementations:
 * node-postgres for PlanetScale Postgres (or any Postgres), and PGlite, an
 * embedded Postgres used for local development and tests.
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Run several statements with no parameters. */
  exec(sql: string): Promise<void>;
  /** Run fn in one transaction. Nested calls join the outer transaction. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** What a Db is connected to, so migrations can reach the same database. */
export type DbSource = { kind: 'postgres'; url: string } | { kind: 'pglite'; pglite: PGlite };

const sources = new WeakMap<Db, DbSource>();

export function sourceOf(db: Db): DbSource {
  const source = sources.get(db);
  if (!source) throw new Error('This Db was not opened by connect(); migrations need the connection it came from.');
  return source;
}

const INT8 = 20;
const DATE = 1082;
const NUMERIC = 1700;

function toSafeNumber(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) && Number.isInteger(n)) {
    throw new Error(`integer ${value} is outside the safe range`);
  }
  return n;
}

/** Inside a transaction every nested tx() simply joins it. */
function joined(run: Pick<Db, 'query' | 'exec'>): Db {
  const self: Db = {
    query: run.query,
    exec: run.exec,
    tx: (fn) => fn(self),
    close: async () => {},
  };
  return self;
}

/**
 * PlanetScale and other hosts hand out URLs with `sslrootcert=system`, which
 * to libpq means "verify the server against the operating system's
 * certificate authorities". node-postgres reads the value as a file path and
 * fails opening a file called "system". Node already verifies against its own
 * list of public authorities when no CA is given, so the parameter is dropped
 * and full verification is asked for, which is what libpq does with it.
 */
export function normalizeDatabaseUrl(url: string): string {
  const at = url.indexOf('?');
  if (at < 0) return url;
  const params = url.slice(at + 1).split('&').filter(Boolean);
  const name = (param: string) => param.split('=', 1)[0]!.toLowerCase();
  if (!params.some((p) => name(p) === 'sslrootcert' && p.slice(p.indexOf('=') + 1).toLowerCase() === 'system')) {
    return url;
  }
  const kept = params.filter((p) => name(p) !== 'sslrootcert' && name(p) !== 'sslmode');
  return `${url.slice(0, at)}?${[...kept, 'sslmode=verify-full'].join('&')}`;
}

export async function connectPostgres(databaseUrl: string): Promise<Db> {
  const connectionString = normalizeDatabaseUrl(databaseUrl);
  const pg = (await import('pg')).default;
  // amounts are bigint minor units, dates stay as YYYY-MM-DD strings
  pg.types.setTypeParser(INT8, toSafeNumber);
  pg.types.setTypeParser(NUMERIC, toSafeNumber);
  pg.types.setTypeParser(DATE, (v: string) => v);
  const pool = new pg.Pool({ connectionString, max: 10 });
  const db: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return res.rows as T[];
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn(
          joined({
            async query<R>(sql: string, params: unknown[] = []) {
              const res = await client.query(sql, params);
              return res.rows as R[];
            },
            async exec(sql) {
              await client.query(sql);
            },
          }),
        );
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
  sources.set(db, { kind: 'postgres', url: connectionString });
  return db;
}

/** Embedded Postgres. Pass a directory to persist, or nothing for in-memory. */
export async function connectPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const parsers = {
    [INT8]: toSafeNumber,
    [NUMERIC]: toSafeNumber,
    [DATE]: (v: string) => v,
  };
  if (dataDir) await mkdir(dirname(dataDir), { recursive: true });
  const pg = await PGlite.create({ dataDir, parsers });
  const db: Db = {
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pg.query(sql, params);
      return res.rows as T[];
    },
    async exec(sql) {
      await pg.exec(sql);
    },
    async tx<T>(fn: (db: Db) => Promise<T>) {
      return (await pg.transaction(async (tx) =>
        fn(
          joined({
            async query<R>(sql: string, params: unknown[] = []) {
              const res = await tx.query(sql, params);
              return res.rows as R[];
            },
            async exec(sql) {
              await tx.exec(sql);
            },
          }),
        ),
      )) as T;
    },
    async close() {
      await pg.close();
    },
  };
  sources.set(db, { kind: 'pglite', pglite: pg });
  return db;
}

/** DATABASE_URL set: real Postgres. Otherwise embedded, persisted under dataDir. */
export async function connect(opts: { databaseUrl?: string; dataDir?: string } = {}): Promise<Db> {
  if (opts.databaseUrl) return connectPostgres(opts.databaseUrl);
  return connectPglite(opts.dataDir);
}

/** Postgres error fields we rely on, present on both drivers. */
export function pgError(err: unknown): { code?: string; constraint?: string; message: string } {
  const e = err as { code?: string; constraint?: string; message?: string };
  return { code: e?.code, constraint: e?.constraint, message: e?.message ?? String(err) };
}
