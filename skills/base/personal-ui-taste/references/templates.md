# 同源模板与 CLI Block 直查目录

本文件只做纯指针选型，不囤积第三方模板源码。十一类高频场景各给出“1 个默认首选 + 1–2 个备选”，降低选型心智负担；技术栈遵循 [preferences.md](preferences.md)（T25），阶段分工见 [router.md](router.md)。

## 1. 定位与 T3 Code 同款起步配方

- **现代原语（T25）**：负责组件语义、可访问性与状态完整度（`Vite + React + TS + Tailwind v4 + shadcn/ui`）。
- **同源模板 / Block**：负责 App Shell、侧栏、顶栏、`⌘K` 命令搜索、筛选工具栏与表单比例，避免从零手搓页面骨架。
- **本 skill**：负责核心业务画布（如 S03/S04）、紧凑后台细节（T20–T24）、外观面板（T26）与桌面 `1920×1080` 实图视觉质量审计（[checklist.md](checklist.md)）。
- **桌面工具 / 后台初始化配方（对齐 T3 Code 质感）**：新建 Vite + React 项目运行 `npx shadcn create` 时，优先选 **`base-mira`**（最紧凑、专为高密度桌面专业工具设计，底层 `@base-ui/react`，`rsc: false`）或 **`base-nova`**（紧凑 SaaS），替代偏宽松的经典默认；精密表单、输入框组、菜单与组合块优先从 **`@coss`（`coss.com/ui`、`github.com/cosscom/ui`）** 与 **`blocks.so`（`github.com/ephraimduncan/blocks`，MIT）** 拉取，主题色板直接从 **`TweakCN`（`tweakcn.com`）** 选用柔和淡彩或极简黑白。

## 2. 三档取用策略（L1 优先）

| 档位 | 适用情形 | 做法 |
| --- | --- | --- |
| **L1 · CLI 按需拉块（默认首选）** | 1–3 页看板、常规管理台、登录/设置页，或已有 Vite 项目改造 | 用 `npx shadcn@latest add` 拉取官方块（`dashboard-01`、`sidebar-07`、`sidebar-08`、`login-01..05`、`signup-01..05`）及下表精品 Registry；代码直入项目，零死代码 |
| **L2 · 同栈开源 Starter 裁剪** | 从零新建复杂多页后台或工作台，需完整路由与多模块骨架 | 按下表场景选 1 个 MIT 同栈 Starter 起步，**首轮必须删光无关演示页与假数据** |
| **L3 · 跨栈与付费参照** | 获取版式结构、主题预设或布局切换思路 | Studio Admin、Kiranism、Tremor、Zenith **只借设计与交互模式**，不因借版式切换 Next.js 运行时 |

## 3. 十一类高频桌面场景直查表

用户主要在办公室桌面工位（`1920×1080` 等效视口）使用，非移动端专属项目优先保证桌面信息密度、操作距离与分屏不溢出，不做手机端专项交互定制。

| 场景 | 默认首选（直接用） | 备选与 L3 参照 | 与本 skill 的边界 |
| --- | --- | --- | --- |
| **1. 通用管理后台 / 任务与运维看板**（React + Vite，S01 / [S05](../scenarios/admin-console.md)） | L1：`base-mira` + 官方 `dashboard-01` / `sidebar-08` + `@coss` / `blocks.so`；复杂多页 L2 用 **`satnaing/shadcn-admin`**（MIT，Vite + React 19 + Tailwind v4 + TanStack Router/Table/Query，含 `/tasks`、`⌘K`、Settings） | 备选 L2：**`shadcndashboard/shadcndashboard`**（MIT，Vite + **Base UI** + TipTap，适合工单/笔记/内容后台）；**`shadcnstore/shadcn-dashboard-landing-template`**（MIT，独立 Vite 版含 30+ 页 + 同风格官网，适合“官网＋后台一体”）。L3 参照：`arhamkhnz/next-shadcn-admin-dashboard`（Studio Admin，MIT，借 TweakCN 主题与侧栏/宽度面板）、Zenith Dashboard（借明亮柔和的纯白零冷偏底盘与高明度彩图配方） | 模板出 App Shell、侧栏、顶栏、DataTable 工具栏与外观面板；行内按钮、小框圆角、下拉定位与色阶按 T20–T24 |
| **2. Vue 3 管理后台**（对齐 T25 Vue 分支） | **`Whbbit1999/shadcn-vue-admin`**（MIT，Vite + Vue 3 + `shadcn-vue` / Reka UI + TanStack Vue Table/Query，轻量同源） | 备选：**`vbenjs/vue-vben-admin`**（MIT，大型企业级 Vue 3 + Vite + Shadcn/Reka UI Monorepo） | 同样配单语义 token 多主题与布局切换 |
| **3. 科研指标与分析排查工作台**（[S03](../scenarios/research-charts.md) / [S04](../scenarios/analytical-workbench.md)） | **仅外壳**复用场景 1 L1/L2 的 Sidebar + Inset + 顶部切换栏 + 外观面板 | — | **主体画布禁套 SaaS 模板 KPI 卡与 Recharts 柱状图**；曲线按 S03（`ECharts` 折线 + 常驻水位线 + 右侧纵向图例），排查按 S04（联合排行/折叠下钻） |
| **4. 日志 / 监控 / 高级数据表与状态页** | **`openstatusHQ/data-table-filters`**（MIT，shadcn registry，专攻日志/监控多维分面筛选与无限滚动）+ OpenStatus 状态/在线率区块 | 备选：**`sadmann7/tablecn`**（MIT，Linear/Airtable 风格命令式筛选数据网格）或 **`@diceui`**（高可访问性复合筛选与 Combobox）。L3 参照：**`tremorlabs/template-dashboard`**（MIT，借 KPI 对比与监控排版，不搬 Next.js/Recharts） | S01/S03 复杂图表仍用 `ECharts`；表格容器局部横滚 |
| **5. 拖拽看板（Kanban）/ 甘特图 / 任务管理** | **`@kibo`（`kibo-ui.com`）**（纯 shadcn 生态，内置 Kanban、Gantt、树形与时间轴组件） | L3 参照：**`Kiranism/next-shadcn-dashboard-starter`**（MIT，借拖拽 Kanban 与多步表单结构） | 无六点阵拖动柄（T22），保留键盘操作可达 |
| **6. AI 对话 / Agent 工作台** | 轻量首选：**`ibelick/prompt-kit`**（MIT，shadcn 复制即用，含 Prompt 输入框、流式消息、Reasoning 思考折叠块与工具输出卡，极配 Vite SPA） | 完整应用备选：**`assistant-ui`**（兼容 Vite/React，含线程历史、分支、工具审批流与附件） | 外壳共享同套 Inset Sidebar 与语义 token，避免手搓流式滚动锚定 |
| **7. 登录 / 注册 / 设置 / 引导表单** | L1：`npx shadcn@latest add login-01..05`、`signup-01..05`；表单微控件用 `@coss` | 设置页结构用 `shadcn-admin` 左侧分节 + 右侧表单骨架 | 不从零手搓认证卡与设置排版；直接消费当前项目语义 token |
| **8. 产品展示页 / 开源项目官网** | **`Tailark`**（`tailark.com`，Tailwind + shadcn 开源营销区块：Hero / Bento / Feature / Pricing / Footer） | 备选：**`Launch UI`**（免费开源层）；局部动效克制点缀用 `Magic UI` 或 `@spell`（`spell.sh`） | 配合 `frontend-design` / `design-taste-frontend`（`full`）与 T28 定调，禁止紫蓝发光模板味 |
| **9. 文档站 / 知识手册**（阅读类） | **`VitePress`**（静态文档最轻量，中文检索与排版开箱即用） | 备选：**`Fumadocs`**（React/shadcn 同源审美）；单页技术报告走 `frontend-design` | 不手写文档侧栏与目录树 |
| **10. 节点流 / 工作流 / Agent 编排画布** | **`React Flow UI`**（`xyflow`，`ui.reactflow.dev`，MIT，官方 shadcn CLI registry `npx shadcn@latest add` 直接拉节点、连线与画布控件） | — | 节点与画布消费项目统一语义 token，不手搓拓扑连线与缩放平移 |
| **11. 类 Notion 富文本 / 知识编辑工作台** | 深度定制 / 批注 / AI 编辑首选：**`Plate`**（`udecode/plate`，MIT，原生 shadcn CLI `@plate/*`） | 开箱块拖拽备选：**`BlockNote`**（TipTap 块级编辑器，兼容 shadcn/Tailwind 主题）或 **`Novel`**（`steven-tey/novel`，轻量 AI 写作） | 纯 Markdown 只读展示直接渲染，不必引入重型富文本编辑器 |

## 4. 多页后台标配外观面板（对应 T26）

多页仪表盘、管理后台与工作台默认在顶栏或侧栏底部提供轻量外观开关（状态持久化到 `localStorage`），包含四项控制：

1. **多主题预设**：直接采用现代开源模板 / TweakCN 成熟色板，以**干净中性基底 + 柔和淡彩单强调色主题为主**（如淡蓝/Ocean、淡橙/Ember、淡红/Rose），并列 1 套极简黑白可选（不再以早期“锌灰”作默认）。亮色模式默认守住“明亮柔和”基线（纯白零冷偏底盘 + 柔炭黑避开纯黑 `#000`），图表（堆叠柱/折线）、uptime 灯带与高亮块用高明度柔和彩色，浅底状态文字与图标取更深一阶墨色保 ≥4.5:1，不沿用 Studio Admin 默认灰黑图表。
2. **明暗双模式**：基于单一语义 token 切换。
3. **侧栏形态**：折叠切换，以及 `Inset` / `Floating` 风格切换。
4. **内容宽度**：居中限宽与全宽铺满切换，适配 `1920×1080` 工位宽屏表格与窄窗分屏。

无侧栏的独立登录页、单页工具或静态报告按需保留主题预设与明暗开关，不硬塞侧栏或宽度控件。

## 5. 裁剪与去模板味边界（必查）

- **L2 首轮瘦身**：基于 `shadcn-admin`、`shadcndashboard` 等 Starter 起步时，第一轮必须删光无关演示页、假 KPI 卡、占位菜单、模拟数据和多余依赖，不留死代码。
- **图表统一口径**：S01/S03 复杂交互与多系列科研曲线一律换为 `ECharts`，不得保留模板自带 Recharts 替代。
- **明确排除老旧实现栈**：AdminLTE、Gentelella、Adminator 等 Bootstrap / jQuery 时代模板只可看布局灵感，**禁止引入现代实现栈**；也不得为了套 Studio Admin、Kiranism、Tremor 等 Next.js 模板而在无 SSR/SEO 需求时破坏 T25 的 Vite SPA 默认。
- **收尾核验**：交付前必须在桌面 `1920×1080` 下通过 [checklist.md](checklist.md) 的领域特异性检验与去品牌盲测，检查中文长名称、真实数据密度与窄窗分屏无横向溢出。
