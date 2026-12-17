# OpenCode v2 适配

`opencode-setup.sh` 只部署 V2 预构建包。1.0.33 起支持与 Pi 共用 `agent-runtime`；在统一 `setup.sh` 中另选该模块，Windows 使用 Git Bash。切换前先处理旧排程，安装后重启 OpenCode 服务。

正常安装、旧散装／v1 迁移均走 [统一 setup](../README.md#安装与更新)，不手工删旧入口。`--plugins-only` 更新插件，并询问官方 claude-mem runtime／入口／MCP 更新；通用 skills 和环境配置需运行完整 setup。

| 文件 | 职责 |
| --- | --- |
| `index.js` | 注册 v2 服务端能力，并清理注册资源；Ponytail 由官方包原生加载 |
| `runtime-adapter.js` | 选装 `agent-runtime` 时，按会话工作目录接收 `later` 和 GPU Watch 消息，核对目标后用 `delivery: "steer"` 实时引导投递。以下两项的原生调度仅在未安装时使用 |
| `later.js` | 注册顶层直调 `later` 工具（`codemode: false`）；启用 `experimental.automation` 时持久化到当前会话，不可用时回退进程内定时器并明确标出内存态 |
| `gpu-watch.js` | 注册顶层直调 `gpu_watch` 工具（`codemode: false`）；按当前项目 `.agents/gpu-watch*` 解析配置与探针并校验信任指纹，启用 `experimental.automation` 时经 `gpu-watch-runner.mjs` 跨重启持续监测空卡，不可用时退回内存定时并标出内存态 |
| `request-affinity.js` | 会话级缓存键、sticky session 请求头 |
| `context-rewrite.js` | 近期纠错；复用 `context-rewrite/core.mjs` |
| `image-gen.js` | `image_gen` 画图工具；复用 `image-gen/` 核心，图片以 data URI 的 file part 返回 |
| `agent-bus.js` | `agent_list`、`agent_send` 与 `agent_wait`；通过会话收件箱或直达等待者向主 agent、子 agent 和同级 agent 双向发消息 |
| `tui.js` | CLI 自动发现的 TUI 入口：在当前会话右栏显示 Later 与 GPU Watch 状态；未使用时隐藏 |
| `later-cli.js` | TUI 输入 `later 5h 检查结果`（支持 `5.5h`、`1h30m` 等）、`later list`、`later cancel <id|all>` 与 `/later`，与工具端共用 `later.js` 逻辑 |
| `gpu-watch-cli.js` | TUI 输入 `/gpu-watch on [目标] [间隔]`、`trust [目标或脚本]`、`status`、`now`、`off`，与服务端共用 `gpu-watch.js` 逻辑 |

Magic Context 使用其自身的 v2 入口，兼容基线至少 **0.45**；本包须在它之后加载。setup 单独询问刷新、默认 N：确认后备份移走 latest 缓存并改回官方 npm 登记，下次启动下载；未确认只警告、保留现状并继续其他插件，不表示 Magic Context 已可用。setup 不访问共享库。notify 不包含在本包中，旧入口备份停用。上下文纠错复用 [acp-kernel](https://github.com/ranxianglei/acp-kernel) 0.0.101；部署须附带 `context-rewrite/ACP-KERNEL-LICENSE`，保留许可证及出处标注。

## 构建和部署

统一构建／发布命令见 [分发说明](../README.md)。配置目录的 `v2/` 是目录包，须在 `opencode.json` 的 `plugins` 中登记**目录**，不是 `index.js`：

```json
{
  "plugins": [
    "<已安装且支持 v2 的 Magic Context 包目录>",
    "@dietrichgebert/ponytail",
    {"package": "<配置目录>/v2"}
  ]
}
```

运行依赖：

- 配置目录：`OPENCODE_CONFIG_DIR`，否则 `$XDG_CONFIG_HOME/opencode` 或 `~/.config/opencode`。
- `plugins/claude-mem.js`：官方 claude-mem bundle，自带 OpenCode v1 `server` 与 v2 `setup`；setup 维护最新版，agent-skills 不再代理其 hooks。
- `v2/` 目录包：本仓自维护能力；包含 later、context_rewrite、请求亲和性等，不包含 claude-mem wrapper。

Ponytail 缺包由宿主启动时自动下载；已有包由宿主手动更新，或在 setup 查询版本后确认刷新缓存。Ponytail 普通登记有新版默认 Y，钉版／本地路径默认 N；Magic Context 单独默认 N。setup 不手填缓存、不调用宿主 plugin CLI；确认刷新只安排下次下载，不代表已加载成功。不要把上面占位示例整体覆盖到现有配置。

setup 将本套件旧入口移入 `$CFG/.agent-skills-backups/<时间戳>/`，避免与 `plugins/` 自动发现重复；不删除会话库、认证或外置文件。CLI 自动发现本包的 `tui.js`，不要在 `cli.json` 中再登记旧 `tui-plugins/later`。主题、快捷键使用 `cli.json`；完整 setup 可确认更新按键，插件模式不统一按键。首次从旧 TUI 配置接入时，setup 准备 `tui.json`，由宿主首启迁移 UI 和 state。

宿主升级前先停进程、备份，再升级二进制并运行 setup；会话数据库迁移由 OpenCode 正常启动完成。Magic Context 的共享库升级是另一项维护任务。

TUI 通过服务端 RPC 确认排程后端。选装共享服务后，TUI 与工具共用排程；RPC 缺失、后端不明或服务异常时直接报错，不另建定时器。只有服务端明确未安装共享服务且启用 `experimental.automation` 时，`later` 工具与 TUI 共用按会话隔离的持久化排程（以 `later:` 前缀区分，跨 TUI 退出、60 分钟目录空闲驱逐与服务重启保留）；禁用或不可用时退回进程内 `setTimeout` 独立排程，失败时输出日志不再静默吞错。OpenCode 上游边界仍适用：原生 `/goal` 不会仅因 `later` 排程暂停等待；`opencode acp` 在空闲时退订消息流且实时流不推 `user_message_chunk`，需触发 `loadSession` 重放才能在 ACP 前端看到完整注入历史。

## 输出与会话

- 大输出使用宿主原生截断提示、输出文件与 Read offset/limit；本包不再自动外置或注册 `context_output_read`。
- 既有 `[context_output]` 文件保留，可按普通文本分页读取；setup 不删除历史快照。
- codemode 子调用保留原数据；`context_rewrite` 只能直接调用。
- v2 纠错通过 `session.context` 读取当前宿主上下文、重建调用索引，随后只过滤本轮发送视图；不删除原始记录，也不重建 MC 已经隐藏的消息。

### Agent 间消息（OpenCode 2.4.3）

`agent_list()` 默认只列当前会话树中可寻址的未归档会话；空闲表示上次运行已结束，不保证仍有 Agent 等待。给直属父级用 `agent_send({to:"..", text:"…"})`，给同伴复制名单中的 `to`。跨树时用 `agent_list({scope:"all"})` 分页查找并复制完整 ID；回复时将来信的 `Message-Id` 填入 `reply_to`。默认 `steer` 在对方下一次模型请求前送达，`queue` 等对方完成当前工作。回执表示原生收件箱已受理。模板的 `experimental.subagent_depth: 2` 允许子 agent 再开一层。

OpenCode V2 的工具结果没有 Pi 的顶层 `isError`／`details` 字段：成功回执放在 tool metadata，失败进入原生 error state，守卫详情放在同一 metadata 中。
