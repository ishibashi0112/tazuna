/**
 * tazuna flow (開発の流れ。v0.31.0 の段階 1「前提を形にする」、v0.32.0 の段階 2a「テストの段を分ける」、
 * v0.35.0 の段階 3a「記録の段」)。
 *
 * 設計書ごとに段を決める: 前提 (業務ルール・場面を人が承認するまで) → テスト (ID ごとのテスト・手順を人が承認する
 * まで) → 実装 (承認したテストが通るまで) → 記録 (業務ルール・場面を同じ ID のまま仕様書へ移すまで) → 完了。
 * 段を進めるのは人の承認だけで、承認は状態ディレクトリの flow.json に指紋で残す。後で中身が変われば
 * 承認は外れてその段に戻る (前提は設計書の表、テストは ID を指すテスト・手順のファイルの中身)。
 * 実装 → 記録は tazuna verify の記録 (確かめ方が自動の ID がすべて通ったか)、記録 → 完了は文書の検査
 * (core/docs-check.ts。仕様書に ID がそろったか) を見せてから聞く。
 *
 * - `tazuna flow` / `tazuna flow status`: 設計書ごとの段、前提とテストの承認の状態、ID ごとの対応表
 * - `tazuna flow next [<設計書>]`: 承認を待っているもの (前提の一覧か、テストの対応表) を見せ、y で次の段へ
 *   (watch の画面では n Enter)
 * - `tazuna flow back [<設計書>]`: 1 つ前の段へ戻す (その段より後の承認を取り消す)
 *
 * 承認は人の操作だけで行う。端末から実行されていなければ承認しない (パイプからの y で通さない。verify と同じ)。
 * 対応表はテストのファイルから毎回作る (AI が書いた対応は信じない。core/flow-tests.ts)。テストのファイルは
 * git の一覧から探す。当てる前の段の検査 (core/flow-gate.ts) の段も、ここで決める (resolveGate)。
 * 承認の後の状態はコミットに Tazuna-Flow: の行で残す (flowTrailerLines。業務ルール・場面の ID のある設計書が
 * 1 つも無いリポジトリでは書かない)
 */
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { parseArgs } from "node:util";
import { DB_COMMAND, DOCS_COMMAND, FLOW_COMMAND, PACK_COMMAND, TOOL_NAME } from "../brand.ts";
import { blocksStrict, describeDocsCounts, describeDocsIssues, issuesForDesign, readSpecIds, type DocsIssue } from "../core/docs-check.ts";
import { parseVerifyConfig, selectSteps } from "../core/verify-config.ts";
import { readGlobalVerify } from "../infra/config.ts";
import {
  countPremise,
  describeCounts,
  describeDiff,
  diffPremise,
  exampleText,
  flowDesignName,
  isAsIs,
  isFlowPremise,
  isOriginField,
  itemText,
  ITEM_ORIGIN_LABELS,
  parsePremise,
  premiseFingerprint,
  storedItems,
  type Premise,
  type PremiseDiff,
  type PremiseItem,
  type PremiseProblem,
  type PremiseStateKind,
} from "../core/flow.ts";
import {
  DEFAULT_FLOW_SETTINGS,
  parseFlowSettings,
  STAGE_LABELS,
  STRICTNESS_DESCRIPTIONS,
  STRICTNESS_LABELS,
  type ApplyFlowRecord,
  type DocsLocations,
  type FlowSettings,
  type FlowStage,
  type GateStage,
  type Strictness,
} from "../core/flow-gate.ts";
import {
  buildCoverage,
  checkKindsLabel,
  describeCoverageCounts,
  describeCoverageRow,
  describeTestsDiff,
  diffTests,
  findIdReferences,
  isVerifyPath,
  lineHashes,
  storedCoverage,
  testsFingerprint,
  type Coverage,
  type IdReference,
  type TestFileDigest,
  type TestsDiff,
} from "../core/flow-tests.ts";
import { buildDesignCheck, verdictLabel, type CheckStage, type DesignCheck, type DesignInput } from "../core/flow-results.ts";
import { describeCoverage, type CoverageRecord } from "../core/coverage.ts";
import { isTestPath, REVIEW_LABELS } from "../core/verify-flags.ts";
import { pendingFlags, type ReviewedFlag } from "../core/verify-report.ts";
import { renderUnifiedDiff } from "../core/verify-gate.ts";
import type { WatchChoice } from "../core/watch-keys.ts";
import { sha256 } from "../infra/files.ts";
import {
  readFlowState,
  recordPremiseApproval,
  recordStageApproval,
  recordTestsApproval,
  revokeApproval,
  type FlowSession,
  type PremiseApproval,
  type RedCheck,
  type StageApproval,
  type TestsApproval,
} from "../infra/flow.ts";
import { docsLocationsOf, overlayEntry, runDocsCheck, type FileOverlay } from "./docs-check-run.ts";
import { recentVerifyRecords } from "../infra/verify.ts";
import { gitUserName, listGitFiles } from "../infra/git.ts";
import { confirm as confirmOnTerminal } from "../infra/prompt.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import { isPendingDesign, resolveDocs, type DocEntry, type DocsDeps, type DocsResolution } from "../pack/docs.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { loadSlnmixConfig, readConfigFile } from "../pack/slnmixConfig.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";

/** テストの承認の状態。outdated は前提を承認し直した (テストも承認し直す) */
export type TestsStateKind = "approved" | "unapproved" | "changed" | "outdated";

export const TESTS_STATE_LABELS: Readonly<Record<TestsStateKind, string>> = {
  approved: "承認済み",
  unapproved: "未承認",
  changed: "承認の後に変更",
  outdated: "前提を承認し直したため承認し直し",
};

export interface FlowDesign {
  entry: DocEntry;
  premise: Premise;
  fingerprint: string;
  /** 最後の前提の承認 (取り消したものも。状態は state で見る) */
  approval: PremiseApproval | null;
  state: PremiseStateKind;
  /** 最後の承認から変わった所 (承認の後に変わった・取り消した後に変わったとき) */
  diff: PremiseDiff | null;
  /** ID ごとのテスト・手順の対応表 */
  coverage: Coverage;
  /** 対応表に出たファイル (この設計書の ID を指すもの) の中身の sha256 */
  testFiles: TestFileDigest[];
  testsFingerprint: string;
  /** 最後のテストの承認 (取り消したものも) */
  testsApproval: TestsApproval | null;
  testsState: TestsStateKind;
  testsDiff: TestsDiff | null;
  /**
   * 前にテストを承認したときからの前提の変更 (仕様を足した・変えたとき。v0.36.0)。前提を承認し直してテストが古くなったときだけ。
   * 0.35.0 以前のテストの承認には前提の行が無いので null
   */
  premiseSinceTests: PremiseDiff | null;
  /** 実装の段から記録の段へ進めた記録 (いまの前提とテストのときのもの。取り消した・古いものは null) */
  implemented: StageApproval | null;
  /** 記録の段から完了にした記録 (同じ) */
  done: StageApproval | null;
  stage: FlowStage;
}

/** テストのファイル・動作検証の手順から ID を指す名前を拾った結果 */
export interface ReferenceScan {
  refs: IdReference[];
  /** 名前を拾ったファイルの sha256 */
  digests: Map<string, string>;
  /** 名前を拾ったファイルの行ごとの指紋 (行が多すぎるファイルには無い) */
  lines: Map<string, string[]>;
  warning: string | null;
}

const REFERENCE_FILE_MAX_BYTES = 1024 * 1024;
/** 行ごとの指紋を承認に残すファイルの行数の上限 (flow.json を大きくしすぎないため。超えたらファイルの中身が同じときだけ同じテスト) */
const LINE_HASHES_MAX_LINES = 20_000;

/** ID を探すファイル (テストのファイルと verify.md。確認用の SQL・状態ディレクトリ (履歴の写し) は見ない) */
function isReferenceFile(path: string): boolean {
  const first = (path.split("/")[0] ?? "").toLowerCase();
  if (first === ".tazuna" || first === ".petari") return false;
  if (/^checks\/[^/]+\.sql$/i.test(path)) return false;
  return isVerifyPath(path) || isTestPath(path);
}

/** overlay を重ねた文書の読み方 (resolveDocs の deps) */
function overlayDocsDeps(root: string, overlay: FileOverlay | undefined): DocsDeps {
  const base: DocsDeps = { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames };
  if (overlay === undefined || overlay.size === 0) return base;
  const rel = (abs: string): string => relative(root, abs).split(sep).join("/");
  return {
    readTextFile: (abs) => {
      const entry = overlayEntry(overlay, rel(abs));
      if (entry === undefined) return readSourceTextFile(abs);
      if (entry === null) return undefined;
      try {
        return decodeSourceBuffer(Buffer.from(entry));
      } catch {
        return undefined;
      }
    },
    listFileNames: (absDir) => {
      const listed = FS_DEPS.listFileNames(absDir);
      const dir = rel(absDir).toLowerCase();
      const names = new Map((listed ?? []).map((n) => [n.toLowerCase(), n]));
      let found = listed !== undefined;
      for (const [path, value] of overlay) {
        const slash = path.lastIndexOf("/");
        if ((slash < 0 ? "" : path.slice(0, slash)).toLowerCase() !== dir) continue;
        found = true;
        const name = path.slice(slash + 1);
        if (value === null) names.delete(name.toLowerCase());
        else if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
      }
      return found ? [...names.values()] : undefined;
    },
  };
}

/** git の一覧 (追跡中と、ignore されない新しいファイル) のテストのファイルから ID を指す名前を拾う */
export function scanIdReferences(root: string, overlay?: FileOverlay): ReferenceScan {
  const listed = listGitFiles(root);
  if (!listed.ok) {
    return {
      refs: [],
      digests: new Map(),
      lines: new Map(),
      warning: `git の一覧を読めないため、テストのファイルを探していません (${listed.message})`,
    };
  }
  const refs: IdReference[] = [];
  const digests = new Map<string, string>();
  const lines = new Map<string, string[]>();
  const listedLower = new Set(listed.files.map((p) => p.toLowerCase()));
  const created = overlay === undefined ? [] : [...overlay].filter(([p, v]) => v !== null && !listedLower.has(p.toLowerCase())).map(([p]) => p);
  for (const path of [...listed.files, ...created]) {
    if (!isReferenceFile(path)) continue;
    let bytes: Buffer;
    const entry = overlayEntry(overlay, path);
    if (entry === null) continue;
    if (entry !== undefined) {
      if (entry.length > REFERENCE_FILE_MAX_BYTES) continue;
      bytes = Buffer.from(entry);
    } else {
      try {
        const st = lstatSync(join(root, path));
        if (!st.isFile() || st.size > REFERENCE_FILE_MAX_BYTES) continue;
        bytes = readFileSync(join(root, path));
      } catch {
        continue;
      }
    }
    if (bytes.includes(0)) continue;
    let text: string;
    try {
      text = decodeSourceBuffer(bytes);
    } catch {
      continue;
    }
    const found = findIdReferences(path, text);
    if (found.length === 0) continue;
    refs.push(...found);
    digests.set(path, sha256(bytes));
    const hashes = lineHashes(text);
    if (hashes.length <= LINE_HASHES_MAX_LINES) lines.set(path, hashes);
  }
  return { refs, digests, lines, warning: null };
}

/** 確かめ方が自動か DB の ID (テストの段で AI が書くもの) が 1 つでもあるか */
const needsTests = (coverage: Coverage): boolean =>
  coverage.rows.some((r) => !r.item.retired && (r.kinds.includes("auto") || r.kinds.includes("db")));

/**
 * 設計書の前提とテストを読み、承認の記録と比べて entry の premise / premiseChange / stage を付ける
 * (pack の decideMode が使う)。業務ルール・場面の ID の無い設計書には付けない
 */
export function attachPremises(
  root: string,
  docs: DocsResolution,
  overlay?: FileOverlay,
): { designs: FlowDesign[]; warning: string | null; session: FlowSession | null; refs: IdReference[] } {
  const { state, warning } = readFlowState(root);
  const parsed = docs.design
    .map((entry) => ({ entry, premise: parsePremise(entry.content) }))
    .filter((p) => isFlowPremise(p.premise));
  if (parsed.length === 0) return { designs: [], warning, session: state.session, refs: [] };
  // ID は設計書をまたいで重ならないようにする (テストの名前・コメントの ID がどの設計書のものか決まるように)
  const owners = new Map<string, string[]>();
  for (const { entry, premise } of parsed) {
    for (const id of new Set(premise.items.map((i) => i.id))) owners.set(id, [...(owners.get(id) ?? []), basename(entry.relativePath)]);
  }
  for (const { entry, premise } of parsed) {
    const shared = [...new Set(premise.items.map((i) => i.id))].filter((id) => (owners.get(id) ?? []).length > 1);
    if (shared.length === 0) continue;
    const others = [...new Set(shared.flatMap((id) => owners.get(id) ?? []))].filter((n) => n !== basename(entry.relativePath));
    premise.problems.push({
      severity: "error",
      message: `${shared.join(", ")} はほかの設計書 (${others.join(", ")}) にもあります。ID は設計書をまたいで重ならないように振ってください (ほかの設計書の最大の番号の次から)`,
    });
  }
  const scan = scanIdReferences(root, overlay);
  const knownIds = new Set(owners.keys());
  const designs: FlowDesign[] = [];
  for (const { entry, premise } of parsed) {
    const fingerprint = premiseFingerprint(premise);
    const record = state.designs[entry.relativePath];
    const approval = record?.premise ?? null;
    const active = approval !== null && approval.revokedAt === undefined ? approval : null;
    const kind: PremiseStateKind = active === null ? "unapproved" : active.fingerprint === fingerprint ? "approved" : "changed";
    const diff = approval !== null && approval.fingerprint !== fingerprint ? diffPremise(approval, premise) : null;
    const coverage = buildCoverage(premise, scan.refs, knownIds);
    if (scan.warning !== null) coverage.problems.push({ severity: "warning", message: scan.warning });
    const testFiles: TestFileDigest[] = coverage.files.map((path) => {
      const hashes = scan.lines.get(path);
      return { path, sha256: scan.digests.get(path) ?? "", ...(hashes === undefined ? {} : { lines: hashes }) };
    });
    const testsFp = testsFingerprint(testFiles);
    const testsApproval = record?.tests ?? null;
    const activeTests = testsApproval !== null && testsApproval.revokedAt === undefined ? testsApproval : null;
    const testsState: TestsStateKind =
      activeTests === null
        ? "unapproved"
        : activeTests.premise !== fingerprint
          ? "outdated"
          : activeTests.fingerprint === testsFp
            ? "approved"
            : "changed";
    const testsDiff =
      testsApproval !== null && testsState !== "approved" ? diffTests(testsApproval, storedCoverage(coverage), testFiles) : null;
    const premiseSinceTests =
      testsApproval?.items !== undefined && testsState === "outdated"
        ? diffPremise({ items: testsApproval.items, purpose: premise.purpose, outOfScope: premise.outOfScope }, premise)
        : null;
    if (premiseSinceTests !== null && testsApproval !== null) {
      // 前提を変えたのにテストが前に承認したまま (変えた前提にテストが合っていないかもしれない)
      const oldFiles = new Map(testsApproval.files.map((f) => [f.path, f.sha256]));
      const changedIds = [...new Set(premiseSinceTests.changed.map((id) => id.split(" ")[0] as string))];
      for (const id of changedIds) {
        const row = coverage.rows.find((r) => r.item.id === id);
        const before = testsApproval.rows.find((r) => r.id === id);
        if (row === undefined || row.item.retired || before === undefined || before.refs.length === 0) continue;
        const now = storedCoverage({ ...coverage, rows: [row] })[0];
        const sameNames = now !== undefined && JSON.stringify([...now.refs].sort()) === JSON.stringify([...before.refs].sort());
        const sameFiles = [...new Set([...row.tests, ...row.verifies].map((r) => r.path))].every(
          (path) => oldFiles.get(path) === scan.digests.get(path),
        );
        if (sameNames && sameFiles) {
          coverage.problems.push({
            severity: "warning",
            message: `${id} は前提が変わりましたが、テスト・手順が前に承認したときのままです (変えた前提に合わせて直すか、直さなくてよい理由を AI に確かめます)`,
          });
        }
      }
    }
    // 実装の済んだ記録・完了の記録は、進めたときの前提とテストのままの間だけ効く
    const current = (a: StageApproval | null | undefined): StageApproval | null =>
      a === null || a === undefined || a.revokedAt !== undefined || a.premise !== fingerprint || a.tests !== testsFp ? null : a;
    const implemented = kind === "approved" && testsState === "approved" ? current(record?.implemented) : null;
    const done = implemented === null ? null : current(record?.done);
    const stage: FlowStage =
      kind !== "approved" ? "premise" : testsState !== "approved" ? "tests" : implemented === null ? "implement" : done === null ? "record" : "done";
    entry.premise = kind;
    entry.stage = stage;
    if (diff !== null && kind === "changed") entry.premiseChange = describeDiff(diff);
    if (stage === "tests" && testsDiff !== null && testsState === "changed") entry.testsChange = describeTestsDiff(testsDiff);
    designs.push({
      entry,
      premise,
      fingerprint,
      approval,
      state: kind,
      diff,
      coverage,
      testFiles,
      testsFingerprint: testsFp,
      testsApproval,
      testsState,
      testsDiff,
      premiseSinceTests,
      implemented,
      done,
      stage,
    });
  }
  return { designs, warning, session: state.session, refs: scan.refs };
}

export type FlowLookup =
  | { kind: "no-docs"; message: string }
  | { kind: "found"; docs: DocsResolution; designs: FlowDesign[]; warnings: string[]; session: FlowSession | null; refs: IdReference[] };

/** ルートの設定の docs/ 連携を読み、設計書ごとの前提を求める */
export function lookupFlow(root: string, overlay?: FileOverlay): FlowLookup {
  const configResult = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  if (configResult.conflict !== undefined) return { kind: "no-docs", message: configResult.conflict };
  const docsConfig = configResult.config.docs;
  if (docsConfig === undefined) {
    return {
      kind: "no-docs",
      message: `docs/ 連携が設定されていません (設計書を使うには ${TOOL_NAME} init か ${PACK_COMMAND} --init-docs を実行してください)`,
    };
  }
  const docs = resolveDocs(root, docsConfig, overlayDocsDeps(root, overlay));
  const { designs, warning, session, refs } = attachPremises(root, docs, overlay);
  const warnings = [...docs.diagnostics.map((d) => d.message), ...(warning === null ? [] : [warning])];
  return { kind: "found", docs, designs, warnings, session, refs };
}

/** リポジトリの設定 (tazuna.config.json) の flow (厳しさ)。読めなければ既定 (記録) */
export function readFlowSettings(root: string): { settings: FlowSettings; note: string | null } {
  const found = readConfigFile(root, { readTextFile: readSourceTextFile });
  if (found.kind !== "found") return { settings: DEFAULT_FLOW_SETTINGS, note: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(found.text.replace(/^﻿/, ""));
  } catch {
    return { settings: DEFAULT_FLOW_SETTINGS, note: `${found.name} を JSON として読めないため、開発の流れの厳しさは「記録」にしています` };
  }
  const raw = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>)["flow"] : undefined;
  const result = parseFlowSettings(raw);
  return {
    settings: result.settings,
    note: result.message === null ? null : `${found.name} の ${result.message} (開発の流れの厳しさは「記録」にしています)`,
  };
}

export interface GateTarget {
  stage: GateStage;
  /** 段を決めた設計書 (quick と、すべて実装の段のときは null) */
  design: FlowDesign | null;
  lookup: Extract<FlowLookup, { kind: "found" }>;
  docs: DocsLocations;
  settings: FlowSettings;
  notes: string[];
}

/**
 * 当てる前の検査の段。業務ルール・場面の ID のある設計書が無ければ null (検査しない)。
 * パックが quick なら quick。そうでなければ、パックを作った設計書 (無ければ段を待っている設計書。2 つ以上なら
 * 前の段のもの) の今の段。すべて実装の段なら実装
 */
export function resolveGate(root: string): GateTarget | null {
  const lookup = lookupFlow(root);
  if (lookup.kind !== "found" || lookup.designs.length === 0) return null;
  const { settings, note } = readFlowSettings(root);
  const docs: DocsLocations = docsLocationsOf(lookup.docs);
  const session = lookup.session;
  const chosen = chooseStage(lookup.designs, session?.design ?? null, session?.stage === "quick");
  return { lookup, docs, settings, notes: note === null ? [] : [note], ...chosen };
}

/**
 * 段を決める設計書と段。quick ならどの設計書でもない。preferred (パックを作った設計書) が ID のある設計書なら
 * その今の段、そうでなければ段を待っている設計書 (前提の段 → テストの段 → 実装の段 (1 つだけのとき) → 記録の段の順)、
 * どれも無ければ実装
 */
export function chooseStage(
  designs: readonly FlowDesign[],
  preferred: string | null,
  quick: boolean,
): { stage: GateStage; design: FlowDesign | null } {
  if (quick) return { stage: "quick", design: null };
  let target = preferred === null ? undefined : designs.find((d) => d.entry.relativePath === preferred);
  if (target === undefined) {
    const implementing = designs.filter((d) => d.stage === "implement");
    target =
      designs.find((d) => d.stage === "premise") ??
      designs.find((d) => d.stage === "tests") ??
      (implementing.length === 1 ? implementing[0] : undefined) ??
      (implementing.length > 1 ? undefined : designs.find((d) => d.stage === "record"));
  }
  return { stage: target?.stage ?? "implement", design: target ?? null };
}

/** verify の判定で使う段 (テストが未承認・古い → テストの段、承認済み → 実装の段、承認の後に変わった → changed) */
const checkStageOf = (d: FlowDesign): CheckStage =>
  d.testsState === "approved" ? "implement" : d.testsState === "changed" ? "changed" : "tests";

/** verify の判定に渡す設計書の情報 (前提を承認したものだけ) */
export function toDesignInput(d: FlowDesign): DesignInput {
  const active = (a: { approvedAt: string; by: string; revokedAt?: string } | null): { by: string; at: string } | null =>
    a === null || a.revokedAt !== undefined ? null : { by: a.by, at: a.approvedAt };
  const stage = checkStageOf(d);
  return {
    design: d.entry.relativePath,
    stage,
    premise: d.fingerprint,
    tests: d.testsFingerprint,
    premiseApproval: active(d.approval),
    testsApproval: stage === "tests" ? null : active(d.testsApproval),
    previous:
      d.testsApproval === null
        ? null
        : {
            rows: d.testsApproval.rows,
            files: d.testsApproval.files,
            ...(d.testsApproval.items === undefined ? {} : { items: d.testsApproval.items }),
          },
    coverage: d.coverage,
    files: d.testFiles,
    items: storedItems(d.premise),
  };
}

/**
 * tazuna verify が ID ごとの結果にまとめる設計書 (前提を承認したもの) と、文書の置き場。
 * 業務ルール・場面の ID のある設計書が無い・前提を承認したものが無い・読めないときは null (今までの verify のまま)
 */
export function flowVerifyInputs(root: string): { inputs: DesignInput[]; docs: DocsLocations } | null {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") return null;
    const inputs = lookup.designs.filter((d) => d.state === "approved").map(toDesignInput);
    if (inputs.length === 0) return null;
    return { inputs, docs: docsLocationsOf(lookup.docs) };
  } catch {
    return null;
  }
}

/** 落ちるかを確かめる ID (確かめ方が自動で、前に承認したテストのままでないもの)。テストの段の設計書だけ */
export function redCheckTargets(d: FlowDesign): string[] {
  if (checkStageOf(d) !== "tests") return [];
  return buildDesignCheck(toDesignInput(d), [])
    .rows.filter((r) => r.auto !== null && r.verdict !== "kept")
    .map((r) => r.id);
}

/** 探す前の検証の記録の数 */
const RED_CHECK_RECORDS = 30;

/**
 * いまのテスト (指紋が同じもの) で、テストの段の tazuna verify を走らせた直近の結果。無ければ null。
 * 記録は状態ディレクトリの非信頼入力なので、形を確かめたもの (infra/verify.ts の validateRecord) だけを使う
 */
export function findRedCheck(root: string, d: FlowDesign): { report: string; check: DesignCheck } | null {
  for (const record of recentVerifyRecords(root, RED_CHECK_RECORDS)) {
    const check = record.flow?.designs.find((c) => c.design === d.entry.relativePath && c.stage === "tests" && c.tests === d.testsFingerprint);
    if (check !== undefined) return { report: record.id, check };
  }
  return null;
}

/** 区分が現状の ID (廃止を除く) */
const asIsIdsOf = (d: FlowDesign): Set<string> => new Set(d.premise.items.filter(isAsIs).map((i) => i.id));

/**
 * 承認に残す確認の結果 (確かめる ID だけ)。区分が現状か (asIsIds) は、記録したときではなく今の設計書で決める
 * (同じテストのまま区分だけを変えた設計書で、前の記録の「通る」を読み違えないように)
 */
export function redCheckOf(
  found: { report: string; check: DesignCheck } | null,
  targets: readonly string[],
  asIsIds: ReadonlySet<string> = new Set(),
): RedCheck | null {
  if (found === null) return null;
  const rows = found.check.rows
    .filter((r) => targets.includes(r.id))
    .map((r) => {
      const passed = r.verdict === "green" || r.verdict === "pinned";
      const failed = r.verdict === "red" || r.verdict === "misread";
      if (asIsIds.has(r.id)) return { id: r.id, verdict: passed ? "pinned" : failed ? "misread" : r.verdict };
      return { id: r.id, verdict: passed ? "green" : failed ? "red" : r.verdict };
    });
  const ids = (v: string, asIs: boolean): string[] => rows.filter((r) => r.verdict === v && asIsIds.has(r.id) === asIs).map((r) => r.id);
  const asIs = rows.filter((r) => asIsIds.has(r.id)).map((r) => r.id);
  return {
    report: found.report,
    checked: rows.filter((r) => !asIsIds.has(r.id)).map((r) => r.id),
    red: ids("red", false),
    green: ids("green", false),
    none: [...ids("none", false), ...ids("none", true)],
    blocked: [...ids("blocked", false), ...ids("blocked", true)],
    ...(asIs.length > 0 ? { asIs, pinned: ids("pinned", true), misread: ids("misread", true) } : {}),
  };
}

/** 確かめた結果の 1 行 (flow status と承認の画面) */
/** 今のコードでの確かめの呼び方。区分が現状の ID は落ちるのではなく通るのが正しい */
function redCheckSubject(targets: readonly string[], asIs: ReadonlySet<string>): string {
  const asIsCount = targets.filter((id) => asIs.has(id)).length;
  if (asIsCount === 0) return "新しいテストが今のコードで落ちるか";
  if (asIsCount === targets.length) return "区分が現状のテストが今のコードで通るか";
  return "新しいテストが今のコードで落ちるか (区分が現状のテストは通るか)";
}

function describeRedCheck(check: RedCheck): string {
  const parts: string[] = [];
  if (check.checked.length > 0) parts.push(`確かめた ID ${check.checked.length} のうち ${check.red.length} が落ちる`);
  if (check.green.length > 0) parts.push(`通る ${check.green.join(", ")}`);
  if (check.asIs !== undefined && check.asIs.length > 0) {
    parts.push(`区分が現状の ID ${check.asIs.length} のうち ${check.pinned?.length ?? 0} が通る`);
    if ((check.misread?.length ?? 0) > 0) parts.push(`現状なのに落ちる ${check.misread?.join(", ") ?? ""}`);
  }
  if (check.none.length > 0) parts.push(`結果なし ${check.none.join(", ")}`);
  if (check.blocked.length > 0) parts.push(`確かめられない ${check.blocked.join(", ")}`);
  return `${parts.join("、")} (レポート ${check.report})`;
}

/**
 * 実装の段の tazuna verify の直近の結果 (いまの前提とテストのもの)。無ければ null。
 * 記録の段・完了の設計書も verify では実装の段として確かめる (今後の変更で壊れていないか)
 */
export function findImplementCheck(
  root: string,
  d: FlowDesign,
): { report: string; at: string; check: DesignCheck; passed: boolean; coverage: CoverageRecord | null; pending: ReviewedFlag[] } | null {
  for (const record of recentVerifyRecords(root, RED_CHECK_RECORDS)) {
    const check = record.flow?.designs.find(
      (c) => c.design === d.entry.relativePath && c.stage === "implement" && c.tests === d.testsFingerprint && c.premise === d.fingerprint,
    );
    if (check !== undefined) {
      return {
        report: record.id,
        at: record.finishedAt,
        check,
        passed: record.outcome === "passed",
        coverage: record.coverage ?? null,
        pending: pendingFlags(record),
      };
    }
  }
  return null;
}

/** 確かめ方が自動の ID (廃止を除く) */
const autoIdsOf = (d: FlowDesign): string[] => d.coverage.rows.filter((r) => !r.item.retired && r.kinds.includes("auto")).map((r) => r.item.id);

/** 実装の段の設計書の、承認したテストがすべて通ったか (確かめ方が自動の ID が無ければ通ったとみなす) */
export function implementReady(root: string, d: FlowDesign): { ready: boolean; found: ReturnType<typeof findImplementCheck>; failing: string[] } {
  const auto = autoIdsOf(d);
  if (auto.length === 0) return { ready: true, found: null, failing: [] };
  const found = findImplementCheck(root, d);
  if (found === null) return { ready: false, found, failing: auto };
  const failing = auto.filter((id) => found.check.rows.find((r) => r.id === id)?.verdict !== "ok");
  return { ready: found.passed && failing.length === 0, found, failing };
}

/**
 * 変更後の設計書のうち、前提 (業務ルール・場面・目的・やらないこと) が今と違うもの (ルート相対)。
 * ID のある設計書を新しく作る・消すものも入れる
 */
export function premiseChangesIn(
  gate: GateTarget,
  changes: ReadonlyArray<{ path: string; after: string | null; isDesign: boolean }>,
): string[] {
  const changed: string[] = [];
  for (const c of changes) {
    if (!c.isDesign) continue;
    const current = gate.lookup.designs.find((d) => d.entry.relativePath === c.path);
    const after = c.after === null ? null : parsePremise(c.after);
    const afterFlow = after !== null && isFlowPremise(after);
    if (current === undefined) {
      if (afterFlow) changed.push(c.path);
      continue;
    }
    if (!afterFlow || premiseFingerprint(after) !== current.fingerprint) changed.push(c.path);
  }
  return changed;
}

const testsToken = (d: FlowDesign): string => (d.testsState === "approved" ? d.testsFingerprint.slice(0, 12) : d.testsState);

/**
 * 承認したテストの、今のコードで落ちるかの確認 (` red=6/7`: 確かめた 7 つの ID のうち 6 つが落ちた。` red=0/7 blocked=7`:
 * ビルドなどが結果を出す前に失敗して確かめられなかった。` red=unchecked`: 確かめずに承認した)。テストが承認済みで、確かめ方が自動の ID があるときだけ (0.32.0 以前の承認には付けない)
 */
function redToken(d: FlowDesign): string {
  if (d.state !== "approved" || d.testsState !== "approved" || d.testsApproval === null) return "";
  if (!d.coverage.rows.some((r) => !r.item.retired && r.kinds.includes("auto"))) return "";
  const check = d.testsApproval.redCheck;
  if (check === undefined) return "";
  if (check === null) return " red=unchecked";
  // 区分が現状の ID は分けて数える (` pinned=3/3`: 現状の 3 つの ID のうち 3 つが今のコードで通った)
  const asIs = check.asIs ?? [];
  const pinned = asIs.length > 0 ? ` pinned=${check.pinned?.length ?? 0}/${asIs.length}` : "";
  if (check.checked.length === 0) return pinned;
  return ` red=${check.red.length}/${check.checked.length}${check.blocked.length > 0 ? ` blocked=${check.blocked.length}` : ""}${pinned}`;
}

/**
 * 実装を済みにしたとき・完了にしたときの確かめ (` impl=ok`: 確かめ方が自動の ID がすべて通ったのを見て記録の段へ /
 * ` impl=unchecked`: 確かめずに進めた / ` docs=ok`: 仕様書に ID がそろって完了 / ` docs=missing`: そろわないまま完了)
 */
function finishToken(d: FlowDesign): string {
  const impl = d.implemented === null ? "" : ` impl=${d.implemented.ok ? "ok" : "unchecked"}`;
  const docs = d.done === null ? "" : ` docs=${d.done.ok ? "ok" : "missing"}`;
  return `${impl}${docs}`;
}

/**
 * コミットに足す行。業務ルール・場面の ID のある設計書ごとに 1 行
 * (`Tazuna-Flow: 受注入力 stage=implement premise=3f9a0c1d2e4b tests=8e1d0a3b9c2f`)。stage はコミットする適用を
 * 当てたときの段 (records。無ければ今の段)、premise / tests は今の承認の状態 (unapproved / changed / outdated)。
 * 段の外の変更を当てていれば outside=N。ID のある設計書が無い・docs/ 連携が無い・読めないときは空
 * (今までのコミットのメッセージを変えない)
 */
export function flowTrailerLines(root: string, records: readonly ApplyFlowRecord[] = []): string[] {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") return [];
    const quick = records.some((r) => r.stage === "quick");
    return lookup.designs.map((d) => {
      const path = d.entry.relativePath;
      const mine = records.filter((r) => r.stage !== "quick" && (r.design === path || r.design === null));
      const stages = quick ? ["quick"] : [...new Set(mine.filter((r) => r.design === path).map((r) => r.stage))];
      const stage = stages.length > 0 ? stages.join(",") : d.stage;
      const outside = new Set(mine.flatMap((r) => r.outside)).size;
      const premise = d.state === "approved" ? d.fingerprint.slice(0, 12) : d.state;
      const tests = d.state === "approved" ? testsToken(d) : "unapproved";
      return `Tazuna-Flow: ${flowDesignName(path)} stage=${stage} premise=${premise} tests=${tests}${redToken(d)}${finishToken(d)}${outside > 0 ? ` outside=${outside}` : ""}`;
    });
  } catch {
    return [];
  }
}

/** コミットの前に見せる 1 行 (ID のある設計書が無ければ null) */
export function describeFlowForCommit(root: string, records: readonly ApplyFlowRecord[] = []): string | null {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs.length === 0) return null;
    const outside = new Set(records.flatMap((r) => r.outside)).size;
    return `開発の流れ: ${lookup.designs.map((d) => `${flowDesignName(d.entry.relativePath)} ${STAGE_LABELS[d.stage]}の段`).join(" / ")}${outside > 0 ? ` (段の外の変更 ${outside} ファイル)` : ""}`;
  } catch {
    return null;
  }
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const approvedLabel = (a: { approvedAt: string; by: string }, fingerprint: string): string =>
  `${formatTime(a.approvedAt)} ${a.by}、指紋 ${fingerprint.slice(0, 12)}`;

/** 設計書 1 つの状態の行 (flow status)。純粋関数 */
export function describeFlowDesign(design: FlowDesign): string[] {
  const name = basename(design.entry.relativePath);
  const status = design.entry.status;
  const open = status !== undefined && status.blocking > 0 ? `、必須の確認事項 ${status.blocking} 件が未回答` : "";
  const counts = `  ${describeCounts(countPremise(design.premise))}`;
  if (design.state === "approved" && design.approval !== null) {
    const premise = `前提 承認済み (${approvedLabel(design.approval, design.fingerprint)})`;
    if (design.stage !== "tests" && design.testsApproval !== null) {
      const tests = `テスト 承認済み (${approvedLabel(design.testsApproval, design.testsFingerprint)})`;
      if (design.stage === "done" && design.done !== null) {
        return [`${name}  ${premise} / ${tests} → 完了 (${formatTime(design.done.approvedAt)} ${design.done.by})`, counts];
      }
      if (design.stage === "record" && design.implemented !== null) {
        return [
          `${name}  ${premise} / ${tests} → 記録の段 (実装を済みにした: ${formatTime(design.implemented.approvedAt)} ${design.implemented.by}${design.implemented.ok ? "" : "、テストが通ったのを確かめずに"})`,
          counts,
        ];
      }
      return [`${name}  ${premise} / ${tests} → 実装の段`, counts];
    }
    const change = design.testsState === "changed" && design.testsDiff !== null ? ` (${describeTestsDiff(design.testsDiff)})` : "";
    return [
      `${name}  ${premise} → テストの段`,
      `  テスト ${TESTS_STATE_LABELS[design.testsState]}${change}。${describeCoverageCounts(design.coverage)}`,
      counts,
    ];
  }
  if (design.state === "changed" && design.approval !== null) {
    return [`${name}  前提 承認の後に変更 (${design.diff === null ? "" : describeDiff(design.diff)}${open}) → 前提の段 (承認し直すまで先の段に進まない)`, counts];
  }
  const revoked = design.approval?.revokedAt !== undefined ? "取り消し済み" : "";
  const detail = [revoked, open.slice(1)].filter((s) => s !== "").join("、");
  return [`${name}  前提 未承認${detail === "" ? "" : ` (${detail})`} → 前提の段`, counts];
}

function printStatus(lookup: Extract<FlowLookup, { kind: "found" }>, root: string): number {
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  const { docs, designs } = lookup;
  out(`開発の流れ (${docs.config.design}/)`);
  if (docs.design.length === 0) {
    out(`  設計書はまだありません。${PACK_COMMAND} を実行すると、設計書を作る design モードになります`);
    return 0;
  }
  for (const design of designs) {
    for (const line of describeFlowDesign(design)) out(`  ${line}`);
    const targets = redCheckTargets(design);
    if (targets.length > 0) {
      const asIs = asIsIdsOf(design);
      const check = redCheckOf(findRedCheck(root, design), targets, asIs);
      const subject = redCheckSubject(targets, asIs).replace(/^新しいテストが|^区分が現状のテストが/, "");
      out(
        check === null
          ? `    ${subject}: まだ確かめていません (${TOOL_NAME} verify、watch の画面では v)`
          : `    ${subject}: ${describeRedCheck(check)}`,
      );
    }
    if (design.stage !== "premise") {
      for (const row of design.coverage.rows) for (const line of describeCoverageRow(row)) out(`    ${line}`);
      for (const p of design.coverage.problems.filter((p) => p.severity === "warning")) out(`    ! ${p.message}`);
    }
  }
  const outside = docs.design.filter((entry) => !designs.some((d) => d.entry === entry));
  for (const entry of outside) {
    out(
      `  ${basename(entry.relativePath)}  業務ルール・場面の ID なし (状態行だけで扱います。${PACK_COMMAND} --adopt ${fileStemOf(entry.relativePath)} で、区分つきの業務ルール・場面を足して開発の流れに入れられます)`,
    );
  }
  if (designs.length > 0) {
    const { settings } = readFlowSettings(root);
    out(`  厳しさ: ${STRICTNESS_LABELS[settings.strictness]} (${STRICTNESS_DESCRIPTIONS[settings.strictness]})`);
  }
  const waiting = designs.filter((d) => d.stage !== "done");
  out("");
  if (waiting.length === 0) {
    out(designs.length === 0 ? "前提を承認する設計書はありません" : `どの設計書も完了しています (次の ${PACK_COMMAND} は新しい設計書を作る design モードです)`);
    return 0;
  }
  for (const d of waiting) out(`次にすること: ${nextStep(root, d, waiting.length > 1)}`);
  return 0;
}

/** 段を待っている設計書の次にすること (表示用) */
function nextStep(root: string, d: FlowDesign, named: boolean): string {
  const name = basename(d.entry.relativePath);
  const next = `${FLOW_COMMAND} next${named ? ` ${name}` : ""}`;
  if (d.stage === "implement") {
    const { ready, found, failing } = implementReady(root, d);
    if (ready) return `${next} で ${name} の実装を済みにして、記録の段 (仕様書へ ID のまま移す) に進める`;
    return found === null
      ? `${PACK_COMMAND} で実装し、${TOOL_NAME} verify で ${name} の承認済みのテストが通るかを確かめる`
      : `${name} のテスト (${failing.join(", ")}) を通す (${PACK_COMMAND} で実装の段のパックを作り、${TOOL_NAME} verify で確かめる)`;
  }
  if (d.stage === "record") {
    return `${PACK_COMMAND} で記録の段のパックを作り、AI に仕様書へ移してもらう → ${DOCS_COMMAND} check → ${next} で ${name} を完了にする`;
  }
  if (d.stage === "premise") {
    const blocking = d.entry.status?.blocking ?? 0;
    return blocking > 0
      ? `${name} の確認事項に答える (${PACK_COMMAND} で design モードのパックを作ります)`
      : `${next} で ${name} の前提を承認する`;
  }
  return d.coverage.problems.some((p) => p.severity === "error")
    ? `${PACK_COMMAND} でテストの段のパックを作り、${name} の ID ごとのテスト・手順を AI に書いてもらう`
    : `${next} で ${name} のテストの一覧を承認する`;
}

/** 承認の前に見せる一覧 (目的・やらないこと・業務ルール・場面。承認し直すときは変わった所に印)。純粋関数 */
export function describePremiseForApproval(design: FlowDesign): string[] {
  const { premise } = design;
  const lines: string[] = [];
  const diff = design.diff;
  const mark = (id: string): string => (diff === null ? "  " : diff.added.includes(id) ? "+ " : diff.changed.includes(id) ? "~ " : "  ");
  if (design.approval !== null && diff !== null) {
    lines.push(`前回の承認 (${formatTime(design.approval.approvedAt)} ${design.approval.by}) からの変更: ${describeDiff(diff)}`);
    lines.push("  (+ は追加、~ は変更した行)");
    lines.push("");
  }
  if (premise.purpose.length > 0) {
    lines.push("目的:");
    for (const line of premise.purpose) lines.push(`  ${line}`);
  }
  if (premise.outOfScope.length > 0) {
    lines.push("やらないこと:");
    for (const line of premise.outOfScope) lines.push(`  ${line}`);
  }
  const rules = premise.items.filter((i) => i.kind === "rule");
  const scenarios = premise.items.filter((i) => i.kind === "scenario");
  // 例はルール・場面の下に 1 行ずつ (人が値を見て、境目の読み違いに気づけるように)
  const pushExamples = (item: PremiseItem): void => {
    const indent = " ".repeat(item.id.length + 4);
    for (const e of premise.examples.filter((x) => x.itemId === item.id)) {
      lines.push(`${mark(e.id)}${indent}例${e.number}  ${e.retired ? "廃止" : exampleText(e)}`);
    }
  };
  const orphans = premise.examples.filter((e) => !premise.items.some((i) => i.id === e.itemId));
  if (rules.length > 0) {
    lines.push("業務ルール:");
    for (const item of rules) {
      lines.push(`${mark(item.id)}${item.id}  ${itemText(item)}${item.check === null ? "" : `  [確かめ方: ${item.check === "" ? "未定" : item.check}]`}`);
      pushExamples(item);
    }
  }
  if (scenarios.length > 0) {
    lines.push("操作の場面:");
    for (const item of scenarios) {
      // 場面の名前を ID の行に、前提・操作・期待する結果を 1 つずつ下の行に (人が上から読めるように)
      const body = item.fields.filter((f) => f.value !== "" && !f.name.includes("確かめ方") && !isOriginField(f.name));
      const [first, ...rest] = body;
      const indent = " ".repeat(item.id.length + 4);
      const origin = item.origin === null || item.retired ? "" : `(${ITEM_ORIGIN_LABELS[item.origin]}) `;
      lines.push(`${mark(item.id)}${item.id}  ${origin}${first?.value ?? ""}${item.check === null ? "" : `  [確かめ方: ${item.check === "" ? "未定" : item.check}]`}`);
      for (const f of rest) lines.push(`${indent}${f.name}: ${f.value}`);
      pushExamples(item);
    }
  }
  for (const e of orphans) lines.push(`${mark(e.id)}${e.id}  ${exampleText(e)}  (${e.itemId} が表にありません)`);
  if (diff !== null && diff.removed.length > 0) lines.push(`(消えた ID: ${diff.removed.join(", ")}。やめたルール・場面は消さずに「廃止」と書くのが決まりです)`);
  return lines;
}

/**
 * テストの承認の前に見せる対応表 (ID ごとの確かめ方と、それを確かめるテスト・手順)。check があれば、ID ごとに
 * 今のコードで落ちたか (tazuna verify の結果) を添える。純粋関数
 */
export function describeTestsForApproval(design: FlowDesign, check: DesignCheck | null = null): string[] {
  const lines: string[] = [];
  if (design.testsApproval !== null && design.testsDiff !== null) {
    lines.push(`前回の承認 (${formatTime(design.testsApproval.approvedAt)} ${design.testsApproval.by}) からの変更: ${describeTestsDiff(design.testsDiff)}`);
    if (design.premiseSinceTests !== null) {
      const p = design.premiseSinceTests;
      const parts = [
        ...(p.added.length > 0 ? [`増えた ${p.added.join(", ")}`] : []),
        ...(p.changed.length > 0 ? [`変わった ${p.changed.join(", ")}`] : []),
        ...(p.removed.length > 0 ? [`消えた ${p.removed.join(", ")}`] : []),
      ];
      if (parts.length > 0) lines.push(`前提の変更 (前回の承認から): ${parts.join(" / ")}。ほかの ID は前に承認したテストのままのはずです (= の印)`);
    }
    lines.push("");
  }
  lines.push("ID ごとの確かめ方とテスト・手順 (✓ そろっている / ✗ 足りない / ? 確かめ方が未定):");
  for (const row of design.coverage.rows) {
    const [head, ...rest] = describeCoverageRow(row);
    lines.push(`${head ?? ""}${row.item.retired ? "" : `  ${itemText(row.item)}`}`);
    for (const line of rest) lines.push(line);
    const result = check?.rows.find((r) => r.id === row.item.id);
    if (result !== undefined && result.auto !== null) {
      const mark =
        result.verdict === "red" || result.verdict === "pinned"
          ? "✓"
          : result.verdict === "misread"
            ? "✗"
            : result.verdict === "kept"
              ? "="
              : result.verdict === "blocked"
                ? "?"
                : "!";
      lines.push(`      今のコードで: ${mark} ${verdictLabel(result)}`);
    }
  }
  lines.push("");
  lines.push(
    design.coverage.files.length === 0
      ? "テスト・手順のファイルはありません (確かめ方がすべて手動)"
      : `承認するファイル (この後に中身が変われば承認は外れます): ${design.coverage.files.join(", ")}`,
  );
  return lines;
}

function approverName(root: string): string {
  return (
    gitUserName(root) ??
    (() => {
      try {
        return userInfo().username;
      } catch {
        return "(不明)";
      }
    })()
  );
}

export type NextResult =
  | { kind: "approved"; design: FlowDesign; what: "premise" | "tests" | "implemented" | "done" }
  | { kind: "declined" }
  | { kind: "nothing" }
  | { kind: "error"; message: string };

export interface NextOptions {
  /** 承認するか聞く (端末か watch の画面) */
  confirm: (question: string) => Promise<boolean>;
  /**
   * 設計書を指定せず、承認を待っている設計書 (承認を待つものが無ければ実装の段の設計書) が複数あるとき、
   * どれにするかを聞く (watch の画面で番号を打ってもらう)。選んだ位置か、選ばなければ null。
   * 無ければ今までどおり設計書の名前の指定を案内して止める
   */
  choose?: (question: string, choices: WatchChoice[]) => Promise<number | null>;
  now?: Date;
}

/** 番号で選んでもらう候補 (設計書の名前と段) */
const stageChoices = (designs: readonly FlowDesign[]): WatchChoice[] =>
  designs.map((d) => ({ name: basename(d.entry.relativePath).replace(/\.md$/i, ""), note: `${STAGE_LABELS[d.stage]}の段` }));

/** name (設計書のファイル名。.md は省略可) の設計書を探す */
function findNamed(
  lookup: Extract<FlowLookup, { kind: "found" }>,
  name: string,
): { kind: "found"; design: FlowDesign } | { kind: "error"; message: string } {
  const wanted = name.replace(/\\/g, "/").split("/").pop()?.replace(/\.md$/i, "").toLowerCase() ?? "";
  const entry = lookup.docs.design.find((e) => basename(e.relativePath).replace(/\.md$/i, "").toLowerCase() === wanted);
  if (entry === undefined) return { kind: "error", message: `設計書が見つかりません: ${name} (${lookup.docs.config.design}/ の直下のファイル名で指定してください)` };
  const design = lookup.designs.find((d) => d.entry === entry);
  if (design === undefined) {
    return { kind: "error", message: `${basename(entry.relativePath)} には業務ルール・場面の ID (表の最初の列の R-1 / S-1) がないため、開発の流れの外です` };
  }
  return { kind: "found", design };
}

/** 承認を待っているもの (前提か、テストの対応表) を見せて、承認を聞く。name は設計書のファイル名 (.md は省略可) */
export async function runFlowNext(root: string, name: string | undefined, options: NextOptions): Promise<NextResult> {
  const lookup = lookupFlow(root);
  if (lookup.kind === "no-docs") return { kind: "error", message: lookup.message };
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  const { designs } = lookup;
  let target: FlowDesign;
  if (name !== undefined) {
    const found = findNamed(lookup, name);
    if (found.kind === "error") return found;
    target = found.design;
    if (target.stage === "done") {
      out(`${basename(target.entry.relativePath)} は完了しています (前提が変われば前提の段に戻ります)`);
      return { kind: "nothing" };
    }
  } else {
    // 実装の段の設計書は、承認したテストがすべて通ったときだけ「承認を待っている」とみなす
    const waiting = designs.filter(
      (d) => d.stage === "premise" || d.stage === "tests" || d.stage === "record" || (d.stage === "implement" && implementReady(root, d).ready),
    );
    const implementing = designs.filter((d) => d.stage === "implement");
    if (waiting.length === 0 && implementing.length === 1) {
      waiting.push(implementing[0] as FlowDesign);
    }
    // 複数あれば (watch の画面では) 番号で選んでもらう
    const pickFrom = waiting.length > 1 ? waiting : waiting.length === 0 && implementing.length > 1 ? implementing : null;
    if (pickFrom !== null && options.choose !== undefined) {
      const picked = await options.choose(
        `${waiting.length > 1 ? "承認を待っている" : "実装の段の"}設計書が ${pickFrom.length} つあります。承認する設計書を選んでください`,
        stageChoices(pickFrom),
      );
      if (picked === null) {
        out("設計書を選ばなかったため、承認していません");
        return { kind: "declined" };
      }
      waiting.splice(0, waiting.length, pickFrom[picked] as FlowDesign);
    }
    if (waiting.length === 0) {
      out(
        designs.length === 0
          ? "業務ルール・場面の ID のある設計書がないため、承認するものはありません"
          : implementing.length > 1
            ? `実装の段の設計書が ${implementing.length} つあります。${FLOW_COMMAND} next <設計書> で指定してください: ${implementing.map((d) => basename(d.entry.relativePath)).join(", ")}`
            : "承認を待っているものはありません (どの設計書も完了しています)",
      );
      return { kind: "nothing" };
    }
    if (waiting.length > 1) {
      return {
        kind: "error",
        message: `承認を待っている設計書が ${waiting.length} つあります。${FLOW_COMMAND} next <設計書> で指定してください: ${waiting.map((d) => `${basename(d.entry.relativePath)} (${STAGE_LABELS[d.stage]})`).join(", ")}`,
      };
    }
    target = waiting[0] as FlowDesign;
  }
  switch (target.stage) {
    case "premise":
      return approvePremise(root, target, lookup, options);
    case "tests":
      return approveTests(root, target, options);
    case "implement":
      return approveImplemented(root, target, options);
    default:
      return approveDone(root, target, lookup, options);
  }
}

/** プロジェクトの決まり (RULES.md) の、前回の前提の承認からの変わった所 (承認の画面に出す) */
export function describeRulesForApproval(
  rules: { path: string; content: string } | undefined,
  previous: { sha256: string; lines: string[] } | null | undefined,
): string[] {
  if (rules === undefined) return [];
  const lines = rules.content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const digest = sha256(Buffer.from(rules.content, "utf8"));
  if (previous === undefined || previous === null) {
    return [`プロジェクトの決まり (${rules.path}、${lines.length} 行): AI がコードとテストを書くときに従う決まりです。承認の前に目を通してください`];
  }
  if (previous.sha256 === digest) return [`プロジェクトの決まり (${rules.path}): 前回の承認から変わっていません`];
  return [`プロジェクトの決まり (${rules.path}) が前回の承認から変わりました:`, ...renderUnifiedDiff(previous.lines, lines, 60).map((l) => `  ${l}`)];
}

async function approvePremise(
  root: string,
  target: FlowDesign,
  lookup: Extract<FlowLookup, { kind: "found" }>,
  options: NextOptions,
): Promise<NextResult> {
  const fileName = basename(target.entry.relativePath);
  out("");
  outEmphasis(`━━ ${fileName} の前提 (${target.entry.relativePath})`);
  for (const line of describePremiseForApproval(target)) out(line);
  const rules = lookup.docs.rules === undefined ? undefined : { path: lookup.docs.rules.relativePath, content: lookup.docs.rules.content };
  const rulesLines = describeRulesForApproval(rules, target.approval?.rules);
  if (rulesLines.length > 0) {
    out("");
    for (const line of rulesLines) out(line);
  }
  // 厳しさが標準なら、例の無い業務ルール (自動・DB で確かめるもの) は承認しない。厳格なら確かめるもの (!) と
  // 未回答の確認事項も残さない
  const strictness = readFlowSettings(root).settings.strictness;
  const blocks = (p: PremiseProblem): boolean =>
    p.severity === "error" || strictness === "strict" || (strictness === "standard" && p.code === "missing-example");
  const errors = target.premise.problems.filter(blocks);
  const warnings = target.premise.problems.filter((p) => !blocks(p));
  const status = target.entry.status;
  const unanswered = status?.status === "draft" || (status !== undefined && status.blocking > 0);
  if (errors.length > 0 || (strictness === "strict" && unanswered)) {
    out("");
    for (const p of errors) err(`✗ ${p.message}`);
    if (strictness === "strict" && unanswered) err(`✗ 設計書はまだ draft です (必須の確認事項 ${status?.blocking ?? 0} 件が未回答)。厳しさが「厳格」のため、答えて ready にしてから承認します`);
    return { kind: "error", message: "このままでは承認できません (上の点を設計書で直してください。AI チャットに貼れば直した changes.md を出します)" };
  }
  out("");
  if (status?.status === "draft" || (status !== undefined && status.blocking > 0)) {
    out(`! 設計書はまだ draft です (必須の確認事項 ${status.blocking} 件が未回答)。答えを待たずに承認するなら、確認事項の扱いを決めてからにしてください`);
  }
  for (const p of warnings) out(`! ${p.message}`);
  if (status?.status === "draft" || warnings.length > 0 || (status !== undefined && status.blocking > 0)) out("");
  // 確かめ方がすべて手動なら、AI が書くテストは無いのでテストの段を飛ばす (手動の項目は設計書の行そのもの)
  const skipTests = !needsTests(target.coverage);
  out(
    skipTests
      ? `確かめ方がすべて手動のため、承認すると次の ${PACK_COMMAND} から実装の段 (full) になります。後でこの一覧が変われば承認は外れ、承認し直すまで前提の段に戻ります`
      : `承認すると、次の ${PACK_COMMAND} からテストの段になります (AI が ID ごとのテスト・手順を書き、あなたがその一覧を承認してから実装に進みます)。後でこの一覧が変われば承認は外れ、承認し直すまで前提の段に戻ります`,
  );
  const yes = await options.confirm(`${fileName} の前提を承認して、${skipTests ? "実装" : "テストの段"}に進めますか?`);
  if (!yes) {
    out("承認しませんでした (前提の段のままです)");
    return { kind: "declined" };
  }
  const now = options.now ?? new Date();
  const by = approverName(root);
  recordPremiseApproval(root, target.entry.relativePath, {
    fingerprint: target.fingerprint,
    approvedAt: now.toISOString(),
    by,
    items: storedItems(target.premise),
    purpose: target.premise.purpose,
    outOfScope: target.premise.outOfScope,
    rules:
      rules === undefined
        ? null
        : { sha256: sha256(Buffer.from(rules.content, "utf8")), lines: rules.content.replace(/^\uFEFF/, "").split(/\r?\n/) },
  });
  if (skipTests) recordTests(root, target, now, by);
  outEmphasis(
    `✓ ${fileName} の前提を承認しました (指紋 ${target.fingerprint.slice(0, 12)})。次の ${PACK_COMMAND} から${skipTests ? "実装" : "テスト"}の段になります`,
  );
  return { kind: "approved", design: target, what: "premise" };
}

function recordTests(root: string, target: FlowDesign, now: Date, by: string, redCheck?: RedCheck | null): void {
  recordTestsApproval(root, target.entry.relativePath, {
    fingerprint: target.testsFingerprint,
    approvedAt: now.toISOString(),
    by,
    premise: target.fingerprint,
    files: target.testFiles,
    rows: storedCoverage(target.coverage),
    ...(redCheck === undefined ? {} : { redCheck }),
    items: storedItems(target.premise),
  });
}

async function approveTests(root: string, target: FlowDesign, options: NextOptions): Promise<NextResult> {
  const fileName = basename(target.entry.relativePath);
  // 新しいテストが今のコードで落ちるか (tazuna verify の記録)。承認の後に変わったテストの承認し直しは、実装の後のことが
  // あるので確かめない
  const targets = redCheckTargets(target);
  const found = targets.length === 0 ? null : findRedCheck(root, target);
  out("");
  outEmphasis(`━━ ${fileName} のテスト (${target.entry.relativePath} の業務ルール・場面を確かめるもの)`);
  for (const line of describeTestsForApproval(target, found?.check ?? null)) out(line);
  // 厳しさが厳格なら、確かめるもの (!。無い ID を指すテストなど) も残さない
  const strictness = readFlowSettings(root).settings.strictness;
  const errors = target.coverage.problems.filter((p) => p.severity === "error" || strictness === "strict");
  const warnings = target.coverage.problems.filter((p) => p.severity === "warning" && strictness !== "strict");
  if (errors.length > 0) {
    out("");
    for (const p of errors) err(`✗ ${p.message}`);
    return {
      kind: "error",
      message: `このままでは承認できません (足りないテスト・手順は ${PACK_COMMAND} でテストの段のパックを作り、AI に書いてもらってください)`,
    };
  }
  out("");
  for (const p of warnings) out(`! ${p.message}`);
  if (warnings.length > 0) out("");
  const asIsIds = asIsIdsOf(target);
  const subject = redCheckSubject(targets, asIsIds);
  const redCheck = targets.length === 0 ? undefined : redCheckOf(found, targets, asIsIds);
  const green = redCheck?.green ?? [];
  const none = redCheck?.none ?? [];
  const blocked = redCheck?.blocked ?? [];
  const misread = redCheck?.misread ?? [];
  const pinned = redCheck?.pinned ?? [];
  if (targets.length > 0 && redCheck === null) {
    if (strictness !== "record") {
      return {
        kind: "error",
        message: `${subject}を、まだ確かめていません。${TOOL_NAME} verify (watch の画面では v) を走らせてから承認してください (厳しさ: ${STRICTNESS_LABELS[strictness]})`,
      };
    }
    out(`! ${subject}を、まだ確かめていません (${TOOL_NAME} verify、watch の画面では v)。確かめずに承認すると、コミットに red=unchecked と残ります`);
  } else if (redCheck !== null && redCheck !== undefined) {
    if (green.length === 0 && none.length === 0 && blocked.length === 0 && misread.length === 0) {
      const pinnedNote = (redCheck.asIs?.length ?? 0) > 0 ? `、区分が現状の ID が通る ${pinned.length} / ${redCheck.asIs?.length ?? 0}` : "";
      out(
        redCheck.checked.length === 0
          ? `✓ 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで通ることを確かめ済みです (${pinned.length} / ${redCheck.asIs?.length ?? 0}、レポート ${redCheck.report})`
          : `✓ 新しいテストが今のコードで落ちることを確かめ済みです (落ちた ID ${redCheck.red.length} / ${redCheck.checked.length}${pinnedNote}、レポート ${redCheck.report})`,
      );
    }
    if (misread.length > 0) {
      const message =
        `区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで落ちています: ${misread.join(", ")} (レポート ${redCheck.report})。` +
        "現状のテストは今のコードで通るはずなので、テストか前提 (業務ルール・場面・例) が今の振る舞いを読み違えています。verify がコピーした失敗の文面を AI チャットに貼ってください";
      if (strictness !== "record") return { kind: "error", message: `${message} (厳しさ: ${STRICTNESS_LABELS[strictness]})` };
      out(`! ${message}`);
    }
    if (green.length > 0) {
      out(
        `! 今のコードで通る ID があります: ${green.join(", ")} (レポート ${redCheck.report})。今の振る舞いを守るテスト (直す前から通ってよいもの) のときだけ承認してください。` +
          "そうでなければ承認せず、verify がコピーした見直しの依頼を AI チャットに貼ってください",
      );
    }
    if (blocked.length > 0) {
      out(
        `! ビルド・テストの手順が結果を出す前に失敗したため、落ちるかを確かめられなかった ID があります: ${blocked.join(", ")} (レポート ${redCheck.report})。` +
          "失敗がこれから作る名前 (関数・クラスなど) の無いことだけによるものか、レポートと AI の答えで確かめてから承認してください",
      );
    }
    if (none.length > 0 && strictness === "strict") {
      return {
        kind: "error",
        message: `結果の無い ID があります: ${none.join(", ")} (テストの結果に、名前の先頭にその ID を付けたテストが出ていません)。厳しさが「厳格」のため、落ちるかを確かめてから承認します`,
      };
    }
    if (none.length > 0) {
      out(`! 結果の無い ID があります: ${none.join(", ")} (テストの結果に、名前の先頭にその ID を付けたテストが出ていません)。落ちるかを確かめられないまま承認することになります`);
    }
  }
  out(
    `テストが場面の意味どおりに確かめているか (名前と、必要なら中身) を見て承認してください。承認すると、次の ${PACK_COMMAND} から実装の段 (full) になり、実装の段の changes.md ではこれらのファイルを変えられません`,
  );
  const caveats = [
    ...(misread.length > 0 ? [`現状なのに今のコードで落ちる ${misread.join(", ")} を含めて`] : []),
    ...(green.length > 0 ? [`${green.join(", ")} を今の振る舞いを守るテストとして`] : []),
    ...(none.length > 0 || blocked.length > 0 ? [`${[...blocked, ...none].join(", ")} は落ちるかを確かめないまま`] : []),
  ];
  const question =
    caveats.length > 0
      ? `${caveats.join("、")}、${fileName} のテストを承認して実装に進めますか?`
      : `${fileName} のテストを承認して、実装に進めますか?`;
  const yes = await options.confirm(question);
  if (!yes) {
    out("承認しませんでした (テストの段のままです)");
    return { kind: "declined" };
  }
  recordTests(root, target, options.now ?? new Date(), approverName(root), redCheck);
  outEmphasis(`✓ ${fileName} のテストを承認しました (指紋 ${target.testsFingerprint.slice(0, 12)})。次の ${PACK_COMMAND} から実装の段になります`);
  return { kind: "approved", design: target, what: "tests" };
}

/** 実装の段 → 記録の段 (承認したテストがすべて通ったかを tazuna verify の記録で見せる) */
async function approveImplemented(root: string, target: FlowDesign, options: NextOptions): Promise<NextResult> {
  const fileName = basename(target.entry.relativePath);
  const { ready, found, failing } = implementReady(root, target);
  out("");
  outEmphasis(`━━ ${fileName} の実装 (承認したテストの結果)`);
  const auto = autoIdsOf(target);
  if (auto.length > 0) {
    if (found === null) {
      out(`承認したテストを、まだ ${TOOL_NAME} verify で確かめていません (watch の画面では v)`);
    } else {
      out(`${TOOL_NAME} verify の結果 (${formatTime(found.at)}、レポート ${found.report}${found.passed ? "" : "、ほかの手順かテストが失敗"}):`);
      for (const row of found.check.rows) {
        if (row.retired || row.auto === null) continue;
        out(`  ${row.verdict === "ok" ? "✓" : "✗"} ${row.id}  ${verdictLabel(row)}`);
      }
    }
  }
  if (found !== null) {
    out(`変えた行がテストで動いたか: ${found.coverage === null ? "未計測 (PC ごとの設定の verify の手順に coverage がありません)" : describeCoverage(found.coverage)}`);
    if (found.pending.length > 0) {
      out(`人の確認が ${found.pending.length} か所、未承認です (${[...new Set(found.pending.map((f) => REVIEW_LABELS[f.kind]))].join("・")})`);
    }
  }
  const people = target.coverage.rows.filter((r) => !r.item.retired && (r.kinds.includes("db") || r.kinds.includes("manual")));
  if (people.length > 0) {
    out(`人が確かめる項目 (DB の確認は ${DB_COMMAND} verify、手動は設計書の行):`);
    for (const r of people) out(`  - ${r.item.id} (${checkKindsLabel(r.kinds.filter((k) => k !== "auto"))})  ${itemText(r.item)}`);
  }
  out("");
  if (!ready) {
    const why =
      found === null
        ? `承認したテストが通るかを、まだ確かめていません (${TOOL_NAME} verify)`
        : `承認したテストがまだ通っていません (${failing.length > 0 ? failing.join(", ") : "ほかの手順かテストが失敗"})`;
    const strictness = readFlowSettings(root).settings.strictness;
    if (strictness !== "record") {
      return { kind: "error", message: `${why}。通ってから記録の段に進めてください (厳しさ: ${STRICTNESS_LABELS[strictness]})` };
    }
    out(`! ${why}。このまま進めると、コミットに impl=unchecked と残ります`);
  } else if (found !== null && found.pending.length > 0) {
    const why = `検証の人の確認が ${found.pending.length} か所、未承認です。${TOOL_NAME} verify (watch の画面では v) で確かめて承認してください`;
    if (readFlowSettings(root).settings.strictness === "strict") {
      return { kind: "error", message: `${why} (厳しさ: 厳格)` };
    }
    out(`! ${why}`);
  }
  out(
    `進めると、次の ${PACK_COMMAND} から記録の段になります (AI が業務ルール・場面を同じ ID のまま仕様書へ移し、テストと対象ファイルの章・引継ぎ書を書きます。記録の段の changes.md は文書だけです)`,
  );
  const yes = await options.confirm(
    people.length > 0 ? `人が確かめる項目も確かめたうえで、${fileName} の実装を済みにして記録の段に進めますか?` : `${fileName} の実装を済みにして、記録の段に進めますか?`,
  );
  if (!yes) {
    out("進めませんでした (実装の段のままです)");
    return { kind: "declined" };
  }
  recordStageApproval(root, target.entry.relativePath, "implemented", {
    approvedAt: (options.now ?? new Date()).toISOString(),
    by: approverName(root),
    premise: target.fingerprint,
    tests: target.testsFingerprint,
    report: found?.report ?? null,
    ok: ready,
    issues: 0,
  });
  outEmphasis(`✓ ${fileName} の実装を済みにしました。次の ${PACK_COMMAND} から記録の段になります`);
  return { kind: "approved", design: target, what: "implemented" };
}

/** 記録の段 → 完了 (業務ルール・場面・例が仕様書にそろったかを文書の検査で見せる) */
async function approveDone(
  root: string,
  target: FlowDesign,
  lookup: Extract<FlowLookup, { kind: "found" }>,
  options: NextOptions,
): Promise<NextResult> {
  const fileName = basename(target.entry.relativePath);
  const issues = docsIssuesForDesign(root, lookup, target);
  out("");
  outEmphasis(`━━ ${fileName} の記録 (文書の検査。${DOCS_COMMAND} check と同じ)`);
  if (issues.length === 0) out("指摘はありません");
  for (const line of describeDocsIssues(issues)) out(line);
  const errors = issues.filter((i) => i.severity === "error");
  const strictness = readFlowSettings(root).settings.strictness;
  out("");
  if (errors.length > 0) {
    const why = `仕様書にまだ移していない業務ルール・場面・例が ${errors.length} 件あります`;
    if (strictness !== "record") {
      return {
        kind: "error",
        message: `${why}。${PACK_COMMAND} で記録の段のパックを作り、AI に直してもらってから完了にしてください (厳しさ: ${STRICTNESS_LABELS[strictness]})`,
      };
    }
    out(`! ${why}。このまま完了にすると、コミットに docs=missing と残ります`);
  } else if (strictness === "strict" && issues.some(blocksStrict)) {
    // 厳格: 確かめるもの (!) も残さない (大きすぎる文書は AI の直し方が決まらないので除く)
    return {
      kind: "error",
      message: `確かめるものが ${issues.filter(blocksStrict).length} 件あります。${PACK_COMMAND} で記録の段のパックを作り、AI に直してもらってから完了にしてください (厳しさ: 厳格)`,
    };
  } else if (issues.length > 0) {
    out(`! 確かめるものが ${issues.length} 件あります (${describeDocsCounts(issues)})。直すなら、${PACK_COMMAND} で記録の段のパックを作り直して AI に貼ります`);
  }
  out(
    `完了にすると、次の ${PACK_COMMAND} は${lookup.designs.every((d) => d === target || d.stage === "done") ? "新しい設計書を作る design モード" : "ほかの設計書の段"}になります。承認したテストは ${TOOL_NAME} verify でこの後も確かめ、前提 (業務ルール・場面) が変われば前提の段に戻ります`,
  );
  const yes = await options.confirm(`${fileName} を完了にしますか?`);
  if (!yes) {
    out("完了にしませんでした (記録の段のままです)");
    return { kind: "declined" };
  }
  recordStageApproval(root, target.entry.relativePath, "done", {
    approvedAt: (options.now ?? new Date()).toISOString(),
    by: approverName(root),
    premise: target.fingerprint,
    tests: target.testsFingerprint,
    report: null,
    ok: errors.length === 0,
    issues: issues.length,
  });
  outEmphasis(`✓ ${fileName} を完了にしました`);
  return { kind: "approved", design: target, what: "done" };
}

/** 設計書に関わる文書の検査の指摘 (記録の段の承認とパック) */
export function docsIssuesForDesign(
  root: string,
  lookup: { docs: DocsResolution; designs: readonly FlowDesign[]; refs: readonly IdReference[] },
  target: FlowDesign,
): DocsIssue[] {
  const run = runDocsCheck(root, lookup);
  const checked = run.checkedDesigns.find((d) => d.path === target.entry.relativePath);
  return checked === undefined ? [] : issuesForDesign(run.result, checked, run.checkedDocs);
}

export type BackResult =
  | { kind: "back"; design: FlowDesign; to: FlowStage }
  | { kind: "declined" }
  | { kind: "nothing" }
  | { kind: "error"; message: string };

/** 1 つ前の段へ戻す (実装 → テスト: テストの承認を取り消す / テスト → 前提: 前提とテストの承認を取り消す) */
export async function runFlowBack(root: string, name: string | undefined, options: NextOptions): Promise<BackResult> {
  const lookup = lookupFlow(root);
  if (lookup.kind === "no-docs") return { kind: "error", message: lookup.message };
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  let target: FlowDesign;
  if (name !== undefined) {
    const found = findNamed(lookup, name);
    if (found.kind === "error") return found;
    target = found.design;
  } else {
    // 完了した設計書は名前で指定したときだけ戻す
    const movable = lookup.designs.filter((d) => d.stage !== "premise" && d.stage !== "done");
    if (movable.length === 0) {
      out(
        lookup.designs.length === 0
          ? "業務ルール・場面の ID のある設計書がありません"
          : lookup.designs.some((d) => d.stage === "done")
            ? `戻せる設計書がありません (完了した設計書を戻すときは ${FLOW_COMMAND} back <設計書> で指定します)`
            : "どの設計書も前提の段です (これより前の段はありません)",
      );
      return { kind: "nothing" };
    }
    if (movable.length > 1) {
      return {
        kind: "error",
        message: `戻せる設計書が ${movable.length} つあります。${FLOW_COMMAND} back <設計書> で指定してください: ${movable.map((d) => `${basename(d.entry.relativePath)} (${STAGE_LABELS[d.stage]})`).join(", ")}`,
      };
    }
    target = movable[0] as FlowDesign;
  }
  const fileName = basename(target.entry.relativePath);
  if (target.stage === "premise") {
    out(`${fileName} は前提の段です (これより前の段はありません)`);
    return { kind: "nothing" };
  }
  const back: Record<Exclude<FlowStage, "premise">, { to: Exclude<FlowStage, "done">; what: string; mode: string }> = {
    tests: { to: "premise", what: "前提とテストの承認", mode: "前提の段 (design モード)" },
    implement: { to: "tests", what: "テストの承認", mode: "テストの段" },
    record: { to: "implement", what: "実装を済みにした記録", mode: "実装の段 (full)" },
    done: { to: "record", what: "完了の記録", mode: "記録の段" },
  };
  const { to, what, mode } = back[target.stage];
  const yes = await options.confirm(`${fileName} を${STAGE_LABELS[to]}の段に戻しますか? (${what}を取り消します。中身が同じなら、承認し直すと元の段に戻ります)`);
  if (!yes) {
    out("戻しませんでした");
    return { kind: "declined" };
  }
  revokeApproval(root, target.entry.relativePath, to, options.now ?? new Date());
  outEmphasis(`✓ ${fileName} を${STAGE_LABELS[to]}の段に戻しました。次の ${PACK_COMMAND} から${mode}になります`);
  return { kind: "back", design: target, to };
}

/** watch の結果の後に出す 1 行 (承認を待っていて、承認できるものがあるとき。無ければ null) */
export function describeApprovalHint(root: string): string | null {
  try {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") return null;
    const premise = lookup.designs.filter(
      (d) => d.stage === "premise" && isPendingDesign(d.entry) && (d.entry.status?.blocking ?? 0) === 0 && d.entry.status?.status !== "draft",
    );
    const tests = lookup.designs.filter((d) => d.stage === "tests" && !d.coverage.problems.some((p) => p.severity === "error"));
    const implemented = lookup.designs.filter((d) => d.stage === "implement" && implementReady(root, d).ready && autoIdsOf(d).length > 0);
    const recorded = lookup.designs.filter(
      (d) => d.stage === "record" && !docsIssuesForDesign(root, lookup, d).some((i) => i.severity === "error"),
    );
    const names = (list: readonly FlowDesign[]): string => list.map((d) => basename(d.entry.relativePath)).join(", ");
    const parts = [
      ...(premise.length > 0 ? [`前提がそろった設計書があります: ${names(premise)}`] : []),
      ...(tests.length > 0 ? [`テストがそろった設計書があります: ${names(tests)}`] : []),
      ...(implemented.length > 0 ? [`承認したテストがすべて通った設計書があります: ${names(implemented)}`] : []),
      ...(recorded.length > 0 ? [`仕様書への記録がそろった設計書があります: ${names(recorded)}`] : []),
    ];
    if (parts.length === 0) return null;
    return `${parts.join(" / ")} (n Enter か ${FLOW_COMMAND} next で一覧を見て承認すると、次の段に進みます)`;
  } catch {
    return null;
  }
}

/** 仕様を足した・変えた後のテストの段で、AI に書いてもらう範囲 (<flow>)。純粋関数 */
export function describePremiseSinceTests(diff: PremiseDiff): string[] {
  const parts = [
    ...(diff.added.length > 0 ? [`増えた ${diff.added.join(", ")}`] : []),
    ...(diff.changed.length > 0 ? [`変わった ${diff.changed.join(", ")}`] : []),
    ...(diff.removed.length > 0 ? [`消えた ${diff.removed.join(", ")}`] : []),
  ];
  if (parts.length === 0) return ["前にテストを承認したときから、業務ルール・場面・例の行は変わっていません (目的・やらないことだけが変わりました)。"];
  return [
    `前にテストを承認したときからの前提の変更: ${parts.join(" / ")}。`,
    "増えた・変わった ID と例のテスト・手順だけを書いてください (廃止にした ID のテスト・手順は消します)。それ以外の ID の、前に承認したテスト・手順は変えません。増えた ID のテストは、新しいファイルに書くか、前からあるファイルの末尾にテストだけを足します (前からある行は変えず、import・定数・下準備を足すときは新しいファイルに)。",
  ];
}

/** 前提を承認し直したが、前のテストの承認に前提の行が無い (0.35.0 以前) ときの <flow> の文 */
const LEGACY_OUTDATED_LINES: readonly string[] = [
  "前にテストを承認したときからの前提の変更: 記録がありません (前の版で承認したテスト)。表で足りないとある ID と例のテスト・手順だけを書いてください。",
  "前に承認したテスト・手順は変えません。増えた ID のテストは、新しいファイルに書くか、前からあるファイルの末尾にテストだけを足します (前からある行は変えず、import・定数・下準備を足すときは新しいファイルに)。",
];

/**
 * パックの <flow> ブロック (今の段・ID ごとの確かめ方とテスト・変えてはいけないテスト)。記録の段なら、対象の設計書の
 * 文書の検査の指摘 (docsIssues) も載せる。純粋関数
 */
export function renderFlowBlock(
  designs: readonly FlowDesign[],
  stage: GateStage,
  target: FlowDesign | null,
  docsIssues: readonly DocsIssue[] | null = null,
): string {
  const lines: string[] = [
    `開発の流れ (${FLOW_COMMAND})。業務ルール (R-n)・操作の場面 (S-n) の ID のある設計書は、ユーザーが承認して段を進めます: 前提 → テスト → 実装 → 記録 → 完了。`,
    `今の段: ${STAGE_LABELS[stage]}${target === null ? "" : ` (設計書 ${target.entry.relativePath})`}`,
  ];
  if (stage === "quick") lines.push("ユーザーが小さな変更 (quick) を選びました。テストと実装を 1 つの changes.md で出して構いません。");
  for (const d of designs) {
    lines.push("", `## ${d.entry.relativePath} (${STAGE_LABELS[d.stage]}の段)`);
    if (d.stage === "premise") {
      lines.push(`前提 (目的・やらないこと・業務ルール・場面) は${d.state === "changed" ? "承認の後に変わり、承認し直すのを待っています" : "まだ承認されていません"}。`);
      continue;
    }
    // 区分の列は、設計書に区分がある (途中から入れた) ときだけ (無い設計書の <flow> は 0.38.0 と同じ)
    const withOrigin = d.premise.items.some((i) => i.origin !== null && !i.retired);
    lines.push(withOrigin ? "| ID | 区分 | 確かめ方 | テスト・手順 |" : "| ID | 確かめ方 | テスト・手順 |", withOrigin ? "|---|---|---|---|" : "|---|---|---|");
    const originCell = (item: PremiseItem): string => (withOrigin ? ` ${item.origin === null ? "" : ITEM_ORIGIN_LABELS[item.origin]} |` : "");
    for (const row of d.coverage.rows) {
      if (row.item.retired) {
        lines.push(`| ${row.item.id} |${withOrigin ? " |" : ""} 廃止 | |`);
        continue;
      }
      const refs = [...row.tests, ...row.verifies].map((r) => `${r.path}: ${r.label}`.replace(/\|/g, "\\|"));
      const missing = row.missing.length > 0 ? `(足りない: ${row.missing.map((k) => checkKindsLabel([k])).join("・")})` : "";
      const manual = refs.length === 0 && row.kinds.includes("manual") && row.missing.length === 0 ? "(手動。設計書の行が確認の項目)" : "";
      lines.push(`| ${row.item.id} |${originCell(row.item)} ${checkKindsLabel(row.kinds)} | ${[...refs, missing, manual].filter((s) => s !== "").join("<br>")} |`);
      // 例ごとの行 (テストの段の AI が、どの例のテストが足りないかを見られるように)
      for (const e of row.examples) {
        const text = exampleText(e.example).replace(/\|/g, "\\|");
        const exampleRefs = e.refs.map((r) => `${r.path}: ${r.label}`.replace(/\|/g, "\\|"));
        const state = e.example.retired ? "廃止" : e.missing ? "(足りない: テスト・手順)" : exampleRefs.length === 0 ? "(手動。例の行が確認の項目)" : "";
        lines.push(`| ${e.example.id} |${withOrigin ? " |" : ""} ${text} | ${[...exampleRefs, state].filter((x) => x !== "").join("<br>")} |`);
      }
    }
    const asIs = d.premise.items.filter(isAsIs).map((i) => i.id);
    if (asIs.length > 0 && (d.stage === "tests" || d.stage === "implement")) {
      lines.push(
        d.stage === "tests"
          ? `区分が現状の ID (${asIs.join(", ")}) は、今の振る舞いを変えずに守るものです。テストは今のコードを読んで、今のコードで通るように書きます (新規・変更の ID のテストとは別のファイルに)。`
          : `区分が現状の ID (${asIs.join(", ")}) は、今の振る舞いを変えずに守るものです。実装の変更でそのテストを落とさないでください。`,
      );
    }
    if (d.stage !== "tests" && d.coverage.files.length > 0) {
      lines.push(`承認済みのテスト・手順 (${d.stage === "implement" ? "実装の段では変えない" : "変えない"}): ${d.coverage.files.join(", ")}`);
    }
    if (d.stage === "tests" && d.testsState === "outdated") {
      // 0.35.0 以前のテストの承認には前提の行が無いので、増えた・変わった ID は表の「足りない」で見てもらう
      lines.push(...(d.premiseSinceTests !== null ? describePremiseSinceTests(d.premiseSinceTests) : LEGACY_OUTDATED_LINES));
    }
  }
  if (stage === "record" && target !== null && docsIssues !== null) {
    lines.push("", `## 文書の検査 (${DOCS_COMMAND} check。${target.entry.relativePath} に関わるもの)`);
    lines.push(
      docsIssues.length === 0
        ? "指摘はありません。"
        : "✗ は完了の前に直すもの (業務ルール・場面・例が仕様書に無い)、! は確かめて直すもの。",
    );
    for (const line of describeDocsIssues(docsIssues)) lines.push(line);
  }
  return `<flow>\n${lines.join("\n")}\n</flow>\n`;
}

const fileStemOf = (relativePath: string): string => basename(relativePath).replace(/\.md$/i, "");

/** flow adopt に渡すもの (純粋関数 describeAdoption の入力) */
export interface AdoptionState {
  designDir: string;
  /** ID のある設計書 (ファイル名と段) */
  inFlow: Array<{ name: string; stage: string }>;
  /** ID の無い設計書 (ファイル名・状態行の status) */
  outside: Array<{ name: string; status: string | null }>;
  specDir: string;
  /** 仕様書 (ファイル名・業務ルール / 場面の ID の数) */
  specs: Array<{ name: string; ids: number }>;
  rules: string | null;
  /** verify の手順 (steps が 0 = PC ごとの設定にこのリポジトリの手順が無い。error は設定を読めなかったとき) */
  verify: { steps: number; tests: boolean; coverage: boolean; configPath: string; error: string | null };
  strictness: Strictness;
}

/**
 * 途中から開発の流れに入れるときの案内 (tazuna flow adopt)。今の状態と、勧める順。純粋関数
 * (段階 4。まず記録の厳しさで 2〜4 週間使い、これから変える画面から 1 つずつ --adopt で入れる)
 */
export function describeAdoption(s: AdoptionState): string[] {
  const lines: string[] = ["今の状態:"];
  const designs = s.inFlow.length + s.outside.length;
  lines.push(`  設計書 (${s.designDir}/): ${designs === 0 ? "なし" : `${designs} (業務ルール・場面の ID あり ${s.inFlow.length}・なし ${s.outside.length})`}`);
  for (const d of s.inFlow) lines.push(`    ID あり: ${d.name} (${d.stage}の段)`);
  for (const d of s.outside) lines.push(`    ID なし: ${d.name}${d.status === null ? "" : ` (${d.status})`}`);
  const specIds = s.specs.filter((x) => x.ids > 0).length;
  lines.push(`  仕様書 (${s.specDir}/): ${s.specs.length === 0 ? "なし" : `${s.specs.length} (業務ルール・場面の ID あり ${specIds})`}`);
  lines.push(`  決まり: ${s.rules ?? "なし (記録の段で AI が作ります)"}`);
  lines.push(
    s.verify.steps === 0
      ? `  検証 (${TOOL_NAME} verify): PC ごとの設定に、このリポジトリの手順がありません${s.verify.error === null ? "" : ` (${s.verify.error})`}`
      : `  検証 (${TOOL_NAME} verify): 手順 ${s.verify.steps} つ (テストの結果${s.verify.tests ? "あり" : "なし"}・カバレッジ${s.verify.coverage ? "あり" : "なし"})`,
  );
  lines.push(`  厳しさ: ${STRICTNESS_LABELS[s.strictness]} (${STRICTNESS_DESCRIPTIONS[s.strictness]})`);
  lines.push("", "勧める順:");
  let n = 0;
  const step = (text: string, ...more: string[]): void => {
    n++;
    lines.push(`  ${n}. ${text}`);
    for (const m of more) lines.push(`     ${m}`);
  };
  if (!s.verify.tests) {
    step(
      `テストを走らせる検証の手順を、PC ごとの設定 (${s.verify.configPath}) の verify に書きます (テストの結果のファイルを results に)`,
      "業務ルール・場面のテストが、今のコードで落ちる・通るを ID ごとに確かめるのに使います",
    );
  }
  if (s.strictness === "record") {
    step(
      "2〜4 週間は厳しさ「記録」のまま使います (段の外の変更も当てて、コミットの Tazuna-Flow: に残すだけ)",
      "段の外の変更がどれくらいあるか (outside=N) を見てから、tazuna.config.json の flow.strictness を standard (標準) にします",
    );
  }
  const changeTargets = s.outside.filter((d) => d.status !== null);
  if (changeTargets.length > 0) {
    step(
      "作りかけ・改修中の設計書から 1 つずつ入れます (区分つきの業務ルール・場面を足す design モードのパック):",
      ...changeTargets.slice(0, 5).map((d) => `${PACK_COMMAND} --adopt ${fileStemOf(d.name)}`),
      ...(changeTargets.length > 5 ? [`ほか ${changeTargets.length - 5}`] : []),
      "実装済みの振る舞いは区分「現状」(テストは今のコードで通るのが正しい)、まだのものは「新規」になります",
    );
  }
  step(
    "設計書の無い画面は、これから変えるときに、先に今の振る舞いを守る設計書を作ります:",
    `${PACK_COMMAND} --adopt <画面の名前>  (区分はすべて「現状」。テストを承認すれば、その後の改修で壊したときに分かります)`,
    "全部の画面を一度に入れる必要はありません",
  );
  step(
    `入れた設計書は、いつもどおり ${FLOW_COMMAND} next で前提を承認 → テストの段 → 実装 → 記録 → 完了 と進めます`,
    "改修の設計書では、変更が触れる今の振る舞いも「現状」の行で書かれます (変更で壊していないかをテストで確かめるため)",
  );
  return lines;
}

/** flow adopt: 今の状態を集める */
function adoptionState(lookup: Extract<FlowLookup, { kind: "found" }>, root: string): AdoptionState {
  const { docs, designs } = lookup;
  const outside = docs.design.filter((entry) => !designs.some((d) => d.entry === entry));
  let verify: AdoptionState["verify"];
  let configPath = "";
  const none = (error: string | null): AdoptionState["verify"] => ({ steps: 0, tests: false, coverage: false, configPath, error });
  try {
    const read = readGlobalVerify(root);
    configPath = read.path;
    const parsed = parseVerifyConfig(read.raw);
    if (!parsed.ok) {
      verify = none(parsed.message);
    } else {
      let realRoot = root;
      try {
        realRoot = realpathSync(root);
      } catch {
        // そのまま比べる
      }
      const steps = parsed.config === null ? [] : selectSteps(parsed.config, [root, realRoot], process.platform).steps;
      verify =
        steps.length === 0
          ? none(null)
          : {
              steps: steps.length,
              tests: steps.some((st) => st.kind === "command" && st.results !== null),
              coverage: steps.some((st) => st.kind === "command" && st.coverage.length > 0),
              configPath,
              error: null,
            };
    }
  } catch (e) {
    verify = none(e instanceof Error ? e.message : String(e));
  }
  return {
    designDir: docs.config.design,
    inFlow: designs.map((d) => ({ name: basename(d.entry.relativePath), stage: STAGE_LABELS[d.stage] })),
    outside: outside.map((entry) => ({ name: basename(entry.relativePath), status: entry.status?.status ?? null })),
    specDir: docs.config.spec,
    specs: docs.spec.map((entry) => {
      const ids = readSpecIds(entry.relativePath, entry.content);
      return { name: basename(entry.relativePath), ids: ids.items.length };
    }),
    rules: docs.rules?.relativePath ?? null,
    verify,
    strictness: readFlowSettings(root).settings.strictness,
  };
}

const HELP = `使い方:
  ${FLOW_COMMAND} [status]            設計書ごとの段 (前提 / テスト / 実装 / 記録 / 完了)、承認の状態、ID ごとのテスト・手順
  ${FLOW_COMMAND} next [<設計書>]      承認を待っているもの (前提の一覧、テストの一覧、テストの結果、仕様書への記録) を見せ、
                                    y で承認して次の段に進める (watch の画面では n Enter)
  ${FLOW_COMMAND} back [<設計書>]      1 つ前の段に戻す (その段より後の承認を取り消す)
  ${FLOW_COMMAND} adopt               すでにあるプロジェクトに途中から入れるときの、今の状態と勧める順
                                    (設計書・仕様書・決まり・検証の手順・厳しさ)
オプション:
  --root <dir>   プロジェクトのルート (既定はカレントから探す)
段の外の変更を止めるには、tazuna.config.json に "flow": { "strictness": "standard" } と書きます (既定は記録だけ)。
"strict" (厳格) なら、コメントと文書の検査の指摘も当てずに止め、確かめるもの (!) が残れば段を進めません`;

/** 人の承認は端末からだけ受け付ける (パイプからの y で通さない) */
async function confirmFromTerminal(question: string): Promise<boolean> {
  if (process.stdin.isTTY !== true) {
    err(`${TOOL_NAME}: 承認・取り消しは端末から行ってください (端末から実行されていないため行いません)`);
    return false;
  }
  return confirmOnTerminal(question);
}

export async function flowCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { root: { type: "string" } },
    allowPositionals: true,
  });
  const [sub = "status", ...rest] = positionals;
  const root = findProjectRoot(process.cwd(), values.root);
  if (sub === "status") {
    if (rest.length > 0) {
      err(HELP);
      return 1;
    }
    const lookup = lookupFlow(root);
    if (lookup.kind === "no-docs") {
      err(`${TOOL_NAME}: ${lookup.message}`);
      return 1;
    }
    return printStatus(lookup, root);
  }
  if (sub === "adopt") {
    if (rest.length > 0) {
      err(HELP);
      return 1;
    }
    const lookup = lookupFlow(root);
    if (lookup.kind === "no-docs") {
      err(`${TOOL_NAME}: ${lookup.message}`);
      return 1;
    }
    for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
    out(`途中から開発の流れに入れる (${FLOW_COMMAND} adopt)`);
    out("");
    for (const line of describeAdoption(adoptionState(lookup, root))) out(line);
    return 0;
  }
  if (sub === "next" || sub === "back") {
    if (rest.length > 1) {
      err(HELP);
      return 1;
    }
    const run = sub === "next" ? runFlowNext : runFlowBack;
    const result = await run(root, rest[0], { confirm: confirmFromTerminal });
    if (result.kind === "error") {
      err(`${TOOL_NAME}: ${result.message}`);
      return 1;
    }
    return result.kind === "declined" ? 1 : 0;
  }
  err(`${TOOL_NAME}: ${FLOW_COMMAND} のサブコマンドは status / next / back / adopt です: ${sub}`);
  err(HELP);
  return 1;
}
