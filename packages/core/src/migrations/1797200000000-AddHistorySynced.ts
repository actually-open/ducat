import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A connection's first sync reads one year; the sync after it reads the rest of its history, once. This
 * records when that happened. Connections made before it start out null, so they read their history on
 * their next sync too.
 */
export class AddHistorySynced1797200000000 implements MigrationInterface {
  name = 'AddHistorySynced1797200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table connections add column history_synced_at timestamptz`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table connections drop column history_synced_at`);
  }
}
