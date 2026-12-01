<!--
Use `develop` for features and fixes. Release, hotfix, and repository-only
maintenance (`chore/*`) PRs target `main` as described in CONTRIBUTING.md.
PR titles should follow Conventional Commits, e.g. `fix(minimap): handle zero-height blocks`.
-->

## Summary

<!-- Describe what changed and why. -->

## Type of change

- [ ] `feat` — New user-visible feature
- [ ] `fix` — Bug fix
- [ ] `perf` — Performance or rendering optimization
- [ ] `refactor` / `style` — Behavior-preserving refactor or CSS adjustment
- [ ] `docs` / `test` / `ci` / `chore` — Documentation, tests, workflows, or repository maintenance

## Related issue

<!-- Use `Refs #123` for PRs to `develop`. Use `Closes #123` on `main` when this PR resolves the issue. -->

## Verification

<!-- List the commands you ran (e.g. `npm run preflight`) and manual Obsidian tests performed. Attach screenshots/GIFs for UI changes. -->

- [ ] `npm run preflight` passes (`lint`, `test`, `release`, `validate`)
- [ ] Tested in Reading view / Live Preview / CodeGlance focus view (if runtime changed)
- [ ] Updated English and Chinese UI strings in `src/i18n.ts` (if UI text changed)
- [ ] No build outputs (`main.js`, `release/`, `*.zip`) or `_local/` files are tracked

**Tested environments (check all that apply):**

- [ ] macOS
- [ ] Windows
- [ ] Linux
- [ ] Mobile (iOS / Android)
