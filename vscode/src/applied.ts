/**
 * 当てた変更 1 回分を、履歴 (.tazuna/history/) から画面に出す形で読む。
 * 履歴のファイルは非信頼入力として、パスと形を確かめてから使う
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invalidPathReason } from "../../src/core/applier.ts";
import { countLineChanges } from "../../src/core/diff.ts";
import { decodeFile } from "../../src/core/encoding.ts";
import { parseChangesRecovering } from "../../src/core/parser.ts";
import { historyRoot, listHistoryIds, readManifest, type ManifestFileEntry, type ManifestOp } from "../../src/infra/history.ts";
import { readSourceTextFile } from "../../src/commands/pack-io.ts";
import { loadSlnmixConfig } from "../../src/pack/slnmixConfig.ts";

export interface AppliedFile {
  /** ルート相対 (/ 区切り) */
  path: string;
  op: ManifestOp;
  /** 新規 / 削除 / 仕様書 など (ふつうの変更は空) */
  label: string;
  /** 仕様書か作業メモ */
  isDoc: boolean;
  /** 増えた行と減った行 (数えられなければ null) */
  added: number | null;
  removed: number | null;
}

export interface AppliedChange {
  id: string;
  at: Date;
  /** 概要の 1 行目 */
  title: string;
  /** AI が決めたこと (概要の「前提: 」「決定: 」の行) */
  decisions: string[];
  files: AppliedFile[];
}

export type Side = "before" | "after";

/** 履歴に残した変更の前か後のバイト列 (無い = 作った・消したなら null) */
export function readSide(root: string, id: string, side: Side, path: string): Uint8Array | null {
  if (!isHistoryId(id) || invalidPathReason(path) !== null) return null;
  try {
    return new Uint8Array(readFileSync(join(historyRoot(root), id, side, path)));
  } catch {
    return null;
  }
}

const isHistoryId = (id: string): boolean => /^[0-9]{4}-[0-9]{2}-[0-9]{2}_[0-9]{4}(-[0-9]+)?$/.test(id);

function linesOf(bytes: Uint8Array | null): string[] | null {
  if (bytes === null) return [];
  try {
    return decodeFile(bytes).lines.map((l) => l.text);
  } catch {
    return null;
  }
}

function countsOf(root: string, id: string, path: string): { added: number; removed: number } | null {
  const before = linesOf(readSide(root, id, "before", path));
  const after = linesOf(readSide(root, id, "after", path));
  return before === null || after === null ? null : countLineChanges(before, after);
}

/** 概要の 1 行目と、AI が決めたことの行 */
export function readSummary(header: string): { title: string; decisions: string[] } {
  const lines = header.split(/\r?\n/).map((l) => l.replace(/^[\s#>*-]+/, "").trim());
  const decisions = lines
    .map((l) => /^(?:前提|決定)\s*[::]\s*(.+)$/.exec(l)?.[1])
    .filter((l): l is string => l !== undefined);
  return { title: lines.find((l) => l !== "") ?? "", decisions };
}

export function summaryOf(changesText: string): { title: string; decisions: string[] } {
  return readSummary(parseChangesRecovering(changesText.replace(/^\uFEFF/, "")).changeSet.header);
}

const OP_LABEL: Readonly<Partial<Record<ManifestOp, string>>> = { create: "新規", delete: "削除", vbproj: "登録" };

function labelOf(entry: ManifestFileEntry, docs: { spec: string; memo: string } | null): { label: string; isDoc: boolean } {
  if (docs !== null && entry.path.startsWith(`${docs.spec}/`)) return { label: "仕様書", isDoc: true };
  if (docs !== null && entry.path === docs.memo) return { label: "作業メモ", isDoc: true };
  return { label: OP_LABEL[entry.op] ?? "", isDoc: false };
}

function docsPlaces(root: string): { spec: string; memo: string } | null {
  const docs = loadSlnmixConfig(root, { readTextFile: readSourceTextFile }).config.docs;
  return docs === undefined ? null : { spec: docs.spec.replace(/\/+$/, ""), memo: docs.memo };
}

/** 履歴 1 件を読む。巻き戻し済み・読めない・何も書いていないものは null */
export function readApplied(root: string, id: string): AppliedChange | null {
  if (!isHistoryId(id)) return null;
  try {
    const manifest = readManifest(root, id);
    if (manifest === null || typeof manifest !== "object" || manifest.undoneAt !== undefined) return null;
    if (!Array.isArray(manifest.files)) return null;
    const at = new Date(manifest.appliedAt);
    if (Number.isNaN(at.getTime())) return null;
    const docs = docsPlaces(root);
    // 仕様書とコードの対応の記録は tazuna のためのもの (元に戻すときは一緒に戻る) なので出さない
    const files = manifest.files
      .filter((f) => f?.applied === true && f.op !== "spec-lock" && typeof f.path === "string" && invalidPathReason(f.path) === null)
      .map((f) => {
        const counts = countsOf(root, id, f.path);
        return {
          path: f.path,
          op: f.op,
          ...labelOf(f, docs),
          added: counts?.added ?? null,
          removed: counts?.removed ?? null,
        };
      });
    if (files.length === 0) return null;
    let summary = { title: "", decisions: [] as string[] };
    try {
      summary = summaryOf(readFileSync(join(historyRoot(root), id, "changes.md"), "utf8"));
    } catch {
      // 原本を読めなくても、ファイルの一覧は出す
    }
    return { id, at, ...summary, files };
  } catch {
    return null;
  }
}

/** 巻き戻していない直近の変更 */
export function latestApplied(root: string): AppliedChange | null {
  const ids = listHistoryIds(root);
  for (let i = ids.length - 1; i >= 0; i--) {
    const change = readApplied(root, ids[i] as string);
    if (change !== null) return change;
  }
  return null;
}
