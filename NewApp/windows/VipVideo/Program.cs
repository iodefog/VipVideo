using System.Runtime.InteropServices;

namespace VipVideo;

internal static class Program
{
    // Per-Monitor v2 DPI 感知上下文句柄（值为 -4）。在任何窗口创建前用原生 API 设置，
    // 比 Application.SetHighDpiMode / manifest 更早、更可靠，避免窗口被系统 DPI 虚拟化
    // 成很小尺寸（用户反馈的"窗口只有一小块"）。
    private static readonly IntPtr DpiAwarenessPerMonitorV2 = new(-4);

    // 单实例：命名 Mutex（Local\ 前缀限定当前用户会话）。第二个进程检测到已存在时，
    // 广播自定义消息请已有实例激活窗口，然后自己退出，避免重复启动多个应用。
    private const string SingleInstanceMutexName = @"Local\VipVideo_SingleInstance";
    private static Mutex? _singleInstanceMutex;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessage(string lpString);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    private static readonly IntPtr HWND_BROADCAST = new(0xffff);

    [STAThread]
    private static void Main()
    {
        try { SetProcessDpiAwarenessContext(DpiAwarenessPerMonitorV2); }
        catch { /* 老系统不支持 PerMonitorV2，忽略，回退到系统默认 */ }

        // ---- 单实例检测 ----
        _singleInstanceMutex = new Mutex(true, SingleInstanceMutexName, out var createdNew);
        if (!createdNew)
        {
            // 已有一个实例在运行：通知它把窗口带到前台，然后本进程直接退出。
            var msg = RegisterWindowMessage("VipVideo_ActivateExisting");
            if (msg != 0)
                PostMessage(HWND_BROADCAST, msg, IntPtr.Zero, IntPtr.Zero);
            return;
        }

        // ApplicationConfiguration.Initialize 仍会调用 SetHighDpiMode（由 csproj 的
        // ApplicationHighDpiMode 驱动）；此时进程 DPI 已设置，它会返回 false 被忽略，不冲突。
        ApplicationConfiguration.Initialize();

        var config = new ConfigStore();
        config.Initialize();

        var main = new MainForm(config);
        // 不能在 Application.Run 之前阻塞等待 WebView2 初始化：
        // EnsureCoreWebView2Async 依赖消息循环完成回调，提前 .GetResult() 会死锁（表现为无响应）。
        // 直接进入消息循环，由 MainForm 在 Shown 事件里异步初始化。
        Application.Run(main);

        // 正常退出时释放 Mutex（进程退出也会自动释放，这里显式释放更清晰）
        _singleInstanceMutex.ReleaseMutex();
        _singleInstanceMutex.Dispose();
        _singleInstanceMutex = null;
    }
}
