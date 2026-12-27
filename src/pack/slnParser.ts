/**
 * .sln / .slnx の最小解析(引き継ぎ仕様書 §18。.slnx は tazuna 0.46.0〜)。
 *
 * Project("{TYPE-GUID}") = "名前", "相対パス", "{GUID}" 行の抽出のみを行い、
 * 対象は .vbproj と .csproj(.csproj は tazuna 0.17.0〜)に限定する。Solution Folder・他言語プロジェクトは
 * スキップして診断に残す。Global セクション等は読まない。.slnx は XML で、<Project Path="..."> だけを読む
 * (<Folder> の中のものも。種類の GUID は無いのが普通)。
 * vscode モジュールに依存しない純粋関数(単体テスト対象)。
 */

import * as path from "node:path";
import { resolveWindowsPath } from "./paths.ts";
import { PROJECT_FILE, projectFilesLabel, projectLanguageOf, type ProjectLanguage } from "./projectLanguage.ts";
import type { ParseDiagnostic, SlnParseResult, SolutionProject } from "./types.ts";
import { parseXml, type XmlElement, type XmlValue } from "./xmlReader.ts";

/** ファイルシステム依存の注入口(テストでは fake を渡す) */
export interface SlnParserDeps {
  fileExists(absolutePath: string): boolean;
  /**
   * ディレクトリ直下のファイル名一覧(取得できなければ undefined)。
   * 省略時は「同フォルダの未参照 .vbproj / .csproj」警告をスキップする。
   */
  listFileNames?(absolutePath: string): string[] | undefined;
}

/** Solution Folder のプロジェクト種別 GUID(大文字で比較) */
const SOLUTION_FOLDER_TYPE_GUID = "2150E333-8FDC-42A3-9474-1A3956D46DE8";

/**
 * Project("{型GUID}") = "名前", "パス", "{GUID}" の行にマッチする。
 * 行頭空白は事前に trim しておくこと。
 */
const PROJECT_LINE =
  /^Project\("\{([^}]+)\}"\)\s*=\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"\{([^}]+)\}"/;

/** 拡張子(.sln / .slnx)に合わせて読む */
export function parseSolution(content: string, solutionPath: string, deps: SlnParserDeps): SlnParseResult {
  return /\.slnx$/i.test(solutionPath) ? parseSlnx(content, solutionPath, deps) : parseSln(content, solutionPath, deps);
}

/** プロジェクト 1 件を結果に足す(対応していない言語は診断に残す) */
function addProject(
  entry: { name: string; relativePath: string; projectGuid: string; projectTypeGuid: string },
  solutionDir: string,
  into: { projects: SolutionProject[]; diagnostics: ParseDiagnostic[] },
  deps: SlnParserDeps,
): void {
  const language = projectLanguageOf(entry.relativePath);
  if (language === undefined) {
    into.diagnostics.push({
      severity: "info",
      message: `.vbproj / .csproj 以外のプロジェクトはスキップしました: "${entry.name}"(${entry.relativePath})`,
    });
    return;
  }
  const absolutePath = resolveWindowsPath(entry.relativePath, solutionDir);
  into.projects.push({ ...entry, absolutePath, language, exists: deps.fileExists(absolutePath) });
}

const isElement = (value: XmlValue | undefined): value is XmlElement =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 同じ名前の子要素の並び(1 つだけなら配列にならない) */
const childrenOf = (element: XmlElement, name: string): XmlElement[] => {
  const value = element[name];
  return (Array.isArray(value) ? value : [value]).filter(isElement);
};

/** .slnx(XML 形式のソリューション)を読む */
export function parseSlnx(content: string, solutionPath: string, deps: SlnParserDeps): SlnParseResult {
  const solutionDir = path.dirname(solutionPath);
  const projects: SolutionProject[] = [];
  const diagnostics: ParseDiagnostic[] = [];
  const read = parseXml(content.replace(/^\uFEFF/, ""));
  const solution = read.ok ? read.document["Solution"] : undefined;
  if (!read.ok) {
    diagnostics.push({ severity: "error", message: `XML として解析できません: ${read.message}(${read.line}行目)` });
  } else if (isElement(solution)) {
    const visit = (element: XmlElement): void => {
      for (const project of childrenOf(element, "Project")) {
        const relativePath = project["@_Path"];
        if (typeof relativePath !== "string" || relativePath === "") {
          continue;
        }
        const displayName = project["@_DisplayName"];
        const fileName = relativePath.split(/[\\/]/).pop() ?? relativePath;
        addProject(
          {
            name: typeof displayName === "string" && displayName !== "" ? displayName : fileName.replace(/\.[^.]+$/, ""),
            relativePath,
            projectGuid: typeof project["@_Id"] === "string" ? project["@_Id"] : "",
            projectTypeGuid: "",
          },
          solutionDir,
          { projects, diagnostics },
          deps,
        );
      }
      for (const folder of childrenOf(element, "Folder")) {
        visit(folder);
      }
    };
    visit(solution);
  }
  if (projects.length === 0) {
    diagnostics.push({ severity: "warning", message: "この .slnx に VB / C# のプロジェクト(.vbproj / .csproj)の定義が見つかりませんでした" });
  }
  appendUnreferencedSiblingWarnings(solutionPath, projects, diagnostics, deps);
  return { solutionPath, solutionDir, projects, diagnostics };
}

export function parseSln(
  content: string,
  solutionPath: string,
  deps: SlnParserDeps,
): SlnParseResult {
  const solutionDir = path.dirname(solutionPath);
  const projects: SolutionProject[] = [];
  const diagnostics: ParseDiagnostic[] = [];

  // BOM 除去(VS が保存する .sln は UTF-8 BOM 付きが多い)
  const text = content.replace(/^\uFEFF/, "");

  if (!text.includes("Microsoft Visual Studio Solution File")) {
    diagnostics.push({
      severity: "warning",
      message:
        "Visual Studio ソリューションのヘッダーが見つかりません(.sln 以外のファイルの可能性があります)",
    });
  }

  for (const rawLine of text.split(/\r?\n/)) {
    const match = PROJECT_LINE.exec(rawLine.trim());
    if (match === null) {
      continue;
    }
    const projectTypeGuid = match[1] ?? "";
    const name = match[2] ?? "";
    const relativePath = match[3] ?? "";
    const projectGuid = match[4] ?? "";

    if (projectTypeGuid.toUpperCase() === SOLUTION_FOLDER_TYPE_GUID) {
      diagnostics.push({
        severity: "info",
        message: `Solution Folder "${name}" は未対応のためスキップしました`,
      });
      continue;
    }
    addProject({ name, relativePath, projectGuid, projectTypeGuid }, solutionDir, { projects, diagnostics }, deps);
  }

  if (projects.length === 0) {
    diagnostics.push({
      severity: "warning",
      message: "この .sln に VB / C# のプロジェクト(.vbproj / .csproj)の定義が見つかりませんでした",
    });
  }

  appendUnreferencedSiblingWarnings(solutionPath, projects, diagnostics, deps);

  return { solutionPath, solutionDir, projects, diagnostics };
}

/**
 * .sln と同じフォルダにあるのに .sln から参照されていない .vbproj / .csproj を警告する。
 * プロジェクトの作り直しや VCS の部分コミットで .sln だけが古い場合、
 * その .vbproj が解析・エクスポート対象から漏れていることに気付けるようにする。
 */
function appendUnreferencedSiblingWarnings(
  solutionPath: string,
  projects: SolutionProject[],
  diagnostics: ParseDiagnostic[],
  deps: SlnParserDeps,
): void {
  const solutionDir = path.dirname(solutionPath);
  const extension = path.extname(solutionPath).toLowerCase();
  const names = deps.listFileNames?.(solutionDir);
  if (names === undefined) {
    return;
  }
  // Windows 前提のため大文字小文字は区別しない
  const referenced = new Set(
    projects.map((project) => project.absolutePath.toLowerCase()),
  );
  const unreferenced = names
    .filter((name) => PROJECT_FILE.test(name))
    .filter(
      (name) =>
        !referenced.has(resolveWindowsPath(name, solutionDir).toLowerCase()),
    )
    .sort((a, b) => a.localeCompare(b));
  for (const name of unreferenced) {
    const label = projectFilesLabel([projectLanguageOf(name) as ProjectLanguage]);
    diagnostics.push({
      severity: "warning",
      message:
        `同じフォルダに ${extension} から参照されていない ${label} があります: ${name}` +
        `(${extension} が古いか別プロジェクトの可能性があります。こちらを対象にする場合は ${label} を直接指定してください)`,
    });
  }
}
