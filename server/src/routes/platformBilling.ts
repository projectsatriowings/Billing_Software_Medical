// server/src/routes/platformBilling.ts
// HTTP endpoints for Atriowings SaaS subscription & add-on Razorpay payments.
import type { Router } from '../http.ts';
import {
  cancelAutopaySubscription,
  createSubscriptionPaymentOrder,
  getPublicPlansPayload,
  getSubscriptionOrderStatus,
  getTenantProvisioningStatus,
  handlePlatformRazorpayWebhook,
  retryTenantProvisioning,
  verifySubscriptionPayment,
  type PlatformBillingTestHooks,
} from '../services/platformRazorpayService.ts';

export function registerPlatformBilling(r: Router, hooks?: PlatformBillingTestHooks) {
  // Unauthenticated public plans + add-on pricing catalog for onboarding & pricing views
  r.get('/api/plans/public', async (ctx) => getPublicPlansPayload(ctx.masterDb));

  // Authenticated tenant owner / platform developer Razorpay SaaS subscription endpoints
  r.post('/api/billing/subscription/create-order', async (ctx) =>
    createSubscriptionPaymentOrder(ctx.masterDb, ctx, ctx.body, hooks),
  );

  r.post('/api/billing/subscription/create-autopay', async (ctx) =>
    createSubscriptionPaymentOrder(ctx.masterDb, ctx, { ...(ctx.body ?? {}), autopay: true }, hooks),
  );

  r.post('/api/billing/subscription/autopay/cancel', async (ctx) =>
    cancelAutopaySubscription(ctx.masterDb, ctx, ctx.body, hooks),
  );

  r.post('/api/billing/subscription/verify-payment', async (ctx) =>
    verifySubscriptionPayment(ctx.masterDb, ctx, ctx.body, hooks),
  );

  r.get('/api/billing/subscription/order/:orderId', async (ctx) =>
    getSubscriptionOrderStatus(ctx.masterDb, ctx, ctx.params.orderId, hooks),
  );

  r.get('/api/billing/subscription/provisioning-status', async (ctx) =>
    getTenantProvisioningStatus(ctx.masterDb, ctx),
  );

  r.post('/api/billing/subscription/retry-provisioning', async (ctx) =>
    retryTenantProvisioning(ctx.masterDb, ctx, ctx.body, hooks),
  );

  // Raw-body authenticated Razorpay platform webhook (no JWT; validated via HMAC-SHA256 signature)
  r.post('/api/webhooks/platform/razorpay', async (ctx) =>
    handlePlatformRazorpayWebhook(ctx.masterDb, ctx, hooks),
  );

  r.post('/api/webhooks/platform/payment', async (ctx) =>
    handlePlatformRazorpayWebhook(ctx.masterDb, ctx, hooks),
  );
}
