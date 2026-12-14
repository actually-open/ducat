import { audit } from './audit';
import { type Ctx, fail, requireHumanAdmin, requireRead } from './ctx';
import { pgError, type Db } from './db';

/**
 * Classes and departments: extra ways to slice income and expenses, for a company with locations, product lines
 * or teams. A company has none until someone adds one, and until then nothing about them shows anywhere.
 */
export type TrackingKind = 'class' | 'department';

export interface TrackingCategory {
  id: string;
  kind: TrackingKind;
  name: string;
  isActive: boolean;
  /** Entry lines carrying it. One in use can be retired but not removed. */
  lineCount: number;
}

export const TRACKING_KINDS: TrackingKind[] = ['class', 'department'];
const LABEL: Record<TrackingKind, string> = { class: 'class', department: 'department' };

export async function listTrackingCategories(ctx: Ctx, opts: { includeInactive?: boolean } = {}): Promise<TrackingCategory[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select t.*,
            (select count(*) from entry_lines l
              where l.company_id = t.company_id and (l.class_id = t.id or l.department_id = t.id))::int as line_count
       from tracking_categories t
      where t.company_id = $1 and ($2 or t.is_active)
      order by t.kind, lower(t.name)`,
    [ctx.companyId, !!opts.includeInactive],
  );
  return rows.map((r) => ({ id: r.id, kind: r.kind, name: r.name, isActive: r.is_active, lineCount: Number(r.line_count) }));
}

function cleanName(name: string): string {
  const clean = name?.replace(/\s+/g, ' ').trim();
  if (!clean) fail('validation', 'Give it a name.');
  if (clean.length > 80) fail('validation', 'Keep the name to 80 characters.');
  return clean;
}

function duplicate(err: unknown, kind: TrackingKind, name: string): never {
  if (pgError(err).code === '23505') fail('conflict', `There is already a ${LABEL[kind]} named “${name}”.`);
  throw err;
}

export async function createTrackingCategory(ctx: Ctx, input: { kind: TrackingKind; name: string }): Promise<TrackingCategory> {
  requireHumanAdmin(ctx);
  if (!TRACKING_KINDS.includes(input.kind)) fail('validation', 'kind is class or department.');
  const name = cleanName(input.name);
  const [row] = await ctx.db
    .query<{ id: string }>(`insert into tracking_categories (company_id, kind, name) values ($1, $2, $3) returning id`, [
      ctx.companyId,
      input.kind,
      name,
    ])
    .catch((err) => duplicate(err, input.kind, name));
  await audit(ctx, 'tracking.created', input.kind, row!.id, { name });
  return { id: row!.id, kind: input.kind, name, isActive: true, lineCount: 0 };
}

/** Rename it, or retire it: a retired one stays on the lines it was posted to, and is offered no more. */
export async function updateTrackingCategory(ctx: Ctx, id: string, patch: { name?: string; isActive?: boolean }): Promise<TrackingCategory> {
  requireHumanAdmin(ctx);
  const current = (await listTrackingCategories(ctx, { includeInactive: true })).find((t) => t.id === id);
  if (!current) fail('not_found', 'No such class or department.');
  const name = patch.name === undefined ? current!.name : cleanName(patch.name);
  const isActive = patch.isActive ?? current!.isActive;
  await ctx.db
    .query(`update tracking_categories set name = $3, is_active = $4 where company_id = $1 and id = $2`, [ctx.companyId, id, name, isActive])
    .catch((err) => duplicate(err, current!.kind, name));
  await audit(ctx, 'tracking.updated', current!.kind, id, { from: current!.name, name, isActive });
  return { ...current!, name, isActive };
}

/** Remove one nothing was ever posted to. */
export async function deleteTrackingCategory(ctx: Ctx, id: string): Promise<void> {
  requireHumanAdmin(ctx);
  const current = (await listTrackingCategories(ctx, { includeInactive: true })).find((t) => t.id === id);
  if (!current) fail('not_found', 'No such class or department.');
  if (current!.lineCount > 0) fail('conflict', `“${current!.name}” is on posted entries, so it stays. Retire it instead.`);
  await ctx.db.query(`delete from tracking_categories where company_id = $1 and id = $2`, [ctx.companyId, id]);
  await audit(ctx, 'tracking.deleted', current!.kind, id, { name: current!.name });
}

/**
 * Check the classes and departments named on lines about to be posted: each must be this company's, of the right
 * kind, and still in use. A retired one is refused only when it is newly chosen, so a reversal can still carry it.
 */
export async function assertTracking(
  ctx: Pick<Ctx, 'companyId'>,
  db: Db,
  lines: { classId?: string | null; departmentId?: string | null }[],
  opts: { allowRetired?: boolean } = {},
): Promise<void> {
  const wanted = new Map<string, TrackingKind>();
  for (const l of lines) {
    if (l.classId) wanted.set(l.classId, 'class');
    if (l.departmentId) {
      if (wanted.get(l.departmentId) === 'class') fail('validation', 'The same id cannot be both a class and a department.');
      wanted.set(l.departmentId, 'department');
    }
  }
  if (wanted.size === 0) return;
  const rows = await db.query<{ id: string; kind: TrackingKind; name: string; is_active: boolean }>(
    `select id, kind, name, is_active from tracking_categories where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, [...wanted.keys()]],
  );
  for (const [id, kind] of wanted) {
    const row = rows.find((r) => r.id === id);
    if (!row) fail('validation', `Unknown ${LABEL[kind]} id ${id}.`);
    if (row!.kind !== kind) fail('validation', `“${row!.name}” is a ${LABEL[row!.kind]}, not a ${LABEL[kind]}.`);
    if (!row!.is_active && !opts.allowRetired) fail('validation', `The ${LABEL[kind]} “${row!.name}” is retired.`);
  }
}
