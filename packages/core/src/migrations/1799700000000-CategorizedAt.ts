import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When the categorizer last looked at a transaction, so one it never reached (a sync that stopped part way through
 * a long history) is found and categorized by a later sync instead of waiting in review forever.
 *
 * Also takes Stripe's minimum balance holds and releases out of review: Stripe keeps part of a payout back and lets
 * it go again within its own balance, the two cancel out, and Ducat no longer imports them.
 */
export class CategorizedAt1799700000000 implements MigrationInterface {
  name = 'CategorizedAt1799700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table source_transactions add column categorized_at timestamptz;
-- everything already decided, or already given a suggestion, has been looked at
update source_transactions set categorized_at = created_at where status <> 'needs_review' or suggestion is not null;
update source_transactions set status = 'excluded'
 where status = 'needs_review' and raw->>'type' in ('payout_minimum_balance_hold', 'payout_minimum_balance_release');
create index source_transactions_uncategorized on source_transactions (company_id, posted_date desc)
 where status = 'needs_review' and categorized_at is null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop index source_transactions_uncategorized;
alter table source_transactions drop column categorized_at;
`);
  }
}
