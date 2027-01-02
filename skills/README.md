# Skill 全量目录与分组规范

[返回根 README](../README.md) · [安装与多宿主配置](../guides/setup-and-hosts.md) · [Pi 宿主配置](../pi/README.md) · [OpenCode V2 分发](../opencode/README.md)

## Skills（本仓 56 个）

仓库按 `skills/{base,research,accel,kb,ppt}/` 五个目录分组管理，五组共 56 个，默认 base 37 个；`research`（8 个）、`accel`（7 个）、`kb`（3 个）与 `ppt`（1 个）在统一入口 `setup.sh` 中按需勾选。目录分组直接决定同步策略：

| 组别 | 数量 | 同步与漂移保护策略 | 职责边界 |
| --- | ---: | --- | --- |
| `base` | 37 | 默认必装，随仓库刷新；本地未回流改动先整目录备份至 `~/.local/share/agent-skills/.backups/` | 通用工作流编排、先例选型、工程质量防线、项目记忆、技术写作与前端视觉规范 |
| `research` | 8 | 可选安装；选中后随仓库刷新，本地漂移先备份 | 论文实验路线图与常驻评议、科研实验设计（DOE）、多保真统计标定、PyTorch 性能剖析、基准耗时外推与空卡监测 |
| `accel` | 7 | 可选安装；选中后随仓库刷新，本地漂移先备份 | 跨厂商算力栈不变方法论 + 多厂商 `references/<vendor>.md` 并存；单机状态隔离至 `.agents/host-profile.md` |
| `kb` | 3 | 可选安装；随仓库覆盖刷新（不备份） | 跨课题算力 SDK／8-bit 量化公共知识库与课题组实验室共享实战配方台账 |
| `ppt` | 1 | 可选安装（默认跳过）；选中后备份漂移并自动置备独立运行环境 | 南京大学演示文稿双主题模板（原生可编辑 PPTX 与交互式 HTML） |

所有已选 Skill 扁平部署至 `~/.agents/skills/<名>`；`setup.sh` 公共阶段自动为 Claude Code（`~/.claude/skills/`）与 Google Antigravity（`~/.gemini/config/skills/`）维护轻量发现链接，无需对应客户端被勾选为受管宿主。取消勾选某一可选组仅停止后续刷新，不卸载本机已有副本。

---

## 一、基础组（`base`，37 个）

### 1. 工作流编排、并行协同与工程质量（自维护 14 个）

标注 `显式（User-invoked）` 的重型低频 Skill 设置了 `disable-model-invocation: true`（及 Codex `allow_implicit_invocation: false`），零常驻上下文开销，仅在用户点名时加载；其余原语支持显式调用与按任务意图自动挂载。

| Skill | 调用方式 | 核心职责与机制 |
| --- | --- | --- |
| [`goal-run`](base/goal-run/SKILL.md) | 显式主力 / 自动发现 | 前置高密度规约对齐 → `M0` 可执行评测/验证基座先行 → 无人值守推进全部开发或实验里程碑直至验收通过 |
| [`goal-explore`](base/goal-explore/SKILL.md) | 显式主力 / 自动发现 | 终极指标与领域方法论已知、真实瓶颈待实验揭示时的自治寻优：决策树校准 → `M0` 测量标尺对齐 → 单假设 `Record / Keep / Revert / Prune` 循环收敛（科研课题衔接 `paper-exp-strategy` 宏观路线图与 `exp-reviewer`） |
| [`plan-execute`](base/plan-execute/SKILL.md) | 显式主力 / 自动发现 | 宿主无关的规划与执行分离协作：日常中小迭代复用常驻可写执行体，大工程走 1 轮只读审方案＋委派落地＋主会话反审闭环；推荐 Orca 跨模型互补，同时兼容单宿主原生可恢复 Subagent 与 T3 Code（细则见 `references/{orca,native-subagent,t3}.md`） |
| [`plan-brief`](base/plan-brief/SKILL.md) | 按需显式 / 自动发现 | 大型架构演进、长程移植与跨会话交接计划书：显式标注战争迷雾（Fog of War）、锁定共享接口契约并以最小垂直切片起步 |
| [`steady-do`](base/steady-do/SKILL.md) | 自动发现 | 常规开发主入口：按影响半径分流单会话局部直通（Fast-Path）与跨模块开发（Standard Flow，衔接 `prior-art`、`grilling` 与 Tidy First），支持事件唤醒续跑 |
| [`multi-agent`](base/multi-agent/SKILL.md) | 自动发现 | 原生子代理并发分解：只读发散勘察按正交信息轴并发 3–5 路；可写分片严格隔离写集，互惠耦合任务配对 2 名后台同伴直连协同（Team Mode） |
| [`goal-first`](base/goal-first/SKILL.md) | 自动发现 | 研发与科研主线优先约束：按认识收益（Information Gain）与停止条件分配预算，抑制过早局部优化、过度工程与无界范围蔓延 |
| [`problem-framing`](base/problem-framing/SKILL.md) | 自动发现 | 工程与科研问题建模：识别重复补丁背后的底层问题类，用最小区分性反例锁定验收边界与竞争假设 |
| [`prior-art`](base/prior-art/SKILL.md) | 自动发现 | 先例调研与防手搓选型原语：脱去实现预设还原问题本质，联网检索一手成熟库、框架、标准或上游 Skill，输出 `Adopt / Wrap / Build` 裁决 |
| [`trust-pyramid`](base/trust-pyramid/SKILL.md) | 按需显式 / 自动发现 | 五层工程质量防线与项目规则建基（Project Rules Setup）：将重复失误优先编码进类型系统与静态分析器（`ast-grep`/`tach`/`Biome`/`Ruff`），维护六类质量配方与 `pstack` 接入契约 |
| [`verification-setup`](base/verification-setup/SKILL.md) | 按需显式 / 自动发现 | 工程开发与科研课题启动前的统一验证/评价基座（`M0` Harness）搭建：先校准自动化判据与静态快拦截，再反推实施规划 |
| [`verification`](base/verification/SKILL.md) | 标准档自动 | 基于真实公开接缝（Public Seam）、可失败反例与受影响冒烟回归的独立功能复核，并将新功能沉淀为既有门禁内的最小可执行回归 |
| [`unslop-changes`](base/unslop-changes/SKILL.md) | 标准档自动 | 授权增量 diff 的上下文隔离去冗余：先运行零 token 静态死代码检查，再复用会话常驻只读 `unslop-reviewer` 清除投机防御、非语义热路径断言与透传包装 |
| [`codebase-taste`](base/codebase-taste/SKILL.md) | 显式（`User-invoked`） | 阶段性代码库架构优雅度只读审计：结合 Git 变更热点与依赖图审视领域直觉结构（Screaming Architecture）、模块深度与接缝合理性，输出重构提案 |

### 2. 上游软件工程原语（10 个，源自 `mattpocock/skills`）

MIT 许可，上游原件保持不改（归属见 [NOTICE](../NOTICE.md)），个人偏好通过自有编排层与覆盖条款衔接：

| Skill | 调用方式 | 用途 |
| --- | --- | --- |
| [`grilling`](base/grilling/SKILL.md) | 自动发现 | 设计树（Design Tree）深度访谈：逐分支追问消解关键歧义直至达成可执行共识 |
| [`domain-modeling`](base/domain-modeling/SKILL.md) | 自动发现 | 领域建模与统一语言（Ubiquitous Language）：构建与锐化 `CONTEXT.md` 及 ADR |
| [`codebase-design`](base/codebase-design/SKILL.md) | 自动发现 | 深模块设计共享词表（Module / Interface / Depth / Seam / Adapter / Leverage / Locality）与 Design It Twice |
| [`tdd`](base/tdd/SKILL.md) | 自动发现 | 测试驱动开发（Red-Green-Refactor）与垂直切片集成测试 |
| [`diagnosing-bugs`](base/diagnosing-bugs/SKILL.md) | 自动发现 | 疑难缺陷与性能退化诊断闭环：先建立快速可复现反馈回路，再做单变量假设证伪 |
| [`code-review`](base/code-review/SKILL.md) | 自动发现 | 双轴并行代码审查：编码规范符合度（Standards）+ 需求规约忠实度（Spec） |
| [`pr`](base/pr/SKILL.md) | 自动发现 | 高信噪比 PR 说明撰写：最小视觉摘要、Before/After 实证与单向/双向门风险标注 |
| [`prototype`](base/prototype/SKILL.md) | 自动发现 | 可抛弃式设计探针：单 HTML 状态机原型（`LOGIC.md`）或真实应用内 `?variant=` 多布局对照（`UI.md`） |
| [`wizard`](base/wizard/SKILL.md) | 自动发现 | 为仅能由人工执行的凭据配置、第三方控制台操作或一次性割接生成交互式 Bash 向导 |
| [`teach`](base/teach/SKILL.md) | 显式（`User-invoked`） | 工作区内引导式概念教学：按任务书、领域词表与跨会话学习记录循序推进 |

### 3. 项目记忆、纪律、整理与技术表达（自维护 9 个）

| Skill | 调用方式 | 用途 |
| --- | --- | --- |
| [`project-profile`](base/project-profile/SKILL.md) | 按需显式 / 自动发现 | 建立或刷新单文件架构与科研路线全景图（默认纯 Markdown `ARCHITECTURE.md`，兼容既有 StrictDoc `project-profile.sdoc`） |
| [`load-mem`](base/load-mem/SKILL.md) | 自动发现 | 按主题接手跨会话工作：联动 `claude-mem` 分层召回，核查源码与部署漂移并给出下一步 |
| [`save-mem`](base/save-mem/SKILL.md) | 自动发现 | 响应显式保存请求或记录已定型的架构决策、风险与里程碑（默认 `ARCHITECTURE.md` + `CONTEXT.md` + `docs/adr/`，兼容 StrictDoc） |
| [`migrate-mem`](base/migrate-mem/SKILL.md) | 显式（`User-invoked`） | 为存量仓库初始化或修复轻量纯 Markdown 架构与决策档案（既有 `.sdoc` 仓库可选 StrictDoc） |
| [`consolidator`](base/consolidator/SKILL.md) | 显式（`User-invoked`） | 获授权的语义保持重整：清除死代码、临时脚手架与过期记录，完成后委派 `consolidation-reviewer` 独立审计 |
| [`discipline`](base/discipline/SKILL.md) | 显式触发 | 维护仓库 `AGENTS.md` 顶部的 `user-discipline` 强制纪律受管块（优先级高于画像与历史记忆，可选加载 Ponytail 全生命周期预置） |
| [`readable-docs`](base/readable-docs/SKILL.md) | 自动常驻 | 面向人的中文技术文本、Skill 条文与最终回复规范：坚持专业工程/科研语域与标准学科术语，结论前置（BLUF），清除苍白口水白话、自造黑话与模板套话 |
| [`distill-project-kb`](base/distill-project-kb/SKILL.md) | 按需显式 / 自动发现 | 从项目实测数据、有效配置与昂贵阴性结果中筛选可迁移证据，经用户确认后沉淀至 `kb-*` 或独立领域库 |
| [`writing-skill`](base/writing-skill/SKILL.md) | 按需显式 / 自动发现 | Skill 编写与重构工艺规范：单向调用分层、高杠杆心智模型、标准术语锚定（同时正向塑造下游项目 Agent 专业语域）与 `- [ ]` 二元完成判据 |

### 4. 前端视觉、科研矢量化与外部检索（自维护 4 个）

| Skill | 调用方式 | 用途 |
| --- | --- | --- |
| [`personal-ui-taste`](base/personal-ui-taste/SKILL.md) | 自动发现 | 桌面优先的前端设计与现代原语路由（`Vite + React + Tailwind v4 + shadcn/ui`、`@floating-ui/react`、`@axe-core/playwright`），按阶段协同外部设计 Skill 并校准色板、排版与交互 |
| [`editable-vector-slides`](base/editable-vector-slides/SKILL.md) | 自动发现 | SVG / PDF 科研架构图转保留真实文本的矢量 PDF（`rsvg-convert` / Headless Chromium）与原生可编辑 DrawingML PPTX（配合 `inkscape` / `usvg` 预处理） |
| [`image-gen`](base/image-gen/SKILL.md) | 自动发现 | 六宿主统一的 `image_gen` 文生图／多参考图编辑接口契约（Pi / OpenCode V2 / DSH 原生插件，Codex / Claude Code / Antigravity 经 `agent-runtime` stdio MCP） |
| [`agent-reach-install`](base/agent-reach-install/SKILL.md) | 按需显式 / 自动发现 | Agent Reach 官方只读多平台检索 CLI（小红书、Reddit、X、B 站、YouTube 字幕等）的隔离安装与 CDP Cookie 注入指引 |

---

## 二、科研与算法性能组（`research`，8 个）

| Skill | 适用场景与工具链锚点 |
| --- | --- |
| [`paper-exp-strategy`](research/paper-exp-strategy/SKILL.md) | 论文导向科研探索战略：系统先例移植、六类功能角色与证据晋级漏斗（`Tier 0 / 1 / 2-D / 2-S / 3A / 3B / 3C`）、单一宏观路线图 `docs/EXPERIMENT_ROADMAP.md` 与会话级常驻只读 `exp-reviewer` 算力分档评议 |
| [`exp-workflow`](research/exp-workflow/SKILL.md) | 科研实验全周期编排（假设构建、单点 Probe、有界 Batch、DOE 消融/Pareto 矩阵与整模 Preflight 门禁），原生衔接 `Hydra`、`Optuna`（ASHA/Hyperband）、`MLflow`/`W&B`/`SwanLab` 与 `Slurm`/`pueue` |
| [`pytorch-perf-tuning`](research/pytorch-perf-tuning/SKILL.md) | PyTorch 训练、推理与评测性能剖析：范式级 L0/L1/L2 分流、四象限真假饱和判别、批前实测常驻 `perf-reviewer`（80/20 弹性止损 + 范式指纹）、日常低效线索清单与统一卡时 ROI 门禁，结合 `triton.testing.do_bench`、Perfetto Trace Processor SQL、Meta `HTA`、`nsys stats` / `msprof_analyze`、Amdahl 定律与 Roofline 闭环调优并分级验收 |
| [`eval-time-estimate`](research/eval-time-estimate/SKILL.md) | 全量 Benchmark 耗时分层外推：优先复用评测框架原生 `--limit` 与 `FlopCounterMode`，分离 JIT/编译冷启动开销与预热稳态吞吐，禁止自动启动全量跑批 |
| [`exp-calibration`](research/exp-calibration/SKILL.md) | 多保真评估代理与加速实现统计等效校准：基于 `scipy.stats` 执行配对/Welch 双单侧检验（TOST）、非劣效界值 $\Delta$ 判定、共同随机数（CRN）小样本精确 Student-$t$ 最小可检测效应（MDE）与学习曲线秩反转审计 |
| [`kernel-worker`](research/kernel-worker/SKILL.md) | 有界 PyTorch 热点算子的薄委派入口：封装真实张量负载、数值容差与计量契约、独立工作区及预算，按需衔接独立领域库 `kernel-knowledge` |
| [`research-evidence`](research/research-evidence/SKILL.md) | 文献检索精读、引文核验与真实实验数据制图薄入口：在隔离子目录调度可选模块 `literature-search` / `light-chart`，不引入第二套项目记忆 |
| [`gpu-idle-watch`](research/gpu-idle-watch/SKILL.md) | 交互式会话的 GPU/加速器空闲监测与自动唤醒（纯跑批队列优先导流 `Slurm` / `pueue`）：基于 `.agents/gpu-watch/` 已信任探针（`pynvml` / 安全 CSV 解析）采样，任务结束即停 |

---

## 三、跨平台算力栈组（`accel`，7 个）

主文件承载跨厂商不变工程方法论，厂商特化细则并存于各目录 `references/<vendor>.md`（如 `musa.md`），单台服务器硬件与本地路径隔离在目标机 `.agents/host-profile.md`：

| Skill | 调用方式 | 用途 |
| --- | --- | --- |
| [`accel-init`](accel/accel-init/SKILL.md) | 按需显式 / 自动发现 | 新算力服务器深度学习栈初始化编排：硬件拓扑探测、OCI 容器 / `Lmod` / `uv` 运行时置备、联动 `kb-accel-sdk` 与 L1–L6 分层验证阶梯 |
| [`accel-platform-install`](accel/accel-platform-install/SKILL.md) | 自动发现 | 系统层安装与排障：内核驱动、厂商 SDK 工具链、集合通信库、容器直通与用户态动态链接（`LD_LIBRARY_PATH` / RPATH）验证 |
| [`accel-pytorch-python`](accel/accel-pytorch-python/SKILL.md) | 自动发现 | Python / Wheel 环境层：基于 `uv` 声明式分裂视野索引（Split-Horizon Index Pinning，`[tool.uv.sources]`）隔离厂商专用源与公共 PyPI |
| [`accel-pytorch-code-porting`](accel/accel-pytorch-code-porting/SKILL.md) | 自动发现 | 应用代码移植层：优先采用 PyTorch 2.6+ 原生 `torch.accelerator` HAL（含 2.4+ `torch.amp` 与 2.7+ 显存峰值统计）、HF `accelerate` 及厂商零改码迁移垫片 |
| [`model-datasets`](accel/model-datasets/SKILL.md) | 自动发现 | 模型权重与数据集存储架构：区分原生 `HF_HUB_CACHE` 内容寻址硬链接去重与离线共享目录 `--local-dir` 适用边界，附 `scripts/dl` 统一下载器 |
| [`accel-skill-template`](accel/accel-skill-template/SKILL.md) | 显式（`User-invoked`） | 算力平台经验沉淀模板：将可复用厂商适配归入 `references/<vendor>.md`，将单机私有状态归入 `.agents/host-profile.md` |
| [`platform-environment-skill-audit`](accel/platform-environment-skill-audit/SKILL.md) | 显式（`User-invoked`） | 平台文档与 Skill 上游合入前脱敏审计：结合 `gitleaks` / `trufflehog` / `detect-secrets` 与确定性指纹扫描拦截密钥、主机名及私有路径泄露 |

---

## 四、知识库与课题组共享台账组（`kb`，3 个）

`kb` 组随仓库覆盖刷新，专门承载带版本/硬件适用条件的跨项目技术基准与课题组实验室共享实战台账（不混入 `base` / `research` 通用方法论）：

| Skill | 内容与证据边界 |
| --- | --- |
| [`kb-accel-sdk`](kb/kb-accel-sdk/SKILL.md) | 六大加速计算平台（CUDA / MUSA / Ascend CANN / ROCm / 阿里 PPU / 沐曦 MACA）SDK 组成、Triton & TileLang 生态、`vLLM` / `SGLang` 推理兼容速查，以及昇腾 Profiler SQLite/JSON Trace 离线归一化与报表脚本 |
| [`kb-8bit-quantization`](kb/kb-8bit-quantization/SKILL.md) | 8-bit / 低比特量化选型与诊断知识库：生产量化框架路由（`llm-compressor` / `torchao` / `ModelOpt` / `Quark` / `msmodelslim`）、INT8/FP8/HiF8/MXFP 格式与归约轴、逐层误差诊断及实测精度退化基准 |
| [`pi05-nero-state-rtc`](kb/pi05-nero-state-rtc/SKILL.md) | 课题组具身智能台账：基于 OpenPI $\pi_{0.5}$ 训练与检验 NERO 16 自由度双臂策略（离散关节 State 注入、Training-time Real-Time Chunking 后缀损失与开环对照验收） |

---

## 五、演示文稿组（`ppt`，1 个）

| Skill | 用途与环境边界 |
| --- | --- |
| [`nju-ppt`](ppt/nju-ppt/SKILL.md) | 南京大学银杏金（默认）与学术蓝双主题模板（各 11 类版式）：原生可编辑 PPTX 分支调度外部 `ppt-master`（独立 Python 3.10+ venv `~/.local/share/agent-skills/nju-ppt/venv`）；离线可编辑 HTML 分支调度隔离缓存的 `dashi-ppt 0.4.14`。素材权利说明见 [ASSETS-NOTICE.md](ppt/nju-ppt/ASSETS-NOTICE.md)，HTML 架构见 [html-runtime.md](ppt/nju-ppt/references/html-runtime.md) |

- 仅当在 `setup.sh`（或 `bash skills-sync.sh ppt`）中显式启用 `ppt` 组时，才自动安装 `ppt-master`、`dashi-ppt` 及独立运行环境；候选分支本地试装可执行 `AGENT_SKILLS_SOURCE="$PWD" bash skills-sync.sh ppt`。
- 调用时分别确认**是否采用南京大学模板**与**交付格式（PPTX / HTML）**；明确不使用南大模板的 HTML 演示交由外部 `dashi-ppt` 内置主题处理。

---

## 六、质量防线与独立审查角色

日常开发默认启用**标准质量档**：主 Agent 完成实现后，先通过 [`unslop-changes`](base/unslop-changes/SKILL.md) 委派会话级常驻只读角色 `unslop-reviewer` 清理增量 diff 冗余并重跑真实执行路径，再通过 [`verification`](base/verification/SKILL.md) 委派独立只读角色 `verification-reviewer` 基于公开入口与可失败反例复核；显式调用 [`consolidator`](base/consolidator/SKILL.md) 做存量重整时，由 `consolidation-reviewer` 审计语义保持性。

- **轻量档切换与高风险底线**：对低风险局部修改，用户可直接声明“这次用轻量档”，由主 Agent 单会话完成实现与最小真实路径验证；但不可信路径解析、目录穿越/符号链接越界、权限校验、数据迁移与发布链路变更即使仅涉及单文件，仍强制执行独立 `verification-reviewer` 复核。
- **跨宿主角色部署与默认模型**：三类审查角色模板位于 `templates/`，默认统一路由至 `codex-newapi/gpt-6.3-astra`（推理强度 `high`，不锁定主会话模型）：
  - **Pi**：`~/.pi/agent/agents/{verification,consolidation,unslop}-reviewer.md`（由 `pi-subagents` 驱动）；
  - **OpenCode V2**：`opencode.json` 原生 `agents.<role>.model = "codex-newapi/gpt-6.3-astra#high"`；
  - **DSH**：`cordis.patch.json` 专用委派工具 `verification_review` / `consolidation_review` / `unslop_review`；
  - **Codex（≥0.158.0）**：`~/.codex/agents/*.toml`（`model = "gpt-6.3-astra"`，沿用父会话 provider 与沙箱边界）；
  - **Claude Code**：`skills-sync.sh` 随 `base` 组部署 `~/.claude/agents/{consolidation,verification,unslop}-reviewer.md`；选中 `research` 组安装对应 Skill 时另按需部署 `~/.claude/agents/{exp,perf}-reviewer.md`。
- **本机角色漏装巡检**：运行 `bash scripts/verify-subagents.sh` 只读核查当前已选宿主的审查角色完整性（加 `--apply` 调用既有安装器补齐）。

---

## 七、外部设计依赖与独立领域库

### 1. 外部前端设计 Skill（`skills-external.sh` 分档同步）

统一安装入口提供 `core`（默认 6 个）、`full`（额外 4 个，共 10 个）与 `skip` 三档，偏好持久化于本机，由 [`personal-ui-taste`](base/personal-ui-taste/SKILL.md) 按任务阶段统一路由（冲突覆盖条款见 [router.md](base/personal-ui-taste/references/router.md)）：

| 档位 | 上游仓库 | 安装名 | 职责分工 |
| --- | --- | --- | --- |
| `core` | `Dammyjay93/interface-design` | `interface-design` | 工作台、管理控制台与设置页视觉体系及 `system.md` |
| `core` | `pbakaus/impeccable` | `impeccable` | 界面诊断、排版/色彩/层次打磨与截图检查（安装后自动写 `~/.impeccable/config.json` 关闭遥测） |
| `core` | `anthropics/skills` | `frontend-design` | 新建页面与阅读视图的通用视觉构图起点 |
| `core` | `vercel-labs/agent-skills` | `web-design-guidelines` | 发布前源码交互契约与无障碍（a11y）审计 |
| `core` | `emilkowalski/skills` | `emil-design-eng`、`animate` | 微交互手感调校与动效曲线实现 |
| `full` | `alchaincyf/huashu-design` | `huashu-design` | 中文高保真 HTML 原型、多方向初稿探索与幻灯片 |
| `full` | `Leonxlnx/taste-skill` | `design-taste-frontend` | 商业产品官网/落地页视觉系统与浏览器门禁 |
| `full` | `emilkowalski/skills` | `review-animations`、`pick-ui-library` | 既有动效专项评审与前端组件库选型 |

### 2. 外部科研与算子领域资源（按需接入）

- **Light-Science 文献与科研绘图**：先勾选 `research` 组，再在可选模块中启用默认关闭的 [`light-science`](../modules/light-science/README.md)，锁定安装 `literature-search` 与 `light-chart`（含非商业许可素材边界，详见该模块说明）。
- **`kernel-knowledge` 独立算子工程库**：由对应领域仓库独立维护与授权安装，不随 `setup.sh` 代装或代更；本套件仅通过 [`kernel-worker`](research/kernel-worker/SKILL.md)（详见 [kernel-knowledge.md](research/kernel-worker/references/kernel-knowledge.md)）完成负载契约、资源隔离与结果交接。

### 3. 单技能临时试用

仅需在未接入整套环境的机器上临时试用单个上游/公开 Skill 时，可执行 `npx skills add brilliantrough/agent-skills@tdd -g -y`；后续若在该机器运行 `setup.sh` 或 `skills-sync.sh`，对应目录将转由分组同步与漂移备份策略统一纳管。
