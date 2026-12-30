import * as vscode from "vscode";
import { CaplSymbolProvider } from "./symbolProvider";
import {
  IncrementalCaplSyntaxTree,
  IncrementalChangeBatch,
  IncrementalTextChange,
} from "./incrementalSyntaxTree";

export interface CaplDocumentSnapshot {
  version: number;
  symbols: vscode.DocumentSymbol[];
}

interface InFlightParse {
  version: number;
  source: vscode.CancellationTokenSource;
  promise: Promise<CaplDocumentSnapshot | undefined>;
  consumers: Set<ParseConsumer>;
  cancelled: boolean;
  settled: boolean;
}

interface CaplDocumentParser {
  prepareDocumentSymbols(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): Promise<boolean>;
  provideDocumentSymbols(
    document: vscode.TextDocument,
  ): vscode.DocumentSymbol[];
}

interface ParseLease {
  entry: InFlightParse;
  release: () => void;
}

interface ParseConsumer {
  token?: vscode.CancellationToken;
  subscription?: vscode.Disposable;
}

export class CaplDocumentModelService {
  private readonly parser: CaplDocumentParser;
  private readonly completed = new WeakMap<
    vscode.TextDocument,
    CaplDocumentSnapshot
  >();
  private readonly syntaxTrees = new WeakMap<
    vscode.TextDocument,
    IncrementalCaplSyntaxTree
  >();
  private readonly inFlight = new WeakMap<vscode.TextDocument, InFlightParse>();
  private readonly changeHistory = new WeakMap<
    vscode.TextDocument,
    IncrementalChangeBatch[]
  >();

  constructor(parser: CaplDocumentParser = new CaplSymbolProvider()) {
    this.parser = parser;
  }

  recordDocumentChange(event: vscode.TextDocumentChangeEvent): void {
    const document = event.document;
    if (
      !/\.(?:can|cin)$/i.test(document.fileName) ||
      event.contentChanges.length === 0
    )
      return;

    const changes: IncrementalTextChange[] = event.contentChanges.map(
      (change) => ({
        range: new vscode.Range(
          change.range.start.line,
          change.range.start.character,
          change.range.end.line,
          change.range.end.character,
        ),
        text: change.text,
      }),
    );
    const history = this.changeHistory.get(document) ?? [];
    const lastVersion = history[history.length - 1]?.version;
    if (lastVersion === undefined || document.version > lastVersion) {
      history.push({ version: document.version, changes });
    } else {
      history.length = 0;
    }
    while (history.length > 64) history.shift();
    this.changeHistory.set(document, history);
  }

  async prepareDocumentSymbols(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): Promise<boolean> {
    return (await this.getSnapshot(document, token)) !== undefined;
  }

  async getSymbols(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): Promise<vscode.DocumentSymbol[] | undefined> {
    return (await this.getSnapshot(document, token))?.symbols;
  }

  async getSnapshot(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): Promise<CaplDocumentSnapshot | undefined> {
    if (token?.isCancellationRequested) return undefined;

    const cached = this.completed.get(document);
    if (cached?.version === document.version) return cached;

    const incremental = this.tryIncremental(document);
    if (incremental !== undefined) {
      if (token?.isCancellationRequested) return undefined;
      return incremental;
    }

    const lease = this.acquireParse(document, token);
    try {
      const snapshot = await this.awaitWithCancellation(
        lease.entry.promise,
        token,
      );
      if (snapshot === undefined || token?.isCancellationRequested)
        return undefined;
      if (snapshot.version !== document.version) return undefined;
      return snapshot;
    } finally {
      lease.release();
    }
  }

  provideDocumentSymbols(
    document: vscode.TextDocument,
  ): vscode.DocumentSymbol[] {
    const cached = this.completed.get(document);
    if (cached?.version === document.version) return cached.symbols;

    const tree = this.syntaxTrees.get(document);
    if (tree?.version === document.version) {
      const symbols = tree.symbols;
      this.completed.set(document, { version: document.version, symbols });
      return symbols;
    }

    const symbols = this.parser.provideDocumentSymbols(document);
    this.publish(document, document.version, symbols);
    return symbols;
  }

  private acquireParse(
    document: vscode.TextDocument,
    token?: vscode.CancellationToken,
  ): ParseLease {
    const version = document.version;
    const existing = this.inFlight.get(document);
    const entry =
      existing?.version === version && !existing.cancelled
        ? existing
        : this.startParse(document, version, existing);
    const consumer: ParseConsumer = { token };
    entry.consumers.add(consumer);
    const subscribe = token?.onCancellationRequested;
    if (typeof subscribe === "function") {
      const subscription = subscribe(() => this.cancelIfUnobserved(entry));
      if (entry.settled) subscription.dispose();
      else consumer.subscription = subscription;
    }
    this.cancelIfUnobserved(entry);

    let released = false;
    return {
      entry,
      release: () => {
        if (released) return;
        released = true;
        consumer.subscription?.dispose();
        entry.consumers.delete(consumer);
        this.cancelIfUnobserved(entry);
      },
    };
  }

  private startParse(
    document: vscode.TextDocument,
    version: number,
    previous?: InFlightParse,
  ): InFlightParse {
    if (previous && !previous.settled) {
      previous.cancelled = true;
      previous.source.cancel();
    }

    const source = new vscode.CancellationTokenSource();
    const entry: InFlightParse = {
      version,
      source,
      promise: Promise.resolve<CaplDocumentSnapshot | undefined>(undefined),
      consumers: new Set(),
      cancelled: false,
      settled: false,
    };
    const sharedToken: vscode.CancellationToken = {
      get isCancellationRequested() {
        if (!source.token.isCancellationRequested) {
          const shouldCancel =
            entry.consumers.size === 0 ||
            [...entry.consumers].every(
              (consumer) => consumer.token?.isCancellationRequested === true,
            );
          if (shouldCancel) {
            entry.cancelled = true;
            source.cancel();
          }
        }
        return source.token.isCancellationRequested;
      },
      onCancellationRequested: (listener) =>
        source.token.onCancellationRequested(listener),
    };
    entry.promise = Promise.resolve().then(() =>
      this.parseFull(document, version, sharedToken),
    );
    this.inFlight.set(document, entry);
    void entry.promise.then(
      () => this.finishParse(document, entry),
      () => this.finishParse(document, entry),
    );
    return entry;
  }

  private async parseFull(
    document: vscode.TextDocument,
    version: number,
    token: vscode.CancellationToken,
  ): Promise<CaplDocumentSnapshot | undefined> {
    if (!(await this.parser.prepareDocumentSymbols(document, token)))
      return undefined;
    if (token.isCancellationRequested || document.version !== version)
      return undefined;
    const symbols = this.parser.provideDocumentSymbols(document);
    if (token.isCancellationRequested || document.version !== version)
      return undefined;
    this.publish(document, version, symbols);
    return { version, symbols };
  }

  private tryIncremental(
    document: vscode.TextDocument,
  ): CaplDocumentSnapshot | undefined {
    const tree = this.syntaxTrees.get(document);
    if (!tree || tree.version >= document.version) return undefined;

    const history = this.changeHistory.get(document);
    if (!history || history.length === 0) return undefined;
    const batches = history.filter((batch) => batch.version > tree.version);
    if (batches.length === 0 || batches[0].version !== tree.version + 1)
      return undefined;

    const symbols = tree.apply(batches, document.version, document.lineCount);
    if (symbols === undefined) return undefined;
    this.completed.set(document, { version: document.version, symbols });
    this.pruneHistory(document, document.version);
    return { version: document.version, symbols };
  }

  private publish(
    document: vscode.TextDocument,
    version: number,
    symbols: vscode.DocumentSymbol[],
  ): void {
    if (document.version !== version) return;
    this.completed.set(document, { version, symbols });
    this.syntaxTrees.set(
      document,
      new IncrementalCaplSyntaxTree(document, symbols),
    );
    this.pruneHistory(document, version);
  }

  private pruneHistory(document: vscode.TextDocument, version: number): void {
    const history = this.changeHistory.get(document);
    if (!history) return;
    const remaining = history.filter((batch) => batch.version > version);
    if (remaining.length > 0) this.changeHistory.set(document, remaining);
    else this.changeHistory.delete(document);
  }

  private finishParse(
    document: vscode.TextDocument,
    entry: InFlightParse,
  ): void {
    entry.settled = true;
    entry.source.dispose();
    if (this.inFlight.get(document) === entry) this.inFlight.delete(document);
  }

  private cancelIfUnobserved(entry: InFlightParse): void {
    if (entry.settled || entry.cancelled || entry.consumers.size === 0) {
      if (!entry.settled && entry.consumers.size === 0) {
        entry.cancelled = true;
        entry.source.cancel();
      }
      return;
    }
    if (
      [...entry.consumers].every(
        (consumer) => consumer.token?.isCancellationRequested === true,
      )
    ) {
      entry.cancelled = true;
      entry.source.cancel();
    }
  }

  private awaitWithCancellation<T>(
    promise: Promise<T>,
    token?: vscode.CancellationToken,
  ): Promise<T | undefined> {
    if (!token) return promise;
    if (token.isCancellationRequested) return Promise.resolve(undefined);

    return new Promise<T | undefined>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let subscription: vscode.Disposable | undefined;
      const settle = (callback: () => void) => {
        if (settled) return;
        settled = true;
        subscription?.dispose();
        if (timer !== undefined) clearTimeout(timer);
        callback();
      };
      const pollCancellation = () => {
        if (token.isCancellationRequested) settle(() => resolve(undefined));
        else timer = setTimeout(pollCancellation, 16);
      };
      const subscribe = token.onCancellationRequested;
      if (typeof subscribe === "function") {
        const registered = subscribe(() => settle(() => resolve(undefined)));
        if (settled) registered.dispose();
        else subscription = registered;
      }
      timer = setTimeout(pollCancellation, 16);
      void promise.then(
        (value) => {
          settle(() => resolve(value));
        },
        (error) => {
          settle(() => reject(error));
        },
      );
    });
  }
}

export const caplDocumentModelService = new CaplDocumentModelService();
