---
name: codebase-taste
description: 阶段性 Codebase 架构品味与模块深度只读审计（仅由用户手动触发）：结合变更热点与静态依赖分析审视目录内聚度、模块接缝与命名一致性，产出只读重构提案，拍板后衔接 consolidator 或重构实施。
disable-model-invocation: true
---

# Codebase Taste：阶段性架构优雅度只读审计

面向快速迭代后出现**架构漂移（Architectural Drift）**的代码库做阶段性结构体检。**不进入日常开发自动流程，仅由用户显式触发，止于只读提案**；待用户拍板后再交下游落地。

模块词汇严格对齐 [`codebase-design`](../codebase-design/SKILL.md)（`Module`、`Interface`、`Depth`、`Seam`、`Adapter`、`Leverage`、`Locality`）。

## 1. 变更热点与依赖侦察（Behavioural & Static Reconnaissance）

不凭目录名猜测架构，也不在稳定无人触碰的冷代码上空耗重构预算：

- 读取 `AGENTS.md`、`ARCHITECTURE.md` / `CONTEXT.md` / ADR（或项目画像）及对外公开契约（CLI、API、持久化格式）。
- **工具化锁定高摩擦热点**（Adam Tornhill *Behavioural Code Analysis*）：优先结合静态与演化分析工具——用 **`scc`** 看代码体量与复杂度分布，用 **`code-maat`** 或 `git log --stat -n 50` 定位高频共变耦合（Temporal Coupling），用 **`tach` / `import-linter`（Python）**、**`dependency-cruiser` / `madge`（JS/TS）**、**`knip` / `vulture`** 扫描依赖环与孤儿模块。
- 抽读 2–3 条核心调用链，确认真实状态所有权（State Ownership）与跨层数据流。

## 2. 五项架构品味判据

仅报告真实命中且影响演进效率的结构摩擦（若小型代码库已足够清晰，直说“结构健康，无需重构”）：

1. **目录自解释性（Screaming Architecture）**：顶层目录是否直接反映业务域与核心能力，而非沦为 `utils/`、`helpers/`、`common/`、`misc/` 等低内聚杂物桶（Low-Cohesion Catch-All Modules）？
2. **共同闭包与局部性（Common Closure Principle & Locality）**：是否存在 **Shotgun Surgery**（单一需求被迫散改多处）或 **Divergent Change**（单文件因无关原因频繁修改）？一起变化的代码应当物理同位。
3. **模块深度与真实接缝（Deep Modules & Seam Discipline）**：用 **Deletion Test** 揪出透传层（**Pass-through / Middle Man**）与 **Temporal Decomposition**；坚持“单 Adapter 是假想 Seam，双 Adapter 才是真 Seam”，跨依赖深化按 [`codebase-design/DEEPENING.md`](../codebase-design/DEEPENING.md) 分四类处理。
4. **单向依赖与边界解析（Dependency Rule & Parse, Don't Validate）**：纯核心域是否保持 **Functional Core, Imperative Shell**，零反向依赖 UI、CLI 或外部 I/O？外部输入是否在信任边界一次解析为强类型？
5. **领域语言统一（Ubiquitous Language）**：公开模块与符号命名是否诚实反映当前职责？概念分裂时联动 [`domain-modeling`](../domain-modeling/SKILL.md) 收敛 `CONTEXT.md`。

### 成熟架构范式选型（拒绝自创目录层级）

| 代码库形态 | 推荐成熟范式 | 核心边界契约 |
| --- | --- | --- |
| 小型脚本／单一工具 | 扁平单目录 | 按职责分文件，零多余分层 |
| 持续演进的业务／研究应用 | **Package by Feature / Vertical Slice** | 按功能切片高内聚；Python 遵循 `src/` + `pyproject.toml` |
| 多宿主／多硬件／多存储后端 | **Hexagonal (Ports & Adapters)** | 依赖单向指内，外部 SDK/CLI 作为 Adapter 挂在 Seam 上 |
| 中大型前端应用 | **Feature-Sliced Design (FSD)** | `Layers → Slices → Segments` + 显式公共出口 |
| 中大型后端单体 | **Modular Monolith** | 限界上下文间仅经公开接口通信，禁止深导入私有实现 |

## 3. 交付只读提案与下游交接（Done when）

输出聚焦最高杠杆 **3–5 项** 改造的《架构诊断与重构提案》（每项包含：**现状位置与坏味道 → 演进痛点 → 目标结构 Before/After 树或图［复杂接口可按 `DESIGN-IT-TWICE.md` 对比］→ 基于 Tidy First 与 Strangler Fig 的最小渐进迁移步骤**）。

用户拍板授权后按规模交接：
- **目录归整、浅层合并与死资产清理** → [`consolidator`](../consolidator/SKILL.md)（配合 `consolidation-reviewer`）；
- **跨模块分阶段演进或接口迁移** → [`plan-brief`](../plan-brief/SKILL.md) 或 [`steady-do`](../steady-do/SKILL.md)（接缝锁回归配合 [`tdd`](../tdd/SKILL.md)，完结过 [`verification`](../verification/SKILL.md)）；
- **防结构回潮** → 仅将最核心的 1–2 条依赖方向不变量经 [`trust-pyramid`](../trust-pyramid/SKILL.md) 固化为静态 **Architectural Fitness Functions**。

- [ ] 全程未修改仓库文件，提案聚焦 3–5 个实证高摩擦点，且每项迁移步骤均保持对外契约可渐进验证。
