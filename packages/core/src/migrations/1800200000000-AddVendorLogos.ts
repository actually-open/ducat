import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A company can choose one stored picture for a vendor, independent of the shared website lookup. */
export class AddVendorLogos1800200000000 implements MigrationInterface {
  name = 'AddVendorLogos1800200000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table files
  add column vendor_id uuid,
  add foreign key (company_id, vendor_id) references contacts (company_id, id) on delete cascade,
  drop constraint files_purpose_check,
  add constraint files_purpose_check check (
    (purpose in ('attachment', 'avatar') and vendor_id is null) or
    (purpose = 'vendor_logo' and company_id is not null and vendor_id is not null and transaction_id is null)
  );
create unique index files_vendor_logo_idx on files (vendor_id) where vendor_id is not null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
delete from files where purpose = 'vendor_logo';
alter table files
  drop constraint files_purpose_check,
  drop column vendor_id,
  add constraint files_purpose_check check (purpose in ('attachment', 'avatar'));
`);
  }
}
