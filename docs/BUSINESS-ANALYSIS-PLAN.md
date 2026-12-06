# 业务入口与运行证据实施合同

本阶段按Catalog正式关联、缺口诊断、静态观测计划、固定OkHttp样本、离线报告顺序实施，保持20个顶层工具。正式客户端继续0.6.2，增量属于未发布开发版。

2026-12-06收尾：上述五部分已实现并完成自动测试、静态/离线真实采集复核、完整tarball安装和Pi codemode验收；记录见[交付说明](BUSINESS-ANALYSIS-20261206.md)及[证据索引](evidence/business-closeout-20261206.json)。

Catalog使用`catalog-request-v1`：来源角色为open/source/network/body数组/frida/dom数组/dex，显式Frida scriptId及库存更新methodId。所有已有角色在排队前固定文件身份，读取时核对角色、字节预算和正文SHA。可缺角色用于诊断，重复角色、越界路径、格式错误和篡改拒绝。WebView会话与完整进程身份须一致，Java调用必须精确签名、同trace/invocation配对正常退出；请求按CDP ID及HTTP X-Request-ID连接，不用时间或相同业务值猜测。每条关系保留任务/文件/JSON pointer。仅支持已验证的自有源码，DEX映射和运行签名吻合不认证运行中APK字节，错误响应仅描述窗口内未观察到更新。

诊断输出`gaps`，分类为`read-existing`、`recapture`、`unsupported`、`conflict`。只有本实例仍持有且来源身份一致的会话可以产生直接补读nextSteps。DOM历史时点、丢失Java调用或截断不能靠后来状态补造，必须重新复现。离线报告不提供指向历史会话的执行建议。

`dex.observe-plan`只消费已完成原始DEX报告，必须显式选择完整methodId。原始覆盖不完整、多定义、definitionId缩窄、构造/初始化/抽象方法拒绝自动生成单一模板。JNI仅给候选注册观测入口，不猜模块/RVA。模板要求运行时枚举重载与loader后再注入，R8原名独立投影。

原生网络先固定OkHttp4.12.0自有样本：submit(Call)与onResponse/onFailure通过同JNI对象身份关联，回调同步调用业务方法通过同线程父invocation关联。HTTP503属于onResponse，连接失败属于onFailure。保留实际版本、APK哈希和受观察精确方法，不推广到任意OkHttp版本或任意应用。

`evidence.report`汇总已完成关联任务，导出Markdown和包含完整关联输入的replay.json；复用`framework.correlate(path)`离线重算。清单SHA检测意外改动，不视作来源签名。报告呈现已证明关系、候选、缺口和引用，不自动上传。
