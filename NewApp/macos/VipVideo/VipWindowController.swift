import Cocoa
import WebKit

/// VIP 解析子窗口：加载目标站点并注入 VIP 浮层 UI
final class VipWindowController: NSWindowController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {

    /// 供 AppDelegate 读取当前 URL（菜单"在浏览器中打开"）
    final class VipPanel: NSWindow {
        var currentUrl: String?
    }

    var onPopup: ((String) -> Void)?
    var onClosed: (() -> Void)?

    private let configStore: ConfigStore
    private var webView: WKWebView!
    private var canShowVip: Bool = true
    private var injected = false

    private let targetUrlKey = "targetUrl"

    init(configStore: ConfigStore) {
        self.configStore = configStore
        let window = VipPanel(
            contentRect: NSRect(x: 0, y: 0, width: 1200, height: 800),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered, defer: false
        )
        window.title = "VIP Video"
        window.center()
        super.init(window: window)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not implemented") }

    override func close() {
        onClosed?()
        super.close()
    }

    func load(url: String, canShowVip: Bool) {
        self.canShowVip = canShowVip
        (window as? VipPanel)?.currentUrl = url
        if webView == nil { setupWebView() }
        let effective = RequestInterceptor.shared.interceptURL(url)
        guard let target = URL(string: effective) else { return }
        webView.load(URLRequest(url: target))
    }

    /// 供应用菜单调用：刷新 / 后退当前子窗口页面
    func reloadContent() { webView?.reload() }
    func goBackContent() { webView?.goBack() }

    private func setupWebView() {
        guard let contentView = window?.contentView else { return }

        let config = WKWebViewConfiguration()
        config.allowsAirPlayForMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.javaScriptCanOpenWindowsAutomatically = true

        let intercept = RequestInterceptor.shared
        config.setURLSchemeHandler(intercept, forURLScheme: "viphttp")
        config.setURLSchemeHandler(intercept, forURLScheme: "vips")

        let list = (configStore.vlistData["list"] as? [[String: Any]]) ?? []
        let source = vipInjectSource()
        let initScript = BrowserIdentity.contentInitScript(vipInjectSource: source, list: list, canShowVip: canShowVip)
        config.userContentController.addUserScript(initScript)
        config.userContentController.add(self, name: "vipExternal")

        webView = WKWebView(frame: contentView.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        BrowserIdentity.apply(to: webView)
        contentView.addSubview(webView)
    }

    private func vipInjectSource() -> String {
        if let url = Bundle.main.url(forResource: "vip-inject", withExtension: "js", subdirectory: "web"),
           let s = try? String(contentsOf: url, encoding: .utf8) {
            return s
        }
        return ""
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if let body = message.body as? [String: Any], let url = body["url"] as? String {
            AppDelegate.shared?.openExternal(url)
        }
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        (window as? VipPanel)?.currentUrl = webView.url?.absoluteString
        if !injected {
            injected = true
            // 兜底再注入一次（初始化脚本已注入，这里确保 DOM 已存在）
            let list = (configStore.vlistData["list"] as? [[String: Any]]) ?? []
            let js = BrowserIdentity.vipConfigScript(list: list, canShowVip: canShowVip)
            webView.evaluateJavaScript(js)
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { }

    // MARK: - WKUIDelegate：弹窗递归开新子窗

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url?.absoluteString else { return nil }
        onPopup?(url)
        return nil
    }
}
