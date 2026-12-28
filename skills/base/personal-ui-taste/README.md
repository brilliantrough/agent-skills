# personal-ui-taste

可迁移、持续演化的 UI 设计分工与个人偏好库：方法交给外部 skill，本 skill 决定每个阶段用谁、覆盖它不适用的规则，并用有范围的个人反馈校准。

v5.7（2026-12-27）：全面锚定成熟无头交互与自动化校验原语——接入 `@axe-core/playwright` 对比度与无障碍硬断言、`@floating-ui/react`（`flip`/`shift`/`size`/`safePolygon`）碰撞浮层与 React Aria / Base UI 无头 24h `TimeField`，将“五控件样条”规范为标准 **Component Swatch / Sticker Sheet**，并剥离越界的后端运行备忘 `data-and-runtime.md`。

v5.6（2026-12-05）：联动 `trust-pyramid` 与 `verification`——建立“Playwright 硬断言先清客观违约，`1920×1080` 原图再审观感”的双层检验矩阵（按范围分层、不造重型框架，错两次升格、标准档独立复核）。

v5.5（2026-12-05）：扩充 `references/templates.md` 为桌面场景开源框架模板与精品 Registry 直查目录（含 T3 Code 同款 `base-mira` + `@coss` 初始化配方，`blocks.so`、`@kibo`、`@diceui`、`openstatusHQ/data-table-filters`、`prompt-kit`、`shadcndashboard`、`shadcnstore`、`shadcn-vue-admin` 等），每类明确“1 默认首选 + 1–2 备选”以降低选型心智负担。v5.5.1 增补节点工作流画布（`React Flow UI`）与类 Notion 富文本编辑（`Plate` / `BlockNote` / `Novel`），共覆盖十一类桌面场景。v5.5.2 确立“明亮柔和”亮色配方（纯白零冷偏底盘 + 柔炭黑避纯黑，图表/灯带/高亮用高明度柔和彩色、浅底状态文字保 ≥4.5:1、禁灰黑图表）。

v5.4（2026-12-05）：新增 `references/templates.md`，确立 L1（`npx shadcn@latest add` 按需拉块优先）→ L2（复杂多页 `satnaing/shadcn-admin` 同栈裁剪起步）→ L3（Studio Admin / Zenith 只取模式与参照，禁入 Bootstrap/jQuery 老模板）三档同源模板策略与六类场景映射；多页后台标配 T26 外观面板（主题预设、明暗、侧栏 `Inset`/`Floating` 与折叠、内容宽度）；T29 明确桌面工位 `1920×1080` 为绝对主视角（非移动项目不做手机专项与移动端逐屏截图）。v5.4.1 补充校准：消除“无彩色”误解、淘汰早期“锌灰”默认口径，多主题预设改以现代开源模板/TweakCN 柔和淡彩单强调色为主（淡蓝、淡橙/暖橘、淡红/玫瑰）并列极简黑白。

v5.3（2026-12-04）：确立现代 UI 原语底座优先与单一语义 token 多主题切换（极简锌灰 / 轻材质 / 暖石）；设立陈旧裸 HTML 主动升级闸门与审美主体性覆盖条款；更新 T16（允许纯炭黑/纯蓝扁平主按钮）与 `0.7×` 动效节奏，清理老灰蒙蒙 `#f7f8fa` 兜底色值；v5.3.1 补充 `1920×1080` 桌面默认验收视口与按需就地轻量浏览器取用；v5.3.2 明确默认 `Vite + React + TS + shadcn/ui + ECharts + TanStack Query` 纯客户端 SPA 栈（无 SEO 需求不上 Next.js/SSR）。

v5.2（2026-12-03）：删除旧 `themes/` 与 `assets/ui-lab/` 模板资产（反感清单并入 `preferences.md`），外部设计依赖拆分为 `core`（6 个默认）+ `full`（+4 个扩展）+ `skip`；`SKILL.md` 为十步流程，配套 `router.md`、`overrides.md`、`checklist.md`、`project-design-file.md` 与 S05「紧凑管理后台」。

## 安装与调用

入口是：

```text
~/.agents/skills/personal-ui-taste/SKILL.md
```

OpenCode 支持扫描该全局目录（外部 skill 扫描需开启）。新建 skill 后退出并重启 OpenCode 以重新发现。其他 agent 按其 skill 目录约定安装，或明确让它读取 `SKILL.md`。

可直接对 agent 说：

> 使用 personal-ui-taste，按照我的个人品味优化这个项目的前端，并用浏览器检查主要交互。

或在项目现有 `AGENTS.md` 中加入：

> 涉及前端设计、表单、图表或管理面板时，先加载 personal-ui-taste；按其演化协议记录明确确认的新偏好。

后续训练：

> 这次的移动端设计我认可，把这个场景的新偏好补充进 personal-ui-taste，并保留已有规则的适用范围。

按场景维护时也可以直接说：

- **查**：「列出这个 skill 对移动端表单已确认的偏好。」
- **增**：「新增阅读界面场景，把这轮确认的排版偏好保存进去。」
- **改**：「将这个场景的圆角规则改成我们刚确认的版本，其他场景不变。」
- **删**：「删除这条我不再喜欢的动效规则，并清理对应引用。」

当前已收录 S01「浅色信息密集界面」、S02「冷灰蓝预览型工作台」、S03「科研指标绘图」、S04「分析排查工作台」、S05「紧凑管理后台」。按任务选读，不把某个场景变成所有页面的固定模板。

## 跨服务器

复制整个目录迁移个人记录；内部引用均为相对路径，外部 skill 在目标机通过套件安装器或 [router.md](references/router.md) 对应命令安装：

```sh
# 先确认目标机器存在 ~/.agents/skills，再复制；目标已有同名目录时先比较并合并。
scp -r ~/.agents/skills/personal-ui-taste USER@HOST:~/.agents/skills/
```

复制是手动同步，不会自动传播之后的修改。不要把旧版本直接覆盖另一台机器中新积累的规则。

## 文件

- [SKILL.md](SKILL.md)：十步流程——意图与原型判别、判底座、查偏好、选 skill、定方向（含同源 Block 与多主题）、核心组件样板卡（Component Swatch）、实现（含 `@axe-core/playwright` 断言与错两次 `trust-pyramid` 升格）、设计走查与 `verification` 复核、更新 `DESIGN.md`、偏好沉淀。
- [references/router.md](references/router.md)：按界面类型和阶段的分工表，区分 `core` / `full` 外部 skill 定位、安装命令与质量升格／独立复核路由。
- [references/templates.md](references/templates.md)：十一类桌面场景开源框架模板与精品 Registry 直查表（含 T3 Code 同款 `base-mira` + `@coss` 配方与裁剪边界）。
- [references/overrides.md](references/overrides.md)：外部 skill 的哪些规则在营销页之外不适用，以及三条通用口径。
- [references/checklist.md](references/checklist.md)：Playwright 品味硬断言与 `1920×1080` 审美双层检验矩阵、35 条清单、两张测试和修复顺序。
- [references/project-design-file.md](references/project-design-file.md)：项目 `DESIGN.md` 的字段与用法。
- [references/preferences.md](references/preferences.md)：T01–T29、反感清单、症状索引、已陈旧清单与工作控件起点。
- [patterns.md](patterns.md)：S01 的图表、Floating UI / ECharts 浮层、就近筛选、状态时间轴、响应式模式与 24h `TimeField` 原语。
- [scenarios/](scenarios/)：S02–S05 的场景细节。
- [references/measured/](references/measured/README.md)：从参照产品量出的 token，带出处和量法。
- [evolution.md](evolution.md)：按场景增删改查、处理冲突、记录证据与版本。

## 外部 skill

套件安装器提供三档外部设计依赖选择：`core`（默认 6 个：`interface-design`、`impeccable`、`frontend-design`、`web-design-guidelines`、`emil-design-eng`、`animate`）、`full`（额外 4 个：`huashu-design`、`design-taste-frontend`、`review-animations`、`pick-ui-library`）与 `skip`。此前默认的 `ui-ux-pro-max` 与较重且重叠的 `unslop` 不自动安装；详见 [router.md](references/router.md)。第三方副本由上游管理，个人偏好只保存在本 skill。

不需要提前设计所有未来场景：明确反馈 → 当前场景落地 → 认可后沉淀 → 在下一项目复用。
