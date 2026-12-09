import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readBill } from '../src/billReader/read.ts';
import { buildSheet, type Word } from '../src/billReader/layout.ts';
import { cleanPictureSheet } from '../src/billReader/check.ts';
import { buildRows, readWorkbook } from '../../shared/supplierFile.ts';
import type { BillReading } from '../../shared/billReading.ts';

// Reads made-up bills without a database. The reader's workers are stopped by ending the process.
let hold: NodeJS.Timeout;
before(() => { hold = setInterval(() => {}, 1000); });
after(() => { clearInterval(hold); setTimeout(() => process.exit(process.exitCode ?? 0), 200); });

const X = [30, 60, 250, 320, 390, 440, 500, 560, 600, 650, 700];
const HEAD = ['Sr', 'Product Name', 'HSN', 'Batch', 'Exp', 'MRP', 'Rate', 'Qty', 'Free', 'GST%', 'Amount'];
const ROWS = [
  ['1', 'DOLO 650 TABLET', '30049099', 'DL2451', '09/28', '34.00', '22.50', '20', '2', '5', '450.00'],
  ['2', 'AUGMENTIN 625 DUO TAB', '30041030', 'AG8812', '02/28', '223.50', '160.75', '10', '', '5', '1607.50'],
  ['3', 'PAN 40 TABLET', '30049039', 'PN5520', '01/29', '155.00', '104.00', '15', '1', '5', '1560.00'],
];
const TOP = (no: string) => ['TEST BALAJI PHARMA', `Invoice No: ${no}    Date: 02-12-2026`];
const DOWN = ['Grand Total 3617.50', 'Bank: TEST BANK A/c No 50200012345678'];

async function pdf(pages: { no: string; rows: string[][]; wrap?: boolean }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([780, 400]);
    let y = 370;
    const put = (t: string, x: number) => { if (t) page.drawText(t, { x, y, size: 9, font }); };
    for (const t of TOP(p.no)) { put(t, 30); y -= 16; }
    HEAD.forEach((h, i) => put(h, X[i]));
    for (const r of p.rows) {
      y -= 16;
      r.forEach((c, i) => put(c, X[i]));
      if (p.wrap) { y -= 10; put('STRIP OF 15', X[1]); }
    }
    for (const t of DOWN) { y -= 18; put(t, 30); }
  }
  return doc.save();
}

function picture(tilt = 0): Canvas {
  const c = createCanvas(2400, 1100);
  const g = c.getContext('2d');
  g.fillStyle = '#e9e6dd';
  g.fillRect(0, 0, 2400, 1100);
  g.translate(1200, 550);
  g.rotate((tilt * Math.PI) / 180);
  g.scale(2.8, 2.8);
  g.translate(-390, -150);
  g.fillStyle = '#111';
  g.font = '11px Arial, Helvetica, sans-serif';
  let y = 20;
  for (const t of TOP('TB/1001')) { g.fillText(t, 30, y); y += 18; }
  HEAD.forEach((h, i) => g.fillText(h, X[i], y));
  for (const r of ROWS) { y += 20; r.forEach((v, i) => g.fillText(v, X[i], y)); }
  for (const t of DOWN) { y += 24; g.fillText(t, 30, y); }
  return c;
}

const read = (name: string, data: Uint8Array) => readBill([{ name, data }], [{ name: 'Test Balaji Pharma' }], () => {});
function rowsOf(r: BillReading) {
  const found = readWorkbook([r.sheet]);
  assert.ok('table' in found, JSON.stringify(found));
  return buildRows(found.table, found.table.layout, {}, [{ name: 'Test Balaji Pharma' }]);
}
const short = (r: ReturnType<typeof rowsOf>[number]) => [r.productName, r.hsn, r.batchNo, r.expiry, Number(r.mrp), Number(r.purchaseRate), Number(r.packsQty), Number(r.freeQty), Number(r.gstRate)].join('|');
const WANT = [
  'DOLO 650 TABLET|30049099|DL2451|09/2028|34|22.5|20|2|5',
  'AUGMENTIN 625 DUO TAB|30041030|AG8812|02/2028|223.5|160.75|10|0|5',
  'PAN 40 TABLET|30049039|PN5520|01/2029|155|104|15|1|5',
];

test('a PDF made by billing software is read exactly', async () => {
  const r = await read('bill.pdf', await pdf([{ no: 'TB/1001', rows: ROWS }]));
  assert.equal(r.source, 'pdf');
  const rows = rowsOf(r);
  assert.deepEqual(rows.map(short), WANT);
  assert.deepEqual([rows[0].supplierName, rows[0].invoiceNo, rows[0].invoiceDate], ['Test Balaji Pharma', 'TB/1001', '02/12/2026']);
});

test('names on two lines stay with their product', async () => {
  const rows = rowsOf(await read('bill.pdf', await pdf([{ no: 'TB/1001', rows: ROWS, wrap: true }])));
  assert.deepEqual(rows.map((r) => r.productName), ROWS.map((r) => `${r[1]} STRIP OF 15`));
});

test('copies of a bill in one PDF are counted once, other bills keep their number', async () => {
  const copies = await read('bill.pdf', await pdf([{ no: 'TB/1', rows: ROWS }, { no: 'TB/1', rows: ROWS }]));
  assert.equal(rowsOf(copies).length, 3);
  assert.match(copies.notes.join(), /copy/);
  const two = rowsOf(await read('bill.pdf', await pdf([{ no: 'TB/1', rows: ROWS }, { no: 'TB/2', rows: [['1', 'TELMA 40 TAB', '30049079', 'TL4001', '10/28', '142.50', '95.40', '12', '', '5', '1144.80']] }])));
  assert.deepEqual(two.map((r) => r.invoiceNo), ['TB/1', 'TB/1', 'TB/1', 'TB/2']);
});

test('photos are read straight, tilted and upside down', async () => {
  for (const tilt of [0, 3, 180]) {
    const r = await read('photo.jpg', await picture(tilt).encode('jpeg', 85));
    assert.equal(r.source, 'picture');
    assert.deepEqual(rowsOf(r).map(short), WANT, `tilt ${tilt}`);
    assert.equal(r.pages.length, 1);
    assert.match(r.notes.join(), /add up to the total/);
  }
});

test('files that are no bill say so', async () => {
  const c = createCanvas(800, 600);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 800, 600);
  await assert.rejects(read('blank.png', await c.encode('png')), /No text was found/);
  await assert.rejects(read('bad.pdf', new TextEncoder().encode(`%PDF-1.4 ${'x'.repeat(300)}`)), /could not be opened/);
  await assert.rejects(read('bad.jpg', new Uint8Array(500)), /could not be opened as a picture/);
});

test('misread values are corrected where the bill proves it and shown where it does not', () => {
  const w = (text: string, i: number, y: number, conf = 0.99): Word => ({ text, x0: X[i], x1: X[i] + text.length * 6, y0: y, y1: y + 10, conf });
  const lines = [HEAD.map((h) => h.replace('GST%', 'GST8').replace(' ', '')), ROWS[0], ROWS[1], ROWS[2], ['4', 'TELMA 40 TAB', '30049079', 'TL4001', '10/28', '142.50', '95.40', '12', '', '5', '1144.80']].map((r) => [...r]);
  lines[1][7] = '2O'; // 20
  lines[2][5] = '22350'; // the dot was not seen
  lines[2][7] = ''; // quantity not found, the amount tells it
  lines[3][6] = '109.00'; // does not fit the amount
  const sheet = buildSheet([{ width: 780, height: 400, words: lines.flatMap((r, y) => r.flatMap((t, i) => (t ? [w(t, i, 50 + y * 20)] : []))) }]);
  const { doubts } = cleanPictureSheet(sheet);
  const at = (row: number, col: number) => sheet.cells[sheet.products[row]][col];
  const doubt = (row: number, col: number) => doubts.find((d) => d.row === sheet.products[row] && d.col === col)?.reason;
  assert.equal(sheet.cells[sheet.headerRow][9], 'GST%');
  assert.deepEqual([at(0, 7), at(1, 5), at(1, 7)], ['20', '223.50', '10']);
  assert.equal(doubt(0, 7), undefined);
  assert.match(doubt(1, 5)!, /Not clear/);
  assert.match(doubt(1, 7)!, /worked out from the amount/);
  assert.match(doubt(2, 6)!, /is not the amount/);
});
