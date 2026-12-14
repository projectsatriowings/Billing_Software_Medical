// client/src/components/payment/RazorpayCheckout.tsx
// Reusable Razorpay payment trigger + status feedback widget for subscription plans & add-ons.
import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CreditCard,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { BillingCycle, CustomerSubscriptionView } from '../../../../shared/plans.ts';
import {
  INITIAL_CHECKOUT_STATE,
  RazorpayCheckoutController,
} from '../../services/razorpayCheckout.ts';
import type { CreateSubscriptionOrderRequest, RazorpayCheckoutState } from '../../types/payment.ts';

interface Props {
  planCode?: string;
  planName?: string;
  proStoreOption?: number;
  billingCycle: BillingCycle;
  featureKey?: string;
  featureName?: string;
  amountMinor?: number;
  title?: string;
  description?: string;
  buttonLabel?: string;
  compact?: boolean;
  disabled?: boolean;
  autopay?: boolean;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  onBeforeCreateOrder?: () => Promise<CreateSubscriptionOrderRequest | void>;
  onSuccess?: (subscription: CustomerSubscriptionView) => void;
  onProvisioningPending?: (subscription: CustomerSubscriptionView) => void;
  onProvisioningFailed?: (subscription: CustomerSubscriptionView | null, msg: string) => void;
  onCancel?: () => void;
  onError?: (msg: string) => void;
}

const fmtRupees = (minor?: number) => {
  if (!minor || !Number.isFinite(minor)) return '';
  return `₹${Math.round(minor / 100).toLocaleString('en-IN')}`;
};

export const RazorpayCheckout: React.FC<Props> = ({
  planCode,
  planName,
  proStoreOption,
  billingCycle,
  featureKey,
  featureName,
  amountMinor,
  title,
  description,
  buttonLabel,
  compact = false,
  disabled = false,
  autopay = false,
  prefill,
  onBeforeCreateOrder,
  onSuccess,
  onProvisioningPending,
  onProvisioningFailed,
  onCancel,
  onError,
}) => {
  const controller = useMemo(() => new RazorpayCheckoutController(), []);
  const [state, setState] = useState<RazorpayCheckoutState>(INITIAL_CHECKOUT_STATE);

  useEffect(() => {
    const unsub = controller.subscribe(setState);
    return () => {
      unsub();
      controller.destroy();
    };
  }, [controller]);

  const handlePay = () => {
    if (disabled || state.busy) return;
    controller.startCheckout({
      orderRequest: {
        planCode,
        proStoreOption,
        billingCycle: billingCycle === 'yearly' ? 'yearly' : 'monthly',
        featureKey,
        autopay,
      },
      title: title || 'Atriowings Billing Software',
      description,
      prefill,
      onBeforeCreateOrder,
      onSuccess: (sub) => onSuccess?.(sub),
      onProvisioningPending,
      onProvisioningFailed,
      onCancel,
      onError,
    });
  };

  const priceSuffix = amountMinor ? ` (${fmtRupees(amountMinor)})` : '';
  const defaultBtnLabel = featureKey
    ? `Pay & Unlock ${featureName || 'Add-on'}${priceSuffix}`
    : `Pay with Razorpay${priceSuffix}`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
      {state.status !== 'provisioning_failed' && state.status !== 'payment_success' && (
        <button
          type="button"
          onClick={handlePay}
          disabled={disabled || state.busy}
          style={{
            width: '100%',
            height: compact ? '38px' : '44px',
            borderRadius: '10px',
            border: 'none',
            background: disabled || state.busy
              ? '#94a3b8'
              : 'linear-gradient(135deg, #49364a 0%, #6d2859 100%)',
            color: '#ffffff',
            fontWeight: 700,
            fontSize: compact ? '0.84rem' : '0.92rem',
            cursor: disabled || state.busy ? 'not-allowed' : 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            boxShadow: disabled || state.busy ? 'none' : '0 4px 12px rgba(73, 54, 74, 0.25)',
          }}
        >
          {state.busy ? (
            <>
              <Loader2 size={16} className="animate-spin" />
              <span>{state.message || 'Processing...'}</span>
            </>
          ) : (
            <>
              <CreditCard size={16} />
              <span>
                {state.status === 'payment_failed' ||
                state.status === 'payment_cancelled' ||
                state.status === 'error'
                  ? 'Try Payment Again'
                  : buttonLabel || defaultBtnLabel}
              </span>
            </>
          )}
        </button>
      )}

      {!compact && state.status === 'idle' && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '6px',
            fontSize: '0.75rem',
            color: '#64748b',
          }}
        >
          <ShieldCheck size={14} style={{ color: '#16a34a' }} />
          <span>
            {autopay
              ? 'UPI Autopay / Card e-Mandate secured via Razorpay'
              : 'UPI, Cards, Netbanking & Wallets secured via Razorpay'}
          </span>
        </div>
      )}

      {state.status === 'provisioning_pending' && (
        <div
          style={{
            background: '#eff6ff',
            border: '1px solid #bfdbfe',
            borderRadius: '10px',
            padding: '10px 12px',
            color: '#1e40af',
            fontSize: '0.82rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <Loader2 size={16} className="animate-spin" style={{ flexShrink: 0 }} />
          <span>{state.message}</span>
        </div>
      )}

      {state.status === 'provisioning_failed' && (
        <div
          style={{
            background: '#fff7ed',
            border: '1px solid #fed7aa',
            borderRadius: '10px',
            padding: '10px 12px',
            color: '#9a3412',
            fontSize: '0.82rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}>
            <AlertCircle size={15} />
            <span>{state.message}</span>
          </div>
          <button
            type="button"
            disabled={state.busy}
            onClick={() => controller.retryProvisioningOnly({ onSuccess, onProvisioningFailed })}
            style={{
              height: '36px',
              borderRadius: '8px',
              border: 'none',
              background: '#ea580c',
              color: '#ffffff',
              fontWeight: 700,
              fontSize: '0.82rem',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
            }}
          >
            <RefreshCw size={14} /> Retry Workspace Setup (No Extra Charge)
          </button>
        </div>
      )}

      {(state.status === 'payment_failed' || state.status === 'error') && state.error && (
        <div
          style={{
            background: '#fef2f2',
            border: '1px solid #fecaca',
            borderRadius: '10px',
            padding: '9px 12px',
            color: '#991b1b',
            fontSize: '0.8rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <AlertCircle size={15} style={{ flexShrink: 0 }} />
          <span>{state.error}</span>
        </div>
      )}

      {state.status === 'payment_cancelled' && (
        <div
          style={{
            background: '#fefce8',
            border: '1px solid #fef08a',
            borderRadius: '10px',
            padding: '9px 12px',
            color: '#854d0e',
            fontSize: '0.8rem',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <AlertCircle size={15} style={{ flexShrink: 0 }} />
          <span>{state.message}</span>
        </div>
      )}

      {state.status === 'payment_success' && (
        <div
          style={{
            background: '#f0fdf4',
            border: '1px solid #bbf7d0',
            borderRadius: '10px',
            padding: '10px 12px',
            color: '#166534',
            fontSize: '0.82rem',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
          <span>{state.message}</span>
        </div>
      )}
    </div>
  );
};
