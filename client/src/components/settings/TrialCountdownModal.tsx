import React, { useEffect, useState } from 'react';
import type { CustomerSubscriptionView } from '../../../../shared/plans.ts';
import { Clock, Crown, AlertTriangle, LogOut, X } from 'lucide-react';

export function formatTrialCountdown(msLeft: number): string {
  if (msLeft <= 0) return '0 minutes';
  const totalMinutes = Math.max(1, Math.ceil(msLeft / 60_000));
  const totalHours = msLeft / 3_600_000;

  if (totalHours >= 36) {
    const days = Math.round(totalHours / 24);
    return days === 1 ? '1 day' : `${days} days`;
  }
  if (totalHours >= 24) {
    return '1 day';
  }
  if (totalHours >= 1) {
    const hours = Math.max(1, Math.round(totalHours));
    return hours === 1 ? '1 hour' : `${hours} hours`;
  }
  return totalMinutes === 1 ? '1 minute' : `${totalMinutes} minutes`;
}

export function formatDetailedRemaining(msLeft: number): string {
  if (msLeft <= 0) return 'Expired';
  const days = Math.floor(msLeft / 86_400_000);
  const hours = Math.floor((msLeft % 86_400_000) / 3_600_000);
  const mins = Math.floor((msLeft % 3_600_000) / 60_000);
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ${days === 1 ? 'day' : 'days'}`);
  if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`);
  if (days === 0 && mins > 0) parts.push(`${mins} ${mins === 1 ? 'minute' : 'minutes'}`);
  return parts.length > 0 ? `${parts.join(' ')} remaining` : 'Less than a minute remaining';
}

interface CountdownModalProps {
  subscription: CustomerSubscriptionView;
  onDismiss: () => void;
  onUpgradeClick?: () => void;
  canManageSubscription: boolean;
}

export const TrialCountdownModal: React.FC<CountdownModalProps> = ({
  subscription,
  onDismiss,
  onUpgradeClick,
  canManageSubscription,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const expiryMs = new Date(subscription.expiryDate).getTime();
  const msLeft = Math.max(0, expiryMs - nowMs);
  if (subscription.status !== 'trial' || msLeft <= 0 || msLeft > 48 * 3_600_000) {
    return null;
  }

  const label = formatTrialCountdown(msLeft);
  const detailed = formatDetailedRemaining(msLeft);
  const expiryStr = new Date(subscription.expiryDate).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div className="modal-backdrop" style={{ zIndex: 9999 }} onClick={onDismiss}>
      <div
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '460px',
          background: '#ffffff',
          borderRadius: '18px',
          overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(15, 23, 42, 0.25)',
          border: '1px solid #fde68a',
        }}
      >
        <div
          style={{
            background: 'linear-gradient(135deg, #b45309 0%, #d97706 100%)',
            padding: '1.15rem 1.35rem',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
            <Clock size={20} />
            <span style={{ fontWeight: 800, fontSize: '1.02rem' }}>Trial Expiring Soon</span>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            style={{ background: 'none', border: 'none', color: '#ffffff', cursor: 'pointer', display: 'flex' }}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ padding: '1.35rem 1.4rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div
            style={{
              background: '#fffbeb',
              border: '1px solid #fde68a',
              borderRadius: '12px',
              padding: '0.95rem 1.05rem',
            }}
          >
            <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#92400e' }}>
              Trial ends in {label}
            </div>
            <div style={{ fontSize: '0.82rem', color: '#b45309', marginTop: '0.25rem', fontWeight: 600 }}>
              {detailed} · Ends on {expiryStr}
            </div>
          </div>

          <p style={{ margin: 0, fontSize: '0.86rem', color: '#475569', lineHeight: 1.5 }}>
            Your <strong>{subscription.planName || subscription.planCode}</strong> trial for{' '}
            <strong>{subscription.shopName}</strong> will expire soon. Upgrade to a paid subscription before the trial ends to avoid service interruption.
          </p>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.3rem' }}>
            <button
              type="button"
              onClick={onDismiss}
              style={{
                padding: '0.55rem 1rem',
                borderRadius: '10px',
                border: '1px solid #cbd5e1',
                background: '#ffffff',
                color: '#334155',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: 'pointer',
              }}
            >
              Remind Me Later
            </button>
            {canManageSubscription && onUpgradeClick && (
              <button
                type="button"
                onClick={onUpgradeClick}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  padding: '0.55rem 1.15rem',
                  borderRadius: '10px',
                  border: 'none',
                  background: '#49364a',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                }}
              >
                <Crown size={15} /> Upgrade Plan
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface ExpiredScreenProps {
  subscription: CustomerSubscriptionView;
  onLogout: () => void;
}

export const TrialExpiredScreen: React.FC<ExpiredScreenProps> = ({ subscription, onLogout }) => {
  const expiryStr = new Date(subscription.expiryDate).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(155deg, #faf7fa 0%, #f1e8f2 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '500px',
          background: '#ffffff',
          borderRadius: '20px',
          border: '1.5px solid #fecaca',
          boxShadow: '0 24px 60px rgba(43, 21, 42, 0.14)',
          padding: '2.2rem 2rem',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: 60,
            height: 60,
            borderRadius: '16px',
            background: '#fef2f2',
            color: '#b91c1c',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: '1rem',
          }}
        >
          <AlertTriangle size={30} />
        </div>
        <h2 style={{ margin: 0, fontSize: '1.4rem', fontWeight: 800, color: '#991b1b' }}>
          Trial Ends
        </h2>
        <p style={{ margin: '0.65rem auto 1.25rem', fontSize: '0.9rem', color: '#475569', lineHeight: 1.55 }}>
          Your free trial for <strong>{subscription.shopName}</strong> ({subscription.planCode}) ended on{' '}
          <strong>{expiryStr}</strong>. Please contact your administrator or upgrade to a paid plan to restore access.
        </p>
        <button
          type="button"
          onClick={onLogout}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.65rem 1.35rem',
            borderRadius: '10px',
            border: 'none',
            background: '#49364a',
            color: '#ffffff',
            fontWeight: 700,
            fontSize: '0.88rem',
            cursor: 'pointer',
          }}
        >
          <LogOut size={16} /> Back to Login
        </button>
      </div>
    </div>
  );
};
