/**
 * 前の変更の残り (core/follow-up.ts) のファイル I/O (v0.46.0)。
 *
 * - 適用のとき: コメントの検査の指摘と、仕様書の更新の入っていないコードを状態ディレクトリの followup.json に残す
 *   (noteFollowUp)。巻き戻したら外す (dropFollowUp)
 * - パックのとき: もう無くなったものを外し、仕様書のずれ (spec-sync.ts) と合わせて <follow_up> にする (collectFollowUp)
 *
 * 記録は PC ごと (状態ディレクトリは git に入らない)。読めない・書けないときは無いものとして続け、何も止めない
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CommentIssue } from "../core/comment-check.ts";
import { readSpecIds } from "../core/docs-check.ts";
import {
  describeFollowUp,
  dropPaths,
  EMPTY_FOLLOW_UP,
  isEmptyFollowUp,
  markPacked,
  mergeFollowUp,
  parseFollowUp,
  pruneFollowUp,
  renderFollowUp,
  renderFollowUpBlock,
  type FollowUp,
} from "../core/follow-up.ts";
import { maskCredentials } from "../core/mask.ts";
import { declaresDocsUnchanged, mentionsFile, pathKey } from "../core/spec-sync.ts";
import { deleteFile, isInsideRoot, writeBytes } from "../infra/files.ts";
import { stateDir } from "../infra/history.ts";
import { resolveDocs, type DocEntry, type DocsResolution } from "../pack/docs.ts";
import { loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { crosscheckDocs, isCodePath, lookupStaleSpecs } from "./docs-check-run.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";
import { readCodeFile } from "./spec-sync.ts";

const filePath = (root: string): string => join(stateDir(root), "followup.json");

function read(root: string): FollowUp {
  try {
    return parseFollowUp(readFileSync(filePath(root), "utf8"));
  } catch {
    return EMPTY_FOLLOW_UP;
  }
}

function write(root: string, followUp: FollowUp): void {
  const abs = filePath(root);
  if (!existsSync(stateDir(root)) || !isInsideRoot(root, abs)) return;
  if (!isEmptyFollowUp(followUp)) writeBytes(abs, Buffer.from(renderFollowUp(followUp), "utf8"));
  else if (existsSync(abs)) deleteFile(abs);
}

/** docs/ 連携の文書 (連携が無ければ null) */
function readDocs(root: string): DocsResolution | null {
  const config = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  const docs = config.conflict === undefined ? config.config.docs : undefined;
  return docs === undefined ? null : resolveDocs(root, docs, { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames });
}

/** 仕様書の「対象ファイル」に書かれたパス (小文字) */
const speccedPaths = (specs: readonly DocEntry[]): Set<string> =>
  new Set(specs.flatMap((s) => readSpecIds(s.relativePath, s.content).targets.map((t) => pathKey(t.path).toLowerCase())));

/** 振る舞いを決めないことが分かっているコード (デザイナーのファイル・AssemblyInfo など自動で作られるもの・設定・型の宣言・SQL) */
const NOT_SPECCED = /(?:^|\/)(?:My Project|Properties)\/|\.designer\.(?:vb|cs)$|\.config\.[cm]?[jt]s$|\.d\.ts$|\.sql$/i;

const needsSpec = (path: string): boolean => isCodePath(path) && !NOT_SPECCED.test(path);

export interface AppliedChange {
  /** changes.md の CHANGES の概要 */
  header: string;
  /** 書いたファイル (消したものを除く) */
  written: readonly string[];
  /** 中身が今のものと同じだったファイル (仕様書なら「変わる所がない」と確かめたもの) */
  unchanged: readonly string[];
  /** 足した・変えた行のコメントの指摘 */
  comments: readonly CommentIssue[];
}

/** 適用の後の記録。端末に出す行 (仕様書の更新が入っていないとき) を返す */
export function noteFollowUp(root: string, applied: AppliedChange): string[] {
  const docs = readDocs(root);
  const docsUnchanged = declaresDocsUnchanged(applied.header);
  const specDir = docs === null ? null : `${pathKey(docs.config.spec).replace(/\/+$/, "").toLowerCase()}/`;
  const writesSpec = specDir !== null && [...applied.written, ...applied.unchanged].some((p) => pathKey(p).toLowerCase().startsWith(specDir));
  const code = docs === null || writesSpec || docsUnchanged ? [] : applied.written.filter(needsSpec);
  const specced = docs === null || code.length === 0 ? new Set<string>() : speccedPaths(docs.spec);
  const added: FollowUp = {
    comments: applied.comments.flatMap((c) => (c.text.trim() === "" ? [] : [{ path: c.path, kind: c.kind, text: c.text.trim() }])),
    unspecced: code.filter((p) => !specced.has(pathKey(p).toLowerCase())),
  };
  const current = read(root);
  // 「docs: 変更なし (理由)」で名前を挙げたファイルは、仕様書に書かなくてよいと AI が確かめたもの
  const known = docsUnchanged ? dropPathsFromSpec(current, current.unspecced.filter((p) => mentionsFile(applied.header, p))) : current;
  write(root, mergeFollowUp(known, added));
  if (code.length === 0) return [];
  const names = `${code.slice(0, 3).join("、")}${code.length > 3 ? ` ほか ${code.length - 3} 件` : ""}`;
  return [
    `! 仕様書の更新が入っていません (変えたコード: ${names})。次のパックで AI に伝えます。今のチャットで直すなら「仕様書も直して」と頼んでください`,
  ];
}

const dropPathsFromSpec = (followUp: FollowUp, paths: readonly string[]): FollowUp => ({
  comments: followUp.comments,
  unspecced: dropPaths(followUp, paths).unspecced,
});

/** 巻き戻したファイルの分を外す */
export function dropFollowUp(root: string, paths: readonly string[]): void {
  try {
    const current = read(root);
    if (!isEmptyFollowUp(current)) write(root, dropPaths(current, paths));
  } catch {
    // 外せなくても、次のパックでファイルを見て外す
  }
}

export interface CollectedFollowUp {
  /** <follow_up> ブロック (残りが無ければ undefined) */
  block: string | undefined;
  /** 端末の 1 行 */
  summary: string | undefined;
  /** ずれたファイルの、仕様書を書いたときの指紋 (spec-sync.ts の recordSeen に渡す) */
  bases: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

const mask = (text: string): string => maskCredentials(text, { vbSource: false, strict: true }).content;

/** パックに書き添える残りを集める */
export function collectFollowUp(root: string, docs: DocsResolution | undefined): CollectedFollowUp {
  const sync = docs === undefined ? null : lookupStaleSpecs(root, docs);
  const stale = sync?.stale ?? [];
  const findings = new Map<string, string[]>();
  if (docs !== undefined && stale.length > 0) {
    try {
      for (const issue of crosscheckDocs(root, docs, new Set(stale.map((s) => s.path)))) {
        const line = `${issue.line === null ? "" : `${issue.line} 行目: `}${issue.message}`;
        findings.set(issue.path, [...(findings.get(issue.path) ?? []), line]);
      }
    } catch {
      // 突き合わせられなくても、変わったファイルは伝える
    }
  }
  const specced = docs === undefined ? new Set<string>() : speccedPaths(docs.spec);
  const followUp = pruneFollowUp(read(root), {
    lines: (path) => readCodeFile(root, path)?.split(/\r\n|\n|\r/) ?? null,
    specced: (path) => specced.has(pathKey(path).toLowerCase()),
  });
  const shown: FollowUp = docs === undefined ? { ...followUp, unspecced: [] } : followUp;
  try {
    write(root, markPacked(followUp));
  } catch {
    // 印を付けられなくても続ける
  }
  return {
    block: renderFollowUpBlock({
      stale: stale.map((s) => ({ path: s.path, files: s.files, findings: findings.get(s.path) ?? [] })),
      followUp: shown,
      transform: mask,
    }),
    summary: describeFollowUp(stale.length, shown),
    bases: sync?.bases ?? new Map(),
  };
}
