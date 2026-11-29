import { sanitizeInlineText, truncateDisplayWidth } from "../transcript-state.js";
import {
	extractSessionSubagents,
	extractSubagentFromCustomMessage,
	extractSubagentFromTool,
	readBgTaskDetail,
	readBgTaskSummaries,
	readJ0k3rSessionSummaries,
	readJ0k3rTaskDetail,
} from "./sources.js";
import type {
	SubagentRunDetail,
	SubagentRunSummary,
	SubagentTimelineItem,
} from "./types.js";
import { isActiveSubagentStatus, isBackgroundShellProvider } from "./types.js";

const GENERIC_FALLBACK_TITLES = new Set([
	"bg",
	"delegate",
	"fusion",
	"subagent",
	"bg_run",
	"bg_delegate",
	"bg_run_pi_attested",
]);

export interface SubagentStoreOptions {
	cwd?: string;
	sessionId?: string;
	sessionStartedAtMs?: number;
	j0k3rDbPath?: string;
	env?: Record<string, string | undefined>;
	scanRecentBgDirs?: boolean;
}

function timestampMs(value: string | undefined): number {
	if (!value) return 0;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

function activityMs(run: SubagentRunSummary): number {
	return Math.max(
		timestampMs(run.lastActivityAt),
		timestampMs(run.endedAt),
		timestampMs(run.startedAt),
		timestampMs(run.createdAt),
	);
}

function mergeTextPreferRich(prev: string | undefined, next: string | undefined): string | undefined {
	if (!prev) return next;
	if (!next) return prev;
	return next.length >= prev.length ? next : prev;
}

function mergeSummary(existing: SubagentRunSummary, incoming: SubagentRunSummary): SubagentRunSummary {
	const existingActive = isActiveSubagentStatus(existing.status);
	const incomingActive = isActiveSubagentStatus(incoming.status);
	const existingTerminal = !existingActive;
	const incomingTerminal = !incomingActive;
	const existingStartMs = timestampMs(existing.startedAt ?? existing.createdAt);
	const incomingStartMs = timestampMs(incoming.startedAt ?? incoming.createdAt);
	const incomingIsNewerAttempt =
		existingTerminal &&
		incomingActive &&
		incomingStartMs > timestampMs(existing.endedAt ?? existing.lastActivityAt);
	const keepExistingStatus = existingTerminal && incomingActive && !incomingIsNewerAttempt;

	const existingActivity = activityMs(existing);
	const incomingActivity = activityMs(incoming);
	const incomingEndMs = timestampMs(incoming.endedAt);
	const incomingHasExplicitCompletion =
		incomingEndMs > 0 || timestampMs(incoming.lastActivityAt) > incomingStartMs;
	const incomingFromEarlierAttempt = incomingStartMs > 0 && existingStartMs > 0 && incomingStartMs < existingStartMs;
	const preferIncomingTerminal =
		existingActive &&
		incomingTerminal &&
		!incomingFromEarlierAttempt &&
		(!incomingHasExplicitCompletion || existingStartMs === 0 || (incomingEndMs > 0 && incomingEndMs >= existingStartMs));
	const incomingIsNewer = !keepExistingStatus && (preferIncomingTerminal || incomingActivity >= existingActivity);
	const newer = incomingIsNewer ? incoming : existing;
	const older = incomingIsNewer ? existing : incoming;

	const finalStatus = keepExistingStatus ? existing.status : newer.status;
	const finalActive = isActiveSubagentStatus(finalStatus);
	const startedAt = incomingIsNewerAttempt
		? (incoming.startedAt ?? existing.startedAt)
		: (existing.startedAt ?? incoming.startedAt);
	const startBoundaryMs = timestampMs(startedAt);
	const olderEndedBeforeStart =
		timestampMs(older.endedAt) > 0 && startBoundaryMs > 0 && timestampMs(older.endedAt) < startBoundaryMs;
	const olderFromEarlierAttempt =
		olderEndedBeforeStart ||
		(activityMs(older) > 0 && startBoundaryMs > 0 && activityMs(older) < startBoundaryMs);
	const endedAt = finalActive
		? undefined
		: keepExistingStatus
			? existing.endedAt
			: (newer.endedAt ?? (olderEndedBeforeStart ? undefined : older.endedAt));
	const lastActivityAt =
		!incomingIsNewerAttempt && timestampMs(existing.lastActivityAt) > timestampMs(incoming.lastActivityAt)
			? existing.lastActivityAt
			: (newer.lastActivityAt ?? older.lastActivityAt);
	const turns = newer.turns ?? older.turns;
	const cost = newer.cost ?? older.cost;
	const contextTokens = newer.contextTokens ?? older.contextTokens;
	const error = finalActive
		? newer.error
		: keepExistingStatus
			? existing.error
			: finalStatus === "failed" || finalStatus === "interrupted"
				? (newer.error ?? (olderFromEarlierAttempt ? undefined : older.error))
				: newer.error;
	const summary =
		incomingActivity > 0 && existingStartMs > 0 && incomingActivity < existingStartMs
			? existing.summary
			: mergeTextPreferRich(incomingIsNewerAttempt ? undefined : existing.summary, incoming.summary);

	const toolCallIds = [...new Set([...existing.toolCallIds, ...incoming.toolCallIds])];
	const liveTrail =
		incoming.liveTrail && incoming.liveTrail.length >= (existing.liveTrail?.length ?? 0)
			? incoming.liveTrail
			: existing.liveTrail;

	const incomingProvisionalToReal = incoming.id.startsWith("tool:") && !existing.id.startsWith("tool:");
	const primarySource = incomingProvisionalToReal ? existing : incoming;
	const secondarySource = incomingProvisionalToReal ? incoming : existing;
	const mergedProvider =
		primarySource.provider !== "bg-shell"
			? primarySource.provider
			: secondarySource.provider !== "bg-shell"
				? secondarySource.provider
				: primarySource.provider;
	const mergedAgent =
		primarySource.agent && primarySource.agent !== "bg_run" && primarySource.agent !== "subagent"
			? primarySource.agent
			: secondarySource.agent && secondarySource.agent !== "bg_run" && secondarySource.agent !== "subagent"
				? secondarySource.agent
				: primarySource.agent;
	const mergedCommand =
		(newer.command?.trim() ? newer.command : undefined) ?? (older.command?.trim() ? older.command : undefined);
	const cmdTitleSet = new Set<string>();
	for (const cmd of [existing.command, incoming.command, mergedCommand]) {
		if (!cmd?.trim()) continue;
		const flat = sanitizeInlineText(cmd);
		if (!flat) continue;
		cmdTitleSet.add(flat);
		cmdTitleSet.add(truncateDisplayWidth(flat, 48, "…"));
		cmdTitleSet.add(truncateDisplayWidth(flat, 52, "…"));
	}
	const titleRank = (run: SubagentRunSummary): number => {
		const t = run.title ? sanitizeInlineText(run.title) : "";
		if (!t) return 0;
		const lower = t.toLowerCase();
		if (t === run.id || t === sanitizeInlineText(run.id)) return 1;
		if (GENERIC_FALLBACK_TITLES.has(lower) || lower.startsWith("fusion_")) return 2;
		if (run.agent && t === sanitizeInlineText(run.agent)) return 3;
		if (cmdTitleSet.has(t)) return 4;
		return 5;
	};
	const mergedTitle =
		titleRank(primarySource) >= titleRank(secondarySource)
			? primarySource.title || secondarySource.title
			: secondarySource.title;
	const isCmdFallback = (run: SubagentRunSummary): boolean =>
		Boolean(run.task && (run.task === run.command || (mergedCommand && run.task === mergedCommand)));
	const mergedTask =
		isCmdFallback(existing) && incoming.task && !isCmdFallback(incoming)
			? incoming.task
			: isCmdFallback(incoming) && existing.task && !isCmdFallback(existing)
				? existing.task
				: mergeTextPreferRich(existing.task, incoming.task);
	return {
		id: incomingProvisionalToReal ? existing.id : incoming.id,
		provider: mergedProvider,
		title: mergedTitle,
		agent: mergedAgent,
		status: finalStatus,
		...(newer.mode ?? older.mode ? { mode: newer.mode ?? older.mode } : {}),
		...(newer.model ?? older.model ? { model: newer.model ?? older.model } : {}),
		...(newer.effort ?? older.effort ? { effort: newer.effort ?? older.effort } : {}),
		...(mergedTask ? { task: mergedTask } : {}),
		...(mergedCommand ? { command: mergedCommand } : {}),
		...(existing.createdAt ?? incoming.createdAt ? { createdAt: existing.createdAt ?? incoming.createdAt } : {}),
		...(startedAt ? { startedAt } : {}),
		...(endedAt ? { endedAt } : {}),
		...(lastActivityAt ? { lastActivityAt } : {}),
		...(newer.lastActivity ?? older.lastActivity ? { lastActivity: newer.lastActivity ?? older.lastActivity } : {}),
		...(turns !== undefined ? { turns } : {}),
		...(cost !== undefined ? { cost } : {}),
		...(contextTokens !== undefined ? { contextTokens } : {}),
		...(error ? { error } : {}),
		...(summary ? { summary } : {}),
		...(newer.outputPath ?? older.outputPath ? { outputPath: newer.outputPath ?? older.outputPath } : {}),
		...(newer.metadataPath ?? older.metadataPath ? { metadataPath: newer.metadataPath ?? older.metadataPath } : {}),
		...(newer.sessionPath ?? older.sessionPath ? { sessionPath: newer.sessionPath ?? older.sessionPath } : {}),
		...(newer.artifactDir ?? older.artifactDir ? { artifactDir: newer.artifactDir ?? older.artifactDir } : {}),
		...(newer.cwd ?? older.cwd ? { cwd: newer.cwd ?? older.cwd } : {}),
		...(newer.sessionId ?? older.sessionId ? { sessionId: newer.sessionId ?? older.sessionId } : {}),
		toolCallIds,
		...(liveTrail ? { liveTrail } : {}),
	};
}

function buildFallbackDetail(run: SubagentRunSummary): SubagentRunDetail {
	const items: SubagentTimelineItem[] = [];
	if (run.task) items.push({ kind: "user", label: "task", text: run.task });
	if (run.liveTrail) {
		for (const step of run.liveTrail) items.push({ kind: "status", text: step, severity: "info" });
	}
	if (run.summary) items.push({ kind: "assistant", text: run.summary });
	if (run.error) items.push({ kind: "error", text: run.error });
	return { summary: run, items, sourceLabel: "memory" };
}

export class SubagentStore {
	private cwd: string;
	private sessionId: string | undefined;
	private sessionStartedAtMs: number;
	private j0k3rDbPath: string | undefined;
	private env: Record<string, string | undefined>;
	private scanRecentBgDirs: boolean;
	private runsById = new Map<string, SubagentRunSummary>();
	private taskIdByToolCallId = new Map<string, string>();
	private listeners = new Set<() => void>();
	private lastFingerprint = "";

	constructor(options: SubagentStoreOptions = {}) {
		this.cwd = options.cwd ?? process.cwd();
		this.sessionId = options.sessionId;
		this.sessionStartedAtMs = options.sessionStartedAtMs ?? Date.now();
		this.j0k3rDbPath = options.j0k3rDbPath;
		this.env = options.env ?? process.env;
		this.scanRecentBgDirs = options.scanRecentBgDirs ?? true;
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	setSessionContext(context: { cwd?: string; sessionId?: string; sessionStartedAtMs?: number; clear?: boolean }): void {
		if (context.clear) {
			this.runsById.clear();
			this.taskIdByToolCallId.clear();
		}
		if (context.cwd !== undefined) this.cwd = context.cwd;
		if (context.sessionId !== undefined) this.sessionId = context.sessionId;
		if (context.sessionStartedAtMs !== undefined) this.sessionStartedAtMs = context.sessionStartedAtMs;
		this.emitIfChanged();
	}

	clear(): void {
		if (this.runsById.size === 0 && this.taskIdByToolCallId.size === 0) return;
		this.runsById.clear();
		this.taskIdByToolCallId.clear();
		this.emitIfChanged();
	}

	private upsertMany(incomingList: readonly SubagentRunSummary[]): boolean {
		let touched = false;
		for (const incoming of incomingList) {
			let targetId = incoming.id;
			let merged = incoming;
			if (incoming.id.startsWith("tool:")) {
				for (const callId of incoming.toolCallIds) {
					const mappedId = this.taskIdByToolCallId.get(callId);
					if (mappedId && !mappedId.startsWith("tool:") && this.runsById.has(mappedId)) {
						targetId = mappedId;
						break;
					}
				}
			} else {
				// Promote any provisional `tool:<toolCallId>` placeholder cleanly to the real task ID.
				for (const callId of incoming.toolCallIds) {
					const mappedId = this.taskIdByToolCallId.get(callId);
					const provisionalId = `tool:${callId}`;
					const provisional =
						(mappedId && mappedId !== incoming.id ? this.runsById.get(mappedId) : undefined) ??
						(provisionalId !== incoming.id ? this.runsById.get(provisionalId) : undefined);
					if (provisional && provisional.id.startsWith("tool:")) {
						this.runsById.delete(provisional.id);
						merged = mergeSummary(provisional, merged);
					}
				}
			}

			const existing = this.runsById.get(targetId);
			const finalRun = existing ? mergeSummary(existing, merged) : merged;
			this.runsById.set(finalRun.id, finalRun);
			for (const callId of finalRun.toolCallIds) {
				this.taskIdByToolCallId.set(callId, finalRun.id);
			}
			touched = true;
		}
		return touched;
	}

	ingestToolEvent(input: {
		toolCallId: string;
		toolName: string;
		args?: unknown;
		isPartial?: boolean;
		isError?: boolean;
		result?: unknown;
		timestamp?: string;
		silent?: boolean;
	}): SubagentRunSummary | undefined {
		const extracted = extractSubagentFromTool(input);
		if (extracted.all.length === 0) return undefined;
		this.upsertMany(extracted.all);
		if (!input.silent) this.emitIfChanged();
		return this.resolveByToolCallId(input.toolCallId) ?? (extracted.primary ? this.runsById.get(extracted.primary.id) : undefined);
	}

	ingestCustomMessage(customType: unknown, details: unknown, content?: unknown, timestamp?: string): SubagentRunSummary | undefined {
		const extracted = extractSubagentFromCustomMessage(customType, details, content, timestamp);
		if (!extracted) return undefined;
		this.upsertMany([extracted]);
		this.emitIfChanged();
		return this.runsById.get(extracted.id);
	}

	restoreFromEntries(entries: readonly unknown[]): void {
		const extracted = extractSessionSubagents(entries);
		if (extracted.length > 0) this.upsertMany(extracted);
		this.refreshFromDisk();
		this.emitIfChanged();
	}

	refreshFromDisk(): boolean {
		const knownTaskIds = [...this.runsById.keys()].filter((id) => !id.startsWith("tool:"));
		const j0k3rRuns = readJ0k3rSessionSummaries({
			cwd: this.cwd,
			...(this.sessionId ? { sessionId: this.sessionId } : {}),
			knownTaskIds,
			...(this.j0k3rDbPath ? { dbPath: this.j0k3rDbPath } : {}),
			env: this.env,
		});
		const bgRuns = readBgTaskSummaries({
			cwd: this.cwd,
			knownRuns: [...this.runsById.values()],
			sessionStartedAtMs: this.sessionStartedAtMs,
			...(this.sessionId ? { sessionId: this.sessionId } : {}),
			scanRecentDirs: this.scanRecentBgDirs,
		});
		if (j0k3rRuns.length > 0) this.upsertMany(j0k3rRuns);
		if (bgRuns.length > 0) this.upsertMany(bgRuns);
		return this.emitIfChanged();
	}

	listRuns(): SubagentRunSummary[] {
		const all = [...this.runsById.values()];
		all.sort((a, b) => {
			const aActive = isActiveSubagentStatus(a.status) ? 1 : 0;
			const bActive = isActiveSubagentStatus(b.status) ? 1 : 0;
			if (aActive !== bActive) return bActive - aActive;
			const aAgent = isBackgroundShellProvider(a.provider) ? 0 : 1;
			const bAgent = isBackgroundShellProvider(b.provider) ? 0 : 1;
			if (aAgent !== bAgent) return bAgent - aAgent;
			const diff = activityMs(b) - activityMs(a);
			if (diff !== 0) return diff;
			return b.id.localeCompare(a.id);
		});
		return all;
	}

	hasActiveRuns(): boolean {
		for (const run of this.runsById.values()) {
			if (isActiveSubagentStatus(run.status)) return true;
		}
		return false;
	}

	getRun(taskId: string): SubagentRunSummary | undefined {
		return this.runsById.get(taskId);
	}

	resolveByToolCallId(toolCallId: string): SubagentRunSummary | undefined {
		const mapped = this.taskIdByToolCallId.get(toolCallId);
		if (mapped) {
			const hit = this.runsById.get(mapped);
			if (hit) return hit;
		}
		return this.runsById.get(`tool:${toolCallId}`);
	}

	resolveTarget(target: { taskId?: string; toolCallId?: string }): SubagentRunSummary | undefined {
		if (target.taskId) {
			const direct = this.runsById.get(target.taskId);
			if (direct) return direct;
		}
		if (target.toolCallId) {
			const byCall = this.resolveByToolCallId(target.toolCallId);
			if (byCall) return byCall;
		}
		return this.listRuns()[0];
	}

	loadDetail(taskId: string): SubagentRunDetail | undefined {
		const existing = this.runsById.get(taskId);
		if (!existing) {
			if (!taskId.startsWith("tool:")) {
				const fromDb = readJ0k3rTaskDetail({
					taskId,
					cwd: this.cwd,
					...(this.j0k3rDbPath ? { dbPath: this.j0k3rDbPath } : {}),
					env: this.env,
				});
				if (fromDb) {
					this.upsertMany([fromDb.summary]);
					this.emitIfChanged();
					return fromDb;
				}
			}
			return undefined;
		}

		if (existing.provider === "j0k3r") {
			if (existing.id.startsWith("tool:")) return buildFallbackDetail(existing);
			const detail = readJ0k3rTaskDetail({
				taskId: existing.id,
				cwd: existing.cwd ?? this.cwd,
				fallbackSummary: existing,
				...(this.j0k3rDbPath ? { dbPath: this.j0k3rDbPath } : {}),
				env: this.env,
			});
			if (detail) {
				this.upsertMany([detail.summary]);
				this.emitIfChanged();
				return { ...detail, summary: this.runsById.get(existing.id) ?? detail.summary };
			}
			return buildFallbackDetail(existing);
		}

		const bgDetail = readBgTaskDetail({ run: existing, cwd: this.cwd });
		this.upsertMany([bgDetail.summary]);
		this.emitIfChanged();
		return { ...bgDetail, summary: this.runsById.get(existing.id) ?? bgDetail.summary };
	}

	private computeFingerprint(runs: readonly SubagentRunSummary[]): string {
		if (runs.length === 0) return "";
		return runs
			.map((run) =>
				[
					run.id,
					run.provider,
					run.title,
					run.status,
					run.task ?? "",
					run.command ?? "",
					run.lastActivityAt ?? "",
					run.lastActivity ?? "",
					run.endedAt ?? "",
					String(run.turns ?? ""),
					run.error ?? "",
					String(run.liveTrail?.length ?? 0),
					String(run.summary?.length ?? 0),
				].join("\u0001"),
			)
			.join("\u0002");
	}

	private emitIfChanged(): boolean {
		const runs = this.listRuns();
		const nextFingerprint = this.computeFingerprint(runs);
		if (nextFingerprint === this.lastFingerprint) return false;
		this.lastFingerprint = nextFingerprint;
		for (const listener of this.listeners) {
			try {
				listener();
			} catch {
				// Keep store notification resilient across subscribers.
			}
		}
		return true;
	}
}

export function createSubagentStore(options?: SubagentStoreOptions): SubagentStore {
	return new SubagentStore(options);
}
