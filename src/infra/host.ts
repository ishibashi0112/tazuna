/**
 * 端末・クリップボード・確認の差し替え口 (VS Code 拡張 vscode/ のため)。
 * 拡張は tazuna を別のプロセスで起動せず、同じコードを VS Code の中で動かす。そのとき画面に出すもの・
 * クリップボード・はい / いいえの確認だけを VS Code のものに替える。差し替えなければ (コマンドとして使うとき) 今までどおり。
 */
import type { ClipboardResult } from "./clipboard.ts";

export interface Host {
  /** 端末に出す文字 (サニタイズ済み。装飾なし) */
  write(stream: "stdout" | "stderr", text: string): void;
  writeClipboard(text: string): ClipboardResult;
  /** はい / いいえの確認。details は確かめてもらいたいもの (失われる手修正のあるファイルなど) */
  confirm(question: string, details: readonly string[]): Promise<boolean>;
}

let current: Host | null = null;

/** 差し替える (null で元に戻す) */
export function setHost(host: Host | null): void {
  current = host;
}

export function currentHost(): Host | null {
  return current;
}
