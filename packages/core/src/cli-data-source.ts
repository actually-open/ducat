import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDataSource } from './data-source';
import { connect, sourceOf } from './db';

/**
 * The data source the TypeORM CLI uses (`pnpm migrate`, `migrate:revert`,
 * `migrate:status`). Same rule as the server: DATABASE_URL if set, otherwise
 * the embedded database under FLORIN_DATA_DIR or ./.data. The embedded
 * database takes one process at a time, so stop the server before using the
 * CLI against it.
 *
 * MIGRATIONS_DATABASE_URL, when set, is used instead of DATABASE_URL. It is for
 * a deploy where the application connects through a pooler and schema changes
 * should go over the database's direct port.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const envFile = join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const db = await connect({
  databaseUrl: process.env.MIGRATIONS_DATABASE_URL || process.env.DATABASE_URL || undefined,
  dataDir: process.env.FLORIN_DATA_DIR ?? join(root, '.data', 'pglite'),
});
const source = sourceOf(db);
// TypeORM opens its own connection to a real Postgres; ours is not needed
if (source.kind === 'postgres') await db.close();

export default createDataSource(source, { closeEmbedded: true });
