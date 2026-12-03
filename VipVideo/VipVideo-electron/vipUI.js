'use strict';

// VIP 浮层 UI 脚本生成器：子窗口、preload 回退共用同一份实现
function buildScript(vlistArray, canShowVip) {

  // 兼容传入数组或 { list: [...] }，避免传错类型导致列表为空
  const list = Array.isArray(vlistArray)
    ? vlistArray
    : (vlistArray && Array.isArray(vlistArray.list) ? vlistArray.list : []);

  const css = `
    html {
      --vv-surface: #ffffff;
      --vv-surface-subtle: #f7f8fa;
      --vv-border: #dfe3e8;
      --vv-text: #23272e;
      --vv-muted: #6b7280;
      --vv-accent: #1890ff;
      --vv-accent-hover: #40a9ff;
      --vv-accent-soft: #e8f3ff;
      --vv-danger: #ff4d4f;
      --vv-radius: 8px;
      --vv-radius-sm: 6px;
      --vv-shadow: 0 6px 18px rgba(0,0,0,0.18);
    }
    #back-button { position: fixed; top: 70px; left: 30px; z-index: 2147483647; width: 44px; height: 44px; border-radius: 22px; background: var(--vv-accent); color: var(--vv-surface); border: none; cursor: pointer; box-shadow: var(--vv-shadow); display: block; text-align: center; line-height: 44px; font-size: 18px; font-weight: bold; user-select: none; }
    #back-button:hover { background: var(--vv-accent-hover); }
    #vip-drag-btn { position: fixed; top: 70px; right: 30px; z-index: 2147483647; width: 44px; height: 44px; border-radius: 22px; background: var(--vv-danger); color: var(--vv-surface); border: none; cursor: pointer; box-shadow: var(--vv-shadow); display: flex; align-items: center; justify-content: center; font-size: 16px; user-select: none; }
    #vip-drag-btn:hover { background: #cf3a3c; }
    #vip-popover { position: fixed; top: 120px; right: 30px; z-index: 2147483647; width: 160px; max-height: 360px; overflow: auto; background: var(--vv-surface); border: 1px solid var(--vv-border); border-radius: var(--vv-radius); box-shadow: var(--vv-shadow); padding: 8px 0; display: none; }
    .vip-item { padding: 6px 10px; cursor: pointer; font-size: 12px; width: 150px; color: var(--vv-text); white-space: normal; word-wrap: break-word; overflow: visible; border-bottom: 1px solid var(--vv-border); }
    .vip-item:hover { background: var(--vv-surface-subtle); }
    .vip-tool-row { display: flex; gap: 6px; margin: 2px 6px 6px; }
    .vip-ext-btn { padding: 6px 8px; text-align: center; font-size: 14px; line-height: 1.2; color: var(--vv-surface); background: #13c2c2; border-radius: var(--vv-radius-sm); cursor: pointer; }
    .vip-ext-btn:hover { background: #36cfc9; }
    #vip-drag-btn:focus-visible, #back-button:focus-visible, .vip-item:focus-visible, .vip-ext-btn:focus-visible { outline: 2px solid var(--vv-accent); outline-offset: 2px; }
  `;
  const injected = `(() => {
    try {
      window.__VIP_UI_FULL__ = true;
      const list = ${JSON.stringify(list)};
      const canShowVip = ${JSON.stringify(canShowVip)};
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(css)};
      (document.head || document.documentElement).appendChild(style);

      if (!document.getElementById('back-button')) {
        const backButton = document.createElement('button');
        backButton.id = 'back-button';
        backButton.textContent = '←';
        backButton.title = '返回上一页';
        backButton.setAttribute('aria-label', '返回上一页');
        (document.body || document.documentElement).appendChild(backButton);
        backButton.addEventListener('click', function () {
          if (window.history.length > 1) window.history.back();
        });
      }

      if (canShowVip) {
        if (document.getElementById('vip-drag-btn')) return;

        const btn = document.createElement('button');
        btn.id = 'vip-drag-btn';
        btn.textContent = 'VIP';
        btn.title = '点击选择解析线路';
        btn.setAttribute('aria-label', '解析线路列表');
        (document.body || document.documentElement).appendChild(btn);

        const pop = document.createElement('div');
        pop.id = 'vip-popover';
        (document.body || document.documentElement).appendChild(pop);

        const prefixes = list.map(function (i) { return i && i.url; }).filter(Boolean);
        function isParser(u) { return prefixes.some(function (p) { return typeof p === 'string' && u.indexOf(p) === 0; }); }
        function extract(u) {
          try {
            var parsed = new URL(u);
            var params = Array.from(parsed.searchParams.values());
            for (var i = 0; i < params.length; i++) {
              var v = params[i] || '';
              try {
                var dec = decodeURIComponent(v);
                if (dec.indexOf('http://') === 0 || dec.indexOf('https://') === 0) return dec;
              } catch (e) {}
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
          } catch (e) {}
        }
        updateOriginal();
        window.addEventListener('hashchange', updateOriginal);
        window.addEventListener('popstate', updateOriginal);
        try {
          var _push = history.pushState;
          history.pushState = function () { var r = _push.apply(this, arguments); try { updateOriginal(); } catch (e) {} return r; };
          var _replace = history.replaceState;
          history.replaceState = function () { var r2 = _replace.apply(this, arguments); try { updateOriginal(); } catch (e) {} return r2; };
        } catch (e) {}

        function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
        function displayName(n) { return /^原地址/.test(String(n || '')) ? '原地址' : String(n || ''); }
        function composeParserUrl(parser, baseUrl) {
          if (!parser) return baseUrl;
          if (/[?=&]$/.test(parser)) return '' + parser + baseUrl;
          return '' + parser + (parser.indexOf('?') === -1 ? '?url=' : '&url=') + baseUrl;
        }

        var childBridge = window.__VIP_CHILD__ || null;

        function render() {
          const frag = document.createDocumentFragment();
          const btnRow = document.createElement('div');
          btnRow.className = 'vip-tool-row';
          const extBtn = document.createElement('div');
          extBtn.className = 'vip-ext-btn';
          extBtn.id = 'vip-ext-btn-inside';
          extBtn.textContent = '🌐';
          extBtn.title = '用系统浏览器打开当前页面';
          extBtn.addEventListener('click', function (e) {
            e.stopPropagation();
            var u = location.href || '';
            if (u && childBridge && typeof childBridge.openExternal === 'function') childBridge.openExternal(u);
          });
          btnRow.appendChild(extBtn);
          frag.appendChild(btnRow);

          const divider = document.createElement('div');
          divider.className = 'vip-item';
          divider.style.cssText = 'padding:0;margin:6px 0;height:1px;background:#eee;cursor:default;';
          frag.appendChild(divider);

          const itemBox = document.createElement('div');
          itemBox.id = 'vip-item-box';
          list.forEach(function (it, idx) {
            const el = document.createElement('div');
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
            const empty = document.createElement('div');
            empty.className = 'vip-item';
            empty.style.color = '#999';
            empty.textContent = '暂无线路数据';
            frag.appendChild(empty);
          }
          pop.innerHTML = '';
          pop.appendChild(frag);
        }

        render();

        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          var curr = (typeof getComputedStyle === 'function') ? getComputedStyle(pop).display : pop.style.display;
          pop.style.display = (curr === 'none') ? 'block' : 'none';
        });
        document.addEventListener('click', (e) => {
          if (pop instanceof Node && btn instanceof Node && pop.style.display === 'block' && e.target !== pop && e.target !== btn && !pop.contains(e.target)) {
            pop.style.display = 'none';
          }
        });
      }
    } catch (e) { console.warn('VIP inject failed:', e); }
  })();`;
  return injected;
}

module.exports = { buildScript };
