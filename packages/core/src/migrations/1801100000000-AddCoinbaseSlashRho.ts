import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Coinbase Business, Slash and Rho, each connected with its own API key. */
export class AddCoinbaseSlashRho1801100000000 implements MigrationInterface {
  name = 'AddCoinbaseSlashRho1801100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'stripe_treasury', 'shopify', 'whop', 'coinbase', 'slash', 'rho', 'meow', 'ramp', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // their connections would break the narrower list: they go with it
    await queryRunner.query(`
delete from connections where provider in ('coinbase', 'slash', 'rho');
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'stripe_treasury', 'shopify', 'whop', 'meow', 'ramp', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }
}
