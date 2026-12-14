import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keys the server keeps wrapped by AWS KMS: today the secrets key, which seals bank credentials, AI keys and
 * authenticator secrets. Only the wrapped form is stored; KMS unwraps it when the server starts. The newest row of
 * a purpose seals new values; older rows still open what they sealed.
 */
export class AddEncryptionKeys1799200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
create table encryption_keys (
  id          text primary key,
  purpose     text not null check (purpose in ('secrets')),
  wrapped     text not null,
  created_at  timestamptz not null default now()
);
create index encryption_keys_purpose on encryption_keys (purpose, created_at desc);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`drop table encryption_keys`);
  }
}
