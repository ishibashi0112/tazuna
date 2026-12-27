/** projectLoader / .slnx / 共通の設定ファイル (0.46.0) */
import * as assert from "node:assert";
import * as path from "node:path";
import { suite, test } from "vitest";
import { loadProjects, type ProjectLoaderDeps } from "../../src/pack/projectLoader.ts";
import { renderEnvironmentBlock } from "../../src/pack/services/environmentSummary.ts";
import { parseSolution } from "../../src/pack/slnParser.ts";

const ROOT = path.resolve("/repo");

function fakeDeps(files: Record<string, string>): ProjectLoaderDeps {
  const all = new Map(Object.entries(files).map(([name, content]) => [path.join(ROOT, ...name.split("/")), content]));
  return {
    fileExists: (p) => all.has(path.normalize(p)),
    readTextFile: (p) => all.get(path.normalize(p)),
    listFileNames: (dir) => [...all.keys()].filter((p) => path.dirname(p) === path.normalize(dir)).map((p) => path.basename(p)),
    listFilesRecursive: (dir) => [...all.keys()].filter((p) => p.startsWith(path.normalize(dir) + path.sep)),
  };
}

const sdk = (body = ""): string => `<Project Sdk="Microsoft.NET.Sdk">${body}</Project>`;
const reference = (include: string): string => `<ItemGroup><ProjectReference Include="${include}" /></ItemGroup>`;
const at = (relative: string): string => path.join(ROOT, ...relative.split("/"));
const labels = (result: ReturnType<typeof loadProjects>): string[] => result.projects.map((p) => p.label);
const environmentOf = (result: ReturnType<typeof loadProjects>, label: string) =>
  result.projects.find((p) => p.label === label)?.parseResult.environment;

suite("slnParser: .slnx", () => {
  test("Project を読む(Folder の中も。VB.NET / C# 以外は info でスキップ)", () => {
    const deps = fakeDeps({ "server/src/Api/Api.csproj": sdk(), "server/Old/Old.vbproj": sdk() });
    const content = `<Solution>
      <Configurations><Platform Name="x64" /></Configurations>
      <Folder Name="/src/"><Project Path="src/Api/Api.csproj" /></Folder>
      <Project Path="Old\\Old.vbproj" />
      <Project Path="db/Db.sqlproj" />
      <Project Path="Gone/Gone.csproj" />
    </Solution>`;
    const result = parseSolution(content, at("server/App.slnx"), deps);
    assert.deepStrictEqual(
      result.projects.map((p) => [p.name, p.absolutePath, p.exists]),
      [
        ["Old", at("server/Old/Old.vbproj"), true],
        ["Gone", at("server/Gone/Gone.csproj"), false],
        ["Api", at("server/src/Api/Api.csproj"), true],
      ],
    );
    assert.ok(result.diagnostics.some((d) => d.message.includes("Db")));
  });

  test("壊れた .slnx でも落ちず、診断に残す", () => {
    const result = parseSolution("<Solution><Project", at("App.slnx"), fakeDeps({}));
    assert.deepStrictEqual(result.projects, []);
    assert.ok(result.diagnostics.length > 0);
  });
});

suite("projectLoader", () => {
  test("ソリューションに書かれていない参照先も、たどって足す(循環・重複は 1 回だけ)", () => {
    const deps = fakeDeps({
      "server/App.slnx": '<Solution><Project Path="Api/Api.csproj" /></Solution>',
      "server/Api/Api.csproj": sdk(reference("..\\Core\\Core.csproj") + reference("..\\Gone\\Gone.csproj")),
      "server/Core/Core.csproj": sdk(reference("../Shared/Shared.csproj")),
      "server/Shared/Shared.csproj": sdk(reference("../Api/Api.csproj")),
    });
    const result = loadProjects([at("server/App.slnx")], ROOT, deps);
    assert.deepStrictEqual(labels(result), ["Api", "Core", "Shared"]);
    assert.deepStrictEqual(result.followed, ["Core", "Shared"]);
  });

  test("プロジェクトファイルを複数渡せる。参照し合っていても 1 回ずつ", () => {
    const deps = fakeDeps({ "a/A.csproj": sdk(reference("../b/B.csproj")), "b/B.csproj": sdk() });
    const result = loadProjects([at("a/A.csproj"), at("b/B.csproj")], ROOT, deps);
    assert.deepStrictEqual(labels(result), ["A", "B"]);
    assert.deepStrictEqual(result.followed, []);
  });

  test("Directory.Build.props の値を使い、プロジェクトに書かれた値を優先する", () => {
    const deps = fakeDeps({
      "server/Directory.Build.props":
        '<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup><ItemGroup><Using Include="Core.Models" /></ItemGroup></Project>',
      "server/Api/Api.csproj": sdk(),
      "server/Old/Old.csproj": sdk("<PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>"),
    });
    const result = loadProjects([at("server/Api/Api.csproj"), at("server/Old/Old.csproj")], ROOT, deps);
    const api = environmentOf(result, "Api");
    assert.deepStrictEqual(api?.targetFrameworks, ["net10.0"]);
    assert.deepStrictEqual(api?.nullable, ["enable"]);
    assert.ok(api?.imports.some((name) => name.includes("Core.Models")));
    assert.deepStrictEqual(api?.sharedProps, ["server/Directory.Build.props"]);
    assert.deepStrictEqual(environmentOf(result, "Old")?.targetFrameworks, ["net8.0"]);
    const block = renderEnvironmentBlock(
      result.projects.map((p) => ({ label: p.label, projectPath: p.label, style: p.parseResult.projectStyle, language: p.parseResult.language, environment: p.parseResult.environment })),
    );
    assert.ok(block?.includes("共通の設定: server/Directory.Build.props の値を含む"));
  });

  test("上に向かって最初の 1 つだけを読む。そのファイルが上のものを取り込んでいれば続けて読む。ルートより上は読まない", () => {
    const props = (body: string): string => `<Project>${body}</Project>`;
    const framework = (value: string): string => `<PropertyGroup><TargetFramework>${value}</TargetFramework></PropertyGroup>`;
    const parentImport = "<Import Project=\"$([MSBuild]::GetPathOfFileAbove('Directory.Build.props', '$(MSBuildThisFileDirectory)../'))\" />";
    const base = {
      "src/Api/Api.csproj": sdk(),
      "Directory.Build.props": props(framework("net10.0")),
    };
    const nullable = "<PropertyGroup><Nullable>enable</Nullable></PropertyGroup>";
    const stopped = loadProjects([at("src/Api/Api.csproj")], ROOT, fakeDeps({ ...base, "src/Directory.Build.props": props(nullable) }));
    assert.deepStrictEqual(environmentOf(stopped, "Api")?.targetFrameworks, []);
    const chained = loadProjects([at("src/Api/Api.csproj")], ROOT, fakeDeps({ ...base, "src/Directory.Build.props": props(parentImport + nullable) }));
    assert.deepStrictEqual(environmentOf(chained, "Api")?.targetFrameworks, ["net10.0"]);
    assert.deepStrictEqual(environmentOf(chained, "Api")?.nullable, ["enable"]);
    const above = loadProjects([at("src/Api/Api.csproj")], at("src"), fakeDeps(base));
    assert.deepStrictEqual(environmentOf(above, "Api")?.targetFrameworks, []);
  });

  test("Directory.Packages.props の版を NuGet の参照に付ける", () => {
    const deps = fakeDeps({
      "Directory.Packages.props": '<Project><ItemGroup><PackageVersion Include="Dapper" Version="2.1.66" /></ItemGroup></Project>',
      "Api/Api.csproj": sdk('<ItemGroup><PackageReference Include="Dapper" /></ItemGroup>'),
    });
    const result = loadProjects([at("Api/Api.csproj")], ROOT, deps);
    assert.deepStrictEqual(environmentOf(result, "Api")?.references, ["Dapper 2.1.66(NuGet)"]);
  });

  test("ソリューションにあるのに無いプロジェクトは、警告して続ける", () => {
    const deps = fakeDeps({
      "App.slnx": '<Solution><Project Path="Gone/Gone.csproj" /><Project Path="Api/Api.csproj" /></Solution>',
      "Api/Api.csproj": sdk(),
    });
    const result = loadProjects([at("App.slnx")], ROOT, deps);
    assert.deepStrictEqual(labels(result), ["Api"]);
    assert.ok(result.diagnostics.some((d) => d.label === "Gone" && d.diagnostics[0]?.severity === "warning"));
  });
});
