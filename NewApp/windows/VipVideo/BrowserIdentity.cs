namespace VipVideo;

/// <summary>浏览器身份伪装：等价 browserIdentity.js / child_preload.js 的 UA 与 Client Hints</summary>
public static class BrowserIdentity
{
    public const string ChromeVersion = "153.0.0.0";
    public const string ChromeMajor = "153";
    public const string SafariUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36";

    /// <param name="listJson">vlist.list 的 JSON 数组文本</param>
    /// <param name="canShowVip">是否显示 VIP 浮层</param>
    public static string BuildVipConfigScript(string listJson, bool canShowVip)
    {
        // 用普通拼接，避免 C# 插值原始字符串中 {{ }} 与 JS 对象大括号的歧义
        return "window.__VIP_CONFIG__ = {"
            + "list: " + listJson + ","
            + "canShowVip: " + (canShowVip ? "true" : "false") + ","
            + "platform: \"Windows\","
            + "chromeMajor: \"" + ChromeMajor + "\","
            + "chromeVersion: \"" + ChromeVersion + "\""
            + "};";
    }

    public static string BuildChildBridgeScript()
    {
        return "window.__VIP_CHILD__ = {"
            + "openExternal: function (url) {"
            + "if (window.chrome && window.chrome.webview) {"
            + "window.chrome.webview.postMessage({ type: 'vipExternal', url: url });"
            + "}"
            + "}"
            + "};";
    }
}
