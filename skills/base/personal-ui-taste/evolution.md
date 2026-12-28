# 演化协议与反馈记录

本 skill 是持续演化的个人 UI 偏好库：在前端设计与改版合作中遇到用户明确的审美认可或否决时，原位维护有效规则文件，并在本文件记录演化依据。

## 更新规则

1. **先读再改**：读取实际加载路径下的最新 `SKILL.md`、本文件与对应场景卡，保留其他场景有效规则，不拿旧副本整文件覆盖。
2. **证据分级**：
   - **Confirmed**：用户明确表态喜欢／不喜欢／以后照此执行（明确否决本身即有效证据）。认可仅覆盖已展示的主题、设备与业务场景，不自动外推。
   - **Candidate**：Agent 自选方案、编译/截图正常但用户尚未明确表态，不得写为默认硬规则。
   - **Scoped**：单项目或单品牌特例，不推翻全局偏好。
3. **提炼而非转录**：记录“偏好 + 适用范围 + 体验痛点 + 用户认可/否决证据 + 落地方式”，不粘贴长篇聊天流水或零散 CSS 数值。
4. **单一维护源**：十步主流程 → `SKILL.md`；有效 T01–T29 规则与控件起点 → [preferences.md](references/preferences.md)；通用交互组件模式 → [patterns.md](patterns.md)；独立垂直场景 → `scenarios/<scene>.md`；演化决策与跨机合并依据 → 本文件。
5. **增删改查而非无限追加**：最新明确反馈在其适用范围内优先；已淘汰的旧写法（如早期裸 HTML 皮肤库与“锌灰”默认色）从有效规则移除并标明替代项，保持主规则库精悍。
6. **版本与校验**：行为或品味批次更新递增 minor，措辞澄清递增 patch；修改后校验 frontmatter、相对链接与锚点可达，路径只读时输出精确补丁并明示尚未持久化。

## 按场景增删改查

| 操作 | 维护动作 |
| --- | --- |
| **查询** | 先按场景索引（S01–S05）与规则号（T01–T29）定位现行 [preferences.md](references/preferences.md)，必要时再查下方演化记录 |
| **新增** | 在已有场景补细节或经用户确认后新增 `Sxx` / `Txx`（ID 一经分配不复用于无关内容），不预先建空模板文件 |
| **修改 / 合并** | 原位改写目标规则并同步引用；同一规则在明暗或设备间出现稳定差异时显式标注适用子范围 |
| **删除** | 从有效规则与索引中移除失效项，仅在本文件留一句淘汰原因，不保留废弃全文 |

## 内容脱敏与跨机迁移

- 仅保存纯前端 UI 设计与交互经验（使用通用组件名，不含具体项目名、服务器路径或后端运维备忘；早期曾暂存的 `data-and-runtime.md` 已于 v5.7 剥离）。
- 跨机器复制整个 `personal-ui-taste` 目录即可迁移个人偏好；两端并行更新后按稳定 ID（`Txx`/`Sxx`）与反馈日期合并，外部上游设计 Skill 由套件安装器独立管理。

## 反馈记录模板

```markdown
### YYYY-MM-DD · 简短主题 · vX.Y.Z
- 状态：Confirmed / Candidate / Scoped / Superseded
- 规则与场景：Txx / Sxx（修改的现行文件链接）
- 证据与原因：用户明确反馈摘要；旧行为痛点 → 新成熟方案
```

---

## v5 现代框架与设计系统阶段记录（现行体系）

> 冲突时始终以现行 [preferences.md](references/preferences.md)、[overrides.md](references/overrides.md)、[templates.md](references/templates.md) 与 [router.md](references/router.md) 为准。

### 2026-12-27 · 接入成熟无头交互原语、`@axe-core/playwright` 与边界纯化 · v5.7.0
- 状态：Confirmed
- 规则与场景：[SKILL.md](SKILL.md)、[patterns.md](patterns.md)、[checklist.md](references/checklist.md)、[preferences.md](references/preferences.md)
- 证据与原因：按防手搓与专业术语标准重构——浮层碰撞与悬停桥接统一采用 `@floating-ui/react`（`flip`/`shift`/`size`/`safePolygon`）或 ECharts `confine`/`enterable`（淘汰手写坐标与 `setTimeout` 离开延时）；24 小时时间输入优先采用 React Aria / Base UI 无头 `TimeField`（见 [patterns.md](patterns.md#7-每日时间点采用无头-24-小时制-timefield-原语)）；自动化检验接入 `@axe-core/playwright`；“五控件样条”规范为 **Component Swatch / Sticker Sheet**；剥离越界的后端备忘 `references/data-and-runtime.md`。

### 2026-12-05 · 联动 `trust-pyramid` 与 `verification` 双层检验矩阵 · v5.6.0
- 状态：Confirmed
- 规则与场景：[checklist.md](references/checklist.md)、[SKILL.md](SKILL.md)、[router.md](references/router.md)
- 证据与原因：确立“Playwright 自动硬断言先清零对比度/纯黑/按钮轮廓/横向溢出/主题切换客观违约，桌面 `1920×1080` 原尺寸实图再审视觉观感”；同类缺陷复发按 `trust-pyramid` 升格静态检查，标准档交 `verification` 独立复核。

### 2026-12-05 · “明亮柔和”亮色底盘与十一类同源开源 Block 直查目录 · v5.5.0–v5.5.2
- 状态：Confirmed
- 规则与场景：T19、T25、T26；[templates.md](references/templates.md)、[preferences.md](references/preferences.md)
- 证据与原因：对比实测 `pingdotgg/t3code`（`base-mira` + `@coss`）、Zenith Dashboard 与 Studio Admin 源码变量后，锁定十一类桌面场景「1 默认首选 + 1–2 备选」同源 Block 目录（增补 `React Flow UI` 画布与 `Plate`/`BlockNote` 块级富文本）；亮色确立纯白零冷偏底盘 + 柔炭黑 `#18181b`（避纯黑 `#000`）+ 高明度柔和彩色图表/灯带 + 浅底状态文字 `≥4.5:1` 墨色（不沿用 Studio Admin 全灰黑图表）。

### 2026-12-05 · L1→L2 模板分层起步、淘汰“锌灰”默认与多页外观面板标配 · v5.4.0–v5.4.1
- 状态：Confirmed
- 规则与场景：T19、T21、T25、T26、T29；[templates.md](references/templates.md)、[S05](scenarios/admin-console.md)
- 证据与原因：默认走 L1（`npx shadcn@latest add` 按需拉块），复杂多页走 L2（MIT 同栈 Starter 首轮删净演示页）；淘汰早期裸 HTML 阶段权宜选出的“锌灰”默认口径，改用现代开源模板 / `TweakCN` 柔和淡彩单强调色预设（淡蓝、暖橘、柔和玫瑰）并列极简黑白；多页工作台标配外观切换面板，并以工位桌面 `1920×1080` 为主验收视口。

### 2026-12-04 · 默认 Vite 纯客户端 SPA 栈、现代原语底座闸门与 `0.7×` 动效 · v5.3.0–v5.3.2
- 状态：Confirmed（海报色系 T28 为 Candidate）
- 规则与场景：T16、T25–T29；[SKILL.md](SKILL.md)、[overrides.md](references/overrides.md)
- 证据与原因：锁定 `Vite + React + TS + Tailwind v4 + shadcn/ui + ECharts + TanStack Query` 为看板与应用默认栈（无 SEO/SSR 需求不上 Next.js）；设立陈旧裸 HTML＋散乱 CSS 主动重建闸门；主按钮允许纯炭黑/品牌蓝扁平与轻高光并存；动效节奏收敛至约 `0.7×`（高频弹层瞬开）。

### 2026-12-03 · 外部设计原语分层、移除本地旧皮肤库与十步流程定型 · v5.0.0–v5.2.0
- 状态：Confirmed（v5.1 锌灰仅属单次管理台历史记录，已于 v5.4.1 淘汰）
- 规则与场景：[router.md](references/router.md)、[overrides.md](references/overrides.md)、[checklist.md](references/checklist.md)、[project-design-file.md](references/project-design-file.md)、[measured/t3-code.md](references/measured/t3-code.md)
- 证据与原因：确立“通用设计方法交由上游外部 Skill（`core` 6 个默认 / `full` 额外 4 个 / `skip`），本 Skill 专注审美校准、分工路由与覆盖条款”；删除早期自造的 `themes/`、`assets/ui-lab/` 与五份手工方法文档，实测对比度必须按真实合成底色计算。

---

## 早期探索基线归档（v1.0–v4.2，2026-09 ～ 2026-12，有效规则均已合入 T01–T24 与 S01–S05）

| 版本区间 | 沉淀至今仍有效的核心规则（详见对应现行文件） | 已被 v5 体系取代的旧做法 |
| --- | --- | --- |
| **v1.0–v1.2**（2026-09-13） | **T01–T10 & [S02](scenarios/preview-workbench.md)**：拒绝普通控件呈“代码块感”（等宽字+厚灰框）；图表点击高亮联动（T05）、最右贴边浮层自然宽度翻转防折行（T06）、就近同步筛选（T07）、细长红黄绿状态时间轴（T08）、24 小时制分钟默认 `00` 且防空草稿误存午夜（T10，现用无头 `TimeField`） | 手拼双 `<select>` 作首选时间控件 |
| **v1.3–v1.12**（2026-09-15～20） | **T11 & [patterns.md](patterns.md) & [S03](scenarios/research-charts.md)**：图表重名系列追加唯一后缀防图例开关串线；多方法族曲线设族筛选分段开关；标量基线（如预训练锚点）画横贯全图静态虚线 `markLine` 而非孤立点；多 run 趋势用折线不用柱状图；不同数据集同页多图切换可见性；满宽折线图的图例面板置右纵向互补 | 图下固定大详情框；裸项目名混入示例 |
| **v1.13–v1.14**（2026-09-22～27） | **T12 & [S04](scenarios/analytical-workbench.md)**：排查工作台采用关系驱动的联合排行，同时支持维度合并与分层折叠，摘要与明细共享过滤上下文 | 随前端 Skill 附带后端轮询备忘 `data-and-runtime.md`（v5.7 已剥离） |
| **v1.15–v3.1**（2026-10-04～08） | **T13–T15**：反感多色渐变大背景、刺眼高亮与无边界纯阴影按钮；同组导航整行等宽且常态隐去按钮描边（T14）；明确局部小改直接动刀、从零新建才给 3 套方案选择（T15） | 本地维护静态 HTML 皮肤库 `themes/`、`assets/ui-lab/` 与 `3/3/6` 拨盘 |
| **v4.0–v4.2**（2026-10-26～12-03） | **T16–T24 & [S05](scenarios/admin-console.md)**：参考 T3 Code / Orca / New API 控件质感；紧凑管理台用 Inter（界面）+ Geist Sans `tabular-nums`（数据）、圆润胶囊小标签、有边框行内操作按钮且「删除」收进「更多」末位、单行多列表格与定高内部滚动搜索下拉 | 废弃的 `redesign-existing-projects` 安装项与早期单一材质配方 |
