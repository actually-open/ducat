import { EventEmitter } from 'node:events';
import type { PGlite } from '@electric-sql/pglite';
import { DataSource } from 'typeorm';
import { type Db, type DbSource, sourceOf } from './db';
import { migrations } from './migrations';

/**
 * Schema changes go through TypeORM migrations and nothing else: the classes
 * in ./migrations, recorded in the `migrations` table. TypeORM is used only
 * for this; the application talks to the database through Db.
 */

/**
 * Just enough of node-postgres for TypeORM's Postgres driver to run on the
 * embedded database. PGlite is one connection, so the "pool" hands out the
 * same client every time.
 */
function pgliteDriver(pglite: PGlite, closeOnEnd: boolean) {
  const shape = (sql: string, r: { rows: unknown[]; affectedRows?: number }) => ({
    rows: r.rows,
    rowCount: r.affectedRows ?? r.rows.length,
    command: sql.trimStart().split(/\s+/, 1)[0]!.toUpperCase(),
  });
  class Client extends EventEmitter {
    async query(sql: string, params?: unknown[]) {
      if (params?.length) return shape(sql, await pglite.query(sql, params));
      // no parameters: may be many statements, as a migration usually is
      const results = await pglite.exec(sql);
      return results.length === 1 ? shape(sql, results[0]!) : results.map((r) => shape(sql, r));
    }
  }
  const client = new Client();
  class Pool extends EventEmitter {
    connect(done: (err: Error | undefined, client: Client, release: () => void) => void) {
      done(undefined, client, () => {});
    }
    end(done: (err?: Error) => void) {
      if (!closeOnEnd) return done();
      pglite.close().then(() => done(), done);
    }
  }
  return { Pool };
}

/**
 * A TypeORM data source over the given database. closeEmbedded says whether
 * destroying the data source should also close an embedded database (yes for
 * the CLI, no when the application still holds it).
 */
export function createDataSource(source: DbSource, opts: { closeEmbedded?: boolean } = {}): DataSource {
  return new DataSource({
    type: 'postgres',
    ...(source.kind === 'postgres'
      ? { url: source.url, poolSize: 1 }
      : { driver: pgliteDriver(source.pglite, opts.closeEmbedded ?? false) }),
    migrations,
    migrationsTableName: 'migrations',
    migrationsTransactionMode: 'each',
    synchronize: false,
    logging: ['warn', 'migration'],
  });
}

async function withDataSource<T>(db: Db, fn: (dataSource: DataSource) => Promise<T>): Promise<T> {
  const dataSource = await createDataSource(sourceOf(db)).initialize();
  try {
    return await fn(dataSource);
  } finally {
    await dataSource.destroy();
  }
}

/** Apply every pending migration. Returns the names of the ones that ran. */
export async function migrate(db: Db): Promise<string[]> {
  return withDataSource(db, async (dataSource) => (await dataSource.runMigrations()).map((m) => m.name));
}

/** True when there are migrations that have not been applied yet. */
export async function hasPendingMigrations(db: Db): Promise<boolean> {
  return withDataSource(db, (dataSource) => dataSource.showMigrations());
}

/** Undo the most recent migration. */
export async function revertLastMigration(db: Db): Promise<void> {
  await withDataSource(db, (dataSource) => dataSource.undoLastMigration());
}
