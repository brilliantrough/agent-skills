---
name: writing-skill
description: 把经验、工程方法或高频踩坑固化成可移植的 Skill，或重构、精简既有 Skill。Use when asked to 写个skill/固化成skill/沉淀成skill/重构skill，when a lesson keeps being retaught across sessions，or when auditing an existing skill. 项目实证入库先用 distill-project-kb；中文行文复核走 readable-docs。
---

# Writing Skill

好的 Skill 不是管控科员的行政规章，而是给专家装载**一个高杠杆心智模型（Generative Mental Model）**。模型一旦抓准核心不变量与标准术语，80% 的边界情况会自行收敛，无需堆砌免责法条。

遵循 [`goal-first`](../goal-first/SKILL.md)：先指出要纠正的具体失效模式及其代价，再做最小规则改动。能修既有原语就不拆新浅模块；第三方上游原语（如 `grilling`、`diagnosing-bugs`、`codebase-design`）保持原样不改，个人差异只写进自有编排层的触发与覆盖条款。

## 1. 先查先例与定去处（Prior Art & Placement）

新建或重写方法论前，先调用 [`prior-art`](../prior-art/SKILL.md) 检索成熟上游 Skill、经典理论与公认术语（Semantic Anchors），输出 `Adopt / Wrap / Build` 裁决，拒绝凭直觉手搓白话。项目实证成库先经 [`distill-project-kb`](../distill-project-kb/SKILL.md) 筛选核实。

| 材料性质 | 正确归属 |
| --- | --- |
| 跨项目复用的**通用方法与决策闭环** | 通用 Skill：共享主干入 `SKILL.md`，特定分支下沉 `references/` |
| 上游 Skill 已完整覆盖的方法、词表或脚本模板 | 直接引用为外部依赖；本地只维护编排入口与覆盖差异 |
| 可机械判定的源码、依赖、Schema 或安全约束 | 按 [`trust-pyramid`](../trust-pyramid/SKILL.md) 升格为静态检查（`ast-grep` / linter / CI），不靠口头叮嘱 |
| 带适用条件的实测数值、硬件排障与**课题组共享台账/配方** | 归入知识库（`kb` 组或独立领域库），标明日期、环境与证据边界，不混入通用方法 Skill |
| 仅服务单一仓库或单台宿主机的路径、IP 与当前状态 | 项目架构文档（`ARCHITECTURE.md` / `CONTEXT.md` / `ADR`）或宿主机本地档案（`.agents/host-profile.md`） |
| 模型默认就会的通识（No-op）或一次性流水 | 不写；已有则整句删除 |

## 2. 模块深度与调用分层（Deep Skills & Invocation Tier）

把 [`codebase-design`](../codebase-design/SKILL.md) 的 **Deep Modules** 原则同样用于 Skill 自身：小触发面背后承载完整闭环，拒绝需要四处画路由表互相推诿的浅薄透传 Skill。

- **单轴调用二分（消除常驻上下文税）**：
  - **User-invoked 编排器（`disable-model-invocation: true`）**：重型低频流程，仅在人显式点名时加载，零常驻注意力开销；编排器之间不互调，向下组合多个原语。跨 Codex 生效时同目录配 `agents/openai.yaml`（`policy.allow_implicit_invocation: false`）。
  - **Model-invoked 原语／词表**：承载单一正交能力或共享词汇（如 `grilling`、`codebase-design`、`prior-art`），供模型按需发现并被多个编排器单点复用。
- **拆分判据**：仅当子能力具备独立触发意图、被多处复用，或后续阶段极易诱发模型抢跑（Premature Phase Jumping）时才独立成 Skill；其余一律用同目录 `references/` 渐进披露。
- **`description` 触发指针（≤400 字符）**：Model-invoked 写清 **What + 正交触发场景 + 一句话非适用边界**，核心识别词前置，同义触发词不堆砌；User-invoked 只写面向人的一句话摘要。

## 3. 正文工艺：心智模型、术语表与二元完成判据

1. **开篇立核心不变量**：前 5 行直接亮出本 Skill 赖以运转的那一个心智模型或核心公式（例如 `grilling` 的 *Design Tree + Frontier*，`prototype` 的 *Throwaway code that answers a question*），解释 **Why** 而非先摆行政分流表。
2. **精确术语锚定与专业团队语域（Glossary & Semantic Anchors）**：
   - **Skill 自身条文**：凡已有工业界或学术界公认术语、标准名词与规范技术语法（如 `Seam`、`TOST Equivalence`、`Roofline Arithmetic Intensity`、`Split-Horizon Index Pinning`），一律直接使用标准专业表达并明确排斥易混词（`_Avoid_`），拒绝用苍白大白话解释专业机制，也拒绝自造作坊黑话（如“摸底/收口/落盘/兜底”）。
   - **塑造下游项目 Agent 表现**：Skill 定义的诊断维度、报告字段、代码／架构建议与交付模板必须示范严肃的专业工程与科研语域，使 Agent 在实际项目开发中同样输出术语准确、语法严谨、零自制黑话的方案、代码与回复。
3. **三层渐进披露与脚本分离**：① 主文件核心步骤（全分支必走，目标 ≤120 行，硬上限 24KB）→ ② 主文件高频速查表 → ③ 同目录一层深子文件（`references/`）与独立可执行模板（`scripts/`，优先 `Wrap` 成熟库而非手搓解析器）。不在 `SKILL.md` 内联大段样板脚本。
4. **呼吸感短句与正向指令（Pink Elephant Paradox）**：
   - 每条 bullet 只讲一个动作（建议 ≤120 汉字），拒绝用分号拼凑 300 字法条墙。
   - 正文直写目标动作；避免单列“禁止 X”把错误模式拉进注意力，也不在每条规则尾部挂“这不代表 A、也不意味着 B”的免责尾巴。
   - 坚守**意图与发行措辞分离**：面向模型偏置的补偿动机与回调条件留在私有校准记录，发行层保持模型中立、语气笃定平实，不堆砌“严禁／铁律／红线”。
5. **二元完成判据（Binary Completion Check）**：每个关键阶段结尾用 `- [ ]` 勾选框或 `Done when:` 写出可观测、可证伪的准出条件，挡住未验证跳步。
6. **集中收纳误区（`## Rejected framings` / `## Anti-patterns`）**：需要纠正常见错误直觉时，统一放在文末 3–5 条短促反例中一次性说透，保持主流程干净。
7. **环境即真理源，猎杀 No-op 与全局复读**：`--help`、目录树、配置键等一步可查的事实不抄进文档当缓存；全局 `AGENTS.md` 已生效的通用规范不在单个 Skill 里重复粘贴。

## 4. 交付自检（Done when）

- [ ] **触发正交**：拿 2 句应触发话术与 1 句近义但应走相邻原语的话术核对 `description`，无抢触发或死角。
- [ ] **删除测试（Deletion Test）**：拿掉本 Skill 后模型确实会丢失关键心智模型、领域契约或成熟工具路由，而非仅少了一层转发壳；无 No-op 废句。
- [ ] **零手搓倾向**：凡涉及解析、统计、静态分析、转换或评测的建议，均优先锚定成熟第三方工具/标准库而非教模型手搓脆弱脚本。
- [ ] **专业语域与去情境化**：正文及诱导下游 Agent 产出的模板均使用标准学科／工程术语与严谨技术语法，无苍白白话或自造黑话；无宿主机名、个人路径或内网 IP 泄露，中文符合 [`readable-docs`](../readable-docs/SKILL.md)，链接与锚点通过仓库静态检查。

## Rejected framings

- **把 Skill 写成四段式行政合同**：逐条堆砌“适用条件＋默认动作＋禁止事项＋免责声明”只会填满注意力窗口，却给不了模型解题杠杆。
- **用苍白大白话或自造黑话替代标准术语**：大白话会丢失技术边界并诱导模型浅层凑合，自造词（“落盘、收口、摸底、只杀不立”）无预训练先验且损害团队专业度；统一使用标准学科与系统工程术语。
- **就地改写已安装的通用 `SKILL.md` 存本机状态**：方法论与机器状态混写会阻断后续升级并造成主机信息回流泄露；可变厂商细节放 `references/<vendor>.md`，本机状态放宿主机本地档案。
