/**
 * 開発の流れ (tazuna flow) の承認の記録。状態ディレクトリの flow.json (v0.31.0。v0.32.0 でテストの承認・
 * 取り消し・パックの段を、v0.35.0 で実装の済んだ記録 (implemented) と完了の記録 (done) を足した。形の番号は 1 のまま
 * (足した項目は無くてもよい))。
 *
 * changes.md は状態ディレクトリを変更できない (0.22.1) ので、AI の回答が承認を書くことはない。
 * ただし状態ディレクトリはリポジトリに同梱され得る非信頼入力なので、読んだものは形を確かめてから使う
 * (形の合わない記録は「承認なし」として扱う)
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoredItem } from "../core/flow.ts";
import type { GateStage } from "../core/flow-gate.ts";
import type { StoredCoverageRow, TestFileDigest } from "../core/flow-tests.ts";
import { stateDir } from "./history.ts";

export const FLOW_FILE = "flow.json";
const FLOW_FORMAT = 1;
/** 1 つの設計書に残す前の承認の数 */
const HISTORY_MAX = 50;

export interface PremiseApproval {
  /** premiseFingerprint (sha256 の 16 進) */
  fingerprint: string;
  approvedAt: string;
  by: string;
  /** 承認したときの行 (次に承認し直すとき、変わった所を見せる) */
  items: StoredItem[];
  purpose: string[];
  outOfScope: string[];
  /** tazuna flow back で取り消した日時 (取り消した承認は承認なしとして扱い、変わった所を見せるのにだけ使う) */
  revokedAt?: string;
  /**
   * 承認したときのプロジェクトの決まり (RULES.md。v0.35.0)。次に承認するとき、変わった所を見せる (前提の指紋には入れない)。
   * 無ければ null。0.34.0 以前の記録には無い
   */
  rules?: { sha256: string; lines: string[] } | null;
}

export interface TestsApproval {
  /** testsFingerprint (sha256 の 16 進) */
  fingerprint: string;
  approvedAt: string;
  by: string;
  /** 承認したときの前提の指紋 (前提を承認し直したら、テストも承認し直す) */
  premise: string;
  files: TestFileDigest[];
  rows: StoredCoverageRow[];
  revokedAt?: string;
  /**
   * 承認したときの、新しいテストが今のコードで落ちるかの確認 (v0.33.0。tazuna verify の記録から)。
   * 確かめずに承認したら null。0.32.0 以前の記録には無い
   */
  redCheck?: RedCheck | null;
  /**
   * 承認したときの前提の行 (storedItems。v0.36.0)。前提を承認し直した後のテストの段で、行の変わらない ID は
   * 落ちるかを確かめ直さない。0.35.0 以前の記録には無い
   */
  items?: StoredItem[];
}

/** 今のコードで落ちるかの確認 (ID の並び) */
export interface RedCheck {
  /** 確かめた tazuna verify の記録の ID */
  report: string;
  /** 落ちるかを確かめた ID (確かめ方が自動で、前に承認したテストのままでないもの) */
  checked: string[];
  red: string[];
  /** 今のコードで通った ID (人が今の振る舞いを守るテストとして承認したもの) */
  green: string[];
  /** 結果の無かった ID */
  none: string[];
  /** ビルド・テストの手順が結果を出す前に失敗して確かめられなかった ID (0.33.0 の開発中の記録には無い) */
  blocked: string[];
  /**
   * 区分が現状の ID (v0.39.0。checked には入れない) と、そのうち今のコードで通った ID・落ちた ID。
   * 現状の ID が無ければ付けない
   */
  asIs?: string[];
  pinned?: string[];
  misread?: string[];
}

/**
 * 実装の段から記録の段へ (implemented)、記録の段から完了へ (done) 進めた記録 (v0.35.0)。
 * 進めたときの前提とテストの指紋が今と同じ間だけ効く (前提かテストが変われば、その段に戻る)
 */
export interface StageApproval {
  approvedAt: string;
  by: string;
  premise: string;
  tests: string;
  /** 確かめた tazuna verify の記録の ID (implemented。確かめずに進めたら null) / done では null */
  report: string | null;
  /**
   * implemented: 確かめ方が自動の ID がすべて通ったか (確かめ方が自動の ID が無ければ true)。
   * done: 文書の検査で直すもの (error) が無かったか
   */
  ok: boolean;
  /** done: 文書の検査の指摘の数 (implemented では 0) */
  issues: number;
  revokedAt?: string;
}

export interface FlowDesignState {
  premise: PremiseApproval | null;
  /** 前の承認 (新しいものが後) */
  history: Array<{ fingerprint: string; approvedAt: string; by: string }>;
  tests: TestsApproval | null;
  testsHistory: Array<{ fingerprint: string; approvedAt: string; by: string }>;
  implemented: StageApproval | null;
  done: StageApproval | null;
}

/** 最後に tazuna pack が作ったパックの段 (当てる前の検査が使う。quick は pack --quick) */
export interface FlowSession {
  stage: GateStage;
  /** 対象の設計書 (ルート相対)。quick と、段を待っている設計書が無いときは null */
  design: string | null;
  packedAt: string;
}

export interface FlowState {
  /** キーは設計書のルート相対パス (`/` 区切り) */
  designs: Record<string, FlowDesignState>;
  session: FlowSession | null;
}

export function flowStatePath(root: string): string {
  return join(stateDir(root), FLOW_FILE);
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");
const isFingerprint = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const optionalString = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";

function readApproval(raw: unknown): PremiseApproval | null {
  if (!isObject(raw)) return null;
  const { fingerprint, approvedAt, by, items, purpose, outOfScope, revokedAt, rules } = raw;
  if (!isFingerprint(fingerprint) || typeof approvedAt !== "string" || typeof by !== "string" || !optionalString(revokedAt)) return null;
  if (!isStringArray(purpose) || !isStringArray(outOfScope) || !Array.isArray(items)) return null;
  const stored: StoredItem[] = [];
  for (const item of items) {
    if (!isObject(item) || typeof item["id"] !== "string" || typeof item["text"] !== "string") return null;
    stored.push({ id: item["id"], text: item["text"] });
  }
  // 決まりの記録は表示にだけ使う (形が違えば無かったものとして扱う)
  const storedRules =
    rules === undefined
      ? undefined
      : isObject(rules) && isFingerprint(rules["sha256"]) && isStringArray(rules["lines"])
        ? { sha256: rules["sha256"], lines: rules["lines"] }
        : null;
  return {
    fingerprint,
    approvedAt,
    by,
    items: stored,
    purpose,
    outOfScope,
    ...(revokedAt === undefined ? {} : { revokedAt }),
    ...(storedRules === undefined ? {} : { rules: storedRules }),
  };
}

function readStageApproval(raw: unknown): StageApproval | null {
  if (!isObject(raw)) return null;
  const { approvedAt, by, premise, tests, report, ok, issues, revokedAt } = raw;
  if (typeof approvedAt !== "string" || typeof by !== "string" || !isFingerprint(premise) || !isFingerprint(tests)) return null;
  if ((report !== null && typeof report !== "string") || typeof ok !== "boolean" || !optionalString(revokedAt)) return null;
  if (typeof issues !== "number" || !Number.isInteger(issues) || issues < 0) return null;
  return { approvedAt, by, premise, tests, report, ok, issues, ...(revokedAt === undefined ? {} : { revokedAt }) };
}

function readTestsApproval(raw: unknown): TestsApproval | null {
  if (!isObject(raw)) return null;
  const { fingerprint, approvedAt, by, premise, files, rows, revokedAt, redCheck, items } = raw;
  if (!isFingerprint(fingerprint) || !isFingerprint(premise) || typeof approvedAt !== "string" || typeof by !== "string") return null;
  if (!optionalString(revokedAt) || !Array.isArray(files) || !Array.isArray(rows)) return null;
  const digests: TestFileDigest[] = [];
  for (const f of files) {
    if (!isObject(f) || typeof f["path"] !== "string" || !isFingerprint(f["sha256"])) return null;
    // 行ごとの指紋は形が合うときだけ使う (合わなければ、ファイルの中身が同じときだけ同じテストとみなす)
    const lines = f["lines"];
    const validLines = Array.isArray(lines) && lines.every((l) => typeof l === "string" && /^[0-9a-f]{8}$/.test(l));
    digests.push({ path: f["path"], sha256: f["sha256"], ...(validLines ? { lines: lines as string[] } : {}) });
  }
  const stored: StoredCoverageRow[] = [];
  for (const r of rows) {
    if (!isObject(r) || typeof r["id"] !== "string" || !isStringArray(r["refs"])) return null;
    stored.push({ id: r["id"], refs: r["refs"] });
  }
  const check = readRedCheck(redCheck);
  const storedItems =
    Array.isArray(items) && items.every((i) => isObject(i) && typeof i["id"] === "string" && typeof i["text"] === "string")
      ? items.map((i) => ({ id: (i as Record<string, string>)["id"] as string, text: (i as Record<string, string>)["text"] as string }))
      : undefined;
  return {
    fingerprint,
    approvedAt,
    by,
    premise,
    files: digests,
    rows: stored,
    ...(revokedAt === undefined ? {} : { revokedAt }),
    ...(check === undefined ? {} : { redCheck: check }),
    ...(storedItems === undefined ? {} : { items: storedItems }),
  };
}

/** 形の合わないものは「確かめていない」(null) として扱う。無ければ undefined */
function readRedCheck(raw: unknown): RedCheck | null | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw) || typeof raw["report"] !== "string") return null;
  const { checked, red, green, none } = raw;
  const blocked = raw["blocked"] ?? [];
  if (!isStringArray(checked) || !isStringArray(red) || !isStringArray(green) || !isStringArray(none) || !isStringArray(blocked)) return null;
  const { asIs, pinned, misread } = raw;
  const asIsPart =
    isStringArray(asIs) && isStringArray(pinned) && isStringArray(misread) && asIs.length > 0 ? { asIs, pinned, misread } : {};
  return { report: raw["report"], checked, red, green, none, blocked, ...asIsPart };
}

const readHistory = (raw: unknown): Array<{ fingerprint: string; approvedAt: string; by: string }> =>
  Array.isArray(raw)
    ? raw
        .filter(
          (h): h is { fingerprint: string; approvedAt: string; by: string } =>
            isObject(h) && isFingerprint(h["fingerprint"]) && typeof h["approvedAt"] === "string" && typeof h["by"] === "string",
        )
        .map((h) => ({ fingerprint: h.fingerprint, approvedAt: h.approvedAt, by: h.by }))
    : [];

const GATE_STAGES: readonly GateStage[] = ["premise", "tests", "implement", "record", "done", "quick"];

function readSession(raw: unknown): FlowSession | null {
  if (!isObject(raw)) return null;
  const { stage, design, packedAt } = raw;
  if (typeof stage !== "string" || !(GATE_STAGES as readonly string[]).includes(stage)) return null;
  if (design !== null && typeof design !== "string") return null;
  if (typeof packedAt !== "string") return null;
  return { stage: stage as GateStage, design, packedAt };
}

const emptyState = (): FlowState => ({ designs: Object.create(null) as Record<string, FlowDesignState>, session: null });

/** 記録を読む。無い・読めない・形が違うものは空 (記録が壊れていれば warning を返す) */
export function readFlowState(root: string): { state: FlowState; warning: string | null } {
  let text: string;
  try {
    text = readFileSync(flowStatePath(root), "utf8");
  } catch {
    return { state: emptyState(), warning: null };
  }
  const broken = { state: emptyState(), warning: `${FLOW_FILE} の形が違うため、前提とテストの承認は無いものとして扱います` };
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return broken;
  }
  if (!isObject(raw) || raw["format"] !== FLOW_FORMAT || !isObject(raw["designs"])) return broken;
  // キーは非信頼入力 (__proto__ などで Object の性質を変えさせない)
  const state = emptyState();
  for (const [path, value] of Object.entries(raw["designs"])) {
    if (!isObject(value)) continue;
    state.designs[path] = {
      premise: value["premise"] === null ? null : readApproval(value["premise"]),
      history: readHistory(value["history"]),
      tests: value["tests"] === undefined || value["tests"] === null ? null : readTestsApproval(value["tests"]),
      testsHistory: readHistory(value["testsHistory"]),
      implemented: value["implemented"] === undefined || value["implemented"] === null ? null : readStageApproval(value["implemented"]),
      done: value["done"] === undefined || value["done"] === null ? null : readStageApproval(value["done"]),
    };
  }
  state.session = readSession(raw["session"]);
  return { state, warning: null };
}

/** 別名に書いてから置き換える */
function writeFlowState(root: string, state: FlowState): void {
  mkdirSync(stateDir(root), { recursive: true });
  const path = flowStatePath(root);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ format: FLOW_FORMAT, designs: state.designs, session: state.session }, null, 2)}\n`, "utf8");
  renameSync(temp, path);
}

const blankDesign = (): FlowDesignState => ({ premise: null, history: [], tests: null, testsHistory: [], implemented: null, done: null });

const pushHistory = (
  history: Array<{ fingerprint: string; approvedAt: string; by: string }>,
  approval: { fingerprint: string; approvedAt: string; by: string } | null,
): Array<{ fingerprint: string; approvedAt: string; by: string }> =>
  (approval === null ? history : [...history, { fingerprint: approval.fingerprint, approvedAt: approval.approvedAt, by: approval.by }]).slice(-HISTORY_MAX);

/** 前提の承認を記録する (前の承認は history に移す) */
export function recordPremiseApproval(root: string, designPath: string, approval: PremiseApproval): void {
  const { state } = readFlowState(root);
  const current = state.designs[designPath] ?? blankDesign();
  state.designs[designPath] = {
    ...current,
    premise: approval,
    history: pushHistory(current.history, current.premise?.revokedAt === undefined ? current.premise : null),
  };
  writeFlowState(root, state);
}

/** テストの承認を記録する */
export function recordTestsApproval(root: string, designPath: string, approval: TestsApproval): void {
  const { state } = readFlowState(root);
  const current = state.designs[designPath] ?? blankDesign();
  state.designs[designPath] = {
    ...current,
    tests: approval,
    testsHistory: pushHistory(current.testsHistory, current.tests?.revokedAt === undefined ? current.tests : null),
  };
  writeFlowState(root, state);
}

/** 実装の段から記録の段へ進めた (implemented)、記録の段から完了にした (done) ことを記録する */
export function recordStageApproval(root: string, designPath: string, what: "implemented" | "done", approval: StageApproval): void {
  const { state } = readFlowState(root);
  const current = state.designs[designPath] ?? blankDesign();
  state.designs[designPath] = { ...current, [what]: approval };
  writeFlowState(root, state);
}

/**
 * 承認を取り消す (tazuna flow back)。to は戻す先の段で、その段より後の承認をすべて取り消す
 * (record: 完了 / implement: 実装の済んだ記録と完了 / tests: それとテストの承認 / premise: それと前提の承認)。
 * 取り消した承認は revokedAt を付けて残す (承認し直すとき、変わった所を見せる)
 */
export function revokeApproval(root: string, designPath: string, to: "premise" | "tests" | "implement" | "record", at: Date): void {
  const { state } = readFlowState(root);
  const current = state.designs[designPath];
  if (current === undefined) return;
  const stamp = at.toISOString();
  const next: FlowDesignState = { ...current };
  const revoke = (a: StageApproval | null): StageApproval | null => (a === null || a.revokedAt !== undefined ? a : { ...a, revokedAt: stamp });
  next.done = revoke(current.done);
  if (to !== "record") next.implemented = revoke(current.implemented);
  if ((to === "tests" || to === "premise") && current.tests !== null && current.tests.revokedAt === undefined) {
    next.tests = { ...current.tests, revokedAt: stamp };
    next.testsHistory = pushHistory(current.testsHistory, current.tests);
  }
  if (to === "premise" && current.premise !== null && current.premise.revokedAt === undefined) {
    next.premise = { ...current.premise, revokedAt: stamp };
    next.history = pushHistory(current.history, current.premise);
  }
  state.designs[designPath] = next;
  writeFlowState(root, state);
}

/** パックの段を記録する (tazuna pack) */
export function recordFlowSession(root: string, session: FlowSession): void {
  const { state, warning } = readFlowState(root);
  // 形の壊れた記録を上書きして承認を消さない (読めないときは書かない)
  if (warning !== null) return;
  state.session = session;
  writeFlowState(root, state);
}
