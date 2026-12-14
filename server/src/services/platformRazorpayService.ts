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
  createPlan?: (input: {
    keyId: string;
    keySecret: string;
    period: 'monthly' | 'yearly';
    interval: number;
    name: string;
    amountMinor: number;
    currency: string;
    description: string;
    notes: Record<string, string>;
  }) => Promise<{ id: string }>;
  createSubscription?: (input: {
    keyId: string;
    keySecret: string;
    planId: string;
    totalCount: number;
    customerNotify: 0 | 1;
    notes: Record<string, string>;
  }) => Promise<{ id: string; status?: string; short_url?: string }>;
  fetchSubscription?: (input: {
    keyId: string;
    keySecret: string;
    gatewaySubscriptionId: string;
  }) => Promise<{ id: string; status?: string; paid_count?: number; current_start?: number; current_end?: number }>;
  fetchSubscriptionInvoices?: (input: {
    keyId: string;
    keySecret: string;
    gatewaySubscriptionId: string;
  }) => Promise<Array<{ id: string; status?: string; payment_id?: string | null; amount?: number }>>;
  cancelSubscription?: (input: {
    keyId: string;
    keySecret: string;
    gatewaySubscriptionId: string;
    cancelAtCycleEnd: boolean;
  }) => Promise<{ id: string; status?: string }>;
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

  async createPlan({ keyId, keySecret, period, interval, name, amountMinor, currency, description, notes }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/plans', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        period,
        interval,
        item: {
          name: name.slice(0, 120),
          amount: amountMinor,
          currency,
          description: description.slice(0, 250),
        },
        notes,
      }),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok || !json?.id) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to create Razorpay subscription plan.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_PLAN_FAILED', msg);
    }
    return json;
  },

  async createSubscription({ keyId, keySecret, planId, totalCount, customerNotify, notes }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch('https://api.razorpay.com/v1/subscriptions', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        plan_id: planId,
        total_count: totalCount,
        customer_notify: customerNotify,
        notes,
      }),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok || !json?.id) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to create Razorpay AutoPay subscription.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_SUBSCRIPTION_FAILED', msg);
    }
    return json;
  },

  async fetchSubscription({ keyId, keySecret, gatewaySubscriptionId }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(`https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(gatewaySubscriptionId)}`, {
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
    if (!res.ok || !json?.id) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to fetch Razorpay AutoPay subscription.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_SUBSCRIPTION_FETCH_FAILED', msg);
    }
    return json;
  },

  async fetchSubscriptionInvoices({ keyId, keySecret, gatewaySubscriptionId }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/invoices?subscription_id=${encodeURIComponent(gatewaySubscriptionId)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/json',
        },
      },
    );
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to query subscription invoices.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_INVOICES_FAILED', msg);
    }
    return Array.isArray(json?.items) ? json.items : [];
  },

  async cancelSubscription({ keyId, keySecret, gatewaySubscriptionId, cancelAtCycleEnd }) {
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const res = await fetch(
      `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(gatewaySubscriptionId)}/cancel`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          cancel_at_cycle_end: cancelAtCycleEnd ? 1 : 0,
        }),
      },
    );
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {}
    if (!res.ok || !json?.id) {
      const msg = sanitizeGatewayReason(json?.error?.description || json?.message || text) || 'Failed to cancel Razorpay AutoPay subscription.';
      throw new HttpError(res.status >= 500 ? 502 : 400, 'RAZORPAY_SUBSCRIPTION_CANCEL_FAILED', msg);
    }
    return json;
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

/**
 * Razorpay Subscription Checkout signature verification:
 * HMAC_SHA256(razorpay_payment_id + "|" + razorpay_subscription_id, keySecret)
 */
export function verifyRazorpaySubscriptionSignature(
  gatewayPaymentId: string,
  gatewaySubscriptionId: string,
  signature: string,
  keySecret: string,
): boolean {
  if (!gatewayPaymentId || !gatewaySubscriptionId || !signature || !keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${gatewayPaymentId}|${gatewaySubscriptionId}`)
    .digest();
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

  const autopay = Boolean(body?.autopay);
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
    ...(autopay ? { autopay: 'true' } : {}),
  };

  if (autopay) {
    const targetCacheKey =
      orderType === 'addon'
        ? `addon:${featureKey}:${billingCycle}`
        : `plan:${planCode}${proStoreOption ? `:${proStoreOption}` : ''}:${billingCycle}`;
    const cacheKey = `${keyId}:${targetCacheKey}`;

    const createPlanFn = hooks?.razorpay?.createPlan ?? defaultRazorpayAdapter.createPlan!;
    const createSubFn = hooks?.razorpay?.createSubscription ?? defaultRazorpayAdapter.createSubscription!;

    const createAndCachePlan = async (): Promise<string> => {
      const itemName =
        orderType === 'addon'
          ? `Atriowings Add-on: ${featureName || featureKey} (${billingCycle})`
          : `Atriowings ${planRow?.name || planCode}${proStoreOption ? ` (${proStoreOption} Stores)` : ''} (${billingCycle})`;
      const remotePlan = await createPlanFn({
        keyId,
        keySecret,
        period: billingCycle === 'yearly' ? 'yearly' : 'monthly',
        interval: 1,
        name: itemName,
        amountMinor,
        currency: 'INR',
        description: `${itemName} recurring subscription`,
        notes: { cacheKey: targetCacheKey },
      });
      await masterDb.exec(
        `INSERT INTO platform_razorpay_plans (id, cache_key, amount_minor, billing_cycle, razorpay_plan_id, created_at)
         VALUES (?, ?, ?, ?, ?, now())
         ON CONFLICT (cache_key, amount_minor) DO NOTHING`,
        [newId('rzpp'), cacheKey, amountMinor, billingCycle, remotePlan.id],
      );
      const insertedOrExisting = await masterDb.one<any>(
        `SELECT razorpay_plan_id FROM platform_razorpay_plans WHERE cache_key = ? AND amount_minor = ? LIMIT 1`,
        [cacheKey, amountMinor],
      );
      return String(insertedOrExisting?.razorpayPlanId ?? insertedOrExisting?.razorpay_plan_id ?? remotePlan.id);
    };

    const cachedPlan = await masterDb.one<any>(
      `SELECT razorpay_plan_id FROM platform_razorpay_plans WHERE cache_key = ? AND amount_minor = ? LIMIT 1`,
      [cacheKey, amountMinor],
    );
    const hadCachedPlan = Boolean(cachedPlan?.razorpayPlanId ?? cachedPlan?.razorpay_plan_id);
    let razorpayPlanId = hadCachedPlan
      ? String(cachedPlan?.razorpayPlanId ?? cachedPlan?.razorpay_plan_id)
      : await createAndCachePlan();

    const totalCount = billingCycle === 'yearly' ? 10 : 120;
    let remoteSub: { id: string; status?: string; short_url?: string };
    try {
      remoteSub = await createSubFn({
        keyId,
        keySecret,
        planId: razorpayPlanId,
        totalCount,
        customerNotify: 1,
        notes,
      });
    } catch (subErr: any) {
      if (hadCachedPlan && subErr instanceof HttpError && subErr.status === 400) {
        // Stale or revoked Razorpay plan ID -> purge cache, recreate plan cleanly, and retry once
        await masterDb.exec(
          `DELETE FROM platform_razorpay_plans WHERE cache_key = ? AND amount_minor = ?`,
          [cacheKey, amountMinor],
        );
        razorpayPlanId = await createAndCachePlan();
        remoteSub = await createSubFn({
          keyId,
          keySecret,
          planId: razorpayPlanId,
          totalCount,
          customerNotify: 1,
          notes,
        });
      } else {
        throw subErr;
      }
    }

    const metadata = {
      orderType,
      planCode,
      proStoreOption,
      billingCycle,
      isAutopay: true,
      razorpayPlanId,
      gatewaySubscriptionId: remoteSub.id,
      ...(featureKey ? { featureKey, featureName } : {}),
      createdBy: ctx.user?.id ?? null,
      createdByName: ctx.user?.name ?? null,
    };

    await masterDb.exec(
      `INSERT INTO platform_autopay_subscriptions (
        id, tenant_id, subscription_id, target_type, plan_code, pro_store_option,
        feature_key, feature_name, billing_cycle, amount_minor,
        razorpay_plan_id, razorpay_subscription_id, status, short_url, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?::jsonb, now(), now())`,
      [
        newId('subap'),
        tenantId,
        subscriptionId,
        orderType,
        planCode,
        proStoreOption,
        featureKey || null,
        featureName || null,
        billingCycle,
        amountMinor,
        razorpayPlanId,
        remoteSub.id,
        remoteSub.short_url ?? null,
        j(metadata),
      ],
    );

    await masterDb.exec(
      `INSERT INTO platform_payment_orders (
        id, tenant_id, subscription_id, plan_id, plan_code, pro_store_option,
        billing_cycle, amount_minor, currency,
        provider, provider_order_id, gateway, gateway_order_id, gateway_subscription_id, is_autopay,
        status, metadata, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'INR', 'razorpay', ?, 'razorpay', ?, ?, TRUE, 'created', ?::jsonb, now(), now())`,
      [
        orderId,
        tenantId,
        subscriptionId,
        planRow?.id || `plan_${planCode.toLowerCase()}`,
        planCode,
        proStoreOption,
        billingCycle,
        amountMinor,
        remoteSub.id,
        remoteSub.id,
        remoteSub.id,
        j(metadata),
      ],
    );

    return {
      success: true,
      orderId,
      gatewayOrderId: remoteSub.id,
      gatewaySubscriptionId: remoteSub.id,
      razorpayPlanId,
      checkoutMode: 'subscription' as const,
      isAutopay: true,
      gateway: 'razorpay' as const,
      keyId,
      amountMinor,
      currency: 'INR',
      orderType,
      planCode,
      planName: planRow?.name || planCode,
      proStoreOption,
      billingCycle,
      featureKey: featureKey || null,
      featureName,
    };
  }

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
    gatewaySubscriptionId: null,
    razorpayPlanId: null,
    checkoutMode: 'order' as const,
    isAutopay: false,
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

    // If this order initiated a Razorpay AutoPay subscription, activate it & supersede any previous mandate for the same target
    const gatewaySubscriptionId = String(
      order.gatewaySubscriptionId ?? order.gateway_subscription_id ?? metadata.gatewaySubscriptionId ?? '',
    ).trim();
    const isAutopayOrder = Boolean(order.isAutopay ?? order.is_autopay ?? metadata.isAutopay) && Boolean(gatewaySubscriptionId);
    const oldMandateIdsToCancel: string[] = [];

    if (isAutopayOrder) {
      const targetFeatureKey = orderType === 'addon' ? String(metadata.featureKey || '').trim() : null;
      const oldRows = await q.query<any>(
        orderType === 'addon'
          ? `SELECT id, razorpay_subscription_id FROM platform_autopay_subscriptions
             WHERE tenant_id = ? AND target_type = 'addon' AND feature_key = ?
               AND razorpay_subscription_id <> ? AND status IN ('created','authenticated','active','pending','halted')`
          : `SELECT id, razorpay_subscription_id FROM platform_autopay_subscriptions
             WHERE tenant_id = ? AND target_type = 'plan'
               AND razorpay_subscription_id <> ? AND status IN ('created','authenticated','active','pending','halted')`,
        orderType === 'addon'
          ? [params.tenantId, targetFeatureKey, gatewaySubscriptionId]
          : [params.tenantId, gatewaySubscriptionId],
      );
      for (const r of oldRows) {
        if (r.razorpaySubscriptionId || r.razorpay_subscription_id) {
          oldMandateIdsToCancel.push(String(r.razorpaySubscriptionId ?? r.razorpay_subscription_id));
        }
      }
      if (oldRows.length > 0) {
        await q.exec(
          orderType === 'addon'
            ? `UPDATE platform_autopay_subscriptions
               SET status = 'cancelled', cancel_at_cycle_end = FALSE, updated_at = now()
               WHERE tenant_id = ? AND target_type = 'addon' AND feature_key = ?
                 AND razorpay_subscription_id <> ? AND status IN ('created','authenticated','active','pending','halted')`
            : `UPDATE platform_autopay_subscriptions
               SET status = 'cancelled', cancel_at_cycle_end = FALSE, updated_at = now()
               WHERE tenant_id = ? AND target_type = 'plan'
                 AND razorpay_subscription_id <> ? AND status IN ('created','authenticated','active','pending','halted')`,
          orderType === 'addon'
            ? [params.tenantId, targetFeatureKey, gatewaySubscriptionId]
            : [params.tenantId, gatewaySubscriptionId],
        );
      }

      const cycleDays = billingCycle === 'yearly' ? 365 : 30;
      const nextEnd = new Date(now.getTime() + cycleDays * 86_400_000).toISOString();
      await q.exec(
        `UPDATE platform_autopay_subscriptions
         SET status = 'active',
             charge_count = GREATEST(charge_count, 1),
             last_payment_id = COALESCE(?, last_payment_id),
             last_charged_at = COALESCE(last_charged_at, now()),
             current_start = COALESCE(current_start, now()),
             current_end = COALESCE(current_end, ?::timestamptz),
             cancel_at_cycle_end = FALSE,
             updated_at = now()
         WHERE razorpay_subscription_id = ? AND tenant_id = ?`,
        [paymentRef, nextEnd, gatewaySubscriptionId, params.tenantId],
      );
    }

    return {
      alreadyProcessed: false,
      order: updatedOrder,
      oldMandateIdsToCancel,
    };
  });

  if (Array.isArray((txResult as any).oldMandateIdsToCancel) && (txResult as any).oldMandateIdsToCancel.length > 0) {
    const { keyId, keySecret } = getPlatformRazorpayConfig();
    const cancelFn = hooks?.razorpay?.cancelSubscription ?? defaultRazorpayAdapter.cancelSubscription;
    if (keyId && keySecret && cancelFn) {
      for (const oldSubId of (txResult as any).oldMandateIdsToCancel) {
        await cancelFn({ keyId, keySecret, gatewaySubscriptionId: oldSubId, cancelAtCycleEnd: false }).catch(() => {});
      }
    }
  }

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

  const gatewaySubscriptionId = String(body?.razorpay_subscription_id || body?.gatewaySubscriptionId || '').trim();
  const gatewayOrderId = String(body?.razorpay_order_id || body?.gatewayOrderId || '').trim();
  const gatewayPaymentId = String(body?.razorpay_payment_id || body?.gatewayPaymentId || '').trim();
  const signature = String(body?.razorpay_signature || body?.signature || '').trim();

  if (gatewaySubscriptionId) {
    if (!gatewayPaymentId || !signature) {
      throw bad('Missing razorpay_subscription_id, razorpay_payment_id, or razorpay_signature.', 'MISSING_PAYMENT_PROOF');
    }
    if (!verifyRazorpaySubscriptionSignature(gatewayPaymentId, gatewaySubscriptionId, signature, keySecret)) {
      throw bad('Invalid Razorpay subscription signature. AutoPay mandate was not verified.', 'INVALID_PAYMENT_SIGNATURE');
    }
    return markTenantPaymentVerifiedAndProvision(
      masterDb,
      {
        tenantId,
        gatewayOrderId: gatewaySubscriptionId,
        gatewayPaymentId,
        performedBy: ctx.user?.id ?? null,
        performedByName: ctx.user?.name ?? 'Owner',
        source: 'verify_api',
        notes: `Razorpay AutoPay subscription verified (${gatewaySubscriptionId})`,
      },
      hooks,
    );
  }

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
  const gatewaySubscriptionId = order.gatewaySubscriptionId ?? order.gateway_subscription_id ?? null;
  const isAutopayOrder = Boolean(order.isAutopay ?? order.is_autopay) || Boolean(gatewaySubscriptionId);
  if (order.status === 'created' && gatewayOrderId) {
    const { keyId, keySecret } = getPlatformRazorpayConfig();
    if (keyId && keySecret) {
      try {
        if (isAutopayOrder && gatewaySubscriptionId) {
          const fetchSubFn = hooks?.razorpay?.fetchSubscription ?? defaultRazorpayAdapter.fetchSubscription;
          const fetchInvFn = hooks?.razorpay?.fetchSubscriptionInvoices ?? defaultRazorpayAdapter.fetchSubscriptionInvoices;
          const [subInfo, invList] = await Promise.all([
            fetchSubFn ? fetchSubFn({ keyId, keySecret, gatewaySubscriptionId }) : Promise.resolve(null),
            fetchInvFn ? fetchInvFn({ keyId, keySecret, gatewaySubscriptionId }).catch(() => []) : Promise.resolve([]),
          ]);
          const paidInv = Array.isArray(invList)
            ? invList.find((inv) => String(inv.status || '').toLowerCase() === 'paid' || Boolean(inv.payment_id))
            : null;
          const remoteSt = String(subInfo?.status || '').toLowerCase();
          if (remoteSt === 'authenticated' || remoteSt === 'active' || paidInv) {
            const verified = await markTenantPaymentVerifiedAndProvision(
              masterDb,
              {
                tenantId,
                gatewayOrderId: gatewaySubscriptionId,
                gatewayPaymentId: paidInv?.payment_id || `sub_${gatewaySubscriptionId}`,
                performedBy: ctx.user?.id ?? null,
                performedByName: ctx.user?.name ?? 'System Reconciliation',
                source: 'reconcile_api',
                notes: `Reconciled Razorpay AutoPay subscription ${gatewaySubscriptionId} during status poll`,
              },
              hooks,
            );
            return {
              success: true,
              orderId: verified.order.id,
              gatewayOrderId: gatewaySubscriptionId,
              gatewayPaymentId: paidInv?.payment_id || null,
              status: 'paid',
              paymentVerified: true,
              reconciled: true,
              provisioningStatus: verified.provisioningStatus,
              subscription: verified.subscription,
            };
          }
        } else {
          const fetchPayments = hooks?.razorpay?.fetchOrderPayments ?? defaultRazorpayAdapter.fetchOrderPayments;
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
  const subscriptionEntity = payload?.payload?.subscription?.entity;

  const headerEventId = ctx.req.headers['x-razorpay-event-id'];
  const rawEventId = Array.isArray(headerEventId) ? headerEventId[0] : headerEventId;
  const digest = crypto.createHash('sha256').update(ctx.raw).digest('hex').slice(0, 16);
  const eventId = String(
    rawEventId ||
      payload?.id ||
      `${eventType || 'unknown'}:${paymentEntity?.id || subscriptionEntity?.id || orderEntity?.id || refundEntity?.id || digest}`,
  ).trim();

  const gatewayOrderId = String(paymentEntity?.order_id || orderEntity?.id || '').trim();
  const gatewayPaymentId = String(paymentEntity?.id || refundEntity?.payment_id || '').trim();
  const gatewaySubscriptionId = String(
    subscriptionEntity?.id || paymentEntity?.subscription_id || '',
  ).trim();

  let order: any = null;
  if (gatewayOrderId) {
    order = await masterDb.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE gateway_order_id = ? OR provider_order_id = ?
       LIMIT 1`,
      [gatewayOrderId, gatewayOrderId],
    );
  }
  if (!order && gatewaySubscriptionId) {
    order = await masterDb.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE gateway_subscription_id = ? OR gateway_order_id = ?
       ORDER BY created_at DESC LIMIT 1`,
      [gatewaySubscriptionId, gatewaySubscriptionId],
    );
  }
  if (!order && gatewayPaymentId) {
    order = await masterDb.one<any>(
      `SELECT * FROM platform_payment_orders
       WHERE gateway_payment_id = ? OR provider_payment_id = ?
       LIMIT 1`,
      [gatewayPaymentId, gatewayPaymentId],
    );
  }

  let autopaySub: any = null;
  if (gatewaySubscriptionId) {
    autopaySub = await masterDb.one<any>(
      `SELECT * FROM platform_autopay_subscriptions WHERE razorpay_subscription_id = ? LIMIT 1`,
      [gatewaySubscriptionId],
    );
  }

  if ((eventType === 'payment.captured' || eventType === 'order.paid') && order) {
    const orderAmountMinor = Number(order.amountMinor ?? order.amount_minor ?? 0);
    const webhookAmount = Number(paymentEntity?.amount ?? orderEntity?.amount ?? orderAmountMinor);
    if (Number.isFinite(webhookAmount) && webhookAmount < orderAmountMinor) {
      throw bad('Webhook payment amount is less than the platform order amount.', 'AMOUNT_MISMATCH');
    }
  }

  const resolvedTenantForEvent =
    (autopaySub ? (autopaySub.tenantId ?? autopaySub.tenant_id) : null) ||
    (order ? (order.tenantId ?? order.tenant_id) : null);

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
      resolvedTenantForEvent,
      ctx.raw.toString('utf8'),
    ],
  );

  if (!inserted) {
    return { success: true, deduplicated: true, eventId, eventType };
  }

  if (!order && !autopaySub) {
    return { success: true, ignored: true, reason: 'Order does not belong to platform SaaS billing', eventId, eventType };
  }

  const tenantId = String(resolvedTenantForEvent);

  try {
    if (eventType.startsWith('subscription.') && autopaySub) {
      const subStartIso = subscriptionEntity?.current_start
        ? new Date(Number(subscriptionEntity.current_start) * 1000).toISOString()
        : null;
      const subEndIso = subscriptionEntity?.current_end
        ? new Date(Number(subscriptionEntity.current_end) * 1000).toISOString()
        : null;

      if (eventType === 'subscription.charged') {
        const lastPay = String(autopaySub.lastPaymentId ?? autopaySub.last_payment_id ?? '').trim();
        if (gatewayPaymentId && lastPay && lastPay === gatewayPaymentId) {
          return { success: true, processed: true, alreadyProcessed: true, eventId, eventType };
        }

        const webhookAmount = Number(
          paymentEntity?.amount ?? autopaySub.amountMinor ?? autopaySub.amount_minor ?? 0,
        );
        const expectedAmount = Number(autopaySub.amountMinor ?? autopaySub.amount_minor ?? 0);
        if (expectedAmount > 0 && Number.isFinite(webhookAmount) && webhookAmount < expectedAmount) {
          throw bad('Subscription charge amount is less than expected amount.', 'AMOUNT_MISMATCH');
        }

        // First cycle if initial checkout order is still 'created' -> verify & provision
        if (order && order.status === 'created') {
          const result = await markTenantPaymentVerifiedAndProvision(
            masterDb,
            {
              tenantId,
              gatewayOrderId: order.gatewayOrderId ?? order.gateway_order_id ?? gatewaySubscriptionId,
              gatewayPaymentId: gatewayPaymentId || null,
              performedBy: null,
              performedByName: 'Razorpay AutoPay Webhook',
              source: 'webhook',
              notes: `AutoPay activated via ${eventType} (${gatewaySubscriptionId})`,
            },
            hooks,
          );
          if (subStartIso || subEndIso) {
            await masterDb.exec(
              `UPDATE platform_autopay_subscriptions
               SET current_start = COALESCE(?::timestamptz, current_start),
                   current_end = COALESCE(?::timestamptz, current_end),
                   updated_at = now()
               WHERE id = ?`,
              [subStartIso, subEndIso, autopaySub.id],
            );
          }
          return {
            success: true,
            processed: true,
            eventId,
            eventType,
            alreadyProcessed: result.alreadyProcessed,
            provisioningStatus: result.provisioningStatus,
          };
        }

        // Subsequent recurring AutoPay cycle -> auto-extend base plan or add-on!
        const renewalResult = await applyAutopayRenewalCycle(masterDb, autopaySub.id, {
          gatewayPaymentId: gatewayPaymentId || `ap_${eventId}`,
          amountMinor: webhookAmount || expectedAmount,
          currentStartIso: subStartIso,
          currentEndIso: subEndIso,
          eventId,
        });
        return {
          success: true,
          processed: true,
          eventId,
          eventType,
          ...renewalResult,
        };
      }

      if (eventType === 'subscription.authenticated' || eventType === 'subscription.activated') {
        await masterDb.exec(
          `UPDATE platform_autopay_subscriptions
           SET status = ?,
               current_start = COALESCE(?::timestamptz, current_start),
               current_end = COALESCE(?::timestamptz, current_end),
               updated_at = now()
           WHERE id = ?`,
          [
            eventType === 'subscription.authenticated' ? 'authenticated' : 'active',
            subStartIso,
            subEndIso,
            autopaySub.id,
          ],
        );
        if (order && order.status === 'created' && gatewayPaymentId) {
          await markTenantPaymentVerifiedAndProvision(
            masterDb,
            {
              tenantId,
              gatewayOrderId: order.gatewayOrderId ?? order.gateway_order_id ?? gatewaySubscriptionId,
              gatewayPaymentId,
              performedBy: null,
              performedByName: 'Razorpay AutoPay Webhook',
              source: 'webhook',
              notes: `AutoPay ${eventType} (${gatewaySubscriptionId})`,
            },
            hooks,
          );
        } else {
          invalidateSubscriptionCache(tenantId);
        }
        return { success: true, processed: true, eventId, eventType };
      }

      if (
        eventType === 'subscription.pending' ||
        eventType === 'subscription.halted' ||
        eventType === 'subscription.cancelled' ||
        eventType === 'subscription.completed'
      ) {
        const nextStatus = eventType.replace('subscription.', '');
        await masterDb.exec(
          `UPDATE platform_autopay_subscriptions
           SET status = ?,
               cancel_at_cycle_end = CASE WHEN ? IN ('cancelled','completed') THEN FALSE ELSE cancel_at_cycle_end END,
               updated_at = now()
           WHERE id = ?`,
          [nextStatus, nextStatus, autopaySub.id],
        );
        const subRow = await masterDb.one<any>(
          'SELECT id, plan_id, status, billing_cycle FROM customer_subscriptions WHERE tenant_id = ? LIMIT 1',
          [tenantId],
        );
        if (subRow) {
          const targetType = (autopaySub.targetType ?? autopaySub.target_type) === 'addon' ? 'addon' : 'plan';
          const featureKey = autopaySub.featureKey ?? autopaySub.feature_key ?? null;
          const featureName = autopaySub.featureName ?? autopaySub.feature_name ?? null;
          await masterDb.exec(
            `INSERT INTO subscription_history (
              id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
              previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
              feature_key, feature_label, performed_by_name, notes
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'Razorpay AutoPay Webhook', ?)`,
            [
              newId('subh'),
              subRow.id,
              tenantId,
              `autopay_${nextStatus}`,
              subRow.planId ?? subRow.plan_id,
              subRow.planId ?? subRow.plan_id,
              subRow.status,
              subRow.status,
              autopaySub.billingCycle ?? autopaySub.billing_cycle ?? 'monthly',
              nextStatus === 'halted' || nextStatus === 'pending' ? 'failed' : 'paid',
              gatewaySubscriptionId,
              targetType === 'addon' ? featureKey : null,
              targetType === 'addon' ? `Add-on: ${featureName || featureKey}` : null,
              `Razorpay AutoPay ${eventType} (${gatewaySubscriptionId})`,
            ],
          );
        }
        invalidateSubscriptionCache(tenantId);
        return { success: true, processed: true, eventId, eventType, autopayStatus: nextStatus };
      }
    }

    if ((eventType === 'payment.captured' || eventType === 'order.paid') && order) {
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

    if (eventType === 'payment.failed' && order) {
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

    if ((eventType === 'refund.created' || eventType === 'refund.processed' || eventType === 'payment.refunded') && order) {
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

async function applyAutopayRenewalCycle(
  masterDb: DB,
  autopayId: string,
  charge: {
    gatewayPaymentId: string;
    amountMinor: number;
    currentStartIso: string | null;
    currentEndIso: string | null;
    eventId: string;
  },
): Promise<{ alreadyProcessed: boolean; targetType?: 'plan' | 'addon'; renewedUntil?: string }> {
  const result = await masterDb.tx(async (q: Queryable) => {
    const ap = await q.one<any>(
      `SELECT * FROM platform_autopay_subscriptions WHERE id = ? FOR UPDATE`,
      [autopayId],
    );
    if (!ap) throw notFound('AutoPay Subscription');
    const tenantId = String(ap.tenantId ?? ap.tenant_id);
    const lastPay = String(ap.lastPaymentId ?? ap.last_payment_id ?? '').trim();
    if (lastPay && lastPay === charge.gatewayPaymentId) {
      return { alreadyProcessed: true as const, tenantId };
    }

    const subRow = await q.one<any>(
      `SELECT * FROM customer_subscriptions WHERE tenant_id = ? FOR UPDATE`,
      [tenantId],
    );
    if (!subRow) throw notFound('Subscription');

    const now = new Date();
    const billingCycle: BillingCycle = (ap.billingCycle ?? ap.billing_cycle) === 'yearly' ? 'yearly' : 'monthly';
    const targetType: 'plan' | 'addon' = (ap.targetType ?? ap.target_type) === 'addon' ? 'addon' : 'plan';
    const durationDays = billingCycle === 'yearly' ? 365 : 30;
    let renewedUntilIso = now.toISOString();

    if (targetType === 'addon') {
      const featureKey = String(ap.featureKey ?? ap.feature_key ?? '').trim();
      const featureDef = PLAN_FEATURES.find((f) => f.key === featureKey);
      const featureLabel = `Add-on: ${featureDef?.name || ap.featureName || ap.feature_name || featureKey}`;

      const latestActive = await q.one<any>(
        `SELECT expiry_date FROM subscription_addon_requests
         WHERE tenant_id = ? AND feature_key = ? AND status = 'approved' AND expiry_date > now()
         ORDER BY expiry_date DESC LIMIT 1`,
        [tenantId, featureKey],
      );
      const activeExpiry = latestActive?.expiryDate ?? latestActive?.expiry_date
        ? new Date(latestActive.expiryDate ?? latestActive.expiry_date)
        : null;
      const baseExpiry = activeExpiry && activeExpiry.getTime() > now.getTime() ? activeExpiry : now;
      const nextExpiry = new Date(baseExpiry.getTime() + durationDays * 86_400_000);
      renewedUntilIso = nextExpiry.toISOString();

      await q.exec(
        `INSERT INTO subscription_addon_requests (
          id, subscription_id, tenant_id, feature_key, feature_name, plan_code,
          billing_cycle, amount_minor, status, payment_ref, notes,
          start_date, expiry_date,
          requested_by_name, reviewed_by_name, reviewed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, 'AutoPay Renewal', 'Razorpay AutoPay', now(), now(), now())`,
        [
          newId('addon'),
          subRow.id,
          tenantId,
          featureKey,
          featureDef?.name || ap.featureName || ap.feature_name || featureKey,
          String(ap.planCode ?? ap.plan_code ?? 'STANDARD').toUpperCase(),
          billingCycle,
          charge.amountMinor,
          charge.gatewayPaymentId,
          `Auto-renewed via Razorpay AutoPay (${ap.razorpaySubscriptionId ?? ap.razorpay_subscription_id})`,
          now.toISOString(),
          renewedUntilIso,
        ],
      );

      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          start_date, expiry_date, performed_by_name, feature_key, feature_label, notes
        ) VALUES (?, ?, ?, 'autopay_addon_renewed', ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, 'Razorpay AutoPay', ?, ?, ?)`,
        [
          newId('subh'),
          subRow.id,
          tenantId,
          subRow.planId ?? subRow.plan_id,
          subRow.planId ?? subRow.plan_id,
          subRow.status,
          subRow.status,
          billingCycle,
          charge.amountMinor,
          charge.gatewayPaymentId,
          now.toISOString(),
          renewedUntilIso,
          featureKey,
          featureLabel,
          `AutoPay auto-debit succeeded (${charge.gatewayPaymentId}) for ${featureLabel}`,
        ],
      );
    } else {
      const planCode = String(ap.planCode ?? ap.plan_code ?? 'STANDARD').toUpperCase();
      let planRow = await q.one<any>('SELECT * FROM subscription_plans WHERE upper(code) = ? LIMIT 1', [planCode]);
      if (!planRow) {
        planRow = { id: subRow.planId ?? subRow.plan_id, code: planCode };
      }
      const rawProOpt = ap.proStoreOption ?? ap.pro_store_option ?? null;
      const proStoreOption = planCode === 'PRO' ? (Number(rawProOpt) === 5 ? 5 : 3) : null;
      const existingStart = subRow.startDate ?? subRow.start_date ? new Date(subRow.startDate ?? subRow.start_date) : null;
      const existingExpiry = subRow.expiryDate ?? subRow.expiry_date ? new Date(subRow.expiryDate ?? subRow.expiry_date) : null;
      const baseExpiry = existingExpiry && existingExpiry.getTime() > now.getTime() ? existingExpiry : now;
      const newExpiry = new Date(baseExpiry.getTime() + durationDays * 86_400_000);
      const newStart = existingStart && existingExpiry && existingExpiry.getTime() > now.getTime() ? existingStart : now;
      renewedUntilIso = newExpiry.toISOString();

      await q.exec(
        `UPDATE customer_subscriptions
         SET plan_id = ?,
             pro_store_option = ?,
             billing_cycle = ?,
             start_date = ?,
             expiry_date = ?,
             status = 'active',
             payment_status = 'paid',
             updated_at = now()
         WHERE tenant_id = ?`,
        [planRow.id, proStoreOption, billingCycle, newStart.toISOString(), renewedUntilIso, tenantId],
      );

      await q.exec(
        `UPDATE tenants
         SET subscription_plan = ?,
             plan = ?,
             pro_store_option = ?,
             subscription_status = 'active',
             payment_status = 'paid',
             updated_at = now()
         WHERE id = ?`,
        [planCode, planCode.toLowerCase(), proStoreOption, tenantId],
      );

      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          start_date, expiry_date, performed_by_name, notes
        ) VALUES (?, ?, ?, 'autopay_plan_renewed', ?, ?, ?, 'active', ?, ?, 'paid', ?, ?, ?, 'Razorpay AutoPay', ?)`,
        [
          newId('subh'),
          subRow.id,
          tenantId,
          subRow.planId ?? subRow.plan_id,
          planRow.id,
          subRow.status,
          billingCycle,
          charge.amountMinor,
          charge.gatewayPaymentId,
          newStart.toISOString(),
          renewedUntilIso,
          `AutoPay auto-debit succeeded (${charge.gatewayPaymentId}) for ${planCode} (${billingCycle})`,
        ],
      );
    }

    await q.exec(
      `UPDATE platform_autopay_subscriptions
       SET status = 'active',
           charge_count = charge_count + 1,
           last_payment_id = ?,
           last_charged_at = now(),
           current_start = COALESCE(?::timestamptz, now()),
           current_end = COALESCE(?::timestamptz, ?::timestamptz),
           updated_at = now()
       WHERE id = ?`,
      [charge.gatewayPaymentId, charge.currentStartIso, charge.currentEndIso, renewedUntilIso, autopayId],
    );

    return {
      alreadyProcessed: false as const,
      tenantId,
      targetType,
      renewedUntil: renewedUntilIso,
    };
  });

  invalidateSubscriptionCache(result.tenantId);
  return {
    alreadyProcessed: result.alreadyProcessed,
    targetType: result.targetType,
    renewedUntil: result.renewedUntil,
  };
}

export async function cancelAutopaySubscription(
  masterDb: DB,
  ctx: Ctx,
  body: any,
  hooks?: PlatformBillingTestHooks,
) {
  const tenantId = assertPlatformBillingOwner(ctx.user, body?.tenantId);
  const autopayId = body?.autopayId ? String(body.autopayId).trim() : '';
  const rzpSubId = body?.razorpaySubscriptionId ? String(body.razorpaySubscriptionId).trim() : '';
  const cancelAtCycleEnd = body?.cancelAtCycleEnd !== false;

  if (!autopayId && !rzpSubId) {
    throw bad('autopayId or razorpaySubscriptionId is required.', 'MISSING_AUTOPAY_ID');
  }

  const row = await masterDb.one<any>(
    autopayId
      ? `SELECT * FROM platform_autopay_subscriptions WHERE id = ? AND tenant_id = ? LIMIT 1`
      : `SELECT * FROM platform_autopay_subscriptions WHERE razorpay_subscription_id = ? AND tenant_id = ? LIMIT 1`,
    [autopayId || rzpSubId, tenantId],
  );
  if (!row) throw notFound('AutoPay subscription');

  const gatewaySubId = String(row.razorpaySubscriptionId ?? row.razorpay_subscription_id);
  const { keyId, keySecret } = getPlatformRazorpayConfig();
  const cancelFn = hooks?.razorpay?.cancelSubscription ?? defaultRazorpayAdapter.cancelSubscription;
  if (keyId && keySecret && cancelFn && !['cancelled', 'completed'].includes(String(row.status || '').toLowerCase())) {
    await cancelFn({
      keyId,
      keySecret,
      gatewaySubscriptionId: gatewaySubId,
      cancelAtCycleEnd,
    });
  }

  const nextStatus = cancelAtCycleEnd ? String(row.status || 'active') : 'cancelled';
  await masterDb.exec(
    `UPDATE platform_autopay_subscriptions
     SET status = ?,
         cancel_at_cycle_end = ?,
         updated_at = now()
     WHERE id = ?`,
    [nextStatus, cancelAtCycleEnd, row.id],
  );

  const subRow = await masterDb.one<any>(
    'SELECT id, plan_id, status FROM customer_subscriptions WHERE tenant_id = ? LIMIT 1',
    [tenantId],
  );
  if (subRow) {
    const targetType = (row.targetType ?? row.target_type) === 'addon' ? 'addon' : 'plan';
    const featureKey = row.featureKey ?? row.feature_key ?? null;
    const featureName = row.featureName ?? row.feature_name ?? null;
    await masterDb.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
        previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
        feature_key, feature_label, performed_by, performed_by_name, notes
      ) VALUES (?, ?, ?, 'autopay_cancelled', ?, ?, ?, ?, ?, 0, 'paid', ?, ?, ?, ?, ?, ?)`,
      [
        newId('subh'),
        subRow.id,
        tenantId,
        subRow.planId ?? subRow.plan_id,
        subRow.planId ?? subRow.plan_id,
        subRow.status,
        subRow.status,
        row.billingCycle ?? row.billing_cycle ?? 'monthly',
        gatewaySubId,
        targetType === 'addon' ? featureKey : null,
        targetType === 'addon' ? `Add-on: ${featureName || featureKey}` : null,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Owner',
        cancelAtCycleEnd
          ? `AutoPay auto-renewal turned off (${gatewaySubId}); current paid cycle remains active until expiry`
          : `AutoPay mandate cancelled immediately (${gatewaySubId})`,
      ],
    );
  }

  invalidateSubscriptionCache(tenantId);
  const subscription = await getTenantSubscription(masterDb, tenantId, {
    skipCache: true,
    includeHistory: true,
  });

  return {
    success: true,
    autopayId: row.id,
    razorpaySubscriptionId: gatewaySubId,
    cancelAtCycleEnd,
    subscription,
  };
}
