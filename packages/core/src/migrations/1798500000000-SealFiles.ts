import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stored files are sealed with a key of their own (envelope encryption, see filecrypt.ts). The key, wrapped with
 * the server's master key, is kept here. Null for a file put in the bucket as it was, before this.
 */
export class SealFiles1798500000000 implements MigrationInterface {
  name = 'SealFiles1798500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table files add column if not exists wrapped_key text`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table files drop column if exists wrapped_key`);
  }
}
