import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	AssistantMessageComponent,
	CustomMessageComponent,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
	type Theme,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
	Container,
	Markdown,
	Spacer,
	TuiAltScreen,
	getOsc8LinkAtColumn,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { installPrototypePatch, type PrototypePatchRegistration } from "./editor/prototype-patch-registry.js";
import {
	assistantMessageKey,
	errorAffixKey,
	extractThinkingBlocks,
	firstNonEmptyLine,
	formatGroupSummary,
	formatThoughtBody,
	formatThoughtHeader,
	formatToolResultLines,
	normalizeTranscriptMode,
	thinkingSignature,
	TranscriptTimeline,
	type ToolResultLike,
	type TranscriptFoldMode,
} from "./transcript-state.js";
import {
	gapRowsAfterBlock,
	renderSpacedList,
	themedInlineContext,
	type EmphasisTheme,
	type InlineStyleContext,
	type InlineToken,
	type MarkdownListToken,
} from "./transcript/markdown-polish.js";
import { NestedTools } from "./transcript/nested-tools.js";
import { themeBold, themeFg } from "./transcript/shell-highlight.js";
import {
	formatCleanToolRow,
	formatCompactCallHeader,
	formatCompactResultSummaryLine,
	renderExpandedBashCommandLines,
	renderSpecializedExpandedResult,
	supportsSpecializedExpandedResult,
} from "./transcript/tool-format.js";
import type {
	SubagentInspectTarget,
	SubagentThemeLike,
	SubagentTranscriptBridge,
} from "./subagents/types.js";

/**
 * 自研无边框转录折叠层：接管思考块、工具分组、三档折叠模式（clean / compact / full）、
 * 嵌套工具树、相邻重复错误合并与全屏点击微抖容错（部分设计改编自 pi-pretty-tui@0.3.7, MIT, Copyright (c) 2026 Kainan Yang）。
 *
 * 边界契约（DEC-PI-UI-CONTRACT-001）：
 * - TUI-only：仅在 ctx.mode === "tui" 的 session_start 中启用；RPC/headless 零副作用。
 * - 只读返回安全：绝不原地修改 predecessor / Container 返回的 readonly string[]。
 * - 不注册 registerTool，不轮询定时器；全部事件驱动并在 session_shutdown 干净卸载原型补丁。
 */

interface MouseEventLike {
	type?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	button?: string | number;
	release?: boolean;
}

interface AssistantReceiverLike {
	lastMessage?: unknown;
	isStreaming?: boolean;
	hideThinkingBlock?: boolean;
	invalidate?: () => void;
}

interface ComponentLike {
	render(width: number): string[];
	invalidate(): void;
	handleMouse?(event: unknown): unknown;
}

interface ThoughtCacheEntry {
	signature: string;
	rawMessage: unknown;
	filteredMessage: Record<string, unknown>;
	thinkingText: string;
	thinkingLines: number;
	hasThinking: boolean;
	hasVisibleText: boolean;
	hasToolCalls: boolean;
	streaming: boolean;
}

interface ErrorTimelineEntry {
	kind: "error" | "break";
	order: number;
	ref?: WeakRef<object>;
	key?: string;
	errorText?: string;
}

interface FoldController {
	getMode: () => TranscriptFoldMode;
	setMode: (mode: TranscriptFoldMode, ctx?: ExtensionContext) => boolean;
}

const CONFIG_FILE = "agent-skills-ui.json";
const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";
const BOTTOM_COLLAPSE_LABEL = "  [↑ Collapse]";

let activeFoldController: FoldController | undefined;

function uiConfigPath(): string {
	return join(getAgentDir(), CONFIG_FILE);
}

function readTranscriptModeFromDisk(): TranscriptFoldMode {
	try {
		const raw = JSON.parse(readFileSync(uiConfigPath(), "utf8")) as { transcriptMode?: unknown };
		return normalizeTranscriptMode(raw?.transcriptMode);
	} catch {
		return "clean";
	}
}

function writeTranscriptModeToDisk(mode: TranscriptFoldMode): void {
	const path = uiConfigPath();
	let current: Record<string, unknown> = {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			current = parsed as Record<string, unknown>;
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
			throw error;
		}
	}
	mkdirSync(dirname(path), { recursive: true });
	const tmpPath = `${path}.${process.pid}.tmp`;
	try {
		writeFileSync(tmpPath, `${JSON.stringify({ ...current, transcriptMode: mode }, null, 2)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
		renameSync(tmpPath, path);
	} catch (error) {
		try {
			rmSync(tmpPath, { force: true });
		} catch {
			// 忽略临时文件清理异常
		}
		throw error;
	}
}

export function getTranscriptMode(): TranscriptFoldMode {
	return activeFoldController ? activeFoldController.getMode() : readTranscriptModeFromDisk();
}

export function setTranscriptMode(mode: TranscriptFoldMode, ctx?: ExtensionContext): boolean {
	if (activeFoldController) return activeFoldController.setMode(mode, ctx);
	try {
		writeTranscriptModeToDisk(mode);
		return true;
	} catch (error) {
		ctx?.ui?.notify?.(
			`无法保存 transcriptMode：${error instanceof Error ? error.message : String(error)}`,
			"warning",
		);
		return false;
	}
}

const FOLD_MODE_OPTIONS: ReadonlyArray<{ mode: TranscriptFoldMode; label: string }> = [
	{ mode: "clean", label: "Clean — 思考与工具按轮次分组折叠" },
	{ mode: "compact", label: "Compact — 每个工具独立两行摘要，思考带首行预览" },
	{ mode: "full", label: "Full — 默认展开完整工具详情与思考正文" },
];

export async function handleTranscriptFoldCommand(ctx: ExtensionContext, rawArgs: string): Promise<void> {
	let requested = rawArgs.trim().toLowerCase();
	if (!requested && ctx.hasUI && typeof ctx.ui.select === "function") {
		const current = getTranscriptMode();
		const items = FOLD_MODE_OPTIONS.map(
			(item) => `${item.label}${item.mode === current ? " (current)" : ""}`,
		);
		const picked = await ctx.ui.select("Transcript fold mode", items);
		if (!picked) return;
		const matched = FOLD_MODE_OPTIONS.find((item) => picked.toLowerCase().startsWith(item.mode));
		if (!matched) return;
		requested = matched.mode;
	} else if (!requested) {
		requested = "status";
	}

	if (requested === "status") {
		ctx.ui.notify(`Transcript fold mode: ${getTranscriptMode()}`, "info");
		return;
	}
	if (requested !== "clean" && requested !== "compact" && requested !== "full") {
		ctx.ui.notify("用法：/fold [clean|compact|full|status]", "error");
		return;
	}
	const saved = setTranscriptMode(requested, ctx);
	if (saved) {
		ctx.ui.notify(`Transcript fold mode: ${requested}`, "info");
	}
}

function isLeftMouseEvent(ev: MouseEventLike | undefined): boolean {
	return Boolean(ev && (ev.button === undefined || ev.button === "left" || ev.button === 0));
}

function clampLine(line: string, width: number, ellipsis = "…"): string {
	return truncateToWidth(line, Math.max(1, Math.floor(width)), ellipsis);
}

function renderCollapseHint(theme: Theme | undefined, width: number): string {
	return clampLine(theme ? theme.fg("dim", BOTTOM_COLLAPSE_LABEL) : BOTTOM_COLLAPSE_LABEL, width);
}

function indentAndWrapLines(lines: readonly string[], width: number): string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	const innerWidth = Math.max(1, safeWidth - 2);
	const out: string[] = [];
	for (const raw of lines) {
		const wrapped = wrapTextWithAnsi(raw, innerWidth);
		if (wrapped.length === 0) {
			out.push("");
			continue;
		}
		for (const segment of wrapped) {
			const line = visibleWidth(segment) === 0 ? "" : `  ${segment}`;
			out.push(truncateToWidth(line, safeWidth, ""));
		}
	}
	return out;
}

function colorGroupSummary(summary: string, theme: Theme | undefined): string {
	if (!summary) return summary;
	const collapsedDone = summary.includes("▸") && summary.startsWith("●");
	if (summary.startsWith("◐ ")) {
		return `${themeFg(theme, "accent", "◐ ")}${themeFg(theme, "accent", themeBold(theme, summary.slice(2)))}`;
	}
	if (summary.startsWith("✗ ")) {
		return `${themeFg(theme, "error", "✗ ")}${themeFg(theme, "error", themeBold(theme, summary.slice(2)))}`;
	}
	if (summary.startsWith("● ")) {
		const role = collapsedDone ? "dim" : "toolTitle";
		return `${themeFg(theme, role, "● ")}${themeFg(theme, role, collapsedDone ? summary.slice(2) : themeBold(theme, summary.slice(2)))}`;
	}
	return themeFg(theme, "toolTitle", summary);
}

function colorThoughtHeader(rawHeader: string, theme: Theme | undefined): string {
	if (!theme) return rawHeader;
	if (rawHeader.startsWith("◇ ")) {
		return `${themeFg(theme, "mdLink", "◇ ")}${theme.fg("thinkingText", theme.italic(rawHeader.slice(2)))}`;
	}
	return theme.fg("thinkingText", theme.italic(rawHeader));
}

function forwardMouseWithoutBodyCollapse(
	target: ComponentLike | undefined,
	event: unknown,
	blockBodyClick: boolean,
): unknown {
	const delegated = target?.handleMouse?.(event);
	if (delegated !== undefined) return delegated;
	const ev = event as MouseEventLike | undefined;
	// 展开态下正文行的左键点击不交给外层 MouseRegion，避免单个工具自行收起与同组失步。
	if (blockBodyClick && isLeftMouseEvent(ev) && ev?.type === "click") {
		return { handled: true };
	}
	return undefined;
}

function isPureErrorAssistantMessage(message: unknown): boolean {
	if (!message || typeof message !== "object") return false;
	const msg = message as { stopReason?: unknown; content?: unknown };
	if (msg.stopReason !== "error") return false;
	const content = Array.isArray(msg.content) ? msg.content : [];
	return !content.some(
		(item) =>
			item &&
			typeof item === "object" &&
			((item as { type?: unknown }).type === "toolCall" ||
				(item as { type?: unknown }).type === "thinking" ||
				((item as { type?: unknown }).type === "text" &&
					typeof (item as { text?: unknown }).text === "string" &&
					(item as { text: string }).text.length > 0)),
	);
}

function hasSemanticAssistantPayload(message: unknown): boolean {
	if (!message || typeof message !== "object") return false;
	const msg = message as { stopReason?: unknown; content?: unknown };
	if (typeof msg.stopReason === "string" && msg.stopReason !== "error") return true;
	const content = Array.isArray(msg.content) ? msg.content : [];
	return content.some(
		(item) =>
			item &&
			typeof item === "object" &&
			((item as { type?: unknown }).type === "toolCall" ||
				(item as { type?: unknown }).type === "thinking" ||
				((item as { type?: unknown }).type === "text" &&
					typeof (item as { text?: unknown }).text === "string" &&
					(item as { text: string }).text.trim().length > 0)),
	);
}

function extractPureErrorText(message: unknown): string {
	const msg = message as { errorMessage?: unknown; stopReason?: unknown } | undefined;
	const raw = typeof msg?.errorMessage === "string" ? msg.errorMessage.trim() : "";
	return raw || "Unknown error";
}

function isControlLineAtPoint(rawLine: string, localX: number): boolean {
	if (!rawLine || localX < 0) return false;
	const line = stripTerminalSequences(rawLine);
	const summaryMatch = /(?:●|✗|◐)\s+(?:Done|Running)\([^)]*\)/.exec(line);
	if (summaryMatch) {
		const start = visibleWidth(line.slice(0, summaryMatch.index));
		if (localX >= start && localX < start + visibleWidth(summaryMatch[0])) return true;
	}
	const thoughtMatch = /◇\s+(?:Thought|Thinking)/.exec(line);
	if (thoughtMatch) {
		const start = visibleWidth(line.slice(0, thoughtMatch.index));
		if (localX >= start && localX < visibleWidth(line)) return true;
	}
	const errMatch = /✕\s+Error\b/.exec(line);
	if (errMatch) {
		const start = visibleWidth(line.slice(0, errMatch.index));
		if (localX >= start && localX < visibleWidth(line)) return true;
	}
	const collapseMatch = /(?:\[↑ Collapse\]|▴ 收起思考|\[Collapse\]|\[×\d+\]|\[查看 ↗\]|\[打开详情 ↗\]|\[查看详情 ↗\])/.exec(line);
	if (collapseMatch) {
		const start = visibleWidth(line.slice(0, collapseMatch.index));
		if (localX >= start && localX < start + visibleWidth(collapseMatch[0])) return true;
	}
	return /^\s*(?:●|✓|✗|◐|◈|├─|└─|└)\s+/.test(line);
}

export function installTranscript(pi: ExtensionAPI, options?: { subagents?: SubagentTranscriptBridge }): void {
	const subagents = options?.subagents;
	const timeline = new TranscriptTimeline();
	const nestedTools = new NestedTools();
	let tuiActive = false;
	let hostPhase: "pending" | "tui" | "inactive" = "pending";
	let activeCtx: ExtensionContext | undefined;
	let currentMode: TranscriptFoldMode = readTranscriptModeFromDisk();
	let modeEpoch = 0;
	let runStreaming = false;
	let patchCleanups: PrototypePatchRegistration[] = [];

	const thoughtCaches = new WeakMap<object, ThoughtCacheEntry>();
	const thoughtExpandedOverrides = new WeakMap<
		object,
		{ modeEpoch: number; globalHidden: boolean; expanded: boolean }
	>();
	const thoughtRowRanges = new WeakMap<object, { startRow: number; endRow: number }>();
	const assistantZones = new WeakMap<
		object,
		{
			headerRow?: number;
			thoughtStartRow?: number;
			thoughtEndRow?: number;
			bottomCollapseRow?: number;
			activityHeight: number;
			groupId?: string;
			memberId?: string;
			subagentRows?: Map<number, SubagentInspectTarget>;
		}
	>();
	const errorDisclosureRows = new WeakMap<object, { startRow: number; endRow: number }>();
	const notifyBarsByComponent = new WeakMap<object, ComponentLike>();
	const componentHitTests = new WeakMap<object, (localY: number) => boolean>();
	let expandedErrorRuns = new WeakSet<object>();
	const assistantSeen = new WeakSet<object>();
	const assistantRefs = new Set<WeakRef<object>>();
	const assistantBodyMarkdown = new WeakSet<object>();
	let renderDepth = 0;
	let transcriptMarkdownDepth = 0;
	let headingDepth = 0;
	const invalidatingGroups = new Set<string>();
	const MARKDOWN_BULLET_WRAPPED = Symbol("agent-skills.markdown-bullet-wrapped");

	const withTranscriptMarkdown = <T>(fn: () => T): T => {
		transcriptMarkdownDepth += 1;
		try {
			return fn();
		} finally {
			transcriptMarkdownDepth -= 1;
		}
	};

	const registerBodyMarkdown = (receiver: unknown) => {
		const children = (receiver as { contentContainer?: { children?: unknown[] } } | null)?.contentContainer?.children;
		if (!Array.isArray(children)) return;
		for (const child of children) {
			if (child instanceof Markdown && !(child as { defaultTextStyle?: unknown }).defaultTextStyle) {
				assistantBodyMarkdown.add(child);
			}
		}
	};

	let componentOrders = new WeakMap<object, number>();
	let pureErrorComponents = new WeakSet<object>();
	let pureErrorCount = 0;
	let pureErrorMeta = new WeakMap<object, { key: string; errorText: string }>();
	let errorParentContainer = new WeakMap<object, { children?: unknown[] }>();
	let timelineSeq = 0;
	let errorTimeline: ErrorTimelineEntry[] = [];
	let updatingErrorHead = false;

	const groupInvalidators = new Map<string, Map<string, () => void>>();
	const groupAssistantInvalidators = new Map<string, Map<string, WeakRef<object>>>();
	const allToolInvalidators = new Map<string, () => void>();
	const lastHostExpandedByCall = new Map<string, boolean>();
	const upstreamCallComponents = new Map<string, ComponentLike>();
	const upstreamResultComponents = new Map<string, ComponentLike>();
	const callRowMeta = new Map<
		string,
		{
			headerRow?: number;
			toolRow?: number;
			toolEndRow?: number;
			bottomCollapseRow?: number;
			subagentRows?: Map<number, SubagentInspectTarget>;
			subagentAction?: SubagentInspectTarget;
		}
	>();
	const resultBottomCollapseRows = new Map<string, number>();
	const subagentCallIds = new Set<string>();
	const resultSubagentTargets = new Map<string, SubagentInspectTarget>();
	let unsubSubagents: (() => void) | undefined;

	const trackAssistant = (receiver: object) => {
		if (assistantSeen.has(receiver)) return;
		assistantSeen.add(receiver);
		assistantRefs.add(new WeakRef(receiver));
	};

	const appendCleanSubagentRows = (
		group: NonNullable<ReturnType<TranscriptTimeline["getGroupForCall"]>>,
		theme: unknown,
		width: number,
		out: string[],
	): Map<number, SubagentInspectTarget> => {
		const subagentRows = new Map<number, SubagentInspectTarget>();
		if (!subagents) return subagentRows;
		for (const gItem of group.items) {
			if (!subagents.isLaunchTool(gItem.toolName, gItem.args)) continue;
			const run = subagents.resolveForCall(gItem.toolCallId, gItem.toolName, gItem.args);
			subagentRows.set(out.length, { taskId: run?.id, toolCallId: gItem.toolCallId });
			out.push(
				subagents.renderCompactRow(
					run,
					gItem.toolName,
					gItem.args,
					theme as SubagentThemeLike | undefined,
					width,
					{ indent: "  ", includeInspectHint: true },
				),
			);
		}
		return subagentRows;
	};

	const registerAssistantInGroup = (groupId: string, memberId: string, receiver: object) => {
		let bucket = groupAssistantInvalidators.get(groupId);
		if (!bucket) {
			bucket = new Map();
			groupAssistantInvalidators.set(groupId, bucket);
		}
		bucket.set(memberId, new WeakRef(receiver));
	};

	const invalidateAllAssistants = () => {
		for (const ref of assistantRefs) {
			const obj = ref.deref() as AssistantReceiverLike | undefined;
			if (!obj) {
				assistantRefs.delete(ref);
				continue;
			}
			try {
				obj.invalidate?.();
			} catch {
				// 忽略已卸载组件
			}
		}
	};

	const registerInvalidator = (groupId: string, toolCallId: string, fn: () => void) => {
		allToolInvalidators.set(toolCallId, fn);
		let bucket = groupInvalidators.get(groupId);
		if (!bucket) {
			bucket = new Map();
			groupInvalidators.set(groupId, bucket);
		}
		bucket.set(toolCallId, fn);
	};

	const invalidateTool = (toolCallId: string) => {
		const fn = allToolInvalidators.get(toolCallId);
		if (!fn) return;
		try {
			fn();
		} catch {
			// 已卸载组件允许跳过
		}
	};

	const invalidateGroup = (
		groupId: string,
		exclude?: { assistant?: object; toolCallId?: string },
	) => {
		if (renderDepth > 0) {
			activeCtx?.ui?.requestRender?.();
			return;
		}
		if (invalidatingGroups.has(groupId)) return;
		invalidatingGroups.add(groupId);
		try {
			const bucket = groupInvalidators.get(groupId);
			if (bucket) {
				for (const [callId, fn] of bucket.entries()) {
					if (exclude?.toolCallId && callId === exclude.toolCallId) continue;
					try {
						fn();
					} catch {
						// 已卸载组件允许跳过，下一次渲染会自清理。
					}
				}
			}
			const assistantBucket = groupAssistantInvalidators.get(groupId);
			if (assistantBucket) {
				for (const [memberId, ref] of assistantBucket.entries()) {
					const obj = ref.deref() as AssistantReceiverLike | undefined;
					if (!obj) {
						assistantBucket.delete(memberId);
						continue;
					}
					if (exclude?.assistant && obj === exclude.assistant) continue;
					try {
						obj.invalidate?.();
					} catch {
						// 忽略已卸载组件
					}
				}
			}
		} finally {
			invalidatingGroups.delete(groupId);
		}
	};

	const invalidateAllTools = () => {
		for (const fn of allToolInvalidators.values()) {
			try {
				fn();
			} catch {
				// 忽略已卸载工具组件
			}
		}
	};

	const appendTimelineBreak = () => {
		const last = errorTimeline[errorTimeline.length - 1];
		if (!last || last.kind === "break") return;
		errorTimeline.push({ kind: "break", order: ++timelineSeq });
	};

	const assignComponentOrder = (receiver: object): number => {
		let order = componentOrders.get(receiver);
		if (order === undefined) {
			order = ++timelineSeq;
			componentOrders.set(receiver, order);
		}
		return order;
	};

	const removeErrorEntry = (receiver: object) => {
		pureErrorComponents.delete(receiver);
		pureErrorMeta.delete(receiver);
		const idx = errorTimeline.findIndex((entry) => entry.kind === "error" && entry.ref?.deref() === receiver);
		if (idx >= 0) errorTimeline.splice(idx, 1);
	};

	const insertTimelineEntry = (entry: ErrorTimelineEntry) => {
		const existingIdx = entry.ref
			? errorTimeline.findIndex((item) => item.kind === "error" && item.ref?.deref() === entry.ref?.deref())
			: -1;
		if (existingIdx >= 0) {
			errorTimeline[existingIdx] = entry;
			return;
		}
		let insertAt = errorTimeline.length;
		while (insertAt > 0 && errorTimeline[insertAt - 1]!.order > entry.order) insertAt -= 1;
		errorTimeline.splice(insertAt, 0, entry);
	};

	const isSpacerSibling = (child: unknown): boolean =>
		child instanceof Spacer || (child as { constructor?: { name?: string } } | null)?.constructor?.name === "Spacer";

	const isPureErrorSibling = (child: unknown, key: string): child is object => {
		if (!child || typeof child !== "object") return false;
		const meta = pureErrorMeta.get(child);
		return Boolean(meta && meta.key === key && pureErrorComponents.has(child));
	};

	const getErrorRunFor = (receiver: object): { hidden: boolean; entries: Array<{ comp: object; errorText: string }> } => {
		const parent = errorParentContainer.get(receiver);
		const targetMeta = pureErrorMeta.get(receiver);
		if (parent && Array.isArray(parent.children) && targetMeta) {
			const kids = parent.children;
			const idx = kids.indexOf(receiver);
			if (idx >= 0) {
				let start = idx;
				for (let k = idx - 1; k >= 0; k -= 1) {
					const sibling = kids[k];
					if (isSpacerSibling(sibling)) continue;
					if (isPureErrorSibling(sibling, targetMeta.key)) {
						start = k;
						continue;
					}
					break;
				}
				if (start < idx) return { hidden: true, entries: [] };
				const entries: Array<{ comp: object; errorText: string }> = [
					{ comp: receiver, errorText: targetMeta.errorText },
				];
				for (let k = idx + 1; k < kids.length; k += 1) {
					const sibling = kids[k];
					if (isSpacerSibling(sibling)) continue;
					if (isPureErrorSibling(sibling, targetMeta.key)) {
						entries.push({ comp: sibling, errorText: pureErrorMeta.get(sibling)!.errorText });
						continue;
					}
					break;
				}
				return { hidden: false, entries };
			}
		}

		errorTimeline = errorTimeline.filter((entry) => entry.kind === "break" || Boolean(entry.ref?.deref()));
		const idx = errorTimeline.findIndex((entry) => entry.kind === "error" && entry.ref?.deref() === receiver);
		if (idx < 0) return { hidden: false, entries: [] };
		const target = errorTimeline[idx]!;
		let start = idx;
		while (
			start > 0 &&
			errorTimeline[start - 1]!.kind === "error" &&
			errorTimeline[start - 1]!.key === target.key
		) {
			start -= 1;
		}
		if (start < idx) return { hidden: true, entries: [] };
		let end = idx + 1;
		while (end < errorTimeline.length && errorTimeline[end]!.kind === "error" && errorTimeline[end]!.key === target.key) {
			end += 1;
		}
		const entries = errorTimeline
			.slice(start, end)
			.map((item) => {
				const comp = item.ref?.deref();
				return comp ? { comp, errorText: item.errorText ?? "Unknown error" } : undefined;
			})
			.filter((item): item is { comp: object; errorText: string } => Boolean(item));
		return { hidden: false, entries };
	};

	const resetErrorRuns = () => {
		errorTimeline = [];
		timelineSeq = 0;
		componentOrders = new WeakMap<object, number>();
		pureErrorComponents = new WeakSet<object>();
		pureErrorCount = 0;
		pureErrorMeta = new WeakMap<object, { key: string; errorText: string }>();
		errorParentContainer = new WeakMap<object, { children?: unknown[] }>();
	};

	const clearTransientState = () => {
		groupInvalidators.clear();
		groupAssistantInvalidators.clear();
		allToolInvalidators.clear();
		lastHostExpandedByCall.clear();
		upstreamCallComponents.clear();
		upstreamResultComponents.clear();
		callRowMeta.clear();
		resultBottomCollapseRows.clear();
		resultSubagentTargets.clear();
		subagentCallIds.clear();
		expandedErrorRuns = new WeakSet<object>();
		resetErrorRuns();
	};

	const syncSubagentCallIdsFromTimeline = () => {
		if (!subagents) return;
		for (const grp of timeline.getAllGroups()) {
			for (const item of grp.items) {
				if (subagents.isSubagentTool(item.toolName, item.args)) subagentCallIds.add(item.toolCallId);
			}
		}
	};

	const collapseWholeGroup = (groupId: string, expandedByHost: boolean) => {
		if (expandedByHost) {
			if (activeCtx?.ui?.getToolsExpanded?.()) {
				activeCtx.ui.setToolsExpanded(false);
				const stillExpanded = Boolean(activeCtx.ui.getToolsExpanded?.());
				timeline.collapseGroup(groupId, stillExpanded);
				invalidateGroup(groupId);
				return { handled: true, render: true };
			}
			// 独立 ToolExecutionComponent.setExpanded(true) 未经 InteractiveMode 时，记为显式收起并交还外层 MouseRegion 切换。
			timeline.collapseGroup(groupId, true);
			return undefined;
		}
		timeline.collapseGroup(groupId, false);
		invalidateGroup(groupId);
		return { handled: true, render: true };
	};

	const removePatches = () => {
		for (const cleanup of patchCleanups.splice(0)) {
			try {
				cleanup();
			} catch {
				// 不因单个卸载失败阻塞其余还原。
			}
		}
	};

	const readThoughtExpanded = (receiver: object, globalHide: boolean): boolean => {
		const override = thoughtExpandedOverrides.get(receiver);
		if (override && override.modeEpoch !== modeEpoch) {
			thoughtExpandedOverrides.delete(receiver);
		}
		const current = thoughtExpandedOverrides.get(receiver);
		if (currentMode === "full") {
			if (!current) {
				thoughtExpandedOverrides.set(receiver, { modeEpoch, globalHidden: globalHide, expanded: true });
				return true;
			}
			if (current.globalHidden !== globalHide) {
				const expanded = !globalHide;
				thoughtExpandedOverrides.set(receiver, { modeEpoch, globalHidden: globalHide, expanded });
				return expanded;
			}
			return current.expanded;
		}
		if (!current) return !globalHide;
		if (current.globalHidden !== globalHide) {
			thoughtExpandedOverrides.delete(receiver);
			return !globalHide;
		}
		return current.expanded;
	};

	const interactiveAtPoint = (
		screen: {
			currentLayout?: { root?: unknown; primaryScrollView?: unknown };
			previousScreen?: string[];
			hasOverlay?: () => boolean;
		},
		x: number,
		y: number,
	): boolean => {
		if (screen.hasOverlay?.()) return false;
		if (typeof getOsc8LinkAtColumn === "function" && getOsc8LinkAtColumn(screen.previousScreen?.[y] ?? "", x)) {
			return false;
		}

		type LayoutRect = { x: number; y: number; width: number; height: number };
		type LayoutBoxLike = {
			rect?: LayoutRect;
			clip?: LayoutRect;
			children?: LayoutBoxLike[];
			component?: unknown;
			scrollView?: unknown;
		};
		const inRect = (rect: LayoutRect | undefined, px: number, py: number): boolean =>
			Boolean(rect && px >= rect.x && py >= rect.y && px < rect.x + rect.width && py < rect.y + rect.height);

		const rootBox = screen.currentLayout?.root as LayoutBoxLike | undefined;
		const primaryScrollView = screen.currentLayout?.primaryScrollView;
		let deepestScrollBox: LayoutBoxLike | undefined;
		let primaryBox: LayoutBoxLike | undefined;

		const scanLayout = (box: LayoutBoxLike | undefined) => {
			if (!box?.clip) return;
			if (primaryScrollView !== undefined && box.scrollView === primaryScrollView) {
				primaryBox = box;
			}
			if (box.scrollView && inRect(box.clip, x, y)) {
				deepestScrollBox = box;
			}
			for (const child of box.children ?? []) scanLayout(child);
		};
		scanLayout(rootBox);

		if (primaryScrollView !== undefined) {
			if (deepestScrollBox && deepestScrollBox.scrollView !== primaryScrollView) return false;
			if (!primaryBox || !inRect(primaryBox.clip, x, y)) return false;
		}

		const hitTestComponentTree = (comp: unknown, localY: number, width: number): boolean | undefined => {
			if (!comp || typeof comp !== "object") return undefined;
			const zone = assistantZones.get(comp);
			if (zone) {
				if (zone.headerRow === localY || zone.bottomCollapseRow === localY) return true;
				if (zone.subagentRows?.has(localY)) return true;
				if (zone.thoughtStartRow !== undefined && localY >= zone.thoughtStartRow && localY <= (zone.thoughtEndRow ?? zone.thoughtStartRow)) {
					return true;
				}
				return false;
			}
			const tRange = thoughtRowRanges.get(comp);
			if (tRange && localY >= tRange.startRow && localY <= tRange.endRow) return true;
			const eRange = errorDisclosureRows.get(comp);
			if (eRange && localY >= eRange.startRow && localY <= eRange.endRow) return true;
			const hitFn = componentHitTests.get(comp);
			if (hitFn) return hitFn(localY);

			const rec = comp as {
				getRenderShell?: () => unknown;
				selfRenderContainer?: unknown;
				selfRenderHeight?: number;
				child?: unknown;
				children?: unknown[];
				childLines?: { width?: number; children?: unknown[]; parts?: unknown[][] };
			};
			if (typeof rec.getRenderShell === "function" && rec.getRenderShell() === "self" && rec.selfRenderContainer) {
				if (localY <= 0 || localY > (rec.selfRenderHeight ?? 0)) return false;
				return hitTestComponentTree(rec.selfRenderContainer, localY - 1, width);
			}
			if (rec.child && typeof rec.child === "object" && !Array.isArray(rec.children)) {
				return hitTestComponentTree(rec.child, localY, width);
			}
			if (Array.isArray(rec.children)) {
				const cached =
					rec.childLines?.children &&
					Array.isArray(rec.childLines.parts) &&
					rec.childLines.children.length === rec.children.length
						? rec.childLines
						: undefined;
				let rowY = 0;
				const kids = cached?.children ?? rec.children;
				for (let i = 0; i < kids.length; i += 1) {
					const child = kids[i] as { render?: (w: number) => unknown[] } | undefined;
					const partHeight = cached
						? (cached.parts![i]?.length ?? 0)
						: Array.isArray(child?.render?.(Math.max(1, width)))
							? child!.render!(Math.max(1, width)).length
							: 0;
					if (localY >= rowY && localY < rowY + partHeight) {
						return hitTestComponentTree(child, localY - rowY, width) ?? false;
					}
					rowY += partHeight;
				}
				return false;
			}
			return undefined;
		};

		const visitBox = (box: LayoutBoxLike | undefined): boolean | undefined => {
			if (!box?.rect || !box.clip || !inRect(box.clip, x, y)) return undefined;
			for (let i = (box.children?.length ?? 0) - 1; i >= 0; i -= 1) {
				const childRes = visitBox(box.children![i]);
				if (childRes !== undefined) return childRes;
			}
			return hitTestComponentTree(box.component, y - box.rect.y, box.rect.width);
		};

		const treeResult = visitBox(primaryBox ?? rootBox);
		if (treeResult !== undefined) return treeResult;

		const rawLine = screen.previousScreen?.[y] ?? "";
		const activeClip = primaryBox?.clip ?? rootBox?.clip;
		if (activeClip) {
			const clippedLine = sliceByColumn(rawLine, activeClip.x, activeClip.width, false);
			return isControlLineAtPoint(clippedLine, x - activeClip.x);
		}
		return isControlLineAtPoint(rawLine, x);
	};

	const installAssistantPatches = () => {
		removePatches();
		const customProto = CustomMessageComponent?.prototype as unknown as Record<string, unknown> | undefined;
		if (customProto && typeof customProto.rebuild === "function") {
			patchCleanups.push(
				installPrototypePatch(
					customProto,
					"rebuild",
					"transcript-subagent-notify",
					({ predecessor, receiver, args }) => {
						const res = predecessor.apply(receiver, args);
						const rec = receiver as {
							message?: { customType?: unknown; details?: unknown; timestamp?: unknown };
							timestamp?: unknown;
							addChild?: (child: unknown) => void;
							removeChild?: (child: unknown) => void;
						};
						const prevBar = notifyBarsByComponent.get(receiver);
						if (prevBar) {
							notifyBarsByComponent.delete(receiver);
							rec.removeChild?.(prevBar);
						}
						if (!tuiActive || !subagents || rec.message?.customType !== "subagent-notify") {
							return res;
						}
						const rawTs = rec.message.timestamp ?? rec.timestamp;
						const tsIso =
							typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0
								? new Date(rawTs).toISOString()
								: typeof rawTs === "string" && rawTs.trim()
									? rawTs.trim()
									: undefined;
						const runs = subagents.ingestNotifyDetails?.(rec.message.details, tsIso) ?? [];
						if (runs.length === 0 || typeof rec.addChild !== "function") return res;
						const notifyBar: ComponentLike = {
							invalidate() {},
							render: (width: number) => {
								const safeW = Math.max(8, width);
								const theme = activeCtx?.ui?.theme;
								return runs.map((run) =>
									subagents.renderCompactRow(run, "subagent", {}, theme as SubagentThemeLike | undefined, safeW, {
										indent: "  ",
										includeInspectHint: true,
									}),
								);
							},
							handleMouse(event: unknown) {
								const ev = event as MouseEventLike | undefined;
								if (!isLeftMouseEvent(ev) || ev?.y === undefined || ev.y < 0 || ev.y >= runs.length) return undefined;
								if (ev.type === "press") return { handled: true };
								if (ev.type === "click") {
									const targetRun = runs[ev.y];
									if (targetRun) void subagents.openViewer({ taskId: targetRun.id });
									return { handled: true };
								}
								return undefined;
							},
						};
						componentHitTests.set(notifyBar, (localY) => localY >= 0 && localY < runs.length);
						notifyBarsByComponent.set(receiver, notifyBar);
						rec.addChild(notifyBar);
						return res;
					},
				),
			);
		}
		const proto = AssistantMessageComponent.prototype as unknown as Record<string, unknown>;
		if (!proto || typeof proto.updateContent !== "function" || typeof proto.render !== "function") return;

		patchCleanups.push(
			installPrototypePatch(
				proto,
				"updateContent",
				"transcript-assistant-update-content",
				({ predecessor, receiver, args }) => {
					const rawMessage = args[0];
					if (!tuiActive || !rawMessage || typeof rawMessage !== "object") {
						return predecessor.apply(receiver, args);
					}
					trackAssistant(receiver);
					readThoughtExpanded(receiver, (receiver as AssistantReceiverLike).hideThinkingBlock !== false);
					const isStreaming =
						typeof args[1] === "boolean"
							? args[1]
							: Boolean((receiver as AssistantReceiverLike).isStreaming);
					const order = assignComponentOrder(receiver);

					if (!isStreaming && isPureErrorAssistantMessage(rawMessage)) {
						const errText = extractPureErrorText(rawMessage);
						const key = errorAffixKey(errText);
						if (!pureErrorComponents.has(receiver)) {
							pureErrorComponents.add(receiver);
							pureErrorCount += 1;
						}
						pureErrorMeta.set(receiver, { key, errorText: errText });
						insertTimelineEntry({
							kind: "error",
							order,
							ref: new WeakRef(receiver),
							key,
							errorText: errText,
						});
						const run = getErrorRunFor(receiver);
						let headComp: AssistantReceiverLike | undefined;
						if (run.hidden) {
							const myIdx = errorTimeline.findIndex((item) => item.kind === "error" && item.ref?.deref() === receiver);
							let headIdx = myIdx;
							while (headIdx > 0 && errorTimeline[headIdx - 1]!.kind === "error" && errorTimeline[headIdx - 1]!.key === key) {
								headIdx -= 1;
							}
							headComp = headIdx >= 0 ? (errorTimeline[headIdx]?.ref?.deref() as AssistantReceiverLike | undefined) : undefined;
						}
						if (headComp && !updatingErrorHead) {
							updatingErrorHead = true;
							try {
								headComp.invalidate?.();
							} finally {
								updatingErrorHead = false;
							}
						}
					} else if (hasSemanticAssistantPayload(rawMessage)) {
						removeErrorEntry(receiver);
						insertTimelineEntry({ kind: "break", order });
					}

					const sig = `${thinkingSignature(rawMessage)}|S:${isStreaming ? 1 : 0}`;
					let entry = thoughtCaches.get(receiver);
					if (!entry || entry.signature !== sig) {
						const msgKey = assistantMessageKey(rawMessage);
						const openGroupIdsBefore = timeline
							.getAllGroups()
							.filter((g) => !g.settled)
							.map((g) => ({ id: g.id, count: g.memberIds.length }));
						timeline.ingestAssistantMessage(rawMessage, isStreaming);
						const thoughtGroup = timeline.getGroupForThinking(msgKey);
						if (thoughtGroup) {
							registerAssistantInGroup(thoughtGroup.id, `thinking:${msgKey}`, receiver);
						}
						for (const before of openGroupIdsBefore) {
							const nowGroup = timeline.getGroup(before.id);
							if (nowGroup && (nowGroup.settled || nowGroup.memberIds.length !== before.count)) {
								invalidateGroup(before.id, { assistant: receiver });
							}
						}
						const extracted = extractThinkingBlocks(rawMessage);
						entry = {
							signature: sig,
							rawMessage,
							filteredMessage: extracted.filteredMessage,
							thinkingText: extracted.thinkingText,
							thinkingLines: extracted.thinkingLines,
							hasThinking: extracted.hasThinking,
							hasVisibleText: extracted.hasVisibleText,
							hasToolCalls: extracted.hasToolCalls,
							streaming: isStreaming,
						};
						thoughtCaches.set(receiver, entry);
					} else {
						entry.rawMessage = rawMessage;
					}
					const nextArgs = [...args];
					nextArgs[0] = entry.filteredMessage;
					try {
						const out = predecessor.apply(receiver, nextArgs);
						registerBodyMarkdown(receiver);
						return out;
					} finally {
						// Pi 的 invalidate() / setHideThinkingBlock() 会用 this.lastMessage 重调 updateContent，
						// 还原 rawMessage 才能保证 Ctrl+T 与局部重绘不丢思考块。
						(receiver as AssistantReceiverLike).lastMessage = rawMessage;
					}
				},
			),
		);

		patchCleanups.push(
			installPrototypePatch(
				proto,
				"render",
				"transcript-assistant-render",
				({ predecessor, receiver, args }) => {
					renderDepth += 1;
					try {
						if (tuiActive && !thoughtCaches.has(receiver)) {
							const pendingMsg = (receiver as AssistantReceiverLike).lastMessage;
							if (pendingMsg && typeof pendingMsg === "object") {
								const assistant = receiver as AssistantReceiverLike & {
									contentContainer?: { invalidate?: () => void };
									updateContent?: (msg: unknown, streaming?: boolean) => void;
								};
								// 若 pre-bind 阶段已先渲染过一帧，必须连同子 Markdown.blocks 一并失效，避免同宽度复用旧未美化块。
								assistant.contentContainer?.invalidate?.();
								assistant.updateContent?.(pendingMsg, Boolean(assistant.isStreaming));
							}
						}
						const rawLines = withTranscriptMarkdown(() => predecessor.apply(receiver, args));
						if (!tuiActive || !Array.isArray(rawLines)) return rawLines;
						trackAssistant(receiver);
						const width = typeof args[0] === "number" && args[0] > 0 ? args[0] : 80;
						const state = thoughtCaches.get(receiver);
						const rawMsg = state?.rawMessage ?? (receiver as AssistantReceiverLike).lastMessage;

						if (currentMode !== "full" && isPureErrorAssistantMessage(rawMsg) && !state?.streaming) {
							const run = getErrorRunFor(receiver);
							if (run.hidden) {
								thoughtRowRanges.delete(receiver);
								assistantZones.delete(receiver);
								errorDisclosureRows.delete(receiver);
								return [];
							}
							if (run.entries.length > 1) {
								thoughtRowRanges.delete(receiver);
								assistantZones.delete(receiver);
								const theme = activeCtx?.ui?.theme;
								const expanded = expandedErrorRuns.has(receiver);
								const formatErr = (text: string, suffix = ""): string[] => {
									const head = `${themeFg(theme, "error", "✕ ")}${themeFg(theme, "error", themeBold(theme, "Error"))}${themeFg(theme, "dim", " · ")}`;
									const line = `${head}${themeFg(theme, "muted", text)}${suffix ? themeFg(theme, "dim", suffix) : ""}`;
									const safeW = Math.max(1, Math.floor(width));
									const cont = " ".repeat(Math.min(2, Math.max(0, safeW - 1)));
									const wrapped = wrapTextWithAnsi(line, Math.max(1, safeW - visibleWidth(cont)));
									return wrapped.map((row, idx) => clampLine((idx > 0 ? cont : "") + row, safeW, ""));
								};
								const out: string[] = [""];
								out.push(
									...formatErr(
										run.entries[0]!.errorText,
										expanded ? " [Collapse]" : ` [×${run.entries.length}]`,
									),
								);
								if (expanded) {
									for (const extra of run.entries.slice(1)) {
										out.push(...formatErr(extra.errorText));
									}
								}
								errorDisclosureRows.set(receiver, { startRow: 1, endRow: out.length - 1 });
								return out;
							}
							errorDisclosureRows.delete(receiver);
						} else {
							errorDisclosureRows.delete(receiver);
						}

						if (!state || !state.hasThinking) {
							thoughtRowRanges.delete(receiver);
							assistantZones.delete(receiver);
							return rawLines;
						}

						const theme = activeCtx?.ui?.theme;
						const streaming = state.streaming && runStreaming;
						const msgKey = assistantMessageKey(rawMsg);
						const memberId = `thinking:${msgKey}`;
						const group = currentMode === "clean" ? timeline.getGroupForThinking(msgKey) : undefined;
						if (group) registerAssistantInGroup(group.id, memberId, receiver);

						if (currentMode === "clean" && group && timeline.isNestedGroup(group)) {
							thoughtRowRanges.delete(receiver);
							const isAnchor = timeline.isAnchorMember(group, memberId);
							const isLast = timeline.isLastMember(group, memberId);
							const hostExpanded = Boolean(activeCtx?.ui?.getToolsExpanded?.());
							const groupExpanded =
								timeline.isGroupExpanded(group.id) ||
								(hostExpanded && !timeline.isGroupExplicitlyCollapsed(group.id));

							if (!groupExpanded) {
								if (!isAnchor) {
									assistantZones.delete(receiver);
									return rawLines;
								}
								const summary = formatGroupSummary(group, false);
								if (!summary) {
									assistantZones.delete(receiver);
									return rawLines;
								}
								const activityLines = ["", clampLine(colorGroupSummary(summary, theme as Theme | undefined), width)];
								const subagentRows = appendCleanSubagentRows(group, theme, width, activityLines);
								assistantZones.set(receiver, {
									headerRow: 1,
									activityHeight: activityLines.length,
									groupId: group.id,
									memberId,
									...(subagentRows.size > 0 ? { subagentRows } : {}),
								});
								if (rawLines.length === 0) {
									const out = [...activityLines];
									if (!state.hasToolCalls && group.items.length === 0 && out.length > 0) {
										out[0] = OSC133_ZONE_START + out[0];
										out[out.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + out[out.length - 1];
									}
									return out;
								}
								return [...activityLines, ...rawLines];
							}

							const activityLines: string[] = [];
							let headerRow: number | undefined;
							if (isAnchor) {
								const header = formatGroupSummary(group, true);
								if (header) {
									activityLines.push("");
									headerRow = activityLines.length;
									activityLines.push(clampLine(colorGroupSummary(header, theme as Theme | undefined), width));
								}
							}
							const thoughtExpanded = timeline.isThoughtExpanded(memberId);
							const thoughtStartRow = activityLines.length;
							const preview = !thoughtExpanded
								? firstNonEmptyLine(state.thinkingText, Math.max(12, Math.floor(width) - 28))
								: undefined;
							const rawHeader = formatThoughtHeader(state.thinkingLines, streaming, thoughtExpanded, preview);
							activityLines.push(clampLine(`  ${colorThoughtHeader(rawHeader, theme as Theme | undefined)}`, width));
							if (thoughtExpanded) {
								const bodyLines = formatThoughtBody(state.thinkingText, width, "    ").map((line) =>
									clampLine(theme ? theme.fg("thinkingText", theme.italic(line)) : line, width),
								);
								activityLines.push(...bodyLines);
								if (bodyLines.length >= 6) {
									activityLines.push(
										clampLine(theme ? theme.fg("dim", "    ▴ 收起思考") : "    ▴ 收起思考", width),
									);
								}
							}
							const thoughtEndRow = activityLines.length - 1;
							let bottomCollapseRow: number | undefined;
							if (!hostExpanded && isLast) {
								bottomCollapseRow = activityLines.length;
								activityLines.push(renderCollapseHint(theme as Theme | undefined, width));
							}
							assistantZones.set(receiver, {
								headerRow,
								thoughtStartRow,
								thoughtEndRow,
								bottomCollapseRow,
								activityHeight: activityLines.length,
								groupId: group.id,
								memberId,
							});
							if (rawLines.length === 0) {
								const out = [...activityLines];
								if (!state.hasToolCalls && group.items.length === 0 && out.length > 0) {
									out[0] = OSC133_ZONE_START + out[0];
									out[out.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + out[out.length - 1];
								}
								return out;
							}
							return [...activityLines, ...rawLines];
						}

						assistantZones.delete(receiver);
						const assistant = receiver as AssistantReceiverLike;
						const globalHide = assistant.hideThinkingBlock !== false;
						const expanded = readThoughtExpanded(receiver, globalHide);
						const preview =
							!expanded && currentMode === "compact"
								? firstNonEmptyLine(state.thinkingText, Math.max(12, Math.floor(width) - 26))
								: undefined;
						const rawHeader = formatThoughtHeader(state.thinkingLines, streaming, expanded, preview);
						const styledHeader = clampLine(colorThoughtHeader(rawHeader, theme as Theme | undefined), width);
						const bodyLines = expanded
							? formatThoughtBody(state.thinkingText, width).map((line) =>
									clampLine(theme ? theme.fg("thinkingText", theme.italic(line)) : line, width),
								)
							: [];
						const footerLines =
							expanded && bodyLines.length >= 6
								? [clampLine(theme ? theme.fg("dim", "  ▴ 收起思考") : "  ▴ 收起思考", width)]
								: [];
						const thoughtBlock = [styledHeader, ...bodyLines, ...footerLines];

						const copied = [...rawLines];
						// 若下文已有正文（首行通常是 Spacer(1) ""），把思考插在 row 1 以保留 row 0 给悬停复制按钮；
						// 若只有思考（如思考 + toolCall），自己补一条前置空行。
						if (copied.length === 0) {
							const out = ["", ...thoughtBlock];
							if (!state.hasToolCalls && out.length > 0) {
								out[0] = OSC133_ZONE_START + out[0];
								out[out.length - 1] = OSC133_ZONE_END + OSC133_ZONE_FINAL + out[out.length - 1];
							}
							thoughtRowRanges.set(receiver, { startRow: 1, endRow: out.length - 1 });
							return out;
						}
						const out = [copied[0] ?? "", ...thoughtBlock, ...copied.slice(1)];
						thoughtRowRanges.set(receiver, { startRow: 1, endRow: 1 + thoughtBlock.length - 1 });
						return out;
					} finally {
						renderDepth -= 1;
					}
				},
			),
		);

		if (typeof proto.handleMouse === "function") {
			patchCleanups.push(
				installPrototypePatch(
					proto,
					"handleMouse",
					"transcript-assistant-mouse",
					({ predecessor, receiver, args }) => {
						const event = args[0] as MouseEventLike | undefined;
						if (!tuiActive || !event || event.y === undefined) {
							return predecessor.apply(receiver, args);
						}
						const zone = assistantZones.get(receiver);
						if (zone && event.y >= zone.activityHeight) {
							return withTranscriptMarkdown(() =>
								predecessor.apply(receiver, [{ ...event, y: event.y! - zone.activityHeight }]),
							);
						}
						if (!isLeftMouseEvent(event)) {
							return predecessor.apply(receiver, args);
						}
						const errRange = currentMode !== "full" ? errorDisclosureRows.get(receiver) : undefined;
						if (errRange && event.y >= errRange.startRow && event.y <= errRange.endRow) {
							if (event.type === "click") {
								if (expandedErrorRuns.has(receiver)) expandedErrorRuns.delete(receiver);
								else expandedErrorRuns.add(receiver);
								return { handled: true, render: true };
							}
							return predecessor.apply(receiver, args);
						}
						if (zone && zone.groupId) {
							if (event.type !== "click") return undefined;
							const subTarget = zone.subagentRows?.get(event.y);
							if (subTarget && subagents) {
								void subagents.openViewer(subTarget);
								return { handled: true };
							}
							if (zone.headerRow === event.y || zone.bottomCollapseRow === event.y) {
								const hostExpanded = Boolean(activeCtx?.ui?.getToolsExpanded?.());
								const expanded =
									timeline.isGroupExpanded(zone.groupId) ||
									(hostExpanded && !timeline.isGroupExplicitlyCollapsed(zone.groupId));
								if (expanded) {
									return collapseWholeGroup(zone.groupId, hostExpanded) ?? { handled: true, render: true };
								}
								timeline.expandGroup(zone.groupId);
								invalidateGroup(zone.groupId);
								return { handled: true, render: true };
							}
							if (
								zone.memberId &&
								zone.thoughtStartRow !== undefined &&
								event.y >= zone.thoughtStartRow &&
								event.y <= (zone.thoughtEndRow ?? zone.thoughtStartRow)
							) {
								timeline.toggleThought(zone.memberId);
								invalidateGroup(zone.groupId);
								return { handled: true, render: true };
							}
							return undefined;
						}
						const range = thoughtRowRanges.get(receiver);
						if (range === undefined || event.y < range.startRow || event.y > range.endRow) {
							return predecessor.apply(receiver, args);
						}
						// 不拦截 press，保证按住拖动可划词复制；原地松手 click 时直接折叠/展开。
						if (event.type === "click") {
							const assistant = receiver as AssistantReceiverLike;
							const globalHide = assistant.hideThinkingBlock !== false;
							const current = readThoughtExpanded(receiver, globalHide);
							thoughtExpandedOverrides.set(receiver, {
								modeEpoch,
								globalHidden: globalHide,
								expanded: !current,
							});
							return { handled: true, render: true };
						}
						return predecessor.apply(receiver, args);
					},
				),
			);
		}

		const mdProto = Markdown?.prototype as unknown as Record<string, unknown> | undefined;
		if (
			mdProto &&
			typeof mdProto.renderToken === "function" &&
			typeof mdProto.renderList === "function" &&
			typeof mdProto.renderInlineTokens === "function"
		) {
			patchCleanups.push(
				installPrototypePatch(
					mdProto,
					"renderToken",
					"transcript-markdown-token",
					({ predecessor, receiver, args }) => {
						if (!tuiActive || transcriptMarkdownDepth <= 0) {
							return predecessor.apply(receiver, args);
						}
						const token = args[0] as { type?: string } | undefined;
						const nextTokenType = typeof args[2] === "string" ? args[2] : undefined;
						const isHeading = token?.type === "heading";
						if (isHeading) headingDepth += 1;
						let lines: unknown;
						try {
							lines = predecessor.apply(receiver, args);
						} finally {
							if (isHeading) headingDepth -= 1;
						}
						if (!Array.isArray(lines)) return lines as string[];
						const extra = gapRowsAfterBlock(token?.type, nextTokenType);
						return extra.length > 0 ? [...lines, ...extra] : (lines as string[]);
					},
				),
			);

			patchCleanups.push(
				installPrototypePatch(
					mdProto,
					"renderList",
					"transcript-markdown-list",
					({ predecessor, receiver, args }) => {
						if (!tuiActive || transcriptMarkdownDepth <= 0) {
							return predecessor.apply(receiver, args);
						}
						const rec = receiver as { theme?: { listBullet?: ((marker: string) => string) & { [MARKDOWN_BULLET_WRAPPED]?: boolean } } };
						const themeObj = rec?.theme;
						const origBullet = themeObj?.listBullet;
						const shouldWrapBullet = Boolean(themeObj && typeof origBullet === "function" && !origBullet[MARKDOWN_BULLET_WRAPPED]);
						if (shouldWrapBullet && themeObj && origBullet) {
							const wrappedBullet = ((marker: string) => origBullet.call(themeObj, marker.replace(/^- /, "• "))) as ((
								marker: string,
							) => string) & { [MARKDOWN_BULLET_WRAPPED]?: boolean };
							wrappedBullet[MARKDOWN_BULLET_WRAPPED] = true;
							themeObj.listBullet = wrappedBullet;
						}
						try {
							const listToken = args[0] as MarkdownListToken;
							return renderSpacedList(listToken, (singleItemList) => {
								const nextArgs = [...args];
								nextArgs[0] = singleItemList;
								const res = predecessor.apply(receiver, nextArgs);
								return Array.isArray(res) ? (res as string[]) : [];
							});
						} finally {
							if (shouldWrapBullet && themeObj && origBullet) {
								themeObj.listBullet = origBullet;
							}
						}
					},
				),
			);

			patchCleanups.push(
				installPrototypePatch(
					mdProto,
					"renderInlineTokens",
					"transcript-markdown-inline",
					({ predecessor, receiver, args }) => {
						const theme = activeCtx?.ui?.theme;
						if (
							!tuiActive ||
							transcriptMarkdownDepth <= 0 ||
							headingDepth > 0 ||
							!receiver ||
							typeof receiver !== "object" ||
							!assistantBodyMarkdown.has(receiver) ||
							typeof theme?.fg !== "function"
						) {
							return predecessor.apply(receiver, args);
						}
						const tokens = (Array.isArray(args[0]) ? args[0] : []) as InlineToken[];
						const rec = receiver as { getDefaultInlineStyleContext?: () => InlineStyleContext };
						const baseCtx = (args[1] as InlineStyleContext | undefined) ?? rec.getDefaultInlineStyleContext?.();
						if (!baseCtx) return predecessor.apply(receiver, args);
						const nextArgs = [...args];
						nextArgs[1] = themedInlineContext(tokens, baseCtx, theme as unknown as EmphasisTheme);
						return predecessor.apply(receiver, nextArgs);
					},
				),
			);
		}

		const containerProto = Container?.prototype as unknown as Record<string, unknown> | undefined;
		if (containerProto && typeof containerProto.render === "function") {
			patchCleanups.push(
				installPrototypePatch(
					containerProto,
					"render",
					"transcript-container-render",
					({ predecessor, receiver, args }) => {
						if (tuiActive && pureErrorCount > 0 && receiver && typeof receiver === "object") {
							const container = receiver as { children?: unknown[] };
							const kids = container.children;
							if (Array.isArray(kids)) {
								for (const child of kids) {
									if (child && typeof child === "object" && pureErrorComponents.has(child)) {
										errorParentContainer.set(child, container);
									}
								}
							}
						}
						return predecessor.apply(receiver, args);
					},
				),
			);
		}

		const altProto = TuiAltScreen?.prototype as unknown as Record<string, unknown> | undefined;
		if (
			altProto &&
			typeof altProto.handleMouseEvent === "function" &&
			typeof altProto.handleSelectionMouseEvent === "function"
		) {
			const controlPressKey = Symbol("agent-skills.transcript.control-press");
			const selectionPressKey = Symbol("agent-skills.transcript.selection-press");
			const withinTolerance = (press: { x: number; y: number }, event: { x: number; y: number }): boolean =>
				event.y === press.y && Math.abs(event.x - press.x) <= 2;
			const isUnmodifiedLeftPress = (event: { button?: number; release?: boolean }): boolean =>
				!event.release &&
				((event.button ?? 0) & (32 | 64 | 4 | 8 | 16)) === 0 &&
				((event.button ?? 0) & 3) === 0;

			patchCleanups.push(
				installPrototypePatch(
					altProto,
					"handleMouseEvent",
					"transcript-altscreen-mouse",
					({ predecessor, receiver, args }) => {
						const event = args[0] as { x?: number; y?: number; button?: number; release?: boolean } | undefined;
						if (!tuiActive || !event || typeof event.x !== "number" || typeof event.y !== "number") {
							return predecessor.apply(receiver, args);
						}
						const screen = receiver as Record<PropertyKey, unknown> & {
							mousePressTarget?: unknown;
							mouseCapture?: unknown;
						};
						if (isUnmodifiedLeftPress(event)) {
							if (interactiveAtPoint(screen as never, event.x, event.y)) {
								screen[controlPressKey] = { x: event.x, y: event.y };
							} else {
								delete screen[controlPressKey];
							}
						} else {
							const press = screen[controlPressKey] as { x: number; y: number } | undefined;
							if (press && screen.mousePressTarget && !screen.mouseCapture) {
								if (((event.button ?? 0) & 32) !== 0 && withinTolerance(press, { x: event.x, y: event.y })) {
									return undefined;
								}
								if (event.release) {
									delete screen[controlPressKey];
									if (withinTolerance(press, { x: event.x, y: event.y })) {
										return predecessor.apply(receiver, [{ ...event, x: press.x }]);
									}
								} else {
									delete screen[controlPressKey];
								}
							}
							if (event.release || ((event.button ?? 0) & 64) !== 0) {
								delete screen[controlPressKey];
							}
						}
						return predecessor.apply(receiver, args);
					},
				),
			);

			patchCleanups.push(
				installPrototypePatch(
					altProto,
					"handleSelectionMouseEvent",
					"transcript-altscreen-selection-mouse",
					({ predecessor, receiver, args }) => {
						const event = args[0] as { x?: number; y?: number; button?: number; release?: boolean } | undefined;
						if (!tuiActive || !event || typeof event.x !== "number" || typeof event.y !== "number") {
							return predecessor.apply(receiver, args);
						}
						const screen = receiver as Record<PropertyKey, unknown>;
						const isMotion = ((event.button ?? 0) & 32) !== 0;
						if (isUnmodifiedLeftPress(event)) {
							if (interactiveAtPoint(screen as never, event.x, event.y)) {
								screen[selectionPressKey] = { x: event.x, y: event.y };
							} else {
								delete screen[selectionPressKey];
							}
							return predecessor.apply(receiver, args);
						}
						const press = screen[selectionPressKey] as { x: number; y: number } | undefined;
						if (press) {
							const tolerant = withinTolerance(press, { x: event.x, y: event.y });
							if (isMotion && tolerant) return undefined;
							if (event.release) {
								delete screen[selectionPressKey];
								if (tolerant) {
									return predecessor.apply(receiver, [{ ...event, x: press.x }]);
								}
							} else if (isMotion) {
								delete screen[selectionPressKey];
							}
						}
						return predecessor.apply(receiver, args);
					},
				),
			);
		}
	};

	const syncGroupOnToolUpsert = (
		input: Parameters<TranscriptTimeline["upsertToolCall"]>[0],
		excludeToolCallId?: string,
	) => {
		const prevGroup = timeline.getGroupForCall(input.toolCallId);
		const prevCount = prevGroup?.memberIds.length ?? -1;
		const prevSettled = prevGroup?.settled;
		const nextGroup = timeline.upsertToolCall(input);
		if (
			nextGroup &&
			(prevGroup?.id !== nextGroup.id ||
				prevCount !== nextGroup.memberIds.length ||
				prevSettled !== nextGroup.settled)
		) {
			invalidateGroup(nextGroup.id, excludeToolCallId ? { toolCallId: excludeToolCallId } : undefined);
		}
		return nextGroup;
	};

	const renderSummaryComponent = (
		toolCallId: string,
		toolName: string,
		args: unknown,
		expandedByHost: boolean,
		contextInvalidate: () => void,
		nextComponent?: ComponentLike,
		callTheme?: unknown,
	): ComponentLike => {
		const isSubagent = Boolean(subagents?.isSubagentTool(toolName, args));
		const isSubagentLaunch = Boolean(isSubagent && subagents?.isLaunchTool(toolName, args));
		if (isSubagent) subagentCallIds.add(toolCallId);
		const itemGroup = syncGroupOnToolUpsert({ toolCallId, toolName, args }, toolCallId);
		if (itemGroup) registerInvalidator(itemGroup.id, toolCallId, contextInvalidate);
		else allToolInvalidators.set(toolCallId, contextInvalidate);

		const comp: ComponentLike = {
			invalidate() {
				nextComponent?.invalidate();
			},
			handleMouse(event: unknown) {
				const ev = event as MouseEventLike | undefined;
				if (!isLeftMouseEvent(ev)) {
					return nextComponent?.handleMouse?.(event);
				}
				const group = timeline.getGroupForCall(toolCallId);
				const meta = callRowMeta.get(toolCallId);
				if (currentMode !== "clean") {
					const defaultExpanded = currentMode === "full" || expandedByHost;
					const itemExpanded = defaultExpanded
						? !timeline.isItemExplicitlyCollapsed(toolCallId)
						: timeline.isItemExpanded(toolCallId);
					if (ev?.type === "click" && ev.y === 0) {
						if (isSubagentLaunch && !itemExpanded && meta?.subagentAction && subagents) {
							void subagents.openViewer(meta.subagentAction);
							return { handled: true };
						}
						timeline.toggleItem(toolCallId, defaultExpanded);
						invalidateTool(toolCallId);
						return { handled: true, render: true };
					}
					return forwardMouseWithoutBodyCollapse(nextComponent, event, itemExpanded);
				}
				if (!group) return nextComponent?.handleMouse?.(event);
				const expanded = expandedByHost || timeline.isGroupExpanded(group.id);
				if (ev?.type === "click" && ev.y !== undefined) {
					if (!expanded) {
						const subTarget = meta?.subagentRows?.get(ev.y);
						if (subTarget && subagents) {
							void subagents.openViewer(subTarget);
							return { handled: true };
						}
						if (meta?.headerRow === ev.y) {
							timeline.expandGroup(group.id);
							invalidateGroup(group.id);
							return { handled: true, render: true };
						}
					} else {
						if (meta?.headerRow === ev.y || (!expandedByHost && meta?.bottomCollapseRow === ev.y)) {
							return collapseWholeGroup(group.id, expandedByHost);
						}
						if (
							!expandedByHost &&
							meta?.toolRow !== undefined &&
							ev.y >= meta.toolRow &&
							ev.y <= (meta.toolEndRow ?? meta.toolRow)
						) {
							if (meta.subagentAction && subagents) {
								void subagents.openViewer(meta.subagentAction);
								return { handled: true };
							}
							timeline.toggleItem(toolCallId);
							invalidateGroup(group.id);
							return { handled: true, render: true };
						}
					}
				}
				return forwardMouseWithoutBodyCollapse(nextComponent, event, expanded);
			},
			render(width: number): string[] {
				renderDepth += 1;
				try {
					const group = timeline.getGroupForCall(toolCallId);
					const theme = activeCtx?.ui?.theme ?? callTheme;
					const item = group?.items.find((candidate) => candidate.toolCallId === toolCallId);

					if (currentMode !== "clean") {
						callRowMeta.delete(toolCallId);
						if (!item) return [];
						const defaultExpanded = currentMode === "full" || expandedByHost;
						const itemExpanded = defaultExpanded
							? !timeline.isItemExplicitlyCollapsed(toolCallId)
							: timeline.isItemExpanded(toolCallId);
						if (isSubagentLaunch && !itemExpanded && subagents) {
							const run = subagents.resolveForCall(toolCallId, item.toolName, item.args);
							callRowMeta.set(toolCallId, {
								toolRow: 0,
								toolEndRow: 0,
								subagentAction: { taskId: run?.id, toolCallId },
							});
							return [
								subagents.renderCompactRow(
									run,
									item.toolName,
									item.args,
									theme as SubagentThemeLike | undefined,
									width,
									{ includeInspectHint: true },
								),
							];
						}
						if (itemExpanded && expandedByHost && nextComponent && !isSubagent) {
							return indentAndWrapLines(nextComponent.render(Math.max(1, width - 2)), width);
						}
						const lines = [formatCompactCallHeader(item, theme as Theme | undefined, width, itemExpanded)];
						if (!expandedByHost && itemExpanded && item.toolName.toLowerCase() === "bash") {
							lines.push(
								...renderExpandedBashCommandLines(
									item.args,
									theme as Theme | undefined,
									width,
									currentMode === "full" ? 60 : 25,
									"    ",
								),
							);
						}
						return lines;
					}

					if (!group || group.members.length === 0) {
						callRowMeta.delete(toolCallId);
						return [];
					}
					const toolMemberId = `tool:${toolCallId}`;
					const isAnchor = timeline.isAnchorMember(group, toolMemberId);
					const isLast = timeline.isLastMember(group, toolMemberId);
					const expanded = expandedByHost || timeline.isGroupExpanded(group.id);

					if (!expanded) {
						if (!isAnchor) {
							callRowMeta.delete(toolCallId);
							return [];
						}
						const summary = formatGroupSummary(group, false);
						if (!summary) {
							callRowMeta.delete(toolCallId);
							return [];
						}
						const out = [clampLine(colorGroupSummary(summary, theme as Theme | undefined), width)];
						const subagentRows = appendCleanSubagentRows(group, theme, width, out);
						callRowMeta.set(toolCallId, {
							headerRow: 0,
							...(subagentRows.size > 0 ? { subagentRows } : {}),
						});
						return out;
					}

					const itemExpanded = item ? timeline.isItemExpanded(item.toolCallId) : false;
					const lines: string[] = [];
					const meta: {
						headerRow?: number;
						toolRow?: number;
						toolEndRow?: number;
						bottomCollapseRow?: number;
						subagentAction?: SubagentInspectTarget;
					} = {};
					if (isAnchor) {
						const header = formatGroupSummary(group, true);
						if (header) {
							meta.headerRow = lines.length;
							lines.push(clampLine(colorGroupSummary(header, theme as Theme | undefined), width));
						}
					}
					if (expandedByHost && nextComponent && !isSubagent) {
						lines.push(...indentAndWrapLines(nextComponent.render(Math.max(1, width - 2)), width));
					} else if (item) {
						meta.toolRow = lines.length;
						if (isSubagentLaunch && !expandedByHost && !itemExpanded && subagents) {
							const run = subagents.resolveForCall(item.toolCallId, item.toolName, item.args);
							meta.subagentAction = { taskId: run?.id, toolCallId: item.toolCallId };
							lines.push(
								subagents.renderCompactRow(
									run,
									item.toolName,
									item.args,
									theme as SubagentThemeLike | undefined,
									width,
									{ indent: "  ", includeInspectHint: true },
								),
							);
						} else {
							lines.push(formatCleanToolRow(item, theme as Theme | undefined, width, expandedByHost || itemExpanded));
						}
						meta.toolEndRow = lines.length - 1;
						if (item.errorPreview && !meta.subagentAction) {
							const err = `    ${item.errorPreview}`;
							lines.push(clampLine(theme ? theme.fg("error", err) : err, width));
							meta.toolEndRow = lines.length - 1;
						}
						if (itemExpanded && item.toolName.toLowerCase() === "bash") {
							lines.push(
								...renderExpandedBashCommandLines(item.args, theme as Theme | undefined, width, 25, "    "),
							);
						}
					}
					if (!expandedByHost && isLast && (!itemExpanded || !item?.hasResult)) {
						meta.bottomCollapseRow = lines.length;
						lines.push(renderCollapseHint(theme as Theme | undefined, width));
					}
					callRowMeta.set(toolCallId, meta);
					return lines;
				} finally {
					renderDepth -= 1;
				}
			},
		};
		componentHitTests.set(comp, (localY) => {
			if (currentMode !== "clean") return localY === 0;
			const group = timeline.getGroupForCall(toolCallId);
			if (!group) return false;
			const expanded = expandedByHost || timeline.isGroupExpanded(group.id);
			const meta = callRowMeta.get(toolCallId);
			if (!expanded) return meta?.headerRow === localY || Boolean(meta?.subagentRows?.has(localY));
			if (meta?.headerRow === localY || (!expandedByHost && meta?.bottomCollapseRow === localY)) return true;
			return Boolean(
				!expandedByHost &&
					meta?.toolRow !== undefined &&
					localY >= meta.toolRow &&
					localY <= (meta.toolEndRow ?? meta.toolRow),
			);
		});
		return comp;
	};

	const syncHostExpansionTransition = (toolCallId: string, expandedByHost: boolean) => {
		const previous = lastHostExpandedByCall.get(toolCallId);
		if (previous !== undefined && previous !== expandedByHost) {
			const group = timeline.getGroupForCall(toolCallId);
			if (group) timeline.collapseGroup(group.id, false);
			timeline.clearItemOverride(toolCallId);
		}
		lastHostExpandedByCall.set(toolCallId, expandedByHost);
	};

	pi.registerToolRenderer((toolName, next): ToolRenderers | undefined => {
		const upstream = next();
		if (hostPhase === "inactive") return upstream;
		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const ctxRecord = context as unknown as {
					toolCallId?: string;
					expanded?: boolean;
					isPartial?: boolean;
					isError?: boolean;
					durationMs?: number;
					invalidate?: () => void;
				};
				const toolCallId = ctxRecord.toolCallId ?? `call:${toolName}`;
				const expandedByHost = Boolean(ctxRecord.expanded);
				const isSubagent = Boolean(subagents?.isSubagentTool(toolName, args));
				syncHostExpansionTransition(toolCallId, expandedByHost);
				let nextComp: ComponentLike | undefined;
				if (expandedByHost && upstream?.renderCall && !isSubagent) {
					// 隔离传入 upstream 自己创建的 lastComponent，避免外层包装对象引发 setText/clear TypeError。
					nextComp = upstream.renderCall(args, theme, {
						...context,
						lastComponent: upstreamCallComponents.get(toolCallId) as never,
					}) as ComponentLike;
					upstreamCallComponents.set(toolCallId, nextComp);
				} else {
					upstreamCallComponents.delete(toolCallId);
				}
				syncGroupOnToolUpsert({
					toolCallId,
					toolName,
					args,
					isPartial: ctxRecord.isPartial,
					isError: ctxRecord.isError,
					durationMs: ctxRecord.durationMs,
				}, toolCallId);
				return renderSummaryComponent(
					toolCallId,
					toolName,
					args,
					expandedByHost,
					() => ctxRecord.invalidate?.(),
					nextComp,
					theme,
				);
			},
			renderResult(result, options, theme, context) {
				const ctxRecord = context as unknown as {
					toolCallId?: string;
					args?: unknown;
					expanded?: boolean;
					isError?: boolean;
					durationMs?: number;
					invalidate?: () => void;
				};
				const toolCallId = ctxRecord.toolCallId ?? `call:${toolName}`;
				allToolInvalidators.set(toolCallId, () => ctxRecord.invalidate?.());
				const isError = Boolean(ctxRecord.isError || (result as { isError?: boolean })?.isError);
				syncGroupOnToolUpsert({
					toolCallId,
					toolName,
					args: ctxRecord.args,
					isPartial: options.isPartial,
					isError,
					result,
					durationMs: ctxRecord.durationMs,
				}, toolCallId);
				const group = timeline.getGroupForCall(toolCallId);
				const item = group?.items.find((candidate) => candidate.toolCallId === toolCallId);
				const effectiveArgs = ctxRecord.args ?? item?.args;
				const isSubagent = Boolean(subagents?.isSubagentTool(toolName, effectiveArgs));
				const isSubagentLaunch = Boolean(isSubagent && subagents?.isLaunchTool(toolName, effectiveArgs));
				if (isSubagent) subagentCallIds.add(toolCallId);
				const expandedByHost = Boolean(options.expanded || ctxRecord.expanded);
				const resDetails = (result as { details?: { calls?: unknown } } | undefined)?.details;
				if (resDetails && Array.isArray(resDetails.calls) && nestedTools.count(toolCallId) === 0) {
					nestedTools.absorb(toolCallId, resDetails);
				}
				const nestedCount = nestedTools.count(toolCallId);

				if (currentMode === "clean") {
					const groupExpanded = group ? timeline.isGroupExpanded(group.id) : false;
					const itemExpanded = expandedByHost || (groupExpanded && timeline.isItemExpanded(toolCallId));
					if (!itemExpanded) {
						upstreamResultComponents.delete(toolCallId);
						resultBottomCollapseRows.delete(toolCallId);
						resultSubagentTargets.delete(toolCallId);
						return { render: () => [], invalidate() {} };
					}
					const toolMemberId = `tool:${toolCallId}`;
					const isLastInGroup = Boolean(group && timeline.isLastMember(group, toolMemberId));
					const showBottomCollapse = Boolean(!expandedByHost && group && isLastInGroup);
					const groupId = group?.id;
					return buildExpandedResultComponent({
						toolCallId,
						item,
						result,
						options,
						theme,
						context,
						expandedByHost,
						nestedCount,
						upstream,
						showBottomCollapse,
						onCollapse: () => (groupId ? collapseWholeGroup(groupId, false) : undefined),
					});
				}

				const defaultExpanded = currentMode === "full" || expandedByHost;
				const itemExpanded = defaultExpanded
					? !timeline.isItemExplicitlyCollapsed(toolCallId)
					: timeline.isItemExpanded(toolCallId);

				if (!itemExpanded) {
					upstreamResultComponents.delete(toolCallId);
					resultBottomCollapseRows.delete(toolCallId);
					resultSubagentTargets.delete(toolCallId);
					if (isSubagentLaunch) {
						return { render: () => [], invalidate() {} };
					}
					const collapsedComp: ComponentLike = {
						invalidate() {},
						handleMouse(event: unknown) {
							const ev = event as MouseEventLike | undefined;
							if (isLeftMouseEvent(ev) && ev?.type === "click" && ev.y === 0) {
								timeline.toggleItem(toolCallId, defaultExpanded);
								invalidateTool(toolCallId);
								return { handled: true, render: true };
							}
							return undefined;
						},
						render: (width: number) => {
							if (!item) return [];
							if (nestedCount > 0) {
								const label = `  └ ${nestedCount} nested ${nestedCount === 1 ? "call" : "calls"}`;
								return [clampLine(theme ? theme.fg("muted", label) : label, width)];
							}
							return [
								formatCompactResultSummaryLine(
									item,
									result as ToolResultLike | undefined,
									options.isPartial,
									theme as Theme | undefined,
									width,
									true,
								),
							];
						},
					};
					componentHitTests.set(collapsedComp, (localY) => localY === 0);
					return collapsedComp;
				}

				return buildExpandedResultComponent({
					toolCallId,
					item,
					result,
					options,
					theme,
					context,
					expandedByHost,
					nestedCount,
					upstream,
					showBottomCollapse: true,
					onCollapse: () => {
						timeline.toggleItem(toolCallId, defaultExpanded);
						invalidateTool(toolCallId);
						return { handled: true, render: true };
					},
				});
			},
		};
	});

	function buildExpandedResultComponent(params: {
		toolCallId: string;
		item: NonNullable<ReturnType<TranscriptTimeline["getGroupForCall"]>>["items"][number] | undefined;
		result: unknown;
		options: { isPartial: boolean; expanded: boolean };
		theme: Theme;
		context: unknown;
		expandedByHost: boolean;
		nestedCount: number;
		upstream: ToolRenderers | undefined;
		showBottomCollapse: boolean;
		onCollapse: () => unknown;
	}): ComponentLike {
		const {
			toolCallId,
			item,
			result,
			options,
			theme,
			context,
			expandedByHost,
			nestedCount,
			upstream,
			showBottomCollapse,
			onCollapse,
		} = params;

		let nestedActions = new Map<number, string>();
		const renderWithFooter = (rawResultLines: string[], width: number): string[] => {
			const out = [...rawResultLines];
			if (showBottomCollapse) {
				resultBottomCollapseRows.set(toolCallId, out.length);
				out.push(renderCollapseHint(theme as Theme | undefined, width));
			} else {
				resultBottomCollapseRows.delete(toolCallId);
			}
			return out;
		};

		const handleResultMouse = (target: ComponentLike | undefined, event: unknown) => {
			const ev = event as MouseEventLike | undefined;
			const collapseRow = resultBottomCollapseRows.get(toolCallId);
			if (
				showBottomCollapse &&
				collapseRow !== undefined &&
				isLeftMouseEvent(ev) &&
				ev?.type === "click" &&
				ev.y === collapseRow
			) {
				return onCollapse();
			}
			const subTarget = resultSubagentTargets.get(toolCallId);
			if (subTarget && subagents && isLeftMouseEvent(ev) && ev?.type === "click" && ev.y === 0) {
				void subagents.openViewer(subTarget);
				return { handled: true };
			}
			if (nestedCount > 0 && isLeftMouseEvent(ev) && ev?.type === "click" && ev.y !== undefined) {
				const action = nestedActions.get(ev.y);
				if (action) {
					nestedTools.toggle(action, false);
					invalidateTool(toolCallId);
					return { handled: true, render: true };
				}
			}
			return forwardMouseWithoutBodyCollapse(target, event, true) as undefined;
		};

		const wrapResultComponent = (comp: ComponentLike): ComponentLike => {
			componentHitTests.set(comp, (localY) => {
				if (showBottomCollapse && resultBottomCollapseRows.get(toolCallId) === localY) return true;
				if (localY === 0 && resultSubagentTargets.has(toolCallId)) return true;
				if (nestedCount > 0 && nestedActions.has(localY)) return true;
				return false;
			});
			const origRender = comp.render.bind(comp);
			comp.render = (width: number) => {
				renderDepth += 1;
				try {
					return origRender(width);
				} finally {
					renderDepth -= 1;
				}
			};
			return comp;
		};

		if (nestedCount > 0) {
			upstreamResultComponents.delete(toolCallId);
			return wrapResultComponent({
				invalidate() {},
				handleMouse: (event: unknown) => handleResultMouse(undefined, event) as undefined,
				render: (width: number) => {
					const proj = nestedTools.render(
						{
							toolCallId,
							toolName: item?.toolName ?? "tool",
							args: item?.args,
							result,
							expanded: false,
							isPartial: options.isPartial,
						},
						width,
						theme,
						{ includeRootHeader: false },
					);
					nestedActions = proj.actions;
					return renderWithFooter(proj.lines, width);
				},
			});
		}

		if (!expandedByHost && item && supportsSpecializedExpandedResult(item, result as ToolResultLike | undefined, options.isPartial)) {
			upstreamResultComponents.delete(toolCallId);
			return wrapResultComponent({
				invalidate() {},
				handleMouse: (event: unknown) => handleResultMouse(undefined, event) as undefined,
				render: (width: number) =>
					renderWithFooter(
						renderSpecializedExpandedResult(
							item,
							result as ToolResultLike | undefined,
							options.isPartial,
							theme,
							width,
							currentMode,
						) ?? [],
						width,
					),
			});
		}

		if (item && subagents?.isSubagentTool(item.toolName, item.args)) {
			upstreamResultComponents.delete(toolCallId);
			const isLaunch = subagents.isLaunchTool(item.toolName, item.args);
			return wrapResultComponent({
				invalidate() {},
				handleMouse: (event: unknown) => handleResultMouse(undefined, event) as undefined,
				render: (width: number) => {
					const run = subagents.resolveForCall(toolCallId, item.toolName, item.args, result);
					if (isLaunch || run) {
						resultSubagentTargets.set(toolCallId, { taskId: run?.id, toolCallId });
					} else {
						resultSubagentTargets.delete(toolCallId);
					}
					const body = isLaunch
						? subagents.renderInlineExpanded(
								run,
								item.toolName,
								item.args,
								result,
								options.isPartial,
								theme as SubagentThemeLike | undefined,
								width,
							)
						: subagents.renderAuxExpanded(
								item.toolName,
								run,
								result,
								theme as SubagentThemeLike | undefined,
								width,
							);
					return renderWithFooter(body, width);
				},
			});
		}

		resultSubagentTargets.delete(toolCallId);

		if (upstream?.renderResult) {
			const nextOpts = expandedByHost ? options : { ...options, expanded: true };
			const nextCtx = expandedByHost
				? { ...(context as Record<string, unknown>), lastComponent: upstreamResultComponents.get(toolCallId) as never }
				: {
						...(context as Record<string, unknown>),
						expanded: true,
						lastComponent: upstreamResultComponents.get(toolCallId) as never,
					};
			const comp = upstream.renderResult(result as never, nextOpts, theme, nextCtx as never) as ComponentLike;
			upstreamResultComponents.set(toolCallId, comp);
			return wrapResultComponent({
				invalidate: () => comp.invalidate(),
				handleMouse: (event: unknown) => handleResultMouse(comp, event) as undefined,
				render: (width: number) =>
					renderWithFooter(indentAndWrapLines(comp.render(Math.max(1, width - 2)), width), width),
			});
		}

		upstreamResultComponents.delete(toolCallId);
		return wrapResultComponent({
			invalidate() {},
			handleMouse: (event: unknown) => handleResultMouse(undefined, event) as undefined,
			render: (width: number) =>
				renderWithFooter(
					formatToolResultLines(result as ToolResultLike, width).map((line) =>
						clampLine(theme ? theme.fg("toolOutput", line) : line, width),
					),
					width,
				),
		});
	}

	pi.registerCommand("fold", {
		description: "切换转录折叠档位 (clean / compact / full)",
		getArgumentCompletions: (prefix: string) => {
			const items = [
				{ value: "clean", label: "clean", description: "思考与工具按轮次分组折叠" },
				{ value: "compact", label: "compact", description: "每个工具独立两行摘要，思考带预览" },
				{ value: "full", label: "full", description: "默认展开完整细节" },
				{ value: "status", label: "status", description: "查看当前折叠档位" },
			].filter((item) => item.value.startsWith(prefix.trim().toLowerCase()));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => handleTranscriptFoldCommand(ctx, args),
	});

	activeFoldController = {
		getMode: () => currentMode,
		setMode: (nextMode: TranscriptFoldMode, ctx?: ExtensionContext) => {
			currentMode = nextMode;
			modeEpoch += 1;
			timeline.clearExpansions();
			nestedTools.clearExpansion();
			expandedErrorRuns = new WeakSet<object>();
			lastHostExpandedByCall.clear();
			invalidateAllTools();
			invalidateAllAssistants();
			pi.events.emit("agent-skills:ui:request-render", {});
			try {
				writeTranscriptModeToDisk(nextMode);
				return true;
			} catch (error) {
				ctx?.ui?.notify?.(
					`会话已切为 ${nextMode}，但保存配置失败：${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
				return false;
			}
		},
	};

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") {
			hostPhase = "inactive";
			tuiActive = false;
			activeCtx = undefined;
			unsubSubagents?.();
			unsubSubagents = undefined;
			clearTransientState();
			nestedTools.clear();
			removePatches();
			return;
		}
		const preBoundInvalidators =
			hostPhase === "pending" && allToolInvalidators.size > 0 ? new Map(allToolInvalidators) : undefined;
		hostPhase = "tui";
		tuiActive = true;
		activeCtx = ctx;
		currentMode = readTranscriptModeFromDisk();
		modeEpoch += 1;
		runStreaming = false;
		clearTransientState();
		nestedTools.clear();
		installAssistantPatches();
		unsubSubagents?.();
		unsubSubagents = subagents?.subscribe(() => {
			if (!tuiActive || renderDepth > 0) return;
			const invalidatedGroups = new Set<string>();
			let touched = false;
			for (const callId of subagentCallIds) {
				const grp = timeline.getGroupForCall(callId);
				if (grp && currentMode === "clean") {
					if (!invalidatedGroups.has(grp.id)) {
						invalidatedGroups.add(grp.id);
						invalidateGroup(grp.id);
						touched = true;
					}
				} else {
					invalidateTool(callId);
					touched = true;
				}
			}
			if (touched) {
				activeCtx?.ui?.requestRender?.();
				pi.events.emit("agent-skills:ui:request-render", {});
			}
		});
		timeline.restoreFromEntries(ctx.sessionManager.getBranch());
		syncSubagentCallIdsFromTimeline();
		if (preBoundInvalidators) {
			for (const [toolCallId, fn] of preBoundInvalidators) {
				const group = timeline.getGroupForCall(toolCallId);
				if (group) registerInvalidator(group.id, toolCallId, fn);
				else allToolInvalidators.set(toolCallId, fn);
			}
			invalidateAllTools();
			pi.events.emit("agent-skills:ui:request-render", {});
		}
	});

	pi.on("session_tree", (_event, ctx) => {
		if (!tuiActive) return;
		activeCtx = ctx;
		runStreaming = false;
		clearTransientState();
		nestedTools.clear();
		timeline.restoreFromEntries(ctx.sessionManager.getBranch());
		syncSubagentCallIdsFromTimeline();
	});

	pi.on("session_shutdown", () => {
		hostPhase = "inactive";
		tuiActive = false;
		activeCtx = undefined;
		runStreaming = false;
		unsubSubagents?.();
		unsubSubagents = undefined;
		clearTransientState();
		nestedTools.clear();
		timeline.settleRun(false);
		removePatches();
	});

	pi.on("before_agent_start", () => {
		if (!tuiActive) return;
		timeline.onUserMessage();
	});

	pi.on("agent_start", () => {
		if (!tuiActive) return;
		runStreaming = true;
		timeline.beginAgentRun();
	});

	pi.on("message_update", (event) => {
		if (!tuiActive) return;
		const msg = (event as { message?: unknown }).message;
		if (msg) timeline.ingestAssistantMessage(msg, true);
	});

	pi.on("message_end", (event) => {
		if (!tuiActive) return;
		const msg = (event as { message?: { role?: unknown; stopReason?: unknown } }).message;
		if (!msg) return;
		if (msg.role !== "assistant") {
			appendTimelineBreak();
			if (msg.role === "user") timeline.onUserMessage();
			return;
		}
		if (msg.role === "assistant") {
			const prevOpen = timeline.getAllGroups().filter((g) => !g.settled).map((g) => g.id);
			timeline.ingestAssistantMessage(msg, false);
			if (typeof msg.stopReason === "string" && msg.stopReason !== "toolUse") {
				timeline.settleRun(msg.stopReason === "aborted" || msg.stopReason === "error");
			}
			for (const gid of prevOpen) invalidateGroup(gid);
		}
	});

	pi.on("session_before_compact", () => {
		if (!tuiActive) return;
		timeline.settleRun(false);
	});

	pi.on("session_compact", () => {
		if (!tuiActive) return;
		timeline.settleRun(false);
	});

	pi.on("tool_execution_start", (event) => {
		if (!tuiActive) return;
		const ev = event as { parentToolCallId?: string; toolCallId?: string; toolName?: string; args?: unknown };
		if (ev.parentToolCallId && ev.toolCallId) {
			nestedTools.start(ev);
			invalidateTool(nestedTools.root(ev.toolCallId));
			return;
		}
		if (ev.toolCallId && ev.toolName) {
			appendTimelineBreak();
			syncGroupOnToolUpsert({ toolCallId: ev.toolCallId, toolName: ev.toolName, args: ev.args });
		}
	});

	pi.on("tool_execution_update", (event) => {
		if (!tuiActive) return;
		const ev = event as {
			parentToolCallId?: string;
			toolCallId?: string;
			toolName?: string;
			args?: unknown;
			partialResult?: unknown;
		};
		if ((ev.parentToolCallId || (ev.toolCallId && nestedTools.root(ev.toolCallId) !== ev.toolCallId)) && ev.toolCallId) {
			nestedTools.update(ev, false);
			invalidateTool(nestedTools.root(ev.toolCallId));
			return;
		}
		if (ev.toolCallId && ev.toolName) {
			syncGroupOnToolUpsert({
				toolCallId: ev.toolCallId,
				toolName: ev.toolName,
				args: ev.args,
				isPartial: true,
				result: ev.partialResult as never,
			});
			const resolvedArgs =
				ev.args ??
				timeline.getGroupForCall(ev.toolCallId)?.items.find((candidate) => candidate.toolCallId === ev.toolCallId)?.args;
			if (subagents?.isSubagentTool(ev.toolName, resolvedArgs)) {
				const grp = timeline.getGroupForCall(ev.toolCallId);
				if (grp) invalidateGroup(grp.id);
				else invalidateTool(ev.toolCallId);
			}
		}
	});

	pi.on("tool_execution_end", (event) => {
		if (!tuiActive) return;
		const ev = event as {
			parentToolCallId?: string;
			toolCallId?: string;
			toolName?: string;
			result?: unknown;
			isError?: boolean;
		};
		if ((ev.parentToolCallId || (ev.toolCallId && nestedTools.root(ev.toolCallId) !== ev.toolCallId)) && ev.toolCallId) {
			nestedTools.update(ev, true);
			invalidateTool(nestedTools.root(ev.toolCallId));
			return;
		}
		if (ev.toolCallId && ev.toolName) {
			nestedTools.finish(ev.toolCallId);
			const resObj = ev.result as { details?: unknown } | undefined;
			if (resObj?.details !== undefined) {
				nestedTools.absorb(ev.toolCallId, resObj.details);
			}
			timeline.onToolEnd(ev.toolCallId, ev.toolName, ev.result as never, Boolean(ev.isError));
			const group = timeline.getGroupForCall(ev.toolCallId);
			if (group) invalidateGroup(group.id);
		}
	});

	pi.on("agent_end", () => {
		if (!tuiActive) return;
		runStreaming = false;
		nestedTools.finishAll();
		const openIds = timeline.getAllGroups().filter((g) => !g.settled).map((g) => g.id);
		timeline.settleRun(false);
		for (const gid of openIds) invalidateGroup(gid);
	});
}
