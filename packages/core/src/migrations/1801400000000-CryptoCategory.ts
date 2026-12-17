import type { MigrationInterface, QueryRunner } from 'typeorm';

/** What a person said crypto sent to or received from outside was for: the account that side is booked to. */
export class CryptoCategory1801400000000 implements MigrationInterface {
  name = 'CryptoCategory1801400000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
alter table crypto_transactions add column category_account_id uuid;
alter table crypto_transactions add constraint crypto_transactions_category_fk
  foreign key (company_id, category_account_id) references accounts (company_id, id);
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`alter table crypto_transactions drop column category_account_id;`);
  }
}
