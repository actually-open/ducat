import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sign-in with Google or Apple. An account may now have no password, one or
 * more linked identities, or both. `auth_handoffs` carries a finished browser
 * sign-in back to the phone app as a short-lived, single-use code.
 */
export class AddSocialSignIn1796708961607 implements MigrationInterface {
  name = 'AddSocialSignIn1796708961607';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table users alter column password_hash drop not null;

create table user_identities (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  provider   text not null check (provider in ('google', 'apple')),
  -- the provider's stable id for the person; never their email, which can change
  subject    text not null,
  email      text,
  created_at timestamptz not null default now(),
  unique (provider, subject)
);
create index user_identities_user_idx on user_identities (user_id);

create table auth_handoffs (
  code_hash  text primary key,
  user_id    uuid not null references users (id) on delete cascade,
  -- sha256 of a secret only the app that started the sign-in holds
  challenge  text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop table auth_handoffs;
drop table user_identities;
-- accounts that only ever signed in socially get a hash no password can match
update users set password_hash = 'none' where password_hash is null;
alter table users alter column password_hash set not null;
`);
  }
}
