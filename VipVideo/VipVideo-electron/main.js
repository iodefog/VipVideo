const { app, BrowserWindow, ipcMain, Menu, Tray, screen, session, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs'); // 引入 fs 模块，用于读取 vlist.json 文件
const crypto = require('crypto');
const { openVipWindow } = require('./vipWindow');
const { applyBrowserIdentity, enableWidevineIfAvailable } = require('./browserIdentity');

// 简单的历史记录存储
const historyFile = path.join(app.getPath('userData'), 'history.json');
let historyData = [];

// 获取vlist.json的正确路径（优先使用用户数据目录，支持打包环境）
function getVlistPath() {
  const userVlistPath = path.join(app.getPath('userData'), 'vlist.json');
  return userVlistPath;
}

// 默认的vlist.json路径（用于读取初始配置）
const defaultVlistPath = path.join(__dirname, 'vlist.json');
// 用户数据目录中的vlist.json路径（用于保存和优先读取）
const userVlistPath = getVlistPath();

// 读取历史记录
function loadHistory() {
  try {
    console.log('[main] 正在加载历史记录文件:', historyFile);
    if (fs.existsSync(historyFile)) {
      const data = fs.readFileSync(historyFile, 'utf-8');
      if (data.trim()) {
        historyData = JSON.parse(data);
        if (Array.isArray(historyData)) {
          console.log('[main] 历史记录加载成功，共', historyData.length, '条记录');
        } else {
          console.warn('[main] 历史记录文件格式不正确，应为数组');
          historyData = [];
        }
      } else {
        historyData = [];
      }
    } else {
      console.log('[main] 历史记录文件不存在，创建空历史记录');
      historyData = [];
      // 如果文件不存在，尝试创建一个空文件
      saveHistory();
    }
  } catch (error) {
    console.error('[main] 加载历史记录失败:', error);
    historyData = [];
  }
}

// 保存历史记录
function saveHistory() {
  try {
    fs.writeFileSync(historyFile, JSON.stringify(historyData, null, 2));
  } catch (error) {
    console.warn('Failed to save history:', error);
  }
}

let mainWindow;
let tray;

// 当前正在看的页面地址（由主窗口 webview 上报），供菜单「开发者工具 / 用浏览器打开」使用
let activePageUrl = '';

function currentActiveUrl() {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && focused !== mainWindow && !focused.isDestroyed()) {
    try {
      const u = focused.webContents.getURL();
      if (u && /^https?:/i.test(u)) return u;
    } catch (_) { }
  }
  return activePageUrl;
}

function openActiveDevTools() {
  const focused = BrowserWindow.getFocusedWindow();
  // 子窗口（VIP 解析窗口）：直接开它自己的 DevTools
  if (focused && focused !== mainWindow && !focused.isDestroyed()) {
    focused.webContents.openDevTools({ mode: 'detach' });
    return;
  }
  // 主窗口：webview 的 DevTools 得由渲染进程调用
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:open-devtools');
}

function openActiveInBrowser() {
  const url = currentActiveUrl();
  if (!url) {
    try { dialog.showMessageBox({ type: 'info', message: '当前没有可打开的页面地址', buttons: ['好'] }); } catch (_) { }
    return;
  }
  shell.openExternal(url);
}

// 应用菜单：保留各平台默认菜单，追加「工具」
function buildApplicationMenu() {
  const tools = {
    label: '工具',
    submenu: [
      { label: '打开当前页面开发者工具', accelerator: 'CmdOrCtrl+Shift+I', click: openActiveDevTools },
      { label: '打开主界面开发者工具', accelerator: 'CmdOrCtrl+Alt+I', click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.openDevTools({ mode: 'detach' }); } },
      { type: 'separator' },
      { label: '在浏览器中打开当前页', accelerator: 'CmdOrCtrl+Shift+O', click: openActiveInBrowser },
    ]
  };
  const template = process.platform === 'darwin'
    ? [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, tools, { role: 'windowMenu' }]
    : [{ role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, tools, { role: 'windowMenu' }];
  try { Menu.setApplicationMenu(Menu.buildFromTemplate(template)); } catch (e) { console.warn('[main] build menu failed:', e); }
}

// 放宽自动播放策略（命令行级别，尽量贴近 Chrome 行为）
try {
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors')
  app.commandLine.appendSwitch('disable-site-isolation-trials')

  const cdm = enableWidevineIfAvailable(app);
  if (cdm) console.log('[main] 已启用本机 Widevine CDM:', cdm.version, cdm.path);
  else console.log('[main] 未检测到本机 Widevine CDM，1080P+ 可能无法播放');
} catch (e) {
  console.warn('[main] 设置启动参数失败:', e);
}

// 弹窗去重：主进程 webContents 拦截与 renderer IPC 两条路径都可能收到同一个弹窗
const recentPopupUrls = new Map();
function shouldHandlePopup(url) {
  if (!url || typeof url !== 'string') return false;
  const now = Date.now();
  if (now - (recentPopupUrls.get(url) || 0) < 1500) return false;
  recentPopupUrls.set(url, now);
  if (recentPopupUrls.size > 50) {
    for (const [key, time] of recentPopupUrls) {
      if (now - time > 1500) recentPopupUrls.delete(key);
    }
  }
  return true;
}

// 根据 URL 判断该页面是否属于 canvip=1 的平台
function isVipPlatformUrl(url) {
  if (!url || typeof url !== 'string') return false;
  const platforms = (vlistData && vlistData.platformlist) || [];
  return platforms.some((p) => p.url && (p.url === url || url.startsWith(p.url)) && p.canvip === 1);
}

// 始终优先使用用户配置；新版默认配置的新增项在启动时增量合并进来
function getPreferredVlistPath() {
  if (fs.existsSync(userVlistPath)) return userVlistPath;
  if (fs.existsSync(defaultVlistPath)) return defaultVlistPath;
  return null;
}

// 确保用户配置文件存在
function ensureUserVlistExists() {
  try {
    if (!fs.existsSync(userVlistPath) && fs.existsSync(defaultVlistPath)) {
      fs.copyFileSync(defaultVlistPath, userVlistPath);
      console.log('[main] 已初始化用户配置文件:', userVlistPath);
    }
  } catch (e) {
    console.error('[main] 初始化用户配置失败:', e);
  }
}

const vlistSignaturePath = path.join(app.getPath('userData'), 'vlist-default-signature.json');

const keysById = (item) => (item && item.id ? [`id:${item.id}`] : []);
const keysByNameOrUrl = (item) => {
  if (!item || typeof item !== 'object') return [];
  const keys = [];
  if (item.name) keys.push(`name:${item.name}`);
  if (item.url) keys.push(`url:${item.url}`);
  return keys;
};

// 把默认配置里的新条目追加到用户配置，已有条目（含用户修改）完全保留
function mergeArrayItems(defaultItems, userItems, keysOf) {
  const target = Array.isArray(userItems) ? userItems : [];
  const source = Array.isArray(defaultItems) ? defaultItems : [];
  const seen = new Set();

  for (const item of target) {
    if (!item || typeof item !== 'object') continue;
    for (const key of keysOf(item)) seen.add(key);
  }

  let added = 0;
  for (const item of source) {
    if (!item || typeof item !== 'object') continue;
    const keys = keysOf(item);
    if (!keys.length || keys.some((key) => seen.has(key))) continue;
    target.push(JSON.parse(JSON.stringify(item)));
    for (const key of keys) seen.add(key);
    added++;
  }
  return { items: target, added };
}

// 老用户配置里有些线路 URL 被改成了裸域名（https://host），
// 直接拼视频地址会变成 https://hosthttps://...，必然 ERR_CONNECTION_CLOSED。
// 启动时按名称用默认配置里的正确 URL 修复这些条目。
function repairMalformedVlistUrls(defaultContent) {
  try {
    const defaultData = JSON.parse(defaultContent);
    const userRaw = fs.readFileSync(userVlistPath, 'utf-8');
    const userData = JSON.parse(userRaw);
    if (!defaultData || !userData || !Array.isArray(userData.list)) return;

    const defaultsByName = new Map();
    (Array.isArray(defaultData.list) ? defaultData.list : []).forEach((i) => {
      if (i && i.name && i.url) defaultsByName.set(i.name, i.url);
    });

    const malformed = (u) => {
      if (typeof u !== 'string' || !u) return false;
      try {
        const parsed = new URL(u);
        return (!parsed.search || parsed.search === '?') && (!parsed.pathname || parsed.pathname === '/');
      } catch (_) { return false; }
    };

    let repaired = 0;
    userData.list.forEach((item) => {
      if (!item || !malformed(item.url)) return;
      const good = defaultsByName.get(item.name);
      if (good && good !== item.url && !malformed(good)) {
        item.url = good;
        repaired += 1;
      }
    });
    if (!repaired) return;

    const backupDir = path.join(app.getPath('userData'), 'vlist-backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.writeFileSync(path.join(backupDir, `vlist-preurlfix-${stamp}.json`), userRaw);
    fs.writeFileSync(userVlistPath, JSON.stringify(userData, null, 2), 'utf-8');
    console.log(`[main] 已修复 ${repaired} 条被改成裸域名的线路 URL`);
  } catch (error) {
    console.warn('[main] 修复线路 URL 失败:', error.message);
  }
}

// 每次默认配置内容变化时合并一次，并记录签名，避免重复添加用户已删除的项
function applyDefaultVlistAdditions(defaultContent) {
  let previousSignature = null;
  try {
    previousSignature = JSON.parse(fs.readFileSync(vlistSignaturePath, 'utf-8')).signature;
  } catch (_) { /* 首次运行或签名文件损坏 */ }

  const signature = crypto.createHash('sha256').update(defaultContent).digest('hex');
  if (previousSignature === signature) return;

  let defaultData;
  let userData;
  try {
    defaultData = JSON.parse(defaultContent);
    userData = JSON.parse(fs.readFileSync(userVlistPath, 'utf-8'));
  } catch (error) {
    console.error('[main] 合并配置失败，使用原配置:', error);
    return;
  }
  if (!defaultData || typeof defaultData !== 'object' || Array.isArray(defaultData)) return;
  if (!userData || typeof userData !== 'object' || Array.isArray(userData)) userData = {};

  // 新增的顶层字段直接补齐
  for (const [key, value] of Object.entries(defaultData)) {
    if (!(key in userData)) userData[key] = JSON.parse(JSON.stringify(value));
  }

  let added = 0;
  let result;

  result = mergeArrayItems(defaultData.categorylist, userData.categorylist, keysById);
  userData.categorylist = result.items; added += result.added;

  result = mergeArrayItems(defaultData.platformlist, userData.platformlist, keysByNameOrUrl);
  userData.platformlist = result.items; added += result.added;

  result = mergeArrayItems(defaultData.list, userData.list, keysByNameOrUrl);
  userData.list = result.items; added += result.added;

  if (added > 0) {
    try {
      const backupDir = path.join(app.getPath('userData'), 'vlist-backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(backupDir, `vlist-premerge-${stamp}.json`), fs.readFileSync(userVlistPath));
    } catch (error) {
      console.warn('[main] 合并前备份失败:', error.message);
    }
    fs.writeFileSync(userVlistPath, JSON.stringify(userData, null, 2), 'utf-8');
    console.log(`[main] 已合并新版默认配置，新增 ${added} 项，用户原有修改已保留`);
  } else {
    console.log('[main] 默认配置无新增项，保留用户配置');
  }

  fs.writeFileSync(vlistSignaturePath, JSON.stringify({
    signature,
    appliedAt: new Date().toISOString(),
  }, null, 2), 'utf-8');
}

// 读取 vlist.json 文件
function readVlistData() {
  ensureUserVlistExists();
  const filePath = getPreferredVlistPath();
  if (!filePath) return null;

  try {
    console.log('[main] 读取 vlist.json:', filePath);
    const data = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(data);
  } catch (error) {
    console.error('Failed to read vlist.json:', error);
  }
  return null;
}

let vlistData = null;
let vlistJsonContent = '';

// 初始化读取：先合并新版默认配置中的新增项，再加载用户配置
try {
  ensureUserVlistExists();
  if (fs.existsSync(defaultVlistPath)) {
    const defaultContent = fs.readFileSync(defaultVlistPath, 'utf-8');
    repairMalformedVlistUrls(defaultContent);
    applyDefaultVlistAdditions(defaultContent);
  }
  const filePath = getPreferredVlistPath();
  if (filePath) {
    vlistJsonContent = fs.readFileSync(filePath, 'utf-8');
    vlistData = JSON.parse(vlistJsonContent);
  } else {
    // 默认空结构
    vlistData = { list: [], platformlist: [] };
    vlistJsonContent = JSON.stringify(vlistData, null, 2);
  }
} catch (error) {
  console.error('Failed to init vlist.json content:', error);
  vlistJsonContent = JSON.stringify({ list: [], platformlist: [] }, null, 2);
  vlistData = { list: [], platformlist: [] };
}

function createWindow() {
  console.log('createWindow');
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      webviewTag: true,
      autoplayPolicy: 'no-user-gesture-required', // 允许自动播放
      webSecurity: false, // 禁用web安全策略
      nodeIntegration: true, // 启用Node集成
      contextIsolation: false // 禁用上下文隔离
    }
  });

  mainWindow.loadFile('index.html');

  // 全屏时通知渲染进程隐藏底部状态条
  const notifyFullscreen = (isFull) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('app:fullscreen-changed', isFull);
  };
  mainWindow.on('enter-full-screen', () => notifyFullscreen(true));
  mainWindow.on('leave-full-screen', () => notifyFullscreen(false));
  if (mainWindow.isFullScreen()) notifyFullscreen(true);

  mainWindow.on('close', function (event) {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

// 双击底部状态条时切换主窗口全屏
ipcMain.on('window:toggle-fullscreen', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setFullScreen(!mainWindow.isFullScreen());
});

function createTray() {
  tray = new Tray(path.join(__dirname, 'images/iconStatus@2x.png')); // 设置任务栏图标

  // 创建任务栏菜单（移除自动拼接相关逻辑）
  const contextMenu = Menu.buildFromTemplate([
    {
      label: '打开当前页面开发者工具',
      click: openActiveDevTools
    },
    {
      label: '在浏览器中打开当前页',
      click: openActiveInBrowser
    },
    { type: 'separator' },
    {
      label: '退出',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);

  tray.setToolTip('VipVideo'); // 设置鼠标悬停提示
  tray.setContextMenu(contextMenu); // 设置右键菜单

  // 点击任务栏图标时显示窗口并置顶
  tray.on('click', () => {
    console.log('tray click');
    if (mainWindow && !mainWindow.isDestroyed()) {
      const { width, height } = mainWindow.getBounds(); // 获取窗口宽高
      const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize; // 获取屏幕工作区大小

      // 计算窗口居中位置
      const x = Math.round((screenWidth - width) / 2);
      const y = Math.round((screenHeight - height) / 2);

      mainWindow.setBounds({ x, y, width, height }); // 设置窗口位置
      mainWindow.setAlwaysOnTop(true); // 设置窗口置顶
      mainWindow.show(); // 显示窗口
      mainWindow.focus(); // 确保窗口获得焦点
      mainWindow.setAlwaysOnTop(false); // 取消置顶（可选，根据需求）
    } else {
      createWindow();
    }
  });

  // 防止 macOS 弹出“音乐播放样式”
  tray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(true);
      mainWindow.show();
      mainWindow.focus();
      mainWindow.setAlwaysOnTop(false);
    } else {
      createWindow();
    }
  });

  // macOS 特定行为：确保点击图标时不会触发默认的“Now Playing”界面
  if (process.platform === 'darwin') {
    tray.on('right-click', () => {
      tray.popUpContextMenu(contextMenu); // 显示右键菜单
    });
  }
}

// 监听渲染进程发来的 create-new-window 消息
ipcMain.on('create-new-window', (event, newPageUrl, canShowVip) => {
  console.log('[main] Creating new window for URL (IPC):', newPageUrl, 'canShowVip:', canShowVip);
  if (!shouldHandlePopup(newPageUrl)) {
    console.log('[main] 弹窗已由 webContents 路径处理，跳过重复创建');
    return;
  }

  // 使用 vipWindow.js 中的 openVipWindow 函数创建新窗口
  // 这样可以确保返回按钮和其他 VIP 功能在新窗口中也能正常工作
  const vlistArray = vlistData ? vlistData.list : [];
  // 以弹窗 URL 是否属于 canvip=1 平台为准，避免 renderer 传来的状态过期
  const showVip = vlistData && vlistData.platformlist
    ? isVipPlatformUrl(newPageUrl)
    : (canShowVip !== undefined ? canShowVip : true);
  const newWindow = openVipWindow(newPageUrl, vlistArray, { width: 1200, height: 800 }, showVip);

  // 可选：监听新窗口关闭事件
  newWindow.on('closed', () => {
    console.log('New window closed');
  });
});

// 确保loadHistory()函数在应用启动时被调用
function initializeApp() {
  console.log('[main] 初始化应用...');
  loadHistory();

  app.on('applicationSupportsSecureRestorableState', () => true); // 启用安全的可恢复状态
  createWindow();
  createTray(); // 创建任务栏图标

  // 为网易云音乐等域名补齐必要请求头（Referer/Origin），避免播放接口校验失败
  try {
    const s = session.fromPartition('persist:netease');
    const preflightHeadersMap = new Map();

    // 统一浏览器身份：真实完整 Chrome 版本 + 客户端提示，避免站点判定版本过低
    applyBrowserIdentity(s);

    const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36';
    s.webRequest.onBeforeSendHeaders((details, callback) => {
      const url = details.url || '';
      const headers = details.requestHeaders || {};
      const needs163 = /https?:\/\/([^\/]*\.)?music\.163\.com\//i.test(url) || /https?:\/\/([^\/]*\.)?126\.net\//i.test(url);
      if (needs163 && details.method === 'OPTIONS') {
        const acrh = headers['Access-Control-Request-Headers'] || headers['access-control-request-headers'];
        const key = url.split('?')[0];
        if (acrh && key) preflightHeadersMap.set(key, String(acrh));
      }
      if (needs163) {
        headers['Referer'] = 'https://music.163.com/';
        headers['Origin'] = 'https://music.163.com';
        headers['swimlane'] = '51453-ckqqw'
        // 伪装为 Safari，贴近 macOS Safari 行为
        headers['User-Agent'] = SAFARI_UA;
        // 一些资源需要 Range 支持，保持原有 Range
      }
      callback({ requestHeaders: headers });
    });

    // 放宽部分跨域头，减少媒体请求受限（谨慎，仅针对网易云相关域名）
    s.webRequest.onHeadersReceived((details, callback) => {
      const url = details.url || '';
      if (/https?:\/\/([^\/]*\.)?music\.163\.com\//i.test(url) || /https?:\/\/([^\/]*\.)?126\.net\//i.test(url)) {
        const responseHeaders = details.responseHeaders || {};
        // 不能使用 *，需要与请求的 Origin 一致，这里固定为网易云主站
        responseHeaders['access-control-allow-origin'] = ['https://music.163.com'];
        responseHeaders['access-control-allow-credentials'] = ['true'];
        // 动态镜像客户端声明的预检请求头
        const key = url.split('?')[0];
        const requestedHeaders = preflightHeadersMap.get(key);
        if (requestedHeaders) {
          responseHeaders['access-control-allow-headers'] = [requestedHeaders];
          preflightHeadersMap.delete(key);
        } else {
          responseHeaders['access-control-allow-headers'] = [
            'nm-gcore-status, content-type, x-requested-with, authorization, origin, accept, referer, user-agent, cookie, sec-fetch-mode, sec-fetch-site, sec-fetch-dest'
          ];
        }
        responseHeaders['access-control-allow-methods'] = ['GET,POST,OPTIONS,HEAD'];
        // 添加 Vary 头避免缓存问题
        const vary = responseHeaders['vary'] || responseHeaders['Vary'] || [];
        const varySet = new Set((Array.isArray(vary) ? vary : [vary]).flatMap(v => String(v || '').split(',').map(s => s.trim()).filter(Boolean)));
        ['Origin', 'Access-Control-Request-Headers', 'Access-Control-Request-Method'].forEach(h => varySet.add(h));
        responseHeaders['Vary'] = [Array.from(varySet).join(', ')];
        return callback({ responseHeaders });
      }
      callback({ responseHeaders: details.responseHeaders });
    });
  } catch (e) {
    console.warn('[main] set 163 headers failed:', e);
  }

  // 自动允许网易云相关权限（autoplay / EME），避免点击播放被拦截
  try {
    const s = session.defaultSession;
    s.setPermissionRequestHandler((wc, permission, callback, details) => {
      const url = (details && details.requestingUrl) || (wc && wc.getURL && wc.getURL()) || '';
      const is163 = /https?:\/\/([^\/]*\.)?music\.163\.com\//i.test(url) || /https?:\/\/([^\/]*\.)?126\.net\//i.test(url);
      if (is163 && (permission === 'autoplay' || permission === 'mediaKeySystem')) {
        return callback(true);
      }
      // 默认行为
      callback(false);
    });
  } catch (e) {
    console.warn('[main] setPermissionRequestHandler failed:', e);
  }

  // 在 webContents 层统一拦截 webview 弹窗，确保都会走 openVipWindow 注入 VIP 入口
  app.on('web-contents-created', (event, contents) => {
    try {
      if (!contents.getType || contents.getType() !== 'webview') return;
      contents.setWindowOpenHandler(({ url }) => {
        console.log('[main] webview popup (webContents):', url);
        if (/^https?:\/\//i.test(url || '') && shouldHandlePopup(url)) {
          const list = vlistData ? vlistData.list : [];
          openVipWindow(url, list, { width: 1200, height: 800 }, isVipPlatformUrl(url));
        }
        return { action: 'deny' };
      });
    } catch (e) {
      console.warn('[main] web-contents-created hook error:', e);
    }
  });
}

// 合并app.whenReady()调用，确保只执行一次
app.whenReady().then(() => {
  buildApplicationMenu();
  initializeApp();
});

// 主窗口 webview 每次导航后上报当前地址
ipcMain.on('active-url-changed', (event, url) => {
  try { if (typeof url === 'string') activePageUrl = url; } catch (_) { }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  } else {
    mainWindow.show();
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
});

// 保存历史记录
ipcMain.on('save-history', (event, data) => {
  const payload = (data && typeof data === 'object') ? data : { url: data };
  const str = (v) => (typeof v === 'string' ? v : '');
  const now = Date.now();
  const url = str(payload.url || payload.finalUrl || payload.requestedUrl);
  if (!url) return;

  // 导航事件只补全刚写入的记录，避免同一 URL 产生一堆只有主域名的重复项
  if (payload.update && payload.requestedUrl) {
    const idx = historyData.findIndex((h) => h.requestedUrl === payload.requestedUrl && now - h.timestamp < 60000);
    if (idx !== -1) {
      const old = historyData[idx];
      historyData[idx] = Object.assign({}, old, {
        finalUrl: str(payload.finalUrl) || old.finalUrl || old.url,
        title: str(payload.title) || old.title,
        line: str(payload.line) || old.line || '',
        sourceUrl: str(payload.sourceUrl) || old.sourceUrl || '',
        updatedAt: now
      });
      saveHistory();
      return;
    }
  }

  historyData.unshift({
    url,
    title: str(payload.title) || '未知页面',
    requestedUrl: str(payload.requestedUrl) || url,
    finalUrl: str(payload.finalUrl),
    sourceUrl: str(payload.sourceUrl),
    line: str(payload.line),
    kind: str(payload.kind),
    timestamp: now
  });
  if (historyData.length > 100) {
    historyData = historyData.slice(0, 100);
  }
  saveHistory();
});

// 获取历史记录
ipcMain.on('get-history', (event) => {
  try {
    console.log('[main] 获取历史记录请求，数据条数:', historyData.length);
    // 返回历史记录，使用history-data通道与renderer.js保持一致
    event.sender.send('history-data', historyData);
  } catch (error) {
    console.error('[main] 获取历史记录失败:', error);
    // 如果出错，发送错误事件给渲染进程
    event.sender.send('history-error', error.message);
  }
});

// 清空历史记录
ipcMain.on('clear-history', (event) => {
  // 清空历史记录
  try {
    historyData = [];
    saveHistory();
    event.sender.send('history-cleared');
  } catch (error) {
    console.error('Failed to clear history:', error);
    event.sender.send('history-clear-error', error.message);
  }
});

// 为历史记录页面提供访问历史数据的能力
// 历史数据加载已在initializeApp函数中处理

// 处理从历史记录页面加载URL的请求
ipcMain.on('load-url', (event, data) => {
  const { url, title } = data;
  if (mainWindow) {
    // 通过IPC通知主窗口加载URL
    mainWindow.webContents.send('load-url-from-history', { url, title });
  }
});

// 打开历史记录页面
ipcMain.on('open-history-window', () => {
  console.log('[main] 打开历史记录页面');
  const historyWindow = new BrowserWindow({
    width: 800,
    height: 600,
    title: '操作记录',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webSecurity: false
    }
  });

  // 加载history.html文件
  const historyFilePath = path.join(__dirname, './history.html');
  console.log('[main] 历史记录文件路径:', historyFilePath);
  historyWindow.loadFile(historyFilePath);

  // 监听窗口关闭事件
  historyWindow.on('closed', () => {
    console.log('[main] 历史记录窗口已关闭');
  });
});

// 获取 vlist.json 内容
ipcMain.on('get-vlist-content', (event) => {
  event.sender.send('vlist-content', vlistJsonContent);
});

// 获取 vlist 数据对象
ipcMain.on('get-vlist-data', (event) => {
  // 确保vlistData是最新的
  const currentVlistData = readVlistData();
  event.sender.send('vlist-data', currentVlistData);
});

// 获取默认/原始的 vlist.json 内容 (用于重置)
ipcMain.on('get-default-vlist-content', (event) => {
  try {
    if (fs.existsSync(defaultVlistPath)) {
      const content = fs.readFileSync(defaultVlistPath, 'utf-8');
      event.sender.send('default-vlist-content', content);
    } else {
      event.sender.send('default-vlist-content', JSON.stringify({ list: [], platformlist: [] }, null, 2));
    }
  } catch (error) {
    console.error('Failed to read default vlist.json:', error);
    event.sender.send('vlist-save-error', '无法读取默认配置: ' + error.message);
  }
});

// 用系统默认浏览器打开指定地址（VIP 浮层的 🌐 按钮）
ipcMain.on('open-external', (_event, url) => {
  try {
    if (typeof url === 'string' && /^https?:/i.test(url)) shell.openExternal(url);
  } catch (e) {
    console.warn('[main] openExternal failed:', e);
  }
});

// 保存 vlist.json 内容到用户数据目录（可写目录）
ipcMain.on('save-vlist-content', (event, content) => {
  try {
    // 验证 JSON 格式
    const parsed = JSON.parse(content);

    // 确保用户数据目录存在
    const userDataDir = app.getPath('userData');
    if (!fs.existsSync(userDataDir)) {
      fs.mkdirSync(userDataDir, { recursive: true });
    }

    // 留痕：覆盖前备份旧配置，并记录本次修改
    try {
      const backupDir = path.join(userDataDir, 'vlist-backups');
      if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
      if (fs.existsSync(userVlistPath)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.writeFileSync(path.join(backupDir, `vlist-${stamp}.json`), fs.readFileSync(userVlistPath));
        const backups = fs.readdirSync(backupDir).filter((f) => f.endsWith('.json')).sort();
        while (backups.length > 10) fs.unlinkSync(path.join(backupDir, backups.shift()));
      }
      const logPath = path.join(userDataDir, 'vlist-edit-log.json');
      let log = [];
      try {
        const saved = JSON.parse(fs.readFileSync(logPath, 'utf-8'));
        if (Array.isArray(saved)) log = saved;
      } catch (_) { /* 首次写入或文件损坏时重建 */ }
      log.push({ time: new Date().toISOString(), lines: Array.isArray(parsed.list) ? parsed.list.length : 0 });
      fs.writeFileSync(logPath, JSON.stringify(log.slice(-50), null, 2), 'utf-8');
    } catch (backupError) {
      console.warn('[main] 备份配置失败，继续保存:', backupError.message);
    }

    // 保存到用户数据目录
    console.log('[main] 保存配置到用户数据目录:', userVlistPath);
    fs.writeFileSync(userVlistPath, content, 'utf-8');

    // 更新内存中的数据
    vlistData = parsed;
    vlistJsonContent = content;

    event.sender.send('vlist-save-success');
  } catch (error) {
    console.error('Failed to save vlist.json:', error);
    event.sender.send('vlist-save-error', error.message);
  }
});
