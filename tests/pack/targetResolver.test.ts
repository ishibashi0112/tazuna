/**
 * targetResolver の単体テスト。ファイルシステムは fake を注入する。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import * as path from "node:path";
import {
  resolveTarget,
  type TargetResolverDeps,
} from "../../src/pack/targetResolver.ts";

const CWD = path.resolve("/work/app");

/** files: 存在するファイルの絶対パス → true。dirs: ディレクトリと直下ファイル名 */
function fakeDeps(dirs: Record<string, string[]>): TargetResolverDeps {
  const allFiles = new Set(
    Object.entries(dirs).flatMap(([dir, names]) =>
      names.map((name) => path.join(path.resolve(dir), name)),
    ),
  );
  return {
    isDirectory: (p) => Object.keys(dirs).some((d) => path.resolve(d) === p),
    isFile: (p) => allFiles.has(p),
    listFileNames: (p) => {
      const entry = Object.entries(dirs).find(([d]) => path.resolve(d) === p);
      return entry?.[1];
    },
  };
}

suite("targetResolver: ファイル指定", () => {
  const deps = fakeDeps({ "/work/app": ["App.sln", "readme.txt"] });

  test(".sln の明示指定はそのまま採用(autoDetected = false)", () => {
    const result = resolveTarget("App.sln", CWD, deps);
    assert.deepStrictEqual(result, {
      kind: "file",
      path: path.join(CWD, "App.sln"),
      autoDetected: false,
    });
  });

  test("対象外の拡張子はエラー", () => {
    const result = resolveTarget("readme.txt", CWD, deps);
    assert.strictEqual(result.kind, "error");
    assert.ok(result.kind === "error" && result.message.includes("対応していない"));
  });

  test("存在しないパスはエラー", () => {
    const result = resolveTarget("Missing.sln", CWD, deps);
    assert.strictEqual(result.kind, "error");
    assert.ok(result.kind === "error" && result.message.includes("見つかりません"));
  });
});

suite("targetResolver: 自動検出", () => {
  test("引数なし: カレントの .sln が 1 件なら採用", () => {
    const deps = fakeDeps({ "/work/app": ["NBOM040.sln", "NBOM040.suo", "一覧.xlsx"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.deepStrictEqual(result, {
      kind: "file",
      path: path.join(CWD, "NBOM040.sln"),
      autoDetected: true,
    });
  });

  test("大文字拡張子(.SLN)も検出する", () => {
    const deps = fakeDeps({ "/work/app": ["LEGACY.SLN"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "file" && result.path.endsWith("LEGACY.SLN"));
  });

  test(".sln がなければ .vbproj にフォールバック", () => {
    const deps = fakeDeps({ "/work/app": ["App.vbproj", "Module1.vb"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "file" && result.path.endsWith("App.vbproj"));
  });

  test(".sln がなければ .csproj にもフォールバック", () => {
    const deps = fakeDeps({ "/work/app": ["App.csproj", "Program.cs"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "file" && result.path.endsWith("App.csproj"));
  });

  test("ソリューションが無くプロジェクトファイルが複数なら、すべてを対象にする(0.46.0)", () => {
    const deps = fakeDeps({ "/work/app": ["App.vbproj", "Lib.csproj"] });
    assert.deepStrictEqual(resolveTarget(undefined, CWD, deps), {
      kind: "projects",
      directory: CWD,
      paths: [path.join(CWD, "App.vbproj"), path.join(CWD, "Lib.csproj")],
    });
  });

  test(".csproj の明示指定はそのまま採用", () => {
    const deps = fakeDeps({ "/work/app": ["App.csproj"] });
    const result = resolveTarget("App.csproj", CWD, deps);
    assert.ok(result.kind === "file" && !result.autoDetected && result.path.endsWith("App.csproj"));
  });

  test(".sln が複数なら候補一覧付きのエラー(勝手に選ばない)", () => {
    const deps = fakeDeps({ "/work/app": ["A.sln", "B.sln", "C.vbproj"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.strictEqual(result.kind, "error");
    assert.ok(result.kind === "error" && result.message.includes("- A.sln"));
    assert.ok(result.kind === "error" && result.message.includes("- B.sln"));
  });

  test(".sln が複数でも .vbproj へはフォールバックしない", () => {
    const deps = fakeDeps({ "/work/app": ["A.sln", "B.sln", "Only.vbproj"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.strictEqual(result.kind, "error");
  });

  test("どちらもなければエラー", () => {
    const deps = fakeDeps({ "/work/app": ["readme.txt"] });
    const result = resolveTarget(undefined, CWD, deps);
    assert.strictEqual(result.kind, "error");
    assert.ok(result.kind === "error" && result.message.includes("見つかりません"));
  });

  test("同じ名前の .sln と .slnx が並んでいれば .slnx。違う名前なら候補を並べる", () => {
    const both = resolveTarget(undefined, CWD, fakeDeps({ "/work/app": ["App.sln", "App.slnx"] }));
    assert.ok(both.kind === "file" && both.path.endsWith("App.slnx"));
    const other = resolveTarget(undefined, CWD, fakeDeps({ "/work/app": ["App.sln", "Other.slnx"] }));
    assert.ok(other.kind === "error" && other.message.includes("- App.sln") && other.message.includes("- Other.slnx"));
  });

  test("直下に無ければ下のフォルダのソリューションを使う(深さは問わない)。複数なら候補を並べる", () => {
    const deep = (files: string[]): TargetResolverDeps => ({ ...fakeDeps({ "/work/app": ["package.json"] }), findTargetFiles: () => files });
    assert.deepStrictEqual(resolveTarget(undefined, CWD, deep(["apps/server/App.slnx", "apps/server/Api/Api.csproj"])), {
      kind: "file",
      path: path.join(CWD, "apps", "server", "App.slnx"),
      autoDetected: true,
    });
    const many = resolveTarget(undefined, CWD, deep(["tools/x/Tool.sln", "server/App.sln"]));
    assert.ok(many.kind === "error" && many.message.indexOf("- server/App.sln") < many.message.indexOf("- tools/x/Tool.sln"));
  });

  test("ソリューションがどこにも無ければ、下のフォルダのプロジェクトファイルすべて", () => {
    const deps: TargetResolverDeps = {
      ...fakeDeps({ "/work/app": ["package.json"] }),
      findTargetFiles: () => ["server/Api/Api.csproj", "server/backup/old/Api.csproj", "server/Core/Core.csproj"],
    };
    const result = resolveTarget(undefined, CWD, deps);
    // 同じ名前のものは控えのコピーとみなして浅い方だけ
    assert.deepStrictEqual(result.kind === "projects" && result.paths.map((p) => path.relative(CWD, p)), [
      path.join("server", "Api", "Api.csproj"),
      path.join("server", "Core", "Core.csproj"),
    ]);
  });

  test("直下のプロジェクトは、下のフォルダに別のソリューションがあっても優先する", () => {
    const deps: TargetResolverDeps = {
      ...fakeDeps({ "/work/app": ["App.vbproj"] }),
      findTargetFiles: () => ["App.vbproj", "old/Old.sln", "old/Old.vbproj"],
    };
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "file" && result.path.endsWith("App.vbproj"));
  });

  test("ディレクトリ指定: その直下を探索する", () => {
    const deps = fakeDeps({
      "/work/app": ["App.sln"],
      "/work/other": ["Other.sln"],
    });
    const result = resolveTarget(path.resolve("/work/other"), CWD, deps);
    assert.ok(result.kind === "file" && result.path.endsWith("Other.sln"));
    assert.ok(result.kind === "file" && result.autoDetected);
  });

  test("読み取れないディレクトリはエラー", () => {
    const deps: TargetResolverDeps = {
      isDirectory: () => true,
      isFile: () => false,
      listFileNames: () => undefined,
    };
    const result = resolveTarget(undefined, CWD, deps);
    assert.strictEqual(result.kind, "error");
    assert.ok(result.kind === "error" && result.message.includes("読み取れません"));
  });
});

suite("targetResolver: slnmix.config.json の target", () => {
  const dirs = { "/work/app": ["slnmix.config.json", "package.json"], "/work/app/dotnet": ["App.sln"] };
  const withTarget = (target: string | undefined): TargetResolverDeps => ({
    ...fakeDeps(dirs),
    readConfigTarget: (dir) => (dir === CWD ? target : undefined),
  });

  test("引数なし: 設定の target を使う(autoDetected、source: config)", () => {
    const result = resolveTarget(undefined, CWD, withTarget("dotnet/App.sln"));
    assert.deepStrictEqual(result, {
      kind: "file",
      path: path.join(CWD, "dotnet", "App.sln"),
      autoDetected: true,
      source: "config",
    });
  });

  test("target の .sln が .slnx に移っていれば、設定を直さなくても .slnx を使う", () => {
    const deps: TargetResolverDeps = { ...fakeDeps({ ...dirs, "/work/app/dotnet": ["App.slnx"] }), readConfigTarget: () => "dotnet/App.sln" };
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "file" && result.source === "config" && result.path.endsWith("App.slnx"));
  });

  test("ディレクトリ指定でも設定の target を使う", () => {
    const result = resolveTarget(".", CWD, withTarget("dotnet/App.sln"));
    assert.ok(result.kind === "file" && result.source === "config");
  });

  test("target のファイルが無ければエラー", () => {
    const result = resolveTarget(undefined, CWD, withTarget("dotnet/Missing.sln"));
    assert.ok(result.kind === "error" && result.message.includes("target が見つかりません"));
  });

  test("target が .sln / .vbproj / .csproj でなければエラー", () => {
    const deps: TargetResolverDeps = {
      ...fakeDeps({ "/work/app": ["slnmix.config.json", "package.json"] }),
      readConfigTarget: () => "package.json",
    };
    const result = resolveTarget(undefined, CWD, deps);
    assert.ok(result.kind === "error" && result.message.includes(".sln / .slnx / .vbproj / .csproj を指定"));
  });

  test("設定に target が無ければ従来どおり直下を探す", () => {
    const result = resolveTarget(undefined, CWD, withTarget(undefined));
    assert.ok(result.kind === "error" && result.message.includes("見つかりません"));
  });
});

suite("targetResolver: kind: \"generic\"(.sln / .vbproj を使わない構成)", () => {
  const dirs = {
    "/work/app": ["slnmix.config.json", "package.json"],
    "/work/app/dotnet": ["App.sln"],
  };
  const generic = (isGeneric: boolean): TargetResolverDeps => ({
    ...fakeDeps(dirs),
    isGenericConfig: (dir) => dir === CWD && isGeneric,
    // generic のときは target があっても見ない(resolveTarget が先に返す)
    readConfigTarget: (dir) => (dir === CWD ? "dotnet/App.sln" : undefined),
  });

  test("引数なし: generic 構成を返す(rootDir は設定の場所。.sln は探さない)", () => {
    const result = resolveTarget(undefined, CWD, generic(true));
    assert.deepStrictEqual(result, { kind: "generic", rootDir: CWD });
  });

  test("ディレクトリ指定でも generic 構成を返す", () => {
    const result = resolveTarget(".", CWD, generic(true));
    assert.deepStrictEqual(result, { kind: "generic", rootDir: CWD });
  });

  test("generic でなければ従来どおり(設定の target を使う)", () => {
    const result = resolveTarget(undefined, CWD, generic(false));
    assert.ok(result.kind === "file" && result.source === "config");
  });

  test("ファイルを明示したときは設定を見ずにそのファイルを採用する", () => {
    const result = resolveTarget("dotnet/App.sln", CWD, generic(true));
    assert.deepStrictEqual(result, {
      kind: "file",
      path: path.join(CWD, "dotnet", "App.sln"),
      autoDetected: false,
    });
  });

  test("deps に isGenericConfig が無ければ従来どおり", () => {
    const result = resolveTarget(undefined, CWD, fakeDeps({ "/work/app": ["package.json"] }));
    assert.ok(result.kind === "error" && result.message.includes("見つかりません"));
  });

  test(".sln / .vbproj が見つからないエラーには tazuna init の案内が付く", () => {
    const result = resolveTarget(undefined, CWD, fakeDeps({ "/work/app": ["package.json"] }));
    assert.ok(result.kind === "error" && result.message.includes("npx tazuna init"));
  });
});
