import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A company's own model key may now be for OpenRouter, Anthropic (Claude) or OpenAI (ChatGPT). The key a
 * company already brought was an OpenRouter one.
 */
export class AiIntegrations1798200000000 implements MigrationInterface {
  name = 'AiIntegrations1798200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table companies rename column openrouter_key to model_key;
alter table companies add column if not exists model_provider text
  check (model_provider in ('openrouter', 'anthropic', 'openai'));
update companies set model_provider = 'openrouter' where model_key is not null and model_provider is null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
update companies set model_key = null, model = null where model_provider is distinct from 'openrouter';
alter table companies drop column if exists model_provider;
alter table companies rename column model_key to openrouter_key;
`);
  }
}
