import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What lets the books go back to how they were at any moment.
 *
 * Entries and reversals are permanent and dated, so the ledger at any moment can be worked out from them. What
 * points at an entry is not: a bank transaction's status and entry, a payment's schedule and a QuickBooks link are
 * written over. Triggers keep each value they ever had, so no code path can change one without leaving a trace.
 */
export class BookVersions1800900000000 implements MigrationInterface {
  name = 'BookVersions1800900000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
-- the earliest moment the books can go back to: now for companies already here, creation for new ones
alter table companies add column versions_since timestamptz not null default now();

create table book_versions (
  id         bigint generated always as identity primary key,
  company_id uuid not null references companies (id) on delete cascade,
  kind       text not null check (kind in ('transaction', 'schedule', 'link', 'import')),
  object_id  uuid not null,
  state      jsonb not null,
  at         timestamptz not null default now()
);
create index book_versions_object_idx on book_versions (company_id, kind, object_id, at desc, id desc);

create table save_points (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  name        text not null check (length(trim(name)) between 1 and 120),
  actor_label text not null,
  created_at  timestamptz not null default now()
);
create index save_points_company_idx on save_points (company_id, created_at desc);

create function florin_record_version() returns trigger language plpgsql as $$
begin
  if tg_table_name = 'source_transactions' then
    insert into book_versions (company_id, kind, object_id, state)
    values (new.company_id, 'transaction', new.id, jsonb_build_object('status', new.status, 'entry_id', new.entry_id));
  elsif tg_table_name = 'amortization_schedules' then
    insert into book_versions (company_id, kind, object_id, state)
    values (new.company_id, 'schedule', new.id, jsonb_build_object('status', new.status));
  elsif tg_table_name = 'quickbooks_runs' then
    insert into book_versions (company_id, kind, object_id, state)
    values (new.company_id, 'import', new.id, jsonb_build_object('undone', new.undone_at is not null));
  elsif tg_op = 'DELETE' then
    -- a company being erased takes its links with it, and has no history to keep
    if current_setting('florin.erasing_company', true) is distinct from old.company_id::text then
      insert into book_versions (company_id, kind, object_id, state)
      values (old.company_id, 'link', old.transaction_id, 'null'::jsonb);
    end if;
  else
    insert into book_versions (company_id, kind, object_id, state)
    values (new.company_id, 'link', new.transaction_id, to_jsonb(new));
  end if;
  return null;
end $$;

insert into book_versions (company_id, kind, object_id, state)
  select company_id, 'transaction', id, jsonb_build_object('status', status, 'entry_id', entry_id) from source_transactions;
insert into book_versions (company_id, kind, object_id, state)
  select company_id, 'schedule', id, jsonb_build_object('status', status) from amortization_schedules;
insert into book_versions (company_id, kind, object_id, state)
  select company_id, 'link', transaction_id, to_jsonb(q) from quickbooks_links q;
insert into book_versions (company_id, kind, object_id, state)
  select company_id, 'import', id, jsonb_build_object('undone', undone_at is not null) from quickbooks_runs where applied_at is not null;

create trigger source_transactions_version_new after insert on source_transactions
  for each row execute function florin_record_version();
create trigger source_transactions_version after update on source_transactions
  for each row when (old.status is distinct from new.status or old.entry_id is distinct from new.entry_id)
  execute function florin_record_version();
create trigger amortization_schedules_version_new after insert on amortization_schedules
  for each row execute function florin_record_version();
create trigger amortization_schedules_version after update on amortization_schedules
  for each row when (old.status is distinct from new.status) execute function florin_record_version();
create trigger quickbooks_links_version after insert or update or delete on quickbooks_links
  for each row execute function florin_record_version();
create trigger quickbooks_runs_version after update on quickbooks_runs
  for each row when (old.applied_at is distinct from new.applied_at or old.undone_at is distinct from new.undone_at)
  execute function florin_record_version();
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
drop trigger quickbooks_runs_version on quickbooks_runs;
drop trigger quickbooks_links_version on quickbooks_links;
drop trigger amortization_schedules_version on amortization_schedules;
drop trigger amortization_schedules_version_new on amortization_schedules;
drop trigger source_transactions_version on source_transactions;
drop trigger source_transactions_version_new on source_transactions;
drop function florin_record_version();
drop table save_points;
drop table book_versions;
alter table companies drop column versions_since;
`);
  }
}
