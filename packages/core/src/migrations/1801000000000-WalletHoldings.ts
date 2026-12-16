import type { MigrationInterface, QueryRunner } from 'typeorm';

/** What a wallet holds, token by token, as its last sync read it. Empty until the next sync. */
export class WalletHoldings1801000000000 implements MigrationInterface {
  name = 'WalletHoldings1801000000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`alter table source_accounts add column holdings jsonb`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`alter table source_accounts drop column holdings`);
  }
}
