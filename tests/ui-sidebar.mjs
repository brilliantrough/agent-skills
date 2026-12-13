#!/usr/bin/env node
// 检查侧栏两个新功能:面板点击折叠/展开(sidebar-collapse.ts)与插件列表(panels.ts installedPackages)。
// 需要 --experimental-strip-types(Node 22.23 自带类型剥离)。
// 模块是 TS 且 import 了 Pi 运行时包(仓库里没有 node_modules),所以这里做最小改写后再加载:
// 把 getAgentDir() 换成 $AGENT_DIR,既不改源文件,也不装依赖。
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, cpSync, rmSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "ui-test-"));
process.env.AGENT_DIR = dir;

const load = (rel) => {
  const source = readFileSync(join(root, rel), "utf8")
    .replace(/^import \{[^}]*\} from "@earendil-works\/pi-coding-agent";$/gm, "")
    // 同级 atelier 模块(只有注册函数):给个空实现,避免临时目录里解析相对路径
    .replace(/^import \{ registerSidebarPanel \} from "[^"]*";$/gm, "const registerSidebarPanel = () => ({ update() {}, dispose() {} });")
    .replace(/^import \{ aggregateMetrics, formatTokens \} from "[^"]*";$/gm, "const aggregateMetrics = () => ({}), formatTokens = () => \"\";")
    .replace('from "./transcript-state.js"', `from "${pathToFileURL(join(root, "pi/extensions/ui/transcript-state.ts")).href}"`)
    .replace(/getAgentDir\(\)/g, "process.env.AGENT_DIR");
  const file = join(dir, rel.split("/").pop().replace(/\.ts$/, "") + ".ts");
  writeFileSync(file, source);
  return import(pathToFileURL(file).href);
};

const C = "\u001b[36m";
const R = "\u001b[0m";
// 与生产 sidebar.ts 的扁平分节格式一致;旧盒状标题已不再用于面板识别。
const panel = (title, body) => [
  `${C}${title}${R} ${C}${"─".repeat(20)}${R}`,
  ...body.map((line) => `  ${line}`),
  "",
];
const lines = [...panel("TASKS · 1/2", ["▶ do a thing"]), ...panel("TOOLS", ["bash 3", "read 2"])];
const config = join(dir, "agent-skills-ui.json");
writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));

const { shapeLines, panelBlocks, withCollapsiblePanels, readCollapsedPanels } = await load("pi/extensions/ui/sidebar-collapse.ts");

// pi-tui 只接受 handled/capture/focus 之一，否则整条派发结果会被丢弃(曾因此完全点不动)。
let dispatchMouseEvent = null;
try {
  const mod = await import("@earendil-works/pi-tui");
  dispatchMouseEvent = mod.dispatchMouseEvent ?? null;
  if (!dispatchMouseEvent) {
    // 包入口没再导出它，按包目录直接取 dist/tui.js
    const { createRequire } = await import("node:module");
    const { pathToFileURL } = await import("node:url");
    const { dirname, join: j } = await import("node:path");
    const pkg = createRequire(import.meta.url).resolve("@earendil-works/pi-tui/package.json");
    dispatchMouseEvent = (await import(pathToFileURL(j(dirname(pkg), "dist/tui.js")).href)).dispatchMouseEvent;
  }
} catch { /* 仓库无 node_modules 软链时跳过(pi-setup.sh 第 9 步会补) */ }
const evt = (type, y) => ({ type, y, x: 0, screenX: 0, screenY: y, width: 40, height: 12, button: 0, shift: false });
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

const blocks = panelBlocks(lines);
check("识别 2 个面板块", blocks.length === 2, JSON.stringify(blocks.map((b) => b.key)));

// 回归:相对 import 必须能解析到真实文件(否则 Pi 加载扩展即崩,如 ../../../sidebar-collapse.js)
{
  const bad = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) {
        for (const [, rel] of readFileSync(path, "utf8").matchAll(/from "(\.[^"]+)"/g)) {
          const target = join(dir, rel);
          if (![target, target.replace(/\.js$/, ".ts"), `${target}.ts`].some((c) => existsSync(c)))
            bad.push(`${path.slice(root.length + 1)} -> ${rel}`);
        }
      }
    }
  };
  walk(join(root, "pi/extensions/ui"));
  check("ui 树相对 import 全部可解析", bad.length === 0, bad.join("; "));
}
check("键取标题首词", blocks[0]?.key === "TASKS" && blocks[1]?.key === "TOOLS");

const expanded = shapeLines(lines, new Set());
check("默认不折叠", expanded.lines.length === lines.length && expanded.panelRows.size === 2);

const collapsed = shapeLines(lines, new Set(["TASKS"]));
check("折叠后仅移除正文行(保留分节空行)", collapsed.lines.length === lines.length - 1, `${collapsed.lines.length} vs ${lines.length}`);
check("折叠行有 ▸ 标记", collapsed.lines[0].includes("▸") && collapsed.lines[0].includes("TASKS"));
check("另一块保留正文", collapsed.lines.some((line) => line.includes("bash 3")));
check("折叠块不再是表头行", collapsed.panelRows.get(0) === "TASKS");

const inner = { render: () => lines, invalidate() {} };
const component = withCollapsiblePanels(inner);
const first = component.render(80);check("包装后渲染一致(未折叠)", first.length === lines.length);

check("点击表头 → 折叠", component.handleMouse({ type: "click", y: 0 })?.render === true);
check("配置已写入", readCollapsedPanels().has("TASKS"));
check("点击后重渲染变短", component.render(80).length === lines.length - 1);
check("其他键保留", JSON.parse(readFileSync(config, "utf8")).clearSelectionOnRelease === true);

check("再次点击 → 展开", component.handleMouse({ type: "click", y: 0 })?.render === true);
check("配置已清空", !readCollapsedPanels().has("TASKS") && component.render(80).length === lines.length);

check("press 被吞掉(不启动选择)", component.handleMouse({ type: "press", y: 0 })?.handled === true);
check("非表头点击忽略", component.handleMouse({ type: "click", y: 1 }) === undefined);
check("其他事件忽略", component.handleMouse({ type: "wheel", y: 0 }) === undefined);

// TOOLS 的 `n / m active ▸` 行：点它应触发上游的 tool list 开关，而不是整块折叠。
const toolLines = [...panel("✦ TOOLS", ["39 / 45 active  ▸"]), ...panel("✦ PLUGINS · 8", ["pi-lens 4.2.1"])];
let toggled = 0;
const toolComponent = withCollapsiblePanels({ render: () => toolLines, invalidate() {} }, {
  onToggleToolNames: () => { toggled += 1; },
});
toolComponent.render(80);
check("识别 disclosure 行", shapeLines(toolLines, new Set()).disclosureRows.has(1));
check("click 触发 tool list 开关", toolComponent.handleMouse({ type: "click", y: 1 })?.render === true && toggled === 1);
check("press 被吞掉", toolComponent.handleMouse({ type: "press", y: 1 })?.handled === true);
check("disclosure 不写成折叠状态", !readCollapsedPanels().has("TOOLS"));
check("普通正文行不是 disclosure", !shapeLines(toolLines, new Set()).disclosureRows.has(2));

if (dispatchMouseEvent) {
  const fresh = withCollapsiblePanels({ render: () => lines, invalidate() {} });
  fresh.render(80);
  const press = dispatchMouseEvent(fresh, evt("press", 0));
  check("真实派发:press 被接受(handled)", press?.handled === true);
  check("真实派发:press 记住目标", press?.target?.component === fresh);
  check("单击表头 → 折叠状态写入", dispatchMouseEvent(fresh, evt("click", 0))?.handled === true && readCollapsedPanels().has("TASKS"));
  const body = dispatchMouseEvent(fresh, evt("click", 2));
  check("真实派发:正文行不拦截(仍可选中文本)", body === undefined);
} else {
  console.log("INFO: pi-tui 真实派发未在本轮运行（缺 @earendil-works/pi-tui，仅测纯状态路由）");
}

// minimal 风格（0.22+ 无 ── 分隔线、Title Case 标题）：通过 getSections 结构化边界精准折叠。
{
  writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));
  const minimalLines = [
    "  Agent                         ",
    "  Model             claude-opus ",
    "  Provider            anthropic ",
    "                                ",
    "  Changed files        +12  −3  ",
    "  src/index.ts          +12  −3 ",
    "                                ",
    "  Tools                         ",
    "  39 / 45 active ▸              ",
    "                                ",
  ];
  const sections = [
    { key: "AGENT", title: "Agent", headerRow: 0, endRow: 2 },
    { key: "CHANGED", title: "Changed files", headerRow: 4, endRow: 5 },
    { key: "TOOLS", title: "Tools", headerRow: 7, endRow: 8 },
  ];
  let toolToggles = 0;
  const minimalComponent = withCollapsiblePanels(
    { render: () => minimalLines, invalidate() {} },
    {
      getSections: () => sections,
      onToggleToolNames: () => { toolToggles += 1; },
    },
  );
  const baseRender = minimalComponent.render(40);
  check("minimal 未折叠保留全部行", baseRender.length === minimalLines.length);
  const foldClick = minimalComponent.handleMouse({ type: "click", y: 0 });
  check("minimal 点击 Agent 标题折叠", foldClick?.render === true && readCollapsedPanels().has("AGENT"));
  const foldedRender = minimalComponent.render(40);
  check("minimal Agent 折叠后只剩标题+间距", foldedRender.length === minimalLines.length - 2 && foldedRender[0].includes("▸"));
  // 折叠后 Changed files 标题移动到 row 2，Tools disclosure 移动到 row 6。
  const disclosureRow = foldedRender.findIndex((line) => line.includes("39 / 45 active"));
  const toolClick = minimalComponent.handleMouse({ type: "click", y: disclosureRow });
  check("minimal 折叠后仍能点中 TOOLS active 行", toolClick?.render === true && toolToggles === 1);

  // SGR 序列（\x1b[39m\x1b[22m）紧接在标题后时，插入 ▸ 不得导致行宽溢出并挤掉右侧摘要。
  writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));
  const ansiMinimal = [
    "  \u001b[1m\u001b[38;2;100;180;255mContext\u001b[39m\u001b[22m                 12k / 200k",
    "  ████████░░░░░░░░                6.0%",
    "                                      ",
  ];
  const sgrComp = withCollapsiblePanels(
    { render: () => ansiMinimal, invalidate() {} },
    { getSections: () => [{ key: "CONTEXT", title: "Context", headerRow: 0, endRow: 1 }] },
  );
  sgrComp.render(36);
  sgrComp.handleMouse({ type: "click", y: 0 });
  const sgrCollapsed = sgrComp.render(36);
  const plainSgr = sgrCollapsed[0].replace(/\u001b\[[0-9;]*m/g, "");
  check(
    "minimal 带彩色 SGR 与右侧摘要折叠后不溢出宽度",
    plainSgr.length <= 36 && plainSgr.includes("Context ▸") && plainSgr.includes("12k / 200k"),
    JSON.stringify({ len: plainSgr.length, plainSgr }),
  );

  // 极窄宽度下（标题与摘要间不足 2 空格），折叠标题依然严格钳位在 width 以内。
  writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));
  const tightOk = [24, 28, 30].every((tightW) => {
    const tightLine = "  \u001b[1mContext\u001b[22m " + "x".repeat(Math.max(0, tightW - 10));
    const tightComp = withCollapsiblePanels(
      { render: () => [tightLine, "  body", ""], invalidate() {} },
      { getSections: () => [{ key: "CONTEXT", title: "Context", headerRow: 0, endRow: 1 }] },
    );
    tightComp.render(tightW);
    if (!readCollapsedPanels().has("CONTEXT")) tightComp.handleMouse({ type: "click", y: 0 });
    const out = tightComp.render(tightW);
    const plain = out[0].replace(/\u001b\[[0-9;]*m/g, "");
    return plain.length <= tightW && plain.includes("Context ▸");
  });
  check("极窄宽度 (24/28/30) minimal 折叠标题不溢出 width", tightOk);
}

// Subagent 动作行：上方区块折叠后动作行坐标精确重映射，click 触发 onRowAction 且不会写进折叠状态。
{
  writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));
  const mixedLines = [
    ...panel("TASKS · 1/2", ["▶ first todo"]),
    "  Subagents              1 live",
    "  ◐ 中文子任务             8s  ",
    "  ✓ delegate:调查       24s   ",
    "                               ",
  ];
  const sections = [
    { key: "TASKS", title: "Tasks", headerRow: 0, endRow: 1 },
    { key: "SUBAGENTS", title: "Subagents", headerRow: 3, endRow: 5 },
  ];
  const rawActions = new Map([
    [4, { kind: "open-subagent", taskId: "sub-1" }],
    [5, { kind: "open-subagent", taskId: "deleg-1" }],
  ]);
  const opened = [];
  const subComp = withCollapsiblePanels(
    { render: () => mixedLines, invalidate() {} },
    {
      getSections: () => sections,
      getRowActions: () => rawActions,
      onRowAction: (action) => opened.push(action),
    },
  );
  subComp.render(40);
  check("Subagent 动作行 press 被吸收", subComp.handleMouse({ type: "press", y: 4 })?.handled === true);
  check("Subagent 未折叠单击命中 sub-1", subComp.handleMouse({ type: "click", y: 4 })?.render === true && opened[0]?.taskId === "sub-1");
  // 折叠上方 TASKS 区块后，原本在 row 5 的 deleg-1 上移至 row 4。
  subComp.handleMouse({ type: "click", y: 0 });
  const foldedOut = subComp.render(40);
  const delegRow = foldedOut.findIndex((l) => l.includes("delegate:调查"));
  subComp.handleMouse({ type: "click", y: delegRow });
  check(
    "上方区块折叠后 Subagent 行坐标自动重映射且不写 folded 状态",
    delegRow === 4 && opened[1]?.taskId === "deleg-1" && !readCollapsedPanels().has("SUBAGENTS"),
    JSON.stringify({ delegRow, opened }),
  );
  if (dispatchMouseEvent) {
    writeFileSync(config, JSON.stringify({ clearSelectionOnRelease: true }, null, 2));
    const liveClicks = [];
    const liveSub = withCollapsiblePanels({ render: () => mixedLines, invalidate() {} }, {
      getSections: () => sections,
      getRowActions: () => rawActions,
      onRowAction: (action) => liveClicks.push(action),
    });
    liveSub.render(40);
    const pressed = dispatchMouseEvent(liveSub, evt("press", 4));
    const routed = dispatchMouseEvent(liveSub, evt("click", 4));
    check("真实 pi-tui 单击子代理行直达对应 run", pressed?.handled === true && routed?.handled === true && liveClicks[0]?.taskId === "sub-1", JSON.stringify({ pressed, routed, liveClicks }));
  }
}

// 隔离环境:用临时 settings.json 与包目录验证真实 installedPackages()。
const { installedPackages } = await load("pi/extensions/ui/panels.ts");
const testDir = process.env.AGENT_DIR;
const packageRoot = join(dir, "plugin-agent");
for (const [name, version] of [["agent-skills", "1.0.0"], ["example-plugin", "2.0.0"]]) {
  const packageDir = join(packageRoot, "npm/node_modules", name);
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name, version }));
}
writeFileSync(join(packageRoot, "settings.json"), JSON.stringify({ packages: ["npm:agent-skills@1.0.0", "npm:example-plugin@2.0.0"] }));
process.env.AGENT_DIR = packageRoot;
const packages = installedPackages();
check("插件列表非空", packages.length > 0, `${packages.length} 个`);
check("每项都有名字和版本", packages.every((p) => p.name && p.version), JSON.stringify(packages.slice(0, 3)));
check("含本仓库包", packages.some((p) => p.name === "agent-skills"), JSON.stringify(packages.map((p) => `${p.name} ${p.version}`)));
process.env.AGENT_DIR = testDir;
console.log(`\n插件列表实测(隔离 fixture): ${packages.map((p) => `${p.name} ${p.version}`).join(" · ")}`);

// 离线真实 renderSidebarLines 测试：仅 bg-shell 时标题显示 Background 且保留 SUBAGENTS 折叠键；混排 pi-subagents 时标题显示 Subagents + ── bg shells 分隔。
{
  const uiCopy = join(dir, "ui-full-stage");
  cpSync(join(root, "pi/extensions/ui"), uiCopy, { recursive: true });
  writeFileSync(
    join(uiCopy, "host-tui-stub.ts"),
    [
      "export const getAgentDir = () => process.env.AGENT_DIR ?? '';",
      "export const allocateImageId = () => 1;",
      "export const getCapabilities = () => ({});",
      "export const getCellDimensions = () => ({ width: 8, height: 16 });",
      "export const Image = class {};",
      "export const visibleWidth = (s: string) => s.replace(/\\u001b\\][^\\u0007]*\\u0007|\\u001b\\[[0-9;]*[a-zA-Z]/g, '').length;",
      "export const truncateToWidth = (s: string, w: number, ellipsis = '') => { const plain = s.replace(/\\u001b\\][^\\u0007]*\\u0007|\\u001b\\[[0-9;]*[a-zA-Z]/g, ''); return plain.length <= w ? s : plain.slice(0, Math.max(0, w - ellipsis.length)) + ellipsis; };",
      "export const wrapTextWithAnsi = (s: string, _w: number) => [s];",
      "export const compositeTuiLine = () => '';",
      "export const HStack = class {};",
      "export const ScrollView = class {};",
      "export const isViewportTUI = () => false;",
      "export const matchesKey = () => false;",
      "export const sliceByColumn = (s: string, a: number, b: number) => s.slice(a, a + b);",
    ].join("\n") + "\n",
  );
  const rewriteTree = (folder) => {
    for (const ent of readdirSync(folder, { withFileTypes: true })) {
      const p = join(folder, ent.name);
      if (ent.isDirectory()) rewriteTree(p);
      else if (ent.name.endsWith(".ts")) {
        const depth = p.slice(uiCopy.length + 1).split(/[/\\]/).length - 1;
        const relStub = depth > 0 ? "../".repeat(depth) + "host-tui-stub.ts" : "./host-tui-stub.ts";
        writeFileSync(
          p,
          readFileSync(p, "utf8")
            .replace(/(from\s+["']\.[^"']+)\.js(["'])/g, "$1.ts$2")
            .replace(/from\s+["']@earendil-works\/pi-(?:coding-agent|tui)["']/g, `from "${relStub}"`),
        );
      }
    }
  };
  rewriteTree(uiCopy);
  const { buildSidebarSnapshot, renderSidebarLines } = await import(pathToFileURL(join(uiCopy, "atelier/src/sidebar.ts")).href);
  const { DEFAULT_CONFIG } = await import(pathToFileURL(join(uiCopy, "atelier/src/config.ts")).href);
  const { createInertAtelierState } = await import(pathToFileURL(join(uiCopy, "atelier/src/state.ts")).href);
  const { createImageCompositorBinding } = await import(pathToFileURL(join(uiCopy, "atelier/src/image-compositor.ts")).href);
  const imageRenderer = {
    compositeOverlays: (lines) => lines,
    isOverlayVisible: () => false,
    overlayStack: [],
  };
  const imageBinding = createImageCompositorBinding(imageRenderer);
  const kittyImage = "\u001b_Ga=T,f=100,c=1,r=1;AAAA\u001b\\";
  const itermImage = "\u001b[2A\u001b]1337;File=inline=1;preserveAspectRatio=1:AAAA\u0007";
  const imageFrame = imageRenderer.compositeOverlays([kittyImage, itermImage], 80, 20);
  imageBinding.dispose();
  check("/ui usage 图表 Kitty 与 iTerm2 命令在侧栏合成后仍输出", imageFrame[0].includes(kittyImage) && imageFrame[1].includes(itermImage));
  const fakeTheme = { fg: (_r, t) => t, bold: (t) => t, getBgAnsi: () => "" };
  const baseSnap = buildSidebarSnapshot({
    state: createInertAtelierState(),
    sessionName: "s",
    activeToolCount: 1,
    availableToolCount: 1,
  });
  const usageOnly = { ...baseSnap, subagentUsage: { pending: 1, runs: [], costHistory: [] } };
  const noTasks = renderSidebarLines(usageOnly, DEFAULT_CONFIG, fakeTheme, 36, 40, { colorEnabled: false });
  check("仅有费用记录不创建空 Subagents 面板", !noTasks.some((line) => /Subagents|Cost curves|expand graph/.test(line)));
  let shellSections = [];
  const shellOnlyLines = renderSidebarLines(
    {
      ...usageOnly,
      subagentRuns: [{ id: "sh-1", provider: "bg-shell", title: "sleep 1", agent: "bg_run", status: "running", toolCallIds: [] }],
    },
    DEFAULT_CONFIG,
    fakeTheme,
    36,
    40,
    { colorEnabled: false, onSections: (s) => { shellSections = s; } },
  );
  let mixedSections = [];
  let actions;
  const mixedSidebarLines = renderSidebarLines(
    {
      ...usageOnly,
      subagentRuns: [
        { id: "sh-1", provider: "bg-shell", title: "sleep 1", agent: "bg_run", status: "running", toolCallIds: [] },
        { id: "pi-1", provider: "pi-subagents", title: "explore: 定位", agent: "explore", status: "completed",
          startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T00:01:23Z", toolCallIds: [] },
      ],
    },
    DEFAULT_CONFIG,
    fakeTheme,
    36,
    40,
    { colorEnabled: false, onSections: (s) => { mixedSections = s; }, onRowActions: (rows) => { actions = rows; } },
  );
  const shellSubSec = shellSections.find((s) => s.title === "Background");
  const mixedSubSec = mixedSections.find((s) => s.title === "Subagents");
  check("右栏每个任务只占一行，点击直达对应任务，不预留费用图区",
    mixedSubSec?.endRow - mixedSubSec?.headerRow === 3 &&
      /✓.*explore.*1m23s/.test(mixedSidebarLines[mixedSubSec.headerRow + 1]) &&
      actions.get(mixedSubSec.headerRow + 1)?.taskId === "pi-1" &&
      actions.get(mixedSubSec.headerRow + 3)?.taskId === "sh-1");
  check(
    "renderSidebarLines：仅 bg-shell 显示 Background（保持 SUBAGENTS 折叠键），含 pi-subagents 显示 Subagents + ── bg shells",
    Boolean(shellSubSec && shellSubSec.key === "SUBAGENTS") &&
      shellOnlyLines.some((l) => l.includes("Background")) &&
      !shellOnlyLines.some((l) => l.includes("Subagents")) &&
      Boolean(mixedSubSec && mixedSubSec.key === "SUBAGENTS") &&
      mixedSidebarLines.some((l) => l.includes("Subagents")) &&
      mixedSidebarLines.some((l) => l.includes("── bg shells")),
    JSON.stringify({ shellSubSec, mixedSubSec, shellOnlyLines: shellOnlyLines.slice(0, 12) }),
  );
}

rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\nFAIL: ${failures} 项未通过` : "\nPASS: 侧栏折叠 + 插件列表");
process.exit(failures ? 1 : 0);
