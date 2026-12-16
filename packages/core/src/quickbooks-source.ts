import { createHash } from 'node:crypto';
import { parseCsv } from './connections';
import { fail } from './ctx';
import { parseMoney } from './money';

export interface QbLine {
  category: string;
  amount: number;
  className?: string;
  department?: string;
}

export interface QbRow {
  key: string;
  bank: string;
  date: string;
  reference: string;
  name: string;
  memo: string;
  amount: number;
  lines: QbLine[];
  issue?: string;
  version?: string;
  bankKind?: 'bank' | 'credit_card';
}

export interface QbSource {
  label: string;
  rows: QbRow[];
  warnings: string[];
  online?: { connectionId: string; from: string; to: string };
}

export const qbDigest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function qbDate(value: string): string {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(value);
  const day = us ? `${us[3]!.padStart(4, '20')}-${us[1]!.padStart(2, '0')}-${us[2]!.padStart(2, '0')}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day || day < '1900-01-01' || day > '2200-12-31') {
    fail('validation', 'Use a real date in YYYY-MM-DD or MM/DD/YYYY format.');
  }
  return day;
}

export function qbMoney(raw: string): number {
  if (!/^(?:[-+]?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?|\(\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?\))$/.test(raw)) {
    fail('validation', 'Use a dollar amount with at most two decimal places.');
  }
  const cents = parseMoney(raw);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > 1_000_000_000_000) fail('validation', 'Amount too large.');
  return cents;
}

const headerName = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const aliases = {
  date: ['date', 'transactiondate', 'txndate'],
  bank: ['account', 'accountname', 'bankaccount', 'paymentaccount', 'distributionaccount', 'accountfullname'],
  category: ['category', 'split', 'splitaccount', 'counteraccount', 'splitaccountfullname', 'categoryaccount'],
  name: ['name', 'payee', 'vendor', 'customer', 'merchant'],
  memo: ['memodescription', 'memo', 'description'],
  type: ['transactiontype', 'type', 'txntype'],
  id: ['transactionid', 'txnid', 'quickbooksid'],
  reference: ['num', 'number', 'refno', 'reference', 'checknumber'],
  debit: ['debit', 'debitamount'],
  credit: ['credit', 'creditamount'],
  amount: ['amount', 'signedamount'],
  currency: ['currency', 'currencycode'],
  className: ['class', 'classname'],
  department: ['location', 'department'],
};

// Read the bank section of a General Ledger or the bank side of a transaction register.
// A reference number is not a document ID. Repeated amounts without an ID stay separate.
export function quickBooksExport(csv: string, label: string): QbSource {
  if (csv.includes('\0') || csv.includes('\ufffd')) fail('validation', 'Save the export as UTF-8 CSV or XLSX.');
  const rows = parseCsv(csv);
  if (rows.length > 20_000) fail('validation', 'Export at most 20,000 rows at a time, a few years per file.');
  const header = rows.findIndex(r => r.some(v => aliases.date.includes(headerName(v))) &&
    r.some(v => [...aliases.debit, ...aliases.amount, ...aliases.credit].includes(headerName(v))));
  if (header < 0) fail('validation', 'Include Date, Account, Split or Category, and Amount or Debit and Credit in the export.');
  const fields = rows[header]!.map(headerName);
  const index = (key: keyof typeof aliases) => aliases[key].map(n => fields.indexOf(n)).find(i => i >= 0) ?? -1;
  const dc = index('debit') >= 0 && index('credit') >= 0;
  if (index('category') < 0 || (!dc && index('amount') < 0)) {
    fail('validation', 'Add a Split or Category column, and either signed Amount or both Debit and Credit.');
  }
  const result: QbSource = { label, warnings: [], rows: [] };
  const documents = new Map<string, QbRow>();
  const occurrences = new Map<string, number>();
  let section = '';
  for (let i = header + 1; i < rows.length; i++) {
    const row = rows[i]!.map(v => v.trim());
    const get = (key: keyof typeof aliases) => row[index(key)] ?? '';
    const first = row.find(Boolean) ?? '';
    if (/^(grand total|total(?: for)?(?:\s|$)|beginning balance|ending balance)/i.test(first)) {
      if (/^(grand total|total)/i.test(first)) section = '';
      continue;
    }
    if (row.filter(Boolean).length === 1 && !/^\d{1,4}[-/]/.test(first)) {
      section = first;
      continue;
    }
    if (headerName(get('date')) === fields[index('date')]) continue;
    if (!get('date') && row.some(v => /^(beginning|ending) balance$/i.test(v))) continue;
    try {
      if (row.some(v => v.length > 1000)) fail('validation', 'A field exceeds 1,000 characters.');
      const date = qbDate(get('date'));
      const bank = get('bank') || section || 'Exported account';
      const debit = dc && get('debit') ? qbMoney(get('debit')) : 0;
      const credit = dc && get('credit') ? qbMoney(get('credit')) : 0;
      if (dc && (debit < 0 || credit < 0 || (debit && credit))) fail('validation', 'Use one positive debit or credit per row.');
      const amount = dc ? debit - credit : qbMoney(get('amount'));
      const category = get('category');
      const type = get('type');
      const id = get('id');
      const name = get('name');
      const reference = get('reference') || id || `Row ${i + 1}`;
      const memo = get('memo');
      let issue: string | undefined;
      if (get('currency') && get('currency').toUpperCase() !== 'USD') issue = 'Only USD settlements are supported.';
      else if (!amount || /^void/i.test(memo)) issue = 'Zero or voided payment.';
      else if (type && !/^(expense|check|cheque|purchase|deposit|credit card (expense|charge|credit)|card (purchase|credit)|refund|credit|debit|cash expense)$/i.test(type)) {
        issue = `Review ${type} separately.`;
      } else if (!category || /^[-\s]*split[-\s]*$/i.test(category)) issue = 'Missing category or split detail.';
      const line: QbLine = { category, amount: Math.abs(amount), className: get('className') || undefined, department: get('department') || undefined };
      const identity = id ? [bank, type, id] : [bank, date, amount, name, type, get('reference')];
      const base = qbDigest(identity);
      const occurrence = occurrences.get(base) ?? 0;
      occurrences.set(base, occurrence + 1);
      const existing = id && documents.get(base);
      if (existing) {
        if (existing.date !== date || existing.name !== name || Math.sign(existing.amount) !== Math.sign(amount) ||
            existing.memo !== memo || existing.lines.length >= 50 || issue) {
          existing.issue = 'Inconsistent document lines. Review the source export.';
        }
        existing.amount += amount;
        existing.lines.push(line);
        continue;
      }
      const key = `file:${base}:${occurrence}`;
      const item: QbRow = { key, date, bank, reference, name, memo, amount, lines: [line], issue };
      if (id) documents.set(base, item);
      result.rows.push(item);
    } catch (error) {
      // A skipped line might be part of a split. Never offer the rest of that document as a whole.
      if (get('id')) fail('validation', `Check row ${i + 1}. ${(error as Error).message}`);
      result.warnings.push(`Row ${i + 1} · ${(error as Error).message}`);
    }
  }
  if (!result.rows.length) fail('validation', result.warnings[0] ?? 'No transactions were found in this export.');
  return result;
}
