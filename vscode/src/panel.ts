/**
 * パネルの画面。サイドバーと小さい窓の両方に、同じものを出す。
 * 外部からは何も読み込まない (CSP で、この拡張の media/ の CSS と JS だけを許す)
 */
import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { ACTIONS, type Action, type View } from "./view.ts";

export const VIEW_ID = "tazuna.panel";
export const WINDOW_TYPE = "tazuna.window";

const PAGE = `
<main>
  <section class="turn" id="turn">
    <h2 id="headline" aria-live="polite"></h2>
    <p id="sub"></p>
    <button type="button" class="primary" id="primary"><span></span><span class="keys"></span></button>
    <div class="reins">
      <svg id="reins" viewBox="0 0 300 58" role="img"><path id="cord"/><circle id="grip" cy="11" r="6.5"/></svg>
      <div class="hands" id="hands" aria-hidden="true"><span>あなた</span><span>AI チャット</span><span>tazuna</span></div>
    </div>
  </section>
  <section class="body" id="body"></section>
  <footer>
    <div class="row" id="where">
      <span class="where"><b id="project"></b><span class="muted" id="place"></span></span>
      <button type="button" class="link" id="switch">切り替え</button>
    </div>
    <button type="button" class="row" id="auto" role="switch"><span>届いたら自動で当てる</span><span class="track" aria-hidden="true"></span></button>
  </footer>
</main>`;

export class Panels implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer {
  private readonly extensionUri: vscode.Uri;
  private readonly onAction: (action: Action, path: string | undefined) => void;
  private readonly open = new Map<vscode.Webview, { visible(): boolean }>();
  private window: vscode.WebviewPanel | null = null;
  private view: View | null = null;
  private sent = "";

  constructor(extensionUri: vscode.Uri, onAction: (action: Action, path: string | undefined) => void) {
    this.extensionUri = extensionUri;
    this.onAction = onAction;
  }

  /** どこかに見えているか (見えていれば、結果を通知で重ねて出さない) */
  get visible(): boolean {
    return [...this.open.values()].some((o) => o.visible());
  }

  get openWindow(): vscode.WebviewPanel | null {
    return this.window;
  }

  update(view: View): void {
    this.view = view;
    const text = JSON.stringify(view);
    if (text === this.sent) return;
    this.sent = text;
    for (const webview of this.open.keys()) void webview.postMessage({ type: "view", view });
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.attach(view.webview, () => view.visible, view.onDidDispose);
  }

  /** VS Code を開き直したとき、開いていた小さい窓に中身を戻す */
  async deserializeWebviewPanel(panel: vscode.WebviewPanel): Promise<void> {
    this.adopt(panel);
  }

  createWindow(): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(WINDOW_TYPE, "tazuna", vscode.ViewColumn.Active, {});
    this.adopt(panel);
    return panel;
  }

  private adopt(panel: vscode.WebviewPanel): void {
    this.window?.dispose();
    this.window = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, "media", "icon.svg");
    panel.onDidDispose(() => {
      if (this.window === panel) this.window = null;
    });
    this.attach(panel.webview, () => panel.visible, panel.onDidDispose);
  }

  private attach(webview: vscode.Webview, visible: () => boolean, onDidDispose: vscode.Event<void>): void {
    const media = vscode.Uri.joinPath(this.extensionUri, "media");
    webview.options = { enableScripts: true, localResourceRoots: [media] };
    this.open.set(webview, { visible });
    onDidDispose(() => this.open.delete(webview));
    webview.onDidReceiveMessage((message: unknown) => {
      const { action, path } = (typeof message === "object" && message !== null ? message : {}) as Record<string, unknown>;
      if (action === "ready") {
        if (this.view !== null) void webview.postMessage({ type: "view", view: this.view });
        return;
      }
      if (ACTIONS.includes(action as Action)) this.onAction(action as Action, typeof path === "string" ? path : undefined);
    });
    const nonce = randomBytes(16).toString("base64");
    const uri = (name: string): string => webview.asWebviewUri(vscode.Uri.joinPath(media, name)).toString();
    webview.html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="${uri("panel.css")}">
<title>tazuna</title>
</head>
<body hidden>${PAGE}
<script nonce="${nonce}" src="${uri("panel.js")}"></script>
</body>
</html>`;
  }
}
