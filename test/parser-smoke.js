const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
  isEqual(other) {
    return this.compareTo(other) === 0;
  }
  compareTo(other) {
    return this.line - other.line || this.character - other.character;
  }
  isAfter(other) {
    return this.compareTo(other) > 0;
  }
  translate(lineDelta = 0, characterDelta = 0) {
    return new Position(this.line + lineDelta, this.character + characterDelta);
  }
}

class Range {
  constructor(startLine, startCharacter, endLine, endCharacter) {
    if (startLine instanceof Position) {
      this.start = startLine;
      this.end = startCharacter;
    } else {
      this.start = new Position(startLine, startCharacter);
      this.end = new Position(endLine, endCharacter);
    }
  }
}

class Location {
  constructor(uri, range) {
    this.uri = uri;
    this.range = range;
  }
}

class DocumentSymbol {
  constructor(name, detail, kind, range, selectionRange) {
    if (
      selectionRange.start.compareTo(range.start) < 0 ||
      selectionRange.end.compareTo(range.end) > 0
    ) {
      throw new Error(
        `DocumentSymbol(${name}): range must contain selectionRange`,
      );
    }
    this.name = name;
    this.detail = detail;
    this.kind = kind;
    this.range = range;
    this.selectionRange = selectionRange;
    this.children = [];
  }
}

class ThemeColor {
  constructor(id) {
    this.id = id;
  }
}

class ThemeIcon {
  constructor(id, color) {
    this.id = id;
    this.color = color;
  }
}

class TreeItem {
  constructor(label, collapsibleState) {
    this.label = label;
    this.collapsibleState = collapsibleState;
  }
}

class MarkdownString {
  constructor() {
    this.value = "";
  }
  appendCodeblock(code, language) {
    this.value += `\`\`\`${language}\n${code}\n\`\`\``;
  }
}

class EventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = (listener) => {
      this.listeners.add(listener);
      return new Disposable(() => this.listeners.delete(listener));
    };
  }
  fire(value) {
    for (const listener of [...this.listeners]) listener(value);
  }
  dispose() {
    this.listeners.clear();
  }
}

class Disposable {
  constructor(callback = () => {}) {
    this.callback = callback;
  }
  dispose() {
    this.callback();
  }
}

class CancellationTokenSource {
  constructor() {
    this.emitter = new EventEmitter();
    this.token = {
      isCancellationRequested: false,
      onCancellationRequested: this.emitter.event,
    };
  }
  cancel() {
    this.token.isCancellationRequested = true;
    this.emitter.fire();
  }
  dispose() {
    this.emitter.dispose();
  }
}

class FileDecoration {
  constructor(badge, tooltip, color) {
    this.badge = badge;
    this.tooltip = tooltip;
    this.color = color;
  }
}

class RelativePattern {
  constructor(base, pattern) {
    this.baseUri = base.uri ?? base;
    this.pattern = pattern;
  }
}

class TabInputText {
  constructor(uri) {
    this.uri = uri;
  }
}

let diagnostics = [];
const mockFiles = new Map();
const mockRoot = path.resolve("mock-workspace");
const settings = new Map();
const workspaceEvents = Object.fromEntries(
  [
    "onDidChangeTextDocument",
    "onDidSaveTextDocument",
    "onDidCloseTextDocument",
    "onDidCreateFiles",
    "onDidDeleteFiles",
    "onDidRenameFiles",
    "onDidChangeWorkspaceFolders",
    "onDidChangeConfiguration",
  ].map((name) => [name, new EventEmitter()]),
);
const watchers = [];
const originalExistsSync = fs.existsSync;
fs.existsSync = (filePath) =>
  mockFiles.has(path.resolve(filePath)) || originalExistsSync(filePath);
const originalAccess = fs.promises.access;
fs.promises.access = async (filePath) => {
  if (mockFiles.has(path.resolve(filePath))) return;
  return originalAccess(filePath);
};

const vscodeMock = {
  l10n: {
    t: (text, ...args) => text.replace(/\{(\d+)\}/g, (_, index) => String(args[index])),
  },
  DocumentSymbol,
  Position,
  Range,
  Location,
  EventEmitter,
  Disposable,
  CancellationTokenSource,
  FileDecoration,
  RelativePattern,
  TabInputText,
  ThemeColor,
  ThemeIcon,
  TreeItem,
  MarkdownString,
  FileType: { File: 1, Directory: 2 },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2, Command: 3 },
  SymbolKind: {
    File: 0,
    Variable: 1,
    Function: 2,
    Method: 5,
    Event: 3,
    Namespace: 4,
    Struct: 6,
    Field: 7,
    Enum: 8,
    EnumMember: 9,
  },
  Uri: {
    file(value) {
      const fsPath = path.resolve(value);
      return {
        fsPath,
        scheme: "file",
        toString() {
          return `file:///${fsPath.replace(/\\/g, "/")}`;
        },
      };
    },
    joinPath(uri, name) {
      return vscodeMock.Uri.file(path.join(uri.fsPath, name));
    },
    parse(value) {
      return vscodeMock.Uri.file(value.replace(/^file:\/\/\//, ""));
    },
  },
  workspace: {
    ...Object.fromEntries(
      Object.entries(workspaceEvents).map(([name, emitter]) => [
        name,
        emitter.event,
      ]),
    ),
    createFileSystemWatcher(pattern) {
      const change = new EventEmitter(),
        create = new EventEmitter(),
        remove = new EventEmitter();
      const watcher = {
        pattern,
        change,
        create,
        remove,
        disposed: false,
        onDidChange: change.event,
        onDidCreate: create.event,
        onDidDelete: remove.event,
        dispose() {
          this.disposed = true;
          change.dispose();
          create.dispose();
          remove.dispose();
        },
      };
      watchers.push(watcher);
      return watcher;
    },
    textDocuments: [],
    getWorkspaceFolder(uri) {
      return uri.fsPath?.toLowerCase().startsWith(mockRoot.toLowerCase())
        ? { uri: vscodeMock.Uri.file(mockRoot) }
        : undefined;
    },
    async openTextDocument(uri) {
      const fsPath = typeof uri === "string" ? path.resolve(uri) : uri.fsPath;
      const text = mockFiles.get(fsPath);
      if (text === undefined)
        throw new Error(`Missing mock document: ${fsPath}`);
      const existing = vscodeMock.workspace.textDocuments.find(
        (doc) => doc.uri.fsPath === fsPath,
      );
      if (existing) return existing;
      const doc = document(text, fsPath);
      vscodeMock.workspace.textDocuments.push(doc);
      return doc;
    },
    async findFiles(relativePattern) {
      const extension =
        relativePattern.pattern.endsWith(".can") ||
        relativePattern.pattern.includes("[aA]")
          ? ".can"
          : ".cin";
      return [...mockFiles.keys()]
        .filter((file) =>
          file
            .toLowerCase()
            .startsWith(relativePattern.baseUri.fsPath.toLowerCase()),
        )
        .filter((file) => file.toLowerCase().endsWith(extension))
        .map((file) => vscodeMock.Uri.file(file));
    },
    fs: {
      async readFile(uri) {
        const text = mockFiles.get(uri.fsPath);
        if (text === undefined)
          throw new Error(`Missing mock file: ${uri.fsPath}`);
        return Buffer.from(text, "utf8");
      },
      async readDirectory(uri) {
        const prefix = uri.fsPath + path.sep;
        const entries = [];
        for (const file of mockFiles.keys()) {
          if (path.dirname(file) === uri.fsPath)
            entries.push([path.basename(file), 1]);
          else if (file.startsWith(prefix))
            entries.push([file.slice(prefix.length).split(path.sep)[0], 2]);
        }
        return [...new Map(entries.map((entry) => [entry[0], entry])).values()];
      },
      async createDirectory() {},
      async writeFile() {},
    },
    getConfiguration() {
      return {
        get(key, fallback) {
          return settings.has(key) ? settings.get(key) : fallback;
        },
      };
    },
  },
  window: {
    createOutputChannel() {
      return { appendLine() {}, clear() {}, show() {}, dispose() {} };
    },
    tabGroups: { all: [] },
  },
  languages: {
    getDiagnostics() {
      return diagnostics;
    },
  },
  commands: {
    executeCommand() {},
  },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "vscode") return vscodeMock;
  return originalLoad.call(this, request, parent, isMain);
};

const { CaplSymbolProvider } = require("../out/symbolProvider");
const { CaplOutlineProvider } = require("../out/outlineProvider");
const {
  CaplDocumentModelService,
  caplDocumentModelService,
} = require("../out/caplDocumentService");
const { FunctionTreeProvider } = require("../out/treeView");
const { CaplNavigationProvider } = require("../out/caplNavigation");
const {
  classifySymbol,
  collectCaplSymbolEntries,
  metadataValue,
} = require("../out/caplSymbolData");

function document(text, fsPath = "sample.can") {
  const lines = text.split("\n");
  return {
    version: 1,
    uri: vscodeMock.Uri.file(fsPath),
    fileName: fsPath,
    lineCount: lines.length,
    lineAt(index) {
      return { text: lines[index] };
    },
    getText(range) {
      if (!range) return text;
      if (range.start.line === range.end.line) {
        return lines[range.start.line].slice(
          range.start.character,
          range.end.character,
        );
      }
      return "";
    },
    offsetAt(position) {
      const line = Math.max(0, Math.min(position.line, lines.length - 1));
      const priorLength = lines
        .slice(0, line)
        .reduce((total, currentLine) => total + currentLine.length + 1, 0);
      return (
        priorLength +
        Math.max(0, Math.min(position.character, lines[line].length))
      );
    },
    getWordRangeAtPosition(position, regex) {
      const line = lines[position.line] ?? "";
      const matcher = new RegExp(regex.source, "g");
      for (const match of line.matchAll(matcher)) {
        const start = match.index;
        const end = start + match[0].length;
        if (position.character >= start && position.character < end) {
          return new Range(position.line, start, position.line, end);
        }
      }
      return undefined;
    },
  };
}

function symbols(text) {
  return new CaplSymbolProvider().provideDocumentSymbols(document(text));
}

const commented = symbols(`/*
void disabledFunction() {
}
*/
void activeFunction() {
}`);
assert.equal(commented.filter((s) => s.name === "disabledFunction").length, 1);
assert.match(
  commented.find((s) => s.name === "disabledFunction").detail,
  /commented/,
);
assert.doesNotMatch(
  commented.find((s) => s.name === "activeFunction").detail,
  /commented/,
);

const commentedGroup = symbols(`///// <SA>
// void calculateKey() {
// }`);
assert.equal(commentedGroup.length, 1);
assert.match(commentedGroup[0].detail, /commented/);
assert.match(commentedGroup[0].detail, /group=SA/);

const braces = symbols(`void braces() {
  char close = '}';
  /* { and } are documentation */
  write("{}");
}`);
assert.equal(braces[0].range.end.line, 4);

const eventWithNextLineBrace = symbols(`on start
{
}`);
assert.equal(eventWithNextLineBrace.length, 1);
assert.equal(eventWithNextLineBrace[0].name, "on start");
assert.equal(eventWithNextLineBrace[0].range.end.line, 2);
assert.equal(classifySymbol(eventWithNextLineBrace[0]), "system");

const canEvent = symbols(`on message ExampleMessage {
}`);
assert.equal(classifySymbol(canEvent[0]), "can");

const braceKeyEvent = symbols(`on key '{' {
}`);
assert.equal(braceKeyEvent[0].name, "on key '{'");
assert.equal(braceKeyEvent[0].range.end.line, 1);

const variables = symbols("variables { int a = 1, b[2] = {2, 3}; }");
assert.equal(variables[0].children.length, 2);
assert.deepEqual(
  variables[0].children.map((s) => s.name),
  ["int a", "int b"],
);

const multiDimensionalVariables = symbols(
  "variables { int grid[2][3]; char labels[2][4][8]; }",
);
assert.deepEqual(
  multiDimensionalVariables[0].children.map((s) => s.name),
  ["int grid", "char labels"],
);
assert.equal(
  multiDimensionalVariables[0].children[0].selectionRange.start.character,
  16,
);

const constMultiWordDoc = document(`variables {
  const int plainConst = 1;
  const unsigned int unsignedConst = 2;
  const struct didInfo structConst[2] = { {1, 2} };
}`);
const constMultiWordSymbols = new CaplSymbolProvider().provideDocumentSymbols(
  constMultiWordDoc,
);
assert.deepEqual(
  constMultiWordSymbols[0].children.map((s) =>
    constMultiWordDoc.getText(s.selectionRange),
  ),
  ["plainConst", "unsignedConst", "structConst"],
  "const 多词类型变量声明应全部被识别",
);
assert.ok(
  constMultiWordSymbols[0].children.every((s) =>
    s.detail.startsWith("variable|const"),
  ),
);

const structDocument = document(`variables {
  struct didInfo
  {
    word did;
//  word disabledDid;
    word len;
  };
  byte gDIDNum = 85;
  struct didInfo gDID[85] =
  {
    {0xF197, 10}
  };
}`);
const structSymbols = new CaplSymbolProvider().provideDocumentSymbols(
  structDocument,
);
const structDefinition = structSymbols[0].children[0];
assert.equal(structDefinition.name, "didInfo");
assert.equal(structDefinition.kind, vscodeMock.SymbolKind.Struct);
assert.equal(structDefinition.selectionRange.start.line, 1);
assert.equal(structDefinition.range.end.line, 6);
assert.deepEqual(
  structDefinition.children.map((s) => s.name),
  ["word did", "word disabledDid", "word len"],
);
assert.ok(
  structDefinition.children.every(
    (s) => s.kind === vscodeMock.SymbolKind.Field,
  ),
);
assert.match(structDefinition.children[1].detail, /commented/);
assert.deepEqual(
  structSymbols[0].children.map((s) => s.name),
  ["didInfo", "byte gDIDNum", "struct didInfo gDID"],
);

const structEntries = collectCaplSymbolEntries(structDocument, structSymbols);
assert.deepEqual(
  structEntries.map((entry) => entry.display.name),
  ["didInfo", "gDIDNum", "gDID"],
);
assert.deepEqual(
  structEntries.map((entry) => entry.display.detail),
  ["struct", "byte", "struct"],
);

const structTree = new FunctionTreeProvider();
structTree.update(structDocument, structSymbols);
const structTreeLeaves = structTree.collectAllLeaves();
assert.deepEqual(
  structTreeLeaves.map((leaf) => leaf.displayName),
  ["didInfo", "gDIDNum", "gDID"],
);
assert.equal(structTreeLeaves[0].iconPath.id, "symbol-struct");
assert.equal(
  structTree.findLeafAtLine(4),
  structTreeLeaves[0],
  "结构体成员行应同步到结构体顶层节点",
);
structTree.dispose();

const structOutline = new CaplOutlineProvider().provideDocumentSymbols(
  structDocument,
);
assert.deepEqual(
  structOutline[0].children.map((s) => s.name),
  ["didInfo", "gDIDNum", "gDID"],
);
assert.deepEqual(
  structOutline[0].children[0].children.map((s) => s.name),
  ["did", "len"],
);
assert.deepEqual(
  structOutline[0].children[0].children.map((s) => s.detail),
  ["word", "word"],
);

const inlineStruct = symbols(
  "variables { struct pair { word left; word right; }; byte tail; }",
);
assert.deepEqual(
  inlineStruct[0].children.map((s) => s.name),
  ["pair", "byte tail"],
);
assert.deepEqual(
  inlineStruct[0].children[0].children.map((s) => s.name),
  ["word left", "word right"],
);

const enumDocument = document(
  `variables {
  enum Bool { kFalse, kTrue };
  enum Session
  {
    Default = 0x01,
    Extended = (1 << 2),
    Last,
  };
  enum Bool enabled;
  // enum Hidden { HiddenValue };
  byte tail;
}`,
  "enum-symbols.cin",
);
const enumSymbols = new CaplSymbolProvider().provideDocumentSymbols(
  enumDocument,
);
assert.deepEqual(
  enumSymbols[0].children.map((s) => s.name),
  ["Bool", "Session", "enum Bool enabled", "Hidden", "byte tail"],
);
assert.equal(enumSymbols[0].children[0].kind, vscodeMock.SymbolKind.Enum);
assert.deepEqual(
  enumSymbols[0].children[1].children.map((s) => s.name),
  ["Default", "Extended", "Last"],
);
assert.equal(enumSymbols[0].children[1].range.end.line, 7);
assert.equal(
  enumDocument.getText(enumSymbols[0].children[1].children[1].selectionRange),
  "Extended",
);
const enumTree = new FunctionTreeProvider();
enumTree.update(enumDocument, enumSymbols);
assert.deepEqual(
  enumTree.collectAllLeaves().map((s) => s.displayName),
  ["Bool", "Session", "enabled", "Hidden", "tail"],
);
assert.equal(enumTree.collectAllLeaves()[0].iconPath.id, "symbol-enum");
assert.equal(enumTree.findLeafAtLine(5).displayName, "Session");
assert.ok(
  collectCaplSymbolEntries(enumDocument, enumSymbols).every(
    (entry) => entry.category === "variables",
  ),
);
const enumOutline = new CaplOutlineProvider().provideDocumentSymbols(
  enumDocument,
);
assert.deepEqual(
  enumOutline[0].children.map((s) => s.name),
  ["Bool", "Session", "enabled", "tail"],
);
assert.deepEqual(
  enumOutline[0].children[0].children.map((s) => s.name),
  ["kFalse", "kTrue"],
);
enumTree.dispose();

const includes = symbols('includes { #include "common.cin" }');
assert.equal(includes[0].children.length, 1);
assert.equal(includes[0].children[0].name, "common");

const exportedTestFunction = symbols(`export testfunction ReadData(
  word did,
  byte data[]
) {
}`);
assert.equal(exportedTestFunction.length, 1);
assert.equal(exportedTestFunction[0].name, "ReadData");
assert.match(exportedTestFunction[0].detail, /^testfunction\|void/);
assert.equal(exportedTestFunction[0].selectionRange.start.line, 0);
assert.equal(
  metadataValue(exportedTestFunction[0].detail, "modifiers"),
  "export",
);
assert.equal(
  metadataValue(exportedTestFunction[0].detail, "parameters"),
  "word did, byte data[]",
);

const splitFunctionHeader = symbols(`void
calculateValue(
  int input
) {
}`);
assert.equal(splitFunctionHeader.length, 1);
assert.equal(splitFunctionHeader[0].name, "calculateValue");
assert.equal(splitFunctionHeader[0].selectionRange.start.line, 1);

const blockCommentChildren = symbols(`includes {
  /* #include "disabled.cin" */
}
variables {
  /* int disabledValue; */
}`);
assert.equal(blockCommentChildren[0].children.length, 1);
assert.match(blockCommentChildren[0].children[0].detail, /commented/);
assert.equal(blockCommentChildren[1].children.length, 1);
assert.match(blockCommentChildren[1].children[0].detail, /commented/);

const multipleStatements = symbols("variables { int first; long second; }");
assert.deepEqual(
  multipleStatements[0].children.map((s) => s.name),
  ["int first", "long second"],
);

const multilineVariables = symbols(`variables {
  byte payload[3] = {
    1, 2, 3
  };
  long sequence;
}`);
assert.deepEqual(
  multilineVariables[0].children.map((s) => s.name),
  ["byte payload", "long sequence"],
);
assert.equal(multilineVariables[0].children[0].selectionRange.start.line, 1);
assert.equal(multilineVariables[0].children[0].range.end.line, 3);

const nextLineVariableBrace = symbols(`variables
{
  int value;
}`);
assert.deepEqual(
  nextLineVariableBrace[0].children.map((s) => s.name),
  ["int value"],
);

const incompleteBody = symbols(`void incomplete() {
  write("still editing");
`);
assert.equal(incompleteBody[0].range.end.line, 2);

const outlineDocument = document(`variables { int value; }
export testfunction ReadValue(word did) {
}
// void disabled() {
// }`);
const outline = new CaplOutlineProvider().provideDocumentSymbols(
  outlineDocument,
);
assert.deepEqual(
  outline.map((s) => s.name),
  ["Variables", "Test Functions"],
);
assert.equal(outline[0].children[0].name, "value");
assert.equal(outline[1].children[0].detail, "export testfunction (word did)");
assert.equal(
  outline.flatMap((s) => s.children).some((s) => s.name === "disabled"),
  false,
);
const outlineEntries = collectCaplSymbolEntries(
  outlineDocument,
  symbols(outlineDocument.getText()),
);
assert.equal(
  outlineEntries.find((entry) => entry.display.name === "ReadValue").display
    .detail,
  "export testfunction (word did)",
);

const outlineCommentedGroupDocument = document(`/// <CRC校验>
// word CalcCRC_CRC16(byte data[], qword len)
// {
//   word crc;

//   return crc;
// }

word CalculateE2E_Sample(word msgID) {
}`);
const outlineAfterCommentedCode =
  new CaplOutlineProvider().provideDocumentSymbols(
    outlineCommentedGroupDocument,
  );
const outlineFunctions = outlineAfterCommentedCode.find(
  (s) => s.name === "Functions",
);
assert.deepEqual(
  outlineFunctions.children.map((s) => s.name),
  ["CalculateE2E_Sample"],
);

const outlineCommentedBodyLineDocument = document(`/// <CRC校验>
// return crc;

word CalculatePlainCRC(word msgID) {
}`);
const outlineAfterCommentedBodyLine =
  new CaplOutlineProvider().provideDocumentSymbols(
    outlineCommentedBodyLineDocument,
  );
const plainFunctions = outlineAfterCommentedBodyLine.find(
  (s) => s.name === "Functions",
);
assert.deepEqual(
  plainFunctions.children.map((s) => s.name),
  ["CalculatePlainCRC"],
);

const outlineDocumentationGroupDocument = document(`/// <CRC校验>
// 计算活动报文的 CRC。
word CalculateActiveCRC(word msgID) {
}`);
const outlineAfterDocumentation =
  new CaplOutlineProvider().provideDocumentSymbols(
    outlineDocumentationGroupDocument,
  );
const documentedFunctions = outlineAfterDocumentation.find(
  (s) => s.name === "Functions",
);
assert.equal(documentedFunctions.children[0].name, "CRC校验");
assert.deepEqual(
  documentedFunctions.children[0].children.map((s) => s.name),
  ["CalculateActiveCRC"],
);

const outlinePositionDocument = document(`void firstFunction() {}
variables { int middleValue; }
void secondFunction() {}`);
const outlineByPosition = new CaplOutlineProvider().provideDocumentSymbols(
  outlinePositionDocument,
);
assert.deepEqual(
  outlineByPosition.map((s) => s.name),
  ["Functions", "Variables", "Functions"],
);

const outlineCachingDocument = document("void cachedOutline() {}");
const outlineCachingProvider = new CaplOutlineProvider();
const cachedOutline = outlineCachingProvider.provideDocumentSymbols(
  outlineCachingDocument,
);
assert.equal(
  outlineCachingProvider.provideDocumentSymbols(outlineCachingDocument),
  cachedOutline,
);
outlineCachingDocument.version++;
assert.notEqual(
  outlineCachingProvider.provideDocumentSymbols(outlineCachingDocument),
  cachedOutline,
);

const cachedDocument = document("void cached() {}");
const cachingProvider = new CaplSymbolProvider();
const cachedSymbols = cachingProvider.provideDocumentSymbols(cachedDocument);
assert.equal(
  cachingProvider.provideDocumentSymbols(cachedDocument),
  cachedSymbols,
);
cachedDocument.version++;
assert.notEqual(
  cachingProvider.provideDocumentSymbols(cachedDocument),
  cachedSymbols,
);

function updateDocumentContents(target, text, version) {
  const replacement = document(text, target.fileName);
  target.version = version;
  target.lineCount = replacement.lineCount;
  target.lineAt = replacement.lineAt;
  target.getText = replacement.getText;
  target.offsetAt = replacement.offsetAt;
  target.getWordRangeAtPosition = replacement.getWordRangeAtPosition;
}

function symbolSnapshot(symbol) {
  return {
    name: symbol.name,
    detail: symbol.detail,
    kind: symbol.kind,
    range: [
      symbol.range.start.line,
      symbol.range.start.character,
      symbol.range.end.line,
      symbol.range.end.character,
    ],
    selection: [
      symbol.selectionRange.start.line,
      symbol.selectionRange.start.character,
      symbol.selectionRange.end.line,
      symbol.selectionRange.end.character,
    ],
    children: symbol.children.map(symbolSnapshot),
  };
}

const incrementalSource = `void stableFunction() {
  int value = 1;
  value = value + 1;
}
void followingFunction() {
}`;
const incrementalDocument = document(incrementalSource, "incremental.can");
const documentService = new CaplDocumentModelService();
const cancellationOutlineProvider = new CaplOutlineProvider(documentService);

diagnostics = [];
const functionTreeDocument = document(`// void disabledForTree() {
// }
void activeForTree() {
}
void nextForTree() {
}`);
const functionTreeSymbols = symbols(functionTreeDocument.getText());
const functionTree = new FunctionTreeProvider();
functionTree.update(functionTreeDocument, functionTreeSymbols);
const disabledLeaf = functionTree
  .collectAllLeaves()
  .find((leaf) => leaf.symbol.name === "disabledForTree");
assert.match(disabledLeaf.description, /^commented · void/);

diagnostics = [
  {
    severity: vscodeMock.DiagnosticSeverity.Error,
    range: new Range(2, 0, 3, 1),
  },
];
functionTree.updateDiagnostics(functionTreeDocument.uri);
const activeLeaf = functionTree
  .collectAllLeaves()
  .find((leaf) => leaf.symbol.name === "activeForTree");
assert.equal(
  activeLeaf.iconPath.color.id,
  "caplexplorer.color.functions",
  "函数图标应始终使用所属分类色",
);
const activeLeafDecoration = functionTree.provideFileDecoration(
  activeLeaf.resourceUri,
);
assert.equal(activeLeafDecoration.badge, "1");
assert.equal(
  activeLeafDecoration.color.id,
  "problemsErrorIcon.foreground",
  "未选中函数应显示诊断错误色",
);
const nextLeaf = functionTree
  .collectAllLeaves()
  .find((leaf) => leaf.symbol.name === "nextForTree");
assert.equal(
  nextLeaf.iconPath.color.id,
  "caplexplorer.color.functions",
  "无诊断子节点只应在图标上使用所属分类色",
);
assert.equal(
  functionTree.provideFileDecoration(nextLeaf.resourceUri),
  undefined,
  "无诊断子节点不应通过文件装饰着色文本",
);
let selectionTreeRefreshes = 0;
const selectionTreeSubscription = functionTree.onDidChangeTreeData(
  () => selectionTreeRefreshes++,
);
functionTree.setSelected(activeLeaf);
assert.equal(
  functionTree.provideFileDecoration(activeLeaf.resourceUri).color,
  undefined,
  "选中函数应由主题色显示",
);
functionTree.setSelected(nextLeaf);
assert.equal(
  functionTree.provideFileDecoration(activeLeaf.resourceUri).color.id,
  "problemsErrorIcon.foreground",
  "取消选中后恢复诊断色",
);
assert.equal(
  nextLeaf.iconPath.color.id,
  "caplexplorer.color.functions",
  "选中切换不能改写函数图标分类色",
);
assert.equal(selectionTreeRefreshes, 0, "选中切换不能刷新树节点");
selectionTreeSubscription.dispose();

settings.set("showDiagnostics", false);
functionTree.update(functionTreeDocument, functionTreeSymbols);
const hiddenDiagnosticLeaf = functionTree
  .collectAllLeaves()
  .find((leaf) => leaf.symbol.name === "activeForTree");
assert.equal(hiddenDiagnosticLeaf.problemCount, 0);
assert.equal(hiddenDiagnosticLeaf.iconPath.color.id, "caplexplorer.color.functions");
assert.equal(
  functionTree.provideFileDecoration(hiddenDiagnosticLeaf.resourceUri),
  undefined,
  "关闭诊断显示时不应创建文件装饰",
);
settings.delete("showDiagnostics");

(async () => {
  const enumNavigation = new CaplNavigationProvider();
  const enumTypeDefinition = await enumNavigation.findDefinition(
    enumDocument,
    new Position(8, 8),
    { isCancellationRequested: false },
  );
  assert.equal(
    enumTypeDefinition.range.start.line,
    1,
    "enum type use resolves to the shared type definition",
  );
  const enumMemberUse = document(
    "variables { enum Bool { kFalse, kTrue }; }\nvoid use() { int value = kTrue; }",
    "enum-navigation.can",
  );
  const enumMemberDefinition = await enumNavigation.findDefinition(
    enumMemberUse,
    new Position(1, 26),
    { isCancellationRequested: false },
  );
  assert.equal(enumMemberUse.getText(enumMemberDefinition.range), "kTrue");

  const structNavigationDocument = document(
    `variables {
  struct didInfo {
    word did;
  };
  word did;
  struct didInfo value;
}
void UseStruct()
{
  did = 1;
}`,
    "struct-navigation.can",
  );
  const structNavigation = new CaplNavigationProvider();
  const structTypeUseLine = 5;
  const structTypeUseColumn = structNavigationDocument
    .lineAt(structTypeUseLine)
    .text.indexOf("didInfo");
  const structTypeDefinition = await structNavigation.findDefinition(
    structNavigationDocument,
    new Position(structTypeUseLine, structTypeUseColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    structTypeDefinition.range.start.line,
    1,
    "结构体类型应定位到共享解析器中的结构体定义",
  );
  const globalFieldNameUseLine = 9;
  const globalFieldNameUseColumn = structNavigationDocument
    .lineAt(globalFieldNameUseLine)
    .text.indexOf("did");
  const globalFieldNameDefinition = await structNavigation.findDefinition(
    structNavigationDocument,
    new Position(globalFieldNameUseLine, globalFieldNameUseColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    globalFieldNameDefinition.range.start.line,
    4,
    "结构体字段不能混入同名全局变量的 F12 候选",
  );

  const [sharedSymbolsA, sharedSymbolsB] = await Promise.all([
    documentService.getSymbols(incrementalDocument),
    documentService.getSymbols(incrementalDocument),
  ]);
  assert.equal(sharedSymbolsA, sharedSymbolsB);
  const valueColumn = incrementalSource.split("\n")[1].indexOf("1");
  const changedSource = incrementalSource.replace(
    "int value = 1;",
    "int value = 12;",
  );
  updateDocumentContents(incrementalDocument, changedSource, 2);
  documentService.recordDocumentChange({
    document: incrementalDocument,
    contentChanges: [
      { range: new Range(1, valueColumn, 1, valueColumn), text: "2" },
    ],
  });
  const incrementallyUpdated =
    await documentService.getSymbols(incrementalDocument);
  const fullyReparsed = new CaplSymbolProvider().provideDocumentSymbols(
    document(changedSource, "incremental.can"),
  );
  assert.deepEqual(
    incrementallyUpdated.map(symbolSnapshot),
    fullyReparsed.map(symbolSnapshot),
  );

  const structuralSource = changedSource.replace(
    "  value = value + 1;",
    "  value = value + 1;\n  value++;",
  );
  const previousBodyLine = changedSource.split("\n")[2];
  updateDocumentContents(incrementalDocument, structuralSource, 3);
  documentService.recordDocumentChange({
    document: incrementalDocument,
    contentChanges: [
      {
        range: new Range(
          2,
          previousBodyLine.length,
          2,
          previousBodyLine.length,
        ),
        text: "\n  value++;",
      },
    ],
  });
  const structurallyUpdated =
    await documentService.getSymbols(incrementalDocument);
  const structuralExpected = new CaplSymbolProvider().provideDocumentSymbols(
    document(structuralSource, "incremental.can"),
  );
  assert.deepEqual(
    structurallyUpdated.map(symbolSnapshot),
    structuralExpected.map(symbolSnapshot),
  );
  assert.notEqual(structurallyUpdated, incrementallyUpdated);

  let countedPrepareCalls = 0;
  const countedParser = new CaplSymbolProvider();
  const countedService = new CaplDocumentModelService({
    async prepareDocumentSymbols(doc, token) {
      countedPrepareCalls++;
      return countedParser.prepareDocumentSymbols(doc, token);
    },
    provideDocumentSymbols(doc) {
      return countedParser.provideDocumentSymbols(doc);
    },
  });
  const countedDocument = document(
    incrementalSource,
    "counted-incremental.can",
  );
  await countedService.getSymbols(countedDocument);
  const countedSafeSource = incrementalSource.replace(
    "value = value + 1;",
    "value = value + 12;",
  );
  const countedSafeColumn = incrementalSource.split("\n")[2].indexOf("1");
  updateDocumentContents(countedDocument, countedSafeSource, 2);
  countedService.recordDocumentChange({
    document: countedDocument,
    contentChanges: [
      {
        range: new Range(2, countedSafeColumn, 2, countedSafeColumn),
        text: "2",
      },
    ],
  });
  await countedService.getSymbols(countedDocument);
  assert.equal(
    countedPrepareCalls,
    1,
    "safe body edits should use the incremental tree",
  );
  const backslashSource = countedSafeSource.replace(
    "value = value + 12;",
    "value = value + 12\\;",
  );
  const backslashColumn = countedSafeSource.split("\n")[2].indexOf(";");
  updateDocumentContents(countedDocument, backslashSource, 3);
  countedService.recordDocumentChange({
    document: countedDocument,
    contentChanges: [
      { range: new Range(2, backslashColumn, 2, backslashColumn), text: "\\" },
    ],
  });
  await countedService.getSymbols(countedDocument);
  assert.equal(
    countedPrepareCalls,
    2,
    "backslash edits should fall back to the complete parser",
  );

  let boundaryPrepareCalls = 0;
  const boundaryParser = new CaplSymbolProvider();
  const boundaryService = new CaplDocumentModelService({
    async prepareDocumentSymbols(doc, token) {
      boundaryPrepareCalls++;
      return boundaryParser.prepareDocumentSymbols(doc, token);
    },
    provideDocumentSymbols(doc) {
      return boundaryParser.provideDocumentSymbols(doc);
    },
  });
  const boundarySource = `void boundaryFunction() {
  /x*
}
void afterBoundary() {
}`;
  const boundaryDocument = document(boundarySource, "boundary-incremental.can");
  await boundaryService.getSymbols(boundaryDocument);
  const boundaryChangedSource = boundarySource.replace("  /x*", "  /*");
  const boundaryColumn = boundarySource.split("\n")[1].indexOf("x");
  updateDocumentContents(boundaryDocument, boundaryChangedSource, 2);
  boundaryService.recordDocumentChange({
    document: boundaryDocument,
    contentChanges: [
      { range: new Range(1, boundaryColumn, 1, boundaryColumn + 1), text: "" },
    ],
  });
  await boundaryService.getSymbols(boundaryDocument);
  assert.equal(
    boundaryPrepareCalls,
    2,
    "deleting a separator that joins lexical markers must reparse",
  );

  let headerPrepareCalls = 0;
  const headerParser = new CaplSymbolProvider();
  const headerService = new CaplDocumentModelService({
    async prepareDocumentSymbols(doc, token) {
      headerPrepareCalls++;
      return headerParser.prepareDocumentSymbols(doc, token);
    },
    provideDocumentSymbols(doc) {
      return headerParser.provideDocumentSymbols(doc);
    },
  });
  const headerSource = `void headerFunction(
  int value
)
{
  value = 1;
}`;
  const headerDocument = document(headerSource, "header-incremental.can");
  await headerService.getSymbols(headerDocument);
  const changedHeaderSource = headerSource.replace("int value", "long value");
  updateDocumentContents(headerDocument, changedHeaderSource, 2);
  headerService.recordDocumentChange({
    document: headerDocument,
    contentChanges: [{ range: new Range(1, 2, 1, 5), text: "long" }],
  });
  const headerSymbols = await headerService.getSymbols(headerDocument);
  const fullyParsedHeaderSymbols =
    new CaplSymbolProvider().provideDocumentSymbols(
      document(changedHeaderSource, "header-incremental.can"),
    );
  assert.equal(
    headerPrepareCalls,
    2,
    "multiline callable headers must use the complete parser",
  );
  assert.deepEqual(
    headerSymbols.map(symbolSnapshot),
    fullyParsedHeaderSymbols.map(symbolSnapshot),
  );

  const successfulOutline =
    cancellationOutlineProvider.provideDocumentSymbols(incrementalDocument);
  const canceledSource = new vscodeMock.CancellationTokenSource();
  canceledSource.cancel();
  assert.equal(
    await cancellationOutlineProvider.provideDocumentSymbolsAsync(
      incrementalDocument,
      canceledSource.token,
    ),
    successfulOutline,
  );

  const initiallyCanceledOutlineProvider = new CaplOutlineProvider({
    async getSnapshot() {
      return undefined;
    },
    provideDocumentSymbols() {
      throw new Error("unexpected synchronous fallback");
    },
  });
  assert.equal(
    await initiallyCanceledOutlineProvider.provideDocumentSymbolsAsync(
      document("void firstLoad() {}", "outline-first-load.can"),
      { isCancellationRequested: true },
    ),
    undefined,
    "首次加载被取消不能发布可缓存的空大纲",
  );

  const outlineRaceDocument = document("void oldRace() {}", "outline-race.can");
  const newRaceDocument = document("void newRace() {}", "outline-race.can");
  const outlineRaceService = {
    async getSnapshot(doc) {
      const version = doc.version;
      const sourceSymbols = new CaplSymbolProvider().provideDocumentSymbols(
        doc,
      );
      doc.version++;
      return { version, symbols: sourceSymbols };
    },
    provideDocumentSymbols() {
      return new CaplSymbolProvider().provideDocumentSymbols(newRaceDocument);
    },
  };

  const outlineRaceProvider = new CaplOutlineProvider(outlineRaceService);
  assert.deepEqual(
    await outlineRaceProvider.provideDocumentSymbolsAsync(outlineRaceDocument, {
      isCancellationRequested: false,
    }),
    undefined,
    "a snapshot that becomes stale during await must not be cached as the new version",
  );
  const currentRaceOutline =
    outlineRaceProvider.provideDocumentSymbols(outlineRaceDocument);
  assert.equal(
    currentRaceOutline.find((group) => group.name === "Functions").children[0]
      .name,
    "newRace",
  );

  const navigationRaceDocument = document(
    `void oldNavigationTarget() {}
void navigationCaller() {
  oldNavigationTarget();
}`,
    "navigation-race.can",
  );
  const originalNavigationGetSnapshot = caplDocumentModelService.getSnapshot;
  let navigationRaceCalls = 0;
  caplDocumentModelService.getSnapshot = async function (doc, token) {
    const snapshot = await originalNavigationGetSnapshot.call(this, doc, token);
    if (doc === navigationRaceDocument && navigationRaceCalls++ === 0)
      doc.version++;
    return snapshot;
  };
  try {
    const navigationRaceResult =
      await new CaplNavigationProvider().provideDefinition(
        navigationRaceDocument,
        new Position(2, 4),
        { isCancellationRequested: false },
      );
    assert.equal(
      navigationRaceResult,
      undefined,
      "navigation must discard a snapshot that becomes stale before resolution",
    );
  } finally {
    delete caplDocumentModelService.getSnapshot;
  }

  let slowParseCalls = 0;
  let releaseSlowParse;
  let slowParserToken;
  const slowRawSymbols = new CaplSymbolProvider().provideDocumentSymbols(
    document(incrementalSource, "slow.can"),
  );
  const slowParser = {
    async prepareDocumentSymbols(_document, token) {
      slowParseCalls++;
      slowParserToken = token;
      if (slowParseCalls === 2)
        await new Promise((resolve) => {
          releaseSlowParse = resolve;
        });
      return true;
    },
    provideDocumentSymbols() {
      return slowRawSymbols;
    },
  };
  const slowService = new CaplDocumentModelService(slowParser);
  const slowDocument = document(incrementalSource, "slow.can");
  await slowService.getSymbols(slowDocument);
  const slowOutlineProvider = new CaplOutlineProvider(slowService);
  const slowSuccessfulOutline =
    slowOutlineProvider.provideDocumentSymbols(slowDocument);
  const slowChangedSource = incrementalSource.replace(
    "void stableFunction()",
    "void changedFunction()",
  );
  updateDocumentContents(slowDocument, slowChangedSource, 2);
  slowService.recordDocumentChange({
    document: slowDocument,
    contentChanges: [
      { range: new Range(0, 5, 0, 19), text: "changedFunction" },
    ],
  });
  const slowCancellation = new vscodeMock.CancellationTokenSource();
  const slowOutlineRequest = slowOutlineProvider.provideDocumentSymbolsAsync(
    slowDocument,
    slowCancellation.token,
  );
  await new Promise((resolve) => setImmediate(resolve));
  slowCancellation.cancel();
  assert.equal(await slowOutlineRequest, slowSuccessfulOutline);
  assert.equal(slowParseCalls, 2);
  assert.equal(
    slowParserToken.isCancellationRequested,
    true,
    "all canceled consumers should stop the shared parse",
  );
  releaseSlowParse();

  let sharedParseCalls = 0;
  let releaseSharedParse;
  let sharedParserToken;
  const sharedRawSymbols = new CaplSymbolProvider().provideDocumentSymbols(
    document(incrementalSource, "shared-cancel.can"),
  );
  const sharedParser = {
    async prepareDocumentSymbols(_document, token) {
      sharedParseCalls++;
      sharedParserToken = token;
      await new Promise((resolve) => {
        releaseSharedParse = resolve;
      });
      return true;
    },
    provideDocumentSymbols() {
      return sharedRawSymbols;
    },
  };
  const sharedService = new CaplDocumentModelService(sharedParser);
  const sharedDocument = document(incrementalSource, "shared-cancel.can");
  const firstConsumer = new vscodeMock.CancellationTokenSource();
  const secondConsumer = new vscodeMock.CancellationTokenSource();
  const firstRequest = sharedService.getSymbols(
    sharedDocument,
    firstConsumer.token,
  );
  const secondRequest = sharedService.getSymbols(
    sharedDocument,
    secondConsumer.token,
  );
  await new Promise((resolve) => setImmediate(resolve));
  firstConsumer.cancel();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    sharedParserToken.isCancellationRequested,
    false,
    "one active consumer must keep the shared parse alive",
  );
  releaseSharedParse();
  assert.equal(await firstRequest, undefined);
  assert.deepEqual(
    (await secondRequest).map(symbolSnapshot),
    sharedRawSymbols.map(symbolSnapshot),
  );
  assert.equal(
    sharedParseCalls,
    1,
    "concurrent consumers should share one parse task",
  );

  const appPath = path.join(mockRoot, "03_TestModule", "AppDiagSample.can");
  const wrongOverloadPath = path.join(
    mockRoot,
    "03_TestModule",
    "WrongOverload.cin",
  );
  const libPath = path.join(mockRoot, "02_Library", "05_UDS", "DiagTestLib.cin");
  const udsPath = path.join(mockRoot, "02_Library", "05_UDS", "UDS.cin");
  mockFiles.set(
    appPath,
    `includes {
  #include "WrongOverload.cin"
  #include "..\\02_Library\\05_UDS\\DiagTestLib.cin"
}
void Case()
{
  Programming_Session();
  DiagSequence(SessionReq_02, kSPRMIB, kPhy, kPositiveResp);
}`,
  );
  mockFiles.set(
    wrongOverloadPath,
    `void DiagSequence(byte reqIn[], byte exceptLen, int isSPRMIB, int isFunctionalReq, long acceptRespType)
{
}`,
  );
  mockFiles.set(
    libPath,
    `includes {
  #include "UDS.cin"
}

void DiagSequence(byte reqIn[], int isSPRMIB, int isFunctionalReq, long acceptRespType)
{
}

void Programming_Session()
{
  DiagSequence(SessionReq_02, kNoSPRMIB, kPhy, kPositiveResp);
}`,
  );
  mockFiles.set(
    udsPath,
    `variables {
  enum RespType {
    kPositiveResp = -1,
    kNoResp = 0
  };
}`,
  );

  const appDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(appPath),
  );
  const nav = new CaplNavigationProvider();
  const programmingLine = 6;
  const diagLine = 7;
  const programmingColumn = appDocument
    .lineAt(programmingLine)
    .text.indexOf("Programming_Session");
  const diagColumn = appDocument.lineAt(diagLine).text.indexOf("DiagSequence");
  const programmingDefinition = await nav.findDefinition(
    appDocument,
    new Position(programmingLine, programmingColumn),
    { isCancellationRequested: false },
  );
  const diagDefinition = await nav.findDefinition(
    appDocument,
    new Position(diagLine, diagColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    path.basename(programmingDefinition.uri.fsPath),
    "DiagTestLib.cin",
  );
  assert.equal(programmingDefinition.range.start.line, 8);
  assert.equal(path.basename(diagDefinition.uri.fsPath), "DiagTestLib.cin");
  assert.equal(diagDefinition.range.start.line, 4);
  const providedDiagDefinition = await nav.provideDefinition(
    appDocument,
    new Position(diagLine, diagColumn),
    { isCancellationRequested: false },
  );
  const providedDiagDefinitions = Array.isArray(providedDiagDefinition)
    ? providedDiagDefinition
    : [providedDiagDefinition];
  assert.equal(providedDiagDefinitions.length, 1);
  assert.equal(
    path.basename(providedDiagDefinitions[0].uri.fsPath),
    "DiagTestLib.cin",
  );
  assert.equal(providedDiagDefinitions[0].range.start.line, 4);

  const positiveRespColumn = appDocument
    .lineAt(diagLine)
    .text.indexOf("kPositiveResp");
  const positiveRespDefinition = await nav.findDefinition(
    appDocument,
    new Position(diagLine, positiveRespColumn),
    { isCancellationRequested: false },
  );
  assert.equal(path.basename(positiveRespDefinition.uri.fsPath), "UDS.cin");
  assert.equal(positiveRespDefinition.range.start.line, 2);

  const positiveRespRefs = await nav.findAllReferences(
    appDocument,
    new Position(diagLine, positiveRespColumn),
    { isCancellationRequested: false },
  );
  assert.equal(positiveRespRefs.searchedFiles, 3);
  assert.deepEqual(
    positiveRespRefs.matches.map((match) =>
      path.basename(match.location.uri.fsPath),
    ),
    ["UDS.cin", "DiagTestLib.cin", "AppDiagSample.can"],
  );
  const cachedPositiveRespRefs = await nav.findAllReferences(
    appDocument,
    new Position(diagLine, positiveRespColumn),
    { isCancellationRequested: false },
  );
  assert.equal(cachedPositiveRespRefs, positiveRespRefs);

  const sourcelessBuiltinPath = path.join(mockRoot, "SourcelessBuiltin.can");
  mockFiles.set(
    sourcelessBuiltinPath,
    `void UseBuiltin()
{
  testWaitForTimeout(1);
  // testWaitForTimeout(2);
  testwaitfortimeout(3);
}`,
  );
  const sourcelessBuiltinDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(sourcelessBuiltinPath),
  );
  const builtinPosition = new Position(
    2,
    sourcelessBuiltinDocument.lineAt(2).text.indexOf("testWaitForTimeout") + 4,
  );
  assert.equal(
    await nav.findDefinitions(sourcelessBuiltinDocument, builtinPosition, {
      isCancellationRequested: false,
    }),
    undefined,
  );
  const builtinReferences = await nav.findAllReferences(
    sourcelessBuiltinDocument,
    builtinPosition,
    { isCancellationRequested: false },
  );
  assert.equal(builtinReferences.unresolved, true);
  assert.deepEqual(
    builtinReferences.matches.map((match) => match.location.range.start.line),
    [2, 4],
  );

  const scopedPath = path.join(mockRoot, "Scoped.can");
  mockFiles.set(
    scopedPath,
    `int CheckRespCode(long acceptRespTpye, long actualRespType)
{
  long localValue;
  if(acceptRespTpye == actualRespType)
  {
    localValue = acceptRespTpye;
  }
}

int Other(long acceptRespTpye)
{
  return acceptRespTpye;
}`,
  );
  const scopedDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(scopedPath),
  );
  const parameterUseLine = 3;
  const parameterColumn = scopedDocument
    .lineAt(parameterUseLine)
    .text.indexOf("acceptRespTpye");
  const parameterDefinition = await nav.findDefinition(
    scopedDocument,
    new Position(parameterUseLine, parameterColumn),
    { isCancellationRequested: false },
  );
  assert.equal(parameterDefinition.range.start.line, 0);
  assert.equal(
    parameterDefinition.range.start.character,
    scopedDocument.lineAt(0).text.indexOf("acceptRespTpye"),
  );

  const collisionPath = path.join(mockRoot, "DeclarationNameCollision.can");
  mockFiles.set(
    collisionPath,
    `variables { int in; }
void UseIn(int in)
{
  in = 1;
}`,
  );
  const collisionDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(collisionPath),
  );
  const collisionUse = await nav.findDefinition(
    collisionDocument,
    new Position(3, collisionDocument.lineAt(3).text.indexOf("in")),
    { isCancellationRequested: false },
  );
  assert.equal(collisionUse.range.start.line, 1);
  assert.equal(
    collisionUse.range.start.character,
    collisionDocument.lineAt(1).text.lastIndexOf("in"),
    "the parameter definition must not resolve to the in inside int",
  );

  const parameterRefs = await nav.findAllReferences(
    scopedDocument,
    new Position(parameterUseLine, parameterColumn),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    parameterRefs.matches.map((match) => match.location.range.start.line),
    [0, 3, 5],
  );

  const localUseLine = 5;
  const localColumn = scopedDocument
    .lineAt(localUseLine)
    .text.indexOf("localValue");
  const localDefinition = await nav.findDefinition(
    scopedDocument,
    new Position(localUseLine, localColumn),
    { isCancellationRequested: false },
  );
  assert.equal(localDefinition.range.start.line, 2);

  const blockScopePath = path.join(mockRoot, "BlockScope.can");
  mockFiles.set(
    blockScopePath,
    `variables {
  int scopedIndex;
}
void CheckBlockScope()
{
  scopedIndex = 0;
  if(1)
  {
    int scopedIndex;
    scopedIndex++;
  }
  scopedIndex++;
  int afterBlock;
  afterBlock++;
}`,
  );

  const blockScopeDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(blockScopePath),
  );
  const innerIndexDefinition = await nav.findDefinition(
    blockScopeDocument,
    new Position(9, 4),
    { isCancellationRequested: false },
  );
  assert.equal(innerIndexDefinition.range.start.line, 8);
  const outerIndexDefinition = await nav.findDefinition(
    blockScopeDocument,
    new Position(11, 2),
    { isCancellationRequested: false },
  );
  assert.equal(outerIndexDefinition.range.start.line, 1);
  const afterBlockDefinition = await nav.findDefinition(
    blockScopeDocument,
    new Position(13, 2),
    { isCancellationRequested: false },
  );
  assert.equal(afterBlockDefinition.range.start.line, 12);
  const innerIndexReferences = await nav.findAllReferences(
    blockScopeDocument,
    new Position(9, 4),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    innerIndexReferences.matches.map(
      (match) => match.location.range.start.line,
    ),
    [8, 9],
  );

  const macroPath = path.join(mockRoot, "Macro.can");
  mockFiles.set(
    macroPath,
    `#define kLocalMacro 1
void UseMacro()
{
  write("%d", kLocalMacro);
}`,
  );
  const macroDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(macroPath),
  );
  const macroUseLine = 3;
  const macroColumn = macroDocument
    .lineAt(macroUseLine)
    .text.indexOf("kLocalMacro");
  const macroDefinition = await nav.findDefinition(
    macroDocument,
    new Position(macroUseLine, macroColumn),
    { isCancellationRequested: false },
  );
  assert.equal(macroDefinition.range.start.line, 0);

  const openedParentRoot = path.resolve("open-parent-context");
  const parentPath = path.join(openedParentRoot, "Parent.can");
  const childPath = path.join(openedParentRoot, "Child.cin");
  const siblingPath = path.join(openedParentRoot, "Sibling.cin");
  const otherParentPath = path.join(openedParentRoot, "OtherParent.can");
  const otherSiblingPath = path.join(openedParentRoot, "OtherSibling.cin");
  mockFiles.set(
    parentPath,
    `includes {
  #include "Child.cin"
  #include "Sibling.cin"
}`,
  );
  mockFiles.set(
    childPath,
    `void ChildCall()
{
  SharedFromParent();
}`,
  );
  mockFiles.set(
    siblingPath,
    `void SharedFromParent()
{
}`,
  );
  mockFiles.set(
    otherParentPath,
    `includes {
  #include "Child.cin"
  #include "OtherSibling.cin"
}`,
  );
  mockFiles.set(
    otherSiblingPath,
    `void SharedFromParent()
{
}`,
  );
  const parentDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(parentPath),
  );
  const childDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(childPath),
  );
  vscodeMock.window.tabGroups.all = [
    { tabs: [{ input: new TabInputText(parentDocument.uri) }] },
  ];
  const sharedCallColumn = childDocument
    .lineAt(2)
    .text.indexOf("SharedFromParent");
  const sharedDefinition = await nav.findDefinition(
    childDocument,
    new Position(2, sharedCallColumn),
    { isCancellationRequested: false },
  );
  assert.equal(path.basename(sharedDefinition.uri.fsPath), "Sibling.cin");
  const otherParentDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(otherParentPath),
  );
  vscodeMock.window.tabGroups.all = [
    { tabs: [{ input: new TabInputText(otherParentDocument.uri) }] },
  ];
  const otherSharedDefinition = await nav.findDefinition(
    childDocument,
    new Position(2, sharedCallColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    path.basename(otherSharedDefinition.uri.fsPath),
    "OtherSibling.cin",
  );
  vscodeMock.window.tabGroups.all = [];

  const overloadPath = path.join(mockRoot, "Overloads.can");
  mockFiles.set(
    overloadPath,
    `void Typed(byte value)
{
}
void Typed(int value)
{
}
void MissingCount(byte value)
{
}
void MissingCount(byte first, byte second)
{
}
void TestOverloads()
{
  byte input;
  Typed(input);
  Typed(1);
  MissingCount(1, 2, 3);
}`,
  );
  const overloadDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(overloadPath),
  );
  const typedCallLine = 15;
  const typedCallColumn = overloadDocument
    .lineAt(typedCallLine)
    .text.indexOf("Typed");
  const typedDefinitions = await nav.findDefinitions(
    overloadDocument,
    new Position(typedCallLine, typedCallColumn),
    { isCancellationRequested: false },
  );
  assert.equal(typedDefinitions.candidates.length, 1);
  assert.equal(typedDefinitions.candidates[0].range.start.line, 0);

  const shortBoolOverloadPath = path.join(mockRoot, "ShortBoolOverloads.can");
  mockFiles.set(
    shortBoolOverloadPath,
    `void PickPrimitive(short value)
{
}
void PickPrimitive(boolean value)
{
}
void PickPrimitive(int value)
{
}
void CallPrimitives()
{
  short s;
  boolean flag;
  PickPrimitive(s);
  PickPrimitive(flag);
}`,
  );
  const shortBoolDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(shortBoolOverloadPath),
  );
  const shortCallDefs = await nav.findDefinitions(
    shortBoolDocument,
    new Position(13, shortBoolDocument.lineAt(13).text.indexOf("PickPrimitive")),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    shortCallDefs.candidates.map((candidate) => candidate.range.start.line),
    [0],
    "short 实参应准确收窄到 short 重载",
  );
  const boolCallDefs = await nav.findDefinitions(
    shortBoolDocument,
    new Position(14, shortBoolDocument.lineAt(14).text.indexOf("PickPrimitive")),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    boolCallDefs.candidates.map((candidate) => candidate.range.start.line),
    [3],
    "boolean 实参应准确收窄到 boolean 重载",
  );

  const literalOverloadPath = path.join(mockRoot, "LiteralOverloads.can");
  mockFiles.set(
    literalOverloadPath,
    `void LiteralPick()
{
}
void LiteralPick(char text[])
{
}
void LiteralPick(char text[], int code)
{
}
void CallLiteralPicks()
{
  LiteralPick("");
  LiteralPick('x');
  LiteralPick("comma, bracket)");
  LiteralPick("escaped quote: \\\"", 12);
}`,
  );
  const literalOverloadDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(literalOverloadPath),
  );
  for (const [line, expectedDefinitionLine] of [
    [11, 3],
    [12, 3],
    [13, 3],
    [14, 6],
  ]) {
    const column = literalOverloadDocument
      .lineAt(line)
      .text.indexOf("LiteralPick");
    const result = await nav.findDefinitions(
      literalOverloadDocument,
      new Position(line, column),
      { isCancellationRequested: false },
    );
    assert.deepEqual(
      result.candidates.map((candidate) => candidate.range.start.line),
      [expectedDefinitionLine],
      "string and character literals must occupy their real argument slots",
    );
  }

  const ambiguousTypeLine = 16;
  const ambiguousTypeColumn = overloadDocument
    .lineAt(ambiguousTypeLine)
    .text.indexOf("Typed");
  const ambiguousTypeDefinitions = await nav.findDefinitions(
    overloadDocument,
    new Position(ambiguousTypeLine, ambiguousTypeColumn),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    ambiguousTypeDefinitions.candidates.map(
      (candidate) => candidate.range.start.line,
    ),
    [0, 3],
  );

  const missingCountLine = 17;
  const missingCountColumn = overloadDocument
    .lineAt(missingCountLine)
    .text.indexOf("MissingCount");
  const missingCountDefinitions = await nav.findDefinitions(
    overloadDocument,
    new Position(missingCountLine, missingCountColumn),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    missingCountDefinitions.candidates.map(
      (candidate) => candidate.range.start.line,
    ),
    [6, 9],
  );
  assert.equal(
    await nav.findDefinition(
      overloadDocument,
      new Position(missingCountLine, missingCountColumn),
      { isCancellationRequested: false },
    ),
    undefined,
  );
  assert.equal(
    await nav.findAllReferences(
      overloadDocument,
      new Position(missingCountLine, missingCountColumn),
      { isCancellationRequested: false },
    ),
    undefined,
  );
  const selectedReferences = await nav.findAllReferences(
    overloadDocument,
    new Position(missingCountLine, missingCountColumn),
    { isCancellationRequested: false },
    missingCountDefinitions.candidates[0],
  );
  assert.deepEqual(
    selectedReferences.matches.map((match) => match.location.range.start.line),
    [6, 17],
  );

  const shadowedTypePath = path.join(mockRoot, "ShadowedTypes.can");
  mockFiles.set(
    shadowedTypePath,
    `variables {
  int sharedValue;
}
void Choose(byte value)
{
}
void Choose(int value)
{
}
void TestShadowedType()
{
  byte sharedValue;
  Choose(sharedValue);
}`,
  );
  const shadowedTypeDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(shadowedTypePath),
  );
  const shadowedCallColumn = shadowedTypeDocument
    .lineAt(12)
    .text.indexOf("Choose");
  const shadowedTypeDefinitions = await nav.findDefinitions(
    shadowedTypeDocument,
    new Position(12, shadowedCallColumn),
    { isCancellationRequested: false },
  );
  assert.deepEqual(
    shadowedTypeDefinitions.candidates.map(
      (candidate) => candidate.range.start.line,
    ),
    [3],
  );

  const fallbackRoot = path.resolve("fallback-context");
  const fallbackCallPath = path.join(
    fallbackRoot,
    "01_Module",
    "FallbackCall.can",
  );
  const fallbackDefinitionPath = path.join(
    fallbackRoot,
    "02_Library",
    "FallbackDefinition.cin",
  );
  mockFiles.set(
    fallbackCallPath,
    `void TestFallback()
{
  ProjectFallback(1);
}`,
  );
  mockFiles.set(
    fallbackDefinitionPath,
    `void ProjectFallback(int value)
{
}`,
  );
  const fallbackCallDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(fallbackCallPath),
  );
  const fallbackCallColumn = fallbackCallDocument
    .lineAt(2)
    .text.indexOf("ProjectFallback");
  const fallbackDefinitions = await nav.findDefinitions(
    fallbackCallDocument,
    new Position(2, fallbackCallColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    path.basename(fallbackDefinitions.candidates[0].uri.fsPath),
    "FallbackDefinition.cin",
  );
  const fallbackReferences = await nav.findAllReferences(
    fallbackCallDocument,
    new Position(2, fallbackCallColumn),
    { isCancellationRequested: false },
    fallbackDefinitions.candidates[0],
  );
  assert.deepEqual(
    fallbackReferences.matches.map((match) =>
      path.basename(match.location.uri.fsPath),
    ),
    ["FallbackDefinition.cin", "FallbackCall.can"],
  );

  const externalIncludePath = path.resolve(
    "external-library",
    "ExternalSymbols.cin",
  );
  const externalCallerPath = path.join(mockRoot, "ExternalCaller.can");
  mockFiles.set(
    externalIncludePath,
    `variables {
  int externalSymbol;
}
void UseExternalSymbol()
{
  externalSymbol++;
}`,
  );
  mockFiles.set(
    externalCallerPath,
    `includes {
  #include "${externalIncludePath}"
}
void CallExternalSymbol()
{
  externalSymbol++;
}`,
  );

  const externalCallerDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(externalCallerPath),
  );
  const externalUseColumn = externalCallerDocument
    .lineAt(5)
    .text.indexOf("externalSymbol");
  const externalDefinition = await nav.findDefinition(
    externalCallerDocument,
    new Position(5, externalUseColumn),
    { isCancellationRequested: false },
  );
  assert.equal(
    path.basename(externalDefinition.uri.fsPath),
    "ExternalSymbols.cin",
  );
  const externalReferences = await nav.findAllReferences(
    externalCallerDocument,
    new Position(5, externalUseColumn),
    { isCancellationRequested: false },
    externalDefinition,
  );
  assert.deepEqual(
    externalReferences.matches.map((match) =>
      path.basename(match.location.uri.fsPath),
    ),
    ["ExternalSymbols.cin", "ExternalSymbols.cin", "ExternalCaller.can"],
  );

  const cancellationPath = path.resolve("cancel-context", "Cancellation.can");
  mockFiles.set(
    cancellationPath,
    `variables {\n  int CancelTarget;\n}\n${Array.from({ length: 500 }, () => "CancelTarget++;").join("\n")}`,
  );
  const cancellationDocument = await vscodeMock.workspace.openTextDocument(
    vscodeMock.Uri.file(cancellationPath),
  );
  const cancellationDefinition = await nav.findDefinition(
    cancellationDocument,
    new Position(1, 6),
    { isCancellationRequested: false },
  );
  let cancellationRequested = false;
  const cancellationToken = {
    get isCancellationRequested() {
      return cancellationRequested;
    },
  };
  const cancellationSearch = nav.findAllReferences(
    cancellationDocument,
    new Position(3, 0),
    cancellationToken,
    cancellationDefinition,
  );
  setImmediate(() => {
    cancellationRequested = true;
  });
  assert.equal(await cancellationSearch, undefined);

  await require("./navigation-regression")({
    vscode: vscodeMock,
    document,
    mockFiles,
    settings,
    watchers,
    workspaceEvents,
  });
  await require("./tree-refresh")({
    vscode: vscodeMock,
    document,
    settings,
    workspaceEvents,
  });
  await require("./integrated-refresh")({
    vscode: vscodeMock,
    document,
    mockFiles,
    settings,
    workspaceEvents,
  });
  console.log("CAPL parser smoke tests passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
