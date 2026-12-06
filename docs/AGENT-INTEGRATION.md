# Agent 接入指南

`android-reserve-mcp` 是一个本地 MCP stdio 服务。Agent 启动一个 Node.js 子进程，通过标准输入输出调用它；当前项目没有把 MCP 协议暴露成公网 HTTP 服务。需要远程使用时，应在运行 Agent 的机器上部署本项目，或另外部署受控的 MCP 网关。

GitHub、源码及npm版本均为`0.6.3`，已核对发行tarball字节一致；本机OpenCode/Pi服务pin已升级并验收`0.6.3`。要求 Node.js `>=26.12.1`。迁移与发布状态见[0.6.3发布说明](RELEASE-063-20261206.md)。

## 通用准备

```zsh
npm install -g android-reserve-mcp@0.6.3
node "$(npm root -g)/android-reserve-mcp/src/cli.js" --version
```

需要当前 `0.6.3` 源码时，使用 GitHub tag：

```zsh
git clone --branch v0.6.3 https://github.com/lonnnnnng/android-reserve-mcp.git
cd android-reserve-mcp
npm ci --ignore-scripts
```

如果 Agent 的图形界面没有继承终端的 PATH，使用 `node` 的绝对路径，例如：

```zsh
/absolute/path/to/node "$(npm root -g)/android-reserve-mcp/src/cli.js" \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace
```

`--allowedRoots` 是必需的安全边界建议项：只允许读取 APK、源码、导出目录和其他分析输入。`--workspace` 保存任务、日志、报告和证据图，建议使用独立目录。

也可以直接使用仓库源码：

```zsh
node /absolute/path/android-reserve-mcp/src/cli.js \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace
```

配置完成后，先让 Agent 调用 `doctor`，再调用 `apk.inspect`。长任务会返回任务 ID，必须继续用 `jobs.status` 和 `artifacts.read` 读取结果。

## OpenCode

OpenCode 将服务直接放在 `mcp.android-reserve`，不要增加 `servers` 层。可在 `opencode.json` 或 `opencode.jsonc` 中配置：

```json
{
  "mcp": {
    "android-reserve": {
      "type": "local",
      "command": [
        "node",
        "/absolute/path/android-reserve-mcp/src/cli.js",
        "--allowedRoots",
        "/absolute/path/apk-projects"
      ],
      "timeout": 30000,
      "environment": {
        "REA_JADX_HEAP_MIB": "4096",
        "REA_JADX_ACTIVE_PROCESSOR_COUNT": "2"
      },
      "enabled": true
    }
  }
}
```

配置后执行 `opencode mcp list` 验证连接。CLI 参数随客户端版本变化，添加命令以本机 `opencode mcp add --help` 为准。

OpenCode 中工具通常会显示为 `android-reserve_*`。如果暂时不想让某个 Agent 使用它，可以通过 OpenCode 的 `tools` 或 Agent 级配置关闭 `android-reserve_*`，无需删除 MCP 连接。仓库内有可复制的 [examples/opencode.json](../examples/opencode.json)。

## Claude Code

Claude Code 推荐使用 CLI：

```zsh
claude mcp add --transport stdio android-reserve -- \
  node /absolute/path/android-reserve-mcp/src/cli.js \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace

claude mcp list
```

项目级 `.mcp.json` 使用 `mcpServers`：

```json
{
  "mcpServers": {
    "android-reserve": {
      "type": "stdio",
      "command": "node",
      "args": [
        "/absolute/path/android-reserve-mcp/src/cli.js",
        "--allowedRoots",
        "/absolute/path/apk-projects",
        "--workspace",
        "/absolute/path/android-reserve-workspace"
      ]
    }
  }
}
```

Claude Desktop 的开发者 MCP 配置也使用同样的 `mcpServers` 结构；在设置中的 Developer 页面打开配置文件，不要把上面的项目路径写成相对路径。

## Codex CLI

Codex CLI 使用 `~/.codex/config.toml` 管理 MCP。推荐用命令添加，避免手写 TOML：

```zsh
codex mcp add android-reserve -- \
  node /absolute/path/android-reserve-mcp/src/cli.js \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace

codex mcp list --json
```

等价的 `config.toml` 片段是：

```toml
[mcp_servers.android-reserve]
command = "node"
args = [
  "/absolute/path/android-reserve-mcp/src/cli.js",
  "--allowedRoots",
  "/absolute/path/apk-projects",
  "--workspace",
  "/absolute/path/android-reserve-workspace"
]
startup_timeout_sec = 10
tool_timeout_sec = 3600
```

如果需要环境变量，用 `codex mcp add --env KEY=value` 或在同一段配置中增加 `env = { KEY = "value" }`。不要把 API Key 写进仓库配置；优先使用环境变量或 Codex 自己的 provider 配置。

本机测试使用临时 `CODEX_HOME` 完成了 `mcp add` 和 `mcp list --json`，没有修改你的真实 Codex 配置。

## Pi

Pi 使用全局 `~/.pi/agent/mcp.json`，项目级配置使用项目目录下的 `.pi/mcp.json`：

```zsh
# 全局
pi mcp add android-reserve -- \
  node /absolute/path/android-reserve-mcp/src/cli.js \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace

# 当前项目
pi mcp add android-reserve --local -- \
  node /absolute/path/android-reserve-mcp/src/cli.js \
  --allowedRoots /absolute/path/apk-projects \
  --workspace /absolute/path/android-reserve-workspace

pi mcp list --json
```

对应的项目配置结构：

```json
{
  "mcpServers": {
    "android-reserve": {
      "command": "node",
      "args": [
        "/absolute/path/android-reserve-mcp/src/cli.js",
        "--allowedRoots",
        "/absolute/path/apk-projects",
        "--workspace",
        "/absolute/path/android-reserve-workspace"
      ]
    }
  }
}
```

Pi 的项目级 MCP 只有在项目被信任后才会连接；未信任时 `pi mcp list` 会明确提示配置被忽略。

## 本机四个 Agent 的验证结果

2026-11-14 在本机用当前安装版本做了配置级检查：

| Agent | 本机版本 | 验证结果 |
| --- | --- | --- |
| Codex CLI | `0.169.0` | 临时 `CODEX_HOME` 中 `mcp add`、`mcp get --json` 成功 |
| Claude Code | `2.1.325` | 本地 scope 健康检查显示 `Connected`，测试条目已移除 |
| OpenCode | `1.19.5` | 本地 stdio 健康检查显示 `connected`，测试条目已移除 |
| Pi | `1.5.2` | 临时全局配置健康检查显示 `connected`，返回本服务 20 个工具 |

这些检查验证配置格式和客户端管理命令，不代替每个 Agent 对真实 APK 任务的完整端到端验收。

## 连接后的第一步

在任何 Agent 中按下面顺序检查：

1. 调用 `doctor`，确认 Node、Python、JADX、apktool、Android SDK 和 REA 状态。
2. 调用 `apk` 的 `inspect`，确认 APK 路径在 `allowedRoots` 内。
3. 对长任务调用 `jobs.status`，不要把首次返回的任务 ID 当成分析结果。
4. 使用 `artifacts.read` 分页读取 `result.json`、日志和报告。
5. 需要动态分析时，明确设备序列号、包名和 PID；不要让 Agent 自动选择手机。

## 来源与版本说明

配置字段会随客户端版本变化；本指南按 2026-11-14 访问的官方文档和本机 CLI 帮助整理。接入前仍应打开客户端自己的 MCP 设置页确认路径和字段：

- [OpenCode MCP servers](https://opencode.ai/docs/mcp-servers/)
- [Claude Code MCP](https://code.claude.com/docs/en/mcp)
- [Codex MCP](https://developers.openai.com/codex/mcp)
- [Pi CLI](https://github.com/badlogic/pi-mono)

## 0.6.1真实Agent验收

完整流程、隔离配置和明确的模型失败边界见[真实Agent验收](AGENT-ACCEPTANCE.md)。Compose现在可从已完成的Frida status任务直接关联，无需Agent将事件复制到新文件。配置连接检查与真实模型调用分别记录。

## 0.6.2流程与客户端迁移

2026-12-06已备份两套配置，OpenCode/Pi正式pin均升级为npm 0.6.2，各自实际npx命令返回0.6.2。OpenCode隔离载入正式服务条目后connected；Pi实际codemode → pi-mcp-adapter 7.0.1 → 已发布MCP验证了doctor、四种recipe、静态APK任务、jobs状态及artifacts分页。Pi此次不调用模型；已有会话需重启。allowedRoots、workspace、其他服务/provider和Pi codemode设置保持原值。证据见[本轮进展](NEXT-ITERATION-20261206.md)。

0.6.3包含RN新鲜窗口、Catalog/OkHttp关联、观测计划及8种recipe。npm 0.6.3已发布并与GitHub资产核对一致，客户端升级结果见下方验收记录。0.6.2客户端不包含这些增量。


## 0.6.3客户端升级验收

2026-12-06已分别备份OpenCode和Pi完整配置，仅将android-reserve的npm包pin从0.6.2改为0.6.3。实际npx命令均返回0.6.3，allowedRoots、workspace、其他服务/provider及Pi codemode保持原值。备份保存在本机服务目录的client-backups中，个人完整配置不进入仓库。

OpenCode1.19.6用正式服务条目的隔离副本确认单服务connected；Pi1.8.0经原有pi-mcp-adapter7.0.1的实际codemode确认doctor0.6.3、8种流程、APK任务、状态与分页、Catalog原件离线重算及含503的报告分页。此次使用确定性SDK调用，没有模型推理或手机操作；验收实例退出清理已确认。已有会话需重启以加载新pin，未强制中断正在运行的客户端。证据见[client-upgrade-063-20261206.json](evidence/client-upgrade-063-20261206.json)。
