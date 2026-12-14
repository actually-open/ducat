import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  accountDeletionPreview,
  ALL_SCOPES,
  acceptInvite,
  confirmEmail,
  connect,
  createCompany,
  createInvite,
  type Ctx,
  type Db,
  deleteAccount,
  importCsv,
  issueToken,
  logIn,
  migrate,
  resolveToken,
  signUp,
  startEmailVerification,
} from '../src';

let db: Db;
let n = 0;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

const csv = 'date,description,amount\n2026-11-02,WEWORK NOV,-4300.00\n2026-11-03,STRIPE TRANSFER,1250.00\n';

async function person(): Promise<{ id: string; name: string; email: string }> {
  n += 1;
  return signUp(db, { email: `erase${n}@example.com`, name: `Erase ${n}`, password: 'correct horse battery' });
}

function ownerCtx(userId: string, companyId: string): Ctx {
  return { db, companyId, actor: { kind: 'user', id: userId, label: 'Owner', channel: 'web' }, userId, role: 'owner', scopes: new Set(ALL_SCOPES) };
}

const count = async (sql: string, params: unknown[]): Promise<number> => Number((await db.query<{ n: string }>(sql, params))[0]!.n);

describe('deleting an account', () => {
  it('deletes the books the person alone owns, posted entries included, and ends every way in', async () => {
    const user = await person();
    const company = await createCompany(db, user.id, { name: 'Solo Co', postingPolicy: 'auto_all' });
    const imported = await importCsv(ownerCtx(user.id, company.id), { accountName: 'Checking', csv });
    expect(imported.posted.length).toBeGreaterThan(0);
    await db.query(
      `insert into files (company_id, purpose, name, content_type, size, storage_key, uploaded_by) values ($1, 'attachment', 'r.pdf', 'application/pdf', 1, $2, $3)`,
      [company.id, `companies/${company.id}/r.pdf`, user.id],
    );
    const { token } = await issueToken(db, { userId: user.id, kind: 'session' });

    expect(await accountDeletionPreview(db, user.id)).toEqual([{ id: company.id, name: 'Solo Co', role: 'owner', erased: true }]);
    const result = await deleteAccount(db, user.id);

    expect(result.erasedCompanies).toEqual([company.id]);
    expect(result.storageKeys).toEqual([`companies/${company.id}/r.pdf`]);
    for (const table of ['companies', 'journal_entries', 'entry_lines', 'audit_events', 'source_transactions', 'connections', 'files']) {
      const column = table === 'companies' ? 'id' : 'company_id';
      expect(await count(`select count(*) as n from ${table} where ${column} = $1`, [company.id]), table).toBe(0);
    }
    expect(await resolveToken(db, token)).toBeNull();
    await expect(logIn(db, user.email, 'correct horse battery')).rejects.toThrow();
    const [row] = await db.query<{ email: string; name: string; password_hash: string | null }>(`select email, name, password_hash from users where id = $1`, [user.id]);
    expect(row).toEqual({ email: `deleted-${user.id}@deleted.invalid`, name: 'Deleted user', password_hash: null });
    // the address can be used again
    await expect(signUp(db, { email: user.email, name: 'Again', password: 'correct horse battery' })).resolves.toBeTruthy();
  });

  it('leaves books someone else also owns, and only removes the person', async () => {
    const a = await person();
    const b = await person();
    const company = await createCompany(db, a.id, { name: 'Shared Co', postingPolicy: 'auto_all' });
    await importCsv(ownerCtx(a.id, company.id), { accountName: 'Checking', csv });
    const { token } = await createInvite(ownerCtx(a.id, company.id), { email: b.email, role: 'owner' });
    const proof = await startEmailVerification(db, b.id);
    await confirmEmail(db, proof!.token);
    await acceptInvite(db, b, token);

    expect((await accountDeletionPreview(db, a.id))[0]!.erased).toBe(false);
    const result = await deleteAccount(db, a.id);

    expect(result).toEqual({ erasedCompanies: [], leftCompanies: [company.id], storageKeys: [] });
    expect(await count(`select count(*) as n from journal_entries where company_id = $1`, [company.id])).toBeGreaterThan(0);
    expect(await count(`select count(*) as n from memberships where company_id = $1`, [company.id])).toBe(1);
    expect(await count(`select count(*) as n from audit_events where company_id = $1 and action = 'member.account_deleted'`, [company.id])).toBe(1);
  });

  it('keeps the ledger append-only for everyone else', async () => {
    const user = await person();
    const company = await createCompany(db, user.id, { name: 'Kept Co', postingPolicy: 'auto_all' });
    await importCsv(ownerCtx(user.id, company.id), { accountName: 'Checking', csv });
    await expect(db.query(`delete from journal_entries where company_id = $1`, [company.id])).rejects.toThrow(/append-only/);
    // naming another company's id does not open this one
    await expect(
      db.tx(async (tx) => {
        await tx.query(`select set_config('florin.erasing_company', $1, true)`, ['00000000-0000-0000-0000-000000000000']);
        await tx.query(`delete from companies where id = $1`, [company.id]);
      }),
    ).rejects.toThrow(/append-only/);
    expect(await count(`select count(*) as n from companies where id = $1`, [company.id])).toBe(1);
  });
});
