// Wholesale (B2B) pharma invoice: an A4 portrait sheet, kept apart from the retail bill.
// The printed page (HTML) and the downloaded PDF both build from wholesaleBillModel(), so they show the same figures.
//
// What a medical distributor's invoice carries, and why:
//  - Seller name, address, GSTIN and Drug Licence Nos. (20B / 21B): needed on every wholesale drug sale (Drugs Rules 65).
//  - Buyer name, address, GSTIN, Drug Licence No. and state: a wholesaler may sell only to a licensed buyer, and the
//    state decides CGST + SGST or IGST (place of supply).
//  - Per product: manufacturer, pack, HSN, batch, expiry, quantity, free quantity, MRP, rate (PTR), discount %,
//    taxable value, GST % and amount.
//  - GST summary by rate, amount in words, net amount, paid / balance, and the buyer's outstanding.
//  - Due date, order reference, terms, and signatures of the receiver and the seller.
import { fmtMoney, fmtQty, bpToPct, moneyInWords } from './money.ts';
import { shopInitials } from './pharmacyBill.ts';
import { getIndianStateName } from './wholesaleCalculations.ts';

const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const money = (m: number) => fmtMoney(m, { plain: true });

export interface WholesaleBillLineInput {
  name: string;
  company?: string | null;
  pack?: string | null;
  hsn?: string | null;
  batchNo?: string | null;
  expiry?: string | null;
  qtyMilli: number;
  freeQtyMilli?: number | null;
  mrpMinor?: number | null;
  priceMinor: number;
  discountMinor: number;
  discountBp?: number | null;
  taxRateBp: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
}

export interface WholesaleBillInput {
  kind: 'sale' | 'credit_note';
  status: string;
  number: string;
  dateText: string;
  dueDateText?: string | null;
  orderRef?: string | null;
  linkedNumber?: string | null;
  intra: boolean;
  paymentMethod?: string | null;
  notes?: string | null;
  shop: {
    name: string;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    gstin?: string | null;
    drugLicenceNo?: string | null;
    stateCode?: string | null;
    logoUrl?: string | null;
    upiId?: string | null;
    terms?: string | null;
  };
  buyer: {
    name: string;
    contactPerson?: string | null;
    phone?: string | null;
    gstin?: string | null;
    drugLicenceNo?: string | null;
    stateCode?: string | null;
    billingAddress?: string | null;
    shippingAddress?: string | null;
  };
  lines: WholesaleBillLineInput[];
  totals: {
    subtotalMinor: number;
    discountMinor: number;
    taxableMinor: number;
    cgstMinor: number;
    sgstMinor: number;
    igstMinor: number;
    totalMinor: number;
    paidMinor: number;
    balanceMinor: number;
  };
  /** The buyer's unpaid balance on earlier bills, when this bill was made. */
  previousDuesMinor?: number | null;
  billedBy?: string | null;
  printedAtText?: string | null;
}

export interface WholesaleLineView {
  no: string;
  name: string;
  company: string;
  pack: string;
  hsn: string;
  batch: string;
  expiry: string;
  qty: string;
  free: string;
  mrp: string;
  rate: string;
  disc: string;
  taxable: string;
  gst: string;
  amount: string;
}

export interface WholesaleTaxRow { rate: string; taxable: string; cgst: string; sgst: string; igst: string; tax: string }

export interface WholesaleBillModel {
  title: string;
  copyLabel: string;
  isCreditNote: boolean;
  cancelled: boolean;
  intra: boolean;
  shop: { name: string; address: string; contact: string; licence: string; gstin: string; logoUrl: string; initials: string; state: string };
  buyer: { name: string; lines: string[]; gstin: string; licence: string; state: string; phone: string; shipTo: string };
  details: { label: string; value: string }[];
  lines: WholesaleLineView[];
  itemCount: number;
  qtyText: string;
  freeText: string;
  totals: { label: string; value: string }[];
  netLabel: string;
  net: string;
  paid: { label: string; value: string }[];
  outstanding: { label: string; value: string; strong?: boolean }[];
  words: string;
  taxRows: WholesaleTaxRow[];
  taxTotal: WholesaleTaxRow | null;
  terms: string[];
  billedBy: string;
  printedAt: string;
  showQr: boolean;
}

/** Expiry as MM/YY: "2028-02-29" / "2028-02" / "02/28" -> "02/28". */
export function expiryShort(raw?: string | null): string {
  const s = String(raw ?? '').trim();
  if (s.includes(',')) return s.split(',').map((x) => expiryShort(x)).join(', ');
  if (!s) return '-';
  const iso = /^(\d{4})-(\d{1,2})/.exec(s);
  if (iso) return `${iso[2].padStart(2, '0')}/${iso[1].slice(2)}`;
  const mmyy = /^(\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (mmyy) return `${mmyy[1].padStart(2, '0')}/${mmyy[2].slice(-2)}`;
  return s;
}

function discText(l: WholesaleBillLineInput): string {
  if (l.discountBp && l.discountBp > 0) return `${bpToPct(l.discountBp)}%`;
  const gross = Math.round((l.priceMinor * l.qtyMilli) / 1000);
  if (l.discountMinor > 0 && gross > 0) return `${((l.discountMinor / gross) * 100).toFixed(1).replace(/\.0$/, '')}%`;
  return '-';
}

const DEFAULT_TERMS = [
  'Goods once sold will not be taken back or exchanged without prior approval.',
  'Please check batch, expiry and quantity on delivery; report any shortage or damage within 24 hours.',
  'Interest at 18% p.a. may be charged on bills not paid by the due date.',
  'Subject to local jurisdiction only.',
];

export function wholesaleBillModel(b: WholesaleBillInput): WholesaleBillModel {
  const isCreditNote = b.kind === 'credit_note';
  const t = b.totals;
  const lines: WholesaleLineView[] = b.lines.map((l, i) => ({
    no: String(i + 1),
    name: String(l.name || '').toUpperCase(),
    company: String(l.company ?? '').trim(),
    pack: String(l.pack ?? '').trim() || '-',
    hsn: String(l.hsn ?? '').trim() || '-',
    batch: String(l.batchNo ?? '').trim() || '-',
    expiry: expiryShort(l.expiry),
    qty: fmtQty(l.qtyMilli),
    free: l.freeQtyMilli && l.freeQtyMilli > 0 ? fmtQty(l.freeQtyMilli) : '-',
    mrp: l.mrpMinor && l.mrpMinor > 0 ? money(l.mrpMinor) : '-',
    rate: money(l.priceMinor),
    disc: discText(l),
    taxable: money(l.taxableMinor),
    gst: `${bpToPct(l.taxRateBp)}%`,
    amount: money(l.totalMinor),
  }));

  const qtyMilli = b.lines.reduce((s, l) => s + l.qtyMilli, 0);
  const freeMilli = b.lines.reduce((s, l) => s + Math.max(0, l.freeQtyMilli || 0), 0);

  const totals: { label: string; value: string }[] = [{ label: 'Gross Amount', value: money(t.subtotalMinor) }];
  if (t.discountMinor > 0) totals.push({ label: 'Discount', value: `-${money(t.discountMinor)}` });
  totals.push({ label: 'Taxable Value', value: money(t.taxableMinor) });
  if (b.intra) {
    totals.push({ label: 'CGST', value: money(t.cgstMinor) });
    totals.push({ label: 'SGST', value: money(t.sgstMinor) });
  } else {
    totals.push({ label: 'IGST', value: money(t.igstMinor) });
  }

  const byRate = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of b.lines) {
    const e = byRate.get(l.taxRateBp) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    e.taxable += l.taxableMinor; e.cgst += l.cgstMinor; e.sgst += l.sgstMinor; e.igst += l.igstMinor;
    byRate.set(l.taxRateBp, e);
  }
  const taxRows = [...byRate.entries()].sort((x, y) => x[0] - y[0]).map(([bp, e]) => ({
    rate: `${bpToPct(bp)}%`, taxable: money(e.taxable), cgst: money(e.cgst), sgst: money(e.sgst), igst: money(e.igst),
    tax: money(e.cgst + e.sgst + e.igst),
  }));
  const lineTax = b.lines.reduce((s, l) => s + l.cgstMinor + l.sgstMinor + l.igstMinor, 0);
  const lineTaxable = b.lines.reduce((s, l) => s + l.taxableMinor, 0);
  const taxTotal = taxRows.length > 1
    ? {
      rate: 'Total', taxable: money(lineTaxable),
      cgst: money(b.lines.reduce((s, l) => s + l.cgstMinor, 0)), sgst: money(b.lines.reduce((s, l) => s + l.sgstMinor, 0)),
      igst: money(b.lines.reduce((s, l) => s + l.igstMinor, 0)), tax: money(lineTax),
    }
    : null;

  const method = String(b.paymentMethod || '').toLowerCase();
  const paid = isCreditNote
    ? []
    : [
      { label: 'Paid', value: `${money(t.paidMinor)}${t.paidMinor > 0 && method && method !== 'credit' ? ` (${method.toUpperCase()})` : ''}` },
      { label: 'Balance Due', value: money(t.balanceMinor) },
    ];
  const outstanding: WholesaleBillModel['outstanding'] = [];
  if (!isCreditNote && b.previousDuesMinor != null && b.previousDuesMinor > 0) {
    outstanding.push({ label: 'Previous Balance', value: money(b.previousDuesMinor) });
    outstanding.push({ label: 'This Bill Balance', value: money(t.balanceMinor) });
    outstanding.push({ label: 'Total Outstanding', value: money(b.previousDuesMinor + t.balanceMinor), strong: true });
  }

  const details: { label: string; value: string }[] = [
    { label: isCreditNote ? 'Credit Note No.' : 'Invoice No.', value: b.number },
    { label: 'Date', value: b.dateText },
  ];
  if (isCreditNote && b.linkedNumber) details.push({ label: 'Against Invoice', value: b.linkedNumber });
  if (!isCreditNote && b.dueDateText) details.push({ label: 'Due Date', value: b.dueDateText });
  if (b.orderRef) details.push({ label: 'Order Ref.', value: b.orderRef });
  const buyerState = b.buyer.stateCode || b.shop.stateCode || '';
  details.push({ label: 'Place of Supply', value: buyerState ? `${getIndianStateName(buyerState)} (${buyerState})` : '-' });

  const shopState = b.shop.stateCode ? `${getIndianStateName(b.shop.stateCode)} (${b.shop.stateCode})` : '';
  const contact = [b.shop.phone ? `Ph: ${b.shop.phone}` : '', b.shop.email ? `Email: ${b.shop.email}` : ''].filter(Boolean).join('   ');
  const billing = String(b.buyer.billingAddress ?? '').trim();
  const shipping = String(b.buyer.shippingAddress ?? '').trim();

  const terms = (b.shop.terms ? String(b.shop.terms).split(/\n+/) : DEFAULT_TERMS)
    .map((s) => s.replace(/^\s*\(?\d+[).]\s*/, '').trim())
    .filter(Boolean);

  return {
    title: isCreditNote ? 'CREDIT NOTE' : 'TAX INVOICE',
    copyLabel: isCreditNote ? '' : 'Original for Recipient',
    isCreditNote,
    cancelled: b.status === 'voided' || b.status === 'cancelled',
    intra: b.intra,
    shop: {
      name: String(b.shop.name || 'Pharma Distributors').toUpperCase(),
      address: String(b.shop.address ?? '').trim(),
      contact,
      licence: String(b.shop.drugLicenceNo ?? '').trim(),
      gstin: String(b.shop.gstin ?? '').trim(),
      logoUrl: String(b.shop.logoUrl ?? '').trim(),
      initials: shopInitials(b.shop.name || 'Pharma'),
      state: shopState,
    },
    buyer: {
      name: String(b.buyer.name || 'Buyer').toUpperCase(),
      lines: [b.buyer.contactPerson ? `Attn: ${b.buyer.contactPerson}` : '', billing].filter(Boolean),
      gstin: String(b.buyer.gstin ?? '').trim(),
      licence: String(b.buyer.drugLicenceNo ?? '').trim(),
      state: buyerState ? `${getIndianStateName(buyerState)} (${buyerState})` : '',
      phone: String(b.buyer.phone ?? '').trim(),
      shipTo: shipping && shipping !== billing ? shipping : '',
    },
    details,
    lines,
    itemCount: lines.length,
    qtyText: fmtQty(qtyMilli),
    freeText: freeMilli > 0 ? fmtQty(freeMilli) : '',
    totals,
    netLabel: isCreditNote ? 'CREDIT AMOUNT' : 'NET AMOUNT',
    net: money(t.totalMinor),
    paid,
    outstanding,
    words: moneyInWords(t.totalMinor),
    taxRows,
    taxTotal,
    terms,
    billedBy: String(b.billedBy ?? '').trim(),
    printedAt: String(b.printedAtText || b.dateText),
    showQr: !isCreditNote && t.balanceMinor > 0 && Boolean(b.shop.upiId),
  };
}

/** Item columns: label, share of the width, alignment. */
export function wholesaleColumns() {
  const cols: { key: keyof WholesaleLineView; label: string; w: number; align: 'l' | 'c' | 'r' }[] = [
    { key: 'no', label: '#', w: 3, align: 'c' },
    { key: 'name', label: 'Product', w: 21, align: 'l' },
    { key: 'pack', label: 'Pack', w: 5.5, align: 'c' },
    { key: 'hsn', label: 'HSN', w: 6.5, align: 'c' },
    { key: 'batch', label: 'Batch', w: 8, align: 'l' },
    { key: 'expiry', label: 'Exp', w: 5.2, align: 'c' },
    { key: 'qty', label: 'Qty', w: 5, align: 'r' },
    { key: 'free', label: 'Free', w: 4.5, align: 'r' },
    { key: 'mrp', label: 'MRP', w: 6.5, align: 'r' },
    { key: 'rate', label: 'Rate', w: 6.5, align: 'r' },
    { key: 'disc', label: 'Disc', w: 4.6, align: 'c' },
    { key: 'taxable', label: 'Taxable', w: 8, align: 'r' },
    { key: 'gst', label: 'GST', w: 4.5, align: 'c' },
    { key: 'amount', label: 'Amount', w: 8.5, align: 'r' },
  ];
  const sum = cols.reduce((s, c) => s + c.w, 0);
  return cols.map((c) => ({ ...c, w: (c.w / sum) * 100 }));
}

const CSS = `
@page{size:A4 portrait;margin:8mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:Arial,"Helvetica Neue",Helvetica,sans-serif;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
@media screen{
  body{background:#e5e7eb;padding:14px 10px}
  .wb{box-shadow:0 6px 22px rgba(0,0,0,.14);margin:0 auto 16px;background:#fff;padding:8mm;width:210mm}
}
.wb .sheet{min-height:280mm}
@media print{.wb{width:auto;margin:0;padding:0}}
.wb{position:relative;font-size:8.4px;line-height:1.3;font-variant-numeric:tabular-nums}
.sheet{display:flex;flex-direction:column;border:1.2px solid #000}
.l{text-align:left}.c{text-align:center}.r{text-align:right}

.hd{display:flex;border-bottom:1.2px solid #000}
.hd-logo{width:92px;flex:none;border-right:1.2px solid #000;display:flex;align-items:center;justify-content:center;padding:5px}
.hd-logo img{display:block;max-width:100%;max-height:68px;object-fit:contain}
.hd-mono{width:54px;height:54px;border:1.6px solid #000;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:19px}
.hd-shop{flex:1;padding:6px 10px;min-width:0;display:flex;flex-direction:column;justify-content:center}
.hd-name{font-size:17px;font-weight:800;letter-spacing:.4px;line-height:1.1}
.hd-addr{font-size:8.4px;margin-top:2px}
.hd-meta{font-size:8.2px;margin-top:2px;display:flex;flex-wrap:wrap;gap:2px 14px}
.hd-doc{width:30%;flex:none;border-left:1.2px solid #000;display:flex;flex-direction:column}
.hd-title{background:#e9e9e9;border-bottom:1px solid #000;text-align:center;font-weight:800;font-size:11px;letter-spacing:1px;padding:5px 6px}
.hd-copy{display:block;font-weight:600;font-size:7px;letter-spacing:.4px}
.kv{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;padding:5px 9px;font-size:8.4px;align-content:center;flex:1}
.kv span{color:#333}.kv b{text-align:right}
.kv b.big{font-size:11px}

.pa{display:grid;grid-template-columns:1fr 1fr;border-bottom:1.2px solid #000}
.pa>div{padding:5px 9px;font-size:8.4px}
.pa>div+div{border-left:1px solid #000}
.pa .cap{font-size:7.2px;font-weight:800;letter-spacing:.6px;color:#333;margin-bottom:2px}
.pa .nm{font-size:10.5px;font-weight:800}
.pa .gr{display:grid;grid-template-columns:64px 1fr;gap:1px 6px;margin-top:3px}
.pa .gr span{color:#333}

.it{flex:1;display:flex;flex-direction:column}
.it table{width:100%;border-collapse:collapse;table-layout:fixed}
.it thead{display:table-header-group}
.it th{background:#e9e9e9;border-bottom:1px solid #000;border-right:1px solid #000;padding:3.5px 2.5px;font-size:7.4px;font-weight:800;text-transform:uppercase;white-space:nowrap}
.it td{border-right:1px solid #000;padding:3px 2.5px;vertical-align:top;font-size:8.1px;overflow-wrap:anywhere}
.it th:last-child,.it td:last-child{border-right:0}
.it tbody tr{break-inside:avoid}
.it tbody tr+tr td{border-top:1px dotted #9a9a9a}
.it .nm{font-weight:700}
.it .co{font-size:7.1px;color:#333;margin-top:1px}
.it .amt{font-weight:700}
.fill{flex:1;display:grid;min-height:4mm}
.fill>i{border-right:1px solid #000}.fill>i:last-child{border-right:0}

.sm{display:grid;grid-template-columns:1fr 34%;border-top:1.2px solid #000}
.sm-left{padding:5px 9px;display:flex;flex-direction:column;gap:4px;min-width:0}
.sm-count{font-size:8.2px}
.tx{border-collapse:collapse;font-size:7.6px;min-width:70%}
.tx th,.tx td{border:1px solid #000;padding:1.5px 6px;text-align:right}
.tx th{background:#e9e9e9;font-weight:800}
.tx td:first-child,.tx th:first-child{text-align:center}
.tx tr.tot td{font-weight:700}
.sm-pay{display:flex;gap:10px;align-items:center}
.sm-qr svg{width:60px;height:60px;display:block}
.sm-qr div{font-size:7px;font-weight:700;text-align:center}
.sm-right{border-left:1.2px solid #000;display:flex;flex-direction:column}
.tt{width:100%;border-collapse:collapse;font-size:8.6px}
.tt td{padding:2.2px 9px}.tt td+td{text-align:right}
.net{display:flex;justify-content:space-between;align-items:center;background:#e9e9e9;border-top:1.2px solid #000;border-bottom:1.2px solid #000;padding:5px 9px;font-weight:800;font-size:13px}
.paid{padding:3px 9px 4px;font-size:8.3px;display:grid;grid-template-columns:1fr auto;gap:1px 6px}
.paid b{text-align:right}
.os{border-top:1px solid #000;padding:3px 9px 4px;font-size:8.1px;display:grid;grid-template-columns:1fr auto;gap:1px 6px}
.os b{text-align:right}.os .st{font-weight:800}

.ft{display:grid;grid-template-columns:1fr 24% 26%;border-top:1.2px solid #000}
.ft-terms{padding:4px 9px;font-size:7.4px;line-height:1.35}
.ft-terms ol{margin:1px 0 0;padding-left:13px}
.ft-sign{border-left:1.2px solid #000;padding:4px 8px;display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;font-size:7.8px;min-height:20mm}
.ft-sign .line{border-top:1px solid #000;width:85%;padding-top:2px}
.bt{display:flex;justify-content:space-between;gap:8px;padding:3px 9px;border-top:1px solid #000;font-size:7.4px}
.stamp{position:absolute;top:36%;left:24%;transform:rotate(-18deg);font-size:52px;font-weight:900;opacity:.16;border:6px solid #000;padding:2px 18px;letter-spacing:2px}
`;

function sheetHtml(m: WholesaleBillModel, qrMarkup: string): string {
  const cols = wholesaleColumns();
  const colgroup = `<colgroup>${cols.map((c) => `<col style="width:${c.w.toFixed(3)}%">`).join('')}</colgroup>`;
  const head = `<tr>${cols.map((c) => `<th class="${c.align}">${esc(c.label)}</th>`).join('')}</tr>`;
  const rows = m.lines.map((l) => `<tr>${cols.map((c) => {
    if (c.key === 'name') return `<td class="l"><div class="nm">${esc(l.name)}</div>${l.company ? `<div class="co">${esc(l.company)}</div>` : ''}</td>`;
    return `<td class="${c.align}${c.key === 'amount' ? ' amt' : ''}">${esc(l[c.key])}</td>`;
  }).join('')}</tr>`).join('');
  const fill = `<div class="fill" style="grid-template-columns:${cols.map((c) => `${c.w.toFixed(3)}%`).join(' ')}">${cols.map(() => '<i></i>').join('')}</div>`;
  const taxAll = [...m.taxRows, ...(m.taxTotal ? [m.taxTotal] : [])];
  const taxTable = taxAll.length
    ? `<table class="tx"><thead><tr><th>GST</th><th>Taxable</th>${m.intra ? '<th>CGST</th><th>SGST</th>' : '<th>IGST</th>'}<th>Total Tax</th></tr></thead><tbody>${taxAll.map((r) => `<tr${r === m.taxTotal ? ' class="tot"' : ''}><td>${esc(r.rate)}</td><td>${esc(r.taxable)}</td>${m.intra ? `<td>${esc(r.cgst)}</td><td>${esc(r.sgst)}</td>` : `<td>${esc(r.igst)}</td>`}<td>${esc(r.tax)}</td></tr>`).join('')}</tbody></table>`
    : '';

  return `<section class="wb">
  ${m.cancelled ? '<div class="stamp">CANCELLED</div>' : ''}
  <div class="sheet">
    <div class="hd">
      <div class="hd-logo">${m.shop.logoUrl ? `<img src="${esc(m.shop.logoUrl)}" alt="${esc(m.shop.name)} logo">` : `<div class="hd-mono">${esc(m.shop.initials)}</div>`}</div>
      <div class="hd-shop">
        <div class="hd-name">${esc(m.shop.name)}</div>
        ${m.shop.address ? `<div class="hd-addr">${esc(m.shop.address)}</div>` : ''}
        ${m.shop.contact ? `<div class="hd-addr">${esc(m.shop.contact)}</div>` : ''}
        <div class="hd-meta">
          ${m.shop.gstin ? `<span>GSTIN: <b>${esc(m.shop.gstin)}</b></span>` : ''}
          <span>D.L. No: <b>${esc(m.shop.licence || '-')}</b></span>
          ${m.shop.state ? `<span>State: <b>${esc(m.shop.state)}</b></span>` : ''}
        </div>
      </div>
      <div class="hd-doc">
        <div class="hd-title">${esc(m.title)}${m.copyLabel ? `<span class="hd-copy">${esc(m.copyLabel.toUpperCase())}</span>` : ''}</div>
        <div class="kv">${m.details.slice(0, 2).map((d, i) => `<span>${esc(d.label)}</span><b${i === 0 ? ' class="big"' : ''}>${esc(d.value)}</b>`).join('')}</div>
      </div>
    </div>

    <div class="pa">
      <div>
        <div class="cap">BILL TO</div>
        <div class="nm">${esc(m.buyer.name)}</div>
        ${m.buyer.lines.map((x) => `<div>${esc(x)}</div>`).join('')}
        <div class="gr">
          <span>GSTIN</span><b>${esc(m.buyer.gstin || 'Unregistered')}</b>
          <span>D.L. No.</span><b>${esc(m.buyer.licence || '-')}</b>
          ${m.buyer.phone ? `<span>Phone</span><b>${esc(m.buyer.phone)}</b>` : ''}
          ${m.buyer.state ? `<span>State</span><b>${esc(m.buyer.state)}</b>` : ''}
        </div>
      </div>
      <div>
        <div class="cap">${m.buyer.shipTo ? 'SHIP TO / DETAILS' : 'INVOICE DETAILS'}</div>
        ${m.buyer.shipTo ? `<div style="margin-bottom:3px">${esc(m.buyer.shipTo)}</div>` : ''}
        <div class="gr" style="grid-template-columns:86px 1fr">
          ${m.details.slice(2).map((d) => `<span>${esc(d.label)}</span><b>${esc(d.value)}</b>`).join('')}
        </div>
      </div>
    </div>

    <div class="it">
      <table>${colgroup}<thead>${head}</thead><tbody>${rows}</tbody></table>
      ${fill}
    </div>

    <div class="sm">
      <div class="sm-left">
        <div class="sm-count">Items: <b>${m.itemCount}</b> &nbsp; Qty: <b>${esc(m.qtyText)}</b>${m.freeText ? ` &nbsp; Free: <b>${esc(m.freeText)}</b>` : ''}</div>
        ${taxTable}
        <div class="sm-pay">
          ${qrMarkup ? `<div class="sm-qr">${qrMarkup}<div>SCAN TO PAY</div></div>` : ''}
          <div>Amount in words: <b>${esc(m.words)}</b></div>
        </div>
      </div>
      <div class="sm-right">
        <table class="tt">${m.totals.map((r) => `<tr><td>${esc(r.label)}</td><td>${esc(r.value)}</td></tr>`).join('')}</table>
        <div style="flex:1"></div>
        <div class="net"><span>${esc(m.netLabel)}</span><span>Rs. ${esc(m.net)}</span></div>
        ${m.paid.length ? `<div class="paid">${m.paid.map((r) => `<span>${esc(r.label)}</span><b>${esc(r.value)}</b>`).join('')}</div>` : ''}
        ${m.outstanding.length ? `<div class="os">${m.outstanding.map((r) => `<span class="${r.strong ? 'st' : ''}">${esc(r.label)}</span><b class="${r.strong ? 'st' : ''}">${esc(r.value)}</b>`).join('')}</div>` : ''}
      </div>
    </div>

    <div class="ft">
      <div class="ft-terms">
        <b>Terms &amp; Conditions · E&amp;OE</b>
        <ol>${m.terms.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      </div>
      <div class="ft-sign"><div>Received the goods in good condition</div><div class="line">Receiver's Signature &amp; Seal</div></div>
      <div class="ft-sign"><div>For <b>${esc(m.shop.name)}</b></div><div class="line">Authorised Signatory</div></div>
    </div>
    <div class="bt">
      <span>${m.billedBy ? `Prepared by <b>${esc(m.billedBy)}</b> · ` : ''}Printed ${esc(m.printedAt)}</span>
      <span>This is a computer generated invoice.</span>
    </div>
  </div>
</section>`;
}

export function renderWholesaleBillDoc(b: WholesaleBillInput, opts: { qrSvg?: string; autoPrint?: boolean } = {}): string {
  const m = wholesaleBillModel(b);
  const qr = m.showQr ? opts.qrSvg || '' : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(b.number)}</title><style>${CSS}</style></head><body>${sheetHtml(m, qr)}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}
