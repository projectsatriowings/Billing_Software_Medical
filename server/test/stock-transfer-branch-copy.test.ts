import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import '../src/env.ts';
import { createApp } from '../src/app.ts';
import { connectDb, type DB } from '../src/db/index.ts';
import { signToken, hashPassword, passwordStamp, newId } from '../src/security.ts';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-long-enough-32-chars-at-least';
const SUFFIX = String(Date.now());
const TENANT_ID = `t_trf_copy_${SUFFIX}`;
const BRANCH_A = `b_src_${SUFFIX}`;
const BRANCH_B = `b_dst_${SUFFIX}`;
const CAT_PARENT_A = `cat_parent_${SUFFIX}`;
const CAT_CHILD_A = `cat_child_${SUFFIX}`;
const ITEM_A = `itm_src_${SUFFIX}`;

let db: DB;
let server: http.Server;
let base = '';
let mgrAToken = '';
let mgrBToken = '';
let firstTransferId = '';
let createdDestItemId = '';

async function api(method: string, path: string, token: string, body?: any, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, body: json };
}

async function getBranchStockMilli(branchId: string, itemId: string): Promise<number> {
  const row = await db.one<{ total: string | number }>(
    `SELECT COALESCE(SUM(qty_milli), 0)::bigint AS total
     FROM stock_moves
     WHERE tenant_id = ? AND branch_id = ? AND item_id = ?`,
    [TENANT_ID, branchId, itemId],
  );
  return Number(row?.total ?? 0);
}

before(async () => {
  db = await connectDb();
  server = http.createServer(createApp(db, { secret: JWT_SECRET, log: false }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;

  await db.exec(
    `INSERT INTO tenants (id, name, business_type) VALUES (?, 'Branch Copy Test Pharmacy', 'pharmacy')`,
    [TENANT_ID],
  );
  await db.exec(
    `INSERT INTO customer_subscriptions (id, tenant_id, plan_id, billing_cycle, expiry_date, status, payment_status)
     VALUES (?, ?, 'plan_premium', 'monthly', now() + interval '30 days', 'active', 'paid')`,
    [newId('sub'), TENANT_ID],
  );
  await db.exec(
    `INSERT INTO branches (id, tenant_id, name, code, active) VALUES (?, ?, 'Main Store', 'MAIN', true)`,
    [BRANCH_A, TENANT_ID],
  );
  await db.exec(
    `INSERT INTO branches (id, tenant_id, name, code, active) VALUES (?, ?, 'Anna Nagar', 'ANNA', true)`,
    [BRANCH_B, TENANT_ID],
  );

  const pwd = hashPassword('TestPass123!');
  const mgrAId = `u_mgra_${SUFFIX}`;
  const mgrBId = `u_mgrb_${SUFFIX}`;
  await db.exec(
    `INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, assigned_location, active)
     VALUES (?, ?, ?, 'Manager A', ?, ?, 'manager', 'MAIN', true)`,
    [mgrAId, TENANT_ID, BRANCH_A, `mgra_${SUFFIX}@test.local`, pwd],
  );
  await db.exec(
    `INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, assigned_location, active)
     VALUES (?, ?, ?, 'Manager B', ?, ?, 'manager', 'ANNA', true)`,
    [mgrBId, TENANT_ID, BRANCH_B, `mgrb_${SUFFIX}@test.local`, pwd],
  );

  mgrAToken = signToken({ sub: mgrAId, tid: TENANT_ID, branchId: BRANCH_A, ph: passwordStamp(pwd), role: 'manager' }, JWT_SECRET, 3600);
  mgrBToken = signToken({ sub: mgrBId, tid: TENANT_ID, branchId: BRANCH_B, ph: passwordStamp(pwd), role: 'manager' }, JWT_SECRET, 3600);

  // Open a shift for Manager B so POS invoice creation in test 8 works
  await db.exec(
    `INSERT INTO shifts (id, tenant_id, branch_id, user_id, location, opening_cash_minor, status)
     VALUES (?, ?, ?, ?, 'ANNA', 0, 'open')`,
    [newId('shf'), TENANT_ID, BRANCH_B, mgrBId],
  );

  // Parent & child categories in Branch A
  await db.exec(
    `INSERT INTO categories (id, tenant_id, branch_id, parent_id, name, active)
     VALUES (?, ?, ?, NULL, 'Medicines', true)`,
    [CAT_PARENT_A, TENANT_ID, BRANCH_A],
  );
  await db.exec(
    `INSERT INTO categories (id, tenant_id, branch_id, parent_id, name, active)
     VALUES (?, ?, ?, ?, 'Antibiotics', true)`,
    [CAT_CHILD_A, TENANT_ID, BRANCH_A, CAT_PARENT_A],
  );

  // Product in Branch A with 10 units (10000 milli)
  await db.exec(
    `INSERT INTO items (
       id, tenant_id, branch_id, name, sku, barcode, hsn, unit, category, category_id,
       price_minor, cost_minor, mrp_minor, tax_rate_bp, company, track_stock, active
     ) VALUES (
       ?, ?, ?, 'Amoxicillin 500mg', ?, ?, '3004', 'strip', 'Antibiotics', ?,
       8500, 6000, 10000, 1200, 'Cipla', true, true
     )`,
    [ITEM_A, TENANT_ID, BRANCH_A, `AMOX-${SUFFIX}`, `890${SUFFIX.slice(-8)}`, CAT_CHILD_A],
  );
  await db.exec(
    `INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, ref_type, ref_id)
     VALUES (?, ?, ?, ?, 'MAIN', 10000, 'opening', 'opening', ?)`,
    [newId('sm'), TENANT_ID, BRANCH_A, ITEM_A, ITEM_A],
  );
});

after(async () => {
  try {
    await db.exec(`DELETE FROM stock_moves WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM stock_batches WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM stock_transfer_lines WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM stock_transfers WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM payments WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM invoice_lines WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM invoices WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM shifts WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM audit_log WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM items WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM categories WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM number_series WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM users WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM branches WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM customer_subscriptions WHERE tenant_id = ?`, [TENANT_ID]);
    await db.exec(`DELETE FROM tenants WHERE id = ?`, [TENANT_ID]);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await db.close();
  }
});

test('1. Rejects qty above available stock', async () => {
  const res = await api('POST', '/api/stock-transfers', mgrAToken, {
    fromBranch: 'MAIN',
    toBranch: 'ANNA',
    lines: [{ itemId: ITEM_A, qty: 25 }],
  });
  assert.equal(res.status, 400);
});

test('2. Create draft & dispatch reduces sender stock', async () => {
  const createRes = await api('POST', '/api/stock-transfers', mgrAToken, {
    fromBranch: 'MAIN',
    toBranch: 'ANNA',
    lines: [{ itemId: ITEM_A, qty: 4 }],
  });
  assert.equal(createRes.status, 200, JSON.stringify(createRes.body));
  firstTransferId = createRes.body.transferId;
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 10000);

  const dispRes = await api('POST', `/api/stock-transfers/${firstTransferId}/dispatch`, mgrAToken, {});
  assert.equal(dispRes.status, 200, JSON.stringify(dispRes.body));
  assert.equal(dispRes.body.status, 'in_transit');
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 6000);
});

test('3. Receive preview flags new product and missing category chain', async () => {
  const res = await api('GET', `/api/stock-transfers/${firstTransferId}/receive-preview`, mgrBToken);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.newItems.length, 1);
  assert.equal(res.body.newItems[0].itemName, 'Amoxicillin 500mg');
  assert.equal(res.body.newItems[0].categoryName, 'Antibiotics');
  assert.equal(res.body.newItems[0].parentCategoryName, 'Medicines');
  assert.equal(res.body.categoriesToCreate.length, 2);
  assert.deepEqual(res.body.categoriesToCreate[0], { name: 'Medicines', parentName: null });
  assert.deepEqual(res.body.categoriesToCreate[1], { name: 'Antibiotics', parentName: 'Medicines' });
});

test('4. Receive without confirmation returns NEW_ITEMS_CONFIRMATION_REQUIRED (409) and creates nothing', async () => {
  const res = await api('POST', `/api/stock-transfers/${firstTransferId}/receive`, mgrBToken, {});
  assert.equal(res.status, 409, JSON.stringify(res.body));
  assert.equal(res.body?.error?.code, 'NEW_ITEMS_CONFIRMATION_REQUIRED');

  const destItems = await db.query(`SELECT id FROM items WHERE tenant_id = ? AND branch_id = ?`, [TENANT_ID, BRANCH_B]);
  assert.equal(destItems.length, 0);

  const trf = await db.one<{ status: string }>(`SELECT status FROM stock_transfers WHERE id = ?`, [firstTransferId]);
  assert.equal(trf?.status, 'in_transit');
});

test('5. Receive with edited prices creates destination product, category chain, and sets dest_product_id', async () => {
  const preview = await api('GET', `/api/stock-transfers/${firstTransferId}/receive-preview`, mgrBToken);
  const lineId = preview.body.newItems[0].lineId;

  const res = await api('POST', `/api/stock-transfers/${firstTransferId}/receive`, mgrBToken, {
    newItems: [
      {
        lineId,
        costMinor: 6200,
        priceMinor: 9000,
        mrpMinor: 10500,
      },
    ],
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 'completed');

  const destItems = await db.query<any>(
    `SELECT * FROM items WHERE tenant_id = ? AND branch_id = ?`,
    [TENANT_ID, BRANCH_B],
  );
  assert.equal(destItems.length, 1);
  const destItem = destItems[0];
  createdDestItemId = destItem.id;
  assert.notEqual(createdDestItemId, ITEM_A);
  assert.equal(Number(destItem.costMinor ?? destItem.cost_minor), 6200);
  assert.equal(Number(destItem.priceMinor ?? destItem.price_minor), 9000);
  assert.equal(Number(destItem.mrpMinor ?? destItem.mrp_minor), 10500);
  assert.equal(await getBranchStockMilli(BRANCH_B, createdDestItemId), 4000);

  // Verify category chain created in Branch B
  const destCat = await db.one<any>(
    `SELECT c.*, p.name AS parent_name
     FROM categories c
     LEFT JOIN categories p ON p.id = c.parent_id
     WHERE c.tenant_id = ? AND c.id = ?`,
    [TENANT_ID, destItem.categoryId ?? destItem.category_id],
  );
  assert.equal(destCat?.name, 'Antibiotics');
  assert.equal(destCat?.parentName ?? destCat?.parent_name, 'Medicines');

  // Verify dest_product_id on transfer line
  const lineRow = await db.one<any>(`SELECT dest_product_id FROM stock_transfer_lines WHERE id = ?`, [lineId]);
  assert.equal(lineRow?.destProductId ?? lineRow?.dest_product_id, createdDestItemId);
});

test('6. Second transfer of same product needs no prompt and adds to same destination product', async () => {
  const createRes = await api('POST', '/api/stock-transfers', mgrAToken, {
    fromBranch: 'MAIN',
    toBranch: 'ANNA',
    lines: [{ itemId: ITEM_A, qty: 2 }],
    dispatch: true,
  });
  assert.equal(createRes.status, 200, JSON.stringify(createRes.body));
  const secondId = createRes.body.transferId;

  const preview = await api('GET', `/api/stock-transfers/${secondId}/receive-preview`, mgrBToken);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.newItems.length, 0);

  const recv = await api('POST', `/api/stock-transfers/${secondId}/receive`, mgrBToken, {});
  assert.equal(recv.status, 200, JSON.stringify(recv.body));
  assert.equal(await getBranchStockMilli(BRANCH_B, createdDestItemId), 6000);
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 4000);
});

test('7. Cancelling an in-transit transfer restores sender stock', async () => {
  const createRes = await api('POST', '/api/stock-transfers', mgrAToken, {
    fromBranch: 'MAIN',
    toBranch: 'ANNA',
    lines: [{ itemId: ITEM_A, qty: 3 }],
    dispatch: true,
  });
  assert.equal(createRes.status, 200);
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 1000);

  const cancelRes = await api('POST', `/api/stock-transfers/${createRes.body.transferId}/cancel`, mgrAToken, {
    reason: 'Cancelled in test',
  });
  assert.equal(cancelRes.status, 200, JSON.stringify(cancelRes.body));
  assert.equal(cancelRes.body.status, 'cancelled');
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 4000);
});

test('8. Selling in Branch B does not change Branch A stock', async () => {
  const invRes = await api('POST', '/api/invoices', mgrBToken, {
    branch: 'ANNA',
    lines: [
      {
        itemId: createdDestItemId,
        name: 'Amoxicillin 500mg',
        qtyMilli: 1000,
        priceMinor: 9000,
        taxRateBp: 1200,
      },
    ],
    payments: [{ method: 'cash', amountMinor: 9000 }],
  });
  assert.equal(invRes.status, 200, JSON.stringify(invRes.body));
  assert.equal(await getBranchStockMilli(BRANCH_B, createdDestItemId), 5000);
  assert.equal(await getBranchStockMilli(BRANCH_A, ITEM_A), 4000);
});
