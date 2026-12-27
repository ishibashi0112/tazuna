/** サーバー(VB.NET / C#)とフロントを 1 つのパックに詰める (0.46.0) */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packCommand } from "../src/commands/pack.ts";

const BASIC = resolve(import.meta.dirname, "fixtures", "pack", "basic");

function run(argv: string[], cwd: string): { code: number; stdout: string; stderr: string } {
  let stdout = "";
  let stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const before = process.cwd();
  try {
    process.chdir(cwd);
    return { code: packCommand([...argv, "--stdout", "--no-clip"]), stdout, stderr };
  } finally {
    process.chdir(before);
    vi.restoreAllMocks();
  }
}

/** macOS の /var は /private/var へのリンクなので、解いた側のパスで返す */
function repo(files: Record<string, string>, git = true): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "tazuna-mono-")));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  if (git) {
    execFileSync("git", ["init", "-q"], { cwd: dir });
  }
  return dir;
}

const paths = (pack: string): string[] => [...pack.matchAll(/^<file path="([^"]+)"/gm)].map((m) => m[1] ?? "").sort();

const WEB = {
  "web/package.json": '{ "name": "web" }\n',
  "web/pnpm-lock.yaml": "lockfileVersion: 9\n",
  "web/src/App.tsx": "export const App = () => null;\n",
  "web/src/App.test.tsx": 'test("App", () => {});\n',
  "web/node_modules/react/index.js": "x\n",
  "README.md": "# 受注\n",
};

const SERVER = {
  "server/Api/Api.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><ProjectReference Include="..\\Core\\Core.csproj" /></ItemGroup></Project>\n',
  "server/Api/Program.cs": "var app = 1;\n",
  "server/Api/appsettings.json": '{ "ConnectionStrings": { "Default": "Server=db;User Id=app;Password=hunter22;" } }\n',
  "server/Core/Core.csproj": '<Project Sdk="Microsoft.NET.Sdk" />\n',
  "server/Core/Order.cs": "public class Order { }\n",
  "server/Directory.Build.props": "<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>\n",
};

const EXPECTED = [
  "README.md",
  "server/Api/Api.csproj",
  "server/Api/Program.cs",
  "server/Api/appsettings.json",
  "server/Core/Core.csproj",
  "server/Core/Order.cs",
  "server/Directory.Build.props",
  "web/package.json",
  "web/src/App.test.tsx",
  "web/src/App.tsx",
];

describe("tazuna pack: サーバーとフロントのモノレポ (0.46.0)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("設定が無くても、.slnx・プロジェクトファイルだけ・深いフォルダのどれでも同じ中身を 1 つに詰める", () => {
    const solution = '<Solution><Project Path="Api/Api.csproj" /></Solution>\n';
    for (const extra of [{ "server/App.slnx": solution }, {}]) {
      const result = run([], repo({ ...WEB, ...SERVER, ...extra }));
      expect(result.code).toBe(0);
      expect(paths(result.stdout)).toEqual(EXPECTED);
      // C# の版と .NET のターゲットは共通の設定から
      expect(result.stdout).toContain("ターゲット フレームワーク: net10.0");
      expect(result.stdout).toContain("./(プロジェクトファイルに書かれていないファイル)");
      expect(result.stdout).not.toContain("hunter22");
      // フロントのテストがあるので、手順文に自動テストの節が入る
      expect(result.stderr).toMatch(/自動テスト: あり/);
      expect(result.stderr).toMatch(/プロジェクトファイル以外のファイル: 8 件 .*server\/ 4 件・web\/ 3 件・直下 1 件/);
    }
  });

  it("旧スタイルの VB.NET の .sln でも、.sln の外のフロント・設定・SQL が入る。論理構成と UI の要約はそのまま", () => {
    const dir = repo({
      ...WEB,
      "dotnet/App.sln":
        'Microsoft Visual Studio Solution File, Format Version 12.00\nProject("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "Basic", "basic\\Basic.vbproj", "{A1111111-1111-1111-1111-111111111111}"\nEndProject\n',
      "dotnet/sql/orders.sql": "SELECT 1\n",
      "dotnet/basic/Old.vb": "' ビルドされない\n",
    });
    cpSync(BASIC, join(dir, "dotnet", "basic"), { recursive: true });
    const result = run([], dir);
    expect(result.code).toBe(0);
    const packed = paths(result.stdout);
    expect(packed).toEqual(expect.arrayContaining(["dotnet/basic/Module1.vb", "dotnet/sql/orders.sql", "web/src/App.tsx", "README.md"]));
    expect(packed).not.toContain("dotnet/basic/Old.vb");
    expect(packed).not.toContain("dotnet/basic/Basic.vbproj");
    expect(result.stderr).toMatch(/どのプロジェクトにも入っていない \.vb \/ \.cs \d+ 件/);
    expect(result.stdout).toContain("の論理構成(.sln / .vbproj)と git が管理しているファイルに基づき");
  });

  it("プロジェクトファイルを直接指定したときと --legacy-paths は、そのプロジェクトと参照先だけ", () => {
    const dir = repo({ ...WEB, ...SERVER });
    const only = run(["server/Api/Api.csproj"], dir);
    expect(paths(only.stdout)).toEqual(["server/Api/Program.cs", "server/Core/Order.cs"]);
    expect(only.stderr).toContain("参照をたどって足したプロジェクト: Core");
    expect(paths(run(["--legacy-paths"], dir).stdout).some((p) => p.startsWith("web"))).toBe(false);
  });

  it("設定の exclude / include で絞れる。extraRoots を書いた設定は今までどおり", () => {
    const dir = repo({ ...WEB, ...SERVER, "tazuna.config.json": JSON.stringify({ exclude: ["web/**"] }) });
    expect(paths(run([], dir).stdout).some((p) => p.startsWith("web/"))).toBe(false);
    writeFileSync(join(dir, "tazuna.config.json"), JSON.stringify({ include: ["web/src/**"] }));
    expect(paths(run([], dir).stdout)).toEqual(["server/Api/Program.cs", "server/Core/Order.cs", "web/src/App.test.tsx", "web/src/App.tsx"]);
    writeFileSync(join(dir, "tazuna.config.json"), JSON.stringify({ extraRoots: [{ path: "web/src", kind: "web" }] }));
    const roots = run([], dir);
    expect(paths(roots.stdout)).toEqual(["server/Api/Program.cs", "server/Core/Order.cs", "web/src/App.test.tsx", "web/src/App.tsx"]);
    expect(roots.stdout).toContain("[web] web/src/");
  });

  it("git のリポジトリでなければ、プロジェクトの中だけを詰めて、外のファイルが入っていないことを知らせる", () => {
    const result = run([], repo({ ...WEB, ...SERVER }, false));
    expect(result.code).toBe(0);
    expect(paths(result.stdout)).toEqual(["server/Api/Program.cs", "server/Core/Order.cs"]);
    expect(result.stderr).toContain("プロジェクトファイルに書かれていないファイル(フロントエンドなど)は入れていません");
  });
});
