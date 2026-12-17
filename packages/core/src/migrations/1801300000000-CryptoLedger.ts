import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Crypto booked from Awaken's own ledger: each on-chain transaction, what moved in it, the balanced lines Awaken
 * booked for it, and Awaken's chart with where each of its accounts goes in Ducat's.
 */
export class CryptoLedger1801300000000 implements MigrationInterface {
  name = 'CryptoLedger1801300000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
create table crypto_ledger_accounts (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  awaken_id        text not null,
  name             text not null,
  classification   text not null,
  type             text,
  sub_type         text,
  -- 'wallet': the line goes to the wallet's own account; 'account': to account_id; null: not mapped yet
  target           text check (target in ('wallet', 'account')),
  account_id       uuid,
  mapped_by        text not null default 'default' check (mapped_by in ('default', 'person')),
  updated_at       timestamptz not null default now(),
  unique (company_id, awaken_id),
  unique (company_id, id),
  foreign key (company_id, account_id) references accounts (company_id, id),
  check ((target = 'account') = (account_id is not null))
);

create table crypto_transactions (
  id               uuid primary key default gen_random_uuid(),
  company_id       uuid not null references companies(id) on delete cascade,
  awaken_key       text not null,
  awaken_id        text not null,
  chain            text,
  tx_hash          text,
  occurred_at      timestamptz not null,
  label            text,
  title            text,
  ledger_version   text,
  -- booked: its entry is posted; needs_mapping: a line's Awaken account has no Ducat account yet;
  -- closed: it falls in a closed month; excluded: spam, hidden or removed at Awaken; unbalanced: Awaken's lines do not add up
  status           text not null check (status in ('booked', 'needs_mapping', 'closed', 'excluded', 'unbalanced')),
  entry_id         uuid,
  booked_version   text,
  raw              jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (company_id, awaken_key),
  unique (company_id, id),
  foreign key (company_id, entry_id) references journal_entries (company_id, id)
);
create index crypto_transactions_status on crypto_transactions (company_id, status, occurred_at desc);

create table crypto_transfers (
  id                     uuid primary key default gen_random_uuid(),
  company_id             uuid not null,
  crypto_transaction_id  uuid not null,
  kind                   text not null check (kind in ('transfer', 'fee')),
  direction              text,
  from_source_account_id uuid,
  to_source_account_id   uuid,
  asset_symbol           text,
  asset_name             text,
  asset_logo             text,
  amount                 numeric,
  value                  bigint,
  basis                  bigint,
  proceeds               bigint,
  gain                   bigint,
  income                 bigint,
  position               int not null,
  foreign key (company_id, crypto_transaction_id) references crypto_transactions (company_id, id) on delete cascade
);
create index crypto_transfers_txn on crypto_transfers (crypto_transaction_id);

create table crypto_ledger_lines (
  id                         uuid primary key default gen_random_uuid(),
  company_id                 uuid not null,
  crypto_transaction_id      uuid not null,
  crypto_ledger_account_id   uuid not null,
  wallet_source_account_id   uuid,
  debit                      bigint not null default 0 check (debit >= 0),
  credit                     bigint not null default 0 check (credit >= 0),
  asset_symbol               text,
  amount                     numeric,
  lots                       jsonb,
  position                   int not null,
  foreign key (company_id, crypto_transaction_id) references crypto_transactions (company_id, id) on delete cascade,
  foreign key (company_id, crypto_ledger_account_id) references crypto_ledger_accounts (company_id, id)
);
create index crypto_ledger_lines_txn on crypto_ledger_lines (crypto_transaction_id);
create index crypto_ledger_lines_account on crypto_ledger_lines (crypto_ledger_account_id);

-- a wallet's feed row belongs to the crypto transaction that books it, and is never categorized on its own
alter table source_transactions add column crypto_transaction_id uuid;
alter table source_transactions add constraint source_transactions_crypto_fk
  foreign key (company_id, crypto_transaction_id) references crypto_transactions (company_id, id);
create index source_transactions_crypto on source_transactions (crypto_transaction_id) where crypto_transaction_id is not null;

alter table journal_entries drop constraint if exists journal_entries_source_type_check;
alter table journal_entries add constraint journal_entries_source_type_check
  check (source_type in ('manual', 'bank', 'import', 'proposal', 'reversal', 'opening', 'system', 'amortization', 'crypto'));
`);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
alter table journal_entries drop constraint if exists journal_entries_source_type_check;
alter table journal_entries add constraint journal_entries_source_type_check
  check (source_type in ('manual', 'bank', 'import', 'proposal', 'reversal', 'opening', 'system', 'amortization'));
alter table source_transactions drop column crypto_transaction_id;
drop table crypto_ledger_lines;
drop table crypto_transfers;
drop table crypto_transactions;
drop table crypto_ledger_accounts;
`);
  }
}
