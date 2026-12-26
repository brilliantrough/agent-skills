---
name: codebase-taste
description: 阶段性 Codebase 优雅度与架构品味只读审计：当项目功能成型、感觉目录编排、文件命名、接口归属或模块拆分变得别扭时，由用户手动触发，审视现状并产出具体的重构与目录重排提案；不写进日常开发自动流程，不直接改代码，拍板后衔接 consolidator 或重构实施。Use when asked to 审计代码优雅度、看看仓库设计哪里别扭、评估目录结构与文件命名、做阶段性重构提案 or use codebase-taste. 日常增量去冗余用 unslop-changes，已定方案的瘦身与清理用 consolidator，项目规则与静态约束固化用 trust-pyramid。
---

# Codebase Taste：阶段性架构优雅度审计

用于功能快速迭代到一定阶段、代码开始成型却感觉“有些代码没放在该放的地方”时的阶段性体检。**不进入日常开发自动流程，仅由用户主动触发**；先只读诊断并给出具体的优雅重构方案，由用户拍板后再进入重构实施。

不预设僵化的框架模板（不机械套用分层或按行数拆分），而是结合当前仓库的实际规模、语言惯例与演化方向，判断现状哪里不顺手、理想形态应当是什么样。本 skill 聚焦仓库／模块级目录编排与架构重排提案，不替代按基点／PR 的纯只读 [`code-review`](../code-review/SKILL.md)，也不替代外部 `ponytail-audit` 的全仓 bug 与负载审计。

## 1. 只读摸底（Hot-spot 聚焦，YAGNI）

动笔提建议前，先建立对仓库真实形态的一手理解（不修改任何文件）：

- 读取项目 `AGENTS.md`（含用户纪律）、项目画像／术语表／ADR（若有）、入口清单与构建／测试配置；模块设计词汇与原则直接复用 [`codebase-design`](../codebase-design/SKILL.md)（`Module`、`Interface`、`Depth`、`Seam`、`Adapter`、`Leverage`、`Locality`）。
- **先锁热点再扫描**：用户已指定模块或痛点时直接聚焦该范围；否则先看近期 Git 变更热点（如 `git log -n 30 --stat`），把精力集中在高频一起改动或反复打补丁的区域，避免在已经稳定不动的代码上浪费重构预算。
- 查看目录树并抽读 2–3 条代表性主调用链；大型仓库可派 1 个干净上下文只读子代理走查结构摩擦，主会话综合判断。
- 明确项目当前阶段（早期成型、跨模块扩展还是长期维护），以及不得破坏的对外契约（公开 CLI、API、配置或持久化格式）。

## 2. 五项品味判据（语义锚点）

围绕影响长期可扩展性与心智负担的真实结构问题做判断，只报命中的项：

1. **目录可导航性（Screaming Architecture）**：不翻源码，只看目录树能否直接看出业务领域与核心能力？是否存在 `utils/`、`helpers/`、`common/`、`misc/` 等技术垃圾桶，或同一层级混放了不同抽象层的文件？
2. **变更聚合度（Cohesion / Coupling & Locality）**：是否存在 **Shotgun Surgery**（一个常规需求被迫改动散落多处的文件）或 **Divergent Change**（单个核心文件因多种无关原因反复修改）？按“一起变化的东西放在一起”聚合，而非按机械后缀拆散。
3. **模块深度与接缝（Deep Modules / Information Hiding / Seam）**：按 `codebase-design` 审视接口深度，警惕 **Classitis** 与 **Temporal decomposition**；用 **Deletion Test** 识别 **Pass-through / Middle Man** 浅层，用“单 Adapter 是假想 Seam、双 Adapter 才是真 Seam”检查过度封装。需要深化跨依赖模块群时参考其 [`DEEPENING.md`](../codebase-design/DEEPENING.md) 的四类依赖策略。核查核心状态唯一 owner，避免 **Feature Envy**、**Data Clumps** 与隐含调用顺序。
4. **依赖方向与层次纯度（Dependency Rule & Functional Core, Imperative Shell）**：每层是否满足 **Different layer, different abstraction**？核心域逻辑是否反向依赖适配层、I/O、UI 或实验分支？是否存在循环依赖？外部边界是否按 **Parse, Don't Validate** 一次解析成可信类型？
5. **命名诚实度与概念一致（Ubiquitous Language）**：目录名、文件名与公开符号是否如实反映当前职责而非历史遗留名？同一业务概念是否有多种叫法（需要系统收敛领域词表或记录 ADR 时衔接 [`domain-modeling`](../domain-modeling/SKILL.md)）？

判断边界：单文件工具或小模块已经清楚时，直接说当前结构合理、无需重构；不为了显得专业而凑出格式微调或过度抽象建议。

### 目录与架构范式速查（按规模选型，不手搓目录）

给出目标目录设计时，优先套用语言惯例与下列成熟范式，而不是凭感觉新造目录命名：

| 项目规模与形态 | 推荐成熟范式 | 核心约束 |
| --- | --- | --- |
| 单脚本／小型工具 | 扁平单目录 | 按职责分文件即可，不强拆层次 |
| 持续增长的应用／多业务功能 | **Package by Feature / Vertical Slice** | 按业务切片聚合，保 Locality；Python 包沿用 `src/` + `pyproject.toml` |
| 核心逻辑跨多宿主／多后端／多 I/O | **Hexagonal（Ports & Adapters）** + **Functional Core, Imperative Shell** | 依赖永远向内指，外部 SDK／CLI／DB 作 Adapter 挂在 Seam 上 |
| 中大型前端工程 | **Feature-Sliced Design (FSD)** | `Layers → Slices → Segments` + 显式 Public API（`index.ts`） |
| 中大型后端单体 | **Modular Monolith** + **DDD Bounded Context** | 模块间仅经 Public API 通信，禁止深导入私有实现 |

## 3. 交付《优雅度诊断与重构提案》

默认中文、面向扫读，**每次聚焦最高杠杆的 3–5 项结构问题**，按收益与清晰度排序：

- **总体判断**：一句话说清当前代码库最主要的结构张力，以及哪些部分本来就干净、应当保留。
- **逐项提案**（每项固定给全四件事）：
  1. **现状与位置**：具体目录、文件或接口位置，以及命中的坏味道或结构问题；
  2. **具体痛点**：继续这样长下去会在扩展、定位或协作上付出什么代价；
  3. **优雅目标设计**：给出选用的成熟范式、Before/After 结构对比图（目录树 diff、调用树或 Mermaid）、文件搬迁映射与接口草图；若核心模块接口存在多条迥异路径，可按 [`codebase-design/DESIGN-IT-TWICE.md`](../codebase-design/DESIGN-IT-TWICE.md) 并行对比后再推荐；
  4. **最小迁移路径**：按 **Tidy First**（结构改动与行为改动拆成独立提交）和 **Strangler Fig / Expand-Contract**（大改动渐进替换、不推倒重来）拆出可验证步骤，标出需保护的对外契约与既有可复用成熟依赖。
- **暂不动项与拒绝留痕**（可选）：列出顺眼看到但当前收益不高的次要问题；若用户因硬约束拒绝某提案且该理由会影响未来审计，提议经 [`domain-modeling`](../domain-modeling/SKILL.md) 记为 ADR，避免日后重复建议。

## 4. 拍板门禁与下游衔接

本 skill **止于只读提案与讨论**，不在未获授权时移动文件或重写接口。在 Orca 多模型环境下，本审计可优先由全局结构感强的模型（如 Gemini／`agy`）主导只读审视；单端环境下由当前会话或独立只读视角执行。

用户挑定要做的重构项并给出执行指令后，按规模衔接现有入口：

- **中小规模目录整理、模块合并与冗余清理**：交 [`consolidator`](../consolidator/SKILL.md) 实施，完成后由 `consolidation-reviewer` 独立审查契约保持与清理彻底性。
- **跨模块多阶段迁移或接口演进**：交 [`plan-brief`](../plan-brief/SKILL.md) 或 [`steady-do`](../steady-do/SKILL.md) 分步落地（需先锁接缝回归测试时可配合 [`tdd`](../tdd/SKILL.md)），按标准档完成常驻 `unslop-reviewer` 清理与 [`verification`](../verification/SKILL.md) 独立功能复核。
- **重构后防回潮**：新结构验收通过后，只把最核心的 1–2 条目录归属或依赖方向边界经 [`trust-pyramid`](../trust-pyramid/SKILL.md)（含其 `references/project-setup.md`）固化为可执行的 **Architectural Fitness Functions**（静态依赖检查），不把主观审美写成死板 lint。
