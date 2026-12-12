import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWaitlist1799000600000 implements MigrationInterface {
  name = 'AddWaitlist1799000600000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      create table waitlist (
        email text primary key,
        created_at timestamptz not null default now()
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('drop table waitlist');
  }
}
