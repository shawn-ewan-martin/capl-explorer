import * as path from "path";
import * as vscode from "vscode";
import {
  CaplReferenceMatch,
  CaplReferenceSearchResult,
} from "./caplNavigation";
import { searchResultDependencies } from "./navigationSession";

export type ReferenceTreeNode =
  | ReferenceStatusItem
  | ReferenceFileItem
  | ReferenceMatchItem;

export class CaplReferenceTreeProvider
  implements vscode.TreeDataProvider<ReferenceTreeNode>, vscode.Disposable
{
  private readonly changed = new vscode.EventEmitter<
    ReferenceTreeNode | undefined
  >();
  readonly onDidChangeTreeData = this.changed.event;
  private files: ReferenceFileItem[] = [];
  private resultSession = 0;
  private name = "";
  private unresolved = false;
  private stale = false;
  private staleMessage = "";
  private statusItem: ReferenceStatusItem | undefined;
  private dependencies = new Set<string>();
  private root: string | undefined;
  get isStale(): boolean {
    return this.stale;
  }
  get definition(): vscode.Location | undefined {
    return this.files
      .flatMap((file) => file.children)
      .find((item) => item.match.isDefinition && item.valid)?.match.location;
  }

  updateDocument(event: vscode.TextDocumentChangeEvent): boolean {
    if (!this.files.length || !event.contentChanges.length) return false;
    const file = this.files.find(
      (item) => item.uri.toString() === event.document.uri.toString(),
    );
    const inScope =
      !this.root || isWithinRoot(event.document.uri.fsPath, this.root);
    const hasNameMatch = () => {
      const text = event.document.getText();
      return this.unresolved
        ? text.toLowerCase().includes(this.name.toLowerCase())
        : text.includes(this.name);
    };
    const relevant =
      !!file ||
      this.dependencies.has(event.document.uri.toString()) ||
      (inScope &&
        /\.(can|cin)$/i.test(event.document.fileName) &&
        (hasNameMatch() ||
          event.contentChanges.some((change) =>
            /#\s*(include|define)\b/i.test(change.text),
          )));
    if (!relevant) return false;
    this.stale = true;
    this.staleMessage =
      vscode.l10n.t("The code has changed. Known locations were updated, but results may be incomplete or now refer to a different symbol. Rerun the search.");
    this.statusItem = new ReferenceStatusItem(this.staleMessage);
    if (file) {
      const changes = [...event.contentChanges].sort((a, b) =>
        b.range.start.compareTo(a.range.start),
      );
      for (const item of file.children) {
        for (const change of changes) {
          if (!item.valid) break;
          const range = item.match.location.range;
          if (change.range.end.compareTo(range.start) <= 0) {
            const shift = (position: vscode.Position) => {
              const lines = change.text.split(/\r?\n/);
              const delta =
                lines.length -
                1 -
                (change.range.end.line - change.range.start.line);
              const character =
                position.line === change.range.end.line
                  ? (lines.length === 1 ? change.range.start.character : 0) +
                    lines[lines.length - 1].length +
                    position.character -
                    change.range.end.character
                  : position.character;
              return new vscode.Position(position.line + delta, character);
            };
            item.match = {
              ...item.match,
              location: new vscode.Location(
                file.uri,
                new vscode.Range(shift(range.start), shift(range.end)),
              ),
            };
          } else if (change.range.start.compareTo(range.end) < 0)
            item.valid = false;
        }
        if (item.valid) {
          const line = item.match.location.range.start.line;
          if (line >= 0 && line < event.document.lineCount) {
            item.match = {
              ...item.match,
              lineText: event.document.lineAt(line).text.trim(),
            };
          } else {
            item.valid = false;
          }
        }
        item.refresh();
      }
    }
    this.changed.fire(undefined);
    return true;
  }

  invalidateFiles(uris: readonly vscode.Uri[]): boolean {
    if (!this.files.length) return false;
    if (
      this.root &&
      !uris.some(
        (uri) =>
          isWithinRoot(uri.fsPath, this.root!) ||
          this.dependencies.has(uri.toString()),
      )
    )
      return false;
    this.stale = true;
    this.staleMessage = vscode.l10n.t("The set of files has changed. Results may be stale. Rerun the search.");
    this.statusItem = new ReferenceStatusItem(this.staleMessage);
    for (const file of this.files)
      if (uris.some((uri) => uri.toString() === file.uri.toString())) {
        for (const item of file.children) {
          item.valid = false;
          item.refresh();
        }
      }
    this.changed.fire(undefined);
    return true;
  }

  dispose(): void {
    this.changed.dispose();
  }

  setResult(result: CaplReferenceSearchResult): void {
    this.name = result.name;
    this.unresolved = !!result.unresolved;
    this.stale = !!result.incomplete;
    this.staleMessage = result.incomplete
      ? vscode.l10n.t("Some files could not be read. Results may be incomplete. Rerun the search.")
      : "";
    this.statusItem = this.stale
      ? new ReferenceStatusItem(
          this.staleMessage,
          vscode.l10n.t("Results may be incomplete"),
        )
      : undefined;
    const dependencies = searchResultDependencies(result);
    this.dependencies = new Set(dependencies.files);
    this.root = dependencies.root;
    const session = ++this.resultSession;
    const grouped = new Map<string, CaplReferenceMatch[]>();
    for (const match of result.matches) {
      const key = match.location.uri.toString();
      const existing = grouped.get(key) ?? [];
      existing.push({
        ...match,
        location: new vscode.Location(
          match.location.uri,
          new vscode.Range(
            match.location.range.start,
            match.location.range.end,
          ),
        ),
      });
      grouped.set(key, existing);
    }
    this.files = [...grouped.entries()].map(
      ([uri, matches]) =>
        new ReferenceFileItem(vscode.Uri.parse(uri), matches, session),
    );
    this.changed.fire(undefined);
  }

  clear(): void {
    this.stale = false;
    this.staleMessage = "";
    this.statusItem = undefined;
    this.name = "";
    this.unresolved = false;
    this.dependencies.clear();
    this.root = undefined;
    this.files = [];
    this.changed.fire(undefined);
  }

  getTreeItem(element: ReferenceTreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ReferenceTreeNode): ReferenceTreeNode[] {
    if (!element)
      return this.statusItem ? [this.statusItem, ...this.files] : this.files;
    return element instanceof ReferenceFileItem ? element.children : [];
  }
}

export class ReferenceStatusItem extends vscode.TreeItem {
  constructor(
    message: string,
    label = vscode.l10n.t("Location is stale"),
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = vscode.l10n.t("Rerun the search");
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon(
      "warning",
      new vscode.ThemeColor("problemsWarningIcon.foreground"),
    );
    this.contextValue = "caplexplorer.referenceStatus";
  }
}

function isWithinRoot(filePath: string, root: string): boolean {
  const normalizedRoot = root.toLowerCase();
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;
  return filePath.toLowerCase().startsWith(prefix);
}

export class ReferenceFileItem extends vscode.TreeItem {
  readonly children: ReferenceMatchItem[];

  constructor(
    readonly uri: vscode.Uri,
    matches: CaplReferenceMatch[],
    session: number,
  ) {
    super(path.basename(uri.fsPath), vscode.TreeItemCollapsibleState.Expanded);
    this.id = `reference-file:${session}:${uri.toString()}`;
    const relativeDirectory = path.dirname(vscode.workspace.asRelativePath(uri));
    this.description = `${matches.length} · ${relativeDirectory}`;
    this.tooltip = uri.fsPath;
    this.iconPath = new vscode.ThemeIcon("file-code");
    this.contextValue = "caplexplorer.referenceFile";
    this.children = matches
      .sort(
        (left, right) =>
          left.location.range.start.line - right.location.range.start.line,
      )
      .map((match) => new ReferenceMatchItem(match, session));
  }
}

export class ReferenceMatchItem extends vscode.TreeItem {
  valid = true;
  constructor(
    public match: CaplReferenceMatch,
    session: number,
  ) {
    const line = match.location.range.start.line + 1;
    super(match.lineText || vscode.l10n.t("(blank line)"), vscode.TreeItemCollapsibleState.None);
    this.id = `reference-match:${session}:${match.location.uri.toString()}:${line}:${match.location.range.start.character}`;
    this.description = match.isDefinition ? vscode.l10n.t("L{0} · Definition", line) : `L${line}`;
    this.tooltip = `${match.location.uri.fsPath}:${line}\n${match.lineText}`;
    this.iconPath = new vscode.ThemeIcon(
      match.isDefinition ? "symbol-variable" : "references",
    );
    this.contextValue = "caplexplorer.referenceMatch";
    this.refresh();
  }
  refresh(): void {
    const match = this.match;
    const line = match.location.range.start.line + 1;
    if (!this.valid) {
      this.label = vscode.l10n.t("Location is stale");
      this.description = vscode.l10n.t("Rerun the search");
      this.iconPath = new vscode.ThemeIcon(
        "warning",
        new vscode.ThemeColor("problemsWarningIcon.foreground"),
      );
      this.tooltip = vscode.l10n.t("Original location: {0}:{1}\n{2}\nThis result is stale. Rerun the search.", match.location.uri.fsPath, line, match.lineText || vscode.l10n.t("(blank line)"));
      this.command = undefined;
      return;
    }
    this.label = match.lineText || vscode.l10n.t("(blank line)");
    this.description = match.isDefinition ? vscode.l10n.t("L{0} · Definition", line) : `L${line}`;
    this.iconPath = new vscode.ThemeIcon(
      match.isDefinition ? "symbol-variable" : "references",
    );
    this.tooltip = `${match.location.uri.fsPath}:${line}\n${match.lineText}`;
    this.command = {
      command: "caplexplorer.openReferenceMatch",
      title: vscode.l10n.t("Open Reference"),
      arguments: [this],
    };
  }
}
