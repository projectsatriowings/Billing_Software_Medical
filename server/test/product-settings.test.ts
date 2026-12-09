import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { createApp } from '../src/app.ts';
import { connectPg, migrate, type DB } from '../src/db/index.ts';
import { hashPassword, passwordStamp, signToken } from '../src/security.ts';
import { startTestDb, type TestDb } from './support/testdb.ts';

// Always a throw-away local PostgreSQL. connectDb() would use DATABASE_URL, so connect to the test server directly.
const SECRET = 'test-secret-long-enough-32-chars-at-least';
const T = 't_ps';
let pg: TestDb | null = null;
let db: DB;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, who = 'owner') {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
/** Complete rows, so "unchanged" means every column. updated_at is the only bookkeeping column. */
const rows = async () => {
  const list = await db.query<any>('SELECT * FROM items WHERE tenant_id = ? ORDER BY id', [T]);
  return new Map(list.map(({ updatedAt, ...r }) => [r.id as string, r]));
};

before(async () => {
  pg = await startTestDb();
  if (!pg) return;
  db = await connectPg(pg.url);
  await migrate(db);
  await db.exec("INSERT INTO tenants (id, name, business_type) VALUES (?, 'Settings Pharmacy', 'pharmacy'), ('t_other', 'Other', 'pharmacy')", [T]);
  await db.exec("INSERT INTO branches (id, tenant_id, name, code, active) VALUES ('b1', ?, 'Main', 'MAIN', true), ('b2', ?, 'Second', 'SEC', true)", [T, T]);
  const pw = hashPassword('TestPass123!');
  for (const [role, branch] of [['owner', null], ['manager', 'b1'], ['cashier', 'b1']] as const) {
    await db.exec('INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, active) VALUES (?, ?, ?, ?, ?, ?, ?, true)', [`u_${role}`, T, branch, role, `${role}@ps.local`, pw, role]);
    tokens[role] = signToken({ sub: `u_${role}`, tid: T, ph: passwordStamp(pw), role } as any, SECRET, 3600);
  }
  await db.exec("INSERT INTO categories (id, tenant_id, branch_id, name, active) VALUES ('c1', ?, 'b1', 'Medicines', true), ('c2', ?, 'b1', 'Personal Care', true)", [T, T]);
  await db.exec("INSERT INTO categories (id, tenant_id, branch_id, name, parent_id, active) VALUES ('c1a', ?, 'b1', 'Tablets', 'c1', true)", [T]);
  await db.exec("INSERT INTO parties (id, tenant_id, type, name) VALUES ('s1', ?, 'supplier', 'Mankind Agency'), ('cust', ?, 'customer', 'A Customer')", [T, T]);
  const item = (id: string, tenant: string, branch: string | null, name: string, cost: number, price: number) =>
    db.exec('INSERT INTO items (id, tenant_id, branch_id, name, cost_minor, price_minor, category, category_id, subcategory_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, tenant, branch, name, cost, price, ...(tenant === T ? ['Medicines', 'c1', 'c1a'] : [null, null, null])]);
  await item('i1', T, 'b1', 'Amlokind 5mg Tab', 2200, 2700);
  await item('i2', T, 'b1', 'Dolo 650 Tab', 2500, 3000);
  await item('i3', T, 'b2', 'Atarax Drops', 5000, 7000);
  await item('ix', 't_other', null, 'Foreign', 100, 200);
  await db.exec("INSERT INTO stock_moves (id, tenant_id, branch_id, item_id, location, qty_milli, kind) VALUES ('m1', ?, 'b1', 'i2', 'MAIN', 1000, 'opening')", [T]);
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

it('bulk: filling only Location changes nothing else on any product', async () => {
  const before = await rows();
  const res = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', 'i2'], changes: { stockLocation: 'R-12' } });
  assert.deepEqual([res.status, res.body.updated], [200, 2]);
  const now = await rows();
  for (const id of ['i1', 'i2']) assert.deepEqual(now.get(id), { ...before.get(id), stockLocation: 'R-12' });
  assert.deepEqual(now.get('i3'), before.get('i3'));
});

it('bulk: min > max, out of range, empty and unknown values are refused and change nothing', async () => {
  const before = await rows();
  for (const changes of [
    { minSaleDiscount: 20, maxSaleDiscount: 10, stockLocation: 'X' },
    { maxSaleDiscount: 101 },
    { onlineDiscount: -1 },
    { minSaleDiscount: 'abc' },
    { stockLocation: '12345678901' },
    { categoryId: 'nope', looseSale: true },
    { preferredSupplierId: 'cust', looseSale: true },
    { company: 'Not a bulk field' },
    {},
  ]) {
    const res = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', 'i2'], changes });
    assert.equal(res.status, 400, JSON.stringify(changes));
    assert.ok(res.body.error.message);
  }
  assert.deepEqual(await rows(), before);
});

it('bulk: all or nothing when one product is missing, foreign or in another branch', async () => {
  const before = await rows();
  for (const bad of ['gone', 'ix']) {
    const res = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', bad], changes: { sellOnline: true } });
    assert.equal(res.status, 400);
  }
  const manager = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', 'i3'], changes: { sellOnline: true } }, 'manager');
  assert.equal(manager.status, 400);
  assert.deepEqual(await rows(), before);
});

it('bulk: a new Min above the Max one product already has rolls every product back', async () => {
  await call('PATCH', '/api/product-settings/i2', { maxSaleDiscount: 5 });
  const before = await rows();
  const res = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', 'i2'], changes: { minSaleDiscount: 8 } });
  assert.equal(res.status, 400);
  assert.match(res.body.error.message, /Dolo 650 Tab/);
  assert.deepEqual(await rows(), before);
});

it('bulk: applies every field and the list and billing items show it', async () => {
  const changes = {
    productForm: 'Tablet', stockLocation: '34', categoryId: 'c2', looseSale: true, shortageCalculation: 'ignore',
    minSaleDiscount: 2.5, maxSaleDiscount: 10, sellOnline: true, onlineDiscount: 5, preferredSupplierId: 's1',
  };
  const res = await call('PATCH', '/api/product-settings/bulk', { ids: ['i1', 'i2', 'i3'], changes });
  assert.equal(res.body.updated, 3);
  const list = (await call('GET', '/api/product-settings')).body.products;
  assert.deepEqual(list.map((p: any) => p.id), ['i1', 'i3', 'i2']);
  for (const p of list) {
    assert.deepEqual(
      [p.productForm, p.stockLocation, p.category, p.subcategory, p.looseSale, p.shortageCalculation, p.minSaleDiscount, p.maxSaleDiscount, p.sellOnline, p.onlineDiscount, p.preferredSupplierName],
      ['Tablet', '34', 'Personal Care', null, true, 'ignore', 2.5, 10, true, 5, 'Mankind Agency'],
    );
  }
  const items = (await call('GET', '/api/items?includeInactive=1')).body.items;
  assert.ok(items.length === 3 && items.every((i: any) => i.looseSale === true));
});

it('single edit saves only that product, and a subcategory also sets its main category', async () => {
  const before = await rows();
  const res = await call('PATCH', '/api/product-settings/i2', { company: 'Micro Labs Ltd', composition: 'Paracetamol (650mg)', unitsPerPack: 15, categoryId: 'c1a', reorderMilli: 20000, maxSaleDiscount: null });
  assert.equal(res.status, 200);
  const p = res.body.product;
  assert.deepEqual([p.company, p.composition, p.unitsPerPack, p.category, p.subcategory, p.reorderMilli, p.maxSaleDiscount], ['Micro Labs Ltd', 'Paracetamol (650mg)', 15, 'Medicines', 'Tablets', 20000, null]);
  const now = await rows();
  assert.deepEqual(now.get('i1'), before.get('i1'));
  assert.deepEqual(now.get('i3'), before.get('i3'));
  assert.equal((await call('PATCH', '/api/product-settings/ix', { company: 'x' })).status, 404);
});

it('managers see only their branch and cashiers have no access', async () => {
  assert.deepEqual((await call('GET', '/api/product-settings', undefined, 'manager')).body.products.map((p: any) => p.id), ['i1', 'i2']);
  assert.equal((await call('GET', '/api/product-settings', undefined, 'cashier')).status, 403);
  assert.equal((await call('PATCH', '/api/product-settings/bulk', { ids: ['i1'], changes: { sellOnline: false } }, 'cashier')).status, 403);
});
