import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Two names for one business ("Render" and "RENDER.COM") can be merged into one vendor.
 *
 * Posted lines are append-only, so a merge never rewrites them: the contact merged away stays, pointing at the one
 * kept, and everything that reads a line's contact follows the pointer. Its name stays taken, so a later
 * transaction under that name lands on the vendor kept. A pointer is always one step: merging a vendor that
 * others were merged into moves them along with it.
 */
export class MergeContacts1799900000000 implements MigrationInterface {
  name = 'MergeContacts1799900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table contacts add column merged_into uuid references contacts (id) on delete cascade;
create index contacts_merged_into_idx on contacts (merged_into) where merged_into is not null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop index if exists contacts_merged_into_idx;
alter table contacts drop column merged_into;
`);
  }
}
