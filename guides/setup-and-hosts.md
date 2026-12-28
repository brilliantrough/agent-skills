# 安装、凭据与多宿主配置指南

[返回根 README](../README.md) · [全量 Skill 目录](../skills/README.md) · [Pi 宿主配置](../pi/README.md) · [OpenCode V2 分发](../opencode/README.md) · [DSH 接入](../dsh/README.md) · [可选模块](../modules/README.md)

## 宿主定位与架构边界

本套件为多 Agent 工程与科研团队提供统一的质量门禁、工作流原语与可复现宿主配置。各宿主共享同一套 `~/.agents/skills/` 实体与用户级行为规范（[AGENTS.tail.md](../AGENTS.tail.md)），按客户端原生能力分层适配：

| 宿主 | 架构定位与适配深度 |
| --- | --- |
| **OpenCode V2**、**Pi** | **并列主宿主**。工作流、原生审查角色、跨会话记忆（`claude-mem` + `Magic Context`）、定时/空卡唤醒（`later` / `gpu_watch`）与 `agent-bus` 同步演进。 |
| **DeepSeek Harness（DSH）** | 仅限 Linux / macOS，锁定兼容运行时（dsh `0.2.1-rc.2`、TUI `0.5.3`、pi2dsh `0.27.1`），通过原生 preset 与 `pi2dsh` 跟进核心工作流（详见 [dsh/README.md](../dsh/README.md)）。 |
| **Antigravity（agy / Orca / T3）**、**Codex**、**Claude Code** | **Best-effort 轻量集成**。共用全部 Skill 与用户级规范块，按需接入原生 Reviewer 角色与 [`agent-runtime`](../modules/agent-runtime/README.md) stdio MCP（提供跨端 `later`、`gpu_watch` 与 `image_gen`），不重复移植重型宿主插件。 |

用户级公共规范块统一写入各宿主全局指令文件（OpenCode `~/.config/opencode/AGENTS.md`、Pi `~/.pi/agent/AGENTS.md`、DSH `$DSH_HOME/AGENTS.md`、Codex `~/.codex/AGENTS.md`、Claude Code `~/.claude/CLAUDE.md`、Antigravity `~/.gemini/AGENTS.md`），不污染业务项目自身的 `AGENTS.md`。

---

## 统一入口与单宿主安装命令

### 1. 统一入口 `setup.sh`（推荐）

```bash
# 远程一键安装或按本机已保存偏好增量同步
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/setup.sh)"

# 本地克隆工作树常用参数
bash setup.sh                                # 沿用本机已保存的宿主名单、Skill 组与模块偏好更新
bash setup.sh --choose                       # 重新交互选择宿主、Skill 组及可选模块并更新偏好
bash setup.sh --hosts opencode,pi,antigravity # 显式设定本机维护的宿主集合
bash setup.sh --hosts all                    # 选中当前操作系统支持的全部宿主（Windows 自动跳过 dsh）
bash setup.sh --hosts none                   # 仅同步共享 Skill、外部设计依赖与 Claude/Antigravity 发现链接
```

- **单次取源与公共分发**：每轮仅拉取一次受管源码克隆（`${XDG_DATA_HOME:-~/.local/share}/agent-skills/source`，开发验证可通过 `AGENT_SKILLS_SOURCE="$PWD"` 只读指定本地工作树），统一校验并按需置备 **Node >= 24.15**（fnm）、**Bun >= 1.1.31**（含 `bun:sqlite` 校验）与 **uv**，共享 Skill 与 `hosts: any` 公共模块每轮只执行一次。
- **按选中名单隔离更新**：仅对勾选宿主写入插件、审查角色与客户端配置；从名单移除某宿主只停止后续更新，不执行卸载或删库。

### 2. 单宿主入口与仅同步 Skill

| 目标 | 执行命令 | 说明 |
| --- | --- | --- |
| **OpenCode V2** | `bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/opencode-setup.sh)"` | 仅支持 V2（运行前先退出 TUI 与后台服务）；仅刷插件传 `-- --plugins-only`，只读预检传 `-- --check`，详见 [opencode/README.md](../opencode/README.md) |
| **Pi** | `bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/pi-setup.sh)"` | 部署 Pi 配置模板、npm 扩展包、本仓 vendor 扩展与三类审查角色，详见 [pi/README.md](../pi/README.md) |
| **DSH（Linux/macOS）** | `bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/dsh-setup.sh)"` | 部署固定版本 DSH 运行时与受管 profile patch，详见 [dsh/README.md](../dsh/README.md) |
| **Codex** | `bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/codex-setup.sh)"` | 配置 `claude-mem`、Ponytail、`codegraph` MCP 与原生 TOML 审查角色（详见下方 Codex 章节） |
| **仅同步 Skills（含 Claude Code）** | `bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/skills-sync.sh)" -- base` | 可追加 `research accel kb ppt` 或传 `all`；检测到 `~/.claude` 时自动建立 `~/.claude/skills/*` 链接并部署三类审查角色与 `~/.claude/CLAUDE.md` |
| **Antigravity 单端同步** | `bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/skills-sync.sh)" -- --antigravity base` | 维护 `~/.gemini/config/skills/*` 链接、合并基础 MCP（同步桥接已存在的 T3 隔离目录）并写入 `~/.gemini/AGENTS.md`（注意 Antigravity 单规则文件上限 24,000 字节）；通过 `setup.sh` 运行且本机具备 `claude-mem` runtime 与 Bun 时自动安装官方 Antigravity `claude-mem` 插件 |

---

## 前置选择与本机偏好持久化

所有安装入口均遵循**先只读探测、开头一次性收集全部交互决策、确认后无停顿连续执行**的契约。非敏感偏好以 `0600` 权限原子保存至 `${XDG_CONFIG_HOME:-~/.config}/agent-skills/preferences.conf`（需所在文件系统支持硬链接 `link`，永不写入密钥）：

| 运行模式 | 决策行为 |
| --- | --- |
| 默认交互 | 存在历史偏好时展示摘要，一次确认即可复用；新增普通项取默认值，新增高风险项（如重启共享 `claude-mem` worker、刷新共享 `Magic Context` 缓存）单独确认 |
| `--choose` | 忽略历史偏好，逐项重新选择并覆盖保存新偏好 |
| `-y` / `--yes` / `ASSUME_YES=1` | 非交互复用已保存偏好，缺失或新增项取内置默认值（注意：可选组 `research`/`accel`/`kb`/`ppt` 默认值为跳过，非全选） |
| `--check` / `--plugins-only` | 不改写 `preferences.conf` |

---

## 首次部署：网关与 API 凭据

Pi、OpenCode V2 与 Codex 在前置阶段统一检查凭据槽位；**本机已存在非空值或 `<占位符>` 均视为已配置，重跑不再追问**（DSH 凭据机制见 [dsh/README.md](../dsh/README.md)）：

1. **统一网关地址**：默认填入 `https://api.pezayo.com/v1`（输入 `-` 保留占位符）。脚本自动适配各协议后缀：`pi/models.json` 中 Anthropic 协议取根域名、OpenAI 协议保留 `/v1`、Gemini `google-generative-ai` 补 `/v1beta`；同时写入 `opencode.json`、`~/.claude-mem/settings.json` 与 `magic-context.jsonc`。
2. **6 个 API 密钥槽位与可选 Web MCP**：
   - 模型路由槽位（写入 `opencode.json` / `pi/models.json`）：`claude-newapi`（Anthropic 协议）、`codex-newapi`（OpenAI Responses 协议）、`anthropic-newapi`（国产模型 Anthropic 协议）、`gemini-newapi`（Gemini 协议）；
   - 记忆与检索槽位：`magic-context.jsonc` 的 `embedding.api_key`（OpenAI Embedding 协议）、`~/.claude-mem/settings.json` 的 `CLAUDE_MEM_OPENROUTER_API_KEY`（OpenAI Chat Completions 协议），以及可选的 `mcphub` Web MCP URL。
3. **无人值守预填环境变量**：支持通过 `PI_GATEWAY_BASE_URL`、`PI_GATEWAY_API_KEY`（全局默认回退）或分槽位 `PI_{CLAUDE,CODEX,ANTHROPIC,GEMINI}_NEWAPI_API_KEY`、`PI_EMBEDDING_API_KEY`、`PI_CLAUDE_MEM_API_KEY`、`PI_IMAGE_GEN_API_KEY`、`MCPHUB_HOST` 预注入。内置 Coding Plan 密钥（如 `zai-coding-cn` / `kimi-coding`）按需在 `~/.pi/agent/auth.json` 手工补填。

---

## Windows（Git Bash）环境适配

Windows 平台统一以 **Git for Windows（Git Bash）** 执行全部 `setup.sh` / `*-setup.sh`（请勿在 PowerShell 中直接调用指向 WSL 的裸 `bash.exe`；WSL 环境完全按 Linux 处理）：

```powershell
winget install --id Git.Git -e --source winget
```

- **运行时自动置备**：缺少 Node 24、Bun、`uv` 或 Python 3 时，脚本在前置确认后通过 `fnm`、`uv`（自管理 Python 3.12）及官方 MinGW 安装脚本补齐；配置文件路径自动转换为原生 `C:/...` 并补齐 `.exe`，`uv` 镜像配置写入 `%APPDATA%\uv\uv.toml`，无 uid 时 `claude-mem` worker 端口固定取 `37777`（`37700 + 77`）。
- **Pi 终端与 mintty 适配（仅 `pi-setup.sh`）**：自动校验 `bun:sqlite` 可执行性，在登录加载链（`.bash_profile` / `.bashrc`）受管块中幂等维护 Bun `PATH`；`TERM_PROGRAM=mintty` 时按需补齐 `CtrlShiftShortcuts=yes`、`CopyOnSelect=yes`（若已开 `CtrlExchangeShift` 则跳过防冲突），首次默认设 `tuiMode: regular`（保留已有显式 `fullscreen` 配置）。修改终端配置后需新开 Git Bash 窗口生效。

---

## Codex 插件配置（Best-Effort）

要求已安装 Codex ≥ 0.128.0（原生自定义角色需 ≥ 0.158.0）、Python ≥ 3.11、Node ≥ 20、`curl` 与 `git`：

- `codex-setup.sh` 自动备份 `${CODEX_HOME:-~/.codex}/config.toml`，接入 `claude-mem@claude-mem-local`（优先复用本机已有 `thedotmack` runtime 并保护 `~/.claude-mem/settings.json`）、`ponytail@ponytail`、`codegraph` 本地 MCP、已有 `web` MCP 以及三份原生 TOML 审查角色（`~/.codex/agents/*.toml`）。
- 安装后首次启动：填妥记忆后端密钥 → 执行 `npx claude-mem@latest start` → 在 Codex 内执行 `/hooks` 审阅信任 Hooks 并重开会话 → 用 `/mcp` 核对服务连通性。

---

## 字段级配置合并与隐私保留边界

重复运行安装脚本严格幂等，变更前自动生成相邻 `.bak*`（或 `.agent-skills-backups/`）备份，内容无变化零写入：

- **敏感值递归保留**：凡键名命中 `SENSITIVE`（`api_key`、`secret`、`token`、`password`、`credential`、`bearer`、`auth`、`cookie`、`webhook`、`base_url`、`url`、`endpoint`、`host` 等）或模板值为 `<YOUR_*>` 占位符，**本机已有非空值永不覆盖**（模型列表按 `id` 对齐保留嵌套敏感字段；数值型 `maxTokens` 随模板刷新）。回归契约见 `tests/merge-private-preservation.py` 与 `tests/merge-symlink-writethrough.sh`。
- **受管范围与本地扩展共存**：四个 `*-newapi` Provider、`web`/`codegraph` 本地 MCP（远程带 `url` 的自定义 CodeGraph 保留不接管）及三类 Reviewer 角色的模型档位随模板更新；用户自行添加的其他 Provider、第三方插件、自定义角色与会话数据库原样保留。`mcphub-web` 旧名在合并前自动无损迁移为 `web`。

---

## 存量项目公共规范块迁移

当前版本统一将 [AGENTS.tail.md](../AGENTS.tail.md) 写入宿主用户级全局指令文件。若早期版本曾在业务仓库根 `AGENTS.md` 尾部写入过历史受管块，可在完整 Git 历史克隆下按需预览并清理（改前自动留 `.bak-*`，被手工修改过的定制块自动保留并告警）：

```bash
python3 scripts/migrate-agents-tail.py PATH/TO/PROJECT           # 只读预览
python3 scripts/migrate-agents-tail.py PATH/TO/PROJECT --apply   # 确认清理历史受管块
```
