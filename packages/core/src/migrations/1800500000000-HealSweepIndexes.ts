import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes for what self-correction asks of every company every few minutes (companiesToHeal, healAutomaticPostings):
 * when a rule was last made, and when a person last categorized a bank line. Without them each is a read of all of a
 * company's rules or journal entries.
 */
export class HealSweepIndexes1800500000000 implements MigrationInterface {
  name = 'HealSweepIndexes1800500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      create index if not exists rules_created_idx on rules (company_id, created_at);
      create index if not exists journal_entries_learned_idx on journal_entries (company_id, created_at)
        where actor_kind = 'user' and source_type = 'bank';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      drop index if exists rules_created_idx;
      drop index if exists journal_entries_learned_idx;
    `);
  }
}
