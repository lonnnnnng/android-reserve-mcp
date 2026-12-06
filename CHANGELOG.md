# 变更记录

## 0.6.3 — 2026-12-06

- 更新cross-spawn锁版本至7.1.2、Frida minimatch覆盖至11.0.10，发布前依赖审计为0；发布和迁移见`docs/RELEASE-063-20261206.md`。
- Catalog新增`catalog-request-v1`正式合同：固定角色原件、进程/会话/源码/原始DEX身份，按真实请求ID核对正文、Java正常回执和DOM；缺口区分补读、重采、不支持和冲突。
- `dex.observe-plan`从完整且唯一的原始DEX class/method报告生成精确Frida模板；摘要新增正文SHA，旧摘要需重跑；模板不自动注入。
- 固定自有OkHttp 4.12.0样本核对同Call跨线程回调、同线程业务父调用及200/503/连接失败，不泛化任意App或版本。
- `evidence.report`导出业务结果、错误观测、原件引用、Markdown和离线包；重算比较状态、原因、关系及业务结果，原始输入4MiB、离线包16MiB，引用搬迁后可读取。
- 内置流程增至8种，仍为20个工具。修复超限JSON诊断、引用角色错配、异常DOM容器、来源与事件类型冲突、混合输入回放及报告遗漏。
- 交付与验证边界见`docs/BUSINESS-ANALYSIS-20261206.md`；GitHub/npm均已发布并核对制品一致，OpenCode/Pi服务pin已升级并验收0.6.3。

- OpenCode/Pi升级并固定已发布0.6.2；npm0.6.2与GitHub v0.6.2制品一致，Pi codemode验证doctor、recipes、任务状态与分页。
- 自有RN增加logcat-start/stop新鲜main窗口、显式标记许可、120秒期限和起止进程身份；rn-owned-v3按原始行号核对边界内事件，旧v2继续partial。
- 增加rn-fresh-capture内置流程，device工具声明标记写入副作用；完善取消、排队、边界延迟、截断及预算拒绝。第三方inspector脚本移除点击入口。
- Catalog真实HTTP请求ID传入Java库存缓存并返回回执，页面消费回执；POCO验证503无缓存更新以及两次同库存、不同请求ID的传播证据，不宣称通用异步执行图。
- 验证和边界见docs/NEXT-ITERATION-20261206.md。

## 0.6.2 — 2026-12-05

- OpenCode/Pi升级到已发布0.6.1；当前源码增加跨Frida/WebView/logcat的共享进程身份和代次拒绝，历史RN缓冲日志缺归属时partial。
- 修复副作用取消丢失回包、已确认卸载占位和结果提交期间取消边界。
- 新增自有Catalog Release源码、真实HTTP错误/重试流程、APK/mapping/source清单和POCO验收脚本，区分直接证据与跨桥候选。
- guidance新增四种内置recipe，任务及分页返回nextSteps；文本无损UTF-8分页，二进制显式base64。
- 取消后脚本/转发回滚失败保留cleanupUnconfirmed与可执行清理入口；APK提取返回可复用路径，产物/DEX摘要提供报告续读步骤。
- 发布、验证与兼容变化见docs/RELEASE-062-20261205.md；npm由用户手动推送。

## 0.6.1 — 2026-12-05

- WebView用sourceJobs按角色直接读取采集任务；RN固定PID/tag的logcat任务通过operationId关联，KMP状态任务输出独立的订单与continuation对象关系。
- 第二套库存样本验证重叠操作、不同参数及逆序批准/拒绝回执；保持20个顶层工具。
- 关联输入入队时固定路径与文件身份，多源累计4MiB、正文SHA复核、角色/ID/截断/错误降级均有回归。
- 正式OpenCode/Pi升级到npm0.6.0；Pi现有pi-mcp-adapter 7.0.1的codemode实际调用通过，默认启用codemode并保留原适配器。

- 修复R8同一残留方法后续行号区间的内联帧丢失，累计预算超限降级unknown。
- 新增可重复构建的KMP订单Release样本，验证同构建mapping、业务内联、协程恢复引用、同订单回执和两次同continuation恢复。
- Native/JNI在POCO重新通过spawn/attach、延迟模块、注册/撤销、原异常和隐藏RVA同调用关联；旧Gadget失败原件保持。
- 增加自有WebView显式异步桥接协议及framework.correlate(profile=webview)，两次真实点击连接JS调用点、Java异步回复、DOM与ack；错误/缺失/截断保持partial。
- 保留前期145项测试与真机证据，见docs/FOLLOWUP-20261205.md；新增验收见docs/RELEASE-061-20261205.md，npm由用户手动发布。

## 0.6.0 — 2026-12-05

- Compose关联支持sourceJobId+scriptId，直接读取已完成的Frida status快照；保留来源与原始顺序，逐条截断/序号缺口/脚本错误/跨进程降级partial。OpenCode1.19.6和Pi1.8.0真实模型完整流程通过；发布检查142项测试通过。

- WebView补CDP/宿主分离计时、远端与连接复用、响应头/终态双截止和正文身份变更拒绝；最终公网3/3、同IP对照8/8通过，历史间歇超时不被覆盖。
- 显式固定宿主Frida17.26.3，阻止全新安装从范围依赖漂移至17.31.0；完整双binding安装/深度诊断通过。最终自动测试141/141，收尾见docs/ITERATION-CLOSEOUT-20261205.md。

- 同源多DEX回归扩至R8 8.2.2-dev/9.1.29/9.2.4-dev，并补真实Flutter优化mapping内联/重载及正文哈希校验。
- WebView补网络阶段、缓存/预取/Service Worker来源与失败分类，保留body诊断和来源冲突。自有公网测试保留连续成功及后续间歇取消，稳定性仍有限。

- Jobs完整终态原子发布；补登记/排队/运行前取消、诊断与owner账本失败回归。Hermes/ILSpy测试等待实际完成并保留有限期限。
- 新增framework.correlate正式入口，保持20工具；Compose显式操作/状态/coroutine、RN同操作六阶段协议在POCO各三轮通过。旧11月报告分别是场景检查/两段关联，不按新标准重贴通过。
- 修复Compose生成器并保存源码/配置；保存RN固定commit依赖差异，更新OpenCode配置与doctor参数说明。
- 真实R8 9.1.29多DEX压力样本、WebView固定网络分类回归通过；KMP跨线程业务请求与计算/UI回执同对象关联。
- 实验Mono显式有界int[]/Int32字段对象投影，各12次主动GC调用通过；超预算拒绝投影负例通过。泛型/byref/递归对象/CoreCLR/NativeAOT不支持。
- 完整验收与边界见docs/CURRENT-INCREMENT.md及docs/evidence/acceptance-20261205.json；历史快照保留验收当时状态。npm由用户手动发布。

## 0.5.4 — 2026-11-15（GitHub Release；npm 由用户手动发布）

- 已知 Flutter MethodChannel handler/reply 与 Compose 状态入口在编译、进程占位和注入前拒绝，返回结构化 `java_compatibility_blocked`；固定 helper 也执行相同保护。
- 每个任务记录实例、PID 和进程代次；其他实例只读状态，不改写活跃任务或取消他人任务。拥有者结束后派生 `interrupted`，设备清理单独标未确认。
- WebView 请求证据保留来源快照，旧 pending 不覆盖终态；冲突终态与快照预算标 partial。正文哈希明确连接同会话请求，缓存、Service Worker 和重定向截断保留。
- REA 启动/握手、整体任务与退出都有期限；连接中取消不影响其他等待者，晚到握手不重新登记。未确认清理写入 shutdown 账本。
- `doctor.deep` 实际导入 binding、编译固定 Java 模板和握手 REA；新增完整 tarball 安装门禁与 Ubuntu/macOS CI 配置。
- 发布门通过113项测试、源码语法检查、94项发布清单和实际完整tarball安装验收；两套Frida binding实际导入、深度诊断、DEX/Kotlin smoke和 Java helper 编译均通过。POCO Compose 扩展链连续三轮通过，跨设备/ROM按用户约束跳过。
- Flutter Android16 bridge 根因已确认；vendor typed-NewLocalRef bridge 在POCO/ART36/Frida17.23.2正式入口通过success/error、typed String[]、ArrayList同步/跨线程与stress。跨设备/ROM矩阵仍待补齐；静态DEX/Kotlin闭环见 `docs/STABILITY-20261115.md`。
- RN 自有新架构 ARM64 fixture 在 POCO 上通过 Cxx TurboModule/JSI 多类型参数转换、异步 Promise 与 Android Fabric/codegen 视图命令/属性重渲染；新增 `scripts/rn-cxx-jsi-fabric-smoke.mjs`，证据保留为 fixture-only，不扩大到任意第三方 APK 自动注入。
- Mono observer 扩展为显式实例/字符串窄 ABI；POCO NoInlining MAUI fixture 捕获 `InstanceAdd(2,7) -> 50` 与 `Normalize("maui") -> "MAUI"`，仍拒绝 byref、泛型、CoreCLR/NativeAOT 和内联方法。
- 新增 `scripts/rn-third-party-probe.mjs`：对已开放 Metro inspector 的第三方 RN APK 做包/PID/页面/`scriptId` 校验和可选 UI 触发，未开放时 fail-closed；不执行静默 JS 注入，不把 UI 变化伪装成完整 JSI/Fabric 因果。
- Compose 扩展 fixture 由 MCP matcher 完成 `click→write→render→derived`、多状态、导航 route write 和 coroutine 四链，POCO 连续三轮通过；Flutter R8 EventChannel `k5.a(Integer)` 同 sink `1,2` 回复关联；MAUI Mono long/float 使用 ARM64 GP/FP 解码；KMP business App 完成 `commonMain` 回链。

## 0.5.3 — 2026-11-14

- trace-java-group：最多8个方法同agent线程栈与JNI同对象回复；重复复用拒绝猜配、TTL丢失身份后停止确定配对，RN Promise与普通Java逆序跨线程样本通过。Flutter/Compose在当前Android16触发JNI transition崩溃，明确未验收。
- trace-mono实验固定适配：Mono ARM64已加载静态非泛型Int32方法，完整签名/MVID/MethodDef/JIT回核，拒绝byref；真实MAUI NoInlining样本捕获2、7→46，原Release只定位未捕获调用。
- WebView保存有界CDP initiator栈与0开始坐标，同会话scriptId连接已采集SHA/AST；自有拦截页面验证真实fetch，不扩大公网稳定性结论。
- 修复外置workspace的Java/JNI bridge编译projectRoot；新增动态调用说明与失败边界回归，仍为20工具。
- 发布前质量门：57项自动测试、源码语法检查、npm包清单和隔离tarball实装验收通过；GitHub/npm `0.5.3`均已发布。

- framework.channels：同APK两份ARM64库哈希核对后，关联Blutter Dart调用模板、smali channel注册和handler方法名比较；始终标partial，不声称动态因果或完整数据流。
- Hermes 97–99显式allowExperimental实验反汇编；真实RNTester HBC99产出非空汇编，保留上游警告，未知100继续拒绝。
- WebView网络结果增加pending/finished/failed计数和ServiceWorker来源；官方天气样本取得公网200及454字节正文，重复验收仍有超时。
- 修复Kotlin包过滤前无关类耗尽预算；Compose候选保留DEX偏移/目标签名并进入证据图。
- 修复真实.NET Android ELF payload节及v3的9/13字节索引；MAUI10真实APK提取122程序集、配齐88引用后ILSpy恢复自有页面/函数。ILSpy显式referencePath与源码警告partial检测。
- 整理当前能力、证据与后续待办；Unity、Unreal、HarmonyOS NEXT按用户决定短期暂缓，移出当前迭代及发版门槛，保留历史研究和已有适配。
- 这些源码增量尚未发行到npm或GitHub Release；详细证据、复现与未完成项见docs/CURRENT-INCREMENT.md。

## 0.5.2 — 2026-11-14（GitHub Release / npm 均已发布）

- `trace-native`新增有界等待尚未加载Native模块的参数；自有ARM64延迟库此前在真机通过等待、hook安装和函数调用验收。本次发行前重跑受REA Gadget能力条件阻塞，未能再次进入hook阶段。
- 固定GitHub公开样本的上游commit与构建产物哈希，记录Compose、WebView、Flutter MethodChannel、RN/Hermes和Views/Compose的实际验收范围与失败边界。
- 校准能力矩阵、发布状态和验证文档，区分本机tag、候选工作树、样本App交互与MCP桥接能力。
- 当前工作树39项自动测试、语法检查、包清单与隔离tarball实装通过；逐项样本结论见`docs/SAMPLE-VALIDATION.md`和`docs/VALIDATION.md`。

## 0.5.1 — 2026-11-14（本地tag，尚未公开发布）

- evidence索引source map generated→original坐标及map SHA，标明构建匹配未知；inventory容器树映射为container/member/content节点，区分报告结构和SHA同一性。
- 新增resources.view-events，有界扫描APK解码资源/解码目录中的XML `android:onClick`声明，输出待核验签名候选并拒绝DTD/entity。
- Kotlin2.0.21 Compose plugin2.0.21/runtime1.8.0编译真实DEX，验证Composer、mutableStateOf、remember、MutableState读写和lambda方法内调用候选；不声称完整Compose状态/事件恢复。
- 增加CDP重定向/失败/预算和ClassLoader拒绝/释放边界测试；39项测试、语法/包门、Compose/分包/静态smoke与隔离tarball实装通过。
- 保留原`v0.5.0`候选tag；`v0.5.1`只在本地提交/tag，未推送/公开发布。tag后增量转入`v0.5.2`候选。

## 0.5.0 — 2026-11-14（历史候选，已本地打tag）

- 新增packages/managed/webview/evidence四组，当前20个入口。
- 所选APK集合校验包名/长版本/全部signer/依赖、聚合DEX与分模块资源；APKS显式设备spec选择、AAB只读Manifest及无原签名分析派生；外部bundletool前置容器预算。
- Kotlin原始metadata/suspend/inline与完整JVM签名匹配、协程/Compose候选、JavascriptInterface静态声明。
- ClassLoader枚举、唯一selector与实际定义loader校验；所有编译Java/JNI动作共用进程占位，避免多bridge干扰。
- WebView/CDP采集DOM/源码/网络/正文，敏感头遮蔽、代次检查、精确forward账本与清理重试；修复取消读取误关会话及跨代次身份快照。
- 固定store v1/v2/v3、ELF符号封装、LZ4/Zstd有界提取，预留解压/累计符号预算并复用区间哈希。
- Jobs持久证据索引与merge/query；修复JS变量函数绑定和位置丢失、partial传播、哈希大小写及CDP来源。
- 真正自建AAB/APKS、Kotlin编译DEX、store结构容器→SHA→ILSpy、自有POCO DCL/JS桥接/CDP样本验证。原生TCP失败单列，不把拦截响应冒充外网验收。
- 新依赖/调用/维护文档、OpenCode模式提示词与本地模拟请求验证；专有引擎不打包，不扩大未验收框架声明。
- 修复npm目录白名单混入Python字节码缓存，明确helper源码扩展名，新增check:pack并接入CI。

> `v0.5.0`创建后、`v0.5.1` tag前加入并由本地`v0.5.1`纳入的增量：source map与容器树证据节点、View XML onClick候选、真实Compose编译签名smoke、CDP/ClassLoader失败边界回归。这些内容不属于`v0.5.0` tag。

## 0.4.0 — 2026-11-14（本地，尚未发布）

- 新增trace-jni：标准JNI表入口的未来注册/撤销、真实类对象身份、方法/签名/模块/地址/RVA，区分尝试与实际返回；不回溯旧绑定。
- Native独立/Java联合观测支持模块RVA，与导出名二选一；校验数值、模块和可执行内存。
- JNI文本按modified UTF-8有界读取；保留业务pending异常，逐步检查观测JNI异常；限制类引用、方法总量、回调和单事件输出。
- 修复隐藏叶函数精确Native栈崩溃，RVA入口改为明确标注的FUZZY候选；不提升为精确调用链。
- 真机自有样本验证成功/失败/撤销/重注册、原异常保持、Java57/隐藏Native20关联与独立RVA追踪；按当前脚本过滤历史消息。
- JNI/Java共用进程所有权和失败清理，修复旧脚本加载错误干扰；新增专项smoke与24组回归，保留16个工具入口。

## 0.3.0 — 2026-11-13（本地，尚未发布）

- Frida增加java-methods、trace-java、unload：按需编译bridge，精确重载、参数/返回/原异常/Java栈与同agent Java↔JNI调用范围关联。
- 修复Java.backtrace在本次Android ART上的崩溃，改用Java Thread栈；POCO自有App的attach/spawn、关联、异常与卸载重挂通过。
- 同设备/PID防重复Java observer；补排队取消释放、注入不确定保留占位、卸载失败保护、status晚到错误处理。
- 私有安装并真实验收Blutter/Dart3.11.5、ILSpy/.NET10、GDRE/Godot4.3；不修改全局Java/.NET或REA配置。
- 引擎输出按实际代码/汇编/资源判定；Flutter配对库分别留SHA256，Godot样本精确检查无明文脚本。
- 增加四条专项smoke、18组自动测试、依赖许可/安装/使用/维护记录；保持16个分组工具入口。

## 0.2.0 — 2026-11-13（本地，尚未发布）

- 新增artifact：有预算的内容/容器识别、框架候选、嵌套ZIP和定向提取。
- 新增script：Babel静态索引、格式化和显式source map位置映射，不执行目标。
- Native新增独立目标后端与函数/伪代码/引用接口；本机Ghidra环境和ARM64样本通过。
- DEX新增mappingPath；Frida新增runtime/trace-native，自有App真机验证attach/spawn/resume与JNI参数/返回。
- 新增framework固定CLI适配与输出校验；Hermes HBC84通过，其余外部引擎仍待安装/样本验收。
- 后端错误保留简洁修复提示和完整error.json，增加专项测试和环境/进展文档。

## 0.1.0 — 2026-11-13（本地原型）

- 13个Android分组入口、静态CLI与REA按需后端、任务/分页/路径护栏、本地Skill只读入口。
