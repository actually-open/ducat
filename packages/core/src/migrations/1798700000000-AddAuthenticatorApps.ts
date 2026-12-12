import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Authenticator apps (TOTP) as a second step, beside security keys.
 *
 * `secret` is the shared secret that makes the codes, encrypted like provider credentials. `last_counter` is the
 * last 30-second time step a code was accepted for, so a code is taken once. Setting one up waits in `auth_steps`
 * under a new purpose until its first code is right.
 */
export class AddAuthenticatorApps1798700000000 implements MigrationInterface {
  name = 'AddAuthenticatorApps1798700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table totp_authenticators (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  name         text not null,
  secret       text not null,
  last_counter bigint not null default 0,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index totp_authenticators_user_idx on totp_authenticators (user_id);

alter table auth_steps drop constraint if exists auth_steps_purpose_check;
alter table auth_steps add constraint auth_steps_purpose_check
  check (purpose in ('passkey_login', 'second_step', 'register_passkey', 'register_security_key', 'register_totp'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
delete from auth_steps where purpose = 'register_totp';
alter table auth_steps drop constraint if exists auth_steps_purpose_check;
alter table auth_steps add constraint auth_steps_purpose_check
  check (purpose in ('passkey_login', 'second_step', 'register_passkey', 'register_security_key'));
drop table totp_authenticators;
`);
  }
}
