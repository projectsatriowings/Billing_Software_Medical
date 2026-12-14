import React, { useState, useEffect, useCallback, useRef } from 'react';
import { BUSINESS_TYPES_META } from './businessTypes';
import { STATES } from '../../../shared/states';
import { DEFAULT_PLANS, getPlanPriceMinor, type CustomerSubscriptionView } from '../../../shared/plans';
import { api, setToken, fetchPublicSubscriptionPlans, type User, type Shop } from '../api';
import { RazorpayCheckout } from './payment/RazorpayCheckout';
import {
  Store,
  User as UserIcon,
  Lock,
  Eye,
  EyeOff,
  Crown,
  Sparkles,
  ShieldCheck,
  CreditCard,
  ChevronDown,
  ChevronUp,
  ArrowLeft,
  ArrowRight,
  Check,
} from 'lucide-react';
import './auth/registerWizard.css';

interface RegisterWizardProps {
  initialBusinessType?: string;
  onSuccess: (data: { token: string; user: User; shop: Shop; subscription?: CustomerSubscriptionView | null }) => void;
  onBackToHome: () => void;
  onNavigateLogin: () => void;
}

interface PlanCardMeta {
  code: 'STANDARD' | 'PRO' | 'PREMIUM';
  name: string;
  monthlyRupees: number;
  yearlyRupees: number;
  proFiveMonthlyRupees?: number;
  proFiveYearlyRupees?: number;
  summary: string;
}

const FALLBACK_PLAN_CARDS: PlanCardMeta[] = [
  {
    code: 'STANDARD',
    name: 'Standard',
    monthlyRupees: Math.round((DEFAULT_PLANS[0]?.monthlyPriceMinor ?? 99900) / 100),
    yearlyRupees: Math.round((DEFAULT_PLANS[0]?.yearlyPriceMinor ?? 999000) / 100),
    summary: '1 Branch · 3 Counters',
  },
  {
    code: 'PRO',
    name: 'Pro',
    monthlyRupees: Math.round((DEFAULT_PLANS[1]?.monthlyPriceMinor ?? 249900) / 100),
    yearlyRupees: Math.round((DEFAULT_PLANS[1]?.yearlyPriceMinor ?? 2499000) / 100),
    proFiveMonthlyRupees: Math.round((DEFAULT_PLANS[1]?.proFiveMonthlyPriceMinor ?? 349900) / 100),
    proFiveYearlyRupees: Math.round((DEFAULT_PLANS[1]?.proFiveYearlyPriceMinor ?? 3499000) / 100),
    summary: '3 Branches · Full POS & Stock',
  },
  {
    code: 'PREMIUM',
    name: 'Premium',
    monthlyRupees: Math.round((DEFAULT_PLANS[2]?.monthlyPriceMinor ?? 499900) / 100),
    yearlyRupees: Math.round((DEFAULT_PLANS[2]?.yearlyPriceMinor ?? 4999000) / 100),
    summary: 'Unlimited · B2B & Analytics',
  },
];

export const RegisterWizard: React.FC<RegisterWizardProps> = ({
  initialBusinessType = 'retail',
  onSuccess,
  onBackToHome,
  onNavigateLogin,
}) => {
  // Step 1 = Account (& Plan Selection when trial unchecked); Step 2 = Plan Payment (when paid setup)
  const [step, setStep] = useState<1 | 2>(1);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Core 5 fields matching Image 1 & 2
  const [businessName, setBusinessName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Default 7-Day Free Trial CHECKED (matches Image 2 on load; unchecking opens Plan selector like Image 1)
  const [startTrial, setStartTrial] = useState<boolean>(true);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [selectedPlan, setSelectedPlan] = useState<'STANDARD' | 'PRO' | 'PREMIUM'>('PRO');
  const [proStoreOption, setProStoreOption] = useState<3 | 5>(3);
  const [planCards, setPlanCards] = useState<PlanCardMeta[]>(FALLBACK_PLAN_CARDS);

  // Collapsible optional details
  const [showOptional, setShowOptional] = useState(false);
  const [selectedType, setSelectedType] = useState<string>(initialBusinessType || 'retail');
  const [stateCode, setStateCode] = useState('33');
  const [gstin, setGstin] = useState('');
  const [businessAddress, setBusinessAddress] = useState('');

  // Step 2 (Paid Setup): Live plan pricing state
  const [plansLoading, setPlansLoading] = useState(true);
  const [plansLoadError, setPlansLoadError] = useState(false);
  const registeredAuthRef = useRef<{
    token: string;
    user: User;
    shop: Shop;
    subscription?: CustomerSubscriptionView | null;
  } | null>(null);

  const loadPublicPlans = useCallback(() => {
    setPlansLoading(true);
    setPlansLoadError(false);
    return fetchPublicSubscriptionPlans()
      .then((res) => {
        if (!Array.isArray(res?.plans) || res.plans.length === 0) {
          setPlansLoadError(true);
          return;
        }
        setPlanCards((prev) =>
          prev.map((fallback) => {
            const live = res.plans.find((p) => String(p.code).toUpperCase() === fallback.code);
            if (!live) return fallback;
            return {
              ...fallback,
              name: live.name || fallback.name,
              monthlyRupees: Math.round((live.monthlyPriceMinor || fallback.monthlyRupees * 100) / 100),
              yearlyRupees: Math.round((live.yearlyPriceMinor || fallback.yearlyRupees * 100) / 100),
              proFiveMonthlyRupees: live.proFiveMonthlyPriceMinor != null
                ? Math.round(Number(live.proFiveMonthlyPriceMinor) / 100)
                : fallback.proFiveMonthlyRupees,
              proFiveYearlyRupees: live.proFiveYearlyPriceMinor != null
                ? Math.round(Number(live.proFiveYearlyPriceMinor) / 100)
                : fallback.proFiveYearlyRupees,
            };
          }),
        );
      })
      .catch(() => {
        setPlansLoadError(true);
      })
      .finally(() => {
        setPlansLoading(false);
      });
  }, []);

  useEffect(() => {
    void loadPublicPlans();
  }, [loadPublicPlans]);

  const getCardPriceRupees = (plan: PlanCardMeta, storesOverride?: 3 | 5) =>
    Math.round(
      getPlanPriceMinor(
        {
          code: plan.code,
          monthlyPriceMinor: plan.monthlyRupees * 100,
          yearlyPriceMinor: plan.yearlyRupees * 100,
          proFiveMonthlyPriceMinor: plan.proFiveMonthlyRupees != null ? plan.proFiveMonthlyRupees * 100 : null,
          proFiveYearlyPriceMinor: plan.proFiveYearlyRupees != null ? plan.proFiveYearlyRupees * 100 : null,
        },
        billingCycle,
        plan.code === 'PRO' ? (storesOverride ?? proStoreOption) : undefined,
      ) / 100,
    );

  const selectedPlanMeta = planCards.find((p) => p.code === selectedPlan) || planCards[0];
  const activePlanPrice = getCardPriceRupees(selectedPlanMeta);

  const validateStep1 = (): boolean => {
    setError('');
    if (!businessName.trim()) {
      setError('Business / Shop Name is required.');
      return false;
    }
    if (!ownerName.trim()) {
      setError('Your Name is required.');
      return false;
    }
    const phoneDigits = ownerPhone.replace(/\D/g, '');
    if (!phoneDigits || phoneDigits.length < 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return false;
    }
    if (!ownerEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail.trim())) {
      setError('Please enter a valid Email (Login ID).');
      return false;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return false;
    }
    if (gstin.trim() && gstin.trim().length !== 15) {
      setError('GSTIN must be 15 characters if entered.');
      return false;
    }
    return true;
  };

  const registerPendingAccount = async () => {
    if (registeredAuthRef.current) {
      return registeredAuthRef.current;
    }
    const payload: Record<string, any> = {
      name: businessName.trim(),
      businessType: selectedType || 'retail',
      ownerName: ownerName.trim(),
      email: ownerEmail.trim().toLowerCase(),
      password,
      phone: ownerPhone.trim(),
      address: businessAddress.trim() || undefined,
      stateCode: stateCode || '33',
      gstin: gstin.trim() ? gstin.trim().toUpperCase() : undefined,
      planCode: startTrial ? 'STANDARD' : selectedPlan,
      proStoreOption: !startTrial && selectedPlan === 'PRO' ? proStoreOption : undefined,
      billingCycle: startTrial ? 'monthly' : billingCycle,
      startTrial,
    };

    const res = await api<{
      token: string;
      user: User;
      shop: Shop;
      subscription?: CustomerSubscriptionView | null;
    }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    setToken(res.token);
    try {
      localStorage.setItem('user', JSON.stringify(res.user));
      localStorage.setItem('shop', JSON.stringify(res.shop));
      sessionStorage.setItem('user', JSON.stringify(res.user));
      sessionStorage.setItem('shop', JSON.stringify(res.shop));
    } catch {}
    registeredAuthRef.current = res;
    return res;
  };

  const ensureRegisteredForPaidCheckout = async () => {
    setError('');
    await registerPendingAccount();
    return {
      planCode: selectedPlan,
      proStoreOption: selectedPlan === 'PRO' ? proStoreOption : undefined,
      billingCycle: billingCycle === 'yearly' ? ('yearly' as const) : ('monthly' as const),
    };
  };

  const submitRegistration = async () => {
    setIsSubmitting(true);
    setError('');
    try {
      const res = await registerPendingAccount();
      onSuccess(res);
    } catch (err: any) {
      setError(err?.message || 'Registration failed. Please check your details.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handlePrimaryAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateStep1()) return;
    if (startTrial) {
      await submitRegistration();
    } else {
      setStep(2);
    }
  };

  return (
    <div className="plum-reg-page">
      {/* Top Navbar */}
      <header className="plum-reg-topbar">
        <div className="plum-reg-topbar-inner">
          <div
            onClick={onBackToHome}
            style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', cursor: 'pointer' }}
          >
            <span
              style={{
                height: 46,
                padding: '4px 10px',
                borderRadius: '12px',
                background: '#ffffff',
                boxShadow: '0 4px 12px rgba(0,0,0,0.16)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <img
                src="/logo-transparent.png"
                alt="Atriowings Billing Software"
                style={{ height: '38px', width: 'auto', objectFit: 'contain' }}
              />
            </span>
            <span style={{ fontWeight: 800, fontSize: '1.08rem', letterSpacing: '-0.01em' }}>
              Atriowings Billing Software
            </span>
            <span
              style={{
                fontSize: '0.68rem',
                fontWeight: 800,
                letterSpacing: '0.04em',
                padding: '3px 9px',
                borderRadius: '999px',
                background: 'rgba(255,255,255,0.14)',
                border: '1px solid rgba(255,255,255,0.2)',
                color: '#f5eaf7',
              }}
            >
              QUICK SETUP
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
            <button
              type="button"
              onClick={onNavigateLogin}
              style={{
                background: 'rgba(255,255,255,0.1)',
                border: '1px solid rgba(255,255,255,0.22)',
                color: '#ffffff',
                borderRadius: '999px',
                padding: '0.42rem 0.9rem',
                fontSize: '0.78rem',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Already have an account? Sign In
            </button>
            <button
              type="button"
              onClick={onNavigateLogin}
              style={{
                background: 'rgba(255,255,255,0.16)',
                border: '1px solid rgba(255,255,255,0.28)',
                color: '#ffffff',
                borderRadius: '999px',
                padding: '0.42rem 0.9rem',
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
              }}
            >
              <ArrowLeft size={13} /> Sign In
            </button>
          </div>
        </div>
      </header>

      <div className="plum-reg-shell">
        {/* Left Sidebar */}
        <aside className="plum-reg-sidebar">
          <div>
            <span className="plum-reg-sidebar-badge">
              {startTrial ? '7-DAY TRIAL' : 'PAID SETUP'}
            </span>
            <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>Start Billing in 20s</h2>
            <p style={{ margin: '0.4rem 0 0', fontSize: '0.78rem', color: '#d7c5da', lineHeight: 1.48 }}>
              {startTrial
                ? '7-day free trial lets you start billing immediately with zero plan selection needed now.'
                : 'Choose your subscription plan and complete payment to unlock your workspace.'}
            </p>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
            <div
              className={`plum-reg-step-item ${step === 1 ? 'active' : 'completed'}`}
              onClick={() => {
                if (step === 2) setStep(1);
              }}
              style={{ cursor: step === 2 ? 'pointer' : 'default' }}
            >
              <div className="plum-reg-step-circle">
                {step === 2 ? <Check size={15} /> : <Sparkles size={15} />}
              </div>
              <div>
                <div style={{ fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.06em', opacity: 0.72 }}>
                  STEP 1
                </div>
                <div style={{ fontSize: '0.84rem', fontWeight: 800 }}>Store &amp; Owner Details</div>
                <div style={{ fontSize: '0.72rem', color: '#d7c5da' }}>
                  {startTrial ? '7-Day Free Trial (Instant Access)' : 'Account & Plan Selection'}
                </div>
              </div>
            </div>

            {!startTrial && (
              <div className={`plum-reg-step-item ${step === 2 ? 'active' : ''}`}>
                <div className="plum-reg-step-circle">
                  <CreditCard size={15} />
                </div>
                <div>
                  <div style={{ fontSize: '0.66rem', fontWeight: 800, letterSpacing: '0.06em', opacity: 0.72 }}>
                    STEP 2
                  </div>
                  <div style={{ fontSize: '0.84rem', fontWeight: 800 }}>Plan Payment</div>
                  <div style={{ fontSize: '0.72rem', color: '#d7c5da' }}>
                    Instant activation via Razorpay
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="plum-reg-privacy-box">
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.35rem' }}>
              <ShieldCheck size={15} /> Private Store Workspace
            </div>
            <div style={{ fontSize: '0.73rem', color: '#ccb8d0', lineHeight: 1.45 }}>
              Your store bills, products, customers, and reports stay completely isolated and private to your account.
            </div>
          </div>
        </aside>

        {/* Right Main Form Card */}
        <main className="plum-reg-main">
          {error && (
            <div
              style={{
                background: '#fef2f2',
                border: '1px solid #fecaca',
                color: '#991b1b',
                borderRadius: '11px',
                padding: '0.72rem 0.95rem',
                fontSize: '0.83rem',
                fontWeight: 600,
                marginBottom: '1rem',
              }}
            >
              {error}
            </div>
          )}

          {step === 1 ? (
            <form onSubmit={handlePrimaryAction}>
              <div className="plum-reg-pill-tag">
                <Sparkles size={13} />
                <span>{startTrial ? '7-Day Free Trial Signup' : 'Paid Subscription Setup'}</span>
              </div>

              <h1 style={{ margin: '0 0 0.28rem', fontSize: '1.55rem', fontWeight: 800, color: '#1a0f1b' }}>
                Create Your Store Account
              </h1>
              <p style={{ margin: '0 0 1.3rem', fontSize: '0.84rem', color: '#645266' }}>
                Enter your basic details to get started quickly. You can update GSTIN and address anytime in Settings.
              </p>

              <div className="plum-reg-grid-2" style={{ marginBottom: '0.95rem' }}>
                <div>
                  <label className="plum-reg-field-label">
                    <Store size={13} /> Business / Shop Name *
                  </label>
                  <input
                    type="text"
                    className="plum-reg-input"
                    placeholder="e.g. Shree Krishna Mart"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                  />
                </div>
                <div>
                  <label className="plum-reg-field-label">
                    <UserIcon size={13} /> Your Name *
                  </label>
                  <input
                    type="text"
                    className="plum-reg-input"
                    placeholder="e.g. Ramesh Kumar"
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                  />
                </div>
              </div>

              <div className="plum-reg-grid-2" style={{ marginBottom: '0.95rem' }}>
                <div>
                  <label className="plum-reg-field-label">Mobile Number *</label>
                  <input
                    type="tel"
                    className="plum-reg-input"
                    placeholder="9876543210"
                    value={ownerPhone}
                    onChange={(e) => setOwnerPhone(e.target.value)}
                  />
                </div>
                <div>
                  <label className="plum-reg-field-label">Email (Login ID) *</label>
                  <input
                    type="email"
                    className="plum-reg-input"
                    placeholder="owner@yourstore.in"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="plum-reg-field-label">
                  <Lock size={13} /> Create Password *
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    className="plum-reg-input"
                    style={{ paddingRight: '2.6rem' }}
                    placeholder="Minimum 8 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    style={{
                      position: 'absolute',
                      right: '0.75rem',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'none',
                      border: 'none',
                      color: '#6b5a6d',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      padding: '4px',
                    }}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>

              {/* 7-Day Free Trial Toggle Box */}
              <label className={`plum-reg-trial-box ${startTrial ? 'checked' : ''}`}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minWidth: 0 }}>
                  <input
                    type="checkbox"
                    checked={startTrial}
                    onChange={(e) => setStartTrial(e.target.checked)}
                    style={{ width: 16, height: 16, accentColor: '#3a203b', cursor: 'pointer' }}
                  />
                  <span style={{ fontSize: '0.84rem', color: '#2b152a' }}>
                    <strong>Start with 7-Day Free Trial</strong>{' '}
                    <span style={{ color: '#5c4b5e' }}>(Recommended — instant POS access)</span>
                  </span>
                </div>
                <span className="plum-reg-no-card-pill">NO CARD REQUIRED</span>
              </label>

              {/* Plan Selection Section (Opens automatically when Trial is unchecked) */}
              {!startTrial && (
                <div className="plum-reg-plan-panel">
                  <div className="plum-reg-plan-panel-head">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.86rem', fontWeight: 800, color: '#261427' }}>
                      <Crown size={15} /> Select Your Subscription Plan *
                    </div>
                    <div className="plum-reg-cycle-toggle">
                      <button
                        type="button"
                        className={`plum-reg-cycle-btn ${billingCycle === 'monthly' ? 'active' : ''}`}
                        onClick={() => setBillingCycle('monthly')}
                      >
                        Monthly
                      </button>
                      <button
                        type="button"
                        className={`plum-reg-cycle-btn ${billingCycle === 'yearly' ? 'active' : ''}`}
                        onClick={() => setBillingCycle('yearly')}
                      >
                        Yearly
                      </button>
                    </div>
                  </div>

                  <div className="plum-reg-plan-grid">
                    {planCards.map((plan) => {
                      const active = selectedPlan === plan.code;
                      const price = getCardPriceRupees(plan);
                      const desc =
                        plan.code === 'PRO'
                          ? `${proStoreOption} Branches · Full POS & Stock`
                          : plan.summary;
                      return (
                        <button
                          key={plan.code}
                          type="button"
                          className={`plum-reg-plan-card ${active ? 'active' : ''}`}
                          onClick={() => setSelectedPlan(plan.code)}
                        >
                          <div className="plum-reg-plan-head">
                            <span className="plum-reg-plan-name">{plan.name}</span>
                            <span className="plum-reg-plan-tag">{active ? 'SELECTED' : 'CHOOSE'}</span>
                          </div>
                          <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#1a0f1b' }}>
                            ₹{price.toLocaleString('en-IN')}
                            <span style={{ fontSize: '0.73rem', fontWeight: 600, color: '#6b5a6d' }}>
                              /{billingCycle === 'yearly' ? 'yr' : 'mo'}
                            </span>
                          </div>
                          <div style={{ fontSize: '0.73rem', color: '#5c4b5e', fontWeight: 500 }}>
                            {desc}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {selectedPlan === 'PRO' && (
                    <div className="plum-reg-pro-stores">
                      <div style={{ fontSize: '0.78rem', fontWeight: 800, color: '#3a203b' }}>
                        Pro Branch Pack:
                      </div>
                      <div className="plum-reg-pro-store-row">
                        {[3, 5].map((count) => {
                          const isPicked = proStoreOption === count;
                          const proCardMeta = planCards.find((p) => p.code === 'PRO') || planCards[1];
                          const packPrice = getCardPriceRupees(proCardMeta, count as 3 | 5);
                          return (
                            <button
                              key={count}
                              type="button"
                              className={`plum-reg-pro-store-btn ${isPicked ? 'active' : ''}`}
                              onClick={() => setProStoreOption(count as 3 | 5)}
                            >
                              <div style={{ fontWeight: 800, fontSize: '0.84rem' }}>
                                {count} Branches — ₹{packPrice.toLocaleString('en-IN')}/{billingCycle === 'yearly' ? 'yr' : 'mo'}
                              </div>
                              <div style={{ fontSize: '0.72rem', opacity: 0.86, marginTop: '2px' }}>
                                Up to {count} stores &amp; managers
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Optional Collapsible Details */}
              <button
                type="button"
                className="plum-reg-optional-toggle"
                onClick={() => setShowOptional((prev) => !prev)}
              >
                {showOptional ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                <span>Optional: Add GSTIN or Store Address</span>
              </button>

              {showOptional && (
                <div
                  style={{
                    marginTop: '0.75rem',
                    padding: '1rem',
                    borderRadius: '12px',
                    border: '1px solid #e3d6e5',
                    background: '#faf8fb',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.85rem',
                  }}
                >
                  <div className="plum-reg-grid-3">
                    <div>
                      <label className="plum-reg-field-label">Business Type</label>
                      <select
                        className="plum-reg-input"
                        value={selectedType}
                        onChange={(e) => setSelectedType(e.target.value)}
                      >
                        {BUSINESS_TYPES_META.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.title}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="plum-reg-field-label">State</label>
                      <select
                        className="plum-reg-input"
                        value={stateCode}
                        onChange={(e) => setStateCode(e.target.value)}
                      >
                        {STATES.map((st) => (
                          <option key={st.code} value={st.code}>
                            {st.name} ({st.code})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="plum-reg-field-label">GSTIN (15 chars)</label>
                      <input
                        type="text"
                        className="plum-reg-input"
                        placeholder="Optional GSTIN"
                        maxLength={15}
                        value={gstin}
                        onChange={(e) => setGstin(e.target.value.toUpperCase())}
                      />
                    </div>
                  </div>
                  <div>
                    <label className="plum-reg-field-label">Store Address</label>
                    <input
                      type="text"
                      className="plum-reg-input"
                      placeholder="Door No, Street, City, PIN"
                      value={businessAddress}
                      onChange={(e) => setBusinessAddress(e.target.value)}
                    />
                  </div>
                </div>
              )}

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.85rem',
                  marginTop: '1.5rem',
                  paddingTop: '1rem',
                  borderTop: '1px solid #f0e8f1',
                }}
              >
                <button
                  type="button"
                  onClick={onNavigateLogin}
                  style={{
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    color: '#4a284b',
                    cursor: 'pointer',
                  }}
                >
                  Already have an account? Sign In →
                </button>
                <button type="submit" className="plum-reg-submit-btn" disabled={isSubmitting}>
                  {startTrial ? (
                    <>
                      <span>{isSubmitting ? 'Starting 7-Day Trial...' : 'Start 7-Day Free Trial'}</span>
                      <ArrowRight size={15} />
                    </>
                  ) : (
                    <>
                      <span>Continue to Payment</span>
                      <ArrowRight size={15} />
                    </>
                  )}
                </button>
              </div>
            </form>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitRegistration();
              }}
            >
              <div className="plum-reg-pill-tag">
                <CreditCard size={13} />
                <span>Step 2 · Plan Payment</span>
              </div>

              <h1 style={{ margin: '0 0 0.28rem', fontSize: '1.5rem', fontWeight: 800, color: '#1a0f1b' }}>
                Complete Plan Payment
              </h1>
              <p style={{ margin: '0 0 1.25rem', fontSize: '0.84rem', color: '#645266' }}>
                Pay securely with Razorpay to activate your store immediately, or pay later with restricted access.
              </p>

              {plansLoadError && (
                <div
                  style={{
                    padding: '0.9rem 1rem',
                    borderRadius: '12px',
                    background: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#991b1b',
                    fontSize: '0.82rem',
                    marginBottom: '1rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.6rem',
                  }}
                >
                  <span>Unable to load live plan pricing. Retry before paying online.</span>
                  <button
                    type="button"
                    onClick={() => void loadPublicPlans()}
                    disabled={plansLoading}
                    style={{
                      padding: '0.4rem 0.85rem',
                      borderRadius: '8px',
                      border: 'none',
                      background: '#991b1b',
                      color: '#ffffff',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {plansLoading ? 'Loading...' : 'Retry Loading Plans'}
                  </button>
                </div>
              )}

              <div
                style={{
                  padding: '1.05rem 1.15rem',
                  borderRadius: '14px',
                  background: '#faf5fb',
                  border: '1.5px solid #decfe1',
                  marginBottom: '1.1rem',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '0.75rem',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', color: '#6b5a6d' }}>
                    Selected Subscription
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#261427', marginTop: '2px' }}>
                    {selectedPlanMeta.name} Plan
                    {selectedPlan === 'PRO' ? ` (${proStoreOption} Branches)` : ''} ·{' '}
                    <span style={{ textTransform: 'capitalize' }}>{billingCycle}</span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#5c4b5e', marginTop: '2px' }}>
                    Store: <strong>{businessName}</strong> · {ownerEmail}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '1.35rem', fontWeight: 900, color: '#2b152a' }}>
                    {plansLoadError ? 'Unavailable' : `₹${activePlanPrice.toLocaleString('en-IN')}`}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#6b5a6d', fontWeight: 600 }}>
                    per {billingCycle === 'yearly' ? 'year' : 'month'}
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: '1.1rem' }}>
                <RazorpayCheckout
                  planCode={selectedPlan}
                  planName={selectedPlanMeta.name}
                  proStoreOption={selectedPlan === 'PRO' ? proStoreOption : undefined}
                  billingCycle={billingCycle}
                  amountMinor={plansLoadError ? undefined : activePlanPrice * 100}
                  disabled={plansLoadError || plansLoading || isSubmitting}
                  description={`${selectedPlanMeta.name} Plan (${billingCycle}) — ${businessName}`}
                  prefill={{
                    name: ownerName.trim(),
                    email: ownerEmail.trim().toLowerCase(),
                    contact: ownerPhone.trim(),
                  }}
                  onBeforeCreateOrder={ensureRegisteredForPaidCheckout}
                  onSuccess={(verifiedSub) => {
                    const authData = registeredAuthRef.current;
                    if (authData) {
                      onSuccess({ ...authData, subscription: verifiedSub });
                    }
                  }}
                  onProvisioningFailed={(verifiedSub, msg) => {
                    setError(msg);
                    if (registeredAuthRef.current && verifiedSub) {
                      registeredAuthRef.current = { ...registeredAuthRef.current, subscription: verifiedSub };
                    }
                  }}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '0.85rem',
                  paddingTop: '1rem',
                  borderTop: '1px solid #f0e8f1',
                }}
              >
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setStep(1)}
                  style={{
                    background: '#f3edf6',
                    border: '1px solid #d9cbe0',
                    color: '#3a203b',
                    padding: '0.72rem 1.35rem',
                    borderRadius: '999px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <ArrowLeft size={14} /> Back
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  style={{
                    background: '#f1f5f9',
                    border: '1px solid #cbd5e1',
                    color: '#334155',
                    padding: '0.72rem 1.2rem',
                    borderRadius: '999px',
                    fontWeight: 700,
                    fontSize: '0.84rem',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.4rem',
                  }}
                >
                  <span>
                    {isSubmitting ? 'Finishing Registration...' : 'Pay Later (Restricted Access)'}
                  </span>
                  <ArrowRight size={15} />
                </button>
              </div>
            </form>
          )}
        </main>
      </div>
    </div>
  );
};
