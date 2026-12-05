import Cocoa

/// 系统托盘（等价 Electron Tray + 右键菜单 + 单击/双击显示主窗）
final class TrayManager: NSObject, NSMenuDelegate {

    var onOpenMainWindow: (() -> Void)?
    var onOpenActiveInBrowser: (() -> Void)?
    var onQuit: (() -> Void)?

    private let statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    private let contextMenu = NSMenu()

    override init() {
        super.init()
        if let button = statusItem.button {
            // 迁移自 Electron 版的托盘图标 iconStatus@2x.png（32x32 像素 = 16x16 逻辑点 @2x）
            var trayImage: NSImage?
            if let url = Bundle.main.url(forResource: "iconStatus@2x", withExtension: "png") {
                trayImage = NSImage(contentsOf: url)
            }
            if trayImage == nil {
                trayImage = NSImage(named: "iconStatus@2x")
            }
            if let image = trayImage {
                // 32x32 像素的 @2x 图，按 16x16 逻辑点显示；
                // 保留原始彩色，不能设为 template（否则变黑白剪影，与原版 Electron 不一致）
                image.size = NSSize(width: 16, height: 16)
                image.isTemplate = false
                button.image = image
            } else {
                let symbol = NSImage(systemSymbolName: "play.circle", accessibilityDescription: "VipVideo")
                symbol?.isTemplate = true
                button.image = symbol
            }
            button.toolTip = "VipVideo"
        }

        contextMenu.delegate = self
        let showItem = NSMenuItem(title: "显示主窗口", action: #selector(showMainWindow), keyEquivalent: "")
        let browserItem = NSMenuItem(title: "在浏览器中打开当前页", action: #selector(openInBrowser), keyEquivalent: "")
        let quitItem = NSMenuItem(title: "退出", action: #selector(quit), keyEquivalent: "q")
        [showItem, browserItem, quitItem].forEach { $0.target = self }
        contextMenu.addItem(showItem)
        contextMenu.addItem(browserItem)
        contextMenu.addItem(NSMenuItem.separator())
        contextMenu.addItem(quitItem)
        statusItem.menu = nil // macOS 手动弹菜单，避免 Now Playing 干扰
        installClickHandler()
    }

    @objc private func showMainWindow() { onOpenMainWindow?() }
    @objc private func openInBrowser() { onOpenActiveInBrowser?() }
    @objc private func quit() { onQuit?() }

    // 单击 / 双击都显示主窗口
    func menuWillOpen(_ menu: NSMenu) { }

    func installClickHandler() {
        statusItem.button?.target = self
        statusItem.button?.action = #selector(statusItemClicked)
        statusItem.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
    }

    @objc private func statusItemClicked() {
        guard let event = NSApp.currentEvent else { return }
        if event.type == .rightMouseUp {
            // 用非弃用 API 弹出菜单；positioning:nil 让菜单出现在鼠标位置
            if let button = statusItem.button {
                contextMenu.popUp(positioning: nil, at: NSPoint(x: 0, y: button.bounds.height), in: button)
            }
        } else {
            onOpenMainWindow?()
        }
    }
}
