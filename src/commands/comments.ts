/**
 * tazuna comments (0.44.0)。今あるコードのコメントを、当てるときの検査 (core/comment-check.ts) と同じ見分け方で数える。
 * 読むだけで何も書き換えない (整理は AI にファイルごとに頼む。頼む文を出す)。
 *
 * 利用者の「ソースを唯一の正にする以上、必要以上のコメントは残したくない。これまでの蓄積のコメントはどう判断するか」から。
 * 当てるときの検査は changes.md が足した・変えた行しか見ず、手順文も変更する範囲の外のコメントに触れさせないので、
 * 前からあるコメントは頼まない限り残る。どのファイルから整理するかを数で決められるようにする。
 *
 * - 引数なし: git の一覧のうちパックと同じ既定の除外を済ませたコードのファイル (listPackableGitFiles) を数え、指摘の多い順に並べる
 * - ファイルを指定: そのファイルの指摘の行 (伏せる) と、チャットに頼む文
 *
 * 見分けるのは変更の経緯・コメントアウトしたコード・業務ルールの中身 (docs/ 連携のあるプロジェクトだけ) で、コードを言い直して
 * いるだけ・コードと食い違うコメントは見分けない (頼む文で AI に読ませる)
 */
import { isAbsolute, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { COMMENTS_COMMAND, TOOL_NAME } from "../brand.ts";
import {
  buildCleanupRequest,
  COMMENT_FIXES,
  COMMENT_ISSUE_LABELS,
  commentLanguageOf,
  describeCommentIssues,
  flaggedCount,
  SCANNED_COMMENT_KINDS,
  scanComments,
  sortForCleanup,
  type CommentScanFile,
  type CommentScanSummary,
} from "../core/comment-check.ts";
import { invalidPathReason } from "../core/applier.ts";
import { maskCredentials } from "../core/mask.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out, outEmphasis } from "../infra/term.ts";
import { hasDocsConfig, readCodeLines } from "./docs-check-run.ts";
import { listPackableGitFiles } from "./pack-io.ts";

const HELP = `使い方:
  ${COMMENTS_COMMAND}               今あるコメントを、ファイルごとに数えて指摘の多い順に並べる
  ${COMMENTS_COMMAND} <ファイル>...  そのファイルの指摘の行と、チャットに頼む文を出す
オプション:
  --all          指摘の無いファイルも並べる
  --root <dir>   プロジェクトのルート (既定はカレントから探す)
見分けるもの: 変更の経緯 (日付・担当者・START / END)・コメントアウトしたコード・業務ルールの中身 (docs/ 連携のあるプロジェクト)。
読むだけで何も書き換えない (終了コードは 0。読めないときだけ 1)`;

/** 一覧に並べるファイルの上限 (--all でも) */
const LIST_MAX = 30;
/** ファイルを指定したときに出す指摘の上限 (まとめた後の数) */
const DETAIL_MAX = 200;

const maskLine = (text: string): string => maskCredentials(text, { vbSource: false, strict: true }).content;

const pct = (part: number, whole: number): string => (whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`);
const num = (n: number): string => n.toLocaleString("en-US");

/** 一覧の 1 行 (数を先に、パスを後ろに。見出しの「経緯」は 4 桁、「コード」「ルール」は 6 桁の幅) */
function listRow(summary: CommentScanSummary, ruleIds: boolean): string {
  const cells = [
    String(summary.counts.history).padStart(4),
    String(summary.counts["commented-code"]).padStart(6),
    ...(ruleIds ? [String(summary.counts["rule-text"]).padStart(6)] : []),
    `${num(summary.comments).padStart(6)} / ${num(summary.lines).padStart(6)} (${pct(summary.comments, summary.lines).padStart(4)})`,
  ];
  return `  ${cells.join("  ")}  ${summary.path}`;
}

const listHeader = (ruleIds: boolean): string =>
  `  経緯  コード  ${ruleIds ? "ルール  " : ""}コメント行 /   行数 (割合)  ファイル`;

function totals(summaries: readonly CommentScanSummary[]): { lines: number; comments: number; counts: Record<string, number> } {
  const counts: Record<string, number> = {};
  for (const kind of SCANNED_COMMENT_KINDS) counts[kind] = summaries.reduce((n, s) => n + s.counts[kind], 0);
  return {
    lines: summaries.reduce((n, s) => n + s.lines, 0),
    comments: summaries.reduce((n, s) => n + s.comments, 0),
    counts,
  };
}

export async function commentsCommand(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      options: { root: { type: "string" }, all: { type: "boolean" } },
      allowPositionals: true,
    });
  } catch (e) {
    err(`${TOOL_NAME}: ${e instanceof Error ? e.message : String(e)}`);
    err(HELP);
    return 1;
  }
  const { values, positionals } = parsed;
  const root = findProjectRoot(process.cwd(), values.root);
  const ruleIds = hasDocsConfigSafe(root);
  return positionals.length === 0 ? listAll(root, ruleIds, values.all === true) : showFiles(root, positionals, ruleIds);
}

function hasDocsConfigSafe(root: string): boolean {
  try {
    return hasDocsConfig(root);
  } catch {
    return false;
  }
}

function listAll(root: string, ruleIds: boolean, all: boolean): number {
  const listed = listPackableGitFiles(root, []);
  if (listed === undefined) {
    err(`${TOOL_NAME}: git のリポジトリでないため、ファイルの一覧を作れません。見るファイルを指定してください (${COMMENTS_COMMAND} <ファイル>)`);
    return 1;
  }
  const files: CommentScanFile[] = [];
  let unreadable = 0;
  for (const { relativePath } of listed) {
    if (commentLanguageOf(relativePath) === undefined) continue;
    const lines = readCodeLines(root, relativePath);
    if (lines === null) {
      unreadable += 1;
      continue;
    }
    files.push({ path: relativePath, lines });
  }
  const scan = scanComments(files, { ruleIds });
  const sorted = sortForCleanup(scan.files);
  const flagged = sorted.filter((s) => flaggedCount(s) > 0);
  const shown = (all ? sorted : flagged).slice(0, LIST_MAX);
  const sum = totals(scan.files);

  outEmphasis(`━━ 今あるコメント (コードのファイル ${num(scan.files.length)} 件・コメント ${num(sum.comments)} 行 / ${num(sum.lines)} 行 (${pct(sum.comments, sum.lines)}))`);
  if (shown.length === 0) {
    out("  変更の経緯・コメントアウトしたコード" + (ruleIds ? "・業務ルールの中身" : "") + "に当たるコメントは見つかりませんでした");
  } else {
    out(listHeader(ruleIds));
    for (const summary of shown) out(listRow(summary, ruleIds));
    const rest = (all ? sorted : flagged).length - shown.length;
    if (rest > 0) out(`  ほか ${num(rest)} ファイル`);
  }
  out("");
  const parts = SCANNED_COMMENT_KINDS.filter((k) => ruleIds || k !== "rule-text").map(
    (k) => `${COMMENT_ISSUE_LABELS[k]} ${num(sum.counts[k] ?? 0)} 行`,
  );
  out(`合計: ${parts.join("・")} (${num(flagged.length)} ファイル)`);
  if (unreadable > 0) out(`読めなかったファイル: ${num(unreadable)} 件 (1 MiB 超・文字コードが分からないものなど)`);
  out("コードを言い直しているだけ・コードと食い違うコメントは数えていません (整理を頼むときに AI が読んで判断します)");
  if (flagged.length > 0) {
    out(`ファイルの行と、チャットに頼む文を見る: ${COMMENTS_COMMAND} ${quoteIfNeeded(flagged[0]!.path)}`);
  }
  return 0;
}

function quoteIfNeeded(path: string): string {
  return /[\s"']/.test(path) ? `"${path.replace(/"/g, '\\"')}"` : path;
}

/** 引数のパスをルートからの相対 (/ 区切り) にする。ルートの外・おかしなパスは null */
function toRelative(root: string, cwd: string, arg: string): string | null {
  const rel = relative(resolve(root), resolve(cwd, arg));
  if (rel === "" || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) return null;
  const posix = rel.split(sep).join("/");
  return invalidPathReason(posix) !== null ? null : posix;
}

function showFiles(root: string, args: readonly string[], ruleIds: boolean): number {
  let code = 0;
  args.forEach((arg, index) => {
    if (index > 0) out("");
    const rel = toRelative(root, process.cwd(), arg);
    if (rel === null) {
      err(`${TOOL_NAME}: ${arg}: プロジェクトのルート (${root}) の中のファイルを指定してください`);
      code = 1;
      return;
    }
    if (commentLanguageOf(rel) === undefined) {
      err(`${TOOL_NAME}: ${rel}: コメントを読めない種類のファイルです`);
      code = 1;
      return;
    }
    const lines = readCodeLines(root, rel);
    if (lines === null) {
      err(`${TOOL_NAME}: ${rel}: 読めませんでした (無い・1 MiB 超・文字コードが分からない・ルートの外を指すなど)`);
      code = 1;
      return;
    }
    const scan = scanComments([{ path: rel, lines }], { ruleIds });
    const summary = scan.files[0]!;
    outEmphasis(`━━ ${rel} (コメント ${num(summary.comments)} 行 / ${num(summary.lines)} 行 (${pct(summary.comments, summary.lines)}))`);
    if (scan.issues.length === 0) {
      out("  変更の経緯・コメントアウトしたコード" + (ruleIds ? "・業務ルールの中身" : "") + "に当たるコメントは見つかりませんでした");
    } else {
      for (const line of describeCommentIssues(scan.issues, maskLine, DETAIL_MAX)) out(line);
      out("");
      out("直し方:");
      const kinds = SCANNED_COMMENT_KINDS.filter((k) => summary.counts[k] > 0);
      for (const kind of kinds) out(`  - ${COMMENT_FIXES[kind]}`);
    }
    out("");
    out("チャットに頼む文 (コメントだけを整理し、コードは変えない。ファイルごとに 1 回ずつ):");
    for (const line of buildCleanupRequest(rel, { ruleIds }).split("\n")) out(`  ${line}`);
  });
  return code;
}
