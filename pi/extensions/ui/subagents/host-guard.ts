import { CustomMessageComponent } from "@earendil-works/pi-coding-agent";
import { TuiAltScreen } from "@earendil-works/pi-tui";
import { installPrototypePatch, type PatchablePrototype } from "../editor/prototype-patch-registry.js";
import { renderSubagentCompletionNotice } from "./transcript-card.js";
import type { SubagentStore } from "./store.js";
import type { SubagentRunSummary, SubagentThemeLike } from "./types.js";

const SGR_LEFT_CLICK = /^\u001b\[<0;\d+;\d+M$/;

type InputListener = (data: string) => { consume?: boolean; data?: string } | undefined;

interface TuiInputHostLike {
	inputListeners?: Set<InputListener>;
	handleTerminalInput?: (data: string) => unknown;
}

interface CustomMessageLike {
	message?: { customType?: unknown; details?: unknown; content?: unknown; timestamp?: unknown };
	customComponent?: { invalidate(): void; render(width: number): string[]; handleMouse?(ev: unknown): unknown };
	markdownTheme?: unknown;
	_expanded?: boolean;
	removeChild?: (child: unknown) => void;
	addChild?: (child: unknown) => void;
	box?: unknown;
}

/**
 * 识别 `pi-subagents-j0k3r` 后台小部件注册的全局 `onTerminalInput` 监听器：
 * 该监听器在后台任务运行期间把全屏任意 SGR 左键点击误判为点击底部 widget 进而强弹浮层。
 * 这里用严格的源码特征收敛范围，绝不误伤 Atelier split-pane 等合法监听器。
 */
export function isJ0k3rBackgroundWidgetListener(listener: unknown): boolean {
	if (typeof listener !== "function") return false;
	const src = Function.prototype.toString.call(listener);
	return (
		src.includes("widgetInputSuspensions") &&
		src.includes("handleTerminalInput") &&
		src.includes("showSubagentsPanel")
	);
}

function findTerminalInputPrototype(altScreenCtor: unknown): PatchablePrototype | undefined {
	let proto = (altScreenCtor as { prototype?: unknown } | undefined)?.prototype as Record<string, unknown> | undefined;
	while (proto && proto !== Object.prototype) {
		if (Object.prototype.hasOwnProperty.call(proto, "handleTerminalInput") && typeof proto.handleTerminalInput === "function") {
			return proto as PatchablePrototype;
		}
		proto = Object.getPrototypeOf(proto) as Record<string, unknown> | undefined;
	}
	return undefined;
}

function isLeftClick(event: unknown): { type?: string; button?: string | number } | undefined {
	if (!event || typeof event !== "object") return undefined;
	const ev = event as { type?: string; button?: string | number };
	if (ev.button === undefined || ev.button === "left" || ev.button === 0) return ev;
	return undefined;
}

export interface SubagentHostGuardOptions {
	store: SubagentStore;
	openViewer: (taskId?: string) => void | Promise<void>;
	getTheme?: () => SubagentThemeLike | undefined;
	altScreenCtor?: unknown;
	customMessageCtor?: unknown;
}

/**
 * TUI 专用可逆宿主守卫（不在 RPC / 非 TUI 下安装，session_shutdown 全部还原）：
 * 1) 隔离 `pi-subagents-j0k3r` background-widget 对全屏 SGR 左键点击的误劫持，键盘操作仍透传；
 * 2) 无边框渲染 `subagent-completion` 自定义消息，支持单击直接打开统一 Subagent Viewer。
 */
export function installSubagentHostGuards(options: SubagentHostGuardOptions): () => void {
	const cleanups: (() => void)[] = [];

	const tuiProto = findTerminalInputPrototype(options.altScreenCtor ?? TuiAltScreen);
	if (tuiProto) {
		cleanups.push(
			installPrototypePatch(
				tuiProto,
				"handleTerminalInput",
				"subagent-guard-terminal-input",
				({ predecessor, receiver, args }) => {
					const data = args[0];
					const host = receiver as TuiInputHostLike | undefined;
					if (typeof data !== "string" || !SGR_LEFT_CLICK.test(data) || !(host?.inputListeners instanceof Set)) {
						return predecessor.apply(receiver, args);
					}
					const origOrder = [...host.inputListeners];
					const skipped = new Set<InputListener>();
					for (const listener of origOrder) {
						if (isJ0k3rBackgroundWidgetListener(listener)) skipped.add(listener);
					}
					if (skipped.size === 0) return predecessor.apply(receiver, args);

					// Temporarily hide j0k3r's listener only for this SGR click without replacing its identity in Set.
					for (const listener of skipped) host.inputListeners.delete(listener);
					try {
						return predecessor.apply(receiver, args);
					} finally {
						const remaining = new Set(host.inputListeners);
						host.inputListeners.clear();
						for (const listener of origOrder) {
							if (skipped.has(listener) || remaining.has(listener)) {
								host.inputListeners.add(listener);
								remaining.delete(listener);
							}
						}
						for (const added of remaining) host.inputListeners.add(added);
					}
				},
			),
		);
	}

	const cmProto = (options.customMessageCtor as { prototype?: unknown } | undefined)?.prototype as
		| (Record<string, unknown> & PatchablePrototype)
		| undefined;
	if (cmProto && typeof cmProto.rebuild === "function") {
		cleanups.push(
			installPrototypePatch(
				cmProto,
				"rebuild",
				"subagent-guard-completion-message",
				({ predecessor, receiver, args }) => {
					const cm = receiver as CustomMessageLike | undefined;
					if (cm?.message?.customType !== "subagent-completion") {
						return predecessor.apply(receiver, args);
					}
					const ts = typeof cm.message.timestamp === "number" ? new Date(cm.message.timestamp).toISOString() : undefined;
					const summary: SubagentRunSummary | undefined = options.store.ingestCustomMessage(
						cm.message.customType,
						cm.message.details,
						cm.message.content,
						ts,
					);
					if (!summary) return predecessor.apply(receiver, args);

					if (cm.customComponent) {
						cm.removeChild?.(cm.customComponent);
						cm.customComponent = undefined;
					}
					if (cm.box) cm.removeChild?.(cm.box);

					const noticeComponent = {
						invalidate() {},
						handleMouse(ev: unknown) {
							const left = isLeftClick(ev);
							if (!left) return undefined;
							if (left.type === "press") return { handled: true };
							if (left.type === "click" || !left.type) {
								void options.openViewer(summary.id);
								return { handled: true };
							}
							return undefined;
						},
						render: (width: number) =>
							renderSubagentCompletionNotice(summary, Boolean(cm._expanded), options.getTheme?.(), width),
					};
					cm.customComponent = noticeComponent;
					cm.addChild?.(noticeComponent);
					return undefined;
				},
			),
		);
	}

	return () => {
		for (const off of cleanups.reverse()) off();
	};
}

export function getDefaultCustomMessageCtor(): unknown {
	return CustomMessageComponent;
}
