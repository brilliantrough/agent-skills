// Adapted from pi-pretty-tui@0.3.7 (MIT, Copyright (c) 2026 Kainan Yang) for borderless copy-friendly rendering.
import { getLanguageFromPath, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ToolResultLike, TranscriptFoldMode, TranscriptToolItem } from "../transcript-state.js";
import { renderEditDiffLines } from "./edit-diff.js";
import { highlightShellCommand, themeBold, themeFg } from "./shell-highlight.js";

const SENSITIVE_ARG_RE = /(?:token|secret|password|authorization|credential|api[_-]?key)/iu;

const fg = themeFg;
const bold = themeBold;

function textContent(result: ToolResultLike | undefined): string {
	if (!result || !Array.isArray(result.content)) return "";
	return result.content
		.filter(
			(item): item is { type: string; text: string } =>
				Boolean(item && typeof item === "object" && (item as { type?: unknown }).type === "text" && typeof (item as { text?: unknown }).text === "string"),
		)
		.map((item) => item.text)
		.join("\n");
}

function hasImageContent(result: ToolResultLike | undefined): boolean {
	return Boolean(
		result &&
			Array.isArray(result.content) &&
			result.content.some((item) => Boolean(item && typeof item === "object" && (item as { type?: unknown }).type === "image")),
	);
}

function nonEmptyLines(value: string): number {
	return value ? value.split("\n").filter((line) => line.length > 0).length : 0;
}

/** 正确处理 `\r` 进度条原地覆盖，返回逻辑可见输出行。 */
export function terminalOutputLines(output: string): string[] {
	const lines: string[] = [];
	let current = "";
	for (let index = 0; index < output.length; index += 1) {
		const char = output[index]!;
		if (char === "\r") {
			if (output[index + 1] === "\n") {
				lines.push(current);
				current = "";
				index += 1;
			} else {
				current = "";
			}
		} else if (char === "\n") {
			lines.push(current);
			current = "";
		} else {
			current += char;
		}
	}
	if (current) lines.push(current);
	return lines;
}

/** 将 read 工具的 offset/limit 规范化为可读行号区间。 */
export function readLineRange(offset: unknown, limit: unknown): string {
	if (offset == null && limit == null) return "";
	const parse = (value: unknown): number | undefined => {
		if (typeof value === "string" && value.trim() !== "") value = Number(value);
		return typeof value === "number" && Number.isFinite(value) ? value : undefined;
	};
	const start = offset == null ? 1 : parse(offset);
	if (start === undefined) return "";
	if (limit == null) return ` · lines ${start}+`;
	const count = parse(limit);
	if (count === undefined) return "";
	return ` · lines ${start}–${start + count - 1}`;
}

/** 第三方/MCP 工具参数精简与敏感信息脱敏。 */
export function conciseThirdPartyArgs(args: unknown): string {
	if (!args || typeof args !== "object" || Array.isArray(args)) return "";
	const preferred = ["path", "query", "url", "offset", "id"];
	const entries = Object.entries(args as Record<string, unknown>)
		.filter(([key, value]) => !SENSITIVE_ARG_RE.test(key) && ["string", "number", "boolean"].includes(typeof value))
		.sort(([left], [right]) => {
			const leftRank = preferred.indexOf(left);
			const rightRank = preferred.indexOf(right);
			return (leftRank < 0 ? preferred.length : leftRank) - (rightRank < 0 ? preferred.length : rightRank);
		})
		.slice(0, 2)
		.map(([key, value]) => {
			const safeValue = String(value)
				.replace(/\r\n|\r|\n/gu, " ")
				.replace(/\s+/gu, " ")
				.trim()
				.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/giu, "$1…:…@")
				.replace(/([?&](?:token|secret|password|api[_-]?key)=)[^&\s]+/giu, "$1…");
			const rendered = stripTerminalSequences(truncateToWidth(stripTerminalSequences(safeValue), 36, "…"));
			return `${key}=${rendered}`;
		});
	return entries.join(" · ");
}

/** 第三方/MCP 工具结果首行预览。 */
export function thirdPartyResultSummary(
	result: ToolResultLike | undefined,
	isPartial: boolean,
	executionStarted = true,
): string {
	const details = result?.details as { error?: unknown } | undefined;
	const detailsError = details?.error;
	const parts = Array.isArray(result?.content) ? result.content : [];
	const firstText = parts.find(
		(item): item is { type: string; text: string } =>
			Boolean(item && typeof item === "object" && (item as { type?: unknown }).type === "text" && typeof (item as { text?: unknown }).text === "string" && (item as { text: string }).text.length > 0),
	)?.text;
	const text = String(typeof detailsError === "string" ? detailsError : firstText ?? "");
	const boundedText = text.slice(0, 512).replace(/\r\n|\r/gu, "\n");
	const newline = boundedText.indexOf("\n");
	const boundedFirstLine = boundedText.slice(0, newline < 0 ? boundedText.length : newline);
	const firstLine = stripTerminalSequences(boundedFirstLine).trim();
	if (firstLine) return stripTerminalSequences(truncateToWidth(firstLine, 72, "…"));
	if (result) return result.isError ? "Failed" : "Done";
	return executionStarted || isPartial ? "Running…" : "Pending";
}

function summarizeWriteLines(content: string): number {
	const lines = content.replace(/\t/g, "    ").split("\n");
	while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines.length;
}

function firstArgPath(args: Record<string, unknown>, fallback = "file"): string {
	const raw = args.path ?? args.file_path ?? args.filePath;
	return typeof raw === "string" && raw.trim() ? raw.trim() : fallback;
}

function splitBashScriptLines(rawCmd: string): string[] {
	const lines = rawCmd.split(/\r\n|\r|\n/);
	while (lines.length > 1 && lines[lines.length - 1]!.trim() === "") lines.pop();
	return lines;
}

function formatDurationShort(ms: number): string {
	const safeMs = Math.max(0, ms);
	if (safeMs < 1000) return `${Math.round(safeMs)}ms`;
	if (safeMs < 60_000) return `${(safeMs / 1000).toFixed(1)}s`;
	return `${Math.floor(safeMs / 60_000)}m ${Math.floor((safeMs % 60_000) / 1000)}s`;
}

function formatCleanReadRange(offsetRaw: unknown, limitRaw: unknown): string {
	const offset = typeof offsetRaw === "number" ? offsetRaw : undefined;
	const limit = typeof limitRaw === "number" ? limitRaw : undefined;
	if (offset !== undefined) return ` (${offset}-${limit !== undefined ? offset + limit - 1 : "…"})`;
	return limit !== undefined ? ` (1-${limit})` : "";
}

function fitRowWithTail(head: string, dur: string, tail: string, width: number, theme: Theme | undefined): string {
	const safeWidth = Math.max(1, Math.floor(width));
	const tailStr = fg(theme, "dim", tail);
	const tailW = visibleWidth(tail);
	const durStr = dur ? fg(theme, "dim", dur) : "";
	const durW = visibleWidth(dur);
	const useDur = Boolean(dur) && safeWidth - tailW - durW >= 16;
	const activeTail = `${useDur ? durStr : ""}${tailStr}`;
	const activeTailW = tailW + (useDur ? durW : 0);
	const headBudget = Math.max(1, safeWidth - activeTailW);
	if (visibleWidth(head) + activeTailW <= safeWidth) return `${head}${activeTail}`;
	if (safeWidth <= tailW + 2) return truncateToWidth(`${head}${tailStr}`, safeWidth, "…");
	return `${truncateToWidth(head, headBudget, "…")}${activeTail}`;
}

function formatHighlightedBashLine(
	args: Record<string, unknown>,
	theme: Theme | undefined,
	widthBudget: number,
	expanded: boolean,
	prefixStyled: string,
	prefixCols: number,
	durPlain: string,
	arrowPlain: string,
): string {
	const rawCmd = typeof args.command === "string" ? args.command : typeof args.cmd === "string" ? args.cmd : "";
	const commandLines = splitBashScriptLines(rawCmd);
	const firstRaw = (commandLines[0] ?? "").trimEnd();
	const omitted = commandLines.length - 1;
	const suffixPlain = !expanded && omitted > 0 ? ` … (${omitted} more ${omitted === 1 ? "line" : "lines"})` : "";
	const arrowW = visibleWidth(arrowPlain);
	const suffixW = visibleWidth(suffixPlain);
	const durW = visibleWidth(durPlain);
	const showDur = Boolean(durPlain) && widthBudget - prefixCols - suffixW - durW - arrowW >= 10;
	const activeDur = showDur ? durPlain : "";
	const cmdBudget = Math.max(4, widthBudget - prefixCols - suffixW - visibleWidth(activeDur) - arrowW);
	const clippedFirst = firstRaw
		? truncateToWidth(firstRaw, cmdBudget, suffixPlain ? "" : "…").trimEnd()
		: "";
	const cmdStyled = clippedFirst ? highlightShellCommand(clippedFirst, theme) : fg(theme, "muted", "shell");
	const full =
		prefixStyled +
		cmdStyled +
		(suffixPlain ? fg(theme, "muted", suffixPlain) : "") +
		(activeDur ? fg(theme, "dim", activeDur) : "") +
		fg(theme, "dim", arrowPlain);
	return visibleWidth(full) <= widthBudget ? full : truncateToWidth(full, widthBudget, "…");
}

/** 渲染 compact / full 模式下工具的无边框首行标题（含状态点、多行 bash 截断与 ▸/▾ 指示）。 */
export function formatCompactCallHeader(
	item: TranscriptToolItem,
	theme: Theme | undefined,
	width: number,
	expanded: boolean,
): string {
	const safeWidth = Math.max(1, Math.floor(width));
	const dotColor = item.status === "error" ? "error" : item.status === "running" ? "dim" : "success";
	const arrow = expanded ? " ▾" : " ▸";
	const name = item.toolName.toLowerCase();
	const args = item.args;
	const durPlain =
		item.durationMs !== undefined && item.status !== "running" ? ` · ${formatDurationShort(item.durationMs)}` : "";

	if (name === "bash") {
		return formatHighlightedBashLine(
			args,
			theme,
			safeWidth,
			expanded,
			fg(theme, dotColor, "● ") + fg(theme, "toolTitle", "$ "),
			4,
			durPlain,
			arrow,
		);
	}

	let body: string;
	if (name === "read") {
		const target = firstArgPath(args);
		const range = readLineRange(args.offset, args.limit);
		body = fg(theme, "text", bold(theme, "Read ")) + fg(theme, expanded ? "text" : "muted", `${target}${range}`);
	} else if (name === "edit") {
		const target = firstArgPath(args);
		const count = Array.isArray(args.edits) ? ` · ${args.edits.length} changes` : "";
		body = fg(theme, "text", bold(theme, "Edit ")) + fg(theme, expanded ? "text" : "muted", `${target}${count}`);
	} else if (name === "write") {
		const target = firstArgPath(args);
		const lineNote = typeof args.content === "string" ? (() => {
			const total = summarizeWriteLines(args.content);
			return ` · ${total} ${total === 1 ? "line" : "lines"}`;
		})() : "";
		body = fg(theme, "text", bold(theme, "Write ")) + fg(theme, expanded ? "text" : "muted", `${target}${lineNote}`);
	} else if (name === "grep") {
		const pat = typeof args.pattern === "string" ? args.pattern : typeof args.query === "string" ? args.query : "*";
		const where = typeof args.path === "string" && args.path ? ` · ${args.path}` : "";
		const glob = typeof args.glob === "string" && args.glob ? ` · ${args.glob}` : "";
		body = fg(theme, "text", bold(theme, "Grep ")) + fg(theme, expanded ? "text" : "muted", `${pat}${where}${glob}`);
	} else if (name === "find") {
		const pat = typeof args.pattern === "string" ? args.pattern : typeof args.name === "string" ? args.name : "*";
		const where = typeof args.path === "string" && args.path ? ` · ${args.path}` : "";
		body = fg(theme, "text", bold(theme, "Find ")) + fg(theme, expanded ? "text" : "muted", `${pat}${where}`);
	} else if (name === "ls") {
		const target = firstArgPath(args, ".");
		body = fg(theme, "text", bold(theme, "Ls ")) + fg(theme, expanded ? "text" : "muted", target);
	} else {
		const thirdArgs = conciseThirdPartyArgs(args);
		body =
			fg(theme, "text", bold(theme, `⚙ ${item.toolName}`)) +
			(thirdArgs ? fg(theme, "muted", `(${thirdArgs})`) : "");
	}

	return fitRowWithTail(fg(theme, dotColor, "● ") + body, durPlain, arrow, safeWidth, theme);
}

/** 渲染 clean 展开组内一级工具摘要行，附轻量语义着色与箭头预算。 */
export function formatCleanToolRow(
	item: TranscriptToolItem,
	theme: Theme | undefined,
	width: number,
	expanded: boolean,
): string {
	const safeWidth = Math.max(1, Math.floor(width));
	const glyph = item.status === "running" ? "◐" : item.status === "error" ? "✗" : "✓";
	const glyphColor = item.status === "error" ? "error" : item.status === "running" ? "accent" : "success";
	const arrow = expanded ? " ▾" : " ▸";
	const name = item.toolName.toLowerCase();
	const args = item.args;
	const durPlain =
		item.durationMs !== undefined && item.status !== "running" ? ` · ${formatDurationShort(item.durationMs)}` : "";
	const lead = `  ${fg(theme, glyphColor, `${glyph} `)}`;

	if (name === "bash") {
		return formatHighlightedBashLine(
			args,
			theme,
			safeWidth,
			expanded,
			`${lead}${fg(theme, "toolTitle", "$ ")}`,
			6,
			durPlain,
			arrow,
		);
	}

	let body: string;
	if (name === "read") {
		const target = firstArgPath(args);
		const range = formatCleanReadRange(args.offset, args.limit);
		body = fg(theme, "text", bold(theme, "Read ")) + fg(theme, expanded ? "text" : "muted", `${target}${range}`);
	} else if (name === "edit") {
		const target = firstArgPath(args);
		const counts =
			item.diffAdded !== undefined || item.diffRemoved !== undefined
				? ` ${fg(theme, "success", `+${item.diffAdded ?? 0}`)} ${fg(theme, "error", `-${item.diffRemoved ?? 0}`)}`
				: "";
		body = fg(theme, "text", bold(theme, "Edit ")) + fg(theme, expanded ? "text" : "muted", target) + counts;
	} else if (name === "write") {
		const target = firstArgPath(args);
		const lineNote =
			typeof args.content === "string"
				? (() => {
						const total = summarizeWriteLines(args.content);
						return ` · ${total} ${total === 1 ? "line" : "lines"}`;
					})()
				: "";
		body = fg(theme, "text", bold(theme, "Write ")) + fg(theme, expanded ? "text" : "muted", `${target}${lineNote}`);
	} else if (name === "grep") {
		const pat = typeof args.pattern === "string" ? args.pattern : typeof args.query === "string" ? args.query : "*";
		const where = typeof args.path === "string" && args.path ? ` in ${args.path}` : "";
		body =
			fg(theme, "text", bold(theme, "Grep ")) +
			fg(theme, "accent", `"${pat}"`) +
			(where ? fg(theme, "muted", where) : "");
	} else if (name === "find") {
		const pat = typeof args.pattern === "string" ? args.pattern : typeof args.name === "string" ? args.name : "*";
		const where = typeof args.path === "string" && args.path ? ` in ${args.path}` : "";
		body = fg(theme, "text", bold(theme, "Find ")) + fg(theme, expanded ? "text" : "muted", `${pat}${where}`);
	} else if (name === "ls") {
		const target = firstArgPath(args, ".");
		body = fg(theme, "text", bold(theme, "Ls ")) + fg(theme, expanded ? "text" : "muted", target);
	} else {
		const thirdArgs = conciseThirdPartyArgs(args);
		body =
			fg(theme, "text", bold(theme, `⚙ ${item.toolName}`)) +
			(thirdArgs ? fg(theme, "muted", `(${thirdArgs})`) : "");
	}

	return fitRowWithTail(`${lead}${body}`, durPlain, arrow, safeWidth, theme);
}

/** 展开多行 bash 脚本的第 2..N 行（语法高亮 + 软折行 + 行数上限）。 */
export function renderExpandedBashCommandLines(
	args: Record<string, unknown>,
	theme: Theme | undefined,
	width: number,
	maxLines = 25,
	baseIndent = "    ",
): string[] {
	const rawCmd = typeof args.command === "string" ? args.command : typeof args.cmd === "string" ? args.cmd : "";
	const scriptLines = splitBashScriptLines(rawCmd);
	if (scriptLines.length <= 1) return [];
	const safeWidth = Math.max(1, Math.floor(width));
	const fullHighlighted = highlightShellCommand(scriptLines.join("\n"), theme).split("\n");
	const rest = scriptLines.slice(1);
	const shownCount = Math.min(rest.length, Math.max(1, maxLines));
	const omitted = rest.length - shownCount;
	const innerWidth = Math.max(1, safeWidth - visibleWidth(baseIndent));
	const out: string[] = [];
	for (let i = 0; i < shownCount; i += 1) {
		const styled = fullHighlighted[i + 1] ?? rest[i] ?? "";
		const wrapped = wrapTextWithAnsi(styled || " ", innerWidth);
		const segs = wrapped.length > 0 ? wrapped : [" "];
		for (const seg of segs) {
			out.push(truncateToWidth(`${baseIndent}${seg}`, safeWidth, ""));
		}
	}
	if (omitted > 0) {
		out.push(
			truncateToWidth(
				`${baseIndent}${fg(theme, "muted", `… +${omitted} more ${omitted === 1 ? "script line" : "script lines"}`)}`,
				safeWidth,
				"",
			),
		);
	}
	return out;
}

function buildResultSummaryContent(
	item: TranscriptToolItem,
	result: ToolResultLike | undefined,
	isPartial: boolean,
	theme: Theme | undefined,
	executionStarted = true,
): { text: string; styled: boolean; failed: boolean } {
	const name = item.toolName.toLowerCase();
	const failed = Boolean(item.isError || result?.isError);
	const output = textContent(result);

	if (name === "read") {
		if (isPartial || (!result && executionStarted)) return { text: "Reading…", styled: false, failed: false };
		if (hasImageContent(result)) return { text: "Read image", styled: false, failed };
		if (failed) return { text: output.split("\n")[0] || "Read failed", styled: false, failed: true };
		const lines = nonEmptyLines(output);
		const truncated = (result?.details as { truncation?: { truncated?: boolean } } | undefined)?.truncation?.truncated
			? " · truncated"
			: "";
		return { text: `Read ${lines} ${lines === 1 ? "line" : "lines"}${truncated}`, styled: false, failed: false };
	}

	if (name === "bash") {
		if (isPartial || (!result && executionStarted)) return { text: "Running…", styled: false, failed: false };
		const outputLines = terminalOutputLines(output);
		if (failed) return { text: outputLines[0] || "Command failed", styled: false, failed: true };
		const count = outputLines.filter((line) => line.length > 0).length;
		return {
			text: outputLines.length > 0 ? `Done · ${count} output ${count === 1 ? "line" : "lines"}` : "Done",
			styled: false,
			failed: false,
		};
	}

	if (name === "edit") {
		if (isPartial || (!result && executionStarted)) return { text: "Editing…", styled: false, failed: false };
		if (failed) return { text: output.split("\n")[0] || "Edit failed", styled: false, failed: true };
		const diff = typeof (result?.details as { diff?: unknown } | undefined)?.diff === "string"
			? (result!.details as { diff: string }).diff
			: "";
		if (!diff) return { text: "Updated", styled: false, failed: false };
		const additions = diff.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).length;
		const removals = diff.split("\n").filter((line) => line.startsWith("-") && !line.startsWith("---")).length;
		return {
			text:
				fg(theme, "toolOutput", "Updated · ") +
				fg(theme, "success", `+${additions}`) +
				fg(theme, "toolOutput", " ") +
				fg(theme, "error", `-${removals}`),
			styled: true,
			failed: false,
		};
	}

	if (name === "write") {
		if (isPartial || (!result && executionStarted)) return { text: "Writing…", styled: false, failed: false };
		if (failed) return { text: output.split("\n")[0] || "Write failed", styled: false, failed: true };
		return { text: "Written", styled: false, failed: false };
	}

	if (name === "grep") {
		if (isPartial || (!result && executionStarted)) return { text: "Searching…", styled: false, failed: false };
		if (failed) return { text: output.split("\n")[0] || "Search failed", styled: false, failed: true };
		return { text: `Found ${nonEmptyLines(output)} matches`, styled: false, failed: false };
	}

	if (name === "find") {
		if (isPartial || (!result && executionStarted)) return { text: "Searching…", styled: false, failed: false };
		if (failed) return { text: output.split("\n")[0] || "Search failed", styled: false, failed: true };
		return { text: `Found ${nonEmptyLines(output)} paths`, styled: false, failed: false };
	}

	if (name === "ls") {
		if (isPartial || (!result && executionStarted)) return { text: "Listing…", styled: false, failed: false };
		if (failed) return { text: output.split("\n")[0] || "List failed", styled: false, failed: true };
		return { text: `Listed ${nonEmptyLines(output)} entries`, styled: false, failed: false };
	}

	if (name === "codemode" || name === "code_mode") {
		if (isPartial || (!result && executionStarted)) return { text: "Running…", styled: false, failed: false };
		const detailsErr =
			typeof (result?.details as { error?: unknown } | undefined)?.error === "string"
				? (result!.details as { error: string }).error
				: "";
		const cleaned = stripTerminalSequences(
			(detailsErr || output)
				.replace(/^Script (?:completed|failed)\r?\nWall time [\d.]+ seconds\r?\nOutput:\r?\n?/u, "")
				.replace(/\r\n|\r/gu, "\n"),
		);
		const firstLine = cleaned
			.split("\n")
			.map((line) => line.trim())
			.find(Boolean);
		if (firstLine) {
			return { text: stripTerminalSequences(truncateToWidth(firstLine, 72, "…")), styled: false, failed };
		}
		return { text: failed ? "Script failed" : "Script completed", styled: false, failed };
	}

	return { text: thirdPartyResultSummary(result, isPartial, executionStarted), styled: false, failed };
}

/** 渲染 compact / 局部折叠态第二行摘要（`  └ ...`），全宽度安全截断。 */
export function formatCompactResultSummaryLine(
	item: TranscriptToolItem,
	result: ToolResultLike | undefined,
	isPartial: boolean,
	theme: Theme | undefined,
	width: number,
	executionStarted = true,
): string {
	const safeWidth = Math.max(1, Math.floor(width));
	const summary = buildResultSummaryContent(item, result, isPartial, theme, executionStarted);
	const body = summary.styled
		? summary.text
		: fg(theme, summary.failed ? "error" : "muted", summary.text);
	return truncateToWidth(fg(theme, "dim", "  └ ") + body, safeWidth, "…");
}

function wrapIndentedBody(lines: readonly string[], width: number, indent: string, colorize?: (line: string) => string): string[] {
	const safeWidth = Math.max(1, Math.floor(width));
	const innerWidth = Math.max(1, safeWidth - visibleWidth(indent));
	const out: string[] = [];
	for (const raw of lines) {
		const wrapped = wrapTextWithAnsi(raw || " ", innerWidth);
		const segs = wrapped.length > 0 ? wrapped : [" "];
		for (const seg of segs) {
			const painted = colorize ? colorize(seg) : seg;
			out.push(truncateToWidth(`${indent}${painted}`, safeWidth, ""));
		}
	}
	return out;
}

function renderNumberedCodeLines(
	lines: readonly string[],
	path: string,
	startNumber: number,
	maxLines: number,
	theme: Theme | undefined,
	safeWidth: number,
): string[] {
	if (lines.length === 0) return [];
	const shown = lines.slice(0, maxLines);
	const omitted = lines.length - shown.length;
	let highlighted: string[];
	if (path && typeof highlightCode === "function" && typeof getLanguageFromPath === "function") {
		try {
			highlighted = highlightCode(shown.join("\n"), getLanguageFromPath(path));
		} catch {
			highlighted = [...shown];
		}
	} else {
		highlighted = [...shown];
	}
	const digits = String(startNumber + shown.length - 1).length;
	const baseIndent = safeWidth > digits + 7 ? "    " : safeWidth > digits + 5 ? "  " : "";
	const contIndent = `${baseIndent}${" ".repeat(digits + 1)}`;
	const innerWidth = Math.max(1, safeWidth - visibleWidth(contIndent));
	const out: string[] = [];
	for (let idx = 0; idx < shown.length; idx += 1) {
		const numPrefix = `${baseIndent}${fg(theme, "dim", `${String(startNumber + idx).padStart(digits)} `)}`;
		const codeLine = highlighted[idx] ?? shown[idx] ?? "";
		const wrapped = wrapTextWithAnsi(codeLine || " ", innerWidth);
		const segs = wrapped.length > 0 ? wrapped : [" "];
		segs.forEach((seg, segIdx) => {
			out.push(truncateToWidth(`${segIdx === 0 ? numPrefix : contIndent}${seg}`, safeWidth, ""));
		});
	}
	if (omitted > 0) {
		out.push(truncateToWidth(`${baseIndent}${fg(theme, "muted", `… ${omitted} more lines`)}`, safeWidth, ""));
	}
	return out;
}

export function supportsSpecializedExpandedResult(
	item: TranscriptToolItem,
	result: ToolResultLike | undefined,
	isPartial: boolean,
): boolean {
	const name = item.toolName.toLowerCase();
	const failed = Boolean(item.isError || result?.isError);
	if (name === "edit") {
		const diff = typeof (result?.details as { diff?: unknown } | undefined)?.diff === "string"
			? (result!.details as { diff: string }).diff
			: "";
		return !failed && Boolean(diff.trim());
	}
	if (name === "write") return !failed && !isPartial && typeof item.args.content === "string";
	if (name === "read" || name === "grep" || name === "find" || name === "ls") {
		return !failed && !isPartial && Boolean(textContent(result).trim()) && !hasImageContent(result);
	}
	if (name === "bash") return Boolean(textContent(result)) && !hasImageContent(result);
	return false;
}

/**
 * 为 edit / write / read / grep / find / ls / bash 提供无边框专项富展开渲染（细粒度 diff、
 * 带行号源码高亮、grep/find/ls 路径浅高亮、\r 清洗）；其余委托宿主或纯文本回退。
 */
export function renderSpecializedExpandedResult(
	item: TranscriptToolItem,
	result: ToolResultLike | undefined,
	isPartial: boolean,
	theme: Theme | undefined,
	width: number,
	mode: TranscriptFoldMode = "compact",
): string[] | undefined {
	const safeWidth = Math.max(1, Math.floor(width));
	const name = item.toolName.toLowerCase();
	const failed = Boolean(item.isError || result?.isError);
	const output = textContent(result);

	if (name === "edit") {
		const diff = typeof (result?.details as { diff?: unknown } | undefined)?.diff === "string"
			? (result!.details as { diff: string }).diff
			: "";
		if (failed || !diff.trim()) return undefined;
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const path = firstArgPath(item.args, "") || undefined;
		return [head, ...renderEditDiffLines(theme, diff, safeWidth, path, mode === "full" ? 80 : 40)];
	}

	if (name === "write") {
		if (failed || isPartial || typeof item.args.content !== "string") return undefined;
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const source = item.args.content.replace(/\r\n|\r/g, "\n").replace(/\t/g, "    ").split("\n");
		if (source.at(-1) === "") source.pop();
		const path = firstArgPath(item.args, "");
		return [head, ...renderNumberedCodeLines(source, path, 1, mode === "full" ? 120 : 60, theme, safeWidth)];
	}

	if (name === "read") {
		if (failed || isPartial || !output.trim() || hasImageContent(result)) return undefined;
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const source = output.replace(/\r\n|\r/g, "\n").replace(/\t/g, "    ").split("\n");
		while (source.length > 1 && source[source.length - 1] === "") source.pop();
		const offsetNum = typeof item.args.offset === "number" && Number.isFinite(item.args.offset) && item.args.offset >= 1
			? Math.floor(item.args.offset)
			: 1;
		const path = firstArgPath(item.args, "");
		return [head, ...renderNumberedCodeLines(source, path, offsetNum, mode === "full" ? 120 : 60, theme, safeWidth)];
	}

	if (name === "grep" && !failed && !isPartial && output.trim()) {
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const lines = output.replace(/\r\n|\r/g, "\n").split("\n").filter((l) => l.length > 0);
		const cap = mode === "full" ? 100 : 40;
		const shown = lines.slice(0, cap);
		const omitted = lines.length - shown.length;
		const styled = shown.map((line) => {
			const match = /^((?:[A-Za-z]:)?[^:\n]+):(\d+):(.*)$/.exec(line);
			if (match) {
				return (
					fg(theme, "accent", match[1]!) +
					fg(theme, "dim", `:${match[2]!}:`) +
					fg(theme, "toolOutput", match[3]!)
				);
			}
			return fg(theme, "toolOutput", line);
		});
		const out = [head, ...wrapIndentedBody(styled, safeWidth, "    ")];
		if (omitted > 0) out.push(truncateToWidth(`    ${fg(theme, "muted", `… ${omitted} more lines`)}`, safeWidth, ""));
		return out;
	}

	if ((name === "find" || name === "ls") && !failed && !isPartial && output.trim()) {
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const lines = output.replace(/\r\n|\r/g, "\n").split("\n").filter((l) => l.length > 0);
		const cap = mode === "full" ? 100 : 40;
		const shown = lines.slice(0, cap);
		const omitted = lines.length - shown.length;
		const styled = shown.map((line) =>
			fg(theme, /[\\/]$/.test(line.trimEnd()) ? "accent" : "toolOutput", line),
		);
		const out = [head, ...wrapIndentedBody(styled, safeWidth, "    ")];
		if (omitted > 0) out.push(truncateToWidth(`    ${fg(theme, "muted", `… ${omitted} more lines`)}`, safeWidth, ""));
		return out;
	}

	if (name === "bash" && output && !hasImageContent(result)) {
		const head = formatCompactResultSummaryLine(item, result, isPartial, theme, safeWidth);
		const lines = terminalOutputLines(output);
		if (lines.length === 0) return [head];
		const cap = mode === "full" ? 200 : 60;
		const shown = lines.slice(0, cap);
		const omitted = lines.length - shown.length;
		const body = wrapIndentedBody(shown, safeWidth, "    ", (line) => fg(theme, "toolOutput", line));
		if (omitted > 0) body.push(truncateToWidth(`    ${fg(theme, "muted", `… ${omitted} more lines`)}`, safeWidth, ""));
		return [head, ...body];
	}

	return undefined;
}
