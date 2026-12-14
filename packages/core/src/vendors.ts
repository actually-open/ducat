import { audit } from './audit';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { vendorLogoUrl } from './files';
import { merchantLogo, siteHost, type MerchantLogo } from './merchants';

/**
 * Vendors' websites, found once each by a web search, so a business the built-in list does not know still shows
 * its logo. The search itself lives in the server (it needs a key); this is what is kept and who still needs one.
 */

/** How a vendor's name is kept: lowercased, its spaces squeezed. VENDOR_KEY_SQL must say the same in SQL. */
export function vendorKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** vendorKey, in SQL, of the column or expression given. */
export const vendorKeySql = (column: string): string => `lower(regexp_replace(btrim(${column}), '\\s+', ' ', 'g'))`;

/** Names that are a movement of money rather than a business: a search would find someone else's logo. */
const NOT_A_BUSINESS =
  /\b(transfer|xfer|deposit|withdrawal|atm|check|cheque|interest|dividend|refund|reversal|payroll|direct dep|online banking|mobile banking|ach|wire|book transfer)\b/i;

export interface VendorToFind {
  key: string;
  name: string;
}

/**
 * Vendors with no website kept yet, the most seen first: the merchants on a company's bank lines (or every
 * company's, without companyId), its vendors, and the banks it connected through Plaid.
 *
 * A vendor Ducat can already place (the bank sent its website, or it is on the built-in list) is kept on the way
 * with that website, and one that is plainly not a business is kept with none: neither is ever searched for.
 */
export async function vendorsToFind(db: Db, opts: { companyId?: string; limit?: number } = {}): Promise<VendorToFind[]> {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
  const company = opts.companyId ?? null;
  const rows = await db.query<{ name: string; description: string | null; raw: unknown; n: number }>(
    `with names as (
       select t.merchant_name as name, max(t.description) as description,
              (array_agg(jsonb_build_object('website', t.raw->'website', 'logo_url', t.raw->'logo_url', 'counterparties', t.raw->'counterparties')))[1] as raw,
              count(*) as n
         from source_transactions t
        where t.merchant_name is not null and btrim(t.merchant_name) <> '' and ($1::uuid is null or t.company_id = $1::uuid)
        group by t.merchant_name
       union all
       select c.name, null, null, 1 from contacts c where c.kind <> 'customer' and c.merged_into is null and ($1::uuid is null or c.company_id = $1::uuid)
       union all
       select c.display_name, null, null, 1 from connections c
        where c.provider = 'plaid' and c.status <> 'disconnected' and ($1::uuid is null or c.company_id = $1::uuid)
     )
     select name, description, raw, n from names
      where not exists (select 1 from vendor_sites v where v.name_key = ${vendorKeySql('names.name')})
      order by n desc
      limit $2`,
    [company, limit * 3],
  );

  const wanted: VendorToFind[] = [];
  const settled: { key: string; domain: string | null }[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const key = vendorKey(r.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const known = merchantLogo({ merchantName: r.name, description: r.description ?? '', raw: r.raw });
    if (known?.domain) settled.push({ key, domain: known.domain });
    else if (key.length < 3 || !/[a-z]/.test(key) || NOT_A_BUSINESS.test(key)) settled.push({ key, domain: null });
    else if (wanted.length < limit) wanted.push({ key, name: r.name.trim() });
  }
  for (const s of settled) await saveVendorSite(db, s.key, s.domain);
  return wanted;
}

/** Keep what a search found for a vendor: its website, or null for nothing. A vendor is searched for once. */
export async function saveVendorSite(db: Db, key: string, domain: string | null): Promise<void> {
  const host = domain ? siteHost(domain) : null;
  await db.query(
    `insert into vendor_sites (name_key, domain) values ($1, $2)
     on conflict (name_key) do update set domain = coalesce(excluded.domain, vendor_sites.domain), looked_up_at = now()`,
    [key, host],
  );
}

/** The websites kept for these vendor names, by vendorKey. */
export async function vendorSites(db: Db, names: string[]): Promise<Map<string, string>> {
  const keys = [...new Set(names.map(vendorKey).filter(Boolean))];
  if (keys.length === 0) return new Map();
  const rows = await db.query<{ name_key: string; domain: string }>(
    `select name_key, domain from vendor_sites where name_key = any($1::text[]) and domain is not null`,
    [keys],
  );
  return new Map(rows.map((r) => [r.name_key, r.domain]));
}

/** A vendor's logo: one Ducat knows, else the website a search found for it. */
export function vendorLogo(name: string, sites: Map<string, string>): MerchantLogo | null {
  const known = merchantLogo({ merchantName: name, description: '' });
  if (known) return known;
  const domain = sites.get(vendorKey(name));
  return domain ? { url: null, domain } : null;
}

export function uploadedVendorLogo(companyId: string, fileId: string | null): MerchantLogo | null {
  return fileId ? { url: vendorLogoUrl(companyId, fileId), domain: null } : null;
}

export interface Vendor {
  id: string;
  name: string;
  kind: 'vendor' | 'both';
  /** Entries that name it. */
  entryCount: number;
  /** What was spent with it: expense lines that name it, net of refunds, in minor units. */
  spent: number;
  /** The date of the latest entry that names it, or null. */
  lastDate: string | null;
  logo: MerchantLogo | null;
}

/** The businesses a company pays, with what it spent with each and its logo. */
export async function listVendors(ctx: Ctx): Promise<Vendor[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select c.id, c.name, c.kind, count(distinct l.entry_id) as entry_count,
            coalesce(sum(case when a.type in ('expense', 'cogs', 'other_expense') then l.debit - l.credit else 0 end), 0) as spent,
            max(e.entry_date) as last_date,
            v.domain, f.id as logo_file_id
       from contacts c
       left join contacts m on m.company_id = c.company_id and (m.id = c.id or m.merged_into = c.id)
       left join entry_lines l on l.company_id = c.company_id and l.contact_id = m.id
       left join accounts a on a.id = l.account_id
       left join journal_entries e on e.id = l.entry_id
       left join vendor_sites v on v.name_key = ${vendorKeySql('c.name')}
       left join files f on f.company_id = c.company_id and f.vendor_id = c.id
      where c.company_id = $1 and c.kind <> 'customer' and c.merged_into is null
      group by c.id, v.domain, f.id
      order by spent desc, c.name`,
    [ctx.companyId],
  );
  return rows.map((r) => {
    const sites = new Map<string, string>(r.domain ? [[vendorKey(r.name), r.domain]] : []);
    const last = r.last_date instanceof Date ? r.last_date.toISOString().slice(0, 10) : r.last_date ? String(r.last_date).slice(0, 10) : null;
    return {
      id: r.id,
      name: r.name,
      kind: r.kind,
      entryCount: Number(r.entry_count),
      spent: Number(r.spent),
      lastDate: last,
      logo: uploadedVendorLogo(ctx.companyId, r.logo_file_id) ?? vendorLogo(r.name, sites),
    };
  });
}

/**
 * Make several vendors one: every entry that names any of them counts for the one kept, and so does a later
 * transaction under any of their names. Posted lines are not rewritten; the others point at the one kept.
 */
export async function mergeVendors(ctx: Ctx, input: { keepId: string; mergeIds: string[] }): Promise<{ merged: number; removedLogoKeys?: string[] }> {
  requirePost(ctx);
  const mergeIds = [...new Set(input.mergeIds)].filter((id) => id !== input.keepId);
  if (mergeIds.length === 0) fail('validation', 'Choose at least two vendors to merge.');
  return ctx.db.tx(async (tx) => {
    const rows = await tx.query<{ id: string; name: string; kind: string; merged_into: string | null }>(
      `select id, name, kind, merged_into from contacts where company_id = $1 and id = any($2::uuid[]) for update`,
      [ctx.companyId, [input.keepId, ...mergeIds]],
    );
    const keep = rows.find((r) => r.id === input.keepId);
    const others = rows.filter((r) => r.id !== input.keepId);
    if (!keep || others.length !== mergeIds.length) fail('not_found', 'One of those vendors no longer exists.');
    if (rows.some((r) => r.merged_into)) fail('conflict', 'One of those vendors was already merged into another.');
    // Prefer the kept vendor's picture, then the most recent upload under any of the other names.
    const [logo, ...unused] = await tx.query<{ id: string; vendor_id: string; storage_key: string }>(
      `select id, vendor_id, storage_key from files where company_id = $1 and vendor_id = any($2::uuid[])
        order by (vendor_id = $3) desc, created_at desc, id`,
      [ctx.companyId, [keep.id, ...mergeIds], keep.id],
    );
    if (logo && logo.vendor_id !== keep.id) await tx.query(`update files set vendor_id = $2 where id = $1`, [logo.id, keep.id]);
    if (unused.length) await tx.query(`delete from files where id = any($1::uuid[])`, [unused.map((f) => f.id)]);
    // one that is also a customer keeps being one
    const kind = rows.every((r) => r.kind === keep.kind) ? keep.kind : 'both';
    if (kind !== keep.kind) await tx.query(`update contacts set kind = $2 where id = $1`, [keep.id, kind]);
    await tx.query(
      `update contacts set merged_into = $2
        where company_id = $1 and (id = any($3::uuid[]) or merged_into = any($3::uuid[]))`,
      [ctx.companyId, keep.id, mergeIds],
    );
    await audit(ctx, 'contact.merged', 'contact', keep.id, { name: keep.name, merged: others.map((r) => ({ id: r.id, name: r.name })) }, tx);
    return { merged: others.length, ...(unused.length ? { removedLogoKeys: unused.map((f) => f.storage_key) } : {}) };
  });
}
