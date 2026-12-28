# agent-skills

面向多 Agent 工程与科研团队的统一工作流套件、宿主配置与领域知识库底座。以 **OpenCode V2** 与 **Pi** 为并列主宿主，兼容 **Google Antigravity（CLI / Orca / T3 Code）**、**Codex**、**Claude Code** 与 **DeepSeek Harness（DSH）**。

核心交互分层：**高复杂度无人值守闭环与跨模型双核协作由用户显式唤起；先例调研、常规开发、增量去冗余、独立功能复核与跨会话记忆在后台自动生效。**

---

## 一键安装与日常同步

在 Linux、macOS 或 Windows（**Git Bash**；Windows 首次使用先安装 [Git for Windows](https://git-scm.com/download/win)）中执行同一条命令：

```bash
bash -c "$(curl -fsSL --connect-timeout 8 -m 60 https://raw.githubusercontent.com/brilliantrough/agent-skills/main/setup.sh)"
```

首次运行在开头一次性勾选本机维护的宿主（`opencode`、`pi`、`antigravity`、`codex`、`claude`、`dsh`）与可选能力组并持久化本机偏好；后续重跑同一条命令即按既有选择增量同步（已有 API 密钥与本地定制配置自动保留）。本地工作树也可直接调用：

```bash
bash setup.sh                  # 按本机已保存的宿主名单与能力组增量同步
bash setup.sh --choose         # 重新交互选择维护宿主、Skill 分组与可选模块
bash setup.sh --hosts all      # 选中当前平台支持的全部宿主
```

单宿主独立安装、API 网关与凭据初始化、Windows 终端适配及字段级配置合并细则见 **[安装、凭据与多宿主配置指南](guides/setup-and-hosts.md)**。

---

## 日常显式使用（User-Invoked Workflows）

日常工作无需记忆底层原子 Skill；只需在启动高价值任务时显式指定以下编排入口：

### 1. 无人值守闭环编排（最高频主力）

- **[`goal-run`](skills/base/goal-run/SKILL.md) —— 目标与规约明确时的端到端无人值守交付**
  - **适用场景**：功能需求、重构范围或批量实验矩阵边界清晰，希望在短时高密度对齐规约后，一次性无人值守跑完全部里程碑直至门禁验收通过。
  - **执行机制**：3–5 路只读并发勘察 → 一次性澄清关键分歧并锁定计划（Orca 会话自动叠加 1 轮异构模型只读审方案）→ 优先构建 `M0` 可执行验证/评测基座 → 自治推进全部里程碑并完成独立功能复核。
  - **调用方式**：
    - 对话直调：`用 goal-run 重构这套评测流水线并跑通全部回归测试`
    - 斜杠命令（Pi / OpenCode）：`/goal <任务目标>`（Pi 默认挂载 `goal-run`，以独立 `verification-reviewer` 通过作为结束门禁）

- **[`goal-explore`](skills/base/goal-explore/SKILL.md) —— 真实瓶颈待实验揭示时的假设驱动自治寻优**
  - **适用场景**：终极优化指标与领域方法论已知，但具体瓶颈与下一步动作必须由实验结果逐轮揭示——典型如 PyTorch 单卡/多卡吞吐调优、算子与通信开销消解、低比特量化/超参帕累托寻优、未知根因性能退化排查。
  - **执行机制**：只读基线剖析并挂载领域方法论（如 `pytorch-perf-tuning`、`exp-calibration`）→ 对齐探索决策树、实验预算上限与单步回退阈值 → 校准 `M0` 测量标尺 → 按 `假设 → 最小探针 → 实测 → Keep / Revert / Prune` 闭环无人值守迭代至收敛。
  - **调用方式**：
    - 对话直调：`用 goal-explore 优化当前多卡训练吞吐，实验预算上限 8 轮`
    - 斜杠命令（Pi）：`/goal goal-explore <寻优目标与停止条件>`

### 2. 跨模型异构双核协作（复杂架构与高风险变更）

利用异构模型的互补特长（例如 **Gemini** 主导全局架构收敛、交互审美与反防御性膨胀，**GPT** 主导边界审阅、严谨代码落地与独立功能复核），在编码前消解结构缺陷（局部简单修改无需启用，直接单会话直通）：

- **[`orca-plan-execute`](skills/base/orca-plan-execute/SKILL.md) —— Orca 受管工作区内的跨 Agent 审方案与委派落地**
  - **适用场景**：在 Orca 会话中推进核心状态机、并发协议、跨模块存储迁移或多屏前端主流程；既可单独调用，也可与 `goal-run` / `goal-explore` 组合使用。
  - **执行机制**：主会话起草方案 → 调度本机异构 worker（`opencode` / `pi`）执行 1 轮只读审阅（仅拦截阻塞性缺陷）→ 主会话定稿并获你确认授权 → 委派执行端完成编码、增量去冗余与独立功能复核 → 主会话终审模块结构与交互观感。
  - **调用方式**：`用 orca-plan-execute 规划并实施这次存储层迁移`

- **[`t3-plan-execute`](skills/base/t3-plan-execute/SKILL.md) —— T3 Code（Antigravity 主会话）双核协作**
  - **适用场景**：在 T3 Code 的 Antigravity 主会话中设计并落地跨模块工程特性或桌面/Web 界面（支持跨局域网联动远端机器工作区）。
  - **执行机制**：Antigravity（Gemini）负责需求对齐、架构定稿与最终代码/UI 品味把关；获授权后通过 `delegate_task` 委派 OpenCode（默认 GPT）落地实现并完成独立功能验证。
  - **调用方式**：`用 t3-plan-execute 先对齐这套分析工作台的重构方案，确认后交 OpenCode 实施`

### 3. 其他按需显式入口

| 显式入口 | 适用时机与调用示例 |
| --- | --- |
| [`plan-brief`](skills/base/plan-brief/SKILL.md) | 跨会话长程迁移或大型多阶段任务，需先产出可交接计划书（`用 plan-brief 制定移植计划，暂不改代码`） |
| [`codebase-taste`](skills/base/codebase-taste/SKILL.md) | 阶段性审视仓库模块深度、目录内聚度与依赖接缝，获取只读重构提案（`用 codebase-taste 审计当前模块边界`） |
| [`consolidator`](skills/base/consolidator/SKILL.md) | 获授权清理存量死代码、过期兼容层与重复文档，并经独立整理审查验收（`用 consolidator 重整该子系统`） |
| [`discipline`](skills/base/discipline/SKILL.md) | 写入或变更仓库 `AGENTS.md` 顶部的 `user-discipline` 强制纪律块（优先级高于常规架构文档与历史记忆） |
| [`migrate-mem`](skills/base/migrate-mem/SKILL.md) / [`project-profile`](skills/base/project-profile/SKILL.md) | 为既有仓库初始化或更新纯 Markdown 架构全景与 ADR 决策记录（`ARCHITECTURE.md` / `CONTEXT.md` / `docs/adr/`） |
| `/later` / [`gpu-idle-watch`](skills/research/gpu-idle-watch/SKILL.md) | 定时唤醒当前会话（`/later 4h 检查训练指标`）或监测空闲 GPU/加速器达标后自动提醒（`有两张空卡时提醒我启动评测`） |

---

## 自动生效的后台机制（无需手动调用）

安装完成后，仓库其余原语（五组共 56 个，默认 base 38 个）与写入宿主用户级指令的公共规范（[AGENTS.tail.md](AGENTS.tail.md)）均由 Agent 按任务上下文自动挂载，日常直接描述业务或科研目标即可：

- **先例调研与深模块开发**：提出非平凡新模块时自动触发 `prior-art` 联网检索成熟库与标准并给出 `Adopt / Wrap / Build` 裁决；日常编码按影响半径自动走 `steady-do`（局部修改单会话 Fast-Path 直通，跨模块走垂直切片与 Tidy First），独立子问题自动经 `multi-agent` 并发勘察或配对双同伴直连协同。
- **上下文隔离去冗余与独立功能验证**：代码改动默认执行**标准质量档**——自动复用会话常驻只读 `unslop-reviewer` 清除投机防御与非语义热路径断言，随后交由独立 `verification-reviewer` 基于真实公开接缝与可失败反例复核（低风险局部小改可随时声明“这次用轻量档”免除双审直通）。
- **专业团队语域与跨会话记忆**：所有中文技术文档与回复自动遵循 `readable-docs`，直用标准学科与系统工程术语、结论前置（BLUF），排斥苍白口水化稀释、自造黑话与模板套话；日常进展由 `claude-mem` 与 `Magic Context` 自动捕获并跨会话召回。
- **科研、算力与视觉专项（按选装组自动挂载）**：覆盖 `exp-workflow` / `exp-calibration` / `pytorch-perf-tuning` 科研实验与性能剖析体系、`accel-*` 跨厂商算力栈（CUDA / MUSA / Ascend / ROCm 等）、`kb-*` 实验室知识台账及 `personal-ui-taste` 现代前端原语规范。

---

## 深入文档索引

| 专题文档 | 涵盖内容 |
| --- | --- |
| **[Skill 全量目录与分组规范](skills/README.md)** | 五组 56 项 Skill 完整索引、分组刷新与漂移备份策略、三类独立审查角色路由、外部前端设计档位（`core` / `full`）及 `nju-ppt` / `kernel-knowledge` 接入 |
| **[安装、凭据与多宿主配置指南](guides/setup-and-hosts.md)** | 六端宿主架构定位、单宿主安装命令、`preferences.conf` 偏好持久化、网关与 6 类 API 密钥初始化、Windows Git Bash 适配、Codex 配置与字段级隐私保留合并 |
| **[Pi 宿主配置与扩展说明](pi/README.md)** | Pi 模型与重试配置、外部扩展包清单、无边框 Atelier/Zentui UI、原生 MCP、`agent-bus`、`/later` 与 `/goal` 独立审查续跑协议 |
| **[OpenCode V2 插件与配置说明](opencode/README.md)** | OpenCode V2 目录包加载、`--plugins-only` / `--check`、旧版迁移、`claude-mem` worker / `Magic Context` / `codegraph` 配置与 Release 发布流程 |
| **[DeepSeek Harness（DSH）接入说明](dsh/README.md)** | Linux / macOS 固定兼容运行时部署、凭据环境变量校验、`pi2dsh` 桥接与原生审查工具策略 |
| **[可选能力模块](modules/README.md)** · **[多宿主生图核心](image-gen/README.md)** | `agent-runtime`（跨宿主持久 `later` / `gpu_watch` / `image_gen` MCP）、`light-science`、`playwright-cli`、`billion-context`、`ponytail-hosts` |
| **[贡献指南](CONTRIBUTING.md)** · **[离线测试契约](tests/README.md)** | 扩展准入与幂等要求、`bash scripts/check.sh --with-tests` 门禁结构及脱敏审计规范 |

## License

自研组件采用 MIT 许可；`skills/base/{grilling,domain-modeling,codebase-design,tdd,diagnosing-bugs,code-review,pr,prototype,wizard,teach}` 源自 `mattpocock/skills`（MIT），第三方署名与许可声明见 [NOTICE](NOTICE.md)。
