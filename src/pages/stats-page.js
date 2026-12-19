/**
 * stats-page.js - 扩展选项页逻辑
 * 展示本地数据、云端聚合统计，以及使用记录 / 更新日志 / 关于
 */

const STATS_SUMMARY_URL = 'https://addon-analytics.hubp.org/stats/summary';
const STATS_FALLBACK_URL = 'https://addon-analytics-hubp.tbedu.top/stats/summary';
const STATS_COLLECT_URL = 'https://addon-analytics.hubp.org/stats/collect';
const STATS_COLLECT_FALLBACK_URL = 'https://addon-analytics-hubp.tbedu.top/stats/collect';

const USAGE_KEY = 'gh_accelerator_usage_log';

const TYPE_LABEL = {
  accelerate: '加速',
  always: '始终加速',
  silent: '静默加速',
  copy: '复制链接',
  open: '打开链接',
  unknown: '其他'
};

const CHANGELOG = [
  {
    version: '1.1.2', date: '2026-12', items: [
      '新增静默模式：不拦截原始下载链接，仅在下载链接旁显示「⚡ 加速」标识，点击标识才加速',
      '新增公告栏（popup / 下载拦截页 / 统计页共用），支持等级配色、详情链接与关闭记忆',
      '官网 hubp.org 可读取本地节点测速结果与使用计数（只读联动）',
      '新增油猴脚本版本（Tampermonkey / Violentmonkey）',
      '节点列表请求带时间戳，避免中间层缓存旧列表'
    ]
  },
  {
    version: '1.1.1', date: '2026-10', items: [
      '界面图标统一为 Octicons',
      '修复 releases/latest 与 raw 链接漏拦',
      '重写右键提示样式'
    ]
  },
  {
    version: '1.1.0', date: '2026-08', items: [
      '新增页面级抗 IDM 绕过拦截',
      '地理位置检测改用 Cloudflare trace 端点'
    ]
  },
  {
    version: '1.0.9', date: '2026-07', items: [
      '优化功能实现，修复右键菜单错误捕获'
    ]
  },
  {
    version: '1.0.8', date: '2026-06', items: [
      '新增匿名使用统计功能及配套页面'
    ]
  },
  {
    version: '1.0', date: '2026-04', items: [
      '扩展首发，覆盖 Chrome / Edge / Firefox'
    ]
  }
];

const ABOUT_LINKS = [
  { label: 'GitHub 仓库', href: 'https://github.com/hubporg/ghproxy-extension' },
  { label: '问题反馈', href: 'https://github.com/hubporg/ghproxy-extension/issues' },
  { label: '安装教程', href: 'https://www.hubp.org/projects/extension/install' },
  { label: '项目主页', href: 'https://www.hubp.org/projects/extension' }
];

/**
 * 手动上报本地 pending 数据（不依赖 background.js 消息）
 */
async function flushPendingStats() {
  const keys = {
    pending: 'gh_accelerator_pending_report',
    privacy: 'privacy_accepted',
  };
  const result = await browser.storage.local.get([keys.pending, keys.privacy]);
  if (result[keys.privacy] !== true) return { skipped: 'privacy' };

  const pending = result[keys.pending];
  if (!pending || (pending.jump === 0 && pending.install === 0)) return { skipped: 'empty' };

  // 检测浏览器类型
  const ua = (navigator.userAgent || '').toLowerCase();
  const browserType = ua.includes('firefox') ? 'firefox' : 'chromium';
  const manifest = browser.runtime.getManifest();

  const payload = {
    jumps: pending.jump || 0,
    installs: pending.install || 0,
    browser: browserType,
    version: manifest.version,
    timestamp: Date.now(),
  };

  // 先主源后备用源
  for (const url of [STATS_COLLECT_URL, STATS_COLLECT_FALLBACK_URL]) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        await browser.storage.local.set({ [keys.pending]: { jump: 0, install: 0 } });
        return { success: true, payload };
      }
    } catch (err) {
      console.warn('上报失败，尝试下一个源:', url, err);
    }
  }
  return { success: false };
}

async function loadStats() {
  const contentEl = document.getElementById('content');

  try {
    // 1. 读取本地数据
    const localResult = await browser.storage.local.get([
      'gh_accelerator_jump_count',
      'gh_accelerator_install_count',
      'privacy_accepted',
      USAGE_KEY,
    ]);
    const localStats = {
      jumpCount: localResult.gh_accelerator_jump_count || 0,
      installCount: localResult.gh_accelerator_install_count || 0,
    };
    const privacyAccepted = localResult.privacy_accepted === true;
    const usageLog = localResult[USAGE_KEY] || [];

    // 2. 读取云端数据
    let cloudStats = null;
    let cloudError = null;
    try {
      const res = await fetch(STATS_SUMMARY_URL);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      cloudStats = await res.json();
    } catch (err1) {
      console.warn('主源失败，尝试备用源:', err1);
      try {
        const res2 = await fetch(STATS_FALLBACK_URL);
        if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
        cloudStats = await res2.json();
      } catch (err2) {
        cloudError = err2.message;
        console.error('备用源也失败:', err2);
      }
    }

    // 3. 渲染
    renderStats(contentEl, localStats, cloudStats, cloudError, privacyAccepted, usageLog);
  } catch (err) {
    contentEl.innerHTML = `
      <div class="notice-card error">
        <p><strong>加载失败</strong>：${err.message}</p>
      </div>
    `;
  }
}

function formatNumber(n) {
  if (n === undefined || n === null) return '-';
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return n.toLocaleString();
}

function formatTime(isoString) {
  if (!isoString) return '-';
  const d = new Date(isoString);
  const now = new Date();
  const diffMs = now - d;
  const diffMin = Math.floor(diffMs / 60000);

  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} 天前`;
}

function formatTs(ms) {
  if (!ms) return '-';
  const diffMin = Math.floor((Date.now() - ms) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const d = new Date(ms);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderUsage(log) {
  if (!log || !log.length) {
    return `<div class="notice-card"><p>暂无使用记录。加速、复制或打开链接后，这里会显示最近 50 条记录（仅存本机）。</p></div>`;
  }
  let rows = '';
  for (const it of log) {
    const label = TYPE_LABEL[it.type] || TYPE_LABEL.unknown;
    // 兼容早期只存 target 的记录
    const repo = escapeHtml(it.repo || it.target || '-');
    const file = it.repo ? escapeHtml(it.file || '') : '';
    const url = escapeHtml(it.url || '');
    rows += `
      <div class="usage-item"${url ? ` title="${url}"` : ''}>
        <span class="usage-badge" data-type="${escapeHtml(it.type || 'unknown')}">${label}</span>
        <div class="usage-main">
          <div class="usage-repo">${repo}</div>
          ${file ? `<div class="usage-file">${file}</div>` : ''}
        </div>
        <span class="usage-time">${formatTs(it.ts)}</span>
      </div>
    `;
  }
  return `
    <div class="usage-list">${rows}</div>
    <div style="text-align:center;margin-top:12px;">
      <button class="btn btn-secondary" data-action="clear-usage">清空记录</button>
    </div>
  `;
}

function renderChangelog() {
  return CHANGELOG.map(c => `
    <div class="changelog-item">
      <div class="changelog-head">
        <span class="changelog-version">v${c.version}</span>
        <span class="changelog-date">${c.date}</span>
      </div>
      <ul class="changelog-list">
        ${c.items.map(i => `<li>${escapeHtml(i)}</li>`).join('')}
      </ul>
    </div>
  `).join('');
}

function renderAbout() {
  return `<div class="about-links">${ABOUT_LINKS.map(l =>
    `<a class="btn btn-secondary" href="${l.href}" target="_blank" rel="noreferrer">${l.label}</a>`
  ).join('')}</div>`;
}

function renderStats(container, local, cloud, cloudError, privacyAccepted, usageLog) {
  let html = '';

  // 隐私状态
  html += `
    <div class="section">
      <div class="section-title">隐私状态</div>
      <div class="notice-card ${privacyAccepted ? 'info' : 'warning'}">
        <p><strong>匿名统计：${privacyAccepted ? '已启用' : '已禁用'}</strong></p>
        <p>${privacyAccepted
      ? '统计数据会定期上传至云端进行汇总，不包含任何个人信息。'
      : '匿名统计已关闭，不会上传任何数据。您可以在隐私政策页面重新启用。'
    }</p>
      </div>
    </div>
  `;

  // 本机统计
  html += `
    <div class="section">
      <div class="section-title">本机数据</div>
      <div class="stat-grid">
        <div class="stat-card">
          <div class="stat-number">${formatNumber(local.jumpCount)}</div>
          <div class="stat-label">本机加速次数</div>
        </div>
        <div class="stat-card">
          <div class="stat-number">${formatNumber(local.installCount)}</div>
          <div class="stat-label">本机安装/更新</div>
        </div>
      </div>
      <div class="notice-card">
        <p>以上数据仅存储在本浏览器中，不会单独上传。</p>
      </div>
    </div>
  `;

  // 使用记录
  html += `
    <div class="section">
      <div class="section-title">使用记录</div>
      ${renderUsage(usageLog)}
    </div>
  `;

  // 云端统计
  if (cloud) {
    const installsBrowser = cloud.installs_by_browser || {};
    const jumpsBrowser = cloud.jumps_by_browser || {};
    const installsVersion = cloud.installs_by_version || {};
    const jumpsVersion = cloud.jumps_by_version || {};

    html += `
      <div class="section">
        <div class="section-title">全网数据（所有用户）</div>
        <div class="stat-grid">
          <div class="stat-card">
            <div class="stat-number">${formatNumber(cloud.total_jumps)}</div>
            <div class="stat-label">累计加速</div>
          </div>
          <div class="stat-card">
            <div class="stat-number">${formatNumber(cloud.total_installs)}</div>
            <div class="stat-label">累计安装/更新</div>
          </div>
        </div>
      </div>
    `;

    // 按浏览器拆分
    html += `
      <div class="section">
        <div class="section-title">按浏览器统计</div>
        <table class="data-table">
          <thead>
            <tr>
              <th>浏览器</th>
              <th>加速次数</th>
              <th>安装/更新</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Chromium</td>
              <td>${formatNumber(jumpsBrowser.chromium || 0)}</td>
              <td>${formatNumber(installsBrowser.chromium || 0)}</td>
            </tr>
            <tr>
              <td>Firefox</td>
              <td>${formatNumber(jumpsBrowser.firefox || 0)}</td>
              <td>${formatNumber(installsBrowser.firefox || 0)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    `;

    // 按版本拆分
    const allVersions = Array.from(new Set([...Object.keys(installsVersion), ...Object.keys(jumpsVersion)]))
      .sort((a, b) => b.localeCompare(a));

    if (allVersions.length > 0) {
      let versionRows = '';
      for (const v of allVersions) {
        const j = jumpsVersion[v] || 0;
        const i = installsVersion[v] || 0;
        versionRows += `
          <tr>
            <td>v${v}</td>
            <td>${formatNumber(j)}</td>
            <td>${formatNumber(i)}</td>
          </tr>
        `;
      }
      html += `
        <div class="section">
          <div class="section-title">按版本统计</div>
          <table class="data-table">
            <thead>
              <tr>
                <th>版本</th>
                <th>加速次数</th>
                <th>安装/更新</th>
              </tr>
            </thead>
            <tbody>
              ${versionRows}
            </tbody>
          </table>
        </div>
      `;
    }

    // 最后更新 + 刷新按钮
    html += `
      <div class="section" style="text-align: center;">
        <p style="font-size: 12px; color: #999; margin-bottom: 12px;">数据更新于 ${formatTime(cloud.last_updated)}</p>
        <button class="btn btn-secondary" data-action="refresh">刷新数据</button>
      </div>
    `;
  } else if (cloudError) {
    html += `
      <div class="section">
        <div class="section-title">全网数据</div>
        <div class="notice-card error">
          <p><strong>云端数据加载失败</strong>：${cloudError}</p>
        </div>
        <div style="text-align: center;">
          <button class="btn btn-secondary" data-action="retry">重试</button>
        </div>
      </div>
    `;
  }

  // 更新日志
  html += `
    <div class="section">
      <div class="section-title">更新日志</div>
      <div class="changelog">${renderChangelog()}</div>
    </div>
  `;

  // 关于
  html += `
    <div class="section">
      <div class="section-title">关于</div>
      ${renderAbout()}
    </div>
  `;

  container.innerHTML = html;
}

// 隐私政策链接
document.getElementById('privacy-link').addEventListener('click', (e) => {
  e.preventDefault();
  browser.tabs.create({ url: browser.runtime.getURL('src/pages/privacy.html') });
});

// 触发一次上报并刷新数据
async function refreshAndFlush() {
  const result = await flushPendingStats();
  console.log('[Stats] 手动上报结果:', result);
  await loadStats();
}

// 初始化
loadStats();

// 公告：独立异步加载，失败不影响统计页
if (window.__GHXAnnouncement) window.__GHXAnnouncement.init({ host: 'announcement-host' });

// 事件委托：处理动态生成的按钮
document.getElementById('content').addEventListener('click', async (e) => {
  const btn = e.target instanceof Element ? e.target.closest('[data-action]') : null;
  if (!btn) return;
  const action = btn.dataset.action;
  if (action === 'refresh') {
    refreshAndFlush();
  } else if (action === 'retry') {
    loadStats();
  } else if (action === 'clear-usage') {
    if (confirm('确定清空本机使用记录吗？')) {
      await browser.storage.local.set({ [USAGE_KEY]: [] });
      loadStats();
    }
  }
});
