# 共享提醒与 GPU 空卡监测

在 Linux、macOS 或 Windows 的 Git Bash 中运行 `bash setup.sh`，选择宿主和公共模块 `agent-runtime`（默认关闭）。需要支持 `node:sqlite` 的 Node.js，建议用套件准备的 Node 24。服务只安装一次。Pi、OpenCode、DSH 需加载新版套件部署；OpenCode 需加载 V2 插件包 1.0.33 或更新版。

**Windows**：使用原生 Node.js、Windows PowerShell 5.1 和支持 ACL 的本地磁盘。首次启动只给当前账户授予状态目录及子文件的访问权。已有目录权限不符时会拒绝启动，不改原权限。自定义 `AGENT_RUNTIME_DB` 和 `AGENT_RUNTIME_TOKEN_FILE` 必须直接放在 `AGENT_RUNTIME_HOME` 内。`.py` 探针按 `python`、`python3`、`py -3` 查找 Python 3；内置 NVIDIA 查询和 `.sh` 脚本需让服务从 PATH 找到 Git Bash。DSH 仍只支持 Linux/macOS。

选中 Codex、Claude Code 或 Antigravity 时，模块为对应客户端注册用户级 stdio MCP `agent_runtime`，提供 `later`、`gpu_watch` 和 [image_gen](../../image-gen/README.md)。生图在 MCP 子进程完成，不进入调度队列。安装前先准备好客户端；保留同名异源配置并报错。重启客户端后可直接说“30 分钟后提醒我看日志”。无需模型填写会话 ID。

| 宿主 | 到期后如何收件 |
| --- | --- |
| Codex | 服务调用 `codex queue --thread`，命令确认目标线程后才从收件箱移除。服务的 PATH 必须能找到支持 queue 的 Codex。Windows 可用 `codex.exe` 或 npm 全局安装的官方 CLI，提醒正文限 14000 个 UTF-16 码元。离线时等待原线程恢复。 |
| Claude Code | 需要本机会话消息和会话保存，Windows 注册需 `claude.exe`。找不到会话日志时拒绝新建任务（包括 `--no-session-persistence`）。接收器核对父进程登记，在原会话日志看到对应入站消息后才确认。切换会话后若提示身份变化，请重新连接 MCP。 |
| agy | 在顶层交互会话排程或恢复等待后调用一次 `runtime_wait`，允许它在后台运行。每次只收一条，仍有待办时重挂。未挂载时消息保留。确认点为写出工具结果，不保证模型已回复；非交互模式可能合并输出。 |
| DSH | 未选模块时沿用 `pi2dsh` 本地提醒。选中时原生 DSH 插件读取 session ID 与项目 cwd，提供 `/later`、`/gpu-watch` 及 `later`、`gpu_watch` 工具。事件进入 DSH 会话日志后确认，忙时加入 `followup` 队列；自定义探针只由用户输入 `/gpu-watch trust` 授权。 |

**切换前先处理原排程。** 用原来的 `/later list`、`/gpu-watch status` 核对各会话，等任务完成或手动取消，在新后端按需重建。模块不迁移或删除旧任务，原生 automation 仍可能触发。重载宿主后，适配器自动连接或启动本机服务。已安装但服务不可用时直接报错，不新建另一套本地定时器。

## 项目如何区分

宿主传入当前会话 ID 和工作目录的真实路径。服务按宿主、会话、目录隔离排程、监测状态和收件箱。每个会话在该目录下有一份监测，重新开启会替换它。Pi 从原目录恢复原会话，OpenCode 由服务端的项目插件接收，远程 TUI 不在客户端运行探针。

例如，项目 A 在 `.agents/gpu-watch.json` 写 `{"minFreeMiB":40000,"minIdleCards":2}`，项目 B 在自己的 `.agents/gpu-watch/probe.py` 查询集群队列。用 `gpu_watch(action="start")` 开始监测，结束用 `gpu_watch(action="stop")`。每轮按项目重读规则，命令指定的目标和间隔优先。每个自定义探针先由用户核对，再在项目目录执行下方 `node "$cli" trust`（Pi/OpenCode 也可用 `/gpu-watch trust`）。内容改变后重新确认，显式路径也不能跳过校验。首次采样只建立基线，之后仅提醒新增空卡。收到消息先复查卡况。详见 [gpu-idle-watch](../../skills/research/gpu-idle-watch/SKILL.md)。

## 启停与故障恢复

```bash
cli="${XDG_DATA_HOME:-$HOME/.local/share}/agent-skills/agent-runtime/lib/cli.mjs"
node "$cli" status
# 核对项目探针后才运行：node "$cli" trust [目标或脚本]
node "$cli" start
node "$cli" stop
```

- 服务每秒检查到期任务，GPU 按各自间隔采样（默认 10 分钟，最短 10 秒）。适配器长轮询收件，单次最长 25 秒，不调用模型轮询。服务使用启动时的环境；SSH、Python 和探针所用命令须在该环境下可用。
- 宿主退出后，正在运行的服务继续计时和采样。宿主不在线时只保存消息，不会自行启动模型。机器重启后需再启动服务或打开匹配的宿主；停机期间无法追溯瞬时空卡。服务重启后恢复 SQLite 状态，补处理到期任务。
- Pi 用 `followUp`，收到该消息的 `message_start` 才确认，忙时每 20 秒续租。OpenCode 用 `queue`，服务端接受消息后确认。DSH 用 `followup` 队列，入站用户消息写入会话记录后确认。Codex、Claude Code、agy 各按自身接收 API 核对。失败释放，领取者中断后租约在 60 秒到期。入队与确认之间崩溃可能重复投递，消息不是新的执行授权。
- `stop` 先核对 PID 和服务实例。Windows 通过认证请求关闭服务，不用强杀进程来模拟 POSIX 信号。
- 更新不自动重启已有服务。要停机或切回原后端，先处理共享任务并退出使用该服务的宿主，否则适配器会重新启动服务。Codex、Claude Code、agy 如需卸载，先在相应客户端移除 `agent_runtime` 登记。执行 `stop` 后，可把安装目录 `agent-skills/agent-runtime` 在数据目录下移走，再重开宿主。取消模块勾选只停更，不卸载。保留状态目录 `${XDG_STATE_HOME:-$HOME/.local/state}/agent-skills/agent-runtime`，其中含任务正文、数据库和私有令牌。

## 接入边界

服务只监听 `127.0.0.1:47831`，使用用户级 Bearer 令牌。宿主原生工具通过 `/api/v1/tool` 调用同一调度逻辑，适配器通过 `/api/v1/inbox/{claim,renew,ack,release}` 收件，不需要另注册同名 MCP 工具。Streamable HTTP 入口 `/mcp` 提供 `later`、`gpu_watch`，调用方必须由可信宿主填入 `X-Agent-Runtime-Host`、`X-Agent-Runtime-Session-ID`、`X-Agent-Runtime-Project-Root`（真实绝对路径，按 `encodeURIComponent` 编码）。普通静态 MCP 配置不会自动绑定当前会话。令牌代表本机用户权限，不能交给模型或不受信任的客户端；项目隔离用于路由，不是同一用户内的权限沙箱。
