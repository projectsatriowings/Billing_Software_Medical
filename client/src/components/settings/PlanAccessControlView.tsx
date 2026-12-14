// client/src/components/settings/PlanAccessControlView.tsx
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  PLAN_FEATURES,
  DEFAULT_PLAN_LIMITS,
  getFeatureAddonMonthlyPriceMinor,
  isUnlimitedPlanLimit,
  type CustomerSubscriptionView,
  type PlanLimits,
  type SubscriptionPlan,
} from '../../../../shared/plans.ts';
import {
  fetchAdminSubscriptions,
  reviewAdminAddonRequest,
  updateAdminAddonPricing,
  updateAdminPlan,
  updateAdminSubscriptionModules,
} from '../../api.ts';
import {
  Sliders,
  Layers,
  RotateCcw,
  Check,
  Search,
  ShieldCheck,
  Crown,
  RefreshCw,
  Building2,
  Sparkles,
  Globe,
  BellRing,
  X,
  IndianRupee,
} from 'lucide-react';
import './PlanAccessControlView.css';

interface Props {
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
  initialMode?: 'client' | 'matrix' | 'pricing';
}

const UNLIMITED_NUM = 999999;

function fmtRupees(minor: number): string {
  return `₹${(Number(minor || 0) / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}

export const PlanAccessControlView: React.FC<Props> = ({
  showToast = (m) => alert(m),
  initialMode = 'client',
}) => {
  const [mode, setMode] = useState<'client' | 'matrix' | 'pricing'>(initialMode);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [subscriptions, setSubscriptions] = useState<CustomerSubscriptionView[]>([]);
  const [addonPrices, setAddonPrices] = useState<Record<string, number>>({});
  const [draftPricesRupees, setDraftPricesRupees] = useState<Record<string, string>>({});
  const [savingPrices, setSavingPrices] = useState(false);
  const [reviewingReqId, setReviewingReqId] = useState<string | null>(null);
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [clientSearch, setClientSearch] = useState('');
  const [clientPlanFilter, setClientPlanFilter] = useState<'ALL' | 'STANDARD' | 'PRO' | 'PREMIUM'>('ALL');

  const [draftOverrides, setDraftOverrides] = useState<Record<string, boolean>>({});
  const [draftLimits, setDraftLimits] = useState<Partial<PlanLimits>>({});
  const [draftClientAddonPriceOverrides, setDraftClientAddonPriceOverrides] = useState<Record<string, number>>({});

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const syncDraftPrices = useCallback((priceMap: Record<string, number>) => {
    const nextDraft: Record<string, string> = {};
    for (const f of PLAN_FEATURES) {
      const minor = getFeatureAddonMonthlyPriceMinor(f.key, priceMap);
      nextDraft[f.key] = String(Math.round(minor / 100));
    }
    setDraftPricesRupees(nextDraft);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminSubscriptions();
      setPlans(res.plans || []);
      const subs = res.subscriptions || [];
      setSubscriptions(subs);
      const prices = res.addonPrices || {};
      setAddonPrices(prices);
      syncDraftPrices(prices);
      if (subs.length > 0 && !selectedTenantId) {
        setSelectedTenantId(subs[0].tenantId);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to load Plan Access Control', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedTenantId, showToast, syncDraftPrices]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const selectedSub = useMemo(
    () => subscriptions.find((s) => s.tenantId === selectedTenantId) || null,
    [subscriptions, selectedTenantId],
  );

  const selectedPlanObj = useMemo(() => {
    if (!selectedSub) return null;
    return plans.find((p) => p.code === selectedSub.planCode) || null;
  }, [plans, selectedSub]);

  useEffect(() => {
    if (selectedSub) {
      setDraftOverrides({ ...(selectedSub.moduleOverrides || {}) });
      setDraftLimits({ ...(selectedSub.limitOverrides || {}) });
      setDraftClientAddonPriceOverrides({ ...(selectedSub.addonPriceOverrides || {}) });
    }
  }, [selectedSub]);

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    return subscriptions.filter((s) => {
      if (clientPlanFilter !== 'ALL' && s.planCode !== clientPlanFilter) return false;
      if (
        q &&
        !s.shopName.toLowerCase().includes(q) &&
        !(s.ownerName || '').toLowerCase().includes(q) &&
        !(s.email || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [subscriptions, clientSearch, clientPlanFilter]);

  const baseLimits = useMemo((): PlanLimits => {
    const code = String(selectedSub?.planCode || 'STANDARD').toUpperCase();
    const fallback = { ...(DEFAULT_PLAN_LIMITS[code] || DEFAULT_PLAN_LIMITS.STANDARD) };
    if (code === 'PRO' && (selectedSub?.proStoreOption === 3 || selectedSub?.proStoreOption === 5)) {
      fallback.maxBranches = selectedSub.proStoreOption;
    }
    return fallback;
  }, [selectedSub]);

  const getEffectiveLimit = (key: keyof PlanLimits): number => {
    const draftVal = draftLimits[key];
    if (typeof draftVal === 'number' && Number.isFinite(draftVal) && draftVal > 0) return draftVal;
    return baseLimits[key];
  };

  const setLimitValue = (key: keyof PlanLimits, value?: number) => {
    const next = { ...draftLimits };
    if (value === undefined || !Number.isFinite(value) || value <= 0 || value === baseLimits[key]) {
      delete next[key];
    } else {
      next[key] = Math.round(value);
    }
    setDraftLimits(next);
  };

  const getBaseFeatureEnabled = useCallback(
    (featureKey: string): boolean => {
      if (selectedPlanObj?.features && featureKey in selectedPlanObj.features) {
        return Boolean(selectedPlanObj.features[featureKey]);
      }
      return Boolean(selectedSub?.effectiveFeatures?.[featureKey]);
    },
    [selectedPlanObj, selectedSub],
  );

  const isFeatureEffectiveOn = (featureKey: string): boolean => {
    if (featureKey in draftOverrides) return Boolean(draftOverrides[featureKey]);
    return getBaseFeatureEnabled(featureKey);
  };

  const handleToggleClientFeature = (featureKey: string) => {
    const baseEnabled = getBaseFeatureEnabled(featureKey);
    const current = isFeatureEffectiveOn(featureKey);
    const next = !current;
    const nextMap = { ...draftOverrides };
    if (next === baseEnabled) {
      delete nextMap[featureKey];
    } else {
      nextMap[featureKey] = next;
    }
    setDraftOverrides(nextMap);
  };

  const handlePresetUnlimitedProductsOnly = () => {
    setDraftLimits((prev) => ({ ...prev, maxProducts: UNLIMITED_NUM }));
    setDraftOverrides((prev) => ({ ...prev, multi_branch: false }));
    showToast('Applied preset: Unlimited Products Only (Multi-Branch disabled). Click Save Access to apply.', 'info');
  };

  const handleEnableAllFeatures = () => {
    const nextMap = { ...draftOverrides };
    for (const f of PLAN_FEATURES) {
      const baseEnabled = getBaseFeatureEnabled(f.key);
      if (baseEnabled) {
        delete nextMap[f.key];
      } else {
        nextMap[f.key] = true;
      }
    }
    setDraftOverrides(nextMap);
  };

  const handleClientFeaturePriceChange = (featureKey: string, rawRupees: string) => {
    const defaultMinor = getFeatureAddonMonthlyPriceMinor(featureKey, addonPrices);
    const defaultRupees = Math.round(defaultMinor / 100);
    const parsed = rawRupees.trim() === '' ? defaultRupees : Math.max(0, Math.round(Number(rawRupees) || 0));
    setDraftClientAddonPriceOverrides((prev) => {
      const next = { ...prev };
      if (parsed === defaultRupees) {
        delete next[featureKey];
      } else {
        next[featureKey] = parsed * 100;
      }
      return next;
    });
  };

  const handleSaveClientOverrides = async () => {
    if (!selectedSub) return;
    setSaving(true);
    try {
      const res = await updateAdminSubscriptionModules(selectedSub.tenantId, {
        moduleOverrides: draftOverrides,
        limitOverrides: draftLimits,
        addonPriceOverrides: draftClientAddonPriceOverrides,
      });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === selectedSub.tenantId ? res.subscription : s)));
      showToast(`Saved custom access & pricing for ${selectedSub.shopName}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to save customer access', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetClientDefaults = async () => {
    if (!selectedSub) return;
    setSaving(true);
    try {
      const res = await updateAdminSubscriptionModules(selectedSub.tenantId, { resetToPlanDefaults: true });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === selectedSub.tenantId ? res.subscription : s)));
      setDraftOverrides({});
      setDraftLimits({});
      setDraftClientAddonPriceOverrides({});
      showToast(`Reset ${selectedSub.shopName} to plan & default pricing`, 'info');
    } catch (err: any) {
      showToast(err?.message || 'Failed to reset overrides', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePlanFeature = async (plan: SubscriptionPlan, featureKey: string) => {
    const nextFeatures = { ...(plan.features || {}), [featureKey]: !plan.features?.[featureKey] };
    try {
      const res = await updateAdminPlan(plan.id, { features: nextFeatures });
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? res.plan : p)));
      showToast(`Updated ${plan.code} matrix`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to update plan matrix', 'error');
    }
  };

  const handleReviewAddon = async (requestId: string, action: 'approve' | 'reject') => {
    if (!selectedSub) return;
    setReviewingReqId(requestId);
    try {
      const res = await reviewAdminAddonRequest(selectedSub.tenantId, requestId, { action });
      setSubscriptions((prev) =>
        prev.map((s) => (s.tenantId === selectedSub.tenantId ? res.subscription : s)),
      );
      showToast(
        action === 'approve'
          ? `Approved and enabled add-on for ${selectedSub.shopName}`
          : `Rejected add-on request for ${selectedSub.shopName}`,
        action === 'approve' ? 'success' : 'info',
      );
    } catch (err: any) {
      showToast(err?.message || `Failed to ${action} add-on request`, 'error');
    } finally {
      setReviewingReqId(null);
    }
  };

  const handleSaveAddonPrices = async () => {
    setSavingPrices(true);
    try {
      const pricesRupees: Record<string, number> = {};
      for (const f of PLAN_FEATURES) {
        const parsed = parseFloat(draftPricesRupees[f.key] ?? '0');
        pricesRupees[f.key] = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : 0;
      }
      const res = await updateAdminAddonPricing({ pricesRupees });
      setAddonPrices(res.addonPrices);
      syncDraftPrices(res.addonPrices);
      await loadAll();
      showToast('Saved global default add-on prices for all features & modules', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to save default add-on prices', 'error');
    } finally {
      setSavingPrices(false);
    }
  };

  const handleResetBuiltInPrices = () => {
    const builtIn: Record<string, string> = {};
    for (const f of PLAN_FEATURES) {
      builtIn[f.key] = String(Math.round(f.defaultAddonMonthlyPriceMinor / 100));
    }
    setDraftPricesRupees(builtIn);
    showToast('Loaded built-in default prices. Click Save Default Prices to apply globally.', 'info');
  };

  const pricesDirty = useMemo(() => {
    return PLAN_FEATURES.some((f) => {
      const savedRupees = Math.round(getFeatureAddonMonthlyPriceMinor(f.key, addonPrices) / 100);
      const draftVal = Math.round(parseFloat(draftPricesRupees[f.key] ?? String(savedRupees)) || 0);
      return draftVal !== savedRupees;
    });
  }, [addonPrices, draftPricesRupees]);

  const pendingAddonFeatureKeys = useMemo(() => {
    const set = new Set<string>();
    for (const r of selectedSub?.pendingAddonRequests || []) {
      set.add(r.featureKey);
    }
    return set;
  }, [selectedSub]);

  const categories = useMemo(() => {
    const map = new Map<string, typeof PLAN_FEATURES>();
    for (const f of PLAN_FEATURES) {
      const arr = map.get(f.category) || [];
      arr.push(f);
      map.set(f.category, arr);
    }
    return [...map.entries()];
  }, []);

  const enabledFeaturesCount = useMemo(() => {
    if (!selectedSub) return 0;
    return PLAN_FEATURES.filter((f) => isFeatureEffectiveOn(f.key)).length;
  }, [selectedSub, draftOverrides, selectedPlanObj]);

  const multiBranchOn = selectedSub ? isFeatureEffectiveOn('multi_branch') : false;
  const prodLimit = getEffectiveLimit('maxProducts');
  const branchesLimit = getEffectiveLimit('maxBranches');
  const managersLimit = getEffectiveLimit('maxManagers');
  const cashiersLimit = getEffectiveLimit('maxCashiers');
  const countersLimit = getEffectiveLimit('maxCounters');

  const formatPlanLabel = (code: string) => {
    const upper = String(code || 'STANDARD').toUpperCase();
    return upper.charAt(0) + upper.slice(1).toLowerCase();
  };

  return (
    <div className="pac-root">
      {/* Top Dark Plum Hero Card */}
      <div className="pac-hero">
        <div className="pac-hero-head">
          <h2 className="pac-hero-title">
            <Sliders size={20} /> Plan &amp; Client Access Control
          </h2>
          <p className="pac-hero-sub">
            Toggle modules &amp; capacity limits per customer (e.g. Unlimited Products without Multi-Branch) or across Standard → Pro → Premium.
          </p>
        </div>

        <div className="pac-hero-actions">
          <div className="pac-tabs">
            <button
              type="button"
              className={`pac-tab-btn ${mode === 'client' ? 'active' : ''}`}
              onClick={() => setMode('client')}
            >
              <ShieldCheck size={15} /> Client Custom Access
            </button>
            <button
              type="button"
              className={`pac-tab-btn ${mode === 'matrix' ? 'active' : ''}`}
              onClick={() => setMode('matrix')}
            >
              <Crown size={15} /> Standard → Premium Matrix
            </button>
            <button
              type="button"
              className={`pac-tab-btn ${mode === 'pricing' ? 'active' : ''}`}
              onClick={() => setMode('pricing')}
            >
              <IndianRupee size={15} /> Default Feature Pricing
            </button>
          </div>
          <button type="button" className="pac-refresh-btn" onClick={() => loadAll()} disabled={loading}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </div>

      {mode === 'client' && (
        <div className="pac-client-layout">
          {/* Left Customers Panel */}
          <div className="pac-card">
            <h3 className="pac-sidebar-title">Customers ({filteredClients.length})</h3>
            <div className="pac-search-wrap">
              <Search
                size={14}
                style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }}
              />
              <input
                type="text"
                className="pac-search-input"
                value={clientSearch}
                onChange={(e) => setClientSearch(e.target.value)}
                placeholder="Search customer..."
              />
            </div>

            <div className="pac-filter-pills">
              {(['ALL', 'STANDARD', 'PRO', 'PREMIUM'] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  className={`pac-filter-pill ${clientPlanFilter === tier ? 'active' : ''}`}
                  onClick={() => setClientPlanFilter(tier)}
                >
                  {tier === 'ALL' ? 'All' : formatPlanLabel(tier)}
                </button>
              ))}
            </div>

            <div className="pac-client-list">
              {filteredClients.map((c) => {
                const customCount =
                  Object.keys(c.moduleOverrides || {}).length +
                  Object.keys(c.limitOverrides || {}).length +
                  Object.keys(c.addonPriceOverrides || {}).length;
                const openAddonCount = c.pendingAddonRequests?.length || 0;
                return (
                  <button
                    key={c.tenantId}
                    type="button"
                    className={`pac-client-item ${c.tenantId === selectedTenantId ? 'active' : ''}`}
                    onClick={() => setSelectedTenantId(c.tenantId)}
                  >
                    <div className="pac-client-item-top">
                      <span className="pac-client-name" title={c.shopName}>{c.shopName}</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                        {openAddonCount > 0 && (
                          <span className="pac-addon-pill">{openAddonCount} Add-on</span>
                        )}
                        {customCount > 0 && <span className="pac-custom-badge">{customCount} Custom</span>}
                      </div>
                    </div>
                    <div className="pac-client-item-meta">
                      <span className="pac-plan-chip">{formatPlanLabel(c.planCode)}</span>
                      <span>{c.ownerName || 'Owner'}</span>
                    </div>
                  </button>
                );
              })}
              {filteredClients.length === 0 && (
                <div style={{ fontSize: '0.8rem', color: '#64748b', textAlign: 'center', padding: '1rem 0' }}>
                  No customers found.
                </div>
              )}
            </div>
          </div>

          {/* Right Configuration Cards Stack */}
          <div className="pac-right-stack">
            {!selectedSub ? (
              <div className="pac-card" style={{ padding: '2.5rem', textAlign: 'center', color: '#64748b' }}>
                {loading ? 'Loading customers...' : 'Select a customer from the left list.'}
              </div>
            ) : (
              <>
                {/* Pending Add-on Requests Banner (Top of Right Panel) */}
                {selectedSub.pendingAddonRequests && selectedSub.pendingAddonRequests.length > 0 && (
                  <div className="pac-addon-banner">
                    <div className="pac-addon-banner-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                        <BellRing size={16} /> Pending Add-on Requests ({selectedSub.pendingAddonRequests.length})
                      </span>
                      <span style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                        Approve to enable module immediately, or toggle manually &amp; click Save Access
                      </span>
                    </div>
                    {selectedSub.pendingAddonRequests.map((req) => {
                      const busy = reviewingReqId === req.id;
                      return (
                        <div key={req.id} className="pac-addon-req-row">
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#1f1620' }}>
                              {req.featureName} ({fmtRupees(req.amountMinor)} / mo)
                            </div>
                            <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '3px', display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                              <span>Ref: <strong>{req.paymentRef || '—'}</strong></span>
                              {req.notes ? <span>· Notes: {req.notes}</span> : null}
                              {req.requestedByName ? <span>· By: {req.requestedByName}</span> : null}
                            </div>
                          </div>
                          <div className="pac-addon-req-actions">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleReviewAddon(req.id, 'approve')}
                              className="pac-addon-approve-btn"
                            >
                              <Check size={14} /> {busy ? 'Processing...' : 'Approve & Enable'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleReviewAddon(req.id, 'reject')}
                              className="pac-addon-reject-btn"
                            >
                              <X size={14} /> Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {selectedSub.addonRequests && selectedSub.addonRequests.some((r) => r.status === 'approved') && (
                  <div style={{ padding: '0.8rem 1rem', borderRadius: '12px', background: '#f0fdf4', border: '1px solid #bbf7d0', marginBottom: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#166534' }}>
                      Purchased &amp; Approved Module Add-ons
                    </div>
                    {selectedSub.addonRequests
                      .filter((r) => r.status === 'approved')
                      .map((req) => (
                        <div key={req.id} style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.78rem', color: '#14532d' }}>
                          <span>
                            <strong>{req.featureName}</strong> ({req.billingCycle}) — <strong>{fmtRupees(req.amountMinor)}</strong>
                          </span>
                          <span>
                            {req.paymentRef ? <>Ref: <code>{req.paymentRef}</code> · </> : null}
                            {req.reviewedByName || 'Approved'}
                          </span>
                        </div>
                      ))}
                  </div>
                )}

                {/* Card 1: Customer Header & Save Actions */}
                <div className="pac-card pac-customer-header">
                  <div>
                    <div className="pac-customer-title-row">
                      <h3 className="pac-customer-name">{selectedSub.shopName}</h3>
                      <span className="pac-plan-chip">{formatPlanLabel(selectedSub.planCode)}</span>
                    </div>
                    <div className="pac-customer-meta">
                      Owner: <strong>{selectedSub.ownerName || 'Owner'}</strong> • Status:{' '}
                      <strong style={{ textTransform: 'capitalize' }}>{selectedSub.status}</strong>
                    </div>
                  </div>

                  <div className="pac-header-btns">
                    <button type="button" className="pac-preset-btn" onClick={handlePresetUnlimitedProductsOnly}>
                      <Sparkles size={13} /> Unlimited Products Only (No Multi-Branch)
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleResetClientDefaults}
                      className="pac-reset-btn"
                    >
                      <RotateCcw size={13} /> Reset Plan Defaults
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleSaveClientOverrides}
                      className="pac-save-btn"
                    >
                      <Check size={14} /> {saving ? 'Saving...' : 'Save Access'}
                    </button>
                  </div>
                </div>

                {/* Card 2: Branch, Product DB & Staff Capacity (6 Cards in 3x2 Grid) */}
                <div className="pac-card">
                  <div className="pac-section-head">
                    <h4 className="pac-section-title">
                      <Building2 size={17} /> Branch, Product DB &amp; Staff Capacity
                    </h4>
                  </div>

                  <div className="pac-capacity-grid">
                    {/* 1. Multi-Branch Access */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Multi-Branch Access</div>
                          <div className="pac-capacity-sub">Allow creating branches &amp; managers</div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${multiBranchOn ? 'on' : ''}`}
                          onClick={() => handleToggleClientFeature('multi_branch')}
                          aria-label="Toggle Multi-Branch Access"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      <div className={`pac-capacity-status ${multiBranchOn ? '' : 'muted'}`}>
                        {multiBranchOn ? 'Enabled (Multi-Store)' : 'Single Store Only'}
                      </div>
                    </div>

                    {/* 2. Unlimited Products DB */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Unlimited Products DB</div>
                          <div className="pac-capacity-sub">
                            {isUnlimitedPlanLimit('maxProducts', prodLimit) ? 'Unlimited products enabled' : 'Import & store unlimited products'}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${isUnlimitedPlanLimit('maxProducts', prodLimit) ? 'on' : ''}`}
                          onClick={() =>
                            setLimitValue(
                              'maxProducts',
                              isUnlimitedPlanLimit('maxProducts', prodLimit) ? Math.min(3000, baseLimits.maxProducts) : UNLIMITED_NUM,
                            )
                          }
                          aria-label="Toggle Unlimited Products DB"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      {isUnlimitedPlanLimit('maxProducts', prodLimit) ? (
                        <div className="pac-capacity-status">Unlimited Products</div>
                      ) : (
                        <div className="pac-capacity-input-row">
                          <Globe size={14} className="pac-capacity-input-icon" />
                          <input
                            type="number"
                            min="1"
                            className="pac-capacity-input with-icon"
                            value={prodLimit}
                            onChange={(e) => setLimitValue('maxProducts', Number(e.target.value) || 1)}
                          />
                        </div>
                      )}
                    </div>

                    {/* 3. Branches Limit */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Branches Limit</div>
                          <div className="pac-capacity-sub">
                            {isUnlimitedPlanLimit('maxBranches', branchesLimit) ? 'Unlimited branches' : `Up to ${branchesLimit} branch(es)`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${isUnlimitedPlanLimit('maxBranches', branchesLimit) ? 'on' : ''}`}
                          onClick={() =>
                            setLimitValue(
                              'maxBranches',
                              isUnlimitedPlanLimit('maxBranches', branchesLimit) ? Math.min(3, baseLimits.maxBranches) : UNLIMITED_NUM,
                            )
                          }
                          aria-label="Toggle Unlimited Branches"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      {isUnlimitedPlanLimit('maxBranches', branchesLimit) ? (
                        <div className="pac-capacity-status">Unlimited Branches</div>
                      ) : (
                        <input
                          type="number"
                          min="1"
                          className="pac-capacity-input"
                          value={branchesLimit}
                          onChange={(e) => setLimitValue('maxBranches', Number(e.target.value) || 1)}
                        />
                      )}
                    </div>

                    {/* 4. Store Managers */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Store Managers</div>
                          <div className="pac-capacity-sub">
                            {isUnlimitedPlanLimit('maxManagers', managersLimit) ? 'Unlimited managers' : `Up to ${managersLimit} managers`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${isUnlimitedPlanLimit('maxManagers', managersLimit) ? 'on' : ''}`}
                          onClick={() =>
                            setLimitValue(
                              'maxManagers',
                              isUnlimitedPlanLimit('maxManagers', managersLimit) ? Math.min(2, baseLimits.maxManagers) : UNLIMITED_NUM,
                            )
                          }
                          aria-label="Toggle Unlimited Store Managers"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      {isUnlimitedPlanLimit('maxManagers', managersLimit) ? (
                        <div className="pac-capacity-status">Unlimited Managers</div>
                      ) : (
                        <input
                          type="number"
                          min="1"
                          className="pac-capacity-input"
                          value={managersLimit}
                          onChange={(e) => setLimitValue('maxManagers', Number(e.target.value) || 1)}
                        />
                      )}
                    </div>

                    {/* 5. Cashiers / Branch */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Cashiers / Branch</div>
                          <div className="pac-capacity-sub">
                            {isUnlimitedPlanLimit('maxCashiers', cashiersLimit) ? 'Unlimited cashiers' : `Up to ${cashiersLimit} cashiers`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${isUnlimitedPlanLimit('maxCashiers', cashiersLimit) ? 'on' : ''}`}
                          onClick={() =>
                            setLimitValue(
                              'maxCashiers',
                              isUnlimitedPlanLimit('maxCashiers', cashiersLimit) ? Math.min(5, baseLimits.maxCashiers) : UNLIMITED_NUM,
                            )
                          }
                          aria-label="Toggle Unlimited Cashiers"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      {isUnlimitedPlanLimit('maxCashiers', cashiersLimit) ? (
                        <div className="pac-capacity-status">Unlimited Cashiers</div>
                      ) : (
                        <input
                          type="number"
                          min="1"
                          className="pac-capacity-input"
                          value={cashiersLimit}
                          onChange={(e) => setLimitValue('maxCashiers', Number(e.target.value) || 1)}
                        />
                      )}
                    </div>

                    {/* 6. Counters / Branch */}
                    <div className="pac-capacity-card">
                      <div className="pac-capacity-top">
                        <div>
                          <div className="pac-capacity-title">Counters / Branch</div>
                          <div className="pac-capacity-sub">
                            {isUnlimitedPlanLimit('maxCounters', countersLimit) ? 'Unlimited counters' : `Max ${countersLimit} total`}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={`pac-switch ${isUnlimitedPlanLimit('maxCounters', countersLimit) ? 'on' : ''}`}
                          onClick={() =>
                            setLimitValue(
                              'maxCounters',
                              isUnlimitedPlanLimit('maxCounters', countersLimit) ? Math.min(3, baseLimits.maxCounters) : UNLIMITED_NUM,
                            )
                          }
                          aria-label="Toggle Unlimited Counters"
                        >
                          <span className="pac-switch-thumb" />
                        </button>
                      </div>
                      {isUnlimitedPlanLimit('maxCounters', countersLimit) ? (
                        <div className="pac-capacity-status">Unlimited Counters</div>
                      ) : (
                        <input
                          type="number"
                          min="1"
                          className="pac-capacity-input"
                          value={countersLimit}
                          onChange={(e) => setLimitValue('maxCounters', Number(e.target.value) || 1)}
                        />
                      )}
                    </div>
                  </div>
                </div>

                {/* Card 3: Grouped 23 Feature & Module Toggles + Customer-Specific Add-on Price Overrides */}
                <div className="pac-card">
                  <div className="pac-section-head">
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.55rem' }}>
                      <h4 className="pac-section-title">
                        <Layers size={17} /> Feature &amp; Module Toggles ({enabledFeaturesCount}/{PLAN_FEATURES.length} enabled)
                      </h4>
                      {selectedSub.planCode === 'PREMIUM' ? (
                        <span className="pac-free-premium-pill">All Free in Premium</span>
                      ) : (() => {
                        const addOnTotalRupees = PLAN_FEATURES.reduce((sum, f) => {
                          const baseEnabled = getBaseFeatureEnabled(f.key);
                          const effective = f.key in draftOverrides ? Boolean(draftOverrides[f.key]) : baseEnabled;
                          if (!baseEnabled && effective) {
                            const priceMinor =
                              f.key in draftClientAddonPriceOverrides
                                ? draftClientAddonPriceOverrides[f.key]
                                : getFeatureAddonMonthlyPriceMinor(f.key, addonPrices);
                            return sum + Math.round(priceMinor / 100);
                          }
                          return sum;
                        }, 0);
                        return addOnTotalRupees > 0 ? (
                          <span className="pac-addon-pill">
                            Active Add-ons: ₹{addOnTotalRupees.toLocaleString('en-IN')}/mo
                          </span>
                        ) : null;
                      })()}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="pac-save-prices-btn"
                        onClick={() => setMode('pricing')}
                      >
                        <IndianRupee size={13} /> Edit Global Defaults
                      </button>
                      <button type="button" className="pac-enable-all-btn" onClick={handleEnableAllFeatures}>
                        Enable All Features
                      </button>
                    </div>
                  </div>

                  {categories.map(([cat, feats]) => (
                    <div key={cat} className="pac-cat-block">
                      <div className="pac-cat-label">{cat}</div>
                      <div className="pac-feature-grid">
                        {feats.map((f) => {
                          const baseEnabled = getBaseFeatureEnabled(f.key);
                          const isOverridden = f.key in draftOverrides;
                          const isRequested = pendingAddonFeatureKeys.has(f.key);
                          const effective = isOverridden ? Boolean(draftOverrides[f.key]) : baseEnabled;
                          const globalMinor = getFeatureAddonMonthlyPriceMinor(f.key, addonPrices);
                          const isCustomPrice = f.key in draftClientAddonPriceOverrides;
                          const customerMinor = isCustomPrice
                            ? draftClientAddonPriceOverrides[f.key]
                            : globalMinor;
                          const priceRupeesVal = String(Math.round(customerMinor / 100));
                          return (
                            <div
                              key={f.key}
                              className={`pac-feature-tile ${isRequested ? 'requested' : isOverridden || isCustomPrice ? 'override' : ''}`}
                            >
                              <div className="pac-feature-tile-top">
                                <div>
                                  <div className="pac-feature-title-row">
                                    <span className="pac-feature-name">{f.name}</span>
                                    {isRequested && <span className="pac-requested-pill">Requested</span>}
                                    {isOverridden && <span className="pac-override-pill">Override</span>}
                                  </div>
                                  <div className="pac-feature-default">
                                    Plan default: {baseEnabled ? 'On' : 'Off'}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className={`pac-switch ${effective ? 'on' : ''}`}
                                  onClick={() => handleToggleClientFeature(f.key)}
                                  aria-label={`Toggle ${f.name}`}
                                >
                                  <span className="pac-switch-thumb" />
                                </button>
                              </div>

                              <div className="pac-feature-tile-bottom">
                                {selectedSub.planCode === 'PREMIUM' ? (
                                  <span className="pac-free-premium-pill">Free in Premium</span>
                                ) : (
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                    <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#49364a' }}>
                                      Add-on Price
                                    </span>
                                    {isCustomPrice && (
                                      <span className="pac-addon-pill" title={`Global default: ${fmtRupees(globalMinor)}/mo`}>
                                        Custom
                                      </span>
                                    )}
                                  </div>
                                )}
                                <span
                                  style={{
                                    fontSize: '0.76rem',
                                    fontWeight: 800,
                                    color: selectedSub.planCode === 'PREMIUM' ? '#047857' : '#2b152a',
                                    background: selectedSub.planCode === 'PREMIUM' ? '#ecfdf5' : '#f6f2f6',
                                    border: `1px solid ${selectedSub.planCode === 'PREMIUM' ? '#a7f3d0' : '#dfd3e0'}`,
                                    borderRadius: '7px',
                                    padding: '2px 8px',
                                    fontVariantNumeric: 'tabular-nums',
                                  }}
                                >
                                  {selectedSub.planCode === 'PREMIUM' ? 'Free' : `₹${priceRupeesVal}/mo`}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {mode === 'matrix' && (
        <div className="pac-card" style={{ overflowX: 'auto' }}>
          <div className="pac-section-head" style={{ marginBottom: '0.9rem' }}>
            <div>
              <h4 className="pac-section-title">Standard → Premium Matrix &amp; Add-on Price Fixing</h4>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                Fix monthly add-on prices (₹ / mo) for modules bought on Standard or Pro plans. All features &amp; modules are free in Premium.
              </div>
            </div>
            <button
              type="button"
              disabled={savingPrices}
              onClick={handleSaveAddonPrices}
              className="pac-save-btn"
              style={!pricesDirty ? { opacity: 0.85 } : undefined}
            >
              <Check size={14} /> {savingPrices ? 'Saving Prices...' : pricesDirty ? 'Save Add-on Prices *' : 'Save Add-on Prices'}
            </button>
          </div>
          <table className="pac-matrix-table">
            <thead>
              <tr>
                <th>Feature / Module</th>
                <th style={{ textAlign: 'center' }}>Add-on Price (₹ / mo)</th>
                {plans.map((p) => (
                  <th key={p.id} style={{ textAlign: 'center' }}>
                    <div>{p.name} ({p.code})</div>
                    {p.code === 'PREMIUM' && (
                      <div style={{ fontSize: '0.66rem', color: '#059669', textTransform: 'none', fontWeight: 700 }}>
                        All Free
                      </div>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {categories.map(([cat, feats]) => (
                <React.Fragment key={cat}>
                  <tr className="pac-cat-row">
                    <td colSpan={2 + plans.length}>{cat}</td>
                  </tr>
                  {feats.map((f) => (
                    <tr key={f.key}>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{f.name}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{f.description}</div>
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div className="pac-price-input-wrap">
                          <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#6b21a8' }}>₹</span>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            className="pac-price-input"
                            aria-label={`Add-on monthly price for ${f.name}`}
                            value={draftPricesRupees[f.key] ?? '0'}
                            onChange={(e) =>
                              setDraftPricesRupees((prev) => ({ ...prev, [f.key]: e.target.value }))
                            }
                          />
                          <span style={{ fontSize: '0.7rem', fontWeight: 600, color: '#64748b' }}>/mo</span>
                        </div>
                      </td>
                      {plans.map((p) => {
                        const on = p.code === 'PREMIUM' ? true : Boolean(p.features?.[f.key]);
                        return (
                          <td key={p.id} style={{ textAlign: 'center' }}>
                            <button
                              type="button"
                              disabled={p.code === 'PREMIUM'}
                              title={p.code === 'PREMIUM' ? 'Included free in Premium' : `Toggle ${f.name} for ${p.code}`}
                              className={`pac-switch ${on ? 'on' : ''}`}
                              onClick={() => handleTogglePlanFeature(p, f.key)}
                              aria-label={`Toggle ${f.name} for ${p.code}`}
                            >
                              <span className="pac-switch-thumb" />
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {mode === 'pricing' && (
        <div className="pac-card" style={{ overflowX: 'auto' }}>
          <div className="pac-section-head" style={{ marginBottom: '0.9rem' }}>
            <div>
              <h4 className="pac-section-title">
                <IndianRupee size={17} /> Global Default Feature &amp; Module Pricing
              </h4>
              <div style={{ fontSize: '0.77rem', color: '#64748b', marginTop: '2px' }}>
                Set the default monthly add-on price (₹ / mo) shown across all Standard &amp; Pro stores. All features &amp; modules are free in Premium.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" className="pac-reset-btn" onClick={handleResetBuiltInPrices}>
                <RotateCcw size={13} /> Load Built-in Defaults
              </button>
              <button
                type="button"
                disabled={savingPrices}
                onClick={handleSaveAddonPrices}
                className="pac-save-btn"
              >
                <Check size={14} /> {savingPrices ? 'Saving Defaults...' : pricesDirty ? 'Save Default Prices *' : 'Save Default Prices'}
              </button>
            </div>
          </div>
          <table className="pac-matrix-table">
            <thead>
              <tr>
                <th>Feature / Module</th>
                <th style={{ textAlign: 'center' }}>Built-in Default</th>
                <th style={{ textAlign: 'center' }}>Global Default Price (₹ / mo)</th>
                <th style={{ textAlign: 'center' }}>Premium Plan</th>
              </tr>
            </thead>
            <tbody>
              {categories.map(([cat, feats]) => (
                <React.Fragment key={cat}>
                  <tr className="pac-cat-row">
                    <td colSpan={4}>{cat}</td>
                  </tr>
                  {feats.map((f) => (
                    <tr key={f.key}>
                      <td>
                        <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{f.name}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{f.description}</div>
                      </td>
                      <td style={{ textAlign: 'center', fontSize: '0.8rem', fontWeight: 600, color: '#64748b' }}>
                        {fmtRupees(f.defaultAddonMonthlyPriceMinor)}/mo
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div className="pac-price-input-wrap">
                          <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#6b21a8' }}>₹</span>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            className="pac-price-input"
                            aria-label={`Global default price for ${f.name}`}
                            value={draftPricesRupees[f.key] ?? '0'}
                            onChange={(e) =>
                              setDraftPricesRupees((prev) => ({ ...prev, [f.key]: e.target.value }))
                            }
                          />
                          <span style={{ fontSize: '0.7rem', fontWeight: 600, color: '#64748b' }}>/mo</span>
                        </div>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span className="pac-free-premium-pill">Free in Premium</span>
                      </td>
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
