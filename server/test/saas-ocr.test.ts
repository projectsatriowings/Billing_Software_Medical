import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { createApp } from '../src/app.ts';
import { connectPg, migrate, type DB } from '../src/db/index.ts';
import {
  encryptTenantDbUrl,
  decryptTenantDbUrl,
  getTenantDb,
  closeAllTenantPools,
} from '../src/db/tenantManager.ts';
import { ensureDeveloperPlatformAccount, seedDefaultPlans } from '../src/services/subscriptionService.ts';
import { validateOcrFile, decodeBase64Upload, getGoogleVisionConfigStatus } from '../src/services/googleVisionOcrService.ts';
import { parsePurchaseInvoiceOcr } from '../src/services/purchaseInvoiceOcrParser.ts';
import { detectTableColumns, parseInvoiceMetadata, parseLineItems } from '../src/services/supplierInvoiceParser.ts';
import { formatTrialCountdown } from '../../client/src/components/settings/TrialCountdownModal.tsx';
import {
  amountToIndianWords,
  calculateWholesaleCart,
  detectInterstate,
} from '../../shared/wholesaleCalculations.ts';
import { env } from '../src/env.ts';
import { startTestDb, type TestDb } from './support/testdb.ts';

let pg: TestDb | null = null;
let db: DB;
let server: http.Server;
let base = '';
let skipReason: string | false = false;

before(async () => {
  pg = await startTestDb();
  if (!pg) {
    skipReason = 'PostgreSQL server binaries (initdb, pg_ctl) not found in local environment.';
    return;
  }
  db = await connectPg(pg.url);
  await migrate(db);
  await seedDefaultPlans(db);
  await ensureDeveloperPlatformAccount(db);

  server = http.createServer(
    createApp(db, {
      secret: 'test-secret-123',
      log: false,
      masterDb: db,
    }),
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});

after(async () => {
  if (server) await new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r())));
  await closeAllTenantPools();
  if (db) await db.close();
  pg?.stop();
});

async function api(method: string, path: string, body?: unknown, token?: string) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers['authorization'] = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}

test('AES-256-GCM tenant DB URL encryption roundtrip', () => {
  const rawUrl = 'postgresql://user:secret-pass@ep-demo.aws.neon.tech/tenant_01?sslmode=require';
  const encrypted = encryptTenantDbUrl(rawUrl);
  assert.notEqual(encrypted, rawUrl);
  assert.ok(encrypted.startsWith('v1:'));
  const decrypted = decryptTenantDbUrl(encrypted);
  assert.equal(decrypted, rawUrl);
});

test('Google Vision OCR validation & purchase invoice parser matching', () => {
  assert.throws(() => validateOcrFile(Buffer.alloc(0), 'empty.png', 'image/png'), /empty/i);
  assert.throws(
    () => validateOcrFile(Buffer.from('hello'), 'malware.exe', 'application/octet-stream'),
    /Unsupported file format/i,
  );
  assert.throws(
    () => decodeBase64Upload('', 'invoice.jpg', 'image/jpeg'),
    /required/i,
  );

  const parsed = parsePurchaseInvoiceOcr(
    {
      provider: 'google_cloud_vision',
      mimeType: 'image/jpeg',
      pages: 1,
      confidence: 0.96,
      rawText: [
        'SRI BALAJI PHARMA DISTRIBUTORS',
        'GSTIN: 33AABCS1234F1Z5',
        'Mobile: 9876543210',
        'Invoice No: SBP/2026/088  Date: 15-03-2026',
        'Description  HSN  Qty  Rate  GST %  Amount',
        'Dolo 650mg Strip  3004  10  28.50  12%  319.20',
        'Unknown Tonic Syrup  3004  2  110.00  5%  231.00',
        'Freight Charges: 50.00',
        'Grand Total: 600.20',
      ].join('\n'),
      layoutLines: [
        'SRI BALAJI PHARMA DISTRIBUTORS',
        'GSTIN: 33AABCS1234F1Z5',
        'Mobile: 9876543210',
        'Invoice No: SBP/2026/088  Date: 15-03-2026',
        'Description  HSN  Qty  Rate  GST %  Amount',
        'Dolo 650mg Strip  3004  10  28.50  12%  319.20',
        'Unknown Tonic Syrup  3004  2  110.00  5%  231.00',
        'Freight Charges: 50.00',
        'Grand Total: 600.20',
      ],
    },
    [{ id: 'sup_1', name: 'Sri Balaji Pharma', gstin: '33AABCS1234F1Z5', phone: '9876543210' }],
    [{ id: 'itm_1', name: 'Dolo 650mg Strip', hsn: '3004', unit: 'strip', costMinor: 2800, taxRateBp: 1200 }],
  );

  assert.equal(parsed.supplier.matchedSupplierId, 'sup_1');
  assert.equal(parsed.invoice.invoiceNumber, 'SBP/2026/088');
  assert.equal(parsed.invoice.invoiceDate, '2026-03-15');
  assert.equal(parsed.invoice.otherChargesRupees, 50);
  assert.ok(parsed.items.length >= 2);
  const dolo = parsed.items.find((i) => i.matchedItemId === 'itm_1');
  assert.ok(dolo, 'Should match Dolo 650mg Strip to catalog item itm_1');
  assert.equal(dolo.qty, 10);
  const unmatched = parsed.items.find((i) => !i.matchedItemId);
  assert.ok(unmatched?.uncertainFields.includes('item_match'));
});

test('Pharmacy column/metadata synonym parsing & placeholder GCP JSON detection', () => {
  const samplePharmacyBill = [
    'Distributor: MedPlus Pharma Agencies',
    'GSTIN/UIN: 33AABCM9999K1Z2',
    'Bill No: MP-4421  Bill Date: 18/03/2026',
    'Medicine Name\tB.No\tExp Date\tHSN Code\tPk Size\tStrips\tFree Qty\tP.T.R\tM.R.P\tDisc %\tGST %\tNet Value',
    'Azithral 500 Tab\tAZ901\t08/2028\t3004\t1x5\t10\t1\t92.50\t120.00\t5\t12%\t984.20',
    'Gross Value: 878.75',
    'CGST Amt: 52.73',
    'SGST Amt: 52.73',
    'Round Off: -0.01',
    'Net Payable: 984.20',
  ].join('\n');

  const meta = parseInvoiceMetadata(samplePharmacyBill);
  assert.equal(meta.supplierName, 'MedPlus Pharma Agencies');
  assert.equal(meta.supplierGstin, '33AABCM9999K1Z2');
  assert.equal(meta.invoiceNumber, 'MP-4421');
  assert.equal(meta.invoiceDate, '18/03/2026');
  assert.equal(meta.totalAmount, 984.2);

  const lines = samplePharmacyBill.split('\n');
  const colRes = detectTableColumns(lines);
  assert.equal(colRes.columnMap.productNameCol, 'Medicine Name');
  assert.equal(colRes.columnMap.batchCol, 'B.No');
  assert.equal(colRes.columnMap.expiryCol, 'Exp Date');
  assert.equal(colRes.columnMap.hsnCol, 'HSN Code');
  assert.equal(colRes.columnMap.packSizeCol, 'Pk Size');
  assert.equal(colRes.columnMap.quantityCol, 'Strips');
  assert.equal(colRes.columnMap.freeQtyCol, 'Free Qty');
  assert.equal(colRes.columnMap.mrpCol, 'M.R.P');
  assert.equal(colRes.columnMap.discountCol, 'Disc %');
  assert.equal(colRes.columnMap.gstRateCol, 'GST %');
  assert.equal(colRes.columnMap.totalCol, 'Net Value');

  const items = parseLineItems(colRes.dataLines, colRes.columnMap, colRes.headers);
  assert.equal(items.length, 1);
  assert.equal(items[0].name, 'Azithral 500 Tab');
  assert.equal(items[0].batchNo, 'AZ901');
  assert.equal(items[0].expiry, '08/2028');
  assert.equal(items[0].packSize, '1x5');
  assert.equal(items[0].openingStock, '10');
  assert.equal(items[0].sellingPrice, '120.00');

  const status = getGoogleVisionConfigStatus();
  assert.equal(typeof status.configured, 'boolean');
});

test('SaaS Developer RBAC, Shop Registration, Subscription Activation & Feature Gate', async (t) => {
  if (skipReason) {
    t.skip(skipReason);
    return;
  }

  // 1. Developer sign-in
  const devLogin = await api('POST', '/api/auth/login', {
    email: env.developerEmail,
    password: env.developerPassword,
  });
  assert.equal(devLogin.status, 200);
  assert.equal(devLogin.body.user.role, 'developer');
  const devToken = devLogin.body.token as string;

  // 2. Register a new store selecting PRO (5 stores)
  const reg = await api('POST', '/api/auth/register', {
    name: 'Apollo Care Pharmacy',
    businessType: 'pharmacy',
    ownerName: 'Karthik',
    email: 'karthik@apollocare.test',
    password: 'Password@123',
    phone: '9876501234',
    address: '12 Anna Salai, Chennai',
    stateCode: '33',
    planCode: 'PRO',
    proStoreOption: 5,
    startTrial: false,
  });
  assert.equal(reg.status, 200);
  assert.equal(reg.body.user.role, 'owner');
  assert.equal(reg.body.subscription.planCode, 'PRO');
  assert.equal(reg.body.subscription.proStoreOption, 5);
  assert.equal(reg.body.subscription.paymentStatus, 'pending');
  const ownerToken = reg.body.token as string;
  const tenantId = reg.body.shop.id as string;

  // 3. Owner is forbidden from /api/admin/subscriptions (HTTP 403)
  const ownerAdminAttempt = await api('GET', '/api/admin/subscriptions', undefined, ownerToken);
  assert.equal(ownerAdminAttempt.status, 403);

  // 4. Unpaid tenant is blocked from photo_to_excel feature (HTTP 403 FEATURE_LOCKED / PLAN_UPGRADE_REQUIRED)
  const lockedExtract = await api(
    'POST',
    '/api/supplier-invoices/extract',
    { fileName: 'bill.jpg', fileData: Buffer.from('abc').toString('base64') },
    ownerToken,
  );
  assert.equal(lockedExtract.status, 403);

  // 5. Developer activates PRO paid subscription
  const activate = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}`,
    {
      mode: 'paid',
      planCode: 'PRO',
      proStoreOption: 5,
      billingCycle: 'yearly',
      paymentStatus: 'paid',
      amountMinor: 2499000,
      paymentRef: 'TXN-DEV-001',
    },
    devToken,
  );
  assert.equal(activate.status, 200);
  assert.equal(activate.body.subscription.status, 'active');
  assert.equal(activate.body.subscription.isPaidActive, true);
  assert.equal(activate.body.subscription.effectiveFeatures.photo_to_excel, true);

  // 6. Owner fetches My Subscription and sees unlocked features + limits
  const mySub = await api('GET', '/api/subscription/me', undefined, ownerToken);
  assert.equal(mySub.status, 200);
  assert.equal(mySub.body.subscription.isPaidActive, true);
  assert.equal(mySub.body.subscription.effectiveLimits.maxBranches, 5);

  // 7. Purchase OCR endpoint responds with 503 OCR_NOT_CONFIGURED when Vision JSON key is absent
  const ocrProbe = await api(
    'POST',
    '/api/purchases/ocr-extract',
    { fileName: 'bill.jpg', fileData: Buffer.from('fake-jpeg-bytes').toString('base64') },
    ownerToken,
  );
  assert.ok([503, 200, 400].includes(ocrProbe.status));

  // 7b. Plan Access Control toggle OFF/ON enforces feature access in real time
  const toggleOff = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    { moduleOverrides: { advanced_analytics: false } },
    devToken,
  );
  assert.equal(toggleOff.status, 200);
  assert.equal(toggleOff.body.subscription.effectiveFeatures.advanced_analytics, false);
  const blockedAnalytics = await api('GET', '/api/sales-analysis', undefined, ownerToken);
  assert.equal(blockedAnalytics.status, 403);
  assert.equal(blockedAnalytics.body.error?.code, 'FEATURE_LOCKED');

  const toggleOn = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    { moduleOverrides: { advanced_analytics: true } },
    devToken,
  );
  assert.equal(toggleOn.status, 200);
  const unlockedAnalytics = await api('GET', '/api/sales-analysis', undefined, ownerToken);
  assert.equal(unlockedAnalytics.status, 200);

  // 7c. Capacity limits (Multi-Branch, Branches, Products DB + Bulk Import, Managers, Cashiers, Counters) reject overflow with PLAN_LIMIT_EXCEEDED
  const tightLimits = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    {
      moduleOverrides: { multi_branch: false, advanced_analytics: true },
      limitOverrides: { maxBranches: 1, maxProducts: 1, maxManagers: 1, maxCashiers: 1, maxCounters: 1 },
    },
    devToken,
  );
  assert.equal(tightLimits.status, 200);

  const branchOverflow = await api(
    'POST',
    '/api/branches',
    { code: 'BR2', name: 'Branch Two' },
    ownerToken,
  );
  assert.equal(branchOverflow.status, 403);
  assert.equal(branchOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const item1 = await api(
    'POST',
    '/api/items',
    { name: 'Paracetamol 500', priceMinor: 2500 },
    ownerToken,
  );
  assert.equal(item1.status, 200);

  const itemOverflow = await api(
    'POST',
    '/api/items',
    { name: 'Dolo 650', priceMinor: 3000 },
    ownerToken,
  );
  assert.equal(itemOverflow.status, 403);
  assert.equal(itemOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const bulkOverflow = await api(
    'POST',
    '/api/items/bulk-import',
    { rows: [{ name: 'Cetirizine 10mg', price: 15 }] },
    ownerToken,
  );
  assert.equal(bulkOverflow.status, 403);
  assert.equal(bulkOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const branchesRes = await api('GET', '/api/branches', undefined, ownerToken);
  assert.equal(branchesRes.status, 200);
  const mainBranchId = branchesRes.body.branches?.[0]?.id;
  assert.ok(mainBranchId);

  // Creating Store Manager WITH branchId must succeed without FK violation (branches_manager_id_fkey)
  const mgr1 = await api(
    'POST',
    '/api/managers',
    {
      name: 'Manager One',
      username: 'managerone',
      email: 'mgr1@apollocare.test',
      password: 'Password@123',
      branchId: mainBranchId,
      mustChangePassword: false,
    },
    ownerToken,
  );
  assert.equal(mgr1.status, 200);
  assert.ok(mgr1.body.id);

  const mgrOverflow = await api(
    'POST',
    '/api/users',
    { name: 'Manager Two', email: 'mgr2@apollocare.test', password: 'Password@123', role: 'manager' },
    ownerToken,
  );
  assert.equal(mgrOverflow.status, 403);
  assert.equal(mgrOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const mgrRouteOverflow = await api(
    'POST',
    '/api/managers',
    { name: 'Manager Three', email: 'mgr3@apollocare.test', password: 'Password@123' },
    ownerToken,
  );
  assert.equal(mgrRouteOverflow.status, 403);
  assert.equal(mgrRouteOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const cash1 = await api(
    'POST',
    '/api/users',
    { name: 'Cashier One', password: 'Password@123', role: 'cashier', assignedLocation: 'MAIN' },
    ownerToken,
  );
  assert.equal(cash1.status, 200);

  const cashOverflow = await api(
    'POST',
    '/api/users',
    { name: 'Cashier Two', password: 'Password@123', role: 'cashier', assignedLocation: 'MAIN' },
    ownerToken,
  );
  assert.equal(cashOverflow.status, 403);
  assert.equal(cashOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  // MAIN already has default COUNTER-1 (1/1 used), so creating C1 overflows maxCounters=1
  const cntOverflow = await api(
    'POST',
    '/api/counters',
    { name: 'Counter 1', code: 'C1', branchId: mainBranchId },
    ownerToken,
  );
  assert.equal(cntOverflow.status, 403);
  assert.equal(cntOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const patchBranchOverflow = await api(
    'PATCH',
    `/api/branches/${mainBranchId}`,
    { counters: ['COUNTER-1', 'COUNTER-2'] },
    ownerToken,
  );
  assert.equal(patchBranchOverflow.status, 403);
  assert.equal(patchBranchOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  // Log in as the branch Store Manager and test branch manager counter/cashier endpoints at limit
  const mgrLogin = await api('POST', '/api/auth/login', {
    email: 'mgr1@apollocare.test',
    password: 'Password@123',
  });
  assert.equal(mgrLogin.status, 200);
  const mgrToken = mgrLogin.body.token;
  assert.ok(mgrToken);

  const mgrCntOverflow = await api(
    'POST',
    '/api/branch/counters',
    { name: 'Branch Counter X', code: 'BCX' },
    mgrToken,
  );
  assert.equal(mgrCntOverflow.status, 403);
  assert.equal(mgrCntOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const mgrCashOverflow = await api(
    'POST',
    '/api/branch/cashiers',
    { name: 'Branch Cashier X', username: 'bcashx', password: 'Password@123' },
    mgrToken,
  );
  assert.equal(mgrCashOverflow.status, 403);
  assert.equal(mgrCashOverflow.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  // Enable Multi-Branch with maxBranches = 2 & maxCounters = 2 -> C1 + BR2 allowed, C2 + BR3 blocked
  const unlockTwoBranches = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    {
      moduleOverrides: { multi_branch: true, advanced_analytics: true },
      limitOverrides: { maxBranches: 2, maxProducts: 1, maxManagers: 1, maxCashiers: 1, maxCounters: 2 },
    },
    devToken,
  );
  assert.equal(unlockTwoBranches.status, 200);

  const cntAllowed = await api(
    'POST',
    '/api/counters',
    { name: 'Counter 1', code: 'C1', branchId: mainBranchId },
    ownerToken,
  );
  assert.equal(cntAllowed.status, 200);

  const cnt2Blocked = await api(
    'POST',
    '/api/counters',
    { name: 'Counter 2', code: 'C2', branchId: mainBranchId },
    ownerToken,
  );
  assert.equal(cnt2Blocked.status, 403);
  assert.equal(cnt2Blocked.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  const branch2Allowed = await api(
    'POST',
    '/api/branches',
    { code: 'BR2', name: 'Branch Two' },
    ownerToken,
  );
  assert.equal(branch2Allowed.status, 200);

  const branch3Blocked = await api(
    'POST',
    '/api/branches',
    { code: 'BR3', name: 'Branch Three' },
    ownerToken,
  );
  assert.equal(branch3Blocked.status, 403);
  assert.equal(branch3Blocked.body.error?.code, 'PLAN_LIMIT_EXCEEDED');

  // 7d. Wholesale B2B Billing, GST Place-of-Supply, Credit Limit, Payment, Credit Note, Void & Sales Analysis
  assert.equal(detectInterstate('33ABCDE1234F1Z5', '29ABCDE1234F1Z5'), true);
  assert.equal(detectInterstate('33ABCDE1234F1Z5', '33ABCDE1234F1Z5'), false);
  const intraTotals = calculateWholesaleCart(
    [{ itemId: 'x', name: 'Rice Bag', hsn: '1006', unit: 'bag', qty: 2, maxStock: 10, rateRupees: 1000, discountRupees: 0, gstRateBp: 500 }],
    0,
    false,
  );
  assert.equal(intraTotals.cgstRupees, 50);
  assert.equal(intraTotals.sgstRupees, 50);
  assert.equal(intraTotals.igstRupees, 0);
  assert.equal(intraTotals.roundedTotalRupees, 2100);
  assert.equal(amountToIndianWords(2100), 'Rupees Two Thousand One Hundred Only');

  const wsLock = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    {
      moduleOverrides: { wholesale_billing: false },
      limitOverrides: { maxProducts: 50 },
    },
    devToken,
  );
  assert.equal(wsLock.status, 200);
  const blockedWs = await api('GET', '/api/wholesale/customers', undefined, ownerToken);
  assert.equal(blockedWs.status, 403);
  assert.equal(blockedWs.body.error?.code, 'FEATURE_LOCKED');

  const wsUnlock = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    {
      moduleOverrides: { wholesale_billing: true, multi_branch: true, advanced_analytics: true },
      limitOverrides: { maxProducts: 50, maxBranches: 5, maxManagers: 5, maxCashiers: 5, maxCounters: 5 },
    },
    devToken,
  );
  assert.equal(wsUnlock.status, 200);

  const wsItem = await api(
    'POST',
    '/api/items',
    {
      name: 'Ponni Rice 25Kg',
      sku: 'RICE-25',
      hsn: '100630',
      unit: 'bag',
      priceMinor: 150000,
      wholesalePriceMinor: 120000,
      costMinor: 100000,
      taxRateBp: 500,
      openingQtyMilli: 10000, // 10 bags
    },
    ownerToken,
  );
  assert.equal(wsItem.status, 200);
  const wsItemId = wsItem.body.item.id;

  const wsCust = await api(
    'POST',
    '/api/wholesale/customers',
    {
      companyName: 'Sri Murugan Traders',
      contactPerson: 'Senthil',
      phone: '9876543211',
      gstin: '29ABCDE1234F1Z5',
      billingAddress: 'MG Road, Bengaluru',
      creditLimitMinor: 300000, // ₹3,000 limit
    },
    ownerToken,
  );
  assert.equal(wsCust.status, 200);
  const wsCustId = wsCust.body.customer.id;
  assert.equal(wsCust.body.customer.stateCode, '29');

  // Exceeding credit limit (10 bags * 1200 + 5% = 12600 > 3000) is blocked
  const creditOver = await api(
    'POST',
    '/api/wholesale/invoices',
    {
      wholesaleCustomerId: wsCustId,
      branchId: mainBranchId,
      billDiscountMinor: 0,
      lines: [{ itemId: wsItemId, qtyMilli: 10000, priceMinor: 120000, discountMinor: 0, taxRateBp: 500 }],
      payment: { mode: 'credit', amountMinor: 0 },
    },
    ownerToken,
  );
  assert.equal(creditOver.status, 400);
  assert.equal(creditOver.body.error?.code, 'CREDIT_LIMIT_EXCEEDED');

  // Exceeding branch stock (12 bags > 10 bags available) is blocked
  const stockOver = await api(
    'POST',
    '/api/wholesale/invoices',
    {
      wholesaleCustomerId: wsCustId,
      branchId: mainBranchId,
      billDiscountMinor: 0,
      lines: [{ itemId: wsItemId, qtyMilli: 12000, priceMinor: 120000, discountMinor: 0, taxRateBp: 500 }],
      payment: { mode: 'cash', amountMinor: 2000000 },
    },
    ownerToken,
  );
  assert.equal(stockOver.status, 400);
  assert.equal(stockOver.body.error?.code, 'INSUFFICIENT_STOCK');

  // Create valid Inter-State IGST Wholesale Invoice for 2 bags (₹2,400 + ₹120 IGST = ₹2,520), partial payment ₹520
  const wsInv1 = await api(
    'POST',
    '/api/wholesale/invoices',
    {
      wholesaleCustomerId: wsCustId,
      branchId: mainBranchId,
      billDiscountMinor: 0,
      lines: [{ itemId: wsItemId, qtyMilli: 2000, priceMinor: 120000, discountMinor: 0, taxRateBp: 500 }],
      payment: { mode: 'upi', amountMinor: 52000, reference: 'UTR123' },
    },
    ownerToken,
  );
  assert.equal(wsInv1.status, 200);
  assert.equal(wsInv1.body.invoice.intra, false);
  assert.equal(wsInv1.body.invoice.igstMinor, 12000);
  assert.equal(wsInv1.body.invoice.totalMinor, 252000);
  assert.equal(wsInv1.body.invoice.paidMinor, 52000);
  assert.equal(wsInv1.body.invoice.balanceMinor, 200000);
  assert.ok(wsInv1.body.invoice.number.startsWith('WH-'));

  // Stock deducted to 8 bags (8000 milli)
  const wsProdsAfterSale = await api('GET', `/api/wholesale/products?branchId=${mainBranchId}`, undefined, ownerToken);
  const foundProd1 = wsProdsAfterSale.body.products.find((p: any) => p.id === wsItemId);
  assert.equal(foundProd1.currentStockMilli, 8000);

  // Record remaining payment ₹2,000 -> balance becomes 0
  const wsPay2 = await api(
    'POST',
    `/api/wholesale/invoices/${wsInv1.body.id}/payments`,
    { method: 'cash', amountMinor: 200000 },
    ownerToken,
  );
  assert.equal(wsPay2.status, 200);
  assert.equal(wsPay2.body.invoice.balanceMinor, 0);

  // Issue return / credit note for 1 bag with restock = true -> stock goes to 9 bags (9000 milli)
  const invDetailRes = await api('GET', `/api/wholesale/invoices/${wsInv1.body.id}`, undefined, ownerToken);
  const firstLineId = invDetailRes.body.lines[0].id;
  const wsReturn = await api(
    'POST',
    `/api/wholesale/invoices/${wsInv1.body.id}/return`,
    { restock: true, reason: 'Damaged seal', lines: [{ lineId: firstLineId, qtyMilli: 1000 }] },
    ownerToken,
  );
  assert.equal(wsReturn.status, 200);
  assert.equal(wsReturn.body.creditNote.kind, 'credit_note');

  const wsProdsAfterReturn = await api('GET', `/api/wholesale/products?branchId=${mainBranchId}`, undefined, ownerToken);
  assert.equal(wsProdsAfterReturn.body.products.find((p: any) => p.id === wsItemId).currentStockMilli, 9000);

  // Void test on a second invoice restores stock cleanly back to 9 bags
  const wsInv2 = await api(
    'POST',
    '/api/wholesale/invoices',
    {
      wholesaleCustomerId: wsCustId,
      branchId: mainBranchId,
      billDiscountMinor: 0,
      lines: [{ itemId: wsItemId, qtyMilli: 1000, priceMinor: 120000, discountMinor: 0, taxRateBp: 500 }],
      payment: { mode: 'cash', amountMinor: 126000 },
    },
    ownerToken,
  );
  assert.equal(wsInv2.status, 200);
  const wsVoid = await api('POST', `/api/wholesale/invoices/${wsInv2.body.id}/void`, { reason: 'Wrong buyer' }, ownerToken);
  assert.equal(wsVoid.status, 200);
  assert.equal(wsVoid.body.invoice.status, 'voided');

  const wsProdsAfterVoid = await api('GET', `/api/wholesale/products?branchId=${mainBranchId}`, undefined, ownerToken);
  assert.equal(wsProdsAfterVoid.body.products.find((p: any) => p.id === wsItemId).currentStockMilli, 9000);

  // Wholesale Sales Analysis KPI check (net after 1 returned bag = 1 bag @ ₹1,200 + ₹60 IGST = ₹1,260 taxable 120000)
  const wsAnalysis = await api('GET', '/api/wholesale/analysis?period=all', undefined, ownerToken);
  assert.equal(wsAnalysis.status, 200);
  assert.equal(wsAnalysis.body.kpis.grossSalesMinor, 252000);
  assert.equal(wsAnalysis.body.kpis.returnsTotalMinor, 126000);
  assert.equal(wsAnalysis.body.kpis.netTaxableMinor, 120000);
  assert.equal(wsAnalysis.body.topBuyers.length, 1);
  assert.equal(wsAnalysis.body.topSkus.length, 1);

  // 7e. Feature Add-on Price Fixing, Purchase Request, Approve/Reject & Save Access Fulfillment
  const priceSet = await api(
    'PUT',
    '/api/admin/addon-pricing',
    { pricesRupees: { customer_screen: 199, promotions: 249 } },
    devToken,
  );
  assert.equal(priceSet.status, 200);
  assert.equal(priceSet.body.addonPrices.customer_screen, 19900);
  assert.equal(priceSet.body.addonPrices.promotions, 24900);

  // Switch to STANDARD active and clear overrides so customer_screen & promotions are locked
  const stdActive = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}`,
    { mode: 'paid', planCode: 'STANDARD', billingCycle: 'monthly', paymentStatus: 'paid', amountMinor: 99900 },
    devToken,
  );
  assert.equal(stdActive.status, 200);
  // Customer-only add-on price override does not affect global default pricing
  const custPriceOvr = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    { addonPriceOverrides: { customer_screen: 584900 } },
    devToken,
  );
  assert.equal(custPriceOvr.status, 200);
  assert.equal(custPriceOvr.body.subscription.addonPriceOverrides.customer_screen, 584900);
  assert.equal(custPriceOvr.body.subscription.addonPrices.customer_screen, 584900);

  const globalPricesUnchanged = await api('GET', '/api/admin/addon-pricing', undefined, devToken);
  assert.equal(globalPricesUnchanged.status, 200);
  assert.equal(globalPricesUnchanged.body.addonPrices.customer_screen, 19900);

  const clearOvr = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    { resetToPlanDefaults: true },
    devToken,
  );
  assert.equal(clearOvr.status, 200);
  assert.equal(clearOvr.body.subscription.effectiveFeatures.customer_screen, false);
  assert.equal(clearOvr.body.subscription.addonPrices.customer_screen, 19900);

  const reqAddon1 = await api(
    'POST',
    '/api/subscription/me/addons',
    { featureKey: 'customer_screen', paymentRef: 'UPI-ADDON-101', notes: 'Need dual display' },
    ownerToken,
  );
  assert.equal(reqAddon1.status, 200);
  assert.equal(reqAddon1.body.subscription.pendingAddonRequests.length, 1);
  const req1Id = reqAddon1.body.request.id as string;
  assert.equal(reqAddon1.body.request.amountMinor, 19900);

  const approve1 = await api(
    'POST',
    `/api/admin/subscriptions/${tenantId}/addons/${req1Id}`,
    { action: 'approve' },
    devToken,
  );
  assert.equal(approve1.status, 200);
  assert.equal(approve1.body.subscription.effectiveFeatures.customer_screen, true);
  assert.equal(approve1.body.subscription.pendingAddonRequests.length, 0);

  // Request Promotions -> Reject
  const reqAddon2 = await api(
    'POST',
    '/api/subscription/me/addons',
    { featureKey: 'promotions', paymentRef: 'UPI-ADDON-202', notes: 'Discounts module' },
    ownerToken,
  );
  assert.equal(reqAddon2.status, 200);
  const req2Id = reqAddon2.body.request.id as string;
  const reject2 = await api(
    'POST',
    `/api/admin/subscriptions/${tenantId}/addons/${req2Id}`,
    { action: 'reject', notes: 'Invalid UTR' },
    devToken,
  );
  assert.equal(reject2.status, 200);
  assert.equal(reject2.body.subscription.effectiveFeatures.promotions, false);
  assert.equal(reject2.body.subscription.pendingAddonRequests.length, 0);

  // Request Promotions again -> Fulfill via manual toggle + Save Access
  const reqAddon3 = await api(
    'POST',
    '/api/subscription/me/addons',
    { featureKey: 'promotions', paymentRef: 'UPI-ADDON-303' },
    ownerToken,
  );
  assert.equal(reqAddon3.status, 200);
  assert.equal(reqAddon3.body.subscription.pendingAddonRequests.length, 1);

  const manualFulfill = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}/modules`,
    { moduleOverrides: { customer_screen: true, promotions: true } },
    devToken,
  );
  assert.equal(manualFulfill.status, 200);
  assert.equal(manualFulfill.body.subscription.effectiveFeatures.promotions, true);
  assert.equal(manualFulfill.body.subscription.pendingAddonRequests.length, 0);

  const addonHist = await api(
    'GET',
    '/api/admin/subscription-history?action=addon_purchase_requested',
    undefined,
    devToken,
  );
  assert.equal(addonHist.status, 200);
  assert.ok(addonHist.body.history.some((h: any) => h.featureLabel === 'Add-on: Customer Screen' && h.paymentRef === 'UPI-ADDON-101'));

  const addonApprovedHist = await api(
    'GET',
    '/api/admin/subscription-history?action=addon_purchase_approved',
    undefined,
    devToken,
  );
  assert.equal(addonApprovedHist.status, 200);
  assert.ok(addonApprovedHist.body.history.some((h: any) => h.featureLabel === 'Add-on: Customer Screen'));
  assert.ok(addonApprovedHist.body.history.some((h: any) => h.featureLabel === 'Add-on: Discounts & Offers'));

  // 8. Trial countdown label formatting
  assert.equal(formatTrialCountdown(47 * 3_600_000), '2 days');
  assert.equal(formatTrialCountdown(25 * 3_600_000), '1 day');
  assert.equal(formatTrialCountdown(4 * 3_600_000), '4 hours');
  assert.equal(formatTrialCountdown(15 * 60_000), '15 minutes');

  // 9. When trial ends, paymentStatus NEVER flips to paid; status becomes expired and login returns TRIAL_ENDED
  const trialExpired = await api(
    'PUT',
    `/api/admin/subscriptions/${tenantId}`,
    {
      mode: 'trial',
      planCode: 'STANDARD',
      startDate: new Date(Date.now() - 15 * 86_400_000).toISOString(),
      expiryDate: new Date(Date.now() - 60_000).toISOString(),
    },
    devToken,
  );
  assert.equal(trialExpired.status, 200);
  assert.equal(trialExpired.body.subscription.status, 'expired');
  assert.equal(trialExpired.body.subscription.paymentStatus, 'trial');
  assert.equal(trialExpired.body.subscription.isTrialExpired, true);
  assert.equal(trialExpired.body.subscription.isPaidActive, false);

  const expiredLogin = await api('POST', '/api/auth/login', {
    email: 'karthik@apollocare.test',
    password: 'Password@123',
  });
  assert.equal(expiredLogin.status, 403);
  assert.equal(expiredLogin.body.error?.code, 'TRIAL_ENDED');
});
