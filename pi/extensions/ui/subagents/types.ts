/**
 * Subagent UI 模块共享契约与工具分类（零运行时依赖）。
 */

export type SubagentProvider = "j0k3r" | "bg-delegate" | "bg-shell" | "bg-fusion";

export type SubagentRunStatus =
	| "queued"
	| "running"
	| "completed"
	| "failed"
	| "cancelled"
	| "interrupted";

export interface SubagentRunSummary {
	readonly id: string;
	readonly provider: SubagentProvider;
	readonly title: string;
	readonly agent: string;
	readonly status: SubagentRunStatus;
	readonly mode?: string;
	readonly model?: string;
	readonly effort?: string;
	readonly task?: string;
	readonly command?: string;
	readonly createdAt?: string;
	readonly startedAt?: string;
	readonly endedAt?: string;
	readonly lastActivityAt?: string;
	readonly lastActivity?: string;
	readonly turns?: number;
	readonly cost?: number;
	readonly contextTokens?: number;
	readonly error?: string;
	readonly summary?: string;
	readonly outputPath?: string;
	readonly metadataPath?: string;
	readonly sessionPath?: string;
	readonly artifactDir?: string;
	readonly cwd?: string;
	readonly sessionId?: string;
	readonly toolCallIds: readonly string[];
	readonly liveTrail?: readonly string[];
}

export type SubagentTimelineItem =
	| { readonly kind: "attempt"; readonly attempt: number }
	| { readonly kind: "user"; readonly label?: string; readonly text: string }
	| { readonly kind: "thinking"; readonly text: string }
	| { readonly kind: "assistant"; readonly text: string }
	| {
			readonly kind: "tool";
			readonly id?: string;
			readonly name: string;
			readonly argsSummary?: string;
			readonly argsText?: string;
			readonly status: "running" | "completed" | "failed";
			readonly output?: string;
	  }
	| {
			readonly kind: "bash";
			readonly command: string;
			readonly exitCode?: number;
			readonly status?: string;
			readonly output?: string;
	  }
	| { readonly kind: "log"; readonly text: string }
	| { readonly kind: "status"; readonly text: string; readonly severity?: "info" | "success" | "warning" }
	| { readonly kind: "error"; readonly text: string };

export interface SubagentRunDetail {
	readonly summary: SubagentRunSummary;
	readonly items: readonly SubagentTimelineItem[];
	readonly sourceLabel: string;
}

export interface SubagentInspectTarget {
	readonly taskId?: string;
	readonly toolCallId?: string;
}

export interface SubagentThemeLike {
	fg(color: string, text: string): string;
	bold(text: string): string;
	italic?(text: string): string;
	getBgAnsi?(color: string): string;
}

export const SUBAGENT_LAUNCH_TOOLS: ReadonlySet<string> = new Set([
	"subagent_run",
	"subagent_continue",
	"bg_delegate",
	"bg_run",
	"bg_run_pi_attested",
	"fusion_brainstorm",
	"fusion_reason",
	"fusion_investigate",
	"fusion_research",
	"fusion_validate",
]);

export const SUBAGENT_AUX_TOOLS: ReadonlySet<string> = new Set([
	"subagent_status",
	"subagent_result",
	"subagent_list_tasks",
	"subagent_list_agents",
	"subagent_cancel",
	"subagent_send_message",
	"bg_result",
	"bg_status",
	"bg_logs",
	"bg_kill",
]);

export function isSubagentLaunchTool(name: string): boolean {
	return SUBAGENT_LAUNCH_TOOLS.has(name.toLowerCase());
}

export function isSubagentAuxTool(name: string): boolean {
	return SUBAGENT_AUX_TOOLS.has(name.toLowerCase());
}

export function isSubagentTool(name: string): boolean {
	const key = name.toLowerCase();
	return SUBAGENT_LAUNCH_TOOLS.has(key) || SUBAGENT_AUX_TOOLS.has(key);
}

export function isActiveSubagentStatus(status: SubagentRunStatus): boolean {
	return status === "queued" || status === "running";
}

export function isBackgroundShellProvider(provider: SubagentProvider): boolean {
	return provider === "bg-shell";
}

export interface SubagentTranscriptBridge {
	isSubagentTool(name: string): boolean;
	isLaunchTool(name: string): boolean;
	subscribe?(listener: () => void): () => void;
	resolveForCall(toolCallId: string, toolName: string, args?: unknown, result?: unknown): SubagentRunSummary | undefined;
	openViewer(target: SubagentInspectTarget): Promise<void>;
	renderCompactRow(
		run: SubagentRunSummary | undefined,
		fallbackName: string,
		fallbackArgs: Record<string, unknown>,
		theme: SubagentThemeLike | undefined,
		width: number,
		options?: { indent?: string; includeInspectHint?: boolean },
	): string;
	renderInlineExpanded(
		run: SubagentRunSummary | undefined,
		fallbackName: string,
		fallbackArgs: Record<string, unknown>,
		rawResult: unknown,
		isPartial: boolean,
		theme: SubagentThemeLike | undefined,
		width: number,
	): string[];
	renderAuxExpanded(
		toolName: string,
		run: SubagentRunSummary | undefined,
		rawResult: unknown,
		theme: SubagentThemeLike | undefined,
		width: number,
	): string[];
}

export interface SubagentSidebarBridge {
	getRuns(): readonly SubagentRunSummary[];
	subscribe(listener: () => void): () => void;
	openViewer(taskId?: string): Promise<void>;
}

export interface SubagentUiController extends SubagentTranscriptBridge, SubagentSidebarBridge {
	refreshNow(): void;
}
