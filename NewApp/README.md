# VipVideo 原生迁移版（A 方案）

用 **macOS Swift + WKWebView** / **Windows C# + WebView2** 替代 Electron，界面代码共用一份。
体积从 Electron 的 **100MB+ 安装 / 250MB 解压** 降到 **约 1MB（macOS） / 2–5MB（Windows）**，
因为不再打包 Chromium，而是使用系统自带 WebView。

> **状态**：macOS 版已实测可正常运行（界面、平台切换、VIP 浮层、返回按钮、内容加载均正常）。
> Windows 版已完成编译与架构验证，需在真实 Windows 机器上做运行实测。

---

## 与 Electron 版对齐的实现说明

迁移时逐项比对过 Electron 原版（main.js / renderer.js / index.html 等），关键对齐点：

| 项 | 实现方式 |
|---|---|
| 13 个 IPC channel | 全部在 `HostBridge`（Swift/C#）中实现，参数格式与 Electron 一致 |
| WebView 桥接 | `web/bridge.js` 模拟 `ipcRenderer`/`shell`/`<webview>`，`renderer.js` 仅改 3 处 |
| 界面分层 | 底层内容 WebView + 上层透明 UI WebView；`PassThroughWebView` + `ui-interaction.js` 实现浮层可点、内容区点击穿透 |
| 脚本注入时机 | macOS `WKWebView.configuration` 是创建时 copy，所有 userScript/handler 必须在创建**前**注入（已按此修正） |
| 应用入口 | 纯代码 Swift app 用显式 `main.swift` 设置 delegate（`@main` 在 swiftc 直接编译时不会正确设置 delegate，曾导致无窗口） |
| 内置配置 | `vlist.json` 位于 `Resources/web/`，`ConfigStore` 用 `subdirectory:"web"` 查找 |
| VIP 注入 | `vip-inject.js` 在 WebView 创建前作为 userScript 注入（子窗口同理） |
| 全屏/历史/多窗 | 事件推送与 Electron 对齐；子窗口关闭回调避免 5 窗上限卡死 |

一个仍在验证的能力：macOS 的网易云 CORS / 爱奇艺 `sec-ch-ua` 请求头改写（系统 WebView 不提供 Electron `webRequest` 等价 API，当前通过注入脚本 + 有限的 scheme 拦截实现，需实测）。

---

## 一、目录结构

```
NewApp/
├── web/                        # 共用前端（两个平台 100% 复用）
│   ├── index.html              # 主界面（工具栏 + 内容视图占位）
│   ├── history.html            # 历史记录窗口
│   ├── styles.css              # 主题与布局（原样复用）
│   ├── bridge.js               # 平台无关桥接层（模拟 Electron API）
│   ├── renderer.js             # 主界面逻辑（仅替换了 require('electron') 与 webview 来源）
│   ├── vip-inject.js           # 内容页注入脚本（VIP 浮层 + UA 伪装 + 多线路增强）
│   └── vlist.json              # 默认配置副本
├── shared/
│   ├── vlist.json              # 默认配置（站点分类 / 平台 / 解析线路）
│   ├── import-old-data.sh      # 旧数据导入说明
│   └── icons/                  # 从 Electron 版迁移的图标（单一来源）
│       ├── icon.icns           # macOS App 图标（Finder / Dock）
│       ├── icon.ico            # Windows 应用图标（Exe / 任务栏）
│       ├── icon.png            # 通用 PNG（512×512，备用 / 通知）
│       └── iconStatus@2x.png   # 系统托盘图标（32×32 = 16pt@2x）
├── macos/
│   ├── Package.swift
│   ├── build-mac.sh            # 构建 .app
│   └── VipVideo/               # Swift 源码
│       ├── AppDelegate.swift        # 生命周期 / 托盘 / 菜单 / 窗口管理
│       ├── MainWindowController.swift # 双 WebView 叠加 / 导航代理 / 弹窗接管
│       ├── HostBridge.swift         # JS↔原生 桥接分发
│       ├── RequestInterceptor.swift # 请求头 / CORS 改写
│       ├── BrowserIdentity.swift    # UA / Client Hints 伪装
│       ├── ConfigStore.swift        # vlist / history 持久化
│       ├── TrayManager.swift        # 托盘
│       ├── HistoryWindowController.swift
│       └── VipWindowController.swift
└── windows/
    ├── build-win.bat           # 构建 .exe
    └── VipVideo/               # C# 源码
        ├── VipVideo.csproj
        ├── Program.cs
        ├── MainForm.cs             # 主窗体 / 双 WebView / 请求改写 / 托盘
        ├── HostBridge.cs
        ├── BrowserIdentity.cs
        ├── ConfigStore.cs
        ├── HistoryForm.cs
        └── VipForm.cs
```

---

## 二、原项目功能清单（已全部迁移）

### 界面与布局
| 界面 | 说明 |
|---|---|
| 主窗口 1200×800 | 上部内容视图（第三方站点）+ 底部工具栏 |
| 工具栏 | 浏览组（‹ / 平台按钮横向滚动 / ›）、管理组（筛选 / 编辑 / 历史）、系统组（升级 + 版本号） |
| 动态 UI | 返回按钮、筛选浮层、编辑弹框 + 遮罩 + 确认框、保存 toast、VIP 拖拽按钮 + 线路面板 |
| 历史窗口 800×600 | 标题 + 返回 + 清空 + 三态列表（加载/空/列表），点击条目回跳 |
| VIP 子窗口 | 加载目标站点，注入 VIP 浮层（返回 / 线路 / 🌐 浏览器打开） |
| 托盘 | 单击/双击显示主窗，右键菜单（DevTools / 浏览器打开 / 退出） |

### 功能
| 模块 | 功能 |
|---|---|
| 浏览 | 平台按钮加载、左右滚动、分类筛选（8 类）、返回上一页、右滑返回、全屏切换 |
| VIP 解析 | 识别解析页 URL、抽取原始地址、21 条线路模板拼接、线路面板、VIP 按钮可拖拽 |
| 配置 | JSON 编辑弹框、校验 + 4 空格格式化、重置、备份（≤10 份）、编辑日志（≤50 条）、默认配置增量合并 |
| 历史 | 导航记录、60 秒同址去重、≤100 条、时间倒序、解析前/加载/最终三段 URL |
| 网络伪装 | UA / Client Hints（爱奇艺）、网易云 Referer/Origin/CORS 改写、媒体权限自动放行 |
| 系统 | 升级按钮（打开网盘链接）、DevTools、系统浏览器打开、弹窗去重（5 窗上限 / 1.5 秒） |

### 数据兼容
- 用户数据目录沿用 `VipVideo`（`~/Library/Application Support/VipVideo` / `%APPDATA%\VipVideo`），
  Electron 版的 `vlist.json`、`history.json` 可被原生版**直接复用**，无需转换。
- 配置增量合并、坏 URL 修复、签名机制全部等价迁移。

---

## 三、桥接协议（新增的中间层）

```
renderer.js / history.html
        │  window.ipcRenderer.send() / window.nativeBridge.webview
        ▼
   web/bridge.js  （平台无关适配器）
        │  window.nativeHost.call(channel, payload) -> Promise
        ▼
   原生 HostBridge（Swift / C#）
        │
        ├─ WKWebView / WebView2 导航、注入、DevTools
        ├─ ConfigStore 读写 vlist / history
        └─ 托盘、菜单、系统浏览器、子窗口
```

`bridge.js` 用状态缓存模拟了 Electron `<webview>` 的同步 API（`getURL` / `canGoBack` / `getTitle`），
因此 `renderer.js` 只改了 3 处：`require('electron')` → `window.nativeBridge`、两处 `getElementById('webview')` → `nativeBridge.webview`。

全部 channel 与原 Electron 版一一对应：
`get-vlist-data`、`get-vlist-content`、`get-default-vlist-content`、`save-vlist-content`、
`save-history`、`get-history`、`clear-history`、`load-url`、`open-history-window`、
`webview:loadURL/goBack/insertCSS/setAudioMuted/openDevTools/closeDevTools`、
`window:toggle-fullscreen`、`active-url-changed`、`create-new-window`、`open-external`、`vip:inject`。

---

## 四、构建（多架构）

### 一键构建并打包（推荐）

```bash
cd NewApp
chmod +x build-all.sh
./build-all.sh          # 逐个编译所有架构，并打包成 zip
./build-all.sh mac      # 仅 macOS 三个版本
./build-all.sh win      # 仅 Windows 两个版本
```

产物布局：
```
NewApp/dist/
├── build/
│   ├── mac-universal/VipVideo.app
│   ├── mac-arm64/VipVideo.app
│   ├── mac-x86_64/VipVideo.app
│   ├── win-x86/VipVideo.exe
│   └── win-x64/VipVideo.exe
└── packages/
    ├── VipVideo-<版本>-mac-universal.zip
    ├── VipVideo-<版本>-mac-arm64.zip
    ├── VipVideo-<版本>-mac-x86_64.zip
    ├── VipVideo-<版本>-win-x86.zip
    └── VipVideo-<版本>-win-x64.zip
```
zip 用 `ditto --norsrc --noextattr --noacl` 生成，不含 `__MACOSX` / `._` 垃圾文件。
未安装 dotnet 时脚本会自动跳过 Windows 并提示。

### macOS — Intel + Apple 芯片通用二进制

```bash
cd NewApp/macos
chmod +x build-mac.sh
./build-mac.sh              # 默认：Universal（x86_64 + arm64）
./build-mac.sh universal    # 同上
./build-mac.sh arm64        # 仅 Apple 芯片
./build-mac.sh x86_64       # 仅 Intel 芯片
# 产物: NewApp/dist/VipVideo.app
```
- 默认产出 **Universal 通用二进制**，一个 `.app` 同时跑在 Intel 和 Apple Silicon 上。
- 用 `lipo -create` 合并两个架构，验证：`lipo -archs dist/VipVideo.app/Contents/MacOS/VipVideo` → `x86_64 arm64`。
- 在任一种架构的 Mac 上都能交叉编译另一种架构（在 Apple 芯片上编 x86_64、在 Intel 上编 arm64 均可）。
- 产物体积：单架构约 700KB，Universal 约 1.1MB（含图标与 ad-hoc 签名）。
- 要求：Xcode Command Line Tools（`xcode-select --install`），部署目标 macOS 11+。

**关于"已损坏或不完整"提示**：构建脚本已自动做 ad-hoc 签名（`codesign --sign -`）并清除隔离属性（`xattr -cr`），本地构建的应用可直接双击打开。由于没有 Apple Developer ID 签名与公证，从网络下载或从其他机器拷贝后，Gatekeeper 可能仍提示"身份不明"——此时右键点击 app →「打开」，或在「系统设置 → 隐私与安全性」中点击「仍要打开」即可。zip 内的 app 已重新签名，解压后同样有效。

### Windows — 32位 + 64位（可在 Mac 上交叉编译）

先装 .NET 8 SDK（若未装）。brew cask 需要 sudo，可用官方脚本装到用户目录（无需 sudo）：
```bash
curl -fsSL https://dot.net/v1/dotnet-install.sh | bash -s -- --channel 8.0 --install-dir ~/.dotnet
```
构建脚本会自动探测 `PATH` 与 `~/.dotnet/dotnet`。

在 **macOS / Linux** 上交叉编译（无需 Windows 机器）：
```bash
cd NewApp/windows
chmod +x build-win.sh
./build-win.sh              # 同时构建 x86(32位) + x64(64位)
./build-win.sh x86          # 仅 32 位
./build-win.sh x64          # 仅 64 位
# 产物: NewApp/dist/win-x86/VipVideo.exe 与 NewApp/dist/win-x64/VipVideo.exe
```
- `.csproj` 已设置 `EnableWindowsTargeting=true`，允许在非 Windows 上编译 Windows 目标。
- exe 架构实测：`win-x86` = PE32 Intel 80386，`win-x64` = PE32+ x86-64。

在 **Windows 本机** 上构建：
```cmd
cd NewApp\windows
build-win.bat               # 同时构建 x86 + x64
build-win.bat x86           # 仅 32 位
build-win.bat x64           # 仅 64 位
```
- 采用框架依赖发布（`--self-contained false`），交叉编译不依赖 Windows 工具链。
- **目标机器必须安装两个运行时**（缺一不可，否则无法启动）：
  - **.NET 8 Desktop Runtime**：https://dotnet.microsoft.com/download/dotnet/8.0/runtime
  - **Microsoft Edge WebView2 Runtime**（常青版）：https://developer.microsoft.com/microsoft-edge/webview2/consumer/
    - 注意：WebView2 Runtime **并非所有 Windows 10/11 都预装**。若缺失，应用启动时会弹出提示并引导下载。
- 注意：32 位版本要求目标机装 **x86 版 .NET 8 运行时**，64 位版本装 x64 版（两者架构需匹配）。
- 运行方式：解压 zip 后必须**整个目录一起运行**（`VipVideo.exe` 依赖同目录的 `VipVideo.dll`、`Microsoft.Web.WebView2.*.dll` 和 `web/` 文件夹），不能只拷贝单独的 exe。

### 图标检验

Electron 版的 4 个图标已全部迁移到 `shared/icons/`，两个平台共用同一来源：

```bash
# macOS：构建后确认图标落地 + plist 配置
ls -lh NewApp/dist/VipVideo.app/Contents/Resources/icon.icns \
      NewApp/dist/VipVideo.app/Contents/Resources/iconStatus@2x.png
/usr/libexec/PlistBuddy -c "Print :CFBundleIconFile" NewApp/dist/VipVideo.app/Contents/Info.plist
sips -g pixelWidth -g pixelHeight NewApp/dist/VipVideo.app/Contents/Resources/iconStatus@2x.png
iconutil -c iconset -o /tmp/check.iconset NewApp/shared/icons/icon.icns   # 能展开即有效

# Windows：确认 exe 图标来源存在
file NewApp/shared/icons/icon.ico
```
- `icon.icns` 含 16/32/128/256/512/1024 全部标准尺寸（已用 iconutil 双向转换验证）。
- `icon.ico` 为 256×256 32 位图标，Windows 项目通过 `ApplicationIcon` 直接引用共享目录。
- 托盘图标 `iconStatus@2x.png` 已由 `TrayManager` 从 Bundle 加载（找不到时回退系统符号）。

---

## 五、与原 Electron 版的能力差异（重点）

| 能力 | 迁移状态 | 说明 |
|---|---|---|
| UI / 布局 / 交互 | ✅ 完全等价 | 界面代码共用 |
| 配置 / 历史 | ✅ 完全等价 | 数据目录与字段兼容 |
| VIP 解析 / 注入 | ✅ 等价 | 注入脚本整合为 vip-inject.js |
| 托盘 / 菜单 / 多窗口 | ✅ 等价 | 原生实现 |
| 弹窗去重 | ✅ 等价 | 5 窗上限 + 1.5 秒去重 |
| UA / Client Hints | ✅ 等价 | UA 属性 + 注入脚本 UAData 覆写 |
| 网易云 CORS / Referer | ⚠️ 机制改变 | macOS 用自定义 scheme 转发；Windows 用 WebView2 WebResourceRequested。**需实测** |
| Widevine DRM | ❌ 不再支持 | 系统 WebView 无 Widevine（macOS 仅 FairPlay，Windows 仅 PlayReady）。**需实测目标站点** |
| 关闭同源策略 | ❌ 不支持 | 系统 WebView 安全模型更严格，跨域注入受限 |

**上线前必做 PoC**：用目标站点实测 ① 网易云加载播放 ② 爱奇艺 VIP 跳转 ③ 视频播放（DRM/编码）。

---

## 六、可进一步瘦身

- macOS：用 `strip` 去掉符号，产物可再降 1–2MB。
- Windows：若目标机器都装了 .NET 8，用框架依赖发布已最小；若需单文件，加 `-p:PublishSingleFile=true` 约增加几 MB。
- 两者都不再打包 Chromium，这是体积下降的根本原因。
