/**
 * 人が確かめる印 (tazuna verify。v0.30.0)。純粋関数。
 *
 * 検証が通った後、変更のうち人が見るべき行だけを抜き出す。テストを弱める変更・DB への書き込み・PC の外へ出る /
 * 消す操作・チームが決めた重要箇所 (tazuna.config.json の review)・テストも確認の手順も変わっていないコードの変更。
 * 見つけ方は行の文字だけで決める (中身を推測しない)。見落とす側より付け過ぎる側に寄せる (見るのは数行で済む)。
 * 字下げを変えただけ・場所を移しただけの行 (消した行と同じ文字の行を足した) は数えない
 */
import { createHash } from "node:crypto";
import { globMatches, normalizeGlobPath } from "../pack/globMatcher.ts";
import type { ChangedCoverage } from "./coverage.ts";
import { diffLines } from "./diff.ts";

export type ReviewKind = "tests" | "db" | "ops" | "review" | "untested" | "uncovered";

/** 表示の順 */
export const REVIEW_KINDS: readonly ReviewKind[] = ["tests", "db", "ops", "review", "untested", "uncovered"];

export const REVIEW_LABELS: Readonly<Record<ReviewKind, string>> = {
  tests: "テストを弱める変更",
  db: "DB への書き込み",
  ops: "PC の外へ出る・消す操作",
  review: "重要箇所 (review の設定)",
  untested: "テスト・確認の手順の無い変更",
  uncovered: "テストで動かなかった変えた行",
};

/** 1 つの印に載せる行の上限 */
export const REVIEW_LINES_MAX = 20;
/** 1 行の文字数の上限 (表示と記録) */
const LINE_TEXT_MAX = 200;

export interface ReviewLine {
  /** 1 始まり。added は変更後、removed は変更前の行番号。ファイル単位の印は 0 */
  line: number;
  side: "added" | "removed";
  text: string;
}

export interface ReviewFlag {
  kind: ReviewKind;
  /** ルートからの相対 (untested はコードのファイルを「、」で並べたもの) */
  path: string;
  /** 何に当たったか (例: 「UPDATE」「Assert を消した・書き換えた」) */
  reason: string;
  lines: ReviewLine[];
  /** lines に載せきれなかった行の数 */
  more: number;
  /** 印の付いた中身の指紋 (同じ中身なら前の承認を使う。表示用の伏せ字の前の文字から作る) */
  sha256: string;
}

export interface ReviewInput {
  path: string;
  /** 変更前 (HEAD) の中身の行。新しく作ったなら null */
  before: readonly string[] | null;
  /** 変更後の中身の行。消したなら null */
  after: readonly string[] | null;
}

export interface ReviewRules {
  /** 変えたら必ず人が見るファイル (グロブ。ルートからの相対) */
  paths: string[];
  /** 含む行を変えたら人が見る語 (大文字小文字を区別しない) */
  words: string[];
}

export const NO_REVIEW_RULES: ReviewRules = { paths: [], words: [] };

/** tazuna.config.json の review を読む (無ければ規則なし。形が違えば message) */
export function parseReviewRules(raw: unknown): { rules: ReviewRules; message: string | null } {
  if (raw === undefined) return { rules: NO_REVIEW_RULES, message: null };
  const fail = (message: string): { rules: ReviewRules; message: string } => ({ rules: NO_REVIEW_RULES, message });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("review はオブジェクトで書いてください");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (k !== "paths" && k !== "words") return fail(`review に知らない項目 "${k}" があります`);
  const list = (key: "paths" | "words"): string[] | null => {
    const v = r[key];
    if (v === undefined) return [];
    if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) return null;
    return (v as string[]).map((s) => s.trim()).filter((s) => s !== "");
  };
  const paths = list("paths");
  const words = list("words");
  if (paths === null) return fail("review.paths は文字列の配列で書いてください");
  if (words === null) return fail("review.words は文字列の配列で書いてください");
  return { rules: { paths: paths.map(normalizeGlobPath), words }, message: null };
}

// ---- ファイルの種類 ----

const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e", "checks", "testing"]);
const TEST_NAME = [
  /\.(test|spec|e2e|cy)\.[a-z0-9]+$/i,
  /(^|[._-])tests?\.(vb|cs|fs|java|kt|go|py|rb|php|ts|js)$/i,
  /Tests?\d*\.(vb|cs|fs|java|kt)$/,
  /^test_.+\.py$/i,
  /_test\.(go|py|rb)$/i,
  /\.verify\.md$/i,
];

/** テストのファイル (テストのフォルダの中か、テストの名前の付け方。文書は verify.md だけ) */
export function isTestPath(path: string): boolean {
  const segments = path.split(/[\\/]/);
  const name = segments[segments.length - 1] ?? "";
  if (isDocPath(path) && !/\.verify\.md$/i.test(name)) return false;
  if (segments.slice(0, -1).some((s) => TEST_DIRS.has(s.toLowerCase()) || /\.tests?$/i.test(s))) return true;
  return TEST_NAME.some((re) => re.test(name));
}

const DOC_EXTENSIONS = new Set([".md", ".markdown", ".txt", ".rst", ".adoc"]);
const CODE_EXTENSIONS = new Set([
  ".vb", ".cs", ".fs", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".py", ".java", ".kt", ".go",
  ".rb", ".php", ".rs", ".swift", ".c", ".cc", ".cpp", ".h", ".hpp", ".sql", ".ps1", ".sh",
]);

const extOf = (path: string): string => {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};
const isDocPath = (path: string): boolean => DOC_EXTENSIONS.has(extOf(path));
/** コードのファイル (テストのファイルを除く) */
export const isCodeFile = (path: string): boolean => CODE_EXTENSIONS.has(extOf(path)) && !isTestPath(path);

// ---- 見つけ方 ----

interface Rule {
  re: RegExp;
  /** 当たったものの呼び名 (無ければ当たった文字) */
  label?: string;
}

/** テストの確認 (期待値) の行 */
const ASSERTION: Rule[] = [
  { re: /\bAssert\s*\.\s*\w+/, label: "Assert" },
  { re: /\bexpect\s*\(/, label: "expect" },
  { re: /\bassert(?:_\w+)?\b|\bself\.assert\w*/, label: "assert" },
  { re: /\.\s*Should\s*\(/, label: "Should" },
  { re: /\bt\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)\s*\(/, label: "t.Error" },
  { re: /\bexpectDbChanges\s*\(/, label: "expectDbChanges" },
];
/** テストケースの宣言 */
const TEST_DECLARATION: Rule[] = [
  { re: /<\s*(?:TestMethod|Fact|Theory|Test|TestCase)\b[^>]*>/i, label: "テストの宣言" },
  { re: /\[\s*(?:TestMethod|Fact|Theory|Test|TestCase)\b[^\]]*\]/, label: "テストの宣言" },
  { re: /@(?:Test|ParameterizedTest)\b/, label: "テストの宣言" },
  { re: /^\s*(?:it|test|describe)\s*(?:\.\s*\w+\s*)?\(/, label: "テストの宣言" },
  { re: /^\s*(?:async\s+)?def\s+test_\w*/, label: "テストの宣言" },
  { re: /^\s*func\s+Test\w*\s*\(/, label: "テストの宣言" },
];
/** テストを飛ばす・絞る指定 */
const SKIP: Rule[] = [
  { re: /\b(?:it|test|describe|context|suite)\s*\.\s*(?:skip|only|todo|fixme)\b/, label: "skip / only" },
  { re: /\b(?:xit|xdescribe|xtest|fit|fdescribe)\s*\(/, label: "skip / only" },
  { re: /[<[]\s*Ignore\b/i, label: "Ignore" },
  { re: /\bSkip\s*:?=\s*"/, label: "Skip" },
  { re: /@(?:Disabled|Ignore)\b/, label: "Disabled" },
  { re: /\bpytest\s*\.\s*(?:mark\s*\.\s*)?(?:skip|skipif|xfail)\b|\bunittest\s*\.\s*skip\w*/, label: "skip" },
  { re: /\bt\s*\.\s*Skip(?:f|Now)?\s*\(/, label: "t.Skip" },
  { re: /#\s*\[\s*ignore\s*\]/, label: "ignore" },
];

/** SQL の書き込み (複数語の形は大文字小文字を問わない。1 語は大文字で書いたものだけ。VB の文字列の連結で行が分かれても拾う) */
const DB_WRITE: Rule[] = [
  { re: /\binsert\s+into\b/i, label: "INSERT" },
  { re: /\bupdate\s+[\w.[\]"`]+\s+set\b/i, label: "UPDATE" },
  { re: /\bdelete\s+from\b/i, label: "DELETE" },
  { re: /\bmerge\s+into\b/i, label: "MERGE" },
  { re: /\btruncate\s+table\b/i, label: "TRUNCATE" },
  { re: /\b(?:create|alter|drop)\s+(?:or\s+replace\s+)?(?:table|view|index|unique\s+index|procedure|proc|function|trigger|sequence|package|synonym|column)\b/i, label: "DDL" },
  { re: /\b(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE)\b/, label: "SQL" },
  { re: /\bExecuteNonQuery(?:Async)?\b/, label: "ExecuteNonQuery" },
  { re: /\bExecuteSql(?:Raw|Interpolated|Command)?(?:Async)?\b/, label: "ExecuteSql" },
  { re: /\bSaveChanges(?:Async)?\s*\(/, label: "SaveChanges" },
  { re: /\b(?:Sql|Oracle|MySql|Npgsql)BulkCopy\b/, label: "BulkCopy" },
  { re: /\bexecuteUpdate\s*\(|\bexecuteBatch\s*\(/, label: "executeUpdate" },
  { re: /\b\w*(?:DataAdapter|Adapter)\s*\.\s*Update\s*\(/, label: "DataAdapter.Update" },
];

/** PC の外へ出る・消す操作 */
const OPS: Rule[] = [
  { re: /\bProcess\s*\.\s*Start\b|\bProcessStartInfo\b/, label: "Process.Start" },
  { re: /\bShell(?:Execute)?\s*\(/, label: "Shell" },
  { re: /\bchild_process\b|\b(?:execSync|execFileSync|spawnSync|execFile)\s*\(|\bspawn\s*\(/, label: "子プロセス" },
  { re: /\bsubprocess\s*\.|\bos\s*\.\s*(?:system|popen)\s*\(|\bRuntime\s*\.\s*getRuntime\s*\(\s*\)\s*\.\s*exec\b/, label: "子プロセス" },
  { re: /\b(?:File|Directory)\s*\.\s*Delete\b|\bFileSystem\s*\.\s*Delete(?:File|Directory)\b|\b(?:FileInfo|DirectoryInfo)\b.*\.\s*Delete\s*\(/, label: "ファイルの削除" },
  { re: /^\s*(?:Kill|RmDir)\s/i, label: "ファイルの削除" },
  { re: /\bfs\s*\.\s*(?:rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync)\b|\b(?:rm|rmSync|unlink|unlinkSync)\s*\(|\bshutil\s*\.\s*rmtree\b|\bos\s*\.\s*(?:remove|unlink|rmdir)\s*\(/, label: "ファイルの削除" },
  { re: /\b(?:HttpClient|WebClient|WebRequest|HttpWebRequest|RestClient|SmtpClient|TcpClient|UdpClient|FtpWebRequest)\b/, label: "通信" },
  { re: /\bfetch\s*\(|\bXMLHttpRequest\b|\baxios\b|\b(?:https?)\s*\.\s*(?:request|get)\s*\(|\brequests\s*\.\s*(?:get|post|put|patch|delete|request)\s*\(|\burllib\b|\bnew\s+WebSocket\s*\(/, label: "通信" },
  { re: /\bRegistry(?:Key)?\b/, label: "レジストリ" },
  { re: /\bconnectionStrings?\b|\bData Source\s*=/i, label: "接続文字列" },
];

const firstHit = (rules: readonly Rule[], text: string): string | null => {
  for (const r of rules) {
    const m = r.re.exec(text);
    if (m !== null) return r.label ?? m[0];
  }
  return null;
};

const clip = (text: string): string => {
  const t = text.trim();
  return t.length > LINE_TEXT_MAX ? `${t.slice(0, LINE_TEXT_MAX)}…` : t;
};

interface Changed {
  added: ReviewLine[];
  removed: ReviewLine[];
}

/** 足した行と消した行。消した行と同じ文字 (前後の空白を除く) の行を足したものは、両方とも数えない (字下げ・移動) */
function changedLines(before: readonly string[] | null, after: readonly string[] | null): Changed {
  const a = before ?? [];
  const b = after ?? [];
  const added: ReviewLine[] = [];
  const removed: ReviewLine[] = [];
  for (const op of diffLines(a, b)) {
    if (op.kind === "ins") added.push({ line: op.b + 1, side: "added", text: b[op.b] ?? "" });
    else if (op.kind === "del") removed.push({ line: op.a + 1, side: "removed", text: a[op.a] ?? "" });
  }
  const count = (lines: readonly ReviewLine[]): Map<string, number> => {
    const m = new Map<string, number>();
    for (const l of lines) {
      const k = l.text.trim();
      if (k !== "") m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const addedCount = count(added);
  const removedCount = count(removed);
  const keep = (lines: readonly ReviewLine[], other: Map<string, number>): ReviewLine[] =>
    lines.filter((l) => {
      const k = l.text.trim();
      if (k === "") return false;
      const n = other.get(k) ?? 0;
      if (n === 0) return true;
      other.set(k, n - 1);
      return false;
    });
  return { added: keep(added, removedCount), removed: keep(removed, addedCount) };
}

/** 印 1 つ分を作る (行を上限で切り、表示用に伏せる前の文字から指紋を作る) */
function makeFlag(
  kind: ReviewKind,
  path: string,
  reason: string,
  lines: readonly ReviewLine[],
  maskLine: (text: string) => string,
): ReviewFlag {
  const hash = createHash("sha256");
  hash.update(`${kind}\0${path}\0${reason}\0`);
  for (const l of lines) hash.update(`${l.side}\0${l.text.trim()}\n`);
  const shown = lines.slice(0, REVIEW_LINES_MAX).map((l) => ({ ...l, text: clip(maskLine(l.text)) }));
  return { kind, path, reason, lines: shown, more: lines.length - shown.length, sha256: hash.digest("hex") };
}

/** 規則ごとに当たった行をまとめる (呼び名ごとに 1 つの印) */
function collect(
  lines: readonly ReviewLine[],
  rules: readonly Rule[],
  reasonOf: (label: string) => string,
): Map<string, ReviewLine[]> {
  const byReason = new Map<string, ReviewLine[]>();
  for (const l of lines) {
    const label = firstHit(rules, l.text);
    if (label === null) continue;
    const reason = reasonOf(label);
    const list = byReason.get(reason) ?? [];
    list.push(l);
    byReason.set(reason, list);
  }
  return byReason;
}

export interface ReviewOptions {
  /** テストの結果のファイルを読む手順がある (テストのあるプロジェクト)。あれば「テスト・確認の手順の無い変更」を見る */
  hasTestSuite: boolean;
  /** 表示・記録に載せる行の伏せ方 (認証情報。接続文字列などの行に値が入るため) */
  maskLine: (text: string) => string;
}

/** 人が確かめる印 (種類の順・ファイルの順) */
export function findReviewFlags(files: readonly ReviewInput[], rules: ReviewRules, options: ReviewOptions): ReviewFlag[] {
  const flags: ReviewFlag[] = [];
  const add = (kind: ReviewKind, path: string, groups: Map<string, ReviewLine[]>): void => {
    for (const [reason, lines] of groups) flags.push(makeFlag(kind, path, reason, lines, options.maskLine));
  };
  const wordRules: Rule[] = rules.words.map((w) => ({ re: new RegExp(escapeRegExp(w), "i"), label: w }));
  const codeChanges: Array<{ path: string; text: string }> = [];
  let testChanged = false;
  for (const file of [...files].sort((x, y) => (x.path < y.path ? -1 : 1))) {
    if (file.before !== null && file.after !== null && file.before.join("\n") === file.after.join("\n")) continue;
    const { added, removed } = changedLines(file.before, file.after);
    const test = isTestPath(file.path);
    if (test) testChanged = true;

    // テストを弱める
    if (test) {
      if (file.after === null) {
        flags.push(makeFlag("tests", file.path, "テストのファイルを消した", [], options.maskLine));
      } else if (/\.verify\.md$/i.test(file.path)) {
        if (removed.length > 0) {
          add("tests", file.path, new Map([["確認の手順の期待を消した・書き換えた", removed]]));
        }
      } else {
        add("tests", file.path, collect(removed, [...ASSERTION, ...TEST_DECLARATION], (l) => `${l}${/[A-Za-z]$/.test(l) ? " " : ""}を消した・書き換えた`));
      }
      add("tests", file.path, collect(added, SKIP, (l) => `テストを飛ばす・絞る指定 (${l}) を足した`));
    }

    // DB への書き込み・外へ出る / 消す操作 (テストと文書は見ない)
    if (!test && !isDocPath(file.path)) {
      add("db", file.path, collect(added, DB_WRITE, (l) => l));
      add("ops", file.path, collect(added, OPS, (l) => l));
    }

    // チームが決めた重要箇所
    const glob = rules.paths.find((g) => globMatches(g, file.path));
    if (glob !== undefined) {
      flags.push(makeFlag("review", file.path, `review.paths の ${glob}`, [...added, ...removed], options.maskLine));
    } else if (wordRules.length > 0 && !isDocPath(file.path)) {
      add("review", file.path, collect([...added, ...removed], wordRules, (l) => `review.words の「${l}」`));
    }

    if (isCodeFile(file.path) && (added.length > 0 || removed.length > 0 || file.after === null)) {
      codeChanges.push({ path: file.path, text: `${file.path} (+${added.length} −${removed.length})` });
    }
  }
  if (options.hasTestSuite && codeChanges.length > 0 && !testChanged) {
    flags.push(
      makeFlag(
        "untested",
        codeChanges.map((c) => c.path).join("、"),
        "コードを変えましたが、テストも確認の手順 (verify.md) も変わっていません",
        codeChanges.map((c) => ({ line: 0, side: "added" as const, text: c.text })),
        (t) => t,
      ),
    );
  }
  const order = (k: ReviewKind): number => REVIEW_KINDS.indexOf(k);
  return flags.sort((x, y) => order(x.kind) - order(y.kind));
}

/**
 * テストで動かなかった変えた行の印 (v0.38.0。ファイルごとに 1 つ。core/coverage.ts の changedLineCoverage の結果から)。
 * 行は記録に残すときに伏せてあるので、そのまま載せる。指紋は行の中身から作る (同じ行なら前の承認を使う)
 */
export function uncoveredFlags(files: readonly ChangedCoverage[]): ReviewFlag[] {
  const flags: ReviewFlag[] = [];
  for (const f of files) {
    if (f.state === "unmeasured" || f.executable === f.covered) continue;
    // 理由に数を入れない (ほかの行の変更で数が変わっても、同じ行なら前の承認を使う)
    const reason =
      f.state === "not-loaded"
        ? "カバレッジに載っていません。どのテストも読み込んでいないか、測る対象から外しています"
        : "どのテストも通りませんでした";
    const lines: ReviewLine[] = f.uncovered.map((l) => ({ line: l.line, side: "added", text: l.text }));
    const flag = makeFlag("uncovered", f.path, reason, lines, (t) => t);
    flags.push({ ...flag, more: flag.more + f.more });
  }
  return flags;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 種類ごとの数 (コミットの記録とレポート用) */
export function countByKind(flags: readonly ReviewFlag[]): Array<{ kind: ReviewKind; count: number }> {
  return REVIEW_KINDS.map((kind) => ({ kind, count: flags.filter((f) => f.kind === kind).length })).filter((c) => c.count > 0);
}

/** 画面とレポートに出す 1 つの印の見出し (例: 「DB への書き込み: src/Order/OrderDao.vb (UPDATE)」) */
export function describeFlag(flag: ReviewFlag): string {
  return `${REVIEW_LABELS[flag.kind]}: ${flag.path} (${flag.reason})`;
}

/** 画面とレポートに出す行 (「120 行: ...」「消した 45 行: ...」) */
export function describeFlagLine(line: ReviewLine): string {
  if (line.line === 0) return line.text;
  return `${line.side === "removed" ? "消した " : ""}${line.line} 行: ${line.text}`;
}
