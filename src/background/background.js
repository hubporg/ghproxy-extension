import '../lib/browser-polyfill.js';
import '../shared/link-patterns.js';
import * as stats from './stats.js';

const LINK_PATTERNS = globalThis.__GHX_LINK_PATTERNS__;

const CONFIG = {
  API_URL: 'https://hubp.tbedu.top/nodes.json',
  CACHE_KEY: 'gh_accelerator_best_node',
  CACHE_DURATION: 2 * 60 * 60 * 1000,
  SPEED_TEST_COUNT: 'all',
  SPEED_TEST_TIMEOUT: 5000,
  // Cloudflare 边缘节点自带的 trace 端点（text/plain，返回访问者自己的 loc 国家码与 ip），
  // 无需服务器、无限次数；gh.dpik.top 为自有域名优先，其余为兜底
  CF_TRACE_ENDPOINTS: [
    'https://gh.dpik.top/cdn-cgi/trace',
    'https://www.visa.cn/cdn-cgi/trace',
    'https://www.cloudflare.com/cdn-cgi/trace'
  ],
  INTEGRITY_TEST: {
    localIcon: 'src/icons/icon128.png',
    remoteIconUrl: 'https://raw.githubusercontent.com/hubporg/ghproxy-extension/refs/heads/main/src/icons/icon128.png',
    cloudIconUrl: 'https://hubp.tbedu.top/icons/icon128.png'
  },
FALLBACK_NODES: [
    'https://gh.dpik.top',
    'https://github.tbap.top'
  ]
};

function transformUrl(originalUrl) {
  try {
    const url = new URL(originalUrl);
    const hostname = url.hostname;
    const pathname = url.pathname;

    if (hostname === 'codeload.github.com') {
      const match = pathname.match(/^\/([^\/]+)\/([^\/]+)\/(zip|tar\.gz)\/(.+)$/);
      if (match) {
        const [, user, repo, format, ref] = match;
        const extension = format === 'zip' ? '.zip' : '.tar.gz';
        console.log(`[URL Transform] codeload → archive: ${pathname} -> /${user}/${repo}/archive/${ref}${extension}`);
        return `https://github.com/${user}/${repo}/archive/${ref}${extension}`;
      }
      return null;
    }

    if (hostname === 'github.com' && pathname.includes('/blob/')) {
      const transformed = pathname.replace('/blob/', '/raw/');
      console.log(`[URL Transform] blob → raw: ${pathname} -> ${transformed}`);
      return `https://github.com${transformed}`;
    }

    if (hostname === 'raw.githubusercontent.com') {
      return originalUrl;
    }

    if (hostname === 'github.com') {
      if (pathname.includes('/releases/download/') ||
        pathname.includes('/releases/latest/download/') ||
        pathname.includes('/archive/') ||
        pathname.includes('/raw/')) {
        return originalUrl;
      }
    }

    if (hostname === 'gist.githubusercontent.com') {
      console.warn('[URL Transform] gist 域名可能不被支持:', originalUrl);
      return originalUrl;
    }

    return null;
  } catch (error) {
    console.error('[URL Transform] 解析 URL 失败:', error);
    return null;
  }
}

async function detectLocation() {
  try {
    console.log('[GitHub Accelerator] 正在检测地理位置...');

    // 1. Cloudflare trace 端点（返回访问者自己的 IP 与国家码，不依赖第三方服务）
    for (const url of CONFIG.CF_TRACE_ENDPOINTS) {
      try {
        const response = await fetch(url, {
          headers: {
            'Origin': 'https://test.hubp.org'
          }
        });
        if (response.ok) {
          const location = parseCfTrace(await response.text());
          if (location) {
            console.log(`[GitHub Accelerator] 地理位置（${url}）：${location.country} (${location.ip})`);
            logGeoResult(location);
            return location;
          }
        }
      } catch (error) {
        console.warn(`[GitHub Accelerator] ${url} 不可用，尝试下一个...`, error);
      }
    }

    // 2. 第三方 JSON API 兜底（仅当 CF trace 端点全部不可用时）
    // 尝试使用 api.ipapi.is
    let data;
    try {
      const response1 = await fetch('https://api.ipapi.is/', {
        headers: {
          'Origin': 'https://test.hubp.org'
        }
      });
      data = await response1.json();
    } catch (error1) {
      // 如果失败，尝试备用 API api.ip.sb/geoip
      console.warn('[GitHub Accelerator] api.ipapi.is 失败，尝试备用 API...', error1);
      const response2 = await fetch('https://api.ip.sb/geoip', {
        headers: {
          'Origin': 'https://test.hubp.org'
        }
      });
      data = await response2.json();
    }

    const location = parseGeoLocation(data);
    if (location) {
      console.log(`[GitHub Accelerator] 地理位置（第三方兜底）：${location.country} (${location.ip})`);
      logGeoResult(location);
      return location;
    }
    return { ip: 'unknown', country: 'unknown', isChinaMainland: false, needProxy: true };
  } catch (error) {
    console.warn('[GitHub Accelerator] 地理位置检测失败，默认启用加速:', error);
    return { ip: 'unknown', country: 'unknown', isChinaMainland: false, needProxy: true };
  }
}

// 解析 Cloudflare trace 文本（逐行 key=value），取 loc（ISO 国家码）与 ip
function parseCfTrace(text) {
  if (!text) return null;
  const fields = {};
  for (const line of String(text).split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) fields[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  const country = (fields.loc || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) return null;
  const ip = fields.ip || 'unknown';
  return {
    ip: ip,
    country: country,
    isChinaMainland: country === 'CN', // 只有大陆有 GFW 防火墙
    needProxy: country === 'CN' // 只有大陆必须用代理
  };
}

// 解析地理信息（兼容自建端点与第三方 API 的字段差异）
function parseGeoLocation(data) {
  if (!data || typeof data !== 'object') return null;
  let country = data.country_code || data.countryCode || data.location?.country_code || '';
  if (typeof data.country === 'object' && data.country) {
    country = data.country.iso_code || country;
  } else if (typeof data.country === 'string' && data.country) {
    country = data.country;
  }
  if (country === '中国' || country === '中国大陆' || country === 'China') country = 'CN';
  const countryCode = String(country).toUpperCase();
  if (!countryCode || countryCode === 'UNKNOWN') return null;
  const ip = data.ip || data.query || data.ip_address || 'unknown';
  return {
    ip: ip,
    country: countryCode,
    isChinaMainland: countryCode === 'CN', // 只有大陆有 GFW 防火墙
    needProxy: countryCode === 'CN' // 只有大陆必须用代理
  };
}

function logGeoResult(location) {
  console.log(`[GitHub Accelerator] 是否受 GFW 限制（需代理）: ${location.needProxy ? '[OK] ✅ 是（中国大陆）' : '[FAIL] ❌ 否（可直接访问）'}`);
}

// 检测用户代理状态
async function checkProxyStatus() {
  try {
    console.log('[GitHub Accelerator] 正在检测用户代理状态...');

    // 检测地理位置
    const location = await detectLocation();

    // 如果用户在中国大陆，检查是否开启了代理
    if (location.isChinaMainland) {
      // 尝试访问 GitHub，检测是否开启代理
      const startTime = Date.now();
      let githubAccessible = false;

      try {
        // 使用 HEAD 请求快速检测 GitHub 是否可访问
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3000); // 3 秒超时

        await fetch('https://github.com', {
          method: 'HEAD',
          signal: controller.signal,
          headers: {
            'Origin': 'https://test.hubp.org'
          }
        });

        clearTimeout(timeoutId);
        githubAccessible = true;
      } catch (error) {
        githubAccessible = false;
      }

      const latency = Date.now() - startTime;

      if (githubAccessible && latency < 1000) {
        // GitHub 访问很快，可能开启了代理
        console.log(`[GitHub Accelerator] [OK] ✅ 检测到您可能已开启代理（访问延迟：${latency}ms）`);
        console.log(`[GitHub Accelerator] [INFO] ℹ️ 如果已开启代理，可以关闭扩展，直接使用代理访问 GitHub`);
      } else {
        console.log(`[GitHub Accelerator] [INFO] ℹ️ 未检测到代理，GitHub 访问延迟：${githubAccessible ? latency + 'ms' : '超时'}`);
      }
    }
  } catch (error) {
    console.warn('[GitHub Accelerator] 代理状态检测失败:', error);
  }
}

// 计算云端 icon 的 SHA-256 哈希值
async function calculateCloudIconHash() {
  try {
    console.log('[完整性检查] 正在获取云端 icon...');
    const response = await fetch(CONFIG.INTEGRITY_TEST.cloudIconUrl, {
      cache: 'no-cache'
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    CONFIG.INTEGRITY_TEST.cloudHash = hash;
    CONFIG.INTEGRITY_TEST.cloudIconSize = arrayBuffer.byteLength;
    console.log(`[完整性检查] 云端 icon 哈希: ${hash}`);
    console.log(`[完整性检查] 云端 icon 大小: ${arrayBuffer.byteLength} 字节`);
    return hash;
  } catch (error) {
    console.error('[完整性检查] 获取云端 icon 失败:', error);
    return null;
  }
}

// 验证本地文件是否被商店修改
async function verifyLocalIntegrity() {
  try {
    console.log('[完整性检查] 开始验证本地文件完整性...');
    const localHash = await calculateLocalIconHash();
    const cloudHash = await calculateCloudIconHash();

    if (!localHash || !cloudHash) {
      console.warn('[完整性检查] [WARN] ⚠️ 无法获取哈希，跳过验证');
      return { verified: false, useCloudFallback: true };
    }

    if (localHash === cloudHash) {
      console.log('[完整性检查] [OK] ✅ 本地文件与云端一致，未被修改');
      return { verified: true, hash: localHash };
    } else {
      console.warn('[完整性检查] [FAIL] ❌ 本地文件已被修改（可能被商店压缩）');
      console.warn(`  本地哈希: ${localHash}`);
      console.warn(`  云端哈希: ${cloudHash}`);
      console.warn('[完整性检查] 将使用云端哈希进行后续节点验证');
      return { verified: false, useCloudFallback: true, localHash, cloudHash };
    }
  } catch (error) {
    console.error('[完整性检查] 验证失败:', error);
    return { verified: false, useCloudFallback: true, error: error.message };
  }
}

// 计算本地 icon 的 SHA-256 哈希值
async function calculateLocalIconHash() {
  try {
    const localUrl = browser.runtime.getURL(CONFIG.INTEGRITY_TEST.localIcon);
    const response = await fetch(localUrl, {
      cache: 'no-cache'
    });

    if (!response.ok) {
      throw new Error('无法加载本地 icon');
    }

    const arrayBuffer = await response.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    CONFIG.INTEGRITY_TEST.localHash = hash;
    CONFIG.INTEGRITY_TEST.localIconSize = arrayBuffer.byteLength;
    console.log(`[完整性检查] 本地 icon 哈希: ${hash}`);
    console.log(`[完整性检查] 本地 icon 大小: ${arrayBuffer.byteLength} 字节`);
    return hash;
  } catch (error) {
    console.error('[完整性检查] 计算本地 icon 哈希失败:', error);
    return null;
  }
}

// 验证远程 icon 完整性
async function verifyRemoteIconHash(proxyUrl) {
  try {
    const localHash = CONFIG.INTEGRITY_TEST.localHash || await calculateLocalIconHash();
    const cloudHash = CONFIG.INTEGRITY_TEST.cloudHash;

    // 如果本地被修改过，使用云端哈希进行验证
    const expectedHash = cloudHash || localHash;
    if (!expectedHash) {
      throw new Error('哈希未初始化');
    }

    const proxyBaseUrl = proxyUrl.replace(/\/$/, '');
    const remoteIconUrl = `${proxyBaseUrl}/${CONFIG.INTEGRITY_TEST.remoteIconUrl}`;

    const response = await fetch(remoteIconUrl, {
      method: 'GET',
      cache: 'no-cache',
      signal: AbortSignal.timeout(CONFIG.SPEED_TEST_TIMEOUT)
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentType = response.headers.get('Content-Type');
    if (!contentType || !contentType.includes('image')) {
      throw new Error(`异常 Content-Type: ${contentType}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const remoteHash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    console.log(`[完整性检查] 远程 icon 哈希: ${remoteHash}`);

    if (remoteHash === expectedHash) {
      console.log('[完整性检查] [OK] ✅ 验证通过：代理返回内容完整正确');
      return {
        verified: true,
        hash: remoteHash,
        size: arrayBuffer.byteLength
      };
    } else {
      console.warn('[完整性检查] [FAIL] ❌ 验证失败：哈希不匹配！');
      console.warn(`  期望: ${expectedHash}${cloudHash ? ' (云端)' : ' (本地)'}`);
      console.warn(`  实际: ${remoteHash}`);
      return {
        verified: false,
        expectedHash: expectedHash,
        remoteHash: remoteHash
      };
    }
  } catch (error) {
    console.error('[完整性检查] 验证远程 icon 失败:', error);
    return { verified: false, error: error.message };
  }
}

async function fetchProxyNodes() {
  // 时间戳参数绕开中间层缓存，保证每次拿到的节点列表是实时的
  const response = await fetch(`${CONFIG.API_URL}?t=${Date.now()}`, {
    headers: {
      'Origin': 'https://test.hubp.org'
    }
  });
  const data = await response.json();
  const domains = data.data || [];
  // 新 API 返回的是纯域名列表，需要添加 https:// 前缀
  return domains.map(domain => `https://${domain.replace(/^https?:\/\//, '')}`);
}

async function getCustomNodes() {
  const result = await browser.storage.local.get('gh_accelerator_custom_nodes');
  return result.gh_accelerator_custom_nodes || [];
}

async function saveCustomNodes(nodes) {
  await browser.storage.local.set({
    gh_accelerator_custom_nodes: nodes
  });
}

async function addCustomNode(url) {
  const customNodes = await getCustomNodes();
  const exists = customNodes.find(n => n.url === url);
  if (exists) {
    return exists;
  }
  const newNode = { url, latency: -1, isCustom: true, addedAt: Date.now() };
  customNodes.push(newNode);
  await saveCustomNodes(customNodes);
  return newNode;
}

async function updateCustomNode(oldUrl, newUrl) {
  const customNodes = await getCustomNodes();
  const nodeIndex = customNodes.findIndex(n => n.url === oldUrl);
  if (nodeIndex === -1) return null;
  const wasCustomSelected = customNodes[nodeIndex].isCustom;
  customNodes[nodeIndex].url = newUrl;
  customNodes[nodeIndex].latency = -1;
  await saveCustomNodes(customNodes);
  return customNodes[nodeIndex];
}

async function removeCustomNode(url) {
  const customNodes = await getCustomNodes();
  const filtered = customNodes.filter(n => n.url !== url);
  await saveCustomNodes(filtered);
}

async function speedTestNodes(apiNodes, customNodes = [], options = { testCustomOnly: false }) {
  const nodesToTest = options.testCustomOnly ? customNodes : [...apiNodes, ...customNodes];

  console.log(`[GitHub Accelerator] 开始并发测速... (API节点: ${apiNodes.length}, 自定义节点: ${customNodes.length})`);
  const testNodes = CONFIG.SPEED_TEST_COUNT === 'all'
    ? nodesToTest
    : nodesToTest.slice(0, CONFIG.SPEED_TEST_COUNT);

  console.log(`[GitHub Accelerator] 将测试 ${testNodes.length} 个节点`);

  // 验证本地文件完整性
  const integrityResult = await verifyLocalIntegrity();
  if (integrityResult.useCloudFallback && integrityResult.cloudHash) {
    console.log('[完整性检查] 使用云端哈希进行节点验证');
  }

  console.log(`[完整性检查] 使用远程检测图片: ${CONFIG.INTEGRITY_TEST.remoteIconUrl}`);

  const promises = testNodes.map(node =>
    testSingleNode(node.url).then(result => {
      console.log(`[GitHub Accelerator] ${node.url}: ${result.latency}ms${result.verified ? ' [OK] ✅' : ' [FAIL] ❌'}${node.isCustom ? ' [自定义]' : ''}`);
      return {
        ...result,
        isCustom: node.isCustom || false
      };
    }).catch(error => {
      console.warn(`[GitHub Accelerator] ${node.url} 测速失败:`, error);
      return null;
    })
  );

  const results = await Promise.allSettled(promises)
    .then(settled => settled.map(s => s.value));

  const validResults = results
    .filter(r => r !== null && r.verified)
    .sort((a, b) => a.latency - b.latency);

  if (validResults.length > 0) {
    console.log(`[GitHub Accelerator] 最优节点：${validResults[0].url} (${validResults[0].latency}ms)`);

    const apiResults = validResults.filter(r => !r.isCustom);
    await browser.storage.local.set({
      gh_accelerator_node_list: apiResults,
      gh_accelerator_node_list_at: Date.now()
    });

    const customResults = validResults.filter(r => r.isCustom);
    if (customResults.length > 0) {
      await updateCustomNodesLatency(customResults);
    }

    return validResults[0];
  }

  console.log('[GitHub Accelerator] 所有节点失败，使用兜底节点');
  return { url: CONFIG.FALLBACK_NODES[0], latency: -1, isCustom: false };
}

async function updateCustomNodesLatency(results) {
  const customNodes = await getCustomNodes();
  for (const result of results) {
    const nodeIndex = customNodes.findIndex(n => n.url === result.url);
    if (nodeIndex !== -1) {
      customNodes[nodeIndex].latency = result.latency;
    }
  }
  await saveCustomNodes(customNodes);
}

async function testSingleNode(proxyUrl) {
  const startTime = performance.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CONFIG.SPEED_TEST_TIMEOUT);

  try {
    const proxyBaseUrl = proxyUrl.replace(/\/$/, '');
    const testUrl = `${proxyBaseUrl}/${CONFIG.INTEGRITY_TEST.remoteIconUrl}`;

    const response = await fetch(testUrl, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-cache',
      headers: {
        'Origin': 'https://test.hubp.org'
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const contentType = response.headers.get('Content-Type');
    if (!contentType || !contentType.includes('image')) {
      throw new Error(`异常 Content-Type: ${contentType}`);
    }

    const arrayBuffer = await response.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const remoteHash = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    const cloudHash = CONFIG.INTEGRITY_TEST.cloudHash;
    const localHash = CONFIG.INTEGRITY_TEST.localHash;
    // 优先使用云端哈希（如果本地被商店修改过）
    const expectedHash = cloudHash || localHash;
    const verified = expectedHash && remoteHash === expectedHash;

    if (!verified) {
      console.warn(`[测速] [WARN] ⚠️ ${proxyUrl} 哈希验证失败`);
      console.warn(`  期望: ${expectedHash}${cloudHash ? ' (云端)' : ' (本地)'}`);
      console.warn(`  实际: ${remoteHash}`);
    }

    const latency = Math.round(performance.now() - startTime);
    return {
      url: proxyUrl,
      latency: latency,
      successfulCount: verified ? 1 : 0,
      totalCount: 1,
      verified: verified,
      imageSize: arrayBuffer.byteLength,
      hash: remoteHash
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function getCachedNode() {
  const cached = await browser.storage.local.get(CONFIG.CACHE_KEY);
  if (cached[CONFIG.CACHE_KEY]) {
    const { node, timestamp } = cached[CONFIG.CACHE_KEY];
    const age = Date.now() - timestamp;

    if (age < CONFIG.CACHE_DURATION) {
      console.log(`[GitHub Accelerator] 使用缓存节点 (${Math.round(age / 60000)}分钟前)`);
      return node;
    }

    console.log('[GitHub Accelerator] 缓存已过期');
  }

  return null;
}

async function setCachedNode(node) {
  await browser.storage.local.set({
    [CONFIG.CACHE_KEY]: {
      node,
      timestamp: Date.now()
    }
  });

  console.log('[GitHub Accelerator] 右键菜单监听器已创建');
}

async function clearCache() {
  await browser.storage.local.remove(CONFIG.CACHE_KEY);
  console.log('[GitHub Accelerator] 缓存已清除');
}

// ============== 使用记录（供选项页展示的本地明细）==============
const USAGE_LOG_KEY = 'gh_accelerator_usage_log';
const USAGE_LOG_MAX = 50;

function parseTarget(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean);
    const host = u.hostname.toLowerCase();
    let repo;
    if (host === 'gist.githubusercontent.com') {
      repo = seg[0] ? `gist/${seg[0]}` : 'gist';
    } else if (host === 'github.com' || host.endsWith('.github.com') || host === 'raw.githubusercontent.com') {
      repo = seg.length >= 2 ? `${seg[0]}/${seg[1]}` : (seg[0] || host);
    } else {
      repo = host;
    }
    const last = seg[seg.length - 1] || '';
    let file = last ? decodeURIComponent(last) : '';
    if (!file) file = repo;
    return { repo, file };
  } catch (e) {
    return { repo: '', file: url || '' };
  }
}

// 串行化写入：避免并发 read-modify-write 相互覆盖而丢记录
let usageLogQueue = Promise.resolve();

function appendUsageLog(entry) {
  usageLogQueue = usageLogQueue.then(() => writeUsageLog(entry)).catch((e) => {
    console.warn('[GitHub Accelerator] 记录使用日志失败:', e);
  });
  return usageLogQueue;
}

async function writeUsageLog(entry) {
  const res = await browser.storage.local.get(USAGE_LOG_KEY);
  const log = res[USAGE_LOG_KEY] || [];
  let node = entry.node;
  if (!node) {
    const cache = await browser.storage.local.get(CONFIG.CACHE_KEY);
    node = (cache[CONFIG.CACHE_KEY] && cache[CONFIG.CACHE_KEY].node.url) || '';
  }
  const parsed = parseTarget(entry.url || '');
  log.unshift({
    ts: Date.now(),
    type: entry.type || 'unknown',
    repo: entry.repo || parsed.repo,
    file: entry.file || parsed.file,
    url: entry.url || '',
    node: node || '',
    ok: entry.ok !== false
  });
  if (log.length > USAGE_LOG_MAX) log.length = USAGE_LOG_MAX;
  await browser.storage.local.set({ [USAGE_LOG_KEY]: log });
}

// 全局共享：URL 跳过拦截缓存（拦截页「直接访问」写入）与页面点击/导航双通道去重
let skipInterceptUrls = new Map(); // URL -> 过期时间戳
let recentlyHandled = new Map();   // `${tabId}:${url}` -> 时间戳

// 统一的下载拦截入口：webNavigation 与页面点击 hook（content/main-hooks.js）双通道共用。
// 返回 'replay'（放行原生行为）或 'done'（扩展已接管导航/打开拦截页）。
async function routeDownload(tabId, url, refererUrl = '') {
  // 核心功能未启用（未同意隐私政策）→ 放行
  if (!coreFeaturesStarted) return 'replay';

  const prefs = await browser.storage.local.get(['gh_accelerator_always_accelerate', 'gh_accelerator_silent_mode']);

  // 静默模式：不拦截原始链接点击（不自动加速、不打开拦截页），只保留页面上的「⚡ 加速」标识
  if (prefs.gh_accelerator_silent_mode) {
    return 'replay';
  }

  // 拦截页「直接访问」写入的跳过期内 → 放行
  const now = Date.now();
  const skipExpiry = skipInterceptUrls.get(url);
  if (skipExpiry) {
    if (now < skipExpiry) {
      console.log(`[GitHub Accelerator] [SKIP] ⏭️ 在跳过期内，不拦截：${url}`);
      return 'replay';
    }
    skipInterceptUrls.delete(url);
  }

  const transformedUrl = transformUrl(url);
  if (!transformedUrl) return 'replay';

  const cache = await browser.storage.local.get(CONFIG.CACHE_KEY);
  const proxyUrl = ((cache[CONFIG.CACHE_KEY] && cache[CONFIG.CACHE_KEY].node.url) || CONFIG.FALLBACK_NODES[0]).replace(/\/$/, '');
  const acceleratedUrl = `${proxyUrl}/${transformedUrl}`;

  // 双通道去重：点击 hook 与 webNavigation 可能同时命中同一链接，短时间内只接管一次
  const dedupeKey = `${tabId === undefined ? 'unknown' : tabId}:${url}`;
  const lastHandled = recentlyHandled.get(dedupeKey);
  if (lastHandled && now - lastHandled < 800) return 'done';
  // 懒清理：防止 Map 无限增长
  if (recentlyHandled.size > 500) recentlyHandled.clear();
  recentlyHandled.set(dedupeKey, now);

  // 全局「始终加速」→ 直接跳转加速链接
  if (prefs.gh_accelerator_always_accelerate) {
    console.log(`  始终加速模式，直接跳转：${acceleratedUrl}`);
    browser.tabs.update(tabId, { url: acceleratedUrl }).catch(err => console.warn('[GitHub Accelerator] 跳转失败:', err));
    stats.incrementJumpCount().catch(err => console.warn('[Stats] 计数失败:', err));
    appendUsageLog({ type: 'always', url, node: proxyUrl }).catch(() => { });
    return 'done';
  }

  // 打开拦截页面
  console.log(`  🚀 打开拦截页面`);
  const interceptUrl = browser.runtime.getURL('src/pages/intercept.html') +
    '?url=' + encodeURIComponent(url) +
    '&accel=' + encodeURIComponent(acceleratedUrl) +
    '&referer=' + encodeURIComponent(refererUrl || '');
  browser.tabs.update(tabId, { url: interceptUrl }).catch(err => console.warn('[GitHub Accelerator] 打开拦截页面失败:', err));
  stats.incrementJumpCount().catch(err => console.warn('[Stats] 计数失败:', err));
  return 'done';
}

function setupWebRequestListener() {
  let currentProxyUrl = null;
  let currentLocation = null;
  let userSelectedNode = false;
  let cacheExpiryCheckInterval = null;

  // 检查缓存是否过期，如果过期则自动重新测速
  async function checkCacheExpiry() {
    const cached = await browser.storage.local.get(CONFIG.CACHE_KEY);
    if (cached[CONFIG.CACHE_KEY]) {
      const { timestamp } = cached[CONFIG.CACHE_KEY];
      const age = Date.now() - timestamp;

      if (age >= CONFIG.CACHE_DURATION) {
        console.log('[GitHub Accelerator] 缓存已过期，自动重新测速...');
        userSelectedNode = false; // 清除用户自选标记
        await clearCache();
        const newNode = await initBestNode();
        currentProxyUrl = newNode;
        console.log('[GitHub Accelerator] 自动更新节点:', currentProxyUrl);
      } else {
        const remainingMinutes = Math.round((CONFIG.CACHE_DURATION - age) / 60000);
        console.log(`[GitHub Accelerator] 缓存未过期，剩余 ${remainingMinutes} 分钟`);
      }
    }
  }

  // 从缓存恢复当前代理节点
  browser.storage.local.get([CONFIG.CACHE_KEY]).then((result) => {
    if (result[CONFIG.CACHE_KEY]) {
      currentProxyUrl = result[CONFIG.CACHE_KEY].node.url;
      console.log('[GitHub Accelerator] 从缓存恢复代理节点:', currentProxyUrl);

      // 启动缓存过期检查定时器（每 5 分钟检查一次）
      cacheExpiryCheckInterval = setInterval(checkCacheExpiry, 5 * 60 * 1000);
      console.log('[GitHub Accelerator] 缓存过期检查定时器已启动（5 分钟）');
    }

    // 如果没有缓存，则初始化
    if (!currentProxyUrl) {
      initBestNode().then(url => {
        currentProxyUrl = url;
        console.log('[GitHub Accelerator] 重定向服务已启动:', currentProxyUrl);
        // 启动缓存过期检查定时器
        cacheExpiryCheckInterval = setInterval(checkCacheExpiry, 5 * 60 * 1000);
        console.log('[GitHub Accelerator] 缓存过期检查定时器已启动（5 分钟）');
      });
    } else {
      console.log('[GitHub Accelerator] 重定向服务已启动（缓存）:', currentProxyUrl);
    }
  });

  detectLocation().then(location => {
    currentLocation = location;
    console.log('[GitHub Accelerator] 地理位置已缓存:', location);

    // 启动代理检测定时器（30 分钟）
    setInterval(() => {
      checkProxyStatus();
    }, 30 * 60 * 1000);

    // 立即检测一次
    checkProxyStatus();
  });

  console.log('[GitHub Accelerator] [WARN] ⚠️ tabs.onUpdated 拦截器已禁用（使用 webRequest 代替）');

  // 使用 webNavigation 在导航开始前拦截（比 webRequest 更早）
  browser.webNavigation.onBeforeNavigate.addListener((details) => {
    // 只处理主框架
    if (details.frameId !== 0) {
      return;
    }

    const url = details.url;

    // 跳过拦截页面本身（检查 chrome-extension:// 协议的 intercept.html）
    if (url.startsWith('chrome-extension://') && url.includes('intercept.html')) {
      console.log('[GitHub Accelerator] 跳过拦截页面本身:', url);
      return;
    }

    // 检查是否是 GitHub 下载链接
    const isGitHubDownload = (() => {
      try {
        const urlObj = new URL(url);
        const hostname = urlObj.hostname.toLowerCase();

        console.log(`[GitHub Accelerator] 检查 URL: ${url}`);
        console.log(`[GitHub Accelerator] Hostname: ${hostname}`);

        // 必须是 github.com 或其子域名（排除代理域名）
        if (!LINK_PATTERNS.isGitHubHostname(hostname)) {
          console.log(`[GitHub Accelerator] [FAIL] ❌ 非 GitHub 域名，跳过`);
          return false;
        }

        // 检查路径模式（与 shared/link-patterns.js 单一来源一致）
        const matches = LINK_PATTERNS.isGitHubDownloadUrl(url);
        console.log(`[GitHub Accelerator] 路径匹配结果：${matches}`);
        return matches;
      } catch (e) {
        console.error('[GitHub Accelerator] URL 解析错误:', e);
        return false;
      }
    })();

    if (isGitHubDownload && currentProxyUrl) {
      // 检查是否在跳过拦截期内
      const now = Date.now();
      const skipExpiry = skipInterceptUrls.get(url);
      if (skipExpiry && now < skipExpiry) {
        console.log(`[GitHub Accelerator] [SKIP] ⏭️ 在跳过期内，不拦截：${url}`);
        return;
      } else if (skipExpiry && now >= skipExpiry) {
        skipInterceptUrls.delete(url);
      }

      console.log(`\n[GitHub Accelerator] [OK] ✅ 开始拦截：${url}`);
      routeDownload(details.tabId, url, details.url).catch(err => {
        console.warn('[GitHub Accelerator] 拦截处理失败:', err);
      });
    }
  });

  console.log('[GitHub Accelerator] [OK] ✅ webNavigation 拦截器已注册');

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'REFRESH_NODE') {
      // 如果用户手动选择了节点，先清除自选状态，然后重新测速
      if (userSelectedNode) {
        console.log('[GitHub Accelerator] 用户已手动选择节点，清除自选状态并重新测速');
        userSelectedNode = false;
      }

      clearCache().then(() => {
        return initBestNode();
      }).then(newUrl => {
        currentProxyUrl = newUrl;
        console.log('[GitHub Accelerator] 重新测速完成:', currentProxyUrl);
        sendResponse({ success: true, node: currentProxyUrl });
      });
      return true;
    }

    if (message.type === 'UPDATE_NODE') {
      // 用户手动选择了节点
      const node = message.node;
      if (node) {
        currentProxyUrl = node.url;
        userSelectedNode = true; // 标记用户已手动选择

        // 保存到缓存
        browser.storage.local.set({
          [CONFIG.CACHE_KEY]: {
            node: node,
            timestamp: Date.now()
          }
        });

        console.log(`[GitHub Accelerator] 用户手动选择节点：${node.url} (${node.latency}ms)`);
        console.log(`[GitHub Accelerator] 当前代理节点已更新：${currentProxyUrl}`);
        console.log(`[GitHub Accelerator] 缓存已更新`);
        sendResponse({ success: true, node: currentProxyUrl });
      } else {
        sendResponse({ success: false, error: 'Invalid node' });
      }
      return false;
    }

    if (message.type === 'GET_CURRENT_NODE') {
      sendResponse({ node: currentProxyUrl });
      return false;
    }

    if (message.type === 'GET_CACHE_INFO') {
      browser.storage.local.get(CONFIG.CACHE_KEY).then(cached => {
        sendResponse({ data: cached[CONFIG.CACHE_KEY] || null });
      });
      return true;
    }

    if (message.type === 'GET_LOCATION') {
      sendResponse({ location: currentLocation });
      return false;
    }

    if (message.type === 'REFRESH_LOCATION') {
      detectLocation().then(async (newLocation) => {
        currentLocation = newLocation;
        console.log('[GitHub Accelerator] 地理位置已重新检测:', newLocation);
        sendResponse({ success: true, location: newLocation });
      });
      return true;
    }

    if (message.type === 'ADD_CUSTOM_NODE') {
      const url = message.url;
      if (!url) {
        sendResponse({ success: false, error: 'URL不能为空' });
        return false;
      }
      addCustomNode(url).then(async (node) => {
        const customNodes = await getCustomNodes();
        const apiNodes = await browser.storage.local.get('gh_accelerator_node_list');
        const apiNodeList = apiNodes.gh_accelerator_node_list || [];
        const hasApiResults = apiNodeList.length > 0;

        if (hasApiResults) {
          console.log('[GitHub Accelerator] API节点已有结果，单独测试新自定义节点');
          const result = await testSingleNode(node.url);
          if (result.verified) {
            node.latency = result.latency;
            await updateCustomNodesLatency([result]);
          }
        }

        sendResponse({ success: true, node, customNodes: await getCustomNodes() });
      }).catch(error => {
        sendResponse({ success: false, error: error.message });
      });
      return true;
    }

    if (message.type === 'UPDATE_CUSTOM_NODE') {
      updateCustomNode(message.oldUrl, message.newUrl).then(async node => {
        if (node) {
          sendResponse({ success: true, node, customNodes: await getCustomNodes() });
        } else {
          sendResponse({ success: false, error: '节点不存在' });
        }
      });
      return true;
    }

    if (message.type === 'REMOVE_CUSTOM_NODE') {
      removeCustomNode(message.url).then(async () => {
        sendResponse({ success: true, customNodes: await getCustomNodes() });
      });
      return true;
    }

    if (message.type === 'GET_CUSTOM_NODES') {
      getCustomNodes().then(nodes => {
        sendResponse({ customNodes: nodes });
      });
      return true;
    }

    if (message.type === 'SKIP_INTERCEPT') {
      const url = message.url;
      if (url) {
        const skipDuration = message.duration || 10000; // 默认 10 秒
        skipInterceptUrls.set(url, Date.now() + skipDuration);
        console.log(`[GitHub Accelerator] 已添加跳过缓存：${url} (${skipDuration / 1000}s)`);
      }
      sendResponse({ success: true });
      return false;
    }

    if (message.type === 'GET_INTERCEPT_STATE') {
      sendResponse({ active: coreFeaturesStarted });
      return false;
    }

    if (message.type === 'LOG_USAGE') {
      appendUsageLog(message.entry || {}).catch(() => { });
      sendResponse({ success: true });
      return false;
    }

    if (message.type === 'SILENT_ACCELERATE') {
      if (!coreFeaturesStarted) {
        sendResponse({ success: false, error: '核心功能未启用' });
        return false;
      }
      const url = typeof message.url === 'string' ? message.url : '';
      const tabId = sender.tab ? sender.tab.id : undefined;
      if (tabId === undefined) {
        sendResponse({ success: false, error: '无法获取标签页' });
        return false;
      }
      let valid = false;
      try {
        valid = LINK_PATTERNS.isGitHubHostname(new URL(url).hostname) && LINK_PATTERNS.isGitHubDownloadUrl(url);
      } catch (e) {
        valid = false;
      }
      if (!valid) {
        sendResponse({ success: false, error: '不支持的链接' });
        return false;
      }
      (async () => {
        const transformedUrl = transformUrl(url);
        if (!transformedUrl) throw new Error('链接转换失败');
        const cache = await browser.storage.local.get(CONFIG.CACHE_KEY);
        const cachedNode = cache[CONFIG.CACHE_KEY] && cache[CONFIG.CACHE_KEY].node;
        const proxyUrl = ((cachedNode && cachedNode.url) || CONFIG.FALLBACK_NODES[0]).replace(/\/$/, '');
        const acceleratedUrl = `${proxyUrl}/${transformedUrl}`;
        await browser.tabs.update(tabId, { url: acceleratedUrl });
        stats.incrementJumpCount().catch(err => console.warn('[Stats] 计数失败:', err));
        appendUsageLog({ type: 'silent', url, node: proxyUrl }).catch(() => { });
        sendResponse({ success: true, url: acceleratedUrl });
      })().catch(err => {
        console.warn('[GitHub Accelerator] 静默加速失败:', err);
        sendResponse({ success: false, error: err.message || '加速失败' });
      });
      return true;
    }

    if (message.type === 'INTERCEPT_DOWNLOAD') {
      const tabId = sender.tab ? sender.tab.id : undefined;
      if (tabId === undefined) {
        // 拿不到标签页（页面已关闭等）→ 放行原生行为，避免用户点击被静默吞掉
        sendResponse({ action: 'replay' });
        return false;
      }
      const refererUrl = sender.tab ? (sender.tab.url || '') : '';
      routeDownload(tabId, message.url, refererUrl)
        .then(action => sendResponse({ action: action }))
        .catch(() => sendResponse({ action: 'replay' }));
      return true;
    }
  });

  return currentProxyUrl;
}

async function initBestNode() {
  const location = await detectLocation();

  if (!location.needProxy) {
    console.log(`[GitHub Accelerator] 检测到 ${location.country} 地区，无GFW限制，GitHub可直接访问`);
  } else {
    console.log('[GitHub Accelerator] 检测到中国大陆地区，受GFW限制，必须使用代理加速');
  }

  let bestNode = await getCachedNode();

  if (!bestNode) {
    try {
      const apiNodes = (await fetchProxyNodes()).map(url => ({ url }));
      const customNodes = await getCustomNodes();
      bestNode = await speedTestNodes(apiNodes, customNodes);
      await setCachedNode(bestNode);
    } catch (error) {
      console.error('[GitHub Accelerator] 初始化失败:', error);
      bestNode = { url: CONFIG.FALLBACK_NODES[0], latency: -1, isCustom: false };
    }
  }

  return bestNode.url || CONFIG.FALLBACK_NODES[0];
}

browser.runtime.onInstalled.addListener((details) => {
  console.log('[GitHub Accelerator] 扩展已安装/更新, reason:', details.reason);
  // 统计：安装或更新都 +1
  stats.incrementInstallCount().catch(err => console.warn('[Stats] 计数失败:', err));
});

// 服务启动时检查隐私状态（包括 service worker 重启、开发者模式加载等场景）
let coreFeaturesStarted = false;

(async function init() {
  const result = await browser.storage.local.get('privacy_accepted');
  // 如果从未设置过隐私状态（首次使用或开发者模式加载），自动打开隐私页面
  if (result.privacy_accepted === undefined) {
    console.log('[GitHub Accelerator] 隐私状态未设置，打开隐私政策页面');
    browser.tabs.create({ url: browser.runtime.getURL('src/pages/privacy.html') });
  }
  checkPrivacyAndStart().catch(console.error);
  // 启动统计定时上报
  stats.startReportScheduler();
})();

async function checkPrivacyAndStart() {
  const result = await browser.storage.local.get('privacy_accepted');
  if (result.privacy_accepted === true) {
    startCoreFeatures();
  } else {
    console.log('[GitHub Accelerator] 用户尚未同意隐私政策，核心功能已禁用');
  }
}

function startCoreFeatures() {
  if (coreFeaturesStarted) {
    console.log('[GitHub Accelerator] 核心功能已启动，跳过重复初始化');
    return;
  }
  coreFeaturesStarted = true;
  createContextMenus().catch(console.error);
  setupWebRequestListener();
  setupContextMenuHandler();
  initBestNode().catch(console.error);
  console.log('[GitHub Accelerator] 核心功能已启动');
}

// 监听隐私政策接受/拒绝消息
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'PRIVACY_ACCEPTED') {
    console.log('[GitHub Accelerator] 用户已同意隐私政策，启动核心功能');
    startCoreFeatures();
    sendResponse({ success: true });
    return false;
  }

  if (message.type === 'PRIVACY_REJECTED') {
    console.log('[GitHub Accelerator] 用户已拒绝隐私政策，核心功能保持禁用');
    sendResponse({ success: true });
    return false;
  }
});

console.log('[GitHub Accelerator] 后台服务已启动，等待隐私确认...');

async function createContextMenus() {
  // 先移除已有菜单，防止 Service Worker 重启后重复创建报错
  await browser.contextMenus.removeAll();

  browser.contextMenus.create({
    id: 'github-accelerator-copy',
    title: '🚀 复制 GitHub 加速链接',
    contexts: ['link', 'selection']
  });

  browser.contextMenus.create({
    id: 'github-accelerator-open',
    title: '⚡ 打开 GitHub 加速链接（新标签页）',
    contexts: ['link', 'selection']
  });

  console.log('[GitHub Accelerator] 右键菜单已创建');
}

function setupContextMenuHandler() {
  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    // 从缓存获取当前代理节点
    const cacheKey = 'gh_accelerator_best_node';
    const result = await browser.storage.local.get([cacheKey]);

    let proxyUrl;
    if (result[cacheKey]) {
      proxyUrl = result[cacheKey].node.url;
      console.log(`[GitHub Accelerator] 右键菜单：从缓存获取节点 ${proxyUrl}`);
    } else {
      proxyUrl = await initBestNode();
      console.log(`[GitHub Accelerator] 右键菜单：初始化节点 ${proxyUrl}`);
    }

    const originalUrl = info.linkUrl || info.selectionText;

    if (!originalUrl || !isGitHubUrl(originalUrl)) {
      showNotification(tab.id, '请选择或右键点击一个 GitHub 链接', 'error');
      return;
    }

    const transformed = transformUrl(originalUrl) || originalUrl;
    const acceleratedUrl = `${proxyUrl.replace(/\/$/, '')}/${transformed}`;

    console.log(`[GitHub Accelerator] 右键菜单操作:`);
    console.log(`  原始链接：${originalUrl}`);
    console.log(`  加速链接：${acceleratedUrl}`);
    console.log(`  使用节点：${proxyUrl}`);

    switch (info.menuItemId) {
      case 'github-accelerator-copy':
        browser.scripting.executeScript({
          target: { tabId: tab.id },
          func: (url) => {
            return navigator.clipboard.writeText(url).catch(function () {
              const ta = document.createElement('textarea');
              ta.value = url;
              ta.style.position = 'fixed';
              ta.style.left = '-9999px';
              document.body.appendChild(ta);
              ta.select();
              try { document.execCommand('copy'); } catch (e) { }
              ta.remove();
            });
          },
          args: [acceleratedUrl]
        }).then(() => {
          showNotification(tab.id, '加速链接已复制到剪贴板', 'success');
          appendUsageLog({ type: 'copy', url: originalUrl, node: proxyUrl }).catch(() => { });
        }).catch(function () {
          showNotification(tab.id, '复制失败', 'error');
        });
        break;

      case 'github-accelerator-open':
        browser.tabs.create({ url: acceleratedUrl });
        showNotification(tab.id, '正在打开加速链接…', 'info');
        appendUsageLog({ type: 'open', url: originalUrl, node: proxyUrl }).catch(() => { });
        break;
    }
  });

  console.log('[GitHub Accelerator] 右键菜单监听器已创建');
}

function isGitHubUrl(url) {
  try {
    return LINK_PATTERNS.isGitHubHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

function showNotification(tabId, message, type = 'info') {
  browser.scripting.executeScript({
    target: { tabId },
    func: (msg, kind) => {
      const ICONS = {
        success: '<svg viewBox="0 0 16 16" width="16" height="16" fill="#3fb950" aria-hidden="true"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>',
        error: '<svg viewBox="0 0 16 16" width="16" height="16" fill="#f85149" aria-hidden="true"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"/></svg>',
        info: '<svg viewBox="0 0 16 16" width="16" height="16" fill="#58a6ff" aria-hidden="true"><path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13Zm.75 3.25a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM7.25 7a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 7.25 7Z"/></svg>'
      };

      if (!document.getElementById('ghx-toast-style')) {
        const style = document.createElement('style');
        style.id = 'ghx-toast-style';
        style.textContent = [
          '.ghx-toast{display:inline-flex;align-items:center;gap:9px;',
          'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans",Helvetica,Arial,sans-serif;',
          'font-size:13px;font-weight:500;line-height:1.35;white-space:nowrap;',
          'padding:8px 14px 8px 11px;border-radius:6px;',
          'background:#25292e;color:#f0f6fc;border:1px solid rgba(255,255,255,.16);',
          'box-shadow:0 3px 12px rgba(31,35,40,.18);',
          'animation:ghxToastIn .22s cubic-bezier(.16,1,.3,1) both}',
          '.ghx-toast svg{width:16px;height:16px;flex:0 0 16px}',
          '.ghx-toast--leave{animation:ghxToastOut .16s ease-in forwards}',
          '@keyframes ghxToastIn{from{opacity:0;transform:translateY(-10px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}',
          '@keyframes ghxToastOut{from{opacity:1;transform:translateY(0)}to{opacity:0;transform:translateY(-6px)}}',
          '@media (prefers-color-scheme:dark){',
          '.ghx-toast{background:#f0f6fc;color:#1f2328;border-color:rgba(31,35,40,.15);',
          'box-shadow:0 6px 24px rgba(1,4,9,.5)}}',
          '@media (prefers-reduced-motion:reduce){.ghx-toast,.ghx-toast--leave{animation-duration:.01ms}}'
        ].join('');
        document.documentElement.appendChild(style);
      }

      let host = document.getElementById('ghx-toast-host');
      if (!host) {
        host = document.createElement('div');
        host.id = 'ghx-toast-host';
        host.style.cssText = 'position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;flex-direction:column-reverse;align-items:center;gap:10px;pointer-events:none';
        document.documentElement.appendChild(host);
      }

      const toast = document.createElement('div');
      toast.className = 'ghx-toast';
      toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');
      toast.innerHTML = ICONS[kind] || ICONS.info;

      const text = document.createElement('span');
      text.textContent = msg;
      toast.appendChild(text);

      host.appendChild(toast);

      setTimeout(function () {
        toast.classList.add('ghx-toast--leave');
        const cleanup = function () {
          toast.remove();
          if (host.childElementCount === 0) host.remove();
        };
        toast.addEventListener('animationend', cleanup, { once: true });
        setTimeout(cleanup, 400);
      }, 2200);
    },
    args: [message, type]
  }).catch(err => {
    console.warn('[GitHub Accelerator] 无法显示通知:', err);
  });
}
