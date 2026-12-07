/**
 * tazuna watch の画面で打つコマンド (1 文字 + Enter) の解釈。純粋関数。
 * 入力の読み取りは infra/watch-keys.ts、実行は commands/watch.ts。
 *
 * キーを押した瞬間に反応させる方式 (raw モード) にしないのは、Ctrl+C が SIGINT ではなくキー入力になって
 * パックやクリップボードの処理の途中で止められなくなるのと、Git Bash (mintty) では端末として読めないのと、
 * 誤って画面に貼り付けた長い文章の中の 1 文字に反応してしまうため (Vite の開発サーバーと同じ「打って Enter」)。
 */

export type WatchCommand = "pack" | "copy" | "build" | "verify" | "flow" | "help";

/** 1 回の入力 (ひとかたまりで届いた行) の解釈 */
export type WatchInput =
  | { kind: "command"; command: WatchCommand }
  /** p / c / b / v / n / h 以外の 1 行 (キーの一覧を出す) */
  | { kind: "unknown"; text: string }
  /** 複数行がまとめて届いた (画面への貼り付け。何もしない) */
  | { kind: "pasted"; lines: number }
  /** 空行だけ (Enter を押しただけ。何もしない) */
  | { kind: "empty" };

const COMMANDS: Readonly<Record<string, WatchCommand>> = {
  p: "pack",
  c: "copy",
  b: "build",
  v: "verify",
  n: "flow",
  h: "help",
  "?": "help",
};

/**
 * ひとかたまりで届いた行 (呼び出し側が短い間隔で届いたものをまとめる) を解釈する。
 * 全角の英字 (IME がオンのときの ｐ) と大文字は同じものとして扱う (NFKC で半角・小文字にそろえる)。
 * 内容のある行が 2 行以上なら貼り付けとみなし、どのコマンドも実行しない
 */
export function interpretWatchInput(lines: readonly string[]): WatchInput {
  const filled = lines.map((line) => line.normalize("NFKC").trim()).filter((line) => line !== "");
  if (filled.length === 0) return { kind: "empty" };
  if (filled.length > 1) return { kind: "pasted", lines: filled.length };
  const text = filled[0] as string;
  const command = COMMANDS[text.toLowerCase()];
  return command === undefined ? { kind: "unknown", text } : { kind: "command", command };
}

/** 番号で選ぶ候補 (watch の p・n で、対象の設計書が決まらないとき) */
export interface WatchChoice {
  /** 名前 (設計書のファイル名から .md を除いたもの。--design / flow next に渡す) */
  name: string;
  /** 名前の後ろに添える状態 (「draft 必須 3 / 後回し 1」など。無ければ空) */
  note: string;
}

/**
 * 候補を出した後に打った 1 行から、選んだ候補の位置 (0 から) を求める。番号 (1 から。全角の数字も) か名前
 * (.md は省略可・大文字小文字を区別しない) で選ぶ。どれにも当たらない・コマンドの文字・Enter だけ・貼り付けは null
 * (選ばずにやめる)。純粋関数
 */
export function pickWatchChoice(choices: readonly WatchChoice[], input: WatchInput | null): number | null {
  if (input === null || input.kind !== "unknown") return null;
  const text = input.text;
  if (/^[0-9]+$/.test(text)) {
    const n = Number(text);
    return n >= 1 && n <= choices.length ? n - 1 : null;
  }
  const wanted = text.replace(/\\/g, "/").split("/").pop()?.replace(/\.md$/i, "").toLowerCase() ?? "";
  const index = choices.findIndex((c) => c.name.toLowerCase() === wanted);
  return index === -1 ? null : index;
}
