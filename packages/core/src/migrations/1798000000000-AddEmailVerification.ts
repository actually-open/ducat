import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Whether a person has shown they receive mail at their address, and the links that show it. An account made
 * through Google or Apple already has, on the provider's word; one made with a password has not until its
 * link is opened.
 */
export class AddEmailVerification1798000000000 implements MigrationInterface {
  name = 'AddEmailVerification1798000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table users add column if not exists email_verified_at timestamptz;

-- an account a provider signs in to has had its address vouched for, and one with no password was made that way
update users u set email_verified_at = now()
 where email_verified_at is null
   and (u.password_hash is null or exists (select 1 from user_identities i where i.user_id = u.id));

create table if not exists email_verifications (
  -- sha256 of the token in the link; the token itself is never stored
  token_hash text primary key,
  user_id    uuid not null references users (id) on delete cascade,
  -- the address the link was sent to: a link for an address the account no longer has confirms nothing
  email      text not null,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists email_verifications_user_idx on email_verifications (user_id);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table if exists email_verifications; alter table users drop column if exists email_verified_at;`);
  }
}
