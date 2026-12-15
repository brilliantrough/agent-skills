import { closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { displayWidth, sanitizeInlineText, sanitizeTerminalText, truncateDisplayWidth } from "../transcript-state.js";
import type {
	SubagentProvider,
	SubagentRunDetail,
	SubagentRunStatus,
	SubagentRunSummary,
	SubagentTimelineItem,
} from "./types.js";
import { isActiveSubagentStatus, isSubagentAuxTool, isSubagentTool } from "./types.js";

const MAX_JSONL_BYTES = 1024 * 1024;
const MAX_ITEM_TEXT_CHARS = 8000;
const MAX_ARGS_TEXT_CHARS = 1200;
const MAX_SEED_JSON_BYTES = 2 * 1024 * 1024;
const MAX_LOG_TAIL_BYTES = 128 * 1024;
const MAX_RECENT_BG_DIRS = 3;
const MAX_SESSION_BG_DIRS = 16;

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
	if (s === "failed" || s === "error" || s === "rejected" || s === "partial") return "failed";
	if (s === "cancelled" || s === "canceled" || s === "killed" || s === "stopped") return "cancelled";
	if (s === "interrupted" || s === "aborted" || s === "paused" || s === "detached") return "interrupted";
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

function deriveStartIso(
	startedAtRaw: unknown,
	referenceIso: string | undefined,
	durationMs: number | undefined,
	fallbackIso: string | undefined,
): string | undefined {
	const explicit = isoFromEpochOrString(startedAtRaw);
	if (explicit) return explicit;
	if (referenceIso && durationMs !== undefined && durationMs > 0) {
		const refMs = Date.parse(referenceIso);
		if (Number.isFinite(refMs) && refMs > durationMs) {
			return new Date(refMs - durationMs).toISOString();
		}
	}
	return fallbackIso;
}

function formatPiRecentTools(source: Record<string, unknown> | undefined): { trail: string[]; current?: string } {
	const trail: string[] = [];
	if (source && Array.isArray(source.recentTools)) {
		for (const item of source.recentTools) {
			const formatted =
				typeof item === "string"
					? asInline(item, 80)
					: isRecord(item) && typeof item.tool === "string"
						? asInline(`${item.tool} ${typeof item.args === "string" ? item.args : ""}`, 80)
						: undefined;
			if (formatted) trail.push(formatted);
		}
	}
	const curTool = source ? asNonEmptyString(source.currentTool) : undefined;
	const curArgs = source && typeof source.currentToolArgs === "string" ? source.currentToolArgs : "";
	const current = curTool ? asInline(`${curTool} ${curArgs}`, 80) : undefined;
	if (current && trail[trail.length - 1] !== current) trail.push(current);
	return { trail, current };
}

function piSubagentArgField(
	argsObj: Record<string, unknown> | undefined,
	stepIndex: number,
	key: "task" | "agent",
	fallbackKey?: "message",
): string | undefined {
	if (!argsObj) return undefined;
	const list = Array.isArray(argsObj.tasks) ? argsObj.tasks : Array.isArray(argsObj.chain) ? argsObj.chain : undefined;
	if (list && isRecord(list[stepIndex])) {
		const stepVal = asNonEmptyString(list[stepIndex]![key]);
		if (stepVal) return stepVal;
	}
	return asNonEmptyString(argsObj[key]) ?? (fallbackKey ? asNonEmptyString(argsObj[fallbackKey]) : undefined);
}

function resolvePiSubagentTask(
	rawTask: unknown,
	argsObj: Record<string, unknown> | undefined,
	stepIndex: number,
): string | undefined {
	const raw = asNonEmptyString(rawTask);
	if (raw && raw !== "[prompt redacted]") return raw;
	return piSubagentArgField(argsObj, stepIndex, "task", "message");
}

function formatPiSubagentTitle(
	sessionName: unknown,
	agent: string | undefined,
	taskPrompt: string | undefined,
): string {
	const explicit = asInline(sessionName, 72);
	if (explicit) return explicit;
	const snippet = asInline(taskPrompt, 48);
	if (agent && snippet) return asInline(`${agent}: ${snippet}`, 72) ?? agent;
	return asInline(agent, 72) ?? "subagent";
}

function resolvePiResultStatus(
	entry: Record<string, unknown>,
	isPartial: boolean | undefined,
	parentFailed: boolean,
	totalResults: number,
): SubagentRunStatus {
	const prog = isRecord(entry.progress) ? entry.progress : undefined;
	const progStatus = asNonEmptyString(prog?.status)?.toLowerCase();
	if (progStatus === "running" || (isPartial === true && progStatus !== "completed" && progStatus !== "failed")) {
		return "running";
	}
	if (entry.skipped === true) return "cancelled";
	if (entry.detached === true) return "running";
	if (asNonEmptyString(entry.stopReason) === "aborted") return "interrupted";
	const exitCode = asFiniteNumber(entry.exitCode);
	const hasOwnError = Boolean(asNonEmptyString(entry.error));
	const inheritParentFailure = parentFailed && (totalResults === 1 || (exitCode === undefined && !progStatus));
	if (inheritParentFailure || progStatus === "failed" || hasOwnError || (exitCode !== undefined && exitCode !== 0)) {
		return "failed";
	}
	return "completed";
}

function extractPiSubagentRuns(input: {
	toolCallId: string;
	toolName: string;
	args?: unknown;
	isPartial?: boolean;
	isError?: boolean;
	result?: unknown;
	timestamp?: string;
}, lookup?: (id: string) => SubagentRunSummary | undefined): ToolSubagentExtraction {
	const { toolCallId, toolName, args, isPartial, result, timestamp } = input;
	const resultObj = isRecord(result) ? result : undefined;
	const details = isRecord(resultObj?.details) ? resultObj.details : undefined;
	const argsObj = isRecord(args) ? args : undefined;
	const failed = Boolean(input.isError || resultObj?.isError);
	const lower = toolName.toLowerCase();

	if (lower === "bg_wait") {
		const completions = details && Array.isArray(details.completions) ? details.completions.filter(isRecord) : [];
		const out: SubagentRunSummary[] = [];
		for (const comp of completions) {
			const runId = asNonEmptyString(comp.runId);
			if (!runId) continue;
			const resultsArr = Array.isArray(comp.results) ? comp.results.filter(isRecord) : [];
			const single = resultsArr.length === 1 ? resultsArr[0] : undefined;
			const usage = single && isRecord(single.usage) ? single.usage : undefined;
			const artifactPaths = single && isRecord(single.artifactPaths) ? single.artifactPaths : undefined;
			const status = normalizeSubagentStatus(comp.state, comp.success === false ? "failed" : "completed");
			const agent = asNonEmptyString(comp.agent) ?? asNonEmptyString(single?.agent) ?? "subagent";
			let totalCost = 0;
			let hasCost = false;
			let totalTurns = 0;
			let hasTurns = false;
			for (const r of resultsArr) {
				if (isRecord(r.usage)) {
					const c = asFiniteNumber(r.usage.cost);
					if (c !== undefined) {
						totalCost += c;
						hasCost = true;
					}
					const t = asFiniteNumber(r.usage.turns);
					if (t !== undefined) {
						totalTurns += t;
						hasTurns = true;
					}
				}
			}
			const errText = resultsArr.map((r) => asNonEmptyString(r.error)).find(Boolean);
			out.push({
				id: runId,
				provider: "pi-subagents",
				title: formatPiSubagentTitle(undefined, agent, undefined),
				agent,
				status,
				...(asNonEmptyString(comp.mode) ? { mode: asNonEmptyString(comp.mode) } : {}),
				...(single && asNonEmptyString(single.model) ? { model: asNonEmptyString(single.model) } : {}),
				...(!isActiveSubagentStatus(status) && timestamp ? { endedAt: timestamp } : {}),
				...(timestamp ? { lastActivityAt: timestamp } : {}),
				...(hasTurns ? { turns: totalTurns } : {}),
				...(hasCost ? { cost: totalCost } : {}),
				...(asFiniteNumber(usage?.input) !== undefined ? { contextTokens: asFiniteNumber(usage?.input) } : {}),
				...(asNonEmptyString(single?.sessionFile) ? { sessionPath: asNonEmptyString(single?.sessionFile) } : {}),
				...(asNonEmptyString(artifactPaths?.outputPath)
					? { outputPath: asNonEmptyString(artifactPaths?.outputPath) }
					: {}),
				...(errText ? { error: errText } : {}),
				toolCallIds: [toolCallId],
			});
		}
		return out.length > 0 ? { primary: out[0], all: out } : { all: [] };
	}

	const detailsRunId = asNonEmptyString(details?.runId);
	const asyncDir = asNonEmptyString(details?.asyncDir);
	const mode = asNonEmptyString(details?.mode);
	const resultsList = details && Array.isArray(details.results) ? details.results.filter(isRecord) : [];
	// A reply without its original toolCall needs independent evidence of a launch.
	if (!argsObj && isPartial !== true && !resultsList.length && !asyncDir && !details?.asyncId) return { all: [] };
	if (isSubagentAuxTool(toolName, args)) {
		const id = detailsRunId ?? asNonEmptyString(argsObj?.id ?? argsObj?.runId);
		const run = id && lookup?.(id);
		if (!run || run.provider !== "pi-subagents") return { all: [] };
		if (failed || isPartial !== false || !isActiveSubagentStatus(run.status)) return { primary: run, all: [] };
		// pi-subagents 0.90 reports State in the run header, not details. Never parse a transcript body.
		const view = isRecord(argsObj?.options) ? argsObj.options.view : argsObj?.view;
		const header = argsObj?.action === "status" && !view && detailsRunId
			? /^Run: (\S+)\r?\n(?:Tool call: .*\r?\n)?(?:Mission: .*\r?\n)?State: (\w+)$/m.exec(extractToolContentText(result))
			: null;
		const state = details?.state ?? details?.status ?? (header?.[1] === detailsRunId ? header?.[2] : undefined);
		const status = normalizeSubagentStatus(state, run.status);
		if (status === run.status) return { primary: run, all: [] };
		const updated = { ...run, status, toolCallIds: [], lastActivityAt: timestamp, endedAt: isActiveSubagentStatus(status) ? undefined : timestamp };
		return { primary: updated, all: [updated] };
	}

	const isMultiStep =
		mode === "parallel" ||
		mode === "chain" ||
		mode === "workflow" ||
		resultsList.length > 1 ||
		Array.isArray(argsObj?.tasks) ||
		Array.isArray(argsObj?.chain) ||
		argsObj?.workflow !== undefined ||
		argsObj?.workflowScript !== undefined;

	if (resultsList.length > 0) {
		const out: SubagentRunSummary[] = [];
		const contentText = extractToolContentText(result);
		const rawIndices = resultsList.map((r) => asFiniteNumber(r.index));
		const hasUniqueIndices =
			rawIndices.every((v) => v !== undefined) && new Set(rawIndices).size === resultsList.length;
		for (const [idx, r] of resultsList.entries()) {
			const stepIndex = hasUniqueIndices ? rawIndices[idx]! : idx;
			const runId =
				asNonEmptyString(r.runId) ??
				(isMultiStep
					? detailsRunId
						? `${detailsRunId}:${stepIndex}`
						: `tool:${toolCallId}:${stepIndex}`
					: detailsRunId ?? `tool:${toolCallId}`);
			const status = resolvePiResultStatus(r, isPartial, failed, resultsList.length);
			const agent = asNonEmptyString(r.agent) ?? piSubagentArgField(argsObj, stepIndex, "agent") ?? "subagent";
			const taskPrompt = resolvePiSubagentTask(r.task, argsObj, stepIndex);
			const title = formatPiSubagentTitle(r.sessionName, agent, taskPrompt);
			const prog = isRecord(r.progress) ? r.progress : undefined;
			const progSum = isRecord(r.progressSummary) ? r.progressSummary : undefined;
			const usage = isRecord(r.usage) ? r.usage : undefined;
			const artifactPaths = isRecord(r.artifactPaths) ? r.artifactPaths : undefined;
			const durationMs =
				asFiniteNumber(progSum?.durationMs) ?? asFiniteNumber(prog?.durationMs) ?? asFiniteNumber(details?.durationMs);
			const endedAt = !isActiveSubagentStatus(status) ? timestamp : undefined;
			const startedAt = deriveStartIso(r.startedAt, endedAt ?? timestamp, durationMs, timestamp);
			const lastActivityAt = endedAt ?? timestamp ?? startedAt;
			const recent = formatPiRecentTools(prog);
			const exitCode = asFiniteNumber(r.exitCode);
			const lastActivity = isActiveSubagentStatus(status)
				? recent.current ?? (asFiniteNumber(prog?.turnCount) !== undefined ? `turn ${prog?.turnCount}` : undefined)
				: exitCode !== undefined && status !== "completed"
					? `exit ${exitCode}`
					: undefined;
			const sessionPath = asNonEmptyString(r.sessionFile);
			const outputPath =
				asNonEmptyString(artifactPaths?.outputPath) ??
				asNonEmptyString(r.outputFile) ??
				asNonEmptyString(r.savedOutputPath);
			const runArtifactDir = asNonEmptyString(r.asyncDir) ?? asyncDir;
			const model = asNonEmptyString(r.model) ?? asNonEmptyString(r.requestedModel);
			const effort = asNonEmptyString(r.thinking);
			const turns = asFiniteNumber(usage?.turns) ?? asFiniteNumber(prog?.turnCount);
			const cost = asFiniteNumber(usage?.cost);
			const contextTokens = asFiniteNumber(usage?.input) ?? asFiniteNumber(prog?.tokens);
			const summaryText =
				asNonEmptyString(r.finalOutput) ??
				(resultsList.length === 1 && !failed && !isActiveSubagentStatus(status) && contentText ? contentText : undefined);
			const errText =
				asNonEmptyString(r.error) ??
				(status === "failed" && resultsList.length === 1 ? contentText || "subagent failed" : undefined);
			out.push({
				id: runId,
				provider: "pi-subagents",
				title,
				agent,
				status,
				...(mode ? { mode } : {}),
				...(model ? { model } : {}),
				...(effort ? { effort } : {}),
				...(taskPrompt ? { task: taskPrompt } : {}),
				...(startedAt ? { createdAt: startedAt, startedAt } : {}),
				...(endedAt ? { endedAt } : {}),
				...(lastActivityAt ? { lastActivityAt } : {}),
				...(lastActivity ? { lastActivity } : {}),
				...(turns !== undefined ? { turns } : {}),
				...(cost !== undefined ? { cost } : {}),
				...(contextTokens !== undefined ? { contextTokens } : {}),
				...(errText ? { error: errText } : {}),
				...(summaryText ? { summary: summaryText } : {}),
				...(outputPath ? { outputPath } : {}),
				...(sessionPath ? { sessionPath } : {}),
				...(runArtifactDir ? { artifactDir: runArtifactDir } : {}),
				...(recent.trail.length > 0 ? { liveTrail: recent.trail } : {}),
				toolCallIds: [toolCallId],
			});
		}
		return { primary: out[0], all: out };
	}

	const asyncId = detailsRunId ?? asNonEmptyString(details?.asyncId);
	const isAsync = Boolean(asyncDir || asNonEmptyString(details?.asyncId) || argsObj?.async === true);
	const firstAgent =
		piSubagentArgField(argsObj, 0, "agent") ??
		(Array.isArray(argsObj?.tasks) ? "parallel" : Array.isArray(argsObj?.chain) ? "chain" : "subagent");
	const firstTask = piSubagentArgField(argsObj, 0, "task", "message");
	const title = formatPiSubagentTitle(details?.sessionName, firstAgent, asNonEmptyString(argsObj?.label) ?? firstTask);
	const inferredMode =
		mode ??
		(argsObj?.async === true
			? "async"
			: Array.isArray(argsObj?.tasks)
				? "parallel"
				: Array.isArray(argsObj?.chain)
					? "chain"
					: "single");
	const status: SubagentRunStatus = failed
		? "failed"
		: isAsync
			? normalizeSubagentStatus(details?.state ?? details?.status, "running")
			: isPartial === false
				? "completed"
				: "running";
	const contentText = extractToolContentText(result);
	const run: SubagentRunSummary = {
		id: isAsync || !isMultiStep || isPartial === false ? asyncId ?? `tool:${toolCallId}` : `tool:${toolCallId}`,
		provider: "pi-subagents",
		title,
		agent: firstAgent,
		status,
		mode: inferredMode,
		...(firstTask ? { task: firstTask } : {}),
		...(timestamp ? { createdAt: timestamp, startedAt: timestamp, lastActivityAt: timestamp } : {}),
		...(!isActiveSubagentStatus(status) && timestamp ? { endedAt: timestamp } : {}),
		...(asyncDir ? { artifactDir: asyncDir } : {}),
		...(failed
			? { error: contentText || "subagent failed" }
			: !isAsync && isPartial === false && contentText
				? { summary: contentText }
				: {}),
		toolCallIds: [toolCallId],
	};
	const children = isRecord(details?.workflowChildren) ? details.workflowChildren.children : undefined;
	return { primary: run, all: [run, ...workflowChildren(run, children)] };
}

export function extractSubagentNotifyRuns(details: unknown, timestamp?: string): SubagentRunSummary[] {
	if (!isRecord(details) || !Array.isArray(details.runs)) return [];
	const out: SubagentRunSummary[] = [];
	for (const entry of details.runs) {
		if (!isRecord(entry)) continue;
		const runId = asNonEmptyString(entry.runId) ?? asNonEmptyString(entry.workflowRunId);
		if (!runId) continue;
		const agent = asNonEmptyString(entry.agent) ?? "subagent";
		const status = normalizeSubagentStatus(entry.status, "completed");
		const durationMs = asFiniteNumber(entry.durationMs);
		const endedAt = !isActiveSubagentStatus(status) ? timestamp : undefined;
		const startedAt = deriveStartIso(undefined, endedAt ?? timestamp, durationMs, undefined);
		const sessionPath =
			entry.sessionLabel === "Session file" ? asNonEmptyString(entry.sessionValue) : undefined;
		const asyncDir = asNonEmptyString(entry.asyncDir);
		const childOutputs = Array.isArray(entry.childOutputs) ? entry.childOutputs.filter(isRecord) : [];
		const singleOutput = childOutputs.length === 1 ? childOutputs[0] : undefined;
		const outputPath =
			asNonEmptyString(singleOutput?.savedOutputPath) ?? asNonEmptyString(singleOutput?.outputArtifactPath);
		const errText = childOutputs.map((child) => asNonEmptyString(child.error)).find(Boolean);
		const summaryText = asNonEmptyString(entry.resultPreview);
		out.push({
			id: runId,
			provider: "pi-subagents",
			title: formatPiSubagentTitle(undefined, agent, undefined),
			agent,
			status,
			...(startedAt ? { createdAt: startedAt, startedAt } : {}),
			...(endedAt ? { endedAt } : {}),
			...(timestamp ? { lastActivityAt: timestamp } : {}),
			...(summaryText ? { summary: summaryText } : {}),
			...(errText ? { error: errText } : {}),
			...(sessionPath ? { sessionPath } : {}),
			...(outputPath ? { outputPath } : {}),
			...(asyncDir ? { artifactDir: asyncDir } : {}),
			toolCallIds: [],
		});
	}
	return out;
}

export function extractSubagentFromTool(input: {
	toolCallId: string;
	toolName: string;
	args?: unknown;
	isPartial?: boolean;
	isError?: boolean;
	result?: unknown;
	timestamp?: string;
}, lookup?: (id: string) => SubagentRunSummary | undefined): ToolSubagentExtraction {
	const { toolCallId, toolName, args, isPartial, isError, result, timestamp } = input;
	if (!isSubagentTool(toolName, args)) return { all: [] };
	const lower = toolName.toLowerCase();
	if (lower === "subagent" || lower === "bg_wait") return extractPiSubagentRuns(input, lookup);
	const resultObj = isRecord(result) ? result : undefined;
	const details = isRecord(resultObj?.details) ? resultObj.details : undefined;
	const argsObj = isRecord(args) ? args : undefined;
	const failed = Boolean(isError || resultObj?.isError);
	const all: SubagentRunSummary[] = [];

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
				? `${route?.provider}/${route?.model}`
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

export function extractSessionSubagents(entries: readonly unknown[]): SubagentRunSummary[] {
	const callById = new Map<string, { toolName: string; args?: unknown; timestamp?: string }>();
	const ignoredCallIds = new Set<string>();
	const out: SubagentRunSummary[] = [];

	for (const rawEntry of entries) {
		if (!isRecord(rawEntry)) continue;
		const entryTs = asNonEmptyString(rawEntry.timestamp);
		if (rawEntry.type === "custom_message" && rawEntry.customType === "subagent-notify") {
			out.push(...extractSubagentNotifyRuns(rawEntry.details, entryTs));
			continue;
		}
		if (rawEntry.type !== "message" || !isRecord(rawEntry.message)) continue;
		const msg = rawEntry.message;
		if (msg.role === "custom" && msg.customType === "subagent-notify") {
			out.push(...extractSubagentNotifyRuns(msg.details, entryTs ?? isoFromEpochOrString(msg.timestamp)));
			continue;
		}
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const part of msg.content) {
				if (!isRecord(part) || part.type !== "toolCall") continue;
				const id = asNonEmptyString(part.id);
				const name = asNonEmptyString(part.name);
				if (!id || !name) continue;
				if (!isSubagentTool(name, part.arguments)) {
					if (name.toLowerCase() === "subagent") ignoredCallIds.add(id);
					continue;
				}
				callById.set(id, { toolName: name, args: part.arguments, timestamp: entryTs });
			}
			continue;
		}
		if (msg.role === "toolResult") {
			const toolCallId = asNonEmptyString(msg.toolCallId);
			if (toolCallId && ignoredCallIds.has(toolCallId)) {
				ignoredCallIds.delete(toolCallId);
				continue;
			}
			const meta = toolCallId ? callById.get(toolCallId) : undefined;
			const toolName = asNonEmptyString(msg.toolName) ?? meta?.toolName;
			if (!toolCallId || !toolName || !isSubagentTool(toolName, meta?.args)) continue;
			const extracted = extractSubagentFromTool({
				toolCallId,
				toolName,
				args: meta?.args,
				isPartial: false,
				isError: Boolean(msg.isError),
				result: msg,
				timestamp: entryTs ?? meta?.timestamp,
			}, (id) => out.findLast((run) => run.id === id));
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
				asNonEmptyString(outcome?.error_code) ? `error: ${outcome?.error_code}` : undefined,
			]
				.filter(Boolean)
				.join(" · ");
			if (statusText) {
				sessionItems.push({
					kind: "status",
					text: `outcome: ${statusText}`,
					severity: outcome?.error_code ? "warning" : "success",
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

function workflowChildren(parent: SubagentRunSummary, steps: unknown, dir?: string): SubagentRunSummary[] {
	if (!Array.isArray(steps)) return [];
	const children: SubagentRunSummary[] = [];
	for (const step of steps) {
		if (!isRecord(step)) continue;
		const id = asNonEmptyString(step.runId);
		if (!id || id === parent.id || (step.parentWorkflowRunId && step.parentWorkflowRunId !== parent.id)) continue;
		const agent = asNonEmptyString(step.agent) ?? "subagent";
		const run: SubagentRunSummary = {
			id,
			parentWorkflowRunId: parent.id,
			provider: "pi-subagents",
			agent,
			toolCallIds: [],
			title: formatPiSubagentTitle(step.sessionName, agent, asNonEmptyString(step.label ?? step.description)),
			status: normalizeSubagentStatus(step.status ?? step.state, parent.status),
		};
		// Detached children can outlive the workflow. Only follow a matching sibling, never a path in a report.
		const child = dir && step.async === true ? readWorkflowChild(dir, parent.id, id, step.workflowKey) : undefined;
		const projected = parsePiStatusSummary(run, {
			steps: [step], startedAt: step.startedAt, endedAt: step.endedAt, lastUpdate: step.lastActivityAt,
		});
		children.push(child ? parsePiStatusSummary(projected, child) : projected);
	}
	return children;
}

function readWorkflowChild(dir: string, parentId: string, id: string, key: unknown) {
	if (!/^[\w-]+$/.test(id)) return;
	const childDir = join(dirname(dir), id);
	const path = join(childDir, "status.json");
	try {
		if (!lstatSync(childDir).isDirectory() || !lstatSync(path).isFile()) return;
	} catch {
		return;
	}
	const child = readJsonFileSafe(path);
	if (child?.runId !== id || child.parentWorkflowRunId !== parentId || (key && child.workflowKey !== key)) return;
	return child;
}

function parsePiStatusSummary(run: SubagentRunSummary, statusJson: Record<string, unknown>): SubagentRunSummary {
	const steps = statusJson.mode !== "workflow" && Array.isArray(statusJson.steps) ? statusJson.steps.filter(isRecord) : [];
	const firstStep = steps[0];
	const activeStep = steps.find((step) => step.status === "running") ?? firstStep;
	const status = normalizeSubagentStatus(statusJson.state, run.status);
	const agent = asNonEmptyString(firstStep?.agent) ?? run.agent;
	const title = asInline(firstStep?.sessionName, 72) ?? run.title;
	const startedAt = isoFromEpochOrString(statusJson.startedAt) ?? run.startedAt;
	const endedAt = !isActiveSubagentStatus(status)
		? isoFromEpochOrString(statusJson.endedAt) ?? isoFromEpochOrString(statusJson.lastUpdate) ?? run.endedAt
		: undefined;
	const lastActivityAt =
		isoFromEpochOrString(statusJson.lastUpdate) ?? endedAt ?? startedAt ?? run.lastActivityAt;
	const recent = formatPiRecentTools(activeStep);
	const lastActivity = isActiveSubagentStatus(status)
		? recent.current ?? (asFiniteNumber(activeStep?.turnCount) !== undefined ? `turn ${activeStep?.turnCount}` : undefined)
		: undefined;
	let totalTurns = 0;
	let hasTurns = false;
	for (const step of steps) {
		const t = asFiniteNumber(step.turnCount);
		if (t !== undefined) {
			totalTurns += t;
			hasTurns = true;
		}
	}
	const singleStep = steps.length === 1 ? firstStep : undefined;
	const sessionPath = asNonEmptyString(singleStep?.sessionFile ?? statusJson.sessionFile) ?? run.sessionPath;
	const outputPath = asNonEmptyString(singleStep?.outputFile) ?? run.outputPath;
	const model = asNonEmptyString(activeStep?.model) ?? asNonEmptyString(activeStep?.requestedModel) ?? run.model;
	const effort = asNonEmptyString(activeStep?.thinking) ?? run.effort;
	const errText = steps.map((step) => asNonEmptyString(step.error)).find(Boolean) ?? asNonEmptyString(statusJson.error) ?? run.error;
	return {
		...run,
		id: asNonEmptyString(statusJson.runId) ?? run.id,
		provider: "pi-subagents",
		title,
		agent,
		status,
		...(asNonEmptyString(statusJson.mode) ? { mode: asNonEmptyString(statusJson.mode) } : {}),
		...(model ? { model } : {}),
		...(effort ? { effort } : {}),
		...(startedAt ? { startedAt } : {}),
		...(endedAt ? { endedAt } : {}),
		...(lastActivityAt ? { lastActivityAt } : {}),
		...(lastActivity ? { lastActivity } : {}),
		...(hasTurns ? { turns: totalTurns } : {}),
		...(errText ? { error: errText } : {}),
		...(sessionPath ? { sessionPath } : {}),
		...(outputPath ? { outputPath } : {}),
		...(recent.trail.length > 0 ? { liveTrail: recent.trail } : {}),
	};
}

function resolvePiArtifactDir(artifactDir: string | undefined, baseCwd: string): string | undefined {
	if (!artifactDir) return undefined;
	return isAbsolute(artifactDir) ? artifactDir : resolve(baseCwd, artifactDir);
}

export function readPiSubagentDiskSummaries(knownRuns: readonly SubagentRunSummary[], cwd: string): SubagentRunSummary[] {
	const out: SubagentRunSummary[] = [];
	const seenDirs = new Set<string>();
	for (const run of knownRuns) {
		if (run.provider !== "pi-subagents") continue;
		const dirAbs = resolvePiArtifactDir(run.artifactDir, run.cwd ?? cwd);
		if (!dirAbs || seenDirs.has(dirAbs)) continue;
		seenDirs.add(dirAbs);
		const statusJson = readJsonFileSafe(join(dirAbs, "status.json"));
		if (!statusJson) continue;
		const summary = parsePiStatusSummary(run, statusJson);
		out.push(summary);
		if (statusJson.mode === "workflow") out.push(...workflowChildren(summary, statusJson.steps, dirAbs));
	}
	return out;
}

export function readPiSubagentDetail(options: {
	run: SubagentRunSummary;
	cwd: string;
	maxLogBytes?: number;
}): SubagentRunDetail {
	const baseCwd = options.run.cwd ?? options.cwd;
	const resolvePath = (p: string): string => (isAbsolute(p) ? p : resolve(baseCwd, p));
	const dirAbs = resolvePiArtifactDir(options.run.artifactDir, baseCwd);
	const statusJson = dirAbs ? readJsonFileSafe(join(dirAbs, "status.json")) : undefined;
	const summary = statusJson ? parsePiStatusSummary(options.run, statusJson) : options.run;
	const maxLogBytes = options.maxLogBytes ?? MAX_LOG_TAIL_BYTES;

	if (summary.sessionPath) {
		const sessionAbs = resolvePath(summary.sessionPath);
		if (existsSync(sessionAbs)) {
			try {
				const raw = readBoundedUtf8(sessionAbs, MAX_JSONL_BYTES, false).text;
				const items = parsePiSessionJsonl(raw);
				if (items.length > 0) {
					if (summary.task && !items.some((item) => item.kind === "user")) {
						items.unshift({ kind: "user", label: "task", text: boundText(summary.task) });
					}
					if (summary.error && !items.some((item) => item.kind === "error")) {
						items.push({ kind: "error", text: boundText(summary.error) });
					}
					return { summary, items, sourceLabel: `subagent:${basename(sessionAbs)}` };
				}
			} catch {
				// Fall back below.
			}
		}
	}

	const items: SubagentTimelineItem[] = [];
	let sourceLabel = "memory";
	if (summary.task) items.push({ kind: "user", label: "task", text: boundText(summary.task) });
	if (summary.outputPath) {
		const outAbs = resolvePath(summary.outputPath);
		if (existsSync(outAbs)) {
			try {
				const { text, truncated } = readBoundedUtf8(outAbs, maxLogBytes, true);
				if (truncated) items.push({ kind: "status", text: `output tail (last ${Math.round(maxLogBytes / 1024)} KiB)`, severity: "info" });
				if (text.trim()) {
					items.push({ kind: "assistant", text: boundText(text.trimEnd(), maxLogBytes) });
					sourceLabel = "subagent:output";
				}
			} catch {
				// Ignore unreadable output file.
			}
		}
	}
	if (sourceLabel === "memory" && statusJson && Array.isArray(statusJson.steps)) {
		const steps = statusJson.steps.filter(isRecord);
		if (steps.length > 1) {
			for (const [idx, step] of steps.entries()) {
				const stepAgent = asNonEmptyString(step.agent) ?? `step ${idx + 1}`;
				const stepStatus = asNonEmptyString(step.status) ?? "pending";
				const stepFile = asNonEmptyString(step.outputFile);
				let stepOutput = "";
				if (stepFile && existsSync(resolvePath(stepFile))) {
					try {
						stepOutput = readBoundedUtf8(resolvePath(stepFile), maxLogBytes, true).text.trim();
					} catch {
						// Ignore unreadable step output.
					}
				}
				items.push({
					kind: "tool",
					name: stepAgent,
					...(asNonEmptyString(step.sessionName) ? { argsSummary: asInline(step.sessionName, 72) } : {}),
					status: stepStatus === "failed" ? "failed" : stepStatus === "running" || stepStatus === "pending" ? "running" : "completed",
					...(stepOutput ? { output: boundText(stepOutput, maxLogBytes) } : {}),
				});
			}
			sourceLabel = "subagent:status";
		}
	}
	if (sourceLabel === "memory" && summary.summary) {
		items.push({ kind: "assistant", text: boundText(summary.summary) });
	}
	if (isActiveSubagentStatus(summary.status) && summary.liveTrail && summary.liveTrail.length > 0 && items.length <= 1) {
		for (const step of summary.liveTrail) {
			items.push({ kind: "status", text: step, severity: "info" });
		}
	}
	if (summary.error && !items.some((item) => item.kind === "error")) {
		items.push({ kind: "error", text: boundText(summary.error) });
	}
	return { summary, items, sourceLabel };
}
