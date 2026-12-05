/*
 * bridge.js — 平台无关桥接层
 *
 * 把 Electron 的 ipcRenderer / shell / <webview> 能力映射到原生宿主。
 * 原生宿主在加载本页前注入 window.nativeHost：
 *
 *   window.nativeHost = {
 *     version: '1.1.9',
 *     updateUrl: 'https://...',
 *     call(channel, payload) -> Promise<any>,   // 调用原生方法
 *     on(channel, handler)   -> unsubscribe,    // 订阅原生事件
 *   }
 *
 * 本文件把 nativeHost 包装成与原 Electron API 等价的接口，renderer.js / history.html
 * 通过 window.nativeBridge 获取 ipcRenderer / shell / webview。
 */
(function () {
  'use strict';

  var host = window.nativeHost;
  if (!host) {
    throw new Error('[bridge] window.nativeHost 未注入，请确认原生宿主已正确加载页面');
  }

  // ---------------------------------------------------------------------------
  // 内容视图状态缓存：原生 webview 的 getURL/canGoBack 是异步的，
  // 但 renderer.js 以同步方式调用，这里用事件驱动的状态缓存来兼容。
  // ---------------------------------------------------------------------------
  var state = {
    url: 'about:blank',
    title: '',
    canGoBack: false,
    devToolsOpen: false
  };

  var subscriptions = [];

  function listen(channel, handler) {
    var off = host.on(channel, handler);
    if (off && typeof off === 'function') subscriptions.push(off);
    return off;
  }

  // 同步状态更新：原生层在导航/标题变化时推送这些事件
  listen('webview:did-navigate', function (p) {
    if (p && typeof p.url === 'string') state.url = p.url;
    if (p && typeof p.canGoBack === 'boolean') state.canGoBack = p.canGoBack;
  });
  listen('webview:did-navigate-in-page', function (p) {
    if (p && typeof p.url === 'string') state.url = p.url;
  });
  listen('webview:page-title-updated', function (p) {
    if (p && typeof p.title === 'string') state.title = p.title;
  });
  listen('webview:devtools-state', function (p) {
    if (p && typeof p.open === 'boolean') state.devToolsOpen = p.open;
  });

  // ---------------------------------------------------------------------------
  // webview 代理：实现 renderer.js 使用到的全部 <webview> 子集
  // ---------------------------------------------------------------------------
  var webviewProxy = {
    get src() { return state.url; },
    set src(v) { state.url = v || 'about:blank'; },

    addEventListener: function (event, handler) {
      return listen('webview:' + event, function (payload) {
        // Electron 事件回调第一个参数是 event 对象；这里补齐等价字段
        var ev = payload || {};
        if (typeof ev === 'object' && !('url' in ev) && 'detail' in ev) ev = ev.detail;
        try { handler(ev); } catch (e) { console.error('[bridge] webview event handler error:', event, e); }
      });
    },

    loadURL: function (url) {
      state.url = url;
      state.canGoBack = false;
      return host.call('webview:loadURL', { url: url });
    },
    goBack: function () {
      return host.call('webview:goBack');
    },
    canGoBack: function () {
      return state.canGoBack;
    },
    getURL: function () {
      return state.url;
    },
    getTitle: function () {
      return state.title;
    },
    setAudioMuted: function (muted) {
      return host.call('webview:setAudioMuted', { muted: !!muted });
    },
    insertCSS: function (css) {
      return host.call('webview:insertCSS', { css: css });
    },
    openDevTools: function () {
      state.devToolsOpen = true;
      return host.call('webview:openDevTools');
    },
    closeDevTools: function () {
      state.devToolsOpen = false;
      return host.call('webview:closeDevTools');
    },
    isDevToolsOpened: function () {
      return state.devToolsOpen;
    },
    getWebContents: function () {
      // 原生壳里 DevTools 由宿主直接管理；返回 null 让调用方走 openDevTools 分支
      return null;
    },
    setAttribute: function () { /* 原生层统一配置，保留兼容 */ },
    getAttribute: function () { return null; }
  };

  // ---------------------------------------------------------------------------
  // ipcRenderer 代理：send -> nativeHost.call，on/once -> nativeHost.on
  // 语义与原 Electron 完全一致（send 是 fire-and-forget，响应通过独立 channel 回送）
  // ---------------------------------------------------------------------------
  var ipcRenderer = {
    send: function (channel) {
      var args = Array.prototype.slice.call(arguments, 1);
      try {
        var p = host.call(channel, args.length === 1 ? args[0] : args);
        if (p && typeof p.catch === 'function') {
          p.catch(function (e) { console.warn('[bridge] ipc send failed:', channel, e); });
        }
      } catch (e) {
        console.error('[bridge] ipc send error:', channel, e);
      }
    },
    on: function (channel, listener) {
      return listen(channel, function (payload) {
        try { listener({}, payload); } catch (e) { console.error('[bridge] ipc listener error:', channel, e); }
      });
    },
    once: function (channel, listener) {
      var off = listen(channel, function (payload) {
        if (off && typeof off === 'function') off();
        try { listener({}, payload); } catch (e) { console.error('[bridge] ipc once error:', channel, e); }
      });
      return off;
    },
    removeListener: function () { /* 原生 off 由 listen 返回函数管理 */ }
  };

  var shell = {
    openExternal: function (url) {
      return host.call('open-external', { url: url });
    }
  };

  window.nativeBridge = {
    ipcRenderer: ipcRenderer,
    shell: shell,
    webview: webviewProxy,
    version: host.version || '1.0.0',
    updateUrl: host.updateUrl || '',

    // VIP 子窗口注入：让 renderer 把配置交给原生层，由原生层生成并注入脚本
    injectVipIntoChild: function (vlist, canShowVip) {
      return host.call('vip:inject', { vlist: vlist, canShowVip: !!canShowVip });
    },

    // 供测试/调试查看当前缓存状态
    _state: state
  };
})();
