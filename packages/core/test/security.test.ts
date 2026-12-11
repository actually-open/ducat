import { randomBytes, scryptSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  applyFixRun,
  connect,
  createCompany,
  createProposal,
  createRule,
  type Ctx,
  type Db,
  FlorinError,
  getProposal,
  importCsv,
  listAccounts,
  logIn,
  maskEmail,
  migrate,
  signUp,
  tokenScopes,
  updateProposal,
  updateRule,
} from '../src';

/** The fixes from the security review of December 2026, each held to what it closed. */

let db: Db;
let n = 0;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

async function newCompany(postingPolicy: 'auto_all' | 'review_all' | 'auto_confident' = 'auto_all'): Promise<{ owner: Ctx; agent: Ctx; acct: (code: string) => string }> {
  n += 1;
  const user = await signUp(db, { email: `sec${n}@example.com`, name: `Sec ${n}`, password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: `Sec Co ${n}`, postingPolicy });
  const owner: Ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    userId: user.id,
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
  const agent: Ctx = {
    ...owner,
    actor: { kind: 'agent', id: `token-${n}`, label: `Claude (for Sec ${n})`, channel: 'mcp' },
    scopes: new Set(['ledger:read', 'ledger:propose']),
  };
  const byCode = new Map((await listAccounts(owner)).map((a) => [a.code, a.id]));
  return { owner, agent, acct: (code) => byCode.get(code)! };
}

const forbidden = async (p: Promise<unknown>): Promise<void> => {
  await expect(p).rejects.toBeInstanceOf(FlorinError);
  await expect(p).rejects.toMatchObject({ code: expect.stringMatching(/forbidden|validation/) });
};

describe('importing a file', () => {
  it('only queues what an agent that may propose imports, even when the company posts everything on its own', async () => {
    const { owner, agent, acct } = await newCompany('auto_all');
    await createRule(owner, { name: 'Stripe is revenue', conditions: { textContains: 'stripe', direction: 'in' }, actions: { accountId: acct('4000') } });
    const csv = 'Date,Description,Amount\n2026-05-03,STRIPE PAYOUT,250000.00';

    const byAgent = await importCsv(agent, { accountName: 'Checking', csv });
    expect(byAgent.posted).toHaveLength(0);
    expect(byAgent.imported).toBe(1);

    // the owner's own import still posts under the company's policy
    const byOwner = await importCsv(owner, { accountName: 'Savings', csv });
    expect(byOwner.posted).toHaveLength(1);
  });
});

describe('a fix run', () => {
  it('applies only what its own assistant proposed during the run, not what someone else filed under its name', async () => {
    const { owner, agent, acct } = await newCompany('review_all');
    const changeSet = 'fix-202612110900-deadbeef';
    await db.query(`insert into fix_runs (company_id, status, problems, change_set, started_by) values ($1, 'running', '[]'::jsonb, $2, $3)`, [
      owner.companyId,
      changeSet,
      owner.actor.label,
    ]);
    const entry = (memo: string) => ({
      kind: 'journal_entry' as const,
      changeSet,
      summary: memo,
      payload: { date: '2026-03-31', memo, lines: [{ accountId: acct('6500'), debit: 1000 }, { accountId: acct('2000'), credit: 1000 }] },
    });
    // the assistant working for the owner: an agent with the owner's id, as agentCtx makes it
    const assistant: Ctx = { ...owner, actor: { kind: 'agent', id: owner.actor.id, label: `Ducat assistant (for ${owner.actor.label})`, channel: 'web' }, scopes: new Set(['ledger:read', 'ledger:propose']) };
    const ours = await createProposal(assistant, entry('Accrue rent'));
    const planted = await createProposal(agent, entry('Planted by another key'));

    const outcome = await applyFixRun(owner, changeSet);
    expect(outcome.applied).toBe(1);
    expect((await getProposal(owner, ours.id)).status).toBe('approved');
    expect((await getProposal(owner, planted.id)).status).toBe('open');
  });
});

describe('rules and proposals', () => {
  it('will not point a rule at an account in another company', async () => {
    const a = await newCompany();
    const b = await newCompany();
    const rule = await createRule(a.owner, { name: 'Gusto', conditions: { textContains: 'gusto' }, actions: { accountId: a.acct('6000') } });
    await forbidden(updateRule(a.owner, rule.id, { actions: { accountId: b.acct('6000') } }));
  });

  it('lets only whoever proposed it, or someone who may post, change an open proposal', async () => {
    const { owner, agent, acct } = await newCompany('review_all');
    const other: Ctx = { ...agent, actor: { ...agent.actor, id: 'another-token', label: 'Another client' } };
    const proposal = await createProposal(agent, {
      kind: 'journal_entry',
      summary: 'Accrue rent',
      payload: { date: '2026-03-31', memo: 'Accrue rent', lines: [{ accountId: acct('6500'), debit: 1000 }, { accountId: acct('2000'), credit: 1000 }] },
    });
    await forbidden(updateProposal(other, proposal.id, { reasoning: 'swapped' }));
    await updateProposal(agent, proposal.id, { reasoning: 'clarified' });
    await updateProposal(owner, proposal.id, { reasoning: 'reviewed' });
  });
});

describe('keys and passwords', () => {
  it('narrows a key to what its holder may still do', () => {
    expect(tokenScopes(['ledger:read', 'ledger:propose', 'ledger:post'], 'owner')).toEqual(['ledger:read', 'ledger:propose', 'ledger:post']);
    expect(tokenScopes(['ledger:read', 'ledger:propose', 'ledger:post'], 'accountant')).toEqual(['ledger:read', 'ledger:propose']);
    expect(tokenScopes(['ledger:read', 'ledger:propose', 'ledger:post'], 'viewer')).toEqual(['ledger:read']);
  });

  it('still signs in with a password hashed the old way, and rehashes it', async () => {
    n += 1;
    const user = await signUp(db, { email: `old${n}@example.com`, name: 'Old', password: 'correct horse battery' });
    // the format before: Node's default scrypt cost, no parameters in the string
    const salt = randomBytes(16);
    const old = `scrypt$${salt.toString('base64')}$${scryptSync('correct horse battery', salt, 64).toString('base64')}`;
    await db.query(`update users set password_hash = $2 where id = $1`, [user.id, old]);

    expect((await logIn(db, user.email, 'correct horse battery')).id).toBe(user.id);
    const [row] = await db.query<{ password_hash: string }>(`select password_hash from users where id = $1`, [user.id]);
    expect(row!.password_hash.startsWith('scrypt2$')).toBe(true);
    expect((await logIn(db, user.email, 'correct horse battery')).id).toBe(user.id);
    await expect(logIn(db, user.email, 'wrong password')).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(logIn(db, 'nobody@example.com', 'whatever')).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('masks an invited address', () => {
    expect(maskEmail('ada@example.com')).toBe('a•••@example.com');
  });
});
