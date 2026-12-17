import { audit } from './audit';
import { type Ctx, fail, requirePost, requireRead } from './ctx';
import type { Db } from './db';
import { ensureContact, postEntryIn, reverseEntryIn } from './entries';
import { assertDate } from './money';
import { assertOpenDates, firstOpenDay } from './periods';
import { categorizeIn, getTransaction, recategorizeIn, type SourceTransaction } from './transactions';

/**
 * Amortization: spreading one payment over the months it pays for.
 *
 * A $1,200 payment for twelve months of software is booked to a prepaid asset (Prepaid Expenses), and each
 * month $100 moves from there into the expense. Every monthly entry is posted at once, dated the last day of
 * its month, so each month's reports carry exactly its share. The cents are split evenly and whatever does not
 * divide goes on the last month, so the months always add up to the payment.
 *
 * A schedule belongs to the bank transaction that paid. While it stands, that payment and its monthly entries
 * cannot be recategorized or reversed one by one; undoing the schedule takes the monthly entries back out and
 * books the payment straight to the expense, as though it had never been spread.
 */

export const MIN_MONTHS = 2;
export const MAX_MONTHS = 120;

/** Account types a payment can be spread into. */
const EXPENSE_TYPES = ['expense', 'cogs', 'other_expense'];

export interface AmortizationInput {
  /** Where each month's share goes. */
  expenseAccountId: string;
  months: number;
  /** Any day in the first month an expense is recognized in. */
  startDate: string;
  /** The asset the payment waits in. Defaults to the company's Prepaid Expenses account. */
  prepaidAccountId?: string | null;
  memo?: string | null;
  contactName?: string | null;
}

export interface AmortizationMonth {
  /** The last day of the month. */
  date: string;
  /** Minor units. */
  amount: number;
}

export interface AmortizationEntryRef extends AmortizationMonth {
  entryId: string;
  entryNumber: number;
}

export interface AmortizationSchedule {
  id: string;
  transactionId: string;
  status: 'active' | 'undone';
  total: number;
  months: number;
  /** YYYY-MM-01 */
  startMonth: string;
  prepaidAccountId: string;
  prepaidAccountName: string;
  expenseAccountId: string;
  expenseAccountName: string;
  memo: string;
  createdAt: string;
  actorLabel: string;
  entries: AmortizationEntryRef[];
}

// ------------------------------------------------------------------ the arithmetic

const lastDayOf = (year: number, month0: number): string => new Date(Date.UTC(year, month0 + 1, 0)).toISOString().slice(0, 10);

/** The months a payment is spread over: the last day of each, and its share, adding up to `total` exactly. */
export function amortizationPlan(total: number, months: number, startDate: string): AmortizationMonth[] {
  if (!Number.isInteger(total) || total <= 0) fail('validation', 'Only a payment of more than zero can be spread.');
  if (!Number.isInteger(months) || months < MIN_MONTHS || months > MAX_MONTHS) {
    fail('validation', `Spread it over ${MIN_MONTHS} to ${MAX_MONTHS} months.`);
  }
  assertDate(startDate, 'startDate');
  if (total < months) fail('validation', `${(total / 100).toFixed(2)} is too small to spread over ${months} months.`);
  const year = Number(startDate.slice(0, 4));
  const month0 = Number(startDate.slice(5, 7)) - 1;
  const share = Math.floor(total / months);
  return Array.from({ length: months }, (_, i) => ({
    date: lastDayOf(year, month0 + i),
    amount: i === months - 1 ? total - share * (months - 1) : share,
  }));
}

// ------------------------------------------------------------------ reading

const SCHEDULE_SELECT = `
  select s.*, p.name as prepaid_account_name, e.name as expense_account_name,
         (select coalesce(json_agg(json_build_object('entryId', j.id, 'entryNumber', j.entry_number, 'date', j.entry_date::text,
                    'amount', (select sum(l.debit) from entry_lines l where l.entry_id = j.id)) order by j.entry_date), '[]'::json)
            from journal_entries j
           where j.company_id = s.company_id and j.source_type = 'amortization' and j.source_id = s.id
             and j.reverses_entry_id is null
             and (s.status = 'undone' or not exists (select 1 from journal_entries r where r.company_id = j.company_id and r.reverses_entry_id = j.id))
           ) as entries
    from amortization_schedules s
    join accounts p on p.id = s.prepaid_account_id
    join accounts e on e.id = s.expense_account_id`;

const toSchedule = (r: Record<string, any>): AmortizationSchedule => ({
  id: r.id,
  transactionId: r.transaction_id,
  status: r.status,
  total: Number(r.total),
  months: r.months,
  startMonth: typeof r.start_month === 'string' ? r.start_month.slice(0, 10) : new Date(r.start_month).toISOString().slice(0, 10),
  prepaidAccountId: r.prepaid_account_id,
  prepaidAccountName: r.prepaid_account_name,
  expenseAccountId: r.expense_account_id,
  expenseAccountName: r.expense_account_name,
  memo: r.memo,
  createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  actorLabel: r.actor_label,
  entries: (r.entries ?? []).map((e: Record<string, any>) => ({
    entryId: e.entryId,
    entryNumber: Number(e.entryNumber),
    date: e.date,
    amount: Number(e.amount),
  })),
});

export async function getAmortization(ctx: Ctx, id: string, db: Db = ctx.db): Promise<AmortizationSchedule> {
  requireRead(ctx);
  const [row] = await db.query<Record<string, any>>(`${SCHEDULE_SELECT} where s.company_id = $1 and s.id = $2`, [ctx.companyId, id]);
  if (!row) fail('not_found', 'No such amortization schedule in this company.');
  return toSchedule(row!);
}

/** The schedule spreading a transaction, while one stands. */
export async function amortizationForTransaction(ctx: Ctx, transactionId: string, db: Db = ctx.db): Promise<AmortizationSchedule | null> {
  requireRead(ctx);
  const [row] = await db.query<Record<string, any>>(
    `${SCHEDULE_SELECT} where s.company_id = $1 and s.transaction_id = $2 and s.status = 'active'`,
    [ctx.companyId, transactionId],
  );
  return row ? toSchedule(row) : null;
}

/** The company's prepaid asset: account 1200 when it has it, else an active asset named like it. */
export async function defaultPrepaidAccount(ctx: Pick<Ctx, 'db' | 'companyId'>, db: Db = ctx.db): Promise<string | null> {
  const [row] = await db.query<{ id: string }>(
    `select id from accounts
      where company_id = $1 and type = 'asset' and is_active and (code = '1200' or name ilike 'prepaid%')
      order by (code = '1200') desc, code limit 1`,
    [ctx.companyId],
  );
  return row?.id ?? null;
}

// ------------------------------------------------------------------ checking a request

interface Checked {
  txn: SourceTransaction;
  plan: AmortizationMonth[];
  prepaidAccountId: string;
  /** When the payment's own month is closed: the first open day, where it is booked to the prepaid account instead. */
  postOn: string | null;
}

/** Everything that can be known about a request before anything is posted. Throws with a message a person can act on. */
export async function checkAmortization(ctx: Ctx, db: Db, transactionId: string, input: AmortizationInput): Promise<Checked> {
  const txn = await getTransaction(ctx, transactionId, db);
  if (txn.amount >= 0) fail('validation', 'Only money going out can be spread over months.');
  if (txn.status === 'pending') fail('conflict', 'This card authorization has not settled yet.');
  if (txn.status === 'excluded') fail('conflict', 'This transaction is excluded from the books.');
  if (txn.cryptoTransactionId) fail('validation', 'A crypto transaction cannot be spread over months. Choose its category instead.');
  if (await amortizationForTransaction(ctx, transactionId, db)) fail('conflict', 'This payment is already spread over months. Undo that first.');

  const prepaidAccountId = input.prepaidAccountId || (await defaultPrepaidAccount(ctx, db));
  if (!prepaidAccountId) {
    fail('validation', 'There is no Prepaid Expenses account to hold the payment. Add an asset account for it, or choose one.');
  }
  const accounts = await db.query<{ id: string; type: string; name: string; is_active: boolean }>(
    `select id, type, name, is_active from accounts where company_id = $1 and id = any($2::uuid[])`,
    [ctx.companyId, [prepaidAccountId, input.expenseAccountId]],
  );
  const prepaid = accounts.find((a) => a.id === prepaidAccountId);
  const expense = accounts.find((a) => a.id === input.expenseAccountId);
  if (!expense) fail('validation', 'Choose the expense account the months go to.');
  if (!prepaid) fail('validation', 'That prepaid account does not exist.');
  if (!EXPENSE_TYPES.includes(expense!.type)) fail('validation', `"${expense!.name}" is not an expense account.`);
  if (prepaid!.type !== 'asset') fail('validation', `"${prepaid!.name}" is not an asset account. The payment waits in an asset, like Prepaid Expenses.`);
  if (!expense!.is_active || !prepaid!.is_active) fail('validation', 'One of those accounts is inactive.');
  if (prepaidAccountId === txn.ledgerAccountId) fail('validation', 'The payment cannot wait in the account it was paid from.');

  const plan = amortizationPlan(Math.abs(txn.amount), input.months, input.startDate);
  const open = await firstOpenDay(ctx, db);
  if (open && plan[0]!.date < open) {
    fail('period_locked', `The first month, ${plan[0]!.date.slice(0, 7)}, is closed. Start the schedule in an open month.`);
  }
  await assertOpenDates(ctx, plan.map((m) => m.date), db);
  // the payment itself, in a closed month, is moved to prepaid on the first open day: the closed month stays as it was
  const postOn = open && txn.date < open ? open : null;
  return { txn, plan, prepaidAccountId: prepaidAccountId!, postOn };
}

// ------------------------------------------------------------------ doing it

/**
 * Book the payment to the prepaid account (categorizing it, or recategorizing it if it was posted) and post every
 * month's entry. Gives back the schedule's id and the entry that booked the payment.
 */
export async function amortizeIn(
  ctx: Ctx,
  tx: Db,
  transactionId: string,
  input: AmortizationInput,
  opts: { explanation?: string | null } = {},
): Promise<{ scheduleId: string; entryId: string }> {
  // a second request for the same payment waits here, then finds it spread
  await tx.query(`select 1 from source_transactions where company_id = $1 and id = $2 for update`, [ctx.companyId, transactionId]);
  const { txn, plan, prepaidAccountId, postOn } = await checkAmortization(ctx, tx, transactionId, input);
  const contactName = input.contactName?.trim() || txn.merchantName?.trim() || null;
  const memo = input.memo?.trim() || txn.merchantName || txn.description;
  const explanation = opts.explanation ?? null;

  const booking = { accountId: prepaidAccountId, contactName, memo, explanation, postOn };
  const entryId = txn.status === 'posted' ? await recategorizeIn(ctx, tx, transactionId, booking) : await categorizeIn(ctx, tx, transactionId, booking);
  if (txn.status !== 'posted') {
    // as a person categorizing it would: an open proposal for this transaction is overtaken
    await tx.query(
      `update proposals set status = 'superseded', updated_at = now()
        where company_id = $1 and source_transaction_id = $2 and status = 'open'`,
      [ctx.companyId, transactionId],
    );
  }

  const contactId = contactName ? await ensureContact(tx, ctx.companyId, contactName, 'vendor') : null;
  const [row] = await tx.query<{ id: string }>(
    `insert into amortization_schedules
       (company_id, transaction_id, prepaid_account_id, expense_account_id, contact_id, total, months, start_month, memo, actor_label)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id`,
    [
      ctx.companyId,
      transactionId,
      prepaidAccountId,
      input.expenseAccountId,
      contactId,
      Math.abs(txn.amount),
      plan.length,
      `${input.startDate.slice(0, 7)}-01`,
      memo,
      ctx.actor.label,
    ],
  );
  const scheduleId = row!.id;
  for (const [i, month] of plan.entries()) {
    await postEntryIn(ctx, tx, {
      date: month.date,
      memo: `${memo} · month ${i + 1} of ${plan.length}`,
      sourceType: 'amortization',
      sourceId: scheduleId,
      explanation,
      lines: [
        { accountId: input.expenseAccountId, debit: month.amount, contactId },
        { accountId: prepaidAccountId, credit: month.amount, contactId },
      ],
    });
  }
  await audit(ctx, 'amortization.created', 'transaction', transactionId, { scheduleId, months: plan.length, total: Math.abs(txn.amount) }, tx);
  return { scheduleId, entryId };
}

export async function amortizeTransaction(ctx: Ctx, transactionId: string, input: AmortizationInput): Promise<AmortizationSchedule> {
  requirePost(ctx);
  const { scheduleId } = await ctx.db.tx((tx) => amortizeIn(ctx, tx, transactionId, input));
  return getAmortization(ctx, scheduleId);
}

/**
 * Take a schedule back: reverse each monthly entry on its own date, then book the payment straight to the
 * expense. A monthly entry in a closed month cannot be taken back, so neither can its schedule.
 */
export async function undoAmortization(ctx: Ctx, scheduleId: string): Promise<SourceTransaction> {
  requirePost(ctx);
  const { transactionId } = await ctx.db.tx((tx) => undoAmortizationIn(ctx, tx, scheduleId));
  return getTransaction(ctx, transactionId);
}

/** Undo inside a transaction already open, as approving an unamortize proposal does. Returns the payment's new entry. */
export async function undoAmortizationIn(
  ctx: Ctx,
  tx: Db,
  scheduleId: string,
  opts: { explanation?: string | null } = {},
): Promise<{ transactionId: string; entryId: string }> {
  {
    const [row] = await tx.query<Record<string, any>>(
      `select * from amortization_schedules where company_id = $1 and id = $2 for update`,
      [ctx.companyId, scheduleId],
    );
    if (!row) fail('not_found', 'No such amortization schedule in this company.');
    if (row!.status !== 'active') fail('conflict', 'This amortization was already undone.');
    const schedule = await getAmortization(ctx, scheduleId, tx);
    await assertOpenDates(ctx, schedule.entries.map((e) => e.date), tx);
    const txn = await getTransaction(ctx, schedule.transactionId, tx);
    // marked first: the guard against piecemeal reversals stands aside for the schedule's own undoing
    await tx.query(`update amortization_schedules set status = 'undone', undone_at = now() where id = $1`, [scheduleId]);
    for (const entry of schedule.entries) {
      await reverseEntryIn(ctx, tx, entry.entryId, { memo: `Undo amortization: reversal of #${entry.entryNumber}` });
    }
    const open = await firstOpenDay(ctx, tx);
    const entryId = await recategorizeIn(ctx, tx, schedule.transactionId, {
      accountId: schedule.expenseAccountId,
      contactName: txn.merchantName,
      memo: schedule.memo,
      postOn: open && txn.date < open ? open : null,
      explanation: opts.explanation ?? null,
    });
    await audit(ctx, 'amortization.undone', 'transaction', schedule.transactionId, { scheduleId }, tx);
    return { transactionId: schedule.transactionId, entryId };
  }
}
