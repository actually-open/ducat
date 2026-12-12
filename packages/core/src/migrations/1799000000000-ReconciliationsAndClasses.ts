import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Two additions for companies whose books are read by someone else.
 *
 * `reconciliations`: a person's sign-off that a bank or card account agreed with its statement on a date. It keeps
 * what the statement said and what the ledger said then, so a later change to that date shows up as drift. One per
 * account and statement date; it can be replaced or removed only while its month is open.
 *
 * `tracking_categories`: the company's classes and departments, as QuickBooks calls them. An entry line can carry
 * one of each. Lines stay append-only: a line's class is set when it is posted and changed by a recategorize.
 */
export class ReconciliationsAndClasses1799000000000 implements MigrationInterface {
  name = 'ReconciliationsAndClasses1799000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table reconciliations (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references companies (id) on delete cascade,
  account_id          uuid not null,
  statement_date      date not null,
  -- minor units, in the account's own direction: held for a bank account, owed for a card
  statement_balance   bigint not null,
  ledger_balance      bigint not null,
  in_review           bigint not null default 0,
  -- statement_balance - ledger_balance - in_review when signed off
  difference          bigint not null,
  note                text,
  reconciled_by       uuid references users (id) on delete set null,
  reconciled_by_label text not null,
  created_at          timestamptz not null default now(),
  unique (company_id, account_id, statement_date),
  foreign key (company_id, account_id) references accounts (company_id, id)
);

create table tracking_categories (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  kind       text not null check (kind in ('class', 'department')),
  name       text not null check (length(trim(name)) between 1 and 80),
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  unique (company_id, id)
);
create unique index tracking_categories_name_idx on tracking_categories (company_id, kind, lower(name));

alter table entry_lines
  add column class_id uuid,
  add column department_id uuid,
  add constraint entry_lines_class_fk foreign key (company_id, class_id) references tracking_categories (company_id, id),
  add constraint entry_lines_department_fk foreign key (company_id, department_id) references tracking_categories (company_id, id);
create index entry_lines_class_idx on entry_lines (company_id, class_id) where class_id is not null;
create index entry_lines_department_idx on entry_lines (company_id, department_id) where department_id is not null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table entry_lines drop column class_id, drop column department_id;
drop table tracking_categories;
drop table reconciliations;
`);
  }
}
