import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * When a session's person last proved it was them: signing in, or typing their password again in Settings.
 * Changing how an account signs in needs this to be recent, so a borrowed session cannot.
 */
export class AddSessionConfirmation1799100000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table access_tokens add column if not exists confirmed_at timestamptz`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table access_tokens drop column if exists confirmed_at`);
  }
}
