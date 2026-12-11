import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for lookups that read whole tables without them: a proposal's comments, the bank transaction
 * behind an entry, the open proposal for a transaction (superseded on every categorize), and the lines
 * that name a contact.
 */
export class AddLookupIndexes1797900000000 implements MigrationInterface {
  name = 'AddLookupIndexes1797900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      create index if not exists proposal_comments_proposal_idx on proposal_comments (company_id, proposal_id, created_at);
      create index if not exists source_transactions_entry_idx on source_transactions (company_id, entry_id) where entry_id is not null;
      create index if not exists proposals_open_transaction_idx on proposals (company_id, source_transaction_id) where status = 'open';
      create index if not exists entry_lines_contact_idx on entry_lines (company_id, contact_id) where contact_id is not null;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop index if exists proposal_comments_proposal_idx;
      drop index if exists source_transactions_entry_idx;
      drop index if exists proposals_open_transaction_idx;
      drop index if exists entry_lines_contact_idx;
    `);
  }
}
