#!/usr/bin/env node
/**
 * 零宿主依赖的 Pi UI 转录与同步启动回归：
 * - 验证 thinking 块拆离（含原地 push 签名失效、混合 thinking+text+toolCall、多思考合并）
 * - 验证工具分组状态收敛（无空 `()`、无假死 Running、区分 $/Read/Edit +A -D/⚙ MCP）
 * - 验证无边框契约（不含 ╭╮╰╯│）、sync session_start 与零 setInterval。
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmpSubStage = mkdtempSync(join(tmpdir(), "ui-tr-sub-"));
mkdirSync(join(tmpSubStage, "subagents"), { recursive: true });
mkdirSync(join(tmpSubStage, "transcript"), { recursive: true });
writeFileSync(
  join(tmpSubStage, "host-stub.ts"),
  [
    "export type Theme = { fg?: (role: string, text: string) => string; bold?: (text: string) => string };",
    "export const getLanguageFromPath = () => undefined;",
    "export const highlightCode = (code: string) => String(code).split('\\n');",
    "export const mixColors = (_a: string, _b: string) => '#888888';",
    "export const sliceByColumn = (s: string, start: number, len: number) => s.slice(start, start + len);",
    "export const stripTerminalSequences = (s: string) => s.replace(/\\u001b\\][^\\u0007]*\\u0007|\\u001b\\[[0-9;]*[a-zA-Z]/g, '');",
    "export const visibleWidth = (s: string) => stripTerminalSequences(s).length;",
    "export const truncateToWidth = (s: string, _w: number) => s;",
    "export const wrapTextWithAnsi = (s: string, _w: number) => [s];",
  ].join("\n") + "\n",
);
for (const rel of [
  "transcript-state.ts",
  "subagents/types.ts",
  "subagents/sources.ts",
  "subagents/transcript-card.ts",
  "transcript/shell-highlight.ts",
  "transcript/edit-diff.ts",
  "transcript/tool-format.ts",
]) {
  const toRoot = rel.includes("/") ? "../" : "./";
  writeFileSync(
    join(tmpSubStage, rel),
    readFileSync(join(root, "pi/extensions/ui", rel), "utf8")
      .replace(/(from\s+["']\.[^"']+)\.js(["'])/g, "$1.ts$2")
      .replace(/from\s+["']@earendil-works\/pi-(?:coding-agent|tui)["']/g, `from "${toRoot}host-stub.ts"`),
  );
}
const stateMod = await import(pathToFileURL(join(tmpSubStage, "transcript-state.ts")).href);
const subagentSourcesMod = await import(pathToFileURL(join(tmpSubStage, "subagents/sources.ts")).href);
const subagentCardMod = await import(pathToFileURL(join(tmpSubStage, "subagents/transcript-card.ts")).href);
const toolFormatMod = await import(pathToFileURL(join(tmpSubStage, "transcript/tool-format.ts")).href);
const {
  TranscriptTimeline,
  assistantMessageKey,
  displayWidth,
  errorAffixKey,
  extractBashCommandInline,
  extractThinkingBlocks,
  firstNonEmptyLine,
  formatGroupSummary,
  formatThoughtBody,
  formatThoughtHeader,
  formatToolResultLines,
  formatToolSummaryRow,
  normalizeTranscriptMode,
  padDisplayWidth,
  thinkingSignature,
} = stateMod;

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};
const hasBoxChars = (s) => /[╭╮╰╯│]/.test(s);

// 1) thinkingSignature 对原地 push 敏感，extractThinkingBlocks 不改原消息。
{
  const msg = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "  first thought  " }],
  };
  const sig1 = thinkingSignature(msg);
  msg.content.push({ type: "thinking", thinking: "second thought" });
  msg.content.push({ type: "text", text: "Visible mid reply" });
  msg.content.push({ type: "toolCall", id: "t1", name: "bash", arguments: { command: "ls -la" } });
  const sig2 = thinkingSignature(msg);
  check("thinkingSignature 捕获原地 push 变化", sig1 !== sig2);

  const snapshot = JSON.stringify(msg);
  const extracted = extractThinkingBlocks(msg);
  check("extractThinkingBlocks 不改原 message 对象", JSON.stringify(msg) === snapshot);
  check(
    "合并多段思考并保留 text + toolCall",
    extracted.hasThinking &&
      extracted.thinkingText === "first thought\n\nsecond thought" &&
      extracted.hasVisibleText &&
      extracted.hasToolCalls &&
      extracted.filteredMessage.content.length === 2,
    JSON.stringify(extracted.thinkingText),
  );

  const emptyOnly = extractThinkingBlocks({
    role: "assistant",
    content: [{ type: "thinking", thinking: "   \n  " }, { type: "text", text: "ok" }],
  });
  check("纯空白 thinking 不产生思考块", !emptyOnly.hasThinking && emptyOnly.thinkingLines === 0);
}

// 2) 网关高频混合消息形态（thinking+text+toolCall）与分组生命周期、工具徽章区分。
{
  const timeline = new TranscriptTimeline();
  check("空消息不产生空 () 分组", timeline.getAllGroups().length === 0);

  const mixed = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "checking files" },
      { type: "text", text: "Let me inspect and update." },
      { type: "toolCall", id: "c-read", name: "read", arguments: { path: "pi/extensions/ui/index.ts", offset: 1, limit: 40 } },
      { type: "toolCall", id: "c-edit", name: "edit", arguments: { path: "pi/extensions/ui/composer.ts", oldText: "a\nb", newText: "x\ny\nz" } },
      { type: "toolCall", id: "c-bash", name: "bash", arguments: { command: "npm test" } },
      { type: "toolCall", id: "c-mcp", name: "mcp_web_search", arguments: { query: "pi-atelier" } },
    ],
  };
  timeline.ingestAssistantMessage(mixed);
  const g = timeline.getGroupForCall("c-read");
  check("混排 message 不遗漏任何 toolCall", g?.items.length === 4, `items=${g?.items.length}`);
  check("Anchor 判定只落在组内首工具", timeline.isAnchorCall("c-read") && !timeline.isAnchorCall("c-bash"));

  const runningText = formatGroupSummary(g, false);
  check("运行中摘要无框线且无空括号", runningText.includes("Running") && !hasBoxChars(runningText) && !runningText.includes("()"), runningText);

  timeline.onToolEnd("c-read", "read", { content: [{ type: "text", text: "ok" }], isError: false }, false, 12);
  timeline.onToolEnd("c-edit", "edit", { content: [], isError: false }, false, 15);
  timeline.onToolEnd("c-bash", "bash", { content: [{ type: "text", text: "exit 1" }], isError: true }, true, 30);
  timeline.settleRun(false);

  const doneText = formatGroupSummary(g, true);
  check(
    "折叠组头不汇总工具错误，单项仍保留错误状态",
    doneText.includes("Done") && !doneText.includes("✗") && !doneText.includes("failed") && doneText.includes("[↑ Collapse]") && g.items[2].status === "error",
    doneText,
  );

  const rows = g.items.map((item) => formatToolSummaryRow(item));
  check("Bash 行含 $ 前缀、▸ 标记且无框线", rows[2].includes("$ npm test") && rows[2].endsWith(" ▸") && !hasBoxChars(rows[2]), rows[2]);
  const expandedCmdRow = formatToolSummaryRow(g.items[2], { expanded: true, commandDisplay: "\u001b[36mnpm\u001b[39m test" });
  check("formatToolSummaryRow 支持高亮命令与 ▾ 标记", expandedCmdRow.includes("\u001b[36mnpm\u001b[39m") && expandedCmdRow.endsWith(" ▾"), expandedCmdRow);
  check("Read 行含 Read 与范围", rows[0].includes("Read") && rows[0].includes("1-40"), rows[0]);
  check("Edit 行含 +A -D 计数", rows[1].includes("Edit") && rows[1].includes("+3 -2"), rows[1]);
  check("MCP/自定义工具含 ⚙ 标识", rows[3].includes("⚙ mcp_web_search") && !hasBoxChars(rows[3]), rows[3]);
}

// 2.1) 活动组跨模型请求间隙保持 Running，流式正文不提前结算同组工具。
{
  const timeline = new TranscriptTimeline();
  timeline.upsertToolCall({ toolCallId: "gap-call", toolName: "read", args: { path: "a.ts" } });
  const gapGroup = timeline.getGroupForCall("gap-call");
  timeline.onToolEnd("gap-call", "read", { content: [{ type: "text", text: "ok" }], isError: false }, false);
  const waitingForModel = formatGroupSummary(gapGroup, false);
  check("工具完成但 Agent 仍在请求模型时，折叠组保持 Running", waitingForModel.includes("Running"), waitingForModel);

  const streamingTimeline = new TranscriptTimeline();
  streamingTimeline.upsertToolCall({ toolCallId: "stream-call", toolName: "read", args: { path: "a.ts" } });
  const streaming = {
    role: "assistant",
    id: "mixed-active",
    timestamp: 1500,
    content: [{ type: "toolCall", id: "stream-call", name: "read", arguments: { path: "a.ts" } }],
  };
  streamingTimeline.ingestAssistantMessage(streaming, true);
  streaming.content.unshift({ type: "text", text: "Checking the result" });
  streamingTimeline.ingestAssistantMessage(streaming, true, false);
  const resumedGroup = streamingTimeline.getGroupForCall("stream-call");
  const whileToolStarts = formatGroupSummary(resumedGroup, false);
  check(
    "流式正文不会把同一组的后续工具提前标成 Done",
    !resumedGroup.settled && resumedGroup.items[0].status === "running" && whileToolStarts.includes("Running"),
    whileToolStarts,
  );
}

// 3) 分支恢复（/resume, /tree）与点击展开状态切换。
{
  const timeline = new TranscriptTimeline();
  timeline.restoreFromEntries([
    { type: "message", message: { role: "user", content: "q1" } },
    {
      type: "message",
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [{ type: "toolCall", id: "r1", name: "grep", arguments: { pattern: "setFooter", path: "pi/" } }],
      },
    },
    { type: "message", message: { role: "toolResult", toolCallId: "r1", toolName: "grep", isError: false, content: [] } },
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "done" }] } },
    { type: "message", message: { role: "user", content: "q2" } },
    {
      type: "message",
      message: {
        role: "assistant",
        stopReason: "aborted",
        content: [{ type: "toolCall", id: "r2", name: "find", arguments: { pattern: "*.ts" } }],
      },
    },
  ]);
  const groups = timeline.getAllGroups();
  check("按 user 轮次划分两组", groups.length === 2 && groups[0].settled && groups[1].settled);
  check("aborted 轮次收敛为非 running", groups[1].items[0].status === "error", groups[1].items[0].status);
  const g1 = groups[0];
  check("默认折叠，toggleGroup 往返一致", !timeline.isGroupExpanded(g1.id) && timeline.toggleGroup(g1.id) && !timeline.toggleGroup(g1.id));

  // 单工具组 expandGroup 自动展开单工具，collapseGroup 同步清空 expandedItems；多工具组只展开清单再按 item 切换。
  const singleTimeline = new TranscriptTimeline();
  singleTimeline.upsertToolCall({ toolCallId: "solo-1", toolName: "bash", args: { command: "pwd" } });
  const soloGroup = singleTimeline.getGroupForCall("solo-1");
  singleTimeline.expandGroup(soloGroup.id);
  const soloAutoExpanded = singleTimeline.isGroupExpanded(soloGroup.id) && singleTimeline.isItemExpanded("solo-1");
  singleTimeline.collapseGroup(soloGroup.id);
  const soloCollapsedCleared = !singleTimeline.isGroupExpanded(soloGroup.id) && !singleTimeline.isItemExpanded("solo-1");
  check("单工具组 expandGroup 直达展开且 collapseGroup 同步收起", soloAutoExpanded && soloCollapsedCleared);

  const multiTimeline = new TranscriptTimeline();
  multiTimeline.upsertToolCall({ toolCallId: "m-1", toolName: "read", args: { path: "a.ts" } });
  multiTimeline.upsertToolCall({ toolCallId: "m-2", toolName: "bash", args: { command: "ls" } });
  const mGroup = multiTimeline.getGroupForCall("m-1");
  multiTimeline.expandGroup(mGroup.id);
  const multiListOnly = multiTimeline.isGroupExpanded(mGroup.id) && !multiTimeline.isItemExpanded("m-1") && !multiTimeline.isItemExpanded("m-2");
  multiTimeline.toggleItem("m-2");
  const multiOneItem = !multiTimeline.isItemExpanded("m-1") && multiTimeline.isItemExpanded("m-2");
  multiTimeline.collapseGroup(mGroup.id);
  const multiCleared = !multiTimeline.isGroupExpanded(mGroup.id) && !multiTimeline.isItemExpanded("m-2");
  check("多工具组先展列表、按项切换、collapseGroup 同步清理", multiListOnly && multiOneItem && multiCleared);
}

// 4) 思考标题/缩进正文无框线，且核心源满足同步启动 & 零定时器契约。
{
  const hStreaming = formatThoughtHeader(2, true, false);
  const hCollapsed = formatThoughtHeader(5, false, false);
  const body = formatThoughtBody("first line wraps cleanly across narrow widths when needed", 28);
  check("Thinking 流式/已思考标题无框线", hStreaming.startsWith("◇ Thinking") && hCollapsed === "◇ Thought (5 lines) ▸" && !hasBoxChars(hCollapsed));
  check("思考缩进正文以两格缩进开头且无 │", body.length >= 2 && body.every((l) => l.startsWith("  ") && !hasBoxChars(l)));
  const cjkInput = "中文宽字符对齐测试：这是一段很长而且没有空格的中文思考文本与 mixed ASCII words 验证换行列宽。";
  const cjkWidthsOk = [28, 36, 60].every((w) =>
    formatThoughtBody(cjkInput, w).every((l) => displayWidth(l) <= w && !hasBoxChars(l)),
  );
  check("纯中文与中英混排在多宽度下 displayWidth <= width", cjkWidthsOk);
  const resLines = formatToolResultLines({ content: [{ type: "text", text: "custom alpha\ncustom beta" }] }, 40);
  const imgOnlyLines = formatToolResultLines({ content: [{ type: "image", data: "x", mimeType: "image/png" }] }, 40);
  check("无 renderResult 扩展工具的纯文本结果按两格缩进回退", resLines[0] === "  custom alpha" && resLines[1] === "  custom beta" && imgOnlyLines.length === 0, JSON.stringify({ resLines, imgOnlyLines }));

  const configTs = readFileSync(join(root, "pi/extensions/ui/atelier/src/config.ts"), "utf8");
  const atelierIdx = readFileSync(join(root, "pi/extensions/ui/atelier/extensions/index.ts"), "utf8");
  const transcriptTs = readFileSync(join(root, "pi/extensions/ui/transcript.ts"), "utf8");
  check("Atelier 提供 loadConfigSync", /export function loadConfigSync\b/.test(configTs));
  check("Atelier session_start 同步无 async", /pi\.on\(\s*"session_start"\s*,\s*\(_event\s*,\s*ctx\)\s*=>/.test(atelierIdx));
  check("transcript.ts 零 setInterval 定时器", !/\bsetInterval\s*\(/.test(transcriptTs));
}

// 5) 三档折叠模式归一、首行预览、相邻错误指纹、full 局部收起与 transcript/ 子模块无竖线契约。
{
  check(
    "normalizeTranscriptMode 默认与合法值映射正确",
    normalizeTranscriptMode("clean") === "clean" &&
      normalizeTranscriptMode("compact") === "compact" &&
      normalizeTranscriptMode("full") === "full" &&
      normalizeTranscriptMode("invalid") === "clean" &&
      normalizeTranscriptMode(undefined) === "clean",
  );

  const preview = firstNonEmptyLine("\n  \n  first compact preview with 中文字符测试", 24);
  check("firstNonEmptyLine 跳过空行并按显示宽度截断", preview.startsWith("first compact") && displayWidth(preview) <= 24, preview);

  const hCompactCollapsed = formatThoughtHeader(5, false, false, "step one preview");
  const hCompactExpanded = formatThoughtHeader(5, false, true, "step one preview");
  check(
    "formatThoughtHeader 折叠态带预览、展开态隐藏预览",
    hCompactCollapsed === "◇ Thought (5 lines) · step one preview ▸" && hCompactExpanded === "◇ Thought (5 lines) ▾",
    JSON.stringify({ hCompactCollapsed, hCompactExpanded }),
  );

  const kHex1 = errorAffixKey("API fail trace a1b2c3d4e5f67890a1b2c3d4e5f67890 code 429");
  const kHex2 = errorAffixKey("API fail trace ffffffffffffffffffffffffffffffff code 429");
  const kUuid = errorAffixKey("API fail trace 123e4567-e89b-12d3-a456-426614174000 code 429");
  const kCodeDiff = errorAffixKey("API fail trace a1b2c3d4e5f67890a1b2c3d4e5f67890 code 500");
  const kMsgPrefix1 = errorAffixKey("msg_1122334455667788 failed");
  const kMsgPrefix2 = errorAffixKey("msg_99aabbccddeeff00 failed");
  check(
    "errorAffixKey 仅合并独立十六进制/UUID，区分短码与 msg_ 前缀 ID",
    kHex1 === kHex2 && kHex1 !== kUuid && kHex1 !== kCodeDiff && kMsgPrefix1 !== kMsgPrefix2,
    JSON.stringify({ kHex1, kHex2, kCodeDiff, kMsgPrefix1, kMsgPrefix2 }),
  );

  const fullTimeline = new TranscriptTimeline();
  fullTimeline.upsertToolCall({ toolCallId: "full-1", toolName: "read", args: { path: "a.ts" } });
  const collapsedInFull = fullTimeline.toggleItem("full-1", true);
  const flaggedCollapsed = fullTimeline.isItemExplicitlyCollapsed("full-1");
  const reExpandedInFull = fullTimeline.toggleItem("full-1", true);
  fullTimeline.collapseGroup(fullTimeline.getGroupForCall("full-1").id, true);
  const groupExplicit = fullTimeline.isGroupExplicitlyCollapsed(fullTimeline.getGroupForCall("full-1").id);
  fullTimeline.clearExpansions();
  check(
    "TranscriptTimeline 支持 full 模式局部收起与 clearExpansions 全清理",
    collapsedInFull === false &&
      flaggedCollapsed === true &&
      reExpandedInFull === true &&
      groupExplicit === true &&
      !fullTimeline.isGroupExplicitlyCollapsed("grp-1") &&
      !fullTimeline.isItemExplicitlyCollapsed("full-1"),
  );

  const transcriptDir = join(root, "pi/extensions/ui/transcript");
  const subFiles = readdirSync(transcriptDir).filter((name) => name.endsWith(".ts"));
  const badSubFiles = subFiles.filter((name) => {
    const src = readFileSync(join(transcriptDir, name), "utf8");
    return hasBoxChars(src) || /\bsetInterval\s*\(/.test(src) || /\bregisterTool\s*\(/.test(src);
  });
  check("transcript/*.ts 零框线/竖线字符、零 setInterval 与零 registerTool", subFiles.length >= 4 && badSubFiles.length === 0, JSON.stringify({ subFiles, badSubFiles }));
}

{
  // clean 模式：思考+工具连续合并、正式文本切分、流式幂等、独立单思考、compaction 断组、多行 bash 摘要
  const nestedTl = new TranscriptTimeline();
  const msg1 = {
    role: "assistant",
    id: "nested-1",
    content: [
      { type: "thinking", thinking: "step 1" },
      { type: "toolCall", id: "nt-1", name: "read", arguments: { path: "src/a.ts" } },
    ],
  };
  const msg2 = {
    role: "assistant",
    id: "nested-2",
    content: [{ type: "thinking", thinking: "step 2" }],
  };
  const msgProse = {
    role: "assistant",
    id: "nested-prose",
    content: [{ type: "text", text: "Formal prose reply." }],
  };
  const msg3 = {
    role: "assistant",
    id: "nested-3",
    content: [
      { type: "thinking", thinking: "step 3" },
      { type: "toolCall", id: "nt-2", name: "bash", arguments: { command: "echo ok" } },
    ],
  };
  nestedTl.ingestAssistantMessage(msg1, false);
  nestedTl.ingestAssistantMessage(msg2, false);
  nestedTl.ingestAssistantMessage(msgProse, false);
  nestedTl.ingestAssistantMessage(msg3, false);
  const g1 = nestedTl.getGroupForThinking(assistantMessageKey(msg1));
  const g2 = nestedTl.getGroupForThinking(assistantMessageKey(msg2));
  const g3 = nestedTl.getGroupForThinking(assistantMessageKey(msg3));
  const summary1 = g1 ? formatGroupSummary(g1, false) : "";
  check(
    "clean 嵌套组：thought1+tool1+thought2 合并，正式文本后开启 thought3+tool2 新组",
    Boolean(g1 && g2 && g3) &&
      g1.id === g2.id &&
      g1.id !== g3.id &&
      g1.thoughtCount === 2 &&
      g1.items.length === 1 &&
      g1.members.length === 3 &&
      nestedTl.isNestedGroup(g1) &&
      nestedTl.isAnchorMember(g1, `thinking:${assistantMessageKey(msg1)}`) &&
      nestedTl.isLastMember(g1, `thinking:${assistantMessageKey(msg2)}`) &&
      summary1.includes("read 1 · 2 thoughts"),
    JSON.stringify({ g1Id: g1?.id, g2Id: g2?.id, g3Id: g3?.id, summary1 }),
  );

  const streamTl = new TranscriptTimeline();
  const streamMsg1 = {
    role: "assistant",
    id: "stream-split",
    timestamp: 2001,
    content: [
      { type: "thinking", thinking: "s1" },
      { type: "text", text: "Answer start" },
      { type: "toolCall", id: "st-1", name: "read", arguments: { path: "x.ts" } },
    ],
  };
  const streamMsg2 = {
    role: "assistant",
    id: "stream-split",
    timestamp: 2001,
    content: [
      { type: "thinking", thinking: "s1 updated" },
      { type: "text", text: "Answer start extended" },
      { type: "toolCall", id: "st-1", name: "read", arguments: { path: "x.ts" } },
      { type: "toolCall", id: "st-2", name: "grep", arguments: { pattern: "foo" } },
    ],
  };
  const streamKey = assistantMessageKey(streamMsg1);
  streamTl.ingestAssistantMessage(streamMsg1, true);
  streamTl.ingestAssistantMessage(streamMsg2, true);
  const sgThought = streamTl.getGroupForThinking(streamKey);
  const sgTool1 = streamTl.getGroupForCall("st-1");
  const sgTool2 = streamTl.getGroupForCall("st-2");
  check(
    "流式 sealedByMessageKey 幂等：同消息重复刷新不再撕裂后续工具",
    Boolean(sgThought && sgTool1 && sgTool2) &&
      sgThought.id !== sgTool1.id &&
      sgTool1.id === sgTool2.id &&
      streamTl.getThinkingMember(streamKey)?.thinkingText === "s1 updated",
    JSON.stringify({ sgThought: sgThought?.id, sgTool1: sgTool1?.id, sgTool2: sgTool2?.id }),
  );

  const soloTl = new TranscriptTimeline();
  const soloMsg = { role: "assistant", id: "solo-thought", timestamp: 3001, content: [{ type: "thinking", thinking: "only one" }] };
  soloTl.ingestAssistantMessage(soloMsg, false);
  const gSolo = soloTl.getGroupForThinking(assistantMessageKey(soloMsg));
  check(
    "单条思考（无相邻思考/工具）不进入嵌套组，保持 1-click 体验",
    Boolean(gSolo) && gSolo.thoughtCount === 1 && gSolo.items.length === 0 && !soloTl.isNestedGroup(gSolo),
    JSON.stringify(gSolo),
  );

  const cmpTl = new TranscriptTimeline();
  const preCmpMsg = {
    role: "assistant",
    id: "pre-cmp",
    timestamp: 4001,
    content: [
      { type: "thinking", thinking: "before compaction" },
      { type: "toolCall", id: "cmp-t1", name: "read", arguments: { path: "a.ts" } },
    ],
  };
  const postCmpMsg = { role: "assistant", id: "post-cmp", timestamp: 4002, content: [{ type: "thinking", thinking: "after compaction" }] };
  cmpTl.restoreFromEntries([
    { type: "message", message: preCmpMsg },
    { type: "compaction", id: "cmp-boundary" },
    { type: "message", message: postCmpMsg },
  ]);
  const gPre = cmpTl.getGroupForThinking(assistantMessageKey(preCmpMsg));
  const gPost = cmpTl.getGroupForThinking(assistantMessageKey(postCmpMsg));
  check(
    "restoreFromEntries 遇到 compaction 条目切分活动组",
    Boolean(gPre && gPost) && gPre.id !== gPost.id,
    JSON.stringify({ pre: gPre?.id, post: gPost?.id }),
  );

  const bash2 = extractBashCommandInline({ command: "echo line1\necho line2" });
  const bash3 = extractBashCommandInline({ command: "echo line1\necho line2\necho line3" });
  const bashClipped = extractBashCommandInline({ command: "const_very_long_first_line_token_alpha_beta_gamma\necho two" }, 28);
  check(
    "extractBashCommandInline 多行脚本文案格式且无双省略号",
    bash2.includes("… (+1 line)") &&
      bash3.includes("… (+2 lines)") &&
      bashClipped.includes("… (+1 line)") &&
      !/…\s*…/.test(bashClipped),
    JSON.stringify({ bash2, bash3, bashClipped }),
  );

  const stableStreamMsg = {
    role: "assistant",
    content: [{ type: "thinking", thinking: "pre-tool thinking" }],
  };
  const keyBeforePush = assistantMessageKey(stableStreamMsg);
  stableStreamMsg.content.push({ type: "toolCall", id: "push-tc-1", name: "read", arguments: { path: "x.ts" } });
  const keyAfterPush = assistantMessageKey(stableStreamMsg);
  check(
    "无时间戳流式消息原地 push toolCall 后 assistantMessageKey 不漂移",
    keyBeforePush === keyAfterPush && keyBeforePush.startsWith("obj:"),
    JSON.stringify({ keyBeforePush, keyAfterPush }),
  );

  // 4) Subagent 工具提取与无边框卡片宽度守卫 + padDisplayWidth 精确对齐。
  const { extractSubagentFromTool } = subagentSourcesMod;
  const { renderSubagentCompactRow, renderSubagentInlineExpanded, renderSubagentAuxExpanded } = subagentCardMod;
  const subExt = extractSubagentFromTool({
    toolCallId: "sub-tc-1",
    toolName: "bg_delegate",
    args: { name: "中文子代理调研", task: "检查布局对齐" },
    isPartial: false,
    result: {
      isError: false,
      details: {
        task: { id: "subtask_exp_1", name: "中文子代理调研", status: "completed", endTime: Date.now(), toolUsage: { totalCalls: 4 }, delegate: { route: { qualifiedId: "gpt-6" } } },
      },
    },
  });
  const bgExt = extractSubagentFromTool({
    toolCallId: "bg-tc-1",
    toolName: "bg_delegate",
    args: { name: "后台委托校验" },
    isPartial: true,
    result: { details: { task: { id: "deleg-ui-1", name: "后台委托校验", status: "running", delegate: { route: { qualifiedId: "gpt-6" } } } } },
  });
  const padded = padDisplayWidth("中文A", 8);
  const compactRow = renderSubagentCompactRow(subExt.primary, "bg_delegate", {}, undefined, 50, { indent: "  " });
  const expandedRows = renderSubagentInlineExpanded(bgExt.primary, "bg_delegate", {}, undefined, true, undefined, 50);
  const auxRows = renderSubagentAuxExpanded("bg_status", subExt.primary, { content: [{ type: "text", text: "status ok" }] }, undefined, 50);
  const { isSubagentTool, isSubagentLaunchTool } = await import(pathToFileURL(join(tmpSubStage, "subagents/types.ts")).href);
  const piLaunchExt = extractSubagentFromTool({
    toolCallId: "pi-tr-1",
    toolName: "subagent",
    args: { agent: "explore", task: "定位入口" },
    isPartial: false,
    result: { details: { mode: "single", runId: "pi-tr-run-1", results: [{ index: 0, agent: "explore", task: "[prompt redacted]", exitCode: 0, finalOutput: "ok" }] } },
  });
  const piMgmtIgnored = extractSubagentFromTool({
    toolCallId: "pi-tr-list",
    toolName: "subagent",
    args: { action: "list" },
    isPartial: false,
    result: { details: { mode: "management", agents: [] } },
  });
  const piCompactRow = renderSubagentCompactRow(piLaunchExt.primary, "subagent", { agent: "explore", task: "定位入口" }, undefined, 50, { indent: "  " });
  const allSubLines = [compactRow, piCompactRow, ...expandedRows, ...auxRows];
  check(
    "Subagent 提取、无边框卡片行宽 <= width 且 padDisplayWidth 按终端列数对齐（含 pi-subagents 与管理 action 过滤）",
    subExt.primary?.id === "subtask_exp_1" &&
      bgExt.primary?.provider === "bg-delegate" &&
      piLaunchExt.primary?.provider === "pi-subagents" &&
      piCompactRow.includes("[查看 ↗]") &&
      !isSubagentTool("subagent", { action: "list" }) &&
      !isSubagentLaunchTool("subagent", { action: "list" }) &&
      piMgmtIgnored.all.length === 0 &&
      displayWidth(padded) === 8 &&
      allSubLines.every((l) => displayWidth(l) <= 50 && !hasBoxChars(l)),
    JSON.stringify({ paddedWidth: displayWidth(padded), compactRow, piCompactRow, subId: subExt.primary?.id }),
  );

  const { sanitizeTerminalText } = stateMod;
  const ctrlCases = {
    unclosedOsc: sanitizeTerminalText("pre\u001b]8;;https://evil.com") === "pre",
    oscBeforeCsi: sanitizeTerminalText("pre\u001b]8;;https://evil.com\u001b[32mok") === "preok",
    nfCharset: sanitizeTerminalText("\u001b(Bhello\u001b)0world") === "helloworld",
    twoByteFpFs: sanitizeTerminalText("\u001b7foo\u001b8\u001bcbar\u001b=") === "foobar",
    unclosedCsi: sanitizeTerminalText("abc\u001b[38;5") === "abc",
  };
  const cleanMultilineBash = extractBashCommandInline({ command: "echo\u001b[31m1\u001b[0m\t\u001b[2K\nline2" });
  const dirtyLiveRun = {
    id: "dirty-live-1",
    provider: "bg-delegate",
    title: "运行中\u001b(B卡片",
    agent: "explore",
    status: "running",
    liveTrail: ["step1\u001b[1G\u001b[Jbad", "cur\u001b]8;;https://x\u0007link\u001b]8;;\u0007\u001b[?25l"],
    toolCallIds: [],
  };
  const inlineDirtyLines = renderSubagentInlineExpanded(dirtyLiveRun, "bg_delegate", {}, undefined, true, undefined, 60);
  const compactDirtyRow = renderSubagentCompactRow(undefined, "bg_run", { command: "echo\u001b[2K\u001b[?25lhi" }, undefined, 60);
  const rawCtrlRe = /[\u001b\u009b\r\t\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
  check(
    "sanitizeTerminalText 与 Subagent 卡片完整剥离未闭合 OSC/CSI、nF/Fp 转义及 liveTrail 污染",
    Object.values(ctrlCases).every(Boolean) &&
      cleanMultilineBash === "echo1 … (+1 line)" &&
      inlineDirtyLines.every((l) => displayWidth(l) <= 60 && !hasBoxChars(l) && !rawCtrlRe.test(l)) &&
      displayWidth(compactDirtyRow) <= 60 &&
      !hasBoxChars(compactDirtyRow) &&
      !rawCtrlRe.test(compactDirtyRow),
    JSON.stringify({ ctrlCases, cleanMultilineBash, inlineDirtyLines, compactDirtyRow }),
  );

  // 5) Windows grep 盘符冒号路径与 find/ls 反斜杠目录高亮。
  const { renderSpecializedExpandedResult } = toolFormatMod;
  const tagTheme = { fg: (role, text) => `<${role}>${text}</${role}>`, bold: (text) => text };
  const grepLines = renderSpecializedExpandedResult(
    { toolCallId: "win-grep", toolName: "grep", args: { pattern: "foo" }, status: "done", isError: false },
    { isError: false, content: [{ type: "text", text: "C:\\repo\\src\\foo.ts:42:match" }] },
    false,
    tagTheme,
    120,
    "compact",
  );
  const findLines = renderSpecializedExpandedResult(
    { toolCallId: "win-find", toolName: "find", args: { pattern: "*" }, status: "done", isError: false },
    { isError: false, content: [{ type: "text", text: "subdir\\\nfile.txt" }] },
    false,
    tagTheme,
    120,
    "compact",
  );
  check(
    "tool-format 支持 Windows grep 盘符冒号切片与 find 反斜杠目录高亮",
    Boolean(grepLines && findLines) &&
      grepLines.includes("    <accent>C:\\repo\\src\\foo.ts</accent><dim>:42:</dim><toolOutput>match</toolOutput>") &&
      findLines.includes("    <accent>subdir\\</accent>") &&
      findLines.includes("    <toolOutput>file.txt</toolOutput>"),
    JSON.stringify({ grepLines, findLines }),
  );
}

rmSync(tmpSubStage, { recursive: true, force: true });
console.log(failures ? `\nFAIL: ${failures} 项未通过` : "\nPASS: 无边框转录状态与同步启动契约");
process.exit(failures ? 1 : 0);
