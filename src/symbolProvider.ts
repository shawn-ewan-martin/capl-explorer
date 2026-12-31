import * as vscode from "vscode";
import { SearchCheckpoint } from "./searchCheckpoint";
import * as path from "path";
import { appendSymbolMetadata, parseSymbolDetail } from "./caplSymbolData";

const RETURN_TYPES = [
  "void",
  "char",
  "byte",
  "int",
  "word",
  "long",
  "dword",
  "int64",
  "qword",
  "short",
  "float",
  "double",
  "boolean",
];

interface ScanLine {
  text: string;
  sourceLine: number;
  sourceText: string;
  colOffset: number;
}

interface ScanDoc {
  lineCount: number;
  lineAt(index: number): ScanLine;
}

interface MatchInfo {
  name: string;
  detail: string;
  kind: vscode.SymbolKind;
  nameLine: number;
  nameStart: number;
  nameEnd: number;
  headerEndLine: number;
  parameters: string;
  modifiers: string;
}

interface BodyEnd {
  line: number;
  character: number;
  closed: boolean;
  bodyStart?: { line: number; character: number };
  openBrace?: { line: number; character: number };
}

const symbolCache = new WeakMap<
  vscode.TextDocument,
  { version: number; symbols: vscode.DocumentSymbol[] }
>();

export class CaplSymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(doc: vscode.TextDocument): vscode.DocumentSymbol[] {
    const cached = symbolCache.get(doc);
    if (cached && cached.version === doc.version) return cached.symbols;

    const result: vscode.DocumentSymbol[] = [];
    for (const _step of scanSymbols(toScanDoc(doc), result, false)) {
    }

    for (const commentDoc of collectCommentCodeDocs(doc)) {
      for (const _step of scanSymbols(commentDoc, result, true)) {
      }
    }

    result.sort(
      (a, b) => a.selectionRange.start.line - b.selectionRange.start.line,
    );
    symbolCache.set(doc, { version: doc.version, symbols: result });
    return result;
  }

  async prepareDocumentSymbols(
    doc: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): Promise<boolean> {
    if (token?.isCancellationRequested) return false;
    if (symbolCache.get(doc)?.version === doc.version) return true;
    const version = doc.version;
    const result: vscode.DocumentSymbol[] = [];
    const checkpoint = new SearchCheckpoint(token);
    const sources = [toScanDoc(doc), ...collectCommentCodeDocs(doc)];
    for (let index = 0; index < sources.length; index++) {
      for (const _step of scanSymbols(sources[index], result, index > 0)) {
        if (checkpoint.due && !(await checkpoint.resume())) return false;
        if (doc.version !== version) return false;
        if (symbolCache.get(doc)?.version === version) return true;
      }
    }
    if (token?.isCancellationRequested || doc.version !== version) return false;
    result.sort(
      (a, b) => a.selectionRange.start.line - b.selectionRange.start.line,
    );
    if (symbolCache.get(doc)?.version !== version)
      symbolCache.set(doc, { version, symbols: result });
    return true;
  }
}

function* scanSymbols(
  doc: ScanDoc,
  result: vscode.DocumentSymbol[],
  fromComment: boolean,
): Generator<void> {
  let i = 0;
  let inBlockComment = false;
  while (i < doc.lineCount) {
    yield;
    const scanLine = doc.lineAt(i);
    const enteredInBlockComment = inBlockComment;
    const cleaned = stripBlockComments(scanLine.text, enteredInBlockComment);
    const line = cleaned.text;
    inBlockComment = cleaned.inBlockComment;

    if (isCommentLine(line)) {
      i++;
      continue;
    }

    const includeBlockMatch = /^\s*(includes)\b/i.exec(line);
    if (includeBlockMatch) {
      const bodyEnd = yield* findBodyEnd(
        doc,
        i,
        fromComment ? doc.lineCount - 1 : i,
        enteredInBlockComment,
      );
      const blockEnd = bodyEnd.line;
      const endLine = doc.lineAt(blockEnd);
      const keywordStart = firstCodeColumn(line);
      const keywordEnd = keywordStart + includeBlockMatch[1].length;
      const closeBrace = bodyEnd.closed
        ? { line: blockEnd, character: bodyEnd.character - 1 }
        : undefined;
      const incSymbol = new vscode.DocumentSymbol(
        "includes",
        withExtra("includeBlock|", fromComment, null),
        vscode.SymbolKind.File,
        new vscode.Range(
          scanLine.sourceLine,
          mapCol(scanLine, keywordStart),
          endLine.sourceLine,
          mapCol(endLine, bodyEnd.character),
        ),
        new vscode.Range(
          scanLine.sourceLine,
          mapCol(scanLine, keywordStart),
          scanLine.sourceLine,
          mapCol(scanLine, keywordEnd),
        ),
      );
      for (let j = i; j <= blockEnd; j++) {
        yield;
        const contentLine = blockContentLine(
          doc.lineAt(j),
          j,
          i,
          blockEnd,
          bodyEnd.openBrace,
          closeBrace,
        );
        if (!contentLine) continue;
        const childLine = normalizeCommentedChildLine(contentLine);
        const inc = matchInclude(
          childLine.line,
          fromComment || childLine.commented,
        );
        if (inc) incSymbol.children.push(inc);
      }
      for (const commentLine of collectBlockCommentLines(
        doc,
        i,
        blockEnd,
        bodyEnd.openBrace,
        closeBrace,
      )) {
        const inc = matchInclude(commentLine, true);
        if (inc) incSymbol.children.push(inc);
      }
      incSymbol.children.sort(
        (a, b) => a.selectionRange.start.line - b.selectionRange.start.line,
      );
      result.push(incSymbol);
      inBlockComment = bodyEnd.closed
        ? stripBlockComments(endLine.text.slice(bodyEnd.character), false)
            .inBlockComment
        : false;
      i = blockEnd + 1;
      continue;
    }

    const variablesBlockMatch = !isCommentLine(line)
      ? /^\s*((?:dcl_)?variables)\b/i.exec(line)
      : null;
    if (variablesBlockMatch) {
      const bodyEnd = yield* findBodyEnd(
        doc,
        i,
        fromComment ? doc.lineCount - 1 : i,
        enteredInBlockComment,
      );
      const blockEnd = bodyEnd.line;
      const endLine = doc.lineAt(blockEnd);
      const keywordStart = firstCodeColumn(line);
      const keywordEnd = keywordStart + variablesBlockMatch[1].length;
      const closeBrace = bodyEnd.closed
        ? { line: blockEnd, character: bodyEnd.character - 1 }
        : undefined;
      const varSymbol = new vscode.DocumentSymbol(
        "variables",
        withExtra("variableBlock|", fromComment, null),
        vscode.SymbolKind.Variable,
        new vscode.Range(
          scanLine.sourceLine,
          mapCol(scanLine, keywordStart),
          endLine.sourceLine,
          mapCol(endLine, bodyEnd.character),
        ),
        new vscode.Range(
          scanLine.sourceLine,
          mapCol(scanLine, keywordStart),
          scanLine.sourceLine,
          mapCol(scanLine, keywordEnd),
        ),
      );
      scanVariablesBlock(
        doc,
        i,
        blockEnd,
        fromComment,
        bodyEnd.openBrace,
        closeBrace,
      ).forEach((s) => varSymbol.children.push(s));
      varSymbol.children.sort(
        (a, b) => a.selectionRange.start.line - b.selectionRange.start.line,
      );
      result.push(varSymbol);
      inBlockComment = bodyEnd.closed
        ? stripBlockComments(endLine.text.slice(bodyEnd.character), false)
            .inBlockComment
        : false;
      i = blockEnd + 1;
      continue;
    }

    const info = line.trim()
      ? matchCaplDeclaration(doc, i, enteredInBlockComment)
      : null;
    if (info) {
      const bodyEnd = yield* findBodyEnd(
        doc,
        i,
        info.headerEndLine,
        enteredInBlockComment,
      );
      const endLine = doc.lineAt(bodyEnd.line);
      const nameLine = doc.lineAt(info.nameLine);
      const endCol = Math.min(info.nameEnd, nameLine.text.length);
      const group = fromComment ? extractGroupFromScanDoc(doc, i) : null;
      const metadata = [`parameters=${encodeURIComponent(info.parameters)}`];
      if (info.modifiers)
        metadata.push(`modifiers=${encodeURIComponent(info.modifiers)}`);
      if (bodyEnd.bodyStart)
        metadata.push(
          `bodyStart=${bodyEnd.bodyStart.line}:${bodyEnd.bodyStart.character}`,
        );
      result.push(
        new vscode.DocumentSymbol(
          info.name,
          withExtra(info.detail, fromComment, group, metadata),
          info.kind,
          new vscode.Range(
            scanLine.sourceLine,
            mapCol(scanLine, firstCodeColumn(line)),
            endLine.sourceLine,
            mapCol(endLine, bodyEnd.character),
          ),
          new vscode.Range(
            nameLine.sourceLine,
            mapCol(nameLine, info.nameStart),
            nameLine.sourceLine,
            mapCol(nameLine, endCol),
          ),
        ),
      );
      if (bodyEnd.closed) {
        inBlockComment = stripBlockComments(
          endLine.text.slice(bodyEnd.character),
          false,
        ).inBlockComment;
        i = bodyEnd.line;
      }
    }
    i++;
  }
}

function stripBlockComments(
  line: string,
  initialState: boolean,
): { text: string; inBlockComment: boolean } {
  let text = "";
  let inBlockComment = initialState;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (inBlockComment) {
      text += " ";
      if (ch === "*" && next === "/") {
        text += " ";
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (quote) {
      text += ch;
      if (ch === "\\" && next !== undefined) {
        text += next;
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "/") {
      text += line.slice(i);
      break;
    }
    if (ch === "/" && next === "*") {
      text += "  ";
      i++;
      inBlockComment = true;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    text += ch;
  }
  return { text, inBlockComment };
}

function toScanDoc(doc: vscode.TextDocument): ScanDoc {
  const lines: ScanLine[] = [];
  for (let i = 0; i < doc.lineCount; i++) {
    const text = doc.lineAt(i).text;
    lines.push({ text, sourceLine: i, sourceText: text, colOffset: 0 });
  }
  return fromLines(lines);
}

function fromLines(lines: ScanLine[]): ScanDoc {
  return {
    lineCount: lines.length,
    lineAt(index: number) {
      return lines[index];
    },
  };
}

function collectCommentCodeDocs(doc: vscode.TextDocument): ScanDoc[] {
  const docs: ScanDoc[] = [];
  let i = 0;
  while (i < doc.lineCount) {
    const raw = doc.lineAt(i).text;
    const trimmed = raw.trimStart();

    if (trimmed.startsWith("//")) {
      const lines: ScanLine[] = [];
      while (i < doc.lineCount) {
        const sourceText = doc.lineAt(i).text;
        const sourceTrimmed = sourceText.trimStart();
        if (!sourceTrimmed.startsWith("//")) break;
        const prefix = sourceText.indexOf("//");
        let text = sourceText.slice(prefix + 2);
        let colOffset = prefix + 2;
        if (text.startsWith(" ")) {
          text = text.slice(1);
          colOffset++;
        }
        lines.push({ text, sourceLine: i, sourceText, colOffset });
        i++;
      }
      if (looksLikeCaplBlock(lines)) docs.push(fromLines(lines));
      continue;
    }

    if (trimmed.startsWith("/*")) {
      const lines: ScanLine[] = [];
      let inside = true;
      while (i < doc.lineCount && inside) {
        const sourceText = doc.lineAt(i).text;
        let start = 0;
        let end = sourceText.length;
        const open = sourceText.indexOf("/*");
        if (lines.length === 0 && open >= 0) start = open + 2;
        const close = sourceText.indexOf("*/", start);
        if (close >= 0) {
          end = close;
          inside = false;
        }

        let text = sourceText.slice(start, end);
        let colOffset = start;
        const star = text.match(/^(\s*)\*/);
        if (star) {
          colOffset += star[0].length;
          text = text.slice(star[0].length);
          if (text.startsWith(" ")) {
            text = text.slice(1);
            colOffset++;
          }
        }
        lines.push({ text, sourceLine: i, sourceText, colOffset });
        i++;
      }
      if (looksLikeCaplBlock(lines)) docs.push(fromLines(lines));
      continue;
    }

    i++;
  }
  return docs;
}

function collectBlockCommentLines(
  doc: ScanDoc,
  startLine: number,
  endLine: number,
  openBrace?: { line: number; character: number },
  closeBrace?: { line: number; character: number },
): ScanLine[] {
  const result: ScanLine[] = [];
  let inBlockComment = false;
  for (let line = startLine; line <= endLine; line++) {
    const bounded = blockContentLine(
      doc.lineAt(line),
      line,
      startLine,
      endLine,
      openBrace,
      closeBrace,
    );
    if (!bounded) continue;
    const text = bounded.text;
    let quote = "";
    let commentStart = inBlockComment ? 0 : -1;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      const next = text[index + 1];
      if (inBlockComment) {
        if (char === "*" && next === "/") {
          appendCommentLine(result, bounded, commentStart, index);
          inBlockComment = false;
          commentStart = -1;
          index++;
        }
        continue;
      }
      if (quote) {
        if (char === "\\" && next !== undefined) {
          index++;
          continue;
        }
        if (char === quote) quote = "";
        continue;
      }
      if (char === "/" && next === "/") break;
      if (char === "/" && next === "*") {
        inBlockComment = true;
        commentStart = index + 2;
        index++;
        continue;
      }
      if (char === '"' || char === "'") quote = char;
    }
    if (inBlockComment) {
      appendCommentLine(
        result,
        bounded,
        Math.max(commentStart, 0),
        text.length,
      );
      commentStart = 0;
    }
  }
  return result;
}

function appendCommentLine(
  result: ScanLine[],
  source: ScanLine,
  start: number,
  end: number,
): void {
  let text = source.text.slice(start, end);

  let offset = source.colOffset + start;

  const prefix = text.match(/^(\s*)\*\s?/);

  if (prefix) {
    text = text.slice(prefix[0].length);

    offset += prefix[0].length;
  }

  if (!text.trim()) return;

  result.push({
    text,
    sourceLine: source.sourceLine,
    sourceText: source.sourceText,
    colOffset: offset,
  });
}

function looksLikeCaplBlock(lines: ScanLine[]): boolean {
  return lines.some((l) => {
    const text = l.text.trim();

    return (
      /^\/\/\/\s*<.+?>/.test(text) ||
      /^\s*includes\b/i.test(text) ||
      /^\s*(?:dcl_)?variables\b/i.test(text) ||
      !!matchCaplFunction(l.text)
    );
  });
}

function mapCol(line: ScanLine, col: number): number {
  return Math.min(line.colOffset + Math.max(col, 0), line.sourceText.length);
}

function firstCodeColumn(line: string): number {
  const column = line.search(/\S/);

  return column >= 0 ? column : 0;
}

function normalizeCommentedChildLine(scanLine: ScanLine): {
  line: ScanLine;
  commented: boolean;
} {
  const trimmed = scanLine.text.trimStart();

  if (!trimmed.startsWith("//")) return { line: scanLine, commented: false };

  const prefix = scanLine.text.indexOf("//");

  let text = scanLine.text.slice(prefix + 2);

  let colOffset = scanLine.colOffset + prefix + 2;

  if (text.startsWith(" ")) {
    text = text.slice(1);

    colOffset++;
  }

  return {
    line: {
      text,

      sourceLine: scanLine.sourceLine,

      sourceText: scanLine.sourceText,

      colOffset,
    },

    commented: true,
  };
}

function withExtra(
  detail: string,
  fromComment: boolean,
  group: string | null,
  metadata: string[] = [],
): string {
  return appendSymbolMetadata(detail, fromComment, group, metadata);
}

function isCommentLine(line: string): boolean {
  const trimmed = line.trimStart();

  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*")
  );
}

function stripTrailingLineComment(line: string): string {
  let quote = "";

  let escaped = false;

  for (let i = 0; i < line.length - 1; i++) {
    const ch = line[i];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (quote && ch === "\\") {
      escaped = true;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (!quote) quote = ch;
      else if (quote === ch) quote = "";

      continue;
    }

    if (!quote && ch === "/" && line[i + 1] === "/") return line.slice(0, i);
  }

  return line;
}

function matchInclude(
  scanLine: ScanLine,
  fromComment: boolean,
): vscode.DocumentSymbol | null {
  const m = scanLine.text.match(/^\s*#include\s+["<]([^">]+)[">]/);

  if (!m) return null;

  const fullPath = m[1];

  const baseName = path.basename(fullPath).replace(/\.(can|cin|cinencr)$/i, "");

  const range = new vscode.Range(
    scanLine.sourceLine,
    0,
    scanLine.sourceLine,
    scanLine.sourceText.length,
  );

  return new vscode.DocumentSymbol(
    baseName,
    withExtra(`include|${fullPath}`, fromComment, null),
    vscode.SymbolKind.File,
    range,
    range,
  );
}

function matchCaplFunction(line: string): boolean {
  if (isCommentLine(line)) return false;

  return isDeclarationStart(stripTrailingLineComment(line));
}

function matchCaplDeclaration(
  doc: ScanDoc,
  startLine: number,
  initialInBlockComment = false,
): MatchInfo | null {
  const first = stripBlockComments(
    doc.lineAt(startLine).text,
    initialInBlockComment,
  ).text;

  if (!isDeclarationStart(first)) return null;

  const firstHeader = codeBeforeOpeningBrace(stripTrailingLineComment(first));

  const eventMatch = firstHeader.match(/^\s*on\s+(.+?)\s*$/i);

  if (eventMatch) {
    const eventPart = eventMatch[1].trim();

    const start = firstHeader.search(/\bon\b/i);

    const nameStart = Math.max(start, 0);

    const eventStart =
      start >= 0
        ? firstHeader.indexOf(eventPart, start + 2)
        : firstHeader.indexOf(eventPart);

    return {
      name: `on ${eventPart}`,

      detail: "event|",

      kind: vscode.SymbolKind.Event,

      nameLine: startLine,

      nameStart,

      nameEnd:
        eventStart >= 0
          ? eventStart + eventPart.length
          : nameStart + 2,

      headerEndLine: startLine,

      parameters: "",

      modifiers: "",
    };
  }

  const headerLines: { text: string; line: number }[] = [];

  let inBlockComment = initialInBlockComment;

  let parenDepth = 0;

  let sawOpenParen = false;

  let headerEndLine = startLine;

  for (
    let line = startLine;
    line < doc.lineCount && line <= startLine + 100;
    line++
  ) {
    const cleaned = stripBlockComments(doc.lineAt(line).text, inBlockComment);

    inBlockComment = cleaned.inBlockComment;

    const code = stripTrailingLineComment(cleaned.text);

    headerLines.push({ text: code, line });

    const balance = parenBalance(code);

    if (balance.opened) sawOpenParen = true;

    parenDepth += balance.delta;

    headerEndLine = line;

    if (sawOpenParen && parenDepth <= 0) break;

    if (!sawOpenParen && /[;{}]/.test(code)) return null;
  }

  if (!sawOpenParen || parenDepth > 0) return null;

  const header = headerLines
    .map((item) => item.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  const modifiersPattern = "((?:export\\s+)*)";

  let match = header.match(
    new RegExp(
      `^${modifiersPattern}(testcase|testfunction)\\s+([A-Za-z_]\\w*)\\s*\\((.*)\\)\\s*(?:\\{.*)?$`,
      "i",
    ),
  );

  if (match) {
    const kind = match[2].toLowerCase();

    return locatedMatch(
      headerLines,
      match[3],
      `${kind}|void`,
      vscode.SymbolKind.Function,

      headerEndLine,
      normalizeParameters(match[4]),
      match[1].trim(),
    );
  }

  match = header.match(
    new RegExp(
      `^${modifiersPattern}(OnMapObject\\w*)\\s*\\((.*)\\)\\s*(?:\\{.*)?$`,
      "i",
    ),
  );

  if (match) {
    const raw = match[2];

    return locatedMatch(
      headerLines,
      raw,
      "event|",
      vscode.SymbolKind.Event,

      headerEndLine,
      normalizeParameters(match[3]),
      match[1].trim(),
      `on ${raw.replace(/^on/i, "")}`,
    );
  }

  const typeAlt = RETURN_TYPES.join("|");

  match = header.match(
    new RegExp(
      `^${modifiersPattern}(?:dcl_)?(${typeAlt})\\s+([A-Za-z_]\\w*)\\s*\\((.*)\\)\\s*(?:\\{.*)?$`,
      "i",
    ),
  );

  if (!match) return null;

  return locatedMatch(
    headerLines,
    match[3],
    `function|${match[2].toLowerCase()}`,
    vscode.SymbolKind.Function,

    headerEndLine,
    normalizeParameters(match[4]),
    match[1].trim(),
  );
}

function codeBeforeOpeningBrace(line: string): string {
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line[index + 1];
    if (quote) {
      if (char === "\\" && next !== undefined) {
        index++;
        continue;
      }
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{") return line.slice(0, index);
  }
  return line;
}

function isDeclarationStart(line: string): boolean {
  const modifiers = "(?:export\\s+)*";
  const typeAlt = RETURN_TYPES.join("|");
  return new RegExp(
    `^\\s*${modifiers}(?:(?:testcase|testfunction|OnMapObject\\w*)\\b|(?:dcl_)?(?:${typeAlt})\\b|on\\b)`,
    "i",
  ).test(line);
}

function locatedMatch(
  headerLines: { text: string; line: number }[],
  rawName: string,
  detail: string,
  kind: vscode.SymbolKind,
  headerEndLine: number,
  parameters: string,
  modifiers: string,
  displayName = rawName,
): MatchInfo | null {
  const namePattern = new RegExp(`\\b${escapeRegExp(rawName)}\\b`);
  for (const headerLine of headerLines) {
    const index = headerLine.text.search(namePattern);
    if (index < 0) continue;
    return {
      name: displayName,
      detail,
      kind,
      nameLine: headerLine.line,
      nameStart: index,
      nameEnd: index + rawName.length,
      headerEndLine,
      parameters,
      modifiers,
    };
  }
  return null;
}

function parenBalance(line: string): { delta: number; opened: boolean } {
  let delta = 0;
  let opened = false;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line[index + 1];
    if (quote) {
      if (char === "\\" && next !== undefined) {
        index++;
        continue;
      }
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(") {
      delta++;
      opened = true;
    } else if (char === ")") delta--;
  }
  return { delta, opened };
}

function normalizeParameters(parameters: string): string {
  return parameters.replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scanVariablesBlock(
  doc: ScanDoc,
  startLine: number,
  endLine: number,
  fromComment: boolean,
  openBrace?: { line: number; character: number },
  closeBrace?: { line: number; character: number },
): vscode.DocumentSymbol[] {
  const activeLines: ScanLine[] = [];
  const commentedLines: ScanLine[] = [];
  let inBlockComment = false;
  let bodyStarted = false;
  for (let i = startLine; i <= endLine; i++) {
    const originalLine = doc.lineAt(i);
    let sourceLine: ScanLine | null = originalLine;
    if (openBrace) {
      if (i < openBrace.line) continue;
      sourceLine = blockContentLine(
        originalLine,
        i,
        startLine,
        endLine,
        openBrace,
        closeBrace,
      );
      bodyStarted = true;
    } else {
      if (!bodyStarted) {
        const open = originalLine.text.indexOf("{");
        if (open < 0) continue;
        sourceLine = {
          text: originalLine.text.slice(open + 1),
          sourceLine: originalLine.sourceLine,
          sourceText: originalLine.sourceText,
          colOffset: originalLine.colOffset + open + 1,
        };
        bodyStarted = true;
      }
      if (i === endLine) {
        const close = sourceLine.text.lastIndexOf("}");
        if (close >= 0)
          sourceLine = { ...sourceLine, text: sourceLine.text.slice(0, close) };
      }
    }
    if (!sourceLine) continue;
    const childLine = normalizeCommentedChildLine(sourceLine);
    if (childLine.commented) {
      commentedLines.push(childLine.line);
      continue;
    }
    const scanLine = childLine.line;
    if (!scanLine) continue;
    const cleaned = stripBlockComments(scanLine.text, inBlockComment);
    inBlockComment = cleaned.inBlockComment;
    activeLines.push({
      ...scanLine,
      text: stripTrailingLineComment(cleaned.text),
    });
  }
  commentedLines.push(
    ...collectBlockCommentLines(doc, startLine, endLine, openBrace, closeBrace),
  );
  const activeSymbols = symbolsFromVariableLines(activeLines, fromComment);
  const commentedSymbols = symbolsFromVariableLines(commentedLines, true);

  for (const symbol of commentedSymbols) {
    const owner = innermostStructAt(activeSymbols, symbol.selectionRange.start);
    if (!owner) {
      activeSymbols.push(symbol);
      continue;
    }
    if (parseSymbolDetail(symbol.detail).kind === "variable")
      symbol.kind = vscode.SymbolKind.Field;
    owner.children.push(symbol);
    owner.children.sort(
      (left, right) =>
        left.selectionRange.start.line - right.selectionRange.start.line,
    );
  }

  return activeSymbols.sort(
    (left, right) =>
      left.selectionRange.start.line - right.selectionRange.start.line,
  );
}

function innermostStructAt(
  symbols: readonly vscode.DocumentSymbol[],
  position: vscode.Position,
): vscode.DocumentSymbol | undefined {
  let match: vscode.DocumentSymbol | undefined;
  for (const symbol of symbols) {
    if (
      parseSymbolDetail(symbol.detail).kind !== "struct" ||
      !rangeContainsPosition(symbol.range, position)
    )
      continue;
    match = innermostStructAt(symbol.children, position) ?? symbol;
  }
  return match;
}

function rangeContainsPosition(
  range: vscode.Range,
  position: vscode.Position,
): boolean {
  return (
    comparePosition(position, range.start) >= 0 &&
    comparePosition(position, range.end) < 0
  );
}

function comparePosition(
  left: vscode.Position,
  right: vscode.Position,
): number {
  return left.line - right.line || left.character - right.character;
}

function blockContentLine(
  scanLine: ScanLine,
  line: number,
  startLine: number,
  endLine: number,
  openBrace?: { line: number; character: number },
  closeBrace?: { line: number; character: number },
): ScanLine | null {
  let text = scanLine.text;
  let colOffset = scanLine.colOffset;
  let trimStart = 0;
  if (openBrace) {
    if (line < openBrace.line) return null;
    if (line === openBrace.line) {
      trimStart = openBrace.character + 1;
      text = text.slice(trimStart);
      colOffset += trimStart;
    }
  } else if (line === startLine) {
    const open = text.indexOf("{");
    if (open < 0) return null;
    trimStart = open + 1;
    text = text.slice(trimStart);
    colOffset += trimStart;
  }
  if (closeBrace) {
    if (line === closeBrace.line) {
      const close = Math.max(0, closeBrace.character - trimStart);
      text = text.slice(0, close);
    }
  } else if (line === endLine) {
    const close = text.lastIndexOf("}");
    if (close >= 0) text = text.slice(0, close);
  }
  return {
    text,
    sourceLine: scanLine.sourceLine,
    sourceText: scanLine.sourceText,
    colOffset,
  };
}

interface ParsedVariable {
  displayName: string;
  name: string;
  nameStart: number;
  type: string;
  rangeStart: number;
  rangeEnd: number;
}

function parseVariableStatement(
  statement: string,
  statementStart: number,
  statementEnd: number,
): ParsedVariable[] {
  const parts = splitTopLevel(statement);
  if (parts.length === 0) return [];
  const firstCode = statement.search(/\S/);

  const first = parts[0];
  const firstLine = `${first.text};`;
  const isConst = /^\s*const\b/i.test(firstLine);
  const firstMatch = isConst
    ? firstLine.match(
        /^(\s*const\s+(?:\w+\s+)+?)([A-Za-z_]\w*)(?:\s*\[[^\]]*\]\s*)*\s*(=\s*[^;]+)?;/i,
      )
    : firstLine.match(
        /^(\s*(?:\w+\s+)+?)([A-Za-z_]\w*)(?:\s*\[[^\]]*\]\s*)*\s*(=\s*[^;]+)?;/,
      );
  if (!firstMatch) return [];

  const prefix = firstMatch[1].trim();
  const type = isConst ? "const" : prefix.split(/\s+/)[0];
  const parsed: ParsedVariable[] = [];
  const add = (
    part: { text: string; start: number },
    name: string,
    initPart: string,
    localName: number,
  ) => {
    const displayName = isConst
      ? `${prefix} ${name} ${initPart}`.replace(/\s+/g, " ").trim()
      : `${prefix} ${name}`.replace(/\s+/g, " ").trim();
    if (localName < 0) return;
    parsed.push({
      displayName,
      name,
      nameStart: statementStart + part.start + localName,
      type,
      rangeStart: statementStart + Math.max(firstCode, 0),
      rangeEnd: statementEnd,
    });
  };
  add(first, firstMatch[2], firstMatch[3] ?? "", firstMatch[1].length);

  for (const part of parts.slice(1)) {
    const match = part.text.match(
      /^\s*([A-Za-z_]\w*)(?:\s*\[[^\]]*\]\s*)*\s*(=\s*.*)?$/,
    );
    if (match) add(part, match[1], match[2] ?? "", part.text.search(/\S/));
  }
  return parsed;
}

function splitStatements(
  line: string,
): { text: string; start: number; end: number }[] {
  const statements: { text: string; start: number; end: number }[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    const next = line[index + 1];
    if (quote) {
      if (char === "\\" && next !== undefined) {
        index++;
        continue;
      }
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth++;
    else if (char === ")" || char === "]" || char === "}")
      depth = Math.max(0, depth - 1);
    else if (char === ";" && depth === 0) {
      statements.push({
        text: line.slice(start, index),
        start,
        end: index + 1,
      });
      start = index + 1;
    }
  }
  return statements.filter((statement) => statement.text.trim().length > 0);
}

function splitTopLevel(text: string): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (quote) {
      if (ch === "\\" && next !== undefined) {
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}")
      depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push({ text: text.slice(start, i), start });
      start = i + 1;
    }
  }
  parts.push({ text: text.slice(start), start });
  return parts.filter((part) => part.text.trim().length > 0);
}

interface MappedText {
  text: string;
  positions: { line: ScanLine; column: number }[];
}

function symbolsFromVariableLines(
  lines: ScanLine[],
  fromComment: boolean,
): vscode.DocumentSymbol[] {
  const symbols: vscode.DocumentSymbol[] = [];
  let pending: ScanLine[] = [];
  for (const line of lines) {
    if (pending.length > 0) {
      pending.push(line);
      const mapped = combineLines(pending);
      if (splitStatements(mapped.text).length > 0) {
        symbols.push(
          ...symbolsFromMappedVariableText(mapped, fromComment, false),
        );
        pending = [];
      }
      continue;
    }

    const mapped = combineLines([line]);
    const complete = splitStatements(mapped.text).length > 0;
    if (complete)
      symbols.push(
        ...symbolsFromMappedVariableText(mapped, fromComment, false),
      );
    else if (
      beginsMultilineVariable(line.text) ||
      beginsTypeDefinition(line.text)
    )
      pending = [line];
  }
  return symbols;
}

function symbolsFromMappedVariableText(
  mapped: MappedText,
  fromComment: boolean,
  fields: boolean,
): vscode.DocumentSymbol[] {
  const symbols: vscode.DocumentSymbol[] = [];
  for (const statement of splitStatements(mapped.text)) {
    const definition = makeTypeDefinitionSymbol(mapped, statement, fromComment);
    if (definition) {
      symbols.push(definition);
      continue;
    }
    for (const variable of parseVariableStatement(
      statement.text,
      statement.start,
      statement.end,
    )) {
      symbols.push(
        makeVariableSymbol(
          mapped,
          variable,
          fromComment,
          fields ? vscode.SymbolKind.Field : vscode.SymbolKind.Variable,
        ),
      );
    }
  }
  return symbols;
}

function makeTypeDefinitionSymbol(
  mapped: MappedText,
  statement: { text: string; start: number; end: number },
  fromComment: boolean,
): vscode.DocumentSymbol | null {
  const header = statement.text.match(
    /^(\s*(?:struct|enum)\s+)([A-Za-z_]\w*)\s*\{/i,
  );
  if (!header) return null;

  const openBrace = header[0].lastIndexOf("{");
  const closeBrace = matchingClosingBrace(statement.text, openBrace);
  if (closeBrace < 0) return null;

  const name = header[2];
  const isEnum = /^\s*enum\b/i.test(header[1]);
  const nameInStatement = header[1].length;
  const firstCode = statement.text.search(/\S/);
  const nameStart = statement.start + nameInStatement;
  const rangeStart = statement.start + Math.max(firstCode, 0);
  const rangeEnd = statement.end;
  const mappedNameStart = mappedPosition(mapped, nameStart);
  const mappedNameEnd = mappedPosition(
    mapped,
    nameStart + name.length - 1,
    true,
  );
  const mappedRangeStart = mappedPosition(mapped, rangeStart);
  const mappedRangeEnd = mappedPosition(mapped, rangeEnd - 1, true);
  const symbol = new vscode.DocumentSymbol(
    name,
    withExtra(isEnum ? "enum|" : "struct|", fromComment, null),
    isEnum ? vscode.SymbolKind.Enum : vscode.SymbolKind.Struct,
    new vscode.Range(
      mappedRangeStart.line.sourceLine,
      mapCol(mappedRangeStart.line, mappedRangeStart.column),
      mappedRangeEnd.line.sourceLine,
      mapCol(mappedRangeEnd.line, mappedRangeEnd.column),
    ),
    new vscode.Range(
      mappedNameStart.line.sourceLine,
      mapCol(mappedNameStart.line, mappedNameStart.column),
      mappedNameEnd.line.sourceLine,
      mapCol(mappedNameEnd.line, mappedNameEnd.column),
    ),
  );

  const body = sliceMappedText(
    mapped,
    statement.start + openBrace + 1,
    statement.start + closeBrace,
  );
  if (isEnum) {
    for (const part of splitTopLevel(body.text)) {
      const member = part.text.match(/^(\s*)([A-Za-z_]\w*)\s*(?:=[\s\S]*)?$/);
      if (!member) continue;
      const start = part.start + member[1].length;
      symbol.children.push(
        makeVariableSymbol(
          body,
          {
            displayName: member[2],
            name: member[2],
            nameStart: start,
            type: "enum",
            rangeStart: start,
            rangeEnd: part.start + part.text.trimEnd().length,
          },
          fromComment,
          vscode.SymbolKind.EnumMember,
        ),
      );
    }
  } else {
    symbol.children.push(
      ...symbolsFromMappedVariableText(body, fromComment, true),
    );
  }
  symbol.children.sort(
    (left, right) =>
      left.selectionRange.start.line - right.selectionRange.start.line,
  );
  return symbol;
}

function matchingClosingBrace(text: string, openBrace: number): number {
  let depth = 0;
  let quote = "";
  for (let index = openBrace; index < text.length; index++) {
    const char = text[index];
    const next = text[index + 1];
    if (quote) {
      if (char === "\\" && next !== undefined) {
        index++;
        continue;
      }
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return index;
  }
  return -1;
}

function sliceMappedText(
  mapped: MappedText,
  start: number,
  end: number,
): MappedText {
  return {
    text: mapped.text.slice(start, end),
    positions: mapped.positions.slice(start, end),
  };
}

function beginsMultilineVariable(line: string): boolean {
  if (splitStatements(line).length > 0) return false;
  return /^\s*(?:const\s+)?(?:\w+\s+)+[A-Za-z_]\w*(?:\s*\[[^\]]*\]\s*)*\s*=/.test(
    line,
  );
}

function beginsTypeDefinition(line: string): boolean {
  return /^\s*(?:struct|enum)\s+[A-Za-z_]\w*\s*(?:\{|$)/i.test(line);
}

function combineLines(lines: ScanLine[]): MappedText {
  let text = "";
  const positions: { line: ScanLine; column: number }[] = [];
  for (const line of lines) {
    if (text) {
      text += "\n";
      const previous = positions[positions.length - 1];
      positions.push(previous ?? { line, column: 0 });
    }
    for (let column = 0; column < line.text.length; column++) {
      text += line.text[column];
      positions.push({ line, column });
    }
  }
  return { text, positions };
}

function makeVariableSymbol(
  mapped: MappedText,
  variable: ParsedVariable,
  fromComment: boolean,
  kind: vscode.SymbolKind = vscode.SymbolKind.Variable,
): vscode.DocumentSymbol {
  const nameStart = mappedPosition(mapped, variable.nameStart);
  const nameEnd = mappedPosition(
    mapped,
    variable.nameStart + variable.name.length - 1,
    true,
  );
  const rangeStart = mappedPosition(mapped, variable.rangeStart);
  const rangeEnd = mappedPosition(mapped, variable.rangeEnd - 1, true);
  return new vscode.DocumentSymbol(
    variable.displayName,
    withExtra(`variable|${variable.type}`, fromComment, null),
    kind,
    new vscode.Range(
      rangeStart.line.sourceLine,
      mapCol(rangeStart.line, rangeStart.column),
      rangeEnd.line.sourceLine,
      mapCol(rangeEnd.line, rangeEnd.column),
    ),
    new vscode.Range(
      nameStart.line.sourceLine,
      mapCol(nameStart.line, nameStart.column),
      nameEnd.line.sourceLine,
      mapCol(nameEnd.line, nameEnd.column),
    ),
  );
}

function mappedPosition(
  mapped: MappedText,
  index: number,
  after = false,
): { line: ScanLine; column: number } {
  const safeIndex = Math.max(0, Math.min(index, mapped.positions.length - 1));
  const position = mapped.positions[safeIndex];
  return { line: position.line, column: position.column + (after ? 1 : 0) };
}

function extractGroupFromScanDoc(doc: ScanDoc, line: number): string | null {
  if (line <= 0) return null;
  let insideBlockComment = false;
  for (let i = line - 1; i >= 0; i--) {
    const text = doc.lineAt(i).text.trim();
    if (!text) continue;

    const marker = text.match(/^\/\/\/\s*<(.+?)>/);
    if (marker) return marker[1].trim();

    if (text.startsWith("//")) continue;
    if (insideBlockComment) {
      if (text.startsWith("/*")) insideBlockComment = false;
      continue;
    }
    if (text.startsWith("/*") && text.endsWith("*/")) continue;
    if (text.endsWith("*/")) {
      insideBlockComment = true;
      continue;
    }
    return null;
  }
  return null;
}

function* findBodyEnd(
  doc: ScanDoc,
  startLine: number,
  noBraceFallback: number,
  initialInBlockComment = false,
): Generator<void, BodyEnd> {
  let depth = 0;
  let started = false;
  let bodyStart: { line: number; character: number } | undefined;
  let openBrace: { line: number; character: number } | undefined;
  let inBlockComment = initialInBlockComment;
  for (let i = startLine; i < doc.lineCount; i++) {
    yield;
    const line = doc.lineAt(i).text;
    let quote = "";
    for (let j = 0; j < line.length; j++) {
      if (j % 4096 === 0) yield;
      const ch = line[j];
      const next = line[j + 1];

      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          j++;
        }
        continue;
      }
      if (quote) {
        if (ch === "\\" && next !== undefined) {
          j++;
          continue;
        }
        if (ch === quote) quote = "";
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        j++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "{") {
        depth++;
        if (!started) {
          const sourceLine = doc.lineAt(i);
          openBrace = { line: i, character: j };
          bodyStart = {
            line: sourceLine.sourceLine,
            character: mapCol(sourceLine, j + 1),
          };
        }
        started = true;
      } else if (ch === "}") {
        depth--;
        if (started && depth === 0)
          return {
            line: i,
            character: j + 1,
            closed: true,
            bodyStart,
            openBrace,
          };
      }
    }
    if (started && depth <= 0)
      return {
        line: i,
        character: line.length,
        closed: true,
        bodyStart,
        openBrace,
      };
  }
  const line = started
    ? doc.lineCount - 1
    : Math.min(noBraceFallback, doc.lineCount - 1);
  return {
    line,
    character: doc.lineAt(line).text.length,
    closed: false,
    bodyStart,
    openBrace,
  };
}
