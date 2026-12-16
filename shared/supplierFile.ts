import { MAX_IMPORT_ROWS, MAX_ROWS_MESSAGE, parseAmount, parseDay, parseExpiry, parsePack, type StockField, type StockRow } from './stockImport.ts';

/**
 * Reads the stock table out of any supplier's Excel or CSV file. Every distributor's software names and orders its
 * columns in its own way and prints its address above the table and totals below it, so the header row is searched
 * for, each column is recognised by its name AND checked against the values in it, and what is still unsure is asked.
 */

/** What a column of the file can be. The last four are not saved as such: they are worked into the GST % and the rate. */
export type ColumnTarget = Exclude<StockField, 'category'> | 'cgst' | 'sgst' | 'igst' | 'purchaseDiscount';
/** Column number of the file for each field that was found. */
export type Layout = Partial<Record<ColumnTarget, number>>;
export type FixedValues = Partial<Record<ColumnTarget, string>>;

export const TARGETS: readonly { target: ColumnTarget; label: string; needed?: boolean; /** One value can be typed for all products. */ fixed?: boolean; hint?: string }[] = [
  { target: 'productName', label: 'Product Name', needed: true },
  { target: 'batchNo', label: 'Batch No' },
  { target: 'expiry', label: 'Expiry', needed: true },
  { target: 'pack', label: 'Pack (units in a pack)', hint: 'Not in the file: taken from your product or its name' },
  { target: 'packsQty', label: 'Quantity (packs)', needed: true },
  { target: 'freeQty', label: 'Free Quantity (packs)', hint: 'Added to stock, not charged on the bill' },
  { target: 'mrp', label: 'MRP', needed: true },
  { target: 'purchaseRate', label: 'Purchase Rate', needed: true },
  { target: 'purchaseDiscount', label: 'Purchase Discount %', hint: 'Taken off the purchase rate' },
  { target: 'gstRate', label: 'GST %', needed: true, fixed: true, hint: 'Not in the file: taken from your product' },
  { target: 'hsn', label: 'HSN Code', needed: true, fixed: true, hint: 'Not in the file: taken from your product' },
  { target: 'saleRate', label: 'Sale Rate', hint: 'Not in the file: the MRP is used' },
  { target: 'loosePrice', label: 'Loose Price (₹)' },
  { target: 'company', label: 'Company' },
  { target: 'unitsQty', label: 'Loose Units Quantity' },
  { target: 'cgst', label: 'CGST %', hint: 'Added up with SGST % to the GST %' },
  { target: 'sgst', label: 'SGST %' },
  { target: 'igst', label: 'IGST %' },
  { target: 'stockLocation', label: 'Stock Location', fixed: true },
  { target: 'discount', label: 'Item Discount (for sale)', fixed: true },
  { target: 'supplierName', label: 'Distributor Name' },
  { target: 'invoiceNo', label: 'Invoice No' },
  { target: 'invoiceDate', label: 'Invoice Date' },
  { target: 'pmbiCode', label: 'PMBI Drug Code' },
];

// ── Column names ────────────────────────────────────────────────────────────

const GLUED = /^(item|product|prod|batch|exp|expiry|hsn|mfg|inv|bill|invoice|sale|purchase|pur|free|units?|packs?|disc|discount|cgst|sgst|igst|gst|tax|net|qty|medicine|drug)(name|description|desc|no|date|dt|code|rate|price|qty|quantity|pct|perc|percent|per|packs?|free|size|amt|amount|value)$/;

/** "BATCHNO", "BatchNo" and "Batch No." are all "batch no"; "GST%" and "GSTPER" are "gst pct". */
export function headerWords(header: string): string {
  return header.replace(/['’]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/%/g, ' pct ').replace(/[^a-z0-9]+/g, ' ').trim()
    .split(' ').map((w) => w.replace(GLUED, '$1 $2')).join(' ')
    .replace(/\b(percent|percentage|perc)\b/g, 'pct').replace(/\bper$/, 'pct').replace(/\bm r p\b/g, 'mrp').replace(/\bquantity\b|\bqnty\b|\bqty\b/g, 'qty').replace(/\bh s n\b/g, 'hsn');
}

type Rule = [RegExp, ColumnTarget | null, number];
/** First match decides. Null: a column that looks like one of ours but is not (amounts, serial and item codes...). */
const RULES: Rule[] = [
  [/^(s|sr|sl|serial|sno|srno|slno)( ?no)?$|^no$|^$/, null, 0],
  [/\b(pmbi|jan aushadhi)\b|^drug code$/, 'pmbiCode', 95],
  [/\bhsn|\bsac\b/, 'hsn', 95],
  [/\b(item|product|prod|material|article|party|customer) (code|id|no)\b|^(code|barcode|bar code|ean|sku)$/, null, 0],
  [/\b(mfg|mfd|manufacturing|manufacture) (date|dt)\b|^mfd$/, null, 0],
  [/\b(old|previous|prev|last) (mrp|rate|price)\b/, null, 0],
  [/\b(due|order|lr|challan|delivery) (date|dt|no|qty)\b/, null, 0],
  [/^(total|tot|net) qty$/, 'packsQty', 45],
  [/\b(amount|amt|value|val|total|tot|taxable|margin|savings?|balance|bal)\b/, null, 0],
  [/\b(gstin|address|phone|mobile|email|state|customer|party|salt|composition|generic|schedule|remarks?)\b/, null, 0],
  // Purchase details
  [/\b(invoice|inv|bill|voucher) (date|dt)\b/, 'invoiceDate', 95],
  [/\b(invoice|inv|bill|voucher) (no|number|num)\b|^(invoice|bill)$/, 'invoiceNo', 95],
  [/\b(supplier|distributor|vendor|stockist|wholesaler|agency)\b/, 'supplierName', 90],
  // Product
  [/\bexp|\be dt\b|\buse before\b|^ed$/, 'expiry', 95],
  [/\bbatch|\bbtch\b|\blot\b|^b no$|^bno$|^bat( no)?$/, 'batchNo', 95],
  [/\bmrp\b|\bmaximum retail\b/, 'mrp', 95],
  // Tax
  [/\bcgst\b/, 'cgst', 90],
  [/\b(sgst|utgst)\b/, 'sgst', 90],
  [/\bigst\b/, 'igst', 90],
  [/\b(gst|tax|vat)\b/, 'gstRate', 90],
  // Discount
  [/\b(item|sale|sales|customer) (disc|discount)\b/, 'discount', 95],
  [/\b(sch|scheme) (pct|disc|discount)\b/, null, 0],
  [/\b(disc|discount|dis|td) (pct|rate)\b|\bpct (disc|discount)\b/, 'purchaseDiscount', 90],
  [/^(disc|discount|dis|trade disc|trade discount)$/, 'purchaseDiscount', 65],
  // Quantity
  [/\b(free|bonus|fqty|deal)\b|\b(sch|scheme|f|fr) qty\b|^(fr|f)$/, 'freeQty', 90],
  [/\bloose (price|rate)\b/, 'loosePrice', 95],
  [/\bloose\b|\bunits? qty\b|\bqty units?\b/, 'unitsQty', 90],
  [/^(packs? qty|qty packs?|qty|billed qty|bill qty|qty billed|strips?|strip qty|no of (packs|strips)|billed|nos)$/, 'packsQty', 95],
  [/\bqty\b/, 'packsQty', 75],
  [/\b(pack|packs|packing|pkg|pck|pkng|packaging)\b|\bunits? (pack|pct)\b|\bstrip size\b/, 'pack', 85],
  // Rates
  [/\b(sale|selling|sell|retail|s) (rate|price)\b|^(srate|sp|ptc)$/, 'saleRate', 95],
  [/\b(purchase|pur|purc|p|cost|buying|trade|billing|bill|basic) (rate|price|cost)\b|^(prate|tp|ptr|cost)$|\bptr\b/, 'purchaseRate', 95],
  [/\bpts\b/, 'purchaseRate', 35],
  [/\bnet (rate|price)\b/, 'purchaseRate', 60],
  [/\brate\b/, 'purchaseRate', 85],
  [/^(unit )?price$|^price (unit|pack|pct)$/, 'purchaseRate', 70],
  // Names, after everything more exact
  [/\b(manufacturer|manufactured|mfr|mfgr|mfac|mfg|mkt|marketed|marketer|company|comp|make|maker|division)\b|^(co|cmp)$/, 'company', 85],
  [/^(product|item|medicine|drug|goods|material)( (name|description|desc|details?|particulars?))?$|\b(product|item|medicine|drug) (name|description|desc)\b|\b(name|description|particulars?) of\b/, 'productName', 95],
  [/^(particulars?|description|desc|name)$/, 'productName', 80],
  [/^brand( name)?$/, 'productName', 60],
  [/\b(location|loc|rack|shelf|bin)\b/, 'stockLocation', 85],
  [/^(date|dt)$/, 'invoiceDate', 60],
];

export function recogniseHeader(header: string): { target: ColumnTarget; score: number } | null {
  const words = headerWords(header);
  const rule = RULES.find(([re]) => re.test(words));
  return rule?.[1] ? { target: rule[1], score: rule[2] } : null;
}

// ── Values ──────────────────────────────────────────────────────────────────

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const amountText = (s: string) => s.replace(/^\s*(rs\.?|inr)\s*/i, '').replace(/\/-\s*$/, '').trim();
const amount = (s: string) => parseAmount(amountText(s));

/** DD/MM/YYYY from "31/10/27", "31-Oct-2027", "2027-10-31" or "10/31/2027" (only when it cannot be day first). Null if it is not a full date. */
export function readDay(value: string): string | null {
  const s = value.trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?( ?[ap]m)?$/i, '');
  const iso = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})(T.*)?$/.exec(s);
  const named = /^(\d{1,2})[\s/.-]*([a-z]{3})[a-z]*[\s/.,-]*(\d{4}|\d{2})$/i.exec(s);
  const num = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(s);
  let d: string; let m: string; let y: string;
  if (iso) [, y, m, d] = iso;
  else if (named) { [, d, m, y] = named; m = String(MONTH_NAMES.indexOf(m.toLowerCase()) + 1); }
  else if (num) { [, d, m, y] = num; if (Number(m) > 12 && Number(d) <= 12) [d, m] = [m, d]; }
  else return null;
  const text = `${d.padStart(2, '0')}/${m.padStart(2, '0')}/${y.length === 2 ? `20${y}` : y}`;
  return parseDay(text) ? text : null;
}

/** MM/YYYY or DD/MM/YYYY from any usual way to write an expiry, also "1027" and "OCT2027". Null if it is none. */
export function readExpiry(value: string): string | null {
  const s = value.trim();
  const day = readDay(s);
  if (day) return day;
  const glued = /^(0[1-9]|1[0-2])(\d{2}|20\d{2})$/.exec(s) ?? /^([a-z]{3})[a-z]*'?(\d{4}|\d{2})$/i.exec(s);
  const yearFirst = /^(20\d{2})[/.-](\d{1,2})$/.exec(s);
  const month = glued ? `${glued[1]}-${glued[2]}` : yearFirst ? `${yearFirst[2]}/${yearFirst[1]}` : s.replace(/\s*([/.-])\s*/g, '$1').replace(/'/g, ' ');
  const iso = parseExpiry(month);
  return iso ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}` : null;
}

const GST_RATES = new Set([0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40, 0.05, 0.125, 0.75, 2.5, 9, 14, 20]);
/** Some files keep 12% as 0.12. */
const isFraction = (n: number) => [0.05, 0.12, 0.18, 0.28, 0.4, 0.025, 0.06, 0.09, 0.14, 0.2].includes(n);
const QTY = /^(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)$/;
const isAmount = (s: string) => { const n = amount(s); return n !== null && !Number.isNaN(n); };
const isPct = (s: string) => isAmount(s) && amount(s)! <= 100;
const hasLetters = (s: string) => /[a-z]{2}/i.test(s);
const isRate = (s: string) => isAmount(s) && (GST_RATES.has(amount(s)!) || isFraction(amount(s)!));

const FITS: Record<ColumnTarget, (s: string) => boolean> = {
  productName: hasLetters, company: (s) => /[a-z]/i.test(s) && !isNumber(s), supplierName: hasLetters,
  hsn: (s) => /^\d{2,8}$/.test(s.replace(/[\s.]/g, '')),
  batchNo: (s) => s.length <= 40, stockLocation: (s) => s.length <= 50, pmbiCode: (s) => s.length <= 30, invoiceNo: (s) => s.length <= 60,
  expiry: (s) => readExpiry(s) !== null, invoiceDate: (s) => readDay(s) !== null,
  pack: (s) => parsePack(s) !== null || /^\d+\s*[x*]\s*\d+/i.test(s),
  packsQty: (s) => isAmount(s) || QTY.test(s), freeQty: (s) => isAmount(s) || QTY.test(s), unitsQty: isAmount,
  mrp: isAmount, purchaseRate: isAmount, saleRate: isAmount, loosePrice: isAmount,
  gstRate: isRate, cgst: isRate, sgst: isRate, igst: isRate, discount: isPct, purchaseDiscount: isPct,
};

// ── The table in the file ───────────────────────────────────────────────────

export interface StockTable {
  /** Column names as in the file ("Column C" when it has none), and the unique key each one is remembered by. */
  headers: string[];
  keys: string[];
  /** Every line below the column names. */
  data: string[][];
  /** Lines above the table: distributor, invoice number and date are often there. */
  above: string[][];
  layout: Layout;
  /** Fields whose column was not certain, with the reason. */
  unsure: Partial<Record<ColumnTarget, string>>;
}

const filled = (row: string[]) => row.filter((c) => c !== '').length;
const isNumber = (s: string) => /^[₹\s]*-?[\d,]*\.?\d+\s*%?$/.test(s);
const columnLetter = (i: number): string => (i >= 26 ? columnLetter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

/** How many different fields this row names. */
function headerScore(row: string[]): number {
  const found = new Set(row.filter(Boolean).map(recogniseHeader).filter((r) => r && r.score >= 60).map((r) => r!.target));
  return found.size + (found.has('productName') ? 1 : 0);
}

/** "GST" above "Rate | Amt" becomes "GST Rate" and "GST Amt". */
function joinHeaders(top: string[], bottom: string[]): string[] {
  let group = '';
  return Array.from({ length: Math.max(top.length, bottom.length) }, (_, i) => {
    if (top[i]) group = top[i];
    return bottom[i] ? `${top[i] || group} ${bottom[i]}`.trim() : top[i] ?? '';
  });
}

function findHeader(cells: string[][]): { at: number; lines: number; headers: string[] } | null {
  let best: { at: number; lines: number; headers: string[]; score: number } | null = null;
  for (let i = 0; i < Math.min(cells.length, 60); i++) {
    if (filled(cells[i]) < 2) continue;
    const score = headerScore(cells[i]);
    if (score >= 3 && (!best || score > best.score)) best = { at: i, lines: 1, headers: cells[i], score };
    const next = cells[i + 1];
    // "Invoice No: 12 | Date: ..." right above the column names is not a part of them.
    if (next && filled(next) >= 1 && !next.some(isNumber) && !cells[i].some((c) => /:|[0-9]{2}/.test(c))) {
      const joined = joinHeaders(cells[i], next);
      const both = headerScore(joined);
      // Two lines only when the second one really adds names.
      if (both >= 3 && both > score && both > headerScore(next) && (!best || both > best.score)) best = { at: i, lines: 2, headers: joined, score: both };
    }
  }
  return best;
}

export const NOT_A_PRODUCT = /^\W*(sub|grand|net|bill|page|gross)?\s*-?\s*totals?\b|^\W*(continued|carried|brought|b\/f|c\/f|page \d|thank|note\b|terms|for\s+.*\b(pharma|agenc|distribut|enterprise)|authori[sz]ed|e\.?\s?&\s?o|amount in words|rupees\b|round(ed)? ?off|less\b|add\b)/i;

/** Products, and lines that are not (totals, page headings...). Which is which depends on the columns chosen. */
export function productRows({ data, headers }: Pick<StockTable, 'data' | 'headers'>, layout: Layout): { rows: string[][]; skipped: string[] } {
  const rows: string[][] = [];
  const skipped: string[] = [];
  const at = (r: string[], t: ColumnTarget) => (layout[t] === undefined ? '' : r[layout[t]!] ?? '');
  const values: ColumnTarget[] = ['packsQty', 'unitsQty', 'mrp', 'purchaseRate', 'saleRate', 'batchNo', 'expiry', 'hsn'];
  for (const r of data) {
    const text = r.filter(Boolean);
    if (text.length === 0) continue;
    const isHeader = text.length >= 3 && r.filter((c, i) => c !== '' && c === headers[i]).length >= text.length / 2;
    const name = at(r, 'productName');
    const has = values.filter((t) => at(r, t) !== '').length;
    const product = layout.productName === undefined ? text.length >= 3 : name ? has >= 1 && !(NOT_A_PRODUCT.test(name) && !at(r, 'batchNo') && !at(r, 'expiry')) : Boolean(at(r, 'batchNo') || at(r, 'expiry')) && !text.some((c) => NOT_A_PRODUCT.test(c));
    if (isHeader || !product) skipped.push(text.join(' ').slice(0, 80));
    else rows.push(r);
  }
  return { rows, skipped };
}

/** Which column is which. `unsure` fields must be shown to the user. */
function recogniseColumns(headers: string[], data: string[][]): { layout: Layout; unsure: StockTable['unsure'] } {
  const layout: Layout = {};
  const unsure: StockTable['unsure'] = {};
  const sample = data.slice(0, 200);
  const valuesOf = headers.map((_, i) => sample.map((r) => r[i] ?? '').filter(Boolean));
  const fit = (t: ColumnTarget, i: number) => (valuesOf[i].length === 0 ? 1 : valuesOf[i].filter(FITS[t]).length / valuesOf[i].length);

  const options = headers.flatMap((h, i) => {
    const r = recogniseHeader(h);
    if (!r) return [];
    const f = fit(r.target, i);
    // The name says GST, the values are rupees: not the GST %.
    return f < 0.5 ? [] : [{ ...r, i, f, score: r.score + f * 10 - (valuesOf[i].length === 0 ? 30 : 0) }];
  }).sort((a, b) => b.score - a.score || a.i - b.i);
  const used = new Set<number>();
  for (const o of options) {
    if (layout[o.target] !== undefined || used.has(o.i)) continue;
    layout[o.target] = o.i;
    used.add(o.i);
    if (o.f < 0.75) unsure[o.target] = 'Some values in this column do not look right';
    else if (o.target === 'purchaseDiscount' && o.score < 80 && valuesOf[o.i].some((v) => amount(v) !== 0)) unsure[o.target] = 'Is this a percentage, or rupees?';
    else if (o.score < 65 && valuesOf[o.i].length > 0) unsure[o.target] = 'The column name is not clear';
  }

  // Nothing has the right name: look at the values.
  const free = () => headers.map((_, i) => i).filter((i) => !used.has(i) && valuesOf[i].length >= Math.max(1, sample.length * 0.5) && !recogniseHeader(headers[i]));
  const guess = (t: ColumnTarget, i: number | undefined) => {
    if (i === undefined) return;
    layout[t] = i;
    used.add(i);
    unsure[t] = 'Found by its values, not by its name';
  };
  if (layout.productName === undefined) {
    const letters = (i: number) => valuesOf[i].reduce((s, v) => s + v.replace(/[^a-z]/gi, '').length, 0) / valuesOf[i].length;
    guess('productName', free().filter((i) => fit('productName', i) >= 0.8 && fit('expiry', i) < 0.5 && letters(i) >= 4).sort((a, b) => letters(b) - letters(a))[0]);
  }
  if (layout.expiry === undefined) guess('expiry', free().find((i) => fit('expiry', i) >= 0.9 && valuesOf[i].every((v) => /[/.\-a-z]/i.test(v))));
  if (layout.hsn === undefined) guess('hsn', free().find((i) => valuesOf[i].every((v) => /^(30|33|34|21|90|40|96|22)\d{2}(\d{2}){0,2}$/.test(v))));

  // What the shop pays is below the MRP. If not, "Rate" is something else.
  for (const t of ['purchaseRate', 'saleRate'] as const) {
    if (layout[t] === undefined || layout.mrp === undefined) continue;
    const pairs = sample.map((r) => [amount(r[layout[t]!] ?? ''), amount(r[layout.mrp!] ?? '')]).filter(([a, b]) => a && b) as [number, number][];
    if (pairs.length > 0 && pairs.filter(([a, b]) => a > b * 1.001).length > pairs.length / 2) unsure[t] = 'Higher than the MRP in most rows';
  }
  return { layout, unsure };
}

function uniqueKeys(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const k = headerWords(h) || 'column';
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return n === 1 ? k : `${k} #${n}`;
  });
}

/** Finds the table in one sheet. Null when there is nothing like a table in it. */
export function readTable(sheet: string[][]): StockTable | null {
  const cells = sheet.map((r) => r.map((c) => c.trim()));
  const head = findHeader(cells);
  let at: number; let names: string[]; let data: string[][];
  if (head) {
    at = head.at;
    names = head.headers;
    data = cells.slice(at + head.lines);
  } else {
    at = cells.findIndex((r) => filled(r) >= 3);
    if (at < 0) return null;
    // A row with numbers is already a product: the file has no column names at all.
    const noNames = cells[at].filter(isNumber).length >= 2;
    names = noNames ? [] : cells[at];
    data = cells.slice(noNames ? at : at + 1);
  }
  const width = data.reduce((w, r) => Math.max(w, r.length), names.length);
  const headers = Array.from({ length: width }, (_, i) => names[i] || `Column ${columnLetter(i)}`);
  const first = recogniseColumns(headers, data.filter((r) => filled(r) >= 3));
  const { rows } = productRows({ data, headers }, first.layout);
  return { headers, keys: uniqueKeys(headers), data, above: cells.slice(0, at), ...recogniseColumns(headers, rows) };
}

/** The sheet with the stock in it: the one with the most recognised columns, then the most rows. */
export function readWorkbook(sheets: string[][][]): { table: StockTable } | { error: string } {
  const tables = sheets.map(readTable).filter((t): t is StockTable => t !== null);
  if (tables.length === 0) return { error: sheets.some((s) => s.some((r) => r.some((c) => c.trim()))) ? 'No product table was found in this file.' : 'The file is empty.' };
  const found = (t: StockTable) => Object.keys(t.layout).length;
  const counted = tables.map((table) => ({ table, count: productRows(table, table.layout).rows.length }));
  const { table, count } = counted.sort((a, b) => Number(b.count > 0) - Number(a.count > 0) || found(b.table) - found(a.table) || b.count - a.count)[0];
  if (count === 0) return { error: 'The file has no products below the column names.' };
  if (count > MAX_IMPORT_ROWS) return { error: MAX_ROWS_MESSAGE };
  return { table };
}

// ── What has to be asked ────────────────────────────────────────────────────

export const hasGst = (l: Layout) => l.gstRate !== undefined || l.cgst !== undefined || l.sgst !== undefined || l.igst !== undefined;

/** Needed fields no column was found for. */
export const missingTargets = (layout: Layout, fixed: FixedValues = {}): ColumnTarget[] =>
  TARGETS.filter((t) => t.needed && layout[t.target] === undefined && !fixed[t.target]?.trim()
    && !(t.target === 'gstRate' && hasGst(layout)) && !(t.target === 'packsQty' && layout.unitsQty !== undefined)).map((t) => t.target);

export const needsCheck = (t: StockTable): boolean => Object.keys(t.unsure).length > 0 || missingTargets(t.layout).length > 0;

// ── Remembered styles ───────────────────────────────────────────────────────

/** The same software writes the same column names, so this recognises a supplier's style again, in any order. */
export const styleOf = (t: StockTable): string => [...t.keys].sort().join('|').slice(0, 2000);
export interface SavedStyle { style: string; columns: Partial<Record<ColumnTarget, string>> }

export const toSavedStyle = (t: StockTable, layout: Layout): SavedStyle => ({
  style: styleOf(t), columns: Object.fromEntries(Object.entries(layout).map(([target, i]) => [target, t.keys[i as number]])),
});

/** Null when this style is not known. */
export function applySavedStyle(t: StockTable, saved: SavedStyle[]): Layout | null {
  const s = saved.find((x) => x.style === styleOf(t));
  if (!s) return null;
  const layout: Layout = {};
  for (const { target } of TARGETS) {
    const i = t.keys.indexOf(s.columns[target] ?? '\0');
    if (i >= 0) layout[target] = i;
  }
  return layout.productName === undefined ? null : layout;
}

// ── Rows ────────────────────────────────────────────────────────────────────

export interface KnownSupplier { name: string; gstin?: string | null }

/** Distributor, invoice number and date from the lines above the table. A distributor only when it is one of the shop's. */
export function readBillDetails(above: string[][], suppliers: KnownSupplier[]): Pick<StockRow, 'supplierName' | 'invoiceNo' | 'invoiceDate'> {
  let invoiceNo = '';
  let invoiceDate = '';
  for (const row of above) {
    row.forEach((cell, i) => {
      const next = row.slice(i + 1).find(Boolean) ?? '';
      const no = /\b(?:invoice|inv|bill)\s*\.?\s*(?:no|number|num|#)\b\s*[.:#-]*\s*([a-z0-9][\w/-]*)?/i.exec(cell);
      const value = no ? no[1] ?? next.replace(/^[:\s]+/, '').split(/\s/)[0] : '';
      if (!invoiceNo && /\d/.test(value)) invoiceNo = value.slice(0, 60);
      const date = /(?:^|\b(?:invoice|inv|bill)\s*\.?\s*|[\s,])(?:date|dated|dt)\b\s*[.:-]*\s*(\d{1,4}[/.\-\s]?\w{1,9}[/.\-\s]\d{2,4})?/i.exec(cell);
      if (!invoiceDate && date && !/\b(due|order|exp\w*|l\.?r|print\w*|delivery)\b/i.test(cell)) invoiceDate = readDay(date[1] ?? '') ?? readDay(next.replace(/^[:\s]+/, '')) ?? '';
    });
  }
  const plain = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
  const text = plain(above.flat().join(' '));
  // Spaces can get lost in a photo or PDF.
  const glued = text.replace(/ /g, '');
  const has = (s: string) => text.includes(plain(s)) || (plain(s).length >= 12 && glued.includes(plain(s).replace(/ /g, '')));
  const known = suppliers.filter((s) => (s.gstin && s.gstin.length >= 15 && has(s.gstin)) || (plain(s.name).length >= 7 && has(s.name)));
  return { supplierName: known.length === 1 ? known[0].name : '', invoiceNo, invoiceDate };
}

/** "Dolo 650 Tab 15's" and "Pan 40 1x10" say how many are in a pack. */
const packInName = (name: string) => /\b(?:1\s*[x*]\s*(\d{1,3})|(\d{1,3})\s*['’]\s*s)\b/i.exec(name)?.slice(1).find(Boolean) ?? '';

/**
 * The products of the file, one per line. Values stay text, so a wrong one is shown and corrected in Step 2. Worked out
 * here: free goods ("10+1"), GST from CGST + SGST, the rate after discount, and the sale rate (MRP) when there is none.
 */
export function buildRows(t: StockTable, layout: Layout, fixed: FixedValues = {}, suppliers: KnownSupplier[] = []): StockRow[] {
  const { rows } = productRows(t, layout);
  const bill = readBillDetails(t.above, suppliers);
  const cell = (r: string[], target: ColumnTarget) => (layout[target] === undefined ? '' : (r[layout[target]!] ?? '').trim()) || fixed[target]?.trim() || '';
  const plain = (s: string) => (isAmount(s) ? amountText(s).replace(/[₹,\s%]/g, '') : s);
  // "01/10/2027" in every row is how some software writes October 2027: such medicine can be sold until the 31st.
  const dates = rows.map((r) => readExpiry(cell(r, 'expiry'))).filter((d): d is string => d !== null);
  const monthsOnly = dates.length >= 2 && dates.every((d) => d.length === 7 || d.startsWith('01/'));
  const fractions = (['gstRate', 'cgst', 'sgst', 'igst'] as const).some((g) => rows.some((r) => isFraction(amount(cell(r, g)) ?? 0)))
    && (['gstRate', 'cgst', 'sgst', 'igst'] as const).every((g) => rows.every((r) => (amount(cell(r, g)) ?? 0) < 1));
  const pct = (s: string) => (amount(s) ?? 0) * (fractions ? 100 : 1);
  const short = (n: number) => String(Number(n.toFixed(4)));

  return rows.map((r) => {
    const productName = cell(r, 'productName').replace(/\s+/g, ' ');
    const qty = QTY.exec(cell(r, 'packsQty'));
    const extra = QTY.exec(cell(r, 'freeQty')); // "10+1" in a scheme column is an offer, not what was delivered
    const expiry = readExpiry(cell(r, 'expiry'));

    let gstRate = plain(cell(r, 'gstRate'));
    const parts = [cell(r, 'cgst'), cell(r, 'sgst'), cell(r, 'igst')];
    if (!gstRate || (pct(gstRate) === 0 && parts.some((p) => pct(p) > 0))) {
      const [c, s, i] = parts.map(pct);
      // CGST and SGST are always equal, so one of them is enough.
      if (parts.some((p) => p !== '')) gstRate = short(i || (layout.sgst === undefined ? c * 2 : layout.cgst === undefined ? s * 2 : c + s));
    } else if (fractions && isAmount(gstRate)) gstRate = short(pct(gstRate));

    let purchaseRate = plain(cell(r, 'purchaseRate'));
    const off = amount(cell(r, 'purchaseDiscount'));
    if (off && off <= 100 && isAmount(purchaseRate)) purchaseRate = short(amount(purchaseRate)! * (1 - off / 100));

    const pack = cell(r, 'pack');
    const mrp = plain(cell(r, 'mrp'));
    const packVal = /^\d+\s*[tcs]$/i.test(pack) ? pack.replace(/\D/g, '') : pack || packInName(productName);
    return {
      productName,
      company: cell(r, 'company'),
      hsn: cell(r, 'hsn').replace(/[\s.]/g, ''),
      batchNo: cell(r, 'batchNo'),
      expiry: expiry ? (monthsOnly && expiry.length === 10 ? expiry.slice(3) : expiry) : cell(r, 'expiry'),
      pack: packVal,
      packsQty: qty ? qty[1] : plain(cell(r, 'packsQty')),
      freeQty: qty ? qty[2] : extra ? '' : plain(cell(r, 'freeQty')),
      unitsQty: plain(cell(r, 'unitsQty')),
      mrp,
      purchaseRate,
      saleRate: plain(cell(r, 'saleRate')),
      loosePrice: plain(cell(r, 'loosePrice')),
      gstRate,
      stockLocation: cell(r, 'stockLocation'),
      discount: plain(cell(r, 'discount')),
      category: '', // read from the product name
      supplierName: cell(r, 'supplierName') || bill.supplierName,
      invoiceNo: cell(r, 'invoiceNo') || bill.invoiceNo,
      invoiceDate: readDay(cell(r, 'invoiceDate')) ?? (cell(r, 'invoiceDate') || bill.invoiceDate),
      pmbiCode: cell(r, 'pmbiCode'),
    };
  });
}
