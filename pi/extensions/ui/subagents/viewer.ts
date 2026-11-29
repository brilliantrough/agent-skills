import {
	displayWidth,
	firstNonEmptyLine,
	padDisplayWidth,
	sanitizeInlineText,
	stripNonSgrTerminalControls,
	truncateDisplayWidth,
	wrapIndentedLines,
} from "../transcript-state.js";
import {
	formatSubagentDuration,
	formatSubagentMetaSummary,
	subagentProviderBadge,
	subagentStatusColor,
	subagentStatusGlyph,
	themeBold as bold,
	themeFg as fg,
} from "./transcript-card.js";
import type {
	SubagentRunDetail,
	SubagentRunSummary,
	SubagentThemeLike,
	SubagentTimelineItem,
} from "./types.js";
import { isActiveSubagentStatus, isBackgroundShellProvider } from "./types.js";

export type SubagentToolFoldMode = "compact" | "preview" | "full";
export type SubagentThinkingMode = "preview" | "hidden" | "full";
export type SubagentFilterMode = "all" | "agents" | "shells";

export interface SubagentViewerMouseEvent {
	type?: string;
	button?: string | number;
	row?: number;
	col?: number;
	x?: number;
	y?: number;
	wheelDelta?: number;
}

export interface SubagentViewerOptions {
	listRuns(): readonly SubagentRunSummary[];
	loadDetail(taskId: string): SubagentRunDetail | undefined;
	renderMarkdown?(text: string, width: number): string[];
	onRefresh?(): void;
	onClose(): void;
	getHeight?(): number;
	theme?: SubagentThemeLike;
	initialTaskId?: string;
	matchesKey?(data: string, key: string): boolean;
}

export interface SubagentViewerComponent {
	render(width: number): string[];
	invalidate(): void;
	handleInput(data: string): void;
	handleMouse(event: SubagentViewerMouseEvent): { handled: true; focus?: boolean; render?: boolean } | undefined;
	selectTask(taskId: string): void;
	refresh(): void;
	dispose(): void;
	getState(): {
		selectedId: string | undefined;
		scroll: number;
		followTail: boolean;
		toolExpandedAll: boolean;
		showThinking: boolean;
		toolFoldMode: SubagentToolFoldMode;
		thinkingMode: SubagentThinkingMode;
		filterMode: SubagentFilterMode;
	};
}

interface TimelineRenderResult {
	readonly lines: string[];
	readonly toggleLineMap: Map<number, string>;
}

const TOOL_FOLD_CYCLE: readonly SubagentToolFoldMode[] = ["compact", "preview", "full"];
const THINKING_CYCLE: readonly SubagentThinkingMode[] = ["preview", "hidden", "full"];
const FILTER_CYCLE: readonly SubagentFilterMode[] = ["all", "agents", "shells"];

const PROMPT_COLLAPSE_LINES = 10;
const THINKING_PREVIEW_LINES = 8;
const TOOL_PREVIEW_ARGS_LINES = 4;
const TOOL_PREVIEW_OUT_LINES = 8;
const TOOL_FULL_OUT_LINES = 120;

const DEFAULT_KEYS: Record<string, readonly string[]> = {
	escape: ["\u001b", "\u001b[27u"],
	q: ["q", "Q"],
	"ctrl+c": ["\u0003"],
	"ctrl+o": ["\u000f"],
	"ctrl+t": ["\u0014"],
	up: ["\u001b[A"],
	down: ["\u001b[B"],
	right: ["\u001b[C"],
	left: ["\u001b[D"],
	pageUp: ["\u001b[5~"],
	pageDown: ["\u001b[6~"],
	home: ["\u001b[H", "\u001b[1~"],
	end: ["\u001b[F", "\u001b[4~"],
	tab: ["\t"],
	k: ["k"],
	j: ["j"],
	g: ["g"],
	G: ["G"],
	"[": ["["],
	"]": ["]"],
	f: ["f", "F"],
	r: ["r", "R"],
};

function defaultMatchesKey(data: string, key: string): boolean {
	return DEFAULT_KEYS[key]?.includes(data) ?? data === key;
}

function defaultFollowTailFor(run: SubagentRunSummary | undefined): boolean {
	return Boolean(run && isActiveSubagentStatus(run.status));
}

function matchesFilter(run: SubagentRunSummary, mode: SubagentFilterMode): boolean {
	if (mode === "agents") return !isBackgroundShellProvider(run.provider);
	if (mode === "shells") return isBackgroundShellProvider(run.provider);
	return true;
}

function filterRuns(runs: readonly SubagentRunSummary[], mode: SubagentFilterMode): readonly SubagentRunSummary[] {
	return mode === "all" ? runs : runs.filter((r) => matchesFilter(r, mode));
}

function sanitizeSplitCell(text: string, width: number): string {
	const cleaned = truncateDisplayWidth(stripNonSgrTerminalControls(text), width, "");
	return cleaned.includes("\u001b[") && !cleaned.endsWith("\u001b[0m") ? `${cleaned}\u001b[0m` : cleaned;
}

function finalizeViewportLines(lines: readonly string[], width: number): string[] {
	return lines.map((l) => truncateDisplayWidth(stripNonSgrTerminalControls(l), width, ""));
}

function safeRunTitle(run: Pick<SubagentRunSummary, "id" | "title">): string {
	return sanitizeInlineText(run.title) || sanitizeInlineText(run.id) || "subagent";
}

function parseSgrMouse(data: string): { isClick?: boolean; wheelDelta?: -1 | 1; row: number; col: number } | undefined {
	const sgr = /^\u001b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(data);
	if (!sgr) return undefined;
	const button = Number(sgr[1]);
	const col = Math.max(0, Number(sgr[2]) - 1);
	const row = Math.max(0, Number(sgr[3]) - 1);
	if ((button & 64) !== 0) {
		return { wheelDelta: (button & 1) === 0 ? -1 : 1, row, col };
	}
	if (sgr[4] === "M" && (button & 3) === 0 && (button & 32) === 0) {
		return { isClick: true, row, col };
	}
	return undefined;
}

function highlightRow(text: string, theme: SubagentThemeLike | undefined): string {
	const bgOpen = theme?.getBgAnsi?.("selectedBg");
	if (!bgOpen) return bold(theme, text);
	return `${bgOpen}${text.replaceAll("\u001b[0m", `\u001b[0m${bgOpen}`)}\u001b[0m`;
}

function isLeftClickEvent(event: SubagentViewerMouseEvent): boolean {
	if (event.type === "click") return event.button === undefined || event.button === "left" || event.button === 0;
	if (!event.type) return event.button === undefined || event.button === "left" || event.button === 0;
	return false;
}

function detailFingerprint(run: SubagentRunSummary): string {
	return [
		run.status,
		run.task ?? "",
		run.command ?? "",
		run.endedAt ?? "",
		run.lastActivityAt ?? "",
		String(run.turns ?? ""),
		String(run.summary?.length ?? 0),
		run.error ?? "",
	].join("\u0001");
}

function formatTraceSummary(items: readonly SubagentTimelineItem[]): string | undefined {
	let thinking = 0;
	let tools = 0;
	let replies = 0;
	let logs = 0;
	for (const item of items) {
		if (item.kind === "thinking") thinking += 1;
		else if (item.kind === "tool" || item.kind === "bash") tools += 1;
		else if (item.kind === "assistant") replies += 1;
		else if (item.kind === "log") logs += 1;
	}
	const parts: string[] = [];
	if (thinking > 0) parts.push(`${thinking} thinking`);
	if (tools > 0) parts.push(`${tools} ${tools === 1 ? "tool" : "tools"}`);
	if (replies > 0) parts.push(`${replies} ${replies === 1 ? "reply" : "replies"}`);
	if (parts.length === 0 && logs > 0) parts.push("shell log");
	return parts.length > 0 ? `trace: ${parts.join(" · ")}` : undefined;
}

function formatInlineMarkdown(line: string, theme: SubagentThemeLike | undefined): string {
	const codeSpans: string[] = [];
	let out = line.replace(/`([^`\n]+)`/g, (_, code: string) => {
		const idx = codeSpans.length;
		codeSpans.push(fg(theme, "warning", code));
		return `\u0000CODE${idx}\u0000`;
	});
	out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) =>
		label === url ? fg(theme, "accent", url) : `${fg(theme, "accent", label)} (${fg(theme, "dim", url)})`,
	);
	out = out.replace(/\*\*([^*]+)\*\*/g, (_, inner: string) => bold(theme, inner));
	out = out.replace(/\u0000CODE(\d+)\u0000/g, (_, rawIdx: string) => codeSpans[Number(rawIdx)] ?? "");
	return out;
}

function renderLightweightMarkdown(text: string, width: number, theme: SubagentThemeLike | undefined): string[] {
	const safeW = Math.max(12, width);
	const lines: string[] = [];
	let inFence = false;

	for (const rawLine of text.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (trimmed.startsWith("```")) {
			inFence = !inFence;
			lines.push(truncateDisplayWidth(fg(theme, "dim", rawLine), safeW, "…"));
			continue;
		}
		if (inFence) {
			if (!trimmed) {
				lines.push("");
			} else {
				for (const wrapped of wrapIndentedLines(rawLine, safeW, "  ")) {
					lines.push(truncateDisplayWidth(fg(theme, "toolOutput", wrapped), safeW, ""));
				}
			}
			continue;
		}
		if (!trimmed) {
			if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
			continue;
		}
		if (/^([-*_])\1{2,}$/.test(trimmed)) {
			lines.push(fg(theme, "dim", "─".repeat(Math.min(safeW, 48))));
			continue;
		}
		const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
		if (headingMatch) {
			const headingText = headingMatch[2]!;
			for (const wrapped of wrapIndentedLines(headingText, safeW, "")) {
				lines.push(truncateDisplayWidth(fg(theme, "accent", bold(theme, wrapped)), safeW, ""));
			}
			continue;
		}
		const quoteMatch = /^\s*>\s?(.*)$/.exec(rawLine);
		if (quoteMatch) {
			const quoteBody = quoteMatch[1] ?? "";
			if (!quoteBody.trim()) {
				lines.push(fg(theme, "dim", "▎"));
			} else {
				for (const wrapped of wrapIndentedLines(quoteBody, safeW, "▎ ")) {
					const formatted = wrapped.startsWith("▎ ")
						? `${fg(theme, "dim", "▎ ")}${fg(theme, "muted", formatInlineMarkdown(wrapped.slice(2), theme))}`
						: fg(theme, "muted", formatInlineMarkdown(wrapped, theme));
					lines.push(truncateDisplayWidth(formatted, safeW, ""));
				}
			}
			continue;
		}
		const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(rawLine);
		if (listMatch) {
			const leadSpace = listMatch[1]!.slice(0, 6);
			const rawMarker = listMatch[2]!;
			const marker = rawMarker === "-" || rawMarker === "*" || rawMarker === "+" ? "•" : rawMarker;
			const bulletPrefix = `${leadSpace}${marker} `;
			const contIndent = " ".repeat(displayWidth(bulletPrefix));
			const innerWidth = Math.max(4, safeW - displayWidth(contIndent));
			const wrapped = wrapIndentedLines(listMatch[3]!, innerWidth, "");
			if (wrapped.length === 0) {
				lines.push(truncateDisplayWidth(fg(theme, "accent", bulletPrefix.trimEnd()), safeW, ""));
			} else {
				for (const [idx, chunk] of wrapped.entries()) {
					const prefix = idx === 0 ? `${leadSpace}${fg(theme, "accent", `${marker} `)}` : contIndent;
					lines.push(truncateDisplayWidth(`${prefix}${formatInlineMarkdown(chunk, theme)}`, safeW, ""));
				}
			}
			continue;
		}
		for (const wrapped of wrapIndentedLines(rawLine, safeW, "")) {
			lines.push(truncateDisplayWidth(formatInlineMarkdown(wrapped, theme), safeW, ""));
		}
	}

	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

export function createSubagentViewerComponent(options: SubagentViewerOptions): SubagentViewerComponent {
	const matchesKey = options.matchesKey ?? defaultMatchesKey;
	const theme = options.theme;

	const initialRuns = options.listRuns();
	const initialTarget = options.initialTaskId
		? initialRuns.find((r) => r.id === options.initialTaskId)
		: initialRuns[0];

	let selectedId = options.initialTaskId;
	let scroll = 0;
	let sidebarScroll = 0;
	let followTail = defaultFollowTailFor(initialTarget);
	let toolFoldMode: SubagentToolFoldMode = "compact";
	let thinkingMode: SubagentThinkingMode = "preview";
	let filterMode: SubagentFilterMode = "all";
	const itemTierOverrides = new Map<string, "compact" | "full">();
	let overrideVersion = 0;
	const detailCache = new Map<string, { fingerprint: string; detail: SubagentRunDetail }>();
	let timelineCache:
		| {
				detail: SubagentRunDetail;
				width: number;
				toolFoldMode: SubagentToolFoldMode;
				thinkingMode: SubagentThinkingMode;
				overrideVersion: number;
				result: TimelineRenderResult;
		  }
		| undefined;

	let lastWidth = 100;
	let lastIsSplit = true;
	let lastLeftWidth = 28;
	let lastListStartRow = -1;
	let lastListEndRow = -1;
	let lastMaxScroll = 0;
	let lastViewportHeight = 10;
	let rowTaskMap = new Map<number, string>();
	let rowToggleMap = new Map<number, string>();
	let disposed = false;

	const effectiveToolMode = (key: string): SubagentToolFoldMode => itemTierOverrides.get(key) ?? toolFoldMode;

	const getVisibleRuns = (): readonly SubagentRunSummary[] => filterRuns(options.listRuns(), filterMode);

	const resolveSelectedRun = (runs: readonly SubagentRunSummary[]): { run?: SubagentRunSummary; index: number } => {
		if (runs.length === 0) {
			selectedId = undefined;
			return { run: undefined, index: -1 };
		}
		if (selectedId) {
			const idx = runs.findIndex((r) => r.id === selectedId);
			if (idx >= 0) return { run: runs[idx], index: idx };
		}
		const nextRun = runs[0]!;
		selectByRun(nextRun);
		return { run: nextRun, index: 0 };
	};

	const getDetail = (run: SubagentRunSummary): SubagentRunDetail => {
		const fp = detailFingerprint(run);
		if (!isActiveSubagentStatus(run.status)) {
			const cached = detailCache.get(run.id);
			if (cached && cached.fingerprint === fp) return cached.detail;
		}
		const loaded = options.loadDetail(run.id);
		if (loaded) {
			if (!isActiveSubagentStatus(loaded.summary.status)) {
				detailCache.set(run.id, { fingerprint: detailFingerprint(loaded.summary), detail: loaded });
			}
			return loaded;
		}
		return { summary: run, items: [], sourceLabel: "memory" };
	};

	const appendToolBody = (
		key: string,
		argsText: string | undefined,
		output: string | undefined,
		isFailed: boolean,
		mode: SubagentToolFoldMode,
		safeW: number,
		lines: string[],
		toggleLineMap: Map<number, string>,
	): void => {
		if (mode === "compact") return;
		const isPreview = mode === "preview";
		if (argsText && argsText.trim()) {
			const argLines = wrapIndentedLines(argsText, safeW, "  ");
			const argCap = isPreview ? TOOL_PREVIEW_ARGS_LINES : argLines.length;
			for (const line of argLines.slice(0, argCap)) {
				const idx = lines.length;
				lines.push(truncateDisplayWidth(fg(theme, "muted", line), safeW, ""));
				toggleLineMap.set(idx, key);
			}
			if (argLines.length > argCap) {
				const idx = lines.length;
				lines.push(truncateDisplayWidth(fg(theme, "dim", `  … (+${argLines.length - argCap} arg lines)`), safeW, "…"));
				toggleLineMap.set(idx, key);
			}
		}
		if (output && output.trim()) {
			const outLines = wrapIndentedLines(output, safeW, "  ");
			const outCap = isPreview ? TOOL_PREVIEW_OUT_LINES : TOOL_FULL_OUT_LINES;
			const outRole = isFailed ? "error" : "toolOutput";
			for (const line of outLines.slice(0, outCap)) {
				const idx = lines.length;
				lines.push(truncateDisplayWidth(fg(theme, outRole, line), safeW, ""));
				toggleLineMap.set(idx, key);
			}
			if (outLines.length > outCap) {
				const hint = isPreview
					? `  … (+${outLines.length - outCap} lines · click/ctrl+o)`
					: `  … (+${outLines.length - outCap} lines)`;
				const idx = lines.length;
				lines.push(truncateDisplayWidth(fg(theme, "dim", hint), safeW, "…"));
				toggleLineMap.set(idx, key);
			}
		}
	};

	const renderAssistantBody = (text: string, safeW: number): string[] => {
		if (options.renderMarkdown) {
			try {
				const mdLines = options.renderMarkdown(text, safeW);
				if (mdLines.length > 0) {
					return mdLines.map((line) => truncateDisplayWidth(stripNonSgrTerminalControls(line.trimEnd()), safeW, ""));
				}
			} catch {
				// Fall back to zero-dependency Markdown renderer.
			}
		}
		return renderLightweightMarkdown(text, safeW, theme);
	};

	const renderTimeline = (items: readonly SubagentTimelineItem[], width: number): TimelineRenderResult => {
		const lines: string[] = [];
		const toggleLineMap = new Map<number, string>();
		const safeW = Math.max(12, width);

		if (items.length === 0) {
			lines.push(truncateDisplayWidth(fg(theme, "dim", "No detailed trace recorded yet."), safeW, "…"));
			return { lines, toggleLineMap };
		}

		let toolSeq = 0;
		let thinkSeq = 0;
		let userSeq = 0;
		for (const item of items) {
			if (item.kind === "attempt") {
				lines.push(truncateDisplayWidth(fg(theme, "dim", `── attempt ${item.attempt} ──`), safeW, "…"));
				continue;
			}
			if (item.kind === "user") {
				userSeq += 1;
				const key = `user:${userSeq}`;
				const isCommand = item.label === "command";
				const tag = isCommand
					? "Command"
					: item.label === "context"
						? "Context"
						: item.label === "continuation"
							? "Continuation"
							: "Task";
				const glyph = isCommand ? "$" : "❯";
				const wrapped = wrapIndentedLines(item.text, safeW, "  ");
				const collapsible = wrapped.length > PROMPT_COLLAPSE_LINES;
				const expanded = !collapsible || itemTierOverrides.get(key) === "full";
				const headHint = collapsible
					? fg(theme, "dim", ` (${wrapped.length}L · ${expanded ? "▾" : "▸ click"})`)
					: "";
				const headRow = lines.length;
				lines.push(truncateDisplayWidth(`${fg(theme, "accent", glyph)} ${bold(theme, tag)}${headHint}`, safeW, "…"));
				if (collapsible) toggleLineMap.set(headRow, key);
				const shown = expanded ? wrapped : wrapped.slice(0, PROMPT_COLLAPSE_LINES);
				for (const line of shown) {
					const rowIdx = lines.length;
					lines.push(truncateDisplayWidth(isCommand ? fg(theme, "muted", line) : line, safeW, ""));
					if (collapsible) toggleLineMap.set(rowIdx, key);
				}
				if (!expanded) {
					const hintRow = lines.length;
					lines.push(
						truncateDisplayWidth(
							fg(theme, "dim", `  … (+${wrapped.length - PROMPT_COLLAPSE_LINES} lines · click to expand)`),
							safeW,
							"…",
						),
					);
					toggleLineMap.set(hintRow, key);
				}
				lines.push("");
				continue;
			}
			if (item.kind === "thinking") {
				if (thinkingMode === "hidden") continue;
				thinkSeq += 1;
				const key = `think:${thinkSeq}`;
				const wrapped = wrapIndentedLines(item.text, safeW, "▎ ");
				const hasMore = wrapped.length > THINKING_PREVIEW_LINES;
				const override = itemTierOverrides.get(key);
				const showFull =
					!hasMore || override === "full" || (override === undefined && thinkingMode === "full");
				const stateHint = hasMore
					? fg(theme, "dim", ` (${wrapped.length}L · ${showFull ? "▾" : "▸ click/ctrl+t"})`)
					: "";
				const headRow = lines.length;
				lines.push(truncateDisplayWidth(`${fg(theme, "thinkingText", "◇ Thinking")}${stateHint}`, safeW, "…"));
				if (hasMore) toggleLineMap.set(headRow, key);
				const shown = showFull ? wrapped : wrapped.slice(0, THINKING_PREVIEW_LINES);
				for (const line of shown) {
					const rowIdx = lines.length;
					lines.push(truncateDisplayWidth(fg(theme, "thinkingText", line), safeW, ""));
					if (hasMore) toggleLineMap.set(rowIdx, key);
				}
				if (!showFull) {
					const hintRow = lines.length;
					lines.push(
						truncateDisplayWidth(
							fg(theme, "dim", `  … (+${wrapped.length - THINKING_PREVIEW_LINES} lines · click/ctrl+t for full)`),
							safeW,
							"…",
						),
					);
					toggleLineMap.set(hintRow, key);
				}
				lines.push("");
				continue;
			}
			if (item.kind === "assistant") {
				lines.push(truncateDisplayWidth(`${fg(theme, "accent", "◆")} ${bold(theme, "Assistant")}`, safeW, "…"));
				for (const line of renderAssistantBody(item.text, safeW)) {
					lines.push(truncateDisplayWidth(line, safeW, ""));
				}
				lines.push("");
				continue;
			}
			if (item.kind === "tool") {
				toolSeq += 1;
				const key = `tool:${item.id ?? toolSeq}`;
				const mode = effectiveToolMode(key);
				const glyph = item.status === "running" ? "◐" : item.status === "failed" ? "✗" : "✓";
				const color = item.status === "running" ? "warning" : item.status === "failed" ? "error" : "success";
				const hasArgsBlock = Boolean(item.argsText && item.argsText.trim());
				const hasOut = Boolean(item.output && item.output.trim());
				const hasBody = hasArgsBlock || hasOut;
				const arrow = hasBody ? (mode === "compact" ? " ▸" : " ▾") : "";
				const rawLines = hasOut && item.output ? item.output.split(/\r?\n/).length : 0;
				const countHint = mode === "compact" && rawLines > 1 ? ` ${fg(theme, "dim", `· ${rawLines}L`)}` : "";
				const prefixPart = `${fg(theme, color, glyph)} ⚙ ${bold(theme, item.name)}`;
				const suffixPart = `${countHint}${arrow ? fg(theme, "dim", arrow) : ""}`;
				const argBudget = safeW - displayWidth(prefixPart) - displayWidth(suffixPart) - 1;
				const argPart =
					item.argsSummary && argBudget >= 8
						? ` ${fg(theme, "muted", truncateDisplayWidth(item.argsSummary, argBudget, "…"))}`
						: "";
				const head = `${prefixPart}${argPart}${suffixPart}`;
				const rowIdx = lines.length;
				lines.push(truncateDisplayWidth(head, safeW, "…"));
				if (hasBody) toggleLineMap.set(rowIdx, key);
				appendToolBody(key, item.argsText, item.output, item.status === "failed", mode, safeW, lines, toggleLineMap);
				continue;
			}
			if (item.kind === "bash") {
				toolSeq += 1;
				const key = `bash:${toolSeq}`;
				const mode = effectiveToolMode(key);
				const failed = item.exitCode !== undefined && item.exitCode !== 0;
				const glyph = item.status === "running" ? "◐" : failed ? "✗" : "✓";
				const color = item.status === "running" ? "warning" : failed ? "error" : "success";
				const hasOut = Boolean(item.output && item.output.trim());
				const arrow = hasOut ? (mode === "compact" ? " ▸" : " ▾") : "";
				const rawLines = hasOut && item.output ? item.output.split(/\r?\n/).length : 0;
				const countHint = mode === "compact" && rawLines > 1 ? ` ${fg(theme, "dim", `· ${rawLines}L`)}` : "";
				const prefixPart = `${fg(theme, color, glyph)} $ `;
				const suffixPart = `${countHint}${arrow ? fg(theme, "dim", arrow) : ""}`;
				const cmdBudget = Math.max(4, safeW - displayWidth(prefixPart) - displayWidth(suffixPart));
				const rowIdx = lines.length;
				lines.push(
					truncateDisplayWidth(
						`${prefixPart}${truncateDisplayWidth(item.command, cmdBudget, "…")}${suffixPart}`,
						safeW,
						"…",
					),
				);
				if (hasOut) toggleLineMap.set(rowIdx, key);
				appendToolBody(key, undefined, item.output, failed, mode, safeW, lines, toggleLineMap);
				continue;
			}
			if (item.kind === "log") {
				for (const line of wrapIndentedLines(item.text, safeW, "")) {
					lines.push(truncateDisplayWidth(fg(theme, "toolOutput", line), safeW, ""));
				}
				lines.push("");
				continue;
			}
			if (item.kind === "status") {
				const role = item.severity === "warning" ? "warning" : item.severity === "success" ? "success" : "dim";
				lines.push(truncateDisplayWidth(fg(theme, role, `· ${item.text}`), safeW, "…"));
				continue;
			}
			if (item.kind === "error") {
				for (const line of wrapIndentedLines(`✗ ${item.text}`, safeW, "")) {
					lines.push(truncateDisplayWidth(fg(theme, "error", line), safeW, ""));
				}
			}
		}

		while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
		return { lines, toggleLineMap };
	};

	const getRenderedTimeline = (detail: SubagentRunDetail, width: number): TimelineRenderResult => {
		if (
			timelineCache &&
			timelineCache.detail === detail &&
			timelineCache.width === width &&
			timelineCache.toolFoldMode === toolFoldMode &&
			timelineCache.thinkingMode === thinkingMode &&
			timelineCache.overrideVersion === overrideVersion
		) {
			return timelineCache.result;
		}
		const result = renderTimeline(detail.items, width);
		timelineCache = {
			detail,
			width,
			toolFoldMode,
			thinkingMode,
			overrideVersion,
			result,
		};
		return result;
	};

	const selectByRun = (nextRun: SubagentRunSummary | undefined, idFallback?: string): void => {
		const targetId = nextRun?.id ?? idFallback;
		if (selectedId !== targetId) itemTierOverrides.clear();
		selectedId = targetId;
		scroll = 0;
		followTail = defaultFollowTailFor(nextRun);
		timelineCache = undefined;
	};

	const selectRunById = (taskId: string): void => {
		const target = options.listRuns().find((r) => r.id === taskId);
		if (target && !matchesFilter(target, filterMode)) filterMode = "all";
		selectByRun(target, taskId);
	};

	const switchSelectedByOffset = (delta: number): boolean => {
		const runs = getVisibleRuns();
		if (runs.length <= 1) return false;
		const { index } = resolveSelectedRun(runs);
		const nextIdx = Math.max(0, Math.min(runs.length - 1, index + delta));
		if (nextIdx === index) return false;
		selectByRun(runs[nextIdx]!);
		return true;
	};

	const scrollBy = (delta: number): void => {
		const next = Math.max(0, Math.min(lastMaxScroll, scroll + delta));
		scroll = next;
		if (delta < 0) {
			followTail = false;
		} else if (delta > 0 && lastMaxScroll > 0 && next >= lastMaxScroll) {
			const activeRun = selectedId ? getVisibleRuns().find((r) => r.id === selectedId) : undefined;
			if (activeRun && isActiveSubagentStatus(activeRun.status)) {
				followTail = true;
			}
		}
	};

	const sidebarScrollBy = (delta: number): void => {
		const runs = getVisibleRuns();
		sidebarScroll = Math.max(0, Math.min(Math.max(0, runs.length - 1), sidebarScroll + delta));
	};

	const deleteOverridesWithPrefix = (prefixes: readonly string[]): void => {
		for (const key of [...itemTierOverrides.keys()]) {
			if (prefixes.some((p) => key.startsWith(p))) itemTierOverrides.delete(key);
		}
		overrideVersion += 1;
	};

	return {
		invalidate() {
			detailCache.clear();
			timelineCache = undefined;
		},

		selectTask(taskId: string) {
			if (selectedId !== taskId) selectRunById(taskId);
		},

		refresh() {
			detailCache.clear();
			timelineCache = undefined;
			options.onRefresh?.();
		},

		dispose() {
			disposed = true;
			detailCache.clear();
			timelineCache = undefined;
			itemTierOverrides.clear();
		},

		getState() {
			return {
				selectedId,
				scroll,
				followTail,
				toolExpandedAll: toolFoldMode !== "compact",
				showThinking: thinkingMode !== "hidden",
				toolFoldMode,
				thinkingMode,
				filterMode,
			};
		},

		handleMouse(event: SubagentViewerMouseEvent) {
			if (disposed) return undefined;
			const col = event.col ?? event.x ?? 0;
			const row = event.row ?? event.y ?? 0;

			if (event.type === "wheel") {
				const delta = Number(event.wheelDelta ?? 0);
				if (!Number.isFinite(delta) || delta === 0) return undefined;
				if (lastIsSplit) {
					if (col <= lastLeftWidth) sidebarScrollBy(delta);
					else scrollBy(delta);
				} else if (lastListStartRow >= 0 && row >= lastListStartRow && row <= lastListEndRow) {
					sidebarScrollBy(delta);
				} else {
					scrollBy(delta);
				}
				return { handled: true, render: true };
			}

			const isLeftPane = !lastIsSplit || col < lastLeftWidth;
			const isRightPane = !lastIsSplit || col >= lastLeftWidth + 3;
			const taskHit = isLeftPane ? rowTaskMap.get(row) : undefined;
			const toggleKey = isRightPane ? rowToggleMap.get(row) : undefined;
			const isCloseHit = row === 0 && col >= Math.max(0, lastWidth - 9);
			if (event.type === "press") {
				if (isCloseHit || taskHit || toggleKey) {
					return { handled: true };
				}
				return undefined;
			}

			if (!isLeftClickEvent(event)) return undefined;

			if (isCloseHit) {
				options.onClose();
				return { handled: true, render: true };
			}

			if (taskHit) {
				const changed = selectedId !== taskHit;
				if (changed) selectRunById(taskHit);
				return { handled: true, focus: true, render: changed };
			}

			if (toggleKey) {
				const current = itemTierOverrides.get(toggleKey);
				if (toggleKey.startsWith("tool:") || toggleKey.startsWith("bash:")) {
					const effective = current ?? toolFoldMode;
					itemTierOverrides.set(toggleKey, effective === "full" ? "compact" : "full");
				} else if (toggleKey.startsWith("think:")) {
					const isFull = current === "full" || (current === undefined && thinkingMode === "full");
					itemTierOverrides.set(toggleKey, isFull ? "compact" : "full");
				} else {
					itemTierOverrides.set(toggleKey, current === "full" ? "compact" : "full");
				}
				overrideVersion += 1;
				followTail = false;
				return { handled: true, render: true };
			}

			return { handled: true, focus: true };
		},

		handleInput(data: string) {
			if (disposed) return;
			if (matchesKey(data, "escape") || matchesKey(data, "q") || matchesKey(data, "ctrl+c")) {
				options.onClose();
				return;
			}
			if (matchesKey(data, "ctrl+o")) {
				const idx = TOOL_FOLD_CYCLE.indexOf(toolFoldMode);
				toolFoldMode = TOOL_FOLD_CYCLE[(idx + 1) % TOOL_FOLD_CYCLE.length]!;
				deleteOverridesWithPrefix(["tool:", "bash:"]);
				return;
			}
			if (matchesKey(data, "ctrl+t")) {
				const idx = THINKING_CYCLE.indexOf(thinkingMode);
				thinkingMode = THINKING_CYCLE[(idx + 1) % THINKING_CYCLE.length]!;
				deleteOverridesWithPrefix(["think:"]);
				return;
			}
			if (matchesKey(data, "f")) {
				const idx = FILTER_CYCLE.indexOf(filterMode);
				filterMode = FILTER_CYCLE[(idx + 1) % FILTER_CYCLE.length]!;
				sidebarScroll = 0;
				resolveSelectedRun(getVisibleRuns());
				return;
			}
			if (matchesKey(data, "r")) {
				detailCache.clear();
				timelineCache = undefined;
				options.onRefresh?.();
				return;
			}
			const sgr = parseSgrMouse(data);
			if (sgr) {
				if (sgr.wheelDelta) {
					this.handleMouse({ type: "wheel", row: sgr.row, col: sgr.col, wheelDelta: sgr.wheelDelta });
				} else if (sgr.isClick) {
					this.handleMouse({ type: "click", row: sgr.row, col: sgr.col, button: "left" });
				}
				return;
			}
			if (matchesKey(data, "left") || matchesKey(data, "[")) {
				switchSelectedByOffset(-1);
				return;
			}
			if (matchesKey(data, "right") || matchesKey(data, "]") || matchesKey(data, "tab")) {
				const runs = getVisibleRuns();
				if (matchesKey(data, "tab") && runs.length > 1) {
					const { index } = resolveSelectedRun(runs);
					selectByRun(runs[(index + 1) % runs.length]!);
				} else {
					switchSelectedByOffset(1);
				}
				return;
			}
			if (matchesKey(data, "down") || matchesKey(data, "j")) {
				scrollBy(1);
				return;
			}
			if (matchesKey(data, "up") || matchesKey(data, "k")) {
				scrollBy(-1);
				return;
			}
			if (matchesKey(data, "pageDown")) {
				scrollBy(Math.max(3, Math.floor(lastViewportHeight * 0.75)));
				return;
			}
			if (matchesKey(data, "pageUp")) {
				scrollBy(-Math.max(3, Math.floor(lastViewportHeight * 0.75)));
				return;
			}
			if (matchesKey(data, "home") || matchesKey(data, "g")) {
				scroll = 0;
				followTail = false;
				return;
			}
			if (matchesKey(data, "end") || matchesKey(data, "G")) {
				scroll = lastMaxScroll;
				followTail = true;
			}
		},

		render(width: number): string[] {
			const safeW = Math.max(24, Math.floor(width || 80));
			const totalH = Math.max(10, Math.floor(options.getHeight?.() ?? process.stdout.rows ?? 36));
			lastWidth = safeW;
			rowTaskMap = new Map();
			rowToggleMap = new Map();

			const allRuns = options.listRuns();
			const runs = filterRuns(allRuns, filterMode);
			const closeBtn = fg(theme, "error", "[× Esc]");
			const closeWidth = displayWidth(closeBtn);
			const divider = fg(theme, "dim", "─".repeat(safeW));

			if (runs.length === 0) {
				lastIsSplit = false;
				lastListStartRow = -1;
				lastListEndRow = -1;
				lastMaxScroll = 0;
				lastViewportHeight = Math.max(1, totalH - 4);
				const isFilteredEmpty = allRuns.length > 0 && filterMode !== "all";
				const headLeft = `${fg(theme, "accent", "◈")} ${bold(theme, "Subagents")}${isFilteredEmpty ? ` ${fg(theme, "accent", `[${filterMode}]`)}` : ""} ${fg(theme, "dim", "· empty")}`;
				const headPad = Math.max(1, safeW - displayWidth(headLeft) - closeWidth);
				const topLine = truncateDisplayWidth(
					`${truncateDisplayWidth(headLeft, Math.max(8, safeW - closeWidth - 1), "…")}${" ".repeat(headPad)}${closeBtn}`,
					safeW,
					"",
				);
				const out = [topLine, divider];
				out.push(
					truncateDisplayWidth(
						fg(
							theme,
							"dim",
							isFilteredEmpty
								? `  No items match filter "${filterMode}". Press f to switch.`
								: "  No subagent or background tasks in this session yet.",
						),
						safeW,
						"…",
					),
				);
				while (out.length < totalH - 2) out.push("");
				out.push(divider);
				out.push(
					truncateDisplayWidth(
						fg(
							theme,
							"dim",
							isFilteredEmpty
								? "  Press f to switch filter · esc close"
								: "  Run subagent_run / bg_delegate / bg_run or press esc to close",
						),
						safeW,
						"…",
					),
				);
				return finalizeViewportLines(out, safeW);
			}

			const { run: currentRun, index: selectedIndex } = resolveSelectedRun(runs);
			const activeRun = currentRun!;
			const detail = getDetail(activeRun);
			const run = detail.summary;
			const statusGlyph = subagentStatusGlyph(run.status);
			const statusColor = subagentStatusColor(run.status);
			const duration = formatSubagentDuration(run);
			const headTitleBudget = Math.max(10, safeW - closeWidth - 36);
			const headLeft = [
				`${fg(theme, "accent", "◈")} ${bold(theme, "Subagents")}`,
				filterMode !== "all" ? fg(theme, "accent", `[${filterMode}]`) : undefined,
				fg(theme, "accent", `${selectedIndex + 1}/${runs.length}`),
				bold(theme, truncateDisplayWidth(safeRunTitle(run), headTitleBudget, "…")),
				fg(theme, statusColor, `${statusGlyph} ${run.status}`),
				duration ? fg(theme, "dim", duration) : undefined,
			]
				.filter(Boolean)
				.join(" · ");
			const fittedHeadLeft = truncateDisplayWidth(headLeft, Math.max(8, safeW - closeWidth - 1), "…");
			const headGap = Math.max(1, safeW - displayWidth(fittedHeadLeft) - closeWidth);
			const topRow = truncateDisplayWidth(`${fittedHeadLeft}${" ".repeat(headGap)}${closeBtn}`, safeW, "");
			const out: string[] = [topRow, divider];

			const isSplit = safeW >= 96;
			lastIsSplit = isSplit;

			const buildTaskCell = (entry: SubagentRunSummary, cellWidth: number): string => {
				const selected = entry.id === run.id;
				const badge = subagentProviderBadge(entry.provider);
				const g = subagentStatusGlyph(entry.status);
				const sc = subagentStatusColor(entry.status);
				const dur = formatSubagentDuration(entry);
				const marker = selected ? fg(theme, "accent", "▸") : " ";
				const prefixTag = badge ? `${badge}:` : "";
				const durPart = dur ? ` ${fg(theme, "dim", dur)}` : "";
				const fixedWidth = displayWidth(`${marker} ${g} ${prefixTag}`) + displayWidth(durPart);
				const nameBudget = Math.max(4, cellWidth - fixedWidth);
				const safeTitle = safeRunTitle(entry);
				const clippedName = truncateDisplayWidth(safeTitle, nameBudget, "…");
				const raw = `${marker} ${fg(theme, sc, g)} ${prefixTag ? fg(theme, "dim", prefixTag) : ""}${clippedName}${durPart}`;
				const padded = padDisplayWidth(raw, cellWidth);
				return selected ? highlightRow(padded, theme) : padded;
			};

			const traceBadge = formatTraceSummary(detail.items);
			const buildMetaLines = (metaWidth: number): string[] => {
				const line1 = formatSubagentMetaSummary(run, theme, true);
				const line2Parts = [
					traceBadge,
					run.task && run.task !== run.command
						? `task: ${firstNonEmptyLine(run.task, Math.max(16, metaWidth - 20))}`
						: undefined,
					run.command ? `cmd: ${firstNonEmptyLine(run.command, Math.max(16, metaWidth - 20))}` : undefined,
					run.lastActivity ? `last: ${firstNonEmptyLine(run.lastActivity, 28)}` : undefined,
					run.outputPath ? `out: ${run.outputPath}` : undefined,
				].filter(Boolean);
				const result: string[] = [truncateDisplayWidth(line1, metaWidth, "…")];
				if (line2Parts.length > 0 && metaWidth >= 24) {
					result.push(truncateDisplayWidth(fg(theme, "dim", line2Parts.join(" · ")), metaWidth, "…"));
				}
				result.push(fg(theme, "dim", "─".repeat(metaWidth)));
				return result;
			};

			const appendFooter = (totalLines: number, viewportHeight: number, hintRaw: string): void => {
				const scrollBadge =
					totalLines > viewportHeight
						? `[${scroll + 1}-${Math.min(totalLines, scroll + viewportHeight)}/${totalLines}]`
						: "";
				const badgePart = scrollBadge ? fg(theme, "accent", scrollBadge) : "";
				const badgeW = displayWidth(badgePart);
				const fittedHint = truncateDisplayWidth(
					fg(theme, "dim", hintRaw),
					Math.max(8, safeW - (badgeW > 0 ? badgeW + 1 : 0)),
					"…",
				);
				const pad = Math.max(1, safeW - displayWidth(fittedHint) - badgeW);
				out.push(divider);
				out.push(
					truncateDisplayWidth(
						badgePart ? `${fittedHint}${" ".repeat(pad)}${badgePart}` : fittedHint,
						safeW,
						"",
					),
				);
			};

			if (isSplit) {
				const leftWidth = Math.max(24, Math.min(34, Math.floor(safeW * 0.28)));
				const gap = ` ${fg(theme, "dim", "┆")} `;
				const rightWidth = Math.max(20, safeW - leftWidth - 3);
				lastLeftWidth = leftWidth;
				lastListStartRow = -1;
				lastListEndRow = -1;

				const bodyHeight = Math.max(4, totalH - 4);
				if (selectedIndex < sidebarScroll) sidebarScroll = selectedIndex;
				if (selectedIndex >= sidebarScroll + bodyHeight) sidebarScroll = selectedIndex - bodyHeight + 1;
				sidebarScroll = Math.max(0, Math.min(Math.max(0, runs.length - bodyHeight), sidebarScroll));

				const metaLines = buildMetaLines(rightWidth);
				const viewportHeight = Math.max(1, bodyHeight - metaLines.length);
				lastViewportHeight = viewportHeight;

				const renderedTimeline = getRenderedTimeline(detail, rightWidth);
				const maxScroll = Math.max(0, renderedTimeline.lines.length - viewportHeight);
				lastMaxScroll = maxScroll;
				if (followTail) scroll = maxScroll;
				if (scroll > maxScroll) scroll = maxScroll;

				const visibleRight = [
					...metaLines,
					...renderedTimeline.lines.slice(scroll, scroll + viewportHeight),
				];

				for (let i = 0; i < bodyHeight; i += 1) {
					const termRow = out.length;
					const taskIdx = sidebarScroll + i;
					const leftTask = taskIdx < runs.length ? runs[taskIdx] : undefined;
					if (leftTask) rowTaskMap.set(termRow, leftTask.id);
					const leftCell = leftTask ? buildTaskCell(leftTask, leftWidth) : " ".repeat(leftWidth);

					const timelineOffset = i - metaLines.length;
					if (timelineOffset >= 0) {
						const tlIndex = scroll + timelineOffset;
						const toggleKey = renderedTimeline.toggleLineMap.get(tlIndex);
						if (toggleKey) rowToggleMap.set(termRow, toggleKey);
					}
					const cleanLeft = sanitizeSplitCell(leftCell, leftWidth);
					const cleanRight = sanitizeSplitCell(visibleRight[i] ?? "", rightWidth);
					out.push(truncateDisplayWidth(`${cleanLeft}${gap}${cleanRight}`, safeW, ""));
				}

				appendFooter(
					renderedTimeline.lines.length,
					viewportHeight,
					`↑↓/g/G scroll · ←→/click task · f filter(${filterMode}) · ctrl+o tools(${toolFoldMode}) · ctrl+t think(${thinkingMode}) · r refresh · esc close`,
				);
				return finalizeViewportLines(out, safeW);
			}

			// Narrow / stacked mode (< 96 cols)
			lastLeftWidth = safeW;
			const availableBody = Math.max(4, totalH - 4);
			const listHeight = Math.min(runs.length, Math.max(1, Math.min(4, Math.floor(availableBody * 0.28))));
			if (selectedIndex < sidebarScroll) sidebarScroll = selectedIndex;
			if (selectedIndex >= sidebarScroll + listHeight) sidebarScroll = selectedIndex - listHeight + 1;
			sidebarScroll = Math.max(0, Math.min(Math.max(0, runs.length - listHeight), sidebarScroll));

			lastListStartRow = out.length;
			for (let i = 0; i < listHeight; i += 1) {
				const taskIdx = sidebarScroll + i;
				const entry = runs[taskIdx];
				const termRow = out.length;
				if (entry) {
					rowTaskMap.set(termRow, entry.id);
					out.push(buildTaskCell(entry, safeW));
				} else {
					out.push("");
				}
			}
			lastListEndRow = out.length - 1;
			out.push(divider);

			const metaLines = buildMetaLines(safeW);
			const usedAfterHeader = out.length - 2;
			const remainingBody = Math.max(1, availableBody - usedAfterHeader);
			const shownMeta = metaLines.slice(0, Math.max(1, Math.min(metaLines.length, remainingBody - 1)));
			for (const m of shownMeta) out.push(m);

			const viewportHeight = Math.max(1, availableBody - (out.length - 2));
			lastViewportHeight = viewportHeight;
			const renderedTimeline = getRenderedTimeline(detail, safeW);
			const maxScroll = Math.max(0, renderedTimeline.lines.length - viewportHeight);
			lastMaxScroll = maxScroll;
			if (followTail) scroll = maxScroll;
			if (scroll > maxScroll) scroll = maxScroll;

			for (let i = 0; i < viewportHeight; i += 1) {
				const termRow = out.length;
				const tlIndex = scroll + i;
				const toggleKey = renderedTimeline.toggleLineMap.get(tlIndex);
				if (toggleKey) rowToggleMap.set(termRow, toggleKey);
				out.push(truncateDisplayWidth(renderedTimeline.lines[tlIndex] ?? "", safeW, ""));
			}

			appendFooter(
				renderedTimeline.lines.length,
				viewportHeight,
				`↑↓/g/G · ←→ · f(${filterMode}) · ctrl+o(${toolFoldMode}) · ctrl+t(${thinkingMode}) · esc`,
			);
			return finalizeViewportLines(out, safeW);
		},
	};
}
