import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { createApp } from '../src/app.ts';
import { connectPg, migrate, type DB } from '../src/db/index.ts';
import { hashPassword, passwordStamp, signToken } from '../src/security.ts';
import { looseQtyMilli } from '../../shared/productSettings.ts';
import { splitQty } from '../../shared/stockImport.ts';
import { startTestDb, type TestDb } from './support/testdb.ts';

const SECRET = 'test-secret-long-enough-32-chars-at-least';
const T = 't_pharmacy_e2e';
let pg: TestDb | null = null;
let db: DB;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, who = 'owner') {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // HTML or plain text
  }
  return { status: res.status, body: parsed, raw: text };
}

before(async () => {
  pg = await startTestDb();
  if (!pg) return;
  db = await connectPg(pg.url);
  await migrate(db);

  await db.exec(
    `INSERT INTO tenants (id, name, business_type, gstin, state_code, address, phone, invoice_prefix)
     VALUES (?, 'Atriowings Medicals', 'pharmacy', '33AABCU9603R1ZM', '33', '12 Anna Salai, Chennai', '9876543210', 'ATR')`,
    [T],
  );
  await db.exec(
    `INSERT INTO branches (id, tenant_id, name, code, active)
     VALUES ('b_main', ?, 'Main Branch', 'MAIN', true)`,
    [T],
  );

  const pw = hashPassword('TestPass123!');
  for (const [role, branch] of [['owner', null], ['manager', 'b_main'], ['cashier', 'b_main']] as const) {
    await db.exec(
      `INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, true)`,
      [`u_${role}`, T, branch, `User ${role}`, `${role}@e2e.local`, pw, role],
    );
    tokens[role] = signToken(
      { sub: `u_${role}`, tid: T, ph: passwordStamp(pw), role, branchId: branch } as any,
      SECRET,
      3600,
    );
  }

  await db.exec(
    `INSERT INTO counters (id, tenant_id, branch_id, name, code, status)
     VALUES ('cnt_1', ?, 'b_main', 'Counter 1', 'C1', 'ACTIVE')`,
    [T],
  );

  const app = createApp(db, { secret: SECRET, ttlSeconds: 3600, log: false });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
  await db?.close();
  if (pg) await pg.stop();
});

test('Deep E2E Pharmacy Workflow: Health, RBAC, Stock Import, Loose Sale, Adjustments, Damaged Stock, Supplier Orders & Day Closing', async (t) => {
  if (!pg) {
    t.skip('PostgreSQL test binary unavailable');
    return;
  }

  // 1. Health & RBAC enforcement
  const health = await call('GET', '/api/health', undefined, '');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const cashierForbiddenItem = await call('POST', '/api/items', { name: 'Blocked', priceMinor: 1000 }, 'cashier');
  assert.equal(cashierForbiddenItem.status, 403, 'Cashier must not create items');

  const cashierForbiddenOrder = await call(
    'POST',
    '/api/supplier-orders',
    { lines: [{ itemName: 'Test', orderPacks: 1 }] },
    'cashier',
  );
  assert.equal(cashierForbiddenOrder.status, 403, 'Cashier must not create supplier orders');

  // 2. Create Supplier & Import Batch Stock (20 packs of Dolo 650, Pack of 15, Location A1, Batch DOL2451)
  const supRes = await call('POST', '/api/parties', {
    name: 'Sri Balaji Pharma',
    type: 'supplier',
    phone: '9840011223',
  });
  assert.equal(supRes.status, 200);
  const supplierId = supRes.body.party.id as string;

  const importRes = await call('POST', '/api/stock-import', {
    importId: 'imp_e2e_1',
    fileName: 'e2e-stock.csv',
    rowCount: 1,
    confirm: true,
    bill: { type: 'invoice', hasGst: true, dueDate: '2026-12-31' },
    rows: [
      {
        rowNo: 1,
        target: 'new',
        data: {
          productName: 'Dolo 650 Tablet',
          company: 'Micro Labs Ltd',
          category: 'Medicines / Tablets',
          hsn: '30049099',
          batchNo: 'DOL2451',
          expiry: '10/28',
          pack: "15's",
          packsQty: '20',
          unitsQty: '0',
          freeQty: '0',
          mrp: '34',
          purchaseRate: '22.50',
          saleRate: '31',
          gstRate: '12',
          stockLocation: 'A1',
          discount: '0',
          supplierName: 'Sri Balaji Pharma',
          invoiceNo: 'SBP-1024',
          invoiceDate: '01/12/2026',
        },
      },
    ],
  });
  assert.equal(importRes.status, 200, `Stock import failed: ${importRes.raw}`);
  assert.ok(importRes.raw.includes('"done":true'), `Stock import did not complete: ${importRes.raw}`);

  // 3. Verify GET /api/items, GET /api/inventory/items, and GET /api/stocks return Location, Batch, Expiry, Pack, Supplier
  const itemsRes = await call('GET', '/api/items');
  assert.equal(itemsRes.status, 200);
  const dolo = itemsRes.body.items.find((i: any) => i.name === 'Dolo 650 Tablet');
  assert.ok(dolo, 'Dolo 650 Tablet must exist in /api/items');
  assert.equal(dolo.stockLocation, 'A1');
  assert.equal(dolo.batchNo, 'DOL2451');
  assert.equal(dolo.expiry, '2028-10-31');
  assert.equal(dolo.unitsPerPack, 15);
  assert.equal(dolo.currentStockMilli, 20000);

  const invRes = await call('GET', '/api/inventory/items');
  assert.equal(invRes.status, 200);
  const invDolo = invRes.body.items.find((i: any) => i.id === dolo.id);
  assert.ok(invDolo, 'Dolo must appear in /api/inventory/items');
  assert.equal(invDolo.stockLocation, 'A1');
  assert.equal(invDolo.batchNo, 'DOL2451');
  assert.equal(invDolo.expiry, '2028-10-31');
  assert.equal(invDolo.unitsPerPack, 15);
  assert.equal(invDolo.mrpMinor, 3400);
  assert.equal(invDolo.preferredSupplierName, 'Sri Balaji Pharma');

  const stocksRes = await call('GET', '/api/stocks');
  assert.equal(stocksRes.status, 200);
  assert.equal(stocksRes.body.products.length, 1);
  assert.equal(stocksRes.body.products[0].location, 'A1');

  // 4. Enable Loose Sale & Set Reorder Level via Product Settings
  const psRes = await call('PATCH', `/api/product-settings/${dolo.id}`, {
    looseSale: true,
    unitsPerPack: 15,
    reorderMilli: 25000,
    preferredSupplierId: supplierId,
  });
  assert.equal(psRes.status, 200);
  assert.equal(psRes.body.product.looseSale, true);

  // Verify dashboard flags it in replenishmentNeeded (20 packs <= 25 reorder)
  const dashRes = await call('GET', '/api/inventory/dashboard');
  assert.equal(dashRes.status, 200);
  const dashList = dashRes.body.stats?.replenishmentNeeded ?? dashRes.body.replenishmentNeeded ?? [];
  assert.ok(
    dashList.some((r: any) => r.itemId === dolo.id),
    'Dolo must appear in replenishmentNeeded when stock <= reorderMilli',
  );

  // 5. Open Shift as Cashier & Sell Loose Tablets (2 tablets, then 13 tablets => exact 19 packs left!)
  const shiftRes = await call('POST', '/api/shifts', {
    openingCashMinor: 100000,
    counterId: 'cnt_1',
    location: 'MAIN',
  }, 'cashier');
  assert.equal(shiftRes.status, 200, `Open shift failed: ${JSON.stringify(shiftRes.body)}`);

  const qty2 = looseQtyMilli(2, 15, 20000);
  assert.equal(qty2, 133);
  const inv1 = await call('POST', '/api/invoices', {
    lines: [{ itemId: dolo.id, name: dolo.name, qtyMilli: qty2, priceMinor: 3100 }],
    payments: [{ method: 'cash', amountMinor: 412 }],
    customerName: 'Walk-in Patient',
  }, 'cashier');
  assert.equal(inv1.status, 200, `Invoice 1 failed: ${JSON.stringify(inv1.body)}`);

  const after2 = (await call('GET', '/api/items')).body.items.find((i: any) => i.id === dolo.id);
  assert.equal(after2.currentStockMilli, 19867);
  assert.deepEqual(splitQty(after2.currentStockMilli, 15), { packs: 19, units: 13 });

  const qty13 = looseQtyMilli(13, 15, after2.currentStockMilli);
  assert.equal(qty13, 867);
  const inv2 = await call('POST', '/api/invoices', {
    lines: [{ itemId: dolo.id, name: dolo.name, qtyMilli: qty13, priceMinor: 3100 }],
    payments: [{ method: 'upi', amountMinor: 2688 }],
  }, 'cashier');
  assert.equal(inv2.status, 200, `Invoice 2 failed: ${JSON.stringify(inv2.body)}`);

  const after15 = (await call('GET', '/api/items')).body.items.find((i: any) => i.id === dolo.id);
  assert.equal(after15.currentStockMilli, 19000, '2 + 13 loose tablets must deduct exactly 1 full pack');
  assert.deepEqual(splitQty(after15.currentStockMilli, 15), { packs: 19, units: 0 });

  // Verify thermal bill HTML renders cleanly
  const billHtml = await call('GET', `/api/invoices/${inv1.body.invoice.id}/print`);
  assert.equal(billHtml.status, 200);
  assert.ok(billHtml.raw.includes('Dolo 650 Tablet'), 'Thermal receipt must contain product name');

  // 6. Manual Stock Adjustment (-1 pack) & Ledger verification
  const adjRes = await call('POST', '/api/inventory/adjustments', {
    itemId: dolo.id,
    adjustmentType: 'quantity',
    changeQtyMilli: -1000,
    reason: 'missing',
    notes: 'E2E shelf audit variance',
  });
  assert.equal(adjRes.status, 200, `Stock adjustment failed: ${JSON.stringify(adjRes.body)}`);

  const afterAdj = (await call('GET', '/api/items')).body.items.find((i: any) => i.id === dolo.id);
  assert.equal(afterAdj.currentStockMilli, 18000);

  // 7. Damaged & Defective Stock (1 pack)
  const dmgRes = await call('POST', '/api/inventory/damaged-stock', {
    itemId: dolo.id,
    classification: 'DAMAGED',
    damageReason: 'Water damage in storage',
    qty: 1,
    batchNo: 'DOL2451',
    supplierId,
  });
  assert.equal(dmgRes.status, 200, `Damaged stock failed: ${JSON.stringify(dmgRes.body)}`);

  const dmgStats = await call('GET', '/api/inventory/damaged-stock/stats');
  assert.equal(dmgStats.status, 200);
  assert.equal(Number(dmgStats.body.stats.damagedCount ?? dmgStats.body.stats.damaged_count), 1);

  const afterDmg = (await call('GET', '/api/items')).body.items.find((i: any) => i.id === dolo.id);
  assert.equal(afterDmg.currentStockMilli, 17000);

  // 8. Supplier Refill Order Workflow (Create -> List -> Print Slip -> Status Transitions)
  const poRes = await call('POST', '/api/supplier-orders', {
    supplierId,
    notes: 'Urgent refill for low stock',
    status: 'draft',
    lines: [
      {
        itemId: dolo.id,
        itemName: dolo.name,
        company: 'Micro Labs Ltd',
        sku: dolo.sku,
        hsn: '30049099',
        unitsPerPack: 15,
        orderPacks: 10,
        unitCostMinor: 2250,
      },
    ],
  });
  assert.equal(poRes.status, 200, `Create supplier order failed: ${JSON.stringify(poRes.body)}`);
  assert.equal(poRes.body.order.orderNumber, 'PO-0001');
  assert.equal(poRes.body.order.estimatedTotalMinor, 22500);
  const orderId = poRes.body.order.id as string;

  const poList = await call('GET', '/api/supplier-orders');
  assert.equal(poList.status, 200);
  assert.equal(poList.body.orders.length, 1);

  const poPrint = await call('GET', `/api/supplier-orders/${orderId}/print`);
  assert.equal(poPrint.status, 200);
  assert.ok(poPrint.raw.includes('PO-0001'), 'Print slip must include PO number');
  assert.ok(poPrint.raw.includes('Dolo 650 Tablet'), 'Print slip must include medicine name');
  assert.ok(poPrint.raw.includes('Sri Balaji Pharma'), 'Print slip must include supplier name');
  assert.ok(poPrint.raw.includes('#49364A'), 'Print slip must use Deep Plum brand color');

  const badStatus = await call('PATCH', `/api/supplier-orders/${orderId}/status`, { status: 'bogus' });
  assert.equal(badStatus.status, 400);

  const markSent = await call('PATCH', `/api/supplier-orders/${orderId}/status`, { status: 'sent' });
  assert.equal(markSent.status, 200);
  assert.equal(markSent.body.order.status, 'sent');

  const markRec = await call('PATCH', `/api/supplier-orders/${orderId}/status`, { status: 'received' });
  assert.equal(markRec.status, 200);
  assert.equal(markRec.body.order.status, 'received');

  // 9. Day Closing Preview
  const dcRes = await call('GET', '/api/day-closing/preview');
  assert.equal(dcRes.status, 200, `Day closing preview failed: ${JSON.stringify(dcRes.body)}`);
});
