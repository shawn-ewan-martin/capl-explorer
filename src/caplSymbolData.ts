import * as vscode from "vscode";

export type TopCategory =
  | "includes"
  | "variables"
  | "system"
  | "valueObjects"
  | "can"
  | "diagnostics"
  | "mapWindow"
  | "testSupport"
  | "functions"
  | "testFunctions"
  | "testCases"
  | "testControl";

export interface ParsedSymbolDetail {
  kind: string;
  type: string;
  extra: string;
}

export interface CaplSymbolDisplay {
  name: string;
  detail: string;
}

export interface CaplSymbolEntry {
  symbol: vscode.DocumentSymbol;
  category: TopCategory;
  kind: string;
  group: string | null;
  commented: boolean;
  display: CaplSymbolDisplay;
  originalLine: string;
}

export const CATEGORY_ORDER: TopCategory[] = [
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

export const CATEGORY_LABEL: Record<TopCategory, string> = {
  includes: vscode.l10n.t("Includes"),
  variables: vscode.l10n.t("Variables"),
  system: vscode.l10n.t("System"),
  valueObjects: vscode.l10n.t("Value Objects"),
  can: vscode.l10n.t("CAN"),
  diagnostics: vscode.l10n.t("Diagnostics"),
  mapWindow: vscode.l10n.t("Map Window"),
  testSupport: vscode.l10n.t("Test Support"),
  functions: vscode.l10n.t("Functions"),
  testFunctions: vscode.l10n.t("Test Functions"),
  testCases: vscode.l10n.t("Test Cases"),
  testControl: vscode.l10n.t("Test Control"),
};

const EVENT_SUBSYSTEM: Record<string, TopCategory> = {
  busoff: "can",
  erroractive: "can",
  errorframe: "can",
  errorpassive: "can",
  warninglimit: "can",
  message: "can",
  onmapobjectclick: "mapWindow",
  mapobjectclick: "mapWindow",
  diagrequest: "diagnostics",
  diagrequestsent: "diagnostics",
  diagresponse: "diagnostics",
  testcontextcompleted: "testSupport",
  start: "system",
  prestart: "system",
  prestop: "system",
  stopmeasurement: "system",
  key: "system",
  timer: "system",
  mstimer: "system",
  "*": "system",
  replaysourcestatuschanged: "system",
  scopeevent: "system",
  offlinesourcestatuschanged: "system",
  envvar: "valueObjects",
  envvar_predefined: "valueObjects",
  signal: "valueObjects",
  signal_update: "valueObjects",
  sysvar: "valueObjects",
  sysvar_update: "valueObjects",
  value_change: "valueObjects",
  value_update: "valueObjects",
};

export function parseSymbolDetail(detail: string): ParsedSymbolDetail {
  const parts = detail.split("|");
  return {
    kind: parts[0] ?? "",
    type: parts[1] ?? "",
    extra: parts.slice(2).join("|"),
  };
}

export function appendSymbolMetadata(
  detail: string,
  commented: boolean,
  group: string | null,
  metadata: string[] = [],
): string {
  const extras = [...metadata];
  if (commented) extras.push("commented");
  if (group) extras.push(`group=${encodeURIComponent(group)}`);
  return extras.length > 0 ? `${detail}|${extras.join(";")}` : detail;
}

export function isCommentedSymbol(symbol: vscode.DocumentSymbol): boolean {
  return parseSymbolDetail(symbol.detail)
    .extra.split(";")
    .includes("commented");
}

export function groupFromDetail(detail: string): string | null {
  return metadataValue(detail, "group");
}

export function metadataValue(detail: string, key: string): string | null {
  const prefix = `${key}=`;
  const part = parseSymbolDetail(detail)
    .extra.split(";")
    .find((value) => value.startsWith(prefix));
  if (!part) return null;
  const encoded = part.slice(prefix.length);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export function classifySymbol(symbol: vscode.DocumentSymbol): TopCategory {
  const { kind } = parseSymbolDetail(symbol.detail);
  if (kind === "includeBlock" || kind === "include") return "includes";
  if (
    kind === "variableBlock" ||
    kind === "variable" ||
    kind === "struct" ||
    kind === "enum"
  )
    return "variables";
  if (kind === "testcase") return "testCases";
  if (kind === "testfunction") return "testFunctions";
  if (kind === "function") return "functions";
  if (kind === "event")
    return EVENT_SUBSYSTEM[eventTypeOf(symbol.name)] ?? "can";
  return "testControl";
}

const entryCache = new WeakMap<
  vscode.TextDocument,
  {
    version: number;
    symbols: vscode.DocumentSymbol[];
    entries: CaplSymbolEntry[];
  }
>();

export function collectCaplSymbolEntries(
  document: vscode.TextDocument,
  symbols: vscode.DocumentSymbol[],
): CaplSymbolEntry[] {
  const cached = entryCache.get(document);
  if (cached?.version === document.version && cached.symbols === symbols)
    return cached.entries;
  const entries: CaplSymbolEntry[] = [];

  const add = (symbol: vscode.DocumentSymbol, group: string | null = null) => {
    const detail = parseSymbolDetail(symbol.detail);
    entries.push({
      symbol,
      category: classifySymbol(symbol),
      kind: detail.kind,
      group,
      commented: isCommentedSymbol(symbol),
      display: symbolDisplay(document, symbol, detail),
      originalLine: getOriginalLine(document, symbol.selectionRange.start.line),
    });
  };

  for (const symbol of symbols) {
    const detail = parseSymbolDetail(symbol.detail);
    if (detail.kind === "includeBlock" || detail.kind === "variableBlock") {
      for (const child of symbol.children) add(child, null);
      continue;
    }
    if (detail.kind === "include" || detail.kind === "variable") {
      add(symbol, null);
      continue;
    }
    add(
      symbol,
      groupFromDetail(symbol.detail) ??
        findGroupBefore(document, symbol.selectionRange.start.line),
    );
  }

  entryCache.set(document, { version: document.version, symbols, entries });
  return entries;
}

export function stableCallableDetail(detail: string): string {
  return detail.replace(
    /\(([^()]*)\)/,
    (_match, parameters: string) =>
      "(" +
      parameters
        .split(",")
        .map((parameter) =>
          parameter
            .trim()
            .replace(
              /\b[A-Za-z_]\w*\s*((?:\[[^\]]*\]\s*)*)$/,
              (tail, arrays: string, offset: number) =>
                offset > 0 ? arrays : tail,
            )
            .replace(/\s+/g, " ")
            .trim(),
        )
        .join(",") +
      ")",
  );
}

export function symbolDisplay(
  document: vscode.TextDocument,
  symbol: vscode.DocumentSymbol,
  detail: ParsedSymbolDetail = parseSymbolDetail(symbol.detail),
): CaplSymbolDisplay {
  let name = symbol.name;
  let displayDetail = "";

  if (detail.kind === "include") {
    displayDetail = detail.type;
  } else if (
    detail.kind === "variable" ||
    detail.kind === "struct" ||
    detail.kind === "enum"
  ) {
    name = document.getText(symbol.selectionRange) || symbol.name;
    displayDetail =
      detail.kind === "struct" || detail.kind === "enum"
        ? detail.kind
        : detail.type;
  } else if (detail.kind === "function") {
    displayDetail = callableDetail(symbol.detail, detail.type);
  } else if (detail.kind === "testfunction") {
    displayDetail = callableDetail(symbol.detail, "testfunction");
  } else if (detail.kind === "testcase") {
    displayDetail = callableDetail(symbol.detail, "testcase");
  }

  return { name, detail: displayDetail };
}

export function findGroupBefore(
  document: vscode.TextDocument,
  line: number,
): string | null {
  if (line <= 0) return null;
  let insideBlockComment = false;
  for (let current = line - 1; current >= 0; current--) {
    const text = document.lineAt(current).text.trim();
    if (!text) continue;

    const marker = text.match(/^\/\/\/\s*<(.+?)>/);
    if (marker) return marker[1].trim() || null;

    if (text.startsWith("//")) {
      if (looksLikeCommentedCode(text)) return null;
      continue;
    }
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

export function getOriginalLine(
  document: vscode.TextDocument | null,
  line: number,
): string {
  if (!document || line < 0 || line >= document.lineCount) return "";
  return document.lineAt(line).text;
}

function callableDetail(detail: string, prefix: string): string {
  const modifiers = metadataValue(detail, "modifiers");
  const parameters = metadataValue(detail, "parameters") ?? "";
  return `${modifiers ? `${modifiers} ` : ""}${prefix} (${parameters})`;
}

function eventTypeOf(name: string): string {
  const lower = name.toLowerCase();
  const onIndex = lower.indexOf("on ");
  const rest = onIndex >= 0 ? name.slice(onIndex + 3).trim() : name.trim();
  const identifier = rest.match(/^[A-Za-z_]\w*/);
  return identifier
    ? identifier[0].toLowerCase()
    : (rest.split(/\s+/)[0] ?? "").toLowerCase();
}

function looksLikeCommentedCode(text: string): boolean {
  let body = text.slice(2);
  if (body.startsWith(" ")) body = body.slice(1);
  const trimmed = body.trim();
  if (!trimmed) return false;
  if (/^\/\/\/\s*<.+?>/.test(trimmed)) return false;
  if (/^[{}]$/.test(trimmed)) return true;
  if (
    /^(?:return|if|else|for|while|switch|case|break|continue)\b/i.test(trimmed)
  )
    return true;
  if (/^#include\s+["<][^">]+[">]/i.test(trimmed)) return true;
  if (/^(?:dcl_)?variables\b/i.test(trimmed) || /^includes\b/i.test(trimmed))
    return true;
  if (/^(?:testcase|testfunction)\s+[A-Za-z_]\w*\s*\(/i.test(trimmed))
    return true;
  if (/^on\s+[^{}]+(?:\{|$)/i.test(trimmed)) return true;
  if (/^[A-Za-z_]\w*(?:\s+[A-Za-z_]\w*)+\s*\(/.test(trimmed)) return true;
  if (
    /^[A-Za-z_]\w*(?:\s+[A-Za-z_]\w*)+\s+[A-Za-z_]\w*(?:\[[^\]]*\])?\s*(?:=.*)?;/.test(
      trimmed,
    )
  )
    return true;
  if (/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*|\([^)]*\)|\[[^\]]*\])?\s*=/.test(trimmed))
    return true;
  return false;
}
