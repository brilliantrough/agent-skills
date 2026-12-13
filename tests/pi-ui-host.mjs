#!/usr/bin/env node
/**
 * 隔离 Pi 宿主（1.6+）行为与双端回归测试：
 * - 需要显式 PI_HOST_DIR 指向隔离复制出来的宿主包根目录（绝不指向 live ~/.pi 或全局变量）；
 * - 测试临时目录使用隔离 PI_CODING_AGENT_DIR；
 * - 覆盖：RPC 零副作用、TUI 只读 render 防崩溃、原地 content.push + 混排流式消息、
 *         点击折叠/展开、UserMessage ❯ You + 复制清洗、session_shutdown -> session_start 周期。
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const hostRoot = process.env.PI_HOST_DIR;
if (!hostRoot) {
  console.log("SKIP: 需显式提供 PI_HOST_DIR（隔离复制的 @earendil-works/pi-coding-agent 宿主）");
  process.exit(0);
}

const root = fileURLToPath(new URL("..", import.meta.url));
const agentDir = mkdtempSync(join(tmpdir(), "pi-ui-host-agent-"));
const workDir = join(agentDir, "cwd");
mkdirSync(workDir, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;

for (const name of ["agent-skills-ui.json", "agent-skills-editor.json", "settings.json"]) {
  const src = join(root, "templates/pi", name);
  if (existsSync(src)) copyFileSync(src, join(agentDir, name));
}
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }));

function resolvePackageDir(base, pkgName) {
  for (const candidate of [
    join(base, "node_modules", pkgName),
    join(base, pkgName),
    base,
  ]) {
    if (existsSync(join(candidate, "dist/index.js"))) return candidate;
  }
  return undefined;
}

const codingAgentDir = resolvePackageDir(hostRoot, "@earendil-works/pi-coding-agent");
if (!codingAgentDir) {
  console.error(`FAIL: 在 PI_HOST_DIR=${hostRoot} 下未找到 @earendil-works/pi-coding-agent/dist/index.js`);
  rmSync(agentDir, { recursive: true, force: true });
  process.exit(1);
}

const tuiDir =
  [
    join(hostRoot, "node_modules/@earendil-works/pi-tui"),
    join(hostRoot, "@earendil-works/pi-tui"),
    join(codingAgentDir, "node_modules/@earendil-works/pi-tui"),
    join(codingAgentDir, "../pi-tui"),
  ].find((dir) => existsSync(join(dir, "dist/index.js"))) ?? "";

const codingAgentMod = await import(pathToFileURL(join(codingAgentDir, "dist/index.js")).href);
const tuiMod = tuiDir ? await import(pathToFileURL(join(tuiDir, "dist/index.js")).href) : undefined;
const themeMod = await import(pathToFileURL(join(codingAgentDir, "dist/modes/interactive/theme/theme.js")).href);
const jitiLoader = await import(pathToFileURL(join(codingAgentDir, "dist/core/extensions/jiti-loader.js")).href);
const chatViewportMod = await import(pathToFileURL(join(codingAgentDir, "dist/modes/interactive/chat-viewport.js")).href);
const toolExecMod = await import(
  pathToFileURL(join(codingAgentDir, "dist/modes/interactive/components/tool-execution.js")).href
);

themeMod.initTheme(undefined, false);
const { AssistantMessageComponent, CustomMessageComponent, InteractiveMode, UserMessageComponent } = codingAgentMod;
const { ToolExecutionComponent } = toolExecMod;

const stripAnsi = (text) =>
  tuiMod?.stripTerminalSequences
    ? tuiMod.stripTerminalSequences(text)
    : text.replace(/\u001b\][^\u0007]*\u0007|\u001b\[[0-9;]*[a-zA-Z]/g, "");
const hasBoxChars = (s) => /[╭╮╰╯│]/.test(s);

const jiti = jitiLoader.createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": join(codingAgentDir, "dist/index.js"),
    ...(tuiDir ? { "@earendil-works/pi-tui": join(tuiDir, "dist/index.js") } : {}),
  },
  moduleCache: false,
});

const uiFactory = await jiti.import(join(root, "pi/extensions/ui/index.ts"), { default: true });
const { createSplitPaneController } = await jiti.import(join(root, "pi/extensions/ui/atelier/src/split-pane.ts"));
const { installedPackages } = await jiti.import(join(root, "pi/extensions/ui/panels.ts"));

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

// 记录宿主原始原型描述，核对 RPC 与 shutdown 干净还原。
const origUpdateDesc = Object.getOwnPropertyDescriptor(AssistantMessageComponent.prototype, "updateContent");
const origRenderDesc = Object.getOwnPropertyDescriptor(AssistantMessageComponent.prototype, "render");
const origAssistantMouseDesc = Object.getOwnPropertyDescriptor(AssistantMessageComponent.prototype, "handleMouse");
const origUserRenderDesc = Object.getOwnPropertyDescriptor(UserMessageComponent.prototype, "render");
const origUserInvalidateDesc = Object.getOwnPropertyDescriptor(UserMessageComponent.prototype, "invalidate");
const origUserMouseDesc = Object.getOwnPropertyDescriptor(UserMessageComponent.prototype, "handleMouse");
const origModeStatusDesc = Object.getOwnPropertyDescriptor(InteractiveMode.prototype, "setExtensionStatus");
const origModeWidgetDesc = Object.getOwnPropertyDescriptor(InteractiveMode.prototype, "setExtensionWidget");
const origAltMouseDesc = tuiMod?.TuiAltScreen
  ? Object.getOwnPropertyDescriptor(tuiMod.TuiAltScreen.prototype, "handleMouseEvent")
  : undefined;
const origAltSelDesc = tuiMod?.TuiAltScreen
  ? Object.getOwnPropertyDescriptor(tuiMod.TuiAltScreen.prototype, "handleSelectionMouseEvent")
  : undefined;
function findProtoWithMethod(ctor, method) {
  let proto = ctor?.prototype;
  while (proto && proto !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(proto, method)) return proto;
    proto = Object.getPrototypeOf(proto);
  }
  return undefined;
}
const tuiTermProto = tuiMod?.TuiAltScreen ? findProtoWithMethod(tuiMod.TuiAltScreen, "handleTerminalInput") : undefined;
const origTuiTermInputDesc = tuiTermProto
  ? Object.getOwnPropertyDescriptor(tuiTermProto, "handleTerminalInput")
  : undefined;
const origCustomRebuildDesc = Object.getOwnPropertyDescriptor(CustomMessageComponent.prototype, "rebuild");
const origContainerRenderDesc = tuiMod?.Container
  ? Object.getOwnPropertyDescriptor(tuiMod.Container.prototype, "render")
  : undefined;
const origMdTokenDesc = tuiMod?.Markdown
  ? Object.getOwnPropertyDescriptor(tuiMod.Markdown.prototype, "renderToken")
  : undefined;
const origMdListDesc = tuiMod?.Markdown
  ? Object.getOwnPropertyDescriptor(tuiMod.Markdown.prototype, "renderList")
  : undefined;
const origMdInlineDesc = tuiMod?.Markdown
  ? Object.getOwnPropertyDescriptor(tuiMod.Markdown.prototype, "renderInlineTokens")
  : undefined;

const sameDesc = (proto, key, orig) => {
  const cur = Object.getOwnPropertyDescriptor(proto, key);
  if (!orig) return cur === undefined;
  return (
    cur !== undefined &&
    cur.value === orig.value &&
    cur.get === orig.get &&
    cur.set === orig.set &&
    cur.writable === orig.writable &&
    cur.enumerable === orig.enumerable &&
    cur.configurable === orig.configurable
  );
};

const REGISTRY_SYM = Symbol.for("pi-zentui.prototype-patch-registry");
const allPrototypesRestored = () =>
  sameDesc(AssistantMessageComponent.prototype, "updateContent", origUpdateDesc) &&
  sameDesc(AssistantMessageComponent.prototype, "render", origRenderDesc) &&
  sameDesc(AssistantMessageComponent.prototype, "handleMouse", origAssistantMouseDesc) &&
  !(REGISTRY_SYM in AssistantMessageComponent.prototype) &&
  sameDesc(UserMessageComponent.prototype, "render", origUserRenderDesc) &&
  sameDesc(UserMessageComponent.prototype, "invalidate", origUserInvalidateDesc) &&
  sameDesc(UserMessageComponent.prototype, "handleMouse", origUserMouseDesc) &&
  !(REGISTRY_SYM in UserMessageComponent.prototype) &&
  sameDesc(InteractiveMode.prototype, "setExtensionStatus", origModeStatusDesc) &&
  sameDesc(InteractiveMode.prototype, "setExtensionWidget", origModeWidgetDesc) &&
  !(Symbol.for("agent-skills.render-dedupe") in InteractiveMode.prototype) &&
  (!tuiMod?.TuiAltScreen ||
    (sameDesc(tuiMod.TuiAltScreen.prototype, "handleMouseEvent", origAltMouseDesc) &&
      sameDesc(tuiMod.TuiAltScreen.prototype, "handleSelectionMouseEvent", origAltSelDesc) &&
      !(REGISTRY_SYM in tuiMod.TuiAltScreen.prototype))) &&
  (!tuiTermProto ||
    (sameDesc(tuiTermProto, "handleTerminalInput", origTuiTermInputDesc) &&
      !(REGISTRY_SYM in tuiTermProto))) &&
  sameDesc(CustomMessageComponent.prototype, "rebuild", origCustomRebuildDesc) &&
  !(REGISTRY_SYM in CustomMessageComponent.prototype) &&
  (!tuiMod?.Container ||
    (sameDesc(tuiMod.Container.prototype, "render", origContainerRenderDesc) &&
      !(REGISTRY_SYM in tuiMod.Container.prototype))) &&
  (!tuiMod?.Markdown ||
    (sameDesc(tuiMod.Markdown.prototype, "renderToken", origMdTokenDesc) &&
      sameDesc(tuiMod.Markdown.prototype, "renderList", origMdListDesc) &&
      sameDesc(tuiMod.Markdown.prototype, "renderInlineTokens", origMdInlineDesc) &&
      !(REGISTRY_SYM in tuiMod.Markdown.prototype)));

function createMockPi() {
  const handlers = new Map();
  const commands = new Map();
  const shortcuts = new Map();
  const toolRenderers = [];
  const registerToolCalls = [];
  const bus = new Map();

  const api = {
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(fn);
    },
    registerCommand(name, def) {
      commands.set(name, def);
    },
    registerShortcut(key, def) {
      shortcuts.set(key, def);
    },
    registerTool(def) {
      registerToolCalls.push(def?.name ?? "unknown");
    },
    registerToolRenderer(resolver) {
      toolRenderers.push(resolver);
    },
    sendUserMessage() {},
    appendEntry() {},
    setModel: async () => true,
    getThinkingLevel: () => "medium",
    setThinkingLevel() {},
    getActiveTools: () => ["read", "bash", "edit"],
    getAllTools: () => [{ name: "read" }, { name: "bash" }, { name: "edit" }],
    setActiveTools() {},
    events: {
      on(ch, fn) {
        if (!bus.has(ch)) bus.set(ch, new Set());
        bus.get(ch).add(fn);
        return () => bus.get(ch)?.delete(fn);
      },
      emit(ch, payload) {
        for (const fn of bus.get(ch) ?? []) fn(payload);
      },
    },
  };

  const emit = async (event, payload, ctx, { settleAgentEnd = true } = {}) => {
    for (const fn of handlers.get(event) ?? []) {
      await fn(payload, ctx);
    }
    if (event === "agent_end" && settleAgentEnd) {
      await emit("agent_settled", { type: "agent_settled", aborted: Boolean(payload?.aborted) }, ctx);
    }
  };

  const resolveToolRenderer = (name, base) => {
    let idx = 0;
    const step = () => (idx < toolRenderers.length ? toolRenderers[idx++](name, step) : base);
    return step();
  };

  const runCommand = async (name, args, ctx) => {
    const def = commands.get(name);
    if (!def?.handler) throw new Error(`missing command: ${name}`);
    return await def.handler(args, ctx);
  };

  return { api, emit, runCommand, commands, shortcuts, registerToolCalls, resolveToolRenderer };
}

function createFakeTui() {
  const overlayHandles = [];
  return {
    mode: "fullscreen",
    terminal: { columns: 100, rows: 36, showCursor() {}, write() {} },
    requestRender() {},
    invalidate() {},
    setLayoutRoot() {},
    hasOverlay: () => overlayHandles.length > 0,
    showOverlay(_comp) {
      const handle = { hide() {}, setHidden() {}, isHidden: () => false, focus() {}, unfocus() {}, isFocused: () => false, getBounds: () => undefined };
      overlayHandles.push(handle);
      return handle;
    },
    hideOverlay() {
      overlayHandles.pop();
    },
    copySelection: async (text) => text,
    inputListeners: new Set(),
  };
}

function makeCtx(mode) {
  const calls = { editorInstall: 0, editorClear: 0, footer: 0, status: 0, custom: 0, notices: [], selects: [] };
  const fakeTui = createFakeTui();
  const branch = [];
  const fakeTheme = new Proxy(themeMod.theme, {
    get(target, prop) {
      if (prop === "fg") return (_c, text) => text;
      if (prop === "bg") return (_c, text) => text;
      if (prop === "bold" || prop === "italic") return (text) => text;
      if (prop === "getBgAnsi") return () => "\u001b[48;5;236m";
      if (prop === "borderColor") return (text) => text;
      if (prop === "selectList") return {};
      return Reflect.get(target, prop);
    },
  });
  const fakeKeys = {
    matches: () => false,
    getKeys: () => [],
  };
  return {
    calls,
    fakeTui,
    branch,
    mode,
    hasUI: true,
    cwd: workDir,
    isIdle: () => true,
    isProjectTrusted: () => true,
    getContextUsage: () => ({ tokens: 12000, contextWindow: 200000, percent: 6 }),
    model: { id: "claude-opus-4-6", name: "Claude Opus", provider: "anthropic", contextWindow: 200000 },
    modelRegistry: { getAvailable: () => [], isUsingOAuth: () => false },
    sessionManager: {
      getBranch: () => branch,
      getEntries: () => branch,
      getSessionName: () => "host-test",
      getSessionFile: () => undefined,
      getSessionId: () => "host-test-session",
    },
    ui: {
      theme: fakeTheme,
      notify(msg, kind) {
        calls.notices.push({ msg, kind });
        if (kind === "error" || kind === "warning") console.log(`[ui:${kind}] ${msg}`);
      },
      async select(_title, items) {
        calls.selects.push(items);
        return items.find((item) => item.toLowerCase().startsWith("compact")) ?? items[0];
      },
      setStatus() { calls.status += 1; },
      setWidget() {},
      setEditorComponent(factory) {
        if (typeof factory === "function") {
          calls.editorInstall += 1;
          calls.editor = factory(fakeTui, fakeTheme, fakeKeys);
        } else {
          calls.editorClear += 1;
          calls.editor = undefined;
        }
      },
      setFooter(factory) {
        calls.footer += 1;
        if (typeof factory === "function") {
          factory(fakeTui, fakeTheme, {
            getGitBranch: () => "main",
            onBranchChange: () => () => {},
            getExtensionStatuses: () => new Map(),
          });
        }
      },
      onTerminalInput: () => () => {},
      custom: async (factory) => {
        calls.custom += 1;
        factory(fakeTui, fakeTheme, {}, () => {});
      },
    },
  };
}

try {
  const harness = createMockPi();
  uiFactory(harness.api);

  check("UI 扩展从未调用 registerTool", harness.registerToolCalls.length === 0, JSON.stringify(harness.registerToolCalls));
  check(
    "命令与快捷键注册无冲突（提供 /agents + alt+a，不注册 /subagents + ctrl+,）",
    harness.commands.has("agents") &&
      harness.shortcuts.has("alt+a") &&
      !harness.commands.has("subagents") &&
      !harness.shortcuts.has("ctrl+,"),
  );

  // ---- A. RPC 模式零副作用 ----
  const rpcCtx = makeCtx("rpc");
  await harness.emit("session_start", { reason: "startup" }, rpcCtx);
  check("RPC 模式零 setEditorComponent/setFooter/custom 调用", rpcCtx.calls.editorInstall === 0 && rpcCtx.calls.editorClear === 0 && rpcCtx.calls.footer === 0 && rpcCtx.calls.custom === 0);
  check(
    "RPC 模式不装 AssistantMessage/UserMessage/InteractiveMode/TuiAltScreen/Container 原型补丁",
    allPrototypesRestored(),
  );
  const upstreamDummy = { renderShell: "default", renderCall: () => ({ render: () => ["upstream"], invalidate() {} }) };
  check("RPC 模式 toolRenderer 直接透传 upstream", harness.resolveToolRenderer("bash", upstreamDummy) === upstreamDummy);

  // ---- B. TUI 同步启动 & 冻结只读防崩 & 混排流式消息 ----
  const tuiCtx = makeCtx("tui");
  await harness.emit("session_start", { reason: "startup" }, tuiCtx);
  check("TUI session_start 同步安装 composer (1) 与 footer (1)", tuiCtx.calls.editorInstall === 1 && tuiCtx.calls.footer === 1, JSON.stringify(tuiCtx.calls));

  // readonly string[] 防崩测试：冻结底层 render 输出数组
  const frozenProbe = new AssistantMessageComponent({ role: "assistant", content: [{ type: "thinking", thinking: "freeze test" }, { type: "text", text: "ok" }] }, true);
  // 包装父类 Container.prototype.render 临时返回 frozen array 模拟 Pi 1.6 只读缓存
  const containerProto = Object.getPrototypeOf(AssistantMessageComponent.prototype);
  const savedContainerRender = containerProto.render;
  let freezeSafe = false;
  try {
    containerProto.render = function (w) {
      return Object.freeze([...savedContainerRender.call(this, w)]);
    };
    const outFrozen = frozenProbe.render(80);
    freezeSafe = Array.isArray(outFrozen) && outFrozen.length > 0;
  } finally {
    containerProto.render = savedContainerRender;
  }
  check("Pi 1.6 Object.freeze(render()) 只读数组不崩", freezeSafe);

  // 实时流式原地 content.push(...) + thinking+text+toolCall 混排
  await harness.emit("agent_start", {}, tuiCtx);
  const streamMsg = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "first step" }],
  };
  const msgComp = new AssistantMessageComponent(streamMsg, true);
  msgComp.updateContent(streamMsg, true);
  const r1 = msgComp.render(80).map(stripAnsi);
  check("流式初始渲染显示 ◇ Thinking 且无原生 Thinking...", r1.some((l) => l.includes("◇ Thinking")) && !r1.some((l) => l.includes("Thinking...")), JSON.stringify(r1));

  // 原地 push 更多思考 + 正文 + toolCall
  streamMsg.content.push({ type: "thinking", thinking: "second step" });
  streamMsg.content.push({ type: "text", text: "Answer middle paragraph" });
  streamMsg.content.push({ type: "toolCall", id: "call-1", name: "read", arguments: { path: "README.md", offset: 1, limit: 20 } });
  await harness.emit("message_update", { message: streamMsg, assistantMessageEvent: { type: "thinking_delta" } }, tuiCtx);
  msgComp.updateContent(streamMsg, false);
  await harness.emit("agent_end", {}, tuiCtx);

  const r2 = msgComp.render(80).map(stripAnsi);
  const thoughtRow = r2.findIndex((l) => l.includes("◇ Thought"));
  check("混排消息同时保留 ◇ Thought 与正文且无框线", thoughtRow >= 0 && r2.some((l) => l.includes("Answer middle paragraph")) && !r2.some((l) => l.includes("Thinking...")) && !r2.some(hasBoxChars), JSON.stringify(r2));

  // 点击 ◇ Thought 标题行展开/收起，再点正文任意行直接收起（press 返回 undefined 不阻断划词）
  const pressOnHeader = msgComp.handleMouse({ type: "press", x: 1, y: thoughtRow, width: 80, height: r2.length, button: "left" });
  const clickRes = msgComp.handleMouse({ type: "click", x: 1, y: thoughtRow, width: 80, height: r2.length, button: "left" });
  const r3 = msgComp.render(80).map(stripAnsi);
  check("点击思考标题行展开两段缩进思考正文", pressOnHeader === undefined && clickRes?.render === true && r3.some((l) => l.includes("  first step")) && r3.some((l) => l.includes("  second step")) && !r3.some(hasBoxChars), JSON.stringify(r3));

  const bodyThoughtRow = r3.findIndex((l) => l.includes("  second step"));
  const pressOnBody = msgComp.handleMouse({ type: "press", x: 2, y: bodyThoughtRow, width: 80, height: r3.length, button: "left" });
  const clickOnBody = msgComp.handleMouse({ type: "click", x: 2, y: bodyThoughtRow, width: 80, height: r3.length, button: "left" });
  const rCollapsedByBody = msgComp.render(80).map(stripAnsi);
  check("点击思考正文任意行直接收起且 press 不拦截选区", pressOnBody === undefined && clickOnBody?.render === true && rCollapsedByBody.some((l) => l.includes("◇ Thought (3 lines) ▸")) && !rCollapsedByBody.some((l) => l.includes("  second step")), JSON.stringify({ pressOnBody, clickOnBody, rCollapsedByBody }));
  // 恢复一次单条展开覆盖以测试下方 Ctrl+T 往返清理
  msgComp.handleMouse({ type: "click", x: 1, y: thoughtRow, width: 80, height: rCollapsedByBody.length, button: "left" });

  // >= 6 行长思考展示底部 "▴ 收起思考" 且点击正文/底部提示均可收起
  const longThinkMsg = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: Array.from({ length: 7 }, (_, i) => `中文长思考第${i + 1}行内容`).join("\n") },
      { type: "text", text: "最终回答正文" },
    ],
  };
  const longThinkComp = new AssistantMessageComponent(longThinkMsg, true);
  const ltCollapsed = longThinkComp.render(80).map(stripAnsi);
  const ltHeaderRow = ltCollapsed.findIndex((l) => l.includes("◇ Thought"));
  longThinkComp.handleMouse({ type: "click", x: 1, y: ltHeaderRow, width: 80, height: ltCollapsed.length, button: "left" });
  const ltExpanded = longThinkComp.render(80).map(stripAnsi);
  const ltFooterRow = ltExpanded.findIndex((l) => l.includes("▴ 收起思考"));
  const ltClickFooter = longThinkComp.handleMouse({ type: "click", x: 2, y: ltFooterRow, width: 80, height: ltExpanded.length, button: "left" });
  const ltReCollapsed = longThinkComp.render(80).map(stripAnsi);
  check("长思考展开附带底部收起提示且点击收起", ltFooterRow > 0 && ltClickFooter?.render === true && ltReCollapsed.some((l) => l.includes("◇ Thought (7 lines) ▸")), JSON.stringify({ ltFooterRow, ltReCollapsed }));

  // Ctrl+T (setHideThinkingBlock) / invalidate() / 同签名重复 updateContent 不丢思考且不双份渲染
  const ctrlTMsg = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "step alpha\nstep beta" }, { type: "text", text: "Visible final answer" }],
  };
  const ctrlComp = new AssistantMessageComponent(ctrlTMsg, true);
  ctrlComp.updateContent(ctrlTMsg, false);
  ctrlComp.setHideThinkingBlock(false);
  ctrlComp.invalidate();
  ctrlComp.updateContent(ctrlTMsg, false);
  const rCtrlT = ctrlComp.render(80).map(stripAnsi);
  const alphaCount = rCtrlT.filter((l) => l.includes("step alpha")).length;
  check(
    "Ctrl+T / invalidate / 重复 updateContent 保持思考块单份展开且不丢失",
    rCtrlT.some((l) => l.includes("◇ Thought (2 lines) ▾")) && alphaCount === 1 && rCtrlT.some((l) => l.includes("Visible final answer")),
    JSON.stringify({ alphaCount, rCtrlT }),
  );
  // 全局 Ctrl+T 切回隐藏后，不再保留旧的局部展开覆盖
  msgComp.setHideThinkingBlock(false);
  msgComp.setHideThinkingBlock(true);
  const rAfterRoundtrip = msgComp.render(80).map(stripAnsi);
  check("Ctrl+T 往返切换后旧单条展开覆盖自动清理", rAfterRoundtrip.some((l) => l.includes("◇ Thought (3 lines) ▸")) && !rAfterRoundtrip.some((l) => l.includes("  first step")), JSON.stringify(rAfterRoundtrip));

  // Retry/queued recovery must keep the same activity group live across low-level agent_end.
  await harness.emit("before_agent_start", { messageType: "user", prompt: "retry tool" }, tuiCtx);
  await harness.emit("agent_start", {}, tuiCtx);
  const retryMsg = {
    role: "assistant",
    id: "retry-run-1",
    timestamp: 2001,
    content: [
      { type: "thinking", thinking: "first attempt" },
      { type: "toolCall", id: "retry-call-1", name: "read", arguments: { path: "a.ts" } },
    ],
  };
  const retryComp = new AssistantMessageComponent(retryMsg, true);
  await harness.emit("message_update", { message: retryMsg }, tuiCtx);
  retryComp.updateContent(retryMsg, false);
  await harness.emit("tool_execution_start", { toolCallId: "retry-call-1", toolName: "read", args: { path: "a.ts" } }, tuiCtx);
  await harness.emit("tool_execution_end", { toolCallId: "retry-call-1", toolName: "read", result: { content: [{ type: "text", text: "invalid args" }] }, isError: true }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx, { settleAgentEnd: false });
  await harness.emit("agent_start", {}, tuiCtx);
  const retryMsg2 = {
    role: "assistant",
    id: "retry-run-2",
    timestamp: 2002,
    content: [
      { type: "thinking", thinking: "retry attempt" },
      { type: "toolCall", id: "retry-call-2", name: "read", arguments: { path: "a.ts" } },
    ],
  };
  await harness.emit("message_update", { message: retryMsg2 }, tuiCtx);
  await harness.emit("tool_execution_start", { toolCallId: "retry-call-2", toolName: "read", args: { path: "a.ts" } }, tuiCtx);
  await harness.emit("tool_execution_end", { toolCallId: "retry-call-2", toolName: "read", result: { content: [{ type: "text", text: "ok" }] }, isError: false }, tuiCtx);
  const retryRunning = retryComp.render(80).map(stripAnsi);
  check(
    "agent_end 后自动重试期间旧工具组仍显示 Running",
    retryRunning.some((line) => line.includes("Running")) && !retryRunning.some((line) => line.includes("Done (")),
    JSON.stringify(retryRunning),
  );
  await harness.emit("agent_end", {}, tuiCtx);
  const originalTheme = tuiCtx.ui.theme;
  const oneDarkTheme = themeMod.loadThemeFromPath(join(root, "pi/themes/onedark.json"));
  tuiCtx.ui.theme = oneDarkTheme;
  const retryDoneRaw = retryComp.render(80);
  tuiCtx.ui.theme = originalTheme;
  const retryDone = retryDoneRaw.map(stripAnsi);
  const errorColor = oneDarkTheme.fg("error", "x").match(/\u001b\[[0-9;]*m/)?.[0];
  const retryGroupHeader = retryDoneRaw.find((line) => stripAnsi(line).includes("Done ("));
  check(
    "最终结算后的 Done 组头不使用错误红色",
    retryDone.some((line) => line.includes("Done (")) &&
      !retryDone.some((line) => line.includes("✗") || line.includes("failed")) &&
      Boolean(errorColor) && !retryGroupHeader?.includes(errorColor),
    JSON.stringify({ retryDone, retryGroupHeader, errorColor }),
  );

  await harness.emit("before_agent_start", { messageType: "user", prompt: "failed anchor tool" }, tuiCtx);
  await harness.emit("agent_start", {}, tuiCtx);
  themeMod.setThemeInstance(oneDarkTheme);
  const failedAnchorOriginalTheme = tuiCtx.ui.theme;
  tuiCtx.ui.theme = oneDarkTheme;
  const failedAnchorTool = new ToolExecutionComponent(
    "read",
    "failed-anchor-call",
    { path: "a.ts" },
    { outputPad: 0 },
    harness.resolveToolRenderer("read", undefined),
    { requestRender() {} },
    workDir,
  );
  failedAnchorTool.updateResult({ content: [{ type: "text", text: "failed" }], isError: true }, false);
  await harness.emit("tool_execution_start", { toolCallId: "failed-anchor-call", toolName: "read", args: { path: "a.ts" } }, tuiCtx);
  await harness.emit("tool_execution_end", { toolCallId: "failed-anchor-call", toolName: "read", result: { content: [{ type: "text", text: "failed" }] }, isError: true }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx);
  const failedAnchorRaw = failedAnchorTool.render(80);
  const failedAnchorHeader = failedAnchorRaw.find((line) => stripAnsi(line).includes("Done ("));
  const errorBackground = oneDarkTheme.getBgAnsi("toolErrorBg");
  const dimColor = oneDarkTheme.fg("dim", "x").match(/\u001b\[[0-9;]*m/)?.[0];
  check(
    "失败工具作为组锚点时 Done 组头保持中性色",
    Boolean(failedAnchorHeader) && Boolean(dimColor) && failedAnchorHeader?.includes(dimColor) &&
      !failedAnchorHeader?.includes(errorColor) &&
      Boolean(errorBackground) && !failedAnchorHeader?.includes(errorBackground),
    JSON.stringify({ failedAnchorHeader, errorColor, errorBackground }),
  );
  failedAnchorTool.handleMouse({ type: "click", x: 0, y: 1, width: 80, height: 4, button: "left" });
  const failedAnchorExpanded = failedAnchorTool.render(80);
  const failedToolRow = failedAnchorExpanded.find((line) => stripAnsi(line).includes("Read a.ts"));
  check(
    "展开后失败仍只在对应工具行显示红色",
    Boolean(failedToolRow) && stripAnsi(failedToolRow).includes("✗") && failedToolRow.includes(errorColor),
    JSON.stringify(failedToolRow),
  );
  tuiCtx.ui.theme = failedAnchorOriginalTheme;
  themeMod.initTheme(undefined, false);

  await harness.emit("before_agent_start", { messageType: "user", prompt: "compact and continue" }, tuiCtx);
  await harness.emit("agent_start", {}, tuiCtx);
  const compactionUi = { requestRender() {} };
  const completeTool = async (toolName, toolCallId, args, text) => {
    const tool = new ToolExecutionComponent(
      toolName,
      toolCallId,
      args,
      { outputPad: 0 },
      harness.resolveToolRenderer(toolName, undefined),
      compactionUi,
      workDir,
    );
    tool.updateResult({ content: [{ type: "text", text }] }, false);
    await harness.emit("tool_execution_start", { toolCallId, toolName, args }, tuiCtx);
    await harness.emit("tool_execution_end", { toolCallId, toolName, result: { content: [{ type: "text", text }] }, isError: false }, tuiCtx);
    return tool;
  };
  const preCompactTool = await completeTool("read", "pre-compact-call", { path: "a.ts" }, "before");
  await harness.emit("session_before_compact", {}, tuiCtx);
  await harness.emit("session_compact", {}, tuiCtx);
  const postCompactTool = await completeTool("bash", "post-compact-call", { command: "echo after" }, "after");
  const preCompactRunning = preCompactTool.render(80).map(stripAnsi);
  const postCompactRunning = postCompactTool.render(80).map(stripAnsi);
  check(
    "实时 compaction 切开活动组但两侧都保持 Running",
    preCompactRunning.some((line) => line.includes("Running (read 1)")) &&
      postCompactRunning.some((line) => line.includes("Running (bash 1)")),
    JSON.stringify({ preCompactRunning, postCompactRunning }),
  );
  await harness.emit("agent_end", {}, tuiCtx);
  const preCompactDone = preCompactTool.render(80).map(stripAnsi);
  const postCompactDone = postCompactTool.render(80).map(stripAnsi);
  check(
    "实时 compaction 两侧组在 Agent 最终结算后分别 Done",
    preCompactDone.some((line) => line.includes("Done (read 1)")) &&
      postCompactDone.some((line) => line.includes("Done (bash 1)")),
    JSON.stringify({ preCompactDone, postCompactDone }),
  );

  await harness.emit("before_agent_start", { messageType: "user", prompt: "queue follow-up" }, tuiCtx);
  await harness.emit("agent_start", {}, tuiCtx);
  const beforeQueuedUser = await completeTool("read", "before-queued-user", { path: "a.ts" }, "first turn");
  await harness.emit("message_end", { message: { role: "user", content: "steering continuation" } }, tuiCtx);
  const afterQueuedUser = await completeTool("bash", "after-queued-user", { command: "echo follow-up" }, "continued");
  const beforeQueuedRunning = beforeQueuedUser.render(80).map(stripAnsi);
  const afterQueuedRunning = afterQueuedUser.render(80).map(stripAnsi);
  check(
    "运行中的排队用户消息切开工具组但旧组仍保持 Running",
    beforeQueuedRunning.some((line) => line.includes("Running (read 1)")) &&
      afterQueuedRunning.some((line) => line.includes("Running (bash 1)")),
    JSON.stringify({ beforeQueuedRunning, afterQueuedRunning }),
  );
  await harness.emit("agent_end", {}, tuiCtx);
  const beforeQueuedDone = beforeQueuedUser.render(80).map(stripAnsi);
  const afterQueuedDone = afterQueuedUser.render(80).map(stripAnsi);
  check(
    "排队消息前后两组仅在 Agent 最终结算后分别 Done",
    beforeQueuedDone.some((line) => line.includes("Done (read 1)")) &&
      afterQueuedDone.some((line) => line.includes("Done (bash 1)")),
    JSON.stringify({ beforeQueuedDone, afterQueuedDone }),
  );

  // ---- C. ToolExecutionComponent 真实宿主内置 bash/read 分组折叠与点击 + 单工具点开 + Ctrl+O upstream 复用 ----
  const fakeUi = { requestRender() {} };
  const realReadDef = codingAgentMod.createReadToolDefinition(workDir);
  const realBashDef = codingAgentMod.createBashToolDefinition(workDir);
  const readDef = harness.resolveToolRenderer("read", realReadDef);
  const bashDef = harness.resolveToolRenderer("bash", realBashDef);
  const tcRead = new ToolExecutionComponent("read", "call-r1", { path: "README.md", offset: 1, limit: 15 }, { outputPad: 0 }, readDef, fakeUi, workDir);
  const tcBash = new ToolExecutionComponent("bash", "call-b1", { command: "echo hi" }, { outputPad: 0 }, bashDef, fakeUi, workDir);
  tcRead.updateResult({ content: [{ type: "text", text: "read-out-1\nread-out-2" }], isError: false, durationMs: 10 }, false);
  tcBash.updateResult({ content: [{ type: "text", text: "bash-out-1\nbash-out-2" }], isError: false, durationMs: 8 }, false);
  await harness.emit("tool_execution_end", { toolCallId: "call-r1", toolName: "read", result: { content: [{ type: "text", text: "read-out-1\nread-out-2" }] }, isError: false }, tuiCtx);
  await harness.emit("tool_execution_end", { toolCallId: "call-b1", toolName: "bash", result: { content: [{ type: "text", text: "bash-out-1\nbash-out-2" }] }, isError: false }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx);
  tcRead.invalidate();
  tcBash.invalidate();

  const collapsedAnchor = tcRead.render(80).map(stripAnsi);
  const collapsedSibling = tcBash.render(80).map(stripAnsi);
  check("工具组默认折叠为单行 Done 摘要且兄弟项隐藏", collapsedAnchor.some((l) => l.includes("Done (read 1 · bash 1) ▸")) && collapsedSibling.length === 0 && !collapsedAnchor.some(hasBoxChars), JSON.stringify({ collapsedAnchor, collapsedSibling }));

  // 点击组摘要 → 展开列表（且此时 bash 输出仍未展开），再点击 bash 行 → 单独展开 bash 输出，再点击 Read 行独立展开 Read，最后点底部 [↑ Collapse] 收起整组
  const pressOnGroup = tcRead.handleMouse({ type: "press", x: 1, y: 1, width: 80, height: collapsedAnchor.length, button: "left" });
  const toolClick = tcRead.handleMouse({ type: "click", x: 1, y: 1, width: 80, height: collapsedAnchor.length, button: "left" });
  const expandedAnchor = tcRead.render(80).map(stripAnsi);
  const expandedSibling = tcBash.render(80).map(stripAnsi);
  check(
    "点击工具摘要展组清单、带 ▸ 且不提前展输出",
    pressOnGroup === undefined &&
      Boolean(toolClick) &&
      expandedAnchor.some((l) => l.includes("Read README.md (1-15)") && l.includes("· 10ms") && l.includes("▸")) &&
      expandedSibling.some((l) => l.includes("$ echo hi") && l.includes("▸")) &&
      !expandedSibling.some((l) => l.includes("bash-out-1")) &&
      !expandedAnchor.some(hasBoxChars),
    JSON.stringify({ pressOnGroup, expandedAnchor, expandedSibling }),
  );

  // 点击 bash 摘要行（y=1）单独展开 bash 输出；read 仍维持 ▸
  const bashRow = expandedSibling.findIndex((l) => l.includes("$ echo hi"));
  tcBash.handleMouse({ type: "click", x: 2, y: bashRow, width: 80, height: expandedSibling.length, button: "left" });
  const bashItemExpanded = tcBash.render(80).map(stripAnsi);
  const readUnchanged = tcRead.render(80).map(stripAnsi);
  const outLineRow = bashItemExpanded.findIndex((l) => l.includes("bash-out-1"));
  tcBash.handleMouse({ type: "click", x: 2, y: outLineRow, width: 80, height: bashItemExpanded.length, button: "left" });
  const bashStayedAfterOutClick = tcBash.render(80).map(stripAnsi).some((l) => l.includes("bash-out-1")) && tcBash.expanded === false;
  check(
    "点击 Bash 摘要行单独展开输出（Read 保持 ▸），点输出正文不误收起",
    outLineRow >= 0 &&
      bashItemExpanded.some((l) => l.includes("▾")) &&
      bashItemExpanded.some((l) => l.includes("bash-out-2")) &&
      readUnchanged.some((l) => l.includes("Read README.md (1-15)") && l.includes("▸")) &&
      bashStayedAfterOutClick,
    JSON.stringify({ bashItemExpanded, readUnchanged, bashStayedAfterOutClick }),
  );

  // 独立展开 Read，再关回 Bash，最后点底部 [↑ Collapse] 收起整组并清空两者展开态
  const readRow = readUnchanged.findIndex((l) => l.includes("Read README.md"));
  tcRead.handleMouse({ type: "click", x: 2, y: readRow, width: 80, height: readUnchanged.length, button: "left" });
  const readItemExpanded = tcRead.render(80).map(stripAnsi);
  check(
    "点击 Read 摘要行也独立展开文件内容",
    readItemExpanded.some((l) => l.includes("read-out-1")) &&
      readItemExpanded.some((l) => l.includes("Read README.md (1-15)") && l.includes("▾")),
    JSON.stringify(readItemExpanded),
  );

  // 点击 bash 摘要行再关回，然后点底部 [↑ Collapse] 收起整组
  tcBash.handleMouse({ type: "click", x: 2, y: bashRow, width: 80, height: bashItemExpanded.length, button: "left" });
  const bashToggledOff = tcBash.render(80).map(stripAnsi);
  const bottomCollapseRow = bashToggledOff.findIndex((l) => l.includes("[↑ Collapse]"));
  tcBash.handleMouse({ type: "click", x: 2, y: bottomCollapseRow, width: 80, height: bashToggledOff.length, button: "left" });
  const afterGroupCollapseAnchor = tcRead.render(80).map(stripAnsi);
  const afterGroupCollapseSibling = tcBash.render(80).map(stripAnsi);
  check(
    "再次点击 Bash 行收起单项，点底部 [↑ Collapse] 收起整组",
    !bashToggledOff.some((l) => l.includes("bash-out-1")) &&
      bottomCollapseRow >= 0 &&
      afterGroupCollapseAnchor.some((l) => l.includes("Done (read 1 · bash 1) ▸")) &&
      afterGroupCollapseSibling.length === 0,
    JSON.stringify({ bashToggledOff, afterGroupCollapseAnchor, afterGroupCollapseSibling }),
  );

  // 单工具组一键直达输出：点一次 Done (bash 1) ▸ 立即展开输出
  await harness.emit("before_agent_start", {}, tuiCtx);
  const tcSolo = new ToolExecutionComponent("bash", "call-solo", { command: "pwd" }, { outputPad: 0 }, bashDef, fakeUi, workDir);
  tcSolo.updateResult({ content: [{ type: "text", text: "solo-out-1\nsolo-out-2" }], isError: false, durationMs: 4 }, false);
  await harness.emit("tool_execution_end", { toolCallId: "call-solo", toolName: "bash", result: { content: [{ type: "text", text: "solo-out-1\nsolo-out-2" }] }, isError: false }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx);
  tcSolo.invalidate();
  const soloCollapsed = tcSolo.render(80).map(stripAnsi);
  tcSolo.handleMouse({ type: "click", x: 1, y: 1, width: 80, height: soloCollapsed.length, button: "left" });
  const soloExpanded = tcSolo.render(80).map(stripAnsi);
  check(
    "单工具组点一次即直接展开工具输出",
    soloExpanded.some((l) => l.includes("$ pwd") && l.includes("▾")) && soloExpanded.some((l) => l.includes("solo-out-1")),
    JSON.stringify(soloExpanded),
  );

  // Ctrl+O (setExpanded(true)): 隔离 upstream lastComponent（模拟 builtin setText/clear）不抛错、不双份标题、点 row 1 收起
  let userTurn2 = true;
  if (userTurn2) await harness.emit("before_agent_start", {}, tuiCtx);
  const upstreamStateful = {
    renderCall(_args, _theme, ctx) {
      if (ctx.lastComponent) {
        ctx.lastComponent.setText("upstream edit a.ts");
        return ctx.lastComponent;
      }
      return { t: "upstream edit a.ts", setText(s) { this.t = s; }, render() { return [this.t]; }, invalidate() {} };
    },
    renderResult(_res, _opts, _theme, ctx) {
      if (ctx.lastComponent) {
        ctx.lastComponent.clear();
        return ctx.lastComponent;
      }
      return { clear() {}, render() { return ["diff +1 -1"]; }, invalidate() {} };
    },
  };
  const statefulDef = harness.resolveToolRenderer("edit", upstreamStateful);
  const tcStateful = new ToolExecutionComponent("edit", "call-e1", { path: "a.ts", oldText: "1", newText: "2\n3" }, { outputPad: 0 }, statefulDef, fakeUi, workDir);
  tcStateful.updateResult({ content: [{ type: "text", text: "ok" }], isError: false }, false);
  await harness.emit("tool_execution_end", { toolCallId: "call-e1", toolName: "edit", result: { content: [{ type: "text", text: "ok" }] }, isError: false }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx);
  tcStateful.setExpanded(true);
  const statefulExpanded = tcStateful.render(80).map(stripAnsi);
  check(
    "Ctrl+O setExpanded(true) 隔离 upstream lastComponent 且不重复输出 Edit 摘要行",
    statefulExpanded.some((l) => l.includes("upstream edit a.ts")) &&
      statefulExpanded.some((l) => l.includes("diff +1 -1")) &&
      !statefulExpanded.some((l) => l.includes("✓ Edit a.ts")),
    JSON.stringify(statefulExpanded),
  );
  // 点击 row 2 call 内容行与 renderResult 输出行均不误收起，点击 row 1 [↑ Collapse] 才收起
  tcStateful.handleMouse({ type: "click", x: 1, y: 2, width: 80, height: statefulExpanded.length, button: "left" });
  const stayedAfterCallClick = tcStateful.expanded === true;
  const resultRow = statefulExpanded.findIndex((l) => l.includes("diff +1 -1"));
  tcStateful.handleMouse({ type: "press", x: 1, y: resultRow, width: 80, height: statefulExpanded.length, button: "left" });
  tcStateful.handleMouse({ type: "click", x: 1, y: resultRow, width: 80, height: statefulExpanded.length, button: "left" });
  const stayedAfterResultClick = tcStateful.expanded === true;
  tcStateful.handleMouse({ type: "press", x: 1, y: 1, width: 80, height: statefulExpanded.length, button: "left" });
  tcStateful.handleMouse({ type: "click", x: 1, y: 1, width: 80, height: statefulExpanded.length, button: "left" });
  check("点 call/result 正文行均保持展开、点 [↑ Collapse] 收起", stayedAfterCallClick && stayedAfterResultClick && resultRow > 2 && tcStateful.expanded === false, JSON.stringify({ stayedAfterCallClick, stayedAfterResultClick, resultRow, expanded: tcStateful.expanded }));

  // 无自定义 renderResult 的扩展工具在 Ctrl+O (setExpanded(true)) 下展示文本结果且点击正文不误收起
  const customDef = harness.resolveToolRenderer("custom_mcp", undefined);
  const tcCustom = new ToolExecutionComponent("custom_mcp", "call-m1", { query: "abc" }, { outputPad: 0 }, customDef, fakeUi, workDir);
  tcCustom.updateResult({ content: [{ type: "text", text: "custom fallback line" }], isError: false }, false);
  await harness.emit("tool_execution_end", { toolCallId: "call-m1", toolName: "custom_mcp", result: { content: [{ type: "text", text: "custom fallback line" }] }, isError: false }, tuiCtx);
  await harness.emit("agent_end", {}, tuiCtx);
  tcCustom.setExpanded(true);
  const customExpanded = tcCustom.render(80).map(stripAnsi);
  const customResRow = customExpanded.findIndex((l) => l.includes("custom fallback line"));
  tcCustom.handleMouse({ type: "click", x: 1, y: customResRow, width: 80, height: customExpanded.length, button: "left" });
  check("无 renderResult 扩展工具在 Ctrl+O 展开显示缩进结果且点击正文不误收起", customResRow >= 0 && tcCustom.expanded === true, JSON.stringify({ customResRow, customExpanded, expanded: tcCustom.expanded }));

  // 缺失 usage 的错误消息不触发 tps TypeError
  let tpsSafe = true;
  try {
    await harness.emit("message_end", { message: { role: "assistant", content: [], stopReason: "error" } }, tuiCtx);
  } catch {
    tpsSafe = false;
  }
  check("缺失 usage 的错误助手消息不抛 TypeError", tpsSafe);

  // ---- D. UserMessageComponent ❯ You 顶栏、复制清洗与多宽度缩放无溢出扫描 ----
  const userComp = new UserMessageComponent("hello user prompt\nsecond line", undefined, 0);
  const userLines = userComp.render(80).map(stripAnsi);
  const cleanedUser = await tuiCtx.fakeTui.copySelection(userLines.map((l) => l.trimEnd()).join("\n"));
  check("UserMessageComponent 带 ❯ You 顶栏、无 │ 且拖拽复制还原本意", userLines[0].startsWith("❯ You") && !userLines.some(hasBoxChars) && cleanedUser === "hello user prompt\nsecond line", JSON.stringify({ userLines, cleanedUser }));

  // 验证连续缩放宽度 [24, 28, 36, 48, 64, 80, 120] 下所有组件每行 visibleWidth <= width 且无框线
  const widthOf = tuiMod?.visibleWidth ?? ((s) => stripAnsi(s).length);
  const widthSweepEditor = tuiCtx.calls.editor;
  widthSweepEditor?.setText?.(Array.from({ length: 12 }, (_, i) => `输入缩放测试第${i + 1}行 with English words`).join("\n"));
  longThinkComp.handleMouse({ type: "click", x: 1, y: ltHeaderRow, width: 80, height: ltCollapsed.length, button: "left" });
  const longUserComp = new UserMessageComponent("多宽度测试用户消息：包含较长的中文内容和 English tokens，检查边界线条是否乱。", undefined, 0);
  const widthOverflow = [];
  for (const w of [24, 28, 36, 48, 64, 80, 120]) {
    const groups = [
      ["editor", widthSweepEditor?.render(w) ?? []],
      ["user", longUserComp.render(w)],
      ["assistant", longThinkComp.render(w)],
      ["soloTool", tcSolo.render(w)],
      ["ctrlOTool", tcStateful.render(w)],
    ];
    for (const [label, rows] of groups) {
      for (const row of rows) {
        const vw = widthOf(row);
        if (vw > w || hasBoxChars(stripAnsi(row))) {
          widthOverflow.push({ w, label, vw, plain: stripAnsi(row) });
        }
      }
    }
  }
  check("多宽度连续缩放 (24..120) 全组件每行 <= width 且零框线", widthOverflow.length === 0, JSON.stringify(widthOverflow.slice(0, 3)));

  // split-pane 调整侧栏宽度复用 ScrollView、更新 basis 并强制重绘
  const altScreen = new tuiMod.TuiAltScreen({
    columns: 120,
    rows: 36,
    write() {},
    showCursor() {},
    hideCursor() {},
    start() {},
    stop() {},
    onInput() { return () => {}; },
  }, false);
  let rootInvalidations = 0;
  let sidebarInvalidations = 0;
  let forceRenders = 0;
  const origRoot = { render: () => ["main"], invalidate() { rootInvalidations += 1; } };
  const sidebarComp = { render: () => ["side"], invalidate() { sidebarInvalidations += 1; } };
  altScreen.setLayoutRoot(origRoot);
  const baseRequestRender = altScreen.requestRender.bind(altScreen);
  altScreen.requestRender = (force) => {
    if (force === true) forceRenders += 1;
    return baseRequestRender(force);
  };
  const split = createSplitPaneController({ initialWidth: 44 });
  split.attach(altScreen);
  split.show();
  altScreen.showOverlay(sidebarComp, split.overlayOptions());
  const rootBeforeResize = altScreen.layoutRoot;
  const scrollViewBefore = rootBeforeResize?.entries?.[1]?.component;
  rootInvalidations = 0;
  sidebarInvalidations = 0;
  forceRenders = 0;
  split.setSidebarWidth(54);
  const basisAfter = altScreen.layoutRoot?.entries?.[1]?.basis;
  check(
    "split-pane 调整侧栏宽度复用 ScrollView/splitRoot、更新 basis 并触发 invalidate + requestRender(true)",
    altScreen.layoutRoot === rootBeforeResize &&
      altScreen.layoutRoot?.entries?.[1]?.component === scrollViewBefore &&
      basisAfter === 54 &&
      rootInvalidations >= 1 &&
      sidebarInvalidations >= 1 &&
      forceRenders >= 1,
    JSON.stringify({ sameRoot: altScreen.layoutRoot === rootBeforeResize, basisAfter, rootInvalidations, sidebarInvalidations, forceRenders }),
  );
  split.dispose();

  // ---- E. 未配置 style 的老 editor 配置直接继承 opencode-copy-friendly / framed-copy-friendly ----
  writeFileSync(
    join(agentDir, "agent-skills-editor.json"),
    JSON.stringify({ components: { editor: { modelLabel: "name" }, userMessages: { colorSource: "theme" } } }),
  );
  await harness.emit("session_shutdown", {}, tuiCtx);
  await harness.emit("session_start", { reason: "legacy-defaults" }, tuiCtx);
  const legacyEditorLines = (tuiCtx.calls.editor?.render(80) ?? []).map(stripAnsi);
  const legacyUserLines = new UserMessageComponent("legacy default check", undefined, 0).render(80).map(stripAnsi);
  check(
    "未写 style 的历史配置默认采用 opencode-copy-friendly 与 ❯ You 用户消息",
    legacyEditorLines[0]?.startsWith("─") &&
      legacyEditorLines.some((l) => l.startsWith(" Claude Opus")) &&
      legacyUserLines[0]?.startsWith("❯ You") &&
      !legacyEditorLines.some(hasBoxChars) &&
      !legacyUserLines.some(hasBoxChars),
    JSON.stringify({ legacyEditorLines: legacyEditorLines.slice(0, 6), legacyUserTop: legacyUserLines[0] }),
  );

  // ---- F. session_shutdown -> session_start 周期重装 ----
  await harness.emit("session_shutdown", {}, tuiCtx);
  check(
    "session_shutdown 还原 AssistantMessage/UserMessage/InteractiveMode/TuiAltScreen/Container/Markdown 原型",
    allPrototypesRestored(),
  );
  const detachedComp = new AssistantMessageComponent({ role: "assistant", content: [{ type: "thinking", thinking: "after shutdown" }] }, true);
  check("shutdown 后卸载干净（恢复原生 Thinking...）", detachedComp.render(80).map(stripAnsi).some((l) => l.includes("Thinking...")));

  await harness.emit("session_start", { reason: "reload" }, tuiCtx);
  const reloadedComp = new AssistantMessageComponent({ role: "assistant", content: [{ type: "thinking", thinking: "after reload" }, { type: "text", text: "reloaded ok" }] }, true);
  const rReload = reloadedComp.render(80).map(stripAnsi);
  check(
    "reload 后补丁重装成功（含 InteractiveMode），0 条原生 Thinking... 泄漏",
    tuiCtx.calls.editorInstall === 3 &&
      tuiCtx.calls.editorClear === 2 &&
      rReload.some((l) => l.includes("◇ Thought")) &&
      !rReload.some((l) => l.includes("Thinking...")) &&
      Object.getOwnPropertyDescriptor(InteractiveMode.prototype, "setExtensionStatus")?.value !== origModeStatusDesc?.value &&
      Object.getOwnPropertyDescriptor(InteractiveMode.prototype, "setExtensionWidget")?.value !== origModeWidgetDesc?.value &&
      Boolean(InteractiveMode.prototype[Symbol.for("agent-skills.render-dedupe")]),
    JSON.stringify({ calls: tuiCtx.calls, rReload }),
  );

  // ---- G. 三档折叠（clean / compact / full）、专项富渲染、嵌套工具树、重复错误折叠与 ±2 列点击容错 ----
  await harness.runCommand("fold", "compact", tuiCtx);
  const savedAfterFold = JSON.parse(readFileSync(join(agentDir, "agent-skills-ui.json"), "utf8"));
  await harness.runCommand("ui", "fold full", tuiCtx);
  const savedAfterUiFold = JSON.parse(readFileSync(join(agentDir, "agent-skills-ui.json"), "utf8"));
  await harness.runCommand("fold", "", tuiCtx); // 交互 select 选回 compact
  await harness.runCommand("fold", "status", tuiCtx);
  check(
    "/fold 与 /ui fold 即时切换、持久化 transcriptMode 且不覆盖其它字段",
    savedAfterFold.transcriptMode === "compact" &&
      savedAfterFold.sidebarStyle === "minimal" &&
      Array.isArray(savedAfterFold.sidebarPanelLayout) &&
      savedAfterUiFold.transcriptMode === "full" &&
      JSON.parse(readFileSync(join(agentDir, "agent-skills-ui.json"), "utf8")).transcriptMode === "compact" &&
      tuiCtx.calls.notices.some((n) => n.msg === "Transcript fold mode: compact"),
    JSON.stringify({ savedAfterFold: savedAfterFold.transcriptMode, savedAfterUiFold: savedAfterUiFold.transcriptMode }),
  );

  // compact 档：无 Done(...) 分组行、两行独立摘要、bash \r 进度清理、edit LCS diff、write 带行号高亮、thinking 预览
  const realEditDef = codingAgentMod.createEditToolDefinition?.(workDir);
  const realWriteDef = codingAgentMod.createWriteToolDefinition?.(workDir);
  const editDef = harness.resolveToolRenderer("edit", realEditDef);
  const writeDef = harness.resolveToolRenderer("write", realWriteDef);

  const tcCompactBash = new ToolExecutionComponent(
    "bash",
    "call-cb-1",
    { command: "echo hi && ls -la" },
    { outputPad: 0 },
    bashDef,
    fakeUi,
    workDir,
  );
  tcCompactBash.updateResult(
    { content: [{ type: "text", text: "\r50% downloading\r100% done\nline two" }], isError: false, durationMs: 12 },
    false,
  );
  const tcCompactEdit = new ToolExecutionComponent(
    "edit",
    "call-ce-1",
    { path: "src/app.ts", edits: [{ oldText: "oldVal", newText: "newVal" }] },
    { outputPad: 0 },
    editDef,
    fakeUi,
    workDir,
  );
  tcCompactEdit.updateResult(
    {
      content: [{ type: "text", text: "ok" }],
      details: { diff: "-  1 const oldVal = 1;\n+  1 const newVal = 2;" },
      isError: false,
    },
    false,
  );
  const tcCompactWrite = new ToolExecutionComponent(
    "write",
    "call-cw-1",
    { path: "src/new.ts", content: "const x = 1;\nconst y = 2;\n" },
    { outputPad: 0 },
    writeDef,
    fakeUi,
    workDir,
  );
  tcCompactWrite.updateResult({ content: [{ type: "text", text: "19 bytes" }], isError: false }, false);

  const cbCollapsed = tcCompactBash.render(80).map(stripAnsi);
  const ceCollapsed = tcCompactEdit.render(80).map(stripAnsi);
  const cwCollapsed = tcCompactWrite.render(80).map(stripAnsi);
  check(
    "compact 档多工具独立两行摘要（无 Done 分组）且摘要准确",
    !cbCollapsed.some((l) => l.includes("Done (")) &&
      cbCollapsed.some((l) => l.includes("$ echo hi")) &&
      cbCollapsed.some((l) => l.includes("Done · 2 output lines")) &&
      ceCollapsed.some((l) => l.includes("Edit src/app.ts")) &&
      ceCollapsed.some((l) => l.includes("Updated · +1 -1")) &&
      cwCollapsed.some((l) => l.includes("Write src/new.ts")) &&
      cwCollapsed.some((l) => l.includes("Written")) &&
      !cbCollapsed.some(hasBoxChars),
    JSON.stringify({ cbCollapsed, ceCollapsed, cwCollapsed }),
  );

  // compact 点击展开 bash \r、edit diff、write 高亮并用 [↑ Collapse] 收回
  tcCompactBash.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: cbCollapsed.length, button: "left" });
  tcCompactEdit.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: ceCollapsed.length, button: "left" });
  tcCompactWrite.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: cwCollapsed.length, button: "left" });
  const cbExpanded = tcCompactBash.render(80).map(stripAnsi);
  const ceExpanded = tcCompactEdit.render(80).map(stripAnsi);
  const cwExpanded = tcCompactWrite.render(80).map(stripAnsi);
  const cbCollapseRow = cbExpanded.findIndex((l) => l.includes("[↑ Collapse]"));
  tcCompactBash.handleMouse({ type: "click", x: 2, y: cbCollapseRow, width: 80, height: cbExpanded.length, button: "left" });
  const cbReCollapsed = tcCompactBash.render(80).map(stripAnsi);
  check(
    "compact 点击展开 bash \\r清理、edit diff、write 带行号高亮且底部 [↑ Collapse] 可收起",
    cbExpanded.some((l) => l.includes("100% done")) &&
      !cbExpanded.some((l) => l.includes("50% downloading")) &&
      ceExpanded.some((l) => l.includes("oldVal")) &&
      ceExpanded.some((l) => l.includes("newVal")) &&
      cwExpanded.some((l) => l.includes("const x = 1;")) &&
      cwExpanded.some((l) => /\b1\s+const x = 1;/.test(l)) &&
      !cbExpanded.some(hasBoxChars) &&
      !ceExpanded.some(hasBoxChars) &&
      !cwExpanded.some(hasBoxChars) &&
      !cbReCollapsed.some((l) => l.includes("100% done")),
    JSON.stringify({ cbExpanded, ceExpanded, cwExpanded }),
  );

  const compactThinkComp = new AssistantMessageComponent(
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "compact line preview\nsecond detail" },
        { type: "text", text: "visible text" },
      ],
    },
    true,
  );
  const ctLines = compactThinkComp.render(80).map(stripAnsi);
  check(
    "compact 档折叠思考附首行预览",
    ctLines.some((l) => l.includes("◇ Thought (2 lines) · compact line preview ▸")) && !ctLines.some(hasBoxChars),
    JSON.stringify(ctLines),
  );

  // 嵌套工具调用树（parentToolCallId）：脱敏、零 │、子节点点击展开/收起
  await harness.emit("before_agent_start", {}, tuiCtx);
  const nestedParentDef = harness.resolveToolRenderer("code_mode", undefined);
  await harness.emit(
    "tool_execution_start",
    { toolCallId: "call-nested-root", toolName: "code_mode", args: { code: "await callApi()" } },
    tuiCtx,
  );
  await harness.emit(
    "tool_execution_start",
    {
      parentToolCallId: "call-nested-root",
      toolCallId: "nested-child-1",
      toolName: "http_get",
      args: { url: "https://api.example.com", apiKey: "top-secret-xyz" },
    },
    tuiCtx,
  );
  await harness.emit(
    "tool_execution_end",
    {
      parentToolCallId: "call-nested-root",
      toolCallId: "nested-child-1",
      toolName: "http_get",
      result: { content: [{ type: "text", text: "nested child line" }] },
      isError: false,
    },
    tuiCtx,
  );
  const tcNested = new ToolExecutionComponent(
    "code_mode",
    "call-nested-root",
    { code: "await callApi()" },
    { outputPad: 0 },
    nestedParentDef,
    fakeUi,
    workDir,
  );
  tcNested.updateResult({ content: [{ type: "text", text: "root final ok" }], isError: false }, false);
  await harness.emit(
    "tool_execution_end",
    { toolCallId: "call-nested-root", toolName: "code_mode", result: { content: [{ type: "text", text: "root final ok" }] }, isError: false },
    tuiCtx,
  );
  const nCollapsed = tcNested.render(80).map(stripAnsi);
  tcNested.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: nCollapsed.length, button: "left" });
  const nExpandedTree = tcNested.render(80).map(stripAnsi);
  const childNodeRow = nExpandedTree.findIndex((l) => l.includes("http_get"));
  tcNested.handleMouse({ type: "click", x: 4, y: childNodeRow, width: 80, height: nExpandedTree.length, button: "left" });
  const nChildOpen = tcNested.render(80).map(stripAnsi);
  check(
    "嵌套工具树展示子节点、脱敏 apiKey、点击节点展开细节且零 │",
    nCollapsed.some((l) => l.includes("1 nested call")) &&
      nExpandedTree.some((l) => l.includes("http_get")) &&
      nChildOpen.some((l) => l.includes("[redacted]")) &&
      nChildOpen.some((l) => l.includes("nested child line")) &&
      !nChildOpen.some((l) => l.includes("top-secret-xyz")) &&
      !nChildOpen.some(hasBoxChars),
    JSON.stringify({ nCollapsed, nExpandedTree, nChildOpen }),
  );

  // full 档：思考与工具默认展开，且各自支持点击局部收起不影响兄弟
  await harness.runCommand("fold", "full", tuiCtx);
  const fullThinkComp = new AssistantMessageComponent(
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "full thought line 1\nfull thought line 2" },
        { type: "text", text: "full answer" },
      ],
    },
    true,
  );
  const ftExpanded = fullThinkComp.render(80).map(stripAnsi);
  const ftBodyRow = ftExpanded.findIndex((l) => l.includes("full thought line 1"));
  fullThinkComp.handleMouse({ type: "click", x: 2, y: ftBodyRow, width: 80, height: ftExpanded.length, button: "left" });
  const ftLocalCollapsed = fullThinkComp.render(80).map(stripAnsi);

  const fBashExpanded = tcCompactBash.render(80).map(stripAnsi);
  tcCompactBash.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: fBashExpanded.length, button: "left" });
  const fBashLocalCollapsed = tcCompactBash.render(80).map(stripAnsi);
  const fEditStillOpen = tcCompactEdit.render(80).map(stripAnsi);
  check(
    "full 档思考与工具默认展开，且点击可局部收起而不影响兄弟组件",
    ftExpanded.some((l) => l.includes("full thought line 1")) &&
      ftLocalCollapsed.some((l) => l.includes("◇ Thought (2 lines) ▸")) &&
      fBashExpanded.some((l) => l.includes("100% done")) &&
      !fBashLocalCollapsed.some((l) => l.includes("100% done")) &&
      fBashLocalCollapsed.some((l) => l.includes("Done · 2 output lines")) &&
      fEditStillOpen.some((l) => l.includes("newVal")),
    JSON.stringify({ ftLocalCollapsed, fBashLocalCollapsed }),
  );

  // 相邻重复纯错误：clean/compact 折叠为 [×2] 并点击展开原始错误；full 不合并；非错误边界打断合并
  await harness.runCommand("fold", "clean", tuiCtx);
  await harness.emit("message_end", { message: { role: "user", content: "err-boundary-1" } }, tuiCtx);
  const errComp1 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Rate limit hit trace 0123456789abcdef0123456789abcdef" },
    true,
  );
  const errComp2 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Rate limit hit trace fedcba9876543210fedcba9876543210" },
    true,
  );
  const errHeadCollapsed = errComp1.render(80).map(stripAnsi);
  const errTailHidden = errComp2.render(80).map(stripAnsi);
  const errClickRow = errHeadCollapsed.findIndex((l) => l.includes("[×2]"));
  errComp1.handleMouse({ type: "click", x: 4, y: errClickRow, width: 80, height: errHeadCollapsed.length, button: "left" });
  const errHeadExpanded = errComp1.render(80).map(stripAnsi);
  await harness.runCommand("fold", "full", tuiCtx);
  const errFull1 = errComp1.render(80).map(stripAnsi);
  const errFull2 = errComp2.render(80).map(stripAnsi);
  await harness.runCommand("fold", "compact", tuiCtx);
  await harness.emit("message_end", { message: { role: "user", content: "err-boundary-2" } }, tuiCtx);
  const errComp3 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Rate limit hit trace aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    true,
  );
  const err3Lines = errComp3.render(80).map(stripAnsi);
  check(
    "clean/compact 相邻重复纯错误折叠为 [×2] 且点击展开全量原文，full 展开不合并，用户消息打断合并",
    errHeadCollapsed.some((l) => l.includes("[×2]")) &&
      errTailHidden.length === 0 &&
      errHeadExpanded.some((l) => l.includes("[Collapse]")) &&
      errHeadExpanded.some((l) => l.includes("0123456789abcdef0123456789abcdef")) &&
      errHeadExpanded.some((l) => l.includes("fedcba9876543210fedcba9876543210")) &&
      !errHeadExpanded.some(hasBoxChars) &&
      errFull1.length > 0 &&
      errFull2.length > 0 &&
      err3Lines.length > 0 &&
      !err3Lines.some((l) => l.includes("[×")),
    JSON.stringify({ errHeadCollapsed, errHeadExpanded, err3Lines }),
  );

  // TuiAltScreen ±2 列点击微抖容错 & 超过 2 列拖拽保真
  const jitterScreen = new tuiMod.TuiAltScreen(
    {
      columns: 80,
      rows: 12,
      write() {},
      showCursor() {},
      hideCursor() {},
      start() {},
      stop() {},
      onInput() { return () => {}; },
    },
    false,
  );
  const clicks = [];
  jitterScreen.start();
  jitterScreen.setLayoutRoot({
    render: () => ["", "◇ Thought (2 lines) ▸"],
    invalidate() {},
    handleMouse: (ev) => {
      if (ev.type === "click") {
        clicks.push({ x: ev.x, y: ev.y });
        return { handled: true };
      }
      return undefined;
    },
  });
  jitterScreen.doRender();
  jitterScreen.handleMouseEvent({ x: 4, y: 1, button: 0, release: false });
  jitterScreen.handleMouseEvent({ x: 6, y: 1, button: 32, release: false });
  jitterScreen.handleMouseEvent({ x: 6, y: 1, button: 0, release: true });
  const afterSmallJitter = { count: clicks.length, clickX: clicks[0]?.x, clickY: clicks[0]?.y, hasSel: Boolean(jitterScreen.getSelectionBounds()) };

  jitterScreen.handleMouseEvent({ x: 4, y: 1, button: 0, release: false });
  jitterScreen.handleMouseEvent({ x: 12, y: 1, button: 32, release: false });
  const dragSelActive = Boolean(jitterScreen.getSelectionBounds());
  jitterScreen.handleMouseEvent({ x: 12, y: 1, button: 0, release: true });
  jitterScreen.stop();
  check(
    "TuiAltScreen ±2 列微抖恢复为点击，超过 2 列拖拽保真为文本选区",
    afterSmallJitter.count === 1 &&
      afterSmallJitter.clickX === 4 &&
      afterSmallJitter.clickY === 1 &&
      !afterSmallJitter.hasSel &&
      clicks.length === 1 &&
      dragSelActive,
    JSON.stringify({ afterSmallJitter, clicksLengthAfterDrag: clicks.length, dragSelActive }),
  );

  // 真实 Pi 1.6 createChatViewport (ScrollView + Container) + createSplitPaneController 微抖与侧栏划词保护
  await harness.runCommand("fold", "compact", tuiCtx);
  const vpDoc = new tuiMod.Container();
  const vpChat = new tuiMod.Container();
  vpDoc.addChild(vpChat);
  const vpThink = new AssistantMessageComponent(
    { role: "assistant", content: [{ type: "thinking", thinking: "viewport body line 1\nviewport body line 2" }] },
    true,
  );
  // 先在独立渲染点击展开思考，再挂载进真实视口
  const vpThinkHdrY = vpThink.render(66).map(stripAnsi).findIndex((l) => l.includes("◇ Thought"));
  vpThink.handleMouse({ type: "click", x: 1, y: vpThinkHdrY, width: 66, height: 4, button: "left" });
  const vpTool = new ToolExecutionComponent("bash", "call-vp-bash", { command: "echo ok" }, { outputPad: 0 }, bashDef, fakeUi, workDir);
  vpTool.updateResult({ content: [{ type: "text", text: "vp-out-line" }], isError: false }, false);
  vpChat.addChild(vpThink);
  vpChat.addChild(vpTool);

  const vp = chatViewportMod.createChatViewport({
    document: vpDoc,
    pendingMessages: new tuiMod.Container(),
    status: new tuiMod.Container(),
    editor: { render: () => ["prompt"], invalidate() {} },
    footer: { render: () => ["footer"], invalidate() {} },
  });
  const realScreen = new tuiMod.TuiAltScreen(
    {
      columns: 100,
      rows: 20,
      write() {},
      showCursor() {},
      hideCursor() {},
      start() {},
      stop() {},
      onInput() { return () => {}; },
    },
    false,
  );
  realScreen.start();
  realScreen.setLayoutRoot(vp.root);
  const vpSplit = createSplitPaneController({ initialWidth: 32 });
  vpSplit.attach(realScreen);
  vpSplit.show();
  realScreen.showOverlay(
    { render: () => Array.from({ length: 16 }, (_, i) => `SIDEBAR ROW ${i}`), invalidate() {} },
    vpSplit.overlayOptions(),
  );
  realScreen.doRender();

  const screenPlain1 = realScreen.previousScreen.map(stripAnsi);
  const vpBodyY = screenPlain1.findIndex((l) => l.includes("viewport body line 1"));
  const vpSummaryY = screenPlain1.findIndex((l) => l.includes("└ Done"));
  const vpHeaderY = screenPlain1.findIndex((l) => l.includes("$ echo ok"));
  const sidebarCol = 74;

  // 右侧栏同行 2 列拖拽须保留为文本选区，不被主栏微抖吞掉
  realScreen.handleMouseEvent({ x: sidebarCol, y: vpHeaderY, button: 0, release: false });
  realScreen.handleMouseEvent({ x: sidebarCol + 2, y: vpHeaderY, button: 32, release: false });
  const sidebarDragHasSel = Boolean(realScreen.getSelectionBounds());
  realScreen.handleMouseEvent({ x: sidebarCol + 2, y: vpHeaderY, button: 0, release: true });

  // 思考正文行 ±1 列微抖点击收起思考
  realScreen.handleMouseEvent({ x: 3, y: vpBodyY, button: 0, release: false });
  realScreen.handleMouseEvent({ x: 4, y: vpBodyY, button: 32, release: false });
  realScreen.handleMouseEvent({ x: 4, y: vpBodyY, button: 0, release: true });
  realScreen.doRender();
  const screenPlainAfterThink = realScreen.previousScreen.map(stripAnsi);

  // compact 第 2 行摘要 (`  └ Done`) ±2 列微抖点击展开工具输出
  const vpSummaryY2 = screenPlainAfterThink.findIndex((l) => l.includes("└ Done"));
  realScreen.handleMouseEvent({ x: 4, y: vpSummaryY2, button: 0, release: false });
  realScreen.handleMouseEvent({ x: 6, y: vpSummaryY2, button: 32, release: false });
  realScreen.handleMouseEvent({ x: 6, y: vpSummaryY2, button: 0, release: true });
  realScreen.doRender();
  const screenPlainAfterTool = realScreen.previousScreen.map(stripAnsi);
  const vpOutY = screenPlainAfterTool.findIndex((l) => l.includes("vp-out-line"));
  realScreen.handleMouseEvent({ x: 4, y: vpOutY, button: 0, release: false });
  realScreen.handleMouseEvent({ x: 6, y: vpOutY, button: 32, release: false });
  const bodyDragHasSel = Boolean(realScreen.getSelectionBounds());
  realScreen.handleMouseEvent({ x: 6, y: vpOutY, button: 0, release: true });

  vpSplit.dispose();
  realScreen.stop();
  check(
    "真实 ScrollView+Container+split-pane 下思考正文与 compact 摘要 ±2 列微抖有效，右侧栏与正文短拖选不被误吞",
    vpBodyY >= 0 &&
      vpSummaryY >= 0 &&
      vpHeaderY >= 0 &&
      vpOutY >= 0 &&
      sidebarDragHasSel &&
      bodyDragHasSel &&
      !screenPlainAfterThink.some((l) => l.includes("viewport body line 2")) &&
      screenPlainAfterThink.some((l) => l.includes("◇ Thought (2 lines) · viewport body line 1 ▸")) &&
      screenPlainAfterTool.some((l) => l.includes("vp-out-line")) &&
      screenPlainAfterTool.some((l) => l.includes("[↑ Collapse]")),
    JSON.stringify({ vpBodyY, vpSummaryY, vpHeaderY, vpOutY, sidebarDragHasSel, bodyDragHasSel }),
  );

  // 历史回放 Container 相邻纯错误边界（不依赖 message_end）、session_tree 重置与 full Ctrl+T
  await harness.runCommand("fold", "clean", tuiCtx);
  const replayBox = new tuiMod.Container();
  const rErr1 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Replay fail trace 1111111111111111aaaaaaaaaaaaaaaa" },
    true,
  );
  const rUser = new UserMessageComponent("retry please", undefined, 0);
  const rErr2 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Replay fail trace 2222222222222222bbbbbbbbbbbbbbbb" },
    true,
  );
  replayBox.addChild(rErr1);
  replayBox.addChild(new tuiMod.Spacer(1));
  replayBox.addChild(rUser);
  replayBox.addChild(rErr2);
  replayBox.render(80);
  const rErr1Lines = rErr1.render(80).map(stripAnsi);
  const rErr2Lines = rErr2.render(80).map(stripAnsi);

  const adjBox = new tuiMod.Container();
  const aErr1 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Adj fail trace 1111111111111111aaaaaaaaaaaaaaaa" },
    true,
  );
  const aErr2 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Adj fail trace 2222222222222222bbbbbbbbbbbbbbbb" },
    true,
  );
  adjBox.addChild(aErr1);
  adjBox.addChild(aErr2);
  adjBox.render(80);
  const aErr1Lines = aErr1.render(80).map(stripAnsi);
  const aErr2Lines = aErr2.render(80).map(stripAnsi);

  await harness.emit("session_tree", {}, tuiCtx);
  const postTreeErr1 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Tree fail trace 1111111111111111aaaaaaaaaaaaaaaa" },
    true,
  );
  const postTreeErr2 = new AssistantMessageComponent(
    { role: "assistant", content: [], stopReason: "error", errorMessage: "Tree fail trace 2222222222222222bbbbbbbbbbbbbbbb" },
    true,
  );
  const pt1 = postTreeErr1.render(80).map(stripAnsi);
  const pt2 = postTreeErr2.render(80).map(stripAnsi);

  await harness.runCommand("fold", "full", tuiCtx);
  const fullCtrlComp = new AssistantMessageComponent(
    { role: "assistant", content: [{ type: "thinking", thinking: "full ctrl+t line" }, { type: "text", text: "ok" }] },
    true,
  );
  const fBefore = fullCtrlComp.render(80).map(stripAnsi);
  fullCtrlComp.setHideThinkingBlock(false);
  const fAfterShow = fullCtrlComp.render(80).map(stripAnsi);
  fullCtrlComp.setHideThinkingBlock(true);
  const fAfterHide = fullCtrlComp.render(80).map(stripAnsi);
  fullCtrlComp.setHideThinkingBlock(false);
  const fAfterRestore = fullCtrlComp.render(80).map(stripAnsi);
  check(
    "Container 历史回放用户消息隔断不误合并、相邻错误正常合并、session_tree 后排序正常且 full Ctrl+T 往返有效",
    rErr1Lines.length > 0 &&
      rErr2Lines.length > 0 &&
      !rErr1Lines.some((l) => l.includes("[×2]")) &&
      aErr1Lines.some((l) => l.includes("[×2]")) &&
      aErr2Lines.length === 0 &&
      pt1.some((l) => l.includes("[×2]")) &&
      pt2.length === 0 &&
      fBefore.some((l) => l.includes("full ctrl+t line")) &&
      fAfterShow.some((l) => l.includes("full ctrl+t line")) &&
      !fAfterHide.some((l) => l.includes("full ctrl+t line")) &&
      fAfterRestore.some((l) => l.includes("full ctrl+t line")),
    JSON.stringify({ rErr1Lines, aErr1Lines, pt1, fAfterHide }),
  );

  // P2 回归：edit-diff 暗色背景保持、write file_path 别名高亮、历史 details.calls 恢复嵌套树
  await harness.runCommand("fold", "compact", tuiCtx);
  const tcDarkEdit = new ToolExecutionComponent(
    "edit",
    "call-dark-edit",
    { path: "src/app.ts", oldText: "const oldVal = 1;\n", newText: "const newVal = 2;\n" },
    { outputPad: 0 },
    editDef,
    fakeUi,
    workDir,
  );
  tcDarkEdit.updateResult(
    {
      content: [{ type: "text", text: "ok" }],
      details: { diff: "-1 const oldVal = 1;\n+1 const newVal = 2;" },
      isError: false,
    },
    false,
  );
  let suffixPreservesBg = false;
  themeMod.initTheme("dark", false);
  try {
    tcDarkEdit.invalidate();
    const ceCollapsedBeforeDark = tcDarkEdit.render(80);
    tcDarkEdit.handleMouse({
      type: "click",
      x: 2,
      y: 1,
      width: 80,
      height: ceCollapsedBeforeDark.length,
      button: "left",
    });
    const ceRaw = tcDarkEdit.render(80);
    const errBgAnsi = themeMod.theme.getBgAnsi("toolErrorBg");
    const removedRawLine = ceRaw.find((l) => stripAnsi(l).includes("const oldVal"));
    const oldPos = removedRawLine ? removedRawLine.indexOf("old") : -1;
    const valPos = removedRawLine ? removedRawLine.indexOf("Val", Math.max(0, oldPos)) : -1;
    const semiPos = removedRawLine ? removedRawLine.indexOf(";", Math.max(0, valPos)) : -1;
    suffixPreservesBg =
      Boolean(removedRawLine) &&
      oldPos >= 0 &&
      valPos > oldPos &&
      semiPos > valPos &&
      Boolean(errBgAnsi) &&
      errBgAnsi !== "\x1b[49m" &&
      removedRawLine.slice(oldPos, valPos).includes(errBgAnsi) &&
      !removedRawLine.slice(oldPos, semiPos).includes("\x1b[49m");
  } finally {
    themeMod.initTheme(undefined, false);
  }

  const tcWriteAlias = new ToolExecutionComponent(
    "write",
    "call-write-alias",
    { file_path: "src/alias.ts", content: "export const z = 42;\n" },
    { outputPad: 0 },
    writeDef,
    fakeUi,
    workDir,
  );
  tcWriteAlias.updateResult({ content: [{ type: "text", text: "ok" }], isError: false }, false);
  const waCollapsed = tcWriteAlias.render(80);
  tcWriteAlias.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: waCollapsed.length, button: "left" });
  const waExpanded = tcWriteAlias.render(80);
  const waCodeRaw = waExpanded.find((l) => stripAnsi(l).includes("export const z"));
  const writeAliasHighlighted = Boolean(waCodeRaw) && waCodeRaw !== stripAnsi(waCodeRaw);

  const tcHistNested = new ToolExecutionComponent(
    "code_mode",
    "call-hist-nested",
    { code: "run()" },
    { outputPad: 0 },
    nestedParentDef,
    fakeUi,
    workDir,
  );
  tcHistNested.updateResult(
    {
      content: [{ type: "text", text: "hist done" }],
      details: { calls: [{ id: "hist-c1", name: "read", arguments: { path: "x.ts" }, status: "ok", durationMs: 3 }] },
      isError: false,
    },
    false,
  );
  const hnCollapsed = tcHistNested.render(80).map(stripAnsi);
  tcHistNested.handleMouse({ type: "click", x: 2, y: 1, width: 80, height: hnCollapsed.length, button: "left" });
  const hnExpanded = tcHistNested.render(80).map(stripAnsi);
  check(
    "edit-diff 字符变更后保留暗色行背景、write 兼容 file_path 高亮、历史 details.calls 自动恢复嵌套树",
    suffixPreservesBg &&
      writeAliasHighlighted &&
      hnCollapsed.some((l) => l.includes("1 nested call")) &&
      hnExpanded.some((l) => l.includes("read(path=x.ts)")),
    JSON.stringify({ suffixPreservesBg, writeAliasHighlighted, hnCollapsed, hnExpanded }),
  );

  // G2. clean 连续思考+工具嵌套分组、正式文本切分、二级独立展开与 [↑ Collapse]
  await harness.runCommand("fold", "clean", tuiCtx);
  await harness.emit("before_agent_start", {}, tuiCtx);
  const amN1 = new AssistantMessageComponent(
    {
      role: "assistant",
      timestamp: 9101,
      content: [
        { type: "thinking", thinking: "Thought 1 alpha\nThought 1 beta" },
        { type: "toolCall", id: "n-read", name: "read", arguments: { path: "src/n.ts", offset: 1, limit: 10 } },
      ],
    },
    true,
  );
  const tcNRead = new ToolExecutionComponent(
    "read",
    "n-read",
    { path: "src/n.ts", offset: 1, limit: 10 },
    { outputPad: 0 },
    readDef,
    fakeUi,
    workDir,
  );
  tcNRead.updateResult(
    { content: [{ type: "text", text: "const alpha = 1;\nexport const beta = 2;" }], isError: false, durationMs: 5 },
    false,
  );
  await harness.emit(
    "tool_execution_end",
    { toolCallId: "n-read", toolName: "read", result: { content: [{ type: "text", text: "const alpha = 1;\nexport const beta = 2;" }] }, isError: false },
    tuiCtx,
  );
  const tcNBash = new ToolExecutionComponent(
    "bash",
    "n-bash",
    { command: "echo step1\necho step2\necho step3" },
    { outputPad: 0 },
    bashDef,
    fakeUi,
    workDir,
  );
  tcNBash.updateResult({ content: [{ type: "text", text: "step1\nstep2\nstep3" }], isError: false, durationMs: 9 }, false);
  await harness.emit(
    "tool_execution_end",
    { toolCallId: "n-bash", toolName: "bash", result: { content: [{ type: "text", text: "step1\nstep2\nstep3" }] }, isError: false },
    tuiCtx,
  );
  const amN2 = new AssistantMessageComponent(
    {
      role: "assistant",
      timestamp: 9102,
      content: [
        { type: "thinking", thinking: "Thought 2 detail\nThought 2 line 2" },
        { type: "text", text: "Formal Answer paragraph." },
      ],
    },
    true,
  );
  const amN3 = new AssistantMessageComponent(
    {
      role: "assistant",
      timestamp: 9103,
      content: [
        { type: "thinking", thinking: "Thought 3 post" },
        { type: "toolCall", id: "n-bash2", name: "bash", arguments: { command: "echo post" } },
      ],
    },
    true,
  );
  const tcNBash2 = new ToolExecutionComponent(
    "bash",
    "n-bash2",
    { command: "echo post" },
    { outputPad: 0 },
    bashDef,
    fakeUi,
    workDir,
  );
  tcNBash2.updateResult({ content: [{ type: "text", text: "post" }], isError: false, durationMs: 3 }, false);
  await harness.emit(
    "tool_execution_end",
    { toolCallId: "n-bash2", toolName: "bash", result: { content: [{ type: "text", text: "post" }] }, isError: false },
    tuiCtx,
  );
  await harness.emit("agent_end", {}, tuiCtx);

  const n1L0 = amN1.render(80).map(stripAnsi);
  const n2L0 = amN2.render(80).map(stripAnsi);
  const n3L0 = amN3.render(80).map(stripAnsi);
  const nrL0 = tcNRead.render(80).map(stripAnsi);
  const nbL0 = tcNBash.render(80).map(stripAnsi);
  const nb2L0 = tcNBash2.render(80).map(stripAnsi);
  check(
    "clean 连续嵌套 Level 0：首锚点折叠含思考与工具、正式文本切分后继组",
    n1L0.some((l) => l.includes("Done (read 1 · bash 1 · 2 thoughts) ▸")) &&
      nrL0.length === 0 &&
      nbL0.length === 0 &&
      n2L0.some((l) => l.includes("Formal Answer paragraph.")) &&
      !n2L0.some((l) => l.includes("◇ Thought")) &&
      n3L0.some((l) => l.includes("Done (bash 1 · 1 thought) ▸")) &&
      nb2L0.length === 0,
    JSON.stringify({ n1L0, n2L0, n3L0 }),
  );

  // Level 1 展开 Group 1
  const n1HeaderRow = n1L0.findIndex((l) => l.includes("Done ("));
  amN1.handleMouse({ type: "click", x: 1, y: n1HeaderRow, width: 80, height: n1L0.length, button: "left" });
  const n1L1 = amN1.render(80).map(stripAnsi);
  const nrL1 = tcNRead.render(80).map(stripAnsi);
  const nbL1 = tcNBash.render(80).map(stripAnsi);
  const n2L1 = amN2.render(80).map(stripAnsi);
  const n3L1AfterG1 = amN3.render(80).map(stripAnsi);
  check(
    "clean 嵌套 Level 1：组内列出全部思考(◇)与工具摘要且不拆封后继组",
    n1L1.some((l) => l.includes("◇ Thought (2 lines)") && l.includes("▸")) &&
      nrL1.some((l) => l.includes("Read src/n.ts (1-10)") && l.includes("▸")) &&
      nbL1.some((l) => l.includes("$ echo step1") && l.includes("… (2 more lines)") && l.includes("▸")) &&
      n2L1.some((l) => l.includes("◇ Thought (2 lines)") && l.includes("▸")) &&
      n2L1.some((l) => l.includes("[↑ Collapse]")) &&
      n2L1.some((l) => l.includes("Formal Answer paragraph.")) &&
      n3L1AfterG1.some((l) => l.includes("Done (bash 1 · 1 thought) ▸")),
    JSON.stringify({ n1L1, nrL1, nbL1, n2L1 }),
  );

  // Level 2 独立展开思考与多行 bash；正式文本 y-activityHeight 透传；底部 [↑ Collapse] 整组收起
  const n2ThoughtRow = n2L1.findIndex((l) => l.includes("◇ Thought (2 lines)"));
  amN2.handleMouse({ type: "click", x: 2, y: n2ThoughtRow, width: 80, height: n2L1.length, button: "left" });
  const nbBashRow = nbL1.findIndex((l) => l.includes("$ echo step1"));
  tcNBash.handleMouse({ type: "click", x: 2, y: nbBashRow, width: 80, height: nbL1.length, button: "left" });
  const n2L2 = amN2.render(80).map(stripAnsi);
  const nbL2 = tcNBash.render(80).map(stripAnsi);
  const nrL2 = tcNRead.render(80).map(stripAnsi);
  const n1L2 = amN1.render(80).map(stripAnsi);
  const formalRow = n2L2.findIndex((l) => l.includes("Formal Answer paragraph."));
  if (typeof amN2.handleMouse === "function") {
    amN2.handleMouse({ type: "click", x: 2, y: formalRow, width: 80, height: n2L2.length, button: "left" });
  }
  const n2AfterFormalClick = amN2.render(80).map(stripAnsi);
  const bottomGrpCollapseRow = n2AfterFormalClick.findIndex((l) => l.includes("[↑ Collapse]"));
  amN2.handleMouse({ type: "click", x: 2, y: bottomGrpCollapseRow, width: 80, height: n2AfterFormalClick.length, button: "left" });
  const n1AfterFullCollapse = amN1.render(80).map(stripAnsi);
  const n2AfterFullCollapse = amN2.render(80).map(stripAnsi);
  const nrAfterFullCollapse = tcNRead.render(80).map(stripAnsi);
  const nbAfterFullCollapse = tcNBash.render(80).map(stripAnsi);
  const forwardedClickY = formalRow - (bottomGrpCollapseRow + 1);
  check(
    "clean 二级独立展开思考与多行 bash，正文 y 透传不误折叠，点 [↑ Collapse] 整组收起",
    n2L2.some((l) => l.includes("    Thought 2 line 2")) &&
      n1L2.some((l) => l.includes("◇ Thought (2 lines)") && l.includes("▸")) &&
      nbL2.some((l) => l.includes("echo step2")) &&
      nbL2.some((l) => l.includes("echo step3")) &&
      nbL2.some((l) => l.includes("step1")) &&
      nrL2.some((l) => l.includes("▸")) &&
      forwardedClickY >= 0 &&
      n2AfterFormalClick.some((l) => l.includes("    Thought 2 line 2")) &&
      n1AfterFullCollapse.some((l) => l.includes("Done (read 1 · bash 1 · 2 thoughts) ▸")) &&
      !n2AfterFullCollapse.some((l) => l.includes("◇ Thought")) &&
      nrAfterFullCollapse.length === 0 &&
      nbAfterFullCollapse.length === 0,
    JSON.stringify({ forwardedClickY, n2L2, nbL2, n1AfterFullCollapse, n2AfterFullCollapse }),
  );

  // clean 模式下 Ctrl+O 展开思考锚定组 → 单击顶栏一次收起 → 再次 Ctrl+O 全组成员同步恢复展开（无状态撕裂）
  let mockToolsExpanded = false;
  const setHostToolsExpanded = (val) => {
    mockToolsExpanded = Boolean(val);
    tcNRead.setExpanded(mockToolsExpanded);
    tcNBash.setExpanded(mockToolsExpanded);
    amN1.invalidate();
    amN2.invalidate();
  };
  const prevGetToolsExpanded = tuiCtx.ui.getToolsExpanded;
  const prevSetToolsExpanded = tuiCtx.ui.setToolsExpanded;
  tuiCtx.ui.getToolsExpanded = () => mockToolsExpanded;
  tuiCtx.ui.setToolsExpanded = (val) => setHostToolsExpanded(val);
  let ctrlOExpandedLines = [];
  let ctrlOCollapsedLines = [];
  let ctrlOReExpandedAm1 = [];
  let ctrlOReExpandedAm2 = [];
  let ctrlOReExpandedRead = [];
  let ctrlOReExpandedBash = [];
  let ctrlOResult;
  try {
    setHostToolsExpanded(true);
    ctrlOExpandedLines = amN1.render(80).map(stripAnsi);
    const ctrlOHeaderRow = ctrlOExpandedLines.findIndex((l) => l.includes("Done ("));
    ctrlOResult = amN1.handleMouse({
      type: "click",
      x: 1,
      y: ctrlOHeaderRow,
      width: 80,
      height: ctrlOExpandedLines.length,
      button: "left",
    });
    ctrlOCollapsedLines = amN1.render(80).map(stripAnsi);

    // 再次按下 Ctrl+O：amN1/amN2 与 tcNRead/tcNBash 须同步恢复展开，不可残留 collapsedGroups 阻断
    setHostToolsExpanded(true);
    ctrlOReExpandedAm1 = amN1.render(80).map(stripAnsi);
    ctrlOReExpandedAm2 = amN2.render(80).map(stripAnsi);
    ctrlOReExpandedRead = tcNRead.render(80).map(stripAnsi);
    ctrlOReExpandedBash = tcNBash.render(80).map(stripAnsi);
    setHostToolsExpanded(false);
  } finally {
    if (prevGetToolsExpanded === undefined) delete tuiCtx.ui.getToolsExpanded;
    else tuiCtx.ui.getToolsExpanded = prevGetToolsExpanded;
    if (prevSetToolsExpanded === undefined) delete tuiCtx.ui.setToolsExpanded;
    else tuiCtx.ui.setToolsExpanded = prevSetToolsExpanded;
  }
  check(
    "clean 模式下 Ctrl+O 展开 → 单击顶栏收起 → 再次 Ctrl+O 全组成员同步恢复展开",
    ctrlOExpandedLines.some((l) => l.includes("◇ Thought (2 lines)")) &&
      ctrlOResult?.render === true &&
      ctrlOCollapsedLines.some((l) => l.includes("Done (read 1 · bash 1 · 2 thoughts) ▸")) &&
      !ctrlOCollapsedLines.some((l) => l.includes("◇ Thought")) &&
      ctrlOReExpandedAm1.some((l) => l.includes("Done (read 1 · bash 1 · 2 thoughts) ▾")) &&
      ctrlOReExpandedAm1.some((l) => l.includes("◇ Thought (2 lines)")) &&
      ctrlOReExpandedAm2.some((l) => l.includes("◇ Thought (2 lines)")) &&
      ctrlOReExpandedRead.some((l) => l.includes("const alpha = 1;")) &&
      ctrlOReExpandedBash.some((l) => l.includes("step2")),
    JSON.stringify({ ctrlOResult, ctrlOCollapsedLines, ctrlOReExpandedAm1, ctrlOReExpandedAm2, ctrlOReExpandedRead, ctrlOReExpandedBash }),
  );

  // G3. 多行 bash 窄屏 (width=48) 收起态保留 … (2 more lines) ▸ 且不泄漏后继脚本行；展开态逐行高亮 + 2 列拖选保真
  await harness.runCommand("fold", "compact", tuiCtx);
  const tcBashMulti = new ToolExecutionComponent(
    "bash",
    "bm-narrow",
    { command: "const_long_cmd_alpha --flag-one --flag-two --flag-three\necho second_secret_line\necho third_secret_line" },
    { outputPad: 0 },
    bashDef,
    fakeUi,
    workDir,
  );
  tcBashMulti.updateResult({ content: [{ type: "text", text: "bm-out-1\nbm-out-2" }], isError: false, durationMs: 25 }, false);
  const bmNarrowCollapsed = tcBashMulti.render(48).map(stripAnsi);
  const bmCollapsedRow = bmNarrowCollapsed.find((l) => l.includes("$ const_long_cmd_")) ?? "";

  // full 档下多行 bash 直接展开高亮脚本 2..N 行与输出
  await harness.runCommand("fold", "full", tuiCtx);
  const tcBashMultiFull = new ToolExecutionComponent(
    "bash",
    "bm-full",
    { command: "echo line_one\necho second_secret_line\necho third_secret_line" },
    { outputPad: 0 },
    bashDef,
    fakeUi,
    workDir,
  );
  tcBashMultiFull.updateResult({ content: [{ type: "text", text: "bm-full-out" }], isError: false, durationMs: 7 }, false);

  // G4. real dark theme 下验证 read/grep/ls/多行bash 轻量着色，以及 Assistant 正文 Markdown 强调/列表/标题隔离
  const realGrepDef = codingAgentMod.createGrepToolDefinition?.(workDir);
  const realLsDef = codingAgentMod.createLsToolDefinition?.(workDir);
  const grepDef = harness.resolveToolRenderer("grep", realGrepDef);
  const lsDef = harness.resolveToolRenderer("ls", realLsDef);
  const tcReadHilite = new ToolExecutionComponent(
    "read",
    "rh-1",
    { path: "src/sample.ts", offset: 40, limit: 3 },
    { outputPad: 0 },
    readDef,
    fakeUi,
    workDir,
  );
  tcReadHilite.updateResult(
    { content: [{ type: "text", text: "const x = 10;\nreturn x + 1;" }], isError: false, durationMs: 6 },
    false,
  );
  const tcGrepHilite = new ToolExecutionComponent(
    "grep",
    "gh-1",
    { pattern: "targetSym", path: "src" },
    { outputPad: 0 },
    grepDef,
    fakeUi,
    workDir,
  );
  tcGrepHilite.updateResult(
    { content: [{ type: "text", text: "src/foo.ts:12:const targetSym = true;" }], isError: false, durationMs: 4 },
    false,
  );
  const tcLsHilite = new ToolExecutionComponent(
    "ls",
    "lh-1",
    { path: "src" },
    { outputPad: 0 },
    lsDef,
    fakeUi,
    workDir,
  );
  tcLsHilite.updateResult(
    { content: [{ type: "text", text: "subdir/\nREADME.md" }], isError: false, durationMs: 2 },
    false,
  );
  const amMd = new AssistantMessageComponent(
    {
      role: "assistant",
      timestamp: 9201,
      content: [
        {
          type: "text",
          text: "# Title **headBold**\n\nBody paragraph with **strongVal** and *emVal* plus [**boldLink**](https://example.com).\n\n- bullet one\n- bullet two",
        },
      ],
    },
    true,
  );

  await harness.runCommand("fold", "compact", tuiCtx);
  const prevUiTheme = tuiCtx.ui.theme;
  tuiCtx.ui.theme = themeMod.theme;
  themeMod.initTheme("dark", false);
  let bashScriptOk = false;
  let bashBodyDragSelected = false;
  let bashFullAnsiOk = false;
  let readAnsiOk = false;
  let grepAnsiOk = false;
  let lsAnsiOk = false;
  let mdPolishOk = false;
  let mdDiagnostic = {};
  try {
    tcBashMulti.invalidate();
    tcBashMultiFull.invalidate();
    tcReadHilite.invalidate();
    tcGrepHilite.invalidate();
    tcLsHilite.invalidate();
    amMd.invalidate();

    // 展开 bashMulti 并验证第 2..3 行源码高亮与 2 列划词不被 press/drag 误拦截
    const bmCol80 = tcBashMulti.render(80);
    const bmClickRow = bmCol80.map(stripAnsi).findIndex((l) => l.includes("$ "));
    tcBashMulti.handleMouse({ type: "click", x: 2, y: bmClickRow, width: 80, height: bmCol80.length, button: "left" });
    const bmExpandedRaw = tcBashMulti.render(80);
    const bmExpandedPlain = bmExpandedRaw.map(stripAnsi);
    const bmSecondRaw = bmExpandedRaw.find((l) => stripAnsi(l).includes("second_secret_line"));
    const bmSecondIdx = bmExpandedPlain.findIndex((l) => l.includes("second_secret_line"));
    const bmPressScript = tcBashMulti.handleMouse({ type: "press", x: 2, y: bmSecondIdx, width: 80, height: bmExpandedRaw.length, button: "left" });
    bashScriptOk = Boolean(bmSecondRaw) && bmSecondRaw !== stripAnsi(bmSecondRaw) && bmExpandedPlain.some((l) => l.includes("third_secret_line"));

    const bashBox = new tuiMod.Container();
    bashBox.addChild(tcBashMulti);
    const bashScreen = new tuiMod.TuiAltScreen(
      {
        columns: 80,
        rows: 16,
        write() {},
        showCursor() {},
        hideCursor() {},
        start() {},
        stop() {},
        onInput() { return () => {}; },
      },
      false,
    );
    bashScreen.start();
    bashScreen.setLayoutRoot(bashBox);
    bashScreen.doRender();
    const bmScreenPlain = bashScreen.previousScreen.map(stripAnsi);
    const bmDragY = bmScreenPlain.findIndex((l) => l.includes("second_secret_line"));
    bashScreen.handleMouseEvent({ x: 4, y: bmDragY, button: 0, release: false });
    bashScreen.handleMouseEvent({ x: 6, y: bmDragY, button: 32, release: false });
    const hasScriptSel = Boolean(bashScreen.getSelectionBounds());
    bashScreen.handleMouseEvent({ x: 6, y: bmDragY, button: 0, release: true });
    bashScreen.stop();
    bashBodyDragSelected = bmPressScript === undefined && bmDragY >= 0 && hasScriptSel && tcBashMulti.render(80).map(stripAnsi).some((l) => l.includes("second_secret_line"));

    await harness.runCommand("fold", "full", tuiCtx);
    tcBashMultiFull.invalidate();
    const bmFullRaw = tcBashMultiFull.render(80);
    const bmFullLine2 = bmFullRaw.find((l) => stripAnsi(l).includes("second_secret_line"));
    bashFullAnsiOk = Boolean(bmFullLine2) && bmFullLine2 !== stripAnsi(bmFullLine2) && bmFullRaw.map(stripAnsi).some((l) => l.includes("bm-full-out"));

    await harness.runCommand("fold", "compact", tuiCtx);
    const expandTool = (comp) => {
      const c = comp.render(80);
      const r = c.map(stripAnsi).findIndex((l) => l.includes("● "));
      comp.handleMouse({ type: "click", x: 2, y: r, width: 80, height: c.length, button: "left" });
      return comp.render(80);
    };
    const readRaw = expandTool(tcReadHilite);
    const readLine40 = readRaw.find((l) => stripAnsi(l).includes("40 const x = 10;"));
    readAnsiOk = Boolean(readLine40) && readLine40 !== stripAnsi(readLine40) && readRaw.map(stripAnsi).some((l) => l.includes("41 return x + 1;"));

    const grepRaw = expandTool(tcGrepHilite);
    const accentAnsi = themeMod.theme.getFgAnsi("accent");
    const grepHeaderRaw = grepRaw.find((l) => stripAnsi(l).includes("Grep ")) ?? "";
    const grepMatchRaw = grepRaw.find((l) => stripAnsi(l).includes("src/foo.ts:12:")) ?? "";
    grepAnsiOk = grepHeaderRaw !== stripAnsi(grepHeaderRaw) && grepMatchRaw.includes(accentAnsi);

    const lsRaw = expandTool(tcLsHilite);
    const lsDirRaw = lsRaw.find((l) => stripAnsi(l).includes("subdir/")) ?? "";
    lsAnsiOk = lsDirRaw.includes(accentAnsi);

    const mdRaw = amMd.render(120);
    const mdPlain = mdRaw.map(stripAnsi);
    const syntaxNumAnsi = themeMod.theme.getFgAnsi("syntaxNumber");
    const warningAnsi = themeMod.theme.getFgAnsi("warning");
    const headRaw = mdRaw.find((l) => stripAnsi(l).includes("headBold")) ?? "";
    const bodyRaw = mdRaw.find((l) => stripAnsi(l).includes("strongVal")) ?? "";
    const linkStartIdx = bodyRaw.indexOf("boldLink");
    const bodyBeforeLink = linkStartIdx >= 0 ? bodyRaw.slice(Math.max(0, linkStartIdx - 24), linkStartIdx) : "";
    const paraIdx = mdPlain.findIndex((l) => l.includes("Body paragraph"));
    const bullet1Idx = mdPlain.findIndex((l) => l.includes("• bullet one"));
    const standaloneMd = new tuiMod.Markdown(
      "Para with **strongVal** and *emVal*\n\n- standalone bullet",
      0,
      0,
      codingAgentMod.getMarkdownTheme(),
    );
    const standaloneRaw = standaloneMd.render(80);
    const standaloneBody = standaloneRaw.find((l) => stripAnsi(l).includes("strongVal")) ?? "";
    const standalonePlain = standaloneRaw.map(stripAnsi);

    mdPolishOk =
      Boolean(syntaxNumAnsi) &&
      Boolean(warningAnsi) &&
      bodyRaw.includes(syntaxNumAnsi) &&
      bodyRaw.includes(warningAnsi) &&
      linkStartIdx > 0 &&
      !bodyBeforeLink.includes(syntaxNumAnsi) &&
      !headRaw.includes(syntaxNumAnsi) &&
      bullet1Idx === paraIdx + 2 &&
      mdPlain[paraIdx + 1]?.trim() === "" &&
      standalonePlain.some((l) => l.includes("- standalone bullet")) &&
      !standalonePlain.some((l) => l.includes("• ")) &&
      !standaloneBody.includes(syntaxNumAnsi) &&
      !standaloneBody.includes(warningAnsi);
    mdDiagnostic = {
      hasSelectionBounds: bashBodyDragSelected,
      headRaw,
      bodyRaw,
      mdPlain,
      standalonePlain,
    };
  } finally {
    tuiCtx.ui.theme = prevUiTheme;
    themeMod.initTheme(undefined, false);
  }

  check(
    "多行 bash 窄屏(48)保留 … (2 more lines) ▸ 且不漏后继行，展开逐行高亮并兼容 full/拖选",
    bmCollapsedRow.includes("… (2 more lines)") &&
      !/…\s*…/.test(bmCollapsedRow) &&
      bmCollapsedRow.includes("▸") &&
      widthOf(bmCollapsedRow) <= 48 &&
      !bmNarrowCollapsed.some((l) => l.includes("second_secret_line") || l.includes("third_secret_line")) &&
      bashScriptOk &&
      bashBodyDragSelected &&
      bashFullAnsiOk,
    JSON.stringify({ bmNarrowCollapsed, bashScriptOk, bashBodyDragSelected, bashFullAnsiOk }),
  );
  check(
    "read/grep/ls 轻量着色与 Assistant 正文 Markdown 强调/• 列表/留白（标题与独立 Markdown 不受影响）",
    readAnsiOk && grepAnsiOk && lsAnsiOk && mdPolishOk,
    JSON.stringify({ readAnsiOk, grepAnsiOk, lsAnsiOk, mdPolishOk, mdDiagnostic }),
  );

  // 三档组件多宽度扫描 [24, 28, 36, 48, 64, 80, 120] 零溢出且零 ╭╮╰╯│
  const modeSweepOverflow = [];
  let modeSweepRows = 0;
  for (const mode of ["clean", "compact", "full"]) {
    await harness.runCommand("fold", mode, tuiCtx);
    for (const w of [24, 28, 36, 48, 64, 80, 120]) {
      const sets = [
        ["compactThink", compactThinkComp.render(w)],
        ["fullThink", fullThinkComp.render(w)],
        ["darkEdit", tcDarkEdit.render(w)],
        ["writeAlias", tcWriteAlias.render(w)],
        ["histNested", tcHistNested.render(w)],
        ["errHead", errComp1.render(w)],
        ["nestedAm1", amN1.render(w)],
        ["nestedAm2", amN2.render(w)],
        ["nestedBash", tcNBash.render(w)],
        ["bashMulti", tcBashMulti.render(w)],
        ["readHilite", tcReadHilite.render(w)],
        ["grepHilite", tcGrepHilite.render(w)],
        ["lsHilite", tcLsHilite.render(w)],
        ["amMd", amMd.render(w)],
      ];
      for (const [label, rows] of sets) {
        modeSweepRows += rows.length;
        for (const row of rows) {
          const vw = widthOf(row);
          if (vw > w || hasBoxChars(stripAnsi(row))) {
            modeSweepOverflow.push({ mode, w, label, vw, plain: stripAnsi(row) });
          }
        }
      }
    }
  }
  check(
    "三档折叠全组件 [24..120] 缩放零溢出且零框线/竖线",
    modeSweepRows > 0 && modeSweepOverflow.length === 0,
    JSON.stringify({ modeSweepRows, overflow: modeSweepOverflow.slice(0, 3) }),
  );

  await harness.runCommand("fold", "clean", tuiCtx);
  await harness.emit("session_shutdown", {}, tuiCtx);
  check(
    "最终 session_shutdown 干净还原全部六类宿主原型（Assistant/User/InteractiveMode/TuiAltScreen/Container/Markdown）",
    allPrototypesRestored(),
  );

  // ---- H. Pi 1.6 /resume (renderBeforeBind: true) 预挂载恢复、第三方工具换行压平与 codemode 摘要 ----
  const resumedHarness = createMockPi();
  uiFactory(resumedHarness.api);
  const resumedTuiCtx = makeCtx("tui");
  const cmMultiMsg = {
    role: "assistant",
    timestamp: 9901,
    content: [
      { type: "thinking", thinking: "Pre-bind thought 1" },
      { type: "toolCall", id: "cm-multi", name: "codemode", arguments: { code: "const a = 1;\r\nconst b = 2;\nreturn a + b;" } },
    ],
  };
  const cmMultiRes = {
    role: "toolResult",
    toolCallId: "cm-multi",
    toolName: "codemode",
    isError: false,
    content: [{ type: "text", text: "Script completed\nWall time 0.5 seconds\nOutput:\n{\"ok\":true}" }],
    details: {
      calls: [
        { id: "rc-1", name: "read", arguments: { path: "r.ts" }, status: "ok", durationMs: 5 },
        { id: "rc-2", name: "bash", arguments: { command: "ls" }, status: "ok", durationMs: 8 },
      ],
    },
  };
  const cmPlainMsg = {
    role: "assistant",
    timestamp: 9902,
    content: [
      { type: "toolCall", id: "cm-plain", name: "codemode", arguments: { code: "return 42" } },
      { type: "toolCall", id: "cm-err", name: "codemode", arguments: { code: "throw 1" } },
      { type: "toolCall", id: "cor-pre", name: "context_output_read", arguments: { id: "out-1", offset: 0, full: false } },
      { type: "toolCall", id: "read-pre", name: "read", arguments: { path: "a.ts" } },
    ],
  };
  const cmPlainRes = {
    role: "toolResult",
    toolCallId: "cm-plain",
    toolName: "codemode",
    isError: false,
    content: [{ type: "text", text: "Script completed\nWall time 0.4 seconds\nOutput:\n{\"answer\":42}" }],
  };
  const cmErrRes = {
    role: "toolResult",
    toolCallId: "cm-err",
    toolName: "codemode",
    isError: true,
    content: [
      { type: "text", text: "Script failed\nWall time 0.2 seconds\nOutput:\n" },
      { type: "text", text: "ignored tail" },
    ],
    details: { error: "ReferenceError: boom\n  at x:1" },
  };
  const corRes = {
    role: "toolResult",
    toolCallId: "cor-pre",
    toolName: "context_output_read",
    isError: false,
    content: [{ type: "text", text: "chunk line 1\nchunk line 2" }],
  };
  const readPreRes = {
    role: "toolResult",
    toolCallId: "read-pre",
    toolName: "read",
    isError: false,
    content: [{ type: "text", text: "const pre = 1;" }],
  };
  const preTextMsg = {
    role: "assistant",
    timestamp: 9903,
    content: [{ type: "text", text: "Pre-bind answer with **resumeBold**." }],
  };
  resumedTuiCtx.branch.push(
    { type: "message", message: { role: "user", content: "resume test" } },
    { type: "message", message: cmMultiMsg },
    { type: "message", message: cmMultiRes },
    { type: "message", message: cmPlainMsg },
    { type: "message", message: cmPlainRes },
    { type: "message", message: cmErrRes },
    { type: "message", message: corRes },
    { type: "message", message: readPreRes },
    { type: "message", message: preTextMsg },
  );

  // 关键时序：先按 renderBeforeBind=true 构造历史组件，且模拟预挂载期间已实际渲染一帧，再触发 session_start
  const preCmDef = resumedHarness.resolveToolRenderer("codemode", undefined);
  const preCorDef = resumedHarness.resolveToolRenderer("context_output_read", undefined);
  const preReadDef = resumedHarness.resolveToolRenderer("read", realReadDef);
  const amPre1 = new AssistantMessageComponent(cmMultiMsg, true);
  const tcPreCmMulti = new ToolExecutionComponent("codemode", "cm-multi", cmMultiMsg.content[1].arguments, { outputPad: 0 }, preCmDef, fakeUi, workDir);
  tcPreCmMulti.updateResult(cmMultiRes, false);
  const tcPreCmPlain = new ToolExecutionComponent("codemode", "cm-plain", cmPlainMsg.content[0].arguments, { outputPad: 0 }, preCmDef, fakeUi, workDir);
  tcPreCmPlain.updateResult(cmPlainRes, false);
  const tcPreCmErr = new ToolExecutionComponent("codemode", "cm-err", cmPlainMsg.content[1].arguments, { outputPad: 0 }, preCmDef, fakeUi, workDir);
  tcPreCmErr.updateResult(cmErrRes, false);
  const tcPreCor = new ToolExecutionComponent("context_output_read", "cor-pre", cmPlainMsg.content[2].arguments, { outputPad: 0 }, preCorDef, fakeUi, workDir);
  tcPreCor.updateResult(corRes, false);
  const tcPreRead = new ToolExecutionComponent("read", "read-pre", cmPlainMsg.content[3].arguments, { outputPad: 0 }, preReadDef, fakeUi, workDir);
  tcPreRead.updateResult(readPreRes, false);
  const amPreText = new AssistantMessageComponent(preTextMsg, true);
  // 模拟 session_start 之前宿主异步重绘先跑了一帧 render(80)（建立 Markdown.blocks 缓存）
  amPre1.render(80);
  amPreText.render(80);

  await resumedHarness.emit("session_start", { reason: "resume" }, resumedTuiCtx);

  const preCleanAm1 = amPre1.render(80).map(stripAnsi);
  const preCleanSiblings = [
    ...tcPreCmMulti.render(80),
    ...tcPreCmPlain.render(80),
    ...tcPreCmErr.render(80),
    ...tcPreCor.render(80),
    ...tcPreRead.render(80),
  ];
  let preBindMarkdownStyled = false;
  const prevResumedTheme = resumedTuiCtx.ui.theme;
  resumedTuiCtx.ui.theme = themeMod.theme;
  themeMod.initTheme("dark", false);
  try {
    const preTextRaw = amPreText.render(80);
    const resumeBoldLine = preTextRaw.find((l) => stripAnsi(l).includes("resumeBold")) ?? "";
    const syntaxNumAnsi = themeMod.theme.getFgAnsi("syntaxNumber");
    preBindMarkdownStyled = Boolean(syntaxNumAnsi) && resumeBoldLine.includes(syntaxNumAnsi);
  } finally {
    resumedTuiCtx.ui.theme = prevResumedTheme;
    themeMod.initTheme(undefined, false);
  }

  await resumedHarness.runCommand("fold", "compact", resumedTuiCtx);
  const cmMultiCompact = tcPreCmMulti.render(80).map(stripAnsi);
  const cmPlainCompact = tcPreCmPlain.render(80).map(stripAnsi);
  const cmErrCompact = tcPreCmErr.render(80).map(stripAnsi);
  const corCompact = tcPreCor.render(80).map(stripAnsi);
  const readPreCompact = tcPreRead.render(80).map(stripAnsi);

  const resumeSweepOverflow = [];
  for (const mode of ["clean", "compact", "full"]) {
    await resumedHarness.runCommand("fold", mode, resumedTuiCtx);
    for (const w of [24, 36, 48, 80, 120]) {
      for (const [label, comp] of [
        ["amPre1", amPre1],
        ["amPreText", amPreText],
        ["cmMulti", tcPreCmMulti],
        ["cmPlain", tcPreCmPlain],
        ["cmErr", tcPreCmErr],
        ["cor", tcPreCor],
        ["readPre", tcPreRead],
      ]) {
        for (const row of comp.render(w)) {
          const plain = stripAnsi(row);
          const vw = widthOf(row);
          if (vw > w || row.includes("\n") || hasBoxChars(plain)) {
            resumeSweepOverflow.push({ mode, w, label, vw, plain });
          }
        }
      }
    }
  }

  check(
    "/resume (renderBeforeBind: true) 补救历史 Thinking/codemode/Markdown 且多行参数压平、剥离样板头并全宽零换行溢出",
    Boolean(preCmDef) &&
      preCleanAm1.some((l) => l.includes("Done (codemode 3 · context_output_read 1 · read 1 · 1 thought) ▸")) &&
      !preCleanAm1.some((l) => l.includes("failed")) &&
      !preCleanAm1.some((l) => l.includes("Thinking...")) &&
      preCleanSiblings.length === 0 &&
      preBindMarkdownStyled &&
      cmMultiCompact.some((l) => l.includes("⚙ codemode(code=const a = 1; const b = 2;")) &&
      cmMultiCompact.some((l) => l.includes("└ 2 nested calls")) &&
      cmMultiCompact.every((l) => !l.includes("\n")) &&
      cmPlainCompact.some((l) => l.includes('└ {"answer":42}')) &&
      !cmPlainCompact.some((l) => l.includes("Script completed")) &&
      cmErrCompact.some((l) => l.includes("└ ReferenceError: boom")) &&
      corCompact.some((l) => l.includes("⚙ context_output_read(offset=0 · id=out-1) ▸")) &&
      corCompact.some((l) => l.includes("└ chunk line 1")) &&
      readPreCompact.some((l) => l.includes("Read a.ts ▸")) &&
      resumeSweepOverflow.length === 0,
    JSON.stringify({ preCleanAm1, preCleanSiblings, preBindMarkdownStyled, cmMultiCompact, cmPlainCompact, cmErrCompact, corCompact, readPreCompact, resumeSweepOverflow: resumeSweepOverflow.slice(0, 3) }),
  );

  await resumedHarness.emit("session_shutdown", {}, resumedTuiCtx);
  check(
    "/resume 实例 session_shutdown 还原全部原型且 toolRenderer 恢复透传",
    allPrototypesRestored() && resumedHarness.resolveToolRenderer("codemode", undefined) === undefined,
  );

  // ---- K. Subagent 统一入口、对话流与侧栏直达、后台任务状态刷新与会话周期 ----
  const subHarness = createMockPi();
  uiFactory(subHarness.api);
  const subCtx = makeCtx("tui");
  const origAppendCustom = (customType, content, display, details) => {
    subCtx.branch.push({ type: "custom_message", customType, content, display, details, timestamp: new Date().toISOString() });
  };
  subCtx.sessionManager.appendCustomMessageEntry = origAppendCustom;
  const openedOverlays = [];
  let sidebarOverlayComp = null;
  subCtx.ui.custom = (factory, opts) => {
    // 跳过 Atelier 持久化侧栏 overlay，捕获并保持交互式 Subagent Viewer 句柄以验证单实例防叠加
    if (opts?.overlayOptions && typeof opts.overlayOptions === "function") {
      sidebarOverlayComp = factory(subCtx.fakeTui, subCtx.ui.theme, {}, () => {});
      return new Promise(() => {});
    }
    return new Promise((resolve) => {
      const comp = factory(subCtx.fakeTui, subCtx.ui.theme, {}, () => resolve(undefined));
      openedOverlays.push({ comp, done: () => resolve(undefined) });
    });
  };
  await subHarness.emit("session_start", { reason: "startup" }, subCtx);

  const subMsg = {
    role: "assistant",
    id: "sub-host-msg",
    timestamp: 10001,
    content: [
      { type: "toolCall", id: "sub-host-call-1", name: "bg_delegate", arguments: { name: "中文子代理排查", task: "定位中文算宽 bug" } },
      { type: "toolCall", id: "sub-host-call-2", name: "bg_delegate", arguments: { name: "后台代码审查" } },
    ],
  };
  const subRes1 = {
    role: "toolResult",
    toolCallId: "sub-host-call-1",
    toolName: "bg_delegate",
    isError: false,
    content: [{ type: "text", text: "子代理一完成：**定位**中文算宽 bug\n\n- 第一项验证" }],
    details: { task: { id: "deleg_host_1", name: "中文子代理排查", status: "completed", delegate: { route: { qualifiedId: "gpt-6" } } } },
  };
  const subRes2 = {
    role: "toolResult",
    toolCallId: "sub-host-call-2",
    toolName: "bg_delegate",
    isError: false,
    content: [{ type: "text", text: "delegate ok" }],
    details: { task: { id: "deleg_host_2", name: "后台代码审查", status: "running", delegate: { route: { qualifiedId: "gpt-6" } } } },
  };

  await subHarness.emit("agent_start", {}, subCtx);
  await subHarness.emit("message_update", { message: subMsg }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "sub-host-call-1", toolName: "bg_delegate", args: subMsg.content[0].arguments }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "sub-host-call-1", toolName: "bg_delegate", args: subMsg.content[0].arguments, result: subRes1, isError: false }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "sub-host-call-2", toolName: "bg_delegate", args: subMsg.content[1].arguments }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "sub-host-call-2", toolName: "bg_delegate", args: subMsg.content[1].arguments, result: subRes2, isError: false }, subCtx);
  await subHarness.emit("agent_end", {}, subCtx);

  const subRenderer1 = subHarness.resolveToolRenderer("bg_delegate", {
    renderShell: "default",
    renderResult: () => ({ render: () => ["╭─ broken upstream ─╮", "│ bad box │", "╰───────────────────╯"], invalidate() {} }),
  });
  const subRenderer2 = subHarness.resolveToolRenderer("bg_delegate", undefined);
  const fakeTcUi = { requestRender() {} };
  const tcSub1 = new ToolExecutionComponent("bg_delegate", "sub-host-call-1", subMsg.content[0].arguments, { outputPad: 0 }, subRenderer1, fakeTcUi, workDir);
  tcSub1.updateResult(subRes1, false);
  const tcSub2 = new ToolExecutionComponent("bg_delegate", "sub-host-call-2", subMsg.content[1].arguments, { outputPad: 0 }, subRenderer2, fakeTcUi, workDir);
  tcSub2.updateResult(subRes2, false);

  await subHarness.runCommand("fold", "clean", subCtx);
  const cleanAnchorLines = tcSub1.render(90).map(stripAnsi);
  const cleanRow1Idx = cleanAnchorLines.findIndex((l) => l.includes("中文子代理排查"));
  const cleanRow2Idx = cleanAnchorLines.findIndex((l) => l.includes("后台代码审查"));

  // 验证单击 folded 子代理行经由 ToolExecutionComponent.handleMouse 直接打开单个无边框 Viewer，再点第二行切换任务而不叠开第二层 overlay
  tcSub1.handleMouse({ type: "click", button: "left", x: 10, y: cleanRow1Idx, width: 90, height: cleanAnchorLines.length });
  await new Promise((r) => setTimeout(r, 10));
  const viewerLinesFirst = openedOverlays[0]?.comp?.render?.(110)?.map(stripAnsi) ?? [];
  tcSub1.handleMouse({ type: "click", button: "left", x: 10, y: cleanRow2Idx, width: 90, height: cleanAnchorLines.length });
  await new Promise((r) => setTimeout(r, 10));
  const viewerLinesSecond = openedOverlays[0]?.comp?.render?.(110)?.map(stripAnsi) ?? [];
  openedOverlays[0]?.done?.();
  await new Promise((r) => setTimeout(r, 10));

  // Ctrl+O 展开态不渲染上游 broken box，保持无框且首行 [打开详情 ↗] 可用
  tcSub1.setExpanded(true);
  const expandedSub1 = tcSub1.render(90).map(stripAnsi);

  // 验证 thinking + 子代理工具同组时在 clean 折叠态直接呈现子代理行且点击直开 Viewer（P1 + P2-2）
  const thinkSubMsg = {
    role: "assistant",
    id: "think-sub-msg",
    timestamp: 10002,
    content: [
      { type: "thinking", thinking: "先推理再派发子代理" },
      { type: "toolCall", id: "think-sub-call-1", name: "bg_delegate", arguments: { name: "先思考再子代理任务" } },
    ],
  };
  const thinkSubRes = {
    role: "toolResult",
    toolCallId: "think-sub-call-1",
    toolName: "bg_delegate",
    isError: false,
    content: [{ type: "text", text: "先思考组完成结果" }],
    details: { task: { id: "deleg_think_1", name: "先思考再子代理任务", status: "completed", delegate: { route: { qualifiedId: "gpt-6" } } } },
  };
  await subHarness.emit("agent_start", {}, subCtx);
  const amThinkSub = new AssistantMessageComponent(thinkSubMsg, false);
  await subHarness.emit("message_update", { message: thinkSubMsg }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "think-sub-call-1", toolName: "bg_delegate", args: thinkSubMsg.content[1].arguments }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "think-sub-call-1", toolName: "bg_delegate", args: thinkSubMsg.content[1].arguments, result: thinkSubRes, isError: false }, subCtx);
  await subHarness.emit("agent_end", {}, subCtx);

  const tcThinkSub = new ToolExecutionComponent("bg_delegate", "think-sub-call-1", thinkSubMsg.content[1].arguments, { outputPad: 0 }, subRenderer1, fakeTcUi, workDir);
  tcThinkSub.updateResult(thinkSubRes, false);
  const thinkSiblingCollapsed = tcThinkSub.render(90).map(stripAnsi);
  const amThinkAnchorLines = amThinkSub.render(90).map(stripAnsi);
  const amSubRowIdx = amThinkAnchorLines.findIndex((l) => l.includes("先思考再子代理任务") && l.includes("✓ completed"));
  amThinkSub.handleMouse({ type: "click", button: "left", x: 10, y: amSubRowIdx, width: 90, height: amThinkAnchorLines.length });
  await new Promise((r) => setTimeout(r, 10));
  const thinkViewerLines = openedOverlays[1]?.comp?.render?.(110)?.map(stripAnsi) ?? [];
  openedOverlays[1]?.done?.();
  await new Promise((r) => setTimeout(r, 10));

  // P2-2: 后台工具状态变更通知必须触发 TUI requestRender（不依赖侧栏开着）且实际把行更新为 ✓ completed
  let subRequestRenders = 0;
  const origSubRequestRender = subCtx.ui.requestRender;
  subCtx.ui.requestRender = (...a) => {
    subRequestRenders += 1;
    return origSubRequestRender?.(...a);
  };
  await subHarness.emit("tool_execution_update", {
    toolCallId: "sub-host-call-2",
    toolName: "bg_delegate",
    args: subMsg.content[1].arguments,
    partialResult: { details: { task: { id: "deleg_host_2", name: "后台代码审查", status: "completed" } } },
  }, subCtx);
  await subHarness.emit("tool_execution_end", {
    toolCallId: "sub-host-call-3",
    toolName: "bg_run",
    args: { name: "宿主\t\u001b]8;;https://x\u0007\u009b31m\u001b(B命令日志", command: "echo hi" },
    result: { content: [{ type: "text", text: "hi" }], details: { task: { id: "bghost3", name: "宿主\t\u001b]8;;https://x\u0007\u009b31m\u001b(B命令日志", command: "echo hi", status: "completed" } } },
    isError: false,
  }, subCtx);
  const sidebarSubRaw = sidebarOverlayComp?.render?.(34) ?? [];
  const sidebarSubLines = sidebarSubRaw.map(stripAnsi);
  subCtx.ui.requestRender = origSubRequestRender;
  tcSub1.setExpanded(false);
  const cleanAfterBgDone = tcSub1.render(90).map(stripAnsi);

  // pi-subagents 工具动态判别：action="list" 走普通工具渲染，launch call 走 Subagent 卡片与查看器
  const piSubRenderer = subHarness.resolveToolRenderer("subagent", {
    renderShell: "default",
    renderResult: () => ({ render: () => ["normal list output"], invalidate() {} }),
  });
  const piListMsg = {
    role: "assistant",
    id: "pi-sub-list-msg",
    timestamp: 10003,
    content: [{ type: "toolCall", id: "pi-sub-list-1", name: "subagent", arguments: { action: "list" } }],
  };
  const piListRes = {
    role: "toolResult",
    toolCallId: "pi-sub-list-1",
    toolName: "subagent",
    isError: false,
    content: [{ type: "text", text: "Agents: explore" }],
    details: { mode: "management", agents: [] },
  };
  const piLaunchMsg = {
    role: "assistant",
    id: "pi-sub-launch-msg",
    timestamp: 10004,
    content: [{ type: "toolCall", id: "pi-sub-launch-1", name: "subagent", arguments: { agent: "explore", task: "排查主机 subagent", async: false } }],
  };
  const piLaunchRes = {
    role: "toolResult",
    toolCallId: "pi-sub-launch-1",
    toolName: "subagent",
    isError: false,
    content: [{ type: "text", text: "已定位主机路径" }],
    details: {
      mode: "single",
      runId: "pi-sub-host-1",
      results: [{
        index: 0,
        agent: "explore",
        task: "[prompt redacted]",
        sessionName: "explore: 排查主机 subagent",
        exitCode: 0,
        finalOutput: "已定位主机路径",
        model: "codex-newapi/gpt-6.1-terra",
        progressSummary: { durationMs: 4200 },
      }],
    },
  };
  const piListErrArgs = { action: "list" };
  const piListErrRes = {
    role: "toolResult",
    toolCallId: "pi-sub-list-err-1",
    toolName: "subagent",
    isError: true,
    content: [{ type: "text", text: "list failed" }],
    details: {},
  };
  await subHarness.emit("agent_start", {}, subCtx);
  await subHarness.emit("message_update", { message: piListMsg }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "pi-sub-list-1", toolName: "subagent", args: piListMsg.content[0].arguments }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-sub-list-1", toolName: "subagent", result: piListRes, isError: false }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "pi-sub-list-err-1", toolName: "subagent", args: piListErrArgs }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-sub-list-err-1", toolName: "subagent", result: piListErrRes, isError: true }, subCtx);
  await subHarness.emit("agent_end", {}, subCtx);

  await subHarness.emit("agent_start", {}, subCtx);
  await subHarness.emit("message_update", { message: piLaunchMsg }, subCtx);
  await subHarness.emit("tool_execution_start", { toolCallId: "pi-sub-launch-1", toolName: "subagent", args: piLaunchMsg.content[0].arguments }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-sub-launch-1", toolName: "subagent", result: piLaunchRes, isError: false }, subCtx);
  await subHarness.emit("agent_end", {}, subCtx);

  const tcPiList = new ToolExecutionComponent("subagent", "pi-sub-list-1", piListMsg.content[0].arguments, { outputPad: 0 }, piSubRenderer, fakeTcUi, workDir);
  tcPiList.updateResult(piListRes, false);
  const piListCompact = tcPiList.render(90).map(stripAnsi);
  tcPiList.setExpanded(true);
  const piListExpanded = tcPiList.render(90).map(stripAnsi);
  const tcPiLaunch = new ToolExecutionComponent("subagent", "pi-sub-launch-1", piLaunchMsg.content[0].arguments, { outputPad: 0 }, piSubRenderer, fakeTcUi, workDir);
  tcPiLaunch.updateResult(piLaunchRes, false);
  const piLaunchCompact = tcPiLaunch.render(90).map(stripAnsi);

  // 前台 tasks / chain（end 省略 args）：完成后不留 running 父卡
  const piTasksArgs = { tasks: [{ agent: "explore", task: "并行任务一" }, { agent: "explore", task: "并行任务二" }] };
  const piChainArgs = { chain: [{ agent: "explore", task: "串行步一" }, { agent: "general", task: "串行步二" }] };
  await subHarness.emit("tool_execution_start", { toolCallId: "pi-tasks-call", toolName: "subagent", args: piTasksArgs }, subCtx);
  await subHarness.emit("tool_execution_update", { toolCallId: "pi-tasks-call", toolName: "subagent", partialResult: { details: { mode: "parallel", runId: "host-par-1", results: [{ index: 0, agent: "explore", task: "[prompt redacted]", exitCode: 0, progress: { status: "running" } }] } } }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-tasks-call", toolName: "subagent", isError: false, result: { details: { mode: "parallel", runId: "host-par-1", results: [{ index: 0, agent: "explore", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 1200 } }, { index: 1, agent: "explore", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 2100 } }] } } }, subCtx);

  await subHarness.emit("tool_execution_start", { toolCallId: "pi-chain-call", toolName: "subagent", args: piChainArgs }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-chain-call", toolName: "subagent", isError: false, result: { details: { mode: "chain", runId: "host-chain-1", results: [{ index: 0, agent: "explore", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 1100 } }, { index: 1, agent: "general", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 1400 } }] } } }, subCtx);

  // pi-subagents 0.90.0 real mode:"workflow" sequence (update/end omit args; children carry independent runIds)
  await subHarness.emit("tool_execution_start", { toolCallId: "pi-wf-call", toolName: "subagent", args: piTasksArgs }, subCtx);
  await subHarness.emit("tool_execution_update", { toolCallId: "pi-wf-call", toolName: "subagent", partialResult: { details: { mode: "workflow", runId: "host-wf-1", results: [] } } }, subCtx);
  await subHarness.emit("tool_execution_end", { toolCallId: "pi-wf-call", toolName: "subagent", isError: false, result: { details: { mode: "workflow", runId: "host-wf-1", results: [{ runId: "host-wf-child-1", index: 0, agent: "explore", sessionName: "workflow子一", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 1300 } }, { runId: "host-wf-child-2", index: 0, agent: "general", sessionName: "workflow子二", task: "[prompt redacted]", exitCode: 0, progressSummary: { durationMs: 1600 } }] } } }, subCtx);

  // triggerTurn=false 的 subagent-notify（仅 appendCustomMessageEntry，无 message_end）+ CustomMessageComponent 点击直开 Viewer + paused->interrupted
  const notifyDetails = { runs: [{ runId: "pi-notify-live-1", agent: "general", status: "paused", durationMs: 6500 }] };
  subCtx.sessionManager.appendCustomMessageEntry("subagent-notify", "后台任务暂停", true, notifyDetails);
  const cmNotify = new CustomMessageComponent(
    { role: "custom", customType: "subagent-notify", content: "后台任务暂停", display: true, timestamp: Date.now(), details: notifyDetails },
    undefined,
    subCtx.ui.theme,
    0,
  );
  const cmNotifyLines = cmNotify.render(90).map(stripAnsi);
  const notifyInspectRow = cmNotifyLines.findIndex((l) => l.includes("[查看 ↗]") && l.includes("interrupted"));
  if (notifyInspectRow >= 0) {
    cmNotify.handleMouse({ type: "click", button: "left", x: 10, y: notifyInspectRow, width: 90, height: cmNotifyLines.length });
    await new Promise((r) => setTimeout(r, 10));
  }
  const notifyOverlay = openedOverlays.pop();
  const notifyViewerLines = notifyOverlay?.comp?.render?.(110)?.map(stripAnsi) ?? [];
  notifyOverlay?.done?.();
  await new Promise((r) => setTimeout(r, 10));
  const piLaunchSidebarLines = (sidebarOverlayComp?.render?.(34) ?? []).map(stripAnsi);

  await subHarness.emit("session_shutdown", {}, subCtx);
  const smHookRestored = subCtx.sessionManager.appendCustomMessageEntry === origAppendCustom;
  const cleanAfterSubShutdown = allPrototypesRestored();

  // 同一条异步记录：右栏只显示任务，费用曲线由 /ui usage 单独打开。
  const asyncDir = join(workDir, "async-usage");
  mkdirSync(asyncDir);
  const runId = "async-usage";
  writeFileSync(join(asyncDir, "status.json"), JSON.stringify({
    runId, sessionId: subCtx.sessionManager.getSessionId(), state: "completed", startedAt: 1000, endedAt: 6000,
    steps: [{ agent: "explore", sessionName: "侧栏测试", status: "completed" }],
  }));
  writeFileSync(join(asyncDir, "events.jsonl"), JSON.stringify({
    type: "message_end", subagentSource: "child", subagentRunId: runId, subagentStepIndex: 0,
    subagentAgent: "explore", observedAt: 6000, message: { role: "assistant", usage: { cost: { total: 0.25 } } },
  }) + "\n");
  subCtx.branch.push({ type: "message", message: { role: "toolResult", toolCallId: "async-test", toolName: "subagent",
    details: { mode: "single", runId, asyncId: runId, asyncDir, agent: "explore" } } });
  await subHarness.emit("session_start", { reason: "resume" }, subCtx);
  const asyncRows = sidebarOverlayComp.render(44).map(stripAnsi);
  let graph = [];
  subCtx.ui.custom = async (factory) => {
    const overlay = factory(subCtx.fakeTui, subCtx.ui.theme, {}, () => {});
    graph = overlay.render(80).map(stripAnsi);
    overlay.handleInput("\x1b");
  };
  await subHarness.runCommand("ui", "usage", subCtx);
  check("异步恢复：右栏一行任务且不显示费用图，/ui usage 保留曲线",
    asyncRows.filter((line) => line.includes("侧栏测试")).length === 1 &&
      !asyncRows.some((line) => /Cost per agent|expand graph/.test(line)) &&
      graph.some((line) => line.includes("Cost per agent · 1")), JSON.stringify({ asyncRows, graph }));
  await subHarness.emit("session_shutdown", {}, subCtx);
  const cleanBeforePreBind = allPrototypesRestored();

  // /resume pre-bind 场景（与 subHarness 严格串行，避免共享原型叠加）：session_start 前已渲染的子代理工具，重建后仍能响应异步完成刷新
  const preBindSubHarness = createMockPi();
  uiFactory(preBindSubHarness.api);
  const preBindSubCtx = makeCtx("tui");
  let preBindSubReqs = 0;
  preBindSubCtx.ui.requestRender = () => {
    preBindSubReqs += 1;
  };
  const preBindCall = {
    role: "assistant",
    id: "prebind-sub-msg",
    timestamp: 10005,
    content: [{ type: "toolCall", id: "prebind-sub-call", name: "bg_delegate", arguments: { name: "预挂载异步任务" } }],
  };
  const preBindInitRes = {
    role: "toolResult",
    toolCallId: "prebind-sub-call",
    toolName: "bg_delegate",
    isError: false,
    content: [{ type: "text", text: "started" }],
    details: { task: { id: "deleg_prebind_1", name: "预挂载异步任务", status: "running", startTime: Date.parse("2026-11-30T00:10:00.000Z") } },
  };
  preBindSubCtx.branch.push(
    { type: "message", message: { role: "user", content: "resume subagent" } },
    { type: "message", message: preBindCall },
    { type: "message", message: preBindInitRes },
  );
  const preBindSubDef = preBindSubHarness.resolveToolRenderer("bg_delegate", undefined);
  const tcPreSub = new ToolExecutionComponent("bg_delegate", "prebind-sub-call", preBindCall.content[0].arguments, { outputPad: 0 }, preBindSubDef, fakeTcUi, workDir);
  tcPreSub.updateResult(preBindInitRes, false);
  tcPreSub.render(90);
  await preBindSubHarness.emit("session_start", { reason: "resume" }, preBindSubCtx);
  await preBindSubHarness.runCommand("fold", "clean", preBindSubCtx);
  const reqsBeforeCompletion = preBindSubReqs;
  await preBindSubHarness.emit("tool_execution_update", {
    toolCallId: "prebind-sub-call",
    toolName: "bg_delegate",
    args: preBindCall.content[0].arguments,
    partialResult: { details: { task: { id: "deleg_prebind_1", name: "预挂载异步任务", status: "completed", endTime: Date.now() } } },
  }, preBindSubCtx);
  await preBindSubHarness.emit("tool_execution_end", {
    toolCallId: "prebind-sub-call",
    toolName: "bg_delegate",
    args: preBindCall.content[0].arguments,
    result: { details: { task: { id: "deleg_prebind_1", name: "预挂载异步任务", status: "completed", endTime: Date.now() } } },
    isError: false,
  }, preBindSubCtx);
  const preBindRenderedAfter = tcPreSub.render(90).map(stripAnsi);
  await preBindSubHarness.emit("session_shutdown", {}, preBindSubCtx);

  check(
    "宿主 Subagent 统一接入：clean 单击直开、先思考同组可见可点、防幽灵与无ended_at收敛、后台状态刷新与卸装还原",
    cleanRow1Idx > 0 &&
      cleanAnchorLines[cleanRow1Idx]?.includes("✓ completed") &&
      cleanRow2Idx > cleanRow1Idx &&
      openedOverlays.length === 2 &&
      viewerLinesFirst.some((l) => l.includes("中文子代理排查")) &&
      viewerLinesFirst.some((l) => l.includes("定位中文算宽 bug")) &&
      viewerLinesFirst.some((l) => l.includes("第一项验证")) &&
      sidebarSubLines.some((l) => l.includes("── bg shells")) &&
      sidebarSubLines.some((l) => l.includes("3a · 1bg") || l.includes("2a · 1bg")) &&
      sidebarSubLines.some((l) => l.includes("宿主 命令日志")) &&
      sidebarSubRaw.every((l) => widthOf(l) <= 34 && !/\u001b\[[0-9;?]*[A-Za-ln-z~]|\u001b\]|\u009b|[\r\t\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f-\u009f]/.test(l)) &&
      viewerLinesFirst.every((l) => !l.includes("tool:sub-host-call-1")) &&
      viewerLinesFirst.every((l) => !hasBoxChars(l) && widthOf(l) <= 110) &&
      viewerLinesSecond.some((l) => l.includes("后台代码审查")) &&
      thinkSiblingCollapsed.length === 0 &&
      amSubRowIdx > 1 &&
      thinkViewerLines.some((l) => l.includes("先思考组完成结果")) &&
      subRequestRenders >= 1 &&
      cleanAfterBgDone.some((l) => l.includes("后台代码审查") && l.includes("✓ completed")) &&
      cleanBeforePreBind &&
      preBindSubReqs > reqsBeforeCompletion &&
      preBindRenderedAfter.some((l) => l.includes("预挂载异步任务") && l.includes("✓ completed")) &&
      expandedSub1.every((l) => !hasBoxChars(l) && !l.includes("broken upstream")) &&
      expandedSub1.some((l) => l.includes("[打开详情 ↗]")) &&
      cleanAfterSubShutdown &&
      allPrototypesRestored(),
    JSON.stringify({ cleanRow1Idx, cleanRow2Idx, overlayCount: openedOverlays.length, amSubRowIdx, subRequestRenders, cleanAfterSubShutdown, cleanBeforePreBind }),
  );
  check(
    "宿主 subagent 工具按 args 动态区分：管理错误无幽灵卡、4s 时长保留、tasks/chain 零 running 残留与 notify [查看 ↗]",
    piListCompact.every((l) => !l.includes("[查看 ↗]")) &&
      piListExpanded.some((l) => l.includes("normal list output")) &&
      piLaunchCompact.some((l) => l.includes("explore: 排查主机 subagent") && l.includes("4s") && l.includes("[查看 ↗]")) &&
      piLaunchSidebarLines.some((l) => l.includes("explore: 排查主机") && l.includes("4s")) &&
      piLaunchSidebarLines.every((l) => !l.includes("✗ subagent") && !l.includes("◐")) &&
      notifyInspectRow >= 0 &&
      notifyViewerLines.some((l) => l.includes("pi-notify-live-1") || l.includes("interrupted")) &&
      smHookRestored &&
      cleanAfterSubShutdown &&
      allPrototypesRestored(),
    JSON.stringify({ piListCompact, piLaunchCompact, piLaunchSidebarLines, cmNotifyLines, notifyInspectRow, notifyViewerLines: notifyViewerLines.slice(0, 4), smHookRestored }),
  );

  for (const [rel, pkg] of [
    ["vendor/agent-skills/package.json", { name: "agent-skills", version: "0.1.0" }],
    ["vendor/context-mode/package.json", { name: "agent-skills-context-mode", version: "2.2.1" }],
    ["npm/node_modules/@scope/demo/package.json", { name: "@scope/demo", version: "1.2.3" }],
    ["vendor/obj-pkg/package.json", { name: "obj-pkg", version: "0.5.0" }],
  ]) {
    const target = join(agentDir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(pkg));
  }
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: [
        "npm:@scope/demo@1.2.3",
        "vendor/context-mode",
        "vendor/agent-skills",
        { source: "vendor/obj-pkg" },
        "vendor/missing-ghost",
      ],
    }),
  );
  const pkgRows = installedPackages();
  check(
    "右侧栏 Plugins 面板按 AGENT_DIR 解析 vendor 相对路径并支持 { source } 对象且过滤幽灵包",
    JSON.stringify(pkgRows) ===
      JSON.stringify([
        { name: "demo", version: "1.2.3" },
        { name: "context-mode", version: "2.2.1" },
        { name: "agent-skills", version: "0.1.0" },
        { name: "obj-pkg", version: "0.5.0" },
      ]),
    JSON.stringify(pkgRows),
  );
} finally {
  rmSync(agentDir, { recursive: true, force: true });
}

console.log(failures ? `\nFAIL: ${failures} 项未通过` : "\nPASS: Pi 1.6 宿主 TUI/RPC 全周期回归通过");
process.exit(failures ? 1 : 0);
