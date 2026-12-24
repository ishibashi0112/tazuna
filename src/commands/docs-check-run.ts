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
import { checkDocs, isLegacySpecLayout, readSpecIds, type CheckedDoc, type DocsCheckResult, type DocsIssue } from "../core/docs-check.ts";
import { maskCredentials } from "../core/mask.ts";
import { crosscheckSpecs, type CodeText } from "../core/spec-crosscheck.ts";
import { describeStaleFiles, type StaleSpec } from "../core/spec-sync.ts";
import { findIdReferences, isVerifyPath, type IdReference } from "../core/id-refs.ts";
import { commentLanguageOf, findCommentIdRefs, type CommentIdRef } from "../core/comment-check.ts";
import { isTestPath } from "../core/verify-flags.ts";
import { listGitFiles } from "../infra/git.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { isInsideRoot } from "../infra/files.ts";
import { allDocs, isClosedDesign, resolveDocs, type DocsResolution } from "../pack/docs.ts";
import { loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { resolveDbSchema } from "../pack/dbChecks.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";
import { findStaleSpecs, readCodeFile, type SpecSyncState } from "./spec-sync.ts";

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
  /** どの仕様書の対象ファイルにも無いコード (仕様書が 1 つも無ければ空) */
  unlisted: string[];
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
  /** コードと突き合わせる仕様書 (既定はすべて。適用の後は書いたものだけ) */
  specPaths?: ReadonlySet<string>;
}

/** コメントの ID を探すファイルの大きさの上限 */
const COMMENT_SCAN_MAX_BYTES = 1024 * 1024;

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
    if (commentLanguageOf(path) === undefined || isTestPath(path) || invalidPathReason(path) !== null) continue;
    let bytes: Buffer;
    try {
      const abs = join(root, path);
      const st = lstatSync(abs);
      if (!st.isFile() || st.size > COMMENT_SCAN_MAX_BYTES || !isInsideRoot(root, abs)) continue;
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
    if (!/[RS]-\d/.test(text)) continue;
    refs.push(...findCommentIdRefs(path, text.split(/\r\n|\n|\r/)));
  }
  return refs;
}

/** コードのファイルか (テスト・状態ディレクトリは除く) */
function isCodePath(path: string): boolean {
  const first = (path.split("/")[0] ?? "").toLowerCase();
  return first !== ".tazuna" && first !== ".petari" && invalidPathReason(path) === null && commentLanguageOf(path) !== undefined && !isTestPath(path);
}

/** 仕様書の後に変わったファイル (求められなければ空) */
export function lookupStaleSpecs(root: string, docs: DocsResolution): SpecSyncState {
  try {
    return findStaleSpecs(root, docs.config.spec, docs.spec);
  } catch {
    return { stale: [], brokenLock: null, unknown: docs.spec.map((s) => s.relativePath), bases: new Map() };
  }
}

const maskText = (text: string): string => maskCredentials(text, { vbSource: false, strict: true }).content;

/**
 * 仕様書とコードの具体的な値の突き合わせ (core/spec-crosscheck.ts)。前の版のひな型の章立ての仕様書は見ない
 * (次に書き直す回に今の章立てになる)。
 * specPaths を渡すと、その仕様書の指摘だけを返す (ほかの仕様書も「どこかの仕様書にある」を見るために読む)
 */
export function crosscheckDocs(root: string, docs: DocsResolution, specPaths?: ReadonlySet<string>): DocsIssue[] {
  const specs = docs.spec.filter((s) => !isLegacySpecLayout(s.content));
  if (specs.length === 0 || (specPaths !== undefined && !specs.some((s) => specPaths.has(s.relativePath)))) return [];
  const listed = listGitFiles(root);
  const texts = new Map<string, string | null>();
  const read = (path: string): string | null => {
    const known = texts.get(path);
    if (known !== undefined) return known;
    const text = readCodeFile(root, path);
    texts.set(path, text);
    return text;
  };
  const toText = (path: string): CodeText[] => {
    const text = read(path);
    return text === null ? [] : [{ path, text }];
  };
  const crossSpecs = specs.map((s) => ({
    path: s.relativePath,
    content: s.content,
    targets: [...new Set(readSpecIds(s.relativePath, s.content).targets.map((t) => t.path))].flatMap(toText),
  }));
  // 文言・名前を探す先: git の一覧のコードと .resx・設定、対象ファイルに書かれたもの
  const codePaths = new Set([
    ...(listed.ok ? listed.files.filter((p) => isCodePath(p) || /\.(?:resx|config|json|xaml|html?|vue|cshtml|aspx|sql)$/i.test(p)) : []),
    ...crossSpecs.flatMap((s) => s.targets.map((t) => t.path)),
  ]);
  const schema = resolveDbSchema(root, { readTextFile: readSourceTextFile })?.content;
  const issues = crosscheckSpecs({ specs: crossSpecs, code: [...codePaths].flatMap(toText), schema, mask: maskText });
  return specPaths === undefined ? issues : issues.filter((i) => specPaths.has(i.path));
}

/** ずれの知らせ (docs check の行) */
export function staleIssues(stale: readonly StaleSpec[]): DocsIssue[] {
  return stale.map((s) => ({
    severity: "warning",
    code: "stale",
    path: s.path,
    line: null,
    message: `この仕様書の後にコードが変わっています: ${describeStaleFiles(s.files, 5)} — 動作確認が取れた回に AI が書き直します (すぐ直すなら ${PACK_COMMAND} --sync)`,
  }));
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
  const { stale, brokenLock } = lookupStaleSpecs(root, docs);
  const staleFound = staleIssues(stale);
  if (brokenLock !== null) {
    staleFound.push({
      severity: "warning",
      code: "stale",
      path: brokenLock,
      line: null,
      message: "仕様書とコードの対応の記録を読めません (マージの印が残っている など)。git の履歴から求めています。消してかまいません (次に仕様書を書いた回に作り直します)",
    });
  }
  const issues = [...result.issues, ...staleFound, ...crosscheckDocs(root, docs, options.specPaths)];
  return { result: { ...result, issues }, checkedDocs, unlisted: options.commentPaths === undefined ? unlistedCode(root, result) : [] };
}

/** どの仕様書の対象ファイルにも無いコード (デザイナーのファイル・AssemblyInfo など自動で作られるものは除く) */
function unlistedCode(root: string, result: DocsCheckResult): string[] {
  const targets = new Set(result.specs.flatMap((s) => s.targets.map((t) => t.path.toLowerCase())));
  if (targets.size === 0) return [];
  const listed = listGitFiles(root);
  if (!listed.ok) return [];
  return listed.files.filter(
    (p) =>
      isCodePath(p) &&
      !/\.(?:sql)$/i.test(p) &&
      !/(?:^|\/)(?:My Project|Properties)\/|\.designer\.(?:vb|cs)$|\.config\.[cm]?[jt]s$|\.d\.ts$/i.test(p) &&
      !targets.has(p.toLowerCase()),
  );
}
