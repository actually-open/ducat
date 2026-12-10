import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Three more feeds connected with a key: Meow (business banking and treasury),
 * Stripe Treasury (financial accounts) and Ramp (corporate cards). Only the
 * list of allowed providers changes.
 */
export class AddMeowTreasuryRamp1797100000000 implements MigrationInterface {
  name = 'AddMeowTreasuryRamp1797100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'stripe_treasury', 'meow', 'ramp', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // their connections would break the narrower list: they go with it
    await queryRunner.query(`
delete from connections where provider in ('stripe_treasury', 'meow', 'ramp');
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'plaid', 'csv', 'demo', 'wallet'));
`);
  }
}
