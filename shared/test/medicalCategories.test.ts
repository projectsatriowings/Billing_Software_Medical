import { it } from 'node:test';
import assert from 'node:assert/strict';
import { detectCategory, MEDICAL_CATEGORIES, mergeCategory, splitCategoryPath } from '../medicalCategories.ts';
import { PRODUCT_FORMS } from '../productSettings.ts';

const NAMES: [string, string | null, string | null][] = [
  ['Dolo 650 Tablet', 'Medicines / Tablets', 'Tablet'],
  ['CETIRIZINE 10MG TAB', 'Medicines / Tablets', 'Tablet'],
  ['Pan-D Cap', 'Medicines / Capsules', 'Capsule'],
  ['Azithral 500 10Tab', 'Medicines / Tablets', 'Tablet'],
  ["Crocin 650mg Tab 15's", 'Medicines / Tablets', 'Tablet'],
  ['Evion 400 Softgel', 'Medicines / Capsules', 'Capsule'],
  ['Benadryl Cough Syrup 100ml', 'Medicines / Syrups', 'Syrup'],
  ['Augmentin Dry Syrup 30ml', 'Medicines / Suspensions', 'Suspension'],
  ['Monocef 1g Inj.', 'Medicines / Injections', 'Injection'],
  ['Budecort 0.5mg Respules', 'Medicines / Inhalers & Respules', 'Inhaler'],
  ['Foracort 200 Rotacaps', 'Medicines / Inhalers & Respules', 'Inhaler'],
  ['Normal Saline 500ml', 'Medicines / IV Fluids', 'Injection'],
  ['Moxicip Eye Drops', 'Medicines / Drops', 'Drops'],
  ['Betadine Ointment 20gm', 'Skin & Topical / Ointments', 'Ointment'],
  ['Volini Gel 30g', 'Skin & Topical / Gels', 'Gel'],
  ['Himalaya Neem Face Wash Gel', 'Personal Care / Soaps & Washes', null],
  ['Johnson Baby Lotion', 'Baby Care / Baby Skin Care', null],
  ['Vicks Vaporub 25ml', 'Ayurvedic & Herbal / Balms & Oils', null],
  ['Knee Cap Large', 'Medical Devices / Supports & Braces', 'Device'],
  ['Dispovan Syringe 5ml', 'Surgical & Disposables / Syringes & Needles', 'Surgical'],
  ['Cotton Roll 100g', 'First Aid / Cotton & Gauze', 'Surgical'],
  ['Electral Powder Sachet', 'Nutrition / ORS & Electrolytes', null],
  ['Telma 40mg', 'Medicines', null],
  ['Dolo 650', null, null],
  ['Captopril Strip', null, null],
];

it('reads the category from the product name', () => {
  for (const [name, path, form] of NAMES) assert.deepEqual(detectCategory(name), path && { path, form }, name);
});

it('every detected category is in the medical list, and every form in Product Settings', () => {
  const paths = new Set(MEDICAL_CATEGORIES.flatMap((c) => [c.name, ...c.subs.map((s) => `${c.name} / ${s}`)]));
  for (const [name] of NAMES) {
    const d = detectCategory(name);
    if (!d) continue;
    assert.ok(paths.has(d.path), d.path);
    if (d.form) assert.ok((PRODUCT_FORMS as readonly string[]).includes(d.form), d.form);
  }
});

it('an existing category stays, only a missing part is filled in', () => {
  assert.equal(mergeCategory(null, 'Medicines / Tablets'), 'Medicines / Tablets');
  assert.equal(mergeCategory('medicines', 'Medicines / Tablets'), 'Medicines / Tablets');
  assert.equal(mergeCategory('First Aid', 'Skin & Topical / Ointments'), 'First Aid');
  assert.equal(mergeCategory('Medicines / Syrups', 'Medicines / Tablets'), 'Medicines / Syrups');
  assert.equal(mergeCategory('Medicines', ''), 'Medicines');
  assert.deepEqual(splitCategoryPath('Medicines / Tablets'), { main: 'Medicines', sub: 'Tablets' });
  assert.deepEqual(splitCategoryPath('Medicines'), { main: 'Medicines', sub: null });
});
