/**
 * コミットに検証の記録 (Tazuna-Verified:) を足す (tazuna commit と git.commitEachApply の自動コミット。v0.30.0)。
 * このリポジトリで tazuna verify を一度も使っていなければ何も足さない (使っていない人のコミットに none を並べないため)
 */
import { posix } from "node:path";
import { describeVerifiedState, matchVerifyRecord, verifiedTrailer, type VerifiedState } from "../core/verify-report.ts";
import { hasVerifyRecords, latestVerifyRecord, takeSnapshot } from "../infra/verify.ts";

/** パスを比べる形 (git の返す形にそろえ、Windows・macOS は大文字小文字を区別しない) */
export function pathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = posix.normalize(path.replace(/\\/g, "/"));
  return platform === "win32" || platform === "darwin" ? normalized.toLowerCase() : normalized;
}

export interface VerifiedTrailer {
  /** メッセージの末尾に足す行 */
  line: string;
  /** 画面に出す説明 */
  description: string;
  state: VerifiedState;
}

/** コミットするファイル (ルートからの相対) の検証の記録。検証を使っていない・git でなければ null */
export function verifiedTrailerFor(root: string, commitPaths: readonly string[]): VerifiedTrailer | null {
  if (!hasVerifyRecords(root)) return null;
  const snapshot = takeSnapshot(root);
  if (snapshot === null) return null;
  const state = matchVerifyRecord(latestVerifyRecord(root), snapshot, commitPaths, (p) => pathKey(p));
  return { line: verifiedTrailer(state), description: describeVerifiedState(state), state };
}
