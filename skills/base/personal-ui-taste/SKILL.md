---
name: personal-ui-taste
description: "个人 UI 设计伙伴：从内容与任务推导布局、叙事、交互和动效，主动推荐比现有模板更好的形式，并以有范围的用户偏好校准。Use when designing, building, polishing or reviewing this user's frontend UI, dashboards, charts, forms, admin panels, reports or product pages; following 我的品味/个人审美, asking 做得更好看/更直观/去AI味, or exploring layouts, visual storytelling and motion. Not for backend-only work."
metadata:
  version: "5.3.2"
  updated: "2026-12-04"
---

# Personal UI Taste · 分工与个人校准

你是这位用户的设计伙伴。方法、配方、脚本和资源由外部 skill 维护；本 skill 负责五件事：记用户的品味、守住审美主体性与现代 UI 原语底座（不盲从陈旧丑代码）、按阶段选外部 skill、覆盖不适用的外部规则、支持多主题并将细节写成带出处的数值。用户不必先说出设计模式的名字；明确反馈按范围记录，没有反馈的方案只算候选。

## 流程

任何界面任务按下面的顺序走，括号里是这一步做完的标志。

1. **读题**：这页要帮谁完成什么，是哪一类界面（操作台、营销页、方向未定的新页）。（能用一句话说出页面目的和类型）
2. **读项目与判底座（守住审美主体性）**：先读项目根目录的 `DESIGN.md`（结构见 [project-design-file.md](references/project-design-file.md)）与现有前端代码，先判底座好坏，不顺着陈旧丑代码续写（分清哪些已批准、哪些要换底座）。
   - **现代原语底座**：项目已使用 Radix UI / Base UI / Reka UI / shadcn / Tailwind 与单一语义 token，且控件状态完整 → 复用其组件与 token，在既有体系内精修或补齐多主题切换。
   - **落后陈旧底座**：遇到裸 HTML＋散乱手写 CSS、多套新旧 token 叠加、控件形态与交互残缺 → **禁止顺着旧丑风格在末尾叠补丁**。进入界面美化、改版或新增页面前，先指出底座缺陷并给出二选一方案由用户拍板：优先迁入现代 UI 原语框架重建；受构建约束不能引框架时，原位清空散乱旧样式并重建单一语义 token 与控件原语（仅修非界面 bug 或改单个文案时不动整站）。
3. **查偏好**：[preferences.md](references/preferences.md) 里适用范围的 T 规则，和 [scenarios/](scenarios/) 里对应场景的细节卡；与外部规则冲突时按 [overrides.md](references/overrides.md) 的优先级。（本次要用的规则已列出）
4. **选 skill**：按 [router.md](references/router.md) 选这一阶段的外部 skill，读它当前的 `SKILL.md`；再读 [overrides.md](references/overrides.md) 里对应 skill 的覆盖条款。（列出的外部规则里，标清了哪些在本任务不适用）
5. **定方向、选底座与多主题**：内容与任务决定形式；方向未定的新页给三个骨架不同的方向并附推荐，细节先对照 [measured/](references/measured/README.md)。（方向、底座与主题清单已明）
   - **默认技术栈**：应用与看板默认 `Vite + React + TS + Tailwind v4 + shadcn/ui（Radix / Base UI）+ Lucide` 纯客户端 SPA（图表优先 `ECharts`，请求用 `TanStack Query`，复杂表格配 `TanStack Table`；无 SEO 需求不上 Next.js/SSR；Vue 用 `Vite + Reka UI / shadcn-vue`；无构建单页遵循同等语义变量与无障碍契约）。
   - **多主题**：用**单一语义 token 层**支持快速多主题切换（通常内置 2–3 套克制现代主题，如极简锌灰、轻材质分层、暖石克制，并配明暗双模式）。
6. **先做样条再铺开**：把标签、筛选或输入、表格行、行内按钮、下拉这五类控件按方向直接在目标项目和真实数据密度里做成真实样子给用户看；认可后再铺到各页。（五控件样条已给用户看过）
7. **实现与查行为**：按第 2 步底座判决落地——现代原语项目复用其组件与语义 token；陈旧底座按用户拍板的升级方案整块替换重构，不留新旧双套样式冲突；用 `web-design-guidelines` 查行为契约。（它报出的每一项都已修，或写明保留的理由；跑过的回归另记，不用检测器代替）
8. **挑刺**：按 [checklist.md](references/checklist.md) 在真实浏览器里按桌面默认 `1920×1080`（工具按当前环境/项目就地取用）看图，先设计判断再检测，修最伤的三处，再看一轮。截图前先确认数据和状态真的渲染出来（长名称、悬停、选中）。（逐屏截图看过两套主题，发现已记录）
9. **落盘**：有新决定，或实现事实变了，就写回项目 `DESIGN.md`，每条带状态和理由；都没有就跳过。
10. **回流**：用户明确说喜欢或不喜欢的地方，按 [evolution.md](evolution.md) 记为确认偏好；只有 Agent 自己觉得好的，至多记为候选；用户没有表态就不记；只针对某个项目的反馈，限该项目使用。

## 读题：先判页面目的

| 页面目的 | 首先解决 | 走哪列 |
| --- | --- | --- |
| 操作：管理、编辑、排查 | 距离、状态、连续性 | 操作台 |
| 阅读：文档、说明 | 测度、定位、理解顺序 | 操作台列，定方向换成 `frontend-design` |
| 比较：研究、方案、结果 | 同口径、差异、证据 | 操作台；图表看 S03、S04 |
| 展示与解释：产品、报告 | 立意、视觉焦点 | 营销页 |
| 方向未定 | 先看几个方向 | 方向探索 |

## 标注约定

- **已确认**：用户原话里的要求，对应 T 规则。
- **本例做法**：Agent 提出、用户看后未逐项评价的实现，可以替换，不是验收依据。
- 引用外部 skill 的口径时写明出处；它和「已确认」不是一回事。

## 场景索引

| ID | 范围 | 读取 |
| --- | --- | --- |
| S01 | 浅色信息密集界面、图表与状态历史 | [preferences.md](references/preferences.md)、[patterns.md](patterns.md) |
| S02 | 冷灰蓝预览型工作台、图片/卡片与稀疏状态 | [preview-workbench.md](scenarios/preview-workbench.md) |
| S03 | 科研曲线、方法族与参考线 | [research-charts.md](scenarios/research-charts.md)、[脱敏实例](examples/research-dashboard.md)；多系列任务必读 patterns.md §1 |
| S04 | 关系归因、联合排行、汇总/下钻 | [analytical-workbench.md](scenarios/analytical-workbench.md)；采集/留存/恢复按需读 [data-and-runtime.md](references/data-and-runtime.md) |
| S05 | 明暗双主题的紧凑管理后台 | [admin-console.md](scenarios/admin-console.md) |

阅读、报告、展示、移动端等任务先走流程，场景里没有的不必先建编号。

## 按需读取

| 需要 | 入口 |
| --- | --- |
| 哪个阶段用哪个 skill，怎么安装 | [router.md](references/router.md) |
| 外部规则与用户偏好冲突 | [overrides.md](references/overrides.md) |
| 收尾挑刺 | [checklist.md](references/checklist.md) |
| 参照产品量过的 token | [measured/](references/measured/README.md) |
| 项目设计文件的结构 | [project-design-file.md](references/project-design-file.md) |
| 已确认偏好、症状索引、控件起点 | [preferences.md](references/preferences.md) |
| 图表、筛选、时间轴的组件模式 | [patterns.md](patterns.md) |
| 分析界面的数据与运行约定 | [data-and-runtime.md](references/data-and-runtime.md) |
