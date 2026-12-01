import { t, tf } from "../i18n";
import { CodeMinimap, type MinimapHost } from "../minimap/code-minimap";
import type { CodeFocusRequest } from "../modal/code-focus-modal";
import type { CodeBlockSettings } from "../settings";
import { computedStyle, createDetachedDiv } from "../util/helpers";
import { countLines } from "../util/text";

/** 视图向插件请求的能力。 */
export interface CodeBlockHost {
	readonly settings: CodeBlockSettings;
	getScrollContainer(element: HTMLElement): HTMLElement;
	/** 调整所有缩略图宽度，persist 为 true 时写入设置。 */
	requestMinimapWidth(width: number, persist: boolean): void;
	/** 打开 IDEA 风格全高代码与缩略图聚焦视图。 */
	openFocusView?(request: CodeFocusRequest): void;
}

/** 折叠时按钮与遮罩共用的最小行高兜底值。 */
const FALLBACK_LINE_HEIGHT = 21;

/** 离视口这么远就整帧跳过重算（px）。 */
const OFFSCREEN_MARGIN = 200;

/**
 * 重读源码文本的最小间隔（ms）。
 *
 * `textContent` 是 O(全文) 的字符串构建。只靠「离屏就跳过」是不够的：一个自身
 * 就占满视口的超长代码块永远不算离屏，滚动时每一帧都会重建一次整段源码字符串
 * （两万行的块约 0.6MB/帧，60fps 下是几十 MB/s 的无谓分配）。
 * 阅读视图的内容基本是静态的 —— 改动会走重新渲染而不是就地改文本 —— 所以按时间
 * 闸门抽查就够；真正需要每帧同步的是缩略图几何，那部分不受这里影响。
 */
const CONTENT_RECHECK_MS = 400;

/**
 * 一个代码块的视图：负责折叠状态、按钮、遮罩，并持有缩略图。
 *
 * 与参考实现一致，缩略图在折叠状态下依然可用（高度收敛到预览高度），
 * 点击即可展开并跳转。
 */
export class CodeBlockView implements MinimapHost {
	readonly wrapper: HTMLElement;
	readonly pre: HTMLElement;
	private readonly code: HTMLElement;
	private readonly host: CodeBlockHost;
	private readonly button: HTMLButtonElement;
	private minimap: CodeMinimap | null = null;
	private collapsed = false;
	private collapsible: boolean;
	private previewHeight: number;
	private lineCount: number;
	private contentLength: number;
	private previewMeasuredConnected = false;
	private cachedScrollContainer: HTMLElement | null = null;
	/** 上次重读源码文本的时刻（`performance.now()`，未读过的块为 -Infinity）。 */
	private contentCheckedAt = Number.NEGATIVE_INFINITY;

	constructor(host: CodeBlockHost, pre: HTMLElement, code: HTMLElement, text: string, lineCount: number) {
		this.host = host;
		this.pre = pre;
		this.code = code;
		this.lineCount = lineCount;
		this.contentLength = text.length;

		const doc = pre.ownerDocument;
		const settings = host.settings;
		// 注意：不能对 Document 调用 doc.createDiv() —— Obsidian 的 Node.prototype.createDiv
		// 会把 parent 设为 this 并执行 document.appendChild(div)，直接抛出 HierarchyRequestError。
		// 脱离父节点的包装元素必须用 doc.win.createDiv()（属于对应弹出窗口的 Window），
		// 挂载到 wrapper 内的子元素再用 wrapper.createEl()/createDiv()。
		const wrapper = createDetachedDiv(doc, "code-block-auto-collapse");
		pre.replaceWith(wrapper);
		wrapper.appendChild(pre);
		this.wrapper = wrapper;

		const actions = wrapper.createDiv({ cls: "code-block-auto-collapse__actions" });
		this.button = actions.createEl("button", { cls: "code-block-auto-collapse__expand" });
		this.button.type = "button";
		this.button.addEventListener("click", (event) => {
			event.preventDefault();
			event.stopPropagation();
			this.setCollapsed(!this.collapsed);
		});

		if (typeof host.openFocusView === "function") {
			const focusBtn = actions.createEl("button", {
				cls: "code-block-auto-collapse__focus",
				text: t("block.focusView"),
			});
			focusBtn.type = "button";
			focusBtn.setAttribute("aria-label", t("block.focusViewAria"));
			focusBtn.addEventListener("click", (event) => {
				event.preventDefault();
				event.stopPropagation();
				this.host.openFocusView?.({
					text: this.code.textContent ?? "",
					language: this.detectLanguage(),
					sourceCodeEl: this.code,
				});
			});
		}

		// 用真实元素代替伪元素，移动端也能点到
		wrapper.createDiv({ cls: "code-block-auto-collapse__fade" });

		wrapper.addEventListener("click", (event) => {
			if (!this.collapsed) return;
			const target = event.target as HTMLElement | null;
			// 缩略图与操作栏有自己的点击语义
			if (target?.closest(".code-block-auto-collapse__minimap")) return;
			if (target?.closest(".code-block-auto-collapse__actions")) return;
			const selection = doc.getSelection();
			if (selection && selection.toString().length > 0) return;
			this.setCollapsed(false);
		});

		this.collapsible = lineCount >= settings.minimumLines;
		this.previewHeight = this.computePreviewHeight(settings.previewLines);
		this.previewMeasuredConnected = wrapper.isConnected;
		wrapper.style.setProperty("--cbac-preview-height", `${this.previewHeight}px`);

		if (this.shouldHaveMinimap(settings)) {
			this.minimap = new CodeMinimap(this, wrapper, pre, code);
			this.minimap.setEmpty(lineCount > settings.minimapMaxLines);
			this.minimap.setContent(text);
			wrapper.classList.add("has-code-minimap");
		}

		if (this.collapsible) this.setCollapsed(true);
		else wrapper.classList.add("is-expanded");
		this.updateButton();
		this.minimap?.update();
	}

	/* ---------- MinimapHost ---------- */

	get settings(): CodeBlockSettings {
		return this.host.settings;
	}

	isCollapsed(): boolean {
		return this.collapsed;
	}

	getPreviewHeight(): number {
		return this.previewHeight;
	}

	expand(): void {
		this.setCollapsed(false);
	}

	getScrollContainer(): HTMLElement {
		const cached = this.cachedScrollContainer;
		const doc = this.wrapper.ownerDocument;
		if (
			cached &&
			cached.isConnected &&
			cached.ownerDocument === doc &&
			cached !== doc.scrollingElement &&
			cached !== doc.documentElement &&
			cached.contains(this.wrapper) &&
			cached.scrollHeight > cached.clientHeight
		) {
			return cached;
		}
		const resolved = this.host.getScrollContainer(this.wrapper);
		this.cachedScrollContainer =
			resolved !== doc.scrollingElement && resolved !== doc.documentElement ? resolved : null;
		return resolved;
	}

	requestWidth(width: number, persist: boolean): void {
		this.host.requestMinimapWidth(width, persist);
	}

	/* ---------- 对外方法 ---------- */

	/** 跟随滚动 / 尺寸变化刷新视窗与画面。 */
	update(): void {
		if (!this.wrapper.isConnected) return;
		// 若构造时节点尚未挂载到 DOM（后处理器常见场景），首次挂载后重测真实行高与主题顶栏 padding
		if (!this.previewMeasuredConnected) {
			this.previewMeasuredConnected = true;
			const nextHeight = this.computePreviewHeight(this.host.settings.previewLines);
			if (Math.abs(nextHeight - this.previewHeight) > 0.5) {
				this.previewHeight = nextHeight;
				this.wrapper.style.setProperty("--cbac-preview-height", `${this.previewHeight}px`);
			}
		}
		// 视口之外的代码块整帧跳过：长文档里绝大多数代码块都不在视口内，
		// 跳过它们能省掉大量无谓分配。
		if (this.isFarOffscreen()) return;
		// 在视口内的块还要再走一道时间闸门 —— 见 CONTENT_RECHECK_MS 的说明。
		if (this.contentDue()) this.syncContent();
		this.minimap?.update();
	}

	/** 是否到了可以重读源码文本的时刻；同时记下本次时刻。 */
	private contentDue(): boolean {
		const now = this.pre.ownerDocument.defaultView?.performance.now() ?? Date.now();
		if (now - this.contentCheckedAt < CONTENT_RECHECK_MS) return false;
		this.contentCheckedAt = now;
		return true;
	}

	/**
	 * 重读源码文本，行数跨越阈值时同步折叠状态。
	 *
	 * 只比长度：后处理器重建 DOM 时文本长度几乎一定会变，而「长度相同但内容不同」
	 * 在阅读视图里不可达，不值得为此付一次逐字符比较的代价。
	 */
	private syncContent(): void {
		const text = this.code.textContent ?? "";
		if (text.length === this.contentLength) return;
		this.contentLength = text.length;
		this.lineCount = countLines(text);
		this.minimap?.setContent(text);

		const collapsible = this.lineCount >= this.host.settings.minimumLines;
		if (collapsible === this.collapsible) {
			this.updateButton();
			return;
		}
		this.collapsible = collapsible;
		// 内容被改到阈值以下时必须复位折叠状态，否则 wrapper 一直挂着
		// is-collapsed（内容被 CSS 夹住），按钮却显示「收起」，点一下才恢复。
		// 反向（变长到可折叠）故意不自动收起：不把正在读的内容从用户眼前抽走。
		if (!collapsible) this.setCollapsed(false);
		else this.updateButton();
	}

	/**
	 * 是否远离视口。
	 * 用窗口视口而不是真实滚动容器：前者更大，所以判断只会偏保守（多算几次），
	 * 不会把真正可见的代码块漏掉；而拿到真实滚动容器需要沿祖先链逐个读计算样式，
	 * 那正是这里最想避免的开销。
	 */
	private isFarOffscreen(): boolean {
		const rect = this.pre.getBoundingClientRect();
		const viewHeight = this.pre.ownerDocument.defaultView?.innerHeight ?? 0;
		return rect.bottom < -OFFSCREEN_MARGIN || rect.top > viewHeight + OFFSCREEN_MARGIN;
	}

	/** 宽度变化后只刷新布局，不重建 DOM。 */
	refreshWidth(): void {
		this.minimap?.refreshWidth();
	}

	/** 内容相关设置（标记、语法高亮）变化后刷新。 */
	applySettings(): void {
		this.minimap?.applySettings();
	}

	/** 主题变化后刷新颜色与预览高度。 */
	refreshColors(): void {
		this.previewMeasuredConnected = this.wrapper.isConnected;
		this.previewHeight = this.computePreviewHeight(this.host.settings.previewLines);
		this.wrapper.style.setProperty("--cbac-preview-height", `${this.previewHeight}px`);
		this.minimap?.refreshColors();
	}

	/** 同一个标签页移入另一个原生窗口后重新绑定帧与计时器。 */
	refreshWindow(): void {
		this.cachedScrollContainer = null;
		this.contentCheckedAt = Number.NEGATIVE_INFINITY;
		this.previewMeasuredConnected = this.wrapper.isConnected;
		this.previewHeight = this.computePreviewHeight(this.host.settings.previewLines);
		this.wrapper.style.setProperty("--cbac-preview-height", `${this.previewHeight}px`);
		this.minimap?.refreshWindow();
	}

	/** 卸载或重建前调用，把 DOM 还原成原始的 `<pre>`。 */
	destroy(): void {
		this.cachedScrollContainer = null;
		this.minimap?.destroy();
		this.minimap = null;
		if (this.wrapper.parentNode) this.wrapper.replaceWith(this.pre);
	}

	private shouldHaveMinimap(settings: CodeBlockSettings): boolean {
		if (this.lineCount < settings.minimapMinLines) return false;
		return this.lineCount <= settings.minimapMaxLines || settings.outOfRangeEmpty;
	}

	private computePreviewHeight(previewLines: number): number {
		const style = computedStyle(this.code);
		const preStyle = computedStyle(this.pre);
		const fontSize = Number.parseFloat(style.fontSize);
		const lineHeight = Number.parseFloat(style.lineHeight);
		const resolved =
			Number.isFinite(lineHeight) && lineHeight > 0
				? lineHeight
				: Number.isFinite(fontSize)
					? fontSize * 1.5
					: FALLBACK_LINE_HEIGHT;
		// 兼容 Phycat 等带顶部装饰栏（padding-top: 38px）的主题：把顶部内边距与边框计入预览高度，
		// 避免折叠时装饰栏挤占正文预览行数。
		const paddingTop = Number.parseFloat(preStyle.paddingTop);
		const borderTop = Number.parseFloat(preStyle.borderTopWidth);
		const chromeTop =
			(Number.isFinite(paddingTop) && paddingTop > 0 ? paddingTop : 0) +
			(Number.isFinite(borderTop) && borderTop > 0 ? borderTop : 0);
		// 用像素而非 lh 单位：lh 需要 Chromium 109+，旧版 Electron 会让整条声明失效
		return Math.round(chromeTop + Math.max(resolved, resolved * previewLines));
	}

	private setCollapsed(value: boolean): void {
		const next = this.collapsible ? value : false;
		this.collapsed = next;
		this.wrapper.classList.toggle("is-collapsed", next);
		this.wrapper.classList.toggle("is-expanded", !next);
		this.updateButton();
		this.minimap?.update();
	}

	private detectLanguage(): string {
		for (const el of [this.code, this.pre]) {
			const match = /\blanguage-([a-z0-9_+-]+)/i.exec(el.className);
			if (match) return match[1].toLowerCase();
		}
		return "";
	}

	private updateButton(): void {
		this.button.hidden = !this.collapsible;
		this.button.textContent = this.collapsed
			? tf("block.expandWithLines", { count: this.lineCount })
			: t("block.collapse");
		this.button.setAttribute("aria-label", t(this.collapsed ? "block.expandAria" : "block.collapseAria"));
		this.button.setAttribute("aria-expanded", String(!this.collapsed));
	}
}
