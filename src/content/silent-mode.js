// GitHub Accelerator - 静默模式：在 GitHub 下载链接旁注入「⚡ 加速」标识
//
// 只在已同意隐私政策且开启「静默模式」（gh_accelerator_silent_mode）时生效：
//   - 不拦截原始下载链接（点原链接走浏览器原生行为，不自动加速）
//   - 在可识别的下载链接旁插入一个「⚡ 加速」按钮，点击后才使用加速链接
(function () {
  'use strict';

  // Firefox 内容脚本沙箱里 link-patterns 挂在 globalThis 上，window 上取不到；Chrome 两者等价
  var patterns = (typeof globalThis !== 'undefined' && globalThis.__GHX_LINK_PATTERNS__) || window.__GHX_LINK_PATTERNS__;
  if (!patterns) return;

  // Firefox 原生提供 Promise 风格的 browser；Chrome 只有 chrome
  var api = (typeof browser !== 'undefined' && browser && browser.storage) ? browser : chrome;

  var BADGE_ATTR = 'data-ghx-silent-badge';
  var active = false;
  var observer = null;
  var scanTimer = null;
  var badges = new Map(); // anchor -> badge

  function isDownloadLink(anchor) {
    try {
      if (!anchor || !anchor.href) return false;
      var url = new URL(anchor.href, window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
      return patterns.isGitHubHostname(url.hostname) && patterns.isGitHubDownloadUrl(url.href);
    } catch (e) {
      return false;
    }
  }

  function createBadge(anchor) {
    var badge = document.createElement('button');
    badge.type = 'button';
    badge.setAttribute(BADGE_ATTR, '1');
    badge.setAttribute('aria-label', '使用加速链接下载');
    badge.title = '使用加速链接加速下载（静默模式）';
    badge.textContent = '⚡ 加速';
    badge.style.cssText = [
      'display:inline-flex', 'align-items:center', 'gap:2px',
      'margin:0 0 0 8px', 'padding:2px 9px',
      'border:1px solid rgba(9,105,218,.45)', 'border-radius:999px',
      'background:#ddf4ff', 'color:#0969da',
      'font:600 12px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
      'cursor:pointer', 'vertical-align:middle', 'white-space:nowrap',
      'text-transform:none', 'letter-spacing:normal', 'box-shadow:none',
      'width:auto', 'height:auto', 'min-width:0', 'max-width:none',
      'text-decoration:none', 'appearance:none', '-webkit-appearance:none'
    ].join(';');

    badge.addEventListener('mouseenter', function () { badge.style.background = '#b6e3ff'; });
    badge.addEventListener('mouseleave', function () { badge.style.background = '#ddf4ff'; });

    badge.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
      if (badge.disabled) return;

      var linkUrl = anchor.href;
      if (!linkUrl) return;

      badge.disabled = true;
      badge.style.opacity = '0.7';
      badge.style.cursor = 'progress';
      badge.textContent = '加速中…';

      api.runtime.sendMessage({ type: 'SILENT_ACCELERATE', url: linkUrl })
        .then(function (res) {
          if (!res || !res.success) throw new Error((res && res.error) || '加速失败');
        })
        .catch(function () {
          badge.disabled = false;
          badge.style.opacity = '';
          badge.style.cursor = 'pointer';
          badge.textContent = '⚡ 加速';
        });
    });

    return badge;
  }

  function scan() {
    scanTimer = null;
    if (!active) return;

    // 清理断开或不再匹配的标识
    badges.forEach(function (badge, anchor) {
      if (!anchor.isConnected || !isDownloadLink(anchor)) {
        if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
        badges.delete(anchor);
      } else if (!badge.isConnected) {
        anchor.insertAdjacentElement('afterend', badge);
      }
    });

    var anchors = document.querySelectorAll('a[href]');
    for (var i = 0; i < anchors.length; i++) {
      var anchor = anchors[i];
      if (badges.has(anchor)) continue;
      if (!isDownloadLink(anchor)) continue;
      if (!anchor.parentNode) continue;

      var badge = createBadge(anchor);
      anchor.insertAdjacentElement('afterend', badge);
      badges.set(anchor, badge);
    }
  }

  function scheduleScan() {
    if (!active || scanTimer) return;
    scanTimer = setTimeout(scan, 120);
  }

  function start() {
    if (active) return;
    active = true;
    if (!observer) {
      observer = new MutationObserver(scheduleScan);
    }
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href']
    });
    scheduleScan();
  }

  function stop() {
    active = false;
    if (observer) observer.disconnect();
    if (scanTimer) {
      clearTimeout(scanTimer);
      scanTimer = null;
    }
    badges.forEach(function (badge) {
      if (badge && badge.parentNode) badge.parentNode.removeChild(badge);
    });
    badges.clear();
    document.querySelectorAll('[' + BADGE_ATTR + ']').forEach(function (el) { el.remove(); });
  }

  function refresh() {
    try {
      api.storage.local.get(['privacy_accepted', 'gh_accelerator_silent_mode'])
        .then(function (res) {
          var should = !!(res && res.privacy_accepted === true && res.gh_accelerator_silent_mode === true);
          if (should) start(); else stop();
        })
        .catch(function () { stop(); });
    } catch (e) {
      stop();
    }
  }

  try {
    api.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local') return;
      if (changes.privacy_accepted || changes.gh_accelerator_silent_mode) refresh();
    });
  } catch (e) { /* noop */ }

  refresh();
})();
