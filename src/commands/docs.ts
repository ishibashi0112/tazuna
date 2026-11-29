/**
 * tazuna docs check (v0.35.0、開発の流れの段階 3a)。docs/ の文書を検査する (core/docs-check.ts)。
 *
 * - ひな型の章があり空でないか・ひな型の記入指示と記入例が残っていないか・大きすぎないか
 *   (仕様書・引継ぎ書・決まり (RULES.md) と、記録の段・完了の設計書)
 * - 仕様書の業務ルール・場面 (R-n / S-n) ごとに、確かめるテストか確認の項目があるか。テストが指す ID があるか
 * - 記録の段・完了の設計書の業務ルール・場面・例が、同じ ID のまま仕様書にあるか (無ければ直すもの。終了コード 1)
 * - 仕様書の対象ファイル (§13) があるか、この設計書の実装で変えたファイルを載せているか
 *
 * 適用の後にも、その changes.md が書いた文書の指摘と、quick の変更で対象ファイルを変えたのに仕様書を直して
 * いないこと (CHANGES の概要の「docs: 変更なし (理由)」で外す) を知らせる (noteAppliedDocs)。何も止めない
 */
import { parseArgs } from "node:util";
import { DOCS_COMMAND, FLOW_COMMAND, PACK_COMMAND, TOOL_NAME } from "../brand.ts";
import { blocksStrict, describeDocsCounts, describeDocsIssues, NO_DOCS_CHANGE, type DocsIssue } from "../core/docs-check.ts";
import { commentLanguageOf } from "../core/comment-check.ts";
import { classifyStagePath, STAGE_LABELS, type GateStage } from "../core/flow-gate.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import { docsLocationsOf, runDocsCheck, type FileOverlay } from "./docs-check-run.ts";
import { lookupFlow } from "./flow.ts";

const HELP = `使い方:
  ${DOCS_COMMAND} check   docs/ の文書を検査する (ひな型の章・記入指示の残り・大きさ・仕様書の業務ルールと場面の ID と
                        テストのつながり・対象ファイル。記録の段の設計書は、業務ルール・場面・例が仕様書にそろったか)
オプション:
  --root <dir>   プロジェクトのルート (既定はカレントから探す)
直すもの (✗) があれば終了コード 1、確かめるもの (!) だけなら 0`;

export async function docsCommand(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, options: { root: { type: "string" } }, allowPositionals: true });
  const [sub = "check", ...rest] = positionals;
  if (sub !== "check" || rest.length > 0) {
    err(HELP);
    return 1;
  }
  const root = findProjectRoot(process.cwd(), values.root);
  const lookup = lookupFlow(root);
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
  for (const d of lookup.designs) {
    if (d.stage !== "record" && d.stage !== "done") continue;
    const ids = d.premise.items.filter((i) => !i.retired).map((i) => i.id);
    const inSpec = ids.filter((id) => run.result.specs.some((s) => s.items.some((r) => r.id === id)));
    const name = d.entry.relativePath;
    out(`${STAGE_LABELS[d.stage]}の段: ${name} の業務ルール・場面 ${ids.length} のうち ${inSpec.length} が仕様書にあります`);
    if (d.stage === "record") {
      out(
        issues.some((i) => i.severity === "error" && i.design === name)
          ? `  直したら ${FLOW_COMMAND} next で完了にします (直すのは ${PACK_COMMAND} で記録の段のパックを作り、AI に貼ります)`
          : `  ${FLOW_COMMAND} next で完了にできます`,
      );
    }
  }
  return issues.some((i) => i.severity === "error") ? 1 : 0;
}

/** コードのコメントの ID の指摘 */
const COMMENT_CODES: ReadonlySet<DocsIssue["code"]> = new Set(["comment-retired", "comment-unknown"]);

/** 適用の後に知らせる行の上限 */
const NOTE_MAX = 8;

/** この changes.md が書いた文書の指摘と、quick の変更で対象ファイルを変えたのに直していない仕様書 */
export interface AppliedDocsFindings {
  issues: DocsIssue[];
  unchangedSpecs: Array<{ spec: string; touched: string[] }>;
}

/**
 * その changes.md が書いた文書の検査の指摘と、quick の変更で仕様書の対象ファイルを変えたのにその仕様書を直して
 * いないこと。docs/ 連携が無い・文書も (quick で) 対象ファイルも書いていなければ null。
 * overlay を渡すと、書き込む前の中身で検査する (厳しさが厳格のとき)
 */
export function findAppliedDocs(
  root: string,
  written: readonly string[],
  summary: string,
  stage: GateStage | null,
  overlay?: FileOverlay,
): AppliedDocsFindings | null {
  const lookup = lookupFlow(root, overlay);
  if (lookup.kind !== "found") return null;
  const locations = docsLocationsOf(lookup.docs);
  const writtenDocs = new Set(written.filter((p) => classifyStagePath(p, locations) === "docs").map((p) => p.toLowerCase()));
  const quick = stage === "quick";
  const writesComments = written.some((p) => commentLanguageOf(p) !== undefined);
  if (writtenDocs.size === 0 && !quick && !writesComments) return null;
  const run = runDocsCheck(root, lookup, { ...(overlay === undefined ? {} : { overlay }), commentPaths: written });
  const writtenLower = new Set(written.map((p) => p.toLowerCase()));
  // 書いた文書の指摘と、書いたコードのコメントが廃止・無い ID を指していること
  const issues = run.result.issues.filter(
    (i) => writtenDocs.has(i.path.toLowerCase()) || (COMMENT_CODES.has(i.code) && writtenLower.has(i.path.toLowerCase())),
  );
  const unchangedSpecs: AppliedDocsFindings["unchangedSpecs"] = [];
  if (quick && !NO_DOCS_CHANGE.test(summary)) {
    for (const spec of run.result.specs) {
      if (writtenLower.has(spec.path.toLowerCase())) continue;
      const touched = spec.targets.filter((t) => writtenLower.has(t.path.toLowerCase())).map((t) => t.path);
      if (touched.length > 0) unchangedSpecs.push({ spec: spec.path, touched });
    }
  }
  return { issues, unchangedSpecs };
}

/**
 * 適用の後の知らせ: その changes.md が書いた文書の検査の指摘と、quick の変更で仕様書の対象ファイルを変えたのに
 * その仕様書を直していないこと。docs/ 連携が無い・文書も対象ファイルも書いていなければ空。何も止めない
 */
export function noteAppliedDocs(root: string, written: readonly string[], summary: string, stage: GateStage | null): string[] {
  const found = findAppliedDocs(root, written, summary, stage);
  if (found === null) return [];
  const lines: string[] = [];
  for (const line of describeDocsIssues(found.issues)) lines.push(`  ${line}`);
  for (const u of found.unchangedSpecs) {
    lines.push(
      `  ${u.spec}: 対象ファイル (${u.touched.join(", ")}) を変えましたが、仕様書は変わっていません。振る舞いが変わったなら仕様書も直します (変わらないなら AI に CHANGES の概要へ「docs: 変更なし (理由)」を書いてもらいます)`,
    );
  }
  if (lines.length === 0) return [];
  const shown = lines.slice(0, NOTE_MAX);
  if (lines.length > NOTE_MAX) shown.push(`  ほか ${lines.length - NOTE_MAX} 行 (${DOCS_COMMAND} check で一覧)`);
  const what = [
    found.issues.some((i) => !COMMENT_CODES.has(i.code)) || found.unchangedSpecs.length > 0 ? `文書${stage === "quick" ? "と対象ファイル" : ""}` : "",
    found.issues.some((i) => COMMENT_CODES.has(i.code)) ? "コードのコメントが指す ID" : "",
  ].filter((w) => w !== "");
  return [`文書の検査 (${DOCS_COMMAND} check。この changes.md が書いた${what.join("と、")}):`, ...shown];
}

/** 厳しさが厳格で止めるときの、AI に頼む文書の指摘の行 (箇条書き) */
export function describeBlockingDocs(found: AppliedDocsFindings): string[] {
  const lines: string[] = [];
  for (const issue of found.issues.filter(blocksStrict)) {
    lines.push(`- ${issue.path}${issue.line === null ? "" : ` ${issue.line} 行目`}: ${issue.message}`);
  }
  for (const u of found.unchangedSpecs) {
    lines.push(
      `- ${u.spec}: 対象ファイル (${u.touched.join(", ")}) を変えましたが、仕様書は変わっていません。振る舞いが変わったなら仕様書も直し、変わらないなら CHANGES の概要に「docs: 変更なし (理由)」の行を書いてください`,
    );
  }
  return lines;
}
