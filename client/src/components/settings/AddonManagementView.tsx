// client/src/components/settings/AddonManagementView.tsx
// Dedicated Developer Portal module: segregated per-client add-on & recharge expiry tracker.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PLAN_FEATURES,
  getFeatureAddonMonthlyPriceMinor,
  type CustomerSubscriptionView,
  type FeatureAddonRequest,
} from '../../../../shared/plans.ts';
import {
  fetchAdminSubscriptions,
  rechargeAdminCustomerAddon,
  reviewAdminAddonRequest,
  updateAdminSubscriptionModules,
} from '../../api.ts';
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  IndianRupee,
  Lock,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sliders,
  ToggleLeft,
  ToggleRight,
  X,
} from 'lucide-react';

interface Props {
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

type AddonHealthStatus = 'active' | 'expiring' | 'expired' | 'pending' | 'rejected' | 'disabled' | 'manual';

interface ClientAddonModuleSummary {
  featureKey: string;
  featureName: string;
  liveEnabled: boolean;
  healthStatus: AddonHealthStatus;
  latestRequest?: FeatureAddonRequest;
  allRequests: FeatureAddonRequest[];
  startDate?: string | null;
  expiryDate?: string | null;
  remainingDays?: number;
  totalSpentMinor: number;
  rechargeCount: number;
}

interface ClientSummary {
  sub: CustomerSubscriptionView;
  modules: ClientAddonModuleSummary[];
  historyRows: FeatureAddonRequest[];
  activeCount: number;
  expiringCount: number;
  expiredCount: number;
  pendingCount: number;
  totalRevenueMinor: number;
}

function fmtRupees(minor: number): string {
  return `₹${(Number(minor || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function fmtDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function toDateTimeInput(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}T${pad(safe.getHours())}:${pad(safe.getMinutes())}`;
}

function buildClientSummary(
  sub: CustomerSubscriptionView,
  globalAddonPrices: Record<string, number>,
): ClientSummary {
  const byFeature = new Map<string, FeatureAddonRequest[]>();
  for (const req of sub.addonRequests || []) {
    const arr = byFeature.get(req.featureKey) || [];
    arr.push(req);
    byFeature.set(req.featureKey, arr);
  }

  for (const [fKey, enabled] of Object.entries(sub.moduleOverrides || {})) {
    if (enabled && !byFeature.has(fKey)) {
      byFeature.set(fKey, []);
    }
  }

  const modules: ClientAddonModuleSummary[] = [];
  for (const [featureKey, reqs] of byFeature.entries()) {
    const fDef = PLAN_FEATURES.find((f) => f.key === featureKey);
    const featureName = reqs[0]?.featureName || fDef?.name || featureKey;
    const sortedReqs = [...reqs].sort(
      (a, b) => new Date(b.reviewedAt || b.createdAt).getTime() - new Date(a.reviewedAt || a.createdAt).getTime(),
    );
    const approvedReqs = sortedReqs
      .filter((r) => r.status === 'approved')
      .sort((a, b) => new Date(b.expiryDate || b.reviewedAt || b.createdAt).getTime() - new Date(a.expiryDate || a.reviewedAt || a.createdAt).getTime());
    const pendingReq = sortedReqs.find((r) => r.status === 'pending');
    const latestApproved = approvedReqs[0];
    const latestRequest = pendingReq || latestApproved || sortedReqs[0];

    const liveEnabled = sub.planCode === 'PREMIUM' || Boolean(sub.effectiveFeatures?.[featureKey]);
    const totalSpentMinor = approvedReqs.reduce((s, r) => s + Number(r.amountMinor || 0), 0);

    let healthStatus: AddonHealthStatus = 'manual';
    let startDate: string | null = latestApproved?.startDate || null;
    let expiryDate: string | null = latestApproved?.expiryDate || null;
    let remainingDays = latestApproved?.remainingDays;

    if (pendingReq) {
      healthStatus = 'pending';
    } else if (latestApproved) {
      if (latestApproved.isExpired) {
        healthStatus = 'expired';
      } else if (!liveEnabled) {
        healthStatus = 'disabled';
      } else if (remainingDays !== undefined && remainingDays <= 5) {
        healthStatus = 'expiring';
      } else {
        healthStatus = 'active';
      }
    } else if (sortedReqs[0]?.status === 'rejected') {
      healthStatus = 'rejected';
    } else {
      healthStatus = liveEnabled ? 'manual' : 'disabled';
    }

    if (!latestApproved && healthStatus === 'manual') {
      void getFeatureAddonMonthlyPriceMinor(featureKey, sub.addonPrices || globalAddonPrices);
    }

    modules.push({
      featureKey,
      featureName,
      liveEnabled,
      healthStatus,
      latestRequest,
      allRequests: sortedReqs,
      startDate,
      expiryDate,
      remainingDays,
      totalSpentMinor,
      rechargeCount: approvedReqs.length,
    });
  }

  modules.sort((a, b) => {
    const rank: Record<AddonHealthStatus, number> = {
      expired: 0,
      expiring: 1,
      pending: 2,
      active: 3,
      manual: 4,
      disabled: 5,
      rejected: 6,
    };
    return rank[a.healthStatus] - rank[b.healthStatus];
  });

  const historyRows = [...(sub.addonRequests || [])].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );

  return {
    sub,
    modules,
    historyRows,
    activeCount: modules.filter((m) => m.healthStatus === 'active' || m.healthStatus === 'expiring' || m.healthStatus === 'manual').length,
    expiringCount: modules.filter((m) => m.healthStatus === 'expiring').length,
    expiredCount: modules.filter((m) => m.healthStatus === 'expired').length,
    pendingCount: modules.filter((m) => m.healthStatus === 'pending').length,
    totalRevenueMinor: modules.reduce((s, m) => s + m.totalSpentMinor, 0),
  };
}

export const AddonManagementView: React.FC<Props> = ({
  showToast = (m) => alert(m),
}) => {
  const [loading, setLoading] = useState(true);
  const [subscriptions, setSubscriptions] = useState<CustomerSubscriptionView[]>([]);
  const [addonPrices, setAddonPrices] = useState<Record<string, number>>({});
  const [selectedTenantId, setSelectedTenantId] = useState<string>('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Left-panel client filters
  const [clientSearch, setClientSearch] = useState('');
  const [clientFilter, setClientFilter] = useState<'all' | 'with_addons' | 'expired' | 'expiring' | 'pending'>('all');

  // Manage / Grant Add-on Modal (mirrors Manage Subscription modal)
  const [showRechargeModal, setShowRechargeModal] = useState(false);
  const [modalMode, setModalMode] = useState<'activate' | 'trial' | 'payment'>('activate');
  const [modalRequestId, setModalRequestId] = useState<string | undefined>(undefined);
  const [modalFeatureLocked, setModalFeatureLocked] = useState(false);
  const [modalFeatureKey, setModalFeatureKey] = useState('');
  const [modalCycle, setModalCycle] = useState<'monthly' | 'yearly' | 'custom'>('monthly');
  const [modalStartDate, setModalStartDate] = useState(toDateTimeInput());
  const [modalExpiryDate, setModalExpiryDate] = useState(toDateTimeInput(new Date(Date.now() + 30 * 86_400_000).toISOString()));
  const [modalPaymentStatus, setModalPaymentStatus] = useState<'paid' | 'pending' | 'failed' | 'trial' | 'waived' | 'expired'>('paid');
  const [modalAmountRupees, setModalAmountRupees] = useState('0');
  const [modalPaymentRef, setModalPaymentRef] = useState('');
  const [modalNotes, setModalNotes] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalSubmitting, setModalSubmitting] = useState(false);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const inFlightRef = useRef(false);

  const loadData = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    try {
      const res = await fetchAdminSubscriptions();
      const subs = res.subscriptions || [];
      setSubscriptions(subs);
      setAddonPrices(res.addonPrices || {});
      setSelectedTenantId((prev) => {
        if (prev && subs.some((s) => s.tenantId === prev)) return prev;
        const withAddons = subs.find(
          (s) => (s.addonRequests && s.addonRequests.length > 0) || Object.values(s.moduleOverrides || {}).some(Boolean),
        );
        return (withAddons || subs[0])?.tenantId || '';
      });
    } catch (err: any) {
      showToastRef.current?.(err?.message || 'Failed to load client add-ons', 'error');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const clientSummaries = useMemo(
    () => subscriptions.map((s) => buildClientSummary(s, addonPrices)),
    [subscriptions, addonPrices],
  );

  const globalKpis = useMemo(() => {
    const clientsWithAddons = clientSummaries.filter((c) => c.modules.length > 0).length;
    const activeAddons = clientSummaries.reduce((s, c) => s + c.activeCount, 0);
    const expiringAddons = clientSummaries.reduce((s, c) => s + c.expiringCount, 0);
    const expiredAddons = clientSummaries.reduce((s, c) => s + c.expiredCount, 0);
    const revenueMinor = clientSummaries.reduce((s, c) => s + c.totalRevenueMinor, 0);
    return { clientsWithAddons, activeAddons, expiringAddons, expiredAddons, revenueMinor };
  }, [clientSummaries]);

  const filteredClients = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    return clientSummaries
      .filter((c) => {
        if (clientFilter === 'with_addons' && c.modules.length === 0) return false;
        if (clientFilter === 'expired' && c.expiredCount === 0) return false;
        if (clientFilter === 'expiring' && c.expiringCount === 0) return false;
        if (clientFilter === 'pending' && c.pendingCount === 0) return false;
        if (q) {
          const hay = `${c.sub.shopName} ${c.sub.ownerName} ${c.sub.phone} ${c.sub.email} ${c.sub.planCode}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const scoreA = a.expiredCount * 100 + a.pendingCount * 50 + a.expiringCount * 20 + a.modules.length * 10;
        const scoreB = b.expiredCount * 100 + b.pendingCount * 50 + b.expiringCount * 20 + b.modules.length * 10;
        return scoreB - scoreA;
      });
  }, [clientSummaries, clientSearch, clientFilter]);

  const selectedClient = useMemo(
    () => clientSummaries.find((c) => c.sub.tenantId === selectedTenantId) || filteredClients[0] || null,
    [clientSummaries, selectedTenantId, filteredClients],
  );

  const handleQuickRecharge = async (
    tenantId: string,
    featureKey: string,
    featureName: string,
    billingCycle: 'monthly' | 'yearly',
  ) => {
    setBusyKey(`${tenantId}:${featureKey}:${billingCycle}`);
    try {
      const res = await rechargeAdminCustomerAddon(tenantId, { featureKey, billingCycle });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === res.subscription.tenantId ? res.subscription : s)));
      showToastRef.current?.(
        `Recharged ${featureName} (${billingCycle === 'yearly' ? '1 Year / 365d' : '1 Month / 30d'}) cleanly!`,
        'success',
      );
    } catch (err: any) {
      showToastRef.current?.(err?.message || 'Failed to recharge add-on', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleLiveAccess = async (sub: CustomerSubscriptionView, m: ClientAddonModuleSummary) => {
    const nextEnabled = !m.liveEnabled;
    setBusyKey(`${sub.tenantId}:${m.featureKey}:toggle`);
    try {
      const nextOverrides = { ...(sub.moduleOverrides || {}) };
      if (nextEnabled) {
        if (m.latestRequest?.status === 'approved' && !m.latestRequest.isExpired) {
          delete nextOverrides[m.featureKey];
        } else {
          nextOverrides[m.featureKey] = true;
        }
      } else {
        nextOverrides[m.featureKey] = false;
      }
      const res = await updateAdminSubscriptionModules(sub.tenantId, { moduleOverrides: nextOverrides });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === res.subscription.tenantId ? res.subscription : s)));
      showToastRef.current?.(
        `${m.featureName} ${nextEnabled ? 'enabled' : 'disabled'} for ${sub.shopName}`,
        nextEnabled ? 'success' : 'info',
      );
    } catch (err: any) {
      showToastRef.current?.(err?.message || 'Failed to toggle add-on access', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReviewPending = async (sub: CustomerSubscriptionView, requestId: string, featureName: string, action: 'approve' | 'reject') => {
    setBusyKey(`${sub.tenantId}:${requestId}`);
    try {
      const res = await reviewAdminAddonRequest(sub.tenantId, requestId, { action });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === res.subscription.tenantId ? res.subscription : s)));
      showToastRef.current?.(
        action === 'approve'
          ? `Approved & started 30-day recharge for ${featureName}`
          : `Rejected add-on request for ${featureName}`,
        action === 'approve' ? 'success' : 'info',
      );
    } catch (err: any) {
      showToastRef.current?.(err?.message || 'Failed to review request', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const openManageAddonModal = (opts: {
    featureKey: string;
    lockFeature?: boolean;
    existingRequest?: FeatureAddonRequest;
    currentHealth?: AddonHealthStatus;
  }) => {
    if (!selectedClient) return;
    setModalError(null);
    setModalFeatureKey(opts.featureKey);
    setModalFeatureLocked(Boolean(opts.lockFeature));
    const req = opts.existingRequest;
    const minorDefault = getFeatureAddonMonthlyPriceMinor(opts.featureKey, selectedClient.sub.addonPrices || addonPrices);

    if (req) {
      setModalRequestId(req.id);
      const cyc = (req.billingCycle === 'yearly' ? 'yearly' : req.billingCycle === 'custom' ? 'custom' : 'monthly') as 'monthly' | 'yearly' | 'custom';
      setModalCycle(cyc);
      setModalStartDate(toDateTimeInput(req.startDate || req.createdAt));
      const days = cyc === 'yearly' ? 365 : 30;
      setModalExpiryDate(toDateTimeInput(req.expiryDate || new Date(Date.now() + days * 86_400_000).toISOString()));
      const initPayStatus =
        req.status === 'pending'
          ? 'pending'
          : req.status === 'rejected'
            ? 'failed'
            : req.isExpired || opts.currentHealth === 'expired'
              ? 'expired'
              : 'paid';
      setModalPaymentStatus(initPayStatus);
      setModalMode(initPayStatus === 'pending' || initPayStatus === 'failed' || initPayStatus === 'expired' ? 'payment' : 'activate');
      setModalAmountRupees(String(Math.round((Number(req.amountMinor || 0) || minorDefault) / 100)));
      setModalPaymentRef(req.paymentRef || '');
      setModalNotes(req.notes || '');
    } else {
      setModalRequestId(undefined);
      setModalMode('activate');
      setModalCycle('monthly');
      setModalStartDate(toDateTimeInput());
      setModalExpiryDate(toDateTimeInput(new Date(Date.now() + 30 * 86_400_000).toISOString()));
      setModalPaymentStatus('paid');
      setModalAmountRupees(String(Math.round(minorDefault / 100)));
      setModalPaymentRef('');
      setModalNotes('');
    }
    setShowRechargeModal(true);
  };

  const handleModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedClient || !modalFeatureKey) return;
    setModalError(null);
    const parsedStart = new Date(modalStartDate);
    const parsedExpiry = new Date(modalExpiryDate);
    if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedExpiry.getTime())) {
      setModalError('Please enter valid Start Date and Expiry Date values.');
      return;
    }
    const parsedRupees = parseFloat(modalAmountRupees);
    const amountMinor = Number.isFinite(parsedRupees) && parsedRupees >= 0 ? Math.round(parsedRupees * 100) : 0;

    setModalSubmitting(true);
    try {
      const res = await rechargeAdminCustomerAddon(selectedClient.sub.tenantId, {
        requestId: modalRequestId,
        featureKey: modalFeatureKey,
        billingCycle: modalCycle,
        startDate: parsedStart.toISOString(),
        expiryDate: parsedExpiry.toISOString(),
        paymentStatus: modalPaymentStatus,
        amountMinor,
        paymentRef: modalPaymentRef.trim() || undefined,
        notes: modalNotes.trim() || undefined,
      });
      setSubscriptions((prev) => prev.map((s) => (s.tenantId === res.subscription.tenantId ? res.subscription : s)));
      const featName = PLAN_FEATURES.find((f) => f.key === modalFeatureKey)?.name || modalFeatureKey;
      showToastRef.current?.(`Saved ${featName} add-on for ${selectedClient.sub.shopName}`, 'success');
      setShowRechargeModal(false);
    } catch (err: any) {
      const msg = err?.message || 'Failed to save add-on';
      setModalError(msg);
      showToastRef.current?.(msg, 'error');
    } finally {
      setModalSubmitting(false);
    }
  };

  const renderHealthBadge = (m: ClientAddonModuleSummary) => {
    switch (m.healthStatus) {
      case 'expired':
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca', fontSize: '0.72rem', fontWeight: 800 }}>
            <AlertTriangle size={12} /> Expired (Period Ended)
          </span>
        );
      case 'expiring':
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#fef3c7', color: '#b45309', border: '1px solid #fcd34d', fontSize: '0.72rem', fontWeight: 800 }}>
            <Clock size={12} /> Expiring in {m.remainingDays}d
          </span>
        );
      case 'active':
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#dcfce7', color: '#166534', border: '1px solid #bbf7d0', fontSize: '0.72rem', fontWeight: 800 }}>
            <CheckCircle2 size={12} /> Active · {m.remainingDays ?? 30}d left
          </span>
        );
      case 'pending':
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', fontSize: '0.72rem', fontWeight: 800 }}>
            <Clock size={12} /> Pending Approval
          </span>
        );
      case 'manual':
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#f3e8ff', color: '#6b21a8', border: '1px solid #e9d5ff', fontSize: '0.72rem', fontWeight: 800 }}>
            Untracked Unlock
          </span>
        );
      default:
        return (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 9px', borderRadius: '999px', background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', fontSize: '0.72rem', fontWeight: 800 }}>
            <Lock size={12} /> Disabled
          </span>
        );
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
      {/* Top Header */}
      <div
        style={{
          background: '#ffffff',
          border: '1px solid #ebe5eb',
          borderRadius: '16px',
          padding: '1.2rem 1.4rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '1.28rem', fontWeight: 800, color: '#1f1620', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <ShoppingBag size={20} color="#49364a" /> Customer Add-on Management
          </h2>
          <div style={{ fontSize: '0.84rem', color: '#64748b', marginTop: '3px' }}>
            Segregated by client · Track 1-month / 1-year add-on recharges and automatic expiration
          </div>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: '0.5rem 0.95rem',
            borderRadius: '10px',
            border: '1px solid #d8cad8',
            background: '#ffffff',
            fontWeight: 700,
            fontSize: '0.82rem',
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {/* Global Add-on KPIs */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))', gap: '0.8rem' }}>
        <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '14px', padding: '0.95rem 1.1rem' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Clients With Add-ons</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#1f1620', marginTop: '3px' }}>{globalKpis.clientsWithAddons}</div>
        </div>
        <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '14px', padding: '0.95rem 1.1rem' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 800, color: '#166534', textTransform: 'uppercase' }}>Active Add-ons</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#14532d', marginTop: '3px' }}>{globalKpis.activeAddons}</div>
        </div>
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '14px', padding: '0.95rem 1.1rem' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 800, color: '#92400e', textTransform: 'uppercase' }}>Expiring Soon (&le;5d)</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#b45309', marginTop: '3px' }}>{globalKpis.expiringAddons}</div>
        </div>
        <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '14px', padding: '0.95rem 1.1rem' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 800, color: '#991b1b', textTransform: 'uppercase' }}>Expired Add-ons</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#b91c1c', marginTop: '3px' }}>{globalKpis.expiredAddons}</div>
        </div>
        <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '14px', padding: '0.95rem 1.1rem' }}>
          <div style={{ fontSize: '0.71rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Add-on Revenue</div>
          <div style={{ fontSize: '1.45rem', fontWeight: 900, color: '#49364a', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '2px' }}>
            <IndianRupee size={17} />
            {Math.round(globalKpis.revenueMinor / 100).toLocaleString('en-IN')}
          </div>
        </div>
      </div>

      {/* Main Split: Left Client List -> Right Selected Client Recharge Tracker */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(270px, 330px) 1fr', gap: '1rem', alignItems: 'start' }}>
        {/* LEFT COLUMN: SEGREGATED CLIENTS */}
        <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ fontSize: '0.84rem', fontWeight: 800, color: '#1f1620' }}>
            Clients ({filteredClients.length})
          </div>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: '10px', top: '11px', color: '#94a3b8' }} />
            <input
              type="text"
              value={clientSearch}
              onChange={(e) => setClientSearch(e.target.value)}
              placeholder="Search client store or owner..."
              style={{ width: '100%', height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px 0 30px', fontSize: '0.82rem', boxSizing: 'border-box' }}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
            {([
              { id: 'all', label: 'All' },
              { id: 'with_addons', label: 'With Add-ons' },
              { id: 'expired', label: 'Expired' },
              { id: 'expiring', label: 'Expiring' },
              { id: 'pending', label: 'Pending' },
            ] as const).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setClientFilter(f.id)}
                style={{
                  padding: '4px 9px',
                  borderRadius: '999px',
                  border: clientFilter === f.id ? '1.5px solid #49364a' : '1px solid #e2e8f0',
                  background: clientFilter === f.id ? '#49364a' : '#f8fafc',
                  color: clientFilter === f.id ? '#ffffff' : '#475569',
                  fontSize: '0.72rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '600px', overflowY: 'auto' }}>
            {loading ? (
              <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.82rem' }}>Loading clients...</div>
            ) : filteredClients.length === 0 ? (
              <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b', fontSize: '0.82rem' }}>No matching clients.</div>
            ) : (
              filteredClients.map((c) => {
                const isSelected = selectedClient?.sub.tenantId === c.sub.tenantId;
                return (
                  <button
                    key={c.sub.tenantId}
                    type="button"
                    onClick={() => setSelectedTenantId(c.sub.tenantId)}
                    style={{
                      textAlign: 'left',
                      width: '100%',
                      padding: '0.75rem 0.85rem',
                      borderRadius: '11px',
                      border: isSelected ? '2px solid #49364a' : '1px solid #e2e8f0',
                      background: isSelected ? '#faf5ff' : '#ffffff',
                      cursor: 'pointer',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '5px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.4rem' }}>
                      <strong style={{ fontSize: '0.88rem', color: '#1f1620' }}>{c.sub.shopName}</strong>
                      <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '2px 7px', borderRadius: '999px', background: '#f3e8ff', color: '#6b21a8' }}>
                        {c.sub.planCode}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b' }}>
                      {c.sub.ownerName || 'Owner'} {c.sub.phone ? `· ${c.sub.phone}` : ''}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '2px' }}>
                      {c.activeCount > 0 && (
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: '999px', background: '#dcfce7', color: '#166534' }}>
                          {c.activeCount} Active
                        </span>
                      )}
                      {c.expiringCount > 0 && (
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: '999px', background: '#fef3c7', color: '#b45309' }}>
                          {c.expiringCount} Expiring
                        </span>
                      )}
                      {c.expiredCount > 0 && (
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: '999px', background: '#fee2e2', color: '#b91c1c' }}>
                          {c.expiredCount} Expired
                        </span>
                      )}
                      {c.pendingCount > 0 && (
                        <span style={{ fontSize: '0.68rem', fontWeight: 800, padding: '1px 7px', borderRadius: '999px', background: '#fef3c7', color: '#92400e' }}>
                          {c.pendingCount} Pending
                        </span>
                      )}
                      {c.modules.length === 0 && (
                        <span style={{ fontSize: '0.69rem', color: '#94a3b8' }}>No add-ons yet</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: SELECTED CLIENT ADD-ON RECHARGES & EXPIRY */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
          {!selectedClient ? (
            <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', padding: '2.5rem', textAlign: 'center', color: '#64748b' }}>
              Select a client from the left to view and manage their add-on recharges.
            </div>
          ) : (
            <>
              {/* Client Summary Bar */}
              <div
                style={{
                  background: '#ffffff',
                  border: '1px solid #ebe5eb',
                  borderRadius: '15px',
                  padding: '1.1rem 1.25rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.85rem',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#1f1620' }}>
                      {selectedClient.sub.shopName}
                    </h3>
                    <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '2px 9px', borderRadius: '999px', background: '#f3e8ff', color: '#6b21a8' }}>
                      {selectedClient.sub.planCode}
                    </span>
                    <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#64748b' }}>
                      Spend: {fmtRupees(selectedClient.totalRevenueMinor)}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '3px' }}>
                    Owner: <strong>{selectedClient.sub.ownerName || '—'}</strong> · {selectedClient.sub.email} · Plan expires {fmtDate(selectedClient.sub.expiryDate)}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={selectedClient.sub.planCode === 'PREMIUM'}
                  onClick={() => {
                    const firstLocked =
                      PLAN_FEATURES.find((f) => !selectedClient.sub.effectiveFeatures?.[f.key]) || PLAN_FEATURES[0];
                    openManageAddonModal({ featureKey: firstLocked.key, lockFeature: false });
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '0.5rem 0.95rem',
                    borderRadius: '10px',
                    border: 'none',
                    background: selectedClient.sub.planCode === 'PREMIUM' ? '#cbd5e1' : '#49364a',
                    color: '#ffffff',
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    cursor: selectedClient.sub.planCode === 'PREMIUM' ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Plus size={14} /> Grant / Recharge Add-on
                </button>
              </div>

              {/* Client Add-on Module Cards */}
              <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', padding: '1.15rem 1.25rem' }}>
                <div style={{ fontSize: '0.92rem', fontWeight: 800, color: '#1f1620', marginBottom: '0.85rem' }}>
                  Add-on Modules &amp; Recharge Validity ({selectedClient.modules.length})
                </div>

                {selectedClient.modules.length === 0 ? (
                  <div style={{ padding: '1.5rem', textAlign: 'center', borderRadius: '12px', background: '#f8fafc', border: '1px dashed #cbd5e1', color: '#64748b', fontSize: '0.84rem' }}>
                    This client has no add-on modules yet.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '0.85rem' }}>
                    {selectedClient.modules.map((m) => {
                      const monthlyMinor = getFeatureAddonMonthlyPriceMinor(
                        m.featureKey,
                        selectedClient.sub.addonPrices || addonPrices,
                      );
                      const isExpired = m.healthStatus === 'expired';
                      const isPending = m.healthStatus === 'pending';
                      const busy1Mo = busyKey === `${selectedClient.sub.tenantId}:${m.featureKey}:monthly`;
                      const busy1Yr = busyKey === `${selectedClient.sub.tenantId}:${m.featureKey}:yearly`;
                      const busyToggle = busyKey === `${selectedClient.sub.tenantId}:${m.featureKey}:toggle`;
                      const addonAutopay = (selectedClient.sub.autopaySubscriptions || []).find(
                        (ap) =>
                          ap.targetType === 'addon' &&
                          ap.featureKey === m.featureKey &&
                          ['active', 'authenticated', 'pending', 'halted'].includes(String(ap.status).toLowerCase()),
                      );

                      return (
                        <div
                          key={m.featureKey}
                          style={{
                            borderRadius: '13px',
                            padding: '0.95rem 1rem',
                            border: isExpired
                              ? '1.5px solid #fca5a5'
                              : m.healthStatus === 'expiring'
                                ? '1.5px solid #fcd34d'
                                : '1px solid #e2e8f0',
                            background: isExpired ? '#fff5f5' : '#f8fafc',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: '0.7rem',
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                              <div>
                                <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#1f1620' }}>{m.featureName}</div>
                                <div style={{ fontSize: '0.71rem', color: '#64748b' }}>{m.featureKey} · {fmtRupees(monthlyMinor)}/mo</div>
                              </div>
                              {renderHealthBadge(m)}
                            </div>

                            <div style={{ marginTop: '0.65rem', padding: '0.55rem 0.7rem', borderRadius: '9px', background: '#ffffff', border: '1px solid #e2e8f0', fontSize: '0.77rem', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '5px', color: '#334155' }}>
                                <Calendar size={12} color="#64748b" />
                                <span>
                                  {m.startDate && m.expiryDate
                                    ? `${fmtDate(m.startDate)} → ${fmtDate(m.expiryDate)}`
                                    : m.healthStatus === 'manual'
                                      ? 'Unlocked manually (assign recharge to set 30d/365d expiry)'
                                      : 'Awaiting recharge activation'}
                                </span>
                              </div>
                              <div style={{ color: '#64748b', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '4px' }}>
                                <span>Recharges: <strong>{m.rechargeCount}</strong> · Paid: <strong>{fmtRupees(m.totalSpentMinor)}</strong></span>
                                {m.latestRequest?.paymentRef ? <code>{m.latestRequest.paymentRef}</code> : null}
                              </div>
                              {addonAutopay && (
                                <div style={{ marginTop: '3px', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 7px', borderRadius: '999px', background: addonAutopay.cancelAtCycleEnd ? '#fef3c7' : '#dcfce7', color: addonAutopay.cancelAtCycleEnd ? '#92400e' : '#166534', border: addonAutopay.cancelAtCycleEnd ? '1px solid #fde68a' : '1px solid #86efac', fontSize: '0.68rem', fontWeight: 800 }}>
                                    <Repeat size={10} />
                                    AutoPay ({addonAutopay.billingCycle}) · {addonAutopay.cancelAtCycleEnd ? 'Stopping at Cycle End' : `${addonAutopay.status} · ${addonAutopay.chargeCount}x`}
                                  </span>
                                </div>
                              )}
                            </div>
                          </div>

                          {/* Per-Add-on Actions */}
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                            {isPending && m.latestRequest ? (
                              <>
                                <button
                                  type="button"
                                  disabled={busyKey === `${selectedClient.sub.tenantId}:${m.latestRequest.id}`}
                                  onClick={() => void handleReviewPending(selectedClient.sub, m.latestRequest!.id, m.featureName, 'approve')}
                                  style={{ flex: 1, padding: '0.38rem 0.65rem', borderRadius: '8px', border: 'none', background: '#16a34a', color: '#fff', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}
                                >
                                  <Check size={12} /> Approve (+30d)
                                </button>
                                <button
                                  type="button"
                                  disabled={busyKey === `${selectedClient.sub.tenantId}:${m.latestRequest.id}`}
                                  onClick={() => void handleReviewPending(selectedClient.sub, m.latestRequest!.id, m.featureName, 'reject')}
                                  style={{ padding: '0.38rem 0.65rem', borderRadius: '8px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', fontWeight: 700, fontSize: '0.74rem', cursor: 'pointer' }}
                                >
                                  Reject
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openManageAddonModal({
                                      featureKey: m.featureKey,
                                      lockFeature: true,
                                      existingRequest: m.latestRequest,
                                      currentHealth: m.healthStatus,
                                    })
                                  }
                                  style={{
                                    padding: '0.36rem 0.65rem',
                                    borderRadius: '8px',
                                    border: 'none',
                                    background: '#49364a',
                                    color: '#ffffff',
                                    fontWeight: 700,
                                    fontSize: '0.73rem',
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px',
                                  }}
                                >
                                  <Sliders size={12} /> Manage
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(busy1Mo)}
                                  onClick={() => void handleQuickRecharge(selectedClient.sub.tenantId, m.featureKey, m.featureName, 'monthly')}
                                  style={{
                                    padding: '0.36rem 0.6rem',
                                    borderRadius: '8px',
                                    border: isExpired ? 'none' : '1px solid #d8cad8',
                                    background: isExpired ? '#b91c1c' : '#ffffff',
                                    color: isExpired ? '#ffffff' : '#49364a',
                                    fontWeight: 700,
                                    fontSize: '0.73rem',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {busy1Mo ? 'Recharging...' : isExpired ? 'Recharge +1 Mo' : '+1 Mo'}
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(busy1Yr)}
                                  onClick={() => void handleQuickRecharge(selectedClient.sub.tenantId, m.featureKey, m.featureName, 'yearly')}
                                  style={{
                                    padding: '0.36rem 0.6rem',
                                    borderRadius: '8px',
                                    border: '1px solid #d8cad8',
                                    background: '#ffffff',
                                    color: '#49364a',
                                    fontWeight: 700,
                                    fontSize: '0.73rem',
                                    cursor: 'pointer',
                                  }}
                                >
                                  {busy1Yr ? '...' : '+1 Yr'}
                                </button>
                                {selectedClient.sub.planCode !== 'PREMIUM' && !isExpired && (
                                  <button
                                    type="button"
                                    disabled={Boolean(busyToggle)}
                                    onClick={() => void handleToggleLiveAccess(selectedClient.sub, m)}
                                    style={{
                                      marginLeft: 'auto',
                                      padding: '0.36rem 0.6rem',
                                      borderRadius: '8px',
                                      border: '1px solid #cbd5e1',
                                      background: m.liveEnabled ? '#fff1f2' : '#f0fdf4',
                                      color: m.liveEnabled ? '#be123c' : '#15803d',
                                      fontWeight: 700,
                                      fontSize: '0.73rem',
                                      cursor: 'pointer',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                    }}
                                  >
                                    {m.liveEnabled ? <ToggleRight size={13} /> : <ToggleLeft size={13} />}
                                    {m.liveEnabled ? 'Disable' : 'Enable'}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Client Recharge Log Table */}
              <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', overflowX: 'auto' }}>
                <div style={{ padding: '0.95rem 1.25rem', borderBottom: '1px solid #ebe5eb', fontWeight: 800, fontSize: '0.92rem' }}>
                  Recharge &amp; Transaction Log — {selectedClient.sub.shopName}
                </div>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ background: '#faf8fa', borderBottom: '1px solid #ebe5eb', color: '#64748b', fontSize: '0.71rem', textTransform: 'uppercase' }}>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Purchased On</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Add-on Feature</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Cycle</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Validity Period</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Amount</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Payment Ref / Source</th>
                      <th style={{ padding: '0.7rem 0.9rem' }}>Recharge State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedClient.historyRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>
                          No recharge transactions logged yet for this client.
                        </td>
                      </tr>
                    ) : (
                      selectedClient.historyRows.map((h) => {
                        const rowExpired = h.status === 'approved' && Boolean(h.isExpired);
                        return (
                          <tr key={h.id} style={{ borderBottom: '1px solid #f2edf2' }}>
                            <td style={{ padding: '0.7rem 0.9rem', whiteSpace: 'nowrap' }}>{fmtDate(h.createdAt)}</td>
                            <td style={{ padding: '0.7rem 0.9rem', fontWeight: 700 }}>{h.featureName}</td>
                            <td style={{ padding: '0.7rem 0.9rem', textTransform: 'capitalize' }}>{h.billingCycle}</td>
                            <td style={{ padding: '0.7rem 0.9rem', whiteSpace: 'nowrap' }}>
                              {h.startDate && h.expiryDate ? `${fmtDate(h.startDate)} → ${fmtDate(h.expiryDate)}` : '—'}
                            </td>
                            <td style={{ padding: '0.7rem 0.9rem', fontWeight: 700 }}>{fmtRupees(h.amountMinor)}</td>
                            <td style={{ padding: '0.7rem 0.9rem' }}>
                              {h.paymentRef ? <code>{h.paymentRef}</code> : <span style={{ color: '#64748b' }}>{h.reviewedByName || 'Manual'}</span>}
                            </td>
                            <td style={{ padding: '0.7rem 0.9rem' }}>
                              {rowExpired ? (
                                <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#fee2e2', color: '#b91c1c', fontSize: '0.71rem', fontWeight: 800 }}>
                                  Expired
                                </span>
                              ) : h.status === 'approved' ? (
                                <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#dcfce7', color: '#166534', fontSize: '0.71rem', fontWeight: 800 }}>
                                  Active ({h.remainingDays ?? 30}d left)
                                </span>
                              ) : h.status === 'pending' ? (
                                <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#fef3c7', color: '#92400e', fontSize: '0.71rem', fontWeight: 800 }}>
                                  Pending
                                </span>
                              ) : (
                                <span style={{ padding: '2px 8px', borderRadius: '999px', background: '#f1f5f9', color: '#475569', fontSize: '0.71rem', fontWeight: 800 }}>
                                  Rejected
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </div>

      {/* MANAGE ADD-ON MODAL (Matches Manage Subscription UI) */}
      {showRechargeModal && selectedClient && (
        <div className="modal-backdrop" onClick={() => setShowRechargeModal(false)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '580px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', borderRadius: '18px', overflow: 'hidden', background: '#ffffff' }}
          >
            <div style={{ padding: '1.15rem 1.45rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: '#0f172a' }}>
                  Manage Add-on · {selectedClient.sub.shopName}
                </h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                  Plan: {selectedClient.sub.planCode} ({modalRequestId ? 'editing existing recharge' : 'new recharge / grant'})
                </div>
              </div>
              <button type="button" onClick={() => setShowRechargeModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#334155' }}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleModalSubmit} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
              <div style={{ padding: '1.2rem 1.45rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                {/* Mode Tabs */}
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  {[
                    { id: 'activate', label: 'Paid Recharge & Activation' },
                    { id: 'trial', label: 'Trial Add-on' },
                    { id: 'payment', label: 'Payment / Expiry Status' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setModalMode(tab.id as any);
                        const mpMinor = getFeatureAddonMonthlyPriceMinor(modalFeatureKey, selectedClient.sub.addonPrices || addonPrices);
                        if (tab.id === 'trial') {
                          setModalPaymentStatus('trial');
                          setModalAmountRupees('0');
                          setModalStartDate(toDateTimeInput());
                          setModalExpiryDate(toDateTimeInput(new Date(Date.now() + 7 * 86_400_000).toISOString()));
                        } else if (tab.id === 'activate') {
                          setModalPaymentStatus('paid');
                          const days = modalCycle === 'yearly' ? 365 : 30;
                          const minor = modalCycle === 'yearly' ? mpMinor * 12 : mpMinor;
                          setModalAmountRupees(String(Math.round(minor / 100)));
                          setModalStartDate(toDateTimeInput());
                          setModalExpiryDate(toDateTimeInput(new Date(Date.now() + days * 86_400_000).toISOString()));
                        }
                      }}
                      style={{
                        padding: '0.48rem 0.9rem',
                        borderRadius: '10px',
                        border: modalMode === tab.id ? '1.5px solid #49364a' : '1px solid #d8cad8',
                        background: modalMode === tab.id ? '#49364a' : '#ffffff',
                        color: modalMode === tab.id ? '#ffffff' : '#334155',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: 'pointer',
                      }}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Feature + Duration */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Add-on Feature</label>
                    <select
                      disabled={modalFeatureLocked}
                      value={modalFeatureKey}
                      onChange={(e) => {
                        const nextKey = e.target.value;
                        setModalFeatureKey(nextKey);
                        if (modalPaymentStatus !== 'trial') {
                          const mpMinor = getFeatureAddonMonthlyPriceMinor(nextKey, selectedClient.sub.addonPrices || addonPrices);
                          setModalAmountRupees(String(Math.round((modalCycle === 'yearly' ? mpMinor * 12 : mpMinor) / 100)));
                        }
                      }}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', background: modalFeatureLocked ? '#f8fafc' : '#ffffff' }}
                    >
                      {PLAN_FEATURES.map((f) => (
                        <option key={f.key} value={f.key}>{f.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Billing Duration</label>
                    <select
                      value={modalCycle}
                      onChange={(e) => {
                        const nextCycle = e.target.value as 'monthly' | 'yearly' | 'custom';
                        setModalCycle(nextCycle);
                        if (nextCycle === 'monthly' || nextCycle === 'yearly') {
                          const baseMs = new Date(modalStartDate).getTime() || Date.now();
                          const days = nextCycle === 'yearly' ? 365 : 30;
                          setModalExpiryDate(toDateTimeInput(new Date(baseMs + days * 86_400_000).toISOString()));
                          if (modalPaymentStatus !== 'trial') {
                            const mpMinor = getFeatureAddonMonthlyPriceMinor(modalFeatureKey, selectedClient.sub.addonPrices || addonPrices);
                            setModalAmountRupees(String(Math.round((nextCycle === 'yearly' ? mpMinor * 12 : mpMinor) / 100)));
                          }
                        }
                      }}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                    >
                      <option value="monthly">Monthly</option>
                      <option value="yearly">Yearly</option>
                      <option value="custom">Custom</option>
                    </select>
                  </div>
                </div>

                {/* Start & Expiry Dates */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Start Date &amp; Time</label>
                    <input
                      type="datetime-local"
                      value={modalStartDate}
                      onChange={(e) => setModalStartDate(e.target.value)}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Expiry Date &amp; Time</label>
                    <input
                      type="datetime-local"
                      value={modalExpiryDate}
                      onChange={(e) => setModalExpiryDate(e.target.value)}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                {/* Payment Status & Amount */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.85rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Status</label>
                    <select
                      value={modalPaymentStatus}
                      onChange={(e) => {
                        const nextPay = e.target.value as any;
                        setModalPaymentStatus(nextPay);
                        if (nextPay === 'trial') {
                          setModalMode('trial');
                          setModalAmountRupees('0');
                        } else if (nextPay === 'expired') {
                          setModalMode('payment');
                          setModalExpiryDate(toDateTimeInput(new Date(Date.now() - 60_000).toISOString()));
                        } else if (nextPay === 'paid') {
                          setModalMode('activate');
                          if (!modalAmountRupees || Number(modalAmountRupees) === 0) {
                            const mpMinor = getFeatureAddonMonthlyPriceMinor(modalFeatureKey, selectedClient.sub.addonPrices || addonPrices);
                            setModalAmountRupees(String(Math.round((modalCycle === 'yearly' ? mpMinor * 12 : mpMinor) / 100)));
                          }
                        }
                      }}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                    >
                      <option value="paid">Paid (Activates &amp; Unlocks Add-on)</option>
                      <option value="pending">Pending</option>
                      <option value="trial">Trial</option>
                      <option value="waived">Waived</option>
                      <option value="expired">Expired (Lock Add-on)</option>
                      <option value="failed">Failed / Rejected</option>
                    </select>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Amount (₹)</label>
                    <input
                      type="number"
                      min={0}
                      value={modalAmountRupees}
                      onChange={(e) => setModalAmountRupees(e.target.value)}
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Ref / TXN ID</label>
                  <input
                    type="text"
                    value={modalPaymentRef}
                    onChange={(e) => setModalPaymentRef(e.target.value)}
                    placeholder="UPI / NEFT / Razorpay Ref"
                    style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Notes</label>
                  <textarea
                    rows={2}
                    value={modalNotes}
                    onChange={(e) => setModalNotes(e.target.value)}
                    placeholder="Internal verification notes..."
                    style={{ width: '100%', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0.5rem 0.75rem', boxSizing: 'border-box', fontFamily: 'inherit' }}
                  />
                </div>

                {/* Live Impact Banner */}
                {(() => {
                  const featLabel = PLAN_FEATURES.find((f) => f.key === modalFeatureKey)?.name || modalFeatureKey;
                  const willExpireLock =
                    modalPaymentStatus === 'expired' ||
                    modalPaymentStatus === 'failed' ||
                    modalPaymentStatus === 'pending' ||
                    new Date(modalExpiryDate).getTime() <= Date.now();
                  return (
                    <div
                      style={{
                        padding: '0.75rem 0.9rem',
                        borderRadius: '11px',
                        border: willExpireLock ? '1px solid #fecaca' : '1px solid #bbf7d0',
                        background: willExpireLock ? '#fef2f2' : '#f0fdf4',
                        color: willExpireLock ? '#991b1b' : '#166534',
                        fontSize: '0.8rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      {willExpireLock ? <AlertTriangle size={16} style={{ flexShrink: 0 }} /> : <ShieldCheck size={16} style={{ flexShrink: 0 }} />}
                      <span>
                        {willExpireLock
                          ? `Saving as ${modalPaymentStatus === 'pending' ? 'Pending' : 'Expired / Locked'} will immediately lock ${featLabel} for ${selectedClient.sub.shopName}.`
                          : `Saving with Payment Status = ${modalPaymentStatus === 'trial' ? 'Trial' : modalPaymentStatus === 'waived' ? 'Waived' : 'Paid'} will unlock ${featLabel} until ${fmtDate(modalExpiryDate)}.`}
                      </span>
                    </div>
                  );
                })()}

                {modalError && (
                  <div style={{ padding: '0.65rem 0.85rem', borderRadius: '9px', background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', fontSize: '0.8rem', fontWeight: 700 }}>
                    {modalError}
                  </div>
                )}
              </div>

              <div style={{ padding: '0.95rem 1.45rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '0.65rem', flexShrink: 0, background: '#f8fafc' }}>
                <button type="button" onClick={() => setShowRechargeModal(false)} style={{ padding: '0.52rem 1.05rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 600, cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="submit" disabled={modalSubmitting || !modalFeatureKey} style={{ padding: '0.52rem 1.2rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#ffffff', fontWeight: 700, cursor: 'pointer' }}>
                  {modalSubmitting ? 'Saving...' : 'Save Add-on'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
