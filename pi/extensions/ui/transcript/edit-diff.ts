// Adapted from pi-pretty-tui@0.3.7 (MIT, Copyright (c) 2026 Kainan Yang) for borderless copy-friendly rendering.
import { getLanguageFromPath, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import { mixColors, sliceByColumn, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { themeFg } from "./shell-highlight.js";

type Range = [number, number];
interface DiffRow {
	marker: string;
	number?: string;
	text: string;
	styled: string;
	changes: Range[];
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), (part) => part.segment);

/** 有界 grapheme LCS：精确标记行内字符级增删，避免拆碎 emoji 或组合字符。 */
function changedRanges(before: string, after: string): [Range[], Range[]] {
	const a = graphemes(before);
	const b = graphemes(after);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA -= 1;
		endB -= 1;
	}
	const removed: Range[] = [];
	const added: Range[] = [];
	const range = (parts: string[], from: number, to: number): Range => [
		visibleWidth(parts.slice(0, from).join("")),
		visibleWidth(parts.slice(0, to).join("")),
	];
	const n = endA - start;
	const m = endB - start;
	if (!n || !m || n * m > 65536) {
		if (n) removed.push(range(a, start, endA));
		if (m) added.push(range(b, start, endB));
		return [removed, added];
	}
	const matrix = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
	for (let i = n - 1; i >= 0; i -= 1) {
		for (let j = m - 1; j >= 0; j -= 1) {
			matrix[i]![j] =
				a[start + i] === b[start + j]
					? matrix[i + 1]![j + 1]! + 1
					: Math.max(matrix[i + 1]![j]!, matrix[i]![j + 1]!);
		}
	}
	let i = 0;
	let j = 0;
	while (i < n || j < m) {
		if (i < n && j < m && a[start + i] === b[start + j]) {
			i += 1;
			j += 1;
		} else if (i < n && (j === m || matrix[i + 1]![j]! >= matrix[i]![j + 1]!)) {
			removed.push(range(a, start + i, start + i + 1));
			i += 1;
		} else {
			added.push(range(b, start + j, start + j + 1));
			j += 1;
		}
	}
	const merge = (ranges: Range[]): Range[] =>
		ranges.reduce<Range[]>((result, next) => {
			const previous = result[result.length - 1];
			if (previous && previous[1] === next[0]) previous[1] = next[1];
			else result.push(next);
			return result;
		}, []);
	return [merge(removed), merge(added)];
}

/** 渲染无边框、无竖线的细粒度语法高亮 diff 行，每行均适配到目标终端宽度。 */
export function renderEditDiffLines(
	theme: Theme | undefined,
	diff: string,
	width: number,
	path?: string,
	maxLines = 40,
): string[] {
	if (!diff) return [];
	const safeWidth = Math.max(1, Math.floor(width));
	const rawLines = diff.split(/\r?\n/);
	while (rawLines.length > 1 && rawLines[rawLines.length - 1] === "") rawLines.pop();
	const shownRaw = rawLines.slice(0, maxLines);
	const omitted = rawLines.length - shownRaw.length;

	const rows: DiffRow[] = shownRaw.map((line) => {
		const match = /^([ +\-]) *(\d+) (.*)$/.exec(line);
		const marker =
			match?.[1] ??
			(line.startsWith("+") && !line.startsWith("+++")
				? "+"
				: line.startsWith("-") && !line.startsWith("---")
					? "-"
					: " ");
		const text = (match ? match[3]! : /^\s+\.\.\.$/.test(line) ? "..." : line).replace(/\t/g, "   ");
		return { marker, number: match?.[2], text, styled: text, changes: [] };
	});

	const language = path && typeof getLanguageFromPath === "function" ? getLanguageFromPath(path) : undefined;
	if (typeof highlightCode === "function") {
		for (const excluded of ["+", "-"] as const) {
			const side = rows.filter((row) => row.marker !== excluded);
			if (side.length === 0) continue;
			let styled: string[];
			try {
				styled = highlightCode(side.map((row) => row.text).join("\n"), language);
			} catch {
				styled = side.map((row) => row.text);
			}
			side.forEach((row, index) => {
				if (row.marker !== " " || excluded === "+") row.styled = styled[index] ?? row.text;
			});
		}
	}

	for (let index = 0; index < rows.length; ) {
		if (rows[index]!.marker !== "-") {
			index += 1;
			continue;
		}
		const removed: DiffRow[] = [];
		const added: DiffRow[] = [];
		while (index < rows.length && rows[index]!.marker === "-") removed.push(rows[index++]!);
		while (index < rows.length && rows[index]!.marker === "+") added.push(rows[index++]!);
		if (removed.length === added.length) {
			removed.forEach((row, idx) => {
				[row.changes, added[idx]!.changes] = changedRanges(row.text, added[idx]!.text);
			});
		}
	}

	const themeAny = theme as unknown as {
		bg?: (role: string, text: string) => string;
		getBgAnsi?: (role: string) => string;
		style?: (text: string, opts: { bg?: unknown }) => string;
		colors?: Record<string, unknown>;
	} | undefined;
	const fg = (role: string, text: string) => themeFg(theme, role, text);

	const numberWidth = rows.reduce((max, row) => Math.max(max, row.number?.length ?? 0), 1);
	const baseIndent = safeWidth > numberWidth + 7 ? "    " : safeWidth > numberWidth + 5 ? "  " : "";
	const gutterPad = " ".repeat(numberWidth + 3);
	const prefixWidth = visibleWidth(baseIndent) + numberWidth + 3;
	const contentWidth = Math.max(1, safeWidth - prefixWidth);
	const out: string[] = [];

	for (const row of rows) {
		const color = row.marker === "+" ? "toolDiffAdded" : row.marker === "-" ? "toolDiffRemoved" : "toolDiffContext";
		const background = row.marker === "+" ? "toolSuccessBg" : row.marker === "-" ? "toolErrorBg" : undefined;
		const bgOpen = background && typeof themeAny?.getBgAnsi === "function" ? themeAny.getBgAnsi(background) : "";
		const paint = (text: string): string => {
			if (!background) return text;
			if (bgOpen) {
				return `${bgOpen}${text.replaceAll("\x1b[49m", bgOpen).replaceAll("\x1b[0m", `\x1b[0m${bgOpen}`)}\x1b[49m`;
			}
			return typeof themeAny?.bg === "function" ? themeAny.bg(background, text) : text;
		};

		let changeBackground: unknown;
		if (
			background &&
			typeof mixColors === "function" &&
			themeAny?.colors?.[background] &&
			themeAny.colors[color]
		) {
			try {
				changeBackground = mixColors(
					themeAny.colors[background] as Parameters<typeof mixColors>[0],
					themeAny.colors[color] as Parameters<typeof mixColors>[1],
					0.3,
				);
			} catch {
				changeBackground = undefined;
			}
		}

		const lineWidth = visibleWidth(row.text);
		let content = "";
		let cursor = 0;
		for (const [start, end] of row.changes) {
			content += sliceByColumn(row.styled, cursor, start - cursor);
			const changed = sliceByColumn(row.styled, start, end - start);
			content +=
				changeBackground && typeof themeAny?.style === "function"
					? themeAny.style(changed, { bg: changeBackground })
					: changed;
			cursor = end;
		}
		content += sliceByColumn(row.styled, cursor, Math.max(0, lineWidth - cursor));

		const gutter = row.number ? `${row.number.padStart(numberWidth)} ${row.marker} ` : gutterPad;
		const firstPrefix = `${baseIndent}${paint(fg(color, gutter))}`;
		const contPrefix = `${baseIndent}${paint(gutterPad)}`;
		const wrapped = wrapTextWithAnsi(content || " ", contentWidth);
		const segs = wrapped.length > 0 ? wrapped : [" "];
		segs.forEach((seg, segIdx) => {
			const padded = background ? `${seg}${" ".repeat(Math.max(0, contentWidth - visibleWidth(seg)))}` : seg;
			const line = `${segIdx === 0 ? firstPrefix : contPrefix}${paint(padded)}`;
			out.push(truncateToWidth(line, safeWidth, ""));
		});
	}

	if (omitted > 0) {
		out.push(truncateToWidth(`${baseIndent}${fg("muted", `… ${omitted} more lines`)}`, safeWidth, ""));
	}
	return out;
}
