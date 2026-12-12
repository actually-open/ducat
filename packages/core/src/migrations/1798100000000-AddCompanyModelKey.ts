import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A company's own OpenRouter key and the model to use with it. With a key the company's assistant and
 * categorizer run on its own account; without one they run on the server's, if the server has one.
 * The key is sealed like provider credentials and never handed back.
 */
export class AddCompanyModelKey1798100000000 implements MigrationInterface {
  name = 'AddCompanyModelKey1798100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table companies add column if not exists openrouter_key text;
alter table companies add column if not exists model text;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`alter table companies drop column if exists model; alter table companies drop column if exists openrouter_key;`);
  }
}
