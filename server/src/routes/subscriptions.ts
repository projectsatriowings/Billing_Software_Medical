// server/src/routes/subscriptions.ts
import { PLAN_FEATURES } from '../../../shared/plans.ts';
import { requireUser } from '../auth.ts';
import { forbidden, type Router } from '../http.ts';
import {
  createPlan,
  getFeatureAddonPrices,
  getTenantSubscription,
  listAllCustomerSubscriptions,
  listGlobalSubscriptionHistory,
  listPlans,
  manageCustomerSubscription,
  rechargeFeatureAddonByAdmin,
  requestCustomerPlanChange,
  requestFeatureAddonPurchase,
  reviewFeatureAddonRequest,
  updateCustomerModuleOverrides,
  updateFeatureAddonPrices,
  updatePlan,
} from '../services/subscriptionService.ts';

export function assertDeveloper(user: { role: string } | null) {
  if (!user) throw forbidden('Authentication required.');
  if (user.role !== 'developer') {
    throw forbidden(
      'Only the authenticated Developer account can access subscription and customer administration.',
      'DEVELOPER_REQUIRED',
    );
  }
}

function assertCustomerOwner(user: { role: string } | null) {
  if (!user) throw forbidden('Authentication required.');
  if (user.role !== 'owner' && user.role !== 'developer') {
    throw forbidden('Only the store owner can manage subscription renewals or upgrades.', 'OWNER_REQUIRED');
  }
}

export function registerSubscriptions(r: Router) {
  // Client routes (always reachable even when expired)
  r.get('/api/subscription/plans', requireUser, async (ctx) => ({
    success: true,
    plans: await listPlans(ctx.masterDb, false),
    featureCatalog: PLAN_FEATURES,
    addonPrices: await getFeatureAddonPrices(ctx.masterDb),
  }));

  r.get('/api/subscription/me', requireUser, async (ctx) => {
    const subscription = await getTenantSubscription(ctx.masterDb, ctx.user!.tenantId, {
      skipCache: true,
      includeHistory: true,
    });
    return {
      success: true,
      subscription,
      featureCatalog: PLAN_FEATURES,
      addonPrices: subscription.addonPrices || (await getFeatureAddonPrices(ctx.masterDb)),
    };
  });

  r.post('/api/subscription/me/renew', requireUser, async (ctx) => {
    assertCustomerOwner(ctx.user);
    const body = ctx.body ?? {};
    const subscription = await requestCustomerPlanChange(ctx.masterDb, ctx, ctx.user!.tenantId, {
      planId: body.planId,
      planCode: body.planCode,
      proStoreOption: body.proStoreOption,
      billingCycle: body.billingCycle || 'monthly',
      paymentRef: body.paymentRef,
      notes: body.notes,
    });
    return { success: true, subscription };
  });

  r.post('/api/subscription/me/addons', requireUser, async (ctx) => {
    assertCustomerOwner(ctx.user);
    const body = ctx.body ?? {};
    const result = await requestFeatureAddonPurchase(ctx.masterDb, ctx, ctx.user!.tenantId, {
      featureKey: body.featureKey,
      billingCycle: body.billingCycle || 'monthly',
      paymentRef: body.paymentRef,
      notes: body.notes,
    });
    return { success: true, subscription: result.subscription, request: result.request };
  });

  // Developer routes (role === 'developer' only)
  r.get('/api/admin/plans', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    return {
      success: true,
      plans: await listPlans(ctx.masterDb, true),
      featureCatalog: PLAN_FEATURES,
      addonPrices: await getFeatureAddonPrices(ctx.masterDb),
    };
  });

  r.get('/api/admin/addon-pricing', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    return { success: true, addonPrices: await getFeatureAddonPrices(ctx.masterDb) };
  });

  r.put('/api/admin/addon-pricing', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const addonPrices = await updateFeatureAddonPrices(ctx.masterDb, ctx, ctx.body ?? {});
    return { success: true, addonPrices };
  });

  r.post('/api/admin/plans', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    return { success: true, plan: await createPlan(ctx.masterDb, ctx, ctx.body ?? {}) };
  });

  r.put('/api/admin/plans/:id', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    return { success: true, plan: await updatePlan(ctx.masterDb, ctx, ctx.params.id, ctx.body ?? {}) };
  });

  r.patch('/api/admin/plans/:id', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    return { success: true, plan: await updatePlan(ctx.masterDb, ctx, ctx.params.id, ctx.body ?? {}) };
  });

  r.get('/api/admin/subscriptions', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const [subscriptions, plans, addonPrices] = await Promise.all([
      listAllCustomerSubscriptions(ctx.masterDb, ctx.query ?? {}),
      listPlans(ctx.masterDb, true),
      getFeatureAddonPrices(ctx.masterDb),
    ]);
    return { success: true, subscriptions, plans, featureCatalog: PLAN_FEATURES, addonPrices };
  });

  r.get('/api/admin/subscriptions/:tenantId', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const subscription = await getTenantSubscription(ctx.masterDb, ctx.params.tenantId, {
      skipCache: true,
      includeHistory: true,
    });
    return {
      success: true,
      subscription,
      featureCatalog: PLAN_FEATURES,
      addonPrices: subscription.addonPrices || (await getFeatureAddonPrices(ctx.masterDb)),
    };
  });

  r.put('/api/admin/subscriptions/:tenantId', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const subscription = await manageCustomerSubscription(ctx.masterDb, ctx, ctx.params.tenantId, ctx.body ?? {});
    return { success: true, subscription };
  });

  r.put('/api/admin/subscriptions/:tenantId/modules', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const subscription = await updateCustomerModuleOverrides(ctx.masterDb, ctx, ctx.params.tenantId, ctx.body ?? {});
    return { success: true, subscription };
  });

  r.post('/api/admin/subscriptions/:tenantId/addons/recharge', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const subscription = await rechargeFeatureAddonByAdmin(
      ctx.masterDb,
      ctx,
      ctx.params.tenantId,
      ctx.body ?? {},
    );
    return { success: true, subscription };
  });

  r.post('/api/admin/subscriptions/:tenantId/addons/:requestId', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const subscription = await reviewFeatureAddonRequest(
      ctx.masterDb,
      ctx,
      ctx.params.tenantId,
      ctx.params.requestId,
      ctx.body ?? {},
    );
    return { success: true, subscription };
  });

  r.get('/api/admin/subscription-history', requireUser, async (ctx) => {
    assertDeveloper(ctx.user);
    const history = await listGlobalSubscriptionHistory(ctx.masterDb, ctx.query ?? {});
    return { success: true, history };
  });
}
