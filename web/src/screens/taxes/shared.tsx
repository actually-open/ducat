import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { isoToday, parseMoney, type TaxReturnView, type TaxStage, type TaxYearView } from '@florin/shared';
import { decimal, formatMoney, fullDay } from '../../lib/format';
import { Icon } from '../../ui/Icon';
import { Button, cx, Input, Segmented, type Tone } from '../../ui/primitives';

export interface TaxContext {
  v: TaxYearView;
  /** Run a change, show the year it answers with, and say what happened. True when it worked. */
  act: (change: () => Promise<TaxYearView>, done?: string) => Promise<boolean>;
  busy: boolean;
  /** A page of this year: to('details'). */
  to: (page?: string) => string;
}

const Context = createContext<TaxContext | null>(null);
export const TaxProvider = Context.Provider;
export function useTaxes(): TaxContext {
  const value = useContext(Context);
  if (!value) throw new Error('useTaxes must be used inside Taxes');
  return value;
}

export const CREDENTIAL = { ea: 'enrolled agent', cpa: 'CPA', attorney: 'attorney' } as const;
export const usd = (minor: number, sign = false) => formatMoney(minor, 'USD', { sign });

/** One word for where a return stands, and how loudly to say it. */
export function standing(r: TaxReturnView, v: TaxYearView): { label: string; tone: Tone } {
  if (r.handling === 'not_needed') return { label: 'Not needed', tone: 'neutral' };
  if (r.status === 'accepted') return { label: 'Accepted', tone: 'pos' };
  if (r.status === 'rejected') return { label: 'Rejected', tone: 'neg' };
  if (r.status === 'filed') return { label: 'Filed', tone: 'pos' };
  if (!r.confirmed) return { label: 'Check this one', tone: 'warn' };
  if (r.missing.length) return { label: `${r.missing.length} ${r.missing.length === 1 ? 'question' : 'questions'} left`, tone: 'warn' };
  if (r.handling === 'other_preparer') return { label: 'Another preparer', tone: 'neutral' };
  if (r.key === 'DE-franchise') return { label: 'Ready to file', tone: 'accent' };
  const at: Record<TaxStage, string> = {
    books: 'Books not ready', details: 'Details to finish', prepare: 'Being prepared', review: 'With your professional', sign: 'Ready to sign', file: 'Ready to file', done: 'Ready to file',
  };
  return { label: at[v.stage], tone: v.stage === 'sign' || v.stage === 'file' ? 'accent' : 'neutral' };
}

/** Signed, and still good: nothing moved since, or the federal return already went out on it. */
export const isSigned = (v: TaxYearView): boolean =>
  !!v.package?.signature && (v.package.state === 'current' || v.returns.some((r) => r.key === 'US' && (r.status === 'filed' || r.status === 'accepted')));

/** Past its date, extension included, with nothing filed. */
export const isLate = (r: TaxReturnView): boolean => {
  const due = r.extension ? (r.extendedDue ?? r.due) : r.due;
  return due !== null && due < isoToday() && r.handling !== 'not_needed' && (r.status === 'open' || r.status === 'rejected');
};

const STAGES: { key: TaxStage; label: string; page: string }[] = [
  { key: 'books', label: 'Books', page: '' },
  { key: 'details', label: 'Details', page: 'details' },
  { key: 'prepare', label: 'Prepare', page: 'books' },
  { key: 'review', label: 'Review', page: 'review' },
  { key: 'sign', label: 'Sign', page: 'sign' },
  { key: 'file', label: 'File', page: 'returns/US' },
];

/** The order the work goes in, and where it has got to. */
export function Stages() {
  const { v, to } = useTaxes();
  const now = v.stage === 'done' ? STAGES.length : STAGES.findIndex((s) => s.key === v.stage);
  return (
    <ol className="tax-stages" aria-label="Progress">
      {STAGES.map((s, i) => (
        <li key={s.key} className={i < now ? 'is-done' : i === now ? 'is-now' : undefined} aria-current={i === now ? 'step' : undefined}>
          <Link to={to(s.page)}>
            <span>{i < now ? <Icon name="check" size={11} /> : i + 1}</span>
            {s.label}
          </Link>
        </li>
      ))}
    </ol>
  );
}

/** 1234567 as "12,345.67". */
const typed = (minor: number | null) => (minor === null ? '' : decimal(minor).replace(/\B(?=(\d{3})+(?!\d)(?=\.))/g, ','));

/** An amount, kept as typed until it is left; says so when it cannot be read. */
export function MoneyInput({ value, onSave, label, disabled, negative = false }: { value: number | null; onSave: (minor: number | null) => void; label: string; disabled?: boolean; negative?: boolean }) {
  const [text, setText] = useState(typed(value));
  const [bad, setBad] = useState(false);
  useEffect(() => setText(typed(value)), [value]);
  const leave = () => {
    const minor = text.trim() ? parseMoney(text) : null;
    const wrong = (text.trim() !== '' && minor === null) || (minor !== null && minor < 0 && !negative);
    setBad(wrong);
    if (!wrong && minor !== value) onSave(minor);
  };
  return (
    <span>
      <Input
        inputMode="decimal"
        aria-label={label}
        aria-invalid={bad || undefined}
        placeholder="0.00"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={leave}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      {bad && <span className="field-error">Enter an amount{negative ? '' : ' of zero or more'}.</span>}
    </span>
  );
}

export function YesNo({ label, hint, value, onChange, disabled }: { label: string; hint?: string; value: boolean | null; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <div className="tax-row">
      <div>
        {label}
        {hint && <small>{hint}</small>}
      </div>
      {disabled ? (
        <span>{value === null ? 'Not answered' : value ? 'Yes' : 'No'}</span>
      ) : (
        <Segmented
          label={label}
          items={[
            { key: 'yes', label: 'Yes' },
            { key: 'no', label: 'No' },
          ]}
          value={(value === null ? '' : value ? 'yes' : 'no') as 'yes' | 'no'}
          onChange={(k) => onChange(k === 'yes')}
        />
      )}
    </div>
  );
}

export function Row({ label, note, value, kind }: { label: ReactNode; note?: ReactNode; value: ReactNode; kind?: 'sum' | 'total' }) {
  return (
    <div className={cx('tax-row', kind && `is-${kind}`)}>
      <div>
        {label}
        {note && <small>{note}</small>}
      </div>
      <span className="num">{value}</span>
    </div>
  );
}

/** From the books to the tax, a line at a time. */
export function Computation() {
  const { v } = useTaxes();
  const { federal: f, bookIncome, adjustments } = v.figures;
  const labels = v.adjustments.filter((a) => a.status !== 'declined').map((a) => a.label.toLowerCase());
  const open = v.adjustments.filter((a) => a.status === 'proposed').length;
  return (
    <>
      <Row label={bookIncome < 0 ? 'Loss in your books' : 'Net income in your books'} value={usd(bookIncome)} />
      <Row label="Tax adjustments" note={labels.length ? `${labels.join(', ').replace(/^./, (c) => c.toUpperCase())}${open ? `. ${open} still to decide` : ''}` : 'None'} value={usd(adjustments, true)} />
      <Row label="Losses from earlier years" value={usd(-f.lossesUsed)} />
      <Row kind="sum" label="Taxable income" value={usd(f.taxable)} />
      <Row label="Federal tax at 21%" value={usd(f.tax)} />
      {f.credit > 0 && <Row label="R&D credit" note="Form 6765" value={usd(-f.credit)} />}
      <Row label={`Already paid for ${v.year}`} value={usd(-f.payments)} />
      <Row kind="total" label={f.due < 0 ? 'Overpaid' : 'Left to pay'} value={usd(Math.abs(f.due))} />
    </>
  );
}

export const DOCUMENT_KINDS: Record<string, string> = {
  ein_letter: 'EIN letter from the IRS',
  certificate: 'Certificate of incorporation',
  prior_return: 'Last year’s return',
  cap_table: 'Cap table',
  payroll_report: 'Payroll report for the year',
  research_records: 'R&D records',
  draft_return: 'Draft return',
  signed_form: 'Signed Form 8879-CORP',
  filed_return: 'Filed return',
  acknowledgment: 'Filing acknowledgment',
  other: 'Another document',
};

export const byLine = (who: string, at: string) => `${who}, ${fullDay(at.slice(0, 10))}`;

export function SaveBar({ dirty, onSave, label = 'Save' }: { dirty: boolean; onSave: () => void; label?: string }) {
  const { busy } = useTaxes();
  return (
    <div className="tax-foot">
      <Button variant="primary" disabled={!dirty} busy={busy && dirty} onClick={onSave}>
        {label}
      </Button>
    </div>
  );
}
