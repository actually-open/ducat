import { audit } from './audit';
import { type Ctx, fail, requirePost, requirePropose, requireRead } from './ctx';
import type { Db } from './db';

/**
 * Who owns which stored file. The bytes are in object storage (Cloudflare R2), put there and read back by the
 * server. Attachments and vendor logos belong to a company. A profile picture belongs to its person,
 * and anyone who shares a company with them may see it.
 */

export interface StoredFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  uploadedBy: string | null;
  createdAt: string;
}

/** What the server has put in storage, to be recorded. */
export interface PutFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  storageKey: string;
  /** Its data key, wrapped with the master key (filecrypt.ts). */
  wrappedKey: string;
}

/** Where a file's bytes are and how to open them. A null wrappedKey is a file stored before sealing began. */
export interface FileLocation {
  id: string;
  storageKey: string;
  contentType: string;
  wrappedKey: string | null;
}

const toFile = (r: Record<string, any>): StoredFile => ({
  id: r.id,
  name: r.name,
  contentType: r.content_type,
  size: Number(r.size),
  uploadedBy: r.uploaded_by_name ?? null,
  createdAt: new Date(r.created_at).toISOString(),
});

/** A file name that is safe as the last part of a storage key and in a download header. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize('NFKC')
    .replace(/[\\/\u0000-\u001f\u007f"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-120);
  return cleaned || 'file';
}

/** Where a transaction's attachment is kept in the bucket; the name is only a hint there, the real one is in the row. */
export const attachmentKey = (companyId: string, transactionId: string, fileId: string, name: string): string =>
  `companies/${companyId}/transactions/${transactionId}/${fileId}/${safeFileName(name).replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80) || 'file'}`;

/** Where a person's profile picture is kept in the bucket. */
export const avatarKey = (userId: string, fileId: string): string => `users/${userId}/avatar/${fileId}`;

/** The address the app shows a person's picture at; it changes with the picture, so it can be kept a long time. */
export const avatarUrl = (userId: string, fileId: string | null): string | null => (fileId ? `/api/users/${userId}/avatar?v=${fileId}` : null);

/** A new file id gives each replacement its own address, even if the name is unchanged. */
export const vendorLogoKey = (companyId: string, fileId: string): string => `companies/${companyId}/vendor-logos/${fileId}`;
export const vendorLogoUrl = (companyId: string, fileId: string): string => `/api/c/${companyId}/vendor-logos/${fileId}`;

/** Check before uploading, then lock the vendor when saving so replacements and merges cannot race. */
export async function requireEditableVendor(ctx: Ctx, vendorId: string, tx?: Db): Promise<void> {
  requirePost(ctx);
  const [vendor] = await (tx ?? ctx.db).query(
    `select 1 from contacts where company_id = $1 and id = $2 and kind <> 'customer' and merged_into is null${tx ? ' for update' : ''}`,
    [ctx.companyId, vendorId],
  );
  if (!vendor) fail('not_found', 'No such vendor.');
}

/** Replace or clear a vendor's logo. The caller removes the old bytes after commit. */
export async function setVendorLogo(ctx: Ctx, vendorId: string, file: PutFile | null): Promise<string | null> {
  return ctx.db.tx(async (tx) => {
    await requireEditableVendor(ctx, vendorId, tx);
    const [old] = await tx.query<{ id: string; storage_key: string }>(
      `delete from files where company_id = $1 and vendor_id = $2 and purpose = 'vendor_logo' returning id, storage_key`,
      [ctx.companyId, vendorId],
    );
    if (file) {
      await tx.query(
        `insert into files (id, company_id, vendor_id, purpose, name, content_type, size, storage_key, uploaded_by, wrapped_key)
         values ($1, $2, $3, 'vendor_logo', $4, $5, $6, $7, $8, $9)`,
        [file.id, ctx.companyId, vendorId, safeFileName(file.name), file.contentType, file.size, file.storageKey, ctx.userId ?? null, file.wrappedKey],
      );
    }
    if (file || old) await audit(ctx, 'contact.logo_changed', 'contact', vendorId, { fileId: file?.id ?? null, previous: old?.id ?? null }, tx);
    return old?.storage_key ?? null;
  });
}

export async function getVendorLogo(ctx: Ctx, fileId: string): Promise<FileLocation> {
  requireRead(ctx);
  const [row] = await ctx.db.query<FileLocation>(
    `select id, storage_key as "storageKey", content_type as "contentType", wrapped_key as "wrappedKey"
       from files where company_id = $1 and id = $2 and purpose = 'vendor_logo'`,
    [ctx.companyId, fileId],
  );
  if (!row) fail('not_found', 'No such vendor logo.');
  return row;
}

async function ownTransaction(ctx: Ctx, transactionId: string): Promise<void> {
  const [row] = await ctx.db.query(`select 1 from source_transactions where company_id = $1 and id = $2`, [ctx.companyId, transactionId]);
  if (!row) fail('not_found', 'No such transaction.');
}

/** Record a file the server has put in storage as attached to a transaction. */
export async function addAttachment(ctx: Ctx, transactionId: string, file: PutFile): Promise<StoredFile> {
  requirePropose(ctx);
  await ownTransaction(ctx, transactionId);
  const [row] = await ctx.db.query<Record<string, any>>(
    `insert into files (id, company_id, transaction_id, purpose, name, content_type, size, storage_key, uploaded_by, wrapped_key)
     values ($1, $2, $3, 'attachment', $4, $5, $6, $7, $8, $9) returning *`,
    [file.id, ctx.companyId, transactionId, safeFileName(file.name), file.contentType, file.size, file.storageKey, ctx.userId ?? null, file.wrappedKey],
  );
  await audit(ctx, 'file.attached', 'source_transaction', transactionId, { fileId: file.id, name: safeFileName(file.name) });
  return toFile({ ...row!, uploaded_by_name: null });
}

/** A transaction's attachments, oldest first. */
export async function listAttachments(ctx: Ctx, transactionId: string): Promise<StoredFile[]> {
  requireRead(ctx);
  await ownTransaction(ctx, transactionId);
  const rows = await ctx.db.query<Record<string, any>>(
    `select f.*, u.name as uploaded_by_name from files f left join users u on u.id = f.uploaded_by
      where f.company_id = $1 and f.transaction_id = $2 and f.purpose = 'attachment'
      order by f.created_at, f.id`,
    [ctx.companyId, transactionId],
  );
  return rows.map(toFile);
}

/** One attachment and where its bytes are, for reading it back. */
export async function getAttachment(ctx: Ctx, fileId: string): Promise<StoredFile & FileLocation> {
  requireRead(ctx);
  const [row] = await ctx.db.query<Record<string, any>>(
    `select * from files where company_id = $1 and id = $2 and purpose = 'attachment'`,
    [ctx.companyId, fileId],
  );
  if (!row) fail('not_found', 'No such file.');
  return { ...toFile(row!), storageKey: row!.storage_key, wrappedKey: row!.wrapped_key ?? null };
}

/** Take an attachment off; returns where its bytes were, for the caller to delete. */
export async function removeAttachment(ctx: Ctx, fileId: string): Promise<string> {
  requirePropose(ctx);
  const [row] = await ctx.db.query<Record<string, any>>(
    `delete from files where company_id = $1 and id = $2 and purpose = 'attachment' returning storage_key, transaction_id, name`,
    [ctx.companyId, fileId],
  );
  if (!row) fail('not_found', 'No such file.');
  await audit(ctx, 'file.removed', 'source_transaction', row!.transaction_id, { fileId, name: row!.name });
  return row!.storage_key;
}

/** A person's new profile picture; returns where the old one was, for the caller to delete. */
export async function setAvatar(db: Db, userId: string, file: PutFile): Promise<{ avatarUrl: string; replaced: string | null }> {
  return db.tx(async (tx) => {
    const [old] = await tx.query<{ storage_key: string | null; id: string | null }>(
      `select f.storage_key, f.id from users u left join files f on f.id = u.avatar_file_id where u.id = $1`,
      [userId],
    );
    await tx.query(
      `insert into files (id, purpose, name, content_type, size, storage_key, uploaded_by, wrapped_key) values ($1, 'avatar', $2, $3, $4, $5, $6, $7)`,
      [file.id, safeFileName(file.name), file.contentType, file.size, file.storageKey, userId, file.wrappedKey],
    );
    await tx.query(`update users set avatar_file_id = $2 where id = $1`, [userId, file.id]);
    if (old?.id) await tx.query(`delete from files where id = $1`, [old.id]);
    return { avatarUrl: avatarUrl(userId, file.id)!, replaced: old?.storage_key ?? null };
  });
}

/** Take a person's picture off; returns where it was, for the caller to delete. */
export async function clearAvatar(db: Db, userId: string): Promise<string | null> {
  return db.tx(async (tx) => {
    const [old] = await tx.query<{ id: string; storage_key: string }>(
      `select f.id, f.storage_key from users u join files f on f.id = u.avatar_file_id where u.id = $1`,
      [userId],
    );
    await tx.query(`update users set avatar_file_id = null where id = $1`, [userId]);
    if (old) await tx.query(`delete from files where id = $1`, [old.id]);
    return old?.storage_key ?? null;
  });
}

/** The address of a person's picture, or null when they have none. */
export async function avatarOf(db: Db, userId: string): Promise<string | null> {
  const [row] = await db.query<{ avatar_file_id: string | null }>(`select avatar_file_id from users where id = $1`, [userId]);
  return avatarUrl(userId, row?.avatar_file_id ?? null);
}

/**
 * Where a person's picture is, for someone looking at it: themselves, or anyone in a company with them.
 * Null when there is none or the viewer may not see it.
 */
export async function avatarForViewer(db: Db, viewerId: string, userId: string): Promise<FileLocation | null> {
  const [row] = await db.query<{ id: string; storage_key: string; content_type: string; wrapped_key: string | null }>(
    `select f.id, f.storage_key, f.content_type, f.wrapped_key from users u join files f on f.id = u.avatar_file_id
      where u.id = $2
        and ($1 = $2 or exists (
          select 1 from memberships a join memberships b on a.company_id = b.company_id where a.user_id = $1 and b.user_id = $2))`,
    [viewerId, userId],
  );
  return row ? { id: row.id, storageKey: row.storage_key, contentType: row.content_type, wrappedKey: row.wrapped_key } : null;
}
