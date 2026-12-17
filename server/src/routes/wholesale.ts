import { requireFeature, requireUser } from '../auth.ts';
import { audit } from '../audit.ts';
import { resolveBranchScope } from '../branchScope.ts';
import { j, type Queryable } from '../db/index.ts';
import { bad, conflict, FileResponse, forbidden, HtmlResponse, notFound, V, type Ctx, type Router } from '../http.ts';
import { newId } from '../security.ts';
import {
  assertBranchStockAvailable,
  resolveCanonicalBranch,
  syncItemStockStatus,
} from '../services/stockStatus.ts';
import { batchesAt, pickBatches, ShortStock, type Pick } from '../services/transferBatches.ts';
import { generateWholesaleBillPdf } from '../services/wholesaleBillPdf.ts';
import { detectInterstate, extractStateCode } from '../../../shared/wholesaleCalculations.ts';
import { renderWholesaleBillDoc, type WholesaleBillInput } from '../../../shared/wholesaleBill.ts';
import { qrSvg, upiUri } from '../../../shared/qr.ts';

function assertWholesaleRole(ctx: Ctx) {
  if (!ctx.user || ctx.user.role === 'cashier') {
    throw forbidden('Cashiers do not have access to Wholesale B2B Billing.');
  }
}

function toKolkataYMD(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "2026-12-17" -> "17 Dec 2026". */
function ymdText(ymd: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? ''));
  if (!m) return String(ymd ?? '');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

function jsonObj(v: unknown): Record<string, any> {
  if (v && typeof v === 'object') return v as Record<string, any>;
  if (typeof v === 'string') {
    try {
      const o = JSON.parse(v);
      return o && typeof o === 'object' ? o : {};
    } catch {
      return {};
    }
  }
  return {};
}

function resolveDateRange(
  presetRaw?: string,
  fromRaw?: string,
  toRaw?: string,
): { from: string | null; to: string | null } {
  const preset = String(presetRaw || 'all').toLowerCase();
  const now = new Date();
  const today = toKolkataYMD(now);
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'yesterday') {
    const y = new Date(now.getTime() - 86_400_000);
    const yd = toKolkataYMD(y);
    return { from: yd, to: yd };
  }
  if (preset === 'week') {
    const start = new Date(now.getTime() - 6 * 86_400_000);
    return { from: toKolkataYMD(start), to: today };
  }
  if (preset === 'month') {
    return { from: `${today.slice(0, 7)}-01`, to: today };
  }
  if (preset === 'lastmonth') {
    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    const mm = String(pm).padStart(2, '0');
    return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(last).padStart(2, '0')}` };
  }
  if (preset === 'fy') {
    // Indian financial year: 1 April to 31 March.
    const y = Number(today.slice(0, 4));
    const startYear = Number(today.slice(5, 7)) >= 4 ? y : y - 1;
    return { from: `${startYear}-04-01`, to: today };
  }
  if (preset === 'custom') {
    return {
      from: fromRaw && /^\d{4}-\d{2}-\d{2}$/.test(fromRaw) ? fromRaw : null,
      to: toRaw && /^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? toRaw : null,
    };
  }
  return { from: null, to: null };
}

async function resolveShopWholesaleProfile(db: Queryable, tenantId: string) {
  const shop = await db.one<any>('SELECT * FROM tenants WHERE id = ?', [tenantId]);
  let profiles: any = shop?.invoiceProfiles ?? shop?.invoice_profiles ?? null;
  if (typeof profiles === 'string') {
    try {
      profiles = JSON.parse(profiles);
    } catch {
      profiles = null;
    }
  }
  const wholesaleGstin = profiles?.wholesale?.gstin || shop?.gstin || null;
  const shopStateCode =
    extractStateCode(wholesaleGstin, shop?.stateCode ?? shop?.state_code) || '33';
  const invoicePrefix = String(profiles?.wholesale?.invoicePrefix || 'WH').trim().toUpperCase() || 'WH';
  const ws = profiles?.wholesale || {};
  const rt = profiles?.retail || {};
  const custom = jsonObj(shop?.custom);
  const pick = (...vals: unknown[]) => {
    for (const v of vals) if (typeof v === 'string' && v.trim()) return v.trim();
    return null;
  };
  return {
    name: ws.businessName || ws.displayName || shop?.wholesaleBusinessName || shop?.name || 'Store',
    phone: ws.phone || shop?.phone || null,
    email: pick(ws.email, shop?.email),
    address: ws.address || shop?.address || null,
    gstin: wholesaleGstin,
    stateCode: shopStateCode,
    invoicePrefix,
    drugLicenceNo: pick(ws.drugLicenceNo, ws.drugLicenseNo, rt.drugLicenceNo, rt.drugLicenseNo, custom.drugLicenceNo, custom.drugLicenseNo, shop?.drugLicenseNo),
    logoUrl: pick(ws.logoUrl, rt.logoUrl, shop?.logoUrl),
    upiId: pick(shop?.upiId),
    terms: pick(ws.terms),
  };
}

async function resolveOperatingBranch(db: Queryable, ctx: Ctx, bodyBranchId?: string | null) {
  const scope = await resolveBranchScope(ctx);
  const candidate =
    (bodyBranchId && String(bodyBranchId).trim().toLowerCase() !== 'all' ? String(bodyBranchId).trim() : null) ||
    scope.branchId;
  if (candidate) {
    const resolved = await resolveCanonicalBranch(db, ctx.user!.tenantId, candidate);
    const row = await db.one<any>(
      'SELECT id, code, name FROM branches WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1',
      [ctx.user!.tenantId, resolved.branchId],
    );
    if (row) return { branchId: row.id, branchCode: row.code, branchName: row.name };
  }
  const main = await db.one<any>(
    "SELECT id, code, name FROM branches WHERE tenant_id = ? AND deleted_at IS NULL ORDER BY (code = 'MAIN') DESC, created_at ASC LIMIT 1",
    [ctx.user!.tenantId],
  );
  if (main) return { branchId: main.id, branchCode: main.code, branchName: main.name };
  return { branchId: 'MAIN', branchCode: 'MAIN', branchName: 'Main Branch' };
}

function mapCustomerRow(r: any) {
  const custom = jsonObj(r.custom);
  const creditLimitMinor = Number(r.creditLimitMinor ?? r.credit_limit_minor ?? 0);
  const unpaidInvoicesMinor = Number(r.unpaidInvoicesMinor ?? r.unpaid_invoices_minor ?? 0);
  return {
    id: r.id,
    name: r.name,
    companyName: r.companyName ?? r.company_name ?? r.name,
    contactPerson: r.contactPerson ?? r.contact_person ?? null,
    phone: r.phone ?? null,
    email: r.email ?? null,
    gstin: r.gstin ?? null,
    stateCode: r.stateCode ?? r.state_code ?? extractStateCode(r.gstin) ?? null,
    billingAddress: r.billingAddress ?? r.billing_address ?? null,
    shippingAddress: r.shippingAddress ?? r.shipping_address ?? r.billingAddress ?? r.billing_address ?? null,
    registrationType: r.registrationType ?? r.registration_type ?? (r.gstin ? 'registered' : 'unregistered'),
    creditLimitMinor,
    unpaidInvoicesMinor,
    availableCreditMinor: creditLimitMinor > 0 ? Math.max(0, creditLimitMinor - unpaidInvoicesMinor) : null,
    drugLicenceNo: (custom.drugLicenceNo ?? null) as string | null,
    creditDays: Number(custom.creditDays ?? 0) || 0,
    active: r.active !== false,
    createdAt: r.createdAt ?? r.created_at,
  };
}

function mapInvoiceRow(r: any) {
  return {
    id: r.id,
    branchId: r.branchId ?? r.branch_id ?? null,
    number: r.number,
    kind: r.kind,
    status: r.status,
    bdate: r.bdate,
    wholesaleCustomerId: r.wholesaleCustomerId ?? r.wholesale_customer_id ?? null,
    customerName: r.customerName ?? r.customer_name ?? r.buyerName ?? r.buyer_name ?? 'Wholesale Buyer',
    customerCompany: r.customerCompany ?? r.customer_company ?? r.buyerCompany ?? r.buyer_company ?? null,
    customerPhone: r.customerPhone ?? r.customer_phone ?? r.buyerPhone ?? r.buyer_phone ?? null,
    customerGstin: r.customerGstin ?? r.customer_gstin ?? null,
    customerStateCode: r.customerStateCode ?? r.customer_state_code ?? null,
    billingAddress: r.billingAddress ?? r.billing_address ?? null,
    shippingAddress: r.shippingAddress ?? r.shipping_address ?? null,
    linkedInvoiceId: r.linkedInvoiceId ?? r.linked_invoice_id ?? null,
    intra: Boolean(r.intra),
    subtotalMinor: Number(r.subtotalMinor ?? r.subtotal_minor ?? 0),
    discountMinor: Number(r.discountMinor ?? r.discount_minor ?? 0),
    billDiscountMinor: Number(r.billDiscountMinor ?? r.bill_discount_minor ?? 0),
    taxableMinor: Number(r.taxableMinor ?? r.taxable_minor ?? 0),
    cgstMinor: Number(r.cgstMinor ?? r.cgst_minor ?? 0),
    sgstMinor: Number(r.sgstMinor ?? r.sgst_minor ?? 0),
    igstMinor: Number(r.igstMinor ?? r.igst_minor ?? 0),
    roundOffMinor: Number(r.roundOffMinor ?? r.round_off_minor ?? 0),
    totalMinor: Number(r.totalMinor ?? r.total_minor ?? 0),
    paidMinor: Number(r.paidMinor ?? r.paid_minor ?? 0),
    balanceMinor: Number(r.balanceMinor ?? r.balance_minor ?? 0),
    paymentMethod: r.paymentMethod ?? r.payment_method ?? null,
    notes: r.notes ?? null,
    voidReason: r.voidReason ?? r.void_reason ?? null,
    orderRef: (jsonObj(r.custom).orderRef ?? null) as string | null,
    dueDate: (jsonObj(r.custom).dueDate ?? null) as string | null,
    createdAt: r.createdAt ?? r.created_at,
  };
}

/** Drug licence no. and credit days of a buyer, kept in wholesale_customers.custom. */
function readBuyerExtras(b: any, prev: Record<string, any> = {}) {
  const out = { ...prev };
  const dl = b.drugLicenceNo ?? b.drugLicenseNo ?? b.drug_licence_no;
  if (dl !== undefined) out.drugLicenceNo = V.optStr(dl, 'Drug licence no.', 80) || null;
  const days = b.creditDays ?? b.credit_days;
  if (days !== undefined && days !== null && days !== '') out.creditDays = V.int(days, 'Credit days', { min: 0, max: 365 });
  return out;
}

export function registerWholesale(r: Router) {
  const gate = [requireUser, requireFeature('wholesale_billing')] as const;

  // ── 1. WHOLESALE CUSTOMERS ────────────────────────────────────────────────
  r.get('/api/wholesale/customers', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const q = String(ctx.query?.q || '').trim().toLowerCase();

    let sql = `
      SELECT wc.*,
             COALESCE((
               SELECT SUM(wi.balance_minor)
               FROM wholesale_invoices wi
               WHERE wi.tenant_id = wc.tenant_id
                 AND wi.wholesale_customer_id = wc.id
                 AND wi.status = 'posted'
                 AND wi.kind = 'sale'
             ), 0)::bigint AS unpaid_invoices_minor
      FROM wholesale_customers wc
      WHERE wc.tenant_id = ? AND wc.active = true
    `;
    const params: unknown[] = [tenantId];
    if (q) {
      const like = `%${q}%`;
      sql += ` AND (lower(wc.name) LIKE ? OR lower(COALESCE(wc.company_name,'')) LIKE ? OR lower(COALESCE(wc.contact_person,'')) LIKE ? OR COALESCE(wc.phone,'') LIKE ? OR lower(COALESCE(wc.gstin,'')) LIKE ?)`;
      params.push(like, like, like, like, like);
    }
    sql += ' ORDER BY wc.created_at DESC LIMIT 300';

    const rows = await ctx.db.query<any>(sql, params);
    const shopProfile = await resolveShopWholesaleProfile(ctx.db, tenantId);
    return { customers: rows.map(mapCustomerRow), shopProfile };
  });

  r.post('/api/wholesale/customers', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const b = ctx.body ?? {};
    const companyName = V.optStr(b.companyName ?? b.company_name, 'Company name', 120);
    const rawName = b.name ?? companyName ?? b.contactPerson;
    const name = V.str(rawName, 'Company / buyer name', { required: true, max: 120 });
    const contactPerson = V.optStr(b.contactPerson ?? b.contact_person, 'Contact person', 100);
    const phone = V.optStr(b.phone, 'Phone', 25);
    const email = V.optStr(b.email, 'Email', 120);
    const gstinRaw = V.optStr(b.gstin, 'GSTIN', 20);
    const gstin = gstinRaw ? gstinRaw.trim().toUpperCase() : null;
    if (gstin && gstin.length !== 15) {
      throw bad('GSTIN must be 15 characters when provided.', 'VALIDATION', { field: 'gstin' });
    }
    const stateCode = extractStateCode(gstin, b.stateCode ?? b.state_code);
    const billingAddress = V.optStr(b.billingAddress ?? b.billing_address, 'Billing address', 400);
    const shippingAddress = V.optStr(b.shippingAddress ?? b.shipping_address, 'Shipping address', 400) || billingAddress;
    const creditLimitMinor = V.int(b.creditLimitMinor ?? Math.round(Number(b.creditLimitRupees ?? 0) * 100), 'Credit limit', { min: 0 });
    const registrationType = gstin ? 'registered' : 'unregistered';

    if (phone) {
      const dupPh = await ctx.db.one('SELECT id FROM wholesale_customers WHERE tenant_id = ? AND phone = ?', [tenantId, phone]);
      if (dupPh) throw conflict('A wholesale customer with this phone already exists.', 'DUPLICATE');
    }
    if (gstin) {
      const dupG = await ctx.db.one('SELECT id FROM wholesale_customers WHERE tenant_id = ? AND upper(gstin) = upper(?)', [tenantId, gstin]);
      if (dupG) throw conflict('A wholesale customer with this GSTIN already exists.', 'DUPLICATE');
    }

    const branch = await resolveOperatingBranch(ctx.db, ctx, b.branchId);
    const id = newId('wc');

    await ctx.db.tx(async (q) => {
      await q.exec(
        `INSERT INTO wholesale_customers (
          id, tenant_id, branch_id, name, company_name, contact_person, phone, email, gstin, state_code,
          billing_address, shipping_address, registration_type, credit_limit_minor, active, custom
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, true, ?::jsonb)`,
        [
          id,
          tenantId,
          branch.branchId,
          name,
          companyName || name,
          contactPerson || null,
          phone || null,
          email || null,
          gstin,
          stateCode,
          billingAddress || null,
          shippingAddress || null,
          registrationType,
          creditLimitMinor,
          j(readBuyerExtras(b)),
        ],
      );
      await audit(q, ctx, { action: 'wholesale_customer.create', entity: 'wholesale_customer', entityId: id, detail: { name, gstin } });
    });

    const row = await ctx.db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [id, tenantId]);
    return { customer: mapCustomerRow({ ...row, unpaid_invoices_minor: 0 }) };
  });

  r.patch('/api/wholesale/customers/:id', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const existing = await ctx.db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [ctx.params.id, tenantId]);
    if (!existing) throw notFound('Wholesale customer');
    const b = ctx.body ?? {};
    const name = b.name !== undefined ? V.str(b.name, 'Name', { required: true, max: 120 }) : existing.name;
    const companyName = b.companyName !== undefined ? V.optStr(b.companyName, 'Company name', 120) : (existing.companyName ?? existing.company_name);
    const contactPerson = b.contactPerson !== undefined ? V.optStr(b.contactPerson, 'Contact person', 100) : (existing.contactPerson ?? existing.contact_person);
    const phone = b.phone !== undefined ? V.optStr(b.phone, 'Phone', 25) : existing.phone;
    const email = b.email !== undefined ? V.optStr(b.email, 'Email', 120) : existing.email;
    const gstinRaw = b.gstin !== undefined ? V.optStr(b.gstin, 'GSTIN', 20) : existing.gstin;
    const gstin = gstinRaw ? gstinRaw.trim().toUpperCase() : null;
    if (gstin && gstin.length !== 15) {
      throw bad('GSTIN must be 15 characters when provided.', 'VALIDATION', { field: 'gstin' });
    }
    const stateCode = extractStateCode(gstin, b.stateCode ?? existing.stateCode ?? existing.state_code);
    const billingAddress = b.billingAddress !== undefined ? V.optStr(b.billingAddress, 'Billing address', 400) : (existing.billingAddress ?? existing.billing_address);
    const shippingAddress = b.shippingAddress !== undefined ? V.optStr(b.shippingAddress, 'Shipping address', 400) : (existing.shippingAddress ?? existing.shipping_address);
    const creditLimitMinor = b.creditLimitMinor !== undefined
      ? V.int(b.creditLimitMinor, 'Credit limit', { min: 0 })
      : Number(existing.creditLimitMinor ?? existing.credit_limit_minor ?? 0);

    await ctx.db.exec(
      `UPDATE wholesale_customers
       SET name = ?, company_name = ?, contact_person = ?, phone = ?, email = ?, gstin = ?, state_code = ?,
           billing_address = ?, shipping_address = ?, registration_type = ?, credit_limit_minor = ?, custom = ?::jsonb, updated_at = now()
       WHERE id = ? AND tenant_id = ?`,
      [
        name,
        companyName || name,
        contactPerson || null,
        phone || null,
        email || null,
        gstin,
        stateCode,
        billingAddress || null,
        shippingAddress || null,
        gstin ? 'registered' : 'unregistered',
        creditLimitMinor,
        j(readBuyerExtras(b, jsonObj(existing.custom))),
        ctx.params.id,
        tenantId,
      ],
    );
    const updated = await ctx.db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [ctx.params.id, tenantId]);
    return { customer: mapCustomerRow(updated) };
  });

  // ── 2. BRANCH-SCOPED WHOLESALE PRODUCT CATALOG ────────────────────────────
  r.get('/api/wholesale/products', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const branch = await resolveOperatingBranch(ctx.db, ctx, ctx.query?.branchId);
    const q = String(ctx.query?.q || '').trim().toLowerCase();

    let sql = `
      SELECT i.id, i.name, i.sku, i.barcode, i.hsn, i.unit, i.category,
             i.price_minor, i.wholesale_price_minor, i.min_wholesale_qty_milli, i.cost_minor, i.tax_rate_bp, i.track_stock,
             i.mrp_minor, i.company, i.units_per_pack,
             COALESCE((
               SELECT SUM(sm.qty_milli)
               FROM stock_moves sm
               WHERE sm.tenant_id = i.tenant_id AND sm.item_id = i.id
                 AND (
                   sm.branch_id = ?
                   OR UPPER(sm.branch_id) = UPPER(?)
                   OR (sm.branch_id IS NULL AND (UPPER(sm.location) = UPPER(?) OR UPPER(sm.location) = UPPER(?)))
                 )
                 AND (sm.location IS NULL OR UPPER(sm.location) NOT IN ('DAMAGED', 'DEFECTIVE'))
             ), 0)::bigint AS current_stock_milli
      FROM items i
      WHERE i.tenant_id = ?
        AND (i.branch_id IS NULL OR i.branch_id = ?)
    `;
    const params: unknown[] = [branch.branchId, branch.branchCode, branch.branchCode, branch.branchId, tenantId, branch.branchId];
    if (q) {
      const like = `%${q}%`;
      sql += ` AND (lower(i.name) LIKE ? OR lower(COALESCE(i.sku,'')) LIKE ? OR lower(COALESCE(i.barcode,'')) LIKE ? OR lower(COALESCE(i.hsn,'')) LIKE ?)`;
      params.push(like, like, like, like);
    }
    sql += ' ORDER BY i.name ASC LIMIT 400';

    const rows = await ctx.db.query<any>(sql, params);
    const batchMap = rows.length
      ? await batchesAt(ctx.db, tenantId, { id: branch.branchId, code: branch.branchCode, name: branch.branchName }, rows.map((p) => p.id))
      : new Map();
    return {
      branch,
      products: rows.map((p) => {
        const perPack = Number(p.unitsPerPack ?? p.units_per_pack ?? 0);
        const batches = (batchMap.get(p.id) ?? [])
          .filter((bt: any) => bt.remainingMilli > 0)
          .sort((a: any, z: any) => (a.expiry ?? '9999').localeCompare(z.expiry ?? '9999'))
          .map((bt: any) => ({
            batchNo: bt.batchNo ?? null,
            expiry: bt.expiry ?? null,
            stockMilli: bt.remainingMilli,
            mrpMinor: Number(bt.mrpMinor || 0),
            priceMinor: Number(bt.priceMinor || 0),
            expired: Boolean(bt.expired),
          }));
        const retailMinor = Number(p.priceMinor ?? p.price_minor ?? 0);
        const wsMinor = p.wholesalePriceMinor ?? p.wholesale_price_minor;
        const resolvedRateMinor = wsMinor !== null && wsMinor !== undefined && Number(wsMinor) > 0 ? Number(wsMinor) : retailMinor;
        return {
          id: p.id,
          name: p.name,
          sku: p.sku ?? null,
          barcode: p.barcode ?? null,
          hsn: p.hsn ?? '',
          unit: p.unit ?? 'pcs',
          category: p.category ?? null,
          retailPriceMinor: retailMinor,
          wholesalePriceMinor: resolvedRateMinor,
          minWholesaleQtyMilli: Number(p.minWholesaleQtyMilli ?? p.min_wholesale_qty_milli ?? 1000),
          costMinor: Number(p.costMinor ?? p.cost_minor ?? 0),
          taxRateBp: Number(p.taxRateBp ?? p.tax_rate_bp ?? 0),
          trackStock: Boolean(p.trackStock ?? p.track_stock ?? true),
          currentStockMilli: Number(p.currentStockMilli ?? p.current_stock_milli ?? 0),
          mrpMinor: Number(p.mrpMinor ?? p.mrp_minor ?? 0) || retailMinor,
          company: (p.company ?? '').trim() || null,
          pack: perPack > 1 ? `1x${perPack}` : null,
          batches,
        };
      }),
    };
  });

  // ── 3. LIST & FETCH WHOLESALE INVOICES ────────────────────────────────────
  r.get('/api/wholesale/invoices', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const { from, to } = resolveDateRange(ctx.query?.datePreset, ctx.query?.from, ctx.query?.to);
    const status = String(ctx.query?.status || 'all').toLowerCase();
    const search = String(ctx.query?.search || ctx.query?.q || '').trim().toLowerCase();
    const scope = await resolveBranchScope(ctx);

    let sql = `
      SELECT wi.*, wc.name AS buyer_name, wc.company_name AS buyer_company, wc.phone AS buyer_phone
      FROM wholesale_invoices wi
      LEFT JOIN wholesale_customers wc ON wc.id = wi.wholesale_customer_id AND wc.tenant_id = wi.tenant_id
      WHERE wi.tenant_id = ?
    `;
    const params: unknown[] = [tenantId];

    if (!scope.isSuperAdminAll && scope.branchId) {
      sql += ' AND wi.branch_id = ?';
      params.push(scope.branchId);
    }
    if (from) {
      sql += ' AND wi.bdate >= ?';
      params.push(from);
    }
    if (to) {
      sql += ' AND wi.bdate <= ?';
      params.push(to);
    }
    if (status === 'posted') {
      sql += " AND wi.status = 'posted' AND wi.kind = 'sale'";
    } else if (status === 'unpaid') {
      sql += " AND wi.status = 'posted' AND wi.kind = 'sale' AND wi.balance_minor > 0";
    } else if (status === 'voided') {
      sql += " AND wi.status IN ('voided', 'cancelled')";
    } else if (status === 'credit_notes') {
      sql += " AND wi.kind = 'credit_note'";
    }

    if (search) {
      const like = `%${search}%`;
      sql += ` AND (lower(wi.number) LIKE ? OR lower(COALESCE(wi.customer_name, wc.name, '')) LIKE ? OR lower(COALESCE(wi.customer_company, wc.company_name, '')) LIKE ? OR COALESCE(wi.customer_phone, wc.phone, '') LIKE ?)`;
      params.push(like, like, like, like);
    }

    sql += ' ORDER BY wi.created_at DESC LIMIT 300';
    const rows = await ctx.db.query<any>(sql, params);
    return { invoices: rows.map(mapInvoiceRow) };
  });

  r.get('/api/wholesale/invoices/:id', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const invRow = await ctx.db.one<any>(
      `SELECT wi.*, wc.name AS buyer_name, wc.company_name AS buyer_company, wc.phone AS buyer_phone
       FROM wholesale_invoices wi
       LEFT JOIN wholesale_customers wc ON wc.id = wi.wholesale_customer_id AND wc.tenant_id = wi.tenant_id
       WHERE wi.id = ? AND wi.tenant_id = ?`,
      [ctx.params.id, tenantId],
    );
    if (!invRow) throw notFound('Wholesale invoice');

    const [lineRows, payRows, custRow, shopProfile] = await Promise.all([
      ctx.db.query<any>('SELECT * FROM wholesale_invoice_lines WHERE wholesale_invoice_id = ? AND tenant_id = ? ORDER BY pos ASC', [invRow.id, tenantId]),
      ctx.db.query<any>('SELECT * FROM wholesale_payments WHERE wholesale_invoice_id = ? AND tenant_id = ? ORDER BY created_at DESC', [invRow.id, tenantId]),
      invRow.wholesaleCustomerId ?? invRow.wholesale_customer_id
        ? ctx.db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [invRow.wholesaleCustomerId ?? invRow.wholesale_customer_id, tenantId])
        : Promise.resolve(null),
      resolveShopWholesaleProfile(ctx.db, tenantId),
    ]);

    return {
      invoice: mapInvoiceRow(invRow),
      lines: lineRows.map((l) => ({
        id: l.id,
        itemId: l.itemId ?? l.item_id,
        name: l.name,
        sku: l.sku ?? null,
        hsn: l.hsn ?? '',
        unit: l.unit ?? 'pcs',
        qtyMilli: Number(l.qtyMilli ?? l.qty_milli ?? 0),
        costMinor: Number(l.costMinor ?? l.cost_minor ?? 0),
        priceMinor: Number(l.priceMinor ?? l.price_minor ?? 0),
        discountMinor: Number(l.discountMinor ?? l.discount_minor ?? 0),
        taxRateBp: Number(l.taxRateBp ?? l.tax_rate_bp ?? 0),
        taxableMinor: Number(l.taxableMinor ?? l.taxable_minor ?? 0),
        cgstMinor: Number(l.cgstMinor ?? l.cgst_minor ?? 0),
        sgstMinor: Number(l.sgstMinor ?? l.sgst_minor ?? 0),
        igstMinor: Number(l.igstMinor ?? l.igst_minor ?? 0),
        totalMinor: Number(l.totalMinor ?? l.total_minor ?? 0),
        profitMinor: Number(l.profitMinor ?? l.profit_minor ?? 0),
        batchNo: l.batchNo ?? l.batch_no ?? null,
        expiry: l.expiry ?? null,
        mrpMinor: Number(l.mrpMinor ?? l.mrp_minor ?? 0),
        freeQtyMilli: Number(l.freeQtyMilli ?? l.free_qty_milli ?? 0),
        discountBp: Number(l.discountBp ?? l.discount_bp ?? 0),
        pack: l.pack ?? null,
        company: l.company ?? null,
      })),
      payments: payRows.map((p) => ({
        id: p.id,
        kind: p.kind,
        method: p.method,
        amountMinor: Number(p.amountMinor ?? p.amount_minor ?? 0),
        reference: p.reference ?? null,
        notes: p.notes ?? null,
        status: p.status,
        bdate: p.bdate ?? null,
        createdAt: p.createdAt ?? p.created_at,
      })),
      customer: custRow ? mapCustomerRow(custRow) : null,
      shopProfile,
    };
  });

  // ── 4. ATOMIC WHOLESALE INVOICE CREATION ──────────────────────────────────
  // A medical wholesale bill: each line names the batch it is sold from (the batch that expires first when none is
  // named; expired batches are never sold), the billed quantity and any free quantity, MRP, rate and discount %.
  // Stock leaves the branch batch by batch, so View Stocks, returns and expiry reports stay right.
  r.post('/api/wholesale/invoices', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const b = ctx.body ?? {};
    const wholesaleCustomerId = V.str(
      b.wholesaleCustomerId ?? b.wholesale_customer_id,
      'Wholesale customer',
      { required: true, max: 80 },
    );
    const rawLines = Array.isArray(b.lines) ? b.lines : [];
    if (rawLines.length === 0) throw bad('Add at least one product line to create a wholesale invoice.', 'VALIDATION');
    if (rawLines.length > 300) throw bad('A wholesale invoice can have at most 300 lines.', 'VALIDATION');

    const billDiscountMinor = V.int(b.billDiscountMinor ?? b.bill_discount_minor ?? 0, 'Bill discount', { min: 0 });
    const shippingAddressOverride = V.optStr(b.shippingAddress ?? b.shipping_address, 'Shipping address', 400);
    const notes = V.optStr(b.notes, 'Notes', 400);
    const orderRef = V.optStr(b.orderRef ?? b.order_ref, 'Order reference', 60);
    const dueDateRaw = V.optStr(b.dueDate ?? b.due_date, 'Due date', 10);
    if (dueDateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(dueDateRaw)) throw bad('Due date must be a date (YYYY-MM-DD).', 'VALIDATION');
    const paymentObj = b.payment ?? {};
    const rawPayMode = String(paymentObj.mode || paymentObj.method || 'cash').toLowerCase();
    const isFullCredit = rawPayMode === 'credit';
    const paymentMethod = isFullCredit
      ? 'cash'
      : V.oneOf(rawPayMode, 'Payment method', ['cash', 'upi', 'cheque', 'bank', 'card'] as const, 'cash');
    const requestedPaidMinor = isFullCredit ? 0 : V.int(paymentObj.amountMinor ?? 0, 'Paid amount', { min: 0 });
    const paymentRef = V.optStr(paymentObj.reference, 'Reference', 100);
    const bdate = toKolkataYMD(new Date());

    const shopProfile = await resolveShopWholesaleProfile(ctx.db, tenantId);
    const branch = await resolveOperatingBranch(ctx.db, ctx, b.branchId);

    const createdInvoiceId = newId('wi');

    const result = await ctx.db.tx(async (q) => {
      // Lock customer row & compute current unpaid dues
      const cust = await q.one<any>(
        `SELECT wc.*,
                COALESCE((
                  SELECT SUM(wi.balance_minor)
                  FROM wholesale_invoices wi
                  WHERE wi.tenant_id = wc.tenant_id
                    AND wi.wholesale_customer_id = wc.id
                    AND wi.status = 'posted'
                    AND wi.kind = 'sale'
                ), 0)::bigint AS dues_minor
         FROM wholesale_customers wc
         WHERE wc.id = ? AND wc.tenant_id = ?
         FOR UPDATE`,
        [wholesaleCustomerId, tenantId],
      );
      if (!cust) throw notFound('Wholesale customer');
      const custView = mapCustomerRow(cust);

      const custGstin = cust.gstin ?? null;
      const custState = extractStateCode(custGstin, cust.stateCode ?? cust.state_code);
      const isInterstate = detectInterstate(shopProfile.gstin, custGstin, custState, shopProfile.stateCode);
      const intra = !isInterstate;

      // Aggregate billed + free qty per item for the atomic branch stock check
      const requestedQtyByItem = new Map<string, number>();
      const prepared: Array<{
        itemId: string;
        qtyMilli: number;
        freeQtyMilli: number;
        priceMinor: number;
        discountBp: number;
        discountMinor: number | null;
        taxRateBp: number;
        batchNo: string | null;
        expiry: string | null;
      }> = [];

      for (let i = 0; i < rawLines.length; i++) {
        const l = rawLines[i] ?? {};
        const n = `Line ${i + 1}`;
        const itemId = V.str(l.itemId ?? l.item_id, `${n} item`, { required: true, max: 80 });
        const qtyMilli = V.int(l.qtyMilli ?? l.qty_milli, `${n} quantity`, { min: 1 });
        const freeQtyMilli = V.int(l.freeQtyMilli ?? l.free_qty_milli ?? 0, `${n} free quantity`, { min: 0 });
        const priceMinor = V.int(l.priceMinor ?? l.price_minor, `${n} rate`, { min: 0 });
        const discountBp = V.int(l.discountBp ?? l.discount_bp ?? 0, `${n} discount %`, { min: 0, max: 10000 });
        const discountMinor = l.discountBp == null && l.discount_bp == null && (l.discountMinor ?? l.discount_minor) != null
          ? V.int(l.discountMinor ?? l.discount_minor, `${n} discount`, { min: 0 })
          : null;
        const taxRateBp = V.int(l.taxRateBp ?? l.tax_rate_bp ?? 0, `${n} GST rate`, { min: 0, max: 10000 });
        const batchNo = V.optStr(l.batchNo ?? l.batch_no, `${n} batch`, 60) || null;
        const expiry = V.optStr(l.expiry, `${n} expiry`, 20) || null;
        prepared.push({ itemId, qtyMilli, freeQtyMilli, priceMinor, discountBp, discountMinor, taxRateBp, batchNo, expiry });
        requestedQtyByItem.set(itemId, (requestedQtyByItem.get(itemId) || 0) + qtyMilli + freeQtyMilli);
      }

      // Lock tracked items and assert live branch stock availability
      await assertBranchStockAvailable(q, {
        tenantId,
        branchId: branch.branchId,
        branchCode: branch.branchCode,
        requestedQtyByItem,
      });

      const itemIds = [...requestedQtyByItem.keys()];
      const itemRows = await q.query<any>(
        `SELECT id, name, sku, hsn, unit, cost_minor, mrp_minor, price_minor, track_stock, company, units_per_pack
         FROM items WHERE tenant_id = ? AND id = ANY(?)`,
        [tenantId, itemIds],
      );
      const itemById = new Map(itemRows.map((r) => [r.id as string, r]));
      const batchesByItem = await batchesAt(q, tenantId, { id: branch.branchId, code: branch.branchCode, name: branch.branchName }, itemIds);
      // Batches already taken by earlier lines of this bill, so two lines of one product do not take the same stock.
      const takenByBatch = new Map<string, number>();

      const builtLines: any[] = [];
      for (let i = 0; i < prepared.length; i++) {
        const line = prepared[i];
        const itemRow = itemById.get(line.itemId);
        if (!itemRow) throw notFound('Product item');
        const tracked = Boolean(itemRow.trackStock ?? itemRow.track_stock ?? true);
        const outMilli = line.qtyMilli + line.freeQtyMilli;

        let picks: Pick[] = [];
        if (tracked) {
          const pool = (batchesByItem.get(line.itemId) ?? []).map((bt) => ({
            ...bt,
            remainingMilli: bt.remainingMilli - (takenByBatch.get(`${line.itemId}|${bt.id}`) ?? 0),
          }));
          try {
            picks = pickBatches(
              pool,
              outMilli,
              line.batchNo || line.expiry ? { batchNo: line.batchNo, expiry: line.expiry } : null,
              itemRow.name,
              { done: 'sold', can: 'sold' },
            );
          } catch (e) {
            if (e instanceof ShortStock) throw bad(`${e.message} Branch: ${branch.branchName}.`, 'INSUFFICIENT_STOCK');
            throw e;
          }
          for (const p of picks) {
            const k = `${line.itemId}|${p.batch.id}`;
            takenByBatch.set(k, (takenByBatch.get(k) ?? 0) + p.qtyMilli);
          }
        }

        const grossMinor = Math.round((line.qtyMilli * line.priceMinor) / 1000);
        const lineDisc = Math.min(
          grossMinor,
          line.discountMinor != null ? line.discountMinor : Math.round((grossMinor * line.discountBp) / 10000),
        );
        const first = picks[0]?.batch ?? null;
        const batchText = [...new Set(picks.map((p) => p.batch.batchNo).filter(Boolean))].join(', ') || line.batchNo || null;
        // One expiry per batch, in the same order as the batch numbers.
        const batchExpiries = [...new Set(picks.filter((p) => p.batch.batchNo).map((p) => `${p.batch.batchNo}|${p.batch.expiry ?? ''}`))].map((k) => k.split('|')[1]);
        const earliestExpiry = (batchExpiries.length > 1 ? batchExpiries.map((e) => e || '-').join(', ') : null)
          ?? picks.map((p) => p.batch.expiry).filter(Boolean).sort()[0] ?? line.expiry ?? null;
        const mrpMinor = Number(first?.mrpMinor || itemRow.mrpMinor || itemRow.mrp_minor || itemRow.priceMinor || itemRow.price_minor || 0);
        const perPack = Number(itemRow.unitsPerPack ?? itemRow.units_per_pack ?? 0) || Number(first?.unitsPerPack || 0);
        const itemCostMinor = Number(first?.costMinor || itemRow.costMinor || itemRow.cost_minor || 0);

        builtLines.push({
          id: newId('wil'),
          pos: i + 1,
          itemId: itemRow.id,
          name: itemRow.name,
          sku: itemRow.sku ?? null,
          hsn: itemRow.hsn ?? '',
          unit: itemRow.unit ?? 'pcs',
          company: (itemRow.company ?? '').trim() || null,
          pack: perPack > 1 ? `1x${perPack}` : null,
          batchNo: batchText,
          expiry: earliestExpiry,
          mrpMinor,
          qtyMilli: line.qtyMilli,
          freeQtyMilli: line.freeQtyMilli,
          costMinor: itemCostMinor,
          priceMinor: line.priceMinor,
          grossMinor,
          lineDiscMinor: lineDisc,
          discountBp: line.discountMinor != null ? (grossMinor > 0 ? Math.round((lineDisc * 10000) / grossMinor) : 0) : line.discountBp,
          taxRateBp: line.taxRateBp,
          picks,
        });
      }

      // The bill discount is shared over the lines by value, so every line, the GST summary and the totals agree.
      const preTaxable = builtLines.map((l) => Math.max(0, l.grossMinor - l.lineDiscMinor));
      const taxableSum = preTaxable.reduce((s, v) => s + v, 0);
      const cappedBillDiscount = Math.min(taxableSum, billDiscountMinor);
      let shareLeft = cappedBillDiscount;
      let subtotalMinor = 0;
      let lineDiscountsTotal = 0;
      let netTaxableMinor = 0;
      let cgstTotal = 0;
      let sgstTotal = 0;
      let igstTotal = 0;
      builtLines.forEach((l, idx) => {
        const isLastShare = idx === builtLines.length - 1;
        const share = cappedBillDiscount > 0 && taxableSum > 0
          ? (isLastShare ? shareLeft : Math.min(shareLeft, Math.round((cappedBillDiscount * preTaxable[idx]) / taxableSum)))
          : 0;
        shareLeft -= share;
        const taxable = Math.max(0, preTaxable[idx] - share);
        const bp = l.taxRateBp;
        let cgst = 0;
        let sgst = 0;
        let igst = 0;
        if (isInterstate) {
          igst = Math.round((taxable * bp) / 10000);
        } else {
          const halfBp = Math.floor(bp / 2);
          cgst = Math.round((taxable * halfBp) / 10000);
          sgst = Math.round((taxable * (bp - halfBp)) / 10000);
        }
        const costTotal = Math.round(((l.qtyMilli + l.freeQtyMilli) * l.costMinor) / 1000);
        l.discountMinor = l.lineDiscMinor + share;
        l.taxableMinor = taxable;
        l.cgstMinor = cgst;
        l.sgstMinor = sgst;
        l.igstMinor = igst;
        l.totalMinor = taxable + cgst + sgst + igst;
        l.profitMinor = taxable - costTotal;
        subtotalMinor += l.grossMinor;
        lineDiscountsTotal += l.lineDiscMinor;
        netTaxableMinor += taxable;
        cgstTotal += cgst;
        sgstTotal += sgst;
        igstTotal += igst;
      });

      const rawTotalMinor = netTaxableMinor + cgstTotal + sgstTotal + igstTotal;
      const totalMinor = Math.round(rawTotalMinor / 100) * 100;
      const roundOffMinor = totalMinor - rawTotalMinor;

      const paidMinor = Math.min(totalMinor, requestedPaidMinor);
      const balanceMinor = Math.max(0, totalMinor - paidMinor);

      const creditLimitMinor = Number(cust.creditLimitMinor ?? cust.credit_limit_minor ?? 0);
      const currentDues = Number(cust.duesMinor ?? cust.dues_minor ?? 0);
      const availableCredit = Math.max(0, creditLimitMinor - currentDues);
      if (creditLimitMinor > 0 && balanceMinor > availableCredit) {
        throw bad(
          `Credit limit exceeded for "${cust.name}". Available credit: ₹${(availableCredit / 100).toFixed(2)}, credit needed: ₹${(balanceMinor / 100).toFixed(2)}.`,
          'CREDIT_LIMIT_EXCEEDED',
          { availableCreditMinor: availableCredit, requiredCreditMinor: balanceMinor, creditLimitMinor },
        );
      }

      // Collision-free WH-XXXX number generation via number_series
      let assignedNumber = '';
      const prefix = shopProfile.invoicePrefix;
      while (true) {
        const seriesRow = await q.one<any>(
          `INSERT INTO number_series (tenant_id, branch_id, series, next_no)
           VALUES (?, ?, ?, 2)
           ON CONFLICT (tenant_id, branch_id, series) DO UPDATE SET next_no = number_series.next_no + 1
           RETURNING (next_no - 1) AS assigned_no`,
          [tenantId, branch.branchId, prefix],
        );
        const seqNo = Number(seriesRow?.assignedNo ?? seriesRow?.assigned_no ?? 1);
        const candidate = `${prefix}-${1000 + seqNo}`;
        const clashWs = await q.one('SELECT id FROM wholesale_invoices WHERE tenant_id = ? AND number = ? LIMIT 1', [tenantId, candidate]);
        const clashRet = await q.one('SELECT id FROM invoices WHERE tenant_id = ? AND number = ? LIMIT 1', [tenantId, candidate]);
        if (!clashWs && !clashRet) {
          assignedNumber = candidate;
          break;
        }
      }

      const custBilling = cust.billingAddress ?? cust.billing_address ?? null;
      const custShipping = shippingAddressOverride || cust.shippingAddress || cust.shipping_address || custBilling;
      const creditDays = Number(custView.creditDays || 0);
      const dueDate = dueDateRaw || (balanceMinor > 0 && creditDays > 0 ? addDaysYmd(bdate, creditDays) : null);
      const invCustom = {
        orderRef: orderRef || null,
        dueDate,
        buyerDrugLicenceNo: custView.drugLicenceNo || null,
        previousDuesMinor: currentDues,
        billedBy: ctx.user!.name || null,
      };

      await q.exec(
        `INSERT INTO wholesale_invoices (
          id, tenant_id, branch_id, number, kind, status, bdate,
          wholesale_customer_id, customer_name, customer_company, customer_phone, customer_gstin, customer_state_code,
          billing_address, shipping_address, intra,
          subtotal_minor, discount_minor, bill_discount_minor, taxable_minor, cgst_minor, sgst_minor, igst_minor,
          round_off_minor, total_minor, paid_minor, balance_minor, payment_method, notes, created_by, custom
        ) VALUES (?, ?, ?, ?, 'sale', 'posted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`,
        [
          createdInvoiceId,
          tenantId,
          branch.branchId,
          assignedNumber,
          bdate,
          cust.id,
          cust.name,
          cust.companyName ?? cust.company_name ?? cust.name,
          cust.phone ?? null,
          custGstin,
          custState,
          custBilling,
          custShipping,
          intra,
          subtotalMinor,
          lineDiscountsTotal + cappedBillDiscount,
          cappedBillDiscount,
          netTaxableMinor,
          cgstTotal,
          sgstTotal,
          igstTotal,
          roundOffMinor,
          totalMinor,
          paidMinor,
          balanceMinor,
          isFullCredit ? 'credit' : paymentMethod,
          notes || null,
          ctx.user!.id,
          j(invCustom),
        ],
      );

      for (const l of builtLines) {
        await q.exec(
          `INSERT INTO wholesale_invoice_lines (
            id, tenant_id, wholesale_invoice_id, pos, item_id, name, sku, hsn, unit,
            qty_milli, cost_minor, price_minor, discount_minor, tax_rate_bp,
            taxable_minor, cgst_minor, sgst_minor, igst_minor, total_minor, profit_minor,
            batch_no, expiry, mrp_minor, free_qty_milli, discount_bp, pack, company
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            l.id, tenantId, createdInvoiceId, l.pos, l.itemId, l.name, l.sku, l.hsn, l.unit,
            l.qtyMilli, l.costMinor, l.priceMinor, l.discountMinor, l.taxRateBp,
            l.taxableMinor, l.cgstMinor, l.sgstMinor, l.igstMinor, l.totalMinor, l.profitMinor,
            l.batchNo, l.expiry, l.mrpMinor, l.freeQtyMilli, l.discountBp, l.pack, l.company,
          ],
        );

        const moveNote = `Wholesale Invoice ${assignedNumber}`;
        if (l.picks.length === 0) {
          // Product without stock tracking: one move, as before.
          await q.exec(
            `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, user_id, bdate, notes)
             VALUES (?, ?, ?, ?, ?, ?, 'sale', 'wholesale_invoice', ?, ?, ?, ?, ?)`,
            [newId('sm'), tenantId, branch.branchId, l.itemId, branch.branchCode, -(l.qtyMilli + l.freeQtyMilli), createdInvoiceId, l.id, ctx.user!.id, bdate, moveNote],
          );
        }
        for (const p of l.picks as Pick[]) {
          await q.exec(
            `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, unit_cost_minor, user_id, bdate, notes)
             VALUES (?, ?, ?, ?, ?, ?, 'sale', 'wholesale_invoice', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [newId('sm'), tenantId, branch.branchId, p.itemId, branch.branchCode, -p.qtyMilli, createdInvoiceId, l.id, p.batch.batchNo, p.batch.expiry, p.batch.costMinor || null, ctx.user!.id, bdate, moveNote],
          );
        }
      }

      const billedIds = [...new Set(builtLines.flatMap((l) => [l.itemId, ...(l.picks as Pick[]).map((p) => p.itemId)]))];
      if (billedIds.length > 0) {
        await syncItemStockStatus(q, tenantId, billedIds, branch.branchId);
      }

      if (paidMinor > 0) {
        await q.exec(
          `INSERT INTO wholesale_payments (
            id, tenant_id, branch_id, wholesale_invoice_id, wholesale_customer_id, kind, method, amount_minor, reference, bdate, status, created_by
          ) VALUES (?, ?, ?, ?, ?, 'receipt', ?, ?, ?, ?, 'posted', ?)`,
          [newId('wp'), tenantId, branch.branchId, createdInvoiceId, cust.id, paymentMethod, paidMinor, paymentRef || null, bdate, ctx.user!.id],
        );
      }

      await audit(q, ctx, {
        action: 'wholesale_invoice.create',
        entity: 'wholesale_invoice',
        entityId: createdInvoiceId,
        detail: { number: assignedNumber, totalMinor, paidMinor, balanceMinor },
      });

      return { id: createdInvoiceId, number: assignedNumber, totalMinor, paidMinor, balanceMinor };
    });

    const createdInv = await ctx.db.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [result.id, tenantId]);
    return { invoice: mapInvoiceRow(createdInv), ...result };
  });

  // ── 5. RECORD PAYMENT RECEIPT ─────────────────────────────────────────────
  r.post('/api/wholesale/invoices/:id/payments', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const b = ctx.body ?? {};
    const method = V.oneOf(String(b.method || b.mode || 'cash').toLowerCase(), 'Payment method', ['cash', 'upi', 'cheque', 'bank', 'card'] as const, 'cash');
    const amountMinor = V.int(b.amountMinor, 'Payment amount', { min: 1 });
    const reference = V.optStr(b.reference, 'Reference', 100);
    const notes = V.optStr(b.notes, 'Notes', 300);
    const bdate = toKolkataYMD(new Date());

    const updated = await ctx.db.tx(async (q) => {
      const inv = await q.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ? FOR UPDATE', [ctx.params.id, tenantId]);
      if (!inv) throw notFound('Wholesale invoice');
      if (inv.status !== 'posted' || inv.kind !== 'sale') {
        throw bad('Payments can only be recorded against posted sale invoices.', 'VALIDATION');
      }
      const balanceMinor = Number(inv.balanceMinor ?? inv.balance_minor ?? 0);
      if (balanceMinor <= 0) throw bad('This wholesale invoice is already fully paid.', 'VALIDATION');
      if (amountMinor > balanceMinor) {
        throw bad(`Payment exceeds remaining due of ₹${(balanceMinor / 100).toFixed(2)}.`, 'VALIDATION');
      }

      const nextPaid = Number(inv.paidMinor ?? inv.paid_minor ?? 0) + amountMinor;
      const nextBalance = Math.max(0, balanceMinor - amountMinor);
      await q.exec(
        'UPDATE wholesale_invoices SET paid_minor = ?, balance_minor = ?, updated_at = now() WHERE id = ? AND tenant_id = ?',
        [nextPaid, nextBalance, inv.id, tenantId],
      );

      await q.exec(
        `INSERT INTO wholesale_payments (
          id, tenant_id, branch_id, wholesale_invoice_id, wholesale_customer_id, kind, method, amount_minor, reference, notes, bdate, status, created_by
        ) VALUES (?, ?, ?, ?, ?, 'receipt', ?, ?, ?, ?, ?, 'posted', ?)`,
        [
          newId('wp'),
          tenantId,
          inv.branchId ?? inv.branch_id ?? null,
          inv.id,
          inv.wholesaleCustomerId ?? inv.wholesale_customer_id ?? null,
          method,
          amountMinor,
          reference || null,
          notes || null,
          bdate,
          ctx.user!.id,
        ],
      );

      await audit(q, ctx, { action: 'wholesale_payment.create', entity: 'wholesale_invoice', entityId: inv.id, detail: { amountMinor, method, nextBalance } });
      return q.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [inv.id, tenantId]);
    });

    return { invoice: mapInvoiceRow(updated) };
  });

  // ── 6. WHOLESALE CREDIT NOTE / RETURN ─────────────────────────────────────
  r.post('/api/wholesale/invoices/:id/return', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const b = ctx.body ?? {};
    const restock = b.restock !== false;
    const notes = V.optStr(b.notes ?? b.reason, 'Reason', 300);
    const bdate = toKolkataYMD(new Date());

    const result = await ctx.db.tx(async (q) => {
      const orig = await q.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ? FOR UPDATE', [ctx.params.id, tenantId]);
      if (!orig) throw notFound('Wholesale invoice');
      if (orig.kind !== 'sale' || orig.status !== 'posted') {
        throw bad('Returns can only be issued on posted wholesale sale invoices.', 'VALIDATION');
      }

      const origLines = await q.query<any>(
        'SELECT * FROM wholesale_invoice_lines WHERE wholesale_invoice_id = ? AND tenant_id = ? ORDER BY pos ASC',
        [orig.id, tenantId],
      );
      if (origLines.length === 0) throw bad('Original invoice has no line items.', 'VALIDATION');

      const requestedMap = new Map<string, number>();
      if (Array.isArray(b.lines) && b.lines.length > 0) {
        for (const rl of b.lines) {
          const idKey = String(rl.lineId || rl.itemId || '').trim();
          const qtyMilli = V.int(rl.qtyMilli, 'Return quantity', { min: 0 });
          if (idKey && qtyMilli > 0) requestedMap.set(idKey, qtyMilli);
        }
      }

      const branchId = orig.branchId ?? orig.branch_id ?? 'MAIN';
      const branch = await resolveCanonicalBranch(q, tenantId, branchId);
      const cnId = newId('wcn');

      let cnPrefix = 'WHCN';
      let cnNumber = '';
      while (true) {
        const sr = await q.one<any>(
          `INSERT INTO number_series (tenant_id, branch_id, series, next_no)
           VALUES (?, ?, ?, 2)
           ON CONFLICT (tenant_id, branch_id, series) DO UPDATE SET next_no = number_series.next_no + 1
           RETURNING (next_no - 1) AS assigned_no`,
          [tenantId, branch.branchId, cnPrefix],
        );
        const seq = Number(sr?.assignedNo ?? sr?.assigned_no ?? 1);
        const candidate = `${cnPrefix}-${1000 + seq}`;
        const exists = await q.one('SELECT id FROM wholesale_invoices WHERE tenant_id = ? AND number = ? LIMIT 1', [tenantId, candidate]);
        if (!exists) {
          cnNumber = candidate;
          break;
        }
      }

      const intra = Boolean(orig.intra);
      let subtotalMinor = 0;
      let taxableMinor = 0;
      let cgstTotal = 0;
      let sgstTotal = 0;
      let igstTotal = 0;
      const cnLines: any[] = [];

      for (let i = 0; i < origLines.length; i++) {
        const ol = origLines[i];
        const origQty = Number(ol.qtyMilli ?? ol.qty_milli ?? 0);
        const itemId = ol.itemId ?? ol.item_id;
        const reqQty = requestedMap.size === 0 ? origQty : Math.min(origQty, requestedMap.get(ol.id) ?? requestedMap.get(itemId) ?? 0);
        if (reqQty <= 0) continue;

        const ratio = origQty > 0 ? reqQty / origQty : 1;
        const lineTaxable = Math.round(Number(ol.taxableMinor ?? ol.taxable_minor ?? 0) * ratio);
        const lineCgst = intra ? Math.round(Number(ol.cgstMinor ?? ol.cgst_minor ?? 0) * ratio) : 0;
        const lineSgst = intra ? Math.round(Number(ol.sgstMinor ?? ol.sgst_minor ?? 0) * ratio) : 0;
        const lineIgst = !intra ? Math.round(Number(ol.igstMinor ?? ol.igst_minor ?? 0) * ratio) : 0;
        const lineTotal = lineTaxable + lineCgst + lineSgst + lineIgst;
        const lineProfit = Math.round(Number(ol.profitMinor ?? ol.profit_minor ?? 0) * ratio);

        subtotalMinor += Math.round((reqQty * Number(ol.priceMinor ?? ol.price_minor ?? 0)) / 1000);
        taxableMinor += lineTaxable;
        cgstTotal += lineCgst;
        sgstTotal += lineSgst;
        igstTotal += lineIgst;

        cnLines.push({
          id: newId('wcl'),
          pos: cnLines.length + 1,
          itemId,
          name: ol.name,
          sku: ol.sku ?? null,
          hsn: ol.hsn ?? '',
          unit: ol.unit ?? 'pcs',
          qtyMilli: reqQty,
          costMinor: Number(ol.costMinor ?? ol.cost_minor ?? 0),
          priceMinor: Number(ol.priceMinor ?? ol.price_minor ?? 0),
          taxRateBp: Number(ol.taxRateBp ?? ol.tax_rate_bp ?? 0),
          taxableMinor: lineTaxable,
          cgstMinor: lineCgst,
          sgstMinor: lineSgst,
          igstMinor: lineIgst,
          totalMinor: lineTotal,
          profitMinor: lineProfit,
          origLineId: ol.id,
          batchNo: ol.batchNo ?? ol.batch_no ?? null,
          expiry: ol.expiry ?? null,
          mrpMinor: Number(ol.mrpMinor ?? ol.mrp_minor ?? 0),
          // Free goods come back in whole units only (all of them on a full return).
          freeQtyMilli: reqQty >= origQty
            ? Number(ol.freeQtyMilli ?? ol.free_qty_milli ?? 0)
            : Math.floor((Number(ol.freeQtyMilli ?? ol.free_qty_milli ?? 0) * ratio) / 1000) * 1000,
          discountBp: Number(ol.discountBp ?? ol.discount_bp ?? 0),
          pack: ol.pack ?? null,
          company: ol.company ?? null,
        });
      }

      if (cnLines.length === 0) throw bad('Select at least one item quantity to return.', 'VALIDATION');
      const totalMinor = taxableMinor + cgstTotal + sgstTotal + igstTotal;

      // Reduce unpaid balance on original invoice up to credit note value
      const origBalance = Number(orig.balanceMinor ?? orig.balance_minor ?? 0);
      const balanceReduction = Math.min(origBalance, totalMinor);
      if (balanceReduction > 0) {
        await q.exec(
          'UPDATE wholesale_invoices SET balance_minor = ?, updated_at = now() WHERE id = ? AND tenant_id = ?',
          [origBalance - balanceReduction, orig.id, tenantId],
        );
      }

      await q.exec(
        `INSERT INTO wholesale_invoices (
          id, tenant_id, branch_id, number, kind, status, bdate,
          wholesale_customer_id, customer_name, customer_company, customer_phone, customer_gstin, customer_state_code,
          billing_address, shipping_address, linked_invoice_id, intra,
          subtotal_minor, discount_minor, bill_discount_minor, taxable_minor, cgst_minor, sgst_minor, igst_minor,
          round_off_minor, total_minor, paid_minor, balance_minor, payment_method, notes, created_by
        ) VALUES (?, ?, ?, ?, 'credit_note', 'posted', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, 0, ?, ?, 0, 'credit', ?, ?)`,
        [
          cnId,
          tenantId,
          branch.branchId,
          cnNumber,
          bdate,
          orig.wholesaleCustomerId ?? orig.wholesale_customer_id ?? null,
          orig.customerName ?? orig.customer_name ?? null,
          orig.customerCompany ?? orig.customer_company ?? null,
          orig.customerPhone ?? orig.customer_phone ?? null,
          orig.customerGstin ?? orig.customer_gstin ?? null,
          orig.customerStateCode ?? orig.customer_state_code ?? null,
          orig.billingAddress ?? orig.billing_address ?? null,
          orig.shippingAddress ?? orig.shipping_address ?? null,
          orig.id,
          intra,
          subtotalMinor,
          taxableMinor,
          cgstTotal,
          sgstTotal,
          igstTotal,
          totalMinor,
          totalMinor,
          notes || `Credit Note against ${orig.number}`,
          ctx.user!.id,
        ],
      );

      const restockedIds: string[] = [];
      for (const l of cnLines) {
        await q.exec(
          `INSERT INTO wholesale_invoice_lines (
            id, tenant_id, wholesale_invoice_id, pos, item_id, name, sku, hsn, unit,
            qty_milli, cost_minor, price_minor, discount_minor, tax_rate_bp,
            taxable_minor, cgst_minor, sgst_minor, igst_minor, total_minor, profit_minor, restocked,
            batch_no, expiry, mrp_minor, free_qty_milli, discount_bp, pack, company
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            l.id,
            tenantId,
            cnId,
            l.pos,
            l.itemId,
            l.name,
            l.sku,
            l.hsn,
            l.unit,
            l.qtyMilli,
            l.costMinor,
            l.priceMinor,
            l.taxRateBp,
            l.taxableMinor,
            l.cgstMinor,
            l.sgstMinor,
            l.igstMinor,
            l.totalMinor,
            l.profitMinor,
            restock,
            l.batchNo,
            l.expiry,
            l.mrpMinor,
            l.freeQtyMilli,
            l.discountBp,
            l.pack,
            l.company,
          ],
        );

        if (restock && l.itemId) {
          restockedIds.push(l.itemId);
          // Back into the batches the goods left from (the sale's stock moves for this line), billed and free qty.
          const outMoves = await q.query<any>(
            `SELECT item_id, qty_milli, batch_no, expiry, unit_cost_minor FROM stock_moves
             WHERE tenant_id = ? AND ref_type = 'wholesale_invoice' AND ref_id = ? AND ref_line_id = ? AND qty_milli < 0
             ORDER BY expiry NULLS LAST, seq`,
            [tenantId, orig.id, l.origLineId],
          );
          let left = l.qtyMilli + l.freeQtyMilli;
          const note = `Wholesale Return ${cnNumber} (${orig.number})`;
          for (const m of outMoves) {
            if (left <= 0) break;
            const take = Math.min(left, -Number(m.qtyMilli ?? m.qty_milli ?? 0));
            if (take <= 0) continue;
            left -= take;
            await q.exec(
              `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, unit_cost_minor, user_id, bdate, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'return', 'wholesale_credit_note', ?, ?, ?, ?, ?, ?, ?, ?)`,
              [newId('sm'), tenantId, branch.branchId, m.itemId ?? m.item_id ?? l.itemId, branch.branchCode, take, cnId, l.id,
                m.batchNo ?? m.batch_no ?? null, m.expiry ?? null, m.unitCostMinor ?? m.unit_cost_minor ?? null, ctx.user!.id, bdate, note],
            );
          }
          if (left > 0) {
            await q.exec(
              `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, user_id, bdate, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'return', 'wholesale_credit_note', ?, ?, ?, ?, ?)`,
              [newId('sm'), tenantId, branch.branchId, l.itemId, branch.branchCode, left, cnId, l.id, ctx.user!.id, bdate, note],
            );
          }
        }
      }

      if (restockedIds.length > 0) {
        await syncItemStockStatus(q, tenantId, restockedIds, branch.branchId);
      }

      await audit(q, ctx, { action: 'wholesale_credit_note.create', entity: 'wholesale_invoice', entityId: cnId, detail: { number: cnNumber, linkedTo: orig.number, restock, totalMinor } });
      return { creditNoteId: cnId, number: cnNumber, totalMinor, restock };
    });

    const cnInv = await ctx.db.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [result.creditNoteId, tenantId]);
    return { creditNote: mapInvoiceRow(cnInv), ...result };
  });

  // ── 7. VOID WHOLESALE INVOICE ─────────────────────────────────────────────
  r.post('/api/wholesale/invoices/:id/void', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const reason = V.optStr(ctx.body?.reason, 'Void reason', 250) || 'Voided by user';
    const bdate = toKolkataYMD(new Date());

    const voidedInv = await ctx.db.tx(async (q) => {
      const inv = await q.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ? FOR UPDATE', [ctx.params.id, tenantId]);
      if (!inv) throw notFound('Wholesale invoice');
      if (inv.status === 'voided') throw bad('Wholesale invoice is already voided.', 'VALIDATION');
      if (inv.kind === 'sale') {
        const cn = await q.one<any>(
          "SELECT number FROM wholesale_invoices WHERE tenant_id = ? AND linked_invoice_id = ? AND kind = 'credit_note' AND status = 'posted' LIMIT 1",
          [tenantId, inv.id],
        );
        if (cn) throw bad(`Credit note ${cn.number} is already issued against this invoice. Cancel it with a return instead of voiding.`, 'VALIDATION');
      }

      const lines = await q.query<any>(
        'SELECT * FROM wholesale_invoice_lines WHERE wholesale_invoice_id = ? AND tenant_id = ?',
        [inv.id, tenantId],
      );
      const branchId = inv.branchId ?? inv.branch_id ?? 'MAIN';
      const branch = await resolveCanonicalBranch(q, tenantId, branchId);

      await q.exec(
        "UPDATE wholesale_invoices SET status = 'voided', balance_minor = 0, void_reason = ?, updated_at = now() WHERE id = ? AND tenant_id = ?",
        [reason, inv.id, tenantId],
      );
      await q.exec(
        "UPDATE wholesale_payments SET status = 'reversed' WHERE wholesale_invoice_id = ? AND tenant_id = ?",
        [inv.id, tenantId],
      );

      if (inv.kind === 'sale') {
        const itemIds: string[] = [];
        const note = `Voided Wholesale Invoice ${inv.number}: ${reason}`;
        // Every stock move the sale made is put back, batch for batch (free quantity included).
        const outMoves = await q.query<any>(
          `SELECT item_id, qty_milli, ref_line_id, batch_no, expiry, unit_cost_minor FROM stock_moves
           WHERE tenant_id = ? AND ref_type = 'wholesale_invoice' AND ref_id = ? AND qty_milli < 0`,
          [tenantId, inv.id],
        );
        if (outMoves.length > 0) {
          for (const m of outMoves) {
            const itemId = m.itemId ?? m.item_id;
            itemIds.push(itemId);
            await q.exec(
              `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, ref_line_id, batch_no, expiry, unit_cost_minor, user_id, bdate, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'return', 'wholesale_void', ?, ?, ?, ?, ?, ?, ?, ?)`,
              [newId('sm'), tenantId, branch.branchId, itemId, branch.branchCode, -Number(m.qtyMilli ?? m.qty_milli), inv.id, m.refLineId ?? m.ref_line_id ?? null,
                m.batchNo ?? m.batch_no ?? null, m.expiry ?? null, m.unitCostMinor ?? m.unit_cost_minor ?? null, ctx.user!.id, bdate, note],
            );
          }
        } else {
          for (const l of lines) {
            const itemId = l.itemId ?? l.item_id;
            const qtyMilli = Number(l.qtyMilli ?? l.qty_milli ?? 0);
            if (!itemId || qtyMilli <= 0) continue;
            itemIds.push(itemId);
            await q.exec(
              `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id, user_id, bdate, notes)
               VALUES (?, ?, ?, ?, ?, ?, 'return', 'wholesale_void', ?, ?, ?, ?)`,
              [newId('sm'), tenantId, branch.branchId, itemId, branch.branchCode, qtyMilli, inv.id, ctx.user!.id, bdate, note],
            );
          }
        }
        if (itemIds.length > 0) {
          await syncItemStockStatus(q, tenantId, [...new Set(itemIds)], branch.branchId);
        }
      }

      await audit(q, ctx, { action: 'wholesale_invoice.void', entity: 'wholesale_invoice', entityId: inv.id, detail: { number: inv.number, reason } });
      return q.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [inv.id, tenantId]);
    });

    return { invoice: mapInvoiceRow(voidedInv) };
  });

  // ── 7a. BUYER KHATA: statement and payment received against the oldest bills ──
  r.get('/api/wholesale/customers/:id/ledger', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const cust = await ctx.db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [ctx.params.id, tenantId]);
    if (!cust) throw notFound('Wholesale customer');
    const [invRows, payRows] = await Promise.all([
      ctx.db.query<any>(
        `SELECT id, number, kind, status, bdate, total_minor, balance_minor, linked_invoice_id, custom, created_at
         FROM wholesale_invoices WHERE tenant_id = ? AND wholesale_customer_id = ? AND status = 'posted'
         ORDER BY created_at ASC`,
        [tenantId, cust.id],
      ),
      ctx.db.query<any>(
        `SELECT p.id, p.method, p.amount_minor, p.reference, p.bdate, p.created_at, wi.number AS invoice_number, wi.id AS invoice_id
         FROM wholesale_payments p
         LEFT JOIN wholesale_invoices wi ON wi.id = p.wholesale_invoice_id AND wi.tenant_id = p.tenant_id
         WHERE p.tenant_id = ? AND p.wholesale_customer_id = ? AND p.status = 'posted' AND p.kind = 'receipt'
         ORDER BY p.created_at ASC`,
        [tenantId, cust.id],
      ),
    ]);
    const today = toKolkataYMD(new Date());
    const n = (v: unknown) => Number(v ?? 0) || 0;
    const entries = [
      ...invRows.map((i) => {
        const custom = jsonObj(i.custom);
        const isSale = i.kind === 'sale';
        return {
          at: String(i.createdAt ?? i.created_at),
          date: String(i.bdate),
          type: isSale ? 'bill' : 'credit_note',
          ref: i.number,
          invoiceId: i.id,
          debitMinor: isSale ? n(i.totalMinor ?? i.total_minor) : 0,
          creditMinor: isSale ? 0 : n(i.totalMinor ?? i.total_minor),
          note: isSale
            ? (custom.dueDate ? `Due ${ymdText(custom.dueDate)}` : '')
            : 'Goods returned',
          balanceDueMinor: isSale ? n(i.balanceMinor ?? i.balance_minor) : 0,
          overdue: isSale && n(i.balanceMinor ?? i.balance_minor) > 0 && Boolean(custom.dueDate) && String(custom.dueDate) < today,
        };
      }),
      ...payRows.map((p) => ({
        at: String(p.createdAt ?? p.created_at),
        date: String(p.bdate ?? ''),
        type: 'payment',
        ref: `${String(p.method).toUpperCase()}${p.reference ? ` · ${p.reference}` : ''}`,
        invoiceId: p.invoiceId ?? p.invoice_id ?? null,
        debitMinor: 0,
        creditMinor: n(p.amountMinor ?? p.amount_minor),
        note: p.invoiceNumber ?? p.invoice_number ? `Against ${p.invoiceNumber ?? p.invoice_number}` : '',
        balanceDueMinor: 0,
        overdue: false,
      })),
    ].sort((a, z) => (a.at < z.at ? -1 : a.at > z.at ? 1 : 0));
    let running = 0;
    const withRunning = entries.map((e) => {
      running += e.debitMinor - e.creditMinor;
      const { at: _at, ...rest } = e;
      return { ...rest, runningMinor: running };
    });
    const outstandingMinor = invRows.filter((i) => i.kind === 'sale').reduce((s, i) => s + n(i.balanceMinor ?? i.balance_minor), 0);
    const overdueMinor = withRunning.filter((e) => e.overdue).reduce((s, e) => s + e.balanceDueMinor, 0);
    return {
      customer: mapCustomerRow({ ...cust, unpaid_invoices_minor: outstandingMinor }),
      entries: withRunning,
      outstandingMinor,
      overdueMinor,
    };
  });

  r.post('/api/wholesale/customers/:id/receipts', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const b = ctx.body ?? {};
    const method = V.oneOf(String(b.method || 'cash').toLowerCase(), 'Payment method', ['cash', 'upi', 'cheque', 'bank', 'card'] as const, 'cash');
    const amountMinor = V.int(b.amountMinor, 'Payment amount', { min: 1 });
    const reference = V.optStr(b.reference, 'Reference', 100);
    const notes = V.optStr(b.notes, 'Notes', 300);
    const bdate = toKolkataYMD(new Date());

    const result = await ctx.db.tx(async (q) => {
      const cust = await q.one<any>('SELECT id, name FROM wholesale_customers WHERE id = ? AND tenant_id = ? FOR UPDATE', [ctx.params.id, tenantId]);
      if (!cust) throw notFound('Wholesale customer');
      // Oldest unpaid bill first.
      const bills = await q.query<any>(
        `SELECT * FROM wholesale_invoices
         WHERE tenant_id = ? AND wholesale_customer_id = ? AND kind = 'sale' AND status = 'posted' AND balance_minor > 0
         ORDER BY bdate ASC, created_at ASC FOR UPDATE`,
        [tenantId, cust.id],
      );
      const due = bills.reduce((s, i) => s + Number(i.balanceMinor ?? i.balance_minor ?? 0), 0);
      if (due <= 0) throw bad(`${cust.name} has no unpaid bills.`, 'VALIDATION');
      if (amountMinor > due) throw bad(`Amount is more than the total due of ₹${(due / 100).toFixed(2)}.`, 'VALIDATION');
      let left = amountMinor;
      const allocations: { number: string; amountMinor: number }[] = [];
      for (const inv of bills) {
        if (left <= 0) break;
        const bal = Number(inv.balanceMinor ?? inv.balance_minor ?? 0);
        const take = Math.min(bal, left);
        left -= take;
        await q.exec(
          'UPDATE wholesale_invoices SET paid_minor = paid_minor + ?, balance_minor = balance_minor - ?, updated_at = now() WHERE id = ? AND tenant_id = ?',
          [take, take, inv.id, tenantId],
        );
        await q.exec(
          `INSERT INTO wholesale_payments (
            id, tenant_id, branch_id, wholesale_invoice_id, wholesale_customer_id, kind, method, amount_minor, reference, notes, bdate, status, created_by
          ) VALUES (?, ?, ?, ?, ?, 'receipt', ?, ?, ?, ?, ?, 'posted', ?)`,
          [newId('wp'), tenantId, inv.branchId ?? inv.branch_id ?? null, inv.id, cust.id, method, take, reference || null, notes || null, bdate, ctx.user!.id],
        );
        allocations.push({ number: inv.number, amountMinor: take });
      }
      await audit(q, ctx, { action: 'wholesale_payment.receipt', entity: 'wholesale_customer', entityId: cust.id, detail: { amountMinor, method, allocations } });
      return { allocations, remainingDueMinor: due - amountMinor };
    });
    return result;
  });

  // ── 7b. PRINT / PDF: the wholesale bill (its own A4 format, not the retail bill) ──
  r.get('/api/wholesale/invoices/:id/print', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const bill = await loadWholesaleBill(ctx.db, ctx.user!.tenantId, ctx.params.id);
    if (ctx.query?.format === 'pdf' || ctx.query?.download === 'true') {
      const pdf = await generateWholesaleBillPdf(bill);
      const safe = (bill.number || 'WH').replace(/[^a-zA-Z0-9_-]/g, '_');
      return new FileResponse(pdf, 'application/pdf', `Wholesale_${bill.kind === 'credit_note' ? 'Credit_Note' : 'Invoice'}_${safe}.pdf`, ctx.query?.download === 'true' ? 'attachment' : 'inline');
    }
    let qr = '';
    if (bill.shop.upiId && bill.kind === 'sale' && bill.totals.balanceMinor > 0) {
      qr = qrSvg(upiUri({ vpa: bill.shop.upiId, name: bill.shop.name, amountMinor: bill.totals.balanceMinor, note: `Bill ${bill.number}` }), { size: 120 });
    }
    return new HtmlResponse(renderWholesaleBillDoc(bill, { qrSvg: qr, autoPrint: ctx.query?.autoprint === 'true' }));
  });

  // ── 8. WHOLESALE SALES ANALYSIS ───────────────────────────────────────────
  r.get('/api/wholesale/analysis', ...gate, async (ctx) => {
    assertWholesaleRole(ctx);
    const tenantId = ctx.user!.tenantId;
    const { from, to } = resolveDateRange(ctx.query?.period ?? ctx.query?.datePreset ?? 'month', ctx.query?.from, ctx.query?.to);
    const scope = await resolveBranchScope(ctx);

    let where = "wi.tenant_id = ? AND wi.status = 'posted'";
    const params: unknown[] = [tenantId];
    if (!scope.isSuperAdminAll && scope.branchId) {
      where += ' AND wi.branch_id = ?';
      params.push(scope.branchId);
    }
    if (from) {
      where += ' AND wi.bdate >= ?';
      params.push(from);
    }
    if (to) {
      where += ' AND wi.bdate <= ?';
      params.push(to);
    }

    const kpiRow = await ctx.db.one<any>(
      `SELECT
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.total_minor ELSE 0 END), 0)::bigint AS gross_sales_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.taxable_minor ELSE -wi.taxable_minor END), 0)::bigint AS net_taxable_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.cgst_minor ELSE -wi.cgst_minor END), 0)::bigint AS cgst_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.sgst_minor ELSE -wi.sgst_minor END), 0)::bigint AS sgst_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.igst_minor ELSE -wi.igst_minor END), 0)::bigint AS igst_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.balance_minor ELSE 0 END), 0)::bigint AS outstanding_receivables_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'credit_note' THEN wi.total_minor ELSE 0 END), 0)::bigint AS returns_total_minor,
         COUNT(*) FILTER (WHERE wi.kind = 'sale')::int AS invoice_count,
         COUNT(*) FILTER (WHERE wi.kind = 'credit_note')::int AS credit_note_count
       FROM wholesale_invoices wi
       WHERE ${where}`,
      params,
    );

    const profitRow = await ctx.db.one<any>(
      `SELECT
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN ROUND(((wil.qty_milli + COALESCE(wil.free_qty_milli, 0)) * wil.cost_minor) / 1000.0) ELSE -ROUND(((wil.qty_milli + COALESCE(wil.free_qty_milli, 0)) * wil.cost_minor) / 1000.0) END), 0)::bigint AS cogs_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.profit_minor ELSE -wil.profit_minor END), 0)::bigint AS gross_profit_minor
       FROM wholesale_invoice_lines wil
       JOIN wholesale_invoices wi ON wi.id = wil.wholesale_invoice_id AND wi.tenant_id = wil.tenant_id
       WHERE ${where}`,
      params,
    );

    const topBuyerRows = await ctx.db.query<any>(
      `SELECT
         wi.wholesale_customer_id AS customer_id,
         COALESCE(MAX(wi.customer_company), MAX(wi.customer_name), 'Buyer') AS buyer_name,
         MAX(wi.customer_gstin) AS gstin,
         COUNT(*) FILTER (WHERE wi.kind = 'sale')::int AS invoice_count,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.total_minor ELSE -wi.total_minor END), 0)::bigint AS revenue_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.balance_minor ELSE 0 END), 0)::bigint AS unpaid_minor
       FROM wholesale_invoices wi
       WHERE ${where}
       GROUP BY wi.wholesale_customer_id
       ORDER BY revenue_minor DESC
       LIMIT 10`,
      params,
    );

    const topSkuRows = await ctx.db.query<any>(
      `SELECT
         wil.item_id,
         MAX(wil.name) AS item_name,
         MAX(wil.unit) AS unit,
         MAX(wil.hsn) AS hsn,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.qty_milli ELSE -wil.qty_milli END), 0)::bigint AS qty_milli,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.total_minor ELSE -wil.total_minor END), 0)::bigint AS revenue_minor,
         COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.profit_minor ELSE -wil.profit_minor END), 0)::bigint AS profit_minor
       FROM wholesale_invoice_lines wil
       JOIN wholesale_invoices wi ON wi.id = wil.wholesale_invoice_id AND wi.tenant_id = wil.tenant_id
       WHERE ${where}
       GROUP BY wil.item_id
       ORDER BY revenue_minor DESC
       LIMIT 10`,
      params,
    );

    const [dailyRows, payRows, rateRows, openRows] = await Promise.all([
      ctx.db.query<any>(
        `SELECT wi.bdate AS day,
                COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wi.total_minor ELSE 0 END), 0)::bigint AS sales_minor,
                COALESCE(SUM(CASE WHEN wi.kind = 'credit_note' THEN wi.total_minor ELSE 0 END), 0)::bigint AS returns_minor,
                COUNT(*) FILTER (WHERE wi.kind = 'sale')::int AS bills
         FROM wholesale_invoices wi WHERE ${where} GROUP BY wi.bdate ORDER BY wi.bdate ASC`,
        params,
      ),
      ctx.db.query<any>(
        `SELECT p.method, COALESCE(SUM(p.amount_minor), 0)::bigint AS amount_minor, COUNT(*)::int AS cnt
         FROM wholesale_payments p
         JOIN wholesale_invoices wi ON wi.id = p.wholesale_invoice_id AND wi.tenant_id = p.tenant_id
         WHERE ${where.replace(/wi\.bdate/g, 'p.bdate')} AND p.status = 'posted' AND p.kind = 'receipt'
         GROUP BY p.method ORDER BY amount_minor DESC`,
        params,
      ),
      ctx.db.query<any>(
        `SELECT wil.tax_rate_bp,
                COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.taxable_minor ELSE -wil.taxable_minor END), 0)::bigint AS taxable_minor,
                COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.cgst_minor + wil.sgst_minor ELSE -(wil.cgst_minor + wil.sgst_minor) END), 0)::bigint AS cgst_sgst_minor,
                COALESCE(SUM(CASE WHEN wi.kind = 'sale' THEN wil.igst_minor ELSE -wil.igst_minor END), 0)::bigint AS igst_minor
         FROM wholesale_invoice_lines wil
         JOIN wholesale_invoices wi ON wi.id = wil.wholesale_invoice_id AND wi.tenant_id = wil.tenant_id
         WHERE ${where} GROUP BY wil.tax_rate_bp ORDER BY wil.tax_rate_bp`,
        params,
      ),
      // Every unpaid bill today, whatever the period: for ageing and overdue.
      ctx.db.query<any>(
        `SELECT wi.bdate, wi.balance_minor, wi.custom FROM wholesale_invoices wi
         WHERE wi.tenant_id = ? AND wi.status = 'posted' AND wi.kind = 'sale' AND wi.balance_minor > 0
         ${!scope.isSuperAdminAll && scope.branchId ? 'AND wi.branch_id = ?' : ''}`,
        !scope.isSuperAdminAll && scope.branchId ? [tenantId, scope.branchId] : [tenantId],
      ),
    ]);
    const todayYmd = toKolkataYMD(new Date());
    const ageing = [
      { label: '0–30 days', minDays: 0, maxDays: 30, amountMinor: 0, bills: 0 },
      { label: '31–60 days', minDays: 31, maxDays: 60, amountMinor: 0, bills: 0 },
      { label: '61–90 days', minDays: 61, maxDays: 90, amountMinor: 0, bills: 0 },
      { label: 'Over 90 days', minDays: 91, maxDays: 100000, amountMinor: 0, bills: 0 },
    ];
    let totalDueMinor = 0;
    let overdueMinor = 0;
    for (const o of openRows) {
      const bal = Number(o.balanceMinor ?? o.balance_minor ?? 0);
      const days = Math.max(0, Math.round((Date.parse(`${todayYmd}T00:00:00Z`) - Date.parse(`${String(o.bdate).slice(0, 10)}T00:00:00Z`)) / 86_400_000));
      const bucket = ageing.find((a) => days >= a.minDays && days <= a.maxDays) ?? ageing[3];
      bucket.amountMinor += bal;
      bucket.bills += 1;
      totalDueMinor += bal;
      const due = jsonObj(o.custom).dueDate;
      if (due && String(due) < todayYmd) overdueMinor += bal;
    }

    const cgstMinor = Number(kpiRow?.cgstMinor ?? kpiRow?.cgst_minor ?? 0);
    const sgstMinor = Number(kpiRow?.sgstMinor ?? kpiRow?.sgst_minor ?? 0);
    const igstMinor = Number(kpiRow?.igstMinor ?? kpiRow?.igst_minor ?? 0);

    return {
      kpis: {
        grossSalesMinor: Number(kpiRow?.grossSalesMinor ?? kpiRow?.gross_sales_minor ?? 0),
        netTaxableMinor: Number(kpiRow?.netTaxableMinor ?? kpiRow?.net_taxable_minor ?? 0),
        cgstMinor,
        sgstMinor,
        igstMinor,
        totalGstMinor: cgstMinor + sgstMinor + igstMinor,
        cogsMinor: Number(profitRow?.cogsMinor ?? profitRow?.cogs_minor ?? 0),
        grossProfitMinor: Number(profitRow?.grossProfitMinor ?? profitRow?.gross_profit_minor ?? 0),
        outstandingReceivablesMinor: Number(kpiRow?.outstandingReceivablesMinor ?? kpiRow?.outstanding_receivables_minor ?? 0),
        returnsTotalMinor: Number(kpiRow?.returnsTotalMinor ?? kpiRow?.returns_total_minor ?? 0),
        invoiceCount: Number(kpiRow?.invoiceCount ?? kpiRow?.invoice_count ?? 0),
        creditNoteCount: Number(kpiRow?.creditNoteCount ?? kpiRow?.credit_note_count ?? 0),
      },
      topBuyers: topBuyerRows.map((bRow) => ({
        customerId: bRow.customerId ?? bRow.customer_id,
        name: bRow.buyerName ?? bRow.buyer_name,
        gstin: bRow.gstin ?? null,
        invoiceCount: Number(bRow.invoiceCount ?? bRow.invoice_count ?? 0),
        revenueMinor: Number(bRow.revenueMinor ?? bRow.revenue_minor ?? 0),
        unpaidMinor: Number(bRow.unpaidMinor ?? bRow.unpaid_minor ?? 0),
      })),
      topSkus: topSkuRows.map((sRow) => ({
        itemId: sRow.itemId ?? sRow.item_id,
        name: sRow.itemName ?? sRow.item_name,
        unit: sRow.unit ?? 'pcs',
        hsn: sRow.hsn ?? '',
        qtyMilli: Number(sRow.qtyMilli ?? sRow.qty_milli ?? 0),
        revenueMinor: Number(sRow.revenueMinor ?? sRow.revenue_minor ?? 0),
        profitMinor: Number(sRow.profitMinor ?? sRow.profit_minor ?? 0),
      })),
      daily: dailyRows.map((d) => ({
        day: String(d.day),
        salesMinor: Number(d.salesMinor ?? d.sales_minor ?? 0),
        returnsMinor: Number(d.returnsMinor ?? d.returns_minor ?? 0),
        bills: Number(d.bills ?? 0),
      })),
      payModes: payRows.map((p) => ({ method: String(p.method), amountMinor: Number(p.amountMinor ?? p.amount_minor ?? 0), count: Number(p.cnt ?? 0) })),
      gstByRate: rateRows.map((g) => ({
        rateBp: Number(g.taxRateBp ?? g.tax_rate_bp ?? 0),
        taxableMinor: Number(g.taxableMinor ?? g.taxable_minor ?? 0),
        cgstSgstMinor: Number(g.cgstSgstMinor ?? g.cgst_sgst_minor ?? 0),
        igstMinor: Number(g.igstMinor ?? g.igst_minor ?? 0),
      })),
      receivables: { totalDueMinor, overdueMinor, ageing: ageing.map(({ label, amountMinor, bills }) => ({ label, amountMinor, bills })) },
      range: { from, to },
    };
  });
}

/** Everything the wholesale bill prints, read from the wholesale tables only. */
async function loadWholesaleBill(db: Queryable, tenantId: string, id: string): Promise<WholesaleBillInput> {
  const inv = await db.one<any>('SELECT * FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [id, tenantId]);
  if (!inv) throw notFound('Wholesale invoice');
  const custId = inv.wholesaleCustomerId ?? inv.wholesale_customer_id;
  const [lines, cust, shop, linked, creator] = await Promise.all([
    db.query<any>('SELECT * FROM wholesale_invoice_lines WHERE wholesale_invoice_id = ? AND tenant_id = ? ORDER BY pos ASC', [inv.id, tenantId]),
    custId ? db.one<any>('SELECT * FROM wholesale_customers WHERE id = ? AND tenant_id = ?', [custId, tenantId]) : Promise.resolve(null),
    resolveShopWholesaleProfile(db, tenantId),
    inv.linkedInvoiceId ?? inv.linked_invoice_id
      ? db.one<any>('SELECT number FROM wholesale_invoices WHERE id = ? AND tenant_id = ?', [inv.linkedInvoiceId ?? inv.linked_invoice_id, tenantId])
      : Promise.resolve(null),
    inv.createdBy ?? inv.created_by
      ? db.one<any>('SELECT name FROM users WHERE id = ?', [inv.createdBy ?? inv.created_by]).catch(() => null)
      : Promise.resolve(null),
  ]);
  const custom = jsonObj(inv.custom);
  const buyer = cust ? mapCustomerRow(cust) : null;
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const createdAt = inv.createdAt ?? inv.created_at;
  const fmtTime = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  return {
    kind: inv.kind === 'credit_note' ? 'credit_note' : 'sale',
    status: inv.status,
    number: inv.number,
    dateText: createdAt ? fmtTime(new Date(createdAt)) : ymdText(inv.bdate),
    dueDateText: custom.dueDate ? ymdText(custom.dueDate) : null,
    orderRef: custom.orderRef ?? null,
    linkedNumber: linked?.number ?? null,
    intra: Boolean(inv.intra),
    paymentMethod: inv.paymentMethod ?? inv.payment_method ?? null,
    notes: inv.notes ?? null,
    shop,
    buyer: {
      name: inv.customerCompany ?? inv.customer_company ?? inv.customerName ?? inv.customer_name ?? buyer?.companyName ?? 'Buyer',
      contactPerson: buyer?.contactPerson ?? null,
      phone: inv.customerPhone ?? inv.customer_phone ?? buyer?.phone ?? null,
      gstin: inv.customerGstin ?? inv.customer_gstin ?? null,
      drugLicenceNo: custom.buyerDrugLicenceNo ?? buyer?.drugLicenceNo ?? null,
      stateCode: inv.customerStateCode ?? inv.customer_state_code ?? buyer?.stateCode ?? null,
      billingAddress: inv.billingAddress ?? inv.billing_address ?? null,
      shippingAddress: inv.shippingAddress ?? inv.shipping_address ?? null,
    },
    lines: lines.map((l) => ({
      name: l.name,
      company: l.company ?? null,
      pack: l.pack ?? null,
      hsn: l.hsn ?? null,
      batchNo: l.batchNo ?? l.batch_no ?? null,
      expiry: l.expiry ?? null,
      qtyMilli: n(l.qtyMilli ?? l.qty_milli),
      freeQtyMilli: n(l.freeQtyMilli ?? l.free_qty_milli),
      mrpMinor: n(l.mrpMinor ?? l.mrp_minor),
      priceMinor: n(l.priceMinor ?? l.price_minor),
      discountMinor: n(l.discountMinor ?? l.discount_minor),
      discountBp: n(l.discountBp ?? l.discount_bp),
      taxRateBp: n(l.taxRateBp ?? l.tax_rate_bp),
      taxableMinor: n(l.taxableMinor ?? l.taxable_minor),
      cgstMinor: n(l.cgstMinor ?? l.cgst_minor),
      sgstMinor: n(l.sgstMinor ?? l.sgst_minor),
      igstMinor: n(l.igstMinor ?? l.igst_minor),
      totalMinor: n(l.totalMinor ?? l.total_minor),
    })),
    totals: {
      subtotalMinor: n(inv.subtotalMinor ?? inv.subtotal_minor),
      discountMinor: n(inv.discountMinor ?? inv.discount_minor),
      taxableMinor: n(inv.taxableMinor ?? inv.taxable_minor),
      cgstMinor: n(inv.cgstMinor ?? inv.cgst_minor),
      sgstMinor: n(inv.sgstMinor ?? inv.sgst_minor),
      igstMinor: n(inv.igstMinor ?? inv.igst_minor),
      totalMinor: n(inv.totalMinor ?? inv.total_minor),
      paidMinor: n(inv.paidMinor ?? inv.paid_minor),
      balanceMinor: n(inv.balanceMinor ?? inv.balance_minor),
    },
    previousDuesMinor: custom.previousDuesMinor != null ? n(custom.previousDuesMinor) : null,
    billedBy: custom.billedBy ?? creator?.name ?? null,
    printedAtText: fmtTime(new Date()),
  };
}
