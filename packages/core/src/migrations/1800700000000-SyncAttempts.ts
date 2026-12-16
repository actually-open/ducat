import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a sync of a connection last began, whether or not it worked. last_synced_at only moves when one works, so
 * without this a wallet whose explorer keeps refusing would look due on every pass and be asked for again each time.
 */
export class SyncAttempts1800700000000 implements MigrationInterface {
  name = 'SyncAttempts1800700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table connections add column last_attempted_at timestamptz`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table connections drop column last_attempted_at`);
  }
}
