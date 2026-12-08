// client/src/components/settings/SubscriptionManagementView.tsx
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  PLAN_FEATURES,
  getFeatureAddonMonthlyPriceMinor,
  type CustomerSubscriptionView,
  type PlanFeatureDef,
  type SubscriptionPlan,
} from '../../../../shared/plans.ts';
import {
  fetchMySubscription,
  fetchSubscriptionPlans,
  requestMyFeatureAddon,
  requestMySubscriptionChange,
} from '../../api.ts';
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
  const [paymentRef, setPaymentRef] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Add-on purchase modal state
  const [addonTarget, setAddonTarget] = useState<PlanFeatureDef | null>(null);
  const [addonPayRef, setAddonPayRef] = useState('');
  const [addonNotes, setAddonNotes] = useState('');
  const [submittingAddon, setSubmittingAddon] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [meRes, plansRes] = await Promise.all([fetchMySubscription(), fetchSubscriptionPlans()]);
      setSubscription(meRes.subscription);
      onSubscriptionUpdated?.(meRes.subscription);
      setPlans(plansRes.plans || []);
      setAddonPrices(meRes.addonPrices || meRes.subscription?.addonPrices || plansRes.addonPrices || {});
      if (meRes.subscription?.planCode) {
        setSelectedPlanCode(meRes.subscription.planCode);
        if (meRes.subscription.proStoreOption === 5) setProStoreOption(5);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to load subscription details', 'error');
    } finally {
      setLoading(false);
    }
  }, [onSubscriptionUpdated, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await requestMySubscriptionChange({
        planCode: selectedPlanCode,
        proStoreOption: selectedPlanCode === 'PRO' ? proStoreOption : undefined,
        billingCycle,
        paymentRef: paymentRef.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setSubscription(res.subscription);
      onSubscriptionUpdated?.(res.subscription);
      setPaymentRef('');
      setNotes('');
      showToast('Renewal / upgrade request submitted. Your current access stays active pending verification.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to submit renewal request', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitAddonPurchase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addonTarget) return;
    setSubmittingAddon(true);
    try {
      const res = await requestMyFeatureAddon({
        featureKey: addonTarget.key,
        billingCycle: 'monthly',
        paymentRef: addonPayRef.trim() || undefined,
        notes: addonNotes.trim() || undefined,
      });
      setSubscription(res.subscription);
      onSubscriptionUpdated?.(res.subscription);
      showToast(
        `Add-on request submitted for ${addonTarget.name}. It will unlock once approved by Developer.`,
        'success',
      );
      setAddonTarget(null);
      setAddonPayRef('');
      setAddonNotes('');
    } catch (err: any) {
      showToast(err?.message || 'Failed to submit add-on purchase request', 'error');
    } finally {
      setSubmittingAddon(false);
    }
  };

  const isPremiumPlan = String(subscription?.planCode || '').toUpperCase() === 'PREMIUM';
  const pendingAddonRequests = subscription?.pendingAddonRequests || [];
  const pendingByFeature = useMemo(() => {
    const map = new Map<string, (typeof pendingAddonRequests)[number]>();
    for (const r of pendingAddonRequests) {
      map.set(r.featureKey, r);
    }
    return map;
  }, [pendingAddonRequests]);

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
            const priceMinor = getFeatureAddonMonthlyPriceMinor(f.key, addonPrices);

            if (isActive) {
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
                    <span style={{ fontSize: '0.83rem', fontWeight: 600, color: '#14532d', lineHeight: 1.25 }}>
                      {f.name}
                    </span>
                  </div>
                  <span style={{ fontSize: '0.75rem', fontWeight: 800, color: '#047857', flexShrink: 0 }}>
                    Active
                  </span>
                </div>
              );
            }

            // Locked card for Standard / Pro with developer-fixed price & Buy Add-on action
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
                  background: pendingReq ? '#fffbeb' : '#f8fafc',
                  border: pendingReq ? '1px solid #fde68a' : '1px solid #cbd5e1',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.45rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                    <Lock size={15} color={pendingReq ? '#d97706' : '#49364a'} style={{ flexShrink: 0 }} />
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
                  <span style={{ fontSize: '0.71rem', fontWeight: 600, color: pendingReq ? '#b45309' : '#64748b' }}>
                    {pendingReq ? 'Pending Approval' : 'Locked on plan'}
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
                        setAddonPayRef('');
                        setAddonNotes('');
                      }}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '0.28rem 0.65rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#49364a',
                        color: '#ffffff',
                        fontSize: '0.74rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      <ShoppingBag size={12} /> Buy {fmtRupees(priceMinor)}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Self-service Renewal / Upgrade Request */}
      <form onSubmit={handleRequestSubmit} style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '1.4rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontWeight: 800, fontSize: '1rem' }}>
          <Sparkles size={17} color="#6b21a8" /> Request Renewal or Plan Upgrade
        </div>
        {subscription?.requestedPlanCode && (
          <div style={{ padding: '0.65rem 0.9rem', borderRadius: '10px', background: '#fffbeb', border: '1px solid #fde68a', fontSize: '0.82rem', color: '#92400e' }}>
            Pending request on file: <strong>{subscription.requestedPlanCode}</strong> ({subscription.requestedBillingCycle}) — awaiting payment verification. Your live access remains active.
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.8rem' }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Select Plan</label>
            <select value={selectedPlanCode} onChange={(e) => setSelectedPlanCode(e.target.value)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}>
              {plans.map((p) => (
                <option key={p.id} value={p.code}>
                  {p.name} ({fmtRupees(billingCycle === 'yearly' ? p.yearlyPriceMinor : p.monthlyPriceMinor)})
                </option>
              ))}
            </select>
          </div>
          {selectedPlanCode === 'PRO' && (
            <div>
              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Store Option</label>
              <select value={proStoreOption} onChange={(e) => setProStoreOption(Number(e.target.value) as 3 | 5)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}>
                <option value={3}>3 Stores</option>
                <option value={5}>5 Stores</option>
              </select>
            </div>
          )}
          <div>
            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Billing Cycle</label>
            <select value={billingCycle} onChange={(e) => setBillingCycle(e.target.value as 'monthly' | 'yearly')} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Reference (Optional)</label>
            <input type="text" value={paymentRef} onChange={(e) => setPaymentRef(e.target.value)} placeholder="UPI / TXN ID" style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
          </div>
        </div>
        <div>
          <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for renewal / upgrade verification..." style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
        </div>
        <div>
          <button type="submit" disabled={submitting} style={{ padding: '0.55rem 1.2rem', borderRadius: '10px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
            {submitting ? 'Submitting...' : 'Submit Renewal / Upgrade Request'}
          </button>
        </div>
      </form>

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
            <form onSubmit={handleSubmitAddonPurchase} style={{ padding: '1.25rem 1.35rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ padding: '0.85rem', borderRadius: '11px', background: '#faf5ff', border: '1px solid #e9d5ff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <strong style={{ fontSize: '0.96rem', color: '#2b152a' }}>{addonTarget.name}</strong>
                  <span style={{ fontSize: '0.95rem', fontWeight: 900, color: '#49364a' }}>
                    {fmtRupees(getFeatureAddonMonthlyPriceMinor(addonTarget.key, addonPrices))} / mo
                  </span>
                </div>
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '4px' }}>{addonTarget.description}</div>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '4px' }}>Payment Reference / UPI TXN ID</label>
                <input
                  type="text"
                  value={addonPayRef}
                  onChange={(e) => setAddonPayRef(e.target.value)}
                  placeholder="e.g. UPI-9988112233"
                  style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, marginBottom: '4px' }}>Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={addonNotes}
                  onChange={(e) => setAddonNotes(e.target.value)}
                  placeholder="Add transaction or activation notes..."
                  style={{ width: '100%', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0.5rem 0.75rem', boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.25rem' }}>
                <button type="button" onClick={() => setAddonTarget(null)} style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="submit" disabled={submittingAddon} style={{ padding: '0.5rem 1.15rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                  {submittingAddon ? 'Submitting...' : 'Submit Add-on Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
