# Pi 宿主配置与扩展说明

[返回根 README](../README.md) · [安装与多宿主配置](../guides/setup-and-hosts.md) · [全量 Skill 目录](../skills/README.md) · [Pi UI 架构与许可](extensions/ui/README.md)

[Pi](https://pi.dev)（≥ 0.99.0）是本套件的并列主宿主之一，原生读取 `~/.agents/skills/`、原生 MCP（`~/.pi/agent/mcp.json`）与 `pi-subagents` 角色定义。配置模板位于 [`templates/pi/`](../templates/pi)。

## 一、模型、凭据与运行默认值

| 配置文件 | 职责与合并规则 |
| --- | --- |
| `~/.pi/agent/models.json` | 维护 `claude-newapi`（Anthropic，**`baseUrl` 填根域名**，Pi 自动追加 `/v1/messages`）、`codex-newapi`（OpenAI Responses，带 `/v1`）、`anthropic-newapi`（Anthropic 根域名）与 `gemini-newapi`（Google Generative AI，**必须带 `/v1beta`**） |
| `~/.pi/agent/settings.json` | 默认模型、思考档位（`codex-newapi/gpt-6-astra`、`codex-newapi/gpt-6.3-astra`、`codex-newapi/gpt-6.2-astra`、`codex-newapi/gpt-6.2-sol` 默认 `xhigh`，其余 `high`）、`defaultTools`（补齐 `grep/find/ls`）、指数退避重试（`maxRetries: 8`、`baseDelayMs: 4000`，累计约 17 分钟）及 `fullscreenWheelScrollLines: 3` |
| `~/.pi/agent/auth.json` | 内置 Coding Plan（如 `zai-coding-cn`、`kimi-coding`）密钥，权限 `0600`，字段级合并保留已有密钥 |

---

## 二、扩展包与本仓自研能力

`pi-setup.sh` 自动安装外部生态扩展，并将本仓源码装配至 `~/.pi/agent/vendor/agent-skills` 作为本地路径包加载（同时自动退役旧 `git:github.com/brilliantrough/agent-skills` 登记，防止双份冲突）：

### 1. 外部生态扩展包

- **`pi-subagents`** 与 **`pi-intercom`**：主流子代理运行时（T3 Code 原生适配渲染）与跨进程本地消息 Broker；
- **`@cortexkit/pi-magic-context`** 与 **`claude-mem` 官方 Pi 扩展**：会话自动压缩（接管 `session_before_compact`）与跨会话持久记忆召回（`mem_search` / `mem_timeline` / `mem_get_observations`）；
- **`@dietrichgebert/ponytail`**、**`pi-lens`**、**`pi-background-tasks@2.6.10`**：精简编码纪律、LSP 诊断/符号检索与后台 Shell / 只读委派唤醒；
- **`@juicesharp/rpiv-ask-user-question`**、**`@juicesharp/rpiv-btw`**、**`pi-autoname@0.6.8`**：结构化多选提问（支撑 `grilling` / `plan-brief`）、`/btw` 覆盖层侧问与基于 `codex-newapi/gpt-6.3-astra` 的会话自动命名。

### 2. 本仓内置扩展（`pi/extensions/`）

- **无边框个性化 UI（`/ui`、`/ui sidebar`）**：整合纳管的 Atelier 侧栏（含 HΣ/H₁ token 统计、TPS、R/W 及 `Subagents` / `Background` 折叠面板）、Zentui 编辑器（`opencode-copy-friendly`，`Enter` 发送 / `Shift+Enter` 换行）、无边框思考与工具调用折叠转录层，以及 `one-dark` 主题（`pi/themes/onedark.json`）。所有 TUI 渲染与命令严格受 `ctx.mode === "tui"` 门控，对 T3 Code RPC 与后台子代理零副作用（详见 [extensions/ui/README.md](extensions/ui/README.md)）。
- **`/goal` 无人值守续跑（`pi/extensions/goal.ts`）**：
  - `/goal <目标>` 默认挂载 [`goal-run`](../skills/base/goal-run/SKILL.md)；`/goal <skill> <目标>` 可指定任意已加载编排器（如 `/goal goal-explore <目标>`）；支持 `status` / `resume` / `stop` / `done`。
  - **独立复核放行门禁**：凡本轮目标涉及非 `.md` 文件修改，主会话必须在最后一次编辑后单独委派 `verification-reviewer`（T3 下为 `role="review"`），仅当独立审查输出末行包含 `GOAL REVIEW PASS` 时才接受主会话 `GOAL DONE` 结束续跑；存在运行中 `later`、后台任务或异步子代理时自动挂起等待唤醒，连续 3 轮无工具调用、异常或达 30 轮上限自动暂停。
- **`/later` 延迟唤醒（`pi/extensions/later.ts`）**：支持 `/later 5h <prompt>`、`list`、`cancel <id|all>`，到期以 `deliverAs: "steer"` 实时注入原会话；选装 [`agent-runtime`](../modules/agent-runtime/README.md) 后与多宿主共用跨进程持久化调度及 `/gpu-watch` 空卡监测。
- **`agent-bus` 同伴通信（`pi/extensions/agent-bus.ts`）**：提供 `agent_list`、`agent_send`（`to: ".."` 直达父级，支持 `steer` / `queue` 与 `reply_to`，限每分钟 10 条、单链 6 跳、8000 字符）与 `agent_wait`，支撑 [`multi-agent`](../skills/base/multi-agent/SKILL.md) 双同伴直连协同。
- **`image_gen` 画图与 `message-timing` 耗时统计**：与 OpenCode V2 / DSH 共用 [`image-gen/core.mjs`](../image-gen/README.md)（配置位于 `~/.local/share/agent-skills/image-gen.json`）；回合墙钟耗时以持久 custom entry 记录，不占用模型上下文。

---

## 三、原生 MCP、子代理角色与记忆版本守卫

- **原生 MCP（`~/.pi/agent/mcp.json`）**：默认配置远程 `web`（4 个高频检索工具 `direct`，其余按需 `tool_search` / `codemode` 发现归约）与本地 `codegraph`（`deferred`，各业务项目首次运行 `codegraph init` 建索引）。旧版共享 `~/.agents/mcp.json` 可通过 `pi-setup.sh` 或 `python3 pi/migrate-mcp.py --apply` 显式迁移。
- **原生子代理角色（`~/.pi/agent/agents/*.md`）**：部署 `explore`（默认 `codex-newapi/gpt-6.1-terra`）、`general`（默认 `codex-newapi/gpt-6.3-astra`）以及固定 `codex-newapi/gpt-6.3-astra` + `thinking: high` 的 `verification-reviewer`、`unslop-reviewer`、`consolidation-reviewer`（frontmatter 显式声明 `tools` 与 `advertise: true`）。
- **共享记忆组件维护**：
  - `claude-mem` 的后台 worker 为整机共享，`setup.sh` 在多宿主同时更新时在更新末尾统一恢复一次（仅当更新前已在运行时重启），并原样保护 `~/.claude-mem/settings.json`。
  - Pi 与 OpenCode 共用 `Magic Context` 的 `context.db`；升级 `Magic Context` 前须先停用所有共用宿主并备份数据库，确保两端插件版本同步（≥ 0.45），防止触发跨版本数据库守卫阻塞会话。
