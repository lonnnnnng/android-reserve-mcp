# 0.6.1 发布后的身份、业务样本与 Agent 流程

本页保留 **0.6.2 发布准备前的实现与真机验收快照**。本页增量现纳入0.6.2，最终发布验收和迁移见[RELEASE-062-20261205.md](RELEASE-062-20261205.md)。正式客户端在npm新版上线前保持0.6.1。20 个顶层工具保持不变，普通推送不触发 CI，npm 仍由用户手动发布。

## 客户端升级

OpenCode 与 Pi 的独立 npx prefix 均已固定 `android-reserve-mcp@0.6.1`，升级前备份配置，保留 allowedRoots、workspace、其他 MCP/provider 和 Pi codemode 配置。两条实际启动命令均返回 0.6.1；OpenCode 报 connected；Pi 的实际 codemode → pi-mcp-adapter 7.0.1 → 已发布 MCP → doctor 调用通过。Pi 此次为确定性 SDK 调用，不是新的模型推理验收。已打开的客户端会话需要重启。

## 跨工具进程身份

共享 `processIdentity` 字段为 `{serial,pid,bootId,starttime,packageName,cmdline}`。读取顺序为 boot → stat → cmdline → stat → boot，防止将 PID 复用、设备重启前后的字段拼成一个身份。

- Frida attach 前后核对身份和后端 PID/device；spawn 先固定 boot，建立后读取进程并核对后端仍附着。load/resume/status 等在调用前验证，返回后再验证；close 保留为身份失配后的清理入口。
- WebView open、DOM/source/body 读取结束时复核完整身份，保留兼容字段 processEpoch。跨 Frida/WebView matcher 要求相同完整身份；旧证据缺字段或不同代次返回 partial、空 chain。
- `device.logcat` 指定 PID 时前后采样同一身份并过滤 PID。**这只能证明采集时的进程，不能认证缓冲区内历史行**。固定 RN logcat profile 因缺少逐行进程归属，返回 partial / `logcat-buffer-ownership-unverified`；原六阶段离线合同仍可检查调用方提供的协议，但不认证来源。
- evidence 增加共享 android-process 节点和 observed-in-process 边。它说明采集归属，不表示因果，也不替代 APK 构建身份。ADB/后端与调试 socket 的正常协议身份是信任前提，不能把这些字段视为面对恶意伪造 socket/报告的密码学认证。
- 受保护的 `/proc` 读取必须显式 `rootRead:true`；不可读时失败，不降级到 PID。该参数只使用设备已有授权的 su 读取，不安装或启用 root。

副作用命令派发前检查取消；派发后独立限时取得资源句柄，再回收取消结果。失败清理按 sessionId/确切转发端口，清理未确认保留句柄和诊断。操作已返回、写入结果期间的新取消保留已提交结果，避免把可清理的资源藏在 canceled 终态。断线或期限届满且远端未回执仍可能无法确认，不能据此承诺远端一定停止。

## 自有 Catalog 业务 App

源码在 `examples/fixtures/catalog`。Java Activity + WebView，真实主机 HTTP 服务监听 127.0.0.1:18765，经显式 POCO reverse 访问；没有 shouldInterceptRequest，也没有注入专用 operation marker 来强行闭合 matcher。

流程：浏览商品 → 商品列表 → 详情 → 实时库存查询返回 HTTP 503 → 页面错误提示 → 点击重试返回 200 → 显示库存 7 → 返回列表。Java StockStore 保存选择和库存；R8 保留两个可观察方法边界但允许名称混淆。页面按实例版本丢弃导航后的旧响应，包括返回同一 SKU 的情况。

构建工具固定 AGP 8.13.1 / Gradle 9.5.1 / compileSdk 36 / Java 17，Release minify、本地 Android debug 签名。`catalog-build.mjs` 保存源码 SHA 清单、APK、mapping 正文完整性与产物 SHA；`catalog-device-smoke.mjs` 再核对清单、签名、全部 R8 marker 的 map ID、原始 DEX runtimeSelector。签名或工具环境改变不承诺字节级重现。

```sh
node scripts/catalog-build.mjs output/catalog-build /absolute/path/to/gradle-9.5.1/bin/gradle
node scripts/catalog-device-smoke.mjs 31936bb6 output/catalog-build output/catalog-run /absolute/path/to/r8-9.1.29.jar
```

原有Java/JNI/Mono等设备脚本如需读取受保护proc，显式设置 `ANDROID_RESERVE_ROOT_READ=1`；不自动回退到root。

动态脚本要求事先准备已验证的 Frida 17.23.2 server；只操作 POCO 和自有 `dev.androidreserve.catalog`。脚本关闭自己的 MCP 会话、HTTP 服务、reverse 和 App，保留本地原件。截图通过 stdout 读取；UI XML 使用本次独占路径并清理。

| 证据 | 可以证明 | 仍为候选或未验证 |
| --- | --- | --- |
| 进程采样 | Frida/WebView/带PID日志采集期间同设备、同启动代次 | 历史日志行归属；同进程不代表同一次调用 |
| CDP | requestId → initiator scriptId → 已捕获源码 SHA | 任意 Promise/调度器内部的完整因果 |
| 真实 HTTP | 响应 X-Request-ID 与服务端日志、正文 SHA 一致 | 单靠 URL/时间不得关联 |
| R8 + Frida | 同构建 map ID、精确 runtimeSelector、参数和正常返回；同 StockStore receiver | SharedPreferences.apply 的磁盘落盘未读取验证 |
| 页面快照 | 真实点击后列表、详情、503、重试成功与库存 7 | 响应到 DOM 写入、JS 到 Java 异步边只给候选 |

该报告由开发 smoke 核验，**没有新增通用 Catalog 的 framework.correlate 合同**，不能套用旧 inventory 固定源码 matcher。仅覆盖此自有 App / 单 POCO / 单 DEX，不代表第三方生产 App。

## Agent 正式流程

`guidance.recipes` 列出四个随包分发的流程，`guidance.recipe` 用 recipeId 读取：apk-triage、webview-capture、java-observe、framework-correlate。不依赖个人 Skill。参数中的 `$name` 是有类型的引用，必须用实际输入/结果替换，不可原样执行。

任务摘要增加 `nextSteps: [{tool,arguments}]`：运行中查状态，完成读真实结果，失败读取确实存在的 error.json 或列目录，取消/中断停止轮询。分页也返回下一页真实参数。分页 offset/bytes 仍为字节；UTF-8 保持字符边界，极小页宽最多扩到一个四字节字符。二进制用 `encoding:"base64"`，每页独立解码后拼接字节。

Java 流程为 attach → java-methods → status 取得当前脚本方法表 → unload → trace-java → status 确认 java-hook-installed → 实际操作 → status → close。枚举脚本也占用 observer，不能跳过卸载。

## 本轮验收结果

- 162项自动测试全通过；JS/Python语法、npm发布清单通过。
- 实际tarball隔离安装的20工具、doctor、内置recipes与关联协议通过。此轮为protocol smoke，未重复全量双binding安装；Frida真实attach/spawn和Java观测已在POCO直接验证。
- 最终固定APK SHA256：`333be0acdd38ba1ab62e7cb6184ff574310b8b7108b65034a9ff22ca61f4dfa1`。
- mapping SHA256：`1262434c112ce854a187387991a1e2db8cd9816c39291c1ca1a881f5a7adfae4`；JS源码SHA256：`58c75debc23143a01cd86d764dbd61bfc916978f57f31a804bb2ea90bde943d1`。
- POCO最终r3、r4均通过同一APK。r4四个业务响应`200/200/503/200`、四份正文SHA、六个页面快照、两个混淆Java方法正常返回及三工具共享身份通过。返回列表的第五次HTTP请求有服务日志与页面证据，未纳入之前四条CDP正文配对。
- 单独暂停spawn→status→close的身份校验通过。自有App、MCP会话、HTTP与reverse均已关闭；本轮启动的Frida server也在结束时停止。
- 失败尝试保留，未改写为成功；按最终r4结果验收。公开索引见 [process-catalog-agent-20261205.json](evidence/process-catalog-agent-20261205.json)，完整原件在 `output/catalog-device-final-20261205-r4`。

## 发布安排

本轮优先修复身份和资源生命周期，未自动创建 Release/tag，也未触发 CI。建议下一版作为 **0.6.2 候选**：把本轮验证、RN 降级与 rootRead 行为列入迁移说明；源码验收通过后再走用户确认的正式发布流程。正式客户端保持已发布的 0.6.1，不能提前指向未发布版本。

后续研究优先补 RN 新鲜日志采集窗口/逐行进程归属，再考虑带真实请求身份的跨桥动态传播。Godot C# 仍等待 .NET Editor；跨设备/ROM 不做；第三方 RN inspector 仍只读、未开放 unsupported。
