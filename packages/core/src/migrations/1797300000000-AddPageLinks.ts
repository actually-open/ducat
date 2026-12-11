import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Links the assistant hands out: a random token that opens a page of the app with its filters set,
 * and unfurls into a preview, the picture being a chart when there is one.
 */
export class AddPageLinks1797300000000 implements MigrationInterface {
  name = 'AddPageLinks1797300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table page_links (
  token       text primary key,
  company_id  uuid not null references companies (id) on delete cascade,
  -- the app path it opens, such as /c/<id>/transactions?q=stripe
  path        text not null,
  title       text not null,
  description text not null default '',
  chart_id    uuid references charts (id) on delete set null,
  created_by  text not null,
  created_at  timestamptz not null default now()
);
create index page_links_company_idx on page_links (company_id, created_at desc);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table page_links;`);
  }
}
