# 0.6.2之后：客户端升级、新鲜RN窗口与真实请求身份

日期：2026-12-06。正式GitHub/npm版本为0.6.2，本轮源码标记0.6.3-dev.0，尚未创建新tag、Release或npm发布。保持20个顶层工具，Unity/Unreal/HarmonyOS NEXT仍暂缓，跨设备/ROM不安排。

后续状态：本文保留dev.0阶段记录；Catalog正式合同、观测计划、OkHttp及报告已进入dev.1，最新收尾见[业务分析增量](BUSINESS-ANALYSIS-20261206.md)。

## 已发布客户端

npm latest已为0.6.2；下载tarball与GitHub资产逐字节一致，SHA-256为`b39364954280b54387ef5bb7d19deebe66d4ef5e735f40aa45c590d1cf773e8f`。OpenCode/Pi分别备份配置，仅修改android-reserve服务pin，实际命令均返回0.6.2。OpenCode隔离加载正式条目connected；Pi使用实际codemode和pi-mcp-adapter 7.0.1，doctor、四个recipe、APK任务、状态和多页读取通过。此次Pi是确定性SDK调用，没有新的模型推理验收。已有会话需重启。

## 自有RN新鲜窗口

新增device.logcat-start/stop与guidance的rn-fresh-capture流程。BEGIN确认后才能操作App，END后核对同一main缓冲的唯一有序边界及完整processIdentity。逐行保留原始PID/tag和行号，不再把目标PID填入未知来源文本。旧rn-owned-v2仍partial。

窗口最多8个、120秒；标记异步可见最多读三次，每侧只写一次。取消/过期不复用；停止任务尚未被队列接受时保留重试机会，接受后一次性消费。固定tag读取512000字节以内，窗口内最多500行；不使用过滤前的全main尾部500条来截断，不清空日志。读取仍可能因环形淘汰、日志丢失、未记录阶段或预算不足而失败/partial，不保证无丢日志。

POCO/Android16/ARM64、自有RNTester固定APK SHA`bf0b6bac4066ce0cbaeb3d2b0345f66a6a14b3eb6b02a0545311d0ba04ac44af`已执行两轮：r1验证初版窗口；r2验证最终logcat-main-window-v1协议，六阶段及正式来源任务关联通过。Metro只监听本机，目标经专用reverse访问。第三方探测仍只读已开放inspector，移除旧脚本可选点击分支。

参考：[Android logcat](https://developer.android.com/tools/logcat)及[AOSP Android16 log](https://android.googlesource.com/platform/external/toybox/+/refs/heads/android16-release/toys/android/log.c)，本轮读取正文与POCO实际命令帮助。标准log写入不传ROM扩展的`-b`，读取明确指定main。

## Catalog真实请求身份传播

库存成功响应的真实X-Request-ID进入Java `String updateInventory(int,int,String)`，与库存值写入同一SharedPreferences Editor后返回JSON回执，页面核对回执再显示库存及data-request-id。没有为matcher生成专用operation marker。

重新构建R8 Release并核对源码/APK/mapping、签名和DEX runtimeSelector。POCO已执行列表→详情→503→重试200→再次刷新200→返回列表：503没有库存更新调用，两次成功库存均为7但请求ID不同，各自核对CDP响应ID、服务端正文SHA、精确Java入参、同invocation正常返回回执、同StockStore receiver和对应DOM原文。已目视复核刷新后页面。

这些证据证明显式HTTP身份在观测边界间传播；JS Promise内部调度、连续JS→Java执行栈、具体DOM写入执行帧及apply磁盘持久化仍未独立认证。本轮仍由开发smoke核验，没有新增通用Catalog framework.correlate合同。

## 验证与收尾

自动测试176/176、JS/Python语法、包清单和实际tarball隔离安装协议验收通过，20工具、5个recipe及退出清理正常。含历史同ID链排除、边界丢失/重复/反序、PID复用/重启、取消/排队/登记写盘失败/过期、标记延迟、输出/行预算，以及Catalog错误回执/导航迟到响应。此次未重复双Frida binding完整安装；设备运行观测另有本轮POCO实证。完整证据索引见[evidence/followup-20261206.json](evidence/followup-20261206.json)。

本轮自有App、Frida 17.23.2 server、Metro、HTTP服务和8081/18765 reverse均已关闭，MCP清理成功。原始失败与初版结果保留，不覆盖旧发布证据。下一步可把Catalog请求/回执核验提炼为明确角色、预算及来源检查的正式合同；Godot C#仍等待.NET Editor。
