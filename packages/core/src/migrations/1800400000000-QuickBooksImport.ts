import type { MigrationInterface, QueryRunner } from 'typeorm';

export class QuickBooksImport1800400000000 implements MigrationInterface {
  name = 'QuickBooksImport1800400000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
create table quickbooks_oauth_states (
  state_hash text primary key,
  company_id uuid not null references companies(id) on delete cascade,
  session_id uuid not null references access_tokens(id) on delete cascade,
  expires_at timestamptz not null
);
create table quickbooks_connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null unique references companies(id) on delete cascade,
  realm text not null,
  environment text not null,
  name text not null,
  credentials text not null
);
create table quickbooks_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  user_id uuid not null references users(id),
  created_at timestamptz not null default now(),
  source jsonb not null,
  receipt jsonb,
  applied_at timestamptz,
  undone_at timestamptz,
  unique (company_id, id)
);
create index quickbooks_history on quickbooks_runs (company_id, created_at desc);
create table quickbooks_links (
  company_id uuid not null,
  source_key text not null,
  transaction_id uuid not null,
  run_id uuid not null,
  entry_id uuid not null,
  payee_id uuid references contacts(id) on delete set null,
  fingerprint text not null,
  primary key (company_id, source_key),
  unique (company_id, transaction_id),
  foreign key (company_id, transaction_id) references source_transactions(company_id, id) on delete cascade,
  foreign key (company_id, run_id) references quickbooks_runs(company_id, id) on delete cascade,
  foreign key (company_id, entry_id) references journal_entries(company_id, id)
);
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('drop table quickbooks_links, quickbooks_runs, quickbooks_connections, quickbooks_oauth_states');
  }
}
