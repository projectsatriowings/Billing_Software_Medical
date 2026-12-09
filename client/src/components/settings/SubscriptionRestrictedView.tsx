// client/src/components/settings/SubscriptionRestrictedView.tsx
import React from 'react';
import { Lock, Crown } from 'lucide-react';

interface Props {
  featureName?: string;
  planCode?: string;
  onUpgradeClick?: () => void;
}

export const SubscriptionRestrictedView: React.FC<Props> = ({
  featureName = 'This feature',
  planCode = 'STANDARD',
  onUpgradeClick,
}) => {
  return (
    <div
      style={{
        background: '#ffffff',
        border: '1.5px solid #e2e8f0',
        borderRadius: '18px',
        padding: '2.5rem 1.75rem',
        textAlign: 'center',
        maxWidth: '560px',
        margin: '2rem auto',
        boxShadow: '0 10px 30px rgba(15, 23, 42, 0.06)',
      }}
    >
      <div
        style={{
          width: 54,
          height: 54,
          borderRadius: '14px',
          background: '#fef3c7',
          color: '#b45309',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: '1rem',
        }}
      >
        <Lock size={26} />
      </div>
      <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, color: '#0f172a' }}>
        {featureName} Requires Plan Upgrade
      </h3>
      <p style={{ margin: '0.6rem auto 1.25rem', fontSize: '0.88rem', color: '#475569', maxWidth: '420px', lineHeight: 1.5 }}>
        Your current plan (<strong>{planCode}</strong>) does not include {featureName.toLowerCase()}. Upgrade your subscription or contact your administrator to unlock access.
      </p>
      {onUpgradeClick && (
        <button
          type="button"
          onClick={onUpgradeClick}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.65rem 1.3rem',
            borderRadius: '10px',
            border: 'none',
            background: '#49364a',
            color: '#ffffff',
            fontWeight: 700,
            fontSize: '0.88rem',
            cursor: 'pointer',
          }}
        >
          <Crown size={16} /> View My Subscription
        </button>
      )}
    </div>
  );
};
