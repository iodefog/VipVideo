import Cocoa

// 显式入口：纯代码 macOS app 的标准启动方式
let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
