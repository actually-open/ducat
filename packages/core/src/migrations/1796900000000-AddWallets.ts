import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Wallets on chains as a source of transactions: a connection from the `wallet` provider, whose one
 * account is of kind `wallet`. Only the lists of allowed values change.
 */
export class AddWallets1796900000000 implements MigrationInterface {
  name = 'AddWallets1796900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'plaid', 'csv', 'demo', 'wallet'));
alter table source_accounts drop constraint source_accounts_kind_check;
alter table source_accounts add constraint source_accounts_kind_check
  check (kind in ('checking', 'savings', 'credit_card', 'processor', 'other', 'wallet'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // a wallet's rows would break the narrower lists: they go with it
    await queryRunner.query(`
delete from source_accounts where kind = 'wallet';
delete from connections where provider = 'wallet';
alter table source_accounts drop constraint source_accounts_kind_check;
alter table source_accounts add constraint source_accounts_kind_check
  check (kind in ('checking', 'savings', 'credit_card', 'processor', 'other'));
alter table connections drop constraint connections_provider_check;
alter table connections add constraint connections_provider_check
  check (provider in ('mercury', 'brex', 'stripe', 'plaid', 'csv', 'demo'));
`);
  }
}
