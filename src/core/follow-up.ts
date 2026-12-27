/**
 * 前の変更の残り (follow-up) の純粋ロジック (v0.46.0)。
 *
 * 仕様書の更新もれと、消すはずのコメントの残りを、利用者が気にしなくても次の変更で AI が片付けるように、
 * 次のパックに <follow_up> として書き添える。中身は 3 つ:
 * - 仕様書を書いた後にコードが変わった仕様書 (手で直した分など。パックのたびに spec-sync.ts で求める)
 * - changes.md が変えたのに、どの仕様書にも書かれていないコード (適用のときに記録する)
 * - changes.md が足した・変えた行の、消すべきコメント (適用のときに comment-check.ts の指摘を記録する)
 *
 * 適用のときの分は状態ディレクトリの followup.json に残し、パックのたびに、もう無くなったものを外す。
 * 記録は tazuna が書くが、状態ディレクトリは非信頼入力として読む (形を確かめ、パスは使う前に検証する)。
 * ファイル I/O はしない (読み書きは commands/follow-up.ts)
 */
import { COMMENT_ISSUE_LABELS, type CommentIssueKind } from "./comment-check.ts";
import { describeStaleFiles, type StaleFile } from "./spec-sync.ts";

export interface LeftoverComment {
  /** ルート相対 (`/` 区切り) */
  path: string;
  kind: CommentIssueKind;
  /** 行の中身 (前後の空白を除く) */
  text: string;
  /** 最後の適用の後に、パックで AI に伝えた */
  packed?: boolean;
  /** AI に伝えた後の適用で残った回数 */
  rounds?: number;
}

export interface FollowUp {
  comments: LeftoverComment[];
  /** changes.md が変えたのに、どの仕様書にも書かれていないコードのファイル */
  unspecced: string[];
}

export const EMPTY_FOLLOW_UP: FollowUp = { comments: [], unspecced: [] };

/** 記録に残す・書き添える数の上限 (古いものから捨てる) */
export const MAX_COMMENTS = 20;
export const MAX_UNSPECCED = 10;
/** AI に伝えても残ったコメントを、残すと決めたものとみなすまでの回数 (「なぜ」のコメントを取り違えた指摘を繰り返さない) */
export const COMMENT_ROUNDS = 2;

const FORMAT = 1;

const key = (path: string): string => path.replace(/\\/g, "/").normalize("NFC").toLowerCase();

const isKind = (value: unknown): value is CommentIssueKind => typeof value === "string" && Object.hasOwn(COMMENT_ISSUE_LABELS, value);

/** followup.json を読む。壊れている・形が違うものは空 */
export function parseFollowUp(json: string): FollowUp {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return EMPTY_FOLLOW_UP;
  }
  if (typeof raw !== "object" || raw === null) return EMPTY_FOLLOW_UP;
  const { format, comments, unspecced } = raw as { format?: unknown; comments?: unknown; unspecced?: unknown };
  if (format !== FORMAT) return EMPTY_FOLLOW_UP;
  return {
    comments: (Array.isArray(comments) ? (comments as unknown[]) : []).flatMap((c) => {
      if (typeof c !== "object" || c === null) return [];
      const { path, kind, text, packed, rounds } = c as Record<string, unknown>;
      if (typeof path !== "string" || !isKind(kind) || typeof text !== "string" || text === "") return [];
      return [{ path, kind, text, ...(packed === true ? { packed } : {}), ...(typeof rounds === "number" ? { rounds } : {}) }];
    }),
    unspecced: (Array.isArray(unspecced) ? (unspecced as unknown[]) : []).filter((p): p is string => typeof p === "string" && p !== ""),
  };
}

export function renderFollowUp(followUp: FollowUp): string {
  return `${JSON.stringify({ format: FORMAT, comments: followUp.comments, unspecced: followUp.unspecced }, null, 1)}\n`;
}

export const isEmptyFollowUp = (followUp: FollowUp): boolean => followUp.comments.length === 0 && followUp.unspecced.length === 0;

/**
 * 適用 1 回分を重ねる。AI に伝えた後の適用なら回数を進め、伝えても残り続けるコメントは外す
 * (消えたかどうかは pruneFollowUp がファイルを見て決める)
 */
export function mergeFollowUp(current: FollowUp, added: FollowUp): FollowUp {
  const comments = current.comments.flatMap((c): LeftoverComment[] => {
    if (c.packed !== true) return [c];
    const rounds = (c.rounds ?? 0) + 1;
    return rounds >= COMMENT_ROUNDS ? [] : [{ path: c.path, kind: c.kind, text: c.text, rounds }];
  });
  for (const comment of added.comments) {
    if (!comments.some((c) => key(c.path) === key(comment.path) && c.text === comment.text)) comments.push(comment);
  }
  const unspecced = [...current.unspecced];
  for (const path of added.unspecced) {
    if (!unspecced.some((p) => key(p) === key(path))) unspecced.push(path);
  }
  return { comments: comments.slice(-MAX_COMMENTS), unspecced: unspecced.slice(-MAX_UNSPECCED) };
}

/** パックで AI に伝えた印を付ける */
export const markPacked = (followUp: FollowUp): FollowUp => ({
  ...followUp,
  comments: followUp.comments.map((c) => ({ ...c, packed: true })),
});

export interface PruneInput {
  /** ファイルの今の行 (無い・読めなければ null) */
  lines: (path: string) => readonly string[] | null;
  /** どれかの仕様書の「対象ファイル」にあるか */
  specced: (path: string) => boolean;
}

/** もう無くなったもの (消えたコメント・仕様書に書かれたファイル・消えたファイル) を外す */
export function pruneFollowUp(followUp: FollowUp, input: PruneInput): FollowUp {
  const cache = new Map<string, Set<string> | null>();
  const linesOf = (path: string): Set<string> | null => {
    const known = cache.get(path);
    if (known !== undefined) return known;
    const lines = input.lines(path);
    const set = lines === null ? null : new Set(lines.map((l) => l.trim()));
    cache.set(path, set);
    return set;
  };
  return {
    comments: followUp.comments.filter((c) => linesOf(c.path)?.has(c.text) === true),
    unspecced: followUp.unspecced.filter((p) => !input.specced(p) && linesOf(p) !== null),
  };
}

/** パスを外す (巻き戻したファイル・「docs: 変更なし」で挙げられたファイル) */
export function dropPaths(followUp: FollowUp, paths: readonly string[]): FollowUp {
  const gone = new Set(paths.map(key));
  return {
    comments: followUp.comments.filter((c) => !gone.has(key(c.path))),
    unspecced: followUp.unspecced.filter((p) => !gone.has(key(p))),
  };
}

// ---- <follow_up> ブロック ----

/** コードに追いついていない仕様書 */
export interface StaleSpecItem {
  path: string;
  files: readonly StaleFile[];
  /** 機械的な突き合わせで見つかった、確かめる所 */
  findings: readonly string[];
}

const MAX_FINDINGS = 10;

export interface FollowUpBlockInput {
  stale: readonly StaleSpecItem[];
  followUp: FollowUp;
  /** 行の中身に通す変換 (認証情報マスク) */
  transform?: ((text: string) => string) | undefined;
}

/** 端末の 1 行 (残りが無ければ undefined) */
export function describeFollowUp(staleSpecs: number, followUp: FollowUp): string | undefined {
  const parts = [
    ...(staleSpecs === 0 ? [] : [`コードに追いついていない仕様書 ${staleSpecs} 件`]),
    ...(followUp.unspecced.length === 0 ? [] : [`仕様書に書いていないコード ${followUp.unspecced.length} 件`]),
    ...(followUp.comments.length === 0 ? [] : [`残っているコメント ${followUp.comments.length} 行`]),
  ];
  return parts.length === 0 ? undefined : `${parts.join("・")} (次の変更と一緒に片付けるよう AI に伝えます)`;
}

/** <follow_up> ブロック (閉じタグ・末尾改行込み)。残りが無ければ undefined */
export function renderFollowUpBlock(input: FollowUpBlockInput): string | undefined {
  const { stale, followUp } = input;
  const transform = input.transform ?? ((t: string): string => t);
  if (stale.length === 0 && isEmptyFollowUp(followUp)) return undefined;
  const parts: string[] = [];
  if (stale.length > 0) {
    parts.push(
      [
        "## コードに追いついていない仕様書",
        "",
        "仕様書を書いた後に、手での修正などでコードが変わっています。書かれている振る舞いは今と違うかもしれないので、コードを正としてください。変わったファイルを 1 つずつ仕様書の記述に照らし、違う所を直します。照らしたファイルの名前を CHANGES の概要の「照らしたファイル: 」の行にすべて書いてください(書かれていないファイルは、ツールが次も残りとして挙げます)。直す記述が無かった仕様書は「最終更新」の行だけを今日の日付にします。",
        "",
        ...stale.flatMap((s) => [
          `- ${s.path} — 変わったファイル: ${describeStaleFiles(s.files, 20)}`,
          ...(s.findings.length === 0
            ? []
            : [
                "  - 文字の比較で見つかった、確かめる所(食い違いでないこともある):",
                ...s.findings.slice(0, MAX_FINDINGS).map((f) => `    - ${f}`),
                ...(s.findings.length > MAX_FINDINGS ? [`    - ほか ${s.findings.length - MAX_FINDINGS} 件`] : []),
              ]),
        ]),
      ].join("\n"),
    );
  }
  if (followUp.unspecced.length > 0) {
    parts.push(
      [
        "## まだ仕様書に書いていない変更",
        "",
        "前の changes.md で変えた後、どの仕様書の「対象ファイル」にも書かれていないコードです。画面・機能の振る舞いを決めているものなら、その画面・機能の仕様書に書いてください(無ければ create)。振る舞いに関わらないものなら、CHANGES の概要に「docs: 変更なし (理由)」の行でファイル名を挙げてください。",
        "",
        ...followUp.unspecced.map((p) => `- ${p}`),
      ].join("\n"),
    );
  }
  if (followUp.comments.length > 0) {
    const byPath = new Map<string, LeftoverComment[]>();
    for (const c of followUp.comments) byPath.set(c.path, [...(byPath.get(c.path) ?? []), c]);
    parts.push(
      [
        "## 残っているコメント",
        "",
        "前の changes.md で足した行のうち、「コード中のコメント」の決まりに合わないと見えるものです。変えるメソッドの外にあっても、次のとおりに片付けてください: 変更の経緯・コメントアウトしたコードは消す、業務ルールの中身は ID だけにする、デザイナーのファイルの手書きのコードは本体へ移す。必要な「なぜ」のコメントなら残してかまいません。",
        "",
        ...[...byPath].flatMap(([path, list]) => [
          `- ${path}`,
          ...list.map((c) => `  - ${COMMENT_ISSUE_LABELS[c.kind]}: ${transform(c.text)}`),
        ]),
      ].join("\n"),
    );
  }
  return [
    "<follow_up>",
    "前の変更の残りです。今回の changes.md で、依頼の変更と一緒に片付けてください(これだけのために質問や別の changes.md はしない。長くて 1 回に収まらなければ、依頼の変更を先にし、残りは次の回でかまいません)。相談だけの回答では何もしなくてよいです。",
    "",
    parts.join("\n\n"),
    "</follow_up>",
    "",
  ].join("\n");
}
