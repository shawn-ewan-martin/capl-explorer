import * as path from "path";
import * as fs from "fs";
import * as vscode from "vscode";
import { caplDocumentModelService } from "./caplDocumentService";
import type { CaplDocumentSnapshot } from "./caplDocumentService";
import { isCommentedSymbol, parseSymbolDetail } from "./caplSymbolData";
import { SearchCheckpoint } from "./searchCheckpoint";
import { IntervalIndex } from "./intervalIndex";
import {
  isSearchResultCurrent,
  NavigationInvalidatedError,
  notifySearchFileChange,
  openSearchDocument,
  recordSearchFailure,
  runNavigationSession,
  searchIsComplete,
  trackSearchDocument,
} from "./navigationSession";

const CAPL_FILE = /\.(can|cin)$/i;
const MAX_NAVIGATION_CACHE_FILES = 512;
const MAX_REFERENCE_RESULT_CACHE = 32;
const MAX_INCLUDE_CACHE = 512;
const MAX_PROJECT_FILES_CACHE = 32;
const MAX_ADDITIONAL_WATCHERS = 512;
const MAX_REFERENCE_QUERY_RETRIES = 2;
const REFERENCE_QUERY_RETRY_DELAYS_MS = [120, 300] as const;
const symbolProvider = caplDocumentModelService;
const DECLARATION_STOP_WORDS = new Set([
  "return",
  "break",
  "continue",
  "goto",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "on",
  "testcase",
  "testfunction",
]);
const SOURCELESS_CAPL_FUNCTIONS = new Set([
  "testwaitforalljoinedevents",
  "testwaitforanyjoinedevent",
  "testwaitfordiagrequestsent",
  "testwaitfordiagresponse",
  "testwaitforgeneratekeyfromseed",
  "testwaitformessage",
  "testwaitforsignalinrange",
  "testwaitfortextevent",
  "testwaitfortimeout",
]);

export interface CaplReferenceMatch {
  readonly location: vscode.Location;
  readonly isDefinition: boolean;
  readonly lineText: string;
}

export interface CaplReferenceSearchResult {
  readonly incomplete?: boolean;
  readonly unresolved?: boolean;
  readonly name: string;
  readonly matches: CaplReferenceMatch[];
  readonly searchedFiles: number;
}

export interface CaplDefinitionSearchResult {
  readonly incomplete?: boolean;
  readonly name: string;
  readonly candidates: vscode.Location[];
}

interface CachedReferenceResult {
  readonly estimatedBytes: number;
  readonly result: CaplReferenceSearchResult;
  readonly files: ReadonlySet<string>;
  readonly scannedFiles: ReadonlySet<string>;
}

interface CaplNavigationTarget {
  readonly name: string;
  readonly definition: vscode.Location;
  readonly scope?: vscode.Range;
}

interface CaplNavigationResolution {
  readonly name: string;
  readonly targets: CaplNavigationTarget[];
}

interface CollectedDefinitionCandidates {
  readonly locations: vscode.Location[];
  readonly scannedDocuments: Set<string>;
}

interface ReferenceSearchScope {
  readonly documents: vscode.TextDocument[];
  readonly scannedFiles: vscode.Uri[];
}

interface NavigationQueryContext {
  openedDocuments?: Promise<vscode.TextDocument[]>;
  readonly documentSnapshots: Map<vscode.TextDocument, CaplDocumentSnapshot>;
  readonly includeClosures: Map<string, Promise<ReadonlySet<string>>>;
  readonly collectedDefinitions: Map<
    string,
    Promise<CollectedDefinitionCandidates>
  >;
  readonly declaredTypes: Map<string, Promise<string | undefined>>;
  readonly projectCandidateFiles: Map<string, Promise<vscode.Uri[]>>;
}

function createNavigationQueryContext(): NavigationQueryContext {
  return {
    documentSnapshots: new Map(),
    includeClosures: new Map(),
    collectedDefinitions: new Map(),
    declaredTypes: new Map(),
    projectCandidateFiles: new Map(),
  };
}

async function navigationSnapshot(
  document: vscode.TextDocument,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
): Promise<CaplDocumentSnapshot | undefined> {
  if (token?.isCancellationRequested) return undefined;
  const cached = query?.documentSnapshots.get(document);
  if (cached) {
    if (cached.version !== document.version) {
      throw new NavigationInvalidatedError(
        vscode.l10n.t("Document changed during navigation search: {0}", document.uri.fsPath),
      );
    }
    return cached;
  }
  const snapshot = await symbolProvider.getSnapshot(document, token);
  if (!snapshot) return undefined;
  if (snapshot.version !== document.version) {
    throw new NavigationInvalidatedError(
      vscode.l10n.t("Navigation snapshot is stale: {0}", document.uri.fsPath),
    );
  }
  if (query) {
    const existing = query.documentSnapshots.get(document);
    if (existing) {
      if (
        existing.version !== snapshot.version ||
        existing.version !== document.version
      ) {
        throw new NavigationInvalidatedError(
          vscode.l10n.t("Document changed during navigation search: {0}", document.uri.fsPath),
        );
      }
      return existing;
    }
    query.documentSnapshots.set(document, snapshot);
  }
  return snapshot;
}

function snapshotIsCurrent(
  document: vscode.TextDocument,
  snapshot: CaplDocumentSnapshot,
): boolean {
  return snapshot.version === document.version;
}

function definitionHeaderSignature(
  location: vscode.Location,
): string | undefined {
  const document = vscode.workspace.textDocuments.find(
    (candidate) => candidate.uri.toString() === location.uri.toString(),
  );
  return document
    ? definitionHeaderSignatureInDocument(document, location.range)
    : undefined;
}

function definitionHeaderSignatureInDocument(
  document: vscode.TextDocument,
  range: vscode.Range,
): string | undefined {
  if (range.start.line < 0 || range.start.line >= document.lineCount)
    return undefined;
  let header = "";
  const endLine = Math.min(document.lineCount, range.start.line + 64);
  for (let line = range.start.line; line < endLine; line++) {
    const text = document.lineAt(line).text;
    const boundary = text.search(/[;{]/);
    header += boundary >= 0 ? text.slice(0, boundary + 1) : text;
    if (boundary >= 0) break;
  }
  const normalized = header.replace(/\s+/g, " ").trim();
  return normalized || undefined;
}

interface CachedLocation {
  uri: string;
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
}

interface CachedFileIndex {
  hash: string;
  definitions: Record<string, CachedLocation[]>;
}

interface PersistedNavigationIndex {
  version: 1;
  files: Record<string, CachedFileIndex>;
}

class CaplNavigationCache {
  private readonly files = new Map<string, CachedFileIndex>();
  private readonly fingerprints = new Map<
    vscode.TextDocument,
    { version: number; hash: string }
  >();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    void this.load();
  }

  get(
    document: vscode.TextDocument,
    name: string,
  ): vscode.Location[] | undefined {
    const key = document.uri.fsPath.toLowerCase();
    const entry = this.files.get(key);
    if (!entry || entry.hash !== this.hash(document)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(entry.definitions, name))
      return undefined;
    this.files.delete(key);
    this.files.set(key, entry);
    return (entry.definitions[name] ?? []).map(
      (location) =>
        new vscode.Location(
          vscode.Uri.parse(location.uri),
          new vscode.Range(
            location.startLine,
            location.startCharacter,
            location.endLine,
            location.endCharacter,
          ),
        ),
    );
  }

  set(
    document: vscode.TextDocument,
    name: string,
    locations: vscode.Location[],
  ): void {
    if (locations.length > 10000) return;
    const key = document.uri.fsPath.toLowerCase();
    const hash = this.hash(document);
    const previous = this.files.get(key);
    const entry =
      previous?.hash === hash ? previous : { hash, definitions: {} };
    entry.definitions[name] = locations.map((location) => ({
      uri: location.uri.toString(),
      startLine: location.range.start.line,
      startCharacter: location.range.start.character,
      endLine: location.range.end.line,
      endCharacter: location.range.end.character,
    }));
    const names = Object.keys(entry.definitions);
    while (names.length > 128) delete entry.definitions[names.shift()!];
    this.files.set(key, entry);
    this.trimToCapacity();
    this.scheduleSave();
  }

  invalidate(uri: vscode.Uri): void {
    this.files.delete(uri.fsPath.toLowerCase());
    for (const document of this.fingerprints.keys()) {
      if (document.uri.toString() === uri.toString())
        this.fingerprints.delete(document);
    }
    invalidateIncludeCache(uri);
    definitionResultCache.clear();
    navigationGeneration++;
    this.scheduleSave();
  }

  clear(): void {
    this.files.clear();
    this.fingerprints.clear();
    this.scheduleSave();
  }

  dispose(): void {
    this.disposed = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
  }

  private hash(document: vscode.TextDocument): string {
    const previous = this.fingerprints.get(document);
    if (previous?.version === document.version) return previous.hash;
    const text = document.getText();
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const result = (hash >>> 0).toString(16);
    boundedCacheSet(
      this.fingerprints,
      document,
      { version: document.version, hash: result },
      MAX_NAVIGATION_CACHE_FILES,
    );
    return result;
  }

  private async load(): Promise<void> {
    const generation = navigationGeneration;
    try {
      const bytes = await vscode.workspace.fs.readFile(
        vscode.Uri.joinPath(
          this.context.globalStorageUri,
          "capl-navigation-index.json",
        ),
      );
      const persisted = JSON.parse(
        Buffer.from(bytes).toString("utf8"),
      ) as PersistedNavigationIndex;
      if (
        this.disposed ||
        persisted.version !== 1 ||
        generation !== navigationGeneration
      )
        return;
      for (const [key, value] of Object.entries(persisted.files)) {
        if (!this.files.has(key)) this.files.set(key, value);
      }
      this.trimToCapacity();
    } catch {
    }
  }

  private scheduleSave(): void {
    if (this.disposed) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      void this.save();
    }, 500);
  }

  private trimToCapacity(): void {
    const weight = (entry: CachedFileIndex) =>
      Object.entries(entry.definitions).reduce(
        (sum, [name, locations]) =>
          sum +
          name.length * 2 +
          locations.reduce(
            (bytes, location) => bytes + location.uri.length * 2 + 96,
            0,
          ),
        128,
      );
    let bytes = [...this.files.values()].reduce(
      (sum, entry) => sum + weight(entry),
      0,
    );
    while (
      this.files.size > MAX_NAVIGATION_CACHE_FILES ||
      bytes > 8 * 1024 * 1024
    ) {
      const oldest = this.files.keys().next().value as string | undefined;
      if (!oldest) break;
      bytes -= weight(this.files.get(oldest)!);
      this.files.delete(oldest);
    }
  }

  private async save(): Promise<void> {
    try {
      await vscode.workspace.fs.createDirectory(this.context.globalStorageUri);
      const data: PersistedNavigationIndex = {
        version: 1,
        files: Object.fromEntries(this.files),
      };
      await vscode.workspace.fs.writeFile(
        vscode.Uri.joinPath(
          this.context.globalStorageUri,
          "capl-navigation-index.json",
        ),
        Buffer.from(JSON.stringify(data), "utf8"),
      );
    } catch {
    }
  }
}

let navigationCache: CaplNavigationCache | undefined;
let navigationGeneration = 0;
let monitorCaplPath:
  | ((uri: vscode.Uri, projectRoot?: boolean) => void)
  | undefined;
const includeCache = new Map<string, vscode.Uri[]>();
const projectFilesCache = new Map<string, vscode.Uri[]>();
const referenceResultCache = new Map<string, CachedReferenceResult>();
const definitionResultCache = new Map<string, CaplDefinitionSearchResult>();
const documentCodeCache = new WeakMap<
  vscode.TextDocument,
  { version: number; source: string; masked: string }
>();
const MAX_DEFINITION_RESULT_CACHE = 64;

function boundedCacheSet<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  capacity: number,
): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > capacity) cache.delete(cache.keys().next().value!);
}

function clearNavigationCaches(): void {
  navigationGeneration++;
  includeCache.clear();
  projectFilesCache.clear();
  referenceResultCache.clear();
  definitionResultCache.clear();
  navigationCache?.clear();
}

function clearProjectFilesCache(): void {
  projectFilesCache.clear();
}

function invalidateIncludeCache(uri: vscode.Uri): void {
  const prefix = `${uri.toString()}|`;
  for (const key of includeCache.keys()) {
    if (key.startsWith(prefix)) includeCache.delete(key);
  }
}

function cacheDefinitionResult(
  key: string,
  result: CaplDefinitionSearchResult,
): void {
  if (result.candidates.length > 10000) return;
  definitionResultCache.set(key, result);
  while (definitionResultCache.size > MAX_DEFINITION_RESULT_CACHE) {
    const oldest = definitionResultCache.keys().next().value as
      | string
      | undefined;
    if (!oldest) break;
    definitionResultCache.delete(oldest);
  }
}

function cachedReferenceResult(
  key: string,
): CaplReferenceSearchResult | undefined {
  const entry = referenceResultCache.get(key);
  if (!entry) return undefined;
  if (!isSearchResultCurrent(entry.result)) {
    referenceResultCache.delete(key);
    return undefined;
  }
  referenceResultCache.delete(key);
  referenceResultCache.set(key, entry);
  return entry.result;
}

function cacheReferenceResult(
  key: string,
  result: CaplReferenceSearchResult,
  files: Iterable<vscode.Uri>,
  scannedFiles: Iterable<vscode.Uri>,
): void {
  const fileSet = new Set([...files].map((uri) => uri.fsPath.toLowerCase()));
  const scannedSet = new Set(
    [...scannedFiles].map((uri) => uri.fsPath.toLowerCase()),
  );
  const estimatedBytes =
    result.matches.reduce(
      (sum, match) =>
        sum +
        160 +
        2 * (match.lineText.length + match.location.uri.toString().length),
      key.length * 2,
    ) +
    [...fileSet, ...scannedSet].reduce(
      (sum, file) => sum + 64 + file.length * 2,
      0,
    );
  if (estimatedBytes > 4 * 1024 * 1024) return;
  referenceResultCache.set(key, {
    estimatedBytes,
    result,
    files: fileSet,
    scannedFiles: scannedSet,
  });
  let bytes = [...referenceResultCache.values()].reduce(
    (sum, entry) => sum + entry.estimatedBytes,
    0,
  );
  while (
    referenceResultCache.size > MAX_REFERENCE_RESULT_CACHE ||
    bytes > 16 * 1024 * 1024
  ) {
    const oldest = referenceResultCache.keys().next().value as
      | string
      | undefined;
    if (!oldest) break;
    bytes -= referenceResultCache.get(oldest)!.estimatedBytes;
    referenceResultCache.delete(oldest);
  }
}

function invalidateReferenceResultsForUri(
  uri: vscode.Uri,
  includeScannedFiles = false,
): void {
  const key = uri.fsPath.toLowerCase();
  for (const [cacheKey, entry] of referenceResultCache) {
    if (
      entry.files.has(key) ||
      (includeScannedFiles && entry.scannedFiles.has(key))
    )
      referenceResultCache.delete(cacheKey);
  }
}

function invalidateReferenceResultsForEdit(
  event: vscode.TextDocumentChangeEvent,
): void {
  if (
    referenceResultCache.size === 0 ||
    event.contentChanges.length === 0 ||
    !CAPL_FILE.test(event.document.fileName)
  )
    return;
  const fileKey = event.document.uri.fsPath.toLowerCase();
  const includePrefix = `${event.document.uri.toString()}|`;
  const hadCachedIncludes = [...includeCache.entries()].some(
    ([key, includes]) => key.startsWith(includePrefix) && includes.length > 0,
  );
  const changedText = event.document.getText();
  for (const [cacheKey, entry] of referenceResultCache) {
    const escaped = escapeRegExp(entry.result.name);
    const flags = entry.result.unresolved ? "i" : "";
    const changesKnownResult = entry.files.has(fileKey);
    const addsRelevantCode =
      entry.scannedFiles.has(fileKey) &&
      (new RegExp(`\\b${escaped}\\b`, flags).test(changedText) ||
        hadCachedIncludes ||
        /#\s*include\b/i.test(changedText));
    if (changesKnownResult || addsRelevantCode)
      referenceResultCache.delete(cacheKey);
  }
}

function caplUris(uris: readonly vscode.Uri[]): vscode.Uri[] {
  return uris.filter(
    (uri) => uri.scheme === "file" && CAPL_FILE.test(uri.fsPath),
  );
}

function watchCaplChanges(
  pattern: vscode.GlobPattern,
  accepts: (uri: vscode.Uri) => boolean,
): vscode.Disposable {
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);
  const subscriptions = [
    watcher,
    watcher.onDidChange((uri) => {
      if (!accepts(uri)) return;
      const isOpen = vscode.workspace.textDocuments.some(
        (document) => document.uri.toString() === uri.toString(),
      );
      if (!isOpen) notifySearchFileChange(uri);
      invalidateReferenceResultsForUri(uri, !isOpen);
      navigationCache?.invalidate(uri);
    }),
    watcher.onDidCreate((uri) => {
      if (accepts(uri)) notifySearchFileChange(uri);
      if (accepts(uri)) clearNavigationCaches();
    }),
    watcher.onDidDelete((uri) => {
      if (!accepts(uri)) return;
      notifySearchFileChange(uri);
      clearProjectFilesCache();
      includeCache.clear();
      invalidateReferenceResultsForUri(uri, true);
      navigationCache?.invalidate(uri);
    }),
  ];
  return new vscode.Disposable(() =>
    subscriptions.forEach((subscription) => subscription.dispose()),
  );
}

export function initializeCaplNavigationCache(
  context: vscode.ExtensionContext,
): void {
  clearNavigationCaches();
  navigationCache?.dispose();
  navigationCache = new CaplNavigationCache(context);
  const additionalWatchers = new Map<string, vscode.Disposable>();
  monitorCaplPath = (uri, projectRoot = false) => {
    if (uri.scheme !== "file" || vscode.workspace.getWorkspaceFolder(uri))
      return;
    if (!projectRoot) {
      for (const [rootKey, watcher] of additionalWatchers) {
        if (
          rootKey.startsWith("root:") &&
          isPathWithin(uri.fsPath.toLowerCase(), rootKey.slice(5))
        ) {
          additionalWatchers.delete(rootKey);
          additionalWatchers.set(rootKey, watcher);
          return;
        }
      }
    }
    const key = `${projectRoot ? "root" : "file"}:${uri.fsPath.toLowerCase()}`;
    const existing = additionalWatchers.get(key);
    if (existing) {
      additionalWatchers.delete(key);
      additionalWatchers.set(key, existing);
      return;
    }
    const pattern = projectRoot
      ? new vscode.RelativePattern(uri, "**/*.[cC][aAiI][nN]")
      : new vscode.RelativePattern(
          vscode.Uri.file(path.dirname(uri.fsPath)),
          "*",
        );
    const watcher = watchCaplChanges(
      pattern,
      (candidate) =>
        CAPL_FILE.test(candidate.fsPath) &&
        (projectRoot ||
          candidate.fsPath.toLowerCase() === uri.fsPath.toLowerCase()),
    );
    additionalWatchers.set(key, watcher);
    if (additionalWatchers.size > MAX_ADDITIONAL_WATCHERS) {
      const oldest = additionalWatchers.keys().next().value!;
      additionalWatchers.get(oldest)!.dispose();
      additionalWatchers.delete(oldest);
      clearNavigationCaches();
    }
  };
  context.subscriptions.push(
    navigationCache,
    watchCaplChanges("**/*.[cC][aAiI][nN]", (uri) =>
      CAPL_FILE.test(uri.fsPath),
    ),
    new vscode.Disposable(() => {
      monitorCaplPath = undefined;
      additionalWatchers.forEach((watcher) => watcher.dispose());
      additionalWatchers.clear();
      clearNavigationCaches();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      additionalWatchers.forEach((watcher) => watcher.dispose());
      additionalWatchers.clear();
      clearNavigationCaches();
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (
        !CAPL_FILE.test(event.document.fileName) ||
        event.contentChanges.length === 0
      )
        return;
      invalidateReferenceResultsForEdit(event);
      navigationCache?.invalidate(event.document.uri);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (CAPL_FILE.test(document.fileName))
        navigationCache?.invalidate(document.uri);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (!CAPL_FILE.test(document.fileName)) return;
      invalidateReferenceResultsForUri(document.uri, true);
      navigationCache?.invalidate(document.uri);
    }),
    vscode.workspace.onDidCreateFiles((event) => {
      const files = caplUris(event.files);
      if (files.length === 0) return;
      clearProjectFilesCache();
      includeCache.clear();
      referenceResultCache.clear();
      files.forEach((uri) => navigationCache?.invalidate(uri));
    }),
    vscode.workspace.onDidDeleteFiles((event) => {
      const files = caplUris(event.files);
      if (files.length === 0) return;
      clearProjectFilesCache();
      includeCache.clear();
      files.forEach((uri) => {
        invalidateReferenceResultsForUri(uri, true);
        navigationCache?.invalidate(uri);
      });
    }),
    vscode.workspace.onDidRenameFiles((event) => {
      const files = event.files.filter(
        (file) =>
          CAPL_FILE.test(file.oldUri.fsPath) ||
          CAPL_FILE.test(file.newUri.fsPath),
      );
      if (files.length === 0) return;
      clearProjectFilesCache();
      includeCache.clear();
      referenceResultCache.clear();
      files.forEach((file) => {
        navigationCache?.invalidate(file.oldUri);
        navigationCache?.invalidate(file.newUri);
      });
    }),
  );
}

function monitorQueryDocument(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
): void {
  if (!folder) {
    const root = inferredCaplProjectRoot(document.uri);
    if (root) monitorCaplPath?.(root, true);
  }
  monitorCaplPath?.(document.uri);
}

export class CaplNavigationProvider
  implements vscode.DefinitionProvider, vscode.ReferenceProvider
{
  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Definition | undefined> {
    try {
      const result = await this.findDefinitions(document, position, token);
      if (!result) return undefined;
      return result.candidates.length === 1
        ? result.candidates[0]
        : result.candidates;
    } catch (error) {
      if (error instanceof NavigationInvalidatedError) return undefined;
      throw error;
    }
  }

  async findDefinitions(
    document: vscode.TextDocument,
    position: vscode.Position,
    token?: vscode.CancellationToken,
  ): Promise<CaplDefinitionSearchResult | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    return runNavigationSession(
      document,
      identifierAt(document, position) ?? "",
      token,
      (linked) => this.findDefinitionsInSession(document, position, linked),
      inferredCaplProjectRoot(document.uri),
      () => openedCaplContextKey(document, folder),
    );
  }

  private async findDefinitionsInSession(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<CaplDefinitionSearchResult | undefined> {
    const query = createNavigationQueryContext();
    const documentSnapshot = await navigationSnapshot(document, token, query);
    if (!documentSnapshot) return undefined;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    monitorQueryDocument(document, folder);
    const generation = navigationGeneration;
    const name = identifierAt(document, position);
    if (!name || token?.isCancellationRequested) return undefined;
    const cacheKey = `${document.uri.fsPath.toLowerCase()}|${document.version}|${position.line}:${position.character}|${name}|${openedCaplContextKey(document, folder)}`;
    const cached = definitionResultCache.get(cacheKey);
    if (cached) {
      definitionResultCache.delete(cacheKey);
      definitionResultCache.set(cacheKey, cached);
      return cached;
    }
    const resolution = await resolvedTargets(
      document,
      position,
      folder,
      true,
      token,
      query,
      documentSnapshot,
    );
    if (!resolution || resolution.targets.length === 0) return undefined;
    const result = {
      name: resolution.name,
      candidates: resolution.targets.map((target) => target.definition),
    };
    if (
      !token?.isCancellationRequested &&
      generation === navigationGeneration &&
      searchIsComplete()
    )
      cacheDefinitionResult(cacheKey, result);
    return result;
  }

  async findDefinition(
    document: vscode.TextDocument,
    position: vscode.Position,
    token?: vscode.CancellationToken,
  ): Promise<vscode.Location | undefined> {
    const result = await this.findDefinitions(document, position, token);
    return result?.candidates.length === 1 ? result.candidates[0] : undefined;
  }

  async provideReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    context: vscode.ReferenceContext,
    token: vscode.CancellationToken,
  ): Promise<vscode.Location[]> {
    try {
      const result = await this.findAllReferences(document, position, token);
      return (
        result?.matches
          .filter((match) => context.includeDeclaration || !match.isDefinition)
          .map((match) => match.location) ?? []
      );
    } catch (error) {
      if (error instanceof NavigationInvalidatedError) return [];
      throw error;
    }
  }

  async findAllReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
    selectedDefinition?: vscode.Location,
  ): Promise<CaplReferenceSearchResult | undefined> {
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const name = identifierAt(document, position) ?? "";
    const selectedDefinitionSignature = selectedDefinition
      ? definitionHeaderSignature(selectedDefinition)
      : undefined;
    const sourceVersion = document.version;
    for (let attempt = 0; ; attempt++) {
      try {
        return await runNavigationSession(
          document,
          name,
          token,
          (linked) =>
            this.findReferencesInSession(
              document,
              position,
              linked,
              selectedDefinition,
              attempt > 0,
              selectedDefinitionSignature,
            ),
          inferredCaplProjectRoot(document.uri),
          () => openedCaplContextKey(document, folder),
        );
      } catch (error) {
        if (
          !(error instanceof NavigationInvalidatedError) ||
          !error.retryable ||
          attempt >= MAX_REFERENCE_QUERY_RETRIES ||
          token.isCancellationRequested ||
          document.version !== sourceVersion
        )
          throw error;
        const ready = await waitForReferenceQueryRetry(
          token,
          REFERENCE_QUERY_RETRY_DELAYS_MS[
            Math.min(attempt, REFERENCE_QUERY_RETRY_DELAYS_MS.length - 1)
          ],
        );
        if (!ready) return undefined;
      }
    }
  }

  private async findReferencesInSession(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
    selectedDefinition?: vscode.Location,
    revalidateSelectedDefinition = false,
    selectedDefinitionSignature?: string,
  ): Promise<CaplReferenceSearchResult | undefined> {
    const query = createNavigationQueryContext();
    const documentSnapshot = await navigationSnapshot(document, token, query);
    if (!documentSnapshot) return undefined;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (token.isCancellationRequested) return undefined;
    monitorQueryDocument(document, folder);
    const generation = navigationGeneration;

    let target: CaplNavigationTarget | undefined;
    if (selectedDefinition) {
      const name = identifierAt(document, position);
      if (!name) return undefined;
      if (!snapshotIsCurrent(document, documentSnapshot)) return undefined;
      const scoped = scopedDefinitionAt(
        document,
        position,
        name,
        documentSnapshot.symbols,
      );
      if (
        revalidateSelectedDefinition &&
        scoped &&
        (locationKey(scoped.definition) !== locationKey(selectedDefinition) ||
          (selectedDefinitionSignature !== undefined &&
            definitionHeaderSignatureInDocument(
              document,
              scoped.definition.range,
            ) !== selectedDefinitionSignature))
      ) {
        throw new NavigationInvalidatedError(
          vscode.l10n.t("The selected CAPL definition moved. Select it again."),
        );
      }
      target = scoped
        ? locationKey(scoped.definition) === locationKey(selectedDefinition)
          ? scoped
          : undefined
        : {
            name,
            definition: revalidateSelectedDefinition
              ? await revalidatedSelectedDefinition(
                  selectedDefinition,
                  name,
                  token,
                  query,
                  selectedDefinitionSignature,
                )
              : selectedDefinition,
          };
    } else {
      const resolution = await resolvedTargets(
        document,
        position,
        folder,
        true,
        token,
        query,
        documentSnapshot,
      );
      target =
        resolution?.targets.length === 1 ? resolution.targets[0] : undefined;
      if (!target && !resolution)
        return this.findSourcelessCaplFunctionReferences(
          document,
          position,
          token,
          query,
        );
    }

    if (!target) return undefined;
    const name = target.name;
    const targetDefinition = target.definition;
    const targetKey = locationKey(targetDefinition);
    const scopeKey = target.scope
      ? `${target.scope.start.line}:${target.scope.start.character}-${target.scope.end.line}:${target.scope.end.character}`
      : "";
    const cacheKey = `${targetKey}|${scopeKey}|${openedCaplContextKey(document, folder)}`;
    const cached = cachedReferenceResult(cacheKey);
    if (cached) return cached;
    const searchScope = target.scope
      ? { documents: [document], scannedFiles: [document.uri] }
      : await referenceSearchDocuments(document, folder, name, token, query);
    if (!snapshotIsCurrent(document, documentSnapshot)) return undefined;
    const documents = searchScope.documents;

    const definitionDocument = await openSearchDocument(targetDefinition.uri);
    const matches: CaplReferenceMatch[] = [
      {
        location: targetDefinition,
        isDefinition: true,
        lineText: definitionDocument
          .lineAt(targetDefinition.range.start.line)
          .text.trim(),
      },
    ];
    const seenMatches = new Set<string>([targetKey]);
    for (const candidate of documents) {
      if (token.isCancellationRequested) break;
      trackSearchDocument(candidate);
      const candidateSnapshot = await navigationSnapshot(
        candidate,
        token,
        query,
      );
      if (!candidateSnapshot) return undefined;
      let searchScope: vscode.Range | undefined;
      if (target.scope) {
        searchScope = target.scope;
      } else {
        const occurrences = await symbolMatchesIn(
          candidate,
          name,
          undefined,
          token,
        );
        if (!snapshotIsCurrent(candidate, candidateSnapshot)) return undefined;
        if (occurrences.length === 0) continue;
        const resolvedBySignature = new Map<
          string,
          Promise<vscode.Location[]>
        >();
        const resolveScopedDefinition = createScopedDefinitionResolver(
          candidate,
          name,
          candidateSnapshot.symbols,
        );
        for (let index = 0; index < occurrences.length; index++) {
          if (index % 32 === 0) {
            await yieldToEventLoop();
            if (token.isCancellationRequested) break;
          }
          const location = occurrences[index];
          if (isMemberAccess(candidate, location.range.start)) continue;
          const scoped = resolveScopedDefinition(location.range.start);
          let resolvesToTarget = scoped
            ? locationKey(scoped.definition) === targetKey
            : false;
          if (!scoped) {
            const argumentCount = callArgumentCountAt(
              candidate,
              location.range.start,
              name,
            );
            const argumentTypes =
              argumentCount === undefined
                ? undefined
                : await callArgumentTypesAt(
                    candidate,
                    location.range.start,
                    name,
                    folder,
                    token,
                    query,
                    candidateSnapshot,
                  );
            if (!snapshotIsCurrent(candidate, candidateSnapshot))
              return undefined;
            const signature = `${argumentCount ?? "symbol"}|${argumentTypes?.map((type) => type ?? "?").join(",") ?? ""}`;
            let resolved = resolvedBySignature.get(signature);
            if (!resolved) {
              resolved = resolvedDefinitionCandidates(
                candidate,
                name,
                folder,
                token,
                argumentCount,
                argumentTypes,
                true,
                query,
              );
              resolvedBySignature.set(signature, resolved);
            }
            resolvesToTarget = (await resolved).some(
              (definition) => locationKey(definition) === targetKey,
            );
          }
          if (!resolvesToTarget) continue;
          const key = locationKey(location);
          if (seenMatches.has(key)) continue;
          seenMatches.add(key);
          matches.push({
            location,
            isDefinition: key === targetKey,
            lineText: candidate.lineAt(location.range.start.line).text.trim(),
          });
        }
        continue;
      }
      const resolveScopedDefinition = createScopedDefinitionResolver(
        candidate,
        name,
        candidateSnapshot.symbols,
      );
      for (const location of await symbolMatchesIn(
        candidate,
        name,
        searchScope,
        token,
      )) {
        if (token.isCancellationRequested) break;
        if (!snapshotIsCurrent(candidate, candidateSnapshot)) return undefined;
        const scoped = resolveScopedDefinition(location.range.start);
        if (!scoped || locationKey(scoped.definition) !== targetKey) continue;
        const key = locationKey(location);
        if (seenMatches.has(key)) continue;
        seenMatches.add(key);
        matches.push({
          location,
          isDefinition: key === targetKey,
          lineText: candidate.lineAt(location.range.start.line).text.trim(),
        });
      }
    }

    if (token.isCancellationRequested) return undefined;
    matches.sort(
      (left, right) => Number(right.isDefinition) - Number(left.isDefinition),
    );
    const result = { name, matches, searchedFiles: documents.length };
    if (
      !token.isCancellationRequested &&
      generation === navigationGeneration &&
      searchIsComplete()
    ) {
      cacheReferenceResult(
        cacheKey,
        result,
        result.matches.map((match) => match.location.uri),
        searchScope.scannedFiles,
      );
    }
    return result;
  }

  private async findSourcelessCaplFunctionReferences(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
    query: NavigationQueryContext,
  ): Promise<CaplReferenceSearchResult | undefined> {
    const name = identifierAt(document, position);
    if (
      !name ||
      !SOURCELESS_CAPL_FUNCTIONS.has(name.toLowerCase()) ||
      !isFunctionCallAt(document, position, name)
    )
      return undefined;
    const documentSnapshot = await navigationSnapshot(document, token, query);
    if (!documentSnapshot) return undefined;
    const folder = vscode.workspace.getWorkspaceFolder(document.uri);
    const generation = navigationGeneration;
    const cacheKey = `sourceless:${name.toLowerCase()}|${openedCaplContextKey(document, folder)}`;
    const cached = cachedReferenceResult(cacheKey);
    if (cached) return cached;
    const searchScope = await referenceSearchDocuments(
      document,
      folder,
      name,
      token,
      query,
      true,
    );
    const matches: CaplReferenceMatch[] = [];
    const seen = new Set<string>();
    for (const candidate of searchScope.documents) {
      if (token.isCancellationRequested) return undefined;
      trackSearchDocument(candidate);
      const candidateSnapshot = await navigationSnapshot(
        candidate,
        token,
        query,
      );
      if (!candidateSnapshot) return undefined;
      for (const location of await symbolMatchesIn(
        candidate,
        name,
        undefined,
        token,
        true,
      )) {
        if (token.isCancellationRequested) return undefined;
        if (!snapshotIsCurrent(candidate, candidateSnapshot)) return undefined;
        if (
          isMemberAccess(candidate, location.range.start) ||
          !isFunctionCallAt(candidate, location.range.start, name)
        )
          continue;
        const key = locationKey(location);
        if (seen.has(key)) continue;
        seen.add(key);
        matches.push({
          location,
          isDefinition: false,
          lineText: candidate.lineAt(location.range.start.line).text.trim(),
        });
      }
    }
    if (token.isCancellationRequested) return undefined;
    const result: CaplReferenceSearchResult = {
      name,
      matches,
      searchedFiles: searchScope.documents.length,
      unresolved: true,
    };
    if (generation === navigationGeneration && searchIsComplete()) {
      cacheReferenceResult(
        cacheKey,
        result,
        matches.map((match) => match.location.uri),
        searchScope.scannedFiles,
      );
    }
    return result;
  }
}

function identifierAt(
  document: vscode.TextDocument,
  position: vscode.Position,
): string | undefined {
  const range = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  return range ? document.getText(range) : undefined;
}

function isFunctionCallAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  name: string,
): boolean {
  const word = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  if (
    !word ||
    document.getText(word).toLowerCase() !== name.toLowerCase() ||
    isMemberAccess(document, position)
  )
    return false;
  const { masked } = documentCode(document);
  let offset = document.offsetAt(word.end);
  while (offset < masked.length && /\s/.test(masked[offset])) offset++;
  return masked[offset] === "(";
}

function isMemberAccess(
  document: vscode.TextDocument,
  position: vscode.Position,
): boolean {
  const range = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  if (!range) return false;
  return /(?:\.|->)\s*$/.test(
    document.lineAt(range.start.line).text.slice(0, range.start.character),
  );
}

async function resolvedTargets(
  document: vscode.TextDocument,
  position: vscode.Position,
  folder: vscode.WorkspaceFolder | undefined,
  allowFolderFallback: boolean,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
  sourceSnapshot?: CaplDocumentSnapshot,
): Promise<CaplNavigationResolution | undefined> {
  const name = identifierAt(document, position);
  if (
    !name ||
    token?.isCancellationRequested ||
    isMemberAccess(document, position)
  )
    return undefined;

  const snapshot =
    sourceSnapshot ?? (await navigationSnapshot(document, token, query));
  if (!snapshot || !snapshotIsCurrent(document, snapshot)) return undefined;
  const scoped = scopedDefinitionAt(document, position, name, snapshot.symbols);
  if (scoped) return { name, targets: [scoped] };

  const argumentCount = callArgumentCountAt(document, position, name);
  const argumentTypes = await callArgumentTypesAt(
    document,
    position,
    name,
    folder,
    token,
    query,
    snapshot,
  );
  if (!snapshotIsCurrent(document, snapshot)) return undefined;
  const definitions = await resolvedDefinitionCandidates(
    document,
    name,
    folder,
    token,
    argumentCount,
    argumentTypes,
    allowFolderFallback,
    query,
  );
  if (!snapshotIsCurrent(document, snapshot)) return undefined;
  return definitions.length > 0
    ? { name, targets: definitions.map((definition) => ({ name, definition })) }
    : undefined;
}

function definitionsIn(
  document: vscode.TextDocument,
  name: string,
  sourceSymbols: readonly vscode.DocumentSymbol[],
): vscode.Location[] {
  trackSearchDocument(document);
  const cached = navigationCache?.get(document, name);
  if (cached) return cached;
  const result = computeDefinitionsIn(document, name, sourceSymbols);
  navigationCache?.set(document, name, result);
  return result;
}

function computeDefinitionsIn(
  document: vscode.TextDocument,
  name: string,
  sourceSymbols: readonly vscode.DocumentSymbol[],
): vscode.Location[] {
  const result: vscode.Location[] = [];
  const visit = (symbols: vscode.DocumentSymbol[], insideStruct = false) => {
    for (const symbol of symbols) {
      const isStruct = parseSymbolDetail(symbol.detail).kind === "struct";
      const isNavigable =
        !insideStruct &&
        (symbol.kind === vscode.SymbolKind.Function ||
          symbol.kind === vscode.SymbolKind.Variable ||
          symbol.kind === vscode.SymbolKind.Event ||
          symbol.kind === vscode.SymbolKind.File ||
          symbol.kind === vscode.SymbolKind.Enum ||
          isStruct);
      if (
        isNavigable &&
        document.getText(symbol.selectionRange) === name &&
        !isCommentedSymbol(symbol)
      ) {
        result.push(new vscode.Location(document.uri, symbol.selectionRange));
      }
      visit(symbol.children, insideStruct || isStruct);
    }
  };
  visit([...sourceSymbols]);
  result.push(...enumMemberDefinitionsIn(document, name));
  result.push(...macroDefinitionsIn(document, name));
  return result;
}
async function revalidatedSelectedDefinition(
  selectedDefinition: vscode.Location,
  name: string,
  token: vscode.CancellationToken,
  query: NavigationQueryContext,
  expectedSignature?: string,
): Promise<vscode.Location> {
  const definitionDocument = await openSearchDocument(selectedDefinition.uri);
  const snapshot = await navigationSnapshot(definitionDocument, token, query);
  if (!snapshot || token.isCancellationRequested) {
    throw new NavigationInvalidatedError(vscode.l10n.t("Could not validate the selected CAPL definition."));
  }
  const candidates = computeDefinitionsIn(
    definitionDocument,
    name,
    snapshot.symbols,
  );
  const compatible =
    expectedSignature === undefined
      ? candidates
      : candidates.filter(
          (candidate) =>
            definitionHeaderSignatureInDocument(
              definitionDocument,
              candidate.range,
            ) === expectedSignature,
        );
  const exact = compatible.find(
    (candidate) => locationKey(candidate) === locationKey(selectedDefinition),
  );
  if (exact) return exact;
  if (compatible.length === 1) return compatible[0];
  throw new NavigationInvalidatedError(
    vscode.l10n.t("The selected CAPL definition moved. Select it again."),
  );
}
function enumMemberDefinitionsIn(
  document: vscode.TextDocument,
  name: string,
): vscode.Location[] {
  const { source, masked: code } = documentCode(document);
  const locations: vscode.Location[] = [];
  const enumMatcher = /\benum(?:\s+[A-Za-z_]\w*)?\s*\{([\s\S]*?)\}/g;
  for (const enumMatch of code.matchAll(enumMatcher)) {
    if (enumMatch.index === undefined) continue;
    const body = enumMatch[1];
    const bodyStart = enumMatch.index + enumMatch[0].indexOf("{") + 1;
    for (const part of splitTopLevel(body)) {
      const member = part.text.match(
        /^\s*([A-Za-z_]\w*)\b(?:\s*=\s*[\s\S]*)?\s*$/,
      );
      if (!member || member[1] !== name) continue;
      const offset = bodyStart + part.start + part.text.indexOf(member[1]);
      const start = positionAtOffset(source, offset);
      locations.push(
        new vscode.Location(
          document.uri,
          new vscode.Range(start, start.translate(0, name.length)),
        ),
      );
    }
  }
  return locations;
}
function scopedDefinitionAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  name: string,
  sourceSymbols: readonly vscode.DocumentSymbol[],
): CaplNavigationTarget | undefined {
  return createScopedDefinitionResolver(
    document,
    name,
    sourceSymbols,
  )(position);
}
const scopedResolvers = new WeakMap<
  vscode.TextDocument,
  {
    version: number;
    resolvers: Map<
      string,
      (position: vscode.Position) => CaplNavigationTarget | undefined
    >;
  }
>();
function createScopedDefinitionResolver(
  document: vscode.TextDocument,
  name: string,
  sourceSymbols: readonly vscode.DocumentSymbol[],
): (position: vscode.Position) => CaplNavigationTarget | undefined {
  let cached = scopedResolvers.get(document);
  if (cached?.version !== document.version) {
    cached = { version: document.version, resolvers: new Map() };
    scopedResolvers.set(document, cached);
  }
  const previous = cached.resolvers.get(name);
  if (previous) return previous;
  const callables: vscode.DocumentSymbol[] = [];
  const visit = (symbols: vscode.DocumentSymbol[]) => {
    for (const symbol of symbols) {
      if (
        (symbol.kind === vscode.SymbolKind.Function ||
          symbol.kind === vscode.SymbolKind.Event) &&
        !isCommentedSymbol(symbol)
      ) {
        callables.push(symbol);
      }
      visit(symbol.children);
    }
  };
  visit([...sourceSymbols]);
  const intervals = new IntervalIndex(
    callables,
    (symbol) => symbol.range.start.line,
    (symbol) => symbol.range.end.line,
  );
  const macro = macroDefinitionsIn(document, name)[0];
  const definitionsByCallable = new Map<
    string,
    {
      parameter?: vscode.Location;
      locals: { definition: vscode.Location; scope: vscode.Range }[];
    }
  >();
  const resolve = (
    position: vscode.Position,
  ): CaplNavigationTarget | undefined => {
    if (isMemberAccess(document, position)) return undefined;
    let callable: vscode.DocumentSymbol | undefined;
    for (const candidate of intervals.containing(position.line)) {
      if (!rangeContains(candidate.range, position)) continue;
      if (!callable || rangeSize(candidate.range) < rangeSize(callable.range))
        callable = candidate;
    }
    if (callable) {
      const key = `${callable.range.start.line}:${callable.range.start.character}-${callable.range.end.line}:${callable.range.end.character}`;
      let definitions = definitionsByCallable.get(key);
      if (!definitions) {
        definitions = {
          parameter: parameterDefinitionsIn(document, callable, name)[0],
          locals: localVariableDefinitionsIn(document, callable, name).map(
            (definition) => ({
              definition,
              scope: blockScopeAt(
                document,
                definition.range.start,
                callable!.range,
              ),
            }),
          ),
        };
        definitionsByCallable.set(key, definitions);
      }
      const locals = definitions.locals.filter(
        (local) =>
          local.definition.range.start.compareTo(position) <= 0 &&
          rangeContains(local.scope, position),
      );
      const local = locals[locals.length - 1];
      if (local)
        return { name, definition: local.definition, scope: local.scope };
      if (definitions.parameter)
        return {
          name,
          definition: definitions.parameter,
          scope: callable.range,
        };
    }
    return macro ? { name, definition: macro } : undefined;
  };
  boundedCacheSet(cached.resolvers, name, resolve, 64);
  return resolve;
}
const callableDeclarations = new WeakMap<
  vscode.DocumentSymbol,
  {
    parameters: Map<string, vscode.Location[]>;
    locals: Map<string, vscode.Location[]>;
  }
>();

function declarationsForCallable(
  document: vscode.TextDocument,
  callable: vscode.DocumentSymbol,
) {
  const cached = callableDeclarations.get(callable);
  if (cached) return cached;
  const mapped = mappedTextForRange(document, callable.range);
  const masked = codeMask(mapped.text);
  const brace = masked.indexOf("{");
  const open = masked.indexOf("(");
  const close = masked.lastIndexOf(
    ")",
    brace < 0 ? masked.length : brace,
  );
  const collect = (start: number, end: number, parameters: boolean) => {
    const result = new Map<string, vscode.Location[]>();
    if (start < 0 || end < start) return result;
    for (const declared of parseDeclaredNames(
      mapped,
      start,
      end,
      parameters,
      masked,
    )) {
      const locations = result.get(declared.name) ?? [];
      locations.push(
        locationFromMappedText(
          document,
          mapped,
          declared.start,
          declared.name.length,
        ),
      );
      result.set(declared.name, locations);
    }
    return result;
  };
  const end = masked.lastIndexOf("}");
  const result = {
    parameters: collect(open < 0 ? -1 : open + 1, close, true),
    locals: collect(
      brace < 0 ? -1 : brace + 1,
      end > brace ? end : mapped.text.length,
      false,
    ),
  };
  callableDeclarations.set(callable, result);
  return result;
}

function parameterDefinitionsIn(
  document: vscode.TextDocument,
  callable: vscode.DocumentSymbol,
  name: string,
): vscode.Location[] {
  return declarationsForCallable(document, callable).parameters.get(name) ?? [];
}

function localVariableDefinitionsIn(
  document: vscode.TextDocument,
  callable: vscode.DocumentSymbol,
  name: string,
): vscode.Location[] {
  return declarationsForCallable(document, callable).locals.get(name) ?? [];
}

function macroDefinitionsIn(
  document: vscode.TextDocument,
  name: string,
): vscode.Location[] {
  const locations: vscode.Location[] = [];
  const matcher = new RegExp(`^\\s*#\\s*define\\s+(${escapeRegExp(name)})\\b`);
  let inBlockComment = false;
  for (let lineNumber = 0; lineNumber < document.lineCount; lineNumber++) {
    const text = executableCode(
      document.lineAt(lineNumber).text,
      () => inBlockComment,
      (value) => {
        inBlockComment = value;
      },
    );
    const match = text.match(matcher);
    if (!match || match.index === undefined) continue;
    const start = text.indexOf(match[1], match.index);
    locations.push(
      new vscode.Location(
        document.uri,
        new vscode.Range(lineNumber, start, lineNumber, start + name.length),
      ),
    );
  }
  return locations;
}

interface MappedText {
  readonly text: string;
  readonly lines: { offset: number; line: number; column: number }[];
}

function mappedTextForRange(
  document: vscode.TextDocument,
  range: vscode.Range,
): MappedText {
  const parts: string[] = [];
  const lines: MappedText["lines"] = [];
  let offset = 0;
  for (
    let lineNumber = range.start.line;
    lineNumber <= range.end.line;
    lineNumber++
  ) {
    const raw = document.lineAt(lineNumber).text;
    const start = lineNumber === range.start.line ? range.start.character : 0;
    const end =
      lineNumber === range.end.line ? range.end.character : raw.length;
    lines.push({ offset, line: lineNumber, column: start });
    const part = raw.slice(start, end);
    parts.push(part);
    offset += part.length + 1;
  }
  return { text: parts.join("\n"), lines };
}

function mappedPosition(mapped: MappedText, offset: number): vscode.Position {
  let low = 0,
    high = mapped.lines.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (mapped.lines[middle].offset <= offset) low = middle + 1;
    else high = middle;
  }
  const line = mapped.lines[Math.max(0, low - 1)];
  return new vscode.Position(line.line, line.column + offset - line.offset);
}

function parseDeclaredNames(
  mapped: MappedText,
  start: number,
  end: number,
  commaSeparatesStatements: boolean,
  masked?: string,
): { name: string; start: number }[] {
  const code = masked ?? codeMask(mapped.text);
  const result: { name: string; start: number }[] = [];
  for (const statement of splitStatements(
    code.slice(start, end),
    commaSeparatesStatements,
  )) {
    const statementOffset = start + statement.start;
    result.push(...parseDeclarationStatement(statement.text, statementOffset));
  }
  return result;
}

function parseDeclarationStatement(
  statement: string,
  statementOffset: number,
): { name: string; start: number }[] {
  const blockStart = Math.max(
    statement.lastIndexOf("{"),
    statement.lastIndexOf("}"),
  );
  if (blockStart >= 0) {
    return parseDeclarationStatement(
      statement.slice(blockStart + 1),
      statementOffset + blockStart + 1,
    );
  }

  const parts = splitTopLevel(statement);
  if (parts.length === 0) return [];

  const first = parts[0];
  const firstMatch = first.text.match(
    /^(\s*(?:const\s+)?(?:[A-Za-z_]\w*(?:\s*\*+)?\s+)+)([A-Za-z_]\w*)(?:\s*\[[^\]]*\]\s*)*\s*(?:=.*)?$/,
  );
  if (!firstMatch) return [];

  const typeWords = firstMatch[1].trim().split(/\s+/);
  if (
    typeWords.length === 0 ||
    DECLARATION_STOP_WORDS.has(typeWords[0].toLowerCase())
  )
    return [];

  const result: { name: string; start: number }[] = [];
  const add = (
    part: { text: string; start: number },
    declaredName: string,
    localStart: number,
  ) => {
    if (localStart >= 0)
      result.push({
        name: declaredName,
        start: statementOffset + part.start + localStart,
      });
  };
  add(first, firstMatch[2], firstMatch[1].length);

  for (const part of parts.slice(1)) {
    const match = part.text.match(
      /^\s*([A-Za-z_]\w*)(?:\s*\[[^\]]*\]\s*)*\s*(?:=.*)?$/,
    );
    if (match) add(part, match[1], part.text.search(/\S/));
  }
  return result;
}

function splitStatements(
  text: string,
  commaSeparatesStatements: boolean,
): { text: string; start: number; end: number }[] {
  const statements: { text: string; start: number; end: number }[] = [];
  let start = 0;
  let delimiterDepth = 0;
  let braceDepth = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "(" || char === "[") delimiterDepth++;
    else if (char === ")" || char === "]")
      delimiterDepth = Math.max(0, delimiterDepth - 1);
    else if (char === "{") braceDepth++;
    else if (char === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (
      (char === ";" || (commaSeparatesStatements && char === ",")) &&
      delimiterDepth === 0 &&
      (!commaSeparatesStatements || braceDepth === 0)
    ) {
      statements.push({
        text: text.slice(start, index),
        start,
        end: index + 1,
      });
      start = index + 1;
    }
  }
  if (start < text.length)
    statements.push({ text: text.slice(start), start, end: text.length });
  return statements.filter((statement) => statement.text.trim().length > 0);
}

function splitTopLevel(text: string): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = [];
  let start = 0;
  let depth = 0;
  let quote = "";
  let inBlockComment = false;
  let inLineComment = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (ch === "\\" && next !== undefined) {
        i++;
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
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

function codeMask(text: string): string {
  let result = "";
  let inBlockComment = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const current = text[i];
    const next = text[i + 1];
    if (inBlockComment) {
      result += current === "\n" ? "\n" : " ";
      if (current === "*" && next === "/") {
        result += " ";
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (quote) {
      result += current === "\n" ? "\n" : " ";
      if (current === "\\" && next) {
        result += next === "\n" ? "\n" : " ";
        i++;
        continue;
      }
      if (current === quote) quote = "";
      continue;
    }
    if (current === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") {
        result += " ";
        i++;
      }
      if (i < text.length) result += "\n";
      continue;
    }
    if (current === "/" && next === "*") {
      result += "  ";
      i++;
      inBlockComment = true;
      continue;
    }
    if (current === '"' || current === "'") {
      quote = current;
      result += " ";
      continue;
    }
    result += current;
  }
  return result;
}

function documentCode(document: vscode.TextDocument): {
  source: string;
  masked: string;
} {
  const cached = documentCodeCache.get(document);
  if (cached?.version === document.version) return cached;
  const source = document.getText();
  const result = {
    version: document.version,
    source,
    masked: codeMask(source),
  };
  documentCodeCache.set(document, result);
  return result;
}

function locationFromMappedText(
  document: vscode.TextDocument,
  mapped: MappedText,
  start: number,
  length: number,
): vscode.Location {
  const safeStart = Math.max(0, Math.min(start, mapped.text.length - 1));
  const safeEnd = Math.max(
    0,
    Math.min(start + length - 1, mapped.text.length - 1),
  );
  const startPosition = mappedPosition(mapped, safeStart);
  const lastPosition = mappedPosition(mapped, safeEnd);
  const endPosition = new vscode.Position(
    lastPosition.line,
    lastPosition.character + 1,
  );
  return new vscode.Location(
    document.uri,
    new vscode.Range(startPosition, endPosition),
  );
}

async function includeFiles(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
): Promise<vscode.Uri[]> {
  trackSearchDocument(document);
  if (token?.isCancellationRequested) return [];
  monitorCaplPath?.(document.uri);
  const key = `${document.uri.toString()}|${document.version}|${folder?.uri.toString() ?? ""}`;
  const cached = includeCache.get(key);
  if (cached) return cached;
  const version = document.version;
  const generation = navigationGeneration;
  const result = await computeIncludeFiles(document, folder, token);
  if (
    !token?.isCancellationRequested &&
    document.version === version &&
    generation === navigationGeneration &&
    searchIsComplete()
  )
    boundedCacheSet(includeCache, key, result, MAX_INCLUDE_CACHE);
  return result;
}

async function computeIncludeFiles(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
): Promise<vscode.Uri[]> {
  const result: vscode.Uri[] = [];
  const seen = new Set<string>();
  let inBlockComment = false;
  let inDefineBlockComment = false;
  const macros = new Map<string, string>();
  const lines = document.getText().split(/\r?\n/);
  const checkpoint = new SearchCheckpoint(token);
  for (const rawLine of lines) {
    if (checkpoint.due && !(await checkpoint.resume())) return [];
    const line = codeWithoutComments(
      rawLine,
      () => inDefineBlockComment,
      (value) => {
        inDefineBlockComment = value;
      },
    );
    const define = line.match(
      /^\s*#\s*define\s+([A-Za-z_]\w*)\s+["<]([^">]+)[">]/,
    );
    if (define) macros.set(define[1], define[2]);
  }
  for (const rawLine of lines) {
    if (checkpoint.due && !(await checkpoint.resume())) return [];
    const line = codeWithoutComments(
      rawLine,
      () => inBlockComment,
      (value) => {
        inBlockComment = value;
      },
    );
    const match = line.match(
      /^\s*#include\s+(?:["<]([^">]+)[">]|([A-Za-z_]\w*))/i,
    );
    if (!match) continue;
    const includePath = match[1] ?? macros.get(match[2]);
    if (!includePath || !CAPL_FILE.test(includePath)) continue;
    const uri = await resolveCaplInclude(document, includePath, folder, token);
    if (uri && CAPL_FILE.test(uri.fsPath)) {
      const key = uri.fsPath.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        result.push(uri);
      }
    }
  }
  return result;
}

export async function resolveCaplInclude(
  document: vscode.TextDocument,
  includePath: string,
  folder = vscode.workspace.getWorkspaceFolder(document.uri),
  token?: vscode.CancellationToken,
): Promise<vscode.Uri | undefined> {
  const normalizedIncludePath =
    process.platform === "win32"
      ? includePath
      : includePath.replace(/\\/g, "/");
  const candidates = path.isAbsolute(normalizedIncludePath)
    ? [normalizedIncludePath]
    : projectIncludeCandidates(document, normalizedIncludePath, folder);
  for (const candidate of candidates) {
    if (token?.isCancellationRequested) return undefined;
    const uri = vscode.Uri.file(candidate);
    if (CAPL_FILE.test(candidate)) monitorCaplPath?.(uri);
    try {
      await fs.promises.access(candidate);
      return token?.isCancellationRequested ? undefined : uri;
    } catch {
    }
  }
  return undefined;
}

function projectIncludeCandidates(
  document: vscode.TextDocument,
  includePath: string,
  folder: vscode.WorkspaceFolder | undefined,
): string[] {
  const root =
    folder?.uri.fsPath ?? inferredCaplProjectRoot(document.uri)?.fsPath;
  const candidates: string[] = [];
  const initialDirectory = path.dirname(document.uri.fsPath);
  let directory = initialDirectory;
  while (true) {
    const candidate = path.resolve(directory, includePath);
    if (
      directory === initialDirectory ||
      !root ||
      isPathWithin(candidate.toLowerCase(), path.resolve(root).toLowerCase())
    )
      candidates.push(candidate);
    if (
      !root ||
      path.resolve(directory).toLowerCase() === path.resolve(root).toLowerCase()
    )
      break;
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return [...new Set(candidates)];
}

function isPathWithin(filePath: string, root: string): boolean {
  const relative = path.relative(root, filePath);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function openedCaplUris(
  folder: vscode.WorkspaceFolder | undefined,
): vscode.Uri[] {
  const uris = new Map<string, vscode.Uri>();
  const add = (uri: vscode.Uri) => {
    if (
      uri.scheme === "file" &&
      CAPL_FILE.test(uri.fsPath) &&
      (!folder ||
        vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() ===
          folder.uri.toString())
    ) {
      uris.set(uri.toString(), uri);
    }
  };
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputText) add(tab.input.uri);
    }
  }
  for (const editor of vscode.window.visibleTextEditors ?? [])
    add(editor.document.uri);
  return [...uris.values()].sort((left, right) =>
    left.fsPath.localeCompare(right.fsPath),
  );
}

function openedCaplContextKey(
  current: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
): string {
  const paths = new Set(
    openedCaplUris(folder).map((uri) => uri.fsPath.toLowerCase()),
  );
  paths.add(current.uri.fsPath.toLowerCase());
  return [...paths].sort().join("|");
}

async function openedCaplDocuments(
  current: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  query?: NavigationQueryContext,
): Promise<vscode.TextDocument[]> {
  const loadOpenedDocuments = async () => {
    return Promise.all(
      openedCaplUris(folder).map((uri) => openSearchDocument(uri)),
    );
  };
  const opened = query
    ? await (query.openedDocuments ??= loadOpenedDocuments())
    : await loadOpenedDocuments();
  const documents = [...opened];
  if (
    !documents.some(
      (candidate) => candidate.uri.toString() === current.uri.toString(),
    )
  )
    documents.push(current);
  return documents.sort((left, right) =>
    left.uri.fsPath.localeCompare(right.uri.fsPath),
  );
}

async function referenceSearchDocuments(
  current: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  name: string,
  token: vscode.CancellationToken,
  query: NavigationQueryContext,
  caseInsensitiveName = false,
): Promise<ReferenceSearchScope> {
  const documents = await openedCaplDocuments(current, folder, query);
  const seen = new Set(
    documents.map((document) => document.uri.fsPath.toLowerCase()),
  );
  const projectFiles = await navigationProjectFiles(current.uri, folder, token);
  const scannedFiles = new Map<string, vscode.Uri>(
    documents.map((document) => [
      document.uri.fsPath.toLowerCase(),
      document.uri,
    ]),
  );
  if (projectFiles.length > 0) {
    for (const uri of projectFiles)
      scannedFiles.set(uri.fsPath.toLowerCase(), uri);
    for (const uri of await projectFilesContainingIdentifier(
      current.uri,
      folder,
      projectFiles,
      name,
      token,
      query,
      caseInsensitiveName,
    )) {
      const key = uri.fsPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      scannedFiles.set(key, uri);
      try {
        documents.push(await openSearchDocument(uri));
      } catch {
      }
    }
  }
  const includeQueue = [...documents];
  for (
    let index = 0;
    index < includeQueue.length && !token.isCancellationRequested;
    index++
  ) {
    await yieldToEventLoop();
    if (token.isCancellationRequested) break;
    for (const uri of await includeFiles(includeQueue[index], folder, token)) {
      if (token.isCancellationRequested) break;
      const key = uri.fsPath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      scannedFiles.set(key, uri);
      try {
        const included = await openSearchDocument(uri);
        includeQueue.push(included);
        if (
          containsIdentifierText(included.getText(), name, caseInsensitiveName)
        )
          documents.push(included);
      } catch {
      }
    }
  }
  return {
    documents: documents.sort((left, right) =>
      left.uri.fsPath.localeCompare(right.uri.fsPath),
    ),
    scannedFiles: [...scannedFiles.values()],
  };
}

async function caplFilesContainingIdentifier(
  files: vscode.Uri[],
  name: string,
  token: vscode.CancellationToken,
  caseInsensitiveName = false,
): Promise<vscode.Uri[]> {
  const nameBytes = Buffer.from(
    caseInsensitiveName ? name.toLowerCase() : name,
    "ascii",
  );
  const candidates: vscode.Uri[] = [];
  const batchSize = 12;
  for (
    let start = 0;
    start < files.length && !token.isCancellationRequested;
    start += batchSize
  ) {
    const batch = await Promise.all(
      files.slice(start, start + batchSize).map(async (uri) => {
        if (token.isCancellationRequested) return undefined;
        try {
          const document = vscode.workspace.textDocuments.find(
            (candidate) => candidate.uri.toString() === uri.toString(),
          );
          if (document)
            return containsIdentifierText(
              document.getText(),
              name,
              caseInsensitiveName,
            )
              ? uri
              : undefined;
          const content = await vscode.workspace.fs.readFile(uri);
          if (!caseInsensitiveName)
            return Buffer.from(content).includes(nameBytes) ? uri : undefined;
          return Buffer.from(content)
            .toString("utf8")
            .toLowerCase()
            .includes(nameBytes.toString("utf8"))
            ? uri
            : undefined;
        } catch (error) {
          recordSearchFailure(vscode.l10n.t("Reading {0}", uri.fsPath), error);
          return undefined;
        }
      }),
    );
    candidates.push(...batch.filter((uri): uri is vscode.Uri => !!uri));
  }
  return candidates;
}

async function projectFilesContainingIdentifier(
  current: vscode.Uri,
  folder: vscode.WorkspaceFolder | undefined,
  projectFiles: vscode.Uri[],
  name: string,
  token: vscode.CancellationToken,
  query?: NavigationQueryContext,
  caseInsensitiveName = false,
): Promise<vscode.Uri[]> {
  const root = folder?.uri ?? inferredCaplProjectRoot(current);
  const key = `${root?.fsPath.toLowerCase() ?? ""}|${name}|${caseInsensitiveName ? "i" : "s"}`;
  const cached = query?.projectCandidateFiles.get(key);
  if (cached) return cached;
  const pending = caplFilesContainingIdentifier(
    projectFiles,
    name,
    token,
    caseInsensitiveName,
  );
  query?.projectCandidateFiles.set(key, pending);
  return pending;
}

function containsIdentifierText(
  text: string,
  name: string,
  caseInsensitive = false,
): boolean {
  return caseInsensitive
    ? text.toLowerCase().includes(name.toLowerCase())
    : text.includes(name);
}

async function resolvedDefinitionCandidates(
  document: vscode.TextDocument,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  argumentCount?: number,
  argumentTypes?: readonly (string | undefined)[],
  allowFolderFallback = true,
  query?: NavigationQueryContext,
): Promise<vscode.Location[]> {
  if (token?.isCancellationRequested) return [];
  const collected = await collectDefinitionCandidatesInContext(
    document,
    name,
    folder,
    token,
    query,
  );
  const result = [...collected.locations];
  const scannedDocuments = new Set(collected.scannedDocuments);
  const seen = new Set(result.map(locationKey));
  const append = async (candidate: vscode.TextDocument) => {
    const snapshot = await navigationSnapshot(candidate, token, query);
    if (!snapshot) return;
    scannedDocuments.add(candidate.uri.fsPath.toLowerCase());
    if (!snapshotIsCurrent(candidate, snapshot)) return;
    for (const definition of definitionsIn(candidate, name, snapshot.symbols)) {
      const key = locationKey(definition);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(definition);
    }
  };

  const hasExactCount =
    argumentCount !== undefined &&
    (await hasDefinitionWithArgumentCount(name, result, argumentCount, token));
  const needsFolderFallback =
    result.length === 0 || (argumentCount !== undefined && !hasExactCount);
  if (
    allowFolderFallback &&
    needsFolderFallback &&
    !token?.isCancellationRequested
  ) {
    const projectFiles = await navigationProjectFiles(
      document.uri,
      folder,
      token,
    );
    const candidateFiles = token
      ? await projectFilesContainingIdentifier(
          document.uri,
          folder,
          projectFiles,
          name,
          token,
          query,
        )
      : projectFiles;
    for (const fileUri of candidateFiles) {
      await yieldToEventLoop();
      if (token?.isCancellationRequested) break;
      if (scannedDocuments.has(fileUri.fsPath.toLowerCase())) continue;
      try {
        await append(await openSearchDocument(fileUri));
      } catch (error) {
        if (error instanceof NavigationInvalidatedError) throw error;
      }
    }
  }

  return matchingDefinitionsGlobally(
    name,
    result,
    argumentCount,
    argumentTypes,
    token,
  );
}

async function collectDefinitionCandidatesInContext(
  document: vscode.TextDocument,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
): Promise<CollectedDefinitionCandidates> {
  const key = `${document.uri.fsPath.toLowerCase()}|${name}`;
  const cached = query?.collectedDefinitions.get(key);
  if (cached) return cached;
  const pending = collectDefinitionCandidatesInContextUncached(
    document,
    name,
    folder,
    token,
    query,
  );
  query?.collectedDefinitions.set(key, pending);
  return pending;
}

async function collectDefinitionCandidatesInContextUncached(
  document: vscode.TextDocument,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
): Promise<CollectedDefinitionCandidates> {
  const result: vscode.Location[] = [];
  const seen = new Set<string>();
  const scannedDocuments = new Set<string>();
  const append = async (candidate: vscode.TextDocument) => {
    const snapshot = await navigationSnapshot(candidate, token, query);
    if (!snapshot) return;
    scannedDocuments.add(candidate.uri.fsPath.toLowerCase());
    if (!snapshotIsCurrent(candidate, snapshot)) return;
    for (const definition of definitionsIn(candidate, name, snapshot.symbols)) {
      const key = locationKey(definition);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(definition);
    }
  };

  await yieldToEventLoop();
  if (token?.isCancellationRequested)
    return { locations: result, scannedDocuments };
  await append(document);
  await collectDefinitionCandidatesInIncludes(
    document,
    name,
    folder,
    new Set([document.uri.fsPath.toLowerCase()]),
    append,
    token,
  );

  for (const parent of await openedCaplDocuments(document, folder, query)) {
    await yieldToEventLoop();
    if (token?.isCancellationRequested) break;
    if (parent.uri.toString() === document.uri.toString()) continue;
    const includedPaths = query
      ? await includedDocumentPaths(parent, folder, token, query)
      : undefined;
    if (
      includedPaths
        ? !includedPaths.has(document.uri.fsPath.toLowerCase())
        : !(await includesDocument(
            parent,
            document.uri,
            folder,
            new Set([parent.uri.fsPath.toLowerCase()]),
            token,
          ))
    )
      continue;
    await append(parent);
    await collectDefinitionCandidatesInIncludes(
      parent,
      name,
      folder,
      new Set([parent.uri.fsPath.toLowerCase()]),
      append,
      token,
    );
  }

  return { locations: result, scannedDocuments };
}

async function collectDefinitionCandidatesInIncludes(
  document: vscode.TextDocument,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  visited: Set<string>,
  append: (document: vscode.TextDocument) => Promise<void>,
  token?: vscode.CancellationToken,
): Promise<void> {
  for (const uri of await includeFiles(document, folder, token)) {
    await yieldToEventLoop();
    if (token?.isCancellationRequested) return;
    const key = uri.fsPath.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    try {
      const included = await openSearchDocument(uri);
      await append(included);
      await collectDefinitionCandidatesInIncludes(
        included,
        name,
        folder,
        visited,
        append,
        token,
      );
    } catch (error) {
      if (error instanceof NavigationInvalidatedError) throw error;
    }
  }
}

async function workspaceCaplFiles(
  folder: vscode.WorkspaceFolder,
  token?: vscode.CancellationToken,
): Promise<vscode.Uri[]> {
  try {
    const [canFiles, cinFiles] = await Promise.all([
      vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, "**/*.[cC][aA][nN]"),
        undefined,
        undefined,
        token,
      ),
      vscode.workspace.findFiles(
        new vscode.RelativePattern(folder, "**/*.[cC][iI][nN]"),
        undefined,
        undefined,
        token,
      ),
    ]);
    if (token?.isCancellationRequested) return [];
    const files = new Map<string, vscode.Uri>();
    for (const uri of [...canFiles, ...cinFiles])
      files.set(uri.toString(), uri);
    return [...files.values()].sort((left, right) =>
      left.fsPath.localeCompare(right.fsPath),
    );
  } catch (error) {
    recordSearchFailure(vscode.l10n.t("Listing CAPL files"), error);
    return [];
  }
}

async function navigationProjectFiles(
  file: vscode.Uri,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
): Promise<vscode.Uri[]> {
  const root = folder?.uri ?? inferredCaplProjectRoot(file);
  if (!root) return [];
  monitorCaplPath?.(root, true);
  const generation = navigationGeneration;
  const key = root.fsPath.toLowerCase();
  const cached = projectFilesCache.get(key);
  if (cached) return cached;
  const files = folder
    ? await workspaceCaplFiles(folder, token)
    : await caplFilesBelow(root, token);
  if (!token?.isCancellationRequested && generation === navigationGeneration)
    boundedCacheSet(projectFilesCache, key, files, MAX_PROJECT_FILES_CACHE);
  return files;
}

function inferredCaplProjectRoot(file: vscode.Uri): vscode.Uri | undefined {
  let directory = path.dirname(file.fsPath);
  let root: string | undefined;
  while (/^\d+_[^\\/]+$/.test(path.basename(directory))) {
    root = path.dirname(directory);
    directory = root;
  }
  return root ? vscode.Uri.file(root) : undefined;
}

async function caplFilesBelow(
  root: vscode.Uri,
  token?: vscode.CancellationToken,
): Promise<vscode.Uri[]> {
  const files: vscode.Uri[] = [];
  const directories = [root];
  while (directories.length > 0 && !token?.isCancellationRequested) {
    await yieldToEventLoop();
    if (token?.isCancellationRequested) break;
    const directory = directories.pop();
    if (!directory) continue;
    try {
      for (const [name, type] of await vscode.workspace.fs.readDirectory(
        directory,
      )) {
        const uri = vscode.Uri.joinPath(directory, name);
        if (type === vscode.FileType.Directory && !name.startsWith("."))
          directories.push(uri);
        else if (type === vscode.FileType.File && CAPL_FILE.test(name))
          files.push(uri);
      }
    } catch (error) {
      recordSearchFailure(vscode.l10n.t("Listing directory {0}", directory.fsPath), error);
    }
  }
  return files.sort((left, right) => left.fsPath.localeCompare(right.fsPath));
}

async function includedDocumentPaths(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  token: vscode.CancellationToken | undefined,
  query: NavigationQueryContext,
): Promise<ReadonlySet<string>> {
  const key = document.uri.fsPath.toLowerCase();
  const cached = query.includeClosures.get(key);
  if (cached) return cached;
  const pending = collectIncludedDocumentPaths(
    document,
    folder,
    new Set([key]),
    token,
  );
  query.includeClosures.set(key, pending);
  return pending;
}

async function collectIncludedDocumentPaths(
  document: vscode.TextDocument,
  folder: vscode.WorkspaceFolder | undefined,
  visited: Set<string>,
  token?: vscode.CancellationToken,
): Promise<ReadonlySet<string>> {
  const result = new Set<string>();
  for (const uri of await includeFiles(document, folder, token)) {
    await yieldToEventLoop();
    if (token?.isCancellationRequested) break;
    const key = uri.fsPath.toLowerCase();
    result.add(key);
    if (visited.has(key)) continue;
    visited.add(key);
    try {
      const included = await openSearchDocument(uri);
      for (const nested of await collectIncludedDocumentPaths(
        included,
        folder,
        visited,
        token,
      ))
        result.add(nested);
    } catch {
    }
  }
  return result;
}

async function includesDocument(
  document: vscode.TextDocument,
  target: vscode.Uri,
  folder: vscode.WorkspaceFolder | undefined,
  visited: Set<string>,
  token?: vscode.CancellationToken,
): Promise<boolean> {
  for (const uri of await includeFiles(document, folder, token)) {
    await yieldToEventLoop();
    if (token?.isCancellationRequested) return false;
    if (uri.toString() === target.toString()) return true;
    const key = uri.fsPath.toLowerCase();
    if (visited.has(key)) continue;
    visited.add(key);
    try {
      const included = await openSearchDocument(uri);
      if (await includesDocument(included, target, folder, visited, token))
        return true;
    } catch {
    }
  }
  return false;
}

const blockIndexes = new WeakMap<
  vscode.Range,
  IntervalIndex<{ range: vscode.Range; start: number; end: number }>
>();

function blockScopeAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  fallback: vscode.Range,
): vscode.Range {
  let index = blockIndexes.get(fallback);
  if (!index) {
    const opens: vscode.Position[] = [];
    const blocks: { range: vscode.Range; start: number; end: number }[] = [];
    let inBlockComment = false;
    for (
      let lineNumber = fallback.start.line;
      lineNumber <= fallback.end.line;
      lineNumber++
    ) {
      const text = executableCode(
        document.lineAt(lineNumber).text,
        () => inBlockComment,
        (value) => {
          inBlockComment = value;
        },
      );
      const startColumn =
        lineNumber === fallback.start.line ? fallback.start.character : 0;
      const endColumn =
        lineNumber === fallback.end.line ? fallback.end.character : text.length;
      for (let column = startColumn; column < endColumn; column++) {
        const current = new vscode.Position(lineNumber, column);
        const char = text[column];
        if (char === "{") {
          opens.push(current);
        } else if (char === "}") {
          const open = opens.pop();
          const close = new vscode.Position(lineNumber, column + 1);
          if (open)
            blocks.push({
              range: new vscode.Range(open, close),
              start: document.offsetAt(open),
              end: document.offsetAt(close),
            });
        }
      }
    }
    index = new IntervalIndex(
      blocks,
      (block) => block.start,
      (block) => block.end,
    );
    blockIndexes.set(fallback, index);
  }
  let best: { range: vscode.Range; start: number; end: number } | undefined;
  for (const block of index.containing(document.offsetAt(position))) {
    if (!best || block.end - block.start < best.end - best.start) best = block;
  }
  return best?.range ?? fallback;
}

async function symbolMatchesIn(
  document: vscode.TextDocument,
  name: string,
  scope?: vscode.Range,
  token?: vscode.CancellationToken,
  caseInsensitive = false,
): Promise<vscode.Location[]> {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(
    `\\b${escapedName}\\b`,
    caseInsensitive ? "gi" : "g",
  );
  const locations: vscode.Location[] = [];
  let inBlockComment = false;
  const startLine = scope?.start.line ?? 0;
  const endLine = scope?.end.line ?? document.lineCount - 1;
  const checkpoint = new SearchCheckpoint(token);
  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    if (checkpoint.due && !(await checkpoint.resume())) return [];
    const text = executableCode(
      document.lineAt(lineNumber).text,
      () => inBlockComment,
      (value) => {
        inBlockComment = value;
      },
    );
    for (const match of text.matchAll(matcher)) {
      if (checkpoint.due && !(await checkpoint.resume())) return [];
      const start = new vscode.Position(lineNumber, match.index);
      if (scope && !rangeContains(scope, start)) continue;
      locations.push(
        new vscode.Location(
          document.uri,
          new vscode.Range(start, start.translate(0, name.length)),
        ),
      );
    }
  }
  return locations;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function waitForReferenceQueryRetry(
  token: vscode.CancellationToken,
  delayMs: number,
): Promise<boolean> {
  if (token.isCancellationRequested) return Promise.resolve(false);
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout;
    let cancellation: vscode.Disposable | undefined;
    let settled = false;
    const finish = (ready: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cancellation?.dispose();
      resolve(ready && !token.isCancellationRequested);
    };
    timer = setTimeout(() => finish(true), delayMs);
    cancellation = token.onCancellationRequested?.(() => finish(false));
  });
}

async function hasDefinitionWithArgumentCount(
  name: string,
  definitions: vscode.Location[],
  argumentCount: number,
  token?: vscode.CancellationToken,
): Promise<boolean> {
  for (let index = 0; index < definitions.length; index++) {
    if (index % 8 === 0) {
      await yieldToEventLoop();
      if (token?.isCancellationRequested) return false;
    }
    const location = definitions[index];
    try {
      const document = await openSearchDocument(location.uri);
      if (definitionArgumentCount(document, location, name) === argumentCount)
        return true;
    } catch {
    }
  }
  return false;
}

async function matchingDefinitionsGlobally(
  name: string,
  definitions: vscode.Location[],
  argumentCount?: number,
  argumentTypes?: readonly (string | undefined)[],
  token?: vscode.CancellationToken,
): Promise<vscode.Location[]> {
  if (argumentCount === undefined) return definitions;
  const candidates: {
    location: vscode.Location;
    document: vscode.TextDocument;
  }[] = [];
  for (let index = 0; index < definitions.length; index++) {
    if (index % 8 === 0) {
      await yieldToEventLoop();
      if (token?.isCancellationRequested) return [];
    }
    const location = definitions[index];
    try {
      const document = await openSearchDocument(location.uri);
      candidates.push({ location, document });
    } catch {
    }
  }
  const countMatches = candidates.filter(
    (candidate) =>
      definitionArgumentCount(candidate.document, candidate.location, name) ===
      argumentCount,
  );
  if (countMatches.length === 0) return definitions;
  if (
    countMatches.length === 1 ||
    !argumentTypes?.some((type) => type !== undefined)
  ) {
    return countMatches.map((candidate) => candidate.location);
  }
  const typedMatches = countMatches.filter((candidate) =>
    definitionParameterTypes(
      candidate.document,
      candidate.location,
      name,
    ).every(
      (type, index) =>
        !type || !argumentTypes[index] || type === argumentTypes[index],
    ),
  );
  return (typedMatches.length > 0 ? typedMatches : countMatches).map(
    (candidate) => candidate.location,
  );
}

function definitionArgumentCount(
  document: vscode.TextDocument,
  location: vscode.Location,
  name: string,
): number | undefined {
  const { source, masked } = documentCode(document);
  const start = document.offsetAt(location.range.start);
  const open = masked.indexOf("(", start + name.length);
  if (open < 0) return undefined;
  const brace = masked.indexOf("{", start + name.length);
  if (brace >= 0 && open > brace) return undefined;
  const close = matchingDelimiter(masked, open, "(", ")");
  if (close < 0) return undefined;
  return argumentCountInText(source.slice(open + 1, close));
}

function definitionParameterTypes(
  document: vscode.TextDocument,
  location: vscode.Location,
  name: string,
): (string | undefined)[] {
  const { masked } = documentCode(document);
  const start = document.offsetAt(location.range.start);
  const open = masked.indexOf("(", start + name.length);
  if (open < 0) return [];
  const close = matchingDelimiter(masked, open, "(", ")");
  if (close < 0) return [];
  return splitTopLevel(masked.slice(open + 1, close)).map((part) =>
    declaredType(part.text),
  );
}

async function callArgumentTypesAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
  sourceSnapshot?: CaplDocumentSnapshot,
): Promise<(string | undefined)[] | undefined> {
  const word = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  if (!word || document.getText(word) !== name) return undefined;
  const { source, masked } = documentCode(document);
  let open = document.offsetAt(word.end);
  while (open < masked.length && /\s/.test(masked[open])) open++;
  if (masked[open] !== "(") return undefined;
  const close = matchingDelimiter(masked, open, "(", ")");
  if (close < 0) return undefined;
  const argumentsText = source.slice(open + 1, close);
  return Promise.all(
    splitTopLevel(argumentsText).map(async (argument) => {
      const argumentCode = codeMask(argument.text);
      const identifier = argumentCode.trim();
      if (!/^[A-Za-z_]\w*$/.test(identifier)) return undefined;
      const firstCharacter = argumentCode.search(/\S/);
      const usePosition = positionAtOffset(
        source,
        open + 1 + argument.start + Math.max(0, firstCharacter),
      );
      return declaredTypeAtUse(
        document,
        identifier,
        usePosition,
        folder,
        token,
        query,
        sourceSnapshot,
      );
    }),
  );
}

async function declaredTypeAtUse(
  document: vscode.TextDocument,
  name: string,
  position: vscode.Position,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
  sourceSnapshot?: CaplDocumentSnapshot,
): Promise<string | undefined> {
  const key = `${document.uri.fsPath.toLowerCase()}|${document.version}|${position.line}:${position.character}|${name}`;
  const cached = query?.declaredTypes.get(key);
  if (cached) return cached;
  const pending = findDeclaredTypeAtUse(
    document,
    name,
    position,
    folder,
    token,
    query,
    sourceSnapshot,
  );
  query?.declaredTypes.set(key, pending);
  return pending;
}

async function findDeclaredTypeAtUse(
  document: vscode.TextDocument,
  name: string,
  position: vscode.Position,
  folder: vscode.WorkspaceFolder | undefined,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
  sourceSnapshot?: CaplDocumentSnapshot,
): Promise<string | undefined> {
  const snapshot =
    sourceSnapshot ?? (await navigationSnapshot(document, token, query));
  if (!snapshot || !snapshotIsCurrent(document, snapshot)) return undefined;
  const scoped = scopedDefinitionAt(document, position, name, snapshot.symbols);
  if (scoped)
    return declaredTypeAtDefinition(document, scoped.definition, name);
  return findGlobalDeclaredTypeInDocumentOrIncludes(
    document,
    name,
    folder,
    new Set<string>(),
    token,
    query,
    snapshot,
  );
}

async function findGlobalDeclaredTypeInDocumentOrIncludes(
  document: vscode.TextDocument,
  name: string,
  folder: vscode.WorkspaceFolder | undefined,
  visited: Set<string>,
  token?: vscode.CancellationToken,
  query?: NavigationQueryContext,
  sourceSnapshot?: CaplDocumentSnapshot,
): Promise<string | undefined> {
  if (token?.isCancellationRequested) return undefined;
  const key = document.uri.fsPath.toLowerCase();
  if (visited.has(key)) return undefined;
  visited.add(key);
  const snapshot =
    sourceSnapshot ?? (await navigationSnapshot(document, token, query));
  if (!snapshot || !snapshotIsCurrent(document, snapshot)) return undefined;
  for (const definition of definitionsIn(document, name, snapshot.symbols)) {
    const own = declaredTypeAtDefinition(document, definition, name);
    if (own) return own;
  }
  for (const uri of await includeFiles(document, folder, token)) {
    if (token?.isCancellationRequested) return undefined;
    try {
      const included = await openSearchDocument(uri);
      const found = await findGlobalDeclaredTypeInDocumentOrIncludes(
        included,
        name,
        folder,
        visited,
        token,
        query,
      );
      if (found) return found;
    } catch (error) {
      if (error instanceof NavigationInvalidatedError) throw error;
    }
  }
  return undefined;
}

function declaredTypeAtDefinition(
  document: vscode.TextDocument,
  definition: vscode.Location,
  name: string,
): string | undefined {
  const { masked } = documentCode(document);
  const offset = document.offsetAt(definition.range.start);
  const boundary = Math.max(
    masked.lastIndexOf(";", offset - 1),
    masked.lastIndexOf("{", offset - 1),
    masked.lastIndexOf("}", offset - 1),
    masked.lastIndexOf("(", offset - 1),
  );
  const prefix = masked.slice(boundary + 1, offset + name.length);
  const matcher = new RegExp(
    `\\b(byte|word|dword|int|short|long|qword|int64|float|double|char|boolean)\\s+(?:\\*+\\s*)?${escapeRegExp(name)}$`,
    "i",
  );
  const match = prefix.match(matcher);
  if (!match) return undefined;
  const suffix = masked
    .slice(offset + name.length)
    .match(/^((?:\s*\[[^\]]*\]\s*)*)/);
  return `${match[1].toLowerCase()}${arrayTypeSuffix(suffix?.[1] ?? "")}`;
}

function declaredType(text: string): string | undefined {
  const match = text.match(
    /\b(byte|word|dword|int|short|long|qword|int64|float|double|char|boolean)\s+[A-Za-z_]\w*\s*((?:\s*\[[^\]]*\]\s*)*)/i,
  );
  return match
    ? `${match[1].toLowerCase()}${arrayTypeSuffix(match[2] ?? "")}`
    : undefined;
}

function arrayTypeSuffix(text: string): string {
  return (text.match(/\[[^\]]*\]/g) ?? []).map(() => "[]").join("");
}

function callArgumentCountAt(
  document: vscode.TextDocument,
  position: vscode.Position,
  name: string,
): number | undefined {
  const word = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
  if (!word || document.getText(word) !== name) return undefined;
  const { source, masked } = documentCode(document);
  const start = document.offsetAt(word.end);
  let open = start;
  while (open < masked.length && /\s/.test(masked[open])) open++;
  if (masked[open] !== "(") return undefined;
  const close = matchingDelimiter(masked, open, "(", ")");
  if (close < 0) return undefined;
  return argumentCountInText(source.slice(open + 1, close));
}

function argumentCountInText(text: string): number {
  return splitTopLevel(text).filter((part) => hasArgumentContent(part.text))
    .length;
}

function hasArgumentContent(text: string): boolean {
  let inBlockComment = false;
  let inLineComment = false;
  for (let index = 0; index < text.length; index++) {
    const current = text[index];
    const next = text[index + 1];
    if (inLineComment) {
      if (current === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (current === "*" && next === "/") {
        inBlockComment = false;
        index++;
      }
      continue;
    }
    if (current === "/" && next === "/") {
      inLineComment = true;
      index++;
      continue;
    }
    if (current === "/" && next === "*") {
      inBlockComment = true;
      index++;
      continue;
    }
    if (current === '"' || current === "'") return true;
    if (!/\s/.test(current)) return true;
  }
  return false;
}

function matchingDelimiter(
  text: string,
  open: number,
  opening: string,
  closing: string,
): number {
  let depth = 0;
  for (let index = open; index < text.length; index++) {
    if (text[index] === opening) depth++;
    else if (text[index] === closing && --depth === 0) return index;
  }
  return -1;
}

function executableCode(
  line: string,
  getBlockComment: () => boolean,
  setBlockComment: (value: boolean) => void,
): string {
  let result = "";
  let inBlockComment = getBlockComment();
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const current = line[i];
    const next = line[i + 1];
    if (inBlockComment) {
      result += " ";
      if (current === "*" && next === "/") {
        result += " ";
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (quote) {
      result += " ";
      if (current === "\\" && next) {
        result += " ";
        i++;
        continue;
      }
      if (current === quote) quote = "";
      continue;
    }
    if (current === "/" && next === "/") {
      result += " ".repeat(line.length - i);
      break;
    }
    if (current === "/" && next === "*") {
      result += "  ";
      i++;
      inBlockComment = true;
      continue;
    }
    if (current === '"' || current === "'") {
      quote = current;
      result += " ";
      continue;
    }
    result += current;
  }
  setBlockComment(inBlockComment);
  return result;
}

function codeWithoutComments(
  line: string,
  getBlockComment: () => boolean,
  setBlockComment: (value: boolean) => void,
): string {
  let result = "";
  let inBlockComment = getBlockComment();
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const current = line[i];
    const next = line[i + 1];
    if (inBlockComment) {
      result += " ";
      if (current === "*" && next === "/") {
        result += " ";
        i++;
        inBlockComment = false;
      }
      continue;
    }
    if (quote) {
      result += current;
      if (current === "\\" && next) {
        result += next;
        i++;
        continue;
      }
      if (current === quote) quote = "";
      continue;
    }
    if (current === "/" && next === "/") {
      result += " ".repeat(line.length - i);
      break;
    }
    if (current === "/" && next === "*") {
      result += "  ";
      i++;
      inBlockComment = true;
      continue;
    }
    if (current === '"' || current === "'") quote = current;
    result += current;
  }
  setBlockComment(inBlockComment);
  return result;
}

function locationKey(location: vscode.Location): string {
  return `${location.uri.toString()}::${location.range.start.line}:${location.range.start.character}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function positionAtOffset(text: string, offset: number): vscode.Position {
  const before = text.slice(0, offset);
  const line = (before.match(/\n/g) ?? []).length;
  const lastLineBreak = before.lastIndexOf("\n");
  return new vscode.Position(line, offset - lastLineBreak - 1);
}

function rangeContains(
  range: vscode.Range,
  position: vscode.Position,
): boolean {
  return (
    position.compareTo(range.start) >= 0 && position.compareTo(range.end) <= 0
  );
}

function rangeSize(range: vscode.Range): number {
  return (
    (range.end.line - range.start.line) * 100000 +
    range.end.character -
    range.start.character
  );
}
