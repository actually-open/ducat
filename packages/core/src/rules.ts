import { audit } from './audit';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';

export interface RuleConditions {
  /** Case-insensitive substring of the merchant name or description. */
  textContains?: string;
  amountMin?: number;
  amountMax?: number;
  direction?: 'in' | 'out';
  sourceAccountId?: string;
}

export interface RuleActions {
  accountId: string;
  contactName?: string;
  tags?: string[];
  memo?: string;
}

export interface Rule {
  id: string;
  name: string;
  priority: number;
  conditions: RuleConditions;
  actions: RuleActions;
  isActive: boolean;
  matchCount: number;
  createdBy: string;
}

export interface Matchable {
  amount: number;
  description: string;
  merchantName: string | null;
  sourceAccountId: string;
}

const toRule = (r: Record<string, any>): Rule => ({
  id: r.id,
  name: r.name,
  priority: r.priority,
  conditions: r.conditions,
  actions: r.actions,
  isActive: r.is_active,
  matchCount: r.match_count,
  createdBy: r.created_by,
});

export function ruleMatches(c: RuleConditions, t: Matchable): boolean {
  if (c.textContains) {
    const hay = `${t.merchantName ?? ''} ${t.description}`.toLowerCase();
    if (!hay.includes(c.textContains.toLowerCase())) return false;
  }
  const abs = Math.abs(t.amount);
  if (c.amountMin != null && abs < c.amountMin) return false;
  if (c.amountMax != null && abs > c.amountMax) return false;
  if (c.direction === 'in' && t.amount < 0) return false;
  if (c.direction === 'out' && t.amount > 0) return false;
  if (c.sourceAccountId && c.sourceAccountId !== t.sourceAccountId) return false;
  return true;
}

function validate(conditions: RuleConditions, actions: RuleActions): void {
  const hasCondition =
    !!conditions.textContains?.trim() ||
    conditions.amountMin != null ||
    conditions.amountMax != null ||
    !!conditions.direction ||
    !!conditions.sourceAccountId;
  if (!hasCondition) fail('validation', 'A rule needs at least one condition, or it would match everything.');
  if (!actions?.accountId) fail('validation', 'A rule must set an account.');
}

export async function listRules(ctx: Ctx, db: Db = ctx.db): Promise<Rule[]> {
  requireRead(ctx);
  const rows = await db.query<Record<string, any>>(
    `select * from rules where company_id = $1 order by priority, created_at`,
    [ctx.companyId],
  );
  return rows.map(toRule);
}

export async function createRuleIn(
  ctx: Ctx,
  db: Db,
  input: { name: string; conditions: RuleConditions; actions: RuleActions; priority?: number },
): Promise<Rule> {
  validate(input.conditions, input.actions);
  const [account] = await db.query(`select 1 from accounts where company_id = $1 and id = $2`, [
    ctx.companyId,
    input.actions.accountId,
  ]);
  if (!account) fail('validation', `Unknown account id ${input.actions.accountId}.`);
  const [row] = await db.query<Record<string, any>>(
    `insert into rules (company_id, name, priority, conditions, actions, created_by)
     values ($1, $2, $3, $4::jsonb, $5::jsonb, $6) returning *`,
    [
      ctx.companyId,
      input.name.trim() || 'Untitled rule',
      input.priority ?? 100,
      JSON.stringify(input.conditions),
      JSON.stringify(input.actions),
      ctx.actor.label,
    ],
  );
  await audit(ctx, 'rule.created', 'rule', row!.id, { name: input.name, conditions: input.conditions }, db);
  return toRule(row!);
}

export async function createRule(
  ctx: Ctx,
  input: { name: string; conditions: RuleConditions; actions: RuleActions; priority?: number },
): Promise<Rule> {
  requirePost(ctx);
  return createRuleIn(ctx, ctx.db, input);
}

export async function updateRule(
  ctx: Ctx,
  id: string,
  patch: Partial<{ name: string; conditions: RuleConditions; actions: RuleActions; priority: number; isActive: boolean }>,
): Promise<Rule> {
  requirePost(ctx);
  const [existing] = await ctx.db.query<Record<string, any>>(`select * from rules where company_id = $1 and id = $2`, [
    ctx.companyId,
    id,
  ]);
  if (!existing) fail('not_found', `No rule ${id}.`);
  const conditions = patch.conditions ?? existing!.conditions;
  const actions = patch.actions ?? existing!.actions;
  validate(conditions, actions);
  if (patch.actions) {
    // the same check as a new rule: an account in this company's chart, never another's
    const [account] = await ctx.db.query(`select 1 from accounts where company_id = $1 and id = $2`, [ctx.companyId, actions.accountId]);
    if (!account) fail('validation', `Unknown account id ${actions.accountId}.`);
  }
  const [row] = await ctx.db.query<Record<string, any>>(
    `update rules set name = $3, priority = $4, conditions = $5::jsonb, actions = $6::jsonb, is_active = $7
      where company_id = $1 and id = $2 returning *`,
    [
      ctx.companyId,
      id,
      patch.name ?? existing!.name,
      patch.priority ?? existing!.priority,
      JSON.stringify(conditions),
      JSON.stringify(actions),
      patch.isActive ?? existing!.is_active,
    ],
  );
  await audit(ctx, 'rule.updated', 'rule', id, patch);
  return toRule(row!);
}

export async function deleteRule(ctx: Ctx, id: string): Promise<void> {
  requirePost(ctx);
  await ctx.db.query(`delete from rules where company_id = $1 and id = $2`, [ctx.companyId, id]);
  await audit(ctx, 'rule.deleted', 'rule', id);
}

/** Every active rule that matches, in priority order. More than one is a conflict worth showing. */
export function matchingRules(rules: Rule[], t: Matchable): Rule[] {
  return rules.filter((r) => r.isActive && ruleMatches(r.conditions, t));
}

export async function bumpRuleMatch(db: Db, ruleId: string): Promise<void> {
  await db.query(`update rules set match_count = match_count + 1 where id = $1`, [ruleId]);
}

/** How many existing transactions a set of conditions would match, with a sample. */
export async function previewRule(
  ctx: Ctx,
  conditions: RuleConditions,
): Promise<{ matchCount: number; sample: { id: string; date: string; description: string; amount: number }[] }> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select id, posted_date, description, merchant_name, amount, source_account_id
       from source_transactions where company_id = $1 order by posted_date desc limit 5000`,
    [ctx.companyId],
  );
  const hits = rows.filter((r) =>
    ruleMatches(conditions, {
      amount: r.amount,
      description: r.description,
      merchantName: r.merchant_name,
      sourceAccountId: r.source_account_id,
    }),
  );
  return {
    matchCount: hits.length,
    sample: hits.slice(0, 10).map((r) => ({
      id: r.id,
      date: r.posted_date,
      description: r.merchant_name ?? r.description,
      amount: r.amount,
    })),
  };
}
