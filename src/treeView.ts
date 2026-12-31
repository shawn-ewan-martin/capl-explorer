import * as vscode from "vscode";
import { IntervalIndex } from "./intervalIndex";
import {
  CATEGORY_LABEL,
  CATEGORY_ORDER,
  CaplSymbolEntry,
  TopCategory,
  collectCaplSymbolEntries,
  isCommentedSymbol,
  parseSymbolDetail,
  stableCallableDetail,
} from "./caplSymbolData";

export { CATEGORY_LABEL } from "./caplSymbolData";

type TopNode = CategoryNode | GroupNode | FunctionItem | IncludeItem;
type ProblemSeverity = "error" | "warning" | null;
interface ProblemDecoration {
  severity: ProblemSeverity;
  count: number;
  container: boolean;
}

interface TreeExpansionState {
  readonly categories: Map<TopCategory, boolean>;
  readonly groups: Map<string, boolean>;
  readonly categoryIds: Map<TopCategory, string | undefined>;
  readonly groupIds: Map<string, string | undefined>;
  readonly leafIds: Map<string, string[]>;
  readonly selectedId: string | undefined;
}

const DECORATION_SCHEME = "caplexplorer-problem";

function folderIcon(open: boolean): vscode.ThemeIcon {
  return new vscode.ThemeIcon(open ? "folder-opened" : "folder");
}

const CATEGORY_ICON: Record<TopCategory, string> = {
  includes: "file-code",
  variables: "symbol-variable",
  system: "gear",
  valueObjects: "symbol-field",
  can: "radio-tower",
  diagnostics: "bug",
  mapWindow: "map",
  testSupport: "tools",
  functions: "symbol-method",
  testFunctions: "wrench",
  testCases: "beaker",
  testControl: "remote",
};

const CATEGORY_COLOR: Record<TopCategory, vscode.ThemeColor> = {
  includes: new vscode.ThemeColor("caplexplorer.color.includes"),
  variables: new vscode.ThemeColor("caplexplorer.color.variables"),
  system: new vscode.ThemeColor("caplexplorer.color.system"),
  valueObjects: new vscode.ThemeColor("caplexplorer.color.valueObjects"),
  can: new vscode.ThemeColor("caplexplorer.color.can"),
  diagnostics: new vscode.ThemeColor("caplexplorer.color.diagnostics"),
  mapWindow: new vscode.ThemeColor("caplexplorer.color.mapWindow"),
  testSupport: new vscode.ThemeColor("caplexplorer.color.testSupport"),
  functions: new vscode.ThemeColor("caplexplorer.color.functions"),
  testFunctions: new vscode.ThemeColor("caplexplorer.color.testFunctions"),
  testCases: new vscode.ThemeColor("caplexplorer.color.testCases"),
  testControl: new vscode.ThemeColor("caplexplorer.color.testControl"),
};

function colorForProblem(severity: ProblemSeverity): vscode.ThemeColor | null {
  if (severity === "error")
    return new vscode.ThemeColor("problemsErrorIcon.foreground");
  if (severity === "warning")
    return new vscode.ThemeColor("problemsWarningIcon.foreground");
  return null;
}

function decorationUri(key: string): vscode.Uri {
  return vscode.Uri.parse(`${DECORATION_SCHEME}:${encodeURIComponent(key)}`);
}

function decorationBadge(count: number, container: boolean): string {
  if (container) return "●";
  return count > 99 ? "99" : String(count);
}

const DEFAULT_COLLAPSED: TopCategory[] = ["variables"];

const DEFAULT_GROUP_COLLAPSED: TopCategory[] = [
  "includes",
  "variables",
  "system",
  "valueObjects",
  "can",
  "diagnostics",
  "mapWindow",
  "testSupport",
  "functions",
  "testFunctions",
  "testCases",
  "testControl",
];

function iconForSymbol(
  s: vscode.DocumentSymbol,
  category: TopCategory,
): vscode.ThemeIcon {
  const color = isCommentedSymbol(s)
    ? new vscode.ThemeColor("disabledForeground")
    : CATEGORY_COLOR[category];
  const { kind } = parseSymbolDetail(s.detail);
  if (kind === "event") return new vscode.ThemeIcon("zap", color);
  if (kind === "testcase") return new vscode.ThemeIcon("beaker", color);
  if (kind === "testfunction") return new vscode.ThemeIcon("tools", color);
  if (kind === "enum") return new vscode.ThemeIcon("symbol-enum", color);
  if (kind === "struct") return new vscode.ThemeIcon("symbol-struct", color);
  if (kind === "variable")
    return new vscode.ThemeIcon("symbol-variable", color);
  if (kind === "include") return new vscode.ThemeIcon("file-code", color);
  return new vscode.ThemeIcon("symbol-method", color);
}

export class IncludeItem extends vscode.TreeItem {
  public readonly range: vscode.Range;
  public readonly includePath: string;
  public readonly commented: boolean;
  public problemSeverity: ProblemSeverity;
  public problemCount: number;
  constructor(
    public readonly symbol: vscode.DocumentSymbol,
    public readonly uri: vscode.Uri,
    public readonly displayDetail: string,
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ) {
    super(symbol.name, vscode.TreeItemCollapsibleState.None);
    this.id = `${uri.fsPath}::inc::${symbol.selectionRange.start.line}:${symbol.selectionRange.start.character}`;
    this.resourceUri = decorationUri(this.id);
    this.range = symbol.selectionRange;
    const { type } = parseSymbolDetail(symbol.detail);
    this.commented = isCommentedSymbol(symbol);
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.contextValue = "caplexplorer.includeItem";
    this.command = {
      command: "caplexplorer.goto",
      title: vscode.l10n.t("Go to Symbol"),
      arguments: [this],
    };
    this.includePath = type || "";
    this.applyDisplay();
    this.applyIcon();
  }

  applyDisplay() {
    const showLine = vscode.workspace
      .getConfiguration("caplexplorer")
      .get<boolean>("showLineNumber", true);
    this.label = this.symbol.name;
    const parts: string[] = [];
    if (isCommentedSymbol(this.symbol)) parts.push(vscode.l10n.t("commented"));
    if (this.displayDetail) parts.push(this.displayDetail);
    if (showLine) parts.push(`L${this.range.start.line + 1}`);
    this.description = parts.join(" · ");
    const md = new vscode.MarkdownString();
    if (this.includePath) {
      md.appendCodeblock('#include "' + this.includePath + '"', "capl");
    } else {
      md.appendCodeblock(this.symbol.name, "capl");
    }
    this.tooltip = md;
  }

  applyDiagnostics(
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ): boolean {
    if (
      this.problemSeverity === problemSeverity &&
      this.problemCount === problemCount
    )
      return false;
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.applyIcon();
    return true;
  }

  private applyIcon() {
    const color = isCommentedSymbol(this.symbol)
      ? new vscode.ThemeColor("disabledForeground")
      : CATEGORY_COLOR.includes;
    this.iconPath = new vscode.ThemeIcon("file-code", color);
  }
}

export class FunctionItem extends vscode.TreeItem {
  public readonly type: string;
  public readonly commented: boolean;
  public problemSeverity: ProblemSeverity;
  public problemCount: number;
  constructor(
    public readonly symbol: vscode.DocumentSymbol,
    public readonly range: vscode.Range,
    public readonly category: TopCategory,
    public readonly group: string | null,
    public readonly uri: vscode.Uri,
    public readonly originalLine: string,
    public readonly displayName: string,
    public readonly displayDetail: string,
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ) {
    super(displayName, vscode.TreeItemCollapsibleState.None);
    this.id = `${uri.fsPath}::${category}::${group ?? "_"}::${range.start.line}:${range.start.character}`;
    this.resourceUri = decorationUri(this.id);
    this.contextValue = "caplexplorer.functionItem";
    this.type = displayDetail;
    this.commented = isCommentedSymbol(symbol);
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.applyDisplay();
    this.applyIcon();
    this.command = {
      command: "caplexplorer.goto",
      title: vscode.l10n.t("Go to Symbol"),
      arguments: [this],
    };
  }

  applyDisplay() {
    const showLine = vscode.workspace
      .getConfiguration("caplexplorer")
      .get<boolean>("showLineNumber", true);
    const parts: string[] = [];
    if (this.commented) parts.push(vscode.l10n.t("commented"));
    if (this.type) parts.push(this.type);
    if (showLine) parts.push(`L${this.range.start.line + 1}`);
    this.label = this.displayName;
    this.description = parts.join(" · ");
    this.tooltip = this.buildTooltip();
  }

  private buildTooltip(): vscode.MarkdownString {
    const md = new vscode.MarkdownString();
    const code = (this.originalLine || this.symbol.name).trim();
    md.appendCodeblock(code, "capl");
    return md;
  }

  applyDiagnostics(
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ): boolean {
    if (
      this.problemSeverity === problemSeverity &&
      this.problemCount === problemCount
    )
      return false;
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.applyIcon();
    return true;
  }

  private applyIcon() {
    this.iconPath = iconForSymbol(this.symbol, this.category);
  }
}

export class CategoryNode extends vscode.TreeItem {
  private static programmaticStateVersion = 0;
  public hasGroups = false;
  private baseId: string;
  public problemCount: number;
  constructor(
    public readonly category: TopCategory,
    public children: TopNode[],
    count: number,
    docUri: vscode.Uri,
    public problemSeverity: ProblemSeverity,
    problemCount: number,
  ) {
    super(CATEGORY_LABEL[category]);
    this.baseId = `${docUri.fsPath}::cat::${category}`;
    this.id = this.baseId;
    this.resourceUri = decorationUri(this.baseId);
    this.problemCount = problemCount;
    this.description = String(count);
    this.applyIcon();
    this.contextValue = "caplexplorer.category";
  }

  applyDiagnostics(
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ): boolean {
    if (
      this.problemSeverity === problemSeverity &&
      this.problemCount === problemCount
    )
      return false;
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.applyIcon();
    return true;
  }

  private applyIcon() {
    this.iconPath = new vscode.ThemeIcon(
      CATEGORY_ICON[this.category],
      CATEGORY_COLOR[this.category],
    );
  }

  updateGroupsContext() {
    if (!this.hasGroups) {
      this.contextValue = "caplexplorer.category";
      return;
    }
    const anyGroupExpanded = this.children.some(
      (c): c is GroupNode =>
        c instanceof GroupNode &&
        c.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
    );
    this.contextValue = anyGroupExpanded
      ? "caplexplorer.categoryGroupsExpanded"
      : "caplexplorer.categoryGroupsCollapsed";
  }

  setExpanded(expanded: boolean, resetViewState = false) {
    this.collapsibleState = expanded
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    const stateId = this.baseId + "::" + (expanded ? "e" : "c");
    this.id = resetViewState
      ? stateId + "::" + ++CategoryNode.programmaticStateVersion
      : stateId;
    this.updateGroupsContext();
  }

  syncManualState(expanded: boolean) {
    this.collapsibleState = expanded
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
  }
}

export class GroupNode extends vscode.TreeItem {
  private static programmaticStateVersion = 0;
  public firstLine: number;
  private baseId: string;
  public category: TopCategory;
  public problemSeverity: ProblemSeverity;
  public problemCount: number;
  constructor(
    public readonly groupName: string,
    public children: FunctionItem[],
    docUri: vscode.Uri,
    category: TopCategory,
    expanded: boolean,
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ) {
    super(
      groupName,
      expanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed,
    );
    this.category = category;
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.baseId = `${docUri.fsPath}::grp::${category}::${groupName}`;
    this.id = this.baseId + "::" + (expanded ? "e" : "c");
    this.resourceUri = decorationUri(this.baseId);
    this.description = String(children.length);
    this.iconPath = folderIcon(expanded);
    this.contextValue = "caplexplorer.group";
    this.firstLine =
      children.length > 0
        ? children[0].range.start.line
        : Number.MAX_SAFE_INTEGER;
  }

  setExpanded(expanded: boolean) {
    this.collapsibleState = expanded
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    this.id =
      this.baseId +
      "::" +
      (expanded ? "e" : "c") +
      "::" +
      ++GroupNode.programmaticStateVersion;
    this.iconPath = folderIcon(expanded);
  }

  syncManualState(expanded: boolean) {
    this.collapsibleState = expanded
      ? vscode.TreeItemCollapsibleState.Expanded
      : vscode.TreeItemCollapsibleState.Collapsed;
    this.iconPath = folderIcon(expanded);
  }

  applyDiagnostics(
    problemSeverity: ProblemSeverity,
    problemCount: number,
  ): boolean {
    if (
      this.problemSeverity === problemSeverity &&
      this.problemCount === problemCount
    )
      return false;
    this.problemSeverity = problemSeverity;
    this.problemCount = problemCount;
    this.iconPath = folderIcon(
      this.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
    );
    return true;
  }
}

export type TreeNode = CategoryNode | GroupNode | FunctionItem | IncludeItem;

export class FunctionTreeProvider
  implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable
{
  private _onDidChange = new vscode.EventEmitter<TreeNode | undefined>();
  readonly onDidChangeTreeData = this._onDidChange.event;
  private _onDidChangeFileDecorations = new vscode.EventEmitter<
    vscode.Uri | vscode.Uri[] | undefined
  >();
  readonly onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;
  private categories: CategoryNode[] = [];
  private lastDocument: vscode.TextDocument | null = null;
  private lastDiagnostics: readonly vscode.Diagnostic[] = [];
  private problemDecorations = new Map<string, ProblemDecoration>();
  private selectedLeaf: FunctionItem | IncludeItem | null = null;
  private rememberedStates = new Map<string, TreeExpansionState>();
  private updateVersion = 0;
  dispose() {
    this._onDidChange.dispose();
    this._onDidChangeFileDecorations.dispose();
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (!this.showDiagnostics()) return undefined;
    const key = uri.toString();
    const decoration = this.problemDecorations.get(key);
    if (!decoration || decoration.count <= 0 || !decoration.severity)
      return undefined;
    return new vscode.FileDecoration(
      decorationBadge(decoration.count, decoration.container),
      decoration.severity === "error"
        ? vscode.l10n.t("Errors: {0}", decoration.count)
        : vscode.l10n.t("Warnings: {0}", decoration.count),
      this.selectedLeaf?.resourceUri?.toString() === key
        ? undefined
        : (colorForProblem(decoration.severity) ?? undefined),
    );
  }

  collectAllLeaves(): (FunctionItem | IncludeItem)[] {
    const out: (FunctionItem | IncludeItem)[] = [];
    for (const cat of this.categories) {
      for (const child of cat.children) {
        if (child instanceof GroupNode) {
          for (const leaf of child.children) out.push(leaf);
        } else if (
          child instanceof FunctionItem ||
          child instanceof IncludeItem
        ) {
          out.push(child);
        }
      }
    }
    return out;
  }

  getSelectedLeaf(): FunctionItem | IncludeItem | null {
    return this.selectedLeaf;
  }

  rememberCurrentState(): void {
    if (!this.lastDocument) return;
    const categories = new Map<TopCategory, boolean>();
    const groups = new Map<string, boolean>();
    const categoryIds = new Map<TopCategory, string | undefined>();
    const groupIds = new Map<string, string | undefined>();
    const leafIds = new Map<string, string[]>();
    for (const category of this.categories) {
      categories.set(
        category.category,
        category.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
      );
      categoryIds.set(category.category, category.id);
      for (const child of category.children) {
        if (child instanceof GroupNode) {
          const key = this.groupStateKey(category.category, child.groupName);
          groups.set(
            key,
            child.collapsibleState === vscode.TreeItemCollapsibleState.Expanded,
          );
          groupIds.set(key, child.id);
          for (const leaf of child.children) this.rememberLeafId(leafIds, leaf);
        } else if (
          child instanceof FunctionItem ||
          child instanceof IncludeItem
        ) {
          this.rememberLeafId(leafIds, child);
        }
      }
    }
    const key = this.lastDocument.uri.toString();
    this.rememberedStates.delete(key);
    this.rememberedStates.set(key, {
      categories,
      groups,
      categoryIds,
      groupIds,
      leafIds,
      selectedId: this.selectedLeaf?.id,
    });
    while (this.rememberedStates.size > 32)
      this.rememberedStates.delete(this.rememberedStates.keys().next().value!);
  }

  private rememberLeafId(
    leafIds: Map<string, string[]>,
    leaf: FunctionItem | IncludeItem,
  ): void {
    const key = this.leafStateKey(leaf);
    const ids = leafIds.get(key) ?? [];
    if (leaf.id) ids.push(leaf.id);
    leafIds.set(key, ids);
  }

  setSelected(node?: TreeNode): void {
    const requested =
      node instanceof FunctionItem || node instanceof IncludeItem
        ? node
        : undefined;
    const next = requested ? this.findNodeById(requested.id) : undefined;
    const selected =
      next instanceof FunctionItem || next instanceof IncludeItem ? next : null;
    if (selected === this.selectedLeaf) return;
    const changed = [this.selectedLeaf, selected].filter(
      (item): item is FunctionItem | IncludeItem => !!item,
    );
    this.selectedLeaf = selected;
    const uris = changed
      .map((item) => item.resourceUri)
      .filter((uri): uri is vscode.Uri => !!uri);
    if (uris.length) this._onDidChangeFileDecorations.fire(uris);
  }

  private lineIndex: {
    start: number;
    end: number;
    leaf: FunctionItem | IncludeItem;
  }[] = [];
  private intervals = new IntervalIndex<(typeof this.lineIndex)[number]>(
    [],
    (entry) => entry.start,
    (entry) => entry.end,
  );

  private rebuildLineIndex() {
    const leaves = this.collectAllLeaves();
    this.lineIndex = leaves
      .map((l) => ({
        start: l.symbol.range.start.line,
        end: l.symbol.range.end.line,
        leaf: l,
      }))
      .sort((a, b) => a.start - b.start);
    this.intervals = new IntervalIndex(
      this.lineIndex,
      (entry) => entry.start,
      (entry) => entry.end,
    );
  }

  findLeafAtLine(line: number): FunctionItem | IncludeItem | null {
    let best: {
      start: number;
      end: number;
      leaf: FunctionItem | IncludeItem;
    } | null = null;
    for (const entry of this.intervals.containing(line)) {
      if (entry.start > line) break;
      if (line > entry.end) continue;
      if (
        !best ||
        entry.end - entry.start < best.end - best.start ||
        (entry.end - entry.start === best.end - best.start &&
          entry.start > best.start)
      ) {
        best = entry;
      }
    }
    return best?.leaf ?? null;
  }

  getTreeItem(el: TreeNode): vscode.TreeItem {
    return el;
  }
  getChildren(el?: TreeNode): TreeNode[] {
    if (!el) return this.categories;
    if (el instanceof CategoryNode) return el.children;
    if (el instanceof GroupNode) return el.children;
    return [];
  }

  findNodeById(id: string | undefined): TreeNode | undefined {
    if (!id) return undefined;
    for (const category of this.categories) {
      if (category.id === id) return category;
      for (const child of category.children) {
        if (child.id === id) return child;
        if (child instanceof GroupNode) {
          const leaf = child.children.find((item) => item.id === id);
          if (leaf) return leaf;
        }
      }
    }
    return undefined;
  }

  findEquivalentNode(node: TreeNode): TreeNode | undefined {
    const exact = this.findNodeById(node.id);
    if (exact) return exact;
    if (node instanceof CategoryNode) {
      return this.categories.find(
        (category) => category.category === node.category,
      );
    }
    if (node instanceof GroupNode) {
      return this.categories
        .flatMap((category) => category.children)
        .find(
          (child) =>
            child instanceof GroupNode &&
            child.category === node.category &&
            child.groupName === node.groupName,
        );
    }
    if (node instanceof FunctionItem || node instanceof IncludeItem) {
      const sameKey = this.collectAllLeaves().filter(
        (leaf) => this.leafStateKey(leaf) === this.leafStateKey(node),
      );
      if (sameKey.length === 1) return sameKey[0];
      return (
        sameKey.find(
          (leaf) =>
            leaf.range.start.line === node.range.start.line &&
            leaf.range.start.character === node.range.start.character,
        ) ??
        sameKey.find(
          (leaf) => leaf.range.start.line === node.range.start.line,
        ) ??
        sameKey[0]
      );
    }
    return undefined;
  }

  getParent(el: TreeNode): TreeNode | undefined {
    if (el instanceof CategoryNode) return undefined;
    for (const cat of this.categories) {
      if (el instanceof GroupNode && cat.children.includes(el)) return cat;
      for (const child of cat.children) {
        if (
          child instanceof GroupNode &&
          child.children.includes(el as FunctionItem)
        ) {
          return child;
        }
        if (child === el) return cat;
      }
    }
    return undefined;
  }

  isNodeVisible(el: TreeNode): boolean {
    let parent = this.getParent(el);
    while (parent) {
      if (parent.collapsibleState === vscode.TreeItemCollapsibleState.Collapsed)
        return false;
      parent = this.getParent(parent);
    }
    return true;
  }

  update(
    document: vscode.TextDocument,
    symbols: vscode.DocumentSymbol[],
    preserveState = false,
  ): FunctionItem[] {
    const previous =
      preserveState &&
      this.lastDocument?.uri.toString() === document.uri.toString()
        ? this.categories
        : undefined;
    const remembered =
      preserveState && !previous
        ? this.rememberedStates.get(document.uri.toString())
        : undefined;
    const oldSelectedId = this.selectedLeaf?.id;
    this.selectedLeaf = null;
    this.lastDocument = document;
    this.lastDiagnostics = this.showDiagnostics()
      ? vscode.languages.getDiagnostics(document.uri)
      : [];
    this.problemDecorations.clear();
    this.categories = this.buildTree(document, symbols);
    const added = previous ? this.restoreRefreshState(previous) : [];
    if (remembered) {
      this.restoreDocumentState(remembered);
      this.rememberedStates.delete(document.uri.toString());
    }
    const selectedId = remembered?.selectedId ?? oldSelectedId;
    this.selectedLeaf = selectedId
      ? (this.collectAllLeaves().find((leaf) => leaf.id === selectedId) ?? null)
      : null;
    this.rebuildLineIndex();
    this._onDidChange.fire(undefined);
    this._onDidChangeFileDecorations.fire(undefined);
    return added;
  }

  private groupStateKey(category: TopCategory, groupName: string): string {
    return `${category}\u0000${groupName}`;
  }

  private leafStateKey(leaf: FunctionItem | IncludeItem): string {
    return JSON.stringify([
      leaf instanceof FunctionItem ? leaf.category : "includes",
      leaf instanceof FunctionItem ? leaf.group : null,
      leaf.symbol.kind,
      leaf.symbol.name,
      leaf instanceof FunctionItem
        ? stableCallableDetail(leaf.type)
        : leaf.includePath,
      isCommentedSymbol(leaf.symbol),
    ]);
  }

  private restoreDocumentState(state: TreeExpansionState): void {
    const usedLeafIds = new Set<string>();
    const unmatchedLeaves: (FunctionItem | IncludeItem)[] = [];
    for (const category of this.categories) {
      const categoryExpanded = state.categories.get(category.category);
      if (categoryExpanded !== undefined)
        category.syncManualState(categoryExpanded);
      const categoryId = state.categoryIds.get(category.category);
      if (categoryId) category.id = categoryId;
      for (const child of category.children) {
        if (child instanceof GroupNode) {
          const key = this.groupStateKey(category.category, child.groupName);
          const groupExpanded = state.groups.get(key);
          if (groupExpanded !== undefined) child.syncManualState(groupExpanded);
          const groupId = state.groupIds.get(key);
          if (groupId) child.id = groupId;
          for (const leaf of child.children) {
            if (this.restoreLeafId(state.leafIds, leaf, usedLeafIds)) continue;
            unmatchedLeaves.push(leaf);
          }
        } else if (
          child instanceof FunctionItem ||
          child instanceof IncludeItem
        ) {
          if (!this.restoreLeafId(state.leafIds, child, usedLeafIds)) {
            unmatchedLeaves.push(child);
          }
        }
      }
      category.updateGroupsContext();
    }
    let allocatedUpdateVersion = false;
    for (const leaf of unmatchedLeaves) {
      let id = leaf.id ?? "";
      if (usedLeafIds.has(id)) {
        if (!allocatedUpdateVersion) {
          this.updateVersion++;
          allocatedUpdateVersion = true;
        }
        let candidate = `${id}::update::${this.updateVersion}`;
        while (usedLeafIds.has(candidate)) {
          this.updateVersion++;
          candidate = `${id}::update::${this.updateVersion}`;
        }
        id = candidate;
        leaf.id = id;
        leaf.resourceUri = decorationUri(id);
      }
      usedLeafIds.add(id);
    }
    this.problemDecorations.clear();
    for (const category of this.categories) {
      for (const child of category.children) {
        if (child instanceof GroupNode) {
          for (const leaf of child.children) {
            this.setProblemDecoration(leaf, false);
          }
          this.setProblemDecoration(child, true);
        } else if (
          child instanceof FunctionItem ||
          child instanceof IncludeItem
        ) {
          this.setProblemDecoration(child, false);
        }
      }
      this.setProblemDecoration(category, true);
    }
  }

  private restoreLeafId(
    leafIds: Map<string, string[]>,
    leaf: FunctionItem | IncludeItem,
    usedLeafIds: Set<string>,
  ): boolean {
    const ids = leafIds.get(this.leafStateKey(leaf));
    const id = ids?.shift();
    if (!id || usedLeafIds.has(id)) return false;
    leaf.id = id;
    leaf.resourceUri = decorationUri(id);
    usedLeafIds.add(id);
    return true;
  }

  private restoreRefreshState(previous: CategoryNode[]): FunctionItem[] {
    const expanded = vscode.TreeItemCollapsibleState.Expanded;
    const oldCategories = new Map(previous.map((cat) => [cat.category, cat]));
    const oldLeaves = new Map<string, (FunctionItem | IncludeItem)[]>();
    for (const cat of previous) {
      for (const child of cat.children) {
        for (const leaf of child instanceof GroupNode
          ? child.children
          : [child]) {
          if (!(leaf instanceof FunctionItem || leaf instanceof IncludeItem))
            continue;
          const key = this.leafStateKey(leaf);
          const matches = oldLeaves.get(key) ?? [];
          matches.push(leaf);
          oldLeaves.set(key, matches);
        }
      }
    }
    const added: FunctionItem[] = [];
    const matches = new Map<
      FunctionItem | IncludeItem,
      FunctionItem | IncludeItem
    >();
    const unmatched: (FunctionItem | IncludeItem)[] = [];
    for (const leaf of this.collectAllLeaves()) {
      const old = oldLeaves.get(this.leafStateKey(leaf))?.shift();
      if (old) matches.set(leaf, old);
      else unmatched.push(leaf);
    }
    const family = (leaf: FunctionItem | IncludeItem) =>
      JSON.stringify([
        leaf instanceof FunctionItem ? leaf.category : "includes",
        leaf instanceof FunctionItem ? leaf.group : null,
        leaf.symbol.kind,
        leaf.symbol.name,
        isCommentedSymbol(leaf.symbol),
      ]);
    const groupFamilies = (leaves: (FunctionItem | IncludeItem)[]) => {
      const result = new Map<string, (FunctionItem | IncludeItem)[]>();
      for (const leaf of leaves) {
        const key = family(leaf);
        const values = result.get(key) ?? [];
        values.push(leaf);
        result.set(key, values);
      }
      return result;
    };
    const remainingOld = groupFamilies([...oldLeaves.values()].flat());
    const remainingNew = groupFamilies(unmatched);
    for (const leaf of unmatched) {
      const key = family(leaf);
      const candidates = remainingOld.get(key) ?? [];
      if (candidates.length === 1 && remainingNew.get(key)?.length === 1)
        matches.set(leaf, candidates[0]);
    }
    this.updateVersion++;
    this.problemDecorations.clear();
    for (const cat of this.categories) {
      const oldCat = oldCategories.get(cat.category);
      if (oldCat) {
        cat.setExpanded(oldCat.collapsibleState === expanded);
        cat.id = oldCat.id;
      }
      const oldGroups = new Map(
        oldCat?.children
          .filter((child): child is GroupNode => child instanceof GroupNode)
          .map((group) => [group.groupName, group]),
      );
      for (const child of cat.children) {
        if (child instanceof GroupNode) {
          const oldGroup = oldGroups.get(child.groupName);
          if (oldGroup) {
            child.syncManualState(oldGroup.collapsibleState === expanded);
            child.id = oldGroup.id;
          }
        }
        for (const leaf of child instanceof GroupNode
          ? child.children
          : [child]) {
          if (!(leaf instanceof FunctionItem || leaf instanceof IncludeItem))
            continue;
          const oldLeaf = matches.get(leaf);
          leaf.id = oldLeaf?.id ?? `${leaf.id}::update::${this.updateVersion}`;
          leaf.resourceUri = decorationUri(leaf.id!);
          this.setProblemDecoration(leaf, false);
          if (
            !oldLeaf &&
            leaf instanceof FunctionItem &&
            ["function", "testfunction", "testcase", "event"].includes(
              parseSymbolDetail(leaf.symbol.detail).kind,
            )
          ) {
            added.push(leaf);
            if (cat.collapsibleState !== expanded) {
              cat.setExpanded(true);
              cat.id += `::update::${this.updateVersion}`;
            }
            if (
              child instanceof GroupNode &&
              child.collapsibleState !== expanded
            )
              child.setExpanded(true);
          }
        }
        if (child instanceof GroupNode) this.setProblemDecoration(child, true);
      }
      cat.updateGroupsContext();
      this.setProblemDecoration(cat, true);
    }
    return added;
  }

  updateDiagnostics(uri: vscode.Uri | undefined = this.lastDocument?.uri) {
    if (!uri) return;
    if (
      !this.lastDocument ||
      this.lastDocument.uri.toString() !== uri.toString()
    )
      return;
    if (!this.showDiagnostics()) {
      this.clearProblemStates();
      this.lastDiagnostics = [];
      this._onDidChangeFileDecorations.fire(undefined);
      return;
    }
    this.lastDiagnostics = vscode.languages.getDiagnostics(uri);
    let changed = false;

    for (const cat of this.categories) {
      let categorySeverity: ProblemSeverity = null;
      for (const child of cat.children) {
        if (child instanceof GroupNode) {
          let groupSeverity: ProblemSeverity = null;
          for (const leaf of child.children) {
            const problem = this.problemForRange(leaf.symbol.range);
            changed =
              leaf.applyDiagnostics(problem.severity, problem.count) || changed;
            this.setProblemDecoration(leaf, false);
            groupSeverity = worseSeverity(groupSeverity, problem.severity);
          }
          const groupCount = child.children.reduce(
            (sum, leaf) => sum + leaf.problemCount,
            0,
          );
          changed =
            child.applyDiagnostics(groupSeverity, groupCount) || changed;
          this.setProblemDecoration(child, true);
          categorySeverity = worseSeverity(categorySeverity, groupSeverity);
          continue;
        }

        if (child instanceof FunctionItem || child instanceof IncludeItem) {
          const problem = this.problemForRange(child.symbol.range);
          changed =
            child.applyDiagnostics(problem.severity, problem.count) || changed;
          this.setProblemDecoration(child, false);
          categorySeverity = worseSeverity(categorySeverity, problem.severity);
        }
      }
      const categoryCount = problemCountForNodes(cat.children);
      changed =
        cat.applyDiagnostics(categorySeverity, categoryCount) || changed;
      this.setProblemDecoration(cat, true);
    }

    if (changed) {
      this._onDidChangeFileDecorations.fire(undefined);
    }
  }

  private showDiagnostics(): boolean {
    return vscode.workspace
      .getConfiguration("caplexplorer")
      .get<boolean>("showDiagnostics", true);
  }

  private clearProblemStates(): boolean {
    let changed = false;
    for (const cat of this.categories) {
      for (const child of cat.children) {
        if (child instanceof GroupNode) {
          for (const leaf of child.children) {
            changed = leaf.applyDiagnostics(null, 0) || changed;
          }
          changed = child.applyDiagnostics(null, 0) || changed;
          continue;
        }
        if (child instanceof FunctionItem || child instanceof IncludeItem) {
          changed = child.applyDiagnostics(null, 0) || changed;
        }
      }
      changed = cat.applyDiagnostics(null, 0) || changed;
    }
    if (this.problemDecorations.size > 0) {
      this.problemDecorations.clear();
      changed = true;
    }
    return changed;
  }

  setAllExpanded(expanded: boolean) {
    if (!this.lastDocument) return;
    for (const cat of this.categories) {
      cat.setExpanded(expanded, true);
      if (!expanded) {
        for (const child of cat.children) {
          if (child instanceof GroupNode) child.setExpanded(false);
        }
      }
      cat.updateGroupsContext();
    }
    this.rebuildLineIndex();
    this._onDidChange.fire(undefined);
  }

  prepareReveal(leaf: TreeNode) {
    const parent = this.getParent(leaf);
    if (!parent) return;

    if (parent instanceof CategoryNode) {
      if (
        parent.collapsibleState === vscode.TreeItemCollapsibleState.Collapsed
      ) {
        parent.syncManualState(true);
        parent.updateGroupsContext();
        this._onDidChange.fire(parent);
      }
      return;
    }

    if (parent instanceof GroupNode) {
      const cat = this.categories.find((c) => c.category === parent.category);
      if (
        cat &&
        cat.collapsibleState === vscode.TreeItemCollapsibleState.Collapsed
      ) {
        cat.syncManualState(true);
        this._onDidChange.fire(cat);
      }
      if (
        parent.collapsibleState === vscode.TreeItemCollapsibleState.Collapsed
      ) {
        parent.syncManualState(true);
        this._onDidChange.fire(parent);
        if (cat) cat.updateGroupsContext();
      }
    }
  }

  setGroupsExpanded(category: TopCategory, expanded: boolean) {
    if (!this.lastDocument) {
      this._onDidChange.fire(undefined);
      return;
    }
    const docUri = this.lastDocument.uri;
    for (const cat of this.categories) {
      if (cat.category !== category) continue;
      cat.children = cat.children.map((ch) => {
        if (ch instanceof GroupNode) {
          const nw = new GroupNode(
            ch.groupName,
            ch.children,
            docUri,
            category,
            expanded,
            ch.problemSeverity,
            ch.problemCount,
          );
          nw.setExpanded(expanded);
          nw.firstLine = ch.firstLine;
          return nw;
        }
        return ch;
      });
      cat.updateGroupsContext();
      this._onDidChange.fire(cat);
      return;
    }
    this._onDidChange.fire(undefined);
  }

  syncCategoryContext(group: GroupNode, notify = true) {
    for (const cat of this.categories) {
      if (group.category === cat.category) {
        cat.updateGroupsContext();
        if (notify) this._onDidChange.fire(cat);
        return;
      }
    }
  }

  collapseCategoryGroups(category: TopCategory, notify = true) {
    if (!this.lastDocument) {
      this._onDidChange.fire(undefined);
      return;
    }
    const docUri = this.lastDocument.uri;
    for (const cat of this.categories) {
      if (cat.category !== category) continue;
      cat.children = cat.children.map((ch) => {
        if (ch instanceof GroupNode) {
          const nw = new GroupNode(
            ch.groupName,
            ch.children,
            docUri,
            category,
            false,
            ch.problemSeverity,
            ch.problemCount,
          );
          nw.setExpanded(false);
          nw.firstLine = ch.firstLine;
          return nw;
        }
        return ch;
      });
      cat.updateGroupsContext();
      if (notify) this._onDidChange.fire(cat);
      return;
    }
    this._onDidChange.fire(undefined);
  }

  collapseAllLevels() {
    if (!this.lastDocument) return;
    for (const cat of this.categories) {
      cat.setExpanded(false, true);
      for (const child of cat.children) {
        if (child instanceof GroupNode) child.setExpanded(false);
      }
      cat.updateGroupsContext();
    }
    this.rebuildLineIndex();
    this._onDidChange.fire(undefined);
  }

  clear() {
    this.lastDocument = null;
    this.lastDiagnostics = [];
    this.problemDecorations.clear();
    this.selectedLeaf = null;
    this.categories = [];
    this.lineIndex = [];
    this.intervals = new IntervalIndex(
      this.lineIndex,
      (entry) => entry.start,
      (entry) => entry.end,
    );
    this._onDidChange.fire(undefined);
    this._onDidChangeFileDecorations.fire(undefined);
  }

  refreshVisibility() {
    const changedNodes: (FunctionItem | IncludeItem)[] = [];
    for (const cat of this.categories) {
      for (const child of cat.children) {
        if (child instanceof GroupNode) {
          for (const leaf of child.children) {
            leaf.applyDisplay();
            changedNodes.push(leaf);
          }
        } else if (
          child instanceof FunctionItem ||
          child instanceof IncludeItem
        ) {
          child.applyDisplay();
          changedNodes.push(child);
        }
      }
    }
    for (const node of changedNodes) this._onDidChange.fire(node);
  }

  refreshNode(node: TreeNode) {
    this._onDidChange.fire(node);
  }

  recordManualExpansionState(
    node: CategoryNode | GroupNode,
    expanded: boolean,
  ): void {
    if (node instanceof CategoryNode) {
      const category = this.categories.find(
        (item) => item.category === node.category,
      );
      if (!category) return;
      category.syncManualState(expanded);
      if (!expanded) {
        for (const child of category.children) {
          if (child instanceof GroupNode) child.syncManualState(false);
        }
      }
      category.updateGroupsContext();
      return;
    }
    const group = this.categories
      .flatMap((category) => category.children)
      .find(
        (child) =>
          child instanceof GroupNode &&
          child.category === node.category &&
          child.groupName === node.groupName,
      ) as GroupNode | undefined;
    if (!group) return;
    group.syncManualState(expanded);
    this.syncCategoryContextWithoutRefresh(group);
  }

  private syncCategoryContextWithoutRefresh(group: GroupNode): void {
    const category = this.categories.find(
      (item) => item.category === group.category,
    );
    category?.updateGroupsContext();
  }

  syncExpansionState(
    node: CategoryNode | GroupNode,
    expanded: boolean,
    notify = true,
  ): CategoryNode | GroupNode | undefined {
    if (node instanceof CategoryNode) {
      const category = this.categories.find(
        (item) => item.category === node.category,
      );
      if (!category) return undefined;
      if (expanded) category.syncManualState(true);
      else category.setExpanded(false);
      if (expanded) {
        if (notify) this._onDidChange.fire(category);
      } else {
        this.collapseCategoryGroups(category.category, notify);
      }
      return category;
    }

    const group = this.categories
      .flatMap((category) => category.children)
      .find(
        (child) =>
          child instanceof GroupNode &&
          child.category === node.category &&
          child.groupName === node.groupName,
      ) as GroupNode | undefined;
    if (!group) return undefined;
    if (expanded) group.syncManualState(true);
    else group.setExpanded(false);
    if (notify) this._onDidChange.fire(group);
    this.syncCategoryContext(group, notify);
    return group;
  }

  private buildTree(
    document: vscode.TextDocument,
    symbols: vscode.DocumentSymbol[],
  ): CategoryNode[] {
    const byCat = new Map<TopCategory, TopNode[]>();
    const catCounts = new Map<TopCategory, number>();
    const groupBuilders = new Map<
      string,
      {
        category: TopCategory;
        name: string;
        firstLine: number;
        items: FunctionItem[];
      }
    >();

    const ensureCat = (c: TopCategory) => {
      if (!byCat.has(c)) byCat.set(c, []);
    };
    const catAdd = (c: TopCategory, node: TopNode) => {
      ensureCat(c);
      byCat.get(c)!.push(node);
      catCounts.set(c, (catCounts.get(c) ?? 0) + 1);
    };

    const usedLeafIds = new Set<string>();
    const ensureUniqueLeafId = (item: FunctionItem | IncludeItem) => {
      const baseId = item.id ?? "";
      if (!usedLeafIds.has(baseId)) {
        usedLeafIds.add(baseId);
        return;
      }
      let suffix = 1;
      let candidate = `${baseId}::dup::${suffix}`;
      while (usedLeafIds.has(candidate)) {
        suffix++;
        candidate = `${baseId}::dup::${suffix}`;
      }
      usedLeafIds.add(candidate);
      item.id = candidate;
      item.resourceUri = decorationUri(candidate);
    };

    const makeItem = (entry: CaplSymbolEntry): FunctionItem => {
      const problem = this.problemForRange(entry.symbol.range);
      const item = new FunctionItem(
        entry.symbol,
        entry.symbol.selectionRange,
        entry.category,
        entry.group,
        document.uri,
        entry.originalLine,
        entry.display.name,
        entry.display.detail,
        problem.severity,
        problem.count,
      );
      ensureUniqueLeafId(item);
      this.setProblemDecoration(item, false);
      return item;
    };

    for (const entry of collectCaplSymbolEntries(document, symbols)) {
      if (entry.kind === "include") {
        const problem = this.problemForRange(entry.symbol.range);
        const item = new IncludeItem(
          entry.symbol,
          document.uri,
          entry.display.detail,
          problem.severity,
          problem.count,
        );
        ensureUniqueLeafId(item);
        this.setProblemDecoration(item, false);
        catAdd(entry.category, item);
        continue;
      }

      if (entry.kind === "variable") {
        catAdd(entry.category, makeItem(entry));
        continue;
      }

      if (entry.group) {
        const key = `${entry.category}::${entry.group}`;
        const line = entry.symbol.selectionRange.start.line;
        let g = groupBuilders.get(key);
        if (!g) {
          g = {
            category: entry.category,
            name: entry.group,
            firstLine: line,
            items: [],
          };
          groupBuilders.set(key, g);
        }
        g.firstLine = Math.min(g.firstLine, line);
        g.items.push(makeItem(entry));
        catCounts.set(entry.category, (catCounts.get(entry.category) ?? 0) + 1);
      } else {
        catAdd(entry.category, makeItem(entry));
      }
    }

    const catHasGroup = new Set<TopCategory>();
    for (const g of groupBuilders.values()) catHasGroup.add(g.category);

    return CATEGORY_ORDER.filter(
      (c) => catHasGroup.has(c) || (byCat.has(c) && byCat.get(c)!.length > 0),
    ).map((c) => {
      const allChildren = byCat.get(c) ?? [];
      const catDefaultExpanded = !DEFAULT_COLLAPSED.includes(c);
      const groupExpanded = !DEFAULT_GROUP_COLLAPSED.includes(c);

      const groups: GroupNode[] = [];
      for (const g of groupBuilders.values()) {
        if (g.category !== c) continue;
        const sortedItems = g.items.sort(
          (a, b) =>
            a.range.start.line - b.range.start.line ||
            a.range.start.character - b.range.start.character,
        );
        const groupProblem = problemForItems(sortedItems);
        const group = new GroupNode(
          g.name,
          sortedItems,
          document.uri,
          c,
          groupExpanded,
          groupProblem.severity,
          groupProblem.count,
        );
        this.setProblemDecoration(group, true);
        groups.push(group);
      }
      groups.sort((a, b) => a.firstLine - b.firstLine);

      const loose = allChildren.filter((x) => !(x instanceof GroupNode));
      loose.sort((a, b) => {
        const la =
          a instanceof FunctionItem || a instanceof IncludeItem
            ? a.range.start.line
            : 0;
        const lb =
          b instanceof FunctionItem || b instanceof IncludeItem
            ? b.range.start.line
            : 0;
        if (la !== lb) return la - lb;
        const ca =
          a instanceof FunctionItem || a instanceof IncludeItem
            ? a.range.start.character
            : 0;
        const cb =
          b instanceof FunctionItem || b instanceof IncludeItem
            ? b.range.start.character
            : 0;
        return ca - cb;
      });

      const children = [...groups, ...loose] as TopNode[];
      const catExpanded = catDefaultExpanded;
      const count = catCounts.get(c) ?? 0;
      const categoryProblem = problemForNodes(children);
      const node = new CategoryNode(
        c,
        children,
        count,
        document.uri,
        categoryProblem.severity,
        categoryProblem.count,
      );
      this.setProblemDecoration(node, true);
      node.hasGroups = groups.length > 0;
      node.setExpanded(catExpanded);
      node.updateGroupsContext();
      return node;
    });
  }

  private problemForRange(range: vscode.Range): ProblemDecoration {
    if (!this.showDiagnostics())
      return { severity: null, count: 0, container: false };
    let severity: ProblemSeverity = null;
    let count = 0;
    for (const diagnostic of this.lastDiagnostics) {
      if (!rangeIntersects(range, diagnostic.range)) continue;
      if (
        diagnostic.severity !== vscode.DiagnosticSeverity.Error &&
        diagnostic.severity !== vscode.DiagnosticSeverity.Warning
      )
        continue;
      count++;
      if (diagnostic.severity === vscode.DiagnosticSeverity.Error)
        severity = "error";
      if (
        diagnostic.severity === vscode.DiagnosticSeverity.Warning &&
        severity !== "error"
      )
        severity = "warning";
    }
    return { severity, count, container: false };
  }

  private setProblemDecoration(
    node: CategoryNode | GroupNode | FunctionItem | IncludeItem,
    container: boolean,
  ) {
    if (!node.resourceUri) return;
    const key = node.resourceUri.toString();
    if (
      !this.showDiagnostics() ||
      !node.problemSeverity ||
      node.problemCount <= 0
    ) {
      this.problemDecorations.delete(key);
      return;
    }
    this.problemDecorations.set(key, {
      severity: node.problemSeverity,
      count: node.problemCount,
      container,
    });
  }
}

function problemForItems(items: readonly FunctionItem[]): ProblemDecoration {
  return {
    severity: severityForItems(items),
    count: items.reduce((sum, item) => sum + item.problemCount, 0),
    container: true,
  };
}

function problemForNodes(nodes: readonly TopNode[]): ProblemDecoration {
  return {
    severity: severityForNodes(nodes),
    count: problemCountForNodes(nodes),
    container: true,
  };
}

function severityForItems(items: readonly FunctionItem[]): ProblemSeverity {
  return items.reduce<ProblemSeverity>(
    (severity, item) => worseSeverity(severity, item.problemSeverity),
    null,
  );
}

function severityForNodes(nodes: readonly TopNode[]): ProblemSeverity {
  return nodes.reduce<ProblemSeverity>((severity, node) => {
    if (
      node instanceof GroupNode ||
      node instanceof FunctionItem ||
      node instanceof IncludeItem
    ) {
      return worseSeverity(severity, node.problemSeverity);
    }
    return severity;
  }, null);
}

function problemCountForNodes(nodes: readonly TopNode[]): number {
  return nodes.reduce((count, node) => {
    if (
      node instanceof GroupNode ||
      node instanceof FunctionItem ||
      node instanceof IncludeItem
    ) {
      return count + node.problemCount;
    }
    return count;
  }, 0);
}

function worseSeverity(
  left: ProblemSeverity,
  right: ProblemSeverity,
): ProblemSeverity {
  if (left === "error" || right === "error") return "error";
  if (left === "warning" || right === "warning") return "warning";
  return null;
}

function rangeIntersects(left: vscode.Range, right: vscode.Range): boolean {
  if (right.start.compareTo(right.end) === 0)
    return (
      left.start.compareTo(right.start) <= 0 &&
      right.start.compareTo(left.end) < 0
    );
  if (left.start.compareTo(left.end) === 0)
    return (
      right.start.compareTo(left.start) <= 0 &&
      left.start.compareTo(right.end) < 0
    );
  return (
    left.start.compareTo(right.end) < 0 && right.start.compareTo(left.end) < 0
  );
}
