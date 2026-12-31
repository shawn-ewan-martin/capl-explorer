import * as vscode from "vscode";
import {
  isCommentedSymbol,
  metadataValue,
  parseSymbolDetail,
} from "./caplSymbolData";

export interface IncrementalTextChange {
  readonly range: vscode.Range;
  readonly text: string;
}

export interface IncrementalChangeBatch {
  readonly version: number;
  readonly changes: readonly IncrementalTextChange[];
}

export class IncrementalCaplSyntaxTree {
  private _version: number;
  private _lines: string[];
  private _symbols: vscode.DocumentSymbol[];

  constructor(document: vscode.TextDocument, symbols: vscode.DocumentSymbol[]) {
    this._version = document.version;
    this._lines = readLines(document);
    this._symbols = symbols;
  }

  get version(): number {
    return this._version;
  }

  get lineCount(): number {
    return this._lines.length;
  }

  get symbols(): vscode.DocumentSymbol[] {
    return this._symbols;
  }

  apply(
    batches: readonly IncrementalChangeBatch[],
    expectedVersion: number,
    expectedLineCount: number,
  ): vscode.DocumentSymbol[] | undefined {
    if (batches.length === 0) return undefined;

    let version = this._version;
    let lines = this._lines;
    let symbols = this._symbols;

    for (const batch of batches) {
      if (batch.version !== version + 1) return undefined;
      const next = applyBatch(lines, symbols, batch.changes);
      if (!next) return undefined;
      lines = next.lines;
      symbols = next.symbols;
      version = batch.version;
    }

    if (version !== expectedVersion || lines.length !== expectedLineCount)
      return undefined;

    this._version = version;
    this._lines = lines;
    this._symbols = symbols;
    return symbols;
  }
}

interface AppliedBatch {
  lines: string[];
  symbols: vscode.DocumentSymbol[];
}

function applyBatch(
  lines: readonly string[],
  symbols: readonly vscode.DocumentSymbol[],
  changes: readonly IncrementalTextChange[],
): AppliedBatch | undefined {
  if (changes.length !== 1) return undefined;
  const change = changes[0];
  const range = change.range;
  if (!validPosition(lines, range.start) || !validPosition(lines, range.end))
    return undefined;

  const removedText = textInRange(lines, range);
  const insertedText = normalizeLineEndings(change.text);
  if (
    range.start.line !== range.end.line ||
    removedText.includes("\n") ||
    insertedText.includes("\n")
  )
    return undefined;
  if (containsStructure(removedText) || containsStructure(insertedText))
    return undefined;

  const oldLine = lines[range.start.line];
  const newLine =
    oldLine.slice(0, range.start.character) +
    insertedText +
    oldLine.slice(range.end.character);
  if (containsStructure(oldLine) || containsStructure(newLine))
    return undefined;

  if (
    comparePositions(range.end, range.start) < 0 ||
    !insideCallableBody(symbols, range)
  ) {
    return undefined;
  }

  const replacementLines = insertedText.split("\n");
  const nextLines = replaceLines(lines, range, replacementLines);
  const nextSymbols = symbols.map((symbol) =>
    mapSymbol(symbol, range, replacementLines),
  );
  return { lines: nextLines, symbols: nextSymbols };
}

function readLines(document: vscode.TextDocument): string[] {
  const lines: string[] = [];
  for (let index = 0; index < document.lineCount; index++)
    lines.push(document.lineAt(index).text);
  return lines;
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function containsStructure(text: string): boolean {
  return /[{}'"\\/#]/.test(text);
}

function validPosition(
  lines: readonly string[],
  position: vscode.Position,
): boolean {
  if (
    position.line < 0 ||
    position.line >= lines.length ||
    position.character < 0
  )
    return false;
  return position.character <= lines[position.line].length;
}

function textInRange(lines: readonly string[], range: vscode.Range): string {
  if (range.start.line === range.end.line) {
    return lines[range.start.line].slice(
      range.start.character,
      range.end.character,
    );
  }
  const parts = [lines[range.start.line].slice(range.start.character)];
  for (let line = range.start.line + 1; line < range.end.line; line++)
    parts.push(lines[line]);
  parts.push(lines[range.end.line].slice(0, range.end.character));
  return parts.join("\n");
}

function replaceLines(
  lines: readonly string[],
  range: vscode.Range,
  replacementLines: readonly string[],
): string[] {
  const prefix = lines[range.start.line].slice(0, range.start.character);
  const suffix = lines[range.end.line].slice(range.end.character);
  const result = lines.slice(0, range.start.line) as string[];
  if (replacementLines.length === 1) {
    result.push(prefix + replacementLines[0] + suffix);
  } else {
    result.push(prefix + replacementLines[0]);
    for (let index = 1; index < replacementLines.length - 1; index++)
      result.push(replacementLines[index]);
    result.push(replacementLines[replacementLines.length - 1] + suffix);
  }
  result.push(...lines.slice(range.end.line + 1));
  return result;
}

function insideCallableBody(
  symbols: readonly vscode.DocumentSymbol[],
  range: vscode.Range,
): boolean {
  for (const symbol of symbols) {
    const detail = parseSymbolDetail(symbol.detail);
    const callable =
      detail.kind === "function" ||
      detail.kind === "event" ||
      detail.kind === "testfunction" ||
      detail.kind === "testcase";
    const bodyStart = callable ? bodyStartFromDetail(symbol.detail) : undefined;
    if (
      callable &&
      bodyStart &&
      !isCommentedSymbol(symbol) &&
      comparePositions(range.start, bodyStart) >= 0 &&
      comparePositions(range.end, bodyStart) >= 0 &&
      comparePositions(range.start, symbol.range.end) < 0 &&
      comparePositions(range.end, symbol.range.end) <= 0
    ) {
      return true;
    }
    if (insideCallableBody(symbol.children, range)) return true;
  }
  return false;
}

function bodyStartFromDetail(detail: string): vscode.Position | undefined {
  const value = metadataValue(detail, "bodyStart");
  const match = value?.match(/^(\d+):(\d+)$/);
  return match
    ? new vscode.Position(Number(match[1]), Number(match[2]))
    : undefined;
}

function mapSymbol(
  symbol: vscode.DocumentSymbol,
  range: vscode.Range,
  replacementLines: readonly string[],
): vscode.DocumentSymbol {
  const mapped = new vscode.DocumentSymbol(
    symbol.name,
    symbol.detail,
    symbol.kind,
    new vscode.Range(
      mapPosition(symbol.range.start, range, replacementLines),
      mapPosition(symbol.range.end, range, replacementLines),
    ),
    new vscode.Range(
      mapPosition(symbol.selectionRange.start, range, replacementLines),
      mapPosition(symbol.selectionRange.end, range, replacementLines),
    ),
  );
  if (symbol.tags) mapped.tags = symbol.tags;
  mapped.children.push(
    ...symbol.children.map((child) =>
      mapSymbol(child, range, replacementLines),
    ),
  );
  return mapped;
}

function mapPosition(
  position: vscode.Position,
  range: vscode.Range,
  replacementLines: readonly string[],
): vscode.Position {
  if (comparePositions(position, range.start) < 0)
    return new vscode.Position(position.line, position.character);

  const insertedLineDelta =
    replacementLines.length - (range.end.line - range.start.line + 1);
  if (comparePositions(position, range.end) >= 0) {
    if (position.line === range.end.line) {
      const lastLine = replacementLines[replacementLines.length - 1];
      return new vscode.Position(
        range.start.line + replacementLines.length - 1,
        (replacementLines.length === 1 ? range.start.character : 0) +
          lastLine.length +
          position.character -
          range.end.character,
      );
    }
    return new vscode.Position(
      position.line + insertedLineDelta,
      position.character,
    );
  }

  return new vscode.Position(range.start.line, range.start.character);
}

function comparePositions(
  left: vscode.Position,
  right: vscode.Position,
): number {
  return left.line - right.line || left.character - right.character;
}
