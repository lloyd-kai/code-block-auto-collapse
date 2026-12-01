import { throttleFrame, type Cancellable } from "../util/helpers";

const IGNORED_EVENT_ROOT_SELECTOR =
	".modal-container, .cbac-focus-modal, .cm-scroller, .workspace-sidedock";

/** 一个文档一套帧调度、尺寸与 DOM 变化观察器，主窗口最小化时弹出窗口仍能独立刷新。 */
export class WindowContext {
	readonly scheduleUpdate: Cancellable;
	private readonly observer: ResizeObserver;
	private readonly domObserver: MutationObserver | null;
	private readonly scheduleScan: Cancellable | null;
	private readonly ownerWindow: Window;
	private resolutionQuery: MediaQueryList | null = null;
	private destroyed = false;

	constructor(readonly doc: Document, onUpdate: () => void, onDomAdded?: () => void) {
		const win = doc.defaultView;
		if (!win) throw new Error("Cannot watch a document without a window");
		this.ownerWindow = win;
		this.scheduleUpdate = throttleFrame(onUpdate, win);
		this.observer = new win.ResizeObserver(() => this.scheduleUpdate());
		this.scheduleScan = onDomAdded ? throttleFrame(onDomAdded, win) : null;
		this.domObserver =
			onDomAdded && typeof win.MutationObserver === "function"
				? new win.MutationObserver((mutations) => {
						if (this.destroyed || !this.scheduleScan) return;
						for (const mutation of mutations) {
							const targetEl =
								mutation.target.nodeType === 1 ? (mutation.target as HTMLElement) : null;
							// 忽略弹窗、CodeMirror 编辑器、侧边栏及插件自身内部 DOM 变更
							if (
								targetEl?.closest(
									".modal-container, .cbac-focus-modal, .code-block-auto-collapse, .cm-editor"
								)
							) {
								continue;
							}
							const inReadingView = Boolean(
								targetEl?.closest(".markdown-preview-view, .markdown-rendered")
							);
							for (const node of Array.from(mutation.addedNodes)) {
								if (node.nodeType !== 1) continue;
								const element = node as HTMLElement;
								if (
									element.classList.contains("modal-container") ||
									element.classList.contains("cbac-focus-modal") ||
									element.classList.contains("code-block-auto-collapse")
								) {
									continue;
								}
								if (
									inReadingView
										? element.tagName === "PRE" || Boolean(element.querySelector("pre"))
										: element.matches(".markdown-preview-view, .markdown-rendered") ||
											Boolean(element.querySelector(".markdown-preview-view pre, .markdown-rendered pre"))
								) {
									this.scheduleScan();
									return;
								}
							}
						}
					})
				: null;
		if (this.domObserver && doc.body) {
			this.domObserver.observe(doc.body, { childList: true, subtree: true });
		}
		doc.addEventListener("scroll", this.onScroll, { capture: true, passive: true });
		win.addEventListener("resize", this.scheduleUpdate, { passive: true });
		win.addEventListener("focus", this.scheduleUpdate);
		this.watchResolution();
	}

	observe(element: HTMLElement): void {
		this.observer.observe(element);
	}

	unobserve(element: HTMLElement): void {
		this.observer.unobserve(element);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.scheduleUpdate.cancel();
		this.scheduleScan?.cancel();
		this.observer.disconnect();
		this.domObserver?.disconnect();
		this.doc.removeEventListener("scroll", this.onScroll, { capture: true });
		this.ownerWindow.removeEventListener("resize", this.scheduleUpdate);
		this.ownerWindow.removeEventListener("focus", this.scheduleUpdate);
		this.resolutionQuery?.removeEventListener("change", this.onResolutionChange);
		this.resolutionQuery = null;
	}

	private readonly onScroll = (event: Event): void => {
		const target = event.target;
		// 弹窗（含 CodeGlance 聚焦视图）、CM6 编辑器与侧边栏的滚动与阅读视图无关，直接忽略
		if (
			target &&
			typeof (target as Node).nodeType === "number" &&
			(target as Node).nodeType === 1 &&
			(target as HTMLElement).closest(IGNORED_EVENT_ROOT_SELECTOR)
		) {
			return;
		}
		this.scheduleUpdate();
	};

	private readonly onResolutionChange = (): void => {
		if (this.destroyed) return;
		// Mac 内屏与外接屏的 DPR 可以不同；尺寸不变也必须重新光栅化 canvas。
		this.watchResolution();
		this.scheduleUpdate();
	};

	private watchResolution(): void {
		this.resolutionQuery?.removeEventListener("change", this.onResolutionChange);
		const win = this.ownerWindow;
		this.resolutionQuery = win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`);
		this.resolutionQuery.addEventListener("change", this.onResolutionChange);
	}
}
