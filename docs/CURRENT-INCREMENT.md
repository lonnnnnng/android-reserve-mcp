# 2026-12-05 稳定性与显式因果关联

> 当前0.6.2发布范围、进程身份和Agent迁移见[RELEASE-062-20261205.md](RELEASE-062-20261205.md)。下方按历史版本保留原验收记录。

> 最新工作树增量与0.6.1客户端升级见[NEXT-ITERATION-20261205.md](NEXT-ITERATION-20261205.md)。下文为历史快照。

> 0.6.1任务产物直连、客户端升级与库存逆序样本的最新结果见[RELEASE-061-20261205.md](RELEASE-061-20261205.md)。下方旧版本快照保留原始状态。
0.6.0已发布GitHub Release且四项CI通过；随后0.6.1-dev.0的KMP Release、Native/JNI和WebView业务链见[后续进展](FOLLOWUP-20261205.md)。下方保留前一迭代验收快照。

当前最终结论见 [迭代收尾](ITERATION-CLOSEOUT-20261205.md) 和 [收尾证据](evidence/closeout-20261205.json)：141/141测试、完整双binding安装通过，最终公网3/3及同IP对照8/8通过；历史间歇超时仍保留为外部稳定性限制。下方按阶段保留进展。

本页增量纳入 **0.6.0**；0.5.4 安装不包含这些增量。GitHub Release 与用户手动 npm 发布分别验收。保持 20 个顶层工具，CI 仍只在 Release published 时触发。下方阶段记录与证据 JSON 保留验收当时状态。

## 本次完成

| 工作 | 结果与边界 |
| --- | --- |
| Jobs 终态 | 结果/诊断与 finishedAt 先组成快照，原子保存后发布；诊断写失败明确报告；终态保存失败释放槽并令退出报告未确认。并发 queued cancel/close 只释放一次预留 |
| 测试等待 | Hermes/ILSpy 等待实际任务完成并保留 10 秒上限，超时输出任务现场；不改变生产引擎期限 |
| Compose | 修正导航 lambda/按钮拼接；新增保存于 examples/fixtures/compose 的源码。显式 operation ID、JNI 状态包装对象身份、coroutine ID、SideEffect 提交与派生值；POCO 三轮，每轮 76 事件，存活/清理/ArtMethod 恢复通过 |
| RN | 固定 RN commit 的自有 APK，同一次点击贯穿 JSI→C++ marker→JS echo→Fabric 原生事件→JS 回执→commit；POCO 三轮，每轮六阶段、不同 PID 和 operation ID |
| 正式 MCP | framework 的 correlate action，profile=compose/react-native；4MiB/4000事件输入快照、SHA、缺失环节和明确限制；旧证据缺字段返回 partial，不补造身份 |
| R8 / 多 DEX | 同源660类、66,000方法在R8 8.2.2-dev/9.1.29/9.2.4-dev均产生两个DEX，各DEX原名与definitionId回查通过；另补真实Flutter 8.11.18优化mapping。仍是自有样本 |
| WebView | 采集/诊断/固定窗口/正文身份保护完成；收尾批次3/3公网和8/8同IP对照通过，旧批次间歇超时保留。长期外部稳定性不保证 |

KMP 跨线程业务已在 POCO 验证 submit→commonMain calculateTotal→UI rendered，同一请求对象配对两次回执，返回2300。MAUI `int32[]` 与显式 OrderSnapshot 两个 Int32 字段各通过12次主动GC压力调用，结果分别20和2500；不覆盖递归对象或跨调用身份。Godot .NET Editor 尚未安装，C# 矩阵未执行。

## 调用正式关联流程

调用 `framework`：

```json
{"action":"correlate","profile":"compose","path":"/absolute/path/capture.json"}
```

RN 使用 `profile: "react-native"`。返回 job ID，继续调用 jobs/status 和 artifacts/read 读取 result.json。输入可以是事件数组，或带 events/captured 数组的对象。该入口只离线核对显式身份和事件，不连接设备、不注入、不能认证外部 JSON 的真实运行来源。JSON 中的路径/文本始终视为数据。

结果包含 status、partial、reasons、chain、scope、input.sha256、input.snapshot、source.jsonPointer、provenance 和 limitation。`passed` 只表示符合指定自有协议；缺失、重复、乱序、跨对象/进程、异常返回或预算截断均降级。

## 可重复构建与验证

- Compose：`node scripts/compose-owned-build.mjs COMPOSE_SEED NEW_DIRECTORY --causal --offline`。源码在 examples/fixtures/compose/MainActivity.kt，seed 提供固定 wrapper/catalog；生成 source-manifest.json。legacy flags 的导航 lambda 已修正。
- RN：固定上游 commit `70f655a4c06b3dcfbc4a2d8cf55bd2deb644a6a3`，对干净 checkout 执行 `node scripts/rn-causal-fixture-patch.mjs RN_ROOT`；先用 `git apply /absolute/path/android-reserve-mcp/scripts/fixtures/rn-dependencies-20261205.patch` 固定本轮 preinstall 选择的 hermes-compiler 260318099.0.9 与依赖锁，再用 Yarn 1.22.22 安装依赖，在根目录构建 `CMAKE_VERSION=3.22.1 ./gradlew :packages:rn-tester:android:app:assembleDebug -PreactNativeArchitectures=arm64-v8a -PnewArchEnabled=true --no-daemon`。启动自有 Metro，显式设备 reverse 后执行 `npm run smoke:rn-jsi-fabric -- SERIAL APK NEW_WORKSPACE`。
- R8：`node scripts/r8-multidex-smoke.mjs R8_JAR NEW_DIRECTORY`。保存 R8 版本/JAR hash、源码、mapping、DEX/APK 哈希和查询记录，不访问设备。
- KMP：`node scripts/kmp-owned-smoke.mjs NEW_DIRECTORY --business --android-only`；保留 commonMain 业务与 Android UI 源码。本模式不重做 iOS/publication。
- MAUI：`node scripts/maui-owned-build.mjs NEW_DIRECTORY --dynamic`；显式 NoInlining fixture，不代表原始内联方法可观测。

## 证据与未完成项

统一索引见 [evidence/acceptance-20261205.json](evidence/acceptance-20261205.json)，历史发行快照见 [INCREMENT-20261115.md](INCREMENT-20261115.md)。原始 output 未纳入 npm；索引记录哈希和分类，历史失败不会被成功记录覆盖。

- 旧 Compose 三轮是场景检查，旧 RN 三轮是两段检查；新协议有独立原始证据，不能把旧文件重新贴成新协议通过。
- 真实第三方生产 APK、更多编译器版本及跨 loader 仍需配对样本；当前三版R8自有回归不替代它们。
- WebView 公网重复稳定性、TWA、完整 JS→Java 业务因果未完成。
- MAUI 泛型/byref/结构体/递归引用/CoreCLR/NativeAOT 未开放；投影限制与实测范围见动态指南。
- 第三方 RN 固定为开放 inspector 只读，未开放 unsupported；不做静默注入。
- 跨设备/ROM 回归不在本轮范围。Unity/Unreal/HarmonyOS NEXT 继续暂缓。

## 本地可复制的真机配置

- Compose：examples/fixtures/compose/trace-config.json。
- KMP：examples/fixtures/kmp/trace-config.json；submit保存请求对象，calculate与rendered分别以同对象作为multiReply验证计算线程及UI线程。
- MAUI：examples/fixtures/maui-array-config.json、maui-object-config.json。使用 mono-device-smoke，坐标需按当前UI重新核对。

以上仅是自有 fixture 的参数，不能套到未知APK。测试只操作 POCO `31936bb6`。

## 前一阶段验收（同日历史快照）

128/128 自动测试通过，JS/Python语法、发布清单和实际tarball安装后的20工具/关联入口/退出清理通过。本轮未重跑完整双Frida binding安装矩阵。MAUI两种投影各12次调用通过，数组超过显式预算时12次均拒绝读取且业务UI仍显示 `MAUI_SCHEMA:2520`。新功能尚未发版、未推送；CI触发政策未改动。

## 同日后续：R8版本矩阵与公网失败分类

- 同一份660类/66,000方法源码在本机 R8 **8.2.2-dev、9.1.29、9.2.4-dev** 都生成两个DEX；每个DEX分别回查原名、完整方法签名和definitionId，源码内容SHA一致，mapping正文SHA校验通过。两个dev版本仅代表本机SDK所带的确切构建，不宣称覆盖整个主版本。
- 自有Flutter真实release（R8 8.11.18）补充内联 `decodeSystemUiOverlays → access$300` 和两个混淆构造重载；APK marker与mapping map ID一致，mapping正文hash通过，另一构建map ID明确失配。构建标记不认证APK来源。
- mapping现在读取普通compiler/compiler_version/pg_map_id/pg_map_hash头，并拒绝冲突、行尾伪造和超长字段。生产查询仍保持 caller-supplied-build-match-unverified，不自动信任header。
- WebView `network` 增加diagnostic：传输阶段、来源、HTTP结果及有原始errorText支持的失败分类。保留requestServedFromCache、prefetch和重定向来源，body快照保留诊断，合并相反缓存来源时partial。
- 自有公网fixture只拦截 `https://owned-fixture.invalid` 的固定资源；真实按钮请求官方weather.json。已有三轮连续200/h2、454字节、同SHA；最终复验三轮为 **1成功、2次未收响应后20秒主动取消（net::ERR_ABORTED）**。公网稳定性仍未完成，不能用早先三连成功覆盖后续失败，也不能据此认定DNS或TLS根因。

后续证据索引为 [evidence/regression-20261205-r8-webview.json](evidence/regression-20261205-r8-webview.json)。原 acceptance-20261205.json 保持上一轮快照。

复现命令（源码仓库内执行）：

```zsh
node scripts/r8-multidex-smoke.mjs R8_JAR NEW_DIRECTORY
node scripts/r8-real-mapping-smoke.mjs OWNED_FLUTTER_APK MAPPING R8_JAR OTHER_BUILD_MAPPING NEW_DIRECTORY
node scripts/webview-public-build.mjs NEW_BUILD_DIRECTORY
adb -s SERIAL install -r --no-incremental NEW_BUILD_DIRECTORY/fixture.apk
# 每轮重启自有fixture，先开启CDP采集，再由脚本读取DOM布局并通过ADB点击真实按钮。
adb -s SERIAL shell am force-stop dev.androidreserve.fixture
adb -s SERIAL shell am start -W -n dev.androidreserve.fixture/.MainActivity
node scripts/webview-public-smoke.mjs SERIAL dev.androidreserve.fixture https://raw.githubusercontent.com/android/views-widgets-samples/main/WebView/sampleData/weather.json NEW_WORKSPACE
```

UI XML通过 `/proc/self/fd/1` 返回宿主，不额外写手机文件。原始请求、页面状态、body SHA和转发清理保留。验收限制为固定HTTPS终点、无重定向、显式非磁盘/SW/预取缓存、正传输字节、同会话指定发起函数及有效weather JSON；未报告网络来源不能通过。CDP内部驱动仅存在开发脚本，不增加任意CDP执行工具。

设备原生curl对照三次为200、20秒超时、200；超时那次DNS约0.004秒、TCP约7.81秒、TLS约8.05秒已完成，20秒仍0字节。说明间歇等待并非仅WebView出现，尚不能归因于具体网络链路或远端。最终完整测试136/136通过；未修改VPN/代理/证书，测试App已停止，CDP转发清理通过。

本次后续收尾：136/136自动测试、JS/Python语法、109文件包清单、实际tarball的20工具/关联入口/退出清理通过。没有提交、推送、发布或改变CI触发条件。
