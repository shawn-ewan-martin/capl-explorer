import { AsyncLocalStorage } from "async_hooks";
import { createHash } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { reportError } from "./output";

interface Session {
  readonly documents: Map<vscode.TextDocument, DocumentSnapshot>;
  readonly settlingDocuments: Set<string>;
  readonly settledDocuments: Set<string>;
  readonly cancellation: vscode.CancellationTokenSource;
  readonly failures: Set<string>;
  readonly root: string;
  invalidationReason?: string;
  invalidationRetryable: boolean;
}
interface DocumentSnapshot {
  readonly version: number;
  readonly fingerprint: string;
}
const sessions = new AsyncLocalStorage<Session>();
const activeSessions = new Set<Session>();
const resultVersions = new WeakMap<
  object,
  Map<vscode.TextDocument, DocumentSnapshot>
>();
const resultRoots = new WeakMap<object, string>();
interface ResultContext {
  readonly snapshot: string;
  readonly current: () => string;
}
const resultContexts = new WeakMap<object, ResultContext>();
function openedContext(): string {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter(
      (tab) =>
        tab.input instanceof vscode.TabInputText &&
        /\.(can|cin)$/i.test(tab.input.uri.fsPath),
    )
    .map((tab) => (tab.input as vscode.TabInputText).uri.toString())
    .sort()
    .join("|");
}
export function searchResultDependencies(result: object): {
  files: string[];
  root?: string;
} {
  return {
    files: [...(resultVersions.get(result)?.keys() ?? [])].map((document) =>
      document.uri.toString(),
    ),
    root: resultRoots.get(result),
  };
}
export function isSearchResultCurrent(result: object): boolean {
  return !searchResultInvalidationReason(result);
}
export function searchResultInvalidationReason(
  result: object,
): string | undefined {
  const changed = [...(resultVersions.get(result) ?? [])].find(
    ([document, snapshot]) =>
      documentFingerprint(document) !== snapshot.fingerprint,
  );
  if (changed) return vscode.l10n.t("Dependent document changed: {0}", changed[0].uri.fsPath);
  const context = resultContexts.get(result);
  if (context && context.snapshot !== context.current())
    return vscode.l10n.t("CAPL search context no longer matches its snapshot.");
  return undefined;
}
function isWithinRoot(filePath: string, root: string): boolean {
  const normalizedRoot = root.toLowerCase();
  const prefix = normalizedRoot.endsWith(path.sep)
    ? normalizedRoot
    : normalizedRoot + path.sep;
  return filePath.toLowerCase().startsWith(prefix);
}

export function notifySearchFileChange(uri: vscode.Uri): void {
  if (!/\.(can|cin)$/i.test(uri.fsPath)) return;
  for (const session of activeSessions) {
    if (
      isWithinRoot(uri.fsPath, session.root) ||
      [...session.documents.keys()].some(
        (document) => document.uri.toString() === uri.toString(),
      )
    ) {
      session.invalidationReason = vscode.l10n.t("Set of CAPL files changed: {0}", uri.fsPath);
      session.invalidationRetryable = false;
      session.cancellation.cancel();
    }
  }
}
export class NavigationInvalidatedError extends Error {
  constructor(
    readonly reason = vscode.l10n.t("A search dependency has changed."),
    readonly retryable = false,
  ) {
    super(reason);
  }
}

export function searchIsComplete(): boolean {
  const session = sessions.getStore();
  return (
    !session ||
    (!session.failures.size &&
      !session.cancellation.token.isCancellationRequested &&
      [...session.documents].every(
        ([document, snapshot]) =>
          documentFingerprint(document) === snapshot.fingerprint,
      ))
  );
}

export function recordSearchFailure(context: string, error: unknown): void {
  const session = sessions.getStore();
  if (session?.cancellation.token.isCancellationRequested) return;
  if (!session?.failures.has(context)) reportError(context, error);
  session?.failures.add(context);
}

export async function openSearchDocument(
  uri: vscode.Uri,
): Promise<vscode.TextDocument> {
  const session = sessions.getStore();
  const key = uri.toString();
  const alreadyOpen = vscode.workspace.textDocuments.some(
    (document) => document.uri.toString() === key,
  );
  const needsSettling =
    !!session && !session.settledDocuments.has(key) && !alreadyOpen;
  if (needsSettling) session.settlingDocuments.add(key);
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    if (needsSettling) {
      await waitForDocumentToSettle(document, uri);
      session.settledDocuments.add(key);
    }
    if (session && !session.documents.has(document))
      session.documents.set(document, documentSnapshot(document));
    return document;
  } catch (error) {
    recordSearchFailure(vscode.l10n.t("Reading {0}", uri.fsPath), error);
    throw error;
  } finally {
    session?.settlingDocuments.delete(key);
  }
}

async function waitForDocumentToSettle(
  document: vscode.TextDocument,
  uri: vscode.Uri,
): Promise<void> {
  let expectedEncoding936: string | undefined;
  try {
    const bytes = await vscode.workspace.fs.readFile(uri);
    const header = Buffer.from(bytes).subarray(0, 80).toString("ascii");
    if (/Encoding\s*:\s*936/i.test(header))
      expectedEncoding936 = new TextDecoder("gbk").decode(bytes);
  } catch {
  }
  const normalizedExpectedEncoding936 =
    expectedEncoding936 === undefined
      ? undefined
      : comparableDocumentText(expectedEncoding936);
  const settleDelayMs = document.lineCount > 2000 ? 160 : 80;
  if (
    normalizedExpectedEncoding936 !== undefined &&
    comparableDocumentText(document.getText()) === normalizedExpectedEncoding936
  )
    return;
  await new Promise<void>((resolve) => {
    let quietTimer: NodeJS.Timeout;
    let maximumTimer: NodeJS.Timeout | undefined;
    const finish = () => {
      clearTimeout(quietTimer);
      if (maximumTimer) clearTimeout(maximumTimer);
      subscription.dispose();
      resolve();
    };
    const resetQuietTimer = () => {
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, settleDelayMs);
    };
    const subscription = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document !== document || !event.contentChanges.length) return;
      if (normalizedExpectedEncoding936 !== undefined) {
        if (
          comparableDocumentText(document.getText()) ===
          normalizedExpectedEncoding936
        )
          finish();
      } else {
        resetQuietTimer();
      }
    });
    quietTimer = setTimeout(
      finish,
      expectedEncoding936 === undefined ? settleDelayMs : 3000,
    );
    if (expectedEncoding936 !== undefined) maximumTimer = quietTimer;
  });
}

function comparableDocumentText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function trackSearchDocument(document: vscode.TextDocument): void {
  const session = sessions.getStore();
  if (session && !session.documents.has(document))
    session.documents.set(document, documentSnapshot(document));
}

function documentFingerprint(document: vscode.TextDocument): string {
  return createHash("sha1").update(document.getText()).digest("hex");
}

function documentSnapshot(document: vscode.TextDocument): DocumentSnapshot {
  return {
    version: document.version,
    fingerprint: documentFingerprint(document),
  };
}

function isLikelyFullDocumentReplacement(
  event: vscode.TextDocumentChangeEvent,
): boolean {
  if (event.contentChanges.length !== 1) return false;
  const change = event.contentChanges[0];
  const startsNearBeginning =
    change.range.start.line <= 8 && change.range.start.character === 0;
  const reachesEnd =
    change.range.end.line >= Math.max(0, event.document.lineCount - 2);
  const large =
    change.rangeLength >= 16 * 1024 || change.text.length >= 16 * 1024;
  return startsNearBeginning && reachesEnd && large;
}

function trackCachedResultDocuments(session: Session, result: object): void {
  for (const [document, snapshot] of resultVersions.get(result) ?? []) {
    if (!session.documents.has(document))
      session.documents.set(document, snapshot);
  }
}

export async function runNavigationSession<T extends object>(
  document: vscode.TextDocument,
  name: string,
  token: vscode.CancellationToken | undefined,
  work: (token: vscode.CancellationToken) => Promise<T | undefined>,
  projectRoot?: vscode.Uri,
  currentContext: () => string = openedContext,
): Promise<(T & { incomplete?: boolean }) | undefined> {
  const cancellation = new vscode.CancellationTokenSource();
  if (token?.isCancellationRequested) cancellation.cancel();
  const linked = token?.onCancellationRequested?.(() => cancellation.cancel());
  const effectiveToken: vscode.CancellationToken = {
    get isCancellationRequested() {
      return (
        cancellation.token.isCancellationRequested ||
        !!token?.isCancellationRequested
      );
    },
    onCancellationRequested: cancellation.token.onCancellationRequested,
  };
  const root = (
    vscode.workspace.getWorkspaceFolder(document.uri)?.uri.fsPath ??
    projectRoot?.fsPath ??
    path.dirname(document.uri.fsPath)
  ).toLowerCase();
  const session: Session = {
    documents: new Map([[document, documentSnapshot(document)]]),
    settlingDocuments: new Set(),
    settledDocuments: new Set([document.uri.toString()]),
    cancellation,
    failures: new Set(),
    root,
    invalidationRetryable: false,
  };

  const context = currentContext();
  activeSessions.add(session);
  const changed = vscode.workspace.onDidChangeTextDocument((event) => {
    if (!event.contentChanges.length) return;
    if (session.settlingDocuments.has(event.document.uri.toString())) return;
    const inScope = isWithinRoot(event.document.uri.fsPath, root);
    const lowerName = name.toLowerCase();
    const addsRelevantText = event.contentChanges.some(
      (change) =>
        change.text.toLowerCase().includes(lowerName) ||
        /#\s*(include|define)\b/i.test(change.text),
    );
    const tracked = session.documents.get(event.document);
    const trackedContentChanged =
      tracked && documentFingerprint(event.document) !== tracked.fingerprint;
    if (
      trackedContentChanged ||
      (inScope &&
        /\.(can|cin)$/i.test(event.document.fileName) &&
        addsRelevantText)
    ) {
      const changes = event.contentChanges
        .slice(0, 3)
        .map((change) => {
          const range = `${change.range.start.line + 1}:${change.range.start.character + 1}-${change.range.end.line + 1}:${change.range.end.character + 1}`;
          const preview = JSON.stringify(change.text.slice(0, 120));
          return `${range}, replaced=${change.rangeLength}, inserted=${preview}`;
        })
        .join(" | ");
      session.invalidationReason = trackedContentChanged
        ? vscode.l10n.t("Previously read dependency changed: {0} ({1})", event.document.uri.fsPath, changes)
        : vscode.l10n.t("A file not yet read gained a relevant identifier or include: {0} ({1})", event.document.uri.fsPath, changes);
      session.invalidationRetryable = isLikelyFullDocumentReplacement(event);
      cancellation.cancel();
    }
  });
  const fileSubscriptions = [
    vscode.workspace.onDidCreateFiles((event) =>
      event.files.forEach(notifySearchFileChange),
    ),
    vscode.workspace.onDidDeleteFiles((event) =>
      event.files.forEach(notifySearchFileChange),
    ),
    vscode.workspace.onDidRenameFiles((event) =>
      event.files.forEach((file) => {
        notifySearchFileChange(file.oldUri);
        notifySearchFileChange(file.newUri);
      }),
    ),
  ];
  try {
    return await sessions.run(session, async () => {
      const result = await work(effectiveToken);
      if (result) trackCachedResultDocuments(session, result);
      if (token?.isCancellationRequested) return undefined;
      if (effectiveToken.isCancellationRequested)
        throw new NavigationInvalidatedError(
          session.invalidationReason ?? vscode.l10n.t("Search cancellation requested."),
          session.invalidationRetryable,
        );
      const changedDocument = [...session.documents].find(
        ([doc, snapshot]) => documentFingerprint(doc) !== snapshot.fingerprint,
      );
      if (changedDocument)
        throw new NavigationInvalidatedError(
          vscode.l10n.t("Dependent document changed: {0}", changedDocument[0].uri.fsPath),
        );
      if (context !== currentContext())
        throw new NavigationInvalidatedError(
          vscode.l10n.t("CAPL search context changed during scanning."),
        );
      if (!result && session.failures.size)
        throw new Error(
          vscode.l10n.t("Some files could not be read, so the results could not be verified. See the CAPL Explorer output."),
        );
      const published =
        result && session.failures.size
          ? { ...result, incomplete: true }
          : result;
      if (published) {
        if (!resultVersions.has(published)) {
          resultVersions.set(published, new Map(session.documents));
          resultRoots.set(published, root);
        }
        resultContexts.set(published, {
          snapshot: context,
          current: currentContext,
        });
      }
      return published;
    });
  } finally {
    activeSessions.delete(session);
    changed.dispose();
    linked?.dispose();
    fileSubscriptions.forEach((subscription) => subscription.dispose());
    cancellation.dispose();
  }
}
