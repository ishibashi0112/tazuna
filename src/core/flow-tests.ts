/**
 * 開発の流れのテストの段 (v0.32.0、段階 2a「テストの段を分ける」) の純粋ロジック。
 *
 * - テストのファイルと動作検証の手順 (verify.md) から、業務ルール・場面の ID を指す名前を拾う (findIdReferences)
 * - 設計書の ID ごとに、確かめ方 (自動 / DB / 手動) に見合うテスト・手順があるかの対応表を作る (buildCoverage)。
 *   表は毎回ファイルから作る (AI が書いた対応を信じない。設計書 §「つながりをどこまで担保できるか」)
 * - 承認したテストの指紋 (testsFingerprint)。ファイルの単位で、中身が 1 バイトでも変われば変わる
 *
 * ID の書き方は手順文 v15 の「テストの名前・手順の見出しの先頭に ID」(`S-3 締めた月の…` / 名前に - を
 * 使えない言語では `S3_…`)。テストのファイルではどの行でも拾い (テスト名・describe・コメント)、verify.md では
 * 見出しの行だけを拾う。ファイル I/O はしない (読むのは commands/flow.ts)
 */
import { createHash } from "node:crypto";
import { classifyCheck, CHECK_KIND_LABELS, type CheckKind, type Premise, type PremiseItem, type PremiseProblem } from "./flow.ts";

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
}

/** 動作検証の手順 (ashiato verify の verify.md) */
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
  const push = (id: string, line: number, label: string): void => {
    const key = `${id}\u0000${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ id, path, line, kind, label: label === "" ? id : label });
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
      for (const m of text.matchAll(HYPHEN_ID)) push(normalizeId(m[1] as string, m[2] as string), i + 1, lineLabel(text));
      for (const m of text.matchAll(UNDERSCORE_IDS)) {
        for (const id of (m[1] as string).split("_").filter((s) => s !== "")) {
          push(normalizeId(id[0] as string, id.slice(1)), i + 1, lineLabel(text));
        }
      }
      continue;
    }
    const line = raw.normalize("NFKC");
    for (const m of line.matchAll(HYPHEN_ID)) {
      const label = quotedAround(line, m.index) ?? lineLabel(line);
      push(normalizeId(m[1] as string, m[2] as string), i + 1, label);
    }
    for (const m of line.matchAll(UNDERSCORE_IDS)) {
      const chain = m[1] as string;
      const rest = m[2] as string;
      if (looksLikeConstant(rest)) continue;
      const label = quotedAround(line, m.index) ?? `${chain}${rest}`;
      for (const id of chain.split("_").filter((s) => s !== "")) push(normalizeId(id[0] as string, id.slice(1)), i + 1, label);
    }
  }
  return refs;
}

/**
 * テストの結果に出た名前 (スイートの名前を「 > 」でつないだもの) が指す ID。findIdReferences のテストのファイルと
 * 同じ書き方 (`S-3 …` / `S3_R2_…`。定数の名前は除く) を読む。並びは出てきた順、重なりは 1 つ
 */
export function idsInName(name: string): string[] {
  // 名前の末尾の ID (「… S-3」) も読めるように、後ろに空白を足す
  const text = `${name.normalize("NFKC")} `;
  const ids: string[] = [];
  const add = (id: string): void => {
    if (!ids.includes(id)) ids.push(id);
  };
  for (const m of text.matchAll(HYPHEN_ID)) add(normalizeId(m[1] as string, m[2] as string));
  for (const m of text.matchAll(UNDERSCORE_IDS)) {
    if (looksLikeConstant(m[2] as string)) continue;
    for (const id of (m[1] as string).split("_").filter((s) => s !== "")) add(normalizeId(id[0] as string, id.slice(1)));
  }
  return ids;
}

export interface CoverageRow {
  item: PremiseItem;
  /** 確かめ方の種類 (classifyCheck) */
  kinds: CheckKind[];
  tests: IdReference[];
  verifies: IdReference[];
  /** 確かめ方に見合うものが無い種類 (自動のテスト・DB の手順。手動は設計書の行そのものが確認の項目) */
  missing: CheckKind[];
}

export interface Coverage {
  rows: CoverageRow[];
  /** どの設計書にも無い ID を指す名前 */
  unknown: IdReference[];
  /** この設計書の ID を指すものがあるファイル (承認したテストの指紋の範囲) */
  files: string[];
  problems: PremiseProblem[];
}

/**
 * 設計書の ID ごとの対応表。knownIds はリポジトリのすべての設計書の ID (ほかの設計書の ID を指す名前を
 * 「無い ID」としないため)
 */
export function buildCoverage(premise: Premise, refs: readonly IdReference[], knownIds: ReadonlySet<string>): Coverage {
  const rows: CoverageRow[] = [];
  const problems: PremiseProblem[] = [];
  const files = new Set<string>();
  for (const item of premise.items) {
    const mine = refs.filter((r) => r.id === item.id);
    for (const r of mine) files.add(r.path);
    const tests = mine.filter((r) => r.kind === "test");
    const verifies = mine.filter((r) => r.kind === "verify");
    const kinds = classifyCheck(item.check);
    const missing: CheckKind[] = [];
    if (!item.retired) {
      if (kinds.includes("auto") && tests.length === 0) missing.push("auto");
      if (kinds.includes("db") && verifies.length === 0) missing.push("db");
    }
    rows.push({ item, kinds, tests, verifies, missing });
    if (item.retired && mine.length > 0) {
      problems.push({
        severity: "warning",
        message: `${item.id} は廃止ですが、指すテスト・手順が残っています (${mine.map(refLocation).join(", ")})`,
      });
    }
    if (!item.retired && kinds.length === 0) {
      problems.push({
        severity: "error",
        message: `${item.id} の確かめ方が決まっていません (設計書の確かめ方の列に 自動 / DB / 手動 と何で確かめるかを書き、前提を承認し直してください)`,
      });
    }
    if (missing.includes("auto")) {
      problems.push({
        severity: "error",
        message: `${item.id} (確かめ方: ${item.check ?? ""}) を確かめるテストがありません (テストの名前の先頭に ${item.id} か ${item.id.replace("-", "")}_ を付けます)`,
      });
    }
    if (missing.includes("db")) {
      problems.push({
        severity: "error",
        message: `${item.id} (確かめ方: ${item.check ?? ""}) の動作検証の手順がありません (verify.md の手順の見出しの先頭に ${item.id} を付けます)`,
      });
    }
  }
  const unknown = refs.filter((r) => !knownIds.has(r.id));
  if (unknown.length > 0) {
    problems.push({
      severity: "warning",
      message: `設計書に無い ID を指す名前があります: ${unknown.slice(0, 5).map((r) => `${r.id} (${refLocation(r)})`).join(", ")}${unknown.length > 5 ? ` ほか ${unknown.length - 5} 件` : ""}`,
    });
  }
  return { rows, unknown, files: [...files].sort(), problems };
}

const refLocation = (r: IdReference): string => `${r.path}:${r.line}`;

/** 確かめ方の欄の表示 (「自動 + DB」。決まっていなければ「未定」) */
export function checkKindsLabel(kinds: readonly CheckKind[]): string {
  return kinds.length === 0 ? "未定" : kinds.map((k) => CHECK_KIND_LABELS[k]).join(" + ");
}

export interface TestFileDigest {
  path: string;
  sha256: string;
}

/** 承認したテストの指紋 (ファイルのパスと中身の sha256 の並びから。並びの順によらない) */
export function testsFingerprint(files: readonly TestFileDigest[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return createHash("sha256")
    .update(JSON.stringify(sorted.map((f) => [f.path, f.sha256])), "utf8")
    .digest("hex");
}

/** 承認したときに残す ID ごとの名前 (承認し直すとき、変わった所を見せる) */
export interface StoredCoverageRow {
  id: string;
  refs: string[];
}

export const storedCoverage = (coverage: Coverage): StoredCoverageRow[] =>
  coverage.rows.map((row) => ({ id: row.item.id, refs: [...row.tests, ...row.verifies].map((r) => `${r.path}: ${r.label}`) }));

/** 前回の承認からの変更 (テストの名前の増減した ID と、中身の変わったファイル) */
export interface TestsDiff {
  /** 名前が増えた・減った ID */
  ids: string[];
  /** 中身の変わったファイル・増えたファイル・消えたファイル */
  changedFiles: string[];
  addedFiles: string[];
  removedFiles: string[];
}

export function diffTests(
  before: { rows: readonly StoredCoverageRow[]; files: readonly TestFileDigest[] },
  afterRows: readonly StoredCoverageRow[],
  afterFiles: readonly TestFileDigest[],
): TestsDiff {
  const oldRows = new Map(before.rows.map((r) => [r.id, JSON.stringify([...r.refs].sort())]));
  const ids = afterRows.filter((r) => oldRows.get(r.id) !== JSON.stringify([...r.refs].sort())).map((r) => r.id);
  for (const r of before.rows) if (!afterRows.some((a) => a.id === r.id) && r.refs.length > 0) ids.push(r.id);
  const oldFiles = new Map(before.files.map((f) => [f.path, f.sha256]));
  const newFiles = new Map(afterFiles.map((f) => [f.path, f.sha256]));
  return {
    ids,
    changedFiles: afterFiles.filter((f) => oldFiles.has(f.path) && oldFiles.get(f.path) !== f.sha256).map((f) => f.path),
    addedFiles: afterFiles.filter((f) => !oldFiles.has(f.path)).map((f) => f.path),
    removedFiles: before.files.filter((f) => !newFiles.has(f.path)).map((f) => f.path),
  };
}

export function describeTestsDiff(diff: TestsDiff): string {
  const parts = [
    ...(diff.changedFiles.length > 0 ? [`変わったファイル ${diff.changedFiles.join(", ")}`] : []),
    ...(diff.addedFiles.length > 0 ? [`増えたファイル ${diff.addedFiles.join(", ")}`] : []),
    ...(diff.removedFiles.length > 0 ? [`消えたファイル ${diff.removedFiles.join(", ")}`] : []),
    ...(diff.ids.length > 0 ? [`名前の変わった ID ${diff.ids.join(", ")}`] : []),
  ];
  return parts.length === 0 ? "変わった所なし" : parts.join(" / ");
}

/** 対応表の 1 行 (flow status と承認の一覧)。純粋関数 */
export function describeCoverageRow(row: CoverageRow): string[] {
  const { item } = row;
  if (item.retired) return [`  ${item.id}  廃止`];
  const mark = row.kinds.length === 0 ? "?" : row.missing.length > 0 ? "✗" : "✓";
  const head = `${mark} ${item.id}  [${checkKindsLabel(row.kinds)}]`;
  const refs = [...row.tests, ...row.verifies];
  const lines = [refs.length === 0 ? `${head}  ${row.kinds.includes("manual") && row.missing.length === 0 ? "手動で確かめる (設計書の行が確認の項目)" : "テスト・手順なし"}` : head];
  for (const r of refs) lines.push(`      ${r.path}:${r.line}  ${r.label}`);
  if (refs.length > 0 && row.kinds.includes("manual")) lines.push("      手動で確かめる分は設計書の行が確認の項目");
  return lines;
}

/** 件数の 1 行 (「ID 8 のうち 6 にテスト・手順がそろっています (手動だけ 2)」) */
export function describeCoverageCounts(coverage: Coverage): string {
  const live = coverage.rows.filter((r) => !r.item.retired);
  const ok = live.filter((r) => r.kinds.length > 0 && r.missing.length === 0);
  const manualOnly = live.filter((r) => r.kinds.length > 0 && r.kinds.every((k) => k === "manual"));
  const files = coverage.files.length;
  return `ID ${live.length} のうち ${ok.length} の確かめ方がそろっています${manualOnly.length > 0 ? ` (手動だけ ${manualOnly.length})` : ""}。テスト・手順のファイル ${files}`;
}
