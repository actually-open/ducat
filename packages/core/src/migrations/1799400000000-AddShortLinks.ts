import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Short addresses for what the assistant sends by text: ducat.tax/go/<slug> stands for a longer Ducat
 * address, and the web app looks the slug up and goes on to it.
 */
export class AddShortLinks1799400000000 implements MigrationInterface {
  name = 'AddShortLinks1799400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table short_links (
  slug       text primary key,
  url        text not null,
  created_at timestamptz not null default now()
);
-- the same address is given the same slug again
create unique index short_links_url_idx on short_links (md5(url));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table short_links;`);
  }
}
