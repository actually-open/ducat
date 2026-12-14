import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Db, hasPendingMigrations, migrate, revertLastMigration } from '../src';
import { migrations } from '../src/migrations';

/**
 * Runs on the embedded database, or on a real Postgres when
 * TEST_MIGRATIONS_DATABASE_URL names an empty database of its own (it reverts
 * the schema, so it cannot share one with the other suites).
 */
let db: Db;

const tables = async () =>
  (
    await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = current_schema() order by 1`,
    )
  ).map((r) => r.table_name);

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_MIGRATIONS_DATABASE_URL });
});

afterAll(async () => {
  await db.close();
});

describe('TypeORM migrations', () => {
  it('applies every migration once and records it', async () => {
    expect(await hasPendingMigrations(db)).toBe(true);
    expect(await migrate(db)).toEqual(migrations.map((m) => m.name));
    expect(await tables()).toEqual(expect.arrayContaining(['journal_entries', 'entry_lines', 'migrations']));
    const recorded = await db.query<{ name: string }>(`select name from migrations order by id`);
    expect(recorded.map((r) => r.name)).toEqual(migrations.map((m) => m.name));

    expect(await hasPendingMigrations(db)).toBe(false);
    expect(await migrate(db)).toEqual([]);
  });

  it('leaves the database usable by the application afterwards', async () => {
    const [row] = await db.query<{ n: number }>(`select count(*) as n from users`);
    expect(row!.n).toBe(0);
  });

  it('reverts and reapplies', async () => {
    for (let i = 0; i < migrations.length; i++) await revertLastMigration(db);
    expect(await tables()).toEqual(['migrations']);
    expect(await db.query(`select 1 from pg_proc where proname like 'florin_%'`)).toEqual([]);
    expect(await migrate(db)).toHaveLength(migrations.length);
    expect(await tables()).toContain('journal_entries');
  });

  it('revokes only the old pairings and unclaimed codes without a matching company membership', async () => {
    const [user] = await db.query<{ id: string }>(
      `insert into users (email, name, password_hash) values ('member@example.test', 'Member', 'unused') returning id`,
    );
    const [current, former] = await db.query<{ id: string }>(
      `insert into companies (name) values ('Current'), ('Former') returning id`,
    );
    await db.query(`insert into memberships (user_id, company_id, role) values ($1, $2, 'owner')`, [user!.id, current!.id]);
    await db.query(
      `insert into messaging_links (user_id, company_id, link_code, status) values
       ($1, $2, 'active', 'linked'), ($1, $2, 'new', 'pending'),
       ($1, $3, 'old', 'linked'), ($1, $3, 'unused', 'pending')`,
      [user!.id, current!.id, former!.id],
    );
    const cleanup = 'RevokeOrphanedLinks1800100000000';
    await db.query('delete from migrations where name = $1', [cleanup]);
    expect(await migrate(db)).toEqual([cleanup]);
    const links = await db.query('select link_code, status from messaging_links order by link_code');
    expect(links).toEqual([
      { link_code: 'active', status: 'linked' },
      { link_code: 'new', status: 'pending' },
      { link_code: 'old', status: 'revoked' },
      { link_code: 'unused', status: 'revoked' },
    ]);
  });

  it('rolls a failed migration back completely', async () => {
    // Forget the passkeys migration and every one after it, so it is the next to run, and replay it
    // against a schema that already has its tables. Its first statement (dropping NOT NULL on the
    // password) succeeds and a later one fails, so a complete rollback leaves the column as it was
    // and records nothing. Named rather than counted, so a new migration does not change the test.
    const passkeys = migrations.findIndex((m) => m.name === 'AddPasskeys1796873000000');
    expect(passkeys).toBeGreaterThan(0);
    const nullable = async (): Promise<string> =>
      (await db.query<{ is_nullable: string }>(
        `select is_nullable from information_schema.columns where table_name = 'users' and column_name = 'password_hash'`,
      ))[0]!.is_nullable;
    await db.query(`delete from migrations where name = any($1::text[])`, [migrations.slice(passkeys).map((m) => m.name)]);
    await db.exec(`alter table users alter column password_hash set not null`);
    await expect(migrate(db)).rejects.toThrow(/already exists/);
    expect(await nullable()).toBe('NO');
    // neither the passkeys migration nor any after it is recorded
    expect(await db.query(`select 1 from migrations`)).toHaveLength(passkeys);
  });
});
