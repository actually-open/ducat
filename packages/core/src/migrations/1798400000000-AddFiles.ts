import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Files kept in object storage (Cloudflare R2): what is attached to a transaction, such as a receipt, and each
 * person's profile picture. The bytes live in the bucket under storage_key; a row says whose they are.
 */
export class AddFiles1798400000000 implements MigrationInterface {
  name = 'AddFiles1798400000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table if not exists files (
  id             uuid primary key default gen_random_uuid(),
  -- null for a profile picture, which belongs to a person and not to a company
  company_id     uuid references companies (id) on delete cascade,
  transaction_id uuid references source_transactions (id) on delete cascade,
  purpose        text not null check (purpose in ('attachment', 'avatar')),
  name           text not null,
  content_type   text not null,
  size           int not null,
  storage_key    text not null unique,
  uploaded_by    uuid references users (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists files_transaction_idx on files (transaction_id, created_at) where transaction_id is not null;
alter table users add column if not exists avatar_file_id uuid references files (id) on delete set null;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table users drop column if exists avatar_file_id;
drop table if exists files;
`);
  }
}
