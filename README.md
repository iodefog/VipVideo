# VipVideo

VipVideo 是一个**站点导航 + 在线解析入口聚合**工具，内置常用视频、电视、音乐、短剧、小说、漫画与 AI 站点，并提供可自定义的 VIP 解析线路。

软件本身不破解、不绕过会员鉴权，也不托管任何影视资源；实际播放由目标站点和第三方解析服务提供。若某条线路不可用，请切换其他线路，或在“编辑”中自行维护解析地址。

---

## 更新日志

| 更新日期 | 更新内容 |
| ---- | --- |
|2026-12-15| 1. 2.0.0 版本发布，改掉多个反馈问题 2. 新增多个短剧入口  </br> |
|2026-12-08| 1. 1.1.9 版本发布 2. 新增红果、河马等短剧，以及小说、漫画、AI 等其他入口 3. 从 Electron 迁移到 macOS Swift / Windows C# 原生实现，体积降至约 1MB（macOS）/ 2–5MB（Windows） |
|2026-12-03| 1. 1.1.8版本发布 2. 更新多个vip解析url并去除失效url  </br> |
|2026-09-29| 1. 1.1.7版本发布 2. 更新多个vip解析url 3. 支持测试vip解析地址 4. 支持用浏览器打开页面 </br> |
|2026-05-07| 1. 1.1.6版本发布 2. 解决bilibili多次弹框后没有“vip”入口问题 </br> |
|2026-01-17| 1. 修复“编辑”渠道后保存不了问题 2.渠道过多，增加筛选功能 </br> |
|2025-11-17| 1. 保存自定义增加密码功能 </br> |
|2025-11-10| 1. 新增支持自定义播放列表和播放源的能力 </br> 2.新增优酷源 </br> |
|2025-08-27| 1. 增加windows支持VIP播放功能 </br> 2.解决网易云音乐不能播放和后台时自动停止问题 </br> |
|2025-02-14| 1. 新增抖音、快手等短视频渠道</br> 2.新增腾讯音乐、网易云音乐等音乐渠道 </br> 3.关闭编辑面板自动修正能力 </br>  |
|2025-02-10| 1. 支持vip源自定义能力</br> 2.支持添加新平台可编辑或排序 </br> 3.更新一些vip解析源 </br>  |
|2023-01-17| 1. 修复腾讯视频不能使用VIP问题</br> 2.替换部分失效导航网站 </br> 3. pkg支持Mac M1安装 |
|2022-11-08| 1. 删除不可用视VIP源，添加新的VIP源</br> 2.删除抖音网页版源 </br> 3. 解决一些不友好操作，并更新安装包。 |
|2020-05-26| 1. 移除部分视频源</br> 2.增加抖音网页版源 </br> 3. 并更新包。 |
|2020-04-02|  修改证书问题 |
|2020-04-01| 1. 修复某些网站点击出现空白页面问题 </br> 2. 增加一个数据源 </br>3.CCTV直播放入第一位|
| 2020-01 |  1. 视频网站入口改为CollectionView显示</br> 2. 优化UI </br>3. 增加历史记录功能 </br> 4.历史记录存储顺序调整 |
| 2019-12-23  |  1. 新增VIP解析源  </br> 2. 完成调用本地播放器进行播放视频(利用<font color='red'>MPV</font>软件和<font color='red'>FFPlay</font>软件)  </br>3. 增加一列"更新日志”  </br>4. dmg文件更新 |
| 2019-8-24 |  1. 试部分源，失效源优先级挪低。</br> 2. 更新icon </br> 3. "转换接口"改为"破解接口" </br> 4. 新增音乐破解地址</br>
| 2019-2-21 | 新增2个电视直播源 |
| 2019-2-15 | 全屏时隐藏底部按钮 |
| 2019-1-7 | 修正dmg地址 |
| 2018-7-26 | 更新解析接口 |

---

## 概述

VipVideo 将常用站点入口和第三方 VIP 解析线路聚合在一个窗口里：

1. 电视、视频、音乐、短剧、小说、漫画与 AI 等站点快捷入口。
2. 腾讯视频、爱奇艺、芒果、优酷的 VIP 解析入口，内置 21 条可编辑线路。
3. 分类筛选、自定义站点、配置备份与历史记录。
4. 仅做入口聚合与地址拼接，不破解、不绕过鉴权、不托管影视内容。

> 本软件仅供学习参考，切勿商业使用。接口与站点数据来源于互联网，如有侵权请联系删除。

**GitHub:** [https://github.com/iodefog/VipVideo](https://github.com/iodefog/VipVideo)

---

## 下载安装

**v2.0.0**（支持自定义站点与解析线路）

* [GitHub Releases](https://github.com/iodefog/VipVideo/releases)
* 百度网盘：https://pan.baidu.com/s/1wcpReZs2-UG71g1idPyPmA?pwd=nkye（提取码：`nkye`）

macOS 提供 Universal 通用二进制；Windows 提供 x86 / x64 两个版本。<font color="red">**Windows 版本需要目标机安装 .NET 8 Desktop Runtime 与 Edge WebView2 Runtime。**</font>

## 开发与构建

原生版（macOS Swift / Windows C#）的目录结构、桥接协议与多架构构建说明见 [NewApp/README.md](./NewApp/README.md)。

## 功能

* **站点导航**：内置 31 个站点，覆盖电视、视频、音乐、小说、漫画、短剧和其他；支持分类筛选与横向滚动。
* **VIP 解析入口**：腾讯视频、爱奇艺、芒果、优酷显示 VIP 按钮，内置 21 条解析线路，可切换、可自定义。
* **配置编辑**：在“编辑”中直接修改站点与解析线路 JSON，带格式校验、格式化、备份与恢复默认。
* **历史记录**：保存最近 100 条访问记录，60 秒内同址去重，记录解析前 / 加载 / 最终三段地址。
* **浏览操作**：后退、全屏、在浏览器中打开、开发者工具（`Cmd/Ctrl+Shift+I`）、复制 / 粘贴。
* **跨平台原生运行**：macOS 使用 Swift + WKWebView，Windows 使用 C# + WebView2，不再打包 Chromium。


---

### 主页

![主页](./images/home-v2.jpg)

使用方法：先选择支持 VIP 的平台（腾讯视频、爱奇艺、芒果、优酷），打开具体影片页后点击悬浮的「VIP」按钮，选择解析线路即可。线路不通时切换其他线路；VIP 按钮可拖动位置，解析页也可点 🌐 用系统浏览器打开。

### 支持源

以下为 `NewApp/shared/vlist.json` 中的内置平台，共 31 个。`bilibili` 显式标记为不支持，其他平台不提供 VIP 入口。可在“编辑”中自行增删或修改。

| 分类 | 平台名称 | VIP 入口 | 网址 |
| --- | --- | --- | --- |
| 电视 | CCTV | — | http://tv.cctv.com/live/cctv5/ |
| 视频 | 腾讯视频 | ✅ | https://v.qq.com/ |
| 视频 | 爱奇艺 | ✅ | https://www.iqiyi.com/ |
| 视频 | 芒果 | ✅ | https://www.mgtv.com/ |
| 视频 | 优酷 | ✅ | https://www.youku.com/ |
| 视频 | 抖音 | — | https://www.douyin.com/ |
| 视频 | 快手 | — | https://www.kuaishou.com/ |
| 视频 | bilibili | 不支持 | https://www.bilibili.com/ |
| 视频 | 韩剧 | — | https://www.kan.cc/ |
| 视频 | 1905 | — | https://vip.1905.com/ |
| 视频 | 大师兄影视 | — | https://dsxys.com/ |
| 视频 | 西瓜视频 | — | https://www.ixigua.com/ |
| 视频 | Netflix(奈飞) | — | https://www.netflix.com/ |
| 视频 | 瓜子 | — | https://gz360.tv/ |
| 音乐 | 网易云音乐 | — | https://music.163.com/ |
| 音乐 | QQ音乐 | — | https://y.qq.com/ |
| 音乐 | 酷狗音乐 | — | https://www.kugou.com/ |
| 音乐 | 酷我音乐 | — | https://www.kuwo.cn/ |
| 音乐 | 喜马拉雅 | — | https://www.ximalaya.com/ |
| 音乐 | 送歌网 | — | https://www.songe.cc/ |
| 音乐 | 极光无损 | — | https://jgwav.cc/ |
| 小说 | 起点 | — | https://www.qidian.com/ |
| 小说 | 七猫 | — | https://www.qimao.com/ |
| 漫画 | MangaPlus | — | https://mangaplus.shueisha.co.jp/ |
| 短剧 | 红果 | — | https://hongguoduanju.com/?tab=feed |
| 短剧 | 河马 | — | https://www.kuaikaw.cn/browse |
| 短剧 | 瓜子短剧 | — | https://gz360.tv/shortMovie?micro_type=1&movie_entrance=%E7%9F%AD%E5%89%A7 |
| 短剧 | Boju | — | https://ysxq.cc/vodshow/60-----------.html |
| 其他 | deepseek | — | https://chat.deepseek.com/ |
| 其他 | chatgpt | — | https://chatgpt.com/ |
| 其他 | 豆包 | — | https://www.doubao.com/chat/ |

> 内置解析线路共 21 条（含“原地址”），可在“编辑”中查看和修改。线路来自第三方服务，可用性会随时间变化。

### macOS 提示“已损坏”或无法打开

新版 macOS 会拦截未签名或未公证的应用。按以下顺序尝试：

1. 在 Finder 中右键点击 App →「打开」→「仍要打开」；或打开「系统设置 → 隐私与安全性」，在“安全性”处点击「仍要打开」。
2. 若仍被拦截，移除下载隔离属性后重新打开：

   ```bash
   xattr -cr /Applications/VipVideo.app
   ```

   `/Applications/VipVideo.app` 请替换为实际路径。该命令只清除隔离标记，不会修改应用内容。

本地构建版本已经 ad-hoc 签名并清除隔离属性；从网络下载或从其他机器拷贝后，仍可能因缺少 Apple Developer ID 签名与公证而触发上述提示。

---

## 反馈

优先在 [GitHub Issues](https://github.com/iodefog/VipVideo/issues) 提交问题，也可发送邮件至 [592658688@qq.com](mailto:592658688@qq.com)。

QQ 群：2 群 786219580；1 群 567503018（已满）。


## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=iodefog/VipVideo&type=date&legend=top-left)](https://www.star-history.com/#iodefog/VipVideo&type=date&legend=top-left)
