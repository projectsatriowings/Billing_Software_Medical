// server/src/services/subscriptionService.ts
import {
  DEFAULT_PLANS,
  PLAN_FEATURES,
  buildFeatureAddonPriceMap,
  getAddonDurationDays,
  getFeatureAddonMonthlyPriceMinor,
  getPlanLimits,
  getPlanPriceMinor,
  isUnlimitedPlanLimit,
  type AutopaySubscriptionView,
  type BillingCycle,
  type CustomerSubscriptionView,
  type FeatureAddonRequest,
  type PaymentStatus,
  type PlanLimits,
  type SubscriptionHistoryEntry,
  type SubscriptionPlan,
  type SubscriptionStatus,
} from '../../../shared/plans.ts';
import { j, type DB, type Queryable } from '../db/index.ts';
import { DEVELOPER_PLATFORM_TENANT_ID, syncUserToDirectory } from '../db/tenantManager.ts';
import { env } from '../env.ts';
import { bad, forbidden, notFound, type Ctx } from '../http.ts';
import { hashPassword, newId } from '../security.ts';
import { isNeonProvisioningConfigured } from './neonService.ts';
import { provisionTenantDatabase } from './tenantProvisioningService.ts';

const subCache = new Map<string, { data: CustomerSubscriptionView; cachedAt: number }>();
const SUB_CACHE_TTL_MS = 10_000;

export function invalidateSubscriptionCache(tenantId?: string) {
  if (tenantId) subCache.delete(tenantId);
  else subCache.clear();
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

export async function ensureDeveloperPlatformAccount(db: DB): Promise<void> {
  const devEmail = String(env.developerEmail || 'developer@billing.local').trim().toLowerCase();
  const devPassword = String(env.developerPassword || 'Password123!');

  await db.exec(
    `INSERT INTO tenants (id, name, shop_name, owner_name, email, owner_email, business_type, subscription_plan, subscription_status, payment_status, provisioning_status)
     VALUES (?, 'A2Z Billing SaaS', 'A2Z Billing SaaS', 'Developer Admin', ?, ?, 'retail', 'PREMIUM', 'active', 'paid', 'active')
     ON CONFLICT (id) DO NOTHING`,
    [DEVELOPER_PLATFORM_TENANT_ID, devEmail, devEmail],
  ).catch(() => {});

  const existingDev = await db.one<{ id: string; email: string }>(
    "SELECT id, email FROM users WHERE role = 'developer' OR lower(email) = ? LIMIT 1",
    [devEmail],
  );

  if (!existingDev) {
    const pwHash = hashPassword(devPassword);
    await db.exec(
      `INSERT INTO users (id, tenant_id, name, email, username, password_hash, role, active, status)
       VALUES ('u_platform_developer', ?, 'Developer Admin', ?, 'developer', ?, 'developer', TRUE, 'ACTIVE')
       ON CONFLICT (id) DO NOTHING`,
      [DEVELOPER_PLATFORM_TENANT_ID, devEmail, pwHash],
    );
    await syncUserToDirectory(db, {
      tenantId: DEVELOPER_PLATFORM_TENANT_ID,
      userId: 'u_platform_developer',
      email: devEmail,
      username: 'developer',
      employeeCode: 'u_platform_developer',
      role: 'developer',
      active: true,
    });
  } else {
    await syncUserToDirectory(db, {
      tenantId: DEVELOPER_PLATFORM_TENANT_ID,
      userId: existingDev.id,
      email: existingDev.email || devEmail,
      username: 'developer',
      employeeCode: existingDev.id,
      role: 'developer',
      active: true,
    });
  }
}

export async function seedDefaultPlans(db: DB): Promise<void> {
  for (const p of DEFAULT_PLANS) {
    await db.exec(
      `INSERT INTO subscription_plans (id, code, name, description, monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor, duration_days, features, active, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?)
       ON CONFLICT (code) DO UPDATE SET
         features = ?::jsonb || COALESCE(subscription_plans.features, '{}'::jsonb)`,
      [
        p.id,
        p.code,
        p.name,
        p.description,
        p.monthlyPriceMinor,
        p.yearlyPriceMinor,
        p.proFiveMonthlyPriceMinor ?? null,
        p.proFiveYearlyPriceMinor ?? null,
        p.durationDays,
        j(p.features),
        p.active,
        p.sortOrder,
        j(p.features),
      ],
    );
  }
}

function mapPlanRow(r: any): SubscriptionPlan {
  const code = String(r.code || 'STANDARD').toUpperCase();
  const dbFeatures = parseJsonObj<Record<string, boolean>>(r.features, {});
  const defaultPlan = DEFAULT_PLANS.find((dp) => dp.code === code);
  const defaultFeatures = defaultPlan?.features || {};
  const features = { ...defaultFeatures, ...dbFeatures };
  const rawFiveMonthly = r.proFiveMonthlyPriceMinor ?? r.pro_five_monthly_price_minor;
  const rawFiveYearly = r.proFiveYearlyPriceMinor ?? r.pro_five_yearly_price_minor;
  return {
    id: r.id,
    code,
    name: r.name,
    description: r.description ?? '',
    monthlyPriceMinor: Number(r.monthlyPriceMinor ?? r.monthly_price_minor ?? 0),
    yearlyPriceMinor: Number(r.yearlyPriceMinor ?? r.yearly_price_minor ?? 0),
    proFiveMonthlyPriceMinor:
      rawFiveMonthly != null
        ? Number(rawFiveMonthly)
        : code === 'PRO'
          ? (defaultPlan?.proFiveMonthlyPriceMinor ?? null)
          : null,
    proFiveYearlyPriceMinor:
      rawFiveYearly != null
        ? Number(rawFiveYearly)
        : code === 'PRO'
          ? (defaultPlan?.proFiveYearlyPriceMinor ?? null)
          : null,
    durationDays: Number(r.durationDays ?? r.duration_days ?? 30),
    features,
    limits: getPlanLimits(code, null, null),
    active: Boolean(r.active),
    sortOrder: Number(r.sortOrder ?? r.sort_order ?? 0),
    createdAt: r.createdAt ?? r.created_at,
    updatedAt: r.updatedAt ?? r.updated_at,
  };
}

export async function listPlans(db: DB, includeInactive = false): Promise<SubscriptionPlan[]> {
  await seedDefaultPlans(db);
  const rows = await db.query<any>(
    `SELECT * FROM subscription_plans ${includeInactive ? '' : 'WHERE active = TRUE'} ORDER BY sort_order ASC, created_at ASC`,
  );
  return rows.map(mapPlanRow);
}

export async function getFeatureAddonPrices(db: DB): Promise<Record<string, number>> {
  try {
    const rows = await db.query<any>('SELECT feature_key, monthly_price_minor FROM subscription_feature_prices');
    const overrides: Record<string, number> = {};
    for (const r of rows) {
      const k = r.featureKey ?? r.feature_key;
      const v = Number(r.monthlyPriceMinor ?? r.monthly_price_minor ?? 0);
      if (k && Number.isFinite(v) && v >= 0) {
        overrides[String(k)] = Math.round(v);
      }
    }
    return buildFeatureAddonPriceMap(overrides);
  } catch {
    return buildFeatureAddonPriceMap();
  }
}

export async function updateFeatureAddonPrices(
  db: DB,
  ctx: Ctx,
  body: any,
): Promise<Record<string, number>> {
  const validKeys = new Set(PLAN_FEATURES.map((f) => f.key));
  const rawMinor = body?.prices && typeof body.prices === 'object' ? body.prices : {};
  const rawRupees = body?.pricesRupees && typeof body.pricesRupees === 'object' ? body.pricesRupees : {};

  const updates: Array<[string, number]> = [];
  for (const [key, val] of Object.entries(rawMinor)) {
    if (!validKeys.has(key)) continue;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) {
      throw bad(`Invalid add-on price for ${key}. Must be zero or positive.`, 'INVALID_PRICE');
    }
    updates.push([key, Math.round(n)]);
  }
  for (const [key, val] of Object.entries(rawRupees)) {
    if (!validKeys.has(key)) continue;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) {
      throw bad(`Invalid add-on price for ${key}. Must be zero or positive.`, 'INVALID_PRICE');
    }
    updates.push([key, Math.round(n * 100)]);
  }

  if (updates.length === 0) {
    throw bad('No valid feature add-on prices supplied.', 'VALIDATION');
  }

  await db.tx(async (q) => {
    for (const [key, minor] of updates) {
      await q.exec(
        `INSERT INTO subscription_feature_prices (feature_key, monthly_price_minor, updated_by, updated_by_name, updated_at)
         VALUES (?, ?, ?, ?, now())
         ON CONFLICT (feature_key) DO UPDATE SET
           monthly_price_minor = EXCLUDED.monthly_price_minor,
           updated_by = EXCLUDED.updated_by,
           updated_by_name = EXCLUDED.updated_by_name,
           updated_at = now()`,
        [key, minor, ctx.user?.id ?? null, ctx.user?.name ?? 'Developer'],
      );
    }
  });

  invalidateSubscriptionCache();
  return getFeatureAddonPrices(db);
}

function mapAddonRequestRow(r: any): FeatureAddonRequest {
  const startRaw = r.startDate ?? r.start_date ?? null;
  const expiryRaw = r.expiryDate ?? r.expiry_date ?? null;
  const startIso = startRaw ? new Date(startRaw).toISOString() : null;
  const expiryIso = expiryRaw ? new Date(expiryRaw).toISOString() : null;
  let remainingDays: number | undefined;
  let isExpired: boolean | undefined;
  if (expiryIso) {
    const rawMs = new Date(expiryIso).getTime() - Date.now();
    remainingDays = Math.max(0, Math.ceil(rawMs / 86_400_000));
    isExpired = rawMs <= 0;
  }
  return {
    id: r.id,
    subscriptionId: r.subscriptionId ?? r.subscription_id,
    tenantId: r.tenantId ?? r.tenant_id,
    featureKey: r.featureKey ?? r.feature_key,
    featureName: r.featureName ?? r.feature_name,
    planCode: String(r.planCode ?? r.plan_code ?? 'STANDARD').toUpperCase(),
    billingCycle: (r.billingCycle ?? r.billing_cycle ?? 'monthly') as 'monthly' | 'yearly',
    amountMinor: Number(r.amountMinor ?? r.amount_minor ?? 0),
    status: (r.status ?? 'pending') as FeatureAddonRequest['status'],
    paymentRef: r.paymentRef ?? r.payment_ref ?? null,
    notes: r.notes ?? null,
    requestedBy: r.requestedBy ?? r.requested_by ?? null,
    requestedByName: r.requestedByName ?? r.requested_by_name ?? null,
    reviewedBy: r.reviewedBy ?? r.reviewed_by ?? null,
    reviewedByName: r.reviewedByName ?? r.reviewed_by_name ?? null,
    reviewedAt: r.reviewedAt ?? r.reviewed_at ?? null,
    rejectionReason: r.rejectionReason ?? r.rejection_reason ?? null,
    startDate: startIso,
    expiryDate: expiryIso,
    remainingDays,
    isExpired,
    createdAt: r.createdAt ?? r.created_at,
    updatedAt: r.updatedAt ?? r.updated_at,
  };
}

export async function createPlan(db: DB, _ctx: Ctx, body: any): Promise<SubscriptionPlan> {
  const code = String(body.code || '').trim().toUpperCase();
  const name = String(body.name || '').trim();
  if (!code || !name) throw bad('Plan code and name are required.', 'VALIDATION');

  const existing = await db.one('SELECT id FROM subscription_plans WHERE upper(code) = ?', [code]);
  if (existing) throw bad(`Plan with code ${code} already exists.`, 'DUPLICATE_PLAN');

  const id = `plan_${code.toLowerCase().replace(/[^a-z0-9]/g, '_')}`;
  const features = parseJsonObj<Record<string, boolean>>(body.features, {});
  await db.exec(
    `INSERT INTO subscription_plans (id, code, name, description, monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor, duration_days, features, active, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?)`,
    [
      id,
      code,
      name,
      String(body.description || ''),
      Math.max(0, Math.round(Number(body.monthlyPriceMinor ?? 0))),
      Math.max(0, Math.round(Number(body.yearlyPriceMinor ?? 0))),
      body.proFiveMonthlyPriceMinor != null ? Math.max(0, Math.round(Number(body.proFiveMonthlyPriceMinor))) : null,
      body.proFiveYearlyPriceMinor != null ? Math.max(0, Math.round(Number(body.proFiveYearlyPriceMinor))) : null,
      Math.max(1, Math.round(Number(body.durationDays ?? 30))),
      j(features),
      body.active !== false,
      Math.round(Number(body.sortOrder ?? 10)),
    ],
  );
  invalidateSubscriptionCache();
  const row = await db.one('SELECT * FROM subscription_plans WHERE id = ?', [id]);
  return mapPlanRow(row);
}

export async function updatePlan(db: DB, _ctx: Ctx, planId: string, body: any): Promise<SubscriptionPlan> {
  const existing = await db.one<any>('SELECT * FROM subscription_plans WHERE id = ? OR upper(code) = ?', [
    planId,
    planId.toUpperCase(),
  ]);
  if (!existing) throw notFound('Subscription plan');

  const nextFeatures =
    body.features !== undefined
      ? parseJsonObj<Record<string, boolean>>(body.features, {})
      : parseJsonObj<Record<string, boolean>>(existing.features, {});

  const nextFiveMonthly =
    body.proFiveMonthlyPriceMinor !== undefined
      ? (body.proFiveMonthlyPriceMinor === null ? null : Math.max(0, Math.round(Number(body.proFiveMonthlyPriceMinor))))
      : (existing.proFiveMonthlyPriceMinor ?? existing.pro_five_monthly_price_minor ?? null);
  const nextFiveYearly =
    body.proFiveYearlyPriceMinor !== undefined
      ? (body.proFiveYearlyPriceMinor === null ? null : Math.max(0, Math.round(Number(body.proFiveYearlyPriceMinor))))
      : (existing.proFiveYearlyPriceMinor ?? existing.pro_five_yearly_price_minor ?? null);

  await db.exec(
    `UPDATE subscription_plans
     SET name = ?,
         description = ?,
         monthly_price_minor = ?,
         yearly_price_minor = ?,
         pro_five_monthly_price_minor = ?,
         pro_five_yearly_price_minor = ?,
         duration_days = ?,
         features = ?::jsonb,
         active = ?,
         sort_order = ?,
         updated_at = now()
     WHERE id = ?`,
    [
      body.name !== undefined ? String(body.name).trim() : existing.name,
      body.description !== undefined ? String(body.description) : existing.description,
      body.monthlyPriceMinor !== undefined
        ? Math.max(0, Math.round(Number(body.monthlyPriceMinor)))
        : Number(existing.monthlyPriceMinor ?? existing.monthly_price_minor ?? 0),
      body.yearlyPriceMinor !== undefined
        ? Math.max(0, Math.round(Number(body.yearlyPriceMinor)))
        : Number(existing.yearlyPriceMinor ?? existing.yearly_price_minor ?? 0),
      nextFiveMonthly,
      nextFiveYearly,
      body.durationDays !== undefined
        ? Math.max(1, Math.round(Number(body.durationDays)))
        : Number(existing.durationDays ?? existing.duration_days ?? 30),
      j(nextFeatures),
      body.active !== undefined ? Boolean(body.active) : Boolean(existing.active),
      body.sortOrder !== undefined ? Math.round(Number(body.sortOrder)) : Number(existing.sortOrder ?? existing.sort_order ?? 0),
      existing.id,
    ],
  );
  invalidateSubscriptionCache();
  const updated = await db.one('SELECT * FROM subscription_plans WHERE id = ?', [existing.id]);
  return mapPlanRow(updated);
}

export async function ensureTenantSubscriptionRow(
  q: Queryable,
  tenantId: string,
  opts: {
    customerUserId?: string | null;
    activatedBy?: string | null;
    activatedByName?: string | null;
    defaultPlanCode?: string;
    proStoreOption?: number | null;
    billingCycle?: BillingCycle;
    status?: SubscriptionStatus;
    paymentStatus?: PaymentStatus;
    days?: number;
    amountMinor?: number;
    paymentRef?: string | null;
    notes?: string;
  } = {},
): Promise<string> {
  const existing = await q.one<{ id: string }>('SELECT id FROM customer_subscriptions WHERE tenant_id = ?', [tenantId]);
  if (existing) return existing.id;

  const planCode = String(opts.defaultPlanCode || 'STANDARD').trim().toUpperCase();
  let planRow = await q.one<{
    id: string;
    code: string;
    durationDays: number;
    monthlyPriceMinor?: number;
    yearlyPriceMinor?: number;
    proFiveMonthlyPriceMinor?: number | null;
    proFiveYearlyPriceMinor?: number | null;
  }>(
    'SELECT id, code, duration_days, monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor FROM subscription_plans WHERE upper(code) = ? LIMIT 1',
    [planCode],
  );
  if (!planRow) {
    for (const p of DEFAULT_PLANS) {
      await q.exec(
        `INSERT INTO subscription_plans (id, code, name, description, monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor, duration_days, features, active, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?) ON CONFLICT (code) DO NOTHING`,
        [
          p.id,
          p.code,
          p.name,
          p.description,
          p.monthlyPriceMinor,
          p.yearlyPriceMinor,
          p.proFiveMonthlyPriceMinor ?? null,
          p.proFiveYearlyPriceMinor ?? null,
          p.durationDays,
          j(p.features),
          p.active,
          p.sortOrder,
        ],
      );
    }
    planRow = await q.one<{
      id: string;
      code: string;
      durationDays: number;
      monthlyPriceMinor?: number;
      yearlyPriceMinor?: number;
      proFiveMonthlyPriceMinor?: number | null;
      proFiveYearlyPriceMinor?: number | null;
    }>(
      'SELECT id, code, duration_days, monthly_price_minor, yearly_price_minor, pro_five_monthly_price_minor, pro_five_yearly_price_minor FROM subscription_plans WHERE upper(code) = ? LIMIT 1',
      [planCode],
    );
  }
  const resolvedPlanId = planRow?.id || 'plan_standard';
  const billingCycle: BillingCycle = opts.billingCycle === 'yearly' ? 'yearly' : opts.billingCycle === 'custom' ? 'custom' : 'monthly';
  const days = opts.days ?? (billingCycle === 'yearly' ? 365 : Number(planRow?.durationDays ?? 30));
  const start = new Date();
  const expiry = new Date(start.getTime() + days * 86_400_000);
  const subId = newId('sub');
  const status: SubscriptionStatus = opts.status ?? 'pending_payment';
  const paymentStatus: PaymentStatus = opts.paymentStatus ?? 'pending';
  const computedAmountMinor =
    opts.amountMinor !== undefined
      ? Math.max(0, Math.round(Number(opts.amountMinor)))
      : status === 'trial'
        ? 0
        : getPlanPriceMinor(
            {
              code: planCode,
              monthlyPriceMinor: Number(planRow?.monthlyPriceMinor ?? (planRow as any)?.monthly_price_minor ?? 0),
              yearlyPriceMinor: Number(planRow?.yearlyPriceMinor ?? (planRow as any)?.yearly_price_minor ?? 0),
              proFiveMonthlyPriceMinor: (planRow as any)?.proFiveMonthlyPriceMinor ?? (planRow as any)?.pro_five_monthly_price_minor ?? null,
              proFiveYearlyPriceMinor: (planRow as any)?.proFiveYearlyPriceMinor ?? (planRow as any)?.pro_five_yearly_price_minor ?? null,
            },
            billingCycle,
            opts.proStoreOption,
          );

  await q.exec(
    `INSERT INTO customer_subscriptions (
      id, tenant_id, customer_user_id, plan_id, pro_store_option, billing_cycle,
      start_date, expiry_date, status, payment_status, activated_by, activated_by_name, activated_at, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      subId,
      tenantId,
      opts.customerUserId ?? null,
      resolvedPlanId,
      opts.proStoreOption ?? null,
      billingCycle,
      start.toISOString(),
      expiry.toISOString(),
      status,
      paymentStatus,
      opts.activatedBy ?? null,
      opts.activatedByName ?? null,
      paymentStatus === 'paid' ? start.toISOString() : null,
      opts.notes ?? null,
    ],
  );

  await q.exec(
    `INSERT INTO subscription_history (
      id, subscription_id, tenant_id, customer_user_id, action, new_plan_id, new_status,
      billing_cycle, amount_minor, payment_status, payment_ref, start_date, expiry_date, performed_by, performed_by_name, notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId('subh'),
      subId,
      tenantId,
      opts.customerUserId ?? null,
      status === 'trial' ? 'trial_started' : 'registered',
      resolvedPlanId,
      status,
      billingCycle,
      computedAmountMinor,
      paymentStatus,
      opts.paymentRef ? String(opts.paymentRef).trim() : null,
      start.toISOString(),
      expiry.toISOString(),
      opts.activatedBy ?? null,
      opts.activatedByName ?? null,
      opts.notes ?? (status === 'trial' ? '7-Day Free Trial started' : 'Initial subscription registered pending payment'),
    ],
  );

  return subId;
}

function mapAutopaySubscriptionRow(r: any): AutopaySubscriptionView {
  return {
    id: r.id,
    tenantId: r.tenantId ?? r.tenant_id,
    targetType: (r.targetType ?? r.target_type) === 'addon' ? 'addon' : 'plan',
    planCode: String(r.planCode ?? r.plan_code ?? 'STANDARD').toUpperCase(),
    proStoreOption:
      r.proStoreOption ?? r.pro_store_option ?? null,
    featureKey: r.featureKey ?? r.feature_key ?? null,
    featureName: r.featureName ?? r.feature_name ?? null,
    billingCycle: (r.billingCycle ?? r.billing_cycle) === 'yearly' ? 'yearly' : 'monthly',
    amountMinor: Number(r.amountMinor ?? r.amount_minor ?? 0),
    razorpaySubscriptionId: String(r.razorpaySubscriptionId ?? r.razorpay_subscription_id ?? ''),
    razorpayPlanId: String(r.razorpayPlanId ?? r.razorpay_plan_id ?? ''),
    status: String(r.status || 'created'),
    cancelAtCycleEnd: Boolean(r.cancelAtCycleEnd ?? r.cancel_at_cycle_end),
    chargeCount: Number(r.chargeCount ?? r.charge_count ?? 0),
    lastPaymentId: r.lastPaymentId ?? r.last_payment_id ?? null,
    lastChargedAt: r.lastChargedAt ?? r.last_charged_at ?? null,
    currentStart: r.currentStart ?? r.current_start ?? null,
    currentEnd: r.currentEnd ?? r.current_end ?? null,
    shortUrl: r.shortUrl ?? r.short_url ?? null,
    createdAt: r.createdAt ?? r.created_at ?? new Date().toISOString(),
    updatedAt: r.updatedAt ?? r.updated_at,
  };
}

function buildSubscriptionView(
  row: any,
  historyRows?: any[],
  addonPrices?: Record<string, number>,
  addonRequests?: FeatureAddonRequest[],
  autopaySubscriptions?: AutopaySubscriptionView[],
): CustomerSubscriptionView {
  const planCode = String(row.planCode ?? row.plan_code ?? row.subscriptionPlan ?? row.subscription_plan ?? 'STANDARD').toUpperCase();
  const defaultPlanFeatures = DEFAULT_PLANS.find((dp) => dp.code === planCode)?.features || {};
  const planFeatures = {
    ...defaultPlanFeatures,
    ...parseJsonObj<Record<string, boolean>>(row.planFeatures ?? row.plan_features, {}),
  };
  const moduleOverrides = parseJsonObj<Record<string, boolean>>(row.moduleOverrides ?? row.module_overrides, {});
  const limitOverrides = parseJsonObj<Partial<PlanLimits>>(row.limitOverrides ?? row.limit_overrides, {});
  const rawAddonPriceOverrides = parseJsonObj<Record<string, any>>(
    row.addonPriceOverrides ?? row.addon_price_overrides,
    {},
  );
  const addonPriceOverrides: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawAddonPriceOverrides)) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) {
      addonPriceOverrides[k] = Math.round(n);
    }
  }
  const proStoreOption = row.proStoreOption ?? row.pro_store_option ?? null;

  const startIso = row.startDate ?? row.start_date ?? new Date().toISOString();
  const expiryIso = row.expiryDate ?? row.expiry_date ?? new Date(Date.now() + 30 * 86_400_000).toISOString();
  const rawRemainingMs = new Date(expiryIso).getTime() - Date.now();
  const remainingMs = Math.max(0, rawRemainingMs);
  const remainingDays = Math.max(0, Math.ceil(rawRemainingMs / 86_400_000));
  const isExpired = rawRemainingMs <= 0;

  const rawStatus = (row.status || 'pending_payment') as SubscriptionStatus;
  const paymentStatus = (row.paymentStatus ?? row.payment_status ?? 'pending') as PaymentStatus;
  const isTrialRecord = rawStatus === 'trial' || paymentStatus === 'trial';
  const resolvedStatus: SubscriptionStatus =
    isExpired && (rawStatus === 'active' || rawStatus === 'trial') ? 'expired' : rawStatus;
  const isTrialExpired = Boolean(isExpired && isTrialRecord);
  const isPaidActive =
    !isExpired &&
    ((resolvedStatus === 'active' && (paymentStatus === 'paid' || paymentStatus === 'waived')) ||
      resolvedStatus === 'trial');

  const resolvedAddonRequests = addonRequests || [];
  const pendingAddonRequests = resolvedAddonRequests.filter((req) => req.status === 'pending');

  // Group approved add-on recharges per feature to enforce automatic expiration after recharge duration
  const approvedAddonsByFeature = new Map<string, FeatureAddonRequest[]>();
  for (const req of resolvedAddonRequests) {
    if (req.status !== 'approved') continue;
    const list = approvedAddonsByFeature.get(req.featureKey) || [];
    list.push(req);
    approvedAddonsByFeature.set(req.featureKey, list);
  }

  const effectiveFeatures: Record<string, boolean> = {};
  for (const f of PLAN_FEATURES) {
    const baseEnabled = Boolean(planFeatures[f.key]);
    if (baseEnabled) {
      effectiveFeatures[f.key] = f.key in moduleOverrides ? Boolean(moduleOverrides[f.key]) : true;
      continue;
    }
    const approvedList = approvedAddonsByFeature.get(f.key);
    if (approvedList && approvedList.length > 0) {
      const hasActiveRecharge = approvedList.some((r) => !r.expiryDate || new Date(r.expiryDate).getTime() > Date.now());
      if (!hasActiveRecharge) {
        effectiveFeatures[f.key] = false;
      } else {
        effectiveFeatures[f.key] = f.key in moduleOverrides ? Boolean(moduleOverrides[f.key]) : true;
      }
    } else if (f.key in moduleOverrides) {
      effectiveFeatures[f.key] = Boolean(moduleOverrides[f.key]);
    } else {
      effectiveFeatures[f.key] = false;
    }
  }
  for (const [k, v] of Object.entries(moduleOverrides)) {
    if (!(k in effectiveFeatures)) effectiveFeatures[k] = Boolean(v);
  }

  const unlockedCount = PLAN_FEATURES.filter((f) => effectiveFeatures[f.key]).length;
  const effectiveLimits = getPlanLimits(planCode, proStoreOption, limitOverrides);

  const history: SubscriptionHistoryEntry[] | undefined = historyRows
    ? historyRows.map((h) => ({
        id: h.id,
        subscriptionId: h.subscriptionId ?? h.subscription_id,
        tenantId: h.tenantId ?? h.tenant_id,
        customerUserId: h.customerUserId ?? h.customer_user_id ?? null,
        action: h.action,
        previousPlanId: h.previousPlanId ?? h.previous_plan_id ?? null,
        newPlanId: h.newPlanId ?? h.new_plan_id ?? null,
        previousStatus: h.previousStatus ?? h.previous_status ?? null,
        newStatus: h.newStatus ?? h.new_status ?? null,
        billingCycle: h.billingCycle ?? h.billing_cycle ?? null,
        amountMinor: Number(h.amountMinor ?? h.amount_minor ?? 0),
        paymentStatus: h.paymentStatus ?? h.payment_status ?? 'pending',
        paymentRef: h.paymentRef ?? h.payment_ref ?? null,
        startDate: h.startDate ?? h.start_date ?? null,
        expiryDate: h.expiryDate ?? h.expiry_date ?? null,
        performedBy: h.performedBy ?? h.performed_by ?? null,
        performedByName: h.performedByName ?? h.performed_by_name ?? null,
        featureKey: h.featureKey ?? h.feature_key ?? null,
        featureLabel: h.featureLabel ?? h.feature_label ?? null,
        notes: h.notes ?? null,
        createdAt: h.createdAt ?? h.created_at,
        shopName: h.shopName ?? h.shop_name ?? null,
        planCode: h.planCode ?? h.plan_code ?? null,
      }))
    : undefined;

  const resolvedAddonPrices = buildFeatureAddonPriceMap({ ...(addonPrices || {}), ...addonPriceOverrides });

  return {
    id: row.id,
    tenantId: row.tenantId ?? row.tenant_id,
    shopName: row.shopName ?? row.shop_name ?? row.tenantName ?? row.tenant_name ?? 'Store',
    ownerName: row.ownerName ?? row.owner_name ?? '',
    email: row.email ?? row.ownerEmail ?? row.owner_email ?? '',
    phone: row.mobileNumber ?? row.mobile_number ?? row.phone ?? '',
    businessType: row.businessType ?? row.business_type ?? 'retail',
    gstin: row.gstin ?? null,
    stateCode: row.stateCode ?? row.state_code ?? null,
    planId: row.planId ?? row.plan_id,
    planCode,
    planName: row.planName ?? row.plan_name ?? planCode,
    proStoreOption,
    requestedPlanId: row.requestedPlanId ?? row.requested_plan_id ?? null,
    requestedPlanCode: row.requestedPlanCode ?? row.requested_plan_code ?? null,
    requestedProStoreOption: row.requestedProStoreOption ?? row.requested_pro_store_option ?? null,
    requestedBillingCycle: row.requestedBillingCycle ?? row.requested_billing_cycle ?? null,
    requestedAt: row.requestedAt ?? row.requested_at ?? null,
    billingCycle: (row.billingCycle ?? row.billing_cycle ?? 'monthly') as BillingCycle,
    startDate: startIso,
    expiryDate: expiryIso,
    remainingDays,
    remainingMs,
    status: resolvedStatus,
    paymentStatus,
    isPaidActive,
    isExpired,
    isTrialExpired,
    effectiveFeatures,
    moduleOverrides,
    limitOverrides,
    addonPriceOverrides,
    effectiveLimits,
    unlockedCount,
    totalFeaturesCount: PLAN_FEATURES.length,
    addonPrices: resolvedAddonPrices,
    pendingAddonRequests,
    addonRequests: resolvedAddonRequests,
    autopaySubscriptions: autopaySubscriptions || [],
    databaseName: row.databaseName ?? row.database_name ?? null,
    databaseHost: row.databaseHost ?? row.database_host ?? null,
    provisioningStatus: row.provisioningStatus ?? row.provisioning_status ?? 'legacy_shared',
    provisioningError: row.provisioningError ?? row.provisioning_error ?? null,
    provisionedAt: row.provisionedAt ?? row.provisioned_at ?? null,
    branchCount: row.branchCount !== undefined ? Number(row.branchCount) : undefined,
    userCount: row.userCount !== undefined ? Number(row.userCount) : undefined,
    notes: row.notes ?? null,
    activatedBy: row.activatedBy ?? row.activated_by ?? null,
    activatedByName: row.activatedByName ?? row.activated_by_name ?? null,
    activatedAt: row.activatedAt ?? row.activated_at ?? null,
    createdAt: row.createdAt ?? row.created_at,
    updatedAt: row.updatedAt ?? row.updated_at,
    history,
  };
}

async function syncExpiredSubscriptionRow(masterDb: DB, row: any): Promise<void> {
  if (!row) return;
  const rawStatus = String(row.status || '').toLowerCase();
  if (rawStatus !== 'trial' && rawStatus !== 'active') return;
  const expiryIso = row.expiryDate ?? row.expiry_date;
  if (!expiryIso || new Date(expiryIso).getTime() > Date.now()) return;

  const tenantId = row.tenantId ?? row.tenant_id;
  const subId = row.id;
  const planId = row.planId ?? row.plan_id ?? null;
  const paymentStatus = row.paymentStatus ?? row.payment_status ?? (rawStatus === 'trial' ? 'trial' : 'pending');
  const billingCycle = row.billingCycle ?? row.billing_cycle ?? 'monthly';
  const startIso = row.startDate ?? row.start_date ?? null;

  await masterDb.tx(async (q) => {
    const updated = await q.exec(
      `UPDATE customer_subscriptions
       SET status = 'expired', updated_at = now()
       WHERE tenant_id = ? AND status IN ('trial', 'active') AND expiry_date <= now()`,
      [tenantId],
    );
    if (Number(updated || 0) > 0) {
      await q.exec(
        `UPDATE tenants
         SET subscription_status = 'expired', updated_at = now()
         WHERE id = ? AND subscription_status IN ('trial', 'active')`,
        [tenantId],
      );
      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status,
          start_date, expiry_date, performed_by_name, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'expired', ?, 0, ?, ?, ?, 'System', ?)`,
        [
          newId('subh'),
          subId,
          tenantId,
          rawStatus === 'trial' ? 'trial_expired' : 'subscription_expired',
          planId,
          planId,
          rawStatus,
          billingCycle,
          paymentStatus,
          startIso ? new Date(startIso).toISOString() : null,
          new Date(expiryIso).toISOString(),
          rawStatus === 'trial' ? 'Free trial ended cleanly without converting to paid' : 'Subscription period expired',
        ],
      );
    }
  });
  row.status = 'expired';
  invalidateSubscriptionCache(tenantId);
}

export async function getTenantSubscription(
  masterDb: DB,
  tenantId: string,
  opts: { skipCache?: boolean; includeHistory?: boolean } = {},
): Promise<CustomerSubscriptionView> {
  if (tenantId === DEVELOPER_PLATFORM_TENANT_ID) {
    const allFeatures = Object.fromEntries(PLAN_FEATURES.map((f) => [f.key, true]));
    return {
      id: 'sub_developer_platform',
      tenantId,
      shopName: 'A2Z Billing SaaS',
      ownerName: 'Developer Admin',
      email: env.developerEmail,
      phone: '',
      businessType: 'retail',
      planId: 'plan_premium',
      planCode: 'PREMIUM',
      planName: 'Premium',
      billingCycle: 'yearly',
      startDate: new Date().toISOString(),
      expiryDate: new Date(Date.now() + 3650 * 86_400_000).toISOString(),
      remainingDays: 3650,
      status: 'active',
      paymentStatus: 'paid',
      isPaidActive: true,
      isExpired: false,
      effectiveFeatures: allFeatures,
      moduleOverrides: {},
      limitOverrides: {},
      effectiveLimits: getPlanLimits('PREMIUM', null, null),
      unlockedCount: PLAN_FEATURES.length,
      totalFeaturesCount: PLAN_FEATURES.length,
      provisioningStatus: 'active',
    };
  }

  if (!opts.skipCache && !opts.includeHistory) {
    const cached = subCache.get(tenantId);
    if (cached && Date.now() - cached.cachedAt < SUB_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  await seedDefaultPlans(masterDb);

  const queryRow = async () =>
    masterDb.one<any>(
      `SELECT cs.*,
              t.name AS tenant_name, t.shop_name, t.owner_name, COALESCE(t.email, t.owner_email) AS email,
              COALESCE(t.mobile_number, t.phone) AS mobile_number, t.business_type, t.gstin, t.state_code,
              t.database_name, t.database_host, t.provisioning_status, t.provisioning_error, t.provisioned_at,
              sp.code AS plan_code, sp.name AS plan_name, sp.features AS plan_features,
              rp.code AS requested_plan_code
       FROM customer_subscriptions cs
       JOIN tenants t ON t.id = cs.tenant_id
       JOIN subscription_plans sp ON sp.id = cs.plan_id
       LEFT JOIN subscription_plans rp ON rp.id = cs.requested_plan_id
       WHERE cs.tenant_id = ?
       LIMIT 1`,
      [tenantId],
    );

  let row = await queryRow();
  if (!row) {
    const tenant = await masterDb.one<any>('SELECT * FROM tenants WHERE id = ?', [tenantId]);
    if (!tenant) throw notFound('Tenant');
    const legacyPlan = String(tenant.subscriptionPlan ?? tenant.subscription_plan ?? tenant.plan ?? 'PRO').toUpperCase();
    const mappedPlan = ['STANDARD', 'PRO', 'PREMIUM'].includes(legacyPlan) ? legacyPlan : 'PRO';
    const isPaid = (tenant.paymentStatus ?? tenant.payment_status ?? 'paid') === 'paid';
    await masterDb.tx((q) =>
      ensureTenantSubscriptionRow(q, tenantId, {
        defaultPlanCode: mappedPlan,
        proStoreOption: tenant.proStoreOption ?? tenant.pro_store_option ?? null,
        status: isPaid ? 'active' : 'pending_payment',
        paymentStatus: isPaid ? 'paid' : 'pending',
        days: 365,
        notes: 'Legacy tenant subscription initialized',
      }),
    );
    row = await queryRow();
  }
  await syncExpiredSubscriptionRow(masterDb, row);

  const [historyRows, addonPrices, addonReqRows, autopayRows] = await Promise.all([
    opts.includeHistory
      ? masterDb.query<any>(
          `SELECT sh.*, sp.code AS plan_code
           FROM subscription_history sh
           LEFT JOIN subscription_plans sp ON sp.id = sh.new_plan_id
           WHERE sh.tenant_id = ?
           ORDER BY sh.created_at DESC
           LIMIT 50`,
          [tenantId],
        )
      : Promise.resolve(undefined),
    getFeatureAddonPrices(masterDb),
    masterDb
      .query<any>(
        `SELECT * FROM subscription_addon_requests
         WHERE tenant_id = ?
         ORDER BY created_at DESC
         LIMIT 50`,
        [tenantId],
      )
      .catch(() => [] as any[]),
    masterDb
      .query<any>(
        `SELECT * FROM platform_autopay_subscriptions
         WHERE tenant_id = ? AND status <> 'created'
         ORDER BY updated_at DESC
         LIMIT 50`,
        [tenantId],
      )
      .catch(() => [] as any[]),
  ]);

  const addonRequests = addonReqRows.map(mapAddonRequestRow);
  const autopaySubscriptions = autopayRows.map(mapAutopaySubscriptionRow);
  const view = buildSubscriptionView(row, historyRows, addonPrices, addonRequests, autopaySubscriptions);
  if (!opts.includeHistory) {
    subCache.set(tenantId, { data: view, cachedAt: Date.now() });
  }
  return view;
}

export async function listAllCustomerSubscriptions(
  masterDb: DB,
  query: Record<string, string> = {},
): Promise<CustomerSubscriptionView[]> {
  await seedDefaultPlans(masterDb);

  // Backfill any tenant without a customer_subscriptions row
  const missingTenants = await masterDb.query<any>(
    `SELECT t.* FROM tenants t
     LEFT JOIN customer_subscriptions cs ON cs.tenant_id = t.id
     WHERE t.id <> ? AND cs.id IS NULL`,
    [DEVELOPER_PLATFORM_TENANT_ID],
  );
  for (const t of missingTenants) {
    const legacyPlan = String(t.subscriptionPlan ?? t.subscription_plan ?? t.plan ?? 'PRO').toUpperCase();
    const mappedPlan = ['STANDARD', 'PRO', 'PREMIUM'].includes(legacyPlan) ? legacyPlan : 'PRO';
    const isPaid = (t.paymentStatus ?? t.payment_status ?? 'paid') === 'paid';
    await masterDb.tx((q) =>
      ensureTenantSubscriptionRow(q, t.id, {
        defaultPlanCode: mappedPlan,
        proStoreOption: t.proStoreOption ?? t.pro_store_option ?? null,
        status: isPaid ? 'active' : 'pending_payment',
        paymentStatus: isPaid ? 'paid' : 'pending',
        days: 365,
      }),
    );
  }

  const rows = await masterDb.query<any>(
    `SELECT cs.*,
            t.name AS tenant_name, t.shop_name, t.owner_name, COALESCE(t.email, t.owner_email) AS email,
            COALESCE(t.mobile_number, t.phone) AS mobile_number, t.business_type, t.gstin, t.state_code,
            t.database_name, t.database_host, t.provisioning_status, t.provisioning_error, t.provisioned_at,
            sp.code AS plan_code, sp.name AS plan_name, sp.features AS plan_features,
            rp.code AS requested_plan_code,
            (SELECT count(*)::int FROM branches b WHERE b.tenant_id = t.id) AS branch_count,
            (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.deleted_at IS NULL) AS user_count
     FROM customer_subscriptions cs
     JOIN tenants t ON t.id = cs.tenant_id
     JOIN subscription_plans sp ON sp.id = cs.plan_id
     LEFT JOIN subscription_plans rp ON rp.id = cs.requested_plan_id
     WHERE t.id <> ?
     ORDER BY cs.created_at DESC`,
    [DEVELOPER_PLATFORM_TENANT_ID],
  );

  for (const r of rows) {
    await syncExpiredSubscriptionRow(masterDb, r);
  }
  const [addonPrices, allAddonRows, allAutopayRows] = await Promise.all([
    getFeatureAddonPrices(masterDb),
    masterDb
      .query<any>(
        `SELECT * FROM subscription_addon_requests
         ORDER BY created_at DESC`,
      )
      .catch(() => [] as any[]),
    masterDb
      .query<any>(
        `SELECT * FROM platform_autopay_subscriptions
         WHERE status <> 'created'
         ORDER BY updated_at DESC`,
      )
      .catch(() => [] as any[]),
  ]);
  const addonsByTenant = new Map<string, FeatureAddonRequest[]>();
  for (const reqRow of allAddonRows) {
    const mapped = mapAddonRequestRow(reqRow);
    const arr = addonsByTenant.get(mapped.tenantId) || [];
    arr.push(mapped);
    addonsByTenant.set(mapped.tenantId, arr);
  }
  const autopayByTenant = new Map<string, AutopaySubscriptionView[]>();
  for (const apRow of allAutopayRows) {
    const mapped = mapAutopaySubscriptionRow(apRow);
    const arr = autopayByTenant.get(mapped.tenantId) || [];
    arr.push(mapped);
    autopayByTenant.set(mapped.tenantId, arr);
  }
  let views = rows.map((r) => {
    const tId = r.tenantId ?? r.tenant_id;
    return buildSubscriptionView(
      r,
      undefined,
      addonPrices,
      addonsByTenant.get(tId) || [],
      autopayByTenant.get(tId) || [],
    );
  });
  const search = (query.search || query.q || '').trim().toLowerCase();
  const planFilter = (query.plan || '').trim().toUpperCase();
  const statusFilter = (query.status || '').trim().toLowerCase();
  const paymentFilter = (query.paymentStatus || '').trim().toLowerCase();

  if (search) {
    views = views.filter(
      (v) =>
        v.shopName.toLowerCase().includes(search) ||
        v.ownerName.toLowerCase().includes(search) ||
        v.email.toLowerCase().includes(search) ||
        v.phone.toLowerCase().includes(search) ||
        v.planCode.toLowerCase().includes(search),
    );
  }
  if (planFilter && planFilter !== 'ALL') {
    views = views.filter((v) => v.planCode === planFilter);
  }
  if (statusFilter && statusFilter !== 'all') {
    views = views.filter((v) => v.status.toLowerCase() === statusFilter);
  }
  if (paymentFilter && paymentFilter !== 'all') {
    views = views.filter((v) => v.paymentStatus.toLowerCase() === paymentFilter);
  }
  return views;
}

export async function manageCustomerSubscription(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  body: any,
): Promise<CustomerSubscriptionView> {
  await seedDefaultPlans(masterDb);
  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });

  const planLookup = String(body.planId || body.planCode || current.planId).trim();
  const planRow = await masterDb.one<any>(
    'SELECT * FROM subscription_plans WHERE id = ? OR upper(code) = ? LIMIT 1',
    [planLookup, planLookup.toUpperCase()],
  );
  if (!planRow) throw bad('Invalid subscription plan selected.', 'INVALID_PLAN');

  const mode = String(body.mode || 'activate');
  const billingCycle = (['monthly', 'yearly', 'custom'].includes(body.billingCycle)
    ? body.billingCycle
    : current.billingCycle) as BillingCycle;
  const planCode = String(planRow.code).toUpperCase();
  const proStoreOption =
    planCode === 'PRO'
      ? Number(body.proStoreOption ?? current.proStoreOption) === 5
        ? 5
        : 3
      : null;

  const startDate = body.startDate ? new Date(body.startDate) : new Date();
  if (Number.isNaN(startDate.getTime())) {
    throw bad('Invalid subscription start date.', 'INVALID_DATE');
  }
  let expiryDate = body.expiryDate ? new Date(body.expiryDate) : null;
  if (body.expiryDate && (!expiryDate || Number.isNaN(expiryDate.getTime()))) {
    throw bad('Invalid subscription expiry date.', 'INVALID_DATE');
  }
  if (!expiryDate) {
    const days = mode === 'trial' ? Number(body.trialDays ?? 7) : billingCycle === 'yearly' ? 365 : Number(planRow.durationDays ?? planRow.duration_days ?? 30);
    expiryDate = new Date(startDate.getTime() + days * 86_400_000);
  }
  const isEndInPast = expiryDate.getTime() <= Date.now();

  let paymentStatus = (body.paymentStatus ?? current.paymentStatus) as PaymentStatus;
  let status = (body.status ?? current.status) as SubscriptionStatus;

  if (mode === 'trial') {
    paymentStatus = 'trial';
    status = isEndInPast ? 'expired' : 'trial';
  } else if (mode === 'suspend') {
    status = 'suspended';
  } else if (paymentStatus === 'paid' || paymentStatus === 'waived') {
    status = isEndInPast ? 'expired' : 'active';
  } else if (paymentStatus === 'trial') {
    status = isEndInPast ? 'expired' : 'trial';
  } else if (paymentStatus === 'failed' || paymentStatus === 'refunded') {
    if (status === 'active') status = 'pending_payment';
  } else if (paymentStatus === 'pending') {
    if (status === 'active') status = 'pending_payment';
  }

  const amountMinor = Number.isFinite(Number(body.amountMinor))
    ? Math.max(0, Math.round(Number(body.amountMinor)))
    : 0;
  const paymentRef = body.paymentRef ? String(body.paymentRef).trim() : null;
  const notes = body.notes ? String(body.notes).trim() : null;
  const clearRequested = status === 'active' && paymentStatus === 'paid';

  await masterDb.tx(async (q) => {
    await q.exec(
      `UPDATE customer_subscriptions
       SET plan_id = ?,
           pro_store_option = ?,
           billing_cycle = ?,
           start_date = ?,
           expiry_date = ?,
           status = ?,
           payment_status = ?,
           requested_plan_id = CASE WHEN ? THEN NULL ELSE requested_plan_id END,
           requested_pro_store_option = CASE WHEN ? THEN NULL ELSE requested_pro_store_option END,
           requested_billing_cycle = CASE WHEN ? THEN NULL ELSE requested_billing_cycle END,
           requested_at = CASE WHEN ? THEN NULL ELSE requested_at END,
           activated_by = ?,
           activated_by_name = ?,
           activated_at = CASE WHEN ? THEN now() ELSE activated_at END,
           notes = COALESCE(?, notes),
           updated_at = now()
       WHERE tenant_id = ?`,
      [
        planRow.id,
        proStoreOption,
        billingCycle,
        startDate.toISOString(),
        expiryDate!.toISOString(),
        status,
        paymentStatus,
        clearRequested,
        clearRequested,
        clearRequested,
        clearRequested,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Developer',
        status === 'active',
        notes,
        tenantId,
      ],
    );

    await q.exec(
      `UPDATE tenants
       SET plan = ?,
           subscription_plan = ?,
           pro_store_option = ?,
           subscription_status = ?,
           payment_status = ?,
           updated_at = now()
       WHERE id = ?`,
      [planCode.toLowerCase(), planCode, proStoreOption, status, paymentStatus, tenantId],
    );

    await q.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
        previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
        start_date, expiry_date, performed_by, performed_by_name, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId('subh'),
        current.id,
        tenantId,
        mode === 'trial' ? 'trial_updated' : status === 'suspended' ? 'suspended' : paymentStatus === 'paid' ? 'activated' : 'updated',
        current.planId,
        planRow.id,
        current.status,
        status,
        billingCycle,
        amountMinor,
        paymentStatus,
        paymentRef,
        startDate.toISOString(),
        expiryDate!.toISOString(),
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Developer',
        notes,
      ],
    );
  });

  invalidateSubscriptionCache(tenantId);

  // Trigger automated Neon DB provisioning in background so Save returns immediately
  const masterConnUrl = String((masterDb as any).connectionUrl || '').trim();
  const isLocalDb = Boolean(
    masterConnUrl && (masterConnUrl.includes('127.0.0.1') || masterConnUrl.includes('localhost')),
  );
  if (paymentStatus === 'paid' && status === 'active' && isNeonProvisioningConfigured() && !isLocalDb) {
    void provisionTenantDatabase(masterDb, tenantId, {
      actorId: ctx.user?.id,
      actorName: ctx.user?.name,
    }).catch((err: any) => {
      console.error('[Subscription] Auto-provisioning warning:', err?.message || err);
    });
  }

  return getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true });
}

export async function requestCustomerPlanChange(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  body: any,
): Promise<CustomerSubscriptionView> {
  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
  const planLookup = String(body.planId || body.planCode || current.planCode).trim();
  const planRow = await masterDb.one<any>(
    'SELECT * FROM subscription_plans WHERE id = ? OR upper(code) = ? LIMIT 1',
    [planLookup, planLookup.toUpperCase()],
  );
  if (!planRow) throw bad('Selected subscription plan not found.', 'INVALID_PLAN');

  const planCode = String(planRow.code).toUpperCase();
  const proStoreOption =
    planCode === 'PRO'
      ? Number(body.proStoreOption) === 5
        ? 5
        : 3
      : null;
  const billingCycle = (['monthly', 'yearly'].includes(body.billingCycle) ? body.billingCycle : 'monthly') as BillingCycle;
  const amountMinor = getPlanPriceMinor(
    {
      code: planCode,
      monthlyPriceMinor: Number(planRow.monthlyPriceMinor ?? planRow.monthly_price_minor ?? 0),
      yearlyPriceMinor: Number(planRow.yearlyPriceMinor ?? planRow.yearly_price_minor ?? 0),
      proFiveMonthlyPriceMinor: planRow.proFiveMonthlyPriceMinor ?? planRow.pro_five_monthly_price_minor ?? null,
      proFiveYearlyPriceMinor: planRow.proFiveYearlyPriceMinor ?? planRow.pro_five_yearly_price_minor ?? null,
    },
    billingCycle,
    proStoreOption,
  );

  await masterDb.tx(async (q) => {
    await q.exec(
      `UPDATE customer_subscriptions
       SET requested_plan_id = ?,
           requested_pro_store_option = ?,
           requested_billing_cycle = ?,
           requested_at = now(),
           updated_at = now()
       WHERE tenant_id = ?`,
      [planRow.id, proStoreOption, billingCycle, tenantId],
    );

    await q.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, customer_user_id, action,
        previous_plan_id, new_plan_id, previous_status, new_status,
        billing_cycle, amount_minor, payment_status, payment_ref,
        performed_by, performed_by_name, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      [
        newId('subh'),
        current.id,
        tenantId,
        ctx.user?.id ?? null,
        planRow.id === current.planId ? 'renewal_requested' : 'upgrade_requested',
        current.planId,
        planRow.id,
        current.status,
        current.status,
        billingCycle,
        amountMinor,
        body.paymentRef ? String(body.paymentRef).trim() : null,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Owner',
        body.notes ? String(body.notes).trim() : `Requested ${planCode} (${billingCycle})`,
      ],
    );
  });

  invalidateSubscriptionCache(tenantId);
  return getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true });
}

export async function updateCustomerModuleOverrides(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  body: any,
): Promise<CustomerSubscriptionView> {
  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });

  const moduleOverrides = body.resetToPlanDefaults
    ? {}
    : body.moduleOverrides !== undefined
      ? parseJsonObj<Record<string, boolean>>(body.moduleOverrides, {})
      : current.moduleOverrides;

  const limitOverrides = body.resetToPlanDefaults
    ? {}
    : body.limitOverrides !== undefined
      ? parseJsonObj<Partial<PlanLimits>>(body.limitOverrides, {})
      : current.limitOverrides;

  let addonPriceOverrides: Record<string, number> = current.addonPriceOverrides || {};
  if (body.resetToPlanDefaults) {
    addonPriceOverrides = {};
  } else if (body.addonPriceOverrides !== undefined) {
    const rawOvr = parseJsonObj<Record<string, any>>(body.addonPriceOverrides, {});
    const validKeys = new Set(PLAN_FEATURES.map((f) => f.key));
    addonPriceOverrides = {};
    for (const [k, v] of Object.entries(rawOvr)) {
      if (!validKeys.has(k)) continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) {
        addonPriceOverrides[k] = Math.round(n);
      }
    }
  }

  const planRow = await masterDb.one<any>('SELECT features FROM subscription_plans WHERE id = ? LIMIT 1', [current.planId]);
  const defaultPlanFeatures = DEFAULT_PLANS.find((dp) => dp.code === current.planCode)?.features || {};
  const baseFeatures = {
    ...defaultPlanFeatures,
    ...parseJsonObj<Record<string, boolean>>(planRow?.features, {}),
  };

  await masterDb.tx(async (q) => {
    await q.exec(
      `UPDATE customer_subscriptions
       SET module_overrides = ?::jsonb,
           limit_overrides = ?::jsonb,
           addon_price_overrides = ?::jsonb,
           updated_at = now()
       WHERE tenant_id = ?`,
      [j(moduleOverrides), j(limitOverrides), j(addonPriceOverrides), tenantId],
    );

    await q.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
        previous_status, new_status, amount_minor, payment_status, performed_by, performed_by_name, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      [
        newId('subh'),
        current.id,
        tenantId,
        body.resetToPlanDefaults ? 'overrides_reset' : 'modules_customized',
        current.planId,
        current.planId,
        current.status,
        current.status,
        current.paymentStatus,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Developer',
        body.resetToPlanDefaults ? 'Reset customer overrides to plan defaults' : 'Updated customer-specific module/limit overrides',
      ],
    );

    if (!body.resetToPlanDefaults) {
      const pendingRows = await q.query<any>(
        `SELECT * FROM subscription_addon_requests WHERE tenant_id = ? AND status = 'pending'`,
        [tenantId],
      );
      for (const pRow of pendingRows) {
        const fKey = pRow.featureKey ?? pRow.feature_key;
        const fName = pRow.featureName ?? pRow.feature_name ?? fKey;
        const enabledAfter = fKey in moduleOverrides ? Boolean(moduleOverrides[fKey]) : Boolean(baseFeatures[fKey]);
        if (enabledAfter) {
          await q.exec(
            `UPDATE subscription_addon_requests
             SET status = 'approved',
                 reviewed_by = ?,
                 reviewed_by_name = ?,
                 reviewed_at = now(),
                 updated_at = now()
             WHERE id = ?`,
            [ctx.user?.id ?? null, ctx.user?.name ?? 'Developer', pRow.id],
          );
          await q.exec(
            `INSERT INTO subscription_history (
              id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
              previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
              performed_by, performed_by_name, feature_key, feature_label, notes
            ) VALUES (?, ?, ?, 'addon_purchase_approved', ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?)`,
            [
              newId('subh'),
              current.id,
              tenantId,
              current.planId,
              current.planId,
              current.status,
              current.status,
              pRow.billingCycle ?? pRow.billing_cycle ?? 'monthly',
              Number(pRow.amountMinor ?? pRow.amount_minor ?? 0),
              pRow.paymentRef ?? pRow.payment_ref ?? null,
              ctx.user?.id ?? null,
              ctx.user?.name ?? 'Developer',
              fKey,
              `Add-on: ${fName}`,
              `Fulfilled add-on via Custom Access Save: ${fName}`,
            ],
          );
        }
      }
    }
  });

  invalidateSubscriptionCache(tenantId);
  return getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true });
}

export async function requestFeatureAddonPurchase(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  body: any,
): Promise<{ subscription: CustomerSubscriptionView; request: FeatureAddonRequest }> {
  const featureKey = String(body?.featureKey || '').trim();
  const featureDef = PLAN_FEATURES.find((f) => f.key === featureKey);
  if (!featureDef) {
    throw bad('Invalid feature add-on selected.', 'INVALID_FEATURE');
  }

  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
  if (current.status === 'suspended' || current.status === 'cancelled') {
    throw forbidden('Your subscription is currently suspended.', 'SUBSCRIPTION_SUSPENDED');
  }
  if (current.isExpired || current.status === 'expired') {
    throw forbidden('Please renew your base subscription before purchasing add-ons.', 'SUBSCRIPTION_EXPIRED');
  }
  if (current.planCode === 'PREMIUM' || Boolean(current.effectiveFeatures?.[featureKey])) {
    throw bad(`${featureDef.name} is already unlocked on your subscription.`, 'ALREADY_UNLOCKED');
  }

  const existingPending = await masterDb.one<{ id: string }>(
    `SELECT id FROM subscription_addon_requests
     WHERE tenant_id = ? AND feature_key = ? AND status = 'pending'
     LIMIT 1`,
    [tenantId, featureKey],
  );
  if (existingPending) {
    throw bad(`An add-on request for ${featureDef.name} is already pending approval.`, 'ADDON_ALREADY_PENDING');
  }

  const monthlyMinor = getFeatureAddonMonthlyPriceMinor(featureKey, current.addonPrices);
  const billingCycle = body?.billingCycle === 'yearly' ? 'yearly' : 'monthly';
  const amountMinor = billingCycle === 'yearly' ? monthlyMinor * 12 : monthlyMinor;
  const paymentRef = body?.paymentRef ? String(body.paymentRef).trim() : null;
  const notes = body?.notes ? String(body.notes).trim() : null;
  const reqId = newId('addon');
  const featureLabel = `Add-on: ${featureDef.name}`;

  await masterDb.tx(async (q) => {
    await q.exec(
      `INSERT INTO subscription_addon_requests (
        id, subscription_id, tenant_id, feature_key, feature_name, plan_code,
        billing_cycle, amount_minor, status, payment_ref, notes,
        requested_by, requested_by_name
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      [
        reqId,
        current.id,
        tenantId,
        featureDef.key,
        featureDef.name,
        current.planCode,
        billingCycle,
        amountMinor,
        paymentRef,
        notes,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Owner',
      ],
    );

    await q.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, customer_user_id, action,
        previous_plan_id, new_plan_id, previous_status, new_status,
        billing_cycle, amount_minor, payment_status, payment_ref,
        performed_by, performed_by_name, feature_key, feature_label, notes
      ) VALUES (?, ?, ?, ?, 'addon_purchase_requested', ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      [
        newId('subh'),
        current.id,
        tenantId,
        ctx.user?.id ?? null,
        current.planId,
        current.planId,
        current.status,
        current.status,
        billingCycle,
        amountMinor,
        paymentRef,
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Owner',
        featureDef.key,
        featureLabel,
        notes || `Requested add-on: ${featureDef.name}`,
      ],
    );
  });

  invalidateSubscriptionCache(tenantId);
  const [subscription, reqRow] = await Promise.all([
    getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true }),
    masterDb.one<any>('SELECT * FROM subscription_addon_requests WHERE id = ?', [reqId]),
  ]);
  return { subscription, request: mapAddonRequestRow(reqRow) };
}

export async function reviewFeatureAddonRequest(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  requestId: string,
  body: any,
): Promise<CustomerSubscriptionView> {
  const decision = String(body?.action || body?.decision || '').trim().toLowerCase();
  if (decision !== 'approve' && decision !== 'reject') {
    throw bad("Decision must be 'approve' or 'reject'.", 'INVALID_ACTION');
  }

  const reqRow = await masterDb.one<any>(
    'SELECT * FROM subscription_addon_requests WHERE id = ? AND tenant_id = ? LIMIT 1',
    [requestId, tenantId],
  );
  if (!reqRow) throw notFound('Add-on request');
  if (reqRow.status !== 'pending') {
    throw bad(`This add-on request has already been ${reqRow.status}.`, 'ALREADY_PROCESSED');
  }

  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
  const featureKey = reqRow.featureKey ?? reqRow.feature_key;
  const featureName = reqRow.featureName ?? reqRow.feature_name ?? featureKey;
  const featureLabel = `Add-on: ${featureName}`;
  const amountMinor = Number(reqRow.amountMinor ?? reqRow.amount_minor ?? 0);
  const paymentRef = reqRow.paymentRef ?? reqRow.payment_ref ?? null;
  const billingCycle = (reqRow.billingCycle ?? reqRow.billing_cycle ?? 'monthly') as 'monthly' | 'yearly';
  const customNotes = body?.notes ? String(body.notes).trim() : body?.reason ? String(body.reason).trim() : null;

  await masterDb.tx(async (q) => {
    if (decision === 'approve') {
      const durationDays = getAddonDurationDays(billingCycle);
      const now = new Date();
      const latestActive = await q.one<any>(
        `SELECT start_date, expiry_date FROM subscription_addon_requests
         WHERE tenant_id = ? AND feature_key = ? AND status = 'approved' AND expiry_date > now()
         ORDER BY expiry_date DESC LIMIT 1`,
        [tenantId, featureKey],
      );
      const activeExpiry = latestActive?.expiryDate ?? latestActive?.expiry_date
        ? new Date(latestActive.expiryDate ?? latestActive.expiry_date)
        : null;
      const startAt = now;
      const baseExpiry = activeExpiry && activeExpiry.getTime() > now.getTime() ? activeExpiry : now;
      const expiryAt = new Date(baseExpiry.getTime() + durationDays * 86_400_000);

      const nextOverrides = { ...(current.moduleOverrides || {}) };
      delete nextOverrides[featureKey];
      if (featureKey in (current.moduleOverrides || {})) {
        await q.exec(
          `UPDATE customer_subscriptions
           SET module_overrides = ?::jsonb,
               updated_at = now()
           WHERE tenant_id = ?`,
          [j(nextOverrides), tenantId],
        );
      }
      await q.exec(
        `UPDATE subscription_addon_requests
         SET status = 'approved',
             start_date = ?,
             expiry_date = ?,
             reviewed_by = ?,
             reviewed_by_name = ?,
             reviewed_at = now(),
             updated_at = now()
         WHERE id = ?`,
        [startAt.toISOString(), expiryAt.toISOString(), ctx.user?.id ?? null, ctx.user?.name ?? 'Developer', requestId],
      );
      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          start_date, expiry_date, performed_by, performed_by_name, feature_key, feature_label, notes
        ) VALUES (?, ?, ?, 'addon_purchase_approved', ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newId('subh'),
          current.id,
          tenantId,
          current.planId,
          current.planId,
          current.status,
          current.status,
          billingCycle,
          amountMinor,
          paymentRef,
          startAt.toISOString(),
          expiryAt.toISOString(),
          ctx.user?.id ?? null,
          ctx.user?.name ?? 'Developer',
          featureKey,
          featureLabel,
          customNotes || `Approved add-on: ${featureName}`,
        ],
      );
    } else {
      await q.exec(
        `UPDATE subscription_addon_requests
         SET status = 'rejected',
             reviewed_by = ?,
             reviewed_by_name = ?,
             reviewed_at = now(),
             rejection_reason = ?,
             updated_at = now()
         WHERE id = ?`,
        [ctx.user?.id ?? null, ctx.user?.name ?? 'Developer', customNotes, requestId],
      );
      await q.exec(
        `INSERT INTO subscription_history (
          id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
          previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
          performed_by, performed_by_name, feature_key, feature_label, notes
        ) VALUES (?, ?, ?, 'addon_purchase_rejected', ?, ?, ?, ?, ?, ?, 'rejected', ?, ?, ?, ?, ?, ?)`,
        [
          newId('subh'),
          current.id,
          tenantId,
          current.planId,
          current.planId,
          current.status,
          current.status,
          billingCycle,
          amountMinor,
          paymentRef,
          ctx.user?.id ?? null,
          ctx.user?.name ?? 'Developer',
          featureKey,
          featureLabel,
          customNotes || `Rejected add-on: ${featureName}`,
        ],
      );
    }
  });

  invalidateSubscriptionCache(tenantId);
  return getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true });
}

export async function rechargeFeatureAddonByAdmin(
  masterDb: DB,
  ctx: Ctx,
  tenantId: string,
  body: any,
): Promise<CustomerSubscriptionView> {
  const featureKey = String(body?.featureKey || '').trim();
  const featureDef = PLAN_FEATURES.find((f) => f.key === featureKey);
  if (!featureDef) {
    throw bad('Invalid feature add-on selected.', 'INVALID_FEATURE');
  }

  const current = await getTenantSubscription(masterDb, tenantId, { skipCache: true });
  const rawCycle = String(body?.billingCycle || 'monthly').toLowerCase();
  const billingCycle = (rawCycle === 'yearly' ? 'yearly' : rawCycle === 'custom' ? 'custom' : 'monthly') as
    | 'monthly'
    | 'yearly'
    | 'custom';
  const durationDays =
    Number.isFinite(Number(body?.durationDays)) && Number(body.durationDays) > 0
      ? Math.round(Number(body.durationDays))
      : billingCycle === 'yearly'
        ? 365
        : 30;

  const monthlyMinor = getFeatureAddonMonthlyPriceMinor(featureKey, current.addonPrices);
  const defaultAmountMinor = billingCycle === 'yearly' ? monthlyMinor * 12 : monthlyMinor;
  const amountMinor =
    body?.amountMinor !== undefined && Number.isFinite(Number(body.amountMinor))
      ? Math.max(0, Math.round(Number(body.amountMinor)))
      : defaultAmountMinor;
  const paymentRef = body?.paymentRef ? String(body.paymentRef).trim() : null;
  const notes = body?.notes ? String(body.notes).trim() : null;
  const requestId = body?.requestId ? String(body.requestId).trim() : null;
  const rawPayStatus = String(body?.paymentStatus || 'paid').toLowerCase();
  const paymentStatus = (
    ['paid', 'pending', 'failed', 'trial', 'waived', 'expired'].includes(rawPayStatus) ? rawPayStatus : 'paid'
  ) as 'paid' | 'pending' | 'failed' | 'trial' | 'waived' | 'expired';
  const featureLabel = `Add-on: ${featureDef.name}`;

  await masterDb.tx(async (q) => {
    const now = new Date();
    let startAt = now;
    let expiryAt: Date;

    if (body?.startDate || body?.expiryDate) {
      const parsedStart = body.startDate ? new Date(body.startDate) : now;
      const parsedExpiry = body.expiryDate
        ? new Date(body.expiryDate)
        : new Date(parsedStart.getTime() + durationDays * 86_400_000);
      if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedExpiry.getTime())) {
        throw bad('Please provide valid Start Date and Expiry Date values.', 'INVALID_DATES');
      }
      startAt = parsedStart;
      expiryAt = parsedExpiry;
      if (paymentStatus === 'expired' && expiryAt.getTime() > now.getTime()) {
        expiryAt = now;
      }
    } else {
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
      startAt = now;
      expiryAt = paymentStatus === 'expired' ? now : new Date(baseExpiry.getTime() + durationDays * 86_400_000);
    }

    const rowStatus: 'approved' | 'pending' | 'rejected' =
      paymentStatus === 'pending' ? 'pending' : paymentStatus === 'failed' ? 'rejected' : 'approved';
    const isNowExpired = expiryAt.getTime() <= now.getTime();
    const histAction =
      rowStatus === 'pending'
        ? 'addon_purchase_requested'
        : rowStatus === 'rejected'
          ? 'addon_purchase_rejected'
          : isNowExpired
            ? 'addon_expired'
            : 'addon_purchase_approved';
    const histPayStatus = paymentStatus === 'expired' ? 'paid' : paymentStatus === 'failed' ? 'failed' : paymentStatus;

    const nextOverrides = { ...(current.moduleOverrides || {}) };
    delete nextOverrides[featureKey];
    if (featureKey in (current.moduleOverrides || {})) {
      await q.exec(
        `UPDATE customer_subscriptions
         SET module_overrides = ?::jsonb,
             updated_at = now()
         WHERE tenant_id = ?`,
        [j(nextOverrides), tenantId],
      );
    }

    let updatedExisting = 0;
    if (requestId) {
      updatedExisting = await q.exec(
        `UPDATE subscription_addon_requests
         SET billing_cycle = ?,
             amount_minor = ?,
             status = ?,
             payment_ref = ?,
             notes = ?,
             start_date = ?,
             expiry_date = ?,
             reviewed_by = COALESCE(?, reviewed_by),
             reviewed_by_name = COALESCE(?, reviewed_by_name),
             reviewed_at = now(),
             updated_at = now()
         WHERE id = ? AND tenant_id = ? AND feature_key = ?`,
        [
          billingCycle,
          amountMinor,
          rowStatus,
          paymentRef,
          notes || `Updated add-on (${billingCycle}) by ${ctx.user?.name ?? 'Developer'}`,
          startAt.toISOString(),
          expiryAt.toISOString(),
          ctx.user?.id ?? null,
          ctx.user?.name ?? 'Developer',
          requestId,
          tenantId,
          featureKey,
        ],
      );
    }

    if (updatedExisting === 0) {
      await q.exec(
        `INSERT INTO subscription_addon_requests (
          id, subscription_id, tenant_id, feature_key, feature_name, plan_code,
          billing_cycle, amount_minor, status, payment_ref, notes,
          start_date, expiry_date,
          requested_by, requested_by_name, reviewed_by, reviewed_by_name, reviewed_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, now(), now(), now())`,
        [
          newId('addon'),
          current.id,
          tenantId,
          featureDef.key,
          featureDef.name,
          current.planCode,
          billingCycle,
          amountMinor,
          rowStatus,
          paymentRef,
          notes || `Developer ${paymentStatus} (${billingCycle})`,
          startAt.toISOString(),
          expiryAt.toISOString(),
          ctx.user?.id ?? null,
          ctx.user?.name ?? 'Developer',
          ctx.user?.id ?? null,
          ctx.user?.name ?? 'Developer',
        ],
      );
    }

    // If explicitly locking/expiring or reducing expiry via manage modal, ensure no other older row leaves it unlocked
    if (rowStatus !== 'approved' || isNowExpired) {
      const clampIso = isNowExpired ? expiryAt.toISOString() : now.toISOString();
      await q.exec(
        `UPDATE subscription_addon_requests
         SET expiry_date = LEAST(expiry_date, ?::timestamptz),
             updated_at = now()
         WHERE tenant_id = ? AND feature_key = ? AND status = 'approved' AND expiry_date > ?::timestamptz`,
        [clampIso, tenantId, featureKey, clampIso],
      );
    }

    await q.exec(
      `INSERT INTO subscription_history (
        id, subscription_id, tenant_id, action, previous_plan_id, new_plan_id,
        previous_status, new_status, billing_cycle, amount_minor, payment_status, payment_ref,
        start_date, expiry_date, performed_by, performed_by_name, feature_key, feature_label, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId('subh'),
        current.id,
        tenantId,
        histAction,
        current.planId,
        current.planId,
        current.status,
        current.status,
        billingCycle,
        amountMinor,
        histPayStatus,
        paymentRef,
        startAt.toISOString(),
        expiryAt.toISOString(),
        ctx.user?.id ?? null,
        ctx.user?.name ?? 'Developer',
        featureDef.key,
        featureLabel,
        notes || `Developer managed add-on ${featureDef.name} (${paymentStatus})`,
      ],
    );
  });

  invalidateSubscriptionCache(tenantId);
  return getTenantSubscription(masterDb, tenantId, { skipCache: true, includeHistory: true });
}

export async function listGlobalSubscriptionHistory(
  masterDb: DB,
  query: Record<string, string> = {},
): Promise<SubscriptionHistoryEntry[]> {
  const rows = await masterDb.query<any>(
    `SELECT sh.*, COALESCE(t.shop_name, t.name) AS shop_name, sp.code AS plan_code
     FROM subscription_history sh
     JOIN tenants t ON t.id = sh.tenant_id
     LEFT JOIN subscription_plans sp ON sp.id = sh.new_plan_id
     WHERE t.id <> ?
     ORDER BY sh.created_at DESC
     LIMIT 300`,
    [DEVELOPER_PLATFORM_TENANT_ID],
  );

  let items: SubscriptionHistoryEntry[] = rows.map((h) => ({
    id: h.id,
    subscriptionId: h.subscriptionId ?? h.subscription_id,
    tenantId: h.tenantId ?? h.tenant_id,
    customerUserId: h.customerUserId ?? h.customer_user_id ?? null,
    action: h.action,
    previousPlanId: h.previousPlanId ?? h.previous_plan_id ?? null,
    newPlanId: h.newPlanId ?? h.new_plan_id ?? null,
    previousStatus: h.previousStatus ?? h.previous_status ?? null,
    newStatus: h.newStatus ?? h.new_status ?? null,
    billingCycle: h.billingCycle ?? h.billing_cycle ?? null,
    amountMinor: Number(h.amountMinor ?? h.amount_minor ?? 0),
    paymentStatus: h.paymentStatus ?? h.payment_status ?? 'pending',
    paymentRef: h.paymentRef ?? h.payment_ref ?? null,
    startDate: h.startDate ?? h.start_date ?? null,
    expiryDate: h.expiryDate ?? h.expiry_date ?? null,
    performedBy: h.performedBy ?? h.performed_by ?? null,
    performedByName: h.performedByName ?? h.performed_by_name ?? null,
    featureKey: h.featureKey ?? h.feature_key ?? null,
    featureLabel: h.featureLabel ?? h.feature_label ?? null,
    notes: h.notes ?? null,
    createdAt: h.createdAt ?? h.created_at,
    shopName: h.shopName ?? h.shop_name ?? null,
    planCode: h.planCode ?? h.plan_code ?? null,
  }));

  const search = (query.search || query.q || '').trim().toLowerCase();
  const action = (query.action || '').trim().toLowerCase();
  const paymentStatus = (query.paymentStatus || '').trim().toLowerCase();

  if (search) {
    items = items.filter(
      (i) =>
        (i.shopName || '').toLowerCase().includes(search) ||
        (i.paymentRef || '').toLowerCase().includes(search) ||
        (i.notes || '').toLowerCase().includes(search) ||
        (i.featureLabel || '').toLowerCase().includes(search) ||
        (i.planCode || '').toLowerCase().includes(search),
    );
  }
  if (action && action !== 'all') {
    items = items.filter((i) => i.action.toLowerCase() === action);
  }
  if (paymentStatus && paymentStatus !== 'all') {
    items = items.filter((i) => i.paymentStatus.toLowerCase() === paymentStatus);
  }
  return items;
}

export async function assertAnyFeatureAccess(
  masterDb: DB,
  tenantId: string,
  features: string[],
): Promise<void> {
  if (!tenantId || tenantId === DEVELOPER_PLATFORM_TENANT_ID) return;
  const sub = await getTenantSubscription(masterDb, tenantId);
  if (sub.status === 'suspended' || sub.status === 'cancelled') {
    throw forbidden('Your subscription is currently suspended. Please contact support.', 'SUBSCRIPTION_SUSPENDED');
  }
  if (sub.isExpired || sub.status === 'expired') {
    throw forbidden('Your subscription has expired. Please renew your plan to continue.', 'SUBSCRIPTION_EXPIRED');
  }
  if (!sub.isPaidActive) {
    throw forbidden('Active subscription or trial required for this feature.', 'SUBSCRIPTION_REQUIRED');
  }
  const hasAny = features.some((f) => Boolean(sub.effectiveFeatures[f]));
  if (!hasAny) {
    throw forbidden(
      `This feature requires a higher subscription plan or custom module unlock.`,
      'FEATURE_LOCKED',
      { requiredFeatures: features, planCode: sub.planCode },
    );
  }
}

export async function assertPlanLimit(
  masterDb: DB,
  tenantId: string,
  limitKey: keyof PlanLimits,
  currentCount: number,
  incomingCount = 1,
): Promise<void> {
  if (!tenantId || tenantId === DEVELOPER_PLATFORM_TENANT_ID) return;
  const sub = await getTenantSubscription(masterDb, tenantId, { skipCache: true });

  if (limitKey === 'maxBranches' && !sub.effectiveFeatures?.multi_branch && currentCount >= 1) {
    throw forbidden(
      `Multi-Branch Access is disabled on your ${sub.planName || sub.planCode} plan (Single Store Only). Please upgrade your plan to add branches.`,
      'PLAN_LIMIT_EXCEEDED',
      {
        upgradeRequired: true,
        limitKey: 'maxBranches',
        current: currentCount,
        limit: sub.effectiveLimits.maxBranches,
        planCode: sub.planCode,
      },
    );
  }

  const limit = Number(sub.effectiveLimits?.[limitKey] ?? 0);
  if (!limit || isUnlimitedPlanLimit(limitKey, limit)) return;
  if (currentCount + incomingCount <= limit) return;

  const labels: Record<keyof PlanLimits, string> = {
    maxProducts: `Product DB limit reached (${currentCount}/${limit} on ${sub.planName || sub.planCode}). Please upgrade your plan to add more products.`,
    maxBranches: `Branch limit reached (${currentCount}/${limit} on ${sub.planName || sub.planCode}). Please upgrade your plan to add more branches.`,
    maxManagers: `Store Manager limit reached (${currentCount}/${limit} on ${sub.planName || sub.planCode}). Please upgrade your plan to add more managers.`,
    maxCashiers: `Cashier limit reached (${currentCount}/${limit} per branch on ${sub.planName || sub.planCode}). Please upgrade your plan to add more cashiers.`,
    maxCounters: `Counter limit reached (${currentCount}/${limit} per branch on ${sub.planName || sub.planCode}). Please upgrade your plan to add more counters.`,
  };

  throw forbidden(labels[limitKey], 'PLAN_LIMIT_EXCEEDED', {
    upgradeRequired: true,
    limitKey,
    current: currentCount,
    limit,
    planCode: sub.planCode,
  });
}
