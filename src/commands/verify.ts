/**
 * tazuna verify — PC ごとの設定に書いた検証 (ビルド・単体テスト・E2E など) を順に走らせ、結果を記録する (v0.30.0)。
 * watch の画面では v を打って Enter。
 *
 * 1. 走らせる前に、ビルド・テストの定義を変える変更 (core/verify-gate.ts) を抜き出して差分を見せ、人が y で OK するまで
 *    走らせない (同じ中身で前に OK したものは聞き直さない)
 * 2. 手順を順に走らせる。どれかが失敗したら、後の手順は走らせず、失敗の文面を伏せてクリップボードへ入れる
 *    (tazuna build と同じ往復)。すべて通ったときも短い報告をクリップボードへ入れる
 * 3. 走らせる前のファイルの指紋と結果を .tazuna/reports/ に記録し、人が読むレポート (.md) を書く。
 *    tazuna commit (と git.commitEachApply) は、検証したときと同じ中身ならコミットの末尾に Tazuna-Verified: を書く
 *
 * 手順は PC ごとの設定にだけ書ける (core/verify-config.ts)。設定が無ければ、.sln / .vbproj / .csproj が見つかる所では
 * ビルドだけを行う
 *
 * 開発の流れ (v0.33.0): 前提を承認した設計書があれば、テストの結果を業務ルール・場面の ID ごとにまとめる
 * (core/flow-results.ts)。テストの段では、新しいテストが今のコードで落ちるのが正しい結果なので、失敗扱いの文面
 * (実装を直す依頼) はコピーせず、落ちなかった ID だけを AI に見直してもらう。実装の段の失敗の文面には、承認した
 * テストを変えない注意を足す
 */
import { commentStats, describeCommentStats, type CommentStats } from "../core/comment-check.ts";
import {
  changedLineCoverage,
  describeCoverage,
  parseCoverage,
  resolveCoverage,
  type CoverageEntry,
  type CoverageRecord,
  type CoverageSource,
} from "../core/coverage.ts";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { TOOL_NAME } from "../brand.ts";
import { invalidPathReason } from "../core/applier.ts";
import { buildCommitMessage } from "../core/commit-message.ts";
import { maskCredentials } from "../core/mask.ts";
import {
  DEFAULT_STEP_TIMEOUT_SEC,
  describeStepCommand,
  parseVerifyConfig,
  selectSteps,
  type VerifyStep,
} from "../core/verify-config.ts";
import { classifyStagePath } from "../core/flow-gate.ts";
import {
  buildFlowVerify,
  buildRedCheckText,
  describeFlowVerify,
  isRelevantCase,
  passedApprovedTests,
  stageFailureNote,
  summarizeFlow,
  type FlowVerifyRecord,
  type FlowVerifySummary,
  type StepView,
} from "../core/flow-results.ts";
import { decodeForDisplay, isDefinitionFile, renderUnifiedDiff } from "../core/verify-gate.ts";
import {
  buildReportMarkdown,
  buildStepFailureText,
  buildSuccessText,
  FAILURE_REQUEST,
  formatDuration,
  RECORD_FORMAT,
  recordOutcome,
  type DefinitionApproval,
  type ReviewedFlag,
  type ReviewRecord,
  type StepRecord,
  TESTS_STAGE_FAILURE_REQUEST,
  type VerifyRecord,
} from "../core/verify-report.ts";
import {
  describeFlag,
  describeFlagLine,
  findReviewFlags,
  isCodeFile,
  isTestPath,
  NO_REVIEW_RULES,
  uncoveredFlags,
  parseReviewRules,
  type ReviewFlag,
  type ReviewInput,
  type ReviewRules,
} from "../core/verify-flags.ts";
import { describeCounts, parseTestResults } from "../core/verify-results.ts";
import { writeClipboardSync, type ClipboardResult } from "../infra/clipboard.ts";
import { loadConfig, readGlobalVerify } from "../infra/config.ts";
import { isInsideRoot, sha256 } from "../infra/files.ts";
import { gitUserName, headBlob } from "../infra/git.ts";
import { historyRoot, listHistoryIds, readManifest } from "../infra/history.ts";
import { confirm as confirmOnTerminal } from "../infra/prompt.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import {
  addApprovals,
  createReportId,
  fingerprintFile,
  latestVerifyRecord,
  lineChanges,
  readApprovals,
  takeSnapshot,
  writeVerifyRecord,
  type Snapshot,
  type StoredApproval,
} from "../infra/verify.ts";
import { resolveStepCommand, runProcess } from "../infra/verify-process.ts";
import { locateMsbuild, msbuildArgs, runVswhere } from "../pack/msbuildRunner.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { composeBuildErrorReport } from "./build.ts";
import { savedSummary } from "./commit-apply.ts";
import { flowVerifyInputs } from "./flow.ts";
import { findTargetQuietly, isFilePath, readSourceTextFile, resolveTargetAndRoot } from "./pack-io.ts";
import { readConfigFile } from "../pack/slnmixConfig.ts";
import { globMatches, normalizeGlobPath } from "../pack/globMatcher.ts";
import { pathKey } from "./verify-record.ts";

function toolVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
    return `${TOOL_NAME} ${(JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version}`;
  } catch {
    return TOOL_NAME;
  }
}

/** 失敗の文面に載せる出力の末尾の行数 */
const FAILURE_TAIL_LINES = 80;
/** 結果のファイルの大きさの上限 */
const RESULTS_MAX_BYTES = 64 * 1024 * 1024;
/** 結果のファイルの更新時刻が手順の開始より前でもよい幅 (ファイルの時刻の丸め) */
const RESULTS_CLOCK_SLACK_MS = 2000;

export type StepsLookup =
  | { kind: "steps"; steps: VerifyStep[]; source: string }
  | { kind: "none"; lines: string[] }
  | { kind: "error"; message: string };

const BUILD_ONLY: VerifyStep = {
  kind: "msbuild",
  name: "ビルド",
  key: "build",
  timeoutSec: DEFAULT_STEP_TIMEOUT_SEC,
  configuration: null,
  msbuild: null,
};

/** このリポジトリで走らせる手順 */
export function loadVerifySteps(root: string, rootOption: string | undefined): StepsLookup {
  let read: ReturnType<typeof readGlobalVerify>;
  try {
    read = readGlobalVerify(root);
  } catch (e) {
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
  const parsed = parseVerifyConfig(read.raw);
  if (!parsed.ok) return { kind: "error", message: `${parsed.message} (${read.path})` };
  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    // そのまま比べる
  }
  if (parsed.config !== null) {
    const selected = selectSteps(parsed.config, [root, realRoot], process.platform);
    if (selected.steps.length > 0) {
      return {
        kind: "steps",
        steps: selected.steps,
        source: `PC ごとの設定 ${read.path}${selected.project === null ? "" : ` (${selected.project} の手順)`}`,
      };
    }
  }
  const hasTarget = findTargetQuietly(rootOption === undefined ? undefined : root) !== undefined;
  if (hasTarget) {
    return {
      kind: "steps",
      steps: [BUILD_ONLY],
      source:
        parsed.config === null
          ? `検証の設定が無いため、ビルドだけを行います (テストも走らせるときは ${read.path} の verify に書きます)`
          : `PC ごとの設定にこのリポジトリの手順が無いため、ビルドだけを行います (${read.path})`,
    };
  }
  return {
    kind: "none",
    lines: [
      `検証の手順がありません。PC ごとの設定 ${read.path} に、走らせる検証を書いてください。例:`,
      "  {",
      '    "verify": {',
      '      "steps": [',
      '        { "name": "単体テスト", "key": "test", "command": "npm", "args": ["test"], "results": "test-results/junit.xml" }',
      "      ]",
      "    }",
      "  }",
      "リポジトリの設定 (tazuna.config.json・.tazuna/config.json) には書けません (changes.md で書き換えられる場所に、走らせるコマンドを置かないため)",
      '変えた行がテストで動いたかも見るときは、テストのツールが書くカバレッジのファイルを "coverage": "coverage/lcov.info" のように足します (docs/WORKFLOW.md)',
    ],
  };
}

// ---- 走らせる前の確認 ----

interface GateItem {
  path: string;
  /** いまの中身の指紋 (消したなら null) */
  sha256: string | null;
  /** 比べる元の中身 (新しく作ったなら null) */
  base: Uint8Array | null;
  baseLabel: string;
  /** 同じ中身で前に OK したもの */
  earlier: StoredApproval | null;
}

/** 手順の引数・コマンドが指すルートの中のファイル (それを変える変更も定義の変更とみなす) */
function referencedPaths(root: string, steps: readonly VerifyStep[]): Set<string> {
  const found = new Set<string>();
  const addIfInside = (base: string, value: string): void => {
    if (value === "" || value.startsWith("-")) return;
    const abs = isAbsolute(value) ? value : resolve(base, value);
    const rel = relative(root, abs);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;
    found.add(pathKey(rel.split("\\").join("/")));
  };
  for (const step of steps) {
    if (step.kind !== "command") continue;
    const cwd = resolve(root, step.cwd);
    if (isAbsolute(step.command)) addIfInside(cwd, step.command);
    for (const arg of step.args) {
      addIfInside(cwd, arg);
      const eq = arg.indexOf("=");
      if (arg.startsWith("-") && eq !== -1) addIfInside(cwd, arg.slice(eq + 1));
    }
  }
  return found;
}

/**
 * 定義の変更。HEAD との差のある定義のファイルと、前の検証の後の適用で書いた定義のファイル (git.commitEachApply で
 * 検証の前にコミットされたものも見落とさないため)。比べる元は、前の検証の後で最初にそのファイルを書いた適用の前の中身
 * (履歴の before/)、無ければ HEAD
 */
function collectGate(root: string, snapshot: Snapshot | null, steps: readonly VerifyStep[], last: VerifyRecord | null): GateItem[] {
  const referenced = referencedPaths(root, steps);
  const isDefinition = (path: string): boolean => isDefinitionFile(path) || referenced.has(pathKey(path));
  const items = new Map<string, { path: string; base: Uint8Array | null; baseLabel: string }>();

  // 前の検証の後に当てた適用 (古い順。最初に書いたものの前の中身を元にする)。記録が無ければ、git が無いときだけ全部
  const since = last?.startedAt ?? (snapshot === null ? "" : null);
  if (since !== null) {
    for (const id of listHistoryIds(root)) {
      let manifest: ReturnType<typeof readManifest>;
      try {
        manifest = readManifest(root, id);
      } catch {
        continue;
      }
      if (manifest === null || typeof manifest !== "object" || !Array.isArray(manifest.files)) continue;
      if (typeof manifest.appliedAt !== "string" || manifest.appliedAt <= since || manifest.undoneAt !== undefined) continue;
      for (const f of manifest.files) {
        if (f?.applied !== true || typeof f.path !== "string" || invalidPathReason(f.path) !== null) continue;
        if (!isDefinition(f.path) || items.has(pathKey(f.path))) continue;
        let base: Uint8Array | null = null;
        if (f.beforeSha256 !== null) {
          try {
            base = readFileSync(join(historyRoot(root), id, "before", f.path));
          } catch {
            continue; // 前の中身が無ければ HEAD と比べる (下)
          }
        }
        items.set(pathKey(f.path), { path: f.path, base, baseLabel: `履歴 ${id} で当てる前との差` });
      }
    }
  }
  for (const f of snapshot?.files ?? []) {
    if (!isDefinition(f.path) || items.has(pathKey(f.path))) continue;
    items.set(pathKey(f.path), { path: f.path, base: headBlob(root, f.path), baseLabel: "HEAD との差" });
  }

  const approvals = readApprovals(root);
  const result: GateItem[] = [];
  for (const item of items.values()) {
    const current = fingerprintFile(root, item.path);
    const baseSha = item.base === null ? null : sha256(item.base);
    if (current === baseSha) continue; // 当てた後に元に戻したもの
    const earlier =
      approvals.findLast((a) => a.kind === undefined && pathKey(a.path) === pathKey(item.path) && a.sha256 === current) ?? null;
    result.push({ ...item, sha256: current, earlier });
  }
  return result.sort((a, b) => (a.path < b.path ? -1 : 1));
}

function printGateItem(root: string, item: GateItem): void {
  out("");
  outEmphasis(`━━ ビルド・テストの定義の変更: ${item.path} (${item.baseLabel})`);
  if (item.sha256 === null) {
    out("  (このファイルは消されています)");
  } else if (item.base === null) {
    out("  (新しく作られたファイルです)");
  }
  let current: Uint8Array = new Uint8Array();
  if (item.sha256 !== null) {
    try {
      current = readFileSync(join(root, item.path));
    } catch {
      current = new Uint8Array();
    }
  }
  const before = decodeForDisplay(item.base ?? new Uint8Array());
  const after = decodeForDisplay(current);
  if (before === null || after === null) {
    out("  (バイナリのため差分を表示できません。git などで確かめてください)");
    return;
  }
  for (const line of renderUnifiedDiff(before, after)) out(`  ${line}`);
}

// ---- 手順の実行 ----

interface StepRun {
  record: StepRecord;
  /** 失敗したときにクリップボードへ入れる文面 */
  failureText: string | null;
  /** 読んだカバレッジ (手順に coverage があるときだけ) */
  coverage?: StepCoverage;
}

/** 1 つの手順のカバレッジのファイル (v0.38.0) */
interface StepCoverage {
  sources: CoverageSource[];
  reports: Array<{ entries: CoverageEntry[]; cwd: string }>;
  notes: string[];
}

interface StepContext {
  root: string;
  rootOption: string | undefined;
  signal: AbortSignal | undefined;
}

/** 記録・レポート・文面に残すコマンドの行。引数にパスワードを書く手順もあるので、パックと同じ規則で伏せる */
const maskedCommand = (step: VerifyStep): string =>
  maskCredentials(describeStepCommand(step), { vbSource: false, strict: true }).content;

function baseRecord(step: VerifyStep): StepRecord {
  return {
    name: step.name,
    key: step.key,
    kind: step.kind,
    command: maskedCommand(step),
    status: "not-run",
    exitCode: null,
    durationMs: 0,
    tests: null,
    notes: [],
  };
}

function statusOf(r: { aborted: boolean; timedOut: boolean; error: string | null; exitCode: number | null }): StepRecord["status"] {
  if (r.aborted) return "interrupted";
  if (r.timedOut) return "timeout";
  if (r.error !== null) return "error";
  return r.exitCode === 0 ? "passed" : "failed";
}

/** 結果のファイルを読み、件数を記録に入れる (この手順が書いたものだけを読む) */
/**
 * 結果のファイルの置き場が無ければ作る (node --test の junit の reporter は、置き場が無いと書けずに止まる)。
 * ルートの外 (symlink のディレクトリ経由を含む) には作らない。作れなければ、従来どおり結果のファイルが無いと知らせる
 */
function ensureResultsDirectory(root: string, results: string): void {
  const dir = dirname(resolve(root, results));
  if (!isInsideRoot(root, join(dir, "x"))) return;
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // 下の readResults が「結果のファイルがありません」と残す
  }
}

function readResults(root: string, results: string, startedAt: number, record: StepRecord): void {
  const abs = resolve(root, results);
  if (!isInsideRoot(root, abs)) {
    record.notes.push(`結果のファイル ${results} がルートの外を指しているため読んでいません`);
    return;
  }
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(abs);
  } catch {
    record.notes.push(`結果のファイル ${results} がありません (件数は数えていません)`);
    return;
  }
  if (!st.isFile()) {
    record.notes.push(`結果のファイル ${results} が通常のファイルではないため読んでいません`);
    return;
  }
  if (st.mtimeMs < startedAt - RESULTS_CLOCK_SLACK_MS) {
    record.notes.push(`結果のファイル ${results} はこの検証より前に書かれたものです (読んでいません)`);
    return;
  }
  if (st.size > RESULTS_MAX_BYTES) {
    record.notes.push(`結果のファイル ${results} が大きすぎるため読んでいません`);
    return;
  }
  const parsed = parseTestResults(readFileSync(abs, "utf8"));
  if (!parsed.ok) {
    record.notes.push(`結果のファイル ${results} を読めませんでした (${parsed.message})`);
    return;
  }
  // テスト 1 件ずつは、業務ルール・場面の ID の付いたものと、テストのファイルごとの失敗だけを残す (記録を大きくしない)
  record.tests = { ...parsed.counts, cases: (parsed.counts.cases ?? []).filter((c) => isRelevantCase(c, isTestPath)) };
  if (parsed.counts.failed > 0 && record.status === "passed") {
    record.status = "failed";
    record.notes.push(`終了コードは 0 ですが、結果のファイルに失敗が ${parsed.counts.failed} 件あります`);
  }
  if (parsed.counts.total - parsed.counts.skipped === 0) {
    record.notes.push("テストが 1 件も走っていません");
  }
}

async function runCommandStep(step: VerifyStep & { kind: "command" }, ctx: StepContext): Promise<StepRun> {
  const record = baseRecord(step);
  const resolved = resolveStepCommand(step.command, {
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    isFile: isFilePath,
    readText: (p) => {
      try {
        return readFileSync(p, "utf8");
      } catch {
        return undefined;
      }
    },
  });
  const fail = (message: string): StepRun => {
    record.status = "error";
    record.notes.push(message);
    return { record, failureText: buildStepFailureText(record, []) };
  };
  if (!resolved.ok) return fail(resolved.message);
  const cwd = resolve(ctx.root, step.cwd);
  let cwdIsDir = false;
  try {
    cwdIsDir = statSync(cwd).isDirectory();
  } catch {
    cwdIsDir = false;
  }
  if (!cwdIsDir || !isInsideRoot(ctx.root, join(cwd, "x"))) return fail(`実行する場所 (cwd) ${step.cwd} がルートの中のフォルダではありません`);
  if (resolved.via !== null) out(`(${resolved.via} の中の ${resolved.prefixArgs[0] ?? ""} を node で起動します)`);
  if (step.results !== null) ensureResultsDirectory(ctx.root, step.results);
  // node --test の lcov の reporter も、置き場が無いと書けない (`*` を含むものはツールが作る)
  for (const c of step.coverage) if (!hasGlob(c)) ensureResultsDirectory(ctx.root, c);
  const startedAt = Date.now();
  const run = await runProcess(resolved.file, [...resolved.prefixArgs, ...step.args], {
    cwd,
    env: { ...process.env, ...step.env },
    timeoutMs: step.timeoutSec * 1000,
    onLine: (line) => out(line),
    ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
  });
  record.durationMs = Date.now() - startedAt;
  record.exitCode = run.exitCode;
  record.status = statusOf(run);
  if (run.error !== null) record.notes.push(run.error);
  if (run.timedOut) record.notes.push(`${step.timeoutSec} 秒を超えたため止めました`);
  if (step.results !== null && (record.status === "passed" || record.status === "failed")) {
    readResults(ctx.root, step.results, startedAt, record);
  }
  const failureText =
    record.status === "passed" || record.status === "interrupted" ? null : buildStepFailureText(record, run.tail.slice(-FAILURE_TAIL_LINES));
  const coverage = step.coverage.length > 0 && record.status === "passed" ? readCoverageFiles(ctx.root, step, startedAt) : undefined;
  return { record, failureText, ...(coverage !== undefined ? { coverage } : {}) };
}

// ---- カバレッジのファイル (v0.38.0) ----

/** カバレッジのファイルの指定の数の上限 (`*` で見つけたもの) */
const COVERAGE_FILES_MAX = 20;
/** `*` を含む指定で見るフォルダの深さと数の上限 */
const COVERAGE_WALK_DEPTH = 8;
const COVERAGE_WALK_ENTRIES = 5000;

const hasGlob = (p: string): boolean => /[*?{]/.test(p);

/** `*` を含む指定に当たるファイル (ルートからの相対)。最初の `*` より前のフォルダの中だけを見る。symlink はたどらない */
function expandCoverageGlob(root: string, pattern: string): string[] {
  const normalized = normalizeGlobPath(pattern);
  const segments = normalized.split("/");
  const firstGlob = segments.findIndex((s) => hasGlob(s));
  const baseRel = segments.slice(0, firstGlob).join("/");
  const found: string[] = [];
  let seen = 0;
  const walk = (rel: string, depth: number): void => {
    if (depth > COVERAGE_WALK_DEPTH || found.length >= COVERAGE_FILES_MAX) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > COVERAGE_WALK_ENTRIES || found.length >= COVERAGE_FILES_MAX) return;
      const childRel = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(childRel, depth + 1);
      else if (e.isFile() && globMatches(normalized, childRel)) found.push(childRel);
    }
  };
  if (!isInsideRoot(root, join(root, baseRel === "" ? "x" : `${baseRel}/x`))) return [];
  walk(baseRel, 0);
  return found.sort();
}

/** 手順のカバレッジのファイルを読む (この手順が書いたものだけ。結果のファイルと同じ決まり) */
function readCoverageFiles(root: string, step: VerifyStep & { kind: "command" }, startedAt: number): StepCoverage {
  const coverage: StepCoverage = { sources: [], reports: [], notes: [] };
  const cwd = step.cwd === "." ? "" : normalizeGlobPath(step.cwd).replace(/\/+$/, "");
  for (const spec of step.coverage) {
    const paths = hasGlob(spec) ? expandCoverageGlob(root, spec) : [normalizeGlobPath(spec)];
    if (paths.length === 0) coverage.notes.push(`${step.name}: カバレッジのファイル ${spec} に当たるファイルがありません`);
    for (const rel of paths) {
      const abs = resolve(root, rel);
      const note = (why: string): void => {
        coverage.notes.push(`${step.name}: カバレッジのファイル ${rel} ${why}`);
      };
      if (!isInsideRoot(root, abs)) {
        note("がルートの外を指しているため読んでいません");
        continue;
      }
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(abs);
      } catch {
        if (!hasGlob(spec)) note("がありません");
        continue;
      }
      if (!st.isFile()) {
        note("が通常のファイルではないため読んでいません");
        continue;
      }
      if (st.mtimeMs < startedAt - RESULTS_CLOCK_SLACK_MS) {
        // `*` の指定では、前の回のもの (coverlet の TestResults/<GUID>/ など) は黙って読まない
        if (!hasGlob(spec)) note("はこの検証より前に書かれたものです (読んでいません)");
        continue;
      }
      if (st.size > RESULTS_MAX_BYTES) {
        note("が大きすぎるため読んでいません");
        continue;
      }
      let parsed: ReturnType<typeof parseCoverage>;
      try {
        parsed = parseCoverage(readFileSync(abs, "utf8"));
      } catch (e) {
        parsed = { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
      if (!parsed.ok) {
        note(`を読めませんでした (${parsed.message})`);
        coverage.sources.push({ step: step.name, path: rel, format: null, entries: 0 });
        continue;
      }
      coverage.sources.push({ step: step.name, path: rel, format: parsed.format, entries: parsed.entries.length });
      coverage.reports.push({ entries: parsed.entries, cwd });
    }
  }
  if (coverage.sources.length === 0 && coverage.notes.length === 0) coverage.notes.push(`${step.name}: カバレッジのファイルが見つかりません`);
  return coverage;
}

async function runMsbuildStep(step: VerifyStep & { kind: "msbuild" }, ctx: StepContext): Promise<StepRun> {
  const record = baseRecord(step);
  const fail = (message: string): StepRun => {
    record.status = "error";
    record.notes.push(message);
    return { record, failureText: buildStepFailureText(record, []) };
  };
  const target = resolveTargetAndRoot(ctx.rootOption === undefined ? undefined : ctx.root, ctx.rootOption, { legacyPaths: false });
  if (target.kind === "error") return fail(target.message);
  if (target.targetPath === undefined) {
    return fail('kind: "generic" の構成では builtin の msbuild は使えません (そのプロジェクトのビルドのコマンドを command に書いてください)');
  }
  const located = locateMsbuild(step.msbuild ?? undefined, {
    platform: process.platform,
    env: process.env,
    isFile: isFilePath,
    runVswhere,
  });
  if (located.kind === "error") return fail(located.message);
  out(`MSBuild: ${located.path} (${located.source})`);
  const tempDir = mkdtempSync(join(tmpdir(), `${TOOL_NAME}-verify-`));
  try {
    const logFile = join(tempDir, "errors.log");
    const startedAt = Date.now();
    const run = await runProcess(located.path, msbuildArgs(target.targetPath, { configuration: step.configuration ?? undefined, logFile }), {
      cwd: target.rootDir,
      env: process.env,
      timeoutMs: step.timeoutSec * 1000,
      onLine: (line) => out(line),
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
    });
    record.durationMs = Date.now() - startedAt;
    record.exitCode = run.exitCode;
    record.status = statusOf(run);
    if (run.error !== null) record.notes.push(run.error);
    if (run.timedOut) record.notes.push(`${step.timeoutSec} 秒を超えたため止めました`);
    if (record.status !== "failed") {
      return {
        record,
        failureText: record.status === "passed" || record.status === "interrupted" ? null : buildStepFailureText(record, run.tail.slice(-FAILURE_TAIL_LINES)),
      };
    }
    const log = existsSync(logFile) ? decodeSourceBuffer(readFileSync(logFile)) : "";
    const composed = composeBuildErrorReport(target.rootDir, log, { mask: { strict: true }, respectGitignore: true });
    if (composed !== null) record.notes.push(`${composed.count}を失敗の文面に入れました`);
    return { record, failureText: composed?.report ?? buildStepFailureText(record, run.tail.slice(-FAILURE_TAIL_LINES)) };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function stepResultLine(r: StepRecord): string {
  const counts = r.tests === null ? "" : ` ${describeCounts(r.tests)}`;
  switch (r.status) {
    case "passed":
      return `✓ ${r.name}: OK${counts} (${formatDuration(r.durationMs)})`;
    case "interrupted":
      return `– ${r.name}: 中断しました`;
    case "timeout":
      return `✗ ${r.name}: 時間切れ (${formatDuration(r.durationMs)})`;
    case "error":
      return `✗ ${r.name}: 起動できませんでした (${r.notes[0] ?? ""})`;
    default:
      return `✗ ${r.name}: NG${r.exitCode !== null && r.exitCode !== 0 ? ` (終了コード ${r.exitCode})` : ""}${counts}`;
  }
}

/** 直近の適用 (巻き戻していない、書き込んだもの) の履歴 ID と件名 */
function latestApply(root: string): VerifyRecord["history"] {
  for (const id of listHistoryIds(root).reverse()) {
    try {
      const m = readManifest(root, id);
      if (m === null || typeof m !== "object" || !Array.isArray(m.files) || m.undoneAt !== undefined) continue;
      const files = m.files.filter((f) => f?.applied === true).length;
      if (files === 0) continue;
      return { id, subject: buildCommitMessage(savedSummary(root, id), id, files).subject };
    } catch {
      continue;
    }
  }
  return null;
}

// ---- 検証の後の人の確認 ----

/** 印を見るファイルの大きさの上限 (差分を取るため) */
const REVIEW_FILE_MAX_BYTES = 1024 * 1024;

/** リポジトリの設定 (tazuna.config.json) の review。チームで共有する規則なのでリポジトリに置く (変えると定義の変更として走らせる前に見せる) */
function readReviewRules(root: string): { rules: ReviewRules; note: string | null } {
  const found = readConfigFile(root, { readTextFile: readSourceTextFile });
  if (found.kind !== "found") return { rules: NO_REVIEW_RULES, note: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(found.text.replace(/^\uFEFF/, ""));
  } catch {
    return { rules: NO_REVIEW_RULES, note: `${found.name} を JSON として読めないため、review の規則は使っていません` };
  }
  const raw = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["review"] : undefined;
  const result = parseReviewRules(raw);
  return { rules: result.rules, note: result.message === null ? null : `${found.name} の ${result.message} (review の規則は使っていません)` };
}

/** 検証したファイルの変更前 (HEAD) と変更後の中身 */
function reviewInputs(root: string, snapshot: Snapshot): { inputs: ReviewInput[]; notes: string[] } {
  const inputs: ReviewInput[] = [];
  const skipped: string[] = [];
  for (const f of snapshot.files) {
    const base = headBlob(root, f.path);
    let current: Uint8Array | null = null;
    if (f.sha256 !== null && f.sha256 !== "directory" && !f.sha256.startsWith("link:")) {
      try {
        current = readFileSync(join(root, f.path));
      } catch {
        current = null;
      }
    }
    if ((base?.length ?? 0) > REVIEW_FILE_MAX_BYTES || (current?.length ?? 0) > REVIEW_FILE_MAX_BYTES) {
      skipped.push(f.path);
      continue;
    }
    const before = base === null ? null : decodeForDisplay(base);
    const after = current === null ? null : decodeForDisplay(current);
    // バイナリ (読めない側がある) は見ない。消したテストのファイルは before だけで分かる
    if ((base !== null && before === null) || (current !== null && after === null)) continue;
    inputs.push({ path: f.path, before, after });
  }
  return {
    inputs,
    notes: skipped.length === 0 ? [] : [`大きいため印を見ていないファイル (1 MiB 超): ${skipped.join("、")}`],
  };
}

const maskLine = (text: string): string => maskCredentials(text, { vbSource: false, strict: true }).content;

/** 変更に付けた印と、同じ中身の前の承認 */
function findFlags(
  root: string,
  snapshot: Snapshot,
  steps: readonly VerifyStep[],
): { review: ReviewRecord; comments: CommentStats; inputs: ReviewInput[] } {
  const { rules, note } = readReviewRules(root);
  const { inputs, notes } = reviewInputs(root, snapshot);
  // 足したコメントの割合 (手順文の効き目を見る材料。止めない)
  const comments = commentStats(inputs);
  if (note !== null) notes.unshift(note);
  const hasTestSuite = steps.some((s) => s.kind === "command" && s.results !== null);
  const approvals = readApprovals(root);
  const flags = withEarlierApprovals(findReviewFlags(inputs, rules, { hasTestSuite, maskLine }), approvals);
  return { review: { flags, notes }, comments, inputs };
}

/** 同じ中身を前に承認した印には、その承認を付ける */
function withEarlierApprovals(flags: readonly ReviewFlag[], approvals: readonly StoredApproval[]): ReviewedFlag[] {
  return flags.map((f) => {
    const earlier = approvals.findLast((a) => a.kind === "review" && a.sha256 === f.sha256) ?? null;
    return { ...f, approval: earlier === null ? null : { by: earlier.by, at: earlier.at, earlier: true } };
  });
}

/**
 * 変えた行がテストで動いたか (v0.38.0)。HEAD から変えたコードのファイル (テスト・結果やカバレッジのファイルを除く) の
 * 足した・変えた行を、手順が書いたカバレッジと突き合わせる
 */
function measureChangedLines(root: string, inputs: readonly ReviewInput[], runs: readonly StepCoverage[], skip: ReadonlySet<string>): CoverageRecord {
  const code = inputs.filter((i) => i.after !== null && isCodeFile(i.path) && !skip.has(pathKey(i.path)));
  const roots = [root];
  try {
    const real = realpathSync(root);
    if (real !== root) roots.push(real);
  } catch {
    // ルートはある
  }
  const resolved = resolveCoverage(
    runs.flatMap((r) => r.reports),
    code.map((c) => c.path),
    { roots, platform: process.platform },
  );
  return {
    sources: runs.flatMap((r) => r.sources),
    notes: runs.flatMap((r) => r.notes),
    files: changedLineCoverage(code, resolved, maskLine),
  };
}

/**
 * 走らせる前に見せる印 (PC の外へ出る・消す操作)。テストから呼ばれると、走らせた時点でこの PC で動くため
 * (定義の変更と同じ扱い)。ほかの印 (DB への書き込みはテスト用の DB で確かめるのが検証の目的) は通った後に見せる
 */
const isRunGateFlag = (f: ReviewedFlag): boolean => f.kind === "ops";

function printFlag(f: ReviewedFlag): void {
  out("");
  out(`● ${describeFlag(f)}`);
  for (const l of f.lines) out(`    ${describeFlagLine(l)}`);
  if (f.more > 0) out(`    … (ほか ${f.more} 行。git diff などで確かめてください)`);
}

const approveAll = (flags: readonly ReviewedFlag[], asked: readonly ReviewedFlag[], by: string, at: string): ReviewedFlag[] =>
  flags.map((f) => (asked.includes(f) ? { ...f, approval: { by, at, earlier: false } } : f));

/**
 * 検証が通った後、人が確かめる所を見せて承認を聞く。同じ中身を前に承認したもの・走らせる前に承認したものは聞き直さない。
 * 承認しなければ「未承認」のまま記録する (コミットには Tazuna-Approved: pending が残る)
 */
async function reviewAfterRun(
  root: string,
  review: ReviewRecord,
  confirm: VerifyOptions["confirm"],
  approvedBy: string,
): Promise<ReviewRecord> {
  const { flags, notes } = review;
  const asking = flags.filter((f) => f.approval === null);
  if (flags.length === 0) {
    out("");
    out("人の確認が必要な変更はありません (テストを弱める変更・DB への書き込み・外へ出る / 消す操作・review の設定の所)");
    return review;
  }
  const done = flags.length - asking.length;
  out("");
  outEmphasis(`━━ 人の確認が必要な変更: ${flags.length} か所${done > 0 ? ` (うち ${done} か所は承認済み)` : ""}`);
  for (const f of asking) printFlag(f);
  if (asking.length === 0) return review;
  if (asking.some((f) => f.kind === "uncovered")) {
    out("");
    out(
      "テストで動かなかった変えた行: 業務ルール・場面に無い振る舞いなら、AI チャットに消してもらうか、業務ルール・場面を足して" +
        "テストを書いてもらいます。エラー処理など、テストで通さなくてよい行なら承認します",
    );
  }
  out("");
  const ok = await confirm(`上の ${asking.length} か所を確かめましたか? 問題がなければ承認として記録します`, "approve");
  if (!ok) {
    out("要確認のまま記録しました (コミットのメッセージには Tazuna-Approved: pending が残ります)。");
    out(`確かめたら、もう一度 ${TOOL_NAME} verify を走らせて承認できます`);
    return review;
  }
  const at = new Date().toISOString();
  addApprovals(root, asking.map((f) => ({ kind: "review" as const, path: f.path, sha256: f.sha256, by: approvedBy, at })));
  return { flags: approveAll(flags, asking, approvedBy, at), notes };
}

// ---- 全体 ----

export interface VerifyOptions {
  /**
   * 人の確認。"run" は定義の変更を見せた後 (true なら走らせる)、"approve" は検証の後に印の付いた所を見せた後
   * (true なら承認として記録する)
   */
  confirm: (question: string, purpose: "run" | "approve") => Promise<boolean>;
  /** 結果をクリップボードへ入れるか */
  clip: boolean;
  writeClipboard?: (text: string) => ClipboardResult;
  /** 止める合図 (Ctrl+C) */
  signal?: AbortSignal;
  /** 走らせずに、手順と定義の変更だけを見せる */
  dryRun?: boolean;
}

export type VerifyOutcomeKind = "passed" | "failed" | "interrupted" | "declined" | "no-steps" | "error" | "dry-run";

export interface VerifyResult {
  kind: VerifyOutcomeKind;
  /** レポートのパス (ルートからの相対) */
  report: string | null;
  /** クリップボードへ入れたもの (redcheck はテストの段で今のコードで落ちなかった ID の見直しの依頼) */
  copied: "failure" | "success" | "redcheck" | null;
  /** 失敗した手順の名前 */
  failedStep: string | null;
  /** 承認していない人の確認の数 */
  pendingReview: number;
  /** 開発の流れの ID ごとの結果の要約 (前提を承認した設計書が無ければ null) */
  flow: FlowVerifySummary | null;
}

const noRun = (kind: VerifyOutcomeKind): VerifyResult => ({ kind, report: null, copied: null, failedStep: null, pendingReview: 0, flow: null });

/** 記録の手順を、ID ごとの判定に使う形にする */
const stepView = (r: StepRecord): StepView => ({
  status: r.status,
  hasResults: r.tests !== null,
  failed: r.tests?.failed ?? 0,
  cases: r.tests?.cases ?? [],
  failedNames: r.tests?.failedNames ?? [],
});

/** 検証が成功として終わったか (コマンドの終了コード 0)。テストの段では、新しいテストがすべて今のコードで落ちたとき */
export function verifySucceeded(result: VerifyResult): boolean {
  if (result.kind === "dry-run") return true;
  const flow = result.flow;
  if (flow !== null && flow.mode === "tests") {
    if (flow.green.length > 0 || flow.none.length > 0) return false;
    return result.kind === "passed" || flow.expectedRed;
  }
  return result.kind === "passed";
}

export async function runVerify(root: string, rootOption: string | undefined, options: VerifyOptions): Promise<VerifyResult> {
  const lookup = loadVerifySteps(root, rootOption);
  if (lookup.kind === "error") {
    err(`${TOOL_NAME}: ${lookup.message}`);
    return noRun("error");
  }
  if (lookup.kind === "none") {
    for (const line of lookup.lines) out(line);
    return noRun("no-steps");
  }
  const { steps } = lookup;
  try {
    if (readGlobalVerify(root).projectHasVerify) {
      out("(.tazuna/config.json の verify は使いません。手順は PC ごとの設定にだけ書けます)");
    }
  } catch {
    // loadVerifySteps で読めている
  }
  out(`${TOOL_NAME} verify: ${steps.length} つの検証を順に走らせます (${lookup.source})`);
  for (const [i, s] of steps.entries()) out(`  ${i + 1}. ${s.name}  ${describeStepCommand(s)}`);

  const snapshot = takeSnapshot(root);
  if (snapshot === null) {
    out("git のリポジトリではないため、どの状態のコードを検証したかは記録しません (コミットの記録も付きません)");
  } else {
    out(`対象: HEAD ${snapshot.head === null ? "(コミットなし)" : snapshot.head.slice(0, 7)} から変更のある ${snapshot.files.length} ファイル`);
  }
  // 開発の流れ: 前提を承認した設計書があれば、テストの結果を ID ごとにまとめる
  const flowTarget = flowVerifyInputs(root);
  for (const input of flowTarget?.inputs ?? []) {
    out(
      input.stage === "tests"
        ? `開発の流れ: ${input.design} はテストの段です (新しいテストが今のコードで落ちるかを確かめます。落ちるのが正しい結果です)`
        : input.stage === "implement"
          ? `開発の流れ: ${input.design} は実装の段です (承認したテストが通るかを確かめます)`
          : `開発の流れ: ${input.design} のテストは承認の後に変わっています`,
    );
  }

  // 1. 走らせる前の確認
  const last = latestVerifyRecord(root);
  const gate = collectGate(root, snapshot, steps, last);
  const asking = gate.filter((g) => g.earlier === null);
  const reused = gate.filter((g) => g.earlier !== null);
  if (reused.length > 0) {
    out(`ビルド・テストの定義の変更 ${reused.length} ファイルは、前の検証で同じ中身を確かめ済みです: ${reused.map((g) => g.path).join("、")}`);
  }
  for (const item of asking) printGateItem(root, item);
  // 印 (走らせる前に見せるのは外へ出る・消す操作だけ。ほかは通った後)
  const found = snapshot === null ? null : findFlags(root, snapshot, steps);
  let review: ReviewRecord | null = found?.review ?? null;
  const coverageRuns: StepCoverage[] = [];
  const comments = found?.comments ?? null;
  const askingFlags = (review?.flags ?? []).filter((f) => isRunGateFlag(f) && f.approval === null);
  if (askingFlags.length > 0) {
    out("");
    outEmphasis(`━━ PC の外へ出る・消す操作の追加: ${askingFlags.length} か所 (テストから呼ばれると、走らせた時点で動きます)`);
    for (const f of askingFlags) printFlag(f);
  }
  const gateLabel = [
    ...(asking.length > 0 ? [`定義の変更 ${asking.length} ファイル`] : []),
    ...(askingFlags.length > 0 ? [`外へ出る・消す操作 ${askingFlags.length} か所`] : []),
  ].join("・");
  if (options.dryRun === true) {
    out("");
    out(gateLabel === "" ? "dry-run: 走らせる前に確かめるものはありません (何も走らせていません)" : `dry-run: 走らせる前に上の ${gateLabel} を確かめてもらいます (何も走らせていません)`);
    return noRun("dry-run");
  }
  const now = new Date();
  const approvedBy = gitUserName(root) ?? (() => {
    try {
      return userInfo().username;
    } catch {
      return "(不明)";
    }
  })();
  if (gateLabel !== "") {
    out("");
    if (asking.length > 0) {
      out("上の定義の変更は、ビルド・テストの定義 (走らせる中身や、通ったかどうかの決め方) を変えます。走らせるとこの PC で動きます。");
    }
    const ok = await options.confirm(`差分を確かめ、問題がなければ検証を走らせます (${gateLabel})。走らせますか?`, "run");
    if (!ok) {
      out("走らせていません。心当たりのない変更なら、AI チャットに理由を聞くか、git で元に戻してください");
      return noRun("declined");
    }
    const at = now.toISOString();
    addApprovals(root, [
      ...asking.map((g) => ({ path: g.path, sha256: g.sha256, by: approvedBy, at })),
      ...askingFlags.map((f) => ({ kind: "review" as const, path: f.path, sha256: f.sha256, by: approvedBy, at })),
    ]);
    if (review !== null) review = { ...review, flags: approveAll(review.flags, askingFlags, approvedBy, at) };
  }
  const definitions: DefinitionApproval[] = gate.map((g) => ({
    path: g.path,
    sha256: g.sha256,
    by: g.earlier?.by ?? approvedBy,
    at: g.earlier?.at ?? now.toISOString(),
    earlier: g.earlier !== null,
  }));

  // 2. 手順を順に走らせる
  const startedAt = new Date();
  const ctx: StepContext = { root, rootOption, signal: options.signal };
  const records: StepRecord[] = [];
  let failureText: string | null = null;
  let stopped = false;
  for (const [i, step] of steps.entries()) {
    if (stopped || options.signal?.aborted === true) {
      records.push(baseRecord(step));
      continue;
    }
    out("");
    outEmphasis(`━━ [${i + 1}/${steps.length}] ${step.name} (${describeStepCommand(step)})`);
    const run = step.kind === "msbuild" ? await runMsbuildStep(step, ctx) : await runCommandStep(step, ctx);
    records.push(run.record);
    if (run.coverage !== undefined) coverageRuns.push(run.coverage);
    out("");
    out(stepResultLine(run.record));
    for (const note of run.record.notes) out(`  ${note}`);
    if (run.record.status !== "passed") {
      stopped = true;
      failureText = run.failureText;
    }
  }
  const finishedAt = new Date();
  const outcome = recordOutcome(records);

  // 開発の流れの ID ごとの結果
  let flow: FlowVerifyRecord | null = null;
  if (flowTarget !== null) {
    const resultsPaths = new Set(steps.flatMap((s) => (s.kind === "command" && s.results !== null ? [pathKey(s.results)] : [])));
    const codeChanged = flowTarget.inputs.some((i) => i.stage === "tests")
      ? (snapshot?.files ?? [])
          .filter((f) => !resultsPaths.has(pathKey(f.path)) && classifyStagePath(f.path, flowTarget.docs) === "code")
          .map((f) => f.path)
      : [];
    flow = buildFlowVerify(flowTarget.inputs, records.map(stepView), codeChanged);
    out("");
    for (const line of describeFlowVerify(flow)) out(line);
    // 実装の段で承認したテストが通ったなら、コードの変更はそのテストで確かめている (テストは前の段で承認したので、
    // 同じコミットで変わらないのが正しい)。「テストの無い変更」の印は付けない
    const passed = passedApprovedTests(flow);
    if (review !== null && passed.length > 0 && review.flags.some((f) => f.kind === "untested")) {
      review = {
        flags: review.flags.filter((f) => f.kind !== "untested"),
        notes: [
          ...review.notes,
          `テストの無い変更の印は付けていません (開発の流れの実装の段で、承認したテストが通ったため: ${passed.map((p) => `${p.design} の ID ${p.ok}`).join("、")})`,
        ],
      };
    }
  }

  // 変えた行がテストで動いたか (すべての手順が通り、手順に coverage があるときだけ)
  let coverage: CoverageRecord | null = null;
  if (outcome === "passed" && found !== null && review !== null && steps.some((s) => s.kind === "command" && s.coverage.length > 0)) {
    const skip = new Set(
      steps.flatMap((s) => (s.kind === "command" ? [...(s.results !== null ? [s.results] : []), ...s.coverage.filter((c) => !hasGlob(c))] : [])).map((p) => pathKey(p)),
    );
    coverage = measureChangedLines(root, found.inputs, coverageRuns, skip);
    out("");
    out(`変えた行とテスト: ${describeCoverage(coverage)}`);
    for (const n of coverage.notes) out(`  ${n}`);
    const uncovered = withEarlierApprovals(uncoveredFlags(coverage.files), readApprovals(root));
    let notes = review.notes;
    let flags = review.flags;
    // すべての変えたコードのファイルを測れたなら、「テストの無い変更」(テストのファイルを変えたか) より細かく分かる
    if (flags.some((f) => f.kind === "untested") && coverage.files.length > 0 && !coverage.files.some((f) => f.state === "unmeasured")) {
      flags = flags.filter((f) => f.kind !== "untested");
      notes = [...notes, "テストの無い変更の印は付けていません (変えた行がテストで動いたかをカバレッジで確かめたため)"];
    }
    review = { flags: [...flags, ...uncovered], notes };
  }

  // 3. すべて通ったら (テストの段で正しく落ちたときも)、人が確かめる所を見せて承認を聞く
  review =
    (outcome === "passed" || flow?.expectedRed === true) && review !== null && options.signal?.aborted !== true
      ? await reviewAfterRun(root, review, options.confirm, approvedBy)
      : null;

  // 4. 記録
  const after = takeSnapshot(root);
  const resultsKeys = new Set(
    steps.flatMap((s) => (s.kind === "command" && s.results !== null ? [pathKey(s.results)] : [])),
  );
  const changedDuringRun: string[] = [];
  if (snapshot !== null && after !== null) {
    const beforeMap = new Map(snapshot.files.map((f) => [pathKey(f.path), f]));
    const afterMap = new Map(after.files.map((f) => [pathKey(f.path), f]));
    for (const [k, f] of [...beforeMap, ...afterMap]) {
      if (resultsKeys.has(k) || changedDuringRun.includes(f.path)) continue;
      if (beforeMap.get(k)?.sha256 !== afterMap.get(k)?.sha256) changedDuringRun.push(f.path);
    }
  }
  const record: VerifyRecord = {
    format: RECORD_FORMAT,
    id: createReportId(root, startedAt),
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    tool: toolVersion(),
    git: snapshot === null ? null : { head: snapshot.head },
    history: latestApply(root),
    files: snapshot?.files ?? [],
    lines: snapshot === null ? null : lineChanges(root, snapshot),
    changedDuringRun,
    definitions,
    steps: records,
    outcome,
    review,
    ...(flow !== null ? { flow } : {}),
    ...(comments !== null && comments.lines > 0 ? { comments } : {}),
    ...(coverage !== null ? { coverage } : {}),
  };
  let reportPath: string | null = null;
  try {
    reportPath = relative(root, writeVerifyRecord(root, record, buildReportMarkdown(record)));
  } catch (e) {
    err(`${TOOL_NAME}: 検証の記録を書けませんでした: ${e instanceof Error ? e.message : String(e)}`);
  }

  // 5. 結果を知らせ、クリップボードへ
  const failed = records.find((r) => r.status !== "passed" && r.status !== "not-run") ?? null;
  const summary = flow === null ? null : summarizeFlow(flow);
  const testsMode = summary?.mode === "tests";
  const notRed = summary === null ? [] : [...summary.green, ...summary.none];
  out("");
  const pinnedNote =
    summary !== null && summary.asIs > 0 ? `、区分が現状の ID が通る ${summary.pinned.length} / ${summary.asIs}` : "";
  if (record.outcome === "interrupted") {
    outEmphasis("– 検証を中断しました");
  } else if (testsMode && (summary?.misread.length ?? 0) > 0) {
    outEmphasis(
      `✗ テストの段: 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで落ちました (${summary?.misread.join(", ") ?? ""})。現状のテストは今のコードで通るはずです (テストか前提の読み違い)`,
    );
  } else if (testsMode && notRed.length > 0 && (record.outcome === "passed" || flow?.expectedRed === true)) {
    outEmphasis(`! テストの段: 今のコードで落ちない ID があります (${notRed.join(", ")})。落ちた ID ${summary?.red ?? 0} / ${summary?.checked ?? 0}`);
  } else if (testsMode && (summary?.blocked.length ?? 0) > 0) {
    outEmphasis(
      `✗ テストの段: 検証「${failed?.name ?? ""}」が結果を出す前に失敗したため、テストが今のコードで落ちるかを確かめられませんでした (${summary?.blocked.join(", ") ?? ""})`,
    );
  } else if (testsMode && flow?.expectedRed === true) {
    outEmphasis(`✓ テストの段: 新しいテストが今のコードで落ちることを確かめました (落ちた ID ${summary?.red ?? 0} / ${summary?.checked ?? 0}${pinnedNote})`);
    out(`  次は ${TOOL_NAME} flow next (watch の画面では n) で、テストの一覧を承認します`);
  } else if (testsMode && record.outcome === "passed" && summary !== null && summary.checked === 0 && summary.pinned.length > 0) {
    outEmphasis(`✓ テストの段: 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで通ることを確かめました (${summary.pinned.length} / ${summary.asIs})`);
    out(`  次は ${TOOL_NAME} flow next (watch の画面では n) で、テストの一覧を承認します`);
  } else if (record.outcome === "passed") {
    outEmphasis(`✓ すべての検証が通りました (${steps.length} つ・${formatDuration(finishedAt.getTime() - startedAt.getTime())})`);
  } else {
    outEmphasis(`✗ 検証「${failed?.name ?? ""}」が失敗しました`);
  }
  if (reportPath !== null) out(`  レポート: ${reportPath}`);
  if (record.comments !== undefined) out(`  コメント: ${describeCommentStats(record.comments)}`);
  if (record.coverage !== undefined) out(`  テスト: ${describeCoverage(record.coverage)}`);
  if (changedDuringRun.length > 0) {
    out(`  検証の途中で中身が変わったファイルがあります (コミットすると「検証の後に変更あり」になります): ${changedDuringRun.join("、")}`);
  }
  let copied: VerifyResult["copied"] = null;
  const note = flow === null ? null : stageFailureNote(flow);
  const withNote = (text: string | null): string | null => (text === null ? null : note === null ? text : `${text.trimEnd()}\n\n${note}\n`);
  let clip: { text: string; kind: NonNullable<VerifyResult["copied"]> } | null = null;
  if (record.outcome === "interrupted") {
    clip = null;
  } else if (testsMode && flow !== null) {
    // テストの段: 落ちるのが正しい。正しくない失敗 (今までのテストが壊れた・ビルドの失敗) は文面と段の注意、
    // 落ちなかった ID があれば見直しの依頼、すべて落ちたなら何もコピーしない (次は人の承認)
    const redText = buildRedCheckText(flow);
    const failure =
      record.outcome === "failed" && !flow.expectedRed
        ? withNote(failureText?.replace(FAILURE_REQUEST, TESTS_STAGE_FAILURE_REQUEST) ?? null)
        : null;
    clip = failure !== null ? { text: failure, kind: "failure" } : redText !== null ? { text: redText, kind: "redcheck" } : null;
  } else if (record.outcome === "passed") {
    clip = { text: buildSuccessText(record), kind: "success" };
  } else {
    const failure = withNote(failureText);
    clip = failure === null ? null : { text: failure, kind: "failure" };
  }
  const clipText = clip?.text ?? null;
  if (options.clip && clip !== null && clipText !== null) {
    let result: ClipboardResult;
    try {
      result = (options.writeClipboard ?? writeClipboardSync)(clipText);
    } catch (e) {
      result = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    if (result.ok) {
      copied = clip.kind;
      out(
        clip.kind === "success"
          ? "  短い報告をクリップボードにコピーしました (AI チャットに「完了の条件を満たした」と伝えるときに貼れます)"
          : clip.kind === "redcheck"
            ? "  見直しの依頼をクリップボードにコピーしました → AI チャットに貼ってください (テストを直すか、今の振る舞いを守るテストかを答えます)"
            : "  失敗の文面をクリップボードにコピーしました → AI チャットに貼ってください",
      );
    } else {
      out(`  クリップボードにコピーできませんでした (${result.message})。文面は次のとおりです:`);
      out("");
      for (const line of clipText.trimEnd().split("\n")) out(line);
    }
  }
  if ((record.outcome === "passed" || flow?.expectedRed === true) && snapshot !== null) {
    out(`  ${TOOL_NAME} commit でコミットすると、この検証の記録 (Tazuna-Verified:) がメッセージに残ります`);
  }
  return {
    kind: record.outcome,
    report: reportPath,
    copied,
    failedStep: failed?.name ?? null,
    pendingReview: (review?.flags ?? []).filter((f) => f.approval === null).length,
    flow: summary,
  };
}

export async function verifyCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      root: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "no-clip": { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  const root = findProjectRoot(process.cwd(), values.root);
  loadConfig(root); // 設定の誤りを先に知らせる
  const stop = new AbortController();
  const onSigint = (): void => stop.abort();
  process.on("SIGINT", onSigint);
  try {
    const result = await runVerify(root, values.root, {
      // 人の確認は端末からだけ受け付ける (パイプからの y で通さない)
      confirm: async (question, purpose) => {
        if (process.stdin.isTTY !== true) {
          err(
            purpose === "run"
              ? `${TOOL_NAME}: 走らせる前の確認が必要ですが、端末から実行されていないため走らせません`
              : `${TOOL_NAME}: 人の確認が必要な所がありますが、端末から実行されていないため要確認のまま記録します`,
          );
          return false;
        }
        process.removeListener("SIGINT", onSigint);
        try {
          return await confirmOnTerminal(question);
        } finally {
          process.on("SIGINT", onSigint);
        }
      },
      clip: !values["no-clip"],
      signal: stop.signal,
      dryRun: values["dry-run"],
    });
    return verifySucceeded(result) ? 0 : 1;
  } finally {
    process.removeListener("SIGINT", onSigint);
  }
}
