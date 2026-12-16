import { parseExpiry } from './stockImport.ts';

/**
 * Stock per batch. Bills do not record which batch was sold, so what is left of each batch is worked out from the
 * stock ledger: a movement that names a batch uses that batch, every other sale takes the batch that expires first.
 * The batch quantities always add up to the product's stock.
 */

export interface BatchInfo {
  id: string;
  batchNo: string | null;
  expiry: string | null;
  unitsPerPack: number | null;
  mrpMinor: number;
  costMinor: number;
  priceMinor: number;
  loosePriceMinor?: number | null;
  gstBp: number;
  /** GST that was added to the purchase rate: 0 when the bill had no GST column. */
  costGstBp: number;
  location: string | null;
  supplierName: string | null;
  invoiceNo: string | null;
  invoiceDate: string | null;
  createdAt: string | null;
}
export interface BatchStock extends BatchInfo { receivedMilli: number; remainingMilli: number; expired: boolean }

/** One row of the stock ledger, oldest first. */
export interface LedgerMove {
  qtyMilli: number;
  day: string;
  kind: string;
  /** Batch record the movement created, when it came from a stock upload or "Add New Batch". */
  batchId: string | null;
  batchNo: string | null;
  expiry: string | null;
  costMinor: number | null;
}

/** Rates for stock that has no batch record (bought or entered without one). */
export interface ProductRates { unitsPerPack: number | null; mrpMinor: number; costMinor: number; priceMinor: number; loosePriceMinor?: number | null; gstBp: number; location: string | null }

export function batchStock(records: BatchInfo[], moves: LedgerMove[], rates: ProductRates, today: string): BatchStock[] {
  const batches: BatchStock[] = records.map((r) => ({ ...r, receivedMilli: 0, remainingMilli: 0, expired: false }));
  const byId = new Map(batches.map((b) => [b.id, b]));
  const byName = new Map<string, BatchStock>();

  const unnamed = (m: LedgerMove): BatchStock => {
    const expiry = m.expiry ? parseExpiry(m.expiry) : null;
    const key = `${(m.batchNo ?? '').trim().toLowerCase()}|${expiry ?? ''}`;
    let b = byName.get(key);
    if (!b) {
      b = {
        ...rates, costGstBp: rates.gstBp, id: `ledger:${key}`, batchNo: m.batchNo?.trim() || null, expiry, costMinor: m.costMinor || rates.costMinor,
        supplierName: null, invoiceNo: null, invoiceDate: null, createdAt: m.day, receivedMilli: 0, remainingMilli: 0, expired: false,
      };
      byName.set(key, b);
      batches.push(b);
    }
    return b;
  };
  const named = (m: LedgerMove) => {
    const no = m.batchNo?.trim().toLowerCase();
    if (!no) return [];
    const same = batches.filter((b) => b.batchNo?.toLowerCase() === no);
    const expiry = m.expiry ? parseExpiry(m.expiry) : null;
    const exact = same.filter((b) => b.expiry === expiry);
    return exact.length > 0 ? exact : same;
  };
  const byExpiry = (list: BatchStock[], day: string) => {
    const spoiled = (b: BatchStock) => (b.expiry !== null && b.expiry < day ? 1 : 0);
    return list
      .filter((b) => b.remainingMilli > 0)
      .sort((a, b) => spoiled(a) - spoiled(b) || (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  };

  let lastSold: BatchStock | null = null;
  for (const m of moves) {
    if (m.qtyMilli >= 0) {
      const own = m.batchId ? byId.get(m.batchId) : undefined;
      const back = m.kind === 'return' && !m.batchNo ? lastSold : null; // a returned item goes back where it came from
      const b = own ?? back ?? (m.kind === 'return' ? named(m)[0] : undefined) ?? unnamed(m);
      b.remainingMilli += m.qtyMilli;
      if (!back) b.receivedMilli += m.qtyMilli;
      continue;
    }
    let left = -m.qtyMilli;
    for (const b of [...byExpiry(named(m), m.day), ...byExpiry(batches, m.day)]) {
      const take = Math.min(left, Math.max(0, b.remainingMilli));
      if (take <= 0) continue;
      b.remainingMilli -= take;
      left -= take;
      lastSold = b;
      if (left === 0) break;
    }
    if (left > 0) unnamed({ ...m, batchNo: null, expiry: null }).remainingMilli -= left; // sold below zero
  }

  for (const b of batches) b.expired = b.expiry !== null && b.expiry < today;
  return batches.sort((a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
}

/** The batch to show for a product: the one that sells next, else the newest. */
export function currentBatch(batches: BatchStock[]): BatchStock | null {
  const inStock = batches.filter((b) => b.remainingMilli > 0);
  return inStock.find((b) => !b.expired) ?? inStock[0] ?? [...batches].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0] ?? null;
}

/** Purchase rate + GST. */
export const netRate = (costMinor: number, gstBp: number) => Math.round(costMinor * (1 + gstBp / 10000));

/** Profit as % of the sale rate, after GST on the purchase. Null when a rate is missing. */
export function saleMarginPct(costMinor: number, gstBp: number, priceMinor: number): number | null {
  if (!(costMinor > 0) || !(priceMinor > 0)) return null;
  return ((priceMinor - netRate(costMinor, gstBp)) / priceMinor) * 100;
}

export const stockValue = (batches: BatchStock[]) => batches.reduce((sum, b) => sum + (Math.max(0, b.remainingMilli) * b.costMinor) / 1000, 0);
