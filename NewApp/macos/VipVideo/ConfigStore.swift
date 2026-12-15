import Foundation
import CommonCrypto

/// 配置与历史持久化：完全对应 Electron 版 main.js 的 vlist.json / history.json 逻辑
final class ConfigStore {

    // MARK: - 路径

    private let appSupport: URL = {
        let paths = NSSearchPathForDirectoriesInDomains(.applicationSupportDirectory, .userDomainMask, true)
        let base = URL(fileURLWithPath: paths.first ?? NSHomeDirectory())
        let dir = base.appendingPathComponent("VipVideo", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }()

    lazy var userVlistURL: URL = appSupport.appendingPathComponent("vlist.json")
    lazy var historyURL: URL = appSupport.appendingPathComponent("history.json")
    lazy var signatureURL: URL = appSupport.appendingPathComponent("vlist-default-signature.json")
    /// 上一次应用的默认 vlist 完整快照，作为三方合并的 base，用于识别"开发者删除的条目"
    lazy var appliedDefaultURL: URL = appSupport.appendingPathComponent("vlist-applied-default.json")
    lazy var backupsDir: URL = appSupport.appendingPathComponent("vlist-backups")
    lazy var editLogURL: URL = appSupport.appendingPathComponent("vlist-edit-log.json")

    /// 包内默认 vlist.json（位于 Resources/web/ 下）
    var defaultVlistURL: URL {
        Bundle.main.url(forResource: "vlist", withExtension: "json", subdirectory: "web")
            ?? Bundle.main.url(forResource: "vlist", withExtension: "json")
            ?? Bundle.main.bundleURL.appendingPathComponent("vlist.json")
    }

    // MARK: - vlist 数据

    private(set) var vlistData: [String: Any] = [:]
    private(set) var vlistJsonContent: String = ""

    func initialize() {
        ensureUserVlistExists()
        if let defaultContent = try? String(contentsOf: defaultVlistURL, encoding: .utf8) {
            repairMalformedVlistUrls(defaultContent: defaultContent)
            syncUserVlistWithDefault(defaultContent: defaultContent)
        }
        reloadVlist()
    }

    func reloadVlist() {
        let url = FileManager.default.fileExists(atPath: userVlistURL.path) ? userVlistURL : defaultVlistURL
        guard let content = try? String(contentsOf: url, encoding: .utf8),
              let data = parseJson(content) else {
            vlistData = ["list": [], "platformlist": []]
            vlistJsonContent = "{}"
            return
        }
        vlistJsonContent = content
        vlistData = data
    }

    func defaultVlistContent() -> String {
        (try? String(contentsOf: defaultVlistURL, encoding: .utf8))
            ?? "{\"list\": [], \"platformlist\": []}"
    }

    /// 保存用户配置（含备份 + 编辑日志），返回错误描述（nil 表示成功）
    func saveVlistContent(_ content: String) -> String? {
        guard let parsed = parseJson(content) else { return "JSON 格式错误" }

        // 备份旧配置
        try? FileManager.default.createDirectory(at: backupsDir, withIntermediateDirectories: true)
        if FileManager.default.fileExists(atPath: userVlistURL.path),
           let old = try? Data(contentsOf: userVlistURL) {
            let stamp = isoStamp()
            let backup = backupsDir.appendingPathComponent("vlist-\(stamp).json")
            try? old.write(to: backup)
            pruneBackups(limit: 10)
        }

        // 编辑日志
        var log: [[String: Any]] = []
        if let data = try? Data(contentsOf: editLogURL),
           let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] {
            log = arr
        }
        log.append(["time": ISO8601DateFormatter().string(from: Date()),
                    "lines": (parsed["list"] as? [Any])?.count ?? 0])
        if let data = try? JSONSerialization.data(withJSONObject: Array(log.suffix(50)), options: [.prettyPrinted]) {
            try? data.write(to: editLogURL)
        }

        do {
            try content.write(to: userVlistURL, atomically: true, encoding: .utf8)
            vlistData = parsed
            vlistJsonContent = content
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    // MARK: - 历史记录

    private(set) var historyData: [[String: Any]] = []

    func loadHistory() {
        guard let data = try? Data(contentsOf: historyURL),
              let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            historyData = []
            saveHistory()
            return
        }
        historyData = arr
    }

    /// 对应 Electron save-history：update=true 时补最近 60 秒同 requestedUrl 的记录
    func saveHistory(_ payload: [String: Any]) {
        let str = { (v: Any?) -> String in v as? String ?? "" }
        let requested = str(payload["url"])
        let final = str(payload["finalUrl"])
        let url = requested.isEmpty ? final : requested
        guard !url.isEmpty else { return }
        saveHistoryInternal(payload, url: url)
    }

    private func saveHistoryInternal(_ payload: [String: Any], url: String) {
        let str = { (v: Any?) -> String in v as? String ?? "" }
        let now = Date().timeIntervalSince1970 * 1000

        let requestedUrl = str(payload["requestedUrl"])
        if payload["update"] as? Bool == true, !requestedUrl.isEmpty {
            if let idx = historyData.firstIndex(where: {
                str($0["requestedUrl"]) == requestedUrl && now - (($0["timestamp"] as? Double) ?? 0) < 60000
            }) {
                var item = historyData[idx]
                item["finalUrl"] = str(payload["finalUrl"]).isEmpty ? (str(item["finalUrl"]).isEmpty ? url : str(item["finalUrl"])) : str(payload["finalUrl"])
                item["title"] = str(payload["title"]).isEmpty ? str(item["title"]) : str(payload["title"])
                item["line"] = str(payload["line"]).isEmpty ? str(item["line"]) : str(payload["line"])
                item["sourceUrl"] = str(payload["sourceUrl"]).isEmpty ? str(item["sourceUrl"]) : str(payload["sourceUrl"])
                item["updatedAt"] = now
                historyData[idx] = item
                saveHistory()
                return
            }
        }

        historyData.insert([
            "url": url,
            "title": str(payload["title"]).isEmpty ? "未知页面" : str(payload["title"]),
            "requestedUrl": str(payload["requestedUrl"]).isEmpty ? url : str(payload["requestedUrl"]),
            "finalUrl": str(payload["finalUrl"]),
            "sourceUrl": str(payload["sourceUrl"]),
            "line": str(payload["line"]),
            "kind": str(payload["kind"]),
            "timestamp": now
        ], at: 0)

        if historyData.count > 100 { historyData = Array(historyData.prefix(100)) }
        saveHistory()
    }

    /// 历史写盘串行队列：快速切换平台时会连续收到多条 save-history，
    /// 同步在主线程写盘会卡住 UI。主线程只负责把 historyData 序列化成快照（快），
    /// 实际文件写入丢到后台串行队列，既保证写入顺序不串，也不阻塞主线程。
    private let historyWriteQueue = DispatchQueue(label: "vipvideo.history.write")

    func saveHistory() {
        guard let data = try? JSONSerialization.data(withJSONObject: historyData, options: [.prettyPrinted]) else { return }
        historyWriteQueue.async { [weak self] in
            guard let self = self else { return }
            try? data.write(to: self.historyURL)
        }
    }

    func clearHistory() {
        historyData = []
        saveHistory()
    }

    // MARK: - VIP 判定

    func isVipPlatformUrl(_ url: String) -> Bool {
        guard let platforms = vlistData["platformlist"] as? [[String: Any]] else { return false }
        return platforms.contains { p in
            guard let base = p["url"] as? String, !base.isEmpty else { return false }
            return (url == base || url.hasPrefix(base)) && (p["canvip"] as? Int) == 1
        }
    }

    // MARK: - 私有工具

    private func ensureUserVlistExists() {
        guard !FileManager.default.fileExists(atPath: userVlistURL.path),
              FileManager.default.fileExists(atPath: defaultVlistURL.path) else { return }
        try? FileManager.default.copyItem(at: defaultVlistURL, to: userVlistURL)
    }

    private func parseJson(_ content: String) -> [String: Any]? {
        guard let data = content.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return obj
    }

    private func isoStamp() -> String {
        ISO8601DateFormatter().string(from: Date())
            .replacingOccurrences(of: ":", with: "-")
            .replacingOccurrences(of: ".", with: "-")
    }

    private func pruneBackups(limit: Int) {
        guard let files = try? FileManager.default.contentsOfDirectory(atPath: backupsDir.path).sorted(),
              files.count > limit else { return }
        for name in Array(files.prefix(files.count - limit)) {
            try? FileManager.default.removeItem(at: backupsDir.appendingPathComponent(name))
        }
    }

    private func repairMalformedVlistUrls(defaultContent: String) {
        guard let defaultData = parseJson(defaultContent),
              let userContent = try? String(contentsOf: userVlistURL, encoding: .utf8),
              var userData = parseJson(userContent),
              var list = userData["list"] as? [[String: Any]] else { return }

        var defaultsByName: [String: String] = [:]
        if let defaultList = defaultData["list"] as? [[String: Any]] {
            for item in defaultList {
                if let name = item["name"] as? String, let url = item["url"] as? String {
                    defaultsByName[name] = url
                }
            }
        }

        var repaired = 0
        for i in list.indices {
            guard let url = list[i]["url"] as? String, isBareDomain(url),
                  let name = list[i]["name"] as? String,
                  let good = defaultsByName[name], !isBareDomain(good) else { continue }
            list[i]["url"] = good
            repaired += 1
        }
        guard repaired > 0 else { return }

        if let raw = try? Data(contentsOf: userVlistURL) {
            try? FileManager.default.createDirectory(at: backupsDir, withIntermediateDirectories: true)
            try? raw.write(to: backupsDir.appendingPathComponent("vlist-preurlfix-\(isoStamp()).json"))
        }
        userData["list"] = list
        if let data = try? JSONSerialization.data(withJSONObject: userData, options: [.prettyPrinted]) {
            try? data.write(to: userVlistURL)
        }
    }

    private func isBareDomain(_ u: String) -> Bool {
        guard let url = URL(string: u) else { return false }
        let noQuery = (url.query ?? "").isEmpty
        let noPath = url.path.isEmpty || url.path == "/"
        return noQuery && noPath
    }

    /// 默认优先的三方合并：以新默认配置为主体，仅保留用户独有条目。
    ///
    /// 三方 = base（上次应用的默认快照）/ new（当前默认）/ user（用户配置）
    /// - 开发者新增（new 有、base 无）：用 new
    /// - 开发者删除（base 有、new 无）：删除
    /// - 开发者更改（base/new 同身份）：用 new 覆盖用户修改
    /// - 用户独有（base/new 都无、user 有）：保留
    /// - 用户删除了默认条目：以 new 为准恢复
    private func syncUserVlistWithDefault(defaultContent: String) {
        var previous: String?
        if let data = try? Data(contentsOf: signatureURL),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            previous = obj["signature"] as? String
        }

        let signature = sha256(defaultContent)
        let userContent = (try? String(contentsOf: userVlistURL, encoding: .utf8)) ?? ""
        guard let defaultData = parseJson(defaultContent),
              var userData = parseJson(userContent) else { return }

        // 读取 base 快照；首次运行（无快照）时把当前用户配置当作 base，
        // 这样升级前已存在的用户条目不会被误判为"用户独有"而重复保留。
        let baseData: [String: Any]
        if let baseContent = try? String(contentsOf: appliedDefaultURL, encoding: .utf8),
           let parsed = parseJson(baseContent) {
            baseData = parsed
        } else {
            baseData = userData
        }

        // 顶层字段：以默认为准（含数组），但保留用户独有的顶层键
        for (key, value) in defaultData { userData[key] = value }

        var changed = previous != signature
        for key in ["categorylist", "platformlist", "list"] {
            let baseItems = baseData[key] as? [[String: Any]] ?? []
            let newItems = defaultData[key] as? [[String: Any]] ?? []
            let userItems = userData[key] as? [[String: Any]] ?? []

            let merged = mergeVlistArray(baseItems: baseItems, newItems: newItems, userItems: userItems, key: key)
            if canonicalJSON(userData[key] ?? []) != canonicalJSON(merged) { changed = true }
            userData[key] = merged
        }

        if changed {
            try? FileManager.default.createDirectory(at: backupsDir, withIntermediateDirectories: true)
            if let raw = try? Data(contentsOf: userVlistURL) {
                try? raw.write(to: backupsDir.appendingPathComponent("vlist-premerge-\(isoStamp()).json"))
            }
            if let data = try? JSONSerialization.data(withJSONObject: userData, options: [.prettyPrinted]) {
                try? data.write(to: userVlistURL, options: .atomic)
            }
        }

        // 更新 base 快照与签名（即使内容未变也记录，确保首次运行建立快照）
        if let baseBlob = try? JSONSerialization.data(withJSONObject: defaultData, options: [.prettyPrinted]) {
            try? baseBlob.write(to: appliedDefaultURL, options: .atomic)
        }
        let sigData = try? JSONSerialization.data(withJSONObject: [
            "signature": signature,
            "appliedAt": ISO8601DateFormatter().string(from: Date())
        ], options: [.prettyPrinted])
        try? sigData?.write(to: signatureURL)
    }

    /// 合并单个数组：new 为主体，保留 user 独有，剔除 base 已被开发者删除的条目。
    private func mergeVlistArray(baseItems: [[String: Any]], newItems: [[String: Any]],
                                  userItems: [[String: Any]], key: String) -> [[String: Any]] {
        var result: [[String: Any]] = []
        var seen = Set<String>()
        var seenNames = Set<String>()

        func appendIfNew(_ item: [String: Any]) {
            let ks = Set(keys(of: item, arrayKey: key))
            guard !ks.isEmpty, !ks.contains(where: { seen.contains($0) }) else { return }
            if let name = item["name"] as? String, !name.isEmpty {
                guard !seenNames.contains(name) else { return }
                seenNames.insert(name)
            }
            result.append(item)
            ks.forEach { seen.insert($0) }
        }

        // 1) 新默认全部加入（以我的为准）
        for item in newItems { appendIfNew(item) }

        // 2) 用户条目：仅保留既不在 base、也不在 new 中的（用户独有）
        let newKeys = Set(newItems.flatMap { keys(of: $0, arrayKey: key) })
        let baseKeys = Set(baseItems.flatMap { keys(of: $0, arrayKey: key) })
        for item in userItems {
            let ks = keys(of: item, arrayKey: key)
            guard !ks.isEmpty, !ks.contains(where: { newKeys.contains($0) || baseKeys.contains($0) }) else { continue }
            appendIfNew(item)
        }
        return result
    }

    private func canonicalJSON(_ value: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]),
              let s = String(data: data, encoding: .utf8) else { return "" }
        return s
    }

    private func keys(of item: [String: Any], arrayKey: String) -> [String] {
        if arrayKey == "categorylist", let id = item["id"] { return ["id:\(id)"] }
        var result: [String] = []
        if let name = item["name"] { result.append("name:\(name)") }
        if let url = item["url"] { result.append("url:\(url)") }
        return result
    }

    private func sha256(_ text: String) -> String {
        guard let data = text.data(using: .utf8) else { return "" }
        var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        data.withUnsafeBytes { _ = CC_SHA256($0.baseAddress, CC_LONG(data.count), &hash) }
        return hash.map { String(format: "%02x", $0) }.joined()
    }
}
