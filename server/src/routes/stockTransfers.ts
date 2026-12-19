import { requireFeature, requirePerm, requireUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { bad, conflict, notFound, forbidden, V, type Router } from '../http.ts';
import { newId } from '../security.ts';
import type { Queryable } from '../db/index.ts';
import type { StockTransfer, StockTransferLine, StockTransferStatus, StockMove } from '../../../shared/types.ts';
import { syncItemStockStatus } from '../services/stockStatus.ts';
import { batchesAt, pickBatches, sameBatch, ShortStock, todayIst, type ItemBatch } from '../services/transferBatches.ts';
import { parseExpiry } from '../../../shared/stockImport.ts';

async function resolveBranch(
  db: { one: <T>(sql: string, params?: unknown[]) => Promise<T | null | undefined> },
  tenantId: string,
  branchParam?: string | null,
): Promise<{ id: string; code: string; name: string } | null> {
  if (!branchParam || !branchParam.trim()) return null;
  const param = branchParam.trim();
  const branch = await db.one<any>(
    `SELECT id, code, name 
     FROM branches 
     WHERE tenant_id = ? 
       AND (id = ? OR UPPER(code) = UPPER(?) OR UPPER(name) = UPPER(?))
     LIMIT 1`,
    [tenantId, param, param, param],
  );
  if (!branch) return null;
  return {
    id: branch.id,
    code: branch.code,
    name: branch.name,
  };
}

async function getActiveOperatingBranch(
  db: { one: <T>(sql: string, params?: unknown[]) => Promise<T | null | undefined> },
  ctx: { user?: any; req?: any; query?: any; body?: any },
): Promise<{ id: string; code: string; name: string } | null> {
  const user = ctx.user;
  if (!user) return null;
  const tenantId = user.tenantId;
  const isSuper = user.role === 'owner' || user.role === 'admin' || String(user.role).toUpperCase() === 'SUPER_ADMIN';

  let rawBranch: string | undefined;
  if (!isSuper) {
    // For non-Super Admin (managers / cashiers): strictly locked to their assigned branch
    rawBranch = user.branchId || user.assignedLocation || 'MAIN';
  } else {
    // For Super Admin: use the branch explicitly selected via query, header, or body
    const queryBranch = ctx.query?.branch as string | undefined;
    const headerBranch = ctx.req?.headers?.['x-branch-id'] as string | undefined;
    const bodyBranch = ctx.body?.branch as string | undefined;
    rawBranch = (queryBranch || headerBranch || bodyBranch || '').trim();
    if (!rawBranch || rawBranch.toLowerCase() === 'all') {
      if (user.branchId || user.assignedLocation) {
        rawBranch = user.branchId || user.assignedLocation;
      } else {
        const first = await db.one<any>(
          `SELECT id, code, name FROM branches WHERE tenant_id = ? AND active = true ORDER BY code ASC LIMIT 1`,
          [tenantId],
        );
        if (first) return { id: first.id, code: first.code, name: first.name };
        rawBranch = 'MAIN';
      }
    }
  }

  return await resolveBranch(db, tenantId, rawBranch);
}

/** All barcodes a product is known by: its own barcode plus any linked in product_barcodes. */
async function getItemBarcodes(
  q: Queryable,
  tenantId: string,
  itemId: string,
): Promise<{ barcode: string; barcodeType: string }[]> {
  const item = await q.one<any>('SELECT barcode, barcode_type FROM items WHERE id = ? AND tenant_id = ?', [itemId, tenantId]);
  const rows = await q.query<any>(
    'SELECT barcode, barcode_type FROM product_barcodes WHERE tenant_id = ? AND product_id = ?',
    [tenantId, itemId],
  );
  const out = new Map<string, string>();
  const ownBarcode = String(item?.barcode ?? '').trim();
  if (ownBarcode) {
    out.set(ownBarcode, item?.barcodeType ?? item?.barcode_type ?? (ownBarcode.startsWith('20') && ownBarcode.length === 13 ? 'INTERNAL' : 'MANUFACTURER'));
  }
  for (const r of rows) {
    const bc = String(r.barcode ?? '').trim();
    if (bc && !out.has(bc)) out.set(bc, r.barcodeType ?? r.barcode_type ?? 'MANUFACTURER');
  }
  return [...out.entries()].map(([barcode, barcodeType]) => ({ barcode, barcodeType }));
}

/**
 * Finds the destination branch's own product record for a transferred item.
 * Matching order (within destination branch ONLY):
 * 1. Product code / SKU (case-insensitive)
 * 2. Product name (case-insensitive) + manufacturer/company (when stored)
 * Returns null when the destination branch does not yet have its own product row.
 */
async function findDestinationProduct(
  q: Queryable,
  tenantId: string,
  toBranchId: string,
  src: any,
): Promise<string | null> {
  if (!src) return null;
  if ((src.branchId ?? src.branch_id) === toBranchId) return src.id;

  const sku = String(src.sku ?? '').trim();
  const name = String(src.name ?? '').trim();
  const company = String(src.company ?? '').trim();

  if (sku) {
    const bySku = await q.one<{ id: string; active: boolean }>(
      `SELECT id, active FROM items
       WHERE tenant_id = ? AND branch_id = ? AND sku IS NOT NULL AND UPPER(TRIM(sku)) = UPPER(?::text)
       ORDER BY active DESC, created_at ASC
       LIMIT 1`,
      [tenantId, toBranchId, sku],
    );
    if (bySku?.id) {
      if (bySku.active === false) {
        await q.exec('UPDATE items SET active = true, deactivation_reason = NULL, updated_at = now() WHERE id = ? AND tenant_id = ?', [bySku.id, tenantId]);
      }
      return bySku.id;
    }
  }

  if (name) {
    const byName = company
      ? await q.one<{ id: string; active: boolean }>(
          `SELECT id, active FROM items
           WHERE tenant_id = ? AND branch_id = ?
             AND LOWER(TRIM(name)) = LOWER(?::text)
             AND LOWER(TRIM(COALESCE(company, ''))) = LOWER(?::text)
           ORDER BY active DESC, created_at ASC
           LIMIT 1`,
          [tenantId, toBranchId, name, company],
        )
      : await q.one<{ id: string; active: boolean }>(
          `SELECT id, active FROM items
           WHERE tenant_id = ? AND branch_id = ?
             AND LOWER(TRIM(name)) = LOWER(?::text)
           ORDER BY active DESC, created_at ASC
           LIMIT 1`,
          [tenantId, toBranchId, name],
        );
    if (byName?.id) {
      if (byName.active === false) {
        await q.exec('UPDATE items SET active = true, deactivation_reason = NULL, updated_at = now() WHERE id = ? AND tenant_id = ?', [byName.id, tenantId]);
      }
      return byName.id;
    }
  }

  return null;
}

type CategoryChainNode = { name: string; description: string | null };

async function resolveCategoryChain(
  q: Queryable,
  tenantId: string,
  src: any,
): Promise<CategoryChainNode[]> {
  const catId = src?.categoryId ?? src?.category_id ?? null;
  if (catId) {
    const chain: CategoryChainNode[] = [];
    const visited = new Set<string>();
    let currId: string | null = String(catId);
    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const row: { id: string; name: string; description: string | null; parent_id?: string | null; parentId?: string | null } | null | undefined = await q.one<any>(
        `SELECT id, name, description, parent_id FROM categories WHERE tenant_id = ? AND id = ? LIMIT 1`,
        [tenantId, currId],
      );
      if (!row) break;
      chain.unshift({
        name: String(row.name).trim(),
        description: row.description ?? null,
      });
      currId = (row.parentId ?? row.parent_id) ? String(row.parentId ?? row.parent_id) : null;
    }
    if (chain.length > 0) return chain;
  }
  const catText = String(src?.category ?? '').trim();
  if (catText) {
    return [{ name: catText, description: null }];
  }
  return [];
}

async function getMissingCategoriesForBranch(
  q: Queryable,
  tenantId: string,
  toBranchId: string,
  chain: CategoryChainNode[],
): Promise<{ name: string; parentName: string | null }[]> {
  const missing: { name: string; parentName: string | null }[] = [];
  let parentId: string | null = null;
  let parentBroken = false;

  for (let i = 0; i < chain.length; i++) {
    const node = chain[i];
    const parentName = i > 0 ? chain[i - 1].name : null;
    if (parentBroken) {
      missing.push({ name: node.name, parentName });
      continue;
    }
    const existing: { id: string } | null | undefined = await q.one<{ id: string }>(
      `SELECT id FROM categories
       WHERE tenant_id = ?
         AND COALESCE(branch_id, '') = ?
         AND parent_id IS NOT DISTINCT FROM ?
         AND LOWER(TRIM(name)) = LOWER(?::text)
       LIMIT 1`,
      [tenantId, toBranchId, parentId, node.name],
    );
    if (existing?.id) {
      parentId = existing.id;
    } else {
      parentBroken = true;
      missing.push({ name: node.name, parentName });
    }
  }
  return missing;
}

async function ensureDestinationCategory(
  q: Queryable,
  tenantId: string,
  toBranchId: string,
  chain: CategoryChainNode[],
  createdCategories: { id: string; name: string; parentName: string | null }[],
): Promise<{ destCategoryId: string | null; destCategoryName: string | null }> {
  if (chain.length === 0) return { destCategoryId: null, destCategoryName: null };

  let parentId: string | null = null;
  let lastName: string | null = null;

  for (let i = 0; i < chain.length; i++) {
    const node = chain[i];
    const parentName = i > 0 ? chain[i - 1].name : null;
    const existing: { id: string; name: string } | null | undefined = await q.one<{ id: string; name: string }>(
      `SELECT id, name FROM categories
       WHERE tenant_id = ?
         AND COALESCE(branch_id, '') = ?
         AND parent_id IS NOT DISTINCT FROM ?
         AND LOWER(TRIM(name)) = LOWER(?::text)
       LIMIT 1`,
      [tenantId, toBranchId, parentId, node.name],
    );
    if (existing?.id) {
      parentId = existing.id;
      lastName = existing.name;
    } else {
      const newCatId = newId('cat');
      await q.exec(
        `INSERT INTO categories (id, tenant_id, branch_id, parent_id, name, description, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, true, now())`,
        [newCatId, tenantId, toBranchId, parentId, node.name, node.description],
      );
      createdCategories.push({ id: newCatId, name: node.name, parentName });
      parentId = newCatId;
      lastName = node.name;
    }
  }

  return { destCategoryId: parentId, destCategoryName: lastName };
}

async function createDestinationProduct(
  q: Queryable,
  tenantId: string,
  toBranchId: string,
  src: any,
  destCategoryId: string | null,
  destCategoryName: string | null,
  prices: { costMinor: number; priceMinor: number; mrpMinor: number },
): Promise<string> {
  const newItemId = newId('itm');
  const rawBarcode = src.barcode ? String(src.barcode).trim() : null;
  // Avoid duplicating a barcode if the destination branch already uses it on another product.
  let barcodeToSet: string | null = rawBarcode || null;
  if (barcodeToSet) {
    const taken = await q.one(
      `SELECT id FROM items WHERE tenant_id = ? AND COALESCE(branch_id, '') = ? AND trim(barcode) = ? LIMIT 1`,
      [tenantId, toBranchId, barcodeToSet],
    );
    if (taken) barcodeToSet = null;
  }

  await q.exec(
    `INSERT INTO items (
       id, tenant_id, branch_id, name, sku, barcode, barcode_type, hsn, unit,
       category, category_id, price_minor, cost_minor, mrp_minor,
       tax_rate_bp, tax_inclusive, track_stock, track_batch, reorder_milli,
       company, composition, product_form, units_per_pack, loose_sale, loose_price_minor, pmbi_code,
       custom, active, deactivation_reason, created_at, updated_at
     ) VALUES (
       ?, ?, ?, ?, ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?,
       ?, ?, ?, ?, ?, ?, ?,
       ?::jsonb, true, NULL, now(), now()
     )`,
    [
      newItemId,
      tenantId,
      toBranchId,
      String(src.name).trim(),
      src.sku ? String(src.sku).trim() : null,
      barcodeToSet,
      src.barcodeType ?? src.barcode_type ?? 'MANUFACTURER',
      src.hsn ?? null,
      src.unit || 'pcs',
      destCategoryName ?? src.category ?? null,
      destCategoryId,
      prices.priceMinor,
      prices.costMinor,
      prices.mrpMinor,
      Number(src.taxRateBp ?? src.tax_rate_bp ?? 0),
      Boolean(src.taxInclusive ?? src.tax_inclusive ?? false),
      src.trackStock !== false && src.track_stock !== false,
      Boolean(src.trackBatch ?? src.track_batch ?? false),
      Number(src.reorderMilli ?? src.reorder_milli ?? 0),
      src.company ?? null,
      src.composition ?? null,
      src.productForm ?? src.product_form ?? null,
      Number(src.unitsPerPack ?? src.units_per_pack ?? 1) || 1,
      Boolean(src.looseSale ?? src.loose_sale ?? false),
      src.loosePriceMinor != null || src.loose_price_minor != null ? Number(src.loosePriceMinor ?? src.loose_price_minor) : null,
      src.pmbiCode ?? src.pmbi_code ?? null,
      JSON.stringify(src.custom && typeof src.custom === 'object' ? src.custom : {}),
    ],
  );
  return newItemId;
}

/**
 * A DATE column as YYYY-MM-DD. The driver reads a date as local midnight and the db layer turns it into a UTC
 * timestamp, so on a server running in Indian time 16 Dec arrives as "2026-12-15T18:30:00.000Z": read it back as local.
 */
function dateOnly(v: unknown): string {
  if (v == null || v === '') return '';
  const s = String(v);
  if (!(v instanceof Date) && /^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = v instanceof Date ? v : new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Rates of the batch that was sent, for the batch the receiving branch gets: from the batch record of the sending
 * branch (a purchase or stock upload), else from the product.
 */
async function sentBatch(q: Queryable, tenantId: string, itemId: string, batchNo: string | null, expiry: string | null) {
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const records = await q.query<any>(
    `SELECT * FROM stock_batches WHERE tenant_id = ? AND item_id = ? AND COALESCE(LOWER(TRIM(batch_no)), '') = COALESCE(LOWER(TRIM(?::text)), '')
     ORDER BY created_at DESC`,
    [tenantId, itemId, batchNo],
  );
  const rec = records.find((r) => sameBatch({ batchNo: r.batchNo ?? null, expiry: r.expiry ? parseExpiry(String(r.expiry)) : null }, batchNo, expiry)) ?? records[0];
  const item = await q.one<any>('SELECT units_per_pack, mrp_minor, cost_minor, price_minor, loose_price_minor, tax_rate_bp FROM items WHERE id = ? AND tenant_id = ?', [itemId, tenantId]);
  return {
    unitsPerPack: n(rec?.unitsPerPack) || n(item?.unitsPerPack) || 1,
    mrpMinor: n(rec?.mrpMinor) || n(item?.mrpMinor) || n(item?.priceMinor),
    costMinor: n(rec?.costMinor) || n(item?.costMinor),
    priceMinor: n(rec?.priceMinor) || n(item?.priceMinor),
    loosePriceMinor: rec?.loosePriceMinor != null ? n(rec.loosePriceMinor) : item?.loosePriceMinor != null ? n(item.loosePriceMinor) : null,
    gstBp: rec ? n(rec.gstBp) : n(item?.taxRateBp),
    billHasGst: rec ? rec.billHasGst !== false : true,
  };
}

/** Links every barcode of the source product to the destination's own product, skipping ones the branch already uses. */
async function linkSourceBarcodesToDestination(
  q: Queryable,
  tenantId: string,
  toBranchId: string,
  sourceItemId: string,
  destItemId: string,
): Promise<void> {
  for (const { barcode, barcodeType } of await getItemBarcodes(q, tenantId, sourceItemId)) {
    const taken = await q.one(
      'SELECT id FROM product_barcodes WHERE tenant_id = ? AND branch_id = ? AND barcode = ? LIMIT 1',
      [tenantId, toBranchId, barcode],
    );
    if (taken) continue;
    await q.exec(
      `INSERT INTO product_barcodes (id, tenant_id, branch_id, product_id, barcode, barcode_type, created_at)
       VALUES (?, ?, ?, ?, ?, ?, now())`,
      [newId('bc'), tenantId, toBranchId, destItemId, barcode, barcodeType === 'INTERNAL' ? 'INTERNAL' : 'MANUFACTURER'],
    );
  }
}

export function registerStockTransfers(r: Router) {
  // 1. Get filtered list of stock transfers
  r.get('/api/stock-transfers', requireUser, requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const role = ctx.user!.role;

    const fromBranch = (ctx.query.fromBranch ?? '').trim().toUpperCase();
    const toBranch = (ctx.query.toBranch ?? '').trim().toUpperCase();
    const branch = (
      (ctx.query.branch as string) ||
      (ctx.req?.headers?.['x-branch-id'] as string) ||
      ''
    ).trim().toUpperCase();
    const status = (ctx.query.status ?? 'all').trim().toLowerCase();
    const search = (ctx.query.search ?? '').trim().toLowerCase();
    const fromDate = (ctx.query.from ?? '').trim();
    const toDate = (ctx.query.to ?? '').trim();
    const page = Math.max(1, V.int(ctx.query.page ?? 1, 'Page', { min: 1 }));
    const limit = Math.min(100, Math.max(1, V.int(ctx.query.limit ?? 10, 'Limit', { min: 1, max: 100 })));
    const offset = (page - 1) * limit;

    let whereSql = `WHERE st.tenant_id = ?`;
    const params: unknown[] = [tenantId];

    // Branch scoping: operates strictly based on currently selected/logged-in branch
    const activeBranch = await getActiveOperatingBranch(ctx.db, ctx);
    if (activeBranch) {
      whereSql += ` AND (st.from_branch = ? OR st.from_branch = ? OR st.to_branch = ? OR st.to_branch = ?)`;
      params.push(activeBranch.code, activeBranch.id, activeBranch.code, activeBranch.id);
    }
    if (fromBranch && fromBranch !== 'ALL') {
      const fbFilter = await resolveBranch(ctx.db, tenantId, fromBranch);
      if (fbFilter) {
        whereSql += ` AND (st.from_branch = ? OR st.from_branch = ?)`;
        params.push(fbFilter.code, fbFilter.id);
      } else {
        whereSql += ` AND st.from_branch = ?`;
        params.push(fromBranch);
      }
    }
    if (toBranch && toBranch !== 'ALL') {
      const tbFilter = await resolveBranch(ctx.db, tenantId, toBranch);
      if (tbFilter) {
        whereSql += ` AND (st.to_branch = ? OR st.to_branch = ?)`;
        params.push(tbFilter.code, tbFilter.id);
      } else {
        whereSql += ` AND st.to_branch = ?`;
        params.push(toBranch);
      }
    }
    // Counts for the cards above the list: what this branch has to receive, what it sent that is on the way.
    const mine = activeBranch ? [activeBranch.code, activeBranch.id] : null;
    const inMine = (col: string) => (mine ? `st.${col} IN (?, ?)` : 'TRUE');
    const summaryRow = await ctx.db.one<any>(
      `SELECT
         COUNT(*) FILTER (WHERE st.status = 'in_transit' AND ${inMine('to_branch')})::int AS to_receive,
         COUNT(*) FILTER (WHERE st.status = 'in_transit' AND ${inMine('from_branch')})::int AS on_the_way,
         COUNT(*) FILTER (WHERE st.status = 'draft' AND ${inMine('from_branch')})::int AS drafts,
         COUNT(*) FILTER (WHERE st.status IN ('completed', 'received', 'partially_received') AND st.transfer_date >= date_trunc('month', CURRENT_DATE))::int AS done_this_month
       FROM stock_transfers st
       WHERE st.tenant_id = ?${mine ? ' AND (st.from_branch IN (?, ?) OR st.to_branch IN (?, ?))' : ''}`,
      mine ? [...mine, ...mine, ...mine, tenantId, ...mine, ...mine] : [tenantId],
    );
    const summary = {
      toReceive: Number(summaryRow?.toReceive ?? summaryRow?.to_receive ?? 0),
      onTheWay: Number(summaryRow?.onTheWay ?? summaryRow?.on_the_way ?? 0),
      drafts: Number(summaryRow?.drafts ?? 0),
      doneThisMonth: Number(summaryRow?.doneThisMonth ?? summaryRow?.done_this_month ?? 0),
    };

    const direction = String(ctx.query.direction ?? '').trim().toLowerCase();
    if (mine && direction === 'incoming') {
      whereSql += ` AND st.to_branch IN (?, ?)`;
      params.push(...mine);
    } else if (mine && direction === 'outgoing') {
      whereSql += ` AND st.from_branch IN (?, ?)`;
      params.push(...mine);
    }
    if (status && status !== 'all') {
      if (status === 'done') {
        whereSql += ` AND st.status IN ('completed', 'received', 'partially_received')`;
      } else {
        whereSql += ` AND st.status = ?`;
        params.push(status);
      }
    }
    if (search) {
      whereSql += ` AND (lower(st.transfer_number) LIKE ? OR lower(COALESCE(st.notes, '')) LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`);
    }
    if (fromDate) {
      whereSql += ` AND st.transfer_date >= ?`;
      params.push(fromDate);
    }
    if (toDate) {
      whereSql += ` AND st.transfer_date <= ?`;
      params.push(toDate);
    }

    const countRow = await ctx.db.one<{ total: number }>(
      `SELECT COUNT(*)::int AS total
       FROM stock_transfers st
       ${whereSql}`,
      params,
    );
    const total = Number(countRow?.total ?? 0);

    const rows = await ctx.db.query<any>(
      `SELECT 
        st.id,
        st.tenant_id,
        st.transfer_number,
        st.from_branch,
        fb.name AS from_branch_name,
        st.to_branch,
        tb.name AS to_branch_name,
        st.status,
        st.transfer_date,
        st.requested_by,
        u_req.name AS requested_by_name,
        st.approved_by,
        u_app.name AS approved_by_name,
        st.approved_at,
        st.dispatched_by,
        u_disp.name AS dispatched_by_name,
        st.dispatched_at,
        st.received_by,
        u_rec.name AS received_by_name,
        st.received_at,
        st.notes,
        st.created_at,
        st.updated_at,
        COALESCE((SELECT COUNT(*)::int FROM stock_transfer_lines stl WHERE stl.transfer_id = st.id), 0) AS items_count,
        COALESCE((SELECT COUNT(DISTINCT stl.item_id)::int FROM stock_transfer_lines stl WHERE stl.transfer_id = st.id), 0) AS products_count,
        COALESCE((SELECT SUM(stl.qty_milli) FROM stock_transfer_lines stl WHERE stl.transfer_id = st.id), 0)::bigint AS total_qty_milli,
        COALESCE((SELECT SUM(stl.received_qty_milli) FROM stock_transfer_lines stl WHERE stl.transfer_id = st.id), 0)::bigint AS total_received_milli
       FROM stock_transfers st
       LEFT JOIN branches fb ON fb.tenant_id = st.tenant_id AND (fb.code = st.from_branch OR fb.id = st.from_branch)
       LEFT JOIN branches tb ON tb.tenant_id = st.tenant_id AND (tb.code = st.to_branch OR tb.id = st.to_branch)
       LEFT JOIN users u_req ON u_req.id = st.requested_by
       LEFT JOIN users u_app ON u_app.id = st.approved_by
       LEFT JOIN users u_disp ON u_disp.id = st.dispatched_by
       LEFT JOIN users u_rec ON u_rec.id = st.received_by
       ${whereSql}
       ORDER BY st.created_at DESC, st.transfer_number DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );

    const transfers: StockTransfer[] = rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId ?? r.tenant_id,
      transferNumber: r.transferNumber ?? r.transfer_number,
      fromBranch: r.fromBranch ?? r.from_branch,
      fromBranchName: r.fromBranchName ?? r.from_branch_name ?? r.fromBranch ?? r.from_branch,
      toBranch: r.toBranch ?? r.to_branch,
      toBranchName: r.toBranchName ?? r.to_branch_name ?? r.toBranch ?? r.to_branch,
      status: (r.status as StockTransferStatus),
      transferDate: dateOnly(r.transferDate ?? r.transfer_date),
      requestedBy: r.requestedBy ?? r.requested_by,
      requestedByName: r.requestedByName ?? r.requested_by_name ?? 'Staff User',
      approvedBy: r.approvedBy ?? r.approved_by,
      approvedByName: r.approvedByName ?? r.approved_by_name,
      approvedAt: r.approvedAt ?? r.approved_at,
      dispatchedBy: r.dispatchedBy ?? r.dispatched_by,
      dispatchedByName: r.dispatchedByName ?? r.dispatched_by_name,
      dispatchedAt: r.dispatchedAt ?? r.dispatched_at,
      receivedBy: r.receivedBy ?? r.received_by,
      receivedByName: r.receivedByName ?? r.received_by_name,
      receivedAt: r.receivedAt ?? r.received_at,
      notes: r.notes || null,
      itemsCount: Number(r.itemsCount ?? r.items_count ?? 0),
      productsCount: Number(r.productsCount ?? r.products_count ?? 0),
      totalQtyMilli: Number(r.totalQtyMilli ?? r.total_qty_milli ?? 0),
      totalReceivedMilli: Number(r.totalReceivedMilli ?? r.total_received_milli ?? 0),
      createdAt: r.createdAt ?? r.created_at,
      updatedAt: r.updatedAt ?? r.updated_at,
    }));

    return {
      transfers,
      summary,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  });

  // 2. Next Transfer Number Preview
  r.get('/api/stock-transfers/next-number', requireUser, requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const primaryBranch = await ctx.db.one<{ id: string }>(
      `SELECT id FROM branches WHERE tenant_id = ? ORDER BY code = 'MAIN' DESC, created_at ASC LIMIT 1`,
      [tenantId],
    );
    const trfBranchId = primaryBranch?.id;
    let nextNo = 1;
    if (trfBranchId) {
      const series = await ctx.db.one<{ next_no: number }>(
        `SELECT next_no FROM number_series WHERE tenant_id = ? AND branch_id = ? AND series = 'TRF'`,
        [tenantId, trfBranchId],
      );
      nextNo = Number(series?.next_no ?? 1);
    } else {
      const series = await ctx.db.one<{ next_no: number }>(
        `SELECT next_no FROM number_series WHERE tenant_id = ? AND series = 'TRF' ORDER BY next_no DESC LIMIT 1`,
        [tenantId],
      );
      nextNo = Number(series?.next_no ?? 1);
    }

    const maxRow = await ctx.db.one<any>(
      `SELECT transfer_number FROM stock_transfers WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1`,
      [tenantId],
    );
    if (maxRow) {
      const match = (maxRow?.transferNumber ?? maxRow?.transfer_number ?? '').match(/TRF-(\d+)/);
      if (match) {
        nextNo = Math.max(nextNo, parseInt(match[1], 10) + 1);
      }
    }

    return {
      nextTransferNumber: `TRF-${String(nextNo).padStart(4, '0')}`,
    };
  });

  // 3. Available stock per item for a specific branch (consolidated by unique product)
  r.get('/api/stock-transfers/branch-stock', requireUser, requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const branchParam = ((ctx.query.branch as string) ?? 'MAIN').trim();
    const q = (ctx.query.q ?? '').trim().toLowerCase();
    const categoryParam = ((ctx.query.category as string) ?? '').trim();
    const limit = Math.min(200, Math.max(1, V.int(ctx.query.limit ?? 100, 'Limit', { min: 1, max: 200 })));
    const availableOnly = ctx.query.availableOnly === 'true' || ctx.query.availableOnly === '1';

    const fb = await resolveBranch(ctx.db, tenantId, branchParam);
    if (!fb) {
      return {
        branch: branchParam,
        items: [],
      };
    }

    let querySql = `
      WITH branch_item_stock AS (
        SELECT 
          i.id,
          i.tenant_id,
          i.name,
          i.sku,
          i.barcode,
          i.unit,
          i.category,
          i.cost_minor,
          i.price_minor,
          i.track_batch,
          i.branch_id,
          i.created_at,
          COALESCE((
            SELECT SUM(sm.qty_milli)
            FROM stock_moves sm
            WHERE sm.item_id = i.id 
              AND sm.tenant_id = i.tenant_id 
              AND (
                sm.branch_id = ? 
                OR (sm.branch_id IS NULL AND (UPPER(sm.location) = UPPER(?) OR UPPER(sm.location) = UPPER(?)))
              )
          ), 0)::bigint AS stock_milli
        FROM items i
        WHERE i.tenant_id = ? 
          AND i.active = true 
          AND i.track_stock = true
          AND (
            i.branch_id = ?
            OR EXISTS (
              SELECT 1 
              FROM stock_moves sm2 
              WHERE sm2.tenant_id = i.tenant_id 
                AND sm2.item_id = i.id 
                AND (
                  sm2.branch_id = ? 
                  OR (sm2.branch_id IS NULL AND (UPPER(sm2.location) = UPPER(?) OR UPPER(sm2.location) = UPPER(?)))
                )
            )
          )
      ),
      consolidated AS (
        SELECT 
          (ARRAY_AGG(id ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS id,
          (ARRAY_AGG(name ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS name,
          (ARRAY_AGG(sku ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS sku,
          (ARRAY_AGG(barcode ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS barcode,
          (ARRAY_AGG(unit ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS unit,
          (ARRAY_AGG(category ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS category,
          (ARRAY_AGG(cost_minor ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS cost_minor,
          (ARRAY_AGG(price_minor ORDER BY (branch_id = ?) DESC, stock_milli DESC, created_at ASC))[1] AS price_minor,
          BOOL_OR(track_batch) AS track_batch,
          SUM(stock_milli) AS available_stock_milli,
          ARRAY_AGG(id) AS all_item_ids
        FROM branch_item_stock
        GROUP BY 
          COALESCE(NULLIF(UPPER(TRIM(sku)), ''), NULLIF(TRIM(barcode), ''), NULLIF(LOWER(TRIM(name)), ''))
      )
      SELECT * FROM consolidated
      WHERE 1=1
    `;
    const params: unknown[] = [
      fb.id, fb.code, fb.id,
      tenantId,
      fb.id,
      fb.id, fb.code, fb.id,
      fb.id, fb.id, fb.id, fb.id, fb.id, fb.id, fb.id, fb.id,
    ];

    if (q) {
      querySql += ` AND (
        LOWER(name) LIKE ? 
        OR LOWER(COALESCE(sku, '')) LIKE ? 
        OR LOWER(COALESCE(barcode, '')) LIKE ?
        OR LOWER(COALESCE(category, '')) LIKE ?
        OR EXISTS (
          SELECT 1 FROM items ic
          WHERE ic.tenant_id = ? AND ic.id = ANY(all_item_ids)
            AND (LOWER(COALESCE(ic.composition, '')) LIKE ? OR LOWER(COALESCE(ic.company, '')) LIKE ?)
        )
        OR EXISTS (
          SELECT 1 
          FROM product_barcodes pb 
          WHERE pb.tenant_id = ? 
            AND pb.product_id = ANY(all_item_ids)
            AND LOWER(pb.barcode) LIKE ?
        )
      )`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, tenantId, `%${q}%`, `%${q}%`, tenantId, `%${q}%`);
    }

    if (categoryParam && categoryParam.toUpperCase() !== 'ALL') {
      querySql += ` AND LOWER(category) = LOWER(?)`;
      params.push(categoryParam);
    }

    if (availableOnly) {
      querySql += ` AND available_stock_milli > 0`;
    }

    querySql += ` ORDER BY name ASC LIMIT ?`;
    params.push(limit);

    const rows = await ctx.db.query<any>(querySql, params);

    // Medicine details and batches: what can be sent is the stock of batches that have not expired.
    const idsOf = (r: any): string[] => r.allItemIds ?? r.all_item_ids ?? [r.id];
    const allIds = rows.flatMap(idsOf);
    const [batchMap, extras] = await Promise.all([
      batchesAt(ctx.db, tenantId, fb, allIds),
      allIds.length
        ? ctx.db.query<any>(
          `SELECT i.id, i.company, i.composition, i.product_form, i.units_per_pack, i.mrp_minor, i.loose_sale, c.name AS category_name
           FROM items i LEFT JOIN categories c ON c.id = i.category_id AND c.tenant_id = i.tenant_id
           WHERE i.tenant_id = ? AND i.id = ANY(?)`,
          [tenantId, allIds],
        )
        : Promise.resolve([] as any[]),
    ]);
    const extraOf = new Map(extras.map((e) => [e.id as string, e]));

    return {
      branch: fb.code,
      items: rows.map((r) => {
        const x = extraOf.get(r.id) ?? {};
        const batches = idsOf(r).flatMap((id) => batchMap.get(id) ?? []).filter((b) => b.remainingMilli > 0)
          .sort((a, b) => Number(a.expired) - Number(b.expired) || (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999'));
        const usable = batches.filter((b) => !b.expired).reduce((s, b) => s + b.remainingMilli, 0);
        const expired = batches.filter((b) => b.expired).reduce((s, b) => s + b.remainingMilli, 0);
        const unitsPerPack = Number(x.unitsPerPack ?? x.units_per_pack ?? 0) || batches.find((b) => b.unitsPerPack)?.unitsPerPack || 1;
        return {
          id: r.id,
          name: r.name,
          sku: r.sku || null,
          barcode: r.barcode || null,
          unit: r.unit || 'pcs',
          category: x.categoryName ?? x.category_name ?? r.category ?? 'General',
          company: x.company ?? null,
          composition: x.composition ?? null,
          productForm: x.productForm ?? x.product_form ?? null,
          unitsPerPack,
          looseSale: Boolean(x.looseSale ?? x.loose_sale),
          mrpMinor: Number(x.mrpMinor ?? x.mrp_minor ?? 0) || batches[0]?.mrpMinor || Number(r.priceMinor ?? r.price_minor ?? 0),
          costMinor: Number(r.costMinor ?? r.cost_minor ?? 0),
          priceMinor: Number(r.priceMinor ?? r.price_minor ?? 0),
          trackBatch: Boolean(r.trackBatch ?? r.track_batch),
          availableStockMilli: Number(r.availableStockMilli ?? r.available_stock_milli ?? 0),
          availableStockUnits: Number(r.availableStockMilli ?? r.available_stock_milli ?? 0) / 1000,
          transferableMilli: usable,
          expiredMilli: expired,
          batches: batches.map((b) => ({
            batchNo: b.batchNo, expiry: b.expiry, expired: b.expired, remainingMilli: b.remainingMilli,
            mrpMinor: b.mrpMinor, costMinor: b.costMinor, unitsPerPack: b.unitsPerPack ?? unitsPerPack,
          })),
          allItemIds: idsOf(r),
        };
      }),
    };
  });

  // 4. Get single stock transfer details, lines, and stock movement records
  r.get('/api/stock-transfers/:id', requireUser, requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const transferId = ctx.params.id;

    const row = await ctx.db.one<any>(
      `SELECT 
        st.id,
        st.tenant_id,
        st.transfer_number,
        st.from_branch,
        fb.name AS from_branch_name,
        st.to_branch,
        tb.name AS to_branch_name,
        st.status,
        st.transfer_date,
        st.requested_by,
        u_req.name AS requested_by_name,
        st.approved_by,
        u_app.name AS approved_by_name,
        st.approved_at,
        st.dispatched_by,
        u_disp.name AS dispatched_by_name,
        st.dispatched_at,
        st.received_by,
        u_rec.name AS received_by_name,
        st.received_at,
        st.notes,
        st.created_at,
        st.updated_at
       FROM stock_transfers st
       LEFT JOIN branches fb ON fb.tenant_id = st.tenant_id AND (fb.code = st.from_branch OR fb.id = st.from_branch)
       LEFT JOIN branches tb ON tb.tenant_id = st.tenant_id AND (tb.code = st.to_branch OR tb.id = st.to_branch)
       LEFT JOIN users u_req ON u_req.id = st.requested_by
       LEFT JOIN users u_app ON u_app.id = st.approved_by
       LEFT JOIN users u_disp ON u_disp.id = st.dispatched_by
       LEFT JOIN users u_rec ON u_rec.id = st.received_by
       WHERE st.tenant_id = ? AND st.id = ?`,
      [tenantId, transferId],
    );

    if (!row) throw notFound('Stock transfer not found');

    const fromBranch = row.fromBranch ?? row.from_branch;
    const toBranch = row.toBranch ?? row.to_branch;
    const transferNumber = row.transferNumber ?? row.transfer_number;

    const fb = await resolveBranch(ctx.db, tenantId, fromBranch);
    const fbId = fb?.id || fromBranch;
    const fbCode = fb?.code || fromBranch;

    const tb = await resolveBranch(ctx.db, tenantId, toBranch);

    // Fetch lines
    const lineRows = await ctx.db.query<any>(
      `SELECT 
        stl.id,
        stl.transfer_id,
        stl.item_id,
        stl.dest_product_id,
        dest.name AS dest_product_name,
        dest.sku AS dest_product_sku,
        i.name AS item_name,
        i.sku AS item_sku,
        i.barcode AS item_barcode,
        stl.qty_milli,
        stl.received_qty_milli,
        stl.discrepancy_milli,
        stl.discrepancy_reason,
        stl.unit,
        stl.batch_no,
        stl.expiry,
        COALESCE(cat.name, i.category) AS category,
        i.company,
        i.units_per_pack,
        COALESCE(NULLIF(i.mrp_minor, 0), i.price_minor) AS mrp_minor,
        i.price_minor,
        i.cost_minor,
        COALESCE((
          SELECT SUM(sm.qty_milli)
          FROM stock_moves sm
          JOIN items i_match ON i_match.id = sm.item_id AND i_match.tenant_id = sm.tenant_id
          WHERE sm.tenant_id = stl.tenant_id 
            AND (
              i_match.id = stl.item_id
              OR (i_match.sku IS NOT NULL AND i_match.sku != '' AND UPPER(TRIM(i_match.sku)) = UPPER(TRIM(i.sku)))
              OR (i_match.barcode IS NOT NULL AND i_match.barcode != '' AND TRIM(i_match.barcode) = TRIM(i.barcode))
              OR (LOWER(TRIM(i_match.name)) = LOWER(TRIM(i.name)))
            )
            AND (
              sm.branch_id = ?
              OR (sm.branch_id IS NULL AND (UPPER(sm.location) = UPPER(?) OR UPPER(sm.location) = UPPER(?)))
            )
        ), 0)::bigint AS available_stock_milli
       FROM stock_transfer_lines stl
       JOIN items i ON i.id = stl.item_id AND i.tenant_id = stl.tenant_id
       LEFT JOIN items dest ON dest.id = stl.dest_product_id AND dest.tenant_id = stl.tenant_id
       LEFT JOIN categories cat ON cat.id = i.category_id AND cat.tenant_id = i.tenant_id
       WHERE stl.tenant_id = ? AND stl.transfer_id = ?
       ORDER BY stl.created_at ASC`,
      [fbId, fbCode, fbId, tenantId, transferId],
    );

    const lines: StockTransferLine[] = lineRows.map((l) => ({
      id: l.id,
      transferId: l.transferId ?? l.transfer_id,
      itemId: l.itemId ?? l.item_id,
      itemName: l.itemName ?? l.item_name,
      itemSku: l.itemSku ?? l.item_sku,
      itemBarcode: l.itemBarcode ?? l.item_barcode,
      qtyMilli: Number(l.qtyMilli ?? l.qty_milli ?? 0),
      receivedQtyMilli: Number(l.receivedQtyMilli ?? l.received_qty_milli ?? 0),
      discrepancyMilli: Number(l.discrepancyMilli ?? l.discrepancy_milli ?? 0),
      discrepancyReason: l.discrepancyReason ?? l.discrepancy_reason ?? null,
      unit: l.unit || 'pcs',
      batchNo: l.batchNo ?? l.batch_no ?? null,
      expiry: l.expiry ?? null,
      availableStockMilli: Number(l.availableStockMilli ?? l.available_stock_milli ?? 0),
      category: l.category ?? null,
      company: l.company ?? null,
      unitsPerPack: Number(l.unitsPerPack ?? l.units_per_pack ?? 0) || 1,
      mrpMinor: Number(l.mrpMinor ?? l.mrp_minor ?? 0),
      priceMinor: Number(l.priceMinor ?? l.price_minor ?? 0),
      costMinor: Number(l.costMinor ?? l.cost_minor ?? 0),
      destProductId: l.destProductId ?? l.dest_product_id ?? null,
      destProductName: l.destProductName ?? l.dest_product_name ?? null,
      destProductSku: l.destProductSku ?? l.dest_product_sku ?? null,
    }));
    // A line of one batch shows that batch's MRP and cost (a batch can differ from the product's current MRP).
    for (const line of lines) {
      if (!line.batchNo && !line.expiry) continue;
      const sent = await sentBatch(ctx.db, tenantId, line.itemId, line.batchNo ?? null, line.expiry ?? null);
      if (sent.mrpMinor) line.mrpMinor = sent.mrpMinor;
      if (sent.costMinor) line.costMinor = sent.costMinor;
      if (sent.unitsPerPack) line.unitsPerPack = sent.unitsPerPack;
    }

    // Stock movements of both branches: the dispatch out, and what was received (booked on the received batch).
    const moves = await ctx.db.query<any>(
      `SELECT
        sm.id, sm.seq, sm.branch_id, sm.item_id, sm.location, sm.qty_milli, sm.kind,
        sm.ref_type, sm.ref_id, sm.ref_line_id, sm.batch_no, sm.expiry,
        sm.reason, sm.notes, sm.created_at,
        i.name AS item_name, i.sku AS item_sku, i.barcode AS item_barcode, i.unit AS item_unit
       FROM stock_moves sm
       JOIN items i ON i.id = sm.item_id AND i.tenant_id = sm.tenant_id
       WHERE sm.tenant_id = ? AND (
         (sm.ref_type IN ('stock_transfer', 'stock_transfer_reversal') AND sm.ref_id = ?)
         OR (sm.kind = 'transfer' AND sm.ref_type = 'stock_batch' AND sm.ref_line_id = ANY(?))
       )
       ORDER BY sm.seq ASC`,
      [tenantId, transferId, lines.map((l) => l.id)],
    );

    const sourceMoves: StockMove[] = [];
    const destinationMoves: StockMove[] = [];

    for (const m of moves) {
      const formatted: StockMove = {
        id: m.id,
        seq: Number(m.seq),
        itemId: m.itemId ?? m.item_id,
        itemName: m.itemName ?? m.item_name,
        sku: m.sku ?? m.item_sku,
        barcode: m.barcode ?? m.item_barcode,
        unit: m.unit ?? m.item_unit ?? 'pcs',
        location: m.location,
        qtyMilli: Number(m.qtyMilli ?? m.qty_milli),
        kind: m.kind,
        refType: m.refType ?? m.ref_type,
        refId: m.refId ?? m.ref_id,
        refLineId: m.refLineId ?? m.ref_line_id,
        refNumber: transferNumber,
        batchNo: m.batchNo ?? m.batch_no,
        expiry: m.expiry,
        reason: m.reason,
        notes: m.notes,
        createdAt: m.createdAt ?? m.created_at,
      };

      const mBranchId = m.branchId ?? m.branch_id;
      const isSource =
        (fb && (mBranchId === fb.id || m.location === fb.code || m.location === fb.id)) ||
        m.location === fromBranch ||
        Number(m.qtyMilli ?? m.qty_milli) < 0;

      if (isSource) {
        sourceMoves.push(formatted);
      } else {
        destinationMoves.push(formatted);
      }
    }

    // Activity log from audit_log
    const activityLog = await ctx.db.query<any>(
      `SELECT al.id, al.action, al.user_name, al.created_at, al.detail
       FROM audit_log al
       WHERE al.tenant_id = ? AND al.entity = 'stock_transfer' AND al.entity_id = ?
       ORDER BY al.created_at ASC`,
      [tenantId, transferId],
    );

    const transfer: StockTransfer = {
      id: row.id,
      tenantId: row.tenantId ?? row.tenant_id,
      transferNumber: row.transferNumber ?? row.transfer_number,
      fromBranch: row.fromBranch ?? row.from_branch,
      fromBranchName: row.fromBranchName ?? row.from_branch_name ?? row.fromBranch ?? row.from_branch,
      toBranch: row.toBranch ?? row.to_branch,
      toBranchName: row.toBranchName ?? row.to_branch_name ?? row.toBranch ?? row.to_branch,
      status: (row.status as StockTransferStatus),
      transferDate: dateOnly(row.transferDate ?? row.transfer_date),
      requestedBy: row.requestedBy ?? row.requested_by,
      requestedByName: row.requestedByName ?? row.requested_by_name ?? 'Staff User',
      approvedBy: row.approvedBy ?? row.approved_by,
      approvedByName: row.approvedByName ?? row.approved_by_name,
      approvedAt: row.approvedAt ?? row.approved_at,
      dispatchedBy: row.dispatchedBy ?? row.dispatched_by,
      dispatchedByName: row.dispatchedByName ?? row.dispatched_by_name,
      dispatchedAt: row.dispatchedAt ?? row.dispatched_at,
      receivedBy: row.receivedBy ?? row.received_by,
      receivedByName: row.receivedByName ?? row.received_by_name,
      receivedAt: row.receivedAt ?? row.received_at,
      notes: row.notes || null,
      itemsCount: lines.length,
      lines,
      stockMoves: {
        source: sourceMoves,
        destination: destinationMoves,
      },
      createdAt: row.createdAt ?? row.created_at,
      updatedAt: row.updatedAt ?? row.updated_at,
    };

    return {
      transfer,
      lines,
      stockMoves: {
        source: sourceMoves,
        destination: destinationMoves,
      },
      activityLog,
    };
  });

  // 5. Create a new Stock Transfer
  r.post('/api/stock-transfers', requirePerm('stock.transfer'), requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const body = ctx.body ?? {};

    const fromBranchParam = V.str(body.fromBranch, 'Source Branch (From Branch)', { min: 1 }).trim();
    const toBranchParam = V.str(body.toBranch, 'Destination Branch (To Branch)', { min: 1 }).trim();
    const notes = typeof body.notes === 'string' ? body.notes.trim() : null;
    const transferDate = (body.transferDate ? String(body.transferDate).split('T')[0] : new Date().toISOString().split('T')[0]);
    const rawLines = Array.isArray(body.lines) ? body.lines : [];

    const fb = await resolveBranch(ctx.db, tenantId, fromBranchParam);
    if (!fb) {
      throw bad(`Source branch "${fromBranchParam}" does not exist in your store.`);
    }
    const tb = await resolveBranch(ctx.db, tenantId, toBranchParam);
    if (!tb) {
      throw bad(`Destination branch "${toBranchParam}" does not exist in your store.`);
    }
    if (fb.id === tb.id) {
      throw bad('Source branch and Destination branch cannot be the same. Please select different branches.');
    }

    if (rawLines.length === 0) {
      throw bad('Please add at least one product to the stock transfer.');
    }

    // Role & branch verification: Source branch must match active operating branch
    const isSuper = (ctx.user?.role as string) === 'owner' || (ctx.user?.role as string) === 'admin' || String(ctx.user?.role).toUpperCase() === 'SUPER_ADMIN';
    const activeBranch = await getActiveOperatingBranch(ctx.db, ctx);
    if (!isSuper) {
      if (activeBranch && fb.id !== activeBranch.id && fb.code !== activeBranch.code) {
        throw forbidden(`You do not have permission to transfer stock out of branch ${fb.name} (${fb.code}). You are assigned to ${activeBranch.name}.`);
      }
    } else {
      if (ctx.req?.headers?.['x-branch-id'] || ctx.query?.branch) {
        if (activeBranch && fb.id !== activeBranch.id && fb.code !== activeBranch.code) {
          throw forbidden(`Transfer must be created from your active branch (${activeBranch.name}).`);
        }
      }
    }

    // Execute creation in a transaction
    return await ctx.db.tx(async (q: Queryable) => {
      // 1. Atomically generate sequence transfer number: TRF-0001
      const fromBranchId = fb.id;
      const fromBranchCode = fb.code;
      const toBranchId = tb.id;
      const toBranchCode = tb.code;

      const primaryBranch = await q.one<{ id: string }>(
        `SELECT id FROM branches WHERE tenant_id = ? ORDER BY code = 'MAIN' DESC, created_at ASC LIMIT 1`,
        [tenantId],
      );
      const trfBranchId = primaryBranch?.id || fromBranchId;

      const seriesRow = await q.one<{ assignedNo?: number; assigned_no?: number }>(
        `INSERT INTO number_series (tenant_id, branch_id, series, next_no)
         VALUES (?, ?, 'TRF', 2)
         ON CONFLICT (tenant_id, branch_id, series) DO UPDATE SET next_no = number_series.next_no + 1
         RETURNING (next_no - 1) AS assigned_no`,
        [tenantId, trfBranchId],
      );
      let seqNo = Number(seriesRow?.assignedNo ?? seriesRow?.assigned_no ?? 1);
      let transferNumber = `TRF-${String(seqNo).padStart(4, '0')}`;

      // Prevent duplicate transfer_number collision across the tenant
      const existingTrf = await q.one(
        `SELECT id FROM stock_transfers WHERE tenant_id = ? AND transfer_number = ?`,
        [tenantId, transferNumber],
      );
      if (existingTrf) {
        const maxRow = await q.one<any>(
          `SELECT transfer_number FROM stock_transfers WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1`,
          [tenantId],
        );
        const match = (maxRow?.transferNumber ?? maxRow?.transfer_number ?? '').match(/TRF-(\d+)/);
        const nextNum = match ? parseInt(match[1], 10) + 1 : seqNo + 1;
        transferNumber = `TRF-${String(nextNum).padStart(4, '0')}`;
        await q.exec(
          `INSERT INTO number_series (tenant_id, branch_id, series, next_no)
           VALUES (?, ?, 'TRF', ?)
           ON CONFLICT (tenant_id, branch_id, series) DO UPDATE SET next_no = GREATEST(number_series.next_no, ?)`,
          [tenantId, trfBranchId, nextNum + 1, nextNum + 1],
        );
      }

      // 2. Insert stock_transfers header
      const transferId = newId('trf');
      await q.exec(
        `INSERT INTO stock_transfers (
          id, tenant_id, transfer_number, from_branch, to_branch, status, transfer_date, requested_by, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, now(), now())`,
        [transferId, tenantId, transferNumber, fromBranchCode, toBranchCode, transferDate, ctx.user!.id, notes],
      );

      // 3. Validate products & available stock, then insert stock_transfer_lines
      const seenItems = new Set<string>();
      const seenBatches = new Set<string>();
      for (const item of rawLines) {
        const itemId = V.str(item.itemId ?? item.id, 'Product ID');

        // qtyMilli: thousandths of a pack, exact for loose tablets (3 of a strip of 15 = 200).
        const rawQty = item.qtyMilli != null ? Number(item.qtyMilli) / 1000 : (item.qty ?? item.quantity ?? 0);
        const qty = typeof rawQty === 'number' ? rawQty : Number(rawQty);
        if (!Number.isFinite(qty) || qty <= 0) {
          throw bad('Quantity must be greater than zero.', 'VALIDATION', { field: 'quantity' });
        }
        const qtyMilli = Math.round(qty * 1000);

        // Verify item exists and belongs to or has inventory in source branch
        const itemRow = await q.one<any>(
          `SELECT id, name, unit, sku, barcode, track_stock, track_batch, branch_id FROM items WHERE tenant_id = ? AND id = ? AND active = true`,
          [tenantId, itemId],
        );
        if (!itemRow) {
          throw bad(`Product with ID ${itemId} was not found or is inactive.`);
        }

        const productKey = itemRow.sku ? `sku:${String(itemRow.sku).trim().toUpperCase()}` : (itemRow.barcode ? `bc:${String(itemRow.barcode).trim()}` : `name:${String(itemRow.name).trim().toLowerCase()}`);
        // The same medicine may come twice only as different batches.
        const rowBatch = item.batchNo ? `|${String(item.batchNo).trim().toLowerCase()}|${item.expiry ? parseExpiry(String(item.expiry)) ?? item.expiry : ''}` : '';
        if (seenItems.has(itemId + rowBatch) || seenItems.has(productKey + rowBatch) || (!rowBatch && seenItems.has(`any:${productKey}`)) || (rowBatch && seenItems.has(`all:${productKey}`))) {
          throw bad(`Duplicate product "${itemRow.name}" in transfer list. Please consolidate quantities into one row.`);
        }
        seenItems.add(itemId + rowBatch);
        seenItems.add(productKey + rowBatch);
        seenItems.add(rowBatch ? `any:${productKey}` : `all:${productKey}`);

        // Find all matching item IDs belonging to this product
        const matchingItems = await q.query<{ id: string }>(
          `SELECT id FROM items
           WHERE tenant_id = ? AND active = true AND (
             id = ?
             OR (sku IS NOT NULL AND sku != '' AND UPPER(TRIM(sku)) = UPPER(TRIM(?)))
             OR (barcode IS NOT NULL AND barcode != '' AND TRIM(barcode) = TRIM(?))
             OR (LOWER(TRIM(name)) = LOWER(TRIM(?)))
           )`,
          [tenantId, itemId, itemRow.sku || '', itemRow.barcode || '', itemRow.name],
        );
        const matchingIds = matchingItems.map((m) => m.id);

        const belongs = (itemRow.branchId ?? itemRow.branch_id) === fromBranchId || await q.one(
          `SELECT 1 FROM stock_moves WHERE tenant_id = ? AND item_id = ANY(?) AND (
             branch_id = ? OR (branch_id IS NULL AND (UPPER(location) = UPPER(?) OR UPPER(location) = UPPER(?)))
           ) LIMIT 1`,
          [tenantId, matchingIds, fromBranchId, fromBranchCode, fromBranchId],
        );
        if (!belongs) {
          throw bad(`Product "${itemRow.name}" does not belong to source branch ${fb.name} (${fb.code}).`);
        }

        // Medicines go batch by batch: the batch asked for, or else the batches that expire first. Expired stock never goes.
        const batches = [...(await batchesAt(q, tenantId, fb, matchingIds)).values()].flat();
        const usable = batches.filter((b) => b.remainingMilli > 0 && !b.expired).reduce((s, b) => s + b.remainingMilli, 0);
        if (usable <= 0) {
          const expired = batches.some((b) => b.remainingMilli > 0 && b.expired);
          throw bad(expired
            ? `Cannot transfer "${itemRow.name}": all its stock at ${fb.name} (${fb.code}) has expired.`
            : `Cannot transfer "${itemRow.name}": 0 available stock at source branch ${fb.name} (${fb.code}).`);
        }
        const want = item.batchNo || item.expiry ? { batchNo: item.batchNo ? String(item.batchNo) : null, expiry: item.expiry ? String(item.expiry) : null } : null;
        let picks;
        try {
          picks = pickBatches(batches, qtyMilli, want, itemRow.name);
        } catch (e) {
          if (e instanceof ShortStock) throw bad(`${e.message} Branch: ${fb.name} (${fb.code}).`.replace('Not enough stock', 'Insufficient stock'));
          throw e;
        }
        for (const p of picks) {
          const batchKey = `${productKey}|${(p.batch.batchNo ?? '').toLowerCase()}|${p.batch.expiry ?? ''}`;
          if (seenBatches.has(batchKey)) {
            throw bad(`Duplicate product "${itemRow.name}"${p.batch.batchNo ? ` batch ${p.batch.batchNo}` : ''} in transfer list. Please consolidate quantities into one row.`);
          }
          seenBatches.add(batchKey);
          await q.exec(
            `INSERT INTO stock_transfer_lines (
              id, tenant_id, transfer_id, item_id, qty_milli, received_qty_milli, discrepancy_milli, unit, batch_no, expiry, created_at
            ) VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, now())`,
            [newId('trfl'), tenantId, transferId, p.itemId, p.qtyMilli, item.unit || itemRow.unit || 'pcs', p.batch.batchNo, p.batch.expiry],
          );
        }
      }

      await audit(q, ctx, {
        action: 'stock_transfer.create',
        entity: 'stock_transfer',
        entityId: transferId,
        detail: {
          transferNumber,
          fromBranch: fromBranchCode,
          toBranch: toBranchCode,
          itemsCount: rawLines.length,
          transferDate,
        },
      });

      // "Send Now": stock leaves the branch at once, in the same transaction.
      if (body.dispatch === true) {
        await dispatchInTx(ctx, q, transferId);
        return {
          success: true,
          transferId,
          transferNumber,
          status: 'in_transit',
          message: `Stock transfer ${transferNumber} sent. Stock is deducted from ${fb.name} and is on the way to ${tb.name}.`,
        };
      }

      return {
        success: true,
        transferId,
        transferNumber,
        message: `Stock transfer ${transferNumber} created successfully.`,
      };
    });
  });

  // 6. Dispatch stock transfer (reduces available stock at source branch and marks in_transit)
  // Sending a transfer happens here and, for "Send Now", right after it is created in the same transaction.
  const dispatchInTx = async (ctx: any, q: Queryable, transferId: string) => {
    const tenantId = ctx.user!.tenantId;
    {
      // 1. Lock transfer row
      const st = await q.one<any>(
        `SELECT * FROM stock_transfers WHERE tenant_id = ? AND id = ? FOR UPDATE`,
        [tenantId, transferId],
      );
      if (!st) throw notFound('Stock transfer not found.');

      if (st.status === 'in_transit') {
        throw conflict('This stock transfer is already in transit.', 'ALREADY_DISPATCHED');
      }
      if (st.status === 'completed' || st.status === 'received' || st.status === 'partially_received') {
        throw bad('Cannot dispatch a transfer that is already received or completed.', 'ALREADY_COMPLETED');
      }
      if (st.status === 'cancelled' || st.status === 'rejected') {
        throw bad('Cannot dispatch a cancelled or rejected transfer.', 'INVALID_STATUS');
      }
      if (!['draft', 'requested', 'approved', 'pending'].includes(st.status)) {
        throw bad(`Cannot dispatch transfer with status "${st.status}". Transfer must be in Pending status.`, 'INVALID_STATUS');
      }

      const fromBranch = st.fromBranch ?? st.from_branch;
      const toBranch = st.toBranch ?? st.to_branch;
      const transferNumber = st.transferNumber ?? st.transfer_number;

      const fb = await resolveBranch(q, tenantId, fromBranch);
      const fromBranchId = fb?.id || fromBranch;
      const fromBranchCode = fb?.code || fromBranch;

      const tb = await resolveBranch(q, tenantId, toBranch);
      const toBranchId = tb?.id || toBranch;
      const toBranchCode = tb?.code || toBranch;

      // Check user permissions: ONLY sending / source branch can dispatch
      const userRole = String(ctx.user?.role ?? '').toLowerCase();
      const isSuper = userRole === 'owner' || userRole === 'admin' || userRole === 'super_admin';
      const headerBranch = (ctx.req?.headers?.['x-branch-id'] as string || ctx.query?.branch as string || ctx.body?.branch as string || '').trim();

      if (isSuper) {
        if (headerBranch && headerBranch.toLowerCase() !== 'all') {
          const cb = await resolveBranch(q, tenantId, headerBranch);
          if (cb && cb.id !== fromBranchId && cb.code !== fromBranchCode) {
            throw forbidden(`Only source / sending branch (${fb?.name || fromBranchCode}) can dispatch this transfer.`);
          }
        }
      } else {
        const mgrBranch = ctx.user!.branchId || ctx.user!.assignedLocation;
        const cb = await resolveBranch(q, tenantId, mgrBranch);
        if (!cb || (cb.id !== fromBranchId && cb.code !== fromBranchCode)) {
          throw forbidden(`Only source / sending branch (${fb?.name || fromBranchCode}) can dispatch this transfer.`);
        }
      }

      // 2. Fetch lines
      const lines = await q.query<any>(
        `SELECT stl.*, i.name AS item_name
         FROM stock_transfer_lines stl
         JOIN items i ON i.id = stl.item_id AND i.tenant_id = stl.tenant_id
         WHERE stl.tenant_id = ? AND stl.transfer_id = ?`,
        [tenantId, transferId],
      );
      if (lines.length === 0) throw bad('Transfer has no line items.');

      // 3. Take the stock out of the sending branch, batch by batch. The batch on the line goes; when it has
      //    expired since the transfer was made, or its stock was sold meanwhile, the transfer stops here.
      for (const line of lines) {
        const lineItemId = line.itemId ?? line.item_id;
        const lineItemName = line.itemName ?? line.item_name;
        const lineBatchNo = line.batchNo ?? line.batch_no ?? null;
        const lineExpiry = line.expiry ?? null;
        const required = Number(line.qtyMilli ?? line.qty_milli);

        const lineItemRow = await q.one<any>(
          `SELECT sku, barcode, name FROM items WHERE id = ? AND tenant_id = ?`,
          [lineItemId, tenantId],
        );
        const matchingItems = await q.query<{ id: string }>(
          `SELECT id FROM items
           WHERE tenant_id = ? AND active = true AND (
             id = ?
             OR (sku IS NOT NULL AND sku != '' AND UPPER(TRIM(sku)) = UPPER(TRIM(?)))
             OR (barcode IS NOT NULL AND barcode != '' AND TRIM(barcode) = TRIM(?))
             OR (LOWER(TRIM(name)) = LOWER(TRIM(?)))
           )`,
          [tenantId, lineItemId, lineItemRow?.sku || '', lineItemRow?.barcode || '', lineItemRow?.name || ''],
        );
        const matchingIds = [...new Set([lineItemId, ...matchingItems.map((m) => m.id)])];
        // Lock the source product row(s) before re-checking stock and inserting outgoing movements.
        await q.query(
          `SELECT id FROM items WHERE tenant_id = ? AND id = ANY(?) ORDER BY id ASC FOR UPDATE`,
          [tenantId, matchingIds],
        );
        const source = fb ?? { id: fromBranchId, code: fromBranchCode, name: fromBranchCode };
        const batches = [...(await batchesAt(q, tenantId, source, matchingIds)).values()].flat();

        let picks;
        try {
          picks = pickBatches(batches, required, lineBatchNo || lineExpiry ? { batchNo: lineBatchNo, expiry: lineExpiry } : null, lineItemName);
        } catch (e) {
          if (e instanceof ShortStock) throw bad(`Cannot dispatch: ${e.message} Branch: ${fromBranchCode}.`);
          throw e;
        }

        for (const p of picks) {
          await q.exec(
            `INSERT INTO stock_moves (
              id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, unit_cost_minor, reason, notes, user_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'transfer', 'stock_transfer', ?, ?, ?, ?, ?, 'Stock transfer dispatch out', ?, ?, now())`,
            [
              newId('sm'),
              tenantId,
              fromBranchId,
              p.itemId,
              fromBranchCode,
              -p.qtyMilli, // Negative movement at source branch
              transferId,
              line.id,
              p.batch.batchNo,
              p.batch.expiry,
              p.batch.costMinor || null,
              `Transferred to ${toBranchCode} (${transferNumber})`,
              ctx.user!.id,
            ],
          );
        }
      }

      // Synchronize product active status at source branch (deactivates if stock became 0)
      const dispatchedItemIds = lines.map((l: any) => l.itemId || l.item_id).filter(Boolean);
      if (dispatchedItemIds.length > 0) {
        await syncItemStockStatus(q, tenantId, dispatchedItemIds, fromBranchId);
      }

      // 4. Update transfer status
      await q.exec(
        `UPDATE stock_transfers
         SET status = 'in_transit',
             dispatched_by = ?,
             dispatched_at = now(),
             updated_at = now()
         WHERE id = ?`,
        [ctx.user!.id, transferId],
      );

      await audit(q, ctx, {
        action: 'stock_transfer.dispatch',
        entity: 'stock_transfer',
        entityId: transferId,
        detail: {
          transferNumber,
          fromBranch,
          toBranch,
          dispatchedItems: lines.length,
        },
      });

      return {
        success: true,
        status: 'in_transit',
        message: `Transfer ${transferNumber} dispatched. Stock successfully deducted from ${fromBranch} and marked in transit.`,
      };
    }
  };
  r.post('/api/stock-transfers/:id/dispatch', requirePerm('stock.transfer'), requireFeature('multi_branch'), async (ctx) =>
    ctx.db.tx((q: Queryable) => dispatchInTx(ctx, q, ctx.params.id)));

  // 6b. Receive Preview: identifies products new to destination branch and categories to create
  r.get('/api/stock-transfers/:id/receive-preview', requirePerm('stock.transfer'), requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const transferId = ctx.params.id;

    const st = await ctx.db.one<any>(
      `SELECT * FROM stock_transfers WHERE tenant_id = ? AND id = ?`,
      [tenantId, transferId],
    );
    if (!st) throw notFound('Stock transfer not found.');

    if (st.status !== 'in_transit' && st.status !== 'partially_received') {
      throw bad(`Cannot preview receive for transfer with status "${st.status}".`, 'INVALID_STATUS');
    }

    const fromBranch = st.fromBranch ?? st.from_branch;
    const toBranch = st.toBranch ?? st.to_branch;
    const transferNumber = st.transferNumber ?? st.transfer_number;

    const fb = await resolveBranch(ctx.db, tenantId, fromBranch);
    const fromBranchId = fb?.id || fromBranch;
    const fromBranchCode = fb?.code || fromBranch;

    const tb = await resolveBranch(ctx.db, tenantId, toBranch);
    const toBranchId = tb?.id || toBranch;
    const toBranchCode = tb?.code || toBranch;

    // Authorization: ONLY destination branch (or owner/admin) can receive
    const userRole = String(ctx.user?.role ?? '').toLowerCase();
    const isSuper = userRole === 'owner' || userRole === 'admin' || userRole === 'super_admin';
    const headerBranch = (ctx.req?.headers?.['x-branch-id'] as string || ctx.query?.branch as string || '').trim();
    if (isSuper) {
      if (headerBranch && headerBranch.toLowerCase() !== 'all') {
        const cb = await resolveBranch(ctx.db, tenantId, headerBranch);
        if (cb && (cb.id === fromBranchId || cb.code === fromBranchCode)) {
          throw forbidden(`Sending branch (${fb?.name || fromBranchCode}) cannot receive its own transfer.`);
        }
        if (cb && cb.id !== toBranchId && cb.code !== toBranchCode) {
          throw forbidden(`Only destination branch (${tb?.name || toBranchCode}) can receive this transfer.`);
        }
      }
    } else {
      const mgrBranch = ctx.user!.branchId || ctx.user!.assignedLocation;
      const cb = await resolveBranch(ctx.db, tenantId, mgrBranch);
      if (cb && (cb.id === fromBranchId || cb.code === fromBranchCode)) {
        throw forbidden(`Sending branch (${fb?.name || fromBranchCode}) cannot receive its own transfer.`);
      }
      if (!cb || (cb.id !== toBranchId && cb.code !== toBranchCode)) {
        throw forbidden(`Only destination branch (${tb?.name || toBranchCode}) can receive this transfer.`);
      }
    }

    const lines = await ctx.db.query<any>(
      `SELECT stl.*, i.name AS item_name
       FROM stock_transfer_lines stl
       JOIN items i ON i.id = stl.item_id AND i.tenant_id = stl.tenant_id
       WHERE stl.tenant_id = ? AND stl.transfer_id = ?
       ORDER BY stl.created_at ASC`,
      [tenantId, transferId],
    );

    const newItems: any[] = [];
    const catMap = new Map<string, { name: string; parentName: string | null }>();

    for (const line of lines) {
      const lineItemId = line.itemId ?? line.item_id;
      const src = await ctx.db.one<any>('SELECT * FROM items WHERE id = ? AND tenant_id = ?', [lineItemId, tenantId]);
      if (!src) continue;

      const existingDestId = await findDestinationProduct(ctx.db, tenantId, toBranchId, src);
      if (existingDestId) continue;

      const lineBatchNo = line.batchNo ?? line.batch_no ?? null;
      const lineExpiry = line.expiry ?? null;
      const sent = await sentBatch(ctx.db, tenantId, lineItemId, lineBatchNo, lineExpiry);
      const costMinor = Math.max(0, Number(sent.costMinor || src.costMinor || src.cost_minor || 0));
      const priceMinor = Math.max(0, Number(sent.priceMinor || src.priceMinor || src.price_minor || 0));
      const mrpMinor = Math.max(priceMinor, Number(sent.mrpMinor || src.mrpMinor || src.mrp_minor || priceMinor));

      const chain = await resolveCategoryChain(ctx.db, tenantId, src);
      const missingCats = await getMissingCategoriesForBranch(ctx.db, tenantId, toBranchId, chain);
      for (const mc of missingCats) {
        const key = `${(mc.parentName || '').toLowerCase()}::${mc.name.toLowerCase()}`;
        if (!catMap.has(key)) catMap.set(key, mc);
      }

      const leafCat = chain.length > 0 ? chain[chain.length - 1].name : null;
      const parentCat = chain.length > 1 ? chain[chain.length - 2].name : null;

      newItems.push({
        lineId: line.id,
        itemId: lineItemId,
        itemName: src.name,
        sku: src.sku ?? null,
        company: src.company ?? null,
        unit: line.unit || src.unit || 'pcs',
        qtyMilli: Number(line.qtyMilli ?? line.qty_milli ?? 0),
        costMinor,
        priceMinor,
        mrpMinor,
        categoryName: leafCat,
        parentCategoryName: parentCat,
      });
    }

    return {
      transferId,
      transferNumber,
      toBranch: toBranchCode,
      toBranchName: tb?.name || toBranchCode,
      newItems,
      categoriesToCreate: [...catMap.values()],
    };
  });

  // 7. Accept / Receive stock transfer at destination branch
  const handleAcceptTransfer = async (ctx: any) => {
    const tenantId = ctx.user!.tenantId;
    const transferId = ctx.params.id;
    const body = ctx.body ?? {};
    const itemReceipts: any[] = Array.isArray(body.lines) ? body.lines : [];
    const newItemsInput: any[] = Array.isArray(body.newItems) ? body.newItems : [];

    return await ctx.db.tx(async (q: Queryable) => {
      // 1. Lock transfer row
      const st = await q.one<any>(
        `SELECT * FROM stock_transfers WHERE tenant_id = ? AND id = ? FOR UPDATE`,
        [tenantId, transferId],
      );
      if (!st) throw notFound('Stock transfer not found.');

      // 2. Prevent duplicate acceptance or invalid status
      if (st.status === 'completed' || st.status === 'received') {
        throw conflict('This stock transfer has already been accepted and completed.', 'ALREADY_ACCEPTED');
      }
      if (st.status === 'cancelled' || st.status === 'rejected') {
        throw bad(`Cannot accept a transfer that is in "${st.status}" status.`, 'INVALID_STATUS');
      }
      if (['draft', 'requested', 'approved', 'pending'].includes(st.status)) {
        throw bad('Cannot receive transfer: Transfer is in Pending status and has not been dispatched by the sending branch yet.', 'NOT_DISPATCHED');
      }
      if (st.status !== 'in_transit' && st.status !== 'partially_received') {
        throw bad(`Cannot receive transfer with status "${st.status}". Only dispatched transfers can be received.`, 'INVALID_STATUS');
      }

      const fromBranch = st.fromBranch ?? st.from_branch;
      const toBranch = st.toBranch ?? st.to_branch;
      const transferNumber = st.transferNumber ?? st.transfer_number;

      const fb = await resolveBranch(q, tenantId, fromBranch);
      const fromBranchId = fb?.id || fromBranch;
      const fromBranchCode = fb?.code || fromBranch;

      const tb = await resolveBranch(q, tenantId, toBranch);
      const toBranchId = tb?.id || toBranch;
      const toBranchCode = tb?.code || toBranch;

      // 3. Destination branch authorization: ONLY destination branch can accept / receive
      // Sending branch cannot receive its own transfer
      const userRole = String(ctx.user?.role ?? '').toLowerCase();
      const isSuper = userRole === 'owner' || userRole === 'admin' || userRole === 'super_admin';
      const headerBranch = (ctx.req?.headers?.['x-branch-id'] as string || ctx.query?.branch as string || ctx.body?.branch as string || '').trim();

      if (isSuper) {
        // For Super Admin: if operating with an explicit branch scope (from header/query/body), that scope MUST match destination branch
        if (headerBranch && headerBranch.toLowerCase() !== 'all') {
          const cb = await resolveBranch(q, tenantId, headerBranch);
          if (cb && (cb.id === fromBranchId || cb.code === fromBranchCode)) {
            throw forbidden(`Sending branch (${fb?.name || fromBranchCode}) cannot receive its own transfer.`);
          }
          if (cb && cb.id !== toBranchId && cb.code !== toBranchCode) {
            throw forbidden(`Only destination branch (${tb?.name || toBranchCode}) can receive this transfer.`);
          }
        }
      } else {
        // For non-Super Admin (managers / staff): strictly check their assigned branch
        const mgrBranch = ctx.user!.branchId || ctx.user!.assignedLocation;
        const cb = await resolveBranch(q, tenantId, mgrBranch);
        if (cb && (cb.id === fromBranchId || cb.code === fromBranchCode)) {
          throw forbidden(`Sending branch (${fb?.name || fromBranchCode}) cannot receive its own transfer.`);
        }
        if (!cb || (cb.id !== toBranchId && cb.code !== toBranchCode)) {
          throw forbidden(`Only destination branch (${tb?.name || toBranchCode}) can receive this transfer.`);
        }
      }

      // 4. Fetch existing lines
      const lines = await q.query<any>(
        `SELECT stl.*, i.name AS item_name
         FROM stock_transfer_lines stl
         JOIN items i ON i.id = stl.item_id AND i.tenant_id = stl.tenant_id
         WHERE stl.tenant_id = ? AND stl.transfer_id = ?`,
        [tenantId, transferId],
      );
      if (lines.length === 0) throw bad('Transfer has no line items.');

      // 5. Verify that stock was already deducted from source branch during dispatch
      const existingSourceMoves = await q.query<any>(
        `SELECT id FROM stock_moves WHERE tenant_id = ? AND ref_type = 'stock_transfer' AND ref_id = ? AND qty_milli < 0`,
        [tenantId, transferId],
      );
      if (existingSourceMoves.length === 0) {
        throw bad('Integrity error: Source branch stock was not deducted during dispatch. Transfer cannot be received.', 'CORRUPTED_TRANSFER');
      }

      // 6. Check destination stock moves to prevent duplicate addition
      const existingDestMoves = await q.query<any>(
        `SELECT id FROM stock_moves WHERE tenant_id = ? AND qty_milli > 0 AND (
           (ref_type = 'stock_transfer' AND ref_id = ?) OR (kind = 'transfer' AND ref_type = 'stock_batch' AND ref_line_id = ANY(?))
         )`,
        [tenantId, transferId, lines.map((l: any) => l.id)],
      );
      if (existingDestMoves.length > 0) {
        throw conflict('Destination stock has already been credited for this transfer.', 'ALREADY_ACCEPTED');
      }

      let hasDiscrepancy = false;
      const destItemIds: string[] = [];
      const createdCategories: { id: string; name: string; parentName: string | null }[] = [];
      const createdProducts: { id: string; name: string; sku: string | null; costMinor: number; priceMinor: number; mrpMinor: number }[] = [];
      const receiptMap = new Map<string, { receivedQtyMilli: number; discrepancyReason?: string }>();
      const newItemsMap = new Map<string, { costMinor: number; priceMinor: number; mrpMinor: number }>();

      for (const ni of newItemsInput) {
        const lineId = ni?.lineId ?? ni?.id;
        if (!lineId) continue;
        const costMinor = Number(ni.costMinor ?? 0);
        const priceMinor = Number(ni.priceMinor ?? 0);
        const mrpMinor = Number(ni.mrpMinor ?? 0);
        if (!Number.isFinite(costMinor) || costMinor < 0 || !Number.isFinite(priceMinor) || priceMinor < 0 || !Number.isFinite(mrpMinor) || mrpMinor < 0) {
          throw bad('Prices and cost cannot be negative.', 'VALIDATION');
        }
        if (priceMinor > mrpMinor) {
          throw bad('Selling price cannot exceed MRP.', 'VALIDATION');
        }
        newItemsMap.set(String(lineId), {
          costMinor: Math.round(costMinor),
          priceMinor: Math.round(priceMinor),
          mrpMinor: Math.round(mrpMinor),
        });
      }

      // Mandatory confirmation check: if any line's product does not exist in destination branch,
      // require confirmed entry in body.newItems before creating anything.
      const missingNewItems: { lineId: string; itemId: string; itemName: string }[] = [];
      const srcItemById = new Map<string, any>();
      for (const line of lines) {
        const lineItemId = line.itemId ?? line.item_id;
        const src = await q.one<any>('SELECT * FROM items WHERE id = ? AND tenant_id = ?', [lineItemId, tenantId]);
        if (!src) throw notFound(`Source product ${lineItemId} not found.`);
        srcItemById.set(lineItemId, src);

        const existingDestId = await findDestinationProduct(q, tenantId, toBranchId, src);
        if (!existingDestId && !newItemsMap.has(line.id)) {
          missingNewItems.push({
            lineId: line.id,
            itemId: lineItemId,
            itemName: src.name,
          });
        }
      }

      if (missingNewItems.length > 0) {
        const names = missingNewItems.map((m) => m.itemName).join(', ');
        throw conflict(
          `Confirmation required before creating new product(s) in ${tb?.name || toBranchCode}: ${names}`,
          'NEW_ITEMS_CONFIRMATION_REQUIRED',
          { missingItems: missingNewItems },
        );
      }

      for (const rItem of itemReceipts) {
        const lineId = rItem.lineId ?? rItem.id;
        if (lineId) {
          const recQty = rItem.receivedQty !== undefined
            ? Math.round(Number(rItem.receivedQty) * 1000)
            : (rItem.receivedQtyMilli !== undefined ? Number(rItem.receivedQtyMilli) : undefined);
          receiptMap.set(lineId, {
            receivedQtyMilli: recQty ?? 0,
            discrepancyReason: rItem.discrepancyReason ? String(rItem.discrepancyReason).trim() : undefined,
          });
        }
      }

      for (const line of lines) {
        const lineItemId = line.itemId ?? line.item_id;
        const lineItemName = line.itemName ?? line.item_name;
        const lineBatchNo = line.batchNo ?? line.batch_no ?? null;
        const lineExpiry = line.expiry ?? null;
        const lineDispatchedMilli = Number(line.qtyMilli ?? line.qty_milli);
        const previouslyReceivedMilli = Number(line.receivedQtyMilli ?? line.received_qty_milli ?? 0);

        // If specific line receipt was passed in request, use it; otherwise default to full receipt
        let newReceivedMilli: number;
        let lineReason = line.discrepancyReason ?? line.discrepancy_reason ?? null;

        if (receiptMap.has(line.id)) {
          const entry = receiptMap.get(line.id)!;
          newReceivedMilli = entry.receivedQtyMilli;
          if (entry.discrepancyReason) lineReason = entry.discrepancyReason;
        } else {
          // Default: receive remaining dispatched quantity in full
          newReceivedMilli = lineDispatchedMilli;
        }

        if (newReceivedMilli < 0) {
          throw bad(`Received quantity cannot be negative for ${lineItemName}.`);
        }
        if (newReceivedMilli > lineDispatchedMilli) {
          throw bad(
            `Received quantity (${newReceivedMilli / 1000}) cannot exceed dispatched quantity (${lineDispatchedMilli / 1000}) for ${lineItemName}.`,
          );
        }

        const discrepancyMilli = lineDispatchedMilli - newReceivedMilli;
        if (discrepancyMilli > 0) {
          hasDiscrepancy = true;
          if (!lineReason) {
            throw bad(
              `Shortage discrepancy detected for "${lineItemName}" (${discrepancyMilli / 1000} ${line.unit} missing). A discrepancy reason is required.`,
            );
          }
        }

        // Calculate delta to add to destination branch
        const deltaToAddMilli = newReceivedMilli - previouslyReceivedMilli;

        // Received stock always goes into the DESTINATION branch's own product record,
        // creating it (with its category chain) if it does not exist yet in the destination branch.
        const srcItem = srcItemById.get(lineItemId)!;
        let destItemId = await findDestinationProduct(q, tenantId, toBranchId, srcItem);
        if (!destItemId) {
          const confirmedPrices = newItemsMap.get(line.id)!;
          const chain = await resolveCategoryChain(q, tenantId, srcItem);
          const { destCategoryId, destCategoryName } = await ensureDestinationCategory(
            q,
            tenantId,
            toBranchId,
            chain,
            createdCategories,
          );
          destItemId = await createDestinationProduct(
            q,
            tenantId,
            toBranchId,
            srcItem,
            destCategoryId,
            destCategoryName,
            confirmedPrices,
          );
          createdProducts.push({
            id: destItemId,
            name: srcItem.name,
            sku: srcItem.sku ?? null,
            costMinor: confirmedPrices.costMinor,
            priceMinor: confirmedPrices.priceMinor,
            mrpMinor: confirmedPrices.mrpMinor,
          });
        }

        destItemIds.push(destItemId);

        if (deltaToAddMilli > 0) {
          // The receiving branch gets the same batch: batch no, expiry, MRP, rates and strip size of the batch sent.
          // It is recorded as a batch of that branch, so View Stocks and billing there see it like a purchased batch.
          const sent = await sentBatch(q, tenantId, lineItemId, lineBatchNo, lineExpiry);
          const batchId = newId('sb');
          await q.exec(
            `INSERT INTO stock_batches (
               id, tenant_id, branch_id, item_id, batch_no, expiry, units_per_pack, received_milli, mrp_minor, cost_minor, price_minor,
               loose_price_minor, gst_bp, discount, supplier_name, invoice_no, invoice_date, bill_has_gst, created_by, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, now())`,
            [
              batchId, tenantId, toBranchId, destItemId, lineBatchNo, lineExpiry, sent.unitsPerPack, deltaToAddMilli,
              sent.mrpMinor, sent.costMinor, sent.priceMinor, sent.loosePriceMinor, sent.gstBp,
              `Transfer from ${fb?.name || fromBranchCode}`, transferNumber, dateOnly(st.transferDate ?? st.transfer_date) || null,
              sent.billHasGst, ctx.user!.id,
            ],
          );
          await q.exec(
            `INSERT INTO stock_moves (
              id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, unit_cost_minor, reason, notes, user_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'transfer', 'stock_batch', ?, ?, ?, ?, ?, 'Stock transfer accepted - received at destination', ?, ?, now())`,
            [
              newId('sm'),
              tenantId,
              toBranchId,
              destItemId,
              toBranchCode,
              deltaToAddMilli, // Positive movement at destination branch
              batchId,
              line.id,
              lineBatchNo,
              lineExpiry,
              sent.costMinor || null,
              `Received from ${fromBranchCode} (${transferNumber})`,
              ctx.user!.id,
            ],
          );
        }

        // Link the source product's barcodes to the destination's own product, so scanning the
        // Anna Nagar barcode at Main finds Main's record. Barcodes the branch already uses are left alone.
        if (destItemId !== lineItemId) await linkSourceBarcodesToDestination(q, tenantId, toBranchId, lineItemId, destItemId);

        // Update line record (including dest_product_id)
        await q.exec(
          `UPDATE stock_transfer_lines
           SET received_qty_milli = ?,
               discrepancy_milli = ?,
               discrepancy_reason = ?,
               dest_product_id = ?
           WHERE id = ?`,
          [newReceivedMilli, discrepancyMilli, lineReason, destItemId, line.id],
        );
      }

      // Synchronize product active status at destination branch (reactivates if restocked)
      const receivedItemIds = destItemIds.filter(Boolean);
      if (receivedItemIds.length > 0) {
        await syncItemStockStatus(q, tenantId, receivedItemIds, toBranchId);
      }

      const finalStatus: StockTransferStatus = hasDiscrepancy ? 'partially_received' : 'completed';

      await q.exec(
        `UPDATE stock_transfers
         SET status = ?,
             received_by = ?,
             received_at = now(),
             updated_at = now()
         WHERE id = ?`,
        [finalStatus, ctx.user!.id, transferId],
      );

      await audit(q, ctx, {
        action: 'stock_transfer.accept',
        entity: 'stock_transfer',
        entityId: transferId,
        detail: {
          transferNumber,
          fromBranch: fromBranchCode,
          toBranch: toBranchCode,
          finalStatus,
          hasDiscrepancy,
          createdCategories,
          createdProducts,
        },
      });

      return {
        success: true,
        status: finalStatus,
        message: hasDiscrepancy
          ? `Transfer ${transferNumber} accepted with shortages recorded.`
          : `Transfer ${transferNumber} accepted in full. Stock updated for both branches.`,
      };
    });
  };

  r.post('/api/stock-transfers/:id/accept', requirePerm('stock.transfer'), requireFeature('multi_branch'), handleAcceptTransfer);
  r.post('/api/stock-transfers/:id/receive', requirePerm('stock.transfer'), requireFeature('multi_branch'), handleAcceptTransfer);

  // 8. Cancel a stock transfer (if in-transit, reverses deducted stock back to source)
  r.post('/api/stock-transfers/:id/cancel', requirePerm('stock.transfer'), requireFeature('multi_branch'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const transferId = ctx.params.id;
    const reason = typeof ctx.body?.reason === 'string' ? ctx.body.reason.trim() : 'Cancelled by user';

    return await ctx.db.tx(async (q: Queryable) => {
      const st = await q.one<any>(
        `SELECT * FROM stock_transfers WHERE tenant_id = ? AND id = ? FOR UPDATE`,
        [tenantId, transferId],
      );
      if (!st) throw notFound('Stock transfer not found.');

      if (st.status === 'completed' || st.status === 'received') {
        throw bad('Cannot cancel a completed stock transfer.');
      }
      if (st.status === 'cancelled') {
        throw bad('Transfer is already cancelled.');
      }

      const fromBranch = st.fromBranch ?? st.from_branch;
      const transferNumber = st.transferNumber ?? st.transfer_number;

      const fb = await resolveBranch(q, tenantId, fromBranch);
      const fromBranchIdRev = fb?.id || fromBranch;
      const fromBranchCodeRev = fb?.code || fromBranch;

      // If it was in transit, restore deducted stock to source branch
      if (st.status === 'in_transit') {
        const dispatchMoves = await q.query<any>(
          `SELECT * FROM stock_moves 
           WHERE tenant_id = ? AND ref_type = 'stock_transfer' AND ref_id = ? AND qty_milli < 0`,
          [tenantId, transferId],
        );

        for (const dm of dispatchMoves) {
          // Stock goes back into the batch it left: the batch record when there is one, else the same batch number.
          const dmItemId = dm.itemId ?? dm.item_id;
          const dmBatch = dm.batchNo ?? dm.batch_no ?? null;
          const dmExpiry = dm.expiry ?? null;
          const dmBranch = dm.branchId ?? dm.branch_id ?? fromBranchIdRev;
          const recs = await q.query<any>(
            `SELECT id, batch_no, expiry FROM stock_batches WHERE tenant_id = ? AND item_id = ? AND (branch_id = ? OR branch_id IS NULL)
               AND COALESCE(LOWER(TRIM(batch_no)), '') = COALESCE(LOWER(TRIM(?::text)), '') ORDER BY created_at`,
            [tenantId, dmItemId, dmBranch, dmBatch],
          );
          const rec = dmBatch || dmExpiry
            ? recs.find((r) => sameBatch({ batchNo: r.batchNo ?? r.batch_no ?? null, expiry: r.expiry ? parseExpiry(String(r.expiry)) : null }, dmBatch, dmExpiry))
            : undefined;
          await q.exec(
            `INSERT INTO stock_moves (
              id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, reason, notes, user_id, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'transfer', ?, ?, ?, ?, ?, 'Stock transfer cancellation reversal', ?, ?, now())`,
            [
              newId('sm'),
              tenantId,
              dmBranch,
              dmItemId,
              dm.location ?? fromBranchCodeRev,
              Math.abs(Number(dm.qtyMilli ?? dm.qty_milli)), // Re-credit source branch exactly what was deducted
              rec ? 'stock_batch' : 'stock_transfer_reversal',
              rec ? rec.id : transferId,
              dm.refLineId ?? dm.ref_line_id,
              dmBatch,
              dmExpiry,
              `Reversal due to cancellation of ${transferNumber}`,
              ctx.user!.id,
            ],
          );
        }

        const cancelledItemIds = dispatchMoves.map((dm: any) => dm.itemId ?? dm.item_id).filter(Boolean);
        if (cancelledItemIds.length > 0) {
          await syncItemStockStatus(q, tenantId, cancelledItemIds, fromBranchIdRev);
        }
      }

      await q.exec(
        `UPDATE stock_transfers
         SET status = 'cancelled',
             notes = COALESCE(notes || ' | ', '') || 'Cancelled: ' || ?,
             updated_at = now()
         WHERE id = ?`,
        [reason, transferId],
      );

      await audit(q, ctx, {
        action: 'stock_transfer.cancel',
        entity: 'stock_transfer',
        entityId: transferId,
        detail: {
          transferNumber,
          previousStatus: st.status,
          reason,
        },
      });

      return {
        success: true,
        status: 'cancelled',
        message: `Stock transfer ${transferNumber} cancelled successfully.`,
      };
    });
  });
}
