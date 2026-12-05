import Cocoa
import WebKit

/// 透明覆盖在内容视图之上的 UI WebView。
///
/// 行为：
/// - 在"内容区域"（由 contentTopInset 指定，即底部工具栏之上的区域）默认让点击穿透到下层内容 WebView；
/// - 但 UI 上的浮层元素（VIP 按钮、返回按钮、弹框、输入框等）需要能接收点击。
///   这些元素由网页侧通过 `window.__vvInteractiveRects` 上报其实时屏幕矩形，
///   hitTest 时若点击点落在任一矩形内则正常响应，否则穿透。
/// - 底部工具栏区域始终响应。
final class PassThroughWebView: WKWebView {

    /// 内容区顶部高度坐标（AppKit 坐标，从底部算起）：工具栏高度
    var toolbarHeight: CGFloat = 44

    /// 网页侧上报的可交互浮层矩形（AppKit 坐标，窗口内容坐标系）
    private var interactiveRects: [NSRect] = []
    private let lock = NSLock()

    func setInteractiveRects(_ rects: [[String: CGFloat]]) {
        let parsed = rects.compactMap { d -> NSRect? in
            guard let x = d["x"], let y = d["y"], let w = d["w"], let h = d["h"] else { return nil }
            return NSRect(x: x, y: y, width: w, height: h)
        }
        lock.lock(); interactiveRects = parsed; lock.unlock()
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        // 工具栏区域：正常响应
        if point.y < toolbarHeight {
            return super.hitTest(point)
        }
        // 浮层元素区域：正常响应
        lock.lock()
        let rects = interactiveRects
        lock.unlock()
        for r in rects where r.contains(point) {
            return super.hitTest(point)
        }
        // 其余内容区：穿透到下层内容 WebView
        return nil
    }
}
