import * as vscode from "vscode";

let channel: vscode.OutputChannel | undefined;
let lines = 0;
function getOutputChannel(): vscode.OutputChannel {
  return channel ??= vscode.window.createOutputChannel(vscode.l10n.t("CAPL Explorer"));
}

export function reportError(context: string, error: unknown): void {
  const output = getOutputChannel();
  if (++lines > 1000) {
    output.clear();
    lines = 1;
  }
  output.appendLine(
    `[${new Date().toLocaleTimeString()}] ${context}: ${String(error).slice(0, 2000)}`,
  );
}
export function showOutput(): void {
  getOutputChannel().show(true);
}
export function disposeOutput(): void {
  channel?.dispose();
  channel = undefined;
  lines = 0;
}
