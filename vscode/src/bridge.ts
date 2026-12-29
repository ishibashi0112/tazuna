/**
 * tazuna のコードを VS Code の中で動かすときの受け皿 (src/infra/host.ts)。
 * 端末に出すはずの文字は記録 (出力チャンネル) へ、クリップボードと確認は VS Code のものへ回す。
 * vscode を import しない (テストで差し替えられるように)
 */
import type { ClipboardResult } from "../../src/infra/clipboard.ts";
import type { Host } from "../../src/infra/host.ts";

export interface BridgeDeps {
  log(text: string): void;
  copy(text: string): Promise<void>;
  /** 失われる手修正があるときの確認。files はそのファイル */
  confirmLoss(files: readonly string[]): Promise<boolean>;
}

export class Bridge implements Host {
  private readonly deps: BridgeDeps;
  private printed: string[] = [];
  private copying: Promise<boolean> | null = null;
  /** 確認で「やめる」を選んだか */
  declined = false;
  /** 失われてよいと答えてもらったファイル (同じことを 2 回聞かない) */
  private readonly agreed = new Set<string>();

  constructor(deps: BridgeDeps) {
    this.deps = deps;
  }

  write(_stream: "stdout" | "stderr", text: string): void {
    this.printed.push(text);
    this.deps.log(text);
  }

  writeClipboard(text: string): ClipboardResult {
    // VS Code のクリップボードは非同期。呼び出し側 (tazuna) には受け付けたと返し、できたかは copied() で確かめる
    this.copying = this.copy(text);
    return { ok: true };
  }

  /** パネルのボタンで戻すので、ふつうは聞き返さない。手修正が失われるときだけ確かめる */
  async confirm(_question: string, details: readonly string[]): Promise<boolean> {
    const files = details.map((f) => f.replaceAll("\\", "/")).filter((f) => !this.agreed.has(f));
    if (files.length === 0) return true;
    const ok = await this.deps.confirmLoss(files);
    if (ok) for (const file of files) this.agreed.add(file);
    else this.declined = true;
    return ok;
  }

  /** 答えを忘れる (元に戻す操作の終わりに) */
  forgetAgreed(): void {
    this.agreed.clear();
  }

  async copy(text: string): Promise<boolean> {
    try {
      await this.deps.copy(text);
      return true;
    } catch (e) {
      this.deps.log(`クリップボードにコピーできませんでした: ${e instanceof Error ? e.message : String(e)}\n`);
      return false;
    }
  }

  /** 1 つの操作を始める (前の操作の出力とコピーを忘れる) */
  begin(): void {
    this.printed = [];
    this.copying = null;
    this.declined = false;
  }

  /** この操作で出した文字 */
  output(): string {
    return this.printed.join("");
  }

  /** この操作でクリップボードに入れられたか (何も入れていなければ false) */
  async copied(): Promise<boolean> {
    return this.copying === null ? false : this.copying;
  }
}
