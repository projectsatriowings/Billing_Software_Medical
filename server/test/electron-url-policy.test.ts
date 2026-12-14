import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../../electron/urlPolicy.cjs');

test('Electron URL Policy — popup classifier allows Razorpay & valid UPI and blocks dangerous schemes', () => {
  assert.equal(policy.classifyPopupUrl('about:blank').action, 'allow-window');
  assert.equal(policy.classifyPopupUrl('https://api.razorpay.com/v1/checkout/embedded').action, 'allow-window');
  assert.equal(policy.classifyPopupUrl('https://checkout.razorpay.com/v1/checkout.js').action, 'allow-window');
  assert.equal(policy.classifyPopupUrl('https://razorpay.com/payment').action, 'allow-window');

  const upiOk = policy.classifyPopupUrl('upi://pay?pa=atriowings@okicici&pn=Atriowings&am=999');
  assert.equal(upiOk.action, 'external-upi');

  assert.equal(policy.classifyPopupUrl('upi://pay?pa=bad-vpa').action, 'deny');
  assert.equal(policy.classifyPopupUrl('javascript:alert(1)').action, 'deny');
  assert.equal(policy.classifyPopupUrl('data:text/html,<script>alert(1)</script>').action, 'deny');
  assert.equal(policy.classifyPopupUrl('file:///C:/Windows/System32/calc.exe').action, 'deny');
  assert.equal(policy.classifyPopupUrl('intent://scan/#Intent').action, 'deny');
  assert.equal(policy.classifyPopupUrl('http://api.razorpay.com/v1/pay').action, 'deny');
  assert.equal(policy.classifyPopupUrl('https://user:pass@api.razorpay.com/v1/pay').action, 'deny');
  assert.equal(policy.classifyPopupUrl('https://api.razorpay.com:8443/v1/pay').action, 'deny');
  assert.equal(policy.classifyPopupUrl('https://evil-razorpay.com/phish').action, 'deny');
  assert.equal(policy.classifyPopupUrl('https://google.com').action, 'deny');
});

test('Electron URL Policy — child window 3DS navigation allows HTTPS banks and blocks insecure schemes', () => {
  assert.equal(policy.isAllowedChildNavigationUrl('about:blank'), true);
  assert.equal(policy.isAllowedChildNavigationUrl('https://acs.hdfcbank.com/3ds/challenge'), true);
  assert.equal(policy.isAllowedChildNavigationUrl('https://netbanking.sbi.co.in/auth'), true);

  assert.equal(policy.isAllowedChildNavigationUrl('http://acs.hdfcbank.com/3ds'), false);
  assert.equal(policy.isAllowedChildNavigationUrl('file:///etc/passwd'), false);
  assert.equal(policy.isAllowedChildNavigationUrl('javascript:alert(1)'), false);
  assert.equal(policy.isAllowedChildNavigationUrl('data:text/html,hi'), false);
  assert.equal(policy.isAllowedChildNavigationUrl('https://user@acs.bank.com/3ds'), false);
});

test('Electron URL Policy — main origin & configurable server URL enforce pbs.atriowings.in in prod', () => {
  assert.equal(policy.isTrustedMainOrigin('https://pbs.atriowings.in/#dashboard', { isDev: false }), true);
  assert.equal(policy.isTrustedMainOrigin('https://evil.example.com/', { isDev: false }), false);
  assert.equal(policy.isTrustedMainOrigin('http://localhost:3001/', { isDev: false }), false);
  assert.equal(policy.isTrustedMainOrigin('http://localhost:3001/', { isDev: true }), true);
  assert.equal(policy.isTrustedMainOrigin('http://192.168.1.25:3001/', { isDev: true }), true);

  assert.equal(policy.sanitizeConfigurableServerUrl('https://pbs.atriowings.in/', { isDev: false }), 'https://pbs.atriowings.in/');
  assert.equal(policy.sanitizeConfigurableServerUrl('https://evil.example.com/', { isDev: false }), null);
  assert.equal(policy.sanitizeConfigurableServerUrl('javascript:alert(1)', { isDev: true }), null);
  assert.equal(policy.sanitizeConfigurableServerUrl('https://user@pbs.atriowings.in/', { isDev: true }), null);
});
