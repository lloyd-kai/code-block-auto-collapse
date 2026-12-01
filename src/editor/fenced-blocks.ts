/** 最小文档行读取接口，直接兼容 CodeMirror 6 的 `Text`，同时支持纯逻辑测试。 */
export interface LineDocument {
	readonly lines: number;
	line(number: number): { readonly from: number; readonly to: number; readonly text: string };
}

/** 编辑器内解析出的单个围栏代码块（行号均为 1-based）。 */
export interface FencedCodeBlock {
	/** 开围栏行号（1-based）。 */
	readonly startLine: number;
	/** 闭围栏行号（1-based）。 */
	readonly endLine: number;
	/** 正文首行行号（1-based）。 */
	readonly contentStartLine: number;
	/** 正文末行行号（1-based）。 */
	readonly contentEndLine: number;
	/** 代码正文行数（不含开闭围栏）。 */
	readonly lineCount: number;
	/** 开围栏起始文档偏移。 */
	readonly from: number;
	/** 闭围栏结束文档偏移。 */
	readonly to: number;
	/** 代码块语言标识（小写，可能为空）。 */
	readonly language: string;
	/** 所在引用/Callout 层级（0 表示顶层）。 */
	readonly quoteDepth: number;
}

/** 由图表或插件接管渲染的特殊代码块语言，不应当作普通代码折叠。 */
const SKIPPED_LANGUAGES = new Set([
	"mermaid",
	"dataview",
	"dataviewjs",
	"math",
	"chart",
	"excalidraw",
	"kanban",
	"tasks",
	"query",
	"tabs",
]);

const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function stripQuotePrefix(text: string): { quoteDepth: number; rest: string } {
	let index = 0;
	let quoteDepth = 0;
	while (index < text.length) {
		let spaces = 0;
		while (index + spaces < text.length && text[index + spaces] === " " && spaces < 3) spaces++;
		if (text[index + spaces] === ">") {
			quoteDepth++;
			index += spaces + 1;
			if (text[index] === " ") index++;
		} else {
			break;
		}
	}
	return { quoteDepth, rest: text.slice(index) };
}

function isSkippedLanguage(language: string): boolean {
	if (!language) return false;
	return SKIPPED_LANGUAGES.has(language) || language.startsWith("ad-");
}

/**
 * 扫描文档中所有已闭合的围栏代码块。
 *
 * - 自动跳过开头的 YAML frontmatter；
 * - 未闭合的围栏不输出，避免用户刚输入开围栏时误吞后续笔记；
 * - 跳过 Mermaid / Dataview / Admonition 等非代码插件块。
 */
export function parseFencedCodeBlocks(doc: LineDocument): FencedCodeBlock[] {
	const totalLines = doc.lines;
	if (totalLines < 2) return [];

	let lineNo = 1;
	// 跳过文档顶部的 YAML frontmatter
	if (/^---\s*$/.test(doc.line(1).text)) {
		for (let probe = 2; probe <= totalLines; probe++) {
			if (/^(?:---|\.\.\.)\s*$/.test(doc.line(probe).text)) {
				lineNo = probe + 1;
				break;
			}
		}
	}

	const blocks: FencedCodeBlock[] = [];
	let open: {
		startLine: number;
		from: number;
		fenceChar: string;
		fenceLength: number;
		language: string;
		quoteDepth: number;
	} | null = null;

	for (; lineNo <= totalLines; lineNo++) {
		const line = doc.line(lineNo);
		const { quoteDepth, rest } = stripQuotePrefix(line.text);

		if (!open) {
			const match = OPEN_FENCE_RE.exec(rest);
			if (!match) continue;
			const fence = match[1];
			const info = match[2].trim();
			// CommonMark：反引号围栏的 info string 不能包含反引号
			if (fence[0] === "`" && info.includes("`")) continue;
			const language = (info.split(/\s+/)[0] ?? "").toLowerCase();
			open = {
				startLine: lineNo,
				from: line.from,
				fenceChar: fence[0],
				fenceLength: fence.length,
				language,
				quoteDepth,
			};
			continue;
		}

		// 若退出引用块，视为当前引用内围栏异常中断
		if (quoteDepth < open.quoteDepth) {
			open = null;
			continue;
		}

		const closeMatch = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(rest);
		if (
			closeMatch &&
			quoteDepth === open.quoteDepth &&
			closeMatch[1][0] === open.fenceChar &&
			closeMatch[1].length >= open.fenceLength
		) {
			const lineCount = Math.max(0, lineNo - open.startLine - 1);
			if (lineCount > 0 && !isSkippedLanguage(open.language)) {
				blocks.push({
					startLine: open.startLine,
					endLine: lineNo,
					contentStartLine: open.startLine + 1,
					contentEndLine: lineNo - 1,
					lineCount,
					from: open.from,
					to: line.to,
					language: open.language,
					quoteDepth: open.quoteDepth,
				});
			}
			open = null;
		}
	}

	return blocks;
}

/** 抽取单个围栏代码块的正文行（供 Live Preview 缩略图与悬停预览使用）。 */
export function extractBlockLines(doc: LineDocument, block: FencedCodeBlock): string {
	if (block.lineCount <= 0) return "";
	const lines: string[] = [];
	for (let lineNo = block.contentStartLine; lineNo <= block.contentEndLine; lineNo++) {
		const raw = doc.line(lineNo).text;
		lines.push(block.quoteDepth > 0 ? stripQuotePrefix(raw).rest : raw);
	}
	return lines.join("\n");
}
