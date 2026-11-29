/**
 * コミットに検証の記録 (Tazuna-Verified:) を足す (tazuna commit と git.commitEachApply の自動コミット。v0.30.0)。
 * このリポジトリで tazuna verify を一度も使っていなければ何も足さない (使っていない人のコミットに none を並べないため)
 */
import { posix } from "node:path";
import {
  approvedTrailer,
  describeVerifiedState,
  isExpectedRed,
  matchVerifyRecord,
  pendingFlags,
  verifiedTrailer,
  type VerifiedState,
} from "../core/verify-report.ts";
import { hasVerifyRecords, latestVerifyRecord, takeSnapshot } from "../infra/verify.ts";

/** パスを比べる形 (git の返す形にそろえ、Windows・macOS は大文字小文字を区別しない) */
export function pathKey(path: string, platform: NodeJS.Platform = process.platform): string {
  const normalized = posix.normalize(path.replace(/\\/g, "/"));
  return platform === "win32" || platform === "darwin" ? normalized.toLowerCase() : normalized;
}

export interface VerifiedTrailer {
  /** メッセージの末尾に足す行 (Tazuna-Verified: と、人の承認があれば Tazuna-Approved:) */
  lines: string[];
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
  const approved = approvedTrailer(state);
  return {
    lines: approved === null ? [verifiedTrailer(state)] : [verifiedTrailer(state), approved],
    description: describeVerifiedState(state),
    state,
  };
}

/**
 * 検証済みとしてコミットしてよいか (git.requireVerified)。検証したときと同じ中身で、すべて通り (開発の流れの
 * テストの段で、新しいテストが正しく落ちたものを含む)、人の確認がすべて承認済みなら null。そうでなければ理由
 */
export function unverifiedReason(trailer: VerifiedTrailer | null): string | null {
  if (trailer === null) return "このリポジトリにはまだ検証の記録がありません";
  const { state } = trailer;
  if (state.kind === "none") return "このコミットのファイルを tazuna verify で検証していません";
  if (state.kind === "stale") return `検証 (レポート ${state.record.id}) の後にファイルが変わっています`;
  if (state.record.outcome !== "passed" && !isExpectedRed(state.record)) return `検証 (レポート ${state.record.id}) が通っていません`;
  const pending = pendingFlags(state.record).length;
  if (pending > 0) return `人の確認が ${pending} か所、承認されていません (レポート ${state.record.id})`;
  return null;
}
