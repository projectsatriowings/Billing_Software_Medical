import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { createApp } from '../src/app.ts';
import { connectPg, migrate, type DB } from '../src/db/index.ts';
import { hashPassword, passwordStamp, signToken } from '../src/security.ts';
import { parseCsv } from '../../shared/categories.ts';
import { buildRows, readWorkbook } from '../../shared/supplierFile.ts';
import { CREATE_NEW, sampleCsv, type ImportProgress, type StockRow } from '../../shared/stockImport.ts';
import { startTestDb, type TestDb } from './support/testdb.ts';

// Always a throw-away local PostgreSQL. connectDb() would use DATABASE_URL, so connect to the test server directly.
const SECRET = 'test-secret-long-enough-32-chars-at-least';
const T = 't_si';
let pg: TestDb | null = null;
let db: DB;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

const send = (method: string, path: string, body?: unknown, who = 'owner') =>
  fetch(base + path, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
const get = async (path: string, who = 'owner') => (await (await send('GET', path, undefined, who)).json()) as any;
const importFile = async (body: Record<string, unknown>): Promise<ImportProgress[]> =>
  (await (await send('POST', '/api/stock-import', { bill: { type: 'challan', hasGst: true, dueDate: '' }, ...body })).text()).trim().split('\n').map((l) => JSON.parse(l));

const row = (over: Partial<StockRow> = {}): StockRow => ({
  productName: 'Metformin 500mg Tab', company: 'Cipla', hsn: '30049099', batchNo: 'B1', expiry: '10/2030', pack: '10', packsQty: '5', unitsQty: '0', mrp: '50', purchaseRate: '20',
  saleRate: '40', gstRate: '12', stockLocation: 'A1', discount: '0', category: 'Diabetes', supplierName: 'Mankind Agency', invoiceNo: 'INV-1', invoiceDate: '05/11/2026', pmbiCode: '99', ...over,
});
const counts = () => db.one<any>(`SELECT (SELECT COUNT(*) FROM items WHERE tenant_id = '${T}')::int AS items, (SELECT COUNT(*) FROM stock_batches)::int AS batches,
  (SELECT COUNT(*) FROM stock_moves)::int AS moves, (SELECT COUNT(*) FROM imports)::int AS imports, (SELECT COUNT(*) FROM categories)::int AS categories`);

before(async () => {
  pg = await startTestDb();
  if (!pg) return;
  db = await connectPg(pg.url);
  await migrate(db);
  await db.exec("INSERT INTO tenants (id, name, business_type) VALUES (?, 'Import Pharmacy', 'pharmacy'), ('t_other', 'Other', 'pharmacy')", [T]);
  await db.exec("INSERT INTO branches (id, tenant_id, name, code, active) VALUES ('b1', ?, 'Main', 'MAIN', true)", [T]);
  const pw = hashPassword('TestPass123!');
  for (const [role, branch] of [['owner', null], ['cashier', 'b1']] as const) {
    await db.exec('INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, active) VALUES (?, ?, ?, ?, ?, ?, ?, true)', [`u_${role}`, T, branch, role, `${role}@si.local`, pw, role]);
    tokens[role] = signToken({ sub: `u_${role}`, tid: T, ph: passwordStamp(pw), role } as any, SECRET, 3600);
  }
  await db.exec("INSERT INTO parties (id, tenant_id, branch_id, type, name) VALUES ('s1', ?, 'b1', 'supplier', 'Mankind Agency')", [T]);
  await db.exec("INSERT INTO items (id, tenant_id, branch_id, name, company, cost_minor, price_minor, mrp_minor) VALUES ('dolo', ?, 'b1', 'Dolo 650 Tab', 'Micro Labs', 2500, 3000, 3400), ('foreign', 't_other', NULL, 'Foreign', NULL, 1, 1, 1)", [T]);
  await db.exec("INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind, batch_no, expiry, unit_cost_minor) VALUES ('m1', ?, 'b1', 'dolo', 'MAIN', 4000, 'purchase', 'OLD1', '2029-01-31', 2500)", [T]);
  server = http.createServer(createApp(db, { secret: SECRET, log: false }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(async () => {
  if (!pg) return;
  if (server) await new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
  await db?.close();
  pg.stop();
});

const it = (name: string, fn: () => Promise<void>) => test(name, async (t) => (pg ? fn() : t.skip('PostgreSQL server binaries not found')));

it('mapped row adds a batch, new row creates product + batch + stock, progress counts every row', async () => {
  const oldProduct = await db.one("SELECT price_minor, cost_minor, mrp_minor, company FROM items WHERE id = 'dolo'");
  const out = await importFile({
    importId: 'imp1', fileName: 'stock.csv', rowCount: 3,
    rows: [
      { rowNo: 1, target: 'dolo', data: row({ productName: 'Dolo 650', company: 'X', batchNo: 'NEW1', expiry: '06/28', pack: "15's", packsQty: '10', unitsQty: '3', purchaseRate: '22.50', saleRate: '31', mrp: '36' }) },
      { rowNo: 2, target: CREATE_NEW, data: row() },
      { rowNo: 3, target: CREATE_NEW, data: row({ productName: 'METFORMIN 500mg tab', batchNo: 'B2', expiry: 'Dec-31', packsQty: '2' }) },
    ],
  });
  assert.deepEqual(out, [{ saved: 1, total: 3 }, { saved: 2, total: 3 }, { saved: 3, total: 3 }, { done: true, saved: 3 }]);

  const dolo = await get('/api/stocks/dolo');
  assert.deepEqual(dolo.batches.map((b: any) => [b.batchNo, b.expiry, b.remainingMilli]), [['NEW1', '2028-06-30', 10200], ['OLD1', '2029-01-31', 4000]]);
  assert.equal(dolo.product.stockMilli, 14200);
  assert.deepEqual(await db.one("SELECT price_minor, cost_minor, mrp_minor, company FROM items WHERE id = 'dolo'"), oldProduct);
  const b = dolo.batches[0];
  assert.deepEqual([b.costMinor, b.netRateMinor, b.priceMinor, b.marginPct.toFixed(2)], [2250, 2520, 3100, '18.71']); // 22.50 + 12% = 25.20; (31 - 25.20) / 31

  const created = await db.query<any>("SELECT * FROM items WHERE tenant_id = ? AND lower(name) LIKE 'metformin%'", [T]);
  assert.equal(created.length, 1, 'the same new product in two rows is one product');
  const p = created[0];
  assert.deepEqual([p.company, p.hsn, p.unitsPerPack, p.pmbiCode, p.priceMinor, p.mrpMinor, p.category, p.preferredSupplierId, p.active], ['Cipla', '30049099', 10, '99', 4000, 5000, 'Diabetes', 's1', true]);
  assert.deepEqual((await get(`/api/stocks/${p.id}`)).batches.map((x: any) => [x.batchNo, x.remainingMilli]), [['B1', 5000], ['B2', 2000]]);

  // 4 x 25.00 + 10.2 x 22.50 + 7 x 20.00
  const list = await get('/api/stocks');
  assert.deepEqual(list.summary, { stockValueMinor: 10000 + 22950 + 14000, skuCount: 2 });
});

it('retrying the same import adds nothing, and the same file again must be confirmed', async () => {
  const before = await counts();
  const body = { importId: 'imp1', fileName: 'stock.csv', rowCount: 3, rows: [{ rowNo: 1, target: 'dolo', data: row() }] };
  assert.deepEqual(await importFile(body), [{ done: true, saved: 3, alreadySaved: true }]);
  const again = await importFile({ ...body, importId: 'imp2' });
  assert.match((again[0] as any).error, /already imported/);
  assert.deepEqual(await counts(), before);
  assert.equal((await get('/api/stock-import/check?fileName=STOCK.csv&rowCount=3')).previous.saved, 3);
  assert.equal((await get('/api/stock-import/check?fileName=stock.csv&rowCount=4')).previous, null);
  assert.deepEqual((await importFile({ ...body, importId: 'imp3', confirmDuplicate: true })).at(-1), { done: true, saved: 1 });
});

it('a failure in any row undoes the whole import and names the row', async () => {
  const before = await counts();
  for (const target of ['gone', 'foreign']) {
    const out = await importFile({
      importId: `bad_${target}`, fileName: `${target}.csv`, rowCount: 3,
      rows: [{ rowNo: 4, target: 'dolo', data: row() }, { rowNo: 5, target: CREATE_NEW, data: row({ productName: 'Half Saved', category: 'New Cat' }) }, { rowNo: 6, target, data: row() }],
    });
    assert.deepEqual(out.slice(0, 2), [{ saved: 1, total: 3 }, { saved: 2, total: 3 }]);
    assert.equal((out[2] as any).rowNo, 6);
    assert.match((out[2] as any).error, /no longer exists/);
  }
  const invalid = await importFile({ importId: 'bad_row', fileName: 'x.csv', rowCount: 1, rows: [{ rowNo: 1, target: 'dolo', data: row({ expiry: '13/27', mrp: '' }) }] });
  assert.match((invalid[0] as any).error, /Row 1: MRP is required.*Expiry must be/);
  const tooMany = await send('POST', '/api/stock-import', { importId: 'big', fileName: 'b.csv', rowCount: 501, rows: Array.from({ length: 501 }, (_, i) => ({ rowNo: i + 1, target: 'dolo', data: row() })) });
  assert.equal(tooMany.status, 400);
  assert.equal(((await tooMany.json()) as any).error.message, 'Maximum 500 products can be uploaded at a time');
  assert.deepEqual(await counts(), before);
  // The same import id can be retried after a failure.
  assert.deepEqual((await importFile({ importId: 'bad_gone', fileName: 'gone.csv', rowCount: 3, rows: [{ rowNo: 4, target: 'dolo', data: row({ packsQty: '1' }) }] })).at(-1), { done: true, saved: 1 });
});

it('sales take the batch that expires first, and a new batch can be added by hand', async () => {
  const left = async () => Object.fromEntries((await get('/api/stocks/dolo')).batches.map((b: any) => [`${b.batchNo} ${b.expiry}`, b.remainingMilli]));
  const before = await left();
  await db.exec("INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind) VALUES ('sale1', ?, 'b1', 'dolo', 'MAIN', -2200, 'sale')", [T]);
  assert.deepEqual(await left(), { ...before, 'NEW1 2028-06-30': before['NEW1 2028-06-30'] - 2200 });
  const res = await send('POST', '/api/stocks/dolo/batches', { ...row({ batchNo: 'HAND', expiry: '01/2020', packsQty: '3' }) });
  assert.equal(res.status, 200);
  const p = (await get('/api/stocks')).products.find((x: any) => x.id === 'dolo');
  assert.deepEqual([p.expiredBatches, p.expiredMilli], [1, 3000]);
  assert.equal((await send('POST', '/api/stocks/dolo/batches', row({ mrp: 'abc' }))).status, 400);
});

it('an invoice is recorded as an unpaid bill with its due date, a challan is not', async () => {
  const bill = { type: 'invoice', hasGst: true, dueDate: '2026-12-20' };
  const a = row({ productName: 'Billed A', supplierName: 'Brand New Pharma', invoiceNo: 'BN-1', batchNo: 'BA', packsQty: '10', purchaseRate: '100', gstRate: '12' });
  const out = await importFile({
    importId: 'bill1', fileName: 'bill.csv', rowCount: 3, bill,
    rows: [{ rowNo: 1, target: CREATE_NEW, data: a }, { rowNo: 2, target: CREATE_NEW, data: { ...a, productName: 'Billed B', batchNo: 'BB', packsQty: '1' } }, { rowNo: 3, target: 'dolo', data: { ...a, supplierName: 'mankind agency', invoiceNo: 'MA-9', batchNo: 'BC', packsQty: '2' } }],
  });
  assert.deepEqual(out.at(-1), { done: true, saved: 3 });
  const bills = await db.query<any>(`SELECT p.*, s.name AS supplier, (SELECT COUNT(*)::int FROM purchase_lines l WHERE l.purchase_id = p.id) AS lines, (SELECT SUM(total_minor)::int FROM purchase_lines l WHERE l.purchase_id = p.id) AS line_total
    FROM purchases p JOIN parties s ON s.id = p.supplier_id WHERE p.tenant_id = ? ORDER BY p.supplier_invoice_number`, [T]);
  assert.deepEqual(bills.map((p) => [p.supplier, p.supplierInvoiceNumber, p.supplierInvoiceDate, p.dueDate, Number(p.totalMinor), Number(p.balanceMinor), Number(p.paidMinor), p.lines, p.lineTotal]), [
    ['Brand New Pharma', 'BN-1', '2026-11-05', '2026-12-20', 123200, 123200, 0, 2, 123200], // 11 x 100 + 12%
    ['Mankind Agency', 'MA-9', '2026-11-05', '2026-12-20', 22400, 22400, 0, 1, 22400],
  ]);
  const supplier = (await get('/api/parties?type=supplier')).parties.find((p: any) => p.name === 'Brand New Pharma');
  assert.equal(supplier.oldestDueDate, '2026-12-20');
  // Listed once, as a purchase.
  const dolo = await get('/api/stocks/dolo');
  assert.deepEqual(dolo.purchases.filter((p: any) => p.batchNo === 'BC').map((p: any) => p.source), ['Purchase']);

  // The same invoice cannot be recorded twice, even from another file, and nothing of that file is saved.
  const before = await counts();
  const again = await importFile({ importId: 'bill2', fileName: 'other.csv', rowCount: 2, bill, rows: [{ rowNo: 1, target: CREATE_NEW, data: { ...a, invoiceNo: 'NEW-1' } }, { rowNo: 2, target: CREATE_NEW, data: { ...a, invoiceNo: 'bn-1' } }] });
  assert.match((again.at(-1) as any).error, /BN-1|bn-1.*already recorded as PUR-/i);
  assert.deepEqual(await counts(), before);
  for (const [bad, message] of [[{ supplierName: '' }, /Distributor Name is required/], [{ invoiceDate: '01/01/2099' }, /future/]] as const) {
    assert.match(((await importFile({ importId: 'x', fileName: 'x.csv', rowCount: 1, bill, rows: [{ rowNo: 1, target: CREATE_NEW, data: { ...a, invoiceNo: 'Z', ...bad } }] })) as any)[0].error, message);
  }
  assert.match(((await importFile({ importId: 'x', fileName: 'x.csv', rowCount: 1, bill: { ...bill, dueDate: '2026-11-01' }, rows: [{ rowNo: 1, target: CREATE_NEW, data: { ...a, invoiceNo: 'Z' } }] })) as any)[0].error, /before the invoice date/);

  // Voiding the bill takes exactly those batches out of stock again.
  const stock = async () => Object.fromEntries((await get('/api/stocks/dolo')).batches.map((b: any) => [b.batchNo, b.remainingMilli]));
  const had = await stock();
  assert.equal((await send('POST', `/api/purchases/${bills[1].id}/void`, { voidReason: 'wrong file' })).status, 200);
  assert.deepEqual(await stock(), { ...had, BC: 0 });

  // Bill without GST column: the rate is the cost.
  await importFile({ importId: 'nogst', fileName: 'nogst.csv', rowCount: 1, bill: { type: 'challan', hasGst: false, dueDate: '' }, rows: [{ rowNo: 1, target: CREATE_NEW, data: { ...a, productName: 'No Gst Item', invoiceNo: 'DC-1' } }] });
  const p = (await get('/api/stocks')).products.find((x: any) => x.name === 'No Gst Item');
  const d = await get(`/api/stocks/${p.id}`);
  assert.deepEqual([d.batches[0].gstBp, d.batches[0].netRateMinor, d.product.netRateMinor, d.purchases[0].source], [1200, 10000, 10000, 'Delivery challan']);
  assert.equal((await db.one<any>('SELECT COUNT(*)::int AS n FROM purchases WHERE tenant_id = ?', [T])).n, 2);
});

it('product image: saved, removed, and only pictures are accepted', async () => {
  const set = async (imageUrl: unknown) => (await send('PATCH', '/api/product-settings/dolo', { imageUrl })).status;
  const pic = 'data:image/jpeg;base64,/9j/4AAQ';
  assert.equal(await set(pic), 200);
  assert.equal((await get('/api/stocks/dolo')).product.imageUrl, pic);
  for (const bad of ['javascript:alert(1)', 'data:text/html;base64,AAAA', 'data:image/svg+xml;base64,AAAA']) assert.equal(await set(bad), 400);
  assert.equal(await set(null), 200);
  assert.equal((await get('/api/stocks/dolo')).product.imageUrl, null);
});

it('category and subcategory are saved from the path, reused, and only filled in on existing products', async () => {
  const saved = (name: string) => db.one<any>(`SELECT i.category, i.product_form, c.name AS main, s.name AS sub, s.parent_id = c.id AS nested FROM items i
    LEFT JOIN categories c ON c.id = i.category_id LEFT JOIN categories s ON s.id = i.subcategory_id WHERE i.tenant_id = ? AND i.name = ?`, [T, name]);
  const add = (importId: string, rows: object[]) => importFile({ importId, fileName: `${importId}.csv`, rowCount: rows.length, rows: rows.map((r: any, i) => ({ rowNo: i + 1, target: r.target ?? CREATE_NEW, data: row(r) })) });
  const first = await add('cat1', [
    { productName: 'Alpha 5mg Tablet', category: 'Medicines / Tablets', batchNo: 'C1' }, { productName: 'Beta 5mg Tablet', category: 'medicines / tablets', batchNo: 'C2' },
    { productName: 'Gamma Plain', category: 'Medicines', batchNo: 'C3' }, { productName: 'Delta Thing', category: '', batchNo: 'C4' },
  ]);
  assert.deepEqual(first.at(-1), { done: true, saved: 4 });
  const tablet = { category: 'Medicines', productForm: 'Tablet', main: 'Medicines', sub: 'Tablets', nested: true };
  assert.deepEqual({ ...(await saved('Alpha 5mg Tablet')) }, tablet);
  assert.deepEqual({ ...(await saved('Beta 5mg Tablet')) }, tablet);
  assert.deepEqual([(await saved('Gamma Plain')).main, (await saved('Gamma Plain')).sub, (await saved('Delta Thing')).category], ['Medicines', null, null]);
  assert.equal((await db.one<any>("SELECT COUNT(*)::int AS n FROM categories WHERE tenant_id = ? AND lower(name) IN ('medicines', 'tablets')", [T])).n, 2);

  const products = (await get('/api/stock-import/catalog')).products;
  const id = (name: string) => products.find((p: any) => p.name === name).id;
  assert.equal(products.find((p: any) => p.name === 'Alpha 5mg Tablet').category, 'Medicines / Tablets');
  await add('cat2', [
    { target: id('Alpha 5mg Tablet'), category: 'First Aid', batchNo: 'C5' }, { target: id('Gamma Plain'), category: 'Medicines / Syrups', batchNo: 'C6' },
    { target: id('Delta Thing'), category: 'Skin & Topical / Gels', batchNo: 'C7' },
  ]);
  assert.deepEqual({ ...(await saved('Alpha 5mg Tablet')) }, tablet);
  assert.deepEqual([(await saved('Gamma Plain')).sub, (await saved('Delta Thing')).main, (await saved('Delta Thing')).sub], ['Syrups', 'Skin & Topical', 'Gels']);
});

it('free goods are added to stock and not charged, and the column style is remembered', async () => {
  const style = { style: 'batch|item|qty', columns: { productName: 'item', packsQty: 'qty' } };
  const out = await importFile({ importId: 'free1', fileName: 'free.csv', rowCount: 1, bill: { type: 'invoice', hasGst: true, dueDate: '' }, style, rows: [{ rowNo: 1, target: CREATE_NEW, data: row({ productName: 'Freebie 5mg Tab', packsQty: '10', freeQty: '2', purchaseRate: '20', gstRate: '5', invoiceNo: 'FREE-1' }) }] });
  assert.deepEqual(out.at(-1), { done: true, saved: 1 });
  const p = await db.one<any>("SELECT * FROM purchases WHERE tenant_id = ? AND bill_no = 'FREE-1'", [T]);
  assert.deepEqual([p.subtotalMinor, p.discountMinor, p.taxableMinor, p.totalMinor].map(Number), [24000, 4000, 20000, 21000]);
  const l = await db.one<any>('SELECT * FROM purchase_lines WHERE purchase_id = ?', [p.id]);
  assert.deepEqual([l.receivedQtyMilli, l.discountMinor, l.totalMinor].map(Number), [12000, 4000, 21000]);
  assert.equal(Number((await db.one<any>("SELECT received_milli FROM stock_batches WHERE purchase_id = ?", [p.id])).receivedMilli), 12000);
  await importFile({ importId: 'free2', fileName: 'free2.csv', rowCount: 1, style: { ...style, columns: { ...style.columns, junk: 'x', mrp: 'm' } }, rows: [{ rowNo: 1, target: CREATE_NEW, data: row({ productName: 'Other' }) }] });
  assert.deepEqual((await get('/api/stock-import/styles')).styles, [{ ...style, columns: { ...style.columns, mrp: 'm' } }]);
  assert.equal((await send('GET', '/api/stock-import/styles', undefined, 'cashier')).status, 403);
  const c = (await get('/api/stock-import/catalog')).products.find((x: any) => x.name === 'Freebie 5mg Tab');
  assert.deepEqual([c.hsn, c.gstRate, c.unitsPerPack], ['30049099', 5, 10]);
});

it('the sample file imports as it is, and cashiers have no access', async () => {
  const { table } = readWorkbook([parseCsv(sampleCsv())]) as Extract<ReturnType<typeof readWorkbook>, { table: unknown }>;
  const rows = buildRows(table, table.layout);
  const out = await importFile({ importId: 'sample', fileName: 'BulkStockUploadSample.csv', rowCount: 3, rows: rows.map((data, i) => ({ rowNo: i + 1, target: CREATE_NEW, data })) });
  assert.deepEqual(out.at(-1), { done: true, saved: 3 });
  assert.equal((await send('GET', '/api/stocks', undefined, 'cashier')).status, 403);
  assert.equal((await send('POST', '/api/stock-import', { rows: [{}] }, 'cashier')).status, 403);
});
