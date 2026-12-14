// electron/urlPolicy.cjs
// Pure, zero-dependency URL & popup security policy helpers for Electron desktop wrapper.
'use strict';

const PRODUCTION_ORIGINS = new Set(['https://pbs.atriowings.in']);
const SAFE_VPA_RE = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$/;

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '::1' ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(h) ||
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
  );
}

function isRazorpayHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return h === 'razorpay.com' || h.endsWith('.razorpay.com');
}

function hasEmbeddedCredentials(parsed) {
  return Boolean(parsed.username || parsed.password);
}

/**
 * Checks whether a URL is a valid navigation/origin target for the main desktop window.
 */
function isTrustedMainOrigin(urlStr, opts = {}) {
  const { isDev = false, extraOrigin = '' } = opts;
  try {
    const parsed = new URL(String(urlStr || ''));
    if (hasEmbeddedCredentials(parsed)) return false;

    if (PRODUCTION_ORIGINS.has(parsed.origin)) {
      return parsed.protocol === 'https:';
    }

    if (extraOrigin) {
      try {
        const extraParsed = new URL(extraOrigin);
        if (parsed.origin === extraParsed.origin && (parsed.protocol === 'https:' || (isDev && parsed.protocol === 'http:'))) {
          return true;
        }
      } catch {}
    }

    if (isDev && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
      return isPrivateOrLoopbackHost(parsed.hostname);
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Validates URL values passed to IPC `save-server-url`.
 */
function sanitizeConfigurableServerUrl(urlStr, opts = {}) {
  const { isDev = false } = opts;
  try {
    const clean = String(urlStr || '').trim();
    if (!clean) return null;
    const parsed = new URL(clean);
    if (hasEmbeddedCredentials(parsed)) return null;
    if (parsed.protocol !== 'https:' && !(isDev && parsed.protocol === 'http:')) {
      return null;
    }
    if (PRODUCTION_ORIGINS.has(parsed.origin)) {
      return parsed.href;
    }
    if (isDev && isPrivateOrLoopbackHost(parsed.hostname)) {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Main window `setWindowOpenHandler` decision logic.
 * - `about:blank` or `https://*.razorpay.com` (port 443, no credentials) -> allow child window (no preload)
 * - validated `upi://pay?pa=...` -> external OS intent
 * - everything else (`javascript:`, `data:`, `file:`, `intent:`, arbitrary `https:`) -> deny
 */
function classifyPopupUrl(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!raw || raw === 'about:blank') {
    return { action: 'allow-window', url: 'about:blank' };
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { action: 'deny', reason: 'Malformed URL' };
  }

  if (parsed.protocol === 'upi:') {
    const pathname = String(parsed.pathname || '').replace(/^\/+/, '').toLowerCase();
    const host = String(parsed.hostname || '').toLowerCase();
    const isPay = host === 'pay' || pathname === 'pay';
    const pa = parsed.searchParams.get('pa') || '';
    if (isPay && SAFE_VPA_RE.test(pa.trim())) {
      return { action: 'external-upi', url: parsed.toString() };
    }
    return { action: 'deny', reason: 'Invalid UPI deep link' };
  }

  if (parsed.protocol === 'https:') {
    if (hasEmbeddedCredentials(parsed)) {
      return { action: 'deny', reason: 'Embedded credentials prohibited' };
    }
    if (parsed.port && parsed.port !== '443') {
      return { action: 'deny', reason: 'Non-standard HTTPS port prohibited' };
    }
    if (isRazorpayHost(parsed.hostname)) {
      return { action: 'allow-window', url: parsed.toString() };
    }
    return { action: 'deny', reason: 'Untrusted popup domain' };
  }

  return { action: 'deny', reason: `Blocked protocol ${parsed.protocol}` };
}

/**
 * Navigation/redirect guard inside Razorpay payment child windows (allows HTTPS bank 3DS/ACS pages).
 */
function isAllowedChildNavigationUrl(urlStr) {
  const raw = String(urlStr || '').trim();
  if (!raw || raw === 'about:blank') return true;
  try {
    const parsed = new URL(raw);
    if (hasEmbeddedCredentials(parsed)) return false;
    if (parsed.protocol !== 'https:') return false;
    if (parsed.port && parsed.port !== '443') return false;
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

module.exports = {
  PRODUCTION_ORIGINS,
  isPrivateOrLoopbackHost,
  isRazorpayHost,
  isTrustedMainOrigin,
  sanitizeConfigurableServerUrl,
  classifyPopupUrl,
  isAllowedChildNavigationUrl,
};
