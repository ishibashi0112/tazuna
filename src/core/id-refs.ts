/**
 * テストのファイルと動作検証の手順 (verify.md) から、業務ルール・場面の ID を指す名前を拾う (findIdReferences)。
 *
 * ID の書き方は手順文の「テストの名前・手順の見出しの先頭に ID」(`S-3 締めた月の…` / 名前に - を使えない言語では
 * `S3_…`)。テストのファイルではどの行でも拾い (テスト名・describe・コメント)、verify.md では見出しの行だけを拾う。
 * ID の直後の「例2」(`R-1 例2 …` / `R1_例2_…`。複数は `R-1 例1・例3`) は、その ID の例を確かめるテストの印。
 *
 * tazuna docs check (docs-check.ts) が、仕様書の業務ルール・場面とテストのつながりを確かめるのに使う。
 * 0.31〜0.42 の開発の流れ (core/flow-tests.ts) から、名前を拾う部分だけを残したもの (v0.43.0)。
 * ファイル I/O はしない (読むのは commands/docs-check-run.ts)
 */

export type ReferenceKind = "test" | "verify";

export interface IdReference {
  /** R-3 / S-3 (半角にそろえ、先頭の 0 を外したもの) */
  id: string;
  /** ルート相対 (`/` 区切り) */
  path: string;
  /** 1 から */
  line: number;
  kind: ReferenceKind;
  /** テストの名前・見出し (表示用) */
  label: string;
  /** ID の直後に書いた例の番号 (「R-1 例2・例3」の 2 と 3。無ければ空) */
  examples: number[];
}

/** 動作検証の手順 (tazuna-db verify の verify.md) */
export const isVerifyPath = (path: string): boolean => /\.verify\.md$/i.test(path);

/**
 * `S-3` の形。後ろは空白・区切りの記号・日本語のどれか (`"S-1"` のようなテストのデータ・`S-1.5` は拾わない)。
 * 前は英数字・_・- 以外
 */
const HYPHEN_ID = /(?<![A-Za-z0-9_-])([RS])-(\d{1,4})(?=[\s:：_,、。)\]）】]|[^\x00-\x7F])/gu;
/** `S3_` の形 (`S3_R2_…` のように続けてもよい)。前は英数字以外 (`test_S3_…` も拾う) */
const UNDERSCORE_IDS = /(?<![A-Za-z0-9])((?:[RS]\d{1,4}_)+)([\p{L}\p{N}_]*)/gu;
const QUOTED = /(["'`])((?:\\.|(?!\1).)*?)\1/g;
const HEADING_LINE = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
/** ID の直後の「例2」「例1・例3」「例 1, 3」 */
const HYPHEN_EXAMPLES = /^\s*例\s*(\d{1,3})(?!\d)((?:\s*[・,、/]\s*(?:例\s*)?\d{1,3}(?![\d.,]\d))*)/u;
/** `R1_` の後の「例2_」「例1_例3_」 */
const UNDERSCORE_EXAMPLES = /^例(\d{1,3})((?:_例\d{1,3})*)(?=_|$|[^\p{N}])/u;

/** 例の番号の並び (「例1・例3」→ [1, 3]) */
function exampleNumbers(match: RegExpExecArray | null): number[] {
  if (match === null) return [];
  const numbers = [Number.parseInt(match[1] as string, 10)];
  for (const m of (match[2] ?? "").matchAll(/\d{1,3}/g)) numbers.push(Number.parseInt(m[0], 10));
  return [...new Set(numbers)];
}

const normalizeId = (kind: string, digits: string): string => `${kind}-${Number.parseInt(digits, 10)}`;

/** 行の頭のコメント・見出しの印を外し、長ければ切る */
function lineLabel(line: string): string {
  const text = line
    .trim()
    .replace(/^(?:#{1,6}\s+|\/\/+\s*|\/\*+\s*|\*+\s*|'+\s*|--+\s*|rem\s+)/i, "")
    .replace(/\s*\*\/\s*$/, "")
    .trim();
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/** 位置 index を含む引用符の中身 (無ければ null) */
function quotedAround(line: string, index: number): string | null {
  QUOTED.lastIndex = 0;
  for (let m = QUOTED.exec(line); m !== null; m = QUOTED.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (index > start && index < end) return (m[2] as string).trim();
  }
  return null;
}

/** 定数の名前 (`S3_BUCKET` のような、小文字も日本語も無い名前) は ID の名前とみなさない */
const looksLikeConstant = (rest: string): boolean => rest !== "" && !/[a-z]/.test(rest) && !/[^\x00-\x7F]/.test(rest);

/**
 * 1 つのファイルから ID を指す名前を拾う。テストのファイルはどの行でも、verify.md は見出しの行だけ。
 * 同じファイルの同じ ID と名前は 1 つにまとめる (最初の行)
 */
export function findIdReferences(path: string, content: string): IdReference[] {
  const kind: ReferenceKind = isVerifyPath(path) ? "verify" : "test";
  const lines = content.replace(/^﻿/, "").split(/\r?\n/);
  const refs: IdReference[] = [];
  const seen = new Set<string>();
  const push = (id: string, line: number, label: string, examples: number[] = []): void => {
    const key = `${id}\u0000${label}\u0000${examples.join(",")}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ id, path, line, kind, label: label === "" ? id : label, examples });
  };
  const hyphenExamples = (text: string, m: RegExpMatchArray): number[] =>
    exampleNumbers(HYPHEN_EXAMPLES.exec(text.slice((m.index ?? 0) + m[0].length)));
  /** `S3_R2_例1_` の例は最後の ID のもの */
  const underscoreIds = (chain: string, rest: string): Array<{ id: string; examples: number[] }> => {
    const ids = chain.split("_").filter((s) => s !== "");
    const examples = exampleNumbers(UNDERSCORE_EXAMPLES.exec(rest));
    return ids.map((id, index) => ({ id: normalizeId(id[0] as string, id.slice(1)), examples: index === ids.length - 1 ? examples : [] }));
  };
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] as string;
    if (kind === "verify") {
      // コードブロックの中の # はコメント (SQL など) なので見出しにしない
      const fenceMatch = /^\s*(```+|~~~+)/.exec(raw);
      if (fenceMatch !== null) {
        const mark = (fenceMatch[1] as string).slice(0, 3);
        fence = fence === null ? mark : fence === mark ? null : fence;
        continue;
      }
      if (fence !== null) continue;
      const heading = HEADING_LINE.exec(raw.normalize("NFKC"));
      if (heading === null) continue;
      const text = heading[1] as string;
      for (const m of text.matchAll(HYPHEN_ID)) push(normalizeId(m[1] as string, m[2] as string), i + 1, lineLabel(text), hyphenExamples(text, m));
      for (const m of text.matchAll(UNDERSCORE_IDS)) {
        for (const { id, examples } of underscoreIds(m[1] as string, m[2] as string)) push(id, i + 1, lineLabel(text), examples);
      }
      continue;
    }
    const line = raw.normalize("NFKC");
    for (const m of line.matchAll(HYPHEN_ID)) {
      const label = quotedAround(line, m.index) ?? lineLabel(line);
      push(normalizeId(m[1] as string, m[2] as string), i + 1, label, hyphenExamples(line, m));
    }
    for (const m of line.matchAll(UNDERSCORE_IDS)) {
      const chain = m[1] as string;
      const rest = m[2] as string;
      if (looksLikeConstant(rest)) continue;
      const label = quotedAround(line, m.index) ?? `${chain}${rest}`;
      for (const { id, examples } of underscoreIds(chain, rest)) push(id, i + 1, label, examples);
    }
  }
  return refs;
}

