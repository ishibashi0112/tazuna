/**
 * 対象(ソリューションかプロジェクトファイル。複数可)から、パックに入れるプロジェクトを読む(v0.46.0)。
 *
 * - .sln / .slnx は書かれたプロジェクトを、プロジェクトファイルはそれ自身を読む
 * - ProjectReference をたどり、書かれていない参照先も足す(一緒にビルドされるコードを AI に見せる)
 * - Directory.Build.props(.NET のターゲットや Nullable などの共通の設定)と Directory.Packages.props(NuGet の版の
 *   一元管理)の値をビルド環境に足す。MSBuild と同じく、プロジェクトのフォルダから上に向かって最初に見つかったものだけ。
 *   そのファイルが上の同じ名前のファイルを <Import> していれば、それも読む。プロジェクトに書かれた値が優先
 *
 * MSBuild の評価はしない(読んだ値をそのまま使う)。ファイルシステムは deps 注入。
 */

import * as path from "node:path";
import { SOLUTION_FILE, projectLanguageOf } from "./projectLanguage.ts";
import { isWithinDirectory } from "./rootResolver.ts";
import { parseSolution, type SlnParserDeps } from "./slnParser.ts";
import type { ParseDiagnostic, ProjectEnvironment, VbprojParseResult } from "./types.ts";
import { parseSharedProps, parseVbproj, type VbprojParserDeps } from "./vbprojParser.ts";

export interface ProjectLoaderDeps extends SlnParserDeps, VbprojParserDeps {
  readTextFile(absolutePath: string): string | undefined;
}

export interface LoadedProject {
  /** 表示名(ソリューションの上の名前。プロジェクトファイルから読んだものはファイル名) */
  label: string;
  parseResult: VbprojParseResult;
}

export interface LoadedProjects {
  projects: LoadedProject[];
  /** ProjectReference をたどって足したプロジェクトの表示名 */
  followed: string[];
  diagnostics: Array<{ label: string; diagnostics: ParseDiagnostic[] }>;
}

const SHARED_PROPS = ["Directory.Build.props", "Directory.Packages.props"] as const;

/** プロジェクトに値があればそちらを使う項目(無いときだけ共通の設定の値を使う) */
const OVERRIDABLE = [
  "targetFrameworks",
  "langVersions",
  "optionStrict",
  "optionExplicit",
  "optionInfer",
  "optionCompare",
  "nullable",
  "implicitUsings",
  "rootNamespaces",
] as const satisfies readonly (keyof ProjectEnvironment)[];

const pathKey = (absolutePath: string): string => path.normalize(absolutePath).toLowerCase();

const labelOf = (projectPath: string): string => path.basename(projectPath).replace(/\.(vbproj|csproj)$/i, "");

/** @param rootDir 共通の設定ファイルを探す上限(ルート。これより上は読まない) */
export function loadProjects(targetPaths: readonly string[], rootDir: string, deps: ProjectLoaderDeps): LoadedProjects {
  const result: LoadedProjects = { projects: [], followed: [], diagnostics: [] };
  const seen = new Set<string>();

  const load = (projectPath: string, label: string): VbprojParseResult | undefined => {
    if (seen.has(pathKey(projectPath))) {
      return undefined;
    }
    seen.add(pathKey(projectPath));
    const xml = deps.readTextFile(projectPath);
    if (xml === undefined) {
      result.diagnostics.push({ label, diagnostics: [{ severity: "error", message: `プロジェクトを読み込めません(スキップ): ${projectPath}` }] });
      return undefined;
    }
    const parseResult = parseVbproj(xml, projectPath, deps);
    addSharedProps(parseResult, rootDir, deps);
    result.diagnostics.push({ label, diagnostics: parseResult.diagnostics });
    result.projects.push({ label, parseResult });
    return parseResult;
  };

  for (const targetPath of targetPaths) {
    if (!SOLUTION_FILE.test(targetPath)) {
      load(targetPath, labelOf(targetPath));
      continue;
    }
    const content = deps.readTextFile(targetPath);
    if (content === undefined) {
      throw new Error(`ファイルを読み込めません: ${targetPath}`);
    }
    const solution = parseSolution(content, targetPath, deps);
    result.diagnostics.push({ label: path.basename(targetPath), diagnostics: solution.diagnostics });
    for (const project of solution.projects) {
      if (project.exists) {
        load(project.absolutePath, project.name);
      } else {
        result.diagnostics.push({
          label: project.name,
          diagnostics: [{ severity: "warning", message: `プロジェクトが見つかりません(スキップ): ${project.absolutePath}` }],
        });
      }
    }
  }

  // 参照先は後ろに足すだけなので、足したものの参照先もこのループでたどる
  for (let i = 0; i < result.projects.length; i += 1) {
    for (const reference of result.projects[i]?.parseResult.projectReferences ?? []) {
      if (deps.fileExists(reference) && load(reference, labelOf(reference)) !== undefined) {
        result.followed.push(labelOf(reference));
      }
    }
  }
  return result;
}

/** 共通の設定ファイルの値を、プロジェクトのビルド環境に足す */
function addSharedProps(parseResult: VbprojParseResult, rootDir: string, deps: ProjectLoaderDeps): void {
  const environment = parseResult.environment;
  if (environment === undefined || !isWithinDirectory(rootDir, parseResult.projectDir)) {
    return;
  }
  const used: string[] = [];
  for (const fileName of SHARED_PROPS) {
    for (let dir = parseResult.projectDir; ; dir = path.dirname(dir)) {
      const filePath = path.join(dir, fileName);
      const content = deps.fileExists(filePath) ? deps.readTextFile(filePath) : undefined;
      const props = content === undefined ? undefined : parseSharedProps(content, fileName, projectLanguageOf(parseResult.projectPath) ?? "vb");
      if (props !== undefined) {
        if (mergeSharedProps(environment, props)) {
          used.push(path.relative(rootDir, filePath).split(path.sep).join("/"));
        }
        if (!props.importsParent) {
          break;
        }
      }
      if (pathKey(dir) === pathKey(rootDir)) {
        break;
      }
    }
  }
  if (used.length > 0) {
    environment.sharedProps = used;
  }
}

/** 値を 1 つでも足したら true */
function mergeSharedProps(
  environment: ProjectEnvironment,
  props: { environment: ProjectEnvironment; packageVersions: ReadonlyMap<string, string> },
): boolean {
  let changed = false;
  for (const key of OVERRIDABLE) {
    if (environment[key].length === 0 && props.environment[key].length > 0) {
      environment[key] = props.environment[key];
      changed = true;
    }
  }
  for (const key of ["imports", "references"] as const) {
    for (const value of props.environment[key]) {
      if (!environment[key].includes(value)) {
        environment[key].push(value);
        changed = true;
      }
    }
  }
  environment.references = environment.references.map((reference) => {
    const name = /^(\S+)\(NuGet\)$/.exec(reference)?.[1];
    const version = name === undefined ? undefined : props.packageVersions.get(name.toLowerCase());
    if (version === undefined) {
      return reference;
    }
    changed = true;
    return `${name} ${version}(NuGet)`;
  });
  return changed;
}
