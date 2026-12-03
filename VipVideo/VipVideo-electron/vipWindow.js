const { BrowserWindow, session } = require('electron');
const path = require('path');
const { buildScript } = require('./vipUI');
const { applyBrowserIdentity } = require('./browserIdentity');

function injectVipUI(child, vlistArray, canShowVip) {
  console.log('[vipWindow] inject VIP UI:', { canShowVip, url: child.webContents.getURL() });
  child.webContents.executeJavaScript(buildScript(vlistArray, canShowVip)).catch((err) => {
    console.error('Failed to inject VIP UI:', err);
  });
  return child;
}

// 限制弹窗数量与同一地址的重复弹出，避免广告页递归开窗口拖爆 CPU/内存
const MAX_CHILD_WINDOWS = 5;
const POPUP_DEBOUNCE_MS = 1500;
let childWindowCount = 0;
const recentPopups = new Map();

function allowPopup(url) {
  if (!/^https?:\/\//i.test(url || '')) return false;
  if (childWindowCount >= MAX_CHILD_WINDOWS) {
    console.warn(`[vipWindow] 弹窗数已达上限 ${MAX_CHILD_WINDOWS}，已拦截: ${url}`);
    return false;
  }
  const now = Date.now();
  if (now - (recentPopups.get(url) || 0) < POPUP_DEBOUNCE_MS) return false;
  recentPopups.set(url, now);
  if (recentPopups.size > 50) {
    for (const [key, time] of recentPopups) {
      if (now - time > POPUP_DEBOUNCE_MS) recentPopups.delete(key);
    }
  }
  return true;
}

function openVipWindow(url, vlistArray, size = { width: 1200, height: 800 }, canShowVip = true) {
  // 统一成数组，后续注入/派生窗口都用它，避免列表丢失
  const list = Array.isArray(vlistArray) ? vlistArray : ((vlistArray && vlistArray.list) || []);
  applyBrowserIdentity(session.fromPartition('persist:vipvideo'));
  const child = new BrowserWindow({
    width: size.width,
    height: size.height,
    webPreferences: {
      webviewTag: true,
      autoplayPolicy: 'no-user-gesture-required', // 允许自动播放
      webSecurity: false, // 禁用web安全策略
      nodeIntegration: true, // 启用Node集成
      contextIsolation: false, // 禁用上下文隔离
      preload: path.join(__dirname, 'child_preload.js'),
      // 启用插件支持（有些加密视频可能需要）
      plugins: true,
      // 启用JavaScript（默认启用，但显式设置）
      javascript: true,
      // 配置会话以支持媒体键系统（EME）
      partition: 'persist:vipvideo',
      // 禁用缓存可能有助于解决某些播放问题
      cache: true
    }
  });
  // 自动允许媒体键系统权限请求
  child.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl = details.requestingUrl || '';
    console.log(`[vipWindow] 权限请求: ${permission} 来自: ${requestingUrl}`);
    // 允许媒体相关权限
    if (permission === 'mediaKeySystem' || permission === 'autoplay' || permission === 'media') {
      return callback(true);
    }
    callback(false);
  });
  child.webContents.setWindowOpenHandler(({ url }) => {
    if (allowPopup(url)) openVipWindow(url, list, size, canShowVip);
    return { action: 'deny' };
  });
  childWindowCount++;
  child.on('closed', () => {
    childWindowCount = Math.max(0, childWindowCount - 1);
  });

  child.loadURL(url);
  // 只注入一次：dom-ready 尽早注入，did-finish-load 兜底（避免与 preload 回退重复建 UI）
  let injected = false;
  const injectOnce = () => {
    if (injected || child.isDestroyed()) return;
    injected = true;
    injectVipUI(child, list, canShowVip);
  };
  child.webContents.on('dom-ready', injectOnce);
  child.webContents.on('did-finish-load', injectOnce);
  return child;
}

module.exports = { openVipWindow };


