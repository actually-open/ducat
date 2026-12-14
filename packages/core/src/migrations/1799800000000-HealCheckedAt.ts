import type { MigrationInterface, QueryRunner } from 'typeorm';

/** When self-correction last checked a line Ducat posted on its own (healAutomaticPostings). */
export class HealCheckedAt1799800000000 implements MigrationInterface {
  name = 'HealCheckedAt1799800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table source_transactions add column heal_checked_at timestamptz;
create index source_transactions_heal on source_transactions (company_id, posted_date desc) where status = 'posted';
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop index source_transactions_heal;
alter table source_transactions drop column heal_checked_at;
`);
  }
}
