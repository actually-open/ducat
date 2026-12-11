import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The order texts were stored in. Two stored in the same instant were ordered by their random ids, so a
 * text sent after the one being answered could land in its thread.
 */
export class OrderMessages1797950000000 implements MigrationInterface {
  name = 'OrderMessages1797950000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table messages add column if not exists seq bigserial`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table messages drop column if exists seq`);
  }
}
