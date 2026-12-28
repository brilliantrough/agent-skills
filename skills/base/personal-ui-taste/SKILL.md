---
name: personal-ui-taste
description: "个人 UI 设计系统与审美校准：基于现代无头原语栈（Vite + Tailwind v4 + shadcn/Base UI + ECharts）与同源开源 Block 起步，执行 @axe-core/playwright 断言与 1920×1080 实图双层把关。Use when designing, building, polishing, or reviewing frontend UI, dashboards, charts, forms, or admin panels."
metadata:
  version: "5.7.0"
  updated: "2026-12-27"
---

# Personal UI Taste · 设计系统路由与审美校准

成熟组件方法与动效规范交由外部上游 Skill 维护；本 Skill 承担五项核心职责：**沉淀用户确认的审美偏好、守护设计系统完整性（拒绝在遗留散乱 CSS 上叠补丁）、按阶段路由上游设计原语、维护十一类同源开源 Block 目录、以及执行桌面 `1920×1080` 自动化断言＋实图双层验收**。

局部细节微调（如仅调整某处数字字体或单个按钮间距）直接读取受影响组件原位修改并校验邻近布局零回归，不顺手重做底座或强加多主题面板。

## 新建与改版十步闭环

1. **任务意图与原型判别（Intent & Archetype Classification）**：用一句话钉清页面服务谁、解决什么高频操作或分析问题，按下方路由表归入对应工作流列。
2. **底座健康度裁决（Design System Integrity Gate）**：读取项目根 `DESIGN.md`（结构见 [project-design-file.md](references/project-design-file.md)）与前端源码：
   - **现代原语底座**（已具备 Radix UI / Base UI / Reka UI / shadcn / Tailwind 与单一语义 Token 层，四态完整）→ 直接复用既有原语与 Token 演进；
   - **遗留非结构化样式堆叠（Legacy Ad-hoc CSS Accretion）**（裸 HTML＋散乱冲突 CSS、控件交互态残缺）→ **拒绝顺着旧破损样式继续贴补丁**，动工前向用户给出二选一重建提案：优先迁入现代 UI 原语栈重构，或受构建约束时清空冲突旧样式、重建单一语义 Token 与基础控件层。
3. **加载范围偏好**：按页面形态读取 [preferences.md](references/preferences.md) 适用 T 规则与 [scenarios/](scenarios/) 场景卡，冲突优先级遵循 [overrides.md](references/overrides.md)。
4. **阶段路由外部原语**：按 [router.md](references/router.md) 加载当前阶段对应的外部 Skill，并套用 [overrides.md](references/overrides.md) 覆盖条款。
5. **选定现代栈、同源 Block 与语义色板**：方向未定时用 [`prototype`](../prototype/SKILL.md)（`UI.md` `?variant=` 切换条）或 `huashu-design` 给 3 套结构迥异的方案（量化尺寸参照 [measured/](references/measured/README.md)）：
   - **默认纯客户端 SPA 栈**：`Vite + React + TS + Tailwind v4 + shadcn/ui（Base UI / Radix）+ Lucide`（复杂图表用 `ECharts`，异步状态用 `TanStack Query`，数据网格用 `TanStack Table`；无 SEO/SSR 诉求不上 Next.js/Nuxt；Vue 用 `Vite + Reka UI / shadcn-vue`）。
   - **同源开源 Block 起步**：查 [templates.md](references/templates.md) 十一类桌面直查表；初始化优先 **`base-mira`**（高密度桌面工具）或 **`base-nova`**，默认走 **L1（`npx shadcn@latest add` / `@coss` / `blocks.so` 按需拉块）**，复杂多页才走 **L2（MIT 同栈 Starter 首轮删净演示页）**。
   - **单一语义 Token 多主题**：采用开源模板 / `TweakCN` 柔和淡彩单强调色主题（淡蓝、暖橘、柔和玫瑰，并列 1 套极简黑白，均配明暗双模式）；亮色守住**纯白零冷偏底盘 + 柔炭黑（`#18181b`，避纯黑 `#000`）+ 高明度柔和彩色图表/灯带 + 浅底状态文字 `≥4.5:1` 对比度**；多页工作台标配轻量外观切换面板（主题、明暗、侧栏 `Inset`/`Floating` 与折叠、内容宽度）。
6. **核心组件样板卡先行（Component Swatch / Sticker Sheet）**：先在真实项目与真实数据密度下摆出**标签、筛选/输入、表格行、行内操作按钮、下拉选择器**五类核心控件样板给用户过目，确认质感后再铺开全页。
7. **实现与静态/无障碍快检**：浮层碰撞统一走 `@floating-ui/react` 或 ECharts 原生 `confine`/`enterable`（见 [patterns.md](patterns.md)）；先跑 `web-design-guidelines` 与 Token 静态检查，新建/大改再跑 **`@axe-core/playwright`** 与布局断言（[checklist.md](references/checklist.md)），同类缺陷犯第二次按 [`trust-pyramid`](../trust-pyramid/SKILL.md) 升格静态规则。
8. **设计走查与视觉质量审计（Design Critique & Visual QA）**：保证自动化断言全绿后，以桌面工位 **`1920×1080`** 原尺寸实图逐屏走查明暗双主题与桌面窄窗分屏（**自动化断言全绿不代替人眼视觉审美通过**；非移动项目不做手机专项），标准档交 [`verification`](../verification/SKILL.md) 独立复核。
9. **更新设计档案**：设计决策或 Token 变化原位写回项目 `DESIGN.md`。
10. **偏好沉淀**：仅将用户明确表态认可/否决的反馈按 [evolution.md](evolution.md) 记为确认规则（Agent 自选方案至多记为候选）。

## 界面原型路由

| 页面核心任务 | 首要设计矛盾 | 路由分支（详见 [router.md](references/router.md)） |
| --- | --- | --- |
| **高频操作与管理**（控制台、设置、数据网格） | 操作距离、四态反馈、状态连续性 | 操作台列 |
| **长文阅读与手册**（技术文档、规范报告） | 行宽测度、目录定位、扫读层级 | `VitePress` / `Fumadocs` 或操作台列（定方向换 `frontend-design`） |
| **定量对照与归因**（科研曲线、多维下钻） | 同口径比例尺、系列聚焦、证据密度 | 操作台外壳 + S03 / S04 画布 |
| **品牌展示与叙事**（官网、产品落地页） | 视觉辨识度、第一眼记忆点 | 营销页列 |
| **方向尚未收敛** | 结构变体横向权衡 | 方向探索列（[`prototype`](../prototype/SKILL.md) `?variant=`） |

## 场景与参考索引

- **S01 浅色高密度图表与状态时间轴**：[preferences.md](references/preferences.md)、[patterns.md](patterns.md)
- **S02 冷灰蓝预览型工作台**：[preview-workbench.md](scenarios/preview-workbench.md)
- **S03 科研多方法族曲线与水位参考线**：[research-charts.md](scenarios/research-charts.md)、[脱敏实例](examples/research-dashboard.md)
- **S04 多维联合排行与折叠下钻工作台**：[analytical-workbench.md](scenarios/analytical-workbench.md)
- **S05 明暗双主题紧凑管理后台**：[admin-console.md](scenarios/admin-console.md)
- **参考手册**：[router.md](references/router.md)（外部 Skill 分工）· [templates.md](references/templates.md)（十一类开源 Block 选型）· [overrides.md](references/overrides.md)（外部规则覆盖）· [checklist.md](references/checklist.md)（35 项走查与盲测）· [project-design-file.md](references/project-design-file.md)（`DESIGN.md` 结构）· [measured/](references/measured/README.md)（实测 Token）
