# 2026-12-05 迭代收尾

本页记录本次源码增量的验收结论。公开版本仍为0.5.4，以下增量尚未发版；保持20个顶层工具，CI只在Release published时运行。证据见 [closeout-20261205.json](evidence/closeout-20261205.json)，前两阶段索引保留原样。

## 已完成范围

| 工作 | 验收 |
| --- | --- |
| Jobs终态与取消/退出边界 | 诊断及完整元数据持久化后再发布终态；确定性失败/取消/磁盘异常回归通过 |
| Compose显式多链 | operation ID、JNI状态对象、coroutine ID及正常返回帧严格匹配；POCO三轮通过，生成器源码/配置可复现 |
| RN同次操作链 | JSI→C++ marker→JS echo→Fabric事件→JS回执→commit，POCO三轮通过；正式framework.correlate入口可离线重放 |
| R8/mapping | 同源660类/66,000方法在8.2.2-dev、9.1.29、9.2.4-dev均通过两个DEX的精确回查；真实Flutter 8.11.18内联/重载与mapping正文哈希验证通过 |
| KMP/MAUI | KMP跨线程计算/UI回执同对象关联；Mono显式有界int[]/Int32字段对象各12次GC压力调用通过，超预算负例通过 |
| WebView采集与诊断 | 保留CDP请求/响应/终态时刻、宿主观测时长、DNS/TCP/TLS/发送/等待响应头、远端IP及连接复用；正文读取期间请求身份变化会拒绝 |
| 公网受控批次 | 最终3/3独立POCO进程、零重试、每轮200/h2、454字节同SHA，页面与CDP正文一致、响应头/终态均在窗口内 |
| 同IP传输对照 | 宿主/POCO × IPv4/IPv6 × 各两次，共8/8成功；TLS校验和实际端点均匹配，不改设备网络设置 |
| 发布包安装 | 新安装宿主Frida17.26.3、REA17.23.2两套binding导入、深度doctor、20工具、关联入口与退出清理通过 |

本轮自动测试 **141/141** 通过，JS/Python语法检查通过。实际tarball安装时发现frida-compile的范围依赖曾拉取17.31.0；现将宿主frida直接依赖固定为17.26.3，源码锁文件和全新安装一致。未将未验证的新版本加入允许列表。

## WebView时间字段

`webview.network` 每条请求及 `webview.body.metadata` 共享快照，包含 `captureRevision`、`elapsed`、`response.timing`、`remoteIPAddress`、`remotePort` 和 `connectionReused`。证据图也保留原始CDP时刻、传输字节和派生耗时。

- CDP事件时间是单调秒；ResourceTiming偏移是相对requestTime的毫秒。两者分别换算。
- 宿主观测时长单独计时，pending在会话关闭时冻结。重定向前一跳已结束，不继续计算pending。
- 缺值、负值、倒序区间返回null。连接复用时DNS/连接/TLS耗时不补造；connect可能包含TLS，不能直接相加。
- 本轮真实CDP终态时刻比响应事件时刻早约3–4ms，responseToTerminalMs因此为null；这个现象没有被改成负耗时或零值。
- 公网开发脚本用固定30秒观测窗口，页面保留原20秒主动取消。响应头或终态晚到均不能升级为本轮成功；窗口外现场另存。部分报告、分阶段错误和清理结果均保留。

有限传输对照：`node scripts/webview-transport-control.mjs SERIAL NEW_DIRECTORY`，使用此前实际观察到的两个公开IP、固定域名/SNI、HTTP/1.1、20秒、零重试；它不替代WebView h2验收，也不改变DNS/VPN/代理配置。

## 尚不能宣称完成的内容

历史公网1成功/2超时及原生curl间歇超时仍有效。当前3/3和8/8说明本批条件下通过，**不能证明先前外部网络故障根因已修复或长期公网必然稳定**。工具的采集、分类、固定窗口和失败留证已完成；外部长期稳定性保持限制。

Godot C#与版本矩阵仍缺.NET Editor。真实第三方生产APK、更广R8/loader/框架版本、任意Compose/RN语义恢复、复杂托管泛型/byref/递归对象均未纳入本次有限适配。跨设备/ROM按约定不做，第三方RN保持开放inspector只读；Unity/Unreal/HarmonyOS NEXT继续暂缓。

测试App已停止，CDP转发已清理。本次交付为源码提交与推送，不创建新版本或执行npm发布；证据索引保留提交前的验收快照。
