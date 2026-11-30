#!/usr/bin/env node
/**
 * 零宿主依赖的 Subagent UI（pi/extensions/ui/subagents）离线回归（V-SUB-01 .. V-SUB-06）：
 * - V-SUB-01: pi-subagents-j0k3r 只读 SQLite 适配器（含中文、快照详情、nested JSONL 回退与缺库降级）
 * - V-SUB-02: pi-background-tasks 适配器（delegate child-session/outcome 还原、O(1) + 最近 3 目录有界扫描）
 * - V-SUB-03: SubagentStore 状态归并（占位升级、终态防回滚、/resume 会话恢复、零空转指纹去重）
 * - V-SUB-04: Viewer & Card 窄/宽多屏（180/120/96/80/56/40）中文/宽符号零框线且 displayWidth <= width
 * - V-SUB-05: Viewer 交互状态机（切任务、滚轮分栏路由、工具行单击展开、Ctrl+O/T、followTail、Esc/[× Esc]）
 * - V-SUB-06: HostGuard 隔离 pi-subagents-j0k3r SGR 左键劫持、透传键盘与正常监听器，并可逆还原
 */
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "ui-subagents-"));

// 离线加载 TS 模块：将相对 `.js` 指向同临时树 `.ts`，并剥离 `host-guard.ts` 的宿主包导入以保证零宿主依赖。
const uiStage = join(tmp, "ui-stage");
mkdirSync(join(uiStage, "subagents"), { recursive: true });
mkdirSync(join(uiStage, "editor"), { recursive: true });
const rewriteTsRelImports = (code) =>
  code
    .replace(/(from\s+["']\.[^"']+)\.js(["'])/g, "$1.ts$2")
    .replace(/^import \{ CustomMessageComponent \} from "@earendil-works\/pi-coding-agent";$/gm, "const CustomMessageComponent = undefined;")
    .replace(/^import \{ TuiAltScreen \} from "@earendil-works\/pi-tui";$/gm, "const TuiAltScreen = undefined;");
for (const rel of [
  "pi/extensions/ui/transcript-state.ts",
  "pi/extensions/ui/editor/prototype-patch-registry.ts",
  "pi/extensions/ui/subagents/types.ts",
  "pi/extensions/ui/subagents/sources.ts",
  "pi/extensions/ui/subagents/store.ts",
  "pi/extensions/ui/subagents/transcript-card.ts",
  "pi/extensions/ui/subagents/viewer.ts",
  "pi/extensions/ui/subagents/host-guard.ts",
]) {
  const shortRel = rel.replace(/^pi\/extensions\/ui\//, "");
  writeFileSync(join(uiStage, shortRel), rewriteTsRelImports(readFileSync(join(root, rel), "utf8")));
}

const loadUi = (shortRel) => import(pathToFileURL(join(uiStage, shortRel)).href);
const stateMod = await loadUi("transcript-state.ts");
const sourcesMod = await loadUi("subagents/sources.ts");
const storeMod = await loadUi("subagents/store.ts");
const cardMod = await loadUi("subagents/transcript-card.ts");
const viewerMod = await loadUi("subagents/viewer.ts");
const guardMod = await loadUi("subagents/host-guard.ts");

const { displayWidth } = stateMod;
const {
  readBgTaskDetail,
  readBgTaskSummaries,
  readJ0k3rSessionSummaries,
  readJ0k3rTaskDetail,
  resolveJ0k3rHistoryDbPath,
} = sourcesMod;
const { SubagentStore } = storeMod;
const { renderSubagentCompactRow, renderSubagentInlineExpanded, renderSubagentCompletionNotice } = cardMod;
const { createSubagentViewerComponent } = viewerMod;
const { installSubagentHostGuards, isJ0k3rBackgroundWidgetListener } = guardMod;

const hasBoxChars = (s) => /[╭╮╰╯│]/.test(s);
const stripAnsi = (s) => s.replace(/\u001b\][^\u0007]*\u0007|\u001b\[[0-9;]*[a-zA-Z]/g, "");
const mockTheme = {
  fg: (color, text) => `\u001b[38;5;${color === "error" ? 196 : color === "success" ? 42 : color === "warning" ? 214 : 39}m${text}\u001b[0m`,
  bold: (text) => `\u001b[1m${text}\u001b[22m`,
  getBgAnsi: () => "\u001b[48;5;236m",
};

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

try {
  // V-SUB-01: pi-subagents-j0k3r SQLite 只读适配器
  {
    const { DatabaseSync } = require("node:sqlite");
    const dbPath = join(tmp, "subagents-history.sqlite");
    const nestedSessionPath = join(tmp, "nested.jsonl");
    writeFileSync(
      nestedSessionPath,
      [
        JSON.stringify({ type: "message", message: { role: "user", content: "检查中文日志渲染" } }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "分析边框错位原因" },
              { type: "toolCall", id: "nt-c1", name: "read", arguments: { path: "src/panel.ts" } },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "toolResult", toolCallId: "nt-c1", toolName: "read", content: [{ type: "text", text: "const w = 10;" }], isError: false },
        }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "定位完成。" }] } }),
      ].join("\n"),
    );

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE subagent_tasks (
        id TEXT PRIMARY KEY, display_name TEXT, cwd TEXT NOT NULL, agent TEXT NOT NULL,
        mode TEXT NOT NULL, status TEXT NOT NULL, task TEXT NOT NULL, created_at TEXT NOT NULL,
        session_id TEXT, nested_session_path TEXT, started_at TEXT, ended_at TEXT,
        last_activity_at TEXT, last_activity TEXT, output_preview TEXT, prompt TEXT,
        continuation_prompt TEXT, transcript TEXT, usage_cost REAL, usage_context_tokens INTEGER,
        usage_turns INTEGER, model TEXT, effort TEXT, error TEXT, result TEXT, thread_snapshot_json TEXT
      );
    `);
    const snapshot = {
      version: 1,
      source: "mixed",
      items: [
        { type: "attempt", id: "a1", attempt: 1 },
        { type: "user", id: "u1", label: "delegated_task", text: "核对中文表格对齐与框线割裂" },
        {
          type: "assistant",
          id: "m1",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "先检查宽度计算函数" },
              { type: "toolCall", id: "tc-snap-1", name: "read", arguments: { path: "pi/extensions/ui/viewer.ts" } },
            ],
          },
        },
        {
          type: "tool",
          id: "tc-snap-1",
          name: "read",
          status: "completed",
          result: { isError: false, content: [{ type: "text", text: "displayWidth(text) === 8" }] },
        },
        { type: "assistant", id: "m2", message: { role: "assistant", content: [{ type: "text", text: "已完成根因核实。" }] } },
      ],
    };
    db.prepare(`
      INSERT INTO subagent_tasks (id, display_name, cwd, agent, mode, status, task, created_at, session_id, nested_session_path, started_at, ended_at, last_activity_at, last_activity, usage_cost, usage_turns, model, effort, result, thread_snapshot_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "subtask_explore_1",
      "中文界面调查任务",
      "/repo/cwd",
      "explore",
      "task",
      "completed",
      "调查中文对齐问题",
      "2026-11-30T00:00:00.000Z",
      "sess-1",
      nestedSessionPath,
      "2026-11-30T00:00:00.000Z",
      "2026-11-30T00:00:12.000Z",
      "2026-11-30T00:00:12.000Z",
      "completed",
      0.1234,
      3,
      "codex/gpt-5",
      "high",
      "确认使用显示列宽",
      JSON.stringify(snapshot),
    );
    db.prepare(`
      INSERT INTO subagent_tasks (id, display_name, cwd, agent, mode, status, task, created_at, session_id, nested_session_path, started_at, last_activity_at, last_activity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "subtask_fallback_2",
      "嵌套日志回退任务",
      "/repo/cwd",
      "general",
      "background",
      "running",
      "读取嵌套 JSONL",
      "2026-11-30T00:01:00.000Z",
      "sess-1",
      nestedSessionPath,
      "2026-11-30T00:01:00.000Z",
      "2026-11-30T00:01:05.000Z",
      "read src/panel.ts",
    );
    db.close();

    const summaries = readJ0k3rSessionSummaries({ cwd: "/repo/cwd", sessionId: "sess-1", dbPath });
    const detailSnap = readJ0k3rTaskDetail({ taskId: "subtask_explore_1", cwd: "/repo/cwd", dbPath });
    const detailJsonl = readJ0k3rTaskDetail({ taskId: "subtask_fallback_2", cwd: "/repo/cwd", dbPath });
    const missing = readJ0k3rSessionSummaries({ cwd: "/repo/cwd", sessionId: "sess-1", dbPath: join(tmp, "nope.sqlite") });
    const resolvedEnv = resolveJ0k3rHistoryDbPath({ PI_SUBAGENTS_HISTORY_HOME: "/tmp/custom-sub" });

    check(
      "V-SUB-01 只读 SQLite 查询、快照与 JSONL 回退及缺库降级",
      summaries.length === 2 &&
        summaries[0]?.id === "subtask_fallback_2" &&
        detailSnap?.sourceLabel === "sqlite:snapshot" &&
        detailSnap.items.some((i) => i.kind === "tool" && i.output?.includes("displayWidth")) &&
        detailJsonl?.sourceLabel === "session:jsonl" &&
        detailJsonl.items.some((i) => i.kind === "thinking" && i.text.includes("分析边框错位原因")) &&
        missing.length === 0 &&
        resolvedEnv.replaceAll("\\", "/").endsWith("/custom-sub/subagents-history.sqlite"),
      JSON.stringify({ len: summaries.length, snapSrc: detailSnap?.sourceLabel, jsonlSrc: detailJsonl?.sourceLabel }),
    );

    // V-SUB-01b: pi-subagents-j0k3r@1.6.1 平铺 details.results 与 details.members 提取不产生 tool:* 重复条目
    const flatStore = new SubagentStore({ cwd: "/repo/cwd", sessionId: "sess-1", j0k3rDbPath: dbPath, env: {}, scanRecentBgDirs: false });
    flatStore.restoreFromEntries([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "flat-call-1", name: "subagent_run", arguments: { agent: "explore", display_name: "中文界面调查任务", task: "调查中文对齐问题" } },
            { type: "toolCall", id: "member-call-2", name: "subagent_run", arguments: { agent: "general", display_name: "成员兜底任务", task: "检查成员提取" } },
          ],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "flat-call-1",
          toolName: "subagent_run",
          isError: false,
          content: [{ type: "text", text: "Completed 1 subagent task" }],
          details: {
            mode: "task",
            task_ids: ["subtask_explore_1"],
            results: [
              { id: "subtask_explore_1", display_name: "中文界面调查任务", agent: "explore", status: "completed", task: "调查中文对齐问题", result: "确认使用显示列宽" },
            ],
          },
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "member-call-2",
          toolName: "subagent_run",
          isError: false,
          content: [{ type: "text", text: "Started" }],
          details: {
            members: [{ task_id: "subtask_fallback_2", agent: "general", state: "running", effective_mode: "background" }],
          },
        },
      },
    ]);
    const flatRuns = flatStore.listRuns();
    const flatDetail = flatStore.loadDetail("subtask_explore_1");
    check(
      "V-SUB-01b 平铺 results 与 members 提取直连真实 subtask_*、零 tool:* 重复且保留参数块",
      flatRuns.length === 2 &&
        !flatRuns.some((r) => r.id.startsWith("tool:")) &&
        flatStore.resolveByToolCallId("flat-call-1")?.id === "subtask_explore_1" &&
        flatStore.resolveByToolCallId("member-call-2")?.id === "subtask_fallback_2" &&
        flatDetail?.sourceLabel === "sqlite:snapshot" &&
        Boolean(flatDetail?.items.some((i) => i.kind === "tool" && i.argsSummary?.includes("viewer.ts"))),
      JSON.stringify({ ids: flatRuns.map((r) => r.id), source: flatDetail?.sourceLabel }),
    );
  }

  // V-SUB-02: pi-background-tasks 适配器与有界扫描
  {
    const bgCwd = join(tmp, "bg-cwd");
    const tasksRoot = join(bgCwd, ".pi", "tasks");
    // 放 5 个旧目录（其中 4 个含旧任务、1 个空目录）+ 1 个最近目录，验证只扫最近 3 个非空目录
    for (let i = 1; i <= 5; i += 1) {
      const d = join(tasksRoot, `run-old-${i}`);
      mkdirSync(d, { recursive: true });
      if (i !== 2) {
        writeFileSync(
          join(d, `old-${i}.json`),
          JSON.stringify({ id: `old-${i}`, name: `旧任务 ${i}`, status: "completed", startTime: 1000 * i, endTime: 1000 * i + 500, outputPath: `.pi/tasks/run-old-${i}/old-${i}.output`, cwd: bgCwd }),
        );
      }
      const t = new Date(1_700_000_000_000 + i * 1000);
      utimesSync(d, t, t);
    }

    const recentDir = join(tasksRoot, "run-recent");
    mkdirSync(recentDir, { recursive: true });
    const nowMs = Date.now();
    const outRel = ".pi/tasks/run-recent/bg-shell-1.output";
    writeFileSync(join(bgCwd, outRel), "line A\nline B 中文输出\n");
    writeFileSync(
      join(recentDir, "bg-shell-1.json"),
      JSON.stringify({
        id: "bg-shell-1",
        name: "后台构建检查",
        command: "bash scripts/check.sh",
        status: "running",
        outputPath: outRel,
        cwd: bgCwd,
        startTime: nowMs - 4000,
      }),
    );

    const artDir = join(bgCwd, ".pi", "delegate", "run-recent", "deleg-1");
    mkdirSync(join(artDir, "child-session"), { recursive: true });
    writeFileSync(
      join(artDir, "child-session", "2026-11-30T00-00-00Z_delegate.jsonl"),
      [
        JSON.stringify({
          type: "message",
          message: {
            role: "user",
            content:
              '{"schema_version":"pi-background-tasks.delegate-seed.v2"}\n\nYOUR DIRECTIVE (authoritative; this is what you must answer):\n请分析测试缺口。\n\nInvestigate using your read-only tools, then finish with a single self-contained answer.',
          },
        }),
        JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "核对测试目录" },
              { type: "toolCall", id: "d-tc-1", name: "grep", arguments: { pattern: "subagent" } },
            ],
          },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "toolResult", toolCallId: "d-tc-1", toolName: "grep", content: [{ type: "text", text: "matched 3 files" }], isError: false },
        }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "建议补充 2 项回归。" }] } }),
      ].join("\n"),
    );
    writeFileSync(
      join(artDir, "outcome.json"),
      JSON.stringify({ outcome: { status: "committed", turns: 2, toolCalls: 1 } }),
    );
    writeFileSync(
      join(recentDir, "deleg-1.json"),
      JSON.stringify({
        id: "deleg-1",
        name: "Delegate 调查测试缺口",
        status: "completed",
        outputPath: ".pi/tasks/run-recent/deleg-1.output",
        cwd: bgCwd,
        startTime: nowMs - 10_000,
        endTime: nowMs - 2000,
        delegate: { artifactDir: ".pi/delegate/run-recent/deleg-1", route: { qualifiedId: "codex-newapi/gpt-6-astra" } },
      }),
    );

    const foundBg = readBgTaskSummaries({ cwd: bgCwd, sessionStartedAtMs: nowMs - 20_000, scanRecentDirs: true });
    const delegRun = foundBg.find((r) => r.id === "deleg-1");
    const shellRun = foundBg.find((r) => r.id === "bg-shell-1");
    const delegDetail = delegRun ? readBgTaskDetail({ run: delegRun, cwd: bgCwd }) : undefined;
    const shellDetail = shellRun ? readBgTaskDetail({ run: shellRun, cwd: bgCwd, maxLogBytes: 22 }) : undefined;
    // P2-4: 验证相对 metadataPath 在不同工作目录下基于 run.cwd/options.cwd 正常解析（Detail + Summaries）
    const relKnownSummaries = shellRun
      ? readBgTaskSummaries({
          cwd: bgCwd,
          knownRuns: [{ ...shellRun, metadataPath: ".pi/tasks/run-recent/bg-shell-1.json", cwd: undefined }],
          sessionStartedAtMs: nowMs,
          scanRecentDirs: false,
        })
      : [];
    const relMetaDetail = shellRun
      ? readBgTaskDetail({
          run: { ...shellRun, metadataPath: ".pi/tasks/run-recent/bg-shell-1.json", cwd: undefined },
          cwd: bgCwd,
          maxLogBytes: 22,
        })
      : undefined;
    const seedDirective = delegDetail?.items.find((i) => i.kind === "user");
    const shellLog = shellDetail?.items.find((i) => i.kind === "log");

    // P2-4: run.cwd !== options.cwd 且 JSON 缺 cwd 字段时，Summaries -> Detail 仍保持 run.cwd 读取日志
    const crossCwd = join(tmp, "bg-cross-cwd");
    const crossDir = join(crossCwd, ".pi", "tasks", "run-cross");
    mkdirSync(crossDir, { recursive: true });
    writeFileSync(join(crossDir, "cross-1.output"), "跨目录子代理日志\n");
    writeFileSync(
      join(crossDir, "cross-1.json"),
      JSON.stringify({ id: "cross-1", name: "跨目录无cwd字段任务", status: "completed", outputPath: ".pi/tasks/run-cross/cross-1.output", endTime: nowMs }),
    );
    const crossSummaries = readBgTaskSummaries({
      cwd: bgCwd,
      knownRuns: [{ id: "cross-1", provider: "bg-shell", title: "cross-1", agent: "bg_run", status: "running", metadataPath: ".pi/tasks/run-cross/cross-1.json", cwd: crossCwd, toolCallIds: [] }],
      sessionStartedAtMs: nowMs,
      scanRecentDirs: false,
    });
    const crossDetail = crossSummaries[0] ? readBgTaskDetail({ run: crossSummaries[0], cwd: bgCwd }) : undefined;
    // P2-3: bg_delegate details.turns: 0 不被真值判断丢弃
    const zeroTurnsStore = new SubagentStore({ cwd: bgCwd, j0k3rDbPath: join(tmp, "absent.sqlite"), env: {}, scanRecentBgDirs: false });
    const zeroBgRun = zeroTurnsStore.ingestToolEvent({
      toolCallId: "bg-zero-1",
      toolName: "bg_delegate",
      isPartial: false,
      result: {
        isError: false,
        details: {
          turns: 0,
          task: {
            id: "deleg_zero_turns",
            name: "零轮数后台任务",
            status: "completed",
            tokenUsage: { cost: 0 },
            contextUsage: { tokens: 0 },
          },
        },
      },
    });

    check(
      "V-SUB-02 bg_delegate 与 bg_run 解析（剥离 delegate-seed 噪音 + 有界尾读 + 相对元路径 + 跨cwd无cwd字段 + 0计数 + 跳过历史目录）",
      Boolean(delegRun && shellRun) &&
        !foundBg.some((r) => r.id === "old-1") &&
        delegRun.provider === "bg-delegate" &&
        seedDirective?.text === "请分析测试缺口。" &&
        delegDetail?.items.some((i) => i.kind === "tool" && i.output === "matched 3 files") &&
        delegDetail?.items.some((i) => i.kind === "status" && i.text.includes("committed")) &&
        Boolean(shellLog?.text.includes("中文输出")) &&
        !shellLog?.text.includes("line A") &&
        !shellLog?.text.includes("\uFFFD") &&
        relKnownSummaries.some((r) => r.id === "bg-shell-1") &&
        relMetaDetail?.summary.title === "后台构建检查" &&
        crossSummaries[0]?.cwd === crossCwd &&
        Boolean(crossDetail?.items.some((i) => i.kind === "log" && i.text.includes("跨目录子代理日志"))) &&
        zeroBgRun?.turns === 0 &&
        zeroBgRun?.cost === 0 &&
        zeroBgRun?.contextTokens === 0,
      JSON.stringify({ ids: foundBg.map((r) => r.id), relSummaries: relKnownSummaries.map((r) => r.id), crossCwdOut: crossSummaries[0]?.cwd, zeroTurns: zeroBgRun?.turns }),
    );

    // V-SUB-02b: pi-background-tasks@2.6.x TASK SEED (JSON) 剥离、bg_result(delegate-result-view / Artifacts)、
    // seed.json 指令优先且屏蔽 'pi' '--mode' 'text' 命令行、按 sessionId 隔离 .pi/tasks、bg-shell 不重复吐 log 为 assistant
    const v2BgCwd = join(tmp, "v2-bg-cwd");
    const sessDirOwn = join(v2BgCwd, ".pi", "tasks", "sess-target-101");
    const sessDirOther = join(v2BgCwd, ".pi", "tasks", "sess-other-999");
    const artDirV2 = join(v2BgCwd, ".pi", "delegate", "sess-target-101", "deleg-v2-1");
    mkdirSync(sessDirOwn, { recursive: true });
    mkdirSync(sessDirOther, { recursive: true });
    mkdirSync(join(artDirV2, "child-session"), { recursive: true });
    writeFileSync(
      join(artDirV2, "seed.json"),
      JSON.stringify({ schema_version: "pi-background-tasks.delegate-seed.v2", directive: { text: "只读核实真实子代理指令" } }),
    );
    writeFileSync(
      join(artDirV2, "child-session", "2026-11-30T01-00-00Z_delegate.jsonl"),
      [
        JSON.stringify({
          type: "message",
          message: {
            role: "user",
            content:
              'TASK SEED (JSON). conversation_projection is background.\n\n{"capability":"inspect","directive":{"text":"只读核实真实子代理指令"}}',
          },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "assistant", content: [{ type: "thinking", thinking: "先检查配置" }, { type: "toolCall", id: "v2-tc", name: "read", arguments: { path: "a.ts", offset: 1 } }] },
        }),
        JSON.stringify({
          type: "message",
          message: { role: "toolResult", toolCallId: "v2-tc", toolName: "read", content: [{ type: "text", text: "line1\nline2" }], isError: false },
        }),
        JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "## 结论\n\n已完成核查。" }] } }),
      ].join("\n"),
    );
    writeFileSync(
      join(sessDirOwn, "deleg-v2-1.json"),
      JSON.stringify({
        id: "deleg-v2-1",
        name: "中文 Delegate 任务名",
        isAgent: true,
        command: "'pi' '--mode' 'text' '--print'",
        status: "completed",
        outputPath: ".pi/tasks/sess-target-101/deleg-v2-1.output",
        cwd: v2BgCwd,
        startTime: nowMs - 800_000,
        endTime: nowMs - 700_000,
        delegate: { artifactDir: ".pi/delegate/sess-target-101/deleg-v2-1", route: { qualifiedId: "codex/gpt-6" } },
      }),
    );
    writeFileSync(
      join(sessDirOwn, "deleg-notitle-3.json"),
      JSON.stringify({
        id: "deleg-notitle-3",
        isAgent: true,
        command: "'pi' '--mode' 'text' '--print' '--session-dir' '/tmp/x'",
        status: "completed",
        cwd: v2BgCwd,
        startTime: nowMs - 850_000,
        endTime: nowMs - 840_000,
        delegate: { directive: { text: "缺失 name 时应取 directive 而非命令行" } },
      }),
    );
    writeFileSync(join(sessDirOwn, "own-shell-1.output"), "own shell ok\n");
    writeFileSync(
      join(sessDirOwn, "own-shell-1.json"),
      JSON.stringify({
        id: "own-shell-1",
        name: "同会话 Shell 检查",
        command: "bash scripts/check.sh",
        status: "completed",
        outputPath: ".pi/tasks/sess-target-101/own-shell-1.output",
        cwd: v2BgCwd,
        startTime: nowMs - 900_000,
        endTime: nowMs - 890_000,
      }),
    );
    writeFileSync(
      join(sessDirOther, "foreign-shell-1.json"),
      JSON.stringify({
        id: "foreign-shell-1",
        name: "跨会话不应串入",
        command: "echo foreign",
        status: "completed",
        outputPath: ".pi/tasks/sess-other-999/foreign-shell-1.output",
        cwd: v2BgCwd,
        startTime: nowMs,
        endTime: nowMs + 1000,
      }),
    );

    const v2Store = new SubagentStore({
      cwd: v2BgCwd,
      sessionId: "sess-target",
      sessionStartedAtMs: nowMs,
      j0k3rDbPath: join(tmp, "absent.sqlite"),
      env: {},
    });
    v2Store.restoreFromEntries([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [
            { type: "toolCall", id: "bg-res-1-call", name: "bg_result", arguments: { task_id: "deleg-v2-1" } },
            { type: "toolCall", id: "bg-res-fail-call", name: "bg_result", arguments: { task_id: "deleg-failed-2" } },
            { type: "toolCall", id: "bg-del-prior-call", name: "bg_delegate", arguments: { name: "先建委派再失败", directive: "复现覆盖防御" } },
            { type: "toolCall", id: "bg-res-prior-fail-call", name: "bg_result", arguments: { task_id: "deleg-prior-1" } },
          ],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "bg-del-prior-call",
          toolName: "bg_delegate",
          isError: false,
          content: [{ type: "text", text: "started" }],
          details: { task: { id: "deleg-prior-1", name: "先建委派再失败", status: "running", delegate: { artifactDir: ".pi/delegate/sess-target-101/deleg-prior-1" } } },
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "bg-res-prior-fail-call",
          toolName: "bg_result",
          isError: true,
          content: [{ type: "text", text: `[child_exited_without_commit] prior died\nArtifacts: ${v2BgCwd}/.pi/delegate/sess-target-101/deleg-prior-1` }],
          details: {},
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "bg-res-1-call",
          toolName: "bg_result",
          isError: false,
          content: [{ type: "text", text: "Delegate deleg-v2-1 completed." }],
          details: {
            schema_version: "pi-background-tasks.delegate-result-view.v1",
            task_id: "deleg-v2-1",
            state: "committed",
            artifact_dir: ".pi/delegate/sess-target-101/deleg-v2-1",
          },
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "bg-res-fail-call",
          toolName: "bg_result",
          isError: true,
          content: [{ type: "text", text: `[child_exited_without_commit] child died\nArtifacts: ${v2BgCwd}/.pi/delegate/sess-target-101/deleg-failed-2` }],
          details: {},
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "bg-logs-1",
          toolName: "bg_logs",
          isError: false,
          content: [{ type: "text", text: "own shell ok\n\n[Full output: .pi/tasks/sess-target-101/own-shell-1.output]" }],
          details: { task: { id: "own-shell-1", name: "同会话 Shell 检查", command: "bash scripts/check.sh", status: "completed", outputPath: ".pi/tasks/sess-target-101/own-shell-1.output" } },
        },
      },
    ]);
    const v2Runs = v2Store.listRuns();
    const v2DelegRun = v2Store.getRun("deleg-v2-1");
    const v2FailedRun = v2Store.getRun("deleg-failed-2");
    const v2PriorFailedRun = v2Store.getRun("deleg-prior-1");
    const v2NoTitleRun = v2Store.getRun("deleg-notitle-3");
    const v2DelegDetail = v2Store.loadDetail("deleg-v2-1");
    const v2ShellDetail = v2Store.loadDetail("own-shell-1");
    const v2ToolItem = v2DelegDetail?.items.find((i) => i.kind === "tool");
    const v2UserItem = v2DelegDetail?.items.find((i) => i.kind === "user");
    check(
      "V-SUB-02b TASK SEED JSON 剥离、带参 bg_result 识别、不降级 bg-shell、无 name 屏蔽 'pi'、跨会话隔离与 Shell 日志不重复",
      !v2Store.getRun("foreign-shell-1") &&
        Boolean(v2Store.getRun("own-shell-1")) &&
        v2DelegRun?.provider === "bg-delegate" &&
        v2DelegRun?.title === "中文 Delegate 任务名" &&
        !v2DelegRun?.task?.includes("'pi'") &&
        v2FailedRun?.provider === "bg-delegate" &&
        v2FailedRun?.status === "failed" &&
        Boolean(v2FailedRun?.artifactDir?.includes("deleg-failed-2")) &&
        Boolean(v2FailedRun?.error?.includes("child_exited_without_commit")) &&
        v2PriorFailedRun?.provider === "bg-delegate" &&
        v2PriorFailedRun?.status === "failed" &&
        Boolean(v2PriorFailedRun?.error?.includes("child_exited_without_commit")) &&
        v2NoTitleRun?.provider === "bg-delegate" &&
        !v2NoTitleRun?.title.includes("'pi'") &&
        v2NoTitleRun?.title.includes("缺失 name 时应取 directive") &&
        v2Runs[0]?.provider === "bg-delegate" &&
        v2Runs[v2Runs.length - 1]?.provider === "bg-shell" &&
        v2UserItem?.kind === "user" &&
        v2UserItem.text === "只读核实真实子代理指令" &&
        !v2UserItem.text.includes("TASK SEED") &&
        Boolean(v2ToolItem?.kind === "tool" && v2ToolItem.argsText?.includes("offset: 1")) &&
        v2ShellDetail?.items.filter((i) => i.kind === "log").length === 1 &&
        !v2ShellDetail?.items.some((i) => i.kind === "assistant"),
      JSON.stringify({ ids: v2Runs.map((r) => `${r.provider}:${r.id}`), title: v2DelegRun?.title, noTitle: v2NoTitleRun?.title, failed: v2FailedRun, prior: v2PriorFailedRun }),
    );
  }

  // V-SUB-03: SubagentStore 状态归并、占位升级、/resume 恢复与指纹去重
  {
    const store = new SubagentStore({ cwd: join(tmp, "empty-cwd"), j0k3rDbPath: join(tmp, "absent.sqlite"), env: {}, scanRecentBgDirs: false });
    let notifyCount = 0;
    store.subscribe(() => {
      notifyCount += 1;
    });

    store.ingestToolEvent({
      toolCallId: "call-1",
      toolName: "subagent_run",
      args: { agent: "explore", display_name: "研究中文布局" },
      isPartial: true,
    });
    const provisional = store.resolveByToolCallId("call-1");
    check("V-SUB-03a 占位键 tool:<id> 生成并关联 toolCallId", provisional?.id === "tool:call-1");

    store.ingestToolEvent({
      toolCallId: "call-1",
      toolName: "subagent_run",
      isPartial: false,
      result: {
        isError: false,
        details: {
          task: {
            id: "subtask_real_1",
            agent: "explore",
            display_name: "研究中文布局",
            status: "completed",
            result: "已完成调查",
            ended_at: "2026-11-30T00:05:00.000Z",
          },
        },
      },
    });
    const upgraded = store.resolveByToolCallId("call-1");
    // 陈旧的 running 不能覆盖终态 completed
    store.ingestToolEvent({
      toolCallId: "call-1",
      toolName: "subagent_status",
      isPartial: false,
      result: {
        details: {
          task: {
            id: "subtask_real_1",
            agent: "explore",
            status: "running",
            last_activity_at: "2026-11-30T00:01:00.000Z",
          },
        },
      },
    });
    const afterStale = store.getRun("subtask_real_1");
    // P0-1: 已绑定真实任务的 toolCallId 收到无 result 的渲染态回查，绝不覆盖回 tool:<id> 幽灵 running 项，且 silent 不通知
    const countBeforeRenderProbe = notifyCount;
    const renderProbe = store.ingestToolEvent({
      toolCallId: "call-1",
      toolName: "subagent_run",
      args: { agent: "explore", display_name: "不应降级为幽灵占位" },
      silent: true,
    });
    const noGhostInserted =
      !store.getRun("tool:call-1") &&
      store.resolveByToolCallId("call-1")?.id === "subtask_real_1" &&
      renderProbe?.status === "completed" &&
      notifyCount === countBeforeRenderProbe;

    const countBeforeNoopRefresh = notifyCount;
    const changed = store.refreshFromDisk();

    // P0-2: start 带时间戳，随后 end 或 subagent-completion 任务对象缺 ended_at/endTime 时必须收敛到终态
    const tsStore = new SubagentStore({ cwd: join(tmp, "empty-cwd"), j0k3rDbPath: join(tmp, "absent.sqlite"), env: {}, scanRecentBgDirs: false });
    tsStore.ingestToolEvent({
      toolCallId: "ts-j1",
      toolName: "subagent_run",
      args: { agent: "explore", display_name: "无ended_at任务" },
      isPartial: true,
      timestamp: "2026-11-30T00:02:00.000Z",
    });
    tsStore.ingestToolEvent({
      toolCallId: "ts-j1",
      toolName: "subagent_run",
      isPartial: false,
      result: { details: { task: { id: "subtask_no_ts_1", agent: "explore", display_name: "无ended_at任务", status: "completed", result: "已收敛" } } },
    });
    tsStore.ingestToolEvent({
      toolCallId: "ts-cm",
      toolName: "subagent_run",
      isPartial: true,
      result: { details: { task: { id: "subtask_cm_no_ts", agent: "explore", status: "running", started_at: "2026-11-30T00:03:00.000Z" } } },
    });
    tsStore.ingestCustomMessage(
      "subagent-completion",
      { task: { id: "subtask_cm_no_ts", agent: "explore", status: "completed", result: "异步通知完成" } },
      "ok",
    );
    tsStore.ingestToolEvent({
      toolCallId: "ts-bg",
      toolName: "bg_delegate",
      args: { name: "无endTime委托" },
      isPartial: true,
      timestamp: "2026-11-30T00:04:00.000Z",
    });
    tsStore.ingestToolEvent({
      toolCallId: "ts-bg",
      toolName: "bg_delegate",
      isPartial: false,
      result: { details: { task: { id: "deleg_no_ts", name: "无endTime委托", status: "completed" } } },
    });
    // 带更早 started_at / startTime 且缺 ended_at / endTime / fallbackTimestamp 的终态到达（含 subagent_continue 与磁盘快照）
    tsStore.ingestToolEvent({
      toolCallId: "ts-edge-j1",
      toolName: "subagent_status",
      isPartial: true,
      result: {
        details: {
          task: {
            id: "subtask_edge_j1",
            agent: "explore",
            status: "running",
            started_at: "2026-11-30T00:01:00.000Z",
            last_activity_at: "2026-11-30T00:05:00.000Z",
          },
        },
      },
    });
    tsStore.ingestCustomMessage("subagent-completion", {
      task: {
        id: "subtask_edge_j1",
        agent: "explore",
        status: "completed",
        started_at: "2026-11-30T00:01:00.000Z",
        result: "二轮完成",
      },
    });
    tsStore.ingestToolEvent({
      toolCallId: "ts-edge-bg",
      toolName: "bg_status",
      isPartial: true,
      result: {
        details: {
          task: {
            id: "bg_edge_1",
            name: "早期启动后台任务",
            status: "running",
            startTime: Date.parse("2026-11-30T00:04:00.000Z"),
          },
        },
      },
      timestamp: "2026-11-30T00:05:00.000Z",
    });
    tsStore.ingestToolEvent({
      toolCallId: "ts-edge-bg",
      toolName: "bg_result",
      isPartial: false,
      result: {
        details: {
          task: {
            id: "bg_edge_1",
            name: "早期启动后台任务",
            status: "completed",
            startTime: Date.parse("2026-11-30T00:04:00.000Z"),
          },
        },
      },
    });
    // 一轮 failed（T1..T3 + error）-> 同 ID subagent_continue 二轮 running（T4）-> 中途收到一轮旧 ended_at=T3 不回滚且不泄漏 error/endedAt -> 无 ended_at 二轮完成，且 0 计数保留
    tsStore.ingestToolEvent({
      toolCallId: "ts-cont-r1",
      toolName: "subagent_run",
      isPartial: false,
      isError: true,
      result: {
        isError: true,
        details: {
          task: {
            id: "subtask_cont_guard",
            agent: "explore",
            status: "failed",
            started_at: "2026-11-30T00:01:00.000Z",
            ended_at: "2026-11-30T00:03:00.000Z",
            error: "round1 err",
            usage: { turns: 0, cost: 0, contextTokens: 0 },
          },
        },
      },
    });
    const zeroCountsKept =
      tsStore.getRun("subtask_cont_guard")?.turns === 0 &&
      tsStore.getRun("subtask_cont_guard")?.cost === 0 &&
      tsStore.getRun("subtask_cont_guard")?.contextTokens === 0;
    tsStore.ingestToolEvent({
      toolCallId: "ts-cont-r2",
      toolName: "subagent_continue",
      isPartial: true,
      result: {
        details: {
          task: {
            id: "subtask_cont_guard",
            agent: "explore",
            status: "running",
            started_at: "2026-11-30T00:04:00.000Z",
          },
        },
      },
    });
    // 迟到的一轮终态（ended_at = T3 < T4）不能回滚二轮 running，也不能把 T3 / round1 err 泄漏到二轮
    tsStore.ingestToolEvent({
      toolCallId: "ts-cont-stale",
      toolName: "subagent_status",
      isPartial: false,
      result: {
        details: {
          task: {
            id: "subtask_cont_guard",
            agent: "explore",
            status: "completed",
            started_at: "2026-11-30T00:01:00.000Z",
            ended_at: "2026-11-30T00:03:00.000Z",
            error: "round1 err",
            result: "round1 stale summary",
          },
        },
      },
    });
    // 二轮 running（started_at=T4）途中收到缺 ended_at 的一轮 failed（started_at=T1 < T4），不得跨轮回滚（P2-2）
    tsStore.ingestToolEvent({
      toolCallId: "ts-cont-noend-stale",
      toolName: "subagent_status",
      isPartial: false,
      result: {
        details: {
          task: {
            id: "subtask_cont_guard",
            agent: "explore",
            status: "failed",
            started_at: "2026-11-30T00:01:00.000Z",
            error: "older err no end",
          },
        },
      },
    });
    const r2AfterNoEndStale = tsStore.getRun("subtask_cont_guard");

    const r2Mid = tsStore.getRun("subtask_cont_guard");
    tsStore.ingestCustomMessage("subagent-completion", {
      task: {
        id: "subtask_cont_guard",
        agent: "explore",
        status: "completed",
        result: "r2 clean done",
      },
    });
    // 二轮无 ended_at 完结后再收到一轮滞后快照（ended_at=T3 < T4），endedAt/error 仍不得倒挂泄漏（P2-1）
    tsStore.ingestToolEvent({
      toolCallId: "ts-cont-post-stale",
      toolName: "subagent_status",
      isPartial: false,
      result: {
        details: {
          task: {
            id: "subtask_cont_guard",
            agent: "explore",
            status: "completed",
            started_at: "2026-11-30T00:01:00.000Z",
            ended_at: "2026-11-30T00:03:00.000Z",
            error: "round1 err",
          },
        },
      },
    });
    const r2Done = tsStore.getRun("subtask_cont_guard");
    const contGuardOk =
      zeroCountsKept &&
      r2Mid?.status === "running" &&
      r2AfterNoEndStale?.status === "running" &&
      r2AfterNoEndStale?.error === undefined &&
      r2Mid?.startedAt === "2026-11-30T00:04:00.000Z" &&
      r2Mid?.endedAt === undefined &&
      r2Mid?.error === undefined &&
      r2Done?.status === "completed" &&
      r2Done?.endedAt === undefined &&
      r2Done?.error === undefined &&
      r2Done?.summary === "r2 clean done";

    const tsConverged =
      tsStore.getRun("subtask_no_ts_1")?.status === "completed" &&
      tsStore.getRun("subtask_cm_no_ts")?.status === "completed" &&
      tsStore.getRun("deleg_no_ts")?.status === "completed" &&
      tsStore.getRun("subtask_edge_j1")?.status === "completed" &&
      tsStore.getRun("subtask_edge_j1")?.lastActivityAt === "2026-11-30T00:05:00.000Z" &&
      tsStore.getRun("bg_edge_1")?.status === "completed" &&
      tsStore.getRun("bg_edge_1")?.lastActivityAt === "2026-11-30T00:05:00.000Z" &&
      contGuardOk &&
      !tsStore.hasActiveRuns();

    const resumeStore = new SubagentStore({ cwd: join(tmp, "empty-cwd"), j0k3rDbPath: join(tmp, "absent.sqlite"), env: {}, scanRecentBgDirs: false });
    resumeStore.restoreFromEntries([
      {
        type: "message",
        message: {
          role: "assistant",
          content: [{ type: "toolCall", id: "res-1", name: "bg_delegate", arguments: { name: "旧会话委托任务" } }],
        },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "res-1",
          toolName: "bg_delegate",
          isError: false,
          content: [{ type: "text", text: "delegate final output" }],
          details: { task: { id: "deleg-res-1", name: "旧会话委托任务", status: "completed", delegate: { route: { qualifiedId: "gpt-6" } } } },
        },
      },
    ]);

    check(
      "V-SUB-03b 占位合并去重、防幽灵回退、缺时间戳终态收敛、零变化不通知、/resume 恢复",
      store.listRuns().length === 1 &&
        upgraded?.id === "subtask_real_1" &&
        afterStale?.status === "completed" &&
        noGhostInserted &&
        tsConverged &&
        !changed &&
        notifyCount === countBeforeNoopRefresh &&
        resumeStore.getRun("deleg-res-1")?.title === "旧会话委托任务",
      JSON.stringify({ len: store.listRuns().length, upgraded: upgraded?.id, status: afterStale?.status, noGhostInserted, tsConverged, changed }),
    );
  }

  // V-SUB-04 & V-SUB-05: Viewer & Card 宽度不变量（全尺寸零框线+不溢出）与交互状态机
  {
    const sampleRuns = [
      {
        id: "r1",
        provider: "j0k3r",
        title: "中文性能分析与内存泄露定位排查任务_超长标题_αβγ",
        agent: "explore",
        status: "running",
        model: "codex/gpt-6-astra",
        effort: "high",
        task: "排查 TUI 宽度缩放时的中文对齐问题与鼠标点击劫持",
        startedAt: new Date(Date.now() - 8000).toISOString(),
        lastActivity: "正在读取 pi/extensions/ui/viewer.ts 第 100 行",
        turns: 3,
        cost: 0.042,
        toolCallIds: ["c1"],
        liveTrail: ["Read transcript.ts", "Grep visibleWidth"],
      },
      {
        id: "r2",
        provider: "bg-delegate",
        title: "后台深度验证任务 · delegate",
        agent: "delegate",
        status: "completed",
        model: "codex-newapi/gpt-6-astra",
        startedAt: "2026-11-30T00:00:00.000Z",
        endedAt: "2026-11-30T00:00:25.000Z",
        summary: "验证全部通过。\n第二行中文结论。",
        turns: 6,
        toolCallIds: ["c2"],
      },
    ];
    const detailsMap = new Map([
      [
        "r1",
        {
          summary: sampleRuns[0],
          sourceLabel: "memory",
          items: [
            { kind: "user", label: "task", text: "测试中文提示词自动折行与宽度安全限制" },
            { kind: "thinking", text: "思考内容包含中文：全角标点（，。；）与宽字符 🚀" },
            { kind: "tool", id: "tl-1", name: "read", argsSummary: "pi/extensions/ui/transcript.ts", status: "completed", output: "输出第一行：正常\n输出第二行：含中文内容" },
            { kind: "assistant", text: "最终回答：一切对齐。" },
          ],
        },
      ],
      [
        "r2",
        {
          summary: sampleRuns[1],
          sourceLabel: "delegate:child.jsonl",
          items: [
            { kind: "user", label: "task", text: "R2 委托任务" },
            { kind: "assistant", text: "R2 完成结论" },
          ],
        },
      ],
    ]);

    const widths = [180, 120, 96, 80, 56, 40];
    const overflows = [];
    for (const w of widths) {
      for (const line of [
        renderSubagentCompactRow(sampleRuns[0], "subagent_run", {}, mockTheme, w),
        renderSubagentCompactRow(sampleRuns[1], "bg_delegate", {}, mockTheme, w, { indent: "  " }),
        ...renderSubagentInlineExpanded(sampleRuns[0], "subagent_run", {}, undefined, true, mockTheme, w),
        ...renderSubagentCompletionNotice(sampleRuns[1], false, mockTheme, w),
        ...renderSubagentCompletionNotice(sampleRuns[1], true, mockTheme, w),
      ]) {
        const vw = displayWidth(line);
        if (vw > w || hasBoxChars(stripAnsi(line))) overflows.push({ kind: "card", w, vw, line: stripAnsi(line) });
      }

      const viewer = createSubagentViewerComponent({
        listRuns: () => sampleRuns,
        loadDetail: (id) => detailsMap.get(id),
        onClose: () => {},
        getHeight: () => 22,
        theme: mockTheme,
      });
      for (const line of viewer.render(w)) {
        const vw = displayWidth(line);
        if (vw > w || hasBoxChars(stripAnsi(line))) overflows.push({ kind: "viewer", w, vw, line: stripAnsi(line) });
      }
      viewer.dispose();
    }
    check(
      "V-SUB-04 卡片与查看器在 180..40 宽度下零框线且中文/全角零溢出",
      overflows.length === 0,
      JSON.stringify(overflows.slice(0, 3)),
    );

    let closed = 0;
    let refreshed = 0;
    // 放入 11 个任务使左侧任务行（2..12）与右侧时间线工具行（约第 11 行）同行重叠，验证分栏列隔离。
    const extraRuns = Array.from({ length: 9 }, (_, i) => ({
      id: `r${i + 3}`,
      provider: i % 2 === 0 ? "j0k3r" : "bg-shell",
      title: `辅助任务 ${i + 3}`,
      agent: "explore",
      status: "completed",
      toolCallIds: [],
    }));
    const multiRuns = [...sampleRuns, ...extraRuns];
    const interactiveViewer = createSubagentViewerComponent({
      listRuns: () => multiRuns,
      loadDetail: (id) => detailsMap.get(id),
      onClose: () => {
        closed += 1;
      },
      onRefresh: () => {
        refreshed += 1;
      },
      getHeight: () => 16,
      theme: mockTheme,
    });
    const wideLines = interactiveViewer.render(110).map(stripAnsi);
    const toolRowIdx = wideLines.findIndex((l) => l.includes("⚙ read"));
    const selectedBeforeToolClick = interactiveViewer.getState().selectedId;
    const clickToolRes = interactiveViewer.handleMouse({ type: "click", x: 50, y: toolRowIdx });
    const selectedAfterToolClick = interactiveViewer.getState().selectedId;
    const afterToolExpand = interactiveViewer.render(110).map(stripAnsi);
    // r1 展开后内容超出 7 行视口，在右栏向上滚轮应解除 followTail。
    interactiveViewer.handleMouse({ type: "wheel", x: 50, y: 8, wheelDelta: -1 });
    const followTailAfterWheelUp = interactiveViewer.getState().followTail;
    // 左栏同一行点击（x: 5）切换到左栏该行任务，不会触发右栏工具行操作。
    const clickLeftSameRow = interactiveViewer.handleMouse({ type: "click", x: 5, y: toolRowIdx });
    const switchedOnLeftCol = interactiveViewer.getState().selectedId;
    const r2RowIdx = wideLines.findIndex((l) => l.includes("后台深度验证"));
    const clickR2 = interactiveViewer.handleMouse({ type: "click", x: 5, y: r2RowIdx });
    const afterSwitch = interactiveViewer.render(110).map(stripAnsi);
    interactiveViewer.handleInput("\u000f"); // ctrl+o
    interactiveViewer.handleInput("\u0014"); // ctrl+t
    interactiveViewer.handleInput("r");
    interactiveViewer.handleMouse({ type: "click", x: 108, y: 0 }); // close [× Esc]

    check(
      "V-SUB-05 Viewer 鼠标分栏列隔离、切任务、工具行展开、Ctrl+O/T、刷新与关闭全部生效",
      toolRowIdx > 0 &&
        selectedBeforeToolClick === "r1" &&
        selectedAfterToolClick === "r1" &&
        clickLeftSameRow?.render === true &&
        switchedOnLeftCol === `r${toolRowIdx - 1}` &&
        clickToolRes?.render === true &&
        afterToolExpand.some((l) => l.includes("输出第一行")) &&
        followTailAfterWheelUp === false &&
        r2RowIdx >= 2 &&
        clickR2?.render === true &&
        afterSwitch.some((l) => l.includes("R2 完成结论")) &&
        interactiveViewer.getState().toolExpandedAll === true &&
        interactiveViewer.getState().showThinking === false &&
        refreshed === 1 &&
        closed === 1,
      JSON.stringify({ toolRowIdx, r2RowIdx, selectedAfterToolClick, switchedOnLeftCol, followTailAfterWheelUp, state: interactiveViewer.getState(), refreshed, closed }),
    );
    interactiveViewer.dispose();

    // P2-3: subagent_continue 复用同 ID 后，完成态摘要字段变化必须自动穿透 detailCache
    let dynamicTurns = 1;
    let dynamicConclusion = "第一轮完成结论";
    let dynamicLoads = 0;
    const contViewer = createSubagentViewerComponent({
      listRuns: () => [{ id: "cont-1", provider: "j0k3r", title: "续跑任务", agent: "explore", status: "completed", turns: dynamicTurns, summary: dynamicConclusion, toolCallIds: [] }],
      loadDetail: () => {
        dynamicLoads += 1;
        return {
          summary: { id: "cont-1", provider: "j0k3r", title: "续跑任务", agent: "explore", status: "completed", turns: dynamicTurns, summary: dynamicConclusion, toolCallIds: [] },
          sourceLabel: "sqlite:snapshot",
          items: [{ kind: "assistant", text: dynamicConclusion }],
        };
      },
      onClose: () => {},
      getHeight: () => 16,
      theme: mockTheme,
    });
    const firstCont = contViewer.render(90).map(stripAnsi);
    const sameCont = contViewer.render(90).map(stripAnsi);
    dynamicTurns = 2;
    dynamicConclusion = "第二轮续跑新结论";
    const updatedCont = contViewer.render(90).map(stripAnsi);
    contViewer.dispose();
    check(
      "V-SUB-05b subagent_continue 同 ID 摘要变化自动失效 Viewer 详情缓存",
      dynamicLoads === 2 &&
        firstCont.some((l) => l.includes("第一轮完成结论")) &&
        sameCont.some((l) => l.includes("第一轮完成结论")) &&
        updatedCont.some((l) => l.includes("第二轮续跑新结论")),
      JSON.stringify({ dynamicLoads, updatedCont }),
    );

    // V-SUB-05c: 已完成长轨迹默认从顶部打开（followTail=false, scroll=0），支持 g/G、三档 Ctrl+O/T、
    // 完整 thinking 无 12 行硬截断、长 Task 点击展开以及内置 Markdown 零框线全宽安全渲染
    const longThinking = Array.from({ length: 16 }, (_, i) => `思考第 ${i + 1} 行：分析跨端对齐细节`).join("\n");
    const longPrompt = Array.from({ length: 14 }, (_, i) => `任务约束第 ${i + 1} 条`).join("\n");
    const longToolOut = Array.from({ length: 15 }, (_, i) => `tool line ${i + 1}`).join("\n");
    const uxRuns = [
      {
        id: "ux-done",
        provider: "j0k3r",
        title: "长轨迹完成任务",
        agent: "explore",
        status: "completed",
        toolCallIds: [],
      },
      {
        id: "ux-live",
        provider: "j0k3r",
        title: "运行中任务",
        agent: "explore",
        status: "running",
        toolCallIds: [],
      },
    ];
    const uxDetail = {
      summary: uxRuns[0],
      sourceLabel: "sqlite:snapshot",
      items: [
        { kind: "user", label: "task", text: longPrompt },
        { kind: "thinking", text: longThinking },
        { kind: "tool", id: "ux-t1", name: "read", argsSummary: "viewer.ts", argsText: "path: viewer.ts\noffset: 1", status: "completed", output: longToolOut },
        { kind: "assistant", text: "## 结论\n\n> 引用一段中文\n\n- **重点** 与 `inline_code`\n\n```ts\nconst ok = true;\n```" },
      ],
    };
    const uxViewer = createSubagentViewerComponent({
      listRuns: () => uxRuns,
      loadDetail: (id) => (id === "ux-done" ? uxDetail : { summary: uxRuns[1], sourceLabel: "memory", items: [{ kind: "assistant", text: "live tail" }] }),
      onClose: () => {},
      getHeight: () => 38,
      theme: mockTheme,
      initialTaskId: "ux-done",
    });
    const initLines = uxViewer.render(110).map(stripAnsi);
    const initState = uxViewer.getState();
    // 默认只显示前 10 行 Task + hint，点击展开第 14 行，再点击折叠回 10 行
    const taskHintRow = initLines.findIndex((l) => l.includes("click to expand"));
    if (taskHintRow >= 0) uxViewer.handleMouse({ type: "click", x: 50, y: taskHintRow });
    const afterPromptClick = uxViewer.render(110).map(stripAnsi);
    if (taskHintRow >= 0) uxViewer.handleMouse({ type: "click", x: 50, y: taskHintRow });
    // 在 preview 模式下点击 thinking 块展开全部 16 行，再点击收起回 preview
    const previewThinkLines = uxViewer.render(110).map(stripAnsi);
    const thinkClickRow = previewThinkLines.findIndex((l) => l.includes("click/ctrl+t"));
    if (thinkClickRow >= 0) uxViewer.handleMouse({ type: "click", x: 50, y: thinkClickRow });
    const afterThinkClick = uxViewer.render(110).map(stripAnsi);
    if (thinkClickRow >= 0) uxViewer.handleMouse({ type: "click", x: 50, y: thinkClickRow });
    const afterThinkCollapse = uxViewer.render(110).map(stripAnsi);
    // Ctrl+O: compact -> preview (显示 args 与前 8 行), 再 Ctrl+O -> full (显示第 15 行), 再 Ctrl+O -> compact
    uxViewer.handleInput("\u000f");
    const previewMode = uxViewer.getState().toolFoldMode;
    const previewLines = uxViewer.render(110).map(stripAnsi);
    uxViewer.handleInput("\u000f");
    const fullMode = uxViewer.getState().toolFoldMode;
    uxViewer.render(110);
    uxViewer.handleInput("G");
    const atBottom = uxViewer.getState();
    const fullToolLines = uxViewer.render(110).map(stripAnsi);
    uxViewer.handleInput("\u000f");
    const wrappedCompact = uxViewer.getState().toolFoldMode;
    // Ctrl+T: preview -> hidden -> full (显示第 16 行思考，无 12 行硬截断！) -> preview
    uxViewer.handleInput("\u0014");
    const thinkHidden = uxViewer.getState();
    uxViewer.handleInput("\u0014");
    const thinkFull = uxViewer.getState();
    uxViewer.handleInput("g");
    const backTop = uxViewer.getState();
    const thinkFullLines = uxViewer.render(110).map(stripAnsi);
    // 切换到运行中任务自动开启 followTail
    uxViewer.selectTask("ux-live");
    const liveSwitchState = uxViewer.getState();
    // 窄屏扫描 built-in Markdown 含引用/标题/代码/列表
    const mdWidthOverflow = [];
    for (const w of [120, 80, 48]) {
      uxViewer.selectTask("ux-done");
      for (const l of uxViewer.render(w)) {
        if (displayWidth(l) > w || hasBoxChars(stripAnsi(l))) mdWidthOverflow.push({ w, l: stripAnsi(l) });
      }
    }
    uxViewer.dispose();

    // P2 防退化回归：(a) 短完成任务向下滚轮不误激活 followTail，随后 Ctrl+O 仍留在顶部；(b) 切任务不把 A 的 think:1 展开串到 B
    const isoRuns = [
      { id: "iso-a", provider: "j0k3r", title: "任务 A", agent: "explore", status: "completed", toolCallIds: [] },
      { id: "iso-b", provider: "j0k3r", title: "任务 B", agent: "explore", status: "completed", toolCallIds: [] },
    ];
    const isoDetails = new Map([
      [
        "iso-a",
        {
          summary: isoRuns[0],
          sourceLabel: "sqlite:snapshot",
          items: [
            { kind: "thinking", text: Array.from({ length: 12 }, (_, i) => `A 思考 ${i + 1}`).join("\n") },
            { kind: "tool", id: "iso-t", name: "read", argsSummary: "x.ts", status: "completed", output: Array.from({ length: 24 }, (_, i) => `out ${i + 1}`).join("\n") },
          ],
        },
      ],
      [
        "iso-b",
        {
          summary: isoRuns[1],
          sourceLabel: "sqlite:snapshot",
          items: [{ kind: "thinking", text: Array.from({ length: 12 }, (_, i) => `B 思考 ${i + 1}`).join("\n") }],
        },
      ],
    ]);
    const isoViewer = createSubagentViewerComponent({
      listRuns: () => isoRuns,
      loadDetail: (id) => isoDetails.get(id),
      onClose: () => {},
      getHeight: () => 24,
      theme: mockTheme,
      initialTaskId: "iso-a",
    });
    const isoInitA = isoViewer.render(100).map(stripAnsi);
    isoViewer.handleMouse({ type: "wheel", x: 50, y: 10, wheelDelta: 1 });
    const afterShortWheelState = isoViewer.getState();
    isoViewer.handleInput("\u000f");
    isoViewer.render(100);
    const afterShortExpandState = isoViewer.getState();
    const isoThinkARow = isoInitA.findIndex((l) => l.includes("click/ctrl+t"));
    if (isoThinkARow >= 0) isoViewer.handleMouse({ type: "click", x: 50, y: isoThinkARow });
    isoViewer.selectTask("iso-b");
    const isoBCollapsed = isoViewer.render(100).map(stripAnsi);
    isoViewer.dispose();
    const isoChecks = {
      shortWheelStaysTop: afterShortWheelState.followTail === false && afterShortExpandState.followTail === false && afterShortExpandState.scroll === 0,
      crossTaskNoLeak: isoThinkARow > 0 && !isoBCollapsed.some((l) => l.includes("B 思考 12")),
    };

    // 验证注入 renderMarkdown 回调与异常降级，均严格遵守 displayWidth <= width
    let throwToggle = false;
    const mdHookViewer = createSubagentViewerComponent({
      listRuns: () => [uxRuns[0]],
      loadDetail: () => ({ summary: uxRuns[0], sourceLabel: "sqlite:snapshot", items: [{ kind: "assistant", text: "raw fallback line" }] }),
      renderMarkdown: (txt, w) => {
        if (throwToggle) throw new Error("boom");
        return [`injected:${txt.slice(0, 6)}:${"超宽中文".repeat(20)}`.slice(0, w + 10)];
      },
      onClose: () => {},
      getHeight: () => 18,
      theme: mockTheme,
    });
    const injectedOk = mdHookViewer.render(60).every((l) => displayWidth(l) <= 60);
    const injectedSawPrefix = mdHookViewer.render(60).map(stripAnsi).some((l) => l.includes("injected:raw fa"));
    throwToggle = true;
    mdHookViewer.invalidate();
    const fallbackLines = mdHookViewer.render(60).map(stripAnsi);
    const fallbackAfterThrowOk =
      fallbackLines.some((l) => l.includes("raw fallback line")) && fallbackLines.every((l) => displayWidth(l) <= 60);
    mdHookViewer.dispose();

    const uxChecks = {
      initTop: initState.scroll === 0 && initState.followTail === false,
      traceMeta: initLines.some((l) => l.includes("trace: 1 thinking · 1 tool · 1 reply")),
      promptExpand: taskHintRow > 0 && afterPromptClick.some((l) => l.includes("任务约束第 14 条")),
      thinkClickToggle:
        thinkClickRow > 0 &&
        afterThinkClick.some((l) => l.includes("思考第 16 行")) &&
        !afterThinkCollapse.some((l) => l.includes("思考第 16 行")),
      previewArgs: previewMode === "preview" && previewLines.some((l) => l.includes("offset: 1")),
      fullJumpBottom: fullMode === "full" && atBottom.followTail === true && atBottom.scroll > 0 && fullToolLines.some((l) => l.includes("tool line 15")),
      compactWrap: wrappedCompact === "compact",
      thinkHidden: thinkHidden.thinkingMode === "hidden" && thinkHidden.showThinking === false,
      thinkFullTop: thinkFull.thinkingMode === "full" && thinkFull.showThinking === true && backTop.scroll === 0 && backTop.followTail === false && thinkFullLines.some((l) => l.includes("思考第 16 行")),
      liveFollow: liveSwitchState.followTail === true,
      noOverflow: mdWidthOverflow.length === 0,
      mdHookAndFallback: injectedOk && injectedSawPrefix && fallbackAfterThrowOk,
      ...isoChecks,
    };

    check(
      "V-SUB-05c 完成任务默认居顶、g/G 跳转、三档 Ctrl+O/T、完整 >12 行思考与零框 Markdown",
      Object.values(uxChecks).every(Boolean),
      JSON.stringify({ uxChecks, mdWidthOverflow: mdWidthOverflow.slice(0, 2) }),
    );
  }

  // V-SUB-05d: 终端控制转义剥离、分栏 ┆ 分隔、bg-shell 命令块呈现与 f 过滤
  {
    const tmpRoot = mkdtempSync(join(tmpdir(), "ui-sub-5d-"));
    try {
      const sessId = "sess-5d-ux";
      const taskDir = join(tmpRoot, ".pi", "tasks", `${sessId}-100`);
      mkdirSync(taskDir, { recursive: true });
      const clackLog = [
        "\u001b[?25l\u001b[36m◆\u001b[39m  Install\r",
        "◒  Cloning repository…\u001b[1G\u001b[J◐  Cloning\tstep\b\u001b[32mok\u001b[39m",
        "\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007\u001bZstray\u001b[?25h",
      ].join("\n");
      writeFileSync(join(taskDir, "bg-both.output"), clackLog, "utf8");
      writeFileSync(
        join(taskDir, "bg-both.json"),
        JSON.stringify({
          id: "bg-both",
          name: "精选技能安装",
          description: "在临时目录安装固定版工具包",
          command: "bash modules/light-science/setup.sh --host pi",
          status: "completed",
          outputPath: `.pi/tasks/${sessId}-100/bg-both.output`,
          cwd: tmpRoot,
          startTime: 1000,
          endTime: 2500,
          exitCode: 0,
          isAgent: false,
        }),
        "utf8",
      );
      writeFileSync(join(taskDir, "bg-cmd-only.output"), "done\n", "utf8");
      writeFileSync(
        join(taskDir, "bg-cmd-only.json"),
        JSON.stringify({
          id: "bg-cmd-only",
          command: "echo only-cmd",
          status: "completed",
          outputPath: `.pi/tasks/${sessId}-100/bg-cmd-only.output`,
          cwd: tmpRoot,
          startTime: 1000,
          endTime: 1200,
          exitCode: 0,
          isAgent: false,
        }),
        "utf8",
      );

      const store5d = new SubagentStore({
        cwd: tmpRoot,
        sessionId: sessId,
        sessionStartedAtMs: 0,
      });
      store5d.restoreFromEntries([
        {
          type: "message",
          id: "u1",
          message: {
            role: "assistant",
            timestamp: 3000,
            content: [
              {
                type: "toolCall",
                id: "tc-agent-5d",
                name: "subagent_run",
                arguments: { agent: "explore", name: "Subagent 探查任务", task: "Inspect repo" },
              },
            ],
          },
        },
        {
          type: "message",
          id: "u2",
          message: {
            role: "toolResult",
            timestamp: 3500,
            toolCallId: "tc-agent-5d",
            toolName: "subagent_run",
            content: [{ type: "text", text: "Result ok" }],
            details: { status: "completed", results: [{ id: "agent-1", agent: "explore", status: "completed" }] },
          },
        },
      ]);

      const runs5d = store5d.listRuns();
      const agentSummary = runs5d.find((r) => r.provider === "j0k3r");
      const shellBothSummary = runs5d.find((r) => r.id.endsWith("bg-both"));
      const shellOnlySummary = runs5d.find((r) => r.id.endsWith("bg-cmd-only"));

      const agentDetail = {
        summary: agentSummary,
        items: [
          { kind: "user", label: "task", text: "Inspect repo" },
          { kind: "assistant", text: "md line" },
        ],
        sourceLabel: "test",
      };

      const viewer5d = createSubagentViewerComponent({
        listRuns: () => store5d.listRuns(),
        loadDetail: (id) => (id === agentSummary?.id ? agentDetail : store5d.loadDetail(id)),
        renderMarkdown: (_text, _w) => ["\u001b[1G\u001b[J\u001b[32mgreen md\u001b[39m\tcol2"],
        theme: mockTheme,
        getHeight: () => 28,
        onClose: () => {},
      });

      if (shellBothSummary) viewer5d.selectTask(shellBothSummary.id);
      const lines120 = viewer5d.render(120);
      const lines96 = viewer5d.render(96);
      const lines60 = viewer5d.render(60);

      const widthOverflow5d = [
        ...lines120.filter((l) => displayWidth(l) > 120).map((l) => ({ w: 120, l })),
        ...lines96.filter((l) => displayWidth(l) > 96).map((l) => ({ w: 96, l })),
        ...lines60.filter((l) => displayWidth(l) > 60).map((l) => ({ w: 60, l })),
      ];

      const joined120 = lines120.join("\n");
      const plain120 = stripAnsi(joined120);
      const nonSgrRe = /\u001b\[[0-9;?]*[A-Za-ln-z~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b[^[\]m]|\u009b[0-?]*[ -/]*[@-~]?|[\r\t\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f-\u009f]/;
      const splitRows120 = lines120.slice(2, -2);
      const dividerRows120 = splitRows120.filter((l) => stripAnsi(l).includes(" ┆ "));
      const dividerRows96 = lines96.slice(2, -2).filter((l) => stripAnsi(l).includes(" ┆ "));
      const directIso = stateMod.stripNonSgrTerminalControls(
        "\u001b[?25l\u001b[1G\u001b[J\u001b[32mok\u001b[39m\t\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007\r\u001bZ",
      );

      if (shellOnlySummary) viewer5d.selectTask(shellOnlySummary.id);
      const joinedCmdOnly = stripAnsi(viewer5d.render(120).join("\n"));

      // Filter cycle: all -> agents -> shells -> all (lower + upper F) and selectTask cross-filter reset
      const stateAll = viewer5d.getState();
      viewer5d.handleInput("f");
      const stateAgents = viewer5d.getState();
      const agentRenderRaw = viewer5d.render(120).join("\n");
      const agentRender = stripAnsi(agentRenderRaw);
      viewer5d.handleInput("f");
      const stateShells = viewer5d.getState();
      const shellRender = stripAnsi(viewer5d.render(120).join("\n"));
      viewer5d.handleInput("f");
      const stateBackAll = viewer5d.getState();
      viewer5d.handleInput("F");
      const upperFAgents = viewer5d.getState();
      if (shellBothSummary) viewer5d.selectTask(shellBothSummary.id);
      const afterCrossSelect = viewer5d.getState();

      // P1-1: bg_run tool_execution_start -> tool_execution_end / empty command preservation
      const longCmd = "env FOO=1 BAR=2 bash scripts/long-command.sh --flag-one --flag-two";
      const partialStore = new SubagentStore({
        cwd: tmpRoot,
        sessionId: "sess-partial-p1",
        sessionStartedAtMs: 0,
        scanRecentBgDirs: false,
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-partial-desc",
        toolName: "bg_run",
        isPartial: true,
        args: { name: "安装测试", description: "短描述", command: longCmd },
        timestamp: "2026-11-30T00:00:01.000Z",
      });
      const startWithDesc = partialStore.getRun("tool:tc-partial-desc");
      partialStore.ingestToolEvent({
        toolCallId: "tc-partial-desc",
        toolName: "bg_run",
        isPartial: false,
        args: { name: "安装测试", description: "短描述", command: longCmd },
        result: {
          details: {
            task: { id: "bg-p1-1", name: "安装测试", description: "短描述", command: longCmd, status: "completed", isAgent: false },
          },
        },
        timestamp: "2026-11-30T00:00:02.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-partial-desc",
        toolName: "bg_result",
        result: { details: { task: { id: "bg-p1-1", command: "", status: "completed", isAgent: false } } },
        timestamp: "2026-11-30T00:00:03.000Z",
      });
      const endWithDesc = partialStore.getRun("bg-p1-1");
      const endDetailWithDesc = partialStore.loadDetail("bg-p1-1");

      partialStore.ingestToolEvent({
        toolCallId: "tc-partial-cmdonly",
        toolName: "bg_run",
        isPartial: true,
        args: { command: longCmd },
        timestamp: "2026-11-30T00:00:04.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-partial-cmdonly",
        toolName: "bg_run",
        isPartial: false,
        args: { command: longCmd },
        result: {
          details: {
            task: { id: "bg-p1-2", description: "后补短描述", command: longCmd, status: "completed", isAgent: false },
          },
        },
        timestamp: "2026-11-30T00:00:05.000Z",
      });
      const upgradedWithDesc = partialStore.getRun("bg-p1-2");

      // P2-2 + gap click: control chars in title must not shift ┆ divider; 3-col divider gap ignores clicks
      const alignRuns = [
        { id: "raw-1", provider: "bg-shell", title: "x\u009b31my\u001bZz\tw", agent: "bg_run", status: "completed", command: "echo a", toolCallIds: [] },
        { id: "norm-2", provider: "j0k3r", title: "正常标题", agent: "explore", status: "completed", toolCallIds: [] },
      ];
      const alignDetail = {
        summary: alignRuns[0],
        items: [
          { kind: "user", label: "command", text: "echo a" },
          { kind: "tool", id: "t-align", name: "read", argsSummary: "a.ts", status: "completed", output: "line1\nline2" },
        ],
        sourceLabel: "test",
      };
      const alignViewer = createSubagentViewerComponent({
        listRuns: () => alignRuns,
        loadDetail: (id) => (id === "raw-1" ? alignDetail : { summary: alignRuns[1], items: [], sourceLabel: "test" }),
        theme: mockTheme,
        getHeight: () => 20,
        onClose: () => {},
      });
      const alignRows = alignViewer.render(100);
      const dividerCols = alignRows.slice(2, -2).map((l) => {
        const plain = stripAnsi(l);
        const idx = plain.indexOf(" ┆ ");
        return idx >= 0 ? displayWidth(plain.slice(0, idx)) : -1;
      });
      const toolToggleRowIdx = alignRows.findIndex((l) => stripAnsi(l).includes("⚙ read"));
      const gapClickTaskBefore = alignViewer.getState().selectedId;
      for (const gapCol of [28, 29, 30]) {
        alignViewer.handleMouse({ type: "click", button: "left", row: 3, col: gapCol });
        if (toolToggleRowIdx >= 0) alignViewer.handleMouse({ type: "click", button: "left", row: toolToggleRowIdx, col: gapCol });
      }
      const afterGapClicks = alignViewer.render(100);
      const gapDidNotSwitchOrToggle =
        alignViewer.getState().selectedId === gapClickTaskBefore &&
        toolToggleRowIdx >= 0 &&
        stripAnsi(afterGapClicks[toolToggleRowIdx] ?? "").includes("▸");
      alignViewer.handleMouse({ type: "click", button: "left", row: 3, col: 27 });
      const leftEdgeSwitched = alignViewer.getState().selectedId === "norm-2";

      // P2-1/2/3 (round 2): topRow dirty title, dirty bg_result/workflow, mergedTitle command-fallback preservation
      const makeSingleViewer = (title) =>
        createSubagentViewerComponent({
          listRuns: () => [{ id: "head-1", provider: "j0k3r", title, agent: "explore", status: "completed", toolCallIds: [] }],
          loadDetail: (id) => ({ summary: { id, provider: "j0k3r", title, agent: "explore", status: "completed", toolCallIds: [] }, items: [], sourceLabel: "test" }),
          theme: mockTheme,
          getHeight: () => 16,
          onClose: () => {},
        });
      const tabRow0 = makeSingleViewer("title\t\t\t\t\t\t\t\t\t\twith-tabs").render(80)[0] ?? "";
      const dirtyHeadRow0 = makeSingleViewer("x\u009b31my\u001bZz\tw\u001b]8;;url\u001b[32mok\u001b[39m").render(60)[0] ?? "";
      const dirtyBgRes = sourcesMod.extractSubagentFromTool({
        toolCallId: "tc-bg-dirty",
        toolName: "bg_result",
        args: { task_id: "bad\n\u001b[2Kid" },
        result: { content: [{ type: "text", text: "Artifacts: /tmp/.pi/delegate/r1/deleg-clean" }] },
      });
      const dirtyFusion = sourcesMod.extractSubagentFromTool({
        toolCallId: "tc-fus-dirty",
        toolName: "fusion_reason",
        result: { details: { task: { id: "fus-1", name: "Fusion", status: "running", isAgent: true }, workflow: "wf\u001b[2K1" } },
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-title-keep",
        toolName: "bg_run",
        isPartial: true,
        result: { details: { task: { id: "bg-title-keep", description: "早期短描述", command: longCmd, status: "running", isAgent: false } } },
        timestamp: "2026-11-30T00:00:06.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-title-keep",
        toolName: "bg_status",
        result: { details: { task: { id: "bg-title-keep", command: longCmd, status: "completed", isAgent: false } } },
        timestamp: "2026-11-30T00:00:07.000Z",
      });
      const keptTitleRun = partialStore.getRun("bg-title-keep");
      partialStore.ingestToolEvent({
        toolCallId: "tc-sub-keep",
        toolName: "subagent_run",
        isPartial: false,
        result: {
          details: {
            task: { id: "sub-keep-1", agent: "explore", display_name: "研究中文布局", status: "completed" },
          },
        },
        timestamp: "2026-11-30T00:00:10.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-sub-status",
        toolName: "subagent_status",
        result: {
          details: {
            task: {
              id: "sub-keep-1",
              agent: "explore",
              status: "running",
              last_activity_at: "2026-11-30T00:01:00.000Z",
            },
          },
        },
        timestamp: "2026-11-30T00:01:00.000Z",
      });
      const keptSubRun = partialStore.getRun("sub-keep-1");
      const pureCtrlRun = {
        id: "head-1",
        provider: "j0k3r",
        title: "\u001b]8;;url\u001b[32m",
        agent: "explore",
        status: "completed",
        toolCallIds: [],
      };
      const pureCtrlRows = makeSingleViewer("\u001b]8;;url\u001b[32m").render(100);
      const pureCtrlCompactCard = renderSubagentCompactRow(pureCtrlRun, "subagent_run", {}, mockTheme, 80);
      const pureCtrlInlineCard = renderSubagentInlineExpanded(pureCtrlRun, "subagent_run", {}, undefined, false, mockTheme, 80);
      const pureCtrlAuxCard = cardMod.renderSubagentAuxExpanded("subagent_status", pureCtrlRun, undefined, mockTheme, 80);

      partialStore.ingestToolEvent({
        toolCallId: "tc-cmd-keep-1",
        toolName: "bg_run",
        isPartial: true,
        result: { details: { task: { id: "bg-cmd-keep-1", command: "bash scripts/check.sh", status: "running", isAgent: false } } },
        timestamp: "2026-11-30T00:02:00.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-cmd-keep-1",
        toolName: "bg_result",
        result: { details: { task: { id: "bg-cmd-keep-1", command: "", status: "completed", isAgent: false } } },
        timestamp: "2026-11-30T00:02:05.000Z",
      });
      const keptCmdOnlyTitle = partialStore.getRun("bg-cmd-keep-1");

      partialStore.ingestToolEvent({
        toolCallId: "tc-agent-keep-1",
        toolName: "subagent_run",
        isPartial: true,
        result: { details: { task: { id: "sub-agent-keep-1", agent: "explore", status: "running" } } },
        timestamp: "2026-11-30T00:02:10.000Z",
      });
      partialStore.ingestToolEvent({
        toolCallId: "tc-agent-keep-1",
        toolName: "subagent_status",
        result: { details: { task: { id: "sub-agent-keep-1", status: "completed" } } },
        timestamp: "2026-11-30T00:02:15.000Z",
      });
      const keptAgentOnlyTitle = partialStore.getRun("sub-agent-keep-1");

      // Empty-filter screen when no shells exist
      const onlyAgentViewer = createSubagentViewerComponent({
        listRuns: () => (agentSummary ? [agentSummary] : []),
        loadDetail: () => agentDetail,
        getHeight: () => 20,
        onClose: () => {},
      });
      onlyAgentViewer.handleInput("f"); // -> agents
      onlyAgentViewer.handleInput("f"); // -> shells (empty)
      const emptyFilterJoined = stripAnsi(onlyAgentViewer.render(100).join("\n"));

      const checks5d = {
        commandStored:
          shellBothSummary?.command === "bash modules/light-science/setup.sh --host pi" &&
          shellOnlySummary?.command === "echo only-cmd",
        partialAndMergePreservesDescAndCmd:
          startWithDesc?.task === "短描述" &&
          startWithDesc?.command === longCmd &&
          endWithDesc?.title === "安装测试" &&
          endWithDesc?.task === "短描述" &&
          endWithDesc?.command === longCmd &&
          Boolean(endDetailWithDesc?.items.some((i) => i.kind === "user" && i.label === "task" && i.text === "短描述")) &&
          Boolean(endDetailWithDesc?.items.some((i) => i.kind === "user" && i.label === "command" && i.text === longCmd)) &&
          upgradedWithDesc?.task === "后补短描述" &&
          upgradedWithDesc?.command === longCmd,
        controlsStrippedAll:
          !nonSgrRe.test(joined120) &&
          !nonSgrRe.test(lines96.join("\n")) &&
          !nonSgrRe.test(lines60.join("\n")) &&
          !nonSgrRe.test(agentRenderRaw) &&
          !nonSgrRe.test(directIso) &&
          !nonSgrRe.test(alignRows.join("\n")),
        spinnerLastFrameAndSgrKept:
          !plain120.includes("Cloning repository…") &&
          plain120.includes("◐  Cloning") &&
          plain120.includes("stepok") &&
          plain120.includes("stray") &&
          directIso === "\u001b[32mok\u001b[39m  link",
        bothShowsTaskAndCommand:
          plain120.includes("❯ Task") &&
          plain120.includes("在临时目录安装固定版工具包") &&
          plain120.includes("$ Command") &&
          plain120.includes("bash modules/light-science/setup.sh --host pi"),
        cmdOnlyNoDupTaskAndMetaCmd:
          joinedCmdOnly.includes("$ Command") &&
          joinedCmdOnly.includes("echo only-cmd") &&
          !joinedCmdOnly.includes("❯ Task") &&
          joinedCmdOnly.includes("cmd: echo only-cmd") &&
          !joinedCmdOnly.includes("task: echo only-cmd"),
        splitDividerAndAlignmentExact:
          dividerRows120.length === splitRows120.length &&
          dividerRows96.length === lines96.slice(2, -2).length &&
          splitRows120.some((l) => l.includes("\u001b[0m \u001b[38;5;39m┆\u001b[0m ")) &&
          dividerCols.every((c) => c === 28) &&
          gapDidNotSwitchOrToggle &&
          leftEdgeSwitched &&
          !/[╭╮╰╯│]/.test(plain120),
        noWidthOverflow: widthOverflow5d.length === 0,
        filterCycleAndCrossResetWorks:
          stateAll.filterMode === "all" &&
          stateAgents.filterMode === "agents" &&
          stateAgents.selectedId === agentSummary?.id &&
          agentRender.includes("[agents]") &&
          !agentRender.includes("精选技能安装") &&
          stateShells.filterMode === "shells" &&
          shellRender.includes("[shells]") &&
          shellRender.includes("精选技能安装") &&
          !shellRender.includes("Subagent 探查任务") &&
          stateBackAll.filterMode === "all" &&
          upperFAgents.filterMode === "agents" &&
          afterCrossSelect.filterMode === "all" &&
          afterCrossSelect.selectedId === shellBothSummary?.id,
        emptyFilterHint:
          emptyFilterJoined.includes('No items match filter "shells"') &&
          emptyFilterJoined.includes("Press f to switch"),
        mdSanitizedKeepsSgr:
          agentRenderRaw.includes("\u001b[32mgreen md\u001b[39m  col2\u001b[0m") &&
          !nonSgrRe.test(agentRenderRaw),
        round2P2FixesHold:
          displayWidth(tabRow0) === 80 &&
          stripAnsi(tabRow0).endsWith("[× Esc]") &&
          !nonSgrRe.test(tabRow0) &&
          displayWidth(dirtyHeadRow0) === 60 &&
          stripAnsi(dirtyHeadRow0).endsWith("[× Esc]") &&
          !nonSgrRe.test(dirtyHeadRow0) &&
          !dirtyHeadRow0.includes("\u001b[32m") &&
          Boolean(dirtyBgRes.primary) &&
          !nonSgrRe.test(dirtyBgRes.primary.title) &&
          !dirtyBgRes.primary.title.includes("\n") &&
          dirtyFusion.primary?.agent === "fusion:1" &&
          keptTitleRun?.title === "早期短描述" &&
          keptTitleRun?.task === "早期短描述" &&
          keptTitleRun?.command === longCmd &&
          keptSubRun?.title === "研究中文布局" &&
          keptCmdOnlyTitle?.title === "bash scripts/check.sh" &&
          keptAgentOnlyTitle?.title === "explore" &&
          Boolean(pureCtrlRows[0]?.includes("head-1")) &&
          Boolean(pureCtrlRows[2]?.includes("head-1")) &&
          !nonSgrRe.test(pureCtrlRows.join("\n")) &&
          pureCtrlCompactCard.includes("head-1") &&
          pureCtrlInlineCard[0]?.includes("head-1") &&
          !pureCtrlInlineCard[0]?.includes("\u001b[1m\u001b[22m") &&
          pureCtrlAuxCard[0]?.includes("head-1") &&
          !nonSgrRe.test([pureCtrlCompactCard, ...pureCtrlInlineCard, ...pureCtrlAuxCard].join("\n")),
      };

      check("V-SUB-05d 终端控制转义剥离、分栏 ┆ 分隔、bg-shell 命令块呈现与 f 过滤", Object.values(checks5d).every(Boolean), JSON.stringify({ checks5d, widthOverflow5d: widthOverflow5d.slice(0, 2) }));
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  }

  // V-SUB-06: HostGuard 隔离 pi-subagents-j0k3r SGR 鼠标劫持并支持完全还原
  {
    class FakeTuiBase {
      constructor() {
        this.inputListeners = new Set();
      }
      handleTerminalInput(data) {
        for (const fn of this.inputListeners) {
          const r = fn(data);
          if (r?.consume) return { consumedBy: "listener" };
        }
        return { passedThrough: data };
      }
    }
    class FakeTuiAltScreen extends FakeTuiBase {}
    class FakeCustomMessage {
      constructor(message) {
        this.message = message;
        this.children = [];
      }
      addChild(c) {
        this.children.push(c);
      }
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
      }
      rebuild() {
        this.defaultBuilt = true;
      }
    }

    const origTermDesc = Object.getOwnPropertyDescriptor(FakeTuiBase.prototype, "handleTerminalInput");
    const origRebuildDesc = Object.getOwnPropertyDescriptor(FakeCustomMessage.prototype, "rebuild");

    let j0k3rCalls = 0;
    // 构造精确包含 j0k3r background-widget 源码特征的模拟器
    const fakeJ0k3rListener = (data) => {
      const widgetInputSuspensions = new Set();
      const handleTerminalInput = (d) => d;
      const showSubagentsPanel = () => {};
      void widgetInputSuspensions;
      void handleTerminalInput;
      void showSubagentsPanel;
      j0k3rCalls += 1;
      if (data.startsWith("\u001b[<0;")) return { consume: true };
      return undefined;
    };
    let splitPaneClicks = 0;
    const fakeSplitPaneListener = (data) => {
      if (data.startsWith("\u001b[<0;")) splitPaneClicks += 1;
      return undefined;
    };

    const host = new FakeTuiBase();
    host.inputListeners.add(fakeJ0k3rListener);
    host.inputListeners.add(fakeSplitPaneListener);

    const guardStore = new SubagentStore({ cwd: tmp, j0k3rDbPath: join(tmp, "absent.sqlite"), env: {}, scanRecentBgDirs: false });
    const openedTargets = [];
    const disposeGuard = installSubagentHostGuards({
      store: guardStore,
      openViewer: (id) => {
        openedTargets.push(id);
      },
      getTheme: () => mockTheme,
      altScreenCtor: FakeTuiAltScreen,
      customMessageCtor: FakeCustomMessage,
    });

    const clickRes = host.handleTerminalInput("\u001b[<0;35;12M");
    const keyRes = host.handleTerminalInput("\u001b[B");
    const listenerIdentityKept = host.inputListeners.has(fakeJ0k3rListener);
    const deleteSucceeded = host.inputListeners.delete(fakeJ0k3rListener);
    host.inputListeners.add(fakeJ0k3rListener);

    const cmSub = new FakeCustomMessage({
      customType: "subagent-completion",
      details: { task: { id: "cm-1", agent: "explore", display_name: "完成通知测试", status: "completed", result: "完成" } },
    });
    cmSub.rebuild();
    const cmLines = cmSub.customComponent.render(70);
    cmSub.customComponent.handleMouse({ type: "click", button: "left" });

    const cmOther = new FakeCustomMessage({ customType: "other-ext", content: "keep" });
    cmOther.rebuild();

    disposeGuard();
    const termRestored = Object.getOwnPropertyDescriptor(FakeTuiBase.prototype, "handleTerminalInput")?.value === origTermDesc.value;
    const rebuildRestored = Object.getOwnPropertyDescriptor(FakeCustomMessage.prototype, "rebuild")?.value === origRebuildDesc.value;
    const listenerRestored = host.inputListeners.has(fakeJ0k3rListener) && host.inputListeners.has(fakeSplitPaneListener);

    check(
      "V-SUB-06 HostGuard 仅吞掉 j0k3r 的 SGR 左键劫持、无边框化 completion 并完整还原",
      isJ0k3rBackgroundWidgetListener(fakeJ0k3rListener) &&
        !isJ0k3rBackgroundWidgetListener(fakeSplitPaneListener) &&
        clickRes?.passedThrough === "\u001b[<0;35;12M" &&
        splitPaneClicks === 1 &&
        j0k3rCalls === 1 && // 只在键盘 \u001b[B 时调用了一次
        keyRes?.passedThrough === "\u001b[B" &&
        cmLines.length === 1 &&
        !hasBoxChars(stripAnsi(cmLines[0])) &&
        openedTargets[0] === "cm-1" &&
        cmOther.defaultBuilt === true &&
        listenerIdentityKept &&
        deleteSucceeded &&
        termRestored &&
        rebuildRestored &&
        listenerRestored,
      JSON.stringify({ clickRes, splitPaneClicks, j0k3rCalls, openedTargets, listenerIdentityKept, deleteSucceeded, termRestored, rebuildRestored, listenerRestored }),
    );
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(failures ? `\nFAIL: ${failures} 项未通过` : "\nPASS: Subagent 统一视图与守卫离线回归通过");
process.exit(failures ? 1 : 0);
