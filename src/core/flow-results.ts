/**
 * 開発の流れの判定 (v0.33.0、段階 2b): tazuna verify のテストの結果を、設計書の業務ルール・場面の ID ごとにまとめる。
 * 純粋関数 (ファイル I/O はしない。結線は commands/verify.ts と commands/flow.ts)。
 *
 * - テストの段 (テストが未承認): 新しいテストは今のコードで落ちるのが正しい。ID のテストが 1 件でも落ちれば「落ちる」
 *   (境目の「当たらない側」のテストは今のコードでも通るので、ID ごとに見る)。すべて通る ID は、何も確かめていないか、
 *   今の振る舞いを守るテストなので人に見せる。前に承認したテストと同じ ID は確かめない (flow back・前提の承認し直しで、
 *   実装済みの分が通るのは正しいため)
 * - 実装の段 (テストは承認済み): すべて通るのが正しい
 * - 承認の後にテストが変わった (changed): 通るのが正しいが、承認したテストを変えたことを知らせる
 *
 * 区分が現状の ID (v0.39.0、段階 4。今の振る舞いを変えずに守るもの) は、テストの段でも今のコードで通るのが正しい
 * (pinned)。落ちたら、テストか前提の読み違い (misread) として AI に見直してもらう。
 *
 * 結果に出る名前の ID は、テストのファイルと同じ書き方 (idsInName)。入れ子のスイートの名前は、テストの名前に近い方の ID を
 * 使う (caseIdsInName。v0.39.0)。名前に ID の無いテストの失敗は、
 * ファイルの読み込み・コンパイルの失敗 (node --test は、そのファイルのパスを名前にした 1 件にする) だけを、
 * そのファイルに名前のある ID に結びつける
 */
import { DB_COMMAND } from "../brand.ts";
import { isAsIs, itemText, type CheckKind, type StoredItem } from "./flow.ts";
import {
  addedTestsOnly,
  checkKindsLabel,
  caseIdsInName,
  idsInName,
  storedCoverage,
  type Coverage,
  type CoverageRow,
  type StoredCoverageRow,
  type TestFileDigest,
} from "./flow-tests.ts";
import { maskCredentials } from "./mask.ts";
import type { TestCase } from "./verify-results.ts";

export type AutoOutcome =
  /** 1 件以上が失敗した (テストのファイルごとの失敗を含む) */
  | "failed"
  | "passed"
  /** この ID のテストがすべて飛ばされた */
  | "skipped"
  /** ビルドなどの手順が、テストの結果を出す前に失敗した */
  | "blocked"
  /** 結果はあるが、この ID の名前のテストが無い */
  | "no-result"
  /** テストの結果のファイルを出す検証が無い (読めなかった) */
  | "not-run";

export interface AutoResult {
  outcome: AutoOutcome;
  /** failed の元 (テスト 1 件ずつ / テストのファイルごとの失敗)。ほかは null */
  via: "cases" | "file" | null;
  /** この ID のテスト (先頭 ROW_CASES_MAX 件) */
  cases: TestCase[];
  /** この ID のテストの数と、失敗した数 (cases を切り詰める前) */
  total: number;
  failed: number;
}

/** 判定に使う手順の結果 (StepRecord から作る) */
export interface StepView {
  status: "passed" | "failed" | "error" | "timeout" | "interrupted" | "not-run";
  /** 結果のファイルを読めた */
  hasResults: boolean;
  /** 結果のファイルの失敗の数 */
  failed: number;
  /** ID の付いたテストと、ファイルごとの失敗 (記録に残したもの) */
  cases: readonly TestCase[];
  failedNames: readonly string[];
}

/**
 * tests: テストが未承認 (前提を承認し直したものを含む)。落ちるのが正しい
 * implement: テストは承認済み。通るのが正しい
 * changed: 承認の後にテストが変わった。通るのが正しいが、テストを変えたことを知らせる
 */
export type CheckStage = "tests" | "implement" | "changed";

export const CHECK_STAGE_LABELS: Readonly<Record<CheckStage, string>> = {
  tests: "テストの段",
  implement: "実装の段",
  changed: "承認の後にテストが変更",
};

export type RowVerdict =
  /** テストの段で、今のコードで落ちた (正しい) */
  | "red"
  /** テストの段で、今のコードで通った (要確認) */
  | "green"
  /** テストの段で、ビルド・テストの手順が結果を出す前に失敗した (落ちるかを確かめられない。失敗の文面で確かめる) */
  | "blocked"
  /** 結果が無い・飛ばした・未実行 */
  | "none"
  /** テストの段で、前に承認したテストのまま (確かめない) */
  | "kept"
  /** テストの段で、区分が現状の ID のテストが今のコードで通った (正しい: 今の振る舞いを固定した) */
  | "pinned"
  /** テストの段で、区分が現状の ID のテストが今のコードで落ちた (テストか前提の読み違い) */
  | "misread"
  /** 実装の段で通った */
  | "ok"
  /** 実装の段で失敗した */
  | "ng"
  /** 確かめ方が DB だけ (tazuna-db verify の手順) */
  | "db"
  /** 確かめ方が手動だけ */
  | "manual"
  | "retired";

export interface CheckRow {
  id: string;
  /** 設計書の行の内容 (伏せたもの) */
  text: string;
  kinds: CheckKind[];
  retired: boolean;
  /** ID を指すテスト・手順 (「パス:行  名前」。伏せたもの) */
  refs: string[];
  auto: AutoResult | null;
  verdict: RowVerdict;
  /** 区分が現状 (v0.39.0。そうでなければ付けない) */
  asIs?: true;
}

export interface DesignCheck {
  /** 設計書 (ルート相対) */
  design: string;
  stage: CheckStage;
  /** 前提の指紋 (16 進) */
  premise: string;
  /** テストの指紋 (16 進。承認したものと比べる) */
  tests: string;
  premiseApproval: { by: string; at: string } | null;
  testsApproval: { by: string; at: string } | null;
  /** 前にテストを承認したことがある (テストの段のやり直し) */
  reapproval: boolean;
  /** 承認の後に変わったテストのファイル (changed のとき) */
  changedFiles: string[];
  rows: CheckRow[];
}

/** 検証の記録 (VerifyRecord.flow) */
export interface FlowVerifyRecord {
  designs: DesignCheck[];
  /**
   * テストの段の検証の失敗が、テストの段の ID のテストの失敗 (とビルドの失敗) だけで、1 つ以上の ID が落ちた。
   * このときの失敗は正しい結果なので、コミットの記録は「red」、git.requireVerified も通す
   */
  expectedRed: boolean;
  /** ID に結びつかない失敗したテスト (テストの段なら今までのテストが壊れた、実装の段なら ID の無いテスト) */
  unexpected: { count: number; names: string[] };
  /** テストの段なのに、HEAD からテスト・文書以外のコードが変わっている (落ちるかの確認の前提が崩れる) */
  codeChanged: string[];
}

export const ROW_CASES_MAX = 20;
const UNEXPECTED_NAMES_MAX = 10;

/** 判定に使う設計書の情報 (commands/flow.ts の FlowDesign から作る) */
export interface DesignInput {
  design: string;
  stage: CheckStage;
  premise: string;
  tests: string;
  premiseApproval: { by: string; at: string } | null;
  testsApproval: { by: string; at: string } | null;
  /**
   * 前回のテストの承認 (取り消した・古くなったものも)。テストの段で、それと同じテストの ID は落ちるかを確かめない。
   * items は承認したときの前提の行 (v0.36.0。前提を変えた ID は、テストが同じでも確かめる)
   */
  previous: { rows: readonly StoredCoverageRow[]; files: readonly TestFileDigest[]; items?: readonly StoredItem[] } | null;
  coverage: Coverage;
  /** いまのテストのファイル (coverage.files の中身の sha256 と行ごとの指紋) */
  files: readonly TestFileDigest[];
  /** いまの前提の行 (storedItems) */
  items?: readonly StoredItem[];
}

const mask = (text: string): string => maskCredentials(text, { vbSource: false, strict: true }).content;

/** 結果の名前の最後の部分が、テストのファイルのパスか (node --test のファイルごとの失敗) */
function namesFile(name: string, paths: readonly string[]): boolean {
  const last = (name.split(" > ").at(-1) ?? "").trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (last === "") return false;
  return paths.some((p) => last === p || last.endsWith(`/${p}`));
}

/** 記録に残すテストか (ID の付いたものと、テストのファイルのパスの名前で失敗したもの) */
export function isRelevantCase(c: TestCase, isTestFile: (path: string) => boolean): boolean {
  if (idsInName(c.name).length > 0) return true;
  if (c.status !== "failed") return false;
  const last = (c.name.split(" > ").at(-1) ?? "").trim().replace(/\\/g, "/");
  return /[/.]/.test(last) && isTestFile(last.replace(/^\.\//, "").replace(/^[A-Za-z]:\//, "").replace(/^\/+/, ""));
}

/** ID のテストの結果 (確かめ方が自動の ID) */
export function judgeAuto(row: CoverageRow, steps: readonly StepView[]): AutoResult {
  const id = row.item.id;
  const files = [...new Set(row.tests.map((r) => r.path))];
  const all = steps.flatMap((s) => s.cases);
  const mine = all.filter((c) => caseIdsInName(c.name).includes(id));
  const failedMine = mine.filter((c) => c.status === "failed");
  const result = (outcome: AutoOutcome, via: AutoResult["via"], cases: TestCase[], failed: number): AutoResult => ({
    outcome,
    via,
    cases: cases.slice(0, ROW_CASES_MAX),
    total: cases.length,
    failed,
  });
  if (failedMine.length > 0) return result("failed", "cases", mine, failedMine.length);
  const fileFails = all.filter((c) => c.status === "failed" && idsInName(c.name).length === 0 && namesFile(c.name, files));
  if (fileFails.length > 0) return result("failed", "file", [...fileFails, ...mine], fileFails.length);
  if (mine.some((c) => c.status === "passed" || c.status === "flaky")) return result("passed", null, mine, 0);
  if (mine.length > 0) return result("skipped", null, mine, 0);
  if (steps.some((s) => (s.status === "failed" || s.status === "error" || s.status === "timeout") && !s.hasResults)) {
    return result("blocked", null, [], 0);
  }
  if (!steps.some((s) => s.hasResults)) return result("not-run", null, [], 0);
  return result("no-result", null, [], 0);
}

/** その ID の前提の行 (業務ルール・場面の行と、その例の行) */
export function itemLinesOf(items: readonly StoredItem[], id: string): string {
  return JSON.stringify(
    items
      .filter((i) => i.id === id || i.id.startsWith(`${id} 例`))
      .map((i) => [i.id, i.text])
      .sort((a, b) => ((a[0] as string) < (b[0] as string) ? -1 : 1)),
  );
}

/**
 * テストの段で、前回承認したときとこの ID のテストが同じか (名前が同じで、ファイルの中身が同じか、新しいテストが足されただけ。
 * 足した行のまとまりごとに、前回の承認に無かった名前の行があること)。
 * 前提を承認し直したときは、その ID の前提の行も同じであること (v0.36.0。仕様を足したとき、前からある ID を確かめ直さない。
 * 変えた ID はテストが同じでも確かめる)。行ごとの指紋の無い 0.35.0 以前の承認は、ファイルの中身が同じときだけ
 */
function keptSinceApproval(row: CoverageRow, input: DesignInput): boolean {
  const previous = input.previous;
  if (previous === null) return false;
  const now = storedCoverage({ ...input.coverage, rows: [row] })[0];
  const before = previous.rows.find((r) => r.id === row.item.id);
  if (now === undefined || before === undefined || now.refs.length === 0) return false;
  if (JSON.stringify([...now.refs].sort()) !== JSON.stringify([...before.refs].sort())) return false;
  const itemsKnown = previous.items !== undefined && input.items !== undefined;
  if (itemsKnown && itemLinesOf(previous.items ?? [], row.item.id) !== itemLinesOf(input.items ?? [], row.item.id)) return false;
  const previousNames = new Set(previous.rows.flatMap((r) => r.refs));
  const oldFiles = new Map(previous.files.map((f) => [f.path, f]));
  const newFiles = new Map(input.files.map((f) => [f.path, f]));
  return [...new Set([...row.tests, ...row.verifies].map((r) => r.path))].every((p) => {
    const old = oldFiles.get(p);
    const cur = newFiles.get(p);
    if (old === undefined || cur === undefined) return false;
    if (old.sha256 === cur.sha256) return true;
    if (!itemsKnown || old.lines === undefined || cur.lines === undefined) return false;
    // 足したまとまりの目印は、前回の承認に無かった名前の行 (新しいテストの名前)
    const refLines = new Set(
      input.coverage.rows
        .flatMap((r) => [...r.tests, ...r.verifies])
        .filter((r) => r.path === p && !previousNames.has(`${r.path}: ${r.label}`))
        .map((r) => r.line),
    );
    return addedTestsOnly(old.lines, cur.lines, refLines);
  });
}

function verdictOf(stage: CheckStage, row: CoverageRow, auto: AutoResult | null, kept: boolean): RowVerdict {
  if (row.item.retired) return "retired";
  if (auto === null) return row.kinds.includes("db") ? "db" : "manual";
  if (stage === "tests") {
    if (kept) return "kept";
    if (isAsIs(row.item)) {
      if (auto.outcome === "failed") return "misread";
      if (auto.outcome === "passed") return "pinned";
      return auto.outcome === "blocked" ? "blocked" : "none";
    }
    if (auto.outcome === "failed") return "red";
    if (auto.outcome === "blocked") return "blocked";
    return auto.outcome === "passed" ? "green" : "none";
  }
  if (auto.outcome === "passed") return "ok";
  return auto.outcome === "failed" ? "ng" : "none";
}

export function buildDesignCheck(input: DesignInput, steps: readonly StepView[]): DesignCheck {
  const rows: CheckRow[] = input.coverage.rows.map((row) => {
    const isAuto = !row.item.retired && row.kinds.includes("auto");
    const auto = isAuto ? judgeAuto(row, steps) : null;
    const kept = input.stage === "tests" && isAuto && keptSinceApproval(row, input);
    return {
      id: row.item.id,
      text: mask(row.item.retired ? "廃止" : itemText(row.item)),
      kinds: row.kinds,
      retired: row.item.retired,
      refs: [...row.tests, ...row.verifies].map((r) => mask(`${r.path}:${r.line}  ${r.label}`)),
      auto: auto === null ? null : { ...auto, cases: auto.cases.map((c) => ({ ...c, name: mask(c.name) })) },
      verdict: verdictOf(input.stage, row, auto, kept),
      ...(isAsIs(row.item) ? { asIs: true as const } : {}),
    };
  });
  const changedFiles =
    input.stage === "changed" && input.previous !== null
      ? (() => {
          const old = new Map(input.previous.files.map((f) => [f.path, f.sha256]));
          const now = new Map(input.files.map((f) => [f.path, f.sha256]));
          return [...new Set([...old.keys(), ...now.keys()])].filter((p) => old.get(p) !== now.get(p)).sort();
        })()
      : [];
  return {
    design: input.design,
    stage: input.stage,
    premise: input.premise,
    tests: input.tests,
    premiseApproval: input.premiseApproval,
    testsApproval: input.testsApproval,
    reapproval: input.previous !== null,
    changedFiles,
    rows,
  };
}

/** 失敗したテストが、テストの段で落ちた ID (red) のものか */
function attributable(name: string, redIds: ReadonlySet<string>, redFiles: readonly string[]): boolean {
  const ids = caseIdsInName(name);
  if (ids.length > 0) return ids.some((id) => redIds.has(id));
  return namesFile(name, redFiles);
}

/**
 * 設計書ごとの ID の結果と、テストの段の失敗が正しいもの (expectedRed) か。
 * redFilesOf は、テストの段の ID を指すテストのファイル (ファイルごとの失敗を結びつける)
 */
export function buildFlowVerify(
  inputs: readonly DesignInput[],
  steps: readonly StepView[],
  codeChanged: readonly string[],
): FlowVerifyRecord {
  const designs = inputs.map((i) => buildDesignCheck(i, steps));
  const testsStage = designs.filter((d) => d.stage === "tests");
  const redRows = testsStage.flatMap((d) => d.rows.filter((r) => r.verdict === "red"));
  const misread = testsStage.some((d) => d.rows.some((r) => r.verdict === "misread"));
  // 現状の ID の失敗 (misread) は、ID に結びつかない失敗には数えない (ID ごとの結果で見せる)。正しい失敗にもしない
  const redIds = new Set(testsStage.flatMap((d) => d.rows.filter((r) => r.verdict === "red" || r.verdict === "misread").map((r) => r.id)));
  const redFiles = inputs
    .filter((i) => i.stage === "tests")
    .flatMap((i) => i.coverage.rows.filter((r) => redIds.has(r.item.id)).flatMap((r) => r.tests.map((t) => t.path)));
  let unexpectedCount = 0;
  const unexpectedNames: string[] = [];
  for (const s of steps) {
    if (!s.hasResults) continue;
    const failedCases = s.cases.filter((c) => c.status === "failed");
    const ok = failedCases.filter((c) => attributable(c.name, redIds, redFiles)).length;
    unexpectedCount += Math.max(0, s.failed - ok);
    for (const n of s.failedNames) {
      if (!attributable(n, redIds, redFiles) && unexpectedNames.length < UNEXPECTED_NAMES_MAX) unexpectedNames.push(mask(n));
    }
  }
  const brokenStep = steps.some((s) => s.status === "error" || s.status === "timeout" || s.status === "interrupted");
  const failedSomewhere = steps.some((s) => s.status !== "passed" && s.status !== "not-run");
  // 結果を出す前に失敗した手順の ID (blocked) があれば、落ちたのがテストのためか (結果のファイルの書き出しの失敗・
  // 環境の誤りではないか) が分からないので、正しい失敗とはしない
  const blocked = testsStage.some((d) => d.rows.some((r) => r.verdict === "blocked"));
  const expectedRed =
    testsStage.length > 0 && failedSomewhere && !brokenStep && !blocked && !misread && unexpectedCount === 0 && redRows.length > 0;
  return {
    designs,
    expectedRed,
    unexpected: { count: unexpectedCount, names: unexpectedNames },
    codeChanged: [...codeChanged],
  };
}

// ---- 要約と表示 ----

export interface FlowVerifySummary {
  /** テストの段の設計書があれば tests (その分だけ数える)、無ければ implement */
  mode: "tests" | "implement";
  /** 落ちるかを確かめた ID (テストの段) / 自動の ID (実装の段) */
  checked: number;
  red: number;
  green: string[];
  none: string[];
  /** テストの段で、手順が結果を出す前に失敗して確かめられなかった ID */
  blocked: string[];
  /** テストの段の区分が現状の ID の数 (checked には入れない) と、今のコードで通った ID・落ちた ID */
  asIs: number;
  pinned: string[];
  misread: string[];
  ok: number;
  ng: string[];
  expectedRed: boolean;
}

export function summarizeFlow(record: FlowVerifyRecord): FlowVerifySummary {
  const testsStage = record.designs.filter((d) => d.stage === "tests");
  const mode = testsStage.length > 0 ? "tests" : "implement";
  const rows = (mode === "tests" ? testsStage : record.designs).flatMap((d) => d.rows);
  const ids = (v: RowVerdict): string[] => rows.filter((r) => r.verdict === v).map((r) => r.id);
  const asIs = mode === "tests" ? rows.filter((r) => r.asIs === true && ["pinned", "misread", "none", "blocked"].includes(r.verdict)).length : 0;
  return {
    mode,
    checked: rows.filter((r) =>
      mode === "tests" ? r.asIs !== true && ["red", "green", "none", "blocked"].includes(r.verdict) : ["ok", "ng", "none"].includes(r.verdict),
    ).length,
    red: ids("red").length,
    green: ids("green"),
    none: ids("none"),
    blocked: ids("blocked"),
    asIs,
    pinned: ids("pinned"),
    misread: ids("misread"),
    ok: ids("ok").length,
    ng: ids("ng"),
    expectedRed: record.expectedRed,
  };
}

export const VERDICT_MARKS: Readonly<Record<RowVerdict, string>> = {
  red: "✓",
  green: "!",
  blocked: "?",
  none: "?",
  kept: "=",
  pinned: "✓",
  misread: "✗",
  ok: "✓",
  ng: "✗",
  db: "-",
  manual: "-",
  retired: " ",
};

/** 結果の欄の文 (「落ちる (3 件のうち 1 件が失敗)」など) */
export function verdictLabel(row: CheckRow): string {
  const a = row.auto;
  switch (row.verdict) {
    case "retired":
      return "廃止";
    case "db":
      return `DB: ${DB_COMMAND} verify の手順 (verify.md) で確かめる`;
    case "manual":
      return "手動で確かめる (設計書の行が確認の項目)";
    case "kept":
      return "前に承認したテストのまま (落ちるかは確かめない)";
    case "blocked":
      return "確かめられない (ビルド・テストの手順が結果を出す前に失敗)";
    case "red":
      if (a?.via === "file") return "落ちる (テストのファイルごと失敗: 読み込み・コンパイル)";
      return `落ちる (${a?.total ?? 0} 件のうち ${a?.failed ?? 0} 件が失敗)`;
    case "green":
      return `今のコードで通る (${a?.total ?? 0} 件)`;
    case "pinned":
      return `今のコードで通る (${a?.total ?? 0} 件。区分が現状: 今の振る舞いを固定した)`;
    case "misread":
      if (a?.via === "file") return "今のコードで落ちる (テストのファイルごと失敗。区分が現状なので通るはず: 落ちるはずのテストと別のファイルに分ける)";
      return `今のコードで落ちる (${a?.total ?? 0} 件のうち ${a?.failed ?? 0} 件。区分が現状なので通るはず: テストか前提の読み違い)`;
    case "ok":
      return `通る (${a?.total ?? 0} 件)`;
    case "ng":
      return a?.via === "file" ? "失敗 (テストのファイルごと: 読み込み・コンパイル)" : `失敗 (${a?.total ?? 0} 件のうち ${a?.failed ?? 0} 件)`;
    case "none":
      switch (a?.outcome) {
        case "skipped":
          return "飛ばした (skip)";
        case "blocked":
          return "未実行 (ビルド・テストの手順が先に失敗)";
        case "not-run":
          return "結果なし (テストの結果のファイルを出す検証がありません)";
        default:
          return "結果なし (テストの結果に、この ID を名前の先頭に付けたテストがありません)";
      }
  }
}

/** 端末に出す行 (設計書ごとの ID の結果) */
export function describeFlowVerify(record: FlowVerifyRecord): string[] {
  const lines: string[] = [];
  for (const d of record.designs) {
    const what =
      d.stage === "tests"
        ? d.rows.some((r) => r.asIs === true)
          ? "テストの段: 新しいテストが今のコードで落ちるか、区分が現状の ID のテストが通るかを確かめました"
          : "テストの段: 新しいテストが今のコードで落ちるかを確かめました"
        : d.stage === "implement"
          ? "実装の段: 承認したテストが通るかを確かめました"
          : "承認の後にテストが変わっています";
    lines.push(`開発の流れ ${d.design} (${what})`);
    for (const r of d.rows) lines.push(`  ${VERDICT_MARKS[r.verdict]} ${r.id}  ${verdictLabel(r)}`);
    if (d.changedFiles.length > 0) lines.push(`  承認の後に変わったテストのファイル: ${d.changedFiles.join(", ")}`);
  }
  if (record.unexpected.count > 0) {
    lines.push(
      `  ID に結びつかないテストの失敗 ${record.unexpected.count} 件${record.unexpected.names.length > 0 ? `: ${record.unexpected.names.join(" / ")}` : ""}`,
    );
  }
  if (record.codeChanged.length > 0) {
    lines.push(`  ! テストの段ですが、テスト以外のコードも HEAD から変わっています: ${record.codeChanged.slice(0, 5).join(", ")}${record.codeChanged.length > 5 ? ` ほか ${record.codeChanged.length - 5}` : ""}`);
  }
  return lines;
}

/** 失敗の文面の末尾に足す、今の段の注意 (AI が段を飛ばした直し方をしないように)。足すものが無ければ null */
export function stageFailureNote(record: FlowVerifyRecord): string | null {
  const tests = record.designs.filter((d) => d.stage === "tests");
  const out: string[] = [];
  if (tests.length > 0) {
    const names = tests.map((d) => d.design).join(", ");
    out.push(`## 今の段: テストの段 (${names})`, "");
    const asIsRows = tests.flatMap((d) => d.rows.filter((r) => r.asIs === true));
    out.push(
      asIsRows.length === 0
        ? "テストの段なので、実装のコードは出さないでください (テストは今のコードで落ちるのが正しい状態です)。"
        : "テストの段なので、実装のコードは出さないでください (新規・変更の ID のテストは今のコードで落ち、区分が現状の ID のテストは今のコードで通るのが正しい状態です)。",
    );
    const misread = asIsRows.filter((r) => r.verdict === "misread");
    if (misread.length > 0) {
      out.push(
        `- 区分が現状 (今の振る舞いを変えずに守る) の ID のテストが、今のコードで落ちています: ${misread.map((r) => r.id).join(", ")}。現状のテストは今のコードで通るはずです。`,
        "  - テストの期待する結果が今のコードの振る舞いと違う (テストの書き誤り・今のコードの読み違い) なら、今のコードを読み直して、そのテストだけを直した changes.md を出してください (継続判定: テスト確定)",
        "  - 現状のテストが、落ちるはずの新規・変更の ID のテストと同じファイルにあり、ファイルごと失敗したなら、現状のテストを別のファイルに移した changes.md を出してください",
        "  - 設計書の業務ルール・場面・例が今の振る舞いと違う (今のコードはそうなっていない) なら、changes.md を出さずに、どの ID のどこが違うかを答えてください (人が前提を直すか、区分を「変更」にします)",
      );
    }
    const blocked = tests.some((d) => d.rows.some((r) => r.verdict === "blocked"));
    if (blocked) {
      out.push(
        "- 手順が結果を出す前に失敗したため、テストが今のコードで落ちるかを確かめられていません。",
        "- このビルドのエラーが、これから作る名前 (関数・クラス・画面の部品など) が今のコードに無いためのものだけなら、テストの段ではそれで正しい状態です。" +
          "そのときは changes.md を出さずに「テスト確定のまま」と答えてください",
        "- テストの書き間違い (文法・型・参照の誤り) があれば、テストだけを直した changes.md を出してください",
      );
    }
    if (record.unexpected.count > 0) {
      out.push(
        `- ID の付いていないテストが ${record.unexpected.count} 件失敗しています${record.unexpected.names.length > 0 ? ` (${record.unexpected.names.join(" / ")})` : ""}。` +
          "テストの段の変更で今までのテストを壊したなら、テストだけを直した changes.md を出してください。もともと失敗していたテストなら、changes.md を出さずにそう答えてください",
      );
    }
    return mask(out.join("\n"));
  }
  const implement = record.designs.filter((d) => d.stage !== "tests");
  if (implement.length === 0) return null;
  const files = [...new Set(implement.flatMap((d) => d.rows.flatMap((r) => r.refs.map((ref) => ref.split(":")[0] ?? ""))))].filter((p) => p !== "");
  out.push(`## 今の段: 実装の段 (${implement.map((d) => d.design).join(", ")})`, "");
  out.push(
    `承認済みのテスト・手順 (${files.join(", ")}) は変えられません。テストに合わせて実装を直してください。` +
      "テストのほうが誤っていると判断したら、changes.md を出さずに、どの ID のどのテストがなぜ誤っているかを答えてください (人がテストの段に戻します)。",
  );
  return mask(out.join("\n"));
}

/** 見直しの依頼に ID ごとに並べるテストの数 */
const REDCHECK_REFS_MAX = 3;

/**
 * テストの段で、今のコードで落ちなかった ID を AI に見直してもらう文面 (無ければ null)。区分が現状の ID は通るのが正しいので、
 * 結果の無いものだけを入れる (落ちたもの (misread) は検証の失敗なので、失敗の文面と stageFailureNote で見直してもらう)
 */
export function buildRedCheckText(record: FlowVerifyRecord): string | null {
  const all = record.designs.filter((d) => d.stage === "tests").flatMap((d) => d.rows);
  const rows = all.filter((r) => r.asIs !== true && (r.verdict === "green" || r.verdict === "none"));
  const asIsNone = all.filter((r) => r.asIs === true && r.verdict === "none");
  if (rows.length === 0 && asIsNone.length === 0) return null;
  if (rows.length === 0) {
    const out: string[] = ["tazuna verify (テストの段): 次の ID (区分が現状: 今の振る舞いを守るもの) のテストの結果がありません。", ""];
    for (const r of asIsNone) {
      out.push(`- ${r.id} (${checkKindsLabel(r.kinds)}): ${verdictLabel(r)}`);
      for (const ref of r.refs.slice(0, REDCHECK_REFS_MAX)) out.push(`    ${ref}`);
    }
    out.push(
      "",
      "テストの名前 (describe / test の名前、テストのメソッド名) の先頭に ID を付けた changes.md を出してください (継続判定: テスト確定)。",
      "現状の ID のテストは今のコードで通るのが正しい状態です。実装のコードは出さないでください。",
    );
    return `${mask(out.join("\n"))}\n`;
  }
  const out: string[] = [
    "tazuna verify (テストの段): 次の ID のテストは、今のコードで落ちませんでした。",
    "テストの段では、これから作る振る舞いを確かめるテストは、今のコード (まだ実装していない) で落ちるはずです。",
    "",
  ];
  for (const r of rows) {
    out.push(`- ${r.id} (${checkKindsLabel(r.kinds)}): ${verdictLabel(r)}`);
    for (const ref of r.refs.slice(0, REDCHECK_REFS_MAX)) out.push(`    ${ref}`);
    if (r.refs.length > REDCHECK_REFS_MAX) out.push(`    ほか ${r.refs.length - REDCHECK_REFS_MAX} 件`);
  }
  out.push(
    "",
    "ID ごとに次のどれかで答えてください。",
    "- 新しい振る舞いを確かめていない (期待する結果を確かめていない・今のコードでも成り立つことだけを見ている) なら、テストだけを直した changes.md を出す (継続判定: テスト確定)",
    "- 結果に名前が出ていないなら、テストの名前 (describe / test の名前、テストのメソッド名) の先頭に ID を付けた changes.md を出す",
    "- 今の振る舞いを守るテスト (直す前から通ってよいもの) なら、changes.md を出さずに、その ID と理由を答える",
    "実装のコードは出さないでください。",
  );
  if (asIsNone.length > 0) {
    out.push("", `区分が現状の ${asIsNone.map((r) => r.id).join(", ")} は、テストの結果に名前が出ていません。テストの名前の先頭に ID を付けてください (現状の ID のテストは今のコードで通るのが正しい状態です)。`);
  }
  return `${mask(out.join("\n"))}\n`;
}

/**
 * 実装の段で、承認したテストが通った設計書 (自動の ID が 1 つ以上通り、落ちたものが無い)。テストは前の段で承認したので、
 * 実装のコミットでテストが変わらないのが正しい (verify の「テストの無い変更」の印を付けない)
 */
export function passedApprovedTests(record: FlowVerifyRecord): Array<{ design: string; ok: number }> {
  return record.designs
    .filter((d) => d.stage === "implement" && d.rows.some((r) => r.verdict === "ok") && !d.rows.some((r) => r.verdict === "ng"))
    .map((d) => ({ design: d.design, ok: d.rows.filter((r) => r.verdict === "ok").length }));
}

/** すべて通ったときの短い報告に足す行 */
export function flowSuccessLines(record: FlowVerifyRecord): string[] {
  return record.designs
    .filter((d) => d.stage !== "tests")
    .map((d) => {
      const auto = d.rows.filter((r) => r.verdict === "ok" || r.verdict === "ng" || r.verdict === "none");
      const ok = auto.filter((r) => r.verdict === "ok").length;
      const others = d.rows.filter((r) => r.verdict === "db" || r.verdict === "manual").length;
      return `ID ごとの結果 (${d.design}): 自動の ${auto.length} のうち ${ok} が通過${others > 0 ? `、DB・手動で確かめる ID ${others}` : ""}`;
    });
}

const cell = (s: string): string => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

/** 検証レポート (.md) の「開発の流れ」の節 (ID ごとの結果の表。上司への説明にそのまま使う) */
export function buildFlowReportSection(
  record: FlowVerifyRecord,
  localTime: (iso: string) => string,
  /** 変えた行がテストで動いたか (v0.38.0。null なら手順に coverage が無い = 未計測) */
  coverage: string | null = null,
): string[] {
  const out: string[] = [];
  for (const d of record.designs) {
    out.push(`## 開発の流れ: ${cell(d.design)} (${CHECK_STAGE_LABELS[d.stage]})`, "");
    out.push(
      d.premiseApproval === null
        ? "前提の承認: なし"
        : `前提の承認: ${cell(d.premiseApproval.by)} ${localTime(d.premiseApproval.at)} (指紋 ${d.premise.slice(0, 12)})`,
    );
    out.push(
      d.testsApproval === null
        ? `テストの承認: まだ (このレポートのテストの指紋 ${d.tests.slice(0, 12)})`
        : `テストの承認: ${cell(d.testsApproval.by)} ${localTime(d.testsApproval.at)} (指紋 ${d.tests.slice(0, 12)})`,
    );
    out.push(
      d.stage === "tests"
        ? `判定: テストの段なので、新しいテストが今のコード (実装の前) で落ちることを確かめました。落ちたテストは何かを確かめている証拠です${
            d.rows.some((r) => r.asIs === true) ? "。区分が現状の ID (今の振る舞いを守るもの) は、今のコードで通ることを確かめました" : ""
          }`
        : "判定: 承認したテストが、実装した後のコードで通るかを確かめました",
    );
    if (d.changedFiles.length > 0) out.push(`承認の後に変わったテストのファイル: ${d.changedFiles.map(cell).join(", ")}`);
    if (d.stage !== "tests") {
      out.push(
        `変えた行がテストで動いたか: ${coverage ?? "未計測 (PC ごとの設定の verify の手順に coverage がありません)"}${coverage === null ? "" : " (この検証の変更全体)"}`,
      );
    }
    out.push("", "| ID | 内容 | 確かめ方 | テスト・手順 | 結果 |", "| --- | --- | --- | --- | --- |");
    for (const r of d.rows) {
      const refs = r.refs.length === 0 ? "" : r.refs.map(cell).join("<br>");
      out.push(`| ${r.id} | ${cell(r.text)} | ${checkKindsLabel(r.kinds)} | ${refs} | ${VERDICT_MARKS[r.verdict].trim()} ${cell(verdictLabel(r))} |`);
    }
    out.push("");
  }
  if (record.unexpected.count > 0) {
    out.push(`ID に結びつかないテストの失敗: ${record.unexpected.count} 件${record.unexpected.names.length > 0 ? ` (${record.unexpected.names.map(cell).join(" / ")})` : ""}`, "");
  }
  if (record.codeChanged.length > 0) {
    out.push(`テストの段ですが、テスト以外のコードも HEAD から変わっていました: ${record.codeChanged.map(cell).join(", ")}`, "");
  }
  return out;
}
