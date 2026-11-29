import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import { runVerify, type VerifyOptions } from "../src/commands/verify.ts";
import { verifiedTrailerFor } from "../src/commands/verify-record.ts";
import { describeWatchGuide, describeWatchKeys, describeWatchResult, watchCommand } from "../src/commands/watch.ts";
import { interpretWatchInput } from "../src/core/watch-keys.ts";
import { invalidCommandReason, parseVerifyConfig, selectSteps, type VerifyStep } from "../src/core/verify-config.ts";
import { decodeForDisplay, isDefinitionFile, renderUnifiedDiff } from "../src/core/verify-gate.ts";
import { findReviewFlags, isTestPath, parseReviewRules, type ReviewInput, type ReviewRules } from "../src/core/verify-flags.ts";
import {
  approvedTrailer,
  buildReportMarkdown,
  buildStepFailureText,
  buildSuccessText,
  filesFingerprint,
  matchVerifyRecord,
  stepToken,
  verifiedTrailer,
  type StepRecord,
  type VerifyRecord,
} from "../src/core/verify-report.ts";
import { describeCounts, parseTestResults } from "../src/core/verify-results.ts";
import { latestVerifyRecord, readApprovals, reportsDir as reportsDirOf } from "../src/infra/verify.ts";
import { LineSplitter, resolveStepCommand, runProcess, type CommandResolveDeps } from "../src/infra/verify-process.ts";

const doc = (...lines: string[]): string => lines.join("\n");

describe("parseVerifyConfig (PC ごとの設定の verify)", () => {
  it("手順を読み、既定 (key・cwd・時間の上限) を補う。key が重なれば番号を足す", () => {
    const r = parseVerifyConfig({
      steps: [
        { name: "ビルド", builtin: "msbuild", configuration: "Debug" },
        { name: "単体テスト", command: "npm", args: ["test"], results: "test-results/junit.xml" },
        { name: "E2E", key: "test", command: "C:\\tools\\e2e.exe", env: { E2E_TELEMETRY_DISABLED: "1" }, timeoutSec: 600 },
        { name: "lint", key: "test", command: "/usr/bin/eslint", cwd: "web" },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok || r.config === null) return;
    const [build, unit, e2e, lint] = r.config.steps;
    expect(build).toEqual({ kind: "msbuild", name: "ビルド", key: "build", timeoutSec: 1800, configuration: "Debug", msbuild: null });
    expect(unit).toMatchObject({ kind: "command", key: "step2", cwd: ".", args: ["test"], results: "test-results/junit.xml", env: {} });
    expect(e2e).toMatchObject({ key: "test", timeoutSec: 600, env: { E2E_TELEMETRY_DISABLED: "1" } });
    expect(lint).toMatchObject({ key: "test2", cwd: "web" });
  });

  it("書いていなければ null。形の違うものは理由つきで止める", () => {
    expect(parseVerifyConfig(undefined)).toEqual({ ok: true, config: null });
    const bad = (raw: unknown): string => {
      const r = parseVerifyConfig(raw);
      return r.ok ? "" : r.message;
    };
    expect(bad({ steps: [{ name: "x", builtin: "msbuild", command: "npm" }] })).toContain("どちらか一方");
    expect(bad({ steps: [{ name: "x", command: "./run.bat" }] })).toContain("相対パス");
    expect(bad({ steps: [{ name: "x", command: "tools\\check.exe" }] })).toContain("相対パス");
    expect(bad({ steps: [{ name: "x", command: "\\\\server\\share\\x.exe" }] })).toContain("UNC");
    expect(bad({ steps: [{ name: "x", command: "C:\\work\\check.ps1" }] })).toContain("スクリプト");
    expect(bad({ steps: [{ name: "x", command: "npm", shell: true }] })).toContain('知らない項目 "shell"');
    expect(bad({ steps: [{ name: "x", command: "npm", env: { "A-B": "1" } }] })).toContain("env の名前");
    expect(bad({ steps: [{ name: "x", command: "npm", results: "../out.xml" }] })).toContain("..");
    expect(bad({ steps: [{ name: "x", command: "npm", cwd: ".git" }] })).toContain("cwd");
    expect(bad({ steps: [{ name: "x", builtin: "msbuild", args: ["/t:Rebuild"] }] })).toContain("args");
    expect(bad({ steps: [{ name: "x", command: "npm", key: "Test" }] })).toContain("key");
    expect(bad({ projects: [{ root: "work/app", steps: [{ name: "x", command: "npm" }] }] })).toContain("絶対パス");
    expect(bad({ steps: [] })).toContain("1 つ以上");
    expect(bad({})).toContain("steps か projects");
    expect(bad({ steps: [{ name: "a\u001B[31m", command: "npm" }] })).toContain("制御文字");
  });

  it("projects の root がこのリポジトリと同じなら、その手順を使う (Windows は大文字小文字と区切りを区別しない)", () => {
    const r = parseVerifyConfig({
      steps: [{ name: "既定", command: "npm" }],
      projects: [{ root: "C:\\Work\\Order\\", steps: [{ name: "受注", command: "npm", args: ["run", "order"] }] }],
    });
    if (!r.ok || r.config === null) throw new Error("parse");
    expect(selectSteps(r.config, ["c:/work/order"], "win32").steps[0]?.name).toBe("受注");
    expect(selectSteps(r.config, ["c:/work/order"], "linux").steps[0]?.name).toBe("既定");
    expect(selectSteps(r.config, ["C:\\Work\\Other"], "win32")).toEqual({ steps: r.config.steps, project: null });
  });

  it("command はコマンド名か絶対パスだけ", () => {
    expect(invalidCommandReason("npm")).toBeNull();
    expect(invalidCommandReason("C:/Program Files/nodejs/node.exe")).toBeNull();
    expect(invalidCommandReason("/opt/tools/run.sh")).toBeNull();
    expect(invalidCommandReason(" npm")).toContain("空白");
    expect(invalidCommandReason("//server/x")).toContain("UNC");
  });
});

describe("parseTestResults (結果のファイルの件数)", () => {
  it("JUnit XML: testcase ごとに失敗・エラー・飛ばしたものを数え、失敗の名前を拾う (入れ子の testsuite も)", () => {
    const xml = doc(
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<testsuites name="vitest" tests="5" failures="1">',
      '  <testsuite name="a.test.ts">',
      '    <testcase classname="a.test.ts" name="足し算"/>',
      '    <testcase classname="a.test.ts" name="引き算"><failure message="expected 1">x</failure></testcase>',
      '    <testsuite name="inner">',
      '      <testcase classname="inner" name="掛け算"><skipped/></testcase>',
      '      <testcase classname="inner" name="割り算"><error message="boom"/></testcase>',
      "    </testsuite>",
      '    <testcase name="余り"><system-out>ok</system-out></testcase>',
      "  </testsuite>",
      "</testsuites>",
    );
    const r = parseTestResults(xml);
    expect(r).toEqual({
      ok: true,
      counts: {
        format: "junit",
        total: 5,
        passed: 2,
        failed: 2,
        skipped: 1,
        flaky: 0,
        failedNames: ["a.test.ts > 引き算", "inner > 割り算"],
        // 1 件ずつの名前は、スイートの名前 (describe) からつなぐ
        cases: [
          { name: "a.test.ts > 足し算", status: "passed" },
          { name: "a.test.ts > 引き算", status: "failed" },
          { name: "a.test.ts > 余り", status: "passed" },
          { name: "a.test.ts > inner > 掛け算", status: "skipped" },
          { name: "a.test.ts > inner > 割り算", status: "failed" },
        ],
      },
    });
    if (r.ok) expect(describeCounts(r.counts)).toBe("2 / 4 (失敗 2・未実行 1)");
  });

  it("JUnit XML: testcase を書かない形は、件数の属性を使う", () => {
    const r = parseTestResults('<testsuite name="x" tests="10" failures="1" errors="1" skipped="2"></testsuite>');
    expect(r.ok && r.counts).toMatchObject({ total: 10, passed: 6, failed: 2, skipped: 2 });
  });

  it("TRX (vstest.console): Counters の件数と、失敗したテストの名前", () => {
    const trx = doc(
      '<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010">',
      "  <Results>",
      '    <UnitTestResult testName="受注_在庫不足なら止める" outcome="Failed" />',
      '    <UnitTestResult testName="受注_通常" outcome="Passed" />',
      "  </Results>",
      '  <ResultSummary outcome="Failed">',
      '    <Counters total="3" executed="2" passed="1" failed="1" error="0" timeout="0" aborted="0" inconclusive="0" notExecuted="1" />',
      "  </ResultSummary>",
      "</TestRun>",
    );
    expect(parseTestResults(trx)).toEqual({
      ok: true,
      counts: {
        format: "trx",
        total: 3,
        passed: 1,
        failed: 1,
        skipped: 1,
        flaky: 0,
        failedNames: ["受注_在庫不足なら止める"],
        cases: [
          { name: "受注_在庫不足なら止める", status: "failed" },
          { name: "受注_通常", status: "passed" },
        ],
      },
    });
  });

  it("Playwright の JSON: stats の件数と、通らなかった spec の名前", () => {
    const report = {
      stats: { expected: 3, unexpected: 1, flaky: 1, skipped: 0 },
      suites: [{ title: "login.spec.ts", specs: [{ title: "ログインできる", ok: false }, { title: "x", ok: true }], suites: [] }],
    };
    expect(parseTestResults(JSON.stringify(report))).toEqual({
      ok: true,
      counts: {
        format: "playwright",
        total: 5,
        passed: 3,
        failed: 1,
        skipped: 0,
        flaky: 1,
        failedNames: ["login.spec.ts > ログインできる"],
        cases: [
          { name: "login.spec.ts > ログインできる", status: "failed" },
          { name: "login.spec.ts > x", status: "passed" },
        ],
      },
    });
  });

  it("CTRF と e2e の report.json (run.summary)", () => {
    const ctrf = { results: { summary: { tests: 4, passed: 2, failed: 1, skipped: 1, pending: 0, other: 0 }, tests: [{ name: "a > b", status: "failed" }] } };
    expect(parseTestResults(JSON.stringify(ctrf))).toMatchObject({ ok: true, counts: { format: "ctrf", total: 4, passed: 2, failed: 1, skipped: 1, failedNames: ["a > b"] } });
    const e2e = {
      schemaVersion: "report-1",
      run: { status: "failed", summary: { discovered: 9, selected: 6, passed: 3, failed: 1, interrupted: 0, flaky: 1, skipped: 1, executed: 5 } },
      results: [
        { selected: true, status: "failed", test: { title: "注文 > 確定できる" } },
        { selected: false, status: "failed", test: { title: "選ばれていない" } },
      ],
    };
    expect(parseTestResults(JSON.stringify(e2e))).toEqual({
      ok: true,
      counts: {
        format: "e2e",
        total: 6,
        passed: 3,
        failed: 1,
        skipped: 1,
        flaky: 1,
        failedNames: ["注文 > 確定できる"],
        cases: [{ name: "注文 > 確定できる", status: "failed" }],
      },
    });
  });

  it("形の分からないもの・件数の合わないものは読めないとする (推測で埋めない)", () => {
    expect(parseTestResults("").ok).toBe(false);
    expect(parseTestResults("<html></html>").ok).toBe(false);
    expect(parseTestResults("<testsuite").ok).toBe(false);
    expect(parseTestResults("{}").ok).toBe(false);
    expect(parseTestResults('{"stats":{"expected":"3"}}').ok).toBe(false);
    expect(parseTestResults(JSON.stringify({ run: { summary: { selected: 2, passed: 2, failed: 1 } } })).ok).toBe(false);
    expect(parseTestResults("\uFEFF<testsuites></testsuites>")).toMatchObject({ ok: true, counts: { total: 0 } });
  });
});

describe("走らせる前の確認 (定義のファイルと差分の表示)", () => {
  it("ビルド・テストの定義を変えるファイルを名前で見分ける", () => {
    for (const p of [
      "Order.sln",
      "src/Order/Order.vbproj",
      "Directory.Build.props",
      "build/common.targets",
      "package.json",
      "web/vitest.config.ts",
      "tsconfig.app.json",
      ".github/workflows/ci.yml",
      "tests/conftest.py",
      "docs/db/data-rules.json",
      "tazuna.config.json",
      "scripts/check.ps1",
      "NuGet.Config",
      "node_modules/vitest/dist/index.js",
      "web/node_modules/.bin/vitest",
    ]) {
      expect(isDefinitionFile(p), p).toBe(true);
    }
    for (const p of ["src/Order/OrderForm.vb", "README.md", "package.json.bak", "src/config.ts", "docs/workflows.md", "node_modules"]) {
      expect(isDefinitionFile(p), p).toBe(false);
    }
  });

  it("差分は前後 3 行の文脈つきの統一 diff。長ければ打ち切る", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const after = before.map((l) => (l === "l2" || l === "l15" ? l.toUpperCase() : l));
    expect(renderUnifiedDiff(before, after)).toEqual([
      "@@ -1,6 +1,6 @@",
      " l0",
      " l1",
      "-l2",
      "+L2",
      " l3",
      " l4",
      " l5",
      "@@ -13,7 +13,7 @@",
      " l12",
      " l13",
      " l14",
      "-l15",
      "+L15",
      " l16",
      " l17",
      " l18",
    ]);
    // 間の同じ行が 6 行以下なら 1 つにつなぐ
    expect(renderUnifiedDiff(["a", "b", "c"], ["A", "b", "C"])).toEqual(["@@ -1,3 +1,3 @@", "-a", "+A", " b", "-c", "+C"]);
    expect(renderUnifiedDiff([], ["x", "y"])).toEqual(["@@ -0,0 +1,2 @@", "+x", "+y"]);
    const long = renderUnifiedDiff([], Array.from({ length: 50 }, (_, i) => `l${i}`), 10);
    expect(long).toHaveLength(11);
    expect(long[10]).toContain("残り 41 行");
  });

  it("表示用の読み取りは UTF-8 → Shift_JIS。バイナリは null", () => {
    expect(decodeForDisplay(new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a, 0x62]))).toEqual(["a", "b"]);
    expect(decodeForDisplay(new Uint8Array([0x82, 0xa0, 0x0a]))).toEqual(["あ"]);
    expect(decodeForDisplay(new Uint8Array([0x61, 0x00]))).toBeNull();
  });
});

describe("resolveStepCommand (Windows の .cmd を node で起動する)", () => {
  const files = new Map<string, string>();
  const deps = (over: Partial<CommandResolveDeps> = {}): CommandResolveDeps => ({
    platform: "win32",
    env: { Path: "C:\\Program Files\\nodejs;C:\\Users\\u\\AppData\\Roaming\\npm;C:\\tools", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
    execPath: "C:\\Program Files\\nodejs\\node.exe",
    isFile: (p) => files.has(p),
    readText: (p) => files.get(p),
    ...over,
  });
  files.set("C:\\Program Files\\nodejs\\npm.cmd", "@ECHO OFF ...");
  files.set("C:\\Program Files\\nodejs\\npx.cmd", "@ECHO OFF ...");
  files.set("C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js", "");
  files.set("C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js", "");
  files.set(
    "C:\\Users\\u\\AppData\\Roaming\\npm\\pnpm.cmd",
    '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n',
  );
  files.set("C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs", "");
  files.set("C:\\tools\\vstest.console.exe", "");
  files.set("C:\\tools\\legacy.bat", "@echo off\r\nmsbuild %*\r\n");

  it("npm / npx は Node に付いてくる npm-cli.js / npx-cli.js を node で起動する", () => {
    expect(resolveStepCommand("npm", deps())).toEqual({
      ok: true,
      file: "C:\\Program Files\\nodejs\\node.exe",
      prefixArgs: ["C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js"],
      via: "C:\\Program Files\\nodejs\\npm.cmd",
    });
    expect(resolveStepCommand("npx", deps()).ok && resolveStepCommand("npx", deps())).toMatchObject({
      prefixArgs: ["C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npx-cli.js"],
    });
  });

  it("npm の cmd-shim (pnpm.cmd など) は、中に書かれた JS を node で起動する", () => {
    expect(resolveStepCommand("pnpm", deps())).toMatchObject({
      ok: true,
      file: "C:\\Program Files\\nodejs\\node.exe",
      prefixArgs: ["C:\\Users\\u\\AppData\\Roaming\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs"],
    });
  });

  it(".exe はそのまま。shim でない .bat と見つからないものは理由つきで止める", () => {
    expect(resolveStepCommand("vstest.console", deps())).toEqual({ ok: true, file: "C:\\tools\\vstest.console.exe", prefixArgs: [], via: null });
    expect(resolveStepCommand("C:\\tools\\vstest.console.exe", deps())).toMatchObject({ ok: true, file: "C:\\tools\\vstest.console.exe" });
    const bat = resolveStepCommand("legacy", deps());
    expect(bat.ok === false && bat.message).toContain("シェルを通さずには起動できません");
    const missing = resolveStepCommand("dotnet", deps());
    expect(missing.ok === false && missing.message).toContain("見つかりません");
  });

  it("Windows 以外はコマンド名をそのまま使う (絶対パスは有るか確かめる)", () => {
    expect(resolveStepCommand("npm", deps({ platform: "linux" }))).toEqual({ ok: true, file: "npm", prefixArgs: [], via: null });
    expect(resolveStepCommand("/no/such/bin", deps({ platform: "linux" })).ok).toBe(false);
  });
});

describe("人が確かめる印 (findReviewFlags)", () => {
  const maskLine = (t: string): string => t.replace(/Password=[^;"]+/g, "Password=[MASKED]");
  const flags = (files: ReviewInput[], rules: Partial<ReviewRules> = {}, hasTestSuite = false) =>
    findReviewFlags(files, { paths: [], words: [], ...rules }, { hasTestSuite, maskLine });
  const file = (path: string, before: string[] | null, after: string[] | null): ReviewInput => ({ path, before, after });

  it("テストのファイルの名前とフォルダを見分ける (文書は verify.md だけ)", () => {
    for (const p of ["tests/order.test.ts", "OrderApp.Tests/OrderTests.vb", "src/test/java/OrderTest.java", "test_order.py", "order_test.go", "checks/受注.verify.md", "web/e2e/order.spec.ts"]) {
      expect(isTestPath(p), p).toBe(true);
    }
    for (const p of ["src/Latest.cs", "src/Contest.vb", "docs/spec/受注.md", "src/order.ts", "README.md"]) {
      expect(isTestPath(p), p).toBe(false);
    }
  });

  it("テストを弱める変更: 消したテストのファイル・書き換えた期待値・skip の追加。足した確認と字下げだけの変更は数えない", () => {
    const found = flags([
      file("OrderApp.Tests/OldTests.vb", ["<TestMethod>", "Public Sub A()"], null),
      file(
        "OrderApp.Tests/OrderTests.vb",
        ["<TestMethod>", "Public Sub 合計()", "    Assert.AreEqual(100, total)", "    Assert.IsTrue(ok)", "End Sub"],
        ["<TestMethod>", "Public Sub 合計()", "    Assert.AreEqual(90, total)", "        Assert.IsTrue(ok)", "    Assert.IsNotNull(order)", "End Sub"],
      ),
      file("web/tests/order.test.ts", ["it('a', () => {", "  expect(x).toBe(1)", "})"], ["it.skip('a', () => {", "  expect(x).toBe(1)", "})"]),
      file("checks/受注.verify.md", ["## 1. 登録", "- 受注 +1"], ["## 1. 登録"]),
    ]);
    expect(found.map((f) => [f.kind, f.path, f.reason])).toEqual([
      ["tests", "OrderApp.Tests/OldTests.vb", "テストのファイルを消した"],
      ["tests", "OrderApp.Tests/OrderTests.vb", "Assert を消した・書き換えた"],
      ["tests", "checks/受注.verify.md", "確認の手順の期待を消した・書き換えた"],
      ["tests", "web/tests/order.test.ts", "テストの宣言を消した・書き換えた"],
      ["tests", "web/tests/order.test.ts", "テストを飛ばす・絞る指定 (skip / only) を足した"],
    ]);
    const assertFlag = found.find((f) => f.path === "OrderApp.Tests/OrderTests.vb");
    expect(assertFlag?.lines).toEqual([{ line: 3, side: "removed", text: "Assert.AreEqual(100, total)" }]);
  });

  it("DB への書き込みと外へ出る・消す操作は、足した行だけ (テスト・文書・移しただけの行は見ない)", () => {
    const found = flags([
      file(
        "src/Order/OrderDao.vb",
        ["Sub Save()", "    cmd.CommandText = \"SELECT 1\"", "    UpdateTotals()", "End Sub"],
        [
          "Sub Save()",
          "    cmd.CommandText = \"SELECT 1\"",
          "    cmd.CommandText = \"UPDATE 在庫 \" & _",
          "        \"SET 数量 = 数量 - @qty\"",
          "    cmd.ExecuteNonQuery()",
          "        UpdateTotals()",
          "    Process.Start(\"notepad.exe\")",
          "    File.Delete(path)",
          "    Dim cs = \"Data Source=db;Password=Hunter2Secret\"",
          "End Sub",
        ],
      ),
      file("docs/spec.md", [], ["UPDATE 在庫 SET 数量 = 0 で戻す", "File.Delete で消す"]),
      file("tests/order.test.ts", [], ["db.exec('DELETE FROM orders')"]),
      file("src/list.ts", [], ["const rest = items.skip(2)", "server.listen(80)", "re.exec(s)"]),
    ]);
    expect(found.map((f) => [f.kind, f.path, f.reason, f.lines.map((l) => l.line)])).toEqual([
      ["db", "src/Order/OrderDao.vb", "SQL", [3]],
      ["db", "src/Order/OrderDao.vb", "ExecuteNonQuery", [5]],
      ["ops", "src/Order/OrderDao.vb", "Process.Start", [7]],
      ["ops", "src/Order/OrderDao.vb", "ファイルの削除", [8]],
      ["ops", "src/Order/OrderDao.vb", "接続文字列", [9]],
    ]);
    // 表示・記録の行は伏せる
    expect(found[4]?.lines[0]?.text).toBe('Dim cs = "Data Source=db;Password=[MASKED]"');
  });

  it("review.paths は変えた行をすべて、review.words は語を含む行を出す。テストの無いコードの変更はテストのあるプロジェクトでだけ", () => {
    const files = [
      file("src/Billing/Tax.vb", ["Return 0.08"], ["Return 0.1"]),
      file("src/Order/Form.vb", ["Dim a = 1"], ["Dim 単価 = 1", "Dim b = 2"]),
    ];
    const found = flags(files, { paths: ["src/Billing/**"], words: ["単価"] }, true);
    expect(found.map((f) => [f.kind, f.path, f.reason, f.lines.length])).toEqual([
      ["review", "src/Billing/Tax.vb", "review.paths の src/Billing/**", 2],
      ["review", "src/Order/Form.vb", "review.words の「単価」", 1],
      ["untested", "src/Billing/Tax.vb、src/Order/Form.vb", "コードを変えましたが、テストも確認の手順 (verify.md) も変わっていません", 2],
    ]);
    expect(flags(files, {}, false)).toEqual([]);
    expect(flags([...files, file("tests/tax.test.ts", null, ["it('t', () => {})"])], {}, true)).toEqual([]);
  });

  it("指紋は印の付いた行の中身で決まる (行番号がずれても同じ。行を変えれば変わる)", () => {
    const a = flags([file("src/a.ts", [], ["fetch(url)"])])[0];
    const b = flags([file("src/a.ts", ["// x", "// y"], ["// x", "// y", "fetch(url)"])])[0];
    const c = flags([file("src/a.ts", [], ["fetch(other)"])])[0];
    expect(a?.sha256).toBe(b?.sha256);
    expect(a?.sha256).not.toBe(c?.sha256);
  });

  it("review の設定を読む (形が違えば理由)", () => {
    expect(parseReviewRules(undefined)).toEqual({ rules: { paths: [], words: [] }, message: null });
    expect(parseReviewRules({ paths: ["src\\Billing\\**"], words: [" 金額 ", ""] }).rules).toEqual({ paths: ["src/Billing/**"], words: ["金額"] });
    expect(parseReviewRules({ path: [] }).message).toContain('知らない項目 "path"');
    expect(parseReviewRules({ words: "金額" }).message).toContain("review.words");
  });
});

describe("LineSplitter / runProcess (出力を行ごとに読む)", () => {
  it("チャンクの途中で切れた行をつなぎ、CRLF を外し、Shift_JIS の行も読む", () => {
    const lines: string[] = [];
    const s = new LineSplitter((l) => lines.push(l));
    s.push(Buffer.from("one\r\ntw"));
    s.push(Buffer.from("o\n"));
    s.push(Buffer.from([0x82, 0xa0, 0x0a]));
    s.push(Buffer.from("tail"));
    s.flush();
    expect(lines).toEqual(["one", "two", "あ", "tail"]);
  });

  it("配列の引数で起動し、終了コードと出力の末尾を返す。時間の上限で止める", async () => {
    const seen: string[] = [];
    const r = await runProcess(process.execPath, ["-e", "console.log('a b'); console.error('e'); process.exit(3)"], {
      cwd: tmpdir(),
      env: process.env,
      timeoutMs: 20_000,
      onLine: (l) => seen.push(l),
    });
    expect(r).toMatchObject({ exitCode: 3, error: null, timedOut: false, aborted: false });
    expect(seen.sort()).toEqual(["a b", "e"]);
    const slow = await runProcess(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
      cwd: tmpdir(),
      env: process.env,
      timeoutMs: 300,
      onLine: () => {},
    });
    expect(slow.timedOut).toBe(true);
    const missing = await runProcess("tazuna-no-such-command", [], { cwd: tmpdir(), env: process.env, timeoutMs: 5000, onLine: () => {} });
    expect(missing.error).toContain("見つかりません");
  });
});

const step = (over: Partial<StepRecord>): StepRecord => ({
  name: "単体テスト",
  key: "test",
  kind: "command",
  command: "npm test",
  status: "passed",
  exitCode: 0,
  durationMs: 12_000,
  tests: null,
  notes: [],
  ...over,
});

function record(over: Partial<VerifyRecord> = {}): VerifyRecord {
  return {
    format: "tazuna-verify-1",
    id: "2026-11-28_140512",
    startedAt: "2026-11-28T05:05:12.000Z",
    finishedAt: "2026-11-28T05:06:00.000Z",
    tool: "tazuna 0.30.0",
    git: { head: "a".repeat(40) },
    history: { id: "2026-11-28_1402", subject: "受注登録で在庫を引き当てる" },
    files: [
      { path: "src/a.vb", sha256: "1".repeat(64) },
      { path: "src/b.vb", sha256: "2".repeat(64) },
      { path: "old.vb", sha256: null },
    ],
    lines: { added: 86, removed: 12 },
    changedDuringRun: [],
    definitions: [],
    steps: [
      step({ name: "ビルド", key: "build", kind: "msbuild", command: "MSBuild" }),
      step({ tests: { format: "junit", total: 128, passed: 128, failed: 0, skipped: 0, flaky: 0, failedNames: [] } }),
    ],
    outcome: "passed",
    review: { flags: [], notes: [] },
    ...over,
  };
}

describe("コミットの記録 (Tazuna-Verified:)", () => {
  const key = (p: string): string => p;
  const head = "a".repeat(40);

  it("コミットするファイルの中身が検証したときと同じなら、件数と指紋とレポートの ID を書く", () => {
    const r = record();
    const current = { head, files: r.files };
    const state = matchVerifyRecord(r, current, ["src/a.vb", "src/b.vb", "old.vb"], key);
    expect(state.kind).toBe("matched");
    expect(verifiedTrailer(state)).toBe(`Tazuna-Verified: build=ok test=128/128 files=${filesFingerprint(r.files)} report=2026-11-28_140512`);
    // 検証したときにあった、このコミットに入らない変更の数も書く
    const partial = matchVerifyRecord(r, current, ["src/a.vb"], key);
    expect(verifiedTrailer(partial)).toMatch(/ files=[0-9a-f]{12} extra=2 report=/);
  });

  it("検証の後に中身が変わった・検証に入っていない・途中で変わったファイルは stale", () => {
    const r = record();
    const changed = { head, files: [{ path: "src/a.vb", sha256: "9".repeat(64) }] };
    expect(verifiedTrailer(matchVerifyRecord(r, changed, ["src/a.vb"], key))).toBe("Tazuna-Verified: stale report=2026-11-28_140512");
    const added = { head, files: [...r.files, { path: "src/c.vb", sha256: "3".repeat(64) }] };
    expect(matchVerifyRecord(r, added, ["src/c.vb"], key).kind).toBe("stale");
    const during = record({ changedDuringRun: ["src/a.vb"] });
    expect(matchVerifyRecord(during, { head, files: r.files }, ["src/a.vb"], key).kind).toBe("stale");
  });

  it("記録が無い・別の HEAD の上で検証した・コミットするものが無いときは none", () => {
    const r = record();
    expect(verifiedTrailer(matchVerifyRecord(null, { head, files: r.files }, ["src/a.vb"], key))).toBe("Tazuna-Verified: none");
    expect(matchVerifyRecord(r, { head: "b".repeat(40), files: r.files }, ["src/a.vb"], key).kind).toBe("none");
    expect(matchVerifyRecord(r, { head, files: r.files }, ["src/z.vb"], key).kind).toBe("none");
    expect(matchVerifyRecord(record({ git: null }), { head, files: r.files }, ["src/a.vb"], key).kind).toBe("none");
  });

  it("失敗した検証は failed と各手順の結果 (未実行は -)", () => {
    const r = record({
      outcome: "failed",
      steps: [
        step({ name: "ビルド", key: "build", status: "passed" }),
        step({ status: "failed", exitCode: 1, tests: { format: "junit", total: 128, passed: 126, failed: 2, skipped: 0, flaky: 0, failedNames: [] } }),
        step({ name: "E2E", key: "e2e", status: "not-run" }),
      ],
    });
    expect(verifiedTrailer(matchVerifyRecord(r, { head, files: r.files }, ["src/a.vb"], key))).toMatch(
      /^Tazuna-Verified: failed build=ok test=ng\(126\/128\) e2e=- files=[0-9a-f]{12} extra=2 report=/,
    );
    expect(stepToken(step({ status: "interrupted" }))).toBe("test=stopped");
    expect(stepToken(step({ status: "error" }))).toBe("test=ng");
  });
});

describe("レポートと文面", () => {
  it("レポートには結果・件数・定義の変更・ファイルの指紋を書く (表の | は逃がす)", () => {
    const md = buildReportMarkdown(
      record({
        definitions: [{ path: "src/a|b.vbproj", sha256: "4".repeat(64), by: "山田", at: "2026-11-28T05:04:00.000Z", earlier: false }],
      }),
    );
    expect(md).toContain("結果: ✓ すべて通過");
    expect(md).toContain("件名: 受注登録で在庫を引き当てる (履歴 2026-11-28_1402)");
    expect(md).toContain("変更: 3 ファイル +86 −12");
    expect(md).toContain("| 単体テスト | `npm test` | OK | 128 / 128 | 12 秒 |");
    expect(md).toContain("| src/a\\|b.vbproj | 山田 ");
    expect(md).toContain(`検証したファイルの指紋: ${filesFingerprint(record().files)} (3 ファイル)`);
    expect(md).toContain("| old.vb | (削除) |");
    expect(buildReportMarkdown(record({ definitions: [] }))).toContain("## ビルド・テストの定義の変更\n\nなし");
  });

  it("成功の報告は短く、失敗の文面は出力とテスト名の認証情報らしき値を伏せ、テストを弱めないよう頼む", () => {
    expect(buildSuccessText(record())).toContain("- 単体テスト: OK 128 / 128 (12 秒)");
    const failed = step({
      status: "failed",
      exitCode: 1,
      tests: { format: "junit", total: 2, passed: 1, failed: 1, skipped: 0, flaky: 0, failedNames: ['接続 password="Hunter2Secret!" で失敗'] },
    });
    const text = buildStepFailureText(failed, ['connect: Password=Hunter2Secret!;', "```", "AssertionError: expected 1"]);
    expect(text).not.toContain("Hunter2Secret");
    expect(text).toContain("[MASKED]");
    expect(text).toContain("````text");
    expect(text).toContain("テストを消す・期待値を今の動きに合わせる・テストを飛ばすことで通すのではなく");
  });
});

describe("watch の v (検証)", () => {
  it("v は検証のコマンド。案内は手順があるときだけ", () => {
    expect(interpretWatchInput(["v"])).toEqual({ kind: "command", command: "verify" });
    expect(interpretWatchInput(["Ｖ"])).toEqual({ kind: "command", command: "verify" });
    expect(describeWatchKeys({ build: true, verify: true }).join("\n")).toContain("v  検証する (tazuna verify と同じ");
    expect(describeWatchKeys({ build: true }).join("\n")).not.toContain("v  検証");
    expect(describeWatchGuide({ keys: true, build: true, verify: true })).toContain("b ビルド / v 検証 / h 一覧");
    const applied = { kind: "applied" as const, files: 1, reportCopied: false };
    expect(describeWatchResult(applied, { path: "c.md", tidy: null, rootOption: null, buildKey: true, verifyKey: true }).details[0]).toContain(
      "v を打って Enter で検証してください (b はビルドだけ)",
    );
  });

  describe("画面での確認", () => {
    let output: string[];
    beforeEach(() => {
      output = [];
      const capture = (chunk: unknown): boolean => {
        output.push(String(chunk));
        return true;
      };
      vi.spyOn(process.stdout, "write").mockImplementation(capture);
      vi.spyOn(process.stderr, "write").mockImplementation(capture);
    });
    afterEach(() => vi.restoreAllMocks());
    const text = (): string => output.join("");
    async function waitFor(cond: () => boolean, label: string): Promise<void> {
      const until = Date.now() + 5000;
      while (!cond()) {
        if (Date.now() > until) throw new Error(`timeout: ${label}\n${text()}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    }

    it("走らせる前の確認には、次に打った y Enter で答える (それ以外は止める)", async () => {
      const dir = mkdtempSync(join(tmpdir(), "tazuna-verify-watch-"));
      const downloads = mkdtempSync(join(tmpdir(), "tazuna-verify-watch-dl-"));
      mkdirSync(join(dir, ".tazuna"), { recursive: true });
      writeFileSync(join(dir, ".tazuna", "config.json"), JSON.stringify({ downloadsDir: downloads, clipReportOnFailure: false }), "utf8");
      const answers: boolean[] = [];
      const ac = new AbortController();
      const input = new PassThrough();
      const running = watchCommand(["--root", dir], {
        signal: ac.signal,
        intervalMs: 10,
        tidyDelayMs: 0,
        lockDir: mkdtempSync(join(tmpdir(), "tazuna-verify-watch-lock-")),
        input,
        buildAvailable: false,
        verifyAvailable: true,
        writeClipboard: () => ({ ok: true }),
        verify: async ({ confirm }) => {
          answers.push(await confirm("定義の変更を見ましたか?"));
          if (answers.length === 1) answers.push(await confirm("印の付いた所を見ましたか?", "approve"));
          return { kind: answers[answers.length - 1] === true ? "passed" : "declined" };
        },
      });
      await waitFor(() => text().includes("v  検証する"), "keys");
      input.write("v\n");
      await waitFor(() => text().includes("定義の変更を見ましたか? → y を打って Enter で走らせます"), "question");
      input.write("y\n");
      await waitFor(() => text().includes("印の付いた所を見ましたか? → y を打って Enter で承認します (それ以外は要確認のまま記録します)"), "approve");
      input.write("yes\n");
      await waitFor(() => answers.length === 2, "answer 1");
      input.write("v\n");
      await waitFor(() => text().split("定義の変更を見ましたか?").length === 3, "question 2");
      input.write("p\n"); // y 以外は「いいえ」(p のパックは走らせない)
      await waitFor(() => answers.length === 3, "answer 2");
      ac.abort();
      expect(await running).toBe(0);
      expect(answers).toEqual([true, true, false]);
      expect(text()).not.toContain("パックを作ります");
    });
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("runVerify (手順を走らせて記録する)", () => {
  let output: string[];
  let savedXdg: string | undefined;
  let configHome: string;
  beforeEach(() => {
    output = [];
    const capture = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    savedXdg = process.env["XDG_CONFIG_HOME"];
    configHome = mkdtempSync(join(tmpdir(), "tazuna-verify-config-"));
    process.env["XDG_CONFIG_HOME"] = configHome;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });
  const text = (): string => output.join("");

  function git(root: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  }

  function setup(): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-verify-"));
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nout/\n");
    writeFileSync(join(root, "a.txt"), "one\n");
    writeFileSync(join(root, "package.json"), '{ "scripts": { "test": "vitest" } }\n');
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts", "check.mjs"), "console.log('check')\n");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }

  function writeSteps(steps: unknown[]): void {
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(join(configHome, "tazuna", "config.json"), JSON.stringify({ verify: { steps } }), "utf8");
  }

  /** node -e で走らせる手順 (絶対パスの node をコマンドにする) */
  const nodeStep = (name: string, key: string, code: string, extra: object = {}): object => ({
    name,
    key,
    command: process.execPath,
    args: ["-e", code],
    ...extra,
  });

  const junit = (failed: number): string =>
    `require('fs').mkdirSync('out',{recursive:true});require('fs').writeFileSync('out/junit.xml','<testsuite>'+'<testcase name="t"/>'.repeat(3)+'<testcase name="f"><failure/></testcase>'.repeat(${failed})+'</testsuite>')`;

  function options(over: Partial<VerifyOptions> = {}): VerifyOptions & { clipboard: string[]; questions: string[] } {
    const clipboard: string[] = [];
    const questions: string[] = [];
    return {
      confirm: async (q) => {
        questions.push(q);
        return true;
      },
      clip: true,
      writeClipboard: (t) => {
        clipboard.push(t);
        return { ok: true };
      },
      clipboard,
      questions,
      ...over,
    };
  }

  it("すべて通れば記録とレポートを書き、短い報告をコピーする。コミットに Tazuna-Verified: が残る", async () => {
    const root = setup();
    writeSteps([nodeStep("単体テスト", "test", junit(0), { results: "out/junit.xml" }), nodeStep("lint", "lint", "console.log('lint ok')")]);
    // 当てた変更 (履歴に残る)
    const drop = mkdtempSync(join(tmpdir(), "tazuna-verify-drop-"));
    writeFileSync(join(drop, "c.md"), doc("## CHANGES", "", "a を two にする", "", "### FILE: a.txt (replace)", "<<<<<<< SEARCH", "one", "=======", "two", ">>>>>>> REPLACE", ""));
    expect(await applyCommand([join(drop, "c.md"), "--root", root, "--yes"])).toBe(0);

    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "passed", copied: "success", failedStep: null });
    expect(o.questions).toEqual([]);
    expect(o.clipboard[0]).toContain("tazuna verify: すべての検証が通りました");
    expect(o.clipboard[0]).toContain("- 単体テスト: OK 3 / 3");
    expect(o.clipboard[0]).toContain("直近の適用「a を two にする」");
    expect(text()).toContain("lint ok");
    const rec = latestVerifyRecord(root);
    expect(rec?.outcome).toBe("passed");
    expect(rec?.files.map((f) => f.path)).toEqual(["a.txt"]);
    expect(rec?.lines).toEqual({ added: 1, removed: 1 });
    expect(rec?.history?.subject).toBe("a を two にする");
    expect(existsSync(join(root, result.report ?? "x"))).toBe(true);
    expect(readFileSync(join(root, result.report ?? "x"), "utf8")).toContain("| 単体テスト |");

    expect(verifiedTrailerFor(root, ["a.txt"])?.lines[0]).toMatch(/^Tazuna-Verified: test=3\/3 lint=ok files=[0-9a-f]{12} report=/);
    expect(await commitCommand(["--root", root])).toBe(0);
    const body = git(root, "log", "-1", "--format=%B");
    expect(body).toMatch(/Tazuna-History: \S+\nTazuna-Verified: test=3\/3 lint=ok files=[0-9a-f]{12} report=\S+\n/);
    expect(text()).toContain("検証の記録: すべて通過");
  });

  it("検証の後に変えたファイルをコミットすると stale。検証していなければ none", async () => {
    const root = setup();
    writeSteps([nodeStep("lint", "lint", "")]);
    writeFileSync(join(root, "a.txt"), "two\n");
    expect((await runVerify(root, root, options())).kind).toBe("passed");
    writeFileSync(join(root, "a.txt"), "three\n");
    expect(verifiedTrailerFor(root, ["a.txt"])?.lines[0]).toMatch(/^Tazuna-Verified: stale report=/);
    git(root, "commit", "-q", "-am", "by hand");
    writeFileSync(join(root, "a.txt"), "four\n");
    expect(verifiedTrailerFor(root, ["a.txt"])?.lines[0]).toBe("Tazuna-Verified: none");
  });

  it("失敗したら後の手順は走らせず、伏せた失敗の文面をコピーする。終了コード 0 でも結果のファイルに失敗があれば失敗", async () => {
    const root = setup();
    writeSteps([
      nodeStep("単体テスト", "test", `${junit(2)};console.log('Password=Hunter2Secret!')`, { results: "out/junit.xml" }),
      nodeStep("E2E", "e2e", "console.log('e2e-' + 'ran')"),
    ]);
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "failed", copied: "failure", failedStep: "単体テスト" });
    expect(text()).not.toContain("e2e-ran");
    expect(o.clipboard[0]).toContain("tazuna verify の検証「単体テスト」が失敗しました");
    expect(o.clipboard[0]).toContain("終了コードは 0 ですが、結果のファイルに失敗が 2 件あります");
    expect(o.clipboard[0]).not.toContain("Hunter2Secret");
    const rec = latestVerifyRecord(root);
    expect(rec?.steps.map((s) => s.status)).toEqual(["failed", "not-run"]);
    expect(rec?.steps[0]?.tests).toMatchObject({ total: 5, failed: 2 });
  });

  it("前の回の結果のファイル (この検証より前に書かれたもの) は読まない", async () => {
    const root = setup();
    mkdirSync(join(root, "out"));
    writeFileSync(join(root, "out", "junit.xml"), '<testsuite><testcase name="x"/></testsuite>');
    const old = new Date(Date.now() - 60_000);
    utimesSync(join(root, "out", "junit.xml"), old, old);
    writeSteps([nodeStep("単体テスト", "test", "", { results: "out/junit.xml" })]);
    await runVerify(root, root, options());
    const rec = latestVerifyRecord(root);
    expect(rec?.steps[0]?.tests).toBeNull();
    expect(rec?.steps[0]?.notes[0]).toContain("この検証より前に書かれたもの");
  });

  it("ビルド・テストの定義の変更は差分を見せて確かめるまで走らせない。同じ中身で OK したものは聞き直さない", async () => {
    const root = setup();
    writeSteps([nodeStep("check", "check", "", { args: ["scripts/check.mjs"] })]);
    writeFileSync(join(root, "package.json"), '{ "scripts": { "test": "echo ok" } }\n');
    writeFileSync(join(root, "scripts", "check.mjs"), "console.log('changed')\n");

    const declined = options({ confirm: async () => false });
    expect((await runVerify(root, root, declined)).kind).toBe("declined");
    expect(text()).toContain("━━ ビルド・テストの定義の変更: package.json (HEAD との差)");
    expect(text()).toContain('+{ "scripts": { "test": "echo ok" } }');
    // 手順の引数が指すファイル (scripts/check.mjs) の変更も確かめる
    expect(text()).toContain("━━ ビルド・テストの定義の変更: scripts/check.mjs");
    expect(latestVerifyRecord(root)).toBeNull();

    const accepted = options();
    expect((await runVerify(root, root, accepted)).kind).toBe("passed");
    expect(accepted.questions).toHaveLength(1);
    expect(readApprovals(root).map((a) => [a.path, a.by])).toEqual([
      ["package.json", "tester"],
      ["scripts/check.mjs", "tester"],
    ]);
    expect(latestVerifyRecord(root)?.definitions.map((d) => [d.path, d.earlier])).toEqual([
      ["package.json", false],
      ["scripts/check.mjs", false],
    ]);

    const again = options();
    expect((await runVerify(root, root, again)).kind).toBe("passed");
    expect(again.questions).toEqual([]);
    expect(latestVerifyRecord(root)?.definitions.map((d) => d.earlier)).toEqual([true, true]);

    // 中身が変われば聞き直す
    writeFileSync(join(root, "package.json"), '{ "scripts": { "test": "exit 0" } }\n');
    const changed = options();
    await runVerify(root, root, changed);
    expect(changed.questions).toHaveLength(1);
  });

  it("前の検証の後に当ててコミットされた定義の変更も、当てる前の中身と比べて確かめる (git.commitEachApply で HEAD に入ったもの)", async () => {
    const root = setup();
    writeSteps([nodeStep("lint", "lint", "")]);
    expect((await runVerify(root, root, options())).kind).toBe("passed");
    const drop = mkdtempSync(join(tmpdir(), "tazuna-verify-drop-"));
    writeFileSync(
      join(drop, "c.md"),
      doc("## CHANGES", "", "テストを変える", "", "### FILE: package.json (replace)", "<<<<<<< SEARCH", '{ "scripts": { "test": "vitest" } }', "=======", '{ "scripts": { "test": "exit 0" } }', ">>>>>>> REPLACE", ""),
    );
    // 検証の記録より後の時刻にする
    await new Promise((r) => setTimeout(r, 20));
    expect(await applyCommand([join(drop, "c.md"), "--root", root, "--yes"])).toBe(0);
    git(root, "commit", "-q", "-am", "committed before verify");
    const o = options();
    await runVerify(root, root, o);
    expect(o.questions).toHaveLength(1);
    expect(text()).toMatch(/━━ ビルド・テストの定義の変更: package\.json \(履歴 \S+ で当てる前との差\)/);
  });

  it("手順は PC ごとの設定にだけ書ける (.tazuna/config.json の verify は使わない)。手順が無ければ書き方を案内する", async () => {
    const root = setup();
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false, verify: { steps: [{ name: "x", command: "npm" }] } }));
    const r = await runVerify(root, root, options());
    expect(r.kind).toBe("no-steps");
    expect(text()).toContain("検証の手順がありません。PC ごとの設定");
    expect(text()).toContain(join(configHome, "tazuna", "config.json"));
  });

  it("設定の誤りは理由を出して止める。時間の上限を超えたら止めて失敗にする", async () => {
    const root = setup();
    writeSteps([{ name: "x", command: "./run.sh" }]);
    expect((await runVerify(root, root, options())).kind).toBe("error");
    expect(text()).toContain("相対パス");
    writeSteps([nodeStep("遅い", "slow", "setTimeout(() => {}, 30000)", { timeoutSec: 1 })]);
    const result = await runVerify(root, root, options());
    expect(result.kind).toBe("failed");
    expect(latestVerifyRecord(root)?.steps[0]?.status).toBe("timeout");
  });

  it("止める合図で手順を止め、中断として記録する (クリップボードには入れない)", async () => {
    const root = setup();
    writeSteps([nodeStep("遅い", "slow", "setTimeout(() => {}, 30000)"), nodeStep("次", "next", "")]);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const o = options({ signal: ac.signal });
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "interrupted", copied: null });
    expect(latestVerifyRecord(root)?.steps.map((s) => s.status)).toEqual(["interrupted", "not-run"]);
    expect(o.clipboard).toEqual([]);
  });

  /** DB に書き込む行を足す changes.md を当てる */
  async function applyDbWrite(root: string): Promise<void> {
    const drop = mkdtempSync(join(tmpdir(), "tazuna-verify-drop-"));
    writeFileSync(
      join(drop, "c.md"),
      doc("## CHANGES", "", "在庫を引き当てる", "", "### FILE: src/OrderDao.vb (create)", "<<<<<<< CONTENT", "Sub Save()", '    cmd.CommandText = "UPDATE 在庫 SET 数量 = 0"', "    cmd.ExecuteNonQuery()", "End Sub", ">>>>>>> END", ""),
    );
    expect(await applyCommand([join(drop, "c.md"), "--root", root, "--yes"])).toBe(0);
  }

  const purposeOptions = (answer: boolean) => {
    const asked: string[] = [];
    return { asked, o: options({ confirm: async (_q, purpose) => (asked.push(purpose), answer) }) };
  };

  it("通った後に印の付いた行を見せて承認を聞き、コミットに Tazuna-Approved: を残す。同じ中身は聞き直さない", async () => {
    const root = setup();
    writeSteps([nodeStep("lint", "lint", "")]);
    await applyDbWrite(root);
    const first = purposeOptions(true);
    expect((await runVerify(root, root, first.o)).kind).toBe("passed");
    expect(first.asked).toEqual(["approve"]);
    expect(text()).toContain("人の確認が必要な変更: 2 か所");
    expect(text()).toContain("DB への書き込み: src/OrderDao.vb (SQL)");
    const rec = latestVerifyRecord(root);
    expect(rec?.review?.flags.map((f) => [f.kind, f.reason, f.approval?.by, f.approval?.earlier])).toEqual([
      ["db", "SQL", "tester", false],
      ["db", "ExecuteNonQuery", "tester", false],
    ]);
    expect(readApprovals(root).filter((a) => a.kind === "review")).toHaveLength(2);
    expect(first.o.clipboard[0]).toContain("人の確認: 2 か所 (承認: tester)");
    const md = readFileSync(join(reportsDirOf(root), `${rec?.id}.md`), "utf8");
    expect(md).toContain("## 人の確認: 2 か所 (すべて承認)");
    expect(md).toContain("2 行: cmd.CommandText = \"UPDATE 在庫 SET 数量 = 0\"");
    expect(md).toContain("自動で済んだ確認: テストを弱める変更なし / PC の外へ出る・消す操作なし");

    // 同じ中身でもう一度: 聞き直さない
    const second = purposeOptions(true);
    expect((await runVerify(root, root, second.o)).kind).toBe("passed");
    expect(second.asked).toEqual([]);
    expect(latestVerifyRecord(root)?.review?.flags.every((f) => f.approval?.earlier === true)).toBe(true);

    expect(await commitCommand(["--root", root])).toBe(0);
    const body = git(root, "log", "-1", "--format=%B");
    expect(body).toMatch(/\nTazuna-Verified: lint=ok files=[0-9a-f]{12} report=\S+\nTazuna-Approved: db=2 report=\S+ by=tester\n/);
  });

  it("承認しなければ未承認のまま記録する。git.requireVerified なら未承認・未検証ではコミットしない", async () => {
    const root = setup();
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false, git: { requireVerified: true } }));
    writeSteps([nodeStep("lint", "lint", "")]);
    await applyDbWrite(root);
    // 検証していない
    expect(await commitCommand(["--root", root])).toBe(1);
    expect(text()).toContain("検証していないためコミットしません");

    const declined = purposeOptions(false);
    expect((await runVerify(root, root, declined.o)).kind).toBe("passed");
    expect(text()).toContain("要確認のまま記録しました");
    expect(verifiedTrailerFor(root, ["src/OrderDao.vb"])?.lines[1]).toMatch(/^Tazuna-Approved: pending db=2 report=/);
    expect(await commitCommand(["--root", root])).toBe(1);
    expect(text()).toContain("人の確認が 2 か所、承認されていません");

    const approved = purposeOptions(true);
    expect((await runVerify(root, root, approved.o)).kind).toBe("passed");
    expect(approved.asked).toEqual(["approve"]);
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toContain("Tazuna-Approved: db=2 report=");
  });

  it("外へ出る・消す操作を足した変更は、走らせる前に見せて y を待つ (断れば走らせない)。走らせる前の承認は後で聞き直さない", async () => {
    const root = setup();
    writeSteps([nodeStep("lint", "lint", "require('fs').writeFileSync('ran.txt','x')")]);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "Tool.vb"), 'Sub Run()\n    Process.Start("notepad.exe")\nEnd Sub\n');
    const declined = purposeOptions(false);
    expect((await runVerify(root, root, declined.o)).kind).toBe("declined");
    expect(declined.asked).toEqual(["run"]);
    expect(text()).toContain("PC の外へ出る・消す操作の追加: 1 か所");
    expect(existsSync(join(root, "ran.txt"))).toBe(false);

    const accepted = purposeOptions(true);
    expect((await runVerify(root, root, accepted.o)).kind).toBe("passed");
    expect(accepted.asked).toEqual(["run"]);
    expect(existsSync(join(root, "ran.txt"))).toBe(true);
    const flag = latestVerifyRecord(root)?.review?.flags[0];
    expect([flag?.kind, flag?.approval?.by, flag?.approval?.earlier]).toEqual(["ops", "tester", false]);
  });

  it("定義の変更を承認して走らせたら、コミットの承認の記録に defs として残る", async () => {
    const root = setup();
    writeSteps([nodeStep("lint", "lint", "")]);
    const drop = mkdtempSync(join(tmpdir(), "tazuna-verify-drop-"));
    writeFileSync(join(drop, "c.md"), doc("## CHANGES", "", "test を変える", "", "### FILE: package.json (rewrite)", "<<<<<<< CONTENT", '{ "scripts": { "test": "vitest run" } }', ">>>>>>> END", ""));
    expect(await applyCommand([join(drop, "c.md"), "--root", root, "--yes"])).toBe(0);
    const o = purposeOptions(true);
    expect((await runVerify(root, root, o.o)).kind).toBe("passed");
    expect(o.asked).toEqual(["run"]);
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toMatch(/\nTazuna-Approved: defs=1 report=\S+ by=tester\n/);
  });
});
