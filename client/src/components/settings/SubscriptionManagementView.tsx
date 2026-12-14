// client/src/components/settings/SubscriptionManagementView.tsx
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  PLAN_FEATURES,
  getFeatureAddonMonthlyPriceMinor,
  getPlanPriceMinor,
  type CustomerSubscriptionView,
  type PlanFeatureDef,
  type SubscriptionPlan,
} from '../../../../shared/plans.ts';
import {
  cancelAutopaySubscription,
  fetchMySubscription,
  fetchSubscriptionPlans,
  retryTenantProvisioning,
} from '../../api.ts';
import { RazorpayCheckout } from '../payment/RazorpayCheckout';
import {
  Crown,
  CheckCircle2,
  RefreshCw,
  Sparkles,
  ShieldCheck,
  Lock,
  Clock,
  ShoppingBag,
  X,
  Repeat,
} from 'lucide-react';

interface Props {
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
  onSubscriptionUpdated?: (sub: CustomerSubscriptionView) => void;
}

function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtRupees(minor: number): string {
  return `₹${(Number(minor || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

const PLAN_TIER_RANK: Record<string, number> = {
  FREE: 0,
  TRIAL: 0,
  STANDARD: 1,
  PRO: 2,
  PREMIUM: 3,
};

function getPlanChangeDirection(currentCode?: string | null, targetCode?: string | null): 'same' | 'upgrade' | 'downgrade' {
  const cur = String(currentCode || '').toUpperCase();
  const tgt = String(targetCode || '').toUpperCase();
  if (!cur || cur === tgt) return 'same';
  const curRank = PLAN_TIER_RANK[cur] ?? 1;
  const tgtRank = PLAN_TIER_RANK[tgt] ?? 1;
  return tgtRank < curRank ? 'downgrade' : 'upgrade';
}

export const SubscriptionManagementView: React.FC<Props> = ({
  showToast = (m) => alert(m),
  onSubscriptionUpdated,
}) => {
  const [loading, setLoading] = useState(true);
  const [subscription, setSubscription] = useState<CustomerSubscriptionView | null>(null);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [addonPrices, setAddonPrices] = useState<Record<string, number>>({});

  const [selectedPlanCode, setSelectedPlanCode] = useState('PRO');
  const [proStoreOption, setProStoreOption] = useState<3 | 5>(3);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [retryingProv, setRetryingProv] = useState(false);
  const [plansLoadError, setPlansLoadError] = useState(false);
  const [planAutopay, setPlanAutopay] = useState(true);
  const [cancellingAutopayId, setCancellingAutopayId] = useState<string | null>(null);

  // Add-on purchase modal state
  const [addonTarget, setAddonTarget] = useState<PlanFeatureDef | null>(null);
  const [addonCycle, setAddonCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [addonAutopay, setAddonAutopay] = useState(true);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const onSubscriptionUpdatedRef = useRef(onSubscriptionUpdated);
  onSubscriptionUpdatedRef.current = onSubscriptionUpdated;
  const loadingInFlightRef = useRef(false);

  const load = useCallback(async () => {
    if (loadingInFlightRef.current) return;
    loadingInFlightRef.current = true;
    setLoading(true);
    setPlansLoadError(false);
    try {
      const [meRes, plansRes] = await Promise.all([fetchMySubscription(), fetchSubscriptionPlans()]);
      setSubscription(meRes.subscription);
      onSubscriptionUpdatedRef.current?.(meRes.subscription);
      setPlans(plansRes.plans || []);
      if (!plansRes.plans || plansRes.plans.length === 0) setPlansLoadError(true);
      setAddonPrices(meRes.addonPrices || meRes.subscription?.addonPrices || plansRes.addonPrices || {});
      if (meRes.subscription?.planCode) {
        setSelectedPlanCode(meRes.subscription.planCode);
        if (meRes.subscription.proStoreOption === 5) setProStoreOption(5);
      }
    } catch (err: any) {
      setPlansLoadError(true);
      showToastRef.current?.(err?.message || 'Failed to load subscription details', 'error');
    } finally {
      loadingInFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRetryProvisioningBanner = async () => {
    setRetryingProv(true);
    try {
      const res = await retryTenantProvisioning();
      setSubscription(res.subscription);
      onSubscriptionUpdated?.(res.subscription);
      showToast(
        res.provisioningStatus === 'active'
          ? 'Workspace database provisioned successfully!'
          : 'Provisioning is still pending or failed. Please retry shortly.',
        res.provisioningStatus === 'active' ? 'success' : 'error',
      );
    } catch (err: any) {
      showToast(err?.message || 'Failed to retry workspace provisioning', 'error');
    } finally {
      setRetryingProv(false);
    }
  };

  const selectedPlanObj = plans.find((p) => p.code === selectedPlanCode);
  const selectedPlanAmountMinor = selectedPlanObj
    ? getPlanPriceMinor(selectedPlanObj, billingCycle, selectedPlanCode === 'PRO' ? proStoreOption : undefined)
    : undefined;

  const isPremiumPlan = String(subscription?.planCode || '').toUpperCase() === 'PREMIUM';
  const pendingAddonRequests = subscription?.pendingAddonRequests || [];
  const pendingByFeature = useMemo(() => {
    const map = new Map<string, (typeof pendingAddonRequests)[number]>();
    for (const r of pendingAddonRequests) {
      map.set(r.featureKey, r);
    }
    return map;
  }, [pendingAddonRequests]);

  const latestApprovedAddonByFeature = useMemo(() => {
    const map = new Map<string, (typeof pendingAddonRequests)[number]>();
    const approved = (subscription?.addonRequests || [])
      .filter((r) => r.status === 'approved')
      .sort((a, b) => new Date(b.expiryDate || b.reviewedAt || b.createdAt).getTime() - new Date(a.expiryDate || a.reviewedAt || a.createdAt).getTime());
    for (const r of approved) {
      if (!map.has(r.featureKey)) map.set(r.featureKey, r);
    }
    return map;
  }, [subscription?.addonRequests]);

  const autopayList = subscription?.autopaySubscriptions || [];
  const activePlanAutopay = useMemo(
    () =>
      autopayList.find(
        (ap) =>
          ap.targetType === 'plan' &&
          ['active', 'authenticated', 'pending', 'halted'].includes(String(ap.status).toLowerCase()),
      ) || null,
    [autopayList],
  );
  const activeAddonAutopayByFeature = useMemo(() => {
    const map = new Map<string, (typeof autopayList)[number]>();
    for (const ap of autopayList) {
      if (
        ap.targetType === 'addon' &&
        ap.featureKey &&
        ['active', 'authenticated', 'pending', 'halted'].includes(String(ap.status).toLowerCase()) &&
        !map.has(ap.featureKey)
      ) {
        map.set(ap.featureKey, ap);
      }
    }
    return map;
  }, [autopayList]);

  const handleCancelAutopay = async (autopayId: string, label: string) => {
    setCancellingAutopayId(autopayId);
    try {
      const res = await cancelAutopaySubscription({ autopayId, cancelAtCycleEnd: true });
      setSubscription(res.subscription);
      onSubscriptionUpdated?.(res.subscription);
      showToast(`AutoPay auto-renewal turned off for ${label}. Your paid access stays active until expiry.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to turn off AutoPay', 'error');
    } finally {
      setCancellingAutopayId(null);
    }
  };

  const enabledFeaturesCount = useMemo(() => {
    if (!subscription) return 0;
    if (isPremiumPlan) return PLAN_FEATURES.length;
    return PLAN_FEATURES.filter((f) => Boolean(subscription.effectiveFeatures?.[f.key])).length;
  }, [isPremiumPlan, subscription]);

  if (loading && !subscription) {
    return <div style={{ padding: '2rem', color: '#64748b' }}>Loading My Subscription...</div>;
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Provisioning Recovery / Pending Payment Alerts */}
      {subscription?.paymentStatus === 'paid' && subscription?.provisioningStatus === 'failed' && (
        <div
          style={{
            background: '#fff7ed',
            border: '1.5px solid #fdba74',
            borderRadius: '14px',
            padding: '1rem 1.25rem',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.85rem',
          }}
        >
          <div style={{ color: '#9a3412', fontSize: '0.86rem' }}>
            <strong>Payment Verified — Workspace Setup Needs Retry</strong>
            <div style={{ marginTop: '2px', fontSize: '0.8rem' }}>
              Your subscription payment succeeded, so you will not be charged again. Retry workspace database provisioning below.
            </div>
          </div>
          <button
            type="button"
            disabled={retryingProv}
            onClick={handleRetryProvisioningBanner}
            style={{
              padding: '0.55rem 1.05rem',
              borderRadius: '10px',
              border: 'none',
              background: '#ea580c',
              color: '#ffffff',
              fontWeight: 700,
              cursor: retryingProv ? 'not-allowed' : 'pointer',
            }}
          >
            {retryingProv ? 'Retrying Setup...' : 'Retry Workspace Setup'}
          </button>
        </div>
      )}

      {(subscription?.status === 'pending_payment' || subscription?.status === 'expired' || subscription?.isExpired) && (
        <div
          style={{
            background: '#fef2f2',
            border: '1.5px solid #fecaca',
            borderRadius: '14px',
            padding: '0.95rem 1.25rem',
            color: '#991b1b',
            fontSize: '0.85rem',
            fontWeight: 600,
          }}
        >
          {subscription?.status === 'pending_payment'
            ? 'Your store subscription is awaiting payment verification. Complete Razorpay checkout below for instant activation.'
            : 'Your subscription has expired. Renew online via Razorpay below to restore full access immediately.'}
        </div>
      )}

      {/* Current Subscription Summary Card */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '1.4rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem' }}>
            <div style={{ width: 42, height: 42, borderRadius: '12px', background: '#faf5ff', color: '#6b21a8', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid #e9d5ff' }}>
              <Crown size={20} />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800 }}>My Subscription</h3>
              <div style={{ fontSize: '0.82rem', color: '#64748b' }}>
                Plan: <strong>{subscription?.planName || subscription?.planCode}</strong>
                {subscription?.planCode === 'PRO' && subscription?.proStoreOption ? ` (${subscription.proStoreOption} Stores)` : ''} · Status: <strong>{subscription?.status}</strong>
              </div>
            </div>
          </div>
          <button type="button" onClick={load} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '0.45rem 0.85rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer', fontSize: '0.82rem' }}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0.85rem', marginTop: '1.1rem' }}>
          <div style={{ padding: '0.8rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Start Date</div>
            <div style={{ fontWeight: 700, marginTop: '3px' }}>{fmtDate(subscription?.startDate)}</div>
          </div>
          <div style={{ padding: '0.8rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Expiry Date</div>
            <div style={{ fontWeight: 700, marginTop: '3px' }}>{fmtDate(subscription?.expiryDate)}</div>
          </div>
          <div style={{ padding: '0.8rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Remaining Days</div>
            <div style={{ fontWeight: 800, fontSize: '1.15rem', color: (subscription?.remainingDays || 0) <= 5 ? '#b91c1c' : '#047857', marginTop: '2px' }}>
              {subscription?.remainingDays ?? 0} days
            </div>
          </div>
          <div style={{ padding: '0.8rem', borderRadius: '12px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.72rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Payment Status</div>
            <div style={{ fontWeight: 700, marginTop: '3px', textTransform: 'capitalize' }}>{subscription?.paymentStatus}</div>
          </div>
        </div>

        {activePlanAutopay && (
          <div
            style={{
              marginTop: '0.9rem',
              padding: '0.7rem 0.95rem',
              borderRadius: '11px',
              background: activePlanAutopay.cancelAtCycleEnd ? '#fffbeb' : '#f0fdf4',
              border: activePlanAutopay.cancelAtCycleEnd ? '1px solid #fde68a' : '1px solid #bbf7d0',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '0.75rem',
              fontSize: '0.82rem',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: activePlanAutopay.cancelAtCycleEnd ? '#92400e' : '#166534', fontWeight: 600 }}>
              <Repeat size={15} />
              <span>
                <strong>Plan AutoPay ({activePlanAutopay.billingCycle}):</strong>{' '}
                {activePlanAutopay.cancelAtCycleEnd
                  ? `Scheduled to stop on ${fmtDate(activePlanAutopay.currentEnd || subscription?.expiryDate)}`
                  : `${activePlanAutopay.status === 'halted' ? 'Paused / Payment Retrying' : 'Active Auto-Renewal'} · ${fmtRupees(activePlanAutopay.amountMinor)}/${activePlanAutopay.billingCycle === 'yearly' ? 'yr' : 'mo'}`}
              </span>
            </div>
            {!activePlanAutopay.cancelAtCycleEnd && (
              <button
                type="button"
                disabled={cancellingAutopayId === activePlanAutopay.id}
                onClick={() => void handleCancelAutopay(activePlanAutopay.id, `${activePlanAutopay.planCode} Plan`)}
                style={{
                  padding: '0.32rem 0.75rem',
                  borderRadius: '8px',
                  border: '1px solid #fca5a5',
                  background: '#ffffff',
                  color: '#b91c1c',
                  fontSize: '0.76rem',
                  fontWeight: 700,
                  cursor: cancellingAutopayId === activePlanAutopay.id ? 'not-allowed' : 'pointer',
                }}
              >
                {cancellingAutopayId === activePlanAutopay.id ? 'Stopping...' : 'Stop AutoPay'}
              </button>
            )}
          </div>
        )}

        {pendingAddonRequests.length > 0 && (
          <div
            style={{
              marginTop: '1rem',
              padding: '0.75rem 0.95rem',
              borderRadius: '12px',
              background: '#fffbeb',
              border: '1px solid #fde68a',
              fontSize: '0.82rem',
              color: '#92400e',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.35rem',
            }}
          >
            <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Clock size={15} /> Pending Add-on Purchase Requests ({pendingAddonRequests.length})
            </div>
            {pendingAddonRequests.map((req) => (
              <div key={req.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                <strong>{req.featureName}</strong> ({fmtRupees(req.amountMinor)} / mo)
                {req.paymentRef ? <span>· Ref: <code>{req.paymentRef}</code></span> : null}
                <span>— awaiting Developer approval</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Plan Feature Entitlements Card */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '1.35rem 1.4rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <ShieldCheck size={20} color="#059669" />
            <div>
              <h4 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, color: '#0f172a' }}>Plan Feature Entitlements</h4>
              {!isPremiumPlan && (
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                  Locked modules on <strong>{subscription?.planCode}</strong> can be bought individually as monthly add-ons (all modules are free in Premium).
                </div>
              )}
            </div>
          </div>
          <span
            style={{
              padding: '0.3rem 0.85rem',
              borderRadius: '999px',
              background: '#faf5ff',
              border: '1px solid #e9d5ff',
              color: '#49364a',
              fontSize: '0.8rem',
              fontWeight: 800,
            }}
          >
            {enabledFeaturesCount} / {PLAN_FEATURES.length} Enabled
          </span>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(225px, 1fr))',
            gap: '0.65rem',
          }}
        >
          {PLAN_FEATURES.map((f) => {
            const isActive = isPremiumPlan || Boolean(subscription?.effectiveFeatures?.[f.key]);
            const pendingReq = pendingByFeature.get(f.key);
            const approvedAddon = latestApprovedAddonByFeature.get(f.key);
            const isExpiredAddon = Boolean(!isActive && approvedAddon?.isExpired);
            const priceMinor = getFeatureAddonMonthlyPriceMinor(f.key, addonPrices);

            if (isActive) {
              const addonAutopayMandate = activeAddonAutopayByFeature.get(f.key);
              return (
                <div
                  key={f.key}
                  title={f.description}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    padding: '0.72rem 0.85rem',
                    borderRadius: '11px',
                    background: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                    <CheckCircle2 size={16} color="#059669" style={{ flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.83rem', fontWeight: 600, color: '#14532d', lineHeight: 1.25 }}>
                        {f.name}
                      </div>
                      {approvedAddon?.expiryDate && !isPremiumPlan && (
                        <div style={{ fontSize: '0.69rem', color: '#047857', marginTop: '2px' }}>
                          Add-on valid till {fmtDate(approvedAddon.expiryDate)} ({approvedAddon.remainingDays ?? 0}d left)
                        </div>
                      )}
                      {addonAutopayMandate && !isPremiumPlan && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '3px', flexWrap: 'wrap' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontSize: '0.66rem', fontWeight: 800, padding: '1px 6px', borderRadius: '999px', background: addonAutopayMandate.cancelAtCycleEnd ? '#fef3c7' : '#dcfce7', color: addonAutopayMandate.cancelAtCycleEnd ? '#92400e' : '#166534', border: addonAutopayMandate.cancelAtCycleEnd ? '1px solid #fde68a' : '1px solid #86efac' }}>
                            <Repeat size={10} />
                            {addonAutopayMandate.cancelAtCycleEnd ? 'AutoPay Stopping' : 'AutoPay Enabled'}
                          </span>
                          {!addonAutopayMandate.cancelAtCycleEnd && (
                            <button
                              type="button"
                              disabled={cancellingAutopayId === addonAutopayMandate.id}
                              onClick={() => void handleCancelAutopay(addonAutopayMandate.id, f.name)}
                              style={{ background: 'none', border: 'none', padding: 0, fontSize: '0.68rem', fontWeight: 700, color: '#b91c1c', cursor: 'pointer', textDecoration: 'underline' }}
                            >
                              {cancellingAutopayId === addonAutopayMandate.id ? 'Stopping...' : 'Stop AutoPay'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#047857', flexShrink: 0 }}>
                    Active
                  </span>
                </div>
              );
            }

            // Locked / Expired card for Standard / Pro with developer-fixed price & Buy / Recharge action
            return (
              <div
                key={f.key}
                title={f.description}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '0.55rem',
                  padding: '0.75rem 0.85rem',
                  borderRadius: '11px',
                  background: isExpiredAddon ? '#fff5f5' : pendingReq ? '#fffbeb' : '#f8fafc',
                  border: isExpiredAddon ? '1px solid #fecaca' : pendingReq ? '1px solid #fde68a' : '1px solid #cbd5e1',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.45rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                    <Lock size={15} color={isExpiredAddon ? '#b91c1c' : pendingReq ? '#d97706' : '#49364a'} style={{ flexShrink: 0 }} />
                    <span style={{ fontSize: '0.83rem', fontWeight: 700, color: '#1e293b', lineHeight: 1.25 }}>
                      {f.name}
                    </span>
                  </div>
                  <span
                    style={{
                      fontSize: '0.72rem',
                      fontWeight: 800,
                      padding: '2px 7px',
                      borderRadius: '999px',
                      background: '#f3e8ff',
                      color: '#49364a',
                      border: '1px solid #d8b4fe',
                      whiteSpace: 'nowrap',
                      flexShrink: 0,
                    }}
                  >
                    {fmtRupees(priceMinor)}/mo
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem' }}>
                  <span style={{ fontSize: '0.71rem', fontWeight: 700, color: isExpiredAddon ? '#b91c1c' : pendingReq ? '#b45309' : '#64748b' }}>
                    {isExpiredAddon
                      ? `Expired ${fmtDate(approvedAddon?.expiryDate)}`
                      : pendingReq
                        ? 'Pending Approval'
                        : 'Locked on plan'}
                  </span>
                  {pendingReq ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '0.25rem 0.55rem',
                        borderRadius: '7px',
                        background: '#fef3c7',
                        color: '#92400e',
                        border: '1px solid #fcd34d',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                      }}
                    >
                      <Clock size={12} /> Requested
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setAddonTarget(f);
                        setAddonCycle('monthly');
                        setAddonAutopay(true);
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '0.28rem 0.65rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: isExpiredAddon ? '#b91c1c' : '#49364a',
                        color: '#ffffff',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <ShoppingBag size={12} /> {isExpiredAddon ? 'Recharge' : 'Buy'} {fmtRupees(priceMinor)}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Instant Online Payment & Plan Upgrade Cards */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '1.4rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, fontSize: '1rem' }}>
            <Sparkles size={17} color="#6b21a8" /> Pay Online (Instant Activation), Renew or Upgrade
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '9px' }}>
              <button
                type="button"
                onClick={() => setPlanAutopay(true)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '0.35rem 0.72rem',
                  borderRadius: '7px',
                  border: 'none',
                  background: planAutopay ? '#15803d' : 'transparent',
                  color: planAutopay ? '#ffffff' : '#475569',
                  fontWeight: 700,
                  fontSize: '0.76rem',
                  cursor: 'pointer',
                }}
              >
                <Repeat size={12} /> AutoPay
              </button>
              <button
                type="button"
                onClick={() => setPlanAutopay(false)}
                style={{
                  padding: '0.35rem 0.72rem',
                  borderRadius: '7px',
                  border: 'none',
                  background: !planAutopay ? '#49364a' : 'transparent',
                  color: !planAutopay ? '#ffffff' : '#475569',
                  fontWeight: 700,
                  fontSize: '0.76rem',
                  cursor: 'pointer',
                }}
              >
                One-Time
              </button>
            </div>
            <div style={{ display: 'inline-flex', background: '#f1f5f9', padding: '3px', borderRadius: '9px' }}>
              <button
                type="button"
                onClick={() => setBillingCycle('monthly')}
                style={{
                  padding: '0.35rem 0.75rem',
                  borderRadius: '7px',
                  border: 'none',
                  background: billingCycle === 'monthly' ? '#49364a' : 'transparent',
                  color: billingCycle === 'monthly' ? '#ffffff' : '#475569',
                  fontWeight: 700,
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                }}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setBillingCycle('yearly')}
                style={{
                  padding: '0.35rem 0.75rem',
                  borderRadius: '7px',
                  border: 'none',
                  background: billingCycle === 'yearly' ? '#49364a' : 'transparent',
                  color: billingCycle === 'yearly' ? '#ffffff' : '#475569',
                  fontWeight: 700,
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                }}
              >
                Yearly
              </button>
            </div>
          </div>
        </div>

        {plansLoadError && (
          <div style={{ padding: '0.75rem 0.95rem', borderRadius: '10px', background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', fontSize: '0.82rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span>Unable to load live plan pricing. Retry before paying.</span>
            <button type="button" onClick={load} style={{ padding: '0.35rem 0.8rem', borderRadius: '8px', border: 'none', background: '#991b1b', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
              Retry Loading Plans
            </button>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.9rem' }}>
          {plans.map((p) => {
            const cardAmountMinor = getPlanPriceMinor(
              p,
              billingCycle,
              p.code === 'PRO' ? proStoreOption : undefined,
            );
            const proThreeMinor = p.code === 'PRO' ? getPlanPriceMinor(p, billingCycle, 3) : 0;
            const proFiveMinor = p.code === 'PRO' ? getPlanPriceMinor(p, billingCycle, 5) : 0;
            const isCurrent = String(subscription?.planCode || '').toUpperCase() === p.code;
            const direction = getPlanChangeDirection(subscription?.planCode, p.code);
            const matchesActiveMandate = Boolean(
              activePlanAutopay &&
                activePlanAutopay.planCode === p.code &&
                activePlanAutopay.billingCycle === billingCycle &&
                (p.code !== 'PRO' || !activePlanAutopay.proStoreOption || Number(activePlanAutopay.proStoreOption) === proStoreOption),
            );
            const isCardAutopayEnabled = Boolean(isCurrent && matchesActiveMandate && !activePlanAutopay?.cancelAtCycleEnd);
            const isCardAutopayStopping = Boolean(isCurrent && matchesActiveMandate && activePlanAutopay?.cancelAtCycleEnd);
            const cardBtnLabel = isCurrent
              ? planAutopay
                ? isCardAutopayStopping
                  ? `Re-enable AutoPay · ${p.name} (${fmtRupees(cardAmountMinor)})`
                  : `Enable AutoPay · ${p.name} (${fmtRupees(cardAmountMinor)})`
                : `Renew ${p.name} (${fmtRupees(cardAmountMinor)})`
              : direction === 'downgrade'
                ? `Downgrade Plan · ${p.name} (${fmtRupees(cardAmountMinor)})`
                : `Upgrade Plan · ${p.name} (${fmtRupees(cardAmountMinor)})`;
            return (
              <div
                key={p.id}
                style={{
                  border: isCurrent ? '2px solid #49364a' : '1px solid #e2e8f0',
                  borderRadius: '14px',
                  padding: '1rem',
                  background: isCurrent ? '#faf5ff' : '#f8fafc',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '0.8rem',
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                    <strong style={{ fontSize: '0.98rem', color: '#1e293b' }}>{p.name}</strong>
                    {isCurrent && (
                      <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: '#49364a', color: '#ffffff' }}>
                        CURRENT
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 900, color: '#2b152a', marginTop: '4px' }}>
                    {fmtRupees(cardAmountMinor)}
                    <span style={{ fontSize: '0.74rem', fontWeight: 600, color: '#64748b' }}>
                      {' '}/ {billingCycle === 'yearly' ? 'yr' : 'mo'}
                    </span>
                  </div>
                  {p.description && (
                    <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '4px', lineHeight: 1.4 }}>
                      {p.description}
                    </div>
                  )}
                  {p.code === 'PRO' && (
                    <div style={{ marginTop: '8px' }}>
                      <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569', display: 'block', marginBottom: '3px' }}>
                        Store Branches
                      </label>
                      <select
                        value={proStoreOption}
                        onChange={(e) => setProStoreOption(Number(e.target.value) as 3 | 5)}
                        style={{ width: '100%', height: '32px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '0.78rem' }}
                      >
                        <option value={3}>3 Stores ({fmtRupees(proThreeMinor)})</option>
                        <option value={5}>5 Stores ({fmtRupees(proFiveMinor)})</option>
                      </select>
                    </div>
                  )}
                </div>
                {planAutopay && isCardAutopayEnabled ? (
                  <button
                    type="button"
                    disabled
                    style={{
                      width: '100%',
                      height: '38px',
                      borderRadius: '10px',
                      border: '1px solid #86efac',
                      background: '#dcfce7',
                      color: '#166534',
                      fontWeight: 700,
                      fontSize: '0.84rem',
                      cursor: 'default',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '6px',
                    }}
                  >
                    <CheckCircle2 size={15} /> AutoPay Enabled · {p.name} ({fmtRupees(cardAmountMinor)})
                  </button>
                ) : (
                  <RazorpayCheckout
                    compact
                    autopay={planAutopay}
                    planCode={p.code}
                    planName={p.name}
                    proStoreOption={p.code === 'PRO' ? proStoreOption : undefined}
                    billingCycle={billingCycle}
                    amountMinor={cardAmountMinor}
                    buttonLabel={cardBtnLabel}
                    disabled={plansLoadError}
                    prefill={{
                      name: subscription?.ownerName,
                      email: subscription?.email,
                      contact: subscription?.phone,
                    }}
                    onSuccess={(sub) => {
                      setSubscription(sub);
                      onSubscriptionUpdated?.(sub);
                      showToast(`${p.name} (${billingCycle}) activated via Razorpay!`, 'success');
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Selected Plan Quick Checkout Bar */}
        <div style={{ paddingTop: '0.95rem', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '0.85rem', alignItems: 'end' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                Selected Plan
              </label>
              <select
                value={selectedPlanCode}
                onChange={(e) => setSelectedPlanCode(e.target.value)}
                style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', background: '#ffffff', fontSize: '0.84rem' }}
              >
                {plans.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.name} ({fmtRupees(getPlanPriceMinor(p, billingCycle, p.code === 'PRO' ? proStoreOption : undefined))})
                  </option>
                ))}
              </select>
            </div>
            {selectedPlanCode === 'PRO' && (
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#334155', marginBottom: '5px' }}>
                  Store Option
                </label>
                <select
                  value={proStoreOption}
                  onChange={(e) => setProStoreOption(Number(e.target.value) as 3 | 5)}
                  style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', background: '#ffffff', fontSize: '0.84rem' }}
                >
                  <option value={3}>
                    3 Stores ({fmtRupees(getPlanPriceMinor(selectedPlanObj, billingCycle, 3))})
                  </option>
                  <option value={5}>
                    5 Stores ({fmtRupees(getPlanPriceMinor(selectedPlanObj, billingCycle, 5))})
                  </option>
                </select>
              </div>
            )}
            <div>
              {(() => {
                const isSelectedAutopayEnabled = Boolean(
                  planAutopay &&
                    activePlanAutopay &&
                    !activePlanAutopay.cancelAtCycleEnd &&
                    activePlanAutopay.planCode === selectedPlanCode &&
                    activePlanAutopay.billingCycle === billingCycle &&
                    (selectedPlanCode !== 'PRO' ||
                      !activePlanAutopay.proStoreOption ||
                      Number(activePlanAutopay.proStoreOption) === proStoreOption),
                );
                if (isSelectedAutopayEnabled) {
                  return (
                    <button
                      type="button"
                      disabled
                      style={{
                        width: '100%',
                        height: '38px',
                        borderRadius: '10px',
                        border: '1px solid #86efac',
                        background: '#dcfce7',
                        color: '#166534',
                        fontWeight: 700,
                        fontSize: '0.84rem',
                        cursor: 'default',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                      }}
                    >
                      <CheckCircle2 size={15} /> AutoPay Enabled · {selectedPlanObj?.name || selectedPlanCode}
                    </button>
                  );
                }
                const selectedDir = getPlanChangeDirection(subscription?.planCode, selectedPlanCode);
                const selectedName = selectedPlanObj?.name || selectedPlanCode;
                const priceTag = fmtRupees(selectedPlanAmountMinor || 0);
                const quickLabel =
                  selectedDir === 'same'
                    ? planAutopay
                      ? activePlanAutopay?.cancelAtCycleEnd
                        ? `Re-enable AutoPay · ${selectedName} (${priceTag})`
                        : `Enable AutoPay · ${selectedName} (${priceTag})`
                      : `Renew ${selectedName} (${priceTag})`
                    : selectedDir === 'downgrade'
                      ? `Downgrade Plan · ${selectedName} (${priceTag})`
                      : `Upgrade Plan · ${selectedName} (${priceTag})`;
                return (
                  <RazorpayCheckout
                    compact
                    autopay={planAutopay}
                    planCode={selectedPlanCode}
                    planName={selectedPlanObj?.name || selectedPlanCode}
                    proStoreOption={selectedPlanCode === 'PRO' ? proStoreOption : undefined}
                    billingCycle={billingCycle}
                    amountMinor={selectedPlanAmountMinor}
                    buttonLabel={quickLabel}
                    disabled={plansLoadError || !selectedPlanObj}
                    prefill={{
                      name: subscription?.ownerName,
                      email: subscription?.email,
                      contact: subscription?.phone,
                    }}
                    onSuccess={(sub) => {
                      setSubscription(sub);
                      onSubscriptionUpdated?.(sub);
                      showToast('Subscription activated immediately via Razorpay!', 'success');
                    }}
                  />
                );
              })()}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', fontSize: '0.74rem', color: '#64748b' }}>
            <ShieldCheck size={13} color="#16a34a" />
            <span>
              {planAutopay
                ? 'UPI Autopay / Card e-Mandate secured via Razorpay'
                : 'UPI, Cards, Netbanking & Wallets secured via Razorpay'}
            </span>
          </div>
        </div>
      </div>

      {/* Renewal & Payment History */}
      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', overflowX: 'auto' }}>
        <div style={{ padding: '1rem 1.25rem', borderBottom: '1px solid #e2e8f0', fontWeight: 800, fontSize: '0.96rem' }}>
          Renewal, Add-on &amp; Payment History
        </div>
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
          <thead>
            <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase' }}>
              <th style={{ padding: '0.75rem 1rem' }}>Date</th>
              <th style={{ padding: '0.75rem 1rem' }}>Action / Feature</th>
              <th style={{ padding: '0.75rem 1rem' }}>Plan</th>
              <th style={{ padding: '0.75rem 1rem' }}>Amount</th>
              <th style={{ padding: '0.75rem 1rem' }}>Payment Status</th>
              <th style={{ padding: '0.75rem 1rem' }}>Ref / Notes</th>
            </tr>
          </thead>
          <tbody>
            {!subscription?.history || subscription.history.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>No history entries yet.</td>
              </tr>
            ) : (
              subscription.history.map((h) => (
                <tr key={h.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '0.75rem 1rem', whiteSpace: 'nowrap' }}>{fmtDate(h.createdAt)}</td>
                  <td style={{ padding: '0.75rem 1rem' }}>
                    <div style={{ fontWeight: 600 }}>{h.action}</div>
                    {h.featureLabel && (
                      <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#6b21a8', marginTop: '2px' }}>
                        {h.featureLabel}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '0.75rem 1rem' }}>{h.planCode || '—'}</td>
                  <td style={{ padding: '0.75rem 1rem', fontWeight: 700 }}>{fmtRupees(h.amountMinor)}</td>
                  <td style={{ padding: '0.75rem 1rem', textTransform: 'capitalize' }}>{h.paymentStatus}</td>
                  <td style={{ padding: '0.75rem 1rem' }}>{h.paymentRef ? `${h.paymentRef} · ` : ''}{h.notes || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Add-on Purchase Modal */}
      {addonTarget && (
        <div className="modal-backdrop" onClick={() => setAddonTarget(null)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '470px', borderRadius: '16px', overflow: 'hidden', background: '#ffffff' }}
          >
            <div style={{ padding: '1.05rem 1.35rem', background: '#49364a', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>Buy Module Add-on</h3>
                <div style={{ fontSize: '0.76rem', color: 'rgba(255,255,255,0.82)', marginTop: '2px' }}>
                  Add individual feature to your {subscription?.planCode} plan
                </div>
              </div>
              <button type="button" onClick={() => setAddonTarget(null)} style={{ background: 'none', border: 'none', color: '#ffffff', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: '1.25rem 1.35rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ padding: '0.85rem', borderRadius: '11px', background: '#faf5ff', border: '1px solid #e9d5ff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <strong style={{ fontSize: '0.96rem', color: '#2b152a' }}>{addonTarget.name}</strong>
                  <span style={{ fontSize: '0.95rem', fontWeight: 900, color: '#49364a' }}>
                    {fmtRupees(
                      addonCycle === 'yearly'
                        ? getFeatureAddonMonthlyPriceMinor(addonTarget.key, addonPrices) * 12
                        : getFeatureAddonMonthlyPriceMinor(addonTarget.key, addonPrices),
                    )}{' '}
                    / {addonCycle === 'yearly' ? 'yr' : 'mo'}
                  </span>
                </div>
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '4px' }}>{addonTarget.description}</div>
              </div>

              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {(['monthly', 'yearly'] as const).map((cyc) => (
                  <button
                    key={cyc}
                    type="button"
                    onClick={() => setAddonCycle(cyc)}
                    style={{
                      flex: 1,
                      padding: '0.4rem 0.65rem',
                      borderRadius: '8px',
                      border: addonCycle === cyc ? '1.5px solid #49364a' : '1px solid #cbd5e1',
                      background: addonCycle === cyc ? '#faf5ff' : '#ffffff',
                      fontWeight: 700,
                      fontSize: '0.78rem',
                      cursor: 'pointer',
                    }}
                  >
                    {cyc === 'monthly' ? 'Monthly Add-on' : 'Yearly (12 mo)'}
                  </button>
                ))}
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.65rem',
                  padding: '0.6rem 0.8rem',
                  borderRadius: '10px',
                  border: addonAutopay ? '1.5px solid #86efac' : '1px solid #e2e8f0',
                  background: addonAutopay ? '#f0fdf4' : '#f8fafc',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Repeat size={15} color={addonAutopay ? '#15803d' : '#64748b'} />
                  <div>
                    <div style={{ fontWeight: 700, color: addonAutopay ? '#166534' : '#334155' }}>
                      Enable AutoPay (UPI / Card Auto-Renew)
                    </div>
                    <div style={{ fontSize: '0.71rem', color: addonAutopay ? '#15803d' : '#64748b' }}>
                      Automatically renews every {addonCycle === 'yearly' ? '12 months' : 'month'}; stop anytime.
                    </div>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={addonAutopay}
                  onChange={(e) => setAddonAutopay(e.target.checked)}
                  style={{ width: 16, height: 16, accentColor: '#15803d' }}
                />
              </label>

              <RazorpayCheckout
                autopay={addonAutopay}
                featureKey={addonTarget.key}
                featureName={addonTarget.name}
                billingCycle={addonCycle}
                buttonLabel={
                  addonAutopay
                    ? `Subscribe with AutoPay · ${addonTarget.name}`
                    : `Pay Once & Unlock ${addonTarget.name}`
                }
                amountMinor={
                  addonCycle === 'yearly'
                    ? getFeatureAddonMonthlyPriceMinor(addonTarget.key, addonPrices) * 12
                    : getFeatureAddonMonthlyPriceMinor(addonTarget.key, addonPrices)
                }
                prefill={{
                  name: subscription?.ownerName,
                  email: subscription?.email,
                  contact: subscription?.phone,
                }}
                onSuccess={(sub) => {
                  setSubscription(sub);
                  onSubscriptionUpdated?.(sub);
                  showToast(`${addonTarget.name} unlocked immediately via Razorpay!`, 'success');
                  setAddonTarget(null);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
