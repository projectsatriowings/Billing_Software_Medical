import assert from 'node:assert/strict';
import test from 'node:test';
import { RazorpayCheckoutController } from '../../client/src/services/razorpayCheckout.ts';
import type { CustomerSubscriptionView } from '../../shared/plans.ts';

function fakeSub(overrides: Partial<CustomerSubscriptionView> = {}): CustomerSubscriptionView {
  return {
    id: 'sub_1',
    tenantId: 't_test',
    shopName: 'Test Pharmacy',
    ownerName: 'Owner',
    email: 'owner@test.com',
    phone: '9876543210',
    businessType: 'pharmacy',
    planId: 'plan_pro',
    planCode: 'PRO',
    planName: 'Pro',
    billingCycle: 'monthly',
    startDate: new Date().toISOString(),
    expiryDate: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    remainingDays: 30,
    status: 'active',
    paymentStatus: 'paid',
    provisioningStatus: 'active',
    isExpired: false,
    isTrialExpired: false,
    isPaidActive: true,
    moduleOverrides: {},
    effectiveFeatures: {},
    limitOverrides: {},
    effectiveLimits: { maxBranches: 3, maxCounters: 10, maxManagers: 5, maxCashiers: 20, maxProducts: 25000 },
    addonPrices: {},
    addonPriceOverrides: {},
    addonRequests: [],
    pendingAddonRequests: [],
    unlockedCount: 23,
    totalFeaturesCount: 23,
    ...overrides,
  };
}

test('RazorpayCheckoutController — prevents double-click duplicate order creation & modals', async () => {
  let orderCalls = 0;
  let openCalls = 0;
  let releaseOrder!: () => void;

  const ctrl = new RazorpayCheckoutController({
    createOrder: () =>
      new Promise((resolve) => {
        orderCalls++;
        releaseOrder = () =>
          resolve({
            success: true,
            orderId: 'pord_1',
            gatewayOrderId: 'order_rzp_1',
            gateway: 'razorpay',
            keyId: 'rzp_test_key',
            amountMinor: 249900,
            currency: 'INR',
            orderType: 'plan',
            planCode: 'PRO',
            planName: 'Pro',
            billingCycle: 'monthly',
          });
      }),
    loadSdk: async () =>
      class MockRzp {
        on() {}
        open() {
          openCalls++;
        }
      },
  });

  const p1 = ctrl.startCheckout({ orderRequest: { planCode: 'PRO', billingCycle: 'monthly' } });
  const p2 = ctrl.startCheckout({ orderRequest: { planCode: 'PRO', billingCycle: 'monthly' } });
  releaseOrder();
  await Promise.all([p1, p2]);

  assert.equal(orderCalls, 1);
  assert.equal(openCalls, 1);
  assert.equal(ctrl.getState().status, 'checkout_open');
  ctrl.destroy();
});

test('RazorpayCheckoutController — handler within 350ms grace window after ondismiss wins cleanly', async () => {
  let capturedOpts: any = null;
  let successCalled = false;
  let cancelCalled = false;

  const ctrl = new RazorpayCheckoutController({
    dismissGraceMs: 60,
    createOrder: async () => ({
      success: true,
      orderId: 'pord_race',
      gatewayOrderId: 'order_rzp_race',
      gateway: 'razorpay',
      keyId: 'rzp_test_key',
      amountMinor: 99900,
      currency: 'INR',
      orderType: 'plan',
      planCode: 'STANDARD',
      planName: 'Standard',
      billingCycle: 'monthly',
    }),
    verifyPayment: async () => ({
      success: true,
      paymentVerified: true,
      provisioningStatus: 'active',
      subscription: fakeSub({ planCode: 'STANDARD' }),
    }),
    loadSdk: async () =>
      class MockRzp {
        constructor(opts: any) {
          capturedOpts = opts;
        }
        on() {}
        open() {
          capturedOpts.modal.ondismiss();
          setTimeout(() => {
            void capturedOpts.handler({
              razorpay_order_id: 'order_rzp_race',
              razorpay_payment_id: 'pay_rzp_race',
              razorpay_signature: 'sig_ok',
            });
          }, 15);
        }
      },
  });

  await ctrl.startCheckout({
    orderRequest: { planCode: 'STANDARD', billingCycle: 'monthly' },
    onSuccess: () => {
      successCalled = true;
    },
    onCancel: () => {
      cancelCalled = true;
    },
  });

  await new Promise((r) => setTimeout(r, 120));
  assert.equal(successCalled, true);
  assert.equal(cancelCalled, false);
  assert.equal(ctrl.getState().status, 'payment_success');
  ctrl.destroy();
});

test('RazorpayCheckoutController — cancel resets error cleanly on retry & polling resolves provisioning_pending', async () => {
  let capturedOpts: any = null;
  let pollCount = 0;

  const ctrl = new RazorpayCheckoutController({
    dismissGraceMs: 10,
    pollIntervalMs: 15,
    createOrder: async () => ({
      success: true,
      orderId: 'pord_poll',
      gatewayOrderId: 'order_rzp_poll',
      gateway: 'razorpay',
      keyId: 'rzp_test_key',
      amountMinor: 249900,
      currency: 'INR',
      orderType: 'plan',
      planCode: 'PRO',
      planName: 'Pro',
      billingCycle: 'monthly',
    }),
    verifyPayment: async () => ({
      success: true,
      paymentVerified: true,
      provisioningStatus: 'provisioning',
      subscription: fakeSub({ provisioningStatus: 'provisioning' }),
    }),
    getOrderStatus: async () => {
      pollCount++;
      if (pollCount === 1) {
        return {
          success: true,
          orderId: 'pord_poll',
          gatewayOrderId: 'order_rzp_poll',
          status: 'created',
          amountMinor: 249900,
          currency: 'INR',
          paymentVerified: false,
          provisioningStatus: 'pending',
          subscription: fakeSub(),
        };
      }
      if (pollCount < 3) {
        return {
          success: true,
          orderId: 'pord_poll',
          gatewayOrderId: 'order_rzp_poll',
          status: 'paid',
          amountMinor: 249900,
          currency: 'INR',
          paymentVerified: true,
          provisioningStatus: 'provisioning',
          subscription: fakeSub({ provisioningStatus: 'provisioning' }),
        };
      }
      return {
        success: true,
        orderId: 'pord_poll',
        gatewayOrderId: 'order_rzp_poll',
        status: 'paid',
        amountMinor: 249900,
        currency: 'INR',
        paymentVerified: true,
        provisioningStatus: 'active',
        subscription: fakeSub({ provisioningStatus: 'active' }),
      };
    },
    loadSdk: async () =>
      class MockRzp {
        constructor(opts: any) {
          capturedOpts = opts;
        }
        on() {}
        open() {
          if (pollCount === 0) {
            capturedOpts.modal.ondismiss();
          } else {
            void capturedOpts.handler({
              razorpay_order_id: 'order_rzp_poll',
              razorpay_payment_id: 'pay_rzp_poll',
              razorpay_signature: 'sig_ok',
            });
          }
        }
      },
  });

  // First attempt: user dismisses modal
  await ctrl.startCheckout({ orderRequest: { planCode: 'PRO', billingCycle: 'monthly' } });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(ctrl.getState().status, 'payment_cancelled');

  // Second attempt: retry clears banner & completes payment -> provisioning_pending -> payment_success
  const retryPromise = ctrl.startCheckout({ orderRequest: { planCode: 'PRO', billingCycle: 'monthly' } });
  assert.equal(ctrl.getState().status, 'creating_order');
  assert.equal(ctrl.getState().error, null);
  await retryPromise;
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(ctrl.getState().status, 'payment_success');
  assert.equal(ctrl.getState().provisioningStatus, 'active');
  ctrl.destroy();
});

test('RazorpayCheckoutController — AutoPay subscription mode passes subscription_id & verifies razorpay_subscription_id', async () => {
  let capturedOpts: any = null;
  let verifiedPayload: any = null;

  const ctrl = new RazorpayCheckoutController({
    dismissGraceMs: 20,
    createOrder: async () => ({
      success: true,
      orderId: 'pord_ap',
      gatewayOrderId: 'sub_rzp_ap_1',
      gatewaySubscriptionId: 'sub_rzp_ap_1',
      checkoutMode: 'subscription',
      isAutopay: true,
      gateway: 'razorpay',
      keyId: 'rzp_test_key',
      amountMinor: 49900,
      currency: 'INR',
      orderType: 'addon',
      planCode: 'STANDARD',
      planName: 'Standard',
      billingCycle: 'monthly',
      featureKey: 'wholesale_billing',
      featureName: 'Wholesale Billing',
    }),
    verifyPayment: async (payload) => {
      verifiedPayload = payload;
      return {
        success: true,
        paymentVerified: true,
        provisioningStatus: 'active',
        subscription: fakeSub({ planCode: 'STANDARD' }),
      };
    },
    loadSdk: async () =>
      class MockRzp {
        constructor(opts: any) {
          capturedOpts = opts;
        }
        on() {}
        open() {
          void capturedOpts.handler({
            razorpay_subscription_id: 'sub_rzp_ap_1',
            razorpay_payment_id: 'pay_ap_1',
            razorpay_signature: 'sig_ap_ok',
          });
        }
      },
  });

  await ctrl.startCheckout({
    orderRequest: { featureKey: 'wholesale_billing', billingCycle: 'monthly', autopay: true },
  });
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(capturedOpts.subscription_id, 'sub_rzp_ap_1');
  assert.equal(capturedOpts.order_id, undefined);
  assert.deepEqual(verifiedPayload, {
    razorpay_subscription_id: 'sub_rzp_ap_1',
    razorpay_payment_id: 'pay_ap_1',
    razorpay_signature: 'sig_ap_ok',
  });
  assert.equal(ctrl.getState().status, 'payment_success');
  ctrl.destroy();
});
