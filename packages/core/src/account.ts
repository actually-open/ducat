import { audit } from './audit';
import type { Channel, Role } from './ctx';
import type { Db } from './db';

/** A company the person belongs to, and what deleting their account does to it. */
export interface AccountDeletionCompany {
  id: string;
  name: string;
  role: Role;
  /** True when they are its only owner: the company and all its books are deleted with the account. */
  erased: boolean;
}

/** What deleting this person's account would do, so they can be told before they confirm. */
export async function accountDeletionPreview(db: Db, userId: string): Promise<AccountDeletionCompany[]> {
  const rows = await db.query<{ id: string; name: string; role: Role; other_owners: number | string }>(
    `select c.id, c.name, m.role,
            (select count(*) from memberships o where o.company_id = c.id and o.role = 'owner' and o.user_id <> m.user_id) as other_owners
       from memberships m
       join companies c on c.id = m.company_id
      where m.user_id = $1
      order by c.name, c.id`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, role: r.role, erased: r.role === 'owner' && Number(r.other_owners) === 0 }));
}

export interface DeletedAccount {
  /** The companies deleted with the account. */
  erasedCompanies: string[];
  /** The companies the person was removed from, which others still own. */
  leftCompanies: string[];
  /** Where the deleted files were kept, for the caller to remove from storage once this has committed. */
  storageKeys: string[];
}

/**
 * Delete a person's account, as they asked from Settings.
 *
 * Every company they are the only owner of is deleted, with its books, connections, files and everything else
 * that hangs off it. From a company someone else also owns they are only removed, and the books stay with the
 * other owners. Their way in goes (sessions, tokens, passwords, passkeys, Google and Apple links, linked phones)
 * and the user row is kept only as an anonymous placeholder, so the audit trail of the companies that remain still
 * points at someone. Their email address is free to sign up with again.
 *
 * All in one transaction. The files' bytes are not in the database: the caller deletes `storageKeys` afterwards.
 */
export async function deleteAccount(db: Db, userId: string, channel: Channel = 'web'): Promise<DeletedAccount> {
  return db.tx(async (tx) => {
    const [user] = await tx.query<{ name: string }>(`select name from users where id = $1 for update`, [userId]);
    if (!user) return { erasedCompanies: [], leftCompanies: [], storageKeys: [] };

    // read under the lock on each membership, so a second owner added in the meantime is seen
    await tx.query(`select 1 from memberships where user_id = $1 for update`, [userId]);
    const companies = await accountDeletionPreview(tx, userId);
    const erased = companies.filter((c) => c.erased).map((c) => c.id);
    const left = companies.filter((c) => !c.erased).map((c) => c.id);

    const storageKeys = (
      await tx.query<{ storage_key: string }>(
        `select storage_key from files
          where company_id = any($1::uuid[])
             or (company_id is null and (uploaded_by = $2 or id = (select avatar_file_id from users where id = $2)))`,
        [erased, userId],
      )
    ).map((r) => r.storage_key);

    for (const companyId of erased) {
      // lets the cascade through the append-only ledger for this company alone, until the transaction ends
      await tx.query(`select set_config('florin.erasing_company', $1, true)`, [companyId]);
      // the ledger's references are checked as each table empties, so the tables that point at others go first;
      // the company's other tables then go with it by cascade
      for (const table of ['reconciliations', 'proposals', 'files', 'connections', 'entry_lines', 'journal_entries', 'contacts', 'accounts']) {
        await tx.query(`delete from ${table} where company_id = $1`, [companyId]);
      }
      await tx.query(`delete from companies where id = $1`, [companyId]);
    }
    await tx.query(`select set_config('florin.erasing_company', '', true)`);

    for (const companyId of left) {
      await tx.query(`delete from memberships where company_id = $1 and user_id = $2`, [companyId, userId]);
      await audit(
        { db: tx, companyId, actor: { kind: 'user', id: userId, label: user.name, channel }, userId, role: 'viewer', scopes: new Set() },
        'member.account_deleted',
        'user',
        userId,
      );
    }

    // their profile picture, and the receipts they added to books that stay, which now belong to those books
    await tx.query(`update users set avatar_file_id = null where id = $1`, [userId]);
    await tx.query(`delete from files where company_id is null and uploaded_by = $1`, [userId]);
    await tx.query(`update files set uploaded_by = null where uploaded_by = $1`, [userId]);

    for (const table of [
      'access_tokens',
      'oauth_codes',
      'user_identities',
      'auth_handoffs',
      'webauthn_credentials',
      'auth_steps',
      'recovery_codes',
      'email_verifications',
      'messaging_links',
      'memberships',
    ]) {
      await tx.query(`delete from ${table} where user_id = $1`, [userId]);
    }

    await tx.query(
      `update users
          set email = 'deleted-' || id || '@deleted.invalid', name = 'Deleted user', password_hash = null, email_verified_at = null
        where id = $1`,
      [userId],
    );

    return { erasedCompanies: erased, leftCompanies: left, storageKeys };
  });
}
