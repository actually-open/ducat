import { audit } from './audit';
import { getCompany } from './auth';
import { cronOnScheduleTick, nextCronRun, validateCron } from './cron';
import { type Ctx, fail, requirePropose, requireRead } from './ctx';
import type { Db } from './db';
import { isTimeZone } from './messaging';

export type ScheduleChannel = 'auto' | 'imessage' | 'telegram' | 'none';
export const SCHEDULE_CHANNELS: ScheduleChannel[] = ['auto', 'imessage', 'telegram', 'none'];

export interface Schedule {
  id: string;
  companyId: string;
  userId: string | null;
  name: string;
  prompt: string;
  cron: string;
  timeZone: string;
  channel: ScheduleChannel;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: 'ok' | 'error' | null;
  lastResult: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleRun {
  id: string;
  scheduleId: string;
  companyId: string;
  scheduledFor: string;
  startedAt: string;
  finishedAt: string | null;
  status: 'running' | 'ok' | 'error';
  output: string | null;
  deliveredVia: string | null;
  error: string | null;
}

const MAX_SCHEDULES_PER_COMPANY = 50;

const toSchedule = (r: Record<string, any>): Schedule => ({
  id: r.id,
  companyId: r.company_id,
  userId: r.user_id ?? null,
  name: r.name,
  prompt: r.prompt,
  cron: r.cron,
  timeZone: r.time_zone,
  channel: r.channel,
  enabled: r.enabled === true,
  nextRunAt: r.next_run_at ? new Date(r.next_run_at).toISOString() : null,
  lastRunAt: r.last_run_at ? new Date(r.last_run_at).toISOString() : null,
  lastStatus: r.last_status ?? null,
  lastResult: r.last_result ?? null,
  lastError: r.last_error ?? null,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
});

const toRun = (r: Record<string, any>): ScheduleRun => ({
  id: r.id,
  scheduleId: r.schedule_id,
  companyId: r.company_id,
  scheduledFor: new Date(r.scheduled_for).toISOString(),
  startedAt: new Date(r.started_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
  status: r.status,
  output: r.output ?? null,
  deliveredVia: r.delivered_via ?? null,
  error: r.error ?? null,
});

/**
 * `onTick` holds a newly given expression to the quarter hours the dispatcher runs on; a schedule saved before
 * that rule keeps its expression and runs at the first quarter hour after each of its times.
 */
function checkedCron(expression: string, timeZone: string, now: Date, onTick: boolean): { cron: string; nextRunAt: Date } {
  let normalized: string;
  try {
    normalized = validateCron(expression);
  } catch (err) {
    fail('validation', (err as Error).message);
  }
  if (onTick && !cronOnScheduleTick(normalized)) {
    fail(
      'validation',
      'Schedules run on the quarter hour: the minute field must only use 0, 15, 30 or 45 (e.g. "0 9 * * 1", "30 17 * * *" or "*/15 * * * *").',
    );
  }
  const next = nextCronRun(normalized, timeZone, now);
  if (!next) fail('validation', `Cron expression "${expression}" never matches a calendar date.`);
  return { cron: normalized, nextRunAt: next };
}

export async function listSchedules(ctx: Ctx): Promise<Schedule[]> {
  requireRead(ctx);
  const rows = await ctx.db.query<Record<string, any>>(
    `select * from schedules where company_id = $1 order by created_at desc`,
    [ctx.companyId],
  );
  return rows.map(toSchedule);
}

export async function getSchedule(ctx: Ctx, id: string): Promise<Schedule> {
  requireRead(ctx);
  const [row] = await ctx.db.query<Record<string, any>>(
    `select * from schedules where company_id = $1 and id = $2`,
    [ctx.companyId, id],
  );
  if (!row) fail('not_found', 'Schedule not found.');
  return toSchedule(row);
}

export interface CreateScheduleInput {
  name: string;
  prompt: string;
  cron: string;
  timeZone?: string | null;
  channel?: ScheduleChannel;
  enabled?: boolean;
}

export async function createSchedule(ctx: Ctx, input: CreateScheduleInput, now = new Date()): Promise<Schedule> {
  requirePropose(ctx);
  const name = input.name.trim();
  const prompt = input.prompt.trim();
  if (!name) fail('validation', 'Schedule name is required.');
  if (name.length > 120) fail('validation', 'Schedule name must be 120 characters or fewer.');
  if (!prompt) fail('validation', 'Schedule prompt is required.');
  if (prompt.length > 4000) fail('validation', 'Schedule prompt must be 4000 characters or fewer.');

  const company = await getCompany(ctx);
  const timeZone = input.timeZone?.trim() || company.timeZone || 'UTC';
  if (!isTimeZone(timeZone)) fail('validation', `Unknown time zone "${timeZone}".`);

  const channel: ScheduleChannel = input.channel ?? 'auto';
  if (!SCHEDULE_CHANNELS.includes(channel)) fail('validation', `Unknown delivery channel "${channel}".`);

  const enabled = input.enabled ?? true;
  const { cron, nextRunAt } = checkedCron(input.cron, timeZone, now, true);

  const row = await ctx.db.tx(async (tx) => {
    await tx.query(`select id from companies where id = $1 for update`, [ctx.companyId]);
    const [countRow] = await tx.query<{ count: string }>(
      `select count(*)::text as count from schedules where company_id = $1`,
      [ctx.companyId],
    );
    if (Number(countRow?.count ?? 0) >= MAX_SCHEDULES_PER_COMPANY) {
      fail('validation', `A company can have at most ${MAX_SCHEDULES_PER_COMPANY} schedules.`);
    }

    const [inserted] = await tx.query<Record<string, any>>(
      `insert into schedules (company_id, user_id, name, prompt, cron, time_zone, channel, enabled, next_run_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [ctx.companyId, ctx.userId ?? null, name, prompt, cron, timeZone, channel, enabled, enabled ? nextRunAt.toISOString() : null],
    );
    await audit(ctx, 'schedule.created', 'schedule', inserted!.id, { name, cron, timeZone, channel }, tx);
    return inserted!;
  });
  return toSchedule(row);
}

export interface UpdateScheduleInput {
  name?: string;
  prompt?: string;
  cron?: string;
  timeZone?: string;
  channel?: ScheduleChannel;
  enabled?: boolean;
}

export async function updateSchedule(ctx: Ctx, id: string, patch: UpdateScheduleInput, now = new Date()): Promise<Schedule> {
  requirePropose(ctx);
  const current = await getSchedule(ctx, id);
  const name = patch.name === undefined ? current.name : patch.name.trim();
  const prompt = patch.prompt === undefined ? current.prompt : patch.prompt.trim();
  if (!name) fail('validation', 'Schedule name is required.');
  if (name.length > 120) fail('validation', 'Schedule name must be 120 characters or fewer.');
  if (!prompt) fail('validation', 'Schedule prompt is required.');
  if (prompt.length > 4000) fail('validation', 'Schedule prompt must be 4000 characters or fewer.');

  const timeZone = patch.timeZone === undefined ? current.timeZone : patch.timeZone.trim();
  if (!isTimeZone(timeZone)) fail('validation', `Unknown time zone "${timeZone}".`);

  const channel = patch.channel ?? current.channel;
  if (!SCHEDULE_CHANNELS.includes(channel)) fail('validation', `Unknown delivery channel "${channel}".`);

  const enabled = patch.enabled ?? current.enabled;
  const cronChanged = patch.cron !== undefined || patch.timeZone !== undefined || (enabled && !current.enabled);
  const { cron, nextRunAt } = checkedCron(patch.cron ?? current.cron, timeZone, now, patch.cron !== undefined && patch.cron.trim() !== current.cron);
  const nextAt = !enabled ? null : cronChanged || !current.nextRunAt ? nextRunAt.toISOString() : current.nextRunAt;

  const [row] = await ctx.db.query<Record<string, any>>(
    `update schedules
        set name = $3,
            prompt = $4,
            cron = $5,
            time_zone = $6,
            channel = $7,
            enabled = $8,
            next_run_at = $9,
            updated_at = now()
      where company_id = $1 and id = $2
      returning *`,
    [ctx.companyId, id, name, prompt, cron, timeZone, channel, enabled, nextAt],
  );
  if (!row) fail('not_found', 'Schedule not found.');
  await audit(ctx, 'schedule.updated', 'schedule', id, { name, cron, timeZone, channel, enabled });
  return toSchedule(row);
}

export async function deleteSchedule(ctx: Ctx, id: string): Promise<void> {
  requirePropose(ctx);
  const rows = await ctx.db.query<{ id: string }>(
    `delete from schedules where company_id = $1 and id = $2 returning id`,
    [ctx.companyId, id],
  );
  if (!rows.length) fail('not_found', 'Schedule not found.');
  await audit(ctx, 'schedule.deleted', 'schedule', id);
}

export async function listScheduleRuns(ctx: Ctx, scheduleId: string, limit = 20): Promise<ScheduleRun[]> {
  requireRead(ctx);
  await getSchedule(ctx, scheduleId);
  const rows = await ctx.db.query<Record<string, any>>(
    `select * from schedule_runs where company_id = $1 and schedule_id = $2 order by started_at desc limit $3`,
    [ctx.companyId, scheduleId, Math.max(1, Math.min(limit, 100))],
  );
  return rows.map(toRun);
}

/** Schedules whose next_run_at is due as of `now`, across all companies. */
export async function dueSchedules(db: Db, now = new Date(), limit = 50): Promise<Schedule[]> {
  const rows = await db.query<Record<string, any>>(
    `select * from schedules
      where enabled and next_run_at is not null and next_run_at <= $1
      order by next_run_at asc
      limit $2`,
    [now.toISOString(), limit],
  );
  return rows.map(toSchedule);
}

/**
 * Atomically claim one due tick of a schedule and advance its `next_run_at` strictly past `now`.
 * Returns the created run row, or null if another worker already claimed this tick.
 */
export async function claimScheduleRun(db: Db, scheduleId: string, now = new Date()): Promise<{ schedule: Schedule; run: ScheduleRun } | null> {
  return db.tx(async (tx) => {
    const [row] = await tx.query<Record<string, any>>(
      `select * from schedules where id = $1 for update`,
      [scheduleId],
    );
    if (!row || !row.enabled || !row.next_run_at) return null;
    const scheduledFor = new Date(row.next_run_at);
    if (scheduledFor > now) return null;

    const after = new Date(Math.max(now.getTime(), scheduledFor.getTime()));
    const next = nextCronRun(row.cron, row.time_zone, after);

    await tx.query(
      `update schedules set next_run_at = $2, updated_at = now() where id = $1`,
      [scheduleId, next ? next.toISOString() : null],
    );

    const [runRow] = await tx.query<Record<string, any>>(
      `insert into schedule_runs (schedule_id, company_id, scheduled_for, status)
       values ($1, $2, $3, 'running')
       on conflict (schedule_id, scheduled_for) do nothing
       returning *`,
      [scheduleId, row.company_id, scheduledFor.toISOString()],
    );
    if (!runRow) return null;
    return {
      schedule: toSchedule({ ...row, next_run_at: next ? next.toISOString() : null }),
      run: toRun(runRow),
    };
  });
}

export async function finishScheduleRun(
  db: Db,
  runId: string,
  scheduleId: string,
  result:
    | { status: 'ok'; output: string; deliveredVia?: string | null }
    | { status: 'error'; error: string; output?: string | null },
): Promise<void> {
  await db.tx(async (tx) => {
    if (result.status === 'ok') {
      await tx.query(
        `update schedule_runs
            set status = 'ok', output = $2, delivered_via = $3, finished_at = now()
          where id = $1`,
        [runId, result.output, result.deliveredVia ?? null],
      );
      await tx.query(
        `update schedules
            set last_run_at = now(), last_status = 'ok', last_result = $2, last_error = null, updated_at = now()
          where id = $1`,
        [scheduleId, result.output.slice(0, 4000)],
      );
    } else {
      const savedOutput = result.output ?? null;
      await tx.query(
        `update schedule_runs
            set status = 'error', error = $2, output = coalesce($3, output), finished_at = now()
          where id = $1`,
        [runId, result.error.slice(0, 2000), savedOutput],
      );
      await tx.query(
        `update schedules
            set last_run_at = now(),
                last_status = 'error',
                last_result = coalesce($3, last_result),
                last_error = $2,
                updated_at = now()
          where id = $1`,
        [scheduleId, result.error.slice(0, 2000), savedOutput ? savedOutput.slice(0, 4000) : null],
      );
    }
  });
}

export async function getScheduleById(db: Db, id: string): Promise<Schedule | null> {
  const [row] = await db.query<Record<string, any>>(`select * from schedules where id = $1`, [id]);
  return row ? toSchedule(row) : null;
}
