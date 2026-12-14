using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VipVideo;

/// <summary>VIP 解析子窗口：加载目标站点并注入 VIP 浮层</summary>
public sealed class VipForm : Form
{
    public Action<string>? OnPopup;

    private readonly ConfigStore _config;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private string _currentUrl = "";

    public VipForm(ConfigStore config)
    {
        _config = config;
        Text = "VIP Video";
        // 与主窗口一致：最大化启动。高 DPI（如 250%）下固定 DIP 尺寸会被系统
        // 显示成很小一块，最大化让系统按实际屏幕决定尺寸，等同 Electron 填满工作区。
        WindowState = FormWindowState.Maximized;
        StartPosition = FormStartPosition.CenterScreen;
        Controls.Add(_web);
    }

    public async Task InitializeAsync(string url, bool canShowVip)
    {
        _currentUrl = url;
        // 与主窗口一致：放行自动播放，否则短视频/短剧有声音播放会被 WebView2 默认策略拦截。
        var options = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
        var env = await CoreWebView2Environment.CreateAsync(options: options);
        await _web.EnsureCoreWebView2Async(env);

        _web.CoreWebView2.Settings.UserAgent = BrowserIdentity.SafariUa;

        var listJson = _config.VlistData["list"]?.ToJsonString() ?? "[]";
        var configScript = BrowserIdentity.BuildVipConfigScript(listJson, canShowVip);
        var childBridge = BrowserIdentity.BuildChildBridgeScript();
        var injectPath = Path.Combine(AppContext.BaseDirectory, "web", "vip-inject.js");
        var injectSource = File.Exists(injectPath) ? File.ReadAllText(injectPath) : "";
        await _web.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(configScript + "\n" + childBridge + "\n" + injectSource);

        _web.CoreWebView2.WebMessageReceived += (_, e) =>
        {
            try
            {
                var msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject;
                if (msg?["type"]?.GetValue<string>() == "vipExternal")
                {
                    var u = msg["url"]?.GetValue<string>() ?? "";
                    if (u.StartsWith("http", StringComparison.OrdinalIgnoreCase))
                        System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(u) { UseShellExecute = true });
                }
            }
            catch { /* ignore */ }
        };

        _web.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            OnPopup?.Invoke(e.Uri);
        };

        _web.CoreWebView2.SourceChanged += (_, _) => _currentUrl = _web.CoreWebView2.Source;

        // 爱奇艺 Client Hints 改写
        _web.CoreWebView2.WebResourceRequested += (_, e) =>
        {
            if (e.Request.Uri.Contains("iqiyi.com"))
            {
                e.Request.Headers.SetHeader("sec-ch-ua", "\"Google Chrome\";v=\"153\", \"Chromium\";v=\"153\", \"Not_A Brand\";v=\"24\"");
                e.Request.Headers.SetHeader("sec-ch-ua-mobile", "?0");
                e.Request.Headers.SetHeader("sec-ch-ua-platform", "\"macOS\"");
            }
        };
        _web.CoreWebView2.AddWebResourceRequestedFilter("*://*.iqiyi.com/*", CoreWebView2WebResourceContext.All);

        _web.CoreWebView2.Navigate(url);
    }
}
