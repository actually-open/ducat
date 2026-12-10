import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Passkeys, and security keys as a second step.
 *
 * Both are WebAuthn credentials and share a table. A passkey signs its owner in
 * on its own. A security key (a YubiKey) is asked for after another way of
 * signing in, once an account has one. `auth_steps` holds a sign-in or a key
 * registration that is under way: the challenge the key must sign and, for a
 * second step, whose sign-in is waiting. `recovery_codes` are the way back in
 * for someone who has lost their keys.
 */
export class AddPasskeys1796873000000 implements MigrationInterface {
  name = 'AddPasskeys1796873000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table webauthn_credentials (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users (id) on delete cascade,
  kind          text not null check (kind in ('passkey', 'security_key')),
  -- the authenticator's own id for the credential, base64url
  credential_id text not null unique,
  -- the COSE public key, base64url. There is no secret here: the private key never leaves the device.
  public_key    text not null,
  sign_count    bigint not null default 0,
  transports    jsonb not null default '[]'::jsonb,
  aaguid        text,
  backed_up     boolean not null default false,
  name          text not null,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index webauthn_credentials_user_idx on webauthn_credentials (user_id);

create table auth_steps (
  -- sha256 of the ticket the browser holds
  ticket_hash text primary key,
  purpose     text not null check (purpose in ('passkey_login', 'second_step', 'register_passkey', 'register_security_key')),
  -- null while nobody is known yet, which is a passkey sign-in before the passkey answers
  user_id     uuid references users (id) on delete cascade,
  -- the WebAuthn challenge waiting for an answer; cleared when one is checked, so each is used once
  challenge   text,
  data        jsonb not null default '{}'::jsonb,
  attempts    integer not null default 0,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);

create table recovery_codes (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users (id) on delete cascade,
  code_hash  text not null,
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop table recovery_codes;
drop table auth_steps;
drop table webauthn_credentials;
`);
  }
}
