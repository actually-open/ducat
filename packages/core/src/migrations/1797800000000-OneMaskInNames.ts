import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ledger accounts for a bank whose own account names already end in the last digits were named with them
 * twice ("Mercury Checking ••5575 ••5575"). Say them once.
 */
export class OneMaskInNames1797800000000 implements MigrationInterface {
  name = 'OneMaskInNames1797800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`update accounts set name = regexp_replace(name, ' ••(\\d+) ••\\1$', ' ••\\1') where name ~ ' ••(\\d+) ••\\1$'`);
  }

  async down(): Promise<void> {}
}
