import { randomBytes, scryptSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addAuthenticator,
  addCredential,
  ALL_SCOPES,
  acceptInvite,
  applyFixRun,
  claimLink,
  confirmEmail,
  connect,
  countRecoveryCodes,
  createCompany,
  createInvite,
  createLink,
  createProposal,
  createRule,
  type Ctx,
  type Db,
  FlorinError,
  findLink,
  findLinkBySender,
  generateRecoveryCodes,
  getProposal,
  hasAuthenticator,
  importCsv,
  listAccounts,
  linkedPhones,
  logIn,
  maskEmail,
  membership,
  migrate,
  needsSecondStep,
  newTotpSecret,
  previewInvite,
  removeAuthenticator,
  removeMember,
  revokeInvite,
  setMemberRole,
  signInWithIdentity,
  signUp,
  startEmailVerification,
  tokenScopes,
  totpCounter,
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

describe('membership changes', () => {
  it('checks the verified email in the database before consuming an invitation', async () => {
    const { owner } = await newCompany();
    const user = await signUp(db, { email: 'invited@example.test', name: 'Invited', password: 'correct horse battery' });
    const { token } = await createInvite(owner, { email: user.email, role: 'owner' });
    await forbidden(acceptInvite(db, user, token));
    expect(await membership(db, user.id, owner.companyId)).toBeNull();
    const proof = await startEmailVerification(db, user.id);
    await confirmEmail(db, proof!.token);
    const wrong = await createInvite(owner, { email: 'different@example.test', role: 'viewer' });
    await forbidden(acceptInvite(db, { ...user, email: wrong.invite.email }, wrong.token));
    expect(await acceptInvite(db, user, token)).toEqual({ companyId: owner.companyId, role: 'owner' });
    expect(await previewInvite(db, token)).toBeNull();
  });

  it('keeps a revocation when other invitations are created at the same time', async () => {
    const { owner } = await newCompany();
    const old = await createInvite(owner, { email: 'old@example.test', role: 'viewer' });
    const [, ...added] = await Promise.all([
      revokeInvite(owner, old.invite.id),
      createInvite(owner, { email: 'one@example.test', role: 'viewer' }),
      createInvite(owner, { email: 'two@example.test', role: 'viewer' }),
    ]);
    expect(await previewInvite(db, old.token)).toBeNull();
    for (const link of added) expect((await previewInvite(db, link.token))?.email).toBe(link.invite.email);
  });

  it('keeps an owner through concurrent departure and demotion, and rechecks stale permissions', async () => {
    const { owner } = await newCompany();
    const { owner: other } = await newCompany();
    const second = { ...other, companyId: owner.companyId };
    await db.query("insert into memberships (user_id, company_id, role) values ($1, $2, 'owner')", [second.userId, owner.companyId]);
    const results = await Promise.allSettled([
      setMemberRole(owner, owner.userId!, 'viewer'),
      removeMember(second, second.userId!),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'validation' } });
    const roles = await Promise.all([owner, second].map((ctx) => membership(db, ctx.userId!, ctx.companyId)));
    expect(roles.filter((role) => role === 'owner')).toHaveLength(1);
    const stale = roles[0] === 'owner' ? second : owner;
    await forbidden(createInvite(stale, { email: 'late@example.test', role: 'owner' }));
  });

  it('ignores legacy phone links without a current membership', async () => {
    const { owner } = await newCompany();
    const link = await createLink(owner);
    const sender = { senderId: 'orphan', handle: null, spaceId: 'orphan' };
    await claimLink(db, link.linkCode, sender);
    const pending = await createLink(owner);
    await db.query('delete from memberships where company_id = $1', [owner.companyId]);
    expect(await linkedPhones(db, owner.companyId)).toEqual([]);
    expect(await findLink(db, link.id)).toBeNull();
    expect(await findLinkBySender(db, sender.senderId)).toBeNull();
    expect(await claimLink(db, pending.linkCode, sender)).toBeNull();
    await forbidden(createLink(owner));
  });
});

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

  it('clears an unverified account’s authenticator apps when Google vouches for its real owner', async () => {
    n += 1;
    const email = `squatted${n}@gmail.com`;
    const squatter = await signUp(db, { email, name: 'Squatter', password: 'correct horse battery' });
    await addAuthenticator(db, squatter.id, { name: 'Attacker TOTP', secret: newTotpSecret(), counter: totpCounter() });
    await generateRecoveryCodes(db, squatter.id);
    expect(await needsSecondStep(db, squatter.id)).toBe(true);

    const signedIn = await signInWithIdentity(db, {
      provider: 'google',
      subject: `g-real-${n}`,
      email,
      emailVerified: true,
      name: 'Real Owner',
    });
    expect(signedIn.user.id).toBe(squatter.id);
    expect(await hasAuthenticator(db, squatter.id)).toBe(false);
    expect(await needsSecondStep(db, squatter.id)).toBe(false);
  });

  it('keeps recovery codes when removing TOTP while a passkey remains', async () => {
    n += 1;
    const user = await signUp(db, { email: `mfa${n}@example.com`, name: 'MFA User', password: 'correct horse battery' });
    await addCredential(db, user.id, {
      credentialId: `cred-${n}`,
      publicKey: randomBytes(32).toString('base64url'),
      signCount: 0,
      transports: ['internal'],
      backedUp: false,
      aaguid: null,
      name: 'Touch ID',
      kind: 'passkey',
    });
    const app = await addAuthenticator(db, user.id, { name: '1Password', secret: newTotpSecret(), counter: totpCounter() });
    await generateRecoveryCodes(db, user.id);

    const removed = await removeAuthenticator(db, user.id, app.id);
    expect(removed.secondStepEnded).toBe(false);
    expect(await needsSecondStep(db, user.id)).toBe(true);
    expect(await countRecoveryCodes(db, user.id)).toBeGreaterThan(0);
  });
});
