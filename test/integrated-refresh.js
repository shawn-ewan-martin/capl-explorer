const assert = require("node:assert/strict");
const { CaplSymbolProvider } = require("../out/symbolProvider");
const { collectCaplSymbolEntries } = require("../out/caplSymbolData");
const { FunctionTreeProvider } = require("../out/treeView");
const { CaplReferenceTreeProvider } = require("../out/referenceView");
const { CaplNavigationProvider } = require("../out/caplNavigation");
const { IntervalIndex } = require("../out/intervalIndex");
const {
  runNavigationSession,
  openSearchDocument,
  trackSearchDocument,
  recordSearchFailure,
  notifySearchFileChange,
  NavigationInvalidatedError,
  isSearchResultCurrent,
} = require("../out/navigationSession");
const { IncrementalCaplSyntaxTree } = require("../out/incrementalSyntaxTree");

module.exports = async ({
  vscode,
  document,
  mockFiles,
  settings,
  workspaceEvents,
}) => {
  const parser = new CaplSymbolProvider();
  const tree = new FunctionTreeProvider();
  const before = document(
    "void send(int value) {}\nvoid send(long value) {}",
    "identity.can",
  );
  const symbols = parser.provideDocumentSymbols(before);
  assert.equal(
    collectCaplSymbolEntries(before, symbols),
    collectCaplSymbolEntries(before, symbols),
  );
  tree.update(before, symbols);
  const ids = tree.collectAllLeaves().map((leaf) => leaf.id);
  const after = document(
    "\nvoid send(int renamed) {}\nvoid send(long other) {}",
    "identity.can",
  );
  assert.deepEqual(
    tree.update(after, parser.provideDocumentSymbols(after), true),
    [],
  );
  assert.deepEqual(
    tree.collectAllLeaves().map((leaf) => leaf.id),
    ids,
  );
  tree.clear();
  assert.equal(tree.findLeafAtLine(1), null);

  const diagnosticDoc = document("void send() {}@", "diagnostic-boundary.can");
  const previousGet = vscode.languages.getDiagnostics;
  const previousSetting = settings.get("showDiagnostics");
  let diagnostics = [];
  vscode.languages.getDiagnostics = () => diagnostics;
  try {
    settings.set("showDiagnostics", false);
    tree.update(diagnosticDoc, parser.provideDocumentSymbols(diagnosticDoc));
    const leaf = tree.collectAllLeaves()[0];
    const end = leaf.symbol.range.end;
    diagnostics = [
      {
        range: new vscode.Range(end, end.translate(0, 1)),
        severity: vscode.DiagnosticSeverity.Error,
      },
    ];
    settings.set("showDiagnostics", true);
    tree.updateDiagnostics();
    assert.equal(leaf.problemCount, 0, "touching the function end is outside");
    diagnostics = [
      {
        range: new vscode.Range(end, end),
        severity: vscode.DiagnosticSeverity.Error,
      },
    ];
    tree.updateDiagnostics();
    assert.equal(
      leaf.problemCount,
      0,
      "zero-length diagnostic at exclusive end is outside",
    );
    diagnostics = [
      {
        range: new vscode.Range(end.translate(0, -1), end),
        severity: vscode.DiagnosticSeverity.Error,
      },
    ];
    tree.updateDiagnostics();
    assert.equal(leaf.problemCount, 1, "closing brace belongs to the function");
    settings.set("showDiagnostics", false);
    tree.updateDiagnostics();
    assert.equal(leaf.problemCount, 0);
    settings.set("showDiagnostics", true);
    tree.updateDiagnostics();
    assert.equal(
      leaf.problemCount,
      1,
      "off-built tree can enable diagnostics without rebuilding",
    );
    assert.equal(tree.collectAllLeaves()[0], leaf);
  } finally {
    vscode.languages.getDiagnostics = previousGet;
    if (previousSetting === undefined) settings.delete("showDiagnostics");
    else settings.set("showDiagnostics", previousSetting);
    tree.dispose();
  }

  const source = document("void target() {}\ntarget();", "positions.can");
  const cached = {
    name: "target",
    searchedFiles: 1,
    matches: [
      {
        location: new vscode.Location(
          source.uri,
          new vscode.Range(0, 5, 0, 11),
        ),
        lineText: "void target() {}",
        isDefinition: true,
      },
      {
        location: new vscode.Location(source.uri, new vscode.Range(1, 0, 1, 6)),
        lineText: "target();",
        isDefinition: false,
      },
    ],
  };
  const references = new CaplReferenceTreeProvider();
  references.setResult(cached);
  const moved = document(
    "// comment\nvoid target() {}\ntarget();",
    "positions.can",
  );
  references.updateDocument({
    document: moved,
    contentChanges: [
      { range: new vscode.Range(0, 0, 0, 0), text: "// comment\n" },
    ],
  });
  assert.equal(references.isStale, true);
  const roots = references.getChildren();
  assert.equal(roots[0].label, "Location is stale", "失效结果必须显示持久状态节点");
  const children = references.getChildren(roots.find((node) => node.uri));
  assert.equal(children[0].match.location.range.start.line, 1);
  assert.equal(children[1].match.location.range.start.line, 2);
  assert.equal(children[1].command.arguments[0], children[1]);
  assert.equal(
    cached.matches[1].location.range.start.line,
    1,
    "display relocation must not mutate cached results",
  );
  const edited = document(
    "// comment\nvoid target() {}\nother();",
    "positions.can",
  );
  references.updateDocument({
    document: edited,
    contentChanges: [{ range: new vscode.Range(2, 0, 2, 6), text: "other" }],
  });
  assert.equal(children[1].valid, false);
  assert.equal(
    children[1].label,
    "Location is stale",
    "失效引用行不应继续显示旧函数文本",
  );
  assert.equal(children[1].description, "Rerun the search");
  assert.equal(children[1].iconPath.color.id, "problemsWarningIcon.foreground");
  assert.equal(roots[0].iconPath.color.id, "problemsWarningIcon.foreground");
  references.clear();
  assert.equal(references.definition, undefined);

  const unresolvedSource = document(
    "void run() {\n  testWaitForTimeout(10);\n}",
    "unresolved-ref.can",
  );
  references.setResult({
    name: "testWaitForTimeout",
    unresolved: true,
    searchedFiles: 1,
    matches: [
      {
        location: new vscode.Location(
          unresolvedSource.uri,
          new vscode.Range(1, 2, 1, 20),
        ),
        lineText: "testWaitForTimeout(10);",
        isDefinition: false,
      },
    ],
  });
  const lowerCasePeer = document(
    "void other() {\n  testwaitfortimeout(5);\n}",
    "unresolved-peer.can",
  );
  assert.equal(
    references.updateDocument({
      document: lowerCasePeer,
      contentChanges: [
        { range: new vscode.Range(1, 0, 1, 0), text: "  testwaitfortimeout(5);\n" },
      ],
    }),
    true,
    "unresolved 引用结果应对大小写不同的调用编辑标为过期",
  );
  assert.equal(references.isStale, true);

  references.setResult(cached);
  const upperIncludePeer = document(
    'includes {\n  #INCLUDE "extra.cin"\n}',
    "upper-include.can",
  );
  assert.equal(
    references.updateDocument({
      document: upperIncludePeer,
      contentChanges: [
        { range: new vscode.Range(1, 0, 1, 0), text: '  #INCLUDE "extra.cin"\n' },
      ],
    }),
    true,
    "大写 #INCLUDE 变更应标为过期",
  );
  assert.equal(references.isStale, true);

  let nonCaplGetTextCalls = 0;
  const nonCaplDoc = {
    ...document("target();", "notes.txt"),
    getText() {
      nonCaplGetTextCalls++;
      return "target();";
    },
  };
  references.setResult(cached);
  assert.equal(
    references.updateDocument({
      document: nonCaplDoc,
      contentChanges: [{ range: new vscode.Range(0, 0, 0, 0), text: "a" }],
    }),
    false,
    "非 CAPL 文档编辑不应使引用结果过期",
  );
  assert.equal(
    nonCaplGetTextCalls,
    0,
    "非 CAPL 文档编辑不应调用 getText() 读取全文",
  );

  const oobDoc = document("void target() {}\n// short", "oob.can");
  references.setResult({
    name: "target",
    searchedFiles: 1,
    matches: [
      {
        location: new vscode.Location(oobDoc.uri, new vscode.Range(5, 0, 5, 6)),
        lineText: "target();",
        isDefinition: false,
      },
    ],
  });
  references.updateDocument({
    document: oobDoc,
    contentChanges: [{ range: new vscode.Range(0, 0, 0, 0), text: " " }],
  });
  const oobMatch = references
    .getChildren()
    .find((node) => node.uri)
    .children[0];
  assert.equal(oobMatch.valid, false, "越界行号应标记为失效而非抛出异常");
  assert.equal(oobMatch.label, "Location is stale");

  references.clear();
  references.dispose();

  const intervals = [
    { start: 0, end: 100 },
    { start: 2, end: 3 },
    { start: 5, end: 9 },
    { start: 5, end: 6 },
  ];
  const index = new IntervalIndex(
    intervals,
    (entry) => entry.start,
    (entry) => entry.end,
  );
  for (let point = -1; point <= 101; point++)
    assert.deepEqual(
      index.containing(point),
      intervals.filter((entry) => entry.start <= point && point <= entry.end),
    );

  const nav = new CaplNavigationProvider();
  const member = document(
    "void test(int value) {\n  object.value = value;\n}",
    "member.can",
  );
  assert.equal(
    await nav.findDefinition(member, new vscode.Position(1, 10), {
      isCancellationRequested: false,
    }),
    undefined,
  );
  assert.ok(
    await nav.findDefinition(member, new vscode.Position(1, 17), {
      isCancellationRequested: false,
    }),
  );

  const large = document(
    "void large() {\n" + ("  value++; ".repeat(600) + "\n").repeat(850) + "}",
    "cancel-parser.can",
  );
  const cancellation = new vscode.CancellationTokenSource();
  const pending = parser.prepareDocumentSymbols(large, cancellation.token);
  setImmediate(() => cancellation.cancel());
  assert.equal(await pending, false);
  assert.equal(
    parser.provideDocumentSymbols(large).length,
    1,
    "cancelled parser must not publish partial cache",
  );
  cancellation.dispose();

  const querySource = document("void wanted() {}", "session.can");
  const idle = document("void unrelated() {}", "idle.can");
  const untrackedCandidate = document(
    "void idle() { wanted(); }",
    "untracked-candidate.can",
  );
  const result = await runNavigationSession(
    querySource,
    "wanted",
    undefined,
    async (token) => {
      workspaceEvents.onDidChangeTextDocument.fire({
        document: idle,
        contentChanges: [{ text: " ", range: new vscode.Range(0, 0, 0, 0) }],
      });
      assert.equal(
        token.isCancellationRequested,
        false,
        "unrelated edits must not cancel a query",
      );
      workspaceEvents.onDidChangeTextDocument.fire({
        document: untrackedCandidate,
        contentChanges: [{ text: " ", range: new vscode.Range(0, 0, 0, 0) }],
      });
      assert.equal(
        token.isCancellationRequested,
        false,
        "an unrelated edit in an untracked file must not cancel merely because the file contains the target elsewhere",
      );
      return { matches: [] };
    },
  );
  assert.deepEqual(result, { matches: [] });
  const encodingUri = vscode.Uri.file(
    require("node:path").resolve("audit-project/encoding-reload.can"),
  );
  const initialEncodingText = "/*@!Encoding:936*/\nvoid beforeReload() {}";
  const settledEncodingText = "/*@!Encoding:936*/\nvoid afterReload() {}";
  mockFiles.set(encodingUri.fsPath, initialEncodingText);
  const originalOpenTextDocument = vscode.workspace.openTextDocument;
  let scheduledEncodingReload = false;
  vscode.workspace.openTextDocument = async (uri) => {
    const loaded = await originalOpenTextDocument(uri);
    if (
      loaded.uri.toString() === encodingUri.toString() &&
      !scheduledEncodingReload
    ) {
      scheduledEncodingReload = true;
      mockFiles.set(encodingUri.fsPath, settledEncodingText);
      setTimeout(() => {
        Object.assign(
          loaded,
          document(settledEncodingText, encodingUri.fsPath),
          { version: loaded.version + 1 },
        );
        workspaceEvents.onDidChangeTextDocument.fire({
          document: loaded,
          contentChanges: [
            {
              range: new vscode.Range(0, 0, 1, 22),
              rangeLength: initialEncodingText.length,
              text: settledEncodingText,
            },
          ],
        });
      }, 0);
    }
    return loaded;
  };
  try {
    const settled = await runNavigationSession(
      querySource,
      "afterReload",
      undefined,
      async () => {
        const loaded = await openSearchDocument(encodingUri);
        return { text: loaded.getText() };
      },
    );
    assert.equal(
      settled.text,
      settledEncodingText,
      "a newly opened Encoding:936 CAPL document must settle after its full-document reload before parsing",
    );
    assert.equal(
      isSearchResultCurrent(settled),
      true,
      "the settled encoding reload must not invalidate the published result",
    );
  } finally {
    vscode.workspace.openTextDocument = originalOpenTextDocument;
  }
  let effectiveContext = "project-context";
  const contextResult = await runNavigationSession(
    querySource,
    "wanted",
    undefined,
    async () => ({ matches: [] }),
    undefined,
    () => effectiveContext,
  );
  vscode.window.tabGroups.all = [
    {
      tabs: [
        {
          input: new vscode.TabInputText(
            vscode.Uri.file("unrelated-external.can"),
          ),
        },
      ],
    },
  ];
  assert.equal(
    isSearchResultCurrent(contextResult),
    true,
    "result validity must use the same project context as its query, not unrelated global CAPL tabs",
  );
  effectiveContext = "changed-project-context";
  assert.equal(
    isSearchResultCurrent(contextResult),
    false,
    "a relevant query-context change must still invalidate the result",
  );
  let reusedContext = "next-query-context";
  const reusedResult = await runNavigationSession(
    querySource,
    "wanted",
    undefined,
    async () => contextResult,
    undefined,
    () => reusedContext,
  );
  assert.equal(
    reusedResult,
    contextResult,
    "a cache hit may reuse the complete result object",
  );
  effectiveContext = "old-query-changed-again";
  assert.equal(
    isSearchResultCurrent(reusedResult),
    true,
    "a reused result must no longer be validated against the previous query context",
  );
  reusedContext = "next-query-context-changed";
  assert.equal(
    isSearchResultCurrent(reusedResult),
    false,
    "a reused result must still observe changes to its current query context",
  );
  vscode.window.tabGroups.all = [];
  await assert.rejects(
    runNavigationSession(querySource, "wanted", undefined, async () => {
      trackSearchDocument(idle);
      Object.assign(idle, document("void changed() {}", idle.uri.fsPath), {
        version: idle.version + 1,
      });
      return { matches: [] };
    }),
    NavigationInvalidatedError,
    "changed dependency content must not publish results",
  );
  const versionOnly = await runNavigationSession(
    querySource,
    "wanted",
    undefined,
    async () => {
      trackSearchDocument(idle);
      idle.version++;
      return { matches: [] };
    },
  );
  assert.deepEqual(
    versionOnly,
    { matches: [] },
    "a version-only document event with identical content must stay valid",
  );
  const partial = await runNavigationSession(
    querySource,
    "wanted",
    undefined,
    async () => {
      recordSearchFailure("测试读取失败", new Error("fixture"));
      return { matches: [] };
    },
  );
  assert.equal(
    partial.incomplete,
    true,
    "read failures must stay distinguishable from complete empty results",
  );

  // Regression #3: declaration on same line as multi-line block comment end
  const blockEndDoc = document(
    "/* 多行注释\n   结束 */ void afterComment() {\n  int x = 1;\n}\n/* another\n   end */ on start {\n  afterComment();\n}",
    "block-comment-end.can",
  );
  const blockEndSymbols = parser.provideDocumentSymbols(blockEndDoc);
  const afterCommentSym = blockEndSymbols.find((s) => s.name === "afterComment");
  const afterCommentEvent = blockEndSymbols.find((s) => s.name === "on start");
  assert.ok(afterCommentSym, "多行块注释结束行同行函数声明必须被解析");
  assert.equal(afterCommentSym.range.start.line, 1);
  assert.equal(afterCommentSym.range.end.line, 3);
  assert.equal(
    blockEndDoc
      .lineAt(afterCommentSym.selectionRange.start.line)
      .text.slice(
        afterCommentSym.selectionRange.start.character,
        afterCommentSym.selectionRange.end.character,
      ),
    "afterComment",
  );
  assert.ok(afterCommentEvent, "多行块注释结束行同行 on 事件必须被解析");
  assert.equal(afterCommentEvent.range.start.line, 5);
  assert.equal(afterCommentEvent.range.end.line, 7);

  // Regression: block comment end followed by variables / includes container with brace on next line
  const blockContainerDoc = document(
    '/* multi { comment\n end */ includes\n{\n  #include "a.cin"\n}\n/* multi { comment\n end */ variables\n{\n  int x;\n}',
    "block-comment-containers.can",
  );
  const blockContainerSymbols = parser.provideDocumentSymbols(blockContainerDoc);
  const incContainer = blockContainerSymbols.find((s) => s.name === "includes");
  const varContainer = blockContainerSymbols.find((s) => s.name === "variables");
  assert.ok(incContainer, "块注释结束行后的 includes 容器必须正确构造且不抛错");
  assert.equal(
    blockContainerDoc
      .lineAt(incContainer.selectionRange.start.line)
      .text.slice(
        incContainer.selectionRange.start.character,
        incContainer.selectionRange.end.character,
      ),
    "includes",
  );
  assert.deepEqual(
    incContainer.children.map((s) => s.name),
    ["a"],
  );
  assert.ok(varContainer, "块注释结束行后的 variables 容器必须正确构造且不抛错");
  assert.equal(
    blockContainerDoc
      .lineAt(varContainer.selectionRange.start.line)
      .text.slice(
        varContainer.selectionRange.start.character,
        varContainer.selectionRange.end.character,
      ),
    "variables",
  );
  assert.deepEqual(
    varContainer.children.map((s) => s.name),
    ["int x"],
  );

  // Regression #4: on event with same-named leading block comment must not invert selectionRange
  const onEventDoc = document(
    "/* start */ on start {\n}\n/* on timer */ on timer t1 {\n}",
    "on-event-comment.can",
  );
  const onEventSymbols = parser.provideDocumentSymbols(onEventDoc);
  const onStartSym = onEventSymbols.find((s) => s.name === "on start");
  const onTimerSym = onEventSymbols.find((s) => s.name === "on timer t1");
  assert.ok(onStartSym);
  assert.ok(
    onStartSym.selectionRange.start.character <=
      onStartSym.selectionRange.end.character,
    "on 事件 selectionRange 不能倒置",
  );
  assert.equal(
    onEventDoc
      .lineAt(0)
      .text.slice(
        onStartSym.selectionRange.start.character,
        onStartSym.selectionRange.end.character,
      ),
    "on start",
  );
  assert.ok(onTimerSym);
  assert.equal(
    onEventDoc
      .lineAt(2)
      .text.slice(
        onTimerSym.selectionRange.start.character,
        onTimerSym.selectionRange.end.character,
      ),
    "on timer t1",
  );

  // Regression #6: IncrementalCaplSyntaxTree mapPosition single-line replacement preserves range.start.character
  const incDocBefore = document(
    "void incTarget() {\n  int x = 1;\n}",
    "inc-map-position.can",
  );
  const incSymbolsBefore = parser.provideDocumentSymbols(incDocBefore);
  // Attach a child symbol on line 1 after column 6 so single-line edit at (1, 6)-(1, 7) shifts it on the same line
  incSymbolsBefore[0].children.push(
    new vscode.DocumentSymbol(
      "rhs",
      "",
      vscode.SymbolKind.Variable,
      new vscode.Range(1, 10, 1, 11),
      new vscode.Range(1, 10, 1, 11),
    ),
  );
  const incTree = new IncrementalCaplSyntaxTree(incDocBefore, incSymbolsBefore);
  const incSymbolsAfter = incTree.apply(
    [
      {
        version: incDocBefore.version + 1,
        changes: [{ range: new vscode.Range(1, 6, 1, 7), text: "alpha" }],
      },
    ],
    incDocBefore.version + 1,
    incDocBefore.lineCount,
  );
  assert.ok(incSymbolsAfter, "增量语法树应接受函数体内单行编辑");
  const shiftedRhs = incSymbolsAfter[0].children[0];
  assert.equal(
    shiftedRhs.selectionRange.start.character,
    14,
    "单行替换后同行后续符号列号必须加上 range.start.character",
  );
  assert.equal(shiftedRhs.selectionRange.end.character, 15);

  // Regression #9: incomplete reference search shows "Results may be incomplete" instead of "Location is stale"
  const incompleteRefTree = new CaplReferenceTreeProvider();
  incompleteRefTree.setResult({
    name: "target",
    incomplete: true,
    searchedFiles: 1,
    matches: [
      {
        location: new vscode.Location(source.uri, new vscode.Range(0, 5, 0, 11)),
        lineText: "void target() {}",
        isDefinition: true,
      },
    ],
  });
  assert.equal(
    incompleteRefTree.getChildren()[0].label,
    "Results may be incomplete",
    "不完整结果状态节点标题不能误标为 Location is stale",
  );

  // Regression #10: filesystem root boundary in navigationSession and referenceView
  const path = require("node:path");
  const fsRoot = path.parse(process.cwd()).root;
  const rootDocPath = path.join(fsRoot, "root-main.can");
  const rootPeerPath = path.join(fsRoot, "root-peer.can");
  const rootMainDoc = document("void rootTarget() {}", rootDocPath);
  const rootPeerDoc = document("void rootPeer() {}", rootPeerPath);
  let rootCancelledByEdit = false;
  await assert.rejects(
    runNavigationSession(
      rootMainDoc,
      "rootTarget",
      undefined,
      async (sessionToken) => {
        workspaceEvents.onDidChangeTextDocument.fire({
          document: rootPeerDoc,
          contentChanges: [
            { range: new vscode.Range(0, 0, 0, 0), text: "rootTarget();" },
          ],
        });
        rootCancelledByEdit = sessionToken.isCancellationRequested;
        return { matches: [] };
      },
      vscode.Uri.file(fsRoot),
    ),
    NavigationInvalidatedError,
    "根目录下的文件编辑必须触发会话失效",
  );
  assert.equal(rootCancelledByEdit, true);

  let rootCancelledByWatcher = false;
  await assert.rejects(
    runNavigationSession(
      rootMainDoc,
      "rootTarget",
      undefined,
      async (sessionToken) => {
        notifySearchFileChange(vscode.Uri.file(rootPeerPath));
        rootCancelledByWatcher = sessionToken.isCancellationRequested;
        return { matches: [] };
      },
      vscode.Uri.file(fsRoot),
    ),
    NavigationInvalidatedError,
    "根目录下的文件变更通知必须触发会话失效",
  );
  assert.equal(rootCancelledByWatcher, true);

  const rootSessionResult = await runNavigationSession(
    rootMainDoc,
    "rootTarget",
    undefined,
    async () => ({
      name: "rootTarget",
      searchedFiles: 1,
      matches: [
        {
          location: new vscode.Location(
            rootMainDoc.uri,
            new vscode.Range(0, 5, 0, 15),
          ),
          lineText: "void rootTarget() {}",
          isDefinition: true,
        },
      ],
    }),
    vscode.Uri.file(fsRoot),
  );
  incompleteRefTree.setResult(rootSessionResult);
  assert.equal(
    incompleteRefTree.updateDocument({
      document: document("void other() { rootTarget(); }", rootPeerPath),
      contentChanges: [
        { range: new vscode.Range(0, 0, 0, 0), text: "rootTarget();" },
      ],
    }),
    true,
    "根目录下的引用结果应对同根目录文档编辑标为过期",
  );
  incompleteRefTree.setResult(rootSessionResult);
  assert.equal(
    incompleteRefTree.invalidateFiles([vscode.Uri.file(rootPeerPath)]),
    true,
    "根目录下的引用结果应对同根目录文件变更标为过期",
  );
  incompleteRefTree.dispose();

  console.log(
    "Integrated state, diagnostics, references and cancellation tests passed.",
  );
};
