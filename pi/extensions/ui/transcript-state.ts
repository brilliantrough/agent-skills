/**
 * 纯无依赖的转录状态与无边框格式化层（不含任何 @earendil-works/* 导入与框线字符）。
 *
 * 职责：
 * 1. 基于 content 签名拆出 thinking 块（不改写原消息对象，避免缓存滞后与 readonly 崩溃）；
 * 2. 统一按轮次把 bash / read / edit / write / grep / find / ls / MCP 工具聚成可折叠分组；
 * 3. 在停止/出错/切换分支时稳定收敛状态，杜绝空 `()` 分组与假死 `Running(...)`。
 */

export type TranscriptToolStatus = "running" | "done" | "error";
export type TranscriptFoldMode = "clean" | "compact" | "full";

export function normalizeTranscriptMode(value: unknown): TranscriptFoldMode {
	return value === "clean" || value === "compact" || value === "full" ? value : "clean";
}

export interface ContentBlockLike {
	type?: unknown;
	thinking?: unknown;
	text?: unknown;
	id?: unknown;
	name?: unknown;
	arguments?: unknown;
}

export interface AssistantMessageLike {
	role?: unknown;
	content?: unknown;
	stopReason?: unknown;
	errorMessage?: unknown;
}

export interface ToolResultLike {
	content?: unknown;
	details?: unknown;
	isError?: unknown;
	durationMs?: unknown;
}

export interface ExtractedThinking {
	filteredMessage: Record<string, unknown>;
	thinkingText: string;
	thinkingLines: number;
	hasThinking: boolean;
	hasVisibleText: boolean;
	hasToolCalls: boolean;
}

export interface TranscriptToolItem {
	toolCallId: string;
	toolName: string;
	args: Record<string, unknown>;
	status: TranscriptToolStatus;
	isError: boolean;
	durationMs?: number;
	diffAdded?: number;
	diffRemoved?: number;
	errorPreview?: string;
	hasResult?: boolean;
}

export interface TranscriptThoughtItem {
	kind: "thinking";
	memberId: string;
	messageKey: string;
	thinkingText: string;
	thinkingLines: number;
	streaming: boolean;
}

export type TranscriptActivityMember =
	| TranscriptThoughtItem
	| (TranscriptToolItem & { kind: "tool"; memberId: string });

export interface TranscriptGroup {
	id: string;
	turnIndex: number;
	settled: boolean;
	items: TranscriptToolItem[];
	itemIds: string[];
	members: TranscriptActivityMember[];
	memberIds: string[];
	thoughtCount: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const UNSAFE_TEXT_RE = /[\u001b\u009b\r\t\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const UNSAFE_LINE_RE = /[\u001b\u009b\r\n\t\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
const FRAME_OVERWRITE_SPLIT_RE = /(?:\r|\u001b\[[01]?G(?:\u001b\[[02]?[KJ])*|\u001b\[2K)+/;
const SGR_TOKEN_RE = /\u001b\[[0-9;]*m/g;

function stripControlSequencesRaw(segment: string): string {
	return segment
		.replace(/\u001b[PX^_][\s\S]*?(?:\u001b\\|$)/g, "")
		.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|(?=\u001b)|$)/g, "")
		.replace(/\u001b\[[0-?]*[ -/]*[@-~]?/g, "")
		.replace(/\u009b[0-?]*[ -/]*[@-~]?/g, "")
		.replace(/\u001b[ -/]+[0-~]/g, "")
		.replace(/\u001b[0-~]/g, "")
		.replace(/\t/g, "  ")
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

/** 清洗外部文本中的 ANSI/OSC/CSI 控制转义与覆盖式 `\r` 进度帧，仅保留安全可打印文本。 */
export function sanitizeTerminalText(text: string): string {
	if (!text || !UNSAFE_TEXT_RE.test(text)) return text;
	const normalized = text.replace(/\r\n/g, "\n");
	const outLines: string[] = [];
	for (const rawLine of normalized.split("\n")) {
		const frames = rawLine.split(FRAME_OVERWRITE_SPLIT_RE);
		if (frames.length <= 1) {
			outLines.push(stripControlSequencesRaw(rawLine));
			continue;
		}
		let lastFrame = "";
		for (const frame of frames) {
			const cleaned = stripControlSequencesRaw(frame);
			if (cleaned.length > 0) lastFrame = cleaned;
		}
		outLines.push(lastFrame);
	}
	return outLines.join("\n");
}

/** 单行终端控制隔离：保留合法 SGR 颜色序列，剔除光标移动/清屏/OSC/Tab 与残留 ESC。 */
export function stripNonSgrTerminalControls(line: string): string {
	if (!line || !UNSAFE_LINE_RE.test(line)) return line;
	SGR_TOKEN_RE.lastIndex = 0;
	let out = "";
	let lastIdx = 0;
	for (let match = SGR_TOKEN_RE.exec(line); match; match = SGR_TOKEN_RE.exec(line)) {
		if (match.index > lastIdx) {
			out += stripControlSequencesRaw(line.slice(lastIdx, match.index)).replace(/\n/g, " ");
		}
		out += match[0];
		lastIdx = match.index + match[0].length;
	}
	if (lastIdx < line.length) {
		out += stripControlSequencesRaw(line.slice(lastIdx)).replace(/\n/g, " ");
	}
	return out;
}

/** 清洗外部文本中的控制字符并将连续空白折合为单空格。 */
export function sanitizeInlineText(text: string): string {
	return sanitizeTerminalText(text).replace(/\s+/g, " ").trim();
}

function asInline(value: unknown, maxLen = 72): string {
	if (typeof value !== "string") return "";
	const collapsed = sanitizeInlineText(value);
	if (!collapsed) return "";
	return truncateDisplayWidth(collapsed, maxLen, "…");
}

const ANSI_CSI_PREFIX = /^\u001b\[[0-?]*[ -/]*[@-~]/;
const ANSI_OSC_PREFIX = /^\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/;

function isWideCodePoint(cp: number): boolean {
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		cp === 0x2329 ||
		cp === 0x232a ||
		(cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe10 && cp <= 0xfe19) ||
		(cp >= 0xfe30 && cp <= 0xfe6f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
}

function charCellWidth(ch: string): number {
	const cp = ch.codePointAt(0);
	if (cp === undefined || cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
	if ((cp >= 0x0300 && cp <= 0x036f) || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x200d) return 0;
	return isWideCodePoint(cp) ? 2 : 1;
}

function nextAnsiToken(text: string, index: number): string | undefined {
	if (text[index] !== "\u001b") return undefined;
	const rest = text.slice(index);
	return ANSI_CSI_PREFIX.exec(rest)?.[0] ?? ANSI_OSC_PREFIX.exec(rest)?.[0];
}

/** 零依赖终端列宽计算（跳过 CSI/OSC 转义，中文与全角字符计 2 列）。 */
export function displayWidth(text: string): number {
	let width = 0;
	for (let i = 0; i < text.length; ) {
		const ansi = nextAnsiToken(text, i);
		if (ansi) {
			i += ansi.length;
			continue;
		}
		const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
		width += charCellWidth(ch);
		i += ch.length;
	}
	return width;
}

/** 按终端列宽安全裁切（保留已有 ANSI 前缀，超宽才截断并在末尾复位）。 */
export function truncateDisplayWidth(text: string, maxWidth: number, ellipsis = "…"): string {
	if (maxWidth <= 0) return "";
	if (displayWidth(text) <= maxWidth) return text;
	const ellipsisWidth = ellipsis ? displayWidth(ellipsis) : 0;
	const useEllipsis = Boolean(ellipsis && maxWidth > ellipsisWidth);
	const budget = useEllipsis ? maxWidth - ellipsisWidth : maxWidth;
	let width = 0;
	let out = "";
	let hasAnsi = false;
	for (let i = 0; i < text.length; ) {
		const ansi = nextAnsiToken(text, i);
		if (ansi) {
			out += ansi;
			hasAnsi = true;
			i += ansi.length;
			continue;
		}
		const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
		const cw = charCellWidth(ch);
		if (width + cw > budget) break;
		out += ch;
		width += cw;
		i += ch.length;
	}
	const clipped = useEllipsis ? `${out}${ellipsis}` : out;
	return hasAnsi ? `${clipped}\u001b[0m` : clipped;
}

/** 按终端真实列宽裁切并右补空格，确保输出宽度精确等于 `width`。 */
export function padDisplayWidth(text: string, width: number): string {
	if (width <= 0) return "";
	const clipped = displayWidth(text) > width ? truncateDisplayWidth(text, width, "") : text;
	const pad = Math.max(0, width - displayWidth(clipped));
	return pad > 0 ? `${clipped}${" ".repeat(pad)}` : clipped;
}

/** 按终端真实列宽（CJK 计 2 列）软折行并加缩进，保证每行显示宽度 <= width。 */
export function wrapIndentedLines(text: string, width: number, indent = "  "): string[] {
	const safeText = sanitizeTerminalText(text);
	if (!safeText.trim()) return [];
	const safeWidth = Math.max(4, Math.floor(width));
	const effectiveIndent = safeWidth - displayWidth(indent) >= 2 ? indent : "";
	const innerWidth = Math.max(2, safeWidth - displayWidth(effectiveIndent));
	const out: string[] = [];
	for (const rawLine of safeText.split(/\r?\n/)) {
		if (!rawLine.trim()) {
			out.push("");
			continue;
		}
		let cur = "";
		let curWidth = 0;
		let lastSpaceOutLen = -1;
		let afterSpaceStart = 0;
		const chars = Array.from(rawLine);
		let idx = 0;
		while (idx < chars.length) {
			const ch = chars[idx]!;
			const cw = charCellWidth(ch);
			if (ch === " ") {
				if (curWidth + cw <= innerWidth) {
					lastSpaceOutLen = cur.length;
					cur += ch;
					curWidth += cw;
					afterSpaceStart = idx + 1;
					idx += 1;
					continue;
				}
				out.push(`${effectiveIndent}${cur.trimEnd()}`);
				cur = "";
				curWidth = 0;
				lastSpaceOutLen = -1;
				while (idx < chars.length && chars[idx] === " ") idx += 1;
				continue;
			}
			if (curWidth + cw > innerWidth && curWidth > 0) {
				if (
					lastSpaceOutLen >= 0 &&
					displayWidth(cur.slice(0, lastSpaceOutLen)) >= Math.floor(innerWidth * 0.4)
				) {
					out.push(`${effectiveIndent}${cur.slice(0, lastSpaceOutLen).trimEnd()}`);
					idx = afterSpaceStart;
				} else {
					out.push(`${effectiveIndent}${cur}`);
				}
				cur = "";
				curWidth = 0;
				lastSpaceOutLen = -1;
				continue;
			}
			cur += ch;
			curWidth += cw;
			idx += 1;
		}
		if (cur.length > 0) out.push(`${effectiveIndent}${cur}`);
	}
	return out;
}

export function firstNonEmptyLine(text: string, maxWidth = 64): string {
	const safeText = sanitizeTerminalText(text);
	const line = safeText.split(/\r\n|\r|\n/).find((item) => item.trim())?.trim() ?? "";
	if (!line) return "";
	return truncateDisplayWidth(line, Math.max(1, maxWidth), "…");
}

/** 识别相邻同类纯错误消息：仅把独立的 16–128 位含字母十六进制或 UUID 槽位化，保留前缀 ID 与短数字。 */
export function errorAffixKey(text: string): string {
	const parts: Array<string | ["hex" | "uuid"]> = [];
	let cursor = 0;
	const opaqueId = /(?<![\w-])(?:[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}|[\da-f]{16,128})(?![\w-])/giu;
	for (const match of text.matchAll(opaqueId)) {
		const kind = match[0].includes("-") ? "uuid" : "hex";
		if (kind === "hex" && !/[a-f]/iu.test(match[0])) continue;
		parts.push(text.slice(cursor, match.index), [kind]);
		cursor = match.index + match[0].length;
	}
	parts.push(text.slice(cursor));
	return JSON.stringify(parts);
}

function compactPath(raw: unknown, maxLen = 44): string {
	if (typeof raw !== "string") return "";
	const clean = raw.replace(/\\/g, "/").trim();
	if (!clean) return "";
	if (clean.length <= maxLen) return clean;
	const parts = clean.split("/").filter(Boolean);
	if (parts.length <= 2) return `…${clean.slice(-(maxLen - 1))}`;
	const tail = parts.slice(-2).join("/");
	return tail.length + 2 <= maxLen ? `…/${tail}` : `…${tail.slice(-(maxLen - 1))}`;
}

function safeJsonSize(value: unknown): number {
	if (!value || typeof value !== "object") return 0;
	try {
		return JSON.stringify(value).length;
	} catch {
		return Object.keys(value as Record<string, unknown>).length;
	}
}

const assistantObjectSeq = new WeakMap<object, number>();
let nextAssistantObjectId = 1;

/** 为 Assistant 消息生成稳定标识（时间戳 → 首个 toolCall id → 对象实例序）。 */
export function assistantMessageKey(message: unknown): string {
	if (!isRecord(message)) return "msg:invalid";
	const ts = (message as { timestamp?: unknown }).timestamp;
	if (typeof ts === "number" || typeof ts === "string") return `ts:${String(ts)}`;
	// 一旦未带时间戳的流式消息分配过对象身份，后续原地 push toolCall 不得漂移到 tc: 键。
	const existingSeq = assistantObjectSeq.get(message);
	if (existingSeq !== undefined) return `obj:${existingSeq}`;
	const content = Array.isArray(message.content) ? message.content : [];
	for (const part of content) {
		if (isRecord(part) && part.type === "toolCall" && typeof part.id === "string" && part.id) {
			return `tc:${part.id}`;
		}
	}
	const seq = nextAssistantObjectId++;
	assistantObjectSeq.set(message, seq);
	return `obj:${seq}`;
}

/**
 * 为 AssistantMessage 生成确定性内容签名。
 * Pi 流式更新会原地对 message.content 调用 push；长度或分段变化必使签名失效。
 */
export function thinkingSignature(message: unknown): string {
	if (!isRecord(message)) return "empty";
	const content = Array.isArray(message.content) ? message.content : [];
	const parts: string[] = [
		String(content.length),
		typeof message.stopReason === "string" ? message.stopReason : "",
		typeof message.errorMessage === "string" ? String(message.errorMessage.length) : "",
	];
	for (const block of content) {
		if (!isRecord(block)) {
			parts.push("x");
			continue;
		}
		const type = typeof block.type === "string" ? block.type : "";
		if (type === "thinking") {
			parts.push(`T:${typeof block.thinking === "string" ? block.thinking.length : 0}`);
		} else if (type === "text") {
			parts.push(`X:${typeof block.text === "string" ? block.text.length : 0}`);
		} else if (type === "toolCall") {
			const id = typeof block.id === "string" ? block.id : "";
			const name = typeof block.name === "string" ? block.name : "";
			parts.push(`C:${id}:${name}:${safeJsonSize(block.arguments)}`);
		} else {
			parts.push(`O:${type}`);
		}
	}
	return parts.join("|");
}

/** 浅拷贝并拆离 thinking 块，合并多段非空思考，不修改原数组。 */
export function extractThinkingBlocks(message: unknown): ExtractedThinking {
	if (!isRecord(message)) {
		return {
			filteredMessage: {},
			thinkingText: "",
			thinkingLines: 0,
			hasThinking: false,
			hasVisibleText: false,
			hasToolCalls: false,
		};
	}
	const rawContent = Array.isArray(message.content) ? message.content : [];
	const filteredContent: unknown[] = [];
	const thinkingParts: string[] = [];
	let hasVisibleText = false;
	let hasToolCalls = false;

	for (const item of rawContent) {
		if (isRecord(item) && item.type === "thinking") {
			const trimmed = typeof item.thinking === "string" ? item.thinking.trim() : "";
			if (trimmed) thinkingParts.push(trimmed);
			continue;
		}
		if (isRecord(item) && item.type === "text" && typeof item.text === "string" && item.text.trim()) {
			hasVisibleText = true;
		} else if (isRecord(item) && item.type === "toolCall") {
			hasToolCalls = true;
		}
		filteredContent.push(item);
	}

	const thinkingText = thinkingParts.join("\n\n");
	const thinkingLines = thinkingText ? thinkingText.split(/\r?\n/).length : 0;
	return {
		filteredMessage: { ...message, content: filteredContent },
		thinkingText,
		thinkingLines,
		hasThinking: thinkingText.length > 0,
		hasVisibleText,
		hasToolCalls,
	};
}

/** 渲染无边框思考标题（纯文本，不带框线或竖线）；折叠态可附首行预览。 */
export function formatThoughtHeader(
	linesCount: number,
	streaming: boolean,
	expanded: boolean,
	preview?: string,
): string {
	const suffix = expanded ? "▾" : "▸";
	const previewSuffix = !expanded && preview && preview.trim() ? ` · ${preview.trim()}` : "";
	if (streaming) {
		const countNote = linesCount > 0 ? ` (${linesCount} lines)` : "";
		return `◇ Thinking…${countNote}${previewSuffix} ${suffix}`;
	}
	const unit = linesCount === 1 ? "line" : "lines";
	return `◇ Thought (${linesCount} ${unit})${previewSuffix} ${suffix}`;
}

/** 按终端列宽折行并给每行加缩进，避免正文贴边、中文溢出或带竖线。 */
export function formatThoughtBody(text: string, width: number, indent = "  "): string[] {
	return wrapIndentedLines(text, width, indent);
}

function countEditDiff(args: Record<string, unknown>, result?: ToolResultLike): { added?: number; removed?: number } {
	if (isRecord(result?.details) && typeof result.details.diff === "string") {
		let added = 0;
		let removed = 0;
		for (const line of result.details.diff.split(/\r?\n/)) {
			if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
			else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
		}
		if (added > 0 || removed > 0) return { added, removed };
	}
	if (Array.isArray(args.edits)) {
		let added = 0;
		let removed = 0;
		for (const edit of args.edits) {
			if (!isRecord(edit)) continue;
			if (typeof edit.newText === "string") added += edit.newText.split(/\r?\n/).length;
			if (typeof edit.oldText === "string") removed += edit.oldText.split(/\r?\n/).length;
		}
		if (added > 0 || removed > 0) return { added, removed };
	}
	if (typeof args.oldText === "string" || typeof args.newText === "string") {
		return {
			added: typeof args.newText === "string" ? args.newText.split(/\r?\n/).length : 0,
			removed: typeof args.oldText === "string" ? args.oldText.split(/\r?\n/).length : 0,
		};
	}
	return {};
}

/** 无自定义 renderResult 的扩展工具在 Ctrl+O 展开时，用两格缩进渲染纯文本结果。 */
export function formatToolResultLines(result: ToolResultLike | undefined, width: number): string[] {
	if (!result || !Array.isArray(result.content)) return [];
	const chunks: string[] = [];
	for (const part of result.content) {
		if (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text) {
			chunks.push(part.text);
		}
	}
	return chunks.length === 0 ? [] : formatThoughtBody(chunks.join("\n"), width);
}

function resultTextPreview(result: ToolResultLike | undefined): string {
	if (!result || !Array.isArray(result.content)) return "";
	for (const part of result.content) {
		if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
			const line = part.text.split(/\r?\n/).find((item) => item.trim());
			if (line) return asInline(line, 68);
		}
	}
	return "";
}

export interface ToolSummaryRowOptions {
	expanded?: boolean;
	commandDisplay?: string;
}

export function extractBashCommandInline(args: Record<string, unknown>, maxLen = 60): string {
	const raw = typeof args.command === "string" ? args.command : typeof args.cmd === "string" ? args.cmd : "";
	const safeRaw = sanitizeTerminalText(raw);
	const lines = safeRaw
		.split(/\r\n|\r|\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	if (lines.length <= 1) return asInline(lines[0] ?? safeRaw, maxLen) || "shell";
	const omitted = lines.length - 1;
	const suffix = ` … (+${omitted} ${omitted === 1 ? "line" : "lines"})`;
	const headBudget = Math.max(8, maxLen - displayWidth(suffix));
	return `${truncateDisplayWidth(lines[0]!, headBudget, "").trimEnd()}${suffix}`;
}

/** 根据工具类型生成无边框单行摘要，区分 Bash / 内置文件工具 / Custom-MCP，并附单工具展开指示符。 */
export function formatToolSummaryRow(item: TranscriptToolItem, options?: ToolSummaryRowOptions): string {
	const glyph = item.status === "running" ? "◐" : item.status === "error" ? "✗" : "✓";
	const name = item.toolName.toLowerCase();
	const args = item.args;
	const arrow = options?.expanded ? " ▾" : " ▸";

	let summary: string;
	if (name === "bash") {
		const cmd = options?.commandDisplay ?? extractBashCommandInline(args);
		summary = `${glyph} $ ${cmd}`;
	} else if (name === "read") {
		const target = compactPath(args.path ?? args.file_path ?? args.filePath) || "file";
		const offset = typeof args.offset === "number" ? args.offset : undefined;
		const limit = typeof args.limit === "number" ? args.limit : undefined;
		const range = offset !== undefined
			? ` (${offset}-${limit !== undefined ? offset + limit - 1 : "…"})`
			: limit !== undefined
				? ` (1-${limit})`
				: "";
		summary = `${glyph} Read ${target}${range}`;
	} else if (name === "edit") {
		const target = compactPath(args.path ?? args.file_path ?? args.filePath) || "file";
		const counts = item.diffAdded !== undefined || item.diffRemoved !== undefined
			? ` +${item.diffAdded ?? 0} -${item.diffRemoved ?? 0}`
			: "";
		summary = `${glyph} Edit ${target}${counts}`;
	} else if (name === "write") {
		const target = compactPath(args.path ?? args.file_path ?? args.filePath) || "file";
		summary = `${glyph} Write ${target}`;
	} else if (name === "grep") {
		const pat = asInline(args.pattern ?? args.query, 32) || "*";
		const target = compactPath(args.path, 26);
		summary = `${glyph} Grep "${pat}"${target ? ` in ${target}` : ""}`;
	} else if (name === "find") {
		const pat = asInline(args.pattern ?? args.name, 36) || "*";
		summary = `${glyph} Find ${pat}`;
	} else if (name === "ls") {
		const target = compactPath(args.path ?? ".", 40) || ".";
		summary = `${glyph} Ls ${target}`;
	} else {
		const firstArg = Object.values(args).find((val) => typeof val === "string" && val.trim());
		const detail = firstArg ? ` ${asInline(firstArg, 44)}` : "";
		summary = `${glyph} ⚙ ${item.toolName}${detail}`;
	}
	return `${summary}${arrow}`;
}

export function formatGroupSummary(group: TranscriptGroup, expanded: boolean): string {
	if (group.members.length === 0 && group.items.length === 0) return "";
	const counts = new Map<string, number>();
	let failed = 0;
	let running = 0;
	const runningNames: string[] = [];
	for (const item of group.items) {
		const label = item.toolName.toLowerCase();
		counts.set(label, (counts.get(label) ?? 0) + 1);
		if (item.status === "error") failed += 1;
		else if (item.status === "running") {
			running += 1;
			if (!runningNames.includes(label)) runningNames.push(label);
		}
	}
	const streamingThought = group.members.some((m) => m.kind === "thinking" && m.streaming);
	const thoughtLabel =
		group.thoughtCount > 0 ? `${group.thoughtCount} ${group.thoughtCount === 1 ? "thought" : "thoughts"}` : "";
	const toolBreakdown = [...counts.entries()].map(([name, n]) => `${name} ${n}`).join(" · ");
	const breakdown = [toolBreakdown, thoughtLabel].filter(Boolean).join(" · ");
	const arrow = expanded ? "▾" : "▸";
	if (!group.settled && (running > 0 || streamingThought)) {
		const active = [runningNames.join(", "), thoughtLabel].filter(Boolean).join(" · ") || breakdown;
		const head = `◐ Running (${active}) ${arrow}`;
		return expanded ? `${head}  [↑ Collapse]` : head;
	}
	const leadGlyph = failed > 0 ? "✗" : "●";
	const statusWord = failed > 0 ? `${breakdown} · ${failed} failed` : breakdown;
	const head = `${leadGlyph} Done (${statusWord}) ${arrow}`;
	return expanded ? `${head}  [↑ Collapse]` : head;
}

export class TranscriptTimeline {
	private groups: TranscriptGroup[] = [];
	private callToGroupId = new Map<string, string>();
	private memberToGroupId = new Map<string, string>();
	private sealedByMessageKey = new Set<string>();
	private expandedGroups = new Set<string>();
	private collapsedGroups = new Set<string>();
	private expandedItems = new Set<string>();
	private collapsedItems = new Set<string>();
	private expandedThoughts = new Set<string>();
	private activeGroupId: string | undefined;
	private turnIndex = 0;
	private nextGroupSeq = 1;

	reset(): void {
		this.groups = [];
		this.callToGroupId.clear();
		this.memberToGroupId.clear();
		this.sealedByMessageKey.clear();
		this.clearExpansions();
		this.activeGroupId = undefined;
		this.turnIndex = 0;
		this.nextGroupSeq = 1;
	}

	clearExpansions(): void {
		this.expandedGroups.clear();
		this.collapsedGroups.clear();
		this.expandedItems.clear();
		this.collapsedItems.clear();
		this.expandedThoughts.clear();
	}

	beginAgentRun(): void {
		this.settleRun();
	}

	onUserMessage(): void {
		this.settleRun();
		this.turnIndex += 1;
		this.activeGroupId = undefined;
	}

	private ensureActiveGroup(): TranscriptGroup {
		if (this.activeGroupId) {
			const existing = this.groups.find((g) => g.id === this.activeGroupId);
			if (existing && !existing.settled) return existing;
		}
		const group: TranscriptGroup = {
			id: `grp-${this.nextGroupSeq++}`,
			turnIndex: this.turnIndex,
			settled: false,
			items: [],
			itemIds: [],
			members: [],
			memberIds: [],
			thoughtCount: 0,
		};
		this.groups.push(group);
		this.activeGroupId = group.id;
		return group;
	}

	upsertThinking(
		messageKey: string,
		thinkingText: string,
		thinkingLines: number,
		streaming: boolean,
	): TranscriptGroup | undefined {
		if (!messageKey || !thinkingText) return undefined;
		const memberId = `thinking:${messageKey}`;
		const existingGroupId = this.memberToGroupId.get(memberId);
		const existingGroup = existingGroupId ? this.groups.find((g) => g.id === existingGroupId) : undefined;
		if (existingGroup) {
			const existingMember = existingGroup.members.find(
				(candidate): candidate is TranscriptThoughtItem => candidate.kind === "thinking" && candidate.memberId === memberId,
			);
			if (existingMember) {
				existingMember.thinkingText = thinkingText;
				existingMember.thinkingLines = thinkingLines;
				existingMember.streaming = streaming;
			}
			return existingGroup;
		}
		const group = this.ensureActiveGroup();
		const member: TranscriptThoughtItem = {
			kind: "thinking",
			memberId,
			messageKey,
			thinkingText,
			thinkingLines,
			streaming,
		};
		group.members.push(member);
		group.memberIds.push(memberId);
		group.thoughtCount += 1;
		this.memberToGroupId.set(memberId, group.id);
		return group;
	}

	/** 按转录顺序吸纳思考、正式文本断组边界与 toolCall，避免重复流式文本撕裂同轮工具组。 */
	ingestAssistantMessage(message: unknown, streaming = false): void {
		if (!isRecord(message) || !Array.isArray(message.content)) return;
		const key = assistantMessageKey(message);
		const extracted = extractThinkingBlocks(message);
		if (extracted.hasThinking) {
			this.upsertThinking(key, extracted.thinkingText, extracted.thinkingLines, streaming);
		}
		if (extracted.hasVisibleText && !this.sealedByMessageKey.has(key)) {
			this.sealedByMessageKey.add(key);
			this.settleRun(false);
		}
		const calls = message.content.filter(
			(part): part is ContentBlockLike => isRecord(part) && part.type === "toolCall",
		);
		for (const call of calls) {
			const id = typeof call.id === "string" ? call.id : "";
			const name = typeof call.name === "string" ? call.name : "tool";
			const args = isRecord(call.arguments) ? call.arguments : {};
			if (id) this.upsertToolCall({ toolCallId: id, toolName: name, args });
		}
		if (
			typeof message.stopReason === "string" &&
			(message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "length")
		) {
			this.settleRun(message.stopReason !== "length");
		}
	}

	upsertToolCall(input: {
		toolCallId: string;
		toolName: string;
		args?: unknown;
		isPartial?: boolean;
		isError?: boolean;
		result?: ToolResultLike;
		durationMs?: number;
		executionStarted?: boolean;
	}): TranscriptGroup | undefined {
		const { toolCallId, toolName } = input;
		if (!toolCallId) return undefined;
		let groupId = this.callToGroupId.get(toolCallId);
		let group = groupId ? this.groups.find((g) => g.id === groupId) : undefined;
		if (!group) {
			group = this.ensureActiveGroup();
			groupId = group.id;
			this.callToGroupId.set(toolCallId, groupId);
		}
		const memberId = `tool:${toolCallId}`;
		const args = isRecord(input.args) ? input.args : {};
		let item = group.items.find((candidate) => candidate.toolCallId === toolCallId);
		if (!item) {
			item = Object.assign(
				{
					toolCallId,
					toolName,
					args,
					status: "running" as TranscriptToolStatus,
					isError: false,
				},
				{ kind: "tool" as const, memberId },
			);
			group.items.push(item);
			group.itemIds.push(toolCallId);
			group.members.push(item as TranscriptActivityMember);
			group.memberIds.push(memberId);
			this.memberToGroupId.set(memberId, groupId!);
		} else {
			item.toolName = toolName || item.toolName;
			if (Object.keys(args).length > 0) item.args = args;
		}
		if (input.isError) {
			item.status = "error";
			item.isError = true;
		} else if (input.result !== undefined && !input.isPartial) {
			item.status = input.result.isError ? "error" : "done";
			item.isError = Boolean(input.result.isError);
		} else if (input.isPartial === false && input.durationMs !== undefined) {
			item.status = input.isError ? "error" : "done";
		}
		if (input.durationMs !== undefined) item.durationMs = input.durationMs;
		if (input.result !== undefined) item.hasResult = true;
		if (toolName.toLowerCase() === "edit") {
			const counts = countEditDiff(item.args, input.result);
			if (counts.added !== undefined) item.diffAdded = counts.added;
			if (counts.removed !== undefined) item.diffRemoved = counts.removed;
		}
		if (item.status === "error") {
			const preview = resultTextPreview(input.result);
			if (preview) item.errorPreview = preview;
		}
		return group;
	}

	onToolEnd(
		toolCallId: string,
		toolName: string,
		result: ToolResultLike | undefined,
		isError: boolean,
		durationMs?: number,
	): void {
		this.upsertToolCall({
			toolCallId,
			toolName,
			isPartial: false,
			isError: isError || Boolean(result?.isError),
			result,
			durationMs,
		});
	}

	settleRun(aborted = false): void {
		for (const group of this.groups) {
			if (group.settled) continue;
			for (const item of group.items) {
				if (item.status === "running") {
					item.status = aborted ? "error" : "done";
					item.isError = aborted;
				}
			}
			for (const member of group.members) {
				if (member.kind === "thinking") member.streaming = false;
			}
			group.settled = true;
		}
		this.activeGroupId = undefined;
	}

	restoreFromEntries(entries: readonly unknown[]): void {
		this.reset();
		for (const rawEntry of entries) {
			if (!isRecord(rawEntry)) continue;
			if (rawEntry.type === "compaction") {
				this.settleRun(false);
				continue;
			}
			const entry = rawEntry.type === "message" && isRecord(rawEntry.message) ? rawEntry.message : rawEntry;
			if (entry.role === "user") {
				this.onUserMessage();
				continue;
			}
			if (entry.role === "assistant") {
				this.ingestAssistantMessage(entry, false);
				if (typeof entry.stopReason === "string" && entry.stopReason !== "toolUse") {
					this.settleRun(entry.stopReason === "aborted" || entry.stopReason === "error");
				}
				continue;
			}
			if (entry.role === "toolResult" && typeof entry.toolCallId === "string") {
				const isError = Boolean(entry.isError);
				const toolName = typeof entry.toolName === "string" ? entry.toolName : "tool";
				this.onToolEnd(entry.toolCallId, toolName, entry as ToolResultLike, isError);
			}
		}
		this.settleRun(false);
	}

	getGroup(groupId: string): TranscriptGroup | undefined {
		return this.groups.find((group) => group.id === groupId);
	}

	getGroupForCall(toolCallId: string): TranscriptGroup | undefined {
		const id = this.callToGroupId.get(toolCallId);
		return id ? this.getGroup(id) : undefined;
	}

	getGroupForThinking(messageKey: string): TranscriptGroup | undefined {
		const id = this.memberToGroupId.get(`thinking:${messageKey}`);
		return id ? this.getGroup(id) : undefined;
	}

	getThinkingMember(messageKey: string): TranscriptThoughtItem | undefined {
		const group = this.getGroupForThinking(messageKey);
		const memberId = `thinking:${messageKey}`;
		return group?.members.find(
			(member): member is TranscriptThoughtItem => member.kind === "thinking" && member.memberId === memberId,
		);
	}

	isNestedGroup(group: TranscriptGroup): boolean {
		return group.items.length > 0 || group.members.length > 1;
	}

	isAnchorMember(group: TranscriptGroup, memberId: string): boolean {
		return group.memberIds[0] === memberId;
	}

	isLastMember(group: TranscriptGroup, memberId: string): boolean {
		return group.memberIds[group.memberIds.length - 1] === memberId;
	}

	isAnchorCall(toolCallId: string): boolean {
		const group = this.getGroupForCall(toolCallId);
		return group ? group.itemIds[0] === toolCallId : false;
	}

	isGroupExpanded(groupId: string): boolean {
		return this.expandedGroups.has(groupId);
	}

	isGroupExplicitlyCollapsed(groupId: string): boolean {
		return this.collapsedGroups.has(groupId);
	}

	isItemExpanded(toolCallId: string): boolean {
		return this.expandedItems.has(toolCallId);
	}

	isItemExplicitlyCollapsed(toolCallId: string): boolean {
		return this.collapsedItems.has(toolCallId);
	}

	setItemExpanded(toolCallId: string, expanded: boolean): void {
		if (expanded) {
			this.expandedItems.add(toolCallId);
			this.collapsedItems.delete(toolCallId);
		} else {
			this.expandedItems.delete(toolCallId);
			this.collapsedItems.add(toolCallId);
		}
	}

	clearItemOverride(toolCallId: string): void {
		this.expandedItems.delete(toolCallId);
		this.collapsedItems.delete(toolCallId);
	}

	toggleItem(toolCallId: string, defaultExpanded = false): boolean {
		const current = defaultExpanded ? !this.collapsedItems.has(toolCallId) : this.expandedItems.has(toolCallId);
		const next = !current;
		this.setItemExpanded(toolCallId, next);
		return next;
	}

	isThoughtExpanded(memberId: string): boolean {
		return this.expandedThoughts.has(memberId);
	}

	toggleThought(memberId: string): boolean {
		if (this.expandedThoughts.has(memberId)) {
			this.expandedThoughts.delete(memberId);
			return false;
		}
		this.expandedThoughts.add(memberId);
		return true;
	}

	expandGroup(groupId: string): void {
		this.collapsedGroups.delete(groupId);
		this.expandedGroups.add(groupId);
		const group = this.getGroup(groupId);
		if (group && group.members.length === 1 && group.items.length === 1) {
			const onlyId = group.itemIds[0];
			if (onlyId) this.setItemExpanded(onlyId, true);
		}
	}

	collapseGroup(groupId: string, recordExplicit = false): void {
		this.expandedGroups.delete(groupId);
		if (recordExplicit) this.collapsedGroups.add(groupId);
		else this.collapsedGroups.delete(groupId);
		const group = this.getGroup(groupId);
		if (!group) return;
		for (const id of group.itemIds) {
			this.expandedItems.delete(id);
		}
		for (const memberId of group.memberIds) {
			if (memberId.startsWith("thinking:")) {
				this.expandedThoughts.delete(memberId);
			}
		}
	}

	toggleGroup(groupId: string): boolean {
		if (this.expandedGroups.has(groupId)) {
			this.collapseGroup(groupId);
			return false;
		}
		this.expandGroup(groupId);
		return true;
	}

	getAllGroups(): readonly TranscriptGroup[] {
		return this.groups;
	}
}
