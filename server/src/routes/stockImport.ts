import { requirePerm } from '../auth.ts';
import { audit } from '../audit.ts';
import { resolveBranchScope } from '../branchScope.ts';
import type { Queryable } from '../db/index.ts';
import { bad, conflict, HttpError, notFound, V, type Ctx, type Router } from '../http.ts';
import { newId } from '../security.ts';
import { syncItemStockStatus } from '../services/stockStatus.ts';
import { generateUniqueShortSku } from '../../../shared/bulkImport.ts';
import { detectCategory, mergeCategory, splitCategoryPath } from '../../../shared/medicalCategories.ts';
import { batchStock, currentBatch, netRate, saleMarginPct, stockValue, type BatchInfo, type BatchStock, type LedgerMove } from '../../../shared/batches.ts';
import {
  billKey, CREATE_NEW, dueDateError, groupBills, MAX_IMPORT_ROWS, MAX_ROWS_MESSAGE, STOCK_COLUMNS, stockRowValues, validateImportRow, validateStockRow,
  type ImportBill, type ImportProgress, type StockRow, type StockValues,
} from '../../../shared/stockImport.ts';
import { TARGETS, type KnownSupplier, type SavedStyle } from '../../../shared/supplierFile.ts';
import { MAX_BILL_BYTES, MAX_BILL_FILES } from '../../../shared/billReading.ts';
import { readingStatus, startReading } from '../billReader/index.ts';

interface Branch { id: string; code: string }

/** Branch the user works in; with "All branches" selected, the main one (for new products). */
async function workingBranch(ctx: Ctx): Promise<{ branch: Branch | null; all: boolean }> {
  const tenantId = ctx.user!.tenantId;
  const scope = await resolveBranchScope(ctx);
  const all = scope.isSuperAdminAll || !scope.branchId;
  const branch = all
    ? await ctx.db.one<Branch>("SELECT id, code FROM branches WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY (code = 'MAIN') DESC, created_at LIMIT 1", [tenantId])
    : await ctx.db.one<Branch>('SELECT id, code FROM branches WHERE tenant_id = ? AND id = ?', [tenantId, scope.branchId]);
  return { branch: branch ?? null, all };
}

/** Same stock the billing screen can sell: this branch, without damaged goods. */
function moveFilter(w: { branch: Branch | null; all: boolean }, alias: string): { sql: string; params: unknown[] } {
  const sellable = ` AND UPPER(COALESCE(${alias}.location, '')) NOT IN ('DAMAGED', 'DEFECTIVE')`;
  if (w.all || !w.branch) return { sql: sellable, params: [] };
  return {
    sql: `${sellable} AND (${alias}.branch_id = ? OR (${alias}.branch_id IS NULL AND UPPER(${alias}.location) IN (UPPER(?), UPPER(?))))`,
    params: [w.branch.id, w.branch.code, w.branch.id],
  };
}

const STOCK_FIELDS = [...STOCK_COLUMNS.map(([f]) => f), 'category', 'freeQty', 'loosePrice'] as const;

/** How the columns of this file were read, kept with the import so the next file of the same style is read the same way. */
function readStyle(raw: unknown): SavedStyle | null {
  if (raw === undefined || raw === null) return null;
  const o = V.obj(raw, 'Column style');
  const columns = V.obj(o.columns, 'Columns');
  return {
    style: V.str(o.style, 'Column style', { required: true, max: 2000 }),
    columns: Object.fromEntries(TARGETS.filter((t) => columns[t.target] !== undefined).map((t) => [t.target, V.str(columns[t.target], 'Column', { required: true, max: 300 })])),
  };
}

function readRow(raw: unknown, label: string, withBill = false): StockValues {
  const o = V.obj(raw, label);
  const row = Object.fromEntries(STOCK_FIELDS.map((f) => [f, typeof o[f] === 'string' ? o[f] : ''])) as unknown as StockRow;
  const errors = Object.values(withBill ? validateImportRow(row, today()) : validateStockRow(row));
  if (errors.length > 0) throw bad(`${label}: ${errors.join('. ')}`, 'VALIDATION');
  return stockRowValues(row);
}

/** Adds one batch and its stock. Nothing that already exists is updated. */
async function insertBatch(
  q: Queryable,
  o: { tenantId: string; userId: string; itemId: string; variantId: string | null; branch: Branch | null; importId: string | null; supplierId: string | null; v: StockValues; bill?: { purchaseId: string | null; type: ImportBill['type']; hasGst: boolean } },
) {
  const { v } = o;
  const batchId = newId('sb');
  const batchSql = `INSERT INTO stock_batches (id, tenant_id, branch_id, item_id, import_id, batch_no, expiry, units_per_pack, received_milli,
      mrp_minor, cost_minor, price_minor, loose_price_minor, gst_bp, location, discount, supplier_id, supplier_name, invoice_no, invoice_date, created_by,
      purchase_id, purchase_type, bill_has_gst)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const batchParams = [
    batchId, o.tenantId, o.branch?.id ?? null, o.itemId, o.importId, v.batchNo, v.expiry, v.unitsPerPack, v.qtyMilli,
    v.mrpMinor, v.costMinor, v.priceMinor, v.loosePriceMinor ?? null, v.gstBp, v.stockLocation, v.discount, o.supplierId, v.supplierName, v.invoiceNo, v.invoiceDate, o.userId,
    o.bill?.purchaseId ?? null, o.bill?.type ?? null, o.bill?.hasGst ?? true,
  ];
  if (v.qtyMilli === 0) {
    await q.exec(batchSql, batchParams);
    return;
  }
  // One statement: the database is far away and an import does this for every row.
  await q.exec(
    `WITH b AS (${batchSql})
     INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, batch_no, expiry, unit_cost_minor, reason, user_id, variant_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'stock_batch', ?, ?, ?, ?, ?, ?, ?)`,
    [
      ...batchParams,
      newId('sm'), o.tenantId, o.branch?.id ?? null, o.itemId, o.branch?.code ?? 'MAIN', v.qtyMilli, o.bill ? 'purchase' : 'opening', batchId, v.batchNo, v.expiry, v.costMinor,
      o.importId ? 'Bulk Upload Stock' : 'New batch', o.userId, o.variantId,
    ],
  );
  if (o.variantId) await q.exec('UPDATE variants SET stock_milli = stock_milli + ?, updated_at = now() WHERE id = ? AND tenant_id = ?', [v.qtyMilli, o.variantId, o.tenantId]);
}

interface Target { id: string; name: string; branchId: string | null; variantId: string | null; category?: string | null }

/** Products stock can be added to. One with several sizes/colours is left out: a batch would not say which one it is for. */
async function loadTargets(q: Queryable, tenantId: string, w: { branch: Branch | null; all: boolean }, ids?: string[]): Promise<any[]> {
  const params: unknown[] = [tenantId];
  let where = '';
  if (!w.all && w.branch) { where += ' AND (i.branch_id = ? OR i.branch_id IS NULL)'; params.push(w.branch.id); }
  if (ids) { where += ' AND i.id = ANY(?)'; params.push(ids); }
  return q.query(
    `SELECT i.id, i.name, i.company, i.units_per_pack, i.hsn, i.tax_rate_bp, i.price_minor, i.loose_price_minor, i.branch_id, MIN(v.id) AS variant_id,
            NULLIF(concat_ws(' / ', COALESCE(MIN(c.name), NULLIF(i.category, '')), MIN(s.name)), '') AS category
     FROM items i LEFT JOIN variants v ON v.product_id = i.id AND v.tenant_id = i.tenant_id
     LEFT JOIN categories c ON c.id = i.category_id AND c.tenant_id = i.tenant_id
     LEFT JOIN categories s ON s.id = i.subcategory_id AND s.tenant_id = i.tenant_id
     WHERE i.tenant_id = ?${where}
     GROUP BY i.id HAVING COUNT(v.id) <= 1
     ORDER BY lower(i.name), i.id`,
    params,
  );
}

/** Next free PUR- number, from the same series as the Purchases page. */
async function nextPurchaseNumber(q: Queryable, tenantId: string, branchId: string | null): Promise<string> {
  for (;;) {
    const row = await q.one<any>(
      `INSERT INTO number_series (tenant_id, branch_id, series, next_no) VALUES (?, ?, 'PUR', 2)
       ON CONFLICT (tenant_id, branch_id, series) DO UPDATE SET next_no = number_series.next_no + 1 RETURNING (next_no - 1) AS no`,
      [tenantId, branchId],
    );
    const number = `PUR-${1000 + Number(row?.no ?? 1)}`;
    if (!(await q.one('SELECT 1 FROM purchases WHERE tenant_id = ? AND (purchase_number = ? OR bill_no = ?)', [tenantId, number, number]))) return number;
  }
}

const previousImport = (q: Queryable, tenantId: string, fileName: string, rowCount: number) =>
  q.one<any>(
    `SELECT i.accepted, i.created_at, u.name AS user_name FROM imports i LEFT JOIN users u ON u.id = i.created_by
     WHERE i.tenant_id = ? AND i.kind = 'stock_csv' AND lower(i.filename) = lower(?) AND i.total_rows = ? AND i.status = 'committed'
     ORDER BY i.created_at DESC LIMIT 1`,
    [tenantId, fileName, rowCount],
  );

async function saveImport(ctx: Ctx, w: { branch: Branch | null; all: boolean }, onProgress: (p: ImportProgress) => void): Promise<void> {
  const tenantId = ctx.user!.tenantId;
  const userId = ctx.user!.id;
  const b = ctx.body;
  const importId = V.str(b.importId, 'Import', { required: true, max: 60 });
  const fileName = V.str(b.fileName, 'File name', { required: true, max: 255 });
  const rowCount = V.int(b.rowCount, 'Row count', { min: 1, max: MAX_IMPORT_ROWS, required: true });
  const rows = (b.rows as any[]).map((r) => ({ rowNo: V.int(r?.rowNo, 'Row number', { min: 1 }), target: V.str(r?.target, 'Product mapping', { required: true, max: 60 }), v: readRow(r?.data, `Row ${r?.rowNo}`, true) }));
  const style = readStyle(b.style);
  const billIn = V.obj(b.bill, 'Purchase details');
  const bill: ImportBill = {
    type: V.oneOf(billIn.type, 'Purchase Type', ['invoice', 'challan'] as const),
    hasGst: V.bool(billIn.hasGst, true),
    dueDate: V.date(billIn.dueDate, 'Payment Due Date') ?? '',
  };
  const dueError = dueDateError(bill, rows.map((r) => r.v.invoiceDate));
  if (dueError) throw bad(dueError, 'VALIDATION');

  let rowNo: number | undefined;
  let alreadySaved = 0;
  try {
    await ctx.db.tx(async (q) => {
      // The import id is the key: a retry after a lost connection finds the finished import instead of adding stock again.
      const claimed = await q.exec(
        `INSERT INTO imports (id, tenant_id, kind, filename, total_rows, accepted, rejected, status, created_by, mapping)
         VALUES (?, ?, 'stock_csv', ?, ?, ?, ?, 'committed', ?, ?::jsonb) ON CONFLICT (id) DO NOTHING`,
        [importId, tenantId, fileName, rowCount, rows.length, Math.max(0, rowCount - rows.length), userId, JSON.stringify(style ?? {})],
      );
      if (claimed === 0) {
        const done = await q.one<any>("SELECT accepted FROM imports WHERE id = ? AND tenant_id = ? AND kind = 'stock_csv'", [importId, tenantId]);
        if (!done) throw conflict('This import could not be started. Please upload the file again.');
        alreadySaved = Number(done.accepted);
        return;
      }
      // Two people uploading the same file at once: the second waits here and then sees the first one's import.
      await q.exec('SELECT pg_advisory_xact_lock(hashtext(?))', [`stock_csv:${tenantId}`]);
      if (!V.bool(b.confirmDuplicate)) {
        const before = await q.one(
          "SELECT 1 FROM imports WHERE tenant_id = ? AND kind = 'stock_csv' AND lower(filename) = lower(?) AND total_rows = ? AND status = 'committed' AND id <> ?",
          [tenantId, fileName, rowCount, importId],
        );
        if (before) throw conflict('This file was already imported. Nothing was saved.', 'ALREADY_IMPORTED');
      }

      const mappedIds = [...new Set(rows.filter((r) => r.target !== CREATE_NEW).map((r) => r.target))];
      const targets = new Map<string, Target>((mappedIds.length ? await loadTargets(q, tenantId, w, mappedIds) : []).map((t) => [t.id, t]));
      const branches = new Map((await q.query<Branch>('SELECT id, code FROM branches WHERE tenant_id = ?', [tenantId])).map((x) => [x.id, x]));
      const suppliers = new Map((await q.query<any>("SELECT id, lower(trim(name)) AS key FROM parties WHERE tenant_id = ? AND type = 'supplier'", [tenantId])).map((s) => [s.key, s.id as string]));
      // "main id|sub name" -> id, this branch's own categories winning over another branch's.
      const categories = new Map((await q.query<any>(
        "SELECT id, name, COALESCE(parent_id, '') || '|' || lower(trim(name)) AS key FROM categories WHERE tenant_id = ? ORDER BY (branch_id IS NOT DISTINCT FROM ?)",
        [tenantId, w.branch?.id ?? null],
      )).map((c) => [c.key as string, { id: c.id as string, name: c.name as string }]));
      const categoryOf = async (name: string, parentId: string | null) => {
        const key = `${parentId ?? ''}|${name.toLowerCase()}`;
        let cat = categories.get(key);
        if (!cat) {
          cat = { id: newId('cat'), name };
          await q.exec('INSERT INTO categories (id, tenant_id, branch_id, name, parent_id, active) VALUES (?, ?, ?, ?, ?, true)', [cat.id, tenantId, w.branch?.id ?? null, name, parentId]);
          categories.set(key, cat);
        }
        return cat;
      };
      const resolveCategory = async (path: string | null) => {
        if (!path) return { name: null, id: null, subId: null };
        const { main, sub } = splitCategoryPath(path);
        const m = await categoryOf(main, null);
        return { name: m.name, id: m.id, subId: sub ? (await categoryOf(sub, m.id)).id : null };
      };
      const skus = new Set((await q.query<any>("SELECT lower(sku) AS sku FROM items WHERE tenant_id = ? AND sku <> ''", [tenantId])).map((s) => s.sku as string));
      const created = new Map<string, Target>(); // the same new product in two rows is one product with two batches
      const touched = new Set<string>();
      const firstValues = new Map<string, StockValues>();

      // An invoice becomes an unpaid bill in Purchases, one for each distributor + invoice number in the file.
      const values = rows.map((r) => r.v);
      const bills = bill.type === 'invoice' ? groupBills(values, bill.hasGst) : [];
      const purchaseIds = new Map<string, string>();
      const itemOfRow: string[] = [];
      for (const g of bills) {
        let supplierId = suppliers.get(g.supplierName.toLowerCase());
        if (!supplierId) {
          supplierId = newId('p');
          await q.exec("INSERT INTO parties (id, tenant_id, branch_id, type, name, active) VALUES (?, ?, ?, 'supplier', ?, true)", [supplierId, tenantId, w.branch?.id ?? null, g.supplierName]);
          suppliers.set(g.supplierName.toLowerCase(), supplierId);
        }
        const same = await q.one<any>(
          "SELECT purchase_number, COALESCE(purchase_date, bdate) AS day FROM purchases WHERE tenant_id = ? AND supplier_id = ? AND lower(COALESCE(supplier_invoice_number, bill_no, '')) = lower(?) AND status <> 'voided' LIMIT 1",
          [tenantId, supplierId, g.invoiceNo],
        );
        if (same) throw conflict(`Invoice ${g.invoiceNo} from ${g.supplierName} is already recorded as ${same.purchaseNumber} on ${same.day}.`, 'DUPLICATE_PURCHASE');
        const id = newId('pur');
        const c = g.calc;
        const registered = bill.hasGst && (await q.one<any>("SELECT length(trim(COALESCE(gstin, ''))) >= 15 AS ok FROM parties WHERE id = ?", [supplierId]))?.ok;
        await q.exec(
          `INSERT INTO purchases (id, tenant_id, branch_id, supplier_id, purchase_number, bill_no, supplier_invoice_number, supplier_invoice_date, purchase_date, bdate, due_date, status,
             subtotal_minor, discount_minor, taxable_minor, tax_minor, cgst_minor, sgst_minor, igst_minor, itc_minor, round_off_minor, total_minor, paid_minor, balance_minor, note, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [
            id, tenantId, w.branch?.id ?? null, supplierId, await nextPurchaseNumber(q, tenantId, w.branch?.id ?? null), g.invoiceNo, g.invoiceNo, g.invoiceDate, today(), today(), bill.dueDate || null,
            c.subtotalMinor, c.discountMinor, c.taxableMinor, c.taxMinor, c.cgstMinor, c.sgstMinor, c.igstMinor, registered ? c.itcMinor : 0, c.roundOffMinor, c.totalMinor, c.totalMinor,
            `Bulk Upload Stock: ${fileName}`, userId,
          ],
        );
        purchaseIds.set(g.key, id);
      }

      for (const [i, row] of rows.entries()) {
        rowNo = row.rowNo;
        const v = row.v;
        const supplierId = v.supplierName ? suppliers.get(v.supplierName.toLowerCase()) ?? null : null;
        let target: Target | undefined;
        if (row.target === CREATE_NEW) {
          const key = `${v.productName.toLowerCase()}|${v.company?.toLowerCase() ?? ''}`;
          target = created.get(key);
          if (!target) {
            const cat = await resolveCategory(v.category);
            target = { id: newId('i'), name: v.productName, branchId: w.branch?.id ?? null, variantId: null };
            await q.exec(
              `INSERT INTO items (id, tenant_id, branch_id, name, sku, hsn, unit, category, category_id, subcategory_id, company, units_per_pack, loose_sale, stock_location,
                 pmbi_code, product_form, offer_percentage, mrp_minor, cost_minor, price_minor, loose_price_minor, preferred_supplier_id, import_id, active, deactivation_reason)
               VALUES (?, ?, ?, ?, ?, ?, 'pcs', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                target.id, tenantId, target.branchId, v.productName, generateUniqueShortSku(v.productName, skus, skus), v.hsn,
                cat.name, cat.id, cat.subId,
                v.company, v.unitsPerPack, true, v.stockLocation, v.pmbiCode, detectCategory(v.productName)?.form ?? (v.category?.split('/')[1]?.trim() || null), v.discount, v.mrpMinor, v.costMinor, v.priceMinor, v.loosePriceMinor ?? null, supplierId, importId,
                v.qtyMilli > 0, v.qtyMilli > 0 ? null : 'out_of_stock',
              ],
            );
            created.set(key, target);
          }
        } else {
          target = targets.get(row.target);
          if (!target) throw bad('The product this row is mapped to no longer exists. Go back to Step 1 and choose another.', 'VALIDATION');
          if (!firstValues.has(target.id)) firstValues.set(target.id, v);
        }
        touched.add(target.id);
        const branch = (w.all && target.branchId ? branches.get(target.branchId) : null) ?? w.branch;
        await insertBatch(q, { tenantId, userId, itemId: target.id, variantId: target.variantId, branch, importId, supplierId, v, bill: { purchaseId: v.qtyMilli > 0 ? purchaseIds.get(billKey(v)) ?? null : null, type: bill.type, hasGst: bill.hasGst } });
        itemOfRow.push(target.id);
        onProgress({ saved: i + 1, total: rows.length });
      }
      rowNo = undefined;

      if (bills.length > 0) {
        await q.exec(
          `INSERT INTO purchase_lines (id, tenant_id, branch_id, purchase_id, item_id, name, hsn, unit, qty_milli, billed_qty_milli, received_qty_milli, cost_minor, discount_minor, tax_rate_bp,
             taxable_minor, tax_minor, cgst_minor, sgst_minor, igst_minor, total_minor, batch_no, expiry)
           SELECT l.id, ?, ?, l.pid, l.item, l.name, l.hsn, 'pcs', l.qty, l.qty, l.qty, l.cost, l.disc, l.rate, l.taxable, l.tax, l.cgst, l.sgst, l.igst, l.total, l.batch, l.expiry
           FROM jsonb_to_recordset(?::jsonb) AS l(id text, pid text, item text, name text, hsn text, qty bigint, cost bigint, disc bigint, rate int, taxable bigint, tax bigint, cgst bigint, sgst bigint, igst bigint, total bigint, batch text, expiry text)`,
          [tenantId, w.branch?.id ?? null, JSON.stringify(bills.flatMap((g) => g.indexes.map((i, n) => {
            const l = g.calc.lines[n];
            const v = values[i];
            return {
              id: newId('prl'), pid: purchaseIds.get(g.key), item: itemOfRow[i], name: v.productName, hsn: v.hsn, qty: v.qtyMilli, cost: v.costMinor, disc: l.discountMinor, rate: l.taxRateBp,
              taxable: l.taxableMinor, tax: l.taxMinor, cgst: l.cgstMinor, sgst: l.sgstMinor, igst: l.igstMinor, total: l.totalMinor, batch: v.batchNo, expiry: v.expiry,
            };
          })))],
        );
      }

      // An existing product keeps everything it has; only details it never had are filled in.
      if (firstValues.size > 0) {
        const fill: object[] = [];
        for (const [id, v] of firstValues) {
          const current = targets.get(id)!.category ?? null;
          const merged = v.category ? mergeCategory(current, v.category) : current;
          const cat = merged && merged !== current ? await resolveCategory(merged) : null;
          fill.push({
            id, company: v.company, hsn: v.hsn, pack: v.unitsPerPack, loc: v.stockLocation, pmbi: v.pmbiCode, cost: v.costMinor, price: v.priceMinor, looseprice: v.loosePriceMinor ?? null, mrp: v.mrpMinor,
            form: detectCategory(v.productName)?.form ?? null, cat: cat?.name ?? null, catid: cat?.id ?? null, subid: cat?.subId ?? null,
          });
        }
        await q.exec(
          `UPDATE items AS i SET company = COALESCE(NULLIF(i.company, ''), n.company), hsn = COALESCE(NULLIF(i.hsn, ''), n.hsn),
             units_per_pack = COALESCE(i.units_per_pack, n.pack), stock_location = COALESCE(NULLIF(i.stock_location, ''), n.loc),
             pmbi_code = COALESCE(NULLIF(i.pmbi_code, ''), n.pmbi), cost_minor = CASE WHEN i.cost_minor > 0 THEN i.cost_minor ELSE n.cost END,
             product_form = COALESCE(NULLIF(i.product_form, ''), n.form), category = COALESCE(n.cat, i.category),
             category_id = COALESCE(n.catid, i.category_id), subcategory_id = COALESCE(n.subid, i.subcategory_id),
             price_minor = CASE WHEN i.price_minor > 0 THEN i.price_minor ELSE n.price END,
             loose_price_minor = CASE WHEN i.loose_price_minor IS NOT NULL AND i.loose_price_minor > 0 THEN i.loose_price_minor ELSE n.looseprice END,
             mrp_minor = CASE WHEN i.mrp_minor > 0 THEN i.mrp_minor ELSE n.mrp END, updated_at = now()
           FROM jsonb_to_recordset(?::jsonb) AS n(id text, company text, hsn text, pack int, loc text, pmbi text, cost bigint, price bigint, looseprice bigint, mrp bigint, form text, cat text, catid text, subid text)
           WHERE i.id = n.id AND i.tenant_id = ?`,
          [JSON.stringify(fill), tenantId],
        );
      }
      await syncItemStockStatus(q, tenantId, [...touched], w.all ? null : w.branch?.id);
      await audit(q, ctx, { action: 'stock.csv_import', entity: 'import', entityId: importId, detail: { fileName, purchaseType: bill.type, bills: bills.length, rows: rows.length, newProducts: created.size, mappedProducts: firstValues.size } });
    });
  } catch (err: any) {
    err.rowNo = rowNo;
    throw err;
  }
  onProgress(alreadySaved ? { done: true, saved: alreadySaved, alreadySaved: true } : { done: true, saved: rows.length });
}

// ── View Stocks ─────────────────────────────────────────────────────────────

const num = (v: unknown) => Number(v ?? 0);

const toBatch = (r: any): BatchInfo => ({
  id: r.id, batchNo: r.batchNo ?? null, expiry: r.expiry ?? null, unitsPerPack: num(r.unitsPerPack) || null, mrpMinor: num(r.mrpMinor), costMinor: num(r.costMinor),
  priceMinor: num(r.priceMinor), loosePriceMinor: r.loosePriceMinor != null ? num(r.loosePriceMinor) : null, gstBp: num(r.gstBp), costGstBp: r.billHasGst === false ? 0 : num(r.gstBp), location: r.location ?? null, supplierName: r.supplierName ?? null, invoiceNo: r.invoiceNo ?? null,
  invoiceDate: r.invoiceDate ?? null, createdAt: r.createdAt ?? null,
});

const toMove = (r: any): LedgerMove => ({
  qtyMilli: num(r.qtyMilli), day: r.day, kind: r.kind, batchId: r.refType === 'stock_batch' ? r.refId : null,
  batchNo: r.batchNo ?? null, expiry: r.expiry ?? null, costMinor: r.unitCostMinor == null ? null : num(r.unitCostMinor),
});

const ITEM_SQL = `
  SELECT i.id, i.name, i.hsn, i.company, i.composition, i.product_form, i.stock_location, i.units_per_pack, i.image_url, i.custom->>'image' AS custom_image,
         i.tax_rate_bp, i.active, COALESCE(c.name, i.category) AS category,
         COALESCE(NULLIF(i.mrp_minor, 0), v.mrp, i.price_minor) AS mrp_minor, COALESCE(NULLIF(i.cost_minor, 0), v.cost, 0) AS cost_minor,
         COALESCE(NULLIF(i.price_minor, 0), v.price, 0) AS price_minor, i.loose_price_minor, COALESCE(v.n, 0)::int AS variants
  FROM items i
  LEFT JOIN categories c ON c.id = i.category_id AND c.tenant_id = i.tenant_id
  LEFT JOIN (SELECT tenant_id, product_id, COUNT(*) AS n, ROUND(AVG(mrp_minor)) AS mrp, ROUND(AVG(cost_minor)) AS cost, ROUND(AVG(price_minor)) AS price
             FROM variants GROUP BY tenant_id, product_id) v ON v.product_id = i.id AND v.tenant_id = i.tenant_id
  WHERE i.tenant_id = ?`;

const MOVE_COLUMNS = `sm.item_id, sm.qty_milli, sm.kind, sm.ref_type, sm.ref_id, sm.batch_no, sm.expiry, sm.unit_cost_minor,
  to_char(sm.created_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day`;

const today = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

function productSummary(r: any, batches: BatchStock[]) {
  const cur = currentBatch(batches);
  const unitsPerPack = num(r.unitsPerPack) || cur?.unitsPerPack || 1;
  const expired = batches.filter((b) => b.expired && b.remainingMilli > 0);
  return {
    id: r.id as string, name: r.name as string, company: (r.company as string) ?? null, composition: (r.composition as string) ?? null,
    category: (r.category as string) ?? null, hsn: (r.hsn as string) ?? null, imageUrl: (r.imageUrl ?? r.customImage ?? null) as string | null,
    unitsPerPack, location: (cur?.location ?? r.stockLocation ?? null) as string | null, expiry: cur?.expiry ?? null,
    mrpMinor: cur?.mrpMinor || num(r.mrpMinor), costMinor: cur?.costMinor || num(r.costMinor), priceMinor: cur?.priceMinor || num(r.priceMinor),
    loosePriceMinor: (cur?.loosePriceMinor != null ? cur.loosePriceMinor : (r.loosePriceMinor != null ? num(r.loosePriceMinor) : Math.round((cur?.priceMinor || num(r.priceMinor)) / unitsPerPack))),
    gstBp: cur?.gstBp ?? 0,
    netRateMinor: netRate(cur?.costMinor || num(r.costMinor), cur?.costGstBp ?? 0),
    stockMilli: batches.reduce((s, b) => s + b.remainingMilli, 0), valueMinor: Math.round(stockValue(batches)),
    expiredBatches: expired.length, expiredMilli: expired.reduce((s, b) => s + b.remainingMilli, 0),
    canAddBatch: num(r.variants) <= 1,
  };
}

const ratesOf = (r: any) => ({ unitsPerPack: num(r.unitsPerPack) || null, mrpMinor: num(r.mrpMinor), costMinor: num(r.costMinor), priceMinor: num(r.priceMinor), loosePriceMinor: r.loosePriceMinor != null ? num(r.loosePriceMinor) : null, gstBp: num(r.taxRateBp), location: r.stockLocation ?? null });

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const list = map.get(key(r));
    if (list) list.push(r);
    else map.set(key(r), [r]);
  }
  return map;
}

const itemScope = (w: { branch: Branch | null; all: boolean }) =>
  w.all || !w.branch ? { sql: '', params: [] as unknown[] } : {
    sql: ' AND (i.branch_id = ? OR EXISTS (SELECT 1 FROM stock_moves x WHERE x.tenant_id = i.tenant_id AND x.item_id = i.id AND x.branch_id = ?))',
    params: [w.branch.id, w.branch.id] as unknown[],
  };

export function registerStockImport(r: Router) {
  // Product names for matching and searching in Step 1.
  r.get('/api/stock-import/catalog', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const w = await workingBranch(ctx);
    const mf = moveFilter(w, 'sm');
    const branchSql = w.all || !w.branch ? '' : ' AND (b.branch_id = ? OR b.branch_id IS NULL)';
    const purBranchSql = w.all || !w.branch ? '' : ' AND (p.branch_id = ? OR p.branch_id IS NULL)';
    const [rows, batches, moves, lastPurchases] = await Promise.all([
      loadTargets(ctx.db, tenantId, w),
      ctx.db.query<any>(`SELECT * FROM stock_batches b WHERE b.tenant_id = ?${branchSql} ORDER BY b.created_at`, [tenantId, ...(branchSql ? [w.branch!.id] : [])]),
      ctx.db.query<any>(`SELECT ${MOVE_COLUMNS} FROM stock_moves sm WHERE sm.tenant_id = ?${mf.sql} ORDER BY sm.created_at, sm.seq`, [tenantId, ...mf.params]),
      ctx.db.query<{ itemId: string; lastDate: string | null }>(
        `SELECT pl.item_id AS "itemId", MAX(p.bdate) AS "lastDate"
         FROM purchase_lines pl
         JOIN purchases p ON p.id = pl.purchase_id
         WHERE pl.tenant_id = ?${purBranchSql}
         GROUP BY pl.item_id`,
        [tenantId, ...(purBranchSql ? [w.branch!.id] : [])],
      ),
    ]);
    const batchesOf = groupBy(batches, (b) => b.itemId);
    const movesOf = groupBy(moves, (m) => m.itemId);
    const lastPurOf = new Map(lastPurchases.map((lp) => [lp.itemId, lp.lastDate]));
    const day = today();

    return {
      products: rows.map((p) => {
        const itemMoves = movesOf.get(p.id) ?? [];
        const stockBatches = batchStock(
          (batchesOf.get(p.id) ?? []).map(toBatch),
          itemMoves.map(toMove),
          ratesOf(p),
          day,
        );
        const cur = currentBatch(stockBatches);
        const stockMilli = stockBatches.reduce((s, b) => s + b.remainingMilli, 0);
        const moveLastDate = itemMoves
          .filter((m) => m.kind === 'purchase' || m.kind === 'opening')
          .reduce<string | null>((acc, m) => (!acc || m.day > acc ? m.day : acc), null);
        const purDate = lastPurOf.get(p.id) ?? null;
        const lastPurchasedDate = purDate && moveLastDate ? (purDate >= moveLastDate ? purDate : moveLastDate) : (purDate || moveLastDate);
        return {
          id: p.id,
          name: p.name,
          company: p.company ?? null,
          unitsPerPack: p.unitsPerPack ?? null,
          category: p.category ?? null,
          hsn: p.hsn || null,
          // A product added by an upload has its GST on the batches: the newest one counts.
          gstRate: (num(p.taxRateBp) || num((batchesOf.get(p.id) ?? []).filter((b) => num(b.gstBp) > 0).at(-1)?.gstBp)) / 100 || null,
          stockMilli,
          expiry: cur?.expiry ?? null,
          lastPurchasedDate,
          priceMinor: cur?.priceMinor || num(p.priceMinor) || null,
          loosePriceMinor: cur?.loosePriceMinor != null ? cur.loosePriceMinor : (p.loosePriceMinor != null ? num(p.loosePriceMinor) : null),
        };
      }),
    };
  });

  // Column styles of earlier imports, the newest of each.
  r.get('/api/stock-import/styles', requirePerm('items.write'), async (ctx) => {
    const rows = await ctx.db.query<{ mapping: SavedStyle }>(
      `SELECT mapping FROM (
         SELECT DISTINCT ON (mapping->>'style') mapping, created_at FROM imports
         WHERE tenant_id = ? AND kind = 'stock_csv' AND status = 'committed' AND mapping->>'style' IS NOT NULL
         ORDER BY mapping->>'style', created_at DESC) s
       ORDER BY created_at DESC LIMIT 200`,
      [ctx.user!.tenantId],
    );
    return { styles: rows.map((x) => x.mapping) };
  });

  // A PDF or photos of a supplier's bill. Reading takes a while, so it runs on and the page asks how far it is.
  r.post('/api/stock-import/read', requirePerm('items.write'), async (ctx) => {
    const files = V.arr(ctx.body?.files, 'Files', { min: 1, max: MAX_BILL_FILES }).map((f) => {
      const o = V.obj(f, 'File');
      const data = Buffer.from(V.str(o.data, 'File', { required: true, max: 24 * 1024 * 1024 }), 'base64');
      if (data.length < 100) throw bad('The file is empty.', 'VALIDATION');
      return { name: V.str(o.name, 'File name', { required: true, max: 255 }), data: new Uint8Array(data) };
    });
    if (files.reduce((s, f) => s + f.data.length, 0) > MAX_BILL_BYTES) throw bad('The file is too large (max 16 MB).', 'VALIDATION');
    const suppliers = await ctx.db.query<KnownSupplier>("SELECT name, gstin FROM parties WHERE tenant_id = ? AND type = 'supplier' AND active", [ctx.user!.tenantId]);
    const id = startReading(`${ctx.user!.tenantId}:${ctx.user!.id}`, files, suppliers.map((s) => ({ name: s.name, gstin: s.gstin })));
    if (!id) throw conflict('Other bills are being read at the moment. Please try again in a minute.');
    return { id };
  });

  r.get('/api/stock-import/read/:id', requirePerm('items.write'), async (ctx) => {
    const status = readingStatus(`${ctx.user!.tenantId}:${ctx.user!.id}`, ctx.params.id);
    if (!status) throw notFound('Bill');
    return status;
  });

  // Was a file with this name and number of rows imported before?
  r.get('/api/stock-import/check', requirePerm('items.write'), async (ctx) => {
    const p = await previousImport(ctx.db, ctx.user!.tenantId, V.str(ctx.query.fileName, 'File name', { required: true, max: 255 }), V.int(ctx.query.rowCount, 'Row count', { min: 1, required: true }));
    return { previous: p ? { importedAt: p.createdAt, saved: Number(p.accepted), userName: p.userName ?? null } : null };
  });

  // Saves row by row in ONE transaction and reports each row as a line of JSON. Any error undoes the whole import.
  r.post('/api/stock-import', requirePerm('items.write'), async (ctx) => {
    const rows = V.arr(ctx.body?.rows, 'Rows', { min: 1, max: 100_000 });
    if (rows.length > MAX_IMPORT_ROWS) throw bad(MAX_ROWS_MESSAGE, 'TOO_MANY_ROWS');
    const w = await workingBranch(ctx);
    const write = (p: ImportProgress) => {
      if (!ctx.res.headersSent) ctx.res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.write(JSON.stringify(p) + '\n');
    };
    try {
      await saveImport(ctx, w, write);
    } catch (err: any) {
      if (!(err instanceof HttpError)) console.error(JSON.stringify({ level: 'error', rid: ctx.requestId, path: '/api/stock-import', row: err.rowNo, error: String(err?.message ?? err) }));
      write({ error: String(err?.message || 'The import could not be saved'), rowNo: err.rowNo });
    }
    ctx.res.end();
  });

  // "+ Add New Batch" on View Stocks: the same fields as an upload row.
  r.post('/api/stocks/:id/batches', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const w = await workingBranch(ctx);
    const [target] = await loadTargets(ctx.db, tenantId, w, [ctx.params.id]);
    if (!target) throw notFound('Product');
    const v = readRow({ ...V.obj(ctx.body, 'Batch'), productName: target.name }, 'Batch');
    const branch = w.all && target.branchId ? await ctx.db.one<Branch>('SELECT id, code FROM branches WHERE id = ? AND tenant_id = ?', [target.branchId, tenantId]) : w.branch;
    const supplier = v.supplierName ? await ctx.db.one<any>("SELECT id FROM parties WHERE tenant_id = ? AND type = 'supplier' AND lower(trim(name)) = lower(?) LIMIT 1", [tenantId, v.supplierName]) : null;
    await ctx.db.tx(async (q) => {
      await insertBatch(q, { tenantId, userId: ctx.user!.id, itemId: target.id, variantId: target.variantId, branch: branch ?? null, importId: null, supplierId: supplier?.id ?? null, v });
      await syncItemStockStatus(q, tenantId, [target.id], branch?.id);
      await audit(q, ctx, { action: 'stock.batch_add', entity: 'item', entityId: target.id, detail: { name: target.name, batchNo: v.batchNo, qtyMilli: v.qtyMilli } });
    });
    return { ok: true };
  });

  // Update loose sale price on a specific medicine batch and keep item active loose price in sync.
  r.patch('/api/stocks/:id/batches/:batchId', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const w = await workingBranch(ctx);
    const mf = moveFilter(w, 'sm');
    const loosePriceMinor = V.int(ctx.body?.loosePriceMinor, 'Loose price', { min: 0, max: 1_000_000_000, required: true });
    const existing = await ctx.db.one<any>(
      'SELECT id, batch_no FROM stock_batches WHERE id = ? AND item_id = ? AND tenant_id = ? LIMIT 1',
      [ctx.params.batchId, ctx.params.id, tenantId],
    );
    if (!existing) throw notFound('Batch');

    await ctx.db.tx(async (q) => {
      await q.exec('UPDATE stock_batches SET loose_price_minor = ? WHERE id = ? AND item_id = ? AND tenant_id = ?', [loosePriceMinor, ctx.params.batchId, ctx.params.id, tenantId]);
      const itemData = await q.one<any>(`${ITEM_SQL} AND i.id = ?`, [tenantId, ctx.params.id]);
      if (itemData) {
        const branchSql = w.all || !w.branch ? '' : ' AND (b.branch_id = ? OR b.branch_id IS NULL)';
        const [records, moves] = await Promise.all([
          q.query<any>(`SELECT * FROM stock_batches b WHERE b.tenant_id = ? AND b.item_id = ?${branchSql}`, [tenantId, ctx.params.id, ...(branchSql ? [w.branch!.id] : [])]),
          q.query<any>(`SELECT ${MOVE_COLUMNS} FROM stock_moves sm WHERE sm.tenant_id = ? AND sm.item_id = ?${mf.sql} ORDER BY sm.created_at, sm.seq`, [tenantId, ctx.params.id, ...mf.params]),
        ]);
        const cur = currentBatch(batchStock(records.map(toBatch), moves.map(toMove), ratesOf(itemData), today()));
        const syncLooseMinor = cur?.loosePriceMinor != null ? cur.loosePriceMinor : loosePriceMinor;
        await q.exec('UPDATE items SET loose_price_minor = ?, updated_at = now() WHERE id = ? AND tenant_id = ?', [syncLooseMinor, ctx.params.id, tenantId]);
      }
      await audit(q, ctx, { action: 'stock.batch_loose_price', entity: 'stock_batch', entityId: ctx.params.batchId, detail: { itemId: ctx.params.id, batchNo: existing.batchNo ?? existing.batch_no, loosePriceMinor } });
    });
    return { ok: true, loosePriceMinor };
  });

  r.get('/api/stocks', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const w = await workingBranch(ctx);
    const scope = itemScope(w);
    const mf = moveFilter(w, 'sm');
    const branchSql = w.all || !w.branch ? '' : ' AND (b.branch_id = ? OR b.branch_id IS NULL)';
    const [items, batches, moves] = await Promise.all([
      ctx.db.query<any>(`${ITEM_SQL}${scope.sql} ORDER BY lower(i.name), i.id`, [tenantId, ...scope.params]),
      ctx.db.query<any>(`SELECT * FROM stock_batches b WHERE b.tenant_id = ?${branchSql}`, [tenantId, ...(branchSql ? [w.branch!.id] : [])]),
      ctx.db.query<any>(`SELECT ${MOVE_COLUMNS} FROM stock_moves sm WHERE sm.tenant_id = ?${mf.sql} ORDER BY sm.created_at, sm.seq`, [tenantId, ...mf.params]),
    ]);
    const batchesOf = groupBy(batches, (b) => b.itemId);
    const movesOf = groupBy(moves, (m) => m.itemId);
    const day = today();
    const products = items.map((i) => productSummary(i, batchStock((batchesOf.get(i.id) ?? []).map(toBatch), (movesOf.get(i.id) ?? []).map(toMove), ratesOf(i), day)));
    return { summary: { stockValueMinor: products.reduce((s, p) => s + p.valueMinor, 0), skuCount: products.length }, products };
  });

  r.get('/api/stocks/:id', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const w = await workingBranch(ctx);
    const scope = itemScope(w);
    const item = await ctx.db.one<any>(`${ITEM_SQL} AND i.id = ?${scope.sql}`, [tenantId, ctx.params.id, ...scope.params]);
    if (!item) throw notFound('Product');
    const id = item.id as string;
    const mf = moveFilter(w, 'sm');
    const inBranch = (alias: string) => (w.all || !w.branch ? { sql: '', params: [] as unknown[] } : { sql: ` AND (${alias}.branch_id = ? OR ${alias}.branch_id IS NULL)`, params: [w.branch.id] as unknown[] });
    const [bb, pb, sb] = [inBranch('b'), inBranch('p'), inBranch('inv')];

    const [records, moves, purchases, sales, timeline, substitutes, branchStock] = await Promise.all([
      ctx.db.query<any>(`SELECT * FROM stock_batches b WHERE b.tenant_id = ? AND b.item_id = ?${bb.sql}`, [tenantId, id, ...bb.params]),
      ctx.db.query<any>(`SELECT ${MOVE_COLUMNS} FROM stock_moves sm WHERE sm.tenant_id = ? AND sm.item_id = ?${mf.sql} ORDER BY sm.created_at, sm.seq`, [tenantId, id, ...mf.params]),
      ctx.db.query<any>(
        `SELECT pl.id, COALESCE(p.supplier_invoice_date, p.purchase_date, p.bdate) AS day, COALESCE(p.supplier_invoice_number, p.bill_no, p.purchase_number) AS invoice_no,
                s.name AS supplier_name, pl.batch_no, COALESCE(pl.received_qty_milli, pl.qty_milli) AS qty_milli, pl.cost_minor, pl.total_minor
         FROM purchase_lines pl JOIN purchases p ON p.id = pl.purchase_id LEFT JOIN parties s ON s.id = p.supplier_id
         WHERE pl.tenant_id = ? AND pl.item_id = ? AND p.status <> 'voided'${pb.sql} ORDER BY p.created_at DESC LIMIT 200`,
        [tenantId, id, ...pb.params],
      ),
      ctx.db.query<any>(
        `SELECT il.id, inv.bdate AS day, inv.number, inv.kind, COALESCE(inv.customer_name, pt.name) AS customer, il.name, il.qty_milli, il.price_minor, il.total_minor
         FROM invoice_lines il JOIN invoices inv ON inv.id = il.invoice_id LEFT JOIN parties pt ON pt.id = inv.party_id
         WHERE il.tenant_id = ? AND il.item_id = ? AND inv.status = 'posted'${sb.sql} ORDER BY inv.created_at DESC LIMIT 200`,
        [tenantId, id, ...sb.params],
      ),
      ctx.db.query<any>(
        `SELECT sm.id, sm.created_at, sm.kind, sm.qty_milli, sm.batch_no, COALESCE(sm.reason, sm.notes) AS note, u.name AS user_name
         FROM stock_moves sm LEFT JOIN users u ON u.id = sm.user_id WHERE sm.tenant_id = ? AND sm.item_id = ?${mf.sql} ORDER BY sm.created_at DESC, sm.seq DESC LIMIT 200`,
        [tenantId, id, ...mf.params],
      ),
      item.composition
        ? ctx.db.query<any>(
            `SELECT i.id, i.name, i.company, i.mrp_minor, i.price_minor, i.units_per_pack,
                    COALESCE((SELECT SUM(sm.qty_milli) FROM stock_moves sm WHERE sm.tenant_id = i.tenant_id AND sm.item_id = i.id${mf.sql}), 0) AS stock_milli
             FROM items i WHERE i.tenant_id = ? AND i.id <> ? AND lower(trim(i.composition)) = lower(trim(?))${scope.sql} ORDER BY stock_milli DESC, lower(i.name) LIMIT 100`,
            [...mf.params, tenantId, id, item.composition, ...scope.params],
          )
        : Promise.resolve([]),
      // Each branch can keep its own record of the same product, so branches are compared by name.
      w.all || ctx.user!.role === 'owner'
        ? ctx.db.query<any>(
            `SELECT b.id, b.name, COALESCE(SUM(sm.qty_milli), 0) AS stock_milli
             FROM branches b LEFT JOIN stock_moves sm ON sm.tenant_id = b.tenant_id AND UPPER(COALESCE(sm.location, '')) NOT IN ('DAMAGED', 'DEFECTIVE')
               AND (sm.branch_id = b.id OR (sm.branch_id IS NULL AND UPPER(sm.location) IN (UPPER(b.code), UPPER(b.id))))
               AND sm.item_id IN (SELECT i.id FROM items i WHERE i.tenant_id = ? AND lower(trim(i.name)) = lower(trim(?)))
             WHERE b.tenant_id = ? AND b.deleted_at IS NULL GROUP BY b.id, b.name ORDER BY b.name`,
            [tenantId, item.name, tenantId],
          )
        : Promise.resolve(null),
    ]);

    const batches = batchStock(records.map(toBatch), moves.map(toMove), ratesOf(item), today());
    const product = productSummary(item, batches);
    // Batches with a bill are already listed through Purchases.
    const billed = new Set(records.filter((x) => x.purchaseId).map((x) => x.id));
    const challans = new Set(records.filter((x) => x.purchaseType === 'challan').map((x) => x.id));
    const uploads = batches.filter((b) => !b.id.startsWith('ledger:') && !billed.has(b.id));
    const bought = [
      ...purchases.map((p) => ({ id: p.id, day: p.day ?? null, invoiceNo: p.invoiceNo ?? null, supplierName: p.supplierName ?? null, batchNo: p.batchNo ?? null, qtyMilli: num(p.qtyMilli), costMinor: num(p.costMinor), source: 'Purchase' })),
      ...uploads.map((b) => ({ id: b.id, day: b.invoiceDate ?? b.createdAt?.slice(0, 10) ?? null, invoiceNo: b.invoiceNo, supplierName: b.supplierName, batchNo: b.batchNo, qtyMilli: b.receivedMilli, costMinor: b.costMinor, source: challans.has(b.id) ? 'Delivery challan' : 'Stock upload' })),
    ].sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''));
    const distributors = [...groupBy(bought.filter((p) => p.supplierName), (p) => p.supplierName!.trim().toLowerCase()).values()].map((list) => ({
      name: list[0].supplierName!, times: list.length, qtyMilli: list.reduce((s, p) => s + p.qtyMilli, 0), lastDay: list[0].day, lastCostMinor: list[0].costMinor,
      bestCostMinor: Math.min(...list.map((p) => p.costMinor)),
    }));

    return {
      product,
      batches: batches.map((b) => ({ ...b, netRateMinor: netRate(b.costMinor, b.costGstBp), marginPct: saleMarginPct(b.costMinor, b.costGstBp, b.priceMinor) })),
      purchases: bought,
      sales: sales.map((s) => ({ id: s.id, day: s.day, number: s.number, isReturn: s.kind === 'credit_note', customer: s.customer ?? null, name: s.name, qtyMilli: num(s.qtyMilli), priceMinor: num(s.priceMinor), totalMinor: num(s.totalMinor) })),
      timeline: timeline.map((t) => ({ id: t.id, at: t.createdAt, kind: t.kind, qtyMilli: num(t.qtyMilli), batchNo: t.batchNo ?? null, note: t.note ?? null, userName: t.userName ?? null })),
      substitutes: substitutes.map((s) => ({ id: s.id, name: s.name, company: s.company ?? null, mrpMinor: num(s.mrpMinor), priceMinor: num(s.priceMinor), unitsPerPack: num(s.unitsPerPack) || 1, stockMilli: num(s.stockMilli) })),
      branchStock: branchStock?.map((b) => ({ id: b.id, name: b.name, stockMilli: num(b.stockMilli) })) ?? null,
      distributors,
    };
  });
}
