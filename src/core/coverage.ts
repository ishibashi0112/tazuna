/**
 * 変えた行がテストで動いたか (tazuna verify。v0.38.0。開発の流れの段階 3c)。純粋関数。
 *
 * テストのツールが書いたカバレッジのファイル (PC ごとの設定の手順の `coverage`) を読み、HEAD から足した・変えた行の
 * うち、どのテストも通らなかった行を挙げる。テストに無い余計な振る舞いの手がかり (人が確かめる印の uncovered)。
 * tazuna はカバレッジを測らない (道具を同梱しない・テストを走らせ直さない)。読むだけ。
 *
 * 読める形 (中身で見分ける):
 * - lcov (`SF:` / `DA:` / `end_of_record`): node --test の lcov の reporter・vitest・Jest・c8・nyc・coverage.py の `coverage lcov`
 * - Cobertura XML: coverage.py の `coverage xml`・coverlet (C# / VB の .NET)・AltCover・ReportGenerator・gcovr
 * - Clover XML: vitest・Jest の既定の reporter の 1 つ
 * - JaCoCo XML: Java・Kotlin (書式の説明から作った。実際の出力では未確認)
 * - Go の coverprofile (`mode:` で始まる): `go test -coverprofile=...`
 *
 * 行の数え方: 足した・変えた行 (字下げ・移動だけの行と空行は除く。コメントの検査と同じ) のうち、コメントだけの行と、
 * 文字も数字も無い行 (`}` `);` など) を除いたもの。カバレッジのファイルに載っている行だけを「実行される行」として数え、
 * 載っていない行 (宣言・`End If` など、ツールが実行の単位とみなさない行) は数えない。
 * ファイルがカバレッジのどこにも無いときは、同じ拡張子のファイルが載っていれば「どのテストも読み込んでいない」(すべて
 * 動かなかった行)、無ければ「測っていない」(この言語は測っていない) とする
 */
import { posix } from "node:path";
import { addedLineIndexes, lineComments, type CommentFile } from "./comment-check.ts";

export type CoverageFormat = "lcov" | "cobertura" | "clover" | "jacoco" | "go";

export const COVERAGE_FORMAT_LABELS: Readonly<Record<CoverageFormat, string>> = {
  lcov: "lcov",
  cobertura: "Cobertura",
  clover: "Clover",
  jacoco: "JaCoCo",
  go: "Go の coverprofile",
};

/** カバレッジのファイルの 1 つのソースファイル分 */
export interface CoverageEntry {
  /** ツールが書いたファイルの名前 (区切りは / にそろえる) */
  name: string;
  /** name を相対として探す場所 (Cobertura の sources) */
  bases: string[];
  /** name がパスの末尾だけ (JaCoCo のパッケージ + ファイル、Go のモジュールのパス) */
  suffixOnly: boolean;
  /** 行番号 (1 始まり) → 実行した回数 */
  lines: Map<number, number>;
}

export type ParsedCoverage = { ok: true; format: CoverageFormat; entries: CoverageEntry[] } | { ok: false; message: string };

// ---- 読む ----

const setMax = (lines: Map<number, number>, line: number, count: number): void => {
  if (!Number.isInteger(line) || line < 1 || !Number.isFinite(count) || count < 0) return;
  lines.set(line, Math.max(lines.get(line) ?? 0, count));
};

const slashes = (p: string): string => p.trim().replace(/\\/g, "/");

function parseLcov(text: string): CoverageEntry[] {
  const entries: CoverageEntry[] = [];
  let current: CoverageEntry | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      current = { name: slashes(line.slice(3)), bases: [], suffixOnly: false, lines: new Map() };
      entries.push(current);
    } else if (line.startsWith("DA:") && current !== null) {
      const [ln, count] = line.slice(3).split(",");
      setMax(current.lines, Number(ln), Number(count));
    } else if (line === "end_of_record") {
      current = null;
    }
  }
  return entries.filter((e) => e.name !== "");
}

interface XmlTag {
  name: string;
  attrs: Record<string, string>;
  /** </name> */
  closing: boolean;
  /** <name/> */
  selfClosing: boolean;
  /** 次のタグまでの文字 (実体参照を戻したもの。textOf に挙げた要素だけ。ほかは "") */
  text: string;
}

const NO_TEXT: ReadonlySet<string> = new Set();
const SOURCE_TEXT: ReadonlySet<string> = new Set(["source"]);

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (m, e: string) => {
    if (e.startsWith("#")) {
      const code = e.startsWith("#x") ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      // 範囲外の文字参照は壊れた入力として、そのまま残す (fromCodePoint は例外を投げる)
      return code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return Object.hasOwn(ENTITIES, e) ? (ENTITIES[e] ?? m) : m;
  });
}

/**
 * XML のタグを順に読む (木は作らない。カバレッジの XML は大きくなるため)。コメント・処理命令・DOCTYPE・CDATA は飛ばす。
 * 名前空間の接頭辞は外す
 */
function* xmlTags(text: string, textOf: ReadonlySet<string> = NO_TEXT): Generator<XmlTag> {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) return;
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt + 9);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (text.startsWith("<?", lt) || text.startsWith("<!", lt)) {
      const end = text.indexOf(">", lt + 2);
      i = end < 0 ? n : end + 1;
      continue;
    }
    // タグの終わり (引用符の中の > は飛ばす)
    let j = lt + 1;
    let quote: string | null = null;
    for (; j < n; j++) {
      const c = text[j];
      if (quote !== null) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === ">") {
        break;
      }
    }
    if (j >= n) return;
    const body = text.slice(lt + 1, j);
    i = j + 1;
    const closing = body.startsWith("/");
    const selfClosing = body.endsWith("/");
    const inner = body.slice(closing ? 1 : 0, selfClosing ? -1 : undefined).trim();
    const nameMatch = /^[^\s/>]+/.exec(inner);
    if (nameMatch === null) continue;
    const name = nameMatch[0].replace(/^.*:/, "");
    let textAfter = "";
    if (textOf.has(name)) {
      const next = text.indexOf("<", j + 1);
      textAfter = decodeEntities(text.slice(j + 1, next < 0 ? n : next));
    }
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const m of inner.slice(nameMatch[0].length).matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attrs[(m[1] ?? "").replace(/^.*:/, "")] = decodeEntities(m[2] ?? m[3] ?? "");
    }
    yield { name, attrs, closing, selfClosing, text: textAfter };
  }
}

function parseCobertura(text: string): CoverageEntry[] {
  const bases: string[] = [];
  const byName = new Map<string, CoverageEntry>();
  let current: CoverageEntry | null = null;
  for (const tag of xmlTags(text, SOURCE_TEXT)) {
    if (tag.name === "source" && !tag.closing && !tag.selfClosing) {
      const s = slashes(tag.text);
      if (s !== "") bases.push(s);
    } else if (tag.name === "class") {
      if (tag.closing) {
        current = null;
      } else {
        const name = slashes(tag.attrs["filename"] ?? "");
        if (name === "") continue;
        current = byName.get(name) ?? { name, bases, suffixOnly: false, lines: new Map() };
        byName.set(name, current);
        if (tag.selfClosing) current = null;
      }
    } else if (tag.name === "line" && !tag.closing && current !== null) {
      setMax(current.lines, Number(tag.attrs["number"]), Number(tag.attrs["hits"]));
    }
  }
  return [...byName.values()];
}

function parseClover(text: string): CoverageEntry[] {
  const entries: CoverageEntry[] = [];
  let current: CoverageEntry | null = null;
  for (const tag of xmlTags(text)) {
    if (tag.name === "file") {
      if (tag.closing) {
        current = null;
      } else {
        const name = slashes(tag.attrs["path"] ?? tag.attrs["name"] ?? "");
        if (name === "") continue;
        current = { name, bases: [], suffixOnly: false, lines: new Map() };
        entries.push(current);
        if (tag.selfClosing) current = null;
      }
    } else if (tag.name === "line" && !tag.closing && current !== null) {
      setMax(current.lines, Number(tag.attrs["num"]), Number(tag.attrs["count"]));
    }
  }
  return entries;
}

function parseJacoco(text: string): CoverageEntry[] {
  const entries: CoverageEntry[] = [];
  let pkg = "";
  let current: CoverageEntry | null = null;
  for (const tag of xmlTags(text)) {
    if (tag.name === "package") {
      pkg = tag.closing ? "" : slashes(tag.attrs["name"] ?? "");
    } else if (tag.name === "sourcefile") {
      if (tag.closing) {
        current = null;
      } else {
        const file = slashes(tag.attrs["name"] ?? "");
        if (file === "") continue;
        current = { name: pkg === "" ? file : `${pkg}/${file}`, bases: [], suffixOnly: true, lines: new Map() };
        entries.push(current);
        if (tag.selfClosing) current = null;
      }
    } else if (tag.name === "line" && !tag.closing && current !== null) {
      const missed = Number(tag.attrs["mi"] ?? 0);
      const covered = Number(tag.attrs["ci"] ?? 0);
      if (missed + covered > 0) setMax(current.lines, Number(tag.attrs["nr"]), covered);
    }
  }
  return entries;
}

/** Go の coverprofile (`<ファイル>:<開始行>.<列>,<終了行>.<列> <文の数> <回数>`)。行は、かかるブロックのどれかが動けば動いた */
function parseGo(text: string): CoverageEntry[] {
  const byName = new Map<string, CoverageEntry>();
  for (const raw of text.split(/\r?\n/)) {
    const m = /^(.+):(\d+)\.\d+,(\d+)\.\d+\s+\d+\s+(\d+)\s*$/.exec(raw.trim());
    if (m === null) continue;
    const name = slashes(m[1] ?? "");
    const start = Number(m[2]);
    const end = Number(m[3]);
    const count = Number(m[4]);
    if (end < start || end - start > 10_000) continue;
    const entry = byName.get(name) ?? { name, bases: [], suffixOnly: !name.startsWith("/") && !/^[A-Za-z]:\//.test(name), lines: new Map() };
    byName.set(name, entry);
    for (let l = start; l <= end; l++) setMax(entry.lines, l, count);
  }
  return [...byName.values()];
}

/** カバレッジのファイルを読む (形は中身で見分ける) */
export function parseCoverage(text: string): ParsedCoverage {
  const t = text.replace(/^﻿/, "");
  const head = t.trimStart();
  if (head.startsWith("<")) {
    // 根の要素で見分ける
    for (const tag of xmlTags(head)) {
      if (tag.closing) continue;
      if (tag.name === "coverage") {
        const isClover = tag.attrs["clover"] !== undefined || /<project[\s>]/.test(head.slice(0, 4000));
        const entries = isClover ? parseClover(head) : parseCobertura(head);
        return { ok: true, format: isClover ? "clover" : "cobertura", entries };
      }
      if (tag.name === "report") return { ok: true, format: "jacoco", entries: parseJacoco(head) };
      return { ok: false, message: `知らない形の XML です (根の要素 <${tag.name}>)` };
    }
    return { ok: false, message: "XML の要素がありません" };
  }
  if (/^mode:\s*(set|count|atomic)\s*$/m.test(head.split(/\r?\n/, 1)[0] ?? "")) return { ok: true, format: "go", entries: parseGo(head) };
  if (/^SF:/m.test(head)) return { ok: true, format: "lcov", entries: parseLcov(head) };
  return { ok: false, message: "lcov・Cobertura・Clover・JaCoCo・Go の coverprofile のどれでもありません" };
}

// ---- リポジトリのファイルに結びつける ----

export interface CoverageReport {
  entries: readonly CoverageEntry[];
  /** その手順を走らせた場所 (ルートからの相対。ルートなら "") */
  cwd: string;
}

export interface ResolveOptions {
  /** ルートの絶対パス (realpath も並べる。macOS の /var と /private/var など) */
  roots: readonly string[];
  platform: NodeJS.Platform;
}

const isAbsoluteAny = (p: string): boolean => p.startsWith("/") || /^[A-Za-z]:\//.test(p);
const caseless = (platform: NodeJS.Platform): boolean => platform === "win32" || platform === "darwin";

/** ルートからの相対 (ルートの外・上なら null) */
function toRootRelative(p: string, cwd: string, options: ResolveOptions): string | null {
  const s = slashes(p);
  if (isAbsoluteAny(s)) {
    const norm = posix.normalize(s);
    for (const root of options.roots) {
      const r = posix.normalize(slashes(root)).replace(/\/+$/, "");
      const [a, b] = caseless(options.platform) ? [norm.toLowerCase(), r.toLowerCase()] : [norm, r];
      if (a.startsWith(`${b}/`)) return norm.slice(r.length + 1);
    }
    return null;
  }
  const joined = posix.normalize(cwd === "" ? s : `${cwd}/${s}`);
  if (joined === ".." || joined.startsWith("../") || joined.startsWith("/")) return null;
  return joined.replace(/^\.\//, "");
}

/** エントリーの名前から考えられる、ルートからの相対のパス */
function candidates(entry: CoverageEntry, cwd: string, options: ResolveOptions): string[] {
  const list: string[] = [];
  const push = (p: string | null): void => {
    if (p !== null && p !== "" && !list.includes(p)) list.push(p);
  };
  if (isAbsoluteAny(entry.name)) {
    push(toRootRelative(entry.name, cwd, options));
    return list;
  }
  for (const base of entry.bases) {
    push(toRootRelative(base.endsWith("/") ? `${base}${entry.name}` : `${base}/${entry.name}`, cwd, options));
  }
  push(toRootRelative(entry.name, cwd, options));
  if (cwd !== "") push(toRootRelative(entry.name, "", options));
  return list;
}

const extOf = (path: string): string => {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};

export interface ResolvedCoverage {
  /** 変えたファイル (ルートからの相対) → 行番号 → 実行した回数 */
  files: Map<string, Map<number, number>>;
  /** カバレッジに載っていたファイルの拡張子 (この拡張子のファイルは、載っていなければ「どのテストも読み込んでいない」) */
  extensions: Set<string>;
}

/**
 * カバレッジを、見たいファイル (変えたコードのファイル) に結びつける。同じファイルが複数のカバレッジにあれば、
 * どれかで動いた行は動いたとみなす (載っている行を合わせる)。名前が末尾だけのもの (JaCoCo・Go) は、末尾が一致する
 * ファイルが 1 つだけのときに結びつける
 */
export function resolveCoverage(reports: readonly CoverageReport[], targets: readonly string[], options: ResolveOptions): ResolvedCoverage {
  const keyOf = (p: string): string => (caseless(options.platform) ? p.toLowerCase() : p);
  const targetByKey = new Map(targets.map((t) => [keyOf(t), t]));
  const files = new Map<string, Map<number, number>>();
  const extensions = new Set<string>();
  const merge = (target: string, lines: Map<number, number>): void => {
    const into = files.get(target) ?? new Map<number, number>();
    for (const [l, c] of lines) into.set(l, Math.max(into.get(l) ?? 0, c));
    files.set(target, into);
  };
  for (const report of reports) {
    for (const entry of report.entries) {
      const ext = extOf(entry.name);
      if (ext !== "") extensions.add(ext);
      let target: string | undefined;
      for (const c of candidates(entry, report.cwd, options)) {
        target = targetByKey.get(keyOf(c));
        if (target !== undefined) break;
      }
      if (target === undefined && entry.suffixOnly) {
        const name = keyOf(posix.normalize(entry.name).replace(/^\.\//, ""));
        const hits = targets.filter((t) => {
          const k = keyOf(t);
          return k === name || k.endsWith(`/${name}`) || name.endsWith(`/${k}`);
        });
        if (hits.length === 1) target = hits[0];
      }
      if (target !== undefined) merge(target, entry.lines);
    }
  }
  return { files, extensions };
}

// ---- 変えた行と突き合わせる ----

export type CoverageState =
  /** カバレッジに載っている */
  | "measured"
  /** 同じ拡張子のファイルは載っているが、このファイルは無い (どのテストも読み込んでいないか、測る対象から外している) */
  | "not-loaded"
  /** この拡張子のファイルが 1 つも載っていない (この言語は測っていない) */
  | "unmeasured";

export interface UncoveredLine {
  /** 1 始まり (変更後の行番号) */
  line: number;
  text: string;
}

export interface ChangedCoverage {
  path: string;
  state: CoverageState;
  /** 足した・変えた行のうち、コメントでも記号だけでもない行 */
  changed: number;
  /** そのうちテストで実行される行 (not-loaded は changed と同じ、unmeasured は 0) */
  executable: number;
  /** そのうちテストで動いた行 */
  covered: number;
  /** 動かなかった行 (先頭 UNCOVERED_LINES_MAX 行。記録に残す行は伏せる) */
  uncovered: UncoveredLine[];
  /** uncovered に載せきれなかった行の数 */
  more: number;
}

/** 1 つのファイルで記録に残す動かなかった行の上限 */
export const UNCOVERED_LINES_MAX = 50;
const LINE_TEXT_MAX = 200;

/** 数える行 (コメントだけの行と、文字も数字も無い行を除く) */
function meaningfulAdded(file: CommentFile): number[] {
  if (file.after === null) return [];
  const comments = lineComments(file.path, file.after);
  return addedLineIndexes(file.before, file.after).filter((i) => {
    if (comments[i]?.whole === true) return false;
    return /[\p{L}\p{N}]/u.test(file.after?.[i] ?? "");
  });
}

/**
 * 変えたコードのファイルごとに、足した・変えた行がテストで動いたか。
 * @param files 変えたファイルの変更前 (HEAD) と変更後 (テスト・文書のファイルは呼ぶ側で除く)
 * @param maskLine 記録・表示に残す行の伏せ方
 */
export function changedLineCoverage(
  files: readonly CommentFile[],
  resolved: ResolvedCoverage,
  maskLine: (text: string) => string,
): ChangedCoverage[] {
  const result: ChangedCoverage[] = [];
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (file.after === null) continue;
    const added = meaningfulAdded(file);
    if (added.length === 0) continue;
    const lines = resolved.files.get(file.path);
    const state: CoverageState = lines !== undefined ? "measured" : resolved.extensions.has(extOf(file.path)) ? "not-loaded" : "unmeasured";
    const uncoveredAll: UncoveredLine[] = [];
    let executable = 0;
    let covered = 0;
    for (const i of added) {
      const text = file.after[i] ?? "";
      if (state === "unmeasured") continue;
      if (state === "measured") {
        const count = lines?.get(i + 1);
        if (count === undefined) continue;
        executable++;
        if (count > 0) {
          covered++;
          continue;
        }
      } else {
        executable++;
      }
      uncoveredAll.push({ line: i + 1, text });
    }
    const uncovered = uncoveredAll.slice(0, UNCOVERED_LINES_MAX).map((l) => {
      const t = maskLine(l.text).trim();
      return { line: l.line, text: t.length > LINE_TEXT_MAX ? `${t.slice(0, LINE_TEXT_MAX)}…` : t };
    });
    result.push({ path: file.path, state, changed: added.length, executable, covered, uncovered, more: uncoveredAll.length - uncovered.length });
  }
  return result;
}

/** 読んだカバレッジのファイル */
export interface CoverageSource {
  /** 手順の名前 */
  step: string;
  /** ルートからの相対 */
  path: string;
  /** 読めなければ null */
  format: CoverageFormat | null;
  /** 載っていたソースファイルの数 */
  entries: number;
}

/** 検証の記録に残すもの (v0.38.0。PC ごとの設定の手順に coverage があるときだけ) */
export interface CoverageRecord {
  sources: CoverageSource[];
  /** 読めなかったカバレッジのファイルなど */
  notes: string[];
  /** 変えたコードのファイル (数える行が 1 つ以上あるもの) */
  files: ChangedCoverage[];
}

export interface CoverageTotals {
  executable: number;
  covered: number;
  /** 動かなかった行の数 (載せきれなかった分を含む) */
  uncovered: number;
  /** 測っていない (この言語を測っていない) ファイルの数 */
  unmeasured: number;
  /** どのテストも読み込んでいないファイルの数 */
  notLoaded: number;
}

export function coverageTotals(record: CoverageRecord): CoverageTotals {
  let executable = 0;
  let covered = 0;
  for (const f of record.files) {
    executable += f.executable;
    covered += f.covered;
  }
  return {
    executable,
    covered,
    uncovered: executable - covered,
    unmeasured: record.files.filter((f) => f.state === "unmeasured").length,
    notLoaded: record.files.filter((f) => f.state === "not-loaded").length,
  };
}

/** 1 行の要約 (「変えた行のうちテストで動いた行 38 / 40 (動かなかった 2 行)」) */
export function describeCoverage(record: CoverageRecord): string {
  const t = coverageTotals(record);
  if (record.files.length === 0) return "変えたコードの行はありません";
  const parts: string[] = [];
  if (t.uncovered > 0) parts.push(`動かなかった ${t.uncovered} 行`);
  if (t.notLoaded > 0) parts.push(`うち ${t.notLoaded} ファイルはどのテストも読み込んでいません`);
  if (t.unmeasured > 0) parts.push(`測っていない言語のファイル ${t.unmeasured}`);
  const head = t.executable === 0 ? "変えた行のうちテストで実行される行はありません" : `変えた行のうちテストで動いた行 ${t.covered} / ${t.executable}`;
  return `${head}${parts.length > 0 ? ` (${parts.join("、")})` : ""}`;
}
