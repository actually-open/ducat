import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customer service. A super user is one of Ducat's own staff; a company's owner decides whether such a
 * person may look at its books. Both start off: nobody is a super user, and no company is open to one.
 */
export class AddSupportAccess1800300000000 implements MigrationInterface {
  name = 'AddSupportAccess1800300000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table users add column is_superuser boolean not null default false;
alter table companies add column support_access boolean not null default false;
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table companies drop column support_access;
alter table users drop column is_superuser;
`);
  }
}
