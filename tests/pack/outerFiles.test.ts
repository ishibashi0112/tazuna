/** solution 構成で足す、プロジェクトファイルに書かれていないファイル (0.46.0) */
import * as assert from "node:assert";
import * as path from "node:path";
import { suite, test } from "vitest";
import { isNugetPackagesPath, planOuterFiles, type OuterFilesInput } from "../../src/pack/outerFiles.ts";
import type { VbprojParseResult } from "../../src/pack/types.ts";
import { parseVbproj } from "../../src/pack/vbprojParser.ts";

const ROOT = path.resolve("/repo");
const at = (relative: string): string => path.join(ROOT, ...relative.split("/"));

function project(relativePath: string, xml: string, disk: readonly string[] = []): VbprojParseResult {
  const files = disk.map(at);
  return parseVbproj(xml, at(relativePath), {
    fileExists: () => true,
    listFilesRecursive: (dir) => files.filter((p) => p.startsWith(path.normalize(dir) + path.sep)),
  });
}

const LEGACY = (items: string): string =>
  `<Project ToolsVersion="12.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><ItemGroup>${items}</ItemGroup></Project>`;

function plan(input: Partial<OuterFilesInput> & Pick<OuterFilesInput, "gitFiles" | "projects">) {
  return planOuterFiles(
    { rootDir: ROOT, targetPaths: [at("App.sln")], exclude: [], ...input },
    { fileSize: () => 100, ignoreReasonFor: undefined, readHead: () => "" },
  );
}

suite("outerFiles", () => {
  test("NuGet の packages フォルダは、名前の後ろの版で見分ける(JavaScript のモノレポの packages/ は違う)", () => {
    assert.ok(isNugetPackagesPath("packages/Newtonsoft.Json.13.0.3/lib/net45/x.xml"));
    assert.ok(isNugetPackagesPath("dotnet/packages/Dapper.2.1.66/readme.md"));
    assert.ok(!isNugetPackagesPath("packages/web/src/App.tsx"));
    assert.ok(!isNugetPackagesPath("packages/ui-2/src/App.tsx"));
  });

  test("プロジェクトの項目・bin / obj・.vs・ソリューション・旧スタイルのプロジェクト・.resx は候補に入れない", () => {
    const app = project("App/App.vbproj", LEGACY('<Compile Include="Form1.vb" /><EmbeddedResource Include="Form1.resx" />'));
    const result = plan({
      projects: [app],
      gitFiles: [
        "App.sln",
        "App/App.vbproj",
        "App/Form1.vb",
        "App/Form1.resx",
        "App/bin/Debug/App.exe.config",
        "App/obj/x.json",
        "App/App.config",
        "App/sql/orders.sql",
        ".vs/App/v16/state.json",
        "packages/Dapper.2.1.66/readme.md",
        "README.md",
      ],
    });
    assert.deepStrictEqual(result.files, ["App/App.config", "App/sql/orders.sql", "README.md"]);
    assert.deepStrictEqual(result.uncompiled, []);
    assert.deepStrictEqual(result.otherApps, []);
  });

  test("SDK スタイルのプロジェクトファイルは入れる(AI が参照を足すため)", () => {
    const api = project("Api/Api.csproj", '<Project Sdk="Microsoft.NET.Sdk" />', ["Api/Program.cs"]);
    const result = plan({ projects: [api], gitFiles: ["Api/Api.csproj", "Api/Program.cs", "Other/Other.csproj", "Directory.Build.props"] });
    assert.deepStrictEqual(result.files, ["Api/Api.csproj", "Directory.Build.props"]);
  });

  test("どのプロジェクトにも入っていない .vb / .cs は入れず、フォルダごとに数える", () => {
    const app = project("App/App.vbproj", LEGACY('<Compile Include="Form1.vb" />'));
    const result = plan({ projects: [app], gitFiles: ["App/Form1.vb", "App/Form1_old.vb", "backup/a.vb", "backup/b.vb", "tool.cs"] });
    assert.deepStrictEqual(result.files, []);
    assert.deepStrictEqual(result.uncompiled, [
      { directory: "backup", count: 2, example: "backup/a.vb" },
      { directory: "", count: 1, example: "tool.cs" },
      { directory: "App", count: 1, example: "App/Form1_old.vb" },
    ]);
  });

  test("Compile をワイルドカードで書いた旧スタイルのプロジェクトの中のソースは入れる(どれが入るか決められないため)", () => {
    const app = project("App/App.vbproj", LEGACY('<Compile Include="**\\*.vb" />'));
    const result = plan({ projects: [app], gitFiles: ["App/Form1.vb", "old/x.vb"] });
    assert.deepStrictEqual(result.files, ["App/Form1.vb"]);
    assert.deepStrictEqual(result.uncompiled.map((u) => u.directory), ["old"]);
  });

  test("対象でないソリューションのフォルダは入れない(対象や参照先がその中にあれば入れる)", () => {
    const app = project("a/App/App.vbproj", LEGACY('<Compile Include="Form1.vb" />'));
    const shared = project("shared/Lib/Lib.vbproj", LEGACY('<Compile Include="Lib.vb" />'));
    const result = plan({
      targetPaths: [at("a/A.sln")],
      projects: [app, shared],
      gitFiles: ["a/A.sln", "a/readme.md", "b/B.sln", "b/web/index.ts", "b/App/x.vb", "shared/Shared.sln", "shared/notes.md", "README.md"],
    });
    assert.deepStrictEqual(result.otherApps, ["b/"]);
    assert.deepStrictEqual(result.files, ["a/readme.md", "shared/notes.md", "README.md"]);
    assert.deepStrictEqual(result.uncompiled, []);
  });

  test("種類を見て include / exclude を決める。設定に include があればそちらを使い、exclude はどちらでも足す", () => {
    const input = { projects: [], gitFiles: ["web/src/App.tsx", "web/vendor/lib.tsx", "data/orders.csv", "keys/dev.pem"], exclude: ["docs/old/**"] };
    const auto = plan(input);
    assert.ok(auto.include.includes("**/*.tsx"));
    assert.ok(!auto.include.some((pattern) => pattern.includes("csv") || pattern.includes("pem")));
    assert.ok(auto.exclude.includes("web/vendor/**") && auto.exclude.includes("docs/old/**"));
    assert.ok(auto.plan !== undefined && auto.plan.omitted.length === 2);
    const configured = plan({ ...input, include: ["web/**"] });
    assert.deepStrictEqual([configured.include, configured.exclude, configured.plan], [["web/**"], ["docs/old/**"], undefined]);
  });
});
