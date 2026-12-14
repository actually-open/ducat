import type { MigrationInterface, QueryRunner } from 'typeorm';

/** A turn can span several bubbles. Provider ids are only meaningful on their own link. */
export class MessageTurns1798600000000 implements MigrationInterface {
  name = 'MessageTurns1798600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table messages add column turn_id text, add column reply_to text,
  add column kind text, add column details jsonb;
create index messages_turn_idx on messages (link_id, turn_id, seq);
create index messages_external_idx on messages (link_id, external_id) where external_id is not null;
create index messages_sequence_idx on messages (link_id, seq);

-- NULL entries means this operation cannot be undone by text. Never step past it.
create table message_actions (
  message_id uuid references messages(id) on delete cascade,
  call_id text not null,
  entry_ids uuid[],
  result jsonb,
  undone_at timestamptz,
  primary key (message_id, call_id)
);

-- One short-lived, sealed photo per conversation. Approved files move to the transaction's file store.
create table message_receipts (
  link_id uuid primary key references messaging_links(id) on delete cascade,
  id uuid not null unique,
  details jsonb not null,
  sealed bytea not null,
  wrapped_key text not null,
  expires_at timestamptz not null default now() + interval '24 hours'
);

create table message_notices (
  link_id uuid references messaging_links(id) on delete cascade,
  notice_key text not null,
  created_at timestamptz not null default now(),
  primary key (link_id, notice_key)
);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop table message_notices, message_receipts, message_actions;
drop index messages_sequence_idx;
drop index messages_external_idx;
drop index messages_turn_idx;
alter table messages drop column details, drop column kind, drop column reply_to, drop column turn_id;
`);
  }
}
