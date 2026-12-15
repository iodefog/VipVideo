import Foundation
import WebKit

/// 原生桥接：把 window.nativeHost.call(channel, payload) 分发到原生实现
/// 并向 UI WebView 推送 on(channel, handler) 事件
final class HostBridge: NSObject, WKScriptMessageHandler {

    private let configStore: ConfigStore
    weak var uiWebView: WKWebView?
    weak var contentWebView: WKWebView?

    private let onToggleFullscreen: () -> Void
    private let onOpenHistory: () -> Void
    private let onOpenExternal: (String) -> Void
    private let onNewWindow: (String, Bool) -> Void
    private let onActiveUrl: (String) -> Void

    /// UI 浮层交互矩形上报回调
    var onInteractiveRects: (([[String: CGFloat]]) -> Void)?
    var onToolbarHeight: ((CGFloat) -> Void)?
    /// 从历史记录点击加载 URL 的回调（历史窗口用）
    var onLoadUrlFromHistory: ((String, String) -> Void)?
    private var fullscreen = false

    init(
        configStore: ConfigStore,
        onToggleFullscreen: @escaping () -> Void,
        onOpenHistory: @escaping () -> Void,
        onOpenExternal: @escaping (String) -> Void,
        onNewWindow: @escaping (String, Bool) -> Void,
        onActiveUrl: @escaping (String) -> Void
    ) {
        self.configStore = configStore
        self.onToggleFullscreen = onToggleFullscreen
        self.onOpenHistory = onOpenHistory
        self.onOpenExternal = onOpenExternal
        self.onNewWindow = onNewWindow
        self.onActiveUrl = onActiveUrl
        super.init()
        // 菜单动作（刷新/后退/全屏）统一由此转发，复用 channel 逻辑与状态同步
        NotificationCenter.default.addObserver(
            self, selector: #selector(handleMenuAction(_:)), name: .vipMenuAction, object: nil)
    }

    @objc private func handleMenuAction(_ note: Notification) {
        guard let channel = note.object as? String else { return }
        handleCall(channel: channel, payload: nil) { _, _ in }
    }

    func attach(uiWebView: WKWebView, contentWebView: WKWebView) {
        self.uiWebView = uiWebView
        self.contentWebView = contentWebView
    }

    /// 注入到 UI WebView 的 window.nativeHost 脚本
    var hostScript: String {
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "2.0.0"
        let updateUrl = "https://pan.baidu.com/s/1wcpReZs2-UG71g1idPyPmA?pwd=nkye"
        let escapedUpdate = updateUrl.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        return """
        (function () {
          var pending = {};
          var seq = 0;
          var listeners = {};

          function call(channel, payload) {
            return new Promise(function (resolve, reject) {
              var id = ++seq;
              pending[id] = { resolve: resolve, reject: reject };
              window.webkit.messageHandlers.nativeBridge.postMessage({
                type: 'call', id: id, channel: channel, payload: payload || null
              });
            });
          }
          function on(channel, handler) {
            if (!listeners[channel]) listeners[channel] = {};
            var id = ++seq;
            listeners[channel][id] = handler;
            return function () { delete listeners[channel][id]; };
          }
          function emit(channel, payload) {
            var bucket = listeners[channel];
            if (!bucket) return;
            Object.keys(bucket).forEach(function (k) {
              try { bucket[k](payload); } catch (e) { console.error('nativeHost listener error', e); }
            });
          }
          window.addEventListener('nativeEvent', function (e) {
            var d = e.detail || {};
            emit(d.channel, d.payload);
          });
          window.addEventListener('nativeResult', function (e) {
            var d = e.detail || {};
            var p = pending[d.id];
            if (!p) return;
            delete pending[d.id];
            if (d.error) p.reject(d.error); else p.resolve(d.result);
          });
          window.nativeHost = {
            version: '\(version)',
            updateUrl: '\(escapedUpdate)',
            call: call,
            on: on
          };
        })();
        """
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == "vipExternal" {
            if let body = message.body as? [String: Any], let url = body["url"] as? String {
                onOpenExternal(url)
            }
            return
        }
        guard message.name == "nativeBridge",
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }

        if type == "call" {
            let id = body["id"] as? Int ?? 0
            let channel = body["channel"] as? String ?? ""
            let payload = body["payload"]
            handleCall(channel: channel, payload: payload) { [weak self] result, error in
                self?.resolveCall(id: id, result: result, error: error)
            }
        }
    }

    // MARK: - Channel 分发

    private func handleCall(channel: String, payload: Any?, completion: @escaping (Any?, String?) -> Void) {
        switch channel {

        case "get-vlist-data":
            configStore.reloadVlist()
            emit(channel: "vlist-data", payload: configStore.vlistData)
            completion(nil, nil)

        case "get-vlist-content":
            emit(channel: "vlist-content", payload: configStore.vlistJsonContent)
            completion(nil, nil)

        case "get-default-vlist-content":
            emit(channel: "default-vlist-content", payload: configStore.defaultVlistContent())
            completion(nil, nil)

        case "save-vlist-content":
            let content = payload as? String ?? ""
            if let err = configStore.saveVlistContent(content) {
                emit(channel: "vlist-save-error", payload: err)
            } else {
                emit(channel: "vlist-save-success", payload: nil)
            }
            completion(nil, nil)

        case "save-history":
            if let obj = payload as? [String: Any] {
                configStore.saveHistory(obj)
            } else if let url = payload as? String {
                configStore.saveHistory(["url": url])
            }
            completion(nil, nil)

        case "get-history":
            emit(channel: "history-data", payload: configStore.historyData)
            completion(nil, nil)

        case "clear-history":
            configStore.clearHistory()
            emit(channel: "history-cleared", payload: nil)
            completion(nil, nil)

        case "load-url":
            if let obj = payload as? [String: Any], let url = obj["url"] as? String {
                let title = obj["title"] as? String ?? ""
                if let callback = onLoadUrlFromHistory {
                    callback(url, title)
                } else {
                    emit(channel: "load-url-from-history", payload: obj)
                }
            }
            completion(nil, nil)

        case "open-history-window":
            onOpenHistory()
            completion(nil, nil)

        // UI 浮层交互矩形上报（用于点击穿透）
        case "ui:interactive-rects":
            if let arr = payload as? [[String: CGFloat]] {
                onInteractiveRects?(arr)
            }
            completion(nil, nil)

        case "ui:toolbar-height":
            if let obj = payload as? [String: Any], let n = obj["height"] as? NSNumber {
                onToolbarHeight?(CGFloat(truncating: n))
            }
            completion(nil, nil)

        // ---- 内容视图 ----
        case "webview:loadURL":
            if let obj = payload as? [String: Any], let url = obj["url"] as? String {
                DispatchQueue.main.async {
                    let effective = RequestInterceptor.shared.interceptURL(url)
                    guard let wv = self.contentWebView, let u = URL(string: effective) else { return }
                    wv.load(URLRequest(url: u))
                    self.onActiveUrl(url)
                }
            }
            completion(nil, nil)

        case "webview:goBack":
            DispatchQueue.main.async { self.contentWebView?.goBack() }
            completion(nil, nil)

        case "webview:reload":
            DispatchQueue.main.async { self.contentWebView?.reload() }
            completion(nil, nil)

        case "webview:insertCSS":
            if let obj = payload as? [String: Any], let css = obj["css"] as? String {
                let js = "var s=document.createElement('style');s.textContent=\(HostBridge.jsLiteral(css));document.head.appendChild(s);"
                DispatchQueue.main.async { self.contentWebView?.evaluateJavaScript(js) }
            }
            completion(nil, nil)

        case "webview:setAudioMuted":
            if let obj = payload as? [String: Any], let muted = obj["muted"] as? Bool {
                let js = "document.querySelectorAll('video,audio').forEach(function(m){m.muted=\(muted ? "true" : "false");});"
                DispatchQueue.main.async { self.contentWebView?.evaluateJavaScript(js) }
            }
            completion(nil, nil)

        case "webview:openDevTools":
            DispatchQueue.main.async {
                if #available(macOS 13.3, *) {
                    self.contentWebView?.isInspectable = true
                }
            }
            completion(nil, nil)

        case "webview:closeDevTools":
            completion(nil, nil)

        // ---- 窗口 / 系统 ----
        case "window:toggle-fullscreen":
            fullscreen.toggle()
            DispatchQueue.main.async {
                self.onToggleFullscreen()
                self.emit(channel: "app:fullscreen-changed", payload: self.fullscreen)
            }
            completion(nil, nil)

        case "app:quit":
            DispatchQueue.main.async { NSApp.terminate(nil) }
            completion(nil, nil)

        case "active-url-changed":
            if let url = payload as? String { onActiveUrl(url) }
            completion(nil, nil)

        case "create-new-window":
            var url: String?
            if let arr = payload as? [Any], let first = arr.first as? String {
                url = first
            } else if let obj = payload as? [String: Any], let u = obj["url"] as? String {
                url = u
            } else if let u = payload as? String {
                url = u
            }
            if let target = url {
                let canVip = configStore.isVipPlatformUrl(target)
                DispatchQueue.main.async { self.onNewWindow(target, canVip) }
            }
            completion(nil, nil)

        case "open-external":
            if let obj = payload as? [String: Any], let url = obj["url"] as? String {
                onOpenExternal(url)
            } else if let url = payload as? String {
                onOpenExternal(url)
            }
            completion(nil, nil)

        default:
            NSLog("[VipVideo] unknown bridge channel: \(channel)")
            completion(nil, "unknown channel: \(channel)")
        }
    }

    // MARK: - 结果回送

    private func resolveCall(id: Int, result: Any?, error: String?) {
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.uiWebView else { return }
            var detail: [String: Any] = ["id": id]
            if let err = error { detail["error"] = err }
            else { detail["result"] = result ?? NSNull() }
            let js = "window.dispatchEvent(new CustomEvent('nativeResult',{detail:\(HostBridge.jsonLiteral(detail))}));"
            webView.evaluateJavaScript(js)
        }
    }

    func emit(channel: String, payload: Any?) {
        DispatchQueue.main.async { [weak self] in
            guard let webView = self?.uiWebView else { return }
            var detail: [String: Any] = ["channel": channel]
            detail["payload"] = payload ?? NSNull()
            let js = "window.dispatchEvent(new CustomEvent('nativeEvent',{detail:\(HostBridge.jsonLiteral(detail))}));"
            webView.evaluateJavaScript(js)
        }
    }

    // MARK: - 工具

    private static func jsonLiteral(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: []),
              let s = String(data: data, encoding: .utf8) else { return "null" }
        return s
    }

    private static func jsLiteral(_ text: String) -> String {
        let escaped = text.replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: "\\n")
        return "'\(escaped)'"
    }
}
