import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Shopify Payments and Whop balances, connected like Stripe's. */
export class AddShopifyWhop1799600000000 implements MigrationInterface {
  name = 'AddShopifyWhop1799600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'stripe_treasury', 'shopify', 'whop', 'meow', 'ramp', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // their connections would break the narrower list: they go with it
    await queryRunner.query(`
delete from connections where provider in ('shopify', 'whop');
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'stripe_treasury', 'meow', 'ramp', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }
}
