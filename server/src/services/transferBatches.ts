import type { Queryable } from '../db/index.ts';
import { batchStock, type BatchInfo, type BatchStock, type LedgerMove } from '../../../shared/batches.ts';
import { parseExpiry } from '../../../shared/stockImport.ts';

/**
 * Batches of a product at one branch, for stock transfers. A medicine leaves a branch batch by batch: the batch that
 * expires first goes first, an expired batch never goes. Stock is worked out per product record from the stock ledger,
 * the same way View Stocks does it, so a transfer takes stock from exactly the batch View Stocks shows.
 */

export interface Branch { id: string; code: string; name: string }
export interface ItemBatch extends BatchStock { itemId: string; recordId: string | null }

const num = (v: unknown) => Number(v ?? 0) || 0;
export const todayIst = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

const toBatch = (r: any): BatchInfo => ({
  id: r.id, batchNo: r.batchNo ?? null, expiry: r.expiry ? parseExpiry(String(r.expiry)) ?? String(r.expiry) : null, unitsPerPack: num(r.unitsPerPack) || null,
  mrpMinor: num(r.mrpMinor), costMinor: num(r.costMinor), priceMinor: num(r.priceMinor), loosePriceMinor: r.loosePriceMinor != null ? num(r.loosePriceMinor) : null,
  gstBp: num(r.gstBp), costGstBp: r.billHasGst === false ? 0 : num(r.gstBp), location: r.location ?? null, supplierName: r.supplierName ?? null,
  invoiceNo: r.invoiceNo ?? null, invoiceDate: r.invoiceDate ?? null, createdAt: r.createdAt ? String(r.createdAt) : null,
});

const toMove = (r: any): LedgerMove => ({
  qtyMilli: num(r.qtyMilli), day: r.day, kind: r.kind, batchId: r.refType === 'stock_batch' ? r.refId : null,
  batchNo: r.batchNo ?? null, expiry: r.expiry ?? null, costMinor: r.unitCostMinor == null ? null : num(r.unitCostMinor),
});

/** Stock of a branch: moves recorded for it, damaged and defective stock left out. */
const BRANCH_MOVES = `sm.tenant_id = ? AND sm.item_id = ANY(?)
  AND UPPER(COALESCE(sm.location, '')) NOT IN ('DAMAGED', 'DEFECTIVE')
  AND (sm.branch_id = ? OR (sm.branch_id IS NULL AND UPPER(sm.location) IN (UPPER(?), UPPER(?))))`;

/** Batches with stock, per product record, at a branch. Expired ones are included and marked. */
export async function batchesAt(q: Queryable, tenantId: string, branch: Branch, itemIds: string[]): Promise<Map<string, ItemBatch[]>> {
  const out = new Map<string, ItemBatch[]>();
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const [items, records, moves] = await Promise.all([
    q.query<any>(
      `SELECT id, units_per_pack, mrp_minor, cost_minor, price_minor, loose_price_minor, tax_rate_bp, stock_location
       FROM items WHERE tenant_id = ? AND id = ANY(?)`,
      [tenantId, ids],
    ),
    q.query<any>(
      `SELECT * FROM stock_batches WHERE tenant_id = ? AND item_id = ANY(?) AND (branch_id = ? OR branch_id IS NULL) ORDER BY created_at`,
      [tenantId, ids, branch.id],
    ),
    q.query<any>(
      `SELECT sm.item_id, sm.qty_milli, sm.kind, sm.ref_type, sm.ref_id, sm.batch_no, sm.expiry, sm.unit_cost_minor,
              to_char(sm.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day
       FROM stock_moves sm WHERE ${BRANCH_MOVES} ORDER BY sm.created_at, sm.seq`,
      [tenantId, ids, branch.id, branch.code, branch.id],
    ),
  ]);
  const day = todayIst();
  for (const it of items) {
    const rates = {
      unitsPerPack: num(it.unitsPerPack) || null, mrpMinor: num(it.mrpMinor) || num(it.priceMinor), costMinor: num(it.costMinor),
      priceMinor: num(it.priceMinor), loosePriceMinor: it.loosePriceMinor != null ? num(it.loosePriceMinor) : null, gstBp: num(it.taxRateBp),
      location: it.stockLocation ?? null,
    };
    const own = records.filter((r) => (r.itemId ?? r.item_id) === it.id);
    const recordIds = new Set(own.map((r) => r.id as string));
    const list = batchStock(own.map(toBatch), moves.filter((m) => (m.itemId ?? m.item_id) === it.id).map(toMove), rates, day);
    out.set(it.id, list.map((b) => ({ ...b, itemId: it.id, recordId: recordIds.has(b.id) ? b.id : null })));
  }
  return out;
}

const key = (no: string | null | undefined) => (no ?? '').trim().toLowerCase();

/** The same batch: same number and, when both have one, the same expiry. */
export const sameBatch = (b: { batchNo: string | null; expiry: string | null }, batchNo: string | null | undefined, expiry: string | null | undefined) =>
  key(b.batchNo) === key(batchNo) && (!expiry || !b.expiry || b.expiry === (parseExpiry(String(expiry)) ?? expiry));

export interface Pick { itemId: string; batch: ItemBatch; qtyMilli: number }

export class ShortStock extends Error {}

/**
 * Takes qtyMilli of a product from its batches: from the batch named, or else from the batches that expire first.
 * Expired batches are never taken. Throws ShortStock with a message for the user.
 */
export function pickBatches(
  all: ItemBatch[],
  qtyMilli: number,
  want: { batchNo?: string | null; expiry?: string | null } | null,
  name: string,
  verb: { done: string; can: string } = { done: 'transferred', can: 'sent' },
): Pick[] {
  const live = all.filter((b) => b.remainingMilli > 0);
  const usable = live.filter((b) => !b.expired);
  const pool = want && (want.batchNo || want.expiry) ? live.filter((b) => sameBatch(b, want.batchNo ?? null, want.expiry ?? null)) : usable;
  if (want && (want.batchNo || want.expiry)) {
    if (pool.length === 0) throw new ShortStock(`Batch ${want.batchNo || '(no batch)'} of "${name}" has no stock at this branch.`);
    const dead = pool.find((b) => b.expired);
    if (dead) throw new ShortStock(`Batch ${dead.batchNo || '(no batch)'} of "${name}" expired on ${dead.expiry}. Expired medicines cannot be ${verb.done}.`);
  }
  const sorted = [...pool].sort((a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
  const have = sorted.reduce((s, b) => s + b.remainingMilli, 0);
  if (have < qtyMilli) {
    const expired = live.filter((b) => b.expired).reduce((s, b) => s + b.remainingMilli, 0);
    throw new ShortStock(
      `Not enough stock of "${name}"${want?.batchNo ? ` in batch ${want.batchNo}` : ''}. Can be ${verb.can}: ${have / 1000}, asked: ${qtyMilli / 1000}` +
        (expired > 0 && !want?.batchNo ? ` (${expired / 1000} more is expired and cannot be ${verb.can})` : '') + '.',
    );
  }
  const picks: Pick[] = [];
  let left = qtyMilli;
  for (const b of sorted) {
    if (left <= 0) break;
    const take = Math.min(left, b.remainingMilli);
    picks.push({ itemId: b.itemId, batch: b, qtyMilli: take });
    left -= take;
  }
  return picks;
}
