import { Unzip, UnzipInflate } from 'fflate';

function xml(text: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Unsupported workbook XML.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Could not read this workbook. Try CSV.');
  return doc;
}

// Only read worksheet data and shared strings. Never evaluate formulas or follow file links.
function workbook(bytes: Uint8Array) {
  const files = new Map<string, string>();
  let total = 0;
  let count = 0;
  const unzip = new Unzip(file => {
    if (++count > 300 || /vbaProject|externalLinks/i.test(file.name)) throw new Error('Use a plain QuickBooks XLSX export.');
    if (!/^xl\/(?:workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(file.name)) return;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    file.ondata = (error, data, done) => {
      if (error) throw error;
      total += data.length;
      if (total > 40_000_000) throw new Error('Workbook too large. Export a shorter period.');
      text += decoder.decode(data, { stream: !done });
      if (done) files.set(file.name, text);
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 4096) unzip.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  const sheets = [...files.keys()].filter(k => k.startsWith('xl/worksheets/'));
  if (sheets.length !== 1) throw new Error('Export one QuickBooks report per workbook or save the ledger sheet as CSV.');
  const strings = [...xml(files.get('xl/sharedStrings.xml') ?? '<sst/>').querySelectorAll('si')].map(n => n.textContent ?? '');
  const use1904 = /^(1|true)$/.test(xml(files.get('xl/workbook.xml') ?? '<workbook/>').querySelector('workbookPr')?.getAttribute('date1904') ?? '');
  const sheet = xml(files.get(sheets[0]!)!);
  const rows = sheet.querySelectorAll('row');
  if (rows.length > 20_000) throw new Error('Export at most 20,000 rows at a time, a few years per file.');
  let dateColumn = -1;
  const output: string[] = [];
  for (const row of rows) {
    const fields: string[] = [];
    for (const cell of row.querySelectorAll('c')) {
      const letter = cell.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      const i = letter ? [...letter].reduce((n, v) => n * 26 + v.charCodeAt(0) - 64, 0) - 1 : fields.length;
      if (i > 99) throw new Error('Export a report with at most 100 columns.');
      const type = cell.getAttribute('t');
      let value = cell.querySelector('v')?.textContent ?? '';
      if (type === 's') value = strings[Number(value)] ?? '';
      if (type === 'inlineStr') value = cell.querySelector('is')?.textContent ?? '';
      if (/^(transaction |txn )?date$/i.test(value.trim())) dateColumn = i;
      if (dateColumn === i && (!type || type === 'n') && /^\d{4,5}(\.\d+)?$/.test(value)) {
        value = new Date((Math.floor(Number(value)) - (use1904 ? 24107 : 25569)) * 86400000).toISOString().slice(0,10);
      }
      if (value.length > 2000) throw new Error('A workbook field is too long.');
      fields[i] = '"' + value.replaceAll('"', '""') + '"';
    }
    output.push(fields.join(','));
  }
  return output.join('\n');
}

export async function readQuickBooksFile(file: File) {
  if (!file.size || file.size > 4_000_000) throw new Error('Select a non-empty CSV or XLSX file up to 4 MB.');
  const csv = /\.xlsx$/i.test(file.name) ? workbook(new Uint8Array(await file.arrayBuffer())) : await file.text();
  if (csv.length > 3_000_000) throw new Error('Report too large. Export a shorter period.');
  return { label: file.name, csv };
}
