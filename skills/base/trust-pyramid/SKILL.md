---
name: trust-pyramid
description: 工程质量防线与项目规则建基：用五层信任金字塔改善 Codebase/API、将重复失误升格为静态检查，覆盖项目级工程规范与静态检查归属（Project Rules Setup）、六类质量配方与 pstack 接入。Use for project rules setup, architecture boundaries, ownership/compatibility/lint conventions, repeated mistakes, or pstack；触发词：金字塔、项目规则、建规、架构边界、模块所有权、自定义lint、重复犯错、安装 pstack。架构品鉴用 codebase-taste，整理收口用 consolidator。
---

# 信任金字塔：让项目本身承担质量约束

**先让正确做法容易写、错误做法难写，再把稳定规则交给机器检查；文字只承载需要判断的部分。**

这里的“信任”来自环境给出的保证：错误难以写出，写出后被机器拦下，行为有证据可查。每次纠正 Agent 时先问一句：这条纠正能否变成代码结构或确定性检查；确实不能，才写进 `AGENTS.md`。

## 按场景直达对应手册（先读再动）

| 你要做什么 | 必读参考 |
| --- | --- |
| **为项目建立／校准长期工程规则、架构边界、兼容／隔离／模块所有权或自定义静态检查文件归属（Project Rules Setup）** | [项目工程规则建基与检查归属](references/project-setup.md) |
| 查阅六类质量配方，或核对投机防御／注释／毒害性诊断守卫的**唯一完整判据** | [质量规则配方](references/quality-recipes.md) |
| 选型 linter、类型检查、依赖图、schema 或编写项目检查脚本 | [工具选择与检查示例](references/static-checks.md) |
| 重度软件项目评估或接入 pstack（Swarm／Arena／Worktree／交付终点／`no-comments`） | [项目级 pstack 接入与特化](references/pstack.md) |

加载后仍按当前任务授权范围工作；全仓重构、清理和安装工具需要用户授权。

## 五层模型与证据边界

理念来源于 Lauren Tan 的《All Code Is Slop (Except Mine)》。倒金字塔从宽端到窄端排列，越靠宽端约束越硬、杠杆越大，时间优先花在宽端：

| 层 | 要解决的问题 | 项目中的落点 |
| --- | --- | --- |
| Codebase | 错误是否来自 API、模块边界、状态表示或现有示例？ | 在任务范围内用 **Deep Modules**、**Make Illegal States Unrepresentable** 与 **Parse, Don't Validate** 改善结构，让正确路径易用、非法状态难构造；清理会被照抄的旧范例 |
| Static analysis | 不运行目标程序，能否发现违反明确规则的源码或配置？ | linter、类型检查、依赖图检查（**Architectural Fitness Functions**）、schema；报错写明位置、约束和正确替代 |
| Verification | 行为、状态、数值或明确性质是否符合要求？ | Agent 主动运行最小真实路径并留下验证证据，将最小可执行回归接入项目现有入口；标准档／高风险复核见 [`verification`](../verification/SKILL.md) |
| Prose | 哪些意图、取舍、例外、授权仍需文字表达？ | 保留必要的 AGENTS、skills 和文档；检查接管实现细节；显式用户纪律仍保留意图、适用范围与授权 |
| Human review | 需求、风险、科学解释和最终取舍是否合理？ | 人裁决机器证据不足以判断的事项；Agent 辅助审查之后仍由人验收 |

按证据性质分层：Static analysis 约束源码与配置，Verification 提供行为或性质证据，CI 是执行入口不单独算一层。无报错、退出 0、lint 全绿只证明对应检查通过，预期行为需要另有证据。

## 规则从重复错误来，按能起作用的最高层级修

把每个贡献者当成只看得到打开文件、会抄最近例子、走能编译最短路的人。纠正一次不算规则，**同一类错误出现两次**才值得固化，然后从高到低找能起作用的最高层级：

1. **结构消除**：每个状态一个 owner，用 **Deep Modules** 与 **Information Hiding** 藏起内部让错误 import 直接失败，删掉会被照抄的旧范例。
2. **类型**：遵循 **Make Illegal States Unrepresentable** 与 **Parse, Don't Validate**，让非法状态根本写不出来。
3. **lint／CI**：报错必须指名位置、违反的约束、该改用哪个调用。
4. **测试**：修掉行为坏了还能过、内部一改就报错的测试。
5. **文字**：只留无法机器判定的判断类规则，放最后，因为跳过它不会有任何东西失败。

**每条新检查必须在真实的旧错误上失败过**，本地和 CI 跑同一命令；例外写在违规行上，带原因、到期日和人的批准。项目说明里保留极短对照表：规则 ↔ 执行者。**写了规则却没有任何机制执行，就是重复错误**，当场升到能执行的层级或删掉规则；错误已不可能再发生也删掉该规则。

## 单项质量规则落地步骤

若目标是为整个仓库建立或校准长期工程规范、模块边界与静态检查文件组织，直接执行 [references/project-setup.md](references/project-setup.md)；若只落实单项规则或响应重复错误，按以下 4 步：

1. **定位与取证**：读取相关 API、调用方与现有检查入口，指明具体失败模式；确认推荐替代能完成合法任务再禁止旧用法。
2. **选配方**：按命中问题读取 [质量规则配方](references/quality-recipes.md) 对应小节（六类：**注释与毒害性诊断守卫**、**依赖与模块边界**、**API 与状态设计**、**重复与维护归属**、**副作用与错误处理**、**工作区与产物管理**）。
3. **落机器检查**：判定稳定时读 [工具选择与检查示例](references/static-checks.md)。优先级：已有规则配置 → 已有工具扩展 → 小型项目检查脚本（归属见 [project-setup.md](references/project-setup.md#4-静态检查文件的正式归属)）。只扫描适用源码，不扩大忽略范围；用最小反例和合法例确认能拦错、不误伤，接入本地与 CI 同一入口。
4. **核对并收口**：运行检查并验证实际行为；规则接管实现细节后删掉重复操作说明，保留显式纪律与高代价决策点提醒。尚未自动执行的规则交付时标为“建议”。

## 会话后环境复盘（7 维清单）

长任务或返工结束后，可复盘并升级**项目环境**本身而非只修当前代码。核心原则是**实现 vs 审查的上下文压力不对称**：实现 Agent 满载探索与调试上下文，审查 Agent 只看 diff 压力最轻；因此机械错误前移为确定性检查，纯判断类规范交给 Review 阶段守，不把所有规则堆进常驻 `AGENTS.md`。按严重性检视 7 项：

1. **Navigation（导航指针）**：Agent 是否花大量时间找文件或撞上隐式依赖？补最短导航指针。
2. **Automated checks（自动检查）**：先查项目已有 `lint`/`check`/CI 脚本是否未接线或失效；完全没有护栏的项目本身就是高优先级缺口。
3. **Coding standards（规则分类）**：先分清机械违规（语法模式、禁调 API、导入边界→确定性检查）与纯判断项（风格一致、语义品味→留给 Review 规范）。
4. **Global AGENTS.md（指令瘦身）**：把可机器化或仅在审查期生效的条文移出常驻 `AGENTS.md`，降低每轮上下文税。
5. **Tool economy（工具经济性）**：排查高耗 token 的工具调用、冗余 CLI 或噪音输出。
6. **No-ops（空操作句）**：删除模型默认已遵守、实际不改变行为的指令句。
7. **Information access（信息可见性）**：补齐 Agent 缺的关键一手信息入口（如日志 tee、只读诊断命令）。

## 与相邻能力的边界（本 skill 不管日常工作流路由）

| 需求 | 走哪里 |
| --- | --- |
| 日常编码实现 | [`quick-do`](../quick-do/SKILL.md)／[`steady-do`](../steady-do/SKILL.md) |
| 开启重要工程／科研任务前搭本轮验证与评价尺子 | [`verification-setup`](../verification-setup/SKILL.md) |
| 每次改动后的增量去冗余与独立功能复核 | 由全局规则路由至 [`unslop-changes`](../unslop-changes/SKILL.md) 与 [`verification`](../verification/SKILL.md) |
| 阶段性仓库／模块架构优雅度只读审计（由人手动触发） | [`codebase-taste`](../codebase-taste/SKILL.md) |
| 授权范围内的存量整理、重构收口与记忆重组 | [`consolidator`](../consolidator/SKILL.md) |
| 研究执行、数值等价与科研代理信任校准 | `exp-*`（代理与实现等价校准见 `exp-calibration`） |

## 研究代码的边界

稳定的基础代码适合加依赖方向、API 和配置约束（如 `core/` 不反向依赖 `experiments/*`）。实验分支保留探索自由，“某种方法不允许尝试”不写成工程 lint。

## 来源与演化

- 演讲：[All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g)，Lauren Tan，AI Engineer CODE 2026；[原文与章节](https://ai.engineer/code/2026/talks/lauren-tan)。五层模型出自演讲；六类配方与项目建规流程为本套件工程化设计。
- 经验演化型：记录实际触发、误报／漏报和维护成本，通用修正回流本 skill，具体目录与业务规则留在项目里。
