import Cocoa
import WebKit

class AppDelegate: NSObject, NSApplicationDelegate {

    static var shared: AppDelegate!

    private var mainWindowController: MainWindowController?
    private var trayManager: TrayManager?
    private var historyWindowController: HistoryWindowController?
    private var vipWindowControllers: [VipWindowController] = []

    /// 当前活动页地址（供"在浏览器中打开"）
    private(set) var activePageUrl: String = ""

    /// 配置存储
    let configStore = ConfigStore()

    /// 弹窗去重（1.5 秒同 URL）
    private var recentPopups: [String: TimeInterval] = [:]
    private let popupDebounce: TimeInterval = 1.5

    func applicationDidFinishLaunching(_ notification: Notification) {
        AppDelegate.shared = self
        NSApp.setActivationPolicy(.regular)

        configStore.initialize()
        configStore.loadHistory()

        mainWindowController = MainWindowController(configStore: configStore)
        mainWindowController?.load()          // 显式加载，确保 WebView 初始化
        mainWindowController?.showWindow(nil)
        mainWindowController?.window?.makeKeyAndOrderFront(nil)

        trayManager = TrayManager()
        trayManager?.onOpenMainWindow = { [weak self] in
            self?.showMainWindow()
        }
        trayManager?.onOpenActiveInBrowser = { [weak self] in
            self?.openActiveInBrowser()
        }
        trayManager?.onQuit = {
            NSApp.terminate(nil)
        }

        // 应用级菜单：工具
        buildApplicationMenu()

        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        // mac 保留托盘常驻，不因窗口关闭退出
        return false
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { showMainWindow() }
        return true
    }

    // MARK: - 窗口管理

    func showMainWindow() {
        if let wc = mainWindowController, let window = wc.window {
            window.center()
            window.setIsVisible(true)
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else {
            mainWindowController = MainWindowController(configStore: configStore)
            mainWindowController?.showWindow(nil)
        }
    }

    func setActivePageUrl(_ url: String) {
        activePageUrl = url
    }

    func currentActiveUrl() -> String? {
        // 优先取聚焦的 VIP 子窗口地址
        if let focused = NSApp.keyWindow as? VipWindowController.VipPanel,
           let url = focused.currentUrl, url.hasPrefix("http") {
            return url
        }
        return activePageUrl.isEmpty ? nil : activePageUrl
    }

    func openActiveInBrowser() {
        guard let url = currentActiveUrl(), let target = URL(string: url) else {
            let alert = NSAlert()
            alert.messageText = "当前没有可打开的页面地址"
            alert.runModal()
            return
        }
        NSWorkspace.shared.open(target)
    }

    func openExternal(_ urlString: String) {
        guard urlString.lowercased().hasPrefix("http"), let url = URL(string: urlString) else { return }
        NSWorkspace.shared.open(url)
    }

    // MARK: - 历史窗口

    func openHistoryWindow() {
        if let wc = historyWindowController, wc.window?.isVisible == true {
            wc.window?.makeKeyAndOrderFront(nil)
            return
        }
        let wc = HistoryWindowController(configStore: configStore)
        wc.onLoadUrl = { [weak self] url, title in
            self?.mainWindowController?.loadUrl(url, title: title)
            self?.showMainWindow()
        }
        wc.showWindow(nil)
        historyWindowController = wc
    }

    // MARK: - VIP 子窗口

    /// 弹窗去重，返回 false 表示应拦截
    func shouldHandlePopup(_ url: String) -> Bool {
        guard url.lowercased().hasPrefix("http") else { return false }
        let now = Date().timeIntervalSince1970
        if let last = recentPopups[url], now - last < popupDebounce {
            return false
        }
        recentPopups[url] = now
        // 清理过期
        if recentPopups.count > 50 {
            recentPopups = recentPopups.filter { now - $0.value < popupDebounce }
        }
        // 最多 5 个子窗
        vipWindowControllers.removeAll { $0.window == nil || !($0.window?.isVisible ?? false) }
        if vipWindowControllers.count >= 5 {
            return false
        }
        return true
    }

    func openVipWindow(_ url: String, canShowVip: Bool) {
        guard shouldHandlePopup(url) else { return }
        let wc = VipWindowController(configStore: configStore)
        wc.onPopup = { [weak self] popupUrl in
            self?.openVipWindow(popupUrl, canShowVip: canShowVip)
        }
        wc.onClosed = { [weak self] in
            guard let self = self else { return }
            self.vipWindowControllers.removeAll { $0 === wc }
        }
        wc.load(url: url, canShowVip: canShowVip)
        wc.showWindow(nil)
        vipWindowControllers.append(wc)
    }

    // MARK: - 菜单

    private func buildApplicationMenu() {
        let mainMenu = NSMenu()

        let appItem = NSMenuItem()
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "隐藏 VipVideo", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出 VipVideo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = appMenu
        mainMenu.addItem(appItem)

        let editItem = NSMenuItem()
        let editMenu = NSMenu()
        editMenu.addItem(withTitle: "复制", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editItem.submenu = editMenu
        mainMenu.addItem(editItem)

        let toolsItem = NSMenuItem()
        let toolsMenu = NSMenu()
        toolsMenu.addItem(withTitle: "打开当前页面开发者工具", action: #selector(openActiveDevTools), keyEquivalent: "i")
        toolsMenu.item(withTitle: "打开当前页面开发者工具")?.keyEquivalentModifierMask = [.command, .shift]
        toolsMenu.addItem(withTitle: "在浏览器中打开当前页", action: #selector(openActiveInBrowserMenu), keyEquivalent: "o")
        toolsMenu.item(withTitle: "在浏览器中打开当前页")?.keyEquivalentModifierMask = [.command, .shift]
        toolsItem.submenu = toolsMenu
        mainMenu.addItem(toolsItem)

        let windowItem = NSMenuItem()
        let windowMenu = NSMenu()
        windowMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.miniaturize(_:)), keyEquivalent: "m")
        windowItem.submenu = windowMenu
        mainMenu.addItem(windowItem)

        NSApp.mainMenu = mainMenu
    }

    @objc private func openActiveDevTools() {
        // 由主窗口/子窗口自行处理，这里发通知
        NotificationCenter.default.post(name: .vipOpenDevTools, object: nil)
    }

    @objc private func openActiveInBrowserMenu() {
        openActiveInBrowser()
    }
}

extension Notification.Name {
    static let vipOpenDevTools = Notification.Name("vipOpenDevTools")
}
