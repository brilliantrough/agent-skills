---
name: trust-pyramid
description: "五层工程质量防线与项目建规（Project Rules Setup）：把重复失误编码进类型与静态分析器，维护六类配方与 pstack。Use for project rules setup, architecture boundaries, custom lint, repeated mistakes, or pstack；触发词：金字塔、项目规则、架构边界。"
---

# Trust Pyramid：让代码结构与确定性工具承担质量防线

打造**成功之坑（Pit of Success）**：先通过模块接口与类型让正确写法最顺手、非法状态写不出来，再把可机械判定的边界交给成熟静态分析器；自然语言文档只保留机器无法判定的高阶意图与取舍。

理念源自 Lauren Tan《All Code Is Slop (Except Mine)》五层倒金字塔。每次纠正 Agent 或遇到返工时先问：**这条规则能否上移为类型约束或静态检查？** 写了文档规则却没有任何机器机制执行，等于等待同一个错误发生第三次。

## 场景直达索引

| 任务目标 | 必读手册 |
| --- | --- |
| **建立或校准仓库级长期工程规范、兼容/隔离边界与检查归属（Project Rules Setup）** | [项目工程规则建基与检查归属](references/project-setup.md) |
| **查阅六类质量配方，或核对投机防御／注释／热路径同步断言的唯一保留判据** | [条件化质量规则配方](references/quality-recipes.md) |
| **选型成熟 Linter、AST 规则引擎（`ast-grep`）、依赖边界工具（`tach`/`dependency-cruiser`）** | [静态检查工具选型与落地](references/static-checks.md) |
| **重度工程仓库评估或特化接入 `pstack`（Swarm / Arena / Worktree / `no-comments`）** | [项目级 pstack 接入契约](references/pstack.md) |

## 1. 五层防御金字塔（从宽端高杠杆到窄端人工判断）

| 层级 | 核心防错机制 | 工程落点 |
| --- | --- | --- |
| **1. Codebase** | 能否从 API 形状与可见性上直接消除错误调用？ | **Deep Modules**、**Information Hiding**、**Make Illegal States Unrepresentable**、**Parse, Don't Validate**；清除会被模仿的坏范例 |
| **2. Static Analysis** | 不运行业务程序，能否毫秒级抓出违规源码或配置？ | 类型检查、**`Biome` / `Ruff` / `ESLint`**、声明式 AST 规则（**`ast-grep` / `semgrep`**）、架构边界检查（**Architectural Fitness Functions**：**`tach` / `import-linter` / `dependency-cruiser`**） |
| **3. Verification** | 真实运行时的状态转移、隔离性与数值精度是否达标？ | 最小真实入口回归、性质测试与故障注入，并入统一门禁；独立复核见 [`verification`](../verification/SKILL.md) |
| **4. Prose** | 哪些设计理由、所有权归属与例外审批必须靠人/模型理解上下文？ | 精简的 `AGENTS.md`、`ARCHITECTURE.md` 与 `ADR`；机器已接管的细节立即从文档删除 |
| **5. Human Review** | 产品价值、风险承受度与最终科学裁决是否成立？ | 人类凭全局直觉做最终签收（如裁决《守卫改动与风险清单》） |

## 2. 同错两次即升格（Two-Strike Escalation Rule）

把未来的维护者与 Agent 视为“只看当前打开文件、照抄最近示例、走能编译最短路径”的执行者。**同一类失误出现第 2 次（或单次代价极高）时立即固化**，按最高可行层级落地：

1. **取证与反例**：读取出错调用链，确认推荐的正向替代方案在当前仓库真实可用。
2. **选成熟工具，拒手搓解析器**：优先启用既有 Linter/类型规则 → 声明式 **`ast-grep` / `tach` / `dependency-cruiser`** 规则 → 仅在成熟工具无法表达时才在 `scripts/checks/` 写单职责小检查器（详见 [static-checks.md](references/static-checks.md)）。
3. **红灯证明（Red-Capable Proof）**：**每条新静态检查或回归测试必须在真实旧错误样例上实际跑出 `FAIL`**，修复后 `PASS`，并接入本地与 CI 共用的单一门禁命令。报错消息必须直指 `违规位置 + 违反的契约 + 正确替代写法`。

## 3. 会话后环境复盘（利用上下文压力不对称）

**实现与审查存在上下文压力不对称**：实现端满载调试细节，审查端只看增量 diff。长任务返工后，按 7 项精炼项目底座：① 补齐高频迷路处的最短导航指针；② 接通未入 CI 的悬空检查；③ 将机械规则前移至静态检查、纯品味判断留给 Review；④ 剥离 `AGENTS.md` 中已被工具接管的条文；⑤ 优化高噪工具输出；⑥ 整句删净模型默认已遵守的 **No-op** 废话；⑦ 暴露缺失的一手只读诊断命令。

- [ ] 新增防线已在真实违规反例上证明会变红（Red-capable），且未在 `AGENTS.md` 堆砌可由工具机械执行的口头禁令。

## Rejected framings

- **靠手搓正则脚本冒充跨语言语法/导入分析器**：正则抓不住重导出、路径别名与跨行语法；直接用 `ast-grep`、`tach` 或 `dependency-cruiser`。
- **把探索性科研假设限制写成死板工程 Lint**：稳定 `core/` 适合加单向依赖保护（禁止 `core -> experiments/*`），实验分支内部保持算法探索自由。
