/**
 * 対象のプロジェクト。フォルダーと、ソリューションが複数あるときに選んだものを持つ。
 * ルートの決め方・パックの対象の決め方は tazuna のコマンドと同じ (そのフォルダーで打ったのと同じ結果になる)
 */
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { resolvePackTarget } from "../../src/commands/pack-io.ts";
import { stateDir } from "../../src/infra/history.ts";
import { findProjectRoot } from "../../src/infra/root.ts";
import { GENERATED_OUTPUTS } from "../../src/pack/initProject.ts";
import { hasConfigFile } from "../../src/pack/slnmixConfig.ts";

export interface Project {
  folder: string;
  /** ソリューションが複数あるときに選んだもの (絶対パス) */
  target?: string;
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

export const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

export const rootOf = (project: Project): string => findProjectRoot(project.folder);

export const nameOf = (folder: string): string => basename(resolve(folder)) || folder;

/** 同じ場所か (Windows・macOS は大文字小文字を区別しないのが普通) */
export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const key = (p: string): string => (platform === "win32" || platform === "darwin" ? resolve(p).toLowerCase() : resolve(p));
  return key(a) === key(b);
}

/** path が dir の中か */
export function isInside(dir: string, path: string): boolean {
  for (let p = dirname(resolve(path)); ; p = dirname(p)) {
    if (samePath(p, dir)) return true;
    if (dirname(p) === p) return false;
  }
}

/** tazuna の設定をしたことがあるか */
export const isConfigured = (root: string): boolean => hasConfigFile(root, isFile) || existsSync(stateDir(root));

export type PackTarget =
  | { kind: "ok"; args: string[] }
  | { kind: "choose"; candidates: string[] }
  | { kind: "error"; message: string };

/** tazuna pack に渡す引数。フォルダーで決まらなければ (設定ファイルが上のフォルダーにあるなど) ルートで探す */
export function packTargetOf(project: Project): PackTarget {
  const root = rootOf(project);
  if (project.target !== undefined && isFile(project.target)) {
    return { kind: "ok", args: [project.target, "--root", root] };
  }
  let message: string | null = null;
  for (const input of samePath(project.folder, root) ? [root] : [project.folder, root]) {
    const found = resolvePackTarget(input);
    if (found.kind !== "error") return { kind: "ok", args: [input, "--root", root] };
    if (found.candidates !== undefined) return { kind: "choose", candidates: found.candidates };
    message ??= found.message;
  }
  return { kind: "error", message: message ?? "" };
}

/** 前回のパックの更新時刻 (無ければ null)。中身は読まない */
export function packTimeOf(root: string): number | null {
  try {
    return statSync(join(root, GENERATED_OUTPUTS[0] ?? "")).mtimeMs;
  } catch {
    return null;
  }
}

