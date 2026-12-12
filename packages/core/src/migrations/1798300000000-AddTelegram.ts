import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Telegram is a channel next to iMessage: what is done from a Telegram chat is recorded as through Telegram. */
export class AddTelegram1798300000000 implements MigrationInterface {
  name = 'AddTelegram1798300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table journal_entries drop constraint if exists journal_entries_channel_check;
alter table journal_entries add constraint journal_entries_channel_check
  check (channel in ('web', 'mobile', 'mcp', 'imessage', 'telegram', 'api', 'system'));
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
update journal_entries set channel = 'imessage' where channel = 'telegram';
alter table journal_entries drop constraint if exists journal_entries_channel_check;
alter table journal_entries add constraint journal_entries_channel_check
  check (channel in ('web', 'mobile', 'mcp', 'imessage', 'api', 'system'));
`);
  }
}
