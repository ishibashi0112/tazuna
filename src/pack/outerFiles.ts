/**
 * ソリューションの構成で、プロジェクトファイルに書かれていないファイルのうちパックに入れるものを選ぶ(v0.46.0)。
 *
 * .sln / .vbproj / .csproj に載るのはサーバー側のソースだけで、同じリポジトリのフロントエンド(web/ など)・README・
 * appsettings.json・SQL などは載らない。git が管理しているファイルの一覧から足して、1 つのパックで全体像になるようにする。
 *
 * 入れないもの:
 * - プロジェクトの項目(<file> か <ui_summary> に入っている)・ソリューションと旧スタイルのプロジェクトファイル・.resx
 *   (<directory_structure> と <environment> に反映済み)。SDK スタイルのプロジェクトファイルと Directory.Build.props などは
 *   小さく、参照の追加などで AI が直すので入れる
 * - どのプロジェクトにも入っていない .vb / .cs(ビルドされない古いコードや控えのコピー。入れると AI が取り違える)
 * - bin / obj と、NuGet の packages フォルダ
 * - 対象でないソリューションのフォルダ(1 つのリポジトリに別のアプリが並んでいるとき)
 * - 種類で外すもの(データ・鍵・取り込んだコード・圧縮済み・生成コード・種類の分からないもの)。init が generic 構成の
 *   include / exclude を決めるのと同じ判定(includePlanner.ts)を、設定に書かずにパックのたびに行う。設定に include が
 *   あればそちらを使う
 *
 * 純粋関数(ファイルの大きさ・先頭は呼び出し側の関数で読む)。
 */

import * as path from "node:path";
import { planInclude, type IncludePlan } from "./includePlanner.ts";
import { SOLUTION_FILE } from "./projectLanguage.ts";
import { isWithinDirectory } from "./rootResolver.ts";
import { collectGitFiles, type GitFilesDeps } from "./services/extraRootsCollector.ts";
import type { VbprojParseResult } from "./types.ts";

/** 旧来の NuGet の packages フォルダの中(`packages/<名前>.<版>/`。JavaScript のモノレポの packages/ とは名前の形で見分ける) */
export function isNugetPackagesPath(relativePath: string): boolean {
  return /(?:^|\/)packages\/[^/]+\.\d+\.\d+[^/]*\//i.test(relativePath);
}

export interface OuterFilesInput {
  rootDir: string;
  /** git が管理しているファイル(ルート相対・`/` 区切り。パック自身の出力などは除いたもの) */
  gitFiles: readonly string[];
  projects: readonly VbprojParseResult[];
  /** 対象のソリューション・プロジェクトファイルの絶対パス */
  targetPaths: readonly string[];
  /** 設定の include / exclude */
  include?: readonly string[] | undefined;
  exclude: readonly string[];
}

export interface OuterFilesDeps extends GitFilesDeps {
  /** ファイルの先頭(生成コードの印などの判定)。読めなければ undefined */
  readHead(absolutePath: string): string | undefined;
}

export interface UncompiledSources {
  /** ルート直下のフォルダ名(直下のファイルは "") */
  directory: string;
  count: number;
  example: string;
}

export interface OuterFilesPlan {
  /** 候補(collectGitFiles に渡す) */
  files: string[];
  include: string[];
  exclude: string[];
  /** 種類で外したもの(設定に include があれば undefined) */
  plan?: IncludePlan | undefined;
  /** どのプロジェクトにも入っていない .vb / .cs */
  uncompiled: UncompiledSources[];
  /** 対象でないソリューションのフォルダ(ルート相対・`/` 終わり)。中のファイルは入れない */
  otherApps: string[];
}

const SOURCE = /\.(?:vb|cs)$/i;
/** <directory_structure> と <environment> に反映済みのもの */
const REFLECTED = /\.(?:slnx?|vbproj|csproj|resx)$/i;

/** 対象でないソリューションのあるフォルダ。対象や読み込んだプロジェクトがその中にあるフォルダは除く */
function findOtherApps(gitFiles: readonly string[], targets: readonly string[], projects: readonly string[]): string[] {
  const directories = gitFiles
    .filter((file) => SOLUTION_FILE.test(file) && file.includes("/"))
    .map((file) => file.slice(0, file.lastIndexOf("/") + 1));
  return [...new Set(directories)].filter((dir) => ![...targets, ...projects].some((file) => file.startsWith(dir.toLowerCase())));
}

export function planOuterFiles(input: OuterFilesInput, deps: OuterFilesDeps): OuterFilesPlan {
  const { rootDir } = input;
  const relativeKey = (absolutePath: string): string => path.relative(rootDir, absolutePath).split(path.sep).join("/").toLowerCase();
  const items = new Set(input.projects.flatMap((p) => p.items.flatMap((item) => (item.sourcePath === undefined ? [] : [relativeKey(item.sourcePath)]))));
  const sdkProjects = new Set(input.projects.filter((p) => p.projectStyle === "sdk").map((p) => relativeKey(p.projectPath)));
  // プロジェクトのフォルダの直下の bin / obj(ルート直下のプロジェクトなら `bin/`)
  const outputs = input.projects
    .filter((p) => isWithinDirectory(rootDir, p.projectDir))
    .flatMap((p) => ["bin", "obj"].map((name) => `${relativeKey(path.join(p.projectDir, name))}/`));

  // Compile をワイルドカードで書いた旧スタイルのプロジェクトは、どれが入るかを静的に決められないので、その中のソースは入れる
  const wildcardDirectories = input.projects
    .filter((p) => isWithinDirectory(rootDir, p.projectDir) && p.items.some((item) => item.kind === "Compile" && item.status === "wildcard"))
    .map((p) => (relativeKey(p.projectDir) === "" ? "" : `${relativeKey(p.projectDir)}/`));

  const otherApps = findOtherApps(input.gitFiles, input.targetPaths.map((p) => relativeKey(p)), input.projects.map((p) => relativeKey(p.projectPath)));

  const files: string[] = [];
  const uncompiled = new Map<string, UncompiledSources>();
  for (const file of input.gitFiles) {
    const key = file.toLowerCase();
    if (items.has(key) || outputs.some((dir) => key.startsWith(dir)) || isNugetPackagesPath(file) || /(?:^|\/)\.vs\//.test(key) || otherApps.some((dir) => key.startsWith(dir.toLowerCase()))) {
      continue;
    }
    if (REFLECTED.test(file) && !sdkProjects.has(key)) {
      continue;
    }
    if (SOURCE.test(file) && !wildcardDirectories.some((dir) => key.startsWith(dir))) {
      const directory = file.includes("/") ? (file.split("/")[0] ?? "") : "";
      const entry = uncompiled.get(directory);
      if (entry === undefined) {
        uncompiled.set(directory, { directory, count: 1, example: file });
      } else {
        entry.count += 1;
      }
      continue;
    }
    files.push(file);
  }

  const result = { files, otherApps, uncompiled: [...uncompiled.values()].sort((a, b) => b.count - a.count || a.directory.localeCompare(b.directory)) };
  if (input.include !== undefined) {
    return { ...result, include: [...input.include], exclude: [...input.exclude] };
  }
  const packable = collectGitFiles(rootDir, files, deps, { exclude: input.exclude }).files;
  const absolutePaths = new Map(packable.map((file) => [file.relativePath, file.absolutePath]));
  const plan = planInclude({
    files: packable.map((file) => ({ relativePath: file.relativePath, size: deps.fileSize(file.absolutePath) ?? 0 })),
    readHead: (relativePath) => deps.readHead(absolutePaths.get(relativePath) ?? ""),
  });
  return { ...result, include: plan.include, exclude: [...plan.exclude, ...input.exclude], plan };
}
