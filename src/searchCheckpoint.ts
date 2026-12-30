import * as vscode from "vscode";

export class SearchCheckpoint {
  private deadline = Date.now() + 8;
  constructor(private readonly token?: vscode.CancellationToken) {}
  get due(): boolean {
    return !!this.token?.isCancellationRequested || Date.now() >= this.deadline;
  }
  async resume(): Promise<boolean> {
    if (this.token?.isCancellationRequested) return false;
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.deadline = Date.now() + 8;
    return !this.token?.isCancellationRequested;
  }
}
