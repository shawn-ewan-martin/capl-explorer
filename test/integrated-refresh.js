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
  NavigationInvalidatedError,
  isSearchResultCurrent,
} = require("../out/navigationSession");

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
  console.log(
    "Integrated state, diagnostics, references and cancellation tests passed.",
  );
};
