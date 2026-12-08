import assert from 'node:assert/strict';
import test from 'node:test';
import { discountError, formatPct, looseQtyMilli, looseUnitsInStock, marginDiscountPct, marginPct, missingSettings, netMarginPct } from '../productSettings.ts';

test('margin and net margin match hand calculations', () => {
  // [purchase, sale, discount %] -> (sale - purchase) / sale, then minus the discount
  for (const [cost, price, disc, margin, net] of [
    [2200, 2700, 10, '18.52%', '8.52%'], // 5 / 27
    [2500, 3000, 0, '16.67%', '16.67%'], // 5 / 30
    [5000, 7000, 2.5, '28.57%', '26.07%'], // 20 / 70
    [1200, 1000, 0, '-20.00%', '-20.00%'], // sold below cost
    [0, 1000, 0, '-', '-'], // purchase rate not known
  ] as const) {
    assert.equal(formatPct(marginPct(cost, price)), margin);
    assert.equal(formatPct(netMarginPct(cost, price, disc)), net);
  }
  assert.equal(marginDiscountPct(5, 10), 10);
  assert.equal(marginDiscountPct(12, null), 12);
});

test('discount validation', () => {
  assert.equal(discountError({ minSaleDiscount: 5, maxSaleDiscount: 5, onlineDiscount: 100 }), null);
  assert.equal(discountError({ minSaleDiscount: 50 }), null);
  assert.match(discountError({ minSaleDiscount: 6, maxSaleDiscount: 5 })!, /cannot be greater/);
  assert.match(discountError({ maxSaleDiscount: 100.5 })!, /between 0 and 100/);
  assert.match(discountError({ onlineDiscount: NaN })!, /between 0 and 100/);
});

test('missing settings', () => {
  assert.deepEqual(missingSettings({ category: 'A', productForm: 'Tablet' }), []);
  assert.deepEqual(missingSettings({ looseSale: true }), ['Category', 'Product Form', 'Units per pack']);
});

test('selling a pack one unit at a time empties it exactly, for every pack size', () => {
  for (let pack = 1; pack <= 500; pack++) {
    let stock = 3000;
    for (let sold = 0; sold < pack * 3; sold++) {
      assert.equal(looseUnitsInStock(stock, pack), pack * 3 - sold);
      stock -= looseQtyMilli(1, pack, stock);
    }
    assert.equal(stock, 0, `pack of ${pack}`);
  }
  assert.equal(looseQtyMilli(5, 10), 500);
  assert.equal(looseQtyMilli(15, 15, 4000), 1000);
});
