import { App, Modal } from "obsidian";
import { t, tf } from "../i18n";
import { computeGeometry, docYOfLine, lineAtDocY, type MinimapGeometry } from "../minimap/geometry";
import { WheelSteps } from "../platform/wheel-steps";
import { CodeLens } from "../preview/code-lens";
import { collectCodeSymbols, type CodeSymbol, type CodeSymbolKind } from "../render/code-symbols";
import { EMPTY_MARKERS, renderMinimap } from "../render/minimap-renderer";
import {
	collectLexicalRuns,
	collectTokenRuns,
	createColorLookup,
	readPalette,
	type ColorLookup,
	type ColorRuns,
} from "../render/syntax-colors";
import { MINIMAP_WIDTH_RANGE, type CodeBlockSettings } from "../settings";
import type { EditorSizeMode } from "../types";
import { withAlpha } from "../util/color";
import { clamp, computedStyle, maxScrollTop, throttleFrame, type Cancellable } from "../util/helpers";
import { parseCodeText } from "../util/text";

export interface CodeFocusRequest {
	readonly text: string;
	readonly language: string;
	readonly sourceCodeEl?: HTMLElement;
	readonly initialLine?: number;
}

export interface CodeFocusHost {
	readonly settings: CodeBlockSettings;
	requestMinimapWidth(width: number, persist: boolean): void;
}

type OutlineFilter = "all" | CodeSymbolKind;

interface DragState {
	pointerId: number;
	startY: number;
	startScroll: number;
}

interface ResizeState {
	pointerId: number;
	startX: number;
	startWidth: number;
	lastWidth: number;
}

const VIRTUAL_OVERSCAN = 12;
const FALLBACK_ROW_HEIGHT = 22;
const LENS_DELAY = 350;
const RESIZE_GUTTER = 7;
/** 超过该行数时在聚焦视图直接走纯文本词法高亮，避免遍历数万个 DOM token 节点拖慢打开速度。 */
const TOKEN_DOM_SCAN_LIMIT = 1500;
const EMPTY_RUNS: ColorRuns = { starts: new Int32Array(0), ends: new Int32Array(0), colors: [] };

/**
 * IDEA CodeGlance 风格的全高代码聚焦视图。
 *
 * 布局：顶部工具栏（语言/行数/当前类面包屑/搜索/模式切换）+
 * 左侧可折叠结构大纲（Class / MARK / Function）+
 * 主区虚拟滚动高亮代码 + 右侧全高 CodeGlance 缩略图。
 */
export class CodeFocusModal extends Modal {
	private readonly host: CodeFocusHost;
	private readonly request: CodeFocusRequest;

	private readonly lines: readonly string[];
	private readonly lineOffsets: readonly number[];
	private readonly lineWidths: readonly number[];
	private readonly maxColumns: number;
	/** 全部结构符号（供大纲与面包屑使用，始终包含 class + marker + function）。 */
	private readonly allSymbols: readonly CodeSymbol[];
	/** 缩略图上显示的符号（受设置控制，但至少包含 class 与 marker 便于导航）。 */
	private readonly minimapSymbols: readonly CodeSymbol[];

	private ownerWindow: Window = window;
	private resizeObserver: ResizeObserver | null = null;
	private syncFrame: Cancellable | null = null;
	private renderFrame: Cancellable | null = null;
	private wheelSteps = new WheelSteps();

	private outlineVisible: boolean;
	private outlineFilter: OutlineFilter = "all";
	private minimapMode: EditorSizeMode;
	private minimapWidth: number;
	private rowHeight = FALLBACK_ROW_HEIGHT;
	private flashLine = -1;
	private flashTimer: number | null = null;
	private copyTimer: number | null = null;
	private activeSymbolLine = -1;
	/** 当前在左侧大纲中被点击展开三行详情的符号行号（-1 表示全部收起，默认仅显示类别+名字）。 */
	private expandedOutlineLine = -1;

	private searchQuery = "";
	private searchMatches: number[] = [];
	private searchIndex = -1;

	private colorRuns: ColorRuns = EMPTY_RUNS;
	private lookup: ColorLookup | null = null;
	private fallbackTextColor = "#cccccc";
	private symbolColors: Partial<Record<CodeSymbolKind, string>> = {};
	private codeFontFamily = "monospace";

	private geometry: MinimapGeometry;
	private representatives = new Int32Array(0);
	private rowsLinesPerRow = 0;
	private lastDrawKey = "";
	private lastRenderedRange = "";
	private readonly renderedRows = new Map<number, HTMLElement>();
	private renderedSearchQuery = "";
	private renderedRowHeight = 0;
	private prevFlashLine = -1;
	private prevActiveMatchLine = -1;

	private bodyEl: HTMLElement | null = null;
	private breadcrumbEl: HTMLElement | null = null;
	private outlineListEl: HTMLElement | null = null;
	private outlineBtnEl: HTMLButtonElement | null = null;
	private modeBtnEl: HTMLButtonElement | null = null;
	private searchInputEl: HTMLInputElement | null = null;
	private searchCountEl: HTMLElement | null = null;
	private scrollerEl: HTMLElement | null = null;
	private spacerEl: HTMLElement | null = null;
	private rowsEl: HTMLElement | null = null;
	private minimapWrapEl: HTMLElement | null = null;
	private minimapEl: HTMLElement | null = null;
	private canvasEl: HTMLCanvasElement | null = null;
	private viewportEl: HTMLElement | null = null;
	private lens: CodeLens | null = null;

	private lensTimer: number | null = null;
	private lensTargetLine = 0;
	private lensAnchorY = 0;
	private drag: DragState | null = null;
	private resize: ResizeState | null = null;
	private pendingJump: number | null = null;

	constructor(app: App, host: CodeFocusHost, request: CodeFocusRequest) {
		super(app);
		this.host = host;
		this.request = request;

		const parsed = parseCodeText(request.text);
		this.lines = parsed.lines;
		this.lineOffsets = parsed.lineOffsets;
		this.lineWidths = parsed.lineWidths;
		this.maxColumns = parsed.maxColumns;

		const settings = host.settings;
		this.allSymbols = collectCodeSymbols(this.lines, {
			enableMarkers: true,
			markerRegex: settings.markerRegex,
			showClassLabels: true,
			showFunctionLabels: true,
		});
		this.minimapSymbols = collectCodeSymbols(this.lines, {
			enableMarkers: settings.enableMarkers,
			markerRegex: settings.markerRegex,
			showClassLabels: settings.showClassLabels,
			showFunctionLabels: settings.showFunctionLabels,
		});
		this.outlineVisible = this.allSymbols.length > 0;
		this.minimapMode = settings.editorSize;
		this.minimapWidth = clamp(Math.max(140, settings.minimapWidth), MINIMAP_WIDTH_RANGE[0], MINIMAP_WIDTH_RANGE[1]);

		this.geometry = computeGeometry({
			lineCount: this.lines.length,
			lineHeight: FALLBACK_ROW_HEIGHT,
			pixelsPerLine: settings.pixelsPerLine,
			mode: this.minimapMode,
			maxHeight: 600,
			blockHeight: Math.max(FALLBACK_ROW_HEIGHT, this.lines.length * FALLBACK_ROW_HEIGHT),
			visibleTop: 0,
			visibleHeight: 600,
			forceFit: false,
		});
	}

	onOpen(): void {
		const { modalEl, contentEl } = this;
		this.ownerWindow = modalEl.ownerDocument.defaultView ?? window;
		modalEl.addClass("cbac-focus-modal");
		contentEl.empty();
		contentEl.addClass("cbac-focus-content");

		this.buildHeader(contentEl);
		this.buildBody(contentEl);
		this.initColorData();
		this.renderOutline();

		this.syncFrame = throttleFrame(() => this.syncAll(), this.ownerWindow);
		this.renderFrame = throttleFrame(() => this.drawMinimap(), this.ownerWindow);

		const ResizeObserverCtor = (
			this.ownerWindow as Window & { ResizeObserver?: typeof ResizeObserver }
		).ResizeObserver;
		this.resizeObserver =
			typeof ResizeObserverCtor === "function"
				? new ResizeObserverCtor(() => this.syncFrame?.())
				: null;
		if (this.scrollerEl) this.resizeObserver?.observe(this.scrollerEl);
		if (this.minimapWrapEl) this.resizeObserver?.observe(this.minimapWrapEl);

		modalEl.addEventListener("keydown", this.onModalKeyDown);

		// 首帧挂载后测量行高并定位初始行
		this.ownerWindow.requestAnimationFrame(() => {
			this.measureRowHeight();
			this.syncAll();
			if (this.request.initialLine !== undefined && this.request.initialLine > 0) {
				this.jumpToLine(this.request.initialLine, false);
			}
		});
	}

	onClose(): void {
		// 先立刻从渲染树隐藏弹窗，再释放节点与观察器，避免退出时触发整页大面积同步重排
		this.modalEl.addClass("is-closing");
		this.cancelInteraction();
		this.clearLensTimer();
		if (this.flashTimer !== null) {
			this.ownerWindow.clearTimeout(this.flashTimer);
			this.flashTimer = null;
		}
		if (this.copyTimer !== null) {
			this.ownerWindow.clearTimeout(this.copyTimer);
			this.copyTimer = null;
		}
		this.syncFrame?.cancel();
		this.renderFrame?.cancel();
		this.resizeObserver?.disconnect();
		this.modalEl.removeEventListener("keydown", this.onModalKeyDown);
		this.lens?.destroy();
		this.lens = null;
		this.renderedRows.clear();
		this.contentEl.empty();
	}

	private buildHeader(parent: HTMLElement): void {
		const header = parent.createDiv({ cls: "cbac-focus-header" });

		// 左侧：语言徽标 + 总行数 + 当前所在 Class/MARK 面包屑
		const meta = header.createDiv({ cls: "cbac-focus-meta" });
		const langLabel = this.request.language ? this.request.language.toUpperCase() : t("focus.plain");
		meta.createSpan({ cls: "cbac-focus-lang", text: langLabel });
		meta.createSpan({
			cls: "cbac-focus-count",
			text: tf("focus.lines", { count: this.lines.length }),
		});
		this.breadcrumbEl = meta.createSpan({ cls: "cbac-focus-breadcrumb" });

		// 中间：框内快速搜索
		const searchBox = header.createDiv({ cls: "cbac-focus-search" });
		this.searchInputEl = searchBox.createEl("input", {
			cls: "cbac-focus-search-input",
			attr: {
				type: "search",
				placeholder: t("focus.searchPlaceholder"),
				"aria-label": t("focus.searchPlaceholder"),
			},
		});
		this.searchCountEl = searchBox.createSpan({ cls: "cbac-focus-search-count" });
		this.searchInputEl.addEventListener("input", () => {
			this.updateSearch(this.searchInputEl?.value ?? "");
		});
		this.searchInputEl.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				this.stepSearch(event.shiftKey ? -1 : 1);
			}
		});

		// 右侧：工具按钮
		const actions = header.createDiv({ cls: "cbac-focus-actions" });

		this.outlineBtnEl = actions.createEl("button", {
			cls: "cbac-focus-btn",
			text: t("focus.outline"),
		});
		this.outlineBtnEl.type = "button";
		this.outlineBtnEl.classList.toggle("is-active", this.outlineVisible);
		this.outlineBtnEl.addEventListener("click", () => {
			this.outlineVisible = !this.outlineVisible;
			this.outlineBtnEl?.classList.toggle("is-active", this.outlineVisible);
			this.bodyEl?.classList.toggle("has-outline", this.outlineVisible);
			this.syncFrame?.();
		});

		this.modeBtnEl = actions.createEl("button", {
			cls: "cbac-focus-btn",
			text: this.minimapMode === "fit" ? t("focus.modeFit") : t("focus.modeProportional"),
		});
		this.modeBtnEl.type = "button";
		this.modeBtnEl.addEventListener("click", () => {
			this.minimapMode = this.minimapMode === "fit" ? "proportional" : "fit";
			if (this.modeBtnEl) {
				this.modeBtnEl.textContent =
					this.minimapMode === "fit" ? t("focus.modeFit") : t("focus.modeProportional");
			}
			this.lastDrawKey = "";
			this.syncFrame?.();
		});

		const copyBtn = actions.createEl("button", {
			cls: "cbac-focus-btn",
			text: t("focus.copy"),
		});
		copyBtn.type = "button";
		copyBtn.addEventListener("click", () => {
			void this.copyCode(copyBtn);
		});

		const closeBtn = actions.createEl("button", {
			cls: "cbac-focus-btn is-close",
			text: t("focus.close"),
		});
		closeBtn.type = "button";
		closeBtn.addEventListener("click", () => this.close());
	}

	private buildBody(parent: HTMLElement): void {
		const body = parent.createDiv({ cls: "cbac-focus-body" });
		body.classList.toggle("has-outline", this.outlineVisible);
		body.style.setProperty("--cbac-focus-minimap-width", `${this.minimapWidth}px`);
		this.bodyEl = body;

		// 1. 左侧结构大纲栏（Class / MARK / Function）
		const outline = body.createDiv({ cls: "cbac-focus-outline" });
		const filters = outline.createDiv({ cls: "cbac-focus-outline-filters" });
		const counts = {
			all: this.allSymbols.length,
			class: this.allSymbols.filter((s) => s.kind === "class").length,
			marker: this.allSymbols.filter((s) => s.kind === "marker").length,
			function: this.allSymbols.filter((s) => s.kind === "function").length,
		};
		const filterDefs: Array<{ id: OutlineFilter; label: string; count: number }> = [
			{ id: "all", label: t("focus.outlineAll"), count: counts.all },
			{ id: "class", label: t("focus.outlineClass"), count: counts.class },
			{ id: "marker", label: t("focus.outlineMarker"), count: counts.marker },
			{ id: "function", label: t("focus.outlineFunction"), count: counts.function },
		];
		for (const def of filterDefs) {
			const pill = filters.createEl("button", {
				cls: "cbac-focus-filter-pill",
				text: `${def.label} ${def.count}`,
			});
			pill.type = "button";
			pill.dataset.filter = def.id;
			pill.classList.toggle("is-active", this.outlineFilter === def.id);
			pill.addEventListener("click", () => {
				this.outlineFilter = def.id;
				for (const node of Array.from(filters.querySelectorAll(".cbac-focus-filter-pill"))) {
					node.classList.toggle("is-active", (node as HTMLElement).dataset.filter === def.id);
				}
				this.renderOutline();
			});
		}
		this.outlineListEl = outline.createDiv({ cls: "cbac-focus-outline-list" });

		// 2. 主区虚拟滚动代码阅读器
		const editorPane = body.createDiv({ cls: "cbac-focus-editor" });
		const scroller = editorPane.createDiv({ cls: "cbac-focus-scroller" });
		scroller.tabIndex = 0;
		const spacer = scroller.createDiv({ cls: "cbac-focus-spacer" });
		const rows = spacer.createDiv({ cls: "cbac-focus-rows" });
		scroller.addEventListener("scroll", () => this.syncFrame?.(), { passive: true });
		this.scrollerEl = scroller;
		this.spacerEl = spacer;
		this.rowsEl = rows;

		// 3. 右侧全高 CodeGlance 缩略图
		const minimapWrap = body.createDiv({ cls: "cbac-focus-minimap-wrap" });
		const minimap = minimapWrap.createDiv({ cls: "code-block-auto-collapse__minimap cbac-focus-minimap" });
		minimap.tabIndex = 0;
		minimap.setAttribute("role", "scrollbar");
		minimap.setAttribute("aria-orientation", "vertical");
		minimap.setAttribute("aria-label", t("minimap.ariaLabel"));
		minimap.setAttribute("aria-valuemin", "0");
		minimap.setAttribute("aria-valuemax", "100");
		const canvas = minimap.createEl("canvas", { cls: "code-block-auto-collapse__minimap-canvas" });
		const viewport = minimap.createDiv({ cls: "code-block-auto-collapse__minimap-viewport" });

		minimap.addEventListener("pointerdown", this.onPointerDown);
		minimap.addEventListener("pointermove", this.onPointerMove);
		minimap.addEventListener("pointerup", this.onPointerUp);
		minimap.addEventListener("pointercancel", this.onPointerUp);
		minimap.addEventListener("lostpointercapture", this.onPointerUp);
		minimap.addEventListener("pointerleave", this.onPointerLeave);
		minimap.addEventListener("wheel", this.onWheel, { passive: false });
		minimap.addEventListener("keydown", this.onMinimapKeyDown);

		this.minimapWrapEl = minimapWrap;
		this.minimapEl = minimap;
		this.canvasEl = canvas;
		this.viewportEl = viewport;
		this.lens = new CodeLens(minimapWrap);
	}

	private initColorData(): void {
		const sampleEl = this.request.sourceCodeEl ?? this.scrollerEl ?? this.contentEl;
		const style = computedStyle(sampleEl);
		this.fallbackTextColor = style.color || "#cccccc";
		this.codeFontFamily = style.fontFamily || "monospace";

		const palette = readPalette(sampleEl, this.fallbackTextColor);
		this.symbolColors = {
			class: palette.keyword !== this.fallbackTextColor ? palette.keyword : "#61afef",
			function: palette.function !== this.fallbackTextColor ? palette.function : palette.string,
			marker: palette.number !== this.fallbackTextColor ? palette.number : palette.keyword,
		};

		const settings = this.host.settings;
		if (settings.syntaxHighlight && this.request.sourceCodeEl && this.lines.length <= TOKEN_DOM_SCAN_LIMIT) {
			const tokenRuns = collectTokenRuns(this.request.sourceCodeEl);
			if (tokenRuns) {
				this.colorRuns = tokenRuns;
				this.lookup = createColorLookup(tokenRuns, this.fallbackTextColor);
				return;
			}
		}
		if (settings.syntaxHighlight) {
			this.colorRuns = collectLexicalRuns(this.lines, this.lineOffsets, palette);
			this.lookup = createColorLookup(this.colorRuns, palette.text);
		} else {
			this.colorRuns = EMPTY_RUNS;
			this.lookup = createColorLookup(EMPTY_RUNS, this.fallbackTextColor);
		}
	}

	private measureRowHeight(): void {
		if (!this.scrollerEl) return;
		const style = computedStyle(this.scrollerEl);
		const parsed = Number.parseFloat(style.lineHeight);
		const fontSize = Number.parseFloat(style.fontSize);
		const height =
			Number.isFinite(parsed) && parsed > 0
				? parsed
				: Number.isFinite(fontSize) && fontSize > 0
					? fontSize * 1.5
					: FALLBACK_ROW_HEIGHT;
		this.rowHeight = Math.max(16, Math.round(height));
	}

	private renderOutline(): void {
		const listEl = this.outlineListEl;
		if (!listEl) return;
		listEl.empty();

		const filtered =
			this.outlineFilter === "all"
				? this.allSymbols
				: this.allSymbols.filter((symbol) => symbol.kind === this.outlineFilter);
		if (filtered.length === 0) {
			listEl.createDiv({ cls: "cbac-focus-outline-empty", text: t("focus.outlineEmpty") });
			return;
		}
		for (const symbol of filtered) {
			const isExpanded = symbol.kind !== "marker" && this.expandedOutlineLine === symbol.line;
			const item = listEl.createEl("button", { cls: `cbac-focus-outline-item is-${symbol.kind}` });
			item.type = "button";
			item.dataset.line = String(symbol.line);
			item.classList.toggle("is-expanded", isExpanded);

			const head = item.createDiv({ cls: "cbac-focus-outline-head" });
			head.createSpan({ cls: "cbac-focus-outline-badge", text: symbol.badge });
			head.createSpan({ cls: "cbac-focus-outline-name", text: symbol.name });
			head.createSpan({ cls: "cbac-focus-outline-line", text: String(symbol.line + 1) });

			// 默认只显示「类别 + 名字」，点击后才展开宽敞的矩形详情卡片（功能 / 参数 / 返回）
			if (symbol.kind !== "marker") {
				const summary = symbol.doc.summary || t("focus.docNone");
				const params = symbol.doc.params || t("focus.docNone");
				const returns = symbol.doc.returns || (symbol.kind === "class" ? symbol.badge : t("focus.docNone"));
				item.title = `${symbol.label}\n${t("focus.docSummary")}: ${summary}\n${t("focus.docParams")}: ${params}\n${t("focus.docReturns")}: ${returns}`;

				if (isExpanded) {
					const docBox = item.createDiv({ cls: "cbac-focus-outline-doc" });
					const rows: Array<[string, string, boolean]> = [
						[t("focus.docSummary"), summary, !symbol.doc.summary],
						[t("focus.docParams"), params, !symbol.doc.params],
						[t("focus.docReturns"), returns, !symbol.doc.returns && symbol.kind !== "class"],
					];
					for (const [keyLabel, valueText, muted] of rows) {
						const rowEl = docBox.createDiv({ cls: "cbac-focus-outline-doc-row" });
						rowEl.createSpan({ cls: "cbac-focus-outline-doc-key", text: keyLabel });
						const valEl = rowEl.createSpan({ cls: "cbac-focus-outline-doc-val", text: valueText });
						if (muted) valEl.addClass("is-muted");
					}
				}
			} else {
				item.title = symbol.label;
			}

			item.addEventListener("click", () => {
				if (symbol.kind !== "marker") {
					this.expandedOutlineLine = this.expandedOutlineLine === symbol.line ? -1 : symbol.line;
					this.renderOutline();
				}
				this.jumpToLine(symbol.line, true);
			});
		}
		this.highlightActiveSymbol();
	}

	private syncAll(): void {
		const scroller = this.scrollerEl;
		const spacer = this.spacerEl;
		const minimapWrap = this.minimapWrapEl;
		const minimapEl = this.minimapEl;
		const viewportEl = this.viewportEl;
		if (!scroller || !spacer || !minimapWrap || !minimapEl || !viewportEl) return;

		const totalHeight = Math.max(this.rowHeight, this.lines.length * this.rowHeight);
		spacer.style.height = `${totalHeight}px`;

		const viewHeight = scroller.clientHeight || 500;
		const scrollTop = clamp(scroller.scrollTop, 0, Math.max(0, totalHeight - viewHeight));

		this.renderVisibleLines(scrollTop, viewHeight);
		this.updateBreadcrumb(Math.floor((scrollTop + this.rowHeight) / this.rowHeight));

		const settings = this.host.settings;
		const minimapHeight = Math.max(160, minimapWrap.clientHeight || viewHeight);
		this.geometry = computeGeometry({
			lineCount: this.lines.length,
			lineHeight: this.rowHeight,
			pixelsPerLine: settings.pixelsPerLine,
			mode: this.minimapMode,
			maxHeight: minimapHeight,
			blockHeight: totalHeight,
			visibleTop: scrollTop,
			visibleHeight: viewHeight,
			forceFit: false,
		});
		this.ensureRows();

		const canvasHeight = this.geometry.canvasHeight;
		minimapEl.style.height = `${Math.round(canvasHeight)}px`;
		const viewportHeight = this.geometry.viewportHeight;
		const viewportTop = clamp(
			this.geometry.viewportStart - this.geometry.windowStart,
			0,
			Math.max(0, canvasHeight - viewportHeight)
		);
		viewportEl.style.height = `${viewportHeight}px`;
		viewportEl.style.top = `${Math.round(viewportTop)}px`;
		viewportEl.style.setProperty("--cbac-viewport-color", withAlpha(settings.viewportColor, 0.22));
		viewportEl.style.setProperty("--cbac-viewport-color-strong", withAlpha(settings.viewportColor, 0.38));
		viewportEl.style.setProperty("--cbac-viewport-border", settings.viewportBorderColor);
		viewportEl.style.setProperty("--cbac-viewport-border-width", `${settings.viewportBorderThickness}px`);

		const scrollable = Math.max(1, this.geometry.documentHeight - viewportHeight);
		const progress = this.geometry.documentHeight > viewportHeight ? this.geometry.viewportStart / scrollable : 0;
		minimapEl.setAttribute("aria-valuenow", String(Math.round(clamp(progress, 0, 1) * 100)));

		this.renderFrame?.();
	}

	private renderVisibleLines(scrollTop: number, viewHeight: number): void {
		const rowsEl = this.rowsEl;
		if (!rowsEl) return;

		const total = this.lines.length;
		const firstLine = Math.max(0, Math.floor(scrollTop / this.rowHeight) - VIRTUAL_OVERSCAN);
		const lastLine = Math.min(total - 1, Math.ceil((scrollTop + viewHeight) / this.rowHeight) + VIRTUAL_OVERSCAN);
		const activeMatchLine =
			this.searchIndex >= 0 && this.searchIndex < this.searchMatches.length
				? this.searchMatches[this.searchIndex]
				: -1;

		// 仅当搜索词或行高变化时清空重建；普通滚动只做按行增量增删，已有行 0 重建
		if (this.renderedSearchQuery !== this.searchQuery || this.renderedRowHeight !== this.rowHeight) {
			rowsEl.empty();
			this.renderedRows.clear();
			this.renderedSearchQuery = this.searchQuery;
			this.renderedRowHeight = this.rowHeight;
			this.lastRenderedRange = "";
		}

		// 轻量同步高亮状态类，无需重建行 DOM
		if (this.prevFlashLine !== this.flashLine) {
			this.renderedRows.get(this.prevFlashLine)?.removeClass("is-flash");
			this.renderedRows.get(this.flashLine)?.addClass("is-flash");
			this.prevFlashLine = this.flashLine;
		}
		if (this.prevActiveMatchLine !== activeMatchLine) {
			this.renderedRows.get(this.prevActiveMatchLine)?.removeClass("is-search-active");
			this.renderedRows.get(activeMatchLine)?.addClass("is-search-active");
			this.prevActiveMatchLine = activeMatchLine;
		}

		const rangeKey = `${firstLine}|${lastLine}`;
		if (rangeKey === this.lastRenderedRange) return;
		this.lastRenderedRange = rangeKey;

		// 移除滚出视口缓冲区的行
		for (const [lineIndex, el] of [...this.renderedRows]) {
			if (lineIndex < firstLine || lineIndex > lastLine) {
				el.remove();
				this.renderedRows.delete(lineIndex);
			}
		}

		const gutterDigits = Math.max(3, String(total).length);
		const queryLower = this.searchQuery.toLowerCase();

		// 仅新建刚滚入视口缓冲区的行
		for (let lineIndex = firstLine; lineIndex <= lastLine; lineIndex++) {
			if (this.renderedRows.has(lineIndex)) continue;
			const row = rowsEl.createDiv({ cls: "cbac-focus-line" });
			row.style.top = `${lineIndex * this.rowHeight}px`;
			row.style.height = `${this.rowHeight}px`;
			row.style.lineHeight = `${this.rowHeight}px`;
			if (lineIndex === this.flashLine) row.addClass("is-flash");
			if (lineIndex === activeMatchLine) row.addClass("is-search-active");

			const numEl = row.createSpan({ cls: "cbac-focus-line-num", text: String(lineIndex + 1) });
			numEl.style.minWidth = `${gutterDigits + 1.5}ch`;

			const textEl = row.createSpan({ cls: "cbac-focus-line-text" });
			this.appendHighlightedLine(textEl, lineIndex, queryLower);
			this.renderedRows.set(lineIndex, row);
		}
	}

	private appendHighlightedLine(target: HTMLElement, lineIndex: number, queryLower: string): void {
		const line = this.lines[lineIndex];
		if (line.length === 0) {
			target.setText(" ");
			return;
		}
		const lineStart = this.lineOffsets[lineIndex];
		const runs = this.colorRuns;
		// 二分定位第一个可能覆盖当前行的颜色区间
		let runIdx = this.findRunIndex(lineStart);
		const lineEnd = lineStart + line.length;
		const lineLower = queryLower ? line.toLowerCase() : "";

		// 按语法颜色和搜索命中分段切分文本，零 innerHTML 且完全保留主题配色
		let cursor = 0;
		while (cursor < line.length) {
			const absPos = lineStart + cursor;
			while (runIdx < runs.ends.length && runs.ends[runIdx] <= absPos) runIdx++;

			let segEnd = line.length;
			let color = "";
			if (runIdx < runs.starts.length && runs.starts[runIdx] <= absPos && absPos < runs.ends[runIdx]) {
				color = runs.colors[runIdx];
				segEnd = Math.min(line.length, runs.ends[runIdx] - lineStart);
			} else if (runIdx < runs.starts.length && runs.starts[runIdx] < lineEnd) {
				segEnd = Math.min(line.length, runs.starts[runIdx] - lineStart);
			}

			const segment = line.slice(cursor, segEnd);
			if (!queryLower) {
				if (color && color !== this.fallbackTextColor) {
					const span = target.createSpan({ text: segment });
					span.style.color = color;
				} else {
					target.appendText(segment);
				}
			} else {
				let local = 0;
				while (local < segment.length) {
					const hit = lineLower.indexOf(queryLower, cursor + local);
					if (hit === -1 || hit >= segEnd) {
						const rest = segment.slice(local);
						if (color && color !== this.fallbackTextColor) {
							const span = target.createSpan({ text: rest });
							span.style.color = color;
						} else {
							target.appendText(rest);
						}
						break;
					}
					const relHit = hit - cursor;
					if (relHit > local) {
						const before = segment.slice(local, relHit);
						if (color && color !== this.fallbackTextColor) {
							const span = target.createSpan({ text: before });
							span.style.color = color;
						} else {
							target.appendText(before);
						}
					}
					const matchEnd = Math.min(segEnd, hit + queryLower.length);
					const matched = line.slice(hit, matchEnd);
					target.createEl("mark", { cls: "cbac-focus-match", text: matched });
					local = matchEnd - cursor;
				}
			}
			cursor = segEnd;
		}
	}

	private findRunIndex(offset: number): number {
		const ends = this.colorRuns.ends;
		let lo = 0;
		let hi = ends.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (ends[mid] <= offset) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	}

	private updateBreadcrumb(topLine: number): void {
		if (!this.breadcrumbEl) return;
		let current: CodeSymbol | null = null;
		for (const symbol of this.allSymbols) {
			if (symbol.line <= topLine) current = symbol;
			else break;
		}
		const nextLine = current ? current.line : -1;
		if (nextLine === this.activeSymbolLine) return;
		this.activeSymbolLine = nextLine;
		const breadcrumbText = current
			? current.description
				? `· ${current.label} — ${current.description}`
				: `· ${current.label}`
			: "";
		this.breadcrumbEl.setText(breadcrumbText);
		this.breadcrumbEl.title = breadcrumbText;
		this.highlightActiveSymbol();
	}

	private highlightActiveSymbol(): void {
		if (!this.outlineListEl) return;
		for (const node of Array.from(this.outlineListEl.querySelectorAll(".cbac-focus-outline-item"))) {
			const line = Number((node as HTMLElement).dataset.line);
			node.classList.toggle("is-active", line === this.activeSymbolLine);
		}
	}

	private updateSearch(query: string): void {
		this.searchQuery = query.trim();
		this.searchMatches = [];
		this.searchIndex = -1;
		if (this.searchQuery.length > 0) {
			const needle = this.searchQuery.toLowerCase();
			for (let i = 0; i < this.lines.length; i++) {
				if (this.lines[i].toLowerCase().includes(needle)) this.searchMatches.push(i);
			}
		}
		if (this.searchMatches.length > 0) {
			this.searchIndex = 0;
			this.jumpToLine(this.searchMatches[0], false);
		}
		this.updateSearchCount();
		this.lastRenderedRange = "";
		this.lastDrawKey = "";
		this.syncFrame?.();
	}

	private stepSearch(delta: number): void {
		if (this.searchMatches.length === 0) return;
		this.searchIndex = (this.searchIndex + delta + this.searchMatches.length) % this.searchMatches.length;
		this.updateSearchCount();
		this.jumpToLine(this.searchMatches[this.searchIndex], true);
		this.lastRenderedRange = "";
		this.syncFrame?.();
	}

	private updateSearchCount(): void {
		if (!this.searchCountEl) return;
		if (!this.searchQuery) {
			this.searchCountEl.setText("");
		} else if (this.searchMatches.length === 0) {
			this.searchCountEl.setText(t("focus.searchNoMatch"));
		} else {
			this.searchCountEl.setText(
				tf("focus.searchMatches", { current: this.searchIndex + 1, total: this.searchMatches.length })
			);
		}
	}

	private jumpToLine(line: number, smooth: boolean): void {
		const scroller = this.scrollerEl;
		if (!scroller) return;
		const clampedLine = clamp(line, 0, Math.max(0, this.lines.length - 1));
		const viewHeight = scroller.clientHeight || 500;
		const targetTop = clamp(
			clampedLine * this.rowHeight - viewHeight * 0.35,
			0,
			maxScrollTop(scroller)
		);
		const reduceMotion = this.ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;
		scroller.scrollTo({ top: targetTop, behavior: smooth && !reduceMotion ? "smooth" : "auto" });

		this.flashLine = clampedLine;
		this.lastRenderedRange = "";
		if (this.flashTimer !== null) this.ownerWindow.clearTimeout(this.flashTimer);
		this.flashTimer = this.ownerWindow.setTimeout(() => {
			this.flashTimer = null;
			this.flashLine = -1;
			this.lastRenderedRange = "";
			this.syncFrame?.();
		}, 1200);
		this.syncFrame?.();
	}

	private async copyCode(button: HTMLButtonElement): Promise<void> {
		try {
			await navigator.clipboard.writeText(this.request.text);
			button.setText(t("focus.copied"));
			if (this.copyTimer !== null) this.ownerWindow.clearTimeout(this.copyTimer);
			this.copyTimer = this.ownerWindow.setTimeout(() => {
				this.copyTimer = null;
				button.setText(t("focus.copy"));
			}, 1500);
		} catch {
			// 剪贴板权限受限时静默忽略
		}
	}

	private ensureRows(): void {
		const linesPerRow = this.geometry.linesPerRow;
		const rowCount = this.geometry.rowCount;
		if (this.rowsLinesPerRow === linesPerRow && this.representatives.length === rowCount) return;
		const representatives = new Int32Array(rowCount);
		const { lines, lineWidths } = this;
		for (let row = 0; row < rowCount; row++) {
			const start = row * linesPerRow;
			const end = Math.min(lines.length, start + linesPerRow);
			let best = start;
			let bestWidth = lineWidths[start] ?? 0;
			for (let index = start + 1; index < end; index++) {
				const width = lineWidths[index] ?? 0;
				if (width > bestWidth) {
					bestWidth = width;
					best = index;
				}
			}
			representatives[row] = best;
		}
		this.representatives = representatives;
		this.rowsLinesPerRow = linesPerRow;
	}

	private drawMinimap(): void {
		const canvas = this.canvasEl;
		const minimap = this.minimapEl;
		if (!canvas || !minimap || !canvas.isConnected) return;

		const settings = this.host.settings;
		const geometry = this.geometry;
		const width = canvas.clientWidth || this.minimapWidth;
		const height = canvas.clientHeight || geometry.canvasHeight;
		const dpr = this.ownerWindow.devicePixelRatio || 1;
		const markerFontSize = clamp(settings.markerScale * 3, 7, 16);
		const drawKey = [
			width,
			height,
			dpr,
			geometry.windowStart,
			geometry.rowPitch,
			geometry.linesPerRow,
			geometry.canvasHeight,
			geometry.lineCount,
			settings.renderStyle,
			markerFontSize,
			this.searchQuery,
			this.searchMatches.length,
		].join("|");
		if (drawKey === this.lastDrawKey) return;
		this.lastDrawKey = drawKey;

		renderMinimap(canvas, {
			geometry,
			lines: this.lines,
			lineOffsets: this.lineOffsets,
			representatives: this.representatives,
			markers: EMPTY_MARKERS,
			symbols: this.minimapSymbols,
			showDescriptions: settings.showSymbolDescriptions,
			symbolColors: this.symbolColors,
			highlightLines: this.searchMatches,
			highlightColor: "#f5b041",
			maxColumns: this.maxColumns,
			style: settings.renderStyle,
			width,
			height,
			dpr,
			lookup: this.lookup ?? createColorLookup(EMPTY_RUNS, this.fallbackTextColor),
			markerFontSize,
			markerBandColor: withAlpha(this.fallbackTextColor, 0.18),
			markerTextColor: this.fallbackTextColor,
			markerFontFamily: this.codeFontFamily,
		});
	}

	private readonly onModalKeyDown = (event: KeyboardEvent): void => {
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
			event.preventDefault();
			this.searchInputEl?.focus();
			this.searchInputEl?.select();
		}
	};

	private readonly onPointerDown = (event: PointerEvent): void => {
		const minimap = this.minimapEl;
		const viewport = this.viewportEl;
		const scroller = this.scrollerEl;
		if (!minimap || !viewport || !scroller) return;
		if (event.button !== 0 || event.ctrlKey || this.drag || this.resize || this.pendingJump !== null) return;
		this.hideLens();

		const settings = this.host.settings;
		const rect = minimap.getBoundingClientRect();
		const x = event.clientX - rect.left;
		const y = event.clientY - rect.top;

		if (!settings.lockWidth && x <= RESIZE_GUTTER) {
			this.resize = {
				pointerId: event.pointerId,
				startX: event.clientX,
				startWidth: this.minimapWidth,
				lastWidth: this.minimapWidth,
			};
			minimap.addClass("is-resizing");
			this.capture(event.pointerId);
			event.preventDefault();
			return;
		}

		const viewportTop = viewport.offsetTop;
		const insideViewport = y >= viewportTop && y <= viewportTop + viewport.offsetHeight;
		if (settings.jumpOn === "none" || insideViewport) {
			this.drag = {
				pointerId: event.pointerId,
				startY: event.clientY,
				startScroll: scroller.scrollTop,
			};
			viewport.addClass("is-dragging");
			this.capture(event.pointerId);
			event.preventDefault();
			return;
		}
		if (settings.jumpOn === "down") {
			event.preventDefault();
			this.navigateAt(y);
		} else if (settings.jumpOn === "up") {
			this.pendingJump = event.pointerId;
			this.capture(event.pointerId);
			event.preventDefault();
		}
	};

	private readonly onPointerMove = (event: PointerEvent): void => {
		const minimap = this.minimapEl;
		const scroller = this.scrollerEl;
		if (!minimap || !scroller) return;

		if (this.resize && event.pointerId === this.resize.pointerId) {
			const dx = this.resize.startX - event.clientX;
			const nextWidth = Math.round(clamp(this.resize.startWidth + dx, MINIMAP_WIDTH_RANGE[0], MINIMAP_WIDTH_RANGE[1]));
			this.resize.lastWidth = nextWidth;
			this.minimapWidth = nextWidth;
			this.bodyEl?.style.setProperty("--cbac-focus-minimap-width", `${nextWidth}px`);
			this.lastDrawKey = "";
			this.syncFrame?.();
			event.preventDefault();
			return;
		}
		if (this.drag && event.pointerId === this.drag.pointerId) {
			const scale = this.geometry.scale;
			if (scale > 0) {
				const delta = (event.clientY - this.drag.startY) / scale;
				scroller.scrollTop = clamp(this.drag.startScroll + delta, 0, maxScrollTop(scroller));
			}
			event.preventDefault();
			return;
		}

		const rect = minimap.getBoundingClientRect();
		const inGutter = !this.host.settings.lockWidth && event.clientX - rect.left <= RESIZE_GUTTER;
		minimap.classList.toggle("is-resize-hover", inGutter);
		minimap.classList.toggle("can-jump", !inGutter && this.host.settings.jumpOn !== "none");
		this.updateLens(event, rect);
	};

	private readonly onPointerUp = (event: PointerEvent): void => {
		if (this.resize && event.pointerId === this.resize.pointerId) {
			this.cancelInteraction();
			return;
		}
		if (this.drag && event.pointerId === this.drag.pointerId) {
			this.cancelInteraction();
			return;
		}
		if (this.pendingJump !== event.pointerId) return;
		this.cancelInteraction();
		const minimap = this.minimapEl;
		if (
			minimap &&
			this.host.settings.jumpOn === "up" &&
			event.type === "pointerup" &&
			event.button === 0 &&
			!event.ctrlKey
		) {
			const rect = minimap.getBoundingClientRect();
			const y = event.clientY - rect.top;
			if (y >= 0 && y <= rect.height && event.clientX >= rect.left && event.clientX <= rect.right) {
				this.navigateAt(y);
			}
		}
	};

	private readonly onPointerLeave = (): void => {
		this.minimapEl?.removeClass("is-resize-hover");
		this.hideLens();
	};

	private readonly onWheel = (event: WheelEvent): void => {
		if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		if (this.host.settings.wheelMoveCodeLens && this.lens?.isVisible()) {
			if (event.deltaY !== 0) {
				const steps = this.wheelSteps.consume(event.deltaY, event.deltaMode);
				if (steps !== 0) this.lens.move(steps, this.lines.length);
				event.preventDefault();
				event.stopPropagation();
			}
			return;
		}
		this.hideLens();
		if (this.scrollerEl && event.deltaY !== 0) {
			this.scrollerEl.scrollTop = clamp(
				this.scrollerEl.scrollTop + event.deltaY,
				0,
				maxScrollTop(this.scrollerEl)
			);
			event.preventDefault();
		}
	};

	private readonly onMinimapKeyDown = (event: KeyboardEvent): void => {
		const scroller = this.scrollerEl;
		if (!scroller) return;
		const page = Math.max(1, Math.floor(scroller.clientHeight / this.rowHeight));
		let delta = 0;
		switch (event.key) {
			case "ArrowUp":
				delta = -1;
				break;
			case "ArrowDown":
				delta = 1;
				break;
			case "PageUp":
				delta = -page;
				break;
			case "PageDown":
				delta = page;
				break;
			case "Home":
				event.preventDefault();
				scroller.scrollTo({ top: 0 });
				return;
			case "End":
				event.preventDefault();
				scroller.scrollTo({ top: maxScrollTop(scroller) });
				return;
			default:
				return;
		}
		event.preventDefault();
		scroller.scrollTop = clamp(scroller.scrollTop + delta * this.rowHeight, 0, maxScrollTop(scroller));
	};

	private ratioAt(y: number): number {
		if (this.geometry.documentHeight <= 0) return 0;
		return clamp((y + this.geometry.windowStart) / this.geometry.documentHeight, 0, 1);
	}

	private navigateAt(y: number): void {
		const scroller = this.scrollerEl;
		if (!scroller) return;
		const settings = this.host.settings;
		const ratio = this.ratioAt(y);
		const docY =
			settings.clickType === "mouse"
				? ratio * this.geometry.documentHeight
				: docYOfLine(lineAtDocY(ratio * this.geometry.documentHeight, this.geometry), this.geometry);
		const targetLine = lineAtDocY(docY, this.geometry);
		this.hideLens();
		this.jumpToLine(targetLine, true);
	}

	private updateLens(event: PointerEvent, rect: DOMRect): void {
		if (!this.lens) return;
		const y = event.clientY - rect.top;
		if (!this.host.settings.enableCodeLens || y < 0 || y > rect.height) {
			this.hideLens();
			return;
		}
		const line = lineAtDocY(this.ratioAt(y) * this.geometry.documentHeight, this.geometry);
		this.lensTargetLine = line;
		this.lensAnchorY = event.clientY;
		if (this.lens.isVisible()) {
			this.lens.show(this.lines, line, event.clientY);
			return;
		}
		if (this.lensTimer !== null) return;
		this.lensTimer = this.ownerWindow.setTimeout(() => {
			this.lensTimer = null;
			this.lens?.show(this.lines, this.lensTargetLine, this.lensAnchorY);
		}, LENS_DELAY);
	}

	private clearLensTimer(): void {
		if (this.lensTimer === null) return;
		this.ownerWindow.clearTimeout(this.lensTimer);
		this.lensTimer = null;
	}

	private hideLens(): void {
		this.clearLensTimer();
		this.wheelSteps.reset();
		this.lens?.hide();
	}

	private cancelInteraction(): void {
		const pointerId = this.resize?.pointerId ?? this.drag?.pointerId ?? this.pendingJump;
		const width = this.resize?.lastWidth;
		this.resize = null;
		this.drag = null;
		this.pendingJump = null;
		this.minimapEl?.removeClass("is-resizing");
		this.viewportEl?.removeClass("is-dragging");
		if (pointerId !== null) this.release(pointerId);
		if (width !== undefined) this.host.requestMinimapWidth(width, true);
	}

	private capture(pointerId: number): void {
		try {
			this.minimapEl?.setPointerCapture(pointerId);
		} catch {
			// 指针已释放时忽略
		}
	}

	private release(pointerId: number): void {
		try {
			this.minimapEl?.releasePointerCapture(pointerId);
		} catch {
			// 指针已释放时忽略
		}
	}
}
