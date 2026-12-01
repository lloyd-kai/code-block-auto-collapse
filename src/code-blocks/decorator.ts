import { CodeBlockView, type CodeBlockHost } from "./code-block-view";
import { countLines } from "../util/text";

/** 阅读视图里 frontmatter / 属性面板的容器，这些位置的 `<pre>` 不是代码块。 */
const METADATA_SELECTOR = ".metadata-container, .frontmatter, .cm-hmd-frontmatter, [data-property-key]";

/** 由图表、公式或第三方插件接管渲染的特殊容器，不应被当作普通代码块折叠。 */
const SKIPPED_CONTAINER_SELECTOR = ".mermaid, .block-language-mermaid, .block-language-dataview, .block-language-dataviewjs, .math-block";

/** 已包装的代码块标记，避免重复包装。 */
const WRAPPER_CLASS = "code-block-auto-collapse";

function isMetadata(pre: HTMLElement): boolean {
	return Boolean(pre.closest(METADATA_SELECTOR));
}

function isSpecialRenderedBlock(pre: HTMLElement): boolean {
	if (pre.classList.contains("language-mermaid") || pre.classList.contains("frontmatter")) return true;
	if (pre.closest(SKIPPED_CONTAINER_SELECTOR)) return true;
	// 已经被其他插件替换为 SVG/Canvas 图表的 pre 不应折叠
	if (!pre.querySelector("code") && Boolean(pre.querySelector("svg, canvas"))) return true;
	return false;
}

/**
 * 扫描渲染结果并把符合条件的代码块包装成可折叠视图。
 *
 * 只操作当前渲染片段的 DOM，不修改 Markdown 源文件；后处理器可能对同一区域
 * 重复触发，因此需要判断是否已经包装过。
 */
export function decorateCodeBlocks(root: HTMLElement, host: CodeBlockHost): CodeBlockView[] {
	const settings = host.settings;
	const views: CodeBlockView[] = [];
	const blocks = Array.from(root.querySelectorAll<HTMLElement>("pre"));
	for (const pre of blocks) {
		if (pre.parentElement?.classList.contains(WRAPPER_CLASS)) continue;
		if (isMetadata(pre) || isSpecialRenderedBlock(pre)) continue;
		const code = pre.querySelector<HTMLElement>("code") ?? pre;
		const text = code.textContent ?? "";
		const lineCount = countLines(text);
		// 既不需要折叠也不需要缩略图时保持原样
		if (lineCount < settings.minimumLines && lineCount < settings.minimapMinLines) continue;
		views.push(new CodeBlockView(host, pre, code, text, lineCount));
	}
	return views;
}
