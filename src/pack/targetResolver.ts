/**
 * 入力(.sln / .slnx / .vbproj / .csproj / ディレクトリ / 省略)から対象を決める。
 *
 * - ファイル指定: 対応している拡張子ならそのまま採用
 * - ディレクトリ指定・省略(カレント)は次の順(0.46.0 から、深いフォルダと .slnx とソリューションの無い
 *   プロジェクトも自分で見つける):
 *   1. 設定ファイルの kind: "generic"(ソリューションを使わない構成)か target
 *   2. 直下のソリューション(同じ名前の .sln と .slnx が並んでいれば .slnx。移行の途中とみなす)
 *   3. 直下にプロジェクトファイルが無ければ、下のフォルダのソリューション
 *   4. ソリューションがどこにも無ければ、下のフォルダも含めたプロジェクトファイルすべて
 *      (同じ名前のものは浅い方だけ)
 * - ソリューションが複数あるときは候補を並べてエラー(勝手に選ばない)
 *
 * ファイルシステムは deps 注入とし、単体テスト可能に保つ。
 */

import * as path from "node:path";
import { INIT_COMMAND } from "../brand.ts";
import { PROJECT_FILE, SOLUTION_FILE, TARGET_FILE, TARGET_FILES_LABEL } from "./projectLanguage.ts";
import { CONFIG_FILE_NAME, configFileNameIn } from "./slnmixConfig.ts";

export interface TargetResolverDeps {
  isDirectory(absolutePath: string): boolean;
  isFile(absolutePath: string): boolean;
  /** ディレクトリ直下のファイル名一覧(取得できなければ undefined) */
  listFileNames(absolutePath: string): string[] | undefined;
  /**
   * 下のフォルダ(直下も含む)のソリューションとプロジェクトファイル(directory からの相対パス。`/` 区切り)。
   * 見本・取り込んだコードのフォルダのものは除いてある。省略時は直下だけを見る
   */
  findTargetFiles?(directory: string): string[];
  /**
   * そのディレクトリの slnmix.config.json の `target`(未設定なら undefined)。
   * 省略時は設定ファイルを見ない
   */
  readConfigTarget?(directory: string): string | undefined;
  /**
   * そのディレクトリの slnmix.config.json が kind: "generic" か。省略時は
   * 設定ファイルを見ない
   */
  isGenericConfig?(directory: string): boolean;
}

export type TargetResolution =
  | { kind: "file"; path: string; autoDetected: boolean; source?: "config" }
  /** ソリューションが無く、見つけたプロジェクトファイルすべてを対象にする(絶対パス) */
  | { kind: "projects"; directory: string; paths: string[] }
  /** ソリューションを使わない構成(設定ファイルの kind: "generic")。rootDir は設定の場所 */
  | { kind: "generic"; rootDir: string }
  /** candidates: ソリューションが複数あって決められないとき、その絶対パス */
  | { kind: "error"; message: string; candidates?: string[] };

/**
 * @param input CLI の位置引数(省略時 undefined)
 * @param cwd 実行時のカレントディレクトリ(省略時の探索基準)
 */
export function resolveTarget(
  input: string | undefined,
  cwd: string,
  deps: TargetResolverDeps,
): TargetResolution {
  if (input === undefined) {
    return detectInDirectory(cwd, "カレントディレクトリ", deps);
  }
  const absolutePath = path.resolve(cwd, input);
  if (deps.isDirectory(absolutePath)) {
    return detectInDirectory(absolutePath, absolutePath, deps);
  }
  if (deps.isFile(absolutePath)) {
    if (TARGET_FILE.test(absolutePath)) {
      return { kind: "file", path: absolutePath, autoDetected: false };
    }
    return {
      kind: "error",
      message: `対応していない入力です(${TARGET_FILES_LABEL} のみ): ${absolutePath}`,
    };
  }
  return {
    kind: "error",
    message: `入力ファイルが見つかりません: ${absolutePath}`,
  };
}

function detectInDirectory(
  directory: string,
  displayName: string,
  deps: TargetResolverDeps,
): TargetResolution {
  // kind: "generic" なら探さない。設定を置いた人だけが変わる明示の形
  if (deps.isGenericConfig?.(directory) === true) {
    return { kind: "generic", rootDir: directory };
  }
  const configured = deps.readConfigTarget?.(directory);
  if (configured !== undefined) {
    return resolveConfigured(directory, configured, deps);
  }
  const names = deps.listFileNames(directory);
  if (names === undefined) {
    return {
      kind: "error",
      message: `ディレクトリを読み取れません: ${directory}`,
    };
  }
  const direct = names.filter((name) => TARGET_FILE.test(name));
  let found = direct;
  if (!direct.some((name) => SOLUTION_FILE.test(name))) {
    const deep = deps.findTargetFiles?.(directory) ?? [];
    // 直下にプロジェクトがあれば、下のフォルダのソリューションは別の物とみなして、直下のプロジェクトだけにする
    found = direct.length > 0 && deep.some((name) => SOLUTION_FILE.test(name)) ? direct : [...new Set([...direct, ...deep])];
  }
  const solutions = preferSlnx(found.filter((name) => SOLUTION_FILE.test(name))).sort(byDepth);
  const toAbsolute = (relativePath: string): string => path.join(directory, ...relativePath.split("/"));
  if (solutions.length === 1) {
    return { kind: "file", path: toAbsolute(solutions[0] ?? ""), autoDetected: true };
  }
  if (solutions.length > 1) {
    return {
      kind: "error",
      message: [
        `${displayName} にソリューションが複数あります。対象を指定してください(${CONFIG_FILE_NAME} の "target" に書いておけます):`,
        ...solutions.map((name) => `  - ${name}`),
      ].join("\n"),
      candidates: solutions.map(toAbsolute),
    };
  }
  // 同じ名前のものが深いフォルダにもあれば、控えのコピーとみなして浅い方だけにする
  const projects = found
    .filter((name) => PROJECT_FILE.test(name))
    .sort(byDepth)
    .filter((name, i, all) => all.findIndex((other) => baseName(other) === baseName(name)) === i);
  if (projects.length === 1) {
    return { kind: "file", path: toAbsolute(projects[0] ?? ""), autoDetected: true };
  }
  if (projects.length > 1) {
    return { kind: "projects", directory, paths: projects.map(toAbsolute) };
  }
  return {
    kind: "error",
    message: [
      `${displayName} に ${TARGET_FILES_LABEL} が見つかりません: ${directory}`,
      `初めてなら npx ${INIT_COMMAND} でセットアップしてください(VB.NET / C# でないプロジェクトは ${CONFIG_FILE_NAME} の kind: "generic" で動きます)。`,
    ].join("\n"),
  };
}

/** 設定ファイルの target を使う */
function resolveConfigured(directory: string, configured: string, deps: TargetResolverDeps): TargetResolution {
  const configName = configFileNameIn(directory, deps.isFile);
  if (!TARGET_FILE.test(configured)) {
    return { kind: "error", message: `${configName} の target は ${TARGET_FILES_LABEL} を指定してください: ${configured}` };
  }
  const absolutePath = path.resolve(directory, configured);
  // .sln を .slnx に移した後も、設定を直さずに続けられるように
  const migrated = absolutePath.replace(/\.sln$/i, ".slnx");
  const target = [absolutePath, migrated].find((candidate) => deps.isFile(candidate));
  return target === undefined
    ? { kind: "error", message: `${configName} の target が見つかりません: ${absolutePath}` }
    : { kind: "file", path: target, autoDetected: true, source: "config" };
}

/** 同じフォルダに同じ名前の .sln と .slnx があれば .slnx だけを残す */
function preferSlnx(solutions: readonly string[]): string[] {
  const slnx = new Set(solutions.filter((name) => /\.slnx$/i.test(name)).map((name) => name.toLowerCase()));
  return solutions.filter((name) => !slnx.has(`${name.toLowerCase()}x`));
}

const baseName = (relativePath: string): string => path.posix.basename(relativePath).toLowerCase();

/** 浅いものを先に、同じ深さは名前の順 */
function byDepth(a: string, b: string): number {
  return a.split("/").length - b.split("/").length || a.localeCompare(b);
}
