import { fmtMoney, fmtQty, bpToPct, moneyInWords } from './money.ts';
import type { Lang, PrintTemplate } from './types.ts';
import { stateName } from './states.ts';

export interface PrintableLine {
  name: string;
  hsn?: string | null;
  unit?: string | null;
  pack?: string | null;
  company?: string | null;
  schedule?: string | null;
  rack?: string | null;
  qtyMilli: number;
  priceMinor: number;
  mrpMinor?: number | null;
  discountMinor: number;
  taxRateBp: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  serialNo?: string | null;
  batchNo?: string | null;
  expiry?: string | null;
}
export interface PrintableWholesaleMeta {
  invoiceType?: 'retail' | 'wholesale';
  displayName?: string | null;
  legalName?: string | null;
  logoUrl?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  address?: string | null;
  paymentTerms?: string | null;
  billingAddress?: string | null;
  shippingAddress?: string | null;
  contactPerson?: string | null;
  customerState?: string | null;
  customerStateCode?: string | null;
  bankDetails?: {
    bankName?: string | null;
    accountNo?: string | null;
    branchName?: string | null;
    ifscCode?: string | null;
  } | null;
  terms?: string | null;
  jurisdiction?: string | null;
}

export interface PrintableBill {
  number: string;
  kind: 'sale' | 'credit_note';
  invoiceType?: 'retail' | 'wholesale';
  status?: string;
  dateText: string; // already formatted, e.g. 16 Oct 2026, 11:45
  printedAtText?: string | null;
  cashierName?: string | null;
  counterName?: string | null;
  remarks?: string | null;
  shop: {
    name: string;
    address?: string | null;
    phone?: string | null;
    email?: string | null;
    drugLicenceNo?: string | null;
    drugLicenseNo?: string | null;
    businessType?: string | null;
    gstin?: string | null;
    stateCode?: string | null;
    stateName?: string | null;
    upiId?: string | null;
    logoUrl?: string | null;
    gstEnabled?: boolean;
    bankDetails?: {
      bankName?: string | null;
      accountNo?: string | null;
      branchName?: string | null;
      ifscCode?: string | null;
      accountHolder?: string | null;
      upiId?: string | null;
    } | null;
  };
  doctorName?: string | null;
  billerName?: string | null;
  customer?: {
    name?: string | null;
    gender?: string | null;
    phone?: string | null;
    gstin?: string | null;
    address?: string | null;
    shippingAddress?: string | null;
    contactPerson?: string | null;
    stateCode?: string | null;
    stateName?: string | null;
    doctorName?: string | null;
    prescriptionNo?: string | null;
  } | null;
  lines: PrintableLine[];
  totals: {
    subtotalMinor: number; discountMinor: number; taxableMinor: number; cgstMinor: number; sgstMinor: number; igstMinor: number;
    roundOffMinor: number; totalMinor: number; paidMinor: number; balanceMinor: number;
    paymentStatus?: string;
  };
  payments: { method: string; amountMinor: number }[];
  tender?: { cashReceivedMinor: number; changeReturnedMinor: number } | null;
  customFields: { label: string; value: string }[];
  note?: string | null;
  linkedNumber?: string | null;
  intra: boolean;
  placeState?: string | null;
  wholesale?: PrintableWholesaleMeta | null;
}

export const LABELS: Record<Lang, Record<string, string>> = {
  en: { invoice: 'Invoice', credit_note: 'Credit Note', billNo: 'Bill No', date: 'Date', customer: 'Customer', item: 'Item', qty: 'Qty', rate: 'Rate', disc: 'Disc', taxable: 'Taxable', gst: 'GST', amount: 'Amount', subtotal: 'Subtotal', discount: 'Discount', cgst: 'CGST', sgst: 'SGST', igst: 'IGST', roundOff: 'Round off', total: 'TOTAL', paid: 'Paid', balance: 'Balance due', thanks: 'Thank you! Visit again.', duplicate: 'DUPLICATE COPY', gstin: 'GSTIN', hsn: 'HSN', scanPay: 'Scan to pay', viewBill: 'View bill online', original: 'Original', copy2: 'Duplicate', copy3: 'Triplicate', cancelled: 'CANCELLED', against: 'Against bill', cash: 'Cash', upi: 'UPI', card: 'Card', bank: 'Bank', credit: 'On credit', payment: 'Payment', taxSummary: 'Tax summary', phone: 'Ph', cashReceived: 'Cash Tendered', changeReturn: 'Change Return' },
  ta: { invoice: 'பில்', credit_note: 'கிரெடிட் நோட்', billNo: 'பில் எண்', date: 'தேதி', customer: 'வாடிக்கையாளர்', item: 'பொருள்', qty: 'எண்', rate: 'விலை', disc: 'தள்ளுபடி', taxable: 'வரிக்குட்பட்ட தொகை', gst: 'ஜிஎஸ்டி', amount: 'தொகை', subtotal: 'துணை மொத்தம்', discount: 'தள்ளுபடி', cgst: 'சிஜிஎஸ்டி', sgst: 'எஸ்ஜிஎஸ்டி', igst: 'ஐஜிஎஸ்டி', roundOff: 'முழுமைப்படுத்தல்', total: 'மொத்தம்', paid: 'செலுத்தியது', balance: 'நிலுவை', thanks: 'நன்றி! மீண்டும் வருக.', duplicate: 'நகல்', gstin: 'ஜிஎஸ்டிஎன்', hsn: 'எச்எஸ்என்', scanPay: 'செலுத்த ஸ்கேன் செய்யவும்', viewBill: 'பில்லை ஆன்லைனில் பார்க்க', original: 'அசல்', copy2: 'நகல்', copy3: 'மூன்றாம் நகல்', cancelled: 'ரத்து செய்யப்பட்டது', against: 'பில் எண்', cash: 'ரொக்கம்', upi: 'யுபிஐ', card: 'கார்டு', bank: 'வங்கி', credit: 'கடன்', payment: 'கட்டணம்', taxSummary: 'வரி சுருக்கம்', phone: 'தொ.பே', cashReceived: 'ரொக்கம் பெறப்பட்டது', changeReturn: 'மீதி தொகை' },
  hi: { invoice: 'बिल', credit_note: 'क्रेडिट नोट', billNo: 'बिल नं.', date: 'दिनांक', customer: 'ग्राहक', item: 'सामान', qty: 'मात्रा', rate: 'दर', disc: 'छूट', taxable: 'कर योग्य', gst: 'जीएसटी', amount: 'राशि', subtotal: 'उप-योग', discount: 'छूट', cgst: 'सीजीएसटी', sgst: 'एसजीएसटी', igst: 'आईजीएसटी', roundOff: 'पूर्णांकन', total: 'कुल', paid: 'भुगतान', balance: 'बकाया', thanks: 'धन्यवाद! फिर पधारें।', duplicate: 'डुप्लिकेट कॉपी', gstin: 'जीएसटीआईएन', hsn: 'एचएसएन', scanPay: 'भुगतान के लिए स्कैन करें', viewBill: 'बिल ऑनलाइन देखें', original: 'मूल', copy2: 'डुप्लिकेट', copy3: 'ट्रिप्लिकेट', cancelled: 'रद्द', against: 'बिल नं.', cash: 'नकद', upi: 'यूपीआई', card: 'कार्ड', bank: 'बैंक', credit: 'उधार', payment: 'भुगतान', taxSummary: 'कर सारांश', phone: 'फ़ोन', cashReceived: 'नकद प्राप्त', changeReturn: 'वापसी शेष' },
};

export const esc = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export interface RenderOpts {
  duplicate?: boolean;
  qrSvg?: string; // pre-rendered QR (upi or link) as inline SVG
  qrCaption?: string;
  autoPrint?: boolean;
}

const money = (m: number) => fmtMoney(m, { plain: true });

function taxBreakup(bill: PrintableBill) {
  const by = new Map<number, { taxable: number; cgst: number; sgst: number; igst: number }>();
  for (const l of bill.lines) {
    const e = by.get(l.taxRateBp) ?? { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    e.taxable += l.taxableMinor; e.cgst += l.cgstMinor; e.sgst += l.sgstMinor; e.igst += l.igstMinor;
    by.set(l.taxRateBp, e);
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]);
}

/** Shorten and condense product names into clean retail short-form */
export function shortProductName(name: string, maxLen = 70): string {
  if (!name) return '';
  let s = name
    // Compact spacing around units: 100 g -> 100g, 1 L -> 1L, 5 kg -> 5kg
    .replace(/(\d+)\s*(gram(?:s)?|gms?|gm|g)\b/gi, '$1g')
    .replace(/(\d+)\s*(kilo(?:gram(?:s)?)?|kgs?|kg)\b/gi, '$1kg')
    .replace(/(\d+)\s*(milli(?:litre|liter)(?:s)?|mls?|ml)\b/gi, '$1ml')
    .replace(/(\d+)\s*(litre(?:s)?|liter(?:s)?|ltrs?|lt|l)\b/gi, '$1L')
    .replace(/(\d+)\s*(piece(?:s)?|pcs?|pc)\b/gi, '$1pcs')
    // Standard retail abbreviations
    .replace(/\bRefined\b/gi, 'Ref')
    .replace(/\bSunflower\b/gi, 'Sun')
    .replace(/\bMustard\b/gi, 'Mst')
    .replace(/\bCoconut\b/gi, 'Coc')
    .replace(/\bGroundnut\b/gi, 'Gndnut')
    .replace(/\bVegetable\b/gi, 'Veg')
    .replace(/\bChocolate\b/gi, 'Choc')
    .replace(/\bBiscuits?\b/gi, 'Bisc')
    .replace(/\bPowder\b/gi, 'Pwdr')
    .replace(/\bPremium\b/gi, 'Prem')
    .replace(/\bStandard\b/gi, 'Std')
    .replace(/\bOriginal\b/gi, 'Orig')
    .replace(/\bPacket(?:s)?\b/gi, 'Pkt')
    .replace(/\bBottle(?:s)?\b/gi, 'Btl')
    .replace(/\bShampoo\b/gi, 'Shamp')
    .replace(/\bDetergent\b/gi, 'Det')
    .replace(/\bConditioner\b/gi, 'Cond')
    .replace(/\bToothpaste\b/gi, 'T.Paste')
    .replace(/\bToothbrush\b/gi, 'T.Brush')
    .replace(/\s+/g, ' ')
    .trim();

  if (s.length > maxLen) {
    s = s.slice(0, maxLen).trim();
  }
  return s;
}

/** Split product name intelligently into 2 lines so it never stays as a single line */
export function splitProductIntoTwoLines(name: string, maxPerLine = 18): { line1: string; line2: string } {
  const clean = shortProductName(name, 60);
  const words = clean.split(' ').filter(Boolean);
  if (words.length <= 1) {
    if (words[0] && words[0].length > maxPerLine) {
      return { line1: words[0].slice(0, maxPerLine), line2: words[0].slice(maxPerLine) };
    }
    return { line1: words[0] || '', line2: '' };
  }

  let line1 = '';
  let line2 = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!line1) {
      line1 = word;
    } else if ((line1 + ' ' + word).length <= maxPerLine && line2 === '') {
      line1 += ' ' + word;
    } else {
      line2 += (line2 ? ' ' : '') + word;
    }
  }

  // If line2 is empty but line1 has multiple words, split evenly into 2 lines
  if (!line2 && words.length > 1) {
    const mid = Math.ceil(words.length / 2);
    line1 = words.slice(0, mid).join(' ');
    line2 = words.slice(mid).join(' ');
  }

  return { line1, line2 };
}

function pharmacyLogoMarkup(logoUrl?: string | null): string {
  if (logoUrl) {
    return `<img src="${esc(logoUrl)}" class="ph-logo-img" alt="Logo" />`;
  }
  return `<svg class="ph-logo-svg" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="2" y="2" width="44" height="44" rx="4" stroke="#000" stroke-width="2" fill="#fff"/>
    <path d="M20 11h8v9h9v8h-9v9h-8v-9h-9v-8h9v-9z" fill="#000"/>
  </svg>`;
}

function getInvoiceDocType(bill: PrintableBill): string {
  if (bill.kind === 'credit_note') return 'CREDIT NOTE';
  const totalTax = bill.totals.cgstMinor + bill.totals.sgstMinor + bill.totals.igstMinor;
  const isTaxInvoice = bill.shop.gstEnabled !== false && (totalTax > 0 || Boolean(bill.shop.gstin));
  return isTaxInvoice ? 'TAX INVOICE' : 'BILL OF SUPPLY';
}

function getDiscountPctText(l: PrintableLine): string {
  const grossMinor = Math.round((l.priceMinor * l.qtyMilli) / 1000);
  if (l.discountMinor > 0 && grossMinor > 0) {
    const pct = (l.discountMinor / grossMinor) * 100;
    return `${pct.toFixed(1).replace(/\.0$/, '')}%`;
  }
  return '-';
}

function getPaymentStatusLabel(bill: PrintableBill): string {
  if (bill.totals.paymentStatus) return bill.totals.paymentStatus.toUpperCase();
  if (bill.totals.balanceMinor <= 0) return 'PAID';
  return bill.totals.paidMinor > 0 ? 'PARTIAL' : 'UNPAID';
}

function getParsedPatient(bill: PrintableBill) {
  const rawName = (bill.customer?.name || '').trim();
  const prescribedMatch = rawName.match(/\[Prescribed by:\s*([^\]]+)\]/i);
  const cleanName = rawName.replace(/\s*\[Prescribed by:[^\]]*\]/gi, '').trim();
  const doctorName = (bill.customer?.doctorName || (prescribedMatch ? prescribedMatch[1].trim() : '') || '').trim();
  const gender = (bill.customer?.gender || '').trim();
  const address = (bill.customer?.address || '').trim();
  const phone = (bill.customer?.phone || '').trim();
  const prescriptionNo = (bill.customer?.prescriptionNo || '').trim();
  return {
    name: cleanName,
    gender,
    address,
    phone,
    doctorName,
    prescriptionNo,
  };
}

function hasConfiguredBankDetails(bill: PrintableBill): boolean {
  const bd = bill.shop.bankDetails;
  const upi = (bd?.upiId || bill.shop.upiId || '').trim();
  return Boolean(
    bd?.bankName?.trim() ||
    bd?.accountNo?.trim() ||
    bd?.ifscCode?.trim() ||
    bd?.accountHolder?.trim() ||
    upi
  );
}

function thermalCopy(bill: PrintableBill, tpl: PrintTemplate, L: Record<string, string>, copyLabel: string, opts: RenderOpts): string {
  const title = getInvoiceDocType(bill);
  const isCancelled = bill.status === 'cancelled';
  const t = bill.totals;
  const totalTax = t.cgstMinor + t.sgstMinor + t.igstMinor;
  const patient = getParsedPatient(bill);

  const counterField = bill.customFields.find((f) => f.label.toLowerCase().includes('counter'));
  const loyaltyField = bill.customFields.find((f) => f.label.toLowerCase().includes('loyalty'));
  const posCounter = (bill.counterName || counterField?.value || '').trim();
  const otherCustom = bill.customFields.filter(
    (f) => f !== counterField && !f.label.toLowerCase().includes('loyalty') && f.value
  );

  const itemCount = bill.lines.length;
  const totalQty = bill.lines.reduce((acc, l) => acc + (l.qtyMilli / 1000), 0);

  const itemRows = bill.lines
    .map((l, idx) => {
      const lineMrp = (l.mrpMinor && l.mrpMinor > 0) ? l.mrpMinor : l.priceMinor;
      const metaParts: string[] = [];
      if (l.pack || l.unit) metaParts.push(`Pk:${esc(l.pack || l.unit)}`);
      if (l.company) metaParts.push(esc(l.company));
      if (l.schedule) metaParts.push(`Sch:${esc(l.schedule)}`);
      if (l.batchNo) metaParts.push(`B:${esc(l.batchNo)}`);
      if (l.expiry) metaParts.push(`Exp:${esc(l.expiry)}`);
      if (l.hsn) metaParts.push(`HSN:${esc(l.hsn)}`);
      const discPct = getDiscountPctText(l);
      if (discPct !== '-') metaParts.push(`Dis:${discPct}`);
      else if (tpl.showDiscount && l.discountMinor > 0) metaParts.push(`Disc: -₹${money(l.discountMinor)}`);
      if (l.serialNo) metaParts.push(`SN: ${esc(l.serialNo)}`);

      return `
        <tr class="th-item-tr">
          <td class="col-name">
            <div class="th-item-name">
              <span class="th-idx">${idx + 1}.</span>
              <div class="th-name-text">
                <div class="th-name-title">${esc(l.name ? l.name.trim() : '')}</div>
                ${metaParts.length ? `<div class="name-meta">${metaParts.join(' · ')}</div>` : ''}
              </div>
            </div>
          </td>
          <td class="col-qty">${fmtQty(l.qtyMilli)}</td>
          <td class="col-mrp">${money(lineMrp)}</td>
          <td class="col-store">${money(l.priceMinor)}</td>
          <td class="col-total">${money(l.totalMinor)}</td>
        </tr>
      `;
    })
    .join('');

  const paymentRows = bill.payments
    .filter((p) => p.amountMinor > 0)
    .map((p) => {
      const label = L[p.method] ?? p.method.toUpperCase();
      return `<div class="rw sm"><span>${esc(label)}</span><b>₹${money(p.amountMinor)}</b></div>`;
    })
    .join('');

  const patientDisplay = patient.name
    ? `${esc(patient.name)}${patient.gender ? ` (${esc(patient.gender.toUpperCase())})` : ''}`
    : (patient.phone ? 'Walk-in Patient' : '-');
  const payStatus = getPaymentStatusLabel(bill);
  const remarksText = (bill.remarks || bill.note || '').trim();
  const bd = bill.shop.bankDetails;
  const showBank = hasConfiguredBankDetails(bill);
  const upiVal = (bd?.upiId || bill.shop.upiId || '').trim();

  return `<section class="copy th-bill">
  ${isCancelled ? `<div class="stamp">${L.cancelled}</div>` : ''}

  <div class="th-brand">
    <div class="th-brand-row">
      <div class="th-logo-box">${pharmacyLogoMarkup(bill.shop.logoUrl)}</div>
      <div class="th-brand-details">
        <div class="shop-name">${esc(bill.shop.name)}</div>
        ${bill.shop.address ? `<div class="c shop-addr">${esc(bill.shop.address)}</div>` : ''}
        <div class="c shop-contact">
          ${bill.shop.phone ? `<span>Contact: ${esc(bill.shop.phone)}</span>` : ''}
          ${bill.shop.phone && bill.shop.email ? `<span class="dot-sep">|</span>` : ''}
          ${bill.shop.email ? `<span>${esc(bill.shop.email)}</span>` : ''}
        </div>
        <div class="c shop-contact">
          ${(bill.shop.drugLicenceNo || bill.shop.drugLicenseNo) ? `<span>Drug Lic: <b>${esc(bill.shop.drugLicenceNo || bill.shop.drugLicenseNo)}</b></span>` : ''}
          ${(bill.shop.drugLicenceNo || bill.shop.drugLicenseNo) && bill.shop.gstEnabled !== false && bill.shop.gstin ? `<span class="dot-sep">|</span>` : ''}
          ${bill.shop.gstEnabled !== false && bill.shop.gstin ? `<span>GSTIN: <b>${esc(bill.shop.gstin)}</b></span>` : ''}
        </div>
      </div>
    </div>
  </div>

  <div class="th-divider"></div>

  <div class="th-title-wrap">
    <span class="th-title-badge">${esc(title)}</span>
    ${copyLabel ? `<span class="th-copy-label">(${esc(copyLabel)})</span>` : ''}
  </div>

  <div class="th-meta-grid">
    <div class="rw">
      <span>Invoice No: <b>${esc(bill.number)}</b></span>
      <span>${esc(bill.dateText)}</span>
    </div>
    <div class="rw sm">
      <span>POS: <b>${esc(posCounter || '-')}</b></span>
      <span>${bill.linkedNumber ? `Against: #${esc(bill.linkedNumber)}` : (bill.cashierName ? `By: ${esc(bill.cashierName)}` : '')}</span>
    </div>
    ${otherCustom.map((c) => `<div class="rw sm"><span>${esc(c.label)}:</span><span>${esc(c.value)}</span></div>`).join('')}
  </div>

  <div class="th-cust-card">
    <div class="rw">
      <span>Patient: <b>${patientDisplay}</b></span>
      <span>Ph: <b>${esc(patient.phone || '-')}</b></span>
    </div>
    ${patient.address ? `<div class="rw sm"><span>Address:</span><span>${esc(patient.address)}</span></div>` : ''}
    <div class="rw sm">
      <span>Doctor: <b>${esc(patient.doctorName || bill.doctorName || '-')}</b></span>
      ${patient.prescriptionNo ? `<span>Rx No: <b>${esc(patient.prescriptionNo)}</b></span>` : '<span></span>'}
    </div>
    ${bill.customer?.gstin ? `<div class="rw sm"><span>GSTIN:</span><span>${esc(bill.customer.gstin)}</span></div>` : ''}
    ${loyaltyField ? `<div class="rw sm th-loyalty-row"><span>${esc(loyaltyField.label)}:</span><span><b>${esc(loyaltyField.value)}</b></span></div>` : ''}
  </div>

  <div class="th-divider"></div>

  <table class="th-bill-table">
    <thead>
      <tr>
        <th class="col-name">DESCRIPTION</th>
        <th class="col-qty">QTY</th>
        <th class="col-mrp">MRP</th>
        <th class="col-store">RATE</th>
        <th class="col-total">AMT</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows}
    </tbody>
  </table>

  <div class="th-divider-sub"></div>
  <div class="rw th-item-summary">
    <span>Products: <b>${itemCount}</b></span>
    <span>Total Qty: <b>${totalQty % 1 === 0 ? totalQty.toFixed(0) : totalQty.toFixed(2)}</b></span>
  </div>
  <div class="th-divider"></div>

  <div class="th-totals-box">
    <div class="rw sm"><span>Subtotal</span><span>₹${money(t.subtotalMinor)}</span></div>
    ${t.discountMinor > 0 ? `<div class="rw sm"><span>Discount</span><span>-₹${money(t.discountMinor)}</span></div>` : ''}
    ${bill.shop.gstEnabled !== false && totalTax > 0 ? `<div class="rw sm"><span>Tax (GST)</span><span>₹${money(totalTax)}</span></div>` : ''}
    ${t.roundOffMinor !== 0 ? `<div class="rw sm"><span>Round Off</span><span>${t.roundOffMinor > 0 ? '+' : '-'}₹${money(Math.abs(t.roundOffMinor))}</span></div>` : ''}
    <div class="th-net-value-wrap">
      <span class="th-eoe">E.&O.E.</span>
      <div class="th-net-value">
        <span class="th-net-label">TO PAY</span>
        <span class="th-net-amount">₹${money(t.totalMinor)}</span>
      </div>
    </div>
  </div>

  <div class="th-payment-section">
    ${paymentRows ? `<div class="rw th-tender-head"><span>Payment Mode</span><span>Amount</span></div>${paymentRows}` : ''}
    ${bill.tender && bill.tender.cashReceivedMinor > 0 ? `
      <div class="th-tender-details">
        <div class="rw"><span>${L.cashReceived}:</span><b>₹${money(bill.tender.cashReceivedMinor)}</b></div>
        <div class="rw b"><span>${L.changeReturn}:</span><span>₹${money(bill.tender.changeReturnedMinor)}</span></div>
      </div>
    ` : ''}
    <div class="rw sm" style="margin-top:3px"><span>Paid / Balance Due</span><b>₹${money(t.paidMinor)} / ₹${money(t.balanceMinor)}</b></div>
    <div class="th-status-line">STATUS: <b>${esc(payStatus)}</b></div>
  </div>

  ${remarksText ? `<div class="th-remarks-box"><b>Remarks:</b> ${esc(remarksText)}</div>` : ''}

  ${showBank ? `
    <div class="th-bank-box">
      <div class="b xs">BANK DETAILS</div>
      ${bd?.bankName ? `<div class="xs">Bank: ${esc(bd.bankName)}${bd.branchName ? ` (${esc(bd.branchName)})` : ''}</div>` : ''}
      ${bd?.accountNo ? `<div class="xs">A/C: ${esc(bd.accountNo)}${bd.ifscCode ? ` · IFSC: ${esc(bd.ifscCode)}` : ''}</div>` : (bd?.ifscCode ? `<div class="xs">IFSC: ${esc(bd.ifscCode)}</div>` : '')}
      ${bd?.accountHolder ? `<div class="xs">Holder: ${esc(bd.accountHolder)}</div>` : ''}
      ${upiVal ? `<div class="xs">UPI: ${esc(upiVal)}</div>` : ''}
    </div>
  ` : ''}

  ${opts.qrSvg ? `
    <div class="th-qr-wrap">
      <div class="qr">${opts.qrSvg}</div>
      <div class="th-qr-caption">${esc(opts.qrCaption || 'Scan UPI to pay')}</div>
    </div>
  ` : ''}

  <div class="th-divider-double"></div>

  <div class="th-footer">
    ${tpl.terms ? `<div class="c xs foot-important">${esc(tpl.terms)}</div>` : ''}
    <div class="c xs foot-system">Printed: ${esc(bill.printedAtText || bill.dateText)}</div>
    <div class="c xs foot-thanks">${esc(tpl.footer || 'Pharmacy Billing System')}</div>
    ${opts.duplicate ? `<div class="c b dup">${L.duplicate}</div>` : ''}
  </div>
</section>`;
}

function a4Copy(bill: PrintableBill, tpl: PrintTemplate, L: Record<string, string>, copyLabel: string, opts: RenderOpts): string {
  const title = getInvoiceDocType(bill);
  const t = bill.totals;
  const totalTax = t.cgstMinor + t.sgstMinor + t.igstMinor;
  const patient = getParsedPatient(bill);
  const counterField = bill.customFields.find((f) => f.label.toLowerCase().includes('counter'));
  const posRightText = [
    bill.counterName || counterField?.value || '',
    bill.shop.stateCode && bill.shop.stateName ? `${bill.shop.stateCode} - ${bill.shop.stateName}` : (bill.placeState || ''),
  ].filter(Boolean).join(' · ');

  const totalQty = bill.lines.reduce((acc, l) => acc + (l.qtyMilli / 1000), 0);
  const totalQtyStr = totalQty % 1 === 0 ? String(totalQty) : totalQty.toFixed(2);
  const payStatus = getPaymentStatusLabel(bill);
  const remarksText = (bill.remarks || bill.note || '').trim();
  const bd = bill.shop.bankDetails;
  const showBank = hasConfiguredBankDetails(bill);
  const upiVal = (bd?.upiId || bill.shop.upiId || '').trim();

  const itemRows = bill.lines
    .map((l, i) => {
      const lineMrp = (l.mrpMinor && l.mrpMinor > 0) ? l.mrpMinor : l.priceMinor;
      return `<tr>
        <td class="c">${i + 1}</td>
        <td class="l">${esc(l.name ? l.name.trim() : '')}</td>
        <td class="c">${esc(l.pack || l.unit || '-')}</td>
        <td class="l">${esc(l.company || '-')}</td>
        <td class="c">${esc(l.schedule || '-')}</td>
        <td class="c">${esc(l.rack || '-')}</td>
        <td class="c">${esc(l.hsn || '-')}</td>
        <td class="c">${esc(l.batchNo || '-')}</td>
        <td class="c">${esc(l.expiry || '-')}</td>
        <td class="c">${fmtQty(l.qtyMilli)}</td>
        <td class="r">${money(lineMrp)}</td>
        <td class="r">${money(l.priceMinor)}</td>
        <td class="c">${getDiscountPctText(l)}</td>
        <td class="r b">${money(l.totalMinor)}</td>
      </tr>`;
    })
    .join('');

  const minRows = 9;
  const padCount = Math.max(0, minRows - bill.lines.length);
  const padRows = Array.from({ length: padCount }, () =>
    `<tr class="ph-pad-row"><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`
  ).join('');

  const patientDisplay = patient.name
    ? `${esc(patient.name)}${patient.gender ? ` ( ${esc(patient.gender.toUpperCase())} )` : ''}`
    : (patient.phone ? 'Walk-in Patient' : '-');
  const activeCopyText = copyLabel ? copyLabel.toUpperCase() : 'ORIGINAL / DUPLICATE / TRIPLICATE';
  const br = taxBreakup(bill);

  return `<section class="copy ph-a4">
  ${bill.status === 'cancelled' ? `<div class="stamp">${L.cancelled}</div>` : ''}

  <!-- TOP HEADER -->
  <div class="ph-header">
    <div class="ph-type-logo-col">
      <div class="ph-doc-type">${esc(title)}</div>
      <div class="ph-logo-wrap">${pharmacyLogoMarkup(bill.shop.logoUrl)}</div>
    </div>

    <div class="ph-shop-col">
      <div class="ph-shop-name">${esc(bill.shop.name)}</div>
      <div class="ph-shop-addr">${esc(bill.shop.address || '-')}</div>
      <table class="ph-shop-meta">
        <tr><td class="lbl">CONTACT</td><td>${esc(bill.shop.phone || '-')}</td></tr>
        <tr><td class="lbl">EMAIL ID</td><td>${esc(bill.shop.email || '-')}</td></tr>
        <tr><td class="lbl">DRUG LIC</td><td>${esc(bill.shop.drugLicenceNo || '-')}</td></tr>
        ${bill.shop.gstEnabled !== false && bill.shop.gstin ? `<tr><td class="lbl">GSTIN</td><td>${esc(bill.shop.gstin)}</td></tr>` : ''}
      </table>
    </div>

    <div class="ph-patient-col">
      <div class="ph-inv-top">
        <span class="ph-inv-no">${esc(bill.number)}</span>
        <span class="ph-inv-date">${esc(bill.dateText)}</span>
      </div>
      <table class="ph-patient-table">
        <tr><td class="lbl">PATIENT</td><td colspan="2"><b>${patientDisplay}</b></td></tr>
        <tr><td class="lbl">ADDRESS</td><td colspan="2">${esc(patient.address || '-')}</td></tr>
        <tr>
          <td class="lbl">CONTACT</td>
          <td>${esc(patient.phone || '-')}</td>
          <td class="r">${posRightText ? `<b>POS</b> &nbsp; ${esc(posRightText.toUpperCase())}` : ''}</td>
        </tr>
        <tr>
          <td class="lbl">DOCTOR</td>
          <td colspan="2">${esc(patient.doctorName || '-')}${patient.prescriptionNo ? ` &nbsp; | &nbsp; <b>Rx:</b> ${esc(patient.prescriptionNo)}` : ''}</td>
        </tr>
      </table>
    </div>
  </div>

  <!-- MEDICINE ITEM TABLE -->
  <table class="ph-items-table">
    <thead>
      <tr>
        <th style="width:3%">#</th>
        <th class="l" style="width:19%">DESCRIPTION</th>
        <th style="width:5.5%">PACK</th>
        <th class="l" style="width:8.5%">COMP</th>
        <th style="width:4%">SCH</th>
        <th style="width:5%">RACK</th>
        <th style="width:6.5%">HSN</th>
        <th style="width:8%">BATCH</th>
        <th style="width:6%">EXP</th>
        <th style="width:4.5%">QTY</th>
        <th class="r" style="width:7.5%">MRP</th>
        <th class="r" style="width:7.5%">RATE</th>
        <th style="width:5.5%">DIS %</th>
        <th class="r" style="width:9.5%">AMT</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows}
      ${padRows}
    </tbody>
  </table>

  <!-- BOTTOM SUMMARY GRID -->
  <div class="ph-bottom-grid">
    <div class="ph-remarks-col">
      <div>
        <div class="ph-remarks-head">
          <span>REMARKS</span>
          <span>E&amp;OE</span>
        </div>
        <div class="ph-remarks-body">
          ${remarksText ? esc(remarksText) : '-'}
          ${tpl.terms ? `<div class="ph-terms-note">${esc(tpl.terms)}</div>` : ''}
        </div>
      </div>
      <div class="ph-prod-qty">
        PRODUCTS: <b>${bill.lines.length}</b>, TOTAL QTY: <b>${totalQtyStr}</b>
      </div>
    </div>

    <div class="ph-bank-col">
      ${showBank ? `
        <div class="ph-bank-title">BANK DETAIL</div>
        <div class="ph-bank-sub">${esc([bd?.bankName, bd?.branchName].filter(Boolean).join(', ') || '-')}</div>
        <table class="ph-bank-table">
          <tr><td class="lbl">IFSC</td><td>${esc(bd?.ifscCode || '-')}</td></tr>
          <tr><td class="lbl">A/C No</td><td>${esc(bd?.accountNo || '-')}</td></tr>
          <tr><td class="lbl">Holder</td><td>${esc(bd?.accountHolder || '-')}</td></tr>
          <tr><td class="lbl">UPI ID</td><td><b>${esc(upiVal || '-')}</b></td></tr>
        </table>
      ` : ''}
      ${opts.qrSvg ? `<div class="ph-a4-qr">${opts.qrSvg}</div>` : ''}
    </div>

    <div class="ph-sign-col">
      <div class="ph-sign-space"></div>
      <div class="ph-sign-label">AUTH SIGN</div>
    </div>

    <div class="ph-totals-col">
      <table class="ph-totals-table">
        <tr><td>SUBTOTAL</td><td class="r">${money(t.subtotalMinor)}</td></tr>
        ${t.discountMinor > 0 ? `<tr><td>DISCOUNT</td><td class="r">-${money(t.discountMinor)}</td></tr>` : ''}
        ${bill.shop.gstEnabled !== false && totalTax > 0 ? `
          ${bill.intra ? `
            <tr><td>CGST${br.length === 1 ? ` (${bpToPct(br[0][0] / 2)}%)` : ''}</td><td class="r">${money(t.cgstMinor)}</td></tr>
            <tr><td>SGST${br.length === 1 ? ` (${bpToPct(br[0][0] / 2)}%)` : ''}</td><td class="r">${money(t.sgstMinor)}</td></tr>
          ` : `
            <tr><td>IGST</td><td class="r">${money(t.igstMinor)}</td></tr>
          `}
        ` : ''}
        <tr><td>ROUND OFF</td><td class="r">${t.roundOffMinor >= 0 ? '' : '-'}${money(Math.abs(t.roundOffMinor))}</td></tr>
        <tr class="ph-topay-row"><td>TO PAY</td><td class="r">Rs ${money(t.totalMinor)}</td></tr>
        <tr class="ph-paiddue-row"><td>PAID/DUE</td><td class="r">${money(t.paidMinor)}/${money(t.balanceMinor)}</td></tr>
        <tr class="ph-status-row"><td>STATUS</td><td class="r">${esc(payStatus)}</td></tr>
      </table>
    </div>
  </div>

  <!-- FOOTER STRIP -->
  <div class="ph-footer">
    <span>${esc(activeCopyText)}</span>
    <span>${bill.cashierName ? `MADE BY <b>${esc(bill.cashierName.toUpperCase())}</b>` : 'PRINTED'} at <b>${esc(bill.printedAtText || bill.dateText)}</b></span>
    <span>${esc(tpl.footer || 'Pharmacy Billing System')}</span>
  </div>
</section>`;
}

export function wholesaleA4Copy(bill: PrintableBill, tpl: PrintTemplate, L: Record<string, string>, copyLabel: string, opts: RenderOpts): string {
  const wh = bill.wholesale || {};
  const t = bill.totals;
  const isInterstate = !bill.intra;
  const displayName = (wh.displayName || (wh.legalName && wh.legalName !== bill.shop.name ? wh.legalName : '') || bill.shop.name || 'WHOLESALE B2B TAX INVOICE').trim();
  const legalName = (wh.legalName || '').trim();
  const logoUrl = wh.logoUrl || bill.shop.logoUrl || '';
  const headOfficeAddress = wh.address || bill.shop.address || '';
  const phone = wh.phone || bill.shop.phone || '';
  const email = wh.email || '';
  const gstin = wh.gstin || bill.shop.gstin || '';

  const buyerName = bill.customer?.name || 'Cash Customer';
  const buyerContactPerson = wh.contactPerson || bill.customer?.contactPerson || '';
  const buyerAddress = wh.billingAddress || bill.customer?.address || '';
  const shippingAddress = wh.shippingAddress || bill.customer?.shippingAddress || buyerAddress;
  const buyerPhone = bill.customer?.phone || '';
  const buyerGstin = bill.customer?.gstin || '';
  const buyerStateCode = wh.customerStateCode || bill.customer?.stateCode || (buyerGstin && buyerGstin.length >= 2 ? buyerGstin.slice(0, 2) : '') || bill.placeState || '';
  const buyerStateName = wh.customerState || bill.customer?.stateName || (buyerStateCode ? stateName(buyerStateCode) : '');

  let totalQtyMilli = 0;
  let primaryUnit = 'Pcs';

  const lineRows = bill.lines.map((l, i) => {
    totalQtyMilli += l.qtyMilli;
    const u = l.unit || 'Pcs';
    if (i === 0) primaryUnit = u;
    const qtyFormatted = fmtQty(l.qtyMilli);
    const rateFormatted = money(l.priceMinor);
    const amountFormatted = money(l.taxableMinor + l.cgstMinor + l.sgstMinor + l.igstMinor);
    const gstRateFormatted = `${bpToPct(l.taxRateBp)}%`;

    return `<tr>
      <td style="text-align:center;">${i + 1}</td>
      <td style="text-align:left;">
        <b>${esc(l.name)}</b>
        ${l.batchNo ? `<div style="font-size:9px;color:#444;">Batch: ${esc(l.batchNo)}</div>` : ''}
        ${l.serialNo ? `<div style="font-size:9px;color:#444;">SN: ${esc(l.serialNo)}</div>` : ''}
      </td>
      <td style="text-align:center;">${esc(l.hsn || '—')}</td>
      <td style="text-align:center;">${gstRateFormatted}</td>
      <td style="text-align:center;">${qtyFormatted}</td>
      <td style="text-align:right;">${rateFormatted}</td>
      <td style="text-align:center;">${esc(u)}</td>
      <td style="text-align:right;">${amountFormatted}</td>
    </tr>`;
  }).join('');

  const minRows = 6;
  const paddingRowCount = Math.max(0, minRows - bill.lines.length);
  const paddingRows = Array.from({ length: paddingRowCount }, () => `
    <tr class="wh-pad-row">
      <td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
    </tr>
  `).join('');

  const totalQtyFormatted = fmtQty(totalQtyMilli);

  // Group by HSN code
  const hsnMap = new Map<string, { hsn: string; qtyMilli: number; taxableMinor: number; taxRateBp: number; taxMinor: number }>();
  for (const l of bill.lines) {
    const code = l.hsn || 'NON-GST';
    const entry = hsnMap.get(code) || { hsn: code, qtyMilli: 0, taxableMinor: 0, taxRateBp: l.taxRateBp, taxMinor: 0 };
    entry.qtyMilli += l.qtyMilli;
    entry.taxableMinor += l.taxableMinor;
    entry.taxMinor += (l.cgstMinor + l.sgstMinor + l.igstMinor);
    hsnMap.set(code, entry);
  }

  const hsnRows = Array.from(hsnMap.values()).map((h) => `
    <tr>
      <td style="text-align:center;">${esc(h.hsn)}</td>
      <td style="text-align:center;">${fmtQty(h.qtyMilli)}</td>
      <td style="text-align:right;">${money(h.taxableMinor)}</td>
      <td style="text-align:center;">${bpToPct(h.taxRateBp)}%</td>
      <td style="text-align:right;">${money(h.taxMinor)}</td>
    </tr>
  `).join('');

  const totalTaxMinor = t.cgstMinor + t.sgstMinor + t.igstMinor;
  const termsText = wh.terms || tpl.terms || `(1) Payments to be made by payee's A/c. Cheque, Draft or NEFT/RTGS.\n(2) Goods once sold and/or delivered will in no circumstances be taken back or exchanged.\n(3) Any Complain for goods should be made within 7 days. after that no complain will be entertained.\n(4) Interest @ 24 % per annum will be charged after due date of the bill.\n(5) We are not responsible for any loss or damage during transit.\n(6) Subject to Jurisdiction.`;
  const termsList = termsText.split('\n').filter(Boolean).map((line) => `<div>${esc(line)}</div>`).join('');

  const activeCopy = copyLabel || 'Original';

  return `<section class="copy wholesale-a4">
  <div class="wh-header-box">
    <div class="wh-title-col">TAX INVOICE</div>
    <div class="wh-brand-col">
      ${logoUrl ? `<img src="${esc(logoUrl)}" style="max-height:42px;margin-bottom:3px;object-fit:contain;" alt="Logo" />` : ''}
      <div class="wh-brand-title">${esc(displayName)}</div>
      ${legalName && legalName !== displayName ? `<div class="wh-brand-sub" style="font-weight:600;">(M/s ${esc(legalName)})</div>` : ''}
      ${headOfficeAddress ? `<div class="wh-brand-sub">HEAD OFFICE : ${esc(headOfficeAddress)}</div>` : ''}
      <div class="wh-brand-sub">PHONE : ${esc(phone)}${email ? `, Email : ${esc(email)}` : ''}</div>
      <div class="wh-brand-sub" style="font-weight:bold;margin-top:2px;">GSTIN &nbsp; ${esc(gstin)}</div>
    </div>
    <div class="wh-copies-col">
      <div class="wh-copy-line ${activeCopy === 'Original' ? 'wh-copy-active' : ''}">Original</div>
      <div class="wh-copy-line ${activeCopy === 'Duplicate' ? 'wh-copy-active' : ''}">Duplicate</div>
      <div class="wh-copy-line ${activeCopy === 'Triplicate' ? 'wh-copy-active' : ''}">Triplicate</div>
      <div style="margin-top:4px;color:#555;">Page 1 of 1</div>
    </div>
  </div>

  <div class="wh-grid-2col">
    <div class="wh-col-buyer">
      <div style="font-size:11px;margin-bottom:3px;"><b>M/S, &nbsp; ${esc(buyerName)}</b></div>
      ${buyerContactPerson ? `<div style="font-size:9.5px;margin-bottom:2px;color:#333;"><b>Attn:</b> ${esc(buyerContactPerson)}</div>` : ''}
      ${buyerAddress ? `<div style="font-size:10px;margin-bottom:3px;color:#222;">${esc(buyerAddress)}</div>` : `<div style="font-size:9.5px;margin-bottom:3px;color:#777;font-style:italic;">Address not configured</div>`}
      ${shippingAddress && shippingAddress !== buyerAddress ? `<div style="font-size:9.5px;margin-bottom:3px;color:#444;"><b>Ship To:</b> ${esc(shippingAddress)}</div>` : ''}
      <div style="font-size:10px;margin-bottom:4px;"><b>Phone :</b> ${esc(buyerPhone || '—')}</div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:10px;margin-top:4px;">
        <div><b>GST NO. :</b> &nbsp; ${esc(buyerGstin || 'Unregistered')}</div>
        <div><b>${esc(buyerStateName || '')}${buyerStateCode ? ` - ${esc(buyerStateCode)}` : ''}</b></div>
      </div>
    </div>
    <div class="wh-col-meta">
      <table class="wh-meta-table">
        <tr>
          <td style="width:50%;"><b>Invoice No :</b> &nbsp; <b>${esc(bill.number)}</b></td>
          <td style="width:50%;"><b>Date :</b> &nbsp; ${esc(bill.dateText.split(',')[0] || bill.dateText)}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Place of Supply :</b> &nbsp; ${esc(buyerStateName ? `${buyerStateName}${buyerStateCode ? ` (${buyerStateCode})` : ''}` : 'As per Delivery Address')}</td>
        </tr>
        <tr>
          <td style="width:50%;"><b>Reverse Charge :</b> &nbsp; No</td>
          <td style="width:50%;"><b>Payment Terms :</b> &nbsp; ${esc(wh.paymentTerms || 'Due on Receipt')}</td>
        </tr>
        <tr>
          <td colspan="2"><b>Supply Type :</b> &nbsp; ${isInterstate ? 'Inter-State B2B Supply (IGST)' : 'Intra-State B2B Supply (CGST + SGST)'}</td>
        </tr>
      </table>
    </div>
  </div>

  <table class="wh-items-table">
    <thead>
      <tr>
        <th style="width:5%;">SR.NO</th>
        <th style="width:40%;text-align:left;">DESCRIPTION</th>
        <th style="width:11%;">HSN CODE</th>
        <th style="width:9%;">GST RATE</th>
        <th style="width:9%;">QUANTITY</th>
        <th style="width:11%;">RATE</th>
        <th style="width:5%;">PER</th>
        <th style="width:10%;">AMOUNT</th>
      </tr>
    </thead>
    <tbody>
      ${lineRows}
      ${paddingRows}
      <tr class="wh-total-row">
        <td colspan="4" style="text-align:right;">Total :-</td>
        <td style="text-align:center;">${totalQtyFormatted}</td>
        <td></td>
        <td></td>
        <td style="text-align:right;">${money(t.subtotalMinor)}</td>
      </tr>
    </tbody>
  </table>

  <div class="wh-post-grid">
    <div class="wh-words-col">
      <div style="font-weight:bold;font-size:9.5px;color:#222;margin-bottom:3px;">Total Amount in Words :</div>
      <div style="font-size:11px;font-weight:bold;line-height:1.35;margin-bottom:8px;">
        Rs. ${moneyInWords(t.totalMinor)} Only
      </div>
      <div style="font-size:8.5px;color:#555;line-height:1.3;border-top:1px dashed #ccc;padding-top:6px;">
        Certified that the particulars given in this tax invoice are true and correct, and the amount indicated represents the price actually charged.
      </div>
    </div>
    <div class="wh-totals-col">
      <table class="wh-totals-table">
        ${t.discountMinor > 0 ? `
          <tr>
            <td class="wh-tot-lbl">DISCOUNT</td>
            <td class="wh-tot-val">-₹${money(t.discountMinor)}</td>
          </tr>
        ` : ''}
        <tr>
          <td class="wh-tot-lbl">Taxable Amount</td>
          <td class="wh-tot-val">${money(t.taxableMinor)}</td>
        </tr>
        ${isInterstate ? `
          <tr>
            <td class="wh-tot-lbl">IGST</td>
            <td class="wh-tot-val">${money(t.igstMinor)}</td>
          </tr>
        ` : `
          <tr>
            <td class="wh-tot-lbl">CGST</td>
            <td class="wh-tot-val">${money(t.cgstMinor)}</td>
          </tr>
          <tr>
            <td class="wh-tot-lbl">SGST</td>
            <td class="wh-tot-val">${money(t.sgstMinor)}</td>
          </tr>
        `}
        ${t.roundOffMinor !== 0 ? `
          <tr>
            <td class="wh-tot-lbl">Round Off</td>
            <td class="wh-tot-val">${t.roundOffMinor > 0 ? '+' : ''}${money(t.roundOffMinor)}</td>
          </tr>
        ` : ''}
        <tr class="wh-grand-tot-row">
          <td style="border-right:1px solid #000;padding:4px 6px;">Total :- &nbsp; <b>${totalQtyFormatted} ${esc(primaryUnit)}</b></td>
          <td style="text-align:right;padding:4px 6px;"><b>RS. &nbsp; ${money(t.totalMinor)}</b></td>
        </tr>
      </table>
    </div>
  </div>

  <table class="wh-hsn-table">
    <thead>
      <tr>
        <th rowspan="2" style="width:25%;">HSN CODE</th>
        <th rowspan="2" style="width:15%;">Quantity</th>
        <th rowspan="2" style="width:25%;">Taxable Amount</th>
        <th colspan="2" style="width:35%;">${isInterstate ? 'Integrated Tax' : 'Central & State Tax'}</th>
      </tr>
      <tr>
        <th style="width:15%;">Rate</th>
        <th style="width:20%;">Amount</th>
      </tr>
    </thead>
    <tbody>
      ${hsnRows}
      <tr style="font-weight:bold;">
        <td style="text-align:right;">Total :</td>
        <td style="text-align:center;">${totalQtyFormatted}</td>
        <td style="text-align:right;">${money(t.taxableMinor)}</td>
        <td></td>
        <td style="text-align:right;">${money(totalTaxMinor)}</td>
      </tr>
    </tbody>
  </table>

  <div class="wh-footer-grid">
    <div class="wh-footer-terms">
      <div style="font-weight:bold;margin-bottom:2px;">TERMS &amp; CONDITION -:</div>
      ${termsList}
      <div style="margin-top:24px;font-weight:bold;font-size:9.5px;">Receiver's Signature</div>
    </div>
    <div class="wh-footer-center">
      E. &amp; O. E.
    </div>
    <div class="wh-footer-sig">
      <div style="font-weight:bold;font-size:11px;">For -: ${esc(displayName)}</div>
      <div style="height:35px;"></div>
      <div style="font-weight:bold;font-size:9.5px;">Authorised Signatory</div>
    </div>
  </div>
</section>`;
}

const CSS = (paper: PrintTemplate['paper']) => {
  const thermal = paper === 'thermal58' || paper === 'thermal80';
  const w = paper === 'thermal58' ? '58mm' : '80mm';
  const page = thermal ? `@page{size:${w} auto;margin:0}` : paper === 'a5' ? '@page{size:A5;margin:8mm}' : '@page{size:A4;margin:12mm}';
  const base = `*{box-sizing:border-box}html,body{margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#000;background:#fff}`;

  if (thermal) {
    const fs = paper === 'thermal58' ? 10 : 11;
    return `${page}${base}
@media screen {
  body { background:#e2e8f0; padding:18px 10px; display:flex; flex-direction:column; align-items:center; min-height:100vh }
  .copy { width:${w === '58mm' ? '66mm' : '100mm'}!important; max-width:96vw!important; background:#ffffff; box-shadow:0 6px 20px rgba(0,0,0,0.12); padding:14px 14px!important; border-radius:4px; margin:0 auto 20px auto!important; border:1px solid #94a3b8 }
}
@media print {
  body { background:#fff; padding:0 }
  .copy { width:${w === '58mm' ? '56mm' : '78mm'}!important; box-shadow:none!important; border-radius:0!important; padding:2mm 1mm!important; margin:0 auto!important; border:none!important }
}
.copy{margin:0 auto;font-size:${fs}px;line-height:1.35;page-break-after:always;position:relative;font-variant-numeric:tabular-nums}.copy:last-child{page-break-after:auto}
.c{text-align:center}.sm{font-size:${fs - 1}px}.xs{font-size:${fs - 2}px;color:#222}.b{font-weight:700}
.rw{display:flex;justify-content:space-between;gap:6px;align-items:baseline}.rw>span:last-child,.rw>b:last-child{text-align:right;white-space:nowrap}

/* Pharmacy Thermal Receipt Components (Black & White Print-Friendly) */
.th-brand{text-align:center;margin-bottom:4px}
.th-brand-row{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;margin-bottom:3px}
.th-logo-box{width:40px;height:40px;flex-shrink:0;display:flex;align-items:center;justify-content:center}
.ph-logo-svg,.ph-logo-img{width:100%;height:100%;object-fit:contain;display:block}
.th-brand-details{width:100%;text-align:center;min-width:0}
.shop-name{font-size:${fs + 2.5}px;font-weight:900;letter-spacing:0.3px;text-transform:uppercase;color:#000;line-height:1.15;margin-bottom:2px}
.shop-addr{font-size:${fs - 1.2}px;color:#111;line-height:1.25;margin-top:2px;word-break:break-word}
.shop-contact{font-size:${fs - 1.5}px;color:#111;margin-top:2px;word-break:break-word}
.dot-sep{margin:0 4px;color:#444}

.th-divider{border-top:1px dashed #000;margin:5px 0}
.th-divider-sub{border-top:1px dashed #666;margin:3px 0}
.th-divider-double{border-top:1.5px solid #000;margin:6px 0}

.th-title-wrap{text-align:center;margin:3px 0}
.th-title-badge{display:inline-block;border:1.5px solid #000;padding:1px 10px;font-size:${fs - 0.5}px;font-weight:800;letter-spacing:0.8px}
.th-copy-label{font-size:${fs - 1.5}px;margin-left:4px;color:#222}

.th-meta-grid{font-size:${fs - 0.5}px;line-height:1.35;margin:3px 0}
.th-cust-card{border:1px solid #000;padding:4px 6px;margin:4px 0;font-size:${fs - 0.8}px;line-height:1.3}

/* Medicine Table */
.th-bill-table{width:100%;border-collapse:collapse;margin:4px 0;table-layout:fixed;font-variant-numeric:tabular-nums}
.th-bill-table thead th{border-bottom:1px solid #000;border-top:1px solid #000;padding:3px 2px;font-size:${fs - 2}px;font-weight:800;color:#000;line-height:1.2}
.th-bill-table thead th.col-name{text-align:left;width:43%}
.th-bill-table thead th.col-qty{text-align:center;width:10%}
.th-bill-table thead th.col-mrp{text-align:right;width:15%}
.th-bill-table thead th.col-store{text-align:right;width:15%}
.th-bill-table thead th.col-total{text-align:right;width:17%}

.th-bill-table tbody td{vertical-align:top;padding:3.5px 2px;border-bottom:1px dashed #bbb}
.th-bill-table tbody tr:last-child td{border-bottom:none}

.th-bill-table td.col-name{text-align:left;word-break:break-word;overflow-wrap:break-word}
.th-item-name{display:flex;align-items:flex-start;gap:3px;min-width:0}
.th-idx{font-weight:800;color:#000;line-height:1.25;flex-shrink:0;font-size:${fs - 0.5}px}
.th-name-text{flex:1;min-width:0}
.th-name-title{font-size:${fs - 0.5}px;font-weight:700;color:#000;line-height:1.25;white-space:normal;word-break:break-word;overflow-wrap:break-word}
.name-meta{font-size:${fs - 2.4}px;color:#222;margin-top:1px;font-weight:normal;line-height:1.2;white-space:normal;word-break:break-word}

.th-bill-table td.col-qty{text-align:center;font-size:${fs - 0.5}px;color:#000;line-height:1.25;padding-top:3.5px}
.th-bill-table td.col-mrp{text-align:right;font-size:${fs - 0.8}px;color:#222;line-height:1.25;padding-top:3.5px}
.th-bill-table td.col-store{text-align:right;font-size:${fs - 0.5}px;color:#000;font-weight:600;line-height:1.25;padding-top:3.5px}
.th-bill-table td.col-total{text-align:right;font-size:${fs - 0.5}px;font-weight:700;color:#000;line-height:1.25;padding-top:3.5px}

.th-item-summary{font-size:${fs - 0.8}px;color:#000;margin:3px 0}

/* Totals */
.th-totals-box{margin-top:4px;font-size:${fs}px}
.th-net-value-wrap{display:flex;justify-content:space-between;align-items:center;border-top:1.5px solid #000;border-bottom:1.5px solid #000;padding:4px 0;margin:4px 0}
.th-eoe{font-size:${fs - 1.5}px;font-weight:800;letter-spacing:0.5px}
.th-net-value{display:flex;align-items:baseline;gap:6px}
.th-net-label{font-size:${fs + 1}px;font-weight:800;letter-spacing:0.4px}
.th-net-amount{font-size:${fs + 3.5}px;font-weight:900}

/* Tender & Payment */
.th-payment-section{margin-top:4px;font-size:${fs}px}
.th-tender-head{font-weight:800;font-size:${fs - 1.2}px;border-bottom:1px dashed #666;padding-bottom:1px;margin-bottom:2px}
.th-tender-details{border:1px solid #000;padding:3px 5px;margin:4px 0;font-size:${fs - 0.8}px}
.th-status-line{text-align:center;font-size:${fs - 1.2}px;border:1px solid #000;padding:2px 4px;margin:4px 0;letter-spacing:0.4px}
.th-remarks-box{border-top:1px dashed #666;padding-top:3px;margin-top:4px;font-size:${fs - 1.5}px;word-break:break-word}
.th-bank-box{border-top:1px dashed #666;padding-top:3px;margin-top:4px;line-height:1.25;word-break:break-word}
.th-savings-line{color:#49364A;font-weight:600}
.th-savings-callout{text-align:center;font-size:${fs - 1}px;font-weight:800;color:#49364A;border:1px dashed #49364A;background:#F4F0F4;padding:3px 6px;border-radius:4px;margin:4px 0}
.th-change-row{color:#49364A;border-top:1px dashed #DDD6DE;padding-top:2px;margin-top:2px;font-size:${fs + 0.5}px}
.th-due-banner{background:#fef2f2;border:1.5px solid #D64C4C;border-radius:4px;padding:3px 6px;margin:4px 0;color:#D64C4C;font-size:${fs + 0.5}px}
.th-settled-badge{text-align:center;font-size:${fs - 1.5}px;font-weight:700;color:#49364A;margin:4px 0 14px 0;letter-spacing:0.5px}

.th-qr-wrap{text-align:center;margin:6px 0}
.th-qr-wrap .qr svg{width:26mm;height:26mm}
.th-qr-caption{font-size:${fs - 1.5}px;font-weight:700;color:#000;margin-top:2px}

.th-footer{margin-top:4px}
.foot-important{font-size:${fs - 2.2}px;color:#111;margin-bottom:2px}
.foot-thanks{font-size:${fs - 1.5}px;font-weight:700;margin-top:2px}
.foot-system{font-size:${fs - 2.2}px;color:#222}

.dup{margin-top:4px;border:1px solid #000;padding:2px}
.stamp{position:absolute;top:25%;left:10%;transform:rotate(-20deg);font-size:24px;font-weight:900;color:#000;opacity:.35;border:3px solid #000;padding:4px 12px}`;
  }

  return `${page}${base}
@media screen {
  body { background:#e2e8f0; padding:20px 12px; display:flex; flex-direction:column; align-items:center; min-height:100vh }
  .copy.a4, .copy.ph-a4 { width:100%!important; max-width:210mm!important; min-height:297mm; background:#ffffff; box-shadow:0 8px 28px rgba(0,0,0,0.12); padding:10mm 10mm!important; margin:0 auto 24px auto!important }
}
@media print {
  @page { size: ${paper === 'a5' ? 'A5 portrait; margin: 6mm;' : 'A4 portrait; margin: 8mm;'} }
  body { background:#fff; padding:0 }
  .copy.a4, .copy.ph-a4 { width:100%!important; max-width:none!important; min-height:auto!important; box-shadow:none!important; border-radius:0!important; padding:0!important; margin:0!important }
}
.copy{font-size:11px;line-height:1.35;page-break-after:always;position:relative;font-variant-numeric:tabular-nums}.copy:last-child{page-break-after:auto}
.c{text-align:center!important}.l{text-align:left!important}.r{text-align:right!important}.b{font-weight:700}

/* Pharmacy A4 Invoice Layout */
.ph-a4{width:100%;max-width:210mm;background:#fff;border:1.5px solid #000;box-sizing:border-box;font-family:Arial,"Helvetica Neue",Helvetica,sans-serif;font-size:10px;color:#000;display:flex;flex-direction:column}
.ph-header{display:flex;border-bottom:1.5px solid #000;align-items:stretch}
.ph-type-logo-col{width:16%;min-width:105px;border-right:1px solid #000;display:flex;flex-direction:column}
.ph-doc-type{font-size:11px;font-weight:800;text-align:center;padding:5px 4px;border-bottom:1px solid #000;letter-spacing:0.3px;text-transform:uppercase}
.ph-logo-wrap{flex:1;display:flex;align-items:center;justify-content:center;padding:6px;min-height:66px}
.ph-logo-img,.ph-logo-svg{max-width:64px;max-height:64px;object-fit:contain;display:block}
.ph-shop-col{width:41%;padding:6px 8px;border-right:1px solid #000;display:flex;flex-direction:column;justify-content:flex-start}
.ph-shop-name{font-size:13.5px;font-weight:800;text-transform:uppercase;letter-spacing:0.3px;margin-bottom:3px;line-height:1.15}
.ph-shop-addr{font-size:9px;color:#111;line-height:1.25;margin-bottom:4px;word-break:break-word}
.ph-shop-meta{width:100%;border-collapse:collapse;font-size:9px}
.ph-shop-meta td{padding:1px 0;vertical-align:top}
.ph-shop-meta td.lbl{width:66px;font-weight:700;color:#111}
.ph-patient-col{width:43%;display:flex;flex-direction:column}
.ph-inv-top{display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-bottom:1px solid #000;font-size:12px;font-weight:800}
.ph-inv-date{font-size:10.5px;font-weight:700}
.ph-patient-table{width:100%;border-collapse:collapse;font-size:9.5px;flex:1}
.ph-patient-table td{padding:3px 8px;vertical-align:top}
.ph-patient-table td.lbl{width:64px;font-weight:700;color:#111}

/* Medicine Items Table (14 Columns) */
.ph-items-table{width:100%;border-collapse:collapse;table-layout:fixed;font-variant-numeric:tabular-nums}
.ph-items-table thead{display:table-header-group}
.ph-items-table th{border-bottom:1.5px solid #000;border-right:1px solid #000;padding:4px 3px;font-size:8.5px;font-weight:800;text-align:center;background:#fff;text-transform:uppercase;white-space:nowrap}
.ph-items-table th:last-child{border-right:none}
.ph-items-table td{border-right:1px solid #000;padding:3.5px 3px;font-size:9px;vertical-align:top;word-break:break-word;overflow-wrap:break-word}
.ph-items-table td:last-child{border-right:none}
.ph-items-table tr{break-inside:avoid}
.ph-pad-row td{height:18px}

/* Bottom Grid */
.ph-bottom-grid{display:flex;border-top:1.5px solid #000;border-bottom:1.5px solid #000;align-items:stretch}
.ph-remarks-col{width:31%;border-right:1px solid #000;padding:6px 8px;display:flex;flex-direction:column;justify-content:space-between;font-size:9.5px}
.ph-remarks-head{display:flex;justify-content:space-between;font-weight:800;margin-bottom:4px}
.ph-remarks-body{font-size:9px;color:#111;line-height:1.3;word-break:break-word}
.ph-terms-note{margin-top:6px;font-size:8px;color:#333;border-top:1px dashed #999;padding-top:4px}
.ph-prod-qty{margin-top:10px;font-size:9.5px;padding-top:4px}
.ph-bank-col{width:31%;border-right:1px solid #000;padding:6px 8px;font-size:9px;display:flex;flex-direction:column;justify-content:flex-start}
.ph-bank-title{font-weight:800;font-size:9.5px;margin-bottom:3px}
.ph-bank-sub{font-size:9px;margin-bottom:3px;word-break:break-word}
.ph-bank-table{width:100%;border-collapse:collapse;font-size:9px}
.ph-bank-table td{padding:1.5px 0;vertical-align:top;word-break:break-word}
.ph-bank-table td.lbl{width:52px;font-weight:700}
.ph-a4-qr{margin-top:6px;text-align:center}
.ph-a4-qr svg{width:70px;height:70px}
.ph-sign-col{width:14%;border-right:1px solid #000;display:flex;flex-direction:column;justify-content:flex-end}
.ph-sign-space{flex:1;min-height:48px;border-bottom:1px solid #000}
.ph-sign-label{text-align:center;font-size:9px;font-weight:700;padding:4px 2px}
.ph-totals-col{width:24%;display:flex;flex-direction:column}
.ph-totals-table{width:100%;border-collapse:collapse;font-size:9.5px;height:100%;font-variant-numeric:tabular-nums}
.ph-totals-table td{padding:3.5px 8px}
.ph-topay-row td{border-top:1.5px solid #000;border-bottom:1px solid #000;font-size:11.5px;font-weight:800;padding:5px 8px}
.ph-paiddue-row td,.ph-status-row td{font-size:9.5px;font-weight:700}

.ph-footer{display:flex;justify-content:space-between;align-items:center;padding:5px 8px;font-size:9px;gap:8px}

/* Shared A4 styles kept for Payment Receipts & Purchase Vouchers */
.top{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:10px}
.top-brand{display:flex;align-items:center;text-align:left}
.shop{font-size:20px;font-weight:700}.sm{font-size:11px;color:#333}.xs{font-size:10px;color:#555}.mu{color:#666}
.meta{text-align:right}.ttl{font-size:20px;font-weight:700;letter-spacing:.5px;text-transform:uppercase}.party{margin:8px 0 12px;padding:8px 10px;background:#f4f4f4;border-radius:4px}
table.items{border-collapse:collapse;width:100%}table.items th{background:#111;color:#fff;font-weight:600;padding:6px 6px;font-size:11px;text-align:right}table.items td{padding:6px;border-bottom:1px solid #ddd;text-align:right;vertical-align:top}
.bottom{display:flex;justify-content:space-between;gap:24px;margin-top:14px;align-items:flex-start}.left{flex:1}.right{width:260px}.rw{display:flex;justify-content:space-between;padding:2px 0}
.tot{font-weight:700;font-size:16px;border-top:2px solid #111;border-bottom:2px solid #111;margin:6px 0;padding:5px 0}table.tx{font-size:11px;margin-bottom:10px;width:auto}table.tx th,table.tx td{border:1px solid #ccc;padding:3px 8px;text-align:right}table.tx th{background:#f0f0f0}
.qr svg{width:110px;height:110px}.terms{margin-top:16px;font-size:10.5px;color:#444;border-top:1px solid #ddd;padding-top:6px}.foot{margin-top:10px;text-align:center;color:#333}.dup{text-align:center;margin-top:8px;border:1px solid #111;padding:2px}
.stamp{position:absolute;top:40%;left:25%;transform:rotate(-20deg);font-size:64px;font-weight:800;color:#000;opacity:.2;border:6px solid #000;padding:6px 24px}

/* Traditional Wholesale A4 Tax Invoice Styles */
@media screen {
  .copy.wholesale-a4 { width:100%!important; max-width:210mm!important; min-height:297mm; background:#ffffff; box-shadow:0 10px 25px rgba(0,0,0,0.15); padding:8mm 10mm!important; margin:0 auto 24px auto!important; }
}
@media print {
  @page { size: A4 portrait; margin: 8mm; }
  body { background:#fff; padding:0; }
  .copy.wholesale-a4 { width:100%!important; max-width:none!important; min-height:auto!important; box-shadow:none!important; padding:0!important; margin:0!important; }
}
.wholesale-a4 { width:100%; max-width:210mm; background:#fff; border:1.5px solid #000; box-sizing:border-box; font-family:Arial,"Helvetica Neue",Helvetica,sans-serif; font-size:10px; line-height:1.25; color:#000; }
.wh-header-box { display:flex; align-items:flex-start; justify-content:space-between; padding:6px 8px; border-bottom:1.5px solid #000; }
.wh-title-col { width:20%; font-size:13px; font-weight:bold; letter-spacing:0.5px; }
.wh-brand-col { width:60%; text-align:center; }
.wh-brand-title { font-size:22px; font-weight:bold; letter-spacing:0.8px; text-transform:uppercase; margin-bottom:2px; }
.wh-brand-sub { font-size:9.5px; color:#111; line-height:1.3; }
.wh-copies-col { width:20%; text-align:right; font-size:9.5px; line-height:1.3; }
.wh-copy-line { color:#555; }
.wh-copy-active { font-weight:bold; color:#000; }
.wh-grid-2col { display:flex; border-bottom:1px solid #000; }
.wh-col-buyer { width:52%; padding:6px 8px; border-right:1px solid #000; }
.wh-col-meta { width:48%; }
.wh-meta-table { width:100%; border-collapse:collapse; }
.wh-meta-table td { border-bottom:1px solid #000; border-right:1px solid #000; padding:3px 6px; font-size:9.5px; }
.wh-meta-table tr td:last-child { border-right:none; }
.wh-meta-table tr:last-child td { border-bottom:none; }
.wh-items-table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.wh-items-table th { border:1px solid #000; padding:3px 4px; font-size:9.5px; font-weight:bold; background:#fafafa; text-align:center; }
.wh-items-table td { border-left:1px solid #000; border-right:1px solid #000; border-bottom:1px solid #eee; padding:3px 4px; font-size:9.5px; }
.wh-pad-row td { height:18px; border-bottom:none; }
.wh-total-row td { border-top:1px solid #000; border-bottom:1px solid #000; font-weight:bold; padding:4px; }
.wh-post-grid { display:flex; border-bottom:1px solid #000; }
.wh-words-col { width:52%; padding:8px 10px; border-right:1px solid #000; font-size:9.5px; line-height:1.35; display:flex; flex-direction:column; justify-content:space-between; }
.wh-totals-col { width:48%; }
.wh-totals-table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.wh-totals-table td { padding:2.5px 6px; font-size:9.5px; }
.wh-totals-table .wh-tot-lbl { text-align:right; width:55%; border-right:1px solid #000; }
.wh-totals-table .wh-tot-val { text-align:right; width:45%; font-weight:600; }
.wh-grand-tot-row td { border-top:1px solid #000; border-bottom:1px solid #000; font-size:11.5px; font-weight:bold; padding:4px 6px; }
.wh-words-box { padding:4px 8px; border-bottom:1px solid #000; font-size:10px; }
.wh-hsn-table { width:100%; border-collapse:collapse; border-bottom:1px solid #000; font-variant-numeric:tabular-nums; }
.wh-hsn-table th, .wh-hsn-table td { border:1px solid #000; padding:2.5px 4px; font-size:9px; }
.wh-hsn-table th { background:#fafafa; text-align:center; font-weight:bold; }
.wh-footer-grid { display:flex; padding:6px 8px; }
.wh-footer-terms { width:58%; font-size:8px; line-height:1.25; }
.wh-footer-center { width:12%; display:flex; align-items:flex-end; justify-content:center; font-size:9.5px; font-weight:bold; padding-bottom:4px; }
.wh-footer-sig { width:30%; text-align:right; display:flex; flex-direction:column; justify-content:space-between; }

/* Boxed Pharmacy A4 Landscape Bill of Supply / Invoice */
@media screen {
  .copy.pharmacy-a4 { width:100%!important; max-width:275mm!important; background:#fff; box-shadow:0 10px 25px rgba(0,0,0,0.14); margin:0 auto 24px auto!important; padding:0!important; }
}
@media print {
  @page { size: A4 landscape; margin: 7mm; }
  body { background:#fff; padding:0; }
  .copy.pharmacy-a4 { width:100%!important; max-width:none!important; box-shadow:none!important; margin:0!important; padding:0!important; }
}
.pharmacy-a4 { width:100%; max-width:275mm; background:#fff; border:1.5px solid #000; box-sizing:border-box; font-family:Arial,"Helvetica Neue",Helvetica,sans-serif; font-size:10px; line-height:1.3; color:#000; }
.ph-top { display:flex; border-bottom:1.2px solid #000; }
.ph-top-left { width:17%; border-right:1px solid #000; display:flex; flex-direction:column; }
.ph-doc-badge { border-bottom:1px solid #000; text-align:center; font-weight:700; font-size:11px; padding:4px 6px; letter-spacing:0.4px; }
.ph-logo-wrap { flex:1; display:flex; align-items:center; justify-content:center; padding:8px; min-height:72px; }
.ph-logo-img { max-width:74px; max-height:66px; object-fit:contain; }
.ph-logo-svg { width:52px; height:52px; }
.ph-top-mid { width:43%; border-right:1px solid #000; padding:6px 9px; }
.ph-shop-name { font-size:15px; font-weight:800; letter-spacing:0.3px; margin-bottom:2px; color:#000; }
.ph-shop-addr { font-size:9.5px; color:#222; margin-bottom:5px; line-height:1.25; }
.ph-top-right { width:40%; display:flex; flex-direction:column; }
.ph-inv-bar { display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #000; padding:4px 8px; font-size:12px; font-weight:700; }
.ph-info-tbl { width:100%; border-collapse:collapse; font-size:9.5px; }
.ph-info-tbl td { padding:1.5px 4px 1.5px 0; vertical-align:top; }
.ph-cust-tbl { margin:4px 8px; width:calc(100% - 16px); }
.ph-lbl { width:64px; font-weight:700; color:#111; }
.ph-items-tbl { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
.ph-items-tbl th { border-bottom:1.2px solid #000; border-right:1px solid #000; padding:4px 5px; font-size:9.5px; font-weight:700; background:#fafafa; text-align:center; }
.ph-items-tbl th:last-child { border-right:none; }
.ph-items-tbl td { border-right:1px solid #000; padding:3.5px 5px; font-size:9.5px; vertical-align:top; }
.ph-items-tbl td:last-child { border-right:none; }
.ph-pad-row td { height:18px; }
.ph-l { text-align:left!important; }
.ph-c { text-align:center!important; }
.ph-r { text-align:right!important; }
.ph-foot { display:flex; border-top:1.2px solid #000; min-height:86px; }
.ph-foot-remarks { width:34%; border-right:1px solid #000; padding:5px 8px; display:flex; flex-direction:column; justify-content:space-between; }
.ph-foot-hd { display:flex; justify-content:space-between; font-weight:700; font-size:9.5px; margin-bottom:3px; }
.ph-remarks-body { font-size:9px; color:#222; }
.ph-products-count { font-size:9.5px; margin-top:6px; }
.ph-foot-bank { width:30%; border-right:1px solid #000; padding:5px 8px; font-size:9.5px; }
.ph-bank-row { display:flex; justify-content:space-between; align-items:flex-start; gap:8px; }
.ph-qr svg { width:56px; height:56px; }
.ph-foot-sign { width:14%; border-right:1px solid #000; padding:5px 8px; display:flex; align-items:flex-end; justify-content:center; }
.ph-sign-label { font-size:9.5px; font-weight:700; }
.ph-foot-totals { width:22%; }
.ph-tot-tbl { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; font-size:9.5px; }
.ph-tot-tbl td { padding:3px 7px; }
.ph-topay-row td { border-top:1.2px solid #000; border-bottom:1.2px solid #000; font-weight:800; font-size:11.5px; padding:4px 7px; background:#F4F0F4; color:#49364A; }
.ph-bottom-strip { display:flex; justify-content:space-between; border-top:1.2px solid #000; padding:4px 8px; font-size:9px; background:#fafafa; }`;
};

/** Boxed Pharmacy Bill of Supply / Tax Invoice layout (landscape A4). */
function pharmacyA4Copy(bill: PrintableBill, tpl: PrintTemplate, L: Record<string, string>, copyLabel: string, opts: RenderOpts): string {
  const isCn = bill.kind === 'credit_note';
  const hasTax = (bill.totals.cgstMinor + bill.totals.sgstMinor + bill.totals.igstMinor) > 0;
  const docTitle = isCn ? 'CREDIT NOTE' : (hasTax ? 'TAX INVOICE' : 'BILL OF SUPPLY');
  const t = bill.totals;

  const rawName = bill.customer?.name || '';
  const rxMatch = rawName.match(/\[Prescribed by:\s*([^\]]+)\]/i);
  const cleanPatient = rawName.replace(/\s*\[Prescribed by:[^\]]+\]/i, '').trim() || 'WALK-IN PATIENT';
  const docName = bill.doctorName || (rxMatch ? rxMatch[1].trim() : '') || '-';
  const posText = bill.customer?.stateName
    ? `${bill.customer?.stateCode ? `${bill.customer.stateCode} - ` : ''}${bill.customer.stateName}`
    : (bill.customer?.stateCode || '-');

  const totalQty = bill.lines.reduce((acc, l) => acc + (l.qtyMilli / 1000), 0);
  const totalQtyStr = Number.isInteger(totalQty) ? String(totalQty) : totalQty.toFixed(2);

  const itemRows = bill.lines.map((l, idx) => {
    const lineMrp = (l.mrpMinor && l.mrpMinor > 0) ? l.mrpMinor : Math.max(l.priceMinor, Math.ceil((l.priceMinor * 1.15) / 100) * 100);
    const grossLineMinor = Math.round((l.priceMinor * l.qtyMilli) / 1000);
    const discPct = l.discountMinor > 0 && grossLineMinor > 0
      ? `${((l.discountMinor / grossLineMinor) * 100).toFixed(1)}%`
      : '-';

    return `
      <tr>
        <td class="ph-c">${idx + 1}</td>
        <td class="ph-l"><b>${esc(l.name ? l.name.trim().toUpperCase() : '')}</b></td>
        <td class="ph-c">${esc(l.pack || '-')}</td>
        <td class="ph-l">${esc(l.company || '-')}</td>
        <td class="ph-c">${esc(l.schedule || '-')}</td>
        <td class="ph-c">${esc(l.rack || '-')}</td>
        <td class="ph-c">${esc(l.hsn || '-')}</td>
        <td class="ph-c">${esc(l.batchNo || '-')}</td>
        <td class="ph-c">${esc(l.expiry || '-')}</td>
        <td class="ph-r">${fmtQty(l.qtyMilli)}</td>
        <td class="ph-r">${money(lineMrp)}</td>
        <td class="ph-r">${money(l.priceMinor)}</td>
        <td class="ph-c">${discPct}</td>
        <td class="ph-r"><b>${money(l.totalMinor)}</b></td>
      </tr>
    `;
  }).join('');

  const minRows = 10;
  const padCount = Math.max(0, minRows - bill.lines.length);
  const padRows = Array.from({ length: padCount }, () =>
    `<tr class="ph-pad-row"><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`
  ).join('');

  const roundStr = t.roundOffMinor === 0
    ? '0.00'
    : `${t.roundOffMinor > 0 ? '+' : '-'}${money(Math.abs(t.roundOffMinor))}`;

  return `<section class="copy pharmacy-a4">
  ${bill.status === 'cancelled' ? `<div class="stamp">${L.cancelled}</div>` : ''}

  <div class="ph-top">
    <div class="ph-top-left">
      <div class="ph-doc-badge">${docTitle}</div>
      <div class="ph-logo-wrap">
        ${bill.shop.logoUrl ? `<img src="${esc(bill.shop.logoUrl)}" class="ph-logo-img" alt="Logo" />` : `
          <svg class="ph-logo-svg" viewBox="0 0 56 56" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="3" y="3" width="50" height="50" rx="10" fill="#49364A"/>
            <rect x="24" y="13" width="8" height="30" rx="2" fill="#fff"/>
            <rect x="13" y="24" width="30" height="8" rx="2" fill="#fff"/>
          </svg>
        `}
      </div>
    </div>

    <div class="ph-top-mid">
      <div class="ph-shop-name">${esc(bill.shop.name.toUpperCase())}</div>
      ${bill.shop.address ? `<div class="ph-shop-addr">${esc(bill.shop.address)}</div>` : ''}
      <table class="ph-info-tbl">
        <tr><td class="ph-lbl">CONTACT</td><td>${esc(bill.shop.phone || '-')}</td></tr>
        <tr><td class="ph-lbl">EMAIL ID</td><td>${esc(bill.shop.email || '-')}</td></tr>
        <tr><td class="ph-lbl">DRUG LIC</td><td>${esc(bill.shop.drugLicenseNo || '-')}</td></tr>
        ${bill.shop.gstin ? `<tr><td class="ph-lbl">GSTIN</td><td>${esc(bill.shop.gstin)}</td></tr>` : ''}
      </table>
    </div>

    <div class="ph-top-right">
      <div class="ph-inv-bar">
        <span>Invoice/${esc(bill.number)}</span>
        <span>${esc(bill.dateText)}</span>
      </div>
      <table class="ph-info-tbl ph-cust-tbl">
        <tr><td class="ph-lbl">PATIENT</td><td colspan="3"><b>${esc(cleanPatient.toUpperCase())}</b></td></tr>
        <tr><td class="ph-lbl">ADDRESS</td><td colspan="3">${esc(bill.customer?.address || '-')}</td></tr>
        <tr>
          <td class="ph-lbl">CONTACT</td><td>${esc(bill.customer?.phone || '-')}</td>
          <td class="ph-lbl" style="width:36px;">POS</td><td>${esc(posText.toUpperCase())}</td>
        </tr>
        <tr><td class="ph-lbl">DOCTOR</td><td colspan="3"><b>${esc(docName)}</b></td></tr>
      </table>
    </div>
  </div>

  <table class="ph-items-tbl">
    <thead>
      <tr>
        <th style="width:24px;">#</th>
        <th class="ph-l">DESCRIPTION</th>
        <th style="width:42px;">PACK</th>
        <th class="ph-l" style="width:92px;">COMP</th>
        <th style="width:34px;">SCH</th>
        <th style="width:42px;">RACK</th>
        <th style="width:66px;">HSN</th>
        <th style="width:72px;">BATCH</th>
        <th style="width:48px;">EXP</th>
        <th class="ph-r" style="width:38px;">QTY</th>
        <th class="ph-r" style="width:54px;">MRP</th>
        <th class="ph-r" style="width:54px;">RATE</th>
        <th style="width:42px;">DIS %</th>
        <th class="ph-r" style="width:62px;">AMT</th>
      </tr>
    </thead>
    <tbody>
      ${itemRows}
      ${padRows}
    </tbody>
  </table>

  <div class="ph-foot">
    <div class="ph-foot-remarks">
      <div>
        <div class="ph-foot-hd"><span>REMARKS</span><span>E&amp;OE</span></div>
        <div class="ph-remarks-body">${esc(tpl.terms || '-')}</div>
      </div>
      <div class="ph-products-count">PRODUCTS: <b>${bill.lines.length}</b>, TOTAL QTY: <b>${totalQtyStr}</b></div>
    </div>

    <div class="ph-foot-bank">
      <div class="ph-foot-hd"><span>BANK DETAIL</span></div>
      <div class="ph-bank-row">
        <div>
          <div>UPI ID: <b>${esc(bill.shop.upiId || 'None')}</b></div>
          ${bill.payments.filter(p => p.amountMinor > 0).map(p => `<div>${esc((L[p.method] ?? p.method).toUpperCase())}: ₹${money(p.amountMinor)}</div>`).join('')}
        </div>
        ${opts.qrSvg ? `<div class="ph-qr">${opts.qrSvg}</div>` : ''}
      </div>
    </div>

    <div class="ph-foot-sign">
      <div class="ph-sign-label">AUTH SIGN</div>
    </div>

    <div class="ph-foot-totals">
      <table class="ph-tot-tbl">
        <tr><td>SUBTOTAL</td><td class="ph-r">${money(t.subtotalMinor)}</td></tr>
        ${t.discountMinor > 0 ? `<tr><td>DISCOUNT</td><td class="ph-r">-${money(t.discountMinor)}</td></tr>` : ''}
        ${hasTax ? `<tr><td>GST</td><td class="ph-r">${money(t.cgstMinor + t.sgstMinor + t.igstMinor)}</td></tr>` : ''}
        <tr><td>ROUND OFF</td><td class="ph-r">${roundStr}</td></tr>
        <tr class="ph-topay-row"><td>TO PAY</td><td class="ph-r">Rs ${money(t.totalMinor)}</td></tr>
        <tr><td>PAID/DUE</td><td class="ph-r">${money(t.paidMinor)}/${money(t.balanceMinor)}</td></tr>
      </table>
    </div>
  </div>

  <div class="ph-bottom-strip">
    <span>${copyLabel ? esc(copyLabel.toUpperCase()) : 'ORIGINAL / DUPLICATE / TRIPLICATE'}</span>
    <span>MADE BY ${esc((bill.billerName || 'CASHIER').toUpperCase())} at ${esc(bill.dateText)}</span>
    <span>MADE FROM <b>A2Z SOFTWARE</b></span>
  </div>
</section>`;
}

/** Full HTML document for one bill (all requested copies). Used for printing, the public bill page and PDF-by-browser. */
export function renderBillDoc(bill: PrintableBill, tpl: PrintTemplate, opts: RenderOpts = {}): string {
  const L = LABELS[tpl.language] ?? LABELS.en;
  const isWholesale = bill.invoiceType === 'wholesale'
    || (!bill.invoiceType && (bill.wholesale?.invoiceType === 'wholesale' || tpl.paper === 'wholesale_a4'));
  const effectivePaper: PrintTemplate['paper'] = isWholesale
    ? 'wholesale_a4'
    : (tpl.paper === 'a4' || tpl.paper === 'a5' || tpl.paper === 'thermal58' ? tpl.paper : 'thermal80');
  const thermal = effectivePaper === 'thermal58' || effectivePaper === 'thermal80';
  const labels = ['', L.copy2, L.copy3];
  const copies = Array.from({ length: tpl.copies }, (_, i) => (i === 0 ? (tpl.copies > 1 ? L.original : '') : labels[i]));
  const sections = copies.map((c) => {
    if (isWholesale) return wholesaleA4Copy(bill, { ...tpl, paper: effectivePaper }, L, c, opts);
    if (thermal) return thermalCopy(bill, { ...tpl, paper: effectivePaper }, L, c, opts);
    return a4Copy(bill, { ...tpl, paper: effectivePaper }, L, c, opts);
  }).join('\n');
  return `<!doctype html><html lang="${tpl.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(bill.number)}</title><style>${CSS(effectivePaper)}</style></head><body>${sections}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}

export interface PrintableReceiptAllocation {
  invoiceNumber: string;
  invoiceDate?: string;
  amountMinor: number;
}

export interface PrintablePaymentReceipt {
  receiptNumber: string;
  dateText: string;
  shop: { name: string; address?: string | null; phone?: string | null; gstin?: string | null; upiId?: string | null };
  customer: { name: string; phone?: string | null; gstin?: string | null };
  amountMinor: number;
  mode: string;
  reference?: string | null;
  note?: string | null;
  receivedBy?: string | null;
  allocations: PrintableReceiptAllocation[];
  advanceMinor?: number;
  balanceMinor: number;
  customerAdvanceMinor?: number;
  status: 'posted' | 'reversed';
  reversalReason?: string | null;
}

function thermalPaymentReceipt(rcpt: PrintablePaymentReceipt, tpl: PrintTemplate, _opts: RenderOpts): string {
  const isReversed = rcpt.status === 'reversed';
  const allocRows = rcpt.allocations.map(a => `<div class="rw"><span>${esc(a.invoiceNumber)}${a.invoiceDate ? ` (${esc(a.invoiceDate)})` : ''}</span><span>₹${money(a.amountMinor)}</span></div>`).join('');
  const advRow = rcpt.advanceMinor && rcpt.advanceMinor > 0 ? `<div class="rw" style="color:#0284c7"><span>Advance on Account</span><span>₹${money(rcpt.advanceMinor)}</span></div>` : '';
  const refRow = rcpt.reference ? `<div class="rw"><span>Ref / UTR</span><span>${esc(rcpt.reference)}</span></div>` : '';
  const noteRow = rcpt.note ? `<div class="rw sm"><span>Note</span><span>${esc(rcpt.note)}</span></div>` : '';
  const byRow = rcpt.receivedBy ? `<div class="rw sm"><span>Received by</span><span>${esc(rcpt.receivedBy)}</span></div>` : '';
  const revRow = isReversed && rcpt.reversalReason ? `<div class="rw sm" style="color:#ef4444"><span>Reversal Reason</span><span>${esc(rcpt.reversalReason)}</span></div>` : '';

  return `<section class="copy">
  ${isReversed ? `<div class="stamp">REVERSED</div>` : ''}
  <div class="shop">${esc(rcpt.shop.name)}</div>
  <div class="c sm">${esc(rcpt.shop.address ?? '')}</div>
  <div class="c sm">${rcpt.shop.phone ? `Ph: ${esc(rcpt.shop.phone)}` : ''}${rcpt.shop.gstin ? ` · GSTIN: ${esc(rcpt.shop.gstin)}` : ''}</div>
  <hr/>
  <div class="c b">${isReversed ? 'PAYMENT RECEIPT (REVERSED)' : 'PAYMENT RECEIPT'}</div>
  <div class="rw"><span>Receipt No</span><b>${esc(rcpt.receiptNumber)}</b></div>
  <div class="rw"><span>Date</span><span>${esc(rcpt.dateText)}</span></div>
  <div class="rw"><span>Customer</span><b>${esc(rcpt.customer.name)}</b></div>
  ${rcpt.customer.phone ? `<div class="rw"><span>Phone</span><span>${esc(rcpt.customer.phone)}</span></div>` : ''}
  ${byRow}
  <hr/>
  <div class="rw"><span>Payment Mode</span><b>${esc(rcpt.mode.toUpperCase())}</b></div>
  ${refRow}
  ${noteRow}
  <div class="rw tot"><span>AMOUNT RECEIVED</span><span>₹${money(rcpt.amountMinor)}</span></div>
  <hr/>
  <div class="b sm" style="margin-bottom:4px">Settled Invoices:</div>
  ${allocRows || '<div class="c sm" style="color:#64748b">No invoices settled (Advance)</div>'}
  ${advRow}
  <hr/>
  <div class="rw b"><span>Remaining Balance</span><span>₹${money(rcpt.balanceMinor)}</span></div>
  ${rcpt.customerAdvanceMinor && rcpt.customerAdvanceMinor > 0 ? `<div class="rw sm" style="color:#0284c7"><span>Advance Available</span><span>₹${money(rcpt.customerAdvanceMinor)}</span></div>` : ''}
  ${revRow}
  <hr/>
  <div class="c sm">Thank you for your payment!</div>
</section>`;
}

function a4PaymentReceipt(rcpt: PrintablePaymentReceipt, _tpl: PrintTemplate, opts: RenderOpts): string {
  const isReversed = rcpt.status === 'reversed';
  const allocRows = rcpt.allocations.map((a, i) => `<tr><td>${i + 1}</td><td class="l"><b>${esc(a.invoiceNumber)}</b></td><td>${esc(a.invoiceDate ?? '—')}</td><td>₹${money(a.amountMinor)}</td></tr>`).join('');
  const advRow = rcpt.advanceMinor && rcpt.advanceMinor > 0 ? `<tr style="background:#f0f9ff;font-weight:600"><td colspan="3" class="l" style="color:#0369a1">Advance on Account (held for future bills)</td><td style="color:#0369a1">₹${money(rcpt.advanceMinor)}</td></tr>` : '';
  const words = moneyInWords(rcpt.amountMinor);

  return `<section class="copy a4">
  ${isReversed ? `<div class="stamp">REVERSED</div>` : ''}
  <div class="top">
    <div>
      <div class="shop">${esc(rcpt.shop.name)}</div>
      <div class="sm">${esc(rcpt.shop.address ?? '')}</div>
      <div class="sm">${rcpt.shop.phone ? `Ph: ${esc(rcpt.shop.phone)}` : ''}${rcpt.shop.gstin ? ` · GSTIN: ${esc(rcpt.shop.gstin)}` : ''}</div>
    </div>
    <div class="meta">
      <div class="ttl" style="color:${isReversed ? '#ef4444' : '#16a34a'}">${isReversed ? 'PAYMENT RECEIPT (REVERSED)' : 'PAYMENT RECEIPT'}</div>
      <div><span class="mu">Receipt No:</span> <b>${esc(rcpt.receiptNumber)}</b></div>
      <div><span class="mu">Date:</span> ${esc(rcpt.dateText)}</div>
      ${rcpt.receivedBy ? `<div><span class="mu">Received by:</span> ${esc(rcpt.receivedBy)}</div>` : ''}
      ${isReversed && rcpt.reversalReason ? `<div style="color:#ef4444;font-weight:600;margin-top:4px">Reason: ${esc(rcpt.reversalReason)}</div>` : ''}
    </div>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin:12px 0 16px 0">
    <div class="party" style="margin:0">
      <div class="mu">Received From (Customer):</div>
      <div style="font-size:15px"><b>${esc(rcpt.customer.name)}</b></div>
      <div class="sm">${rcpt.customer.phone ? `Phone: ${esc(rcpt.customer.phone)}` : ''}${rcpt.customer.gstin ? ` · GSTIN: ${esc(rcpt.customer.gstin)}` : ''}</div>
    </div>
    <div class="party" style="margin:0;background:#f8fafc;border:1px solid #e2e8f0">
      <div class="mu">Payment Method & Reference:</div>
      <div style="font-size:15px"><b>${esc(rcpt.mode.toUpperCase())}</b>${rcpt.reference ? ` · Ref: <span class="mono">${esc(rcpt.reference)}</span>` : ''}</div>
      ${rcpt.note ? `<div class="sm" style="color:#475569">Note: ${esc(rcpt.note)}</div>` : ''}
    </div>
  </div>

  <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:6px;padding:12px 16px;margin-bottom:16px;display:flex;justify-content:space-between;align-items:center">
    <div>
      <div style="font-size:11px;color:#166534;font-weight:600;text-transform:uppercase;letter-spacing:0.5px">Amount Received</div>
      <div style="font-size:13px;color:#15803d;margin-top:2px;font-style:italic">${esc(words)}</div>
    </div>
    <div style="font-size:24px;font-weight:800;color:#166534">₹${money(rcpt.amountMinor)}</div>
  </div>

  <div style="font-weight:700;font-size:13px;margin-bottom:6px">Settled Invoices & Account Allocation:</div>
  <table class="items">
    <thead>
      <tr>
        <th style="width:40px">#</th>
        <th class="l">Invoice Number</th>
        <th>Invoice Date</th>
        <th>Amount Settled</th>
      </tr>
    </thead>
    <tbody>
      ${allocRows || '<tr><td colspan="4" class="c" style="padding:14px;color:#64748b">No specific invoices settled. Amount credited to customer advance balance.</td></tr>'}
      ${advRow}
    </tbody>
  </table>

  <div class="bottom" style="margin-top:16px">
    <div class="left">
      ${opts.qrSvg && rcpt.balanceMinor > 0 ? `<div class="qr">${opts.qrSvg}<div class="sm">${esc(opts.qrCaption || 'Scan UPI to pay balance')}</div></div>` : ''}
    </div>
    <div class="right" style="width:280px">
      <div class="rw" style="font-size:13px"><span>Total Received:</span><b>₹${money(rcpt.amountMinor)}</b></div>
      <div class="rw tot" style="color:#0f172a"><span>Remaining Balance:</span><span>₹${money(rcpt.balanceMinor)}</span></div>
      ${rcpt.customerAdvanceMinor && rcpt.customerAdvanceMinor > 0 ? `<div class="rw" style="color:#0284c7;font-weight:600"><span>Advance Available:</span><span>₹${money(rcpt.customerAdvanceMinor)}</span></div>` : ''}
    </div>
  </div>

  <div class="foot" style="margin-top:30px;border-top:1px dashed #cbd5e1;padding-top:10px">
    Thank you for your payment! This is an official computer-generated receipt.
  </div>
</section>`;
}

export function renderPaymentReceiptDoc(rcpt: PrintablePaymentReceipt, tpl: PrintTemplate, opts: RenderOpts = {}): string {
  const thermal = tpl.paper === 'thermal58' || tpl.paper === 'thermal80';
  const html = thermal ? thermalPaymentReceipt(rcpt, tpl, opts) : a4PaymentReceipt(rcpt, tpl, opts);
  return `<!doctype html><html lang="${tpl.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Receipt ${esc(rcpt.receiptNumber)}</title><style>${CSS(tpl.paper)}</style></head><body>${html}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}

export interface PrintableLedgerRow {
  dateText: string;
  kind: 'invoice' | 'payment';
  refNumber: string;
  description: string;
  debitMinor: number;
  creditMinor: number;
  runningBalanceMinor: number;
  status?: string;
}

export interface PrintableCustomerStatement {
  shop: { name: string; address?: string | null; phone?: string | null; gstin?: string | null };
  customer: { name: string; phone?: string | null; gstin?: string | null; address?: string | null };
  dateRangeText: string;
  openingBalanceMinor: number;
  rows: PrintableLedgerRow[];
  closingBalanceMinor: number;
  advanceMinor: number;
  totalBilledMinor: number;
  totalCollectedMinor: number;
}

export function renderCustomerStatementDoc(stmt: PrintableCustomerStatement): string {
  const tableRows = stmt.rows.map((r, i) => {
    const isReversed = r.status === 'reversed';
    const style = isReversed ? 'text-decoration:line-through;color:#94a3b8' : '';
    return `<tr style="${style}">
      <td>${i + 1}</td>
      <td>${esc(r.dateText)}</td>
      <td class="l"><b>${esc(r.refNumber)}</b>${isReversed ? ' <span style="color:#ef4444;font-size:10px;font-weight:700">(REVERSED)</span>' : ''}</td>
      <td class="l">${esc(r.description)}</td>
      <td>${r.debitMinor > 0 ? '₹' + money(r.debitMinor) : '—'}</td>
      <td>${r.creditMinor > 0 ? '₹' + money(r.creditMinor) : '—'}</td>
      <td><b>₹${money(r.runningBalanceMinor)}</b></td>
    </tr>`;
  }).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Statement - ${esc(stmt.customer.name)}</title><style>${CSS('a4')}</style></head><body>
  <section class="copy a4">
    <div class="top">
      <div>
        <div class="shop">${esc(stmt.shop.name)}</div>
        <div class="sm">${esc(stmt.shop.address ?? '')}</div>
        <div class="sm">${stmt.shop.phone ? `Ph: ${esc(stmt.shop.phone)}` : ''}${stmt.shop.gstin ? ` · GSTIN: ${esc(stmt.shop.gstin)}` : ''}</div>
      </div>
      <div class="meta">
        <div class="ttl">CUSTOMER STATEMENT</div>
        <div><span class="mu">Period:</span> <b>${esc(stmt.dateRangeText)}</b></div>
        <div><span class="mu">Generated:</span> ${new Date().toLocaleDateString('en-IN', { dateStyle: 'medium' })}</div>
      </div>
    </div>

    <div class="party" style="margin:8px 0 16px 0">
      <div class="mu">Statement For:</div>
      <div style="font-size:16px"><b>${esc(stmt.customer.name)}</b></div>
      <div class="sm">${stmt.customer.phone ? `Phone: ${esc(stmt.customer.phone)}` : ''}${stmt.customer.gstin ? ` · GSTIN: ${esc(stmt.customer.gstin)}` : ''}${stmt.customer.address ? ` · ${esc(stmt.customer.address)}` : ''}</div>
    </div>

    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:16px">
      <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:8px 12px;border-radius:6px">
        <div class="sm mu">Opening Balance</div>
        <div style="font-size:15px;font-weight:700">₹${money(stmt.openingBalanceMinor)}</div>
      </div>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:8px 12px;border-radius:6px">
        <div class="sm mu">Total Billed</div>
        <div style="font-size:15px;font-weight:700;color:#0f172a">₹${money(stmt.totalBilledMinor)}</div>
      </div>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:8px 12px;border-radius:6px">
        <div class="sm mu">Total Collected</div>
        <div style="font-size:15px;font-weight:700;color:#16a34a">₹${money(stmt.totalCollectedMinor)}</div>
      </div>
      <div style="background:#f0fdf4;border:1px solid #bbf7d0;padding:8px 12px;border-radius:6px">
        <div class="sm mu" style="color:#166534">Current Net Dues</div>
        <div style="font-size:16px;font-weight:800;color:#166534">₹${money(stmt.closingBalanceMinor)}</div>
        ${stmt.advanceMinor > 0 ? `<div class="xs" style="color:#0284c7">Advance: ₹${money(stmt.advanceMinor)}</div>` : ''}
      </div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th style="width:30px">#</th>
          <th>Date</th>
          <th class="l">Ref / Bill No</th>
          <th class="l">Description</th>
          <th>Billed (Dr)</th>
          <th>Received (Cr)</th>
          <th>Balance</th>
        </tr>
      </thead>
      <tbody>
        ${tableRows || '<tr><td colspan="7" class="c" style="padding:16px;color:#64748b">No transactions found for this period.</td></tr>'}
      </tbody>
    </table>

    <div class="foot" style="margin-top:24px">
      Thank you for your business! Please review this statement and contact us for any clarification.
    </div>
  </section>
  </body></html>`;
}

export interface PrintableCreditNoteLine {
  name: string;
  hsn?: string | null;
  unit?: string | null;
  returnQtyMilli: number;
  priceMinor: number;
  taxRateBp: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  reason: string;
  restock: boolean;
  batchNo?: string | null;
}

export interface PrintableCreditNote {
  creditNoteNumber: string;
  creditNoteDateText: string;
  originalInvoiceNumber: string;
  originalInvoiceDateText: string;
  status: string; // 'posted' | 'voided'
  voidReason?: string | null;
  voidedAtText?: string | null;
  shop: {
    name: string;
    address?: string | null;
    phone?: string | null;
    gstin?: string | null;
    upiId?: string | null;
  };
  customer?: {
    name?: string | null;
    phone?: string | null;
    gstin?: string | null;
    address?: string | null;
  } | null;
  lines: PrintableCreditNoteLine[];
  taxableTotalMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  roundOffMinor: number;
  totalCreditMinor: number;
  isIntraState: boolean;
  settlement: {
    duesCleared: { invoiceNumber: string; amountMinor: number }[];
    refund?: { amountMinor: number; mode: string; reference?: string | null } | null;
    advanceMinor: number;
  };
  issuedBy?: string | null;
  note?: string | null;
}

function thermalCreditNote(cn: PrintableCreditNote, tpl: PrintTemplate, _opts: RenderOpts = {}): string {
  const isVoided = cn.status === 'voided';
  const widthClass = tpl.paper === 'thermal58' ? 't58' : 't80';

  const lineItems = cn.lines.map((l) => `
    <div style="margin-bottom:4px">
      <div style="display:flex;justify-content:space-between">
        <b>${esc(l.name)}</b>
        <b>₹${money(l.totalMinor)}</b>
      </div>
      <div class="sm mu">
        ${fmtQty(l.returnQtyMilli)} ${esc(l.unit || 'units')} @ ₹${money(l.priceMinor)}
        · Tax: ₹${money(l.cgstMinor + l.sgstMinor + l.igstMinor)}
      </div>
      <div class="xs" style="color:#475569">
        Reason: ${esc(l.reason)} · Restock: <b>${l.restock ? 'YES' : 'NO'}</b>
      </div>
    </div>
  `).join('');

  const settlementItems: string[] = [];
  for (const d of cn.settlement.duesCleared) {
    settlementItems.push(`<div class="rw xs"><span>Adjusted to Bill #${esc(d.invoiceNumber)}:</span><span>₹${money(d.amountMinor)}</span></div>`);
  }
  if (cn.settlement.refund && cn.settlement.refund.amountMinor > 0) {
    settlementItems.push(`<div class="rw xs" style="color:#0f172a"><span>Refund (${esc(cn.settlement.refund.mode.toUpperCase())}):</span><b>₹${money(cn.settlement.refund.amountMinor)}</b></div>`);
  }
  if (cn.settlement.advanceMinor > 0) {
    settlementItems.push(`<div class="rw xs" style="color:#0284c7"><span>Kept as Customer Advance:</span><b>₹${money(cn.settlement.advanceMinor)}</b></div>`);
  }

  return `<section class="copy ${widthClass}">
    <div class="shop c">${esc(cn.shop.name)}</div>
    <div class="sm c mu">${esc(cn.shop.address ?? '')}</div>
    <div class="sm c mu">${cn.shop.phone ? `Ph: ${esc(cn.shop.phone)}` : ''}${cn.shop.gstin ? ` · GSTIN: ${esc(cn.shop.gstin)}` : ''}</div>
    <div class="c" style="margin:6px 0;font-size:14px;font-weight:800;letter-spacing:1px;border-top:1px dashed #000;border-bottom:1px dashed #000;padding:4px 0">
      CREDIT NOTE
    </div>
    ${isVoided ? `<div class="c" style="background:#000;color:#fff;padding:2px 4px;font-weight:800;font-size:12px;margin-bottom:6px">*** VOIDED ***</div>` : ''}
    
    <div class="rw"><span>Credit Note No:</span><b>${esc(cn.creditNoteNumber)}</b></div>
    <div class="rw"><span>Date:</span><span>${esc(cn.creditNoteDateText)}</span></div>
    <div class="rw" style="border-bottom:1px dashed #ccc;padding-bottom:4px;margin-bottom:4px">
      <span>Against Bill:</span><b>${esc(cn.originalInvoiceNumber)} (${esc(cn.originalInvoiceDateText)})</b>
    </div>
    ${cn.customer?.name ? `<div class="rw"><span>Customer:</span><span>${esc(cn.customer.name)}</span></div>` : ''}
    ${cn.customer?.phone ? `<div class="rw"><span>Phone:</span><span>${esc(cn.customer.phone)}</span></div>` : ''}

    <div style="border-top:1px dashed #000;margin:6px 0 4px 0"></div>
    ${lineItems}
    <div style="border-top:1px dashed #000;margin:4px 0"></div>

    <div class="rw"><span>Taxable Reversal:</span><span>₹${money(cn.taxableTotalMinor)}</span></div>
    ${cn.isIntraState ? `
      <div class="rw"><span>CGST Reversal:</span><span>₹${money(cn.cgstMinor)}</span></div>
      <div class="rw"><span>SGST Reversal:</span><span>₹${money(cn.sgstMinor)}</span></div>
    ` : `
      <div class="rw"><span>IGST Reversal:</span><span>₹${money(cn.igstMinor)}</span></div>
    `}
    ${cn.roundOffMinor !== 0 ? `<div class="rw"><span>Round off:</span><span>${cn.roundOffMinor > 0 ? '+' : ''}₹${money(cn.roundOffMinor)}</span></div>` : ''}
    <div class="rw tot" style="font-size:15px;margin-top:4px"><span>TOTAL CREDIT:</span><span>₹${money(cn.totalCreditMinor)}</span></div>

    <div style="border-top:1px dashed #000;margin:6px 0 4px 0"></div>
    <div class="xs" style="font-weight:700;margin-bottom:2px">SETTLEMENT:</div>
    ${settlementItems.join('') || '<div class="xs mu">No monetary adjustment.</div>'}

    <div class="foot" style="margin-top:10px;text-align:center">
      Issued against tax invoice per GST law.<br>
      ${cn.issuedBy ? `Issued by: ${esc(cn.issuedBy)}<br>` : ''}
      Thank you!
    </div>
  </section>`;
}

function a4CreditNote(cn: PrintableCreditNote, _tpl: PrintTemplate, _opts: RenderOpts = {}): string {
  const isVoided = cn.status === 'voided';

  const rows = cn.lines.map((l, i) => `
    <tr>
      <td class="c">${i + 1}</td>
      <td class="l">
        <b>${esc(l.name)}</b>
        <div class="xs" style="color:#64748b">Reason: <b>${esc(l.reason)}</b> · Restock: <span style="font-weight:700;color:${l.restock ? '#16a34a' : '#dc2626'}">${l.restock ? 'YES' : 'NO'}</span></div>
      </td>
      <td class="c">${esc(l.hsn ?? '—')}</td>
      <td class="c">${fmtQty(l.returnQtyMilli)} ${esc(l.unit || '')}</td>
      <td class="r">₹${money(l.priceMinor)}</td>
      <td class="r">₹${money(l.taxableMinor)}</td>
      <td class="r">
        ${cn.isIntraState ? `₹${money(l.cgstMinor + l.sgstMinor)}<div class="xs mu">${bpToPct(l.taxRateBp)}%</div>` : `₹${money(l.igstMinor)}<div class="xs mu">${bpToPct(l.taxRateBp)}%</div>`}
      </td>
      <td class="r"><b>₹${money(l.totalMinor)}</b></td>
    </tr>
  `).join('');

  const settlementLines: string[] = [];
  for (const d of cn.settlement.duesCleared) {
    settlementLines.push(`<div>• Adjusted against Bill <b>#${esc(d.invoiceNumber)}</b>: <b>₹${money(d.amountMinor)}</b></div>`);
  }
  if (cn.settlement.refund && cn.settlement.refund.amountMinor > 0) {
    settlementLines.push(`<div>• Refund recorded via <b>${esc(cn.settlement.refund.mode.toUpperCase())}</b>: <b>₹${money(cn.settlement.refund.amountMinor)}</b>${cn.settlement.refund.reference ? ` (Ref: ${esc(cn.settlement.refund.reference)})` : ''}</div>`);
  }
  if (cn.settlement.advanceMinor > 0) {
    settlementLines.push(`<div>• Credited to Customer Advance Balance: <b>₹${money(cn.settlement.advanceMinor)}</b></div>`);
  }

  return `<section class="copy a4">
    ${isVoided ? `
      <div style="background:#fee2e2;border:2px solid #ef4444;color:#b91c1c;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-weight:700;text-align:center">
        *** VOIDED CREDIT NOTE *** — ${esc(cn.voidReason || 'Credit Note was voided')} (Voided: ${esc(cn.voidedAtText || '')})
      </div>
    ` : ''}

    <div class="top">
      <div>
        <div class="shop">${esc(cn.shop.name)}</div>
        <div class="sm">${esc(cn.shop.address ?? '')}</div>
        <div class="sm">${cn.shop.phone ? `Ph: ${esc(cn.shop.phone)}` : ''}${cn.shop.gstin ? ` · GSTIN: ${esc(cn.shop.gstin)}` : ''}</div>
      </div>
      <div class="meta">
        <div class="ttl" style="color:#0f172a">CREDIT NOTE</div>
        <div><span class="mu">Credit Note No:</span> <b>${esc(cn.creditNoteNumber)}</b></div>
        <div><span class="mu">Date:</span> ${esc(cn.creditNoteDateText)}</div>
        <div style="margin-top:4px;padding-top:4px;border-top:1px dashed #cbd5e1">
          <span class="mu">Against Original Bill:</span> <b>${esc(cn.originalInvoiceNumber)}</b>
        </div>
        <div><span class="mu">Original Bill Date:</span> ${esc(cn.originalInvoiceDateText)}</div>
      </div>
    </div>

    <div class="party" style="margin:12px 0">
      <div class="mu">Issued To Customer:</div>
      <div style="font-size:15px"><b>${esc(cn.customer?.name || 'Walk-in Customer')}</b></div>
      <div class="sm">${cn.customer?.phone ? `Phone: ${esc(cn.customer.phone)}` : ''}${cn.customer?.gstin ? ` · GSTIN: ${esc(cn.customer.gstin)}` : ''}${cn.customer?.address ? ` · ${esc(cn.customer.address)}` : ''}</div>
    </div>

    <table class="items">
      <thead>
        <tr>
          <th style="width:30px">#</th>
          <th class="l">Item / Return Particulars</th>
          <th>HSN</th>
          <th>Returned Qty</th>
          <th>Unit Price</th>
          <th>Taxable (Dr)</th>
          <th>GST Reversal</th>
          <th>Credit Total</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>

    <div class="bottom" style="margin-top:16px">
      <div class="left" style="width:55%">
        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:10px 14px;border-radius:6px;margin-bottom:8px">
          <div class="sm mu"><b>Amount in Words:</b></div>
          <div style="font-size:13px;font-weight:700;color:#1e293b;margin-top:2px">
            ${moneyInWords(cn.totalCreditMinor)}
          </div>
        </div>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:10px 14px;border-radius:6px">
          <div class="sm mu"><b>Settlement Breakdown:</b></div>
          <div style="font-size:12px;margin-top:4px;line-height:1.6">
            ${settlementLines.join('') || '<div>No monetary settlement required.</div>'}
          </div>
        </div>
      </div>
      <div class="right" style="width:40%">
        <div class="rw"><span>Taxable Reversal:</span><b>₹${money(cn.taxableTotalMinor)}</b></div>
        ${cn.isIntraState ? `
          <div class="rw"><span>CGST Reversal:</span><span>₹${money(cn.cgstMinor)}</span></div>
          <div class="rw"><span>SGST Reversal:</span><span>₹${money(cn.sgstMinor)}</span></div>
        ` : `
          <div class="rw"><span>IGST Reversal:</span><span>₹${money(cn.igstMinor)}</span></div>
        `}
        ${cn.roundOffMinor !== 0 ? `<div class="rw"><span>Round Off:</span><span>${cn.roundOffMinor > 0 ? '+' : ''}₹${money(cn.roundOffMinor)}</span></div>` : ''}
        <div class="rw tot" style="font-size:17px;color:#0f172a;border-top:2px solid #0f172a;padding-top:6px;margin-top:6px">
          <span>TOTAL CREDIT:</span><span>₹${money(cn.totalCreditMinor)}</span>
        </div>
      </div>
    </div>

    <div class="foot" style="margin-top:28px">
      This is a computer-generated Credit Note linked to the original tax invoice per Section 34 of the CGST Act.<br>
      ${cn.issuedBy ? `Issued by: ${esc(cn.issuedBy)}` : ''}
    </div>
  </section>`;
}

export function renderCreditNoteDoc(cn: PrintableCreditNote, tpl: PrintTemplate, opts: RenderOpts = {}): string {
  const thermal = tpl.paper === 'thermal58' || tpl.paper === 'thermal80';
  const html = thermal ? thermalCreditNote(cn, tpl, opts) : a4CreditNote(cn, tpl, opts);
  return `<!doctype html><html lang="${tpl.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Credit Note ${esc(cn.creditNoteNumber)}</title><style>${CSS(tpl.paper)}</style></head><body>${html}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}

export interface PrintablePurchaseLine {
  name: string;
  hsn?: string | null;
  unit?: string | null;
  billedQtyMilli: number;
  receivedQtyMilli: number;
  costMinor: number;
  discountMinor: number;
  taxRateBp: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  batchNo?: string | null;
  expiry?: string | null;
}

export interface PrintablePurchase {
  purchaseNumber: string;
  status: string;
  purchaseDate: string;
  supplierInvoiceNumber: string;
  supplierInvoiceDate: string;
  shop: { name: string; address?: string | null; phone?: string | null; gstin?: string | null; stateName?: string | null };
  supplier: { name: string; phone?: string | null; gstin?: string | null; address?: string | null };
  lines: PrintablePurchaseLine[];
  taxableTotalMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  itcMinor: number;
  otherChargesLabel?: string | null;
  otherChargesMinor?: number;
  otherChargesGstMinor?: number;
  roundOffMinor: number;
  totalMinor: number;
  paidMinor: number;
  balanceMinor: number;
  paymentMethod?: string | null;
  paymentReference?: string | null;
  recordedBy?: string | null;
  voidReason?: string | null;
  voidedBy?: string | null;
  voidedAt?: string | null;
  isIntraState: boolean;
}

function thermalPurchase(p: PrintablePurchase, tpl: PrintTemplate, opts: RenderOpts): string {
  const isVoided = p.status === 'voided';
  return `<section class="paper ${tpl.paper} receipt" style="position:relative">
    ${isVoided ? '<div style="position:absolute;top:30%;left:5%;right:5%;text-align:center;color:rgba(220,38,38,0.25);font-size:32px;font-weight:900;transform:rotate(-30deg);border:3px solid rgba(220,38,38,0.25);padding:10px 0;pointer-events:none">*** VOIDED ***</div>' : ''}
    <div class="c bold" style="font-size:15px;letter-spacing:0.5px">PURCHASE</div>
    <div class="c mu sm">Internal Stock Inward Voucher</div>
    <div class="div"></div>
    <div class="c bold">${esc(p.shop.name)}</div>
    <div class="c sm mu">${esc(p.shop.address || '')}</div>
    ${p.shop.gstin ? `<div class="c sm mono">GSTIN: ${esc(p.shop.gstin)}</div>` : ''}
    <div class="div"></div>
    <div class="rw"><span>Purchase No:</span><span class="mono bold">${esc(p.purchaseNumber)}</span></div>
    <div class="rw"><span>Date:</span><span>${esc(p.purchaseDate)}</span></div>
    <div class="rw"><span>Supplier:</span><span class="bold">${esc(p.supplier.name)}</span></div>
    <div class="rw"><span>Supplier Inv #:</span><span class="mono bold">${esc(p.supplierInvoiceNumber)}</span></div>
    <div class="rw"><span>Supplier Inv Date:</span><span>${esc(p.supplierInvoiceDate)}</span></div>
    <div class="div"></div>
    <table class="grid">
      <thead><tr><th>Item</th><th class="r">Rcvd</th><th class="r">Rate</th><th class="r">Total</th></tr></thead>
      <tbody>
        ${p.lines.map((l) => `<tr>
          <td>
            <b>${esc(l.name)}</b>
            ${l.batchNo ? `<br><span class="mu sm">B: ${esc(l.batchNo)}${l.expiry ? ` Exp: ${esc(l.expiry)}` : ''}</span>` : ''}
            ${l.billedQtyMilli !== l.receivedQtyMilli ? `<br><span class="mu sm" style="color:#d97706">Billed: ${fmtQty(l.billedQtyMilli)}</span>` : ''}
          </td>
          <td class="r">${fmtQty(l.receivedQtyMilli)}</td>
          <td class="r">₹${money(l.costMinor)}</td>
          <td class="r">₹${money(l.totalMinor)}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <div class="div"></div>
    <div class="rw"><span>Taxable:</span><span>₹${money(p.taxableTotalMinor)}</span></div>
    <div class="rw"><span>Input Tax Credit (ITC):</span><span>₹${money(p.itcMinor)}</span></div>
    ${p.roundOffMinor !== 0 ? `<div class="rw"><span>Round Off:</span><span>${p.roundOffMinor > 0 ? '+' : ''}₹${money(p.roundOffMinor)}</span></div>` : ''}
    <div class="rw tot" style="font-size:15px"><span>PURCHASE TOTAL:</span><span>₹${money(p.totalMinor)}</span></div>
    <div class="div"></div>
    <div class="rw"><span>Paid Now (${esc(p.paymentMethod || 'None')}):</span><span>₹${money(p.paidMinor)}</span></div>
    <div class="rw bold" style="font-size:13px"><span>Balance Payable:</span><span>₹${money(p.balanceMinor)}</span></div>
    <div class="div"></div>
    <div class="c sm mu">${p.recordedBy ? `Recorded by: ${esc(p.recordedBy)}` : ''}</div>
  </section>`;
}

function a4Purchase(p: PrintablePurchase, tpl: PrintTemplate, opts: RenderOpts): string {
  const isVoided = p.status === 'voided';
  return `<section class="paper a4" style="position:relative;padding:32px 36px">
    ${isVoided ? '<div style="position:absolute;top:40%;left:15%;right:15%;text-align:center;color:rgba(220,38,38,0.22);font-size:72px;font-weight:900;letter-spacing:10px;transform:rotate(-30deg);border:6px solid rgba(220,38,38,0.22);padding:24px 0;pointer-events:none">*** VOIDED ***</div>' : ''}
    <div class="a4-hdr">
      <div>
        <div style="font-size:24px;font-weight:800;color:#0f172a;letter-spacing:0.5px">PURCHASE</div>
        <div style="font-size:12px;color:#64748b;margin-top:2px">Goods Stock Inward &amp; Payable Document</div>
        <div style="font-size:13px;color:#334155;margin-top:8px">
          <div><b>Purchase Number:</b> <span class="mono">${esc(p.purchaseNumber)}</span></div>
          <div><b>Recording Date:</b> ${esc(p.purchaseDate)}</div>
          <div><b>Status:</b> <span style="font-weight:700;text-transform:uppercase;color:${isVoided ? '#dc2626' : '#16a34a'}">${esc(p.status)}</span></div>
          ${isVoided && p.voidReason ? `<div style="color:#dc2626;font-size:12px"><b>Void Reason:</b> ${esc(p.voidReason)}</div>` : ''}
        </div>
      </div>
      <div style="text-align:right">
        <div class="shop-name" style="font-size:20px">${esc(p.shop.name)}</div>
        <div class="mu sm">${esc(p.shop.address || '')}</div>
        ${p.shop.phone ? `<div class="mu sm">Phone: ${esc(p.shop.phone)}</div>` : ''}
        ${p.shop.gstin ? `<div class="sm mono"><b>GSTIN:</b> ${esc(p.shop.gstin)}</div>` : ''}
      </div>
    </div>

    <div style="display:flex;justify-content:space-between;margin:20px 0 16px;padding:12px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;font-size:13px">
      <div>
        <div class="mu sm" style="text-transform:uppercase;font-weight:700;color:#64748b">Supplier Information</div>
        <div style="font-size:15px;font-weight:700;margin-top:4px;color:#0f172a">${esc(p.supplier.name)}</div>
        ${p.supplier.phone ? `<div class="mu sm">Phone: ${esc(p.supplier.phone)}</div>` : ''}
        ${p.supplier.gstin ? `<div class="sm mono">GSTIN: ${esc(p.supplier.gstin)}</div>` : '<div class="sm mu" style="color:#ea580c">Unregistered Supplier (No GSTIN)</div>'}
      </div>
      <div style="text-align:right">
        <div class="mu sm" style="text-transform:uppercase;font-weight:700;color:#64748b">Supplier Bill Reference</div>
        <div style="font-size:15px;font-weight:800;color:#0f172a;margin-top:4px">Invoice #: <span class="mono">${esc(p.supplierInvoiceNumber)}</span></div>
        <div style="font-size:13px;color:#334155;margin-top:2px">Invoice Date: ${esc(p.supplierInvoiceDate)}</div>
      </div>
    </div>

    <table class="grid" style="margin-top:10px">
      <thead>
        <tr>
          <th style="width:5%">#</th>
          <th>Item &amp; Description</th>
          <th class="r">Billed Qty</th>
          <th class="r">Rcvd Qty</th>
          <th class="r">Purchase Rate</th>
          <th class="r">Taxable Val</th>
          <th class="r">GST</th>
          <th class="r">Total</th>
        </tr>
      </thead>
      <tbody>
        ${p.lines.map((l, i) => `<tr>
          <td>${i + 1}</td>
          <td>
            <b>${esc(l.name)}</b>
            ${l.hsn ? `<span class="mu sm mono"> (HSN: ${esc(l.hsn)})</span>` : ''}
            ${l.batchNo ? `<br><span class="mu sm mono" style="color:#0284c7">Batch: ${esc(l.batchNo)}${l.expiry ? ` • Exp: ${esc(l.expiry)}` : ''}</span>` : ''}
          </td>
          <td class="r mono">${fmtQty(l.billedQtyMilli)}</td>
          <td class="r mono" style="font-weight:700">${fmtQty(l.receivedQtyMilli)}</td>
          <td class="r mono">₹${money(l.costMinor)}</td>
          <td class="r mono">₹${money(l.taxableMinor)}</td>
          <td class="r mono sm">
            ${l.taxRateBp > 0 ? `${bpToPct(l.taxRateBp)}<br>₹${money(l.cgstMinor + l.sgstMinor + l.igstMinor)}` : '0%'}
          </td>
          <td class="r mono" style="font-weight:700">₹${money(l.totalMinor)}</td>
        </tr>`).join('')}
      </tbody>
    </table>

    <div style="display:flex;justify-content:space-between;margin-top:20px;align-items:flex-start">
      <div style="width:55%">
        <div style="background:#f8fafc;border:1px solid #e2e8f0;padding:12px 14px;border-radius:6px;font-size:13px">
          <div><b>Amount in words:</b></div>
          <div style="font-style:italic;color:#334155;margin-top:4px">${moneyInWords(p.totalMinor)}</div>
          <div style="border-top:1px dashed #cbd5e1;margin-top:10px;padding-top:10px">
            <b>Payment Block:</b>
            <div style="margin-top:4px;color:#334155">
              Paid Now: <b>₹${money(p.paidMinor)}</b> ${p.paymentMethod ? `via ${esc(p.paymentMethod).toUpperCase()}` : ''} ${p.paymentReference ? `(Ref: ${esc(p.paymentReference)})` : ''}<br>
              Balance Payable: <b style="color:#d97706">₹${money(p.balanceMinor)}</b>
            </div>
          </div>
        </div>
      </div>
      <div class="right" style="width:40%">
        <div class="rw"><span>Taxable Total:</span><b>₹${money(p.taxableTotalMinor)}</b></div>
        ${p.isIntraState ? `
          <div class="rw"><span>CGST (Input Credit):</span><span>₹${money(p.cgstMinor)}</span></div>
          <div class="rw"><span>SGST (Input Credit):</span><span>₹${money(p.sgstMinor)}</span></div>
        ` : `
          <div class="rw"><span>IGST (Input Credit):</span><span>₹${money(p.igstMinor)}</span></div>
        `}
        <div class="rw" style="color:#0284c7;font-weight:700"><span>Total Input Tax Credit (ITC):</span><span>₹${money(p.itcMinor)}</span></div>
        ${(p.otherChargesMinor || 0) > 0 ? `<div class="rw"><span>${esc(p.otherChargesLabel || 'Other Charges')}:</span><span>₹${money(p.otherChargesMinor || 0)}</span></div>` : ''}
        ${p.roundOffMinor !== 0 ? `<div class="rw"><span>Round Off:</span><span>${p.roundOffMinor > 0 ? '+' : ''}₹${money(p.roundOffMinor)}</span></div>` : ''}
        <div class="rw tot" style="font-size:18px;color:#0f172a;border-top:2px solid #0f172a;padding-top:6px;margin-top:6px">
          <span>PURCHASE TOTAL:</span><span>₹${money(p.totalMinor)}</span>
        </div>
      </div>
    </div>

    <div class="foot" style="margin-top:28px">
      Internal stock inward voucher generated by system. Linked to Supplier Invoice #${esc(p.supplierInvoiceNumber)} dated ${esc(p.supplierInvoiceDate)}.<br>
      ${p.recordedBy ? `Recorded by: ${esc(p.recordedBy)}` : ''}
    </div>
  </section>`;
}

export function renderPurchaseDoc(p: PrintablePurchase, tpl: PrintTemplate, opts: RenderOpts = {}): string {
  const thermal = tpl.paper === 'thermal58' || tpl.paper === 'thermal80';
  const html = thermal ? thermalPurchase(p, tpl, opts) : a4Purchase(p, tpl, opts);
  return `<!doctype html><html lang="${tpl.language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Purchase ${esc(p.purchaseNumber)}</title><style>${CSS(tpl.paper)}</style></head><body>${html}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.focus();window.print()},250)})</script>' : ''}</body></html>`;
}



