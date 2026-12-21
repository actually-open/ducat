import { Unzip, UnzipInflate } from 'fflate';

function parseXml(text: string): Document {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Unsupported workbook XML.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Could not read this Excel workbook. Try exporting as CSV.');
  return doc;
}

/**
 * Convert the first non-empty worksheet of an `.xlsx` workbook into CSV text in the browser.
 * Only reads worksheet cell values and shared strings — never executes macros or external links.
 */
export function xlsxToCsv(bytes: Uint8Array): string {
  const files = new Map<string, string>();
  let total = 0;
  let count = 0;
  const unzip = new Unzip((file) => {
    if (++count > 500 || /vbaProject|externalLinks/i.test(file.name)) {
      throw new Error('Use a plain Excel (.xlsx) export without macros or external links.');
    }
    if (!/^xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(file.name)) return;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    file.ondata = (error, data, done) => {
      if (error) throw error;
      total += data.length;
      if (total > 40_000_000) throw new Error('Workbook is too large. Split it into smaller exports.');
      text += decoder.decode(data, { stream: !done });
      if (done) files.set(file.name, text);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 4096) {
    unzip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  }

  const sheetKeys = [...files.keys()]
    .filter((k) => k.startsWith('xl/worksheets/'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (sheetKeys.length === 0) throw new Error('No worksheets found in this workbook.');

  const strings = [...parseXml(files.get('xl/sharedStrings.xml') ?? '<sst/>').querySelectorAll('si')].map(
    (n) => n.textContent ?? '',
  );
  const use1904 = /^(1|true)$/.test(
    parseXml(files.get('xl/workbook.xml') ?? '<workbook/>')
      .querySelector('workbookPr')
      ?.getAttribute('date1904') ?? '',
  );

  for (const key of sheetKeys) {
    const sheet = parseXml(files.get(key)!);
    const rows = sheet.querySelectorAll('row');
    if (rows.length === 0) continue;
    if (rows.length > 25_000) throw new Error('Workbook has more than 25,000 rows. Split it into smaller exports.');

    const dateColumns = new Set<number>();
    const output: string[] = [];
    let outputChars = 0;
    for (const row of rows) {
      const fields: string[] = [];
      for (const cell of row.querySelectorAll('c')) {
        const letter = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
        const i = letter ? [...letter].reduce((n, v) => n * 26 + v.charCodeAt(0) - 64, 0) - 1 : fields.length;
        if (i > 120) throw new Error('Workbook has more than 120 columns.');
        const type = cell.getAttribute('t');
        let value = cell.querySelector('v')?.textContent ?? '';
        if (type === 's') value = strings[Number(value)] ?? '';
        if (type === 'inlineStr') value = cell.querySelector('is')?.textContent ?? '';
        if (/date|posted|time/i.test(value.trim()) && value.trim().length <= 40) dateColumns.add(i);
        if (dateColumns.has(i) && (!type || type === 'n') && /^\d{5}(\.\d+)?$/.test(value)) {
          const serial = Number(value);
          if (serial >= 25000 && serial <= 80000) {
            value = new Date((Math.floor(serial) - (use1904 ? 24107 : 25569)) * 86_400_000).toISOString().slice(0, 10);
          }
        }
        if (value.length > 4000) value = value.slice(0, 4000);
        fields[i] = `"${value.replaceAll('"', '""')}"`;
      }
      if (fields.some((f) => f && f !== '""')) {
        const line = fields.join(',');
        outputChars += line.length + 1;
        if (outputChars > 5_500_000) {
          throw new Error('Workbook expands to more than 5.5 MB of text. Split it into smaller exports.');
        }
        output.push(line);
      }
    }
    if (output.length > 0) return output.join('\n');
  }
  throw new Error('This workbook appears to be empty.');
}

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
