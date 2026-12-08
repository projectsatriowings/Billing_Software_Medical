// client/src/components/settings/DeveloperModuleManagementPanel.tsx
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  APP_MODULES,
  DEFAULT_ROLE_MODULE_ACCESS,
  type RoleModuleAccessConfig,
} from '../../../../shared/modules.ts';
import {
  PLAN_FEATURES,
  getFeatureAddonMonthlyPriceMinor,
  type CustomerSubscriptionView,
  type SubscriptionPlan,
} from '../../../../shared/plans.ts';
import {
  fetchAdminSubscriptions,
  updateAdminSubscriptionModules,
  updateAdminPlan,
  fetchAdminTenantRoleModules,
  saveAdminTenantRoleModules,
  type ModuleAccessChangeItem,
} from '../../api.ts';
import {
  Layers,
  Search,
  Sliders,
  UserCog,
  Eye,
  RotateCcw,
  Check,
  X,
  CheckCircle2,
  Lock,
} from 'lucide-react';

interface Props {
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

export const DeveloperModuleManagementPanel: React.FC<Props> = ({
  showToast = (m) => alert(m),
}) => {
  const [subTab, setSubTab] = useState<'customer' | 'plan_features' | 'comparison'>('customer');
  const [loading, setLoading] = useState(true);
  const [subscriptions, setSubscriptions] = useState<CustomerSubscriptionView[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [addonPrices, setAddonPrices] = useState<Record<string, number>>({});
  const [search, setSearch] = useState('');

  // Manage customer subscription modules modal
  const [manageTarget, setManageTarget] = useState<CustomerSubscriptionView | null>(null);
  const [draftModOverrides, setDraftModOverrides] = useState<Record<string, boolean>>({});
  const [savingManage, setSavingManage] = useState(false);

  // Role Access modal (Admin/owner & Store Manager/manager only; POS Billing & Cashier unblocked)
  const [roleTarget, setRoleTarget] = useState<CustomerSubscriptionView | null>(null);
  const [roleSaved, setRoleSaved] = useState<RoleModuleAccessConfig>(DEFAULT_ROLE_MODULE_ACCESS);
  const [roleDraft, setRoleDraft] = useState<RoleModuleAccessConfig>(DEFAULT_ROLE_MODULE_ACCESS);
  const [loadingRoles, setLoadingRoles] = useState(false);
  const [savingRoles, setSavingRoles] = useState(false);

  // View Modules modal (read-only)
  const [viewTarget, setViewTarget] = useState<CustomerSubscriptionView | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminSubscriptions();
      setSubscriptions(res.subscriptions || []);
      setPlans(res.plans || []);
      setAddonPrices(res.addonPrices || {});
    } catch (err: any) {
      showToast(err?.message || 'Failed to load module management', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const filteredSubs = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return subscriptions;
    return subscriptions.filter(
      (s) =>
        s.shopName.toLowerCase().includes(q) ||
        s.ownerName.toLowerCase().includes(q) ||
        s.planCode.toLowerCase().includes(q),
    );
  }, [subscriptions, search]);

  const openManageModal = (sub: CustomerSubscriptionView) => {
    setManageTarget(sub);
    setDraftModOverrides({ ...(sub.moduleOverrides || {}) });
  };

  const handleSaveManage = async () => {
    if (!manageTarget) return;
    setSavingManage(true);
    try {
      const res = await updateAdminSubscriptionModules(manageTarget.tenantId, {
        moduleOverrides: draftModOverrides,
      });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === manageTarget.tenantId ? res.subscription : s)));
      showToast(`Saved module overrides for ${manageTarget.shopName}`, 'success');
      setManageTarget(null);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save module overrides', 'error');
    } finally {
      setSavingManage(false);
    }
  };

  const handleResetPlanDefaults = async () => {
    if (!manageTarget) return;
    setSavingManage(true);
    try {
      const res = await updateAdminSubscriptionModules(manageTarget.tenantId, {
        resetToPlanDefaults: true,
      });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === manageTarget.tenantId ? res.subscription : s)));
      setDraftModOverrides({});
      showToast(`Reset ${manageTarget.shopName} to plan defaults`, 'info');
    } catch (err: any) {
      showToast(err?.message || 'Failed to reset to plan defaults', 'error');
    } finally {
      setSavingManage(false);
    }
  };

  const openRoleAccessModal = async (sub: CustomerSubscriptionView) => {
    setRoleTarget(sub);
    setLoadingRoles(true);
    try {
      const res = await fetchAdminTenantRoleModules(sub.tenantId);
      const cfg = res.access || DEFAULT_ROLE_MODULE_ACCESS;
      cfg.owner.settings = true;
      setRoleSaved(cfg);
      setRoleDraft({
        owner: { ...cfg.owner },
        manager: { ...cfg.manager },
        cashier: { ...cfg.cashier },
      });
    } catch (err: any) {
      showToast(err?.message || 'Failed to load role modules', 'error');
    } finally {
      setLoadingRoles(false);
    }
  };

  const handleSaveRoleAccess = async () => {
    if (!roleTarget) return;
    const changes: ModuleAccessChangeItem[] = [];
    for (const role of ['owner', 'manager'] as const) {
      for (const mod of APP_MODULES) {
        if (role === 'owner' && mod.key === 'settings') continue;
        const oldVal = roleSaved[role]?.[mod.key] ?? DEFAULT_ROLE_MODULE_ACCESS[role][mod.key] ?? true;
        const newVal = roleDraft[role]?.[mod.key] ?? DEFAULT_ROLE_MODULE_ACCESS[role][mod.key] ?? true;
        if (oldVal !== newVal) {
          changes.push({ role, moduleKey: mod.key, enabled: newVal });
        }
        if (mod.subModules) {
          for (const sub of mod.subModules) {
            const oSub = roleSaved[role]?.[sub.key] ?? DEFAULT_ROLE_MODULE_ACCESS[role][sub.key] ?? true;
            const nSub = roleDraft[role]?.[sub.key] ?? DEFAULT_ROLE_MODULE_ACCESS[role][sub.key] ?? true;
            if (oSub !== nSub) {
              changes.push({ role, moduleKey: sub.key, enabled: nSub });
            }
          }
        }
      }
    }
    if (changes.length === 0) {
      setRoleTarget(null);
      return;
    }
    setSavingRoles(true);
    try {
      await saveAdminTenantRoleModules(roleTarget.tenantId, changes);
      showToast(`Saved role module access for ${roleTarget.shopName}`, 'success');
      setRoleTarget(null);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save role access', 'error');
    } finally {
      setSavingRoles(false);
    }
  };

  const handleTogglePlanFeature = async (plan: SubscriptionPlan, featureKey: string) => {
    const next = { ...(plan.features || {}), [featureKey]: !plan.features?.[featureKey] };
    try {
      const res = await updateAdminPlan(plan.id, { features: next });
      setPlans((prev) => prev.map((p) => (p.id === plan.id ? res.plan : p)));
      showToast(`Updated ${plan.code}`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to update plan feature', 'error');
    }
  };

  return (
    <div className="mm-container" style={{ paddingBottom: '2rem' }}>
      {/* Hero Header */}
      <div
        style={{
          background: 'linear-gradient(135deg, #3b1e36 0%, #532c4d 60%, #2a1426 100%)',
          borderRadius: '16px',
          padding: '1.2rem 1.45rem',
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBottom: '1.1rem',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Layers size={20} /> Module Management
          </h2>
          <p style={{ margin: '0.28rem 0 0', fontSize: '0.82rem', color: 'rgba(255,255,255,0.82)' }}>
            Manage customer subscription modules, Admin &amp; Store Manager role toggles, and plan features.
          </p>
        </div>
        <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.14)', borderRadius: '11px', padding: '4px', gap: '4px' }}>
          {[
            { id: 'customer', label: 'Customer-wise Access' },
            { id: 'plan_features', label: 'Plan Features' },
            { id: 'comparison', label: 'Feature Comparison' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as any)}
              style={{
                border: 'none',
                borderRadius: '8px',
                padding: '0.48rem 0.9rem',
                fontWeight: 700,
                fontSize: '0.8rem',
                cursor: 'pointer',
                background: subTab === t.id ? '#ffffff' : 'transparent',
                color: subTab === t.id ? '#3b1e36' : 'rgba(255,255,255,0.88)',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* 1. CUSTOMER-WISE ACCESS */}
      {subTab === 'customer' && (
        <div className="mm-config-card">
          <div className="mm-config-header">
            <div style={{ fontWeight: 800, fontSize: '0.98rem' }}>Customer Module &amp; Role Access</div>
            <div className="mm-search-box" style={{ width: '260px' }}>
              <Search size={14} className="mm-search-icon" />
              <input
                type="text"
                className="mm-search-input"
                placeholder="Search business or plan..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="mm-table-wrap">
            <table className="mm-table">
              <thead>
                <tr>
                  <th>Business</th>
                  <th>Plan</th>
                  <th>Status</th>
                  <th>Unlocked Modules</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredSubs.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ textAlign: 'center', padding: '2rem', color: '#64748b' }}>
                      {loading ? 'Loading customers...' : 'No customers found.'}
                    </td>
                  </tr>
                ) : (
                  filteredSubs.map((sub) => (
                    <tr key={sub.tenantId}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{sub.shopName}</div>
                        <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{sub.ownerName} · {sub.email}</div>
                      </td>
                      <td>
                        <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#f3e8ff', color: '#6b21a8', fontSize: '0.73rem', fontWeight: 700 }}>
                          {sub.planCode}
                        </span>
                      </td>
                      <td style={{ textTransform: 'capitalize', fontWeight: 600 }}>{sub.status}</td>
                      <td>
                        <strong>{sub.unlockedCount}</strong> / {sub.totalFeaturesCount}
                        {Object.keys(sub.moduleOverrides || {}).length > 0 && (
                          <span style={{ marginLeft: '6px', fontSize: '0.72rem', color: '#7c3aed', fontWeight: 700 }}>
                            ({Object.keys(sub.moduleOverrides).length} custom)
                          </span>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: '0.4rem' }}>
                          <button type="button" className="mm-btn-primary" style={{ height: '32px', padding: '0 0.75rem', fontSize: '0.76rem' }} onClick={() => openManageModal(sub)}>
                            <Sliders size={13} /> Manage
                          </button>
                          <button type="button" className="mm-btn-outline" style={{ height: '32px', padding: '0 0.75rem', fontSize: '0.76rem' }} onClick={() => openRoleAccessModal(sub)}>
                            <UserCog size={13} /> Role Access
                          </button>
                          <button type="button" className="mm-btn-outline" style={{ height: '32px', padding: '0 0.75rem', fontSize: '0.76rem' }} onClick={() => setViewTarget(sub)}>
                            <Eye size={13} /> View Modules
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. PLAN FEATURES */}
      {subTab === 'plan_features' && (
        <div className="mm-config-card" style={{ padding: '1rem' }}>
          <table className="mm-table">
            <thead>
              <tr>
                <th>Feature</th>
                <th style={{ textAlign: 'center' }}>Add-on (₹/mo)</th>
                {plans.map((p) => (
                  <th key={p.id} style={{ textAlign: 'center' }}>{p.code}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PLAN_FEATURES.map((f) => {
                const priceRupees = Math.round(getFeatureAddonMonthlyPriceMinor(f.key, addonPrices) / 100);
                return (
                <tr key={f.key}>
                  <td>
                    <div style={{ fontWeight: 700 }}>{f.name}</div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b' }}>{f.description}</div>
                  </td>
                  <td style={{ textAlign: 'center', fontWeight: 700, color: '#49364a', whiteSpace: 'nowrap' }}>
                    ₹{priceRupees.toLocaleString('en-IN')}/mo
                  </td>
                  {plans.map((p) => {
                    const on = p.code === 'PREMIUM' ? true : Boolean(p.features?.[f.key]);
                    return (
                      <td key={p.id} style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          disabled={p.code === 'PREMIUM'}
                          className={`mm-switch-track ${on ? 'on' : ''}`}
                          onClick={() => handleTogglePlanFeature(p, f.key)}
                        >
                          <span className="mm-switch-knob" />
                        </button>
                      </td>
                    );
                  })}
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 3. FEATURE COMPARISON */}
      {subTab === 'comparison' && (
        <div className="mm-config-card" style={{ padding: '1rem' }}>
          <table className="mm-table">
            <thead>
              <tr>
                <th>Capability</th>
                <th>Category</th>
                {plans.map((p) => (
                  <th key={p.id} style={{ textAlign: 'center' }}>{p.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PLAN_FEATURES.map((f) => (
                <tr key={f.key}>
                  <td style={{ fontWeight: 700 }}>{f.name}</td>
                  <td style={{ color: '#64748b', fontSize: '0.78rem' }}>{f.category}</td>
                  {plans.map((p) => {
                    const on = Boolean(p.features?.[f.key]);
                    return (
                      <td key={p.id} style={{ textAlign: 'center', fontWeight: 700, color: on ? '#047857' : '#94a3b8' }}>
                        {on ? 'Included' : '—'}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* MANAGE SUBSCRIPTION MODULES DIALOG (3-section) */}
      {manageTarget && (
        <div className="modal-backdrop" onClick={() => setManageTarget(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '680px', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800 }}>Manage Modules · {manageTarget.shopName}</h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Customize subscription modules strictly for this tenant</div>
              </div>
              <button type="button" onClick={() => setManageTarget(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '1.15rem 1.4rem', overflowY: 'auto', flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
              {PLAN_FEATURES.map((f) => {
                const planObj = plans.find((p) => p.code === manageTarget.planCode);
                const base = Boolean(planObj?.features?.[f.key] ?? manageTarget.effectiveFeatures[f.key]);
                const isOverridden = f.key in draftModOverrides;
                const on = isOverridden ? Boolean(draftModOverrides[f.key]) : base;
                return (
                  <div key={f.key} style={{ border: isOverridden ? '1px solid #c084fc' : '1px solid #e2e8f0', borderRadius: '10px', padding: '0.65rem 0.8rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', background: isOverridden ? '#fdfaff' : '#fff' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.81rem' }}>{f.name}</div>
                      <div style={{ fontSize: '0.7rem', color: '#64748b' }}>{isOverridden ? 'Override' : `Plan (${base ? 'ON' : 'OFF'})`}</div>
                    </div>
                    <button
                      type="button"
                      className={`mm-switch-track ${on ? 'on' : ''}`}
                      onClick={() => {
                        const nextMap = { ...draftModOverrides };
                        const nextVal = !on;
                        if (nextVal === base) delete nextMap[f.key];
                        else nextMap[f.key] = nextVal;
                        setDraftModOverrides(nextMap);
                      }}
                    >
                      <span className="mm-switch-knob" />
                    </button>
                  </div>
                );
              })}
            </div>
            <div style={{ padding: '0.95rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" disabled={savingManage} onClick={handleResetPlanDefaults} className="mm-btn-outline">
                <RotateCcw size={14} /> Reset to Plan Defaults
              </button>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" onClick={() => setManageTarget(null)} className="mm-btn-outline">Cancel</button>
                <button type="button" disabled={savingManage} onClick={handleSaveManage} className="mm-btn-primary">
                  <Check size={14} /> {savingManage ? 'Saving...' : 'Save Modules'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ROLE ACCESS MODAL (Admin/owner & Store Manager/manager; POS Billing & Cashier independent) */}
      {roleTarget && (
        <div className="modal-backdrop" onClick={() => setRoleTarget(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '720px', maxHeight: '88vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800 }}>Role Access · {roleTarget.shopName}</h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Configure Admin (Owner) &amp; Store Manager permissions. POS Billing &amp; Cashier remain independent/unblocked.</div>
              </div>
              <button type="button" onClick={() => setRoleTarget(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '1rem 1.4rem', overflowY: 'auto', flex: 1 }}>
              {loadingRoles ? (
                <div style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>Loading role access...</div>
              ) : (
                <table className="mm-table">
                  <thead>
                    <tr>
                      <th>Module</th>
                      <th style={{ textAlign: 'center' }}>Admin (Owner)</th>
                      <th style={{ textAlign: 'center' }}>Store Manager</th>
                    </tr>
                  </thead>
                  <tbody>
                    {APP_MODULES.map((mod) => {
                      const ownerLocked = mod.key === 'settings';
                      const ownerOn = ownerLocked ? true : (roleDraft.owner?.[mod.key] ?? DEFAULT_ROLE_MODULE_ACCESS.owner[mod.key] ?? true);
                      const mgrOn = roleDraft.manager?.[mod.key] ?? DEFAULT_ROLE_MODULE_ACCESS.manager[mod.key] ?? true;
                      return (
                        <React.Fragment key={mod.key}>
                          <tr>
                            <td>
                              <div style={{ fontWeight: 700 }}>{mod.name}</div>
                              <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{mod.description}</div>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                disabled={ownerLocked}
                                className={`mm-switch-track ${ownerOn ? 'on' : ''} ${ownerLocked ? 'locked-admin' : ''}`}
                                onClick={() =>
                                  setRoleDraft((prev) => ({
                                    ...prev,
                                    owner: { ...prev.owner, [mod.key]: !ownerOn },
                                  }))
                                }
                              >
                                <span className="mm-switch-knob">{ownerLocked ? <Lock size={9} /> : null}</span>
                              </button>
                            </td>
                            <td style={{ textAlign: 'center' }}>
                              <button
                                type="button"
                                className={`mm-switch-track ${mgrOn ? 'on' : ''}`}
                                onClick={() =>
                                  setRoleDraft((prev) => ({
                                    ...prev,
                                    manager: { ...prev.manager, [mod.key]: !mgrOn },
                                  }))
                                }
                              >
                                <span className="mm-switch-knob" />
                              </button>
                            </td>
                          </tr>
                          {mod.subModules?.map((sub) => {
                            const sOwner = roleDraft.owner?.[sub.key] ?? DEFAULT_ROLE_MODULE_ACCESS.owner[sub.key] ?? true;
                            const sMgr = roleDraft.manager?.[sub.key] ?? DEFAULT_ROLE_MODULE_ACCESS.manager[sub.key] ?? true;
                            return (
                              <tr key={sub.key} style={{ background: '#fcfafc' }}>
                                <td style={{ paddingLeft: '2.2rem', fontSize: '0.82rem' }}>↳ {sub.name}</td>
                                <td style={{ textAlign: 'center' }}>
                                  <button
                                    type="button"
                                    className={`mm-switch-track ${sOwner ? 'on' : ''}`}
                                    onClick={() => setRoleDraft((prev) => ({ ...prev, owner: { ...prev.owner, [sub.key]: !sOwner } }))}
                                  >
                                    <span className="mm-switch-knob" />
                                  </button>
                                </td>
                                <td style={{ textAlign: 'center' }}>
                                  <button
                                    type="button"
                                    className={`mm-switch-track ${sMgr ? 'on' : ''}`}
                                    onClick={() => setRoleDraft((prev) => ({ ...prev, manager: { ...prev.manager, [sub.key]: !sMgr } }))}
                                  >
                                    <span className="mm-switch-knob" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            <div style={{ padding: '0.95rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" onClick={() => setRoleTarget(null)} className="mm-btn-outline">Cancel</button>
              <button type="button" disabled={savingRoles || loadingRoles} onClick={handleSaveRoleAccess} className="mm-btn-primary">
                <Check size={14} /> {savingRoles ? 'Saving...' : 'Save Role Access'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VIEW MODULES MODAL (Read-only) */}
      {viewTarget && (
        <div className="modal-backdrop" onClick={() => setViewTarget(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: '620px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800 }}>Effective Modules · {viewTarget.shopName}</h3>
              <button type="button" onClick={() => setViewTarget(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '1.15rem 1.4rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {PLAN_FEATURES.map((f) => {
                const on = Boolean(viewTarget.effectiveFeatures?.[f.key]);
                return (
                  <div key={f.key} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.6rem 0.8rem', borderRadius: '9px', border: '1px solid #e2e8f0', background: on ? '#f0fdf4' : '#f8fafc' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>{f.name}</div>
                      <div style={{ fontSize: '0.73rem', color: '#64748b' }}>{f.description}</div>
                    </div>
                    <span style={{ fontSize: '0.74rem', fontWeight: 700, color: on ? '#047857' : '#64748b', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      {on ? <CheckCircle2 size={14} /> : null}
                      {on ? 'Unlocked' : 'Locked'}
                    </span>
                  </div>
                );
              })}
            </div>
            <div style={{ padding: '0.9rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" onClick={() => setViewTarget(null)} className="mm-btn-outline">Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
