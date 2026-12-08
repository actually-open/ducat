import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The whole starting schema. The ledger tables (journal_entries, entry_lines,
 * audit_events) are append-only; the triggers at the bottom enforce that, along
 * with balanced entries and period locks.
 */
export class Init1796688000000 implements MigrationInterface {
  name = 'Init1796688000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(SCHEMA);
  }

  /** Drops every Florin table, and with them all the books. */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `drop table if exists
         webhook_deliveries,
         messages,
         messaging_links,
         events,
         audit_events,
         proposal_comments,
         proposals,
         rules,
         source_transactions,
         source_accounts,
         connections,
         entry_lines,
         journal_entries,
         periods,
         contacts,
         accounts,
         oauth_codes,
         oauth_clients,
         access_tokens,
         memberships,
         companies,
         users
       cascade`,
    );
    await queryRunner.query(`drop function if exists florin_check_entry_balanced(), florin_immutable(), florin_check_period_open()`);
  }
}

const SCHEMA = `
-- Florin core schema.
-- The ledger tables (journal_entries, entry_lines, audit_events) are append-only;
-- triggers at the bottom of this file enforce that, along with balance and period locks.

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  name          text not null,
  password_hash text not null,
  created_at    timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table companies (
  id                      uuid primary key default gen_random_uuid(),
  name                    text not null,
  base_currency           char(3) not null default 'USD',
  fiscal_year_start_month int not null default 1 check (fiscal_year_start_month between 1 and 12),
  reporting_basis         text not null default 'accrual' check (reporting_basis in ('accrual', 'cash')),
  -- review_all: nothing posts without a human. auto_confident: rules and
  -- high-confidence suggestions post. auto_all: everything posts, flagged.
  posting_policy          text not null default 'review_all'
                            check (posting_policy in ('review_all', 'auto_confident', 'auto_all')),
  settings                jsonb not null default '{}'::jsonb,
  next_entry_number       bigint not null default 1,
  created_at              timestamptz not null default now()
);

create table memberships (
  user_id    uuid not null references users (id) on delete cascade,
  company_id uuid not null references companies (id) on delete cascade,
  role       text not null check (role in ('owner', 'accountant', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (user_id, company_id)
);

-- Browser sessions, personal API tokens and OAuth access tokens all live here.
-- Only a SHA-256 of the token is stored.
create table access_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  kind         text not null check (kind in ('session', 'api_token', 'oauth_access', 'oauth_refresh')),
  token_hash   text not null unique,
  name         text,
  -- null for a browser session (may act in any company the user belongs to)
  company_id   uuid references companies (id) on delete cascade,
  scopes       text[] not null default '{}',
  client_id    text,
  client_name  text,
  expires_at   timestamptz,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index access_tokens_user_idx on access_tokens (user_id);

create table oauth_clients (
  client_id          text primary key,
  client_secret_hash text,
  client_name        text,
  redirect_uris      jsonb not null,
  metadata           jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now()
);

create table oauth_codes (
  code_hash      text primary key,
  client_id      text not null references oauth_clients (client_id) on delete cascade,
  user_id        uuid not null references users (id) on delete cascade,
  company_id     uuid not null references companies (id) on delete cascade,
  scopes         text[] not null,
  code_challenge text not null,
  redirect_uri   text not null,
  resource       text,
  expires_at     timestamptz not null,
  used_at        timestamptz
);

-- ---------------------------------------------------------------- chart of accounts

create table accounts (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  code        text not null,
  name        text not null,
  type        text not null check (type in
                ('asset', 'liability', 'equity', 'income', 'cogs', 'expense', 'other_income', 'other_expense')),
  subtype     text,
  parent_id   uuid,
  description text,
  is_active   boolean not null default true,
  is_system   boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (company_id, code),
  unique (company_id, id),
  foreign key (company_id, parent_id) references accounts (company_id, id)
);

create table contacts (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references companies (id) on delete cascade,
  name               text not null,
  kind               text not null default 'vendor' check (kind in ('customer', 'vendor', 'both')),
  default_account_id uuid,
  email              text,
  created_at         timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, default_account_id) references accounts (company_id, id)
);
create unique index contacts_name_key on contacts (company_id, lower(name));

-- ---------------------------------------------------------------- ledger

create table periods (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  start_date date not null,
  end_date   date not null,
  status     text not null default 'open' check (status in ('open', 'soft_closed', 'locked')),
  locked_at  timestamptz,
  locked_by  uuid references users (id),
  check (end_date >= start_date),
  unique (company_id, start_date)
);

create table journal_entries (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies (id) on delete cascade,
  entry_number     bigint not null,
  entry_date       date not null,
  memo             text not null default '',
  source_type      text not null check (source_type in
                     ('manual', 'bank', 'import', 'proposal', 'reversal', 'opening', 'system')),
  source_id        uuid,
  -- set on the reversing entry; the original is never touched
  reverses_entry_id uuid,
  actor_kind       text not null check (actor_kind in ('user', 'agent', 'rule', 'system')),
  actor_id         text,
  actor_label      text not null,
  channel          text not null check (channel in ('web', 'mobile', 'mcp', 'imessage', 'api', 'system')),
  -- why this entry was categorized the way it was: rule name, history, model reason
  explanation      text,
  idempotency_key  text,
  created_at       timestamptz not null default now(),
  unique (company_id, entry_number),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, reverses_entry_id) references journal_entries (company_id, id)
);
-- an entry can be reversed at most once
create unique index journal_entries_reverses_key on journal_entries (reverses_entry_id)
  where reverses_entry_id is not null;
create index journal_entries_date_idx on journal_entries (company_id, entry_date);

create table entry_lines (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  entry_id   uuid not null,
  line_no    int not null,
  account_id uuid not null,
  -- integer minor units; exactly one side is non-zero
  debit      bigint not null default 0 check (debit >= 0),
  credit     bigint not null default 0 check (credit >= 0),
  currency   char(3) not null default 'USD',
  contact_id uuid,
  memo       text,
  tags       text[] not null default '{}',
  check ((debit > 0 and credit = 0) or (credit > 0 and debit = 0)),
  unique (entry_id, line_no),
  foreign key (company_id, entry_id) references journal_entries (company_id, id) on delete cascade,
  foreign key (company_id, account_id) references accounts (company_id, id),
  foreign key (company_id, contact_id) references contacts (company_id, id)
);
create index entry_lines_account_idx on entry_lines (company_id, account_id);
create index entry_lines_entry_idx on entry_lines (entry_id);

-- ---------------------------------------------------------------- feeds

create table connections (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references companies (id) on delete cascade,
  provider       text not null check (provider in ('mercury', 'brex', 'stripe', 'plaid', 'csv', 'demo')),
  display_name   text not null,
  external_id    text,
  status         text not null default 'active' check (status in ('active', 'error', 'disconnected')),
  -- AES-256-GCM ciphertext of the provider credentials (see crypto.ts)
  credentials    text,
  sync_cursor    text,
  last_synced_at timestamptz,
  last_error     text,
  created_at     timestamptz not null default now(),
  unique (company_id, id)
);
create index connections_external_idx on connections (provider, external_id);

-- a bank account, card or processor balance under a connection
create table source_accounts (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null,
  connection_id       uuid not null,
  external_id         text not null,
  name                text not null,
  mask                text,
  kind                text not null check (kind in ('checking', 'savings', 'credit_card', 'processor', 'other')),
  currency            char(3) not null default 'USD',
  ledger_account_id   uuid not null,
  reported_balance    bigint,
  reported_balance_at timestamptz,
  created_at          timestamptz not null default now(),
  unique (connection_id, external_id),
  unique (company_id, id),
  foreign key (company_id, connection_id) references connections (company_id, id) on delete cascade,
  foreign key (company_id, ledger_account_id) references accounts (company_id, id)
);

create table source_transactions (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null,
  source_account_id uuid not null,
  external_id       text not null,
  posted_date       date not null,
  occurred_at       timestamptz,
  -- signed minor units from the account's point of view: positive is money in
  amount            bigint not null check (amount <> 0),
  currency          char(3) not null default 'USD',
  description       text not null,
  merchant_name     text,
  pending           boolean not null default false,
  -- pending: card authorization, not yet settled
  -- needs_review: waiting on a human   proposed: an open proposal covers it
  -- posted: linked to a journal entry  excluded: deliberately left out of the books
  status            text not null default 'needs_review'
                      check (status in ('pending', 'needs_review', 'proposed', 'posted', 'excluded')),
  entry_id          uuid,
  suggestion        jsonb,
  raw               jsonb,
  created_at        timestamptz not null default now(),
  unique (source_account_id, external_id),
  unique (company_id, id),
  foreign key (company_id, source_account_id) references source_accounts (company_id, id) on delete cascade,
  foreign key (company_id, entry_id) references journal_entries (company_id, id),
  -- nothing is silently dropped: a posted transaction always points at its entry
  check ((status = 'posted') = (entry_id is not null))
);
create index source_transactions_status_idx on source_transactions (company_id, status, posted_date desc);

create table rules (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies (id) on delete cascade,
  name        text not null,
  priority    int not null default 100,
  -- { merchantContains?, descriptionContains?, amountMin?, amountMax?, direction?, sourceAccountId? }
  conditions  jsonb not null,
  -- { accountId, contactName?, tags?, memo? }
  actions     jsonb not null,
  is_active   boolean not null default true,
  match_count int not null default 0,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  unique (company_id, id)
);

-- ---------------------------------------------------------------- proposals

create table proposals (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references companies (id) on delete cascade,
  change_set            text,
  kind                  text not null check (kind in
                          ('categorize', 'journal_entry', 'recategorize', 'transfer', 'rule', 'account_change', 'reverse')),
  status                text not null default 'open' check (status in ('open', 'approved', 'rejected', 'superseded')),
  summary               text not null,
  reasoning             text,
  confidence            real,
  payload               jsonb not null,
  source_transaction_id uuid,
  resulting_entry_id    uuid,
  actor_kind            text not null,
  actor_id              text,
  actor_label           text not null,
  channel               text not null,
  idempotency_key       text,
  reviewed_by           text,
  reviewed_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, idempotency_key),
  foreign key (company_id, source_transaction_id) references source_transactions (company_id, id),
  foreign key (company_id, resulting_entry_id) references journal_entries (company_id, id)
);
create index proposals_status_idx on proposals (company_id, status, created_at desc);

create table proposal_comments (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null,
  proposal_id uuid not null,
  actor_kind  text not null,
  actor_label text not null,
  body        text not null,
  created_at  timestamptz not null default now(),
  foreign key (company_id, proposal_id) references proposals (company_id, id) on delete cascade
);

-- ---------------------------------------------------------------- audit and events

create table audit_events (
  id          bigint generated always as identity primary key,
  company_id  uuid not null references companies (id) on delete cascade,
  actor_kind  text not null,
  actor_id    text,
  actor_label text not null,
  channel     text not null,
  action      text not null,
  object_type text not null,
  object_id   text,
  detail      jsonb,
  created_at  timestamptz not null default now()
);
create index audit_events_object_idx on audit_events (company_id, object_type, object_id);

-- outbox: the web app streams it, the iMessage dispatcher drains it
create table events (
  id            bigint generated always as identity primary key,
  company_id    uuid not null references companies (id) on delete cascade,
  type          text not null,
  payload       jsonb not null,
  created_at    timestamptz not null default now(),
  dispatched_at timestamptz
);
create index events_company_idx on events (company_id, id);
create index events_undispatched_idx on events (id) where dispatched_at is null;

-- ---------------------------------------------------------------- messaging

create table messaging_links (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  provider   text not null default 'photon',
  link_code  text not null unique,
  status     text not null default 'pending' check (status in ('pending', 'linked', 'revoked')),
  sender_id  text,
  handle     text,
  space_id   text,
  -- { paused?, quietStart?, quietEnd?, minAmount?, mutedMerchants?: string[] }
  settings   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  linked_at  timestamptz,
  unique (company_id, id)
);
create unique index messaging_links_sender_key on messaging_links (provider, sender_id)
  where status = 'linked';

create table messages (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null,
  link_id               uuid not null,
  direction             text not null check (direction in ('in', 'out')),
  external_id           text,
  body                  text not null,
  -- lets a bare reply like "travel" resolve to the charge that was asked about
  source_transaction_id uuid,
  proposal_id           uuid,
  created_at            timestamptz not null default now(),
  foreign key (company_id, link_id) references messaging_links (company_id, id) on delete cascade
);
create index messages_link_idx on messages (link_id, created_at desc);

-- webhook de-duplication for every provider
create table webhook_deliveries (
  provider    text not null,
  delivery_id text not null,
  received_at timestamptz not null default now(),
  primary key (provider, delivery_id)
);

-- ================================================================ invariants

-- 1. Debits equal credits on every entry, checked at commit.
create function florin_check_entry_balanced() returns trigger language plpgsql as $$
declare
  v_entry uuid;
  v_debit bigint;
  v_credit bigint;
  v_lines int;
begin
  if tg_table_name = 'journal_entries' then
    v_entry := new.id;
  else
    v_entry := new.entry_id;
  end if;
  select coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*)
    into v_debit, v_credit, v_lines
    from entry_lines where entry_id = v_entry;
  if v_lines < 2 then
    raise exception 'journal entry % must have at least two lines', v_entry
      using errcode = 'P0001', constraint = 'entry_min_lines';
  end if;
  if v_debit <> v_credit then
    raise exception 'journal entry % is out of balance: debits % credits %', v_entry, v_debit, v_credit
      using errcode = 'P0001', constraint = 'entry_balanced';
  end if;
  return null;
end $$;

create constraint trigger entry_lines_balanced
  after insert on entry_lines
  deferrable initially deferred
  for each row execute function florin_check_entry_balanced();

create constraint trigger journal_entries_have_lines
  after insert on journal_entries
  deferrable initially deferred
  for each row execute function florin_check_entry_balanced();

-- 2. Posted entries, their lines and the audit trail are never changed or removed.
create function florin_immutable() returns trigger language plpgsql as $$
begin
  raise exception '% rows are append-only; post a reversing entry instead', tg_table_name
    using errcode = 'P0001', constraint = 'append_only';
end $$;

create trigger journal_entries_immutable before update or delete on journal_entries
  for each row execute function florin_immutable();
create trigger entry_lines_immutable before update or delete on entry_lines
  for each row execute function florin_immutable();
create trigger audit_events_immutable before update or delete on audit_events
  for each row execute function florin_immutable();

-- 3. No entry may be dated inside a locked period.
create function florin_check_period_open() returns trigger language plpgsql as $$
begin
  if exists (
    select 1 from periods p
     where p.company_id = new.company_id
       and p.status = 'locked'
       and new.entry_date between p.start_date and p.end_date
  ) then
    raise exception 'the period containing % is locked', new.entry_date
      using errcode = 'P0001', constraint = 'period_locked';
  end if;
  return new;
end $$;

create trigger journal_entries_period_open before insert on journal_entries
  for each row execute function florin_check_period_open();
`;
