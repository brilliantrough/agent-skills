import { getMarkdownTheme, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Markdown } from "@earendil-works/pi-tui";
import { extractSubagentNotifyRuns } from "./sources.js";
import { SubagentStore } from "./store.js";
import {
	renderSubagentAuxExpanded,
	renderSubagentCompactRow,
	renderSubagentInlineExpanded,
} from "./transcript-card.js";
import type {
	SubagentInspectTarget,
	SubagentRunSummary,
	SubagentThemeLike,
	SubagentUiController,
} from "./types.js";
import { isSubagentLaunchTool, isSubagentTool } from "./types.js";
import { createSubagentViewerComponent, type SubagentViewerComponent } from "./viewer.js";

function sessionIdOf(ctx: ExtensionContext): string | undefined {
	const sm = ctx.sessionManager as { getSessionId?: () => unknown; getSessionFile?: () => unknown } | undefined;
	const id = sm?.getSessionId?.();
	if (typeof id === "string" && id.trim()) return id.trim();
	const file = sm?.getSessionFile?.();
	return typeof file === "string" && file.trim() ? file.trim() : undefined;
}

function asThemeLike(theme: unknown): SubagentThemeLike | undefined {
	if (!theme || typeof theme !== "object") return undefined;
	const candidate = theme as Partial<SubagentThemeLike>;
	if (typeof candidate.fg === "function" && typeof candidate.bold === "function") {
		return candidate as SubagentThemeLike;
	}
	return undefined;
}

function createHostMarkdownRenderer(theme: SubagentThemeLike | undefined): (text: string, width: number) => string[] {
	const safeBold = (s: string) => (theme ? theme.bold(s) : s);
	const safeFg = (role: string, s: string) => (theme ? theme.fg(role, s) : s);
	const fallbackTheme = {
		heading: (s: string) => safeFg("accent", safeBold(s)),
		link: (s: string) => safeFg("accent", s),
		linkUrl: (s: string) => safeFg("dim", s),
		code: (s: string) => safeFg("warning", s),
		codeBlock: (s: string) => safeFg("toolOutput", s),
		codeBlockBorder: (s: string) => safeFg("dim", s),
		quote: (s: string) => safeFg("muted", s),
		quoteBorder: (s: string) => safeFg("dim", s),
		hr: (s: string) => safeFg("dim", s),
		listBullet: (s: string) => safeFg("accent", s),
		bold: (s: string) => safeBold(s),
		italic: (s: string) => (theme?.italic ? theme.italic(s) : s),
		underline: (s: string) => s,
		strikethrough: (s: string) => safeFg("dim", s),
	};
	let hostMdTheme: typeof fallbackTheme | undefined;
	try {
		hostMdTheme = getMarkdownTheme() as typeof fallbackTheme;
	} catch {
		hostMdTheme = undefined;
	}
	return (text: string, width: number): string[] => {
		const safeWidth = Math.max(8, width);
		const renderWithTheme = (mdTheme: typeof fallbackTheme): string[] =>
			new Markdown(text, 0, 0, mdTheme as never).render(safeWidth).map((line) => line.trimEnd());
		try {
			return renderWithTheme(hostMdTheme ?? fallbackTheme);
		} catch {
			// `getMarkdownTheme()` evaluates lazily during render; retry with `fallbackTheme` when uninitialized.
			return renderWithTheme(fallbackTheme);
		}
	};
}

export function createSubagentUi(pi: ExtensionAPI): SubagentUiController {
	const store = new SubagentStore();
	const argsByToolCallId = new Map<string, unknown>();
	let activeCtx: ExtensionContext | undefined;
	let tuiActive = false;
	let seenBranchLen = 0;
	let smHookCleanup: (() => void) | undefined;
	let backgroundRefreshTimer: ReturnType<typeof setInterval> | undefined;
	let activeViewer:
		| {
				component: SubagentViewerComponent;
				requestRender: () => void;
				close: () => void;
		  }
		| undefined;

	const stopBackgroundTimer = () => {
		if (!backgroundRefreshTimer) return;
		clearInterval(backgroundRefreshTimer);
		backgroundRefreshTimer = undefined;
	};

	const syncBackgroundTimer = () => {
		if (!tuiActive || !store.hasActiveRuns()) {
			stopBackgroundTimer();
			return;
		}
		if (backgroundRefreshTimer) return;
		backgroundRefreshTimer = setInterval(() => {
			if (!tuiActive || !store.hasActiveRuns()) {
				stopBackgroundTimer();
				return;
			}
			syncBranchNotifies();
			store.refreshFromDisk();
			if (activeViewer) activeViewer.requestRender();
		}, 2000);
		backgroundRefreshTimer.unref?.();
	};

	const ingestNotifyDetails = (details: unknown, timestamp?: string): readonly SubagentRunSummary[] => {
		const runs = extractSubagentNotifyRuns(details, timestamp);
		if (runs.length === 0) return [];
		store.ingestNotifyRuns(runs);
		syncBackgroundTimer();
		return runs.map((r) => store.getRun(r.id) ?? r);
	};

	const syncBranchNotifies = () => {
		if (!tuiActive) return;
		const getBranch = (activeCtx?.sessionManager as { getBranch?: () => readonly unknown[] } | undefined)?.getBranch;
		if (typeof getBranch !== "function") return;
		const branch = getBranch.call(activeCtx!.sessionManager);
		if (!Array.isArray(branch)) return;
		if (branch.length < seenBranchLen) seenBranchLen = 0;
		for (let i = seenBranchLen; i < branch.length; i += 1) {
			const entry = branch[i] as { type?: unknown; customType?: unknown; details?: unknown; timestamp?: unknown } | undefined;
			if (entry?.type === "custom_message" && entry.customType === "subagent-notify") {
				const ts = typeof entry.timestamp === "string" && entry.timestamp ? entry.timestamp : undefined;
				ingestNotifyDetails(entry.details, ts);
			}
		}
		seenBranchLen = branch.length;
	};

	const unhookSessionManager = () => {
		if (!smHookCleanup) return;
		try {
			smHookCleanup();
		} finally {
			smHookCleanup = undefined;
		}
	};

	const hookSessionManager = (ctx: ExtensionContext) => {
		unhookSessionManager();
		const sm = ctx.sessionManager as unknown as Record<string, unknown> | undefined;
		if (!sm || typeof sm.appendCustomMessageEntry !== "function") return;
		const origFn = sm.appendCustomMessageEntry as (...fnArgs: unknown[]) => unknown;
		const ownDesc = Object.getOwnPropertyDescriptor(sm, "appendCustomMessageEntry");
		const wrapped = function (this: unknown, customType: unknown, _content: unknown, _display: unknown, details: unknown) {
			const ret = origFn.apply(this, arguments as never);
			if (tuiActive && customType === "subagent-notify") {
				const runs = ingestNotifyDetails(details, new Date().toISOString());
				if (runs.length > 0) activeCtx?.ui?.requestRender?.();
			}
			return ret;
		};
		sm.appendCustomMessageEntry = wrapped;
		smHookCleanup = () => {
			if (sm.appendCustomMessageEntry !== wrapped) return;
			if (ownDesc) Object.defineProperty(sm, "appendCustomMessageEntry", ownDesc);
			else Reflect.deleteProperty(sm, "appendCustomMessageEntry");
		};
	};

	const closeActiveViewer = () => {
		if (!activeViewer) return;
		const closing = activeViewer;
		activeViewer = undefined;
		closing.close();
	};

	const openViewer = async (target: SubagentInspectTarget | string = {}): Promise<void> => {
		if (!tuiActive || !activeCtx || activeCtx.mode !== "tui" || typeof activeCtx.ui?.custom !== "function") {
			activeCtx?.ui?.notify?.("Subagent 详情面板仅可在 TUI 模式打开", "info");
			return;
		}
		const normalizedTarget: SubagentInspectTarget =
			typeof target === "string" ? { taskId: target } : target;
		store.refreshFromDisk();
		const resolved = store.resolveTarget(normalizedTarget);

		if (activeViewer) {
			if (resolved) activeViewer.component.selectTask(resolved.id);
			activeViewer.requestRender();
			return;
		}

		const viewerCtx = activeCtx;
		let viewerTimer: ReturnType<typeof setInterval> | undefined;
		let unsubStore: (() => void) | undefined;
		try {
			await viewerCtx.ui.custom<void>(
				(tui, theme, keybindings, done) => {
					let closed = false;
					const requestRender = () => {
						if (!closed) tui.requestRender?.();
					};
					const close = () => {
						if (closed) return;
						closed = true;
						if (viewerTimer) {
							clearInterval(viewerTimer);
							viewerTimer = undefined;
						}
						unsubStore?.();
						unsubStore = undefined;
						component.dispose();
						if (activeViewer?.component === component) activeViewer = undefined;
						done(undefined);
					};
					const themeLike = asThemeLike(theme);
					const component = createSubagentViewerComponent({
						listRuns: () => store.listRuns(),
						loadDetail: (taskId) => store.loadDetail(taskId),
						renderMarkdown: createHostMarkdownRenderer(themeLike),
						onRefresh: () => {
							store.refreshFromDisk();
							syncBackgroundTimer();
							requestRender();
						},
						onClose: close,
						getHeight: () => Math.max(12, tui.terminal?.rows ?? process.stdout.rows ?? 36),
						theme: themeLike,
						initialTaskId: resolved?.id,
						matchesKey: (data, key) => {
							if (key === "ctrl+o") return Boolean(keybindings?.matches?.(data, "app.tools.expand") || data === "\u000f");
							if (key === "ctrl+t") return Boolean(keybindings?.matches?.(data, "app.thinking.toggle") || data === "\u0014");
							if (key === "escape") return Boolean(keybindings?.matches?.(data, "tui.select.cancel") || data === "\u001b");
							if (key === "up") return Boolean(keybindings?.matches?.(data, "tui.select.up") || data === "\u001b[A");
							if (key === "down") return Boolean(keybindings?.matches?.(data, "tui.select.down") || data === "\u001b[B");
							return (
								(key === "q" && (data === "q" || data === "Q")) ||
								(key === "ctrl+c" && data === "\u0003") ||
								(key === "left" && data === "\u001b[D") ||
								(key === "right" && data === "\u001b[C") ||
								(key === "[" && data === "[") ||
								(key === "]" && data === "]") ||
								(key === "tab" && data === "\t") ||
								(key === "pageUp" && data === "\u001b[5~") ||
								(key === "pageDown" && data === "\u001b[6~") ||
								(key === "home" && (data === "\u001b[H" || data === "\u001b[1~")) ||
								(key === "end" && (data === "\u001b[F" || data === "\u001b[4~")) ||
								(key === "g" && data === "g") ||
								(key === "G" && data === "G") ||
								(key === "f" && (data === "f" || data === "F")) ||
								(key === "r" && (data === "r" || data === "R")) ||
								(key === "k" && data === "k") ||
								(key === "j" && data === "j")
							);
						},
					});
					activeViewer = { component, requestRender, close };
					const syncViewerTimer = () => {
						if (closed) return;
						if (store.hasActiveRuns()) {
							if (!viewerTimer) {
								viewerTimer = setInterval(() => {
									if (closed || !tuiActive) {
										if (viewerTimer) {
											clearInterval(viewerTimer);
											viewerTimer = undefined;
										}
										return;
									}
									store.refreshFromDisk();
									requestRender();
									syncViewerTimer();
								}, 1000);
								viewerTimer.unref?.();
							}
						} else if (viewerTimer) {
							clearInterval(viewerTimer);
							viewerTimer = undefined;
						}
					};
					unsubStore = store.subscribe(() => {
						syncViewerTimer();
						requestRender();
					});
					syncViewerTimer();

					return {
						render: (width: number) => component.render(width),
						invalidate: () => component.invalidate(),
						handleMouse: (event: unknown) => {
							const res = component.handleMouse(event as never);
							if (res?.render) requestRender();
							return res as undefined;
						},
						handleInput: (data: string) => {
							component.handleInput(data);
							requestRender();
						},
					};
				},
				{ overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%", margin: 0 } },
			);
		} finally {
			if (viewerTimer) clearInterval(viewerTimer);
			unsubStore?.();
			activeViewer = undefined;
		}
	};

	const teardownTui = () => {
		tuiActive = false;
		activeCtx = undefined;
		seenBranchLen = 0;
		unhookSessionManager();
		argsByToolCallId.clear();
		stopBackgroundTimer();
		closeActiveViewer();
	};

	const branchSessionStartMs = (entries: readonly unknown[]): number => {
		let earliest = Infinity;
		for (const raw of entries) {
			if (!raw || typeof raw !== "object") continue;
			const rec = raw as { timestamp?: unknown; message?: { timestamp?: unknown } };
			const ts = rec.timestamp ?? rec.message?.timestamp;
			const ms = typeof ts === "number" ? ts : typeof ts === "string" ? Date.parse(ts) : NaN;
			if (Number.isFinite(ms) && ms > 0 && ms < earliest) earliest = ms;
		}
		return Number.isFinite(earliest) ? earliest : Date.now();
	};

	const restoreCurrentSession = (ctx: ExtensionContext, clearStore: boolean) => {
		activeCtx = ctx;
		const entries = ctx.sessionManager.getBranch();
		seenBranchLen = entries.length;
		hookSessionManager(ctx);
		store.setSessionContext({
			cwd: ctx.cwd,
			sessionId: sessionIdOf(ctx),
			sessionStartedAtMs: branchSessionStartMs(entries),
			clear: clearStore,
		});
		store.restoreFromEntries(entries);
		syncBackgroundTimer();
	};

	pi.registerCommand("agents", {
		description: "Open unified borderless Subagents & Background Tasks viewer",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/agents 仅支持 TUI 模式", "info");
				return;
			}
			activeCtx = ctx;
			const taskArg = args.trim();
			await openViewer(taskArg ? { taskId: taskArg } : {});
		},
	});

	pi.registerShortcut("alt+a", {
		description: "Open unified Subagents & Background Tasks viewer",
		handler: async (ctx) => {
			if (ctx.mode !== "tui") return;
			activeCtx = ctx;
			await openViewer({});
		},
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui") {
			teardownTui();
			store.clear();
			return;
		}
		teardownTui();
		tuiActive = true;
		activeCtx = ctx;
		restoreCurrentSession(ctx, true);
	});


	pi.on("session_tree", (_event, ctx) => {
		if (!tuiActive || ctx.mode !== "tui") return;
		restoreCurrentSession(ctx, true);
	});

	pi.on("session_shutdown", () => {
		teardownTui();
		store.clear();
	});

	pi.on("tool_execution_start", (event) => {
		if (!tuiActive) return;
		const ev = event as { toolCallId?: string; toolName?: string; args?: unknown };
		if (!ev.toolCallId || !ev.toolName) return;
		if (ev.toolName.toLowerCase() === "subagent" && ev.args !== undefined) {
			argsByToolCallId.set(ev.toolCallId, ev.args);
		}
		if (!isSubagentTool(ev.toolName, ev.args)) return;
		store.ingestToolEvent({
			toolCallId: ev.toolCallId,
			toolName: ev.toolName,
			args: ev.args,
			isPartial: true,
			timestamp: new Date().toISOString(),
		});
		syncBackgroundTimer();
	});

	pi.on("tool_execution_update", (event) => {
		if (!tuiActive) return;
		const ev = event as { toolCallId?: string; toolName?: string; args?: unknown; partialResult?: unknown };
		if (!ev.toolCallId || !ev.toolName) return;
		if (ev.toolName.toLowerCase() === "subagent" && ev.args !== undefined) {
			argsByToolCallId.set(ev.toolCallId, ev.args);
		}
		const resolvedArgs = ev.args ?? argsByToolCallId.get(ev.toolCallId);
		if (!isSubagentTool(ev.toolName, resolvedArgs)) return;
		store.ingestToolEvent({
			toolCallId: ev.toolCallId,
			toolName: ev.toolName,
			args: resolvedArgs,
			isPartial: true,
			result: ev.partialResult,
			timestamp: new Date().toISOString(),
		});
		syncBackgroundTimer();
	});

	pi.on("tool_execution_end", (event) => {
		if (!tuiActive) return;
		const ev = event as { toolCallId?: string; toolName?: string; args?: unknown; result?: unknown; isError?: boolean };
		if (!ev.toolCallId || !ev.toolName) return;
		const resolvedArgs = ev.args ?? argsByToolCallId.get(ev.toolCallId);
		argsByToolCallId.delete(ev.toolCallId);
		if (!isSubagentTool(ev.toolName, resolvedArgs)) return;
		store.ingestToolEvent({
			toolCallId: ev.toolCallId,
			toolName: ev.toolName,
			args: resolvedArgs,
			isPartial: false,
			isError: Boolean(ev.isError),
			result: ev.result,
			timestamp: new Date().toISOString(),
		});
		store.refreshFromDisk();
		syncBackgroundTimer();
	});

	pi.on("message_end", (event) => {
		if (!tuiActive) return;
		const msg = (event as {
			message?: { role?: unknown; customType?: unknown; details?: unknown; timestamp?: unknown };
		})?.message;
		if (!msg || msg.role !== "custom" || msg.customType !== "subagent-notify") return;
		const ts =
			typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp) && msg.timestamp > 0
				? new Date(msg.timestamp).toISOString()
				: new Date().toISOString();
		ingestNotifyDetails(msg.details, ts);
	});

	pi.on("agent_settled", () => {
		if (!tuiActive) return;
		syncBranchNotifies();
		store.refreshFromDisk();
		syncBackgroundTimer();
	});

	return {
		isSubagentTool,
		isLaunchTool: isSubagentLaunchTool,
		ingestNotifyDetails,
		resolveForCall(toolCallId, toolName, args, result): SubagentRunSummary | undefined {
			const resolvedArgs = args ?? argsByToolCallId.get(toolCallId);
			if (!isSubagentTool(toolName, resolvedArgs)) return undefined;
			const existing = store.resolveByToolCallId(toolCallId);
			if (existing && result === undefined) return existing;
			if (resolvedArgs !== undefined || result !== undefined) {
				const ingested = store.ingestToolEvent({
					toolCallId,
					toolName,
					args: resolvedArgs,
					...(result !== undefined ? { result } : {}),
					silent: true,
				});
				if (ingested) return ingested;
			}
			return existing;
		},
		openViewer: async (target) => openViewer(target),
		renderCompactRow: renderSubagentCompactRow,
		renderInlineExpanded: renderSubagentInlineExpanded,
		renderAuxExpanded: renderSubagentAuxExpanded,
		getRuns: () => store.listRuns(),
		subscribe: (listener) => store.subscribe(listener),
		refreshNow: () => {
			if (!tuiActive) return;
			syncBranchNotifies();
			store.refreshFromDisk();
			syncBackgroundTimer();
		},
	};
}
