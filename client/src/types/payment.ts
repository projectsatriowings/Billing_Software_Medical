// client/src/types/payment.ts
// Shared client types for Atriowings SaaS Subscription & Add-On Razorpay payments.
import type { BillingCycle, CustomerSubscriptionView } from '../../../shared/plans.ts';

export type PaymentFlowStatus =
  | 'idle'
  | 'creating_order'
  | 'loading_checkout'
  | 'checkout_open'
  | 'verifying_payment'
  | 'checking_status'
  | 'payment_success'
  | 'provisioning_pending'
  | 'provisioning_failed'
  | 'payment_failed'
  | 'payment_cancelled'
  | 'error';

export interface CreateSubscriptionOrderRequest {
  planCode?: string;
  planId?: string;
  proStoreOption?: number;
  billingCycle: BillingCycle;
  featureKey?: string;
  tenantId?: string;
  autopay?: boolean;
}

export interface CreateSubscriptionOrderResponse {
  success: boolean;
  orderId: string;
  gatewayOrderId: string;
  gatewaySubscriptionId?: string | null;
  razorpayPlanId?: string | null;
  checkoutMode?: 'order' | 'subscription';
  isAutopay?: boolean;
  gateway: 'razorpay';
  keyId: string;
  amountMinor: number;
  currency: string;
  orderType: 'plan' | 'addon';
  planCode: string;
  planName: string;
  proStoreOption?: number | null;
  billingCycle: BillingCycle;
  featureKey?: string | null;
  featureName?: string | null;
}

export interface VerifySubscriptionPaymentRequest {
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
  tenantId?: string;
}

export interface VerifySubscriptionPaymentResponse {
  success: boolean;
  alreadyProcessed?: boolean;
  paymentVerified: boolean;
  provisioningStatus: 'active' | 'provisioning' | 'failed';
  subscription: CustomerSubscriptionView;
}

export interface SubscriptionOrderStatusResponse {
  success: boolean;
  orderId: string;
  gatewayOrderId: string;
  gatewayPaymentId?: string | null;
  status: 'created' | 'paid' | 'failed';
  failureReason?: string | null;
  amountMinor: number;
  currency: string;
  paymentVerified: boolean;
  reconciled?: boolean;
  provisioningStatus: 'pending' | 'provisioning' | 'active' | 'failed';
  subscription: CustomerSubscriptionView;
}

export interface TenantProvisioningStatusResponse {
  success: boolean;
  tenantId: string;
  provisioningStatus: 'pending' | 'provisioning' | 'active' | 'failed';
  subscription: CustomerSubscriptionView;
}

export interface RazorpaySuccessPayload {
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface RazorpayFailurePayload {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

export interface RazorpayInstance {
  open: () => void;
  close?: () => void;
  on: (event: 'payment.failed', cb: (response: RazorpayFailurePayload) => void) => void;
}

export type RazorpayConstructor = new (options: Record<string, any>) => RazorpayInstance;

export interface RazorpayCheckoutState {
  status: PaymentFlowStatus;
  message: string;
  error: string | null;
  orderId: string | null;
  gatewayOrderId: string | null;
  provisioningStatus: 'pending' | 'provisioning' | 'active' | 'failed' | null;
  subscription: CustomerSubscriptionView | null;
  busy: boolean;
}
