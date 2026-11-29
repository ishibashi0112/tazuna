/**
 * 文書の検査 (tazuna docs check。v0.35.0、開発の流れの段階 3a) の純粋ロジック。
 *
 * docs/ の文書 (設計書・仕様書・引継ぎ書・プロジェクトの決まり) が、決めた中身を保ち、コードとテストにつながって
 * いるかを機械で確かめる。見るもの:
 * - 必須の章: ひな型 (内蔵か docs/templates/<種類>.md) の `## ` の章があり、空でないか (「該当なし」は空でない)
 * - ひな型の残り: ひな型の記入指示 (HTML コメント)・記入例 (<画面名…>)・YYYY/MM/DD
 * - 大きさ: 本文用テキストに貼れる大きさ (約 12 万文字) の 4 分の 1 を超える文書
 * - 仕様書の ID: 業務ルール・場面 (R-n / S-n) ごとに、確かめるテストか「テスト」の章の確認の項目があるか。
 *   テストが指す ID・「テスト」の章の ID が業務ルール・場面の表にあるか
 * - 記録の段・完了の設計書: 業務ルール・場面・例が同じ ID のまま仕様書にあるか (無ければ error。完了を承認しない)。
 *   例の値と期待する結果が設計書のままか (人が承認した値なので、変わっていれば知らせる)。仕様書の「テスト」の章に
 *   ID ごとの行があるか (テストの名前の ID で機械はつながるが、人が読む表に無ければ知らせる)
 * - 対象ファイル (仕様書の §13): 書いたファイルがあるか。この設計書の実装で変えたコードのファイルが、どれかの仕様書の
 *   対象ファイルにあるか。それを載せた仕様書を、この設計書の作業で更新したか (CHANGES の概要の「docs: 変更なし」で外す)
 *
 * 設計書の必須の章とひな型の残りは、記録の段・完了の設計書だけを見る (設計の途中の設計書は書きかけでよい)。
 * error は記録の段から完了に進めるのを止めるもの (厳しさが標準のとき)、warning は知らせるだけ。
 * ファイル I/O はしない (読むのは commands/docs.ts)
 */
import type { CommentIdRef } from "./comment-check.ts";
import type { FlowStage } from "./flow-gate.ts";
import { isOriginField, isSeparatorRow, isTableLine, readIdCell, splitTableRow, type Premise } from "./flow.ts";
import type { IdReference } from "./flow-tests.ts";

export type CheckedDocKind = "design" | "spec" | "handoff" | "rules";

export interface CheckedDoc {
  kind: CheckedDocKind;
  /** ルート相対 (`/` 区切り) */
  path: string;
  content: string;
}

export interface CheckedDesign {
  path: string;
  stage: FlowStage;
  premise: Premise;
}

/** 設計書の作業 (この設計書の段で当てた changes.md。履歴から) */
export interface DesignWork {
  /** 書いたコードのファイル (テスト・文書・確認用の SQL を除く) */
  codeFiles: string[];
  /** 書いた文書 */
  docsWritten: string[];
  /** CHANGES の概要に「docs: 変更なし (理由)」の行があった */
  noDocsChange: boolean;
}

export interface DocsCheckInput {
  docs: readonly CheckedDoc[];
  /** 種類ごとのひな型 (無い種類は章とひな型の残りを見ない) */
  templates: Partial<Record<CheckedDocKind, string>>;
  /** 業務ルール・場面の ID のある設計書 */
  designs: readonly CheckedDesign[];
  /** テストのファイル・verify.md が指す ID */
  refs: readonly IdReference[];
  /** 対象ファイルに書いたパスがあるか (ルート相対) */
  exists: (path: string) => boolean;
  /** 設計書ごとの作業 (キーは設計書のパス) */
  work?: Readonly<Record<string, DesignWork>>;
  /** 決まり (RULES.md) のパス。無ければ null (記録の段・完了の設計書があれば知らせる) */
  rulesPath?: string | null;
  /** 文書 1 つの大きさの目安 (文字数) */
  sizeLimit?: number;
  /** コードのコメントが指す業務ルール・場面の ID (理由のコメント「' R-3: …」。テストのファイルは refs で見る) */
  comments?: readonly CommentIdRef[];
}

export type DocsIssueCode =
  | "missing-chapter"
  | "empty-chapter"
  | "template-comment"
  | "placeholder"
  | "too-large"
  | "spec-untested"
  | "spec-test-unknown"
  | "unknown-ref"
  | "record-missing-id"
  | "record-missing-example"
  | "record-example-changed"
  | "record-test-row"
  | "record-retired"
  | "missing-target"
  | "target-unlisted"
  | "spec-not-updated"
  | "no-rules"
  | "comment-retired"
  | "comment-unknown";

export interface DocsIssue {
  severity: "error" | "warning";
  code: DocsIssueCode;
  /** 直す文書 (無いときは設計書) */
  path: string;
  /** 1 から (分からなければ null) */
  line: number | null;
  message: string;
  /** 記録の段・完了の設計書に関わるもの (ID のつながり・対象ファイル) */
  design: string | null;
}

/** 厳しさが厳格で止める指摘か (大きすぎる文書は、AI の直し方が決まらないので知らせるだけ) */
export const blocksStrict = (issue: DocsIssue): boolean => issue.code !== "too-large";

/** 本文用テキストに貼れる大きさ (約 12 万文字。設計書 §15.1 の実測) の 4 分の 1 */
export const DOC_SIZE_LIMIT = 30_000;

/** 「docs: 変更なし (理由)」(CHANGES の概要の行。対象ファイルを変えても仕様書を直さない理由) */
export const NO_DOCS_CHANGE = /^\s*[-*]?\s*docs\s*[:：]\s*変更なし/im;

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

/** 必須の章・ひな型の残り */
function structureIssues(doc: CheckedDoc, template: string): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const lines = scanLines(doc.content);
  const placeholders = templatePlaceholders(template);
  const shape: TemplateShape = { placeholders, lines: templateLines(template) };
  const warn = (code: DocsIssueCode, line: number | null, message: string): void => {
    issues.push({ severity: "warning", code, path: doc.path, line, message, design: null });
  };
  const own = chapters(lines);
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
  /** 対象ファイルの章の行 (ファイルの列) */
  targets: Array<{ path: string; line: number }>;
}

/** 対象ファイルの列のパスをそろえる (`…` を外し、先頭の ./ と区切りの \ をそろえる) */
const normalizeTarget = (cell: string): string =>
  cell
    .replace(/`/g, "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .trim();

/** 仕様書の表から ID・例・テストの行・対象ファイルを読む (章の名前で役割を見分ける) */
export function readSpecIds(path: string, content: string): SpecIds {
  const lines = scanLines(content);
  const result: SpecIds = { path, items: [], examples: [], tests: [], targets: [] };
  let chapter = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as DocLine;
    if (line.code) continue;
    const h = HEADING.exec(line.text);
    if (h !== null) {
      if ((h[1] as string).length <= 2) chapter = normalizeTitle(h[2] as string);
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
    const row: SpecRow = { id: id.id, line: i + 1, retired: rest.some((c) => c.startsWith("廃止")), cells: rest };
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

const shortText = (premise: Premise, id: string): string => {
  const item = premise.items.find((i) => i.id === id);
  const value = item?.fields.find((f) => f.value !== "" && !f.name.includes("確かめ方") && !isOriginField(f.name))?.value ?? "";
  return value.length > 30 ? `${value.slice(0, 30)}…` : value;
};

/** 表の列をそろえて比べる (空白・太字・全角半角・文末の「。」の違いは同じとみなす。後ろの空の列は無視する) */
function sameCells(a: readonly string[], b: readonly string[]): boolean {
  const norm = (cells: readonly string[]): string[] => {
    const list = cells.map((c) => c.normalize("NFKC").replace(/\*\*/g, "").replace(/\s+/g, "").replace(/。$/, ""));
    while (list.length > 0 && list[list.length - 1] === "") list.pop();
    return list;
  };
  const x = norm(a);
  const y = norm(b);
  return x.length === y.length && x.every((v, k) => v === y[k]);
}

export interface DocsCheckResult {
  issues: DocsIssue[];
  specs: SpecIds[];
}

/** 文書を検査する。純粋関数 */
export function checkDocs(input: DocsCheckInput): DocsCheckResult {
  const issues: DocsIssue[] = [];
  const limit = input.sizeLimit ?? DOC_SIZE_LIMIT;
  const finishing = new Set(input.designs.filter((d) => d.stage === "record" || d.stage === "done").map((d) => d.path));

  for (const doc of input.docs) {
    if (doc.content.length > limit) {
      issues.push({
        severity: "warning",
        code: "too-large",
        path: doc.path,
        line: null,
        message: `${doc.content.length.toLocaleString("en-US")} 文字あります (目安 ${limit.toLocaleString("en-US")} 文字。AI チャットの本文に貼れる大きさの 4 分の 1)。終わった話は消し (git に残ります)、仕様書は画面・機能ごとに分けてください`,
        design: null,
      });
    }
    const template = input.templates[doc.kind];
    if (template === undefined) continue;
    if (doc.kind === "design" && !finishing.has(doc.path)) continue;
    issues.push(...structureIssues(doc, template));
  }

  // 仕様書の ID とテスト
  const specs = input.docs.filter((d) => d.kind === "spec").map((d) => readSpecIds(d.path, d.content));
  const specItems = new Map<string, { path: string; row: SpecRow }>();
  const specExamples = new Map<string, { path: string; row: SpecRow }>();
  for (const spec of specs) {
    for (const row of spec.items) if (!specItems.has(row.id)) specItems.set(row.id, { path: spec.path, row });
    for (const row of spec.examples) if (!specExamples.has(row.id)) specExamples.set(row.id, { path: spec.path, row });
  }
  const designIds = new Set(input.designs.flatMap((d) => d.premise.items.map((i) => i.id)));
  const designExampleIds = new Set(input.designs.flatMap((d) => d.premise.examples.map((e) => e.id)));
  const referenced = new Set(input.refs.map((r) => r.id));
  for (const spec of specs) {
    const testRows = new Map(spec.tests.map((t) => [t.id, t]));
    for (const row of spec.items) {
      if (row.retired) continue;
      const testRow = testRows.get(row.id);
      if (referenced.has(row.id) || testRow?.filled === true) continue;
      issues.push({
        severity: "warning",
        code: "spec-untested",
        path: spec.path,
        line: row.line,
        message: `${row.id} を確かめるテスト・確認の項目がありません (「テスト」の章に ${row.id} の行を書くか、テストの名前の先頭に ${row.id} を付けます)`,
        design: null,
      });
    }
    for (const t of spec.tests) {
      if (t.example ? specExamples.has(t.id) || designExampleIds.has(t.id) : specItems.has(t.id) || designIds.has(t.id)) continue;
      issues.push({
        severity: "warning",
        code: "spec-test-unknown",
        path: spec.path,
        line: t.line,
        message: `「テスト」の章の ${t.id} は、${t.example ? "例の表" : "業務ルール・場面の表"}にありません`,
        design: null,
      });
    }
  }
  const unknownRefs = new Map<string, IdReference>();
  for (const ref of input.refs) {
    if (specItems.has(ref.id) || designIds.has(ref.id)) continue;
    const key = `${ref.path}\u0000${ref.id}`;
    if (!unknownRefs.has(key)) unknownRefs.set(key, ref);
  }
  for (const ref of unknownRefs.values()) {
    issues.push({
      severity: "warning",
      code: "unknown-ref",
      path: ref.path,
      line: ref.line,
      message: `${ref.label} が指す ${ref.id} は、設計書にも仕様書にもありません`,
      design: null,
    });
  }

  // コードのコメントが指す ID: 廃止の ID (どこかで廃止なら廃止) と、どこにも無い ID (「R-3: 」で始まる理由のコメントだけ。
  // 文の中の「S-1」は別の意味のことがあるため)
  const retiredIn = new Map<string, string>();
  const ownerOf = new Map<string, string>();
  for (const design of input.designs) {
    for (const item of design.premise.items) {
      if (!ownerOf.has(item.id)) ownerOf.set(item.id, design.path);
      if (item.retired && !retiredIn.has(item.id)) retiredIn.set(item.id, design.path);
    }
  }
  for (const spec of specs) for (const row of spec.items) if (row.retired && !retiredIn.has(row.id)) retiredIn.set(row.id, spec.path);
  // ID を使っていないリポジトリ (設計書にも仕様書にも ID が無い) では見ない (別の決まりの「R-1」かもしれないため)
  const usesIds = designIds.size > 0 || specItems.size > 0;
  for (const ref of usesIds ? (input.comments ?? []) : []) {
    const retired = retiredIn.get(ref.id);
    if (retired !== undefined) {
      issues.push({
        severity: "warning",
        code: "comment-retired",
        path: ref.path,
        line: ref.line,
        message: `コメントが指す ${ref.id} は廃止です (${retired})。理由が今も当てはまるなら今の業務ルール・場面の ID に、当てはまらないならコメントとコードを直します`,
        design: ownerOf.get(ref.id) ?? null,
      });
    } else if (ref.leading && !specItems.has(ref.id) && !designIds.has(ref.id)) {
      issues.push({
        severity: "warning",
        code: "comment-unknown",
        path: ref.path,
        line: ref.line,
        message: `コメントが指す ${ref.id} は、設計書にも仕様書にもありません (番号の書き違いか、まだ書いていない業務ルール・場面)`,
        design: null,
      });
    }
  }

  // 記録の段・完了の設計書: 前提が同じ ID のまま仕様書にあるか
  const testRowIds = new Set(specs.flatMap((spec) => spec.tests.filter((t) => t.filled && !t.example).map((t) => t.id)));
  for (const design of input.designs) {
    if (!finishing.has(design.path)) continue;
    for (const item of design.premise.items) {
      const inSpec = specItems.get(item.id);
      if (item.retired) {
        if (inSpec !== undefined && !inSpec.row.retired) {
          issues.push({
            severity: "warning",
            code: "record-retired",
            path: inSpec.path,
            line: inSpec.row.line,
            message: `${item.id} は設計書 ${design.path} で廃止ですが、仕様書では廃止になっていません`,
            design: design.path,
          });
        }
        continue;
      }
      if (inSpec !== undefined && !testRowIds.has(item.id)) {
        issues.push({
          severity: "warning",
          code: "record-test-row",
          path: inSpec.path,
          line: inSpec.row.line,
          message: `仕様書の「テスト」の章に ${item.id} の行がありません (確かめているテストと、DB の確認・手動確認の項目を書きます)`,
          design: design.path,
        });
      }
      if (inSpec === undefined) {
        issues.push({
          severity: "error",
          code: "record-missing-id",
          path: design.path,
          line: item.line,
          message: `${item.id}${shortText(design.premise, item.id) === "" ? "" : ` (${shortText(design.premise, item.id)})`} が仕様書にありません。同じ ID のまま仕様書の${item.kind === "rule" ? "業務ルール" : "操作の場面"}の表に移してください`,
          design: design.path,
        });
      }
    }
    for (const example of design.premise.examples) {
      if (example.retired) continue;
      const inSpec = specExamples.get(example.id);
      if (inSpec !== undefined) {
        const expected = example.fields.map((f) => f.value);
        if (!sameCells(expected, inSpec.row.cells)) {
          issues.push({
            severity: "warning",
            code: "record-example-changed",
            path: inSpec.path,
            line: inSpec.row.line,
            message: `${example.id} の値・期待する結果が設計書 (${design.path} の ${example.line} 行目) と違います。例は人が承認した値なので、設計書のまま移します (変えるなら設計書の前提を直して承認し直します)`,
            design: design.path,
          });
        }
        continue;
      }
      issues.push({
        severity: "error",
        code: "record-missing-example",
        path: design.path,
        line: example.line,
        message: `${example.id} が仕様書にありません。同じ番号のまま仕様書の例の表に移してください`,
        design: design.path,
      });
    }
  }

  // 対象ファイル
  const listed = new Map<string, string[]>();
  for (const spec of specs) {
    for (const target of spec.targets) {
      const key = target.path.toLowerCase();
      listed.set(key, [...(listed.get(key) ?? []), spec.path]);
      if (/[*?{}[\]]/.test(target.path) || input.exists(target.path)) continue;
      issues.push({
        severity: "warning",
        code: "missing-target",
        path: spec.path,
        line: target.line,
        message: `対象ファイルの ${target.path} がありません (名前を変えた・消したなら、この表も直します)`,
        design: null,
      });
    }
  }
  for (const design of input.designs) {
    if (!finishing.has(design.path)) continue;
    const work = input.work?.[design.path];
    if (work === undefined) continue;
    const written = new Set(work.docsWritten.map((p) => p.toLowerCase()));
    const stale = new Map<string, string[]>();
    for (const file of work.codeFiles) {
      const specsListing = listed.get(file.toLowerCase());
      if (specsListing === undefined) {
        issues.push({
          severity: "warning",
          code: "target-unlisted",
          path: design.path,
          line: null,
          message: `${file} をこの設計書の実装で変えましたが、どの仕様書の対象ファイルにもありません`,
          design: design.path,
        });
        continue;
      }
      for (const spec of specsListing) if (!written.has(spec.toLowerCase())) stale.set(spec, [...(stale.get(spec) ?? []), file]);
    }
    if (work.noDocsChange) continue;
    for (const [spec, files] of stale) {
      issues.push({
        severity: "warning",
        code: "spec-not-updated",
        path: spec,
        line: null,
        message: `対象ファイル (${files.slice(0, 3).join(", ")}${files.length > 3 ? ` ほか ${files.length - 3} 件` : ""}) をこの設計書の実装で変えましたが、仕様書は更新していません`,
        design: design.path,
      });
    }
  }

  if (finishing.size > 0 && input.rulesPath === null) {
    issues.push({
      severity: "warning",
      code: "no-rules",
      path: [...finishing][0] as string,
      line: null,
      message: "プロジェクトの決まり (RULES.md) がありません。記録の段の回答で、技術の前提・命名・テストの置き場所などを書いてもらいます",
      design: null,
    });
  }

  return { issues, specs };
}

/** 設計書に関わる指摘 (その設計書の ID のつながり、その設計書の ID のある仕様書、引継ぎ書と決まり) */
export function issuesForDesign(result: DocsCheckResult, design: CheckedDesign, docs: readonly CheckedDoc[]): DocsIssue[] {
  const ids = new Set(design.premise.items.map((i) => i.id));
  const specs = new Set(result.specs.filter((s) => s.items.some((r) => ids.has(r.id))).map((s) => s.path));
  const shared = new Set(docs.filter((d) => d.kind === "handoff" || d.kind === "rules").map((d) => d.path));
  return result.issues.filter((i) => i.design === design.path || i.path === design.path || specs.has(i.path) || shared.has(i.path));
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
