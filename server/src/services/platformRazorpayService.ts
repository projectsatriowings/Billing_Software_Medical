// server/src/services/platformRazorpayService.ts
// Atriowings SaaS Subscription & Add-On payment processing via Razorpay.
// Completely isolated from shop-level POS QR payments (razorpayService.ts / webhooks.ts).
import crypto from 'node:crypto';
import {
  DEFAULT_PLANS,
  PLAN_FEATURES,
  getAddonDurationDays,
  getFeatureAddonMonthlyPriceMinor,
  getPlanPriceMinor,
  type BillingCycle,
  type CustomerSubscriptionView,
  type SubscriptionPlan,
} from '../../../shared/plans.ts';
import { j, type DB, type Queryable } from '../db/index.ts';
import { env } from '../env.ts';
import { HttpError, bad, forbidden, notFound, unauthorized, type AuthUser, type Ctx } from '../http.ts';
import { newId, verifyWebhookSignature } from '../security.ts';
import {
  ensureTenantSubscriptionRow,
  getFeatureAddonPrices,
  getTenantSubscription,
  invalidateSubscriptionCache,
  listPlans,
} from './subscriptionService.ts';
import { provisionTenantDatabase } from './tenantProvisioningService.ts';

export interface RazorpayGatewayAdapter {
  createOrder: (input: {
    keyId: string;
    keySecret: string;
    amountMinor: number;
    currency: string;
    receipt: string;
    notes: Record<string, string>;
  }) => Promise<{ id: string; amount: number; currency: string; status?: string; receipt?: string }>;
  fetchOrderPayments: (input: {
    keyId: string;
    keySecret: string;
    gatewayOrderId: string;
  }) => Promise<Array<{ id: string; status: string; amount?: number; error_description?: string; error_reason?: string }>>;
}

export type TenantProvisionerFn = (masterDb: DB, tenantId: string) => Promise<unknown>;

export interface PlatformBillingTestHooks {
  razorpay?: Partial<RazorpayGatewayAdapter>;
  provisioner?: TenantProvisionerFn;
  provisioningTimeoutMs?: number;
}

function getPlatformRazorpayConfig() {
  const keyId = String(process.env.PLATFORM_RAZORPAY_KEY_ID ?? env.platformRazorpayKeyId ?? '').trim();
  const keySecret = String(process.env.PLATFORM_RAZORPAY_KEY_SECRET ?? env.platformRazorpayKeySecret ?? '').trim();
  const webhookSecret = String(
    process.env.PLATFORM_RAZORPAY_WEBHOOK_SECRET ??
      process.env.PLATFORM_WEBHOOK_SECRET ??
      env.platformRazorpayWebhookSecret ??
      env.platformWebhookSecret ??
      '',
  ).trim();
  return { keyId, keySecret, webhookSecret };
}

function parseJsonObj<T = Record<string, any>>(val: any, fallback: T): T {
  if (val && typeof val === 'object' && !Array.isArray(val)) return val as T;
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as T;
    } catch {}
  }
  return fallback;
}

function sanitizeGatewayReason(reason?: unknown): string | null {
  if (!reason) return null;
  const clean = String(reason)
    .replace(/[\r\n]+/g, ' ')
    .replace(/rzp_(live|test)_[A-Za-z0-9]+/gi, '[REDACTED]')
    .trim();
  return clean ? clean.slice(0, 240) : null;
}

const defaultRazorpayAdapter: RazorpayGatewayAdapter = {
  async createOrder({ keyId, keySecret, amountMinor, currency, receipt, notes }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        amount: amountMinor,
        currency,
        receipt,
        notes,
      }),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok || !json?.id) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to create Razorpay order.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_ORDER_FAILED', msg);
    }
    return json;
  },

  async fetchOrderPayments({ keyId, keySecret, gatewayOrderId }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(gatewayOrderId)}/payments`, {
      method: 'GET',
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: 'application/json',
      },
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to query Razorpay order payments.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_STATUS_FAILED', msg);
    }
    return Array.isArray(json?.items) ? json.items : [];
  },
};

const inFlightProvisioning = new Map<string, Promise<'active' | 'failed'>>();

async function triggerProvisioningTask(
  masterDb: DB,
  tenantId: string,
  provisioner: TenantProvisionerFn,
): Promise<'active' | 'failed'> {
  const existing = inFlightProvisioning.get(tenantId);
  if (existing) return existing;

  const task = (async (): Promise<'active' | 'failed'> => {
    try {
      await provisioner(masterDb, tenantId);
      await masterDb.exec(
        `UPDATE tenants SET provisioning_status = 'active', updated_at = now() WHERE id = ?`,
        [tenantId],
      );
      return 'active';
    } catch (err) {
      await masterDb.exec(
        `UPDATE tenants SET provisioning_status = 'failed', updated_at = now() WHERE id = ?`,
        [tenantId],
      ).catch(() => {});
      return 'failed';
    } finally {
      inFlightProvisioning.delete(tenantId);
    }
  })();

  inFlightProvisioning.set(tenantId, task);
  return task;
}

async function runProvisioningWithBudget(
  masterDb: DB,
  tenantId: string,
  opts?: { provisioner?: TenantProvisionerFn; timeoutMs?: number },
): Promise<'active' | 'provisioning' | 'failed'> {
  const tenant = await masterDb.one<{ provisioningStatus?: string; provisioning_status?: string }>(
    'SELECT provisioning_status FROM tenants WHERE id = ? LIMIT 1',
    [tenantId],
  );
  const currentProv = String(tenant?.provisioningStatus ?? tenant?.provisioning_status ?? 'pending');
  if (currentProv === 'active') return 'active';

  const provisioner = opts?.provisioner ?? ((db, tid) => provisionTenantDatabase(db, tid));
  const timeoutMs = opts?.timeoutMs ?? 400;
  const task = triggerProvisioningTask(masterDb, tenantId, provisioner);

  if (timeoutMs <= 0) {
    return task;
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race<'active' | 'failed' | 'provisioning'>([
      task,
      new Promise<'provisioning'>((resolve) => {
        timer = setTimeout(() => resolve('provisioning'), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function assertPlatformBillingOwner(user: AuthUser | null, requestedTenantId?: string | null): string {
  if (!user) throw unauthorized('Authentication required.');
  const role = String(user.role || '').toLowerCase();
  if (role !== 'owner' && role !== 'super_admin' && role !== 'developer') {
    throw forbidden('Only the business owner or platform developer can manage subscription billing.', 'FORBIDDEN');
  }
  const reqTenant = requestedTenantId ? String(requestedTenantId).trim() : '';
  if (role === 'developer') {
    return reqTenant || user.tenantId;
  }
  if (reqTenant && reqTenant !== user.tenantId) {
    throw forbidden('Cross-tenant billing operations are not permitted.', 'FORBIDDEN');
  }
  return user.tenantId;
}

export function verifyRazorpayPaymentSignature(
  gatewayOrderId: string,
  gatewayPaymentId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!gatewayOrderId || !gatewayPaymentId || !signature || !keySecret) return false;
  const expected = crypto.createHmac('sha256', keySecret).update(`${gatewayOrderId}|${gatewayPaymentId}`).digest();
  const actualHex = String(signature).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(actualHex)) return false;
  const actual = Buffer.from(actualHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function verifyPlatformRazorpayWebhookSignature(
  rawBody: Buffer | null | undefined,
  signatureHeader: string | string[] | undefined,
  secret: string,
): boolean {
  if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return false;
  const sig = Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader;
  return verifyWebhookSignature(rawBody, sig, secret);
}

export async function getPublicPlansPayload(masterDb: DB) {
  const [plans, addonPrices] = await Promise.all([
    listPlans(masterDb, false),
    getFeatureAddonPrices(masterDb),
  ]);
  return { success: true, plans, addonPrices };
}

export async function createSubscriptionPaymentOrder(
  masterDb: DB,
  ctx: Ctx,
  body: any,
  hooks?: PlatformBillingTestHooks,
) {
  const tenantId = assertPlatformBillingOwner(ctx.user, body?.tenantId);
  const { keyId, keySecret } = getPlatformRazorpayConfig();
  if (!keyId || !keySecret) {
    throw new HttpError(503, 'GATEWAY_NOT_CONFIGURED', 'Online Razorpay subscription checkout is not configured on the server.');
  }

  const rawCycle = String(body?.billingCycle || 'monthly').trim().toLowerCase();
  if (rawCycle !== 'monthly' && rawCycle !== 'yearly') {
    throw bad('Billing cycle must be monthly or yearly.', 'INVALID_BILLING_CYCLE');
  }
  const billingCycle: BillingCycle = rawCycle;
  const featureKey = body?.featureKey ? String(body.featureKey).trim() : '';

  let planRow: SubscriptionPlan | undefined;
  let planCode = 'STANDARD';
  let proStoreOption: number | null = null;
  let amountMinor = 0;
  let orderType: 'plan' | 'addon' = 'plan';
  let featureName: string | null = null;

  if (featureKey) {
    orderType = 'addon';
    const featureDef = PLAN_FEATURES.find((f) => f.key === featureKey);
    if (!featureDef) {
      throw bad('Invalid feature add-on selected.', 'INVALID_FEATURE');
    }
    featureName = featureDef.name;
    const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
    if (current.status === 'suspended' || current.status === 'cancelled') {
      throw forbidden('Your subscription is currently suspended.', 'SUBSCRIPTION_SUSPENDED');
    }
    if (current.isExpired || current.status === 'expired' || current.status === 'pending_payment') {
      throw forbidden('Please activate or renew your base subscription before purchasing add-ons.', 'SUBSCRIPTION_EXPIRED');
    }
    if (current.planCode === 'PREMIUM' || Boolean(current.effectiveFeatures?.[featureKey])) {
      throw bad(`${featureDef.name} is already unlocked on your subscription.`, 'ALREADY_UNLOCKED');
    }
    const monthlyMinor = getFeatureAddonMonthlyPriceMinor(featureKey, current.addonPrices);
    amountMinor = billingCycle === 'yearly' ? monthlyMinor * 12 : monthlyMinor;
    planCode = current.planCode;
    proStoreOption = current.proStoreOption ?? null;
    const allPlans = await listPlans(masterDb, true);
    planRow = allPlans.find((p) => p.id === current.planId || p.code === current.planCode);
  } else {
    const requestedPlanCode = String(body?.planCode || '').trim().toUpperCase();
    const requestedPlanId = String(body?.planId || '').trim();
    const plans = await listPlans(masterDb, false);
    planRow = plans.find((p) =>
      requestedPlanId ? p.id === requestedPlanId : p.code === requestedPlanCode,
    );
    if (!planRow) {
      throw bad('Selected subscription plan is unavailable or inactive.', 'INVALID_PLAN');
    }
    planCode = planRow.code;
    proStoreOption = planCode === 'PRO' ? (Number(body?.proStoreOption) === 5 ? 5 : 3) : null;
    amountMinor = getPlanPriceMinor(planRow, billingCycle, proStoreOption);
  }

  if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
    throw bad('Calculated order amount must be greater than zero.', 'INVALID_AMOUNT');
  }

  const subscriptionId = await masterDb.tx((q) =>
    ensureTenantSubscriptionRow(q, tenantId, {
      customerUserId: ctx.user?.id ?? null,
      defaultPlanCode: planCode,
      proStoreOption,
    }),
  );

  const orderId = newId('pord');
  const receipt = orderId;
  const notes: Record<string, string> = {
    tenantId,
    orderId,
    orderType,
    planCode,
    billingCycle,
    ...(proStoreOption ? { proStoreOption: String(proStoreOption) } : {}),
    ...(featureKey ? { featureKey } : {}),
  };

  const gateway = hooks?.razorpay?.createOrder ?? defaultRazorpayAdapter.createOrder;

  const remoteOrder = await gateway({
    keyId,
    keySecret,
    amountMinor,
    currency: 'INR',
    receipt,
    notes,
  });

  const metadata = {
    orderType,
    planCode,
    proStoreOption,
    billingCycle,
    ...(featureKey ? { featureKey, featureName } : {}),
    createdBy: ctx.user?.id ?? null,
    createdByName: ctx.user?.name ?? null,
  };

  await masterDb.exec(
    `INSERT INTO platform_payment_orders (
      id, tenant_id, subscription_id, plan_id, plan_code, pro_store_option,
      billing_cycle, amount_minor, currency,
      provider, provider_order_id, gateway, gateway_order_id,
      status, metadata, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'razorpay', ?, 'razorpay', ?, 'created', ?::jsonb, now(), now())`,
    [
      orderId,
      tenantId,
      subscriptionId,
      planRow?.id || `plan_${planCode.toLowerCase()}`,
      planCode,
      proStoreOption,
      billingCycle,
      amountMinor,
      remoteOrder.id,
      remoteOrder.id,
      j(metadata),
    ],
  );

  return {
    success: true,
    orderId,
    gatewayOrderId: remoteOrder.id,
    gateway: 'razorpay' as const,
    keyId,
    amountMinor,
    currency: remoteOrder.currency || 'INR',
    orderType,
    planCode,
    planName: planRow?.name || planCode,
    proStoreOption,
    billingCycle,
    featureKey: featureKey || null,
    featureName,
  };
}

export async function markTenantPaymentVerifiedAndProvision(
  masterDb: DB,
  params: {
    tenantId: string;
    gatewayOrderId: string;
    gatewayPaymentId?: string | null;
    performedBy?: string | null;
    performedByName?: string | null;
    source: 'verify_api' | 'reconcile_api' | 'webhook';
    notes?: string;
  },
  hooks?: PlatformBillingTestHooks,
): Promise<{
  success: true;
  alreadyProcessed: boolean;
  paymentVerified: true;
  provisioningStatus: 'active' | 'provisioning' | 'failed';
  order: any;
  subscription: CustomerSubscriptionView;
}> {
  const txResult = await masterDb.tx(async (q: Queryable) => {
    const tenantRow = await q.one<any>(
      `SELECT id, subscription_plan, subscription_status, payment_status, provisioning_status, pro_store_option
       FROM tenants WHERE id = ? FOR UPDATE`,
      [params.tenantId],
    );
    if (!tenantRow) throw notFound('Tenant');

    const order = await q.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE (gateway_order_id = ? OR provider_order_id = ?) AND tenant_id = ?
       FOR UPDATE`,
      [params.gatewayOrderId, params.gatewayOrderId, params.tenantId],
    );
    if (!order) throw notFound('Payment order');

    await ensureTenantSubscriptionRow(q, params.tenantId, {
      defaultPlanCode: order.planCode || order.plan_code || 'STANDARD',
      proStoreOption: order.proStoreOption ?? order.pro_store_option ?? null,
    });

    const subRow = await q.one<any>(
      `SELECT * FROM customer_subscriptions WHERE tenant_id = ? FOR UPDATE`,
      [params.tenantId],
    );
    if (!subRow) throw notFound('Subscription');

    if (order.status === 'paid') {
      return {
        alreadyProcessed: true,
        order,
      };
    }

    const paymentRef = params.gatewayPaymentId ? String(params.gatewayPaymentId).trim() : null;
    await q.exec(
      `UPDATE platform_payment_orders
       SET status = 'paid',
           gateway = COALESCE(gateway, 'razorpay'),
           provider = COALESCE(provider, 'razorpay'),
           gateway_order_id = COALESCE(gateway_order_id, provider_order_id, ?),
           provider_order_id = COALESCE(provider_order_id, gateway_order_id, ?),
           gateway_payment_id = COALESCE(?, gateway_payment_id, provider_payment_id),
           provider_payment_id = COALESCE(?, provider_payment_id, gateway_payment_id),
           failure_reason = NULL,
           verified_at = COALESCE(verified_at, now()),
           updated_at = now()
       WHERE id = ?`,
      [params.gatewayOrderId, params.gatewayOrderId, paymentRef, paymentRef, order.id],
    );

    const metadata = parseJsonObj<Record<string, any>>(order.metadata, {});
    const orderType: 'plan' | 'addon' = metadata.orderType === 'addon' && metadata.featureKey ? 'addon' : 'plan';
    const amountMinor = Number(order.amountMinor ?? order.amount_minor ?? 0);
    const billingCycle: BillingCycle =
      (order.billingCycle ?? order.billing_cycle) === 'yearly' ? 'yearly' : 'monthly';
    const now = new Date();

    if (orderType === 'addon') {
      const featureKey = String(metadata.featureKey).trim();
      const featureDef = PLAN_FEATURES.find((f) => f.key === featureKey);
      const featureLabel = `Add-on: ${featureDef?.name || metadata.featureName || featureKey}`;
      const existingOverrides = parseJsonObj<Record<string, boolean>>(
        subRow.moduleOverrides ?? subRow.module_overrides,
        {},
      );
      const nextOverrides = { ...existingOverrides };
      delete nextOverrides[featureKey];

      const durationDays = getAddonDurationDays(billingCycle);
      const latestActive = await q.one<any>(
        `SELECT expiry_date FROM subscription_addon_requests
         WHERE tenant_id = ? AND feature_key = ? AND status = 'approved' AND expiry_date > now()
         ORDER BY expiry_date DESC LIMIT 1`,
        [params.tenantId, featureKey],
      );
      const activeExpiry = latestActive?.expiryDate ?? latestActive?.expiry_date
        ? new Date(latestActive.expiryDate ?? latestActive.expiry_date)
        : null;
      const startAt = now;
      const baseExpiry = activeExpiry && activeExpiry.getTime() > now.getTime() ? activeExpiry : now;
      const expiryAt = new Date(baseExpiry.getTime() + durationDays * 86_400_000);

      if (featureKey in existingOverrides) {
        await q.exec(
          `UPDATE customer_subscriptions
           SET module_overrides = ?::jsonb,
               updated_at = now()
           WHERE tenant_id = ?`,
          [j(nextOverrides), params.tenantId],
        );
      }

      const approvedReqCount = await q.exec(
        `UPDATE subscription_addon_requests
         SET status = 'approved',
             start_date = ?,
             expiry_date = ?,
             payment_ref = COALESCE(?, payment_ref),
             reviewed_by = COALESCE(?, reviewed_by),
             reviewed_by_name = COALESCE(?, reviewed_by_name),
             reviewed_at = now(),
             updated_at = now()
         WHERE tenant_id = ? AND feature_key = ? AND status = 'pending'`,
        [
          startAt.toISOString(),
          expiryAt.toISOString(),
          paymentRef,
          params.performedBy ?? null,
          params.performedByName ?? 'Razorpay Checkout',
          params.tenantId,
          featureKey,
        ],
      );

      if (approvedReqCount === 0) {
        const planCodeForReq = String(
          order.planCode ?? order.plan_code ?? metadata.planCode ?? tenantRow.subscriptionPlan ?? tenantRow.subscription_plan ?? 'STANDARD',
        ).toUpperCase();
        await q.exec(
          `INSERT INTO subscription_addon_requests (
            id, subscription_id, tenant_id, feature_key, feature_name, plan_code,
            billing_cycle, amount_minor, status, payment_ref, notes,
            start_date, expiry_date,
            requested_by, requested_by_name, reviewed_by, reviewed_by_name, reviewed_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, now(), now(), now())`,
          [
            newId('addon'),
            subRow.id,
            params.tenantId,
            featureKey,
            featureDef?.name || metadata.featureName || featureKey,
            planCodeForReq,
            billingCycle,
            amountMinor,
            paymentRef,
            params.notes || `Paid online via Razorpay (${params.source})`,
            startAt.toISOString(),
            expiryAt.toISOString(),
            params.performedBy ?? null,
            params.performedByName ?? 'Owner',
            params.performedBy ?? null,
            params.performedByName ?? 'Razorpay Checkout',
          ],
        );
      }

      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          start_date, expiry_date, performed_by, performed_by_name, feature_key, feature_label, notes
        ) VALUES (?, ?, ?, 'addon_purchase_approved', ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId('subh'),
          subRow.id,
          params.tenantId,
          subRow.planId ?? subRow.plan_id,
          subRow.planId ?? subRow.plan_id,
          subRow.status,
          subRow.status,
          billingCycle,
          amountMinor,
          paymentRef,
          startAt.toISOString(),
          expiryAt.toISOString(),
          params.performedBy ?? null,
          params.performedByName ?? 'Razorpay Checkout',
          featureKey,
          featureLabel,
          params.notes || `Razorpay verified (${params.source}) for ${featureLabel}`,
        ],
      );
    } else {
      const planCode = String(order.planCode ?? order.plan_code ?? metadata.planCode ?? 'STANDARD').toUpperCase();
      let planRow = await q.one<any>(
        'SELECT * FROM subscription_plans WHERE id = ? OR upper(code) = ? LIMIT 1',
        [order.planId ?? order.plan_id ?? '', planCode],
      );
      if (!planRow) {
        const dp = DEFAULT_PLANS.find((p) => p.code === planCode) || DEFAULT_PLANS[0];
        planRow = { id: dp.id, code: dp.code, duration_days: dp.durationDays };
      }

      const rawProOpt = order.proStoreOption ?? order.pro_store_option ?? metadata.proStoreOption ?? null;
      const proStoreOption = planCode === 'PRO' ? (Number(rawProOpt) === 5 ? 5 : 3) : null;
      const durationDays = billingCycle === 'yearly' ? 365 : Math.max(1, Number(planRow.durationDays ?? planRow.duration_days ?? 30));

      const existingStart = subRow.startDate ?? subRow.start_date ? new Date(subRow.startDate ?? subRow.start_date) : null;
      const existingExpiry = subRow.expiryDate ?? subRow.expiry_date ? new Date(subRow.expiryDate ?? subRow.expiry_date) : null;
      const currentProOpt = subRow.proStoreOption ?? subRow.pro_store_option ?? null;
      const isSamePlan =
        String(subRow.planId ?? subRow.plan_id) === String(planRow.id) &&
        (proStoreOption == null || currentProOpt == null || Number(proStoreOption) === Number(currentProOpt));
      const isCurrentlyPaidActive =
        subRow.status === 'active' &&
        (subRow.paymentStatus === 'paid' || subRow.payment_status === 'paid' || subRow.paymentStatus === 'waived' || subRow.payment_status === 'waived') &&
        existingExpiry &&
        existingExpiry.getTime() > now.getTime();

      const newStart = isSamePlan && isCurrentlyPaidActive && existingStart ? existingStart : now;
      const baseExpiry = isSamePlan && isCurrentlyPaidActive && existingExpiry ? existingExpiry : now;
      const newExpiry = new Date(baseExpiry.getTime() + durationDays * 86_400_000);

      const nextProvStatus =
        String(tenantRow.provisioningStatus ?? tenantRow.provisioning_status ?? '') === 'active'
          ? 'active'
          : 'provisioning';

      await q.exec(
        `UPDATE customer_subscriptions
         SET plan_id = ?,
             pro_store_option = ?,
             billing_cycle = ?,
             start_date = ?,
             expiry_date = ?,
             status = 'active',
             payment_status = 'paid',
             requested_plan_id = NULL,
             requested_billing_cycle = NULL,
             requested_pro_store_option = NULL,
             requested_at = NULL,
             activated_by = COALESCE(?, activated_by),
             activated_by_name = COALESCE(?, activated_by_name),
             activated_at = COALESCE(activated_at, now()),
             updated_at = now()
         WHERE tenant_id = ?`,
        [
          planRow.id,
          proStoreOption,
          billingCycle,
          newStart.toISOString(),
          newExpiry.toISOString(),
          params.performedBy ?? null,
          params.performedByName ?? 'Razorpay Checkout',
          params.tenantId,
        ],
      );

      await q.exec(
        `UPDATE tenants
         SET subscription_plan = ?,
             plan = ?,
             pro_store_option = ?,
             subscription_status = 'active',
             payment_status = 'paid',
             provisioning_status = ?,
             updated_at = now()
         WHERE id = ?`,
        [
          planCode,
          planCode.toLowerCase(),
          proStoreOption,
          nextProvStatus,
          params.tenantId,
        ],
      );

      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          start_date, expiry_date, performed_by, performed_by_name, notes
        ) VALUES (?, ?, ?, 'payment_verified', ?, ?, ?, 'active', ?, ?, 'paid', ?, ?, ?, ?, ?, ?)`,
        [
          newId('subh'),
          subRow.id,
          params.tenantId,
          subRow.planId ?? subRow.plan_id,
          planRow.id,
          subRow.status,
          billingCycle,
          amountMinor,
          paymentRef,
          newStart.toISOString(),
          newExpiry.toISOString(),
          params.performedBy ?? null,
          params.performedByName ?? 'Razorpay Checkout',
          params.notes ||
            `Razorpay payment verified (${params.source}) for ${planCode} (${billingCycle})`,
        ],
      );
    }

    const updatedOrder = await q.one<any>('SELECT * FROM platform_payment_orders WHERE id = ?', [order.id]);
    return {
      alreadyProcessed: false,
      order: updatedOrder,
    };
  });

  invalidateSubscriptionCache(params.tenantId);

  const provisioningStatus = await runProvisioningWithBudget(masterDb, params.tenantId, {
    provisioner: hooks?.provisioner,
    timeoutMs: hooks?.provisioningTimeoutMs ?? 400,
  });

  const subscription = await getTenantSubscription(masterDb, params.tenantId, {
    skipCache: true,
    includeHistory: true,
  });

  return {
    success: true,
    alreadyProcessed: txResult.alreadyProcessed,
    paymentVerified: true,
    provisioningStatus,
    order: txResult.order,
    subscription,
  };
}

export async function verifySubscriptionPayment(
  masterDb: DB,
  ctx: Ctx,
  body: any,
  hooks?: PlatformBillingTestHooks,
) {
  const tenantId = assertPlatformBillingOwner(ctx.user, body?.tenantId);
  const { keySecret } = getPlatformRazorpayConfig();
  if (!keySecret) {
    throw new HttpError(503, 'GATEWAY_NOT_CONFIGURED', 'Razorpay secret key is not configured on the server.');
  }

  const gatewayOrderId = String(body?.razorpay_order_id || body?.gatewayOrderId || '').trim();
  const gatewayPaymentId = String(body?.razorpay_payment_id || body?.gatewayPaymentId || '').trim();
  const signature = String(body?.razorpay_signature || body?.signature || '').trim();

  if (!gatewayOrderId || !gatewayPaymentId || !signature) {
    throw bad('Missing razorpay_order_id, razorpay_payment_id, or razorpay_signature.', 'MISSING_PAYMENT_PROOF');
  }

  if (!verifyRazorpayPaymentSignature(gatewayOrderId, gatewayPaymentId, signature, keySecret)) {
    throw bad('Invalid Razorpay payment signature. Payment was not verified.', 'INVALID_PAYMENT_SIGNATURE');
  }

  return markTenantPaymentVerifiedAndProvision(
    masterDb,
    {
      tenantId,
      gatewayOrderId,
      gatewayPaymentId,
      performedBy: ctx.user?.id ?? null,
      performedByName: ctx.user?.name ?? 'Owner',
      source: 'verify_api',
    },
    hooks,
  );
}

export async function getSubscriptionOrderStatus(
  masterDb: DB,
  ctx: Ctx,
  orderIdParam: string,
  hooks?: PlatformBillingTestHooks,
) {
  const tenantId = assertPlatformBillingOwner(ctx.user, ctx.query?.tenantId);
  const lookupId = String(orderIdParam || '').trim();
  if (!lookupId) throw bad('Order ID is required.');

  let order = await masterDb.one<any>(
    `SELECT * FROM platform_payment_orders
     WHERE (id = ? OR gateway_order_id = ? OR provider_order_id = ?) AND tenant_id = ?
     LIMIT 1`,
    [lookupId, lookupId, lookupId, tenantId],
  );
  if (!order) throw notFound('Payment order');

  const gatewayOrderId = order.gatewayOrderId ?? order.gateway_order_id ?? order.providerOrderId ?? order.provider_order_id;
  if (order.status === 'created' && gatewayOrderId) {
    const { keyId, keySecret } = getPlatformRazorpayConfig();
    if (keyId && keySecret) {
      const fetchPayments = hooks?.razorpay?.fetchOrderPayments ?? defaultRazorpayAdapter.fetchOrderPayments;
      try {
        const items = await fetchPayments({ keyId, keySecret, gatewayOrderId });
        const captured = items.find((p) => String(p.status || '').toLowerCase() === 'captured');
        if (captured) {
          const verified = await markTenantPaymentVerifiedAndProvision(
            masterDb,
            {
              tenantId,
              gatewayOrderId,
              gatewayPaymentId: captured.id,
              performedBy: ctx.user?.id ?? null,
              performedByName: ctx.user?.name ?? 'System Reconciliation',
              source: 'reconcile_api',
              notes: `Reconciled captured Razorpay payment ${captured.id} during status poll`,
            },
            hooks,
          );
          return {
            success: true,
            orderId: verified.order.id,
            gatewayOrderId,
            gatewayPaymentId: captured.id,
            status: 'paid',
            paymentVerified: true,
            reconciled: true,
            provisioningStatus: verified.provisioningStatus,
            subscription: verified.subscription,
          };
        }
        const hasPendingOrAuthorized = items.some((p) => {
          const st = String(p.status || '').toLowerCase();
          return st === 'authorized' || st === 'created';
        });
        const failedItem = items.find((p) => String(p.status || '').toLowerCase() === 'failed');
        if (!hasPendingOrAuthorized && failedItem) {
          const reason = sanitizeGatewayReason(failedItem.error_description || failedItem.error_reason) || 'Payment failed at gateway';
          await masterDb.exec(
            `UPDATE platform_payment_orders
             SET status = 'failed',
                 gateway_payment_id = COALESCE(gateway_payment_id, ?),
                 failure_reason = ?,
                 updated_at = now()
             WHERE id = ? AND status = 'created'`,
            [failedItem.id || null, reason, order.id],
          );
          order = await masterDb.one<any>('SELECT * FROM platform_payment_orders WHERE id = ?', [order.id]);
        }
      } catch {
        // Non-fatal: fall through and return current DB order state
      }
    }
  }

  const tenant = await masterDb.one<any>('SELECT provisioning_status FROM tenants WHERE id = ? LIMIT 1', [tenantId]);
  const provisioningStatus = String(tenant?.provisioningStatus ?? tenant?.provisioning_status ?? 'pending');
  const subscription = await getTenantSubscription(masterDb, tenantId, { skipCache: true });

  return {
    success: true,
    orderId: order.id,
    gatewayOrderId,
    gatewayPaymentId: order.gatewayPaymentId ?? order.gateway_payment_id ?? order.providerPaymentId ?? order.provider_payment_id ?? null,
    status: order.status,
    failureReason: order.failureReason ?? order.failure_reason ?? null,
    amountMinor: Number(order.amountMinor ?? order.amount_minor ?? 0),
    currency: order.currency || 'INR',
    paymentVerified: order.status === 'paid',
    provisioningStatus,
    subscription,
  };
}

export async function getTenantProvisioningStatus(masterDb: DB, ctx: Ctx) {
  const tenantId = assertPlatformBillingOwner(ctx.user, ctx.query?.tenantId);
  const tenant = await masterDb.one<any>(
    'SELECT id, provisioning_status, subscription_status, payment_status FROM tenants WHERE id = ? LIMIT 1',
    [tenantId],
  );
  if (!tenant) throw notFound('Tenant');
  const subscription = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
  return {
    success: true,
    tenantId,
    provisioningStatus: String(tenant.provisioningStatus ?? tenant.provisioning_status ?? 'pending'),
    subscription,
  };
}

export async function retryTenantProvisioning(
  masterDb: DB,
  ctx: Ctx,
  body?: any,
  hooks?: PlatformBillingTestHooks,
) {
  const tenantId = assertPlatformBillingOwner(ctx.user, body?.tenantId);
  const sub = await masterDb.one<any>(
    'SELECT status, payment_status FROM customer_subscriptions WHERE tenant_id = ? LIMIT 1',
    [tenantId],
  );
  const payStatus = String(sub?.paymentStatus ?? sub?.payment_status ?? 'pending');
  if (payStatus !== 'paid' && payStatus !== 'waived' && payStatus !== 'trial') {
    throw forbidden('Payment verification is required before workspace provisioning can run.', 'PAYMENT_REQUIRED');
  }

  await masterDb.exec(
    `UPDATE tenants SET provisioning_status = 'provisioning', updated_at = now() WHERE id = ?`,
    [tenantId],
  );

  const provisioner = hooks?.provisioner ?? ((db, tid) => provisionTenantDatabase(db, tid));
  const status = await triggerProvisioningTask(masterDb, tenantId, provisioner);
  invalidateSubscriptionCache(tenantId);
  const subscription = await getTenantSubscription(masterDb, tenantId, { skipCache: true });

  return {
    success: status === 'active',
    tenantId,
    provisioningStatus: status,
    subscription,
  };
}

export async function handlePlatformRazorpayWebhook(
  masterDb: DB,
  ctx: Ctx,
  hooks?: PlatformBillingTestHooks,
) {
  const { webhookSecret } = getPlatformRazorpayConfig();
  if (!webhookSecret) {
    throw new HttpError(503, 'WEBHOOK_NOT_CONFIGURED', 'Platform Razorpay webhook secret is not configured.');
  }
  if (!Buffer.isBuffer(ctx.raw) || ctx.raw.length === 0) {
    throw bad('Raw request body is required for webhook signature verification.', 'RAW_BODY_REQUIRED');
  }

  const signatureHeader = ctx.req.headers['x-razorpay-signature'];
  if (!verifyPlatformRazorpayWebhookSignature(ctx.raw, signatureHeader, webhookSecret)) {
    throw unauthorized('Invalid Razorpay webhook signature.');
  }

  let payload: any;
  try {
    payload = JSON.parse(ctx.raw.toString('utf8'));
  } catch {
    throw bad('Webhook payload is not valid JSON.', 'INVALID_JSON');
  }

  const eventType = String(payload?.event || '').trim();
  const paymentEntity = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const refundEntity = payload?.payload?.refund?.entity;

  const headerEventId = ctx.req.headers['x-razorpay-event-id'];
  const rawEventId = Array.isArray(headerEventId) ? headerEventId[0] : headerEventId;
  const digest = crypto.createHash('sha256').update(ctx.raw).digest('hex').slice(0, 16);
  const eventId = String(
    rawEventId ||
      payload?.id ||
      `${eventType || 'unknown'}:${paymentEntity?.id || orderEntity?.id || refundEntity?.id || digest}`,
  ).trim();

  const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim();
  const gatewayPaymentId = String(paymentEntity?.id || refundEntity?.payment_id || '').trim();

  let order: any = null;
  if (gatewayOrderId) {
    order = await masterDb.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE gateway_order_id = ? OR provider_order_id = ?
       LIMIT 1`,
      [gatewayOrderId, gatewayOrderId],
    );
  } else if (gatewayPaymentId) {
    order = await masterDb.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE gateway_payment_id = ? OR provider_payment_id = ?
       LIMIT 1`,
      [gatewayPaymentId, gatewayPaymentId],
    );
  }

  if ((eventType === 'payment.captured' || eventType === 'order.paid') && order) {
    const orderAmountMinor = Number(order.amountMinor ?? order.amount_minor ?? 0);
    const webhookAmount = Number(paymentEntity?.amount ?? orderEntity?.amount ?? orderAmountMinor);
    if (Number.isFinite(webhookAmount) && webhookAmount < orderAmountMinor) {
      throw bad('Webhook payment amount is less than the platform order amount.', 'AMOUNT_MISMATCH');
    }
  }

  const inserted = await masterDb.one<{ id: string }>(
    `INSERT INTO platform_payment_webhook_events (
      id, event_id, gateway, event_type, tenant_id, payload, processed_at
    ) VALUES (?, ?, 'razorpay', ?, ?, ?::jsonb, now())
    ON CONFLICT (event_id) DO NOTHING
    RETURNING id`,
    [
      newId('pwhe'),
      eventId,
      eventType || 'unknown',
      order ? (order.tenantId ?? order.tenant_id) : null,
      ctx.raw.toString('utf8'),
    ],
  );

  if (!inserted) {
    return { success: true, deduplicated: true, eventId, eventType };
  }

  if (!order) {
    return { success: true, ignored: true, reason: 'Order does not belong to platform SaaS billing', eventId, eventType };
  }

  const tenantId = String(order.tenantId ?? order.tenant_id);

  try {
    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const result = await markTenantPaymentVerifiedAndProvision(
        masterDb,
        {
          tenantId,
          gatewayOrderId: gatewayOrderId || (order.gatewayOrderId ?? order.gateway_order_id),
          gatewayPaymentId: gatewayPaymentId || null,
          performedBy: null,
          performedByName: 'Razorpay Webhook',
          source: 'webhook',
          notes: `Activated via Razorpay webhook ${eventType} (${eventId})`,
        },
        hooks,
      );
      return {
        success: true,
        processed: true,
        eventId,
        eventType,
        alreadyProcessed: result.alreadyProcessed,
        provisioningStatus: result.provisioningStatus,
      };
    }

    if (eventType === 'payment.failed') {
      const reason =
        sanitizeGatewayReason(paymentEntity?.error_description || paymentEntity?.error_reason || paymentEntity?.error_code) ||
        'Payment failed';
      await masterDb.exec(
        `UPDATE platform_payment_orders
         SET status = 'failed',
             gateway_payment_id = COALESCE(gateway_payment_id, ?),
             provider_payment_id = COALESCE(provider_payment_id, ?),
             failure_reason = ?,
             updated_at = now()
         WHERE id = ? AND status = 'created'`,
        [gatewayPaymentId || null, gatewayPaymentId || null, reason, order.id],
      );
      return { success: true, processed: true, eventId, eventType, failureReason: reason };
    }

    if (eventType === 'refund.created' || eventType === 'refund.processed' || eventType === 'payment.refunded') {
      const subRow = await masterDb.one<any>(
        'SELECT id, plan_id, status FROM customer_subscriptions WHERE tenant_id = ? LIMIT 1',
        [tenantId],
      );
      const refundAmount = Number(refundEntity?.amount ?? paymentEntity?.amount_refunded ?? order.amountMinor ?? order.amount_minor ?? 0);
      const refundId = String(refundEntity?.id || gatewayPaymentId || eventId);
      if (subRow) {
        await masterDb.exec(
          `INSERT INTO subscription_history (
            id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
            previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref, notes
          ) VALUES (?, ?, ?, 'refund_recorded', ?, ?, ?, ?, ?, ?, 'refunded', ?, ?)`,
          [
            newId('subh'),
            subRow.id,
            tenantId,
            subRow.planId ?? subRow.plan_id,
            subRow.planId ?? subRow.plan_id,
            subRow.status,
            subRow.status,
            order.billingCycle ?? order.billing_cycle ?? 'monthly',
            refundAmount,
            refundId,
            `Razorpay ${eventType} recorded (${refundId}); tenant workspace preserved`,
          ],
        );
      }
      return { success: true, processed: true, eventId, eventType, refundRecorded: true };
    }

    return { success: true, ignored: true, eventId, eventType };
  } catch (err) {
    await masterDb.exec('DELETE FROM platform_payment_webhook_events WHERE id = ?', [inserted.id]).catch(() => {});
    throw err;
  }
}
