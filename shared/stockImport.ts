import { serializeCsv } from './categories.ts';
import { detectCategory } from './medicalCategories.ts';
import { calcPurchase, type CalculatedPurchase } from './purchases.ts';

/**
 * Bulk Upload Stock: CSV format, row validation and product matching.
 * Used by the upload screens and again by the server before anything is saved.
 */

export const MAX_IMPORT_ROWS = 500;
export const MAX_ROWS_MESSAGE = 'Maximum 500 products can be uploaded at a time';
export const SAMPLE_FILE_NAME = 'BulkStockUploadSample.csv';

/** One CSV row. Everything stays text until it is saved, so the user can fix exactly what they typed. */
export interface StockRow {
  productName: string;
  company: string;
  hsn: string;
  batchNo: string;
  expiry: string;
  pack: string;
  packsQty: string;
  unitsQty: string;
  /** Packs that came free: added to stock, not charged. Not in the sample file. */
  freeQty?: string;
  mrp: string;
  purchaseRate: string;
  saleRate: string;
  loosePrice?: string;
  gstRate: string;
  stockLocation: string;
  discount: string;
  /** Not in the file: read from the product name, e.g. "Medicines / Tablets". */
  category: string;
  supplierName: string;
  invoiceNo: string;
  invoiceDate: string;
  pmbiCode: string;
}
export type StockField = keyof StockRow;
/** An upload or a form row may leave out freeQty. */
const valueOf = (row: StockRow, f: StockField): string => row[f] ?? '';

export const STOCK_COLUMNS: readonly [StockField, string][] = [
  ['productName', 'Product Name*'], ['company', 'Company'], ['hsn', 'HsnCode*'], ['batchNo', 'BatchNo'], ['expiry', 'Expiry*'],
  ['pack', 'Units/Pack'], ['packsQty', 'Packs Qty'], ['unitsQty', 'Units Qty'], ['mrp', 'MRP*'], ['purchaseRate', 'Purchase Rate'],
  ['saleRate', 'Sale Rate*'], ['loosePrice', 'Loose Price'], ['gstRate', 'GST Rate*'], ['stockLocation', 'Stock Location'], ['discount', 'Item Discount'],
  ['supplierName', 'Supplier Name'], ['invoiceNo', 'Purchase Invoice No'],
  ['invoiceDate', 'Purchase Invoice Date'], ['pmbiCode', 'PMBI Drug Code'],
];
export const STOCK_HEADERS = STOCK_COLUMNS.map(([, h]) => h);

/** Header row + 3 examples. Expiry dates are always two years or more ahead of `today`. */
export function sampleCsv(today = new Date()): string {
  const yy = today.getFullYear() % 100;
  const inv = `01/${String(today.getMonth() + 1).padStart(2, '0')}/${today.getFullYear()}`;
  return serializeCsv([
    STOCK_HEADERS,
    ['Dolo 650 Tablet', 'Micro Labs Ltd', '30049099', 'DOL2451', `10/${yy + 2}`, '15', '20', '0', '34', '22.50', '', '', '12', 'A1', '0', 'Sri Balaji Pharma', 'SBP-1024', inv, ''],
    ['Cetirizine 10mg Tablet', 'Cipla Ltd', '30049099', 'CTZ9981', `06/${yy + 2}`, '10', '50', '5', '18.50', '9.80', '', '', '12', 'A2', '5', 'Sri Balaji Pharma', 'SBP-1024', inv, '240'],
    ['Betadine Ointment 20gm', 'Win Medicare Pvt Ltd', '30049099', 'BT7730', `31/03/${today.getFullYear() + 3}`, '1', '12', '0', '125', '88', '', '', '12', 'C4', '0', 'Apex Distributors', 'APX-551', inv, ''],
  ]) + '\r\n';
}

// ── Values ──────────────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

function isoDate(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** DD/MM/YYYY (also with - or .) -> YYYY-MM-DD, or null. */
export function parseDay(s: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s.trim());
  return m ? isoDate(Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

/**
 * MM/YY, MM/YYYY or DD/MM/YYYY -> YYYY-MM-DD, or null. A month means its last day: medicine marked 10/25 can be
 * sold until 31 October. Excel rewrites 10/25 as "Oct-25" when it saves a CSV, so that is read too.
 */
export function parseExpiry(value: string): string | null {
  const s = value.trim();
  const day = parseDay(s);
  if (day) return day;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const num = /^(\d{1,2})[/.-](\d{4}|\d{2})$/.exec(s);
  const named = /^([a-z]{3})[a-z]*[\s/.-]+(\d{4}|\d{2})$/i.exec(s);
  const month = num ? Number(num[1]) : named ? MONTHS.indexOf(named[1].toLowerCase()) + 1 : 0;
  const year = fullYear((num ?? named)?.[2] ?? '0');
  if (month < 1 || month > 12) return null;
  return isoDate(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
}

/** YYYY-MM-DD -> MM/YY, as printed on the strip. */
export const formatExpiry = (iso: string | null | undefined): string => {
  const p = iso ? parseExpiry(iso) : null;
  return p ? `${p.slice(5, 7)}/${p.slice(2, 4)}` : '-';
};

/** Number >= 0 from text like "1,250.50" or "₹ 25". Null when empty, NaN when it is not a number. */
export function parseAmount(s: string): number | null {
  const clean = s.replace(/[₹,\s%]/g, '');
  if (clean === '') return null;
  return /^\d*\.?\d+$|^\d+\.$/.test(clean) ? Number(clean) : NaN;
}

/** Units in one pack: "10", "10's", "1 x 10", "10 tablets" -> 10. A description like "15gm Tube" is one unit. Null if it is not usable. */
export function parsePack(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (t === '') return 1;
  const m = /^(?:1\s*[x*]\s*)?(\d+)\s*(?:'?s|’s|tab(?:let)?s?|cap(?:sule)?s?|units?|nos?)?\.?$/.exec(t);
  if (m) return Number(m[1]) >= 1 && Number(m[1]) <= 1000 ? Number(m[1]) : null;
  return /[a-z]/.test(t) ? 1 : null;
}

/** Sold by the strip: one pack is several pieces. */
const isStrip = (category: string, name: string) => /tablet|capsule/i.test(category) || ['Tablet', 'Capsule'].includes(detectCategory(name)?.form ?? '') || category.trim() === 'Medicines';

/**
 * What to ask about the pack size, or null. Nobody can see how many tablets are in a strip: without a size in the bill,
 * the name or the saved product it is 1, and billing would sell one tablet at the price of a strip.
 */
export function packQuestion(row: Pick<StockRow, 'pack' | 'category' | 'productName'>, savedPack: number | null | undefined): string | null {
  const pack = parsePack(row.pack);
  if (pack === null) return null;
  if (pack === 1 && isStrip(row.category, row.productName)) return 'How many in one strip? Type the number printed on the strip in PACK';
  if (savedPack && savedPack !== pack) return `PACK is ${pack} here, but your saved product has ${savedPack}, and billing uses ${savedPack}. Look at the strip and correct PACK here, or Units per Pack in Product Settings. For a second size, choose Create New Product in Step 1`;
  return null;
}

// ── Validation ──────────────────────────────────────────────────────────────

const LIMITS: Partial<Record<StockField, number>> = {
  productName: 120, company: 120, hsn: 20, batchNo: 40, stockLocation: 50, category: 130, supplierName: 120, invoiceNo: 60, pmbiCode: 30,
};
const REQUIRED: StockField[] = ['productName', 'hsn', 'expiry', 'mrp', 'saleRate', 'gstRate'];
const LABELS: Record<StockField, string> = {
  productName: 'Product Name', company: 'Company', hsn: 'HSN', batchNo: 'Batch', expiry: 'Expiry', pack: 'Pack', packsQty: 'Qty (Packs)',
  unitsQty: 'Qty (Units)', freeQty: 'Free Qty (Packs)', mrp: 'MRP', purchaseRate: 'Rate', saleRate: 'Sale Rate', loosePrice: 'Loose Price', gstRate: 'GST %', stockLocation: 'Stock Location',
  discount: 'Item Discount', category: 'Category', supplierName: 'Distributor Name', invoiceNo: 'Invoice No', invoiceDate: 'Invoice Date', pmbiCode: 'PMBI Drug Code',
};

export type RowErrors = Partial<Record<StockField, string>>;

export function validateStockRow(row: StockRow): RowErrors {
  const errors: RowErrors = {};
  for (const f of REQUIRED) if (!valueOf(row, f).trim()) errors[f] = `${LABELS[f]} is required`;
  for (const [f, max] of Object.entries(LIMITS) as [StockField, number][]) {
    if (valueOf(row, f).trim().length > max) errors[f] = `${LABELS[f]} is too long (max ${max} characters)`;
  }
  for (const f of ['packsQty', 'unitsQty', 'freeQty', 'mrp', 'purchaseRate', 'saleRate', 'loosePrice', 'gstRate', 'discount'] as const) {
    const n = parseAmount(valueOf(row, f));
    if (n === null || errors[f]) continue;
    if (Number.isNaN(n)) errors[f] = `${LABELS[f]} must be a number, 0 or more`;
    else if ((f === 'gstRate' || f === 'discount') && n > 100) errors[f] = `${LABELS[f]} cannot be more than 100`;
    else if (n > 10_000_000) errors[f] = `${LABELS[f]} is too large`;
  }
  if (parsePack(row.pack) === null) errors.pack = 'Pack must be a whole number from 1 to 1000';
  if (!errors.expiry && !parseExpiry(row.expiry)) errors.expiry = 'Expiry must be a date like 10/27, 10/2027 or 31/10/2027';
  if (row.invoiceDate.trim() && !parseDay(row.invoiceDate)) errors.invoiceDate = 'Invoice Date must be a date like 25/10/2026';
  return errors;
}

/** Stock is kept in packs, in thousandths. */
export const qtyToMilli = (packs: number, units: number, unitsPerPack: number) => Math.round(packs * 1000 + (units * 1000) / unitsPerPack);

/** Thousandths of a pack -> whole packs + loose units. */
export function splitQty(milli: number, unitsPerPack: number): { packs: number; units: number } {
  const total = Math.round((Math.abs(milli) * unitsPerPack) / 1000);
  const sign = milli < 0 ? -1 : 1;
  return { packs: sign * Math.floor(total / unitsPerPack) || 0, units: sign * (total % unitsPerPack) || 0 };
}

export interface StockValues {
  productName: string;
  company: string | null;
  hsn: string;
  batchNo: string | null;
  expiry: string;
  unitsPerPack: number;
  /** Everything received, free goods included. */
  qtyMilli: number;
  freeMilli: number;
  mrpMinor: number;
  costMinor: number;
  priceMinor: number;
  loosePriceMinor: number;
  gstBp: number;
  stockLocation: string | null;
  discount: number;
  category: string | null;
  supplierName: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  pmbiCode: string | null;
}

/** Default per-unit loose price from Sale Rate and Pack (`Sale Rate / Units per Pack`). */
export function computeDefaultLoosePriceText(saleRateText: string, packText: string): string {
  const rate = parseAmount(saleRateText);
  if (rate === null || Number.isNaN(rate) || rate < 0) return '';
  const pack = Math.max(1, parsePack(packText) ?? 1);
  return (rate / pack).toFixed(2);
}

/** Only for a row that validateStockRow() accepted. */
export function stockRowValues(row: StockRow): StockValues {
  const text = (f: StockField) => valueOf(row, f).trim() || null;
  const amount = (f: StockField) => parseAmount(valueOf(row, f)) ?? 0;
  const unitsPerPack = parsePack(row.pack)!;
  const priceMinor = Math.round(amount('saleRate') * 100);
  const rawLoose = parseAmount(valueOf(row, 'loosePrice'));
  const loosePriceMinor = rawLoose !== null && !Number.isNaN(rawLoose)
    ? Math.round(rawLoose * 100)
    : Math.round(priceMinor / Math.max(1, unitsPerPack));
  return {
    productName: row.productName.trim(),
    company: text('company'),
    hsn: row.hsn.trim(),
    batchNo: text('batchNo'),
    expiry: parseExpiry(row.expiry)!,
    unitsPerPack,
    qtyMilli: qtyToMilli(amount('packsQty') + amount('freeQty'), amount('unitsQty'), unitsPerPack),
    freeMilli: qtyToMilli(amount('freeQty'), 0, unitsPerPack),
    mrpMinor: Math.round(amount('mrp') * 100),
    costMinor: Math.round(amount('purchaseRate') * 100),
    priceMinor,
    loosePriceMinor,
    gstBp: Math.round(amount('gstRate') * 100),
    stockLocation: text('stockLocation'),
    discount: amount('discount'),
    category: text('category'),
    supplierName: text('supplierName'),
    invoiceNo: text('invoiceNo'),
    invoiceDate: row.invoiceDate.trim() ? parseDay(row.invoiceDate) : null,
    pmbiCode: text('pmbiCode'),
  };
}

// ── Purchase details (top of Step 2) ────────────────────────────────────────

/** Distributor, invoice number and invoice date are kept on the rows, so one file can hold several bills. */
export interface ImportBill {
  /** Invoice: recorded in Purchases as an unpaid bill. Delivery challan: goods only, the bill comes later. */
  type: 'invoice' | 'challan';
  /** GST is charged on top of the rates on the bill. */
  hasGst: boolean;
  /** YYYY-MM-DD or ''. */
  dueDate: string;
}

/** A row of an upload also needs the purchase details. `today` is YYYY-MM-DD. */
export function validateImportRow(row: StockRow, today: string): RowErrors {
  const errors = validateStockRow(row);
  for (const f of ['supplierName', 'invoiceNo', 'invoiceDate'] as const) if (!row[f].trim()) errors[f] = `${LABELS[f]} is required`;
  const date = parseDay(row.invoiceDate);
  if (date && date > today) errors.invoiceDate = 'Invoice Date cannot be in the future';
  return errors;
}

export function dueDateError(bill: ImportBill, invoiceDates: (string | null)[]): string | null {
  if (!bill.dueDate) return null;
  if (!parseExpiry(bill.dueDate)) return 'Payment Due Date is not a valid date.';
  return invoiceDates.some((d) => d !== null && d > bill.dueDate) ? 'Payment Due Date cannot be before the invoice date.' : null;
}

export interface BillGroup { key: string; supplierName: string; invoiceNo: string; invoiceDate: string; indexes: number[]; calc: CalculatedPurchase }

export const billKey = (v: Pick<StockValues, 'supplierName' | 'invoiceNo'>) => `${(v.supplierName ?? '').toLowerCase()}|${(v.invoiceNo ?? '').toLowerCase()}`;

/** One purchase bill per distributor + invoice number. Rows without quantity are not on a bill. */
export function groupBills(values: StockValues[], hasGst: boolean): BillGroup[] {
  const groups = new Map<string, number[]>();
  values.forEach((v, i) => {
    if (v.qtyMilli <= 0) return;
    const key = billKey(v);
    const list = groups.get(key);
    if (list) list.push(i);
    else groups.set(key, [i]);
  });
  return [...groups].map(([key, indexes]) => {
    const first = values[indexes[0]];
    return {
      key, indexes, supplierName: first.supplierName ?? '', invoiceNo: first.invoiceNo ?? '', invoiceDate: first.invoiceDate ?? '',
      calc: calcPurchase({
        lines: indexes.map((i) => ({ itemId: '', name: values[i].productName, billedQtyMilli: values[i].qtyMilli, receivedQtyMilli: values[i].qtyMilli, costMinor: values[i].costMinor, discountMinor: Math.round((values[i].costMinor * values[i].freeMilli) / 1000), taxRateBp: values[i].gstBp })),
        // calcPurchase leaves tax out for a supplier without GSTIN. Here the user said whether the bill has GST.
        supplierGstin: hasGst ? 'GST-IS-ON-THE-BILL' : null,
      }),
    };
  });
}

// ── Product matching ────────────────────────────────────────────────────────

export interface CatalogProduct {
  id: string;
  name: string;
  company: string | null;
  unitsPerPack: number | null;
  /** "Medicines / Tablets" */
  category?: string | null;
  hsn?: string | null;
  /** GST % of the product, when it has one. */
  gstRate?: number | null;
  stockMilli?: number;
  expiry?: string | null;
  lastPurchasedDate?: string | null;
  priceMinor?: number | null;
  loosePriceMinor?: number | null;
}
/** `sure`: very similar name and nothing says it is another medicine (strength, tablet/capsule...). */
export interface ProductMatch { product: CatalogProduct; score: number; sure: boolean }

const FORMS: [RegExp, string][] = [
  [/\b(tablets?|tabs?)\b/g, 'tab'], [/\b(capsules?|caps?)\b/g, 'cap'], [/\b(syrup|syp)\b/g, 'syp'], [/\b(injection|inj)\b/g, 'inj'],
  [/\b(ointment|oint)\b/g, 'oint'], [/\b(suspension|susp)\b/g, 'susp'], [/\b(ip|bp|usp)\b/g, ' '],
];
const normalName = (s: string) => {
  let t = s.toLowerCase().replace(/(\d)\s+(mg|mcg|gm|g|ml|iu|%)/g, '$1$2').replace(/[^a-z0-9.%]+/g, ' ');
  for (const [re, to] of FORMS) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ').trim();
};
const trigrams = (s: string) => {
  const set = new Set<string>();
  for (const word of s.split(' ')) {
    const w = `  ${word} `;
    for (let i = 0; i < w.length - 2; i++) set.add(w.slice(i, i + 3));
  }
  return set;
};
const FORM_WORDS = new Set(['tab', 'cap', 'syp', 'inj', 'oint', 'susp', 'drops', 'gel', 'cream', 'powder', 'solution', 'lotion']);
const formOf = (name: string) => name.split(' ').filter((w) => FORM_WORDS.has(w)).join(' ');
/** The name without "tab", "500mg"...: half the shop has those. Form and strength are compared on their own. */
const brandOf = (name: string) => name.split(' ').filter((w) => !FORM_WORDS.has(w) && !/^[0-9]/.test(w)).join(' ') || name;
/** Word count and the short words: Amlokind AT is not Amlokind, and Telma H is not Telma A. */
const shapeOf = (brand: string) => { const words = brand.split(' '); return `${words.length}:${words.filter((w) => w.length <= 3).sort().join(' ')}`; };
const numbersIn = (s: string) => (s.match(/\d+(\.\d+)?/g) ?? []).map(Number).sort((a, b) => a - b).join(',');

const SURE_SCORE = 0.75;
const MIN_MATCH_SCORE = 0.3;
const MAX_SUGGESTIONS = 5;

/** Finds products with a similar name (shared three-letter pieces, like PostgreSQL's pg_trgm). */
export class ProductMatcher {
  private readonly entries: { product: CatalogProduct; name: string; size: number; numbers: string; form: string; shape: string }[];
  private readonly index = new Map<string, number[]>();

  constructor(products: CatalogProduct[]) {
    this.entries = products.map((product, i) => {
      const name = normalName(product.name);
      const brand = brandOf(name);
      const grams = trigrams(brand);
      for (const g of grams) {
        const list = this.index.get(g);
        if (list) list.push(i);
        else this.index.set(g, [i]);
      }
      return { product, name, size: grams.size, numbers: numbersIn(name), form: formOf(name), shape: shapeOf(brand) };
    });
  }

  match(name: string, company: string): ProductMatch[] {
    const wanted = normalName(name);
    if (!wanted) return [];
    const brand = brandOf(wanted);
    const grams = trigrams(brand);
    const shape = shapeOf(brand);
    const shared = new Map<number, number>();
    for (const g of grams) for (const i of this.index.get(g) ?? []) shared.set(i, (shared.get(i) ?? 0) + 1);
    const numbers = numbersIn(wanted);
    const form = formOf(wanted);
    const maker = company.trim().toLowerCase();
    const found: ProductMatch[] = [];
    for (const [i, n] of shared) {
      const e = this.entries[i];
      let score = e.name === wanted ? 1 : (2 * n) / (grams.size + e.size);
      if (score < MIN_MATCH_SCORE) continue;
      // 250mg is not 500mg, and a syrup is not a tablet: never chosen for the user, only offered.
      const same = numbers === e.numbers && (form === e.form || !form || !e.form);
      const sure = same && shape === e.shape && score >= SURE_SCORE;
      if (!same) score -= 0.15;
      if (maker && e.product.company?.toLowerCase() === maker) score += 0.05;
      found.push({ product: e.product, score, sure });
    }
    return found.sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name)).slice(0, MAX_SUGGESTIONS);
  }
}

export const CREATE_NEW = 'new';

/**
 * What is selected before the user touches the row: a sure match, "Create New Product" when nothing is similar,
 * and nothing when products are only somewhat similar, so stock never lands on the wrong medicine unseen.
 */
export function initialMapping(matches: ProductMatch[]): string {
  if (matches.length === 0) return CREATE_NEW;
  return matches[0].sure ? matches[0].product.id : '';
}

// ── Saving ──────────────────────────────────────────────────────────────────

export interface ImportRow { rowNo: number; target: string; data: StockRow }

/** One line of the save response. */
export type ImportProgress =
  | { saved: number; total: number }
  | { done: true; saved: number; alreadySaved?: boolean }
  | { error: string; rowNo?: number };
