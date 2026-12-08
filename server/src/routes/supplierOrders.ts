import { requirePerm } from '../auth.ts';
import { resolveBranchScope } from '../branchScope.ts';
import { bad, notFound, HtmlResponse, V, type Router } from '../http.ts';
import { newId } from '../security.ts';
import { audit } from '../audit.ts';
import { fmtMoney } from '../../../shared/money.ts';

function escHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mapOrderRow(r: any) {
  return {
    id: r.id,
    branchId: r.branchId ?? r.branch_id ?? null,
    orderNumber: r.orderNumber ?? r.order_number,
    supplierId: r.supplierId ?? r.supplier_id ?? null,
    supplierName: r.supplierName ?? r.supplier_name,
    supplierPhone: r.supplierPhone ?? r.supplier_phone ?? null,
    status: (r.status || 'draft') as 'draft' | 'sent' | 'received' | 'cancelled',
    notes: r.notes ?? null,
    estimatedTotalMinor: Number(r.estimatedTotalMinor ?? r.estimated_total_minor ?? 0),
    purchaseId: r.purchaseId ?? r.purchase_id ?? null,
    lineCount: Number(r.lineCount ?? r.line_count ?? 0),
    totalPacks: Number(r.totalPacks ?? r.total_packs ?? 0),
    createdBy: r.createdBy ?? r.created_by ?? null,
    createdAt: r.createdAt ?? r.created_at,
    updatedAt: r.updatedAt ?? r.updated_at,
  };
}

function mapLineRow(l: any) {
  return {
    id: l.id,
    orderId: l.orderId ?? l.order_id,
    itemId: l.itemId ?? l.item_id ?? null,
    itemName: l.itemName ?? l.item_name,
    company: l.company ?? null,
    sku: l.sku ?? null,
    hsn: l.hsn ?? null,
    unitsPerPack: Number(l.unitsPerPack ?? l.units_per_pack ?? 1),
    orderPacks: Number(l.orderPacks ?? l.order_packs ?? 1),
    unitCostMinor: Number(l.unitCostMinor ?? l.unit_cost_minor ?? 0),
    lineTotalMinor: Number(l.lineTotalMinor ?? l.line_total_minor ?? 0),
  };
}

export function registerSupplierOrders(r: Router) {
  r.get('/api/supplier-orders', requirePerm('purchases'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const scope = await resolveBranchScope(ctx);
    const status = ctx.query.status;

    let sql = `
      SELECT
        o.*,
        COALESCE(agg.line_count, 0)::int AS line_count,
        COALESCE(agg.total_packs, 0)::int AS total_packs
      FROM supplier_orders o
      LEFT JOIN (
        SELECT order_id, COUNT(*)::int AS line_count, COALESCE(SUM(order_packs), 0)::int AS total_packs
        FROM supplier_order_lines
        GROUP BY order_id
      ) agg ON agg.order_id = o.id
      WHERE o.tenant_id = ?
    `;
    const params: unknown[] = [tenantId];

    if (!scope.isSuperAdminAll && scope.branchId) {
      sql += ` AND (o.branch_id = ? OR o.branch_id IS NULL)`;
      params.push(scope.branchId);
    }

    if (status && status !== 'ALL') {
      sql += ` AND o.status = ?`;
      params.push(status);
    }

    sql += ` ORDER BY o.created_at DESC LIMIT 200`;
    const rows = await ctx.db.query(sql, params);
    return { orders: rows.map(mapOrderRow) };
  });

  r.get('/api/supplier-orders/:id', requirePerm('purchases'), async (ctx) => {
    const order = await ctx.db.one<any>(
      `SELECT * FROM supplier_orders WHERE id = ? AND tenant_id = ?`,
      [ctx.params.id, ctx.user!.tenantId],
    );
    if (!order) throw notFound('Supplier order not found');

    const lines = await ctx.db.query(
      `SELECT * FROM supplier_order_lines WHERE order_id = ? ORDER BY id ASC`,
      [order.id],
    );
    return {
      order: mapOrderRow({ ...order, lineCount: lines.length }),
      lines: lines.map(mapLineRow),
    };
  });

  r.post('/api/supplier-orders', requirePerm('purchases'), async (ctx) => {
    const body = ctx.body as {
      supplierId?: string | null;
      supplierName?: string;
      supplierPhone?: string | null;
      notes?: string | null;
      status?: 'draft' | 'sent';
      lines?: Array<{
        itemId?: string | null;
        itemName: string;
        company?: string | null;
        sku?: string | null;
        hsn?: string | null;
        unitsPerPack?: number;
        orderPacks: number;
        unitCostMinor?: number;
      }>;
    };

    const rawLines = Array.isArray(body?.lines) ? body.lines : [];
    if (rawLines.length === 0) throw bad('Add at least one product to create a supplier order.');

    const tenantId = ctx.user!.tenantId;
    const scope = await resolveBranchScope(ctx);
    const branchId = scope.branchId || ctx.user!.branchId || null;

    let supplierId: string | null = body.supplierId ? String(body.supplierId).trim() : null;
    let supplierName = String(body.supplierName || '').trim();
    let supplierPhone = body.supplierPhone ? String(body.supplierPhone).trim() : null;

    if (supplierId) {
      const party = await ctx.db.one<any>(
        `SELECT id, name, phone FROM parties WHERE id = ? AND tenant_id = ?`,
        [supplierId, tenantId],
      );
      if (party) {
        supplierName = supplierName || party.name;
        supplierPhone = supplierPhone || party.phone || null;
      } else {
        supplierId = null;
      }
    }
    if (!supplierName) supplierName = 'General Supplier';

    const orderStatus = body.status === 'sent' ? 'sent' : 'draft';
    const orderId = newId('so');

    const countRow = await ctx.db.one<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM supplier_orders WHERE tenant_id = ?`,
      [tenantId],
    );
    const seq = Number(countRow?.cnt ?? 0) + 1;
    const orderNumber = `PO-${String(seq).padStart(4, '0')}`;

    const normalizedLines = rawLines.map((ln) => {
      const itemName = V.str(ln.itemName, 'itemName', { min: 1, max: 200 });
      const orderPacks = Math.max(1, Math.round(Number(ln.orderPacks) || 1));
      const unitsPerPack = Math.max(1, Math.round(Number(ln.unitsPerPack) || 1));
      const unitCostMinor = Math.max(0, Math.round(Number(ln.unitCostMinor) || 0));
      const lineTotalMinor = orderPacks * unitCostMinor;
      return {
        id: newId('sol'),
        itemId: ln.itemId ? String(ln.itemId) : null,
        itemName,
        company: ln.company ? String(ln.company) : null,
        sku: ln.sku ? String(ln.sku) : null,
        hsn: ln.hsn ? String(ln.hsn) : null,
        unitsPerPack,
        orderPacks,
        unitCostMinor,
        lineTotalMinor,
      };
    });

    const estimatedTotalMinor = normalizedLines.reduce((s, l) => s + l.lineTotalMinor, 0);

    await ctx.db.tx(async (q) => {
      await q.exec(
        `INSERT INTO supplier_orders (
          id, tenant_id, branch_id, order_number, supplier_id, supplier_name, supplier_phone,
          status, notes, estimated_total_minor, created_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          tenantId,
          branchId,
          orderNumber,
          supplierId,
          supplierName,
          supplierPhone,
          orderStatus,
          body.notes ? String(body.notes).trim() : null,
          estimatedTotalMinor,
          ctx.user!.name || ctx.user!.id,
        ],
      );

      for (const l of normalizedLines) {
        await q.exec(
          `INSERT INTO supplier_order_lines (
            id, order_id, item_id, item_name, company, sku, hsn, units_per_pack, order_packs, unit_cost_minor, line_total_minor
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            l.id,
            orderId,
            l.itemId,
            l.itemName,
            l.company,
            l.sku,
            l.hsn,
            l.unitsPerPack,
            l.orderPacks,
            l.unitCostMinor,
            l.lineTotalMinor,
          ],
        );
      }

      await audit(q, ctx, {
        action: 'supplier_order.create',
        entity: 'supplier_order',
        entityId: orderId,
        detail: { orderNumber, supplierName, lines: normalizedLines.length, estimatedTotalMinor },
      });
    });

    const created = await ctx.db.one<any>(`SELECT * FROM supplier_orders WHERE id = ?`, [orderId]);
    return {
      order: mapOrderRow({
        ...created,
        lineCount: normalizedLines.length,
        totalPacks: normalizedLines.reduce((s, l) => s + l.orderPacks, 0),
      }),
      lines: normalizedLines,
    };
  });

  r.patch('/api/supplier-orders/:id/status', requirePerm('purchases'), async (ctx) => {
    const body = ctx.body as { status?: string };
    const nextStatus = String(body?.status || '').trim();
    if (!['draft', 'sent', 'received', 'cancelled'].includes(nextStatus)) {
      throw bad('Invalid status. Must be draft, sent, received, or cancelled.');
    }

    const existing = await ctx.db.one<any>(
      `SELECT * FROM supplier_orders WHERE id = ? AND tenant_id = ?`,
      [ctx.params.id, ctx.user!.tenantId],
    );
    if (!existing) throw notFound('Supplier order not found');

    await ctx.db.exec(
      `UPDATE supplier_orders SET status = ?, updated_at = now() WHERE id = ? AND tenant_id = ?`,
      [nextStatus, existing.id, ctx.user!.tenantId],
    );

    const updated = await ctx.db.one<any>(`SELECT * FROM supplier_orders WHERE id = ?`, [existing.id]);
    return { order: mapOrderRow(updated) };
  });

  r.get('/api/supplier-orders/:id/print', requirePerm('purchases'), async (ctx) => {
    const tenantId = ctx.user!.tenantId;
    const order = await ctx.db.one<any>(
      `SELECT * FROM supplier_orders WHERE id = ? AND tenant_id = ?`,
      [ctx.params.id, tenantId],
    );
    if (!order) throw notFound('Supplier order not found');

    const lines = await ctx.db.query(
      `SELECT * FROM supplier_order_lines WHERE order_id = ? ORDER BY id ASC`,
      [order.id],
    );
    const tenant = await ctx.db.one<any>(
      `SELECT name, gstin, address, phone FROM tenants WHERE id = ?`,
      [tenantId],
    );

    const o = mapOrderRow(order);
    const mappedLines = lines.map(mapLineRow);
    const totalPacks = mappedLines.reduce((s, l) => s + l.orderPacks, 0);
    const createdDate = o.createdAt
      ? new Date(o.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
      : '';

    const rowsHtml = mappedLines
      .map(
        (l, idx) => `
        <tr>
          <td style="text-align:center;color:#746D75;">${idx + 1}</td>
          <td>
            <div style="font-weight:600;color:#302A31;">${escHtml(l.itemName)}</div>
            <div style="font-size:11px;color:#746D75;">${[l.company, l.sku ? `SKU: ${l.sku}` : null, l.hsn ? `HSN: ${l.hsn}` : null].filter(Boolean).map(escHtml).join(' • ')}</div>
          </td>
          <td style="text-align:center;">${l.unitsPerPack}'s</td>
          <td style="text-align:right;font-weight:700;color:#49364A;">${l.orderPacks}</td>
          <td style="text-align:right;">${l.unitCostMinor > 0 ? escHtml(fmtMoney(l.unitCostMinor)) : '—'}</td>
          <td style="text-align:right;font-weight:600;">${l.lineTotalMinor > 0 ? escHtml(fmtMoney(l.lineTotalMinor)) : '—'}</td>
        </tr>`,
      )
      .join('');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Purchase Order ${escHtml(o.orderNumber)}</title>
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Inter', system-ui, -apple-system, sans-serif; color: #302A31; background: #fff; margin: 0; padding: 24px; }
  .po-wrap { max-width: 800px; margin: 0 auto; border: 1px solid #E8E3E8; border-radius: 12px; padding: 28px; }
  .po-head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #49364A; padding-bottom: 16px; margin-bottom: 20px; }
  .po-badge { display: inline-block; background: #EAE5EA; color: #49364A; font-weight: 700; font-size: 12px; padding: 4px 10px; border-radius: 999px; letter-spacing: 0.04em; }
  .po-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 20px; background: #FAF9FA; border: 1px solid #E8E3E8; border-radius: 10px; padding: 14px 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { background: #F4F0F4; color: #49364A; text-transform: uppercase; font-size: 11px; letter-spacing: 0.04em; padding: 10px 8px; border-bottom: 1px solid #DDD6DE; text-align: left; }
  td { padding: 10px 8px; border-bottom: 1px solid #F0ECF0; vertical-align: middle; }
  .po-totals { display: flex; justify-content: space-between; align-items: center; margin-top: 18px; padding-top: 14px; border-top: 2px solid #EAE5EA; }
  .print-btn { background: #49364A; color: #fff; border: none; border-radius: 8px; padding: 8px 18px; font-weight: 600; cursor: pointer; font-size: 13px; }
  @media print { .no-print { display: none !important; } body { padding: 0; } .po-wrap { border: none; padding: 0; } }
</style>
</head>
<body>
  <div class="no-print" style="max-width:800px;margin:0 auto 14px;display:flex;justify-content:flex-end;gap:10px;">
    <button class="print-btn" onclick="window.print()">Print / Save PDF</button>
  </div>
  <div class="po-wrap">
    <div class="po-head">
      <div>
        <div class="po-badge">STOCK REFILL / PURCHASE ORDER</div>
        <h1 style="margin:8px 0 4px;font-size:22px;color:#302A31;">${escHtml(tenant?.name || 'Atriowings Pharmacy')}</h1>
        <div style="font-size:12px;color:#746D75;">${[tenant?.address, tenant?.phone ? `Ph: ${tenant.phone}` : null, tenant?.gstin ? `GSTIN: ${tenant.gstin}` : null].filter(Boolean).map(escHtml).join(' • ')}</div>
      </div>
      <div style="text-align:right;">
        <div style="font-size:18px;font-weight:800;color:#49364A;">${escHtml(o.orderNumber)}</div>
        <div style="font-size:12px;color:#746D75;margin-top:4px;">Date: ${escHtml(createdDate)}</div>
        <div style="font-size:11px;color:#746D75;text-transform:uppercase;margin-top:2px;">Status: ${escHtml(o.status)}</div>
      </div>
    </div>

    <div class="po-meta">
      <div>
        <div style="font-size:11px;font-weight:700;color:#746D75;text-transform:uppercase;">To Supplier / Distributor</div>
        <div style="font-size:15px;font-weight:700;color:#302A31;margin-top:4px;">${escHtml(o.supplierName)}</div>
        ${o.supplierPhone ? `<div style="font-size:12px;color:#746D75;margin-top:2px;">Phone: ${escHtml(o.supplierPhone)}</div>` : ''}
      </div>
      <div>
        <div style="font-size:11px;font-weight:700;color:#746D75;text-transform:uppercase;">Order Summary</div>
        <div style="font-size:13px;color:#302A31;margin-top:4px;">Items: <strong>${mappedLines.length}</strong> &bull; Total Packs: <strong>${totalPacks}</strong></div>
        ${o.notes ? `<div style="font-size:12px;color:#746D75;margin-top:4px;">Note: ${escHtml(o.notes)}</div>` : ''}
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:36px;text-align:center;">#</th>
          <th>Product / Medicine</th>
          <th style="text-align:center;">Pack</th>
          <th style="text-align:right;">Order Qty (Packs)</th>
          <th style="text-align:right;">Est. Rate</th>
          <th style="text-align:right;">Est. Amount</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="po-totals">
      <div style="font-size:12px;color:#746D75;">Please supply fresh batches with maximum expiry.</div>
      <div style="text-align:right;">
        <div style="font-size:11px;color:#746D75;text-transform:uppercase;">Estimated Order Value</div>
        <div style="font-size:20px;font-weight:800;color:#49364A;">${escHtml(fmtMoney(o.estimatedTotalMinor))}</div>
      </div>
    </div>
  </div>
</body>
</html>`;

    return new HtmlResponse(html);
  });
}
