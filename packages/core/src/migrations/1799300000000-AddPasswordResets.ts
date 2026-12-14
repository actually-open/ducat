import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Links that let a person set a new password from their email. Only a hash of each link's token is kept. */
export class AddPasswordResets1799300000000 implements MigrationInterface {
  name = 'AddPasswordResets1799300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table if not exists password_resets (
  token_hash text primary key,
  user_id    uuid not null references users (id) on delete cascade,
  -- the address the link went to: a link for an address the account no longer has resets nothing
  email      text not null,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists password_resets_user_idx on password_resets (user_id);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table if exists password_resets`);
  }
}
