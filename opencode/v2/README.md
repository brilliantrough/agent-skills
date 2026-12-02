# OpenCode v2 适配

已在 OpenCode **2.0.26** 验证；通过 `opencode-setup.sh` 自动选择 v2 预构建包。v1 使用独立资产，两端复用公共逻辑，不是同一双入口自维护包；Pi 入口不在此包中。

正常安装、旧散装／v1 迁移均走 [统一 setup](../README.md#安装与更新)，不手工删旧入口。`--plugins-only` 更新插件、context-mode 自带 skills，并询问官方 claude-mem runtime／入口／MCP 更新；通用 skills 和环境配置需运行完整 setup。

| 文件 | 职责 |
| --- | --- |
| `index.js` | 注册 v2 服务端能力，并清理注册资源；Ponytail 由官方包原生加载 |
| `legacy-tools.js` | 直接调用 context-mode v2 原生 `setup(ctx)`；仅转换 later 的旧工具与会话事件 |
| `request-affinity.js` | 会话级缓存键、sticky session 请求头 |
| `context-rewrite.js` | 近期纠错；复用 `context-rewrite/core.mjs` |
| `image-gen.js` | `image_gen` 画图工具；复用 `image-gen/` 核心，图片以 data URI 的 file part 返回 |
| `agent-bus.js` | `agent_list` 与 `agent_send`；通过会话收件箱向主 agent、子 agent 和同级 agent 发消息 |
| `tui.js` | 目录包的 TUI 入口，转发到 `later-cli.js`，由 CLI 自动发现 |
| `later-cli.js` | TUI 输入 `later 5h 检查结果`、`later list`、`later cancel all`，以及 `/later` |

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
- `vendor/context-mode/`：独立 release 产物，由适配层调用其 v2 原生 `setup(ctx)`；不转发旧 hooks，也不再把 ctxm 工具钉入 codemode。
- `plugins/claude-mem.js`：官方 claude-mem bundle，自带 OpenCode v1 `server` 与 v2 `setup`；setup 维护最新版，agent-skills 不再代理其 hooks。
- `v2/` 目录包：本仓自维护能力；包含 context-mode 调用、later、context_rewrite、请求亲和性等，不包含 claude-mem wrapper。

Ponytail 缺包由宿主启动时自动下载；已有包由宿主手动更新，或在 setup 查询版本后确认刷新缓存。Ponytail 普通登记有新版默认 Y，钉版／本地路径默认 N；Magic Context 单独默认 N。setup 不手填缓存、不调用宿主 plugin CLI；确认刷新只安排下次下载，不代表已加载成功。不要把上面占位示例整体覆盖到现有配置。

setup 将本套件旧入口移入 `$CFG/.agent-skills-backups/<时间戳>/`，避免与 `plugins/` 自动发现重复；不删除会话库、认证或外置文件。CLI 自动发现本包的 `tui.js`，不要在 `cli.json` 中再登记旧 `tui-plugins/later`。主题、快捷键使用 `cli.json`；完整 setup 可确认更新按键，插件模式不统一按键。首次从旧 TUI 配置接入时，setup 准备 `tui.json`，由宿主首启迁移 UI 和 state。

宿主升级前先停进程、备份，再升级二进制并运行 setup；会话数据库迁移由 OpenCode 正常启动完成。Magic Context 的共享库升级是另一项维护任务。

输入框排程与 Agent 工具排程独立，分别查询／取消。本包的 TUI 定时器随 TUI 退出清除；Agent 工具定时器随服务端退出清除。关闭 TUI 不一定会停止 v2 后台服务。

## 输出与会话

- 大输出使用宿主原生截断提示、输出文件与 Read offset/limit；本包不再自动外置或注册 `context_output_read`。
- 既有 `[context_output]` 文件保留，可按普通文本分页读取；setup 不删除历史快照。
- codemode 子调用保留原数据；`context_rewrite` 只能直接调用。
- v2 纠错通过 `session.context` 读取当前宿主上下文、重建调用索引，随后只过滤本轮发送视图；不删除原始记录，也不重建 MC 已经隐藏的消息。

### Agent 间消息（OpenCode 2.4.3）

`agent_list` 列出同一服务内未归档的会话。用 `agent_send` 按会话 ID 或标题发送；回复时带上 `reply_to`，取值为原消息头的 `Message-Id`。默认 `steer` 在对方下一次模型请求前送达，`queue` 等对方完成当前工作。回执表示原生收件箱已受理。模板的 `experimental.subagent_depth: 2` 允许子 agent 再开一层。

OpenCode V2 的工具结果没有 Pi 的顶层 `isError`／`details` 字段：成功回执放在 tool metadata，失败进入原生 error state，守卫详情放在同一 metadata 中。
