# 0.6.3业务分析交付

日期：2026-12-06。本增量随0.6.3交付；发布与迁移见[发布说明](RELEASE-063-20261206.md)。npm已由维护者发布并核对与GitHub制品一致，OpenCode/Pi服务pin已升级为0.6.3并完成连接/确定性SDK验收。实现合同见[实施计划](BUSINESS-ANALYSIS-PLAN.md)。保持20个顶层工具，内置流程为8种。

## Catalog请求身份合同

调用`framework`，传`action:"correlate"`、`profile:"webview"`、`contract:"catalog-request-v1"`、`scriptId`、库存更新的完整`methodId`及`sourceJobs`：

```json
{
  "open":"WebView open任务UUID",
  "source":"WebView source任务UUID",
  "network":"WebView network任务UUID",
  "body":["WebView body任务UUID"],
  "frida":"Frida status任务UUID",
  "dom":["WebView dom任务UUID"],
  "dex":"原始DEX class或method任务UUID"
}
```

正文和DOM各最多8份，库存请求最多8个，网络记录最多200条，Frida消息最多4000条；角色原件累计及组合快照均不得超过4MiB。已有角色排队前固定文件身份，读取时复核角色、路径、SHA和字节数。缺少角色可生成诊断，重复角色、非法格式、错配或替换原件拒绝。

仅支持固定自有Catalog源码。核对完整进程代次、WebView会话、CDP请求ID、HTTP X-Request-ID、精确Java重载、同invocation正常回执和对应DOM。Network展示字段`scriptObserved`不属于原始initiator身份；其余来源冲突不忽略。HTTP错误只说明该状态窗口内未观察到匹配更新，不能推断全局从未调用。

`gaps`区分`read-existing`、`recapture`、`unsupported`、`conflict`。只有本实例仍持有且身份一致的原会话可以返回正文补读`nextSteps`；历史DOM、缺失Java调用和丢失日志需要重新复现。离线报告不返回历史会话执行建议。

## 静态方法观测计划

```json
{"action":"observe-plan","sourceJobId":"原始DEX任务UUID","methodIds":["La/b;->b(IILjava/lang/String;)Ljava/lang/String;"]}
```

以上调用`dex`，显式选择1–8个完整methodId，不与其他DEX选择参数混用。报告必须有正文SHA和完整、唯一的原始定义；旧摘要须重新查询。多定义、覆盖不全、definitionId缩窄、构造/初始化/抽象方法不生成自动模板。JNI仅给注册观测候选，不猜模块或RVA。

读取`templates`、`groupTemplate`及`verification`后，先枚举当前运行重载/loader并确认卸载枚举脚本，再绑定真实sessionId执行模板。计划不自动附加或注入；R8原名是调用方提供的映射投影，不认证已安装APK字节。

## 固定OkHttp样本

```json
{"action":"correlate","profile":"okhttp","sourceJobId":"Frida status任务UUID","scriptId":"当前脚本UUID"}
```

以上调用`framework`。`okhttp-owned-v1`只覆盖`dev.androidreserve.network`的OkHttp4.12.0固定方法：submit(Call)与onResponse/onFailure通过JNI同对象身份连接，回调与业务结果通过同线程父invocation连接。HTTP503属于onResponse；连接失败属于onFailure。事件类型、精确签名、正常返回、线程栈和来源不完整均拒绝通过。

源码位于`examples/fixtures/okhttp`；构建和验收入口为`scripts/okhttp-build.mjs`、`scripts/okhttp-device-smoke.mjs`。实际版本、APK SHA和Frida兼容状态保留在验收清单；事件本身不能认证库字节，不能泛化任意应用或OkHttp版本。

## 报告与离线重算

```json
{"action":"report","sourceJobId":"Catalog或OkHttp关联任务UUID"}
```

以上调用`evidence`，产出`report.md`、`replay.json`和`manifest.json`。报告包含已核验关系、业务值、HTTP错误/传输失败、候选、缺口和原件引用。partial里的operations仍为候选。引用通过本次关联任务ID、artifact、SHA和JSON pointer读取；历史任务ID仅作来源记录。

将replay.json移至新的allowedRoots后，调用`framework {action:"correlate",profile:"webview"或"okhttp",path:"离线包绝对路径"}`。包内包含完整原件，最大16MiB，原件仍限4MiB；最多重复导出16代。重算比较status、reasons、chain、operations和observations，忽略因搬迁变化的references。结果不一致时partial，不能重新导出覆盖原期望。早期开发中仅保存关系链期望的包应从原始采集重新生成报告。

SHA用于发现内容变化，不是来源签名；离线输入明确标记调用方提供、运行来源未独立认证，不自动上传。

## 验证与边界

收尾证据见[evidence/business-closeout-20261206.json](evidence/business-closeout-20261206.json)。执行入口为`npm test`、`npm run check`、`npm run check:pack`和`npm run smoke:release:full`。完整安装验收覆盖真实tarball、20工具、8流程、观测计划、Catalog/OkHttp报告/分页/重算、两套Frida binding导入和深度诊断。

既有POCO原始采集记录包括Catalog的503与两次同值成功库存，以及OkHttp的200、503和连接失败。本次收尾对保存原件重新分析，并对原Catalog APK重新执行DEX查询，补齐旧摘要缺失的正文SHA；这是静态/离线复核，不是一次新的真机运行。原始失败记录与旧快照保留。

Catalog的JS Promise内部调度、连续JS→Java执行栈、具体DOM写入帧、apply磁盘落盘，以及OkHttp业务投递后的UI变化仍是候选。跨设备/ROM未安排；Godot C#仍等待.NET Editor，Unity/Unreal/HarmonyOS NEXT继续暂缓。
