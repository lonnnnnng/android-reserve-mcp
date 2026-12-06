# Android Reserve MCP 路线图

> 最新：npm 0.6.2客户端升级、自有RN新鲜窗口和Catalog真实请求身份传播已推进，源码为未发布0.6.3-dev.0。见[2026-12-06进展](NEXT-ITERATION-20261206.md)。

> 当前0.6.2发布范围、进程身份和Agent迁移见[RELEASE-062-20261205.md](RELEASE-062-20261205.md)。下方按历史版本保留原验收记录。

> 最新工作树增量与0.6.1客户端升级见[NEXT-ITERATION-20261205.md](NEXT-ITERATION-20261205.md)。下文为历史快照。

> 0.6.1任务产物直连、客户端升级与库存逆序样本的最新结果见[RELEASE-061-20261205.md](RELEASE-061-20261205.md)。下方旧版本快照保留原始状态。
核对日期：2026-12-05。本轮版本是 `0.6.0`，MCP 对外保持 20 个顶层工具。路线图按“已经能交付什么、还缺什么、下一步先做什么”整理；候选能力不算完成，静态候选不等于运行时因果。

## 状态定义

- **已完成**：代码、文档和对应验收证据都已具备，可以作为当前能力使用。
- **部分完成**：有实现或样本证据，但版本、ABI、运行链或稳定性仍有限制。
- **待开发**：尚未形成可复用实现，不能在产品说明中承诺。
- **暂缓**：按当前安排不投入，不作为其他方向的发版门槛。

## 已完成

### MCP 与工程底座

- 20 个分组工具：doctor、apk、decode、dex、packages、managed、evidence、webview、search、resources、native、artifact、script、framework、device、frida、rebuild、jobs、artifacts、guidance。
- 本地 stdio 接入 Codex CLI、Claude Code、OpenCode、Pi；配置和验证记录见 [Agent 接入指南](AGENT-INTEGRATION.md)。
- `allowedRoots` 输入边界、独立 workspace、长任务队列、取消、超时、错误产物和分页读取。
- npm 包门、tarball 实装 smoke、20 工具握手；自动测试数量与实测结果见当前验收索引。

### 静态 Android 能力

- APK ZIP、Manifest、签名、DEX、ABI、SHA-256、资源和 smali 解码。
- APKS/AAB/split 集合的一致性、证书、长版本、依赖环和设备 spec 选择。
- Kotlin metadata、suspend/inline、精确 JVM/DEX 签名、协程状态机和有限 Compose 编译调用候选。
- XML `android:onClick` 声明候选、JavascriptInterface 声明、JS/TS/JSX/Flow 静态索引和 source map 坐标。
- ELF/JNI、Native 函数、引用、callers/callees、Go/Rust 元数据，以及有界 assembly store/ILSpy 链。

### 已验证的运行时能力

- Java 精确重载：参数、返回、异常、Java 栈和 Java→Native 同调用范围。
- Java 分组观测：同线程父子调用、跨线程对象身份、逆序回复、TTL/预算/歧义保护。
- RN Java Promise 边界：`getValueWithPromise(false)` 到同对象 `PromiseImpl.resolve("result")`，以及 `rejectPromise` 到同对象 `PromiseImpl.reject(...)`；可修改 fixture 已补 Hermes runtime stack 与 Java Promise 身份合并。
- Mono 实验适配：ARM64、已加载 Mono、非泛型窄 ABI，完成 MVID、MethodDef、JIT 入口回核；已覆盖 `int32`、`bool`、`long`、`float`、`string`。
- WebView/CDP：DOM、脚本、Network、正文和有界 initiator 栈；同一 scriptId 可连接脚本 SHA、AST 和请求。
- 持久证据图：内容哈希、运行调用 ID、JNI 对象身份、Mono 方法身份、CDP 采集来源和 JSON pointer。

## 部分完成

| 方向 | 当前状态 | 主要限制 |
| --- | --- | --- |
| Flutter | ARM64 AOT 与 channel 注册/handler 静态候选；vendor `NewLocalRef` typed bridge 在 POCO/ART36/Frida17.23.2 上完成 success/error、数组和压力验证；自有 R8 fixture 的 MethodChannel primitive/object 与 EventChannel `k5.a(Integer)` 多次回复均通过 | 任意 Flutter/Dart ABI、完整 R8 控制流合并和 VM service 仍未完成；跨设备/ROM本轮未执行 |
| Compose | Kotlin metadata、Composer、状态读写和调用点候选；POCO上自有 `mutableIntStateOf` 与 `derivedStateOf(state*2)` 点击→写入→重组三次通过；2026-12-05 自有显式操作/状态对象/coroutine协议三轮通过，旧扩展报告仅为场景检查 | 仅覆盖POCO/Android16/ARM64与自有样本；matcher 依赖显式 hook、正常返回事件和 fixture marker，不能外推任意 Compose 应用 |
| RN/Hermes | HBC84稳定；HBC99可显式实验反汇编；Java Promise resolve/reject边界通过；POCO debug inspector取得`scriptId=3`；自有新架构 APK 的 Cxx TurboModule/JSI、Android Fabric/codegen 以及2026-12-05 同一操作的 JSI/native/Fabric回执/commit 六阶段连续三次通过（旧报告只有两段关联）；第三方开放 inspector 探测和 fail-closed 证据已加入 | HBC99非正式兼容；任意生产APK静默注入、`.then()`、第三方完整JSI/Fabric事件图未完成；要求目标自行开放Metro inspector或提供可修改debug fixture |
| WebView | 自有拦截页面 initiator→scriptId→SHA/AST 已通过；历史存在1成功/2期限取消；收尾三轮200通过及同IP对照8/8通过 | 当前收尾批次3/3通过且耗时/来源可复核；历史间歇超时根因未确定，不保证长期公网；0.6.1-dev.0自有显式JS→Java异步→JS/DOM链已通过；任意桥接和TWA未完成 |
| Native/JNI | 静态分析、JNI注册观测和此前延迟模块样本通过 | 2026-12-05已重新通过spawn/attach、延迟SO与JNI动态注册；旧Gadget失败原件保留，不反推历史原因 |
| MAUI/.NET | assembly store、ILSpy、Mono窄ABI和NoInlining样本通过；POCO已捕获实例Int32、字符串和 bool 方法，long/float业务fixture也已执行且 Mono observer 已通过 | 原Release内联方法只定位不命中；未声明schema的array/object、CoreCLR、NativeAOT、复杂托管ABI未覆盖 |
| Godot | Godot 4.3/GDRE GDScript PCK fixture 已覆盖两个脚本、两个场景和资源引用 | 更多版本、C#、复杂场景资源图和自定义加密未覆盖 |

## 本轮与后续顺序

0.5.4历史基线与0.6.0增量分开记录，详见 [本轮进展](CURRENT-INCREMENT.md)。

| 优先级 | 工作 | 当前判定 |
| --- | --- | --- |
| P0 | Jobs 原子终态与测试等待 | 已实现，确定性回归与完整套件通过；最终数量见验收索引 |
| P0 | Compose 可重复源码、文档与证据分类 | 源码/生成器已落地，历史失败与后续通过分开保存 |
| P1 | Compose 显式状态/操作/coroutine 身份 | 新协议 POCO 连续三轮通过；不等于任意 Compose 状态图恢复 |
| P1 | RN 同操作六阶段因果 | 新协议 POCO 连续三轮通过；第三方继续只读 inspector |
| P1 | 正式 MCP 关联入口 | framework.correlate 已落地，保持20工具，外部证据来源仍由调用方提供 |
| P2 | R8/多DEX/WebView | 三版真实R8同源压力样本、Flutter优化mapping及CDP分类已补；第三方生产覆盖和公网稳定性仍待补 |
| P3 | KMP、MAUI、Godot | KMP业务/Mono有限schema增量见当前验收；Godot C# 等待 .NET Editor |

所有新增结果需要明确输入、版本、预算、原始事件和失败降级。不能把模板通过泛化成框架全面支持。

## 暂缓方向

以下方向由当前安排暂缓，不属于下一阶段阻塞项：

- **Unity**：等待自有 APK、匹配 `global-metadata.dat`/`libil2cpp`、AssetBundle 和版本环境后再恢复。
- **Unreal**：等待 Cooked Pak/IoStore、对应工程版本和必要 key 后再恢复。
- **HarmonyOS NEXT**：等待合法 SDK、匹配 ABC/ArkUI 工具、HAP/HSP/ABC 样本和设备后再恢复。

保留已有通用容器、Native、托管和 Ark 固定 CLI 适配，不把它们写成完整框架支持。

## 推荐下一步

本轮顺序已落实，见[发布与后续进展](FOLLOWUP-20261205.md)。0.6.0与后续0.6.1-dev.0分开交付。

1. 维护当前固定样本的回放与版本摘要，发布前运行本地 gates。
2. 扩充真实生产配对的 APK/mapping；已有三版R8回归，WebView采集/分类已收尾，保留公网间歇等待限制，出现新失败时按时序取证。
3. 在已有证据范围内扩展 KMP/Mono；Godot .NET Editor 可用后才安排 C# 矩阵。
4. 跨设备/ROM 不安排；第三方 RN 不做静默注入。

## 相关文档

- [能力矩阵](CAPABILITIES.md)
- [动态关联指南](DYNAMIC-CORRELATION.md)
- [验证记录](VALIDATION.md)
- [工具与用法参考](TOOL-REFERENCE.md)
- [框架缺口研究](ROADMAP-GAPS.md)
