using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace VipVideo;

/// <summary>
/// 主窗口：UI WebView（index.html）+ 内容 WebView（第三方站点）叠加。
/// 对应 Electron 版 main.js 的 BrowserWindow + renderer 关系。
/// </summary>
public sealed class MainForm : Form
{
    private readonly ConfigStore _config;
    private readonly WebView2 _uiWeb;
    private readonly WebView2 _contentWeb;
    private readonly HostBridge _bridge;
    private readonly NotifyIcon _tray;
    private bool _isQuitting;
    private string _activeUrl = "";
    /// <summary>
    /// UI WebView 收起时底部工具栏高度（DIP）。给足空间：高 DPI 下按钮按 CSS px 放大，
    /// 高度过小会截断按钮；120 DIP 在 250% 缩放下约 300 物理像素，足够一行工具栏。
    /// 不使用 JS 实测高度——其 CSS px 与 WinForms DIP 在缩放环境下不一致，反而引入偏差。
    /// </summary>
    private const int UiToolbarHeight = 120;
    /// <summary>进入全屏前的窗口尺寸，用于退出全屏后恢复</summary>
    private Size _normalWindowSize = new(1200, 800);
    /// <summary>当前是否处于窗口全屏（与 macOS 的 fullscreen 状态对齐）</summary>
    private bool _isFullscreen;
    /// <summary>UI WebView 当前是否展开为全屏（编辑/筛选浮层打开时）</summary>
    private bool _uiExpanded;

    private readonly Dictionary<string, DateTime> _recentPopups = new();
    private const int MaxChildWindows = 5;

    public string ActiveUrl => _activeUrl;
    public WebView2? ContentWebView => _contentWeb;
    public ConfigStore Config => _config;

    public MainForm(ConfigStore config)
    {
        _config = config;

        Text = "VIP Video";
        // 最大化启动：在高 DPI（如 250%）下，固定 DIP 尺寸会因屏幕逻辑分辨率不足而
        // 被系统显示成很小的一块；最大化让系统按实际屏幕决定尺寸，任何缩放下都能填满窗口。
        WindowState = FormWindowState.Maximized;
        MinimumSize = new Size(640, 480);
        StartPosition = FormStartPosition.CenterScreen;

        // 两个 WebView 都用绝对 Bounds（不用 Dock）：
        // Dock=Fill 的两个控件叠加时，后加入者会把先加入者挤到 0 高度——这正是内容区
        // 无法点击、按钮闪没的根因。用绝对 Bounds 让内容 WebView 占满工具栏以上区域，
        // UI WebView 只在底部工具栏（或浮层展开时全屏），互不挤占、互不遮挡。
        _contentWeb = new WebView2 { Dock = DockStyle.None };
        _uiWeb = new WebView2
        {
            Dock = DockStyle.None,
            DefaultBackgroundColor = System.Drawing.Color.Transparent
        };

        Controls.Add(_contentWeb);
        Controls.Add(_uiWeb); // 后加入者在上层
        _uiWeb.BringToFront();

        // 客户区尺寸变化时同步两个 WebView 的 Bounds
        SizeChanged += (_, _) => ApplyWebViewBounds();

        _bridge = new HostBridge(
            _config,
            _uiWeb,
            () => _contentWeb,
            ToggleFullscreen,
            OpenHistoryWindow,
            OpenExternal,
            OpenVipWindow,
            url => _activeUrl = url,
            (listJson, canVip) => _ = InjectVipIntoContentAsync(listJson, canVip),
            SetUiExpanded,
            SetToolbarHeight
        );

        _tray = new NotifyIcon
        {
            Icon = LoadTrayIcon(),
            Text = "VipVideo",
            Visible = true,
            ContextMenuStrip = BuildTrayMenu()
        };
        _tray.DoubleClick += (_, _) => ShowFromTray();

        FormClosing += OnFormClosing;
        // 消息循环启动后再初始化 WebView2，避免同步等待导致死锁
        Shown += MainForm_Shown;
    }

    private async void MainForm_Shown(object? sender, EventArgs e)
    {
        Shown -= MainForm_Shown;

        // 消息循环起来后再设尺寸：直接用 1200x800 作为目标客户区，
        // 若超过当前屏幕可用区则按 90% 缩放，保证在任何分辨率/缩放下都能正常显示。
        BeginInvoke(new Action(ApplyInitialWindowSize));

        var webview2Version = CoreWebView2Environment.GetAvailableBrowserVersionString();
        if (string.IsNullOrEmpty(webview2Version))
        {
            ShowWebView2Missing();
            return;
        }

        try
        {
            await InitializeAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                "初始化失败：" + ex.Message +
                "\n\nWebView2 版本：" + (webview2Version ?? "未安装") +
                "\n请尝试重新安装 Microsoft Edge WebView2 Runtime。",
                "VipVideo", MessageBoxButtons.OK, MessageBoxIcon.Error);
            _isQuitting = true;
            Close();
            Application.Exit();
        }
    }

    /// <summary>
    /// 在消息循环空闲时强制设定窗口尺寸。目标 1200x800 客户区，超过屏幕可用区时按比例缩小。
    /// 标题栏附带实际尺寸/DPI 信息，便于一眼确认运行的是哪个版本、DPI 是否生效。
    /// </summary>
    private void ApplyInitialWindowSize()
    {
        if (IsDisposed) return;

        // 窗口最大化启动，尺寸由系统按实际屏幕决定；这里不再用固定 ClientSize 覆盖，
        // 否则在高 DPI 逻辑屏幕不足时会被显示成很小一块。
        if (WindowState == FormWindowState.Normal)
        {
            WindowState = FormWindowState.Maximized;
        }
        if (ClientSize.Width > 0 && ClientSize.Height > 0)
            _normalWindowSize = ClientSize;

        var dpi = DeviceDpi;
        Text = $"VIP Video  [{ClientSize.Width}x{ClientSize.Height} @ {dpi}DPI | {WindowState} | UIbar={UiToolbarHeight}]";
        ApplyWebViewBounds();
    }

    private void ShowWebView2Missing()
    {
        const string url = "https://developer.microsoft.com/microsoft-edge/webview2/consumer/";
        var result = MessageBox.Show(
            "未检测到 Microsoft Edge WebView2 Runtime，应用无法启动。\n\n" +
            "请下载并安装「WebView2 Runtime（常青版）」后重新打开：\n" + url +
            "\n\n是否现在打开下载页面？",
            "缺少 WebView2 运行时", MessageBoxButtons.YesNo, MessageBoxIcon.Warning);
        if (result == DialogResult.Yes)
        {
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { /* ignore */ }
        }
        _isQuitting = true;
        Close();
        Application.Exit();
    }

    public async Task InitializeAsync()
    {
        // 放行无声外的自动播放：快手/红果等短视频流依赖自动播放，WebView2 默认策略会
        // 拦截有声音的自动播放（macOS 侧已用 mediaTypesRequiringUserActionForPlayback=[] 放开）。
        var webViewOptions = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
        var env = await CoreWebView2Environment.CreateAsync(options: webViewOptions);
        await _uiWeb.EnsureCoreWebView2Async(env);
        await _contentWeb.EnsureCoreWebView2Async(env);

        // UA 伪装
        _uiWeb.CoreWebView2.Settings.UserAgent = BrowserIdentity.SafariUa;
        _contentWeb.CoreWebView2.Settings.UserAgent = BrowserIdentity.SafariUa;

        // 内容页注入脚本只注册一次，且必须在首次导航之前完成。
        // WKWebView / WebView2 的 AddScriptToExecuteOnDocumentCreated 是"追加"语义：
        // 原先在每次 NavigationCompleted 里调用，导航几次就会叠加几份 vip-inject.js，
        // 反复 defineProperty(userAgentData) + 重复 hook XHR/fetch，第三方风控据此
        // 判定为自动化，表现为"一直验证/验证失败(error:ns3zAe)"。
        // 后续如需刷新配置，只更新 __VIP_CONFIG__，不再重复注册脚本。
        await InjectVipIntoContentAsync(LastVipListJson, LastCanShowVip);

        // UI WebView 桥接
        _uiWeb.CoreWebView2.WebMessageReceived += _bridge.OnWebMessage;
        await _uiWeb.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(_bridge.HostScript);

        // 内容 WebView 事件
        _contentWeb.CoreWebView2.NavigationCompleted += (_, _) =>
        {
            var core = _contentWeb.CoreWebView2;
            var url = core.Source;
            _activeUrl = url;
            _bridge.Emit("webview:did-finish-load", null);
            _bridge.Emit("webview:did-navigate", new { url, canGoBack = core.CanGoBack });
            _bridge.Emit("webview:page-title-updated", new { title = core.DocumentTitle });
            _bridge.Emit("webview:dom-ready", null);
            // 不再重复注册注入脚本；配置刷新走 InjectVipIntoContentAsync 内的
            // remove + add，保证任意时刻内容 WebView 只有一份 vip-inject.js。
        };
        _contentWeb.CoreWebView2.SourceChanged += (_, _) =>
        {
            var url = _contentWeb.CoreWebView2.Source;
            _bridge.Emit("webview:did-navigate-in-page", new { url });
        };
        _contentWeb.CoreWebView2.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            OpenVipWindow(e.Uri, _config.IsVipPlatformUrl(e.Uri));
        };
        _contentWeb.CoreWebView2.WebMessageReceived += (_, e) =>
        {
            JsonObject? msg;
            try { msg = JsonNode.Parse(e.WebMessageAsJson) as JsonObject; } catch { return; }
            if (msg?["type"]?.GetValue<string>() == "vipExternal")
                OpenExternal(msg["url"]?.GetValue<string>() ?? "");
        };

        // WebView2 原生请求头/CORS 改写（等价 Electron webRequest）
        _contentWeb.CoreWebView2.WebResourceRequested += OnWebResourceRequested;
        _contentWeb.CoreWebView2.AddWebResourceRequestedFilter("*://*.music.163.com/*", CoreWebView2WebResourceContext.All);
        _contentWeb.CoreWebView2.AddWebResourceRequestedFilter("*://music.163.com/*", CoreWebView2WebResourceContext.All);
        _contentWeb.CoreWebView2.AddWebResourceRequestedFilter("*://*.126.net/*", CoreWebView2WebResourceContext.All);
        _contentWeb.CoreWebView2.AddWebResourceRequestedFilter("*://*.iqiyi.com/*", CoreWebView2WebResourceContext.All);

        LoadUI();
        // WebView2 控件实际创建后立即按当前客户区布局，避免初始 0 尺寸
        ApplyWebViewBounds();
    }

    // VIP 注入状态（由 renderer 的 vip:inject 更新）
    private string LastVipListJson = "[]";
    private bool LastCanShowVip = true;
    // 已注册的文档脚本 id：重新注册前先移除旧脚本，保证内容 WebView 始终只有一份。
    private string? _vipScriptId;
    private readonly SemaphoreSlim _vipScriptGate = new(1, 1);

    private async Task InjectVipIntoContentAsync(string listJson, bool canShowVip)
    {
        LastVipListJson = listJson;
        LastCanShowVip = canShowVip;

        var core = _contentWeb.CoreWebView2;
        if (core == null) return;

        // 先读资源：缺失时保留已在工作的旧脚本，不进入 remove/add 流程
        var injectSource = LoadWebResource("vip-inject.js");
        if (string.IsNullOrEmpty(injectSource))
        {
            System.Diagnostics.Debug.WriteLine("[VipVideo] vip-inject.js 读取失败，跳过注入");
            return;
        }

        await _vipScriptGate.WaitAsync().ConfigureAwait(true);
        try
        {
            if (_vipScriptId != null)
            {
                // RemoveScriptToExecuteOnDocumentCreated 的脚本在 CoreWebView2 生命周期内
                // 一直有效（直到被移除或 CoreWebView2 关闭）。若移除失败却继续 Add，会叠加
                // 两份注入脚本——这正是"一直验证"的根因。因此失败时保留旧脚本、放弃本次
                // 配置刷新，保证任意时刻至多一份。
                try
                {
                    core.RemoveScriptToExecuteOnDocumentCreated(_vipScriptId);
                    _vipScriptId = null;
                }
                catch
                {
                    System.Diagnostics.Debug.WriteLine("[VipVideo] 移除旧注入脚本失败，保留原脚本");
                    return;
                }
            }

            var configScript = BrowserIdentity.BuildVipConfigScript(listJson, canShowVip);
            var childBridge = BrowserIdentity.BuildChildBridgeScript();
            _vipScriptId = await core.AddScriptToExecuteOnDocumentCreatedAsync(
                configScript + "\n" + childBridge + "\n" + injectSource);
        }
        finally
        {
            _vipScriptGate.Release();
        }
    }

    private void OnWebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var url = e.Request.Uri;
        var headers = e.Request.Headers;

        if (url.Contains("music.163.com") || url.Contains("126.net"))
        {
            headers.SetHeader("Referer", "https://music.163.com/");
            headers.SetHeader("Origin", "https://music.163.com");
            headers.SetHeader("swimlane", "51453-ckqqw");
            headers.SetHeader("User-Agent", BrowserIdentity.SafariUa);
        }
        else if (url.Contains("iqiyi.com"))
        {
            headers.SetHeader("sec-ch-ua", "\"Google Chrome\";v=\"153\", \"Chromium\";v=\"153\", \"Not_A Brand\";v=\"24\"");
            headers.SetHeader("sec-ch-ua-mobile", "?0");
            headers.SetHeader("sec-ch-ua-platform", "\"macOS\"");
            headers.SetHeader("sec-ch-ua-full-version-list",
                "\"Google Chrome\";v=\"153.0.0.0\", \"Chromium\";v=\"153.0.0.0\", \"Not_A Brand\";v=\"24.0.0.0\"");
            headers.SetHeader("User-Agent", BrowserIdentity.SafariUa);
        }
    }

    /// <summary>
    /// 用绝对 Bounds 布局两个 WebView（不用 Dock=Fill，避免叠加时互相挤占）。
    /// 收起态：内容 WebView 占满工具栏以上的区域，UI WebView 占底部工具栏——两者上下
    /// 相接、不重叠，否则网页底部会被工具栏盖住（用户反馈的“webview 显示不全”）。
    /// 展开态：UI WebView 全屏承载编辑/筛选浮层，暂时覆盖内容 WebView。
    /// </summary>
    private void ApplyWebViewBounds()
    {
        if (IsDisposed || ClientSize.Width <= 0 || ClientSize.Height <= 0) return;

        var w = ClientSize.Width;
        var h = ClientSize.Height;

        // UI 高度：收起=底部工具栏，展开=全屏（浮层期间覆盖内容，合理）。
        var uiHeight = _uiExpanded ? h : Math.Min(UiToolbarHeight, h);
        var uiTop = h - uiHeight;

        // 内容 WebView：收起时只占工具栏以上的区域，避免底部内容被工具栏遮挡。
        var contentHeight = _uiExpanded ? h : Math.Max(0, h - uiHeight);
        _contentWeb.SetBounds(0, 0, w, contentHeight);

        _uiWeb.SetBounds(0, uiTop, w, uiHeight);
        _uiWeb.BringToFront();
    }

    /// <summary>
    /// UI 层上报的按钮栏高度。工具栏高度已固定为足够大的 UiToolbarHeight，
    /// 此处保留通道仅为兼容 JS，不再用它改变布局（CSS px 与 DIP 在缩放下不一致）。
    /// </summary>
    private void SetToolbarHeight(int height)
    {
        // no-op：高度由 UiToolbarHeight 统一决定
    }

    /// <summary>
    /// 切换 UI WebView 展开/收起。展开仅用于编辑/筛选浮层，关闭浮层后必须收起，
    /// 使内容区点击重新落到下层内容 WebView。
    /// </summary>
    private void SetUiExpanded(bool expanded)
    {
        if (IsDisposed) return;
        if (InvokeRequired)
        {
            try { BeginInvoke(new Action(() => SetUiExpanded(expanded))); }
            catch { /* 窗口已关闭 */ }
            return;
        }

        if (_uiExpanded == expanded) return;
        _uiExpanded = expanded;
        ApplyWebViewBounds();
    }

    /// <summary>加载托盘图标：优先用随包分发的 icon.ico，其次从 exe 资源提取，最后兜底系统图标。</summary>
    private static System.Drawing.Icon LoadTrayIcon()
    {
        try
        {
            var icoPath = Path.Combine(AppContext.BaseDirectory, "icon.ico");
            if (File.Exists(icoPath))
                return new System.Drawing.Icon(icoPath, System.Drawing.SystemIcons.Information.Width,
                                               System.Drawing.SystemIcons.Information.Height);
        }
        catch { /* 回退 */ }
        try
        {
            var extracted = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            if (extracted != null) return extracted;
        }
        catch { /* 回退 */ }
        return System.Drawing.SystemIcons.Application;
    }

    private void LoadUI()
    {
        var webDir = Path.Combine(AppContext.BaseDirectory, "web");
        var index = Path.Combine(webDir, "index.html");
        // 导航完成后再主动注入一次 platform-win：AddScriptToExecuteOnDocumentCreated 里的
        // 轮询在高 DPI/快速导航下可能漏掉，这里确保 Windows 专用 CSS 一定生效。
        _uiWeb.CoreWebView2.NavigationCompleted += (_, _) =>
            _ = _uiWeb.CoreWebView2.ExecuteScriptAsync(
                "document.body&&document.body.classList.add('platform-win');");
        _uiWeb.CoreWebView2.SetVirtualHostNameToFolderMapping("vip.local", webDir, CoreWebView2HostResourceAccessKind.Allow);
        _uiWeb.CoreWebView2.Navigate("https://vip.local/index.html");
    }

    public void LoadUrl(string url, string? title = null)
    {
        _contentWeb.CoreWebView2?.Navigate(url);
        _activeUrl = url;
    }

    private static string LoadWebResource(string name)
    {
        var path = Path.Combine(AppContext.BaseDirectory, "web", name);
        return File.Exists(path) ? File.ReadAllText(path) : "";
    }

    // ---------------- 窗口 / 系统 ----------------

    private void ToggleFullscreen()
    {
        if (FormBorderStyle == FormBorderStyle.None)
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = FormWindowState.Normal;
            ClientSize = _normalWindowSize;
        }
        else
        {
            if (WindowState == FormWindowState.Normal)
                _normalWindowSize = ClientSize;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
        }
        // 退出/进入全屏都要让浮层回到收起态，避免工具栏闪一下或浮层遮挡内容
        _uiExpanded = false;
        // 通知 UI WebView 同步全屏态：全屏时隐藏底部工具栏（对齐 macOS）
        _isFullscreen = FormBorderStyle == FormBorderStyle.None;
        _bridge.Emit("app:fullscreen-changed", _isFullscreen);
        ApplyWebViewBounds();
    }

    private ContextMenuStrip BuildTrayMenu()
    {
        var menu = new ContextMenuStrip();
        menu.Items.Add("显示主窗口", null, (_, _) => ShowFromTray());
        menu.Items.Add("在浏览器中打开当前页", null, (_, _) => OpenActiveInBrowser());
        menu.Items.Add("打开开发者工具", null, (_, _) =>
        {
            try { _contentWeb?.CoreWebView2?.OpenDevToolsWindow(); } catch { /* 版本不支持时忽略 */ }
        });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, (_, _) =>
        {
            _isQuitting = true;
            Close();
            Application.Exit();
        });
        return menu;
    }

    private void ShowFromTray()
    {
        Show();
        WindowState = FormWindowState.Maximized;
        Activate();
        BringToFront();
    }

    // ---- 单实例：接收第二个进程的"激活窗口"广播消息 ----
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessage(string lpString);

    private static readonly int ActivateExistingMessage = (int)RegisterWindowMessage("VipVideo_ActivateExisting");

    /// <summary>
    /// 再次双击 exe 时，第二个进程广播 ActivateExistingMessage；已有实例在这里收到后
    /// 把自己显示到前台（即使当前隐藏在托盘），避免启动多个应用。
    /// </summary>
    protected override void WndProc(ref Message m)
    {
        if (ActivateExistingMessage != 0 && m.Msg == ActivateExistingMessage)
        {
            if (!IsDisposed)
            {
                if (InvokeRequired)
                    BeginInvoke(new Action(ShowFromTray));
                else
                    ShowFromTray();
            }
            return;
        }
        base.WndProc(ref m);
    }

    private void OnFormClosing(object? sender, FormClosingEventArgs e)
    {
        if (_isQuitting) return;

        var result = MessageBox.Show(
            "请选择退入后台继续运行，还是直接退出 App。\n\n是：退入后台\n否：直接退出\n取消：保持打开",
            "关闭 VipVideo",
            MessageBoxButtons.YesNoCancel,
            MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button1);

        if (result == DialogResult.Yes)
        {
            e.Cancel = true;
            Hide();
            return;
        }

        if (result == DialogResult.No)
        {
            _isQuitting = true;
            return;
        }

        e.Cancel = true;
    }

    private void OpenActiveInBrowser()
    {
        if (!string.IsNullOrEmpty(_activeUrl)) OpenExternal(_activeUrl);
    }

    private static void OpenExternal(string url)
    {
        if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
            url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true }); }
            catch { /* ignore */ }
        }
    }

    private void OpenHistoryWindow()
    {
        var history = new HistoryForm(_config);
        history.OnLoadUrl += (url, _) => LoadUrl(url);
        history.Show();
    }

    private readonly List<VipForm> _childWindows = new();

    private bool ShouldHandlePopup(string url)
    {
        if (!url.StartsWith("http", StringComparison.OrdinalIgnoreCase)) return false;
        var now = DateTime.UtcNow;
        if (_recentPopups.TryGetValue(url, out var last) && (now - last).TotalSeconds < 1.5) return false;
        _recentPopups[url] = now;
        _childWindows.RemoveAll(w => w.IsDisposed);
        return _childWindows.Count < MaxChildWindows;
    }

    private void OpenVipWindow(string url, bool canShowVip)
    {
        if (!ShouldHandlePopup(url)) return;
        var child = new VipForm(_config);
        child.OnPopup = u => OpenVipWindow(u, canShowVip);
        _ = child.InitializeAsync(url, canShowVip);
        child.Show();
        _childWindows.Add(child);
    }
}
