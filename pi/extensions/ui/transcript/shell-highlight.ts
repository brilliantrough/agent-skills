// Adapted from pi-pretty-tui@0.3.7 (MIT, Copyright (c) 2026 Kainan Yang) for borderless copy-friendly rendering.
import { highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

const SYNTAX_ROLES = [
	"syntaxComment",
	"syntaxKeyword",
	"syntaxFunction",
	"syntaxVariable",
	"syntaxString",
	"syntaxNumber",
	"syntaxType",
	"syntaxOperator",
	"syntaxPunctuation",
] as const;

const CACHE_MAX = 200;
const highlightCache = new Map<string, string>();

function syntaxPaletteKey(theme: Theme): string {
	return SYNTAX_ROLES.map((role) => {
		try {
			return theme.fg(role, "x");
		} catch {
			return role;
		}
	}).join("|");
}

export function themeFg(theme: Theme | undefined, role: string, text: string): string {
	if (!theme || typeof theme.fg !== "function") return text;
	try {
		return theme.fg(role as never, text);
	} catch {
		return text;
	}
}

export function themeBold(theme: Theme | undefined, text: string): string {
	if (!theme || typeof theme.bold !== "function") return text;
	try {
		return theme.bold(text);
	} catch {
		return text;
	}
}

/** 仅给 bash 命令附加 ANSI 配色，绝不改变命令字符本身。 */
export function highlightShellCommand(command: string, theme: Theme | undefined): string {
	if (!command || !theme || typeof theme.fg !== "function" || typeof highlightCode !== "function") {
		return command;
	}
	const key = `${syntaxPaletteKey(theme)}\0${command}`;
	const cached = highlightCache.get(key);
	if (cached !== undefined) return cached;
	try {
		const highlighted = highlightCode(command, "bash").join("\n");
		const text = stripTerminalSequences(highlighted) === command ? highlighted : command;
		if (highlightCache.size >= CACHE_MAX) {
			const oldest = highlightCache.keys().next().value;
			if (oldest !== undefined) highlightCache.delete(oldest);
		}
		highlightCache.set(key, text);
		return text;
	} catch {
		return command;
	}
}
