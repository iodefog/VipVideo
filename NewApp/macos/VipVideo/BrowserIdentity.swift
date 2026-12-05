import Foundation
import WebKit

/// 浏览器身份伪装：等价原 browserIdentity.js + child_preload.js 的 UA / Client Hints
enum BrowserIdentity {

    static let chromeVersion = "153.0.0.0"
    static let chromeMajor = "153"
    static let safariUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36"

    /// 给 WKWebView 设置伪装 UA（等价 session.setUserAgent）
    static func apply(to webView: WKWebView) {
        webView.customUserAgent = safariUA
    }

    /// 给 WKWebView 注入 __VIP_CONFIG__（UAData 伪装由 vip-inject.js 完成）
    static func vipConfigScript(list: [[String: Any]], canShowVip: Bool) -> String {
        let json = jsonString(list)
        return """
        window.__VIP_CONFIG__ = {
          list: \(json),
          canShowVip: \(canShowVip ? "true" : "false"),
          platform: "macOS",
          chromeMajor: "\(chromeMajor)",
          chromeVersion: "\(chromeVersion)"
        };
        """
    }

    /// 内容页初始化脚本：__VIP_CHILD__ 桥 + vip-inject.js 全文 + 配置
    static func contentInitScript(
        vipInjectSource: String,
        list: [[String: Any]],
        canShowVip: Bool
    ) -> WKUserScript {
        let childBridge = """
        window.__VIP_CHILD__ = {
          openExternal: function (url) {
            window.webkit.messageHandlers.vipExternal.postMessage({ url: url });
          }
        };
        """
        let source = vipConfigScript(list: list, canShowVip: canShowVip)
            + "\n" + childBridge + "\n" + vipInjectSource
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: false)
    }

    static func jsonString(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: []),
              let s = String(data: data, encoding: .utf8) else { return "[]" }
        return s
    }
}
