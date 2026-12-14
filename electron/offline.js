// electron/offline.js
// CSP-safe offline fallback controller (strictly uses textContent / value; never innerHTML).
'use strict';

(function initOfflinePage() {
  var params = new URLSearchParams(window.location.search || '');
  var targetUrl = params.get('target') || 'https://pbs.atriowings.in/';
  var errorMsg = params.get('error') || '';

  var targetEl = document.getElementById('target-url');
  var errorEl = document.getElementById('error-detail');
  var inputEl = document.getElementById('server-url-input');
  var retryBtn = document.getElementById('retry-btn');
  var resetBtn = document.getElementById('reset-btn');
  var saveBtn = document.getElementById('save-url-btn');

  if (targetEl) targetEl.textContent = targetUrl;
  if (inputEl) inputEl.value = targetUrl;
  if (errorEl && errorMsg) {
    errorEl.hidden = false;
    errorEl.textContent = errorMsg;
  }

  var api = window.electronAPI;

  if (api && typeof api.getServerUrl === 'function') {
    api.getServerUrl().then(function (saved) {
      if (saved && targetEl && inputEl) {
        targetEl.textContent = saved;
        inputEl.value = saved;
      }
    }).catch(function () {});
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', function () {
      var next = (inputEl && inputEl.value) ? inputEl.value : targetUrl;
      if (/^https:\/\//i.test(next) || /^http:\/\/(localhost|127\.0\.0\.1)/i.test(next)) {
        window.location.assign(next);
      } else {
        window.location.reload();
      }
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      var defUrl = 'https://pbs.atriowings.in/';
      if (api && typeof api.saveServerUrl === 'function') {
        api.saveServerUrl(defUrl).then(function (ok) {
          if (ok) window.location.assign(defUrl);
        }).catch(function () {});
      }
    });
  }

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      var val = (inputEl && inputEl.value ? inputEl.value : '').trim();
      if (!val || !api || typeof api.saveServerUrl !== 'function') return;
      api.saveServerUrl(val).then(function (ok) {
        if (ok) {
          if (targetEl) targetEl.textContent = val;
          window.location.assign(val);
        } else if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent = 'Blocked untrusted server URL.';
        }
      }).catch(function (err) {
        if (errorEl) {
          errorEl.hidden = false;
          errorEl.textContent = (err && err.message) || 'Failed to save server URL.';
        }
      });
    });
  }
})();
