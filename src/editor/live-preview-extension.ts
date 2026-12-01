import {
	EditorState,
	RangeSetBuilder,
	StateEffect,
	StateField,
	type Extension,
} from "@codemirror/state";
import {
	Decoration,
	EditorView,
	ViewPlugin,
	WidgetType,
	type DecorationSet,
	type ViewUpdate,
} from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";
import { t, tf } from "../i18n";
import { computeGeometry, lineAtDocY, type MinimapGeometry } from "../minimap/geometry";
import type { CodeFocusRequest } from "../modal/code-focus-modal";
import { WheelSteps } from "../platform/wheel-steps";
import { CodeLens } from "../preview/code-lens";
import { collectCodeSymbols, EMPTY_SYMBOLS, type CodeSymbol, type CodeSymbolKind } from "../render/code-symbols";
import { EMPTY_MARKERS, renderMinimap } from "../render/minimap-renderer";
import {
	collectLexicalRuns,
	createColorLookup,
	readPalette,
	type ColorLookup,
} from "../render/syntax-colors";
import { MINIMAP_WIDTH_RANGE, type CodeBlockSettings } from "../settings";
import { withAlpha } from "../util/color";
import {
	clamp,
	computedStyle,
	createDetachedDiv,
	maxScrollTop,
	throttleFrame,
	type Cancellable,
} from "../util/helpers";
import { parseCodeText } from "../util/text";
import { extractBlockLines, parseFencedCodeBlocks, type FencedCodeBlock } from "./fenced-blocks";

/** Live Preview 扩展向宿主插件请求的能力。 */
export interface LivePreviewHost {
	readonly settings: CodeBlockSettings;
	requestMinimapWidth(width: number, persist: boolean): void;
	registerEditorView(view: EditorView): void;
	unregisterEditorView(view: EditorView): void;
	openFocusView?(request: CodeFocusRequest): void;
}

interface TogglePayload {
	from: number;
	expand: boolean;
}

/** 切换某个围栏代码块的展开/收起状态。 */
export const toggleCodeBlockEffect = StateEffect.define<TogglePayload>();

/** 设置或主题变化时通知所有已挂载的 CM6 视图刷新折叠与缩略图。 */
export const refreshEditorEffect = StateEffect.define<void>();

interface LivePreviewState {
	readonly blocks: readonly FencedCodeBlock[];
	readonly expandedStarts: ReadonlySet<number>;
	readonly decorations: DecorationSet;
}

const LENS_DELAY = 400;
const RESIZE_GUTTER = 7;
const OFFSCREEN_MARGIN = 250;

function isBlockCollapsible(block: FencedCodeBlock, settings: CodeBlockSettings): boolean {
	// 仅在超过预览行数且达到最小折叠行数时折叠，保留开围栏与前 previewLines 行原生显示
	return (
		block.quoteDepth === 0 &&
		block.lineCount >= settings.minimumLines &&
		block.lineCount > settings.previewLines
	);
}

function shouldHaveMinimap(block: FencedCodeBlock, settings: CodeBlockSettings): boolean {
	if (block.quoteDepth !== 0) return false;
	if (block.lineCount < settings.minimapMinLines) return false;
	return block.lineCount <= settings.minimapMaxLines || settings.outOfRangeEmpty;
}

function selectionInsideBlock(state: EditorState, block: FencedCodeBlock): boolean {
	for (const range of state.selection.ranges) {
		if (range.to >= block.from && range.from <= block.to) return true;
	}
	return false;
}

class CollapseBannerWidget extends WidgetType {
	constructor(
		private readonly blockFrom: number,
		private readonly lineCount: number,
		private readonly hiddenLines: number,
		private readonly hasMinimap: boolean,
		private readonly alignment: CodeBlockSettings["alignment"],
		private readonly minimapWidth: number
	) {
		super();
	}

	eq(other: CollapseBannerWidget): boolean {
		return (
			this.blockFrom === other.blockFrom &&
			this.lineCount === other.lineCount &&
			this.hiddenLines === other.hiddenLines &&
			this.hasMinimap === other.hasMinimap &&
			this.alignment === other.alignment &&
			this.minimapWidth === other.minimapWidth
		);
	}

	toDOM(view: EditorView): HTMLElement {
		const doc = view.dom.ownerDocument;
		const wrap = createDetachedDiv(doc, "cbac-lp-banner");
		if (this.hasMinimap) {
			wrap.classList.add("has-code-minimap");
			wrap.classList.toggle("is-minimap-left", this.alignment === "left");
			wrap.style.setProperty("--cbac-minimap-width", `${this.minimapWidth}px`);
		}
		const button = wrap.createEl("button", {
			cls: "cbac-lp-toggle",
			text: tf("block.expandWithLines", { count: this.lineCount }),
		});
		button.type = "button";
		button.setAttribute("aria-label", t("block.expandAria"));
		button.setAttribute("aria-expanded", "false");
		button.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
		});
		button.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			view.dispatch({ effects: toggleCodeBlockEffect.of({ from: this.blockFrom, expand: true }) });
		});
		if (hostRef?.openFocusView) {
			const focusBtn = wrap.createEl("button", {
				cls: "cbac-lp-toggle is-focus",
				text: t("block.focusView"),
			});
			focusBtn.type = "button";
			focusBtn.setAttribute("aria-label", t("block.focusViewAria"));
			focusBtn.addEventListener("mousedown", (event) => {
				event.preventDefault();
				event.stopPropagation();
			});
			focusBtn.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				openFocusForBlock(view, this.blockFrom);
			});
		}
		wrap.addEventListener("click", (event) => {
			const target = event.target as HTMLElement | null;
			if (target?.closest("button")) return;
			view.dispatch({ effects: toggleCodeBlockEffect.of({ from: this.blockFrom, expand: true }) });
		});
		return wrap;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

class CollapseFooterWidget extends WidgetType {
	constructor(
		private readonly blockFrom: number,
		private readonly hasMinimap: boolean,
		private readonly alignment: CodeBlockSettings["alignment"],
		private readonly minimapWidth: number
	) {
		super();
	}

	eq(other: CollapseFooterWidget): boolean {
		return (
			this.blockFrom === other.blockFrom &&
			this.hasMinimap === other.hasMinimap &&
			this.alignment === other.alignment &&
			this.minimapWidth === other.minimapWidth
		);
	}

	toDOM(view: EditorView): HTMLElement {
		const doc = view.dom.ownerDocument;
		const bar = createDetachedDiv(doc, "cbac-lp-footer");
		if (this.hasMinimap) {
			bar.classList.add("has-code-minimap");
			bar.classList.toggle("is-minimap-left", this.alignment === "left");
			bar.style.setProperty("--cbac-minimap-width", `${this.minimapWidth}px`);
		}
		const button = bar.createEl("button", {
			cls: "cbac-lp-toggle is-collapse",
			text: t("block.collapse"),
		});
		button.type = "button";
		button.setAttribute("aria-label", t("block.collapseAria"));
		button.setAttribute("aria-expanded", "true");
		button.addEventListener("mousedown", (event) => {
			event.preventDefault();
			event.stopPropagation();
		});
		button.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			// 收起前把落在代码块内的光标移到块外，避免选区自动展开逻辑立即重新打开
			const safeAnchor = Math.max(0, this.blockFrom - 1);
			const state = view.state;
			const block = state.field(livePreviewField, false)?.blocks.find((item) => item.from === this.blockFrom);
			const needsMoveCursor = block ? selectionInsideBlock(state, block) : false;
			view.dispatch({
				selection: needsMoveCursor ? { anchor: safeAnchor } : undefined,
				effects: toggleCodeBlockEffect.of({ from: this.blockFrom, expand: false }),
			});
		});
		if (hostRef?.openFocusView) {
			const focusBtn = bar.createEl("button", {
				cls: "cbac-lp-toggle is-collapse is-focus",
				text: t("block.focusView"),
			});
			focusBtn.type = "button";
			focusBtn.setAttribute("aria-label", t("block.focusViewAria"));
			focusBtn.addEventListener("mousedown", (event) => {
				event.preventDefault();
				event.stopPropagation();
			});
			focusBtn.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				openFocusForBlock(view, this.blockFrom);
			});
		}
		return bar;
	}

	ignoreEvent(): boolean {
		return true;
	}
}

function buildDecorations(
	state: EditorState,
	blocks: readonly FencedCodeBlock[],
	expandedStarts: ReadonlySet<number>,
	settings: CodeBlockSettings
): DecorationSet {
	const isLivePreview = Boolean(state.field(editorLivePreviewField, false));
	if (!isLivePreview || blocks.length === 0) return Decoration.none;

	const builder = new RangeSetBuilder<Decoration>();
	for (const block of blocks) {
		if (!isBlockCollapsible(block, settings)) continue;
		const hasMinimap = shouldHaveMinimap(block, settings);
		const isExpanded = expandedStarts.has(block.from);
		if (!isExpanded) {
			const hideStartLine = Math.min(block.contentEndLine, block.contentStartLine + settings.previewLines);
			const hideFrom = state.doc.line(hideStartLine).from;
			const hiddenLines = Math.max(1, block.lineCount - settings.previewLines);
			if (hideFrom <= block.to) {
				builder.add(
					hideFrom,
					block.to,
					Decoration.replace({
						block: true,
						widget: new CollapseBannerWidget(
							block.from,
							block.lineCount,
							hiddenLines,
							hasMinimap,
							settings.alignment,
							settings.minimapWidth
						),
					})
				);
			}
		} else {
			builder.add(
				block.to,
				block.to,
				Decoration.widget({
					block: true,
					side: 1,
					widget: new CollapseFooterWidget(
						block.from,
						hasMinimap,
						settings.alignment,
						settings.minimapWidth
					),
				})
			);
		}
	}
	return builder.finish();
}

let hostRef: LivePreviewHost | null = null;

function openFocusForBlock(view: EditorView, blockFrom: number): void {
	const block = view.state.field(livePreviewField, false)?.blocks.find((item) => item.from === blockFrom);
	if (!block || !hostRef?.openFocusView) return;
	hostRef.openFocusView({
		text: extractBlockLines(view.state.doc, block),
		language: block.language,
	});
}

function currentSettings(): CodeBlockSettings {
	if (!hostRef) throw new Error("LivePreviewHost is not initialized");
	return hostRef.settings;
}

const livePreviewField = StateField.define<LivePreviewState>({
	create(state) {
		const blocks = parseFencedCodeBlocks(state.doc);
		const expandedStarts = new Set<number>();
		for (const block of blocks) {
			if (selectionInsideBlock(state, block)) expandedStarts.add(block.from);
		}
		const settings = currentSettings();
		return {
			blocks,
			expandedStarts,
			decorations: buildDecorations(state, blocks, expandedStarts, settings),
		};
	},
	update(prev, tr) {
		const settings = currentSettings();
		const blocks = tr.docChanged ? parseFencedCodeBlocks(tr.state.doc) : prev.blocks;
		const expandedStarts = new Set<number>();

		// 保留已展开的块并随文档变更映射起始偏移
		const validStarts = new Set(blocks.map((block) => block.from));
		for (const oldFrom of prev.expandedStarts) {
			const mapped = tr.docChanged ? tr.changes.mapPos(oldFrom, 1) : oldFrom;
			if (validStarts.has(mapped)) expandedStarts.add(mapped);
		}

		let explicitCollapseFrom: number | null = null;
		let forceRefresh = false;
		for (const effect of tr.effects) {
			if (effect.is(toggleCodeBlockEffect)) {
				const { from, expand } = effect.value;
				if (expand) expandedStarts.add(from);
				else {
					expandedStarts.delete(from);
					explicitCollapseFrom = from;
				}
				forceRefresh = true;
			} else if (effect.is(refreshEditorEffect)) {
				forceRefresh = true;
			}
		}

		// 光标/选区进入代码块时自动展开（兼容编辑与 Vim 模式）
		if (tr.selection || tr.docChanged) {
			for (const block of blocks) {
				if (block.from === explicitCollapseFrom) continue;
				if (selectionInsideBlock(tr.state, block)) expandedStarts.add(block.from);
			}
		}

		const modeChanged =
			Boolean(tr.startState.field(editorLivePreviewField, false)) !==
			Boolean(tr.state.field(editorLivePreviewField, false));
		const expandedChanged =
			expandedStarts.size !== prev.expandedStarts.size ||
			Array.from(expandedStarts).some((pos) => !prev.expandedStarts.has(pos));

		if (!tr.docChanged && !modeChanged && !expandedChanged && !forceRefresh) {
			return prev;
		}
		return {
			blocks,
			expandedStarts,
			decorations: buildDecorations(tr.state, blocks, expandedStarts, settings),
		};
	},
	provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});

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

interface CodeMetrics {
	lineHeight: number;
	color: string;
	fontFamily: string;
}

const EMPTY_RUNS = { starts: new Int32Array(0), ends: new Int32Array(0), colors: [] as string[] };

/**
 * 单个 Live Preview 代码块对应的 CodeGlance 风格缩略图浮层。
 * 复用与阅读视图完全相同的几何计算、Canvas 渲染、CodeLens 预览和触控板步进。
 */
class EditorMinimapOverlay {
	private readonly view: EditorView;
	private readonly host: LivePreviewHost;
	private readonly overlayEl: HTMLElement;
	private readonly containerEl: HTMLElement;
	private readonly canvasEl: HTMLCanvasElement;
	private readonly viewportEl: HTMLElement;
	private readonly lens: CodeLens;
	private readonly wheelSteps = new WheelSteps();
	private ownerWindow: Window;
	private renderFrame: Cancellable;

	private block: FencedCodeBlock;
	private collapsed = false;
	private empty = false;
	private contentText = "";
	private lines: readonly string[] = [];
	private lineOffsets: readonly number[] = [];
	private lineWidths: readonly number[] = [];
	private maxColumns = 1;
	private representatives = new Int32Array(0);
	private rowsLinesPerRow = 0;
	private symbols: readonly CodeSymbol[] = EMPTY_SYMBOLS;
	private symbolColors: Partial<Record<CodeSymbolKind, string>> | null = null;
	private lookup: ColorLookup | null = null;
	private geometry: MinimapGeometry;
	private width = 0;
	private blockTop = 0;
	private blockHeight = 21;
	private themeKey = "";
	private lastDrawKey = "";
	private cachedMetrics: CodeMetrics | null = null;

	private lensTimer: number | null = null;
	private lensTargetLine = 0;
	private lensAnchorY = 0;
	private drag: DragState | null = null;
	private resize: ResizeState | null = null;
	private pendingJump: number | null = null;
	private navigationFrame: number | null = null;

	constructor(view: EditorView, host: LivePreviewHost, parent: HTMLElement, block: FencedCodeBlock) {
		this.view = view;
		this.host = host;
		this.block = block;
		const doc = parent.ownerDocument;
		this.ownerWindow = doc.defaultView ?? window;

		this.overlayEl = parent.createDiv({ cls: "cbac-lp-minimap-host" });
		this.containerEl = this.overlayEl.createDiv({ cls: "code-block-auto-collapse__minimap cbac-lp-minimap" });
		this.containerEl.tabIndex = 0;
		this.containerEl.setAttribute("role", "scrollbar");
		this.containerEl.setAttribute("aria-orientation", "vertical");
		this.containerEl.setAttribute("aria-label", t("minimap.ariaLabel"));
		this.containerEl.setAttribute("aria-valuemin", "0");
		this.containerEl.setAttribute("aria-valuemax", "100");
		this.canvasEl = this.containerEl.createEl("canvas", { cls: "code-block-auto-collapse__minimap-canvas" });
		this.viewportEl = this.containerEl.createDiv({ cls: "code-block-auto-collapse__minimap-viewport" });

		this.lens = new CodeLens(this.overlayEl);
		this.renderFrame = throttleFrame(() => this.draw(), this.ownerWindow);
		this.geometry = computeGeometry({
			lineCount: 0,
			lineHeight: 21,
			pixelsPerLine: 4,
			mode: "proportional",
			maxHeight: 200,
			blockHeight: 21,
			visibleTop: 0,
			visibleHeight: 21,
			forceFit: false,
		});

		this.containerEl.addEventListener("pointerdown", this.onPointerDown);
		this.containerEl.addEventListener("pointermove", this.onPointerMove);
		this.containerEl.addEventListener("pointerup", this.onPointerUp);
		this.containerEl.addEventListener("pointercancel", this.onPointerUp);
		this.containerEl.addEventListener("lostpointercapture", this.onPointerUp);
		this.containerEl.addEventListener("pointerleave", this.onPointerLeave);
		this.containerEl.addEventListener("wheel", this.onWheel, { passive: false });
		this.containerEl.addEventListener("keydown", this.onKeyDown);
	}

	sync(
		block: FencedCodeBlock,
		collapsed: boolean,
		text: string | null,
		blockTop: number,
		blockBottom: number,
		contentLeft: number,
		contentWidth: number,
		scrollerRect: DOMRect
	): void {
		this.block = block;
		this.collapsed = collapsed;
		const settings = this.host.settings;
		const nextEmpty = block.lineCount > settings.minimapMaxLines;
		if (nextEmpty !== this.empty) {
			this.empty = nextEmpty;
			this.lastDrawKey = "";
		}
		if (text !== null && text !== this.contentText) {
			this.contentText = text;
			const parsed = parseCodeText(text);
			this.lines = parsed.lines;
			this.lineOffsets = parsed.lineOffsets;
			this.lineWidths = parsed.lineWidths;
			this.maxColumns = parsed.maxColumns;
			this.representatives = new Int32Array(0);
			this.rowsLinesPerRow = 0;
			this.symbols = this.collectSymbols(parsed.lines);
			this.lookup = null;
			this.lastDrawKey = "";
		}

		const metrics = this.readMetrics();
		const renderedHeight = Math.max(metrics.lineHeight, blockBottom - blockTop);
		this.blockTop = blockTop;
		this.blockHeight = collapsed
			? Math.max(renderedHeight, this.lines.length * metrics.lineHeight)
			: renderedHeight;

		const scrollTop = this.view.scrollDOM.scrollTop;
		const visibleTop = clamp(scrollTop - blockTop, 0, renderedHeight);
		const visibleBottom = clamp(scrollTop + scrollerRect.height - blockTop, 0, renderedHeight);
		const limit = clamp(scrollerRect.height * 0.85, 160, 1200);
		const maxHeight = collapsed
			? Math.max(metrics.lineHeight * 2, Math.min(limit, renderedHeight))
			: Math.min(limit, renderedHeight);

		this.geometry = computeGeometry({
			lineCount: this.lines.length,
			lineHeight: metrics.lineHeight,
			pixelsPerLine: settings.pixelsPerLine,
			mode: settings.editorSize,
			maxHeight,
			blockHeight: this.blockHeight,
			visibleTop,
			visibleHeight: Math.max(0, visibleBottom - visibleTop),
			forceFit: collapsed,
		});

		if (!this.empty) this.ensureRows();

		const width = this.resolveWidth(settings, contentWidth);
		this.width = width;
		const canvasHeight = Math.min(this.geometry.canvasHeight, renderedHeight);
		const stickyMargin = Math.min(48, Math.round(scrollerRect.height * 0.08));
		const overlayTop = clamp(
			scrollTop + stickyMargin,
			blockTop,
			Math.max(blockTop, blockBottom - canvasHeight)
		);
		const overlayLeft =
			settings.alignment === "left"
				? contentLeft
				: Math.max(contentLeft, contentLeft + contentWidth - width);

		this.overlayEl.style.top = `${Math.round(overlayTop)}px`;
		this.overlayEl.style.left = `${Math.round(overlayLeft)}px`;
		this.overlayEl.style.width = `${width}px`;
		this.overlayEl.style.height = `${Math.round(canvasHeight)}px`;
		this.overlayEl.style.setProperty("--cbac-minimap-width", `${width}px`);
		this.overlayEl.style.setProperty("--cbac-canvas-height", `${Math.round(canvasHeight)}px`);
		this.overlayEl.classList.toggle("is-minimap-left", settings.alignment === "left");
		this.containerEl.classList.toggle("is-empty", this.empty);

		const viewportHeight = this.geometry.viewportHeight;
		const viewportTop = clamp(
			this.geometry.viewportStart - this.geometry.windowStart,
			0,
			Math.max(0, canvasHeight - viewportHeight)
		);
		this.viewportEl.style.height = `${viewportHeight}px`;
		this.viewportEl.style.top = `${Math.round(viewportTop)}px`;

		const themeKey = `${settings.alignment}|${settings.viewportColor}|${settings.viewportBorderColor}|${settings.viewportBorderThickness}`;
		if (themeKey !== this.themeKey) {
			this.themeKey = themeKey;
			this.viewportEl.style.setProperty("--cbac-viewport-color", withAlpha(settings.viewportColor, 0.2));
			this.viewportEl.style.setProperty("--cbac-viewport-color-strong", withAlpha(settings.viewportColor, 0.35));
			this.viewportEl.style.setProperty("--cbac-viewport-border", settings.viewportBorderColor);
			this.viewportEl.style.setProperty(
				"--cbac-viewport-border-width",
				`${settings.viewportBorderThickness}px`
			);
		}

		const scrollable = Math.max(1, this.geometry.documentHeight - viewportHeight);
		const progress = this.geometry.documentHeight > viewportHeight ? this.geometry.viewportStart / scrollable : 0;
		this.containerEl.setAttribute("aria-valuenow", String(Math.round(clamp(progress, 0, 1) * 100)));
		this.renderFrame();
	}

	invalidateVisuals(): void {
		this.cachedMetrics = null;
		this.symbolColors = null;
		this.lookup = null;
		this.lastDrawKey = "";
		this.symbols = this.collectSymbols(this.lines);
		this.renderFrame();
	}

	destroy(): void {
		this.cancelInteraction();
		this.cancelNavigation();
		this.renderFrame.cancel();
		this.clearLensTimer();
		this.lens.destroy();
		this.overlayEl.remove();
	}

	private resolveWidth(settings: CodeBlockSettings, availableWidth: number): number {
		const configured = clamp(settings.minimapWidth, MINIMAP_WIDTH_RANGE[0], MINIMAP_WIDTH_RANGE[1]);
		if (!settings.autoShrinkWidth || availableWidth <= 0) return configured;
		const limit = Math.max(MINIMAP_WIDTH_RANGE[0], Math.floor(availableWidth / 3));
		return clamp(Math.min(configured, limit), MINIMAP_WIDTH_RANGE[0], MINIMAP_WIDTH_RANGE[1]);
	}

	private readMetrics(): CodeMetrics {
		if (this.cachedMetrics) return this.cachedMetrics;
		const style = computedStyle(this.view.contentDOM);
		const fontSize = Number.parseFloat(style.fontSize);
		const parsedLineHeight = Number.parseFloat(style.lineHeight);
		const lineHeight =
			Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
				? parsedLineHeight
				: Number.isFinite(fontSize)
					? fontSize * 1.5
					: 21;
		this.cachedMetrics = {
			lineHeight,
			color: style.color || "#888888",
			fontFamily: style.fontFamily || "monospace",
		};
		return this.cachedMetrics;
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

	private collectSymbols(lines: readonly string[]): readonly CodeSymbol[] {
		const settings = this.host.settings;
		return collectCodeSymbols(lines, {
			enableMarkers: settings.enableMarkers,
			markerRegex: settings.markerRegex,
			showClassLabels: settings.showClassLabels,
			showFunctionLabels: settings.showFunctionLabels,
		});
	}

	private resolveSymbolColors(fallbackColor: string): Partial<Record<CodeSymbolKind, string>> {
		if (this.symbolColors) return this.symbolColors;
		const palette = readPalette(this.view.contentDOM, fallbackColor);
		this.symbolColors = {
			class: palette.keyword !== fallbackColor ? palette.keyword : "#61afef",
			function: palette.function !== fallbackColor ? palette.function : palette.string,
			marker: palette.number !== fallbackColor ? palette.number : palette.keyword,
		};
		return this.symbolColors;
	}

	private draw(): void {
		if (!this.containerEl.isConnected) return;
		const settings = this.host.settings;
		const geometry = this.geometry;
		const width = this.canvasEl.clientWidth || this.width || this.containerEl.clientWidth;
		const height = this.canvasEl.clientHeight || geometry.canvasHeight;
		const dpr = this.ownerWindow.devicePixelRatio || 1;
		if (this.empty || geometry.lineCount === 0) {
			const emptyKey = `empty|${width}|${height}|${dpr}`;
			if (emptyKey === this.lastDrawKey) return;
			this.lastDrawKey = emptyKey;
			const context = this.canvasEl.getContext("2d");
			if (context) {
				context.setTransform(1, 0, 0, 1, 0, 0);
				context.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
			}
			return;
		}

		const metrics = this.readMetrics();
		const fallbackColor = metrics.color;
		const markerFontSize = clamp(settings.markerScale * 3, 6, 16);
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
			settings.syntaxHighlight ? 1 : 0,
			settings.enableMarkers ? 1 : 0,
			settings.showClassLabels ? 1 : 0,
			settings.showFunctionLabels ? 1 : 0,
			settings.showSymbolDescriptions ? 1 : 0,
			this.symbols.length,
			markerFontSize,
			fallbackColor,
			metrics.fontFamily,
		].join("|");
		if (drawKey === this.lastDrawKey) return;

		if (this.lookup === null) {
			if (settings.syntaxHighlight) {
				const palette = readPalette(this.view.contentDOM, fallbackColor);
				this.lookup = createColorLookup(
					collectLexicalRuns(this.lines, this.lineOffsets, palette),
					palette.text
				);
			} else {
				this.lookup = createColorLookup(EMPTY_RUNS, fallbackColor);
			}
		}

		this.lastDrawKey = drawKey;
		renderMinimap(this.canvasEl, {
			geometry,
			lines: this.lines,
			lineOffsets: this.lineOffsets,
			representatives: this.representatives,
			markers: EMPTY_MARKERS,
			symbols: this.symbols,
			showDescriptions: settings.showSymbolDescriptions,
			symbolColors: this.symbols.length > 0 ? this.resolveSymbolColors(fallbackColor) : undefined,
			maxColumns: this.maxColumns,
			style: settings.renderStyle,
			width,
			height,
			dpr,
			lookup: this.lookup,
			markerFontSize,
			markerBandColor: withAlpha(fallbackColor, 0.18),
			markerTextColor: fallbackColor,
			markerFontFamily: metrics.fontFamily,
		});
	}

	private readonly onPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || event.ctrlKey || this.drag || this.resize || this.pendingJump !== null) return;
		this.hideLens();
		const settings = this.host.settings;
		const rect = this.containerEl.getBoundingClientRect();
		const y = event.clientY - rect.top;
		if (!settings.lockWidth && this.isInResizeGutter(event, rect)) {
			this.resize = {
				pointerId: event.pointerId,
				startX: event.clientX,
				startWidth: this.width,
				lastWidth: this.width,
			};
			this.containerEl.classList.add("is-resizing");
			this.capture(event.pointerId);
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		const viewportTop = this.viewportEl.offsetTop;
		const insideViewport = y >= viewportTop && y <= viewportTop + this.viewportEl.offsetHeight;
		if (settings.jumpOn === "none" || (insideViewport && !this.collapsed)) {
			this.drag = {
				pointerId: event.pointerId,
				startY: event.clientY,
				startScroll: this.view.scrollDOM.scrollTop,
			};
			this.viewportEl.classList.add("is-dragging");
			this.capture(event.pointerId);
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (settings.jumpOn === "down") {
			event.preventDefault();
			event.stopPropagation();
			this.navigateAt(y);
		} else if (settings.jumpOn === "up") {
			this.pendingJump = event.pointerId;
			this.capture(event.pointerId);
			event.preventDefault();
			event.stopPropagation();
		}
	};

	private readonly onPointerMove = (event: PointerEvent): void => {
		if (this.resize && event.pointerId === this.resize.pointerId) {
			const settings = this.host.settings;
			const dx = event.clientX - this.resize.startX;
			const delta = settings.alignment === "left" ? dx : -dx;
			const width = clamp(this.resize.startWidth + delta, MINIMAP_WIDTH_RANGE[0], MINIMAP_WIDTH_RANGE[1]);
			this.resize.lastWidth = width;
			this.host.requestMinimapWidth(width, false);
			event.preventDefault();
			return;
		}
		if (this.drag && event.pointerId === this.drag.pointerId) {
			const scroller = this.view.scrollDOM;
			const scale = this.geometry.scale;
			if (scale > 0) {
				const delta = (event.clientY - this.drag.startY) / scale;
				scroller.scrollTop = clamp(this.drag.startScroll + delta, 0, maxScrollTop(scroller));
			}
			event.preventDefault();
			return;
		}
		const rect = this.containerEl.getBoundingClientRect();
		const inGutter = !this.host.settings.lockWidth && this.isInResizeGutter(event, rect);
		this.containerEl.classList.toggle("is-resize-hover", inGutter);
		this.containerEl.classList.toggle("can-jump", !inGutter && this.host.settings.jumpOn !== "none");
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
		const settings = this.host.settings;
		if (settings.jumpOn === "up" && event.type === "pointerup" && event.button === 0 && !event.ctrlKey) {
			const rect = this.containerEl.getBoundingClientRect();
			const y = event.clientY - rect.top;
			if (y >= 0 && y <= rect.height && event.clientX >= rect.left && event.clientX <= rect.right) {
				this.navigateAt(y);
			}
		}
	};

	private readonly onPointerLeave = (): void => {
		this.containerEl.classList.remove("is-resize-hover");
		this.hideLens();
	};

	private readonly onWheel = (event: WheelEvent): void => {
		if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
		const settings = this.host.settings;
		if (settings.wheelMoveCodeLens && this.lens.isVisible()) {
			if (event.deltaY !== 0) {
				const lines = this.wheelSteps.consume(event.deltaY, event.deltaMode);
				if (lines !== 0) this.lens.move(lines, this.lines.length);
				event.preventDefault();
				event.stopPropagation();
			}
			return;
		}
		this.hideLens();
	};

	private readonly onKeyDown = (event: KeyboardEvent): void => {
		const scroller = this.view.scrollDOM;
		const geometry = this.geometry;
		const page = Math.max(1, Math.floor(scroller.clientHeight / geometry.lineHeight));
		let lines = 0;
		switch (event.key) {
			case "ArrowUp":
				lines = -1;
				break;
			case "ArrowDown":
				lines = 1;
				break;
			case "PageUp":
				lines = -page;
				break;
			case "PageDown":
				lines = page;
				break;
			case "Home":
				event.preventDefault();
				scroller.scrollTo({ top: this.blockTop });
				return;
			case "End":
				event.preventDefault();
				scroller.scrollTo({ top: clamp(this.blockTop + this.blockHeight, 0, maxScrollTop(scroller)) });
				return;
			default:
				return;
		}
		event.preventDefault();
		scroller.scrollTop = clamp(scroller.scrollTop + lines * geometry.lineHeight, 0, maxScrollTop(scroller));
	};

	private isInResizeGutter(event: PointerEvent, rect: DOMRect): boolean {
		const x = event.clientX - rect.left;
		return this.host.settings.alignment === "left" ? x >= rect.width - RESIZE_GUTTER : x <= RESIZE_GUTTER;
	}

	private updateLens(event: PointerEvent, rect: DOMRect): void {
		const settings = this.host.settings;
		const y = event.clientY - rect.top;
		if (!settings.enableCodeLens || y < 0 || y > rect.height) {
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
			this.lens.show(this.lines, this.lensTargetLine, this.lensAnchorY);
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
		this.lens.hide();
	}

	private ratioAt(y: number): number {
		if (this.geometry.documentHeight <= 0) return 0;
		return clamp((y + this.geometry.windowStart) / this.geometry.documentHeight, 0, 1);
	}

	private navigateAt(y: number): void {
		this.cancelNavigation();
		const settings = this.host.settings;
		const ratio = this.ratioAt(y);
		const targetLineIndex =
			settings.clickType === "mouse"
				? Math.round(ratio * Math.max(0, this.lines.length - 1))
				: lineAtDocY(ratio * this.geometry.documentHeight, this.geometry);
		this.hideLens();

		if (this.collapsed && !settings.moveOnly) {
			this.view.dispatch({
				effects: toggleCodeBlockEffect.of({ from: this.block.from, expand: true }),
			});
			this.navigationFrame = this.ownerWindow.requestAnimationFrame(() => {
				this.navigationFrame = null;
				this.scrollToLine(targetLineIndex, ratio, settings);
			});
			return;
		}
		this.scrollToLine(targetLineIndex, ratio, settings);
	}

	private scrollToLine(lineIndex: number, ratio: number, settings: CodeBlockSettings): void {
		const scroller = this.view.scrollDOM;
		const doc = this.view.state.doc;
		const targetLineNo = clamp(
			this.block.contentStartLine + lineIndex,
			this.block.contentStartLine,
			Math.min(doc.lines, this.block.contentEndLine)
		);
		const pos = doc.line(targetLineNo).from;
		const scrollerRect = scroller.getBoundingClientRect();
		const contentRect = this.view.contentDOM.getBoundingClientRect();
		const contentTop = contentRect.top - scrollerRect.top + scroller.scrollTop;
		const lineBlock = this.view.lineBlockAt(pos);
		const targetTop =
			settings.clickType === "mouse" && !this.collapsed
				? this.blockTop + ratio * this.blockHeight - scrollerRect.height / 2
				: contentTop + lineBlock.top - scrollerRect.height / 2;
		const behavior = this.ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
		scroller.scrollTo({ top: clamp(targetTop, 0, maxScrollTop(scroller)), behavior });
	}

	private cancelNavigation(): void {
		if (this.navigationFrame === null) return;
		this.ownerWindow.cancelAnimationFrame(this.navigationFrame);
		this.navigationFrame = null;
	}

	private cancelInteraction(): void {
		const pointerId = this.resize?.pointerId ?? this.drag?.pointerId ?? this.pendingJump;
		const width = this.resize?.lastWidth;
		this.resize = null;
		this.drag = null;
		this.pendingJump = null;
		this.containerEl.classList.remove("is-resizing");
		this.viewportEl.classList.remove("is-dragging");
		if (pointerId !== null) this.release(pointerId);
		if (width !== undefined) this.host.requestMinimapWidth(width, true);
	}

	private capture(pointerId: number): void {
		try {
			this.containerEl.setPointerCapture(pointerId);
		} catch {
			// 指针已释放时忽略
		}
	}

	private release(pointerId: number): void {
		try {
			this.containerEl.releasePointerCapture(pointerId);
		} catch {
			// 指针已释放时忽略
		}
	}
}

function createMinimapViewPlugin(host: LivePreviewHost) {
	return ViewPlugin.fromClass(
		class {
			private readonly overlays = new Map<number, EditorMinimapOverlay>();
			private readonly scheduleSync: Cancellable;
			private readonly resizeObserver: ResizeObserver | null;
			private readonly layerEl: HTMLElement;
			private docChangedSinceSync = true;

			constructor(private readonly view: EditorView) {
				const doc = view.dom.ownerDocument;
				const win = doc.defaultView ?? window;
				this.layerEl = view.scrollDOM.createDiv({ cls: "cbac-lp-minimap-layer" });
				this.scheduleSync = throttleFrame(() => this.syncOverlays(), win);
				this.resizeObserver =
					typeof win.ResizeObserver === "function"
						? new win.ResizeObserver(() => this.scheduleSync())
						: null;
				this.resizeObserver?.observe(view.scrollDOM);
				this.resizeObserver?.observe(view.contentDOM);
				view.scrollDOM.addEventListener("scroll", this.onScroll, { passive: true });
				host.registerEditorView(view);
				this.scheduleSync();
			}

			update(update: ViewUpdate): void {
				if (update.docChanged) this.docChangedSinceSync = true;
				for (const tr of update.transactions) {
					for (const effect of tr.effects) {
						if (effect.is(refreshEditorEffect)) {
							for (const overlay of this.overlays.values()) overlay.invalidateVisuals();
						}
					}
				}
				if (update.docChanged || update.viewportChanged || update.geometryChanged || update.transactions.length > 0) {
					this.scheduleSync();
				}
			}

			destroy(): void {
				host.unregisterEditorView(this.view);
				this.scheduleSync.cancel();
				this.resizeObserver?.disconnect();
				this.view.scrollDOM.removeEventListener("scroll", this.onScroll);
				for (const overlay of this.overlays.values()) overlay.destroy();
				this.overlays.clear();
				this.layerEl.remove();
			}

			private readonly onScroll = (): void => {
				this.scheduleSync();
			};

			private syncOverlays(): void {
				const state = this.view.state;
				const isLivePreview = Boolean(state.field(editorLivePreviewField, false));
				const lpState = state.field(livePreviewField, false);
				if (!isLivePreview || !lpState) {
					this.clearOverlays();
					return;
				}
				const settings = host.settings;
				const scroller = this.view.scrollDOM;
				const scrollerRect = scroller.getBoundingClientRect();
				const contentRect = this.view.contentDOM.getBoundingClientRect();
				if (scrollerRect.height <= 0 || contentRect.width <= 0) return;

				const contentTop = contentRect.top - scrollerRect.top + scroller.scrollTop;
				const contentLeft = contentRect.left - scrollerRect.left + scroller.scrollLeft;
				const viewTop = scroller.scrollTop - OFFSCREEN_MARGIN;
				const viewBottom = scroller.scrollTop + scrollerRect.height + OFFSCREEN_MARGIN;

				const activeKeys = new Set<number>();
				for (const block of lpState.blocks) {
					if (!shouldHaveMinimap(block, settings)) continue;
					const startGeo = this.view.lineBlockAt(block.from);
					const endGeo = this.view.lineBlockAt(block.to);
					const blockTop = contentTop + startGeo.top;
					const blockBottom = contentTop + endGeo.bottom;
					if (blockBottom < viewTop || blockTop > viewBottom) continue;

					activeKeys.add(block.from);
					let overlay = this.overlays.get(block.from);
					const isNew = !overlay;
					if (!overlay) {
						overlay = new EditorMinimapOverlay(this.view, host, this.layerEl, block);
						this.overlays.set(block.from, overlay);
					}
					const collapsed =
						isBlockCollapsible(block, settings) && !lpState.expandedStarts.has(block.from);
					const text = isNew || this.docChangedSinceSync ? extractBlockLines(state.doc, block) : null;
					overlay.sync(
						block,
						collapsed,
						text,
						blockTop,
						blockBottom,
						contentLeft,
						contentRect.width,
						scrollerRect
					);
				}

				for (const [key, overlay] of [...this.overlays]) {
					if (!activeKeys.has(key)) {
						overlay.destroy();
						this.overlays.delete(key);
					}
				}
				this.docChangedSinceSync = false;
			}

			private clearOverlays(): void {
				for (const overlay of this.overlays.values()) overlay.destroy();
				this.overlays.clear();
			}
		}
	);
}

/** 创建 Live Preview（CodeMirror 6）自动折叠与 CodeGlance 缩略图扩展。 */
export function createLivePreviewExtension(host: LivePreviewHost): Extension {
	hostRef = host;
	return [livePreviewField, createMinimapViewPlugin(host)];
}

/** 仅在测试或插件卸载时释放全局宿主引用。 */
export function resetLivePreviewHost(): void {
	hostRef = null;
}
