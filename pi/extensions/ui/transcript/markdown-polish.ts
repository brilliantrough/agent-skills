// Adapted from pi-pretty-tui@0.3.7 (MIT, Copyright (c) 2026 Kainan Yang) for borderless Markdown polish.
import { stripTerminalSequences } from "@earendil-works/pi-tui";

/** 浅层正文加粗与斜体配色，复用主题既有语义色而不引入额外框线装饰。 */
const MARKDOWN_EMPHASIS_COLORS = {
	strong: "syntaxNumber",
	em: "warning",
} as const;

type EmphasisType = keyof typeof MARKDOWN_EMPHASIS_COLORS;
type EmphasisColor = (typeof MARKDOWN_EMPHASIS_COLORS)[EmphasisType];
type ChildOwner = EmphasisType | "link";

export interface EmphasisTheme {
	fg(color: EmphasisColor, text: string): string;
}

export interface InlineStyleContext {
	applyText: (text: string) => string;
	stylePrefix: string;
}

export interface InlineToken {
	type: string;
	tokens?: InlineToken[];
}

const SENTINEL = "\0";

const isChildOwner = (type: string): type is ChildOwner =>
	type === "strong" || type === "em" || type === "link";

const childOwners = new WeakMap<readonly InlineToken[], ChildOwner>();
const nativeContexts = new WeakSet<InlineStyleContext>();
const surroundingContexts = new WeakMap<InlineStyleContext, InlineStyleContext>();

/** 标记保持原生前景色（如标题与链接标签）的内联上下文。 */
function withNativeEmphasis(context: InlineStyleContext): InlineStyleContext {
	nativeContexts.add(context);
	return context;
}

function emphasisContext(
	surrounding: InlineStyleContext,
	color: EmphasisColor,
	theme: EmphasisTheme,
): InlineStyleContext {
	const context: InlineStyleContext = {
		applyText: (text) => surrounding.applyText(theme.fg(color, text)),
		stylePrefix: surrounding.stylePrefix + theme.fg(color, SENTINEL).split(SENTINEL)[0],
	};
	surroundingContexts.set(context, surrounding);
	return context;
}

/** 为正式回答 Markdown 中的加粗/斜体注入主题配色，且不改写宿主缓存的 token 数组。 */
export function themedInlineContext(
	tokens: readonly InlineToken[],
	context: InlineStyleContext,
	theme: EmphasisTheme,
): InlineStyleContext {
	const owner = childOwners.get(tokens);
	for (const token of tokens) {
		if (token.tokens && isChildOwner(token.type)) {
			childOwners.set(token.tokens, token.type);
		}
	}
	if (!owner || nativeContexts.has(context)) return context;
	const surrounding = surroundingContexts.get(context) ?? context;
	if (owner === "link") return withNativeEmphasis({ ...surrounding });
	return emphasisContext(surrounding, MARKDOWN_EMPHASIS_COLORS[owner], theme);
}

const MARKDOWN_GAP_ROWS = {
	beforeList: 1,
	afterList: 1,
	betweenItems: 1,
	withinItem: 1,
} as const;

interface MarkdownBlockToken {
	type: string;
	raw?: string;
	text?: string;
}

export interface MarkdownListItemToken {
	tokens: MarkdownBlockToken[];
}

export interface MarkdownListToken extends MarkdownBlockToken {
	items: MarkdownListItemToken[];
	loose: boolean;
	start?: number | "";
}

const blankRows = (count: number): string[] => Array.from({ length: count }, () => "");

const isBlankRow = (row: string): boolean => stripTerminalSequences(row).trim() === "";

/** 在段落紧接列表或列表紧接其他非空块时补一条可读空行，避免重复空行。 */
export function gapRowsAfterBlock(type: string | undefined, nextType: string | undefined): string[] {
	if (type === "paragraph" && nextType === "list") return blankRows(MARKDOWN_GAP_ROWS.beforeList);
	if (type === "list" && nextType !== undefined && nextType !== "space") {
		return blankRows(MARKDOWN_GAP_ROWS.afterList);
	}
	return [];
}

type ItemTokenOutput = "none" | "blank" | "content";

function itemTokenOutput(token: MarkdownBlockToken): ItemTokenOutput {
	if (token.type === "checkbox" || token.type === "def") return "none";
	if (token.type === "space") return "blank";
	if (token.type === "text" || token.type === "paragraph") {
		return token.text?.trim() ? "content" : "blank";
	}
	if (token.type === "html") return token.raw?.trim() ? "content" : "blank";
	return "content";
}

function withItemBlockGaps(item: MarkdownListItemToken): MarkdownListItemToken {
	const tokens: MarkdownBlockToken[] = [];
	let previousOutput: ItemTokenOutput = "none";
	for (const token of item.tokens) {
		const output = itemTokenOutput(token);
		if (previousOutput === "content" && output === "content") {
			for (let row = 0; row < MARKDOWN_GAP_ROWS.withinItem; row += 1) tokens.push({ type: "space" });
		}
		if (output !== "none") previousOutput = output;
		tokens.push(token);
	}
	while (tokens.length > 0 && itemTokenOutput(tokens[tokens.length - 1]!) !== "content") tokens.pop();
	return { ...item, tokens };
}

function joinItems(renderedItems: readonly string[][]): string[] {
	const rows: string[] = [];
	for (const itemRows of renderedItems) {
		const previousRow = rows[rows.length - 1];
		const nextRow = itemRows[0];
		if (previousRow !== undefined && nextRow !== undefined && !isBlankRow(previousRow) && !isBlankRow(nextRow)) {
			rows.push(...blankRows(MARKDOWN_GAP_ROWS.betweenItems));
		}
		rows.push(...itemRows);
	}
	return rows;
}

/** 逐项渲染列表并保证项间、项内与嵌套列表间距一致而不叠加双空行。 */
export function renderSpacedList(
	list: MarkdownListToken,
	renderList: (singleItemList: MarkdownListToken) => string[],
): string[] {
	const start = typeof list.start === "number" ? list.start : 1;
	return joinItems(
		list.items.map((item, index) =>
			renderList({
				...list,
				start: start + index,
				loose: false,
				items: [withItemBlockGaps(item)],
			}),
		),
	);
}
