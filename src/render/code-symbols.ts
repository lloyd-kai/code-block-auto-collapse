import { safeRegex } from "../util/helpers";

/** 缩略图与结构大纲中的符号分类。 */
export type CodeSymbolKind = "class" | "function" | "marker";

/** 面向结构大纲的三行极简文档（功能、参数、返回值）。 */
export interface CodeSymbolDoc {
	/** 功能摘要（首句描述）。 */
	readonly summary: string;
	/** 参数 / 核心属性简述（优先取注释中的 Args/Attributes/@param，其次回退签名）。 */
	readonly params: string;
	/** 返回值简述（优先取注释中的 Returns/@returns，其次回退返回类型标注）。 */
	readonly returns: string;
}

/** 从源码中提取出的单个结构标记（行号为 0-based）。 */
export interface CodeSymbol {
	readonly line: number;
	readonly kind: CodeSymbolKind;
	/** 纯标识符或清理后的标题文本。 */
	readonly name: string;
	/** 显示在缩略图与面包屑上的简短标签。 */
	readonly label: string;
	/** 细分关键字（如 class / interface / struct / enum / fn / MARK）。 */
	readonly badge: string;
	/** 提取出的 Google 风格 / JSDoc / 上方注释首句摘要（等同于 doc.summary）。 */
	readonly description: string;
	/** 三行结构化文档（功能 / 参数 / 返回值），供 CodeGlance 视图大纲展示。 */
	readonly doc: CodeSymbolDoc;
}

export interface CollectSymbolsOptions {
	readonly enableMarkers: boolean;
	readonly markerRegex: string;
	readonly showClassLabels: boolean;
	readonly showFunctionLabels: boolean;
}

export const EMPTY_SYMBOLS: readonly CodeSymbol[] = [];
const EMPTY_DOC: CodeSymbolDoc = { summary: "", params: "", returns: "" };

/** 缩略图与大纲共用的类/接口/结构体/枚举声明匹配（覆盖 TS/JS/Java/Kotlin/C#/C++/Py/Go/Rust/Swift/PHP）。 */
const CLASS_PATTERNS: ReadonlyArray<{ readonly re: RegExp; readonly badge?: string }> = [
	{
		re: /^\s*(?:(?:export|default|public|private|protected|internal|abstract|final|sealed|open|static|data|partial|unsafe|readonly|declare|async)\s+)*(class|interface|struct|enum|trait|protocol|namespace|record)\s+([A-Za-z_$][\w$]*)/,
	},
	{
		re: /^\s*type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/,
		badge: "go-type",
	},
	{
		re: /^\s*(?:pub(?:\([^)]*\))?\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*\s+for\s+)?([A-Za-z_]\w*)/,
		badge: "impl",
	},
];

/** 常见语言函数/方法声明匹配。 */
const FUNCTION_PATTERNS: ReadonlyArray<RegExp> = [
	/^\s*(?:(?:export|default|public|private|protected|static|async|declare|override)\s+)*function\s*\*?\s+([A-Za-z_$][\w$]*)\s*[<(]/,
	/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
	/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[([<]/,
	/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]/,
	/^\s*(?:(?:public|private|protected|internal|override|static|async|final|virtual|suspend)\s+)+(?:(?:[\w$<>,[\]?]+\s+))?([A-Za-z_$][\w$]*)\s*[<(][^)]*\)\s*(?::\s*[\w$<>,[\]?|&\s]+)?\s*[{=]/,
];

const CONTROL_KEYWORDS = new Set([
	"if",
	"else",
	"for",
	"while",
	"switch",
	"catch",
	"return",
	"throw",
	"new",
	"delete",
	"typeof",
	"void",
	"case",
	"do",
	"try",
	"super",
	"constructor",
	"get",
	"set",
]);

/** Google 风格注释里的节标题（Args / Returns / Raises / Note 等）。 */
const GOOGLE_SECTION_RE =
	/^(Args|Arguments|Parameters|Params|Returns|Return|Yields|Raises|Throws|Attributes|Note|Notes|Example|Examples|Todo|Warning|Warnings|See Also)\s*:(.*)$/i;

/** 声明上方的装饰器 / 属性注解行（查找注释时向上越过它们）。 */
const DECORATOR_LINE_RE = /^\s*(?:@[A-Za-z_][\w$.]*(?:\([^)]*\))?|#\[[^\]]+\]|\[[A-Za-z_][\w$.]*(?:\([^)]*\))?\])\s*$/;

const MAX_FIELD_LENGTH = 88;

function normalizeText(raw: string): string {
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (!cleaned) return "";
	return cleaned.length > MAX_FIELD_LENGTH ? `${cleaned.slice(0, MAX_FIELD_LENGTH - 1)}…` : cleaned;
}

function cleanMarkerText(line: string): string {
	const stripped = line
		.trim()
		.replace(/^(?:\/\/+|\/\*+|#+|--+|<!--)\s*/, "")
		.replace(/(?:\*\/|-->)\s*$/, "")
		.replace(/^MARK:\s*(?:-\s*)?/i, "")
		.replace(/^#?(?:end)?region\b\s*/i, "")
		.trim();
	return stripped.length > 0 ? stripped : line.trim();
}

/**
 * 解析一段已经剥离注释定界符的文档行（兼容 Google 风格节头 + JSDoc/Javadoc `@param`/`@returns`）。
 */
function parseStructuredDocLines(docLines: readonly string[]): CodeSymbolDoc {
	const summaryParts: string[] = [];
	const paramParts: string[] = [];
	const returnParts: string[] = [];

	type Section = "summary" | "params" | "returns" | "other";
	let section: Section = "summary";

	for (const rawLine of docLines) {
		const trimmed = rawLine.trim();
		if (trimmed.length === 0) {
			if (section === "summary" && summaryParts.length > 0) section = "other";
			continue;
		}

		// JSDoc / Javadoc 标签：@param / @arg / @property / @returns / @return
		const jsdocTag = /^@(param|arg|argument|property|prop|field|returns?|yields?)\b\s*(.*)$/i.exec(trimmed);
		if (jsdocTag) {
			const tagName = jsdocTag[1].toLowerCase();
			let body = jsdocTag[2].trim();
			// 去掉 JSDoc 的 {Type} 类型包裹
			body = body.replace(/^\{[^}]+\}\s*/, "").trim();
			if (tagName.startsWith("return") || tagName.startsWith("yield")) {
				section = "returns";
				if (body) returnParts.push(body);
			} else {
				section = "params";
				// 统一写成 `name: desc` 形式
				const paramMatch = /^\[?([A-Za-z_$][\w$.]*)(?:=[^\]]+)?\]?\s*(?:[-–—:]\s*)?(.*)$/.exec(body);
				if (paramMatch) {
					const [, name, desc] = paramMatch;
					paramParts.push(desc ? `${name}: ${desc}` : name);
				} else if (body) {
					paramParts.push(body);
				}
			}
			continue;
		}

		if (trimmed.startsWith("@")) {
			section = "other";
			continue;
		}

		// Google 风格节标题：Args: / Attributes: / Returns: / Raises: 等
		const googleHeader = GOOGLE_SECTION_RE.exec(trimmed);
		if (googleHeader) {
			const headerName = googleHeader[1].toLowerCase();
			const inlineRest = googleHeader[2].trim();
			if (
				headerName === "args" ||
				headerName === "arguments" ||
				headerName === "parameters" ||
				headerName === "params" ||
				headerName === "attributes"
			) {
				section = "params";
				if (inlineRest) paramParts.push(inlineRest);
			} else if (headerName === "returns" || headerName === "return" || headerName === "yields") {
				section = "returns";
				if (inlineRest) returnParts.push(inlineRest);
			} else {
				section = "other";
			}
			continue;
		}

		if (section === "summary") {
			summaryParts.push(trimmed);
		} else if (section === "params") {
			// Google 风格条目如 `order_id (str): 唯一订单号。` -> `order_id: 唯一订单号。`
			const itemMatch = /^([A-Za-z_*$][\w$.]*)(?:\s*\([^)]*\))?\s*:\s*(.*)$/.exec(trimmed);
			if (itemMatch) {
				const [, name, desc] = itemMatch;
				paramParts.push(desc ? `${name}: ${desc}` : name);
			} else if (paramParts.length > 0) {
				// 续行拼到上一条参数，保持单条完整
				paramParts[paramParts.length - 1] = `${paramParts[paramParts.length - 1]} ${trimmed}`;
			} else {
				paramParts.push(trimmed);
			}
		} else if (section === "returns") {
			// 去掉 Google 风格返回值前缀的类型行（如 `int: ...` 或 `bool:`）
			const cleanedReturn = trimmed.replace(/^[A-Za-z_][\w[\], |.?<>]*:\s*/, "");
			returnParts.push(cleanedReturn || trimmed);
		}
	}

	return {
		summary: normalizeText(summaryParts.join(" ")),
		params: normalizeText(paramParts.slice(0, 4).join("；")),
		returns: normalizeText(returnParts.join(" ")),
	};
}

/**
 * 提取紧跟在 Python 类/函数声明下方的 Google 风格 docstring 结构化文档。
 */
function extractPythonDocstring(lines: readonly string[], declLine: number): CodeSymbolDoc | null {
	const decl = lines[declLine];
	if (!/^\s*(?:async\s+)?(?:class|def)\b/.test(decl) || decl.includes("{")) return null;

	let bodyStart = declLine + 1;
	if (!/:\s*(?:#.*)?$/.test(decl)) {
		let foundColon = false;
		const limit = Math.min(lines.length - 1, declLine + 6);
		for (let i = declLine + 1; i <= limit; i++) {
			const probe = lines[i];
			if (probe.includes("{") || probe.includes("}") || /^\s*(?:async\s+)?(?:class|def)\b/.test(probe)) {
				return null;
			}
			if (/:\s*(?:#.*)?$/.test(probe)) {
				bodyStart = i + 1;
				foundColon = true;
				break;
			}
		}
		if (!foundColon) return null;
	}

	while (bodyStart < lines.length && lines[bodyStart].trim().length === 0) bodyStart++;
	if (bodyStart >= lines.length) return null;

	const firstLine = lines[bodyStart].trim();
	const openMatch = /^(?:[rRuUfFbB]{0,2})("""|''')([\s\S]*)$/.exec(firstLine);
	if (!openMatch) return null;

	const quote = openMatch[1];
	const afterOpen = openMatch[2];
	const closeOnFirst = afterOpen.indexOf(quote);
	if (closeOnFirst !== -1) {
		return parseStructuredDocLines([afterOpen.slice(0, closeOnFirst)]);
	}

	const collected: string[] = [];
	if (afterOpen.trim().length > 0) collected.push(afterOpen);
	const maxProbe = Math.min(lines.length - 1, bodyStart + 30);
	for (let i = bodyStart + 1; i <= maxProbe; i++) {
		const raw = lines[i];
		const closeIdx = raw.indexOf(quote);
		if (closeIdx !== -1) {
			const beforeClose = raw.slice(0, closeIdx);
			if (beforeClose.trim().length > 0) collected.push(beforeClose);
			break;
		}
		collected.push(raw);
	}
	return parseStructuredDocLines(collected);
}

/**
 * 提取声明上方的块注释（JSDoc / Javadoc / C++）或连续单行注释（///、//、#）结构化文档。
 */
function extractLeadingDocComment(lines: readonly string[], declLine: number): CodeSymbolDoc | null {
	let probe = declLine - 1;
	let skippedBlank = false;
	while (probe >= 0) {
		const trimmed = lines[probe].trim();
		if (trimmed.length === 0) {
			if (skippedBlank) return null;
			skippedBlank = true;
			probe--;
			continue;
		}
		if (DECORATOR_LINE_RE.test(trimmed)) {
			probe--;
			continue;
		}
		break;
	}
	if (probe < 0) return null;

	const lastCommentLine = lines[probe].trim();

	// 1. 块注释：/** ... */ 或 /* ... */
	if (lastCommentLine.endsWith("*/")) {
		let start = probe;
		const minStart = Math.max(0, probe - 40);
		while (start >= minStart && !lines[start].includes("/*")) start--;
		if (start < minStart || !lines[start].includes("/*")) return null;

		const docLines: string[] = [];
		for (let i = start; i <= probe; i++) {
			let text = lines[i].trim();
			if (i === start) text = text.replace(/^\/\*+\s*/, "");
			if (i === probe) text = text.replace(/\*+\/\s*$/, "");
			text = text.replace(/^\*+\s?/, "");
			docLines.push(text);
		}
		return parseStructuredDocLines(docLines);
	}

	// 2. 连续单行注释：///、//、#
	const singleMatch = /^(\/\/\/|\/\/|#)\s?(.*)$/.exec(lastCommentLine);
	if (singleMatch) {
		const prefix = singleMatch[1];
		let start = probe;
		const minStart = Math.max(0, probe - 25);
		while (start > minStart) {
			const prev = lines[start - 1].trim();
			if (!prev.startsWith(prefix)) break;
			start--;
		}
		const docLines: string[] = [];
		for (let i = start; i <= probe; i++) {
			const text = lines[i].trim().slice(prefix.length).trim();
			if (/^(?:MARK:|#?region\b)/i.test(text)) continue;
			docLines.push(text);
		}
		return parseStructuredDocLines(docLines);
	}

	return null;
}

/** 从函数声明签名回退提取形参列表与返回类型（当注释未手写参数或返回值时）。 */
function extractFunctionSignatureFallback(
	lines: readonly string[],
	declLine: number
): { params: string; returns: string } {
	let joined = lines[declLine].trim();
	const maxJoin = Math.min(lines.length - 1, declLine + 4);
	for (let i = declLine + 1; i <= maxJoin && !joined.includes(")"); i++) {
		joined = `${joined} ${lines[i].trim()}`;
	}

	// Go 方法带接收者 `func (r *T) Name(params)`，跳过接收者括号
	let searchFrom = 0;
	const goRecv = /^\s*func\s*\([^)]*\)\s*/.exec(joined);
	if (goRecv) searchFrom = goRecv[0].length;

	const openParen = joined.indexOf("(", searchFrom);
	if (openParen === -1) return { params: "", returns: "" };

	let depth = 0;
	let closeParen = -1;
	for (let i = openParen; i < joined.length; i++) {
		if (joined[i] === "(") depth++;
		else if (joined[i] === ")") {
			depth--;
			if (depth === 0) {
				closeParen = i;
				break;
			}
		}
	}
	if (closeParen === -1) return { params: "", returns: "" };

	const rawParams = joined
		.slice(openParen + 1, closeParen)
		.split(",")
		.map((part) => part.trim())
		.filter((part) => part.length > 0 && !/^(?:self|cls|\*args|\*\*kwargs)$/.test(part));
	const params = normalizeText(rawParams.join(", "));

	const tail = joined.slice(closeParen + 1).trim();
	let returns = "";
	// TS / Kotlin / Swift: `: ReturnType {`
	const colonRet = /^:\s*([^{=]+?)(?:\s*[{=]|$)/.exec(tail);
	// Python / Rust / C++: `-> ReturnType:` 或 `-> ReturnType {`
	const arrowRet = /^->\s*([^{:=]+?)(?:\s*[{:=]|$)/.exec(tail);
	// Go: `func foo() (string, error) {` 或 `func foo() int {`
	const goRet = /^\s*func\b/.test(joined) ? /^([^{]+?)\s*\{/.exec(tail) : null;

	if (arrowRet) returns = normalizeText(arrowRet[1]);
	else if (colonRet) returns = normalizeText(colonRet[1]);
	else if (goRet) returns = normalizeText(goRet[1]);

	return { params, returns };
}

/** 从 class / interface / struct 声明及紧邻构造函数/字段回退提取参数与契约信息。 */
function extractClassSignatureFallback(
	lines: readonly string[],
	declLine: number,
	badge: string
): { params: string; returns: string } {
	const decl = lines[declLine];
	let params = "";
	let returns = "";

	// 继承 / 实现关系作为类型产出说明兜底
	const inheritMatch = /\b(extends|implements)\s+([^{:]+)/.exec(decl);
	if (inheritMatch) {
		returns = normalizeText(`${inheritMatch[1]} ${inheritMatch[2].trim()}`);
	}

	// 扫描类/接口前 14 行，优先找 constructor(...) / __init__(...) 或接口属性字段
	const limit = Math.min(lines.length - 1, declLine + 14);
	const fieldNames: string[] = [];
	for (let i = declLine + 1; i <= limit; i++) {
		const trimmed = lines[i].trim();
		if (trimmed === "}" || /^\s*(?:export\s+)?(?:class|interface|struct|enum)\b/.test(lines[i])) break;

		const ctorMatch = /^(?:(?:public|private|protected)\s+)?constructor\s*\(([^)]*)\)/.exec(trimmed);
		if (ctorMatch) {
			const cleaned = ctorMatch[1]
				.replace(/\b(?:private|public|protected|readonly)\s+/g, "")
				.trim();
			if (cleaned) {
				params = normalizeText(cleaned);
				break;
			}
		}

		const pyInit = /^def\s+__init__\s*\(([^)]*)\)/.exec(trimmed);
		if (pyInit) {
			const cleaned = pyInit[1]
				.split(",")
				.map((s) => s.trim())
				.filter((s) => s.length > 0 && s !== "self" && s !== "cls")
				.join(", ");
			if (cleaned) {
				params = normalizeText(cleaned);
				break;
			}
		}

		if (badge === "interface" || badge === "struct" || badge === "record") {
			const fieldMatch = /^(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*:\s*([^;=]+)/.exec(trimmed);
			if (fieldMatch && !trimmed.includes("(")) {
				fieldNames.push(`${fieldMatch[1]}: ${fieldMatch[2].trim()}`);
				if (fieldNames.length >= 3) break;
			}
		}
	}

	if (!params && fieldNames.length > 0) {
		params = normalizeText(fieldNames.join(", "));
	}
	return { params, returns };
}

function extractSymbolDoc(
	lines: readonly string[],
	declLine: number,
	kind: "class" | "function",
	badge: string
): CodeSymbolDoc {
	const rawDoc = extractPythonDocstring(lines, declLine) ?? extractLeadingDocComment(lines, declLine) ?? EMPTY_DOC;
	const fallback =
		kind === "function"
			? extractFunctionSignatureFallback(lines, declLine)
			: extractClassSignatureFallback(lines, declLine, badge);
	return {
		summary: rawDoc.summary,
		params: rawDoc.params || fallback.params,
		returns: rawDoc.returns || fallback.returns,
	};
}

function matchClassSymbol(lines: readonly string[], lineIndex: number): CodeSymbol | null {
	const line = lines[lineIndex];
	if (/^\s*(?:\/\/|\/\*|\*|#(?![a-z])|--)/.test(line)) return null;
	for (const { re, badge } of CLASS_PATTERNS) {
		const match = re.exec(line);
		if (!match) continue;
		const kindWord = badge === "go-type" ? match[2] : badge === "impl" ? "impl" : match[1];
		const name = badge === "go-type" || badge === "impl" ? match[1] : match[2];
		const doc = extractSymbolDoc(lines, lineIndex, "class", kindWord);
		return {
			line: lineIndex,
			kind: "class",
			name,
			badge: kindWord,
			label: `${kindWord} ${name}`,
			description: doc.summary,
			doc,
		};
	}
	return null;
}

function matchFunctionSymbol(lines: readonly string[], lineIndex: number): CodeSymbol | null {
	const line = lines[lineIndex];
	if (/^\s*(?:\/\/|\/\*|\*|#|--)/.test(line)) return null;
	for (const re of FUNCTION_PATTERNS) {
		const match = re.exec(line);
		if (!match) continue;
		const name = match[1];
		if (!name || CONTROL_KEYWORDS.has(name)) continue;
		const doc = extractSymbolDoc(lines, lineIndex, "function", "fn");
		return {
			line: lineIndex,
			kind: "function",
			name,
			badge: "fn",
			label: `fn ${name}`,
			description: doc.summary,
			doc,
		};
	}
	return null;
}

/**
 * 从代码行中提取分类符号（MARK/region、Class/Interface/Struct/Enum、Function/Method）
 * 及其三行结构化注释文档（功能 / 参数 / 返回值）。
 *
 * 同一行最多产出一个最高优先级符号：marker > class > function。
 */
export function collectCodeSymbols(
	lines: readonly string[],
	options: CollectSymbolsOptions
): readonly CodeSymbol[] {
	const { enableMarkers, markerRegex, showClassLabels, showFunctionLabels } = options;
	if (!enableMarkers && !showClassLabels && !showFunctionLabels) return EMPTY_SYMBOLS;

	const markerPattern = enableMarkers ? safeRegex(markerRegex) : null;
	const symbols: CodeSymbol[] = [];

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		if (line.trim().length === 0) continue;

		if (markerPattern) {
			markerPattern.lastIndex = 0;
			if (markerPattern.test(line)) {
				const clean = cleanMarkerText(line);
				symbols.push({
					line: index,
					kind: "marker",
					name: clean,
					badge: "MARK",
					label: clean,
					description: "",
					doc: EMPTY_DOC,
				});
				continue;
			}
		}

		if (showClassLabels) {
			const cls = matchClassSymbol(lines, index);
			if (cls) {
				symbols.push(cls);
				continue;
			}
		}

		if (showFunctionLabels) {
			const fn = matchFunctionSymbol(lines, index);
			if (fn) symbols.push(fn);
		}
	}

	return symbols.length > 0 ? symbols : EMPTY_SYMBOLS;
}
