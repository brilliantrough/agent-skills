import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { displayWidth, sanitizeInlineText, sanitizeTerminalText, truncateDisplayWidth } from "../transcript-state.js";
import type {
	SubagentProvider,
	SubagentRunDetail,
	SubagentRunStatus,
	SubagentRunSummary,
	SubagentTimelineItem,
} from "./types.js";
import { isActiveSubagentStatus, isSubagentTool } from "./types.js";

const require = createRequire(import.meta.url);
const MAX_JSONL_BYTES = 1024 * 1024;
const MAX_ITEM_TEXT_CHARS = 8000;
const MAX_ARGS_TEXT_CHARS = 1200;
const MAX_SEED_JSON_BYTES = 2 * 1024 * 1024;
const MAX_LOG_TAIL_BYTES = 128 * 1024;
const MAX_RECENT_BG_DIRS = 3;
const MAX_SESSION_BG_DIRS = 16;

interface SqliteStatementLike {
	all(...params: unknown[]): unknown[];
}

interface SqliteDatabaseLike {
	prepare(sql: string): SqliteStatementLike;
	close(): void;
}

type SqliteConstructor = new (file: string, options?: { readOnly?: boolean }) => SqliteDatabaseLike;

let cachedSqliteCtor: SqliteConstructor | null | undefined;

function loadSqliteCtor(): SqliteConstructor | undefined {
	if (cachedSqliteCtor !== undefined) return cachedSqliteCtor ?? undefined;
	try {
		const mod = require("node:sqlite") as { DatabaseSync?: SqliteConstructor };
		cachedSqliteCtor = typeof mod.DatabaseSync === "function" ? mod.DatabaseSync : null;
	} catch {
		cachedSqliteCtor = null;
	}
	return cachedSqliteCtor ?? undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed ? trimmed : undefined;
}

function asInline(value: unknown, maxCols = 96): string | undefined {
	const raw = asNonEmptyString(value);
	if (!raw) return undefined;
	const flat = sanitizeInlineText(raw);
	if (!flat) return undefined;
	return displayWidth(flat) > maxCols ? truncateDisplayWidth(flat, maxCols, "…") : flat;
}

function asFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isoFromEpochOrString(value: unknown): string | undefined {
	if (typeof value === "string" && value.trim()) return value.trim();
	if (typeof value === "number" && Number.isFinite(value) && value > 0) {
		return new Date(value).toISOString();
	}
	return undefined;
}

function boundText(text: string | undefined, limit = MAX_ITEM_TEXT_CHARS): string {
	if (!text) return "";
	const clean = sanitizeTerminalText(text);
	if (clean.length <= limit) return clean;
	return `${clean.slice(0, Math.max(0, limit - 1))}…`;
}

export function normalizeSubagentStatus(raw: unknown, fallback: SubagentRunStatus = "completed"): SubagentRunStatus {
	const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	if (s === "queued" || s === "pending") return "queued";
	if (s === "running" || s === "in_progress") return "running";
	if (s === "completed" || s === "complete" || s === "committed" || s === "done" || s === "success") {
		return "completed";
	}
	if (s === "failed" || s === "error") return "failed";
	if (s === "cancelled" || s === "canceled" || s === "killed" || s === "stopped") return "cancelled";
	if (s === "interrupted" || s === "aborted") return "interrupted";
	return fallback;
}

export function extractToolContentText(rawResult: unknown): string {
	if (typeof rawResult === "string") return rawResult;
	if (!isRecord(rawResult)) return "";
	if (typeof rawResult.text === "string") return rawResult.text;
	if (!Array.isArray(rawResult.content)) return "";
	const parts: string[] = [];
	for (const part of rawResult.content) {
		if (isRecord(part) && part.type === "text" && typeof part.text === "string" && part.text.trim()) {
			parts.push(part.text);
		}
	}
	return parts.join("\n").trim();
}

function summarizeArgsInline(args: unknown, maxCols = 72): string | undefined {
	if (!isRecord(args)) return undefined;
	const priorityKeys = ["path", "file_path", "filePath", "command", "cmd", "pattern", "query", "task", "name"];
	for (const key of priorityKeys) {
		const inline = asInline(args[key], maxCols);
		if (inline) return inline;
	}
	for (const val of Object.values(args)) {
		const inline = asInline(val, maxCols);
		if (inline) return inline;
	}
	return undefined;
}

function summarizeArgsBlock(args: unknown, inlineSummary?: string): string | undefined {
	if (!isRecord(args)) return undefined;
	const entries = Object.entries(args).filter(([, v]) => v !== undefined);
	if (entries.length === 0) return undefined;
	if (entries.length === 1) {
		const single = entries[0]![1];
		if (typeof single === "string" && !single.includes("\n") && single.trim() === (inlineSummary ?? "")) {
			return undefined;
		}
	}
	const lines: string[] = [];
	for (const [key, val] of entries) {
		let rendered: string;
		if (typeof val === "string") {
			rendered = val;
		} else {
			try {
				rendered = JSON.stringify(val);
			} catch {
				rendered = String(val);
			}
		}
		if (rendered.includes("\n")) {
			lines.push(`${key}:`);
			for (const sub of rendered.split(/\r?\n/)) {
				lines.push(`  ${sub}`);
			}
		} else {
			lines.push(`${key}: ${rendered}`);
		}
	}
	return boundText(lines.join("\n"), MAX_ARGS_TEXT_CHARS);
}

function parseTrailList(raw: unknown): string[] | undefined {
	if (!isRecord(raw)) return undefined;
	const items: string[] = [];
	if (Array.isArray(raw.trail)) {
		for (const entry of raw.trail) {
			const text =
				typeof entry === "string"
					? asInline(entry, 160)
					: isRecord(entry)
						? asInline(entry.label, 160)
						: undefined;
			if (text) items.push(text);
		}
	}
	if (isRecord(raw.current)) {
		const cur = asInline(raw.current.label, 160);
		if (cur && items[items.length - 1] !== cur) items.push(cur);
	}
	return items.length > 0 ? items.slice(-12) : undefined;
}

function normalizeJ0k3rTask(
	task: Record<string, unknown>,
	toolCallId?: string,
	fallbackTimestamp?: string,
): SubagentRunSummary | undefined {
	const id = asNonEmptyString(task.id);
	if (!id) return undefined;
	const agent = asInline(task.agent, 52) ?? "subagent";
	const displayName = asInline(task.display_name, 80);
	const taskPrompt = asNonEmptyString(task.task);
	const title = displayName ?? asInline(taskPrompt, 52) ?? agent;
	const usage = isRecord(task.usage) ? task.usage : undefined;
	const liveTrail = parseTrailList(task.live_activity);
	const currentLabel =
		isRecord(task.live_activity) && isRecord(task.live_activity.current)
			? asInline(task.live_activity.current.label, 96)
			: undefined;
	const status = normalizeSubagentStatus(task.status, task.ended_at ? "completed" : "running");
	const summary = asNonEmptyString(task.result) ?? asNonEmptyString(task.output_preview);
	const error = asNonEmptyString(task.error);
	const createdAt = isoFromEpochOrString(task.created_at) ?? fallbackTimestamp;
	const startedAt = isoFromEpochOrString(task.started_at) ?? fallbackTimestamp;
	const endedAt = isoFromEpochOrString(task.ended_at) ?? (!isActiveSubagentStatus(status) ? fallbackTimestamp : undefined);
	const lastActivityAt =
		isoFromEpochOrString(task.last_activity_at) ?? endedAt ?? fallbackTimestamp ?? startedAt;
	return {
		id,
		provider: "j0k3r",
		title,
		agent,
		status,
		...(asNonEmptyString(task.effective_mode ?? task.mode) ? { mode: asNonEmptyString(task.effective_mode ?? task.mode) } : {}),
		...(asNonEmptyString(task.model) ? { model: asNonEmptyString(task.model) } : {}),
		...(asNonEmptyString(task.effort) ? { effort: asNonEmptyString(task.effort) } : {}),
		...(taskPrompt ? { task: taskPrompt } : {}),
		...(createdAt ? { createdAt } : {}),
		...(startedAt ? { startedAt } : {}),
		...(endedAt ? { endedAt } : {}),
		...(lastActivityAt ? { lastActivityAt } : {}),
		...(currentLabel ?? asInline(task.last_activity, 96)
			? { lastActivity: currentLabel ?? asInline(task.last_activity, 96) }
			: {}),
		...(asFiniteNumber(usage?.turns) !== undefined ? { turns: asFiniteNumber(usage?.turns) } : {}),
		...(asFiniteNumber(usage?.cost) !== undefined ? { cost: asFiniteNumber(usage?.cost) } : {}),
		...(asFiniteNumber(usage?.contextTokens) !== undefined ? { contextTokens: asFiniteNumber(usage?.contextTokens) } : {}),
		...(error ? { error } : {}),
		...(summary ? { summary } : {}),
		...(asNonEmptyString(task.nested_session_path) ? { sessionPath: asNonEmptyString(task.nested_session_path) } : {}),
		...(asNonEmptyString(task.cwd) ? { cwd: asNonEmptyString(task.cwd) } : {}),
		...(asNonEmptyString(task.session_id) ? { sessionId: asNonEmptyString(task.session_id) } : {}),
		toolCallIds: toolCallId ? [toolCallId] : [],
		...(liveTrail ? { liveTrail } : {}),
	};
}

function inferBgProvider(toolName: string, task: Record<string, unknown>, details?: Record<string, unknown>): SubagentProvider {
	const name = toolName.toLowerCase();
	const schema = typeof details?.schema_version === "string" ? details.schema_version : "";
	if (isRecord(task.delegate) || name === "bg_delegate" || schema.includes("delegate")) return "bg-delegate";
	if (isRecord(task.fusion) || name.startsWith("fusion_") || schema.includes("fusion")) return "bg-fusion";
	return "bg-shell";
}

function deriveBgMetadataPath(task: Record<string, unknown>, cwd?: string): string | undefined {
	const explicit = asNonEmptyString(task.metadataAbsPath);
	if (explicit) return explicit;
	const outputPath = asNonEmptyString(task.outputAbsPath) ?? asNonEmptyString(task.outputPath);
	if (!outputPath || !outputPath.endsWith(".output")) return undefined;
	const rawMeta = `${outputPath.slice(0, -".output".length)}.json`;
	return isAbsolute(rawMeta) ? rawMeta : cwd ? resolve(cwd, rawMeta) : rawMeta;
}

function extractDirectiveText(obj: Record<string, unknown>): string | undefined {
	if (isRecord(obj.directive)) {
		return asNonEmptyString(obj.directive.text);
	}
	return asNonEmptyString(obj.directive) ?? asNonEmptyString(obj.task);
}

function readDelegateDirective(artifactDirAbs: string): string | undefined {
	const seedPath = join(artifactDirAbs, "seed.json");
	if (!existsSync(seedPath)) return undefined;
	try {
		if (statSync(seedPath).size > MAX_SEED_JSON_BYTES) return undefined;
		const parsed = JSON.parse(readFileSync(seedPath, "utf8"));
		return isRecord(parsed) ? extractDirectiveText(parsed) : undefined;
	} catch {
		return undefined;
	}
}

function deriveBgMetadataPathFromArtifact(
	artifactDir: string | undefined,
	taskId: string,
	cwd?: string,
): string | undefined {
	if (!artifactDir) return undefined;
	const normalized = artifactDir.replace(/\\/g, "/").replace(/\/+$/, "");
	const parts = normalized.split("/");
	const piIdx = parts.lastIndexOf(".pi");
	if (piIdx < 0 || parts.length < piIdx + 4) return undefined;
	const kind = parts[piIdx + 1];
	if (kind !== "delegate" && kind !== "fusion") return undefined;
	const runDir = parts[piIdx + 2];
	const idPart = taskId && !taskId.startsWith("tool:") ? taskId : parts[piIdx + 3];
	if (!runDir || !idPart) return undefined;
	const prefix = parts.slice(0, piIdx + 1).join("/");
	const rawMeta = `${prefix}/tasks/${runDir}/${idPart}.json`;
	return isAbsolute(rawMeta) ? rawMeta : cwd ? resolve(cwd, rawMeta) : rawMeta;
}

function normalizeBgTask(
	task: Record<string, unknown>,
	provider: SubagentProvider,
	details?: Record<string, unknown>,
	rawResult?: unknown,
	toolCallId?: string,
	fallbackTimestamp?: string,
	fallbackCwd?: string,
): SubagentRunSummary | undefined {
	const id = asNonEmptyString(task.id) ?? asNonEmptyString(details?.task_id);
	if (!id) return undefined;
	const delegate = isRecord(task.delegate) ? task.delegate : undefined;
	const fusion = isRecord(task.fusion) ? task.fusion : undefined;
	const route =
		(isRecord(delegate?.route) ? delegate.route : undefined) ??
		(isRecord(details?.route) ? details.route : undefined);
	const qualifiedRoute =
		asNonEmptyString(route?.qualifiedId ?? route?.qualified_id) ??
		(asNonEmptyString(route?.provider) && asNonEmptyString(route?.model)
			? `${route?.provider}/${route?.model}`
			: asNonEmptyString(route?.model));
	const model = asNonEmptyString(task.model) ?? qualifiedRoute;
	const cwd = asNonEmptyString(task.cwd) ?? fallbackCwd;
	const outputPath = asNonEmptyString(task.outputAbsPath) ?? asNonEmptyString(task.outputPath);
	const metadataPath = deriveBgMetadataPath(task, cwd);
	const artifactDir =
		asNonEmptyString(delegate?.artifactDirAbs) ??
		asNonEmptyString(delegate?.artifactDir) ??
		asNonEmptyString(fusion?.artifactDirAbs ?? fusion?.artifactDir) ??
		asNonEmptyString(details?.artifact_dir);
	const status = normalizeSubagentStatus(details?.state ?? task.status, task.endTime ? "completed" : "running");
	const toolUsage = isRecord(task.toolUsage) ? task.toolUsage : undefined;
	const tokenUsage = isRecord(task.tokenUsage) ? task.tokenUsage : undefined;
	const contextUsage = isRecord(task.contextUsage) ? task.contextUsage : undefined;
	const workflow = asInline(details?.workflow ?? fusion?.workflow, 48);
	const exitCode = asFiniteNumber(task.exitCode);
	const contentText = extractToolContentText(rawResult);
	const lastActivity =
		workflow && isRecord(details?.event) && typeof details.event.type === "string"
			? asInline(`${workflow}: ${details.event.type}`, 96)
			: exitCode !== undefined && status !== "running"
				? `exit ${exitCode}`
				: undefined;
	const agent =
		provider === "bg-delegate"
			? "delegate"
			: provider === "bg-fusion"
				? workflow ? `fusion:${workflow}` : "fusion"
				: "bg_run";
	const startIso = isoFromEpochOrString(task.startTime) ?? fallbackTimestamp;
	const endIso = isoFromEpochOrString(task.endTime) ?? (!isActiveSubagentStatus(status) ? fallbackTimestamp : undefined);
	const lastIso =
		isoFromEpochOrString(task.endTime) ?? endIso ?? fallbackTimestamp ?? startIso;
	const bgTurns = asFiniteNumber(details?.turns) ?? asFiniteNumber(toolUsage?.totalCalls);
	const isShellTask = provider === "bg-shell" && task.isAgent !== true;
	const delegateDirective = delegate ? extractDirectiveText(delegate) : undefined;
	const shellCommand = isShellTask ? asNonEmptyString(task.command) : undefined;
	const title =
		asInline(task.name, 72) ??
		asInline(task.description, 60) ??
		(isShellTask ? asInline(task.command, 48) : asInline(delegateDirective, 52)) ??
		(provider === "bg-delegate" ? "delegate" : provider === "bg-fusion" ? "fusion" : "bg");
	const taskPrompt =
		delegateDirective ??
		asNonEmptyString(task.description) ??
		shellCommand;
	return {
		id,
		provider,
		title,
		agent,
		status,
		mode: provider === "bg-delegate" ? "delegate" : provider === "bg-fusion" ? "fusion" : "background",
		...(model ? { model } : {}),
		...(taskPrompt ? { task: taskPrompt } : {}),
		...(shellCommand ? { command: shellCommand } : {}),
		...(startIso ? { createdAt: startIso } : {}),
		...(startIso ? { startedAt: startIso } : {}),
		...(endIso ? { endedAt: endIso } : {}),
		...(lastIso ? { lastActivityAt: lastIso } : {}),
		...(lastActivity ? { lastActivity } : {}),
		...(bgTurns !== undefined ? { turns: bgTurns } : {}),
		...(asFiniteNumber(tokenUsage?.cost) !== undefined ? { cost: asFiniteNumber(tokenUsage?.cost) } : {}),
		...(asFiniteNumber(contextUsage?.tokens) !== undefined
			? { contextTokens: asFiniteNumber(contextUsage?.tokens) }
			: {}),
		...(asNonEmptyString(task.error) ?? asNonEmptyString(details?.error_code)
			? { error: asNonEmptyString(task.error) ?? asNonEmptyString(details?.error_code) }
			: {}),
		...(contentText && status !== "running" ? { summary: contentText } : {}),
		...(outputPath ? { outputPath } : {}),
		...(metadataPath ? { metadataPath } : {}),
		...(artifactDir ? { artifactDir } : {}),
		...(cwd ? { cwd } : {}),
		toolCallIds: toolCallId ? [toolCallId] : [],
	};
}

export interface ToolSubagentExtraction {
	readonly primary?: SubagentRunSummary;
	readonly all: readonly SubagentRunSummary[];
}

export function extractSubagentFromTool(input: {
	toolCallId: string;
	toolName: string;
	args?: unknown;
	isPartial?: boolean;
	isError?: boolean;
	result?: unknown;
	timestamp?: string;
}): ToolSubagentExtraction {
	const { toolCallId, toolName, args, isPartial, isError, result, timestamp } = input;
	if (!isSubagentTool(toolName)) return { all: [] };
	const lower = toolName.toLowerCase();
	const resultObj = isRecord(result) ? result : undefined;
	const details = isRecord(resultObj?.details) ? resultObj.details : undefined;
	const argsObj = isRecord(args) ? args : undefined;
	const failed = Boolean(isError || resultObj?.isError);
	const all: SubagentRunSummary[] = [];

	if (lower.startsWith("subagent_")) {
		const candidateTasks: Record<string, unknown>[] = [];
		const seenIds = new Set<string>();
		const pushCandidate = (rawTask: Record<string, unknown>) => {
			const id = asNonEmptyString(rawTask.id);
			if (!id || seenIds.has(id)) return;
			seenIds.add(id);
			candidateTasks.push(rawTask);
		};
		if (details && isRecord(details.task)) pushCandidate(details.task);
		if (details && Array.isArray(details.tasks)) {
			for (const entry of details.tasks) if (isRecord(entry)) pushCandidate(entry);
		}
		if (details && Array.isArray(details.results)) {
			for (const entry of details.results) {
				if (!isRecord(entry)) continue;
				if (isRecord(entry.task)) pushCandidate(entry.task);
				else if (asNonEmptyString(entry.id)) pushCandidate(entry);
			}
		}
		if (details && Array.isArray(details.members)) {
			for (const entry of details.members) {
				if (!isRecord(entry)) continue;
				const memberId = asNonEmptyString(entry.task_id ?? entry.id);
				if (!memberId || seenIds.has(memberId)) continue;
				pushCandidate({
					...entry,
					id: memberId,
					status: entry.state ?? entry.status,
					mode: entry.effective_mode ?? entry.mode,
					...(entry.display_name === undefined && argsObj?.display_name !== undefined
						? { display_name: argsObj.display_name }
						: {}),
					...(entry.task === undefined && argsObj?.task !== undefined ? { task: argsObj.task } : {}),
				});
			}
		}
		for (const rawTask of candidateTasks) {
			const norm = normalizeJ0k3rTask(rawTask, toolCallId, timestamp);
			if (norm) all.push(norm);
		}
		if (all.length > 0) return { primary: all[0], all };

		if (lower === "subagent_run" || lower === "subagent_continue") {
			const singleDetailsId =
				Array.isArray(details?.task_ids) && details.task_ids.length === 1
					? asNonEmptyString(details.task_ids[0])
					: undefined;
			const taskId = asNonEmptyString(argsObj?.task_id ?? argsObj?.taskId) ?? singleDetailsId;
			const id = taskId ?? `tool:${toolCallId}`;
			const agent = asInline(argsObj?.agent, 52) ?? "subagent";
			const taskText = asNonEmptyString(argsObj?.task ?? argsObj?.message);
			const title =
				asInline(argsObj?.display_name ?? argsObj?.name, 80) ??
				asInline(taskText, 52) ??
				agent;
			const status: SubagentRunStatus = failed ? "failed" : isPartial === false && result !== undefined ? "completed" : "running";
			const text = extractToolContentText(result);
			const fallback: SubagentRunSummary = {
				id,
				provider: "j0k3r",
				title,
				agent,
				status,
				...(asNonEmptyString(argsObj?.mode) ? { mode: asNonEmptyString(argsObj?.mode) } : {}),
				...(asNonEmptyString(argsObj?.model) ? { model: asNonEmptyString(argsObj?.model) } : {}),
				...(asNonEmptyString(argsObj?.effort) ? { effort: asNonEmptyString(argsObj?.effort) } : {}),
				...(taskText ? { task: taskText } : {}),
				...(timestamp ? { createdAt: timestamp, startedAt: timestamp, lastActivityAt: timestamp } : {}),
				...(text && status !== "running" ? { summary: text } : {}),
				toolCallIds: [toolCallId],
			};
			return { primary: fallback, all: [fallback] };
		}
		return { all: [] };
	}

	const taskObj = details && isRecord(details.task) ? details.task : undefined;
	if (taskObj) {
		const provider = inferBgProvider(lower, taskObj, details);
		const norm = normalizeBgTask(taskObj, provider, details, result, toolCallId, timestamp);
		if (norm) all.push(norm);
	}
	if (details && Array.isArray(details.tasks)) {
		for (const entry of details.tasks) {
			if (!isRecord(entry)) continue;
			const provider = inferBgProvider(lower, entry, details);
			const norm = normalizeBgTask(entry, provider, details, undefined, toolCallId, timestamp);
			if (norm) all.push(norm);
		}
	}
	if (all.length > 0) return { primary: all[0], all };

	const detailsTaskId = asNonEmptyString(details?.task_id ?? argsObj?.taskId ?? argsObj?.task_id);
	if (lower === "bg_result" && !asNonEmptyString(details?.artifact_dir)) {
		const text = extractToolContentText(result);
		const artMatch = /^Artifacts:\s*((?:.*[\\/])?\.pi[\\/](delegate|fusion)[\\/][^\\/\s]+[\\/]([a-zA-Z0-9_-]+))\s*$/m.exec(text);
		if (artMatch) {
			const artifactDir = artMatch[1]!.trim();
			const kind = artMatch[2]!;
			const taskId = detailsTaskId ?? artMatch[3]!;
			const provider: SubagentProvider = kind === "fusion" ? "bg-fusion" : "bg-delegate";
			const errMatch = /^\[([a-z0-9_:-]+)\]\s*(.+)$/im.exec(text);
			const run: SubagentRunSummary = {
				id: taskId,
				provider,
				title: asInline(taskId, 72) ?? "bg",
				agent: provider === "bg-fusion" ? "fusion" : "delegate",
				status: failed ? "failed" : isPartial === false ? "completed" : "running",
				artifactDir,
				...(!failed ? {} : { error: errMatch ? `${errMatch[1]}: ${errMatch[2]}` : text || "delegate failed" }),
				...(timestamp ? { endedAt: timestamp, lastActivityAt: timestamp } : {}),
				...(text ? { summary: text } : {}),
				toolCallIds: [toolCallId],
			};
			return { primary: run, all: [run] };
		}
	}

	if (detailsTaskId) {
		const schema = typeof details?.schema_version === "string" ? details.schema_version : "";
		const artifactDir = asNonEmptyString(details?.artifact_dir);
		const provider: SubagentProvider =
			lower.startsWith("fusion_") ||
			Boolean(details?.workflow) ||
			schema.includes("fusion") ||
			Boolean(artifactDir?.includes(".pi/fusion"))
				? "bg-fusion"
				: lower === "bg_delegate" || schema.includes("delegate") || Boolean(artifactDir?.includes(".pi/delegate"))
					? "bg-delegate"
					: "bg-shell";
		const status = normalizeSubagentStatus(
			details?.state ?? details?.status,
			failed ? "failed" : isPartial === false ? "completed" : "running",
		);
		const route = details && isRecord(details.route) ? details.route : undefined;
		const model =
			asNonEmptyString(route?.qualified_id ?? route?.qualifiedId) ??
			(asNonEmptyString(route?.provider) && asNonEmptyString(route?.model)
				? `${route.provider}/${route.model}`
				: asNonEmptyString(route?.model));
		const text = extractToolContentText(result);
		const shellCommand = provider === "bg-shell" ? asNonEmptyString(argsObj?.command) : undefined;
		const taskPrompt = asNonEmptyString(argsObj?.directive ?? argsObj?.task ?? argsObj?.description);
		const errText = asNonEmptyString(details?.error_code) ?? (status === "failed" && text ? text : undefined);
		const run: SubagentRunSummary = {
			id: detailsTaskId,
			provider,
			title: asInline(argsObj?.name ?? argsObj?.description, 72) ?? asInline(detailsTaskId, 72) ?? "bg",
			agent: provider === "bg-delegate" ? "delegate" : provider === "bg-fusion" ? "fusion" : "bg_run",
			status,
			...(model ? { model } : {}),
			...(taskPrompt ? { task: taskPrompt } : {}),
			...(shellCommand ? { command: shellCommand } : {}),
			...(asFiniteNumber(details?.turns) !== undefined ? { turns: asFiniteNumber(details?.turns) } : {}),
			...(artifactDir ? { artifactDir } : {}),
			...(!isActiveSubagentStatus(status) && timestamp ? { endedAt: timestamp } : {}),
			...(timestamp ? { lastActivityAt: timestamp } : {}),
			...(errText ? { error: errText } : {}),
			...(text && status !== "running" ? { summary: text } : {}),
			toolCallIds: [toolCallId],
		};
		return { primary: run, all: [run] };
	}

	if (lower === "bg_delegate" || lower === "bg_run" || lower === "bg_run_pi_attested" || lower.startsWith("fusion_")) {
		const provider: SubagentProvider =
			lower === "bg_delegate" ? "bg-delegate" : lower.startsWith("fusion_") ? "bg-fusion" : "bg-shell";
		const shellCommand = provider === "bg-shell" ? asNonEmptyString(argsObj?.command) : undefined;
		const taskText = asNonEmptyString(
			argsObj?.task ??
				argsObj?.directive ??
				argsObj?.prompt ??
				argsObj?.description ??
				shellCommand,
		);
		const title =
			asInline(argsObj?.name ?? argsObj?.description, 72) ??
			asInline(taskText, 52) ??
			lower;
		const eventObj = details && isRecord(details.event) ? details.event : undefined;
		const lastActivity = asInline(
			typeof eventObj?.type === "string" ? eventObj.type : details?.status,
			96,
		);
		const status: SubagentRunStatus = failed ? "failed" : isPartial === false && result !== undefined ? "completed" : "running";
		const text = extractToolContentText(result);
		const fallback: SubagentRunSummary = {
			id: `tool:${toolCallId}`,
			provider,
			title,
			agent: provider === "bg-delegate" ? "delegate" : provider === "bg-fusion" ? lower.slice(7) : "bg_run",
			status,
			...(asNonEmptyString(argsObj?.model) ? { model: asNonEmptyString(argsObj?.model) } : {}),
			...(taskText ? { task: taskText } : {}),
			...(shellCommand ? { command: shellCommand } : {}),
			...(timestamp ? { createdAt: timestamp, startedAt: timestamp, lastActivityAt: timestamp } : {}),
			...(lastActivity ? { lastActivity } : {}),
			...(failed && text ? { error: text } : {}),
			...(text && status !== "running" ? { summary: text } : {}),
			toolCallIds: [toolCallId],
		};
		return { primary: fallback, all: [fallback] };
	}

	return { all: [] };
}

export function extractSubagentFromCustomMessage(
	customType: unknown,
	details: unknown,
	content?: unknown,
	timestamp?: string,
): SubagentRunSummary | undefined {
	if (customType !== "subagent-completion") return undefined;
	const detailObj = isRecord(details) ? details : undefined;
	const taskObj = detailObj && isRecord(detailObj.task) ? detailObj.task : detailObj;
	if (!taskObj) return undefined;
	const norm = normalizeJ0k3rTask(taskObj, undefined, timestamp);
	if (norm) return norm;
	const fallbackText = typeof content === "string" ? content.trim() : "";
	const id = asNonEmptyString(taskObj.id);
	if (!id) return undefined;
	return {
		id,
		provider: "j0k3r",
		title: asInline(taskObj.display_name ?? taskObj.agent, 72) ?? asInline(id, 72) ?? "subagent",
		agent: asInline(taskObj.agent, 52) ?? "subagent",
		status: normalizeSubagentStatus(taskObj.status, "completed"),
		...(fallbackText ? { summary: fallbackText } : {}),
		...(timestamp ? { endedAt: timestamp, lastActivityAt: timestamp } : {}),
		toolCallIds: [],
	};
}

export function extractSessionSubagents(entries: readonly unknown[]): SubagentRunSummary[] {
	const callById = new Map<string, { toolName: string; args?: unknown; timestamp?: string }>();
	const out: SubagentRunSummary[] = [];

	for (const rawEntry of entries) {
		if (!isRecord(rawEntry)) continue;
		const entryTs = asNonEmptyString(rawEntry.timestamp);
		if (rawEntry.type === "custom_message") {
			const summary = extractSubagentFromCustomMessage(rawEntry.customType, rawEntry.details, rawEntry.content, entryTs);
			if (summary) out.push(summary);
			continue;
		}
		if (rawEntry.type !== "message" || !isRecord(rawEntry.message)) continue;
		const msg = rawEntry.message;
		if (msg.role === "custom") {
			const summary = extractSubagentFromCustomMessage(msg.customType, msg.details, msg.content, entryTs);
			if (summary) out.push(summary);
			continue;
		}
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const part of msg.content) {
				if (!isRecord(part) || part.type !== "toolCall") continue;
				const id = asNonEmptyString(part.id);
				const name = asNonEmptyString(part.name);
				if (!id || !name || !isSubagentTool(name)) continue;
				callById.set(id, { toolName: name, args: part.arguments, timestamp: entryTs });
			}
			continue;
		}
		if (msg.role === "toolResult") {
			const toolCallId = asNonEmptyString(msg.toolCallId);
			const meta = toolCallId ? callById.get(toolCallId) : undefined;
			const toolName = asNonEmptyString(msg.toolName) ?? meta?.toolName;
			if (!toolCallId || !toolName || !isSubagentTool(toolName)) continue;
			const extracted = extractSubagentFromTool({
				toolCallId,
				toolName,
				args: meta?.args,
				isPartial: false,
				isError: Boolean(msg.isError),
				result: msg,
				timestamp: entryTs ?? meta?.timestamp,
			});
			out.push(...extracted.all);
			callById.delete(toolCallId);
		}
	}

	for (const [toolCallId, meta] of callById.entries()) {
		const extracted = extractSubagentFromTool({
			toolCallId,
			toolName: meta.toolName,
			args: meta.args,
			isPartial: true,
			timestamp: meta.timestamp,
		});
		out.push(...extracted.all);
	}
	return out;
}

export function resolveJ0k3rHistoryDbPath(env: Record<string, string | undefined> = process.env): string {
	if (env.PI_SUBAGENTS_HISTORY_DB_PATH) return resolve(env.PI_SUBAGENTS_HISTORY_DB_PATH);
	const homeDir = env.PI_SUBAGENTS_HISTORY_HOME
		? resolve(env.PI_SUBAGENTS_HISTORY_HOME)
		: join(env.XDG_DATA_HOME ? resolve(env.XDG_DATA_HOME) : join(env.HOME ?? homedir(), ".local", "share"), "pi", "subagents");
	return join(homeDir, "subagents-history.sqlite");
}

const J0K3R_METADATA_COLUMNS = `
	id, display_name, cwd, agent, mode, status, task, created_at,
	session_id, nested_session_path, started_at, ended_at,
	last_activity_at, last_activity, output_preview,
	usage_cost, usage_context_tokens, usage_turns,
	model, effort, error, result
`;

function rowToJ0k3rSummary(row: Record<string, unknown>): SubagentRunSummary | undefined {
	const id = asNonEmptyString(row.id);
	if (!id) return undefined;
	const agent = asInline(row.agent, 52) ?? "subagent";
	const displayName = asInline(row.display_name, 80);
	const taskPrompt = asNonEmptyString(row.task);
	const title = displayName ?? asInline(taskPrompt, 52) ?? agent;
	const summary = asNonEmptyString(row.result) ?? asNonEmptyString(row.output_preview);
	return {
		id,
		provider: "j0k3r",
		title,
		agent,
		status: normalizeSubagentStatus(row.status, row.ended_at ? "completed" : "running"),
		...(asNonEmptyString(row.mode) ? { mode: asNonEmptyString(row.mode) } : {}),
		...(asNonEmptyString(row.model) ? { model: asNonEmptyString(row.model) } : {}),
		...(asNonEmptyString(row.effort) ? { effort: asNonEmptyString(row.effort) } : {}),
		...(taskPrompt ? { task: taskPrompt } : {}),
		...(asNonEmptyString(row.created_at) ? { createdAt: asNonEmptyString(row.created_at) } : {}),
		...(asNonEmptyString(row.started_at) ? { startedAt: asNonEmptyString(row.started_at) } : {}),
		...(asNonEmptyString(row.ended_at) ? { endedAt: asNonEmptyString(row.ended_at) } : {}),
		...(asNonEmptyString(row.last_activity_at) ? { lastActivityAt: asNonEmptyString(row.last_activity_at) } : {}),
		...(asInline(row.last_activity, 96) ? { lastActivity: asInline(row.last_activity, 96) } : {}),
		...(asFiniteNumber(row.usage_turns) !== undefined ? { turns: asFiniteNumber(row.usage_turns) } : {}),
		...(asFiniteNumber(row.usage_cost) !== undefined ? { cost: asFiniteNumber(row.usage_cost) } : {}),
		...(asFiniteNumber(row.usage_context_tokens) !== undefined
			? { contextTokens: asFiniteNumber(row.usage_context_tokens) }
			: {}),
		...(asNonEmptyString(row.error) ? { error: asNonEmptyString(row.error) } : {}),
		...(summary ? { summary } : {}),
		...(asNonEmptyString(row.nested_session_path) ? { sessionPath: asNonEmptyString(row.nested_session_path) } : {}),
		...(asNonEmptyString(row.cwd) ? { cwd: asNonEmptyString(row.cwd) } : {}),
		...(asNonEmptyString(row.session_id) ? { sessionId: asNonEmptyString(row.session_id) } : {}),
		toolCallIds: [],
	};
}

function openReadOnlySqlite(dbPath: string): SqliteDatabaseLike | undefined {
	if (!existsSync(dbPath)) return undefined;
	const Sqlite = loadSqliteCtor();
	if (!Sqlite) return undefined;
	try {
		return new Sqlite(dbPath, { readOnly: true });
	} catch {
		return undefined;
	}
}

export function readJ0k3rSessionSummaries(options: {
	cwd?: string;
	sessionId?: string;
	knownTaskIds?: readonly string[];
	limit?: number;
	dbPath?: string;
	env?: Record<string, string | undefined>;
}): SubagentRunSummary[] {
	const dbPath = options.dbPath ?? resolveJ0k3rHistoryDbPath(options.env);
	const db = openReadOnlySqlite(dbPath);
	if (!db) return [];
	const limit = Math.max(1, options.limit ?? 80);
	const knownIds = [...new Set((options.knownTaskIds ?? []).filter((id) => Boolean(id) && !id.startsWith("tool:")))];
	try {
		const conditions: string[] = [];
		const params: unknown[] = [];
		if (options.cwd && options.sessionId) {
			conditions.push("(cwd = ? AND session_id = ?)");
			params.push(options.cwd, options.sessionId);
		}
		if (knownIds.length > 0) {
			conditions.push(`id IN (${knownIds.map(() => "?").join(", ")})`);
			params.push(...knownIds);
		}
		if (conditions.length === 0) return [];
		const sql = `
			SELECT ${J0K3R_METADATA_COLUMNS}
			FROM subagent_tasks
			WHERE ${conditions.join(" OR ")}
			ORDER BY COALESCE(last_activity_at, started_at, created_at) DESC, created_at DESC, id DESC
			LIMIT ?
		`;
		const rows = db.prepare(sql).all(...params, limit);
		const out: SubagentRunSummary[] = [];
		for (const row of rows) {
			if (!isRecord(row)) continue;
			const parsed = rowToJ0k3rSummary(row);
			if (parsed) out.push(parsed);
		}
		return out;
	} catch {
		return [];
	} finally {
		try {
			db.close();
		} catch {
			// Ignore sqlite close failure.
		}
	}
}

function extractJsonDirective(raw: string): string | undefined {
	const braceIdx = raw.indexOf("{");
	if (braceIdx < 0) return undefined;
	const jsonSlice = raw.slice(braceIdx).trim();
	if (!jsonSlice.endsWith("}")) return undefined;
	try {
		const parsed = JSON.parse(jsonSlice);
		return isRecord(parsed) ? extractDirectiveText(parsed) : undefined;
	} catch {
		return undefined;
	}
}

function stripDelegateSeedWrapper(rawUserText: string): string {
	if (
		rawUserText.startsWith("TASK SEED (JSON)") ||
		(rawUserText.startsWith("{") && rawUserText.includes('"directive"'))
	) {
		const extracted = extractJsonDirective(rawUserText);
		if (extracted) return extracted;
	}
	const directiveMarker = "\nYOUR DIRECTIVE (authoritative; this is what you must answer):\n";
	const markerIndex = rawUserText.indexOf(directiveMarker);
	if (markerIndex < 0) return rawUserText;
	let directive = rawUserText.slice(markerIndex + directiveMarker.length);
	const footer = "\n\nInvestigate using your read-only tools, then finish with a single self-contained answer.";
	const footerIndex = directive.lastIndexOf(footer);
	if (footerIndex >= 0) directive = directive.slice(0, footerIndex);
	return directive.trim();
}

export function parsePiSessionJsonl(raw: string): SubagentTimelineItem[] {
	const items: SubagentTimelineItem[] = [];
	const toolById = new Map<string, number>();

	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(trimmed);
		} catch {
			continue;
		}
		if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
		const msg = entry.message;
		const role = msg.role;

		if (role === "user") {
			let text = "";
			if (typeof msg.content === "string") text = msg.content;
			else if (Array.isArray(msg.content)) {
				text = msg.content
					.filter((part): part is Record<string, unknown> => isRecord(part) && part.type === "text" && typeof part.text === "string")
					.map((part) => part.text as string)
					.join("\n");
			}
			const clean = boundText(stripDelegateSeedWrapper(text.trim()));
			if (clean) items.push({ kind: "user", label: "task", text: clean });
			continue;
		}

		if (role === "assistant" && Array.isArray(msg.content)) {
			for (const part of msg.content) {
				if (!isRecord(part) || typeof part.type !== "string") continue;
				if (part.type === "thinking") {
					const thought = asNonEmptyString(part.thinking ?? part.text);
					if (thought) items.push({ kind: "thinking", text: boundText(thought) });
				} else if (part.type === "text") {
					const reply = asNonEmptyString(part.text);
					if (reply) items.push({ kind: "assistant", text: boundText(reply) });
				} else if (part.type === "toolCall") {
					const id = asNonEmptyString(part.id);
					const name = asNonEmptyString(part.name) ?? "tool";
					const argsSummary = summarizeArgsInline(part.arguments);
					const argsText = summarizeArgsBlock(part.arguments, argsSummary);
					const idx = items.length;
					items.push({
						kind: "tool",
						...(id ? { id } : {}),
						name,
						...(argsSummary ? { argsSummary } : {}),
						...(argsText ? { argsText } : {}),
						status: "completed",
					});
					if (id) toolById.set(id, idx);
				}
			}
			const err = asNonEmptyString(msg.errorMessage);
			if (err) items.push({ kind: "error", text: boundText(err) });
			continue;
		}

		if (role === "toolResult") {
			const callId = asNonEmptyString(msg.toolCallId);
			const outText = boundText(extractToolContentText(msg));
			const isErr = Boolean(msg.isError);
			const existingIdx = callId ? toolById.get(callId) : undefined;
			if (existingIdx !== undefined) {
				const prev = items[existingIdx];
				if (prev && prev.kind === "tool") {
					items[existingIdx] = {
						...prev,
						status: isErr ? "failed" : "completed",
						...(outText ? { output: outText } : {}),
					};
				}
			} else if (outText) {
				items.push({
					kind: "tool",
					...(callId ? { id: callId } : {}),
					name: asNonEmptyString(msg.toolName) ?? "tool",
					status: isErr ? "failed" : "completed",
					output: outText,
				});
			}
		}
	}
	return items;
}

function readBoundedUtf8(filePath: string, maxBytes: number, fromTail: boolean): { text: string; truncated: boolean } {
	const fd = openSync(filePath, "r");
	try {
		const size = fstatSync(fd).size;
		if (size <= 0) return { text: "", truncated: false };
		const readBytes = Math.min(size, maxBytes);
		const offset = fromTail ? Math.max(0, size - readBytes) : 0;
		const buf = Buffer.alloc(readBytes);
		const bytesRead = readSync(fd, buf, 0, readBytes, offset);
		let startByte = 0;
		if (offset > 0) {
			while (startByte < bytesRead && startByte < 3 && (buf[startByte]! & 0xc0) === 0x80) {
				startByte += 1;
			}
		}
		let text = buf.subarray(startByte, bytesRead).toString("utf8");
		const truncated = size > readBytes;
		if (truncated && fromTail) {
			const firstNl = text.indexOf("\n");
			if (firstNl >= 0 && firstNl < text.length - 1) text = text.slice(firstNl + 1);
		}
		return { text, truncated };
	} finally {
		closeSync(fd);
	}
}

function snapshotToTimelineItems(snapshot: Record<string, unknown>): SubagentTimelineItem[] {
	if (!Array.isArray(snapshot.items)) return [];
	const items: SubagentTimelineItem[] = [];
	const toolByKey = new Map<string, number>();

	for (const entry of snapshot.items) {
		if (!isRecord(entry) || typeof entry.type !== "string") continue;
		switch (entry.type) {
			case "attempt":
				if (typeof entry.attempt === "number") items.push({ kind: "attempt", attempt: entry.attempt });
				break;
			case "user": {
				const text = asNonEmptyString(entry.text);
				if (text) {
					items.push({
						kind: "user",
						...(asNonEmptyString(entry.label) ? { label: asNonEmptyString(entry.label) } : {}),
						text: boundText(text),
					});
				}
				break;
			}
			case "assistant": {
				const msg = isRecord(entry.message) ? entry.message : undefined;
				const content = Array.isArray(msg?.content) ? msg.content : [];
				for (const part of content) {
					if (!isRecord(part) || typeof part.type !== "string") continue;
					if (part.type === "thinking") {
						const t = asNonEmptyString(part.thinking ?? part.text);
						if (t) items.push({ kind: "thinking", text: boundText(t) });
					} else if (part.type === "text") {
						const t = asNonEmptyString(part.text);
						if (t) items.push({ kind: "assistant", text: boundText(t) });
					} else if (part.type === "toolCall") {
						const id = asNonEmptyString(part.id);
						const name = asNonEmptyString(part.name) ?? "tool";
						const argsSummary = summarizeArgsInline(part.arguments);
						const argsText = summarizeArgsBlock(part.arguments, argsSummary);
						const idx = items.length;
						items.push({
							kind: "tool",
							...(id ? { id } : {}),
							name,
							...(argsSummary ? { argsSummary } : {}),
							...(argsText ? { argsText } : {}),
							status: "completed",
						});
						if (id) toolByKey.set(id, idx);
					}
				}
				const errMsg = asNonEmptyString(msg?.errorMessage);
				if (errMsg) items.push({ kind: "error", text: boundText(errMsg) });
				break;
			}
			case "tool": {
				const id = asNonEmptyString(entry.id);
				const name = asNonEmptyString(entry.name) ?? "tool";
				const argsSummary = summarizeArgsInline(entry.arguments);
				const argsText = summarizeArgsBlock(entry.arguments, argsSummary);
				const output = boundText(extractToolContentText(entry.result));
				const statusStr = String(entry.status ?? "completed");
				const status: "running" | "completed" | "failed" =
					statusStr === "running" || statusStr === "pending"
						? "running"
						: statusStr === "failed" || Boolean(isRecord(entry.result) && entry.result.isError)
							? "failed"
							: "completed";
				const existingIdx = id ? toolByKey.get(id) : undefined;
				if (existingIdx !== undefined) {
					const prev = items[existingIdx];
					if (prev && prev.kind === "tool") {
						items[existingIdx] = {
							...prev,
							status,
							...(argsSummary && !prev.argsSummary ? { argsSummary } : {}),
							...(argsText && !prev.argsText ? { argsText } : {}),
							...(output ? { output } : {}),
						};
						break;
					}
				}
				const idx = items.length;
				items.push({
					kind: "tool",
					...(id ? { id } : {}),
					name,
					...(argsSummary ? { argsSummary } : {}),
					...(argsText ? { argsText } : {}),
					status,
					...(output ? { output } : {}),
				});
				if (id) toolByKey.set(id, idx);
				break;
			}
			case "tool_result": {
				const out = boundText(extractToolContentText(entry.result));
				const isErr = Boolean(isRecord(entry.result) && entry.result.isError);
				if (out) {
					items.push({
						kind: "tool",
						name: asNonEmptyString(entry.name) ?? "result",
						status: isErr ? "failed" : "completed",
						output: out,
					});
				}
				break;
			}
			case "bash": {
				const command = asNonEmptyString(entry.command) ?? "";
				items.push({
					kind: "bash",
					command: boundText(command, 400),
					...(asFiniteNumber(entry.exitCode) !== undefined ? { exitCode: asFiniteNumber(entry.exitCode) } : {}),
					...(asNonEmptyString(entry.status) ? { status: asNonEmptyString(entry.status) } : {}),
					...(asNonEmptyString(entry.output) ? { output: boundText(asNonEmptyString(entry.output)) } : {}),
				});
				break;
			}
			case "custom": {
				const text = asNonEmptyString(entry.fallbackText);
				if (text) {
					items.push({
						kind: "status",
						text: boundText(`[${asNonEmptyString(entry.customType) ?? "custom"}] ${text}`),
						severity: "info",
					});
				}
				break;
			}
			case "status": {
				const text = asNonEmptyString(entry.text);
				if (text) {
					const sev = entry.severity;
					items.push({
						kind: "status",
						text: boundText(text),
						...(sev === "info" || sev === "success" || sev === "warning" ? { severity: sev } : {}),
					});
				}
				break;
			}
			case "error": {
				const text = asNonEmptyString(entry.text);
				if (text) items.push({ kind: "error", text: boundText(text) });
				break;
			}
		}
	}
	return items;
}

function buildFallbackItems(summary: SubagentRunSummary, extraPrompt?: string, extraTranscript?: string): SubagentTimelineItem[] {
	const items: SubagentTimelineItem[] = [];
	const prompt = extraPrompt ?? summary.task;
	if (prompt) items.push({ kind: "user", label: "task", text: boundText(prompt) });
	if (summary.liveTrail && summary.liveTrail.length > 0) {
		for (const step of summary.liveTrail) items.push({ kind: "status", text: step, severity: "info" });
	}
	if (extraTranscript) items.push({ kind: "log", text: boundText(extraTranscript) });
	if (summary.summary) items.push({ kind: "assistant", text: boundText(summary.summary) });
	if (summary.error) items.push({ kind: "error", text: boundText(summary.error) });
	return items;
}

export function readJ0k3rTaskDetail(options: {
	taskId: string;
	cwd?: string;
	fallbackSummary?: SubagentRunSummary;
	dbPath?: string;
	env?: Record<string, string | undefined>;
}): SubagentRunDetail | undefined {
	const dbPath = options.dbPath ?? resolveJ0k3rHistoryDbPath(options.env);
	const db = openReadOnlySqlite(dbPath);
	let row: Record<string, unknown> | undefined;
	if (db) {
		try {
			const rows = options.cwd
				? db.prepare("SELECT * FROM subagent_tasks WHERE cwd = ? AND id = ? LIMIT 1").all(options.cwd, options.taskId)
				: [];
			const found = rows.length > 0 ? rows[0] : db.prepare("SELECT * FROM subagent_tasks WHERE id = ? LIMIT 1").all(options.taskId)[0];
			if (isRecord(found)) row = found;
		} catch {
			row = undefined;
		} finally {
			try {
				db.close();
			} catch {
				// Ignore sqlite close failure.
			}
		}
	}

	const dbSummary = row ? rowToJ0k3rSummary(row) : undefined;
	const summary = dbSummary
		? { ...options.fallbackSummary, ...dbSummary, toolCallIds: options.fallbackSummary?.toolCallIds ?? dbSummary.toolCallIds }
		: options.fallbackSummary;
	if (!summary) return undefined;

	if (row && typeof row.thread_snapshot_json === "string" && row.thread_snapshot_json.trim()) {
		try {
			const parsed = JSON.parse(row.thread_snapshot_json);
			if (isRecord(parsed)) {
				const snapshotItems = snapshotToTimelineItems(parsed);
				if (snapshotItems.length > 0) {
					return { summary, items: snapshotItems, sourceLabel: "sqlite:snapshot" };
				}
			}
		} catch {
			// Fall back to nested session or fallback text.
		}
	}

	const sessionPath = summary.sessionPath ?? (row ? asNonEmptyString(row.nested_session_path) : undefined);
	if (sessionPath && existsSync(sessionPath)) {
		try {
			const raw = readBoundedUtf8(sessionPath, MAX_JSONL_BYTES, false).text;
			const parsedItems = parsePiSessionJsonl(raw);
			if (parsedItems.length > 0) {
				if (summary.error && !parsedItems.some((item) => item.kind === "error")) {
					parsedItems.push({ kind: "error", text: boundText(summary.error) });
				}
				return { summary, items: parsedItems, sourceLabel: "session:jsonl" };
			}
		} catch {
			// Fall back to summary fields.
		}
	}

	const items = buildFallbackItems(
		summary,
		row ? asNonEmptyString(row.prompt) ?? asNonEmptyString(row.continuation_prompt) ?? asNonEmptyString(row.task) : undefined,
		row ? asNonEmptyString(row.transcript) : undefined,
	);
	return { summary, items, sourceLabel: row ? "sqlite:fields" : "memory" };
}

function readJsonFileSafe(filePath: string): Record<string, unknown> | undefined {
	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8"));
		return isRecord(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export function readBgTaskSummaries(options: {
	cwd: string;
	knownRuns?: readonly SubagentRunSummary[];
	sessionStartedAtMs: number;
	sessionId?: string;
	scanRecentDirs?: boolean;
}): SubagentRunSummary[] {
	const byId = new Map<string, SubagentRunSummary>();
	const visitedMeta = new Set<string>();
	const sessionKey =
		options.sessionId &&
		!options.sessionId.includes("/") &&
		!options.sessionId.includes("\\") &&
		!options.sessionId.endsWith(".jsonl")
			? options.sessionId
			: undefined;

	for (const run of options.knownRuns ?? []) {
		if (run.provider === "j0k3r") continue;
		const runBaseCwd = run.cwd ?? options.cwd;
		const rawMetaPath =
			run.metadataPath ??
			(run.outputPath && run.outputPath.endsWith(".output")
				? `${run.outputPath.slice(0, -".output".length)}.json`
				: deriveBgMetadataPathFromArtifact(run.artifactDir, run.id, runBaseCwd));
		const metaPath = rawMetaPath
			? isAbsolute(rawMetaPath)
				? rawMetaPath
				: resolve(runBaseCwd, rawMetaPath)
			: undefined;
		if (!metaPath || visitedMeta.has(metaPath) || !existsSync(metaPath)) continue;
		visitedMeta.add(metaPath);
		const task = readJsonFileSafe(metaPath);
		if (!task) continue;
		const provider = inferBgProvider("", task);
		const norm = normalizeBgTask(task, provider, undefined, undefined, undefined, undefined, runBaseCwd);
		if (norm) byId.set(norm.id, { ...norm, toolCallIds: run.toolCallIds });
	}

	if (options.scanRecentDirs !== false) {
		const tasksRoot = join(options.cwd, ".pi", "tasks");
		if (existsSync(tasksRoot)) {
			try {
				const dirStats: { path: string; mtimeMs: number }[] = [];
				for (const entry of readdirSync(tasksRoot, { withFileTypes: true })) {
					if (!entry.isDirectory()) continue;
					if (sessionKey && entry.name !== sessionKey && !entry.name.startsWith(`${sessionKey}-`)) {
						continue;
					}
					const dirPath = join(tasksRoot, entry.name);
					try {
						const st = statSync(dirPath);
						dirStats.push({ path: dirPath, mtimeMs: st.mtimeMs });
					} catch {
						// Ignore inaccessible task dir.
					}
				}
				dirStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
				const maxDirs = sessionKey ? MAX_SESSION_BG_DIRS : MAX_RECENT_BG_DIRS;
				let scannedNonEmpty = 0;
				for (const dir of dirStats) {
					if (scannedNonEmpty >= maxDirs) break;
					let files: string[];
					try {
						files = readdirSync(dir.path).filter((name) => name.endsWith(".json"));
					} catch {
						continue;
					}
					if (files.length === 0) continue;
					scannedNonEmpty += 1;
					for (const name of files) {
						const metaPath = join(dir.path, name);
						if (visitedMeta.has(metaPath)) continue;
						visitedMeta.add(metaPath);
						const task = readJsonFileSafe(metaPath);
						if (!task) continue;
						const status = normalizeSubagentStatus(task.status, "completed");
						const startTime = asFiniteNumber(task.startTime) ?? 0;
						const isKnown = typeof task.id === "string" && byId.has(task.id);
						if (!sessionKey && !isKnown && status !== "running" && startTime < options.sessionStartedAtMs - 60_000) {
							continue;
						}
						const norm = normalizeBgTask(task, inferBgProvider("", task), undefined, undefined, undefined, undefined, options.cwd);
						if (norm) byId.set(norm.id, norm);
					}
				}
			} catch {
				// Ignore unreadable .pi/tasks root.
			}
		}
	}

	return [...byId.values()];
}

function isDelegateLaunchCommand(text: string | undefined): boolean {
	return Boolean(text && (text.startsWith("'pi'") || text.startsWith("pi ")));
}

export function readBgTaskDetail(options: {
	run: SubagentRunSummary;
	cwd: string;
	maxLogBytes?: number;
}): SubagentRunDetail {
	const baseCwd = options.run.cwd ?? options.cwd;
	let summary = options.run;
	const resolvedMeta =
		summary.metadataPath ?? deriveBgMetadataPathFromArtifact(summary.artifactDir, summary.id, baseCwd);
	if (resolvedMeta) {
		const metaAbs = isAbsolute(resolvedMeta) ? resolvedMeta : resolve(baseCwd, resolvedMeta);
		if (existsSync(metaAbs)) {
			const task = readJsonFileSafe(metaAbs);
			if (task) {
				const refreshed = normalizeBgTask(task, inferBgProvider("", task), undefined, undefined, undefined, undefined, baseCwd);
				if (refreshed) {
					summary = {
						...summary,
						...refreshed,
						task: refreshed.task ?? (summary.task && !isDelegateLaunchCommand(summary.task) ? summary.task : undefined),
						toolCallIds: summary.toolCallIds,
					};
				}
			}
		}
	}

	const maxLogBytes = options.maxLogBytes ?? MAX_LOG_TAIL_BYTES;

	if (summary.provider === "bg-delegate" && summary.artifactDir) {
		const artifactDirAbs = isAbsolute(summary.artifactDir)
			? summary.artifactDir
			: resolve(baseCwd, summary.artifactDir);
		const seedDirective = readDelegateDirective(artifactDirAbs);
		if (seedDirective && (!summary.task || isDelegateLaunchCommand(summary.task))) {
			summary = { ...summary, task: seedDirective };
		}
		const childSessionDir = join(artifactDirAbs, "child-session");
		let sessionItems: SubagentTimelineItem[] = [];
		let sourceLabel = "delegate:artifact";
		if (existsSync(childSessionDir)) {
			try {
				const jsonls = readdirSync(childSessionDir)
					.filter((name) => name.endsWith(".jsonl"))
					.sort()
					.reverse();
				if (jsonls.length > 0) {
					const raw = readBoundedUtf8(join(childSessionDir, jsonls[0]!), MAX_JSONL_BYTES, false).text;
					sessionItems = parsePiSessionJsonl(raw);
					if (sessionItems.length > 0) sourceLabel = `delegate:${basename(jsonls[0]!)}`;
				}
			} catch {
				// Fall back below.
			}
		}
		if (seedDirective) {
			const firstUserIdx = sessionItems.findIndex((item) => item.kind === "user");
			if (firstUserIdx >= 0) {
				const firstUser = sessionItems[firstUserIdx]!;
				if (firstUser.kind === "user" && firstUser.text.startsWith("TASK SEED (JSON)")) {
					sessionItems[firstUserIdx] = { ...firstUser, text: boundText(seedDirective) };
				}
			} else if (sessionItems.length > 0) {
				sessionItems.unshift({ kind: "user", label: "task", text: boundText(seedDirective) });
			}
		}
		const outcomePath = join(artifactDirAbs, "outcome.json");
		const outcome = existsSync(outcomePath) ? readJsonFileSafe(outcomePath) : undefined;
		const outcomeInfo = outcome && isRecord(outcome.outcome) ? outcome.outcome : undefined;
		if (outcomeInfo) {
			const turns = asFiniteNumber(outcomeInfo.turns);
			const toolCalls = asFiniteNumber(outcomeInfo.toolCalls);
			const statusText = [
				asNonEmptyString(outcomeInfo.status),
				turns !== undefined ? `${turns} turns` : undefined,
				toolCalls !== undefined ? `${toolCalls} tool calls` : undefined,
				asNonEmptyString(outcome.error_code) ? `error: ${outcome.error_code}` : undefined,
			]
				.filter(Boolean)
				.join(" · ");
			if (statusText) {
				sessionItems.push({
					kind: "status",
					text: `outcome: ${statusText}`,
					severity: outcome.error_code ? "warning" : "success",
				});
			}
		}
		if (sessionItems.length > 0) {
			if (summary.error && !sessionItems.some((item) => item.kind === "error")) {
				sessionItems.push({ kind: "error", text: boundText(summary.error) });
			}
			return { summary, items: sessionItems, sourceLabel };
		}
	}

	const items: SubagentTimelineItem[] = [];
	if (summary.task && summary.task !== summary.command) items.push({ kind: "user", label: "task", text: boundText(summary.task) });
	if (summary.provider === "bg-shell" && summary.command) {
		items.push({ kind: "user", label: "command", text: boundText(summary.command) });
	}
	let hasOutputLog = false;
	if (summary.outputPath) {
		const outAbs = isAbsolute(summary.outputPath) ? summary.outputPath : resolve(baseCwd, summary.outputPath);
		if (existsSync(outAbs)) {
			try {
				const { text, truncated } = readBoundedUtf8(outAbs, maxLogBytes, true);
				if (truncated) items.push({ kind: "status", text: `output tail (last ${Math.round(maxLogBytes / 1024)} KiB)`, severity: "info" });
				if (text.trim()) {
					items.push({ kind: "log", text: boundText(text.trimEnd(), maxLogBytes) });
					hasOutputLog = true;
				}
			} catch {
				// Ignore log read errors.
			}
		}
	}
	if (
		summary.summary &&
		!(summary.provider === "bg-shell" && hasOutputLog) &&
		!items.some((item) => item.kind === "log" && item.text.includes(summary.summary!))
	) {
		items.push({
			kind: summary.provider === "bg-shell" ? "log" : "assistant",
			text: boundText(summary.summary),
		});
	}
	if (summary.error) items.push({ kind: "error", text: boundText(summary.error) });
	return { summary, items, sourceLabel: summary.outputPath ? "bg:output" : "memory" };
}
