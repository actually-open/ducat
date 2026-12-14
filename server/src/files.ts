import { randomUUID } from 'node:crypto';
import * as core from '@florin/core';
import express, { type Request, type Response } from 'express';
import { contentDisposition, type FileStore, sniff } from './storage';

/**
 * Uploads and downloads, shared by attachments, vendor logos and profile pictures. A file arrives as the request body with
 * its own content type and its name in X-File-Name; what it is is read from its first bytes, not taken from
 * the browser's word for it.
 */

export const MAX_ATTACHMENT = 20 * 1024 * 1024;
export const MAX_AVATAR = 5 * 1024 * 1024;

/** The raw body, up to `limit` bytes, whatever its type says. */
export const rawBody = (limit: number) => express.raw({ type: () => true, limit });

/** What can be attached to a transaction: pictures and PDFs by their bytes; plain text and CSV by their name. */
const TEXT_KINDS: Record<string, string> = { csv: 'text/csv', txt: 'text/plain' };
export const AVATAR_KINDS = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export function noStore(): never {
  core.fail('unavailable', 'File storage is not set up on this server. Whoever runs it adds the R2 settings (see .env.example).');
}

/** The file in a request: its bytes, the name it was sent with, and what it really is. */
export function incoming(req: Request, allowed: (kind: string) => boolean, what: string): IncomingFile {
  const bytes = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : new Uint8Array();
  let name = 'file';
  try {
    name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'));
  } catch {
    name = String(req.headers['x-file-name'] ?? 'file');
  }
  return fileOf(bytes, name, allowed, what);
}

type IncomingFile = { id: string; bytes: Uint8Array; name: string; contentType: string };

/** A file from its bytes and the name it came with; what it is is read from the bytes. */
export function fileOf(bytes: Uint8Array, rawName: string, allowed: (kind: string) => boolean, what: string): IncomingFile {
  if (bytes.byteLength === 0) core.fail('validation', 'The file is empty.');
  const name = core.safeFileName(rawName);
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  const kind = sniff(bytes) ?? TEXT_KINDS[extension] ?? null;
  if (!kind || !allowed(kind)) core.fail('validation', `That kind of file cannot be ${what}.`);
  return { id: randomUUID(), bytes, name, contentType: kind };
}

/**
 * Attach a file to a transaction: sealed, put in storage, then recorded. If recording fails the stored bytes
 * are taken back out. Used by uploads from the apps and by the attach_file tool.
 */
export async function attachToTransaction(store: FileStore, ctx: core.Ctx, transactionId: string, file: IncomingFile): Promise<core.StoredFile> {
  const storageKey = core.attachmentKey(ctx.companyId, transactionId, file.id, file.name);
  return storeAndRecord(store, storageKey, file, (stored) => core.addAttachment(ctx, transactionId, stored));
}

/** Keep only sealed bytes in storage. If the database write fails, discard the new object. */
export async function storeAndRecord<T>(
  store: FileStore,
  storageKey: string,
  { id, bytes, name, contentType }: IncomingFile,
  record: (file: core.PutFile) => Promise<T>,
): Promise<T> {
  const sealed = await core.sealFile(id, bytes);
  await store.put(storageKey, sealed.body, 'application/octet-stream');
  try {
    return await record({ id, name, contentType, size: bytes.byteLength, storageKey, wrappedKey: sealed.wrappedKey });
  } catch (err) {
    await store.delete(storageKey).catch(() => undefined);
    throw err;
  }
}

/** Read a stored file back, open it, and send it. */
export async function sendStored(
  res: Response,
  store: FileStore,
  file: core.FileLocation & { name?: string },
  opts: { inline: boolean },
): Promise<void> {
  const stored = await store.read(file.storageKey);
  if (!stored) core.fail('not_found', 'The file is missing from storage.');
  const bytes = file.wrappedKey ? await core.openFile(file.id, stored!, file.wrappedKey) : stored!;
  res.setHeader('content-type', file.contentType);
  res.setHeader('x-content-type-options', 'nosniff');
  // shown on this origin, so nothing in it may run: a sandbox and no inline display of anything but pictures and PDFs
  res.setHeader('content-security-policy', "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'");
  if (!opts.inline && file.name) res.setHeader('content-disposition', contentDisposition(false, file.name));
  res.end(Buffer.from(bytes));
}

/** Pictures and PDFs open in the browser; anything else is saved. */
export const opensInline = (contentType: string): boolean => contentType.startsWith('image/') || contentType === 'application/pdf';
