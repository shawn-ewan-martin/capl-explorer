# Changelog

## 1.3.1 - 2026-12-31

- Fix duplicate `TreeItem.id` collisions for multiple symbols declared on the same line (e.g., `int a, b;`).
- Preserve diagnostic badges and colors on cached documents when switching back to files with refreshed leaf IDs.
- Fix symbol parsing for declarations starting on the closing line of a multi-line block comment, and fix `selectionRange` alignment for `on` events preceded by comments containing the same identifier.
- Fix `Esc` search cancellation disposing `CancellationTokenSource` prematurely before active searches finish cleanup.
- Fix edge cases in incremental syntax tree single-line mapping, callable signature comment masking, Windows-style `#include` backslashes on non-Windows platforms, incomplete reference result status labels, and filesystem root path boundary checks.
- Enlarge extension icon foreground proportion for improved legibility at small sizes, translate changelog to English (1.3.0+), and switch Marketplace publishing workflow to Trusted Publishing (OIDC).

## 1.3.0 - 2026-12-30

- Localization: Add English, Simplified Chinese, and German translations for the extension UI, settings descriptions, and READMEs, and validate translation keys and placeholders across all three languages in regression tests.
- Open-source & release preparation: Release under the MIT License (copyright Shawn Martin), update the Marketplace publisher to `shawn-martin` (extension ID: `shawn-martin.caplexplorer`) along with the settings command's extension filter ID, replace the legacy obfuscated packaging flow with transparent standard compilation and open-source VSIX packaging, and update `README.md` and manifest metadata.
- Cleanup: Remove leftover abstractions, unused parameters, unconsumed context keys, and outdated "dual-view" descriptions remaining from the 1.2.17 single-view merge; hide the `Open Include File` and `Toggle Folder Expand` commands (which require node arguments) from the Command Palette.
- Fixes: Align status bar node count with the symbol tree leaf count (avoiding duplicate container counts and missed enums); prevent refresh from stealing editor group focus when `focusTree` is `false`; fix sticky flag when preserving the symbol tree on opening Settings; fix case-sensitivity and out-of-bounds line edge cases in incremental reference result updates; support multi-word `const` variable declaration parsing and `short`/`boolean` function overload type narrowing; add the `commented` tag to Quick Pick search and global config toggling, status feedback, and error handling to Toggle Auto Refresh; fix Expand All / Collapse All not syncing top-level category state after manual expand/collapse; prevent background refresh counts from overwriting the status bar message when re-enabling auto refresh; fix Show CAPL Explorer Output having no feedback before an error occurs by creating and opening the output channel on demand.
- Navigation: Sync the symbol tree selection on cross-file navigation and restore still-valid tree selection when switching back to a file; prefer workspace-relative paths in definition candidates and reference results; distinguish hit count from scanned file count in the reference summary.
