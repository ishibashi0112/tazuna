import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/**
 * git を読み取りだけで呼ぶための共通の指定。
 * - `core.fsmonitor=false`: リポジトリの設定 (.git/config) に書かれたコマンドを git status / ls-files の
 *   ついでに実行させない (設定が書き換えられていた場合の備え。changes.md からは .git に書けない)
 * - `GIT_OPTIONAL_LOCKS=0`: git status が索引 (.git/index) を書き直さない。VS Code のソース管理などが
 *   同時に動いていても index.lock でぶつからない。古い git は知らない環境変数を無視する
 *   (`--no-optional-locks` は git 2.15 未満で使えない)
 */
const GIT_READ_ONLY_ARGS = ["-c", "core.fsmonitor=false"] as const;

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
}

/**
 * 未コミット変更のあるファイル一覧 (§9)。
 * Git が使えない / リポジトリでない場合は null (Git は必須ではない)。
 */
export async function gitDirtyFiles(root: string): Promise<string[] | null> {
  try {
    const { stdout } = await execFileP("git", [...GIT_READ_ONLY_ARGS, "status", "--porcelain"], {
      cwd: root,
      env: gitEnv(),
      windowsHide: true,
    });
    return stdout.split("\n").filter((l) => l.trim() !== "");
  } catch {
    return null;
  }
}

/**
 * git が管理しているファイル(追跡中 + .gitignore に一致しない未追跡)のルート相対パス(`/` 区切り)。
 * `git ls-files` はカレント配下だけを、カレントからの相対で返すので、ルートで実行する。
 * 子プロセスは配列引数(シェル非経由)。
 */
export function listGitFiles(rootDir: string): { ok: true; files: string[] } | { ok: false; message: string } {
  const result = spawnSync(
    "git",
    [...GIT_READ_ONLY_ARGS, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: rootDir,
      env: gitEnv(),
      maxBuffer: 256 * 1024 * 1024,
      windowsHide: true,
      timeout: 60_000,
    },
  );
  if (result.error !== undefined) {
    const code = (result.error as NodeJS.ErrnoException).code;
    return { ok: false, message: code === "ENOENT" ? "git が見つかりません" : result.error.message };
  }
  if (result.status !== 0) {
    const detail = result.stderr.toString("utf8").trim().split(/\r?\n/)[0] ?? "";
    return { ok: false, message: detail === "" ? `git ls-files が終了コード ${result.status ?? "不明"} で終了しました` : detail };
  }
  // 競合中のファイルは段ごとに並ぶので重ねない
  const files = [...new Set(result.stdout.toString("utf8").split("\0").filter((p) => p !== ""))];
  return { ok: true, files };
}

/** 読み取りだけの git を同期で実行する (仕様書とコードのずれを求めるとき。指定は上と同じ) */
function runGitRead(rootDir: string, args: readonly string[], input?: string): { ok: boolean; stdout: Buffer; error?: NodeJS.ErrnoException } {
  const result = spawnSync("git", [...GIT_READ_ONLY_ARGS, ...args], {
    cwd: rootDir,
    ...(input === undefined ? {} : { input }),
    env: { ...gitEnv(), GIT_LITERAL_PATHSPECS: "1" },
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    timeout: 120_000,
  });
  return {
    ok: result.error === undefined && result.status === 0,
    stdout: result.stdout ?? Buffer.alloc(0),
    ...(result.error !== undefined ? { error: result.error as NodeJS.ErrnoException } : {}),
  };
}

/**
 * HEAD と違う (変更・追加・削除した) パスかを調べる関数。求められなければ null。パスはルートからの相対
 */
export function changedPaths(rootDir: string, paths: readonly string[]): ((path: string) => boolean) | null {
  const key = (p: string): string => p.replace(/\\/g, "/").normalize("NFC").toLowerCase();
  if (paths.length === 0) return () => false;
  // git status はリポジトリの最上位からのパスで返すので、ルートがその下のフォルダならその分を外す
  const prefix = runGitRead(rootDir, ["rev-parse", "--show-prefix"]);
  if (!prefix.ok) return null;
  const base = prefix.stdout.toString("utf8").trim();
  // --untracked-files=all: 利用者の設定 (status.showUntrackedFiles=no など) によらず、作ったファイルも見る
  const status = runGitRead(rootDir, ["status", "--porcelain", "-z", "--untracked-files=all", "--", ...paths]);
  if (!status.ok) return null;
  const changed = new Set<string>();
  const add = (fromTop: string): void => {
    if (fromTop.startsWith(base)) changed.add(key(fromTop.slice(base.length)));
  };
  const entries = status.stdout.toString("utf8").split("\0").filter((entry) => entry !== "");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as string;
    add(entry.slice(3));
    // 名前の変更 (R) と写し (C) は、次の項目が元の名前 (索引側・作業ツリー側のどちらの欄でも)
    if (/[RC]/.test(entry.slice(0, 2))) {
      const from = entries[i + 1];
      if (from !== undefined) add(from);
      i++;
    }
  }
  return (path) => changed.has(key(path));
}

/**
 * ディレクトリの下のファイルごとの、最後に変えたコミット (ルートからの相対パス → sha)。git が無い・コミットが
 * 無ければ空。仕様書とコードのずれを、記録の無い仕様書で求めるのに使う (commands/spec-sync.ts)
 */
export function lastCommitsUnder(rootDir: string, directory: string): Map<string, string> {
  const found = new Map<string, string>();
  const result = runGitRead(rootDir, ["log", "--format=%x01%H", "--name-only", "--no-renames", "--relative", "-z", "--", directory]);
  if (!result.ok) return found;
  for (const part of result.stdout.toString("utf8").split("\u0001").slice(1)) {
    const sha = part.slice(0, part.search(/[^0-9a-f]|$/));
    for (const name of part.slice(sha.length).split("\0")) {
      const path = name.replace(/^\n+/, "");
      if (path !== "" && !found.has(path)) found.set(path, sha);
    }
  }
  return found;
}

/**
 * コミットのファイルの中身をまとめて読む (git を 1 回だけ動かす。`commit` は sha、`path` はルートからの相対)。
 * 順は渡した順で、無い・読めないものは null
 */
export function blobsAt(rootDir: string, items: ReadonlyArray<{ commit: string; path: string }>): Array<Buffer | null> {
  const empty = items.map(() => null);
  if (items.length === 0 || items.some((i) => /[\n\r\0]/.test(i.path) || !/^[0-9a-f]+$/.test(i.commit))) return empty;
  const result = runGitRead(rootDir, ["cat-file", "--batch"], items.map((i) => `${i.commit}:./${i.path}\n`).join(""));
  if (!result.ok) return empty;
  const out = result.stdout;
  const blobs: Array<Buffer | null> = [];
  let at = 0;
  for (let i = 0; i < items.length; i++) {
    const end = out.indexOf(0x0a, at);
    if (end === -1) return empty;
    const header = /^[0-9a-f]+ (\w+) (\d+)$/.exec(out.subarray(at, end).toString("utf8"));
    at = end + 1;
    if (header === null) {
      blobs.push(null);
      continue;
    }
    const size = Number(header[2]);
    blobs.push(header[1] === "blob" ? out.subarray(at, at + size) : null);
    at += size + 1;
  }
  return blobs;
}
