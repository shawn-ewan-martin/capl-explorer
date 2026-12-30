import * as vscode from "vscode";

export class DecorationManager {
  private type: vscode.TextEditorDecorationType;
  private currentEditor: vscode.TextEditor | null = null;
  private currentSignature = "";

  constructor(ctx: vscode.ExtensionContext) {
    this.type = vscode.window.createTextEditorDecorationType({
      gutterIconPath: ctx.asAbsolutePath("media/dot.svg"),
      gutterIconSize: "contain",
      overviewRulerColor: "#B3C7DF",
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    });
    ctx.subscriptions.push(this.type);
  }

  apply(editor: vscode.TextEditor, symbols: vscode.DocumentSymbol[]) {
    if (this.currentEditor && this.currentEditor !== editor) {
      this.currentEditor.setDecorations(this.type, []);
    }
    const ranges: vscode.Range[] = [];
    for (const s of symbols) {
      ranges.push(s.selectionRange);
    }
    const signature = ranges
      .map(
        (range) =>
          `${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`,
      )
      .join("|");
    if (this.currentEditor === editor && this.currentSignature === signature)
      return;
    editor.setDecorations(this.type, ranges);
    this.currentEditor = editor;
    this.currentSignature = signature;
  }

  clear() {
    if (this.currentEditor) {
      this.currentEditor.setDecorations(this.type, []);
      this.currentEditor = null;
    }
    this.currentSignature = "";
  }
}
