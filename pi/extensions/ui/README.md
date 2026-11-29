# Agent Skills UI

本仓库维护的个性化 Pi UI；唯一入口 `index.ts`，命令 `/ui`（默认 `F6`），侧栏 `/ui sidebar`。

- `atelier/`：采用 Pi Atelier 0.22.0 的全屏分栏、`minimal` 侧栏、菜单、页脚与面板协议；同步读取配置并去掉其原生编辑器。
- `editor/`：采用 Zentui 0.32.0 编辑器和用户消息渲染所需的源码闭包（`opencode-copy-friendly` 输入框 + 带 `❯ You` 顶栏的 `framed-copy-friendly` 用户消息），不加载其扩展入口、页脚、轮询或命令。
- `transcript.ts` + `transcript-state.ts` + `transcript/`：无边框转录折叠层，部分折叠、diff 高亮、Markdown 强调与嵌套工具展示改编自 `pi-pretty-tui@0.3.7`（MIT）。支持三档模式 `clean` / `compact` / `full`（持久化于 `agent-skills-ui.json` 的 `transcriptMode`，通过 `/fold`、`/ui fold` 或 `F6` → `Controls` 即时切换，无需 `/reload`）、`clean` 模式下相邻思考与工具调用合并为单行可嵌套活动组并由正式回复文本自然切分（独立单条思考保留一击展开）、7 大内置工具专属摘要与富展开（含 `bash` 多行脚本窄屏收起 `… (N more line/lines) ▸` 与展开逐行语法高亮 + `\r` 进度条清理、`edit` grapheme LCS 细粒度 diff、`write`/`read` 带行号语法高亮、`grep`/`find`/`ls` 精简配色）、Assistant 正文 Markdown 强调与列表留白优化（不改动标题、侧栏与浮层）、`parentToolCallId` 嵌套工具树与敏感参数脱敏、`clean`/`compact` 相邻重复错误 `[×N]` 折叠，以及全屏 `±2` 列点击微抖容错；仅在 `ctx.mode === "tui"` 下接管，不调用 `registerTool` 或轮询定时器，支持 `Ctrl+O`/`Ctrl+T` 同步。
- `subagents/`：统一无边框 Subagent 展示与详情查看层，向后兼容对接 `pi-subagents-j0k3r`（`subagent_run` 平铺/嵌套 `results`、`members` + SQLite 只读历史库 + `nested_session_path`）与 `pi-background-tasks`（`bg_delegate` / `bg_result` / `bg_run` / `fusion_*` + 按当前 `sessionId` 隔离 `.pi/tasks` 扫描 + `child-session/*.jsonl` + `seed.json` 指令解析），全部复用 `transcript-state.ts` 真实终端列宽并禁止 `╭╮╰╯│`。提供四处无冲突统一入口：① 对话流中 `subagent_run`/`bg_delegate` 在 `clean` 折叠态与 `compact`/`full` 态直接渲染为可点无框摘要行，单击直开详情；② Atelier 右侧栏 `Subagents` 区块（空会话自动隐藏）将真子代理置顶并以 `── bg shells` 分隔 `bg_run` 命令，单击直开对应任务；③ `subagent-completion` 自定义消息自动无框化且可点；④ 命令 `/agents`、`/ui agents` 与快捷键 `Alt+A`（不与上游 `/subagents` / `Ctrl+,` 冲突）。详情面板已完成任务默认居顶展开轨迹（运行中自动追尾），支持 `g`/`G` 跳顶/底、三档 `Ctrl+O` 工具折叠（`compact`/`preview`/`full`，含参数块与行点击展开）、三档 `Ctrl+T` 思考展示（`preview`/`hidden`/`full`，无 12 行硬截断）、长 `Task` 点击折叠及主代理同款 Markdown 渲染；分栏以 `┆` 隔开并剥离非 SGR 终端控制转义与 `\r`/`\t`，`bg_shell` 完整展示 `$ Command`，支持 `f` 按 全部/子代理/Shell 过滤；后台任务活跃时在 TUI 层隔离 `pi-subagents-j0k3r` 全局 `onTerminalInput` 的 SGR 左键点击劫持（保留键盘透传），仅在 `ctx.mode === "tui"` 安装并在 `session_shutdown` 完整还原。
- `composer.ts`：统一编辑器入口，原生 CustomEditor + LF 提交修复 + WrappedPolishedEditor。
- `panels.ts`：缓存详情及 Magic Context `todowrite` 的当前分支成功快照（无第二套 TODO 存储）；优先进行中/待办，全部结束只显示摘要，完整列表用 `/todos`。
- Context 面板同时保留 Pi 上下文占比及 MC 发布的原始压力/历史整理状态；MC 指标不从模型窗口猜算，也不依赖页脚剩余宽度。
- 全屏侧栏使用独立、非 primary 的原生 `ScrollView`：普通鼠标拖选/复制限定在起始面板，跨过分界线不混入另一栏；键盘滚动与搜索仍以正文为主。Shift 强制终端选择和 regular 模式仍由终端控制。
- `wheel.ts`：全屏模式的滚轮步长。Pi 构造渲染器时不传 pi-tui 的 `wheelScrollLines`，所以每个滚轮刻度只滚 1 行（上游 #7765/#8370/#8446/#8471/#8741 都还开着；0.84.0 之前是 3 行）。这里在编辑器和页脚工厂里把这个实例字段设为 `WHEEL_SCROLL_LINES`（默认 3，改这个常量即可调整）；regular 模式无此字段，自动跳过。Alt+滚轮仍是原生 5 倍。
- `sidebar-collapse.ts`：侧栏面板的可交互层。Pi 全屏渲染器会把鼠标事件派发给光标下的组件（`dispatchMouseToLayout` → `handleMouse(event)`，坐标为组件局部坐标，返回 `{ render: true }` 即重绘），侧栏本身就是布局里的普通组件，所以只包一层即可，不动上游布局。两种点击：① 点面板**标题行**折叠/展开整块（状态存 `agent-skills-ui.json` 的 `collapsedPanels` 数组）；② 点 TOOLS 的 `39 / 45 active ▸` 行则转发给上游 `/ui sidebar tools` 的同一动作（展开工具名列表）。面板块优先读取 `atelier/src/sidebar.ts` 的结构化分节边界（兼容 `minimal` 风格无 `──` 的首字母大写标题），同时保留 `TITLE ──` 正则兜底；键仍取标题首词。`press` 被吞掉以免拖出文本选择，真正的切换在 `click` 上做。
- 侧栏**可滚动**：全屏分栏时侧栏内容不再按面板高度裁剪（`isScrollable` → 用大预算排版，再让外层 `ScrollView` 剪裁），`scrollbar: "auto"` 只在溢出时显示；滚轮由 pi-tui 的 `routeWheel` 按光标位置路由到侧栏自己的 ScrollView。
- `selection.ts`：松开鼠标（copy-on-select）后清掉高亮。Pi 上游是有意保留选中框的（点一下才消失），但框会一直盖在正文/输入框上；这里在 release 处理完成后（剪贴板文本已同步取到）清空选区并重绘。开关：`agent-skills-ui.json` 的 `clearSelectionOnRelease`，**默认 true**；设 false 时不动选区（那种情况下 `hasActiveSelection()` 是 Pi 的 copy 命令唯一依据）。
- `editor/copy-clean.ts`：划词复制清洗。全屏复制的文本来自 pi-tui 的 `getActiveSelectionText()`（按屏幕行取文本、逐行 `join("\n")`），所以输入框/用户消息框行首的 `│ ` 会跟着进剪贴板，输入框里的软折行也被写成硬换行。这里在 `copySelection` 实例字段外面包一层，用渲染时登记的 `screen`↔`clean` 行对去掉装饰，输入框正文再按 `Editor.buildVisualLineMap()` 的逻辑行号把同一逻辑行的相邻行拼回去（拼回时补上行尾被裁掉的空白与折行间隙）。对不上的行原样保留。开关：`agent-skills-ui.json` 的 `cleanCopiedText`，**默认 true**。同屏还有侧栏时，输入框那一行的屏幕内容是「本面板这一行 + 侧栏那一行」拼起来的（Pi 的复制只做逐行取屏幕文本），所以按登记时的面板宽度裁掉右侧别人的内容再比对；输入框自己的边框、空行、元信息行匹配上也只当装饰丢掉，拖过整个框只得到你敲的字。回归：`node tests/ui-copy-clean.mjs`。
- `message-actions.ts`：主栏消息悬浮按钮（悬停出现在消息首行右端）。用户消息：⧉ 复制 / ⟲ 回撤；助手消息：⧉ 复制。**回撤不是回填编辑**：把会话 leaf 移回该用户消息之前，该消息及其后的上下文全部离开当前分支（等价 OpenCode /undo、Pi /tree 选中该消息），消息文本自动回到输入框（仅当输入框为空时）；原分支不删除，/tree 可找回。实现：点击 → `/rewind <entryId>` 内部命令（`sendUserMessage` + `expandPromptTemplates`，零模型轮、不写会话）→ 命令语境的 `ctx.navigateTree`；组件→entry 映射按转录渲染规则序号对齐，重复文本序号失准时退回全文唯一匹配，仍无法唯一定位则拒绝并提示用 /tree。agent 忙时拒绝回撤。开关：`agent-skills-ui.json` 的 `messageActions`（默认 true）；tmux 下无 move 事件，按钮不出现。
- `tps.ts`：每秒最多更新一次的估算 TPS，结束后显示最后一次回复 usage 的平均速度。

配置：共享 `~/.config/cortexkit/magic-context.jsonc` 的 `todowrite.overlay: false` 只关闭 MC 的重复任务 widget，保留工具和持久化（本仓 `templates/opencode/magic-context.jsonc` 已同步）。

UI 配置：`~/.pi/agent/agent-skills-ui.json`（布局/侧栏），`agent-skills-editor.json`（编辑器/消息视觉）。均尊重 `PI_CODING_AGENT_DIR`。可信项目可用 `.pi/agent-skills-ui.json` 覆盖布局。已迁移旧配置时优先保留用户值。

页脚 `in/out` 与侧栏缓存按全会话 assistant usage 统计；`HΣ` 为 sum(cacheRead)/sum(input+cacheRead+cacheWrite)，`H₁` 为最近有效请求比例，各一位小数。`R/W` 为累计缓存读取/写入；首 token 等待和工具时间不计入 TPS。

## 来源与许可证

- https://github.com/michaelmjhhhh/pi-atelier ，npm `pi-atelier@0.22.0`，MIT，见 `atelier/LICENSE`。
- https://github.com/lmilojevicc/pi-zentui ，npm `pi-zentui@0.32.0`，MIT，见 `editor/LICENSE`。
- https://github.com/ykn0309/pi-pretty-tui ，npm `pi-pretty-tui@0.3.7`，MIT，见 `transcript/LICENSE`。

这些是维护在仓库内的修改版源码，不依赖安装对应 npm 包；保留内部上游命名与协议以便追踪修复。运行基线为 Pi 1.6.0；双端基线、无边框规范与单主权契约见 `DEC-PI-UI-CONTRACT-001`。

## 配置部署

不再做一次性迁移：仓库模板就是当前已验证的配置，`pi-setup.sh` 用整文件覆盖写 `~/.pi/agent/{agent-skills-ui.json,agent-skills-editor.json,keybindings.json}`（内容一致则跳过，有差异先存 `.bak`，目标是符号链接则跳过）。`~/.pi/agent/agent-skills-ui.json` 承载布局/侧栏/`clearSelectionOnRelease`，`agent-skills-editor.json` 承载编辑器与页脚视觉。

在本机用 `/ui` 或 `/settings` 改过的东西，**想长期保留就要同步回仓库模板**，否则下次 setup 会覆盖回去。覆盖旧配置后要回退：把 `.bak-<时间戳>` 改回原名，并确认只加载一套 UI（旧 `pi-zentui`/`pi-atelier`/`atelier-bridge` 会被 setup 从 `packages` 里摘掉）。
