import * as vscode from "vscode";
import {
  CaplDocumentModelService,
  caplDocumentModelService,
} from "./caplDocumentService";
import {
  CATEGORY_LABEL,
  CaplSymbolEntry,
  TopCategory,
  collectCaplSymbolEntries,
  isCommentedSymbol,
  symbolDisplay,
} from "./caplSymbolData";

interface OutlineEntry {
  category: TopCategory;
  group: string | null;
  symbol: vscode.DocumentSymbol;
}

export class CaplOutlineProvider implements vscode.DocumentSymbolProvider {
  private readonly outlineCache = new WeakMap<
    vscode.TextDocument,
    { version: number; symbols: vscode.DocumentSymbol[] }
  >();
  private readonly lastSuccessfulOutline = new WeakMap<
    vscode.TextDocument,
    { version: number; symbols: vscode.DocumentSymbol[] }
  >();

  constructor(
    private readonly documentService: CaplDocumentModelService = caplDocumentModelService,
  ) {}

  async provideDocumentSymbolsAsync(
    document: vscode.TextDocument,
    token: vscode.CancellationToken,
  ): Promise<vscode.DocumentSymbol[] | undefined> {
    const requestedVersion = document.version;
    const snapshot = await this.documentService.getSnapshot(document, token);
    if (
      snapshot === undefined ||
      document.version !== requestedVersion ||
      snapshot.version !== requestedVersion
    ) {
      return this.lastSuccessfulOutline.get(document)?.symbols;
    }
    return this.updateOutline(document, snapshot.version, snapshot.symbols);
  }

  provideDocumentSymbols(
    document: vscode.TextDocument,
    _token?: vscode.CancellationToken,
  ): vscode.DocumentSymbol[] {
    const version = document.version;
    return this.updateOutline(
      document,
      version,
      this.documentService.provideDocumentSymbols(document),
    );
  }

  private updateOutline(
    document: vscode.TextDocument,
    version: number,
    sourceSymbols: vscode.DocumentSymbol[],
  ): vscode.DocumentSymbol[] {
    if (document.version !== version)
      return this.lastSuccessfulOutline.get(document)?.symbols ?? [];
    const cached = this.outlineCache.get(document);
    if (cached && cached.version === version) return cached.symbols;
    const symbols = buildOutline(document, sourceSymbols);
    this.outlineCache.set(document, { version, symbols });
    this.lastSuccessfulOutline.set(document, { version, symbols });
    return symbols;
  }
}

function buildOutline(
  document: vscode.TextDocument,
  sourceSymbols: vscode.DocumentSymbol[],
): vscode.DocumentSymbol[] {
  const entries = collectCaplSymbolEntries(document, sourceSymbols)
    .filter((entry) => !entry.commented)
    .map((entry) => entryToOutlineEntry(document, entry));

  entries.sort((left, right) => bySourcePosition(left.symbol, right.symbol));
  const result: vscode.DocumentSymbol[] = [];
  let index = 0;
  while (index < entries.length) {
    const category = entries[index].category;
    const categoryEntries: OutlineEntry[] = [];
    while (index < entries.length && entries[index].category === category) {
      categoryEntries.push(entries[index]);
      index++;
    }
    result.push(
      containerSymbol(
        CATEGORY_LABEL[category],
        vscode.SymbolKind.Namespace,
        groupedChildren(categoryEntries),
      ),
    );
  }
  return result;
}

function entryToOutlineEntry(
  document: vscode.TextDocument,
  entry: CaplSymbolEntry,
): OutlineEntry {
  return {
    category: entry.category,
    group: entry.group,
    symbol: outlineSymbol(document, entry),
  };
}

function groupedChildren(entries: OutlineEntry[]): vscode.DocumentSymbol[] {
  const children: vscode.DocumentSymbol[] = [];
  let index = 0;
  while (index < entries.length) {
    const group = entries[index].group;
    if (!group) {
      children.push(entries[index].symbol);
      index++;
      continue;
    }

    const groupSymbols: vscode.DocumentSymbol[] = [];
    while (index < entries.length && entries[index].group === group) {
      groupSymbols.push(entries[index].symbol);
      index++;
    }
    children.push(
      containerSymbol(group, vscode.SymbolKind.Namespace, groupSymbols),
    );
  }
  return children;
}

function outlineSymbol(
  document: vscode.TextDocument,
  entry: CaplSymbolEntry,
): vscode.DocumentSymbol {
  const symbol = new vscode.DocumentSymbol(
    entry.display.name,
    entry.display.detail,
    entry.symbol.kind,
    entry.symbol.range,
    entry.symbol.selectionRange,
  );
  symbol.children.push(...outlineChildren(document, entry.symbol.children));
  return symbol;
}

function outlineChildren(
  document: vscode.TextDocument,
  source: readonly vscode.DocumentSymbol[],
): vscode.DocumentSymbol[] {
  const children: vscode.DocumentSymbol[] = [];
  for (const sourceSymbol of source) {
    if (isCommentedSymbol(sourceSymbol)) continue;
    const display = symbolDisplay(document, sourceSymbol);
    const child = new vscode.DocumentSymbol(
      display.name,
      display.detail,
      sourceSymbol.kind,
      sourceSymbol.range,
      sourceSymbol.selectionRange,
    );
    child.children.push(...outlineChildren(document, sourceSymbol.children));
    children.push(child);
  }
  return children.sort(bySourcePosition);
}

function containerSymbol(
  name: string,
  kind: vscode.SymbolKind,
  children: vscode.DocumentSymbol[],
): vscode.DocumentSymbol {
  const sorted = [...children].sort(bySourcePosition);
  const first = sorted[0];
  const last = sorted.reduce(
    (candidate, symbol) =>
      symbol.range.end.isAfter(candidate.range.end) ? symbol : candidate,
    first,
  );
  const container = new vscode.DocumentSymbol(
    name,
    "",
    kind,
    new vscode.Range(first.range.start, last.range.end),
    first.selectionRange,
  );
  container.children.push(...sorted);
  return container;
}

function bySourcePosition(
  left: vscode.DocumentSymbol,
  right: vscode.DocumentSymbol,
): number {
  return left.range.start.compareTo(right.range.start);
}
