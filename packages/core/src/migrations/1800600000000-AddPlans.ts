import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * What each company pays for. `plan` is what it may use now; the rest mirrors its Stripe subscription, which
 * is where the truth is kept. Every company starts on the free plan. plan_enforcement holds one row, the moment
 * this server first held companies to their plans; the ones there before it get a grace period from then.
 */
export class AddPlans1800600000000 implements MigrationInterface {
  name = 'AddPlans1800600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
alter table companies
  add column plan text not null default 'free' check (plan in ('free', 'pro', 'verified')),
  add column stripe_customer_id text unique,
  add column subscription_status text,
  add column plan_period_end timestamptz,
  add column plan_cancels boolean not null default false;
create table plan_enforcement (
  only_row boolean primary key default true check (only_row),
  since    timestamptz not null default now()
);
`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
drop table plan_enforcement;
alter table companies
  drop column plan,
  drop column stripe_customer_id,
  drop column subscription_status,
  drop column plan_period_end,
  drop column plan_cancels;
`);
  }
}
