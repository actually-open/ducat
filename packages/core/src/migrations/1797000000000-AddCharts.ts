import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Charts made on request, by a person or the assistant: what to draw, kept so
 * the same chart can be fetched again as data or as an image. A chart holds a
 * copy of its figures as they were when it was made; it never changes the books.
 */
export class AddCharts1797000000000 implements MigrationInterface {
  name = 'AddCharts1797000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table charts (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  spec        jsonb not null,
  -- who asked for it, as the audit log names them, and where
  created_by  text not null,
  channel     text,
  created_at  timestamptz not null default now()
);
create index charts_company_idx on charts (company_id, created_at desc);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table charts;`);
  }
}
