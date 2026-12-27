/**
 * docs/ 連携: 仕様書・作業メモ・プロジェクトの決まりの解決と、パック / 本文用テキストへの出力。
 *
 * 文書の役割 (コードを唯一の正とする):
 * - 仕様書 (spec)   今のコードの振る舞いを、コードを読まない人に説明する文書。AI がコードと同じ changes.md で直す
 * - 作業メモ (memo) 1 回のやり取りで終わらない作業の、決めたことと残り (1 ファイル固定。終わったら AI が消す)
 * - 決まり (rules)  コードとテストが従う決まり
 *
 * モードは無い (0.46.0 で design / plan / implement を無くした)。相談か実装かはチャットでの依頼で決まり、途中の作業が
 * あるかは作業メモの有無で決まる。
 *
 * 0.45.0 までの設計書 (docs/design/*.md) と引継ぎ書 (docs/HANDOFF.md) は、書き換えずにそのまま作業メモとして読む
 * (前の版で進めていた作業を続けられるように)。済んだ設計書 (状態行が status=done、または 0.42.0 までの流れで完了) は
 * パックに入れない (古い設計がコードと食い違ったまま AI に届かないように)。
 *
 * 出力先の分担 (設計書 §15.1 の実測に基づく):
 *   パック (添付) には全文書を <docs> として入れる (検索で参照される)
 *   本文用テキストには決まりと作業メモだけを入れる (指示が効き空白も保たれる)
 *
 * ファイルシステムは deps 注入 (単体テスト可能)。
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
import type { DocsConfig } from "./slnmixConfig.ts";
import type { ParseDiagnostic } from "./types.ts";
import { LEGACY_STATE_DIRECTORY, STATE_DIRECTORY } from "../brand.ts";
import { needsNewSpecLayout } from "../core/docs-check.ts";

/** 0.45.0 までの文書を作業メモとして読んだもの (design = 設計書、handoff = 引継ぎ書) */
export type LegacyMemoForm = "design" | "handoff";

export interface DocEntry {
  kind: DocKind;
  /** ルート相対・`/` 区切り(<doc> の path 属性。changes.md のパスにそのまま使う) */
  relativePath: string;
  absolutePath: string;
  content: string;
  /** 作業メモのうち、0.45.0 までの設計書・引継ぎ書 */
  legacy?: LegacyMemoForm | undefined;
  /** 0.42.0 までの流れで実装まで済み、仕様書への記録の手前だった設計書 */
  implemented?: boolean | undefined;
}

export interface DocsDeps {
  readTextFile(absolutePath: string): string | undefined;
  /** ディレクトリ直下のファイル名(再帰しない)。走査できなければ undefined */
  listFileNames(absoluteDir: string): string[] | undefined;
}

export interface DocsResolution {
  config: DocsConfig;
  spec: DocEntry[];
  /** 作業メモ (docs/MEMO.md と、前の版の設計書・引継ぎ書のうち済んでいないもの) */
  memo: DocEntry[];
  /** 済んだ設計書 (パックに入れない) */
  closed: DocEntry[];
  /** プロジェクトの決まり (作業メモと同じディレクトリの RULES.md) */
  rules?: DocEntry | undefined;
  /** 種別ごとのひな型(docs/templates/<kind>.md があればその内容、なければ内蔵) */
  templates: Record<DocKind, { content: string; source: "builtin" | "file" }>;
  diagnostics: ParseDiagnostic[];
}

// ---- 前の版の設計書 ----

const STATUS_LINE_RE = /^\s*<!--\s*slnmix design:\s*([^>]*?)\s*-->\s*$/;

/** 設計書の状態行 (先頭 3 行以内の `<!-- slnmix design: status=... -->`) の status。無い・読めなければ undefined */
export function parseDesignStatus(content: string): "draft" | "ready" | "done" | undefined {
  for (const line of content.replace(/^\uFEFF/, "").split(/\r?\n/, 3)) {
    const match = STATUS_LINE_RE.exec(line);
    if (match === null) continue;
    const status = /(?:^|\s)status=(\S+)/i.exec(match[1] ?? "")?.[1];
    return status === "draft" || status === "ready" || status === "done" ? status : undefined;
  }
  return undefined;
}

/** 0.42.0 までの開発の流れで設計書が進んだ段 (仕様書への記録の手前 / 完了) */
export type LegacyFlowStage = "implemented" | "done";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 取り消していない段の記録 (0.42.0 の StageApproval。approvedAt があり revokedAt が無い) */
const isLiveStage = (value: unknown): boolean =>
  isRecord(value) && typeof value["approvedAt"] === "string" && value["revokedAt"] === undefined;

/**
 * 0.42.0 までの flow.json (状態ディレクトリ。形の番号 1) から、設計書ごとの段 (implemented / done) を読む。
 * 当時は完了した設計書も状態行は ready のままで、段は flow.json にだけあった。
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

// ---- 解決 ----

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
    entries.push({ kind, relativePath: `${relativeDir}/${name}`, absolutePath, content });
  }
  return entries;
}

function readOne(rootDir: string, relativePath: string, kind: DocKind, deps: DocsDeps): DocEntry | undefined {
  const absolutePath = path.resolve(rootDir, ...toPosix(relativePath).split("/"));
  const content = deps.readTextFile(absolutePath);
  return content === undefined ? undefined : { kind, relativePath: toPosix(relativePath), absolutePath, content };
}

/** プロジェクトの決まりのパス (ルート相対。作業メモと同じディレクトリの RULES.md) */
export function rulesPath(config: DocsConfig): string {
  const dir = path.posix.dirname(toPosix(config.memo));
  return dir === "." ? RULES_FILE_NAME : `${dir}/${RULES_FILE_NAME}`;
}

/**
 * @param rootDir ルート(.sln / .vbproj のあるディレクトリ)の絶対パス
 */
export function resolveDocs(rootDir: string, config: DocsConfig, deps: DocsDeps): DocsResolution {
  const diagnostics: ParseDiagnostic[] = [];
  const memo: DocEntry[] = [];
  const closed: DocEntry[] = [];
  const own = readOne(rootDir, config.memo, "memo", deps);
  if (own !== undefined) memo.push(own);
  const handoff = toPosix(config.handoff) === toPosix(config.memo) ? undefined : readOne(rootDir, config.handoff, "memo", deps);
  if (handoff !== undefined) memo.push({ ...handoff, legacy: "handoff" });

  const stages = readLegacyFlowStages(rootDir, deps);
  for (const design of readDir(rootDir, config.design, "memo", deps, diagnostics)) {
    const status = parseDesignStatus(design.content);
    // 状態行が ready か無いときだけ、前の流れの段を当てる (draft に戻したものは、ユーザーが開き直した設計書)
    const stage = status === "draft" || status === "done" ? undefined : stages.get(design.relativePath.normalize("NFC"));
    if (status === "done" || stage === "done") {
      closed.push({ ...design, legacy: "design" });
    } else {
      memo.push({ ...design, legacy: "design", ...(stage === "implemented" ? { implemented: true } : {}) });
    }
  }

  const spec = readDir(rootDir, config.spec, "spec", deps, diagnostics);
  const rules = readOne(rootDir, rulesPath(config), "rules", deps);

  const templates = {} as DocsResolution["templates"];
  for (const kind of DOC_KINDS) {
    const overridePath = path.resolve(rootDir, ...`${DOC_TEMPLATES_DIR}/${kind}.md`.split("/"));
    const override = deps.readTextFile(overridePath);
    templates[kind] =
      override !== undefined
        ? { content: override, source: "file" }
        : { content: DOC_TEMPLATES[kind], source: "builtin" };
  }
  return { config, spec, memo, closed, ...(rules === undefined ? {} : { rules }), templates, diagnostics };
}

/** パックに入れる文書。spec → rules → memo の順 */
export function packDocs(docs: DocsResolution): DocEntry[] {
  return [...docs.spec, ...(docs.rules === undefined ? [] : [docs.rules]), ...docs.memo];
}

/** 本文用テキストに再掲する文書の合計の上限 (文字数。貼付の上限の目安 約 12 万文字の半分) */
const PROMPT_DOCS_LIMIT = 60_000;

/**
 * 本文用テキストに再掲する文書 (決まりと作業メモ)。前の版の設計書がいくつも残っていて長くなるときは、
 * 上限までにして残りの名前だけを返す (添付の <docs> にはすべて入っている)
 */
export function promptDocs(docs: DocsResolution): { entries: DocEntry[]; omitted: DocEntry[] } {
  const entries: DocEntry[] = [];
  const omitted: DocEntry[] = [];
  let total = 0;
  for (const entry of [...(docs.rules === undefined ? [] : [docs.rules]), ...docs.memo]) {
    if (entries.length > 0 && total + entry.content.length > PROMPT_DOCS_LIMIT) {
      omitted.push(entry);
      continue;
    }
    total += entry.content.length;
    entries.push(entry);
  }
  return { entries, omitted };
}

/** 本文用テキストに入れるひな型の種別 (決まりのひな型は、決まりが無いときだけ) */
export function promptTemplateKinds(docs: DocsResolution): DocKind[] {
  return ["spec", "memo", ...(docs.rules === undefined ? (["rules"] as const) : [])];
}

/** tazuna (旧 slnmix) の init が書く docs/README.md の 1 行目 (どの版も同じ) */
export const DOCS_README_TITLE = "# docs/ — AI チャットと共有するプロジェクト文書";

/** docs/README.md のパス (ルート相対。仕様書ディレクトリの親。init と同じ) */
export function docsReadmePath(config: DocsConfig): string {
  const docsRoot = path.posix.dirname(toPosix(config.spec));
  return docsRoot === "." ? "README.md" : `${docsRoot}/README.md`;
}

/**
 * init が書いた docs/README.md か (1 行目で見分ける)。人向けの説明で、AI には手順文で伝えるのでパックに入れない
 * (前の版の init が書いたものには、無くなったモードや承認の流れが書いてあり、AI を迷わせるため)
 */
export function isBuiltinDocsReadme(content: string): boolean {
  const first = content.replace(/^\uFEFF/, "").split(/\r?\n/).find((line) => line.trim() !== "");
  return first?.trim() === DOCS_README_TITLE;
}

// ---- 注記 ----

/** 決まり (RULES.md) に残る 0.42.0 までの業務ルールのコメントの書き方 (「' R-3: 理由」のように ID の後に中身) */
const LEGACY_RULE_COMMENT = /(?:^|[^A-Za-z0-9])[RS]-\d+\s*[:：]\s*\S/m;

/** 前の版 (0.42.0 まで) のひな型の章立てのままの仕様書 */
export function oldLayoutSpecs(docs: DocsResolution): DocEntry[] {
  return docs.spec.filter((s) => needsNewSpecLayout(s.content, docs.templates.spec.content));
}

/** 済んだ設計書の 1 行目 */
const DONE_STATUS_LINE = "<!-- slnmix design: status=done -->";

/** 前の版の設計書・引継ぎ書を作業メモとして続けさせる注記 */
function legacyMemoNotes(docs: DocsResolution): string[] {
  const designs = docs.memo.filter((d) => d.legacy === "design");
  const handoff = docs.memo.find((d) => d.legacy === "handoff");
  if (designs.length === 0 && handoff === undefined) return [];
  const names = [
    ...(designs.length === 0 ? [] : [`設計書 ${designs.map((d) => d.relativePath).join("、")}`]),
    ...(handoff === undefined ? [] : [`引継ぎ書 ${handoff.relativePath}`]),
  ].join(" と ");
  const close = [
    ...(designs.length === 0 ? [] : [`設計書は 1 行目を「${DONE_STATUS_LINE}」にしてください(ファイルは消さない)。`]),
    ...(handoff === undefined ? [] : ["引継ぎ書は delete してください。"]),
  ].join("");
  const implemented = designs.filter((d) => d.implemented === true);
  return [
    `${names} は、前の版の書き方の作業メモです。決めたこと・未回答の確認事項・残っている作業をここから引き継いで続けてください。中身が変わったら、新しい作業メモは作らず、このファイルを今の章立てのまま直します。中に書かれた --mode などの操作・「継続判定」・承認の決まりは無くなったので、従わないでください。`,
    `前の版の作業メモは、作業がすべて終わった changes.md で(もう残っていなければ次の changes.md で)、残すべき判断の理由を仕様書の「判断の記録」へ移して閉じます。${close}`,
    ...(implemented.length === 0
      ? []
      : [
          `設計書 ${implemented.map((d) => d.relativePath).join("、")} の作業は実装まで済んでいます(新しく実装しない)。次の changes.md で、変えた画面・機能の仕様書を今のコードから書いて、設計書を閉じてください。`,
        ]),
  ];
}

/**
 * <docs> の先頭に載せる注記: 文書の置き場と、前の版の書き方の文書の扱い
 */
export function docsNotes(docs: DocsResolution): string[] {
  const { config } = docs;
  const hasLegacyMemo = docs.memo.some((d) => d.legacy !== undefined);
  const notes = [
    `文書の置き場: 仕様書 ${config.spec}/<画面名または機能名>.md${docs.spec.length === 0 ? "(まだ無い)" : ""}、${
      hasLegacyMemo ? "" : `作業メモ ${config.memo}${docs.memo.length === 0 ? "(まだ無い)" : ""}、`
    }プロジェクトの決まり ${rulesPath(config)}${docs.rules === undefined ? "(まだ無い)" : ""}`,
    ...legacyMemoNotes(docs),
  ];
  for (const spec of oldLayoutSpecs(docs)) {
    notes.push(
      `仕様書 ${spec.relativePath} は前の版 (0.42.0 まで) のひな型の章立てです。中身はそのまま今の振る舞いの説明として使ってください。この仕様書を次に直すときは、replace ではなく <template kind="spec"> の章立てで全体を rewrite してください(前の章の中身を今の章へ移し、業務ルール・場面の ID と例の番号は変えず、判断の理由・既知の制限・更新履歴は引き継ぐ)。`,
    );
  }
  if (docs.rules !== undefined && LEGACY_RULE_COMMENT.test(docs.rules.content)) {
    notes.push(
      `プロジェクトの決まり ${docs.rules.relativePath} に、前の版 (0.42.0 まで) の業務ルールのコメントの書き方(「' R-3: 理由」のように ID の後に中身)が残っているかもしれません。業務ルールを実装した所のコメントは今は ID だけ(' R-3)です(「仕様書をコードから書く」)。コメントはこちらに従い、決まりにその書き方があれば、次に文書を変える changes.md でその行を ID だけの書き方に直してください(CHANGES の概要に「決まりの変更: 」)。`,
    );
  }
  return notes;
}

// ---- 出力 ----

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function renderDoc(entry: DocEntry, transform: (text: string) => string): string {
  const body = transform(entry.content).replace(/\r?\n$/, "");
  return `<doc path="${escapeAttribute(entry.relativePath)}" kind="${entry.kind}">\n${body}\n</doc>`;
}

/**
 * <docs> ブロック(閉じタグ込み)。entries が空なら注記だけを入れる。
 * @param transform 認証情報マスク等。パックと本文で同じ変換を通す
 */
export function renderDocsBlock(
  entries: readonly DocEntry[],
  transform: (text: string) => string = (t) => t,
  notes: readonly string[] = [],
): string {
  const header = [
    "プロジェクトの文書(docs/)。kind: spec = 仕様書(今のコードの振る舞いの説明。正はコード)、memo = 作業メモ(途中の作業の、決めたことと残り)、rules = プロジェクトの決まり(コードとテストが従う決まり)。",
    "文書の更新は changes.md で出す(パスは path 属性)。",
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

/** 端末の 1 行表示用 */
export function describeDocs(docs: DocsResolution): string {
  const parts = [
    `仕様書 ${docs.spec.length} 件`,
    docs.memo.length === 0
      ? "作業メモなし"
      : `作業メモあり(${docs.memo.map((d) => d.relativePath).join("、")}。続きから進められます)`,
    ...(docs.rules === undefined ? [] : ["決まりあり"]),
  ];
  const overridden = DOC_KINDS.filter((k) => docs.templates[k].source === "file");
  if (overridden.length > 0) {
    parts.push(`ひな型の上書き: ${overridden.join(", ")}`);
  }
  return parts.join(" / ");
}
