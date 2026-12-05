执行一次 Android MCP 验收，只使用 android-reserve MCP 工具，不调用 shell、文件写入或任意脚本注入。

授权设备 serial=__SERIAL__，包名 dev.androidreserve.compose，宿主刚核验的 PID=__PID__。只操作该设备和进程。

1. 调用基础 doctor。注意 server.version 是本 MCP 版本，不是 REA 或 Frida 版本；路径存在不等于深度检查通过。
2. 对 __APK_PATH__ 调用 apk inspect，等待 jobs.status 终态，读取 artifacts result.json。
3. 直接 frida attach，明确 deviceId 和 pid。每个长任务均等待 jobs.status，读取 result.json 取得 session_id/script_id。
4. 调用 trace-java-group，增加 action 和 sessionId，配置如下：__HOOK_CONFIG_JSON__。
5. 轮询当前 session 的 frida status，最多 15 次。宿主验收驱动器会在 java-group-ready 后点击三个真实按钮，你无需点击。每次状态任务完成后，用 framework correlate、profile=compose、sourceJobId=<该状态任务ID>、scriptId=<当前脚本ID> 分析，等待并读取关联 result.json。partial 时保留 reasons 并继续，直到 passed 或次数耗尽。不要自己改写事件文件，不要拼接、排序或去重。
6. 无论成功或失败，都先 frida unload 当前脚本，再 close 当前会话，等待任务完成并读取结果。
7. 简短报告 APK 摘要、关联状态和限制、任务 ID、会话/脚本 ID、清理结果。不能把自有显式协议通过推广为任意 Compose 支持。
