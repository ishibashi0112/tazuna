/**
 * 文書の検査 (core/docs-check.ts) に渡すものを、ルートのファイルから集める (tazuna docs check・適用の後の知らせ)。
 *
 * 対象ファイルの章に書かれたパスは非信頼入力 (リポジトリの文書) なので、あるかを確かめるだけで読まない
 * (絶対パス・.. などは「無い」とみなす)
 */
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PACK_COMMAND, TOOL_NAME } from "../brand.ts";
import { invalidPathReason } from "../core/applier.ts";
import { checkDocs, type CheckedDoc, type DocsCheckResult } from "../core/docs-check.ts";
import { findIdReferences, isVerifyPath, type IdReference } from "../core/id-refs.ts";
import { commentLanguageOf, findCommentIdRefs, type CommentIdRef } from "../core/comment-check.ts";
import { isTestPath } from "../core/verify-flags.ts";
import { listGitFiles } from "../infra/git.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { isInsideRoot } from "../infra/files.ts";
import { allDocs, isClosedDesign, resolveDocs, type DocsResolution } from "../pack/docs.ts";
import { loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";

/** ルートの docs/ 連携の文書と、テストのファイルが指す ID */
export type DocsLookup =
  | { kind: "no-docs"; message: string }
  | { kind: "found"; docs: DocsResolution; refs: IdReference[]; warnings: string[] };

/** docs/ 連携が設定されているか (設定ファイルだけを読む。文書・テストは読まない) */
export function hasDocsConfig(root: string): boolean {
  const configResult = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  return configResult.conflict === undefined && configResult.config.docs !== undefined;
}

/** ルートの設定の docs/ 連携を読み、文書とテストのファイルが指す ID を集める */
export function lookupDocs(root: string): DocsLookup {
  const configResult = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  if (configResult.conflict !== undefined) return { kind: "no-docs", message: configResult.conflict };
  const docsConfig = configResult.config.docs;
  if (docsConfig === undefined) {
    return {
      kind: "no-docs",
      message: `docs/ 連携が設定されていません (設計書・仕様書を使うには ${TOOL_NAME} init か ${PACK_COMMAND} --init-docs を実行してください)`,
    };
  }
  const docs = resolveDocs(root, docsConfig, { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames });
  const scan = scanIdReferences(root);
  const warnings = [...docs.diagnostics.map((d) => d.message), ...(scan.warning === null ? [] : [scan.warning])];
  return { kind: "found", docs, refs: scan.refs, warnings };
}

export interface DocsCheckRun {
  result: DocsCheckResult;
  checkedDocs: CheckedDoc[];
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

const REFERENCE_FILE_MAX_BYTES = 1024 * 1024;

/** ID を探すファイル (テストのファイルと verify.md。確認用の SQL・状態ディレクトリ (履歴の写し) は見ない) */
function isReferenceFile(path: string): boolean {
  const first = (path.split("/")[0] ?? "").toLowerCase();
  if (first === ".tazuna" || first === ".petari") return false;
  if (/^checks\/[^/]+\.sql$/i.test(path)) return false;
  return isVerifyPath(path) || isTestPath(path);
}

/** git の一覧 (追跡中と、ignore されない新しいファイル) のテストのファイルから ID を指す名前を拾う */
export function scanIdReferences(root: string): { refs: IdReference[]; warning: string | null } {
  const listed = listGitFiles(root);
  if (!listed.ok) return { refs: [], warning: `git の一覧を読めないため、テストのファイルを探していません (${listed.message})` };
  const refs: IdReference[] = [];
  for (const path of listed.files) {
    if (!isReferenceFile(path) || invalidPathReason(path) !== null) continue;
    let bytes: Buffer;
    try {
      const abs = join(root, path);
      const st = lstatSync(abs);
      if (!st.isFile() || st.size > REFERENCE_FILE_MAX_BYTES || !isInsideRoot(root, abs)) continue;
      bytes = readFileSync(abs);
    } catch {
      continue;
    }
    if (bytes.includes(0)) continue;
    let text: string;
    try {
      text = decodeSourceBuffer(bytes);
    } catch {
      continue;
    }
    refs.push(...findIdReferences(path, text));
  }
  return { refs, warning: null };
}

/** 文書の検査を走らせる */
export interface DocsCheckOptions {
  /** コメントの ID を探すファイル (既定は git の一覧のすべて。適用の後は書いたファイルだけ) */
  commentPaths?: readonly string[];
}

/** コメントを読むファイルの大きさの上限 */
export const COMMENT_SCAN_MAX_BYTES = 1024 * 1024;

/**
 * コメントを読むコードのファイルの行 (読めなければ null)。ルートの外 (symlink)・通常のファイルでない・1 MiB 超・NUL を含む・
 * 文字コードが分からないものは読まない。パスは git の一覧かコマンドの引数 (invalidPathReason で確かめる)
 */
export function readCodeLines(root: string, path: string): string[] | null {
  if (invalidPathReason(path) !== null) return null;
  let bytes: Buffer;
  try {
    const abs = join(root, path);
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > COMMENT_SCAN_MAX_BYTES || !isInsideRoot(root, abs)) return null;
    bytes = readFileSync(abs);
  } catch {
    return null;
  }
  if (bytes.includes(0)) return null;
  try {
    return decodeSourceBuffer(bytes).split(/\r\n|\n|\r/);
  } catch {
    return null;
  }
}

/**
 * コードのコメントが指す業務ルール・場面の ID (ID のコメント)。テストのファイルは名前を scanIdReferences が見るので
 * 見ない。状態ディレクトリ (履歴の写し) も見ない
 */
export function scanCommentIds(root: string, options: DocsCheckOptions = {}): CommentIdRef[] {
  let paths: readonly string[];
  if (options.commentPaths !== undefined) {
    paths = options.commentPaths;
  } else {
    const listed = listGitFiles(root);
    if (!listed.ok) return [];
    paths = listed.files;
  }
  const refs: CommentIdRef[] = [];
  for (const path of paths) {
    const first = (path.split("/")[0] ?? "").toLowerCase();
    if (first === ".tazuna" || first === ".petari") continue;
    if (commentLanguageOf(path) === undefined || isTestPath(path)) continue;
    const lines = readCodeLines(root, path);
    if (lines === null || !lines.some((line) => /[RS]-\d/.test(line))) continue;
    refs.push(...findCommentIdRefs(path, lines));
  }
  return refs;
}

export function runDocsCheck(root: string, lookup: { docs: DocsResolution; refs: readonly IdReference[] }, options: DocsCheckOptions = {}): DocsCheckRun {
  const { docs } = lookup;
  const checkedDocs: CheckedDoc[] = allDocs(docs).map((e) => ({
    kind: e.kind,
    path: e.relativePath,
    content: e.content,
    ...(e.kind === "design" && isClosedDesign(e) ? { closed: true } : {}),
  }));
  const result = checkDocs({
    docs: checkedDocs,
    templates: {
      spec: docs.templates.spec.content,
      handoff: docs.templates.handoff.content,
      rules: docs.templates.rules.content,
    },
    refs: lookup.refs,
    exists: (path) => existsInRoot(root, path),
    comments: scanCommentIds(root, options),
  });
  return { result, checkedDocs };
}
