# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
See [CONTRIBUTING.md](CONTRIBUTING.md) for the versioning policy and for the
Obsidian constraint that rules out pre-release suffixes in `manifest.version`.

## [Unreleased]

## [0.3.2] - 2026-12-01

### Changed

- **Click-to-expand structure doc cards in `CodeFocusModal`**: outline items now default to a clean single row (`badge + name + line`) and expand a spacious 3-line detail box (`功能 / 参数 / 返回`) on click (with accordion switching and click-again to collapse). Fixed Obsidian's default fixed button height (`--input-height`) squeezing multi-line outline items into overlapping text, widened the outline column to `336px`, and increased minimap label card padding and spacing to prevent overlap.

## [0.3.1] - 2026-12-01

### Added

- **IDEA-style 3-line structure doc cards in `CodeFocusModal` outline**: every `class`, `interface`, `struct`, `enum`, and `function` item in the left structure panel now displays a compact 3-line summary (`功能 / 参数 / 返回` in Chinese, `Func / Args / Ret` in English), parsed from Google-style Python docstrings (`Args:` / `Attributes:` / `Returns:`) and JSDoc/Javadoc (`@param` / `@returns`) with automatic signature fallback for parameters, constructors, interface fields, and return types.

## [0.3.0] - 2026-12-01

### Added

- **Google-style doc comment summaries across minimaps and the IDEA focus view**: `collectCodeSymbols()` now extracts first-sentence summaries from Python Google-style docstrings (`"""..."""`, skipping `Args:` / `Returns:` / `Attributes:` sections) and leading JSDoc / Javadoc / `///` / `//` / `#` comments (skipping decorators and `@param` tags). Descriptions render beneath class/function labels in all minimaps, in the focus view's left structure outline, and in its top breadcrumb bar.
- Added the `showSymbolDescriptions` toggle in Rendering settings (enabled by default).

### Changed

- **ImageData pixel-buffer minimap rasterizer**: replaced tens of thousands of per-character `ctx.fillRect()` calls per frame with direct writes into a reused `Uint8ClampedArray` `ImageData` buffer + single `putImageData()`, cutting minimap redraw time by ~50–100x with zero per-frame buffer allocations.
- **Incremental DOM row pool in `CodeFocusModal`**: scrolling now diffs only rows entering/leaving the viewport instead of clearing and recreating ~90 highlighted lines on every scroll tick, and skips full Prism DOM token scanning on blocks over 1,500 lines for instant opening.
- **Instant modal close & event isolation**: `CodeFocusModal.onClose()` hides the modal before teardown to avoid full-page reflow spikes; `WindowContext` now ignores scroll and mutation events originating from modals, CodeMirror scrollers, and sidebars so scrolling or closing the focus view no longer triggers background note updates.
- **O(1) theme palette lookup**: `readPalette()` now resolves `--code-*` CSS variables first via a single `getComputedStyle` call and bounds fallback span sampling to 150 nodes instead of scanning tens of thousands of DOM spans.

## [0.2.0] - 2026-12-01

### Added

- **IDEA-style CodeGlance focus view (`CodeFocusModal`)**: click **CodeGlance view** on any decorated code block (in both Reading view and Live Preview) to open a full-height inspector with a collapsible Class/MARK/Function structure outline, virtualized syntax-colored code viewer (smooth even for tens of thousands of lines), in-block search (`Cmd/Ctrl+F`) with minimap match ticks, and a full-height CodeGlance minimap that is no longer constrained by the collapsed block's height.
- **Class / structure classification labels in minimaps (`src/render/code-symbols.ts`)**: automatically extracts `class`, `interface`, `struct`, `enum`, `trait`, `impl`, `namespace`, functions/methods, and `MARK`/`#region` annotations across major languages and renders priority-ordered, anti-overlapping category labels directly on the minimap canvas.
- New settings `showClassLabels` (enabled by default) and `showFunctionLabels` (disabled by default) in the Rendering group, with full English and Chinese UI translations.

## [0.1.0] - 2026-12-01

Pre-1.0 development series started from `0.1.0` (all pre-release iterations use `0.x.y` until the public release version is finalized).

### Added

- Native Live Preview (CodeMirror 6) support via `registerEditorExtension`: automatically folds long fenced code blocks while keeping the first `previewLines` visible, auto-expands when the cursor enters a block (Vim-friendly), and renders IDEA CodeGlance-style syntax-colored minimaps beside long blocks.
- `tools/bump-version.mjs` (`npm run bump -- <x.y.z>`) to synchronize versions across `manifest.json`, `package.json`, `package-lock.json`, `versions.json`, and both halves of `README.md`.
- Collapsed code block expand buttons now display the total line count (`Expand code (N lines)` / `展开代码（N 行）`).
- Regression tests covering fenced block parsing, Live Preview collapse/expand, virtual-scrolled reading sections, theme `padding-top` height accounting, canvas dirty-check skipping, hover preview delay tracking and same-line DOM reuse, and threshold-lowering rebuilds.

### Changed

- Added canvas render dirty-checking in `CodeMinimap.draw()` so unchanged scroll frames update only the viewport overlay instead of repainting the entire canvas.
- Made lexical fallback palette scanning lazy in `CodeMinimap.createLookup()`, skipping `querySelectorAll("span")` when reading-view syntax tokens are already available, and prioritized Obsidian `--code-*` theme variables for accurate palette colors across themes and Style Settings.
- Cached `<code>` computed style metrics (`lineHeight`, `color`, `fontFamily`) in `CodeMinimap` and scroll container lookups in `CodeBlockView`, invalidating on theme change or window migration.

### Fixed

- Fixed a critical runtime crash (`DOMException: Only one element on document allowed`) caused by calling `doc.createDiv()` / `doc.createEl()` on `Document` instances — in Obsidian's `enhance.js`, `Node.prototype.createEl` appends to `this`, aborting the post-processor pipeline before folding, minimap creation, copy button, and Prism highlighting could run. Switched detached wrappers to `doc.win.createDiv()` and child nodes to `parentEl.createDiv()` / `parentEl.createEl()`, moved post-processing priority to `200` (after Prism), and tightened the DOM test mock so calling `createDiv` on `Document` fails tests immediately.
- Fixed code blocks failing to collapse or losing their minimap in Reading view under virtual scrolling and hot-enabling: added `MarkdownRenderChild` cleanup, stopped destroying detached cached sections while `parentNode` is still intact, and added a throttled `MutationObserver` + active-leaf scan to catch newly mounted blocks (including Hover Editor panes).
- Fixed compatibility with themes like Phycat and AnuPpuccin: included `<pre>` top padding/border in collapsed preview height, raised expand button and hover preview z-index above decorative code-block headers, protected collapsed `max-height` / `overflow` / `margin` specificity, and skipped non-code Mermaid/Dataview `<pre>` blocks.
- Fixed bottom fade mask and expand button alignment when the minimap is docked on the left (`.is-minimap-left`), and aligned the CSS grid minimum width (`60px`) with `MINIMAP_WIDTH_RANGE`.
- Fixed `rebuildAllViews()` so lowering collapse/minimap line thresholds immediately decorates previously undecorated short blocks in open Reading views.
- Fixed hover preview (`CodeLens`) using stale initial pointer coordinates when the mouse moves during the 400 ms delay, and skipped rebuilding preview rows when hovering within the same line.

## [1.0.2] - 2026-11-13

### Added

- Per-window rendering contexts for macOS popouts, with display-density tracking
  and cleanup when windows close or tabs migrate.
- A local install command that accepts Unicode and space-containing vault paths
  and preserves existing notes and plugin settings.
- macOS in the CI matrix and DOM regressions for window, input and install behavior.

- A Styling section in `README.md` (and 自定义样式 in the Chinese half)
  documenting the wrapper class, the state classes, the inner-element prefix, and
  the eight `--cbac-*` custom properties. Seven of them are rewritten by the
  script on every layout pass, so only `--cbac-fade-height` can be overridden
  from a CSS snippet; saying so in the README is cheaper than answering the
  issue later.

### Changed

- Hover previews accumulate trackpad pixel deltas. Control-click, pinch and
  horizontal wheel gestures retain their native behavior. Cancelled pointer
  capture and destroyed views no longer leave pending navigation.
- Minimap navigation follows the system reduced-motion preference.
- Simplified the pull request and issue templates and documented the
  contribution workflow, including how to reference an issue from `develop`.
- Updated the English and Chinese README sections on submitting the plugin for
  review in the Obsidian community directory.
- `eslint` was bumped to 10 and `esbuild` to 0.28. The esbuild bump was checked to
  be output-neutral before it was taken: building the same source with 0.25.12 and
  with 0.28.2 produced a byte-identical `main.js`. That check matters because the
  released artifact has to keep matching what the default branch builds, so a
  bundler upgrade that changes the output cannot be taken casually.
- `@types/node` was realigned from `^20` to `^22` so that it describes the Node.js
  the workflows actually run. It had been two majors behind the runtime, while the
  26 that Dependabot proposed is four majors ahead of it; neither describes what
  runs. Nothing in `src/` depends on the Node globals it injects — every timer is
  written `ownerWindow.setTimeout(...)`, so the type package is never consulted
  for them — which is why the change is provably inert rather than merely
  plausible.
- `PLUGIN_DEVELOPMENT.md` now documents how to verify the build-reproducibility
  check *before* submitting rather than after. The release workflow signs the
  three artifacts with `actions/attest`, and an attestation is queryable
  anonymously through the GitHub API, so the digests can be compared against a
  clean local rebuild — and the recorded commit checked against the default
  branch — while the submission is still being prepared. All three artifacts
  matched for 1.0.1. Until now the claim that the published artifacts matched a
  local build existed only in a local note, which is not a source anyone else can
  check.

### Removed

- Removed scheduled Dependabot version-update PRs for npm and GitHub Actions.
  Security updates are managed through GitHub's repository security settings.
- `PLUGIN_DEVELOPMENT.md` is no longer part of the repository. It was a
  Chinese-language development document, and the parts a reader actually needs
  are covered elsewhere: the bug history is in this file, the branch, commit and
  version rules are in `CONTRIBUTING.md`, and the submission walkthrough is in
  Obsidian's own documentation, which cannot go stale the way a copy does. The
  links that used to point at it now point at those sources.
- `tools/git-guard.mjs`, together with the `git`, `git:check` and
  `git:check:strict` npm scripts that wrapped it, is no longer part of the
  repository. It worked around a ref-loss bug in one particular local shell
  environment, which makes it useless to everyone else — and it could not fail
  the build even there, because the probe ran in warn-only mode. `preflight` now
  runs `lint`, `test`, `release` and `validate`, which is exactly what CI runs.

### Fixed

- The Chinese half of `README.md` still advertised version 1.0.0 and told readers
  to unzip `code-block-auto-collapse-1.0.0.zip`, a file that does not exist. The
  English half had been updated and the other half was missed, which is the
  failure mode of keeping two parallel translations in one file: a version bump
  is only done when both halves agree, and nothing was checking that. `npm run
  validate` now asserts that both version lines, and every
  `code-block-auto-collapse-<version>.zip` reference in the file, name
  `manifest.version`; the release checklist in `PLUGIN_DEVELOPMENT.md` lists the
  assertion alongside the other version checks.
- The Chinese command list was missing `lint`, `validate`, and `weights`, so it
  described a smaller set of checks than the English one.
- The release walkthrough in `PLUGIN_DEVELOPMENT.md` used `1.0.0` in its
  `git tag` example, so anyone following it literally would have collided with
  the tag that already exists. It now uses a `<version>` placeholder with the
  naming rule stated inline.
- Both halves of the README called `main.js` a "readable esbuild bundle" in the
  disclosures. It is minified, and a disclosure is the worst place to describe
  something inaccurately. What the row actually needs to establish is that the
  build is reproducible from the published source, which it is, so it now says
  that instead.
- The Chinese support section did not point at the private vulnerability
  reporting path, so a Chinese-speaking reader who found something exploitable
  had only the public issue tracker to go on.
- `CONTRIBUTING.md` described a narrower convention than this repository follows.
  Its scope list omitted `docs`, `changelog`, `submission`, and `validate`, which
  between them account for eight of the twenty-four scope uses in the history,
  and the direct-push allowance for `develop` named only `docs` and `chore` while
  six of the sixteen direct pushes were `build` or `ci`. Both now say what the
  history does: direct pushes are for changes with no runtime effect, and no
  commit touching `src/` or `styles.css` has ever been pushed straight to
  `develop`. A published convention that the project's own commits routinely break
  is worse than no convention, because a contributor reads it as a rule and then
  has to guess which parts of it are real.
- `.github/SECURITY.md` linked to the README as `README.md`, which resolves to
  `.github/README.md` — a file that does not exist. A security policy is the one
  document a reader arrives at while looking for somewhere to report something
  privately, so a dead link there is the worst place to have one. `npm run
  validate` now checks that every relative link and image in every tracked
  Markdown file resolves. That check earns its place beyond this bug: the
  directory listing renders the repository's README, so a typo becomes a dead
  link on a public page rather than a local annoyance.

## [1.0.1] - 2026-09-17

### Added

- `tools/git-guard.mjs`, exposed as `npm run git --`, `npm run git:check`, and
  `npm run git:check:strict`. It diagnoses and works around a silent ref-loss
  defect in this development environment's shell sandbox: the bundled
  PortableGit reports success while writing nothing for refs nested deeper than
  `.git/refs/<name>/<file>` inside the workspace. `feature/*` branches silently
  became unborn, and `git merge` could discard uncommitted work through
  autostash. The same defect also makes a branch switch delete a whole directory
  instead of the one file that actually differs, so the guard additionally
  checks for tracked files reported as deleted after `checkout`, `switch`,
  `merge`, `pull`, `rebase`, `cherry-pick`, `revert`, and `reset`. The guard
  picks a working Git, verifies the result of every ref-mutating command, and
  fails loudly when the result is wrong.
- `.github/dependabot.yml`, which takes over tracking the pinned action versions
  and the npm dependencies, one grouped pull request per ecosystem per week.
  `upload-artifact` had already been left pointing at Node.js 20 while the runner
  forced it onto Node.js 24, and nothing was watching for that.
- `.github/SECURITY.md`, documenting the private vulnerability reporting path.

### Changed

- `PLUGIN_DEVELOPMENT.md` no longer carries the two sections that only applied to
  the machine this was developed on: the draft issue list and the notes on the
  shell sandbox's Git defect, including local absolute paths and internal tool
  names. Both moved to a local, uncommitted file. The published guide keeps the
  architecture, API, rendering and release material, and section 11 now records
  the bug history of both releases.
- `npm run validate` now asserts that every local-only path is untracked, not
  just `main.js`. `.gitignore` does not stop `git add -f`, and the official docs
  mirror is the sort of thing that must not be pushed by accident.

- `npm run git:check` runs in warn-only mode and cannot fail the build. Its
  verdict depends on the machine — whether a system Git is installed, whether
  the checkout is a linked worktree, whether the directory is managed by a sync
  client — so it has no business gating `npm run preflight`. Use the new
  `npm run git:check:strict` when you want it to block. `npm run git:check` is
  now the first step of `npm run preflight`.
- `.gitignore` covers the local agent orientation guide and the usual editor and
  operating-system noise (`.vscode/`, `.idea/`, `*.iml`, `.DS_Store`,
  `Thumbs.db`, `desktop.ini`, `*.log`, `.eslintcache`), plus a local test vault.

### Fixed

- A settings change or a minimap width drag could be lost. `saveData()` is
  debounced by 400 ms and `onunload()` cancelled the pending call, so reloading
  the plugin or quitting the app inside that window discarded the change. The
  debounce now exposes `flush()`, and unload flushes it before tearing anything
  else down.
- Scrolling a note with many code blocks re-read `textContent` for every tracked
  block on every frame, allocating a fresh copy of the full source each time.
  Blocks far outside the viewport are now skipped before that read.
- A code block that fills the viewport still rebuilt its entire source string
  every frame. The previous fix only skipped blocks that were fully off screen,
  which does nothing for one long block that is itself the whole screen — the
  worst case, since a 20,000-line block meant re-allocating roughly 0.6 MB per
  frame while scrolling. The read is now gated to once every 400 ms. Reading view
  content is effectively static, so the delay is invisible, and minimap geometry
  still updates every frame.
- `CodeMinimap.update()` resolved the scroll container — an ancestor walk that
  reads computed styles and `scrollHeight` at every level — before checking
  whether the block was on screen. The cheap viewport test now runs first, so
  off-screen blocks skip the expensive walk.
- A block longer than "Maximum lines to render" still rebuilt its per-row
  representative array on every geometry change, even though nothing is drawn
  for it.
- A block whose source shrank below "Minimum lines to collapse" stayed clamped.
  The collapse flag was recomputed but never re-applied, so the wrapper kept its
  `is-collapsed` class while the toggle advertised "Collapse".
- With "Jump on" set to `Pointer up`, right-clicking the minimap jumped to the
  clicked position. Only a real left-button release navigates now.
- The hover preview kept a reference to the block's full source after it was
  destroyed.
- `tools/git-guard.mjs` reported false failures for correct commands. `git -c
  key=value <command>` was read as a ref name, so the guard claimed
  `merge.autostash=false` had been silently dropped; `git branch --list
  <pattern>`, `git tag -l <pattern>`, and `git branch -a` were treated as branch
  creations that never appeared; and an unstaged deletion that already existed
  before the command was blamed on the command. The guard now parses the
  subcommand past global options, ignores listing and pattern arguments, and
  diffs the worktree against a snapshot taken beforehand.
- `tools/git-guard.mjs` declared a perfectly good Git unusable inside a linked
  worktree or submodule, because it looked for ref files under
  `--absolute-git-dir` while refs live in the common directory.
- `npm run release` on Node below 20.15 or 22.2 died with an opaque
  module-resolution `SyntaxError` about `node:zlib`, because `crc32` does not
  exist there. It now fails with the Node version it found and the version it
  needs.

## [1.0.0] - 2026-09-16

First public release.

### Added

- Automatic collapsing of code blocks with four or more lines in Reading view,
  with a hover-revealed expand toggle and a bottom fade.
- A code minimap for blocks longer than 100 lines, drawn on a canvas with the
  theme's syntax colors: click to jump, drag the viewport rectangle, hover to
  preview nearby code, drag the inner edge to resize, and navigate with
  `↑` `↓` `PageUp` `PageDown` `Home` `End`.
- CodeGlance-style rendering with per-character ink coverage (`Clean` and
  `Accurate` styles), a configurable `Pixels Per Line` row pitch, and
  `Proportional` / `Fit` height modes.
- Lexical syntax fallback (strings, comments, numbers, common keywords) for code
  blocks that Obsidian rendered without token spans.
- MARK/region labels, viewport color and border customization, left/right
  alignment, and optional width locking and auto-shrink.
- Settings tab grouped into Collapse, Minimap, Viewport, Interaction, and
  Rendering, with a restore-to-defaults action.
- Interface text that follows Obsidian's own language: English by default,
  Chinese automatically.
- `.github/workflows/release.yml`: pushing a tag builds the plugin, runs the
  official ESLint rule set and the smoke tests, generates a build provenance
  attestation, and opens a draft GitHub release with `main.js`, `manifest.json`,
  and `styles.css` attached. The workflow fails outright if the tag does not
  match `manifest.version`, since Obsidian locates a release by exact tag match.
- `.github/workflows/ci.yml`: every push and pull request against `main` or
  `develop` runs lint, tests, and the build on **both** Ubuntu and Windows, plus
  a packaging job that runs the submission validator. The release workflow runs
  on Ubuntu while development happens on Windows, so a platform-specific bug
  could previously pass every local check and only surface at tag time.

### Changed

- The settings tab uses the declarative settings API
  (`getSettingDefinitions()`), which requires Obsidian 1.13.0 — `minAppVersion`
  is raised from `1.8.7` accordingly. Settings render through the framework
  instead of a hand-written `display()`, and every setting is now indexed by
  Obsidian's global settings search. `setControlValue()` is overridden so that a
  change still runs through `updateSettings()`, keeping the existing
  rebuild/content/layout refresh tiers.
- `tools/smoke-test.mjs` resolves its source paths with `fileURLToPath()` /
  `pathToFileURL()`. The previous hand-rolled `pathname` conversion produced a
  path that esbuild accepted on Windows but not on Linux, which broke the
  release workflow at the "Lint and test" step while passing locally.
- `actions/upload-artifact` in CI moved to v7 so it runs on Node.js 24, matching
  the other pinned actions.
- Submission documentation rewritten for the community directory's web form.
  The `obsidian-releases` pull request process — appending to
  `community-plugins.json` and waiting for a `Ready for review` label — has been
  retired and is no longer mentioned in the official developer docs.
- `npm run validate` now also asserts the rules the directory scanner applies:
  `main.js` must not be tracked by Git, the README must carry a disclosures
  section, `package.json` must expose a build script the scanner can find, and
  `id` must not end with `plugin`.
- The plugin no longer uses the `lh` unit or `color-mix()`, so it works on older
  Chromium builds.

### Removed

- `settings-tab.ts` no longer imports `Setting` or builds rows by hand; the
  imperative `display()` override is gone, which clears the two ESLint warnings
  the official rule set reported for it.

### Fixed

Bugs present before this release, all of them in the minimap and folding path:

- Window-level event listeners leaked on every re-render. Drag interactions now
  use pointer capture bound to the component's own container.
- Spreading large arrays into `Math.max` overflowed the call stack on very long
  blocks. Replaced with an explicit loop.
- Syntax color lookup was O(n²) in the number of tokens. Replaced with a
  single forward cursor.
- A `lh`-based fold height silently disabled folding entirely on older Electron
  versions, which do not support the `lh` unit. Replaced with pixel values.
- A CSS `min-height` overrode the scripted viewport height.
- The minimap was `display: none` while a block was collapsed, which removed the
  only way to navigate it.
- Click-to-navigate mixed the block-relative position with the scroll range, so
  clicks landed on the wrong line.
- The minimap did not update inside popout windows.
- Minimap colors did not refresh when the theme changed.
- Every slider input rebuilt the entire document. Settings changes are now
  classified as `rebuild`, `content`, or `layout`, with a debounce.

[Unreleased]: https://github.com/lloyd-kai/code-block-auto-collapse/compare/1.0.2...HEAD
[1.0.2]: https://github.com/lloyd-kai/code-block-auto-collapse/compare/1.0.1...1.0.2
[1.0.1]: https://github.com/lloyd-kai/code-block-auto-collapse/compare/1.0.0...1.0.1
[1.0.0]: https://github.com/lloyd-kai/code-block-auto-collapse/releases/tag/1.0.0
