import assert from 'node:assert/strict';
import test from 'node:test';
import { batchStock, currentBatch, type BatchInfo, type LedgerMove } from '../batches.ts';
import {
  CREATE_NEW, dueDateError, groupBills, stockRowValues, validateImportRow, formatExpiry, initialMapping, packQuestion, parseAmount, parseDay, parseExpiry, parsePack, ProductMatcher, sampleCsv,
  splitQty, STOCK_HEADERS, validateStockRow,
} from '../stockImport.ts';
import { parseCsv } from '../categories.ts';
import { buildRows, readWorkbook } from '../supplierFile.ts';

const parseSample = (text: string) => { const r = readWorkbook([parseCsv(text)]); if ('error' in r) throw new Error(r.error); return { rows: buildRows(r.table, r.table.layout) }; };

test('sample csv: the exact 18 headers and 3 valid example rows', () => {
  const lines = sampleCsv().trimEnd().split('\r\n');
  assert.equal(lines[0], 'Product Name*,Company,HsnCode*,BatchNo,Expiry*,Units/Pack,Packs Qty,Units Qty,MRP*,Purchase Rate,Sale Rate*,GST Rate*,Stock Location,Item Discount,Supplier Name,Purchase Invoice No,Purchase Invoice Date,PMBI Drug Code');
  assert.equal(STOCK_HEADERS.length, 18);
  assert.equal(lines.length, 4);
  const { rows } = parseSample(sampleCsv());
  assert.deepEqual(rows.map(validateStockRow), [{}, {}, {}]);
});

test('expiry and invoice dates', () => {
  for (const [input, iso] of [['10/25', '2025-10-31'], ['2/2028', '2028-02-29'], ['31/10/2025', '2025-10-31'], ['Oct-25', '2025-10-31'], ['01-10-2025', '2025-10-01']] as const) assert.equal(parseExpiry(input), iso);
  for (const bad of ['13/25', '00/25', '31/02/2026', '2026', 'soon', '10/202', '']) assert.equal(parseExpiry(bad), null, bad);
  assert.equal(formatExpiry('2025-10-31'), '10/25');
  assert.equal(parseDay('05/11/2026'), '2026-11-05');
  assert.equal(parseDay('11/2026'), null);
});

test('numbers and packs', () => {
  assert.deepEqual(['₹ 1,250.50', '0', '', '-5', 'abc', '1.2.3'].map(parseAmount), [1250.5, 0, null, NaN, NaN, NaN]);
  assert.deepEqual(['10', "10's", '1 x 15', '30 tablets', '', '15gm Lami Tube', '0', '1.5', '2000'].map(parsePack), [10, 10, 15, 30, 1, 1, null, null, null]);
  assert.deepEqual(splitQty(10200, 15), { packs: 10, units: 3 });
  assert.deepEqual(splitQty(1733, 15), { packs: 1, units: 11 });
});

test('purchase details: required, not in the future, and one bill per distributor + invoice', () => {
  const { rows } = parseSample(sampleCsv(new Date(2026, 11, 4)));
  assert.deepEqual(rows.map((r) => validateImportRow(r, '2026-12-04')), [{}, {}, {}]);
  assert.deepEqual(Object.keys(validateImportRow({ ...rows[0], supplierName: ' ', invoiceNo: '', invoiceDate: '' }, '2026-12-04')), ['supplierName', 'invoiceNo', 'invoiceDate']);
  assert.match(validateImportRow({ ...rows[0], invoiceDate: '05/12/2026' }, '2026-12-04').invoiceDate!, /future/);
  const bill = { type: 'invoice' as const, hasGst: true, dueDate: '2026-11-30' };
  assert.match(dueDateError(bill, ['2026-12-01'])!, /before the invoice date/);
  assert.equal(dueDateError({ ...bill, dueDate: '2026-12-08' }, ['2026-12-01']), null);
  const values = rows.map(stockRowValues);
  // 20 x 22.50 + 50.5 x 9.80 = 944.90, + 12% = 1058.29 -> 1058; 12 x 88 = 1056, + 12% = 1182.72 -> 1183
  assert.deepEqual(groupBills(values, true).map((g) => [g.supplierName, g.invoiceNo, g.calc.totalMinor]), [['Sri Balaji Pharma', 'SBP-1024', 105800], ['Apex Distributors', 'APX-551', 118300]]);
  assert.deepEqual(groupBills(values, false).map((g) => [g.calc.taxMinor, g.calc.totalMinor]), [[0, 94500], [0, 105600]]);
});

test('matching: same medicine is chosen, another strength never is', () => {
  const m = new ProductMatcher([
    { id: 'a', name: 'Amoxycillin 500mg Cap', company: 'Cipla', unitsPerPack: 10 }, { id: 'b', name: 'Amoxycillin 250mg Cap', company: 'Cipla', unitsPerPack: 10 },
    { id: 'c', name: 'Dolo 650 Tab', company: 'Micro Labs', unitsPerPack: 15 }, { id: 'd', name: 'Cotton Saree', company: null, unitsPerPack: null },
  ]);
  const pick = (name: string) => initialMapping(m.match(name, ''));
  assert.equal(pick('Amoxycillin 500 Mg Capsules'), 'a');
  assert.equal(pick('DOLO-650 TABLETS'), 'c');
  assert.equal(pick('Amoxycillin 125mg Cap'), '', 'similar but a different strength: the user must decide');
  assert.deepEqual(m.match('Amoxycillin 500mg Capsules', '').map((x) => x.product.id), ['a', 'b']);
  // The company bonus must not turn another strength into a sure match.
  assert.equal(initialMapping(m.match('Amoxycillin 125mg Cap', 'Cipla')), '');
  assert.equal(pick('Amoxycillin 500mg Tab'), '', 'another form: the user must decide');
  assert.equal(pick('Metformin 500mg Tab'), CREATE_NEW, 'sharing only "500mg tab" is not similar');
  assert.equal(pick('Vicks Vaporub'), CREATE_NEW);
  const brands = new ProductMatcher(['Amlokind 5mg Tab', 'Telma A Tab', 'Dolo 650 Tab'].map((name) => ({ id: name, name, company: 'X', unitsPerPack: 10 })));
  for (const other of ['Amlokind AT 5mg Tab', 'Telma H Tab', 'Dolopar 650 Tab', 'Amlokind 10mg Tab']) {
    const found = brands.match(other, 'X');
    assert.ok(found.length > 0, other);
    assert.equal(initialMapping(found), '', other);
  }
  assert.equal(initialMapping(brands.match('AMLOKIND-5 MG TABLETS', 'X')), 'Amlokind 5mg Tab');
  assert.equal(pick(''), CREATE_NEW);
});

test('batches always add up to the stock', () => {
  const rec = (id: string, expiry: string): BatchInfo => ({ id, batchNo: id, expiry, unitsPerPack: 10, mrpMinor: 0, costMinor: 100, priceMinor: 0, gstBp: 0, costGstBp: 0, location: null, supplierName: null, invoiceNo: null, invoiceDate: null, createdAt: '2026-01-01' });
  const mv = (qtyMilli: number, o: Partial<LedgerMove> = {}): LedgerMove => ({ qtyMilli, day: '2026-06-01', kind: qtyMilli < 0 ? 'sale' : 'opening', batchId: null, batchNo: null, expiry: null, costMinor: null, ...o });
  const rates = { unitsPerPack: 10, mrpMinor: 0, costMinor: 100, priceMinor: 0, gstBp: 0, location: null };
  const run = (moves: LedgerMove[]) => {
    const b = batchStock([rec('late', '2028-01-31'), rec('soon', '2026-12-31'), rec('dead', '2026-01-31')], [mv(5000, { batchId: 'late' }), mv(2000, { batchId: 'soon' }), mv(1000, { batchId: 'dead' }), ...moves], rates, '2026-07-01');
    assert.equal(b.reduce((s, x) => s + x.remainingMilli, 0), 8000 + moves.reduce((s, m) => s + m.qtyMilli, 0));
    return { list: b, left: Object.fromEntries(b.map((x) => [x.batchNo, x.remainingMilli])) };
  };
  assert.deepEqual(run([mv(-3000)]).left, { dead: 1000, soon: 0, late: 4000 });
  assert.deepEqual(run([mv(-500, { batchNo: 'LATE', kind: 'adjust' })]).left, { dead: 1000, soon: 2000, late: 4500 });
  assert.deepEqual(run([mv(-1000), mv(1000, { kind: 'return' })]).left, { dead: 1000, soon: 2000, late: 5000 });
  assert.deepEqual(run([mv(-9000)]).left, { dead: 0, soon: 0, late: 0, null: -1000 });
  assert.equal(currentBatch(run([]).list)!.id, 'soon');
  assert.deepEqual(run([]).list.map((b) => b.expired), [true, false, false]);
});

test('an unknown or different strip size is asked', () => {
  const q = (productName: string, category: string, pack: string, saved: number | null = null) => packQuestion({ productName, category, pack }, saved);
  assert.match(q('AUGMENTIN 625 DUO TAB', 'Medicines / Tablets', '1')!, /How many in one strip/);
  assert.match(q('ZINCOVIT CAPSULE', '', '')!, /How many/);
  assert.match(q('CALPOL 500MG', 'Medicines', '1')!, /How many/);
  assert.equal(q('AUGMENTIN 625 DUO TAB', 'Medicines / Tablets', '10'), null);
  assert.equal(q('BENADRYL COUGH SYRUP 100ML', 'Medicines / Syrups', '1'), null);
  assert.equal(q('VOLINI GEL 30G', 'Skin & Topical / Gels', '30G'), null);
  assert.match(q('DOLO 650 TABLET', 'Medicines / Tablets', "10's", 15)!, /10 here, but your saved product has 15/);
  assert.equal(q('DOLO 650 TABLET', 'Medicines / Tablets', '15', 15), null);
  assert.equal(q('DOLO 650 TABLET', 'Medicines / Tablets', '0', 15), null); // shown as an error
});
