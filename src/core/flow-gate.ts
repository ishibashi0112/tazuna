/**
 * 開発の流れの「当てる前の段の検査」(v0.32.0、段階 2a) の純粋ロジック。
 *
 * changes.md が変えるファイルを今の段の決まりと比べる。段ごとに changes.md で変えてよいもの:
 *   前提: 文書 (docs/) / テスト: テストのファイル・動作検証の手順 (verify.md)・文書 / 実装: コード・文書 /
 *   記録 (v0.35.0。業務ルール・場面を仕様書へ移す): 文書だけ (設計書の前提も変えない。前提だけを変える changes.md は
 *   仕様の追加として当てる。v0.36.0) / 完了: 実装と同じ /
 *   quick (人が tazuna pack --quick を選んだ小さな変更): すべて
 * 確認用の SQL (checks/*.sql。tazuna-db query に渡す SELECT だけのもの) はどの段でもよい。
 * 前提 (業務ルール・場面) を変える changes.md は文書だけにする (手順文 v15 の「前提の変更」。人が承認し直す)。
 *
 * 厳しさ (tazuna.config.json の flow.strictness): record (既定。外れても当てて、外れたことを履歴とコミットに残す) /
 * standard (外れたら何も当てずに失敗レポートを返す)。設定は changes.md からは変えられない (flowSettingsChanged)。
 * ファイル I/O はしない
 */
import { TOOL_NAME } from "../brand.ts";
import { isTestPath } from "./verify-flags.ts";

export type FlowStage = "premise" | "tests" | "implement" | "record" | "done";
/** 当てる前の検査で使う段 (quick は人が選んだ小さな変更で、段を分けない) */
export type GateStage = FlowStage | "quick";

export const FLOW_STAGES: readonly FlowStage[] = ["premise", "tests", "implement", "record", "done"];

export const STAGE_LABELS: Readonly<Record<GateStage, string>> = {
  premise: "前提",
  tests: "テスト",
  implement: "実装",
  record: "記録",
  done: "完了",
  quick: "quick (小さな変更)",
};

/**
 * 開発の流れの厳しさ。記録 = 段の外の変更も当てて残す / 標準 = 段の外の変更を止める /
 * 厳格 = 標準に加えて、コメントと文書の検査の指摘も止める (段を進めるのも、確かめるものが残れば止める。v0.37.0)
 */
export type Strictness = "record" | "standard" | "strict";

export const STRICTNESS_LABELS: Readonly<Record<Strictness, string>> = { record: "記録", standard: "標準", strict: "厳格" };

/** flow status の説明 */
export const STRICTNESS_DESCRIPTIONS: Readonly<Record<Strictness, string>> = {
  record: "段の外の変更も当てて、履歴とコミットに残す",
  standard: "段の外の変更は当てずに失敗レポートを返す",
  strict: "段の外の変更と、コメント・文書の検査の指摘は当てずに失敗レポートを返す。段を進めるのも確かめるもの (!) が残れば止める",
};

/** 段の外の変更を止めるか (標準と厳格) */
export const blocksOutside = (strictness: Strictness): boolean => strictness !== "record";

export interface FlowSettings {
  strictness: Strictness;
}

export const DEFAULT_FLOW_SETTINGS: FlowSettings = { strictness: "record" };

/** tazuna.config.json の flow を読む (無ければ既定。形が違えば既定と message) */
export function parseFlowSettings(raw: unknown): { settings: FlowSettings; message: string | null } {
  if (raw === undefined) return { settings: DEFAULT_FLOW_SETTINGS, message: null };
  const fail = (message: string): { settings: FlowSettings; message: string } => ({ settings: DEFAULT_FLOW_SETTINGS, message });
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail("flow はオブジェクトで書いてください");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (k !== "strictness") return fail(`flow に知らない項目 "${k}" があります`);
  const value = r["strictness"];
  if (value === undefined) return { settings: DEFAULT_FLOW_SETTINGS, message: null };
  if (value === "record" || value === "記録") return { settings: { strictness: "record" }, message: null };
  if (value === "standard" || value === "標準") return { settings: { strictness: "standard" }, message: null };
  if (value === "strict" || value === "厳格") return { settings: { strictness: "strict" }, message: null };
  return fail(`flow.strictness は "record" (記録)・"standard" (標準)・"strict" (厳格) のどれかです: ${JSON.stringify(value)}`);
}

/**
 * 設定ファイル (JSON) の変更が flow を変えるか。変更後を JSON として読めないときは、変更前に flow があれば
 * 変えるものとみなす (壊して既定の厳しさに戻させない)
 */
export function flowSettingsChanged(beforeText: string | null, afterText: string | null): boolean {
  const flowOf = (text: string | null): { ok: true; value: string } | { ok: false } => {
    if (text === null) return { ok: true, value: "undefined" };
    try {
      const parsed: unknown = JSON.parse(text.replace(/^﻿/, ""));
      const flow = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>)["flow"] : undefined;
      return { ok: true, value: JSON.stringify(flow) ?? "undefined" };
    } catch {
      return { ok: false };
    }
  };
  const before = flowOf(beforeText);
  const after = flowOf(afterText);
  if (!after.ok) return before.ok ? before.value !== "undefined" : false;
  if (!before.ok) return after.value !== "undefined";
  return before.value !== after.value;
}

/** 段の検査で見るファイルの種類 */
export type PathCategory = "docs" | "test" | "check" | "code";

export interface DocsLocations {
  /** 設計書・仕様書のディレクトリ (ルート相対) */
  dirs: readonly string[];
  /** 引継ぎ書 (ルート相対) */
  handoff: string;
  /** プロジェクトの決まり (ルート相対。docs/ の外に置いたとき) */
  rules?: string;
}

const lower = (s: string): string => s.toLowerCase();
const under = (path: string, dir: string): boolean => dir !== "" && lower(path).startsWith(`${lower(dir).replace(/\/+$/, "")}/`);

export function classifyStagePath(path: string, docs: DocsLocations): PathCategory {
  const p = path.replace(/\\/g, "/");
  if (/^checks\/[^/]+\.sql$/i.test(p)) return "check";
  if (/\.verify\.md$/i.test(p)) return "test";
  if (under(p, "docs") || docs.dirs.some((d) => under(p, d)) || lower(p) === lower(docs.handoff) || (docs.rules !== undefined && lower(p) === lower(docs.rules))) {
    return "docs";
  }
  return isTestPath(p) ? "test" : "code";
}

const ALLOWED: Readonly<Record<GateStage, readonly PathCategory[]>> = {
  premise: ["docs", "check"],
  tests: ["docs", "test", "check"],
  implement: ["docs", "code", "check"],
  record: ["docs", "check"],
  done: ["docs", "code", "check"],
  quick: ["docs", "test", "check", "code"],
};

export interface OutsideChange {
  path: string;
  category: PathCategory;
}

export interface StageCheckInput {
  stage: GateStage;
  paths: readonly string[];
  docs: DocsLocations;
  /** 前提 (業務ルール・場面) を変える設計書 (変更後の指紋が今と違うもの) */
  premiseChanges?: readonly string[];
}

export interface StageCheck {
  outside: OutsideChange[];
  /** 前提の変更と、文書以外の変更が 1 つの changes.md に混ざっている (そのとき文書以外のファイル) */
  mixedPremise: OutsideChange[];
}

export function checkStage(input: StageCheckInput): StageCheck {
  const allowed = ALLOWED[input.stage];
  const categorized = input.paths.map((path) => ({ path, category: classifyStagePath(path, input.docs) }));
  const outside = categorized.filter((c) => !allowed.includes(c.category));
  // 記録の段は承認した前提を仕様書へ移すだけ (記録のついでに設計書の業務ルール・場面を変えない)。ただし設計書の前提だけを
  // 変える changes.md (仕様を足す・変える。v0.36.0) は当てる。前提の段に戻り、人が変わった所を見て承認し直すため
  const premiseOnly =
    (input.premiseChanges ?? []).length > 0 && input.paths.every((p) => (input.premiseChanges ?? []).includes(p));
  if (input.stage === "record" && !premiseOnly) {
    for (const path of input.premiseChanges ?? []) {
      if (!outside.some((o) => o.path === path)) outside.push({ path, category: "docs" });
    }
  }
  const premiseChanged = (input.premiseChanges ?? []).length > 0 && input.stage !== "quick" && input.stage !== "record";
  const mixedPremise = premiseChanged
    ? categorized.filter((c) => c.category === "code" || c.category === "test").filter((c) => !outside.some((o) => o.path === c.path))
    : [];
  return { outside, mixedPremise };
}

export const isStageClean = (check: StageCheck): boolean => check.outside.length === 0 && check.mixedPremise.length === 0;

/** 外れたファイルの説明 (段と種類から) */
function outsideReason(stage: GateStage, category: PathCategory): string {
  if (stage === "premise") {
    return category === "test"
      ? "テストのファイル。前提をユーザーが承認した後の、テストの段で出します"
      : "コード。前提をユーザーが承認した後 (テストの段・実装の段) で出します";
  }
  if (stage === "tests") return "テスト以外のコード。テストをユーザーが承認した後の、実装の段で出します";
  if (stage === "record") {
    return category === "docs"
      ? "設計書の業務ルール・場面 (承認した前提)。記録の段では変えずに、仕様書へ同じ ID のまま移します (仕様を足す・変えるときは、設計書だけの changes.md にします)"
      : category === "test"
        ? "テストのファイル。記録の段では文書だけを変えます"
        : "コード。記録の段では文書だけを変えます (実装を直すときはユーザーが実装の段に戻します)";
  }
  return "テストのファイル。ユーザーが承認したテストは、実装の段では変えられません";
}

const ALLOWED_TEXT: Readonly<Record<FlowStage, string>> = {
  premise: "設計書などの文書 (docs/) と確認用の SQL (checks/*.sql)",
  tests: "テストのファイル・動作検証の手順 (verify.md)・確認用の SQL (checks/*.sql)・文書 (docs/)",
  implement: "テスト以外のコード・文書 (docs/)・確認用の SQL (checks/*.sql)",
  record: "文書 (docs/。設計書の業務ルール・場面は、設計書だけを直す changes.md のときだけ) と確認用の SQL (checks/*.sql)",
  done: "テスト以外のコード・文書 (docs/)・確認用の SQL (checks/*.sql)",
};

const REQUEST_TEXT: Readonly<Record<FlowStage, string>> = {
  premise: "設計書 (docs/) だけの changes.md を出し直してください。コードとテストは、ユーザーが前提を承認してから次の段で出します。",
  tests:
    "テスト・手順だけの changes.md を出し直してください。テストが呼ぶメソッドや画面の部品がまだ無くても、コードは足さずにテストだけを書きます (実装の段で作ります)。",
  implement:
    "テストのファイルを含めない changes.md を出し直してください。承認済みのテストに誤りがある、またはテストを足す必要があると考えるなら、コードの変更を出さずに、どのテストのどこが・なぜ違うかだけを書いて回答を終えてください (ユーザーがテストの段に戻して直します)。",
  record:
    "仕様書・引継ぎ書など文書だけの changes.md を出し直してください (設計書の業務ルール・場面は変えません)。コードやテスト、承認した前提に直す所が見つかったなら、変更を出さずに、どこが・なぜかだけを書いて回答を終えてください (ユーザーが前の段に戻して直します)。ユーザーが業務ルール・場面を足す・変えるよう頼んだのなら、仕様書は変えずに設計書だけの changes.md にしてください。",
  done:
    "テストのファイルを含めない changes.md を出し直してください。承認済みのテストを直す必要があると考えるなら、コードの変更を出さずに、どのテストのどこが・なぜ違うかだけを書いて回答を終えてください。",
};

/** 段の検査で止めたときのレポート (AI に貼る)。純粋関数 */
export function buildStageReport(input: { stage: FlowStage; design: string | null; check: StageCheck }): string {
  const { stage, design, check } = input;
  const where = design === null ? "" : ` (設計書 ${design})`;
  const parts: string[] = [
    `受け取った changes.md には、開発の流れの今の段で出せない変更が入っています。${TOOL_NAME} は何も書き込んでいません (all-or-nothing)。`,
    "",
    "## 今の段",
    "",
    `今は「${STAGE_LABELS[stage]}」の段です${where}。この段の changes.md に含めてよいのは、${ALLOWED_TEXT[stage]}です。`,
    "段はユーザーが承認して進めます (前提 → テスト → 実装 → 記録)。",
  ];
  if (check.outside.length > 0) {
    parts.push("", "## この段で変えられないファイル", "");
    for (const o of check.outside) parts.push(`- ${o.path} (${outsideReason(stage, o.category)})`);
  }
  if (check.mixedPremise.length > 0) {
    parts.push(
      "",
      "## 前提の変更と、ほかの変更が混ざっています",
      "",
      "設計書の業務ルール・場面 (前提) を変える changes.md に、次のファイルの変更も入っています。前提の変更は設計書だけの changes.md で出し、CHANGES の概要に「前提の変更: 」で始まる行で理由を書いてください (ユーザーが承認し直してから続けます)。",
      "",
      ...check.mixedPremise.map((o) => `- ${o.path}`),
    );
  }
  parts.push("", "## 依頼", "", check.outside.length > 0 ? REQUEST_TEXT[stage] : "前提の変更だけの changes.md を出し直してください。", "");
  return parts.join("\n");
}

/** 段の検査の端末の 1 行 (記録のとき・dry-run)。純粋関数 */
export function describeStageCheck(input: { stage: GateStage; design: string | null; strictness: Strictness; check: StageCheck }): string[] {
  const { stage, design, strictness, check } = input;
  const where = design === null ? "" : ` (${design})`;
  if (isStageClean(check)) return [`開発の流れ: ${STAGE_LABELS[stage]}の段${where}。段の外の変更はありません`];
  const lines = [`開発の流れ: ${STAGE_LABELS[stage]}の段${where}。段の外の変更 ${check.outside.length + check.mixedPremise.length} 件`];
  for (const o of check.outside) lines.push(`  ${o.path} (${stage === "quick" ? "" : outsideReason(stage, o.category)})`);
  for (const o of check.mixedPremise) lines.push(`  ${o.path} (前提の変更と混ざっている)`);
  if (strictness === "record") {
    lines.push(`  厳しさが「記録」のため当てて、段の外の変更として履歴とコミットに残します (止めるには tazuna.config.json の flow.strictness を "standard" に)`);
  }
  return lines;
}

/** 当てたときに履歴 (manifest) に残す段の記録 (コミットの Tazuna-Flow: の stage と outside に使う) */
export interface ApplyFlowRecord {
  stage: GateStage;
  design: string | null;
  /** 段の外の変更 (厳しさが記録のとき当てたもの) */
  outside: string[];
}

const GATE_STAGE_VALUES: readonly string[] = ["premise", "tests", "implement", "record", "done", "quick"];

/** manifest の flow を読む (非信頼入力。形が違えば null) */
export function readApplyFlowRecord(raw: unknown): ApplyFlowRecord | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const { stage, design, outside } = r;
  if (typeof stage !== "string" || !GATE_STAGE_VALUES.includes(stage)) return null;
  if (design !== null && typeof design !== "string") return null;
  if (!Array.isArray(outside) || !outside.every((p) => typeof p === "string")) return null;
  return { stage: stage as GateStage, design, outside: outside as string[] };
}

/** changes.md が設定ファイルの flow を変えようとしたときのレポート (AI に貼る)。厳しさによらず当てない */
export function buildFlowSettingsReport(fileName: string): string {
  return [
    `受け取った changes.md は ${fileName} の flow (開発の流れの厳しさ) を変えています。${TOOL_NAME} は何も書き込んでいません (all-or-nothing)。`,
    "",
    "## 依頼",
    "",
    `flow の設定はユーザーが直接編集するものです。${fileName} の flow を変えない changes.md を出し直してください (ほかの項目の変更は含めて構いません)。`,
    "",
  ].join("\n");
}
