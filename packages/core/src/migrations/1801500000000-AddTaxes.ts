import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Corporate tax returns. Everything here sits beside the ledger and never changes it: what the company says
 * about itself, the returns it files, how its accounts go onto them, the differences between book and tax
 * income, and the frozen packages a tax professional reviews and an officer signs.
 * Tax IDs are sealed like credentials; only their last four digits are readable.
 */
export class AddTaxes1801500000000 implements MigrationInterface {
  name = 'AddTaxes1801500000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table tax_profiles (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null unique references companies (id) on delete cascade,
  details        jsonb not null default '{}'::jsonb,
  ein            text,
  ein_last4      text,
  ein_changed_at timestamptz,
  updated_at     timestamptz not null default now()
);

create table tax_owners (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies (id) on delete cascade,
  name             text not null,
  title            text,
  share_bps        int not null default 0 check (share_bps between 0 and 10000),
  us_person        boolean not null default true,
  tax_id           text,
  tax_id_last4     text,
  created_at       timestamptz not null default now()
);
create index tax_owners_company_idx on tax_owners (company_id);

create table tax_years (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references companies (id) on delete cascade,
  year                int not null check (year between 2000 and 2100),
  answers             jsonb not null default '{}'::jsonb,
  preparer_name       text,
  preparer_email      text,
  preparer_credential text check (preparer_credential in ('ea', 'cpa', 'attorney')),
  created_at          timestamptz not null default now(),
  unique (company_id, year),
  unique (company_id, id)
);

create table tax_returns (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null,
  tax_year_id  uuid not null,
  key          text not null,
  handling     text not null check (handling in ('ducat', 'other_preparer', 'not_needed')),
  answers      jsonb not null default '{}'::jsonb,
  confirmed_by text not null,
  confirmed_at timestamptz not null default now(),
  -- where the filing stands: written only by a person, from the confirmation the agency gave them
  extension    jsonb,
  status       text not null default 'open' check (status in ('open', 'filed', 'accepted', 'rejected')),
  filing       jsonb,
  paid_on      date,
  unique (tax_year_id, key),
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade
);

create table tax_mappings (
  company_id  uuid not null references companies (id) on delete cascade,
  account_id  uuid not null,
  line        text not null,
  status      text not null check (status in ('proposed', 'approved')),
  reason      text,
  decided_by  text not null,
  decided_at  timestamptz not null default now(),
  primary key (company_id, account_id),
  foreign key (company_id, account_id) references accounts (company_id, id) on delete cascade
);

create table tax_adjustments (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  tax_year_id uuid not null,
  -- set for one Ducat works out itself: the decision is kept here with the figure it was made on
  auto_key    text,
  computed    bigint,
  label       text not null,
  -- what it does to taxable income: positive raises it
  amount      bigint not null,
  reason      text not null,
  status      text not null check (status in ('proposed', 'approved', 'declined')),
  proposed_by text not null,
  decided_by  text,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  unique (tax_year_id, auto_key),
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade
);

create table tax_questions (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  tax_year_id uuid not null,
  body        text not null,
  asked_by    text not null,
  asked_at    timestamptz not null default now(),
  answer      text,
  answered_by text,
  answered_at timestamptz,
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade
);
create index tax_questions_year_idx on tax_questions (tax_year_id);

create table tax_rd_projects (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  tax_year_id uuid not null,
  name        text not null,
  uncertainty text not null default '',
  experiments text not null default '',
  evidence    text not null default '',
  status      text not null default 'draft' check (status in ('draft', 'qualified', 'excluded')),
  decided_by  text,
  decided_at  timestamptz,
  created_at  timestamptz not null default now(),
  unique (tax_year_id, id),
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade
);

create table tax_rd_costs (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  tax_year_id uuid not null,
  project_id  uuid not null,
  kind        text not null check (kind in ('wages', 'contractors', 'supplies', 'cloud')),
  label       text not null,
  amount      bigint not null check (amount >= 0),
  share_bps   int not null check (share_bps between 0 and 10000),
  evidence    text not null default '',
  added_by    text not null,
  created_at  timestamptz not null default now(),
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade,
  foreign key (tax_year_id, project_id) references tax_rd_projects (tax_year_id, id) on delete cascade
);

-- One frozen set of figures. The snapshot and its hash are never updated; a change makes a new version.
create table tax_packages (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  tax_year_id uuid not null,
  version     int not null,
  snapshot    jsonb not null,
  hash        text not null,
  books_hash  text not null,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  review      jsonb,
  signature   jsonb,
  unique (tax_year_id, version),
  foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade
);

create function florin_tax_package_frozen() returns trigger language plpgsql as $$
begin
  if new.snapshot is distinct from old.snapshot or new.hash is distinct from old.hash
     or new.books_hash is distinct from old.books_hash or new.version is distinct from old.version
     or (old.review is not null and new.review is distinct from old.review)
     or (old.signature is not null and new.signature is distinct from old.signature) then
    raise exception 'a tax package is frozen; prepare a new version instead'
      using errcode = 'P0001', constraint = 'append_only';
  end if;
  return new;
end $$;
create trigger tax_packages_frozen before update on tax_packages
  for each row execute function florin_tax_package_frozen();

alter table files
  add column tax_year_id uuid,
  add column tax_kind text,
  add foreign key (company_id, tax_year_id) references tax_years (company_id, id) on delete cascade,
  drop constraint files_purpose_check,
  add constraint files_purpose_check check (
    (purpose in ('attachment', 'avatar') and vendor_id is null and tax_year_id is null) or
    (purpose = 'vendor_logo' and company_id is not null and vendor_id is not null and transaction_id is null and tax_year_id is null) or
    (purpose = 'tax_document' and company_id is not null and tax_year_id is not null and tax_kind is not null
      and vendor_id is null and transaction_id is null)
  );
create index files_tax_year_idx on files (tax_year_id) where tax_year_id is not null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
delete from files where purpose = 'tax_document';
alter table files
  drop constraint files_purpose_check,
  drop column tax_kind,
  drop column tax_year_id,
  add constraint files_purpose_check check (
    (purpose in ('attachment', 'avatar') and vendor_id is null) or
    (purpose = 'vendor_logo' and company_id is not null and vendor_id is not null and transaction_id is null)
  );
drop table tax_packages;
drop function florin_tax_package_frozen();
drop table tax_rd_costs;
drop table tax_rd_projects;
drop table tax_questions;
drop table tax_adjustments;
drop table tax_mappings;
drop table tax_returns;
drop table tax_years;
drop table tax_owners;
drop table tax_profiles;
`);
  }
}
