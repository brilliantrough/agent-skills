---
name: prior-art
description: 先例调研与防手搓选型原语：在设计或实现非平凡新功能、新模块、新协议、架构方案或新 Skill／规范前，先真实联网检索成熟第三方库、框架、上游 Skill 或经典理论，输出带一手来源的 Adopt / Wrap / Build 裁决。Use when pitching a new feature/mechanism/framework, choosing a library, drafting a methodology skill, or saying 先调研有没有现成方案/防手搓/prior-art. 局部小修与既有模式内常规改动跳过。
---

# Prior Art：成熟方案优先与防手搓选型

**阻断顺从式重造轮子（Sycophantic Reinvention / NIH Syndrome）**：当用户提出非平凡的新功能、新机制、新架构或新规范设想（哪怕已附带具体自研草案），先核查工业界与开源界是否已有经过边界打磨的成熟解法，再裁决是 **Adopt（直接采用）**、**Wrap（薄封装接入）** 还是 **Build（最小自研）**。

局部单文件修补、既有模块常规演进或标准库几行能写完的小逻辑直接跳过本原语。

## 1. 问题规范化（Problem Canonicalization）

剥离用户草案里的自造词与具体实现细节，还原为计算机科学、软件工程或统计学中的标准问题类（例如：它本质是声明式 AST 匹配、依赖图边界校验、分层多源包解析、TOST 等效检验、浮层碰撞翻转，还是任务队列调度？）。若目标不变量本身含糊，先调 [`problem-framing`](../problem-framing/SKILL.md) 定界。

## 2. 一手权威源调研（Primary-Source Gate）

组合已安装的官方文档与联网检索工具，核查 **2–4 个主流成熟方案** 并追到一手来源（官方文档、GitHub 源码仓、RFC、论文或上游 `SKILL.md`）：

- **检索通道**：优先使用 **Context7 MCP**（`resolve-library-id` / `query-docs` 查最新官方 API）、Web MCP（`tavily_search` / `firecrawl_search` / `firecrawl_scrape`）及 `gh search repos/issues`。
- **工程评估五维**：维护活跃度与 **Bus Factor**、**传递依赖体积（Transitive Dependency Footprint）**、许可证兼容性、棘手边界覆盖度（Corner-Case Coverage），以及是否易于做 **Thin Adapter / Plugin** 薄封装（必要时参考 `deps.dev` / OpenSSF 健康信号）。
- **理论与规范评估**：提取公认术语（**Semantic Anchors**）、上游现成 Skill 及适用前提。

- [ ] 候选列表均附有真实检索核实的一手来源；若环境离线或检索受阻，显式声明“未完成外部先例检索，以下仅基于参数化知识”。

## 3. 输出有立场的裁决表（Opinionated Decision Memo）

给出明确推荐（不只甩平铺菜单），按总拥有成本（TCO）对比：

| 候选方案与一手来源 | 裁决路径 | 已覆盖的核心棘手边界 | 引入成本与局限 |
| --- | --- | --- | --- |
| `<成熟库/标准 A>`（来源） | **Adopt**（直接采用） | 原生解决的关键 corner cases | 体积、许可或版本约束 |
| `<成熟内核 B>`（来源） | **Wrap**（薄适配封装） | 复用成熟内核＋薄适配层贴合本仓接口 | 需维护的薄接缝（Seam） |
| 最小自研 | **Build**（仅举证后可选） | 零外部依赖、完全贴合私有契约 | 须自行承担的边界测试与长期维护税 |

**准许 Build 的硬门槛**：仅当成熟方案明显过重、许可证/平台冲突、上游停维，或核心逻辑本身在数十行以内且无隐藏复杂边界时才推荐自研，并写清放弃成熟方案的具体证据。

## 4. 拍板交接

用一句话给出首选推荐与交接落点：工程实现交 [`steady-do`](../steady-do/SKILL.md) 或 [`plan-brief`](../plan-brief/SKILL.md)，编写或重构 Skill 交 [`writing-skill`](../writing-skill/SKILL.md)。本原语止于选型裁决，不在调研阶段顺手开写业务代码。
