using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VipVideo;

/// <summary>历史记录窗口，加载 web/history.html</summary>
public sealed class HistoryForm : Form
{
    public event Action<string, string?>? OnLoadUrl;

    private readonly ConfigStore _config;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };

    public HistoryForm(ConfigStore config)
    {
        _config = config;
        Text = "操作记录";
        // 与主窗口一致：最大化启动，避免高 DPI 下固定 DIP 尺寸显示过小。
        WindowState = FormWindowState.Maximized;
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(_web);
    }

    public async Task InitializeAsync()
    {
        var env = await CoreWebView2Environment.CreateAsync();
        await _web.EnsureCoreWebView2Async(env);

        // 历史窗口专用桥：直接响应 nativeHost.call
        var hostScript = """
            (function () {
              var pending = {}, seq = 0, listeners = {};
              function call(channel, payload) {
                return new Promise(function (resolve) {
                  var id = ++seq;
                  pending[id] = resolve;
                  window.chrome.webview.postMessage({ type: 'call', id: id, channel: channel, payload: payload || null });
                });
              }
              function on(channel, handler) {
                if (!listeners[channel]) listeners[channel] = {};
                var id = ++seq; listeners[channel][id] = handler;
                return function () { delete listeners[channel][id]; };
              }
              window.addEventListener('nativeEvent', function (e) {
                var d = e.detail || {}, bucket = listeners[d.channel];
                if (bucket) Object.keys(bucket).forEach(function (k) { try { bucket[k](d.payload); } catch (err) {} });
              });
              window.addEventListener('nativeResult', function (e) {
                var d = e.detail || {}, p = pending[d.id];
                if (p) { delete pending[d.id]; p(d.result); }
              });
              window.nativeHost = { version: '1.1.9', updateUrl: '', call: call, on: on };
            })();
            """;
        await _web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(hostScript);

        _web.CoreWebView2.WebMessageReceived += (_, e) =>
        {
            JsonObject? msg;
            try { msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject; } catch { return; }
            var channel = msg?["channel"]?.GetValue<string>();
            switch (channel)
            {
                case "get-history":
                    Emit("history-data", _config.HistoryData);
                    break;
                case "clear-history":
                    _config.ClearHistory();
                    Emit("history-cleared", null);
                    break;
                case "load-url":
                    var payload = msg?["payload"] as JsonObject;
                    var url = payload?["url"]?.GetValue<string>() ?? "";
                    OnLoadUrl?.Invoke(url, payload?["title"]?.GetValue<string>());
                    Close();
                    break;
            }
        };

        var webDir = Path.Combine(AppContext.BaseDirectory, "web");
        _web.CoreWebView2.SetVirtualHostNameToFolderMapping("vip.local", webDir, CoreWebView2HostResourceAccessKind.Allow);
        _web.CoreWebView2.Navigate("https://vip.local/history.html");
    }

    private void Emit(string channel, object? payload)
    {
        var detail = new JsonObject { ["channel"] = channel };
        if (payload != null)
        {
            try { detail["payload"] = JsonNode.Parse(JsonSerializer.Serialize(payload)); } catch { }
        }
        var js = $"window.dispatchEvent(new CustomEvent('nativeEvent',{{detail:{detail.ToJsonString()}}}));";
        _ = _web.CoreWebView2?.ExecuteScriptAsync(js);
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (_web.CoreWebView2 == null) await InitializeAsync();
    }
}
