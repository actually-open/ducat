import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A company asking the Ducat team to bring its books over from QuickBooks for it. */
export class MigrationRequests1801200000000 implements MigrationInterface {
  name = 'MigrationRequests1801200000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
create table migration_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  requested_by uuid references users(id) on delete set null,
  source text not null check (source in ('quickbooks')),
  note text check (char_length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index migration_requests_company on migration_requests (company_id, created_at desc);
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`drop table migration_requests`);
  }
}
