/**
 * tazuna verify の記録・レポート・コミットの記録 (Tazuna-Verified:)。純粋関数 (v0.30.0)。
 *
 * 記録 (VerifyRecord) は .tazuna/reports/<ID>.json、人が読むレポートは同じ名前の .md (infra/verify.ts)。
 * 記録には、走らせる前のファイルの指紋 (HEAD との差のあるファイルの SHA-256) を入れ、コミットのときに
 * 同じ中身か確かめて「検証したコードをコミットした」ことを示す。コミットには件数と指紋だけを書く
 * (データの値・ログは入れない)
 */
import { describeCommentStats, type CommentStats } from "./comment-check.ts";
import { COVERAGE_FORMAT_LABELS, coverageTotals, describeCoverage, type CoverageRecord } from "./coverage.ts";
import { createHash } from "node:crypto";
import { buildFlowReportSection, flowSuccessLines, type FlowVerifyRecord } from "./flow-results.ts";
import { maskCredentials } from "./mask.ts";
import { countByKind, describeFlag, describeFlagLine, REVIEW_KINDS, REVIEW_LABELS, type ReviewFlag } from "./verify-flags.ts";
import { describeCounts, type TestCounts } from "./verify-results.ts";

export const VERIFIED_TRAILER = "Tazuna-Verified";
export const APPROVED_TRAILER = "Tazuna-Approved";
export const RECORD_FORMAT = "tazuna-verify-1";

export type StepStatus =
  | "passed"
  | "failed"
  /** 起動できなかった (コマンドが無いなど) */
  | "error"
  | "timeout"
  /** Ctrl+C などで止まった */
  | "interrupted"
  /** 前の手順が失敗したため走らせていない */
  | "not-run";

export interface StepRecord {
  name: string;
  key: string;
  kind: "msbuild" | "command";
  /** 表示用のコマンドの行 */
  command: string;
  status: StepStatus;
  exitCode: number | null;
  durationMs: number;
  tests: TestCounts | null;
  /** 補足 (結果のファイルを読めなかった理由・テストが 0 件など) */
  notes: string[];
}

/** HEAD と中身の違うファイル (ルートからの相対・`/` 区切り)。sha256 が null なら消したファイル */
export interface FileFingerprint {
  path: string;
  sha256: string | null;
}

export interface DefinitionApproval {
  path: string;
  sha256: string | null;
  /** 承認した人 (git の user.name。無ければ OS のユーザー名) */
  by: string;
  at: string;
  /** 前の検証で承認したもの (同じ中身なので聞き直さなかった) */
  earlier: boolean;
}

/** 人が確かめる印の承認 */
export interface FlagApproval {
  by: string;
  at: string;
  /** 前の検証で承認したもの (同じ中身なので聞き直さなかった) */
  earlier: boolean;
}

export type ReviewedFlag = ReviewFlag & { approval: FlagApproval | null };

/** 検証の後に人が確かめる所 (core/verify-flags.ts) */
export interface ReviewRecord {
  flags: ReviewedFlag[];
  /** 規則を読めなかった・見なかったファイルなど */
  notes: string[];
}

export interface VerifyRecord {
  format: typeof RECORD_FORMAT;
  id: string;
  startedAt: string;
  finishedAt: string;
  /** tazuna の版 (「tazuna 0.30.0」) */
  tool: string;
  /** git のリポジトリでなければ null。head はコミットが無ければ null */
  git: { head: string | null } | null;
  /** 直近の適用 (履歴の ID と件名) */
  history: { id: string; subject: string } | null;
  /** 走らせる前の、HEAD と中身の違うファイル */
  files: FileFingerprint[];
  /** HEAD からの増減の行数 (数えられなければ null) */
  lines: { added: number; removed: number } | null;
  /** 走らせている間に中身が変わったファイル (このファイルを含むコミットは「検証の後に変更あり」になる) */
  changedDuringRun: string[];
  /** 走らせる前に人が見た、ビルド・テストの定義の変更 */
  definitions: DefinitionApproval[];
  steps: StepRecord[];
  outcome: "passed" | "failed" | "interrupted";
  /** 人が確かめる所。すべて通ったとき (テストの段で正しく落ちたときも) だけ見る (通らなければ null) */
  review: ReviewRecord | null;
  /**
   * 開発の流れの ID ごとの結果 (v0.33.0。前提を承認した設計書があるときだけ。0.32.0 以前の記録には無い)
   */
  flow?: FlowVerifyRecord;
  /** HEAD から足した・変えた行のコメント (v0.37.0。コメントを読める言語の行が無ければ無い) */
  comments?: CommentStats;
  /**
   * 変えた行がテストで動いたか (v0.38.0。PC ごとの設定の手順に coverage があり、すべての手順が通ったときだけ)
   */
  coverage?: CoverageRecord;
}

/** テストの段で、新しいテストが正しく落ちた記録 (失敗は正しい結果) */
export const isExpectedRed = (record: VerifyRecord): boolean => record.outcome === "failed" && record.flow?.expectedRed === true;

/** まだ承認していない印 */
export const pendingFlags = (record: VerifyRecord): ReviewedFlag[] => (record.review?.flags ?? []).filter((f) => f.approval === null);

export function recordOutcome(steps: readonly StepRecord[]): VerifyRecord["outcome"] {
  if (steps.some((s) => s.status === "interrupted")) return "interrupted";
  if (steps.some((s) => s.status === "failed" || s.status === "error" || s.status === "timeout")) return "failed";
  return "passed";
}

/** ファイルの指紋をまとめた 1 つの指紋 (SHA-256 の先頭 12 桁)。並びによらない */
export function filesFingerprint(files: readonly FileFingerprint[]): string {
  const lines = files.map((f) => `${f.path}\u0000${f.sha256 ?? "-"}\n`).sort();
  return createHash("sha256").update(lines.join(""), "utf8").digest("hex").slice(0, 12);
}

export function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  return sec % 60 === 0 ? `${min} 分` : `${min} 分 ${sec % 60} 秒`;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");
/** ISO 8601 を、この PC の時刻で「2026-11-28 14:05」にする */
export function localTime(iso: string, seconds = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const base = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return seconds ? `${base}:${pad2(d.getSeconds())}` : base;
}

const STATUS_LABEL: Record<StepStatus, string> = {
  passed: "OK",
  failed: "NG",
  error: "起動できず",
  timeout: "時間切れ",
  interrupted: "中断",
  "not-run": "未実行",
};

/** コミットの記録の 1 手順分 (「build=ok」「test=128/128」「test=ng(126/128)」) */
export function stepToken(step: StepRecord): string {
  const tests = step.tests === null ? null : `${step.tests.passed + step.tests.flaky}/${step.tests.total - step.tests.skipped}`;
  switch (step.status) {
    case "passed":
      return `${step.key}=${tests ?? "ok"}`;
    case "not-run":
      return `${step.key}=-`;
    case "interrupted":
      return `${step.key}=stopped`;
    default:
      return `${step.key}=${tests === null ? "ng" : `ng(${tests})`}`;
  }
}

/** コミットに書く記録の状態 */
export type VerifiedState =
  /** 検証していない (記録が無い・別のコミットの上で検証した・コミットするファイルが無い) */
  | { kind: "none" }
  /** 検証した後に、コミットするファイルの中身が変わった */
  | { kind: "stale"; record: VerifyRecord }
  /** コミットするファイルの中身が、検証したときと同じ */
  | { kind: "matched"; record: VerifyRecord; files: FileFingerprint[]; extra: number };

/**
 * 直近の記録とコミットするファイルを突き合わせる。
 * @param current いまの HEAD と、HEAD と中身の違うファイル
 * @param commitPaths コミットするファイル (ルートからの相対)
 * @param keyOf パスを比べる形にする (Windows・macOS は大文字小文字を区別しないなど)
 */
export function matchVerifyRecord(
  record: VerifyRecord | null,
  current: { head: string | null; files: readonly FileFingerprint[] },
  commitPaths: readonly string[],
  keyOf: (path: string) => string,
): VerifiedState {
  if (record === null || record.git === null || record.git.head !== current.head) return { kind: "none" };
  const wanted = new Set(commitPaths.map(keyOf));
  const committing = current.files.filter((f) => wanted.has(keyOf(f.path)));
  if (committing.length === 0) return { kind: "none" };
  const verified = new Map(record.files.map((f) => [keyOf(f.path), f.sha256]));
  const during = new Set(record.changedDuringRun.map(keyOf));
  for (const f of committing) {
    const k = keyOf(f.path);
    if (!verified.has(k) || verified.get(k) !== f.sha256 || during.has(k)) return { kind: "stale", record };
  }
  const committed = new Set(committing.map((f) => keyOf(f.path)));
  const extra = record.files.filter((f) => !committed.has(keyOf(f.path))).length;
  return { kind: "matched", record, files: committing, extra };
}

/** コミットのメッセージの末尾に足す行 (Tazuna-Verified: ...) */
export function verifiedTrailer(state: VerifiedState): string {
  switch (state.kind) {
    case "none":
      return `${VERIFIED_TRAILER}: none`;
    case "stale":
      return `${VERIFIED_TRAILER}: stale report=${state.record.id}`;
    case "matched": {
      const { record } = state;
      // テストの段で正しく落ちた (今のコードで落ちることを確かめた) ものは red
      const lead = record.outcome === "passed" ? [] : [isExpectedRed(record) ? "red" : record.outcome === "failed" ? "failed" : "stopped"];
      const parts = [
        ...lead,
        ...record.steps.map(stepToken),
        ...coverageTokens(record),
        `files=${filesFingerprint(state.files)}`,
        ...(state.extra > 0 ? [`extra=${state.extra}`] : []),
        `report=${record.id}`,
      ];
      return `${VERIFIED_TRAILER}: ${parts.join(" ")}`;
    }
  }
}

/**
 * 変えた行がテストで動いたか (` cov=38/40`: テストで実行される変えた行 40 のうち 38 が動いた。` nocov=1`: 測っていない言語の
 * ファイルが 1 つ)。手順に coverage が無ければ付けない
 */
function coverageTokens(record: VerifyRecord): string[] {
  if (record.coverage === undefined) return [];
  const t = coverageTotals(record.coverage);
  return [...(t.executable > 0 ? [`cov=${t.covered}/${t.executable}`] : []), ...(t.unmeasured > 0 ? [`nocov=${t.unmeasured}`] : [])];
}

/** コミットの記録に使う印の種類の短い名前 (定義の変更は defs) */
const KIND_KEYS: Readonly<Record<ReviewFlag["kind"], string>> = {
  tests: "tests",
  db: "db",
  ops: "ops",
  review: "review",
  untested: "untested",
  uncovered: "uncovered",
};

/**
 * 人の承認の記録 (Tazuna-Approved: ...)。走らせる前に確かめた定義の変更と、検証の後の印。どちらも無ければ null。
 * 「defs=1 db=1 report=<ID> by=名前」、未承認の印があれば「pending db=1 report=<ID>」(未承認の分だけ数える)
 */
export function approvedTrailer(state: VerifiedState): string | null {
  if (state.kind !== "matched") return null;
  const { record } = state;
  const flags = record.review?.flags ?? [];
  if (record.definitions.length === 0 && flags.length === 0) return null;
  const pending = flags.filter((f) => f.approval === null);
  if (pending.length > 0) {
    const counts = countByKind(pending).map((c) => `${KIND_KEYS[c.kind]}=${c.count}`);
    return `${APPROVED_TRAILER}: pending ${counts.join(" ")} report=${record.id}`;
  }
  const counts = [
    ...(record.definitions.length > 0 ? [`defs=${record.definitions.length}`] : []),
    ...countByKind(flags).map((c) => `${KIND_KEYS[c.kind]}=${c.count}`),
  ];
  const names = [...new Set([...record.definitions.map((d) => d.by), ...flags.flatMap((f) => (f.approval === null ? [] : [f.approval.by]))])];
  return `${APPROVED_TRAILER}: ${counts.join(" ")} report=${record.id} by=${names.join(", ")}`;
}

/** 人の確認の 1 行の要約 (「人の確認: 3 か所 (承認: 山田)」「人の確認: 1 か所が未承認」)。印が無ければ null */
export function describeReview(record: VerifyRecord): string | null {
  const flags = record.review?.flags ?? [];
  if (flags.length === 0) return null;
  const pending = flags.filter((f) => f.approval === null).length;
  if (pending > 0) return `人の確認: ${flags.length} か所のうち ${pending} か所が未承認`;
  const names = [...new Set(flags.flatMap((f) => (f.approval === null ? [] : [f.approval.by])))];
  return `人の確認: ${flags.length} か所 (承認: ${names.join("、")})`;
}

/** コミットの前の画面に出す 1 行 (記録の意味) */
export function describeVerifiedState(state: VerifiedState): string {
  switch (state.kind) {
    case "none":
      return "検証の記録: なし (このコミットのファイルを tazuna verify で検証していません)";
    case "stale":
      return `検証の記録: 検証の後に変更あり (レポート ${state.record.id} の後にファイルが変わっています)`;
    case "matched": {
      const result =
        state.record.outcome === "passed"
          ? "すべて通過"
          : isExpectedRed(state.record)
            ? "テストの段で新しいテストが今のコードで落ちることを確認"
            : state.record.outcome === "failed"
              ? "失敗"
              : "中断";
      const extra = state.extra > 0 ? `。検証したときは、このコミットに入らない変更が ${state.extra} ファイルありました` : "";
      const review = describeReview(state.record);
      return `検証の記録: ${result} (レポート ${state.record.id}${extra})${review === null ? "" : `。${review}`}`;
    }
  }
}

// ---- 人が読むレポート ----

const cell = (s: string): string => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");

function outcomeLine(record: VerifyRecord): string {
  if (record.outcome === "passed") return "✓ すべて通過";
  if (isExpectedRed(record)) return "✓ テストの段: 新しいテストが今のコードで落ちることを確かめました (失敗は正しい結果)";
  const bad = record.steps.find((s) => s.status !== "passed" && s.status !== "not-run");
  if (record.outcome === "interrupted") return `– 中断${bad === undefined ? "" : ` (${bad.name})`}`;
  return `✗ 失敗${bad === undefined ? "" : ` (${bad.name}: ${STATUS_LABEL[bad.status]})`}`;
}

function linesLabel(lines: VerifyRecord["lines"]): string {
  return lines === null ? "" : ` +${lines.added} −${lines.removed}`;
}

/** .tazuna/reports/<ID>.md (上司・レビューの代わりに見せる 1 回分のレポート) */
export function buildReportMarkdown(record: VerifyRecord): string {
  const out: string[] = [];
  out.push(`# 検証レポート ${localTime(record.startedAt)}`, "");
  out.push(`結果: ${outcomeLine(record)}`);
  if (record.history !== null) out.push(`件名: ${record.history.subject} (履歴 ${record.history.id})`);
  const base =
    record.git === null ? "git のリポジトリではないため、HEAD との差は取れません" : `HEAD ${record.git.head === null ? "(コミットなし)" : record.git.head.slice(0, 12)} からの差`;
  out.push(`変更: ${record.files.length} ファイル${linesLabel(record.lines)} (${base})`);
  if (record.comments !== undefined) out.push(`コメント: ${describeCommentStats(record.comments)}`);
  if (record.coverage !== undefined) out.push(`テスト: ${describeCoverage(record.coverage)}`);
  out.push("");

  out.push("## 検証 (tazuna が実行)", "");
  out.push("| 検証 | コマンド | 結果 | 件数 | 時間 |", "| --- | --- | --- | --- | --- |");
  for (const s of record.steps) {
    const counts = s.tests === null ? "" : describeCounts(s.tests);
    const exit = s.status === "failed" && s.exitCode !== null && s.exitCode !== 0 ? ` (終了コード ${s.exitCode})` : "";
    const time = s.status === "not-run" ? "" : formatDuration(s.durationMs);
    out.push(`| ${cell(s.name)} | \`${cell(s.command)}\` | ${STATUS_LABEL[s.status]}${exit} | ${cell(counts)} | ${time} |`);
  }
  const notes = record.steps.flatMap((s) => s.notes.map((n) => `- ${s.name}: ${n}`));
  const failedNames = record.steps.flatMap((s) => (s.tests?.failedNames ?? []).map((n) => `- ${s.name}: ${n}`));
  if (notes.length > 0) out.push("", ...notes);
  if (failedNames.length > 0) out.push("", "失敗したテスト:", ...failedNames);
  out.push("");

  if (record.flow !== undefined) {
    out.push(...buildFlowReportSection(record.flow, (iso) => localTime(iso), record.coverage === undefined ? null : describeCoverage(record.coverage)));
  }

  out.push(...coverageSection(record));

  out.push(...reviewSection(record));

  out.push("## ビルド・テストの定義の変更", "");
  if (record.definitions.length === 0) {
    out.push("なし (.sln・.vbproj・package.json・テストの設定などの変更はありませんでした)");
  } else {
    out.push("走らせる前に人が差分を見て OK したもの:", "", "| ファイル | 承認 |", "| --- | --- |");
    for (const d of record.definitions) {
      const when = `${cell(d.by)} ${localTime(d.at)}${d.earlier ? " (前の検証で承認済み・同じ中身)" : ""}`;
      out.push(`| ${cell(d.path)}${d.sha256 === null ? " (削除)" : ""} | ${when} |`);
    }
  }
  out.push("");

  out.push("## 結果とコードの結びつき", "");
  if (record.git === null) {
    out.push("git のリポジトリではないため、ファイルの指紋は取っていません");
  } else {
    out.push(`検証したファイルの指紋: ${filesFingerprint(record.files)} (${record.files.length} ファイル)`);
    out.push("コミットのときに中身が同じなら、コミットのメッセージに Tazuna-Verified: と指紋が残ります", "");
    if (record.files.length > 0) {
      out.push("| ファイル | SHA-256 (先頭 12 桁) |", "| --- | --- |");
      for (const f of record.files) out.push(`| ${cell(f.path)} | ${f.sha256 === null ? "(削除)" : f.sha256.slice(0, 12)} |`);
    }
    if (record.changedDuringRun.length > 0) {
      out.push("", "検証の途中で中身が変わったファイル (これを含むコミットは「検証の後に変更あり」になります):");
      for (const p of record.changedDuringRun) out.push(`- ${p}`);
    }
  }
  out.push("", `${record.tool} / レポート ${record.id} (${localTime(record.startedAt, true)} 〜 ${localTime(record.finishedAt, true)})`, "");
  return out.join("\n");
}

/** レポートの「変えた行とテスト」の節 (手順に coverage があるときだけ) */
function coverageSection(record: VerifyRecord): string[] {
  const c = record.coverage;
  if (c === undefined) return [];
  const out: string[] = ["## 変えた行とテスト", ""];
  out.push(`${describeCoverage(c)}。どのテストも通らなかった行は「人の確認」に載せています`, "");
  const STATE: Readonly<Record<string, string>> = { measured: "", "not-loaded": "カバレッジに載っていない", unmeasured: "測っていない言語" };
  if (c.files.length > 0) {
    out.push("| ファイル | 変えた行 | テストで実行される行 | 動いた行 | 備考 |", "| --- | --- | --- | --- | --- |");
    for (const f of c.files) {
      out.push(`| ${cell(f.path)} | ${f.changed} | ${f.state === "unmeasured" ? "-" : f.executable} | ${f.state === "unmeasured" ? "-" : f.covered} | ${STATE[f.state] ?? ""} |`);
    }
    out.push("");
  }
  const read = c.sources.filter((s) => s.format !== null);
  if (read.length > 0) {
    out.push(`読んだカバレッジ: ${read.map((s) => `${cell(s.path)} (${s.step}、${s.format === null ? "" : COVERAGE_FORMAT_LABELS[s.format]}、${s.entries} ファイル)`).join(" / ")}`);
  }
  for (const n of c.notes) out.push(`- ${n}`);
  out.push(
    "",
    "数えるのは HEAD から足した・変えた行のうち、コメント・空行・記号だけの行を除いたもので、カバレッジのファイルに載っている行 (ツールが実行の単位とみなす行) だけです",
    "",
  );
  return out;
}

/** レポートの「人の確認」の節 */
function reviewSection(record: VerifyRecord): string[] {
  const out: string[] = [];
  if (record.review === null) {
    out.push("## 人の確認", "");
    out.push(
      record.outcome === "passed" || isExpectedRed(record)
        ? "見ていません (git のリポジトリではないため、変更の行が分かりません)"
        : "検証が通っていないため、まだ見ていません",
      "",
    );
    return out;
  }
  const { flags, notes } = record.review;
  const pending = flags.filter((f) => f.approval === null).length;
  const head = flags.length === 0 ? "なし" : pending > 0 ? `${flags.length} か所 (未承認 ${pending})` : `${flags.length} か所 (すべて承認)`;
  out.push(`## 人の確認: ${head}`, "");
  for (const f of flags) {
    out.push(`### ${describeFlag(f)}`, "");
    out.push(
      f.approval === null
        ? "承認: **未承認**"
        : `承認: ${f.approval.by} ${localTime(f.approval.at)}${f.approval.earlier ? " (前の検証で承認済み・同じ中身)" : ""}`,
    );
    if (f.lines.length > 0) {
      const body = [...f.lines.map(describeFlagLine), ...(f.more > 0 ? [`… (ほか ${f.more} 行)`] : [])].join("\n");
      const fence = fenceFor(body);
      out.push("", `${fence}text`, body, fence);
    }
    out.push("");
  }
  const none = REVIEW_KINDS.filter((k) => !flags.some((f) => f.kind === k)).map((k) => `${REVIEW_LABELS[k]}なし`);
  if (none.length > 0) out.push(`自動で済んだ確認: ${none.join(" / ")}`, "");
  for (const n of notes) out.push(`- ${n}`);
  if (notes.length > 0) out.push("");
  return out;
}

/** すべて通ったときにクリップボードへ入れる短い報告 (AI に「完了の条件を満たした」と伝えるのにも使う) */
export function buildSuccessText(record: VerifyRecord): string {
  const out = [`tazuna verify: すべての検証が通りました (${localTime(record.finishedAt)})`];
  for (const s of record.steps) {
    out.push(`- ${s.name}: OK${s.tests === null ? "" : ` ${describeCounts(s.tests)}`} (${formatDuration(s.durationMs)})`);
  }
  const target = `変更 ${record.files.length} ファイル${linesLabel(record.lines)}`;
  out.push(record.history === null ? `対象: ${target}` : `対象: ${target}、直近の適用「${record.history.subject}」`);
  if (record.definitions.length > 0) out.push(`ビルド・テストの定義の変更: ${record.definitions.length} ファイル (人が確認済み)`);
  if (record.flow !== undefined) out.push(...flowSuccessLines(record.flow));
  if (record.coverage !== undefined) out.push(`テスト: ${describeCoverage(record.coverage)}`);
  const review = describeReview(record);
  if (review !== null) out.push(review);
  return `${out.join("\n")}\n`;
}

/** 文字列を囲むフェンス (中身のどのバッククォートの並びよりも長くする) */
function fenceFor(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** 失敗の文面の末尾の依頼。テストの段では、段の注意 (stageFailureNote) に置き換える (TESTS_STAGE_FAILURE_REQUEST) */
export const FAILURE_REQUEST =
  "原因を直す changes.md を出してください。テストを消す・期待値を今の動きに合わせる・テストを飛ばすことで通すのではなく、" +
  "コードの誤りなら実装を直し、テストの誤りならそう判断した理由を概要に書いてからテストを直してください。";

/**
 * テストの段の失敗の文面の末尾の依頼。テストの段では実装を直させず、区分が現状の ID のテストは今のコードに合わせて直すのが
 * 正しいこともある (v0.39.0) ので、FAILURE_REQUEST の「期待値を今の動きに合わせるのではなく、実装を直す」と食い違う
 */
export const TESTS_STAGE_FAILURE_REQUEST = "テストの段です。直し方は、下の「今の段」の注意に従ってください。";

/**
 * コマンドの手順が失敗したときにクリップボードへ入れる文面 (AI チャットに貼る)。
 * 全体を、パックと同じ規則 (汎用テキスト・strict) で認証情報らしき値を [MASKED] に伏せる
 */
export function buildStepFailureText(step: StepRecord, outputTail: readonly string[]): string {
  const out: string[] = [];
  const why =
    step.status === "timeout"
      ? "時間の上限を超えたため止めました"
      : step.status === "error"
        ? "起動できませんでした"
        : step.exitCode !== null && step.exitCode !== 0
          ? `終了コード ${step.exitCode}`
          : "結果のファイルに失敗があります";
  out.push(`tazuna verify の検証「${step.name}」が失敗しました (コマンド: ${step.command}、${why})。`);
  if (step.tests !== null) {
    out.push(`件数: ${describeCounts(step.tests)}`);
    if (step.tests.failedNames.length > 0) {
      out.push("", `失敗したテスト (${step.tests.failed} 件${step.tests.failed > step.tests.failedNames.length ? `。先頭 ${step.tests.failedNames.length} 件` : ""}):`);
      for (const n of step.tests.failedNames) out.push(`- ${n}`);
    }
  }
  for (const n of step.notes) out.push(`補足: ${n}`);
  if (outputTail.length > 0) {
    const body = outputTail.join("\n");
    const fence = fenceFor(body);
    out.push("", `出力の末尾 (${outputTail.length} 行。認証情報らしき値は [MASKED] に伏せています):`, `${fence}text`, body, fence);
  }
  out.push("", FAILURE_REQUEST);
  // コマンドの行 (PC ごとの設定の引数にパスワードを書くことがある)・テストの名前・補足・出力のすべてを伏せる
  return `${maskCredentials(out.join("\n"), { vbSource: false, strict: true }).content}\n`;
}
