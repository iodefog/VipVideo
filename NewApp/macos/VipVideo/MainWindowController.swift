import Cocoa
import WebKit

/// 主窗口：底层内容 WebView（第三方站点）+ 上层透明 UI WebView（index.html 工具栏与浮层）
final class MainWindowController: NSWindowController, NSWindowDelegate {

    private let configStore: ConfigStore
    private var uiWebView: PassThroughWebView!
    private var contentWebView: WKWebView!
    private var bridge: HostBridge!
    private var toolbarHeight: CGFloat = 44
    private var isQuitting = false

    init(configStore: ConfigStore) {
        self.configStore = configStore
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        window.title = "VIP Video"
        window.center()
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 640, height: 480)
        super.init(window: window)
        window.delegate = self
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not implemented") }

    private var loaded = false

    func load() {
        guard !loaded else { return }
        loaded = true
        configStore.initialize()
        configStore.loadHistory()
        setupBridge()
        setupWebViews()
        loadUI()
        installMenuObserver()
    }

    override func showWindow(_ sender: Any?) {
        load()
        super.showWindow(sender)
    }

    // MARK: - 初始化

    private func setupBridge() {
        bridge = HostBridge(
            configStore: configStore,
            onToggleFullscreen: { [weak self] in
                self?.window?.toggleFullScreen(nil)
            },
            onOpenHistory: {
                AppDelegate.shared?.openHistoryWindow()
            },
            onOpenExternal: { url in
                AppDelegate.shared?.openExternal(url)
            },
            onNewWindow: { url, canShowVip in
                AppDelegate.shared?.openVipWindow(url, canShowVip: canShowVip)
            },
            onActiveUrl: { url in
                AppDelegate.shared?.setActivePageUrl(url)
            }
        )
        bridge.onInteractiveRects = { [weak self] rects in
            self?.uiWebView?.setInteractiveRects(rects)
        }
        bridge.onToolbarHeight = { [weak self] height in
            self?.setToolbarHeight(height)
        }
    }

    private func setupWebViews() {
        guard let contentView = window?.contentView else { return }
        contentView.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(contentViewFrameDidChange),
            name: NSView.frameDidChangeNotification,
            object: contentView
        )

        // ---------- 内容 WebView（底层，铺满窗口） ----------
        let contentConfig = WKWebViewConfiguration()
        contentConfig.allowsAirPlayForMediaPlayback = true
        contentConfig.mediaTypesRequiringUserActionForPlayback = []
        contentConfig.preferences.javaScriptCanOpenWindowsAutomatically = true
        // UA 由 BrowserIdentity.apply 用 customUserAgent 完整设置；
        // 设置 customUserAgent 后 applicationNameForUserAgent 会被忽略，这里不再重复设置。

        let intercept = RequestInterceptor.shared
        contentConfig.setURLSchemeHandler(intercept, forURLScheme: "viphttp")
        contentConfig.setURLSchemeHandler(intercept, forURLScheme: "vips")

        // 内容页注入脚本必须在创建前配置（configuration 是 copy）
        let list = (configStore.vlistData["list"] as? [[String: Any]]) ?? []
        let contentScript = BrowserIdentity.contentInitScript(
            vipInjectSource: vipInjectSource(),
            list: list,
            canShowVip: false  // 主内容区不显示 VIP 浮层（由 UI 层控制）
        )
        contentConfig.userContentController.addUserScript(contentScript)
        contentConfig.userContentController.add(bridge!, name: "vipExternal")

        contentWebView = WKWebView(frame: contentFrame(in: contentView.bounds), configuration: contentConfig)
        contentWebView.autoresizingMask = []
        contentWebView.navigationDelegate = self
        contentWebView.uiDelegate = self
        BrowserIdentity.apply(to: contentWebView)
        contentView.addSubview(contentWebView)

        // ---------- UI WebView（上层透明，承载工具栏与浮层） ----------
        let uiConfig = WKWebViewConfiguration()
        uiConfig.preferences.javaScriptCanOpenWindowsAutomatically = false
        let hostScript = WKUserScript(source: bridge.hostScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        uiConfig.userContentController.addUserScript(hostScript)
        uiConfig.userContentController.add(bridge!, name: "nativeBridge")

        uiWebView = PassThroughWebView(frame: contentView.bounds, configuration: uiConfig)
        uiWebView.autoresizingMask = [.width, .height]
        // macOS WKWebView 透明背景：用 layer 背景色而非 KVC（避免 NSUnknownKeyException 崩溃）
        uiWebView.wantsLayer = true
        uiWebView.layer?.backgroundColor = NSColor.clear.cgColor
        uiWebView.setValue(false, forKey: "drawsBackground")
        uiWebView.navigationDelegate = self
        contentView.addSubview(uiWebView) // 后添加，位于上层

        bridge.attach(uiWebView: uiWebView, contentWebView: contentWebView)
        applyWebViewFrames()
    }

    @objc private func contentViewFrameDidChange() {
        applyWebViewFrames()
    }

    private func setToolbarHeight(_ height: CGFloat) {
        let next = max(0, ceil(height))
        guard abs(next - toolbarHeight) >= 1 else { return }
        toolbarHeight = next
        uiWebView?.toolbarHeight = next
        applyWebViewFrames()
    }

    private func contentFrame(in bounds: NSRect) -> NSRect {
        let reserved = min(toolbarHeight, bounds.height)
        return NSRect(x: 0, y: reserved, width: bounds.width, height: max(0, bounds.height - reserved))
    }

    private func applyWebViewFrames() {
        guard let bounds = window?.contentView?.bounds else { return }
        contentWebView?.frame = contentFrame(in: bounds)
        uiWebView?.frame = bounds
    }

    private func loadUI() {
        guard let url = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "web")
                ?? Bundle.main.url(forResource: "index", withExtension: "html") else {
            NSLog("[VipVideo] index.html not found in bundle")
            return
        }
        uiWebView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    }

    func loadUrl(_ url: String, title: String? = nil) {
        let effective = RequestInterceptor.shared.interceptURL(url)
        guard let target = URL(string: effective) else { return }
        contentWebView.load(URLRequest(url: target))
        AppDelegate.shared?.setActivePageUrl(url)
    }

    /// 供应用菜单调用：刷新 / 后退当前内容页
    func reloadContent() { contentWebView?.reload() }
    func goBackContent() { contentWebView?.goBack() }

    private func vipInjectSource() -> String {
        if let url = Bundle.main.url(forResource: "vip-inject", withExtension: "js", subdirectory: "web"),
           let s = try? String(contentsOf: url, encoding: .utf8) {
            return s
        }
        return ""
    }

    private func installMenuObserver() {
        NotificationCenter.default.addObserver(
            forName: .vipOpenDevTools, object: nil, queue: .main
        ) { [weak self] _ in
            guard let self = self else { return }
            if #available(macOS 13.3, *) {
                self.contentWebView.isInspectable = true
            }
            // 让 WebView 成为第一响应者后主动请求弹出检查器。
            // showWebInspector: 是 WebKit 的私有 selector，不响应时静默失败，
            // 此时 isInspectable 已开启，用户仍可在页面右键"检查元素"。
            self.window?.makeFirstResponder(self.contentWebView)
            NSApp.sendAction(Selector(("showWebInspector:")), to: nil, from: self.contentWebView)
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if isQuitting { return true }
        let alert = NSAlert()
        alert.messageText = "关闭 VipVideo"
        alert.informativeText = "请选择退入后台继续运行，还是直接退出 App。"
        alert.addButton(withTitle: "退入后台")
        alert.addButton(withTitle: "直接退出")
        alert.addButton(withTitle: "取消")
        switch alert.runModal() {
        case .alertFirstButtonReturn:
            sender.orderOut(nil)
        case .alertSecondButtonReturn:
            isQuitting = true
            NSApp.terminate(nil)
        default:
            break
        }
        return false
    }

    override func close() {
        window?.orderOut(nil)
    }
}

// MARK: - WKNavigationDelegate

extension MainWindowController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === contentWebView, let url = webView.url?.absoluteString {
            bridge.emit(channel: "webview:did-finish-load", payload: nil)
            bridge.emit(channel: "webview:did-navigate", payload: ["url": url, "canGoBack": webView.canGoBack])
            bridge.emit(channel: "webview:page-title-updated", payload: ["title": webView.title ?? ""])
            bridge.emit(channel: "webview:dom-ready", payload: nil)
        } else if webView === uiWebView {
            // UI 加载完成后，推送初始数据（renderer 的 ipcRenderer.on 此时已注册）
            bridge.emit(channel: "vlist-data", payload: configStore.vlistData)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === contentWebView else { return }
        bridge.emit(channel: "webview:did-fail-load", payload: [
            "errorCode": (error as NSError).code,
            "errorDescription": error.localizedDescription
        ])
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard webView === contentWebView else { decisionHandler(.allow); return }
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }
        let original = url.absoluteString
        let effective = RequestInterceptor.shared.interceptURL(original)
        if effective != original, let target = URL(string: effective) {
            // 需要改写请求头：取消原导航，用自定义 scheme 重新加载
            decisionHandler(.cancel)
            contentWebView.load(URLRequest(url: target))
            return
        }
        if original.hasPrefix("http") {
            AppDelegate.shared?.setActivePageUrl(original)
            // did-navigate 由 didFinish 统一发出；这里再发一次会让导航事件翻倍，
            // 快速切换时触发多余的历史写盘与 UI 更新，故去掉。
        }
        decisionHandler(.allow)
    }
}

// MARK: - WKUIDelegate（弹窗接管）

extension MainWindowController: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url?.absoluteString else { return nil }
        let canVip = configStore.isVipPlatformUrl(url)
        AppDelegate.shared?.openVipWindow(url, canShowVip: canVip)
        return nil
    }
}
