## 0.3.2 (Beta / Pre-release)

> **Status: Active Development (Beta / Non-final Release)**
>
> - This is a **pre-release (`0.x.y`)** version. All versions start with `0` until the plugin reaches a stable release.
> - **Performance & compatibility are still being improved**: loading speed, rendering on very large code blocks, and compatibility across third-party Obsidian themes and plugins are still under active refinement.
> - **Platform testing**: This release has **only been manually tested on macOS desktop** (including Default and Phycat themes). Windows, Linux, and mobile have not yet been fully verified on physical devices.
> - Feedback, theme/plugin compatibility reports, and performance traces are very welcome via [GitHub Issues](https://github.com/lloyd-kai/code-block-auto-collapse/issues).

### Highlights

- **Reading view + Live Preview (CodeMirror 6)** automatic code block folding and IDEA CodeGlance-style syntax-colored minimaps (cursor/Vim-friendly auto-expand in Live Preview).
- **IDEA-style full-height CodeGlance view**: click **CodeGlance view** on any code block to open a full-height inspector with a collapsible Class/MARK/Function structure panel (click any item to expand 3-line `Func / Args / Ret` docs), virtualized code viewer, in-block search (`Cmd/Ctrl+F`) with minimap ticks, and a full-height minimap.
- **Class / Interface / Function classification & Google-style doc summaries** displayed in minimaps and the structure outline.
- **Performance & stability fixes**: fixed the `Document.createDiv()` crash on real Obsidian, virtualized Reading view lifecycle fixes, `ImageData` pixel-buffer minimap rasterizer, incremental DOM row reuse in the focus view, and modal/editor event isolation.

---

## 0.3.2（Beta / 非正式开发版）

> **状态说明：开发阶段（非正式版 / Pre-release）**
>
> - 当前为 **非正式测试版（`0.x.y`）**，在正式定版前所有版本号均以 `0` 开头。
> - **加载速度与适配仍有待改进**：超大代码块的首次加载/滚动流畅度，以及对各类第三方主题和社区插件的兼容性仍在持续打磨中。
> - **测试范围说明**：目前**仅在 macOS 桌面端完成了真机实测**（涵盖默认主题与 Phycat 等主题），Windows、Linux 与移动端尚未完成全面实测。
> - 如遇到主题样式冲突、插件兼容问题或性能卡顿，欢迎前往 [GitHub Issues](https://github.com/lloyd-kai/code-block-auto-collapse/issues) 反馈。

### 主要更新

- **双视图支持（阅读视图 + 实时预览 Live Preview）**：自动折叠长代码块并提供 IDEA CodeGlance 风格语法配色缩略图，实时预览下光标/Vim 进入代码块自动展开。
- **独立 IDEA 风格全高 CodeGlance 视图**：点击代码块上的 **CodeGlance 视图** 即可打开全高浏览弹窗，包含左侧结构大纲（默认显示类别 + 名称，点击后展开 `功能 / 参数 / 返回` 三行精简注释卡片）、中间虚拟滚动高亮代码区、框内搜索（`Cmd/Ctrl + F`）与右侧全高缩略图，彻底摆脱折叠块高度限制。
- **按 Class / Interface / Function 分类标注 + Google 风格注释摘要**：自动提取 Python Google docstring 与 JSDoc / `///` / `//` 注释首句及参数/返回值。
- **渲染与稳定性修复**：修复真实 Obsidian 中的 `Document.createDiv()` 崩溃、阅读视图虚拟滚动防误销毁、改用 `ImageData` 像素缓冲绘制缩略图、聚焦视图按行增量复用 DOM，并隔离弹窗与背景文档事件。

### Manual Installation / 手动安装

1. Download `main.js`, `manifest.json`, and `styles.css` from this release's assets.
2. Copy all three files into `<your-vault>/.obsidian/plugins/code-block-auto-collapse/`.
3. Reload Obsidian and enable **Code Block Auto Collapse** in Community Plugins.
