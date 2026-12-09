import * as XLSX from 'xlsx';
import { parseCsv } from '../../../shared/categories.ts';

// Node (tests) loads the CommonJS build, where this is only on the default export.
// Use bracket lookup on an alias so esbuild doesn't warn on static `.default` access against xlsx.mjs.
const xlsxNs = XLSX as Record<string, any>;
const SSF: typeof XLSX.SSF = XLSX.SSF ?? xlsxNs['default']?.SSF;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_LINES = 5000;
const MAX_COLUMNS = 100;

/** Text as it is meant, not as Excel shows it: "30049099" and not "3.0E+07", 12% as "12", dates with the day last to first. */
function cellText(c: XLSX.CellObject): string {
  if (c.v === undefined || c.v === null || c.t === 'e' || c.t === 'z') return '';
  if (c.t !== 'n') return String(c.v);
  const format = typeof c.z === 'string' ? c.z : '';
  const v = c.v as number;
  if (format && SSF.is_date(format)) {
    const d = SSF.parse_date_code(v);
    if (d && d.y >= 2000) {
      // Shown as "Oct-27": the month is meant, not its first day.
      const hasDay = /d/i.test(format.replace(/\[[^\]]*\]|"[^"]*"/g, ''));
      return hasDay ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : `${String(d.m).padStart(2, '0')}/${d.y}`;
    }
  }
  if (format.includes('%')) return String(Number((v * 100).toFixed(4)));
  if (/^0{2,}$/.test(format)) return String(v).padStart(format.length, '0');
  return String(Number(v.toFixed(4)));
}

function sheetCells(ws: XLSX.WorkSheet): string[][] {
  const rows: string[][] = [];
  // Only cells that exist: some files claim a million empty rows.
  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(key);
    if (r >= MAX_LINES || c >= MAX_COLUMNS) continue;
    (rows[r] ??= [])[c] = cellText(ws[key]).replace(/\s+/g, ' ').trim();
  }
  return Array.from(rows, (row) => Array.from(row ?? [], (v) => v ?? '')).filter((row) => row.some(Boolean));
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Comma, semicolon, tab or |, whichever splits the first lines most. */
function separatorOf(text: string): string {
  const lines = text.split(/\r?\n/, 40).map((l) => l.replace(/"[^"]*"/g, ''));
  const count = (s: string) => lines.reduce((n, l) => n + l.split(s).length - 1, 0);
  return [',', ';', '\t', '|'].sort((a, b) => count(b) - count(a))[0];
}

/** All sheets of an Excel or CSV file as text. Throws a message for the user. */
export function readStockFile(data: ArrayBuffer, name: string): string[][][] {
  if (!/\.(csv|tsv|txt|xlsx|xls|xlsm|xlsb|ods)$/i.test(name)) {
    throw new Error('Please choose a PDF, an Excel or CSV file, or a photo of the bill.');
  }
  if (data.byteLength > MAX_BYTES) throw new Error('This file is too large (max 10 MB).');
  const bytes = new Uint8Array(data);
  const start = String.fromCharCode(...bytes.slice(0, 200)).replace(/^ï»¿/, '').trimStart();
  // What is inside counts, not the name: billing software often saves plain text or a web page as ".xls".
  const isExcel = start.startsWith('PK') || (bytes[0] === 0xd0 && bytes[1] === 0xcf) || /^<(\?xml|html|table|!doctype|meta|head|body|style|div)/i.test(start) || (bytes[0] === 0x09 && bytes[1] <= 0x08);
  if (!isExcel) {
    const text = decodeText(bytes);
    const separator = separatorOf(text);
    return [parseCsv(text, separator).slice(0, MAX_LINES).map((r) => r.slice(0, MAX_COLUMNS).map((c) => c.replace(/^="?(.*?)"?$/, '$1').replace(/\s+/g, ' ').trim()))];
  }
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(bytes, { type: 'array', cellDates: false, cellNF: true, raw: true });
  } catch (err: any) {
    throw new Error(/password|encrypt/i.test(String(err?.message)) ? 'This Excel file has a password. Remove the password and try again.' : 'This Excel file could not be read. Open it in Excel, save it again and retry.');
  }
  return book.SheetNames.map((n) => sheetCells(book.Sheets[n]));
}
