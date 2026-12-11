import * as core from '@florin/core';

/**
 * Demo sign-in for local development. These are throwaway values for the
 * embedded database only; the server refuses to seed them in production.
 */
export const DEMO_USER = { email: 'demo@florin.test', name: 'Dana Demo', password: 'florin-demo' };

const RULES: [name: string, text: string, code: string][] = [
  ['Gusto payroll', 'GUSTO PAYROLL', '6000'],
  ['Gusto payroll taxes', 'GUSTO TAX', '6010'],
  ['AWS', 'AWS', '5100'],
  ['Vercel', 'VERCEL', '5100'],
  ['Datadog', 'DATADOG', '5100'],
  ['WeWork', 'WEWORK', '6500'],
  ['Stripe payouts', 'STRIPE TRANSFER', '4000'],
  ['Figma', 'FIGMA', '6200'],
  ['Slack', 'SLACK', '6200'],
  ['Notion', 'NOTION', '6200'],
  ['GitHub', 'GITHUB', '6200'],
  ['Linear', 'LINEAR', '6200'],
  ['Google Workspace', 'GOOGLE WORKSPACE', '6200'],
  ['Zoom', 'ZOOM', '6200'],
  ['Anthropic', 'ANTHROPIC', '6200'],
  ['Meta Ads', 'META ADS', '6300'],
  ['Google Ads', 'GOOGLE ADS', '6300'],
  ['Delta', 'DELTA AIR', '6400'],
  ['Uber', 'UBER', '6400'],
  ['Seed financing', 'SEED FINANCING', '3100'],
  ['Acme Corp invoices', 'ACME CORP', '4100'],
  ['Bank interest', 'INTEREST PAID', '7000'],
  ['Pilot Legal', 'PILOT LEGAL', '6600'],
];

/**
 * Fill a company with a believable three months of activity: a few rules, a
 * demo bank feed, and whatever the categorizer makes of it. Some merchants are
 * left without rules on purpose so the review inbox has something in it.
 */
export async function loadDemoData(ctx: core.Ctx, model: core.ModelSuggester | null): Promise<core.SyncOutcome> {
  await core.updateCompany(ctx, { postingPolicy: 'auto_confident' });
  for (const [name, textContains, code] of RULES) {
    const account = await core.accountByCode(ctx.db, ctx.companyId, code);
    await core.createRule(ctx, { name, conditions: { textContains }, actions: { accountId: account.id } });
  }
  const { id } = await core.createConnection(ctx, {
    provider: 'demo',
    credentials: { origin: core.demoOrigin() },
    displayName: 'Demo Bank',
  });
  const outcome = await core.syncConnection(ctx, id, { model });
  await proposeAsAgent(ctx);
  return outcome;
}

/**
 * Leave a few open proposals from a stand-in agent, so the proposals screens
 * and approving by hand have something to show before a real agent connects.
 */
async function proposeAsAgent(ctx: core.Ctx): Promise<void> {
  const agent: core.Ctx = {
    ...ctx,
    actor: { kind: 'agent', label: 'Claude (demo)', channel: 'mcp' },
    scopes: new Set<core.Scope>(['ledger:read', 'ledger:propose']),
  };
  const account = async (code: string) => (await core.accountByCode(ctx.db, ctx.companyId, code)).id;
  const changeSet = 'Insurance premiums';
  const { transactions } = await core.listTransactions(agent, { status: ['needs_review'], text: 'VOUCH INSURANCE', limit: 1 });
  const premium = transactions[0];
  if (premium) {
    await core.createProposal(agent, {
      kind: 'categorize',
      payload: { transactionId: premium.id, accountId: await account('6700'), contactName: 'Vouch Insurance' },
      summary: `Categorize the Vouch Insurance premium of ${core.toDecimal(Math.abs(premium.amount))} as Insurance`,
      reasoning: 'Vouch sells business insurance, and the same amount leaves checking on the 22nd of every month.',
      confidence: 0.94,
      changeSet,
    });
    await core.createProposal(agent, {
      kind: 'rule',
      payload: { name: 'Vouch Insurance', conditions: { textContains: 'VOUCH INSURANCE' }, actions: { accountId: await account('6700') } },
      summary: 'Add a rule: Vouch Insurance goes to Insurance',
      reasoning: 'Every Vouch payment so far has needed the same answer, so a rule would stop them reaching review.',
      confidence: 0.9,
      changeSet,
    });
  }
  await core.createProposal(agent, {
    kind: 'journal_entry',
    payload: {
      date: core.isoDate(),
      memo: 'Accrue legal fees not yet billed',
      lines: [
        { accountId: await account('6600'), debit: 185000 },
        { accountId: await account('2000'), credit: 185000, contactName: 'Pilot Legal LLP' },
      ],
    },
    summary: 'Accrue 1,850.00 of legal fees for the current month',
    reasoning: 'Pilot Legal has been paid 1,850.00 on the 20th of each month. If this month’s bill has not been paid yet, the expense belongs in this month anyway.',
    confidence: 0.6,
  });
}

/** Create the demo person and company if the database has no users yet. */
export async function seedDemo(db: core.Db, model: core.ModelSuggester | null): Promise<boolean> {
  const [row] = await db.query<{ n: number }>(`select count(*) as n from users`);
  if ((row?.n ?? 0) > 0) return false;
  const user = await core.signUp(db, DEMO_USER);
  // the demo person is not asked to confirm an address nobody receives mail at
  await db.query(`update users set email_verified_at = now() where id = $1`, [user.id]);
  const company = await core.createCompany(db, user.id, { name: 'Northwind Labs' });
  const ctx: core.Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'system' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(core.ALL_SCOPES),
  };
  await loadDemoData(ctx, model);
  return true;
}
