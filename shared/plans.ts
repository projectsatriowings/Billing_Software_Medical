// shared/plans.ts
// Single source of truth for subscription plans, feature catalog, and tenant limits.

export type PlanCode = 'STANDARD' | 'PRO' | 'PREMIUM';
export type BillingCycle = 'monthly' | 'yearly' | 'custom';
export type SubscriptionStatus =
  | 'new'
  | 'pending_payment'
  | 'payment_verified'
  | 'provisioning'
  | 'active'
  | 'trial'
  | 'expired'
  | 'suspended'
  | 'cancelled'
  | 'provisioning_failed';
export type PaymentStatus = 'paid' | 'pending' | 'failed' | 'refunded' | 'trial' | 'waived';

export interface PlanFeatureDef {
  key: string;
  name: string;
  description: string;
  category: 'CORE' | 'INVENTORY' | 'FINANCE & TAX' | 'GROWTH & ANALYTICS' | 'ADMINISTRATION';
  moduleKey?: string;
  defaultAddonMonthlyPriceMinor: number;
}

export const PLAN_FEATURES: PlanFeatureDef[] = [
  // CORE (8)
  {
    key: 'dashboard',
    name: 'Executive Dashboard',
    description: 'Real-time store KPI summary, daily sales & revenue overview',
    category: 'CORE',
    moduleKey: 'dashboard',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'pos_billing',
    name: 'POS Counter & Retail Billing',
    description: 'High-speed retail & pharmacy POS checkout, QR payments & printable receipts',
    category: 'CORE',
    moduleKey: 'pos',
    defaultAddonMonthlyPriceMinor: 29900,
  },
  {
    key: 'items_categories',
    name: 'Products & Categories',
    description: 'Product catalog, categories, pricing & Excel/CSV bulk import',
    category: 'CORE',
    moduleKey: 'items',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'phone_scanner',
    name: 'Phone as Scanner',
    description: 'Use mobile camera over Wi-Fi/HTTPS as a live POS barcode scanner',
    category: 'CORE',
    defaultAddonMonthlyPriceMinor: 14900,
  },
  {
    key: 'pos_camera_scanner',
    name: 'POS Camera Scanner',
    description: 'Built-in webcam/device camera barcode scanning at POS counter',
    category: 'CORE',
    defaultAddonMonthlyPriceMinor: 14900,
  },
  {
    key: 'customer_screen',
    name: 'Customer Screen',
    description: 'Dual-display customer facing live cart & QR payment screen',
    category: 'CORE',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'wholesale_billing',
    name: 'Wholesale Billing',
    description: 'Wholesale B2B customer pricing, credit limits & A4 tax invoices',
    category: 'CORE',
    defaultAddonMonthlyPriceMinor: 49900,
  },
  {
    key: 'customers',
    name: 'Customer Management',
    description: 'Customer directory, ledger balances & WhatsApp receipt alerts',
    category: 'CORE',
    moduleKey: 'customers',
    defaultAddonMonthlyPriceMinor: 19900,
  },

  // INVENTORY (5)
  {
    key: 'barcode_management',
    name: 'Barcode Management',
    description: 'Generate internal barcodes, bulk label printing & scanner mapping',
    category: 'INVENTORY',
    moduleKey: 'items',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'photo_to_excel',
    name: 'Photo to Excel (Invoice OCR)',
    description: 'Google Cloud Vision OCR invoice scanning for Purchase & Image-to-Excel',
    category: 'INVENTORY',
    moduleKey: 'items',
    defaultAddonMonthlyPriceMinor: 39900,
  },
  {
    key: 'inventory_hub',
    name: 'Inventory Hub & Stock Adjustments',
    description: 'Stock balances, movement ledger, adjustments & physical stock counts',
    category: 'INVENTORY',
    moduleKey: 'inventory',
    defaultAddonMonthlyPriceMinor: 29900,
  },
  {
    key: 'multi_branch',
    name: 'Stock Transfer',
    description: 'Inter-branch stock transfers & centralized multi-store inventory',
    category: 'INVENTORY',
    moduleKey: 'inventory.transfers',
    defaultAddonMonthlyPriceMinor: 59900,
  },
  {
    key: 'stock_movement_insights',
    name: 'Stock Report & Movement Insights',
    description: 'Fast/slow moving stock analysis, expiry tracking & reorder alerts',
    category: 'INVENTORY',
    moduleKey: 'product-movement',
    defaultAddonMonthlyPriceMinor: 29900,
  },

  // FINANCE & TAX (5)
  {
    key: 'purchase_management',
    name: 'Purchase Management',
    description: 'Supplier inward bills, OCR bill scanning & input GST tracking',
    category: 'FINANCE & TAX',
    moduleKey: 'purchases',
    defaultAddonMonthlyPriceMinor: 24900,
  },
  {
    key: 'supplier_management',
    name: 'Supplier Management',
    description: 'Vendor directory, payable ledgers & supplier return workflows',
    category: 'FINANCE & TAX',
    moduleKey: 'suppliers',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'accounts_finance',
    name: 'Accounts & Finance',
    description: 'Customer receivables, vendor payables & payment collections',
    category: 'FINANCE & TAX',
    moduleKey: 'payments',
    defaultAddonMonthlyPriceMinor: 29900,
  },
  {
    key: 'expense_management',
    name: 'Expense Management',
    description: 'Store operating expense tracking & P&L integration',
    category: 'FINANCE & TAX',
    defaultAddonMonthlyPriceMinor: 19900,
  },
  {
    key: 'gst_filing',
    name: 'GST Filing & Compliance',
    description: 'Tax liability dashboards, GSTR-1, ITC 2B reconciliation & GSTR-3B',
    category: 'FINANCE & TAX',
    moduleKey: 'gst',
    defaultAddonMonthlyPriceMinor: 49900,
  },

  // GROWTH & ANALYTICS (4)
  {
    key: 'promotions',
    name: 'Discounts & Offers',
    description: 'Automated promotional rules, coupons & festival offers',
    category: 'GROWTH & ANALYTICS',
    moduleKey: 'promotions',
    defaultAddonMonthlyPriceMinor: 29900,
  },
  {
    key: 'loyalty_management',
    name: 'Customer Loyalty Management',
    description: 'Points accumulation, reward tiers & redemption at POS',
    category: 'GROWTH & ANALYTICS',
    defaultAddonMonthlyPriceMinor: 29900,
  },
  {
    key: 'advanced_reports',
    name: 'Advanced Reports',
    description: 'Margin, shift audit, day-closing compliance & tax summary exports',
    category: 'GROWTH & ANALYTICS',
    moduleKey: 'reports',
    defaultAddonMonthlyPriceMinor: 34900,
  },
  {
    key: 'advanced_analytics',
    name: 'Sales Analysis & Analytics',
    description: 'Hourly traffic curves, category heatmaps & staff sales performance',
    category: 'GROWTH & ANALYTICS',
    moduleKey: 'sales-analysis',
    defaultAddonMonthlyPriceMinor: 39900,
  },

  // ADMINISTRATION (1)
  {
    key: 'user_branch_management',
    name: 'User & Branch Management',
    description: 'Create store managers, cashiers, branches & role-based module access',
    category: 'ADMINISTRATION',
    moduleKey: 'user-management',
    defaultAddonMonthlyPriceMinor: 24900,
  },
];

export type AddonRequestStatus = 'pending' | 'approved' | 'rejected';

export interface FeatureAddonRequest {
  id: string;
  subscriptionId: string;
  tenantId: string;
  featureKey: string;
  featureName: string;
  planCode: string;
  billingCycle: 'monthly' | 'yearly' | 'custom';
  amountMinor: number;
  status: AddonRequestStatus;
  paymentRef?: string | null;
  notes?: string | null;
  requestedBy?: string | null;
  requestedByName?: string | null;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  rejectionReason?: string | null;
  startDate?: string | null;
  expiryDate?: string | null;
  remainingDays?: number;
  isExpired?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export function getAddonDurationDays(billingCycle?: string | null): number {
  return billingCycle === 'yearly' ? 365 : 30;
}

export function buildFeatureAddonPriceMap(
  overrides?: Record<string, number> | null,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (const f of PLAN_FEATURES) {
    result[f.key] = f.defaultAddonMonthlyPriceMinor;
  }
  if (overrides && typeof overrides === 'object') {
    for (const [k, v] of Object.entries(overrides)) {
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) {
        result[k] = Math.round(n);
      }
    }
  }
  return result;
}

export function getFeatureAddonMonthlyPriceMinor(
  featureKey: string,
  addonPrices?: Record<string, number> | null,
): number {
  if (addonPrices && featureKey in addonPrices) {
    const n = Number(addonPrices[featureKey]);
    if (Number.isFinite(n) && n >= 0) return Math.round(n);
  }
  const def = PLAN_FEATURES.find((f) => f.key === featureKey);
  return def ? def.defaultAddonMonthlyPriceMinor : 0;
}

export interface PlanLimits {
  maxBranches: number;
  maxCounters: number;
  maxManagers: number;
  maxCashiers: number;
  maxProducts: number;
}

export interface SubscriptionPlan {
  id: string;
  code: PlanCode | string;
  name: string;
  description: string;
  monthlyPriceMinor: number;
  yearlyPriceMinor: number;
  proFiveMonthlyPriceMinor?: number | null;
  proFiveYearlyPriceMinor?: number | null;
  durationDays: number;
  features: Record<string, boolean>;
  limits?: PlanLimits;
  active: boolean;
  sortOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface SubscriptionHistoryEntry {
  id: string;
  subscriptionId: string;
  tenantId: string;
  customerUserId?: string | null;
  action: string;
  previousPlanId?: string | null;
  newPlanId?: string | null;
  previousStatus?: string | null;
  newStatus?: string | null;
  billingCycle?: string | null;
  amountMinor: number;
  paymentStatus: string;
  paymentRef?: string | null;
  startDate?: string | null;
  expiryDate?: string | null;
  performedBy?: string | null;
  performedByName?: string | null;
  featureKey?: string | null;
  featureLabel?: string | null;
  notes?: string | null;
  createdAt: string;
  shopName?: string | null;
  planCode?: string | null;
}

export interface AutopaySubscriptionView {
  id: string;
  tenantId: string;
  targetType: 'plan' | 'addon';
  planCode: string;
  proStoreOption?: number | null;
  featureKey?: string | null;
  featureName?: string | null;
  billingCycle: 'monthly' | 'yearly';
  amountMinor: number;
  razorpaySubscriptionId: string;
  razorpayPlanId: string;
  status: string;
  cancelAtCycleEnd: boolean;
  chargeCount: number;
  lastPaymentId?: string | null;
  lastChargedAt?: string | null;
  currentStart?: string | null;
  currentEnd?: string | null;
  shortUrl?: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface CustomerSubscriptionView {
  id: string;
  tenantId: string;
  shopName: string;
  ownerName: string;
  email: string;
  phone: string;
  businessType: string;
  gstin?: string | null;
  stateCode?: string | null;
  planId: string;
  planCode: string;
  planName: string;
  proStoreOption?: number | null;
  requestedPlanId?: string | null;
  requestedPlanCode?: string | null;
  requestedProStoreOption?: number | null;
  requestedBillingCycle?: string | null;
  requestedAt?: string | null;
  billingCycle: BillingCycle;
  startDate: string;
  expiryDate: string;
  remainingDays: number;
  remainingMs?: number;
  status: SubscriptionStatus;
  paymentStatus: PaymentStatus;
  isPaidActive: boolean;
  isExpired: boolean;
  isTrialExpired?: boolean;
  effectiveFeatures: Record<string, boolean>;
  moduleOverrides: Record<string, boolean>;
  limitOverrides: Partial<PlanLimits>;
  addonPriceOverrides?: Record<string, number>;
  effectiveLimits: PlanLimits;
  unlockedCount: number;
  totalFeaturesCount: number;
  addonPrices?: Record<string, number>;
  pendingAddonRequests?: FeatureAddonRequest[];
  addonRequests?: FeatureAddonRequest[];
  autopaySubscriptions?: AutopaySubscriptionView[];
  databaseName?: string | null;
  databaseHost?: string | null;
  provisioningStatus?: string | null;
  provisioningError?: string | null;
  provisionedAt?: string | null;
  branchCount?: number;
  userCount?: number;
  notes?: string | null;
  activatedBy?: string | null;
  activatedByName?: string | null;
  activatedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  history?: SubscriptionHistoryEntry[];
}

export const DEFAULT_PLAN_LIMITS: Record<string, PlanLimits> = {
  STANDARD: {
    maxBranches: 1,
    maxCounters: 3,
    maxManagers: 1,
    maxCashiers: 5,
    maxProducts: 3000,
  },
  PRO: {
    maxBranches: 3,
    maxCounters: 10,
    maxManagers: 5,
    maxCashiers: 20,
    maxProducts: 25000,
  },
  PREMIUM: {
    maxBranches: 999,
    maxCounters: 999,
    maxManagers: 999,
    maxCashiers: 999,
    maxProducts: 999999,
  },
};

export function isUnlimitedPlanLimit(key: keyof PlanLimits, value?: number | null): boolean {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n <= 0) return false;
  return key === 'maxProducts' ? n >= 999999 : n >= 999;
}

export function getPlanLimits(
  planCode?: string | null,
  proStoreOption?: number | null,
  limitOverrides?: Partial<PlanLimits> | null,
): PlanLimits {
  const code = String(planCode || 'STANDARD').trim().toUpperCase();
  const base = { ...(DEFAULT_PLAN_LIMITS[code] || DEFAULT_PLAN_LIMITS.STANDARD) };
  if (code === 'PRO' && (proStoreOption === 3 || proStoreOption === 5)) {
    base.maxBranches = proStoreOption;
  }
  if (limitOverrides && typeof limitOverrides === 'object') {
    for (const k of ['maxBranches', 'maxCounters', 'maxManagers', 'maxCashiers', 'maxProducts'] as const) {
      const val = Number(limitOverrides[k]);
      if (Number.isFinite(val) && val > 0) base[k] = val;
    }
  }
  return base;
}

export const DEFAULT_PLANS: Array<Omit<SubscriptionPlan, 'createdAt' | 'updatedAt'>> = [
  {
    id: 'plan_standard',
    code: 'STANDARD',
    name: 'Standard',
    description: 'Single store POS, inventory, GST billing & up to 3,000 products',
    monthlyPriceMinor: 99900,
    yearlyPriceMinor: 999000,
    durationDays: 30,
    active: true,
    sortOrder: 1,
    features: {
      dashboard: true,
      pos_billing: true,
      items_categories: true,
      phone_scanner: false,
      pos_camera_scanner: false,
      customer_screen: false,
      wholesale_billing: false,
      customers: true,
      barcode_management: true,
      photo_to_excel: false,
      inventory_hub: true,
      multi_branch: false,
      stock_movement_insights: false,
      purchase_management: true,
      supplier_management: true,
      accounts_finance: true,
      expense_management: false,
      gst_filing: false,
      promotions: false,
      loyalty_management: false,
      advanced_reports: false,
      advanced_analytics: false,
      user_branch_management: true,
    },
  },
  {
    id: 'plan_pro',
    code: 'PRO',
    name: 'Pro',
    description: 'Multi-store (3 or 5 branches), AI Invoice OCR, GST 2B & Store Manager controls',
    monthlyPriceMinor: 249900,
    yearlyPriceMinor: 2499000,
    proFiveMonthlyPriceMinor: 349900,
    proFiveYearlyPriceMinor: 3499000,
    durationDays: 30,
    active: true,
    sortOrder: 2,
    features: {
      dashboard: true,
      pos_billing: true,
      items_categories: true,
      phone_scanner: true,
      pos_camera_scanner: true,
      customer_screen: true,
      wholesale_billing: true,
      customers: true,
      barcode_management: true,
      photo_to_excel: true,
      inventory_hub: true,
      multi_branch: true,
      stock_movement_insights: true,
      purchase_management: true,
      supplier_management: true,
      accounts_finance: true,
      expense_management: true,
      gst_filing: true,
      promotions: true,
      loyalty_management: true,
      advanced_reports: true,
      advanced_analytics: true,
      user_branch_management: true,
    },
  },
  {
    id: 'plan_premium',
    name: 'Premium',
    code: 'PREMIUM',
    description: 'Unlimited branches, counters, products, dedicated Neon DB & priority cloud backups',
    monthlyPriceMinor: 499900,
    yearlyPriceMinor: 4999000,
    durationDays: 30,
    active: true,
    sortOrder: 3,
    features: {
      dashboard: true,
      pos_billing: true,
      items_categories: true,
      phone_scanner: true,
      pos_camera_scanner: true,
      customer_screen: true,
      wholesale_billing: true,
      customers: true,
      barcode_management: true,
      photo_to_excel: true,
      inventory_hub: true,
      multi_branch: true,
      stock_movement_insights: true,
      purchase_management: true,
      supplier_management: true,
      accounts_finance: true,
      expense_management: true,
      gst_filing: true,
      promotions: true,
      loyalty_management: true,
      advanced_reports: true,
      advanced_analytics: true,
      user_branch_management: true,
    },
  },
];

export const PRO_FIVE_STORE_SURCHARGE_MONTHLY_MINOR = 100000; // +₹1,000/mo (₹2,499 -> ₹3,499)
export const PRO_FIVE_STORE_SURCHARGE_YEARLY_MINOR = 1000000; // +₹10,000/yr (₹24,990 -> ₹34,990)

export function getPlanPriceMinor(
  plan: {
    code?: string | null;
    monthlyPriceMinor?: number | null;
    yearlyPriceMinor?: number | null;
    proFiveMonthlyPriceMinor?: number | null;
    proFiveYearlyPriceMinor?: number | null;
  } | null | undefined,
  billingCycle: 'monthly' | 'yearly' | 'custom',
  proStoreOption?: number | null,
): number {
  const code = String(plan?.code || 'STANDARD').trim().toUpperCase();
  const base =
    billingCycle === 'yearly'
      ? Number(plan?.yearlyPriceMinor ?? 0)
      : Number(plan?.monthlyPriceMinor ?? 0);
  if (code === 'PRO' && Number(proStoreOption) === 5) {
    const customFive =
      billingCycle === 'yearly'
        ? Number(plan?.proFiveYearlyPriceMinor ?? 0)
        : Number(plan?.proFiveMonthlyPriceMinor ?? 0);
    if (Number.isFinite(customFive) && customFive > 0) {
      return Math.round(customFive);
    }
    return base + (billingCycle === 'yearly' ? PRO_FIVE_STORE_SURCHARGE_YEARLY_MINOR : PRO_FIVE_STORE_SURCHARGE_MONTHLY_MINOR);
  }
  return base;
}

/** Tabs that remain accessible even when a subscription is expired or pending payment. */
export const ALWAYS_ACCESSIBLE_TABS = new Set<string>(['settings', 'subscription']);

export function isTabAlwaysAccessible(tab?: string | null): boolean {
  const key = String(tab || '').trim().toLowerCase();
  return ALWAYS_ACCESSIBLE_TABS.has(key);
}

export function isSubscriptionAccessRestricted(
  sub?: Pick<CustomerSubscriptionView, 'status' | 'isExpired' | 'isPaidActive'> | null,
): boolean {
  if (!sub) return false;
  if (
    sub.status === 'suspended' ||
    sub.status === 'cancelled' ||
    sub.status === 'expired' ||
    sub.status === 'pending_payment' ||
    sub.status === 'provisioning_failed' ||
    sub.isExpired
  ) {
    return true;
  }
  return sub.isPaidActive === false;
}
