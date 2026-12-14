import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test, { after, before } from 'node:test';
import { makeAuthenticator } from '../src/auth.ts';
import { connectDb, type DB } from '../src/db/index.ts';
import { createHandler, Router } from '../src/http.ts';
import { registerPlatformBilling } from '../src/routes/platformBilling.ts';
import { hashPassword, passwordStamp, signToken } from '../src/security.ts';
import { ensureTenantSubscriptionRow, getTenantSubscription, invalidateSubscriptionCache, listAllCustomerSubscriptions, rechargeFeatureAddonByAdmin, updatePlan } from '../src/services/subscriptionService.ts';

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-long-enough-32-chars-at-least';
const TEST_KEY_ID = 'rzp_test_atriowings_suite';
const TEST_KEY_SECRET = 'rzp_test_secret_atriowings_0123456789';
const TEST_WH_SECRET = 'rzp_wh_secret_atriowings_0123456789';

const SUFFIX = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
const TENANT_A = `t_rzp_a_${SUFFIX}`;
const TENANT_B = `t_rzp_b_${SUFFIX}`;
const BRANCH_A = `b_rzp_a_${SUFFIX}`;
const BRANCH_B = `b_rzp_b_${SUFFIX}`;

let db: DB;
let server: http.Server;
let base = '';

let ownerAToken = '';
let managerAToken = '';
let cashierAToken = '';
let ownerBToken = '';

let orderSeq = 0;
let planSeq = 0;
let subSeq = 0;
let failProvisioningFlag = false;
let mockedRemotePayments: Array<{ id: string; status: string; amount?: number; error_description?: string }> = [];

function signRzpPayment(orderId: string, paymentId: string, secret = TEST_KEY_SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function signRzpSubscription(paymentId: string, subscriptionId: string, secret = TEST_KEY_SECRET): string {
  return crypto.createHmac('sha256', secret).update(`${paymentId}|${subscriptionId}`).digest('hex');
}

function signRzpWebhook(raw: string, secret = TEST_WH_SECRET): string {
  return crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');
}

async function reqJson(
  method: string,
  path: string,
  opts: { token?: string; body?: any; rawBody?: string; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = { ...(opts.headers || {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let payload: string | undefined;
  if (opts.rawBody !== undefined) {
    payload = opts.rawBody;
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  } else if (opts.body !== undefined) {
    payload = JSON.stringify(opts.body);
    if (!headers['content-type']) headers['content-type'] = 'application/json';
  }

  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    ...(payload !== undefined ? { body: payload } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, body: json, text };
}

before(async () => {
  process.env.PLATFORM_RAZORPAY_KEY_ID = TEST_KEY_ID;
  process.env.PLATFORM_RAZORPAY_KEY_SECRET = TEST_KEY_SECRET;
  process.env.PLATFORM_RAZORPAY_WEBHOOK_SECRET = TEST_WH_SECRET;

  db = await connectDb();

  await db.exec(
    `INSERT INTO tenants (id, name, shop_name, owner_name, email, owner_email, business_type, invoice_prefix, state_code, subscription_plan, subscription_status, payment_status, provisioning_status)
     VALUES (?, 'Razorpay Pharmacy A', 'Razorpay Pharmacy A', 'Dr. Priya', ?, ?, 'pharmacy', 'RPA', '33', 'STANDARD', 'pending_payment', 'pending', 'pending'),
            (?, 'Razorpay Pharmacy B', 'Razorpay Pharmacy B', 'Dr. Arjun', ?, ?, 'pharmacy', 'RPB', '33', 'STANDARD', 'pending_payment', 'pending', 'pending')`,
    [
      TENANT_A,
      `owner_a_${SUFFIX}@test.com`,
      `owner_a_${SUFFIX}@test.com`,
      TENANT_B,
      `owner_b_${SUFFIX}@test.com`,
      `owner_b_${SUFFIX}@test.com`,
    ],
  );

  await db.exec(
    `INSERT INTO branches (id, tenant_id, code, name, active)
     VALUES (?, ?, 'MAIN', 'Main A', true), (?, ?, 'MAIN', 'Main B', true)`,
    [BRANCH_A, TENANT_A, BRANCH_B, TENANT_B],
  );

  const pwd = hashPassword('Pass123!');
  const stamp = passwordStamp(pwd);

  const ownerAId = `u_own_a_${SUFFIX}`;
  const mgrAId = `u_mgr_a_${SUFFIX}`;
  const cshAId = `u_csh_a_${SUFFIX}`;
  const ownerBId = `u_own_b_${SUFFIX}`;

  await db.exec(
    `INSERT INTO users (id, tenant_id, branch_id, name, email, password_hash, role, active)
     VALUES (?, ?, ?, 'Owner A', ?, ?, 'owner', true),
            (?, ?, ?, 'Manager A', ?, ?, 'manager', true),
            (?, ?, ?, 'Cashier A', ?, ?, 'cashier', true),
            (?, ?, ?, 'Owner B', ?, ?, 'owner', true)`,
    [
      ownerAId, TENANT_A, BRANCH_A, `own_a_${SUFFIX}@test.com`, pwd,
      mgrAId, TENANT_A, BRANCH_A, `mgr_a_${SUFFIX}@test.com`, pwd,
      cshAId, TENANT_A, BRANCH_A, `csh_a_${SUFFIX}@test.com`, pwd,
      ownerBId, TENANT_B, BRANCH_B, `own_b_${SUFFIX}@test.com`, pwd,
    ],
  );

  await db.tx(async (q) => {
    await ensureTenantSubscriptionRow(q, TENANT_A, { defaultPlanCode: 'STANDARD', status: 'pending_payment', paymentStatus: 'pending' });
    await ensureTenantSubscriptionRow(q, TENANT_B, { defaultPlanCode: 'STANDARD', status: 'pending_payment', paymentStatus: 'pending' });
  });

  ownerAToken = signToken({ sub: ownerAId, tid: TENANT_A, role: 'owner', ph: stamp, branchId: BRANCH_A }, JWT_SECRET, 3600);
  managerAToken = signToken({ sub: mgrAId, tid: TENANT_A, role: 'manager', ph: stamp, branchId: BRANCH_A }, JWT_SECRET, 3600);
  cashierAToken = signToken({ sub: cshAId, tid: TENANT_A, role: 'cashier', ph: stamp, branchId: BRANCH_A }, JWT_SECRET, 3600);
  ownerBToken = signToken({ sub: ownerBId, tid: TENANT_B, role: 'owner', ph: stamp, branchId: BRANCH_B }, JWT_SECRET, 3600);

  const r = new Router();
  registerPlatformBilling(r, {
    provisioningTimeoutMs: 250,
    razorpay: {
      createOrder: async ({ amountMinor, currency, receipt }) => {
        orderSeq++;
        return { id: `order_rzp_${SUFFIX}_${orderSeq}`, amount: amountMinor, currency, receipt, status: 'created' };
      },
      fetchOrderPayments: async () => mockedRemotePayments,
      createPlan: async () => {
        planSeq++;
        return { id: `plan_rzp_${SUFFIX}_${planSeq}` };
      },
      createSubscription: async () => {
        subSeq++;
        return { id: `sub_rzp_${SUFFIX}_${subSeq}`, status: 'created', short_url: `https://rzp.io/i/${subSeq}` };
      },
      cancelSubscription: async ({ gatewaySubscriptionId }) => ({
        id: gatewaySubscriptionId,
        status: 'cancelled',
      }),
    },
    provisioner: async () => {
      if (failProvisioningFlag) {
        throw new Error('Simulated Neon provisioning timeout');
      }
    },
  });

  const handler = createHandler({
    db,
    masterDb: db,
    resolveTenantDb: async () => db,
    router: r,
    authenticate: makeAuthenticator(JWT_SECRET),
    log: false,
  });

  server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  if (db) {
    await db.exec('DELETE FROM platform_payment_webhook_events WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM platform_autopay_subscriptions WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec("DELETE FROM platform_razorpay_plans WHERE razorpay_plan_id LIKE 'plan_rzp_%'").catch(() => {});
    await db.exec('DELETE FROM platform_payment_orders WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM subscription_addon_requests WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM subscription_history WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM customer_subscriptions WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM users WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM branches WHERE tenant_id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.exec('DELETE FROM tenants WHERE id IN (?, ?)', [TENANT_A, TENANT_B]).catch(() => {});
    await db.close();
  }
});

test('1. Public plans endpoint works without auth; create-order rejects 401 and non-owner staff 403', async () => {
  const pub = await reqJson('GET', '/api/plans/public');
  assert.equal(pub.status, 200);
  assert.equal(pub.body.success, true);
  assert.ok(Array.isArray(pub.body.plans) && pub.body.plans.length >= 3);

  const unauth = await reqJson('POST', '/api/billing/subscription/create-order', {
    body: { planCode: 'PRO', billingCycle: 'monthly' },
  });
  assert.equal(unauth.status, 401);

  for (const tok of [managerAToken, cashierAToken]) {
    const r = await reqJson('POST', '/api/billing/subscription/create-order', {
      token: tok,
      body: { planCode: 'PRO', billingCycle: 'monthly' },
    });
    assert.equal(r.status, 403);
  }

  const crossTenant = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerBToken,
    body: { tenantId: TENANT_A, planCode: 'PRO', billingCycle: 'monthly' },
  });
  assert.equal(crossTenant.status, 403);
});

test('2. Server-side amount lookup differentiates 3-store vs 5-store PRO, ignores tampered amount & rejects invalid signature', async () => {
  const pubPlansRes = await reqJson('GET', '/api/plans/public');
  const proPlan = (pubPlansRes.body.plans || []).find((p: any) => p.code === 'PRO');
  assert.ok(proPlan, 'Expected PRO plan');
  const expectedThreeMinor = Number(proPlan.monthlyPriceMinor);
  const expectedFiveMinor = Number(proPlan.proFiveMonthlyPriceMinor ?? proPlan.monthlyPriceMinor);

  const threeStoreOrder = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerAToken,
    body: { planCode: 'PRO', proStoreOption: 3, billingCycle: 'monthly', amountMinor: 100 },
  });
  assert.equal(threeStoreOrder.status, 200);
  assert.equal(threeStoreOrder.body.amountMinor, expectedThreeMinor);
  assert.notEqual(threeStoreOrder.body.amountMinor, 100);
  assert.equal(threeStoreOrder.body.proStoreOption, 3);

  const orderRes = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerAToken,
    body: { planCode: 'PRO', proStoreOption: 5, billingCycle: 'monthly', amountMinor: 100 },
  });
  assert.equal(orderRes.status, 200);
  assert.equal(orderRes.body.amountMinor, expectedFiveMinor);
  assert.notEqual(orderRes.body.amountMinor, 100);
  assert.equal(orderRes.body.proStoreOption, 5);
  assert.ok(orderRes.body.gatewayOrderId);

  const badSig = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerAToken,
    body: {
      razorpay_order_id: orderRes.body.gatewayOrderId,
      razorpay_payment_id: 'pay_forged_1',
      razorpay_signature: '0'.repeat(64),
    },
  });
  assert.equal(badSig.status, 400);
  assert.equal(badSig.body.error?.code, 'INVALID_PAYMENT_SIGNATURE');

  const verifyOk = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerAToken,
    body: {
      razorpay_order_id: orderRes.body.gatewayOrderId,
      razorpay_payment_id: `pay_ok_${SUFFIX}_1`,
      razorpay_signature: signRzpPayment(orderRes.body.gatewayOrderId, `pay_ok_${SUFFIX}_1`),
    },
  });
  assert.equal(verifyOk.status, 200);
  assert.equal(verifyOk.body.paymentVerified, true);
  assert.equal(verifyOk.body.provisioningStatus, 'active');
  assert.equal(verifyOk.body.subscription.planCode, 'PRO');
  assert.equal(verifyOk.body.subscription.proStoreOption, 5);
  assert.equal(verifyOk.body.subscription.status, 'active');
  assert.equal(verifyOk.body.subscription.paymentStatus, 'paid');
});

test('3. Concurrent verify-payment & payment.captured webhook execute idempotently with 1 history row', async () => {
  const createRes = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerAToken,
    body: { planCode: 'PRO', proStoreOption: 5, billingCycle: 'monthly' },
  });
  assert.equal(createRes.status, 200);
  const gwOrderId = createRes.body.gatewayOrderId;
  const gwPayId = `pay_conc_${SUFFIX}`;

  const beforeSub = await db.one<any>('SELECT start_date, expiry_date FROM customer_subscriptions WHERE tenant_id = ?', [TENANT_A]);
  const beforeHistory = await db.one<any>('SELECT COUNT(*)::int AS c FROM subscription_history WHERE tenant_id = ?', [TENANT_A]);

  const rawWebhook = JSON.stringify({
    event: 'payment.captured',
    payload: { payment: { entity: { id: gwPayId, order_id: gwOrderId, amount: createRes.body.amountMinor, status: 'captured' } } },
  });

  const [vRes, wRes] = await Promise.all([
    reqJson('POST', '/api/billing/subscription/verify-payment', {
      token: ownerAToken,
      body: {
        razorpay_order_id: gwOrderId,
        razorpay_payment_id: gwPayId,
        razorpay_signature: signRzpPayment(gwOrderId, gwPayId),
      },
    }),
    reqJson('POST', '/api/webhooks/platform/razorpay', {
      rawBody: rawWebhook,
      headers: {
        'x-razorpay-signature': signRzpWebhook(rawWebhook),
        'x-razorpay-event-id': `evt_conc_${SUFFIX}`,
      },
    }),
  ]);

  assert.equal(vRes.status, 200);
  assert.equal(wRes.status, 200);

  // One processed, one alreadyProcessed
  const alreadyFlags = [Boolean(vRes.body.alreadyProcessed), Boolean(wRes.body.alreadyProcessed)];
  assert.deepEqual(alreadyFlags.sort(), [false, true]);

  const afterSub = await db.one<any>('SELECT start_date, expiry_date FROM customer_subscriptions WHERE tenant_id = ?', [TENANT_A]);
  const afterHistory = await db.one<any>('SELECT COUNT(*)::int AS c FROM subscription_history WHERE tenant_id = ?', [TENANT_A]);

  // Early same-plan renewal preserved start_date and extended expiry_date by +30d once (not +60d)
  assert.equal(new Date(afterSub.startDate ?? afterSub.start_date).toISOString(), new Date(beforeSub.startDate ?? beforeSub.start_date).toISOString());
  const deltaDays = Math.round((new Date(afterSub.expiryDate ?? afterSub.expiry_date).getTime() - new Date(beforeSub.expiryDate ?? beforeSub.expiry_date).getTime()) / 86_400_000);
  assert.equal(deltaDays, 30);
  assert.equal(afterHistory.c - beforeHistory.c, 1);

  // Replaying same webhook event_id is deduplicated
  const replay = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: rawWebhook,
    headers: {
      'x-razorpay-signature': signRzpWebhook(rawWebhook),
      'x-razorpay-event-id': `evt_conc_${SUFFIX}`,
    },
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.deduplicated, true);
});

test('4. Add-on purchase unlocks feature without changing base plan or expiry date', async () => {
  // Switch tenant A back to STANDARD first cleanly via verify-payment or direct SQL, then buy an add-on locked on STANDARD
  await db.exec(
    `UPDATE customer_subscriptions SET plan_id = 'plan_standard', module_overrides = '{}'::jsonb WHERE tenant_id = ?`,
    [TENANT_A],
  );
  await db.exec(`UPDATE tenants SET subscription_plan = 'STANDARD', plan = 'standard' WHERE id = ?`, [TENANT_A]);
  invalidateSubscriptionCache(TENANT_A);

  const beforeSub = await db.one<any>('SELECT plan_id, start_date, expiry_date FROM customer_subscriptions WHERE tenant_id = ?', [TENANT_A]);
  const pubPlansRes = await reqJson('GET', '/api/plans/public');
  const stdPlan = (pubPlansRes.body.plans || []).find((p: any) => p.code === 'STANDARD');
  const lockedFeature =
    ['advanced_analytics', 'multi_branch', 'wholesale_billing', 'loyalty_management', 'gst_filing'].find(
      (k) => !stdPlan?.features?.[k],
    ) || 'advanced_analytics';

  const addonOrder = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerAToken,
    body: { billingCycle: 'monthly', featureKey: lockedFeature },
  });
  assert.equal(addonOrder.status, 200);
  assert.equal(addonOrder.body.orderType, 'addon');
  assert.equal(addonOrder.body.featureKey, lockedFeature);
  assert.ok(addonOrder.body.amountMinor > 0);

  const payId = `pay_addon_${SUFFIX}`;
  const verifyAddon = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerAToken,
    body: {
      razorpay_order_id: addonOrder.body.gatewayOrderId,
      razorpay_payment_id: payId,
      razorpay_signature: signRzpPayment(addonOrder.body.gatewayOrderId, payId),
    },
  });
  assert.equal(verifyAddon.status, 200);
  assert.equal(verifyAddon.body.subscription.effectiveFeatures[lockedFeature], true);
  assert.equal(verifyAddon.body.subscription.moduleOverrides[lockedFeature], undefined);
  assert.equal(verifyAddon.body.subscription.planCode, 'STANDARD');
  const recordedAddon = (verifyAddon.body.subscription.addonRequests || []).find(
    (r: any) => r.featureKey === lockedFeature && r.status === 'approved',
  );
  assert.ok(recordedAddon, 'Expected Razorpay add-on purchase to be recorded in addonRequests for Developer tracking');
  assert.equal(recordedAddon.paymentRef, payId);
  assert.ok(recordedAddon.startDate && recordedAddon.expiryDate);
  const addonDays = Math.round((new Date(recordedAddon.expiryDate).getTime() - new Date(recordedAddon.startDate).getTime()) / 86_400_000);
  assert.equal(addonDays, 30);
  assert.equal(recordedAddon.isExpired, false);

  // Also verify Developer portal listAllCustomerSubscriptions includes paid/approved add-ons (not only pending)
  const devSubs = await listAllCustomerSubscriptions(db);
  const devTenantA = devSubs.find((s) => s.tenantId === TENANT_A);
  assert.ok(devTenantA?.addonRequests?.some((r) => r.featureKey === lockedFeature && r.status === 'approved'));

  const afterSub = await db.one<any>('SELECT plan_id, start_date, expiry_date FROM customer_subscriptions WHERE tenant_id = ?', [TENANT_A]);
  assert.equal(afterSub.planId ?? afterSub.plan_id, beforeSub.planId ?? beforeSub.plan_id);
  assert.equal(new Date(afterSub.startDate ?? afterSub.start_date).toISOString(), new Date(beforeSub.startDate ?? beforeSub.start_date).toISOString());
  assert.equal(new Date(afterSub.expiryDate ?? afterSub.expiry_date).toISOString(), new Date(beforeSub.expiryDate ?? beforeSub.expiry_date).toISOString());
});

test('5. Provisioning failure leaves payment paid & retry-provisioning recovers without recharging; pending user gets 403', async () => {
  // Unpaid Tenant B cannot retry provisioning
  const retryUnpaid = await reqJson('POST', '/api/billing/subscription/retry-provisioning', {
    token: ownerBToken,
  });
  assert.equal(retryUnpaid.status, 403);

  // Tenant B pays while provisioner fails
  failProvisioningFlag = true;
  const plansForB = await reqJson('GET', '/api/plans/public');
  const stdPlan = (plansForB.body.plans || []).find((p: any) => p.code === 'STANDARD');
  assert.ok(stdPlan && Number(stdPlan.yearlyPriceMinor) > 0, 'Expected STANDARD plan yearlyPriceMinor');
  const orderB = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerBToken,
    body: { planCode: 'STANDARD', billingCycle: 'yearly' },
  });
  assert.equal(orderB.status, 200);
  assert.equal(orderB.body.amountMinor, stdPlan.yearlyPriceMinor);

  const payB = `pay_prov_fail_${SUFFIX}`;
  const verifyB = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerBToken,
    body: {
      razorpay_order_id: orderB.body.gatewayOrderId,
      razorpay_payment_id: payB,
      razorpay_signature: signRzpPayment(orderB.body.gatewayOrderId, payB),
    },
  });
  assert.equal(verifyB.status, 200);
  assert.equal(verifyB.body.paymentVerified, true);
  assert.equal(verifyB.body.provisioningStatus, 'failed');
  assert.equal(verifyB.body.subscription.paymentStatus, 'paid');

  // Recover via retry-provisioning once provisioner is healthy
  failProvisioningFlag = false;
  const retryPaid = await reqJson('POST', '/api/billing/subscription/retry-provisioning', {
    token: ownerBToken,
  });
  assert.equal(retryPaid.status, 200);
  assert.equal(retryPaid.body.provisioningStatus, 'active');
  assert.equal(retryPaid.body.subscription.paymentStatus, 'paid');
});

test('6. Order status endpoint reconciles captured payment & webhook rejects bad signature/logs failed/refund', async () => {
  // Status reconciliation on created order when gateway has captured payment
  const orderC = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerBToken,
    body: { planCode: 'PREMIUM', billingCycle: 'monthly' },
  });
  assert.equal(orderC.status, 200);
  mockedRemotePayments = [{ id: `pay_reconcile_${SUFFIX}`, status: 'captured', amount: orderC.body.amountMinor }];

  const statusRes = await reqJson('GET', `/api/billing/subscription/order/${orderC.body.orderId}`, {
    token: ownerBToken,
  });
  mockedRemotePayments = [];
  assert.equal(statusRes.status, 200);
  assert.equal(statusRes.body.paymentVerified, true);
  assert.equal(statusRes.body.reconciled, true);
  assert.equal(statusRes.body.subscription.planCode, 'PREMIUM');

  // Invalid webhook signature -> 401
  const badWh = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: '{"event":"payment.captured"}',
    headers: { 'x-razorpay-signature': '0'.repeat(64) },
  });
  assert.equal(badWh.status, 401);

  // payment.failed records failure reason without activating pending order
  const orderFail = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerAToken,
    body: { planCode: 'PREMIUM', billingCycle: 'monthly' },
  });
  const failPayload = JSON.stringify({
    event: 'payment.failed',
    payload: {
      payment: {
        entity: {
          id: `pay_fail_${SUFFIX}`,
          order_id: orderFail.body.gatewayOrderId,
          error_description: 'Insufficient funds',
        },
      },
    },
  });
  const failWh = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: failPayload,
    headers: {
      'x-razorpay-signature': signRzpWebhook(failPayload),
      'x-razorpay-event-id': `evt_fail_${SUFFIX}`,
    },
  });
  assert.equal(failWh.status, 200);
  const failedRow = await db.one<any>('SELECT status, failure_reason FROM platform_payment_orders WHERE id = ?', [orderFail.body.orderId]);
  assert.equal(failedRow.status, 'failed');
  assert.equal(failedRow.failureReason ?? failedRow.failure_reason, 'Insufficient funds');

  // refund.processed logs refund_recorded without deleting tenant
  const refundPayload = JSON.stringify({
    event: 'refund.processed',
    payload: {
      refund: {
        entity: {
          id: `rfnd_${SUFFIX}`,
          payment_id: `pay_reconcile_${SUFFIX}`,
          amount: 499900,
        },
      },
      payment: {
        entity: {
          id: `pay_reconcile_${SUFFIX}`,
          order_id: orderC.body.gatewayOrderId,
        },
      },
    },
  });
  const refundWh = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: refundPayload,
    headers: {
      'x-razorpay-signature': signRzpWebhook(refundPayload),
      'x-razorpay-event-id': `evt_rfnd_${SUFFIX}`,
    },
  });
  assert.equal(refundWh.status, 200);
  assert.equal(refundWh.body.refundRecorded, true);
  const refundHist = await db.one<any>(
    `SELECT action, payment_status FROM subscription_history WHERE tenant_id = ? AND action = 'refund_recorded' LIMIT 1`,
    [TENANT_B],
  );
  assert.equal(refundHist.action, 'refund_recorded');
  assert.equal(refundHist.paymentStatus ?? refundHist.payment_status, 'refunded');
});

test('7. Developer updatePlan edits PRO 5-store pricing dynamically and create-order picks it up', async () => {
  const before = await db.one<any>(
    `SELECT monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor
     FROM subscription_plans WHERE upper(code) = 'PRO' LIMIT 1`,
  );
  try {
    const updated = await updatePlan(db, {} as any, 'PRO', {
      proFiveMonthlyPriceMinor: 399900,
      proFiveYearlyPriceMinor: 3999000,
    });
    assert.equal(updated.proFiveMonthlyPriceMinor, 399900);
    assert.equal(updated.proFiveYearlyPriceMinor, 3999000);

    const fiveMonthly = await reqJson('POST', '/api/billing/subscription/create-order', {
      token: ownerAToken,
      body: { planCode: 'PRO', proStoreOption: 5, billingCycle: 'monthly' },
    });
    assert.equal(fiveMonthly.status, 200);
    assert.equal(fiveMonthly.body.amountMinor, 399900);

    const fiveYearly = await reqJson('POST', '/api/billing/subscription/create-order', {
      token: ownerAToken,
      body: { planCode: 'PRO', proStoreOption: 5, billingCycle: 'yearly' },
    });
    assert.equal(fiveYearly.status, 200);
    assert.equal(fiveYearly.body.amountMinor, 3999000);
  } finally {
    await updatePlan(db, {} as any, 'PRO', {
      monthlyPriceMinor: before?.monthlyPriceMinor ?? before?.monthly_price_minor ?? 249900,
      yearlyPriceMinor: before?.yearlyPriceMinor ?? before?.yearly_price_minor ?? 2499000,
      proFiveMonthlyPriceMinor: before?.proFiveMonthlyPriceMinor ?? before?.pro_five_monthly_price_minor ?? 349900,
      proFiveYearlyPriceMinor: before?.proFiveYearlyPriceMinor ?? before?.pro_five_yearly_price_minor ?? 3499000,
    });
  }
});

test('8. Add-on expires automatically when 1-month recharge ends & re-unlocks on recharge', async () => {
  await db.exec(
    `UPDATE customer_subscriptions SET plan_id = 'plan_standard', module_overrides = '{}'::jsonb WHERE tenant_id = ?`,
    [TENANT_A],
  );
  invalidateSubscriptionCache(TENANT_A);

  // Determine the add-on feature bought on TENANT_A during Test 4
  const preView = await getTenantSubscription(db, TENANT_A, { skipCache: true });
  const addonReq = (preView.addonRequests || []).find((r) => r.status === 'approved');
  assert.ok(addonReq, 'Expected prior approved add-on for TENANT_A');

  // Simulate 1 month completed by setting expiry_date in the past
  await db.exec(
    `UPDATE subscription_addon_requests
     SET start_date = now() - INTERVAL '31 days',
         expiry_date = now() - INTERVAL '1 day'
     WHERE tenant_id = ? AND feature_key = ? AND status = 'approved'`,
    [TENANT_A, addonReq.featureKey],
  );
  invalidateSubscriptionCache(TENANT_A);

  const expiredView = await getTenantSubscription(db, TENANT_A, { skipCache: true });
  assert.equal(expiredView.effectiveFeatures[addonReq.featureKey], false);
  const expiredReq = (expiredView.addonRequests || []).find((r) => r.id === addonReq.id);
  assert.equal(expiredReq?.isExpired, true);

  // Recharge add-on via Developer rechargeFeatureAddonByAdmin (+30 days)
  const rechargedView = await rechargeFeatureAddonByAdmin(
    db,
    { user: { id: 'u_platform_developer', name: 'Developer' } } as any,
    TENANT_A,
    { featureKey: addonReq.featureKey, billingCycle: 'monthly' },
  );
  assert.equal(rechargedView.effectiveFeatures[addonReq.featureKey], true);
  const latestActive = (rechargedView.addonRequests || []).find(
    (r) => r.featureKey === addonReq.featureKey && r.status === 'approved' && !r.isExpired,
  );
  assert.ok(latestActive, 'Expected recharged active add-on entry');
  assert.ok((latestActive.remainingDays ?? 0) >= 29);
});

test('9. Developer Manage Add-on edits custom dates & expired status to lock/unlock immediately', async () => {
  const { rechargeFeatureAddonByAdmin, getTenantSubscription } = await import('../src/services/subscriptionService.js');

  const preView = await getTenantSubscription(db, TENANT_A, { skipCache: true });
  const targetAddon = (preView.addonRequests || []).find((r) => r.status === 'approved');
  assert.ok(targetAddon, 'Expected existing approved add-on request for TENANT_A');
  const existingId = targetAddon.id;
  const featureKey = targetAddon.featureKey as any;

  // 1. Mark record expired via custom date + paymentStatus = 'expired' -> locks feature immediately
  const pastStart = new Date(Date.now() - 40 * 86400 * 1000).toISOString();
  const pastExpiry = new Date(Date.now() - 1 * 86400 * 1000).toISOString();
  const expiredView = await rechargeFeatureAddonByAdmin(
    db,
    { user: { id: 'u_platform_developer', name: 'Developer' } } as any,
    TENANT_A,
    {
      requestId: existingId,
      featureKey,
      billingCycle: 'custom',
      startDate: pastStart,
      expiryDate: pastExpiry,
      paymentStatus: 'expired',
      notes: 'Test expiration via Manage Add-on',
    },
  );
  assert.equal(expiredView.effectiveFeatures[featureKey], false, 'Expired add-on should lock feature immediately');

  // 2. Reactivate same record with future custom expiryDate & paid status -> unlocks feature immediately
  const futureStart = new Date(Date.now() - 1 * 3600 * 1000).toISOString();
  const futureExpiry = new Date(Date.now() + 15 * 86400 * 1000).toISOString();
  const reactivatedView = await rechargeFeatureAddonByAdmin(
    db,
    { user: { id: 'u_platform_developer', name: 'Developer' } } as any,
    TENANT_A,
    {
      requestId: existingId,
      featureKey,
      billingCycle: 'custom',
      startDate: futureStart,
      expiryDate: futureExpiry,
      paymentStatus: 'paid',
      amountMinor: 19900,
      paymentRef: 'pay_manage_reactivate_001',
      notes: 'Test reactivation via Manage Add-on',
    },
  );
  assert.equal(reactivatedView.effectiveFeatures[featureKey], true, 'Reactivated add-on should unlock feature');
  const updatedReq = (reactivatedView.addonRequests || []).find((r) => r.id === existingId);
  assert.ok(updatedReq, 'Expected updated add-on record');
  assert.equal(updatedReq.billingCycle, 'custom');
  assert.equal(updatedReq.status, 'approved');
  assert.equal(updatedReq.paymentRef, 'pay_manage_reactivate_001');
  assert.ok((updatedReq.remainingDays ?? 0) >= 14);
});

test('10. Base Plan AutoPay activates subscription, auto-extends on webhook subscription.charged, and cancels cleanly', async () => {
  // 1. Create AutoPay subscription for TENANT_A PRO 5-Store monthly
  const apOrder = await reqJson('POST', '/api/billing/subscription/create-autopay', {
    token: ownerAToken,
    body: { planCode: 'PRO', proStoreOption: 5, billingCycle: 'monthly' },
  });
  assert.equal(apOrder.status, 200);
  assert.equal(apOrder.body.checkoutMode, 'subscription');
  assert.equal(apOrder.body.isAutopay, true);
  assert.ok(apOrder.body.gatewaySubscriptionId?.startsWith('sub_rzp_'));
  assert.ok(apOrder.body.razorpayPlanId?.startsWith('plan_rzp_'));

  const gwSubId = apOrder.body.gatewaySubscriptionId as string;
  const firstPayId = `pay_ap_plan_1_${SUFFIX}`;

  // 2. Forged signature rejected
  const badSig = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerAToken,
    body: {
      razorpay_subscription_id: gwSubId,
      razorpay_payment_id: firstPayId,
      razorpay_signature: '0'.repeat(64),
    },
  });
  assert.equal(badSig.status, 400);

  // 3. Valid subscription signature activates plan + AutoPay mandate
  const verifyRes = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerAToken,
    body: {
      razorpay_subscription_id: gwSubId,
      razorpay_payment_id: firstPayId,
      razorpay_signature: signRzpSubscription(firstPayId, gwSubId),
    },
  });
  assert.equal(verifyRes.status, 200);
  assert.equal(verifyRes.body.paymentVerified, true);
  assert.equal(verifyRes.body.subscription.planCode, 'PRO');
  const activeAp = (verifyRes.body.subscription.autopaySubscriptions || []).find(
    (ap: any) => ap.razorpaySubscriptionId === gwSubId,
  );
  assert.ok(activeAp, 'Expected active plan AutoPay mandate in subscription view');
  assert.equal(activeAp.status, 'active');
  assert.equal(activeAp.targetType, 'plan');
  assert.equal(activeAp.chargeCount, 1);

  // 4. Duplicate webhook for firstPayId is idempotent (no double extend)
  const expiryBefore = new Date(verifyRes.body.subscription.expiryDate).getTime();
  const dupWebhookRaw = JSON.stringify({
    event: 'subscription.charged',
    payload: {
      subscription: { entity: { id: gwSubId, status: 'active' } },
      payment: { entity: { id: firstPayId, amount: apOrder.body.amountMinor, status: 'captured' } },
    },
  });
  const dupWh = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: dupWebhookRaw,
    headers: {
      'x-razorpay-signature': signRzpWebhook(dupWebhookRaw),
      'x-razorpay-event-id': `evt_ap_dup_${SUFFIX}`,
    },
  });
  assert.equal(dupWh.status, 200);
  assert.equal(dupWh.body.alreadyProcessed, true);

  // 5. Next billing cycle webhook subscription.charged automatically extends expiry by +30 days
  const cycle2PayId = `pay_ap_plan_2_${SUFFIX}`;
  const cycle2Raw = JSON.stringify({
    event: 'subscription.charged',
    payload: {
      subscription: { entity: { id: gwSubId, status: 'active' } },
      payment: { entity: { id: cycle2PayId, amount: apOrder.body.amountMinor, status: 'captured' } },
    },
  });
  const cycle2Wh = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: cycle2Raw,
    headers: {
      'x-razorpay-signature': signRzpWebhook(cycle2Raw),
      'x-razorpay-event-id': `evt_ap_cyc2_${SUFFIX}`,
    },
  });
  assert.equal(cycle2Wh.status, 200);
  assert.equal(cycle2Wh.body.processed, true);
  assert.equal(cycle2Wh.body.targetType, 'plan');

  const afterRenew = await getTenantSubscription(db, TENANT_A, { skipCache: true });
  const deltaDays = Math.round((new Date(afterRenew.expiryDate).getTime() - expiryBefore) / 86_400_000);
  assert.equal(deltaDays, 30);
  const renewedAp = (afterRenew.autopaySubscriptions || []).find((ap) => ap.razorpaySubscriptionId === gwSubId);
  assert.equal(renewedAp?.chargeCount, 2);

  // 6. Owner cancels AutoPay at cycle end -> cancelAtCycleEnd = true, plan stays active
  const cancelRes = await reqJson('POST', '/api/billing/subscription/autopay/cancel', {
    token: ownerAToken,
    body: { autopayId: activeAp.id, cancelAtCycleEnd: true },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.cancelAtCycleEnd, true);
  const cancelledAp = (cancelRes.body.subscription.autopaySubscriptions || []).find(
    (ap: any) => ap.id === activeAp.id,
  );
  assert.equal(cancelledAp?.cancelAtCycleEnd, true);
  assert.equal(cancelRes.body.subscription.status, 'active');
});

test('11. Module Add-on AutoPay unlocks add-on, renews via webhook subscription.charged, and stops cleanly', async () => {
  // Set TENANT_B to active STANDARD plan so add-on purchase is eligible
  await db.exec(
    `UPDATE customer_subscriptions
     SET plan_id = 'plan_standard', status = 'active', payment_status = 'paid',
         start_date = now(), expiry_date = now() + INTERVAL '30 days'
     WHERE tenant_id = ?`,
    [TENANT_B],
  );
  await db.exec(
    `UPDATE tenants SET subscription_plan = 'STANDARD', subscription_status = 'active', payment_status = 'paid' WHERE id = ?`,
    [TENANT_B],
  );
  invalidateSubscriptionCache(TENANT_B);

  // 1. Subscribe add-on with AutoPay enabled
  const addonAp = await reqJson('POST', '/api/billing/subscription/create-order', {
    token: ownerBToken,
    body: { featureKey: 'wholesale_billing', billingCycle: 'monthly', autopay: true },
  });
  assert.equal(addonAp.status, 200);
  assert.equal(addonAp.body.orderType, 'addon');
  assert.equal(addonAp.body.checkoutMode, 'subscription');
  const gwSubId = addonAp.body.gatewaySubscriptionId as string;

  const pay1 = `pay_ap_addon_1_${SUFFIX}`;
  const verifyAddon = await reqJson('POST', '/api/billing/subscription/verify-payment', {
    token: ownerBToken,
    body: {
      razorpay_subscription_id: gwSubId,
      razorpay_payment_id: pay1,
      razorpay_signature: signRzpSubscription(pay1, gwSubId),
    },
  });
  assert.equal(verifyAddon.status, 200);
  assert.equal(verifyAddon.body.subscription.effectiveFeatures.wholesale_billing, true);
  const addonMandate = (verifyAddon.body.subscription.autopaySubscriptions || []).find(
    (ap: any) => ap.razorpaySubscriptionId === gwSubId,
  );
  assert.ok(addonMandate);
  assert.equal(addonMandate.targetType, 'addon');
  assert.equal(addonMandate.featureKey, 'wholesale_billing');

  // 2. Recurring webhook charge stacks +30 days onto active add-on expiry
  const reqBefore = (verifyAddon.body.subscription.addonRequests || []).find(
    (r: any) => r.featureKey === 'wholesale_billing' && r.status === 'approved',
  );
  const expBefore = new Date(reqBefore.expiryDate).getTime();

  const pay2 = `pay_ap_addon_2_${SUFFIX}`;
  const whRaw = JSON.stringify({
    event: 'subscription.charged',
    payload: {
      subscription: { entity: { id: gwSubId, status: 'active' } },
      payment: { entity: { id: pay2, amount: addonAp.body.amountMinor, status: 'captured' } },
    },
  });
  const whRes = await reqJson('POST', '/api/webhooks/platform/razorpay', {
    rawBody: whRaw,
    headers: {
      'x-razorpay-signature': signRzpWebhook(whRaw),
      'x-razorpay-event-id': `evt_ap_addon_2_${SUFFIX}`,
    },
  });
  assert.equal(whRes.status, 200);
  assert.equal(whRes.body.targetType, 'addon');

  const afterAddonRenew = await getTenantSubscription(db, TENANT_B, { skipCache: true });
  const latestReq = (afterAddonRenew.addonRequests || [])
    .filter((r) => r.featureKey === 'wholesale_billing' && r.status === 'approved')
    .sort((a, b) => new Date(b.expiryDate || 0).getTime() - new Date(a.expiryDate || 0).getTime())[0];
  assert.ok(latestReq);
  const deltaAddonDays = Math.round((new Date(latestReq.expiryDate!).getTime() - expBefore) / 86_400_000);
  assert.equal(deltaAddonDays, 30);

  // 3. Cancel add-on AutoPay
  const stopAddon = await reqJson('POST', '/api/billing/subscription/autopay/cancel', {
    token: ownerBToken,
    body: { autopayId: addonMandate.id, cancelAtCycleEnd: true },
  });
  assert.equal(stopAddon.status, 200);
  const stoppedAp = (stopAddon.body.subscription.autopaySubscriptions || []).find(
    (ap: any) => ap.id === addonMandate.id,
  );
  assert.equal(stoppedAp?.cancelAtCycleEnd, true);
  assert.equal(stopAddon.body.subscription.effectiveFeatures.wholesale_billing, true);
});
