/**
 * Product Settings rules shared by the settings page, the API and the billing screen.
 * Percentages are plain numbers (12.5 = 12.5 %). Stock and bill quantities stay in packs (milli-units).
 */

export type ShortageCalculation = 'consider' | 'ignore';

export const STOCK_LOCATION_MAX = 10;

/** Common pharmacy forms offered in the Product Form dropdown (forms already in use are added to these). */
export const PRODUCT_FORMS = [
  'Tablet', 'Capsule', 'Syrup', 'Suspension', 'Solution', 'Drops', 'Injection', 'Cream', 'Ointment', 'Gel',
  'Lotion', 'Powder', 'Sachet', 'Spray', 'Inhaler', 'Suppository', 'Soap', 'Shampoo', 'Device', 'Surgical', 'Other',
] as const;

/** Margin on the sale rate. Null when the purchase or sale rate is not known. */
export function marginPct(costMinor: number, priceMinor: number): number | null {
  if (!(costMinor > 0) || !(priceMinor > 0)) return null;
  return ((priceMinor - costMinor) / priceMinor) * 100;
}

/** The largest discount the product can be sold at: its own discount, or its max sale discount if that is higher. */
export function marginDiscountPct(discountPct: number | null | undefined, maxSaleDiscountPct: number | null | undefined): number {
  return Math.max(Number(discountPct) || 0, Number(maxSaleDiscountPct) || 0);
}

/** What is left of the margin after the discount (both are % of the sale rate, so they subtract). */
export function netMarginPct(costMinor: number, priceMinor: number, discountPct: number): number | null {
  const m = marginPct(costMinor, priceMinor);
  return m === null ? null : m - discountPct;
}

export const formatPct = (v: number | null): string => (v === null ? '-' : `${v.toFixed(2)}%`);

/** Settings a product still needs before it counts as complete. */
export function missingSettings(p: {
  category?: string | null;
  subcategory?: string | null;
  productForm?: string | null;
  looseSale?: boolean;
  unitsPerPack?: number | null;
}): string[] {
  const missing: string[] = [];
  if (!p.category) missing.push('Category');
  if (!p.productForm && !p.subcategory) missing.push('Product Form');
  if (p.looseSale && !p.unitsPerPack) missing.push('Units per pack');
  return missing;
}

/** Returns an error message, or null when the discounts are valid. Empty values are ignored. */
export function discountError(d: {
  minSaleDiscount?: number | null;
  maxSaleDiscount?: number | null;
  onlineDiscount?: number | null;
}): string | null {
  const fields: [string, number | null | undefined][] = [
    ['Min Sale Discount', d.minSaleDiscount],
    ['Max Sale Discount', d.maxSaleDiscount],
    ['Online Discount', d.onlineDiscount],
  ];
  for (const [label, v] of fields) {
    if (v === null || v === undefined) continue;
    if (!Number.isFinite(v) || v < 0 || v > 100) return `${label} must be between 0 and 100.`;
  }
  if (d.minSaleDiscount != null && d.maxSaleDiscount != null && d.minSaleDiscount > d.maxSaleDiscount) {
    return 'Min Sale Discount cannot be greater than Max Sale Discount.';
  }
  return null;
}

// ── Loose billing ───────────────────────────────────────────────────────────
// Stock is kept in packs. Selling 2 loose tablets of a 15-tablet strip sells 2/15 of a pack.

/** How many loose units the available stock holds. */
export function looseUnitsInStock(availableMilli: number, unitsPerPack: number): number {
  if (!Number.isFinite(availableMilli)) return Infinity;
  return Math.max(0, Math.round((availableMilli * unitsPerPack) / 1000));
}

/**
 * Pack quantity (milli) for `looseUnits`. One tablet of 15 is 66.67 milli, so plain rounding would slowly lose
 * stock: 15 single sales would take 1005. Rounding the stock that REMAINS instead keeps every sale in step,
 * and the last loose unit always empties the pack.
 */
export function looseQtyMilli(looseUnits: number, unitsPerPack: number, availableMilli = Infinity): number {
  const plain = Math.max(1, Math.round((looseUnits * 1000) / unitsPerPack));
  if (!Number.isFinite(availableMilli)) return plain;
  const left = looseUnitsInStock(availableMilli, unitsPerPack) - looseUnits;
  if (left < 0) return plain;
  return Math.max(1, availableMilli - Math.round((left * 1000) / unitsPerPack));
}

/** Per-unit loose sale price (in paise): custom batch/item loose price when configured, else Sale Rate / Units per Pack. */
export function resolveLooseUnitPriceMinor(
  item: { priceMinor: number; loosePriceMinor?: number | null; unitsPerPack?: number | null; custom?: Record<string, any> | null },
  packOverride?: number | null,
): number {
  const customLoose = item.custom && typeof item.custom === 'object' ? item.custom.loosePriceMinor : undefined;
  const explicit = item.loosePriceMinor ?? customLoose;
  if (explicit !== null && explicit !== undefined && Number(explicit) > 0) {
    return Math.round(Number(explicit));
  }
  const pack = Math.max(1, Number(packOverride || item.unitsPerPack || 1) || 1);
  return Math.round(item.priceMinor / pack);
}
