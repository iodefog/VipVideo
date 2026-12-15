using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VipVideo;

/// <summary>
/// 原生桥接：把 window.nativeHost.call(channel, payload) 分发到原生实现。
/// 与 macOS HostBridge.swift 一一对应。
/// </summary>
public sealed class HostBridge
{
    private readonly ConfigStore _config;
    private readonly WebView2 _uiWebView;
    private readonly Func<WebView2?> _contentWebViewGetter;

    private readonly Action _toggleFullscreen;
    private readonly Action _openHistory;
    private readonly Action<string> _openExternal;
    private readonly Action<string, bool> _newWindow;
    private readonly Action<string> _activeUrl;
    private readonly Action<string, bool> _vipInject;
    private readonly Action<bool> _setUiExpanded;
    private readonly Action<int> _setToolbarHeight;

    public HostBridge(
        ConfigStore config,
        WebView2 uiWebView,
        Func<WebView2?> contentWebViewGetter,
        Action toggleFullscreen,
        Action openHistory,
        Action<string> openExternal,
        Action<string, bool> newWindow,
        Action<string> activeUrl,
        Action<string, bool> vipInject,
        Action<bool> setUiExpanded,
        Action<int> setToolbarHeight)
    {
        _config = config;
        _uiWebView = uiWebView;
        _contentWebViewGetter = contentWebViewGetter;
        _toggleFullscreen = toggleFullscreen;
        _openHistory = openHistory;
        _openExternal = openExternal;
        _newWindow = newWindow;
        _activeUrl = activeUrl;
        _vipInject = vipInject;
        _setUiExpanded = setUiExpanded;
        _setToolbarHeight = setToolbarHeight;
    }

    /// <summary>注入 window.nativeHost 的脚本（在 bridge.js 之前运行）</summary>
    public string HostScript => """
        (function () {
          var pending = {}, seq = 0, listeners = {};
          function call(channel, payload) {
            return new Promise(function (resolve, reject) {
              var id = ++seq;
              pending[id] = { resolve: resolve, reject: reject };
              window.chrome.webview.postMessage({ type: 'call', id: id, channel: channel, payload: payload || null });
            });
          }
          function on(channel, handler) {
            if (!listeners[channel]) listeners[channel] = {};
            var id = ++seq;
            listeners[channel][id] = handler;
            return function () { delete listeners[channel][id]; };
          }
          window.addEventListener('nativeEvent', function (e) {
            var d = e.detail || {}, bucket = listeners[d.channel];
            if (!bucket) return;
            Object.keys(bucket).forEach(function (k) { try { bucket[k](d.payload); } catch (err) { console.error(err); } });
          });
          window.addEventListener('nativeResult', function (e) {
            var d = e.detail || {}, p = pending[d.id];
            if (!p) return;
            delete pending[d.id];
            if (d.error) p.reject(d.error); else p.resolve(d.result);
          });
          window.nativeHost = {
            version: '2.0.0',
            updateUrl: 'https://pan.baidu.com/s/1wcpReZs2-UG71g1idPyPmA?pwd=nkye',
            call: call, on: on
          };
          // Windows 用底部工具栏布局：back/VIP 浮层由内容 WebView 的 vip-inject.js 接管，
          // UI WebView 里的同名元素需要隐藏，避免挤在 60px 工具栏里。
          (function markPlatform() {
            if (document.body) document.body.classList.add('platform-win');
            else setTimeout(markPlatform, 10);
          })();
        })();
        """;

    /// <summary>处理 UI WebView 发来的 WebMessage</summary>
    public void OnWebMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        JsonObject? msg;
        try { msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject; }
        catch { return; }
        if (msg == null) return;

        if (msg["type"]?.GetValue<string>() == "vipExternal")
        {
            var url = msg["url"]?.GetValue<string>();
            if (!string.IsNullOrEmpty(url)) _openExternal(url);
            return;
        }
        if (msg["type"]?.GetValue<string>() != "call") return;

        var id = msg["id"]?.GetValue<int>() ?? 0;
        var channel = msg["channel"]?.GetValue<string>() ?? "";
        var payload = msg["payload"];

        string? error = null;
        object? result = null;
        Dispatch(channel, payload, ref result, ref error);
        Resolve(id, result, error);
    }

    private void Dispatch(string channel, JsonNode? payload, ref object? result, ref string? error)
    {
        switch (channel)
        {
            case "get-vlist-data":
                _config.ReloadVlist();
                Emit("vlist-data", ToObject(_config.VlistData));
                break;

            case "get-vlist-content":
                Emit("vlist-content", _config.VlistJsonContent);
                break;

            case "get-default-vlist-content":
                Emit("default-vlist-content", _config.DefaultVlistContent());
                break;

            case "save-vlist-content":
            {
                var content = payload?.GetValue<string>() ?? "";
                var err = _config.SaveVlistContent(content);
                Emit(err == null ? "vlist-save-success" : "vlist-save-error", err);
                break;
            }

            case "save-history":
            {
                var dict = ToDict(payload);
                if (dict != null) _config.SaveHistory(dict);
                break;
            }

            case "get-history":
                Emit("history-data", _config.HistoryData);
                break;

            case "clear-history":
                _config.ClearHistory();
                Emit("history-cleared", null);
                break;

            case "load-url":
                if (payload is JsonObject loadObj)
                    Emit("load-url-from-history", ToObject(loadObj));
                break;

            case "open-history-window":
                _openHistory();
                break;

            case "webview:loadURL":
            {
                var url = payload?["url"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(url))
                {
                    _contentWebViewGetter()?.CoreWebView2?.Navigate(url);
                    _activeUrl(url);
                }
                break;
            }

            case "webview:goBack":
                _contentWebViewGetter()?.CoreWebView2?.GoBack();
                break;

            case "webview:reload":
                _contentWebViewGetter()?.CoreWebView2?.Reload();
                break;

            case "webview:insertCSS":
            {
                var css = payload?["css"]?.GetValue<string>() ?? "";
                var js = $"var s=document.createElement('style');s.textContent={JsLiteral(css)};document.head.appendChild(s);";
                _ = _contentWebViewGetter()?.CoreWebView2?.ExecuteScriptAsync(js);
                break;
            }

            case "webview:setAudioMuted":
            {
                var muted = payload?["muted"]?.GetValue<bool>() ?? false;
                var js = $"document.querySelectorAll('video,audio').forEach(function(m){{m.muted={(muted ? "true" : "false")};}});";
                _ = _contentWebViewGetter()?.CoreWebView2?.ExecuteScriptAsync(js);
                break;
            }

            case "webview:openDevTools":
            {
                var cwv = _contentWebViewGetter()?.CoreWebView2;
                if (cwv != null)
                {
                    try
                    {
                        cwv.OpenDevToolsWindow();
                    }
                    catch { /* 版本不支持时忽略 */ }
                }
                Emit("webview:devtools-state", new { open = true });
                break;
            }

            case "webview:closeDevTools":
                Emit("webview:devtools-state", new { open = false });
                break;

            case "window:toggle-fullscreen":
                _toggleFullscreen();
                break;

            case "app:quit":
                System.Windows.Forms.Application.Exit();
                break;

            case "active-url-changed":
                if (payload is JsonValue urlVal)
                    _activeUrl(urlVal.GetValue<string>());
                else if (payload?["url"] is JsonValue u2)
                    _activeUrl(u2.GetValue<string>());
                break;

            case "create-new-window":
            {
                string? url = null;
                if (payload is JsonArray arr && arr.Count > 0 && arr[0] is JsonValue av)
                    url = av.GetValue<string>();
                else if (payload is JsonValue pv)
                    url = pv.GetValue<string>();
                else
                    url = payload?["url"]?.GetValue<string>();
                if (!string.IsNullOrEmpty(url))
                    _newWindow(url, _config.IsVipPlatformUrl(url));
                break;
            }

            case "open-external":
            {
                var url = payload?["url"]?.GetValue<string>() ?? (payload is JsonValue v ? v.GetValue<string>() : null);
                if (!string.IsNullOrEmpty(url)) _openExternal(url);
                break;
            }

            case "vip:inject":
            {
                var list = payload?["vlist"]?.AsArray();
                if (list != null)
                {
                    var canVip = payload?["canShowVip"]?.GetValue<bool>() ?? true;
                    _vipInject(list.ToJsonString(), canVip);
                }
                break;
            }

            case "ui:expand":
            {
                // 编辑/筛选等浮层打开时，UI WebView 临时铺满窗口；
                // 关闭后缩回底部工具栏，内容区点击自然落到下层内容 WebView。
                var expanded = false;
                if (payload is JsonObject obj)
                    expanded = obj["expanded"]?.GetValue<bool>() ?? false;
                else if (payload is JsonValue val && val.TryGetValue<bool>(out var flag))
                    expanded = flag;
                _setUiExpanded(expanded);
                break;
            }

            case "ui:toolbar-height":
            {
                // UI 层实测按钮栏高度，原生据此精确设置 UI WebView 高度，避免按钮被截断。
                var height = payload?["height"]?.GetValue<int>() ?? 0;
                if (height > 0) _setToolbarHeight(height);
                break;
            }

            case "ui:interactive-rects":
                // macOS hitTest 专用；Windows 已改为底部工具栏布局，无需处理。
                break;

            default:
                error = "unknown channel: " + channel;
                break;
        }
    }

    private void Resolve(int id, object? result, string? error)
    {
        var detail = new JsonObject { ["id"] = id };
        if (error != null) detail["error"] = error;
        else detail["result"] = result == null ? null : JsonValue.Create(JsonSerializer.Serialize(result));

        var js = $"window.dispatchEvent(new CustomEvent('nativeResult',{{detail:{detail.ToJsonString()}}}));";
        TryEvalUi(js);
    }

    public void Emit(string channel, object? payload)
    {
        var detail = new JsonObject { ["channel"] = channel };
        if (payload != null)
        {
            try { detail["payload"] = JsonNode.Parse(JsonSerializer.Serialize(payload)); }
            catch { detail["payload"] = JsonValue.Create(payload.ToString()); }
        }
        var js = $"window.dispatchEvent(new CustomEvent('nativeEvent',{{detail:{detail.ToJsonString()}}}));";
        TryEvalUi(js);
    }

    private void TryEvalUi(string js)
    {
        try { _ = _uiWebView.CoreWebView2?.ExecuteScriptAsync(js); }
        catch { /* UI 尚未初始化 */ }
    }

    private static Dictionary<string, object?>? ToDict(JsonNode? node)
    {
        if (node is not JsonObject obj) return null;
        var result = new Dictionary<string, object?>();
        foreach (var kv in obj)
        {
            result[kv.Key] = ParseScalar(kv.Value);
        }
        return result;
    }

    private static object? ParseScalar(JsonNode? node)
    {
        if (node == null) return null;
        if (node is JsonArray arr) return arr.ToJsonString();
        if (node is JsonObject o) return o.ToJsonString();
        if (node is JsonValue v)
        {
            if (v.TryGetValue<string>(out var s)) return s;
            if (v.TryGetValue<bool>(out var b)) return b;
            if (v.TryGetValue<long>(out var l)) return l;
            if (v.TryGetValue<double>(out var d)) return d;
            if (v.TryGetValue<int>(out var i)) return i;
        }
        return node.ToString();
    }

    private static object ToObject(JsonObject obj) => JsonNode.Parse(obj.ToJsonString())!;

    private static string JsLiteral(string text)
        => "'" + text.Replace("\\", "\\\\").Replace("'", "\\'").Replace("\n", "\\n") + "'";
}
