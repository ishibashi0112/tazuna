/**
 * docs/ 連携(フェーズ 6): 設計書・仕様書・引継ぎ書の解決、設計書の状態行の
 * 読み取り、作業モードの自動選択、パック / 本文用テキストへの出力。
 *
 * 文書の役割 (v0.43.0 から、コードを唯一の正とする):
 * - 設計書 (design)  変更 1 回分の依頼と判断のメモ。1 行目の状態行で draft / ready / done を持つ。
 *                    done (済んだ) の設計書はパックに入れない (フォルダと git には残る)
 * - 仕様書 (spec)    今のコードの振る舞いを、コードを読まない人に説明する文書。中身はコードから書く
 * - 引継ぎ書 (handoff) チャット間の申し送りだけ(1 ファイル固定、rewrite で更新)
 *
 * モードの決め方(--mode 省略時。推測しない: 状態行がなければ ready 扱いにして警告):
 *   設計書なし・すべて done   → full(依頼はユーザーがチャットに書く。<task> を付けない。0.44.0)
 *   draft の設計書が 1 件     → design(その設計書を継続)
 *   draft の設計書が 2 件以上 → エラー(--design で対象を指定してもらう)
 *   ほかが ready              → full(引継ぎ書があれば続きから、なければ最初のバッチ)
 * 設計書は使いたいときだけ (--mode design で新規、--design <名前> で指定)。0.43.0 までは設計書なし・すべて done も
 * design (新しい設計書を作る) だったが、利用者の「パックを渡してやりたいことを伝えるだけにしたい」から変えた
 *
 * 0.31〜0.42 の開発の流れ (業務ルール・場面の承認、テスト・記録の段) は 0.43.0 で外した。業務ルール・場面の
 * ID の表がある設計書も、状態行だけで扱う
 *
 * 出力先の分担(設計書 §15.1 の実測に基づく):
 *   パック(添付)には全文書を <docs> として入れる(検索で参照される)
 *   本文用テキストには「今編集される文書」だけ入れる —
 *   design モードは対象の設計書、それ以外は引継ぎ書。指示が効き空白も保たれる
 *
 * ファイルシステムは deps 注入(単体テスト可能)。
 */

import * as path from "node:path";
import {
  DOC_KIND_LABELS,
  DOC_KINDS,
  DOC_TEMPLATES,
  DOC_TEMPLATES_DIR,
  RULES_FILE_NAME,
  type DocKind,
} from "./assets/docTemplates.ts";
import type { ProcedureMode } from "./assets/procedure.ts";
import { describeStaleFiles, type StaleFile, type StaleSpec } from "../core/spec-sync.ts";
import type { DocsConfig } from "./slnmixConfig.ts";
import type { ParseDiagnostic } from "./types.ts";
import { LEGACY_STATE_DIRECTORY, STATE_DIRECTORY, TOOL_NAME } from "../brand.ts";
import { needsNewSpecLayout } from "../core/docs-check.ts";

const MIGRATE_COMMAND = `${TOOL_NAME} migrate`;

export interface DesignStatus {
  /** done = 実装と仕様書への反映が済んだ (v0.43.0。パックに入れない) */
  status: "draft" | "ready" | "done";
  blocking: number;
  deferred: number;
}

export interface DocEntry {
  kind: DocKind;
  /** ルート相対・`/` 区切り(<doc> の path 属性。changes.md のパスにそのまま使う) */
  relativePath: string;
  absolutePath: string;
  content: string;
  /** 設計書のみ。状態行がなければ undefined */
  status?: DesignStatus | undefined;
  /**
   * 設計書のみ。0.42.0 までの開発の流れ (状態ディレクトリの flow.json) で、実装を済みにした (implemented) か
   * 完了にした (done) 設計書 (0.44.0)。当時は状態行を ready のまま、段を flow.json にだけ記録していたため
   */
  legacyStage?: LegacyFlowStage | undefined;
}

/** 0.42.0 までの開発の流れで設計書が進んだ段 (仕様書への記録の手前 / 完了) */
export type LegacyFlowStage = "implemented" | "done";

/** 実装に進めない設計書 (draft) */
export const isPendingDesign = (entry: DocEntry): boolean => entry.status?.status === "draft";

/** 済んだ設計書 (status=done。パックに入れず、モードの決め方にも数えない) */
export const isClosedDesign = (entry: DocEntry): boolean => entry.status?.status === "done";

export interface DocsDeps {
  readTextFile(absolutePath: string): string | undefined;
  /** ディレクトリ直下のファイル名(再帰しない)。走査できなければ undefined */
  listFileNames(absoluteDir: string): string[] | undefined;
}

export interface DocsResolution {
  config: DocsConfig;
  design: DocEntry[];
  spec: DocEntry[];
  handoff?: DocEntry | undefined;
  /** プロジェクトの決まり (引継ぎ書と同じディレクトリの RULES.md。v0.35.0) */
  rules?: DocEntry | undefined;
  /** 種別ごとのひな型(docs/templates/<kind>.md があればその内容、なければ内蔵) */
  templates: Record<DocKind, { content: string; source: "builtin" | "file" }>;
  diagnostics: ParseDiagnostic[];
}

const STATUS_LINE_RE =
  /^\s*<!--\s*slnmix design:\s*([^>]*?)\s*-->\s*$/;

/**
 * 設計書の状態行を読む。先頭 3 行以内の `<!-- slnmix design: status=draft blocking=1 deferred=2 -->` を探す。
 * BOM は無視。status が draft / ready / done 以外、または数値が読めなければ undefined(推測しない)。
 */
export function parseDesignStatus(content: string): DesignStatus | undefined {
  const lines = content.replace(/^﻿/, "").split(/\r?\n/, 3);
  for (const line of lines) {
    const match = STATUS_LINE_RE.exec(line);
    if (match === null) {
      continue;
    }
    const fields = new Map<string, string>();
    for (const token of match[1]!.split(/\s+/)) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        fields.set(token.slice(0, eq).toLowerCase(), token.slice(eq + 1));
      }
    }
    const status = fields.get("status");
    if (status !== "draft" && status !== "ready" && status !== "done") {
      return undefined;
    }
    const num = (key: string): number | undefined => {
      const raw = fields.get(key);
      if (raw === undefined) {
        return 0;
      }
      return /^\d+$/.test(raw) ? Number(raw) : undefined;
    };
    const blocking = num("blocking");
    const deferred = num("deferred");
    if (blocking === undefined || deferred === undefined) {
      return undefined;
    }
    return { status, blocking, deferred };
  }
  return undefined;
}

function toPosix(value: string): string {
  return value.replace(/\\/g, "/");
}

export function isDocFileName(name: string): boolean {
  return /\.md$/i.test(name) && !name.startsWith(".") && !name.startsWith("_");
}

function readDir(
  rootDir: string,
  relativeDir: string,
  kind: DocKind,
  deps: DocsDeps,
  diagnostics: ParseDiagnostic[],
): DocEntry[] {
  const absoluteDir = path.resolve(rootDir, ...relativeDir.split("/"));
  const names = deps.listFileNames(absoluteDir);
  if (names === undefined) {
    return [];
  }
  const entries: DocEntry[] = [];
  for (const name of [...names].filter(isDocFileName).sort((a, b) => a.localeCompare(b))) {
    const absolutePath = path.join(absoluteDir, name);
    const content = deps.readTextFile(absolutePath);
    if (content === undefined) {
      diagnostics.push({
        severity: "warning",
        message: `${DOC_KIND_LABELS[kind]}を読み込めません(スキップ): ${relativeDir}/${name}`,
      });
      continue;
    }
    const entry: DocEntry = {
      kind,
      relativePath: `${relativeDir}/${name}`,
      absolutePath,
      content,
    };
    if (kind === "design") {
      const status = parseDesignStatus(content);
      if (status === undefined) {
        diagnostics.push({
          severity: "warning",
          message: `設計書に状態行がありません(ready として扱います): ${entry.relativePath} — 1 行目に <!-- slnmix design: status=draft|ready|done blocking=N deferred=N --> を置いてください`,
        });
      } else {
        entry.status = status;
      }
    }
    entries.push(entry);
  }
  return entries;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 取り消していない段の記録 (0.42.0 の StageApproval。approvedAt があり revokedAt が無い) */
const isLiveStage = (value: unknown): boolean =>
  isRecord(value) && typeof value["approvedAt"] === "string" && value["revokedAt"] === undefined;

/**
 * 0.42.0 までの flow.json (状態ディレクトリ。形の番号 1) から、設計書ごとの段 (implemented / done) を読む。
 * キーは設計書のルート相対パス (NFC にそろえる)。読めない・形が違うものは無視する (非信頼入力。段を決めるのに
 * 使うだけで、パスとしては使わない)。0.43.0 から flow.json は書かない
 */
export function parseLegacyFlowStages(json: string): Map<string, LegacyFlowStage> {
  const stages = new Map<string, LegacyFlowStage>();
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return stages;
  }
  if (!isRecord(raw) || raw["format"] !== 1 || !isRecord(raw["designs"])) {
    return stages;
  }
  for (const [key, value] of Object.entries(raw["designs"])) {
    if (!isRecord(value)) {
      continue;
    }
    if (isLiveStage(value["done"])) {
      stages.set(key.normalize("NFC"), "done");
    } else if (isLiveStage(value["implemented"])) {
      stages.set(key.normalize("NFC"), "implemented");
    }
  }
  return stages;
}

/** 状態ディレクトリ (.tazuna/、無ければ旧 .petari/) の flow.json を読む */
function readLegacyFlowStages(rootDir: string, deps: DocsDeps): Map<string, LegacyFlowStage> {
  for (const dir of [STATE_DIRECTORY, LEGACY_STATE_DIRECTORY]) {
    const content = deps.readTextFile(path.join(rootDir, dir, "flow.json"));
    if (content !== undefined) {
      return parseLegacyFlowStages(content);
    }
  }
  return new Map();
}

/**
 * 0.42.0 までの流れで進めた設計書の段を当てはめる。状態行が ready (または無い) のときだけ:
 * done → 済み (status=done) として扱う、implemented → legacyStage を付ける (実装は済み、仕様書への記録から)。
 * draft に戻した設計書はそのまま (ユーザーが開き直した)
 */
function applyLegacyStages(
  design: DocEntry[],
  stages: Map<string, LegacyFlowStage>,
  diagnostics: ParseDiagnostic[],
): void {
  if (stages.size === 0) {
    return;
  }
  const done: string[] = [];
  const implemented: string[] = [];
  for (const entry of design) {
    const stage = stages.get(entry.relativePath.normalize("NFC"));
    if (stage === undefined || (entry.status !== undefined && entry.status.status !== "ready")) {
      continue;
    }
    if (entry.status === undefined) {
      // 「状態行がありません(ready として扱います)」は、前の版の記録で扱いが決まったので出さない
      const noted = diagnostics.findIndex((d) => d.message.includes(`(ready として扱います): ${entry.relativePath} `));
      if (noted >= 0) diagnostics.splice(noted, 1);
    }
    entry.legacyStage = stage;
    if (stage === "done") {
      entry.status = { status: "done", blocking: entry.status?.blocking ?? 0, deferred: entry.status?.deferred ?? 0 };
      done.push(entry.relativePath);
    } else {
      implemented.push(entry.relativePath);
    }
  }
  if (done.length > 0) {
    diagnostics.push({
      severity: "warning",
      message: `前の版 (0.42.0 まで) の流れで完了した設計書 ${done.length} 件を、済み (done) として扱います (パックに入れません): ${done.join("、")} — このままで動きます。${MIGRATE_COMMAND} --yes で 1 行目の状態行を status=done にそろえると、この知らせは出なくなります`,
    });
  }
  if (implemented.length > 0) {
    diagnostics.push({
      severity: "warning",
      message: `前の版 (0.42.0 まで) の流れで実装まで済み、仕様書への記録の手前だった設計書: ${implemented.join("、")} — チャットに「動作確認 OK」と書くと、AI が仕様書を今のコードから書き直し、設計書を done にします`,
    });
  }
}

/** 設計書の状態行の位置 (先頭 3 行以内。無ければ -1)。parseDesignStatus と同じ探し方 */
export function statusLineIndex(lines: readonly string[]): number {
  for (let i = 0; i < Math.min(3, lines.length); i++) {
    const line = i === 0 ? (lines[i] as string).replace(/^\uFEFF/, "") : (lines[i] as string);
    if (STATUS_LINE_RE.test(line)) return i;
  }
  return -1;
}

/** 済み (done) の状態行 */
export function doneStatusLine(status: DesignStatus | undefined): string {
  return `<!-- slnmix design: status=done blocking=${status?.blocking ?? 0} deferred=${status?.deferred ?? 0} -->`;
}

/** プロジェクトの決まりのパス (ルート相対。引継ぎ書と同じディレクトリの RULES.md) */
export function rulesPath(config: DocsConfig): string {
  const dir = path.posix.dirname(toPosix(config.handoff));
  return dir === "." ? RULES_FILE_NAME : `${dir}/${RULES_FILE_NAME}`;
}

/**
 * @param rootDir ルート(.sln / .vbproj のあるディレクトリ)の絶対パス
 */
export function resolveDocs(
  rootDir: string,
  config: DocsConfig,
  deps: DocsDeps,
): DocsResolution {
  const diagnostics: ParseDiagnostic[] = [];
  const design = readDir(rootDir, config.design, "design", deps, diagnostics);
  applyLegacyStages(design, readLegacyFlowStages(rootDir, deps), diagnostics);
  const spec = readDir(rootDir, config.spec, "spec", deps, diagnostics);

  let handoff: DocEntry | undefined;
  const handoffAbs = path.resolve(rootDir, ...config.handoff.split("/"));
  const handoffContent = deps.readTextFile(handoffAbs);
  if (handoffContent !== undefined) {
    handoff = {
      kind: "handoff",
      relativePath: toPosix(config.handoff),
      absolutePath: handoffAbs,
      content: handoffContent,
    };
  }

  let rules: DocEntry | undefined;
  const rulesRelative = rulesPath(config);
  const rulesAbs = path.resolve(rootDir, ...rulesRelative.split("/"));
  const rulesContent = deps.readTextFile(rulesAbs);
  if (rulesContent !== undefined) {
    rules = { kind: "rules", relativePath: rulesRelative, absolutePath: rulesAbs, content: rulesContent };
  }

  const templates = {} as DocsResolution["templates"];
  for (const kind of DOC_KINDS) {
    const overridePath = path.resolve(rootDir, ...`${DOC_TEMPLATES_DIR}/${kind}.md`.split("/"));
    const override = deps.readTextFile(overridePath);
    templates[kind] =
      override !== undefined
        ? { content: override, source: "file" }
        : { content: DOC_TEMPLATES[kind], source: "builtin" };
  }

  const result: DocsResolution = { config, design, spec, templates, diagnostics };
  if (handoff !== undefined) {
    result.handoff = handoff;
  }
  if (rules !== undefined) {
    result.rules = rules;
  }
  return result;
}

export interface ModeDecision {
  mode: ProcedureMode;
  /** 表示用。「自動: 引継ぎ書あり」のように選んだ根拠 */
  reason: string;
  /** design モードで継続・更新する設計書(新規作成なら undefined) */
  currentDesign?: DocEntry | undefined;
  /** design モードで新規作成する設計書のルート相対パス(--design で名前が与えられたとき) */
  newDesignPath?: string | undefined;
  /**
   * --task 省略時に使う既定の依頼文。undefined なら <task> を付けない (依頼はユーザーがチャットに書く。
   * 設計書を使っていないときの実装。0.44.0)
   */
  defaultTask?: string | undefined;
  /** 仕様書をコードに合わせるだけのパック (--sync。v0.45.0) の、書き直す仕様書 */
  syncSpecs?: readonly DocEntry[] | undefined;
}

export interface ModeDecisionInput {
  /** --mode(省略時 undefined = 自動) */
  explicitMode?: ProcedureMode | undefined;
  /** --design(設計書のファイル名または新しい設計書の名前) */
  designArg?: string | undefined;
}

export type ModeDecisionResult =
  | { kind: "decided"; decision: ModeDecision }
  /**
   * choices: 対象の設計書が決まらない (候補が複数ある) とき、その候補と何の候補か (watch の p で番号で選ぶため。
   * --design <名前> で指定すれば決まる)
   */
  | { kind: "error"; message: string; choices?: DesignChoices };

/** 対象を決められなかった設計書の候補 (decideMode のエラー) */
export interface DesignChoices {
  /** 何の候補か (「draft の設計書」) */
  what: string;
  designs: DocEntry[];
}

/** 候補が複数あって決められないときのエラー */
function ambiguous(what: string, designs: DocEntry[]): ModeDecisionResult {
  return {
    kind: "error",
    message: `${what}が複数あります。--design <名前> で対象を指定してください: ${designs.map((d) => d.relativePath).join(", ")}`,
    choices: { what, designs },
  };
}

function fileStem(relativePath: string): string {
  return path.posix.basename(relativePath).replace(/\.md$/i, "");
}

function findDesign(docs: DocsResolution, arg: string): DocEntry | undefined {
  const wanted = toPosix(arg).replace(/^\.\//, "");
  const wantedStem = fileStem(wanted);
  return docs.design.find(
    (d) =>
      d.relativePath === wanted ||
      d.relativePath === `${wanted}.md` ||
      fileStem(d.relativePath) === wantedStem,
  );
}

function designTask(entry: DocEntry | undefined, newPath: string | undefined): string {
  if (entry !== undefined && isClosedDesign(entry)) {
    return `設計書 ${entry.relativePath} は済んでいます(status=done)。ユーザーの依頼がこの設計書の続きなら、状態行を draft に戻し、変わる所と確認事項を書き足す。`;
  }
  if (entry !== undefined) {
    const s = entry.status;
    const counts =
      s === undefined ? "" : `(必須 ${s.blocking} 件 / 後回し ${s.deferred} 件が未回答)`;
    return `設計書 ${entry.relativePath} を質疑応答で仕上げる${counts}。ユーザーの回答と追加資料を設計書に反映し、必須の確認事項がゼロになるまで続ける。`;
  }
  const where = newPath ?? "docs/design/<画面名または機能名>.md";
  return `新しい設計書を作成する(${where})。ユーザーの依頼内容と受領資料をもとに <template kind="design"> の章立てで初版を書き、確認事項を挙げる。`;
}

/**
 * 作業モードと既定タスクを決める。
 */
export function decideMode(
  docs: DocsResolution,
  input: ModeDecisionInput,
): ModeDecisionResult {
  const open = docs.design.filter((d) => !isClosedDesign(d));
  const drafts = open.filter(isPendingDesign);
  const handoffNote =
    docs.handoff === undefined
      ? undefined
      : `引継ぎ書 ${docs.handoff.relativePath} の「0. 次のチャットで最初にやること」に従い、「2. 次にやること」のバッチを進める。`;
  // 0.42.0 までの流れで実装まで済み、仕様書への記録の手前だった設計書 (0.44.0)。バッチは済んでいるので、
  // 実装ではなく仕様書の書き直しと done を頼む (前の流れの引継ぎ書の「次にやること」は承認の段を指すため、これを先にする)
  const recording = open.filter((d) => d.legacyStage === "implemented");
  const recordTask =
    recording.length === 0
      ? undefined
      : `設計書 ${recording.map((d) => d.relativePath).join("、")} は、前の版の流れで実装のバッチまで済み、仕様書への記録の手前です(新しく実装しない)。ユーザーがビルドと動作確認 OK を伝えたら、変えた画面・機能の仕様書を今のコードから書き直し、判断の理由を仕様書の「判断の記録」へ移して、その設計書の状態行を status=done にする。動作確認がまだなら、それを頼む。`;
  // 実装モードの既定タスク。実装中の設計書 (ready・状態行なし) があるときだけバッチを指す。
  // 設計書を使っていないときは付けない (依頼はユーザーがチャットに書く。引継ぎ書は手順文の
  // 「最初にその 0 に従う」で読まれる。0.44.0)
  const implementTask = (): string | undefined =>
    open.length === 0
      ? undefined
      : (recordTask ??
        handoffNote ??
        "設計書 §9 の実装バッチ計画で最初の未完了バッチを実装する。着手前に §10 の後回し確認事項の期限を確認する。");

  // --design が指すもの(既存なら継続、なければ新規)
  let designTarget: { entry?: DocEntry; newPath?: string } | undefined;
  if (input.designArg !== undefined) {
    const found = findDesign(docs, input.designArg);
    if (found !== undefined) {
      designTarget = { entry: found };
    } else {
      const stem = fileStem(toPosix(input.designArg));
      if (stem === "" || stem.includes("/")) {
        return { kind: "error", message: `--design の名前が不正です: ${input.designArg}` };
      }
      designTarget = { newPath: `${docs.config.design}/${stem}.md` };
    }
  }

  const explicit = input.explicitMode;
  if (explicit !== undefined && explicit !== "design") {
    if (designTarget !== undefined) {
      return {
        kind: "error",
        message: `--design は --mode design(または --mode 省略)でのみ使えます。`,
      };
    }
    const decision: ModeDecision = {
      mode: explicit,
      reason: "指定",
      defaultTask: implementTask(),
    };
    return { kind: "decided", decision };
  }

  // design モード(明示または自動)
  const wantsDesign = explicit === "design";
  if (designTarget !== undefined) {
    const decision: ModeDecision = {
      mode: "design",
      reason:
        designTarget.entry !== undefined
          ? `指定: ${designTarget.entry.relativePath} を継続`
          : `指定: ${designTarget.newPath} を新規作成`,
      defaultTask: designTask(designTarget.entry, designTarget.newPath),
    };
    if (designTarget.entry !== undefined) {
      decision.currentDesign = designTarget.entry;
    }
    if (designTarget.newPath !== undefined) {
      decision.newDesignPath = designTarget.newPath;
    }
    return { kind: "decided", decision };
  }
  if (drafts.length >= 2) {
    return ambiguous("draft の設計書", drafts);
  }
  if (drafts.length === 1) {
    const entry = drafts[0]!;
    return {
      kind: "decided",
      decision: {
        mode: "design",
        reason: `${wantsDesign ? "指定" : "自動"}: ${entry.relativePath} が draft`,
        currentDesign: entry,
        defaultTask: designTask(entry, undefined),
      },
    };
  }
  if (wantsDesign) {
    return {
      kind: "decided",
      decision: {
        mode: "design",
        reason: "指定: 新しい設計書を作成",
        defaultTask: designTask(undefined, undefined),
      },
    };
  }
  // 設計書を使っていない (無い・すべて済んだ) ときは、依頼からそのまま実装する。設計書は使いたいときだけ
  // (--mode design / --design。0.44.0。0.43.0 までは新しい設計書の design だった)
  if (open.length === 0) {
    const allDone = docs.design.length > 0;
    return {
      kind: "decided",
      decision: {
        mode: "full",
        reason: allDone
          ? "自動: 設計書はすべて済み。依頼から実装(設計書を使うときは --mode design)"
          : "自動: 設計書なし。依頼から実装(設計書を使うときは --mode design)",
      },
    };
  }
  // 実装中の設計書 (ready または状態行なし) がある → 設計書のバッチを実装
  return {
    kind: "decided",
    decision: {
      mode: "full",
      reason:
        recording.length > 0
          ? "自動: 前の版の流れで実装まで済んだ設計書あり(仕様書の書き直しから)"
          : docs.handoff !== undefined
            ? "自動: 設計書が ready、引継ぎ書あり(続きから)"
            : "自動: 設計書が ready(最初のバッチから)",
      defaultTask: implementTask(),
    },
  };
}

/** --sync で書き直す仕様書と、その材料 */
export interface SyncTarget {
  spec: DocEntry;
  /** 仕様書の後に変わった対象ファイル (--spec で指定した、そろっている仕様書なら空) */
  files: readonly StaleFile[];
  /** 機械的な突き合わせで見つかった、確かめる所 (docs check の指摘) */
  findings: readonly string[];
  /** 前の版のひな型の章立てで、今の章立てに書き直すか */
  oldLayout: boolean;
}

/** 前の版 (0.42.0 まで) のひな型の章立てのままの仕様書 */
export function oldLayoutSpecs(docs: DocsResolution): DocEntry[] {
  return docs.spec.filter((s) => needsNewSpecLayout(s.content, docs.templates.spec.content));
}

/** 指摘を <task> に載せる数の上限 (仕様書ごと) */
const SYNC_FINDINGS_MAX = 20;

/** 仕様書をコードに合わせるだけのパック (--sync) の作業モードと依頼。コードは変えさせない */
export function syncDecision(targets: readonly SyncTarget[]): ModeDecision {
  const lines = [
    "仕様書を今のコードに合わせる。コードは変えない(文書だけの changes.md を出す)。",
    "",
    "書き直す仕様書:",
    ...targets.flatMap(({ spec, files, findings, oldLayout }) => [
      `- ${spec.relativePath}`,
      ...(oldLayout ? ["  - 前の版のひな型の章立て。今回、今の章立てに書き直す"] : []),
      ...(files.length === 0 ? [] : [`  - この仕様書を書いた後に変わったファイル: ${describeStaleFiles(files, 20)}`]),
      ...(findings.length === 0
        ? []
        : [
            "  - ツールの突き合わせで見つかった、確かめる所(文字の並びだけの比較なので、食い違いでないこともある):",
            ...findings.slice(0, SYNC_FINDINGS_MAX).map((f) => `    - ${f}`),
            ...(findings.length > SYNC_FINDINGS_MAX ? [`    - ほか ${findings.length - SYNC_FINDINGS_MAX} 件`] : []),
          ]),
    ]),
    "",
    "進め方:",
    "- 仕様書ごとに、「対象ファイル」の章のファイルと、上の変わったファイルをパックのコードで読み、仕様書の記述を 1 つずつ照らす。上に挙がっていない食い違い(条件の式の向きと境目の値・計算・処理の順番・DB に入れる値)も直す",
    "- 手順は「仕様書をコードから書く」に従う。今回は動作確認の結果を待たずに書いてよい。変わる章だけを replace で直し、更新履歴に 1 行足す",
    "- コードが不具合に見えるときも仕様書はコードのとおりに書き、「未実装・既知の制限」に挙げて、回答の最初に確かめる",
    ...(targets.some((t) => t.oldLayout)
      ? [
          '- 「前の版のひな型の章立て」とある仕様書は、replace ではなく <template kind="spec"> の章立てで全体を rewrite する。前の章の中身は、コードと合うものを今の章へ移し(合わないものはコードのとおりに直す)、業務ルール・場面の ID と例の番号は変えない。判断の理由・既知の制限・更新履歴は落とさずに引き継ぐ。コードから分からない章は「未確認」、当てはまらない章は「該当なし」と書く',
        ]
      : []),
    "- 照らした結果、直す記述が無い仕様書(章立てを書き直すものを除く)は、先頭の「最終更新」の行だけを今日の日付に直す(ツールはこれを「確かめた」印として記録する)",
    "- CHANGES の概要に「照らしたファイル: 」の行を書き、上の変わったファイルのうち仕様書と照らしたものの名前をすべて挙げる(書かれていないファイルは、ツールがずれのまま残す)",
    "- 対象ファイルが増えた・名前が変わった・無くなったときは「対象ファイル」の章も直す",
    "- 引継ぎ書の続きや設計書のバッチは、今回は進めない",
    ...(targets.length > 1 ? ["- 長くて 1 回に収まらなければ、仕様書 1 つごとに changes.md を分け、残りを最後に知らせる"] : []),
  ];
  return {
    mode: "full",
    reason: "指定: 仕様書をコードに合わせる",
    defaultTask: lines.join("\n"),
    syncSpecs: targets.map((t) => t.spec),
  };
}

/**
 * 仕様書の後にコードが変わっていることを AI に伝える注記 (v0.45.0)。古い記述を今の振る舞いと取り違えさせず、
 * 次に仕様書を書く回にまとめて追いつかせる
 */
export function staleSpecNotes(stale: readonly StaleSpec[], mode: ProcedureMode): string[] {
  if (stale.length === 0) return [];
  const list = stale.map((s) => `${s.path}(変わったファイル: ${describeStaleFiles(s.files, 5)})`).join("、");
  const catchUp =
    mode === "full" || mode === "implement"
      ? "次に動作確認が取れた回に、変えた画面の仕様書と一緒に、これらの仕様書も今のコードから書き直してください。変わったファイルを 1 つずつ開いて仕様書の記述と照らし(計算・条件・文言)、CHANGES の概要に「照らしたファイル: 」に続けてその名前をすべて書いてください(書かれていないファイルは、ツールがずれのまま残します)。"
      : "";
  return [`次の仕様書は、書いた後にコードが変わっています。記述が古いことがあるので、コードの方を読んでください: ${list}。${catchUp}`];
}

/** tazuna (旧 slnmix) の init が書く docs/README.md の 1 行目 (どの版も同じ) */
export const DOCS_README_TITLE = "# docs/ — AI チャットと共有するプロジェクト文書";

/** docs/README.md のパス (ルート相対。設計書ディレクトリの親。init と同じ) */
export function docsReadmePath(config: DocsConfig): string {
  const docsRoot = path.posix.dirname(config.design.replace(/\\/g, "/"));
  return docsRoot === "." ? "README.md" : `${docsRoot}/README.md`;
}

/**
 * init が書いた docs/README.md か (1 行目で見分ける)。人向けの説明で、AI には手順文で伝えるのでパックに入れない。
 * 0.42.0 までの init が書いたものには無くなった承認の流れ (tazuna flow next) が書いてあり、AI を迷わせるため (0.44.0)
 */
export function isBuiltinDocsReadme(content: string): boolean {
  const first = content.replace(/^\uFEFF/, "").split(/\r?\n/).find((line) => line.trim() !== "");
  return first?.trim() === DOCS_README_TITLE;
}

/** 決まり (RULES.md) に残る 0.42.0 までの業務ルールのコメントの書き方 (「' R-3: 理由」のように ID の後に中身) */
const LEGACY_RULE_COMMENT = /(?:^|[^A-Za-z0-9])[RS]-\d+\s*[:：]\s*\S/m;

/**
 * 前の版 (0.42.0 まで) の流れで書いた文書を今の決まりで扱うための注記 (0.44.0)。
 * 前のひな型の章立ての仕様書は書き直す回に今の章立てへ、決まりに残る「' R-3: 理由」のコメントの書き方は ID だけへ
 */
export function legacyDocNotes(docs: DocsResolution): string[] {
  const notes: string[] = [];
  for (const spec of oldLayoutSpecs(docs)) {
    notes.push(
      `仕様書 ${spec.relativePath} は前の版 (0.42.0 まで) のひな型の章立てです。中身はそのまま今の振る舞いの説明として使ってください。この仕様書を書き直す回(動作確認が取れた回)に、<template kind="spec"> の章立てで rewrite してください(前の章の中身を今の章へ移し、業務ルール・場面の ID と例の番号は変えず、更新履歴は引き継ぐ)。`,
    );
  }
  return [...notes, ...legacyRulesNotes(docs)];
}

function legacyRulesNotes(docs: DocsResolution): string[] {
  const notes: string[] = [];
  if (docs.rules !== undefined && LEGACY_RULE_COMMENT.test(docs.rules.content)) {
    notes.push(
      `プロジェクトの決まり ${docs.rules.relativePath} に、前の版 (0.42.0 まで) の業務ルールのコメントの書き方(「' R-3: 理由」のように ID の後に中身)が残っているかもしれません。業務ルールを実装した所のコメントは今は ID だけ(' R-3)です(「仕様書をコードから書く」)。コメントはこちらに従い、決まりにその書き方があれば、次に文書を変える changes.md でその行を ID だけの書き方に直してください(CHANGES の概要に「決まりの変更: 」)。`,
    );
  }
  return notes;
}

/**
 * <docs> の先頭に載せる注記。ない文書のうち AI に作ってほしいものを明示する
 * (ひな型を渡すだけでは作られない)。design モードでは設計書自体が対象なので出さない。
 * 仕様書は今のコードから書くので、新しい画面・機能の仕様書は実装の後 (動作確認が取れた回) に作る
 */
export function missingDocNotes(docs: DocsResolution, mode: ProcedureMode, decision?: Pick<ModeDecision, "syncSpecs">): string[] {
  if (mode === "plan") return [];
  // 仕様書を合わせるだけの回 (--sync) では、無い文書 (引継ぎ書・決まり) を作らせない
  // 章立ての書き直しは <task> に書いてあるので、決まりの注記だけ
  if (decision?.syncSpecs !== undefined) return legacyRulesNotes(docs);
  return [...missingDocNotesFor(docs, mode), ...legacyDocNotes(docs)];
}

function missingDocNotesFor(docs: DocsResolution, mode: ProcedureMode): string[] {
  const rulesNote = (when: string): string[] =>
    docs.rules === undefined
      ? [
          `プロジェクトの決まり(kind="rules")はまだありません。${when}の changes.md で ${rulesPath(docs.config)} を <template kind="rules"> の章立てで create してください(パックのコードと設定から読み取れる事実だけ。分からない章は「未確認」)。`,
        ]
      : [];
  if (mode === "design") {
    // 既存機能の改修なら、設計書より先に改修対象の今の仕様書(as-is)をコードから起こしてもらう
    return docs.spec.length === 0
      ? [
          `仕様書(kind="spec")はまだありません。依頼が既存の画面・機能の改修なら、設計書より先に、改修対象の画面・機能に限った今の仕様書を ${docs.config.spec}/<画面名>.md として <template kind="spec"> の章立てで、パックのコードから create してください(不明は「未確認」)。新しい画面・機能の仕様書は、実装して動作確認が取れた回にコードから作ります。`,
          ...rulesNote("設計確定のとき"),
        ]
      : rulesNote("設計確定のとき");
  }
  if (mode === "plan") return [];
  const notes: string[] = [];
  if (docs.spec.length === 0) {
    notes.push(
      `仕様書(kind="spec")はまだありません。動作確認が取れた回に、変えた画面・機能の仕様書を今のコードから ${docs.config.spec}/<画面名または機能名>.md として <template kind="spec"> の章立てで create してください(実装した振る舞いだけを書く)。`,
    );
  }
  if (docs.handoff === undefined) {
    notes.push(
      `引継ぎ書(kind="handoff")はまだありません。続きの作業を残してチャットを切り替えるときに ${docs.config.handoff} を create してください。`,
    );
  }
  return [...notes, ...rulesNote("動作確認が取れた回")];
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function renderDoc(entry: DocEntry, transform: (text: string) => string): string {
  const attrs = [`path="${escapeAttribute(entry.relativePath)}"`, `kind="${entry.kind}"`];
  if (entry.status !== undefined) {
    attrs.push(
      `status="${entry.status.status}"`,
      `blocking="${entry.status.blocking}"`,
      `deferred="${entry.status.deferred}"`,
    );
  }
  const body = transform(entry.content).replace(/\r?\n$/, "");
  return `<doc ${attrs.join(" ")}>\n${body}\n</doc>`;
}

/** 全文書 (済んだ設計書を含む)。design → spec → rules → handoff の順 */
export function allDocs(docs: DocsResolution): DocEntry[] {
  return [
    ...docs.design,
    ...docs.spec,
    ...(docs.rules === undefined ? [] : [docs.rules]),
    ...(docs.handoff === undefined ? [] : [docs.handoff]),
  ];
}

/** パックに入れる文書 (済んだ設計書を除く。古い設計書がコードと食い違ったまま AI に届いて迷わせないため) */
export function packDocs(docs: DocsResolution): DocEntry[] {
  return allDocs(docs).filter((d) => !(d.kind === "design" && isClosedDesign(d)));
}

/**
 * 本文用テキストに入れる文書。プロジェクトの決まり(あれば。どのモードでも)の後に、
 * design モードは対象の設計書(新規なら空)、--sync は書き直す仕様書、それ以外は引継ぎ書(なければ空)。
 */
export function promptDocs(docs: DocsResolution, decision: ModeDecision): DocEntry[] {
  const rules = docs.rules === undefined ? [] : [docs.rules];
  if (decision.mode === "design") {
    return [...rules, ...(decision.currentDesign === undefined ? [] : [decision.currentDesign])];
  }
  if (decision.syncSpecs !== undefined) {
    // 書き直す仕様書を本文にも入れる (添付では空行が落ちるため)。貼付上限に収まる分だけ (残りは添付の <docs> にある)
    let total = 0;
    return [...rules, ...decision.syncSpecs.filter((s) => (total += s.content.length) <= SYNC_PROMPT_CHARS)];
  }
  return [...rules, ...(docs.handoff === undefined ? [] : [docs.handoff])];
}

/** --sync で本文用テキストに入れる仕様書の合計の上限 (貼付上限の目安 約 120K 文字の半分) */
const SYNC_PROMPT_CHARS = 60_000;

/**
 * 本文用テキストに入れるひな型の種別。design モードは design + spec、ほかは handoff + spec。
 * 決まり(RULES.md)が無ければ rules も(plan は changes.md を出さないので除く)
 */
export function promptTemplateKinds(mode: ProcedureMode, docs?: DocsResolution, decision?: Pick<ModeDecision, "syncSpecs">): DocKind[] {
  if (decision?.syncSpecs !== undefined) return ["spec"];
  const rules: DocKind[] = docs !== undefined && docs.rules === undefined && mode !== "plan" ? ["rules"] : [];
  if (mode === "design") return ["design", "spec", ...rules];
  return ["handoff", "spec", ...rules];
}

/**
 * <docs> ブロックの中身(閉じタグ込み)。entries が空なら注記だけを入れる。
 * @param transform 認証情報マスク等。パックと本文で同じ変換を通す
 */
export function renderDocsBlock(
  entries: readonly DocEntry[],
  transform: (text: string) => string = (t) => t,
  notes: readonly string[] = [],
): string {
  const header = [
    `プロジェクトの文書(docs/)。kind: design = 設計書(変更 1 回分の依頼と判断のメモ)、spec = 仕様書(今のコードの振る舞いの説明。正はコード)、handoff = 引継ぎ書(前のチャットからの申し送り)${entries.some((e) => e.kind === "rules") ? "、rules = プロジェクトの決まり(コードとテストが従う決まり)" : ""}。`,
    "文書の更新は changes.md で出す(パスは path 属性)。設計書の status / blocking / deferred は 1 行目の状態行から。済んだ設計書(status=done)はここに入れていない。",
    ...notes.map((n) => `- ${n}`),
  ];
  const body =
    entries.length === 0
      ? "(文書はまだありません)"
      : entries.map((e) => renderDoc(e, transform)).join("\n\n");
  return `<docs>\n${header.join("\n")}\n\n${body}\n</docs>\n`;
}

/** <templates> ブロック(閉じタグ込み) */
export function renderTemplatesBlock(
  docs: DocsResolution,
  kinds: readonly DocKind[],
): string {
  const parts = kinds.map((kind) => {
    const body = docs.templates[kind].content.replace(/\r?\n$/, "");
    return `<template kind="${kind}">\n${body}\n</template>`;
  });
  return `<templates>\n文書のひな型。新しく作るときはこの章立てに従う(該当しない章は「該当なし」と書いて残す)。\n\n${parts.join("\n\n")}\n</templates>\n`;
}

/** CLI の 1 行表示用 */
/** 設計書の状態の短い表記 (「draft 必須 3 / 後回し 1」「状態行なし」など) */
export function describeDesignState(d: DocEntry): string {
  const s = d.status;
  return s === undefined ? "状態行なし" : `${s.status}${s.blocking + s.deferred > 0 ? ` 必須 ${s.blocking} / 後回し ${s.deferred}` : ""}`;
}

export function describeDocs(docs: DocsResolution): string {
  const designs = docs.design.map((d) => `${path.posix.basename(d.relativePath)} [${describeDesignState(d)}]`);
  const parts = [
    `設計書 ${docs.design.length} 件${designs.length > 0 ? `(${designs.join(", ")})` : ""}`,
    `仕様書 ${docs.spec.length} 件`,
    docs.handoff === undefined ? "引継ぎ書なし" : "引継ぎ書あり",
    ...(docs.rules === undefined ? [] : ["決まりあり"]),
  ];
  const overridden = DOC_KINDS.filter((k) => docs.templates[k].source === "file");
  if (overridden.length > 0) {
    parts.push(`ひな型の上書き: ${overridden.join(", ")}`);
  }
  return parts.join(" / ");
}
