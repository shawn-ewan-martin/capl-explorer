# Repository Guidelines for Agents and Contributors

This file defines mandatory workflow and release-hygiene rules for `capl-explorer`.

## 1. CHANGELOG.md Policy

`CHANGELOG.md` is shipped inside the published VSIX and displayed directly to VS Code Marketplace users.

- **User-observable changes only**: Every entry in `CHANGELOG.md` MUST describe a change that an end user can observe after installing or updating the extension (features, bug fixes, UI/icon/visual updates, commands, settings, localization visible to users, performance improvements noticed during use).
- **Mixed changes**: If a commit or PR contains both user-visible and internal changes, extract **only** the user-visible outcome into `CHANGELOG.md`.
- **Strictly forbidden in `CHANGELOG.md`**:
  - Marketplace publishing mechanics, OIDC / Trusted Publishing, or `vsce publish` changes
  - CI / GitHub Actions workflows, jobs, triggers (`workflow_dispatch`), or branch protection / rulesets
  - Packaging scripts, build pipelines, VSIX allowlists, or repository metadata
  - Test suites, regression tests, test harnesses, or internal refactoring with no user-visible effect
  - Changelog translation processes, PR templates, `AGENTS.md`, or other governance/process changes
- **Format**:
  - Use `## X.Y.Z - YYYY-MM-DD` headings (for example, `## 1.3.1 - 2026-12-31`).
  - Write concise, user-facing English bullet points.
  - Keep version headings unique; do not duplicate version sections.

## 2. Branch and Pull Request Workflow

- **Never commit directly to `main` and never push directly to `main`.**
- All changes—including hotfixes, documentation updates, and governance/CI changes—MUST be made on a dedicated branch and merged into `main` via a Pull Request.
- Wait for required CI checks (`test` on Ubuntu/Windows and `changelog-policy`) to pass before merging.

## 3. Release and Tagging Policy

- **Only tag commits already merged into `main`.** Never create or push a `v*` tag on an unmerged branch commit.
- Before creating a release tag `vX.Y.Z`:
  1. Ensure `package.json` `version` is `X.Y.Z`.
  2. Ensure the top release section in `CHANGELOG.md` is `## X.Y.Z - YYYY-MM-DD` and contains only user-observable changes.
  3. Merge the release PR into `main` first, then tag the merged `main` commit (`vX.Y.Z`).
- `.github/workflows/publish.yml` enforces `main` ancestry (`git merge-base --is-ancestor HEAD origin/main`), version/tag alignment, and `CHANGELOG.md` policy checks before publishing via OIDC.

## 4. Packaging Boundary

`package.json` uses a strict `files` allowlist (no `.vscodeignore`). Governance and tooling files (`AGENTS.md`, `.github/`, `scripts/`, `test/`) are excluded from the packaged VSIX automatically; verify with `npx @vscode/vsce ls` or `npm run package` when changing packaging-related files.
