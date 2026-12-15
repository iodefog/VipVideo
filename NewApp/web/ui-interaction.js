/*
 * ui-interaction.js — 浮层交互区域上报（原生点击穿透用）
 *
 * UI WebView 在 macOS 上透明覆盖内容 WebView，需要把"可接收点击的浮层元素"的
 * 屏幕矩形上报给原生宿主做 hitTest 穿透；在 Windows 上则改为底部工具栏布局，
 * 只需在浮层打开时通知原生把 UI WebView 临时铺满窗口。两者都通过
 * window.nativeHost.call(channel, payload) 上报。
 *
 * macOS: ui:interactive-rects -> rects（AppKit 坐标，y 从底部算）
 * Windows: ui:expand -> { expanded: boolean }
 */
(function () {
  'use strict';

  if (!window.nativeHost || typeof window.nativeHost.call !== 'function') return;
  if (window.__VV_UI_INTERACTION__) return;
  window.__VV_UI_INTERACTION__ = true;

  // 需要接收点击的浮层元素选择器（macOS hitTest / Region 用）。
  var SELECTORS = [
    '#button-container',
    '#back-button',
    '#vip-drag-btn',
    '#vip-popover',
    '#vip-ext-btn',
    '#vip-ext-btn-inside',
    '#filter-popover',
    '#platform-picker-popover',
    '#edit-dialog',
    '#dialog-overlay',
    '.vip-item',
    '.vip-ext-btn',
    '.filter-option',
    'input', 'textarea', 'button', 'select'
  ].join(',');

  // 打开时需要把 UI WebView 临时铺满窗口的浮层（Windows 用）。
  var OVERLAY_SELECTORS = [
    '#dialog-overlay',
    '#filter-popover',
    '#platform-picker-popover'
  ].join(',');

  var lastReport = '';
  var lastExpanded = null;
  var lastToolbarHeight = -1;

  function reportToolbarHeight() {
    var bar = document.getElementById('button-container');
    var h = (bar && isShown(bar)) ? Math.ceil(bar.getBoundingClientRect().height) : 0;
    if (h === lastToolbarHeight) return;
    lastToolbarHeight = h;
    try {
      var p = window.nativeHost.call('ui:toolbar-height', { height: h });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function isShown(el) {
    if (!el) return false;
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') === 0)) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function collect() {
    var rects = [];
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var nodes;
    try {
      nodes = document.querySelectorAll(SELECTORS);
    } catch (e) { return; }

    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!isShown(el)) continue;
      var r = el.getBoundingClientRect();
      // 同时提供两套坐标：
      // - y/w/h：AppKit 坐标（原点左下角，y 从底部算）供 macOS hitTest 使用
      // - top：从顶部算，供 Windows WinForms Region 使用（WebView2 默认 100% 缩放时 CSS px ≈ DIP）
      rects.push({
        x: Math.round(r.left),
        y: Math.round(vh - r.bottom),
        top: Math.round(r.top),
        w: Math.round(r.width),
        h: Math.round(r.height)
      });
    }
    return rects;
  }

  function reportExpanded() {
    var nodes;
    try { nodes = document.querySelectorAll(OVERLAY_SELECTORS); } catch (e) { return; }
    var expanded = false;
    for (var i = 0; i < nodes.length; i++) {
      if (isShown(nodes[i])) { expanded = true; break; }
    }
    if (expanded === lastExpanded) return;
    lastExpanded = expanded;
    document.body.classList.toggle('ui-expanded', expanded);
    try {
      var p = window.nativeHost.call('ui:expand', { expanded: expanded });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function report() {
    reportExpanded();
    reportToolbarHeight();
    var rects = collect();
    if (!rects) return;
    var sig = JSON.stringify(rects);
    if (sig === lastReport) return; // 无变化不上报
    lastReport = sig;
    try {
      var p = window.nativeHost.call('ui:interactive-rects', rects);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) { /* ignore */ }
  }

  var reportQueued = false;
  function scheduleReport(delay) {
    if (delay) { setTimeout(scheduleReport, delay); return; }
    if (reportQueued) return;
    reportQueued = true;
    requestAnimationFrame(function () {
      reportQueued = false;
      report();
    });
  }

  window.addEventListener('load', function () { scheduleReport(100); });
  document.addEventListener('click', function () { scheduleReport(50); });
  window.addEventListener('resize', function () { scheduleReport(); });

  try {
    var mo = new MutationObserver(function () { scheduleReport(); });
    mo.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ['style', 'class']
    });
  } catch (e) { /* 老浏览器忽略 */ }
})();
