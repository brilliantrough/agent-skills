# 分工表：哪个阶段用哪个外部 skill

本 skill 只做个人校准；方法、配方、脚本和资源由外部 skill 维护，装在 `~/.agents/skills/<名字>/`。先按界面类型选列，再按阶段选行。读外部 skill 时读它当前安装版本的 `SKILL.md`，再沿其相对路径读必要的参考，不凭仓库名猜内容。

## 按界面类型选列

| 界面类型 | 特征 | 用哪列 |
| --- | --- | --- |
| 操作台 | 管理台、工作台、设置页，以表格与表单为主，频繁操作 | 操作台 |
| 营销页 | 官网、落地页、产品页，立意与辨识度优先 | 营销页 |
| 方向未定的新页 | 题材或气质都没定，要先看几个方向 | 方向探索 |

## 按阶段选行

| 阶段 | 操作台 | 营销页 | 方向探索 |
| --- | --- | --- | --- |
| 定方向 | `interface-design`，经项目里的设计文件接入（结构见 [project-design-file.md](project-design-file.md)）；T19–T24 | `frontend-design`，再 `design-taste-frontend`（`full`） | `huashu-design`（`full`）三稿，或 `prototype`（`full`）围绕一个局部决策出三到五个变体 |
| 实现 | 默认 `Vite + React + TS + Radix/Base UI + shadcn/ui + Tailwind v4 + Lucide`（图表优先 `ECharts`、请求用 `TanStack Query`，无 SEO 需求不上 Next.js/SSR；Vue 用 `Vite + Reka UI / shadcn-vue`）；初始化优先 `base-mira` / `base-nova`，骨架按场景直查 [templates.md](templates.md)（L1 拉块与 `@coss` / `blocks.so` 优先，复杂多页 L2 同栈裁剪），多页后台标配 T26 外观与布局切换面板；组件选型可用 `pick-ui-library`；陈旧裸 HTML 先按 `SKILL.md` 第 2 步与 [overrides.md](overrides.md) 评估升级替换 | 区块拼装可参考 [templates.md](templates.md)（Tailark / Launch UI 开源块），配合 `design-taste-frontend`（`full`）的体系与起点 | 按选定的方向走操作台或营销页那列 |
| 查行为 | `web-design-guidelines` | 同左 | 同左 |
| 挑刺打磨 | `impeccable`：critique → polish → typeset / layout / colorize（若本机另装 `unslop` 可配合轻打磨） | `impeccable`、`design-taste-frontend`（`full`）的 gate | `huashu-design`（`full`）逐屏打磨 |
| 动效 | `emil-design-eng` 定取舍，`animate` 写，`review-animations`（`full`）审 | 同左 | 同左 |
| 落盘 | 项目设计文件 | 同左 | 同左 |
| 质量升格与复核 | 同类 UI 错两次按 [trust-pyramid](../../trust-pyramid/SKILL.md) 升格；标准档交 [verification](../../verification/SKILL.md) 独立核对 Playwright 断言证据与 `1920×1080` 实图 | 同左 | 定稿进工程实现后同左 |

阅读类页面（文档、说明）：静态文档站优先 `VitePress` / `Fumadocs`（见 [templates.md](templates.md)）；单页报告定方向用 `frontend-design`，其余阶段同操作台列。

若当前机器仅装 `core` 档而任务需要营销页体系或方向探索里的 `full` 档 skill，直接提示用户补装（`bash skills-external.sh --profile full` 或下方单装命令），不在本地拼凑替代方法论。用到哪个 skill，就先读 [overrides.md](overrides.md) 里它的覆盖条款。

## 各 skill 的一句话定位

| skill | 档位 | 来源 | 做什么 |
| --- | --- | --- | --- |
| `interface-design` | `core` | Dammyjay93/interface-design | 只做工作台、管理台、设置页；定方向并写 `.interface-design/system.md` |
| `impeccable` | `core` | pbakaus/impeccable | 界面分营销、操作、阅读、展示四类；critique、audit、polish 等命令，自带检测器 |
| `frontend-design` | `core` | anthropics/skills | 从题材出发定方向，删掉通用默认；没有模板 |
| `web-design-guidelines` | `core` | vercel-labs/agent-skills | 源码层面的行为契约，输出 `file:line` |
| `emil-design-eng`、`animate` | `core` | emilkowalski/skills | 动效取舍与交互细节、动效编写 |
| `huashu-design` | `full` | alchaincyf/huashu-design | 高保真原型、三个方向、评审与逐屏打磨、中文排印 |
| `design-taste-frontend` | `full` | Leonxlnx/taste-skill | 营销站的严格体系加浏览器 gate |
| `review-animations`、`prototype`、`pick-ui-library` | `full` | emilkowalski/skills | 专项动效评审、局部多变体原型对比、组件库选型 |
| `ui-ux-pro-max` | 移出默认 | nextlevelbuilder/ui-ux-pro-max-skill | 仅手动安装时按 `--domain ux`/`--stack` 查交互，不采用自动配色字体 |
| `unslop` | 不自动装 | heydamir/unslop | 仅手动安装时作轻打磨辅助，日常由 `impeccable` 承担 |

## 安装与更新

外部 skill 由套件安装器负责安装和更新，支持三档：

- `core`（默认）：安装核心 6 个（`interface-design`、`impeccable`、`frontend-design`、`web-design-guidelines`、`emil-design-eng`、`animate`）；
- `full`：在 `core` 基础上补齐 5 个扩展（`huashu-design`、`design-taste-frontend`、`review-animations`、`prototype`、`pick-ui-library`）；
- `skip`：跳过外部设计依赖安装与更新（已装副本保留不卸载）。

通过统一入口或单独执行安装器：

```bash
bash setup.sh                                # 交互选择 core / full / skip 并记住本机偏好
bash skills-external.sh --profile core --yes # 仅安装/更新核心 6 个
bash skills-external.sh --profile full --yes # 安装/更新完整 11 个
```

单装某一项扩展或可选参考时的手装命令：

```bash
npx skills add alchaincyf/huashu-design --skill huashu-design -g -y
npx skills add Leonxlnx/taste-skill --skill design-taste-frontend -g -y
npx skills add emilkowalski/skills --skill review-animations -g -y   # prototype、pick-ui-library 同理
npx skills add heydamir/unslop --skill unslop -g -y
npx skills add nextlevelbuilder/ui-ux-pro-max-skill --skill ui-ux-pro-max -g -y
```

安装器在 `impeccable` 就绪后会自动写入 `~/.impeccable/config.json`（`"telemetry": false`）关闭匿名遥测（不触发下载二进制）。`impeccable` 的检测器引擎二进制可能未随安装包附带，首次运行检测命令且本机缺少可用引擎时会按需联网下载到 `~/.impeccable/bin/`。复制本 skill 到另一台机器只迁移个人记录，外部 skill 在目标机重新安装。
