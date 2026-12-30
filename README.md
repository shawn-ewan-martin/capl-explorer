# CAPL Explorer

**English** · [简体中文](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.zh-CN.md) · [Deutsch](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.de.md)

CAPL Explorer is a VS Code extension for browsing Vector CAPL source files (`.can` and `.cin`). Version **1.3.0** provides a categorized symbol tree, the native VS Code Outline, definition navigation, and reference search.

CAPL Explorer is an independent extension. Its interface follows the VS Code display language and supports English, Simplified Chinese, and German.

## Features

- Open **CAPL Explorer** from the Activity Bar. Use VS Code's Move View action to place the view elsewhere, such as in Explorer. Click a symbol to jump to it and center its source line.
- Browse symbols in 12 categories. Add `/// <Group>` above a function, event, or test symbol to create a second-level group. The angle brackets are literal, as in `/// <Demo>`. Expand or collapse the group folders within a category or use the view's bulk controls.
- Use the native Outline and breadcrumbs to browse active CAPL symbols in source order. Expand structures and enumerations to inspect their fields and members.
- Find recognized CAPL code disabled by line or block comments. Such symbols are labeled **commented** in the symbol tree and Quick Pick.
- Go to definitions, search for references, open include files, and filter the current symbol tree.
- Refresh incrementally when editing, saving, switching files, or when diagnostics change. The tree can follow the editor cursor.
- View symbol markers in the editor gutter and overview ruler. The tree shows VS Code error and warning counts, with indicators on their categories and groups.

## Symbol categories

| Category | Symbols |
| --- | --- |
| Includes | `#include` inside an `includes` block |
| Variables | Variables, `struct` and `enum` declarations inside `variables` or `dcl_variables`. The tree shows top-level declarations. Structure fields and enum members appear under their types in the native Outline. Enum members also support definition and reference navigation. |
| System | Events such as `on start`, `on preStart`, `on preStop`, `on stopMeasurement`, `on key`, `on timer`, and `on msTimer` |
| Value Objects | Events such as `on envVar`, `on signal`, `on sysVar`, `on value_change`, and `on value_update` |
| CAN | `on message`, `on busOff`, `on errorFrame`, `on errorActive`, `on errorPassive`, `on warningLimit`, and other uncategorized `on` events |
| Diagnostics | `on diagRequest`, `on diagRequestSent`, and `on diagResponse` |
| Map Window | `OnMapObjectClick` and Map Object click events |
| Test Support | `on testContextCompleted` |
| Functions | CAPL functions, including multiline declarations and overloads |
| Test Functions | `testfunction` and `export testfunction` |
| Test Cases | `testcase` and `export testcase` |
| Test Control | Reserved category with the `caplexplorer.color.testControl` theme color. The parser currently assigns no symbols to it. |

Tree entries show types or signatures, optional line numbers, and diagnostic status. The parser supports multiline structure, enumeration, and variable declarations.

## Usage

1. Open a `.can` or `.cin` file and select **CAPL Explorer** in the Activity Bar.
2. Click category and group rows to browse, then click a symbol to jump to its source.
3. Use the view toolbar to search, refresh, open settings, expand all, or collapse all. The inline folder button on a category expands or collapses that category's group folders.
4. Right-click an include entry and choose **Open Include File**. The extension resolves paths relative to the current file or workspace.

When you switch CAPL files, the tree follows the active file and restores cached expansion and selection where available. The toolbar button, Command Palette command, and settings shortcut all open extension settings while preserving the current tree.

### Definitions and references

- **F12** goes to the CAPL definition. Choose from a list when several definitions match.
- **Shift+Alt+F12** opens **CAPL References** in the bottom panel. Results are grouped by file and include the definition. The toolbar can clear results or rerun the search.
- **Esc** cancels an in-progress definition or reference search.

Navigation covers functions, test functions, test cases, single-identifier events such as `OnMapObjectClick`, global variables, structure and enum types, enum members, macros, parameters, and local variables. The extension narrows overloads by argument count and by argument types when it can infer them.

Searches use CAPL files and include relationships in the workspace. Outside a workspace, they use the active file, resolvable includes, open CAPL files, and an inferred project root when the directory layout supports one. If code or the file set changes, stale positions are flagged and the view prompts you to rerun the search.

## Commands and shortcuts

Look for the following **CAPL Explorer** commands in the Command Palette.

| Command | Windows / Linux | macOS | Action |
| --- | --- | --- | --- |
| Mark All Functions | `Ctrl+Alt+M` | `Cmd+Alt+M` | Reparse the current CAPL file and update enabled symbol markers. |
| Clear Markers | — | — | Clear the current tree and editor markers. |
| Toggle Auto Refresh | `Ctrl+Alt+A` | `Cmd+Alt+A` | Toggle the global refresh-on-edit/save setting. |
| Settings | `Ctrl+Alt+,` | `Cmd+Alt+,` | Open extension settings and keep the current tree available. |
| Go to Definition (CAPL) | `F12` | `F12` | Jump to the definition of the symbol at the cursor. |
| Find All References (CAPL) | `Shift+Alt+F12` | `Shift+Alt+F12` | Find the definition and references of the symbol at the cursor. |
| Clear CAPL References | — | — | Clear results from the references view. |
| Rerun CAPL Reference Search | — | — | Search again using the resolved definition. For `testWaitFor*` results without a definition, start a new search from the editor. |
| Search | — | — | Filter the current tree by symbol name, category, type, `commented` status, or line number, then jump to a match. |
| Refresh | — | — | Reparse the current CAPL file. |
| Expand All | — | — | Expand all top-level categories while preserving group folder state. |
| Collapse All | — | — | Collapse all categories and group folders. |
| Show CAPL Explorer Output | — | — | Open the extension's output channel, creating it if needed. |

The two navigation commands also appear in the CAPL editor's context menu. Use the tree's inline buttons to toggle or collapse group folders, or click a reference result to jump to it. Item actions and **Esc** cancellation are available in context.

## Settings

| Setting | Default | Behavior |
| --- | --- | --- |
| `caplexplorer.showSymbolMarkers` | `true` | Show top-level symbol locations in the gutter and overview ruler. |
| `caplexplorer.showLineNumber` | `true` | Show `L` followed by the line number in tree entries. |
| `caplexplorer.showDiagnostics` | `true` | Show error/warning colors and count badges on symbols and dot indicators on categories and groups. |
| `caplexplorer.autoRefresh` | `true` | Refresh on edit or save. Switching CAPL files always displays the corresponding tree. |
| `caplexplorer.refreshDebounceMs` | `600` | Delay before refreshing after an edit, in milliseconds. Set to `0` to refresh only when switching or saving files. |
| `caplexplorer.syncTreeWithCursor` | `true` | Select the matching symbol in the visible tree when the cursor enters its range. |

Customize the icon colors for all 12 categories using the `caplexplorer.color.*` theme colors.

## Installation

### VS Code Marketplace

Search for **CAPL Explorer** in Extensions or enter the following in Quick Open (`Ctrl+P` / `Cmd+P`).

```text
ext install shawn-martin.caplexplorer
```

### Local VSIX

In Extensions, open **More Actions**, select **Install from VSIX...**, and choose `caplexplorer-1.3.0.vsix`. Reload if prompted.

VS Code **1.75.0** or later is required.

## Development and build

Local development and packaging require **Node.js 22** or later.

- `npm ci` installs locked dependencies.
- `npm run compile` compiles TypeScript into `out/`.
- `npm test` compiles and runs the automated regressions.
- `npm run package` runs the regressions and builds a local VSIX.

## Limitations

CAPL Explorer operates on source text. Use the official CANoe CAPL Browser and compiler for CANoe project analysis and compilation, and CANoe for ECU and bus validation.

Dynamic code, external database symbols, built-in functions, and unresolved includes may have no source definition. When no source definition exists, **Find All References** supports case-insensitive call searches for the nine built-in wait functions `testWaitForAllJoinedEvents`, `testWaitForAnyJoinedEvent`, `testWaitForDiagRequestSent`, `testWaitForDiagResponse`, `testWaitForGenerateKeyFromSeed`, `testWaitForMessage`, `testWaitForSignalInRange`, `testWaitForTextEvent`, and `testWaitForTimeout`. The results say when no source definition was found. **Go to Definition** requires a source definition, and other built-in functions without one are outside this fallback.

## License and trademarks

Released under the **MIT License**, copyright **Shawn Martin**. See [LICENSE](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/LICENSE).

Vector, CANoe, and CAPL are trademarks of Vector Informatik GmbH. CAPL Explorer is independently developed and has no affiliation or endorsement.
