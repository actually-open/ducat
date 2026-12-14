import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Amortization: a payment for several months (a year of software, six months of insurance) booked to a prepaid
 * asset, then moved into its expense a month at a time.
 *
 * A schedule belongs to the bank transaction that paid. Its monthly entries are ordinary journal entries with
 * `source_type = 'amortization'` and `source_id` the schedule, all posted when the schedule is made, each dated the
 * last day of its month. Undoing a schedule reverses them and books the payment straight to the expense.
 * An agent asks for one with an `amortize` proposal.
 */
export class AddAmortization1798800000000 implements MigrationInterface {
  name = 'AddAmortization1798800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table amortization_schedules (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references companies (id) on delete cascade,
  transaction_id     uuid not null references source_transactions (id) on delete cascade,
  prepaid_account_id uuid not null references accounts (id),
  expense_account_id uuid not null references accounts (id),
  contact_id         uuid references contacts (id) on delete set null,
  -- minor units, the whole payment
  total              bigint not null check (total > 0),
  months             integer not null check (months between 2 and 120),
  -- the first day of the first month an expense is recognized in
  start_month        date not null check (extract(day from start_month) = 1),
  memo               text not null default '',
  status             text not null default 'active' check (status in ('active', 'undone')),
  actor_label        text not null,
  created_at         timestamptz not null default now(),
  undone_at          timestamptz
);
create index amortization_schedules_company_idx on amortization_schedules (company_id);
-- a payment is spread one way at a time
create unique index amortization_schedules_active_txn on amortization_schedules (transaction_id) where status = 'active';

alter table journal_entries drop constraint if exists journal_entries_source_type_check;
alter table journal_entries add constraint journal_entries_source_type_check
  check (source_type in ('manual', 'bank', 'import', 'proposal', 'reversal', 'opening', 'system', 'amortization'));

alter table proposals drop constraint if exists proposals_kind_check;
alter table proposals add constraint proposals_kind_check
  check (kind in ('categorize', 'journal_entry', 'recategorize', 'transfer', 'rule', 'account_change', 'reverse', 'amortize'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
delete from proposals where kind = 'amortize';
alter table proposals drop constraint if exists proposals_kind_check;
alter table proposals add constraint proposals_kind_check
  check (kind in ('categorize', 'journal_entry', 'recategorize', 'transfer', 'rule', 'account_change', 'reverse'));
update journal_entries set source_type = 'system' where source_type = 'amortization';
alter table journal_entries drop constraint if exists journal_entries_source_type_check;
alter table journal_entries add constraint journal_entries_source_type_check
  check (source_type in ('manual', 'bank', 'import', 'proposal', 'reversal', 'opening', 'system'));
drop table amortization_schedules;
`);
  }
}
