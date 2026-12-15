const { ipcRenderer, shell, webview: nativeWebview, version: appVersion } = window.nativeBridge;
const updateUrl = 'https://pan.baidu.com/s/1wcpReZs2-UG71g1idPyPmA?pwd=nkye';
console.log('[renderer] start');

let vlistData = null;
// 添加一个变量来控制是否允许显示返回按钮
let allowShowBackButton = true;
// 当前选中的分类
// 当前选中的分类，从 localStorage 读取，默认为 'all'
let currentCategory = localStorage.getItem('lastSelectedCategory') || 'all';

// 分类列表，将从 vlistData 中加载
let categoryList = [
  { id: 'all', name: 'All' }
];

// 通过IPC从主进程获取vlist数据
ipcRenderer.on('vlist-data', (event, data) => {
  vlistData = data;
  console.log('vlistData received from main process:', vlistData);
  // 暴露给新开的窗口通过 window.opener.vlistData 访问
  try { window.vlistData = vlistData; } catch (_) { }

  // 更新分类列表
  if (vlistData && vlistData.categorylist) {
    categoryList = vlistData.categorylist;
    // 确保有 all 选项，如果没有则添加
    if (!categoryList.find(c => c.id === 'all')) {
      categoryList.unshift({ id: 'all', name: 'All' });
    }
  } else {
    // 默认分类
    categoryList = [
      { "id": "all", "name": "All" },
      { "id": "tv", "name": "电视" },
      { "id": "video", "name": "视频" },
      { "id": "music", "name": "音乐" },
      { "id": "novel", "name": "小说" },
      { "id": "comic", "name": "漫画" },
      { "id": "other", "name": "其他" }
    ];
  }

  // 更新筛选按钮当前显示的文字
  updateFilterButtonText();

  // 如果已经加载了平台按钮容器，重新创建平台按钮
  // 如果已经加载了平台按钮容器，重新创建平台按钮
  renderPlatformButtons();

  // 如果有平台数据且页面为空，加载上次访问的页面或第一个平台
  if (vlistData && vlistData.platformlist && vlistData.platformlist.length > 0) {
    const webview = nativeWebview;
    // 只有当 webview src 为空或者 about:blank 时才自动加载
    if (webview && (!webview.src || webview.src === 'about:blank')) {
      const lastUrl = localStorage.getItem('lastUrl');
      if (lastUrl) {
        console.log("Loading last visited URL:", lastUrl);
        setTimeout(() => {
          loadURL(lastUrl);
        }, 100);
      } else {
        const firstPlatform = vlistData.platformlist[0];
        console.log("Loading first platform:", firstPlatform);
        setTimeout(() => {
          loadURL(firstPlatform.url, firstPlatform.name);
        }, 100);
      }
    }
  }

  // 重新渲染VIP解析列表
  try {
    renderVipList();
  } catch (e) {
    console.error('Failed to render VIP list:', e);
  }
});

// 请求vlist数据
ipcRenderer.send('get-vlist-data');

const webview = nativeWebview;
const platformButtons = document.getElementById('platform-buttons');

// 全屏时隐藏底部状态条（窗口全屏 / 网页内视频全屏都覆盖）
const setFullscreenUi = (isFull) => document.body.classList.toggle('is-fullscreen', !!isFull);
ipcRenderer.on('app:fullscreen-changed', (_event, isFull) => setFullscreenUi(isFull));
try {
  webview.addEventListener('enter-html-full-screen', () => setFullscreenUi(true));
  webview.addEventListener('leave-html-full-screen', () => setFullscreenUi(false));
} catch (_) { }

// 双击状态条空白处切换全屏；按钮上的双击保留按钮自身行为
const buttonContainer = document.getElementById('button-container');
if (buttonContainer) {
  buttonContainer.addEventListener('dblclick', (event) => {
    if (event.target && event.target.closest && event.target.closest('button')) return;
    ipcRenderer.send('window:toggle-fullscreen');
  });
}

// UA 由主进程 session.setUserAgent 统一设置，这里避免写死版本或被 Electron 追加标识

// 上报当前 webview 地址，供主进程菜单「在浏览器中打开当前页」使用
function reportActiveUrl() {
  try {
    const u = typeof webview.getURL === 'function' ? webview.getURL() : webview.src;
    if (u && /^https?:/i.test(u)) {
      updateVipEntryForUrl(u);
      ipcRenderer.send('active-url-changed', u);
    }
  } catch (_) { }
}
['did-navigate', 'did-navigate-in-page', 'did-finish-load', 'page-title-updated'].forEach((ev) => {
  try { webview.addEventListener(ev, reportActiveUrl); } catch (_) { }
});

// 菜单 → 打开当前活动页的开发者工具（webview 只能由渲染进程开启）
ipcRenderer.on('menu:open-devtools', () => {
  try {
    if (typeof webview.openDevTools === 'function') {
      webview.openDevTools({ mode: 'detach' });
      return;
    }
    const wc = webview.getWebContents && webview.getWebContents();
    if (wc && typeof wc.openDevTools === 'function') wc.openDevTools({ mode: 'detach' });
  } catch (e) {
    console.warn('[renderer] open webview devtools failed:', e);
  }
});
const customButton = document.getElementById('custom-button');
const historyButton = document.getElementById('history-button');
const devtoolsButton = document.getElementById('devtools-button');

// 检查元素是否存在
if (!webview) console.error('Webview element not found');
if (!platformButtons) console.error('Platform buttons container not found');
if (!customButton) console.error('Custom button not found');
if (!historyButton) console.error('History button not found');
if (!devtoolsButton) console.error('DevTools button not found');

// 配置 webview（关键参数已在 index.html 静态设置）
if (webview) {
  try { webview.setAttribute('allow', 'autoplay; encrypted-media'); } catch (e) { }
}

// 创建回退按钮
const backButton = document.createElement('button');
backButton.id = 'back-button';
backButton.innerHTML = '←';
backButton.style.display = 'none';
document.body.appendChild(backButton);

// 添加回退按钮样式
const style = document.createElement('style');
style.textContent = `
  #back-button {
    position: fixed;
    top: 10px;
    left: 10px;
    z-index: 1000;
    background: rgba(0, 0, 0, 0.5);
    color: white;
    border: none;
    border-radius: 50%;
    width: 40px;
    height: 40px;
    font-size: 20px;
    cursor: pointer;
    transition: opacity 0.3s;
    display: none;
  }
  #back-button:hover {
    background: rgba(0, 0, 0, 0.7);
  }
`;
document.head.appendChild(style);

// 回退按钮功能
backButton.addEventListener('click', () => {
  if (webview.canGoBack()) {
    webview.goBack();
  }
});

// 更新返回按钮显示状态
function updateBackButton() {
  if (!allowShowBackButton) {
    backButton.style.display = 'none';
    return;
  }
  const canGoBack = webview.canGoBack();
  backButton.style.display = canGoBack ? 'block' : 'none';
}

// 监听页面标题更新
webview.addEventListener('page-title-updated', (event) => {
  // 更新主窗口标题，带上版本号
  document.title = `${event.title}`;
});

// loadURL 发起导航时先写入完整目标地址；这里只补全最终地址，避免重复生成只有主域名的记录
let pendingHistory = null;
// 快速切换平台时 did-navigate 会连续触发；合并为一次延迟写入，只保留最后一次导航的状态，
// 避免大量 setTimeout + IPC + 同步写盘堆积在主线程导致界面卡住。
let reportNavTimer = null;
let reportNavUrl = '';
function reportNavigatedUrl(url) {
  if (!url || !/^https?:/i.test(url) || url.includes('history.html')) return;
  reportNavUrl = url;
  if (reportNavTimer) clearTimeout(reportNavTimer);
  reportNavTimer = setTimeout(() => {
    reportNavTimer = null;
    const webviewTitle = webview.getTitle() || 'Unknown Page';
    const pending = pendingHistory;
    ipcRenderer.send('save-history', {
      update: true,
      url: reportNavUrl,
      finalUrl: reportNavUrl,
      requestedUrl: pending ? pending.requestedUrl : '',
      sourceUrl: pending ? pending.sourceUrl : '',
      line: pending ? pending.line : '',
      title: webviewTitle
    });
    pendingHistory = null;
  }, 500);
}

webview.addEventListener('did-navigate', (event) => {
  allowShowBackButton = true;
  updateBackButton();
  reportNavigatedUrl(event.url);
});

webview.addEventListener('did-navigate-in-page', (event) => {
  allowShowBackButton = true;
  updateBackButton();
  reportNavigatedUrl(event.url);
});

// 添加手势支持
let touchStartX = 0;
let touchEndX = 0;

webview.addEventListener('touchstart', (e) => {
  console.log('touchstart');
  touchStartX = e.touches[0].clientX;
});

webview.addEventListener('touchend', (e) => {
  console.log('touchend');
  touchEndX = e.changedTouches[0].clientX;
  const swipeDistance = touchEndX - touchStartX;

  if (swipeDistance > 50 && webview.canGoBack()) {
    webview.goBack();
  }
});

// 从 URL 取主机名（失败返回空串）
function urlHost(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch (_) { return ''; }
}

// 取可注册主域：example.com -> example.com，example.com.cn -> example.com.cn
function registrableDomain(host) {
  const parts = String(host || '').split('.').filter(Boolean);
  if (parts.length < 2) return parts.join('');
  const secondLevel = { com: 1, net: 1, org: 1, gov: 1, edu: 1, co: 1, ac: 1 };
  const n = parts.length >= 3 && secondLevel[parts[parts.length - 2]] ? 3 : 2;
  return parts.slice(-n).join('.');
}

// 按 URL 找平台配置：先按原样/前缀（保留带路径配置的区分），再按精确 host，
// 最后才按主域兜底且仅当该主域下只有一个平台——避免 v.qq.com 与 y.qq.com 串台。
function findPlatformForUrl(url) {
  const platforms = (vlistData && vlistData.platformlist) || [];
  if (!url) return null;
  const byPrefix = platforms.find((p) => p.url && (p.url === url || url.startsWith(p.url)));
  if (byPrefix) return byPrefix;
  const host = urlHost(url);
  if (!host) return null;
  const byHost = platforms.find((p) => urlHost(p.url) === host);
  if (byHost) return byHost;
  const domain = registrableDomain(host);
  const sameDomain = platforms.filter((p) => registrableDomain(urlHost(p.url)) === domain);
  return sameDomain.length === 1 ? sameDomain[0] : null;
}

// 根据当前 URL 判断是否为支持 VIP 的平台，统一控制 VIP 入口
function updateVipEntryForUrl(url) {
  const platform = findPlatformForUrl(url);
  const isVip = !!(platform && platform.canvip === 1);
  sessionStorage.setItem('current_platform_canvip', isVip ? '1' : '0');
  const mainVipBtn = document.getElementById('vip-drag-btn');
  if (mainVipBtn) mainVipBtn.style.display = isVip ? 'flex' : 'none';
  return isVip;
}

// 修改 loadURL 函数
function loadURL(url, title, sourceUrl) {
  console.log("lihongli02, loadURL", url)
  updateVipEntryForUrl(url);

  if (!webview) {
    console.error('Webview not available');
    return;
  }
  try {
    // 在发起导航时就记录完整目标 URL（解析线路 + 原始地址），导航事件再补最终地址
    const beforeUrl = sourceUrl || ((typeof webview.getURL === 'function' ? webview.getURL() : webview.src) || '');
    const line = title || '';
    const fromParser = Array.isArray(vlistData && vlistData.list)
      ? vlistData.list.some((i) => i && i.url && beforeUrl.startsWith(i.url))
      : false;
    pendingHistory = { requestedUrl: url, sourceUrl: beforeUrl, line };
    ipcRenderer.send('save-history', {
      url,
      title: line || '未知页面',
      requestedUrl: url,
      sourceUrl: beforeUrl,
      line,
      kind: fromParser ? 'parser' : 'platform'
    });

    // 保留allowShowBackButton的当前值，不总是重置为false
    if (backButton) {
      backButton.style.display = allowShowBackButton ? 'block' : 'none';
    }

    console.log('[renderer] 准备加载URL:', url);
    console.log('[renderer] 当前allowShowBackButton状态:', allowShowBackButton);

    // 加载URL并添加错误处理
    webview.loadURL(url).then(() => {
      console.log('[renderer] URL加载成功:', url);
    }).catch(err => {
      console.error('[renderer] Failed to load URL:', err);
      console.error('[renderer] Error details:', err.code, err.errno);
    });

    // 保存最后访问的 URL
    localStorage.setItem('lastUrl', url);

    if (title) {
      document.title = `${title}`;
    } else {
      document.title = `VipVideo`;
    }

  } catch (error) {
    console.error('[renderer] Error loading URL:', error);
  }
}

// 兼容被改成裸域名的线路配置，避免拼出 https://hosthttps://...
function composeParserUrl(parser, baseUrl) {
  if (!parser) return baseUrl;
  if (/[?=&]$/.test(parser)) return parser + baseUrl;
  return parser + (parser.includes('?') ? '&url=' : '?url=') + baseUrl;
}


// 按当前筛选分类返回可见平台，底部按钮和“全部菜单”共用同一份数据
function getVisiblePlatforms() {
  if (!vlistData || !vlistData.platformlist) return [];
  if (currentCategory === 'all') return vlistData.platformlist.slice();

  const validCategoryIds = new Set(categoryList.map(c => c.id));
  return vlistData.platformlist.filter(item => {
    let itemCategory = item.category;
    if (!itemCategory || !validCategoryIds.has(itemCategory)) {
      itemCategory = 'other';
    }
    return itemCategory === currentCategory;
  });
}

// 渲染平台按钮
function renderPlatformButtons() {
  const platformButtons = document.getElementById('platform-buttons');
  if (!platformButtons || !vlistData || !vlistData.platformlist) return;

  // 清空现有按钮
  platformButtons.innerHTML = '';

  getVisiblePlatforms().forEach(platform => {
    platformButtons.appendChild(createButton(platform));
  });

  // 更新滚动按钮状态
  updateScrollButtonVisibility();
}

// 创建平台按钮
function createButton(platform) {
  const button = document.createElement('button');
  button.textContent = platform.name;
  button.classList.add('platform-button');
  button.addEventListener('click', () => {
    allowShowBackButton = false;
    backButton.style.display = 'none';
    // 传递 canvip 参数
    const canVip = platform.canvip === 1; // 确保是布尔值或数字1
    // 需要通知主进程该窗口是否支持VIP功能，以便控制VIP按钮显示
    // 目前 loadURL 函数尚未支持传递额外参数给 main process 
    // 但我们可以通过 vlistData 全局对象在 vipWindow 中判断，或者修改 create-new-window IPC

    // 这里我们稍微 hack 一下，将 canvip 信息暂存，供 new-window 事件使用
    // 或者直接修改 ipcRenderer.send 的逻辑。
    // 但由于 loadURL 只是 webview.loadURL，最终触发 new-window 是在页面内部跳转时？
    // 不，点击按钮是直接加载 URL。

    // 如果是点击下方按钮加载的页面，是在当前 webview 加载
    // 只有 webview 内部点击链接导致的新窗口才走 create-new-window
    // 所以我们需要通知 current webview 所在环境关于 VIP 按钮的状态？
    // 描述说：屏幕上的 “VIP” 按钮，根据数据中的 canvip 来显示。
    // 这通常是指新打开的独立 VIP 窗口中的按钮。

    // 修改 loadURL 逻辑，传递 title 和 potential vip status?
    // 当前架构下，首页是 webview，点击按钮直接在当前 webview 加载。
    // VIP 按钮是在 vipWindow.js 注入的，那是针对“新窗口”的。
    // 如果用户是在主界面 webview 浏览，是否有 VIP 按钮？
    // 主界面 renderer.js 没有注入 VIP 按钮逻辑。
    // 既然需求提到“屏幕上的 VIP 按钮”，可能是指 vipWindow 中的，或者主界面也要加？
    // 假设是指 vipWindow (因为 vipWindow.js 中有注入 VIP UI 的逻辑)
    // 那么只有当从 webview 打开新窗口时才涉及。

    // 另一种可能是主界面 webview 也需要注入 VIP 按钮？
    // 目前 index.html 没有 VIP 按钮，renderer.js 也没注入。
    // 只有 vipWindow.js 有 injectVipUI。
    // 如果用户意图是“在主界面点击平台，进入 webview 播放，此时要有 VIP 按钮”
    // 那么我们需要在 renderer.js 中也实现类似的注入逻辑，或者在 webview preload 中处理。
    // 但鉴于 vipWindow.js 的存在，通常是 popups 才有。

    // 无论如何，我们先保持 loadURL 调用。
    loadURL(platform.url, platform.name);

    // 记录当前平台的 canvip 状态
    const isVip = platform.canvip === 1;
    sessionStorage.setItem('current_platform_canvip', isVip ? '1' : '0');

    // 更新主界面 VIP 按钮显隐
    const mainVipBtn = document.getElementById('vip-drag-btn');
    if (mainVipBtn) {
      mainVipBtn.style.display = isVip ? 'flex' : 'none';
    }
  });
  return button;
}

// 更新 Filter 按钮文字
function updateFilterButtonText() {
  const filterButton = document.getElementById('filter-button');
  if (filterButton) {
    const category = categoryList.find(c => c.id === currentCategory);
    const label = category ? category.name : '全部';
    filterButton.textContent = `筛选: ${label}`;
  }
}

// 创建可重用的滚动函数
function scrollPlatformButtons(direction) {
  const platformButtons = document.getElementById('platform-buttons');
  const beforeButton = document.getElementById('before-button');

  if (platformButtons) {
    // 设置每次滚动的距离
    const scrollAmount = 200;
    // 计算滚动方向（正值向右，负值向左）
    const scrollDirection = direction === 'right' ? 1 : -1;

    platformButtons.scrollTo({
      left: platformButtons.scrollLeft + (scrollAmount * scrollDirection),
      behavior: 'smooth'
    });

    // 滚动后立即更新按钮显示状态
    updateScrollButtonVisibility();

    console.log(`平台按钮向${direction === 'right' ? '右' : '左'}滚动`);
  }
}

// 更新滚动按钮的显示状态
function updateScrollButtonVisibility() {
  const platformButtons = document.getElementById('platform-buttons');
  const beforeButton = document.getElementById('before-button');

  if (platformButtons && beforeButton) {
    // 当scrollLeft > 10时显示before-button（有一个小的阈值防止抖动）
    if (platformButtons.scrollLeft > 10) {
      beforeButton.style.display = 'flex';
    } else {
      beforeButton.style.display = 'none';
    }
  }
}

// 小箭头改为“一键展开全部平台菜单”：点一次列出所有平台，任意直接选择
document.getElementById('more-button').addEventListener('click', (e) => {
  e.stopPropagation();
  togglePlatformPicker(document.getElementById('more-button'));
});

document.getElementById('before-button').addEventListener('click', (e) => {
  e.stopPropagation();
  togglePlatformPicker(document.getElementById('before-button'));
});

// 添加滚动事件监听器来动态更新按钮显示状态
if (platformButtons) {
  platformButtons.addEventListener('scroll', updateScrollButtonVisibility);
  // 初始加载时检查一次
  updateScrollButtonVisibility();
}

// ===== 全部平台菜单：点击小箭头展开，整份列表可直接点选 =====
const createPlatformPickerStyle = () => {
  const style = document.createElement('style');
  style.textContent = `
    #platform-picker-popover {
      display: none;
      position: absolute;
      z-index: 1500;
      min-width: 180px;
      max-width: 260px;
      max-height: min(60vh, 420px);
      overflow-y: auto;
      background: var(--vv-surface);
      border: 1px solid var(--vv-border);
      border-radius: var(--vv-radius-sm);
      box-shadow: var(--vv-shadow);
      padding: 4px 0;
    }
    .platform-picker-group {
      padding: 6px 12px 2px;
      font-size: 11px;
      font-weight: 600;
      color: var(--vv-muted);
    }
    #platform-picker-popover .platform-button {
      display: block;
      width: 100%;
      padding: 7px 12px;
      border: none;
      border-radius: 0;
      background: transparent;
      text-align: left;
      font-size: 13px;
      white-space: normal;
      word-break: break-all;
    }
    #platform-picker-popover .platform-button:hover { background: var(--vv-surface-subtle); }
    #platform-picker-popover .platform-button.active { color: var(--vv-accent); background: var(--vv-accent-soft); }
  `;
  document.head.appendChild(style);
};

let platformPicker = null;

function renderPlatformPicker() {
  platformPicker.replaceChildren();
  const platforms = getVisiblePlatforms();
  if (!platforms.length) {
    const empty = document.createElement('div');
    empty.className = 'platform-picker-group';
    empty.textContent = '暂无平台';
    platformPicker.appendChild(empty);
    return;
  }

  let currentPlatform = null;
  try {
    const u = typeof webview.getURL === 'function' ? webview.getURL() : webview.src;
    currentPlatform = findPlatformForUrl(u);
  } catch (_) { }

  const validCategoryIds = new Set(categoryList.map(c => c.id));
  const categoryOf = (p) => (p.category && validCategoryIds.has(p.category)) ? p.category : 'other';
  const groups = currentCategory === 'all'
    ? categoryList.map(c => ({ id: c.id, name: c.name }))
    : [{ id: currentCategory, name: (categoryList.find(c => c.id === currentCategory) || {}).name || '平台' }];
  if (currentCategory === 'all' && !groups.some(g => g.id === 'other')) {
    groups.push({ id: 'other', name: '其他' });
  }

  groups.forEach(group => {
    const items = platforms.filter(p => categoryOf(p) === group.id);
    if (!items.length) return;

    if (currentCategory === 'all') {
      const title = document.createElement('div');
      title.className = 'platform-picker-group';
      title.textContent = group.name;
      platformPicker.appendChild(title);
    }

    items.forEach(platform => {
      const item = createButton(platform);
      if (platform === currentPlatform) item.classList.add('active');
      item.addEventListener('click', closePlatformPicker);
      platformPicker.appendChild(item);
    });
  });
}

function closePlatformPicker() {
  if (platformPicker) platformPicker.style.display = 'none';
}

function togglePlatformPicker(anchor) {
  if (!platformPicker) {
    createPlatformPickerStyle();
    platformPicker = document.createElement('div');
    platformPicker.id = 'platform-picker-popover';
    document.body.appendChild(platformPicker);
  }
  if (platformPicker.style.display === 'block') {
    closePlatformPicker();
    return;
  }
  renderPlatformPicker();
  const rect = anchor.getBoundingClientRect();
  platformPicker.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 268)) + 'px';
  platformPicker.style.bottom = (window.innerHeight - rect.top + 5) + 'px';
  platformPicker.style.display = 'block';
}

document.addEventListener('click', (e) => {
  if (platformPicker && platformPicker.style.display === 'block' &&
      e.target.id !== 'more-button' && e.target.id !== 'before-button' &&
      !platformPicker.contains(e.target)) {
    closePlatformPicker();
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePlatformPicker();
});

// 初始化平台按钮的逻辑已经移到vlist-data事件监听器中
// 确保只在收到数据后才创建平台按钮

// 创建编辑弹框样式
const createEditDialogStyle = () => {
  const style = document.createElement('style');
  style.textContent = `
    #edit-dialog {
      display: none;
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: 800px;
      height: 600px;
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 32px);
      background: var(--vv-surface);
      border: 1px solid var(--vv-border);
      border-radius: var(--vv-radius);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.24);
      z-index: 2000;
      flex-direction: column;
    }
    #edit-dialog-header {
      padding: 15px;
      background: var(--vv-surface-subtle);
      border-bottom: 1px solid var(--vv-border);
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-radius: var(--vv-radius) var(--vv-radius) 0 0;
    }
    #edit-dialog-title {
      font-size: 16px;
      font-weight: 600;
      color: var(--vv-ink);
    }
    #edit-dialog-close {
      background: none;
      border: none;
      font-size: 20px;
      cursor: pointer;
      color: var(--vv-muted);
    }
    #edit-dialog-content {
      flex: 1;
      min-height: 0;
      padding: 15px;
      overflow: auto;
    }
    #vlist-textarea {
      width: 100%;
      height: 100%;
      border: 1px solid var(--vv-border);
      border-radius: var(--vv-radius-sm);
      padding: 10px;
      font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
      font-size: 14px;
      resize: none;
      color: var(--vv-text);
      background: var(--vv-surface);
    }
    #edit-dialog-footer {
      padding: 15px;
      background: var(--vv-surface-subtle);
      border-top: 1px solid var(--vv-border);
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      border-radius: 0 0 var(--vv-radius) var(--vv-radius);
    }
    #edit-dialog-save, #edit-dialog-cancel, #edit-dialog-reset {
      padding: 8px 20px;
      border-radius: var(--vv-radius-sm);
      cursor: pointer;
      font-size: 14px;
      transition: background-color 0.15s ease-out;
    }
    #edit-dialog-save {
      background: var(--vv-accent);
      color: var(--vv-surface);
      border: 1px solid var(--vv-accent);
    }
    #edit-dialog-save:hover {
      background: var(--vv-accent-hover);
    }
    #edit-dialog-cancel {
      background: var(--vv-surface);
      color: var(--vv-text);
      border: 1px solid var(--vv-border);
    }
    #edit-dialog-cancel:hover {
      background: var(--vv-surface-subtle);
    }
    #edit-dialog-reset {
      background: var(--vv-warning);
      color: var(--vv-surface);
      border: 1px solid var(--vv-warning);
    }
    #edit-dialog-reset:hover {
      background: #b3730a;
    }
    #dialog-overlay {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: var(--vv-overlay);
      z-index: 1999;
    }
    #error-message {
      color: var(--vv-danger);
      margin-top: 10px;
      font-size: 12px;
    }
    #filter-popover {
      display: none;
      position: absolute;
      background: var(--vv-surface);
      border: 1px solid var(--vv-border);
      border-radius: var(--vv-radius-sm);
      box-shadow: 0 8px 20px rgba(0, 0, 0, 0.16);
      z-index: 1000;
      min-width: 100px;
    }
    .filter-option {
      padding: 8px 12px;
      cursor: pointer;
      font-size: 14px;
      color: var(--vv-text);
    }
    .filter-option:hover {
      background: var(--vv-surface-subtle);
    }
    .filter-option.active {
      color: var(--vv-accent);
      background: var(--vv-accent-soft);
    }
    #edit-dialog button:focus-visible, .filter-option:focus-visible {
      outline: 2px solid var(--vv-accent);
      outline-offset: 1px;
    }
  `;
  document.head.appendChild(style);
};

// 创建编辑弹框
const createEditDialog = () => {
  const overlay = document.createElement('div');
  overlay.id = 'dialog-overlay';
  document.body.appendChild(overlay);

  const dialog = document.createElement('div');
  dialog.id = 'edit-dialog';
  dialog.style.display = 'none';

  const header = document.createElement('div');
  header.id = 'edit-dialog-header';
  header.innerHTML = `
    <div id="edit-dialog-title">编辑线路配置</div>
    <button id="edit-dialog-close">×</button>
  `;

  const content = document.createElement('div');
  content.id = 'edit-dialog-content';
  content.innerHTML = `
    <textarea id="vlist-textarea"></textarea>
    <div id="error-message"></div>
  `;

  const footer = document.createElement('div');
  footer.id = 'edit-dialog-footer';
  footer.innerHTML = `
    <button id="edit-dialog-cancel">取消</button>
    <button id="edit-dialog-reset">重置</button>
    <button id="edit-dialog-save">保存</button>
  `;

  dialog.appendChild(header);
  dialog.appendChild(content);
  dialog.appendChild(footer);
  document.body.appendChild(dialog);

  // 添加事件监听
  document.getElementById('edit-dialog-close').addEventListener('click', closeEditDialog);
  document.getElementById('edit-dialog-cancel').addEventListener('click', closeEditDialog);
  document.getElementById('edit-dialog-reset').addEventListener('click', resetVlistContent);
  document.getElementById('edit-dialog-save').addEventListener('click', saveVlistContent);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) closeEditDialog();
  });
};

// 打开编辑弹框
const openEditDialog = () => {
  document.getElementById('dialog-overlay').style.display = 'block';
  document.getElementById('edit-dialog').style.display = 'flex';
  document.getElementById('error-message').textContent = '';

  // 请求 vlist.json 内容
  ipcRenderer.send('get-vlist-content');
};

// 关闭编辑弹框
const closeEditDialog = () => {
  document.getElementById('dialog-overlay').style.display = 'none';
  document.getElementById('edit-dialog').style.display = 'none';
};

// 保存 vlist.json 内容
const saveVlistContent = () => {
  const textarea = document.getElementById('vlist-textarea');
  const content = textarea.value;
  const errorElement = document.getElementById('error-message');

  try {
    // 先在前端验证 JSON 格式
    const parsed = JSON.parse(content);
    // 自动格式化 JSON (4空格缩进)
    const formatted = JSON.stringify(parsed, null, 4);

    // 更新文本框显示
    textarea.value = formatted;

    errorElement.textContent = '';
    // 发送到主进程保存
    ipcRenderer.send('save-vlist-content', formatted);
  } catch (error) {
    const msg = 'JSON 格式错误: ' + error.message;
    errorElement.textContent = msg;
    alert(msg);
  }
};

// 重置 vlist.json 内容
const resetVlistContent = () => {
  // 请求默认配置
  ipcRenderer.send('get-default-vlist-content');
};

// 初始化编辑弹框
createEditDialogStyle();
createEditDialog();

// 编辑前的确认对话框：说明后果，并要求主动勾选
const createEditConfirmStyle = () => {
  const style = document.createElement('style');
  style.textContent = `
    .edit-confirm-overlay {
      position: fixed; inset: 0; background: var(--vv-overlay);
      display: flex; align-items: center; justify-content: center; z-index: 1900;
    }
    .edit-confirm {
      width: 380px; max-width: calc(100vw - 32px); padding: 20px;
      background: var(--vv-surface); border: 1px solid var(--vv-border);
      border-radius: var(--vv-radius); box-shadow: var(--vv-shadow);
    }
    .edit-confirm h3 { margin: 0 0 8px; font-size: 16px; color: var(--vv-ink); }
    .edit-confirm p { margin: 0 0 16px; font-size: 13px; line-height: 1.6; color: var(--vv-muted); }
    .edit-confirm label { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; color: var(--vv-text); cursor: pointer; }
    .edit-confirm input { margin-top: 2px; }
    .edit-confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 20px; }
    .edit-confirm-actions button { min-width: 72px; }
    .edit-confirm-actions .confirm-primary {
      background: var(--vv-accent); color: var(--vv-surface); border-color: var(--vv-accent);
    }
    .edit-confirm-actions .confirm-primary:disabled {
      background: var(--vv-surface-subtle); color: var(--vv-muted);
      border-color: var(--vv-border); cursor: not-allowed;
    }
    .edit-confirm button:focus-visible, .edit-confirm input:focus-visible {
      outline: 2px solid var(--vv-accent); outline-offset: 2px;
    }
  `;
  document.head.appendChild(style);
};

function showEditConfirmation() {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'edit-confirm-overlay';
    overlay.innerHTML = `
      <div class="edit-confirm" role="dialog" aria-modal="true" aria-labelledby="edit-confirm-title">
        <h3 id="edit-confirm-title">编辑线路配置</h3>
        <p>保存后会立即替换当前配置。旧配置会自动备份，已打开的页面需要重新选择线路。</p>
        <label><input type="checkbox" id="edit-confirm-check"> 我已了解，继续编辑</label>
        <div class="edit-confirm-actions">
          <button type="button" id="edit-cancel">取消</button>
          <button type="button" id="edit-continue" class="confirm-primary" disabled>继续编辑</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const checkbox = overlay.querySelector('#edit-confirm-check');
    const cancel = overlay.querySelector('#edit-cancel');
    const proceed = overlay.querySelector('#edit-continue');

    const finish = (value) => {
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      resolve(value);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };

    checkbox.addEventListener('change', () => { proceed.disabled = !checkbox.checked; });
    cancel.addEventListener('click', () => finish(false));
    proceed.addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKeyDown, true);
    checkbox.focus();
  });
}

createEditConfirmStyle();

// 自定义按钮事件
customButton.addEventListener('click', async () => {
  if (await showEditConfirmation()) openEditDialog();
});

// 筛选按钮事件
const filterButton = document.getElementById('filter-button');
if (filterButton) {
  // 创建 Popover 元素
  const popover = document.createElement('div');
  popover.id = 'filter-popover';
  document.body.appendChild(popover);

  const renderFilterOptions = () => {
    popover.innerHTML = '';
    categoryList.forEach(category => {
      const option = document.createElement('div');
      option.className = `filter-option ${currentCategory === category.id ? 'active' : ''}`;
      option.textContent = `[${category.name}]`;
      option.addEventListener('click', () => {
        currentCategory = category.id;
        // 保存到 localStorage
        localStorage.setItem('lastSelectedCategory', currentCategory);

        renderPlatformButtons();
        updateFilterButtonText();
        popover.style.display = 'none';
      });
      popover.appendChild(option);
    });
  };

  filterButton.addEventListener('click', (e) => {
    e.stopPropagation();

    if (popover.style.display === 'block') {
      popover.style.display = 'none';
      return;
    } else {
      renderFilterOptions();
      const rect = filterButton.getBoundingClientRect();
      popover.style.left = rect.left + 'px';
      popover.style.bottom = (window.innerHeight - rect.top + 5) + 'px'; // 显示在按钮上方
      popover.style.display = 'block';
    }
  });

  // 点击外部或按 Esc 关闭 Popover
  document.addEventListener('click', (e) => {
    if (popover.style.display === 'block' && e.target !== filterButton && !popover.contains(e.target)) {
      popover.style.display = 'none';
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && popover.style.display === 'block') {
      popover.style.display = 'none';
    }
  });
}

// 监听 vlist 内容响应
ipcRenderer.on('vlist-content', (event, content) => {
  const textarea = document.getElementById('vlist-textarea');
  textarea.value = content;
});

// 监听默认配置内容响应
ipcRenderer.on('default-vlist-content', (event, content) => {
  if (confirm('确定要重置为默认配置吗？当前配置将被覆盖，此操作不可撤销。')) {
    ipcRenderer.send('save-vlist-content', content);
  }
});

// 监听保存成功响应
ipcRenderer.on('vlist-save-success', () => {
  // alert('保存成功！请重启应用以应用更改。'); // 移除 Alert
  closeEditDialog();

  // 立即刷新数据
  ipcRenderer.send('get-vlist-data');

  // 显示轻量提示 (比如 Toast，或者复用 error-message 位置但不好因为 Dialog 已关闭)
  // 这里使用一个临时的 Toast
  const toast = document.createElement('div');
  toast.textContent = '保存成功，列表已刷新';
  toast.style.cssText = 'position: fixed; top: 20px; left: 50%; transform: translateX(-50%); background: rgba(0,0,0,0.7); color: white; padding: 10px 20px; border-radius: 4px; z-index: 3000; transition: opacity 0.5s;';
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    setTimeout(() => document.body.removeChild(toast), 500);
  }, 2000);
});

// 监听保存错误响应
ipcRenderer.on('vlist-save-error', (event, message) => {
  document.getElementById('error-message').textContent = '保存失败: ' + message;
});



// 历史记录按钮事件
historyButton.addEventListener('click', () => {
  // 使用IPC通知主进程打开历史记录窗口
  console.log('[renderer] 点击历史记录按钮，请求打开历史记录窗口');
  ipcRenderer.send('open-history-window');
});

// DevTools 按钮事件（切换 webview 的 DevTools）
if (devtoolsButton) {
  devtoolsButton.addEventListener('click', () => {
    try {
      if (webview.isDevToolsOpened()) webview.closeDevTools();
      else webview.openDevTools();
    } catch (e) { console.error('toggle devtools failed', e); }
  });
}

// 绑定快捷键：Cmd/Ctrl+Shift+I 或 F12 打开 webview DevTools
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    const dialog = document.getElementById('edit-dialog');
    if (dialog && dialog.style.display === 'flex') {
      closeEditDialog();
      return;
    }
  }

  const isToggle = ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'i') || e.key === 'F12';
  if (isToggle) {
    e.preventDefault();
    try {
      if (webview.isDevToolsOpened()) webview.closeDevTools();
      else webview.openDevTools();
    } catch (err) { console.error('hotkey toggle devtools failed', err); }
  }
});



// 监听来自历史记录页面的URL加载请求
ipcRenderer.on('load-url-from-history', (event, data) => {
  const { url, title } = data;
  loadURL(url, title);
});

window.loadURL = loadURL;

// 更新按钮点击事件
const updateButton = document.getElementById('update-button');
if (updateButton) {
  // 设置按钮内容：第一行“升级”，第二行小字版本号
  updateButton.innerHTML = `升级<span class="version-text">v${appVersion}</span>`;
  updateButton.addEventListener('click', () => {
    shell.openExternal(updateUrl);
  });
}

// 刷新按钮：重新加载当前地址（保留解析地址作为历史来源）
const refreshButton = document.getElementById('refresh-button');
if (refreshButton) {
  refreshButton.addEventListener('click', () => {
    let u = '';
    try { u = typeof webview.getURL === 'function' ? webview.getURL() : (webview.src || ''); } catch (_) { }
    if (u && /^https?:/i.test(u)) {
      ipcRenderer.send('webview:reload');
    }
  });
}

// 退出按钮：交给原生层真正退出（macOS terminate / Windows Application.Exit）
const quitButton = document.getElementById('quit-button');
if (quitButton) {
  quitButton.addEventListener('click', () => {
    ipcRenderer.send('app:quit');
  });
}

// webview 事件监听
webview.addEventListener('did-fail-load', (event) => {
  console.log('Load failed:', event.errorCode, event.errorDescription);
  // -3 是 ERR_ABORTED，通常是正常跳转中断，不要自动 reload 以免闪烁
});

webview.addEventListener('did-finish-load', () => {
  console.log('Page loaded successfully');
  updateBackButton();
});

webview.addEventListener('dom-ready', () => {
  console.log('dom-ready');
  // 可以在这里注入自定义样式或脚本
  webview.insertCSS(`
    * {
      user-select: auto !important;
      -webkit-user-select: auto !important;
    }
  `);
  // 对网易云音乐启用媒体权限
  try {
    webview.setAudioMuted(false);
  } catch (e) { }
});

let urlStack = [];

// 弹窗兜底：若主进程 webContents 拦截未触发，这里仍通过 IPC 创建窗口。
// 主进程有 1.5 秒去重，两条路径不会重复开窗。
webview.addEventListener('new-window', (event) => {
  console.log('[renderer] new-window:', event.url);
  event.preventDefault();
  const canShowVip = sessionStorage.getItem('current_platform_canvip') === '1';
  ipcRenderer.send('create-new-window', event.url, canShowVip);
});

// 添加返回功能
function goBack() {
  if (urlStack.length > 0) {
    const previousUrl = urlStack.pop();
    webview.loadURL(previousUrl);
  }
}

// 在你的 UI 中添加一个返回按钮，点击时调用 goBack 函数


// ----------------------
// 可拖动的解析按钮与弹出列表
// ----------------------
try {
  // 记录原始内容页 URL，避免解析器之间相互嵌套导致地址错误
  let lastOriginalUrl = '';
  const parserPrefixes = Array.isArray(vlistData?.list)
    ? vlistData.list.map(i => i.url).filter(Boolean)
    : [];

  function isParserUrl(u) {
    if (!u) return false;
    return parserPrefixes.some(prefix => typeof prefix === 'string' && prefix.length > 0 && u.startsWith(prefix));
  }

  function extractOriginalFromParsed(u) {
    try {
      const parsed = new URL(u);
      // 优先返回看起来像 URL 的参数值
      for (const [key, value] of parsed.searchParams.entries()) {
        try {
          const maybe = decodeURIComponent(value || '');
          if (maybe.startsWith('http://') || maybe.startsWith('https://')) {
            return maybe;
          }
        } catch (_) { }
      }
      // 兜底：取第一个参数值
      const first = [...parsed.searchParams.values()][0];
      if (first) {
        try {
          const dec = decodeURIComponent(first);
          return dec;
        } catch (_) {
          return first;
        }
      }
    } catch (_) { }
    return u;
  }

  function updateLastOriginalFromWebview() {
    try {
      const current = typeof webview.getURL === 'function' ? webview.getURL() : webview?.src;
      if (!current) return;
      if (isParserUrl(current)) {
        const orig = extractOriginalFromParsed(current);
        if (orig) lastOriginalUrl = orig;
      } else {
        lastOriginalUrl = current;
      }
    } catch (e) {
      // 忽略
    }
  }

  // 初次与每次导航后更新原始 URL
  if (webview) {
    updateLastOriginalFromWebview();
    webview.addEventListener('did-navigate', updateLastOriginalFromWebview);
    webview.addEventListener('did-navigate-in-page', updateLastOriginalFromWebview);
    webview.addEventListener('did-finish-load', updateLastOriginalFromWebview);
  }

  // 创建样式
  const vipStyle = document.createElement('style');
  vipStyle.textContent = `
    #vip-drag-btn { position: fixed; top: 70px; right: 30px; z-index: 2000; width: 44px; height: 44px; border-radius: 22px; background: var(--vv-danger); color: var(--vv-surface); border: none; cursor: move; box-shadow: var(--vv-shadow); display: flex; align-items: center; justify-content: center; font-size: 16px; user-select: none; }
    #vip-drag-btn:hover { background: #cf3a3c; }
    #vip-popover { position: fixed; top: 120px; right: 20px; z-index: 2000; width: 160px; max-height: 360px; overflow: auto; background: var(--vv-surface); border: 1px solid var(--vv-border); border-radius: var(--vv-radius); box-shadow: var(--vv-shadow); padding: 8px 0; display: none; }
    .vip-item { padding: 6px 10px; cursor: pointer; font-size: 12px; width: 150px; color: var(--vv-text); white-space: normal; word-wrap: break-word; overflow: visible; border-bottom: 1px solid var(--vv-border); }
    .vip-item:hover { background: var(--vv-surface-subtle); }
    .vip-divider { margin: 6px 0; height: 1px; background: var(--vv-border); }
    .vip-tool-row { display: flex; gap: 6px; margin: 2px 6px 6px; }
    .vip-ext-btn { padding: 6px 8px; text-align: center; font-size: 14px; line-height: 1.2; color: var(--vv-surface); background: #13c2c2; border-radius: var(--vv-radius-sm); cursor: pointer; }
    .vip-ext-btn:hover { background: #36cfc9; }
    #vip-drag-btn:focus-visible, .vip-item:focus-visible, .vip-ext-btn:focus-visible { outline: 2px solid var(--vv-accent); outline-offset: 2px; }
  `;
  document.head.appendChild(vipStyle);

  // 创建可拖动按钮
  const dragBtn = document.createElement('button');
  dragBtn.id = 'vip-drag-btn';
  dragBtn.title = '点击选择解析线路，按住可拖动位置';
  dragBtn.setAttribute('aria-label', '解析线路列表');
  dragBtn.textContent = 'VIP';
  dragBtn.style.display = 'none'; // 默认隐藏，点击支持VIP的平台后才显示
  document.body.appendChild(dragBtn);

  // 创建弹出层
  const pop = document.createElement('div');
  pop.id = 'vip-popover';
  document.body.appendChild(pop);

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function applyVipParser(item) {
    try {
      // 实时获取当前 webview 页地址；若当前已是解析页，则抽取其原始地址
      const nowUrl = (typeof webview.getURL === 'function' ? webview.getURL() : webview.src) || '';
      const baseUrl = isParserUrl(nowUrl) ? extractOriginalFromParsed(nowUrl) : nowUrl;
      const parser = item.url || '';
      const target = composeParserUrl(parser, baseUrl);
      allowShowBackButton = false;
      backButton.style.display = 'none';
      loadURL(target, item.name || '解析', baseUrl);
    } catch (e) {
      console.error('Compose/Load VIP URL failed:', e);
    } finally {
      pop.style.display = 'none';
    }
  }

  // 「原地址-（提示：…）」这条只是不开解析的原地址，名字又长又永远排第一，
  // 列表里简化成「原地址」并挪到最后，完整提示放在 title 里
  const ORIGIN_ENTRY_RE = /^原地址/;
  function vipDisplayName(name) {
    return ORIGIN_ENTRY_RE.test(name || '') ? '原地址' : (name || '');
  }

  function sortVipItems(list) {
    const items = Array.isArray(list) ? list.slice() : [];
    const originIndex = new Map();
    (Array.isArray(vlistData.list) ? vlistData.list : []).forEach((it, i) => originIndex.set(it, i));
    return items.sort((a, b) => {
      const oa = ORIGIN_ENTRY_RE.test((a && a.name) || '') ? 1 : 0;
      const ob = ORIGIN_ENTRY_RE.test((b && b.name) || '') ? 1 : 0;
      if (oa !== ob) return oa - ob;
      return (originIndex.get(a) || 0) - (originIndex.get(b) || 0);
    });
  }

  // 渲染列表
  function renderVipList() {
    if (!vlistData) return;
    pop.innerHTML = '';

    const btnRow = document.createElement('div');
    btnRow.className = 'vip-tool-row';

    const extBtn = document.createElement('div');
    extBtn.className = 'vip-ext-btn';
    extBtn.id = 'vip-ext-btn';
    extBtn.textContent = '🌐';
    extBtn.title = '用系统浏览器打开当前页面';
    extBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      let u = '';
      try { u = typeof webview.getURL === 'function' ? webview.getURL() : (webview.src || ''); } catch (_) { }
      if (!u && lastOriginalUrl) u = lastOriginalUrl;
      if (u) ipcRenderer.send('open-external', u);
    });
    btnRow.appendChild(extBtn);
    pop.appendChild(btnRow);

    const divider0 = document.createElement('div');
    divider0.className = 'vip-divider';
    pop.appendChild(divider0);

    const items = sortVipItems(vlistData.list);
    items.forEach((item, index) => {
      const el = document.createElement('div');
      el.className = 'vip-item';
      const baseName = vipDisplayName(item.name) || `解析${index + 1}`;
      el.title = item.name || '';
      el.innerHTML = escapeHtml(baseName);
      el.addEventListener('click', () => applyVipParser(item));
      pop.appendChild(el);
    });

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'vip-item';
      empty.style.color = '#999';
      empty.textContent = '暂无线路数据';
      pop.appendChild(empty);
    }
  }

  renderVipList();

  // 切换弹出层显示
  dragBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const curr = (typeof getComputedStyle === 'function') ? getComputedStyle(pop).display : pop.style.display;
    if (curr === 'none') {
      renderVipList();
      pop.style.display = 'block';
    } else {
      pop.style.display = 'none';
    }
  });

  // 点击外部关闭
  document.addEventListener('click', (e) => {
    if (pop.style.display === 'block') {
      if (e.target !== pop && e.target !== dragBtn && !pop.contains(e.target)) {
        pop.style.display = 'none';
      }
    }
  });

  // 拖拽实现：需按住一定时间再拖动
  let isDragging = false;
  let dragHoldTimer = null;
  const dragHoldDelayMs = 180; // 按住阈值
  let startX = 0;
  let startY = 0;
  let startLeft = 0;
  let startTop = 0;

  function pxToNumber(value) {
    const n = parseFloat(value || '0');
    return Number.isNaN(n) ? 0 : n;
  }

  dragBtn.addEventListener('mousedown', (e) => {
    // 延时触发拖动，避免误触
    startX = e.clientX;
    startY = e.clientY;
    const rect = dragBtn.getBoundingClientRect();
    startLeft = rect.left;
    startTop = rect.top;
    dragHoldTimer = setTimeout(() => {
      isDragging = true;
      dragBtn.style.cursor = 'grabbing';
    }, dragHoldDelayMs);
    e.preventDefault();
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const nextLeft = Math.max(0, Math.min(window.innerWidth - dragBtn.offsetWidth, startLeft + dx));
    const nextTop = Math.max(0, Math.min(window.innerHeight - dragBtn.offsetHeight, startTop + dy));
    dragBtn.style.left = `${nextLeft}px`;
    dragBtn.style.top = `${nextTop}px`;
    dragBtn.style.right = 'auto';
  });

  window.addEventListener('mouseup', (e) => {
    clearTimeout(dragHoldTimer);
    dragHoldTimer = null;
    if (isDragging) {
      isDragging = false;
      dragBtn.style.cursor = 'move';
      // 同步弹出层位置到按钮旁边
      const rect = dragBtn.getBoundingClientRect();
      pop.style.top = `${rect.bottom + 6}px`;
      pop.style.left = `${Math.max(0, rect.left - (pop.offsetWidth - rect.width))}px`;
      pop.style.right = 'auto';
    }
  });

  // 若按住延时未到且发生点击，则维持原有点击行为（打开/关闭 pop）
} catch (e) {
  console.error('Init draggable VIP button failed:', e);
}
