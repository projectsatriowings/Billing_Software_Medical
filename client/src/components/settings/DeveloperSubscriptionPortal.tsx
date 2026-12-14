// client/src/components/settings/DeveloperSubscriptionPortal.tsx
import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  PLAN_FEATURES,
  getPlanPriceMinor,
  type CustomerSubscriptionView,
  type SubscriptionPlan,
  type SubscriptionHistoryEntry,
  type BillingCycle,
  type PaymentStatus,
} from '../../../../shared/plans.ts';
import {
  fetchAdminSubscriptions,
  manageAdminSubscription,
  createAdminPlan,
  updateAdminPlan,
  fetchAdminSubscriptionHistory,
  fetchAdminTenants,
  provisionAdminTenant,
  migrateAdminTenant,
  backupAdminTenant,
  fetchAdminTenantBackups,
  deleteAdminTenantDatabase,
  type AdminTenantRecord,
} from '../../api.ts';
import {
  RefreshCw,
  Search,
  Eye,
  Sliders,
  Clock,
  Ban,
  Plus,
  Edit3,
  Database,
  HardDrive,
  CheckCircle2,
  AlertTriangle,
  Trash2,
  Play,
  X,
  ShieldCheck,
} from 'lucide-react';

export type DeveloperPortalSection =
  | 'dashboard'
  | 'new_customers'
  | 'trial_customers'
  | 'active_customers'
  | 'plans'
  | 'history'
  | 'databases';

interface Props {
  section: DeveloperPortalSection;
  showToast?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const SECTION_META: Record<DeveloperPortalSection, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Developer Dashboard',
    subtitle: 'Overview of SaaS customers, active plans, pending verifications & upgrade requests',
  },
  new_customers: {
    title: 'New Customers',
    subtitle: 'Newly registered businesses awaiting payment verification and database activation',
  },
  trial_customers: {
    title: 'Trial Customers',
    subtitle: 'Businesses currently evaluating the platform on trial access',
  },
  active_customers: {
    title: 'Active Customers',
    subtitle: 'Paid and active SaaS subscribers with verified access',
  },
  plans: {
    title: 'Plan Management',
    subtitle: 'Configure STANDARD, PRO, and PREMIUM pricing, duration, and included features',
  },
  history: {
    title: 'Subscription History',
    subtitle: 'Global audit log of activations, renewals, upgrades, trials, and module overrides',
  },
  databases: {
    title: 'Tenant Databases',
    subtitle: 'Neon PostgreSQL control plane: provisioning, single-tenant migrations, backups & offboarding',
  },
};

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

function badgeStyle(bg: string, color: string, border?: string): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '2px 9px',
    borderRadius: '999px',
    fontSize: '0.72rem',
    fontWeight: 700,
    background: bg,
    color,
    border: border ? `1px solid ${border}` : undefined,
    whiteSpace: 'nowrap',
  };
}

function renderStatusBadge(status: string, isTrialExpired?: boolean) {
  const s = String(status || '').toLowerCase();
  if (isTrialExpired) return <span style={badgeStyle('#fef2f2', '#b91c1c', '#fecaca')}>Trial Ended</span>;
  if (s === 'active') return <span style={badgeStyle('#ecfdf5', '#047857', '#a7f3d0')}>Active</span>;
  if (s === 'trial') return <span style={badgeStyle('#eff6ff', '#1d4ed8', '#bfdbfe')}>Trial</span>;
  if (s === 'pending_payment' || s === 'new') return <span style={badgeStyle('#fffbeb', '#b45309', '#fde68a')}>Pending Payment</span>;
  if (s === 'suspended' || s === 'cancelled') return <span style={badgeStyle('#fef2f2', '#b91c1c', '#fecaca')}>{s === 'cancelled' ? 'Cancelled' : 'Suspended'}</span>;
  if (s === 'expired') return <span style={badgeStyle('#fef2f2', '#b91c1c', '#fecaca')}>Expired</span>;
  return <span style={badgeStyle('#f3f4f6', '#374151', '#d1d5db')}>{status}</span>;
}

function renderPaymentBadge(paymentStatus: string) {
  const p = String(paymentStatus || '').toLowerCase();
  if (p === 'paid') return <span style={badgeStyle('#ecfdf5', '#047857', '#a7f3d0')}>Paid</span>;
  if (p === 'trial') return <span style={badgeStyle('#eff6ff', '#1d4ed8', '#bfdbfe')}>Trial</span>;
  if (p === 'pending') return <span style={badgeStyle('#fffbeb', '#b45309', '#fde68a')}>Pending</span>;
  if (p === 'failed') return <span style={badgeStyle('#fef2f2', '#b91c1c', '#fecaca')}>Failed</span>;
  if (p === 'rejected') return <span style={badgeStyle('#fef2f2', '#b91c1c', '#fecaca')}>Rejected</span>;
  if (p === 'refunded') return <span style={badgeStyle('#fdf2f8', '#9d174d', '#fbcfe8')}>Refunded</span>;
  return <span style={badgeStyle('#f1f5f9', '#475569', '#cbd5e1')}>{paymentStatus}</span>;
}

export const DeveloperSubscriptionPortal: React.FC<Props> = ({
  section,
  showToast = (m) => alert(m),
}) => {
  const [loading, setLoading] = useState(true);
  const [subscriptions, setSubscriptions] = useState<CustomerSubscriptionView[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlan[]>([]);
  const [history, setHistory] = useState<SubscriptionHistoryEntry[]>([]);
  const [tenants, setTenants] = useState<AdminTenantRecord[]>([]);
  const [activePools, setActivePools] = useState<Array<{ tenantId: string; databaseName: string | null; databaseHost: string | null; lastUsedAt: string }>>([]);
  const [neonConfigured, setNeonConfigured] = useState(false);
  const [provisionMode, setProvisionMode] = useState('database');

  // Filters
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('all');
  const [paymentFilter, setPaymentFilter] = useState('all');

  // History filters
  const [histSearch, setHistSearch] = useState('');
  const [histAction, setHistAction] = useState('all');
  const [histPayStatus, setHistPayStatus] = useState('all');

  // Modals
  const [viewCustomer, setViewCustomer] = useState<CustomerSubscriptionView | null>(null);
  const [manageCustomer, setManageCustomer] = useState<CustomerSubscriptionView | null>(null);
  const [manageMode, setManageMode] = useState<'activate' | 'trial' | 'payment'>('activate');
  const [mPlanCode, setMPlanCode] = useState('STANDARD');
  const [mProStores, setMProStores] = useState<number>(3);
  const [mBillingCycle, setMBillingCycle] = useState<BillingCycle>('monthly');
  const [mStartDate, setMStartDate] = useState(toDateTimeInput());
  const [mExpiryDate, setMExpiryDate] = useState(toDateTimeInput(new Date(Date.now() + 30 * 86_400_000).toISOString()));
  const [mPaymentStatus, setMPaymentStatus] = useState<PaymentStatus>('paid');
  const [mAmountRupees, setMAmountRupees] = useState('999');
  const [mPaymentRef, setMPaymentRef] = useState('');
  const [mNotes, setMNotes] = useState('');
  const [savingManage, setSavingManage] = useState(false);
  const [manageError, setManageError] = useState<string | null>(null);

  // Plan modal
  const [editingPlan, setEditingPlan] = useState<Partial<SubscriptionPlan> | null>(null);
  const [isNewPlan, setIsNewPlan] = useState(false);
  const [savingPlan, setSavingPlan] = useState(false);

  // Tenant DB backups modal
  const [backupsTarget, setBackupsTarget] = useState<AdminTenantRecord | null>(null);
  const [tenantBackups, setTenantBackups] = useState<any[]>([]);
  const [dbActionBusy, setDbActionBusy] = useState<string | null>(null);

  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const loadingInFlightRef = useRef(false);

  const loadData = useCallback(async () => {
    if (loadingInFlightRef.current) return;
    loadingInFlightRef.current = true;
    setLoading(true);
    try {
      const [subRes, histRes, tenRes] = await Promise.all([
        fetchAdminSubscriptions(),
        section === 'history' ? fetchAdminSubscriptionHistory() : Promise.resolve({ success: true, history: [] }),
        section === 'databases' ? fetchAdminTenants() : Promise.resolve(null),
      ]);
      if (subRes?.subscriptions) setSubscriptions(subRes.subscriptions);
      if (subRes?.plans) setPlans(subRes.plans);
      if (histRes && Array.isArray(histRes.history)) setHistory(histRes.history);
      if (tenRes) {
        setTenants(tenRes.tenants || []);
        setActivePools(tenRes.activePools || []);
        setNeonConfigured(Boolean(tenRes.neonConfigured));
        setProvisionMode(tenRes.provisionMode || 'database');
      }
    } catch (err: any) {
      showToastRef.current?.(err?.message || 'Failed to load Developer portal data', 'error');
    } finally {
      loadingInFlightRef.current = false;
      setLoading(false);
    }
  }, [section]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Summary KPIs
  const kpis = useMemo(() => {
    const total = subscriptions.length;
    const active = subscriptions.filter((s) => s.status === 'active' && !s.isExpired).length;
    const trial = subscriptions.filter((s) => s.status === 'trial' && !s.isExpired).length;
    const newCust = subscriptions.filter((s) => s.status === 'new' || s.status === 'pending_payment').length;
    const pendingPay = subscriptions.filter((s) => s.paymentStatus === 'pending').length;
    const upgrades = subscriptions.filter((s) => Boolean(s.requestedPlanId)).length;
    return { total, active, trial, newCust, pendingPay, upgrades };
  }, [subscriptions]);

  const filteredCustomers = useMemo(() => {
    let list = [...subscriptions];
    if (section === 'new_customers') {
      list = list.filter((s) => s.status === 'new' || s.status === 'pending_payment' || s.paymentStatus === 'pending');
    } else if (section === 'trial_customers') {
      list = list.filter((s) => s.status === 'trial');
    } else if (section === 'active_customers') {
      list = list.filter((s) => s.status === 'active');
    }

    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (s) =>
          s.shopName.toLowerCase().includes(q) ||
          s.ownerName.toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q) ||
          s.planCode.toLowerCase().includes(q),
      );
    }
    if (planFilter !== 'ALL') {
      list = list.filter((s) => s.planCode === planFilter);
    }
    if (statusFilter !== 'all') {
      list = list.filter((s) => s.status === statusFilter);
    }
    if (paymentFilter !== 'all') {
      list = list.filter((s) => s.paymentStatus === paymentFilter);
    }
    return list;
  }, [subscriptions, section, search, planFilter, statusFilter, paymentFilter]);

  const filteredHistory = useMemo(() => {
    let list = [...history];
    const q = histSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (h) =>
          (h.shopName || '').toLowerCase().includes(q) ||
          (h.paymentRef || '').toLowerCase().includes(q) ||
          (h.notes || '').toLowerCase().includes(q) ||
          (h.featureLabel || '').toLowerCase().includes(q) ||
          (h.action || '').toLowerCase().includes(q) ||
          (h.planCode || '').toLowerCase().includes(q),
      );
    }
    if (histAction !== 'all') {
      list = list.filter((h) => h.action.toLowerCase() === histAction);
    }
    if (histPayStatus !== 'all') {
      list = list.filter((h) => h.paymentStatus.toLowerCase() === histPayStatus);
    }
    return list;
  }, [history, histSearch, histAction, histPayStatus]);

  const openManageModal = (sub: CustomerSubscriptionView, initialMode: 'activate' | 'trial' | 'payment') => {
    setManageError(null);
    setManageCustomer(sub);
    const effectiveInitialMode =
      initialMode === 'activate' && (sub.status === 'trial' || sub.isTrialExpired) && !sub.requestedPlanCode
        ? 'trial'
        : initialMode;
    setManageMode(effectiveInitialMode);
    const targetPlan = sub.requestedPlanCode || sub.planCode || 'STANDARD';
    setMPlanCode(targetPlan);
    setMProStores(sub.requestedProStoreOption || sub.proStoreOption || 3);
    const cycle = (sub.requestedBillingCycle as BillingCycle) || sub.billingCycle || 'monthly';
    setMBillingCycle(cycle);
    if (
      effectiveInitialMode === 'payment' ||
      (initialMode === 'activate' && (sub.status === 'trial' || sub.status === 'active'))
    ) {
      setMStartDate(toDateTimeInput(sub.startDate));
      setMExpiryDate(toDateTimeInput(sub.expiryDate));
      setMPaymentStatus(
        effectiveInitialMode === 'trial' || sub.status === 'trial' || sub.isTrialExpired
          ? 'trial'
          : sub.paymentStatus || 'pending',
      );
    } else {
      const nowIso = new Date().toISOString();
      setMStartDate(toDateTimeInput(nowIso));
      const days = effectiveInitialMode === 'trial' ? 7 : cycle === 'yearly' ? 365 : 30;
      setMExpiryDate(toDateTimeInput(new Date(Date.now() + days * 86_400_000).toISOString()));
      setMPaymentStatus(effectiveInitialMode === 'trial' ? 'trial' : 'paid');
    }
    const matchingPlan = plans.find((p) => p.code === targetPlan);
    const stores = targetPlan === 'PRO' ? (sub.requestedProStoreOption || sub.proStoreOption || 3) : undefined;
    const minor = getPlanPriceMinor(matchingPlan, cycle, stores);
    setMAmountRupees(effectiveInitialMode === 'trial' ? '0' : String(Math.round(minor / 100)));
    setMPaymentRef('');
    setMNotes('');
  };

  const handleSaveManage = async () => {
    if (!manageCustomer) return;
    setManageError(null);
    const parsedStart = new Date(mStartDate);
    const parsedExpiry = new Date(mExpiryDate);
    if (Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedExpiry.getTime())) {
      const msg = 'Please enter valid Start and Expiry dates.';
      setManageError(msg);
      showToast(msg, 'error');
      return;
    }
    setSavingManage(true);
    try {
      const amountMinor = Math.max(0, Math.round((parseFloat(mAmountRupees) || 0) * 100));
      const res = await manageAdminSubscription(manageCustomer.tenantId, {
        mode: manageMode,
        planCode: mPlanCode,
        proStoreOption: mPlanCode === 'PRO' ? mProStores : null,
        billingCycle: mBillingCycle,
        startDate: parsedStart.toISOString(),
        expiryDate: parsedExpiry.toISOString(),
        paymentStatus: mPaymentStatus,
        amountMinor,
        paymentRef: mPaymentRef.trim() || undefined,
        notes: mNotes.trim() || undefined,
      });
      if (res?.subscription) {
        setSubscriptions((prev) =>
          prev.map((s) => (s.tenantId === res.subscription.tenantId ? res.subscription : s)),
        );
      }
      showToast(`Subscription updated for ${manageCustomer.shopName}`, 'success');
      setManageCustomer(null);
      await loadData();
    } catch (err: any) {
      const msg = err?.message || 'Failed to update subscription';
      setManageError(msg);
      showToast(msg, 'error');
    } finally {
      setSavingManage(false);
    }
  };

  const handleSuspendCustomer = async (sub: CustomerSubscriptionView) => {
    if (!window.confirm(`Suspend subscription for ${sub.shopName}?`)) return;
    try {
      await manageAdminSubscription(sub.tenantId, {
        mode: 'suspend',
        status: 'suspended',
        notes: 'Suspended by Developer Admin',
      });
      showToast(`${sub.shopName} suspended`, 'info');
      await loadData();
    } catch (err: any) {
      showToast(err?.message || 'Failed to suspend subscription', 'error');
    }
  };

  const handleSavePlan = async () => {
    if (!editingPlan) return;
    setSavingPlan(true);
    try {
      if (isNewPlan) {
        await createAdminPlan(editingPlan);
        showToast(`Created plan ${editingPlan.code}`, 'success');
      } else if (editingPlan.id) {
        await updateAdminPlan(editingPlan.id, editingPlan);
        showToast(`Updated plan ${editingPlan.code}`, 'success');
      }
      setEditingPlan(null);
      await loadData();
    } catch (err: any) {
      showToast(err?.message || 'Failed to save plan', 'error');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleOpenBackups = async (t: AdminTenantRecord) => {
    setBackupsTarget(t);
    try {
      const res = await fetchAdminTenantBackups(t.id);
      setTenantBackups(res.backups || []);
    } catch {
      setTenantBackups([]);
    }
  };

  const meta = SECTION_META[section];
  const isCustomerSection = ['dashboard', 'new_customers', 'trial_customers', 'active_customers'].includes(section);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
      {/* Compact Hero Header */}
      <div
        style={{
          background: 'linear-gradient(135deg, #3b1e36 0%, #532c4d 60%, #2a1426 100%)',
          borderRadius: '16px',
          padding: '1.2rem 1.45rem',
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
          boxShadow: '0 10px 26px rgba(59, 30, 54, 0.16)',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, letterSpacing: '-0.015em' }}>{meta.title}</h2>
          <p style={{ margin: '0.28rem 0 0', fontSize: '0.82rem', color: 'rgba(255,255,255,0.82)' }}>{meta.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.52rem 0.95rem',
            borderRadius: '10px',
            border: '1px solid rgba(255,255,255,0.28)',
            background: 'rgba(255,255,255,0.12)',
            color: '#ffffff',
            fontWeight: 700,
            fontSize: '0.82rem',
            cursor: 'pointer',
          }}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {/* CUSTOMER VIEWS */}
      {isCustomerSection && (
        <>
          {/* Summary KPI Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))', gap: '0.8rem' }}>
            {[
              { label: 'Total Customers', value: kpis.total, accent: '#3b1e36' },
              { label: 'Active Subscriptions', value: kpis.active, accent: '#047857' },
              { label: 'Trial Customers', value: kpis.trial, accent: '#1d4ed8' },
              { label: 'New Customers', value: kpis.newCust, accent: '#b45309' },
              { label: 'Pending Payments', value: kpis.pendingPay, accent: '#be123c' },
              { label: 'Pending Upgrades', value: kpis.upgrades, accent: '#7c3aed' },
            ].map((k) => (
              <div
                key={k.label}
                style={{
                  background: '#ffffff',
                  border: '1px solid #ebe5eb',
                  borderRadius: '13px',
                  padding: '0.9rem 1rem',
                  boxShadow: '0 2px 8px rgba(31,22,32,0.03)',
                }}
              >
                <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>{k.label}</div>
                <div style={{ fontSize: '1.55rem', fontWeight: 800, color: k.accent, marginTop: '0.2rem' }}>{k.value}</div>
              </div>
            ))}
          </div>

          {/* Search & Filters */}
          <div
            style={{
              background: '#ffffff',
              border: '1px solid #ebe5eb',
              borderRadius: '14px',
              padding: '0.9rem 1rem',
              display: 'flex',
              gap: '0.7rem',
              flexWrap: 'wrap',
              alignItems: 'center',
            }}
          >
            <div style={{ position: 'relative', flex: '1 1 240px' }}>
              <Search size={15} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search business, owner, phone, email, plan..."
                style={{
                  width: '100%',
                  height: '36px',
                  padding: '0 10px 0 32px',
                  borderRadius: '9px',
                  border: '1px solid #dcd3dc',
                  fontSize: '0.84rem',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <select
              value={planFilter}
              onChange={(e) => setPlanFilter(e.target.value)}
              style={{ height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px', fontSize: '0.83rem' }}
            >
              <option value="ALL">All Plans</option>
              <option value="STANDARD">STANDARD</option>
              <option value="PRO">PRO</option>
              <option value="PREMIUM">PREMIUM</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px', fontSize: '0.83rem' }}
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="trial">Trial</option>
              <option value="pending_payment">Pending Payment</option>
              <option value="expired">Expired</option>
              <option value="suspended">Suspended</option>
            </select>
            <select
              value={paymentFilter}
              onChange={(e) => setPaymentFilter(e.target.value)}
              style={{ height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px', fontSize: '0.83rem' }}
            >
              <option value="all">All Payment Statuses</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="trial">Trial</option>
              <option value="failed">Failed</option>
              <option value="refunded">Refunded</option>
            </select>
          </div>

          {/* Customer Table */}
          <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.83rem' }}>
              <thead>
                <tr style={{ background: '#faf8fa', borderBottom: '1.5px solid #ebe5eb', color: '#64748b', fontSize: '0.73rem', textTransform: 'uppercase' }}>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Business Name</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Owner Name</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Contact</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Email</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Selected Plan</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Payment</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Status</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Dates</th>
                  <th style={{ padding: '0.8rem 0.9rem', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={9} style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>
                      {loading ? 'Loading customer subscriptions...' : 'No customers match the current filters.'}
                    </td>
                  </tr>
                ) : (
                  filteredCustomers.map((sub) => (
                    <tr key={sub.id} style={{ borderBottom: '1px solid #f2edf2' }}>
                      <td style={{ padding: '0.8rem 0.9rem', fontWeight: 700, color: '#1e1b24' }}>
                        <div>{sub.shopName}</div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 500 }}>{sub.businessType}</div>
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>{sub.ownerName || '—'}</td>
                      <td style={{ padding: '0.8rem 0.9rem', whiteSpace: 'nowrap' }}>{sub.phone || '—'}</td>
                      <td style={{ padding: '0.8rem 0.9rem', maxWidth: '180px', overflowWrap: 'anywhere' }}>{sub.email || '—'}</td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                          <span style={badgeStyle('#f3e8ff', '#6b21a8', '#e9d5ff')}>
                            {sub.planCode}
                            {sub.planCode === 'PRO' && sub.proStoreOption ? ` (${sub.proStoreOption} Stores)` : ''}
                          </span>
                          {sub.requestedPlanCode && (
                            <span style={badgeStyle('#fef3c7', '#92400e', '#fde68a')}>
                              Upgrade Req: {sub.requestedPlanCode}
                              {sub.requestedProStoreOption ? ` (${sub.requestedProStoreOption}S)` : ''}
                            </span>
                          )}
                          {(sub.pendingAddonRequests || []).map((req) => (
                            <span key={req.id} style={badgeStyle('#fef3c7', '#92400e', '#fde68a')}>
                              Add-on Req: {req.featureName} ({fmtRupees(req.amountMinor)})
                            </span>
                          ))}
                          {(sub.addonRequests || [])
                            .filter((req) => req.status === 'approved')
                            .map((req) => (
                              <span key={req.id} style={badgeStyle('#dcfce7', '#166534', '#bbf7d0')}>
                                Add-on Paid: {req.featureName} ({fmtRupees(req.amountMinor)})
                              </span>
                            ))}
                        </div>
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>{renderPaymentBadge(sub.paymentStatus)}</td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>{renderStatusBadge(sub.status, sub.isTrialExpired)}</td>
                      <td style={{ padding: '0.8rem 0.9rem', fontSize: '0.76rem', color: '#475569', whiteSpace: 'nowrap' }}>
                        <div>{sub.billingCycle} · {sub.remainingDays}d left</div>
                        <div>{fmtDate(sub.startDate)} → {fmtDate(sub.expiryDate)}</div>
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                          <button
                            type="button"
                            onClick={() => setViewCustomer(sub)}
                            title="View Customer"
                            style={{ padding: '0.32rem 0.55rem', borderRadius: '7px', border: '1px solid #d8cad8', background: '#fff', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 600 }}
                          >
                            <Eye size={13} /> View
                          </button>
                          <button
                            type="button"
                            onClick={() => openManageModal(sub, 'activate')}
                            title="Manage / Activate"
                            style={{ padding: '0.32rem 0.55rem', borderRadius: '7px', border: '1px solid #49364a', background: '#49364a', color: '#fff', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 600 }}
                          >
                            <Sliders size={13} /> Manage
                          </button>
                          <button
                            type="button"
                            onClick={() => openManageModal(sub, 'trial')}
                            title="Start / Extend Trial"
                            style={{ padding: '0.32rem 0.55rem', borderRadius: '7px', border: '1px solid #bfdbfe', background: '#eff6ff', color: '#1d4ed8', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.75rem', fontWeight: 600 }}
                          >
                            <Clock size={13} /> Trial
                          </button>
                          {sub.status !== 'suspended' && (
                            <button
                              type="button"
                              onClick={() => handleSuspendCustomer(sub)}
                              title="Suspend"
                              style={{ padding: '0.32rem 0.5rem', borderRadius: '7px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                            >
                              <Ban size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* PLAN MANAGEMENT */}
      {section === 'plans' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={() => {
                setIsNewPlan(true);
                setEditingPlan({
                  code: '',
                  name: '',
                  description: '',
                  monthlyPriceMinor: 99900,
                  yearlyPriceMinor: 999000,
                  durationDays: 30,
                  active: true,
                  features: Object.fromEntries(PLAN_FEATURES.map((f) => [f.key, false])),
                });
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                padding: '0.55rem 1rem',
                borderRadius: '10px',
                border: 'none',
                background: '#49364a',
                color: '#fff',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: 'pointer',
              }}
            >
              <Plus size={15} /> New Plan
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '1rem' }}>
            {plans.map((p) => {
              const enabledCount = PLAN_FEATURES.filter((f) => p.features?.[f.key]).length;
              return (
                <div
                  key={p.id}
                  style={{
                    background: '#ffffff',
                    border: '1.5px solid #e7dfea',
                    borderRadius: '16px',
                    padding: '1.25rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.75rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <span style={badgeStyle('#f3e8ff', '#6b21a8', '#e9d5ff')}>{p.code}</span>
                      <h3 style={{ margin: '0.35rem 0 0', fontSize: '1.1rem', fontWeight: 800 }}>{p.name}</h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setIsNewPlan(false);
                        setEditingPlan({ ...p, features: { ...(p.features || {}) } });
                      }}
                      style={{ padding: '0.4rem 0.75rem', borderRadius: '8px', border: '1px solid #d8cad8', background: '#fff', cursor: 'pointer', fontWeight: 700, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    >
                      <Edit3 size={13} /> Configure
                    </button>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.82rem', color: '#64748b' }}>{p.description}</p>
                  <div style={{ display: 'flex', gap: '1rem', fontSize: '0.9rem', fontWeight: 700, flexWrap: 'wrap' }}>
                    <span>
                      {p.code === 'PRO' ? '3 Stores: ' : ''}
                      {fmtRupees(p.monthlyPriceMinor)} / mo
                    </span>
                    <span style={{ color: '#64748b' }}>·</span>
                    <span>{fmtRupees(p.yearlyPriceMinor)} / yr</span>
                  </div>
                  {p.code === 'PRO' && (
                    <div style={{ display: 'flex', gap: '1rem', fontSize: '0.84rem', fontWeight: 700, color: '#6b21a8', flexWrap: 'wrap' }}>
                      <span>
                        5 Stores: {fmtRupees(getPlanPriceMinor(p, 'monthly', 5))} / mo
                      </span>
                      <span style={{ color: '#cbd5e1' }}>·</span>
                      <span>{fmtRupees(getPlanPriceMinor(p, 'yearly', 5))} / yr</span>
                    </div>
                  )}
                  <div style={{ fontSize: '0.78rem', color: '#475569' }}>
                    Default cycle: {p.durationDays} days · Features unlocked: <strong>{enabledCount}/{PLAN_FEATURES.length}</strong> · Status: {p.active ? 'Active' : 'Inactive'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* SUBSCRIPTION HISTORY */}
      {section === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '14px', padding: '0.9rem 1rem', display: 'flex', gap: '0.7rem', flexWrap: 'wrap' }}>
            <input
              type="text"
              value={histSearch}
              onChange={(e) => setHistSearch(e.target.value)}
              placeholder="Search shop, payment ref, notes..."
              style={{ flex: '1 1 240px', height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 12px', fontSize: '0.84rem' }}
            />
            <select value={histAction} onChange={(e) => setHistAction(e.target.value)} style={{ height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px', fontSize: '0.83rem' }}>
              <option value="all">All Actions</option>
              <option value="payment_verified">Payment Verified (Razorpay)</option>
              <option value="activated">Activated</option>
              <option value="trial_started">Trial Started</option>
              <option value="trial_updated">Trial Updated</option>
              <option value="renewal_requested">Renewal Requested</option>
              <option value="upgrade_requested">Upgrade Requested</option>
              <option value="addon_purchase_requested">Add-on Purchase Requested</option>
              <option value="addon_purchase_approved">Add-on Purchase Approved</option>
              <option value="addon_purchase_rejected">Add-on Purchase Rejected</option>
              <option value="modules_customized">Modules Customized</option>
              <option value="refund_recorded">Refund Recorded</option>
              <option value="suspended">Suspended</option>
            </select>
            <select value={histPayStatus} onChange={(e) => setHistPayStatus(e.target.value)} style={{ height: '36px', borderRadius: '9px', border: '1px solid #dcd3dc', padding: '0 10px', fontSize: '0.83rem' }}>
              <option value="all">All Payment Statuses</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="trial">Trial</option>
              <option value="failed">Failed</option>
              <option value="rejected">Rejected</option>
              <option value="refunded">Refunded</option>
            </select>
          </div>
          <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
              <thead>
                <tr style={{ background: '#faf8fa', borderBottom: '1.5px solid #ebe5eb', color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase' }}>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Date</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Business</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Action</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Plan / Cycle</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Amount</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Payment</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>Ref / Notes</th>
                  <th style={{ padding: '0.75rem 0.9rem' }}>By</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: '2rem', textAlign: 'center', color: '#64748b' }}>
                      No subscription history records found.
                    </td>
                  </tr>
                ) : (
                  filteredHistory.map((h) => (
                    <tr key={h.id} style={{ borderBottom: '1px solid #f2edf2' }}>
                      <td style={{ padding: '0.75rem 0.9rem', whiteSpace: 'nowrap' }}>{fmtDate(h.createdAt)}</td>
                      <td style={{ padding: '0.75rem 0.9rem', fontWeight: 700 }}>{h.shopName || h.tenantId}</td>
                      <td style={{ padding: '0.75rem 0.9rem' }}>
                        <div>{h.action}</div>
                        {h.featureLabel && (
                          <div style={{ marginTop: '3px' }}>
                            <span style={badgeStyle('#f3e8ff', '#6b21a8', '#e9d5ff')}>{h.featureLabel}</span>
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '0.75rem 0.9rem' }}>{h.planCode || '—'} {h.billingCycle ? `(${h.billingCycle})` : ''}</td>
                      <td style={{ padding: '0.75rem 0.9rem', fontWeight: 700 }}>{fmtRupees(h.amountMinor)}</td>
                      <td style={{ padding: '0.75rem 0.9rem' }}>{renderPaymentBadge(h.paymentStatus)}</td>
                      <td style={{ padding: '0.75rem 0.9rem', maxWidth: '220px', overflowWrap: 'anywhere' }}>
                        {h.paymentRef ? <strong>{h.paymentRef} · </strong> : null}
                        {h.notes || '—'}
                      </td>
                      <td style={{ padding: '0.75rem 0.9rem' }}>{h.performedByName || 'System'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TENANT DATABASES (NEON CONTROL PLANE) */}
      {section === 'databases' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
            <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '13px', padding: '0.95rem 1.1rem' }}>
              <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Neon API Provisioning</div>
              <div style={{ marginTop: '0.3rem', fontWeight: 800, fontSize: '1.05rem', color: neonConfigured ? '#047857' : '#b45309' }}>
                {neonConfigured ? `Configured (${provisionMode} mode)` : 'Not Configured (Shared Fallback)'}
              </div>
            </div>
            <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '13px', padding: '0.95rem 1.1rem' }}>
              <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Active Tenant Pools</div>
              <div style={{ marginTop: '0.3rem', fontWeight: 800, fontSize: '1.35rem', color: '#3b1e36' }}>{activePools.length}</div>
            </div>
            <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '13px', padding: '0.95rem 1.1rem' }}>
              <div style={{ fontSize: '0.73rem', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Managed Tenants</div>
              <div style={{ marginTop: '0.3rem', fontWeight: 800, fontSize: '1.35rem', color: '#3b1e36' }}>{tenants.length}</div>
            </div>
          </div>

          <div style={{ background: '#ffffff', border: '1px solid #ebe5eb', borderRadius: '15px', overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.82rem' }}>
              <thead>
                <tr style={{ background: '#faf8fa', borderBottom: '1.5px solid #ebe5eb', color: '#64748b', fontSize: '0.72rem', textTransform: 'uppercase' }}>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Business</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Plan / Sub</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Provisioning</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Database Name</th>
                  <th style={{ padding: '0.8rem 0.9rem' }}>Host</th>
                  <th style={{ padding: '0.8rem 0.9rem', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {tenants.map((t) => {
                  const sName = t.shopName ?? t.shop_name ?? t.id;
                  const pStatus = t.provisioningStatus ?? t.provisioning_status ?? 'legacy_shared';
                  const dbName = t.databaseName ?? t.database_name ?? 'shared_master';
                  const dbHost = t.databaseHost ?? t.database_host ?? 'master-pooler';
                  const pErr = t.provisioningError ?? t.provisioning_error;
                  const busy = dbActionBusy === t.id;
                  return (
                    <tr key={t.id} style={{ borderBottom: '1px solid #f2edf2' }}>
                      <td style={{ padding: '0.8rem 0.9rem', fontWeight: 700 }}>
                        <div>{sName}</div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 500 }}>{t.id}</div>
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>
                        {t.subscriptionPlan ?? t.subscription_plan ?? 'STANDARD'} · {t.subscriptionStatus ?? t.subscription_status ?? 'active'}
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem' }}>
                        <span style={badgeStyle(pStatus === 'active' ? '#ecfdf5' : pStatus === 'failed' ? '#fef2f2' : '#f1f5f9', pStatus === 'active' ? '#047857' : pStatus === 'failed' ? '#b91c1c' : '#475569')}>
                          {pStatus}
                        </span>
                        {pErr && <div style={{ fontSize: '0.71rem', color: '#b91c1c', marginTop: '3px', maxWidth: '220px' }}>{pErr}</div>}
                      </td>
                      <td style={{ padding: '0.8rem 0.9rem', fontFamily: 'monospace', fontSize: '0.78rem' }}>{dbName}</td>
                      <td style={{ padding: '0.8rem 0.9rem', fontFamily: 'monospace', fontSize: '0.76rem', color: '#64748b' }}>{dbHost}</td>
                      <td style={{ padding: '0.8rem 0.9rem', textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: '0.35rem' }}>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setDbActionBusy(t.id);
                              try {
                                const res = await provisionAdminTenant(t.id, pStatus === 'failed');
                                showToast(`Provisioning status: ${res.provisioning?.provisioningStatus}`, res.success ? 'success' : 'error');
                                await loadData();
                              } catch (err: any) {
                                showToast(err?.message || 'Provisioning failed', 'error');
                              } finally {
                                setDbActionBusy(null);
                              }
                            }}
                            style={{ padding: '0.32rem 0.58rem', borderRadius: '7px', border: '1px solid #49364a', background: '#49364a', color: '#fff', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          >
                            <Play size={12} /> {pStatus === 'failed' ? 'Retry' : 'Provision'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              setDbActionBusy(t.id);
                              try {
                                const res = await migrateAdminTenant(t.id);
                                showToast(`Migrated ${res.databaseName} (${res.appliedMigrations.length} new)`, 'success');
                              } catch (err: any) {
                                showToast(err?.message || 'Migration failed', 'error');
                              } finally {
                                setDbActionBusy(null);
                              }
                            }}
                            style={{ padding: '0.32rem 0.58rem', borderRadius: '7px', border: '1px solid #d8cad8', background: '#fff', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          >
                            <Database size={12} /> Migrate
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleOpenBackups(t)}
                            style={{ padding: '0.32rem 0.58rem', borderRadius: '7px', border: '1px solid #d8cad8', background: '#fff', cursor: 'pointer', fontSize: '0.75rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                          >
                            <HardDrive size={12} /> Backups
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              if (!window.confirm(`Delete isolated Neon database for ${sName}?`)) return;
                              setDbActionBusy(t.id);
                              try {
                                await deleteAdminTenantDatabase(t.id, false);
                                showToast(`Database detached/deleted for ${sName}`, 'info');
                                await loadData();
                              } catch (err: any) {
                                showToast(err?.message || 'Delete failed', 'error');
                              } finally {
                                setDbActionBusy(null);
                              }
                            }}
                            style={{ padding: '0.32rem 0.5rem', borderRadius: '7px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', cursor: 'pointer', display: 'inline-flex', alignItems: 'center' }}
                            title="Delete Offboarded DB"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW CUSTOMER MODAL (3-Section Solid #ffffff .modal-card) */}
      {viewCustomer && (
        <div className="modal-backdrop" onClick={() => setViewCustomer(null)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '760px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
          >
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800 }}>{viewCustomer.shopName}</h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Tenant ID: {viewCustomer.tenantId}</div>
              </div>
              <button type="button" onClick={() => setViewCustomer(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '4px' }}>
                <X size={18} />
              </button>
            </div>
            <div style={{ padding: '1.25rem 1.4rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.85rem' }}>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem', background: '#f8fafc' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.4rem' }}>Owner & Contact</div>
                  <div style={{ fontWeight: 700 }}>{viewCustomer.ownerName || '—'}</div>
                  <div style={{ fontSize: '0.82rem', color: '#475569', marginTop: '2px' }}>{viewCustomer.phone || '—'}</div>
                  <div style={{ fontSize: '0.82rem', color: '#475569', overflowWrap: 'anywhere', marginTop: '2px' }}>{viewCustomer.email || '—'}</div>
                </div>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem', background: '#f8fafc' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.4rem' }}>Subscription Period</div>
                  <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
                    {renderStatusBadge(viewCustomer.status, viewCustomer.isTrialExpired)}
                    {renderPaymentBadge(viewCustomer.paymentStatus)}
                  </div>
                  <div style={{ fontSize: '0.82rem' }}>Plan: <strong>{viewCustomer.planCode}</strong> ({viewCustomer.billingCycle})</div>
                  <div style={{ fontSize: '0.8rem', color: '#475569' }}>{fmtDate(viewCustomer.startDate)} → {fmtDate(viewCustomer.expiryDate)} ({viewCustomer.remainingDays}d left)</div>
                </div>
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.9rem', background: '#f8fafc' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.4rem' }}>Business Metrics</div>
                  <div style={{ fontSize: '0.82rem' }}>Type: <strong>{viewCustomer.businessType}</strong></div>
                  <div style={{ fontSize: '0.82rem' }}>GSTIN: <strong>{viewCustomer.gstin || 'Unregistered'}</strong></div>
                  <div style={{ fontSize: '0.82rem' }}>Branches: <strong>{viewCustomer.branchCount ?? 1}</strong> · Users: <strong>{viewCustomer.userCount ?? 1}</strong></div>
                </div>
              </div>

              {viewCustomer.addonRequests && viewCustomer.addonRequests.length > 0 && (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.95rem', background: '#f8fafc' }}>
                  <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '0.55rem' }}>
                    Purchased Add-ons &amp; Requests ({viewCustomer.addonRequests.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    {viewCustomer.addonRequests.map((req) => (
                      <div
                        key={req.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '0.5rem',
                          padding: '0.5rem 0.7rem',
                          borderRadius: '8px',
                          background: '#ffffff',
                          border: '1px solid #e2e8f0',
                          fontSize: '0.8rem',
                        }}
                      >
                        <div>
                          <strong>{req.featureName}</strong> ({req.billingCycle}) — <strong>{fmtRupees(req.amountMinor)}</strong>
                          {req.paymentRef ? <span style={{ color: '#64748b' }}> · Ref: <code>{req.paymentRef}</code></span> : null}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ fontSize: '0.72rem', color: '#64748b' }}>{fmtDate(req.reviewedAt || req.createdAt)}</span>
                          {renderPaymentBadge(req.status === 'approved' ? 'paid' : req.status)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.95rem' }}>
                <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '0.55rem' }}>
                  Effective Feature Access ({viewCustomer.unlockedCount}/{viewCustomer.totalFeaturesCount} unlocked)
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  {PLAN_FEATURES.map((f) => {
                    const on = Boolean(viewCustomer.effectiveFeatures?.[f.key]);
                    return (
                      <span key={f.key} style={badgeStyle(on ? '#ecfdf5' : '#f1f5f9', on ? '#047857' : '#64748b', on ? '#a7f3d0' : '#e2e8f0')}>
                        {on ? <CheckCircle2 size={12} /> : null}
                        {f.name}
                      </span>
                    );
                  })}
                </div>
              </div>
            </div>
            <div style={{ padding: '0.95rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" onClick={() => setViewCustomer(null)} style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = viewCustomer;
                  setViewCustomer(null);
                  openManageModal(target, 'activate');
                }}
                style={{ padding: '0.5rem 1.1rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                Manage Subscription
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MANAGE SUBSCRIPTION / TRIAL / PAYMENT MODAL */}
      {manageCustomer && (
        <div className="modal-backdrop" onClick={() => setManageCustomer(null)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '640px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
          >
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800 }}>Manage Subscription · {manageCustomer.shopName}</h3>
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>Current: {manageCustomer.planCode} ({manageCustomer.status} / {manageCustomer.paymentStatus})</div>
              </div>
              <button type="button" onClick={() => setManageCustomer(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '1.2rem 1.4rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                {[
                  { id: 'activate', label: 'Paid Plan & Activation' },
                  { id: 'trial', label: 'Trial Subscription' },
                  { id: 'payment', label: 'Payment Status' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setManageMode(tab.id as any);
                      if (tab.id === 'trial') {
                        setMPaymentStatus('trial');
                        setMAmountRupees('0');
                        if (manageCustomer.status !== 'trial' || manageCustomer.isTrialExpired) {
                          setMStartDate(toDateTimeInput());
                          setMExpiryDate(toDateTimeInput(new Date(Date.now() + 7 * 86_400_000).toISOString()));
                        }
                      } else if (tab.id === 'activate') {
                        setMPaymentStatus('paid');
                        const mp = plans.find((p) => p.code === mPlanCode);
                        const minor = getPlanPriceMinor(mp, mBillingCycle, mPlanCode === 'PRO' ? mProStores : undefined);
                        setMAmountRupees(String(Math.round(minor / 100)));
                        if (manageCustomer.status !== 'active') {
                          setMStartDate(toDateTimeInput());
                          const days = mBillingCycle === 'yearly' ? 365 : 30;
                          setMExpiryDate(toDateTimeInput(new Date(Date.now() + days * 86_400_000).toISOString()));
                        }
                      }
                    }}
                    style={{
                      padding: '0.45rem 0.85rem',
                      borderRadius: '9px',
                      border: manageMode === tab.id ? '1.5px solid #49364a' : '1px solid #d8cad8',
                      background: manageMode === tab.id ? '#49364a' : '#fff',
                      color: manageMode === tab.id ? '#fff' : '#334155',
                      fontWeight: 700,
                      fontSize: '0.8rem',
                      cursor: 'pointer',
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Subscription Plan</label>
                  <select value={mPlanCode} onChange={(e) => setMPlanCode(e.target.value)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}>
                    {plans.map((p) => (
                      <option key={p.id} value={p.code}>{p.name} ({p.code})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Billing Duration</label>
                  <select value={mBillingCycle} onChange={(e) => setMBillingCycle(e.target.value as BillingCycle)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}>
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                    <option value="custom">Custom</option>
                  </select>
                </div>
              </div>

                  {mPlanCode === 'PRO' && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>PRO Store Option</label>
                  <select
                    value={mProStores}
                    onChange={(e) => {
                      const nextStores = Number(e.target.value);
                      setMProStores(nextStores);
                      const mp = plans.find((p) => p.code === mPlanCode);
                      if (mp && mPaymentStatus !== 'trial') {
                        setMAmountRupees(String(Math.round(getPlanPriceMinor(mp, mBillingCycle, nextStores) / 100)));
                      }
                    }}
                    style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                  >
                    {(() => {
                      const mp = plans.find((p) => p.code === 'PRO');
                      const threeR = Math.round(getPlanPriceMinor(mp, mBillingCycle === 'yearly' ? 'yearly' : 'monthly', 3) / 100);
                      const fiveR = Math.round(getPlanPriceMinor(mp, mBillingCycle === 'yearly' ? 'yearly' : 'monthly', 5) / 100);
                      return (
                        <>
                          <option value={3}>3 Stores (₹{threeR.toLocaleString('en-IN')})</option>
                          <option value={5}>5 Stores (₹{fiveR.toLocaleString('en-IN')})</option>
                        </>
                      );
                    })()}
                  </select>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Start Date &amp; Time</label>
                  <input type="datetime-local" value={mStartDate} onChange={(e) => setMStartDate(e.target.value)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Expiry Date &amp; Time</label>
                  <input type="datetime-local" value={mExpiryDate} onChange={(e) => setMExpiryDate(e.target.value)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Status</label>
                  <select
                    value={mPaymentStatus}
                    onChange={(e) => {
                      const nextPay = e.target.value as PaymentStatus;
                      setMPaymentStatus(nextPay);
                      if (nextPay === 'trial') {
                        setManageMode('trial');
                        setMAmountRupees('0');
                      } else if (nextPay === 'paid') {
                        setManageMode('activate');
                        if (!mAmountRupees || Number(mAmountRupees) === 0) {
                          const mp = plans.find((p) => p.code === mPlanCode);
                          const minor = getPlanPriceMinor(mp, mBillingCycle, mPlanCode === 'PRO' ? mProStores : undefined);
                          setMAmountRupees(String(Math.round(minor / 100)));
                        }
                      }
                    }}
                    style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px' }}
                  >
                    <option value="paid">Paid (Activates & Unlocks Features)</option>
                    <option value="pending">Pending</option>
                    <option value="trial">Trial</option>
                    <option value="failed">Failed</option>
                    <option value="refunded">Refunded</option>
                    <option value="waived">Waived</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Amount (₹)</label>
                  <input type="number" min="0" value={mAmountRupees} onChange={(e) => setMAmountRupees(e.target.value)} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Payment Ref / TXN ID</label>
                <input type="text" value={mPaymentRef} onChange={(e) => setMPaymentRef(e.target.value)} placeholder="UPI / NEFT / Razorpay Ref" style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Notes</label>
                <textarea rows={2} value={mNotes} onChange={(e) => setMNotes(e.target.value)} placeholder="Internal verification notes..." style={{ width: '100%', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0.55rem 0.75rem', boxSizing: 'border-box' }} />
              </div>

              <div
                style={{
                  borderRadius: '10px',
                  padding: '0.75rem 0.9rem',
                  background: mPaymentStatus === 'paid' ? '#ecfdf5' : '#fffbeb',
                  border: mPaymentStatus === 'paid' ? '1px solid #a7f3d0' : '1px solid #fde68a',
                  fontSize: '0.8rem',
                  color: mPaymentStatus === 'paid' ? '#065f46' : '#92400e',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                }}
              >
                {mPaymentStatus === 'paid' ? <ShieldCheck size={16} /> : <AlertTriangle size={16} />}
                <span>
                  {mPaymentStatus === 'paid'
                    ? `Saving with Payment Status = Paid will activate ${mPlanCode}, unlock all plan features, and provision an isolated Neon DB in the background.`
                    : mPaymentStatus === 'trial'
                      ? `Saving with Payment Status = Trial activates or updates the ${mPlanCode} trial period without marking the account as Paid.`
                      : `Saving with Payment Status = ${mPaymentStatus} records the plan assignment without unlocking paid features.`}
                </span>
              </div>
              {manageError && (
                <div
                  style={{
                    borderRadius: '10px',
                    padding: '0.68rem 0.9rem',
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#991b1b',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                  }}
                >
                  {manageError}
                </div>
              )}
            </div>

            <div style={{ padding: '0.95rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" onClick={() => setManageCustomer(null)} style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>
                Cancel
              </button>
              <button type="button" disabled={savingManage} onClick={handleSaveManage} style={{ padding: '0.5rem 1.15rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                {savingManage ? 'Saving...' : 'Save Subscription'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CONFIGURE PLAN MODAL */}
      {editingPlan && (
        <div className="modal-backdrop" onClick={() => setEditingPlan(null)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '640px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
          >
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800 }}>{isNewPlan ? 'Create Plan' : `Configure ${editingPlan.code}`}</h3>
              <button type="button" onClick={() => setEditingPlan(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '1.2rem 1.4rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Code</label>
                  <input type="text" disabled={!isNewPlan} value={editingPlan.code || ''} onChange={(e) => setEditingPlan({ ...editingPlan, code: e.target.value.toUpperCase() })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Plan Name</label>
                  <input type="text" value={editingPlan.name || ''} onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.8rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>
                    {editingPlan.code === 'PRO' ? '3 Stores Monthly (₹)' : 'Monthly (₹)'}
                  </label>
                  <input type="number" value={Math.round(Number(editingPlan.monthlyPriceMinor || 0) / 100)} onChange={(e) => setEditingPlan({ ...editingPlan, monthlyPriceMinor: Math.round((parseFloat(e.target.value) || 0) * 100) })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>
                    {editingPlan.code === 'PRO' ? '3 Stores Yearly (₹)' : 'Yearly (₹)'}
                  </label>
                  <input type="number" value={Math.round(Number(editingPlan.yearlyPriceMinor || 0) / 100)} onChange={(e) => setEditingPlan({ ...editingPlan, yearlyPriceMinor: Math.round((parseFloat(e.target.value) || 0) * 100) })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Duration (days)</label>
                  <input type="number" value={editingPlan.durationDays ?? 30} onChange={(e) => setEditingPlan({ ...editingPlan, durationDays: Number(e.target.value) || 30 })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
                </div>
              </div>
              {editingPlan.code === 'PRO' && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.8rem', padding: '0.75rem', borderRadius: '10px', background: '#faf5ff', border: '1px solid #e9d5ff' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#49364a', marginBottom: '4px' }}>
                      5 Stores Monthly (₹)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={Math.round(Number(editingPlan.proFiveMonthlyPriceMinor ?? getPlanPriceMinor(editingPlan, 'monthly', 5)) / 100)}
                      onChange={(e) =>
                        setEditingPlan({
                          ...editingPlan,
                          proFiveMonthlyPriceMinor: Math.round((parseFloat(e.target.value) || 0) * 100),
                        })
                      }
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #d8b4fe', padding: '0 10px', boxSizing: 'border-box', background: '#ffffff' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, color: '#49364a', marginBottom: '4px' }}>
                      5 Stores Yearly (₹)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={Math.round(Number(editingPlan.proFiveYearlyPriceMinor ?? getPlanPriceMinor(editingPlan, 'yearly', 5)) / 100)}
                      onChange={(e) =>
                        setEditingPlan({
                          ...editingPlan,
                          proFiveYearlyPriceMinor: Math.round((parseFloat(e.target.value) || 0) * 100),
                        })
                      }
                      style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #d8b4fe', padding: '0 10px', boxSizing: 'border-box', background: '#ffffff' }}
                    />
                  </div>
                </div>
              )}
              <div>
                <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: 700, marginBottom: '4px' }}>Description</label>
                <input type="text" value={editingPlan.description || ''} onChange={(e) => setEditingPlan({ ...editingPlan, description: e.target.value })} style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', boxSizing: 'border-box' }} />
              </div>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', fontWeight: 600 }}>
                <input type="checkbox" checked={editingPlan.active !== false} onChange={(e) => setEditingPlan({ ...editingPlan, active: e.target.checked })} />
                Plan Active for Onboarding
              </label>
              <div>
                <div style={{ fontSize: '0.76rem', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '0.45rem' }}>Included Features</div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.45rem' }}>
                  {PLAN_FEATURES.map((f) => {
                    const checked = Boolean(editingPlan.features?.[f.key]);
                    return (
                      <label key={f.key} style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '0.8rem', padding: '0.45rem 0.6rem', borderRadius: '8px', border: '1px solid #e2e8f0', background: checked ? '#faf5ff' : '#fff', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setEditingPlan({
                              ...editingPlan,
                              features: { ...(editingPlan.features || {}), [f.key]: e.target.checked },
                            })
                          }
                        />
                        <span>{f.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            <div style={{ padding: '0.95rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', flexShrink: 0, background: '#f8fafc' }}>
              <button type="button" onClick={() => setEditingPlan(null)} style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
              <button type="button" disabled={savingPlan} onClick={handleSavePlan} style={{ padding: '0.5rem 1.15rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}>
                {savingPlan ? 'Saving...' : 'Save Plan'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TENANT BACKUPS MODAL */}
      {backupsTarget && (
        <div className="modal-backdrop" onClick={() => setBackupsTarget(null)}>
          <div
            className="modal-card"
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '600px', maxHeight: '85vh', display: 'flex', flexDirection: 'column' }}
          >
            <div style={{ padding: '1.1rem 1.4rem', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <h3 style={{ margin: 0, fontSize: '1.08rem', fontWeight: 800 }}>Backups · {backupsTarget.shopName ?? backupsTarget.shop_name ?? backupsTarget.id}</h3>
              <button type="button" onClick={() => setBackupsTarget(null)} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={18} /></button>
            </div>
            <div style={{ padding: '1.1rem 1.4rem', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {tenantBackups.length === 0 ? (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>No backup snapshots recorded for this tenant yet.</div>
              ) : (
                tenantBackups.map((b) => (
                  <div key={b.id} style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.75rem 0.9rem', fontSize: '0.82rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                      <span>{b.databaseName ?? b.database_name}</span>
                      <span>{b.status}</span>
                    </div>
                    <div style={{ color: '#64748b', marginTop: '2px' }}>
                      {fmtDate(b.createdAt ?? b.created_at)} · {b.tableCount ?? b.table_count} tables · {b.totalRows ?? b.total_rows} rows
                    </div>
                  </div>
                ))
              )}
            </div>
            <div style={{ padding: '0.9rem 1.4rem', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', flexShrink: 0, background: '#f8fafc' }}>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await backupAdminTenant(backupsTarget.id);
                    const res = await fetchAdminTenantBackups(backupsTarget.id);
                    setTenantBackups(res.backups || []);
                    showToast('Backup snapshot created', 'success');
                  } catch (err: any) {
                    showToast(err?.message || 'Backup failed', 'error');
                  }
                }}
                style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: 'none', background: '#49364a', color: '#fff', fontWeight: 700, cursor: 'pointer' }}
              >
                Take Snapshot Now
              </button>
              <button type="button" onClick={() => setBackupsTarget(null)} style={{ padding: '0.5rem 1rem', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', fontWeight: 600, cursor: 'pointer' }}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
