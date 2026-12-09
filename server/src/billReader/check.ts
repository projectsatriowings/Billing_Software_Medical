import { headerWords, readExpiry, recogniseHeader, type ColumnTarget } from '../../../shared/supplierFile.ts';
import type { Sheet } from './layout.ts';

/**
 * A picture is never read without mistakes, so what was read is checked against the bill itself: quantity x rate must be
 * the amount, the amounts must add up to a total, the lines must be numbered through. What does not fit is shown.
 */

export interface Doubt { row: number; col: number; reason: string }

/** Below this a reading is shown to the user. */
const SURE = 0.75;
const NUMBERS: ColumnTarget[] = ['packsQty', 'freeQty', 'unitsQty', 'mrp', 'purchaseRate', 'saleRate', 'gstRate', 'cgst', 'sgst', 'igst', 'purchaseDiscount', 'discount'];
const DIGITS: Record<string, string> = { O: '0', o: '0', Q: '0', D: '0', l: '1', I: '1', i: '1', '|': '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2' };
const asDigits = (s: string) => s.replace(/[OoQDlIi|!SsBZz]/g, (c) => DIGITS[c]);
const isPlain = (s: string) => /^\d+(\.\d+)?$/.test(s);
const num = (s: string | undefined) => (s && isPlain(s.replace(/[,%₹]/g, '')) ? Number(s.replace(/[,%₹]/g, '')) : null);

export function cleanPictureSheet(sheet: Sheet): { doubts: Doubt[]; notes: string[] } {
  const { cells, conf, products, headerRow } = sheet;
  if (headerRow < 0) return { doubts: [], notes: [] };
  // "GST%" is often read as "GST8" and "Disc %" as "Disc %0".
  const names = cells[headerRow] = cells[headerRow].map((n) => n.replace(/%\s*[0oO]\b/g, '%').replace(/\b([cs]?gst|disc|tax)\s*[8&]$/i, '$1%'));
  const targets = names.map((n) => { const r = recogniseHeader(n); return r && r.score >= 60 ? r.target : undefined; });
  const amounts = names.flatMap((n, i) => (!targets[i] && /\b(amount|amt|value|total|taxable|net)\b/.test(headerWords(n)) ? [i] : []));
  const reasons = new Map<string, string>();
  const doubt = (row: number, col: number, reason: string) => { if (col >= 0 && !reasons.has(`${row}:${col}`)) reasons.set(`${row}:${col}`, reason); };

  for (const row of products) {
    names.forEach((_, col) => {
      const t = targets[col];
      let s = cells[row][col];
      if (!s) return;
      const before = s;
      if ((t && NUMBERS.includes(t)) || amounts.includes(col)) {
        s = s.replace(/^[^\w₹.]+|[^\w%]+$/g, '').replace(/\s+/g, '');
        if (!/^\d+\+\d+$/.test(s)) s = asDigits(s).replace(/(\d),(\d{1,2})$/, '$1.$2').replace(/[,₹]/g, '').replace(/^(\d+)\.(\d{3})\.(\d+)$/, '$1$2.$3');
        if (asDigits(before) !== before) conf[row][col] = Math.min(conf[row][col], 0.5);
      } else if (t === 'hsn') {
        s = asDigits(s).replace(/\D/g, '');
      } else if (t === 'expiry') {
        s = s.replace(/\s+/g, '').replace(/^[^\w]+|[^\w]+$/g, '');
        if (!readExpiry(s)) s = s.replace(/^([^/.-]+)([/.-])([^/.-]+)$/, (m, a, sep, b) => (/^[a-z]{3}$/i.test(a) ? `${a}${sep}${asDigits(b)}` : asDigits(m)));
        if (!readExpiry(s)) { s = before; doubt(row, col, 'This is not a date. Check it on the bill'); }
      } else if (t === 'batchNo') {
        s = s.replace(/\s+/g, '').replace(/^[^\w]+|[^\w]+$/g, '');
      } else if (t === 'pack') {
        s = s.replace(/[.,;]+$/, '').replace(/^(\d+)\s*[!'`"]\s*[Ss5]$/, "$1'S");
      } else if (t === 'productName') {
        s = s.replace(/(\d)O\b/g, '$10').replace(/(\d)\. (?=[A-Z])/g, '$1 ').replace(/^[^\w(]+/, '').replace(/[.,;|]+$/, '')
          // "TELMA40TAB": spaces get lost between letters and numbers.
          .replace(/\b([A-Z]{3,})(\d)/gi, '$1 $2').replace(/(\d)(?=(?:TAB|CAP|SYP|SYR|INJ|DUO|GEL|DROP|CREAM|OINT)[A-Z]*\b)/gi, '$1 ');
      } else if (t === 'company') {
        s = s.replace(/&\./g, '&').replace(/^[^\w]+|[.,;|]+$/g, '');
      }
      cells[row][col] = s;
    });
  }

  // All prices of a column have paise, only one has not: its dot was not seen.
  names.forEach((_, col) => {
    if (!amounts.includes(col) && !['mrp', 'purchaseRate', 'saleRate'].includes(targets[col] ?? '')) return;
    const withDot = products.filter((r) => /\.\d\d$/.test(cells[r][col])).length;
    if (withDot < 2 || withDot < products.length * 0.6) return;
    for (const r of products) if (/^\d{3,}$/.test(cells[r][col])) { cells[r][col] = cells[r][col].replace(/(\d\d)$/, '.$1'); conf[r][col] = Math.min(conf[r][col], 0.5); }
  });

  // Quantity x rate = amount?
  // "Billed" and "Qty" can both be there, one of them empty.
  const colOf = (t: ColumnTarget) => targets.map((x, i) => (x === t ? i : -1)).filter((i) => i >= 0).sort((a, b) => products.filter((r) => cells[r][b]).length - products.filter((r) => cells[r][a]).length)[0] ?? -1;
  const [qty, rate, disc, gst, mrp] = (['packsQty', 'purchaseRate', 'purchaseDiscount', 'gstRate', 'mrp'] as const).map(colOf);
  const factors = (r: number) => {
    const d = 1 - (num(cells[r][disc]) ?? 0) / 100;
    const g = 1 + (num(cells[r][gst]) ?? (num(cells[r][colOf('cgst')]) ?? 0) + (num(cells[r][colOf('sgst')]) ?? 0)) / 100;
    return [1, d, g, d * g];
  };
  const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.06, b * 0.0015);
  const fits = new Map<number, number>();
  if (qty >= 0 && rate >= 0 && amounts.length > 0) {
    for (const r of products) {
      const q = num(cells[r][qty].split('+')[0]); const p = num(cells[r][rate]);
      if (q === null || p === null) continue;
      const k = factors(r).findIndex((f) => amounts.some((a) => { const v = num(cells[r][a]); return v !== null && v > 0 && near(v, q * p * f); }));
      if (k >= 0) fits.set(r, k);
    }
    const calculable = fits.size >= Math.max(2, products.length * 0.5);
    for (const r of products) {
      if (fits.has(r)) {
        // The bill itself proves these.
        for (const c of [qty, rate, ...(fits.get(r)! % 2 === 1 && num(cells[r][disc]) ? [disc] : [])]) conf[r][c] = 1;
        continue;
      }
      if (!calculable) continue;
      const usual = [...fits.values()].sort((a, b) => [...fits.values()].filter((x) => x === b).length - [...fits.values()].filter((x) => x === a).length)[0];
      const p = num(cells[r][rate]);
      if (!cells[r][qty] && p) {
        const q = amounts.map((a) => (num(cells[r][a]) ?? 0) / (p * factors(r)[usual])).find((v) => v >= 0.99 && Math.abs(v - Math.round(v)) < 0.004 * Math.max(1, v / 10));
        if (q) { cells[r][qty] = String(Math.round(q)); doubt(r, qty, 'Not readable, worked out from the amount'); continue; }
      }
      doubt(r, qty, 'Quantity x rate is not the amount on the bill');
      doubt(r, rate, 'Quantity x rate is not the amount on the bill');
    }
  }

  const label = (c: number) => names[c] || 'value';
  for (const r of products) {
    names.forEach((_, c) => { if (targets[c] && cells[r][c] && conf[r][c] < SURE) doubt(r, c, `Not clear in the picture. Compare the ${label(c)} with the bill`); });
    const m = num(cells[r][mrp]); const p = num(cells[r][rate]);
    if (m !== null && p !== null && p > m) doubt(r, mrp, 'The MRP is lower than the rate');
    // Needed, and there for the other products.
    for (const c of [qty, rate, mrp, colOf('expiry'), colOf('batchNo'), colOf('productName')]) if (c >= 0 && !cells[r][c]) doubt(r, c, 'Not readable in the picture');
  }

  // Is a line missing?
  const notes: string[] = [];
  const serial = names.findIndex((n) => /^(#|s|sr|sl|sno|srno|slno|no|serial)?( ?no)?$/.test(headerWords(n)));
  if (serial >= 0) {
    const n = products.map((r) => num(asDigits(cells[r][serial])?.replace(/\D/g, '')));
    const inOrder = n.filter((v, i) => v === i + 1 || (i > 0 && v !== null && n[i - 1] !== null && v === n[i - 1]! + 1)).length;
    if (inOrder >= products.length * 0.6) {
      const have = new Set(n);
      const last = Math.max(...n.filter((v): v is number => v !== null && v <= products.length + 5));
      const gone = Array.from({ length: last }, (_, i) => i + 1).filter((v) => !have.has(v));
      // As many unreadable numbers as missing ones: nothing is missing.
      if (gone.length > 0 && last > products.length) notes.push(`Line ${gone.slice(0, 5).join(', ')} of the bill may be missing.`);
    }
  }
  const printed = cells.flatMap((r, i) => (products.includes(i) || i <= headerRow ? [] : (r.join(' ').match(/\d[\d,]*\.?\d*/g) ?? []).map((s) => Number(s.replace(/,/g, '')))));
  const sums = amounts.map((a) => products.reduce((s, r) => s + (num(cells[r][a]) ?? 0), 0)).filter((s) => s > 0);
  if (sums.some((s) => printed.some((p) => Math.abs(p - s) <= 1))) notes.push('The products add up to the total on the bill.');
  else if (sums.length > 0) notes.push('The total on the bill could not be confirmed: check that no product is missing.');

  return { doubts: [...reasons].map(([key, reason]) => { const [row, col] = key.split(':').map(Number); return { row, col, reason }; }), notes };
}
