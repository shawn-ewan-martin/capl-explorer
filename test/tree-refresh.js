const assert = require("node:assert/strict");
const { FunctionTreeProvider, GroupNode } = require("../out/treeView");
const { CaplSymbolProvider } = require("../out/symbolProvider");
const { CaplDocumentModelService } = require("../out/caplDocumentService");
const { CaplOutlineProvider } = require("../out/outlineProvider");

module.exports = async ({ vscode, document, settings, workspaceEvents }) => {
  const expanded = vscode.TreeItemCollapsibleState.Expanded;
  const collapsed = vscode.TreeItemCollapsibleState.Collapsed;
  const parser = new CaplSymbolProvider();
  const initial = `variables { int value; }
/// <A>
void first() {}
/// <B>
void second() {}
/// <C>
void third() {}`;
  const cat = (tree, name) =>
    tree.getChildren().find((node) => node.category === name);
  const group = (tree, name) =>
    cat(tree, "functions").children.find((node) => node.groupName === name);
  const leaf = (tree, name) =>
    tree.collectAllLeaves().find((node) => node.symbol.name === name);
  const tree = new FunctionTreeProvider();
  const refresh = (source, preserve = true, filename = "refresh.can") => {
    const doc = document(source, filename);
    const sourceSymbols = parser.provideDocumentSymbols(doc);
    const before = JSON.stringify(sourceSymbols);
    const outline = new CaplOutlineProvider().provideDocumentSymbols(doc);
    const added = tree.update(doc, sourceSymbols, preserve);
    assert.equal(
      JSON.stringify(sourceSymbols),
      before,
      "UI state must not mutate shared parser data",
    );
    assert.deepEqual(
      new CaplOutlineProvider().provideDocumentSymbols(doc),
      outline,
    );
    return added;
  };
  refresh(initial, false);
  assert.equal(cat(tree, "variables").collapsibleState, collapsed);
  assert.equal(cat(tree, "functions").collapsibleState, expanded);
  cat(tree, "variables").syncManualState(true);
  group(tree, "A").syncManualState(true);
  group(tree, "C").syncManualState(true);
  const firstId = leaf(tree, "first").id;
  const cId = group(tree, "C").id;
  const shifted = "\n\n" + initial;
  assert.deepEqual(
    refresh(shifted),
    [],
    "moving all line numbers must not count as adding functions",
  );
  assert.equal(cat(tree, "variables").collapsibleState, expanded);
  assert.equal(group(tree, "A").collapsibleState, expanded);
  assert.equal(group(tree, "B").collapsibleState, collapsed);
  assert.equal(group(tree, "C").id, cId);
  assert.equal(leaf(tree, "first").id, firstId);
  assert.equal(leaf(tree, "first").range.start.line, 4);
  assert.match(leaf(tree, "first").description, /L5$/);
  assert.equal(tree.findLeafAtLine(4), leaf(tree, "first"));
  assert.equal(leaf(tree, "first").command.arguments[0], leaf(tree, "first"));

  group(tree, "A").syncManualState(false);
  cat(tree, "functions").syncManualState(false);
  const oldCatId = cat(tree, "functions").id;
  const withAdded = shifted.replace(
    "void second() {}",
    "void second() {}\n/// <B>\nvoid added() {}",
  );
  assert.deepEqual(
    refresh(withAdded).map((node) => node.symbol.name),
    ["added"],
  );
  assert.equal(cat(tree, "functions").collapsibleState, expanded);
  assert.notEqual(
    cat(tree, "functions").id,
    oldCatId,
    "force reopening a manually collapsed category",
  );
  assert.equal(group(tree, "A").collapsibleState, collapsed);
  assert.equal(group(tree, "B").collapsibleState, expanded);
  assert.equal(group(tree, "B").iconPath.id, "folder-opened");
  assert.equal(group(tree, "C").collapsibleState, expanded);
  assert.equal(
    cat(tree, "functions").contextValue,
    "caplexplorer.categoryGroupsExpanded",
  );
  assert.equal(
    new Set(tree.collectAllLeaves().map((node) => node.id)).size,
    tree.collectAllLeaves().length,
  );

  const multiple =
    withAdded + "\n/// <D>\nvoid fourth() {}\n/// <A>\nvoid fifth() {}";
  assert.deepEqual(
    refresh(multiple)
      .map((node) => node.symbol.name)
      .sort(),
    ["fifth", "fourth"],
  );
  assert.equal(group(tree, "A").collapsibleState, expanded);
  assert.equal(group(tree, "D").collapsibleState, expanded);
  group(tree, "B").syncManualState(false);
  const removed = multiple
    .replace("void second() {}\n", "")
    .replace("void third() {}", "");
  assert.deepEqual(refresh(removed), []);
  assert.equal(leaf(tree, "second"), undefined);
  assert.equal(group(tree, "C"), undefined);
  assert.equal(group(tree, "B").collapsibleState, collapsed);
  assert.equal(group(tree, "A").collapsibleState, expanded);

  refresh(removed, false);
  assert.equal(cat(tree, "variables").collapsibleState, collapsed);
  assert.ok(
    cat(tree, "functions").children.every(
      (node) => node.collapsibleState === collapsed,
    ),
  );
  const duplicate =
    "/// <重载>\nvoid same(int a) {}\n/// <重载>\nvoid same(long a) {}";
  refresh(duplicate, false);
  assert.deepEqual(refresh("\n" + duplicate), []);
  assert.equal(
    refresh(duplicate + "\n/// <重载>\nvoid same(byte a) {}").length,
    1,
  );
  assert.equal(group(tree, "重载").collapsibleState, expanded);
  refresh("void loose() {}", false);
  cat(tree, "functions").syncManualState(false);
  assert.equal(refresh("void loose() {}\nvoid addedLoose() {}").length, 1);
  assert.equal(cat(tree, "functions").collapsibleState, expanded);
  const beforeBulkChange = cat(tree, "functions").id;
  tree.collapseAllLevels();
  const afterBulkCollapse = cat(tree, "functions").id;
  cat(tree, "functions").syncManualState(true);
  tree.collapseAllLevels();
  assert.notEqual(cat(tree, "functions").id, afterBulkCollapse);
  assert.notEqual(cat(tree, "functions").id, beforeBulkChange);
  tree.setAllExpanded(true);
  const afterBulkExpand = cat(tree, "functions").id;
  cat(tree, "functions").syncManualState(false);
  tree.setAllExpanded(true);
  assert.notEqual(cat(tree, "functions").id, afterBulkExpand);
  tree.collapseAllLevels();
  assert.deepEqual(refresh("\nvoid loose() {}\nvoid addedLoose() {}"), []);
  assert.equal(cat(tree, "functions").collapsibleState, collapsed);
  refresh(initial, true, "other.can");
  assert.equal(cat(tree, "variables").collapsibleState, collapsed);
  assert.equal(cat(tree, "functions").collapsibleState, expanded);
  refresh("/// <混合分组>\nvoid grouped() {}\nvoid loose() {}", false);
  const mixedCategory = cat(tree, "functions");
  const mixedGroup = group(tree, "混合分组");
  mixedGroup.syncManualState(true);
  mixedCategory.syncManualState(false);
  tree.prepareReveal(leaf(tree, "loose"));
  assert.equal(
    mixedCategory.contextValue,
    "caplexplorer.categoryGroupsExpanded",
    "定位未分组节点后分类文件夹按钮状态仍应准确",
  );
  tree.dispose();

  const originalWindow = { ...vscode.window };
  const originalLanguages = { ...vscode.languages };
  const originalCommands = { ...vscode.commands };
  const originalGetConfiguration = vscode.workspace.getConfiguration;
  const events = Object.fromEntries(
    ["onDidChangeActiveTextEditor", "onDidChangeTextEditorSelection"].map(
      (name) => [name, new vscode.EventEmitter()],
    ),
  );
  const views = [];
  const commands = new Map();
  const executedCommands = [];
  const executedCommandCalls = [];
  const statusMessages = [];
  let workspaceAutoRefreshOverride = undefined;
  let lastQuickPick = null;
  const register = (name, handler) => {
    commands.set(name, handler);
    return new vscode.Disposable();
  };
  const diagnosticsChanged = new vscode.EventEmitter();
  const markerCalls = [];
  const doc = document(initial, "events.can");
  const editor = {
    document: doc,
    viewColumn: 1,
    selection: { active: new vscode.Position(0, 0) },
    reveals: [],
    setDecorations(_type, ranges) {
      markerCalls.push(ranges);
    },
    revealRange(range) {
      this.reveals.push(range);
    },
  };
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const subscriptions = [];
  const oldSettings = new Map(settings);
  Object.assign(vscode.window, {
    ...Object.fromEntries(
      Object.entries(events).map(([name, emitter]) => [name, emitter.event]),
    ),
    activeTextEditor: editor,
    visibleTextEditors: [editor],
    async showTextDocument(document, options = {}) {
      const target =
        vscode.window.visibleTextEditors.find(
          (candidate) =>
            candidate.document === document &&
            candidate.viewColumn === options.viewColumn,
        ) ?? vscode.window.activeTextEditor;
      vscode.window.activeTextEditor = target;
      return target;
    },
    createTextEditorDecorationType: () => new vscode.Disposable(),
    registerFileDecorationProvider: () => new vscode.Disposable(),
    setStatusBarMessage(message, timeout) {
      statusMessages.push({ message, timeout });
      return new vscode.Disposable();
    },
    showInformationMessage() {},
    createQuickPick() {
      const accept = new vscode.EventEmitter();
      const hide = new vscode.EventEmitter();
      const pick = {
        items: [],
        selectedItems: [],
        placeholder: "",
        matchOnDescription: false,
        onDidAccept: accept.event,
        onDidHide: hide.event,
        show() {},
        hide() {
          hide.fire();
        },
        dispose() {
          accept.dispose();
          hide.dispose();
        },
      };
      lastQuickPick = pick;
      return pick;
    },
    createTreeView(id, options) {
      const expand = new vscode.EventEmitter(),
        collapse = new vscode.EventEmitter(),
        visibility = new vscode.EventEmitter(),
        selection = new vscode.EventEmitter();
      const view = {
        id,
        provider: options.treeDataProvider,
        visible: true,
        selection: [],
        reveals: [],
        expand,
        collapse,
        visibility,
        selectionChanged: selection,
        onDidExpandElement: expand.event,
        onDidCollapseElement: collapse.event,
        onDidChangeVisibility: visibility.event,
        onDidChangeSelection: selection.event,
        async reveal(node, options = {}) {
          if (options.select !== false) this.selection = [node];
          this.reveals.push({ node, options });
        },
        dispose() {
          expand.dispose();
          collapse.dispose();
          visibility.dispose();
          selection.dispose();
        },
      };
      views.push(view);
      return view;
    },
  });
  Object.assign(vscode.languages, {
    registerDocumentSymbolProvider: () => new vscode.Disposable(),
    registerDefinitionProvider: () => new vscode.Disposable(),
    registerReferenceProvider: () => new vscode.Disposable(),
    onDidChangeDiagnostics: diagnosticsChanged.event,
  });
  vscode.workspace.getConfiguration = () => ({
    get(key, fallback) {
      if (key === "autoRefresh" && workspaceAutoRefreshOverride !== undefined)
        return workspaceAutoRefreshOverride;
      return settings.has(key) ? settings.get(key) : fallback;
    },
    inspect(key) {
      if (key !== "autoRefresh") return {};
      return {
        defaultValue: true,
        globalValue: settings.has("autoRefresh")
          ? settings.get("autoRefresh")
          : undefined,
        workspaceValue: workspaceAutoRefreshOverride,
      };
    },
    async update(key, value) {
      settings.set(key, value);
    },
  });
  Object.assign(vscode.commands, {
    registerCommand: register,
    registerTextEditorCommand: register,
    async executeCommand(name, ...args) {
      executedCommands.push(name);
      executedCommandCalls.push({ name, args });
      return commands.get(name)?.(...args);
    },
  });
  const edit = (source, cursorName) => {
    const next = document(source, "events.can");
    next.version = doc.version + 1;
    Object.assign(doc, next);
    const line = source
      .split("\n")
      .findIndex((text) => text.includes(cursorName));
    editor.selection.active = new vscode.Position(line, 5);
    workspaceEvents.onDidChangeTextDocument.fire({
      document: doc,
      contentChanges: [{ text: source, range: new vscode.Range(0, 0, 0, 0) }],
    });
    events.onDidChangeTextEditorSelection.fire({ textEditor: editor });
  };

  try {
    settings.set("refreshDebounceMs", 250);
    settings.set("autoRefresh", true);
    settings.set("syncTreeWithCursor", true);
    require("../out/extension").activate({
      subscriptions,
      asAbsolutePath: (value) => value,
      globalStorageUri: vscode.Uri.file("mock-storage"),
    });
    await pause(350);
    assert.equal(views.length, 2, "只应注册函数树和查找结果两个视图");
    const [main] = views;
    const liveTree = main.provider;

    const groupA = group(liveTree, "A");
    main.expand.fire({ element: groupA });
    await pause(20);
    assert.equal(groupA.collapsibleState, expanded);
    main.collapse.fire({ element: groupA });
    await pause(20);
    assert.equal(groupA.collapsibleState, collapsed);
    main.expand.fire({ element: groupA });
    await pause(20);
    assert.equal(groupA.collapsibleState, expanded);
    const selectedFirst = leaf(liveTree, "first");
    main.selection = [selectedFirst];
    main.selectionChanged.fire({ selection: [selectedFirst] });
    await pause(20);

    const splitEditor = {
      document: doc,
      viewColumn: 2,
      selection: { active: new vscode.Position(0, 0) },
      reveals: [],
      setDecorations(_type, ranges) {
        markerCalls.push(ranges);
      },
      revealRange(range) {
        this.reveals.push(range);
      },
    };
    vscode.window.visibleTextEditors = [editor, splitEditor];
    vscode.window.activeTextEditor = splitEditor;
    await commands.get("caplexplorer.goto")(leaf(liveTree, "first"));
    assert.equal(
      splitEditor.reveals.length,
      1,
      "function-tree goto must use the active split for the same document",
    );
    assert.equal(
      editor.reveals.length,
      0,
      "function-tree goto must not use the first visible same-document split",
    );
    assert.equal(
      splitEditor.selection.active.line,
      leaf(liveTree, "first").range.start.line,
    );
    vscode.window.visibleTextEditors = [editor];
    vscode.window.activeTextEditor = editor;

    const otherEditor = {
      document: document("/// <Other>\nvoid other() {}", "other-events.can"),
      selection: { active: new vscode.Position(1, 5) },
      setDecorations(_type, ranges) {
        markerCalls.push(ranges);
      },
    };
    vscode.window.activeTextEditor = otherEditor;
    events.onDidChangeActiveTextEditor.fire(otherEditor);
    await pause(40);
    const otherGroup = group(liveTree, "Other");
    assert.equal(otherGroup.collapsibleState, collapsed);
    main.expand.fire({ element: otherGroup });
    await pause(20);
    const revealsBeforeReturningToFirstDocument =
      main.reveals.length;
    vscode.window.activeTextEditor = editor;
    events.onDidChangeActiveTextEditor.fire(editor);
    await pause(330);
    assert.equal(
      group(liveTree, "A").collapsibleState,
      expanded,
      "返回原 CAPL 文件必须恢复其文件夹展开状态",
    );
    assert.equal(
      group(liveTree, "Other"),
      undefined,
      "返回原 CAPL 文件不能残留其他文件节点",
    );
    assert.ok(
      main.reveals.length >
        revealsBeforeReturningToFirstDocument,
      "返回文档应恢复之前选中的函数位置",
    );
    assert.equal(main.selection[0], leaf(liveTree, "first"));

    const originalGetSnapshot = CaplDocumentModelService.prototype.getSnapshot;
    let prepareStarted = false;
    let releasePrepare;
    CaplDocumentModelService.prototype.getSnapshot = async function (
      document,
      token,
    ) {
      prepareStarted = true;
      await new Promise((resolve) => {
        releasePrepare = resolve;
      });
      assert.equal(
        token.isCancellationRequested,
        false,
        "行号显示配置不应取消进行中的符号刷新",
      );
      return originalGetSnapshot.call(this, document, token);
    };
    try {
      const pendingRefresh = commands.get("caplexplorer.refresh")();
      while (!prepareStarted)
        await new Promise((resolve) => setImmediate(resolve));
      settings.set("showLineNumber", true);
      workspaceEvents.onDidChangeConfiguration.fire({
        affectsConfiguration: (key) =>
          ["caplexplorer", "caplexplorer.showLineNumber"].includes(key),
      });
      releasePrepare();
      await pendingRefresh;
      await pause(350);
    } finally {
      CaplDocumentModelService.prototype.getSnapshot = originalGetSnapshot;
    }

    const caplLeafBeforeNonCaplCommand = leaf(liveTree, "first");
    vscode.window.activeTextEditor = {
      document: document("not CAPL", "events.txt"),
      selection: { active: new vscode.Position(0, 0) },
    };
    await commands.get("caplexplorer.refresh")();
    await commands.get("caplexplorer.markAll")();
    assert.equal(
      leaf(liveTree, "first"),
      caplLeafBeforeNonCaplCommand,
      "非 CAPL 文档上的强制刷新命令不能重建函数树",
    );
    vscode.window.activeTextEditor = editor;

    const diagnosticLeaf = leaf(liveTree, "first");
    const savedDiagnostics = vscode.languages.getDiagnostics;
    vscode.languages.getDiagnostics = () => [
      {
        range: diagnosticLeaf.symbol.selectionRange,
        severity: vscode.DiagnosticSeverity.Error,
      },
    ];
    let diagnosticTreeRefreshes = 0;
    const diagnosticTreeRefreshSubscription = liveTree.onDidChangeTreeData(
      () => diagnosticTreeRefreshes++,
    );
    settings.set("showDiagnostics", false);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showDiagnostics"].includes(key),
    });
    assert.equal(diagnosticLeaf.problemCount, 0);
    assert.equal(
      diagnosticTreeRefreshes,
      0,
      "diagnostics-only configuration must not refresh the whole tree",
    );
    settings.set("showDiagnostics", true);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showDiagnostics"].includes(key),
    });
    assert.equal(
      diagnosticLeaf.problemCount,
      1,
      "combined settings must not skip diagnostics",
    );
    assert.equal(
      diagnosticTreeRefreshes,
      0,
      "enabling diagnostics must not refresh the whole tree",
    );
    assert.equal(
      leaf(liveTree, "first"),
      diagnosticLeaf,
      "configuration updates must preserve node instances",
    );
    diagnosticTreeRefreshSubscription.dispose();
    vscode.languages.getDiagnostics = savedDiagnostics;

    const configLeaf = leaf(liveTree, "first");
    let displayConfigTreeRefreshes = 0;
    const displayConfigSubscription = liveTree.onDidChangeTreeData(
      () => displayConfigTreeRefreshes++,
    );
    settings.set("showSymbolMarkers", false);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showSymbolMarkers"].includes(key),
    });
    assert.equal(
      leaf(liveTree, "first"),
      configLeaf,
      "关闭符号位置标记不能重建函数树",
    );
    assert.equal(displayConfigTreeRefreshes, 0);
    assert.deepEqual(
      markerCalls.at(-1),
      [],
      "关闭符号位置标记应只清除编辑器装饰",
    );
    settings.set("showSymbolMarkers", true);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showSymbolMarkers"].includes(key),
    });
    await pause(20);
    assert.equal(
      leaf(liveTree, "first"),
      configLeaf,
      "开启符号位置标记不能重建函数树",
    );
    assert.equal(displayConfigTreeRefreshes, 0);
    assert.ok(
      markerCalls.at(-1).length > 0,
      "开启符号位置标记应复用解析结果恢复编辑器装饰",
    );
    settings.set("autoRefresh", false);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.autoRefresh"].includes(key),
    });
    assert.equal(
      leaf(liveTree, "first"),
      configLeaf,
      "关闭自动刷新不能清空函数树",
    );
    settings.set("autoRefresh", true);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.autoRefresh"].includes(key),
    });
    await pause(20);
    assert.equal(
      leaf(liveTree, "first"),
      configLeaf,
      "重新开启自动刷新应保留节点身份",
    );
    displayConfigSubscription.dispose();
    main.collapse.fire({ element: cat(liveTree, "functions") });
    const settingsLeaf = leaf(liveTree, "first");
    executedCommandCalls.length = 0;
    await commands.get("caplexplorer.settings")();
    const openSettingsCall = executedCommandCalls.find(
      (call) => call.name === "workbench.action.openSettings",
    );
    assert.deepEqual(openSettingsCall, {
      name: "workbench.action.openSettings",
      args: ["@ext:shawn-martin.caplexplorer"],
    });
    events.onDidChangeActiveTextEditor.fire(undefined);
    assert.equal(
      leaf(liveTree, "first"),
      settingsLeaf,
      "opening extension settings must preserve tree nodes",
    );
    assert.equal(
      cat(liveTree, "functions").collapsibleState,
      collapsed,
      "opening extension settings must preserve expansion",
    );
    vscode.window.activeTextEditor = undefined;
    edit(
      initial.replace(
        "void first() {}",
        "void first() {\n int settingsOnly;\n}",
      ),
      "first",
    );
    vscode.window.activeTextEditor = editor;
    events.onDidChangeActiveTextEditor.fire(editor);
    await pause(20);
    assert.equal(
      leaf(liveTree, "first").id,
      settingsLeaf.id,
      "设置页期间编辑后仍应保留符号身份",
    );
    assert.equal(
      cat(liveTree, "functions").collapsibleState,
      collapsed,
      "returning from extension settings must preserve expansion",
    );
    const editedSettingsLeaf = leaf(liveTree, "first");
    await pause(350);
    let lineNumberTreeRefreshes = 0;
    const lineNumberRefreshSubscription = liveTree.onDidChangeTreeData(
      () => lineNumberTreeRefreshes++,
    );
    settings.set("showLineNumber", false);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showLineNumber"].includes(key),
    });
    assert.doesNotMatch(
      leaf(liveTree, "first").description,
      /L\d+$/,
      "line number setting must update node text",
    );
    assert.equal(
      lineNumberTreeRefreshes,
      liveTree.collectAllLeaves().length,
      "line number setting must update existing nodes individually",
    );
    assert.equal(
      cat(liveTree, "functions").collapsibleState,
      collapsed,
      "line number setting must preserve expansion",
    );
    settings.set("showLineNumber", true);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.showLineNumber"].includes(key),
    });
    assert.match(
      leaf(liveTree, "first").description,
      /L\d+$/,
      "line number setting must restore node text",
    );
    assert.equal(
      lineNumberTreeRefreshes,
      liveTree.collectAllLeaves().length * 2,
      "restoring line numbers must update existing nodes individually",
    );
    assert.equal(
      leaf(liveTree, "first"),
      editedSettingsLeaf,
      "line number setting must preserve node instances",
    );
    lineNumberRefreshSubscription.dispose();
    main.expand.fire({ element: cat(liveTree, "variables") });
    await pause(20);
    assert.equal(cat(liveTree, "functions").collapsibleState, collapsed);
    main.reveals.length = 0;
    const liveAdded = initial.replace(
      "void second() {}",
      "void second() {}\n/// <B>\nvoid inserted() {}",
    );
    edit(liveAdded, "inserted");
    await pause(190);
    assert.equal(
      main.reveals.length,
      0,
      "do not reveal stale line ranges before parsing",
    );
    await pause(400);
    assert.equal(main.reveals.at(-1).node.symbol.name, "inserted");
    assert.deepEqual(main.reveals.at(-1).options, {
      select: true,
      focus: false,
      expand: false,
    });
    assert.equal(cat(liveTree, "variables").collapsibleState, expanded);
    assert.equal(group(liveTree, "A").collapsibleState, collapsed);
    assert.equal(group(liveTree, "B").collapsibleState, expanded);
    assert.equal(group(liveTree, "C").collapsibleState, collapsed);
    assert.ok(markerCalls.at(-1).some((range) => range.start.line === 6));
    assert.equal(liveTree.findLeafAtLine(6).symbol.name, "inserted");
    assert.match(leaf(liveTree, "inserted").description, /L7$/);

    settings.set("syncTreeWithCursor", false);
    const revealCount = main.reveals.length;
    const saved = liveAdded + "\n/// <D>\nvoid savedNew() {}";
    edit(saved, "savedNew");
    workspaceEvents.onDidSaveTextDocument.fire(doc);
    await pause(350);
    assert.equal(main.reveals.length, revealCount);
    assert.equal(group(liveTree, "D").collapsibleState, expanded);
    assert.equal(group(liveTree, "C").collapsibleState, collapsed);
    diagnosticsChanged.fire({ uris: [doc.uri] });
    assert.equal(group(liveTree, "D").collapsibleState, expanded);

    main.visible = false;
    settings.set("syncTreeWithCursor", true);
    edit(saved + "\n/// <E>\nvoid hiddenNew() {}", "hiddenNew");
    await pause(300);
    assert.equal(leaf(liveTree, "hiddenNew"), undefined);
    main.visible = true;
    main.visibility.fire({ visible: true });
    await pause(350);
    assert.equal(main.reveals.at(-1).node.symbol.name, "hiddenNew");
    assert.equal(group(liveTree, "C").collapsibleState, collapsed);
    assert.equal(group(liveTree, "D").collapsibleState, expanded);

    await commands.get("caplexplorer.refresh")();
    await pause(350);
    assert.equal(cat(liveTree, "variables").collapsibleState, collapsed);
    assert.equal(
      group(liveTree, "E").collapsibleState,
      expanded,
      "manual refresh must restore the cursor所在文件夹",
    );
    assert.ok(
      cat(liveTree, "functions")
        .children.filter(
          (node) => node instanceof GroupNode && node.groupName !== "E",
        )
        .every((node) => node.collapsibleState === collapsed),
    );
    assert.equal(
      main.reveals.length,
      revealCount + 2,
      "manual refresh must reveal the current cursor path",
    );

    settings.set("refreshDebounceMs", 250);
    settings.set("autoRefresh", true);
    const queuedSource = saved + "\n/// <Queued>\nvoid queuedAfterDisable() {}";
    edit(queuedSource, "queuedAfterDisable");
    settings.set("autoRefresh", false);
    workspaceEvents.onDidChangeConfiguration.fire({
      affectsConfiguration: (key) =>
        ["caplexplorer", "caplexplorer.autoRefresh"].includes(key),
    });
    await pause(350);
    assert.equal(
      leaf(liveTree, "queuedAfterDisable"),
      undefined,
      "关闭自动刷新必须取消已排队的编辑刷新",
    );

    main.visible = false;
    const peerEditor = {
      document: document("/// <Peer>\nvoid peerOnly() {}", "peer-events.can"),
      selection: { active: new vscode.Position(1, 5) },
      setDecorations(_type, ranges) {
        markerCalls.push(ranges);
      },
    };
    vscode.window.activeTextEditor = peerEditor;
    events.onDidChangeActiveTextEditor.fire(peerEditor);
    await pause(30);
    main.visible = true;
    main.visibility.fire({ visible: true });
    await pause(80);
    assert.equal(
      leaf(liveTree, "peerOnly")?.symbol.name,
      "peerOnly",
      "显示视图必须绑定隐藏期间切换到的文件",
    );
    assert.equal(leaf(liveTree, "queuedAfterDisable"), undefined);

    settings.set("syncTreeWithCursor", true);
    main.visible = true;
    const navigationEditor = {
      document: document(
        "void start() {}\nvoid destination() {}",
        "navigation-events.can",
      ),
      selection: { active: new vscode.Position(1, 5) },
      setDecorations() {},
      revealRange() {},
    };
    const getSnapshotBeforeNavigation =
      CaplDocumentModelService.prototype.getSnapshot;
    CaplDocumentModelService.prototype.getSnapshot = async function (
      doc,
      token,
    ) {
      if (doc === navigationEditor.document) await pause(220);
      return getSnapshotBeforeNavigation.call(this, doc, token);
    };
    try {
      vscode.window.activeTextEditor = navigationEditor;
      events.onDidChangeActiveTextEditor.fire(navigationEditor);
      events.onDidChangeTextEditorSelection.fire({
        textEditor: navigationEditor,
        kind: vscode.TextEditorSelectionChangeKind.Command,
      });
      await pause(650);
      assert.equal(
        main.selection[0],
        leaf(liveTree, "destination"),
        "解析完成后必须补回跨文件光标同步",
      );
      assert.equal(
        main.reveals.at(-1).options.focus,
        false,
        "命令跳转不能抢占编辑器焦点",
      );
    } finally {
      CaplDocumentModelService.prototype.getSnapshot =
        getSnapshotBeforeNavigation;
    }

    vscode.window.activeTextEditor = peerEditor;
    events.onDidChangeActiveTextEditor.fire(peerEditor);
    await pause(30);
    vscode.window.activeTextEditor = navigationEditor;
    events.onDidChangeActiveTextEditor.fire(navigationEditor);
    await pause(30);
    navigationEditor.selection.active = new vscode.Position(0, 5);
    events.onDidChangeTextEditorSelection.fire({
      textEditor: navigationEditor,
      kind: vscode.TextEditorSelectionChangeKind.Command,
    });
    await pause(400);
    assert.equal(main.selection[0], leaf(liveTree, "start"));

    const previousOpen = vscode.workspace.openTextDocument;
    vscode.workspace.openTextDocument = async () => navigationEditor.document;
    try {
      assert.equal(
        await commands.get("caplexplorer.openReference")(
          new vscode.Location(
            navigationEditor.document.uri,
            new vscode.Range(1, 5, 1, 16),
          ),
        ),
        true,
      );
      assert.equal(main.selection[0], leaf(liveTree, "destination"));
    } finally {
      vscode.workspace.openTextDocument = previousOpen;
    }

    const countEditor = {
      document: document(
        `includes {
  #include "base.cin"
  // #include "disabled.cin"
}
variables {
  int val;
  enum Mode { kIdle, kRun };
}
void activeFn() {}
// void commentedFn() {}`,
        "count-and-search.can",
      ),
      selection: { active: new vscode.Position(8, 2) },
      setDecorations() {},
      revealRange() {},
    };
    vscode.window.activeTextEditor = countEditor;
    executedCommands.length = 0;
    await commands.get("caplexplorer.refresh")();
    assert.equal(
      liveTree.collectAllLeaves().length,
      6,
      "应包含 2 个 include + 1 个变量 + 1 个 enum + 2 个函数",
    );
    assert.equal(
      statusMessages.at(-1).message,
      "Symbol tree: 6 nodes",
      "状态栏节点数必须与树叶子数一致",
    );
    assert.equal(
      executedCommands.includes("workbench.action.focusActiveEditorGroup"),
      false,
      "focusTree === false（如手动/后台刷新）时不应调用 focusActiveEditorGroup 抢占面板焦点",
    );

    executedCommands.length = 0;
    countEditor.selection.active = new vscode.Position(5, 2);
    events.onDidChangeTextEditorSelection.fire({ textEditor: countEditor });
    await pause(200);
    assert.equal(
      executedCommands.includes("workbench.action.focusActiveEditorGroup"),
      true,
      "focusTree === true 时应调用 focusActiveEditorGroup 恢复编辑器焦点",
    );

    lastQuickPick = null;
    await commands.get("caplexplorer.search")();
    assert.ok(lastQuickPick, "search 命令应创建 QuickPick");
    const commentedFnPick = lastQuickPick.items.find(
      (item) => item.label === "commentedFn",
    );
    const activeFnPick = lastQuickPick.items.find(
      (item) => item.label === "activeFn",
    );
    const commentedIncPick = lastQuickPick.items.find(
      (item) => item.label === "disabled",
    );
    assert.match(commentedFnPick.description, /commented/);
    assert.doesNotMatch(activeFnPick.description, /commented/);
    assert.match(commentedIncPick.description, /commented/);

    settings.set("autoRefresh", true);
    workspaceAutoRefreshOverride = undefined;
    await commands.get("caplexplorer.toggleAuto")();
    assert.equal(settings.get("autoRefresh"), false);
    assert.equal(statusMessages.at(-1).message, "Symbol tree: auto refresh disabled.");
    settings.set("autoRefresh", true);
    workspaceAutoRefreshOverride = true;
    await commands.get("caplexplorer.toggleAuto")();
    assert.equal(settings.get("autoRefresh"), false);
    assert.equal(
      statusMessages.at(-1).message,
      "Global auto refresh disabled (overridden by workspace settings).",
    );
    await commands.get("caplexplorer.toggleAuto")();
    assert.equal(settings.get("autoRefresh"), true);
    assert.equal(
      statusMessages.at(-1).message,
      "Global auto refresh enabled (overridden by workspace settings).",
    );
    workspaceAutoRefreshOverride = undefined;

    const realDateNow = Date.now;
    let fakeNow = realDateNow();
    Date.now = () => fakeNow;
    try {
      await commands.get("caplexplorer.settings")();
      fakeNow += 500;
      const nonCaplEditor = {
        document: document("plain notes", "notes.txt"),
        selection: { active: new vscode.Position(0, 0) },
      };
      vscode.window.activeTextEditor = nonCaplEditor;
      events.onDidChangeActiveTextEditor.fire(nonCaplEditor);
      assert.equal(
        liveTree.collectAllLeaves().length,
        0,
        "打开设置后 3 秒内直接切到普通非 CAPL 文本文件必须清空函数树",
      );

      vscode.window.activeTextEditor = countEditor;
      await commands.get("caplexplorer.refresh")();
      assert.ok(liveTree.collectAllLeaves().length > 0);
      await commands.get("caplexplorer.settings")();
      fakeNow += 3500;
      vscode.window.activeTextEditor = undefined;
      events.onDidChangeActiveTextEditor.fire(undefined);
      assert.equal(
        liveTree.collectAllLeaves().length,
        0,
        "设置保留窗口超时后切换到非文本面板必须清空函数树",
      );
    } finally {
      Date.now = realDateNow;
    }

    // Regression #1: same-line multiple symbols must produce unique TreeItem ids
    const sameLineTree = new FunctionTreeProvider();
    const sameLineDoc = document(
      "variables {\n  int a, b;\n  int x = 1; int y = 2;\n}\nvoid helper() {}",
      "same-line-symbols.can",
    );
    sameLineTree.update(sameLineDoc, parser.provideDocumentSymbols(sameLineDoc));
    const sameLineLeaves = sameLineTree.collectAllLeaves();
    const sameLineVarLeaves = sameLineLeaves.filter(
      (item) => item.category === "variables",
    );
    assert.equal(sameLineVarLeaves.length, 4);
    assert.equal(
      new Set(sameLineVarLeaves.map((item) => item.id)).size,
      4,
      "同行多变量必须生成互不冲突的 TreeItem.id",
    );
    for (const item of sameLineVarLeaves) {
      assert.equal(sameLineTree.findNodeById(item.id), item);
      assert.equal(sameLineTree.findEquivalentNode(item), item);
    }
    sameLineTree.dispose();

    // Regression #2: switching back to cached doc preserves diagnostics on ::update::N leaves
    const diagTree = new FunctionTreeProvider();
    const docABase = document("void keep() {}", "diag-cache-a.can");
    const docAUpdated = document(
      "void keep() {}\nvoid addedErr() {\n  bad();\n}",
      "diag-cache-a.can",
    );
    const docB = document("void other() {}", "diag-cache-b.can");
    const prevDiagFn = vscode.languages.getDiagnostics;
    let activeDiags = [];
    vscode.languages.getDiagnostics = (uri) =>
      uri?.fsPath === docAUpdated.uri.fsPath ? activeDiags : [];
    try {
      settings.set("showDiagnostics", true);
      diagTree.update(docABase, parser.provideDocumentSymbols(docABase), false);
      activeDiags = [
        {
          range: new vscode.Range(2, 2, 2, 7),
          severity: vscode.DiagnosticSeverity.Error,
        },
      ];
      diagTree.update(
        docAUpdated,
        parser.provideDocumentSymbols(docAUpdated),
        true,
      );
      const addedBeforeSwitch = diagTree
        .collectAllLeaves()
        .find((item) => item.symbol.name === "addedErr");
      assert.ok(addedBeforeSwitch);
      assert.match(addedBeforeSwitch.id, /::update::\d+$/);
      const decBefore = diagTree.provideFileDecoration(
        addedBeforeSwitch.resourceUri,
      );
      assert.ok(decBefore && decBefore.badge === "1");

      diagTree.rememberCurrentState();
      diagTree.update(docB, parser.provideDocumentSymbols(docB), true);
      diagTree.update(
        docAUpdated,
        parser.provideDocumentSymbols(docAUpdated),
        true,
      );
      const addedAfterSwitch = diagTree
        .collectAllLeaves()
        .find((item) => item.symbol.name === "addedErr");
      assert.ok(addedAfterSwitch);
      assert.equal(addedAfterSwitch.id, addedBeforeSwitch.id);
      const decAfter = diagTree.provideFileDecoration(
        addedAfterSwitch.resourceUri,
      );
      assert.ok(
        decAfter && decAfter.badge === "1" && decAfter.color,
        "切回缓存文档后带 ::update::N 的叶子节点必须保留诊断徽标与颜色",
      );
    } finally {
      vscode.languages.getDiagnostics = prevDiagFn;
      diagTree.dispose();
    }

    // Regression: switching back to a cached doc modified in the background at the same column
    const bgTree = new FunctionTreeProvider();
    const bgDocABefore = document(
      "variables {\n  int oldSymbol;\n}",
      "bg-edit-a.can",
    );
    const bgDocAAfter = document(
      "variables {\n  int newSymbol;\n  int oldSymbol;\n}",
      "bg-edit-a.can",
    );
    const bgDocB = document("void peer() {}", "bg-edit-b.can");
    const prevBgDiagFn = vscode.languages.getDiagnostics;
    let bgDiags = [];
    vscode.languages.getDiagnostics = (uri) =>
      uri?.fsPath === bgDocAAfter.uri.fsPath ? bgDiags : [];
    try {
      settings.set("showDiagnostics", true);
      bgTree.update(
        bgDocABefore,
        parser.provideDocumentSymbols(bgDocABefore),
        false,
      );
      const oldInitialId = bgTree
        .collectAllLeaves()
        .find((item) => item.symbol.name === "int oldSymbol").id;
      bgTree.rememberCurrentState();
      bgTree.update(bgDocB, parser.provideDocumentSymbols(bgDocB), true);

      bgDiags = [
        {
          range: new vscode.Range(1, 6, 1, 15),
          severity: vscode.DiagnosticSeverity.Error,
        },
        {
          range: new vscode.Range(2, 6, 2, 15),
          severity: vscode.DiagnosticSeverity.Warning,
        },
      ];
      bgTree.update(
        bgDocAAfter,
        parser.provideDocumentSymbols(bgDocAAfter),
        true,
      );
      const leaves = bgTree.collectAllLeaves();
      assert.equal(leaves.length, 2);
      assert.equal(
        new Set(leaves.map((item) => item.id)).size,
        2,
        "后台插入同列声明后切回缓存文档，所有叶子 ID 必须唯一",
      );
      const newLeaf = leaves.find(
        (item) => item.symbol.name === "int newSymbol",
      );
      const oldLeaf = leaves.find(
        (item) => item.symbol.name === "int oldSymbol",
      );
      assert.equal(oldLeaf.id, oldInitialId);
      assert.notEqual(newLeaf.id, oldLeaf.id);
      assert.notEqual(
        newLeaf.resourceUri.toString(),
        oldLeaf.resourceUri.toString(),
      );
      const newDec = bgTree.provideFileDecoration(newLeaf.resourceUri);
      const oldDec = bgTree.provideFileDecoration(oldLeaf.resourceUri);
      assert.equal(newDec?.badge, "1");
      assert.equal(newDec?.tooltip, "Errors: 1");
      assert.equal(oldDec?.badge, "1");
      assert.equal(oldDec?.tooltip, "Warnings: 1");
    } finally {
      vscode.languages.getDiagnostics = prevBgDiagFn;
      bgTree.dispose();
    }
  } finally {
    for (const disposable of subscriptions.reverse()) disposable.dispose();
    for (const emitter of Object.values(events)) emitter.dispose();
    diagnosticsChanged.dispose();
    for (const object of [vscode.window, vscode.languages, vscode.commands]) {
      for (const key of Object.keys(object)) delete object[key];
    }
    Object.assign(vscode.window, originalWindow);
    Object.assign(vscode.languages, originalLanguages);
    Object.assign(vscode.commands, originalCommands);
    vscode.workspace.getConfiguration = originalGetConfiguration;
    settings.clear();
    for (const [key, value] of oldSettings) settings.set(key, value);
  }
  console.log("Function tree refresh regression tests passed.");
};
