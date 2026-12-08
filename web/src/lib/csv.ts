type Cell = string | number | null | undefined;

function escape(cell: Cell): string {
  if (cell == null) return '';
  let text = String(cell);
  // a spreadsheet would run a cell that starts like a formula
  if (typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export const toCsv = (rows: Cell[][]): string => rows.map((row) => row.map(escape).join(',')).join('\r\n');

/** Build a CSV in the browser and hand it to the user as a download. */
export function downloadCsv(filename: string, rows: Cell[][]): void {
  const blob = new Blob([`﻿${toCsv(rows)}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
