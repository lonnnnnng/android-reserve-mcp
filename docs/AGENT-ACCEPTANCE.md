# 真实 Agent 验收

这项验收使用真实模型驱动 OpenCode/Pi 调用 MCP。宿主只准备自有 Compose 样本、核对设备/PID，并在观测就绪后点击真实按钮。Agent负责doctor、APK分析、attach、trace-java-group、status、framework.correlate、报告读取、unload和close。

脚本不包含模型凭据，不读取正式客户端配置。维护者先在权限为0700的私有目录准备本次配置，配置文件使用0600；不要把配置、完整模型请求或凭据提交到仓库。

## 隔离目录

每次创建新目录，避免把旧任务当成本轮证据：

- `run/`：空工作目录。
- `opencode.json`：本次provider/model以及唯一的android-reserve本地MCP。MCP指向当前源码，allowedRoots包含样本，workspace必须为`PRIVATE_ROOT/oc-work`；权限只允许android-reserve工具。
- `pi-agent/models.json`：本次实际可用的provider/model配置。
- `pi-agent/mcp.json`：唯一android-reserve服务，指向当前源码，workspace必须为`PRIVATE_ROOT/pi-work`；本验收使用`exposure=direct`、`timeout=120`（秒）。
- `pi-agent/settings.json`：本次模型设置，不加载额外扩展。
- `prompt.txt`：复制[提示词模板](../examples/fixtures/compose/agent-prompt.md)，填写APK绝对路径和[hook配置](../examples/fixtures/compose/trace-config.json)中不以smoke开头的字段。`__PID__`、`__SERIAL__`由驱动器填入。

OpenCode通过独立XDG目录和OPENCODE_CONFIG隔离；Pi通过PI_CODING_AGENT_DIR隔离，显式启用builtin:mcp。Pi自定义MCP适配扩展属于另一条客户端路径，不由本验收替代验证。CLI选项以本机help为准。

## 执行

先确认指定设备、匹配的既有Frida server和已安装自有样本。脚本不会安装APK、启动server、修改网络或选择设备。启动样本后执行，两个客户端顺序运行：

```zsh
adb -s SERIAL shell am start -W -n dev.androidreserve.compose/.MainActivity
python3 scripts/agent-client-smoke.py PRIVATE_ROOT opencode PROVIDER/MODEL SERIAL

adb -s SERIAL shell am start -W -n dev.androidreserve.compose/.MainActivity
python3 scripts/agent-client-smoke.py PRIVATE_ROOT pi PROVIDER/MODEL SERIAL
```

脚本使用OpenCode的low variant；请选本机已配置并支持此选项的模型。Pi使用私有settings中的推理设置。每个客户端最长600秒；失败保留JSONL、stderr、UI快照和任务，不能靠exit 0判成功。

## 验收标准与边界

三次真实按钮操作被采集，Compose显式协议关联passed且报告被Agent读取；所有任务终态一致，明确unload/close成功，shutdown账本closed。逐条截断、事件序号缺口、错误脚本或进程不得通过。

模型目录可能过时；unknown provider、流格式错误、推理预算耗尽应与MCP错误分开留证。一个模型或客户端通过不能证明所有provider兼容。模型生成的解释也须对照工具原件，例如doctor的“路径存在”不能写成引擎运行已通过。

本轮摘要见[evidence/agent-acceptance-20261205.json](evidence/agent-acceptance-20261205.json)。原始模型日志和私有客户端配置不随npm包发布。
