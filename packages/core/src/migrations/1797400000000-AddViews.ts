import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Views the assistant writes for an answer: a short page of text, figures, charts and transactions,
 * opened from a link in a message. The blocks are checked when the view is made; the transactions in
 * them are read again each time the view is opened.
 */
export class AddViews1797400000000 implements MigrationInterface {
  name = 'AddViews1797400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table views (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  title       text not null,
  description text not null default '',
  -- what the assistant wrote, and the blocks read from it
  markup      text not null,
  blocks      jsonb not null,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  unique (company_id, id)
);
create index views_company_idx on views (company_id, created_at desc);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table views;`);
  }
}
