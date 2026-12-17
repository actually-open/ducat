import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AccountType } from './accounts';
import { isBalanceSheet, isDebitNormal } from './accounts';
import { audit } from './audit';
import { decryptCredentials, DIGITAL_ASSET_GAINS, encryptCredentials } from './connections';
import { REALIZED_GAINS } from './crypto-ledger';
import { type Ctx, fail, requirePropose, requireRead } from './ctx';
import type { Db } from './db';
import { type FileLocation, type PutFile, safeFileName, type StoredFile } from './files';
import { formatMoney, isoDate } from './money';
import { closedThrough } from './periods';
import { reconcileGaps } from './reconciliations';
import {
  californiaTax,
  type CaliforniaTax,
  charityAddBack,
  delawareTax,
  type DelawareTax,
  federalTax,
  type FederalTax,
  FIRST_TAX_YEAR,
  foreignResearchAddBack,
  HOLDING_CODES,
  lineFits,
  rdCounted,
  rdEstimate,
  returnFor,
  suggestLine,
  suggestReturns,
  TAX_LINES,
  taxLine,
  type TaxLine,
  type TaxRdEstimate,
  type TaxRdKind,
  type TaxReturnNeed,
  type TaxStateFacts,
  US_STATES,
} from './tax-rules';

/**
 * Corporate tax returns, drawn up from the books.
 *
 * The order is fixed: the books are closed, the company answers what the books cannot say, the figures are
 * frozen as a package, an enrolled tax professional reviews that package, an officer signs it, and the
 * professional files it with their own software. Ducat files nothing itself and moves no money; it records what
 * the agency confirmed. Nothing here changes the ledger.
 *
 * An agent can read where things stand and propose where an account goes or an adjustment. Only a signed-in
 * person decides, reviews, signs or records a filing, and tax IDs never leave this module except to a person who
 * asks to see one, which is logged.
 */

// ------------------------------------------------------------------ what is sent out

export interface TaxDetails {
  legalName: string | null;
  entityType: 'c_corp' | 's_corp' | 'llc' | 'other' | null;
  formationState: string | null;
  incorporatedOn: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  activity: string | null;
  activityCode: string | null;
  accountingMethod: 'accrual' | 'cash' | null;
}

export interface TaxStateAnswer {
  state: string;
  presence: boolean;
  payroll: number;
  sales: number;
}

/** What the books cannot say about a year. Null is not answered yet; amounts are in minor units. */
export interface TaxAnswers {
  foreignOwners: boolean | null;
  soldDigitalAssets: boolean | null;
  relatedCompanies: boolean | null;
  foreignAccounts: boolean | null;
  ownershipChanged: boolean | null;
  oldSoftwareCosts: boolean | null;
  firstReturn: boolean | null;
  priorTotalAssets: number | null;
  priorRetainedEarnings: number | null;
  openingNote: string | null;
  losses: number | null;
  payments: number | null;
  officerPay: number | null;
  federalTaxInBooks: number | null;
  foreignResearch: number | null;
  states: TaxStateAnswer[] | null;
  claimsResearch: boolean | null;
  priorResearch: [number, number, number] | null;
  firstSalesYear: number | null;
  payrollCredit: boolean | null;
}

export interface TaxOwner {
  id: string;
  name: string;
  title: string | null;
  shareBps: number;
  usPerson: boolean;
  taxIdLast4: string | null;
}

export interface TaxPreparer {
  name: string;
  email: string;
  credential: 'ea' | 'cpa' | 'attorney' | null;
  /** False until someone with that address has joined this company. */
  joined: boolean;
}

export interface TaxCheck {
  key: string;
  /** Which part of the work it belongs to. */
  stage: 'books' | 'details' | 'prepare';
  title: string;
  detail: string;
  done: boolean;
}

export interface TaxReturnView {
  key: string;
  jurisdiction: string;
  form: string;
  /** Ducat prepares it, another preparer does, or the company says it is not needed. */
  handling: 'ducat' | 'other_preparer' | 'not_needed';
  /** A person has agreed that it is needed, or not. */
  confirmed: boolean;
  reason: string;
  due: string | null;
  extendedDue: string | null;
  answers: Record<string, string | number | boolean | null>;
  /** Questions still to answer on this return. */
  missing: string[];
  /** Tax before payments, where Ducat can work it out. */
  tax: number | null;
  amountDue: number | null;
  status: 'open' | 'filed' | 'accepted' | 'rejected';
  extension: { filedOn: string; confirmation: string; by: string } | null;
  filing: { filedOn: string; confirmation: string; by: string; note: string | null } | null;
  paidOn: string | null;
}

export interface TaxMappingRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  /** The year's total for income and costs, the year-end balance for the rest; signed in the account's own direction. */
  amount: number;
  line: string | null;
  lineLabel: string | null;
  status: 'standard' | 'approved' | 'proposed' | 'unmapped' | 'holding';
  reason: string | null;
}

export interface TaxAdjustment {
  /** An adjustment's id, or auto:<kind> for one Ducat works out. */
  id: string;
  label: string;
  amount: number;
  reason: string;
  status: 'proposed' | 'approved' | 'declined';
  /** Worked out by Ducat from the books and the answers. */
  automatic: boolean;
  proposedBy: string;
  decidedBy: string | null;
}

export interface TaxLineTotal {
  key: string;
  label: string;
  group: 'income' | 'cogs' | 'deduction' | 'asset' | 'liability' | 'equity';
  amount: number;
  accounts: { accountId: string; code: string; name: string; amount: number }[];
}

export interface TaxFigures {
  bookIncome: number;
  adjustments: number;
  federal: FederalTax;
  grossReceipts: number;
  totalAssets: number;
  lines: TaxLineTotal[];
  delaware: DelawareTax | null;
  california: CaliforniaTax | null;
}

export interface TaxRdProject {
  id: string;
  name: string;
  uncertainty: string;
  experiments: string;
  evidence: string;
  status: 'draft' | 'qualified' | 'excluded';
  decidedBy: string | null;
}

export interface TaxRdCost {
  id: string;
  projectId: string;
  kind: TaxRdKind;
  label: string;
  amount: number;
  shareBps: number;
  counted: number;
  evidence: string;
}

export interface TaxRd {
  projects: TaxRdProject[];
  costs: TaxRdCost[];
  estimate: TaxRdEstimate;
  /** Accounts in the books that often hold research costs, to look through. */
  candidates: { accountId: string; name: string; amount: number; kind: TaxRdKind }[];
}

export interface TaxQuestion {
  id: string;
  body: string;
  askedBy: string;
  askedAt: string;
  answer: string | null;
  answeredBy: string | null;
  answeredAt: string | null;
}

export interface TaxDocument extends StoredFile {
  kind: string;
}

export interface TaxReview {
  by: string;
  credential: 'ea' | 'cpa' | 'attorney';
  at: string;
}

export interface TaxSignature {
  by: string;
  name: string;
  title: string;
  at: string;
}

export interface TaxPackageView {
  id: string;
  version: number;
  createdBy: string;
  createdAt: string;
  hash: string;
  /** current: still what the books and answers say. books: the books moved. changed: only answers or decisions did. */
  state: 'current' | 'books' | 'changed';
  review: TaxReview | null;
  signature: TaxSignature | null;
}

export type TaxStage = 'books' | 'details' | 'prepare' | 'review' | 'sign' | 'file' | 'done';

export interface TaxYearView {
  year: number;
  /** The years that can be opened, newest first. */
  years: number[];
  stage: TaxStage;
  /** What the person asking may do here. */
  /** What this person may do. Once the federal return is filed only filing records and payments are left. */
  can: { edit: boolean; decide: boolean; review: boolean; sign: boolean; file: boolean; pay: boolean };
  details: TaxDetails;
  einLast4: string | null;
  owners: TaxOwner[];
  answers: TaxAnswers;
  preparer: TaxPreparer | null;
  /** Why this company's return is one Ducat cannot prepare; empty when it can. */
  outOfScope: string[];
  checks: TaxCheck[];
  returns: TaxReturnView[];
  mappings: TaxMappingRow[];
  adjustments: TaxAdjustment[];
  /** Things with no figure of their own that the professional has to judge. */
  attention: string[];
  figures: TaxFigures;
  rd: TaxRd;
  questions: TaxQuestion[];
  documents: TaxDocument[];
  package: TaxPackageView | null;
  /** What can be chosen from: the lines of the return, and the states by their two letters. */
  lineOptions: TaxLine[];
  stateNames: Record<string, string>;
}

/** What an agent may know: where the work stands, with no tax ID, owner, document or answer. */
export interface TaxStatusSummary {
  year: number;
  stage: TaxStage;
  outOfScope: string[];
  openItems: string[];
  returns: { jurisdiction: string; form: string; handling: string; due: string | null; status: string }[];
  accountsWaiting: { code: string; name: string; suggestedLine: string | null }[];
  adjustmentsWaiting: { label: string; amount: number; reason: string }[];
  lines: { key: string; label: string }[];
}

// ------------------------------------------------------------------ who may do what

const isPerson = (ctx: Ctx): boolean => ctx.actor.kind === 'user' && !!ctx.userId && !ctx.support && (ctx.actor.channel === 'web' || ctx.actor.channel === 'mobile');

interface YearRow {
  id: string;
  year: number;
  answers: Record<string, unknown>;
  preparer_name: string | null;
  preparer_email: string | null;
  preparer_credential: TaxPreparer['credential'];
}

async function yearRow(ctx: Ctx, year: number, db: Db = ctx.db): Promise<YearRow | null> {
  const [row] = await db.query<YearRow>(
    `select id, year, answers, preparer_name, preparer_email, preparer_credential from tax_years where company_id = $1 and year = $2`,
    [ctx.companyId, year],
  );
  return row ?? null;
}

/** The person asking is the tax professional this company named, by the address they signed up with. */
async function isPreparer(ctx: Ctx, email: string | null, db: Db = ctx.db): Promise<boolean> {
  if (!email || !isPerson(ctx)) return false;
  const [row] = await db.query(
    `select 1 from users u join memberships m on m.user_id = u.id and m.company_id = $2
      where u.id = $1 and lower(u.email) = $3 and u.email_verified_at is not null and m.role <> 'owner'`,
    [ctx.userId, ctx.companyId, email],
  );
  return !!row;
}

const isEditor = (ctx: Ctx): boolean => isPerson(ctx) && ctx.role !== 'viewer';

interface Access {
  row: YearRow | null;
  editor: boolean;
  preparer: boolean;
}

async function access(ctx: Ctx, year: number, db: Db = ctx.db): Promise<Access> {
  requireRead(ctx);
  const row = await yearRow(ctx, year, db);
  return { row, editor: isEditor(ctx), preparer: await isPreparer(ctx, row?.preparer_email ?? null, db) };
}

const NOT_YOURS = 'Taxes are open to the company’s admins, its accountant and its tax professional.';

/** Work on one year under a lock, so two people's changes, and a signature, never cross. */
async function change<T>(
  ctx: Ctx,
  year: number,
  who: 'editor' | 'worker' | 'preparer',
  run: (tx: Ctx, row: YearRow, who: { editor: boolean; preparer: boolean }) => Promise<T>,
  opts: { afterFiling?: boolean } = {},
): Promise<T> {
  assertYear(year);
  if (!isPerson(ctx)) fail('forbidden', 'Only a signed-in person can do this, in the web or mobile app.');
  return ctx.db.tx(async (db) => {
    const tx = { ...ctx, db };
    const before = await access(tx, year, db);
    if (!before.editor && !before.preparer) fail('forbidden', NOT_YOURS);
    if (who === 'editor' && !before.editor) fail('forbidden', 'Only an admin or the company’s accountant can change this.');
    if (who === 'preparer' && !before.preparer) fail('forbidden', 'Only the tax professional named for this year can do this.');
    await db.query(`insert into tax_years (company_id, year) values ($1, $2) on conflict (company_id, year) do nothing`, [ctx.companyId, year]);
    await db.query(`select 1 from tax_years where company_id = $1 and year = $2 for update`, [ctx.companyId, year]);
    const row = (await yearRow(tx, year, db))!;
    if (!opts.afterFiling) {
      const [filed] = await db.query(`select 1 from tax_returns where tax_year_id = $1 and key = 'US' and status in ('filed', 'accepted')`, [row.id]);
      if (filed) fail('conflict', `The ${year} federal return has been filed. Changing it now takes an amended return; talk to your tax professional.`);
    }
    return run(tx, row, before);
  });
}

function assertYear(year: number): void {
  if (!Number.isInteger(year) || year < FIRST_TAX_YEAR || year > Number(isoDate().slice(0, 4))) {
    fail('validation', `Ducat prepares returns for ${FIRST_TAX_YEAR} through this year.`);
  }
}

// ------------------------------------------------------------------ what can be answered

const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER / 100);
const text = (max: number) => z.string().trim().max(max).transform((s) => s || null).nullable();
const stateCode = z.string().refine((s) => s in US_STATES, 'Choose a state.');

const detailsSchema = z
  .object({
    legalName: text(200),
    entityType: z.enum(['c_corp', 's_corp', 'llc', 'other']).nullable(),
    formationState: stateCode.nullable(),
    incorporatedOn: z.iso.date().nullable(),
    street: text(200),
    city: text(100),
    state: stateCode.nullable(),
    zip: z.string().regex(/^\d{5}(-\d{4})?$/, 'Enter a five-digit ZIP code.').nullable(),
    activity: text(200),
    activityCode: z.string().regex(/^\d{6}$/, 'The business code has six digits.').nullable(),
    accountingMethod: z.enum(['accrual', 'cash']).nullable(),
  })
  .partial()
  .strict();

const answer = z.boolean().nullable();
const answersSchema = z
  .object({
    foreignOwners: answer,
    soldDigitalAssets: answer,
    relatedCompanies: answer,
    foreignAccounts: answer,
    ownershipChanged: answer,
    oldSoftwareCosts: answer,
    firstReturn: answer,
    priorTotalAssets: cents.nullable(),
    priorRetainedEarnings: z.number().int().nullable(),
    openingNote: text(2000),
    losses: cents.nullable(),
    payments: cents.nullable(),
    officerPay: cents.nullable(),
    federalTaxInBooks: cents.nullable(),
    foreignResearch: cents.nullable(),
    states: z
      .array(z.object({ state: stateCode, presence: z.boolean(), payroll: cents, sales: cents }).strict())
      .max(60)
      .refine((s) => new Set(s.map((x) => x.state)).size === s.length, 'Each state goes in once.')
      .nullable(),
    claimsResearch: answer,
    priorResearch: z.tuple([cents, cents, cents]).nullable(),
    firstSalesYear: z.number().int().min(1900).max(2100).nullable(),
    payrollCredit: answer,
  })
  .partial()
  .strict();

/** What each return asks beyond the shared answers. */
const RETURN_ANSWERS: Record<string, z.ZodType<Record<string, string | number | boolean | null | undefined>>> = {
  'DE-franchise': z
    .object({
      authorizedShares: z.number().int().min(1).max(1e12).nullable(),
      issuedShares: z.number().int().min(0).max(1e12).nullable(),
      parValue: z.number().min(0).max(1e6).nullable(),
      oneClass: z.boolean().nullable(),
    })
    .partial()
    .strict(),
  CA: z.object({ firstYear: z.boolean().nullable(), salesOfGoods: z.boolean().nullable() }).partial().strict(),
};
const RETURN_QUESTIONS: Record<string, string[]> = { 'DE-franchise': ['oneClass', 'authorizedShares', 'issuedShares', 'parValue'], CA: ['firstYear'] };

export type TaxDetailsInput = z.input<typeof detailsSchema>;
export type TaxAnswersInput = z.input<typeof answersSchema>;

const EMPTY_DETAILS: TaxDetails = {
  legalName: null, entityType: null, formationState: null, incorporatedOn: null, street: null, city: null, state: null, zip: null,
  activity: null, activityCode: null, accountingMethod: null,
};
const EMPTY_ANSWERS: TaxAnswers = {
  foreignOwners: null, soldDigitalAssets: null, relatedCompanies: null, foreignAccounts: null, ownershipChanged: null, oldSoftwareCosts: null,
  firstReturn: null, priorTotalAssets: null, priorRetainedEarnings: null, openingNote: null, losses: null, payments: null, officerPay: null,
  federalTaxInBooks: null, foreignResearch: null, states: null, claimsResearch: null, priorResearch: null, firstSalesYear: null, payrollCredit: null,
};

// ------------------------------------------------------------------ reading the books

interface BookRow {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  subtype: string | null;
  /** In the account's own direction: the year's movement for income and costs, the closing balance for the rest. */
  amount: number;
  opening: number;
}

interface Books {
  rows: BookRow[];
  bookIncome: number;
  totalAssets: number;
  /** Income kept since the books began, through the end of the year and before it. */
  earned: number;
  earnedBefore: number;
  openingAssets: number;
  /** Entries dated before the year, so there are opening balances to check. */
  hasOpening: boolean;
}

async function readBooks(ctx: Ctx, year: number): Promise<Books> {
  const rows = await ctx.db.query<{ id: string; code: string; name: string; type: AccountType; subtype: string | null; opening: number; closing: number; holding: number }>(
    `select a.id, a.code, a.name, a.type, a.subtype,
            coalesce(sum(l.debit - l.credit) filter (where e.entry_date < $2::date), 0)::bigint as opening,
            coalesce(sum(l.debit - l.credit), 0)::bigint as closing
       from accounts a
       join entry_lines l on l.company_id = a.company_id and l.account_id = a.id
       join journal_entries e on e.id = l.entry_id
      where a.company_id = $1 and e.entry_date <= $3::date
      group by a.id
      order by a.code`,
    [ctx.companyId, `${year}-01-01`, `${year}-12-31`],
  );
  const [before] = await ctx.db.query<{ any: boolean }>(
    `select exists (select 1 from journal_entries where company_id = $1 and entry_date < $2::date) as any`,
    [ctx.companyId, `${year}-01-01`],
  );
  let bookIncome = 0;
  let earned = 0;
  let earnedBefore = 0;
  let totalAssets = 0;
  let openingAssets = 0;
  const out: BookRow[] = [];
  for (const r of rows) {
    const [opening, closing] = [Number(r.opening), Number(r.closing)];
    const own = (n: number) => (isDebitNormal(r.type) ? n : -n) || 0;
    if (isBalanceSheet(r.type)) {
      if (r.type === 'asset') {
        totalAssets += closing;
        openingAssets += opening;
      }
      if (closing !== 0 || opening !== 0) out.push({ id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, amount: own(closing), opening: own(opening) });
    } else {
      bookIncome -= closing - opening;
      earned -= closing;
      earnedBefore -= opening;
      if (closing !== opening) out.push({ id: r.id, code: r.code, name: r.name, type: r.type, subtype: r.subtype, amount: own(closing - opening), opening: 0 });
    }
  }
  return {
    rows: out,
    bookIncome: bookIncome || 0,
    totalAssets,
    earned: earned || 0,
    earnedBefore: earnedBefore || 0,
    openingAssets,
    hasOpening: !!before?.any,
  };
}

// ------------------------------------------------------------------ putting a year together

interface Work {
  view: TaxYearView;
  /** What each automatic adjustment comes to now, whatever has been decided about it. */
  computed: Map<string, number>;
  snapshot: Record<string, unknown>;
  hash: string;
  booksHash: string;
}

/** Keys in a fixed order, so the same figures always give the same hash, wherever they were read from. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
const digest = (value: unknown): string => createHash('sha256').update(stable(value)).digest('hex');

const usd = (minor: number) => formatMoney(minor);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function work(ctx: Ctx, year: number): Promise<Work> {
  assertYear(year);
  const end = `${year}-12-31`;
  const { row, editor, preparer } = await access(ctx, year);
  const yearId = row?.id ?? null;
  const mine = [ctx.companyId, yearId];
  const none = <T>() => Promise.resolve([] as T[]);

  const books = await readBooks(ctx, year);
  const [[company], [profile], ownerRows, savedReturns, savedMappings, savedAdjustments, projects, costs, questions, documents, [pkg], gaps, through, [waiting], [first], [preparerRow]] =
    await Promise.all([
      ctx.db.query<{ name: string; fiscal_year_start_month: number; base_currency: string }>(
        `select name, fiscal_year_start_month, base_currency from companies where id = $1`,
        [ctx.companyId],
      ),
      ctx.db.query<{ details: Partial<TaxDetails>; ein_last4: string | null; ein_changed_at: Date | null }>(
        `select details, ein_last4, ein_changed_at from tax_profiles where company_id = $1`,
        [ctx.companyId],
      ),
      ctx.db.query<Record<string, any>>(`select * from tax_owners where company_id = $1 order by share_bps desc, created_at, id`, [ctx.companyId]),
      yearId ? ctx.db.query<Record<string, any>>(`select * from tax_returns where company_id = $1 and tax_year_id = $2`, mine) : none<Record<string, any>>(),
      ctx.db.query<{ account_id: string; line: string; status: 'proposed' | 'approved'; reason: string | null; decided_by: string }>(
        `select account_id, line, status, reason, decided_by from tax_mappings where company_id = $1`,
        [ctx.companyId],
      ),
      yearId ? ctx.db.query<Record<string, any>>(`select * from tax_adjustments where company_id = $1 and tax_year_id = $2 order by created_at, id`, mine) : none<Record<string, any>>(),
      yearId ? ctx.db.query<Record<string, any>>(`select * from tax_rd_projects where company_id = $1 and tax_year_id = $2 order by created_at, id`, mine) : none<Record<string, any>>(),
      yearId ? ctx.db.query<Record<string, any>>(`select * from tax_rd_costs where company_id = $1 and tax_year_id = $2 order by created_at, id`, mine) : none<Record<string, any>>(),
      yearId ? ctx.db.query<Record<string, any>>(`select * from tax_questions where company_id = $1 and tax_year_id = $2 order by asked_at, id`, mine) : none<Record<string, any>>(),
      yearId
        ? ctx.db.query<Record<string, any>>(
            `select f.*, u.name as uploaded_by_name from files f left join users u on u.id = f.uploaded_by
              where f.company_id = $1 and f.tax_year_id = $2 and f.purpose = 'tax_document' order by f.created_at, f.id`,
            mine,
          )
        : none<Record<string, any>>(),
      yearId
        ? ctx.db.query<Record<string, any>>(`select * from tax_packages where company_id = $1 and tax_year_id = $2 order by version desc limit 1`, mine)
        : none<Record<string, any>>(),
      reconcileGaps(ctx, `${year}-12`),
      closedThrough(ctx),
      ctx.db.query<{ n: number }>(
        `select count(*) as n from source_transactions where company_id = $1 and posted_date <= $2::date and status in ('needs_review', 'proposed', 'pending')`,
        [ctx.companyId, end],
      ),
      ctx.db.query<{ first: string | null }>(`select min(entry_date)::text as first from journal_entries where company_id = $1`, [ctx.companyId]),
      row?.preparer_email
        ? ctx.db.query<{ joined: boolean }>(
            `select exists (select 1 from users u join memberships m on m.user_id = u.id
                             where m.company_id = $1 and lower(u.email) = $2 and u.email_verified_at is not null and m.role <> 'owner') as joined`,
            [ctx.companyId, row.preparer_email],
          )
        : none<{ joined: boolean }>(),
    ]);

  const details: TaxDetails = { ...EMPTY_DETAILS, ...(profile?.details ?? {}) };
  const answers: TaxAnswers = { ...EMPTY_ANSWERS, ...((row?.answers ?? {}) as Partial<TaxAnswers>) };
  const owners: TaxOwner[] = ownerRows.map((o) => ({
    id: o.id, name: o.name, title: o.title, shareBps: o.share_bps, usPerson: o.us_person, taxIdLast4: o.tax_id_last4,
  }));

  // ---- accounts onto lines
  const saved = new Map(savedMappings.map((m) => [m.account_id, m]));
  const mappings: TaxMappingRow[] = books.rows.map((a) => {
    const base = { accountId: a.id, code: a.code, name: a.name, type: a.type, amount: a.amount };
    if (HOLDING_CODES.includes(a.code)) return { ...base, line: null, lineLabel: null, status: 'holding', reason: 'Waiting to be sorted' };
    const own = saved.get(a.id);
    const guess = suggestLine(a);
    const to = own && lineFits(a.type, own.line) ? own.line : (guess?.line ?? null);
    const status: TaxMappingRow['status'] = own && to === own.line ? own.status : guess ? (guess.sure ? 'standard' : 'proposed') : 'unmapped';
    const reason = own && to === own.line ? (own.status === 'approved' ? `Approved by ${own.decided_by}` : (own.reason ?? `Proposed by ${own.decided_by}`)) : (guess?.reason ?? null);
    return { ...base, line: to, lineLabel: to ? taxLine(to)!.label : null, status, reason };
  });

  // ---- lines
  const totals = new Map<string, TaxLineTotal>(TAX_LINES.map((l) => [l.key, { ...l, amount: 0, accounts: [] }]));
  for (const m of mappings) {
    if (!m.line || m.amount === 0) continue;
    const line = totals.get(m.line)!;
    // the form states returns, and stock bought back, as positive figures taken off
    const amount = m.line === '1b' || m.line === 'L27' || m.line === 'L10b' ? -m.amount : m.amount;
    line.amount += amount;
    line.accounts.push({ accountId: m.accountId, code: m.code, name: m.name, amount });
  }
  // the ledger leaves past income in its accounts; the return counts it in retained earnings
  totals.get('L25')!.amount += books.earned;
  const kept = new Set(mappings.filter((m) => m.line === 'L25').map((m) => m.accountId));
  const openingRetained = books.earnedBefore + books.rows.filter((r) => kept.has(r.id)).reduce((s, r) => s + r.opening, 0);
  const officerPay = Math.min(answers.officerPay ?? 0, Math.max(0, totals.get('13')!.amount));
  if (officerPay > 0) {
    totals.get('13')!.amount -= officerPay;
    totals.get('12')!.amount += officerPay;
  }
  const at = (key: string) => totals.get(key)!.amount;
  const grossReceipts = at('1a') - at('1b');

  // ---- differences between the books and the return
  const automatic: { key: string; label: string; amount: number; reason: string }[] = [];
  const auto = (key: string, label: string, amount: number, reason: string) => {
    if (amount !== 0) automatic.push({ key, label, amount, reason });
  };
  const half = at('26-meals') - Math.round(at('26-meals') / 2);
  auto('meals', 'Half of business meals', half, 'Only half of most meals is deductible. Meals the company serves to its staff at work are not deductible at all from 2026, so check for those.');
  auto('entertainment', 'Entertainment', at('26-entertainment'), 'Entertainment is not deductible.');
  auto('penalties', 'Fines and penalties', at('26-penalties'), 'Fines and penalties paid to a government are not deductible.');
  auto('federal_tax', 'Federal income tax in the books', answers.federalTaxInBooks ?? 0, 'Federal income tax is not a deduction on the federal return.');
  auto('foreign_research', 'Research done outside the US', foreignResearchAddBack(answers.foreignResearch ?? 0), 'Research done abroad is deducted over 15 years, from the middle of the first. The rest is added back.');
  // the books keep crypto at fair value; a change in value is not income until the asset is sold
  const crypto = (code: string) => books.rows.filter((r) => r.code === code && r.type === 'other_income').reduce((t, r) => t + r.amount, 0);
  auto('unrealized_crypto', 'Crypto not sold yet', -crypto(DIGITAL_ASSET_GAINS), 'The books count what crypto gained or lost while the company held it. That is not taxed until it is sold.');
  const manual = savedAdjustments.filter((a) => !a.auto_key);
  const decided = new Map(savedAdjustments.filter((a) => a.auto_key).map((a) => [a.auto_key as string, a]));
  const inForce = (key: string, computed: number) => {
    const d = decided.get(key);
    // a decision holds only for the figure it was made on
    return d && Number(d.computed) === computed ? { amount: d.status === 'declined' ? 0 : Number(d.amount), d } : { amount: computed, d: undefined };
  };
  if (at('19') > 0) {
    const others =
      automatic.reduce((s, a) => s + inForce(a.key, a.amount).amount, 0) + manual.filter((a) => a.status !== 'declined').reduce((s, a) => s + Number(a.amount), 0);
    const before = books.bookIncome + others + at('19');
    const income = before - Math.min(answers.losses ?? 0, Math.floor(Math.max(0, before) * 0.8));
    auto(
      'charity',
      'Gifts over the limit',
      charityAddBack(year, at('19'), income),
      year >= 2026
        ? 'Gifts count only above 1% of taxable income, and up to 10% of it. The professional confirms how the two limits meet and what carries forward.'
        : 'Gifts count up to 10% of taxable income. The rest carries forward.',
    );
  }
  const adjustments: TaxAdjustment[] = [
    ...automatic.map((a): TaxAdjustment => {
      const { d } = inForce(a.key, a.amount);
      return {
        id: `auto:${a.key}`,
        label: a.label,
        amount: d ? Number(d.amount) : a.amount,
        reason: d?.reason ?? a.reason,
        status: d?.status ?? 'proposed',
        automatic: true,
        proposedBy: 'Ducat',
        decidedBy: d?.decided_by ?? null,
      };
    }),
    ...manual.map(
      (a): TaxAdjustment => ({
        id: a.id, label: a.label, amount: Number(a.amount), reason: a.reason, status: a.status, automatic: false, proposedBy: a.proposed_by, decidedBy: a.decided_by,
      }),
    ),
  ];
  const adjusted = adjustments.filter((a) => a.status !== 'declined').reduce((s, a) => s + a.amount, 0);

  // ---- research
  const rdProjects: TaxRdProject[] = projects.map((p) => ({
    id: p.id, name: p.name, uncertainty: p.uncertainty, experiments: p.experiments, evidence: p.evidence, status: p.status, decidedBy: p.decided_by,
  }));
  const qualified = new Set(rdProjects.filter((p) => p.status === 'qualified').map((p) => p.id));
  const rdCosts: TaxRdCost[] = costs.map((c) => ({
    id: c.id,
    projectId: c.project_id,
    kind: c.kind,
    label: c.label,
    amount: Number(c.amount),
    shareBps: c.share_bps,
    counted: qualified.has(c.project_id) ? rdCounted(c.kind, Number(c.amount), c.share_bps) : 0,
    evidence: c.evidence,
  }));
  const claims = answers.claimsResearch === true;
  const plain = federalTax({ bookIncome: books.bookIncome, adjustments: adjusted, losses: answers.losses ?? 0, payments: answers.payments ?? 0, credit: 0 });
  const estimate = rdEstimate({
    year,
    costs: claims ? rdCosts.reduce((s, c) => s + c.counted, 0) : 0,
    prior: answers.priorResearch ?? [0, 0, 0],
    incomeTax: plain.tax,
    grossReceipts,
    firstReceiptsYear: answers.firstSalesYear,
    payroll: answers.payrollCredit === true,
  });
  const federal = federalTax({ bookIncome: books.bookIncome, adjustments: adjusted, losses: answers.losses ?? 0, payments: answers.payments ?? 0, credit: estimate.againstIncomeTax });
  const KIND_OF: Partial<Record<string, TaxRdKind>> = { '13': 'wages', '12': 'wages' };
  const candidates = mappings
    .filter((m) => !isBalanceSheet(m.type) && m.amount > 0)
    .flatMap((m) => {
      const kind: TaxRdKind | undefined =
        (m.line && KIND_OF[m.line]) || (/contractor|freelance/i.test(m.name) ? 'contractors' : /hosting|cloud|infrastructure/i.test(m.name) ? 'cloud' : /supplies|lab|material/i.test(m.name) ? 'supplies' : undefined);
      return kind ? [{ accountId: m.accountId, name: m.name, amount: m.amount, kind }] : [];
    });

  // ---- returns
  const states: TaxStateFacts[] = answers.states ?? [];
  const needs = suggestReturns({
    year, formationState: details.formationState, states, totalSales: grossReceipts, totalPayroll: at('12') + at('13'),
  });
  for (const r of savedReturns) {
    if (needs.some((n) => n.key === r.key) || !(r.key in US_STATES)) continue;
    // one added by hand, or one the answers no longer suggest but a filing was recorded for
    if (r.handling !== 'not_needed') needs.push({ ...returnFor(r.key, year), reason: `Added by ${r.confirmed_by}.` });
  }
  const savedReturn = new Map(savedReturns.map((r) => [r.key as string, r]));
  const de = (savedReturn.get('DE-franchise')?.answers ?? {}) as Record<string, any>;
  const ca = (savedReturn.get('CA')?.answers ?? {}) as Record<string, any>;
  const wanted = (key: string) => needs.some((n) => n.key === key) && savedReturn.get(key)?.handling !== 'not_needed';
  const delaware =
    wanted('DE-franchise') && de.authorizedShares && de.oneClass
      ? delawareTax({ authorized: de.authorizedShares, issued: de.issuedShares ?? 0, par: de.parValue ?? 0, grossAssets: books.totalAssets })
      : null;
  const california =
    wanted('CA') && answers.states
      ? californiaTax({ income: federal.beforeLosses, caSales: states.find((s) => s.state === 'CA')?.sales ?? 0, totalSales: grossReceipts, firstYear: ca.firstYear === true })
      : null;

  const returns: TaxReturnView[] = needs.map((n: TaxReturnNeed) => {
    const s = savedReturn.get(n.key);
    const own = (s?.answers ?? {}) as TaxReturnView['answers'];
    const handling: TaxReturnView['handling'] = s?.handling ?? (n.ours ? 'ducat' : 'other_preparer');
    const tax = n.key === 'US' ? federal.totalTax : n.key === 'DE-franchise' ? (delaware?.total ?? null) : n.key === 'CA' ? (california?.tax ?? null) : null;
    return {
      key: n.key,
      jurisdiction: n.jurisdiction,
      form: n.form,
      handling,
      confirmed: !!s,
      reason: n.reason,
      due: n.due,
      extendedDue: n.extendedDue,
      answers: own,
      missing: handling === 'ducat' ? (RETURN_QUESTIONS[n.key] ?? []).filter((q) => own[q] === undefined || own[q] === null || (q === 'oneClass' && own[q] === false)) : [],
      tax: handling === 'ducat' ? tax : null,
      amountDue: handling !== 'ducat' || tax === null ? null : n.key === 'US' ? federal.due : tax,
      status: s?.status ?? 'open',
      extension: s?.extension ?? null,
      filing: s?.filing ?? null,
      paidOn: s?.paid_on ?? null,
    };
  });

  // ---- can Ducat do this one at all
  const outOfScope: string[] = [];
  if (details.entityType && details.entityType !== 'c_corp') outOfScope.push('The company is not taxed as a C corporation.');
  if (company!.fiscal_year_start_month !== 1) outOfScope.push('The tax year does not follow the calendar year.');
  if (company!.base_currency !== 'USD') outOfScope.push('The books are not kept in US dollars.');
  if (answers.foreignOwners) outOfScope.push('A foreign person or company owns a quarter or more of it.');
  if (answers.soldDigitalAssets || crypto(REALIZED_GAINS) !== 0) outOfScope.push('It sold or traded digital assets during the year.');
  if (answers.relatedCompanies) outOfScope.push('It owns, or is owned by, another company.');
  if (books.totalAssets >= 1_000_000_000) outOfScope.push('It has $10 million or more in assets.');
  if (estimate.costs > 150_000_000) outOfScope.push('Its qualifying research costs are over $1.5 million.');

  // ---- is it ready
  const started = first?.first ?? null;
  const unanswered = (
    ['foreignOwners', 'soldDigitalAssets', 'relatedCompanies', 'foreignAccounts', 'ownershipChanged', 'oldSoftwareCosts', 'firstReturn', 'losses', 'payments', 'officerPay', 'federalTaxInBooks', 'foreignResearch', 'claimsResearch'] as const
  ).filter((k) => answers[k] === null).length;
  const missingDetails = (
    [
      ['legalName', 'legal name'], ['entityType', 'company form'], ['formationState', 'state of formation'], ['incorporatedOn', 'formation date'],
      ['street', 'address'], ['city', 'city'], ['state', 'state'], ['zip', 'ZIP code'], ['activity', 'business activity'], ['activityCode', 'business code'],
      ['accountingMethod', 'accounting method'],
    ] as [keyof TaxDetails, string][]
  )
    .filter(([k]) => !details[k])
    .map(([, label]) => label);
  if (!profile?.ein_last4) missingDetails.push('EIN');
  const bigOwners = owners.filter((o) => o.shareBps >= 2000);
  const holding = mappings.filter((m) => m.status === 'holding' && m.amount !== 0);
  const unmapped = mappings.filter((m) => m.amount !== 0 && (m.status === 'proposed' || m.status === 'unmapped'));
  const openReturns = returns.filter((r) => !r.confirmed || r.missing.length > 0);
  const openingGap =
    answers.firstReturn === false && answers.priorTotalAssets !== null && answers.priorRetainedEarnings !== null
      ? [answers.priorTotalAssets - books.openingAssets, answers.priorRetainedEarnings - openingRetained]
      : null;
  const openingDone =
    answers.firstReturn === true ? !books.hasOpening || !!answers.openingNote : openingGap !== null && ((openingGap[0] === 0 && openingGap[1] === 0) || !!answers.openingNote);
  const ended = end < isoDate();
  const researchMissing = claims ? [answers.priorResearch, answers.firstSalesYear, answers.payrollCredit].some((v) => v === null) : false;
  const draftProjects = claims ? rdProjects.filter((p) => p.status === 'draft').length : 0;

  const checks: TaxCheck[] = [
    { key: 'ended', stage: 'books', title: `${year} is over`, done: ended, detail: ended ? 'The whole year is in the books.' : `The return can be prepared from January 1, ${year + 1}. Everything else can be done now.` },
    {
      key: 'closed', stage: 'books', title: 'Every month closed', done: !!through && through >= end,
      detail: through && through >= end ? `Closed through ${through}.` : started === null ? 'There is nothing in the books yet.' : through ? `Closed through ${through}.` : 'No month is closed yet.',
    },
    {
      key: 'reconciled', stage: 'books', title: 'Bank and card accounts reconciled', done: gaps.accounts > 0 && gaps.missing.length === 0 && gaps.drifted.length === 0,
      detail:
        gaps.accounts === 0 ? 'No bank or card account has activity yet.'
        : gaps.missing.length + gaps.drifted.length === 0 ? `${plural(gaps.accounts, 'account')} matched to December statements.`
        : `${[...gaps.missing, ...gaps.drifted].map((a) => a.name).join(', ')} still ${gaps.missing.length + gaps.drifted.length === 1 ? 'needs' : 'need'} a December statement balance.`,
    },
    {
      key: 'sorted', stage: 'books', title: 'Nothing uncategorized', done: holding.length === 0 && Number(waiting?.n ?? 0) === 0,
      detail:
        holding.length > 0 ? holding.map((h) => `${h.name} holds ${usd(h.amount)}`).join('. ') + '.'
        : Number(waiting?.n ?? 0) > 0 ? `${plural(Number(waiting!.n), 'transaction')} from ${year} or before still ${Number(waiting!.n) === 1 ? 'needs' : 'need'} a decision.`
        : 'Every transaction has a category.',
    },
    {
      key: 'opening', stage: 'books', title: 'Opening balances match last year’s return', done: openingDone,
      detail:
        answers.firstReturn === null ? 'Tell us whether the company has filed a return before.'
        : answers.firstReturn ? (books.hasOpening && !answers.openingNote ? `This is the first return, but the books have entries before ${year}. Say why.` : 'This is the company’s first return.')
        : openingGap === null ? `Enter total assets and retained earnings from the ${year - 1} return.`
        : openingGap[0] === 0 && openingGap[1] === 0 ? `They match the ${year - 1} return.`
        : `Assets differ by ${usd(openingGap[0]!)} and retained earnings by ${usd(openingGap[1]!)}.${answers.openingNote ? ' An explanation is on file.' : ''}`,
    },
    {
      key: 'details', stage: 'details', title: 'Company details', done: missingDetails.length === 0,
      detail: missingDetails.length === 0 ? 'Complete.' : `Missing: ${missingDetails.join(', ')}.`,
    },
    {
      key: 'owners', stage: 'details', title: 'Owners of 20% or more', done: owners.length > 0 && bigOwners.every((o) => o.taxIdLast4),
      detail: owners.length === 0 ? 'Add the company’s owners.' : bigOwners.some((o) => !o.taxIdLast4) ? `${bigOwners.filter((o) => !o.taxIdLast4).map((o) => o.name).join(', ')} still needs a tax ID.` : `${plural(owners.length, 'owner')} on file.`,
    },
    {
      key: 'questions', stage: 'details', title: 'Questions about the year', done: unanswered === 0 && !researchMissing,
      detail: unanswered === 0 ? (researchMissing ? 'Finish the R&D credit questions.' : 'All answered.') : `${plural(unanswered, 'question')} left.`,
    },
    { key: 'states', stage: 'details', title: 'Where the company does business', done: answers.states !== null, detail: answers.states === null ? 'List the states with people, property or sales.' : answers.states.length === 0 ? 'No states listed.' : answers.states.map((s) => US_STATES[s.state]).join(', ') + '.' },
    {
      key: 'returns', stage: 'details', title: 'Returns confirmed', done: openReturns.length === 0,
      detail: openReturns.length === 0 ? `${plural(returns.filter((r) => r.handling !== 'not_needed').length, 'return')} to file.` : `${openReturns.map((r) => `${r.jurisdiction} ${r.form}`).join(', ')} ${openReturns.length === 1 ? 'needs' : 'need'} an answer.`,
    },
    {
      key: 'preparer', stage: 'details', title: 'Tax professional chosen', done: !!row?.preparer_email && !!preparerRow?.joined,
      detail: !row?.preparer_email ? 'Name the enrolled agent, CPA or attorney who will review and file.' : preparerRow?.joined ? `${row.preparer_name} can see this year’s return.` : `${row.preparer_name} has not joined yet. Invite them in Settings.`,
    },
    {
      key: 'mapped', stage: 'prepare', title: 'Every account on a line of the return', done: unmapped.length === 0 && holding.length === 0,
      detail: unmapped.length + holding.length === 0 ? `${plural(mappings.length, 'account')} placed.` : `${plural(unmapped.length + holding.length, 'account')} to check.`,
    },
    ...(claims
      ? [{ key: 'research', stage: 'prepare' as const, title: 'R&D projects decided', done: draftProjects === 0 && rdProjects.length > 0, detail: rdProjects.length === 0 ? 'Add the projects the credit is for.' : draftProjects ? `${plural(draftProjects, 'project')} still to decide.` : `${plural(qualified.size, 'qualified project')}.` }]
      : []),
  ];

  const attention: string[] = [];
  if (answers.ownershipChanged) attention.push('More than half the ownership changed hands in the last three years. That can limit past losses.');
  if (answers.oldSoftwareCosts) attention.push('Software or research costs from 2022 to 2024 are still being deducted over time. Decide whether to deduct what is left now.');
  if (answers.foreignAccounts) attention.push('The company has an account outside the US. It may need to file an FBAR on its own.');
  if (owners.some((o) => !o.usPerson)) attention.push('An owner is not a US person. Check whether a foreign ownership form is needed.');
  if (answers.openingNote) attention.push(`Opening balances: ${answers.openingNote}`);
  if (grossReceipts >= 50_000_000 && at('12') > 0) attention.push('Sales are $500,000 or more, so officer pay needs its own form, 1125-E.');
  if ((answers.officerPay ?? 0) > officerPay) attention.push('Officer pay is more than the wages in the books. Check where it was recorded.');
  if (at('20') > 0) attention.push('Depreciation is the figure in the books. Replace it with tax depreciation if it differs.');
  if (california) attention.push('California’s estimate starts from federal income. California’s own differences still have to be applied.');
  if (estimate.credit > 0 && estimate.credit > estimate.againstIncomeTax + estimate.againstPayrollTax) attention.push(`${usd(estimate.carriedForward)} of R&D credit carries forward.`);

  // ---- what is frozen
  const figures: TaxFigures = {
    bookIncome: books.bookIncome, adjustments: adjusted, federal, grossReceipts, totalAssets: books.totalAssets,
    lines: [...totals.values()].filter((l) => l.amount !== 0 || l.accounts.length > 0), delaware, california,
  };
  const booksHash = digest({ year, rows: books.rows.map((r) => [r.id, r.code, r.name, r.type, r.amount, r.opening]) });
  const snapshot: Record<string, unknown> = {
    year,
    company: { ...details, einLast4: profile?.ein_last4 ?? null, einChangedAt: profile?.ein_changed_at ? new Date(profile.ein_changed_at).toISOString() : null },
    owners, answers, figures, attention,
    trialBalance: mappings.map((m) => ({ code: m.code, name: m.name, type: m.type, amount: m.amount, opening: books.rows.find((r) => r.id === m.accountId)!.opening, line: m.line })),
    adjustments: adjustments.map(({ id, label, amount, reason, status, automatic: a }) => ({ id, label, amount, reason, status, automatic: a })),
    rd: claims ? { projects: rdProjects.map(({ decidedBy: _, ...p }) => p), costs: rdCosts, estimate } : null,
    returns: returns.map((r) => ({ key: r.key, form: r.form, jurisdiction: r.jurisdiction, handling: r.handling, confirmed: r.confirmed, answers: r.answers, tax: r.tax, amountDue: r.amountDue })),
  };
  const hash = digest(snapshot);

  const closed = checks.filter((c) => c.stage === 'books').every((c) => c.done);
  const pack: TaxPackageView | null = pkg
    ? {
        id: pkg.id, version: pkg.version, createdBy: pkg.created_by, createdAt: new Date(pkg.created_at).toISOString(), hash: pkg.hash,
        state: pkg.books_hash !== booksHash || !closed ? 'books' : pkg.hash !== hash ? 'changed' : 'current',
        review: pkg.review ?? null, signature: pkg.signature ?? null,
      }
    : null;

  const left = (stage: TaxCheck['stage']) => checks.some((c) => c.stage === stage && !c.done);
  const ours = returns.filter((r) => r.handling === 'ducat');
  const filed = returns.find((r) => r.key === 'US')?.status;
  // once the federal return has gone in, later changes to the books do not undo that
  const inFiling = filed === 'filed' || filed === 'accepted' || (filed === 'rejected' && pack?.state === 'current' && !!pack.signature);
  const locked = filed === 'filed' || filed === 'accepted';
  // what was filed is what was signed, so that is what is shown from then on, whatever the books do next
  const signed = locked && pkg?.signature ? (pkg.snapshot as { figures: TaxFigures; returns: Pick<TaxReturnView, 'key' | 'tax' | 'amountDue'>[]; adjustments: Pick<TaxAdjustment, 'id' | 'amount'>[] }) : null;
  const stage: TaxStage = inFiling
    ? ours.every((r) => r.status === 'accepted' || (r.key === 'DE-franchise' && r.status === 'filed')) ? 'done' : 'file'
    : left('books') ? 'books'
    : left('details') ? 'details'
    : left('prepare') || !pack || pack.state === 'books' ? 'prepare'
    : !pack.review || pack.state === 'changed' ? 'review'
    : !pack.signature ? 'sign'
    : 'file';

  const thisYear = Number(isoDate().slice(0, 4));
  const from = Math.max(FIRST_TAX_YEAR, started ? Number(started.slice(0, 4)) : thisYear - 1);
  const years: number[] = [];
  for (let y = thisYear; y >= Math.min(from, thisYear, year); y--) years.push(y);

  const view: TaxYearView = {
    year,
    years,
    stage,
    can: { edit: editor && !locked, decide: (editor || preparer) && !locked, review: preparer && !locked, sign: editor && ctx.role === 'owner' && !locked, file: preparer, pay: editor },
    details: { ...details, legalName: details.legalName ?? null },
    einLast4: profile?.ein_last4 ?? null,
    owners,
    answers,
    preparer: row?.preparer_email ? { name: row.preparer_name ?? row.preparer_email, email: row.preparer_email, credential: row.preparer_credential, joined: !!preparerRow?.joined } : null,
    outOfScope,
    checks,
    returns: signed ? returns.map((r) => ({ ...r, ...signed.returns.filter((x) => x.key === r.key).map(({ tax, amountDue }) => ({ tax, amountDue }))[0] })) : returns,
    mappings,
    adjustments: signed ? adjustments.map((a) => ({ ...a, amount: signed.adjustments.find((x) => x.id === a.id)?.amount ?? a.amount })) : adjustments,
    attention,
    figures: signed ? signed.figures : figures,
    rd: { projects: rdProjects, costs: rdCosts, estimate, candidates },
    questions: questions.map((q) => ({
      id: q.id, body: q.body, askedBy: q.asked_by, askedAt: new Date(q.asked_at).toISOString(),
      answer: q.answer, answeredBy: q.answered_by, answeredAt: q.answered_at ? new Date(q.answered_at).toISOString() : null,
    })),
    documents: documents.map((f) => ({
      id: f.id, name: f.name, contentType: f.content_type, size: Number(f.size), uploadedBy: f.uploaded_by_name ?? null, createdAt: new Date(f.created_at).toISOString(), kind: f.tax_kind,
    })),
    package: pack,
    lineOptions: TAX_LINES,
    stateNames: US_STATES,
  };
  return { view, snapshot, hash, booksHash, computed: new Map(automatic.map((a) => [a.key, a.amount])) };
}

/** The year to open with: this one from October, when year-end work starts, and last year's return before that. */
export function defaultTaxYear(today = isoDate()): number {
  const year = Number(today.slice(0, 4));
  return Math.max(FIRST_TAX_YEAR, Number(today.slice(5, 7)) >= 10 ? year : year - 1);
}

/** Everything about one year's returns, for someone allowed to work on them. */
export async function getTaxYear(ctx: Ctx, year = defaultTaxYear()): Promise<TaxYearView> {
  assertYear(year);
  const who = await access(ctx, year);
  if (!who.editor && !who.preparer) fail('forbidden', NOT_YOURS);
  return (await work(ctx, year)).view;
}

/** Where a year's returns stand, safe for an agent: no tax ID, owner, document or private answer. */
export async function taxStatus(ctx: Ctx, year = defaultTaxYear()): Promise<TaxStatusSummary> {
  requireRead(ctx);
  if (ctx.role === 'viewer' || ctx.support) fail('forbidden', NOT_YOURS);
  const { view } = await work(ctx, year);
  return {
    year,
    stage: view.stage,
    outOfScope: view.outOfScope,
    openItems: view.checks.filter((c) => !c.done).map((c) => c.title),
    returns: view.returns.map((r) => ({ jurisdiction: r.jurisdiction, form: r.form, handling: r.handling, due: r.due, status: r.status })),
    accountsWaiting: view.mappings.filter((m) => m.amount !== 0 && (m.status === 'proposed' || m.status === 'unmapped')).map((m) => ({ code: m.code, name: m.name, suggestedLine: m.line })),
    adjustmentsWaiting: view.adjustments.filter((a) => a.status === 'proposed').map((a) => ({ label: a.label, amount: a.amount, reason: a.reason })),
    lines: TAX_LINES.map(({ key, label }) => ({ key, label })),
  };
}

// ------------------------------------------------------------------ details, owners and answers

export async function saveTaxDetails(ctx: Ctx, year: number, input: TaxDetailsInput): Promise<void> {
  const patch = detailsSchema.parse(input);
  await change(ctx, year, 'editor', async (tx) => {
    await tx.db.query(
      `insert into tax_profiles (company_id, details) values ($1, $2::jsonb)
       on conflict (company_id) do update set details = tax_profiles.details || excluded.details, updated_at = now()`,
      [tx.companyId, JSON.stringify(patch)],
    );
    await audit(tx, 'tax.details_changed', 'tax_year', String(year), { fields: Object.keys(patch) }, tx.db);
  });
}

const digits = (value: string): string => value.replace(/[\s-]/g, '');

/** Keep the company's EIN, sealed. Only its last four digits can be read back without asking. */
export async function setTaxEin(ctx: Ctx, year: number, ein: string): Promise<void> {
  const plain = digits(ein);
  if (!/^\d{9}$/.test(plain)) fail('validation', 'An EIN has nine digits.');
  await change(ctx, year, 'editor', async (tx) => {
    await tx.db.query(
      `insert into tax_profiles (company_id, ein, ein_last4, ein_changed_at) values ($1, $2, $3, now())
       on conflict (company_id) do update set ein = excluded.ein, ein_last4 = excluded.ein_last4, ein_changed_at = now(), updated_at = now()`,
      [tx.companyId, encryptCredentials({ id: plain }), plain.slice(-4)],
    );
    await audit(tx, 'tax.ein_changed', 'tax_year', String(year), undefined, tx.db);
  });
}

const ownerSchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a name.').max(200),
    title: text(100).default(null),
    shareBps: z.number().int().min(0).max(10_000),
    usPerson: z.boolean(),
    taxId: z.string().max(20).nullish(),
  })
  .strict();
export type TaxOwnerInput = z.input<typeof ownerSchema>;

export async function saveTaxOwner(ctx: Ctx, year: number, input: TaxOwnerInput, id?: string): Promise<void> {
  const o = ownerSchema.parse(input);
  const taxId = o.taxId ? digits(o.taxId) : null;
  if (taxId && !/^\d{9}$/.test(taxId)) fail('validation', 'A tax ID has nine digits.');
  await change(ctx, year, 'editor', async (tx) => {
    const [{ total }] = (await tx.db.query<{ total: number }>(
      `select coalesce(sum(share_bps), 0)::int as total from tax_owners where company_id = $1 and ($2::uuid is null or id <> $2::uuid)`,
      [tx.companyId, id ?? null],
    )) as [{ total: number }];
    if (total + o.shareBps > 10_000) fail('validation', 'The owners’ shares come to more than 100%.');
    const sealed = taxId ? encryptCredentials({ id: taxId }) : null;
    const rows = id
      ? await tx.db.query<{ id: string }>(
          `update tax_owners set name = $3, title = $4, share_bps = $5, us_person = $6, tax_id = coalesce($7, tax_id), tax_id_last4 = coalesce($8, tax_id_last4)
            where company_id = $1 and id = $2 returning id`,
          [tx.companyId, id, o.name, o.title, o.shareBps, o.usPerson, sealed, taxId?.slice(-4) ?? null],
        )
      : await tx.db.query<{ id: string }>(
          `insert into tax_owners (company_id, name, title, share_bps, us_person, tax_id, tax_id_last4) values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [tx.companyId, o.name, o.title, o.shareBps, o.usPerson, sealed, taxId?.slice(-4) ?? null],
        );
    if (!rows[0]) fail('not_found', 'No such owner.');
    await audit(tx, id ? 'tax.owner_changed' : 'tax.owner_added', 'tax_owner', rows[0]!.id, { taxIdChanged: !!taxId }, tx.db);
  });
}

export async function removeTaxOwner(ctx: Ctx, year: number, id: string): Promise<void> {
  await change(ctx, year, 'editor', async (tx) => {
    const [gone] = await tx.db.query(`delete from tax_owners where company_id = $1 and id = $2 returning id`, [tx.companyId, id]);
    if (!gone) fail('not_found', 'No such owner.');
    await audit(tx, 'tax.owner_removed', 'tax_owner', id, undefined, tx.db);
  });
}

/** Show a full tax ID to a person allowed to work on the return. Who looked, and at which, goes in the log first. */
export async function revealTaxId(ctx: Ctx, year: number, ownerId?: string): Promise<string> {
  return change(
    ctx,
    year,
    'worker',
    async (tx) => {
      const [row] = ownerId
        ? await tx.db.query<{ sealed: string | null }>(`select tax_id as sealed from tax_owners where company_id = $1 and id = $2`, [tx.companyId, ownerId])
        : await tx.db.query<{ sealed: string | null }>(`select ein as sealed from tax_profiles where company_id = $1`, [tx.companyId]);
      if (!row?.sealed) fail('not_found', 'There is no tax ID on file.');
      await audit(tx, 'tax.id_viewed', ownerId ? 'tax_owner' : 'tax_year', ownerId ?? String(year), undefined, tx.db);
      return decryptCredentials(row!.sealed).id!;
    },
    { afterFiling: true },
  );
}

export async function saveTaxAnswers(ctx: Ctx, year: number, input: TaxAnswersInput): Promise<void> {
  const patch = answersSchema.parse(input);
  await change(ctx, year, 'editor', async (tx, row) => {
    await tx.db.query(`update tax_years set answers = answers || $2::jsonb where id = $1`, [row.id, JSON.stringify(patch)]);
    await audit(tx, 'tax.answers_changed', 'tax_year', String(year), { fields: Object.keys(patch) }, tx.db);
  });
}

/** Name the professional who reviews and files. They get in by joining the company with that address, as a viewer. */
export async function setTaxPreparer(ctx: Ctx, year: number, input: { name: string; email: string } | null): Promise<void> {
  const p = input && z.object({ name: z.string().trim().min(1, 'Enter a name.').max(200), email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter an email address.')) }).parse(input);
  if (ctx.role !== 'owner') fail('forbidden', 'Only an admin can choose the tax professional.');
  await change(ctx, year, 'editor', async (tx, row) => {
    if (p) {
      const [owner] = await tx.db.query(
        `select 1 from users u join memberships m on m.user_id = u.id where m.company_id = $1 and m.role = 'owner' and lower(u.email) = $2`,
        [tx.companyId, p.email],
      );
      if (owner) fail('validation', 'The tax professional has to be someone other than an admin of the company.');
    }
    await tx.db.query(`update tax_years set preparer_name = $2, preparer_email = $3, preparer_credential = null where id = $1`, [row.id, p?.name ?? null, p?.email ?? null]);
    await audit(tx, p ? 'tax.preparer_chosen' : 'tax.preparer_removed', 'tax_year', String(year), p ? { name: p.name } : undefined, tx.db);
  });
}

// ------------------------------------------------------------------ returns

/** Agree that a return is needed or not, and answer what it alone asks. */
export async function saveTaxReturn(
  ctx: Ctx,
  year: number,
  key: string,
  input: { handling?: TaxReturnView['handling']; answers?: Record<string, unknown> },
): Promise<void> {
  if (!['US', 'DE-franchise'].includes(key) && !(key in US_STATES)) fail('validation', 'No such return.');
  const ours = key === 'US' || key === 'DE-franchise' || key === 'CA';
  if (key === 'US' && input.handling === 'not_needed') fail('validation', 'Every corporation files a federal return.');
  if (!ours && input.handling === 'ducat') fail('validation', `Ducat does not prepare ${US_STATES[key]}’s return yet. Another preparer has to.`);
  const own = input.answers ? (RETURN_ANSWERS[key] ?? z.object({}).strict()).parse(input.answers) : {};
  await change(ctx, year, 'editor', async (tx, row) => {
    await tx.db.query(
      `insert into tax_returns (company_id, tax_year_id, key, handling, answers, confirmed_by) values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (tax_year_id, key) do update
         set handling = coalesce($7, tax_returns.handling), answers = tax_returns.answers || excluded.answers, confirmed_by = excluded.confirmed_by, confirmed_at = now()`,
      [tx.companyId, row.id, key, input.handling ?? (ours ? 'ducat' : 'other_preparer'), JSON.stringify(own), tx.actor.label, input.handling ?? null],
    );
    await audit(tx, 'tax.return_confirmed', 'tax_return', key, { year, handling: input.handling, fields: Object.keys(own) }, tx.db);
  });
}

// ------------------------------------------------------------------ accounts onto lines

async function checkLine(ctx: Ctx, accountId: string, line: string): Promise<void> {
  const [a] = await ctx.db.query<{ type: AccountType; code: string; name: string }>(`select type, code, name from accounts where company_id = $1 and id = $2`, [ctx.companyId, accountId]);
  if (!a) fail('not_found', 'No such account.');
  if (HOLDING_CODES.includes(a!.code)) fail('validation', `${a!.name} is a holding account. Give what is in it a real category instead.`);
  if (!lineFits(a!.type, line)) fail('validation', `${a!.name} cannot go on that line.`);
}

/** Put accounts on their lines. A person's choice stands for later years too, until it is changed. */
export async function approveTaxMappings(ctx: Ctx, year: number, rows: { accountId: string; line: string }[]): Promise<void> {
  if (rows.length === 0) fail('validation', 'Choose at least one account.');
  await change(ctx, year, 'worker', async (tx) => {
    for (const r of rows) {
      await checkLine(tx, r.accountId, r.line);
      await tx.db.query(
        `insert into tax_mappings (company_id, account_id, line, status, decided_by) values ($1, $2, $3, 'approved', $4)
         on conflict (company_id, account_id) do update set line = excluded.line, status = 'approved', reason = null, decided_by = excluded.decided_by, decided_at = now()`,
        [tx.companyId, r.accountId, r.line, tx.actor.label],
      );
    }
    await audit(tx, 'tax.accounts_mapped', 'tax_year', String(year), { accounts: rows }, tx.db);
  });
}

/** An agent's suggestion of where an account goes. It changes nothing a person has approved. */
export async function proposeTaxMapping(ctx: Ctx, input: { accountId: string; line: string; reason: string }): Promise<void> {
  requirePropose(ctx);
  if (!taxLine(input.line)) fail('validation', 'No such line.');
  await checkLine(ctx, input.accountId, input.line);
  const [row] = await ctx.db.query(
    `insert into tax_mappings (company_id, account_id, line, status, reason, decided_by) values ($1, $2, $3, 'proposed', $4, $5)
     on conflict (company_id, account_id) do update set line = excluded.line, reason = excluded.reason, decided_by = excluded.decided_by, decided_at = now()
       where tax_mappings.status = 'proposed'
     returning account_id`,
    [ctx.companyId, input.accountId, input.line, input.reason.trim().slice(0, 500), ctx.actor.label],
  );
  if (!row) fail('conflict', 'A person has already placed this account.');
  await audit(ctx, 'tax.mapping_proposed', 'account', input.accountId, { line: input.line });
}

// ------------------------------------------------------------------ adjustments

const adjustmentSchema = z.object({
  label: z.string().trim().min(1, 'Say what it is.').max(200),
  amount: z.number().int().refine((n) => n !== 0, 'Enter an amount.'),
  reason: z.string().trim().min(1, 'Say why.').max(2000),
});
export type TaxAdjustmentInput = z.input<typeof adjustmentSchema>;

/** Suggest a difference between the books and the return. It waits for a person, whoever suggests it. */
export async function proposeTaxAdjustment(ctx: Ctx, year: number, input: TaxAdjustmentInput): Promise<void> {
  const a = adjustmentSchema.parse(input);
  const insert = async (tx: Ctx, yearId: string) => {
    await tx.db.query(
      `insert into tax_adjustments (company_id, tax_year_id, label, amount, reason, status, proposed_by) values ($1, $2, $3, $4, $5, 'proposed', $6)`,
      [tx.companyId, yearId, a.label, a.amount, a.reason, tx.actor.label],
    );
    await audit(tx, 'tax.adjustment_proposed', 'tax_year', String(year), a, tx.db);
  };
  if (isPerson(ctx)) return change(ctx, year, 'worker', (tx, row) => insert(tx, row.id));
  requirePropose(ctx);
  assertYear(year);
  const row = await yearRow(ctx, year);
  if (!row) fail('conflict', 'A person has to start this year’s taxes in Ducat first.');
  const [filed] = await ctx.db.query(`select 1 from tax_returns where tax_year_id = $1 and key = 'US' and status in ('filed', 'accepted')`, [row!.id]);
  if (filed) fail('conflict', `The ${year} federal return has been filed.`);
  await insert(ctx, row!.id);
}

/** A person's decision on an adjustment, with their own amount if they change it. */
export async function decideTaxAdjustment(ctx: Ctx, year: number, id: string, input: { status: 'approved' | 'declined' | 'proposed'; amount?: number; reason?: string }): Promise<void> {
  if (input.amount !== undefined && !Number.isSafeInteger(input.amount)) fail('validation', 'Enter an amount.');
  if (input.amount !== undefined && !input.reason?.trim()) fail('validation', 'Say why the amount is different.');
  await change(ctx, year, 'worker', async (tx, row) => {
    const { view, computed } = await work(tx, year);
    const a = view.adjustments.find((x) => x.id === id);
    if (!a) fail('not_found', 'No such adjustment.');
    const amount = input.amount ?? a!.amount;
    const reason = input.reason?.trim().slice(0, 2000) || a!.reason;
    const by = input.status === 'proposed' ? null : tx.actor.label;
    if (a!.automatic) {
      const key = id.slice('auto:'.length);
      await tx.db.query(
        `insert into tax_adjustments (company_id, tax_year_id, auto_key, computed, label, amount, reason, status, proposed_by, decided_by, decided_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'Ducat', $9, now())
         on conflict (tax_year_id, auto_key) do update
           set computed = excluded.computed, label = excluded.label, amount = excluded.amount, reason = excluded.reason, status = excluded.status,
               decided_by = excluded.decided_by, decided_at = now()`,
        [tx.companyId, row.id, key, computed.get(key), a!.label, amount, reason, input.status, by],
      );
    } else {
      await tx.db.query(
        `update tax_adjustments set amount = $3, reason = $4, status = $5, decided_by = $6, decided_at = now() where company_id = $1 and id = $2`,
        [tx.companyId, id, amount, reason, input.status, by],
      );
    }
    await audit(tx, `tax.adjustment_${input.status}`, 'tax_adjustment', id, { year, label: a!.label, amount, reason }, tx.db);
  });
}

// ------------------------------------------------------------------ research

const projectSchema = z
  .object({ name: z.string().trim().min(1, 'Name the project.').max(200), uncertainty: z.string().trim().max(4000), experiments: z.string().trim().max(4000), evidence: z.string().trim().max(4000) })
  .strict();
export type TaxRdProjectInput = z.input<typeof projectSchema>;

/** Describe a project. Changing what it says sends it back to be decided again. */
export async function saveTaxRdProject(ctx: Ctx, year: number, input: TaxRdProjectInput, id?: string): Promise<void> {
  const p = projectSchema.parse(input);
  await change(ctx, year, 'worker', async (tx, row) => {
    const values = [tx.companyId, row.id, p.name, p.uncertainty, p.experiments, p.evidence];
    const [saved] = id
      ? await tx.db.query<{ id: string }>(
          `update tax_rd_projects set name = $3, uncertainty = $4, experiments = $5, evidence = $6, status = 'draft', decided_by = null, decided_at = null
            where company_id = $1 and tax_year_id = $2 and id = $7 returning id`,
          [...values, id],
        )
      : await tx.db.query<{ id: string }>(`insert into tax_rd_projects (company_id, tax_year_id, name, uncertainty, experiments, evidence) values ($1, $2, $3, $4, $5, $6) returning id`, values);
    if (!saved) fail('not_found', 'No such project.');
    await audit(tx, id ? 'tax.project_changed' : 'tax.project_added', 'tax_rd_project', saved!.id, { year, name: p.name }, tx.db);
  });
}

/** A person says whether a project qualifies. It needs what was uncertain, what was tried, and something to show for it. */
export async function decideTaxRdProject(ctx: Ctx, year: number, id: string, status: 'qualified' | 'excluded' | 'draft'): Promise<void> {
  await change(ctx, year, 'worker', async (tx, row) => {
    const [p] = await tx.db.query<Record<string, any>>(`select * from tax_rd_projects where company_id = $1 and tax_year_id = $2 and id = $3`, [tx.companyId, row.id, id]);
    if (!p) fail('not_found', 'No such project.');
    if (status === 'qualified' && (!p!.uncertainty || !p!.experiments || !p!.evidence)) {
      fail('validation', 'Say what was uncertain, what was tried, and where the records are, before a project can qualify.');
    }
    await tx.db.query(`update tax_rd_projects set status = $2, decided_by = $3, decided_at = now() where id = $1`, [id, status, status === 'draft' ? null : tx.actor.label]);
    await audit(tx, `tax.project_${status}`, 'tax_rd_project', id, { year, name: p!.name }, tx.db);
  });
}

export async function removeTaxRdProject(ctx: Ctx, year: number, id: string): Promise<void> {
  await change(ctx, year, 'worker', async (tx, row) => {
    const [gone] = await tx.db.query<{ name: string }>(`delete from tax_rd_projects where company_id = $1 and tax_year_id = $2 and id = $3 returning name`, [tx.companyId, row.id, id]);
    if (!gone) fail('not_found', 'No such project.');
    await audit(tx, 'tax.project_removed', 'tax_rd_project', id, { year, name: gone!.name }, tx.db);
  });
}

const costSchema = z
  .object({
    projectId: z.uuid(),
    kind: z.enum(['wages', 'contractors', 'supplies', 'cloud']),
    label: z.string().trim().min(1, 'Say whose pay or what it was.').max(200),
    amount: cents,
    shareBps: z.number().int().min(0).max(10_000),
    evidence: z.string().trim().min(1, 'Say what the share is based on, such as a time record.').max(2000),
  })
  .strict();
export type TaxRdCostInput = z.input<typeof costSchema>;

export async function addTaxRdCost(ctx: Ctx, year: number, input: TaxRdCostInput): Promise<void> {
  const c = costSchema.parse(input);
  await change(ctx, year, 'worker', async (tx, row) => {
    const [project] = await tx.db.query(`select 1 from tax_rd_projects where tax_year_id = $1 and id = $2`, [row.id, c.projectId]);
    if (!project) fail('not_found', 'No such project.');
    const [saved] = await tx.db.query<{ id: string }>(
      `insert into tax_rd_costs (company_id, tax_year_id, project_id, kind, label, amount, share_bps, evidence, added_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
      [tx.companyId, row.id, c.projectId, c.kind, c.label, c.amount, c.shareBps, c.evidence, tx.actor.label],
    );
    await audit(tx, 'tax.research_cost_added', 'tax_rd_cost', saved!.id, { year, kind: c.kind, amount: c.amount, shareBps: c.shareBps }, tx.db);
  });
}

export async function removeTaxRdCost(ctx: Ctx, year: number, id: string): Promise<void> {
  await change(ctx, year, 'worker', async (tx, row) => {
    const [gone] = await tx.db.query(`delete from tax_rd_costs where company_id = $1 and tax_year_id = $2 and id = $3 returning id`, [tx.companyId, row.id, id]);
    if (!gone) fail('not_found', 'No such cost.');
    await audit(tx, 'tax.research_cost_removed', 'tax_rd_cost', id, { year }, tx.db);
  });
}

// ------------------------------------------------------------------ questions

export async function askTaxQuestion(ctx: Ctx, year: number, body: string): Promise<void> {
  const q = body.trim();
  if (!q || q.length > 4000) fail('validation', 'Write a question of up to 4,000 characters.');
  await change(ctx, year, 'worker', async (tx, row) => {
    const [saved] = await tx.db.query<{ id: string }>(`insert into tax_questions (company_id, tax_year_id, body, asked_by) values ($1, $2, $3, $4) returning id`, [tx.companyId, row.id, q, tx.actor.label]);
    await audit(tx, 'tax.question_asked', 'tax_question', saved!.id, { year }, tx.db);
  }, { afterFiling: true });
}

export async function answerTaxQuestion(ctx: Ctx, year: number, id: string, answerText: string): Promise<void> {
  const a = answerText.trim();
  if (!a || a.length > 4000) fail('validation', 'Write an answer of up to 4,000 characters.');
  await change(ctx, year, 'worker', async (tx, row) => {
    const [saved] = await tx.db.query(
      `update tax_questions set answer = $3, answered_by = $4, answered_at = now() where tax_year_id = $1 and id = $2 returning id`,
      [row.id, id, a, tx.actor.label],
    );
    if (!saved) fail('not_found', 'No such question.');
    await audit(tx, 'tax.question_answered', 'tax_question', id, { year }, tx.db);
  }, { afterFiling: true });
}

// ------------------------------------------------------------------ package, review, signature

async function freeze(tx: Ctx, row: YearRow, w: Work): Promise<string> {
  const [pkg] = await tx.db.query<{ id: string; version: number }>(
    `insert into tax_packages (company_id, tax_year_id, version, snapshot, hash, books_hash, created_by)
     values ($1, $2, (select coalesce(max(version), 0) + 1 from tax_packages where tax_year_id = $2), $3::jsonb, $4, $5, $6) returning id, version`,
    [tx.companyId, row.id, JSON.stringify(w.snapshot), w.hash, w.booksHash, tx.actor.label],
  );
  await audit(tx, 'tax.package_prepared', 'tax_package', pkg!.id, { year: row.year, version: pkg!.version, hash: w.hash }, tx.db);
  return pkg!.id;
}

function assertReady(view: TaxYearView): void {
  if (view.outOfScope.length) fail('conflict', `Ducat cannot prepare this return: ${view.outOfScope.join(' ')}`);
  const open = view.checks.filter((c) => !c.done);
  if (open.length) fail('conflict', `Not ready yet: ${open.map((c) => c.title.toLowerCase()).join('; ')}.`);
}

/** Freeze the figures as they stand and hand them to the professional. */
export async function prepareTaxPackage(ctx: Ctx, year: number): Promise<void> {
  await change(ctx, year, 'editor', async (tx, row) => {
    const w = await work(tx, year);
    assertReady(w.view);
    if (w.view.package?.state === 'current') fail('conflict', 'This package is already up to date.');
    await freeze(tx, row, w);
  });
}

/**
 * The professional's approval of the figures. Their own decisions on adjustments are part of it, so when those
 * moved a figure the result is frozen as a new version and that is what they approve.
 */
export async function reviewTaxPackage(ctx: Ctx, year: number, input: { packageId: string; credential: 'ea' | 'cpa' | 'attorney'; confirm: boolean; expectedDue: number }): Promise<void> {
  if (!input.confirm) fail('validation', 'Confirm that you have reviewed the return.');
  if (!['ea', 'cpa', 'attorney'].includes(input.credential)) fail('validation', 'Choose your credential.');
  await change(ctx, year, 'preparer', async (tx, row) => {
    const w = await work(tx, year);
    assertReady(w.view);
    const pkg = w.view.package;
    if (!pkg || pkg.state === 'books') fail('conflict', 'The books changed since this package was made. Ask for a new one.');
    if (pkg!.id !== input.packageId || w.view.figures.federal.due !== input.expectedDue) fail('conflict', 'The figures changed while you were looking at them. Check them again.');
    if (w.view.adjustments.some((a) => a.status === 'proposed')) fail('conflict', 'Decide every adjustment first.');
    if (w.view.questions.some((q) => q.answer === null)) fail('conflict', 'A question is still waiting for an answer.');
    if (pkg!.review && pkg!.state === 'current') fail('conflict', 'This package is already approved.');
    const id = pkg!.state === 'current' ? pkg!.id : await freeze(tx, row, w);
    const review: TaxReview = { by: tx.actor.label, credential: input.credential, at: new Date().toISOString() };
    await tx.db.query(`update tax_packages set review = $2::jsonb where id = $1`, [id, JSON.stringify({ ...review, userId: tx.userId })]);
    await tx.db.query(`update tax_years set preparer_credential = $2 where id = $1`, [row.id, input.credential]);
    await audit(tx, 'tax.package_reviewed', 'tax_package', id, { year, credential: input.credential }, tx.db);
  });
}

/** An officer's approval of the exact package the professional approved. Never an agent, and never that professional. */
export async function signTaxPackage(
  ctx: Ctx,
  year: number,
  input: { packageId: string; hash: string; name: string; title: string; examined: boolean; authorize: boolean },
): Promise<void> {
  const name = input.name.trim();
  const title = input.title.trim();
  if (!input.examined || !input.authorize) fail('validation', 'Tick both statements to sign.');
  if (!name || !title || name.length > 200 || title.length > 100) fail('validation', 'Enter your full name and your title.');
  if (ctx.role !== 'owner') fail('forbidden', 'Only an admin who is an officer of the company can sign.');
  await change(ctx, year, 'editor', async (tx, _row, who) => {
    if (who.preparer) fail('forbidden', 'The tax professional cannot also sign for the company.');
    const { view } = await work(tx, year);
    const pkg = view.package;
    if (!pkg?.review) fail('conflict', 'The tax professional has not approved this return yet.');
    if (pkg!.state !== 'current' || pkg!.id !== input.packageId || pkg!.hash !== input.hash) fail('conflict', 'The return changed since you opened it. Read it again before signing.');
    if (pkg!.signature) fail('conflict', 'This return is already signed.');
    const signature: TaxSignature = { by: tx.actor.label, name, title, at: new Date().toISOString() };
    await tx.db.query(`update tax_packages set signature = $2::jsonb where id = $1`, [pkg!.id, JSON.stringify({ ...signature, userId: tx.userId, hash: pkg!.hash })]);
    await audit(tx, 'tax.package_signed', 'tax_package', pkg!.id, { year, version: pkg!.version, hash: pkg!.hash, name, title }, tx.db);
  });
}

// ------------------------------------------------------------------ filing

const filingSchema = z
  .object({
    status: z.enum(['extension', 'filed', 'accepted', 'rejected', 'paid']),
    on: z.iso.date(),
    confirmation: z.string().trim().max(200).default(''),
    note: text(2000).default(null),
    /** The professional holds the officer's signed Form 8879-CORP. */
    signedForm: z.boolean().default(false),
  })
  .strict();
export type TaxFilingInput = z.input<typeof filingSchema>;

/**
 * Record what happened with a return outside Ducat. The income tax returns Ducat prepared need the
 * professional's approval and the officer's signature first; a filing without both is refused.
 */
export async function recordTaxFiling(ctx: Ctx, year: number, key: string, input: TaxFilingInput): Promise<void> {
  const f = filingSchema.parse(input);
  if (f.on > isoDate()) fail('validation', 'That date is in the future.');
  if (['extension', 'filed', 'accepted'].includes(f.status) && !f.confirmation) fail('validation', 'Enter the confirmation number.');
  if (f.status === 'rejected' && !f.note) fail('validation', 'Say why it was rejected.');
  await change(
    ctx,
    year,
    'worker',
    async (tx, row, who) => {
      const { view } = await work(tx, year);
      const r = view.returns.find((x) => x.key === key);
      if (!r || !r.confirmed || r.handling === 'not_needed') fail('conflict', 'Confirm that this return is needed first.');
      const prepared = r!.handling === 'ducat' && key !== 'DE-franchise';
      const by = tx.actor.label;
      const entry = { filedOn: f.on, confirmation: f.confirmation, by };
      const set = (sql: string, ...values: unknown[]) => tx.db.query(`update tax_returns set ${sql} where tax_year_id = $1 and key = $2`, [row.id, key, ...values]);
      if (f.status === 'extension') {
        if (!r!.extendedDue) fail('validation', 'There is no extension to file for this return.');
        if (r!.status !== 'open') fail('conflict', 'This return has already been filed.');
        if (f.on > r!.due!) fail('validation', 'An extension has to be filed by the original due date.');
        await set('extension = $3::jsonb', JSON.stringify(entry));
      } else if (f.status === 'paid') {
        if (!who.editor) fail('forbidden', 'The company records its own payments.');
        await set('paid_on = $3::date', f.on);
      } else if (f.status === 'filed') {
        if (r!.status === 'filed' || r!.status === 'accepted') fail('conflict', 'This return has already been filed.');
        if (f.on <= `${year}-12-31`) fail('validation', `The ${year} return cannot have been filed before the year ended.`);
        if (prepared) {
          if (!who.preparer) fail('forbidden', 'The tax professional files this return and records it here.');
          const pkg = view.package;
          // the other returns go out on the version the federal one was filed on
          const federalIn = ['filed', 'accepted'].includes(view.returns.find((x) => x.key === 'US')!.status);
          if (!pkg?.review || !pkg.signature || (pkg.state !== 'current' && !federalIn)) {
            fail('conflict', 'This return needs the professional’s approval and an officer’s signature on the current figures before it is filed.');
          }
          if (key === 'US' && !f.signedForm) fail('validation', 'Confirm that you hold the signed Form 8879-CORP.');
        }
        await set(`status = 'filed', filing = $3::jsonb`, JSON.stringify({ ...entry, note: f.note }));
      } else {
        if (r!.status !== 'filed') fail('conflict', 'Record the filing first.');
        if (prepared && !who.preparer) fail('forbidden', 'The tax professional records the agency’s answer.');
        if (f.on < r!.filing!.filedOn) fail('validation', 'The answer cannot come before the filing.');
        await set('status = $3, filing = $4::jsonb', f.status, JSON.stringify({ ...r!.filing, confirmation: f.confirmation || r!.filing!.confirmation, note: f.note }));
      }
      await audit(tx, `tax.return_${f.status}`, 'tax_return', key, { year, on: f.on, confirmation: f.confirmation, signedForm: f.signedForm || undefined }, tx.db);
    },
    { afterFiling: true },
  );
}

/** The latest frozen package, for the professional's software. It holds the last four digits of tax IDs, never the whole. */
export async function downloadTaxPackage(ctx: Ctx, year: number): Promise<{ version: number; hash: string; createdAt: string; review: TaxReview | null; signature: TaxSignature | null; snapshot: any }> {
  const who = await access(ctx, year);
  if (!who.editor && !who.preparer) fail('forbidden', NOT_YOURS);
  const [pkg] = who.row
    ? await ctx.db.query<Record<string, any>>(`select * from tax_packages where company_id = $1 and tax_year_id = $2 order by version desc limit 1`, [ctx.companyId, who.row.id])
    : [];
  if (!pkg) fail('not_found', 'No package has been prepared yet.');
  await audit(ctx, 'tax.package_downloaded', 'tax_package', pkg!.id, { year, version: pkg!.version });
  return { version: pkg!.version, hash: pkg!.hash, createdAt: new Date(pkg!.created_at).toISOString(), review: pkg!.review, signature: pkg!.signature, snapshot: pkg!.snapshot };
}

// ------------------------------------------------------------------ documents

export const TAX_DOCUMENT_KINDS = [
  'ein_letter', 'certificate', 'prior_return', 'cap_table', 'payroll_report', 'draft_return', 'signed_form', 'filed_return', 'acknowledgment', 'research_records', 'other',
] as const;

export const taxDocumentKey = (companyId: string, year: number, fileId: string): string => `companies/${companyId}/taxes/${year}/${fileId}`;

/** Check before the upload, so nothing is stored for someone who may not add it. */
export async function requireTaxWorker(ctx: Ctx, year: number, kind: string): Promise<void> {
  assertYear(year);
  if (!(TAX_DOCUMENT_KINDS as readonly string[]).includes(kind)) fail('validation', 'No such kind of document.');
  const who = await access(ctx, year);
  if (!who.editor && !who.preparer) fail('forbidden', NOT_YOURS);
}

export async function addTaxDocument(ctx: Ctx, year: number, kind: string, file: PutFile): Promise<void> {
  await requireTaxWorker(ctx, year, kind);
  await change(ctx, year, 'worker', async (tx, row) => {
    await tx.db.query(
      `insert into files (id, company_id, tax_year_id, tax_kind, purpose, name, content_type, size, storage_key, uploaded_by, wrapped_key)
       values ($1, $2, $3, $4, 'tax_document', $5, $6, $7, $8, $9, $10)`,
      [file.id, tx.companyId, row.id, kind, safeFileName(file.name), file.contentType, file.size, file.storageKey, tx.userId ?? null, file.wrappedKey],
    );
    await audit(tx, 'tax.document_added', 'file', file.id, { year, kind }, tx.db);
  }, { afterFiling: true });
}

export async function getTaxDocument(ctx: Ctx, year: number, id: string): Promise<FileLocation & { name: string }> {
  const who = await access(ctx, year);
  if (!who.editor && !who.preparer) fail('forbidden', NOT_YOURS);
  const [row] = await ctx.db.query<FileLocation & { name: string }>(
    `select id, name, storage_key as "storageKey", content_type as "contentType", wrapped_key as "wrappedKey"
       from files where company_id = $1 and id = $2 and purpose = 'tax_document' and tax_year_id = $3`,
    [ctx.companyId, id, who.row?.id ?? null],
  );
  if (!row) fail('not_found', 'No such document.');
  await audit(ctx, 'tax.document_viewed', 'file', id, { year });
  return row!;
}

/** Take a document off; the caller deletes its bytes. Records of a filing stay once the return is in. */
export async function removeTaxDocument(ctx: Ctx, year: number, id: string): Promise<string> {
  return change(ctx, year, 'worker', async (tx, row) => {
    const [gone] = await tx.db.query<{ storage_key: string; tax_kind: string }>(
      `delete from files where company_id = $1 and tax_year_id = $2 and id = $3 and purpose = 'tax_document' returning storage_key, tax_kind`,
      [tx.companyId, row.id, id],
    );
    if (!gone) fail('not_found', 'No such document.');
    await audit(tx, 'tax.document_removed', 'file', id, { year, kind: gone!.tax_kind }, tx.db);
    return gone!.storage_key;
  });
}
