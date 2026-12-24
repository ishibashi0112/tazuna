/**
 * 仕様書とコードのずれの検出 (v0.45.0) の純粋ロジック。
 *
 * 仕様書は今のコードの説明なので、仕様書を書いた後に対象ファイル (仕様書の「対象ファイル」の章) のコードが
 * 変われば、仕様書は古いかもしれない。仕様書を書いたときのファイルごとの指紋を仕様書と同じフォルダの記録
 * (.tazuna-spec.json) に残し、今の指紋と比べて「仕様書の後に変わったファイル」を求める。AI も通信も使わない。
 *
 * - 指紋はコメント・空行・行の前後の空白・改行コード・文字コードの違いを無視する (コメントの整理では変わらない)。
 *   Designer.vb / .cs は、部品の位置・大きさ・並び順だけの違いも無視する
 * - 分かるのは「変わったこと」だけで、仕様書の中身が正しいかは分からない (それは差分を読む人と AI が見る。
 *   具体的な値の突き合わせは spec-crosscheck.ts)
 * - 記録はリポジトリに入れて共有する。手で直した・壊れた記録は読まない (非信頼入力)
 *
 * ファイル I/O はしない (読み書きは commands/spec-sync.ts)
 */
import { createHash } from "node:crypto";
import { commentLanguageOf, isDesignerPath, lineComments, sqlCommentRegions } from "./comment-check.ts";
import { commentRegions } from "./source-lexer.ts";

/** 記録のファイル名 (仕様書のフォルダの直下。`.` で始まるので仕様書としては読まれない) */
export const SPEC_LOCK_NAME = ".tazuna-spec.json";

/** 記録の形の番号。指紋の求め方を変えたときも上げる (前の番号の記録は読まない = 記録なしとして git の履歴から求める) */
const SPEC_LOCK_FORMAT = 1;

const SPEC_LOCK_NOTE =
  "仕様書を書いたときの、対象ファイルのコードの指紋 (コメント・字下げ・空行を除いたもの)。tazuna が書きます。手で直さず、git に入れて共有してください";

// ---- 指紋 ----

/** Designer の、部品の位置・大きさ・並びだけを決める行 (振る舞いも画面の項目も変わらない) */
const DESIGNER_LAYOUT_LINE =
  /^(?:(?:Me|this)\.)?(?:[\w$]+\.)?(?:Location|Size|ClientSize|TabIndex|Margin|Padding|AutoScaleDimensions|AutoScaleMode|MinimumSize|MaximumSize)\s*=|\b(?:SuspendLayout|ResumeLayout|PerformLayout|BeginInit|EndInit)\s*\(/;

/** コメントを除いた行 (コメントを読めない種類のファイルは元の行) */
function withoutComments(path: string, text: string): string[] {
  const split = (t: string): string[] => t.split(/\r\n|\n|\r/);
  const language = commentLanguageOf(path);
  if (language === undefined) return split(text);
  if (language === "vb") {
    const lines = split(text);
    const comments = lineComments(path, lines);
    return lines.map((line, i) => {
      const comment = comments[i];
      return comment === null || comment === undefined ? line : line.slice(0, comment.start);
    });
  }
  const source = split(text).join("\n");
  const regions = language === "sql" ? sqlCommentRegions(source) : commentRegions(source, language);
  let result = "";
  let at = 0;
  for (const [start, end] of regions) {
    if (end <= at) continue;
    result += source.slice(at, Math.max(at, start));
    // 途中のコメントは空白に、複数行のコメントは改行に置き換える (前後の語・行がつながらないように)
    if (source.slice(start, end).includes("\n")) result += "\n";
    else if (/\S$/.test(result) && /^\S/.test(source.slice(end, end + 1))) result += " ";
    at = end;
  }
  return split(result + source.slice(at));
}

/** 字下げに意味のある言語 (行の前の空白も指紋に入れる) */
const INDENT_MATTERS = /\.(?:py|pyw|ya?ml)$/i;

/** コードの指紋 (16 桁の 16 進)。コメント・空白だけの違いでは変わらない */
export function codeFingerprint(path: string, text: string): string {
  const indent = INDENT_MATTERS.test(path);
  let lines = withoutComments(path, text.replace(/^\uFEFF/, ""))
    .map((line) => (indent ? line.trimEnd() : line.trim()))
    .filter((line) => line.trim() !== "");
  if (isDesignerPath(path)) lines = lines.filter((line) => !DESIGNER_LAYOUT_LINE.test(line)).sort();
  return createHash("sha256").update(lines.join("\n"), "utf8").digest("hex").slice(0, 16);
}

// ---- 記録 ----

/** 仕様書のファイル名 → 対象ファイル (ルート相対) → 指紋 */
export type SpecLock = Map<string, Map<string, string>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const FINGERPRINT = /^[0-9a-f]{16}$/;

/** パス・ファイル名をそろえる (macOS の分解された濁点と `\` 区切り) */
export const pathKey = (path: string): string => path.replace(/\\/g, "/").replace(/^\.\//, "").normalize("NFC");

/** 記録を読む。形が違う・壊れている (マージの印が残っているなど) なら null */
export function parseSpecLock(text: string): SpecLock | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw["format"] !== SPEC_LOCK_FORMAT || !isRecord(raw["specs"])) return null;
  const lock: SpecLock = new Map();
  for (const [spec, files] of Object.entries(raw["specs"])) {
    if (!isRecord(files)) return null;
    const entry = new Map<string, string>();
    for (const [path, hash] of Object.entries(files)) {
      if (typeof hash !== "string" || !FINGERPRINT.test(hash)) return null;
      entry.set(pathKey(path), hash);
    }
    lock.set(pathKey(spec), entry);
  }
  return lock;
}

const sorted = <T>(map: ReadonlyMap<string, T>): Array<[string, T]> => [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** 記録の中身 (1 ファイル 1 行・名前順。別のブランチの変更とぶつかりにくくする) */
export function renderSpecLock(lock: SpecLock): string {
  const specs = Object.fromEntries(sorted(lock).map(([spec, files]) => [spec, Object.fromEntries(sorted(files))]));
  return `${JSON.stringify({ format: SPEC_LOCK_FORMAT, note: SPEC_LOCK_NOTE, specs }, null, 2)}\n`;
}

// ---- 適用のときの記録の更新 ----

/** 今回の changes.md で中身の変わるファイル (消す・作るは null) */
export interface CodeChange {
  path: string;
  before: string | null;
  after: string | null;
}

export interface SpecLockUpdate {
  /** 今の記録 */
  lock: SpecLock;
  /** 今回の changes.md が書いた (または「変わる所がない」と確かめた) 仕様書と、その対象ファイル */
  written: ReadonlyArray<{ spec: string; targets: readonly string[] }>;
  /** 消した仕様書 */
  deleted: readonly string[];
  /** 適用した後のファイルの指紋 (読めない・無いものは null) */
  fingerprintAfter: (path: string) => string | null;
  /** AI が見たコードの指紋 (パックに入れた後の変更を重ねたもの)。分からなければ undefined */
  seen: (path: string) => string | undefined;
  /** 「docs: 変更なし (理由)」が書いてある (振る舞いを変えていないという AI の申告) */
  behaviorUnchanged: boolean;
  changes: readonly CodeChange[];
  /** 記録の無い仕様書の、git の履歴から求めた指紋 (求められなければ undefined) */
  baseline: (spec: string) => ReadonlyMap<string, string> | undefined;
  /** 今ある仕様書の名前 */
  specs: readonly string[];
  /** changes.md の CHANGES の概要 (照らしたと書かれたファイルを探す) */
  header: string;
  /** パックを作ったときに既にずれていたファイルの、そのときの記録の指紋 (無ければ undefined) */
  staleAtPack: (spec: string, path: string) => string | undefined;
}

export interface SpecLockResult {
  lock: SpecLock;
  /** パックの前からずれていて、照らしたと書かれていないので、ずれのまま残したファイル (書かれた順。重複なし) */
  kept: string[];
}

/** CHANGES の概要にファイルの名前が書かれているか (「影響ファイル」の一覧は、書き換えたファイルを挙げるだけなので見ない) */
export function mentionsFile(header: string, path: string): boolean {
  const lines = header.normalize("NFC").split(/\r?\n/);
  const end = lines.findIndex((line) => /^\s*[*#]*\s*影響ファイル/.test(line));
  const text = lines.slice(0, end === -1 ? lines.length : end).join("\n").toLowerCase();
  const name = (pathKey(path).split("/").pop() ?? "").toLowerCase();
  for (let at = text.indexOf(name); name !== "" && at !== -1; at = text.indexOf(name, at + 1)) {
    // MyOrder.vb の中の Order.vb や、Order.vbproj の中の Order.vb は数えない
    if (!/[a-z0-9_.-]/.test(text[at - 1] ?? "") && !/[a-z0-9_]/.test(text[at + name.length] ?? "")) return true;
  }
  return false;
}

/**
 * 適用の後の記録。純粋関数。
 * パックの前からずれていたファイルは、仕様書を書いた changes.md の概要に名前があるときだけ、そろったとみなす
 * (仕様書の一部だけを直した回に、触れていないずれの知らせまで消えないように。AI 役の確かめで Haiku が起こした)
 */
export function updateSpecLock(input: SpecLockUpdate): SpecLockResult {
  const kept = new Set<string>();
  const next: SpecLock = new Map([...input.lock].map(([spec, files]) => [spec, new Map(files)]));
  for (const spec of input.deleted) next.delete(pathKey(spec));
  const written = new Set<string>();
  for (const { spec, targets } of input.written) {
    const key = pathKey(spec);
    written.add(key);
    const files = new Map<string, string>();
    for (const target of targets) {
      const path = pathKey(target);
      const now = input.fingerprintAfter(path);
      if (now === null) continue;
      const base = input.staleAtPack(key, path);
      if (base !== undefined && (input.lock.get(key) ?? input.baseline(spec))?.get(path) === base && base !== now && !mentionsFile(input.header, path)) {
        files.set(path, base);
        kept.add(path);
        continue;
      }
      // パックの後に手で直したファイルは、AI が見た中身の方を記録する (仕様書はそちらから書いたので、ずれとして残す)
      files.set(path, input.seen(path) ?? now);
    }
    if (files.size === 0) next.delete(key);
    else next.set(key, files);
  }
  if (!input.behaviorUnchanged) return { lock: next, kept: [...kept] };
  // 振る舞いを変えない変更: 変更の前に仕様書とそろっていたファイルだけ、変更の後の指紋に進める
  for (const name of input.specs) {
    const key = pathKey(name);
    if (written.has(key)) continue;
    const base = next.get(key) ?? input.baseline(name);
    if (base === undefined) continue;
    const files = new Map(base);
    let moved = false;
    for (const change of input.changes) {
      const path = [...files.keys()].find((p) => p.toLowerCase() === pathKey(change.path).toLowerCase());
      if (path === undefined || change.before === null || codeFingerprint(path, change.before) !== files.get(path)) continue;
      if (change.after === null) files.delete(path);
      else files.set(path, codeFingerprint(path, change.after));
      moved = true;
    }
    if (moved) next.set(key, files);
  }
  return { lock: next, kept: [...kept] };
}

/** CHANGES の概要に「docs: 変更なし (理由)」の行があるか */
export function declaresDocsUnchanged(header: string): boolean {
  return header.split(/\r?\n/).some((line) => /^\s*(?:[-*]\s*)?[*`]*docs\s*:\s*変更なし/i.test(line.normalize("NFKC")));
}

// ---- ずれ ----

export interface StaleFile {
  path: string;
  /** changed = 仕様書の後に中身が変わった、missing = 仕様書の後に無くなった */
  kind: "changed" | "missing";
}

/** 仕様書の後にコードが変わった仕様書 */
export interface StaleSpec {
  /** 仕様書のパス (ルート相対) */
  path: string;
  files: StaleFile[];
}

/** 記録した指紋と今の指紋を比べる。純粋関数 */
export function staleFiles(base: ReadonlyMap<string, string>, now: (path: string) => string | null): StaleFile[] {
  const files: StaleFile[] = [];
  for (const [path, hash] of sorted(base)) {
    const current = now(path);
    if (current === null) files.push({ path, kind: "missing" });
    else if (current !== hash) files.push({ path, kind: "changed" });
  }
  return files;
}

/** 「FrmOrder.vb、OrderRepository.vb (無くなった) ほか 2 件」 */
export function describeStaleFiles(files: readonly StaleFile[], max = 3): string {
  const shown = files.slice(0, max).map((f) => `${f.path}${f.kind === "missing" ? " (無くなった)" : ""}`);
  return `${shown.join("、")}${files.length > max ? ` ほか ${files.length - max} 件` : ""}`;
}
