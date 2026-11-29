/**
 * 文書の検査 (core/docs-check.ts) に渡すものを、ルートのファイルと履歴から集める (tazuna docs check・記録の段の
 * tazuna flow next・パックの記録の段・適用の後の知らせ)。
 *
 * 対象ファイルの章に書かれたパスは非信頼入力 (リポジトリの文書) なので、あるかを確かめるだけで読まない
 * (絶対パス・.. などは「無い」とみなす)。履歴の manifest も非信頼入力 (readApplyFlowRecord で形を確かめる)
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { invalidPathReason } from "../core/applier.ts";
import {
  checkDocs,
  NO_DOCS_CHANGE,
  type CheckedDesign,
  type CheckedDoc,
  type DesignWork,
  type DocsCheckResult,
} from "../core/docs-check.ts";
import { classifyStagePath, readApplyFlowRecord, type DocsLocations } from "../core/flow-gate.ts";
import type { IdReference } from "../core/flow-tests.ts";
import { commentLanguageOf, findCommentIdRefs, type CommentIdRef } from "../core/comment-check.ts";
import { isTestPath } from "../core/verify-flags.ts";
import { isDefinitionFile } from "../core/verify-gate.ts";
import { listGitFiles } from "../infra/git.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { isInsideRoot } from "../infra/files.ts";
import { listHistoryIds, readManifest } from "../infra/history.ts";
import { allDocs, rulesPath, type DocsResolution } from "../pack/docs.ts";
import { savedSummary } from "./commit-apply.ts";

/** 履歴を遡る数 (古い作業は見ない) */
const WORK_HISTORY_MAX = 300;

export interface DocsCheckContext {
  docs: DocsResolution;
  designs: ReadonlyArray<{ entry: { relativePath: string }; stage: CheckedDesign["stage"]; premise: CheckedDesign["premise"] }>;
  refs: readonly IdReference[];
}

export interface DocsCheckRun {
  result: DocsCheckResult;
  checkedDocs: CheckedDoc[];
  checkedDesigns: CheckedDesign[];
}

/**
 * 当てる前の中身 (changes.md のパス → 変更後のバイト列。消すなら null)。厳しさが厳格のとき、書き込む前に
 * 文書の検査をするために、ディスクの代わりに読む
 */
export type FileOverlay = ReadonlyMap<string, Uint8Array | null>;

/** overlay にあるパスの中身 (無ければ undefined。大文字小文字の違うパスも同じファイルとみなす) */
export function overlayEntry(overlay: FileOverlay | undefined, path: string): Uint8Array | null | undefined {
  if (overlay === undefined) return undefined;
  const exact = overlay.get(path);
  if (exact !== undefined) return exact;
  const lower = path.toLowerCase();
  for (const [key, value] of overlay) if (key.toLowerCase() === lower) return value;
  return undefined;
}

/** 文書の置き場 (段の検査と同じ分け方) */
export function docsLocationsOf(docs: DocsResolution): DocsLocations {
  return { dirs: [docs.config.design, docs.config.spec], handoff: docs.config.handoff, rules: rulesPath(docs.config) };
}

/** ルートの中の通常のファイル・ディレクトリとしてあるか (読まない) */
export function existsInRoot(root: string, path: string): boolean {
  if (invalidPathReason(path) !== null) return false;
  try {
    lstatSync(join(root, path));
    return isInsideRoot(root, join(root, path));
  } catch {
    return false;
  }
}

/**
 * 設計書ごとの作業 (その設計書の段で当てた、巻き戻していない適用で書いたファイル)。ビルド・テストの定義
 * (.vbproj への登録・package.json など) は機能の実装ではないので、コードのファイルに数えない
 */
export function collectDesignWork(root: string, designPaths: readonly string[], locations: DocsLocations): Record<string, DesignWork> {
  const work: Record<string, DesignWork> = Object.create(null) as Record<string, DesignWork>;
  if (designPaths.length === 0) return work;
  for (const path of designPaths) work[path] = { codeFiles: [], docsWritten: [], noDocsChange: false };
  let ids: string[];
  try {
    ids = listHistoryIds(root).slice(-WORK_HISTORY_MAX);
  } catch {
    return work;
  }
  for (const id of ids) {
    let manifest;
    try {
      manifest = readManifest(root, id);
    } catch {
      continue;
    }
    if (manifest === null || manifest.success !== true || manifest.undoneAt !== undefined || !Array.isArray(manifest.files)) continue;
    const flow = readApplyFlowRecord(manifest.flow);
    if (flow === null || flow.design === null) continue;
    const target = work[flow.design];
    if (target === undefined) continue;
    for (const file of manifest.files) {
      if (typeof file?.path !== "string" || file.applied !== true || invalidPathReason(file.path) !== null) continue;
      const category = classifyStagePath(file.path, locations);
      if (category === "code" && isDefinitionFile(file.path)) continue;
      const list = category === "code" ? target.codeFiles : category === "docs" ? target.docsWritten : null;
      if (list !== null && !list.includes(file.path)) list.push(file.path);
    }
    if (NO_DOCS_CHANGE.test(savedSummary(root, id))) target.noDocsChange = true;
  }
  return work;
}

/** 文書の検査を走らせる */
export interface DocsCheckOptions {
  /** 書き込む前の中身 (厳しさが厳格の適用) */
  overlay?: FileOverlay;
  /** コメントの ID を探すファイル (既定は git の一覧のすべて。適用の後は書いたファイルだけ) */
  commentPaths?: readonly string[];
}

/** コメントの ID を探すファイルの大きさの上限 */
const COMMENT_SCAN_MAX_BYTES = 1024 * 1024;

/**
 * コードのコメントが指す業務ルール・場面の ID (理由のコメント)。テストのファイルは flow-tests.ts が名前を見るので
 * 見ない。状態ディレクトリ (履歴の写し) も見ない
 */
export function scanCommentIds(root: string, options: DocsCheckOptions = {}): CommentIdRef[] {
  const { overlay } = options;
  let paths: string[];
  if (options.commentPaths !== undefined) {
    paths = [...options.commentPaths];
  } else {
    const listed = listGitFiles(root);
    if (!listed.ok) return [];
    const listedLower = new Set(listed.files.map((p) => p.toLowerCase()));
    const created = overlay === undefined ? [] : [...overlay].filter(([p, v]) => v !== null && !listedLower.has(p.toLowerCase())).map(([p]) => p);
    paths = [...listed.files, ...created];
  }
  const refs: CommentIdRef[] = [];
  for (const path of paths) {
    const first = (path.split("/")[0] ?? "").toLowerCase();
    if (first === ".tazuna" || first === ".petari") continue;
    if (commentLanguageOf(path) === undefined || isTestPath(path) || invalidPathReason(path) !== null) continue;
    const entry = overlayEntry(overlay, path);
    if (entry === null) continue;
    let bytes: Buffer;
    if (entry !== undefined) {
      bytes = Buffer.from(entry);
    } else {
      try {
        const abs = join(root, path);
        const st = lstatSync(abs);
        if (!st.isFile() || st.size > COMMENT_SCAN_MAX_BYTES || !isInsideRoot(root, abs)) continue;
        bytes = readFileSync(abs);
      } catch {
        continue;
      }
    }
    if (bytes.length > COMMENT_SCAN_MAX_BYTES || bytes.includes(0)) continue;
    let text: string;
    try {
      text = decodeSourceBuffer(bytes);
    } catch {
      continue;
    }
    if (!/[RS]-\d/.test(text)) continue;
    refs.push(...findCommentIdRefs(path, text.split(/\r\n|\n|\r/)));
  }
  return refs;
}

export function runDocsCheck(root: string, context: DocsCheckContext, options: DocsCheckOptions = {}): DocsCheckRun {
  const { overlay } = options;
  const { docs } = context;
  const checkedDocs: CheckedDoc[] = allDocs(docs).map((e) => ({ kind: e.kind, path: e.relativePath, content: e.content }));
  const checkedDesigns: CheckedDesign[] = context.designs.map((d) => ({ path: d.entry.relativePath, stage: d.stage, premise: d.premise }));
  const locations = docsLocationsOf(docs);
  const finishing = checkedDesigns.filter((d) => d.stage === "record" || d.stage === "done").map((d) => d.path);
  const result = checkDocs({
    docs: checkedDocs,
    templates: {
      design: docs.templates.design.content,
      spec: docs.templates.spec.content,
      handoff: docs.templates.handoff.content,
      rules: docs.templates.rules.content,
    },
    designs: checkedDesigns,
    refs: context.refs,
    exists: (path) => {
      const entry = overlayEntry(overlay, path);
      return entry === undefined ? existsInRoot(root, path) : entry !== null;
    },
    work: collectDesignWork(root, finishing, locations),
    rulesPath: docs.rules?.relativePath ?? null,
    comments: scanCommentIds(root, options),
  });
  return { result, checkedDocs, checkedDesigns };
}
