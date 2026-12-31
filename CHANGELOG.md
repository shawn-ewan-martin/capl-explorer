# Changelog

## 1.3.2 - 2026-12-31

- Improve the extension listing and README with a CAPL navigation walkthrough, screenshots, and a sample file.

## 1.3.1 - 2026-12-31

- Fix duplicate `TreeItem.id` collisions for multiple symbols declared on the same line (e.g., `int a, b;`).
- Preserve diagnostic badges and colors on cached documents when switching back to files with refreshed leaf IDs.
- Fix symbol parsing for declarations starting on the closing line of a multi-line block comment, and fix `selectionRange` alignment for `on` events preceded by comments containing the same identifier.
- Fix `Esc` search cancellation disposing `CancellationTokenSource` prematurely before active searches finish cleanup.
- Fix edge cases in incremental syntax tree single-line mapping, callable signature comment masking, Windows-style `#include` backslashes on non-Windows platforms, incomplete reference result status labels, and filesystem root path boundary checks.
- Enlarge extension icon foreground proportion for improved legibility at small sizes.
