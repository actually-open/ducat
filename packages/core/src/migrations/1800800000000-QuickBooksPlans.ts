import type { MigrationInterface, QueryRunner } from 'typeorm';

/** The mapping and the approved batches an MCP client is working through for one scan. */
export class QuickBooksPlans1800800000000 implements MigrationInterface {
  name = 'QuickBooksPlans1800800000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query('alter table quickbooks_runs add column plan jsonb');
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('alter table quickbooks_runs drop column plan');
  }
}
