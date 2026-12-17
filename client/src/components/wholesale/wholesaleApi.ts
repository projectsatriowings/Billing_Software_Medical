import { api, withAuthToken } from '../../api';
import {
  formatPaise,
  formatRsInWords,
  getIndianStateName,
} from '../../../../shared/wholesaleCalculations.ts';

export interface WholesaleCustomerDTO {
  id: string;
  name: string;
  companyName?: string | null;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  gstin?: string | null;
  stateCode?: string | null;
  billingAddress?: string | null;
  shippingAddress?: string | null;
  registrationType?: string;
  creditLimitMinor: number;
  unpaidInvoicesMinor: number;
  availableCreditMinor?: number | null;
  drugLicenceNo?: string | null;
  creditDays?: number;
}

export interface WholesaleBatchDTO {
  batchNo: string | null;
  expiry: string | null;
  stockMilli: number;
  mrpMinor: number;
  priceMinor: number;
  expired: boolean;
}

export interface WholesaleProductDTO {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  hsn: string;
  unit: string;
  category: string | null;
  retailPriceMinor: number;
  wholesalePriceMinor: number;
  minWholesaleQtyMilli: number;
  costMinor: number;
  taxRateBp: number;
  trackStock: boolean;
  currentStockMilli: number;
  mrpMinor?: number;
  company?: string | null;
  pack?: string | null;
  batches?: WholesaleBatchDTO[];
}

export interface WholesaleInvoiceDTO {
  id: string;
  branchId: string | null;
  number: string;
  kind: 'sale' | 'credit_note';
  status: 'posted' | 'cancelled' | 'voided';
  bdate: string;
  wholesaleCustomerId: string | null;
  customerName: string;
  customerCompany: string | null;
  customerPhone: string | null;
  customerGstin: string | null;
  customerStateCode: string | null;
  billingAddress: string | null;
  shippingAddress: string | null;
  linkedInvoiceId: string | null;
  intra: boolean;
  subtotalMinor: number;
  discountMinor: number;
  billDiscountMinor: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  roundOffMinor: number;
  totalMinor: number;
  paidMinor: number;
  balanceMinor: number;
  paymentMethod: string | null;
  notes: string | null;
  voidReason: string | null;
  orderRef?: string | null;
  dueDate?: string | null;
  createdAt: string;
}

export interface WholesaleInvoiceLineDTO {
  id: string;
  itemId: string;
  name: string;
  sku: string | null;
  hsn: string;
  unit: string;
  qtyMilli: number;
  costMinor: number;
  priceMinor: number;
  discountMinor: number;
  taxRateBp: number;
  taxableMinor: number;
  cgstMinor: number;
  sgstMinor: number;
  igstMinor: number;
  totalMinor: number;
  profitMinor: number;
  batchNo?: string | null;
  expiry?: string | null;
  mrpMinor?: number;
  freeQtyMilli?: number;
  discountBp?: number;
  pack?: string | null;
  company?: string | null;
}

export interface WholesalePaymentDTO {
  id: string;
  kind: 'receipt' | 'refund';
  method: string;
  amountMinor: number;
  reference: string | null;
  notes: string | null;
  status: string;
  bdate: string | null;
  createdAt: string;
}

export interface WholesaleShopProfileDTO {
  name: string;
  phone: string | null;
  address: string | null;
  gstin: string | null;
  stateCode: string;
  invoicePrefix: string;
  email?: string | null;
  drugLicenceNo?: string | null;
  logoUrl?: string | null;
}

export interface WholesaleAnalysisDTO {
  kpis: {
    grossSalesMinor: number;
    netTaxableMinor: number;
    cgstMinor: number;
    sgstMinor: number;
    igstMinor: number;
    totalGstMinor: number;
    cogsMinor: number;
    grossProfitMinor: number;
    outstandingReceivablesMinor: number;
    returnsTotalMinor: number;
    invoiceCount: number;
    creditNoteCount: number;
  };
  topBuyers: Array<{
    customerId: string | null;
    name: string;
    gstin: string | null;
    invoiceCount: number;
    revenueMinor: number;
    unpaidMinor: number;
  }>;
  topSkus: Array<{
    itemId: string;
    name: string;
    unit: string;
    hsn: string;
    qtyMilli: number;
    revenueMinor: number;
    profitMinor: number;
  }>;
  daily?: Array<{ day: string; salesMinor: number; returnsMinor: number; bills: number }>;
  payModes?: Array<{ method: string; amountMinor: number; count: number }>;
  gstByRate?: Array<{ rateBp: number; taxableMinor: number; cgstSgstMinor: number; igstMinor: number }>;
  receivables?: { totalDueMinor: number; overdueMinor: number; ageing: Array<{ label: string; amountMinor: number; bills: number }> };
  range?: { from: string | null; to: string | null };
}

export interface WholesaleLedgerEntryDTO {
  date: string;
  type: 'bill' | 'payment' | 'credit_note';
  ref: string;
  invoiceId: string | null;
  debitMinor: number;
  creditMinor: number;
  note: string;
  balanceDueMinor: number;
  overdue: boolean;
  runningMinor: number;
}

export function fetchWholesaleLedger(customerId: string) {
  return api<{ customer: WholesaleCustomerDTO; entries: WholesaleLedgerEntryDTO[]; outstandingMinor: number; overdueMinor: number }>(
    `/api/wholesale/customers/${encodeURIComponent(customerId)}/ledger`,
  );
}

export function receiveWholesalePayment(
  customerId: string,
  payload: { method: 'cash' | 'upi' | 'cheque' | 'bank' | 'card'; amountMinor: number; reference?: string; notes?: string },
) {
  return api<{ allocations: Array<{ number: string; amountMinor: number }>; remainingDueMinor: number }>(
    `/api/wholesale/customers/${encodeURIComponent(customerId)}/receipts`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

export function fetchWholesaleCustomers(q = '') {
  const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  return api<{ customers: WholesaleCustomerDTO[]; shopProfile: WholesaleShopProfileDTO }>(
    `/api/wholesale/customers${qs}`,
  );
}

export function createWholesaleCustomer(payload: {
  companyName?: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  gstin?: string;
  billingAddress?: string;
  shippingAddress?: string;
  creditLimitMinor?: number;
  stateCode?: string;
  drugLicenceNo?: string;
  creditDays?: number;
}) {
  return api<{ customer: WholesaleCustomerDTO }>('/api/wholesale/customers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchWholesaleProducts(q = '', branchId?: string) {
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (branchId) params.set('branchId', branchId);
  const qs = params.toString() ? `?${params.toString()}` : '';
  return api<{
    branch: { branchId: string; branchCode: string; branchName: string };
    products: WholesaleProductDTO[];
  }>(`/api/wholesale/products${qs}`);
}

export function fetchWholesaleInvoices(filters: {
  datePreset?: string;
  from?: string;
  to?: string;
  status?: string;
  search?: string;
}) {
  const params = new URLSearchParams();
  if (filters.datePreset) params.set('datePreset', filters.datePreset);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.status) params.set('status', filters.status);
  if (filters.search) params.set('search', filters.search);
  return api<{ invoices: WholesaleInvoiceDTO[] }>(`/api/wholesale/invoices?${params.toString()}`);
}

export function fetchWholesaleInvoiceDetail(id: string) {
  return api<{
    invoice: WholesaleInvoiceDTO;
    lines: WholesaleInvoiceLineDTO[];
    payments: WholesalePaymentDTO[];
    customer: WholesaleCustomerDTO | null;
    shopProfile: WholesaleShopProfileDTO;
  }>(`/api/wholesale/invoices/${encodeURIComponent(id)}`);
}

export function createWholesaleInvoice(payload: {
  wholesaleCustomerId: string;
  branchId?: string;
  shippingAddress?: string;
  billDiscountMinor: number;
  notes?: string;
  orderRef?: string;
  dueDate?: string;
  lines: Array<{
    itemId: string;
    qtyMilli: number;
    freeQtyMilli?: number;
    priceMinor: number;
    discountBp?: number;
    discountMinor?: number;
    taxRateBp: number;
    batchNo?: string | null;
    expiry?: string | null;
  }>;
  payment: {
    mode: 'cash' | 'upi' | 'cheque' | 'bank' | 'credit';
    amountMinor: number;
    reference?: string;
  };
}) {
  return api<{ invoice: WholesaleInvoiceDTO; id: string; number: string; totalMinor: number; balanceMinor: number }>(
    '/api/wholesale/invoices',
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

export function recordWholesalePayment(
  invoiceId: string,
  payload: { method: 'cash' | 'upi' | 'cheque' | 'bank' | 'card'; amountMinor: number; reference?: string; notes?: string },
) {
  return api<{ invoice: WholesaleInvoiceDTO }>(`/api/wholesale/invoices/${encodeURIComponent(invoiceId)}/payments`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function createWholesaleReturn(
  invoiceId: string,
  payload: { restock: boolean; reason?: string; lines?: Array<{ lineId: string; qtyMilli: number }> },
) {
  return api<{ creditNote: WholesaleInvoiceDTO; creditNoteId: string; number: string }>(
    `/api/wholesale/invoices/${encodeURIComponent(invoiceId)}/return`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

export function voidWholesaleInvoice(invoiceId: string, reason: string) {
  return api<{ invoice: WholesaleInvoiceDTO }>(`/api/wholesale/invoices/${encodeURIComponent(invoiceId)}/void`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function fetchWholesaleAnalysis(period = 'month', from?: string, to?: string) {
  const params = new URLSearchParams({ period });
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return api<WholesaleAnalysisDTO>(`/api/wholesale/analysis?${params.toString()}`);
}

/** The wholesale bill (its own A4 format) printed by the server: opens it in a new tab and starts printing. */
export function wholesaleBillUrl(invoiceId: string, mode: 'print' | 'pdf' | 'download' = 'print'): string {
  const base = `/api/wholesale/invoices/${encodeURIComponent(invoiceId)}/print`;
  const qs = mode === 'print' ? '?autoprint=true' : mode === 'pdf' ? '?format=pdf' : '?format=pdf&download=true';
  return withAuthToken(`${base}${qs}`);
}

export function printWholesaleBill(invoiceId: string) {
  window.open(wholesaleBillUrl(invoiceId, 'print'), '_blank');
}

export function downloadWholesaleBillPdf(invoiceId: string) {
  const a = document.createElement('a');
  a.href = wholesaleBillUrl(invoiceId, 'download');
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function openWholesalePrintWindow(
  detail: {
    invoice: WholesaleInvoiceDTO;
    lines: WholesaleInvoiceLineDTO[];
    shopProfile?: WholesaleShopProfileDTO | null;
  },
  mode: 'thermal' | 'a4',
) {
  const { invoice, lines, shopProfile } = detail;
  const w = window.open('', '_blank', mode === 'thermal' ? 'width=420,height=720' : 'width=960,height=1050');
  if (!w) return;

  const escapeHtml = (val: unknown): string =>
    String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const formatDateDisplay = (ymd: string): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!m) return ymd || '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mi = Math.max(0, Math.min(11, Number(m[2]) - 1));
    return `${Number(m[3])} ${months[mi]} ${m[1]}`;
  };

  if (mode === 'thermal') {
    const rowsHtml = lines
      .map(
        (l, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td><strong>${escapeHtml(l.name)}</strong><br/><small>HSN: ${escapeHtml(l.hsn || '—')} • ${escapeHtml(l.unit)}</small></td>
          <td style="text-align:right">${(l.qtyMilli / 1000).toString()}</td>
          <td style="text-align:right">${(l.priceMinor / 100).toFixed(2)}</td>
          <td style="text-align:right">${(l.taxRateBp / 100).toFixed(1)}%</td>
          <td style="text-align:right"><strong>${(l.totalMinor / 100).toFixed(2)}</strong></td>
        </tr>`,
      )
      .join('');
    const taxHtml = invoice.intra
      ? `<p>CGST: ${formatPaise(invoice.cgstMinor)} | SGST: ${formatPaise(invoice.sgstMinor)}</p>`
      : `<p>IGST: ${formatPaise(invoice.igstMinor)}</p>`;

    w.document.write(`<!doctype html><html><head><title>${escapeHtml(invoice.number)}</title>
      <style>
        body { font-family: Arial, sans-serif; color: #0f172a; padding: 10px; max-width: 300px; margin: auto; }
        h2, h3, p { margin: 4px 0; }
        table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 11px; }
        th, td { border-bottom: 1px solid #cbd5e1; padding: 6px 4px; text-align: left; }
        .totals { border-top: 2px solid #0f172a; padding-top: 8px; font-size: 12px; }
      </style></head><body>
      <h2>${escapeHtml(shopProfile?.name || 'Wholesale B2B Tax Invoice')}</h2>
      ${shopProfile?.gstin ? `<p>GSTIN: ${escapeHtml(shopProfile.gstin)}</p>` : ''}
      ${shopProfile?.address ? `<p>${escapeHtml(shopProfile.address)}</p>` : ''}
      <hr/>
      <h3>${invoice.kind === 'credit_note' ? 'Credit Note' : 'Tax Invoice'}: ${escapeHtml(invoice.number)}</h3>
      <p>Date: ${escapeHtml(formatDateDisplay(invoice.bdate))} | Supply: ${invoice.intra ? 'Intra-State' : 'Inter-State'}</p>
      <p><strong>Buyer:</strong> ${escapeHtml(invoice.customerCompany || invoice.customerName)} ${invoice.customerGstin ? `(GSTIN: ${escapeHtml(invoice.customerGstin)})` : ''}</p>
      <table><thead><tr><th>#</th><th>Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Rate</th><th style="text-align:right">GST</th><th style="text-align:right">Total</th></tr></thead><tbody>${rowsHtml}</tbody></table>
      <div class="totals">
        <p>Subtotal: ${formatPaise(invoice.subtotalMinor)} | Discounts: -${formatPaise(invoice.discountMinor)}</p>
        <p>Taxable Value: ${formatPaise(invoice.taxableMinor)}</p>
        ${taxHtml}
        <p>Round Off: ${formatPaise(invoice.roundOffMinor)}</p>
        <h3>Grand Total: ${formatPaise(invoice.totalMinor)}</h3>
        <p><small>${escapeHtml(formatRsInWords(invoice.totalMinor / 100))}</small></p>
        <p>Paid: ${formatPaise(invoice.paidMinor)} | Balance Due: ${formatPaise(invoice.balanceMinor)}</p>
      </div>
      <script>window.onload = function(){ window.print(); };</script>
      </body></html>`);
    w.document.close();
    return;
  }

  // Exact A4 GST Tax Invoice Format
  const shopName = shopProfile?.name || 'Wholesale Store';
  const shopAddress = shopProfile?.address || 'Store Address Not Configured';
  const shopPhone = shopProfile?.phone || '—';
  const shopGstin = shopProfile?.gstin || '—';
  const shopStateCode = shopProfile?.stateCode || '33';
  const custStateCode = invoice.customerStateCode || shopStateCode;
  const placeOfSupplyState = `${getIndianStateName(custStateCode)} (${custStateCode})`;
  const custStateLabel = `${getIndianStateName(custStateCode)} - ${custStateCode}`;
  const totalQtyNum = lines.reduce((sum, l) => sum + Number(l.qtyMilli || 0) / 1000, 0);
  const totalQtyLabel = Number.isInteger(totalQtyNum) ? String(totalQtyNum) : totalQtyNum.toFixed(2);
  const primaryUnit = lines[0]?.unit || 'pcs';
  const paymentTerms =
    invoice.balanceMinor === 0
      ? 'Paid in Full'
      : invoice.paidMinor > 0
      ? 'Partial / Credit'
      : 'Due on Receipt';

  const itemsRowsHtml = lines
    .map((l, idx) => {
      const qtyStr = Number.isInteger(l.qtyMilli / 1000)
        ? String(l.qtyMilli / 1000)
        : (l.qtyMilli / 1000).toFixed(2);
      const gstPct = Number.isInteger(l.taxRateBp / 100)
        ? `${l.taxRateBp / 100}%`
        : `${(l.taxRateBp / 100).toFixed(1)}%`;
      return `
      <tr>
        <td class="c-center">${idx + 1}</td>
        <td class="c-desc">${escapeHtml(l.name)}</td>
        <td class="c-center">${escapeHtml(l.hsn || '—')}</td>
        <td class="c-center">${gstPct}</td>
        <td class="c-center">${qtyStr}</td>
        <td class="c-right">${(l.priceMinor / 100).toFixed(2)}</td>
        <td class="c-center">${escapeHtml(l.unit || 'pcs')}</td>
        <td class="c-right"><strong>${(l.totalMinor / 100).toFixed(2)}</strong></td>
      </tr>`;
    })
    .join('');

  // Group lines by HSN + GST Rate for bottom HSN summary table
  const hsnMap = new Map<string, { hsn: string; qtyMilli: number; taxableMinor: number; taxRateBp: number; taxMinor: number }>();
  for (const l of lines) {
    const key = `${l.hsn || '—'}::${l.taxRateBp}`;
    const existing = hsnMap.get(key) || {
      hsn: l.hsn || '—',
      qtyMilli: 0,
      taxableMinor: 0,
      taxRateBp: l.taxRateBp,
      taxMinor: 0,
    };
    existing.qtyMilli += Number(l.qtyMilli || 0);
    existing.taxableMinor += Number(l.taxableMinor || 0);
    existing.taxMinor += Number(l.cgstMinor || 0) + Number(l.sgstMinor || 0) + Number(l.igstMinor || 0);
    hsnMap.set(key, existing);
  }
  const hsnGroups = Array.from(hsnMap.values());
  const hsnTotalQty = hsnGroups.reduce((s, g) => s + g.qtyMilli / 1000, 0);
  const hsnTotalTaxable = hsnGroups.reduce((s, g) => s + g.taxableMinor, 0);
  const hsnTotalTax = hsnGroups.reduce((s, g) => s + g.taxMinor, 0);

  const hsnRowsHtml = hsnGroups
    .map((g) => {
      const qStr = Number.isInteger(g.qtyMilli / 1000) ? String(g.qtyMilli / 1000) : (g.qtyMilli / 1000).toFixed(2);
      const rStr = Number.isInteger(g.taxRateBp / 100) ? `${g.taxRateBp / 100}%` : `${(g.taxRateBp / 100).toFixed(1)}%`;
      return `
      <tr>
        <td class="c-center">${escapeHtml(g.hsn)}</td>
        <td class="c-center">${qStr}</td>
        <td class="c-right">${(g.taxableMinor / 100).toFixed(2)}</td>
        <td class="c-center">${rStr}</td>
        <td class="c-right">${(g.taxMinor / 100).toFixed(2)}</td>
      </tr>`;
    })
    .join('');

  const taxBreakdownRows = invoice.intra
    ? `<div class="sum-line"><span>CGST</span><span>${(invoice.cgstMinor / 100).toFixed(2)}</span></div>
       <div class="sum-line"><span>SGST</span><span>${(invoice.sgstMinor / 100).toFixed(2)}</span></div>`
    : `<div class="sum-line"><span>IGST</span><span>${(invoice.igstMinor / 100).toFixed(2)}</span></div>`;

  w.document.write(`<!doctype html>
<html>
<head>
  <title>${escapeHtml(invoice.number)} - Tax Invoice</title>
  <style>
    @page { size: A4; margin: 10mm; }
    * { box-sizing: border-box; }
    body {
      font-family: Arial, Helvetica, sans-serif;
      color: #111827;
      margin: 0;
      padding: 16px;
      background: #ffffff;
      font-size: 12px;
      line-height: 1.35;
    }
    .inv-sheet {
      width: 100%;
      max-width: 820px;
      margin: 0 auto;
      border: 1.5px solid #111827;
      display: flex;
      flex-direction: column;
      min-height: 1040px;
    }
    /* Top Header Grid */
    .hdr-grid {
      display: grid;
      grid-template-columns: 165px 1fr 145px;
      border-bottom: 1.5px solid #111827;
    }
    .hdr-left {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.4px;
      border-right: 1px solid #111827;
      padding: 12px 8px;
    }
    .hdr-center {
      text-align: center;
      padding: 10px 14px;
      border-right: 1px solid #111827;
    }
    .hdr-shop-name {
      font-size: 20px;
      font-weight: 800;
      margin-bottom: 4px;
    }
    .hdr-shop-line {
      font-size: 11px;
      color: #1f2937;
    }
    .hdr-shop-gstin {
      font-size: 12px;
      font-weight: 800;
      margin-top: 3px;
    }
    .hdr-right {
      padding: 10px 12px;
      font-size: 11px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 4px;
    }
    .hdr-right .bold-opt { font-weight: 700; }

    /* Buyer & Meta Split */
    .buyer-meta-grid {
      display: grid;
      grid-template-columns: 1fr 340px;
      border-bottom: 1.5px solid #111827;
    }
    .buyer-box {
      padding: 10px 12px;
      border-right: 1px solid #111827;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 4px;
    }
    .buyer-title { font-size: 13px; font-weight: 800; }
    .buyer-bottom {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 6px;
      font-weight: 700;
    }
    .meta-box {
      display: flex;
      flex-direction: column;
    }
    .meta-row-split {
      display: grid;
      grid-template-columns: 1fr 1fr;
      border-bottom: 1px solid #111827;
    }
    .meta-cell {
      padding: 6px 10px;
      font-size: 11.5px;
    }
    .meta-cell.br { border-right: 1px solid #111827; }
    .meta-row-full {
      padding: 6px 10px;
      font-size: 11.5px;
      border-bottom: 1px solid #111827;
    }
    .meta-row-full:last-child { border-bottom: none; font-weight: 700; }

    /* Items Table */
    .items-wrap {
      flex: 1;
      display: flex;
      flex-direction: column;
    }
    table.items-tbl {
      width: 100%;
      border-collapse: collapse;
    }
    table.items-tbl th {
      border-bottom: 1.5px solid #111827;
      border-right: 1px solid #111827;
      padding: 7px 6px;
      font-size: 11px;
      font-weight: 800;
      text-align: center;
    }
    table.items-tbl th:last-child,
    table.items-tbl td:last-child { border-right: none; }
    table.items-tbl td {
      border-right: 1px solid #111827;
      padding: 6px;
      font-size: 11.5px;
      vertical-align: top;
    }
    .c-center { text-align: center; }
    .c-right { text-align: right; }
    .c-desc { font-weight: 600; }
    .spacer-row td {
      height: 220px;
    }
    .items-total-row td {
      border-top: 1.5px solid #111827;
      border-bottom: 1.5px solid #111827;
      font-weight: 800;
      padding: 6px;
    }

    /* Amount in Words + Tax Summary Split */
    .words-tax-grid {
      display: grid;
      grid-template-columns: 1fr 340px;
      border-bottom: 1.5px solid #111827;
    }
    .words-box {
      padding: 10px 12px;
      border-right: 1px solid #111827;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .words-val {
      font-size: 13px;
      font-weight: 800;
      margin: 4px 0 8px;
    }
    .cert-text {
      font-size: 10.5px;
      color: #374151;
    }
    .tax-sum-box {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .sum-lines-pad {
      padding: 8px 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .sum-line {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
    }
    .grand-row {
      border-top: 1.5px solid #111827;
      padding: 8px 12px;
      display: flex;
      justify-content: space-between;
      font-size: 14px;
      font-weight: 800;
    }

    /* HSN Summary Table */
    table.hsn-tbl {
      width: 100%;
      border-collapse: collapse;
      border-bottom: 1.5px solid #111827;
    }
    table.hsn-tbl th,
    table.hsn-tbl td {
      border-right: 1px solid #111827;
      border-bottom: 1px solid #111827;
      padding: 5px 8px;
      font-size: 11px;
    }
    table.hsn-tbl th:last-child,
    table.hsn-tbl td:last-child { border-right: none; }
    table.hsn-tbl tr:last-child td { border-bottom: none; font-weight: 800; }

    /* Terms & Signature Footer */
    .terms-footer {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 210px;
    }
    .terms-top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
    }
    .terms-title { font-size: 11px; font-weight: 800; margin-bottom: 4px; }
    .terms-list {
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 10px;
      color: #374151;
      line-height: 1.45;
    }
    .for-shop {
      font-size: 12px;
      font-weight: 800;
      white-space: nowrap;
    }
    .sign-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-end;
      font-size: 11.5px;
      font-weight: 700;
      padding-top: 40px;
    }
    @media print {
      body { padding: 0; }
      .inv-sheet { min-height: 274mm; }
    }
  </style>
</head>
<body>
  <div class="inv-sheet">
    <div class="hdr-grid">
      <div class="hdr-left">${invoice.kind === 'credit_note' ? 'CREDIT NOTE' : 'TAX INVOICE'}</div>
      <div class="hdr-center">
        <div class="hdr-shop-name">${escapeHtml(shopName)}</div>
        <div class="hdr-shop-line">HEAD OFFICE : ${escapeHtml(shopAddress)}</div>
        <div class="hdr-shop-line">PHONE : ${escapeHtml(shopPhone)}</div>
        <div class="hdr-shop-gstin">GSTIN ${escapeHtml(shopGstin)}</div>
      </div>
      <div class="hdr-right">
        <div class="bold-opt">Original</div>
        <div>Duplicate</div>
        <div>Triplicate</div>
        <div style="margin-top:4px;">Page 1 of 1</div>
      </div>
    </div>

    <div class="buyer-meta-grid">
      <div class="buyer-box">
        <div>
          <div class="buyer-title">M/S, ${escapeHtml(invoice.customerCompany || invoice.customerName)}</div>
          <div>${escapeHtml(invoice.shippingAddress || invoice.billingAddress || 'Address not configured')}</div>
          <div>Phone : ${escapeHtml(invoice.customerPhone || '—')}</div>
        </div>
        <div class="buyer-bottom">
          <span>GST NO. : ${escapeHtml(invoice.customerGstin || 'Unregistered')}</span>
          <span>${escapeHtml(custStateLabel)}</span>
        </div>
      </div>

      <div class="meta-box">
        <div class="meta-row-split">
          <div class="meta-cell br"><strong>Invoice No :</strong> ${escapeHtml(invoice.number)}</div>
          <div class="meta-cell"><strong>Date :</strong> ${escapeHtml(formatDateDisplay(invoice.bdate))}</div>
        </div>
        <div class="meta-row-full">Place of Supply : ${escapeHtml(placeOfSupplyState)}</div>
        <div class="meta-row-split">
          <div class="meta-cell br">Reverse Charge : No</div>
          <div class="meta-cell">Payment Terms : ${escapeHtml(paymentTerms)}</div>
        </div>
        <div class="meta-row-full">
          Supply Type : ${invoice.intra ? 'Intra-State B2B Supply (CGST + SGST)' : 'Inter-State B2B Supply (IGST)'}
        </div>
      </div>
    </div>

    <div class="items-wrap">
      <table class="items-tbl">
        <thead>
          <tr>
            <th style="width:52px;">SR.NO</th>
            <th>DESCRIPTION</th>
            <th style="width:92px;">HSN CODE</th>
            <th style="width:74px;">GST RATE</th>
            <th style="width:78px;">QUANTITY</th>
            <th style="width:78px;">RATE</th>
            <th style="width:52px;">PER</th>
            <th style="width:92px;">AMOUNT</th>
          </tr>
        </thead>
        <tbody>
          ${itemsRowsHtml}
          <tr class="spacer-row">
            <td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td>
          </tr>
          <tr class="items-total-row">
            <td></td>
            <td class="c-right">Total :-</td>
            <td></td>
            <td></td>
            <td class="c-center">${totalQtyLabel}</td>
            <td></td>
            <td></td>
            <td class="c-right">${(invoice.taxableMinor / 100).toFixed(2)}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="words-tax-grid">
      <div class="words-box">
        <div>
          <div style="font-weight:700;">Total Amount in Words :</div>
          <div class="words-val">${escapeHtml(formatRsInWords(invoice.totalMinor / 100))}</div>
        </div>
        <div class="cert-text">
          Certified that the particulars given in this tax invoice are true and correct, and the amount indicated represents the price actually charged.
        </div>
      </div>
      <div class="tax-sum-box">
        <div class="sum-lines-pad">
          <div class="sum-line"><span>Taxable Amount</span><span>${(invoice.taxableMinor / 100).toFixed(2)}</span></div>
          ${taxBreakdownRows}
          <div class="sum-line"><span>Round Off</span><span>${(invoice.roundOffMinor / 100).toFixed(2)}</span></div>
        </div>
        <div class="grand-row">
          <span>Total :- ${totalQtyLabel} ${escapeHtml(primaryUnit)}</span>
          <span>RS. ${(invoice.totalMinor / 100).toFixed(2)}</span>
        </div>
      </div>
    </div>

    <table class="hsn-tbl">
      <thead>
        <tr>
          <th>HSN CODE</th>
          <th>Quantity</th>
          <th>Taxable Amount</th>
          <th>GST Rate</th>
          <th>Tax Amount</th>
        </tr>
      </thead>
      <tbody>
        ${hsnRowsHtml}
        <tr>
          <td class="c-center">Total :</td>
          <td class="c-center">${Number.isInteger(hsnTotalQty) ? hsnTotalQty : hsnTotalQty.toFixed(2)}</td>
          <td class="c-right">${(hsnTotalTaxable / 100).toFixed(2)}</td>
          <td></td>
          <td class="c-right">${(hsnTotalTax / 100).toFixed(2)}</td>
        </tr>
      </tbody>
    </table>

    <div class="terms-footer">
      <div class="terms-top">
        <div>
          <div class="terms-title">TERMS &amp; CONDITION -:</div>
          <ol class="terms-list">
            <li>(1) Payments to be made by payee's A/c. Cheque, Draft or NEFT/RTGS.</li>
            <li>(2) Goods once sold and/or delivered will in no circumstances be taken back.</li>
            <li>(3) Any complaint for goods should be made within 7 days.</li>
            <li>(4) Interest @ 24% per annum will be charged after due date of the bill.</li>
            <li>(5) Subject to local jurisdiction.</li>
          </ol>
        </div>
        <div class="for-shop">For -: ${escapeHtml(shopName)}</div>
      </div>
      <div class="sign-row">
        <span>Receiver's Signature</span>
        <span>E. &amp; O. E.</span>
        <span>Authorised Signatory</span>
      </div>
    </div>
  </div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`);
  w.document.close();
}

export function buildWholesaleWhatsAppUrl(inv: WholesaleInvoiceDTO, shopName = 'Our Store'): string {
  const cleanPhone = String(inv.customerPhone || '').replace(/\D/g, '');
  const phone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
  const text = encodeURIComponent(
    `Hello ${inv.customerCompany || inv.customerName},\n` +
      `Wholesale ${inv.kind === 'credit_note' ? 'Credit Note' : 'Invoice'} *${inv.number}* from *${shopName}*.\n` +
      `Date: ${inv.bdate}\n` +
      `Total: ${formatPaise(inv.totalMinor)}\n` +
      `Paid: ${formatPaise(inv.paidMinor)}\n` +
      `Balance Due: ${formatPaise(inv.balanceMinor)}\n` +
      `Thank you for your business!`,
  );
  return phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
}
