# agent-skills

研究团队的 Agent 工作底座：共同质量底线、推荐流程与可复现配置，连接按需使用的专业能力。一条命令安装 skills、配置插件；宿主、模型、个人体验与专业组件允许选择。

## 定位与维护边界

**工作流随实践和宿主能力演进。** 判断一种做法值不值得留下，要看它今天还能解决什么问题。新方法在真实任务里更合适，就更新现有流程。比如 Plan Brief 以前靠新会话执行；现在原会话能按计划调度本地 worker，新会话就成了需要交接时的选择。

| 内容 | 本套件负责 | 不代替 |
|---|---|---|
| 协作方法 | 任务范围、证据、交接、记忆使用与经验回流 | 各项目的科学选择与实际验收 |
| 环境与工具 | 自有插件、适配、推荐配置及安装保护 | 外部项目的核心开发和发布 |
| `kb-*`知识 | 带条件的经验、参考、反例；支持跨项目判断 | 完整领域能力或新场景的实测 |
| 独立领域项目 | 发现入口、适用条件、任务交接与缺失处理 | 接管正文、工具、案例与技术更正 |

统一的是协作与证据底线，不是所有人的整套环境。`base/research/accel/kb/ppt`继续表达安装选择与更新策略；当前默认配置是推荐组合，不等于每项个人偏好都是团队规范。

独立能力按使用者和发布责任划分，成熟领域由主体引用。宿主补齐能力后，先用原有验收场景验证；通过就退役对应的本地补丁、入口和过时指引。例如大输出现在由宿主截断、保存并分页读取，套件已退役 `context_output_read`，既有输出文件仍可读。

| 宿主 | 定位 |
|---|---|
| OpenCode V2、Pi | 并列主宿主。工作流、项目规则、记忆分工和验收标准同步演进；各自选合适的工具和插件。 |
| DeepSeek Harness（DSH） | 在固定兼容组合上尽量跟进共同工作流；可按需维护宿主适配。 |
| Claude Code、Codex、Google Antigravity | best effort。共用 Skill 和项目规则，优先用原生能力、官方或社区工具，不移植套件的复杂插件。 |

改公共工作流时，先改同一份 Skill 或 [公共规则](AGENTS.tail.md)，再用同一项代表任务核对 OpenCode 和 Pi：能否发现规则、读到所需 Skill、完成约定的操作并给出证据。两端的命令、界面和插件不必相同；只验过一端，就只报一端通过。

**各宿主的 skills 与第三方依赖是同一份**：skill 实体、设计依赖、`ppt-master` 引擎、`nju-ppt` 的独立 venv、`agent-reach` CLI（`~/.local/bin`）都装在 `~/.agents/skills` 或 `~/.local` 下，四个宿主都能用。差异只在安装入口：

| 能力 | OpenCode | Pi | DSH | Codex |
|---|---|---|---|---|
| skills 基础组 + `research`/`accel`/`kb`/`ppt` 可选组 | ✓ | ✓ | ✓ | ✓ |
| `agent-reach` 只读检索 CLI（前置选择，默认 N） | ✓ | ✓ | ✓ | ✓ |
| [`playwright-cli`](modules/playwright-cli/README.md) 浏览器交互与视觉核验（前置选择，默认 N） | ✓ | ✓ | ✓ | ✓ |
| 记忆规范块写进本宿主用户级指令（开头选择，默认 Y） | ✓ | ✓ | ✓ | ✓ |

表格里的共用能力都由脚本在开头统一选择并透传，宿主特有部分留在各自的 `*-setup.sh`。规范块写进各宿主的用户级文件（OpenCode `~/.config/opencode/AGENTS.md`、Pi `~/.pi/agent/AGENTS.md`、DSH `$DSH_HOME/AGENTS.md`、Codex `~/.codex/AGENTS.md`，Claude Code 为 `CLAUDE.md`），每个账号装一次、所有项目共用；项目自己的 `AGENTS.md` 不再被改写，项目规则仍写在仓库里。

[快速安装](#快速安装) · [Skills](#skills本仓-62-个) · [首次部署](#首次部署只需要网关--6-个-key) · [Windows](#windowsgit-bash) · [Codex](#codex-插件配置best-effort) · [Pi](#pi-配置) · [DSH](dsh/README.md) · [OpenCode](#opencode-安装与迁移) · [更新](#更新) · [贡献](CONTRIBUTING.md)

## 快速安装

**Windows 首次使用**：先安装 [Git for Windows](https://git-scm.com/download/win)（自带 Git Bash；无需安装 `gh`）。若有 `winget`，也可以在 PowerShell 中运行：

```powershell
winget install --id Git.Git -e --source winget
```

安装完成后，从开始菜单打开 **Git Bash**，在其中运行下面的安装命令。配置完成后，若 `pi` 或 `opencode` 已在其他终端的 PATH 中，也可从 PowerShell、Windows Terminal 等终端直接启动；无需每次手动打开 Git Bash，但请保留 Git for Windows，供 Bash 命令与插件使用。

### 推荐：一条命令更新这台机器

```bash
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/setup.sh)"
```

首次选这台机器要维护的宿主，例如 `opencode,antigravity`。以后运行同一条命令沿用名单和 Skill 组；不根据机器上多了哪个软件就自动接管。已有仓库也可直接用：

```bash
bash setup.sh --hosts all                    # 配置本平台支持的全部宿主
bash setup.sh --hosts opencode,antigravity   # 设置或替换名单
bash setup.sh                                # 按本机选择更新
bash setup.sh --choose                       # 重新选择宿主、Skill 组及安装选项
bash setup.sh --hosts none                   # 只维护公共项
```

可选宿主：`opencode`、`pi`、`dsh`、`codex`、`claude`、`antigravity`；单填 `all` 选中本平台支持的全部宿主（Windows 自动跳过仅支持 Linux／macOS 的 `dsh`），单填 `none` 只维护公共项。删掉某个名字只停止更新，不卸载。无人值守首次必须显式给名单；`-y` 沿用已有答案、缺项取各宿主默认值，可能包含客户端升级或停止共享记忆 worker 的操作。

- **每台机器一次：**本次只取一次源码，并由统一入口先对选中的宿主或依赖项做一次 **Node >=24.15（fnm + Node 24）**、**Bun >=1.1.31（含 `bun:sqlite` 校验）** 与 **uv** 探测安装，再只同步一次选中的 Skill 组、外部 Skill 和公共模块。Claude 和 Antigravity 的逐 Skill 发现链接默认备好，不要求安装或勾选客户端。组内按现有策略更新，内容没变不重写，本机特化的 accel 仍缺才装。
- **只对选中宿主：**OpenCode、Pi、DSH、Codex 运行各自原有安装器的专用部分，保留凭据合并和高风险操作选择（含旧版 `~/.local/share/pi-node` 从 Node 22 就地升级到 Node 24 的可选确认）。Claude Code 可加用户规则和三个 Reviewer；Antigravity 同步用户规则、基础 MCP（复用本机已有的 `web`、`codegraph` 并桥接 T3 隔离目录），并在本机已有 `claude-mem` runtime 与 Bun 时接入官方 Antigravity 原生插件（含 Hooks 与 MCP；否则回退到全局 `claude-mem` 检索端）。每个完整宿主在自己的执行阶段前收集所缺参数。宿主升级、Release 检查仍遵循对应安装器，不承诺全程零下载。
- **记在哪里：**仍用 `${XDG_CONFIG_HOME:-~/.config}/agent-skills/preferences.conf`，`SHARED_HOSTS` 存宿主名单，沿用旧入口的 Skill 组偏好。新机器要有 Git、Bash、Python 3；外部设计依赖需 Node/npx，选 PPT 还需 Python 3.10+ 和 Node >=24.15。

### 单独运行某个宿主的安装器

OpenCode、Pi、Codex 使用下述统一凭据流程；DSH 的 Node 版本、凭据和安装选项见 [DSH 接入](dsh/README.md)。

**OpenCode**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/opencode-setup.sh)" -- -y
```

先安装 OpenCode **V2**；已有安装先退出 TUI 和后台服务。脚本先转换旧配置，再更新原生 V2 模板与插件；宿主升级在脚本里问一次（默认 Y，配置里自动更新默认关闭），不迁移会话库。默认同步 base skills；交互可选 research、accel、kb。只更新插件用 `--plugins-only`，预检用 `--check`，详见[安装与迁移](#opencode-安装与迁移)。

**Pi**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/pi-setup.sh)" -- -y
```

**DeepSeek Harness（Linux / macOS）**

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/dsh-setup.sh)" -- -y
```

固定 dsh `0.2.1-rc.2`、TUI `0.5.3`、pi2dsh `0.27.1`，独立数据目录；保留旧 alpha。默认 `llm-deepseek` 发送原生会话亲和头；其它 provider/model 随模板同步。运行 `dsh tui`；工具、记忆与更新边界见 [DSH 接入](dsh/README.md)。

**只装 skills，不配插件**

```bash
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/skills-sync.sh)" -- base
```

`base` 安装基础组 40 个；`base research` 追加科研组 12 个；`all` 或无参数安装五组共 62 个，含 PPT 组及其独立 Python 依赖。也可把 `research`、`accel`、`kb`、`ppt` 作为额外参数传给 `skills-sync.sh`。所有组都默认按所选档位补装外部设计 skill（`core` 6 个默认 / `full` 10 个 / `skip` 跳过），并更新符合条件的已登记第三方；只有选中 `ppt` 才补装 `ppt-master` 并准备独立环境。Light-Science 文献／数据图另走默认 N 的[可选模块](modules/light-science/README.md)，选 research 不自动安装它们。需要 curl、git、Node/npx；安装位置 `~/.agents/skills/`，重开会话生效。

**Codex（best effort）**

```bash
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/codex-setup.sh)"
```

**Claude Code（best effort）**

没有单独的 setup，直接用上面的 `skills-sync.sh` 一行命令。检测到 `~/.claude` 时：

- 在 `~/.claude/skills/<名>` 建指向 `~/.agents/skills/<名>` 的符号链接。Claude Code 不读 `~/.agents/skills`，但会跟随逐个 skill 的链接；Git Bash 没有真链接，退回复制。
- 随 base 组把 `verification-reviewer`、`consolidation-reviewer` 与 `unslop-reviewer` 写到 `~/.claude/agents/`，分别供独立功能复核、整理后审查与会话级常驻去冗余审查。
- 不安装 Magic Context 和 `later`。记忆用 `docs/` 下的 StrictDoc、claude-mem 官方插件（自行安装）和 Claude Code 自带的记忆；规范块里的 Pi／OpenCode 工具名在这里不存在，按块内说明改用自带能力。
- 公共块写入用户级 `~/.claude/CLAUDE.md`。项目同时有 `CLAUDE.md`，或会话不直接加载 `AGENTS.md` 时，可在项目 `CLAUDE.md` 中写 `@AGENTS.md`，保留同一份项目规则。见 [Claude Code 项目指令](https://code.claude.com/docs/en/memory)。

**Google Antigravity（best effort）**

```bash
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/skills-sync.sh)" -- --antigravity base
```

`--antigravity` 在 `~/.gemini/config/skills/<名>` 建指向 `~/.agents/skills/<名>` 的符号链接（Git Bash 无真链接时回退为复制），同时兼容终端 `agy`、独立 Antigravity App／IDE 与 T3 Code 的隔离 Antigravity 目录。`base` 决定本次安装的组；共享目录里**所有已安装的 Skill**都会同步补齐链接。旧版写进 `~/.gemini/config/skills.json` 的无过滤重复条目会先备份再清理；用户自定义的清单条目、过滤条件或同名自建 Skill 原样保留。

选择同步公共规则时，脚本把同一受管块写入 `~/.gemini/AGENTS.md`，保留文件其余正文（T3 Code 启动 Antigravity 会话时会自动桥接该文件）；`AGENTS_TAIL=0` 只接 Skill 与 MCP。使用统一入口 `setup.sh` 且本机已有 `claude-mem` runtime 与 Bun 时，会调用官方 `antigravity-cli install` 将 `claude-mem` 原生插件（含 Hooks 与 MCP）安装到 `~/.gemini/config/plugins/claude-mem/`（终端 `agy` 与 Orca Antigravity Chat 共用）。同时脚本会按本机已就绪的 `MCPHUB_HOST`／Pi／OpenCode 配置、`codegraph` 与 `claude-mem` 运行时，将基础 MCP 合并写入 `~/.gemini/config/mcp_config.json`（已启用官方 `claude-mem` 插件时不再重复写入全局 `claude-mem` 项，保留用户自定义项；未装或禁用插件时回退为全局 `claude-mem` 检索端），并将已存在的 T3 隔离目录 `~/.t3/userdata/providers/antigravity/*/config/mcp_config.json` 软链（Windows 为同步复制）到同一份配置（注：T3 隔离目录不自动桥接 `config/plugins/`，启用原生插件移除全局 `claude-mem` 后，T3 Antigravity 会话不再继承该 MCP）。在 T3 中启用全局 MCP 后，后台标题生成等纯文本系统任务请在 T3 设置中改选其他 Provider 的轻量模型。项目根 `AGENTS.md` 由宿主直接读取，不用再抄一份 `GEMINI.md`。本机只有裸 `~/.gemini/` 不视为已安装 Antigravity。新开会话后，在 App／IDE 的 **Customizations**、CLI 的 `/skills` 与 `/mcp`、Orca Antigravity Chat 或 T3 Code 会话即可看到同一批规则、Skill 和 MCP。

Antigravity 的[规则文件](https://antigravity.google/docs/rules)有 24,000 字节的单文件上限，过长会截断；关键项目要求放在文件开头。另见 [Skill](https://antigravity.google/docs/skills) 和[自定义目录与发现顺序](https://antigravity.google/docs/customization-discovery)。

### `-y`、一次前置选择与本机偏好

四个入口都先完成只读探测，在开头集中列出全部安装选择；凭据和可选模块也在这一阶段处理。确认完成后才按顺序安装、更新和写配置，执行中不再穿插提问。

首次完整计划会保存非敏感选择到 `${XDG_CONFIG_HOME:-~/.config}/agent-skills/preferences.conf`。只允许声明过的宿主名单、是／否选项和模块名单，不存凭据。文件以 `0600` 原子写入，内容相同不重写。模块名按当前 `modules/` 的有效 ID 过滤；校验前不显示原始模块值。检测到并发修改时告警并跳过，不覆盖另一份选择；遇到遗留锁，确认没有安装进程后再按提示清理。符号链接和非普通文件目标不读取、不替换。

保存偏好需要 `link` 命令，且偏好目录所在文件系统须支持硬链接。统一入口发现本轮选择未保存时，会在公共项和宿主更新前停止；处理告警后重跑。单宿主安装器会告警并继续，但下一次不能假定本轮选择已保存。

| 模式 | 行为 |
|---|---|
| 默认交互 | 有偏好时显示摘要，集中确认一次后复用；本轮新普通选项取内置默认值，新高风险项仍单独确认；选择否则逐项修改 |
| `--choose` | 忽略已保存答案，逐项选择并保存新偏好 |
| `-y` / `--yes` | 直接复用已保存答案；新增或缺失选项取内置默认值，不逐项确认 |
| `--check` / `--plugins-only` | 不保存或改写偏好文件；`--check` 也不显示摘要或进入安装选择 |

共享 worker、Magic Context 数据库等高风险选择会出现在摘要里。默认交互仍有一次集中确认；`-y` 表示明确接受已保存答案及新增项的内置默认值。明确拒绝配置写入时，本次也不保存偏好。

| 项目 | 行为 |
|---|---|
| 依赖、普通配置与 skills | 按开头选择连续执行；写前备份，敏感值保留 |
| 已有凭据／MCP 配置 | 无论是否 `-y`、值是否为占位符，都不再询问 |
| 首次部署缺少配置 | 只在开头收集缺项；无终端时保留占位符或用环境变量预填 |
| 可选模块 | 各宿主分别保存名单；旧选择不变，新增模块交互时只问一次，`-y` 按模块默认值处理 |

等价写法：`--yes`、`ASSUME_YES=1`（DSH 使用 `-y`）、`curl -fsSL <脚本 URL> | bash -s -- -y`。需要改变选择时，在对应 setup 命令末尾加 `--choose`。

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/opencode-setup.sh)"
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/pi-setup.sh)"
```

## Skills（本仓 62 个）

五组共 62 个，默认 base 40 个；科研／算法研究 12 个、算力模板 7 个、公共知识 2 个与 PPT 1 个按需选装。`research`、`kb` 与 `ppt` 随仓库刷新，`accel` 缺才装；外部设计依赖在开头统一选择档位（默认 `core`），Light-Science 精选集成另行选择，不复制到本仓、不计入上述数量。

### 工程技能

来自 [mattpocock/skills](https://github.com/mattpocock/skills)，MIT；归属见 [NOTICE](NOTICE.md)。

| Skill | 用途 |
|---|---|
| `grilling` | 计划/设计访谈，逐分支追问至有结论 |
| `domain-modeling` | 领域模型、术语表 |
| `codebase-design` | 深模块架构共享词汇（module/interface/depth/seam/adapter/leverage/locality）、依赖深化与 Design It Twice |
| `tdd` | 红-绿-重构 |
| `diagnosing-bugs` | bug 诊断：先建反馈回路，再假设原因 |
| `code-review` | 双轴审查：规范符合度 + spec 忠实度 |
| `pr` | 高效 PR 正文模板：最小视觉摘要、Before/After 证据与单向/双向门风险评估 |
| `prototype` | 可抛弃设计原型：单 HTML 逻辑/状态机演示（`LOGIC.md`）或真实页面 `?variant=` 多布局对比（`UI.md`） |
| `wizard` | 为仅人类可执行的手工配置／密钥／一次性迁移生成交互式 bash 向导 |
| `teach` | 工作区内交互式教学新技能/概念；任务书、术语表、学习记录，跨会话推进 |

### 项目记忆入口

| Skill | 用途 |
|---|---|
| [`project-profile`](skills/base/project-profile/SKILL.md) | 单文件当前画像：工程结构与设计，科研问题、并行路线及证据现状；按 Ponytail 风格维护 |
| `load-mem` | 接续时缺少背景才召回；历史问题交给 claude-mem 官方 `mem-search` |
| `save-mem` | 明确要求记住或有长期结论时保存；日常工作由 claude-mem 自动记录 |
| `migrate-mem` | 为已有项目建立/补全记忆，初始化可读的 StrictDoc 文档；不假定旧工作流、不搬原文件 |

- 日常不写 StrictDoc；新增长期事实按需选一个记忆库，不手动三写。只有明确要求或重要阶段收口，才在已有文档留下几句目的、结论和必要边界。
- 在目标项目根目录运行 `python3 ~/.agents/skills/save-mem/scripts/check_size.py docs` 可只读检查记忆预算：`project_memory/` 和 `handbook/` 的 `.sdoc` 合计最多 48 KiB、128 条，每条分别最多 640、1200 个字符（含节点字段）。本仓 `bash scripts/check.sh` 已接入；没有记忆文件时不创建。
- 用户纪律块优先；其余项目记录冲突以 **StrictDoc 当前有效规范**为准
- 明确决策后更新规范并简短告知；不因猜测或每次任务频繁改动
- 文档默认中文；调查、存取路径由 Agent 判断

说“用 project-profile 为这个项目建立画像”，即可建立单文件整体说明；默认 `docs/handbook/project-profile.sdoc`，已有等价说明则原位完善。`migrate-mem` 初建接入，接手需了解全貌时由 `load-mem` 指向已有画像，`save-mem` 随形态或关键研究认识变化局部更新，`consolidator` 阶段校准；不新增插件或后台扫描。科研主线可为同一个问题，多条路线并行，推进状态与证据强度分开；没有代码也能建立画像。画像帮助定位，行动前仍需核实相关实现或研究证据。规范块由 setup 写入宿主用户级文件；存量项目里的旧块按下面的迁移步骤显式清理，不要手工粘贴新副本。

### 用户纪律（自制）

| Skill | 用途 |
|---|---|
| [`discipline`](skills/base/discipline/SKILL.md) | 显式记录、修改或撤销用户强制纪律；立即作用于当前任务，长期写入根 AGENTS 顶部受管块 |

- 用户明确说“用 discipline／记入纪律”才升格；普通记忆仍走 `save-mem`
- 可选预置：说“用 discipline 启用 Ponytail 预置纪律”，将全生命周期编程／记录风格写入纪律块；安装不自动启用，详细规则仍归现有 skills
- 纪律不是第四套记忆：不另建 `DISCIPLINE.md`，只保存现行约束，规划、执行、审查与整理反复检查
- 写入后重读并调整当前计划；不以“已保存”冒充“已遵守”，只有用户明确要求才能变更或撤销

### 技术写作与回复（自制）

| Skill | 用途 |
|---|---|
| [`readable-docs`](skills/base/readable-docs/SKILL.md) | 技术文本、解释与最终回复：保留事实和约束，默认去模板化；显式中文润色使用完整检查目录 |

- **范围**：README、设计、计划、报告、runbook、变更、记忆、技术回复与状态更新；不限目录
- **风格**：结论先行，结构服务读者；不强行分点／列表／表格，保留复杂因果所需的短段落
- **执行**：每次交付做短检查；润色、去 AI 味或问题密集长文读取[完整目录](skills/base/readable-docs/references/anti-ai-style.md)，重写后复核事实
- **接入**：安装 skill；公共写作口径随 setup 写入宿主用户级规范块（见 [AGENTS.tail.md](AGENTS.tail.md)），不必在每个项目重复粘贴
- **边界**：默认只交最终稿；不批量重写旧文档，不改规范强度、代码或原始证据，不以 AI 检测分数验收

### Skill 编写与知识沉淀（自制）

| Skill | 用途 |
|---|---|
| [`distill-project-kb`](skills/base/distill-project-kb/SKILL.md) | 从项目证据筛选可迁移内容；更新kb-*或交付独立领域库，复用已完成的领域选材与验收 |
| [`writing-skill`](skills/base/writing-skill/SKILL.md) | 通用 skill 编写与组织；项目经验成库先联动 `distill-project-kb`，不重复筛选确认 |

知识库可保留带条件的案例、阴性结果和一次昂贵踩坑；模型/硬件/版本是适用条件，个人路径、凭据和运行状态留在项目记录。使用后的补条件、反例和更正回到唯一维护源，不要求每次贡献都新建skill；历史快照与安装副本不独立演化。

### 功能 Verification 与整理审查

开发默认**标准档**（这是默认选择，不是所有任务的强制门槛）：实现后用 `unslop-changes` 委派会话级常驻只读 `unslop-reviewer` 审查本次增量 diff 并由主 Agent 落盘清理，再运行适用的静态检查与真实路径，加载 `verification` 并由 `verification-reviewer` 独立复核最终版本。需要轻快推进时，随时一句“这次用轻量档／简单来”即可切到**轻量档**：低风险任务（包括小新功能与小改动）由主 Agent 直接实现并跑最小真实路径即可，免去单独 Unslop、独立 Reviewer 与多轮流程，减轻小任务的心理负担。项目强制要求、跨模块共享接口、高风险、发布和证据存疑仍须独立复核；例如不可信路径的穿越／符号链接越界修复，即使只改一个文件也须复核。只读调查、规划或纯文字写作不启动开发质量流程。

新功能验证后，主 Agent 把最小可执行条目接入项目现有测试／检查入口，不另建平行清单。Reviewer 先看当前功能，再快查相关旧条目；未运行项如实披露。适用的验收条件、命令、fixture 和平台以项目资料为准。Reviewer 的仓库只读是行为合同，不是文件系统沙箱；需要硬隔离时使用宿主沙箱或容器。显式使用 `consolidator` 整理时，才由 `consolidation-reviewer` 检查整理结果；三类 Reviewer 都不代替 lint、真实宿主或用户最终验收。

- `skills/base/verification/` 提供档位、风险触发与功能交接合同，`references/reviewer.md` 是唯一功能审查规范；`skills/base/consolidator/` 继续维护整理审查规范；`skills/base/unslop-changes/` 提供会话级常驻 `unslop-reviewer` 规范（`references/reviewer.md`，支持读取项目级 `.agents/unslop.md` 补充规则）。
- 条目由 Agent 自己从真实入口生成，不要求用户逐次口述：先认定用户可见表面、启动方式和可编程驱动手段，再把一个关键行为接入项目现有登记位置，未实跑过的不算条目。条目会腐化，系统复查时按「源码一遍 → 实跑一遍 → 文档漂移／harness 缺口／产品缺陷三分」处理；产品缺陷记录给用户，不得改登记掩盖；无法到达的条目标 `verified-unreachable` 并写明缺的前置条件。
- Pi：由 setup 安装三份 Markdown 审查角色定义（`verification-reviewer`、`consolidation-reviewer`、`unslop-reviewer`）；子代理由主流 `pi-subagents` 提供，已停更的旧子代理插件由 setup 自动卸载并迁移角色定义。
- OpenCode：完整 setup 配置原生 `agents.verification-reviewer`、`agents.consolidation-reviewer` 与 `agents.unslop-reviewer`；仅 `--plugins-only` 不更新代理配置。
- Codex ≥0.158.0：setup 安装三份原生 TOML 角色。官方明确自定义 agent 文件中的 `sandbox_mode`、`model_provider` 等字段不覆盖父会话，因此三份角色都不写 `sandbox_mode`；仓库禁写、临时目录和禁联网是行为合同，不冒充独立文件系统沙箱。
- DSH：原生 presets 加 `verification_review`／`consolidation_review`／`unslop_review` 委派工具；沿用 spawn，不新增执行器。
- Claude Code：`skills-sync.sh` 随 base 组安装三份 `~/.claude/agents/` 定义；模型继承主会话，权限由提示词和工具清单约束。
- 审查角色来自本仓 `templates/`。Pi、Codex、Claude Code 的角色文件有变化先备份；OpenCode 完整 setup 经确认刷新 Reviewer 模型／档位，保留本机提示词和权限。只装 skill 不等于已经注册子代理。

本仓额外提供项目特化的漏装检查。默认只读并对漏装返回非零；`--apply` 才调用对应现有 setup，Reviewer 本身不修改 live：

```bash
bash scripts/verify-subagents.sh                  # 已用统一入口时，只查本机选中的 Reviewer 宿主
bash scripts/verify-subagents.sh --apply          # 各 setup 仍在开头集中确认
bash scripts/verify-subagents.sh --apply --yes    # 显式接受默认升级与共享 worker 副作用
```

以下三类审查角色配置统一使用 **GPT 6.3 Astra + high**，不设主会话的模型默认值：

| 宿主 | 模型与思考强度的配置位置／字段 |
| --- | --- |
| Pi | `pi/agents/{verification,consolidation,unslop}-reviewer.md`：`model: codex-newapi/gpt-6.3-astra`、`thinking: high` |
| OpenCode V2 | `opencode/opencode.json`：`agents.<角色>.model = "codex-newapi/gpt-6.3-astra#high"`，选择模型目录中 `reasoningEffort: "high"` 的 variant |
| DSH | `dsh/cordis.patch.json` 的 `tool-{verification,consolidation,unslop}-review.config.agentOptions`：`provider: "codex-newapi"`、`model: "gpt-6.3-astra"`、`reasoningEffort: "high"` |
| Codex | `codex/agents/{verification,consolidation,unslop}-reviewer.toml`：`model = "gpt-6.3-astra"`、`model_reasoning_effort = "high"`；provider 沿用父会话，不能在角色中单独切换 |

上述路径均相对本仓 `templates/`。Pi 同名 `model_profiles` 或项目角色可覆盖全局定义，更新后在 Pi 里用 `/subagents` 核对；DSH 的固定选择属于专用委派入口，不是 preset 的全局模型锁。还需所选模型目录和服务端支持该档位，配置解析成功不等于网关已接受。

### 任务工作流（自制）

手动指定优先；未指定时由 Agent 按任务意图选择。

| Skill | 适用任务 | 流程 |
|---|---|---|
| `goal-first` | 研究、开发和计划的主线约束 | 保持交付、当前未知、下一步和收口条件；不因意外发现静默扩展范围 |
| [`problem-framing`](skills/base/problem-framing/SKILL.md) | 同类补丁反复出现，或设计、实验该回答什么还没说清 | 辨认问题结构，借用成熟解法，用一个反例确定验收或区分解释的证据 |
| [`prior-art`](skills/base/prior-art/SKILL.md) | 提出非平凡新功能、新机制、选型或新 Skill 前防手搓 | 脱实现外衣还原问题类→真实联网查一手成熟方案→输出带立场的 `Adopt / Wrap / Build` 裁决 |
| [`trust-pyramid`](skills/base/trust-pyramid/SKILL.md) | 工程质量防线与项目级规则建基（含 `references/project-setup.md`） | 五层防线＋六类配方（去冗余与守卫唯一判据源）＋项目长期边界与静态检查文件组织＋按需接入 pstack |
| [`verification`](skills/base/verification/SKILL.md) | 标准档与强制复核任务的功能验收 | 主 Agent 验证后由 Reviewer 复核当前功能并快查相关旧条目；新功能接入最小回归 |
| [`verification-setup`](skills/base/verification-setup/SKILL.md) | 开启工程／科研任务或补齐反馈体系前 | 默认标准档先剖析任务→对齐统一的 Verification／Evaluation 蓝图待确认→校准尺子并反推规划；小任务支持轻量一步法或跳过 |
| [`unslop-changes`](skills/base/unslop-changes/SKILL.md) | 本次改动的代码、注释和文字去冗余 | 标准档自动委派会话级常驻 `unslop-reviewer` 审查增量 diff 并由主 Agent 落盘；保留真实保护、必要证据和已有用户工作，不做全仓整理 |
| [`codebase-taste`](skills/base/codebase-taste/SKILL.md) | 阶段性仓库／模块架构优雅度只读审计与重构提案 | 不进日常自动流程，由用户手动触发；审视目录编排、命名、接口归属与模块拆分，出提案拍板后交 `consolidator` 或重构实施 |
| [`deepseek-efficiency`](skills/base/deepseek-efficiency/SKILL.md) | 显式调用时优化 DeepSeek 的文件读取 | 原生搜索与读取、独立调用同轮发出；配合当前任务工作流，不限制正常 Shell 命令 |
| `quick-do` | 行为明确的小改动 | 当前会话实现；标准档可在末尾独立复核，不 grilling、不写计划 |
| `steady-do` | 日常功能、插件、扩展；长程或无人值守运行 | 当前会话澄清、实现、验证；已有计划且用户要求执行时直接按计划做；明确要求“做到完成”时用可判定谓词＋原生唤醒＋`decisions.tsv` 逐轮推进 |
| [`multi-agent`](skills/base/multi-agent/SKILL.md) | 独立分支、多 Agent、发散调研或 Swarm | 只读发散探索按信息维度并行 3-5 路；写入分片按模块或竞速派发、主会话集成；没有值得拆的分支就串行 |
| [`plan-brief`](skills/base/plan-brief/SKILL.md) | 大框架、长程移植、多阶段任务 | 写清依赖、可并行分片和验收，规划完成后停下；用户可让原会话执行，指定跨会话时才生成启动 prompt、报告和审查 |
| [`goal-run`](skills/base/goal-run/SKILL.md) | 高密度对齐后拉满预算无人值守跑通全任务 | 只读发散调研→统一对齐需求与验证基座→落盘（有 Orca 时先做跨模型只读互审）并校准 M0→一键全速跑通全里程碑（优先 `orca-plan-execute`，也支持原生 `/goal` 与 `t3-plan-execute`） |
| [`goal-explore`](skills/base/goal-explore/SKILL.md) | 方法论已知但瓶颈未知的多轮探索与无人值守调优 | 只读摸底并挂载领域方法论→Grilling 敲定决策树与自治边界→落盘《探索策略蓝图》（有 Orca 时先做跨模型只读互审）→M0 门禁后逐轮观察／鉴别／Keep 或 Revert 直到收敛 |
| [`t3-plan-execute`](skills/base/t3-plan-execute/SKILL.md) | T3 Code 的 Antigravity 主会话双核协作 | Gemini 规划并用原生只读子代理审结构、品味与观感；获授权后委派 OpenCode（默认 GPT）落地与功能复核 |
| [`orca-plan-execute`](skills/base/orca-plan-execute/SKILL.md) | Orca 会话的跨 Agent／跨模型双核协作 | 主会话起草→异构只读审方案→主会话定稿；获执行授权后经 Orca 派另一 Agent 落地与功能复核（附无阻塞即放行），再审结构与观感 |

按不确定性、耦合、风险与交接需求选择，不按字数分档：

- quick/steady 难判：用 `steady-do`
- 两个以上实质独立分支，或用户明确要求联合开发：用 `multi-agent`；少量查询、耦合编辑和串行依赖不强行拆分
- 适合交接但用户未要求：先建议 `plan-brief` 并确认，不擅自把“现在实现”改成“只交计划”
- 需短时高密度对齐、先落验证基座并一键无人值守跑完：用 [`goal-run`](skills/base/goal-run/SKILL.md)；目标与方法论已知但瓶颈需多轮实验揭示：用 [`goal-explore`](skills/base/goal-explore/SKILL.md)；普通任务中途挂机仍用 `steady-do` 第 6 节

上述技能选择任务复杂度；标准档／轻量档选择验证深度，两者独立。只说 `quick-do` 不会自动选轻量档。标准档若缺少技能、Reviewer 或必要验证，必须说明未完成，不能把自审当独立复核。复核后有修改时，重验受影响部分。

共同要求：

- 事实自己查，只问未决关键选择；遵循 ponytail 简洁品味
- 最小真实运行 + 代码复读；新功能加入项目要求的最小回归，TDD 按用户或项目要求选用
- 检查通过 ≠ 真实交互已验收；必须说明未验证项
- 回复跟随用户语言（默认中文），不随 skill 正文语言切换

例如先说“用 Plan Brief 规划这次移植，先不改代码”；计划确认后说“按这份计划执行，两个独立适配器用 Swarm，做到 PR”。没有独立分支的阶段仍串行。重度项目按需[接入 pstack](skills/base/trust-pyramid/references/pstack.md)，由项目 skill 承载适配规则。

使用 DeepSeek 时可说“用 deepseek-efficiency，帮我检查这个项目的配置加载流程”。它适用于主 Agent，也可用于子 Agent；只有显式要求才加载，不因模型名自动启用。

`goal-first` 在代码任务中引导加载 `trust-pyramid`；`steady-do`、`consolidator`、`writing-skill` 在修重复问题或固化规则时指向它。原型包含[五层原则](skills/base/trust-pyramid/SKILL.md)、[项目工程规则建基](skills/base/trust-pyramid/references/project-setup.md)、[六类质量规则配方](skills/base/trust-pyramid/references/quality-recipes.md)和[工具映射／检查示例](skills/base/trust-pyramid/references/static-checks.md)：注释与补丁、依赖边界、API 与状态、重复维护、副作用与错误、工作区与产物。每类给出适用条件、好坏示例、检查方式和例外；项目选择后将具体 API、目录和检查写回自身配置。Verification 可由 Agent 或项目自动执行，按任务授权、成本与副作用确定范围，不要求人逐次触发。

试用项目级建规时可以说：“用 trust-pyramid 做项目规则建基，为这个项目确认模块所有权、兼容和隔离边界，并规定自定义静态检查的文件位置与回归入口。”单项质量约束可说：“用 trust-pyramid，为这个项目选出适用的质量规则，并落实当前最重要的一项。”仅想讨论则说明“先设计，不修改”。安装 skill 不自动启用所有规则或证明项目质量；首次试用重点反馈是否触发、误报／漏报以及维护负担，通用修正回流 skill。套件仓库自己的规则落在 `scripts/check.sh`：第 5 节检查本地取源、入口资产闭包与大输出退役，第 6–8 节检查 skill 的链接与锚点、frontmatter 与体量、README 索引与互引、shell 脚本头和共用函数一致性，报错自带改法。完整离线行为回归统一运行 `bash scripts/check.sh --with-tests`，准入与证据边界见 [`tests/README.md`](tests/README.md)。

### 个人领域知识（自制）

| Skill | 用途 |
|---|---|
| `personal-ui-taste` | 分工路由与个人审美校准：十步流程，按界面类型与阶段调用外部设计 skill 并覆盖不适用的默认规则 |

### 科研与算法性能（research 组）

研究方法按场景可选安装；`goal-first` 仍在 base，作为通用的主线约束。

| Skill | 适用场景 | 流程与边界 |
|---|---|---|
| `exp-discuss` | 研究问题尚未说清 | 证据优先分轮讨论；不设计矩阵、不运行 |
| `exp-workflow` | 代理、小数据集矩阵与整模评测之间的路线选择 | 协调问题、证据、PyTorch 就绪检查和整模验证；代理不是必经关卡 |
| `exp-campaign` | 探索、消融、交互、Pareto 或论文矩阵 | 按研究问题设计覆盖与阶段；不因矩阵大就机械剪枝 |
| `exp-batch` | 一条有界分支或已确定的矩阵阶段 | 整批预检环境/资源、代码就绪与成本；按项目惯例运行并落指标 |
| `exp-probe` | 补数据点、失败重跑、sanity check、最小复现 | 一次聚焦检查；负结果也记录，不把代理结果外推成整模结论 |
| `pytorch-perf-tuning` | PyTorch 评测慢、设备利用率低、显存浪费、批量预研 | 连续定位→实施→验收→重判剩余关键路径；按目标、预算或明确阻塞收口 |
| `eval-time-estimate` | 全量 benchmark 要跑多久、短测外推 | 真实代表短测、分层计量、冷暖成本分列；只估时，不自动全量或重开调优 |
| [`exp-calibration`](skills/research/exp-calibration/SKILL.md) | 代理指标怎么信、快慢实现解耦等价、早停稳定性 | 竞争区间锚点标定、TOST／2×2 与 CRN 分辨阈值、三区《信任契约》与强制升格门禁 |
| [`pi05-nero-state-rtc`](skills/research/pi05-nero-state-rtc/SKILL.md) | π0.5 在 NERO 上训练离散 state 与 RTC50 | 核对关节差分、延迟采样和后缀损失；默认 10 步去噪，按相同预测提前量做开环对照 |
| `kernel-worker` | 有界算子任务的薄委派入口 | 真实负载、数值/计量契约、资源隔离与结果交接；专业能力按需引用独立kernel-knowledge |
| [`research-evidence`](skills/research/research-evidence/SKILL.md) | 文献检索／精读、引用查证、真实实验数据图 | 按既有工作区调用 literature-search／light-chart；保留来源、独立单位与版本，不启用上游目录／记忆／总控 |
| [`gpu-idle-watch`](skills/research/gpu-idle-watch/SKILL.md) | 项目级 GPU/加速器空卡监测、NPU/PPU/Slurm 自定义探针 | 项目规则与探针放在 `.agents/gpu-watch*`；可选[共享调度](modules/agent-runtime/README.md)，先信任探针，任务结束即关闭 |

`exp-*` 同时保留主张—竞争解释—对照、独立单位与确认性分析边界，区分执行、质量核查和科学判断；[分析参考](skills/research/exp-workflow/references/evidence-interpretation.md)按问题取用，不新增台账。关键依据换版经 `save-mem` 标出受影响的结论、图件与待复核范围。

Light-Science 首批只接文献和数据图，固定上游提交；先装 research 组，再选[可选模块](modules/light-science/README.md)。Python／R 依赖按任务准备，Chart 含非商业许可资源，商业使用／再分发须逐项核对。写作、审稿及其它阶段暂不自动安装。

### 公共知识（kb 组）

| Skill | 内容与边界 |
|---|---|
| [`kb-accel-sdk`](skills/kb/kb-accel-sdk/SKILL.md) | 跨平台 SDK、PyTorch 与推理框架生态速查；不代替本机安装与验证 |
| [`kb-8bit-quantization`](skills/kb/kb-8bit-quantization/SKILL.md) | 量化格式/轴、配方搜索、掉点诊断、实测与外部证据；附结果 CSV 和配方模板。伪量化与原生部署、研发集与独立验收分开，不承诺跨模型收益 |

`kb` 可选安装、持续刷新且不自动备份；已有未回流修改先备份。阅读知识无需加载模型，原实验复现另需对应模型、平台与未打包工件。

### 算力平台模板（accel 组）

| Skill | 用途 |
|---|---|
| [`accel-init`](skills/accel/accel-init/SKILL.md) | 新服务器的算力环境初始化主入口：探测平台、搭 Python 底座、出方案、执行并走验证阶梯 |
| [`accel-platform-install`](skills/accel/accel-platform-install/SKILL.md) | 系统层：驱动、SDK、工具链的安装、升级与排障 |
| [`accel-pytorch-python`](skills/accel/accel-pytorch-python/SKILL.md) | Python/wheel 层：厂商源、版本匹配与环境修复 |
| [`accel-pytorch-code-porting`](skills/accel/accel-pytorch-code-porting/SKILL.md) | 代码层：在本机平台上编写、移植和调试 PyTorch 代码 |
| [`accel-skill-template`](skills/accel/accel-skill-template/SKILL.md) | 初始化完成后把已验证的平台知识落盘到三件套的规则与模板 |
| [`model-datasets`](skills/accel/model-datasets/SKILL.md) | 模型与数据集的下载、落盘路径和加载约定 |
| [`platform-environment-skill-audit`](skills/accel/platform-environment-skill-audit/SKILL.md) | 回流前审计平台技能里的个人路径、凭据和验证产物 |

`accel` 缺才装；三件套正文在首次初始化后按本机平台改写，之后不被刷新覆盖。

### 图件与出图（自制）

| Skill | 用途 |
|---|---|
| `editable-vector-slides` | SVG/PDF 科研图 → 可编辑矢量 PDF + 原生 PPTX；保留路径/文字/渐变/阴影，非截图；含依赖安装、验收与踩坑清单 |
| `image-gen` | `image_gen` 工具说明：文生图、参考图编辑、多张参考图、参数与默认值、返回与落盘、宿主差异、失败含义。只讲接口不规定风格 |

### 外部工具（官方包，setup 询问，默认 N）

| Skill | 用途 | 安装方式 |
|---|---|---|
| `agent-reach-install` | Agent Reach 官方 CLI 安装与用法（只读检索小红书/Reddit/X/B站等） | `pi-setup.sh` / `opencode-setup.sh` 在 skills 同步后询问（默认 N）；确认且缺 `agent-reach` 才调其 `scripts/install.sh` 装官方包，已装跳过，不动凭据与登录态 |

### 南京大学演示文稿（ppt 组，可选）

PPTX 与银杏金 HTML 已在 main；本 PR 新增南京大学蓝色模版，提供 PPTX 和 HTML 两种格式。未指定款式时使用银杏金，蓝色款需明确选择。素材来源与权利边界见 [素材说明](skills/ppt/nju-ppt/ASSETS-NOTICE.md)。

| Skill | 用途 |
| --- | --- |
| [`nju-ppt`](skills/ppt/nju-ppt/SKILL.md) | 银杏金与蓝色两款、各11页型；PPTX 调用外部 `ppt-master`；HTML 通过外部 Dashi 隔离适配生成，可改文案和数据并保存 |

首次安装或更新时，运行**不带 `-y`** 的完整setup，在“ppt 组”选项输入 `y`（默认N）：

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/opencode-setup.sh)"
```

同一入口支持首次安装和更新；老用户缺少 Dashi 时也会自动补装。输入 N 则本次不安装／更新该组，不卸载原有 skill；带 `-y` 仍默认跳过 PPT。蓝色款随 skill 安装包同步，通过显式模板选择使用。

只安装／更新PPT、不改插件和模型配置：

```bash
bash skills-sync.sh ppt
```

- 同步器默认使用 `${XDG_DATA_HOME:-~/.local/share}/agent-skills/source` 受管 clone：首次 clone，后续 fetch 精确 ref；离线但有旧 clone 时 WARN 并报告实际 commit，不冒充最新
- 候选工作树可设 `AGENT_SKILLS_SOURCE="$PWD"`，只读取、不 pull、不修改；默认远端可用 `AGENT_SKILLS_REF`／`AGENT_SKILLS_REPO` 调整，不再逐文件下载 raw 或 tarball
- 选中 PPT 即允许安装缺失的 `ppt-master`、Dashi 及独立 Python／Node 依赖；需要 Node.js 20+、npm、Python 3.10+，可用 `NJU_PPT_PYTHON` 指定单个解释器路径
- Python 环境位于 `~/.local/share/agent-skills/nju-ppt/venv`，HTML 环境位于同级 `html/<指纹>/project`；不改系统 Python 或共享 Dashi 源码，不安装 Office／字体／系统代理
- 模板随 `nju-ppt` 打包，用完整外部root安装到本次项目，不修改 `ppt-master` 全局索引
- `ppt-master`、Dashi 的同名本地或不同源副本保留并告警，不静默覆盖；Dashi 固定到已验证的 `0.4.14` 提交，不随通用第三方更新漂移
- `.md/.txt`基础路径无需AI图像API密钥；DOCX/PDF/旁白等沿用上游按需依赖与许可
- 单独用其它skill管理器复制本包，不代表引擎、Python依赖已自动准备

功能分支或当前工作树试装（不改 main、不改插件和模型配置）：显式指定只读候选源码树，避免默认受管 clone 仍取 main：

```bash
AGENT_SKILLS_SOURCE="$PWD" bash skills-sync.sh ppt
```

使用示例：

> 用南京大学模板，把这份Markdown做成PPT，面向初学者，15页。

是否使用南大模板与输出 HTML／PPTX 分别确认：缺哪项问哪项，两项都缺就一次问清，两项均明确后再制作。款式未指定时用银杏金；明确选择蓝色款时使用南京大学蓝色模版。PPTX 的内容确认按 `ppt-master` 和本用户授权处理；需要直接完成可明确说“无需大纲确认，直接生成”，不继承模板作者的授权。

HTML 分支：

- “用南大模板做 HTML PPT”：款式未指定时用银杏金，明确说“南京大学蓝色模版”时用蓝色款；每页一个方案，复用已安装 Dashi 的播放器与浏览器编辑／保存
- 只说 HTML、没说是否使用南大模板：先问模板；用户明确非南大后才交给 `dashi-ppt` 内置主题。内容提到南京大学不代表选择南大模板
- setup 的 PPT 组自动安装外部 Dashi `0.4.14`，并在南大独立缓存运行 `npm ci`；共享 Dashi 不被改写。单独运行 HTML 不依赖 Python／ppt-master
- 用法、输入 JSON、隔离缓存与保存回读见 [HTML 运行说明](skills/ppt/nju-ppt/references/html-runtime.md)；上游版本变化、公开分发许可与真实在线更新须另验收

| 平台／能力 | 新分发链验证状态 |
| --- | --- |
| Windows Git Bash＋Python | 隔离HOME的分支测试通过；源码与外部阶段使用隔离fixture，未冒充真实线上安装 |
| 引擎及核心依赖 | 上游CLI真实下载 `ppt-master`、全新venv安装、包内模板契约与项目内安装通过 |
| Windows原生导出及PowerPoint | 11页型审阅通过（2图表＋1表格）；另用完整TXT新做15页成稿，2原生表格、15页备注，PowerPoint检查182个文本框无溢出 |
| 新用户自动触发 | 本轮在原会话显式加载仓库新包和隔离引擎；真正全新OpenCode用户会话尚未测，不将两者等同 |
| macOS / Linux / WSL | 未实测；字体、导出与预览分别验证 |
| WPS、实际投影 | 未测 |

## 依赖

| 类别 | 依赖 |
|---|---|
| 已提炼的工程 skill | 方法随本仓维护，无执行依赖 |
| 记忆 skill | Magic Context、claude-mem、`docs/` StrictDoc；缺一层仍可用其余层 |
| 工作流 / 技术写作 | 无硬依赖 |
| personal-ui-taste | 外部设计 skill（`core` 6 个默认 / `full` 10 个按需 / `skip`）；本地只留品味、分工路由、模板选型、覆盖条款、参照实测与挑刺速查 |
| research skill | PyTorch与实验执行方法；kernel-knowledge按需自行安装/阅读，Atrex等引擎仅在目标环境已就绪时使用 |
| nju-ppt（仅ppt组） | 外部 `hugohe3/ppt-master`＋`chuspeeism/dashi-ppt-skill`（固定0.4.14）；Python 3.10+独立venv＋Node 20+独立缓存，不把第三方源码纳入本仓 |

- `.sdoc` 校验需要 `strictdoc`：脚本末尾检查 `uv`，缺则安装；可选全局安装 `uv tool install strictdoc==0.28.1`，升级用 `uv tool upgrade strictdoc`
- 记忆系统公共块：[AGENTS.tail.md](AGENTS.tail.md) 中的 `memory-system:start/end` 由 setup 写入各宿主用户级指令文件；存量项目里的旧块用 [迁移脚本](scripts/migrate-agents-tail.py) 显式清理

### 外部设计依赖

按 `core`（默认 6 个）+ `full`（按需补齐另外 5 个）+ `skip` 分层选择，记住本机偏好；此前默认的 `ui-ux-pro-max` 与较重且重叠的 `unslop` 不自动安装：

| 档位 | 仓库 | 精确安装名 | 分工 |
|---|---|---|---|
| `core` | [Dammyjay93/interface-design](https://github.com/Dammyjay93/interface-design) | `interface-design` | 操作台/管理台/设置页定方向与 `system.md` |
| `core` | [pbakaus/impeccable](https://github.com/pbakaus/impeccable) | `impeccable` | 诊断、挑刺、打磨、排版/色彩/布局与检测器（装后自动写入 `~/.impeccable/config.json` 关闭遥测） |
| `core` | [anthropics/skills](https://github.com/anthropics/skills) | `frontend-design` | 新页面/阅读页通用视觉方向起点 |
| `core` | [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) | `web-design-guidelines` | 发布前源码行为与无障碍契约检查 |
| `core` | [emilkowalski/skills](https://github.com/emilkowalski/skills) | `emil-design-eng`、`animate` | 交互细节取舍与动效编写 |
| `full` | [alchaincyf/huashu-design](https://github.com/alchaincyf/huashu-design) | `huashu-design` | 中文高保真原型、三稿探索、幻灯片与逐屏 QA |
| `full` | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | `design-taste-frontend` | 营销官网/落地页体系与浏览器 gate |
| `full` | [emilkowalski/skills](https://github.com/emilkowalski/skills) | `review-animations`、`pick-ui-library` | 专项动效评审、组件库选型 |

- **分发**：四个 setup／`setup.sh` → [skills-sync.sh](skills-sync.sh) → [skills-external.sh](skills-external.sh)。精确名字补缺，再由 `npx skills@latest update -g <第三方名字>` 更新；`core` 模式下跳过 `full` 扩展更新，切换档位或移出默认不卸载已有本地副本。不使用整库 `--all`，不把本仓条目交给 npx。
- **归属**：本仓维护品味规则、分工路由、覆盖条款、参照实测与挑刺速查；外部维护完整目录、配方、脚本与资源。新增能力先考虑引用依赖，不逐版拷贝上游。
- **更新**：第三方副本由上游管理，直接修改可能被覆盖；个人改动回到本仓 skill。同名本地/其他源不自动接管，保留并告警。
- **使用**：安装后按任务读取实际入口/参考；安装 skill 不自动装浏览器/Python 包/GSAP，也不启用上游 hooks。`impeccable` 检测器首次运行且缺可用引擎时会按需联网下载二进制到 `~/.impeccable/bin/`。分工和冲突覆盖条款见 [外部设计分工](skills/base/personal-ui-taste/references/router.md)。

### 独立领域资源：kernel-knowledge

[kernel-knowledge](https://git.nju.edu.cn/iscl/kernel-knowledge)维护算子工程、硬件/DSL、profiling、计量工具、优化机制与条件化证据。仓库访问权限由该项目提供；不是本套件内置内容。

- **按需自行安装**：按其`INSTALL.md`使用`tools/install_skills.py`，或直接读`INDEX.md`与目标skill；不随setup补装，不登记为本套件代管更新项。
- **主体交接**：`pytorch-perf-tuning`选热点并接回整模，`kernel-worker`负责契约/隔离/预算/交付；专业规则在领域库维护。入口与降级见[领域库接入](skills/research/kernel-worker/references/kernel-knowledge.md)。
- **缺失不假装可用**：可继续使用项目已有可信实现和工具；依赖缺失的专业能力时说明阻塞，不自动搭平台。
- **回流到源**：写入前读取领域库`AGENTS.md`、`ADMISSION.md`与发布规范。安装副本先比较并回流，撤回/改名按上游处理；主体只更新交接方法与必要摘要。
- **不重复维护**：库内平台、案例和工具共同演化；`kb-accel-sdk`保留生态导航，`kb-8bit-quantization`保留量化判断，二者不复制领域库的专业实现。

只引用、可选集成、代装依赖是不同关系。当前`skills-external.sh`还会更新锁表中的符合条件第三方；不能仅凭“本套件未首装”推断不会代更新，独立领域资源遵循自己的安装通道。

## 首次部署：只需要网关 + 6 个 key

Pi、OpenCode、Codex 三个 setup 在开头统一收集凭据。本机已有对应 API 凭据或 MCP 配置时就跳过该类输入，**占位符也算已有配置**；只有缺项才询问。DSH 使用独立凭据引用，详见 [DSH 接入](dsh/README.md)。

| 输入 | 回车行为 |
|---|---|
| 网关 | 使用默认 `https://api.pezayo.com/v1`；输入 `-` 则保留占位符 |
| 各 key | 跳过、保留占位符；之后按末尾清单手工补 |
| mcphub MCP host | 可选，回车跳过；Codex 侧不问 |

### 填写位置

统一网关写入：

- `pi/models.json`：anthropic 协议用根域，openai 协议带 `/v1`
- `opencode.json`：各 provider 的 `baseURL`
- `~/.claude-mem/settings.json`
- magic-context：embedding `endpoint`

前四个 key 写入 `opencode.json` / `pi/models.json`：

| 配置键 | 协议 / 模型 | 网关分组 |
|---|---|---|
| `claude-newapi.apiKey` | anthropic / claude | claude code |
| `codex-newapi.apiKey` | openai responses / gpt | codex |
| `anthropic-newapi.apiKey` | anthropic / 国产模型 | coding anthropic |
| `gemini-newapi.apiKey` | google-generative-ai / gemini | gemini |

| 其余输入 | 协议 / 分组 | 写入位置 |
|---|---|---|
| magic-context embedding key | openai / 嵌入模型 / 任意分组 | `magic-context.jsonc` → `embedding.api_key` |
| claude-mem key | openai chat completions / 任意模型 / 建议 coding openai 分组 | `~/.claude-mem/settings.json` → `CLAUDE_MEM_OPENROUTER_API_KEY` |
| mcphub MCP host | — | Pi `~/.pi/agent/mcp.json`、OpenCode `opencode.json` → web `url` |

同一模板的四处 `<YOUR_NEWAPI_API_KEY>` 按 provider 名就近替换，不串位。

### 无人值守与手工补填

| 环境变量 | 用途 |
|---|---|
| `PI_GATEWAY_BASE_URL` | 统一网关 |
| `PI_GATEWAY_API_KEY` | 未单独指定 key 的槽位兜底 |
| `PI_CLAUDE_NEWAPI_API_KEY` | claude-newapi |
| `PI_CODEX_NEWAPI_API_KEY` | codex-newapi |
| `PI_ANTHROPIC_NEWAPI_API_KEY` | anthropic-newapi |
| `PI_GEMINI_NEWAPI_API_KEY` | gemini-newapi |
| `PI_EMBEDDING_API_KEY` | embedding |
| `PI_CLAUDE_MEM_API_KEY` | claude-mem |
| `MCPHUB_HOST` | mcphub MCP host |

- 跳过的占位符：按脚本末尾“文件 / 缺失项”清单手工补；重跑不会只因占位符再次追问
- 非 `/v1` 风格网关：填完核对 `pi/models.json` 的 anthropic 根域与 claude-mem 的 BASE_URL
- 仍需手工配置：
  - `pi/auth.json`：zai/kimi 等内置 provider 的 coding-plan key
  - `~/.func`：由 dot_file 的 `linux-setup.sh` 部署
  - `NOTIFY_*` 环境变量：仅安装 notify 时需要

> **凭据与 claude-mem 已有模型不覆盖，包括 `-y` 模式。** Magic Context 模型仍跟模板走；配置写入在开头统一确认。四个 `*-newapi` provider 与套件自有 MCP 的非敏感字段由模板接管，本机敏感值保留。字段范围见[配置合并](#配置合并)。

## Windows（Git Bash）

同一份 `*-setup.sh`、同一组顶部命令，在 **Git Bash** 运行；WSL 按 Linux 处理。Windows 不保证自带 Git：首次安装请按[快速安装](#快速安装)先安装 Git for Windows，然后新开 Git Bash。不要在 PowerShell 中直接运行 `bash` 来启动本脚本：部分电脑上的 `bash.exe` 指向 WSL，而不是 Git Bash。

仅需预装 **Git for Windows**（含 bash / curl / git / cygpath），其余缺件由脚本安装或提示：

| 缺件 | 处理方式 |
|---|---|
| Python 3 | 询问后用 uv 自管理的 3.12 兜底；或 `winget install Python.Python.3.12` |
| Node 24 | fnm 官方脚本安装并默认启用 Node 24（`fnm install 24`）；失败则 `winget install OpenJS.NodeJS.LTS` |
| bun / uv | 各自官方脚本（支持 MinGW）；失败时提示手工命令 |

PS：上游 `install.ps1` / winget 面向零前提用户；本项目约定 Git Bash，三个脚本均用 bash。

### 脚本处理的系统差异

| 项目 | Windows 行为 |
|---|---|
| 本机路径 | `mcp.json` / `opencode.json` 写 `C:/...`，不用宿主无法识别的 `/c/...`；可执行文件补 `.exe` |
| claude-mem 端口 | 无 uid 时取 77 → `37777`；与 worker / 桥的 `process.getuid?.() ?? 77` 一致 |
| codegraph | 官方 `install.sh` 仅支持 Darwin/Linux；改用 `npm i -g @colbymchenry/codegraph@latest` |
| Pi 本体 | 官方 `install.sh` 仅支持 Darwin/Linux；改用 `npm i -g --ignore-scripts @earendil-works/pi-coding-agent` |
| uv 镜像 | 写 `%APPDATA%\uv\uv.toml`；uv 不读 `~/.config` |
| 开发用类型软链 | 跳过；`ln -s` 需开发者模式，否则退化成整目录拷贝 |
| 配置目录 | 与 Linux 一致；Git Bash 的 `$HOME` 即 `%USERPROFILE%` |

### Pi 的 Git Bash / mintty 适配

以下首次安装与重复执行的终端适配**仅限 `pi-setup.sh`**；不修改 Codex/OpenCode 安装脚本的行为：

| 范围 | 行为 |
| --- | --- |
| Pi setup 的 Bun | 优先复用 `BUN_INSTALL` 或 `~/.bun` 中已有的 Bun；实际执行版本检查与 `bun:sqlite` 内存查询，不能运行就报错，不把“命令存在”当作成功 |
| Git Bash 启动文件 | Bun 可用后询问补齐（`-y` 默认执行）：缺 `.bashrc` 就创建；已有文件只追加/更新带标记的受管块，改前备份；不覆盖代理、别名等原文；符号链接写入链接目标并保留链接 |
| 登录加载链 | 使用现有 `.bash_profile` / `.bash_login` / `.profile` 中优先级最高的文件；均不存在才创建 `.bash_profile`，不会遮蔽已有 `.profile`；已经加载 `.bashrc` 时不重复加载 |
| Bun PATH | 持久化实际可执行文件所在目录，支持空格/中文/自定义安装位置；受管块不重复添加 PATH，重复执行不产生无效改写或备份 |
| mintty 复制粘贴 | 仅 `TERM_PROGRAM=mintty` 时补缺失的 `CtrlShiftShortcuts=yes`、`CopyOnSelect=yes`；已有显式值与 `KeyFunctions` 保留。不重映射 Ctrl+C/V，也不启用 `CtrlExchangeShift` 或 OSC 52 权限 |
| Pi 滚轮 | Windows mintty 首次设置默认 `tuiMode: regular`，使用终端原生 scrollback/拖选；已有 `tuiMode` 在重跑时保留（包括显式 fullscreen）。侧栏/分栏仍需自行选择 fullscreen，脚本不修改 Pi 的滚轮实现 |

- Pi >= 0.99.0 的 fullscreen 滚轮使用原生 `fullscreenWheelScrollLines: 3`（每次 3 行，Alt+滚轮 15 行）；可在 `/settings` 调整。regular 模式仍由终端控制，不打滚轮补丁。
- 改启动文件或 `.minttyrc` 后**新开 Git Bash 窗口**；改 Pi 的模式后**重启 Pi**。子安装脚本的 `export` 不会反向修改当前父终端。
- 发现 `CtrlExchangeShift` 已启用时，不自动补 `CtrlShiftShortcuts`，避免把 Ctrl+W/Ctrl+R 等快捷键切换成关闭窗口/重置终端。
- Windows Terminal、VS Code、Linux、macOS、WSL 不会被这段 mintty 配置逻辑接管。
- 隔离验证（不下载/升级包，不修改真实 HOME）：`python tests/pi-setup-windows-git-bash.py`。Windows 可加 `BASH="$(cygpath -m /bin/bash.exe)" BUN_TEST_BIN="$(cygpath -m "${BUN_INSTALL:-$HOME/.bun}/bin/bun.exe")"` 验证真实 Bun、SQLite 与原生子进程启动；未提供 Bun 或系统不允许创建符号链接时会明确报告对应测试跳过。

### 宿主成熟度

脚本不改变宿主的官方支持状态。

| 宿主 | 官方立场 |
|---|---|
| Pi | 原生 Windows + Git Bash 为官方路径；见 [Run Pi on Windows](https://pi.dev/docs/latest/windows) |
| OpenCode | 可原生运行，仍推荐 WSL |
| Codex | 原生 Windows 为 experimental，推荐 WSL；脚本 best effort 并提示 |

## Codex 插件配置（best effort）

### 前置与安装范围

- 已装 Codex ≥0.128.0，支持 `codex plugin marketplace`；Python ≥3.11、curl、git
- 不升级系统 Python / Codex；已有 Node 需 ≥20
- 缺 Node LTS / Bun / uv 时询问安装；可选用 `uv` 安装 strictdoc==0.28.1

| 项目 | `codex-setup.sh` 的行为 |
|---|---|
| claude-mem | 优先复用 `~/.claude/plugins/marketplaces/thedotmack` runtime；缺失/过旧时询问官方 `--ide codex-cli` 安装器 |
| 本地记忆插件 | 注册 `claude-mem@claude-mem-local`，自带 MCP、skills、hooks |
| Ponytail | 官方 `ponytail@ponytail`；Node 须在启动 Codex 的 PATH 中 |
| Web | 从 `MCPHUB_HOST` 或本机 Pi、OpenCode 读取地址，保留已有 `web`／`mcphub-web`；切换地址不复制原请求头 |
| CodeGraph | 由 `modules/codegraph` 处理：缺则装 CLI，以 `codex mcp add` 注册；保留现有 `mcp_servers.codegraph`，各项目运行 `codegraph init` |
| skills | 共用同步器刷新 base（漂移先备份），按档位补装外部设计 skill（默认 `core`）、更新已登记第三方 |
| Magic Context / notify | 不安装；不动原生压缩；缺 `ctx_*` 的记忆技能仅 best effort |

### 配置与共享资产安全

- 写前列待添加项、确认并备份；TOML 由 Codex CLI 写入
- 不管理模型/认证；保留已安装或显式禁用项，重跑不自动升级。无可用 Python、无法核对 TOML 时，本次跳过 claude-mem 配置与官方安装器，安装 Python 后重跑
- `~/.claude-mem/settings.json` 原样保留（含 provider/URL/key）；官方安装器临时改写后也恢复
- 首次创建 OpenAI 兼容后端占位符，需手填

| 路径配置 | 行为 |
|---|---|
| `${CODEX_HOME:-~/.codex}/config.toml` | Codex 配置位置 |
| 自定义 `CODEX_HOME` | 官方首次安装器写死 `~/.codex`；脚本仅复用已有 runtime，缺失则提示手工安装 |
| `CLAUDE_CONFIG_DIR` / `CLAUDE_MEM_DATA_DIR` | 指定共享资产 / 记忆目录 |

**claude-mem 安装器会更新共享资产、注册 Claude 插件、停止 worker**，即使传 `--no-auto-start` 也会停机。已有 runtime 默认不升级。

### 安装后验收

1. 填记忆后端配置，运行 `npx claude-mem@latest start`
2. Codex **`/hooks` 审阅并信任 hooks，再开新会话**
3. `/mcp` 确认连接，实际调用查询工具

失败时脚本告警并返回非零，不误报完成。

### 手工安装与更新

首次安装 claude-mem 同样影响上述共享配置。

```bash
npx claude-mem@latest install --ide codex-cli
codex plugin marketplace add DietrichGebert/ponytail
codex plugin add ponytail@ponytail
codex mcp add codegraph -- codegraph serve --mcp
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/skills-sync.sh)" -- base
```

插件更新命令（setup 不自动执行；skills 会自动同步）：

```bash
codex plugin marketplace upgrade ponytail
codex plugin add ponytail@ponytail
# claude-mem runtime 更新后,重新装入其本地插件快照:
codex plugin add claude-mem@claude-mem-local
```

skills 重跑套件同步器即可；共享目录的更新也影响 OpenCode。claude-mem runtime 按官方文档更新，先备份共享配置。

官方参考：[Codex MCP](https://developers.openai.com/codex/mcp) · [Codex hooks](https://developers.openai.com/codex/hooks) · [claude-mem 安装器](https://github.com/thedotmack/claude-mem/blob/main/src/services/integrations/CodexCliInstaller.ts) · [Ponytail](https://github.com/DietrichGebert/ponytail#codex) · [CodeGraph](https://github.com/colbymchenry/codegraph#quick-start)

## Pi 配置

[Pi](https://pi.dev) 原生读 `~/.agents/skills/`；MCP/subagent 靠 npm 包与扩展提供。模板见 [templates/pi](templates/pi)。

与 OpenCode 共享配置，均按字段合并、幂等、不破坏本地值：

- `~/.claude-mem/settings.json`
- `~/.config/cortexkit/magic-context.jsonc`

### 模型、设置与凭据

| 文件 | 内容 |
|---|---|
| `~/.pi/agent/models.json` | claude-newapi（anthropic）、codex-newapi（openai-responses）、anthropic-newapi（anthropic）、gemini-newapi（google-generative-ai） |
| `~/.pi/agent/settings.json` | 默认 provider/model/thinking；`defaultTools` 补 `grep/find/ls`（默认仅 read/bash/edit/write）；`packages` 由 `pi install` 维护 |
| `~/.pi/agent/auth.json` | 内置 coding-plan provider 的 key；权限 600；模板含 `zai-coding-cn` / `kimi-coding` 占位符 |

- **anthropic `baseUrl` 填根域**：Pi 自动补 `/v1/messages`，填 `/v1` 会 404；openai 带 `/v1`；gemini 带 `/v1beta`（`google-generative-ai` 的 baseUrl 必须自带版本段）
- 兼容项：`compat.supportsStore:false`、`thinkingLevelMap`（xhigh/max，对应 OpenCode variants）
- 不写 Pi `compaction` 开关：magic-context 在 `session_before_compact` cancel 原生压缩，与官方 `setup --harness pi` 一致
- `auth.json`：字段级合并，已填 key 不覆盖，仅初始化缺失文件
- 智谱 coding plan、Kimi For Coding、qwen/xiaomi token plan、opencode-go 等内置 provider 无需写 `models.json`

### 运行默认值

| 项目 | 默认值 |
|---|---|
| `modelThinkingLevels` | `codex-newapi/gpt-6-astra`、`codex-newapi/gpt-6.3-astra`、`codex-newapi/gpt-6.2-astra`、`codex-newapi/gpt-6.2-sol` 用 `xhigh`；其余全局 `high` |
| agent 级 `retry` | `maxRetries:8`、`baseDelayMs:4000`；原生指数退避，不开 provider 内层重试 |
| 退避间隔 | 4/8/16/32/64/128/256/512 秒，累计 17 分钟；含首发最多 9 次请求 |

**自动命名**

- `pi-autoname@0.6.8`；配置 `~/.pi/agent/pi-autoname.json`
- 任务结束后用 `codex-newapi/gpt-6.3-astra` 命名；冷却 1440 分钟，尊重手工名称；`/autoname` 手动触发
- 最近对话片段发送给命名模型；失败回退当前会话模型 / 文本提取
- 配置路径固定 `~/.pi/agent`；自定义 `PI_CODING_AGENT_DIR` 时跳过

**任务耗时**

- 源码：`pi/extensions/message-timing.ts`；仅 TUI
- `agent_start` → `agent_settled` 计秒，包含工具、重试、排队后续消息
- custom entry 持久保存，不进模型上下文、不高频刷新

### 插件与主题

通过 `pi install npm:...` 安装：

| 包 | 用途 / 说明 |
|---|---|
| Pi 内置 MCP（>= 0.99.0） | 不需安装 MCP 插件；旧 adapter 先确认迁移 |
| `@dietrichgebert/ponytail` | 官方自带 pi-extension |
| `pi-subagents` | subagent（主流实现；T3 Code 只渲染它的子代理卡片） |
| `pi-intercom` | 本机 broker 跨会话消息（nicobailon）；套件 `agent-bus` 薄层的传输层 |
| `pi-lens` | 实时诊断、符号检索 |
| `pi-background-tasks@2.6.10` | 后台 shell、只读委派、Fusion；完成通知唤醒会话 |
| `@juicesharp/rpiv-ask-user-question` | `ask_user_question` 结构化提问；Pi 核心没有，plan-brief/grilling 需要 |
| `@juicesharp/rpiv-btw` | `/btw` 侧问：同一模型答一次性小问题，答案在覆盖层、不进主对话；仅交互 TUI |
| `@cortexkit/pi-magic-context` | Magic Context |
| `pi-autoname@0.6.8` | 自动命名 |

**本仓库也是 Pi 包：** `pi install git:github.com/brilliantrough/agent-skills`。

- 提供个性化 UI（`/ui`：无边框思考/工具折叠、Atelier 底栏/右侧栏与悬停操作）、`/later`、`/goal` 无人值守续跑、agent 间消息（`agent_list`／`agent_send`）、任务耗时、`image_gen` 画图工具、one-dark 主题；claude-mem 由官方 Pi 扩展提供
- 自动清理旧散装文件
- 步骤 2 逐包更新后明确显示：`本仓库 Pi 插件已更新: <旧> -> <新>(N 个提交)`

主题：`pi/themes/onedark.json`（One Dark，56 色 token，支持热重载）；`settings.json` 中设 `theme: one-dark`。可修改 `theme`、在 `/settings` 中选择，或安装主题包：`awesome-pi-themes`（65 款）、`@inobit/pi-themes`。

### 画图 `image_gen`

Pi、OpenCode V2、DSH 使用原生插件或桥接。Codex、Claude Code 与 agy 选装 [agent-runtime](modules/agent-runtime/README.md) 后，通过同一 stdio MCP 使用[生图核心](image-gen/README.md)。

把调研结论、对比、流程画成图。Pi、DSH（经 pi2dsh）、OpenCode v2 共用 `image-gen/core.mjs`，只有薄适配层不同。详见 [`image-gen/README.md`](image-gen/README.md)。

- 首次运行自动从 Pi 的 `models.json` 挑一个 OpenAI 协议 provider，写 `~/.local/share/agent-skills/image-gen.json`（`0600`）；填 `base_url`、`api_key`，可选 `model`／`output_dir`／`size`／`quality`
- `pi-setup.sh`／`opencode-setup.sh` 会把缺的字段补上（已有值保留）；拿不到 key 就不建文件——画图是**可选能力**，不阻塞安装，无人值守用 `PI_IMAGE_GEN_API_KEY`
- 工具接口、参数、返回与落盘、宿主差异、失败含义：`skills/base/image-gen`（base 组，随 skills 一起装；只说明能力，画什么与风格由调用方决定）
- 默认 `gpt-image-2.5-flare`；支持 `gpt-image-2.5-sunburst`、`gpt-image-2`、`gpt-image-1.5` 等网关已售模型
- 文生图走 `POST /v1/images/generations`；给参考图走 `POST /v1/images/edits`（multipart `image[]`）
- 图片存到项目 `images/`，同时作为图片内容返回模型；纯文本模型（如 `deepseek-flash`）不附图，只回路径并提示用户自己看
- OpenCode v2 需要 `session.image_preview`（Transcript images）打开才能在聊天里看到图，默认关

### MCP 与 subagent

Pi 原生 MCP（>= 0.99.0）：全局 `~/.pi/agent/mcp.json`，可信项目 `.pi/mcp.json`；自定义 agent 目录遵循 `PI_CODING_AGENT_DIR`。

| MCP | 连接方式 / 暴露 |
|---|---|
| web | 远程 URL；4 个常用工具 `direct`，其余 `deferred` |
| codegraph | 本地命令；`deferred`；部署时替换为本机绝对路径 |

- web 直连：tavily search/extract、firecrawl scrape/search；GitHub/开发检索用 `tool_search` 发现服务器当前提供的工具
- 工具名：Pi 以 `mcp__<服务器>__<工具>` 为基础，非字母/数字/下划线字符转下划线；超过 64 字符或归一化后重名时截短并加哈希。以当前工具表 / `tool_search` 返回名为准，不手拼、不把说明中的 `tavily_search` 等简称当调用别名；不要求跨宿主完全同名
- 示例：`tavily-mcp-tavily_search` → `mcp__web__tavily_mcp_tavily_search`；`firecrawl-mcp-firecrawl_scrape` → `mcp__web__firecrawl_mcp_firecrawl_scrape`
- `tool_search` 发现并加载工具，`codemode` 批量调用并归约结果；`toolExposure` 的键仍写服务器原始工具名，不写 Pi 包装后的名称
- `/mcp` 管理服务器、连接与登录；`pi mcp list` 检查连接；原生在会话启动时连接全部启用服务器，不再按首调 lazyConnect
- 旧机器：setup 先列迁移差异，默认 N；确认后备份、导入共享配置、摘除 adapter 登记并启用原生；拒绝或失败不合并新 MCP/settings 模板
- 单独迁移：`python3 pi/migrate-mcp.py` 预览，确认后加 `--apply`；旧 `~/.agents/mcp.json`、OAuth 文件和安装目录不改；已有同名原生服务器保留
- 脚本转换 `env`/`headers` 的旧变量与转义写法；不自动迁移其它 adapter 配置来源、SSE、未知字段、URL/命令路径变量或 OAuth 登录态，遇到这些条件停止并提示
- subagent 定义：`~/.pi/agent/agents/{explore,general}.md`，对应 OpenCode 的 explore/general
- frontmatter **必须显式写 `tools`**：默认值引用了不存在的工具

### MCP 名称的临时迁移

`mcphub-web` 已改名为 `web`。两个 setup 在合并模板前执行 `mcphub-web-rename`：保留旧条目的 URL、headers、启用状态及工具配置，改前存相邻 `.bak-web-*`；OpenCode 同时覆盖 v1 `mcp` 与 v2 `mcp.servers`，`--plugins-only` 也执行，`--check` 只预览。Pi 迁移原生 `mcp.json`，不改项目级配置或旧共享源。

两名并存时只合并无冲突字段、以实值补占位符；不同实值则保留原文件、WARN 并跳过对应模板合并。无旧名则不再写入。此为临时 deprecated，待维护者通知后删除，不自动到期。自定义权限或工具白名单中若写死旧名前缀，需自行更新。

### 个性化 UI

统一入口 `pi/extensions/ui/index.ts`，不再安装两套 UI 包；见[源码与许可证说明](pi/extensions/ui/README.md)。

| 部分 | 内容 |
|---|---|
| 布局 / 侧栏 | 纳管的 Atelier 0.16.0 |
| 编辑器 / 消息视觉 | Zentui 0.32.0 |
| 工具 / 思考分组 | Pretty TUI 0.3.0，clean 模式累计一轮的思考与工具调用 |
| 功能 | LF 提交修复、TPS、HΣ/H₁、R/W、Magic Context `todowrite` 侧栏 |
| 配置 | `agent-skills-ui.json`、`agent-skills-editor.json` |
| 命令 | `/ui`、`/ui sidebar` |

**配置部署**

- 整文件覆盖 `~/.pi/agent/{agent-skills-ui,agent-skills-editor,keybindings}.json`；有差异先存 `.bak`，符号链接写入链接目标；不做一次性迁移
- 模板已验证：`sidebarPanelLayout`、侧栏自定义面板、`clearSelectionOnRelease` 默认、`tmuxMouseMotion` 默认开、Enter 发送 / Shift+Enter 换行
- 旧 `pi-zentui` / `pi-atelier` / `atelier-bridge` 从 `packages` 摘除，先存 `.bak`，避免两套 UI 同时加载

### 官方记忆扩展与版本守卫

**claude-mem 官方扩展**

官方安装器按宿主分别部署：

```bash
npx claude-mem install --ide pi --provider claude --no-auto-start
```

- runtime：`~/.claude/plugins/cache/thedotmack/claude-mem/<version>`
- Pi 入口：`~/.pi/agent/extensions/claude-mem/`
- OpenCode 入口：`$CFG/plugins/claude-mem.js`
- `pi-setup.sh` 与 `opencode-setup.sh` 都调用官方安装器更新 runtime 和对应宿主入口
- agent-skills 不再复制 bundle、代理 hooks 或维护 claude-mem wrapper
- Pi 默认只用官方原生 `mem_search`、`mem_timeline`、`mem_get_observations`，经 HTTP 连接共享 worker，不额外登记 claude-mem MCP
- 官方安装器覆盖文件前会停掉共享 worker，`--no-auto-start` 只禁止它的自动启动。setup 在安装前记下 worker 是否在跑，装完**仅在原本运行过时**用 `npx claude-mem restart` 恢复（不是替用户启用一个常驻进程）；已有 settings 在安装后原样恢复
- claude-mem 的 runtime 与 worker 是全机共享的，各宿主脚本只装自己的 IDE 集成。`setup.sh` 同时更新多个宿主时把恢复动作收口到统一入口执行一次，避免逐个重启互相打断；单独跑某个 `*-setup.sh` 时由它自己恢复
- `--ide` 一次只装一个 agent（上游 `parseArgs` 里是单值），所以多宿主仍会各调用一次安装器；重活只在第一次（下载 runtime、bun/npm 依赖），后续实测约 6 秒
- 迁移期先备份再移除旧模板 MCP／旧 bridge；自定义 MCP 保留。需要额外 MCP 工具可自行登记

**magic-context 版本守卫**

OpenCode 的已下载包不会因重启就自动刷新；本地目录或固定版本登记也不会跟随 `latest`。与 Pi 版本不一致时，共享 `context.db` 可能触发版本守卫，拒绝主回合。

检测到不一致时，不继续强行启用或清理整个缓存：

1. 停止所有共用 Magic Context 的宿主，备份共享数据库及配置
2. 核对两端实际包路径、版本和配置登记方式，单独安排到兼容版本
3. 显式目录登记须更新指向；不能假定删一个 `@latest` 缓存就能升级
4. 确认版本一致后再重跑 setup、启动宿主

OpenCode setup 单独询问是否刷新 Magic Context，默认 Y；v2 兼容基线至少 **0.45**，旧版或版本不明只警告，不再阻塞整套部署。确认刷新才备份移走其 latest 缓存、改回官方包登记；下次宿主启动下载。升级窗口见[更新](#更新)。

### Context Mode 已退役

下次运行 `setup.sh` 并允许写入配置时，所选宿主会自动移除套件的旧登记，备份移走受管插件和配套 Skill。未选宿主不变。请重启相应宿主；历史索引、会话数据库和用户自装包不会被清空。Magic Context 与近期纠错继续使用。

文件检索和分页使用[宿主原生工具](context-rewrite/README.md)，大输出用 Shell 或 Python 就地筛选，多工具协作用原生 Code Mode。

### agent-bus：agent 间消息

源码：`pi/extensions/agent-bus.ts`；传输层是 `pi-intercom` 的本机 broker（跨进程、忙时 steer）。

| 工具 | 用途 |
|---|---|
| `agent_list` | 默认列当前会话树中在线的主会话和后台子代理。找其他 Pi/T3 线程时用 `scope:"all"`；有下一页时传回同一 `scope` 和 `cursor` |
| `agent_send({to, text, mode, reply_to})` | 给直属父级用 `to:".."`；给同伴复制名单的 `to`；跨树只用完整 ID。`mode` 默认 `steer`（对方忙时在下一个工具边界读到，不取消正在跑的工具），`queue` 等对方空闲；回复时把来信的 `Message-Id` 填入 `reply_to` |

- 模型看到带固定头部的文本 `[agent-message] from <title> (<id>, <role>) → <to>`、`Message-Id`、`Chain`；TUI 下是独立渲染的 custom 消息，RPC／T3 下是带同一头部的用户消息（存进会话文件，`/resume` 可见）。T3 界面不显示 Pi 侧注入的消息（两种形式都不显示，是 T3 adapter 的限制），只能在发送方线程看到 `agent_send` 的调用与回执
- 限制：每个发送者每分钟 10 条、回复链最多 6 跳、单条 8000 字符；不能给自己发；前台子代理与父进程同进程，走 pi-subagents 自己的 supervisor 通道
- OpenCode V2 同名同契约：`opencode/v2/agent-bus.js` 用原生 `session.synthetic`（steer 在对方下一模型步前、queue 在本轮结束后），模板开 `experimental.subagent_depth: 2`
- DSH 寻址保持原样（在线 runtime、ID 或标题，不支持 `..`）：`dsh/agent-bus.mjs` 对在线任意 agent `steer`／`followup`，父子仍走原生 `send_message`，模板 `subagent.config.maxDepth: 2`
- 跨机器不做：用 T3 的 `t3_thread_send`

### later：延迟发送 prompt

源码：`pi/extensions/later.ts`。

| 命令 | 用途 |
|---|---|
| `/later 5h <prompt>` | 5 小时后注入用户消息 |
| `/later list` | 查看排程 |
| `/later cancel <id/all>` | 取消排程 |

- `sendUserMessage` + `deliverAs: "steer"`：空闲即发，忙时在下一工具边界实时引导注入
- 默认按会话保存排程，`/reload` 或重启后 `/resume` 原会话恢复，补发最近 7 天内到期的提醒。要准点执行，请保持 Pi 在线。
- Linux、macOS 和 Windows（Git Bash）可在 `setup.sh` 中选装 [agent-runtime](modules/agent-runtime/README.md)，与 OpenCode V2（插件包 ≥ 1.0.33）、DSH（仅 Linux/macOS）、Codex、Claude Code 和 agy 共用 `later` 和 GPU Watch 后台服务。宿主退出后服务仍可采样和保存提醒，不会自行打开会话。

### goal：无人值守续跑

源码：`pi/extensions/goal.ts`。开启后每轮结束若目标未声明完成，自动发续跑消息，直到助手在最后单独一行写 `GOAL DONE`。

| 命令 | 用途 |
|---|---|
| `/goal <目标>` | 开启并立即发首条消息，默认挂 `goal-run` 正文 |
| `/goal <skill> <目标>` | 首词是已加载的 skill 名就挂它（如 `/goal goal-explore <目标>`） |
| `/goal status` | 查看状态、续跑轮数与连续无动作计数 |
| `/goal resume` | 暂停后继续，续跑轮数重新计数 |
| `/goal stop` | 停止续跑 |
| `/goal done` | 不经 `GOAL DONE` 协议手动结束 |

- 止损：连续 3 轮没有工具调用、被中止（Esc／T3 Stop）、本轮出错都暂停；一次开启最多续跑 30 轮
- 自动完成：最后一次 `edit`／`write` 非 `.md` 之后单独派 Reviewer，只有通过才在其报告末行写 `GOAL REVIEW PASS`。Pi 读前台 `verification-reviewer` 的最终输出；T3 读 `role="review"` 的完成结果，异步完成通知后用 `task_status` 读取。派单回执、与编辑并行的复核、主代理自述均不放行。
- 本轮有 `later`、可唤醒的后台任务、已启动的 Pi 后台子代理或运行中的 T3 委派时不续跑，等唤醒开下一轮；唤醒随 Pi 进程消亡（T3 Code 空闲 30 分钟回收 Pi），重启后 `waiting` 复位为 `active`
- 状态存在会话分支的 custom entry（`agent-skills-goal`）里，`/resume` 后恢复；T3 Code 下每次续跑是一个新的 run

### 手工配置与开发

不用脚本时：

1. 对照[插件清单](#插件与主题)，用 `pi install npm:<包名>` 逐个安装八个 npm 包，再用 `pi install git:github.com/brilliantrough/agent-skills` 安装本仓库包
2. 将本仓 `templates/pi/{models,settings,mcp,auth,pi-autoname}.json`、`templates/pi/agents/*.md` 放到对应位置
3. 填好 `models.json` 网关占位符、`auth.json` coding plan key；用 `pi auth check --provider <p>` 验证

管理包：`pi remove <source>` 卸载，`pi list` 查看。uv/strictdoc 处理同 `opencode-setup.sh`。

PS：开发时，脚本最后将本机 Pi 包软链到仓库 `node_modules/`（`.gitignore` 已排除），供编辑器/pi-lens 解析 `@earendil-works/pi-*`、`node:*` 类型。缺软链会报 `Cannot find module`，但运行时由 Pi 提供，不影响使用。

## OpenCode 安装与迁移

先安装 OpenCode V2，已有服务先退出。setup **只维护 V2**，检测到 V1 时停止并提示升级；配置先转换为原生 V2，再从本地源码树合并模板并更新模型。

```bash
curl -fsSL https://raw.githubusercontent.com/brilliantrough/agent-skills/main/opencode-setup.sh -o /tmp/opencode-setup.sh
bash /tmp/opencode-setup.sh --check
bash /tmp/opencode-setup.sh --plugins-only
# 新机器安装完整套装：bash /tmp/opencode-setup.sh
```

| 模式 | 处理范围 |
| --- | --- |
| 默认完整安装 | 插件、配置、依赖与通用 skills；默认 base 40 个，交互可选 research、accel、kb、ppt（`all` 共 62 个），另同步外部设计 skills；选 ppt 另补引擎与独立 Python 环境 |
| `--plugins-only` | 旧配置转原生 V2、自维护插件、官方包登记、claude-mem runtime／入口／MCP；不更新模型／Python／通用 skills |
| `--check` | 下载校验自维护包，检查配置，查询 Ponytail／Magic Context 本地与 npm 版本；不询问、不改配置、认证或数据库 |

`--check` 与 `--plugins-only` 要求已有 Python 3、curl、Bun；`--check` 仅预览转换，仍会联网，宿主 `--version` 也可能写日志，并非零文件系统写入。

| 客户端 | 包与入口 | 配置 |
| --- | --- | --- |
| v2 | `opencode-plugins-v2.tar.gz` → `v2/`，含 server 与 TUI 入口 | `plugins`、`cli.json` |

- **旧插件迁移**：旧散装入口和旧 v1 包统一纳管；v1→v2 后移入 `$CFG/.agent-skills-backups/<时间戳>/`，不留在自动扫描目录。无需手工删除；相同内容不重写，不自动降级回 v1。
- **保留范围**：私密值、非受管 provider 的本地设置、未知第三方配置、认证、会话库和外置正文。受管 newapi／MCP 只保留敏感值，其余结构随模板。转换复用官方 2.2.3 归一化器，在本机执行；改前备份，冲突停止，无变化不写入。
- Ponytail：官方包由宿主加载；宿主会自动安装缺失包，但不会替换已有缓存。setup 维护时查询本地版本与 npm `latest`，有新版默认询问刷新；确认后只刷新该官方包，不调用宿主 plugin CLI。
- **Magic Context**：独立询问刷新，默认 Y；确认后备份移走 latest 缓存、登记官方 `@latest`。选 N 保留现状并继续，兼容性 WARN 不等于可用。
- 旧 notify 入口备份停用。
- **验证范围**：Linux v1 1.18.35／v2 2.0.26；旧入口迁移、重复运行、两端发现全部 27 个本仓 skills 与 Ponytail 空缓存自动安装已通过。Windows 实机未覆盖；不是所有历史版本的兼容承诺。

### 宿主升级顺序

1. 退出旧 TUI 和后台服务，备份配置、认证、state 及一致的会话数据库
2. 升级 OpenCode 二进制，再运行 setup 的 `--check`／`--plugins-only`
3. 启动新版，由 **OpenCode 自己迁移会话库和 CLI 配置**；setup 不代管数据库迁移

Magic Context 的共享 `context.db` 是另一套库，升级另选所有宿主停用的窗口。v1/v2 并行须隔离配置、数据、state、cache；回退不能只换旧二进制，也不能把插件备份当作数据库备份。

管理路径、停止条件与构建发布见 [OpenCode 分发说明](opencode/README.md)；工具用法见 [近期纠错与原生输出门控](context-rewrite/README.md)。

### 手工配置参考

配置使用原生 **V2**；目录包与配置见 [v2 说明](opencode/v2/README.md)。使用 setup 后不要再重复登记官方 claude-mem、later 或 context_rewrite 入口。

### 1. claude-mem

```bash
npx claude-mem install --ide opencode
```

官方安装器生成 `$HOME/.config/opencode/plugins/claude-mem.js`。当前 bundle 自带 OpenCode v1 `server` 与 v2 `setup` 入口，由 OpenCode 自己发现和加载；agent-skills 不再代理 claude-mem，也不再维护本地 wrapper。

- setup 完整安装与 `--plugins-only` 均询问运行官方最新版安装器，配置合并完成后直接更新真实配置目录；改前备份
- v1/v2 均使用同一份官方双入口文件；MCP 登记也由官方安装器写入
- 已有共享 settings 原样恢复；自定义／禁用的 claude-mem MCP 不接管，告警并跳过此次官方更新
- 若插件加载失败，先检查官方 bundle 与宿主版本，不要把 claude-mem 的工具再登记到 agent-skills 入口

#### ① MCP 查询工具

本机 claude-mem 16.0.4 的 OpenCode 插件已提供 `claude_mem_search`、`claude_mem_timeline`、`claude_mem_get_observations`，可以独立完成分层召回。官方安装器另登记 MCP，提供带项目等筛选参数的搜索及其它工具；不需要手动再注册。历史决定或失败原因会影响当前任务、注入摘要又不足时，直接用官方 `mem-search` 或宿主提供的检索工具，查够即停。

setup 先移除受管同名 MCP 项，交官方安装器刷新，再统一转换为 `mcp.servers.claude-mem`；旧 Bun 条目交安装器更新为 Node。自定义命令、环境变量或禁用项保留并提示。旧 wrapper／lib 文件移到备份，不再运行。

**`mem-search` 随 Pi／OpenCode setup 自动接入。** 允许写配置并安装（或已经安装）官方宿主插件时，setup 在本机官方包找到 `plugin/skills/mem-search`，在 `~/.agents/skills/mem-search` 建目录链接；Windows 使用目录联接。每台机器指向自己的上游原件，不复制、不引用开发机路径。OpenCode 的 `--plugins-only` 也执行此步，`--check` 不写。两端重跑复用同一入口；缺少官方文件或遇到已有异源同名项时明确报错，不覆盖。未选择记忆插件且本机没有插件时不安装这个 skill。

新会话可加载 `mem-search`；其它上游 skills 不整包引入。`knowledge-agent` 仅在反复分析同一批观察且宿主具备 corpus 工具时考虑。

#### ② settings 与 worker

配置文件：`~/.claude-mem/settings.json`。

采集采用 [Claude‑Mem 官方默认工具过滤](https://docs.claude-mem.ai/configuration)：只跳过 `ListMcpResourcesTool`、`SlashCommand`、`Skill`、`TodoWrite`、`AskUserQuestion`。`read`、`bash` 和检索工具不再被套件额外排除。这里筛的是工具事件，不是文件路径；事件进入采集范围不保证每次都生成长期观察。

```json
{
  "CLAUDE_MEM_RUNTIME": "worker",
  "CLAUDE_MEM_PROVIDER": "openrouter",
  "CLAUDE_MEM_OPENROUTER_BASE_URL": "<YOUR_NEWAPI_BASE_URL>",
  "CLAUDE_MEM_OPENROUTER_MODEL": "<YOUR_MODEL_NAME>",
  "CLAUDE_MEM_CONTEXT_OBSERVATIONS": "20",
  "CLAUDE_MEM_LLM_TIMEOUT_MS": "120000",
  "CLAUDE_MEM_OPENROUTER_API_KEY": "<YOUR_API_KEY>"
}
```

`CLAUDE_MEM_PROVIDER=openrouter` 使用 **OpenAI Chat Completions**，不是 Anthropic：

| 项目 | OpenAI（此处使用） | Anthropic（此处不用） |
|---|---|---|
| 请求 | `POST <BASE_URL>/chat/completions` | `/v1/messages` |
| 认证 | `Authorization: Bearer <key>` | `x-api-key` |

`..._BASE_URL` 填 OpenAI 兼容网关，`..._API_KEY` 填 OpenAI 协议 key；同一网关若两套协议 key 不同，用 OpenAI 那个。

填好占位符后：

```bash
npx -y claude-mem@latest restart
curl 127.0.0.1:37700/api/health     # 端口见 $SETTINGS 的 CLAUDE_MEM_WORKER_PORT
```

**worker 地址规则**

| 项目 | 规则 |
|---|---|
| 默认 host | `CLAUDE_MEM_WORKER_HOST=127.0.0.1` |
| 默认 port | `CLAUDE_MEM_WORKER_PORT=37700 + uid%100`；按 uid 偏移，避免同服务器用户冲突 |
| 写入 | 默认值显式写入 `~/.claude-mem/settings.json`，仅便于查询，不改变取值；保留已有自定义 host/port |
| 解析优先级 | 环境变量 > `settings.json` > 默认公式；三处一致 |

- Pi 桥按上述优先级；官方 OpenCode bundle 由自身读取配置
- 换端口：改 `CLAUDE_MEM_WORKER_PORT` → **重启 worker + 宿主**；否则 worker 仍监听旧端口
- 所有消费者跟随该键；redis 队列前缀 `claude_mem_<port>` 也随之改变

### 2. magic-context

添加 plugin，关闭 OpenCode 内置 compaction，由 magic-context 接管（manual setup 要求）：

```jsonc
"plugins": [
  "@cortexkit/opencode-magic-context@latest"
],
"compaction": { "auto": false }
```

配置 `~/.config/cortexkit/magic-context.jsonc`；**`historian.opencode.model` 必填**，缺失会导致 historian 失败并反复提示。

```jsonc
{
  "$schema": "https://raw.githubusercontent.com/cortexkit/magic-context/master/assets/magic-context.schema.json",
  "historian": {
    "opencode": {
      "model": "<YOUR_PROVIDER>/<YOUR_MODEL>"
    }
  },
  "embedding": {
    "provider": "openai-compatible",
    "model": "text-embedding-3-large",
    "endpoint": "<YOUR_NEWAPI_BASE_URL>",
    "api_key": "<YOUR_API_KEY>"
  },
  "dreamer": {
    "opencode": {
      "model": "<YOUR_PROVIDER>/<YOUR_MODEL>"
    }
  }
}
```

故障自检前先核对已装版本；会升级插件或迁移共享库的 doctor 操作，只在维护窗口执行，不直接拉 `@latest` 排障。

V2 从已登记包发现 TUI 入口；界面配置使用 `cli.json`，无需在旧 `tui.json(c)` 重复登记。

### 3. ponytail

官方包的 V2 登记示例：

```jsonc
"plugins": [
  "@dietrichgebert/ponytail"
]
```

宿主启动时自动下载缺失包；不要再登记 `v2/ponytail/`、`options.ponytailPackage` 或旧内置 skills 路径，setup 会清理这批旧配置。

### 4. notify（待适配 V2）

来源：[brilliantrough/opencode-notify-hub](https://github.com/brilliantrough/opencode-notify-hub)。

当前 setup 将旧入口备份停用；V2 支持由 notify 项目单独维护。

### 5. codegraph（代码知识图谱 MCP）

来源：[colbymchenry/codegraph](https://github.com/colbymchenry/codegraph)。

- 预索引代码知识图谱，查询一次取回符号源码与调用路径，含 grep 难以跟踪的动态分派
- 随文件变更自动增量同步，100% 本地

```bash
curl -fsSL https://raw.githubusercontent.com/colbymchenry/codegraph/main/install.sh | sh   # CLI 装到 ~/.local/bin
```

```jsonc
"mcp": {
  "servers": {
    "codegraph": {
      "type": "local",
      "command": ["codegraph", "serve", "--mcp"],
      "disabled": false
    }
  }
}
```

全局配一次，各项目各建一次索引；未 init 时 MCP 无内容可查。

```bash
cd your-project && codegraph init
```

### 6. later（延迟发送 prompt）

挂机等实验结果，可**直接在输入框输入**，也支持带参数的 `/later`：

```text
later 5h 查看当前实验的运行结果
```

| 输入 | 行为 |
|---|---|
| `later 5h <prompt>` | 回车只排程，不发给模型；到点以用户消息注入 |
| `later list` | 查看排程 |
| `later cancel 2` | 取消第 2 条 |
| `later cancel all` | 取消全部 |

- **排程时不调模型**：TUI 拦截输入并清空；到点向目标会话提交用户消息
- 默认优先用 OpenCode 的 `experimental.automation` 持久化；不可用时，TUI 和服务端各用进程内定时器，对应进程退出后丢失。
- 选装 [agent-runtime](modules/agent-runtime/README.md) 且服务端插件支持时，手动命令和工具共用原会话的排程。远程 TUI 由服务端接入，服务异常不回退到本地。

输入框拦截必须走 TUI API；不能把 v1 server 的 `chat.message` 当成“不发模型”的拦截器。

| 版本 | TUI 入口 | 登记方式 |
| --- | --- | --- |
| v2 | `v2/tui.js` → `later-cli.js` | 随 `v2/` 目录包发现，不另登记旧 TUI 插件 |

setup 负责部署、去重和旧入口迁移；不要同时安装整包与旧独立 later。

### 7. 按键（Enter 发送 / Shift+Enter 换行）

v2 的 `cli.json` 使用点分 action 名：

```jsonc
"keybinds": {
  "input.submit": "return",
  "input.newline": "shift+return",
  "prompt.submit": "none"
}
```

| 宿主 | 配置与生效方式 |
|---|---|
| OpenCode V2 | 完整 setup 确认后设置对应三个 action；先显示差异并备份，保留其它按键；`--plugins-only` 不统一按键。没有 `cli.json` 时先准备 `tui.json`，首启由宿主迁移 |
| Pi | `templates/pi/keybindings.json`：`tui.input.submit: [enter]`、`tui.input.newLine: [shift+enter]`，保留自定义 `app.*`；脚本按模板部署，本机修改后 `/reload` 生效 |

- Enter 发送，Shift+Enter 换行；不绑定 Ctrl+Enter，不再把 Ctrl+J 设为发送
- Pi 旧 LF 提交兼容逻辑仅在 Ctrl+J 绑定为 submit 时启用，此配置不触发
- `later` 只拦普通 Enter，修饰键 + Enter 不触发排程
- 不修改 tmux、Konsole、VS Code 或 SSH 设置

**终端边界：** Shift+Enter 需要终端传递不同于 Enter 的输入。若 Ctrl+Enter 被编码成普通 Enter/LF，应用无法还原物理按键；“不绑定”不保证所有终端按下都无效果。

### 8. 近期纠错与原生输出门控

V2 预构建包已包含 `context_rewrite(ids, note)`：撤下近期无用调用及结果，仅改变模型发送视图；原始历史与命令副作用保留，编号独立于 Magic Context 的 tag。

大输出由 Pi／OpenCode／DSH 原生门控处理：按截断提示、输出文件或 spill 路径，用原生 Read 的 offset/limit 继续读取。自研自动外置和 `context_output_read` 已从新资产移除；**发布后重跑对应 setup 并重启宿主才生效**，源码或候选包本身不改变 live。既有快照文件不删除，仍可按普通文本读取。完整边界见 [上下文插件说明](context-rewrite/README.md)。

## OpenCode V2 最小配置参考

下面展示原生 V2 主配置；自维护插件目录由 setup 登记，详见[目录包配置](opencode/v2/README.md)。

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "@cortexkit/opencode-magic-context@latest",
    "@dietrichgebert/ponytail"
  ],
  "compaction": { "auto": false },
  "mcp": {
    "servers": {
      "codegraph": {
        "type": "local",
        "command": ["codegraph", "serve", "--mcp"],
        "disabled": false
      }
    }
  }
}
```

npm 缺失包在 OpenCode 启动时自动安装；已有包不会因重启自动替换。重跑 setup 时，Ponytail 查询本地版本与 npm `latest`，有新版默认询问刷新；Magic Context 单独默认 Y。不能直接复制示例覆盖现有配置；也不要额外登记旧 wrapper。

## 更新

### Skills

日常重跑[统一入口](#推荐一条命令更新这台机器)，`skills-sync.sh` 按组同步一次。原来的单宿主入口仍能单跑；OpenCode 的 `--plugins-only` 不更新通用 skills。源码默认取自受管本地 Git clone，首次 clone、后续 fetch；`AGENT_SKILLS_SOURCE` 可只读指定候选工作树。编译插件仍由各自 Release 分发。分组即仓库 `skills/{base,research,accel,kb,ppt}/` 目录，新增 skill 放入对应组目录即可：

| 组 | 策略 |
|---|---|
| base（品味/流程） | 每次随仓库刷新；本地有未回流改动先整目录备份到 `~/.local/share/agent-skills/.backups/` 再覆盖（回流后删备份） |
| research（科研／算法研究，12） | 每次随仓库刷新；本地有未回流改动先按组备份再覆盖 |
| accel（算力平台模板，7） | 缺才装；本机特化后永不覆盖 |
| kb（公共知识，2） | 每次随仓库刷新，不备份 |
| ppt（南京大学PPT，1） | 默认不选；选中后刷新并先备份漂移，再补齐引擎和独立Python环境 |

客户端不分组：实体直落 `~/.agents/skills/<名>`；统一入口公共模式为 Claude Code 和 Antigravity 准备轻量发现入口，单宿主同步按已有 Claude 目录维护其入口。选组只决定本次安装／更新；不选不会卸载已安装的 skill。

选中 OpenCode、Pi 且同意写配置时，统一入口更新两个原生角色的默认模型：`general` 用 `codex-newapi/gpt-6.3-astra`，`explore` 用 `codex-newapi/gpt-6.1-terra`。OpenCode 只迁移这两个角色的旧默认模型值；Pi 只迁移与旧套件定义一致的角色文件。其它本机选择、项目级覆盖和主会话模型不由这项迁移改动。`--hosts none` 只同步公共项，`--plugins-only` 不更新角色。

第三方由共用同步器末尾的 `skills-external.sh` 处理：按 `--profile core|full` 或 `SKILLS_EXTERNAL=core|full|skip`（兼容旧值 `install`→`core`）处理设计依赖（默认 `core` 6 个；`--uninstall` 清理，`ui-ux-pro-max` 已移出默认且不自动更新），装好 `impeccable` 后写 `~/.impeccable/config.json` 关闭匿名遥测；选中 `ppt` 仍补装 `hugohe3/ppt-master`，再按锁表更新已登记第三方。同时排除本仓来源、已合并的 `redesign-existing-projects` 与 `skills/{base,research,accel,kb,ppt}` 下的名字，避免本仓 skill 误交给 npx 更新。Dashi 与 Light-Science 两个精选入口沿用固定基线，不参加套件通用更新；Light-Science 由可选模块或其底层脚本单独补装。

```bash
bash skills-external.sh                   # 交互选择 core/full/skip 并更新已登记第三方
bash skills-external.sh --profile full -y # 补齐完整 10 个外部设计 skill
bash skills-external.sh --ppt             # 另补缺 ppt-master；不代替 ppt 组和独立 Python 环境准备
```

`npx skills update` 本身只更新已登记项，不补装缺项或上游新增 skill；依赖补装仍需精确的 `add --skill`。

- 冲突逐个处理，不因一个 Taste 入口冲突而跳过另一个；Claude 同名副本与共享目录不同时，保留并告警，不自动替换
- 补装失败、检测到冲突或 CLI 返回失败时，同步器返回非零
- 上游边界（skills@1.7.1）：部分网络检查失败会打印错误却仍退出 0；查看原始输出后重跑，退出 0 不等于已确认全部最新。套件不另造更新引擎

- 手工拷贝的副本不在 lock 中，`npx skills ls -g` 显示 `Source: local`，update 不碰
- 本仓库 skill 不再走 `npx skills add`：它无条件覆盖且无分组策略

### 插件本体（不含配置）

| 插件 | 更新方式 |
|---|---|
| Pi 本体与已装包，magic-context 除外 | 步骤 2，默认 Y；逐包 `pi update <spec> --no-approve`，不用 `--all` |
| 本仓库 Pi 本地路径包 / npm 外部包 | setup 从 SOURCE_ROOT staged 到 `~/.pi/agent/vendor/agent-skills`，按根 lockfile 复用或安装依赖，并退役旧 git 登记；npm 外部包同步骤 2，含 `pi-autoname@0.6.8` 钉版 |
| magic-context（Pi） | 步骤 3.1 独立询问，默认 Y |
| Magic Context（OpenCode） | 独立询问、默认 Y；确认后备份移走其 latest 缓存并登记 `@latest`，下次宿主启动下载；Pi 包另行同步 |
| OpenCode 自维护包（later、context_rewrite） | setup 的固定版本 V2 release；插件备份放 `$CFG/.agent-skills-backups/`；claude-mem runtime 与宿主入口由官方安装器维护 |
| notify | 旧入口备份停用 |
| OpenCode 官方 Ponytail | 宿主负责缺包安装；setup 维护时查询版本，有新版默认询问刷新；确认后备份对应缓存并登记 `@latest`，不调用宿主 plugin CLI |

**Magic Context 升级单独确认。** 先停所有共用 `context.db` 的宿主并备份；Pi 不用 `--all`，OpenCode setup 提供默认 Y 的独立刷新询问。选 Y 只备份移走它在 OpenCode 中的 latest 缓存、改回官方 npm 登记；不启动宿主、不访问数据库。选 N 保留现状，不阻塞其他插件；兼容性 WARN 须在启动前处理。

### 公共规范块迁移（存量项目）

setup 现在把 [AGENTS.tail.md](AGENTS.tail.md) 的 `memory-system` 块写进各宿主用户级指令文件，旧版本曾把同一块追加到项目自己的 `AGENTS.md`。存量项目默认不动：项目文件、现有块和自定义内容都保持原样，需要清理时显式运行迁移脚本。

```bash
python3 scripts/migrate-agents-tail.py PATH/TO/PROJECT [更多项目 ...]   # 默认只预览
python3 scripts/migrate-agents-tail.py PATH/TO/PROJECT --apply          # 确认后清理受管块并备份
```

- 只清理与发行历史完全一致的受管块；顺序是先确认用户级规则已就位，再改项目文件。
- 旧块被改过、或本地 Git 历史无法确认版本时保留并报错，请人工核对。
- 历史版本从本仓本地 Git 读取、不联网。浅克隆（`--depth`）看不到旧版本，会把本可迁移的块当成未知而保留，因此迁移请使用有完整历史的维护 clone。
- 项目 `AGENTS.md` 只剩受管块和一个换行时，清理后移除整个文件；改动前都留 `.bak-*` 备份。

### 配置合并

重跑 `opencode-setup.sh` / `pi-setup.sh` 幂等，按字段合并、不覆盖本地敏感值。

**共同规则**

- 有变更先备份，无变更不写；OpenCode 插件目录用 `.agent-skills-backups/`，配置沿用相邻 `.bak*` 备份
- 非敏感字段跟模板；本地独有键保留，但受管 provider／MCP 条目内部例外
- 四个 `*-newapi` provider 与套件自有 MCP（`web`、`codegraph`）由模板完整管理：可增删模型、开关和非敏感字段；本机敏感值及其嵌套字段保留，模型列表按 `id` 对齐敏感叶子；数值 `maxTokens` 随模板。模板未列出的 provider／MCP 条目不删除；CodeGraph 仅接管 local，remote 或带 `url` 的现有条目保留并提示
- 敏感键、本机已有值对应的模板 `<占位符>`：保留本地值
- magic-context 合并后由 JSONC 规整为 JSON；注释保留在 `.bak`，不在新文件中

| 文件 | 更新策略 / 特例 |
|---|---|
| `~/.config/opencode/opencode.json` | 先备份并转换旧字段，再读取本地源码树的 V2 模板；四个 `*-newapi` 的结构、models 与非敏感设置由模板接管，敏感值保留。其它 provider 只刷新 models，保留本地 settings／headers；自定义 provider、角色与未知第三方配置保留。插件模式仅转换格式与规范登记；路径遵循 `OPENCODE_CONFIG_DIR`／XDG |
| `~/.claude-mem/settings.json` | `CLAUDE_MEM_*_MODEL` 随模板统一为 `mem-1`；API key、Base URL、port／host 保留，缺失键按模板补齐；`CLAUDE_MEM_PROVIDER` 仍强制 `openrouter` |
| `~/.config/cortexkit/magic-context.jsonc` | 模型及其他非敏感字段仍随模板；historian／dreamer 的 OpenCode、Pi 默认模型为 `codex-newapi/gpt-6-luna`，embedding 不变 |
| `~/.pi/agent/{settings,models,mcp}.json` | 非敏感字段随模板，由 `pi-setup.sh` 处理；四个 `*-newapi` 与 `web`／`codegraph` 条目按受管规则合并，敏感值保留。已有 `tuiMode` 保留本地选择；mcp.json 本地命令路径在合并前替换；旧共享 MCP 只读迁移，不再部署 |
| `~/.pi/agent/agents/*.md` | 整文件部署；有差异才写，原文件留时间戳备份 |

**隐私保护边界**

- 键名命中 `SENSITIVE`，或模板值为 `<占位符>`：机器上已有值永不覆盖；数值 `maxTokens` 是模型预算而非凭据，随模板更新
- `SENSITIVE`：`api[_-]?key` / `secret` / `token` / `password` / `credential` / `bearer` / `auth` / `cookie` / `ingest` / `webhook` / `base[_-]?url` / `url` / `endpoint` / `host` / 以 `key` 结尾
- OpenCode 非受管配置的本地值优先；插件登记规范化，受管 newapi／MCP 与套件 reviewer 路由按上表刷新，其它角色选择保留
- 模型字段中，`CLAUDE_MEM_*_MODEL` 随模板统一为 `mem-1`；API key、Base URL、port／host 保留。Magic Context 的 model 仍由脚本接管但本轮不改值。
- 整文件覆盖的 `agent-skills-ui.json` / `agent-skills-editor.json` / `keybindings.json` 不含隐私内容

回归检查：`python3 tests/merge-private-preservation.py`；selfcheck 也会运行。符号链接配置的写穿行为另有 `bash tests/merge-symlink-writethrough.sh`（Pi／OpenCode／Codex 三个 setup，不联网）。

## 单装某一个

```bash
npx skills add brilliantrough/agent-skills@tdd -g -y
```

适合临时试用；注意下次重跑 setup 时本仓库 skill 会按 skills-sync.sh 的分组策略接管（base/kb 与仓库对齐，本地改动备份到 `.backups`）。

## License

自研部分 MIT。`skills/base/{grilling,domain-modeling,codebase-design,tdd,diagnosing-bugs,code-review,pr,prototype,wizard,teach}` 来自 mattpocock/skills，归属见 [NOTICE](NOTICE.md)。
