// client/src/services/razorpayCheckout.ts
// Reusable Razorpay Checkout SDK loader & state-machine controller for SaaS payments.
import {
  createSubscriptionOrder,
  fetchSubscriptionOrderStatus,
  retryTenantProvisioning,
  verifySubscriptionPayment,
} from '../api.ts';
import type {
  CreateSubscriptionOrderRequest,
  CreateSubscriptionOrderResponse,
  RazorpayCheckoutState,
  RazorpayConstructor,
  RazorpayFailurePayload,
  RazorpaySuccessPayload,
  SubscriptionOrderStatusResponse,
  TenantProvisioningStatusResponse,
  VerifySubscriptionPaymentRequest,
  VerifySubscriptionPaymentResponse,
} from '../types/payment.ts';
import type { CustomerSubscriptionView } from '../../../shared/plans.ts';

const RAZORPAY_SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
const DISMISS_GRACE_MS = 350;
const PROVISION_POLL_MS = 2500;
const MAX_PROVISION_POLLS = 48;

let sdkLoadPromise: Promise<RazorpayConstructor> | null = null;

function getWindowRazorpay(): RazorpayConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return typeof w.Razorpay === 'function' ? (w.Razorpay as RazorpayConstructor) : null;
}

export function resetRazorpaySdkLoaderForTests() {
  sdkLoadPromise = null;
}

export function loadRazorpayCheckoutScript(timeoutMs = 15_000): Promise<RazorpayConstructor> {
  const existing = getWindowRazorpay();
  if (existing) return Promise.resolve(existing);
  if (typeof document === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout requires a browser document.'));
  }
  if (sdkLoadPromise) return sdkLoadPromise;

  sdkLoadPromise = new Promise<RazorpayConstructor>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = (script?: HTMLScriptElement) => {
      if (timer) clearTimeout(timer);
      if (script) {
        script.removeEventListener('load', onLoad);
        script.removeEventListener('error', onError);
      }
    };

    const fail = (message: string, script?: HTMLScriptElement) => {
      if (settled) return;
      settled = true;
      cleanup(script);
      sdkLoadPromise = null;
      reject(new Error(message));
    };

    const succeed = (script?: HTMLScriptElement) => {
      if (settled) return;
      const ctor = getWindowRazorpay();
      if (!ctor) {
        fail('Razorpay SDK loaded but window.Razorpay is unavailable.', script);
        return;
      }
      settled = true;
      cleanup(script);
      resolve(ctor);
    };

    const onLoad = () => succeed(scriptEl);
    const onError = () => fail('Unable to load Razorpay Checkout. Check your internet connection and retry.', scriptEl);

    let scriptEl = document.querySelector<HTMLScriptElement>(`script[src="${RAZORPAY_SCRIPT_SRC}"]`) ?? undefined;
    if (scriptEl && getWindowRazorpay()) {
      succeed(scriptEl);
      return;
    }

    if (!scriptEl) {
      scriptEl = document.createElement('script');
      scriptEl.src = RAZORPAY_SCRIPT_SRC;
      scriptEl.async = true;
      scriptEl.defer = true;
      scriptEl.addEventListener('load', onLoad);
      scriptEl.addEventListener('error', onError);
      document.head.appendChild(scriptEl);
    } else {
      scriptEl.addEventListener('load', onLoad);
      scriptEl.addEventListener('error', onError);
    }

    timer = setTimeout(() => {
      fail('Timed out loading Razorpay Checkout SDK.', scriptEl);
    }, timeoutMs);
  });

  return sdkLoadPromise;
}

export interface RazorpayControllerDeps {
  createOrder?: (req: CreateSubscriptionOrderRequest) => Promise<CreateSubscriptionOrderResponse>;
  verifyPayment?: (req: VerifySubscriptionPaymentRequest) => Promise<VerifySubscriptionPaymentResponse>;
  getOrderStatus?: (orderId: string) => Promise<SubscriptionOrderStatusResponse>;
  retryProvisioning?: () => Promise<TenantProvisioningStatusResponse>;
  loadSdk?: () => Promise<RazorpayConstructor>;
  dismissGraceMs?: number;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

export interface StartCheckoutInput {
  orderRequest: CreateSubscriptionOrderRequest;
  title?: string;
  description?: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  onBeforeCreateOrder?: () => Promise<CreateSubscriptionOrderRequest | void>;
  onSuccess?: (sub: CustomerSubscriptionView, res: { orderId: string; gatewayOrderId: string }) => void;
  onProvisioningPending?: (sub: CustomerSubscriptionView) => void;
  onProvisioningFailed?: (sub: CustomerSubscriptionView | null, message: string) => void;
  onCancel?: () => void;
  onError?: (message: string) => void;
}

export const INITIAL_CHECKOUT_STATE: RazorpayCheckoutState = {
  status: 'idle',
  message: '',
  error: null,
  orderId: null,
  gatewayOrderId: null,
  provisioningStatus: null,
  subscription: null,
  busy: false,
};

export class RazorpayCheckoutController {
  private state: RazorpayCheckoutState = { ...INITIAL_CHECKOUT_STATE };
  private listeners = new Set<(state: RazorpayCheckoutState) => void>();
  private inFlight = false;
  private destroyed = false;
  private dismissTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly deps: Required<RazorpayControllerDeps>;

  constructor(deps: RazorpayControllerDeps = {}) {
    this.deps = {
      createOrder: deps.createOrder ?? createSubscriptionOrder,
      verifyPayment: deps.verifyPayment ?? verifySubscriptionPayment,
      getOrderStatus: deps.getOrderStatus ?? fetchSubscriptionOrderStatus,
      retryProvisioning: deps.retryProvisioning ?? retryTenantProvisioning,
      loadSdk: deps.loadSdk ?? (() => loadRazorpayCheckoutScript()),
      dismissGraceMs: deps.dismissGraceMs ?? DISMISS_GRACE_MS,
      pollIntervalMs: deps.pollIntervalMs ?? PROVISION_POLL_MS,
      maxPollAttempts: deps.maxPollAttempts ?? MAX_PROVISION_POLLS,
    };
  }

  getState(): RazorpayCheckoutState {
    return this.state;
  }

  subscribe(listener: (state: RazorpayCheckoutState) => void): () => void {
    this.destroyed = false;
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(patch: Partial<RazorpayCheckoutState>) {
    if (this.destroyed) return;
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn(this.state);
  }

  private clearTimers() {
    if (this.dismissTimer) {
      clearTimeout(this.dismissTimer);
      this.dismissTimer = null;
    }
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  destroy() {
    this.destroyed = true;
    this.clearTimers();
    this.listeners.clear();
  }

  resetError() {
    if (this.inFlight) return;
    this.clearTimers();
    this.setState({
      ...INITIAL_CHECKOUT_STATE,
    });
  }

  async startCheckout(input: StartCheckoutInput): Promise<void> {
    if (this.inFlight || this.destroyed) return;
    this.inFlight = true;
    this.clearTimers();

    // Immediately clear prior cancelled/failed errors when retrying
    this.setState({
      status: 'creating_order',
      message: 'Preparing secure Razorpay payment order...',
      error: null,
      provisioningStatus: null,
      busy: true,
    });

    try {
      let req = input.orderRequest;
      if (input.onBeforeCreateOrder) {
        const overrideReq = await input.onBeforeCreateOrder();
        if (overrideReq) req = overrideReq;
      }

      const orderRes = await this.deps.createOrder(req);
      this.setState({
        status: 'loading_checkout',
        message: 'Loading Razorpay Checkout...',
        orderId: orderRes.orderId,
        gatewayOrderId: orderRes.gatewayOrderId,
        busy: true,
      });

      const RazorpayCtor = await this.deps.loadSdk();

      let handlerInvoked = false;
      let failedEventMessage: string | null = null;

      this.setState({
        status: 'checkout_open',
        message: 'Complete payment inside the Razorpay window.',
        busy: true,
      });

      const isSubMode =
        orderRes.checkoutMode === 'subscription' ||
        Boolean(orderRes.isAutopay) ||
        Boolean(orderRes.gatewaySubscriptionId);

      const rzpOptions: Record<string, any> = {
        key: orderRes.keyId,
        name: input.title || 'Atriowings Billing Software',
        description:
          input.description ||
          (orderRes.orderType === 'addon'
            ? `Add-on ${isSubMode ? 'AutoPay' : 'Unlock'}: ${orderRes.featureName || orderRes.featureKey}`
            : `${orderRes.planName} Plan (${orderRes.billingCycle})${isSubMode ? ' · AutoPay' : ''}`),
        prefill: {
          name: input.prefill?.name || '',
          email: input.prefill?.email || '',
          contact: input.prefill?.contact || '',
        },
        theme: { color: '#49364A' },
        handler: async (response: RazorpaySuccessPayload) => {
          handlerInvoked = true;
          if (this.dismissTimer) {
            clearTimeout(this.dismissTimer);
            this.dismissTimer = null;
          }
          await this.handlePaymentSuccessCallback(
            orderRes,
            response,
            input,
          );
        },
        modal: {
          confirm_close: true,
          ondismiss: () => {
            if (handlerInvoked || this.destroyed) return;
            this.dismissTimer = setTimeout(async () => {
              this.dismissTimer = null;
              if (handlerInvoked || this.destroyed) return;
              // Reconcile once with backend in case Razorpay captured payment before ondismiss
              try {
                this.setState({
                  status: 'checking_status',
                  message: 'Checking payment status...',
                  busy: true,
                });
                const statusRes = await this.deps.getOrderStatus(orderRes.orderId);
                if (statusRes.paymentVerified) {
                  this.inFlight = false;
                  this.finishAfterVerified(
                    orderRes.orderId,
                    orderRes.gatewayOrderId,
                    statusRes.provisioningStatus,
                    statusRes.subscription,
                    input,
                  );
                  return;
                }
                if (statusRes.status === 'failed' || failedEventMessage) {
                  const errMsg =
                    statusRes.failureReason ||
                    failedEventMessage ||
                    'Payment failed. No amount was activated.';
                  this.inFlight = false;
                  this.setState({
                    status: 'payment_failed',
                    message: errMsg,
                    error: errMsg,
                    busy: false,
                  });
                  input.onError?.(errMsg);
                  return;
                }
              } catch {
                // Fall back to cancelled state below
              }
              this.inFlight = false;
              const cancelMsg = failedEventMessage || 'Payment window was closed before completing payment.';
              this.setState({
                status: failedEventMessage ? 'payment_failed' : 'payment_cancelled',
                message: cancelMsg,
                error: failedEventMessage ? cancelMsg : null,
                busy: false,
              });
              if (failedEventMessage) {
                input.onError?.(cancelMsg);
              } else {
                input.onCancel?.();
              }
            }, this.deps.dismissGraceMs);
          },
        },
      };

      if (isSubMode && orderRes.gatewaySubscriptionId) {
        rzpOptions.subscription_id = orderRes.gatewaySubscriptionId;
      } else {
        rzpOptions.amount = orderRes.amountMinor;
        rzpOptions.currency = orderRes.currency || 'INR';
        rzpOptions.order_id = orderRes.gatewayOrderId;
      }

      const rzp = new RazorpayCtor(rzpOptions);

      rzp.on('payment.failed', (resp: RazorpayFailurePayload) => {
        failedEventMessage =
          resp?.error?.description || resp?.error?.reason || 'Payment failed at gateway.';
      });

      rzp.open();
    } catch (err: any) {
      this.inFlight = false;
      const errMsg = err?.message || 'Unable to start Razorpay checkout.';
      this.setState({
        status: 'error',
        message: errMsg,
        error: errMsg,
        busy: false,
      });
      input.onError?.(errMsg);
    }
  }

  private async handlePaymentSuccessCallback(
    orderRes: CreateSubscriptionOrderResponse,
    response: RazorpaySuccessPayload,
    input: StartCheckoutInput,
  ) {
    this.setState({
      status: 'verifying_payment',
      message: 'Verifying Razorpay payment signature...',
      error: null,
      busy: true,
    });

    try {
      const isSubMode =
        orderRes.checkoutMode === 'subscription' ||
        Boolean(orderRes.isAutopay) ||
        Boolean(orderRes.gatewaySubscriptionId) ||
        Boolean(response.razorpay_subscription_id);

      const verifyRes = await this.deps.verifyPayment(
        isSubMode
          ? {
              razorpay_subscription_id:
                response.razorpay_subscription_id || orderRes.gatewaySubscriptionId || orderRes.gatewayOrderId,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            }
          : {
              razorpay_order_id: response.razorpay_order_id || orderRes.gatewayOrderId,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            },
      );
      this.inFlight = false;
      this.finishAfterVerified(
        orderRes.orderId,
        orderRes.gatewayOrderId,
        verifyRes.provisioningStatus,
        verifyRes.subscription,
        input,
      );
    } catch (err: any) {
      // Ambiguous network/verify error -> reconcile with order status endpoint
      try {
        this.setState({
          status: 'checking_status',
          message: 'Reconciling payment confirmation...',
          busy: true,
        });
        const statusRes = await this.deps.getOrderStatus(orderRes.orderId);
        if (statusRes.paymentVerified) {
          this.inFlight = false;
          this.finishAfterVerified(
            orderRes.orderId,
            orderRes.gatewayOrderId,
            statusRes.provisioningStatus,
            statusRes.subscription,
            input,
          );
          return;
        }
      } catch {}

      this.inFlight = false;
      const errMsg = err?.message || 'Payment signature verification failed.';
      this.setState({
        status: 'payment_failed',
        message: errMsg,
        error: errMsg,
        busy: false,
      });
      input.onError?.(errMsg);
    }
  }

  private finishAfterVerified(
    orderId: string,
    gatewayOrderId: string,
    provisioningStatus: 'pending' | 'provisioning' | 'active' | 'failed',
    subscription: CustomerSubscriptionView,
    input: StartCheckoutInput,
  ) {
    if (provisioningStatus === 'active') {
      this.setState({
        status: 'payment_success',
        message: 'Payment verified and subscription activated!',
        error: null,
        provisioningStatus: 'active',
        subscription,
        busy: false,
      });
      input.onSuccess?.(subscription, { orderId, gatewayOrderId });
      return;
    }

    if (provisioningStatus === 'failed') {
      const msg = 'Payment is verified, but workspace database setup needs a retry.';
      this.setState({
        status: 'provisioning_failed',
        message: msg,
        error: msg,
        provisioningStatus: 'failed',
        subscription,
        busy: false,
      });
      input.onProvisioningFailed?.(subscription, msg);
      return;
    }

    // Async provisioning still in progress -> start polling
    this.setState({
      status: 'provisioning_pending',
      message: 'Payment verified! Setting up your isolated database workspace...',
      error: null,
      provisioningStatus: 'provisioning',
      subscription,
      busy: true,
    });
    input.onProvisioningPending?.(subscription);
    this.pollProvisioning(orderId, gatewayOrderId, 0, input);
  }

  private pollProvisioning(
    orderId: string,
    gatewayOrderId: string,
    attempt: number,
    input: StartCheckoutInput,
  ) {
    if (this.destroyed) return;
    if (attempt >= this.deps.maxPollAttempts) {
      const msg = 'Workspace provisioning is taking longer than usual. Please retry setup below.';
      this.setState({
        status: 'provisioning_failed',
        message: msg,
        error: msg,
        provisioningStatus: 'failed',
        busy: false,
      });
      input.onProvisioningFailed?.(this.state.subscription, msg);
      return;
    }

    this.pollTimer = setTimeout(async () => {
      if (this.destroyed) return;
      try {
        const res = await this.deps.getOrderStatus(orderId);
        if (res.provisioningStatus === 'active') {
          this.setState({
            status: 'payment_success',
            message: 'Workspace ready and subscription activated!',
            error: null,
            provisioningStatus: 'active',
            subscription: res.subscription,
            busy: false,
          });
          input.onSuccess?.(res.subscription, { orderId, gatewayOrderId });
          return;
        }
        if (res.provisioningStatus === 'failed') {
          const msg = 'Payment is verified, but workspace setup encountered an error.';
          this.setState({
            status: 'provisioning_failed',
            message: msg,
            error: msg,
            provisioningStatus: 'failed',
            subscription: res.subscription,
            busy: false,
          });
          input.onProvisioningFailed?.(res.subscription, msg);
          return;
        }
      } catch {
        // Keep polling on transient network error
      }
      this.pollProvisioning(orderId, gatewayOrderId, attempt + 1, input);
    }, this.deps.pollIntervalMs);
  }

  async retryProvisioningOnly(input?: Pick<StartCheckoutInput, 'onSuccess' | 'onProvisioningFailed'>) {
    if (this.inFlight || this.destroyed) return;
    this.inFlight = true;
    this.setState({
      status: 'provisioning_pending',
      message: 'Retrying workspace provisioning (payment already verified)...',
      error: null,
      busy: true,
    });
    try {
      const res = await this.deps.retryProvisioning();
      this.inFlight = false;
      if (res.provisioningStatus === 'active') {
        this.setState({
          status: 'payment_success',
          message: 'Workspace provisioned and subscription activated!',
          error: null,
          provisioningStatus: 'active',
          subscription: res.subscription,
          busy: false,
        });
        input?.onSuccess?.(res.subscription, {
          orderId: this.state.orderId || '',
          gatewayOrderId: this.state.gatewayOrderId || '',
        });
      } else {
        const msg = 'Workspace provisioning still failed. Please retry or contact support.';
        this.setState({
          status: 'provisioning_failed',
          message: msg,
          error: msg,
          provisioningStatus: 'failed',
          subscription: res.subscription,
          busy: false,
        });
        input?.onProvisioningFailed?.(res.subscription, msg);
      }
    } catch (err: any) {
      this.inFlight = false;
      const msg = err?.message || 'Unable to retry workspace provisioning.';
      this.setState({
        status: 'provisioning_failed',
        message: msg,
        error: msg,
        provisioningStatus: 'failed',
        busy: false,
      });
      input?.onProvisioningFailed?.(this.state.subscription, msg);
    }
  }
}
