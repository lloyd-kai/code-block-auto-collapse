# Code Block Auto Collapse

[![CI](https://github.com/lloyd-kai/code-block-auto-collapse/actions/workflows/ci.yml/badge.svg)](https://github.com/lloyd-kai/code-block-auto-collapse/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/lloyd-kai/code-block-auto-collapse?include_prereleases&label=release)](https://github.com/lloyd-kai/code-block-auto-collapse/releases)
[![Obsidian](https://img.shields.io/badge/Obsidian-1.13.0%2B-7c3aed)](https://obsidian.md)
[![License: MIT](https://img.shields.io/github/license/lloyd-kai/code-block-auto-collapse)](LICENSE)

**English** · [中文](#中文说明)

**Version 0.3.2** (Beta / Pre-release) · requires Obsidian **1.13.0** or newer · macOS-tested

> **Development Status (Beta / Non-final Release)**
>
> This plugin is currently in **active development** (all pre-release versions start with `0`, e.g. `0.3.2`). Loading speed on very large code blocks and compatibility across third-party themes and plugins are still being improved. **So far this build has only been tested on macOS desktop**; Windows, Linux, and mobile have not yet been fully verified on physical devices.

A long fenced code block can swallow a whole note. Inspired by JetBrains IDEA's [CodeGlance](https://github.com/vektah/CodeGlance) / [CodeGlance Pro](https://github.com/Nasller/CodeGlancePro), this plugin keeps code blocks compact in both **Reading view** and **Live Preview**, gives long blocks a syntax-colored minimap with class/comment labels, and provides a full-height **CodeGlance view** inspector.

## What it does

**Collapse (Reading view & Live Preview).** Code blocks with four or more lines collapse automatically and show their total line count on the expand button (for example, **Expand code (160 lines)**). In Live Preview, moving the cursor (including Vim navigation) into a block automatically expands it for editing without touching your Markdown source.

**Minimap with class & Google-style doc labels.** Code blocks with more than 100 lines get a navigation minimap drawn with your active theme's syntax colors, class/interface/struct/enum classification labels, Google-style doc comment summaries, and MARK/region labels. You can:

- click the minimap to jump to that position,
- drag the viewport rectangle to scroll precisely,
- hover to preview the nearby code,
- drag the inner edge to change the width,
- scroll the document with the wheel as usual,
- focus the minimap and use `↑` `↓` `PageUp` `PageDown` `Home` `End`.

**IDEA-style CodeGlance view.** Click **CodeGlance view** on any code block to open a full-height code inspector so the minimap is no longer limited to the collapsed block's height. It includes a collapsible left structure outline (shows badge + name by default; click any `class` / `interface` / `fn` to expand a 3-line `Func / Args / Ret` card), a virtualized code reader, in-block search (`Cmd/Ctrl+F`) with minimap match ticks, and a full-height minimap on the right.

## How the minimap renders

The rendering follows the CodeGlance / CodeGlance Pro approach, which is what makes the thumbnail read like a text texture instead of a solid block:

- Each source line is mapped to `Pixels Per Line` rows (default 4). Tab counts as four columns, and a line wider than the minimap is clipped rather than squeezed.
- **Clean** style fills a uniform weight per character; **Accurate** style uses per-character top/bottom ink coverage measured from the Courier font, so the thumbnail keeps the shape of the text.
- Syntax colors come from the tokens Obsidian already rendered, with a lexical fallback (strings, comments, numbers, common keywords) when a block has no token spans.
- `Proportional` keeps a stable row pitch and pans the canvas window while you scroll; `Fit` compresses the whole block into the visible height.

Everything is configurable in **Settings → Code Block Auto Collapse**, grouped into five sections: Collapse, Minimap, Viewport, Interaction, and Rendering.

The interface follows Obsidian's own language: it is English by default and switches to Chinese automatically when Obsidian runs in Chinese. The plugin adds no interface of its own beyond the toggle on each code block and one settings tab.

## Settings overview

| Group | Options |
|---|---|
| Collapse | minimum lines to collapse, preview lines |
| Minimap | minimum/maximum lines, keep empty area out of range, pixels per line, height mode, render style, alignment, width, lock width, auto-shrink |
| Viewport | viewport color, border color, border width |
| Interaction | click behavior (code position / mouse position), jump on, scroll only, hover preview, wheel moves preview |
| Rendering | syntax highlighting, class labels, function labels, comment descriptions, markers, marker pattern, marker font scale |

## Styling

The plugin decorates with a single wrapper class and a small set of CSS variables, so a theme or a CSS snippet can restyle it without touching Obsidian's own code.

The wrapper is `.code-block-auto-collapse`. State lives in additional classes: `is-collapsed`, `has-code-minimap`, `is-minimap-left`. Inner elements use the `code-block-auto-collapse__` prefix — `__expand`, `__fade`, `__minimap`, `__minimap-canvas`, `__minimap-viewport`, `__lens`, `__lens-line`, `__lens-number`, `__lens-text`.

| Variable | Controls | Written at runtime |
|---|---|---|
| `--cbac-preview-height` | Height kept visible while a block is collapsed | Yes — from **Preview lines** |
| `--cbac-minimap-width` | Width of the minimap column | Yes — from **Minimap width** and the edge drag |
| `--cbac-canvas-height` | Height of the minimap canvas | Yes |
| `--cbac-viewport-color` | Fill of the viewport rectangle | Yes — from **Viewport color** |
| `--cbac-viewport-color-strong` | Fill while the viewport is hovered or dragged | Yes |
| `--cbac-viewport-border` | Border color of the viewport rectangle | Yes — from **Viewport border color** |
| `--cbac-viewport-border-width` | Border width, in pixels | Yes — from **Viewport border width** |
| `--cbac-fade-height` | Height of the fade above the expand button | **No** — CSS only |

The last column is the one that matters. Seven of these are rewritten by the plugin on every layout pass, so overriding them in a snippet will not stick — change the matching setting instead. `--cbac-fade-height` is the only one that is yours to set:

```css
.code-block-auto-collapse {
	--cbac-fade-height: 5em;
}
```

Everything else is drawn from Obsidian's own variables — `--text-normal`, `--background-primary`, `--code-background`, `--font-monospace`, `--font-ui-small`, `--interactive-accent`, `--background-modifier-border` — so the plugin follows the active theme instead of hard-coding colors.

## Install

### From GitHub Releases

1. Download `main.js`, `manifest.json`, and `styles.css` from [GitHub Releases](https://github.com/lloyd-kai/code-block-auto-collapse/releases) (look for the latest `0.x.y` Beta / Pre-release).
2. Place the three files in `<vault>/.obsidian/plugins/code-block-auto-collapse/`. Create the folder if needed.
3. Enable **Code Block Auto Collapse** in Obsidian's community plugins settings.

### Build from source

1. Run `npm install` and then `npm run build`.
2. Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/code-block-auto-collapse/`.
3. Enable **Code Block Auto Collapse** in Obsidian's community plugins settings.

### Develop on macOS

Use Node.js 22 (`nvm use` reads `.nvmrc`) and run `npm ci` after moving this
repository from another computer. Native dependencies in `node_modules` must be
installed for the current OS and CPU.

```bash
npm ci
npm run preflight
npm run install:local -- --vault "/Users/you/Documents/My Vault"
```

Open the vault in Obsidian first so its `.obsidian` directory exists. The install
command builds and copies only the three runtime files, preserving notes and
`data.json`. Reload the plugin after installing. This command uses the default
`.obsidian` configuration directory.

Each native window now owns its animation frames, size observer and display-scale
listener. Moving a tab between windows rebinds rendering to its new window;
changing between Retina and external displays repaints at the current pixel
density. Control-click and pinch gestures keep their native behavior, and hover
preview scrolling accumulates small trackpad deltas. See [macOS verification](MACOS_TESTING.md).

## Development

```text
src/main.ts                       Plugin entry, events, settings persistence
src/settings.ts                   Settings shape and validation
src/settings-tab.ts               Declarative settings tab
src/i18n.ts                       Interface text (English base, Chinese auto-switch)
src/types.ts                      Enum literal types
src/code-blocks/                  Reading-view decoration and collapsed view
src/editor/                       Live Preview (CodeMirror 6) folding and minimap overlay
src/modal/                        Full-height IDEA-style CodeGlance focus modal
src/minimap/geometry.ts           Minimap geometry and line/coordinate mapping
src/minimap/code-minimap.ts       Minimap component (drawing, viewport, interaction)
src/platform/                     Per-window context (popouts, DPR) and wheel/trackpad steps
src/render/                       ImageData rasterizer, glyphs, syntax colors, symbol/doc parser
src/preview/code-lens.ts          Hover code preview
src/util/                         Numeric, DOM, color, and text helpers
tools/bump-version.mjs                Syncs versions across manifest, package, versions, and README
tools/generate-character-weights.mjs  Generates the glyph weight table from upstream CodeGlance Pro
tools/install-local.mjs               Installs built runtime files into a local Obsidian vault
tools/package-release.mjs             Syncs release/ and packs the release ZIP
tools/validate-submission.mjs         Submission checks (manifest constraints, version agreement, artifact hashes)
tools/smoke-test.mjs                  Pure-logic smoke tests
tools/platform-test.mjs               Happy DOM window, input, Live Preview, and modal regressions
eslint.config.mjs                     ESLint config matching the official community plugin review
.github/workflows/ci.yml              Lint, test, build (Linux/Windows/macOS), audit, and submission check
.github/workflows/pr-hygiene.yml      PR Conventional Commit title, forbidden-file, and branch checks
.github/workflows/release.yml         Tag-driven release: validate, build, attest, and publish GitHub Release
.github/workflows/sync-labels.yml     Declarative label sync from .github/labels.yml
.github/CODEOWNERS                    Automatic PR review routing
.github/release.yml                   Categorized release notes and new-contributor highlights
CODE_OF_CONDUCT.md                    Community standards (Contributor Covenant 2.1)
manifest.json / versions.json / styles.css / main.js
release/code-block-auto-collapse/     Ready-to-copy plugin directory
code-block-auto-collapse-<version>.zip  Release archive
```

`main.js`, `release/`, and the ZIP are build outputs and are **not committed** — `main.js` is distributed as a GitHub release asset only, as the community directory requires.

### Scripts

- `npm run build` runs `tsc --noEmit` first, then bundles with esbuild.
- `npm test` runs pure-logic smoke tests plus DOM lifecycle, input and local-install regressions. The DOM suite runs in Node with Happy DOM; it does not launch Obsidian.
- `npm run lint` runs the official [`eslint-plugin-obsidianmd`](https://github.com/obsidianmd/eslint-plugin) rule set, which is what Obsidian's reviewers check against. It currently reports **zero errors and zero warnings**.
- `npm run bump -- <x.y.z>` syncs the version number across `manifest.json`, `package.json`, `package-lock.json`, `versions.json`, and both halves of `README.md` (pass `--reset-versions` to reset `versions.json`).
- `npm run release` builds, syncs `release/code-block-auto-collapse/`, and packs `code-block-auto-collapse-<version>.zip` from the same in-memory artifacts — so the three can never drift apart.
- `npm run validate` checks the submission requirements mechanically: manifest field constraints, version agreement across `manifest.json` / `package.json` / `versions.json` / the ZIP name, and that the root `main.js`, the `release/` copy, and the copy inside the ZIP are byte-identical. It also enforces the rules the community directory scanner applies — `main.js` must not be tracked by Git, the README must carry a disclosures section, and `package.json` must expose a build script the scanner can find.
- `npm run preflight` runs `lint` → `test` → `release` → `validate` in one go. This is the command to run before every release.
- `npm run weights` regenerates `src/render/character-weights.ts` from the upstream [CodeGlance Pro](https://github.com/Nasller/CodeGlancePro) source. It needs a local clone, which is **not** shipped with this repo — clone it first:
  `git clone --depth 1 https://github.com/Nasller/CodeGlancePro.git _CodeGlancePro`.
  The generated table is committed, so this is only needed when re-verifying the numbers.

The bug history lives in [CHANGELOG.md](CHANGELOG.md), and the source is organised by concern under [`src/`](src).

### Releasing

```bash
npm run release
```

That single command does everything needed to ship:

1. `tsc --noEmit` type-checks the whole `src/` tree.
2. esbuild bundles and minifies `src/main.ts` into `main.js` (about 110 KB).
3. The three runtime files are copied into `release/code-block-auto-collapse/`.
4. The same in-memory buffers are written into `code-block-auto-collapse-<version>.zip`, with forward-slash entry paths and the plugin directory level included.

Because step 3 and step 4 read from one source, the ZIP, the `release/` directory, and the repository root can never disagree. Do not copy the files by hand and zip them separately — that is exactly how an earlier release ended up shipping a stale `main.js`.

The version comes from `manifest.json`; `package.json` and `versions.json` should be bumped alongside it. The ZIP is written to the repository root and the version must match the Git tag (no `v` prefix). [CONTRIBUTING.md](CONTRIBUTING.md) lists the five places the version has to agree.

### Publishing to the community directory

Install the current Beta pre-release from [GitHub Releases](https://github.com/lloyd-kai/code-block-auto-collapse/releases) using the manual installation steps above.

Maintainers submit the plugin through the [Obsidian community directory](https://community.obsidian.md). The repository's default branch must point to a version with a matching published GitHub Release. See the [maintainer checklist](CONTRIBUTING.md#publishing-to-the-community-directory) and Obsidian's [submission guide](https://docs.obsidian.md/Plugins/Releasing/Submit%20your%20plugin).

## Contributing

Contributions, bug reports, and cross-platform/theme test feedback are welcome! Use the [issue forms](https://github.com/lloyd-kai/code-block-auto-collapse/issues/new/choose) for bugs, compatibility reports, and feature requests. Open feature and fix PRs against `develop`. See [CONTRIBUTING.md](CONTRIBUTING.md) for branch, commit, and release conventions, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community standards.

## Contributors

Thanks to everyone who has contributed code, testing, and documentation to this repository — see the full [Contributors list](https://github.com/lloyd-kai/code-block-auto-collapse/graphs/contributors).

## Acknowledgments

Thanks to **[GPT (OpenAI)](https://github.com/openai/codex)** and **[DeepSeek](https://github.com/deepseek-ai)** for assistance during development.

## Disclosures

Obsidian's [developer policies](https://docs.obsidian.md/community-directory/developer-policies) require plugins to declare anything that touches the user's data, network, or money. This plugin declares all of the following as **none**:

| Item | Status |
|---|---|
| Network access or remote services | None. The plugin never makes a request. |
| Telemetry (client or server side) | None. |
| Accounts or sign-in | None. |
| Paid features | None. Everything is free and unlocked. |
| Ads (dynamic or static) | None. |
| Files read or written outside the vault | None. The plugin does not touch the filesystem at all. |
| Node.js or Electron APIs | None, so `isDesktopOnly` is `false` and the plugin runs on mobile. |
| Obfuscated or minified-only source | None. `main.js` is a standard esbuild bundle built from the `src/` tree in this repository — minified, but not obfuscated, and reproducible from the published source. |

**What the plugin does touch.** It only decorates Reading view DOM and Live Preview editor decorations (plus an on-demand modal inspector). It never writes to your Markdown files, and it never modifies your vault. Removing the plugin leaves every note byte-for-byte unchanged.

**Third-party code.** No third-party runtime code is bundled — the released `main.js` contains only this project's source plus the Obsidian API it is linked against. The upstream [CodeGlance Pro](https://github.com/Nasller/CodeGlancePro) repository is a reference for the minimap rendering algorithm only; it is not part of this project and is not distributed with it.

## Support

Found a bug or want a feature? Open an issue at [github.com/lloyd-kai/code-block-auto-collapse/issues](https://github.com/lloyd-kai/code-block-auto-collapse/issues).

For anything exploitable, use [private vulnerability reporting](https://github.com/lloyd-kai/code-block-auto-collapse/security/advisories/new) instead of a public issue — see [SECURITY.md](.github/SECURITY.md).

## License

MIT — see [LICENSE](LICENSE).

---

# 中文说明

[English](#code-block-auto-collapse) · **中文**

**版本 0.3.2**（Beta / 非正式开发版）· 需要 Obsidian **1.13.0** 或更高 · 目前仅完成 macOS 端实测

> **开发阶段说明（非正式版 / Pre-release）**
>
> 本项目目前处于**持续开发阶段**（正式定版前所有版本号均以 `0` 开头，例如 `0.3.2`）。目前在**超大代码块加载速度**以及**多主题/多插件适配**方面仍有待持续改进，且**仅在 macOS 桌面端完成了真机实测**（Windows、Linux 与移动端尚未完成全面实测）。欢迎试用并提交 Issue 反馈！

一段长代码会把整篇笔记挤没。本插件参考 JetBrains IDEA 的 [CodeGlance](https://github.com/vektah/CodeGlance) / [CodeGlance Pro](https://github.com/Nasller/CodeGlancePro)，在 Obsidian 的**阅读视图**与**实时预览（Live Preview）**中自动折叠长代码块，提供带类分类与 Google 风格注释描述的语法配色缩略图，并内置独立全高 **CodeGlance 视图**。

## 它做什么

**自动折叠（阅读视图 & 实时预览）。** 四行及以上的代码块默认自动折叠，展开按钮会标注总行数（如 **展开代码（160 行）**）。在实时预览中，光标或 Vim 移动进入代码块时自动展开，不改写 Markdown 原文。

**带类分类与注释描述的缩略图。** 超过 100 行的代码块会在旁侧生成语法配色缩略图，支持按 `class` / `interface` / `struct` / `enum` / `function` 分类标注名称与 Google 风格注释摘要，并支持 MARK/region 标记。你可以：

- 点击缩略图跳到对应位置；
- 拖拽视窗矩形精确滚动；
- 悬停预览附近的代码；
- 拖动内边缘调整宽度；
- 照常用滚轮滚动文档；
- 聚焦缩略图后用 `↑` `↓` `PageUp` `PageDown` `Home` `End` 导航。

**IDEA 风格全高 CodeGlance 视图。** 点击代码块上的 **CodeGlance 视图** 即可打开全高代码浏览器，摆脱折叠块高度对缩略图尺寸的限制：左侧为结构大纲（默认只显示类别 + 名称，点击任意项展开 `功能 / 参数 / 返回` 三行精简卡片），中间为虚拟滚动高亮代码区（支持 `Cmd/Ctrl + F` 框内搜索），右侧为全高 CodeGlance 缩略图。

## 缩略图是怎么画出来的

渲染方式参照 CodeGlance / CodeGlance Pro，这也是缩略图看起来像「文字纹理」而不是一块实心色块的原因：

- 每个源码行映射为 `Pixels Per Line` 行像素（默认 4）。Tab 按四列计算，超过缩略图宽度的行会被裁掉而不是压缩。
- **Clean** 风格给每个字符填统一的权重；**Accurate** 风格使用从 Courier 字体实测出的字符上下墨迹覆盖率，缩略图能保留文字的形状。
- 语法颜色取自 Obsidian 已经渲染好的 token；当代码块没有 token span 时，退回到词法识别（字符串、注释、数字、常见关键字）。
- `Proportional` 保持固定的行距，滚动时平移 canvas 窗口；`Fit` 把整个代码块压缩进可见高度。

所有选项都在 **设置 → Code Block Auto Collapse**，分为五组：折叠、缩略图、视窗、交互、渲染。

界面文案跟随 Obsidian 自身语言：默认英文，当 Obsidian 运行在中文环境时自动切换为中文。除每个代码块上的切换按钮和一个设置页之外，插件不添加任何自己的界面。

## 设置项一览

| 分组 | 选项 |
|---|---|
| 折叠 | 触发折叠的最小行数、预览行数 |
| 缩略图 | 最小/最大行数、排除空白区、每行像素、高度模式、渲染风格、对齐方式、宽度、锁定宽度、自动收窄 |
| 视窗 | 视窗颜色、边框颜色、边框宽度 |
| 交互 | 点击行为（按代码位置/按鼠标位置）、跳转时机、仅滚动、悬停预览、滚轮移动预览 |
| 渲染 | 语法高亮、类标签、函数标签、注释描述、标记、标记模式、标记字号缩放 |

## 自定义样式

插件只用一层包装类加一组 CSS 变量来做装饰，主题或 CSS 片段可以直接改它，不必动 Obsidian 自身的代码。

包装类是 `.code-block-auto-collapse`；状态用附加类表达：`is-collapsed`、`has-code-minimap`、`is-minimap-left`。内部元素统一 `code-block-auto-collapse__` 前缀 —— `__expand`、`__fade`、`__minimap`、`__minimap-canvas`、`__minimap-viewport`、`__lens`、`__lens-line`、`__lens-number`、`__lens-text`。

| 变量 | 控制什么 | 是否由脚本写入 |
|---|---|---|
| `--cbac-preview-height` | 折叠时保留的高度 | 是 —— 来自**折叠时显示的行数** |
| `--cbac-minimap-width` | 缩略图列宽 | 是 —— 来自**缩略图宽度**与内边缘拖拽 |
| `--cbac-canvas-height` | 缩略图 canvas 高度 | 是 |
| `--cbac-viewport-color` | 视窗矩形的填充色 | 是 —— 来自**视窗颜色** |
| `--cbac-viewport-color-strong` | 视窗被悬停或拖拽时的填充色 | 是 |
| `--cbac-viewport-border` | 视窗矩形边框色 | 是 —— 来自**视窗边框颜色** |
| `--cbac-viewport-border-width` | 边框厚度（像素） | 是 —— 来自**视窗边框厚度** |
| `--cbac-fade-height` | 展开按钮上方渐变遮罩的高度 | **否** —— 只由 CSS 决定 |

最后一列是关键：其中 7 个在每次布局时都会被脚本重写，**在片段里覆盖它们不会生效**，要改请改对应的设置项。只有 `--cbac-fade-height` 是留给你的：

```css
.code-block-auto-collapse {
	--cbac-fade-height: 5em;
}
```

其余样式全部取自 Obsidian 自己的变量 —— `--text-normal`、`--background-primary`、`--code-background`、`--font-monospace`、`--font-ui-small`、`--interactive-accent`、`--background-modifier-border`，所以插件跟随当前主题，没有硬编码颜色。

## 安装

### 从 GitHub Release 安装

1. 从 [GitHub Releases](https://github.com/lloyd-kai/code-block-auto-collapse/releases) 下载最新 `0.x.y` Beta / Pre-release 的 `main.js`、`manifest.json` 和 `styles.css`。
2. 将三个文件放到 `<vault>/.obsidian/plugins/code-block-auto-collapse/`，目录不存在时先创建。
3. 在 Obsidian 的第三方插件设置中启用 **Code Block Auto Collapse**。

### 从源码构建

1. 执行 `npm install`，然后 `npm run build`。
2. 把 `main.js`、`manifest.json`、`styles.css` 复制到 `<vault>/.obsidian/plugins/code-block-auto-collapse/`。
3. 在 Obsidian 的第三方插件设置里启用 **Code Block Auto Collapse**。

### 在 macOS 上开发

使用 Node.js 22（可运行 `nvm use`），从其他电脑迁入项目后先执行 `npm ci`，让原生依赖匹配当前系统与 CPU。

```bash
npm ci
npm run preflight
npm run install:local -- --vault "/Users/you/Documents/我的笔记库"
```

先在 Obsidian 打开笔记库，生成默认的 `.obsidian` 配置目录。安装命令会构建并复制三个运行时文件，保留笔记与 `data.json`；安装后重新启用插件即可。使用自定义配置目录时请按上方手动复制方式安装。

每个原生窗口独立处理动画帧、尺寸观察与屏幕像素密度变化；标签页跨窗口移动时重新绑定渲染。内屏与外接屏切换时重绘 Retina 画布，保留 Control-click 和捏合手势的原生行为，悬停预览按累计的触控板滚动量移动。验证步骤见 [MACOS_TESTING.md](MACOS_TESTING.md)。

## 开发

历次 bug 的成因写在 [CHANGELOG.md](CHANGELOG.md)，源码按职责分目录放在 [`src/`](src)。

功能和修复 PR 请提交到 `develop`。提交 Issue 或 PR 前可查阅[贡献指南](CONTRIBUTING.md)。

常用命令：

- `npm run build` —— `tsc --noEmit` 类型检查 + esbuild 打包。
- `npm test` —— 纯逻辑冒烟测试，加上在 Node / Happy DOM 中执行的窗口生命周期、输入交互与本地安装回归；不启动 Obsidian。
- `npm run lint` —— 官方 [`eslint-plugin-obsidianmd`](https://github.com/obsidianmd/eslint-plugin) 规则集，也就是 Obsidian 审阅人比对的那套。当前 **0 error、0 warning**。
- `npm run bump -- <x.y.z>` —— 一键把版本号同步到 `manifest.json`、`package.json`、`package-lock.json`、`versions.json` 和中英双语 `README.md`（加 `--reset-versions` 可重置 `versions.json`）。
- `npm run release` —— 构建 → 同步 `release/` → 打 ZIP，三者取自同一份内存产物。
- `npm run validate` —— 把上架要求变成机械断言：manifest 字段约束、版本号一致、三份 `main.js` 逐字节相同，以及扫描器会查的几条硬规则（`main.js` 不得被 Git 跟踪、README 必须有披露章节、`package.json` 必须有扫描器认得的构建脚本）。
- `npm run preflight` —— `lint → test → release → validate`，发版前跑这一条。
- `npm run weights` —— 重新生成 `src/render/character-weights.ts`，需要先 `git clone --depth 1 https://github.com/Nasller/CodeGlancePro.git _CodeGlancePro`。生成表已提交，只在复核数值时才需要。

## 发布与上架

当前 Beta 非正式版可从 [GitHub Releases](https://github.com/lloyd-kai/code-block-auto-collapse/releases) 下载，按上方步骤手动安装。

维护者通过 [Obsidian 社区目录](https://community.obsidian.md) 提交审核。仓库默认分支的版本需有对应的公开 GitHub Release。具体步骤见[维护者清单](CONTRIBUTING.md#publishing-to-the-community-directory)和 [Obsidian 官方送审指南](https://docs.obsidian.md/Plugins/Releasing/Submit%20your%20plugin)。

## 贡献者与致谢

欢迎提交 Bug 反馈、跨平台/主题兼容性测试记录以及 Pull Request！提交前请阅读[贡献指南](CONTRIBUTING.md)与[行为准则](CODE_OF_CONDUCT.md)。

感谢所有为本项目贡献代码、测试与文档的[贡献者们](https://github.com/lloyd-kai/code-block-auto-collapse/graphs/contributors)。

同时感谢 **[GPT（OpenAI）](https://github.com/openai/codex)** 和 **[DeepSeek](https://github.com/deepseek-ai)** 在开发过程中提供的辅助。

## 隐私与合规声明

Obsidian 的[开发者政策](https://docs.obsidian.md/community-directory/developer-policies)要求插件声明任何涉及用户数据、网络或付费的行为。本插件全部声明为**无**：

| 项目 | 状态 |
|---|---|
| 网络访问或远程服务 | 无。插件从不发起任何请求。 |
| 遥测（客户端或服务端） | 无。 |
| 账号或登录 | 无。 |
| 付费功能 | 无，全部功能免费开放。 |
| 广告（动态或静态） | 无。 |
| 读写 vault 之外的文件 | 无。插件完全不碰文件系统。 |
| Node.js 或 Electron API | 未使用，因此 `isDesktopOnly` 为 `false`，移动端可用。 |
| 混淆或仅提供压缩代码 | 无。`main.js` 是由本仓库 `src/` 构建出的标准 esbuild 产物 —— 经过压缩但未混淆，可从公开源码复现。 |

**插件实际触碰的东西。** 它只装饰阅读视图 DOM、提供实时预览编辑器装饰和按需打开的聚焦弹窗，从不写入你的 Markdown 文件，也不修改 vault。卸载插件后，每篇笔记都保持原样。

**第三方代码。** 发布包不含任何第三方运行时代码 —— `main.js` 里只有本项目源码和它链接的 Obsidian API。上游 [CodeGlance Pro](https://github.com/Nasller/CodeGlancePro) 仅作为缩略图渲染算法的参照，不是本项目的一部分，也不随本项目分发。

## 反馈

发现 bug 或想要新功能？到 [github.com/lloyd-kai/code-block-auto-collapse/issues](https://github.com/lloyd-kai/code-block-auto-collapse/issues) 提 issue。

如果是可被利用的安全问题，请走[私下报告漏洞](https://github.com/lloyd-kai/code-block-auto-collapse/security/advisories/new)，不要开公开 issue —— 见 [SECURITY.md](.github/SECURITY.md)。

## 许可

MIT —— 见 [LICENSE](LICENSE)。
