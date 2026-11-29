// Adapted from pi-pretty-tui@0.3.7 (MIT, Copyright (c) 2026 Kainan Yang) for borderless copy-friendly rendering.
import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { themeBold, themeFg } from "./shell-highlight.js";

export const NESTED_LIMITS = { calls: 256, args: 4096, output: 8192, total: 131072 };

type Status = "running" | "ok" | "error" | "cancelled";

export interface NestedCall {
	id: string;
	parentId: string;
	name: string;
	args: string;
	status: Status;
	startedAt?: number;
	durationMs?: number;
	output?: string;
	truncated?: boolean;
	argsTruncated?: boolean;
}

const SENSITIVE_KEY_RE = /token|secret|password|credential|authorization|api[_-]?key/iu;

const safeText = (value: string) => stripTerminalSequences(value).replace(/[\x00-\x08\x0b-\x1f\x7f]/gu, "");
const bounded = (text: string, limit: number) => safeText(text).slice(0, limit);

const argsText = (args: unknown): string => {
	try {
		return bounded(
			JSON.stringify(args ?? {}, (key, value) => (SENSITIVE_KEY_RE.test(key) ? "[redacted]" : value)),
			NESTED_LIMITS.args,
		);
	} catch {
		return "[arguments unavailable]";
	}
};

const resultText = (result: unknown): string => {
	const rec = result as {
		content?: Array<{ type?: string; text?: string }>;
		details?: { diff?: string; error?: string };
		structuredContent?: unknown;
	} | undefined;
	const parts = Array.isArray(rec?.content) ? rec.content : [];
	const text = parts
		.filter((block) => block?.type === "text" && typeof block.text === "string")
		.map((block) => block.text ?? "")
		.join("\n");
	const diff = typeof rec?.details?.diff === "string" ? rec.details.diff : "";
	let structured = "";
	if (!text && rec?.structuredContent !== undefined) {
		try {
			structured = JSON.stringify(rec.structuredContent, null, 2);
		} catch {
			// 非 JSON 结果忽略结构化输出
		}
	}
	const media = parts.some((block) => block?.type === "image") ? "[Image result omitted from nested text preview]" : "";
	const error = !text && typeof rec?.details?.error === "string" ? rec.details.error : "";
	return safeText([text, diff, structured, media, error].filter(Boolean).join("\n"));
};

const compactArgs = (value: string): string => {
	try {
		const args = JSON.parse(value);
		if (!args || typeof args !== "object" || Array.isArray(args)) return value;
		return Object.entries(args)
			.filter(([key]) => !SENSITIVE_KEY_RE.test(key))
			.slice(0, 3)
			.map(([key, entry]) => `${key}=${typeof entry === "string" ? entry : JSON.stringify(entry)}`)
			.join(" · ")
			.replace(/\s+/gu, " ");
	} catch {
		return value.replace(/\s+/gu, " ");
	}
};

/** 仅负责 UI 层嵌套工具树状态与无竖线渲染，不改变工具执行。 */
export class NestedTools {
	private calls = new Map<string, NestedCall>();
	private incomplete = new Set<string>();
	private countCache = new Map<string, number>();
	private expanded = new Map<string, boolean>();
	private renderCache = new Map<
		string,
		{
			width: number;
			theme: unknown;
			palette: string;
			args: unknown;
			result: unknown;
			expanded: boolean;
			partial: boolean;
			label: string;
			rootDetails: boolean;
			projection: { lines: string[]; actions: Map<number, string> };
		}
	>();

	private invalidateRender(rootId?: string) {
		if (rootId) this.renderCache.delete(rootId);
		else this.renderCache.clear();
		this.countCache.clear();
	}

	clearExpansion() {
		this.expanded.clear();
		this.invalidateRender();
	}

	clear() {
		this.calls.clear();
		this.incomplete.clear();
		this.clearExpansion();
	}

	toggle(key: string, globallyExpanded = false) {
		this.invalidateRender(this.calls.has(key) ? this.root(key) : key.replace(/:(?:script|output)$/, ""));
		this.expanded.set(key, !(this.expanded.get(key) ?? globallyExpanded));
	}

	private isExpanded(key: string, globallyExpanded: boolean): boolean {
		return this.expanded.get(key) ?? globallyExpanded;
	}

	root(id: string): string {
		const seen = new Set<string>();
		let current = id;
		while (this.calls.has(current) && !seen.has(current)) {
			seen.add(current);
			current = this.calls.get(current)!.parentId;
		}
		return current;
	}

	count(rootId: string): number {
		const cached = this.countCache.get(rootId);
		if (cached !== undefined) return cached;
		const count = [...this.calls.values()].filter((call) => this.root(call.id) === rootId).length;
		this.countCache.set(rootId, count);
		return count;
	}

	start(event: { parentToolCallId?: string; toolCallId?: string; toolName?: string; args?: unknown }) {
		if (!event.parentToolCallId || !event.toolCallId || this.calls.has(event.toolCallId)) return;
		const rootId = this.root(event.parentToolCallId);
		this.invalidateRender(rootId);
		if (this.count(rootId) >= NESTED_LIMITS.calls) {
			this.incomplete.add(rootId);
			return;
		}
		const args = argsText(event.args);
		const argsTruncated = args.length >= NESTED_LIMITS.args;
		if (argsTruncated) this.incomplete.add(rootId);
		this.countCache.clear();
		this.calls.set(event.toolCallId, {
			id: event.toolCallId,
			parentId: event.parentToolCallId,
			name: bounded(String(event.toolName ?? "tool"), 256),
			args,
			argsTruncated,
			status: "running",
			startedAt: Date.now(),
		});
	}

	update(event: { toolCallId?: string; result?: unknown; partialResult?: unknown; isError?: boolean }, finished = false) {
		if (!event.toolCallId) return;
		const call = this.calls.get(event.toolCallId);
		if (!call) return;
		const rootId = this.root(call.id);
		this.invalidateRender(rootId);
		const text = resultText(finished ? event.result : event.partialResult);
		const otherSize = [...this.calls.values()]
			.filter((other) => other.id !== call.id && this.root(other.id) === rootId)
			.reduce((size, other) => size + other.args.length + (other.output?.length ?? 0), 0);
		const limit = Math.max(0, Math.min(NESTED_LIMITS.output, NESTED_LIMITS.total - otherSize - call.args.length));
		call.output = text.slice(0, limit);
		call.truncated = text.length > limit;
		if (call.truncated) this.incomplete.add(rootId);
		if (finished) {
			call.status = event.isError ? "error" : "ok";
			call.durationMs = Math.max(0, Date.now() - (call.startedAt ?? Date.now()));
		}
	}

	finish(rootId: string): boolean {
		this.invalidateRender(rootId);
		let changed = false;
		for (const call of this.calls.values()) {
			if (this.root(call.id) === rootId && call.status === "running") {
				call.status = "cancelled";
				changed = true;
			}
		}
		return changed;
	}

	finishAll(): string[] {
		const roots = new Set([...this.calls.values()].map((call) => this.root(call.id)));
		return [...roots].filter((rootId) => this.finish(rootId));
	}

	absorb(rootId: string, records: unknown, complete = true) {
		const recordObj = records as { complete?: boolean; calls?: unknown } | undefined;
		let list = records;
		if (recordObj && !Array.isArray(recordObj) && Array.isArray(recordObj.calls)) {
			complete &&= recordObj.complete !== false;
			list = recordObj.calls;
		}
		if (!Array.isArray(list)) return;
		this.invalidateRender(rootId);
		for (const record of list as Array<Record<string, unknown>>) {
			if (typeof record?.id !== "string" || typeof record?.name !== "string" || record.id.endsWith("/?")) continue;
			const existing = this.calls.get(record.id);
			if (existing) {
				if (record.status === "cancelled" || record.status === "unfinished") existing.status = "cancelled";
				else if (record.status === "error" || record.status === "ok") existing.status = record.status;
				if (typeof record.durationMs === "number") existing.durationMs = record.durationMs;
				continue;
			}
			if (this.count(rootId) >= NESTED_LIMITS.calls) {
				this.incomplete.add(rootId);
				break;
			}
			const slash = record.id.lastIndexOf("/");
			const candidate = slash >= 0 ? record.id.slice(0, slash) : "";
			const parentId = candidate && this.calls.has(candidate) ? candidate : rootId;
			this.countCache.clear();
			this.calls.set(record.id, {
				id: record.id,
				parentId,
				name: bounded(record.name, 256),
				args:
					typeof record.args === "string"
						? bounded(record.args, NESTED_LIMITS.args)
						: record.argumentsBytes !== undefined
							? "[Arguments omitted by Pi]"
							: argsText(record.arguments),
				argsTruncated: record.argumentsBytes !== undefined,
				status:
					record.status === "error"
						? "error"
						: record.status === "cancelled" || record.status === "unfinished"
							? "cancelled"
							: record.status === "running"
								? "running"
								: "ok",
				durationMs: typeof record.durationMs === "number" ? record.durationMs : undefined,
				output: typeof record.error === "string" ? bounded(record.error, NESTED_LIMITS.output) : undefined,
			});
		}
		if (!complete) this.incomplete.add(rootId);
	}

	render(
		owner: {
			toolCallId: string;
			toolName: string;
			label?: string;
			args?: unknown;
			result?: unknown;
			expanded?: boolean;
			isPartial?: boolean;
		},
		width: number,
		theme: Theme | undefined,
		options: { rootDetails?: boolean; includeRootHeader?: boolean } = {},
	): { lines: string[]; actions: Map<number, string> } {
		const safeWidth = Math.max(1, Math.floor(width));
		const rootId = owner.toolCallId;
		const palette =
			["dim", "muted", "text", "success", "error", "warning", "mdLink", "toolOutput"]
				.map((role) => themeFg(theme, role, "x"))
				.join("|") + themeBold(theme, "x");
		const expanded = Boolean(owner.expanded);
		const partial = Boolean(owner.isPartial);
		const rootDetails = options.rootDetails !== false;
		const includeRootHeader = options.includeRootHeader !== false;
		const label = owner.label ?? owner.toolName;
		const cacheKey = `${rootId}:${includeRootHeader ? 1 : 0}`;
		const cached = this.renderCache.get(cacheKey);
		if (
			cached &&
			cached.width === safeWidth &&
			cached.theme === theme &&
			cached.palette === palette &&
			cached.args === owner.args &&
			cached.result === owner.result &&
			cached.expanded === expanded &&
			cached.partial === partial &&
			cached.label === label &&
			cached.rootDetails === rootDetails
		) {
			return cached.projection;
		}

		const actions = new Map<number, string>();
		const count = this.count(rootId);
		const failed = [...this.calls.values()].filter((call) => this.root(call.id) === rootId && call.status === "error").length;
		const resObj = owner.result as { isError?: boolean } | undefined;
		const color = resObj?.isError ? "error" : resObj && !partial ? "success" : "dim";
		const lines: string[] = [];
		if (includeRootHeader) {
			lines.push(
				themeFg(theme, color, "● ") +
					themeFg(theme, "text", themeBold(theme, label)) +
					themeFg(theme, "muted", `(${count} nested ${count === 1 ? "call" : "calls"}${failed ? ` · ${failed} failed` : ""})`),
			);
		}

		const detail = (text: string, prefix: string, action?: string) => {
			const push = (line: string) => {
				if (action) actions.set(lines.length, action);
				lines.push(line);
			};
			const available = Math.max(1, safeWidth - visibleWidth(prefix));
			let rows = 0;
			for (const line of bounded(text, NESTED_LIMITS.output).split("\n")) {
				for (const wrapped of wrapTextWithAnsi(line || " ", available)) {
					if (++rows > 200) {
						push(themeFg(theme, "dim", `${prefix}[Preview truncated]`));
						return;
					}
					push(themeFg(theme, "dim", prefix) + themeFg(theme, "toolOutput", wrapped));
				}
			}
			if (safeText(text).length > NESTED_LIMITS.output) {
				push(themeFg(theme, "dim", `${prefix}[Preview truncated]`));
			}
		};

		const childLists = new Map<string, NestedCall[]>();
		for (const call of this.calls.values()) {
			const siblings = childLists.get(call.parentId) ?? [];
			siblings.push(call);
			childLists.set(call.parentId, siblings);
		}

		const visit = (call: NestedCall, indent: string, last: boolean, depth: number) => {
			const prefix = indent + (last ? "└─ " : "├─ ");
			const continuation = `${indent}   `;
			const icon = call.status === "cancelled" ? "⊘" : "●";
			const callColor =
				call.status === "ok"
					? "success"
					: call.status === "error"
						? "error"
						: call.status === "running"
							? "dim"
							: "muted";
			const callExpanded = this.isExpanded(call.id, expanded);
			const toggleArrow = callExpanded ? " ▾" : " ▸";
			actions.set(lines.length, call.id);
			const duration =
				call.durationMs === undefined
					? ""
					: ` · ${call.durationMs < 1000 ? `${Math.round(call.durationMs)}ms` : `${(call.durationMs / 1000).toFixed(1)}s`}`;
			const descendants = childLists.get(call.id) ?? [];
			lines.push(
				themeFg(theme, "dim", prefix) +
					themeFg(theme, callColor, `${icon} `) +
					themeFg(theme, "text", themeBold(theme, call.name)) +
					themeFg(theme, "muted", `(${compactArgs(call.args)})${duration}${toggleArrow}`),
			);
			const first = call.output?.split("\n").find((line) => line.trim());
			const summary =
				first ??
				(call.status === "running"
					? "Running…"
					: call.truncated
						? "Output omitted by UI size limit"
						: call.output === undefined
							? "Only call metadata retained"
							: "No text output");
			actions.set(lines.length, call.id);
			lines.push(
				themeFg(theme, "dim", `${continuation}${descendants.length ? "├─ " : "└─ "}`) +
					themeFg(theme, call.status === "error" ? "error" : "muted", summary),
			);
			if (callExpanded) {
				detail(`Arguments: ${call.args}`, `${continuation}  `, call.id);
				if (call.output) detail(call.output, `${continuation}  `, call.id);
				if (call.argsTruncated) detail("[Arguments truncated in UI snapshot]", `${continuation}  `, call.id);
				if (call.truncated) detail("[Output truncated in UI snapshot]", `${continuation}  `, call.id);
			}
			if (depth < 7) {
				descendants.forEach((child, index, children) => visit(child, continuation, index === children.length - 1, depth + 1));
			} else if (descendants.length) {
				detail("[Deeper calls omitted]", continuation);
			}
		};

		const argsRec = owner.args as { code?: unknown } | undefined;
		const code = typeof argsRec?.code === "string" ? argsRec.code : undefined;
		const items = childLists.get(rootId) ?? [];
		if (code && rootDetails) {
			const key = `${rootId}:script`;
			const scriptOpen = this.isExpanded(key, expanded);
			actions.set(lines.length, key);
			lines.push(themeFg(theme, "dim", "  ├─ ") + themeFg(theme, "mdLink", `[Script] ${scriptOpen ? "▾" : "▸"}`));
			if (scriptOpen) detail(code, "     ", key);
		}
		items.forEach((call, index) => visit(call, "  ", !rootDetails && index === items.length - 1, 0));
		if (rootDetails) {
			const key = `${rootId}:output`;
			const outputOpen = this.isExpanded(key, expanded);
			actions.set(lines.length, key);
			lines.push(
				themeFg(theme, "dim", "  └─ ") + themeFg(theme, "mdLink", `${code ? "[Script output]" : "[Output]"} ${outputOpen ? "▾" : "▸"}`),
			);
			if (outputOpen) {
				detail(
					resultText(owner.result) || (partial || !owner.result ? "Running…" : "No text output"),
					"     ",
					key,
				);
			}
		}
		if (this.incomplete.has(rootId)) {
			lines.push(themeFg(theme, "warning", "  [Nested call record is incomplete or truncated]"));
		}

		const projection = {
			lines: lines.map((line) => truncateToWidth(line, safeWidth, "…")),
			actions,
		};
		this.renderCache.set(cacheKey, {
			width: safeWidth,
			theme,
			palette,
			args: owner.args,
			result: owner.result,
			expanded,
			partial,
			label,
			rootDetails,
			projection,
		});
		return projection;
	}
}
