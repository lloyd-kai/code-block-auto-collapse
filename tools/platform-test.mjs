// Node 中的 DOM 回归：布局数据由夹具提供，测试真实组件的事件与生命周期。
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { Window, NodeFilter } from "happy-dom";

globalThis.NodeFilter = NodeFilter;
after(() => { delete globalThis.NodeFilter; });

const temporary = mkdtempSync(join(tmpdir(), "cbac-platform-"));
const source = (path) => fileURLToPath(new URL(path, import.meta.url));
const stub = join(temporary, "obsidian.ts");
writeFileSync(stub, `
import { StateField } from "@codemirror/state";
export const getLanguage = () => "en";
export const editorLivePreviewField = StateField.define({
  create: () => true,
  update: (value) => value,
});
export class MarkdownRenderChild {
  constructor(containerEl) { this.containerEl = containerEl; }
  onunload() {}
}
export class Modal {
  constructor(app) {
    this.app = app;
    this.modalEl = document.body.createDiv({ cls: "modal" });
    this.contentEl = this.modalEl.createDiv({ cls: "modal-content" });
  }
  open() { this.onOpen(); }
  close() { this.onClose(); this.modalEl.remove(); }
  onOpen() {}
  onClose() {}
}
export class PluginSettingTab {}
export class Plugin {
  cleanups = [];
  extensions = [];
  constructor(app) { this.app = app; }
  async loadData() { return null; }
  async saveData() {}
  registerEvent(ref) { this.cleanups.push(ref); }
  registerMarkdownPostProcessor(callback) { this.processor = callback; }
  registerEditorExtension(ext) { this.extensions.push(ext); }
  addSettingTab() {}
}
`);
const bundle = join(temporary, "platform.cjs");
buildSync({
	stdin: { contents: [
		`export { default as Plugin } from ${JSON.stringify(source("../src/main.ts"))};`,
		`export { editorLivePreviewField } from "obsidian";`,
		`export { EditorState } from "@codemirror/state";`,
		`export { EditorView } from "@codemirror/view";`,
		...[
			"../src/platform/window-context.ts", "../src/platform/wheel-steps.ts",
			"../src/minimap/code-minimap.ts", "../src/settings.ts",
			"../src/editor/live-preview-extension.ts",
		].map((path) => `export * from ${JSON.stringify(source(path))};`),
	].join("\n"), resolveDir: source("..") },
	alias: { obsidian: stub }, nodePaths: [source("../node_modules")], bundle: true, platform: "node", format: "cjs", outfile: bundle,
});
const {
	Plugin,
	WindowContext,
	WheelSteps,
	CodeMinimap,
	DEFAULT_SETTINGS,
	editorLivePreviewField,
	EditorState,
	EditorView,
	createLivePreviewExtension,
	toggleCodeBlockEffect,
	resetLivePreviewHost,
} = await import(pathToFileURL(bundle).href);
after(() => rmSync(temporary, { recursive: true, force: true }));

const migrations = new WeakMap();
function fixture(t, dpr = 1) {
	const win = new Window({ width: 1200, height: 800 });
	t.after(() => win.happyDOM.abort());
	const frames = new Map();
	let frame = 0;
	win.requestAnimationFrame = (callback) => { frames.set(++frame, callback); return frame; };
	win.cancelAnimationFrame = (id) => frames.delete(id);
	const flush = () => { const pending = [...frames.values()]; frames.clear(); pending.forEach((callback) => callback(0)); };
	Object.defineProperty(win, "devicePixelRatio", { value: dpr, writable: true });
	const queries = [];
	win.matchMedia = (media) => {
		const query = new win.EventTarget();
		query.media = media;
		query.matches = false;
		queries.push(query);
		return query;
	};
	const observers = [];
	win.ResizeObserver = class {
		observed = new Set();
		constructor(callback) { this.callback = callback; observers.push(this); }
		observe(element) { this.observed.add(element); }
		unobserve(element) { this.observed.delete(element); }
		disconnect() { this.observed.clear(); }
	};
	const createDetachedEl = (tag, options = {}) => {
		const element = win.document.createElement(tag);
		if (options.cls) element.className = options.cls;
		if (options.text) element.textContent = options.text;
		return element;
	};
	win.createEl = createDetachedEl;
	win.createDiv = (options) => createDetachedEl("div", options);
	win.createSpan = (options) => createDetachedEl("span", options);
	Object.defineProperty(win.document, "win", { configurable: true, value: win });
	const createEl = function(tag, options = {}) {
		const doc = this.nodeType === 9 ? this : this.ownerDocument;
		const element = doc.createElement(tag);
		if (options.cls) element.className = options.cls;
		if (options.text) element.textContent = options.text;
		// 严格对齐真实 Obsidian enhance.js：Node.prototype.createEl 会直接调用 this.appendChild(element)，
		// 对 Document（nodeType === 9）调用必须抛错，防止回归 HierarchyRequestError。
		this.appendChild(element);
		return element;
	};
	for (const prototype of [win.Document.prototype, Object.getPrototypeOf(win.document), win.HTMLElement.prototype]) {
		prototype.createEl = createEl;
		prototype.createDiv = function(options) { return createEl.call(this, "div", options); };
		prototype.createSpan = function(options) { return createEl.call(this, "span", options); };
	}
	win.HTMLElement.prototype.empty = function() { this.replaceChildren(); };
	win.HTMLElement.prototype.onWindowMigrated = function(callback) {
		migrations.set(this, callback);
		return () => migrations.delete(this);
	};
	win.HTMLElement.prototype.setPointerCapture = function(id) { this.captured = id; };
	win.HTMLElement.prototype.releasePointerCapture = function() { this.captured = null; };
	let canvasClears = 0;
	win.HTMLCanvasElement.prototype.getContext = () => ({
		setTransform() {},
		clearRect() { canvasClears++; },
		fillRect() {},
		fillText() {},
	});
	const size = (element, values) => Object.entries(values).forEach(([name, value]) => {
		Object.defineProperty(element, name, { configurable: true, value });
	});
	const rect = { top: 0, bottom: 500, height: 500, left: 0, right: 120, width: 120 };
	win.HTMLElement.prototype.getBoundingClientRect = () => rect;
	size(win.document.body, { clientHeight: 500, scrollHeight: 5000 });
	win.document.body.scrollTo = (options) => { win.document.body.lastScroll = options; };
	return { win, doc: win.document, frames, flush, queries, observers, size, getCanvasClears: () => canvasClears };
}

function minimap(t, settings = {}) {
	const f = fixture(t);
	const wrapper = f.doc.body.createDiv();
	const pre = wrapper.createEl("pre");
	const code = pre.createEl("code");
	code.style.lineHeight = "21px";
	code.style.fontSize = "14px";
	code.textContent = Array.from({ length: 150 }, (_, index) => `const line${index} = ${index};`).join("\n");
	f.size(wrapper, { clientWidth: 600 });
	f.size(pre, { scrollHeight: 3150, clientHeight: 210 });
	const host = {
		settings: { ...DEFAULT_SETTINGS, ...settings }, collapsed: true, widths: [], expansions: 0,
		isCollapsed() { return this.collapsed; }, getPreviewHeight() { return 210; },
		expand() { this.collapsed = false; this.expansions++; },
		getScrollContainer: () => f.doc.body,
		requestWidth(width, persist) { this.widths.push({ width, persist }); },
	};
	const component = new CodeMinimap(host, wrapper, pre, code);
	component.setContent(code.textContent);
	component.update();
	t.after(() => component.destroy());
	const element = wrapper.querySelector(".code-block-auto-collapse__minimap");
	const pointer = (type, options = {}) => element.dispatchEvent(new f.win.PointerEvent(type, {
		bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: 60, clientY: 100, ...options,
	}));
	return { ...f, wrapper, component, element, host, pointer };
}

test("popout frames run even when the main window does not flush", (t) => {
	const main = fixture(t), popout = fixture(t);
	let updates = 0;
	const a = new WindowContext(main.doc, () => assert.fail("Main window must not update"));
	const b = new WindowContext(popout.doc, () => updates++);
	t.after(() => { a.destroy(); b.destroy(); });
	popout.doc.dispatchEvent(new popout.win.Event("scroll"));
	popout.win.dispatchEvent(new popout.win.Event("resize"));
	assert.equal(popout.frames.size, 1);
	popout.flush();
	assert.equal(updates, 1);
	assert.equal(main.frames.size, 0);
	assert.equal(popout.observers.length, 1);
});

test("moving between Retina and external displays repaints and re-arms the DPR query", (t) => {
	const f = fixture(t, 2);
	let updates = 0;
	const context = new WindowContext(f.doc, () => updates++);
	t.after(() => context.destroy());
	const previous = f.queries[0];
	f.win.devicePixelRatio = 1;
	previous.dispatchEvent(new f.win.Event("change"));
	assert.equal(f.queries.at(-1).media, "(resolution: 1dppx)");
	f.flush();
	assert.equal(updates, 1);
	previous.dispatchEvent(new f.win.Event("change"));
	assert.equal(f.frames.size, 0, "Old DPR listener must be removed");
});

test("closing a context cancels pending frames, observers and all event listeners", (t) => {
	const f = fixture(t);
	const context = new WindowContext(f.doc, () => assert.fail("Closed context updated"));
	context.observe(f.doc.body);
	context.scheduleUpdate();
	context.destroy(); context.destroy();
	f.doc.dispatchEvent(new f.win.Event("scroll"));
	f.win.dispatchEvent(new f.win.Event("resize"));
	f.win.dispatchEvent(new f.win.Event("focus"));
	f.queries[0].dispatchEvent(new f.win.Event("change"));
	assert.equal(f.frames.size, 0);
	assert.equal(f.observers[0].observed.size, 0);
});

test("fractional trackpad deltas accumulate and direction changes immediately", () => {
	const steps = new WheelSteps();
	assert.equal(steps.consume(8, 0), 0);
	assert.equal(steps.consume(8, 0), 0);
	assert.equal(steps.consume(8, 0), 1);
	steps.consume(12, 0);
	assert.equal(steps.consume(-24, 0), -1);
	assert.equal(steps.consume(3, 1), 3);
	assert.equal(steps.consume(1, 2), 9);
	assert.equal(steps.consume(Number.NaN, 0), 0);
});

test("Control-click and a lone pointerup do not expand code", (t) => {
	const f = minimap(t, { jumpOn: "up" });
	f.pointer("pointerdown", { ctrlKey: true });
	f.pointer("pointerup", { ctrlKey: true });
	f.pointer("pointerup");
	assert.equal(f.host.expansions, 0);
});

test("pointer cancellation and lost capture never jump or leave a stale drag", (t) => {
	const f = minimap(t, { jumpOn: "up" });
	f.pointer("pointerdown"); f.pointer("pointercancel"); f.pointer("pointerup");
	assert.equal(f.host.expansions, 0);
	f.pointer("pointerdown", { clientX: 1 });
	assert(f.element.classList.contains("is-resizing"));
	f.pointer("lostpointercapture");
	assert(!f.element.classList.contains("is-resizing"));
	assert.equal(f.host.widths.at(-1).persist, true);
});

test("a valid release expands code; destroy cancels the queued navigation", (t) => {
	const f = minimap(t, { jumpOn: "up" });
	f.pointer("pointerdown"); f.pointer("pointerup");
	assert.equal(f.host.expansions, 1);
	f.component.destroy();
	assert.equal(f.frames.size, 0);
	assert.equal(f.doc.body.lastScroll, undefined);
});

test("canvas backing size follows the owning window DPR", (t) => {
	const f = minimap(t);
	f.win.devicePixelRatio = 2;
	f.flush();
	const canvas = f.wrapper.querySelector("canvas");
	assert.equal(canvas.width, 240);
	f.win.devicePixelRatio = 1;
	f.component.update(); f.flush();
	assert.equal(canvas.width, 120);
});

test("pinch and horizontal wheel gestures remain native while a preview is visible", (t) => {
	const f = minimap(t, { wheelMoveCodeLens: true });
	f.component.lens.show(["a", "b", "c"], 1, 100);
	for (const options of [{ deltaY: 20, ctrlKey: true }, { deltaX: 30, deltaY: 2 }]) {
		const event = new f.win.WheelEvent("wheel", { cancelable: true, ...options });
		// Happy DOM 的 WheelEvent 暂未实现 MouseEvent 的修饰键字段。
		Object.defineProperty(event, "ctrlKey", { value: options.ctrlKey ?? false });
		f.element.dispatchEvent(event);
		assert.equal(event.defaultPrevented, false);
	}
});

test("window migration cancels old frames and renders on the new window", (t) => {
	const f = minimap(t), other = fixture(t, 2);
	other.doc.body.appendChild(other.doc.adoptNode(f.wrapper));
	f.component.refreshWindow();
	assert.equal(f.frames.size, 0);
	assert(other.frames.size > 0);
	other.flush();
	assert.equal(f.wrapper.querySelector("canvas").width, 240);
});

test("plugin reload finds existing popouts, migrates observations and releases closed documents", async (t) => {
	const main = fixture(t), popout = fixture(t);
	globalThis.window = main.win; globalThis.document = main.doc;
	t.after(() => { delete globalThis.window; delete globalThis.document; });
	const root = popout.doc.body.createDiv({ cls: "markdown-preview-view" });
	root.innerHTML = "<pre><code>a\nb\nc\nd\ne</code></pre>";
	const handlers = new Map();
	const workspace = {
		on(name, callback) { handlers.set(name, callback); return () => handlers.delete(name); },
		onLayoutReady(callback) { callback(); },
		iterateAllLeaves(callback) { callback({ view: { getViewType: () => "markdown", containerEl: popout.doc.body } }); },
	};
	const plugin = new Plugin({ workspace });
	await plugin.onload();
	const wrapper = root.querySelector(".code-block-auto-collapse");
	assert(wrapper);
	assert.equal(plugin.windows.size, 2);
	assert(popout.observers[0].observed.has(wrapper));
	main.doc.body.appendChild(main.doc.adoptNode(wrapper));
	migrations.get(wrapper)(main.win);
	assert(!popout.observers[0].observed.has(wrapper));
	assert(main.observers[0].observed.has(wrapper));
	handlers.get("window-close")(null, popout.win);
	assert.equal(plugin.windows.size, 1);
	plugin.onunload(); plugin.cleanups.forEach((cleanup) => cleanup());
	assert.equal(plugin.windows.size, 0);
	assert.equal(plugin.views.size, 0);
	assert.equal(migrations.has(wrapper), false);
	assert(main.doc.querySelector("pre"));
});

test("canvas dirty check skips unchanged redraws and repaints on DPR or theme change", (t) => {
	const f = minimap(t);
	f.flush();
	assert.equal(f.getCanvasClears(), 1);
	f.component.update(); f.flush();
	f.component.update(); f.flush();
	assert.equal(f.getCanvasClears(), 1, "Unchanged geometry and DPR must not redraw canvas");
	f.win.devicePixelRatio = 2;
	f.component.update(); f.flush();
	assert.equal(f.getCanvasClears(), 2);
	f.component.refreshColors(); f.flush();
	assert.equal(f.getCanvasClears(), 3);
});

test("hover preview uses latest pointer position after delay and reuses DOM on same line", (t) => {
	const f = minimap(t);
	const timers = [];
	f.win.setTimeout = (callback) => { timers.push(callback); return timers.length; };
	f.win.clearTimeout = () => {};
	f.pointer("pointermove", { clientX: 60, clientY: 10 });
	f.pointer("pointermove", { clientX: 60, clientY: 200 });
	assert.equal(timers.length, 1);
	timers[0]();
	const currentBefore = f.wrapper.querySelector(".code-block-auto-collapse__lens-line.is-current");
	assert(currentBefore);
	const lineNumber = currentBefore.querySelector(".code-block-auto-collapse__lens-number").textContent;
	assert(Number(lineNumber) > 10, `Expected preview near latest pointer Y, got line ${lineNumber}`);
	// 微动但仍落在同一行时，不重建 DOM 节点
	f.pointer("pointermove", { clientX: 60, clientY: 200 });
	const currentAfter = f.wrapper.querySelector(".code-block-auto-collapse__lens-line.is-current");
	assert.equal(currentAfter, currentBefore);
});

test("lowering collapse threshold rebuilds previously undecorated short blocks and shows line count", async (t) => {
	const main = fixture(t);
	globalThis.window = main.win; globalThis.document = main.doc;
	t.after(() => { delete globalThis.window; delete globalThis.document; });
	const root = main.doc.body.createDiv({ cls: "markdown-preview-view" });
	root.innerHTML = "<pre><code>a\nb\nc</code></pre>";
	const workspace = {
		on: () => () => {},
		onLayoutReady(callback) { callback(); },
		iterateAllLeaves(callback) { callback({ view: { getViewType: () => "markdown", containerEl: main.doc.body } }); },
	};
	const plugin = new Plugin({ workspace });
	await plugin.onload();
	t.after(() => plugin.onunload());
	assert.equal(root.querySelector(".code-block-auto-collapse"), null);
	plugin.settings.minimumLines = 3;
	plugin.rebuildAllViews();
	const wrapper = root.querySelector(".code-block-auto-collapse");
	assert(wrapper, "Short block must be decorated after threshold is lowered");
	const button = wrapper.querySelector(".code-block-auto-collapse__expand");
	assert.equal(button.textContent, "Expand code (3 lines)");
	const focusButton = wrapper.querySelector(".code-block-auto-collapse__focus");
	assert(focusButton, "Decorated block must expose CodeGlance focus button");
});

test("virtual-scrolled detached reading sections survive scroll frames and skip mermaid blocks", async (t) => {
	const main = fixture(t);
	globalThis.window = main.win; globalThis.document = main.doc;
	t.after(() => { delete globalThis.window; delete globalThis.document; });
	const root = main.doc.body.createDiv({ cls: "markdown-preview-view" });
	const section = root.createDiv({ cls: "el-pre" });
	const pre = section.createEl("pre");
	pre.style.paddingTop = "38px";
	const code = pre.createEl("code");
	code.style.lineHeight = "20px";
	code.textContent = Array.from({ length: 120 }, (_, i) => `const x${i} = ${i};`).join("\n");
	const mermaidSection = root.createDiv({ cls: "el-pre" });
	mermaidSection.innerHTML = "<pre class=\"language-mermaid\"><code>graph TD\nA-->B\nB-->C\nC-->D\nD-->E</code></pre>";
	const workspace = {
		on: () => () => {},
		onLayoutReady(callback) { callback(); },
		iterateAllLeaves(callback) { callback({ view: { getViewType: () => "markdown", containerEl: main.doc.body } }); },
	};
	const plugin = new Plugin({ workspace });
	await plugin.onload();
	t.after(() => plugin.onunload());
	assert.equal(mermaidSection.querySelector(".code-block-auto-collapse"), null, "Mermaid block must be skipped");
	const wrapper = section.querySelector(".code-block-auto-collapse");
	assert(wrapper, "Code block must be decorated");
	assert.equal(wrapper.style.getPropertyValue("--cbac-preview-height"), "198px", "Preview height must include theme padding-top");
	// 模拟 Obsidian 阅读视图虚拟卸载 section（wrapper.isConnected 为 false 但仍在 section 内）
	section.remove();
	main.doc.dispatchEvent(new main.win.Event("scroll"));
	main.flush();
	assert.equal(plugin.views.size, 1, "Virtualized section must not be destroyed while cached");
	assert(wrapper.querySelector(".code-block-auto-collapse__minimap"), "Minimap must survive virtual scroll detach");
});

test("Live Preview extension collapses long blocks, expands on cursor entry, and toggles back", (t) => {
	t.after(() => resetLivePreviewHost());
	const lines = [
		"# Title",
		"",
		"```ts",
		...Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`),
		"```",
		"",
		"After block",
	];
	const doc = lines.join("\n");
	const host = {
		settings: { ...DEFAULT_SETTINGS },
		requestMinimapWidth() {},
		registerEditorView() {},
		unregisterEditorView() {},
	};
	const ext = createLivePreviewExtension(host);
	let state = EditorState.create({
		doc,
		selection: { anchor: 0 },
		extensions: [editorLivePreviewField, ext],
	});
	const countDecorations = (s) => {
		let count = 0;
		for (const set of s.facet(EditorView.decorations)) {
			const resolved = typeof set === "function" ? set(s) : set;
			const cursor = resolved.iter();
			while (cursor.value) {
				count++;
				cursor.next();
			}
		}
		return count;
	};
	const blockStart = doc.indexOf("```ts");
	const insideBlock = doc.indexOf("const line5");
	// 初始光标在块外：生成折叠替换装饰
	assert.equal(countDecorations(state), 1);
	// 光标进入代码块：自动展开并切为块尾收起按钮装饰
	state = state.update({ selection: { anchor: insideBlock } }).state;
	const afterCursor = state.facet(EditorView.decorations)[0].iter();
	assert.equal(afterCursor.from, afterCursor.to, "Cursor inside block must replace collapse with expanded footer widget");
	// 主动收起并移出光标：重新变为折叠区间替换装饰
	state = state.update({
		selection: { anchor: 0 },
		effects: toggleCodeBlockEffect.of({ from: blockStart, expand: false }),
	}).state;
	const afterCollapse = state.facet(EditorView.decorations)[0].iter();
	assert(afterCollapse.to > afterCollapse.from, "Collapsed block must span hidden lines");
});

test("CodeFocusModal opens with Google doc descriptions, reuses DOM rows on scroll, and isolates background scroll", async (t) => {
	const main = fixture(t);
	globalThis.window = main.win; globalThis.document = main.doc;
	t.after(() => { delete globalThis.window; delete globalThis.document; });
	main.win.HTMLElement.prototype.addClass = function(...cls) { this.classList.add(...cls); };
	main.win.HTMLElement.prototype.removeClass = function(...cls) { this.classList.remove(...cls); };
	main.win.HTMLElement.prototype.setText = function(text) { this.textContent = text; };
	main.win.HTMLElement.prototype.appendText = function(text) { this.appendChild(this.ownerDocument.createTextNode(text)); };
	let bgUpdates = 0;
	const ctx = new WindowContext(main.doc, () => bgUpdates++);
	t.after(() => ctx.destroy());
	const workspace = { on: () => () => {}, onLayoutReady() {}, iterateAllLeaves() {} };
	const plugin = new Plugin({ workspace });
	await plugin.onload();
	t.after(() => plugin.onunload());
	const code = [
		"// MARK: - Core",
		"/** 核心调度引擎，负责调度任务。 */",
		"export class Engine {",
		"  // 启动主循环",
		"  public run() {}",
		"}",
		...Array.from({ length: 120 }, (_, i) => `const v${i} = ${i};`),
	].join("\n");
	plugin.openFocusView({ text: code, language: "ts" });
	main.flush();
	const modal = main.doc.querySelector(".cbac-focus-modal");
	assert(modal, "Focus modal must open");
	const outlineItems = modal.querySelectorAll(".cbac-focus-outline-item");
	assert.equal(outlineItems.length, 3, "Outline must list MARK, class Engine, and run()");
	// 默认仅显示类别 + 名字，不展开详情卡片
	assert.equal(modal.querySelectorAll(".cbac-focus-outline-doc").length, 0, "Outline doc cards must stay collapsed by default");
	// 点击 class 项后展开三行详情卡片（功能 / 参数 / 返回）
	outlineItems[1].click();
	const expandedDocRows = modal.querySelectorAll(".cbac-focus-outline-doc-row");
	assert.equal(expandedDocRows.length, 3, "Clicked class outline item must reveal 3 structured doc rows");
	assert.equal(expandedDocRows[0].querySelector(".cbac-focus-outline-doc-val")?.textContent, "核心调度引擎，负责调度任务。");
	// 再次点击同一项收起详情卡片
	modal.querySelectorAll(".cbac-focus-outline-item")[1].click();
	assert.equal(modal.querySelectorAll(".cbac-focus-outline-doc").length, 0, "Clicking expanded item again must collapse doc card");
	assert(modal.querySelector(".cbac-focus-minimap canvas"), "Focus modal must include minimap canvas");
	const firstRowBefore = modal.querySelector(".cbac-focus-line");
	assert(firstRowBefore, "Focus modal must render visible code lines");
	// 弹窗内滚动不应触发背景 WindowContext 更新，且已有可见行复用不重建
	const scroller = modal.querySelector(".cbac-focus-scroller");
	scroller.scrollTop = 22;
	scroller.dispatchEvent(new main.win.Event("scroll"));
	main.flush();
	assert.equal(bgUpdates, 0, "Scroll inside focus modal must not trigger background document updates");
	assert.equal(modal.querySelector(".cbac-focus-line"), firstRowBefore, "Visible row DOM must be reused incrementally");
	modal.querySelector(".cbac-focus-btn.is-close").click();
	assert.equal(main.doc.querySelector(".cbac-focus-modal"), null, "Close button must tear down modal");
});
