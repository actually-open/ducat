import type { MigrationInterface, QueryRunner } from 'typeorm';

/** An agent may propose undoing an amortization, as it may propose making one. */
export class AddUnamortizeProposals1798900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table proposals drop constraint if exists proposals_kind_check;
alter table proposals add constraint proposals_kind_check
  check (kind in ('categorize', 'journal_entry', 'recategorize', 'transfer', 'rule', 'account_change', 'reverse', 'amortize', 'unamortize'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
delete from proposals where kind = 'unamortize';
alter table proposals drop constraint if exists proposals_kind_check;
alter table proposals add constraint proposals_kind_check
  check (kind in ('categorize', 'journal_entry', 'recategorize', 'transfer', 'rule', 'account_change', 'reverse', 'amortize'));
`);
  }
}
