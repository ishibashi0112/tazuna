/**
 * tazuna docs check。docs/ の文書を検査する (core/docs-check.ts)。
 *
 * - ひな型の章があり空でないか・ひな型の記入指示と記入例が残っていないか・大きすぎないか (仕様書・引継ぎ書・決まり (RULES.md))
 * - 仕様書の業務ルール・場面 (R-n / S-n) ごとに、確かめるテストか確認の項目があるか (自動テストを使っている仕様書だけ)。
 *   テストが指す ID があるか
 * - 仕様書の対象ファイル (§13) があるか
 * - コードの ID のコメントが、廃止の ID・どこにも無い ID を指していないか
 *
 * 適用の後にも、その changes.md が書いた文書と、書いたコードのコメントの指摘を知らせる (noteAppliedDocs)。何も止めない
 */
import { parseArgs } from "node:util";
import { DOCS_COMMAND, TOOL_NAME } from "../brand.ts";
import { describeDocsCounts, describeDocsIssues, type DocsIssue } from "../core/docs-check.ts";
import { commentLanguageOf } from "../core/comment-check.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import { rulesPath } from "../pack/docs.ts";
import type { DocsConfig } from "../pack/slnmixConfig.ts";
import { lookupDocs, runDocsCheck } from "./docs-check-run.ts";

const HELP = `使い方:
  ${DOCS_COMMAND} check   docs/ の文書を検査する (ひな型の章・記入指示の残り・大きさ・仕様書の業務ルールと場面の ID と
                        テストのつながり・対象ファイル・コードのコメントが指す ID)
オプション:
  --root <dir>   プロジェクトのルート (既定はカレントから探す)
知らせるだけで止めない (終了コードは 0。docs/ 連携が無いときだけ 1)`;

export async function docsCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, options: { root: { type: "string" } }, allowPositionals: true });
  const [sub = "check", ...rest] = positionals;
  if (sub !== "check" || rest.length > 0) {
    err(HELP);
    return 1;
  }
  const root = findProjectRoot(process.cwd(), values.root);
  const lookup = lookupDocs(root);
  if (lookup.kind === "no-docs") {
    err(`${TOOL_NAME}: ${lookup.message}`);
    return 1;
  }
  for (const warning of lookup.warnings) err(`${TOOL_NAME}: ${warning}`);
  const run = runDocsCheck(root, lookup);
  const issues = run.result.issues;
  outEmphasis(`━━ 文書の検査 (${run.checkedDocs.length} 件: 設計書 ${lookup.docs.design.length}・仕様書 ${lookup.docs.spec.length}${lookup.docs.handoff === undefined ? "" : "・引継ぎ書"}${lookup.docs.rules === undefined ? "" : "・決まり"})`);
  for (const line of describeDocsIssues(issues)) out(line);
  out("");
  out(describeDocsCounts(issues));
  if (run.unlisted.length > 0) {
    out(`どの仕様書の「対象ファイル」にも無いコード ${run.unlisted.length} 件 (変わっても仕様書のずれとして知らせられません): ${run.unlisted.slice(0, 5).join("、")}${run.unlisted.length > 5 ? " ほか" : ""}`);
  }
  return issues.some((i) => i.severity === "error") ? 1 : 0;
}

/** コードのコメントの ID の指摘 */
const COMMENT_CODES: ReadonlySet<DocsIssue["code"]> = new Set(["comment-retired", "comment-unknown"]);

/** 適用の後に知らせる行の上限 */
const NOTE_MAX = 8;

/** 文書の置き場 (設計書・仕様書のディレクトリ、引継ぎ書、決まり) にあるパスか */
function isDocsPath(path: string, config: DocsConfig): boolean {
  const lower = path.toLowerCase();
  const inDir = (dir: string): boolean => lower.startsWith(`${dir.replace(/\/+$/, "").toLowerCase()}/`);
  return inDir(config.design) || inDir(config.spec) || lower === config.handoff.toLowerCase() || lower === rulesPath(config).toLowerCase();
}

/**
 * 適用の後の知らせ: その changes.md が書いた文書の検査の指摘と、書いたコードのコメントが廃止・無い ID を指していること。
 * docs/ 連携が無い・文書もコメントを読めるコードも書いていなければ空。何も止めない
 */
export function noteAppliedDocs(root: string, written: readonly string[]): string[] {
  const writesComments = written.some((p) => commentLanguageOf(p) !== undefined);
  const lookup = lookupDocs(root);
  if (lookup.kind !== "found") return [];
  const writtenDocs = new Set(written.filter((p) => isDocsPath(p, lookup.docs.config)).map((p) => p.toLowerCase()));
  if (writtenDocs.size === 0 && !writesComments) return [];
  const specPaths = new Set(lookup.docs.spec.map((s) => s.relativePath).filter((p) => writtenDocs.has(p.toLowerCase())));
  const run = runDocsCheck(root, lookup, { commentPaths: written, specPaths });
  const writtenLower = new Set(written.map((p) => p.toLowerCase()));
  const issues = run.result.issues.filter(
    (i) => writtenDocs.has(i.path.toLowerCase()) || (COMMENT_CODES.has(i.code) && writtenLower.has(i.path.toLowerCase())),
  );
  const lines = describeDocsIssues(issues).map((line) => `  ${line}`);
  if (lines.length === 0) return [];
  const shown = lines.slice(0, NOTE_MAX);
  if (lines.length > NOTE_MAX) shown.push(`  ほか ${lines.length - NOTE_MAX} 行 (${DOCS_COMMAND} check で一覧)`);
  const what = [
    issues.some((i) => !COMMENT_CODES.has(i.code)) ? "文書" : "",
    issues.some((i) => COMMENT_CODES.has(i.code)) ? "コードのコメントが指す ID" : "",
  ].filter((w) => w !== "");
  return [`文書の検査 (${DOCS_COMMAND} check。この changes.md が書いた${what.join("と、")}):`, ...shown];
}
