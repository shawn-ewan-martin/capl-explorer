import * as vscode from "vscode";
import * as path from "path";
import { caplDocumentModelService } from "./caplDocumentService";
import { collectCaplSymbolEntries } from "./caplSymbolData";
import { CaplOutlineProvider } from "./outlineProvider";
import {
  CaplDefinitionSearchResult,
  CaplNavigationProvider,
  initializeCaplNavigationCache,
  resolveCaplInclude,
} from "./caplNavigation";
import { CaplReferenceTreeProvider, ReferenceMatchItem } from "./referenceView";
import {
  FunctionTreeProvider,
  FunctionItem,
  IncludeItem,
  CategoryNode,
  GroupNode,
  CATEGORY_LABEL,
} from "./treeView";
import { DecorationManager } from "./decoration";
import { reportError, showOutput, disposeOutput } from "./output";
import {
  isSearchResultCurrent,
  NavigationInvalidatedError,
  searchResultInvalidationReason,
} from "./navigationSession";

const REFERENCE_SEARCH_IDLE_MESSAGE =
  vscode.l10n.t("Press Shift+Alt+F12 on a CAPL identifier to find references.");
const REFERENCE_SEARCH_LOADING_MESSAGE = vscode.l10n.t("Finding all CAPL references…");
const TREE_VIEWPORT_RESTORE_DELAY_MS = 250;

function cfg() {
  return vscode.workspace.getConfiguration("caplexplorer");
}

interface DefinitionQuickPickItem extends vscode.QuickPickItem {
  readonly location?: vscode.Location;
}

async function pickDefinition(
  result: CaplDefinitionSearchResult,
  action: "definition" | "references",
  token?: vscode.CancellationToken,
): Promise<vscode.Location | undefined> {
  if (token?.isCancellationRequested) return undefined;
  if (result.candidates.length === 1 && !result.incomplete)
    return result.candidates[0];
  let unreadable = 0;
  const items = await Promise.all(
    result.candidates.map(async (location) => {
      try {
        const document = await vscode.workspace.openTextDocument(location.uri);
        const line = document.lineAt(location.range.start.line).text.trim();
        return {
          label: line || result.name,
          description: `${path.basename(location.uri.fsPath)}:${location.range.start.line + 1}`,
          detail: vscode.workspace.asRelativePath(location.uri),
          location,
        } satisfies DefinitionQuickPickItem;
      } catch (error) {
        unreadable++;
        reportError(vscode.l10n.t("Could not read definition candidate"), error);
        return {
          label: result.name,
          description: vscode.l10n.t("Could not read · Check the file"),
          detail: vscode.workspace.asRelativePath(location.uri),
        } satisfies DefinitionQuickPickItem;
      }
    }),
  );
  if (token?.isCancellationRequested) return undefined;
  if (unreadable === result.candidates.length) {
    void vscode.window.showWarningMessage(
      vscode.l10n.t("No definition candidates could be read. Check the files and rerun the search."),
    );
    return undefined;
  }
  const title = action === "definition"
    ? vscode.l10n.t("Choose a definition for {0}", result.name)
    : vscode.l10n.t("Choose a definition for the reference search for {0}", result.name);
  const picked = await vscode.window.showQuickPick(
    items,
    {
      title: result.incomplete || unreadable
        ? vscode.l10n.t("{0} (search incomplete)", title)
        : title,
      placeHolder: vscode.l10n.t("Select one of the matching CAPL definitions."),
      matchOnDescription: true,
      matchOnDetail: true,
    },
    token,
  );
  return picked?.location;
}

export function activate(ctx: vscode.ExtensionContext) {
  initializeCaplNavigationCache(ctx);
  const deco = new DecorationManager(ctx);
  const tree = new FunctionTreeProvider();
  const caplNavigation = new CaplNavigationProvider();
  const caplOutline = new CaplOutlineProvider();
  const referenceTree = new CaplReferenceTreeProvider();
  let referenceSearchCancellation: vscode.CancellationTokenSource | undefined;
  let referenceSearchGeneration = 0;
  let referenceSearchFeedback: vscode.Disposable | undefined;
  let definitionSearchCancellation: vscode.CancellationTokenSource | undefined;
  let preserveTreeForSettingsUntil = 0;
  let synchronizingSelection = false;
  type FunctionTreeNode = CategoryNode | GroupNode | FunctionItem | IncludeItem;
  let lastTreeSelection: FunctionTreeNode | undefined;
  let suppressRestoredTreeSyncUntil = 0;
  const treeView = vscode.window.createTreeView("caplexplorer.outline", {
    treeDataProvider: tree,
  });
  const referenceTreeView = vscode.window.createTreeView("caplexplorer.references", {
    treeDataProvider: referenceTree,
  });
  const isFunctionTreeVisible = () => treeView.visible;
  referenceTreeView.message = REFERENCE_SEARCH_IDLE_MESSAGE;
  ctx.subscriptions.push(
    tree,
    referenceTree,
    treeView,
    referenceTreeView,
    vscode.window.registerFileDecorationProvider(tree),
  );
  const clearReferenceSearchFeedback = () => {
    referenceSearchFeedback?.dispose();
    referenceSearchFeedback = undefined;
  };

  let bulkCollapsing = false;
  let syncingTree = false;
  const syncExpansionState = async (
    element: CategoryNode | GroupNode | FunctionItem | IncludeItem,
    expanded: boolean,
  ) => {
    if (bulkCollapsing || syncingTree) return;
    tree.recordManualExpansionState(
      element as CategoryNode | GroupNode,
      expanded,
    );
    await new Promise<void>((resolve) =>
      setImmediate(() => setImmediate(resolve)),
    );
    if (bulkCollapsing || syncingTree) return;
    const generation = beginTreeSync();
    try {
      const canonical = tree.syncExpansionState(
        element as CategoryNode | GroupNode,
        expanded,
        !expanded,
      );
      if (expanded && canonical) {
        tree.refreshNode(canonical);
        if (canonical instanceof GroupNode) tree.syncCategoryContext(canonical);
      }
    } finally {
      finishTreeSync(generation);
    }
  };
  const syncSelection = (
    selection: readonly (
      | CategoryNode
      | GroupNode
      | FunctionItem
      | IncludeItem
    )[],
  ) => {
    const selected = selection[0];
    const canonical = selected
      ? (tree.findEquivalentNode(selected) ?? selected)
      : undefined;
    lastTreeSelection = canonical;
    tree.setSelected(canonical);
  };

  const syncLastTreeSelectionToVisibleView = async () => {
    if (
      !lastTreeSelection ||
      synchronizingSelection ||
      bulkCollapsing ||
      !treeView.visible
    )
      return;
    const canonical =
      tree.findEquivalentNode(lastTreeSelection) ?? lastTreeSelection;
    lastTreeSelection = canonical;
    if (treeView.selection.some((item) => item.id === canonical.id)) return;
    const generation = beginTreeSync();
    synchronizingSelection = true;
    try {
      if (canonical instanceof FunctionItem || canonical instanceof IncludeItem)
        tree.prepareReveal(canonical);
      try {
        await treeView.reveal(canonical, {
          select: true,
          focus: false,
          expand: true,
        });
      } catch (err) {
        reportError(vscode.l10n.t("Could not synchronize the symbol tree selection"), err);
      }
    } finally {
      synchronizingSelection = false;
      finishTreeSync(generation);
    }
  };

  ctx.subscriptions.push(
    treeView.onDidExpandElement((e) => {
      if (bulkCollapsing) return;
      if (e.element instanceof GroupNode || e.element instanceof CategoryNode)
        void syncExpansionState(e.element, true);
    }),
    treeView.onDidCollapseElement((e) => {
      if (bulkCollapsing || syncingTree) return;
      if (e.element instanceof GroupNode || e.element instanceof CategoryNode)
        void syncExpansionState(e.element, false);
    }),
    treeView.onDidChangeSelection((e) => {
      syncSelection(e.selection);
    }),
  );

  const syncExpandedContext = () => {
    const categories = tree.getChildren();
    void vscode.commands.executeCommand(
      "setContext",
      "caplexplorer.expanded",
      categories.some(
        (node) =>
          node.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
      ),
    );
  };
  ctx.subscriptions.push(tree.onDidChangeTreeData(syncExpandedContext));
  syncExpandedContext();
  const setExpanded = (val: boolean) => tree.setAllExpanded(val);

  ctx.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(
      { scheme: "file", pattern: "**/*.[cC][aAiI][nN]" },
      {
        provideDocumentSymbols: (document, token) =>
          caplOutline.provideDocumentSymbolsAsync(document, token),
      },
      { label: "CAPL" },
    ),
    vscode.languages.registerDefinitionProvider(
      { scheme: "file", pattern: "**/*.[cC][aAiI][nN]" },
      caplNavigation,
    ),
    vscode.languages.registerReferenceProvider(
      { scheme: "file", pattern: "**/*.[cC][aAiI][nN]" },
      caplNavigation,
    ),

    vscode.commands.registerTextEditorCommand(
      "caplexplorer.gotoDefinition",
      async (editor) => {
        if (!/\.(can|cin)$/i.test(editor.document.fileName)) return;
        definitionSearchCancellation?.cancel();
        const cancellation = new vscode.CancellationTokenSource();
        definitionSearchCancellation = cancellation;
        void vscode.commands.executeCommand(
          "setContext",
          "caplexplorer.definitionSearchRunning",
          true,
        );
        const document = editor.document;
        const position = editor.selection.active;
        const version = document.version;
        const changeSubscription = vscode.workspace.onDidChangeTextDocument(
          (event) => {
            if (event.document === document) cancellation.cancel();
          },
        );
        try {
          const definitions = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t("Finding CAPL definition (F12)…"),
              cancellable: true,
            },
            async (progress, token) => {
              const subscription = token.onCancellationRequested(() =>
                cancellation.cancel(),
              );
              progress.report({ message: vscode.l10n.t("Resolving the definition…") });
              try {
                return await caplNavigation.findDefinitions(
                  document,
                  position,
                  cancellation.token,
                );
              } finally {
                subscription.dispose();
              }
            },
          );
          if (
            document.version !== version ||
            cancellation.token.isCancellationRequested ||
            vscode.window.activeTextEditor !== editor
          )
            return;
          if (!definitions) {
            vscode.window.showInformationMessage(
              vscode.l10n.t("No CAPL definition found at the cursor."),
            );
            return;
          }
          const definition = await pickDefinition(
            definitions,
            "definition",
            cancellation.token,
          );
          if (
            !definition ||
            document.version !== version ||
            cancellation.token.isCancellationRequested ||
            vscode.window.activeTextEditor !== editor ||
            !isSearchResultCurrent(definitions)
          )
            return;
          await vscode.commands.executeCommand(
            "caplexplorer.openReference",
            definition,
          );
        } catch (error) {
          if (
            !cancellation.token.isCancellationRequested &&
            !(error instanceof NavigationInvalidatedError)
          ) {
            reportError(vscode.l10n.t("Definition search failed"), error);
            void vscode.window.showWarningMessage(
              vscode.l10n.t("CAPL definition search failed. See the CAPL Explorer output."),
            );
          }
        } finally {
          changeSubscription.dispose();
          if (definitionSearchCancellation === cancellation) {
            definitionSearchCancellation = undefined;
            void vscode.commands.executeCommand(
              "setContext",
              "caplexplorer.definitionSearchRunning",
              false,
            );
          }
          cancellation.dispose();
        }
      },
    ),

    vscode.commands.registerTextEditorCommand(
      "caplexplorer.findAllReferences",
      async (editor) => {
        if (!/\.(can|cin)$/i.test(editor.document.fileName)) return;
        referenceSearchCancellation?.cancel();
        clearReferenceSearchFeedback();
        const document = editor.document;
        const position = editor.selection.active;
        const version = document.version;
        const cancellation = new vscode.CancellationTokenSource();
        const searchGeneration = ++referenceSearchGeneration;
        referenceSearchCancellation = cancellation;
        referenceTree.clear();
        referenceTreeView.message = REFERENCE_SEARCH_LOADING_MESSAGE;
        await vscode.commands.executeCommand("caplexplorer.references.focus");
        const documentChangeSubscription =
          vscode.workspace.onDidChangeTextDocument((event) => {
            if (event.document === document && document.version !== version)
              cancellation.cancel();
          });
        let progressReporter:
          | vscode.Progress<{ message?: string; increment?: number }>
          | undefined;
        const setReferenceSearchMessage = (message: string) => {
          if (
            referenceSearchCancellation === cancellation &&
            referenceSearchGeneration === searchGeneration
          ) {
            referenceTreeView.message = message;
            progressReporter?.report({ message });
          }
        };
        const finishReferenceSearchMessage = (
          message: string,
          duration = 5000,
        ) => {
          if (
            referenceSearchCancellation !== cancellation ||
            referenceSearchGeneration !== searchGeneration
          )
            return;
          referenceTreeView.message = message;
          clearReferenceSearchFeedback();
          referenceSearchFeedback = vscode.window.setStatusBarMessage(
            message,
            duration,
          );
        };

        try {
          await vscode.commands.executeCommand(
            "setContext",
            "caplexplorer.referenceSearchRunning",
            true,
          );
          const outcome = await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: vscode.l10n.t("Finding all CAPL references (Shift+Alt+F12)…"),
              cancellable: true,
            },
            async (progress, progressToken) => {
              progressReporter = progress;
              const cancellationSubscription =
                progressToken.onCancellationRequested(() =>
                  cancellation.cancel(),
                );
              try {
                const token = cancellation.token;
                setReferenceSearchMessage(vscode.l10n.t("Resolving CAPL definition candidates…"));
                const identifierRange = document.getWordRangeAtPosition(
                  position,
                  /[A-Za-z_]\w*/,
                );
                if (!identifierRange) return { missingIdentifier: true };
                const definitions = await caplNavigation.findDefinitions(
                  document,
                  position,
                  token,
                );
                if (token.isCancellationRequested) return { cancelled: true };
                if (!definitions) {
                  setReferenceSearchMessage(
                    vscode.l10n.t("Scanning calls to CAPL test functions without a source definition…"),
                  );
                  const result = await caplNavigation.findAllReferences(
                    document,
                    position,
                    token,
                  );
                  if (token.isCancellationRequested) return { cancelled: true };
                  return result ? { result } : { missingDefinition: true };
                }
                if (
                  definitions.candidates.length > 1 ||
                  definitions.incomplete
                ) {
                  setReferenceSearchMessage(
                    vscode.l10n.t("Select a CAPL definition to continue the reference search…"),
                  );
                }
                const definition = await pickDefinition(
                  definitions,
                  "references",
                  token,
                );
                if (
                  !definition ||
                  token.isCancellationRequested ||
                  document.version !== version ||
                  !isSearchResultCurrent(definitions)
                )
                  return { cancelled: true };
                setReferenceSearchMessage(vscode.l10n.t("Scanning for CAPL references…"));
                const result = await caplNavigation.findAllReferences(
                  document,
                  position,
                  token,
                  definition,
                );
                if (token.isCancellationRequested) return { cancelled: true };
                return { result };
              } finally {
                cancellationSubscription.dispose();
                progressReporter = undefined;
              }
            },
          );
          if (referenceSearchCancellation !== cancellation) return;
          if (
            "cancelled" in outcome ||
            cancellation.token.isCancellationRequested
          ) {
            finishReferenceSearchMessage(vscode.l10n.t("CAPL reference search canceled."), 3000);
            return;
          }
          const result = "result" in outcome ? outcome.result : undefined;
          if (result && !isSearchResultCurrent(result)) {
            reportError(
              vscode.l10n.t("CAPL reference results became stale"),
              searchResultInvalidationReason(result) ?? vscode.l10n.t("Result validation failed for an unknown reason"),
            );
            finishReferenceSearchMessage(vscode.l10n.t("The results are stale. Rerun the search."));
            return;
          }
          if ("missingIdentifier" in outcome) {
            finishReferenceSearchMessage(
              vscode.l10n.t("No searchable CAPL identifier at the cursor."),
            );
            return;
          }
          if ("missingDefinition" in outcome) {
            finishReferenceSearchMessage(
              vscode.l10n.t("No CAPL definition or supported built-in function found at the cursor."),
            );
            return;
          }
          if (!result) {
            finishReferenceSearchMessage(vscode.l10n.t("No CAPL references found for the identifier at the cursor."));
            return;
          }
          referenceTree.setResult(result);
          const summary = result.unresolved
            ? vscode.l10n.t("{0} · Results: {1} · Files scanned: {2} · No source definition found; matched CAPL test calls", result.name, result.matches.length, result.searchedFiles)
            : vscode.l10n.t("{0} · Results: {1} · Files scanned: {2}", result.name, result.matches.length, result.searchedFiles);
          setReferenceSearchMessage(
            result.incomplete ? vscode.l10n.t("{0} · May be incomplete", summary) : summary,
          );
        } catch (error) {
          if (error instanceof NavigationInvalidatedError) {
            reportError(vscode.l10n.t("CAPL reference search became invalid"), error.reason);
            finishReferenceSearchMessage(vscode.l10n.t("The results are stale. Rerun the search."));
          } else if (cancellation.token.isCancellationRequested)
            finishReferenceSearchMessage(vscode.l10n.t("CAPL reference search canceled."));
          else
            finishReferenceSearchMessage(
              vscode.l10n.t("CAPL reference search failed. See the CAPL Explorer output."),
            );
          if (
            !cancellation.token.isCancellationRequested &&
            !(error instanceof NavigationInvalidatedError)
          ) {
            reportError(vscode.l10n.t("Reference search failed"), error);
          }
        } finally {
          documentChangeSubscription.dispose();
          if (referenceSearchCancellation === cancellation) {
            referenceSearchCancellation = undefined;
            await vscode.commands.executeCommand(
              "setContext",
              "caplexplorer.referenceSearchRunning",
              false,
            );
          }
          cancellation.dispose();
        }
      },
    ),

    vscode.commands.registerCommand("caplexplorer.cancelReferenceSearch", () => {
      referenceSearchCancellation?.cancel();
      referenceSearchCancellation?.dispose();
      definitionSearchCancellation?.cancel();
      definitionSearchCancellation?.dispose();
    }),

    vscode.commands.registerCommand(
      "caplexplorer.openReferenceMatch",
      async (item: ReferenceMatchItem) => {
        if (!item?.valid) {
          void vscode.window.showWarningMessage(vscode.l10n.t("This reference location is stale. Rerun the search."));
          return;
        }
        await vscode.commands.executeCommand(
          "caplexplorer.openReference",
          item.match.location,
        );
      },
    ),
    vscode.commands.registerCommand("caplexplorer.refreshReferences", async () => {
      const definition = referenceTree.definition;
      if (!definition) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t("The target definition is stale. Select the identifier in the editor to search again."),
        );
        return;
      }
      if (
        !(await vscode.commands.executeCommand(
          "caplexplorer.openReference",
          definition,
        ))
      )
        return;
      await vscode.commands.executeCommand("caplexplorer.findAllReferences");
    }),

    vscode.commands.registerCommand(
      "caplexplorer.openReference",
      async (location: vscode.Location) => {
        if (!location) return;
        try {
          resumeCursorTreeSync();
          const document = await vscode.workspace.openTextDocument(
            location.uri,
          );
          const targetSelection = new vscode.Range(
            location.range.start,
            location.range.start,
          );
          const editor = await vscode.window.showTextDocument(document, {
            preserveFocus: false,
            preview: false,
            selection: targetSelection,
          });
          editor.selection = new vscode.Selection(
            location.range.start,
            location.range.start,
          );
          editor.revealRange(
            location.range,
            vscode.TextEditorRevealType.InCenterIfOutsideViewport,
          );
          if (
            lastTreeDocument !== document ||
            lastTreeVersion !== document.version ||
            deferredTreeUpdate
          ) {
            await refreshEditor(editor, false, true);
          }
          if (
            vscode.window.activeTextEditor === editor &&
            editor.selection.active.isEqual(location.range.start)
          ) {
            await syncTreeToCursor(editor, false, true, true);
            await resyncNativeOutlineSelection();
          }
          return true;
        } catch (error) {
          reportError(vscode.l10n.t("Could not open reference"), error);
          void vscode.window.showWarningMessage(
            vscode.l10n.t("Could not open the reference location. Rerun the search."),
          );
          return false;
        }
      },
    ),
    vscode.commands.registerCommand("caplexplorer.showOutput", showOutput),

    vscode.commands.registerCommand("caplexplorer.clearReferences", () => {
      const activeSearch = referenceSearchCancellation;
      referenceSearchCancellation = undefined;
      referenceSearchGeneration++;
      activeSearch?.cancel();
      clearReferenceSearchFeedback();
      referenceTree.clear();
      void vscode.commands.executeCommand(
        "setContext",
        "caplexplorer.referenceSearchRunning",
        false,
      );
      referenceTreeView.message = REFERENCE_SEARCH_IDLE_MESSAGE;
    }),

    vscode.commands.registerCommand("caplexplorer.markAll", async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) {
        vscode.window.showWarningMessage(vscode.l10n.t("No active editor."));
        return;
      }
      if (!isSupported(ed.document)) return;
      await refreshEditor(ed, true);
    }),

    vscode.commands.registerCommand("caplexplorer.clear", () => {
      refreshRequest++;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      if (suppressResetTimer) {
        clearTimeout(suppressResetTimer);
        suppressResetTimer = null;
      }
      if (bulkResetTimer) {
        clearTimeout(bulkResetTimer);
        bulkResetTimer = null;
      }
      if (syncingResetTimer) {
        clearTimeout(syncingResetTimer);
        syncingResetTimer = null;
      }
      treeSyncGeneration++;
      suppressCursorReveal = false;
      bulkCollapsing = false;
      syncingTree = false;
      lastSyncedLeaf = null;
      deco.clear();
      tree.clear();
      resetTreeRenderState();
    }),

    vscode.commands.registerCommand("caplexplorer.refresh", async () => {
      const ed = vscode.window.activeTextEditor;
      if (ed && isSupported(ed.document)) await refreshEditor(ed, true);
    }),

    vscode.commands.registerCommand("caplexplorer.toggleAuto", async () => {
      const c = cfg();
      const inspected = c.inspect<boolean>("autoRefresh");
      const currentGlobal =
        inspected?.globalValue ?? inspected?.defaultValue ?? true;
      const next = !currentGlobal;
      const hasWorkspaceOverride =
        inspected?.workspaceValue !== undefined ||
        inspected?.workspaceFolderValue !== undefined;
      try {
        await c.update("autoRefresh", next, vscode.ConfigurationTarget.Global);
        vscode.window.setStatusBarMessage(
          hasWorkspaceOverride
            ? next
              ? vscode.l10n.t("Global auto refresh enabled (overridden by workspace settings).")
              : vscode.l10n.t("Global auto refresh disabled (overridden by workspace settings).")
            : next
              ? vscode.l10n.t("Symbol tree: auto refresh enabled.")
              : vscode.l10n.t("Symbol tree: auto refresh disabled."),
          3000,
        );
      } catch (err) {
        reportError(vscode.l10n.t("Could not toggle auto refresh"), err);
      }
    }),

    vscode.commands.registerCommand("caplexplorer.settings", async () => {
      preserveTreeForSettingsUntil = Date.now() + 3000;
      try {
        return await vscode.commands.executeCommand(
          "workbench.action.openSettings",
          `@ext:${ctx.extension?.id ?? "shawn-martin.caplexplorer"}`,
        );
      } catch (error) {
        preserveTreeForSettingsUntil = 0;
        throw error;
      }
    }),

    vscode.commands.registerCommand(
      "caplexplorer.goto",
      async (item: FunctionItem | IncludeItem) => {
        tree.setSelected(item);
        const isItemDocument = (
          editor: vscode.TextEditor | undefined,
        ): editor is vscode.TextEditor =>
          !!editor && editor.document.uri.toString() === item.uri.toString();
        let ed = isItemDocument(vscode.window.activeTextEditor)
          ? vscode.window.activeTextEditor
          : vscode.window.visibleTextEditors.find(isItemDocument);
        if (ed) {
          if (ed !== vscode.window.activeTextEditor) {
            ed = await vscode.window.showTextDocument(ed.document, {
              viewColumn: ed.viewColumn,
              preserveFocus: false,
              preview: false,
            });
          }
        } else {
          const doc = await vscode.workspace.openTextDocument(item.uri);
          ed = await vscode.window.showTextDocument(doc, {
            preserveFocus: false,
            preview: false,
          });
        }
        suppressCursorReveal = true;
        lastSyncedLeaf = item;
        if (suppressResetTimer) clearTimeout(suppressResetTimer);
        suppressResetTimer = setTimeout(() => {
          suppressResetTimer = null;
          suppressCursorReveal = false;
        }, 500);
        ed.revealRange(item.range, vscode.TextEditorRevealType.InCenter);
        ed.selection = new vscode.Selection(item.range.start, item.range.start);
        const current = tree.findEquivalentNode(item);
        if (current instanceof FunctionItem || current instanceof IncludeItem) {
          lastTreeSelection = current;
          if (treeView.visible) {
            try {
              await treeView.reveal(current, {
                select: true,
                focus: false,
                expand: false,
              });
            } catch (error) {
              reportError(vscode.l10n.t("Could not synchronize the symbol tree selection"), error);
            }
          }
        }
      },
    ),

    vscode.commands.registerCommand(
      "caplexplorer.openInclude",
      async (item: IncludeItem) => {
        if (!item?.includePath) return;
        try {
          const document = await vscode.workspace.openTextDocument(item.uri);
          const uri = await resolveCaplInclude(document, item.includePath);
          if (!uri) throw new Error(vscode.l10n.t("Include file not found"));
          const existing = vscode.window.visibleTextEditors.find(
            (e) => e.document.uri.toString() === uri.toString(),
          );
          if (existing) {
            await vscode.window.showTextDocument(existing.document, {
              viewColumn: existing.viewColumn,
              preserveFocus: false,
              preview: false,
            });
          } else {
            const doc = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(doc, {
              preserveFocus: false,
              preview: false,
            });
          }
        } catch (error) {
          reportError(vscode.l10n.t("Could not resolve or open the include file"), error);
          vscode.window.showErrorMessage(vscode.l10n.t("Could not open the include file."));
        }
      },
    ),

    vscode.commands.registerCommand("caplexplorer.expandAll", () => {
      if (bulkResetTimer) clearTimeout(bulkResetTimer);
      try {
        bulkCollapsing = true;
        setExpanded(true);
        lastSyncedLeaf = null;
      } finally {
        bulkResetTimer = setTimeout(() => {
          bulkResetTimer = null;
          bulkCollapsing = false;
        }, 500);
      }
    }),

    vscode.commands.registerCommand("caplexplorer.collapseAll", () => {
      if (bulkResetTimer) clearTimeout(bulkResetTimer);
      try {
        bulkCollapsing = true;
        tree.collapseAllLevels();
        vscode.commands.executeCommand("setContext", "caplexplorer.expanded", false);
        lastSyncedLeaf = null;
      } finally {
        bulkResetTimer = setTimeout(() => {
          bulkResetTimer = null;
          bulkCollapsing = false;
        }, 500);
      }
    }),

    vscode.commands.registerCommand(
      "caplexplorer.toggleGroups",
      (node: CategoryNode) => {
        if (!node) return;
        const anyExpanded = node.children.some(
          (c): c is GroupNode =>
            c instanceof GroupNode &&
            c.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
        );
        const next = !anyExpanded;
        tree.setGroupsExpanded(node.category, next);
        lastSyncedLeaf = null;
      },
    ),

    vscode.commands.registerCommand(
      "caplexplorer.toggleGroupsCollapsed",
      (node: CategoryNode) => {
        if (!node) return;
        tree.setGroupsExpanded(node.category, false);
        lastSyncedLeaf = null;
      },
    ),

    vscode.commands.registerCommand("caplexplorer.search", async () => {
      const leaves = tree.collectAllLeaves();
      if (leaves.length === 0) {
        vscode.window.showInformationMessage(vscode.l10n.t("The symbol tree is empty."));
        return;
      }
      type LeafPick = vscode.QuickPickItem & {
        leaf: FunctionItem | IncludeItem;
      };
      const items: LeafPick[] = leaves.map((l) => {
        const isFn = l instanceof FunctionItem;
        const fnType = isFn ? (l as FunctionItem).type : "";
        const line = l.range.start.line + 1;
        const categoryLabel = isFn
          ? CATEGORY_LABEL[(l as FunctionItem).category]
          : CATEGORY_LABEL.includes;
        const descParts = [categoryLabel];
        if (l.commented) descParts.push(vscode.l10n.t("commented"));
        if (isFn && fnType) descParts.push(fnType);
        descParts.push(`L${line}`);
        return {
          label: l.symbol.name,
          description: descParts.join(" · "),
          leaf: l,
        };
      });

      const pick = vscode.window.createQuickPick<LeafPick>();
      pick.items = items;
      pick.placeholder = vscode.l10n.t("Filter symbols and press Enter to go to the selected symbol.");
      pick.matchOnDescription = true;
      pick.onDidAccept(async () => {
        const sel = pick.selectedItems[0];
        pick.hide();
        if (sel) {
          await vscode.commands.executeCommand("caplexplorer.goto", sel.leaf);
          tree.prepareReveal(sel.leaf);
          if (!treeView.visible) return;
          const syncGeneration = beginTreeSync();
          synchronizingSelection = true;
          try {
            try {
              await treeView.reveal(sel.leaf, {
                select: true,
                focus: true,
                expand: false,
              });
            } catch (err) {
              reportError(vscode.l10n.t("Could not reveal the selected symbol"), err);
            }
          } finally {
            synchronizingSelection = false;
            finishTreeSync(syncGeneration);
          }
          const activeEd = vscode.window.activeTextEditor;
          if (activeEd) {
            try {
              await vscode.window.showTextDocument(activeEd.document, {
                viewColumn: activeEd.viewColumn,
                preserveFocus: false,
                preview: false,
              });
            } catch {
            }
          }
        }
      });
      pick.onDidHide(() => {
        pick.dispose();
      });
      pick.show();
    }),
  );

  let lastTreeDocument: vscode.TextDocument | null = null;
  const invalidateReferenceFiles = (uris: readonly vscode.Uri[]) => {
    const caplUris = uris.filter((uri) => /\.(can|cin)$/i.test(uri.fsPath));
    if (caplUris.length && referenceTree.invalidateFiles(caplUris)) {
      referenceTreeView.message = "";
    }
  };
  ctx.subscriptions.push(
    vscode.workspace.onDidCreateFiles((event) =>
      invalidateReferenceFiles(event.files),
    ),
    vscode.workspace.onDidDeleteFiles((event) =>
      invalidateReferenceFiles(event.files),
    ),
    vscode.workspace.onDidRenameFiles((event) =>
      invalidateReferenceFiles(
        event.files.flatMap((file) => [file.oldUri, file.newUri]),
      ),
    ),
  );
  let lastTreeSignature = "";
  let deferredTreeUpdate = false;
  let lastTreeVersion = -1;
  let preserveDeferredState = false;
  let pendingCursorSync = false;
  const parsedSymbols = new WeakMap<
    vscode.TextDocument,
    { version: number; symbols: vscode.DocumentSymbol[] }
  >();
  let decorationRequest = 0;

  function resetTreeRenderState() {
    lastTreeDocument = null;
    lastTreeSignature = "";
    deferredTreeUpdate = false;
    lastTreeVersion = -1;
    preserveDeferredState = false;
    pendingCursorSync = false;
    lastTreeSelection = undefined;
  }

  async function refreshEditor(
    ed: vscode.TextEditor,
    forceTreeUpdate = false,
    preserveState = false,
    showCount = true,
  ) {
    const request = ++refreshRequest;
    const version = ed.document.version;
    try {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (
        request !== refreshRequest ||
        vscode.window.activeTextEditor !== ed ||
        ed.document.version !== version
      )
        return;

      const showMarkers = cfg().get<boolean>("showSymbolMarkers", true);
      const shouldRenderTree = forceTreeUpdate || isFunctionTreeVisible();
      if (
        !shouldRenderTree &&
        preserveState &&
        lastTreeDocument === ed.document
      )
        preserveDeferredState = true;
      if (!showMarkers) deco.clear();
      if (!showMarkers && !shouldRenderTree) {
        deferredTreeUpdate = true;
        return;
      }
      const symbols = await getSymbols(ed.document, {
        get isCancellationRequested() {
          return (
            request !== refreshRequest ||
            ed.document.version !== version ||
            vscode.window.activeTextEditor !== ed
          );
        },
        onCancellationRequested: () => new vscode.Disposable(() => {}),
      });
      if (!symbols) return;
      if (
        request !== refreshRequest ||
        vscode.window.activeTextEditor !== ed ||
        ed.document.version !== version
      )
        return;
      parsedSymbols.set(ed.document, { version, symbols });
      if (showMarkers && cfg().get<boolean>("showSymbolMarkers", true))
        deco.apply(ed, symbols);
      if (!shouldRenderTree) {
        deferredTreeUpdate = true;
        return;
      }

      const signature = symbolTreeSignature(ed.document, symbols);
      const needsTreeUpdate =
        forceTreeUpdate ||
        deferredTreeUpdate ||
        lastTreeDocument !== ed.document ||
        lastTreeSignature !== signature;
      let added: FunctionItem[] = [];
      const preserveTreeState =
        !forceTreeUpdate && (preserveState || preserveDeferredState);
      const keepState = preserveTreeState && lastTreeDocument === ed.document;
      const restoringDocumentState =
        preserveTreeState && lastTreeDocument !== ed.document;
      if (needsTreeUpdate) {
        const generation = beginTreeSync();
        try {
          added = tree.update(ed.document, symbols, preserveTreeState);
        } finally {
          finishTreeSync(generation);
        }
        if (restoringDocumentState) {
          suppressRestoredTreeSyncUntil = Date.now() + 350;
        }
        const oldSelectedId = lastSyncedLeaf?.id;
        lastSyncedLeaf = keepState
          ? (tree
              .collectAllLeaves()
              .find((leaf) => leaf.id === oldSelectedId) ?? null)
          : null;
        lastTreeDocument = ed.document;
        lastTreeSignature = signature;
        deferredTreeUpdate = false;
      }
      lastTreeVersion = ed.document.version;
      preserveDeferredState = false;
      const restoredLeaf = restoringDocumentState
        ? tree.getSelectedLeaf()
        : null;
      if (restoredLeaf) lastTreeSelection = restoredLeaf;
      if (restoredLeaf && tree.isNodeVisible(restoredLeaf))
        void restoreTreeViewport(ed, restoredLeaf);
      const cursorLeaf = tree.findLeafAtLine(ed.selection.active.line);
      const shouldSync =
        pendingCursorSync ||
        (keepState &&
          cursorLeaf &&
          added.includes(cursorLeaf as FunctionItem)) ||
        (forceTreeUpdate && !!cursorLeaf);
      pendingCursorSync = false;
      if (shouldSync) await syncTreeToCursor(ed, forceTreeUpdate);
      if (showCount) {
        const count = tree.collectAllLeaves().length;
        vscode.window.setStatusBarMessage(vscode.l10n.t("Symbol tree: {0} nodes", count), 3000);
      }
    } catch (err) {
      if (request !== refreshRequest) return;
      reportError(vscode.l10n.t("Symbol tree refresh failed"), err);
      vscode.window.setStatusBarMessage(vscode.l10n.t("Symbol tree: refresh failed."), 3000);
    }
  }

  async function refreshSymbolMarkers(ed: vscode.TextEditor) {
    const request = ++decorationRequest;
    const version = ed.document.version;
    try {
      if (!cfg().get<boolean>("showSymbolMarkers", true)) {
        deco.clear();
        return;
      }
      let snapshot = parsedSymbols.get(ed.document);
      if (!snapshot || snapshot.version !== version) {
        const symbols = await getSymbols(ed.document, {
          get isCancellationRequested() {
            return (
              request !== decorationRequest ||
              vscode.window.activeTextEditor !== ed ||
              ed.document.version !== version
            );
          },
          onCancellationRequested: () => new vscode.Disposable(() => {}),
        });
        if (!symbols) return;
        snapshot = { version, symbols };
        parsedSymbols.set(ed.document, snapshot);
      }
      if (
        request !== decorationRequest ||
        vscode.window.activeTextEditor !== ed ||
        ed.document.version !== version ||
        !cfg().get<boolean>("showSymbolMarkers", true)
      )
        return;
      deco.apply(ed, snapshot.symbols);
    } catch (err) {
      if (request === decorationRequest)
        reportError(vscode.l10n.t("Could not refresh symbol markers"), err);
    }
  }

  function isSupported(doc: vscode.TextDocument): boolean {
    return /\.(can|cin)$/i.test(doc.fileName);
  }

  ctx.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(async (ed) => {
      const preserveCurrentTree =
        !ed && Date.now() <= preserveTreeForSettingsUntil;
      preserveTreeForSettingsUntil = 0;
      definitionSearchCancellation?.cancel();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      if (preserveCurrentTree) {
        refreshRequest++;
        preserveDeferredState = true;
        return;
      }
      lastSyncedLeaf = null;
      lastTreeSelection = undefined;
      pendingCursorSync = false;
      tree.rememberCurrentState();
      if (!ed || !isSupported(ed.document)) {
        refreshRequest++;
        deco.clear();
        tree.clear();
        resetTreeRenderState();
        return;
      }
      await refreshEditor(ed, false, true);
    }),

    vscode.workspace.onDidSaveTextDocument(async (doc) => {
      if (!cfg().get("autoRefresh", true) || !isSupported(doc)) return;
      const ed = vscode.window.activeTextEditor;
      if (ed?.document === doc) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        await refreshEditor(ed, false, true);
      }
    }),

    vscode.workspace.onDidChangeTextDocument((e) => {
      caplDocumentModelService.recordDocumentChange(e);
      if (referenceTree.updateDocument(e)) referenceTreeView.message = "";
      if (vscode.window.activeTextEditor?.document === e.document)
        refreshRequest++;
      if (!cfg().get("autoRefresh", true) || !isSupported(e.document)) return;
      const ms = cfg().get<number>("refreshDebounceMs", 600);
      if (ms <= 0) return;
      const ed = vscode.window.activeTextEditor;
      if (!ed || ed.document !== e.document) return;
      scheduleDebouncedRefresh(ed, ms);
    }),

    vscode.languages.onDidChangeDiagnostics((e) => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || !isSupported(ed.document)) return;
      if (!e.uris.some((uri) => uri.toString() === ed.document.uri.toString()))
        return;
      tree.updateDiagnostics(ed.document.uri);
    }),

    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("caplexplorer")) return;
      if (e.affectsConfiguration("caplexplorer.showLineNumber"))
        tree.refreshVisibility();
      if (e.affectsConfiguration("caplexplorer.showDiagnostics"))
        tree.updateDiagnostics();
      const markerChanged = e.affectsConfiguration("caplexplorer.showSymbolMarkers");
      const autoChanged = e.affectsConfiguration("caplexplorer.autoRefresh");
      if (markerChanged) {
        const ed = vscode.window.activeTextEditor;
        if (!cfg().get<boolean>("showSymbolMarkers", true)) deco.clear();
        else if (ed && isSupported(ed.document)) void refreshSymbolMarkers(ed);
      }
      if (!autoChanged) return;
      if (!cfg().get<boolean>("autoRefresh", true)) {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        refreshRequest++;
        return;
      }
      const ed = vscode.window.activeTextEditor;
      if (ed && isSupported(ed.document)) void refreshEditor(ed, false, true, false);
    }),

    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (!cfg().get<boolean>("syncTreeWithCursor", true)) return;
      if (!isFunctionTreeVisible()) return;
      const ed = e.textEditor;
      if (!ed || !isSupported(ed.document)) return;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(async () => {
        syncTimer = null;
        await syncTreeToCursor(ed, false, true);
      }, 150);
    }),
  );

  let syncTimer: NodeJS.Timeout | null = null;
  let lastSyncedLeaf: FunctionItem | IncludeItem | null = null;
  let suppressCursorReveal = false;
  let suppressResetTimer: NodeJS.Timeout | null = null;
  let bulkResetTimer: NodeJS.Timeout | null = null;
  let syncingResetTimer: NodeJS.Timeout | null = null;
  let treeSyncGeneration = 0;

  function resumeCursorTreeSync() {
    suppressCursorReveal = false;
    lastSyncedLeaf = null;
    if (suppressResetTimer) {
      clearTimeout(suppressResetTimer);
      suppressResetTimer = null;
    }
  }

  async function restoreTreeViewport(
    ed: vscode.TextEditor,
    leaf: FunctionItem | IncludeItem,
  ) {
    const version = ed.document.version;
    await new Promise<void>((resolve) =>
      setTimeout(resolve, TREE_VIEWPORT_RESTORE_DELAY_MS),
    );
    if (
      !treeView.visible ||
      vscode.window.activeTextEditor !== ed ||
      ed.document.version !== version ||
      lastTreeDocument !== ed.document ||
      lastTreeSelection !== leaf ||
      tree.findNodeById(leaf.id) !== leaf ||
      !tree.isNodeVisible(leaf) ||
      treeView.selection.includes(leaf)
    )
      return;
    const generation = beginTreeSync();
    synchronizingSelection = true;
    tree.setSelected(leaf);
    try {
      try {
        await treeView.reveal(leaf, {
          select: true,
          focus: false,
          expand: false,
        });
      } catch (err) {
        reportError(vscode.l10n.t("Could not restore symbol tree position for {0}", leaf.symbol.name), err);
      }
    } finally {
      synchronizingSelection = false;
      finishTreeSync(generation);
    }
  }

  async function syncTreeToCursor(
    ed: vscode.TextEditor,
    forceReveal = false,
    focusTree = false,
    navigation = false,
  ) {
    if (
      !cfg().get<boolean>("syncTreeWithCursor", true) ||
      !isFunctionTreeVisible()
    )
      return;
    if (vscode.window.activeTextEditor !== ed) return;
    if (
      lastTreeDocument !== ed.document ||
      lastTreeVersion !== ed.document.version
    ) {
      pendingCursorSync = true;
      return;
    }
    const leaf = tree.findLeafAtLine(ed.selection.active.line);
    if (!leaf) return;
    if (
      !forceReveal &&
      !navigation &&
      Date.now() < suppressRestoredTreeSyncUntil
    ) {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        void syncTreeToCursor(ed, false, focusTree);
      }, suppressRestoredTreeSyncUntil - Date.now());
      return;
    }
    if (!forceReveal && suppressCursorReveal && leaf === lastSyncedLeaf) return;
    const alreadySelected =
      treeView.visible &&
      treeView.selection.some((selected) => selected === leaf);
    if (lastSyncedLeaf === leaf && tree.isNodeVisible(leaf) && alreadySelected)
      return;
    lastSyncedLeaf = leaf;
    lastTreeSelection = leaf;
    const generation = beginTreeSync();
    synchronizingSelection = true;
    tree.setSelected(leaf);
    try {
      tree.prepareReveal(leaf);
      if (treeView.visible) {
        try {
          await treeView.reveal(leaf, {
            select: true,
            focus: focusTree,
            expand: forceReveal,
          });
        } catch (err) {
          reportError(vscode.l10n.t("Could not synchronize the cursor with {0}", leaf.symbol.name), err);
        }
      }
    } finally {
      synchronizingSelection = false;
      finishTreeSync(generation);
    }
    if (focusTree && vscode.window.activeTextEditor === ed) {
      try {
        await vscode.commands.executeCommand(
          "workbench.action.focusActiveEditorGroup",
        );
      } catch {
      }
    }
  }

  async function resyncNativeOutlineSelection() {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    try {
      await vscode.commands.executeCommand("outline.followCursor");
      await vscode.commands.executeCommand("outline.followCursor");
    } catch {
    }
  }

  function beginTreeSync(): number {
    if (syncingResetTimer) {
      clearTimeout(syncingResetTimer);
      syncingResetTimer = null;
    }
    syncingTree = true;
    return ++treeSyncGeneration;
  }

  function finishTreeSync(generation: number) {
    if (generation !== treeSyncGeneration) return;
    syncingResetTimer = setTimeout(() => {
      syncingResetTimer = null;
      if (generation === treeSyncGeneration) syncingTree = false;
    }, 0);
  }

  let timer: NodeJS.Timeout | null = null;
  let refreshRequest = 0;
  let visibilityRefreshTimer: NodeJS.Timeout | null = null;

  const refreshVisibleTree = () => {
    if (!isFunctionTreeVisible()) return;
    if (visibilityRefreshTimer) clearTimeout(visibilityRefreshTimer);
    visibilityRefreshTimer = setTimeout(() => {
      visibilityRefreshTimer = null;
      if (!isFunctionTreeVisible()) return;
      const ed = vscode.window.activeTextEditor;
      if (!ed || !isSupported(ed.document)) return;
      if (
        !cfg().get<boolean>("autoRefresh", true) &&
        lastTreeDocument === ed.document
      )
        return;
      void refreshEditor(ed, false, true);
    }, 0);
  };
  const onFunctionTreeVisibilityChanged = () => {
    refreshVisibleTree();
    const ed = vscode.window.activeTextEditor;
    if (!deferredTreeUpdate && ed && lastTreeDocument === ed.document) {
      void syncLastTreeSelectionToVisibleView();
    }
  };
  ctx.subscriptions.push(
    treeView.onDidChangeVisibility(onFunctionTreeVisibilityChanged),
  );

  function scheduleDebouncedRefresh(ed: vscode.TextEditor, ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (
        cfg().get<boolean>("autoRefresh", true) &&
        vscode.window.activeTextEditor === ed &&
        isSupported(ed.document)
      ) {
        void refreshEditor(ed, false, true);
      }
    }, ms);
  }

  if (
    vscode.window.activeTextEditor &&
    isSupported(vscode.window.activeTextEditor.document)
  ) {
    void refreshEditor(vscode.window.activeTextEditor);
  }

  ctx.subscriptions.push(
    new vscode.Disposable(() => {
      disposeOutput();
      referenceSearchCancellation?.cancel();
      referenceSearchCancellation?.dispose();
      definitionSearchCancellation?.cancel();
      definitionSearchCancellation?.dispose();
      clearReferenceSearchFeedback();
      for (const pending of [
        syncTimer,
        suppressResetTimer,
        bulkResetTimer,
        syncingResetTimer,
        timer,
        visibilityRefreshTimer,
      ]) {
        if (pending) clearTimeout(pending);
      }
    }),
  );
}

async function getSymbols(
  doc: vscode.TextDocument,
  token: vscode.CancellationToken,
): Promise<vscode.DocumentSymbol[] | undefined> {
  return caplDocumentModelService.getSymbols(doc, token);
}

const signatureCache = new WeakMap<
  vscode.TextDocument,
  { version: number; symbols: vscode.DocumentSymbol[]; signature: string }
>();
function symbolTreeSignature(
  document: vscode.TextDocument,
  symbols: vscode.DocumentSymbol[],
): string {
  const cached = signatureCache.get(document);
  if (cached?.version === document.version && cached.symbols === symbols)
    return cached.signature;
  const signature = JSON.stringify(
    collectCaplSymbolEntries(document, symbols).map((entry) => [
      entry.category,
      entry.group,
      entry.commented,
      entry.display,
      entry.originalLine,
      entry.symbol.name,
      entry.symbol.kind,
      entry.symbol.detail,
      entry.symbol.range.start,
      entry.symbol.range.end,
      entry.symbol.selectionRange.start,
      entry.symbol.selectionRange.end,
    ]),
  );
  signatureCache.set(document, {
    version: document.version,
    symbols,
    signature,
  });
  return signature;
}

export function deactivate() {}
