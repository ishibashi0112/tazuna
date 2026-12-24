/**
 * 仕様書とコードのずれの検出 (core/spec-sync.ts) のファイル I/O (v0.45.0)。
 *
 * - 適用のとき: 仕様書を書いた changes.md なら、対象ファイルのコードの指紋を仕様書のフォルダの記録
 *   (.tazuna-spec.json) に残す (planSpecLock。書き込みと履歴は commands/apply.ts。undo・コミットの対象)
 * - パック・docs check・watch: 記録と今のコードを比べ、仕様書の後に変わったファイルを求める (findStaleSpecs)。
 *   記録の無い仕様書 (0.44.0 までに書いたもの) は、仕様書を最後に変えたコミットのコードと比べる
 * - パックのとき: AI に渡したコードの指紋を状態ディレクトリ (PC ごと) に残す (recordSeen)。パックの後に手で直した
 *   ファイルは AI が見ていないので、仕様書を書いてもずれとして残す
 *
 * 対象ファイルの章・記録のパスは非信頼入力 (リポジトリの文書) なので、ルートの中の通常のファイルだけを読む
 */
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { invalidPathReason } from "../core/applier.ts";
import { commentLanguageOf } from "../core/comment-check.ts";
import { readSpecIds } from "../core/docs-check.ts";
import {
  codeFingerprint,
  declaresDocsUnchanged,
  parseSpecLock,
  pathKey,
  renderSpecLock,
  SPEC_LOCK_NAME,
  staleFiles,
  updateSpecLock,
  type CodeChange,
  type SpecLock,
  type StaleSpec,
} from "../core/spec-sync.ts";
import { isInsideRoot, readFileState, writeBytes } from "../infra/files.ts";
import { blobsAt, changedPaths, lastCommitsUnder } from "../infra/git.ts";
import { stateDir } from "../infra/history.ts";
import { isDocFileName, type DocEntry } from "../pack/docs.ts";
import { decodeSourceBuffer } from "../pack/services/repomixExporter.ts";
import { loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";

/** 指紋を求めるファイルの大きさの上限 (これを超えるものは見ない) */
const CODE_MAX_BYTES = 4 * 1024 * 1024;

const decode = (bytes: Uint8Array | null | undefined): string | null => {
  if (bytes === null || bytes === undefined || bytes.length > CODE_MAX_BYTES) return null;
  try {
    return decodeSourceBuffer(Buffer.from(bytes));
  } catch {
    return null;
  }
};

/** ルートの中の通常のファイルを読む (無い・読めない・大きすぎる・ルートの外は null) */
export function readCodeFile(root: string, path: string): string | null {
  if (invalidPathReason(path) !== null) return null;
  const abs = join(root, path);
  try {
    const st = lstatSync(abs);
    if (!st.isFile() || st.size > CODE_MAX_BYTES || !isInsideRoot(root, abs)) return null;
    return decode(readFileSync(abs));
  } catch {
    return null;
  }
}

const fingerprintOf = (path: string, text: string | null): string | null => (text === null ? null : codeFingerprint(path, text));

/** 対象ファイルの章のうち、ファイル 1 つを指すもの (グロブは除く) */
const targetPaths = (specPath: string, content: string): string[] => [
  ...new Set(readSpecIds(specPath, content).targets.map((t) => t.path).filter((p) => !/[*?{}[\]]/.test(p))),
];

// ---- 記録 ----

const lockPath = (specDir: string): string => `${specDir.replace(/\/+$/, "")}/${SPEC_LOCK_NAME}`;

/** 記録を読む (無ければ空。壊れていれば broken) */
function readLock(root: string, specDir: string): { lock: SpecLock; broken: boolean } {
  const text = readCodeFile(root, lockPath(specDir));
  if (text === null) return { lock: new Map(), broken: false };
  const lock = parseSpecLock(text);
  return lock === null ? { lock: new Map(), broken: true } : { lock, broken: false };
}

/**
 * 記録の無い仕様書の、比べる元の指紋: 仕様書を最後に変えたコミットの、対象ファイルのコード。仕様書に未コミットの
 * 変更がある・コミットしていない・git が無いものは求めない (いつのコードから書いたか分からないため)
 */
function gitBaselines(root: string, specDir: string, specs: ReadonlyArray<{ path: string; content: string }>): Map<string, Map<string, string>> {
  const found = new Map<string, Map<string, string>>();
  if (specs.length === 0) return found;
  const commits = new Map([...lastCommitsUnder(root, specDir)].map(([path, sha]) => [pathKey(path), { path, sha }]));
  if (commits.size === 0) return found;
  const isChanged = changedPaths(root, specs.map((s) => commits.get(pathKey(s.path))?.path ?? s.path));
  if (isChanged === null) return found;
  const items: Array<{ spec: string; commit: string; path: string }> = [];
  for (const spec of specs) {
    const last = commits.get(pathKey(spec.path));
    if (last === undefined || isChanged(last.path)) continue;
    for (const path of targetPaths(spec.path, spec.content)) {
      if (invalidPathReason(path) === null) items.push({ spec: spec.path, commit: last.sha, path });
    }
  }
  const blobs = blobsAt(root, items);
  items.forEach((item, i) => {
    const hash = fingerprintOf(item.path, decode(blobs[i]));
    if (hash === null) return;
    const files = found.get(item.spec) ?? new Map<string, string>();
    files.set(pathKey(item.path), hash);
    found.set(item.spec, files);
  });
  return found;
}

// ---- AI が見たコード ----

const SEEN_FILE = "pack-seen.json";

const seenPath = (root: string): string => join(stateDir(root), SEEN_FILE);

interface PackSeen {
  /** パックで AI に渡したコード (パス (小文字) → 指紋) */
  files: Map<string, string>;
  /** パックのときに既にずれていたファイル (仕様書の名前 → パス → 仕様書を書いたときの指紋) */
  stale: Map<string, Map<string, string>>;
}

const stringEntries = (value: unknown): Map<string, string> =>
  typeof value !== "object" || value === null
    ? new Map()
    : new Map(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === "string"));

/** 前のパックの記録。無い・読めなければ null */
function readSeen(root: string): PackSeen | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(seenPath(root), "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const { format, files, stale } = raw as { format?: unknown; files?: unknown; stale?: unknown };
    if (format !== 1 || typeof files !== "object" || files === null) return null;
    const specs = typeof stale === "object" && stale !== null ? Object.entries(stale) : [];
    return { files: stringEntries(files), stale: new Map(specs.map(([spec, bases]) => [spec, stringEntries(bases)])) };
  } catch {
    return null;
  }
}

function writeSeen(root: string, seen: PackSeen): void {
  const abs = seenPath(root);
  if (!isInsideRoot(root, abs)) return;
  const stale = Object.fromEntries([...seen.stale].map(([spec, bases]) => [spec, Object.fromEntries(bases)]));
  writeBytes(abs, Buffer.from(`${JSON.stringify({ format: 1, files: Object.fromEntries(seen.files), stale }, null, 1)}\n`, "utf8"));
}

const seenKey = (path: string): string => pathKey(path).toLowerCase();

/**
 * パックに入れたファイルの指紋と、そのときのずれを残す (docs/ 連携があり、状態ディレクトリがあるときだけ)。残せなくても何も止めない
 * (そのときは、仕様書を書いた時点のコードを AI が見たものとみなす)
 */
export function recordSeen(root: string, paths: readonly string[], stale: ReadonlyMap<string, ReadonlyMap<string, string>>): void {
  try {
    if (!existsSync(stateDir(root))) return;
    const seen = new Map<string, string>();
    for (const path of paths) {
      if (commentLanguageOf(path) === undefined) continue;
      const hash = fingerprintOf(path, readCodeFile(root, path));
      if (hash !== null) seen.set(seenKey(path), hash);
    }
    writeSeen(root, { files: seen, stale: new Map([...stale].map(([spec, bases]) => [spec, new Map(bases)])) });
  } catch {
    // 記録できなくてもパックは続ける
  }
}

/** 当てた (巻き戻した) 変更を重ねる: 変更の前が AI の見たものと同じなら、変更の後も AI の知っている中身 */
function advanceSeen(seen: Map<string, string>, changes: readonly CodeChange[]): void {
  for (const change of changes) {
    if (commentLanguageOf(change.path) === undefined) continue;
    const key = seenKey(change.path);
    const known = seen.get(key);
    const before = fingerprintOf(change.path, change.before);
    if (known !== undefined && before !== null && known !== before) continue;
    const after = fingerprintOf(change.path, change.after);
    if (after === null) seen.delete(key);
    else if (known !== undefined || before === null) seen.set(key, after);
  }
}

/** 適用・巻き戻しの後に、AI が見たコードの記録を進める (記録が無ければ何もしない) */
export function noteSeenChanges(
  root: string,
  changes: ReadonlyArray<{ path: string; before: Uint8Array | null; after: Uint8Array | null }>,
): void {
  try {
    const seen = readSeen(root);
    if (seen === null) return;
    advanceSeen(seen.files, changes.map((c) => ({ path: c.path, before: decode(c.before), after: decode(c.after) })));
    writeSeen(root, seen);
  } catch {
    // 記録できなくても適用の結果は変えない
  }
}

// ---- 適用のとき ----

export interface SpecLockWrite {
  /** 記録のパス (ルート相対) */
  path: string;
  before: Uint8Array | null;
  after: Uint8Array;
}

export interface SpecLockInput {
  /** changes.md の CHANGES の概要 */
  header: string;
  /** 書き込むファイル (.vbproj への登録を除く) */
  changes: ReadonlyArray<{ path: string; before: Uint8Array | null; after: Uint8Array | null }>;
  /** 書いた中身が今のものと同じだった (適用済みの) ファイル。仕様書なら「変わる所がない」と確かめたものとして扱う */
  unchanged: readonly string[];
  /** 一部しか当てられなかった (--partial) ファイル。仕様書でも記録しない */
  partial?: ReadonlySet<string>;
}

export interface SpecLockPlan {
  /** 記録の書き込み (変わらなければ null) */
  write: SpecLockWrite | null;
  /** 前からのずれのうち、照らしたと書かれていないので残したファイル */
  kept: string[];
}

/** 仕様書とコードの対応の記録の更新。docs/ 連携が無い・仕様書に関わらない変更なら null */
export function planSpecLock(root: string, input: SpecLockInput): SpecLockPlan | null {
  const config = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  const specDir = config.conflict === undefined ? config.config.docs?.spec : undefined;
  if (specDir === undefined) return null;
  const prefix = `${pathKey(specDir).replace(/\/+$/, "")}/`;
  const specName = (path: string): string | null => {
    const key = pathKey(path);
    if (!key.toLowerCase().startsWith(prefix.toLowerCase())) return null;
    const name = key.slice(prefix.length);
    return name.includes("/") || !isDocFileName(name) ? null : name;
  };
  const changes: CodeChange[] = input.changes.map((c) => ({ path: c.path, before: decode(c.before), after: decode(c.after) }));
  const behaviorUnchanged = declaresDocsUnchanged(input.header);
  const writesSpec = [...changes.map((c) => c.path), ...input.unchanged].some((p) => specName(p) !== null);
  if (!writesSpec && !behaviorUnchanged) return null;

  const file = lockPath(specDir);
  const abs = join(root, file);
  if (!isInsideRoot(root, abs)) return null;
  const state = readFileState(abs);
  if (state.symlink) return null;
  const { lock } = readLock(root, specDir);

  const byPath = new Map(changes.map((c) => [seenKey(c.path), c]));
  const textAfter = (path: string): string | null => {
    const change = byPath.get(seenKey(path));
    return change === undefined ? readCodeFile(root, path) : change.after;
  };
  const written: Array<{ spec: string; targets: string[] }> = [];
  const deleted: string[] = [];
  for (const path of [...changes.map((c) => c.path), ...input.unchanged]) {
    const name = specName(path);
    if (name === null || input.partial?.has(path) === true) continue;
    const content = textAfter(path);
    if (content === null) deleted.push(name);
    else written.push({ spec: name, targets: targetPaths(path, content) });
  }
  const { files: seen, stale } = readSeen(root) ?? { files: new Map<string, string>(), stale: new Map<string, Map<string, string>>() };
  advanceSeen(seen, changes);

  const names = (FS_DEPS.listFileNames(join(root, specDir)) ?? []).filter(isDocFileName);
  let baselines: Map<string, Map<string, string>> | null = null;
  const { lock: next, kept } = updateSpecLock({
    lock,
    written,
    deleted,
    fingerprintAfter: (path) => fingerprintOf(path, textAfter(path)),
    seen: (path) => seen.get(seenKey(path)),
    behaviorUnchanged,
    changes,
    specs: names,
    header: input.header,
    staleAtPack: (spec, path) => stale.get(spec)?.get(path),
    baseline: (name) => {
      baselines ??= gitBaselines(
        root,
        specDir,
        names.flatMap((n) => {
          const content = lock.has(pathKey(n)) ? null : readCodeFile(root, `${prefix}${n}`);
          return content === null ? [] : [{ path: `${prefix}${n}`, content }];
        }),
      );
      return baselines.get(`${prefix}${name}`);
    },
  });
  const text = renderSpecLock(next);
  return { write: text === renderSpecLock(lock) ? null : { path: file, before: state.bytes, after: Buffer.from(text, "utf8") }, kept };
}

// ---- ずれ ----

export interface SpecSyncState {
  /** 仕様書の後にコードが変わった仕様書 (名前順) */
  stale: StaleSpec[];
  /** 記録が壊れていて読めない (マージの印が残っているなど。git の履歴から求める) */
  brokenLock: string | null;
  /** 比べる元の無い仕様書 (記録が無く、git の履歴からも求められない。書いたばかりでコミットしていない など) */
  unknown: string[];
  /** ずれたファイルの、仕様書を書いたときの指紋 (仕様書の名前 → パス → 指紋。パックのときに残す) */
  bases: Map<string, Map<string, string>>;
}

/** 仕様書ごとに、仕様書の後に変わったファイルを求める。求められないもの (記録も git の履歴も無い) は unknown に */
export function findStaleSpecs(root: string, specDir: string, specs: readonly DocEntry[]): SpecSyncState {
  if (specs.length === 0) return { stale: [], brokenLock: null, unknown: [], bases: new Map() };
  const { lock, broken } = readLock(root, specDir);
  const nameOf = (spec: DocEntry): string => pathKey(spec.relativePath).split("/").pop() ?? "";
  const baselines = gitBaselines(
    root,
    specDir,
    specs.filter((s) => !lock.has(nameOf(s))).map((s) => ({ path: s.relativePath, content: s.content })),
  );
  const cache = new Map<string, string | null>();
  const now = (path: string): string | null => {
    const known = cache.get(path);
    if (known !== undefined) return known;
    const hash = fingerprintOf(path, readCodeFile(root, path));
    cache.set(path, hash);
    return hash;
  };
  const stale: StaleSpec[] = [];
  const unknown: string[] = [];
  const bases = new Map<string, Map<string, string>>();
  for (const spec of specs) {
    const base = lock.get(nameOf(spec)) ?? baselines.get(spec.relativePath);
    if (base === undefined) {
      unknown.push(spec.relativePath);
      continue;
    }
    const files = staleFiles(base, now);
    if (files.length === 0) continue;
    stale.push({ path: spec.relativePath, files });
    bases.set(nameOf(spec), new Map([...base].filter(([path]) => files.some((f) => f.path === path))));
  }
  return { stale, brokenLock: broken ? lockPath(specDir) : null, unknown, bases };
}
