import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Closing the books. A month is open or closed; soft-closed changed nothing and becomes open. Closed months
 * run without gaps from the first month of the books, so one date says how far the books are final: any
 * open month before a company's last closed one is closed with it. A close keeps its note, a reopen its
 * reason, and a proposal a close made impossible is withdrawn with the reason why. A fix run can be for
 * one month.
 */
export class ClosingTheBooks1797700000000 implements MigrationInterface {
  name = 'ClosingTheBooks1797700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
update periods set status = 'open' where status = 'soft_closed';
alter table periods
  add column close_note text,
  add column reopened_at timestamptz,
  add column reopened_by uuid references users (id),
  add column reopen_reason text;

insert into periods (company_id, start_date, end_date, status, locked_at)
select c.company_id, m::date, (m + interval '1 month' - interval '1 day')::date, 'locked', now()
  from (select company_id, max(start_date) as last from periods where status = 'locked' group by company_id) c
  cross join lateral generate_series(
    date_trunc('month', least(c.last, coalesce((select min(e.entry_date) from journal_entries e where e.company_id = c.company_id), c.last))),
    c.last,
    interval '1 month'
  ) m
on conflict (company_id, start_date) do update set status = 'locked', locked_at = coalesce(periods.locked_at, now());

alter table proposals drop constraint if exists proposals_status_check;
alter table proposals add constraint proposals_status_check
  check (status in ('open', 'approved', 'rejected', 'superseded', 'withdrawn'));
alter table proposals add column review_note text;

alter table fix_runs add column month text;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table fix_runs drop column month;
alter table proposals drop column review_note;
update proposals set status = 'rejected' where status = 'withdrawn';
alter table proposals drop constraint if exists proposals_status_check;
alter table proposals add constraint proposals_status_check check (status in ('open', 'approved', 'rejected', 'superseded'));
alter table periods drop column close_note, drop column reopened_at, drop column reopened_by, drop column reopen_reason;
`);
  }
}
