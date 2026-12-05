import Cocoa
import WebKit

/// 历史记录窗口（加载 web/history.html）
final class HistoryWindowController: NSWindowController, WKNavigationDelegate {

    var onLoadUrl: ((String, String) -> Void)?

    private let configStore: ConfigStore
    private var webView: WKWebView!
    private var bridge: HostBridge!
    private var loaded = false

    init(configStore: ConfigStore) {
        self.configStore = configStore
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 800, height: 600),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        window.title = "操作记录"
        window.center()
        window.isReleasedWhenClosed = false
        super.init(window: window)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not implemented") }

    func load() {
        guard !loaded, let contentView = window?.contentView else { return }
        loaded = true

        bridge = HostBridge(
            configStore: configStore,
            onToggleFullscreen: {},
            onOpenHistory: {},
            onOpenExternal: { AppDelegate.shared?.openExternal($0) },
            onNewWindow: { url, canVip in AppDelegate.shared?.openVipWindow(url, canShowVip: canVip) },
            onActiveUrl: { AppDelegate.shared?.setActivePageUrl($0) }
        )
        bridge.onLoadUrlFromHistory = { [weak self] url, title in
            self?.onLoadUrl?(url, title)
            self?.window?.close()
        }

        let config = WKWebViewConfiguration()
        let hostScript = WKUserScript(source: bridge.hostScript, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        config.userContentController.addUserScript(hostScript)         // 创建前注入
        config.userContentController.add(bridge, name: "nativeBridge") // 创建前注册 handler

        webView = WKWebView(frame: contentView.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        contentView.addSubview(webView)
        bridge.attach(uiWebView: webView, contentWebView: webView)

        if let url = Bundle.main.url(forResource: "history", withExtension: "html", subdirectory: "web")
            ?? Bundle.main.url(forResource: "history", withExtension: "html") {
            webView.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
        }
    }

    override func showWindow(_ sender: Any?) {
        load()
        super.showWindow(sender)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // 页面加载完成后推送历史数据（此时 renderer 已注册监听）
        bridge.emit(channel: "history-data", payload: configStore.historyData)
    }
}
