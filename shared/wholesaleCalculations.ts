// Shared calculation, GST place-of-supply, stock formatting, and Indian-words engine
// for the Wholesale (B2B) Billing & Credit Ledger module.

export interface WholesaleCartLine {
  itemId: string;
  name: string;
  sku?: string;
  hsn: string;
  unit: string;
  qty: number;
  maxStock: number;
  trackStock?: boolean;
  rateRupees: number;
  discountRupees: number;
  gstRateBp: number; // e.g., 500 = 5%, 1200 = 12%, 1800 = 18%
}

export interface WholesaleTotals {
  totalQty: number;
  subtotalRupees: number;
  lineDiscountsRupees: number;
  netTaxableRupees: number;
  cgstRupees: number;
  sgstRupees: number;
  igstRupees: number;
  totalTaxRupees: number;
  roundOffDiffRupees: number;
  roundedTotalRupees: number;
  totalPaise: number;
}

export function extractStateCode(gstin?: string | null, stateCode?: string | null): string | null {
  const cleanGstin = gstin ? String(gstin).trim().toUpperCase() : '';
  if (cleanGstin.length >= 2 && /^\d{2}/.test(cleanGstin)) {
    return cleanGstin.slice(0, 2);
  }
  const cleanState = stateCode ? String(stateCode).trim() : '';
  if (/^\d{1,2}$/.test(cleanState)) {
    return cleanState.padStart(2, '0');
  }
  return null;
}

export function detectInterstate(
  shopGstin?: string | null,
  customerGstin?: string | null,
  customerStateCode?: string | null,
  fallbackShopState = '33',
): boolean {
  const shopState = extractStateCode(shopGstin, fallbackShopState) || fallbackShopState;
  const custState = extractStateCode(customerGstin, customerStateCode);
  return Boolean(custState && custState !== shopState);
}

/**
 * Computes wholesale cart totals using integer paise/milli scaling cleanly to prevent float drift.
 */
export function calculateWholesaleCart(
  cart: WholesaleCartLine[],
  billDiscountRupees: number,
  isInterstate: boolean,
): WholesaleTotals {
  let subtotalMinor = 0;
  let lineDiscountsMinor = 0;
  let taxableMinor = 0;
  let cgstMinor = 0;
  let sgstMinor = 0;
  let igstMinor = 0;
  let totalQty = 0;

  for (const line of cart) {
    const qtyMilli = Math.max(0, Math.round((Number(line.qty) || 0) * 1000));
    const rateMinor = Math.max(0, Math.round((Number(line.rateRupees) || 0) * 100));
    const discMinor = Math.max(0, Math.round((Number(line.discountRupees) || 0) * 100));
    const grossMinor = Math.round((qtyMilli * rateMinor) / 1000);
    const cappedDiscMinor = Math.min(grossMinor, discMinor);
    const lineTaxableMinor = Math.max(0, grossMinor - cappedDiscMinor);

    subtotalMinor += grossMinor;
    lineDiscountsMinor += cappedDiscMinor;
    taxableMinor += lineTaxableMinor;
    totalQty += Number(line.qty) || 0;

    const bp = Math.max(0, Math.round(Number(line.gstRateBp) || 0));
    if (isInterstate) {
      igstMinor += Math.round((lineTaxableMinor * bp) / 10000);
    } else {
      const halfBp = Math.floor(bp / 2);
      cgstMinor += Math.round((lineTaxableMinor * halfBp) / 10000);
      sgstMinor += Math.round((lineTaxableMinor * (bp - halfBp)) / 10000);
    }
  }

  const billDiscMinor = Math.min(taxableMinor, Math.max(0, Math.round((Number(billDiscountRupees) || 0) * 100)));
  const netTaxableMinor = Math.max(0, taxableMinor - billDiscMinor);

  // Proportionally scale GST down only if bill-level discount reduces taxable base
  if (billDiscMinor > 0 && taxableMinor > 0) {
    const ratio = netTaxableMinor / taxableMinor;
    cgstMinor = Math.round(cgstMinor * ratio);
    sgstMinor = Math.round(sgstMinor * ratio);
    igstMinor = Math.round(igstMinor * ratio);
  } else if (netTaxableMinor === 0) {
    cgstMinor = 0;
    sgstMinor = 0;
    igstMinor = 0;
  }

  const totalTaxMinor = cgstMinor + sgstMinor + igstMinor;
  const rawTotalRupees = (netTaxableMinor + totalTaxMinor) / 100;
  const roundedTotalRupees = Math.round(rawTotalRupees);
  const roundOffDiffRupees = Number((roundedTotalRupees - rawTotalRupees).toFixed(2));

  return {
    totalQty: Number(totalQty.toFixed(3)),
    subtotalRupees: subtotalMinor / 100,
    lineDiscountsRupees: lineDiscountsMinor / 100,
    netTaxableRupees: netTaxableMinor / 100,
    cgstRupees: cgstMinor / 100,
    sgstRupees: sgstMinor / 100,
    igstRupees: igstMinor / 100,
    totalTaxRupees: totalTaxMinor / 100,
    roundOffDiffRupees,
    roundedTotalRupees,
    totalPaise: roundedTotalRupees * 100,
  };
}

export function formatStockUnit(qtyMilli: number, unit = 'pcs'): string {
  const qty = Number(qtyMilli || 0) / 1000;
  const formatted = Number.isInteger(qty) ? String(qty) : qty.toFixed(3).replace(/\.?0+$/, '');
  return `${formatted} ${unit || 'pcs'}`;
}

export function formatPaise(minor: number): string {
  const rupees = Number(minor || 0) / 100;
  return '₹' + rupees.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`;
}

function intToIndianWords(num: number): string {
  if (num <= 0) return 'Zero';
  const parts: string[] = [];
  const crore = Math.floor(num / 10_000_000);
  const lakh = Math.floor((num % 10_000_000) / 100_000);
  const thousand = Math.floor((num % 100_000) / 1000);
  const hundred = Math.floor((num % 1000) / 100);
  const rest = num % 100;
  if (crore) parts.push(`${intToIndianWords(crore)} Crore`);
  if (lakh) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred) parts.push(`${ONES[hundred]} Hundred`);
  if (rest) parts.push(twoDigitsToWords(rest));
  return parts.join(' ').trim();
}

export function amountToIndianWords(rupees: number): string {
  const whole = Math.max(0, Math.round(Number(rupees) || 0));
  return `Rupees ${intToIndianWords(whole)} Only`;
}

export function formatRsInWords(rupees: number): string {
  const whole = Math.max(0, Math.round(Number(rupees) || 0));
  return `Rs. ${intToIndianWords(whole)} Only`;
}

export const INDIAN_GST_STATES: Record<string, string> = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
};

export function getIndianStateName(code?: string | null): string {
  if (!code) return 'Tamil Nadu';
  const padded = String(code).trim().padStart(2, '0');
  return INDIAN_GST_STATES[padded] || `State ${padded}`;
}
