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
    // 本脚本以 forMainFrameOnly:false 注入，iframe 里也会执行。
    // 返回按钮/VIP 浮层只在主 frame 创建，否则 iframe 内的 position:fixed 按钮
    // 会按 iframe 视口定位，显示成第二个"返回按钮"。
    // 音频解禁等逻辑在 iframe 里仍需运行，故只在这里拦截 UI 注入。
    if (window !== window.top) return;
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
      if (/(^|\.)kuaikaw\.cn$/i.test(location.hostname || '')) {
        css += 'a[class*=\"NavBar_backBox\"]{display:none!important}';
      }

      var style = document.createElement('style');
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);

      if (canShowVip && !document.getElementById('back-button')) {
        var backButton = document.createElement('button');
        backButton.id = 'back-button';
        backButton.textContent = '←';
        backButton.title = '返回上一页';
        backButton.setAttribute('aria-label', '返回上一页');
        (document.body || document.documentElement).appendChild(backButton);
        function updateBackButton() {
          backButton.style.display = window.history.length > 1 ? 'block' : 'none';
        }
        backButton.addEventListener('click', function () {
          if (window.history.length > 1) window.history.back();
        });
        window.addEventListener('pageshow', updateBackButton);
        window.addEventListener('popstate', updateBackButton);
        window.addEventListener('hashchange', updateBackButton);
        updateBackButton();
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

  // ---------------------------------------------------------------------------
  // 4. 看不了就换站：检测"下载 App 才能看全集"这类弹框，弹出换站搜索选择框
  //    红果短剧看到第 6 集就弹二维码要求装 App，这里用剧名去几个第三方站点搜索。
  //    - 检测：以红果弹框专属的二维码图片 URL 为触发特征（bytegecko.com/.../pc_code_*.png），
  //      而不是泛化的"下载 App"文案——红果首页本身就有下载引导，纯文案会一打开就误触。
  //    - 剧名：优先从页面标题取，去掉"第X集/短剧/在线播放"等后缀；取不到让用户填；
  //    - 跳转：直接 location.href 到各站搜索页（当前 WebView 换页，原生无需改动）。
  // ---------------------------------------------------------------------------
  (function installSwitchSiteOnPaywall() {
    // 换站弹框同样只在主 frame 注入，避免 iframe 里重复挂载
    if (window !== window.top) return;
    if (!/(^|\.)hongguoduanju\.com$/i.test(location.hostname || '')) return;
    if (window.__VV_SWITCH_SITE__) return;
    window.__VV_SWITCH_SITE__ = true;

    // 用户给的换站搜索模板：{kw} 会替换为 encodeURIComponent 后的关键词
    var SITES = [
      { name: '看点影视', url: 'https://www.kandianying.tv/?s={kw}' },
      { name: '短剧粉', url: 'https://www.djfen.cc/search/--/?wd={kw}' },
      { name: 'FlexTV', url: 'https://www.flextv.cc/sc/search?searchValue={kw}' }
    ];

    // 触发特征：红果"扫码下载 App"弹框里的二维码图片 URL。
    // 抓包样本：https://lf-dy-sourcecdn-tos.bytegecko.com/obj/ugflow-resource/.../pc_code_*.png
    // 用 bytegecko.com + pc_code 同时命中，既精确又能容忍文件名里的哈希/版本变化。
    var QR_HOST = 'bytegecko.com';
    var QR_NAME = 'pc_code';

    function isPaywallQrUrl(u) {
      if (!u) return false;
      var s = String(u);
      return s.indexOf(QR_HOST) !== -1 && s.indexOf(QR_NAME) !== -1;
    }

    function detectPaywall() {
      var images = document.querySelectorAll('img');
      for (var i = 0; i < images.length; i++) {
        var el = images[i];
        var src = el.currentSrc || el.src || el.getAttribute('src') || '';
        if (isPaywallQrUrl(src)) return el;
      }
      // 兜底：二维码可能是 CSS background-image
      var blocks = document.querySelectorAll('[style*="background"],[class*="qr"],[class*="code"]');
      for (var j = 0; j < blocks.length; j++) {
        var bg = blocks[j].style && blocks[j].style.backgroundImage;
        if (bg && isPaywallQrUrl(bg)) return blocks[j];
      }
      return null;
    }

    // 从标题/URL 里提取剧名，清洗掉集数、站点名、在线播放等噪音
    var KW_NOISE = /(在线播放|免费观看|免费在线|全集|完整版|高清|短剧|在线观看|高清完整版)$/;
    function cleanKeyword(s) {
      var v = String(s || '').trim();
      // 连续剥离尾部噪音，如"逍遥全集免费观看" -> "逍遥"
      for (var i = 0; i < 4; i++) {
        var next = v.replace(KW_NOISE, '').trim();
        if (next === v) break;
        v = next;
      }
      return v.slice(0, 20);
    }
    function guessKeyword() {
      var title = document.title || '';
      var url = '';
      try { url = decodeURIComponent(location.href); } catch (e) { url = location.href; }

      var sources = [title, url];
      for (var i = 0; i < sources.length; i++) {
        var s = sources[i] || '';
        // "逍遥 第6集 ..." / "逍遥-第6集" / "逍遥第06集"
        var m = s.match(/([\u4e00-\u9fa5A-Za-z0-9]{2,20}?)\s*[-_\s]?第\s*\d+\s*集/);
        if (m && m[1]) return cleanKeyword(m[1]);
      }
      // URL 查询参数里常见的剧名字段
      var m2 = url.match(/[?&](?:name|title|wd|keyword|q|searchValue)=([^&#]{2,40})/i);
      if (m2 && m2[1]) return cleanKeyword(m2[1]);
      // 兜底：标题按常见分隔符切第一段
      return cleanKeyword(title.split(/[-_|｜·—\s]/)[0]);
    }

    var shown = false;

    function showDialog() {
      if (shown || document.getElementById('vv-switch-site')) return;
      shown = true;

      var css = document.createElement('style');
      css.textContent = [
        '#vv-switch-site{position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.55);',
        'display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}',
        '#vv-switch-site .card{width:min(420px,calc(100vw - 40px));background:#fff;color:#23272e;border-radius:12px;',
        'box-shadow:0 12px 40px rgba(0,0,0,.3);padding:20px;box-sizing:border-box}',
        '#vv-switch-site h3{margin:0 0 6px;font-size:17px;font-weight:600}',
        '#vv-switch-site p{margin:0 0 14px;font-size:13px;color:#6b7280;line-height:1.6}',
        '#vv-switch-site input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #dfe3e8;border-radius:6px;',
        'font-size:14px;margin-bottom:14px;outline:none}',
        '#vv-switch-site input:focus{border-color:#1890ff}',
        '#vv-switch-site .sites{display:flex;flex-direction:column;gap:8px}',
        '#vv-switch-site .site-btn{display:flex;align-items:center;justify-content:space-between;padding:11px 12px;',
        'border:1px solid #dfe3e8;border-radius:8px;background:#fff;color:#23272e;font-size:14px;cursor:pointer;',
        'transition:background-color .15s,border-color .15s}',
        '#vv-switch-site .site-btn:hover{background:#f7f8fa;border-color:#1890ff}',
        '#vv-switch-site .site-btn span{color:#9ca3af;font-size:12px}',
        '#vv-switch-site .footer{margin-top:14px;text-align:right}',
        '#vv-switch-site .close-btn{border:none;background:none;color:#6b7280;font-size:13px;cursor:pointer;padding:6px 10px}',
        '#vv-switch-site .close-btn:hover{color:#23272e}'
      ].join('');
      document.head.appendChild(css);

      var overlay = document.createElement('div');
      overlay.id = 'vv-switch-site';
      var kw = guessKeyword();
      var sitesHtml = SITES.map(function (s, i) {
        return '<button class="site-btn" data-i="' + i + '">' + s.name + '<span>打开搜索 ›</span></button>';
      }).join('');
      overlay.innerHTML =
        '<div class="card">' +
          '<h3>当前站点需要下载 App</h3>' +
          '<p>换个第三方站点继续看，关键词可修改：</p>' +
          '<input id="vv-switch-kw" type="text" placeholder="输入剧名" />' +
          '<div class="sites">' + sitesHtml + '</div>' +
          '<div class="footer"><button class="close-btn" id="vv-switch-close">留在当前页</button></div>' +
        '</div>';
      // 剧名来自第三方页面标题，用属性赋值而非 innerHTML 拼接，避免注入
      var kwInput = document.getElementById('vv-switch-kw');
      if (kwInput) kwInput.value = kw;
      (document.body || document.documentElement).appendChild(overlay);

      function close() {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
        if (css.parentNode) css.parentNode.removeChild(css);
        shown = false;
      }

      function go(i) {
        var keyword = (document.getElementById('vv-switch-kw').value || '').trim();
        if (!keyword) {
          document.getElementById('vv-switch-kw').focus();
          return;
        }
        var site = SITES[i];
        if (!site) return;
        location.href = site.url.replace('{kw}', encodeURIComponent(keyword));
      }

      overlay.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('.site-btn') : null;
        if (btn) { e.stopPropagation(); go(parseInt(btn.getAttribute('data-i'), 10)); return; }
        if (e.target.id === 'vv-switch-close') { e.stopPropagation(); close(); return; }
        if (e.target === overlay) close();
      });
    }

    var pollTimer = null;
    var pollCount = 0;
    function poll() {
      pollCount++;
      if (!shown && detectPaywall()) showDialog();
      if (shown || pollCount >= 150) clearInterval(pollTimer);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { pollTimer = setInterval(poll, 800); });
    } else {
      pollTimer = setInterval(poll, 800);
    }
  })();
})();
