import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Cron schedules created by people or Ducat's agent, and the history of their runs. */
export class AddSchedules1801600000000 implements MigrationInterface {
  name = 'AddSchedules1801600000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
create table schedules (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  user_id         uuid references users(id) on delete set null,
  name            text not null,
  prompt          text not null,
  cron            text not null,
  time_zone       text not null default 'UTC',
  channel         text not null default 'auto' check (channel in ('auto', 'imessage', 'telegram', 'none')),
  enabled         boolean not null default true,
  next_run_at     timestamptz,
  last_run_at     timestamptz,
  last_status     text check (last_status in ('ok', 'error')),
  last_result     text,
  last_error      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index schedules_company_idx on schedules (company_id, created_at desc);
create index schedules_due_idx on schedules (next_run_at) where enabled and next_run_at is not null;

create table schedule_runs (
  id              uuid primary key default gen_random_uuid(),
  schedule_id     uuid not null references schedules(id) on delete cascade,
  company_id      uuid not null references companies(id) on delete cascade,
  scheduled_for   timestamptz not null,
  started_at      timestamptz not null default now(),
  finished_at     timestamptz,
  status          text not null check (status in ('running', 'ok', 'error')),
  output          text,
  delivered_via   text,
  error           text,
  unique (schedule_id, scheduled_for)
);
create index schedule_runs_schedule_idx on schedule_runs (schedule_id, started_at desc);
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
drop table if exists schedule_runs;
drop table if exists schedules;
`);
  }
}
