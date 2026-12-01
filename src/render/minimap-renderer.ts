import { computeGlyphWeights, GLYPH_ALPHA_SCALE, paintGlyph } from "./glyph";
import type { CodeSymbol, CodeSymbolKind } from "./code-symbols";
import type { ColorLookup } from "./syntax-colors";
import { rowOfLine, type MinimapGeometry } from "../minimap/geometry";
import type { RenderStyle } from "../types";
import { toRgbTuple, withAlpha } from "../util/color";
import { clamp } from "../util/helpers";

/** 一次绘制所需的全部输入。 */
export interface MinimapRenderModel {
	geometry: MinimapGeometry;
	/** 源码行。 */
	lines: readonly string[];
	/** 每行的起始偏移，用于查语法颜色。 */
	lineOffsets: readonly number[];
	/** 每个绘制行选出的代表行索引。 */
	representatives: Int32Array;
	/** 源码行索引 → 标记文本（兼容旧调用；优先使用 symbols）。 */
	markers: ReadonlyMap<number, string>;
	/** 分类结构符号（Class / Function / MARK），在缩略图上分层标注。 */
	symbols?: readonly CodeSymbol[];
	/** 是否在缩略图标签下方显示 Google 风格注释描述（默认 true）。 */
	showDescriptions?: boolean;
	/** 各分类强调色（未提供时退回 markerTextColor）。 */
	symbolColors?: Partial<Record<CodeSymbolKind, string>>;
	/** 搜索命中行（0-based），在缩略图右缘绘制高对比刻度。 */
	highlightLines?: readonly number[];
	/** 搜索命中刻度色。 */
	highlightColor?: string;
	/** 最长一行的视觉宽度。 */
	maxColumns: number;
	style: RenderStyle;
	/** 缩略图逻辑宽高（CSS px）。 */
	width: number;
	height: number;
	dpr: number;
	lookup: ColorLookup;
	markerFontSize: number;
	markerBandColor: string;
	markerTextColor: string;
	markerFontFamily: string;
}

export const EMPTY_MARKERS: ReadonlyMap<number, string> = new Map<number, string>();

/** 水平方向最多每字符占 1px，超宽的行按比例压缩，与参考实现一致。 */
function resolveColumnPitch(width: number, maxColumns: number): number {
	return Math.min(1, (width - 4) / Math.max(1, maxColumns));
}

/** 复用每个 canvas 的 ImageData，避免滚动时每帧反复分配内存触发 GC。 */
const imageDataCache = new WeakMap<HTMLCanvasElement, ImageData>();

function getReusableImageData(
	canvas: HTMLCanvasElement,
	context: CanvasRenderingContext2D,
	width: number,
	height: number
): ImageData {
	const cached = imageDataCache.get(canvas);
	if (cached && cached.width === width && cached.height === height) {
		cached.data.fill(0);
		return cached;
	}
	const created = context.createImageData(width, height);
	imageDataCache.set(canvas, created);
	return created;
}

/**
 * 像素缓冲直写路径：一次遍历把可见窗口内所有字符写入 Uint8ClampedArray，
 * 末尾只调用一次 putImageData，将单帧 30,000+ 次 fillRect 压缩为 ~0.3ms 内存写入。
 */
function rasterizeToImageData(
	canvas: HTMLCanvasElement,
	context: CanvasRenderingContext2D,
	model: MinimapRenderModel,
	width: number,
	dpr: number,
	firstRow: number,
	lastRow: number,
	pitchX: number,
	cellWidth: number
): void {
	const { geometry, lines, lineOffsets, representatives } = model;
	const { rowPitch, windowStart } = geometry;
	const rasterW = canvas.width;
	const rasterH = canvas.height;
	const imageData = getReusableImageData(canvas, context, rasterW, rasterH);
	const data = imageData.data;

	const fallbackRgb: [number, number, number] = toRgbTuple(model.markerTextColor) ?? [140, 140, 140];
	const rgbCache = new Map<string, [number, number, number]>();
	const resolveRgb = (color: string): [number, number, number] => {
		let rgb = rgbCache.get(color);
		if (!rgb) {
			rgb = toRgbTuple(color) ?? fallbackRgb;
			rgbCache.set(color, rgb);
		}
		return rgb;
	};

	const maxX = width - 1;
	const count = clamp(Math.round(rowPitch), 1, 4);
	const bandHeight = rowPitch / count;
	const pxWidth = Math.max(1, Math.round(cellWidth * dpr));

	model.lookup.reset();
	let lastColor = "";
	let curR = fallbackRgb[0];
	let curG = fallbackRgb[1];
	let curB = fallbackRgb[2];

	for (let row = firstRow; row <= lastRow; row++) {
		const lineIndex = representatives[row];
		if (lineIndex < 0 || lineIndex >= lines.length) continue;
		const line = lines[lineIndex];
		const lineStart = lineOffsets[lineIndex];
		const y = row * rowPitch - windowStart;
		let x = 2;
		for (let column = 0; column < line.length; column++) {
			if (x > maxX) break;
			const charCode = line.charCodeAt(column);
			if (charCode === 9) {
				x += 4 * pitchX;
				continue;
			}
			if (charCode === 32) {
				x += pitchX;
				continue;
			}
			const color = model.lookup.colorAt(lineStart + column);
			if (color !== lastColor) {
				lastColor = color;
				const rgb = resolveRgb(color);
				curR = rgb[0];
				curG = rgb[1];
				curB = rgb[2];
			}
			const weights = computeGlyphWeights(model.style, charCode, count);
			const px0 = Math.max(0, Math.floor(x * dpr));
			const px1 = Math.min(rasterW, px0 + pxWidth);
			if (px0 >= px1) {
				x += pitchX;
				continue;
			}
			for (let band = 0; band < count; band++) {
				const weight = weights[band];
				if (weight <= 0) continue;
				const alpha = Math.min(255, Math.round(weight * GLYPH_ALPHA_SCALE * 255));
				const py0 = Math.max(0, Math.floor((y + band * bandHeight) * dpr));
				const py1 = Math.min(rasterH, Math.max(py0 + 1, Math.floor((y + (band + 1) * bandHeight) * dpr)));
				for (let py = py0; py < py1; py++) {
					let offset = (py * rasterW + px0) * 4;
					for (let px = px0; px < px1; px++) {
						// 同像素多重覆盖时取较大透明度，避免低权字符冲掉高权字符
						if (alpha >= data[offset + 3]) {
							data[offset] = curR;
							data[offset + 1] = curG;
							data[offset + 2] = curB;
							data[offset + 3] = alpha;
						}
						offset += 4;
					}
				}
			}
			x += pitchX;
		}
	}

	context.setTransform(1, 0, 0, 1, 0, 0);
	context.putImageData(imageData, 0, 0);
	context.setTransform(dpr, 0, 0, dpr, 0, 0);
}

/** 按可用宽度截断文本（中文双宽估算），避免标签溢出缩略图。 */
function truncateToWidth(text: string, maxPx: number, fontSize: number): string {
	const budget = Math.max(4, Math.floor(maxPx / Math.max(4.5, fontSize * 0.58)));
	let used = 0;
	let end = 0;
	for (; end < text.length; end++) {
		const units = text.charCodeAt(end) > 255 ? 1.75 : 1;
		if (used + units > budget) break;
		used += units;
	}
	return end < text.length ? `${text.slice(0, Math.max(1, end - 1))}…` : text;
}

/**
 * 把当前窗口内的代码画到 canvas。
 * 只绘制 [windowStart, windowStart + canvasHeight] 范围内的绘制行，
 * 优先走 ImageData 像素直写路径，大幅降低超长代码滚动时的主线程占用。
 */
export function renderMinimap(canvas: HTMLCanvasElement, model: MinimapRenderModel): void {
	const width = Math.max(1, Math.round(model.width));
	const height = Math.max(1, Math.round(model.height));
	const dpr = model.dpr > 0 ? model.dpr : 1;
	const rasterWidth = Math.max(1, Math.round(width * dpr));
	const rasterHeight = Math.max(1, Math.round(height * dpr));
	if (canvas.width !== rasterWidth) canvas.width = rasterWidth;
	if (canvas.height !== rasterHeight) canvas.height = rasterHeight;

	const context = canvas.getContext("2d");
	if (!context) return;
	// 每次重绘都重置变换，避免累积缩放或残留旧内容
	context.setTransform(1, 0, 0, 1, 0, 0);
	context.clearRect(0, 0, canvas.width, canvas.height);
	context.setTransform(dpr, 0, 0, dpr, 0, 0);
	context.textBaseline = "top";

	const { geometry, lines, lineOffsets, representatives } = model;
	if (geometry.lineCount === 0 || representatives.length === 0) return;

	const pitchX = resolveColumnPitch(width, model.maxColumns);
	const cellWidth = Math.max(0.5, pitchX);
	const { rowPitch, windowStart, canvasHeight } = geometry;
	const firstRow = Math.max(0, Math.floor(windowStart / rowPitch));
	const lastRow = Math.min(representatives.length - 1, Math.ceil((windowStart + canvasHeight) / rowPitch));

	if (typeof context.createImageData === "function" && typeof context.putImageData === "function") {
		rasterizeToImageData(canvas, context, model, width, dpr, firstRow, lastRow, pitchX, cellWidth);
	} else {
		// 测试环境（Happy DOM 无 ImageData 实现）的兼容兜底
		const maxX = width - 1;
		model.lookup.reset();
		let currentColor = "";
		for (let row = firstRow; row <= lastRow; row++) {
			const lineIndex = representatives[row];
			if (lineIndex < 0 || lineIndex >= lines.length) continue;
			const line = lines[lineIndex];
			const lineStart = lineOffsets[lineIndex];
			const y = row * rowPitch - windowStart;
			let x = 2;
			for (let column = 0; column < line.length; column++) {
				if (x > maxX) break;
				const charCode = line.charCodeAt(column);
				if (charCode === 9) {
					x += 4 * pitchX;
					continue;
				}
				if (charCode === 32) {
					x += pitchX;
					continue;
				}
				const color = model.lookup.colorAt(lineStart + column);
				if (color !== currentColor) {
					context.fillStyle = color;
					currentColor = color;
				}
				paintGlyph(context, x, y, cellWidth, rowPitch, charCode, model.style);
				x += pitchX;
			}
		}
	}

	// 1. 搜索命中刻度（如有）：画在代码上方、标签下方，方便 IDEA 风格一眼定位所有匹配处
	if (model.highlightLines && model.highlightLines.length > 0) {
		context.fillStyle = model.highlightColor || "#f5b041";
		context.globalAlpha = 0.9;
		const tickHeight = Math.max(2, Math.min(4, rowPitch));
		for (const line of model.highlightLines) {
			const y = rowOfLine(line, geometry.linesPerRow) * rowPitch - windowStart;
			if (y + tickHeight < 0 || y > canvasHeight) continue;
			context.fillRect(0, y, width, tickHeight);
		}
		context.globalAlpha = 1;
	}

	// 2. 分类结构标签（Class / MARK / Function）+ Google 风格注释描述，带优先级防重叠
	const symbolList: readonly CodeSymbol[] =
		model.symbols !== undefined
			? model.symbols
			: Array.from(model.markers, ([line, text]) => ({
					line,
					kind: "marker" as const,
					name: text,
					badge: "MARK",
					label: text,
					description: "",
					doc: { summary: "", params: "", returns: "" },
				}));
	if (symbolList.length === 0) return;

	const showDesc = model.showDescriptions !== false && width >= 112;
	const fontFamily = model.markerFontFamily || "monospace";
	const baseFontSize = model.markerFontSize;
	const descFontSize = Math.max(7, baseFontSize - 1.5);
	const padY = 3;
	const lineGap = 4;
	const cardGap = 6;
	const priorityOf = (kind: CodeSymbolKind): number => (kind === "class" ? 3 : kind === "marker" ? 2 : 1);

	const visibleSymbols: Array<{
		symbol: CodeSymbol;
		y: number;
		fontSize: number;
		hasDesc: boolean;
		bandHeight: number;
	}> = [];
	for (const symbol of symbolList) {
		const y = rowOfLine(symbol.line, geometry.linesPerRow) * rowPitch - windowStart;
		const fontSize = symbol.kind === "function" ? Math.max(7, baseFontSize - 1) : baseFontSize;
		const hasDesc = showDesc && symbol.description.length > 0;
		const bandHeight = hasDesc
			? Math.max(rowPitch, padY * 2 + fontSize + lineGap + descFontSize + 2)
			: Math.max(rowPitch, padY * 2 + fontSize + 1);
		if (y + bandHeight < 0 || y > canvasHeight) continue;
		visibleSymbols.push({ symbol, y, fontSize, hasDesc, bandHeight });
	}
	if (visibleSymbols.length === 0) return;

	// 高优先级（class > marker > function）先占坑，按扩大后的矩形高度与安全间距防重叠
	const ordered = [...visibleSymbols].sort(
		(a, b) => priorityOf(b.symbol.kind) - priorityOf(a.symbol.kind) || a.y - b.y
	);
	const placed: Array<{ top: number; bottom: number; item: (typeof visibleSymbols)[number] }> = [];
	for (const item of ordered) {
		const top = item.y;
		const bottom = top + item.bandHeight + cardGap;
		const collides = placed.some((existing) => top < existing.bottom && bottom > existing.top);
		if (collides) continue;
		placed.push({ top, bottom, item });
	}
	placed.sort((a, b) => a.top - b.top);

	for (const { item } of placed) {
		const { symbol, y, fontSize, hasDesc, bandHeight } = item;
		const accent = model.symbolColors?.[symbol.kind] || model.markerTextColor;
		const bandAlpha = symbol.kind === "class" ? 0.24 : symbol.kind === "marker" ? 0.18 : 0.14;
		context.globalAlpha = 0.94;
		context.fillStyle = withAlpha(accent, bandAlpha);
		context.fillRect(0, y, width, bandHeight);
		const stripeWidth = symbol.kind === "class" ? 3 : symbol.kind === "marker" ? 2 : 1.5;
		context.fillStyle = accent;
		context.fillRect(0, y, stripeWidth, bandHeight);

		const textX = stripeWidth + 4;
		const availW = Math.max(16, width - textX - 4);
		context.globalAlpha = symbol.kind === "function" ? 0.88 : 1;
		context.font = `${symbol.kind === "function" ? "600" : "bold"} ${fontSize}px ${fontFamily}`;
		context.fillStyle = symbol.kind === "class" ? accent : model.markerTextColor;
		context.fillText(truncateToWidth(symbol.label, availW, fontSize), textX, y + padY);

		if (hasDesc) {
			context.globalAlpha = 0.84;
			context.font = `normal ${descFontSize}px ${fontFamily}`;
			context.fillStyle = model.markerTextColor;
			context.fillText(
				truncateToWidth(symbol.description, availW, descFontSize),
				textX,
				y + padY + fontSize + lineGap
			);
		}
	}
	context.globalAlpha = 1;
}
