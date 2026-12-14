/*
 * vip-inject.js — 注入到内容视图（第三方站点）的用户脚本
 *
 * 合并了原 Electron 项目中三份脚本的职责：
 *   - vipUI.js          VIP 浮层 UI（返回按钮 / 解析线路 / 浏览器打开）
 *   - child_preload.js  爱奇艺 userAgentData 伪装 + __VIP_CHILD__ 桥
 *   - webview-preload.js 多线路卡片增强 + top.player 桩
 *
 * 原生宿主在导航前注入本文件，并通过 window.__VIP_CONFIG__ 提供配置：
 *   window.__VIP_CONFIG__ = {
 *     list: [...],        // vlist.list 解析线路
 *     canShowVip: true,   // 是否显示 VIP 浮层
 *     platform: 'macOS',  // 平台标识
 *     chromeMajor: '153', // UA 主版本
 *     chromeVersion: '153.0.0.0'
 *   }
 *
 * 宿主需实现 window.__VIP_CHILD__ = { openExternal(url) }。
 */
(function () {
  'use strict';

  var cfg = window.__VIP_CONFIG__ || {};
  var list = Array.isArray(cfg.list) ? cfg.list : [];
  var canShowVip = cfg.canShowVip !== false;

  // ---------------------------------------------------------------------------
  // 0. 解除媒体静音（快手/红果等短视频无声问题的修复）
  //    旧实现只在 dom-ready 时枚举一次 video/audio 设 muted=false；短视频 feed 的
  //    播放器是滚动后动态创建的，那一刻往往还没有元素，之后新增的也不会再处理。
  //    关键点：muted 的 IDL 属性（el.muted）不映射到 HTML 属性，MutationObserver 的
  //    attributeFilter:['muted'] 捕获不到 el.muted=true，因此必须拦截 setter。
  //    方案：
  //      - 包装 HTMLMediaElement.prototype.muted 的 setter，宽限期内把站点写入的
  //        true 拦截为 false（站点播放回调里设静音是短视频最常见做法）；
  //      - MutationObserver 监听节点插入，覆盖滚动后动态创建的播放器；
  //      - 宽限期（元素首次出现后 3s）过后不再干预，尊重用户主动点静音；
  //      - 所有状态挂到 window 上，脚本若被重复执行也不会出现 observer/状态错配。
  //    用原始 setter 写回并设置重入标志，避免自身写回再次触发拦截。
  //    注：自动播放本身由原生放行——macOS 的 mediaTypesRequiringUserActionForPlayback=[]
  //    和 Windows 的 --autoplay-policy=no-user-gesture-required，二者缺一不可。
  // ---------------------------------------------------------------------------
  try {
    if (!window.__VV_AUDIO_UNMUTE__) {
      window.__VV_AUDIO_UNMUTE__ = {
        graceMs: 3000,
        graceUntil: (typeof WeakMap === 'function') ? new WeakMap() : null,
        // per-element 写回集合：避免全局布尔标志误放行其它元素的 muted=true
        writing: (typeof WeakSet === 'function') ? new WeakSet() : null,
        hooked: false,
        observerInstalled: false
      };
    }
    var vvAudio = window.__VV_AUDIO_UNMUTE__;

    // 辅助函数也挂到 window 状态对象上：脚本被重复执行时不会出现"状态在 window、
    // 函数在局部"的错配，保证完全幂等。
    if (!vvAudio.vvMark) {
      vvAudio.vvMark = function (node) {
        if (!node || node.nodeType !== 1 || !vvAudio.graceUntil) return;
        if (!vvAudio.graceUntil.has(node)) {
          vvAudio.graceUntil.set(node, Date.now() + vvAudio.graceMs);
        }
      };
      vvAudio.vvInGrace = function (node) {
        if (!vvAudio.graceUntil) return false;
        var until = vvAudio.graceUntil.get(node);
        return until !== undefined && Date.now() < until;
      };
      vvAudio.vvUnmuteAll = function (root) {
        var target = (root && root.querySelectorAll) ? root : document;
        var nodes = target.querySelectorAll('video,audio');
        for (var i = 0; i < nodes.length; i++) {
          vvAudio.vvMark(nodes[i]);
          if (nodes[i].muted) nodes[i].muted = false;
        }
        if (root && root.tagName && /^(VIDEO|AUDIO)$/i.test(root.tagName)) {
          vvAudio.vvMark(root);
          if (root.muted) root.muted = false;
        }
      };
    }

    if (!vvAudio.hooked && typeof HTMLMediaElement !== 'undefined') {
      var proto = HTMLMediaElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, 'muted');
      if (desc && typeof desc.get === 'function' && typeof desc.set === 'function') {
        var originalGet = desc.get;
        var originalSet = desc.set;
        Object.defineProperty(proto, 'muted', {
          configurable: desc.configurable,
          enumerable: desc.enumerable,
          get: function () { return originalGet.call(this); },
          set: function (value) {
            // 我们自己的写回直接走原始 setter，避免重入；per-element 判定
            if (vvAudio.writing && vvAudio.writing.has(this)) { originalSet.call(this, value); return; }
            // 用 truthy 判定（Web IDL 会对 muted 做 ToBoolean，1/'true' 等都会置静音）
            if (value && vvAudio.vvInGrace(this)) {
              if (vvAudio.writing) vvAudio.writing.add(this);
              try { originalSet.call(this, false); }
              finally { if (vvAudio.writing) vvAudio.writing.delete(this); }
              return;
            }
            originalSet.call(this, value);
          }
        });
        // 仅在 defineProperty 成功后置位：拿不到 accessor 对时不封死降级/重试路径
        vvAudio.hooked = true;
      }
    }

    vvAudio.vvUnmuteAll(document);

    if (!vvAudio.observerInstalled) {
      var observer = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var added = records[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            if (added[j].nodeType === 1) vvAudio.vvUnmuteAll(added[j]);
          }
        }
      });
      observer.observe(document.documentElement || document, { childList: true, subtree: true });
      vvAudio.observerInstalled = true;
    }
  } catch (e) {
    console.warn('[vip-inject] audio unmute hook failed:', e.message);
  }

  // ---------------------------------------------------------------------------
  // 1. 爱奇艺 userAgentData 伪装
  // ---------------------------------------------------------------------------
  try {
    if (/iqiyi\.com$/i.test((location && location.hostname) || '')) {
      var major = String(cfg.chromeMajor || '153');
      var full = String(cfg.chromeVersion || major + '.0.0.0');
      var brands = [
        { brand: 'Google Chrome', version: major },
        { brand: 'Chromium', version: major },
        { brand: 'Not_A Brand', version: '24' }
      ];
      var fullVersionList = [
        { brand: 'Google Chrome', version: full },
        { brand: 'Chromium', version: full },
        { brand: 'Not_A Brand', version: '24.0.0.0' }
      ];
      Object.defineProperty(navigator, 'userAgentData', {
        configurable: true,
        get: function () {
          return {
            brands: brands,
            mobile: false,
            platform: cfg.platform || 'macOS',
            getHighEntropyValues: function () {
              return Promise.resolve({
                brands: brands, mobile: false, platform: cfg.platform || 'macOS',
                platformVersion: '15.6.0', architecture: 'arm', bitness: '64',
                model: '', uaFullVersion: full, fullVersionList: fullVersionList
              });
            },
            toJSON: function () {
              return { brands: brands, mobile: false, platform: cfg.platform || 'macOS' };
            }
          };
        }
      });
    }
  } catch (e) {
    console.warn('[vip-inject] userAgentData override failed:', e.message);
  }

  // ---------------------------------------------------------------------------
  // 1b. macOS 自定义 scheme 代理：仅把网易云的绝对 URL 改写成 viphttp，
  //     让 XHR/fetch 请求也走 WKURLSchemeHandler 补齐 Referer/Origin/swimlane。
  //     爱奇艺不走代理（改 origin 会触发"网络异常"），靠 UA + userAgentData 伪装。
  //     Windows 版 WebView2 用 WebResourceRequested 原生拦截，无需改写。
  // ---------------------------------------------------------------------------
  if ((cfg.platform || '') === 'macOS') {
    try {
      function toVipScheme(u) {
        if (typeof u !== 'string') return u;
        var m = /^(https?):\/\/([^\/]+)(\/.*)?$/i.exec(u);
        if (!m) return u;
        var scheme = m[1].toLowerCase();
        var hostAndPort = m[2];
        var host = hostAndPort.split(':')[0].toLowerCase();
        var hit = /(^|\.)music\.163\.com$/.test(host) || /(^|\.)126\.net$/.test(host);
        if (!hit || scheme !== 'https') return u;
        return 'viphttp://' + hostAndPort + (m[3] || '/');
      }
      var origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url) {
        if (arguments.length > 1) arguments[1] = toVipScheme(arguments[1]);
        return origOpen.apply(this, arguments);
      };
      if (typeof window.fetch === 'function') {
        var origFetch = window.fetch;
        window.fetch = function (input, init) {
          if (typeof input === 'string') input = toVipScheme(input);
          else if (input && typeof input.url === 'string') {
            try { input = new Request(toVipScheme(input.url), input); } catch (_) {}
          }
          return origFetch.call(this, input, init);
        };
      }
    } catch (e) {
      console.warn('[vip-inject] scheme hook failed:', e.message);
    }
  }

  // ---------------------------------------------------------------------------
  // 2. top.player 桩 + 多线路卡片增强（webview-preload.js 行为）
  // ---------------------------------------------------------------------------
  function defineSafeTopPlayer() {
    try {
      var t = window.top;
      if (!t) return;
      if (!t.player) t.player = {};
      if (typeof t.player.addTo !== 'function') t.player.addTo = function () { return false; };
    } catch (e) { /* cross-origin */ }
  }

  function enhanceLinePicker() {
    try {
      var cards = document.querySelectorAll('.lineObj');
      if (!cards.length || !document.querySelector('.lineObj .tip')) return;
      Array.prototype.forEach.call(cards, function (card) {
        if (card.__vipPickerBar) return;
        var tip = card.querySelector('.tip');
        if (!tip) return;
        if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
        var bar = document.createElement('div');
        bar.className = 'vip-picker-bar';
        bar.textContent = '▶ 用这条线路播放';
        bar.style.cssText = 'position:absolute;left:0;right:0;top:0;height:26px;z-index:9999;' +
          'background:rgba(0,0,0,0.62);color:#fff;font:13px/26px -apple-system,sans-serif;' +
          'text-align:center;cursor:pointer;pointer-events:auto;user-select:none;';
        bar.addEventListener('click', function (e) {
          e.stopPropagation();
          try { tip.click(); } catch (_) { }
          var bars = document.querySelectorAll('.vip-picker-bar');
          Array.prototype.forEach.call(bars, function (b) { b.remove(); });
        });
        card.appendChild(bar);
        card.__vipPickerBar = true;
        card.addEventListener('click', function (e) {
          if (e.target && e.target.closest && e.target.closest('.vip-picker-bar')) return;
          try { tip.click(); } catch (_) { }
        });
      });
    } catch (e) { /* ignore */ }
  }

  var hostName = (location && location.hostname) || '';
  var isHeavyPlayerSite = /(^|\.)iqiyi\.com$/i.test(hostName);
  defineSafeTopPlayer();
  document.addEventListener('DOMContentLoaded', function () {
    defineSafeTopPlayer();
    if (!isHeavyPlayerSite) enhanceLinePicker();
  });
  window.addEventListener('load', function () {
    defineSafeTopPlayer();
    if (!isHeavyPlayerSite) enhanceLinePicker();
  });
  if (!isHeavyPlayerSite) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      defineSafeTopPlayer();
      if (tries <= 20) enhanceLinePicker();
      if (tries > 6 && !document.querySelector('.lineObj')) clearInterval(timer);
      if (tries > 20) clearInterval(timer);
    }, 500);
  }

  // ---------------------------------------------------------------------------
  // 3. VIP 浮层 UI（vipUI.js 核心逻辑）
  // ---------------------------------------------------------------------------
  if (window.__VIP_UI_FULL__) return;
  window.__VIP_UI_FULL__ = true;

  function injectVipUi() {
    try {
      var css = [
        'html{--vv-surface:#fff;--vv-surface-subtle:#f7f8fa;--vv-border:#dfe3e8;--vv-text:#23272e;',
        '--vv-muted:#6b7280;--vv-accent:#1890ff;--vv-accent-hover:#40a9ff;--vv-accent-soft:#e8f3ff;',
        '--vv-danger:#ff4d4f;--vv-radius:8px;--vv-radius-sm:6px;--vv-shadow:0 6px 18px rgba(0,0,0,.18)}',
        '#back-button{position:fixed;top:70px;left:30px;z-index:2147483647;width:44px;height:44px;',
        'border-radius:22px;background:var(--vv-accent);color:var(--vv-surface);border:none;cursor:pointer;',
        'box-shadow:var(--vv-shadow);display:block;text-align:center;line-height:44px;font-size:18px;',
        'font-weight:bold;user-select:none}',
        '#back-button:hover{background:var(--vv-accent-hover)}',
        '#vip-drag-btn{position:fixed;top:70px;right:30px;z-index:2147483647;width:44px;height:44px;',
        'border-radius:22px;background:var(--vv-danger);color:var(--vv-surface);border:none;cursor:pointer;',
        'box-shadow:var(--vv-shadow);display:flex;align-items:center;justify-content:center;font-size:16px;user-select:none}',
        '#vip-drag-btn:hover{background:#cf3a3c}',
        '#vip-popover{position:fixed;top:120px;right:30px;z-index:2147483647;width:160px;max-height:360px;',
        'overflow:auto;background:var(--vv-surface);border:1px solid var(--vv-border);border-radius:var(--vv-radius);',
        'box-shadow:var(--vv-shadow);padding:8px 0;display:none}',
        '.vip-item{padding:6px 10px;cursor:pointer;font-size:12px;width:150px;color:var(--vv-text);',
        'white-space:normal;word-wrap:break-word;overflow:visible;border-bottom:1px solid var(--vv-border)}',
        '.vip-item:hover{background:var(--vv-surface-subtle)}',
        '.vip-tool-row{display:flex;gap:6px;margin:2px 6px 6px}',
        '.vip-ext-btn{padding:6px 8px;text-align:center;font-size:14px;line-height:1.2;color:var(--vv-surface);',
        'background:#13c2c2;border-radius:var(--vv-radius-sm);cursor:pointer}',
        '.vip-ext-btn:hover{background:#36cfc9}'
      ].join('');

      var style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);

      if (!document.getElementById('back-button')) {
        var backButton = document.createElement('button');
        backButton.id = 'back-button';
        backButton.textContent = '←';
        backButton.title = '返回上一页';
        backButton.setAttribute('aria-label', '返回上一页');
        (document.body || document.documentElement).appendChild(backButton);
        backButton.addEventListener('click', function () {
          if (window.history.length > 1) window.history.back();
        });
      }

      if (!canShowVip) return;
      if (document.getElementById('vip-drag-btn')) return;

      var btn = document.createElement('button');
      btn.id = 'vip-drag-btn';
      btn.textContent = 'VIP';
      btn.title = '点击选择解析线路';
      btn.setAttribute('aria-label', '解析线路列表');
      (document.body || document.documentElement).appendChild(btn);

      var pop = document.createElement('div');
      pop.id = 'vip-popover';
      (document.body || document.documentElement).appendChild(pop);

      var prefixes = list.map(function (i) { return i && i.url; }).filter(Boolean);
      function isParser(u) {
        return prefixes.some(function (p) { return typeof p === 'string' && u.indexOf(p) === 0; });
      }
      function extract(u) {
        try {
          var parsed = new URL(u);
          var params = Array.from(parsed.searchParams.values());
          for (var i = 0; i < params.length; i++) {
            var v = params[i] || '';
            try {
              var dec = decodeURIComponent(v);
              if (dec.indexOf('http://') === 0 || dec.indexOf('https://') === 0) return dec;
            } catch (e) { }
            if (v.indexOf('http://') === 0 || v.indexOf('https://') === 0) return v;
          }
          return params.length > 0 ? params[0] : u;
        } catch (e) { return u; }
      }
      function updateOriginal() {
        try {
          var now = location.href || '';
          if (isParser(now)) {
            var orig = extract(now);
            if (orig) window.__VIP_ORIGINAL__ = orig;
          } else {
            window.__VIP_ORIGINAL__ = now;
          }
        } catch (e) { }
      }
      updateOriginal();
      window.addEventListener('hashchange', updateOriginal);
      window.addEventListener('popstate', updateOriginal);
      try {
        var _push = history.pushState;
        history.pushState = function () {
          var r = _push.apply(this, arguments);
          try { updateOriginal(); } catch (e) { }
          return r;
        };
        var _replace = history.replaceState;
        history.replaceState = function () {
          var r2 = _replace.apply(this, arguments);
          try { updateOriginal(); } catch (e) { }
          return r2;
        };
      } catch (e) { }

      function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
          return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
        });
      }
      function displayName(n) {
        return /^原地址/.test(String(n || '')) ? '原地址' : String(n || '');
      }
      function composeParserUrl(parser, baseUrl) {
        if (!parser) return baseUrl;
        if (/[?=&]$/.test(parser)) return '' + parser + baseUrl;
        return '' + parser + (parser.indexOf('?') === -1 ? '?url=' : '&url=') + baseUrl;
      }

      function render() {
        var frag = document.createDocumentFragment();
        var btnRow = document.createElement('div');
        btnRow.className = 'vip-tool-row';
        var extBtn = document.createElement('div');
        extBtn.className = 'vip-ext-btn';
        extBtn.id = 'vip-ext-btn-inside';
        extBtn.textContent = '🌐';
        extBtn.title = '用系统浏览器打开当前页面';
        extBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          var u = location.href || '';
          if (u && window.__VIP_CHILD__ && typeof window.__VIP_CHILD__.openExternal === 'function') {
            window.__VIP_CHILD__.openExternal(u);
          }
        });
        btnRow.appendChild(extBtn);
        frag.appendChild(btnRow);

        var divider = document.createElement('div');
        divider.className = 'vip-item';
        divider.style.cssText = 'padding:0;margin:6px 0;height:1px;background:#eee;cursor:default;';
        frag.appendChild(divider);

        var itemBox = document.createElement('div');
        itemBox.id = 'vip-item-box';
        list.forEach(function (it, idx) {
          var el = document.createElement('div');
          el.className = 'vip-item';
          el.innerHTML = esc(displayName(it && it.name ? it.name : ('解析' + (idx + 1))));
          if (it && it.name) el.title = it.name;
          el.addEventListener('click', function () {
            var now = location.href || '';
            var baseCandidate = window.__VIP_ORIGINAL__ || now;
            var base = isParser(baseCandidate) ? extract(baseCandidate) : baseCandidate;
            location.href = composeParserUrl(it && it.url, base);
            pop.style.display = 'none';
          });
          itemBox.appendChild(el);
        });
        frag.appendChild(itemBox);

        if (!list.length) {
          var empty = document.createElement('div');
          empty.className = 'vip-item';
          empty.style.color = '#999';
          empty.textContent = '暂无线路数据';
          frag.appendChild(empty);
        }
        pop.innerHTML = '';
        pop.appendChild(frag);
      }

      render();

      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var curr = (typeof getComputedStyle === 'function') ? getComputedStyle(pop).display : pop.style.display;
        pop.style.display = (curr === 'none') ? 'block' : 'none';
      });
      document.addEventListener('click', function (e) {
        if (pop.style.display === 'block' && e.target !== pop && e.target !== btn && !pop.contains(e.target)) {
          pop.style.display = 'none';
        }
      });
    } catch (e) {
      console.warn('[vip-inject] VIP UI inject failed:', e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectVipUi);
  } else {
    injectVipUi();
  }
})();
