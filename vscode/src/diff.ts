/**
 * 当てた変更の差分を VS Code の差分の画面で開く。左は履歴に残した当てる前の中身、右は今のファイル
 * (右はそのまま直せる)。Shift_JIS のファイルは、VS Code の設定によらず正しい文字で開く
 */
import { join } from "node:path";
import * as vscode from "vscode";
import { decodeFile } from "../../src/core/encoding.ts";
import { readSide, type AppliedChange, type AppliedFile } from "./applied.ts";

const SCHEME = "tazuna-before";

/** 履歴の中身 (当てる前) を、読むだけの文書として出す */
export class BeforeContent implements vscode.TextDocumentContentProvider {
  static register(): vscode.Disposable {
    return vscode.workspace.registerTextDocumentContentProvider(SCHEME, new BeforeContent());
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    const { root, id, path } = JSON.parse(uri.query) as { root: string; id: string; path: string };
    const bytes = readSide(root, id, "before", path);
    if (bytes === null) return "";
    const doc = decodeFile(bytes);
    return doc.lines.map((l) => l.text).join("\n") + (doc.trailingNewline ? "\n" : "");
  }
}

/** パスは今のファイルと同じにする (名前の変わったファイルに見えないように) */
const beforeUri = (root: string, id: string, path: string): vscode.Uri =>
  vscode.Uri.file(join(root, path)).with({ scheme: SCHEME, query: JSON.stringify({ root, id, path }) });

/** 今のファイル。Shift_JIS なら、その文字コードで開いておく (この後の差分の画面が同じ文書を使う) */
async function currentUri(root: string, id: string, file: AppliedFile): Promise<vscode.Uri> {
  const uri = vscode.Uri.file(join(root, file.path));
  const after = readSide(root, id, "after", file.path);
  if (after !== null && decodeFile(after).encoding === "shift_jis") {
    await vscode.workspace.openTextDocument(uri, { encoding: "shiftjis" });
  }
  return uri;
}

export async function openFileDiff(root: string, change: AppliedChange, file: AppliedFile): Promise<void> {
  const before = beforeUri(root, change.id, file.path);
  if (file.op === "delete") {
    await vscode.window.showTextDocument(before);
    return;
  }
  const current = await currentUri(root, change.id, file);
  if (file.op === "create") {
    await vscode.window.showTextDocument(current);
    return;
  }
  await vscode.commands.executeCommand("vscode.diff", before, current, `${file.path} (当てる前 ↔ 今)`);
}

/** 変えたコードをまとめて 1 つの画面で。仕様書・作業メモは一覧から 1 つずつ開く (長い文書の下にコードが隠れるため) */
export async function openAllDiffs(root: string, change: AppliedChange): Promise<void> {
  const code = change.files.filter((f) => !f.isDoc);
  const files = code.length > 0 ? code : change.files;
  const [only] = files;
  if (only !== undefined && files.length === 1) {
    await openFileDiff(root, change, only);
    return;
  }
  const resources: [vscode.Uri, vscode.Uri | undefined, vscode.Uri | undefined][] = [];
  for (const file of files) {
    resources.push([
      vscode.Uri.file(join(root, file.path)),
      file.op === "create" ? undefined : beforeUri(root, change.id, file.path),
      file.op === "delete" ? undefined : await currentUri(root, change.id, file),
    ]);
  }
  await vscode.commands.executeCommand("vscode.changes", change.title || "tazuna で当てた変更", resources);
}
