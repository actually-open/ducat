import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Posted entries, their lines and the audit trail stay append-only, with one way out: deleting a whole company
 * when its owner deletes their account. Inside that transaction `florin.erasing_company` names the company, and
 * only that company's rows may be deleted, only by the cascade from `delete from companies`. An update is still
 * refused, and so is any delete outside it, because the setting is local to the transaction that sets it.
 */
export class EraseCompany1798600000000 implements MigrationInterface {
  name = 'EraseCompany1798600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create or replace function florin_immutable() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and old.company_id::text = current_setting('florin.erasing_company', true) then
    return old;
  end if;
  raise exception '% rows are append-only; post a reversing entry instead', tg_table_name
    using errcode = 'P0001', constraint = 'append_only';
end $$;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create or replace function florin_immutable() returns trigger language plpgsql as $$
begin
  raise exception '% rows are append-only; post a reversing entry instead', tg_table_name
    using errcode = 'P0001', constraint = 'append_only';
end $$;
`);
  }
}
