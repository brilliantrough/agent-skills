import {
	displayWidth,
	firstNonEmptyLine,
	sanitizeInlineText,
	stripNonSgrTerminalControls,
	truncateDisplayWidth,
	wrapIndentedLines,
} from "../transcript-state.js";
import { extractToolContentText } from "./sources.js";
import type {
	SubagentProvider,
	SubagentRunStatus,
	SubagentRunSummary,
	SubagentThemeLike,
} from "./types.js";
import { isActiveSubagentStatus } from "./types.js";

export function themeFg(theme: SubagentThemeLike | undefined, role: string, text: string): string {
	return theme ? theme.fg(role, text) : text;
}

export function themeBold(theme: SubagentThemeLike | undefined, text: string): string {
	return theme ? theme.bold(text) : text;
}

export function formatSubagentMetaSummary(
	run: Partial<SubagentRunSummary> | undefined,
	theme?: SubagentThemeLike,
	highlightAgent = false,
): string {
	if (!run) return "";
	const agentPart = run.agent
		? `agent: ${highlightAgent ? themeFg(theme, "accent", run.agent) : run.agent}`
		: undefined;
	return [
		agentPart,
		run.provider && run.provider !== "j0k3r" ? `via: ${run.provider}` : undefined,
		run.model ? `model: ${run.model}` : undefined,
		run.effort ? `effort: ${run.effort}` : undefined,
		run.turns !== undefined ? `turns: ${run.turns}` : undefined,
		run.cost !== undefined && run.cost > 0 ? `$${run.cost.toFixed(4)}` : undefined,
	]
		.filter(Boolean)
		.join(" · ");
}

export function formatSubagentDuration(run: Pick<SubagentRunSummary, "startedAt" | "createdAt" | "endedAt" | "status">, nowMs = Date.now()): string {
	const startRaw = run.startedAt ?? run.createdAt;
	if (!startRaw) return "";
	const start = Date.parse(startRaw);
	if (!Number.isFinite(start)) return "";
	const end = run.endedAt
		? Date.parse(run.endedAt)
		: isActiveSubagentStatus(run.status)
			? nowMs
			: NaN;
	if (!Number.isFinite(end)) return "";
	const secs = Math.max(0, Math.round((end - start) / 1000));
	if (secs < 60) return `${secs}s`;
	const mins = Math.floor(secs / 60);
	const rem = secs % 60;
	return rem > 0 ? `${mins}m${rem}s` : `${mins}m`;
}

export function subagentStatusGlyph(status: SubagentRunStatus): string {
	if (status === "running") return "◐";
	if (status === "queued") return "○";
	if (status === "completed") return "✓";
	if (status === "failed") return "✗";
	return "■";
}

export function subagentStatusColor(status: SubagentRunStatus): string {
	if (status === "running") return "warning";
	if (status === "queued") return "muted";
	if (status === "completed") return "success";
	if (status === "failed") return "error";
	return "warning";
}

export function subagentProviderBadge(provider: SubagentProvider): string {
	if (provider === "bg-delegate") return "delegate";
	if (provider === "bg-shell") return "bg";
	if (provider === "bg-fusion") return "fusion";
	return "";
}

function finalizeCardLines(lines: readonly string[], width: number): string[] {
	return lines.map((line) => truncateDisplayWidth(stripNonSgrTerminalControls(line), width, ""));
}

function titleFromArgs(args: Record<string, unknown>): string {
	for (const key of ["display_name", "name", "agent", "description", "task", "directive", "command"]) {
		const raw = args[key];
		if (typeof raw === "string") {
			const cleaned = sanitizeInlineText(raw);
			if (cleaned) return truncateDisplayWidth(cleaned, 48, "…");
		}
	}
	return "";
}

function resolveCardTitle(
	run: SubagentRunSummary | undefined,
	fallbackName: string,
	fallbackArgs: Record<string, unknown>,
): string {
	return (
		(run?.title ? sanitizeInlineText(run.title) : "") ||
		titleFromArgs(fallbackArgs) ||
		sanitizeInlineText(run?.id ?? "") ||
		sanitizeInlineText(fallbackName) ||
		"subagent"
	);
}

export function renderSubagentCompactRow(
	run: SubagentRunSummary | undefined,
	fallbackName: string,
	fallbackArgs: Record<string, unknown>,
	theme: SubagentThemeLike | undefined,
	width: number,
	options: { indent?: string; includeInspectHint?: boolean } = {},
): string {
	const safeWidth = Math.max(8, Math.floor(width));
	const indent = options.indent ?? "";
	const titleRaw = resolveCardTitle(run, fallbackName, fallbackArgs);
	const status: SubagentRunStatus = run?.status ?? "running";
	const glyph = subagentStatusGlyph(status);
	const color = subagentStatusColor(status);
	const badge = run ? subagentProviderBadge(run.provider) : "";
	const duration = run ? formatSubagentDuration(run) : "";
	const turnsTag = run?.turns !== undefined ? `${run.turns}t` : "";
	const activity = run?.lastActivity ? truncateDisplayWidth(sanitizeInlineText(run.lastActivity), 32, "…") : status;
	const inspectTag = options.includeInspectHint === false ? "" : themeFg(theme, "accent", "[查看 ↗]");

	const metaParts = [
		badge ? themeFg(theme, "dim", badge) : undefined,
		themeFg(theme, color, `${glyph} ${activity}`),
		duration ? themeFg(theme, "dim", duration) : undefined,
		turnsTag ? themeFg(theme, "dim", turnsTag) : undefined,
	].filter(Boolean);
	const metaText = metaParts.join(" ");

	const rightBlock = inspectTag ? `${metaText} ${inspectTag}` : metaText;
	const rightWidth = displayWidth(rightBlock);
	const leadPrefix = `${indent}${themeFg(theme, "accent", "◈")} `;
	const prefixWidth = displayWidth(leadPrefix);
	const minTitleBudget = 10;

	if (prefixWidth + minTitleBudget + 2 + rightWidth <= safeWidth) {
		const titleBudget = safeWidth - prefixWidth - 2 - rightWidth;
		const fittedTitle = themeBold(theme, truncateDisplayWidth(titleRaw, titleBudget, "…"));
		return truncateDisplayWidth(stripNonSgrTerminalControls(`${leadPrefix}${fittedTitle}  ${rightBlock}`), safeWidth, "");
	}

	const compactRight = inspectTag ? `${themeFg(theme, color, glyph)} ${inspectTag}` : themeFg(theme, color, `${glyph} ${status}`);
	const compactRightWidth = displayWidth(compactRight);
	if (prefixWidth + compactRightWidth + 1 < safeWidth) {
		const titleBudget = Math.max(4, safeWidth - prefixWidth - compactRightWidth - 1);
		const fittedTitle = themeBold(theme, truncateDisplayWidth(titleRaw, titleBudget, "…"));
		return truncateDisplayWidth(stripNonSgrTerminalControls(`${leadPrefix}${fittedTitle} ${compactRight}`), safeWidth, "");
	}

	return truncateDisplayWidth(stripNonSgrTerminalControls(`${indent}◈ ${titleRaw} ${glyph} ${status}`), safeWidth, "…");
}

export function renderSubagentInlineExpanded(
	run: SubagentRunSummary | undefined,
	fallbackName: string,
	fallbackArgs: Record<string, unknown>,
	rawResult: unknown,
	isPartial: boolean,
	theme: SubagentThemeLike | undefined,
	width: number,
): string[] {
	const safeWidth = Math.max(12, Math.floor(width));
	const title = resolveCardTitle(run, fallbackName, fallbackArgs);
	const status: SubagentRunStatus = run?.status ?? (isPartial ? "running" : "completed");
	const glyph = subagentStatusGlyph(status);
	const color = subagentStatusColor(status);
	const duration = run ? formatSubagentDuration(run) : "";
	const actionHint = themeFg(theme, "accent", "[打开详情 ↗]");
	const headerLeft = [
		themeFg(theme, "accent", "◈"),
		themeBold(theme, title),
		themeFg(theme, color, `${glyph} ${status}`),
		duration ? themeFg(theme, "dim", duration) : undefined,
	]
		.filter(Boolean)
		.join(" · ");

	const actionWidth = displayWidth(actionHint);
	const headerBudget = Math.max(8, safeWidth - actionWidth - 1);
	const headerLine = `${truncateDisplayWidth(headerLeft, headerBudget, "…")} ${actionHint}`;
	const out: string[] = [truncateDisplayWidth(headerLine, safeWidth, "")];

	const metaSummary = formatSubagentMetaSummary(run);
	if (metaSummary) {
		out.push(truncateDisplayWidth(`  ${themeFg(theme, "dim", metaSummary)}`, safeWidth, "…"));
	}

	const taskLine = run?.task ?? (typeof fallbackArgs.task === "string" ? fallbackArgs.task : undefined);
	if (taskLine) {
		out.push(truncateDisplayWidth(`  ${themeFg(theme, "muted", `task: ${firstNonEmptyLine(taskLine, Math.max(16, safeWidth - 10))}`)}`, safeWidth, "…"));
	}

	if (isActiveSubagentStatus(status) && run?.liveTrail && run.liveTrail.length > 0) {
		const trail = run.liveTrail.slice(-5);
		for (const [idx, rawStep] of trail.entries()) {
			const step = sanitizeInlineText(rawStep);
			const marker = idx === trail.length - 1 ? themeFg(theme, "accent", "▸") : themeFg(theme, "dim", "·");
			const text = idx === trail.length - 1 ? step : themeFg(theme, "dim", step);
			out.push(truncateDisplayWidth(`  ${marker} ${text}`, safeWidth, "…"));
		}
		return finalizeCardLines(out, safeWidth);
	}

	if (run?.error) {
		for (const line of wrapIndentedLines(`✗ ${run.error}`, safeWidth, "  ").slice(0, 6)) {
			out.push(truncateDisplayWidth(themeFg(theme, "error", line), safeWidth, "…"));
		}
		return finalizeCardLines(out, safeWidth);
	}

	const bodyText = run?.summary ?? extractToolContentText(rawResult);
	if (bodyText) {
		const wrapped = wrapIndentedLines(bodyText, safeWidth, "  ");
		const maxBody = 12;
		for (const line of wrapped.slice(0, maxBody)) {
			out.push(truncateDisplayWidth(themeFg(theme, "toolOutput", line), safeWidth, "…"));
		}
		if (wrapped.length > maxBody) {
			out.push(
				truncateDisplayWidth(
					`  ${themeFg(theme, "dim", `… (+${wrapped.length - maxBody} lines · 点击首行 [打开详情 ↗] 查看全部)`)}`,
					safeWidth,
					"…",
				),
			);
		}
	}

	return finalizeCardLines(out, safeWidth);
}

export function renderSubagentAuxExpanded(
	toolName: string,
	run: SubagentRunSummary | undefined,
	rawResult: unknown,
	theme: SubagentThemeLike | undefined,
	width: number,
): string[] {
	const safeWidth = Math.max(12, Math.floor(width));
	const inspect = run ? ` ${themeFg(theme, "accent", "[查看详情 ↗]")}` : "";
	const safeToolName = sanitizeInlineText(toolName) || "subagent";
	const headLabel = run
		? `⚙ ${safeToolName} · ${sanitizeInlineText(run.title) || sanitizeInlineText(run.id) || "subagent"}`
		: `⚙ ${safeToolName}`;
	const headBudget = Math.max(8, safeWidth - displayWidth(inspect));
	const out: string[] = [
		truncateDisplayWidth(`${themeFg(theme, "toolTitle", truncateDisplayWidth(headLabel, headBudget, "…"))}${inspect}`, safeWidth, ""),
	];
	const bodyText = extractToolContentText(rawResult) || run?.summary || run?.error || "";
	if (bodyText) {
		const wrapped = wrapIndentedLines(bodyText, safeWidth, "  ");
		const maxLines = 16;
		for (const line of wrapped.slice(0, maxLines)) {
			out.push(truncateDisplayWidth(themeFg(theme, run?.error ? "error" : "toolOutput", line), safeWidth, "…"));
		}
		if (wrapped.length > maxLines) {
			out.push(truncateDisplayWidth(`  ${themeFg(theme, "dim", `… (+${wrapped.length - maxLines} lines)`)}`, safeWidth, "…"));
		}
	}
	return finalizeCardLines(out, safeWidth);
}

export function renderSubagentCompletionNotice(
	run: SubagentRunSummary,
	expanded: boolean,
	theme: SubagentThemeLike | undefined,
	width: number,
): string[] {
	if (!expanded) {
		return [
			renderSubagentCompactRow(run, run.agent, {}, theme, width, {
				includeInspectHint: true,
			}),
		];
	}
	return renderSubagentInlineExpanded(run, run.agent, {}, undefined, false, theme, width);
}
