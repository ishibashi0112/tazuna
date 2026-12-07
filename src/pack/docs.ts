/**
 * docs/ 連携(フェーズ 6): 設計書・仕様書・引継ぎ書の解決、設計書の状態行の
 * 読み取り、作業モードの自動選択、パック / 本文用テキストへの出力。
 *
 * 文書の役割:
 * - 設計書 (design)  開発の進め方と判断の根拠。1 行目の状態行で draft / ready を持つ
 * - 仕様書 (spec)    実装済みの振る舞いの正本
 * - 引継ぎ書 (handoff) チャット間の申し送りだけ(1 ファイル固定、rewrite で更新)
 *
 * モードの決め方(--mode 省略時。推測しない: 状態行がなければ ready 扱いにして警告):
 *   設計書なし                → design(新規作成)
 *   draft の設計書が 1 件     → design(その設計書を継続)
 *   draft の設計書が 2 件以上 → エラー(--design で対象を指定してもらう)
 *   すべて ready              → full(引継ぎ書があれば続きから、なければ最初のバッチ)
 *
 * 業務ルール・場面の ID (R-n / S-n) のある設計書 (開発の流れ。core/flow.ts) は、状態行が ready でも、
 * 前提 (目的・やらないこと・業務ルール・場面) を人が tazuna flow next で承認するまで draft と同じに扱う
 * (承認の後に前提が変われば、承認し直すまで draft)。ID の無い設計書は今までどおり状態行だけで決める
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
import { FLOW_COMMAND, PACK_COMMAND } from "../brand.ts";
import { PREMISE_STATE_LABELS, type PremiseStateKind } from "../core/flow.ts";
import { STAGE_LABELS, type FlowStage } from "../core/flow-gate.ts";
import type { ProcedureMode } from "./assets/procedure.ts";
import type { DocsConfig } from "./slnmixConfig.ts";
import type { ParseDiagnostic } from "./types.ts";

export interface DesignStatus {
  status: "draft" | "ready";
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
   * 設計書のみ。業務ルール・場面の ID がある (開発の流れの中にある) ときの前提の承認の状態。
   * ID が無ければ undefined (状態行だけで扱う)
   */
  premise?: PremiseStateKind | undefined;
  /** premise が changed のとき、前回の承認から変わった所 (表示用) */
  premiseChange?: string | undefined;
  /** 設計書のみ。開発の流れの段 (前提 → テスト → 実装。ID が無ければ undefined) */
  stage?: FlowStage | undefined;
  /** テストの段で、承認したテストが変わったとき、変わった所 (表示用) */
  testsChange?: string | undefined;
}

/** 状態行は ready でも、前提が承認されていない (承認の後に変わった) 設計書 */
const awaitsApproval = (entry: DocEntry): boolean => entry.premise !== undefined && entry.premise !== "approved";

/** 実装に進めない設計書 (draft、または前提が未承認) */
export const isPendingDesign = (entry: DocEntry): boolean => entry.status?.status === "draft" || awaitsApproval(entry);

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
 * BOM は無視。status が draft / ready 以外、または数値が読めなければ undefined(推測しない)。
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
    if (status !== "draft" && status !== "ready") {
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

function isDocFileName(name: string): boolean {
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
          message: `設計書に状態行がありません(ready として扱います): ${entry.relativePath} — 1 行目に <!-- slnmix design: status=draft|ready blocking=N deferred=N --> を置いてください`,
        });
      } else {
        entry.status = status;
      }
    }
    entries.push(entry);
  }
  return entries;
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
  /** --task 省略時に使う既定の依頼文 */
  defaultTask: string;
}

export interface ModeDecisionInput {
  /** --mode(省略時 undefined = 自動) */
  explicitMode?: ProcedureMode | undefined;
  /** --design(設計書のファイル名または新しい設計書の名前) */
  designArg?: string | undefined;
  /** --adopt (v0.39.0): designArg の設計書を開発の流れに乗せる (design モード) */
  adopt?: boolean | undefined;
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
  /** 何の候補か (「draft か前提が未承認の設計書」など) */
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
  if (entry !== undefined && entry.status?.status !== "draft" && awaitsApproval(entry)) {
    const blocking = entry.status === undefined ? 0 : entry.status.blocking;
    if (blocking === 0) {
      return entry.premise === "changed"
        ? `設計書 ${entry.relativePath} の前提(目的・業務ルール・場面)が承認の後に変わりました(${entry.premiseChange ?? "変わった所は設計書を参照"})。変わった所に確認したいことがあれば質問し、無ければ設計確定としてください(ユーザーが ${FLOW_COMMAND} next で承認し直すと実装に戻ります)。`
        : `設計書 ${entry.relativePath} は必須の確認事項がそろい、前提(目的・業務ルール・場面)のユーザーの承認(${FLOW_COMMAND} next)を待っています。ユーザーの依頼や回答があれば設計書に反映し、無ければ業務ルール・場面の抜けと確かめ方を見直して、設計確定としてください。`;
    }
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

/** --adopt の既定タスク (区分の無い設計書に業務ルール・場面を足す / 今の振る舞いを守る設計書を作る) */
function adoptTask(entry: DocEntry | undefined, newPath: string | undefined): string {
  if (entry !== undefined) {
    return `設計書 ${entry.relativePath} を開発の流れに乗せる。すでに決まっていることから §1-4 業務ルール(例を含む)と §1-5 操作の場面の表を、区分(パックのコードに実装済みなら現状、まだなら新規、実装済みの振る舞いを変えるなら変更)・ID・確かめ方つきで足す。設計書だけを変える。`;
  }
  return `今の振る舞いを守る設計書を作る(${newPath ?? "docs/design/<画面名または機能名>.md"})。パックのコードから読み取れるこの画面・機能の振る舞いを、§1-4 業務ルール(例を含む)と §1-5 操作の場面に区分「現状」で書き、確かめ方を付ける。設計書だけを作る。`;
}

/** テストの段の既定タスク */
function testsTask(entry: DocEntry): string {
  if (entry.testsChange !== undefined) {
    return `設計書 ${entry.relativePath} のテストは、ユーザーが承認した後に変わりました(${entry.testsChange})。<flow> の対応表を見て、足りないテスト・手順を足し、変わったテストが業務ルール・場面のとおりかを確かめてください。実装のコードは変えません。`;
  }
  return `設計書 ${entry.relativePath} の業務ルール(R-n)と操作の場面(S-n)のうち、確かめ方が自動のものにテストを、DB のものに動作検証の手順(verify.md)を書く。テストの名前と手順の見出しの先頭に ID を付ける。実装のコードは変えない(テストをユーザーが承認してから、実装の段で書きます)。`;
}

/** 記録の段の既定タスク */
function recordTask(entry: DocEntry, specPath: string): string {
  return `設計書 ${entry.relativePath} の実装はテストが通り、ユーザーが記録の段に進めました。業務ルール(例を含む)と操作の場面を同じ ID と例の番号のまま仕様書(${specPath})へ移し、テストの章に ID ごとのテスト・確認の項目を、対象ファイルの章にこの機能を実装したファイルを書き、<flow> の「文書の検査」の指摘を直し、引継ぎ書を書き直す。文書だけを変え、コードとテストは変えない。`;
}

/** 設計書と同じファイル名の仕様書のパス */
function specPathFor(docs: DocsResolution, design: DocEntry): string {
  return `${docs.config.spec}/${path.posix.basename(design.relativePath)}`;
}

/**
 * 作業モードと既定タスクを決める。
 */
export function decideMode(
  docs: DocsResolution,
  input: ModeDecisionInput,
): ModeDecisionResult {
  const drafts = docs.design.filter(isPendingDesign);
  const handoffNote =
    docs.handoff === undefined
      ? undefined
      : `引継ぎ書 ${docs.handoff.relativePath} の「0. 次のチャットで最初にやること」に従い、「2. 次にやること」のバッチを進める。`;
  // 実装モードの既定タスク。仕様書がなければ初版の作成を先頭に足す(既存プロジェクトの乗せ替え対応)
  const implementTask = (): string => {
    const main =
      handoffNote ??
      "設計書 §9 の実装バッチ計画で最初の未完了バッチを実装する。着手前に §10 の後回し確認事項の期限を確認する。";
    return docs.spec.length === 0 ? `${SPEC_MISSING_TASK}${main}` : main;
  };

  // --design が指すもの(既存なら継続、なければ新規)
  let designTarget: { entry?: DocEntry; newPath?: string } | undefined;
  const option = input.adopt === true ? "--adopt" : "--design";
  if (input.designArg !== undefined) {
    const found = findDesign(docs, input.designArg);
    if (found !== undefined) {
      designTarget = { entry: found };
    } else {
      const stem = fileStem(toPosix(input.designArg));
      if (stem === "" || stem.includes("/")) {
        return { kind: "error", message: `${option} の名前が不正です: ${input.designArg}` };
      }
      designTarget = { newPath: `${docs.config.design}/${stem}.md` };
    }
  }
  if (input.adopt === true) {
    if (designTarget === undefined) return { kind: "error", message: "--adopt には設計書の名前を指定してください" };
    const entry = designTarget.entry;
    if (entry?.stage !== undefined) {
      return {
        kind: "error",
        message: `${entry.relativePath} にはすでに業務ルール・場面の ID があり、開発の流れの中にあります (${STAGE_LABELS[entry.stage]}の段)。業務ルール・場面を足す・変えるときは ${PACK_COMMAND} --mode design --design ${fileStem(entry.relativePath)} を使います`,
      };
    }
    const decision: ModeDecision = {
      mode: "design",
      reason: entry !== undefined ? `指定: ${entry.relativePath} を開発の流れに乗せる` : `指定: ${designTarget.newPath} で今の振る舞いを守る`,
      defaultTask: adoptTask(entry, designTarget.newPath),
    };
    if (entry !== undefined) decision.currentDesign = entry;
    if (designTarget.newPath !== undefined) decision.newDesignPath = designTarget.newPath;
    return { kind: "decided", decision };
  }

  const explicit = input.explicitMode;
  const testing = docs.design.filter((d) => d.stage === "tests");
  const autoTests =
    explicit === undefined &&
    drafts.length === 0 &&
    (designTarget === undefined ? testing.length > 0 : designTarget.entry?.stage === "tests");
  if (explicit === "tests" || autoTests) {
    // テストの段: 前提を承認した設計書の ID ごとのテスト・手順を書く (--design で設計書を選べる)
    const candidates = designTarget?.entry !== undefined ? [designTarget.entry] : testing;
    if (designTarget !== undefined && designTarget.entry === undefined) {
      return { kind: "error", message: `--design の設計書が見つかりません: ${input.designArg ?? ""}` };
    }
    if (candidates.length > 1) return ambiguous("テストの段の設計書", candidates);
    const entry = candidates.length === 1 ? candidates[0] : undefined;
    if (entry === undefined || entry.stage !== "tests") {
      const why =
        entry === undefined
          ? `テストの段の設計書がありません(前提を ${FLOW_COMMAND} next で承認すると、テストの段になります)`
          : entry.stage === undefined
            ? `${entry.relativePath} には業務ルール・場面の ID がないため、テストの段はありません`
            : entry.stage === "premise"
              ? `${entry.relativePath} は前提の段です(前提を ${FLOW_COMMAND} next で承認すると、テストの段になります)`
              : `${entry.relativePath} は実装の段です(テストを直すときは ${FLOW_COMMAND} back でテストの段に戻します)`;
      return { kind: "error", message: why };
    }
    return {
      kind: "decided",
      decision: {
        mode: "tests",
        reason: `${explicit === "tests" ? "指定" : "自動"}: ${entry.relativePath} が${STAGE_LABELS[entry.stage]}の段${entry.testsChange !== undefined ? "(承認したテストが変わった)" : ""}`,
        currentDesign: entry,
        defaultTask: testsTask(entry),
      },
    };
  }
  // 記録の段: 実装の済んだ設計書の業務ルール・場面を仕様書へ移す (--design で設計書を選べる)
  const recording = docs.design.filter((d) => d.stage === "record");
  const autoRecord =
    explicit === undefined &&
    drafts.length === 0 &&
    testing.length === 0 &&
    (designTarget === undefined ? recording.length > 0 : designTarget.entry?.stage === "record");
  if (explicit === "record" || autoRecord) {
    const candidates = designTarget?.entry !== undefined ? [designTarget.entry] : recording;
    if (designTarget !== undefined && designTarget.entry === undefined) {
      return { kind: "error", message: `--design の設計書が見つかりません: ${input.designArg ?? ""}` };
    }
    if (candidates.length > 1) return ambiguous("記録の段の設計書", candidates);
    const entry = candidates.length === 1 ? candidates[0] : undefined;
    if (entry === undefined || entry.stage !== "record") {
      const why =
        entry === undefined
          ? `記録の段の設計書がありません(実装の段でテストが通ったら ${FLOW_COMMAND} next で記録の段に進めます)`
          : entry.stage === undefined
            ? `${entry.relativePath} には業務ルール・場面の ID がないため、記録の段はありません`
            : `${entry.relativePath} は${STAGE_LABELS[entry.stage]}の段です(記録の段は、実装の段でテストが通ってから ${FLOW_COMMAND} next で進めます)`;
      return { kind: "error", message: why };
    }
    return {
      kind: "decided",
      decision: {
        mode: "record",
        reason: `${explicit === "record" ? "指定" : "自動"}: ${entry.relativePath} が記録の段`,
        currentDesign: entry,
        defaultTask: recordTask(entry, specPathFor(docs, entry)),
      },
    };
  }
  if (explicit !== undefined && explicit !== "design") {
    if (designTarget !== undefined) {
      return {
        kind: "error",
        message: `--design は --mode design / tests / record(または --mode 省略)でのみ使えます。`,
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
    return ambiguous(`${drafts.some(awaitsApproval) ? "draft か前提が未承認" : "draft"}の設計書`, drafts);
  }
  if (drafts.length === 1) {
    const entry = drafts[0]!;
    return {
      kind: "decided",
      decision: {
        mode: "design",
        reason: `${wantsDesign ? "指定" : "自動"}: ${entry.relativePath} ${
          entry.status?.status === "draft" ? "が draft" : `の前提が${PREMISE_STATE_LABELS[entry.premise ?? "unapproved"]}`
        }`,
        currentDesign: entry,
        defaultTask: designTask(entry, undefined),
      },
    };
  }
  // 開発の流れの設計書がすべて完了した (記録まで済んだ) ら、次は新しい設計書から
  const allDone = docs.design.length > 0 && docs.design.every((d) => d.stage === "done");
  if (docs.design.length === 0 || wantsDesign || allDone) {
    return {
      kind: "decided",
      decision: {
        mode: "design",
        reason: wantsDesign
          ? "指定: 新しい設計書を作成"
          : allDone
            ? "自動: 設計書がすべて完了したため新規作成(小さな修正は --quick)"
            : "自動: 設計書がないため新規作成",
        defaultTask: designTask(undefined, undefined),
      },
    };
  }
  // すべて ready(または状態行なし)→ 実装
  return {
    kind: "decided",
    decision: {
      mode: "full",
      reason:
        docs.handoff !== undefined
          ? "自動: 設計書が ready、引継ぎ書あり(続きから)"
          : "自動: 設計書が ready(最初のバッチから)",
      defaultTask: implementTask(),
    },
  };
}

/** 仕様書がないときに既定タスクの先頭へ足す文(実装モード) */
const SPEC_MISSING_TASK =
  "仕様書がまだないため、最初の回答で仕様書の初版(docs/spec/ に設計書と同じファイル名。<template kind=\"spec\"> の章立てで、実装済みの振る舞いを反映)を create する changes.md を先に出す。その後、";

/**
 * <docs> の先頭に載せる注記。ない文書のうち AI に作ってほしいものを明示する
 * (ひな型を渡すだけでは作られない)。design モードでは設計書自体が対象なので出さない。
 */
export function missingDocNotes(docs: DocsResolution, mode: ProcedureMode): string[] {
  // テストの段は文書を作らない (仕様書・引継ぎ書は実装の段で)
  if (mode === "tests") return [];
  // プロジェクトの決まりは、設計の始めと記録の段で作ってもらう (いつもの実装の回答には混ぜない)
  const rulesNote =
    docs.rules === undefined && (mode === "design" || mode === "record")
      ? [
          `プロジェクトの決まり(kind="rules")はまだありません。${mode === "design" ? "設計確定のとき" : "この回答"}の changes.md で ${rulesPath(docs.config)} を <template kind="rules"> の章立てで create してください(パックのコードと設定から読み取れる事実だけ。分からない章は「未確認」)。`,
        ]
      : [];
  if (mode === "design") {
    // 設計中は仕様書の初版を「設計確定時」に作る。ただし既存機能の改修なら、
    // 設計書より先に改修対象の現状の仕様書(as-is)を起こしてもらう
    return docs.spec.length === 0
      ? [
          `仕様書(kind="spec")はまだありません。依頼が既存の画面・機能の改修なら、設計書より先に、改修対象の画面・機能に限った現状の仕様書(as-is)を ${docs.config.spec}/<画面名>.md として <template kind="spec"> の章立てで create してください(コードから読み取れる振る舞いのみ。不明は「未確認」)。新規の画面・機能なら設計確定時に初版を作ります。`,
          ...rulesNote,
        ]
      : rulesNote;
  }
  if (mode === "record") {
    const notes: string[] = [];
    if (docs.spec.length === 0) {
      notes.push(`仕様書(kind="spec")はまだありません。この回答で <template kind="spec"> の章立てで create してください。`);
    }
    if (docs.handoff === undefined) {
      notes.push(`引継ぎ書(kind="handoff")はまだありません。この回答で ${docs.config.handoff} を create してください。`);
    }
    return [...notes, ...rulesNote];
  }
  const notes: string[] = [];
  if (docs.spec.length === 0) {
    const name =
      docs.design.length === 1
        ? path.posix.basename(docs.design[0]!.relativePath)
        : "<設計書と同じファイル名>.md";
    notes.push(
      `仕様書(kind="spec")はまだありません。最初の回答で ${docs.config.spec}/${name} の初版を <template kind="spec"> の章立てで create してください(実装済みの振る舞いを反映。未実装の機能は「未」と記す)。`,
    );
  }
  if (docs.handoff === undefined) {
    notes.push(
      `引継ぎ書(kind="handoff")はまだありません。チャットを切り替えるときに ${docs.config.handoff} を create してください。`,
    );
  }
  return notes;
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
  if (entry.premise !== undefined) {
    attrs.push(`premise="${entry.premise}"`);
  }
  if (entry.stage !== undefined) {
    attrs.push(`stage="${entry.stage}"`);
  }
  const body = transform(entry.content).replace(/\r?\n$/, "");
  return `<doc ${attrs.join(" ")}>\n${body}\n</doc>`;
}

/** パックに入れる文書(全文書)。design → spec → rules → handoff の順 */
export function allDocs(docs: DocsResolution): DocEntry[] {
  return [
    ...docs.design,
    ...docs.spec,
    ...(docs.rules === undefined ? [] : [docs.rules]),
    ...(docs.handoff === undefined ? [] : [docs.handoff]),
  ];
}

/**
 * 本文用テキストに入れる文書。プロジェクトの決まり(あれば。どのモードでも)の後に、
 * design / tests モードは対象の設計書(新規なら空)、record モードは対象の設計書と同じ名前の仕様書と引継ぎ書、
 * それ以外は引継ぎ書(なければ空)。
 */
export function promptDocs(docs: DocsResolution, decision: ModeDecision): DocEntry[] {
  const rules = docs.rules === undefined ? [] : [docs.rules];
  if (decision.mode === "design" || decision.mode === "tests") {
    return [...rules, ...(decision.currentDesign === undefined ? [] : [decision.currentDesign])];
  }
  if (decision.mode === "record" && decision.currentDesign !== undefined) {
    const specPath = specPathFor(docs, decision.currentDesign);
    const spec = docs.spec.find((s) => s.relativePath.toLowerCase() === specPath.toLowerCase());
    return [...rules, decision.currentDesign, ...(spec === undefined ? [] : [spec]), ...(docs.handoff === undefined ? [] : [docs.handoff])];
  }
  return [...rules, ...(docs.handoff === undefined ? [] : [docs.handoff])];
}

/**
 * 本文用テキストに入れるひな型の種別。design モードは design + spec、tests モードはなし、record モードは spec + handoff、
 * 他は handoff + spec。design / record モードで決まり(RULES.md)が無ければ rules も
 */
export function promptTemplateKinds(mode: ProcedureMode, docs?: DocsResolution): DocKind[] {
  if (mode === "tests") return [];
  const rules: DocKind[] = docs !== undefined && docs.rules === undefined && (mode === "design" || mode === "record") ? ["rules"] : [];
  if (mode === "design") return ["design", "spec", ...rules];
  if (mode === "record") return ["spec", "handoff", ...rules];
  return ["handoff", "spec"];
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
    `プロジェクトの文書(docs/)。kind: design = 設計書(開発の進め方)、spec = 仕様書(実装済みの振る舞いの正本)、handoff = 引継ぎ書(前のチャットからの申し送り)${entries.some((e) => e.kind === "rules") ? "、rules = プロジェクトの決まり(コードとテストが従う決まり)" : ""}。`,
    "文書の更新は changes.md で出す(パスは path 属性)。設計書の status / blocking / deferred は 1 行目の状態行から。",
    ...(entries.some((e) => e.premise !== undefined)
      ? [
          `設計書の premise は、目的・やらないこと・業務ルール(R-n)・場面(S-n)をユーザーが承認したか(approved = 承認済み / unapproved = 未承認 / changed = 承認の後に変わった。${FLOW_COMMAND} next で承認する)。stage は開発の流れの段(premise = 前提 / tests = テスト / implement = 実装 / record = 記録 / done = 完了。<flow> を参照)。`,
        ]
      : []),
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
/** 設計書の状態の短い表記 (「draft 必須 3 / 後回し 1」「状態行なし / 前提 未承認 / 前提の段」など) */
export function describeDesignState(d: DocEntry): string {
  const s = d.status;
  const state =
    s === undefined ? "状態行なし" : `${s.status}${s.blocking + s.deferred > 0 ? ` 必須 ${s.blocking} / 後回し ${s.deferred}` : ""}`;
  const premise =
    d.premise === undefined ? "" : ` / 前提 ${PREMISE_STATE_LABELS[d.premise]}${d.stage === undefined ? "" : ` / ${STAGE_LABELS[d.stage]}の段`}`;
  return `${state}${premise}`;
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
