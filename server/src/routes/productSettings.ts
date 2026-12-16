import { requirePerm } from '../auth.ts';
import { audit } from '../audit.ts';
import { resolveBranchScope } from '../branchScope.ts';
import type { Queryable } from '../db/index.ts';
import { bad, notFound, V, type Ctx, type Router } from '../http.ts';
import { discountError, STOCK_LOCATION_MAX } from '../../../shared/productSettings.ts';
import { buildBranchAssociationClause } from './items.ts';

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function formatSettings(r: any) {
  return {
    id: r.id as string,
    name: r.name as string,
    branchId: r.branchId ?? null,
    imageUrl: r.imageUrl ?? r.customImage ?? null,
    barcode: r.barcode ?? null,
    unit: r.unit,
    company: r.company ?? null,
    composition: r.composition ?? null,
    productForm: r.productForm ?? null,
    stockLocation: r.stockLocation ?? null,
    category: r.categoryName ?? r.category ?? null,
    categoryId: r.categoryId ?? null,
    subcategory: r.subcategoryName ?? null,
    subcategoryId: r.subcategoryId ?? null,
    looseSale: Boolean(r.looseSale),
    unitsPerPack: num(r.unitsPerPack),
    shortageCalculation: r.shortageCalculation as 'consider' | 'ignore',
    minSaleDiscount: num(r.minSaleDiscount),
    maxSaleDiscount: num(r.maxSaleDiscount),
    discount: Number(r.offerPercentage ?? 0),
    sellOnline: Boolean(r.sellOnline),
    onlineDiscount: num(r.onlineDiscount),
    preferredSupplierId: r.preferredSupplierId ?? null,
    preferredSupplierName: r.supplierName ?? null,
    reorderMilli: Number(r.reorderMilli ?? 0),
    costMinor: Number(r.effCostMinor ?? 0),
    priceMinor: Number(r.effPriceMinor ?? 0),
  };
}

/** Limits a query on `items i` to the products of the branch the user is working in. */
async function branchClause(ctx: Ctx): Promise<{ sql: string; params: unknown[] }> {
  const scope = await resolveBranchScope(ctx);
  if (scope.isSuperAdminAll || !scope.branchId) return { sql: '', params: [] };
  const br = await ctx.db.one<{ id: string; code: string }>(
    'SELECT id, code FROM branches WHERE tenant_id = ? AND id = ?',
    [ctx.user!.tenantId, scope.branchId],
  );
  const assoc = buildBranchAssociationClause(scope.branchId, br?.code ?? scope.branchId);
  return { sql: ` AND ${assoc.sql}`, params: assoc.params };
}

// A product sold in variants can have its rates only on the variants: use their average when the product has none.
const listSql = (where: string) => `
  SELECT i.id, i.name, i.branch_id, i.image_url, i.custom->>'image' AS custom_image, i.barcode, i.unit,
         i.company, i.composition,
         COALESCE(NULLIF(TRIM(i.product_form), ''), NULLIF(TRIM(c_sub.name), '')) AS product_form,
         COALESCE(NULLIF(TRIM(i.stock_location), ''), NULLIF(TRIM(sb.location), '')) AS stock_location,
         i.category, i.category_id, i.subcategory_id,
         i.loose_sale, COALESCE(i.units_per_pack, sb.units_per_pack) AS units_per_pack, i.shortage_calculation, i.min_sale_discount, i.max_sale_discount,
         i.offer_percentage, i.sell_online, i.online_discount, i.preferred_supplier_id, i.reorder_milli,
         c_main.name AS category_name, c_sub.name AS subcategory_name,
         COALESCE(p.name, NULLIF(TRIM(sb.supplier_name), '')) AS supplier_name,
         CASE WHEN i.cost_minor > 0 AND i.price_minor > 0 THEN i.cost_minor ELSE COALESCE(v.cost, i.cost_minor) END AS eff_cost_minor,
         CASE WHEN i.cost_minor > 0 AND i.price_minor > 0 THEN i.price_minor ELSE COALESCE(v.price, i.price_minor) END AS eff_price_minor
  FROM items i
  LEFT JOIN categories c_main ON c_main.id = i.category_id AND c_main.tenant_id = i.tenant_id
  LEFT JOIN categories c_sub ON c_sub.id = i.subcategory_id AND c_sub.tenant_id = i.tenant_id
  LEFT JOIN parties p ON p.id = i.preferred_supplier_id AND p.tenant_id = i.tenant_id
  LEFT JOIN LATERAL (
    SELECT sb.location, sb.supplier_name, sb.units_per_pack
    FROM stock_batches sb
    WHERE sb.item_id = i.id AND sb.tenant_id = i.tenant_id
    ORDER BY sb.created_at DESC
    LIMIT 1
  ) sb ON true
  LEFT JOIN (
    SELECT tenant_id, product_id, AVG(cost_minor) AS cost, AVG(price_minor) AS price
    FROM variants WHERE cost_minor > 0 AND price_minor > 0
    GROUP BY tenant_id, product_id
  ) v ON v.product_id = i.id AND v.tenant_id = i.tenant_id
  WHERE i.tenant_id = ?${where}
  ORDER BY lower(i.name), i.id`;

const pct = (v: unknown, label: string): number | null => {
  if (v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw bad(`${label} must be a number`, 'VALIDATION');
  return Math.round(n * 100) / 100;
};

/**
 * Turns the fields that are present in `b` into SET clauses. A field that is absent is never mentioned in the
 * UPDATE, so it cannot change.
 */
async function buildChanges(q: Queryable, tenantId: string, b: Record<string, unknown>) {
  const set: string[] = [];
  const params: unknown[] = [];
  const detail: Record<string, unknown> = {};
  const add = (column: string, key: string, value: unknown) => {
    set.push(`${column} = ?`);
    params.push(value);
    detail[key] = value;
  };
  const has = (k: string) => b[k] !== undefined;

  if (has('company')) add('company', 'company', V.optStr(b.company, 'Company', 120));
  if (has('composition')) add('composition', 'composition', V.optStr(b.composition, 'Composition', 300));
  if (has('productForm')) add('product_form', 'productForm', V.optStr(b.productForm, 'Product Form', 60));
  if (has('stockLocation')) add('stock_location', 'stockLocation', V.optStr(b.stockLocation, 'Location', STOCK_LOCATION_MAX));
  if (has('imageUrl')) {
    const url = V.optStr(b.imageUrl, 'Image', 1_000_000);
    if (url && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url) && !/^https?:\/\//i.test(url)) throw bad('The image must be a JPG, PNG or WEBP picture.', 'VALIDATION', { field: 'imageUrl' });
    add('image_url', 'imageUrl', url);
    detail.imageUrl = url ? 'changed' : 'removed'; // keep the picture itself out of the audit log
  }
  if (has('looseSale')) add('loose_sale', 'looseSale', V.bool(b.looseSale));
  if (has('unitsPerPack')) {
    const u = b.unitsPerPack === null || b.unitsPerPack === '' ? null : V.int(b.unitsPerPack, 'Units per pack', { min: 1, max: 1000 });
    add('units_per_pack', 'unitsPerPack', u);
  }
  if (has('shortageCalculation')) {
    add('shortage_calculation', 'shortageCalculation', V.oneOf(b.shortageCalculation, 'Shortage Calculation', ['consider', 'ignore'] as const));
  }
  if (has('sellOnline')) add('sell_online', 'sellOnline', V.bool(b.sellOnline));
  if (has('reorderMilli')) add('reorder_milli', 'reorderMilli', V.int(b.reorderMilli, 'Reorder level', { min: 0 }));

  const discounts = {
    minSaleDiscount: has('minSaleDiscount') ? pct(b.minSaleDiscount, 'Min Sale Discount') : undefined,
    maxSaleDiscount: has('maxSaleDiscount') ? pct(b.maxSaleDiscount, 'Max Sale Discount') : undefined,
    onlineDiscount: has('onlineDiscount') ? pct(b.onlineDiscount, 'Online Discount') : undefined,
  };
  const err = discountError(discounts);
  if (err) throw bad(err, 'VALIDATION');
  if (discounts.minSaleDiscount !== undefined) add('min_sale_discount', 'minSaleDiscount', discounts.minSaleDiscount);
  if (discounts.maxSaleDiscount !== undefined) add('max_sale_discount', 'maxSaleDiscount', discounts.maxSaleDiscount);
  if (discounts.onlineDiscount !== undefined) add('online_discount', 'onlineDiscount', discounts.onlineDiscount);

  if (has('preferredSupplierId')) {
    const id = V.optStr(b.preferredSupplierId, 'Preferred Distributor', 60);
    if (id && !(await q.one("SELECT id FROM parties WHERE id = ? AND tenant_id = ? AND type = 'supplier'", [id, tenantId]))) {
      throw bad('The selected distributor no longer exists.', 'VALIDATION', { field: 'preferredSupplierId' });
    }
    add('preferred_supplier_id', 'preferredSupplierId', id);
  }

  if (has('categoryId')) {
    const id = V.str(b.categoryId, 'Category', { required: true, max: 60 });
    const cat = await q.one<any>(
      `SELECT c.id, c.name, p.id AS parent_id, p.name AS parent_name
       FROM categories c LEFT JOIN categories p ON p.id = c.parent_id AND p.tenant_id = c.tenant_id
       WHERE c.id = ? AND c.tenant_id = ?`,
      [id, tenantId],
    );
    if (!cat) throw bad('The selected category no longer exists.', 'VALIDATION', { field: 'categoryId' });
    if (cat.parentId) {
      // Same shape the product form saves: main category in category/category_id, the chosen one in subcategory_id.
      add('category_id', 'categoryId', cat.parentId);
      add('category', 'category', cat.parentName);
      add('subcategory_id', 'subcategoryId', cat.id);
    } else {
      // Keep a product's subcategory when it already belongs to this main category.
      set.push('subcategory_id = CASE WHEN category_id = ? THEN subcategory_id ELSE NULL END');
      params.push(cat.id);
      add('category_id', 'categoryId', cat.id);
      add('category', 'category', cat.name);
    }
  }
  return { set, params, detail };
}

/** Updates every listed product or none of them. Must run inside a transaction. */
async function applySettings(
  q: Queryable,
  tenantId: string,
  ids: string[],
  body: Record<string, unknown>,
  scope: { sql: string; params: unknown[] },
) {
  const { set, params, detail } = await buildChanges(q, tenantId, body);
  if (set.length === 0) throw bad('Change at least one setting before applying.', 'VALIDATION');

  const updated = await q.exec(
    `UPDATE items AS i SET ${set.join(', ')}, updated_at = now() WHERE i.tenant_id = ? AND i.id = ANY(?)${scope.sql}`,
    [...params, tenantId, ids, ...scope.params],
  );
  if (updated !== ids.length) {
    throw bad(`${ids.length - updated} of the selected products could not be found. Nothing was changed. Please reload the list.`, 'NOT_FOUND');
  }

  // Filling only Min or only Max can cross the value a product already has.
  if (body.minSaleDiscount !== undefined || body.maxSaleDiscount !== undefined) {
    const crossed = await q.query<{ name: string }>(
      'SELECT name FROM items WHERE tenant_id = ? AND id = ANY(?) AND min_sale_discount > max_sale_discount ORDER BY name',
      [tenantId, ids],
    );
    if (crossed.length > 0) {
      const more = crossed.length > 1 ? ` and ${crossed.length - 1} more` : '';
      throw bad(`Min Sale Discount cannot be greater than Max Sale Discount (${crossed[0].name}${more}). Nothing was changed.`, 'VALIDATION');
    }
  }
  return detail;
}

export function registerProductSettings(r: Router) {
  // Every product in scope, with no page limit: the page filters and "select all" work on the full list.
  r.get('/api/product-settings', requirePerm('items.write'), async (ctx) => {
    const scope = await branchClause(ctx);
    const rows = await ctx.db.query(listSql(scope.sql), [ctx.user!.tenantId, ...scope.params]);
    return { products: rows.map(formatSettings) };
  });

  r.patch('/api/product-settings/bulk', requirePerm('items.write'), async (ctx) => {
    const b = ctx.body ?? {};
    const tenantId = ctx.user!.tenantId;
    const ids = [...new Set(
      V.arr(b.ids, 'Selected products', { min: 1, max: 50_000 }).map((id) => V.str(id, 'Product', { required: true, max: 60 })),
    )];
    const changes = V.obj(b.changes, 'Changes');
    // Per-product details are not part of a bulk update.
    for (const k of ['company', 'composition', 'unitsPerPack', 'reorderMilli', 'imageUrl']) {
      if (changes[k] !== undefined) throw bad(`"${k}" cannot be changed in a bulk update.`, 'VALIDATION');
    }
    const scope = await branchClause(ctx);
    await ctx.db.tx(async (q) => {
      const detail = await applySettings(q, tenantId, ids, changes, scope);
      await audit(q, ctx, { action: 'item.settings_bulk_update', entity: 'item', detail: { count: ids.length, ids, changes: detail } });
    });
    return { ok: true, updated: ids.length };
  });

  r.post('/api/product-settings/bulk-delete', requirePerm('items.write'), async (ctx) => {
    const b = ctx.body ?? {};
    const tenantId = ctx.user!.tenantId;
    const ids = [...new Set(
      V.arr(b.ids, 'Selected products', { min: 1, max: 50_000 }).map((id) => V.str(id, 'Product', { required: true, max: 60 })),
    )];
    const scope = await branchClause(ctx);
    const existing = await ctx.db.query<{ id: string; name: string }>(
      `SELECT i.id, i.name FROM items i WHERE i.tenant_id = ? AND i.id = ANY(?)${scope.sql}`,
      [tenantId, ids, ...scope.params],
    );
    const validIds = existing.map((x) => x.id);
    if (validIds.length === 0) throw notFound('Products');

    await ctx.db.tx(async (q) => {
      await q.exec('UPDATE invoice_lines SET item_id = NULL WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('UPDATE purchase_lines SET item_id = NULL WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('UPDATE wholesale_invoice_lines SET item_id = NULL WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('UPDATE stock_transfer_lines SET item_id = NULL WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM supplier_replacements WHERE (original_item_id = ANY(?) OR replacement_item_id = ANY(?)) AND tenant_id = ?', [validIds, validIds, tenantId]);
      await q.exec('DELETE FROM supplier_return_lines WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM damaged_stock WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM stock_adjustments WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM stock_count_lines WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM stock_moves WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM product_barcodes WHERE product_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM stock_batches WHERE item_id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await q.exec('DELETE FROM items WHERE id = ANY(?) AND tenant_id = ?', [validIds, tenantId]);
      await audit(q, ctx, {
        action: 'item.settings_bulk_delete',
        entity: 'item',
        detail: { count: validIds.length, ids: validIds, names: existing.map((x) => x.name) },
      });
    });
    return { ok: true, deleted: validIds.length, ids: validIds };
  });

  r.patch('/api/product-settings/:id', requirePerm('items.write'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const id = ctx.params.id;
    const scope = await branchClause(ctx);
    const exists = await ctx.db.one(`SELECT i.id FROM items i WHERE i.id = ? AND i.tenant_id = ?${scope.sql}`, [id, tenantId, ...scope.params]);
    if (!exists) throw notFound('Product');
    await ctx.db.tx(async (q) => {
      const detail = await applySettings(q, tenantId, [id], V.obj(ctx.body, 'Changes'), scope);
      await audit(q, ctx, { action: 'item.settings_update', entity: 'item', entityId: id, detail });
    });
    const row = await ctx.db.one(listSql(' AND i.id = ?'), [tenantId, id]);
    return { product: formatSettings(row) };
  });
}
