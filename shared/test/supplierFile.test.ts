import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { readStockFile } from '../../client/src/utils/readStockFile.ts';
import { groupBills, MAX_ROWS_MESSAGE, sampleCsv, STOCK_HEADERS, stockRowValues, validateStockRow } from '../stockImport.ts';
import { applySavedStyle, buildRows, missingTargets, needsCheck, productRows, readDay, readExpiry, readWorkbook, recogniseHeader, toSavedStyle, type StockTable } from '../supplierFile.ts';

const csv = (text: string, name = 'bill.csv') => readStockFile(new TextEncoder().encode(text).buffer as ArrayBuffer, name);
const table = (sheets: string[][][]): StockTable => {
  const r = readWorkbook(sheets);
  if ('error' in r) throw new Error(r.error);
  return r.table;
};
const xlsx = (sheets: Record<string, XLSX.WorkSheet>, bookType: XLSX.BookType = 'xlsx') => {
  const wb = XLSX.utils.book_new();
  for (const [n, ws] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, ws, n);
  return readStockFile(XLSX.write(wb, { type: 'array', bookType }), `bill.${bookType}`);
};
const error = (sheets: string[][][]) => (readWorkbook(sheets) as { error: string }).error;

test('column names of many billing programs', () => {
  const names: Record<string, string | null> = {
    'Product Name': 'productName', PARTICULARS: 'productName', 'Item Description': 'productName', ITEMNAME: 'productName', 'Description of Goods': 'productName', Medicine: 'productName',
    'B.No': 'batchNo', BATCHNO: 'batchNo', 'Batch Number': 'batchNo', 'Lot No.': 'batchNo',
    'Exp.': 'expiry', EXPDT: 'expiry', 'Expiry Date': 'expiry', 'E.Dt': 'expiry', 'Mfg Date': null,
    'M.R.P.': 'mrp', 'MRP (Rs)': 'mrp', 'Old MRP': null, 'MRP Value': null,
    'P.Rate': 'purchaseRate', PTR: 'purchaseRate', Rate: 'purchaseRate', 'Purchase Price': 'purchaseRate', 'S.Rate': 'saleRate', 'Selling Price': 'saleRate', Amount: null, 'Net Amt': null, 'Taxable Value': null,
    Qty: 'packsQty', 'Billed Quantity': 'packsQty', 'QTY.': 'packsQty', 'Packs Qty': 'packsQty', Free: 'freeQty', 'Sch Qty': 'freeQty', 'F.Qty': 'freeQty', 'Units Qty': 'unitsQty', 'Units/Pack': 'pack', Packing: 'pack',
    'GST %': 'gstRate', GSTPER: 'gstRate', 'Tax Rate': 'gstRate', 'CGST%': 'cgst', 'SGST %': 'sgst', 'IGST Rate': 'igst', 'GST Amt': null, 'CGST Amount': null,
    'Disc%': 'purchaseDiscount', 'Disc Amt': null, 'Item Discount': 'discount', 'Party Name': null, 'Supplier Name': 'supplierName',
    'HSN/SAC': 'hsn', HSNCODE: 'hsn', Mfr: 'company', 'Mfg. By': 'company', Company: 'company', 'S.No': null, 'Item Code': null, Rack: 'stockLocation',
    'Bill No': 'invoiceNo', 'Inv. Date': 'invoiceDate', 'Due Date': null,
  };
  for (const [name, target] of Object.entries(names)) assert.equal(recogniseHeader(name)?.target ?? null, target, name);
  // The sample file: every column is itself.
  assert.deepEqual(STOCK_HEADERS.map((h) => recogniseHeader(h)?.target), ['productName', 'company', 'hsn', 'batchNo', 'expiry', 'pack', 'packsQty', 'unitsQty', 'mrp', 'purchaseRate', 'saleRate', 'gstRate', 'stockLocation', 'discount', 'supplierName', 'invoiceNo', 'invoiceDate', 'pmbiCode']);
});

test('dates in every usual form', () => {
  for (const [input, want] of [['31/10/27', '31/10/2027'], ['31-Oct-2027', '31/10/2027'], ['2027-10-31', '31/10/2027'], ['10/31/2027', '31/10/2027'], ['05/11/2026 10:30 AM', '05/11/2026'], ['10/27', null], ['31/02/2027', null], ['x', null]] as const) assert.equal(readDay(input), want, input);
  for (const [input, want] of [['10/27', '10/2027'], ['Oct-27', '10/2027'], ["OCT'27", '10/2027'], ['OCT2027', '10/2027'], ['1027', '10/2027'], ['102027', '10/2027'], ['2027-10', '10/2027'], ['10 / 2027', '10/2027'], ['31.10.2027', '31/10/2027'], ['13/27', null], ['1327', null], ['', null]] as const) assert.equal(readExpiry(input), want, input);
});

test('the sample file is read as it is, without questions', () => {
  const t = table(csv(sampleCsv()));
  assert.equal(needsCheck(t), false);
  const rows = buildRows(t, t.layout);
  assert.deepEqual(rows.map(validateStockRow), [{}, {}, {}]);
  assert.deepEqual([rows[0].productName, rows[0].pack, rows[0].packsQty, rows[0].purchaseRate, rows[0].saleRate, rows[0].discount, rows[0].supplierName, rows[1].pmbiCode, rows[0].category], ['Dolo 650 Tablet', '15', '20', '22.50', '31', '0', 'Sri Balaji Pharma', '240', '']);
  // Older sample with a Category column, and columns in another order.
  const [head, line] = sampleCsv().split('\r\n').map((l) => l.split(','));
  const mixed = table(csv([[...head].reverse().concat('Category'), [...line].reverse().concat('Sarees')].map((l) => l.join(',')).join('\n')));
  assert.deepEqual(buildRows(mixed, mixed.layout), [rows[0]]);
});

test('a distributor bill: address above, totals below, free goods, split GST and discount', () => {
  const t = table(csv([
    'SRI BALAJI PHARMA,,,,,,,,,,,,', '"12, Anna Salai, Chennai",,,,,,,,,,,,', 'GSTIN: 33ABCDE1234F1Z5,,,,Invoice No : SB/2451,,,,Date: 02-12-2026,,,,',
    'S.No,Particulars,Mfr,HSN,Pack,B.No,Exp,M.R.P.,Rate,Qty,Free,Disc%,CGST%,SGST%,Amount',
    "1,DOLO 650 TAB,MICRO,30049099,15'S,DL2451,10/28,\"34.00\",22.50,20,2,10,6,6,405.00", '2,AUGMENTIN 625 DUO,J&J,30041030,10S,AG88,Jan-28,223.50,160.75,10+1,,0,6,6,1607.50', ',,,,,,,,,,,,,,',
    ',Sub Total,,,,,,,,30,2,,,,2012.50', ',Grand Total,,,,,,,,,,,,,2254.00', 'E. & O.E.,,,,,,,,,,,,,,For Sri Balaji Pharma',
  ].join('\n')));
  assert.equal(needsCheck(t), false, JSON.stringify([t.unsure, missingTargets(t.layout)]));
  assert.equal(productRows(t, t.layout).skipped.length, 3);
  const rows = buildRows(t, t.layout, {}, [{ name: 'Sri Balaji Pharma' }, { name: 'Apex Distributors' }]);
  assert.deepEqual(rows.map((r) => [r.productName, r.company, r.hsn, r.pack, r.batchNo, r.expiry, r.mrp, r.purchaseRate, r.saleRate, r.packsQty, r.freeQty, r.gstRate, r.supplierName, r.invoiceNo, r.invoiceDate]), [
    ['DOLO 650 TAB', 'MICRO', '30049099', "15'S", 'DL2451', '10/2028', '34.00', '20.25', '34.00', '20', '2', '12', 'Sri Balaji Pharma', 'SB/2451', '02/12/2026'],
    ['AUGMENTIN 625 DUO', 'J&J', '30041030', '10', 'AG88', '01/2028', '223.50', '160.75', '223.50', '10', '1', '12', 'Sri Balaji Pharma', 'SB/2451', '02/12/2026'],
  ]);
  assert.deepEqual(rows.map(validateStockRow), [{}, {}]);
  // Free goods are in stock but not on the bill: 20 x 20.25 + 10 x 160.75 = 2012.50, + 12% = 2254.
  const values = rows.map(stockRowValues);
  assert.deepEqual(values.map((v) => v.qtyMilli), [22000, 11000]);
  assert.equal(groupBills(values, true)[0].calc.totalMinor, 225400);
});

test('a real Excel file: dates, percentages, numbers and the right sheet', () => {
  const d = (y: number, m: number, day: number) => Math.round(Date.UTC(y, m - 1, day) / 86400000) + 25569;
  const ws = XLSX.utils.aoa_to_sheet([['Apex Distributors'], [], ['Item Name', 'Batch', 'Expiry Dt', 'HSN Code', 'Quantity', 'PTR', 'MRP', 'GST'],
    ['Telma 40 Tab 1x15', 'T0012', d(2028, 10, 1), 30049079, 12, 95.4567891, 142.5, 0.12], ['Pan D Cap', 45, d(2029, 2, 1), 30049039, 5, 120, 199, 0.05]]);
  for (const r of [4, 5]) { ws[`C${r}`].z = 'mmm-yy'; ws[`H${r}`].z = '0%'; }
  ws.B5.z = '00000';
  for (const type of ['xlsx', 'biff8'] as const) {
    const sheets = { Notes: XLSX.utils.aoa_to_sheet([['Printed on', 'x'], ['a', 'b']]), Bill: ws };
    const t = table(type === 'xlsx' ? xlsx(sheets) : readStockFile(XLSX.write({ SheetNames: Object.keys(sheets), Sheets: sheets }, { type: 'array', bookType: 'biff8' }), 'bill.xls'));
    assert.equal(needsCheck(t), false, JSON.stringify([t.unsure, missingTargets(t.layout)]));
    const rows = buildRows(t, t.layout);
    assert.deepEqual(rows.map((r) => [r.productName, r.batchNo, r.expiry, r.hsn, r.pack, r.packsQty, r.purchaseRate, r.gstRate]), [
      ['Telma 40 Tab 1x15', 'T0012', '10/2028', '30049079', '15', '12', '95.4568', '12'], ['Pan D Cap', '00045', '02/2029', '30049039', '', '5', '120', '5'],
    ]);
    assert.deepEqual(rows.map(validateStockRow), [{}, {}]);
  }
});

test('text and web pages saved as .xls, other separators, month given as its first day', () => {
  const tsv = table(csv('ITEMNAME\tBATCHNO\tEXPDT\tQTY\tPRATE\tMRP\tTAXPER\tHSNCODE\nDolo 650\tA1\t01/10/2028\t5\t20\t34\t12\t3004\nPan 40\tA2\t01/02/2029\t5\t20\t34\t12\t3004', 'stock.xls'));
  assert.equal(needsCheck(tsv), false);
  assert.deepEqual(buildRows(tsv, tsv.layout).map((r) => r.expiry), ['10/2028', '02/2029']);
  const semi = table(csv('Product;Batch;Expiry;Qty;Rate;MRP;GST%;HSN\n"Cotton; roll";A1;10/28;5;20;34;12;3005'));
  assert.equal(buildRows(semi, semi.layout)[0].productName, 'Cotton; roll');
  const html = table(csv('<html><body><table><tr><th>Product</th><th>Batch</th><th>Expiry</th><th>Qty</th><th>Rate</th><th>MRP</th><th>GST%</th><th>HSN</th></tr><tr><td>Dolo 650</td><td>0012</td><td>10/28</td><td>5</td><td>20.50</td><td>34</td><td>12</td><td>3004</td></tr></table></body></html>', 'report.xls'));
  const row = buildRows(html, html.layout)[0];
  assert.deepEqual([row.productName, row.batchNo, row.expiry, row.purchaseRate], ['Dolo 650', '0012', '10/2028', '20.50']);
});

test('two header lines', () => {
  const t = table(csv('Sr,Product,Batch,Expiry,HSN,Qty,,MRP,Rate,GST,\n,,,,,Billed,Free,,,Rate,Amt\n1,Dolo 650,A1,10/28,3004,10,1,34,20,12,24\n2,Pan 40,A2,11/28,3004,5,0,50,30,12,18'));
  assert.equal(needsCheck(t), false, JSON.stringify([t.headers, t.unsure, missingTargets(t.layout)]));
  assert.deepEqual(buildRows(t, t.layout).map((r) => [r.productName, r.packsQty, r.freeQty, r.purchaseRate, r.gstRate]), [['Dolo 650', '10', '1', '20', '12'], ['Pan 40', '5', '0', '30', '12']]);
});

test('missing and unclear columns are asked, never guessed silently', () => {
  // No GST, HSN or expiry.
  const few = table(csv('Item,Qty,Rate,MRP\nDolo 650 Tab,10,20,34\nPan 40 Tab,5,30,50'));
  assert.equal(needsCheck(few), true);
  assert.deepEqual(missingTargets(few.layout), ['expiry', 'gstRate', 'hsn']);
  assert.deepEqual(missingTargets(few.layout, { gstRate: '5', hsn: '3004' }), ['expiry']);
  const rows = buildRows(few, few.layout, { gstRate: '5', hsn: '3004' });
  assert.deepEqual(rows.map((r) => [r.gstRate, r.hsn, r.saleRate]), [['5', '3004', '34'], ['5', '3004', '50']]);
  assert.deepEqual(rows.map((r) => Object.keys(validateStockRow(r))), [['expiry'], ['expiry']]);

  // "GST" holds rupees: it is not taken as the percentage.
  const rupees = table(csv('Product,Batch,Expiry,HSN,Qty,Rate,MRP,GST\nDolo,A,10/28,3004,10,20,34,24.13\nPan,B,10/28,3004,5,30,50,18.77'));
  assert.deepEqual([rupees.layout.gstRate, missingTargets(rupees.layout)], [undefined, ['gstRate']]);
  // "Disc" without %: asked. "Rate" above the MRP: asked.
  assert.ok(table(csv('Product,Batch,Expiry,HSN,Qty,Rate,MRP,GST%,Disc\nDolo,A,10/28,3004,10,20,34,12,5')).unsure.purchaseDiscount);
  assert.ok(table(csv('Product,Batch,Expiry,HSN,Qty,Rate,MRP,GST%\nDolo,A,10/28,3004,10,200,34,12')).unsure.purchaseRate);
  // No column names at all.
  const bare = table(csv('DOLO 650 TAB,DL1,10/28,30049099,10,20,34\nPAN 40 TAB,PN1,11/28,30049099,5,30,50'));
  assert.deepEqual([bare.headers[bare.layout.productName!], bare.headers[bare.layout.expiry!], bare.headers[bare.layout.hsn!], productRows(bare, bare.layout).rows.length], ['Column A', 'Column C', 'Column D', 2]);
  assert.ok(needsCheck(bare));
});

test('a corrected style is used again, in any column order', () => {
  const first = table(csv('Stuff,Batch,Expiry,HSN,Nos,Rate,MRP,GST%\nDolo,A,10/28,3004,10,20,34,12'));
  assert.equal(needsCheck(first), true);
  const saved = toSavedStyle(first, { ...first.layout, productName: 0, packsQty: 4 });
  const next = table(csv('HSN,Nos,Stuff,Batch,Expiry,MRP,Rate,GST%\n3004,7,Pan 40,B,11/28,50,30,12'));
  const layout = applySavedStyle(next, [saved])!;
  const row = buildRows(next, layout)[0];
  assert.deepEqual([row.productName, row.packsQty, row.purchaseRate, row.mrp], ['Pan 40', '7', '30', '50']);
  assert.equal(applySavedStyle(table(csv('Stuff,Batch,Nos,MRP\nDolo,A,1,34')), [saved]), null);
});

test('files that cannot be used', () => {
  assert.match(error(csv('')), /empty/);
  assert.match(error(csv(STOCK_HEADERS.join(','))), /no products/);
  const lines = (n: number) => [STOCK_HEADERS.join(','), ...Array(n).fill(sampleCsv().split('\r\n')[1])].join('\n');
  const full = table(csv(lines(500)));
  assert.equal(buildRows(full, full.layout).length, 500);
  assert.equal(error(csv(lines(501))), MAX_ROWS_MESSAGE);
  assert.throws(() => csv('x', 'bill.pdf'), /choose a PDF, an Excel/);
  assert.throws(() => csv('x', 'bill.docx'), /Excel/);
});

test('the invoice number right above the column names is not a part of them', () => {
  const found = readWorkbook([[['Invoice No: TB/1001', '', 'Date: 02-12-2026'], ['Sr', 'Product Name', 'Batch', 'Exp', 'MRP', 'Rate', 'Qty'], ['1', 'DOLO 650 TABLET', 'DL1', '09/28', '34', '22.5', '20']]]);
  assert.ok('table' in found);
  const [row] = buildRows(found.table, found.table.layout);
  assert.deepEqual([row.invoiceNo, row.invoiceDate, row.productName], ['TB/1001', '02/12/2026', 'DOLO 650 TABLET']);
});
