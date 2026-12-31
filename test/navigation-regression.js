const assert = require("node:assert/strict");
const path = require("node:path");
const {
  CaplNavigationProvider,
  initializeCaplNavigationCache,
  resolveCaplInclude,
} = require("../out/caplNavigation");
const { caplDocumentModelService } = require("../out/caplDocumentService");

module.exports = async function ({
  vscode,
  document,
  mockFiles,
  settings,
  watchers,
  workspaceEvents,
}) {
  const {
    Position,
    Range,
    Location,
    Disposable,
    EventEmitter,
    CancellationTokenSource,
  } = vscode;
  const context = () => ({
    subscriptions: [],
    globalStorageUri: vscode.Uri.file("audit-storage"),
    asAbsolutePath: (value) => path.resolve(value),
  });
  const dispose = (ctx) => ctx.subscriptions.forEach((item) => item.dispose());
  const token = { isCancellationRequested: false };
  const root = path.resolve("audit-project");
  const file = (name) => path.join(root, name);
  const add = (name, text) => {
    const uri = vscode.Uri.file(file(name));
    mockFiles.set(uri.fsPath, text);
    return uri;
  };
  const change = (
    doc,
    text,
    changes = [{ range: new Range(0, 0, 0, 0), text }],
  ) => {
    const version = doc.version + 1;
    Object.assign(doc, document(text, doc.uri.fsPath), { version });
    workspaceEvents.onDidChangeTextDocument.fire({
      document: doc,
      contentChanges: changes,
    });
  };
  const waitFor = async (condition, message, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(condition(), message);
  };
  const fileEvent = (kind, uri) => {
    for (const watcher of [...watchers]) {
      if (watcher.disposed) continue;
      const pattern = watcher.pattern;
      const matches =
        typeof pattern === "string"
          ? !!vscode.workspace.getWorkspaceFolder(uri)
          : pattern.pattern === "*"
            ? path.dirname(uri.fsPath) === pattern.baseUri.fsPath
            : uri.fsPath.startsWith(pattern.baseUri.fsPath + path.sep);
      if (matches) watcher[kind].fire(uri);
    }
  };
  const cacheContext = context();
  initializeCaplNavigationCache(cacheContext);
  try {
    const nav = new CaplNavigationProvider();
    const mainUri = add(
      "03_TestModule/Main.can",
      "void AuditTarget() {}\nvoid Main() {\n AuditTarget();\n}\nvoid Later() {\n AuditAdded();\n}",
    );
    const idleUri = add("04_Lib/Idle.can", "void Idle() {\n int x;\n}");
    const retryDefinitionText = [
      "void RetryTarget() {}",
      ...Array.from({ length: 2047 }, () => "int retryValue;"),
    ].join("\n");
    const retryDefinitionUri = add(
      "04_Lib/RetryDefinition.can",
      retryDefinitionText,
    );
    const retryCallerUri = add(
      "03_TestModule/RetryCaller.can",
      "void RetryCaller() {\n RetryTarget();\n}",
    );
    const main = await vscode.workspace.openTextDocument(mainUri);
    const position = new Position(0, 6);
    const initial = await nav.findAllReferences(main, position, token);
    assert.equal(initial.matches.length, 2);
    assert.equal(
      await nav.findAllReferences(main, position, token),
      initial,
      "重复查询复用完整结果",
    );

    // Regression #7: comments with ) { in callable signature must not break parameter/local parsing
    const commentSigUri = add(
      "03_TestModule/CommentSig.can",
      "void commentSig(int a /* ) { */) {\n  int localVar = a;\n  localVar++;\n}",
    );
    const commentSigDoc = await vscode.workspace.openTextDocument(commentSigUri);
    const paramDef = await nav.findDefinition(
      commentSigDoc,
      new Position(1, 17),
      token,
    );
    assert.ok(paramDef, "签名注释含 ) { 时参数定义必须可解析");
    assert.equal(paramDef.range.start.line, 0);
    assert.equal(paramDef.range.start.character, 20);
    const localDef = await nav.findDefinition(
      commentSigDoc,
      new Position(2, 4),
      token,
    );
    assert.ok(localDef, "签名注释含 ) { 时局部变量定义必须可解析");
    assert.equal(localDef.range.start.line, 1);
    assert.equal(localDef.range.start.character, 6);

    // Regression #8: resolveCaplInclude normalizes backslash separators on non-Windows
    const backslashIncludeUri = add("03_TestModule/sub/common.cin", "void CommonFn() {}");
    const resolvedBackslash = await resolveCaplInclude(
      main,
      "sub\\common.cin",
      undefined,
      token,
    );
    assert.ok(
      resolvedBackslash &&
        resolvedBackslash.fsPath === backslashIncludeUri.fsPath,
      "Windows 风格反斜杠 #include 路径应在所有平台解析成功",
    );

    const retryCaller = await vscode.workspace.openTextDocument(retryCallerUri);
    const retryPosition = new Position(1, 3);
    const retrySelectedDefinition = new Location(
      retryDefinitionUri,
      new Range(0, 5, 0, 16),
    );
    const retryDefinition =
      await vscode.workspace.openTextDocument(retryDefinitionUri);
    const originalGetSnapshot = caplDocumentModelService.getSnapshot;
    let injectedDependencyReload = false;
    caplDocumentModelService.getSnapshot = async function (
      candidate,
      candidateToken,
    ) {
      if (
        !injectedDependencyReload &&
        candidate.uri.fsPath === retryDefinitionUri.fsPath
      ) {
        injectedDependencyReload = true;
        const updated = retryDefinitionText.replace(
          /int retryValue;$/,
          "int retryValue2;",
        );
        mockFiles.set(retryDefinitionUri.fsPath, updated);
        change(retryDefinition, updated, [
          {
            range: new Range(
              0,
              0,
              retryDefinition.lineCount - 1,
              retryDefinition.lineAt(retryDefinition.lineCount - 1).text.length,
            ),
            rangeLength: retryDefinitionText.length,
            text: updated,
          },
        ]);
      }
      return originalGetSnapshot.call(this, candidate, candidateToken);
    };
    try {
      const retried = await nav.findAllReferences(
        retryCaller,
        retryPosition,
        token,
        retrySelectedDefinition,
      );
      assert.equal(
        injectedDependencyReload,
        true,
        "测试必须覆盖依赖文档的延迟整文件替换",
      );
      assert.equal(
        retried.matches.length,
        2,
        "依赖文档瞬时替换后应自动使用最新结果重试",
      );
    } finally {
      delete caplDocumentModelService.getSnapshot;
    }

    const idle = await vscode.workspace.openTextDocument(idleUri);
    change(idle, "void Idle() {\n int x;\n x=1;\n}");
    assert.equal(
      await nav.findAllReferences(main, position, token),
      initial,
      "无关普通修改保留引用缓存",
    );
    change(idle, "void Idle() {\n int x;\n x=1;\n AuditTarget();\n}", [
      {
        range: new Range(1, 0, 1, 0),
        text: " int x;\n x=1;\n AuditTarget();\n",
      },
    ]);
    const pasted = await nav.findAllReferences(main, position, token);
    assert.equal(pasted.matches.length, 3, "未保存的多行粘贴必须增加引用");
    assert.notEqual(pasted, initial);
    assert.equal(await nav.findAllReferences(main, position, token), pasted);
    workspaceEvents.onDidSaveTextDocument.fire(idle);
    assert.equal(
      await nav.findAllReferences(main, position, token),
      pasted,
      "无内容变化的保存不清除引用结果",
    );

    const multiUri = add("04_Lib/Multi.can", "void Multi() {\n int x;\n}");
    fileEvent("create", multiUri);
    const beforeMulti = await nav.findAllReferences(main, position, token);
    const multi = await vscode.workspace.openTextDocument(multiUri);
    change(multi, "void Multi() {\n int x;\n x=2;\n x=3;\n AuditTarget();\n}", [
      { range: new Range(1, 0, 1, 0), text: " int x;\n x=2;\n x=3;\n" },
      { range: new Range(2, 0, 2, 0), text: " AuditTarget();\n" },
    ]);
    assert.equal(
      (await nav.findAllReferences(main, position, token)).matches.length,
      beforeMulti.matches.length + 1,
      "多处编辑前后的行号偏移不得漏掉新引用",
    );

    const addedPosition = new Position(5, 3);
    assert.equal(
      await nav.findDefinition(main, addedPosition, token),
      undefined,
    );
    const addedUri = add("04_Lib/Added.cin", "void AuditAdded() {}");
    fileEvent("create", addedUri);
    assert.equal(
      (await nav.findDefinition(main, addedPosition, token)).uri.fsPath,
      addedUri.fsPath,
      "单文件模式下，外部新建文件使项目枚举和空定义索引失效",
    );
    mockFiles.delete(addedUri.fsPath);
    vscode.workspace.textDocuments = vscode.workspace.textDocuments.filter(
      (doc) => doc.uri.fsPath !== addedUri.fsPath,
    );
    fileEvent("remove", addedUri);
    assert.equal(
      await nav.findDefinition(main, addedPosition, token),
      undefined,
    );
    const renamedUri = add("04_Lib/Renamed.cin", "void AuditAdded() {}");
    fileEvent("create", renamedUri);
    assert.equal(
      (await nav.findDefinition(main, addedPosition, token)).uri.fsPath,
      renamedUri.fsPath,
    );

    const includeUri = add("shared.cin", "void SharedAudit() {}");
    const includeMainUri = add(
      "03_TestModule/Includes.can",
      'includes {\n #include "shared.cin"\n}\nvoid UseShared() {\n SharedAudit();\n}',
    );
    const includeMain = await vscode.workspace.openTextDocument(includeMainUri);
    assert.equal(
      (await resolveCaplInclude(includeMain, "shared.cin")).fsPath,
      includeUri.fsPath,
    );
    assert.equal(
      (await nav.findDefinition(includeMain, new Position(4, 3), token)).uri
        .fsPath,
      includeUri.fsPath,
      "树与 F12 都按父目录逐级查找 Include",
    );
    const closerUri = add("03_TestModule/shared.cin", "void SharedAudit() {}");
    fileEvent("create", closerUri);
    assert.equal(
      (await resolveCaplInclude(includeMain, "shared.cin")).fsPath,
      closerUri.fsPath,
      "同目录候选优先",
    );
    assert.equal(
      (await nav.findDefinition(includeMain, new Position(4, 3), token)).uri
        .fsPath,
      closerUri.fsPath,
    );
    const encrypted = add("locked.cinencr", "encrypted");
    assert.equal(
      (await resolveCaplInclude(includeMain, "locked.cinencr")).fsPath,
      encrypted.fsPath,
    );
    const otherInclude = add("notes.txt", "Include contents");
    assert.equal(
      (await resolveCaplInclude(includeMain, "notes.txt")).fsPath,
      otherInclude.fsPath,
      "保留树打开其他 Include 文件的能力",
    );

    const externalUri = vscode.Uri.file(
      path.resolve("audit-external/Exact.cin"),
    );
    const externalCallerUri = add(
      "03_TestModule/External.can",
      `includes {\n #include "${externalUri.fsPath.replace(/\\/g, "/")}"\n}\nvoid CallExternal() {\n AuditExternal();\n}`,
    );
    const externalCaller =
      await vscode.workspace.openTextDocument(externalCallerUri);
    assert.equal(
      await nav.findDefinition(externalCaller, new Position(4, 3), token),
      undefined,
    );
    mockFiles.set(externalUri.fsPath, "void AuditExternal() {}");
    fileEvent("create", externalUri);
    const externalDefinition = await nav.findDefinition(
      externalCaller,
      new Position(4, 3),
      token,
    );
    assert.equal(
      externalDefinition.uri.fsPath,
      externalUri.fsPath,
      "明确外部 Include 从不存在变为存在",
    );
    assert.equal(
      (
        await resolveCaplInclude(
          main,
          path.relative(path.dirname(main.uri.fsPath), externalUri.fsPath),
        )
      ).fsPath,
      externalUri.fsPath,
      "明确的相对外部 Include 不受项目根截断",
    );
    const externalRefs = await nav.findAllReferences(
      externalCaller,
      new Position(4, 3),
      token,
    );
    const unrelated = vscode.Uri.file(
      path.resolve("audit-external/Unrelated.cin"),
    );
    mockFiles.set(unrelated.fsPath, "void Other() {}");
    fileEvent("create", unrelated);
    assert.equal(
      await nav.findAllReferences(externalCaller, new Position(4, 3), token),
      externalRefs,
      "外部目录相邻文件事件不扩大检索或清空缓存",
    );
    mockFiles.set(externalUri.fsPath, "\nvoid AuditExternal() {}");
    vscode.workspace.textDocuments = vscode.workspace.textDocuments.filter(
      (doc) => doc.uri.fsPath !== externalUri.fsPath,
    );
    fileEvent("change", externalUri);
    assert.equal(
      (await nav.findDefinition(externalCaller, new Position(4, 3), token))
        .range.start.line,
      1,
    );

    for (let index = 0; index < 520; index++) {
      await resolveCaplInclude(
        main,
        path.resolve(`audit-external/eviction-${index}.cin`),
      );
    }
    assert.ok(
      watchers.filter((watcher) => !watcher.disposed).length <= 513,
      "额外监听器也有容量上限",
    );
    assert.equal(
      (await nav.findAllReferences(main, position, token)).matches.length,
      4,
      "监听器淘汰后仍能完整重建结果",
    );
    assert.equal(
      await nav.findAllReferences(main, position, {
        isCancellationRequested: true,
      }),
      undefined,
      "取消查询不能返回缓存结果",
    );

    const indexCache = cacheContext.subscriptions[0];
    for (let index = 0; index < 530; index++) {
      const indexed = document("void Indexed() {}", file(`index-${index}.can`));
      indexCache.set(indexed, "Indexed", []);
    }
    assert.ok(indexCache.files.size <= 512, "定义文件索引容量有界");
    assert.ok(
      indexCache.fingerprints.size <= 512,
      "仍存活的文档指纹也有容量上限",
    );
    const old = document("void Old() {}", file("reopened.can"));
    indexCache.set(old, "Old", [new Location(old.uri, new Range(0, 5, 0, 8))]);
    const reopened = document("void New() {}", old.uri.fsPath);
    assert.equal(
      indexCache.get(reopened, "Old"),
      undefined,
      "同路径重新打开且版本号相同也必须重新核对内容",
    );
    indexCache.set(reopened, "New", []);
    assert.equal(
      indexCache.get(reopened, "Old"),
      undefined,
      "更新内容指纹不能让旧名称索引重新生效",
    );
  } finally {
    dispose(cacheContext);
  }

  const commands = new Map(),
    views = new Map();
  const selections = new EventEmitter();
  const noopEvent = () => new Disposable();
  Object.assign(vscode, {
    OverviewRulerLane: { Left: 1 },
    ProgressLocation: { Notification: 1 },
    TextEditorRevealType: { InCenter: 1, InCenterIfOutsideViewport: 2 },
    Selection: class {
      constructor(start, end) {
        this.start = start;
        this.end = end;
        this.active = end;
      }
    },
  });
  vscode.workspace.asRelativePath = (value) => value.fsPath ?? value;
  const statusMessages = [];
  const progressMessages = [];
  Object.assign(vscode.window, {
    activeTextEditor: undefined,
    visibleTextEditors: [],
    createTextEditorDecorationType: () => new Disposable(),
    registerFileDecorationProvider: () => new Disposable(),
    onDidChangeActiveTextEditor: noopEvent,
    onDidChangeTextEditorSelection: selections.event,
    setStatusBarMessage(message, timeout) {
      statusMessages.push({ message, timeout });
      return new Disposable();
    },
    showInformationMessage() {},
    showErrorMessage() {},
    showTextDocument: async () => vscode.window.activeTextEditor,
    withProgress: async (_options, callback) => {
      const cancellation = new CancellationTokenSource();
      try {
        return await callback(
          {
            report(value) {
              progressMessages.push(value.message);
            },
          },
          cancellation.token,
        );
      } finally {
        cancellation.dispose();
      }
    },
    createTreeView(id, options) {
      const selectionChanged = new EventEmitter();
      const view = {
        provider: options.treeDataProvider,
        visible: true,
        selection: [],
        reveals: [],
        onDidExpandElement: noopEvent,
        onDidCollapseElement: noopEvent,
        onDidChangeVisibility: noopEvent,
        selectionChanged,
        onDidChangeSelection: selectionChanged.event,
        async reveal(leaf, options = {}) {
          this.selection = [leaf];
          this.reveals.push({ leaf, options });
        },
        dispose() {},
      };
      views.set(id, view);
      return view;
    },
  });
  Object.assign(vscode.languages, {
    registerDocumentSymbolProvider: () => new Disposable(),
    registerDefinitionProvider: () => new Disposable(),
    registerReferenceProvider: () => new Disposable(),
    onDidChangeDiagnostics: noopEvent,
  });
  const executedCommands = [];
  const register = (name, callback) => {
    commands.set(name, callback);
    return new Disposable(() => commands.delete(name));
  };
  Object.assign(vscode.commands, {
    registerCommand: register,
    registerTextEditorCommand: register,
    async executeCommand(name, ...args) {
      executedCommands.push(name);
      return commands.get(name)?.(...args);
    },
  });
  const hostContext = context();
  const prototype = CaplNavigationProvider.prototype;
  const originalDefinitions = prototype.findDefinitions,
    originalReferences = prototype.findAllReferences;
  try {
    require("../out/extension").activate(hostContext);
    settings.set("refreshDebounceMs", 1);
    settings.set("showSymbolMarkers", false);
    const editor = {
      document: document(
        "void Grow() {\n int x;\n}",
        file("03_TestModule/Grow.can"),
      ),
      selection: { active: new Position(1, 1) },
      setDecorations() {},
      revealRange() {},
    };
    vscode.window.activeTextEditor = editor;
    await commands.get("caplexplorer.markAll")();
    const tree = views.get("caplexplorer.outline").provider;
    assert.equal(views.has("caplexplorer.outline-explorer"), false);
    const oldLeaf = tree.findLeafAtLine(1);
    change(editor.document, "void Grow() {\n int x;\n x=1;\n x=2;\n}");
    await waitFor(
      () => tree.findLeafAtLine(3)?.symbol.name === "Grow",
      "等待函数体变长后的树刷新",
    );
    const newLeaf = tree.findLeafAtLine(3);
    assert.equal(newLeaf.symbol.name, "Grow", "函数体变长后更新定位范围");
    assert.notEqual(newLeaf, oldLeaf);
    editor.selection.active = new Position(3, 1);
    selections.fire({ textEditor: editor });
    await waitFor(
      () => views.get("caplexplorer.outline").selection[0] === newLeaf,
      "等待视图选择同步",
    );
    assert.deepEqual(views.get("caplexplorer.outline").selection, [newLeaf]);
    change(editor.document, "void Grow() {\n int x;\n}");
    await waitFor(
      () => tree.findLeafAtLine(3) === null,
      "等待函数体缩短后的树刷新",
    );
    assert.equal(tree.findLeafAtLine(3), null, "函数缩短后移除过期范围");

    change(editor.document, "/// <审查分组>\nvoid Grouped() {\n int x;\n}");
    await waitFor(
      () => tree.findLeafAtLine(2)?.symbol.name === "Grouped",
      "等待分组函数刷新",
    );
    await commands.get("caplexplorer.collapseAll")();
    const groupedLeaf = tree.findLeafAtLine(2);
    let group = tree.getParent(groupedLeaf);
    assert.equal(
      group.collapsibleState,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    assert.equal(group.iconPath.id, "folder");
    const collapsedGroupId = group.id;
    tree.prepareReveal(groupedLeaf);
    assert.equal(group.id, collapsedGroupId);
    assert.equal(
      group.collapsibleState,
      vscode.TreeItemCollapsibleState.Expanded,
    );
    assert.equal(group.iconPath.id, "folder-opened");
    const category = tree.getParent(group);
    assert.equal(category.contextValue, "caplexplorer.categoryGroupsExpanded");
    await commands.get("caplexplorer.toggleGroupsCollapsed")(category);
    group = tree.getParent(groupedLeaf);
    assert.equal(
      group.collapsibleState,
      vscode.TreeItemCollapsibleState.Collapsed,
    );
    assert.equal(group.iconPath.id, "folder");
    assert.equal(category.contextValue, "caplexplorer.categoryGroupsCollapsed");

    change(editor.document, "void First() {}\nvoid Second() {}");
    await waitFor(
      () => tree.findLeafAtLine(1)?.symbol.name === "Second",
      "等待主动跳转测试树刷新",
    );
    await new Promise((resolve) => setTimeout(resolve, 550));
    mockFiles.set(
      editor.document.uri.fsPath,
      "void First() {}\nvoid Second() {}",
    );
    const firstLeaf = tree.findLeafAtLine(0);
    const secondLeaf = tree.findLeafAtLine(1);
    const outlineView = views.get("caplexplorer.outline");
    outlineView.selection = [firstLeaf];
    outlineView.selectionChanged.fire({ selection: [firstLeaf] });
    assert.equal(
      tree.getSelectedLeaf(),
      firstLeaf,
      "手动选择必须立即更新共享诊断状态",
    );
    await commands.get("caplexplorer.openReference")(
      new Location(editor.document.uri, new Range(1, 5, 1, 11)),
    );
    selections.fire({ textEditor: editor });
    await waitFor(
      () => outlineView.selection[0] === secondLeaf,
      "主动代码跳转后必须清除旧函数树选中项",
    );
    assert.equal(
      outlineView.reveals.at(-1).options.focus,
      true,
      "代码跳转必须先切换树内部焦点以清除旧行底色",
    );

    editor.document = document(
      "void First() {}\nvoid Second() {}",
      file("03_TestModule/Snapshot.can"),
    );
    const startingPosition = new Position(0, 6);
    editor.selection.active = startingPosition;
    let actualPosition;
    prototype.findDefinitions = async (doc, position) => {
      assert.equal(position, startingPosition);
      editor.selection.active = new Position(1, 6);
      return {
        name: "First",
        candidates: [new Location(doc.uri, new Range(0, 5, 0, 10))],
      };
    };
    prototype.findAllReferences = async (_doc, position) => {
      actualPosition = position;
      return { name: "First", matches: [], searchedFiles: 1 };
    };
    executedCommands.length = 0;
    await commands.get("caplexplorer.findAllReferences")(editor);
    assert.equal(
      actualPosition,
      startingPosition,
      "异步解析期间移动光标不改变引用目标",
    );
    const referencesViewId = require("../package.json").contributes.views[
      "caplexplorer-references-container"
    ][0].id;
    assert.deepEqual(
      executedCommands.filter((name) => /focus|workbench\.view\./.test(name)),
      [`${referencesViewId}.focus`],
      "查找引用应按视图 ID 聚焦结果视图，而不是打开固定容器，视图被移动后才不会弹出原面板",
    );
    const referenceView = views.get("caplexplorer.references");
    prototype.findDefinitions = async () => undefined;
    prototype.findAllReferences = async () => undefined;
    const statusCountBeforeMissingDefinition = statusMessages.length;
    await commands.get("caplexplorer.findAllReferences")(editor);
    assert.equal(
      referenceView.message,
      "No CAPL definition or supported built-in function found at the cursor.",
      "无定义结果应显示明确错误消息",
    );
    assert.deepEqual(
      statusMessages.at(-1),
      {
        message: "No CAPL definition or supported built-in function found at the cursor.",
        timeout: 5000,
      },
      "失败提示应与结果窗口内容一致并限时显示",
    );
    assert.equal(
      statusMessages.length,
      statusCountBeforeMissingDefinition + 1,
      "失败查询应显示一次临时状态提示",
    );
    prototype.findDefinitions = async (doc) => ({
      name: "First",
      candidates: [new Location(doc.uri, new Range(0, 5, 0, 10))],
    });
    prototype.findAllReferences = async () => undefined;
    const statusCountBeforeNoReferences = statusMessages.length;
    await commands.get("caplexplorer.findAllReferences")(editor);
    assert.equal(
      referenceView.message,
      "No CAPL references found for the identifier at the cursor.",
      "无引用结果应显示明确错误消息",
    );
    assert.deepEqual(
      statusMessages.at(-1),
      {
        message: "No CAPL references found for the identifier at the cursor.",
        timeout: 5000,
      },
      "无引用提示应与结果窗口内容一致并限时显示",
    );
    assert.equal(
      statusMessages.length,
      statusCountBeforeNoReferences + 1,
      "无引用查询应显示一次临时状态提示",
    );

    editor.document = document(
      "void First() {}",
      file("03_TestModule/MessageReset.can"),
    );
    editor.selection.active = new Position(0, 6);
    let releaseAfterError;
    prototype.findDefinitions = async (doc) => ({
      name: "First",
      candidates: [new Location(doc.uri, new Range(0, 5, 0, 10))],
    });
    prototype.findAllReferences = async (doc) => {
      await new Promise((resolve) => {
        releaseAfterError = resolve;
      });
      return {
        name: "First",
        matches: [
          {
            location: new Location(doc.uri, new Range(0, 5, 0, 10)),
            isDefinition: true,
            lineText: "void First() {}",
          },
        ],
        searchedFiles: 1,
      };
    };
    const queryAfterError = commands.get("caplexplorer.findAllReferences")(editor);
    while (!releaseAfterError)
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      referenceView.message,
      "Scanning for CAPL references…",
      "新查询必须立即覆盖上一次的错误消息",
    );
    assert.equal(
      progressMessages.at(-1),
      referenceView.message,
      "进度提示必须与结果窗口的查询阶段一致",
    );
    releaseAfterError();
    await queryAfterError;

    editor.document = document(
      "void UseBuiltin() {\n  testWaitForTimeout(1);\n}",
      file("03_TestModule/BuiltinQuery.can"),
    );
    editor.selection.active = new Position(1, 5);
    prototype.findDefinitions = async () => undefined;
    prototype.findAllReferences = async (doc) => ({
      name: "testWaitForTimeout",
      unresolved: true,
      matches: [
        {
          location: new Location(doc.uri, new Range(1, 2, 1, 19)),
          isDefinition: false,
          lineText: "testWaitForTimeout(1);",
        },
      ],
      searchedFiles: 1,
    });
    await commands.get("caplexplorer.findAllReferences")(editor);
    assert.equal(
      referenceView.provider.getChildren()[0].children[0].label,
      "testWaitForTimeout(1);",
      "无源码定义的 CAPL 测试函数仍应显示调用结果",
    );

    editor.document = document(
      "void SessionReq_01() {}\nvoid DiagSequence() {}",
      file("03_TestModule/QueryTargets.can"),
    );
    vscode.window.activeTextEditor = editor;
    const firstQueryPosition = new Position(0, 6);
    const secondQueryPosition = new Position(1, 6);
    editor.selection.active = firstQueryPosition;
    let releaseFirstQuery;
    prototype.findDefinitions = async (doc, position) => ({
      name: position.line === 0 ? "SessionReq_01" : "DiagSequence",
      candidates: [
        new Location(
          doc.uri,
          new Range(
            position.line,
            5,
            position.line,
            position.line === 0 ? 18 : 17,
          ),
        ),
      ],
    });
    prototype.findAllReferences = async (_doc, position) => {
      if (position.line === 0) {
        await new Promise((resolve) => {
          releaseFirstQuery = resolve;
        });
        return {
          name: "SessionReq_01",
          matches: [
            {
              location: new Location(
                editor.document.uri,
                new Range(0, 5, 0, 18),
              ),
              isDefinition: true,
              lineText: "void SessionReq_01() {}",
            },
          ],
          searchedFiles: 1,
        };
      }
      return {
        name: "DiagSequence",
        matches: [
          {
            location: new Location(editor.document.uri, new Range(1, 5, 1, 17)),
            isDefinition: true,
            lineText: "void DiagSequence() {}",
          },
        ],
        searchedFiles: 1,
      };
    };
    const firstQuery = commands.get("caplexplorer.findAllReferences")(editor);
    while (!releaseFirstQuery)
      await new Promise((resolve) => setImmediate(resolve));
    editor.selection.active = secondQueryPosition;
    const secondQuery = commands.get("caplexplorer.findAllReferences")(editor);
    await secondQuery;
    const references = views.get("caplexplorer.references").provider;
    assert.equal(
      references.getChildren()[0].children[0].label,
      "void DiagSequence() {}",
      "第二次引用查询必须显示新目标",
    );
    releaseFirstQuery();
    await firstQuery;
    assert.equal(
      references.getChildren()[0].children[0].label,
      "void DiagSequence() {}",
      "被取消的旧查询不能覆盖新结果",
    );

    editor.selection.active = startingPosition;
    let releaseSearch;
    prototype.findAllReferences = async () => {
      await new Promise((resolve) => {
        releaseSearch = resolve;
      });
      return {
        name: "First",
        matches: [
          {
            location: new Location(editor.document.uri, new Range(0, 5, 0, 10)),
            isDefinition: true,
            lineText: "void First() {}",
          },
        ],
        searchedFiles: 1,
      };
    };
    const pendingSearch = commands.get("caplexplorer.findAllReferences")(editor);
    while (!releaseSearch)
      await new Promise((resolve) => setImmediate(resolve));
    await commands.get("caplexplorer.clearReferences")();
    releaseSearch();
    await pendingSearch;
    assert.deepEqual(
      views.get("caplexplorer.references").provider.getChildren(),
      [],
      "clearing results must prevent in-flight completion from restoring them",
    );
    assert.equal(
      views.get("caplexplorer.references").message,
      "Press Shift+Alt+F12 on a CAPL identifier to find references.",
      "清空结果不能遗留正在查找提示",
    );

    actualPosition = undefined;
    editor.selection.active = startingPosition;
    prototype.findDefinitions = async (doc) => {
      change(doc, "\nvoid First() {}\nvoid Second() {}");
      return {
        name: "First",
        candidates: [new Location(doc.uri, new Range(0, 5, 0, 10))],
      };
    };
    await commands.get("caplexplorer.findAllReferences")(editor);
    assert.equal(
      actualPosition,
      undefined,
      "查询文档变化时取消，不使用旧定义位置",
    );

    // Regression #5: cancelReferenceSearch must only cancel(), not prematurely dispose()
    editor.document = document(
      "void CancelCheck() {}",
      file("03_TestModule/CancelCheck.can"),
    );
    vscode.window.activeTextEditor = editor;
    editor.selection.active = new Position(0, 6);
    let releaseCancelCheck;
    let observedCancelToken;
    prototype.findDefinitions = async (doc) => ({
      name: "CancelCheck",
      candidates: [new Location(doc.uri, new Range(0, 5, 0, 16))],
    });
    prototype.findAllReferences = async (_doc, _pos, searchToken) => {
      observedCancelToken = searchToken;
      await new Promise((resolve) => {
        releaseCancelCheck = resolve;
      });
      return undefined;
    };
    const originalCtsDispose = CancellationTokenSource.prototype.dispose;
    let ctsDisposeCalls = 0;
    CancellationTokenSource.prototype.dispose = function () {
      ctsDisposeCalls++;
      return originalCtsDispose.call(this);
    };
    try {
      const pendingCancelSearch =
        commands.get("caplexplorer.findAllReferences")(editor);
      await waitFor(
        () => !!releaseCancelCheck,
        "findAllReferences stub must be invoked before cancelReferenceSearch",
      );
      const disposalsBeforeCancel = ctsDisposeCalls;
      await commands.get("caplexplorer.cancelReferenceSearch")();
      assert.equal(
        observedCancelToken.isCancellationRequested,
        true,
        "cancelReferenceSearch 必须触发取消令牌",
      );
      assert.equal(
        ctsDisposeCalls,
        disposalsBeforeCancel,
        "cancelReferenceSearch 不得在检索结束前提前 dispose() CancellationTokenSource",
      );
      releaseCancelCheck();
      await pendingCancelSearch;
      assert.ok(
        ctsDisposeCalls > disposalsBeforeCancel,
        "CancellationTokenSource 应由 finally 统一释放",
      );
    } finally {
      CancellationTokenSource.prototype.dispose = originalCtsDispose;
    }
  } finally {
    prototype.findDefinitions = originalDefinitions;
    prototype.findAllReferences = originalReferences;
    dispose(hostContext);
    settings.delete("refreshDebounceMs");
    settings.delete("showSymbolMarkers");
  }
  console.log("CAPL navigation and extension regression tests passed.");
};
