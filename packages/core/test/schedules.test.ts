import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_SCOPES,
  claimScheduleRun,
  connect,
  createCompany,
  createSchedule,
  type Ctx,
  type Db,
  deleteSchedule,
  dueSchedules,
  finishScheduleRun,
  getCompany,
  listScheduleRuns,
  listSchedules,
  migrate,
  nextCronRun,
  parseCron,
  signUp,
  TOOLS,
  updateCompany,
  updateSchedule,
} from '../src';

let db: Db;
let ctx: Ctx;

beforeAll(async () => {
  db = await connect({ databaseUrl: process.env.TEST_DATABASE_URL });
  await migrate(db);
  const user = await signUp(db, { email: 'sched@example.com', name: 'Sched User', password: 'correct horse battery' });
  const company = await createCompany(db, user.id, { name: 'Sched Co' });
  ctx = {
    db,
    companyId: company.id,
    actor: { kind: 'user', id: user.id, label: user.name, channel: 'web' },
    role: 'owner',
    scopes: new Set(ALL_SCOPES),
  };
});

afterAll(async () => {
  await db.close();
});

describe('cron parser & nextCronRun', () => {
  it('parses standard expressions, steps, ranges, names, and macros', () => {
    expect(parseCron('*/15 9-17 * * MON-FRI').minutes.has(30)).toBe(true);
    expect(parseCron('@daily').hours.has(0)).toBe(true);
    expect(parseCron('@weekly').daysOfWeek.has(0)).toBe(true);
    expect(parseCron('@monthly').daysOfMonth.has(1)).toBe(true);
    expect(() => parseCron('not a cron')).toThrow();
    expect(() => parseCron('60 * * * *')).toThrow();
  });

  it('computes next run in a specific IANA timezone', () => {
    // 2026-01-05 is a Monday; America/Los_Angeles is UTC-8 in January.
    // 9:00 AM PST on 2026-01-05 is 17:00 UTC.
    const from = new Date('2026-01-05T16:30:00.000Z');
    const next = nextCronRun('0 9 * * 1', 'America/Los_Angeles', from);
    expect(next?.toISOString()).toBe('2026-01-05T17:00:00.000Z');
  });

  it('respects DST offset change in America/Los_Angeles', () => {
    // 2026-03-08 is US spring-forward day (PST UTC-8 -> PDT UTC-7 at 2am local).
    // 9:00 AM PDT on 2026-03-08 is 16:00 UTC.
    const from = new Date('2026-03-08T08:00:00.000Z');
    const next = nextCronRun('0 9 * * *', 'America/Los_Angeles', from);
    expect(next?.toISOString()).toBe('2026-03-08T16:00:00.000Z');
  });

  it('does not skip midnight across a DST spring-forward day', () => {
    // Europe/London springs forward on 2024-03-31; midnight 2024-04-01 BST is 2024-03-31T23:00:00Z.
    const from = new Date('2024-03-31T00:00:00.000Z');
    const next = nextCronRun('0 0 1 4 *', 'Europe/London', from);
    expect(next?.toISOString()).toBe('2024-03-31T23:00:00.000Z');
  });

  it('handles weekday 7 and stepped wrap-around ranges properly', () => {
    expect([...parseCron('0 0 * * 0-7').daysOfWeek].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect([...parseCron('0 0 * * 5-7').daysOfWeek].sort()).toEqual([0, 5, 6]);
    // FRI(5)-MON(1)/2 => FRI(5), SUN(0) (not SAT/MON)
    expect([...parseCron('0 0 * * FRI-MON/2').daysOfWeek].sort()).toEqual([0, 5]);
  });
});

describe('company timezone & schedules', () => {
  it('validates and persists company timeZone', async () => {
    expect((await getCompany(ctx)).timeZone).toBeNull();
    await expect(updateCompany(ctx, { timeZone: 'Not/A_Zone' })).rejects.toThrow(/time zone/i);

    await updateCompany(ctx, { timeZone: 'America/Los_Angeles' });
    expect((await getCompany(ctx)).timeZone).toBe('America/Los_Angeles');

    await updateCompany(ctx, { timeZone: null });
    expect((await getCompany(ctx)).timeZone).toBeNull();

    await updateCompany(ctx, { timeZone: 'America/New_York' });
    expect((await getCompany(ctx)).timeZone).toBe('America/New_York');
  });

  it('creates, updates, claims idempotently, finishes, and deletes schedules', async () => {
    const created = await createSchedule(ctx, {
      name: 'Morning cash check',
      prompt: 'Summarize our cash balances.',
      cron: '0 9 * * 1-5',
      channel: 'auto',
    });
    // Defaults to company timezone
    expect(created.timeZone).toBe('America/New_York');
    expect(created.enabled).toBe(true);
    expect(created.nextRunAt).toBeTruthy();

    const list = await listSchedules(ctx);
    expect(list.some((s) => s.id === created.id)).toBe(true);

    // Move next_run_at into the past so it is due
    const dueTime = new Date(Date.now() - 60_000);
    await db.query(`update schedules set next_run_at = $1 where id = $2`, [dueTime.toISOString(), created.id]);

    const due = await dueSchedules(db, new Date());
    expect(due.some((s) => s.id === created.id)).toBe(true);

    // First claim succeeds, second claim for the same tick is a no-op
    const claimed = await claimScheduleRun(db, created.id, new Date());
    expect(claimed).not.toBeNull();
    const duplicate = await claimScheduleRun(db, created.id, new Date());
    expect(duplicate).toBeNull();

    await finishScheduleRun(db, claimed!.run.id, created.id, {
      status: 'ok',
      output: 'Cash is $125,000.',
      deliveredVia: 'imessage',
    });

    const runs = await listScheduleRuns(ctx, created.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]?.status).toBe('ok');
    expect(runs[0]?.output).toBe('Cash is $125,000.');
    expect(runs[0]?.deliveredVia).toBe('imessage');

    // Pause clears nextRunAt; resume restores it
    const paused = await updateSchedule(ctx, created.id, { enabled: false });
    expect(paused.enabled).toBe(false);
    expect(paused.nextRunAt).toBeNull();

    const resumed = await updateSchedule(ctx, created.id, { enabled: true });
    expect(resumed.enabled).toBe(true);
    expect(resumed.nextRunAt).toBeTruthy();

    await deleteSchedule(ctx, created.id);
    expect((await listSchedules(ctx)).some((s) => s.id === created.id)).toBe(false);
  });

  it('holds a schedule to the quarter hours the dispatcher runs on', async () => {
    const input = { name: 'Off the quarter hour', prompt: 'Summarize cash.' };
    await expect(createSchedule(ctx, { ...input, cron: '5 9 * * *' })).rejects.toThrow(/quarter hour/);
    await expect(createSchedule(ctx, { ...input, cron: '* * * * *' })).rejects.toThrow(/quarter hour/);
    await expect(createSchedule(ctx, { ...input, cron: '*/10 * * * *' })).rejects.toThrow(/quarter hour/);

    const created = await createSchedule(ctx, { ...input, cron: '*/15 9-17 * * 1-5' });
    await expect(updateSchedule(ctx, created.id, { cron: '20 9 * * *' })).rejects.toThrow(/quarter hour/);
    expect((await updateSchedule(ctx, created.id, { cron: '45 9 * * *' })).cron).toBe('45 9 * * *');

    // one saved before the rule can still be paused, resumed and renamed
    await db.query(`update schedules set cron = '5 9 * * *' where id = $1`, [created.id]);
    expect((await updateSchedule(ctx, created.id, { enabled: false })).enabled).toBe(false);
    expect((await updateSchedule(ctx, created.id, { enabled: true, name: 'Renamed' })).nextRunAt).toBeTruthy();
    await deleteSchedule(ctx, created.id);
  });

  it('exposes schedule CRUD and company timeZone through agent tools', async () => {
    const byName = new Map(TOOLS.map((t) => [t.name, t]));
    const env = { webUrl: 'http://localhost:5173' };
    const companyRes = (await byName.get('get_company')!.run(ctx, {}, env)) as { time_zone: string | null };
    expect(companyRes.time_zone).toBe('America/New_York');

    const created = (await byName.get('create_schedule')!.run(ctx, {
      name: 'Weekly review',
      prompt: 'List unreviewed transactions.',
      cron: '0 8 * * 1',
    }, env)) as { id: string; time_zone: string };
    expect(created.time_zone).toBe('America/New_York');

    const listed = (await byName.get('list_schedules')!.run(ctx, {}, env)) as { schedules: { id: string }[] };
    expect(listed.schedules.some((s) => s.id === created.id)).toBe(true);

    const updated = (await byName.get('update_schedule')!.run(ctx, { id: created.id, enabled: false }, env)) as { enabled: boolean };
    expect(updated.enabled).toBe(false);

    await byName.get('delete_schedule')!.run(ctx, { id: created.id }, env);
    const after = (await byName.get('list_schedules')!.run(ctx, {}, env)) as { schedules: { id: string }[] };
    expect(after.schedules.some((s) => s.id === created.id)).toBe(false);
  });
});
