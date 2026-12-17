// Pharmacy sale bill (retail): one sheet layout for A5 (half A4, landscape) and A4 (portrait).
// The printed page (HTML) and the downloaded PDF both build from pharmacyBillModel(), so they always show the same figures.
//
// What the bill carries, and why:
//  - Shop name, address, phone, Drug Licence No. and GSTIN: required on a chemist's sale bill (Drugs Rules 65) and a GST invoice.
//  - Bill No., date and time; patient name, gender, mobile; doctor and Rx No.: needed for prescription (Schedule H/H1) sales.
//  - Per medicine: manufacturer, pack, HSN, batch, expiry, quantity, MRP, rate, discount, GST % and amount.
//  - GST summary by rate (CGST / SGST or IGST) on a tax invoice, amount in words, round off, net payable, paid / balance.
//  - Terms, "E&OE", and a signature space for the registered pharmacist.
import { fmtMoney, fmtQty, bpToPct, moneyInWords } from './money.ts';
import type { PrintTemplate } from './types.ts';
import type { PrintableBill, PrintableLine } from './bill.ts';

export type PharmacyPaper = 'a4' | 'a5';

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const money = (m: number) => fmtMoney(m, { plain: true });

/** One bill line, worked out for printing. */
export interface PharmacyLineView {
  no: number;
  name: string;
  company: string;
  schedule: string;
  pack: string;
  hsn: string;
  batch: string;
  expiry: string;
  qty: string;
  mrp: string;
  rate: string;
  disc: string;
  gst: string;
  amount: string;
  /** MRP value of what was sold, in paise (for "You saved"). */
  mrpValueMinor: number;
}

export interface PharmacyTaxRow { rate: string; taxable: string; cgst: string; sgst: string; igst: string; tax: string }

export interface PharmacyBillModel {
  title: string;
  isTaxInvoice: boolean;
  intra: boolean;
  cancelled: boolean;
  /** initials: shown in the logo box when the shop has not uploaded a logo. */
  shop: { name: string; address: string; contact: string; licence: string; gstin: string; logoUrl: string; initials: string };
  number: string;
  date: string;
  patient: { name: string; phone: string; address: string; doctor: string; rxNo: string };
  lines: PharmacyLineView[];
  hasSchedule: boolean;
  itemCount: number;
  totals: { label: string; value: string; strong?: boolean }[];
  netPayable: string;
  paidText: string;
  balanceText: string;
  status: string;
  savedText: string;
  words: string;
  taxRows: PharmacyTaxRow[];
  taxTotal: PharmacyTaxRow | null;
  terms: string[];
  billedBy: string;
  printedAt: string;
  footer: string;
  upiForQr: boolean;
}

/** Split "DOLO 650 TAB (Loose 2/15)" into the medicine name and the loose units sold out of a pack. */
function splitLoose(name: string): { base: string; loose: { units: number; pack: number } | null } {
  const m = /\s*\(Loose\s+(\d+)\s*\/\s*(\d+)\)\s*$/i.exec(name || '');
  if (!m) return { base: (name || '').trim(), loose: null };
  return { base: name.slice(0, m.index).trim(), loose: { units: Number(m[1]), pack: Math.max(1, Number(m[2])) } };
}

/** What one loose unit is called: tablets and capsules by name, anything else "Unit". */
function unitWord(name: string): 'Tab' | 'Cap' | 'Unit' {
  if (/\b(tab|tabs|tablet|tablets)\b/i.test(name)) return 'Tab';
  if (/\b(cap|caps|capsule|capsules)\b/i.test(name)) return 'Cap';
  return 'Unit';
}

function packSize(l: PrintableLine, loosePack: number | null): number {
  if (loosePack) return loosePack;
  const m = /(\d+)/.exec(String(l.pack ?? ''));
  return m ? Math.max(1, Number(m[1])) : 1;
}

function lineView(l: PrintableLine, i: number, isTaxInvoice: boolean): PharmacyLineView {
  const { base, loose } = splitLoose(l.name);
  const word = unitWord(base);
  const per = packSize(l, loose?.pack ?? null);
  const rawPack = String(l.pack ?? '').trim();
  const pack = loose ? `${per}'s` : /\d/.test(rawPack) ? rawPack : '-';

  let qty: string;
  let rateMinor: number;
  if (loose) {
    qty = `${loose.units} ${word}${loose.units === 1 ? '' : 's'}`;
    rateMinor = Math.round(l.priceMinor / per);
  } else {
    const q = fmtQty(l.qtyMilli);
    const strips = per > 1 && word !== 'Unit';
    qty = strips ? `${q} Strip${l.qtyMilli === 1000 ? '' : 's'}` : q;
    rateMinor = l.priceMinor;
  }
  const mrpMinor = l.mrpMinor && l.mrpMinor > 0 ? l.mrpMinor : 0;
  const grossMinor = Math.round((l.priceMinor * l.qtyMilli) / 1000);
  const disc = l.discountMinor > 0 && grossMinor > 0
    ? `${((l.discountMinor / grossMinor) * 100).toFixed(1).replace(/\.0$/, '')}%`
    : '-';
  const schedule = String(l.schedule ?? '').trim().replace(/^schedule\s*/i, '').toUpperCase();

  return {
    no: i + 1,
    name: base.toUpperCase(),
    company: String(l.company ?? '').trim(),
    schedule: schedule && schedule !== 'NONE' && schedule !== '-' ? schedule : '',
    pack,
    hsn: String(l.hsn ?? '').trim() || '-',
    batch: String(l.batchNo ?? '').trim() || '-',
    expiry: String(l.expiry ?? '').trim() || '-',
    qty,
    mrp: mrpMinor ? money(mrpMinor) : '-',
    rate: money(rateMinor),
    disc,
    gst: isTaxInvoice ? `${bpToPct(l.taxRateBp)}%` : '',
    amount: money(l.totalMinor),
    mrpValueMinor: mrpMinor ? Math.round((mrpMinor * l.qtyMilli) / 1000) : Math.max(0, l.totalMinor),
  };
}

const DEFAULT_TERMS = 'Medicines once sold will not be taken back or exchanged.';

/** Up to two letters from the shop name, e.g. "Sri Lakshmi Pharmacy" -> "SL". Used when there is no logo. */
export function shopInitials(name: string): string {
  const skip = /^(the|and|&|of|pharmacy|pharma|medicals?|chemists?|drug|drugs|store|stores)$/i;
  const words = name.replace(/[^A-Za-z0-9 &]/g, ' ').split(/\s+/).filter(Boolean);
  const main = words.filter((w) => !skip.test(w));
  const use = main.length ? main : words;
  const letters = use.slice(0, 2).map((w) => w[0]).join('');
  return (letters || 'Rx').toUpperCase();
}

export function pharmacyBillModel(bill: PrintableBill, tpl: Pick<PrintTemplate, 'terms' | 'footer'>): PharmacyBillModel {
  const t = bill.totals;
  const totalTax = t.cgstMinor + t.sgstMinor + t.igstMinor;
  const isCn = bill.kind === 'credit_note';
  const isTaxInvoice = !isCn && bill.shop.gstEnabled !== false && (totalTax > 0 || Boolean(bill.shop.gstin));
  const title = isCn ? 'CREDIT NOTE' : isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY';

  const rawName = (bill.customer?.name || '').trim();
  const rxMatch = rawName.match(/\[Prescribed by:\s*([^\]]+)\]/i);
  const patientName = rawName.replace(/\s*\[Prescribed by:[^\]]*\]/gi, '').trim();
  const gender = (bill.customer?.gender || '').trim();
  const doctorRaw = (bill.customer?.doctorName || bill.doctorName || (rxMatch ? rxMatch[1] : '') || '').trim();
  const doctor = doctorRaw ? (/^dr\b\.?/i.test(doctorRaw) ? doctorRaw : `Dr. ${doctorRaw}`) : '';

  const lines = bill.lines.map((l, i) => lineView(l, i, isTaxInvoice));
  const mrpValue = lines.reduce((s, l) => s + l.mrpValueMinor, 0);
  const saved = Math.max(0, mrpValue - t.totalMinor);

  const totals: PharmacyBillModel['totals'] = [];
  totals.push({ label: 'Sub Total', value: money(t.subtotalMinor) });
  // Line discounts live on each medicine; the bill-level figure may hold only the extra bill discount.
  const lineDiscount = bill.lines.reduce((s, l) => s + Math.max(0, l.discountMinor || 0), 0);
  const shownDiscount = Math.max(t.discountMinor || 0, lineDiscount);
  if (shownDiscount > 0) totals.push({ label: 'Discount', value: `-${money(shownDiscount)}` });
  if (isTaxInvoice && totalTax > 0) {
    totals.push({ label: 'Taxable Value', value: money(t.taxableMinor) });
    if (bill.intra) {
      totals.push({ label: 'CGST', value: money(t.cgstMinor) });
      totals.push({ label: 'SGST', value: money(t.sgstMinor) });
    } else {
      totals.push({ label: 'IGST', value: money(t.igstMinor) });
    }
  }
  if (t.roundOffMinor !== 0) totals.push({ label: 'Round Off', value: `${t.roundOffMinor > 0 ? '+' : '-'}${money(Math.abs(t.roundOffMinor))}` });

  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of bill.lines) {
    const e = byRate.get(l.taxRateBp) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    e.taxable += l.taxableMinor; e.cgst += l.cgstMinor; e.sgst += l.sgstMinor; e.igst += l.igstMinor;
    byRate.set(l.taxRateBp, e);
  }
  const taxRows: PharmacyTaxRow[] = isTaxInvoice
    ? [...byRate.entries()].sort((a, b) => a[0] - b[0]).map(([bp, e]) => ({
      rate: `${bpToPct(bp)}%`, taxable: money(e.taxable), cgst: money(e.cgst), sgst: money(e.sgst), igst: money(e.igst),
      tax: money(e.cgst + e.sgst + e.igst),
    }))
    : [];
  const taxTotal = taxRows.length > 1
    ? { rate: 'Total', taxable: money(t.taxableMinor), cgst: money(t.cgstMinor), sgst: money(t.sgstMinor), igst: money(t.igstMinor), tax: money(totalTax) }
    : null;

  const methods = bill.payments.filter((p) => p.amountMinor > 0).map((p) => p.method.toUpperCase());
  const paidText = `${money(t.paidMinor)}${methods.length ? ` (${[...new Set(methods)].join(' + ')})` : ''}`;
  const status = (t.paymentStatus || (t.balanceMinor <= 0 ? 'PAID' : t.paidMinor > 0 ? 'PARTIAL' : 'UNPAID')).toUpperCase();

  const hasSchedule = lines.some((l) => l.schedule);
  const terms = String(tpl.terms || DEFAULT_TERMS)
    .split(/\n+/)
    .map((s) => s.replace(/^\s*\(?\d+[).]\s*/, '').trim())
    .filter(Boolean);
  if (!terms.some((s) => /expiry/i.test(s))) terms.push('Please check the medicines and expiry dates before leaving the counter.');
  if (hasSchedule) terms.push('Schedule H / H1 medicines are sold only against a valid prescription.');

  const contact = [bill.shop.phone ? `Ph: ${bill.shop.phone}` : '', bill.shop.email ? `Email: ${bill.shop.email}` : ''].filter(Boolean).join('   ');
  const footer = String(tpl.footer || '').trim();

  return {
    title,
    isTaxInvoice,
    intra: bill.intra,
    cancelled: bill.status === 'cancelled',
    shop: {
      name: (bill.shop.name || 'Pharmacy').toUpperCase(),
      address: (bill.shop.address || '').trim(),
      contact,
      licence: (bill.shop.drugLicenceNo || bill.shop.drugLicenseNo || '').trim(),
      gstin: (bill.shop.gstin || '').trim(),
      logoUrl: (bill.shop.logoUrl || '').trim(),
      initials: shopInitials(bill.shop.name || 'Pharmacy'),
    },
    number: bill.number,
    date: bill.dateText,
    patient: {
      name: patientName ? `${patientName}${gender ? ` (${gender.charAt(0).toUpperCase()})` : ''}` : 'Walk-in Customer',
      phone: (bill.customer?.phone || '').trim(),
      address: (bill.customer?.address || '').trim(),
      doctor,
      rxNo: (bill.customer?.prescriptionNo || '').trim(),
    },
    lines,
    hasSchedule,
    itemCount: lines.length,
    totals,
    netPayable: money(t.totalMinor),
    paidText,
    balanceText: money(t.balanceMinor),
    status,
    savedText: saved > 0 ? money(saved) : '',
    words: moneyInWords(t.totalMinor),
    taxRows,
    taxTotal,
    terms,
    billedBy: (bill.cashierName || bill.billerName || '').trim(),
    printedAt: bill.printedAtText || bill.dateText,
    footer: footer && footer !== 'Thank you! Visit again.' && footer !== String(tpl.terms || '').trim() ? footer : 'Thank you! Get well soon.',
    upiForQr: t.balanceMinor > 0,
  };
}

/** Item table columns: label, share of the width, alignment. GST and HSN appear only on a tax invoice. */
export function pharmacyColumns(isTaxInvoice: boolean) {
  const cols: { key: keyof PharmacyLineView; label: string; w: number; align: 'l' | 'c' | 'r' }[] = [
    { key: 'no', label: '#', w: 3.5, align: 'c' },
    { key: 'name', label: 'Medicine', w: isTaxInvoice ? 27 : 36, align: 'l' },
    { key: 'pack', label: 'Pack', w: 6, align: 'c' },
    ...(isTaxInvoice ? [{ key: 'hsn' as const, label: 'HSN', w: 7, align: 'c' as const }] : []),
    { key: 'batch', label: 'Batch', w: 9.5, align: 'l' },
    { key: 'expiry', label: 'Exp', w: 6, align: 'c' },
    { key: 'qty', label: 'Qty', w: 8, align: 'c' },
    { key: 'mrp', label: 'MRP', w: 7.5, align: 'r' },
    { key: 'rate', label: 'Rate', w: 7.5, align: 'r' },
    { key: 'disc', label: 'Disc', w: 5, align: 'c' },
    ...(isTaxInvoice ? [{ key: 'gst' as const, label: 'GST', w: 5, align: 'c' as const }] : []),
    { key: 'amount', label: 'Amount', w: 9, align: 'r' },
  ];
  const sum = cols.reduce((s, c) => s + c.w, 0);
  return cols.map((c) => ({ ...c, w: (c.w / sum) * 100 }));
}

/** Page content height per paper (mm), after margins. */
const PAGE = {
  a5: { size: 'A5 landscape', margin: 5, contentMm: 137 },
  a4: { size: 'A4 portrait', margin: 8, contentMm: 280 },
} as const;

const CSS = (paper: PharmacyPaper) => `
@page{size:${PAGE[paper].size};margin:${PAGE[paper].margin}mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:Arial,"Helvetica Neue",Helvetica,sans-serif;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{
  body{background:#e5e7eb;padding:14px 10px}
  .pb{box-shadow:0 6px 22px rgba(0,0,0,.14);margin:0 auto 16px;background:#fff;padding:${PAGE[paper].margin}mm;width:210mm}
  .pb .sheet{min-height:${PAGE[paper].contentMm}mm}
}
@media print{
  .pb{width:auto;margin:0;padding:0}
  .pb .sheet{min-height:${PAGE[paper].contentMm}mm}
  .pb{page-break-after:always}.pb:last-child{page-break-after:auto}
}
.pb{position:relative;font-size:8.6px;line-height:1.3;font-variant-numeric:tabular-nums}
.sheet{display:flex;flex-direction:column;border:1.2px solid #000}
.mono{font-variant-numeric:tabular-nums}
.l{text-align:left}.c{text-align:center}.r{text-align:right}

/* Header */
.hd{display:flex;border-bottom:1.2px solid #000}
.hd-logo{width:${paper === 'a4' ? 92 : 80}px;flex:none;border-right:1.2px solid #000;display:flex;align-items:center;justify-content:center;padding:5px}
.hd-logo img{display:block;max-width:100%;max-height:${paper === 'a4' ? 66 : 58}px;object-fit:contain}
.hd-mono{width:${paper === 'a4' ? 54 : 48}px;height:${paper === 'a4' ? 54 : 48}px;border:1.6px solid #000;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${paper === 'a4' ? 19 : 17}px;letter-spacing:.5px}
.hd-shop{flex:1;display:flex;align-items:center;padding:6px 10px;min-width:0}
.hd-name{font-size:${paper === 'a4' ? 17 : 15}px;font-weight:800;letter-spacing:.4px;line-height:1.1}
.hd-addr{font-size:8.6px;margin-top:2px}
.hd-meta{font-size:8.3px;margin-top:2px;display:flex;flex-wrap:wrap;gap:2px 14px}
.hd-meta b{font-weight:700}
.hd-doc{width:31%;flex:none;border-left:1.2px solid #000;display:flex;flex-direction:column}
.hd-title{background:#e9e9e9;border-bottom:1px solid #000;text-align:center;font-weight:800;font-size:10.5px;letter-spacing:1px;padding:4px 6px}
.hd-copy{font-weight:600;font-size:7.5px;letter-spacing:.4px;margin-left:5px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;padding:5px 9px;font-size:8.6px;align-content:center;flex:1}
.kv span{color:#333}.kv b{font-weight:700;text-align:right}
.kv .big{font-size:11px}

/* Patient strip */
.pt{display:grid;grid-template-columns:1fr 1fr;border-bottom:1.2px solid #000}
.pt>div{padding:4px 9px;display:grid;grid-template-columns:62px 1fr;gap:1.5px 6px;font-size:8.6px}
.pt>div+div{border-left:1px solid #000}
.pt span{color:#333}.pt b{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Items */
.it{flex:1;display:flex;flex-direction:column}
.it table{width:100%;border-collapse:collapse;table-layout:fixed}
.it thead{display:table-header-group}
.it th{background:#e9e9e9;border-bottom:1px solid #000;border-right:1px solid #000;padding:3.5px 3px;font-size:7.8px;font-weight:800;text-transform:uppercase;letter-spacing:.3px;white-space:nowrap}
.it td{border-right:1px solid #000;padding:3px 3px;vertical-align:top;font-size:8.4px;overflow-wrap:anywhere}
.it th:last-child,.it td:last-child{border-right:0}
.it tbody tr{break-inside:avoid}
.it tbody tr+tr td{border-top:1px dotted #9a9a9a}
.it .nm{font-weight:700}
.it .co{font-size:7.4px;color:#333;margin-top:1px}
.it .sch{display:inline-block;border:1px solid #000;border-radius:2px;padding:0 3px;margin-left:4px;font-size:7px;font-weight:800;vertical-align:1px}
.it .amt{font-weight:700}
.fill{flex:1;display:grid;min-height:4mm}
.fill>i{border-right:1px solid #000}.fill>i:last-child{border-right:0}

/* Summary */
.sm{display:grid;grid-template-columns:1fr 34%;border-top:1.2px solid #000}
.sm-left{padding:5px 9px;display:flex;flex-direction:column;gap:4px;min-width:0}
.sm-count{font-size:8.4px}
.sm-words{font-size:8.6px}
.sm-words b{font-weight:700}
.sm-saved{font-weight:700;font-size:8.6px}
.tx{border-collapse:collapse;font-size:7.8px;width:auto;min-width:62%}
.tx th,.tx td{border:1px solid #000;padding:1.5px 6px;text-align:right}
.tx th{background:#e9e9e9;font-weight:800}
.tx td:first-child,.tx th:first-child{text-align:center}
.tx tr.tot td{font-weight:700}
.sm-pay{display:flex;gap:10px;align-items:center}
.sm-qr svg{width:58px;height:58px;display:block}
.sm-qr div{font-size:7px;font-weight:700;text-align:center;letter-spacing:.4px}
.sm-right{border-left:1.2px solid #000;display:flex;flex-direction:column}
.tt{width:100%;border-collapse:collapse;font-size:8.8px}
.tt td{padding:2.2px 9px}
.tt td+td{text-align:right}
.net{display:flex;justify-content:space-between;align-items:center;background:#e9e9e9;border-top:1.2px solid #000;border-bottom:1.2px solid #000;padding:5px 9px;font-weight:800;font-size:${paper === 'a4' ? 13 : 12}px}
.paid{padding:3px 9px 5px;font-size:8.4px;display:grid;grid-template-columns:1fr auto;gap:1px 6px}
.paid b{text-align:right}

/* Footer */
.ft{display:grid;grid-template-columns:1fr 34%;border-top:1.2px solid #000}
.ft-terms{padding:4px 9px;font-size:7.6px;line-height:1.35}
.ft-terms ol{margin:1px 0 0;padding-left:13px}
.ft-terms .eo{font-weight:700;font-size:7.6px}
.ft-sign{border-left:1.2px solid #000;padding:4px 9px;display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;font-size:8px;min-height:${paper === 'a4' ? 17 : 13}mm}
.ft-sign b{font-weight:700}
.ft-sign .line{border-top:1px solid #000;width:80%;padding-top:2px}
.bt{display:flex;justify-content:space-between;gap:8px;padding:3px 9px;border-top:1px solid #000;font-size:7.6px}
.stamp{position:absolute;top:38%;left:26%;transform:rotate(-18deg);font-size:44px;font-weight:900;opacity:.18;border:5px solid #000;padding:2px 18px;letter-spacing:2px}
`;

function copySheet(m: PharmacyBillModel, paper: PharmacyPaper, copyLabel: string, qrMarkup: string): string {
  const cols = pharmacyColumns(m.isTaxInvoice);
  const colgroup = `<colgroup>${cols.map((c) => `<col style="width:${c.w.toFixed(3)}%">`).join('')}</colgroup>`;
  const head = `<tr>${cols.map((c) => `<th class="${c.align}">${esc(c.label)}</th>`).join('')}</tr>`;
  const rows = m.lines.map((l) => `<tr>${cols.map((c) => {
    if (c.key === 'name') {
      return `<td class="l"><div class="nm">${esc(l.name)}${l.schedule ? `<span class="sch">${esc(l.schedule)}</span>` : ''}</div>${l.company ? `<div class="co">${esc(l.company)}</div>` : ''}</td>`;
    }
    return `<td class="${c.align}${c.key === 'amount' ? ' amt' : ''}">${esc(l[c.key])}</td>`;
  }).join('')}</tr>`).join('');
  const fill = `<div class="fill" style="grid-template-columns:${cols.map((c) => `${c.w.toFixed(3)}%`).join(' ')}">${cols.map(() => '<i></i>').join('')}</div>`;

  const taxTable = m.taxRows.length
    ? `<table class="tx"><thead><tr><th>GST</th><th>Taxable</th>${m.intra ? '<th>CGST</th><th>SGST</th>' : '<th>IGST</th>'}<th>Total Tax</th></tr></thead><tbody>${[...m.taxRows, ...(m.taxTotal ? [m.taxTotal] : [])].map((r) => `<tr${r === m.taxTotal ? ' class="tot"' : ''}><td>${esc(r.rate)}</td><td>${esc(r.taxable)}</td>${m.intra ? `<td>${esc(r.cgst)}</td><td>${esc(r.sgst)}</td>` : `<td>${esc(r.igst)}</td>`}<td>${esc(r.tax)}</td></tr>`).join('')}</tbody></table>`
    : '';

  return `<section class="pb">
  ${m.cancelled ? '<div class="stamp">CANCELLED</div>' : ''}
  <div class="sheet">
    <div class="hd">
      <div class="hd-logo">${m.shop.logoUrl
        ? `<img src="${esc(m.shop.logoUrl)}" alt="${esc(m.shop.name)} logo">`
        : `<div class="hd-mono">${esc(m.shop.initials)}</div>`}</div>
      <div class="hd-shop">
        <div style="min-width:0">
          <div class="hd-name">${esc(m.shop.name)}</div>
          ${m.shop.address ? `<div class="hd-addr">${esc(m.shop.address)}</div>` : ''}
          ${m.shop.contact ? `<div class="hd-addr">${esc(m.shop.contact)}</div>` : ''}
          <div class="hd-meta">
            <span>D.L. No: <b>${esc(m.shop.licence || '-')}</b></span>
            ${m.shop.gstin ? `<span>GSTIN: <b>${esc(m.shop.gstin)}</b></span>` : ''}
          </div>
        </div>
      </div>
      <div class="hd-doc">
        <div class="hd-title">${esc(m.title)}${copyLabel ? `<span class="hd-copy">· ${esc(copyLabel.toUpperCase())}</span>` : ''}</div>
        <div class="kv">
          <span>Bill No.</span><b class="big">${esc(m.number)}</b>
          <span>Date</span><b>${esc(m.date)}</b>
        </div>
      </div>
    </div>

    <div class="pt">
      <div>
        <span>Patient</span><b>${esc(m.patient.name)}</b>
        <span>Mobile</span><b>${esc(m.patient.phone || '-')}</b>
        ${m.patient.address ? `<span>Address</span><b>${esc(m.patient.address)}</b>` : ''}
      </div>
      <div>
        <span>Doctor</span><b>${esc(m.patient.doctor || '-')}</b>
        <span>Rx No.</span><b>${esc(m.patient.rxNo || '-')}</b>
      </div>
    </div>

    <div class="it">
      <table>${colgroup}<thead>${head}</thead><tbody>${rows}</tbody></table>
      ${fill}
    </div>

    <div class="sm">
      <div class="sm-left">
        <div class="sm-count">Items: <b>${m.itemCount}</b></div>
        ${taxTable}
        <div class="sm-pay">
          ${qrMarkup ? `<div class="sm-qr">${qrMarkup}<div>SCAN TO PAY</div></div>` : ''}
          <div>
            <div class="sm-words">Amount in words: <b>${esc(m.words)}</b></div>
            ${m.savedText ? `<div class="sm-saved">You saved Rs. ${esc(m.savedText)} on MRP</div>` : ''}
          </div>
        </div>
      </div>
      <div class="sm-right">
        <table class="tt">${m.totals.map((r) => `<tr><td>${esc(r.label)}</td><td class="mono">${esc(r.value)}</td></tr>`).join('')}</table>
        <div style="flex:1"></div>
        <div class="net"><span>NET PAYABLE</span><span class="mono">Rs. ${esc(m.netPayable)}</span></div>
        <div class="paid">
          <span>Paid</span><b class="mono">${esc(m.paidText)}</b>
          <span>Balance</span><b class="mono">${esc(m.balanceText)}</b>
        </div>
      </div>
    </div>

    <div class="ft">
      <div class="ft-terms">
        <span class="eo">Terms &amp; Conditions · E&amp;OE</span>
        <ol>${m.terms.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      </div>
      <div class="ft-sign">
        <div>For <b>${esc(m.shop.name)}</b></div>
        <div class="line">Registered Pharmacist</div>
      </div>
    </div>
    <div class="bt">
      <span>${m.billedBy ? `Billed by <b>${esc(m.billedBy)}</b> · ` : ''}Printed ${esc(m.printedAt)}</span>
      <span><b>${esc(m.footer)}</b></span>
    </div>
  </div>
</section>`;
}

export function renderPharmacyBillDoc(
  bill: PrintableBill,
  tpl: PrintTemplate,
  paper: PharmacyPaper,
  opts: { qrSvg?: string; autoPrint?: boolean; copyLabels: string[] },
): string {
  const m = pharmacyBillModel(bill, tpl);
  const qr = m.upiForQr ? opts.qrSvg || '' : '';
  const sections = opts.copyLabels.map((c) => copySheet(m, paper, c, qr)).join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="bill-paper" content="${paper}"><title>${esc(bill.number)}</title><style>${CSS(paper)}</style></head><body>${sections}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}
