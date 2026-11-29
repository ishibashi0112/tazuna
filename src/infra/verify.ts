/**
 * tazuna verify の記録の読み書きと、検証した状態の指紋 (v0.30.0)。
 *
 * - 記録とレポート: 状態ディレクトリの reports/<ID>.json と <ID>.md (ID は YYYY-MM-DD_HHmmss)
 * - 定義の変更の承認: reports/approvals.json (同じ中身の定義の変更を、検証のたびに聞き直さないため)
 *
 * 状態ディレクトリは非信頼入力 (リポジトリに同梱され得る) なので、読んだ記録は形を確かめてから使う
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invalidPathReason } from "../core/applier.ts";
import { RECORD_FORMAT, type FileFingerprint, type VerifyRecord } from "../core/verify-report.ts";
import { sha256 } from "./files.ts";
import { gitHeadCommit, trackedLineChanges, workingTreeChanges } from "./git.ts";
import { stateDir } from "./history.ts";

export function reportsDir(root: string): string {
  return join(stateDir(root), "reports");
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** 記録の ID: YYYY-MM-DD_HHmmss (同じ秒なら -2, -3 …) */
export function createReportId(root: string, now: Date): string {
  const base =
    `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}_` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  let id = base;
  for (let n = 2; existsSync(join(reportsDir(root), `${id}.json`)); n++) id = `${base}-${n}`;
  return id;
}

/** 別名に書いてから置き換える (途中で止まっても壊れた記録を残さない) */
function writeAtomic(path: string, text: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
}

/** 記録 (.json) とレポート (.md) を書く。戻り値はレポートのパス */
export function writeVerifyRecord(root: string, record: VerifyRecord, markdown: string): string {
  const dir = reportsDir(root);
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, `${record.id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  const md = join(dir, `${record.id}.md`);
  writeAtomic(md, markdown);
  return md;
}

const ID_PATTERN = /^\d{4}-\d{2}-\d{2}_\d{6}(-\d+)?$/;

function listRecordIds(root: string): string[] {
  const dir = reportsDir(root);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.slice(0, -".json".length))
    .filter((id) => ID_PATTERN.test(id))
    .sort((a, b) => {
      // 同じ秒の -2 は後に並べる
      const [ab = "", an = "0"] = a.split("-").length > 3 ? [a.slice(0, a.lastIndexOf("-")), a.slice(a.lastIndexOf("-") + 1)] : [a, "1"];
      const [bb = "", bn = "0"] = b.split("-").length > 3 ? [b.slice(0, b.lastIndexOf("-")), b.slice(b.lastIndexOf("-") + 1)] : [b, "1"];
      return ab === bb ? Number(an) - Number(bn) : ab < bb ? -1 : 1;
    });
}

/** 検証の記録が 1 つでもあるか (コミットに Tazuna-Verified: を書くのは、このリポジトリで検証を使い始めてから) */
export function hasVerifyRecords(root: string): boolean {
  return listRecordIds(root).length > 0;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 読んだ記録の形を確かめる (使う所だけ。合わなければ null) */
export function validateRecord(raw: unknown, id: string): VerifyRecord | null {
  if (!isObject(raw) || raw["format"] !== RECORD_FORMAT || raw["id"] !== id) return null;
  if (typeof raw["startedAt"] !== "string" || typeof raw["finishedAt"] !== "string") return null;
  const git = raw["git"];
  if (git !== null && !(isObject(git) && (git["head"] === null || typeof git["head"] === "string"))) return null;
  const files = raw["files"];
  if (!Array.isArray(files)) return null;
  for (const f of files) {
    if (!isObject(f) || typeof f["path"] !== "string" || invalidPathReason(f["path"]) !== null) return null;
    if (f["sha256"] !== null && typeof f["sha256"] !== "string") return null;
  }
  const during = raw["changedDuringRun"];
  if (!Array.isArray(during) || !during.every((p) => typeof p === "string")) return null;
  const steps = raw["steps"];
  if (!Array.isArray(steps)) return null;
  for (const s of steps) {
    if (!isObject(s) || typeof s["key"] !== "string" || typeof s["name"] !== "string" || typeof s["status"] !== "string") return null;
    if (s["tests"] !== null && !isObject(s["tests"])) return null;
  }
  if (raw["outcome"] !== "passed" && raw["outcome"] !== "failed" && raw["outcome"] !== "interrupted") return null;
  const definitions = raw["definitions"];
  if (!Array.isArray(definitions) || !definitions.every((d) => isObject(d) && typeof d["by"] === "string")) return null;
  const review = raw["review"] ?? null;
  if (review !== null) {
    if (!isObject(review) || !Array.isArray(review["flags"]) || !Array.isArray(review["notes"])) return null;
    for (const f of review["flags"]) {
      if (!isObject(f) || typeof f["kind"] !== "string" || typeof f["path"] !== "string" || !Array.isArray(f["lines"])) return null;
      const a = f["approval"];
      if (a !== null && !(isObject(a) && typeof a["by"] === "string" && typeof a["at"] === "string")) return null;
    }
  }
  const flow = raw["flow"];
  if (flow !== undefined && !validFlowRecord(flow)) return null;
  const record = { ...(raw as unknown as VerifyRecord), review: review as VerifyRecord["review"] };
  // 足したコメントの数 (v0.37.0) は形が違えば外す (記録の読み返しには使わない)
  const comments = raw["comments"];
  const count = (k: string): boolean => isObject(comments) && Number.isInteger(comments[k]) && (comments[k] as number) >= 0;
  if (comments !== undefined && !["lines", "comments", "history", "commentedCode"].every(count)) delete record.comments;
  // 変えた行がテストで動いたか (v0.38.0) も形が違えば外す (flow next とコミットの記録が数を読む)
  if (raw["coverage"] !== undefined && !validCoverageRecord(raw["coverage"])) delete record.coverage;
  return record;
}

const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;

/** 変えた行がテストで動いたか (v0.38.0) の形 */
function validCoverageRecord(coverage: unknown): boolean {
  if (!isObject(coverage) || !Array.isArray(coverage["sources"]) || !isStringArray(coverage["notes"]) || !Array.isArray(coverage["files"])) return false;
  for (const s of coverage["sources"]) {
    if (!isObject(s) || typeof s["step"] !== "string" || typeof s["path"] !== "string" || !isCount(s["entries"])) return false;
    if (s["format"] !== null && typeof s["format"] !== "string") return false;
  }
  for (const f of coverage["files"]) {
    if (!isObject(f) || typeof f["path"] !== "string" || invalidPathReason(f["path"]) !== null) return false;
    if (f["state"] !== "measured" && f["state"] !== "not-loaded" && f["state"] !== "unmeasured") return false;
    if (!["changed", "executable", "covered", "more"].every((k) => isCount(f[k]))) return false;
    if ((f["covered"] as number) > (f["executable"] as number) || !Array.isArray(f["uncovered"])) return false;
    if (!f["uncovered"].every((l: unknown) => isObject(l) && isCount(l["line"]) && typeof l["text"] === "string")) return false;
  }
  return true;
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isApprover = (v: unknown): boolean => v === null || (isObject(v) && typeof v["by"] === "string" && typeof v["at"] === "string");

/** 開発の流れの ID ごとの結果 (v0.33.0) の形 */
function validFlowRecord(flow: unknown): boolean {
  if (!isObject(flow) || typeof flow["expectedRed"] !== "boolean" || !Array.isArray(flow["designs"])) return false;
  const unexpected = flow["unexpected"];
  if (!isObject(unexpected) || typeof unexpected["count"] !== "number" || !isStringArray(unexpected["names"])) return false;
  if (!isStringArray(flow["codeChanged"])) return false;
  for (const d of flow["designs"]) {
    if (!isObject(d) || typeof d["design"] !== "string" || typeof d["premise"] !== "string" || typeof d["tests"] !== "string") return false;
    if (d["stage"] !== "tests" && d["stage"] !== "implement" && d["stage"] !== "changed") return false;
    if (!isApprover(d["premiseApproval"]) || !isApprover(d["testsApproval"]) || !isStringArray(d["changedFiles"])) return false;
    if (typeof d["reapproval"] !== "boolean" || !Array.isArray(d["rows"])) return false;
    for (const r of d["rows"]) {
      if (!isObject(r) || typeof r["id"] !== "string" || typeof r["text"] !== "string" || typeof r["verdict"] !== "string") return false;
      if (!isStringArray(r["kinds"]) || !isStringArray(r["refs"]) || typeof r["retired"] !== "boolean") return false;
      const a = r["auto"];
      if (a !== null && !(isObject(a) && typeof a["outcome"] === "string" && Array.isArray(a["cases"]))) return false;
    }
  }
  return true;
}

/** 新しい順に最大 limit 件の記録 (読めない・形の違うものは飛ばす。開発の流れのテストの承認が、前の検証を探す) */
export function recentVerifyRecords(root: string, limit: number): VerifyRecord[] {
  const records: VerifyRecord[] = [];
  for (const id of listRecordIds(root).reverse()) {
    if (records.length >= limit) break;
    try {
      const record = validateRecord(JSON.parse(readFileSync(join(reportsDir(root), `${id}.json`), "utf8")), id);
      if (record !== null) records.push(record);
    } catch {
      // 読めない記録は飛ばす
    }
  }
  return records;
}

/** 直近の記録 (読めない・形の違うものは飛ばさず、そこで null。古い記録を新しいものと取り違えないため) */
export function latestVerifyRecord(root: string): VerifyRecord | null {
  const id = listRecordIds(root).at(-1);
  if (id === undefined) return null;
  try {
    return validateRecord(JSON.parse(readFileSync(join(reportsDir(root), `${id}.json`), "utf8")), id);
  } catch {
    return null;
  }
}

// ---- 定義の変更の承認 ----

export interface StoredApproval {
  /** 無ければ定義の変更 (走らせる前の確認)。"review" は検証の後の印 (sha256 は印の中身の指紋) */
  kind?: "review";
  path: string;
  sha256: string | null;
  by: string;
  at: string;
}

const APPROVALS_FILE = "approvals.json";
const APPROVALS_MAX = 500;

export function readApprovals(root: string): StoredApproval[] {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(reportsDir(root), APPROVALS_FILE), "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.filter(
      (a): a is StoredApproval =>
        isObject(a) &&
        typeof a["path"] === "string" &&
        (a["sha256"] === null || typeof a["sha256"] === "string") &&
        typeof a["by"] === "string" &&
        typeof a["at"] === "string" &&
        (a["kind"] === undefined || a["kind"] === "review"),
    );
  } catch {
    return [];
  }
}

export function addApprovals(root: string, approvals: readonly StoredApproval[]): void {
  if (approvals.length === 0) return;
  const dir = reportsDir(root);
  mkdirSync(dir, { recursive: true });
  const all = [...readApprovals(root), ...approvals].slice(-APPROVALS_MAX);
  writeAtomic(join(dir, APPROVALS_FILE), `${JSON.stringify(all, null, 2)}\n`);
}

// ---- 検証した状態の指紋 ----

/** 状態ディレクトリ (.tazuna/・旧 .petari/) の中は数えない (記録そのものが入るため) */
const STATE_PATH = /^\.(tazuna|petari)(\/|$)/i;

/** ファイルの中身の指紋。無ければ null。シンボリックリンクはリンク先の文字列、フォルダ (サブモジュール) は "directory" */
export function fingerprintFile(root: string, path: string): string | null {
  const abs = join(root, path);
  try {
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) return `link:${sha256(Buffer.from(readlinkSync(abs), "utf8"))}`;
    if (st.isDirectory()) return "directory";
    return sha256(readFileSync(abs));
  } catch {
    return null;
  }
}

export interface Snapshot {
  head: string | null;
  files: FileFingerprint[];
  /** files のうち、まだ git の管理に入っていないもの */
  untracked: Set<string>;
}

/** HEAD と中身の違うファイルとその指紋。git が無い・リポジトリでなければ null */
export function takeSnapshot(root: string): Snapshot | null {
  const head = gitHeadCommit(root);
  if (head === undefined) return null;
  const changes = workingTreeChanges(root);
  if (changes === null) return null;
  const files: FileFingerprint[] = [];
  const untracked = new Set<string>();
  for (const c of changes) {
    if (STATE_PATH.test(c.path)) continue;
    files.push({ path: c.path, sha256: fingerprintFile(root, c.path) });
    if (c.untracked) untracked.add(c.path);
  }
  return { head, files, untracked };
}

/** HEAD からの増減の行数 (未追跡のファイルは全行を足した行として数える。1 MiB を超えるもの・バイナリは数えない) */
export function lineChanges(root: string, snapshot: Snapshot): { added: number; removed: number } | null {
  const tracked = snapshot.head === null ? { added: 0, removed: 0 } : trackedLineChanges(root);
  if (tracked === null) return null;
  let added = tracked.added;
  for (const path of snapshot.untracked) {
    try {
      const bytes = readFileSync(join(root, path));
      if (bytes.length > 1024 * 1024 || bytes.includes(0)) continue;
      const text = bytes.toString("utf8");
      if (text === "") continue;
      added += text.split(/\r\n|\n|\r/).length - (/(\r\n|\n|\r)$/.test(text) ? 1 : 0);
    } catch {
      // 読めないものは数えない
    }
  }
  return { added, removed: tracked.removed };
}
