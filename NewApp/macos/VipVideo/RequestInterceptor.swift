import Foundation
import WebKit

/// 请求改写：替代 Electron 的 session.webRequest
///
/// WKWebView 不支持为 http/https 注册 WKURLSchemeHandler（macOS 11+ 会抛异常崩溃），
/// 因此用自定义 scheme viphttp/vips 代理目标站点的请求：
/// - 爱奇艺：补齐 sec-ch-ua 系列 Client Hints，避免站点判定浏览器版本过低
/// - 网易云：补齐 Referer/Origin/swimlane 请求头，并放宽 CORS 响应头
/// - 其他域名：原样转发
final class RequestInterceptor: NSObject, WKURLSchemeHandler {

    static let shared = RequestInterceptor()

    private let session: URLSession
    private var preflightHeaders: [String: String] = [:]
    private let lock = NSLock()
    /// 活跃的 scheme task（强引用）：start 时加入，回调完成或 stop 时移除。
    /// 保证异步回调期间 task 不被释放，且 stop 后不再调用 didReceive/didFinish。
    private var activeTasks = NSHashTable<AnyObject>(options: .strongMemory)

    private override init() {
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared
        self.session = URLSession(configuration: config)
        super.init()
    }

    // MARK: - WKURLSchemeHandler

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        // 强引用持有 task 直到回调结束，避免异步期间被释放后调用 didReceive 崩溃
        lock.lock()
        activeTasks.add(urlSchemeTask)
        lock.unlock()

        let schemeRequest = urlSchemeTask.request
        // 保留原始 viphttp URL：WKURLSchemeTask 要求 didReceive 的 response.url
        // 与请求 scheme 一致，否则 WKWebView 会抛 NSInternalInconsistencyException 崩溃。
        let schemeURL = schemeRequest.url
        guard let request = rewriteRequest(schemeRequest), request.url != nil, schemeURL != nil else {
            urlSchemeTask.didFailWithError(NSError(domain: "VipVideo", code: -1, userInfo: nil))
            removeActive(urlSchemeTask)
            return
        }

        let task = session.dataTask(with: request) { [weak self] data, response, error in
            guard let self = self else { return }
            guard self.isActive(urlSchemeTask) else { return }
            defer { self.removeActive(urlSchemeTask) }

            if let error = error {
                urlSchemeTask.didFailWithError(error)
                return
            }
            guard let http = response as? HTTPURLResponse else {
                urlSchemeTask.didFailWithError(NSError(domain: "VipVideo", code: -2, userInfo: nil))
                return
            }

            // 用原始 viphttp URL 重建 response，避免 scheme 不匹配崩溃；
            // CORS/请求头改写仍按还原后的真实 URL 判断。
            let rewritten = self.rewriteResponse(http, for: request, schemeURL: schemeURL!)
            urlSchemeTask.didReceive(rewritten)
            if let data = data { urlSchemeTask.didReceive(data) }
            urlSchemeTask.didFinish()
        }
        task.resume()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        removeActive(urlSchemeTask)
    }

    private func isActive(_ task: WKURLSchemeTask) -> Bool {
        lock.lock()
        let active = activeTasks.contains(task)
        lock.unlock()
        return active
    }

    private func removeActive(_ task: WKURLSchemeTask) {
        lock.lock()
        activeTasks.remove(task)
        lock.unlock()
    }

    // MARK: - 域名判断

    private func isNetease(_ host: String) -> Bool {
        host == "music.163.com" || host.hasSuffix(".music.163.com") ||
        host == "126.net" || host.hasSuffix(".126.net")
    }

    private func isIqiyi(_ host: String) -> Bool {
        host == "iqiyi.com" || host.hasSuffix(".iqiyi.com")
    }

    /// 把需要改写的 http(s) URL 转成自定义 scheme，交给 WKURLSchemeHandler 接管。
    ///
    /// 仅对网易云生效：网易云播放接口强依赖 Referer/Origin/swimlane 请求头，
    /// 必须经 URLSession 改写。爱奇艺不走代理——自定义 scheme 会改变页面 origin
    /// （https -> viphttp），导致 Cookie/CORS/前端协议检测异常（表现为"网络异常"）；
    /// 爱奇艺的浏览器版本伪装改用 native UA + JS userAgentData 注入实现。
    func interceptURL(_ url: String) -> String {
        guard let parsed = URL(string: url), let host = parsed.host else { return url }
        guard isNetease(host) else { return url }
        if url.hasPrefix("https://") { return "viphttp://" + String(url.dropFirst(8)) }
        if url.hasPrefix("http://") { return "viphttp://" + String(url.dropFirst(7)) }
        return url
    }

    /// 还原 viphttp/vips 为真实 URL，并按域名补齐请求头。
    func rewriteRequest(_ request: URLRequest) -> URLRequest? {
        guard let url = request.url else { return nil }

        var comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
        if comps?.scheme == "viphttp" { comps?.scheme = "https" }
        else if comps?.scheme == "vips" { comps?.scheme = "wss" }
        guard let realUrl = comps?.url, let host = realUrl.host else { return nil }

        var req = request
        req.url = realUrl

        if isNetease(host) {
            req.setValue("https://music.163.com/", forHTTPHeaderField: "Referer")
            req.setValue("https://music.163.com", forHTTPHeaderField: "Origin")
            req.setValue("51453-ckqqw", forHTTPHeaderField: "swimlane")
            req.setValue(BrowserIdentity.safariUA, forHTTPHeaderField: "User-Agent")

            if req.httpMethod == "OPTIONS",
               let acrh = req.value(forHTTPHeaderField: "Access-Control-Request-Headers") {
                lock.lock()
                preflightHeaders[realUrl.deletingQuery()] = acrh
                lock.unlock()
            }
        } else if isIqiyi(host) {
            let major = BrowserIdentity.chromeMajor
            let full = BrowserIdentity.chromeVersion
            req.setValue("\"Google Chrome\";v=\"\(major)\", \"Chromium\";v=\"\(major)\", \"Not_A Brand\";v=\"24\"", forHTTPHeaderField: "sec-ch-ua")
            req.setValue("?0", forHTTPHeaderField: "sec-ch-ua-mobile")
            req.setValue("\"macOS\"", forHTTPHeaderField: "sec-ch-ua-platform")
            req.setValue("\"Google Chrome\";v=\"\(full)\", \"Chromium\";v=\"\(full)\", \"Not_A Brand\";v=\"24.0.0.0\"", forHTTPHeaderField: "sec-ch-ua-full-version-list")
            req.setValue(BrowserIdentity.safariUA, forHTTPHeaderField: "User-Agent")

            // 关键：页面用 viphttp:// 加载，浏览器生成的 Referer/Origin 带非法 scheme，
            // 爱奇艺服务端会判定为网络异常。重写为正常 https 来源。
            req.setValue("https://\(host)/", forHTTPHeaderField: "Referer")
            req.setValue("https://\(host)", forHTTPHeaderField: "Origin")
        }

        return req
    }

    private func rewriteResponse(_ response: HTTPURLResponse, for request: URLRequest, schemeURL: URL) -> HTTPURLResponse {
        guard let url = request.url, isNetease(url.host ?? "") else {
            // 非网易云：仅重建 URL 为原始 scheme，避免 WKWebView 因 scheme 不匹配崩溃
            return HTTPURLResponse(url: schemeURL, statusCode: response.statusCode, httpVersion: "HTTP/1.1", headerFields: response.allHeaderFields as? [String: String]) ?? response
        }

        var headers = response.allHeaderFields as? [String: String] ?? [:]
        let origin = request.value(forHTTPHeaderField: "Origin") ?? "https://music.163.com"
        headers["Access-Control-Allow-Origin"] = origin
        headers["Access-Control-Allow-Credentials"] = "true"

        let key = url.deletingQuery()
        lock.lock()
        let requested = preflightHeaders.removeValue(forKey: key)
        lock.unlock()
        headers["Access-Control-Allow-Headers"] = requested ?? "nm-gcore-status, content-type, x-requested-with, authorization, origin, accept, referer, user-agent, cookie, sec-fetch-mode, sec-fetch-site, sec-fetch-dest"
        headers["Access-Control-Allow-Methods"] = "GET,POST,OPTIONS,HEAD"

        var vary = Set((headers["Vary"] ?? "").split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) })
        ["Origin", "Access-Control-Request-Headers", "Access-Control-Request-Method"].forEach { vary.insert($0) }
        headers["Vary"] = vary.joined(separator: ", ")

        return HTTPURLResponse(url: schemeURL, statusCode: response.statusCode, httpVersion: "HTTP/1.1", headerFields: headers) ?? response
    }
}

extension URL {
    func deletingQuery() -> String {
        var comps = URLComponents(url: self, resolvingAgainstBaseURL: false)
        comps?.query = nil
        return comps?.url?.absoluteString ?? absoluteString
    }
}
