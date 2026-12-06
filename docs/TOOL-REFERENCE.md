# 工具与用法参考

`android-reserve-mcp` 当前向 MCP 客户端暴露 20 个顶层工具。每个顶层工具内部再通过 `action` 选择具体操作；不要把内部 action 数量误认为 MCP 工具数量。

0.6.2新增 processIdentity、recipes、nextSteps 与 base64 读取；迁移边界见[发布说明](RELEASE-062-20261205.md)。0.6.3包含下述RN新鲜窗口及[Catalog/OkHttp关联、观测计划、离线报告](BUSINESS-ANALYSIS-20261206.md)；npm上传状态见[0.6.3发布说明](RELEASE-063-20261206.md)。

## 开发版：RN新鲜日志窗口

用`guidance.recipe(recipeId="rn-fresh-capture")`取得新鲜日志流程；当前内置流程共8种。顶层工具仍为20个；device因新增显式日志写入模式，readOnlyHint=false。

1. `device {action:"logcat-start", serial, pid, packageName:"com.facebook.react.uiapp", captureProfile:"rn-owned-v3", allowLogMarker:true, rootRead:false}`。读取任务结果，确认ready=true并保存sessionId。受保护proc按已有授权显式rootRead:true。
2. 在开始后120秒内操作自有App，并取得真实operationId。
3. `device {action:"logcat-stop", sessionId, limit:500}`。停止只消费一次，不能覆盖serial/pid/rootRead；limit为窗口内固定tag日志行数上限，读取原文另有512000字节预算。队列尚未接受停止任务时可重试；接受后失败需新开窗口。
4. `framework {action:"correlate", profile:"react-native", sourceJobId:停止任务ID, operationId}`。读取status、reasons、chain及source中的窗口/行号，partial时不能当作完整链。

仅写本服务随机起止诊断标记，不清理日志。读取限main及四个固定tag，不以墙钟或PID单独判断历史归属。起止标记不可见、重复、反序、身份改变、取消、期限和预算异常均拒绝通过。旧`logcat + rn-owned-v2`仍返回partial。新窗口只认证可信ADB/logd中保留记录的区间与进程，不证明无丢日志、APK构建身份或第三方任意框架语义。

## 统一调用规则

### 路径和任务

- 输入路径必须位于启动参数 `--allowedRoots` 的真实路径范围内。
- 长任务立即返回任务 ID；继续调用 `jobs` 的 `status`，直到状态是 `succeeded`、`partial`、`failed`、`canceled` 或 `interrupted`。
- 对成功任务使用 `artifacts` 的 `list`/`read` 读取 `result.json`、日志和报告；读取接口按字节分页。
- `partial` 表示结果有预算、输入或后端边界，不能当作完整恢复。

### 设备和动态分析

- `device`、`webview`、`frida` 都要求明确设备序列号、包名或 PID；服务不会自动挑选手机。
- 动态分析只使用调用方明确授权的设备；`spawn` 进程需要 `resume`，`attach` 不需要。
- `frida` 的 Java/JNI/Mono 观测在同一设备/PID上共用观测所有权，先 `unload` 或 `close` 再切换脚本。
- 服务不提供任意 shell，不自动开启 WebView 调试，不自动安装或提权。

## 工具总览

| 工具 | 主要 action | 用途 | 结果重点 |
| --- | --- | --- | --- |
| `doctor` | 无；可选 `deep=true` | 默认检查路径；深度模式实际导入 binding、编译 Java 模板、握手 REA | 深度检查返回任务，不连接设备 |
| `apk` | `inspect`、`signature`、`manifest` | APK ZIP、DEX、ABI、SHA-256、签名和 Manifest 摘要 | 任务报告，不修改输入 |
| `decode` | `jadx`、`apktool`、`both` | 导出 Java、资源和 smali | 独立任务目录，可部分成功 |
| `dex` | `classes`、`class`、`method`、`references`、`kotlin`、`observe-plan` | DEX查询和显式方法观测模板 | 精确签名、原件SHA、候选位置和 partial |
| `packages` | `inspect`、`validate`、`decode`、`aab-manifests`、`select` | APK/APKS/AAB 集合一致性、split 依赖、设备 spec 选择和聚合分析 | 包名、长版本、证书和依赖错误 |
| `managed` | `inspect`、`extract` | .NET assembly store、ELF payload、XALZ/XAZS、LZ4/Zstd 有界提取 | 程序集 SHA 和索引来源 |
| `evidence` | `merge`、`query`、`report` | 查询证据并导出Catalog/OkHttp报告和离线包 | 业务结果、节点、边、原件引用和重算一致性 |
| `webview` | `discover`、`open`、`scripts`、`source`、`dom`、`network`、`body`、`close` | 已开放调试 WebView 的 DOM、脚本、网络和正文 | 同会话、进程代次和敏感头遮蔽 |
| `search` | 无 | 在已导出的源码中搜索文本或正则 | `file:line` 结果 |
| `resources` | `strings`、`view-events` | 字符串分页和 XML `android:onClick` 候选 | 声明候选，不证明运行绑定 |
| `native` | `elf`、`jni`、`open`、`functions`、`function`、`references`、`callers`、`callees`、`providers`、`go`、`rust` | ELF/JNI、Native 函数、调用关系和 provider | 独占 target、伪代码和引用 |
| `artifact` | `inspect`、`extract` | 产物识别、嵌套包、ABI、框架候选和定向提取 | 内容哈希、容器链和预算 |
| `script` | `index`、`format`、`map` | JS/TS/JSX/Flow 函数、依赖、调用点和 source map | 静态索引，不执行脚本 |
| `framework` | `engines`、`probe`、`analyze`、`channels`、`correlate` | 固定框架引擎及显式因果合同 | 引擎身份、关联边界和兼容警告 |
| `device` | `list`、`inspect`、`packages`、`processes`、`logcat`、`logcat-start`、`logcat-stop` | 设备、进程、日志及自有RN新鲜窗口 | 明确serial；标记写入需allowLogMarker |
| `frida` | `devices`、`processes`、`attach`、`spawn`、`load`、`runtime`、`java-methods`、`trace-java`、`trace-java-group`、`trace-mono`、`trace-jni`、`trace-native`、`resume`、`status`、`unload`、`close` | Java、JNI、Native、RN Promise、Mono 窄 ABI 和调用范围观测 | script ID、运行事件、调用 ID、partial |
| `rebuild` | `build`、`sign` | apktool 工程重建、zipalign、签名和复验 | unsigned/signed 制品和证书报告 |
| `jobs` | `list`、`status`、`cancel` | 任务生命周期 | 状态、错误、完成时间和证据摘要 |
| `artifacts` | `list`、`read` | 任务产物分页读取 | 不越出任务目录 |
| `guidance` | `recipes`、`recipe`、`list`、`read` | 读取允许的本地 Android 逆向 Skill 和参考资料 | 只读指导文本，不自动执行 |

## 常用工作流

### 1. APK 静态分析

```json
{"tool":"doctor","arguments":{}}
{"tool":"apk","arguments":{"action":"inspect","path":"/absolute/path/apk-projects/app.apk"}}
{"tool":"decode","arguments":{"path":"/absolute/path/apk-projects/app.apk","engine":"both"}}
{"tool":"dex","arguments":{"action":"kotlin","path":"/absolute/path/apk-projects/app.apk","query":"com.example"}}
```

解码和 DEX 任务完成后，再用 `jobs.status` 和 `artifacts.read` 读取结果；不要把工具返回的任务 ID 当成 Java 源码路径。

### 2. WebView / JS 请求关联

```json
{"tool":"webview","arguments":{"action":"discover","serial":"SERIAL","packageName":"com.example.app"}}
{"tool":"webview","arguments":{"action":"open","serial":"SERIAL","packageName":"com.example.app","pid":12345}}
{"tool":"webview","arguments":{"action":"scripts","sessionId":"SESSION_ID"}}
{"tool":"webview","arguments":{"action":"network","sessionId":"SESSION_ID"}}
{"tool":"webview","arguments":{"action":"body","sessionId":"SESSION_ID","requestId":"REQUEST_ID"}}
{"tool":"webview","arguments":{"action":"close","sessionId":"SESSION_ID"}}
```

Network 只捕获启用后的事件；`initiator` 栈按同一 CDP session、进程代次和 `scriptId` 关联，不能按 URL 或时间猜测 JavaScript 业务因果。

### 3. Java / RN Promise 观测

先 `frida.attach` 或 `frida.spawn`，再执行 `frida.java-methods` 读取真实重载。需要请求和回复配对时使用 `trace-java-group`，其 `javaHooks` 必须明确类、方法、参数类型和 correlation 对象索引：

```json
{
  "tool":"frida",
  "arguments":{
    "action":"trace-java-group",
    "sessionId":"SESSION_ID",
    "maxEvents":80,
    "javaHooks":[
      {
        "id":"request",
        "className":"com.facebook.fbreact.specs.SampleTurboModule",
        "methodName":"getValueWithPromise",
        "argumentTypes":["boolean","com.facebook.react.bridge.Promise"],
        "correlation":{"group":"promise","role":"request","argumentIndex":1}
      },
      {
        "id":"resolve",
        "className":"com.facebook.react.bridge.PromiseImpl",
        "methodName":"resolve",
        "argumentTypes":["java.lang.Object"],
        "correlation":{"group":"promise","role":"reply"}
      }
    ]
  }
}
```

该能力只证明 Java 方法边界、对象身份和原方法终态；它不自动证明 Hermes `.then()`、JSI、Fabric 或完整业务因果。

### 4. MAUI / Mono 窄 ABI 观测

`trace-mono` 是实验性适配器，只接受 ARM64、已加载 Mono、静态或显式实例的非泛型窄 ABI 方法，支持 `int32`、`bool`、`long`、`float`、`string` 参数/返回，拒绝 byref、数组、对象、CoreCLR、NativeAOT 和复杂结构体：

```json
{
  "tool":"frida",
  "arguments":{
    "action":"trace-mono",
    "sessionId":"SESSION_ID",
    "monoTarget":{
      "assemblyName":"ReserveMaui",
      "namespace":"ReserveMaui",
      "className":"App",
      "methodName":"ReserveAdd",
      "argumentTypes":["int32","int32"],
      "returnType":"int32",
      "allowRuntimeCompile":true
    }
  }
}
```

运行时会回核 image GUID、MethodDef token、完整签名和 JIT 信息；`allowRuntimeCompile` 表示可能准备 JIT/AOT 入口，不代表调用方业务方法被执行。

### 5. Native / JNI

```json
{"tool":"native","arguments":{"action":"elf","path":"/absolute/path/libfoo.so"}}
{"tool":"native","arguments":{"action":"jni","path":"/absolute/path/libfoo.so"}}
{"tool":"frida","arguments":{"action":"trace-native","sessionId":"SESSION_ID","moduleName":"libfoo.so","symbolName":"exported_symbol","maxEvents":20}}
```

Native 独占 target 要按 `open → functions/function/references/callers/callees → close` 顺序使用。Native 观测只在明确导出名或合法模块 RVA 下工作；RVA 栈可能是候选，不自动升级为精确调用链。

## 能力边界

- Flutter typed bridge和自有R8 MethodChannel/EventChannel已在POCO固定组合通过；任意Dart ABI、其他ROM和完整VM service不在覆盖范围。
- Compose与RN关联只验证自有显式操作协议；状态对象、coroutine、六阶段标记及正常返回缺失时保持partial，不能泛化到任意应用。
- 第三方RN仅使用已经开放的inspector，未开放则unsupported；不做静默注入。
- Mono只支持已加载Mono、ARM64、非泛型窄ABI及显式有界int[]/Int32字段对象投影；内联、CoreCLR、NativeAOT、byref和递归对象不保证覆盖。
- Unity、Unreal、HarmonyOS NEXT当前暂缓；Godot C#等待.NET Editor。

详细边界和动态证据见 [动态关联指南](DYNAMIC-CORRELATION.md)、[能力矩阵](CAPABILITIES.md) 和 [验证记录](VALIDATION.md)。

## 0.6.0：framework.correlate

`action=correlate`、`profile=compose/react-native`、`path=事件JSON`。只离线核对自有显式协议；返回任务ID，result.json含status/reasons/chain/输入SHA及快照。4MiB、4000事件上限，拒绝越界输入。不会执行JSON文本，不认证调用方报告的真实来源。详见[当前进展](CURRENT-INCREMENT.md)。

Compose可直接关联本工作区已完成的状态任务，无需Agent另写事件文件：

```json
{"action":"correlate","profile":"compose","sourceJobId":"<Frida status任务UUID>","scriptId":"<当前观测脚本UUID>"}
```

`path`与`sourceJobId`二选一。状态快照必须包含指定脚本，截断/错误/进程不符返回partial；不合并多轮轮询，不排序去重。报告保留原始快照SHA、消息索引和会话来源。此入口不认证外部修改过的工作区文件。

## 0.6.0：WebView 网络诊断

`webview.network` 的每个请求新增 `diagnostic`（state/phase/source/failureCategory/httpOutcome），正文metadata同步保留。缓存事件、预取和重定向来源独立保存；`pending`不等于失败，也不能推断DNS/TLS。source为`unreported`时没有足够网络传输证据；`network-transfer-observed`要求显式非磁盘/SW缓存、HTTP协议和正传输字节。公网开发验收有更严格的固定URL/发起函数/正文条件，见当前进展。

## 0.6.0：WebView时序与正文身份

network/body新增共享 `elapsed`、`captureRevision` 和有界 `response.timing`/远端端点/连接复用字段。原始CDP秒、ResourceTiming毫秒与宿主观测时钟分别计算；缺失、负值、倒序或复用区间为null。正文读取期间同requestId被替换或响应修订时失败，避免错误来源配对。字段边界与验收见[迭代收尾](ITERATION-CLOSEOUT-20261205.md)。

## 0.6.1：自有WebView业务链

`framework.correlate(profile="webview",path=<capture.json>)`验证固定`webview-owned-v1`，4MiB总预算、最多100请求/4000消息/2份DOM。只接受固定fixture源码SHA及显式operationId/bridge对象/会话身份；错误、截断、域内乱序和缺阶段保持partial。输入字段、复现与限制见[后续进展](FOLLOWUP-20261205.md)，该profile不在0.6.0发行包中。

任务来源支持及完整参数见[0.6.1交付说明](RELEASE-061-20261205.md)：path、sourceJobId、sourceJobs三选一；所有来源必须属于当前workspace。KMP不是任意协程还原，RN只解析自有固定日志协议。

## 0.6.2：内置流程与安全续读

```json
{"action":"recipes"}
{"action":"recipe","recipeId":"java-observe"}
```

以上调用 guidance。跟随结果的 nextSteps，并用实际结果绑定模板的 $name。artifacts.read 的 encoding 默认为 utf8；二进制正文或 wasm 用 base64。连续读取必须使用返回的 nextOffset，不能假定每页 bytes 等于 limit。

frida.attach/spawn 与 device.logcat 可显式 rootRead:true 读取受保护proc身份。所有采集产物携带 processIdentity；没有身份时不得以PID拼跨工具链。RN缓冲logcat的历史行没有代次证据，降级partial。

artifact.inspect/extract的result.json提供读取inventory.json的nextSteps；extract另返回受任务目录护栏保护的extractedPath。原始dex查询的result.json提供读取dex.json的nextSteps，方法definitionId和methodId取自该报告，不能从摘要猜测。
