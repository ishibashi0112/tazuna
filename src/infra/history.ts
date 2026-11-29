/**
 * 履歴ディレクトリ (.tazuna/history/。旧版の .petari/ だけがあればそちら) の読み書き (§5)。
 */
import type { ApplyFlowRecord } from "../core/flow-gate.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDirectoryName } from "../brand.ts";
import type { Operation } from "../types.ts";
import { sha256, writeBytes } from "./files.ts";

/** manifest 上の操作種別。"vbproj" は tazuna が自動で行った .vbproj / .csproj への Compile 登録 (設計書 §11.1) */
export type ManifestOp = Operation | "vbproj";

export interface ManifestFileEntry {
  path: string;
  op: ManifestOp;
  /** この .vbproj / .csproj に自動登録した .vb / .cs (ルート相対)。AI の変更対象と同じファイルに登録した場合も付く */
  registered?: string[];
  /** このファイルに実際に書き込んだか (--partial でスキップされたら false) */
  applied: boolean;
  /** replace のブロック総数 (他の操作は 0) */
  blocks: number;
  /** 適用できたブロック数 */
  appliedBlocks: number;
  /** --partial でスキップしたブロック (index と理由) */
  skippedBlocks?: { index: number; reason: string }[];
  /** REPLACE が既に存在したためスキップしたブロック index (冪等性・成功扱い) */
  alreadyAppliedBlocks?: number[];
  /** ファイル全体が適用済みだったため書き込みをスキップした */
  alreadyApplied?: boolean;
  beforeSha256: string | null;
  afterSha256: string | null;
}

export interface Manifest {
  id: string;
  appliedAt: string;
  success: boolean;
  partial: boolean;
  source: { type: "file" | "clipboard" | "downloads" | "project-root"; path?: string };
  /** changes.md の指紋 (core/fingerprint.ts)。同じ changes.md の再適用検出に使う (v0.10.0〜) */
  changesFingerprint?: string;
  /** undo で巻き戻した日時 (ISO 8601)。巻き戻し済みの履歴は再適用検出の対象外 */
  undoneAt?: string;
  /** この適用で書いたファイルを tazuna がコミットした記録 (git.commitEachApply / tazuna commit) */
  committed?: { sha: string; at: string };
  /**
   * 適用したときの HEAD (コミットが無ければ null。git が無い・リポジトリでなければ省略)。
   * 次の適用の前に自動でコミットするのは、HEAD がこのままのときだけ (利用者が先にコミットしていれば任せる)
   */
  gitHead?: string | null;
  /**
   * 開発の流れの段 (業務ルール・場面の ID のある設計書があるときだけ。v0.32.0)。当てたときの段と、
   * 段の外の変更 (厳しさが記録のとき当てたもの)。非信頼入力 (読むときは readApplyFlowRecord で形を確かめる)
   */
  flow?: ApplyFlowRecord;
  files: ManifestFileEntry[];
}

function isDirectory(absPath: string): boolean {
  try {
    return statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

/** 状態ディレクトリの名前 (.tazuna。旧版の .petari だけがあれば .petari。brand.ts の stateDirectoryName) */
export function stateDirName(root: string): string {
  return stateDirectoryName(root, isDirectory);
}

/** 状態ディレクトリ (PC ごとの設定と履歴) の絶対パス */
export function stateDir(root: string): string {
  return join(root, stateDirName(root));
}

export function historyRoot(root: string): string {
  return join(stateDir(root), "history");
}

/** 履歴 ID: YYYY-MM-DD_HHmm。同分内の衝突は連番サフィックス (§5) */
export function createHistoryId(root: string, now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const base = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;
  let id = base;
  for (let n = 2; existsSync(join(historyRoot(root), id)); n++) {
    id = `${base}-${n}`;
  }
  return id;
}

/**
 * 履歴保存は 2 段階 (§4.1 手順 4)。
 * begin: 書き換え前に changes.md 原本と before/ を保存 (途中クラッシュでも復元材料が残る)
 * finish: 書き換え後に after/ と manifest.json を保存
 */
export function beginHistory(
  root: string,
  id: string,
  changesText: string,
  before: Map<string, Uint8Array | null>,
): string {
  const dir = join(historyRoot(root), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "changes.md"), changesText, "utf8");
  for (const [path, bytes] of before) {
    if (bytes !== null) writeBytes(join(dir, "before", path), bytes);
  }
  return dir;
}

export function finishHistory(
  root: string,
  id: string,
  manifest: Manifest,
  after: Map<string, Uint8Array | null>,
): void {
  const dir = join(historyRoot(root), id);
  for (const [path, bytes] of after) {
    if (bytes !== null) writeBytes(join(dir, "after", path), bytes);
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

export function listHistoryIds(root: string): string[] {
  const dir = historyRoot(root);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

/**
 * historyLimit を超えた古い履歴を削除する (§10)。null = 無制限。
 * まだコミットしていない適用 (tazuna commit がまとめる分。findUncommittedApplies) は、上限を超えてもコミットするまで
 * 残す (消すと、その回で書いたファイルが tazuna commit から黙って漏れる)
 */
export function pruneHistory(root: string, limit: number | null): string[] {
  if (limit === null || limit < 1) return [];
  const ids = listHistoryIds(root);
  const keep = new Set(findUncommittedApplies(root).map((f) => f.id));
  const excess = ids.slice(0, Math.max(0, ids.length - limit)).filter((id) => !keep.has(id));
  for (const id of excess) {
    rmSync(join(historyRoot(root), id), { recursive: true, force: true });
  }
  return excess;
}

export function readManifest(root: string, id: string): Manifest | null {
  const p = join(historyRoot(root), id, "manifest.json");
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as Manifest;
}

/** undo の完了を manifest に記録する (再適用検出で「巻き戻し済み」を区別するため) */
export function markUndone(root: string, id: string, at: Date): void {
  const p = join(historyRoot(root), id, "manifest.json");
  const manifest = JSON.parse(readFileSync(p, "utf8")) as Manifest;
  manifest.undoneAt = at.toISOString();
  writeFileSync(p, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/** tazuna がこの適用の分をコミットしたことを manifest に記録する (undo と次のコミットの対象から外すため) */
export function markCommitted(root: string, id: string, sha: string, at: Date): void {
  const p = join(historyRoot(root), id, "manifest.json");
  const manifest = JSON.parse(readFileSync(p, "utf8")) as Manifest;
  manifest.committed = { sha, at: at.toISOString() };
  writeFileSync(p, JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

/**
 * まだコミットしていない適用 (古い順)。巻き戻していない直近の履歴から遡り、同じコミットの上で当てたもの
 * (適用したときの HEAD が直近の適用と同じ) を集める。コミット済みの履歴・HEAD が違う履歴 (その間に利用者が
 * コミットした・ブランチを変えた)・HEAD の記録がない履歴 (0.23.0 より前の版で当てた・git の外) の手前で止める
 * (直近の 1 件は HEAD の記録がなくても含める)。manifest は非信頼入力なので、読めない・形が違う履歴に当たったら
 * そこで止める (推測で含めない)
 */
export function findUncommittedApplies(root: string): Array<{ id: string; manifest: Manifest }> {
  const found: Array<{ id: string; manifest: Manifest }> = [];
  for (const id of listHistoryIds(root).reverse()) {
    let manifest: Manifest | null;
    try {
      manifest = readManifest(root, id);
    } catch {
      break;
    }
    if (manifest === null || typeof manifest !== "object" || !Array.isArray(manifest.files)) break;
    if (manifest.undoneAt !== undefined) continue;
    if (manifest.committed !== undefined) break;
    if (!manifest.files.some((f) => f?.applied === true)) continue;
    const newest = found[0];
    if (newest !== undefined) {
      const base = newest.manifest.gitHead;
      if (base === undefined || manifest.gitHead !== base) break;
    }
    found.push({ id, manifest });
  }
  return found.reverse();
}

/**
 * 同じ指紋の changes.md を適用した履歴 (巻き戻し済み・書き込みなしを除く) を新しい順に
 * 探し、最初に見つかった履歴 ID を返す。指紋を持たない旧形式の manifest は、保存済みの
 * changes.md 原本から fallback で算出する (null = 算出不能として対象外)。
 * manifest は非信頼入力のため、読めない・形が違うものは黙って対象外にする。
 */
export function findAppliedHistory(
  root: string,
  fingerprint: string,
  fallback: (changesText: string) => string | null,
): string | null {
  for (const id of listHistoryIds(root).reverse()) {
    let manifest: Manifest | null;
    try {
      manifest = readManifest(root, id);
    } catch {
      continue;
    }
    if (manifest === null || typeof manifest !== "object") continue;
    if (manifest.undoneAt !== undefined) continue;
    if (!Array.isArray(manifest.files) || !manifest.files.some((f) => f?.applied === true)) continue;
    let fp: string | null = null;
    if (typeof manifest.changesFingerprint === "string") {
      fp = manifest.changesFingerprint;
    } else {
      const p = join(historyRoot(root), id, "changes.md");
      try {
        fp = fallback(readFileSync(p, "utf8"));
      } catch {
        fp = null;
      }
    }
    if (fp === fingerprint) return id;
  }
  return null;
}

export { sha256 };
