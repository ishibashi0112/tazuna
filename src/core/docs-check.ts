/**
 * 文書の検査 (tazuna docs check) の純粋ロジック。
 *
 * docs/ の文書 (仕様書・引継ぎ書・プロジェクトの決まり・設計書) が、決めた中身を保ち、コードとテストにつながって
 * いるかを機械で確かめる。見るもの:
 * - 必須の章: ひな型 (内蔵か docs/templates/<種類>.md) の `## ` の章があり、空でないか (「該当なし」は空でない)。
 *   仕様書・引継ぎ書・決まりだけ (設計書は議論の途中のメモなので見ない)
 * - ひな型の残り: ひな型の記入指示 (HTML コメント)・記入例 (<画面名…>)・YYYY/MM/DD
 * - 大きさ: 本文用テキストに貼れる大きさ (約 12 万文字) の 4 分の 1 を超える文書 (済んだ設計書は見ない)
 * - 仕様書の ID: 業務ルール・場面 (R-n / S-n) ごとに、確かめるテストか「テスト」の章の確認の項目があるか
 *   (自動テストを使っているときだけ: 「テスト」の章のテストの列に書いてあるか、ID を指すテストのファイルがあるとき。verify.md と手動確認だけでは求めない)。
 *   テストが指す ID・「テスト」の章の ID が業務ルール・場面の表にあるか
 * - 対象ファイル (仕様書の §13): 書いたファイルがあるか
 * - コードのコメントが指す ID (業務ルールの ID のコメント「' R-3」。0.42.0 以前の「' R-3: …」も): 廃止の ID・どこにも無い ID
 *
 * 0.35〜0.42 の記録の段の検査 (設計書の ID が仕様書へ移ったか) は、開発の流れと一緒に 0.43.0 で外した
 * (仕様書はコードから書くため、設計書と仕様書を突き合わせない)。どれも知らせるだけ (warning)。
 * ファイル I/O はしない (読むのは commands/docs-check-run.ts)
 */
import type { CommentIdRef } from "./comment-check.ts";
import { isRetiredRow, isSeparatorRow, isTableLine, readIdCell, splitTableRow } from "./id-table.ts";
import type { IdReference } from "./id-refs.ts";

export type CheckedDocKind = "design" | "spec" | "handoff" | "rules";

export interface CheckedDoc {
  kind: CheckedDocKind;
  /** ルート相対 (`/` 区切り) */
  path: string;
  content: string;
  /** 済んだ設計書 (status=done。パックに入れないので大きさは見ない。ID は今もあるものとして読む) */
  closed?: boolean;
}

export interface DocsCheckInput {
  docs: readonly CheckedDoc[];
  /** 種類ごとのひな型 (無い種類は章とひな型の残りを見ない。設計書は見ない) */
  templates: Partial<Record<Exclude<CheckedDocKind, "design">, string>>;
  /** テストのファイル・verify.md が指す ID */
  refs: readonly IdReference[];
  /** 対象ファイルに書いたパスがあるか (ルート相対) */
  exists: (path: string) => boolean;
  /** 文書 1 つの大きさの目安 (文字数) */
  sizeLimit?: number;
  /** コードのコメントが指す業務ルール・場面の ID (ID のコメント「' R-3」か「' R-3: …」。テストのファイルは refs で見る) */
  comments?: readonly CommentIdRef[];
}

export type DocsIssueCode =
  | "missing-chapter"
  | "legacy-layout"
  | "empty-chapter"
  | "template-comment"
  | "placeholder"
  | "too-large"
  | "spec-untested"
  | "spec-test-unknown"
  | "unknown-ref"
  | "missing-target"
  | "comment-retired"
  | "comment-unknown"
  /** 仕様書の後にコードが変わった (spec-sync.ts。v0.45.0) */
  | "stale"
  /** 具体的な値の突き合わせ (spec-crosscheck.ts。v0.45.0) */
  | "message-missing"
  | "message-unknown"
  | "name-unknown"
  | "control-missing"
  | "value-unknown";

export interface DocsIssue {
  /** 今はどれも warning (知らせるだけ)。直すもの (error) は終了コード 1 にする */
  severity: "error" | "warning";
  code: DocsIssueCode;
  /** 直す文書 (無いときは設計書) */
  path: string;
  /** 1 から (分からなければ null) */
  line: number | null;
  message: string;
}

/** 本文用テキストに貼れる大きさ (約 12 万文字。設計書 §15.1 の実測) の 4 分の 1 */
export const DOC_SIZE_LIMIT = 30_000;

// ---- 文書の行 ----

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

interface DocLine {
  /** 元の行 */
  raw: string;
  /** HTML コメントを除いた行 */
  text: string;
  /** コードブロックの中 */
  code: boolean;
}

/** 行ごとに、コメントを除いた中身とコードブロックの中かを求める */
function scanLines(content: string): DocLine[] {
  const lines = content.replace(/^﻿/, "").split(/\r?\n/);
  const result: DocLine[] = [];
  let inComment = false;
  let fence: string | null = null;
  for (const raw of lines) {
    if (fence !== null) {
      if (raw.trim().startsWith(fence)) fence = null;
      result.push({ raw, text: raw, code: true });
      continue;
    }
    if (!inComment) {
      const m = /^\s*(```+|~~~+)/.exec(raw);
      if (m !== null) {
        fence = (m[1] as string).slice(0, 3);
        result.push({ raw, text: raw, code: true });
        continue;
      }
    }
    let text = "";
    let rest = raw;
    while (rest !== "") {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end === -1) rest = "";
        else {
          rest = rest.slice(end + 3);
          inComment = false;
        }
      } else {
        const start = rest.indexOf("<!--");
        if (start === -1) {
          text += rest;
          rest = "";
        } else {
          text += rest.slice(0, start);
          rest = rest.slice(start + 4);
          inComment = true;
        }
      }
    }
    result.push({ raw, text, code: false });
  }
  return result;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;

interface Chapter {
  title: string;
  /** 見出しの行 (0 から) */
  index: number;
  /** 本文の行 (見出しの次から、次の同じか上の見出しの前まで) */
  end: number;
}

/** `## ` の章 (コードブロック・コメントの中の見出しは数えない) */
function chapters(lines: readonly DocLine[]): Chapter[] {
  const found: Array<{ title: string; index: number }> = [];
  lines.forEach((line, index) => {
    if (line.code) return;
    const m = HEADING.exec(line.text);
    if (m !== null && (m[1] as string).length <= 2) found.push({ title: (m[2] as string).trim(), index });
  });
  return found
    .map((c, k) => ({ ...c, end: found[k + 1]?.index ?? lines.length }))
    .filter((c) => HEADING.exec(lines[c.index]?.text ?? "")?.[1] === "##");
}

/** 章の名前をそろえる (番号・括弧の中・空白・記号を外す) */
export function normalizeTitle(title: string): string {
  return title
    .normalize("NFKC")
    .replace(/^§?\s*[0-9]+(?:[-.][0-9]+)*\s*[.、]?\s*/, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[\s*_`]/g, "")
    .toLowerCase();
}

const titlesMatch = (a: string, b: string): boolean => a !== "" && b !== "" && (a === b || a.includes(b) || b.includes(a));

/** ひな型の記入例 (山かっこの中に日本語がある) */
const PLACEHOLDER = /<[^<>\n]*[^\x00-\x7f][^<>\n]*>/g;
const DATE_PLACEHOLDER = "YYYY/MM/DD";

/** ひな型が書く行の形をそろえたもの (そのままの行は中身とみなさない) */
interface TemplateShape {
  placeholders: ReadonlySet<string>;
  lines: ReadonlySet<string>;
}

/**
 * 中身の無い行 (空行・区切り・表の見出し・ID だけの行・「-」だけの箇条・「項目:」だけの箇条・記入例だけの行・
 * ひな型と同じ行 (「| B-1 | | 完了 / 着手中 / 未 |」や図の見本))
 */
function isEmptyLine(lines: readonly DocLine[], index: number, shape: TemplateShape): boolean {
  const line = lines[index] as DocLine;
  if (shape.lines.has(collapse(line.code ? line.raw : line.text))) return true;
  if (line.code) return false;
  const placeholders = shape.placeholders;
  let text = line.text.trim();
  if (text === "" || /^-{3,}$/.test(text) || HEADING.test(text)) return true;
  for (const p of placeholders) text = text.split(p).join("");
  text = text.split(DATE_PLACEHOLDER).join("").trim();
  if (isTableLine(line.text)) {
    if (isSeparatorRow(line.text) || isSeparatorRow(lines[index + 1]?.text ?? "")) return true;
    const cells = splitTableRow(text).map((c) => c.trim());
    const rest = readIdCell(cells[0] ?? "") !== null || /^[A-Z]-\d+$/.test(cells[0] ?? "") ? cells.slice(1) : cells;
    return rest.every((c) => c === "" || c === "-");
  }
  // 「- 何をするための画面・機能か:」「1.」「-」
  return /^(?:[-*+]|\d+\.)?\s*(?:[^:：]*[:：])?\s*$/.test(text);
}

/** 章の中身があるか (「該当なし」はあるとみなす) */
function chapterHasContent(lines: readonly DocLine[], chapter: Chapter, shape: TemplateShape): boolean {
  for (let i = chapter.index + 1; i < chapter.end; i++) {
    if ((lines[i] as DocLine).text.includes("該当なし")) return true;
    if (!isEmptyLine(lines, i, shape)) return true;
  }
  return false;
}

/** ひな型の行 (見出し・空行を除く。コードブロックは元の行、ほかはコメントを除いた行) */
function templateLines(template: string): Set<string> {
  const found = new Set<string>();
  for (const line of scanLines(template)) {
    const text = collapse(line.code ? line.raw : line.text);
    if (text !== "" && !HEADING.test(text)) found.add(text);
  }
  return found;
}

/** ひな型の HTML コメント (そろえた文) */
function templateComments(template: string): string[] {
  return [...template.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => collapse(m[1] as string)).filter((c) => c !== "" && !c.startsWith("slnmix design:"));
}

/** ひな型の本文 (コメントの外) の記入例 */
function templatePlaceholders(template: string): Set<string> {
  const found = new Set<string>();
  for (const line of scanLines(template)) {
    if (line.code) continue;
    for (const m of line.text.matchAll(PLACEHOLDER)) found.add(m[0]);
  }
  return found;
}

const lineList = (lines: readonly number[]): string => `${lines.slice(0, 3).join("・")} 行目${lines.length > 3 ? ` ほか ${lines.length - 3} か所` : ""}`;

const DOC_LABELS: Readonly<Record<CheckedDocKind, string>> = {
  design: "設計書",
  spec: "仕様書",
  handoff: "引継ぎ書",
  rules: "プロジェクトの決まり",
};

/**
 * 0.42.0 までの仕様書のひな型 (v8 まで) にだけある章。0.43.0 のひな型 v9 で章立てを変えた
 * (画面構成・操作と処理の流れ・業務ルールと例・DB の読み書き・メッセージ一覧・判断の記録)
 */
const LEGACY_SPEC_CHAPTERS = ["画面と操作", "機能一覧", "処理フロー", "業務ルール・制約", "エラー時・0件時の振る舞い", "設計からの意図的な逸脱"].map(
  normalizeTitle,
);

/**
 * 前の版 (0.42.0 まで) のひな型の章立ての仕様書か。前のひな型にだけある章が 2 つ以上あるもの。
 * 中身はそのまま使え、次に AI が仕様書を書き直す回に今の章立てへ移す (0.44.0)
 */
export function isLegacySpecLayout(content: string): boolean {
  const titles = new Set(chapters(scanLines(content)).map((c) => normalizeTitle(c.title)));
  return LEGACY_SPEC_CHAPTERS.filter((t) => titles.has(t)).length >= 2;
}

/**
 * 前の版の章立てで、使っているひな型の章が足りない仕様書か。前の版の章立てのひな型をプロジェクトで使っている
 * (docs/templates/) ときは、ひな型どおりの仕様書を古いとはみなさない (0.45.0)
 */
export function needsNewSpecLayout(content: string, template: string): boolean {
  if (!isLegacySpecLayout(content)) return false;
  const titles = (text: string): string[] => chapters(scanLines(text)).map((c) => normalizeTitle(c.title));
  const own = titles(content);
  return titles(template).some((key) => !own.some((title) => titlesMatch(title, key)));
}

/** 前の版のひな型の章立ての仕様書の知らせ (章が足りない・空の指摘の代わりに 1 つだけ) */
export const LEGACY_SPEC_MESSAGE =
  "前の版 (0.42.0 まで) のひな型の章立てです。中身はこのまま使え、次に動作確認が取れた回に AI が今の章立て (ひな型の 13 章) で書き直します (すぐ直すなら tazuna pack --sync)";

/** 必須の章・ひな型の残り */
function structureIssues(doc: CheckedDoc, template: string): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const lines = scanLines(doc.content);
  const placeholders = templatePlaceholders(template);
  const shape: TemplateShape = { placeholders, lines: templateLines(template) };
  const warn = (code: DocsIssueCode, line: number | null, message: string): void => {
    issues.push({ severity: "warning", code, path: doc.path, line, message });
  };
  const own = chapters(lines);
  // 前の版のひな型で書いた仕様書は、今のひな型の章が足りないのが当たり前なので、章の指摘を 1 つにまとめる
  // (ひな型の上書きが前の章立てなら、足りない章が無いのでここに来ない)
  if (doc.kind === "spec" && needsNewSpecLayout(doc.content, template)) {
    warn("legacy-layout", null, LEGACY_SPEC_MESSAGE);
    return issues;
  }
  const ownTitles = own.map((c) => ({ chapter: c, key: normalizeTitle(c.title) }));
  for (const t of chapters(scanLines(template))) {
    const key = normalizeTitle(t.title);
    const match = ownTitles.find((c) => titlesMatch(c.key, key));
    if (match === undefined) {
      warn("missing-chapter", null, `ひな型の章「${t.title}」がありません (該当しなければ章を残して「該当なし」と書きます)`);
    } else if (!chapterHasContent(lines, match.chapter, shape)) {
      warn("empty-chapter", match.chapter.index + 1, `章「${match.chapter.title}」が空です (該当しなければ「該当なし」と書きます)`);
    }
  }
  // 記入指示 (ひな型と同じ HTML コメント)
  const comments = templateComments(template);
  const leftComments: number[] = [];
  const text = doc.content.replace(/^﻿/, "");
  for (const m of text.matchAll(/<!--([\s\S]*?)-->/g)) {
    const body = collapse(m[1] as string);
    if (body === "" || body.startsWith("slnmix design:")) continue;
    const head = body.slice(0, 24);
    if (comments.some((c) => c === body || (head.length >= 12 && c.startsWith(head)))) {
      leftComments.push(text.slice(0, m.index).split("\n").length);
    }
  }
  if (leftComments.length > 0) {
    warn("template-comment", leftComments[0] ?? null, `ひな型の記入指示 (HTML コメント) が残っています (${lineList(leftComments)})。完成した文書からは消します`);
  }
  // 記入例・日付の記入例 (コメントとコードブロックの外)
  const leftPlaceholders: number[] = [];
  const examples = new Set<string>();
  lines.forEach((line, i) => {
    if (line.code) return;
    const hits = [...placeholders].filter((p) => line.text.includes(p));
    if (line.text.includes(DATE_PLACEHOLDER)) hits.push(DATE_PLACEHOLDER);
    if (hits.length === 0) return;
    leftPlaceholders.push(i + 1);
    for (const h of hits) examples.add(h);
  });
  if (leftPlaceholders.length > 0) {
    warn(
      "placeholder",
      leftPlaceholders[0] ?? null,
      `ひな型の記入例が残っています: ${[...examples].slice(0, 3).join(" ")} (${lineList(leftPlaceholders)})`,
    );
  }
  return issues;
}

// ---- 仕様書の ID ----

interface SpecRow {
  id: string;
  line: number;
  retired: boolean;
  /** ID の列より後の列 */
  cells: string[];
}

export interface SpecIds {
  path: string;
  /** 業務ルール・場面の表の ID (「テスト」の章の外) */
  items: SpecRow[];
  /** 例の表の「R-1 例2」 */
  examples: SpecRow[];
  /** 「テスト」の章の ID の行 (中身があるか。example は「R-1 例2」の行) */
  tests: Array<SpecRow & { filled: boolean; example: boolean }>;
  /** 「テスト」の章がある (自動テストのあるプロジェクトの仕様書) */
  hasTestChapter: boolean;
  /** 対象ファイルの章の行 (ファイルの列) */
  targets: Array<{ path: string; line: number }>;
}

/** 「テスト」の章の行のテストの列に自動テストが書いてあるか (空・「-」・「該当なし」・「なし」は無い) */
const hasAutomatedTest = (cell: string | undefined): boolean => {
  const text = (cell ?? "").replace(/[`*]/g, "").trim();
  return text !== "" && text !== "-" && !/^(?:該当なし|なし)/.test(text);
};

/** 対象ファイルの列のパスをそろえる (`…` を外し、先頭の ./ と区切りの \ をそろえる) */
const normalizeTarget = (cell: string): string =>
  cell
    .replace(/`/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .trim();

/** 仕様書の表の 1 行 (見出しの行と区切りを除く) */
export interface SpecTableRow {
  /** そろえた章の名前 (normalizeTitle) */
  chapter: string;
  /** 表の見出しの列 */
  header: string[];
  cells: string[];
  /** 1 から */
  line: number;
}

/** 仕様書の表を行ごとに読む (コードブロックと HTML コメントの中は除く) */
export function readSpecTables(content: string): SpecTableRow[] {
  const lines = scanLines(content);
  const rows: SpecTableRow[] = [];
  let chapter = "";
  let header: string[] | null = null;
  lines.forEach((line, i) => {
    if (line.code || !isTableLine(line.text)) {
      header = null;
      const h = line.code ? null : HEADING.exec(line.text);
      if (h !== null && (h[1] as string).length <= 2) chapter = normalizeTitle(h[2] as string);
      return;
    }
    if (isSeparatorRow(line.text)) return;
    if (isSeparatorRow(lines[i + 1]?.text ?? "")) {
      header = splitTableRow(line.text);
      return;
    }
    if (header !== null) rows.push({ chapter, header, cells: splitTableRow(line.text), line: i + 1 });
  });
  return rows;
}

/** 仕様書の本文の行 (コードブロックと HTML コメントを除く。章ごと) */
export function readSpecProse(content: string): Array<{ chapter: string; text: string; line: number }> {
  let chapter = "";
  return scanLines(content).flatMap((line, i) => {
    if (line.code) return [];
    const h = HEADING.exec(line.text);
    if (h !== null && (h[1] as string).length <= 2) chapter = normalizeTitle(h[2] as string);
    return line.text.trim() === "" ? [] : [{ chapter, text: line.text, line: i + 1 }];
  });
}

/** 仕様書の表から ID・例・テストの行・対象ファイルを読む (章の名前で役割を見分ける) */
export function readSpecIds(path: string, content: string): SpecIds {
  const lines = scanLines(content);
  const result: SpecIds = { path, items: [], examples: [], tests: [], targets: [], hasTestChapter: false };
  let chapter = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as DocLine;
    if (line.code) continue;
    const h = HEADING.exec(line.text);
    if (h !== null) {
      if ((h[1] as string).length <= 2) {
        chapter = normalizeTitle(h[2] as string);
        if (chapter.includes("テスト")) result.hasTestChapter = true;
      }
      continue;
    }
    if (!isTableLine(line.text) || isSeparatorRow(line.text) || isSeparatorRow(lines[i + 1]?.text ?? "")) continue;
    const cells = splitTableRow(line.text);
    const first = cells[0] ?? "";
    if (chapter.includes("対象ファイル")) {
      const target = normalizeTarget(first);
      if (target !== "" && target !== "-" && !target.includes("<")) result.targets.push({ path: target, line: i + 1 });
      continue;
    }
    const id = readIdCell(first);
    if (id === null) continue;
    const rest = cells.slice(1);
    const row: SpecRow = { id: id.id, line: i + 1, retired: isRetiredRow(rest), cells: rest };
    // 「テスト」の章の行は、例の番号の行でもテストの行 (例の表には数えない)
    if (chapter.includes("テスト")) {
      result.tests.push({ ...row, filled: rest.some((c) => c !== "" && c !== "-"), example: id.kind === "example" });
    } else if (id.kind === "example") {
      result.examples.push(row);
    } else {
      result.items.push(row);
    }
  }
  return result;
}

export interface DocsCheckResult {
  issues: DocsIssue[];
  specs: SpecIds[];
}

/** 文書を検査する。純粋関数 */
export function checkDocs(input: DocsCheckInput): DocsCheckResult {
  const issues: DocsIssue[] = [];
  const limit = input.sizeLimit ?? DOC_SIZE_LIMIT;
  const warn = (code: DocsIssueCode, path: string, line: number | null, message: string): void => {
    issues.push({ severity: "warning", code, path, line, message });
  };

  for (const doc of input.docs) {
    if (doc.closed !== true && doc.content.length > limit) {
      warn(
        "too-large",
        doc.path,
        null,
        `${doc.content.length.toLocaleString("en-US")} 文字あります (目安 ${limit.toLocaleString("en-US")} 文字。AI チャットの本文に貼れる大きさの 4 分の 1)。終わった話は消し (git に残ります)、仕様書は画面・機能ごとに分けてください`,
      );
    }
    if (doc.kind === "design") continue;
    const template = input.templates[doc.kind];
    if (template === undefined) continue;
    issues.push(...structureIssues(doc, template));
  }

  // 仕様書の ID とテスト
  const specs = input.docs.filter((d) => d.kind === "spec").map((d) => readSpecIds(d.path, d.content));
  const designs = input.docs.filter((d) => d.kind === "design").map((d) => readSpecIds(d.path, d.content));
  const specItems = new Map<string, { path: string; row: SpecRow }>();
  const specExamples = new Map<string, { path: string; row: SpecRow }>();
  for (const spec of specs) {
    for (const row of spec.items) if (!specItems.has(row.id)) specItems.set(row.id, { path: spec.path, row });
    for (const row of spec.examples) if (!specExamples.has(row.id)) specExamples.set(row.id, { path: spec.path, row });
  }
  const designIds = new Set(designs.flatMap((d) => d.items.map((i) => i.id)));
  const designExampleIds = new Set(designs.flatMap((d) => d.examples.map((e) => e.id)));
  const referenced = new Set(input.refs.map((r) => r.id));
  const testReferenced = new Set(input.refs.filter((r) => r.kind === "test").map((r) => r.id));
  for (const spec of specs) {
    const testRows = new Map(spec.tests.map((t) => [t.id, t]));
    // 自動テストを使っていない仕様書では、ID ごとのテストを求めない。DB の確認 (verify.md) と手動確認だけの行は
    // 変更ごとに書くもので、前からある業務ルール・場面にまで求めると知らせが ID の数だけ並ぶ (VB.NET の AI 役で 16 件)
    const usesTests = spec.tests.some((t) => hasAutomatedTest(t.cells[0])) || spec.items.some((row) => testReferenced.has(row.id));
    for (const row of usesTests ? spec.items : []) {
      if (row.retired) continue;
      const testRow = testRows.get(row.id);
      if (referenced.has(row.id) || testRow?.filled === true) continue;
      warn(
        "spec-untested",
        spec.path,
        row.line,
        `${row.id} を確かめるテスト・確認の項目がありません (「テスト」の章に ${row.id} の行を書くか、テストの名前の先頭に ${row.id} を付けます)`,
      );
    }
    for (const t of spec.tests) {
      if (t.example ? specExamples.has(t.id) || designExampleIds.has(t.id) : specItems.has(t.id) || designIds.has(t.id)) continue;
      warn("spec-test-unknown", spec.path, t.line, `「テスト」の章の ${t.id} は、${t.example ? "例の表" : "業務ルール・場面の表"}にありません`);
    }
  }
  const unknownRefs = new Map<string, IdReference>();
  for (const ref of input.refs) {
    if (specItems.has(ref.id) || designIds.has(ref.id)) continue;
    const key = `${ref.path}\u0000${ref.id}`;
    if (!unknownRefs.has(key)) unknownRefs.set(key, ref);
  }
  for (const ref of unknownRefs.values()) {
    warn("unknown-ref", ref.path, ref.line, `${ref.label} が指す ${ref.id} は、設計書にも仕様書にもありません`);
  }

  // コードのコメントが指す ID: 廃止の ID (どこかで廃止なら廃止) と、どこにも無い ID (ID だけのコメントか「R-3: 」で始まるコメントだけ。
  // 文の中の「S-1」は別の意味のことがあるため)
  const retiredIn = new Map<string, string>();
  for (const doc of [...specs, ...designs]) for (const row of doc.items) if (row.retired && !retiredIn.has(row.id)) retiredIn.set(row.id, doc.path);
  // ID を使っていないリポジトリ (設計書にも仕様書にも ID が無い) では見ない (別の決まりの「R-1」かもしれないため)
  const usesIds = designIds.size > 0 || specItems.size > 0;
  for (const ref of usesIds ? (input.comments ?? []) : []) {
    const retired = retiredIn.get(ref.id);
    if (retired !== undefined) {
      warn(
        "comment-retired",
        ref.path,
        ref.line,
        `コメントが指す ${ref.id} は廃止です (${retired})。理由が今も当てはまるなら今の業務ルール・場面の ID に、当てはまらないならコメントとコードを直します`,
      );
    } else if (ref.leading && !specItems.has(ref.id) && !designIds.has(ref.id)) {
      warn(
        "comment-unknown",
        ref.path,
        ref.line,
        `コメントが指す ${ref.id} は、設計書にも仕様書にもありません (番号の書き違いか、まだ書いていない業務ルール・場面)`,
      );
    }
  }

  // 対象ファイル
  for (const spec of specs) {
    for (const target of spec.targets) {
      if (/[*?{}[\]]/.test(target.path) || input.exists(target.path)) continue;
      warn("missing-target", spec.path, target.line, `対象ファイルの ${target.path} がありません (名前を変えた・消したなら、この表も直します)`);
    }
  }

  return { issues, specs };
}

/** 端末の表示 (文書ごとにまとめる)。純粋関数 */
export function describeDocsIssues(issues: readonly DocsIssue[]): string[] {
  const byPath = new Map<string, DocsIssue[]>();
  for (const issue of issues) byPath.set(issue.path, [...(byPath.get(issue.path) ?? []), issue]);
  const lines: string[] = [];
  for (const [path, list] of byPath) {
    lines.push(path);
    for (const issue of [...list].sort((a, b) => (a.severity === b.severity ? (a.line ?? 0) - (b.line ?? 0) : a.severity === "error" ? -1 : 1))) {
      lines.push(`  ${issue.severity === "error" ? "✗" : "!"} ${issue.line === null ? "" : `${issue.line} 行目: `}${issue.message}`);
    }
  }
  return lines;
}

/** 件数の 1 行 */
export function describeDocsCounts(issues: readonly DocsIssue[]): string {
  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.length - errors;
  if (issues.length === 0) return "指摘はありません";
  return [errors > 0 ? `直すもの ${errors} 件` : "", warnings > 0 ? `確かめるもの ${warnings} 件` : ""].filter((s) => s !== "").join("、");
}

export { DOC_LABELS as CHECKED_DOC_LABELS };
