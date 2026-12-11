import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Fix runs: what was wrong with the books when someone asked for them to be fixed, the change set the
 * assistant put its corrections in, and its report.
 */
export class AddFixRuns1797600000000 implements MigrationInterface {
  name = 'AddFixRuns1797600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table fix_runs (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  status      text not null check (status in ('running', 'done', 'failed')),
  problems    jsonb not null,
  change_set  text not null,
  summary     text,
  proposed    int not null default 0,
  applied     int not null default 0,
  error       text,
  started_by  text not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index fix_runs_company_idx on fix_runs (company_id, started_at desc);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table fix_runs;`);
  }
}
