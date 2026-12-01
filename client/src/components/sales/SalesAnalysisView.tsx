import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import type {
  SalesAnalysisData,
  SalesOverviewPoint,
  DaywiseSalesRow,
  CategorySalesItem,
} from '../../api.ts';
import { fetchSalesAnalysis, scheduleDailySalesReportEmail, fetchScheduledDailySalesReportEmail } from '../../api.ts';
import { AnimatedCounter } from '../common/AnimatedCounter.tsx';
import {
  PulseBar,
  EqualizerChart,
  SplineChartLoader,
  DonutLoader,
  HeatmapLoader,
  SectionCard,
  KPICard,
  PaymentModesReal,
} from './SalesLoaders.tsx';
import './SalesLoaders.css';
import './SalesAnalysisView.css';
import { useDelayedLoading } from '../../hooks/useDelayedLoading.ts';

interface SalesAnalysisViewProps {
  userRole?: string;
  shopName?: string;
  selectedBranch?: string;
  onNavigateToInvoices?: (searchDate?: string) => void;
  showToast?: (msg: string) => void;
}

type MetricToggle = 'sales' | 'bills' | 'profit' | 'avg_bill';
type DatePreset = 'today' | '7d' | '30d' | 'this_month' | '90d' | 'custom';
type ComparePreset = 'previous_period' | 'same_period_last_month' | 'none';
type GroupingPreset = 'day' | 'week' | 'month';

/** Indian number formatter with paise support */
export function formatRupees(minor: number | undefined | null, includeDecimals = false): string {
  if (minor === undefined || minor === null || isNaN(minor)) return '₹0';
  const val = minor / 100;
  if (includeDecimals) {
    return '₹' + val.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return '₹' + Math.round(val).toLocaleString('en-IN');
}

/** Formatter for compact rupee numbers in charts & axis (e.g. ₹0, ₹5k, ₹50k, ₹1.2L, ₹1Cr) */
function formatCompactRupees(minor: number): string {
  const r = minor / 100;
  if (r === 0) return '₹0';
  const absR = Math.abs(r);
  if (absR >= 10000000) {
    const cr = r / 10000000;
    return `₹${cr % 1 === 0 ? cr.toFixed(0) : cr.toFixed(1)}Cr`;
  }
  if (absR >= 100000) {
    const l = r / 100000;
    return `₹${l % 1 === 0 ? l.toFixed(0) : l.toFixed(1)}L`;
  }
  if (absR >= 1000) {
    const k = r / 1000;
    return `₹${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}k`;
  }
  return `₹${Math.round(r)}`;
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatDMMM(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const day = parseInt(parts[2], 10);
    const mIdx = parseInt(parts[1], 10) - 1;
    if (mIdx >= 0 && mIdx < 12) {
      return `${day} ${MONTHS_SHORT[mIdx]}`;
    }
  }
  const d = new Date(dateStr + 'T12:00:00Z');
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
}

function formatDMMMYYYY(dateStr: string): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const year = parts[0];
    const mIdx = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const month = MONTHS_SHORT[mIdx] || 'Sep';
    return `${day} ${month} ${year}`;
  }
  const d = new Date(dateStr + 'T12:00:00Z');
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Compute nice tick steps (1, 2, 5 x 10^n) with ~15% headroom starting at 0 */
function getNiceTicks(
  rawMax: number,
  isCount: boolean,
): { maxValue: number; ticks: number[] } {
  if (rawMax <= 0) {
    if (isCount) {
      return { maxValue: 5, ticks: [0, 1, 2, 3, 4, 5] };
    }
    // ₹0 to ₹1k in minor units
    return { maxValue: 100000, ticks: [0, 25000, 50000, 75000, 100000] };
  }

  const targetCeiling = rawMax * 1.15;

  if (isCount) {
    const rawStep = Math.max(1, targetCeiling / 5);
    const exponent = Math.floor(Math.log10(rawStep));
    const power = Math.pow(10, Math.max(0, exponent));
    const fraction = rawStep / power;

    let niceFraction = 1;
    if (fraction <= 1.2) niceFraction = 1;
    else if (fraction <= 2.2) niceFraction = 2;
    else if (fraction <= 3.8) niceFraction = exponent >= 1 ? 2.5 : 2;
    else if (fraction <= 7.5) niceFraction = 5;
    else niceFraction = 10;

    const step = Math.max(1, Math.round(niceFraction * power));
    let maxValue = Math.ceil(targetCeiling / step) * step;
    if (maxValue / step < 4) {
      maxValue = step * 4;
    }

    const ticks: number[] = [];
    for (let t = 0; t <= maxValue + step * 0.001; t += step) {
      ticks.push(Math.round(t));
    }
    return { maxValue: ticks[ticks.length - 1], ticks };
  } else {
    const rawMaxRupees = rawMax / 100;
    const targetCeilingRupees = rawMaxRupees * 1.15;
    const rawStepRupees = Math.max(1, targetCeilingRupees / 5);
    const exponent = Math.floor(Math.log10(rawStepRupees));
    const power = Math.pow(10, Math.max(0, exponent));
    const fraction = rawStepRupees / power;

    let niceFraction = 1;
    if (fraction <= 1.2) niceFraction = 1;
    else if (fraction <= 2.2) niceFraction = 2;
    else if (fraction <= 3.8) niceFraction = 2.5;
    else if (fraction <= 7.5) niceFraction = 5;
    else niceFraction = 10;

    const stepRupees = niceFraction * power;
    let maxRupees = Math.ceil(targetCeilingRupees / stepRupees) * stepRupees;
    if (maxRupees / stepRupees < 4) {
      maxRupees = stepRupees * 4;
    }

    const stepMinor = Math.round(stepRupees * 100);
    const maxMinor = Math.round(maxRupees * 100);
    const ticks: number[] = [];
    for (let t = 0; t <= maxMinor + stepMinor * 0.001; t += stepMinor) {
      ticks.push(Math.round(t));
    }
    return { maxValue: ticks[ticks.length - 1], ticks };
  }
}

/** Fritsch-Carlson monotone cubic spline interpolation path */
function buildMonotoneCubicPath(points: { x: number; y: number }[]): string {
  const n = points.length;
  if (n === 0) return '';
  if (n === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (n === 2) {
    return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)} L ${points[1].x.toFixed(1)} ${points[1].y.toFixed(1)}`;
  }

  const dx: number[] = new Array(n - 1);
  const dy: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x;
    dy[i] = points[i + 1].y - points[i].y;
    slopes[i] = dx[i] === 0 ? 0 : dy[i] / dx[i];
  }

  const m: number[] = new Array(n);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      m[i] = 0;
    } else {
      m[i] = (slopes[i - 1] + slopes[i]) / 2;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / slopes[i];
      const beta = m[i + 1] / slopes[i];
      if (alpha < 0) m[i] = 0;
      if (beta < 0) m[i + 1] = 0;
      const hypot = Math.hypot(alpha, beta);
      if (hypot > 3) {
        const tau = 3 / hypot;
        m[i] = tau * alpha * slopes[i];
        m[i + 1] = tau * beta * slopes[i];
      }
    }
  }

  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const cp1x = points[i].x + dx[i] / 3;
    const cp1y = points[i].y + (m[i] * dx[i]) / 3;
    const cp2x = points[i + 1].x - dx[i] / 3;
    const cp2y = points[i + 1].y - (m[i + 1] * dx[i]) / 3;
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${points[i + 1].x.toFixed(1)} ${points[i + 1].y.toFixed(1)}`;
  }

  return path;
}

/** Get today's date in Asia/Kolkata timezone */
function getTodayKolkataYMD(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value || '2026';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

/** Add days to YYYY-MM-DD string */
function addDaysYMD(ymd: string, days: number): string {
  const d = new Date(ymd + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/* ==========================================================================
   MODERN VECTOR SVG ICONS FOR SALES ANALYSIS
   ========================================================================== */

const AnalyticsHeaderIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#14453E" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
    <line x1="2" y1="20" x2="22" y2="20" />
  </svg>
);

const DownloadCloudIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const PrinterIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 6 2 18 2 18 9" />
    <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
    <rect x="6" y="14" width="12" height="8" />
  </svg>
);

const MailReportIcon = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
  </svg>
);

const StoreIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m2 7 4.41-4.41A2 2 0 0 1 7.83 2h8.34a2 2 0 0 1 1.42.59L22 7" />
    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
    <path d="M15 22v-4a2 2 0 0 0-2-2h-2a2 2 0 0 0-2 2v4" />
    <path d="M2 7h20" />
  </svg>
);

const TagFilterIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m20.59 13.41-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
    <line x1="7" y1="7" x2="7.01" y2="7" />
  </svg>
);

const UserFilterIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
    <circle cx="12" cy="7" r="4" />
  </svg>
);

const CalendarIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

const GitCompareIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="18" cy="18" r="3" />
    <circle cx="6" cy="6" r="3" />
    <path d="M13 6h3a2 2 0 0 1 2 2v7" />
    <path d="M11 18H8a2 2 0 0 1-2-2V9" />
  </svg>
);

const ChevronDownIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

const NetSalesIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="1" x2="12" y2="23" />
    <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
  </svg>
);

const BillsReceiptIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1z" />
    <line x1="8" y1="8" x2="16" y2="8" />
    <line x1="8" y1="12" x2="16" y2="12" />
    <line x1="8" y1="16" x2="12" y2="16" />
  </svg>
);

const AvgBillIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
    <path d="M3 6h18" />
    <path d="M16 10a4 4 0 0 1-8 0" />
  </svg>
);

const GrossProfitIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="m16 8-8 8" />
    <circle cx="9" cy="9" r="1" />
    <circle cx="15" cy="15" r="1" />
  </svg>
);

const ReturnsRefundIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="1 4 1 10 7 10" />
    <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
  </svg>
);

const GstShieldIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const TrendUpIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="17 7 17 17 7 17" transform="rotate(-45 12 12)" />
  </svg>
);

const TrendDownIcon = () => (
  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="17 7 17 17 7 17" transform="rotate(45 12 12)" />
  </svg>
);

const OverviewChartIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
  </svg>
);

const EmptyChartIllustration = () => (
  <svg width="56" height="56" viewBox="0 0 64 64" fill="none" style={{ opacity: 0.6 }}>
    <rect x="8" y="12" width="48" height="40" rx="8" stroke="#c9dad6" strokeWidth="2" strokeDasharray="4 4" />
    <path d="M16 42l10-14 8 8 14-16" stroke="#6d4aff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="16" cy="42" r="3" fill="#6d4aff" />
    <circle cx="26" cy="28" r="3" fill="#6d4aff" />
    <circle cx="34" cy="36" r="3" fill="#6d4aff" />
    <circle cx="48" cy="20" r="3" fill="#6d4aff" />
  </svg>
);

const PieChartCategoryIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
    <path d="M22 12A10 10 0 0 0 12 2v10z" />
  </svg>
);

const ChevronRightMini = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

const ClockHeatmapIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <polyline points="12 6 12 12 16 14" />
  </svg>
);

const FlamePeakIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
  </svg>
);

const WalletPaymentIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M21 12V7H5a2 2 0 0 1 0-4h14v4" />
    <path d="M3 5v14a2 2 0 0 0 2 2h16v-5" />
    <path d="M18 12a2 2 0 0 0 0 4h4v-4Z" />
  </svg>
);

const PhoneUpiIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
    <line x1="12" y1="18" x2="12.01" y2="18" />
  </svg>
);

const BanknoteCashIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="6" width="20" height="12" rx="2" />
    <circle cx="12" cy="12" r="2" />
    <path d="M6 12h.01M18 12h.01" />
  </svg>
);

const CreditCardIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
    <line x1="1" y1="10" x2="23" y2="10" />
  </svg>
);

const BookKhataIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
  </svg>
);



const SparklesInsightIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
  </svg>
);

const CalendarTableIcon = () => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <line x1="3" y1="14" x2="21" y2="14" />
    <line x1="3" y1="18" x2="21" y2="18" />
    <line x1="9" y1="10" x2="9" y2="22" />
    <line x1="15" y1="10" x2="15" y2="22" />
  </svg>
);

const FileSpreadsheetIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
    <line x1="8" y1="13" x2="16" y2="13" />
    <line x1="8" y1="17" x2="16" y2="17" />
    <line x1="10" y1="9" x2="8" y2="9" />
  </svg>
);

const CloseModalIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

const FilterFunnelIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  </svg>
);

const MoreDotsIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="12" cy="5" r="1.75" />
    <circle cx="12" cy="12" r="1.75" />
    <circle cx="12" cy="19" r="1.75" />
  </svg>
);

const DotMatrixBarIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
    <line x1="2" y1="20" x2="22" y2="20" />
  </svg>
);

const AreaSplineIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 17l6-6 4 4 8-8" />
  </svg>
);



const CategoryDonutIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <path d="M12 2a10 10 0 0 1 10 10h-6a4 4 0 0 0-4-4V2z" />
  </svg>
);

/** Micro sparkline vertical bars for KPI cards */
const MicroSparkBars: React.FC<{
  values: number[];
  color: string;
}> = ({ values, color }) => {
  const count = 6;
  const normalized = values && values.length > 0
    ? (values.length >= count ? values.slice(-count) : [...Array(count - values.length).fill(values[0] || 10), ...values])
    : [20, 35, 25, 45, 60, 50];
  const max = Math.max(...normalized, 1);

  return (
    <div className="micro-spark-container" aria-hidden="true">
      {normalized.map((val, idx) => {
        const heightPct = Math.max(20, Math.min(100, Math.round((val / max) * 100)));
        const opacity = 0.35 + (idx / (count - 1)) * 0.65;
        return (
          <div
            key={idx}
            className="micro-spark-bar"
            style={{
              height: `${heightPct}%`,
              background: color,
              opacity,
              animationDelay: `${idx * 45}ms`,
            }}
          />
        );
      })}
    </div>
  );
};

/** Aggregate dense series into even buckets without dropping any days' totals */
function bucketOverviewSeries(series: SalesOverviewPoint[], maxBuckets = 12): SalesOverviewPoint[] {
  if (!series || series.length === 0) return [];
  if (series.length <= 14) return series;
  const bucketCount = Math.min(maxBuckets, series.length);
  const result: SalesOverviewPoint[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const start = Math.floor((i * series.length) / bucketCount);
    const end = Math.floor(((i + 1) * series.length) / bucketCount);
    const slice = series.slice(start, Math.max(start + 1, end));
    const salesMinor = slice.reduce((acc, p) => acc + (Number(p.salesMinor) || 0), 0);
    const billsCount = slice.reduce((acc, p) => acc + (Number(p.billsCount) || 0), 0);
    const grossProfitMinor = slice.reduce((acc, p) => acc + (Number(p.grossProfitMinor) || 0), 0);
    const first = slice[0];
    const last = slice[slice.length - 1];
    result.push({
      date: last.date,
      label: slice.length > 1 ? `${formatDMMM(first.date)}–${formatDMMM(last.date)}` : (first.label || formatDMMM(first.date)),
      weekday: first.weekday,
      salesMinor,
      billsCount,
      grossProfitMinor,
      avgBillMinor: billsCount > 0 ? Math.round(salesMinor / billsCount) : 0,
    });
  }
  return result;
}

/** Inspirational Beaded / Dot-Matrix Stacked Bar Chart */
const BeadedDotMatrixBarChart: React.FC<{
  series: SalesOverviewPoint[];
  metricKey: 'salesMinor' | 'billsCount' | 'grossProfitMinor';
  totalValueFormatted: string;
  trendText?: string;
  isTrendPositive?: boolean;
}> = ({ series, metricKey, totalValueFormatted, trendText, isTrendPositive = true }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const displayPoints = useMemo(() => bucketOverviewSeries(series, 12), [series]);

  const rawValues = displayPoints.map((p) => Number(p[metricKey] || 0));
  const rawMax = Math.max(...rawValues, 100);
  const nice = getNiceTicks(rawMax, metricKey === 'billsCount');
  const maxValue = nice.maxValue;

  const width = 580;
  const height = 240;
  const padLeft = 45;
  const padRight = 20;
  const padTop = 15;
  const padBottom = 30;

  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const colCount = displayPoints.length;
  const dotsPerCol = 8;
  const dotRadius = 5.5;

  const hoveredPt = hoveredIdx !== null ? displayPoints[hoveredIdx] : null;

  const chartAnimKey = useMemo(() => {
    return `${colCount}-${metricKey}-${displayPoints[0]?.date || ''}-${displayPoints[colCount - 1]?.date || ''}`;
  }, [colCount, metricKey, displayPoints]);

  return (
    <div className="inspire-chart-card">
      <div className="inspire-card-header">
        <div className="inspire-header-title-box">
          <div className="inspire-header-icon theme-teal">
            <DotMatrixBarIcon />
          </div>
          <div>
            <h3 className="inspire-card-title">Revenue Over Time</h3>
          </div>
        </div>
        <div className="inspire-header-actions">
          <button type="button" className="inspire-more-btn" title="More options">
            <MoreDotsIcon />
          </button>
        </div>
      </div>

      <div className="inspire-stat-row">
        <span className="inspire-big-metric mono">
          {metricKey === 'billsCount' ? (
            <AnimatedCounter
              value={series.reduce((acc, p) => acc + (p.billsCount || 0), 0)}
              triggerKey={series}
            />
          ) : (
            <AnimatedCounter
              value={series.reduce((acc, p) => acc + (Number(p[metricKey]) || 0), 0)}
              formatter={(v) => formatRupees(v)}
              triggerKey={series}
            />
          )}
        </span>
        {trendText && (
          <span className={`inspire-trend-pill ${isTrendPositive ? 'positive' : 'negative'}`}>
            {isTrendPositive ? <TrendUpIcon /> : <TrendDownIcon />}
            <span>{trendText}</span>
          </span>
        )}
      </div>

      <div className="inspire-svg-chart-wrap" style={{ position: 'relative' }}>
        <svg
          key={`bar-chart-${chartAnimKey}`}
          viewBox={`0 0 ${width} ${height}`}
          className="inspire-svg-canvas"
          preserveAspectRatio="none"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {/* Horizontal Grid lines & Y-axis labels */}
          {nice.ticks.map((tickVal, tIdx) => {
            const y = padTop + chartH - (tickVal / maxValue) * chartH;
            const labelStr = metricKey === 'billsCount' ? tickVal.toString() : formatCompactRupees(tickVal);
            return (
              <g key={tIdx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#eef5f3"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="#94a9a5"
                  fontFamily="Inter, sans-serif"
                >
                  {labelStr}
                </text>
              </g>
            );
          })}

          {/* Dot Matrix Beaded Columns */}
          {displayPoints.map((pt, cIdx) => {
            const cx = padLeft + (cIdx / Math.max(1, colCount - 1)) * chartW;
            const val = Number(pt[metricKey] || 0);
            const ratio = Math.max(0, Math.min(1, val / maxValue));
            const activeDots = val > 0 ? Math.max(1, Math.min(dotsPerCol, Math.round(ratio * dotsPerCol))) : 0;
            const isHovered = hoveredIdx === cIdx;

            return (
              <g
                key={cIdx}
                className="dot-matrix-col-group"
                onMouseEnter={() => setHoveredIdx(cIdx)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x={cx - (chartW / Math.max(1, colCount)) / 2}
                  y={padTop}
                  width={chartW / Math.max(1, colCount)}
                  height={chartH}
                  fill={isHovered ? 'rgba(99, 102, 241, 0.05)' : 'transparent'}
                  rx="6"
                />

                {Array.from({ length: dotsPerCol }).map((_, dIdx) => {
                  const cy = padTop + chartH - (dIdx / (dotsPerCol - 1)) * chartH;
                  const isActive = dIdx < activeDots;
                  return (
                    <circle
                      key={dIdx}
                      className={`beaded-bar-dot ${isActive ? 'active-bead' : 'inactive-bead'}`}
                      cx={cx}
                      cy={cy}
                      r={isHovered && isActive ? dotRadius * 1.15 : dotRadius}
                      fill={isActive ? (isHovered ? '#0F322E' : '#14453E') : '#dde9e6'}
                      opacity={isActive ? 0.95 : 0.45}
                      style={{
                        animationDelay: `${cIdx * 35 + dIdx * 25}ms`,
                        transition: 'all 0.18s cubic-bezier(0.16, 1, 0.3, 1)',
                      }}
                    />
                  );
                })}

                <text
                  x={cx}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight={isHovered ? '700' : '500'}
                  fill={isHovered ? '#10302c' : '#94a9a5'}
                >
                  {pt.label || formatDMMM(pt.date)}
                </text>
              </g>
            );
          })}
        </svg>

        {hoveredPt && hoveredIdx !== null && (
          <div
            className="inspire-floating-tooltip"
            style={{
              left: `${((padLeft + (hoveredIdx / Math.max(1, colCount - 1)) * chartW) / width) * 100}%`,
              top: '25%',
              transform: 'translate(-50%, -100%)',
            }}
          >
            <div className="tooltip-date-header">
              {hoveredPt.label && hoveredPt.label.includes('–') ? hoveredPt.label : formatDMMMYYYY(hoveredPt.date)}
            </div>
            <div className="tooltip-val-row">
              <span className="tooltip-dot" style={{ background: '#14453E' }} />
              <span className="tooltip-metric-label">Sales:</span>
              <strong className="mono">{formatRupees(hoveredPt.salesMinor)}</strong>
            </div>
            <div className="tooltip-sub-info">{hoveredPt.billsCount} bills generated</div>
          </div>
        )}
      </div>
    </div>
  );
};

/** Inspirational Dual Spline Curve Area Chart */
const DualSplineAreaChart: React.FC<{
  series: SalesOverviewPoint[];
  totalValueFormatted: string;
  trendText?: string;
  isTrendPositive?: boolean;
}> = ({ series, totalValueFormatted, trendText, isTrendPositive = true }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const displayPoints = useMemo(() => bucketOverviewSeries(series, 12), [series]);

  const maxVal = Math.max(
    ...displayPoints.map((p) => Math.max(p.salesMinor, p.grossProfitMinor)),
    100
  );
  const nice = getNiceTicks(maxVal, false);
  const maxValue = nice.maxValue;

  const width = 580;
  const height = 240;
  const padLeft = 45;
  const padRight = 20;
  const padTop = 15;
  const padBottom = 30;

  const chartW = width - padLeft - padRight;
  const chartH = height - padTop - padBottom;
  const colCount = displayPoints.length;

  const pointsSales = displayPoints.map((pt, idx) => ({
    x: padLeft + (idx / Math.max(1, colCount - 1)) * chartW,
    y: padTop + chartH - (pt.salesMinor / maxValue) * chartH,
  }));

  const pointsProfit = displayPoints.map((pt, idx) => ({
    x: padLeft + (idx / Math.max(1, colCount - 1)) * chartW,
    y: padTop + chartH - (pt.grossProfitMinor / maxValue) * chartH,
  }));

  const salesPath = buildMonotoneCubicPath(pointsSales);
  const profitPath = buildMonotoneCubicPath(pointsProfit);

  const baselineY = padTop + chartH;
  const salesAreaPath = pointsSales.length > 0
    ? `${salesPath} L ${pointsSales[pointsSales.length - 1].x} ${baselineY} L ${pointsSales[0].x} ${baselineY} Z`
    : '';
  const profitAreaPath = pointsProfit.length > 0
    ? `${profitPath} L ${pointsProfit[pointsProfit.length - 1].x} ${baselineY} L ${pointsProfit[0].x} ${baselineY} Z`
    : '';

  const hoveredPt = hoveredIdx !== null ? displayPoints[hoveredIdx] : null;

  const chartAnimKey = useMemo(() => {
    return `${displayPoints.length}-${displayPoints[0]?.date || ''}-${displayPoints[displayPoints.length - 1]?.date || ''}`;
  }, [displayPoints]);

  return (
    <div className="inspire-chart-card">
      <div className="inspire-card-header">
        <div className="inspire-header-title-box">
          <div className="inspire-header-icon theme-blue">
            <AreaSplineIcon />
          </div>
          <div>
            <h3 className="inspire-card-title">Revenue Breakdown</h3>
          </div>
        </div>
        <div className="inspire-header-actions">
          <button type="button" className="inspire-more-btn" title="More options">
            <MoreDotsIcon />
          </button>
        </div>
      </div>

      <div className="inspire-stat-row">
        <span className="inspire-big-metric mono">
          <AnimatedCounter
            value={series.reduce((acc, p) => acc + (p.grossProfitMinor || 0), 0)}
            formatter={(v) => formatRupees(v)}
            triggerKey={series}
          />
        </span>
        {trendText && (
          <span className={`inspire-trend-pill ${isTrendPositive ? 'positive' : 'negative'}`}>
            {isTrendPositive ? <TrendUpIcon /> : <TrendDownIcon />}
            <span>{trendText}</span>
          </span>
        )}
      </div>

      <div className="inspire-svg-chart-wrap" style={{ position: 'relative' }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="inspire-svg-canvas"
          preserveAspectRatio="none"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          <defs>
            <linearGradient id="inspireSalesArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#14453E" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#14453E" stopOpacity="0.0" />
            </linearGradient>
            <linearGradient id="inspireProfitArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#416C66" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#416C66" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {nice.ticks.map((tickVal, tIdx) => {
            const y = padTop + chartH - (tickVal / maxValue) * chartH;
            return (
              <g key={tIdx}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="#eef5f3"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="#94a9a5"
                >
                  {formatCompactRupees(tickVal)}
                </text>
              </g>
            );
          })}

          {salesAreaPath && (
            <path
              key={`sales-area-${chartAnimKey}`}
              className="inspire-spline-area sales-area"
              d={salesAreaPath}
              fill="url(#inspireSalesArea)"
            />
          )}
          {profitAreaPath && (
            <path
              key={`profit-area-${chartAnimKey}`}
              className="inspire-spline-area profit-area"
              d={profitAreaPath}
              fill="url(#inspireProfitArea)"
            />
          )}

          {salesPath && (
            <path
              key={`sales-line-${chartAnimKey}`}
              className="inspire-spline-line sales-line"
              d={salesPath}
              fill="none"
              stroke="#14453E"
              strokeWidth="2.4"
              strokeLinecap="round"
              pathLength="100"
            />
          )}
          {profitPath && (
            <path
              key={`profit-line-${chartAnimKey}`}
              className="inspire-spline-line profit-line"
              d={profitPath}
              fill="none"
              stroke="#416C66"
              strokeWidth="2.4"
              strokeLinecap="round"
              pathLength="100"
            />
          )}

          {displayPoints.map((pt, cIdx) => {
            const cx = padLeft + (cIdx / Math.max(1, colCount - 1)) * chartW;
            const isHovered = hoveredIdx === cIdx;
            return (
              <g
                key={cIdx}
                onMouseEnter={() => setHoveredIdx(cIdx)}
                style={{ cursor: 'pointer' }}
              >
                <rect
                  x={cx - (chartW / Math.max(1, colCount)) / 2}
                  y={padTop}
                  width={chartW / Math.max(1, colCount)}
                  height={chartH}
                  fill="transparent"
                />
                <text
                  x={cx}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight={isHovered ? '700' : '500'}
                  fill={isHovered ? '#10302c' : '#94a9a5'}
                >
                  {pt.label || formatDMMM(pt.date)}
                </text>
              </g>
            );
          })}

          {hoveredIdx !== null && pointsSales[hoveredIdx] && pointsProfit[hoveredIdx] && (
            <g>
              <line
                x1={pointsSales[hoveredIdx].x}
                y1={padTop}
                x2={pointsSales[hoveredIdx].x}
                y2={padTop + chartH}
                stroke="#94a9a5"
                strokeWidth="1.2"
                strokeDasharray="2 2"
              />
              <circle
                cx={pointsSales[hoveredIdx].x}
                cy={pointsSales[hoveredIdx].y}
                r="5"
                fill="#14453E"
                stroke="#ffffff"
                strokeWidth="2.5"
              />
              <circle
                cx={pointsProfit[hoveredIdx].x}
                cy={pointsProfit[hoveredIdx].y}
                r="5"
                fill="#416C66"
                stroke="#ffffff"
                strokeWidth="2.5"
              />
            </g>
          )}
        </svg>

        {hoveredPt && hoveredIdx !== null && (
          <div
            className="inspire-floating-tooltip glass-tooltip"
            style={{
              left: `${((padLeft + (hoveredIdx / Math.max(1, colCount - 1)) * chartW) / width) * 100}%`,
              top: '20%',
              transform: 'translate(-50%, -100%)',
            }}
          >
            <div className="tooltip-date-header">
              {hoveredPt.label && hoveredPt.label.includes('–') ? hoveredPt.label : formatDMMMYYYY(hoveredPt.date)}
            </div>
            <div className="tooltip-legend-row">
              <span className="tooltip-dot" style={{ background: '#14453E' }} />
              <span className="tooltip-metric-label">Net Sales</span>
              <span className="tooltip-metric-val mono">{formatRupees(hoveredPt.salesMinor)}</span>
            </div>
            <div className="tooltip-legend-row">
              <span className="tooltip-dot" style={{ background: '#416C66' }} />
              <span className="tooltip-metric-label">Gross Profit</span>
              <span className="tooltip-metric-val mono">{formatRupees(hoveredPt.grossProfitMinor)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};



const COLORFUL_CATEGORY_PALETTE = [
  '#6366F1', // Indigo / Purple
  '#10B981', // Emerald Green
  '#F59E0B', // Amber
  '#3B82F6', // Royal Blue
  '#EC4899', // Rose Pink
  '#06B6D4', // Cyan
  '#8B5CF6', // Violet
  '#F97316', // Orange
  '#647A77', // Slate / Others
];

const getCategoryColor = (cat: { color?: string; category?: string }, idx: number): string => {
  if (
    cat.color &&
    !cat.color.startsWith('#3B') &&
    !cat.color.startsWith('#4E') &&
    !cat.color.startsWith('#633') &&
    !cat.color.startsWith('#7B4') &&
    !cat.color.startsWith('#945') &&
    !cat.color.startsWith('#AD7') &&
    !cat.color.startsWith('#C48')
  ) {
    return cat.color;
  }
  return COLORFUL_CATEGORY_PALETTE[idx % COLORFUL_CATEGORY_PALETTE.length];
};

/** Inspirational Segmented Donut Chart & Category Legend */
const CategorySalesDonutCard: React.FC<{
  categories: CategorySalesItem[];
  totalCatSalesMinor: number;
}> = ({ categories, totalCatSalesMinor }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const cx = 95;
  const cy = 95;
  const outerR = 76;
  const innerR = 52;

  const donutAnimKey = useMemo(() => {
    return `${categories?.length || 0}-${totalCatSalesMinor}`;
  }, [categories, totalCatSalesMinor]);

  const arcs = useMemo(() => {
    let currentAngle = 0;
    const items = categories && categories.length > 0 ? categories : [
      { category: 'No Data', netSalesMinor: 0, sharePct: 100, billsCount: 0, color: '#dde9e6' }
    ];

    return items.map((cat, idx) => {
      const share = Math.max(1, cat.sharePct || 1);
      const angleSweep = (share / 100) * 360;
      const startAngle = currentAngle;
      const endAngle = currentAngle + Math.max(2, angleSweep - (items.length > 1 ? 2.5 : 0));
      currentAngle += angleSweep;

      const startRad = ((startAngle - 90) * Math.PI) / 180;
      const endRad = ((endAngle - 90) * Math.PI) / 180;
      const midRad = (((startAngle + endAngle) / 2 - 90) * Math.PI) / 180;

      const x1 = cx + outerR * Math.cos(startRad);
      const y1 = cy + outerR * Math.sin(startRad);
      const x2 = cx + outerR * Math.cos(endRad);
      const y2 = cy + outerR * Math.sin(endRad);

      const x3 = cx + innerR * Math.cos(endRad);
      const y3 = cy + innerR * Math.sin(endRad);
      const x4 = cx + innerR * Math.cos(startRad);
      const y4 = cy + innerR * Math.sin(startRad);

      const largeArc = angleSweep > 180 ? 1 : 0;
      const pathD = `M ${x1} ${y1} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2} ${y2} L ${x3} ${y3} A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4} ${y4} Z`;

      const labelX = cx + (outerR + 13) * Math.cos(midRad);
      const labelY = cy + (outerR + 13) * Math.sin(midRad);

      return {
        ...cat,
        idx,
        pathD,
        labelX,
        labelY,
        share,
      };
    });
  }, [categories]);

  return (
    <div className="inspire-chart-card">
      <div className="inspire-card-header">
        <div className="inspire-header-title-box">
          <div className="inspire-header-icon theme-indigo">
            <CategoryDonutIcon />
          </div>
          <div>
            <h3 className="inspire-card-title">Sales by Category</h3>
          </div>
        </div>
        <div className="inspire-header-actions">
          <button type="button" className="inspire-more-btn" title="More options">
            <MoreDotsIcon />
          </button>
        </div>
      </div>

      <div className="inspire-donut-wrap">
        <div className="donut-chart-box">
          <svg viewBox="0 0 190 190" className="donut-svg-canvas">
            {arcs.map((arc) => {
              const isHovered = hoveredIdx === arc.idx;
              const color = getCategoryColor(arc, arc.idx);
              return (
                <path
                  key={`arc-${donutAnimKey}-${arc.idx}`}
                  className="inspire-donut-slice"
                  d={arc.pathD}
                  fill={color}
                  opacity={hoveredIdx === null || isHovered ? 1 : 0.45}
                  style={{
                    transformOrigin: '95px 95px',
                    transform: isHovered ? 'scale(1.05)' : 'scale(1)',
                    transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                    animationDelay: `${arc.idx * 75}ms`,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={() => setHoveredIdx(arc.idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                />
              );
            })}

            {arcs.map((arc) => {
              if (arc.share < 12) return null;
              return (
                <text
                  key={`lbl-${donutAnimKey}-${arc.idx}`}
                  className="donut-slice-label"
                  x={arc.labelX}
                  y={arc.labelY}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="9.5"
                  fontWeight="700"
                  fill="#4a625f"
                  style={{ animationDelay: `${arcs.length * 75 + 160}ms` }}
                >
                  {arc.share}%
                </text>
              );
            })}
          </svg>

          {/* Central Total KPI with Count-up animation or Hovered Category Info */}
          <div
            className="donut-center-overlay"
            style={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              textAlign: 'center',
              pointerEvents: 'none',
              width: '90px',
            }}
          >
            {hoveredIdx !== null && arcs[hoveredIdx] ? (
              <>
                <div
                  style={{
                    fontSize: '0.62rem',
                    fontWeight: 700,
                    color: getCategoryColor(arcs[hoveredIdx], hoveredIdx),
                    letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                  title={arcs[hoveredIdx].category}
                >
                  {arcs[hoveredIdx].category}
                </div>
                <div
                  style={{
                    fontSize: '0.86rem',
                    fontWeight: 800,
                    color: '#10302c',
                    marginTop: '1px',
                  }}
                  className="mono"
                >
                  {formatRupees(arcs[hoveredIdx].netSalesMinor)}
                </div>
                <div style={{ fontSize: '0.65rem', fontWeight: 700, color: '#647a77' }}>
                  {arcs[hoveredIdx].share}%
                </div>
              </>
            ) : (
              <>
                <div style={{ fontSize: '0.64rem', fontWeight: 700, color: '#647a77', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                  TOTAL
                </div>
                <div style={{ fontSize: '0.86rem', fontWeight: 800, color: '#10302c', marginTop: '1px' }} className="mono">
                  <AnimatedCounter
                    value={totalCatSalesMinor}
                    formatter={(v) => formatRupees(v)}
                    triggerKey={totalCatSalesMinor}
                  />
                </div>
              </>
            )}
          </div>
        </div>

        <div className="donut-legend-list">
          {(categories || []).slice(0, 5).map((cat, idx) => {
            const color = getCategoryColor(cat, idx);
            const isHovered = hoveredIdx === idx;
            return (
              <div
                key={idx}
                className="donut-legend-item"
                style={{
                  cursor: 'pointer',
                  opacity: hoveredIdx !== null && !isHovered ? 0.5 : 1,
                  transform: isHovered ? 'translateX(2px)' : 'none',
                  transition: 'opacity 0.2s ease, transform 0.2s ease',
                }}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <span
                  className="donut-legend-bar"
                  style={{
                    background: color,
                    boxShadow: `0 0 0 2px ${color}33`,
                  }}
                />
                <div className="donut-legend-info">
                  <span className="donut-legend-name">{cat.category}</span>
                  <span className="donut-legend-val mono">
                    {formatRupees(cat.netSalesMinor)}
                    <span className="val-sub">sales ({cat.sharePct}%)</span>
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const AlertTriangleIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
    <line x1="12" y1="9" x2="12" y2="13" />
    <line x1="12" y1="17" x2="12.01" y2="17" />
  </svg>
);

// ── Category SVG Vector Icons (No Emojis) ───────────────────────────────────

const CategoryProduceIcon = ({ color = '#ef4444', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
    <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
  </svg>
);

const CategoryGrainsIcon = ({ color = '#d97706', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M2 22 16 8" />
    <path d="M3.47 12.53 5 11l1.53 1.53a3.5 3.5 0 0 1 0 4.94L5 19l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z" />
    <path d="M7.47 8.53 9 7l1.53 1.53a3.5 3.5 0 0 1 0 4.94L9 15l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z" />
    <path d="M11.47 4.53 13 3l1.53 1.53a3.5 3.5 0 0 1 0 4.94L13 11l-1.53-1.53a3.5 3.5 0 0 1 0-4.94Z" />
    <path d="m20 2-3 3 1.5 1.5L20 5l1.5 1.5L23 5l-3-3Z" />
  </svg>
);

const CategoryDairyIcon = ({ color = '#3b82f6', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 2h8v3H8z" />
    <path d="M9 5v3l-3 4v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8l-3-4V5" />
    <line x1="6" y1="14" x2="18" y2="14" />
  </svg>
);

const CategoryPersonalCareIcon = ({ color = '#0ea5e9', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
    <path d="M5 3v4" />
    <path d="M19 17v4" />
    <path d="M3 5h4" />
    <path d="M17 19h4" />
  </svg>
);

const CategorySnacksIcon = ({ color = '#10b981', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5" />
    <path d="M8.5 8.5v.01" />
    <path d="M16 15.5v.01" />
    <path d="M12 12v.01" />
    <path d="M11 17v.01" />
    <path d="M7 14v.01" />
  </svg>
);

const CategoryOilsIcon = ({ color = '#ec4899', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
    <path d="M9 14a3 3 0 0 0 6 0" />
  </svg>
);

const CategoryBeverageIcon = ({ color = '#a855f7', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M17 8h1a4 4 0 1 1 0 8h-1" />
    <path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z" />
    <line x1="6" y1="2" x2="6" y2="4" />
    <line x1="10" y1="2" x2="10" y2="4" />
    <line x1="14" y1="2" x2="14" y2="4" />
  </svg>
);

const CategoryGroceryIcon = ({ color = '#f59e0b', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="8" cy="21" r="1" />
    <circle cx="19" cy="21" r="1" />
    <path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12" />
  </svg>
);

const CategoryDefaultIcon = ({ color = '#647a77', size = 18 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m7.5 4.27 9 5.15" />
    <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
    <path d="m3.3 7 8.7 5 8.7-5" />
    <path d="M12 22V12" />
  </svg>
);

const AwardMedalIcon = ({ color = '#d97706', size = 13 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="8" r="6" />
    <path d="M15.477 12.89 17 22l-5-3-5 3 1.523-9.11" />
  </svg>
);

const TrophyStarIcon = ({ color = '#d97706', size = 16 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
    <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
    <path d="M4 22h16" />
    <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
    <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
    <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
  </svg>
);

/** Smart category vector icon and color avatar mapper (No Emojis) */
function getCategoryIcon(catName: string): { icon: React.ReactNode; bg: string; color: string } {
  const lower = (catName || '').toLowerCase();
  if (lower.includes('fruit') || lower.includes('apple') || lower.includes('mango') || lower.includes('vegetable')) {
    return { icon: <CategoryProduceIcon color="#ef4444" size={17} />, bg: 'rgba(239, 68, 68, 0.12)', color: '#ef4444' };
  }
  if (lower.includes('grain') || lower.includes('staple') || lower.includes('rice') || lower.includes('atta') || lower.includes('wheat') || lower.includes('flour') || lower.includes('dal') || lower.includes('pulse')) {
    return { icon: <CategoryGrainsIcon color="#d97706" size={17} />, bg: 'rgba(217, 119, 6, 0.12)', color: '#d97706' };
  }
  if (lower.includes('dairy') || lower.includes('milk') || lower.includes('butter') || lower.includes('paneer') || lower.includes('cheese') || lower.includes('curd')) {
    return { icon: <CategoryDairyIcon color="#3b82f6" size={17} />, bg: 'rgba(59, 130, 246, 0.12)', color: '#3b82f6' };
  }
  if (lower.includes('personal') || lower.includes('care') || lower.includes('soap') || lower.includes('shampoo') || lower.includes('beauty')) {
    return { icon: <CategoryPersonalCareIcon color="#0ea5e9" size={17} />, bg: 'rgba(14, 165, 233, 0.12)', color: '#0ea5e9' };
  }
  if (lower.includes('snack') || lower.includes('biscuit') || lower.includes('chips') || lower.includes('namkeen') || lower.includes('sweet') || lower.includes('bakery')) {
    return { icon: <CategorySnacksIcon color="#10b981" size={17} />, bg: 'rgba(16, 185, 129, 0.12)', color: '#10b981' };
  }
  if (lower.includes('oil') || lower.includes('ghee') || lower.includes('edible')) {
    return { icon: <CategoryOilsIcon color="#ec4899" size={17} />, bg: 'rgba(236, 72, 153, 0.12)', color: '#ec4899' };
  }
  if (lower.includes('beverage') || lower.includes('drink') || lower.includes('juice') || lower.includes('tea') || lower.includes('coffee') || lower.includes('soda')) {
    return { icon: <CategoryBeverageIcon color="#a855f7" size={17} />, bg: 'rgba(168, 85, 247, 0.12)', color: '#a855f7' };
  }
  if (lower.includes('grocery') || lower.includes('kirana') || lower.includes('general')) {
    return { icon: <CategoryGroceryIcon color="#f59e0b" size={17} />, bg: 'rgba(245, 158, 11, 0.12)', color: '#f59e0b' };
  }
  return { icon: <CategoryDefaultIcon color="#647a77" size={17} />, bg: 'rgba(100, 116, 139, 0.12)', color: '#647a77' };
}

/** Render modern vector SVG icon for insights */
function renderInsightIcon(iconStr: string, theme?: string) {
  if (iconStr === '📈' || iconStr.includes('up') || theme === 'emerald') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
        <polyline points="17 6 23 6 23 12" />
      </svg>
    );
  }
  if (iconStr === '📉' || iconStr.includes('down') || theme === 'rose') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f43f5e" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="23 18 13.5 8.5 8.5 13.5 1 6" />
        <polyline points="17 18 23 18 23 12" />
      </svg>
    );
  }
  if (iconStr === '⏰' || iconStr.includes('rush') || iconStr.includes('hour') || theme === 'amber') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <polyline points="12 6 12 12 16 14" />
      </svg>
    );
  }
  if (iconStr === '💳' || iconStr.includes('credit') || iconStr.includes('khata') || theme === 'purple') {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#14453E" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <rect x="1" y="4" width="22" height="16" rx="2" ry="2" />
        <line x1="1" y1="10" x2="23" y2="10" />
      </svg>
    );
  }
  if (iconStr === '🏆' || iconStr.includes('trophy')) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#eab308" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" />
        <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" />
        <path d="M4 22h16" />
        <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" />
        <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" />
        <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" />
      </svg>
    );
  }
  if (iconStr === '⚠️' || iconStr.includes('alert')) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6d4aff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z" />
    </svg>
  );
}

export const SalesAnalysisView: React.FC<SalesAnalysisViewProps> = ({
  userRole = 'owner',
  shopName = 'Shree Krishna Supermarket & Retail',
  selectedBranch = 'all',
  onNavigateToInvoices,
  showToast,
}) => {
  // Preset filters
  const [datePreset, setDatePreset] = useState<DatePreset>('30d');
  const [comparePreset, setComparePreset] = useState<ComparePreset>('previous_period');
  const [selectedCounter, setSelectedCounter] = useState<string>('ALL');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedCashier, setSelectedCashier] = useState<string>('ALL');

  // Custom date picker range
  const [customFrom, setCustomFrom] = useState<string>('');
  const [customTo, setCustomTo] = useState<string>('');
  const [modalFrom, setModalFrom] = useState<string>('');
  const [modalTo, setModalTo] = useState<string>('');
  const [showCustomModal, setShowCustomModal] = useState<boolean>(false);

  // Active chart metric toggle
  const [chartMetric, setChartMetric] = useState<MetricToggle>('sales');
  // Chart tooltip hover state
  const [hoveredPoint, setHoveredPoint] = useState<{
    pt: SalesOverviewPoint & { isWeek?: boolean };
    x: number;
    y: number;
    val: number | null;
  } | null>(null);

  // Daywise table sorting & grouping
  const [sortField, setSortField] = useState<keyof DaywiseSalesRow>('netSalesMinor');
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [grouping, setGrouping] = useState<GroupingPreset>('day');
  const [daywiseTableView, setDaywiseTableView] = useState<'cards' | 'table'>('cards');

  // Schedule daily report modal (Email)
  const [showScheduleModal, setShowScheduleModal] = useState<boolean>(false);
  const [scheduleEmail, setScheduleEmail] = useState<string>('');
  const [scheduleSent, setScheduleSent] = useState<boolean>(false);
  const [emailTouched, setEmailTouched] = useState<boolean>(false);
  const [scheduleError, setScheduleError] = useState<string>('');

  const isValidEmail = useMemo(() => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(scheduleEmail.trim());
  }, [scheduleEmail]);

  // Load existing scheduled report email if available
  useEffect(() => {
    fetchScheduledDailySalesReportEmail(selectedBranch)
      .then((res) => {
        if (res?.email) {
          setScheduleEmail(res.email);
        }
      })
      .catch(() => { });
  }, [selectedBranch]);

  // Modern category view toggle ('bento' | 'leaderboard')
  const [categoryViewMode, setCategoryViewMode] = useState<'bento' | 'leaderboard'>('bento');
  const [hoveredCatIdx, setHoveredCatIdx] = useState<number | null>(null);

  // Data fetching state
  const [data, setData] = useState<SalesAnalysisData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false);

  // Content-shaped delayed loading: wait 300ms before showing placeholders; once shown keep at least 400ms
  const { showSkeleton: showDelayedPlaceholders } = useDelayedLoading(loading && !hasLoadedOnce, 300, 400, 8000);
  const showPlaceholders = (!hasLoadedOnce && loading) || showDelayedPlaceholders;
  const isRefreshing = loading && hasLoadedOnce;

  // Calculate from & to dates based on preset
  const { fromYMD, toYMD } = useMemo(() => {
    const today = getTodayKolkataYMD();
    if (datePreset === 'today') {
      return { fromYMD: today, toYMD: today };
    }
    if (datePreset === '7d') {
      return { fromYMD: addDaysYMD(today, -6), toYMD: today };
    }
    if (datePreset === '30d') {
      return { fromYMD: addDaysYMD(today, -29), toYMD: today };
    }
    if (datePreset === 'this_month') {
      const parts = today.split('-');
      const firstDay = `${parts[0]}-${parts[1]}-01`;
      return { fromYMD: firstDay, toYMD: today };
    }
    if (datePreset === '90d') {
      return { fromYMD: addDaysYMD(today, -89), toYMD: today };
    }
    if (datePreset === 'custom') {
      const from = customFrom || addDaysYMD(today, -29);
      const to = customTo || today;
      return { fromYMD: from, toYMD: to };
    }
    return { fromYMD: addDaysYMD(today, -29), toYMD: today };
  }, [datePreset, customFrom, customTo]);

  // Open custom date modal preloaded with current range
  const openCustomDateModal = useCallback(() => {
    const today = getTodayKolkataYMD();
    const curFrom = customFrom || (datePreset === 'custom' ? fromYMD : addDaysYMD(today, -29));
    const curTo = customTo || (datePreset === 'custom' ? toYMD : today);
    setModalFrom(curFrom);
    setModalTo(curTo);
    setShowCustomModal(true);
  }, [customFrom, customTo, datePreset, fromYMD, toYMD]);

  // Apply custom date range
  const handleApplyCustomRange = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      const today = getTodayKolkataYMD();
      const from = modalFrom || addDaysYMD(today, -29);
      const to = modalTo || today;
      if (from > to) return;
      setCustomFrom(from);
      setCustomTo(to);
      setDatePreset('custom');
      setShowCustomModal(false);
    },
    [modalFrom, modalTo],
  );

  // Compute selected days count in modal
  const selectedRangeDays = useMemo(() => {
    if (!modalFrom || !modalTo) return 0;
    const t1 = new Date(modalFrom + 'T00:00:00Z').getTime();
    const t2 = new Date(modalTo + 'T00:00:00Z').getTime();
    if (isNaN(t1) || isNaN(t2) || t1 > t2) return 0;
    return Math.round((t2 - t1) / 86400000) + 1;
  }, [modalFrom, modalTo]);

  // Load Sales Analysis data from API
  const loadAnalysis = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSalesAnalysis({
        from: fromYMD,
        to: toYMD,
        compare: comparePreset,
        counterId: selectedCounter,
        categoryId: selectedCategory,
        userId: selectedCashier,
        branch: selectedBranch && selectedBranch.toLowerCase() !== 'all' ? selectedBranch : undefined,
      });
      setData(res);
      setHasLoadedOnce(true);
    } catch (err: any) {
      console.error('Failed to load sales analysis:', err);
      setError(err?.message || 'Failed to fetch sales analytics');
    } finally {
      setLoading(false);
    }
  }, [fromYMD, toYMD, comparePreset, selectedCounter, selectedCategory, selectedCashier, selectedBranch]);

  useEffect(() => {
    loadAnalysis();
  }, [loadAnalysis]);

  useEffect(() => {
    const handleBranchScopeChanged = () => {
      loadAnalysis();
    };
    window.addEventListener('branch_scope_changed', handleBranchScopeChanged);
    return () => window.removeEventListener('branch_scope_changed', handleBranchScopeChanged);
  }, [loadAnalysis]);

  // Handle Export Report (Full Report CSV)
  const handleExportFullReport = () => {
    if (!data) return;
    const rows = [
      ['Sales Analysis Report - ' + shopName],
      ['Date Range', `${data.filters.from} to ${data.filters.to}`],
      ['Generated On', new Date().toLocaleString('en-IN')],
      [],
      ['SUMMARY METRICS', 'CURRENT PERIOD', data.comparison ? `PREVIOUS PERIOD (${data.comparison.periodLabel})` : ''],
      ['Net Sales', (data.summary.netSalesMinor / 100).toFixed(2), data.comparison ? (data.comparison.summary.netSalesMinor / 100).toFixed(2) : ''],
      ['Bills Count', data.summary.billsCount, data.comparison ? data.comparison.summary.billsCount : ''],
      ['Average Bill Value', (data.summary.avgBillValueMinor / 100).toFixed(2), data.comparison ? (data.comparison.summary.avgBillValueMinor / 100).toFixed(2) : ''],
      ['Gross Profit', (data.summary.grossProfitMinor / 100).toFixed(2), data.comparison ? (data.comparison.summary.grossProfitMinor / 100).toFixed(2) : ''],
      ['Margin %', `${data.summary.marginPct}%`, data.comparison ? `${data.comparison.summary.marginPct}%` : ''],
      ['Returns (Credit Notes)', (data.summary.returnsMinor / 100).toFixed(2), data.comparison ? (data.comparison.summary.returnsMinor / 100).toFixed(2) : ''],
      ['Returns Count', data.summary.returnsCount, data.comparison ? data.comparison.summary.returnsCount : ''],
      ['GST Collected', (data.summary.totalGstMinor / 100).toFixed(2), data.comparison ? (data.comparison.summary.totalGstMinor / 100).toFixed(2) : ''],
      [],
      ['DAYWISE SALES BREAKDOWN'],
      ['Date', 'Bills', 'Net Sales (₹)', 'Returns (₹)', 'Discount (₹)', 'GST (₹)', 'Gross Profit (₹)', 'Margin %'],
      ...data.daywise.map((d) => [
        d.date,
        d.billsCount,
        (d.netSalesMinor / 100).toFixed(2),
        (d.returnsMinor / 100).toFixed(2),
        (d.discountMinor / 100).toFixed(2),
        (d.gstMinor / 100).toFixed(2),
        (d.grossProfitMinor / 100).toFixed(2),
        `${d.marginPct}%`,
      ]),
    ];

    const csvContent = 'data:text/csv;charset=utf-8,' + rows.map((e) => e.join(',')).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Sales_Analysis_${data.filters.from}_to_${data.filters.to}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Handle Export Daywise CSV
  const handleExportDaywiseCSV = () => {
    if (!data?.daywise) return;
    const headers = ['Date', 'Bills', 'Gross Sales', 'Returns', 'Net Sales', 'Discount', 'GST', 'Gross Profit', 'Margin %'];
    const rows = data.daywise.map((d) => [
      d.date,
      d.billsCount,
      (d.grossSalesMinor / 100).toFixed(2),
      (d.returnsMinor / 100).toFixed(2),
      (d.netSalesMinor / 100).toFixed(2),
      (d.discountMinor / 100).toFixed(2),
      (d.gstMinor / 100).toFixed(2),
      (d.grossProfitMinor / 100).toFixed(2),
      `${d.marginPct}%`,
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers, ...rows].map((e) => e.join(',')).join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Daywise_Sales_${data.filters.from}_${data.filters.to}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Handle Print Action
  const handlePrint = () => {
    window.print();
  };

  // Send Daily Sales Report Email & Save Schedule
  const handleSendScheduleReport = async () => {
    const trimmed = scheduleEmail.trim();
    if (!trimmed || !isValidEmail) {
      setEmailTouched(true);
      setScheduleError('Please enter a valid recipient email address.');
      return;
    }

    setScheduleSent(true);
    setScheduleError('');

    try {
      const res = await scheduleDailySalesReportEmail({
        email: trimmed,
        branch: selectedBranch,
      });

      setShowScheduleModal(false);
      setScheduleSent(false);
      showToast?.(res?.message || `Daily sales report sent to ${trimmed} and scheduled daily for 10:00 PM`);
    } catch (err: any) {
      console.error('[SalesAnalysisView] Schedule report failed:', err);
      setScheduleSent(false);
      const errMsg = err?.message || 'Failed to dispatch report email. Please verify SMTP settings.';
      setScheduleError(errMsg);
      showToast?.(errMsg);
    }
  };

  // Sorted daywise rows
  const sortedDaywiseRows = useMemo(() => {
    if (!data?.daywise) return [];
    return [...data.daywise].sort((a, b) => {
      let va: any = a[sortField];
      let vb: any = b[sortField];
      if (sortField === 'date') {
        return sortAsc ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date);
      }
      va = Number(va ?? 0);
      vb = Number(vb ?? 0);
      return sortAsc ? va - vb : vb - va;
    });
  }, [data?.daywise, sortField, sortAsc]);

  const svgRef = useRef<SVGSVGElement | null>(null);

  // 1. Prepare display series (if range > 45 days, group by week)
  const displaySeries = useMemo((): (SalesOverviewPoint & { label: string; isWeek?: boolean })[] => {
    const raw = data?.series || [];
    if (raw.length === 0) return [];

    if (raw.length <= 45) {
      return raw.map((p) => ({
        ...p,
        label: formatDMMM(p.date),
        isWeek: false,
      }));
    }

    const weeks: (SalesOverviewPoint & { isWeek?: boolean })[] = [];
    const chunkSize = 7;
    for (let i = 0; i < raw.length; i += chunkSize) {
      const chunk = raw.slice(i, i + chunkSize);
      const startPt = chunk[0];
      const totalSales = chunk.reduce((sum, p) => sum + p.salesMinor, 0);
      const totalBills = chunk.reduce((sum, p) => sum + p.billsCount, 0);
      const totalProfit = chunk.reduce((sum, p) => sum + p.grossProfitMinor, 0);
      const avgBill = totalBills > 0 ? Math.round(totalSales / totalBills) : 0;

      weeks.push({
        date: startPt.date,
        label: `Week of ${formatDMMM(startPt.date)}`,
        weekday: '',
        salesMinor: totalSales,
        billsCount: totalBills,
        grossProfitMinor: totalProfit,
        avgBillMinor: avgBill,
        isWeek: true,
      });
    }
    return weeks;
  }, [data?.series]);

  // 2. Check if all data in period is 0 (empty state)
  const isChartEmpty = useMemo(() => {
    if (!data?.series || data.series.length === 0) return true;
    return data.series.every((p) => p.billsCount === 0 && p.salesMinor === 0);
  }, [data?.series]);

  // 3. Metric value extractor (avg_bill on 0 bills returns null for gap)
  const getMetricVal = useCallback(
    (p: SalesOverviewPoint): number | null => {
      if (chartMetric === 'sales') return p.salesMinor;
      if (chartMetric === 'bills') return p.billsCount;
      if (chartMetric === 'profit') return p.grossProfitMinor;
      return p.billsCount > 0 ? p.avgBillMinor : null;
    },
    [chartMetric],
  );

  // 4. Calculate nice Y-axis ticks with ~15% headroom
  const chartTicks = useMemo(() => {
    const isCount = chartMetric === 'bills';
    if (displaySeries.length === 0) {
      return getNiceTicks(0, isCount);
    }
    const nonNullVals = displaySeries
      .map(getMetricVal)
      .filter((v): v is number => v !== null && v > 0);
    const rawMax = nonNullVals.length > 0 ? Math.max(...nonNullVals) : 0;
    return getNiceTicks(rawMax, isCount);
  }, [displaySeries, chartMetric, getMetricVal]);

  // 5. Chart layout dimensions
  const svgWidth = 920;
  const svgHeight = 280;
  const paddingLeft = 65;
  const paddingRight = 24;
  const paddingTop = 24;
  const paddingBottom = 42;
  const plotWidth = svgWidth - paddingLeft - paddingRight;
  const plotHeight = svgHeight - paddingTop - paddingBottom;
  const baselineY = paddingTop + plotHeight;

  // 6. Compute SVG coordinates for each point
  const computedChartPoints = useMemo(() => {
    if (displaySeries.length === 0) return [];
    const count = displaySeries.length;
    const step = count > 1 ? plotWidth / (count - 1) : plotWidth;

    return displaySeries.map((pt, idx) => {
      const val = getMetricVal(pt);
      const x = paddingLeft + (count === 1 ? plotWidth / 2 : idx * step);
      const y =
        val === null
          ? baselineY
          : paddingTop + plotHeight - (Math.max(0, val) / chartTicks.maxValue) * plotHeight;
      return { pt, x, y, val };
    });
  }, [displaySeries, getMetricVal, plotWidth, plotHeight, paddingLeft, paddingTop, baselineY, chartTicks.maxValue]);

  // 7. Compute Monotone Spline Paths & Area Segments (with gaps for null values)
  const lineSegments = useMemo(() => {
    if (computedChartPoints.length === 0) return [];

    const segments: {
      points: { x: number; y: number }[];
      linePath: string;
      areaPath: string;
    }[] = [];

    let currentSeg: { x: number; y: number }[] = [];

    for (const pt of computedChartPoints) {
      if (pt.val !== null) {
        currentSeg.push({ x: pt.x, y: pt.y });
      } else {
        if (currentSeg.length > 0) {
          const lPath = buildMonotoneCubicPath(currentSeg);
          const aPath =
            currentSeg.length > 1
              ? `${lPath} L ${currentSeg[currentSeg.length - 1].x.toFixed(1)} ${baselineY} L ${currentSeg[0].x.toFixed(1)} ${baselineY} Z`
              : '';
          segments.push({ points: currentSeg, linePath: lPath, areaPath: aPath });
          currentSeg = [];
        }
      }
    }

    if (currentSeg.length > 0) {
      const lPath = buildMonotoneCubicPath(currentSeg);
      const aPath =
        currentSeg.length > 1
          ? `${lPath} L ${currentSeg[currentSeg.length - 1].x.toFixed(1)} ${baselineY} L ${currentSeg[0].x.toFixed(1)} ${baselineY} Z`
          : '';
      segments.push({ points: currentSeg, linePath: lPath, areaPath: aPath });
    }

    return segments;
  }, [computedChartPoints, baselineY]);

  // 8. X-axis tick indices (5–7 evenly spaced, always including first and last)
  const xLabelIndices = useMemo(() => {
    const total = displaySeries.length;
    if (total === 0) return new Set<number>();
    if (total <= 7) {
      return new Set(Array.from({ length: total }, (_, i) => i));
    }
    const targetCount = displaySeries[0]?.isWeek ? 5 : 6;
    const step = (total - 1) / (targetCount - 1);
    const indices = new Set<number>();
    for (let i = 0; i < targetCount; i++) {
      indices.add(Math.round(i * step));
    }
    indices.add(0);
    indices.add(total - 1);
    return indices;
  }, [displaySeries]);

  // 9. Chart Header text details
  const headerDetails = useMemo(() => {
    if (!data?.filters) {
      return {
        dateRange: '',
        periodTotal: '',
        changeText: '',
        changeStatus: 'neutral' as 'positive' | 'negative' | 'neutral',
      };
    }

    const dateRange = `${formatDMMMYYYY(data.filters.from)} – ${formatDMMMYYYY(data.filters.to)}`;

    let periodTotal = '';
    if (chartMetric === 'sales') {
      periodTotal = `${formatCompactRupees(data.summary.netSalesMinor)} sales`;
    } else if (chartMetric === 'bills') {
      periodTotal = `${data.summary.billsCount} bills`;
    } else if (chartMetric === 'profit') {
      periodTotal = `${formatCompactRupees(data.summary.grossProfitMinor)} profit`;
    } else {
      periodTotal = `${formatRupees(data.summary.avgBillValueMinor)} avg bill`;
    }

    let changeText = '';
    let changeStatus: 'positive' | 'negative' | 'neutral' = 'neutral';

    if (data.comparison && data.comparison.hasComparison) {
      let periodLabel = data.comparison.periodLabel || 'previous 30 days';
      if (periodLabel.startsWith('prev. ')) {
        periodLabel = periodLabel.replace('prev. ', 'previous ');
      }

      const prevBills = data.comparison.summary?.billsCount ?? 0;
      if (prevBills === 0) {
        changeText = 'No bills in the previous period';
        changeStatus = 'neutral';
      } else {
        let curVal = 0;
        let prevVal = 0;
        if (chartMetric === 'sales') {
          curVal = data.summary.netSalesMinor;
          prevVal = data.comparison.summary.netSalesMinor;
        } else if (chartMetric === 'bills') {
          curVal = data.summary.billsCount;
          prevVal = data.comparison.summary.billsCount;
        } else if (chartMetric === 'profit') {
          curVal = data.summary.grossProfitMinor;
          prevVal = data.comparison.summary.grossProfitMinor;
        } else {
          curVal = data.summary.avgBillValueMinor;
          prevVal = data.comparison.summary.avgBillValueMinor;
        }

        if (prevVal === 0) {
          changeText = 'No bills in the previous period';
          changeStatus = 'neutral';
        } else {
          const pct = ((curVal - prevVal) / prevVal) * 100;
          if (Math.abs(pct) < 0.05) {
            changeText = `No change vs ${periodLabel}`;
            changeStatus = 'neutral';
          } else if (pct > 0) {
            changeStatus = 'positive';
            const displayPct = pct > 999 ? '999%+' : `${pct.toFixed(1)}%`;
            changeText = `▲ ${displayPct} vs ${periodLabel}`;
          } else {
            changeStatus = 'negative';
            const absPct = Math.abs(pct);
            const displayPct = absPct > 999 ? '999%+' : `${absPct.toFixed(1)}%`;
            changeText = `▼ ${displayPct} vs ${periodLabel}`;
          }
        }
      }
    }

    return { dateRange, periodTotal, changeText, changeStatus };
  }, [data, chartMetric]);

  // 10. Pointer interaction handler (mouse & touch)
  const handleChartPointerMove = useCallback(
    (e: React.MouseEvent<SVGRectElement> | React.TouchEvent<SVGRectElement>) => {
      if (!svgRef.current || computedChartPoints.length === 0) return;
      const rect = svgRef.current.getBoundingClientRect();
      const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
      const relX = ((clientX - rect.left) / rect.width) * svgWidth;

      let closest = computedChartPoints[0];
      let minDiff = Math.abs(closest.x - relX);
      for (let i = 1; i < computedChartPoints.length; i++) {
        const diff = Math.abs(computedChartPoints[i].x - relX);
        if (diff < minDiff) {
          minDiff = diff;
          closest = computedChartPoints[i];
        }
      }
      setHoveredPoint(closest);
    },
    [computedChartPoints, svgWidth],
  );

  // 11. Tooltip formatted strings and positioning
  const tooltipDateStr = useMemo(() => {
    if (!hoveredPoint) return '';
    if (hoveredPoint.pt.isWeek) {
      return `Week of ${formatDMMMYYYY(hoveredPoint.pt.date)}`;
    }
    const parts = hoveredPoint.pt.date.split('-');
    const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const d = new Date(hoveredPoint.pt.date + 'T12:00:00Z');
    const weekday = WEEKDAYS[d.getUTCDay()] || hoveredPoint.pt.weekday || '';
    if (parts.length === 3) {
      const day = parseInt(parts[2], 10);
      const month = MONTHS_SHORT[parseInt(parts[1], 10) - 1] || '';
      const year = parts[0];
      return `${weekday}, ${day} ${month} ${year}`;
    }
    return hoveredPoint.pt.date;
  }, [hoveredPoint]);

  const tooltipPrimaryVal = useMemo(() => {
    if (!hoveredPoint) return '';
    if (chartMetric === 'bills') return `${hoveredPoint.pt.billsCount} bills`;
    if (chartMetric === 'sales') return formatRupees(hoveredPoint.pt.salesMinor);
    if (chartMetric === 'profit') return formatRupees(hoveredPoint.pt.grossProfitMinor);
    return hoveredPoint.pt.billsCount > 0 ? formatRupees(hoveredPoint.pt.avgBillMinor) : 'No bills';
  }, [hoveredPoint, chartMetric]);

  const tooltipSecondaryVal = useMemo(() => {
    if (!hoveredPoint) return '';
    if (chartMetric === 'bills') {
      return `${formatRupees(hoveredPoint.pt.salesMinor)} sales · ${formatRupees(hoveredPoint.pt.grossProfitMinor)} profit`;
    }
    if (chartMetric === 'sales') {
      return `${hoveredPoint.pt.billsCount} bills · ${formatRupees(hoveredPoint.pt.grossProfitMinor)} profit`;
    }
    if (chartMetric === 'profit') {
      return `${formatRupees(hoveredPoint.pt.salesMinor)} sales · ${hoveredPoint.pt.billsCount} bills`;
    }
    return `${formatRupees(hoveredPoint.pt.salesMinor)} sales · ${hoveredPoint.pt.billsCount} bills`;
  }, [hoveredPoint, chartMetric]);

  const tooltipStyle = useMemo<React.CSSProperties>(() => {
    if (!hoveredPoint) return {};
    const xRatio = hoveredPoint.x / svgWidth;
    const isNearRight = xRatio > 0.68;
    const isNearLeft = xRatio < 0.22;

    let transform = 'translate(-50%, calc(-100% - 14px))';
    if (isNearRight) {
      transform = 'translate(calc(-100% - 14px), -50%)';
    } else if (isNearLeft) {
      transform = 'translate(14px, -50%)';
    }

    const topClamped = Math.max(16, Math.min(hoveredPoint.y, svgHeight - 80));

    return {
      left: `${(hoveredPoint.x / svgWidth) * 100}%`,
      top: `${(topClamped / svgHeight) * 100}%`,
      transform,
    };
  }, [hoveredPoint, svgWidth, svgHeight]);



  return (
    <div className="sales-analysis-container">
      {/* 1. PAGE HEADER CARD */}
      <div className="card sales-header-card">
        <div className="sales-header-top">
          <div className="sales-header-title-row">
            <div className="sales-module-brand-icon" style={{ background: 'transparent', boxShadow: 'none', color: '#14453E' }}>
              <AnalyticsHeaderIcon />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <h1 className="sales-module-title">Sales Analysis</h1>
                {loading ? (
                  <span className="badge-syncing-pulse" role="status" aria-live="polite" title="Syncing transactions from cashier registers">
                    <span className="syncing-dots" aria-hidden="true">
                      <span className="dot dot-1" />
                      <span className="dot dot-2" />
                      <span className="dot dot-3" />
                    </span>
                    <span>Syncing with billing</span>
                  </span>
                ) : (
                  <span className="badge-live-pulse" title="Live transactions synced directly from cashier registers">
                    <span className="pulse-dot-green"></span>
                    <span>Live from billing</span>
                  </span>
                )}
              </div>
              <div className="sales-header-subtitle">
                Sales, profit, payment modes, peak hours, customers and cashiers · completed bills only, returns and cancelled bills handled per your business rules
              </div>
            </div>
          </div>

          <div className="sales-header-actions">
            <button
              type="button"
              className="btn btn-secondary sales-action-btn"
              onClick={handleExportFullReport}
              disabled={loading || !data}
              title="Export complete sales analysis summary and table to CSV"
            >
              <DownloadCloudIcon />
              <span>Export Report</span>
            </button>

            <button
              type="button"
              className="btn btn-primary sales-schedule-btn"
              onClick={() => {
                setScheduleError('');
                setShowScheduleModal(true);
              }}
              title="Schedule automated daily sales digest via Email"
            >
              <MailReportIcon />
              <span>Schedule Daily Report</span>
            </button>
          </div>
        </div>
      </div>

      {/* ERROR STATE */}
      {error && !data && (
        <div className="card sales-error-card">
          <div className="error-icon-box">
            <AlertTriangleIcon />
          </div>
          <div className="error-details">
            <strong>Unable to load sales analysis</strong>
            <p>{error}</p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={loadAnalysis}>
            Retry
          </button>
        </div>
      )}

      {/* 2. ROW 1: 4 KPI CARDS (ZERO LAYOUT SHIFT) */}
      <div className="sales-kpi-4-grid">
        {/* Card 1: Net Sales */}
        <KPICard
          label="Net sales"
          icon={<NetSalesIcon />}
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={0}
          valueWidth="68%"
        >
          {data && (
            <div className="kpi-real-content">
              <div className="kpi-real-header">
                <span className="kpi-real-label">Net sales</span>
                <div className="inspire-kpi-icon-pill" style={{ background: 'rgba(18, 71, 64, 0.08)', color: '#14453E' }}>
                  <NetSalesIcon />
                </div>
              </div>
              <div className="kpi-real-trend-row">
                <span className={`kpi-trend-badge ${data.comparison?.diff ? (data.comparison.diff.netSalesChangePct >= 0 ? 'positive' : 'negative') : 'neutral'}`}>
                  {data.comparison?.diff ? (
                    <>
                      <span>{data.comparison.diff.netSalesChangePct >= 0 ? '↗' : '↘'} {Math.abs(data.comparison.diff.netSalesChangePct)}%</span>
                    </>
                  ) : (
                    <span>↗ Real-time</span>
                  )}
                </span>
                <span className="kpi-trend-subtext">vs last {data.comparison?.periodLabel || 'period'}</span>
              </div>
              <div className="kpi-real-bottom-row">
                <span className="kpi-real-value mono">
                  <AnimatedCounter
                    value={data.summary.netSalesMinor}
                    formatter={(val) => formatRupees(val)}
                    triggerKey={data.summary.netSalesMinor}
                  />
                </span>
                <MicroSparkBars
                  values={data.series.map((s) => s.salesMinor)}
                  color="#14453E"
                />
              </div>
            </div>
          )}
        </KPICard>

        {/* Card 2: Gross Profit */}
        <KPICard
          label="Gross profit"
          icon={<GrossProfitIcon />}
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={1}
          valueWidth="55%"
        >
          {data && (
            <div className="kpi-real-content">
              <div className="kpi-real-header">
                <span className="kpi-real-label">Gross profit</span>
                <div className="inspire-kpi-icon-pill" style={{ background: 'rgba(16, 48, 44, 0.08)', color: '#10302C' }}>
                  <GrossProfitIcon />
                </div>
              </div>
              <div className="kpi-real-trend-row">
                <span className={`kpi-trend-badge ${data.comparison?.diff ? (data.comparison.diff.grossProfitChangePct >= 0 ? 'positive' : 'negative') : 'neutral'}`}>
                  {data.comparison?.diff ? (
                    <>
                      <span>{data.comparison.diff.grossProfitChangePct >= 0 ? '↗' : '↘'} {Math.abs(data.comparison.diff.grossProfitChangePct)}%</span>
                    </>
                  ) : (
                    <span>↗ {data.summary.marginPct}% Margin</span>
                  )}
                </span>
                <span className="kpi-trend-subtext">vs last {data.comparison?.periodLabel || 'period'}</span>
              </div>
              <div className="kpi-real-bottom-row">
                <span className="kpi-real-value mono">
                  <AnimatedCounter
                    value={data.summary.grossProfitMinor}
                    formatter={(val) => formatRupees(val)}
                    triggerKey={data.summary.grossProfitMinor}
                  />
                </span>
                <MicroSparkBars
                  values={data.series.map((s) => s.grossProfitMinor)}
                  color="#10302C"
                />
              </div>
            </div>
          )}
        </KPICard>

        {/* Card 3: Bills */}
        <KPICard
          label="Bills"
          icon={<BillsReceiptIcon />}
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={2}
          valueWidth="42%"
        >
          {data && (
            <div className="kpi-real-content">
              <div className="kpi-real-header">
                <span className="kpi-real-label">Bills</span>
                <div className="inspire-kpi-icon-pill" style={{ background: 'rgba(54, 111, 104, 0.08)', color: '#3E6762' }}>
                  <BillsReceiptIcon />
                </div>
              </div>
              <div className="kpi-real-trend-row">
                <span className={`kpi-trend-badge ${data.comparison?.diff ? (data.comparison.diff.billsCountChangePct >= 0 ? 'positive' : 'negative') : 'neutral'}`}>
                  {data.comparison?.diff ? (
                    <>
                      <span>{data.comparison.diff.billsCountChangePct >= 0 ? '↗' : '↘'} {Math.abs(data.comparison.diff.billsCountChangePct)}%</span>
                    </>
                  ) : (
                    <span>• {data.summary.avgBillsPerDay} / day</span>
                  )}
                </span>
                <span className="kpi-trend-subtext">vs last {data.comparison?.periodLabel || 'period'}</span>
              </div>
              <div className="kpi-real-bottom-row">
                <span className="kpi-real-value mono">
                  <AnimatedCounter
                    value={data.summary.billsCount}
                    triggerKey={data.summary.billsCount}
                  />
                </span>
                <MicroSparkBars
                  values={data.series.map((s) => s.billsCount)}
                  color="#3E6762"
                />
              </div>
            </div>
          )}
        </KPICard>

        {/* Card 4: Avg Bill Value */}
        <KPICard
          label="Avg bill value"
          icon={<AvgBillIcon />}
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={3}
          valueWidth="60%"
        >
          {data && (
            <div className="kpi-real-content">
              <div className="kpi-real-header">
                <span className="kpi-real-label">Avg bill value</span>
                <div className="inspire-kpi-icon-pill" style={{ background: 'rgba(57, 119, 111, 0.08)', color: '#426E68' }}>
                  <AvgBillIcon />
                </div>
              </div>
              <div className="kpi-real-trend-row">
                <span className={`kpi-trend-badge ${data.comparison?.diff ? (data.comparison.diff.avgBillChangePct >= 0 ? 'positive' : 'negative') : 'neutral'}`}>
                  {data.comparison?.diff ? (
                    <>
                      <span>{data.comparison.diff.avgBillChangePct >= 0 ? '↗' : '↘'} {Math.abs(data.comparison.diff.avgBillChangePct)}%</span>
                    </>
                  ) : (
                    <span>• ticket size</span>
                  )}
                </span>
                <span className="kpi-trend-subtext">vs last {data.comparison?.periodLabel || 'period'}</span>
              </div>
              <div className="kpi-real-bottom-row">
                <span className="kpi-real-value mono">
                  <AnimatedCounter
                    value={data.summary.avgBillValueMinor}
                    formatter={(val) => formatRupees(val)}
                    triggerKey={data.summary.avgBillValueMinor}
                  />
                </span>
                <MicroSparkBars
                  values={data.series.map((s) => s.avgBillMinor || 0)}
                  color="#426E68"
                />
              </div>
            </div>
          )}
        </KPICard>
      </div>

      {/* 3. ROW 2 (50% / 50%): REVENUE OVER TIME & REVENUE BREAKDOWN */}
      <div className="sales-inspire-middle-grid" style={{ marginTop: '1.15rem' }}>
        <SectionCard
          title="Revenue Over Time"
          subtitle="Daily sales performance & volume"
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={4}
          placeholder={<EqualizerChart bars={14} height={240} />}
          hideHeaderWhenLoaded={true}
          borderlessWhenLoaded={true}
        >
          {data && (
            <BeadedDotMatrixBarChart
              series={data.series}
              metricKey="salesMinor"
              totalValueFormatted={formatRupees(data.summary.netSalesMinor)}
              trendText={data.comparison?.diff ? `${Math.abs(data.comparison.diff.netSalesChangePct)}% ${data.comparison.diff.netSalesChangePct >= 0 ? 'Increased' : 'Decreased'} vs last month` : `${data.series.length} data points`}
              isTrendPositive={(data.comparison?.diff?.netSalesChangePct ?? 1) >= 0}
            />
          )}
        </SectionCard>

        <SectionCard
          title="Revenue Breakdown"
          subtitle="Sales and gross profit curve"
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={5}
          placeholder={<SplineChartLoader height={240} />}
          hideHeaderWhenLoaded={true}
          borderlessWhenLoaded={true}
        >
          {data && (
            <DualSplineAreaChart
              series={data.series}
              totalValueFormatted={formatRupees(data.summary.grossProfitMinor)}
              trendText={data.comparison?.diff ? `${Math.abs(data.comparison.diff.grossProfitChangePct)}% ${data.comparison.diff.grossProfitChangePct >= 0 ? 'Increased' : 'Decreased'} vs last month` : `${data.summary.marginPct}% margin`}
              isTrendPositive={(data.comparison?.diff?.grossProfitChangePct ?? 1) >= 0}
            />
          )}
        </SectionCard>
      </div>

      {/* 4. ROW 3 (2fr / 1fr): PEAK HOURS & PAYMENT MODES */}
      <div className="sales-row-2fr-1fr">
        <SectionCard
          title="Peak hours"
          subtitle="Busiest store hours & days"
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={6}
          placeholder={<HeatmapLoader rows={7} cols={12} />}
        >
          {data && (
            <div className="heatmap-container" style={{ width: '100%', overflowX: 'auto' }}>
              {/* Hour Headers */}
              <div className="heatmap-hours-row">
                <div className="heatmap-weekday-spacer"></div>
                {['8a', '9a', '10a', '11a', '12p', '1p', '2p', '3p', '4p', '5p', '6p', '7p'].map((hr, idx) => (
                  <div key={idx} className="heatmap-hour-header" style={{ color: '#568F87', fontSize: '10px', fontWeight: 600 }}>
                    {hr}
                  </div>
                ))}
              </div>

              {/* Weekday Rows (Mon .. Sun) */}
              {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((dayName, rowIdx) => {
                const rowCells = data.heatmap.matrix.filter((c) => c.weekdayName === dayName);

                return (
                  <div key={rowIdx} className="heatmap-row" style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                    <div className="heatmap-row-label" style={{ width: '38px', fontSize: '11px', fontWeight: 600, color: '#3E6762' }}>
                      {dayName}
                    </div>
                    <div className="heatmap-cells-track" style={{ display: 'flex', gap: '6px' }}>
                      {rowCells.slice(0, 12).map((cell, cIdx) => {
                        const intensity =
                          data.heatmap.maxCellSalesMinor > 0
                            ? Math.min(1, Math.max(0.08, cell.salesMinor / data.heatmap.maxCellSalesMinor))
                            : 0.08;
                        const bgAlpha = cell.salesMinor > 0 ? 0.15 + intensity * 0.8 : 0.08;

                        return (
                          <div
                            key={cIdx}
                            className="heatmap-cell"
                            style={{
                              width: '22px',
                              height: '22px',
                              borderRadius: '4px',
                              backgroundColor: `rgba(18, 71, 64, ${bgAlpha.toFixed(2)})`,
                              cursor: 'pointer',
                              transition: 'transform 0.15s ease',
                            }}
                            title={`${dayName} ${cell.hour}:00 - ${formatRupees(cell.salesMinor)} (${cell.billsCount} bills)`}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}

              {/* Heatmap Legend */}
              <div className="heatmap-footer-legend" style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px' }}>
                <span className="legend-label" style={{ fontSize: '11px', color: '#568F87' }}>Low</span>
                <div className="heatmap-legend-bar" style={{ width: '80px', height: '6px', borderRadius: '3px', background: 'linear-gradient(to right, rgba(18, 71, 64, 0.1), rgba(18, 71, 64, 0.95))' }} />
                <span className="legend-label" style={{ fontSize: '11px', color: '#568F87' }}>High</span>
                <span className="legend-dot" style={{ color: '#D2DDDC' }}>•</span>
                <span className="legend-peak-text" style={{ fontSize: '12px', color: '#14453E', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <span className="peak-flame-icon" style={{ color: '#14453E' }}>
                    <FlamePeakIcon />
                  </span>
                  <span>Peak: <strong>{data.heatmap.peakSlot}</strong></span>
                </span>
              </div>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Payment modes"
          subtitle="Share of net sales"
          loading={showPlaceholders}
          isRefreshing={isRefreshing}
          error={error && !data ? error : null}
          onRetry={loadAnalysis}
          cardIndex={7}
          placeholder={<DonutLoader size={168} thickness={26} />}
        >
          {data && (
            <PaymentModesReal
              modes={data.payments.modes}
              totalMinor={data.summary.netSalesMinor}
              formatRupeesFn={formatRupees}
            />
          )}
        </SectionCard>
      </div>



      {/* MAIN CONTENT WHEN LOADED */}
      {data && (
        <>
          {/* 6. PANELS BELOW CHART (2-COLUMN GRID) */}
          <div className="sales-panels-grid">
            {/* LEFT COLUMN */}
            <div className="sales-panels-col">
              {/* Panel: Sales by Category - Modern Interactive Bento Experience */}
              <div className="card sales-panel-card cat-bento-panel-card">
                <div className="panel-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <div className="panel-header-icon-box theme-indigo">
                      <PieChartCategoryIcon />
                    </div>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                        <h3 className="panel-title">Sales by Category</h3>
                        <span className="cat-count-badge">{data.categories.length} Categories</span>
                      </div>
                      <div className="panel-subtitle">Category performance &amp; share of net sales</div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                    {/* View Switcher: Bento Cards vs Leaderboard */}
                    <div className="cat-view-segmented-toggle">
                      <button
                        type="button"
                        className={`cat-view-btn ${categoryViewMode === 'bento' ? 'active' : ''}`}
                        onClick={() => setCategoryViewMode('bento')}
                        title="Bento Grid View"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <rect x="3" y="3" width="7" height="7" rx="1.5" />
                          <rect x="14" y="3" width="7" height="7" rx="1.5" />
                          <rect x="3" y="14" width="7" height="7" rx="1.5" />
                          <rect x="14" y="14" width="7" height="7" rx="1.5" />
                        </svg>
                        <span>Grid</span>
                      </button>
                      <button
                        type="button"
                        className={`cat-view-btn ${categoryViewMode === 'leaderboard' ? 'active' : ''}`}
                        onClick={() => setCategoryViewMode('leaderboard')}
                        title="Ranked Leaderboard View"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                          <line x1="8" y1="6" x2="21" y2="6" />
                          <line x1="8" y1="12" x2="21" y2="12" />
                          <line x1="8" y1="18" x2="21" y2="18" />
                          <line x1="3" y1="6" x2="3.01" y2="6" strokeWidth="3" />
                          <line x1="3" y1="12" x2="3.01" y2="12" strokeWidth="3" />
                          <line x1="3" y1="18" x2="3.01" y2="18" strokeWidth="3" />
                        </svg>
                        <span>Ranks</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* Proportional Distribution Ribbon */}
                {data.categories.length > 0 && (
                  <div className="cat-distribution-ribbon-wrap">
                    <div className="cat-distribution-ribbon">
                      {data.categories.map((cat, idx) => (
                        <div
                          key={idx}
                          className={`cat-ribbon-segment ${hoveredCatIdx === idx ? 'hovered' : ''}`}
                          style={{
                            width: `${Math.max(2, cat.sharePct)}%`,
                            backgroundColor: cat.color,
                          }}
                          onMouseEnter={() => setHoveredCatIdx(idx)}
                          onMouseLeave={() => setHoveredCatIdx(null)}
                          title={`${cat.category}: ${cat.sharePct}% (${formatRupees(cat.netSalesMinor)})`}
                        />
                      ))}
                    </div>

                    {/* Top Driver Callout Pill */}
                    {data.categories[0] && (
                      <div className="cat-top-driver-callout">
                        <span className="driver-star" style={{ display: 'inline-flex', alignItems: 'center' }}>
                          <TrophyStarIcon color="#d97706" size={16} />
                        </span>
                        <span>
                          Top Revenue Driver: <strong>{data.categories[0].category}</strong> represents{' '}
                          <strong>{data.categories[0].sharePct}%</strong> of store sales ({formatRupees(data.categories[0].netSalesMinor)})
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* VIEW 1: BENTO GRID VIEW */}
                {categoryViewMode === 'bento' && (
                  <div className="cat-bento-cards-grid">
                    {data.categories.map((cat, idx) => {
                      const iconMeta = getCategoryIcon(cat.category);
                      const isTop3 = idx < 3;
                      const isHovered = hoveredCatIdx === idx;
                      const avgTicket = Math.round(cat.netSalesMinor / Math.max(1, cat.billsCount));

                      return (
                        <div
                          key={idx}
                          className={`cat-bento-card ${isHovered ? 'hovered' : ''} ${isTop3 ? 'is-top-tier' : ''}`}
                          onMouseEnter={() => setHoveredCatIdx(idx)}
                          onMouseLeave={() => setHoveredCatIdx(null)}
                          style={{
                            cursor: 'default',
                            borderTop: `3px solid ${cat.color}`,
                          }}
                        >
                          <div className="cat-bento-card-top">
                            <span className={`cat-rank-pill rank-${idx + 1}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                              {idx === 0 && <AwardMedalIcon color="#b45309" size={12} />}
                              {idx === 1 && <AwardMedalIcon color="#4a625f" size={12} />}
                              {idx === 2 && <AwardMedalIcon color="#92400e" size={12} />}
                              <span>#{idx + 1}</span>
                            </span>
                            <span className="cat-share-pill" style={{ color: cat.color, backgroundColor: `${cat.color}15`, borderColor: `${cat.color}35` }}>
                              {cat.sharePct}% share
                            </span>
                          </div>

                          <div className="cat-bento-card-main">
                            <div className="cat-avatar-box" style={{ background: iconMeta.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              {iconMeta.icon}
                            </div>
                            <div className="cat-info-block">
                              <span className="cat-bento-title" title={cat.category}>{cat.category}</span>
                              <span className="cat-bento-bills">{cat.billsCount} bills generated</span>
                            </div>
                          </div>

                          <div className="cat-bento-amount-row">
                            <span className="cat-bento-amount mono">{formatRupees(cat.netSalesMinor)}</span>
                            <span className="cat-bento-avg mono">Avg: {formatRupees(avgTicket)}</span>
                          </div>

                          <div className="cat-bento-progress-track">
                            <div
                              className="cat-bento-progress-fill"
                              style={{
                                width: `${Math.min(100, Math.max(6, cat.sharePct))}%`,
                                background: `linear-gradient(90deg, ${cat.color} 0%, ${cat.color}cc 100%)`,
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* VIEW 2: EXECUTIVE RANKED LEADERBOARD VIEW */}
                {categoryViewMode === 'leaderboard' && (
                  <div className="cat-leaderboard-list">
                    {data.categories.map((cat, idx) => {
                      const iconMeta = getCategoryIcon(cat.category);
                      const isHovered = hoveredCatIdx === idx;
                      const avgTicket = Math.round(cat.netSalesMinor / Math.max(1, cat.billsCount));

                      return (
                        <div
                          key={idx}
                          className={`cat-leaderboard-row ${isHovered ? 'hovered' : ''}`}
                          onMouseEnter={() => setHoveredCatIdx(idx)}
                          onMouseLeave={() => setHoveredCatIdx(null)}
                          style={{ cursor: 'default' }}
                        >
                          <div className="cat-leaderboard-rank-col">
                            <span className={`cat-lead-rank-badge rank-${idx + 1}`} style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '2px' }}>
                              {idx === 0 ? <AwardMedalIcon color="#b45309" size={13} /> :
                                idx === 1 ? <AwardMedalIcon color="#4a625f" size={13} /> :
                                  idx === 2 ? <AwardMedalIcon color="#92400e" size={13} /> :
                                    `#${idx + 1}`}
                            </span>
                            <div className="cat-lead-avatar" style={{ background: iconMeta.bg, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              {iconMeta.icon}
                            </div>
                            <div className="cat-lead-name-box">
                              <span className="cat-lead-title">{cat.category}</span>
                              <span className="cat-lead-subtitle">{cat.billsCount} orders · avg {formatRupees(avgTicket)}</span>
                            </div>
                          </div>

                          <div className="cat-lead-progress-col">
                            <div className="cat-lead-track">
                              <div
                                className="cat-lead-fill"
                                style={{
                                  width: `${Math.min(100, Math.max(4, cat.sharePct))}%`,
                                  backgroundColor: cat.color,
                                }}
                              />
                            </div>
                          </div>

                          <div className="cat-lead-amount-col">
                            <span className="cat-lead-val mono">{formatRupees(cat.netSalesMinor)}</span>
                            <span className="cat-lead-share mono" style={{ color: cat.color, backgroundColor: `${cat.color}15`, borderColor: `${cat.color}35` }}>
                              {cat.sharePct}%
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {data.categories.length === 0 && (
                  <div className="panel-empty-text">No category sales recorded in this period.</div>
                )}
              </div>
            </div>

            {/* RIGHT COLUMN */}
            <div className="sales-panels-col">
              {/* Category Segmented Donut Chart */}
              <CategorySalesDonutCard
                categories={data.categories}
                totalCatSalesMinor={data.summary.netSalesMinor}
              />



              {/* Panel: Data-Driven Insights */}
              <div className="card sales-panel-card">
                <div className="panel-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                    <div className="panel-header-icon-box">
                      <SparklesInsightIcon />
                    </div>
                    <div>
                      <h3 className="panel-title">Insights</h3>
                      <div className="panel-subtitle">Updated with the date range</div>
                    </div>
                  </div>
                </div>

                <div className="insights-stack">
                  {data.insights.map((ins) => (
                    <div key={ins.id} className={`insight-card theme-${ins.theme}`}>
                      <div className={`insight-icon-area theme-${ins.theme}`}>
                        {renderInsightIcon(ins.icon, ins.theme)}
                      </div>
                      <div className="insight-body">
                        <div className="insight-title">{ins.title}</div>
                        <div className="insight-desc">{ins.description}</div>
                      </div>
                    </div>
                  ))}

                  {data.insights.length === 0 && (
                    <div className="panel-empty-text">More billing transactions needed to generate high-confidence insights.</div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 6. DAYWISE SALES SUMMARY TABLE */}
          <div className="card sales-daywise-card">
            <div className="daywise-table-header">
              <div className="daywise-title-area">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem' }}>
                  <div className="panel-header-icon-box">
                    <CalendarTableIcon />
                  </div>
                  <div>
                    <h3 className="daywise-heading">Daywise Sales Summary</h3>
                    <div className="daywise-sub">
                      Click a day to see its bills · change vs same weekday last week
                    </div>
                  </div>
                </div>
              </div>

              <div className="daywise-actions-area">
                {/* Export CSV button */}
                <button
                  type="button"
                  className="btn btn-secondary daywise-btn"
                  onClick={handleExportDaywiseCSV}
                  title="Export Daywise Sales Summary table to CSV"
                >
                  <FileSpreadsheetIcon />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            {/* Meta Bar: Count & View Switcher Toggle */}
            <div className="daywise-meta-bar">
              <div className="daywise-view-toggle">
                <button
                  type="button"
                  onClick={() => setDaywiseTableView('cards')}
                  className={`daywise-toggle-btn ${daywiseTableView === 'cards' ? 'active' : ''}`}
                  title="Card View (Mobile Optimized)"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="7" height="7"></rect>
                    <rect x="14" y="3" width="7" height="7"></rect>
                    <rect x="14" y="14" width="7" height="7"></rect>
                    <rect x="3" y="14" width="7" height="7"></rect>
                  </svg>
                  <span>Cards</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDaywiseTableView('table')}
                  className={`daywise-toggle-btn ${daywiseTableView === 'table' ? 'active' : ''}`}
                  title="Table View (Full Columns)"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18"></path>
                  </svg>
                  <span>Table</span>
                </button>
              </div>

              {daywiseTableView === 'table' && (
                <div className="daywise-scroll-hint">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="18 8 22 12 18 16" />
                    <polyline points="6 8 2 12 6 16" />
                    <line x1="2" y1="12" x2="22" y2="12" />
                  </svg>
                  <span>Swipe horizontally to view full columns</span>
                </div>
              )}
            </div>

            {/* 1. Mobile Cards View (Visible on mobile <= 768px when Cards view is selected) */}
            <div className={`daywise-mobile-cards-wrap ${daywiseTableView === 'cards' ? 'active' : ''}`}>
              {sortedDaywiseRows.map((row) => (
                <div
                  key={`day-m-${row.date}`}
                  className="daywise-mobile-card"
                  onClick={() => onNavigateToInvoices?.(row.date)}
                  title={`Click to view all bills issued on ${row.formattedDate}`}
                >
                  <div className="daywise-m-header">
                    <div className="daywise-m-date-block">
                      <div className="daywise-m-date">{row.formattedDate}</div>
                      <div className="daywise-m-bills-tag">
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1Z" />
                          <line x1="8" y1="8" x2="16" y2="8" />
                          <line x1="8" y1="12" x2="16" y2="12" />
                          <line x1="8" y1="16" x2="12" y2="16" />
                        </svg>
                        <span>{row.billsCount} bills</span>
                      </div>
                    </div>

                    <div className="daywise-m-header-right">
                      <div className="daywise-m-net-sales">
                        {formatRupees(row.netSalesMinor)}
                      </div>
                      {row.prevWeekSameDayChangePct !== null ? (
                        <span className={`daywise-change-badge ${row.prevWeekSameDayChangePct >= 0 ? 'pos' : 'neg'}`}>
                          {row.prevWeekSameDayChangePct >= 0 ? <TrendUpIcon /> : <TrendDownIcon />}
                          <span>{Math.abs(row.prevWeekSameDayChangePct)}%</span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Metric Spec Grid */}
                  <div className="daywise-m-spec-grid">
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">Gross Profit</span>
                      <span className="daywise-m-spec-val profit">{formatRupees(row.grossProfitMinor)}</span>
                    </div>
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">Margin</span>
                      <span className="daywise-m-spec-val">{row.marginPct}%</span>
                    </div>
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">Returns</span>
                      <span className={`daywise-m-spec-val ${row.returnsMinor > 0 ? 'returns' : ''}`}>
                        {row.returnsMinor > 0 ? formatRupees(row.returnsMinor) : '₹0'}
                      </span>
                    </div>
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">Discount</span>
                      <span className="daywise-m-spec-val muted">
                        {row.discountMinor > 0 ? formatRupees(row.discountMinor) : '₹0'}
                      </span>
                    </div>
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">GST Tax</span>
                      <span className="daywise-m-spec-val muted">{formatRupees(row.gstMinor)}</span>
                    </div>
                    <div className="daywise-m-spec-item">
                      <span className="daywise-m-spec-label">Avg / Bill</span>
                      <span className="daywise-m-spec-val">
                        {row.billsCount > 0 ? formatRupees(Math.round(row.netSalesMinor / row.billsCount)) : '₹0'}
                      </span>
                    </div>
                  </div>

                  {/* Card footer CTA */}
                  <div className="daywise-m-footer">
                    <span>View all {row.billsCount} bills</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="9 18 15 12 9 6" />
                    </svg>
                  </div>
                </div>
              ))}

              {sortedDaywiseRows.length === 0 && (
                <div style={{ textAlign: 'center', padding: '2.5rem 1rem', color: '#94a9a5' }}>
                  No completed bills found in this period.
                </div>
              )}
            </div>

            {/* Responsive Table Wrap */}
            <div className={`daywise-table-scroll ${daywiseTableView === 'cards' ? 'mobile-hidden' : 'mobile-active'}`}>
              <table className="daywise-table">
                <thead>
                  <tr>
                    <th onClick={() => { setSortField('date'); setSortAsc(!sortAsc); }} className="sortable-th col-sticky-date">
                      <span>DATE</span>
                      {sortField === 'date' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('billsCount'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>BILLS</span>
                      {sortField === 'billsCount' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('netSalesMinor'); setSortAsc(!sortAsc); }} className="sortable-th col-num active-sort">
                      <span>NET SALES</span>
                      {sortField === 'netSalesMinor' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('returnsMinor'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>RETURNS</span>
                      {sortField === 'returnsMinor' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('discountMinor'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>DISCOUNT</span>
                      {sortField === 'discountMinor' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('gstMinor'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>GST</span>
                      {sortField === 'gstMinor' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('grossProfitMinor'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>GROSS PROFIT</span>
                      {sortField === 'grossProfitMinor' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th onClick={() => { setSortField('marginPct'); setSortAsc(!sortAsc); }} className="sortable-th col-num">
                      <span>MARGIN %</span>
                      {sortField === 'marginPct' && (
                        <span className="th-sort-arrow">{sortAsc ? '↑' : '↓'}</span>
                      )}
                    </th>
                    <th className="col-num">CHANGE</th>
                  </tr>
                </thead>

                <tbody>
                  {sortedDaywiseRows.map((row) => (
                    <tr
                      key={row.date}
                      className="daywise-clickable-row"
                      onClick={() => onNavigateToInvoices?.(row.date)}
                      title={`Click to view all bills issued on ${row.formattedDate}`}
                    >
                      <td className="col-date-text col-sticky-date">{row.formattedDate}</td>
                      <td className="col-num mono">{row.billsCount}</td>
                      <td className="col-num mono font-bold" style={{ color: '#14453E' }}>
                        {formatRupees(row.netSalesMinor)}
                      </td>
                      <td className="col-num mono text-red">
                        {row.returnsMinor > 0 ? formatRupees(row.returnsMinor) : '₹0'}
                      </td>
                      <td className="col-num mono text-muted">
                        {row.discountMinor > 0 ? formatRupees(row.discountMinor) : '₹0'}
                      </td>
                      <td className="col-num mono text-muted">
                        {formatRupees(row.gstMinor)}
                      </td>
                      <td className="col-num mono text-emerald font-bold">
                        {formatRupees(row.grossProfitMinor)}
                      </td>
                      <td className="col-num mono">{row.marginPct}%</td>
                      <td className="col-num mono">
                        {row.prevWeekSameDayChangePct !== null ? (
                          <span
                            className={`daywise-change-badge ${row.prevWeekSameDayChangePct >= 0 ? 'pos' : 'neg'}`}
                          >
                            {row.prevWeekSameDayChangePct >= 0 ? <TrendUpIcon /> : <TrendDownIcon />}
                            <span>{Math.abs(row.prevWeekSameDayChangePct)}%</span>
                          </span>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}

                  {sortedDaywiseRows.length === 0 && (
                    <tr>
                      <td colSpan={9} className="table-empty-row">
                        No completed bills found in this period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Table Footer */}
            <div className="daywise-table-footer">
              <div className="footer-right" style={{ marginLeft: 'auto' }}>
                Net sales = bill totals − returns · excluding cancelled bills
              </div>
            </div>
          </div>

          {/* 7. CASHIER PERFORMANCE (OWNER / MANAGER ONLY) */}
          {(userRole === 'owner' || userRole === 'manager') && data.cashierPerformance && (
            <div className="card sales-cashier-card">
              <div className="cashier-card-header">
                <div>
                  <h3 className="cashier-heading">Cashier Performance</h3>
                  <div className="cashier-sub">By billing user • {data.filters.rangeDays} days</div>
                </div>
              </div>

              <div className="cashier-table-scroll">
                <table className="cashier-table">
                  <thead>
                    <tr>
                      <th>CASHIER</th>
                      <th className="col-num">SALES</th>
                      <th className="col-num">BILLS</th>
                      <th className="col-num">AVG BILL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cashierPerformance.rows.map((cashier) => (
                      <tr key={cashier.userId}>
                        <td>
                          <div className="cashier-name font-bold">{cashier.userName}</div>
                          <div className="cashier-counter text-muted">{cashier.counterName}</div>
                        </td>
                        <td className="col-num mono font-bold" style={{ color: '#14453E' }}>
                          {formatRupees(cashier.salesMinor)}
                        </td>
                        <td className="col-num mono">{cashier.billsCount.toLocaleString('en-IN')}</td>
                        <td className="col-num mono">
                          {formatRupees(cashier.avgBillMinor)}
                        </td>
                      </tr>
                    ))}

                    {data.cashierPerformance.rows.length === 0 && (
                      <tr>
                        <td colSpan={4} className="table-empty-row">
                          No cashier activity found for the selected filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Cashier Summary Strip */}
              <div className="cashier-summary-strip">
                <div className="strip-item">
                  <span className="strip-icon" style={{ display: 'inline-flex', alignItems: 'center' }}>
                    <FileSpreadsheetIcon />
                  </span>
                  <span>
                    Voided bills: <strong>{data.cashierPerformance.summaryStrip.voidedBillsCount}</strong> (
                    {formatRupees(data.cashierPerformance.summaryStrip.voidedTotalMinor)})
                  </span>
                </div>
                <span className="strip-divider">•</span>
                <div className="strip-item">
                  <span>Discounts given: <strong>{formatRupees(data.cashierPerformance.summaryStrip.discountsGivenMinor)}</strong></span>
                </div>
                <span className="strip-divider">•</span>
                <div className="strip-item">
                  <span>Bills on credit: <strong>{data.cashierPerformance.summaryStrip.billsOnCreditCount}</strong></span>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* SCHEDULE DAILY REPORT MODAL */}
      {showScheduleModal && (
        <div
          className="modal-backdrop sales-schedule-modal-backdrop"
          onClick={() => setShowScheduleModal(false)}
        >
          <div
            className="sales-custom-modal sales-schedule-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="scheduleModalTitle"
          >
            <div className="sales-modal-header">
              <div className="sales-modal-title-wrap">
                <div className="sales-modal-icon-badge" style={{ background: 'rgba(18, 71, 64, 0.1)', color: '#14453E' }}>
                  <MailReportIcon />
                </div>
                <div>
                  <h3 id="scheduleModalTitle" className="sales-modal-title">Schedule Daily Sales Report</h3>
                  <p className="sales-modal-subtitle">Automated daily closing sales digest delivered via Email</p>
                </div>
              </div>
              <button
                type="button"
                className="sales-modal-close-btn"
                onClick={() => setShowScheduleModal(false)}
                aria-label="Close modal"
              >
                <CloseModalIcon />
              </button>
            </div>
            <div className="sales-modal-body">
              <p style={{ color: '#647a77', fontSize: '0.88rem', margin: '0 0 1.25rem 0', lineHeight: 1.55 }}>
                Receive a comprehensive daily store closing report directly in your inbox containing Total Revenue, Completed Bills, Gross Profit, Top Products Sold, and Payment Breakdown.
              </p>
              <div className="sales-date-input-wrap">
                <label className="sales-date-label" htmlFor="scheduleEmailInput">
                  <span>Recipient Email Address</span>
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <span
                    style={{
                      position: 'absolute',
                      left: '12px',
                      color: '#14453E',
                      display: 'flex',
                      alignItems: 'center',
                      pointerEvents: 'none',
                    }}
                  >
                    <MailReportIcon />
                  </span>
                  <input
                    id="scheduleEmailInput"
                    type="email"
                    className="sales-date-field"
                    style={{
                      paddingLeft: '2.4rem',
                      borderColor: emailTouched && !isValidEmail ? '#ef4444' : undefined,
                    }}
                    placeholder="owner@example.com"
                    value={scheduleEmail}
                    onChange={(e) => {
                      setScheduleEmail(e.target.value);
                      setEmailTouched(true);
                      if (scheduleError) setScheduleError('');
                    }}
                    onBlur={() => setEmailTouched(true)}
                    autoComplete="email"
                  />
                </div>
                {emailTouched && !isValidEmail && (
                  <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '6px', fontWeight: 500 }}>
                    Please enter a valid email address (e.g., owner@example.com)
                  </div>
                )}
                {scheduleError && (
                  <div style={{ color: '#ef4444', fontSize: '0.78rem', marginTop: '6px', fontWeight: 500 }}>
                    {scheduleError}
                  </div>
                )}
              </div>
            </div>
            <div className="sales-modal-footer">
              <button
                type="button"
                className="sales-modal-btn-cancel"
                onClick={() => setShowScheduleModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="sales-modal-btn-apply"
                onClick={handleSendScheduleReport}
                disabled={scheduleSent || !isValidEmail}
                style={{ background: '#14453E' }}
              >
                {scheduleSent ? 'Sending & Saving Schedule...' : 'Save & Enable Email Report'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
