import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The website of each vendor Ducat has seen, found once by a web search, so its transactions can show its logo.
 *
 * Kept for every company at once, by the vendor's name: "Blue Bottle Coffee" is the same business whoever pays it,
 * and searching for it once is enough. A row with no domain is a search that found nothing; it is not asked again.
 * Only a vendor's name is kept here, never anything about who paid it.
 */
export class AddVendorSites1799500000000 implements MigrationInterface {
  name = 'AddVendorSites1799500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table vendor_sites (
  -- the name lowercased, its spaces squeezed (vendorKey in merchants.ts)
  name_key     text primary key,
  domain       text,
  looked_up_at timestamptz not null default now()
);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table vendor_sites;`);
  }
}
