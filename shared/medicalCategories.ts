/**
 * Categories of a medical shop, and how a product's category is read from its name.
 * A category is written as a path: "Medicines / Tablets", or just "Medicines".
 */

export const MEDICAL_CATEGORIES: readonly { name: string; description: string; subs: readonly string[] }[] = [
  { name: 'Medicines', description: 'Tablets, capsules, syrups, injections and other medicines', subs: ['Tablets', 'Capsules', 'Syrups', 'Suspensions', 'Drops', 'Injections', 'IV Fluids', 'Inhalers & Respules', 'Powders & Sachets', 'Suppositories'] },
  { name: 'Skin & Topical', description: 'Medicines and care applied on the skin', subs: ['Ointments', 'Creams', 'Gels', 'Lotions', 'Sprays', 'Solutions'] },
  { name: 'First Aid', description: 'Wound care and dressing', subs: ['Bandages & Plasters', 'Cotton & Gauze', 'Antiseptics'] },
  { name: 'Surgical & Disposables', description: 'Surgical and single-use items', subs: ['Syringes & Needles', 'Gloves & Masks', 'Catheters & Tubes'] },
  { name: 'Medical Devices', description: 'Monitors, devices and supports', subs: ['Thermometers', 'BP Monitors', 'Glucose Monitors & Strips', 'Nebulizers & Vaporizers', 'Supports & Braces'] },
  { name: 'Personal Care', description: 'Hygiene and daily care', subs: ['Soaps & Washes', 'Hair Care', 'Oral Care', 'Feminine Care', 'Sexual Wellness'] },
  { name: 'Baby Care', description: 'Food and care for babies', subs: ['Baby Food', 'Diapers & Wipes', 'Baby Skin Care'] },
  { name: 'Nutrition', description: 'Health drinks, protein and electrolytes', subs: ['Health Drinks & Protein', 'ORS & Electrolytes'] },
  { name: 'Ayurvedic & Herbal', description: 'Balms, oils and herbal products', subs: ['Balms & Oils', 'Churna & Herbal'] },
  { name: 'Other Products', description: 'Everything else', subs: [] },
];

export interface DetectedCategory { path: string; /** Product Form in Product Settings, when the name says it. */ form: string | null }

/**
 * First match wins, so exact things come before general ones: "Softgel" before "gel", "Rotacap" before "cap",
 * "Baby Lotion" before "lotion", "Face Wash Gel" before "gel".
 */
const RULES: readonly [RegExp, string, string | null][] = [
  // Not medicines, although their names contain words like powder, gel or cream
  [/\b(diapers?|baby wipes?|pampers|huggies|mamy ?poko)\b/, 'Baby Care / Diapers & Wipes', 'Other'],
  [/\b(lactogen|nan ?pro|cerelac|similac|dexolac|infant (formula|milk)|baby (food|cereal))\b/, 'Baby Care / Baby Food', 'Powder'],
  [/\bbaby\b.*\b(lotion|cream|oil|powder|soap|shampoo|wash)\b/, 'Baby Care / Baby Skin Care', null],
  [/\b(tooth ?paste|tooth ?brush|mouth ?wash|gargle|dental|denture)\b/, 'Personal Care / Oral Care', null],
  [/\b(sanitary|whisper|stayfree|tampons?|menstrual|panty ?liners?)\b/, 'Personal Care / Feminine Care', 'Other'],
  [/\b(condoms?|lubricant|durex|manforce)\b/, 'Personal Care / Sexual Wellness', 'Other'],
  [/\b(shampoo|conditioner|hair (oil|serum|colou?r))\b/, 'Personal Care / Hair Care', null],
  [/\b(soaps?|face ?wash|hand ?wash|body ?wash|cleanser|sanitizer|sanitiser)\b/, 'Personal Care / Soaps & Washes', null],
  [/\b(ors|orsl|electral|electrolytes?|glucon)\b/, 'Nutrition / ORS & Electrolytes', null],
  [/\b(horlicks|bournvita|ensure|pediasure|protinex|complan|protein|health drink)\b/, 'Nutrition / Health Drinks & Protein', 'Powder'],
  [/\b(balm|vapo ?rub|pain oil|herbal oil|massage oil|thailam|tailam)\b/, 'Ayurvedic & Herbal / Balms & Oils', null],
  [/\b(churna|churnam|chooranam|lehyam|chyawanprash|kashayam|arishtam)\b/, 'Ayurvedic & Herbal / Churna & Herbal', null],
  // Devices and disposables
  [/\b(glucometers?|glucose (monitor|meter|strips?)|test strips?|sugar strips?|lancets?|accu ?chek)\b/, 'Medical Devices / Glucose Monitors & Strips', 'Device'],
  [/\bthermometers?\b/, 'Medical Devices / Thermometers', 'Device'],
  [/\b(bp|blood pressure) (monitor|machine|apparatus)\b|\bsphygmo\w*/, 'Medical Devices / BP Monitors', 'Device'],
  [/\b(nebuli[sz]ers?|vapori[sz]ers?|steamer)\b/, 'Medical Devices / Nebulizers & Vaporizers', 'Device'],
  [/\b(knee|ankle|wrist|elbow|back|lumbar|cervical|shoulder) (cap|support|brace|belt|collar|binder)\b|\b(crepe support|abdominal belt)\b/, 'Medical Devices / Supports & Braces', 'Device'],
  [/\b(syringes?|needles?|insulin pen needle)\b/, 'Surgical & Disposables / Syringes & Needles', 'Surgical'],
  [/\b(gloves?|masks?|n95)\b/, 'Surgical & Disposables / Gloves & Masks', 'Surgical'],
  [/\b(catheters?|iv set|infusion set|ryles|urine bag|uro ?bag|cannula)\b/, 'Surgical & Disposables / Catheters & Tubes', 'Surgical'],
  [/\b(bandages?|band ?aid|plasters?|crepe|micropore|adhesive tape)\b/, 'First Aid / Bandages & Plasters', 'Surgical'],
  [/\b(cotton|gau[sz]e|swabs?)\b/, 'First Aid / Cotton & Gauze', 'Surgical'],
  [/\b(dettol|savlon|antiseptic|surgical spirit|hydrogen peroxide)\b/, 'First Aid / Antiseptics', 'Solution'],
  // Medicines by form
  [/\b(inhalers?|rotacaps?|rotahaler|respules?|transcaps?|redicaps?|evohaler)\b/, 'Medicines / Inhalers & Respules', 'Inhaler'],
  [/\b(softgels?|soft gel(atin)?( caps?)?)\b/, 'Medicines / Capsules', 'Capsule'],
  [/\b(suppositor(y|ies)|supp|pessar(y|ies))\b/, 'Medicines / Suppositories', 'Suppository'],
  [/\b(iv fluids?|normal saline|dextrose|ringer'?s? lactate|infusion|dns)\b/, 'Medicines / IV Fluids', 'Injection'],
  [/\b(injections?|inj|vials?|ampoules?|amps?|pre-?filled)\b/, 'Medicines / Injections', 'Injection'],
  [/\b(suspensions?|susp|dry syrup|dry syp)\b/, 'Medicines / Suspensions', 'Suspension'],
  [/\b(syrups?|syp|syr|linctus|elixir|expectorant)\b/, 'Medicines / Syrups', 'Syrup'],
  [/\b(drops?|e\/d)\b/, 'Medicines / Drops', 'Drops'],
  [/\b(capsules?|caps?)\b/, 'Medicines / Capsules', 'Capsule'],
  [/\b(tablets?|tabs?|dt|caplets?|lozenges?)\b/, 'Medicines / Tablets', 'Tablet'],
  [/\b(ointments?|oint)\b/, 'Skin & Topical / Ointments', 'Ointment'],
  [/\b(creams?|crm)\b/, 'Skin & Topical / Creams', 'Cream'],
  [/\b(lotions?|calamine)\b/, 'Skin & Topical / Lotions', 'Lotion'],
  [/\bgels?\b/, 'Skin & Topical / Gels', 'Gel'],
  [/\bsprays?\b/, 'Skin & Topical / Sprays', 'Spray'],
  [/\b(solutions?|soln)\b/, 'Skin & Topical / Solutions', 'Solution'],
  [/\b(powders?|pwd|sachets?|granules?)\b/, 'Medicines / Powders & Sachets', 'Powder'],
];

/** Null when the name does not tell. A name with a strength (500mg) but no form is at least a medicine. */
export function detectCategory(productName: string): DetectedCategory | null {
  const name = productName.toLowerCase().replace(/[’`]/g, "'").replace(/[^a-z0-9/'-]+/g, ' ').replace(/(\d)(tabs?|caps?|syp|inj)\b/g, '$1 $2');
  for (const [pattern, path, form] of RULES) if (pattern.test(name)) return { path, form: form === 'Powder' && /\bsachets?\b/.test(name) ? 'Sachet' : form };
  return /\d\s?(mg|mcg|iu)\b/.test(name) ? { path: 'Medicines', form: null } : null;
}

export const splitCategoryPath = (path: string): { main: string; sub: string | null } => {
  const [main, ...rest] = path.split(' / ');
  return { main: main.trim(), sub: rest.join(' / ').trim() || null };
};

/** An existing product keeps its category; a missing one, or a missing subcategory of the same category, is filled in. */
export function mergeCategory(current: string | null, found: string): string {
  if (!current) return found;
  return found.toLowerCase().startsWith(`${current.toLowerCase()} / `) ? found : current;
}
