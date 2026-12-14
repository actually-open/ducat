import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Old links must stay revoked even if a former member rejoins the company. */
export class RevokeOrphanedLinks1800100000000 implements MigrationInterface {
  name = 'RevokeOrphanedLinks1800100000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      update messaging_links l set status = 'revoked'
      where l.status <> 'revoked' and not exists (
        select 1 from memberships m where m.company_id = l.company_id and m.user_id = l.user_id
      )
    `);
  }

  async down(): Promise<void> {
    // Rolling back must never reactivate a previous pairing.
  }
}
