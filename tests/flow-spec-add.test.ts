/**
 * 途中で業務ルール・場面を足す・変える (v0.36.0): どの段からでも設計書の表だけの changes.md を当てられ、
 * 前提を承認し直した後のテストの段では、前からある ID の承認済みのテストを「今のコードで落ちるか」で確かめ直さない
 * (テストのファイルに新しいテストを足しただけなら同じテストのまま)。前提を変えた ID は確かめる
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import {
  describePremiseSinceTests,
  lookupFlow,
  renderFlowBlock,
  runFlowNext,
  toDesignInput,
  type FlowDesign,
} from "../src/commands/flow.ts";
import { runVerify, type VerifyOptions } from "../src/commands/verify.ts";
import { buildStageReport, checkStage } from "../src/core/flow-gate.ts";
import { buildDesignCheck, isRelevantCase, type DesignInput, type StepView } from "../src/core/flow-results.ts";
import { addedTestsOnly, buildCoverage, findIdReferences, lineHashes, storedCoverage } from "../src/core/flow-tests.ts";
import { parsePremise, storedItems } from "../src/core/flow.ts";
import { isTestPath } from "../src/core/verify-flags.ts";
import type { TestCase } from "../src/core/verify-results.ts";
import { readFlowState } from "../src/infra/flow.ts";
import { decideMode } from "../src/pack/docs.ts";

const doc = (...lines: string[]): string => lines.join("\n");

function design(over: { r2?: string; r3?: boolean } = {}): string {
  return doc(
    "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
    "# 受注入力 設計書 v0.2",
    "",
    "### 1-1. 目的",
    "",
    "1. 受注を登録し、締めた月の受注を守る",
    "",
    "### 1-4. 業務ルール",
    "",
    "| ID | ルール(〜のとき、〜する) | 確かめ方 |",
    "|---|---|---|",
    "| R-1 | 締めた月の受注は修正できない | 自動 |",
    `| R-2 | ${over.r2 ?? "数量が 0 以下のときは保存しない"} | 自動 |`,
    ...(over.r3 === true ? ["| R-3 | 数量が 1000 を超えるときは確認を出す | 自動 |"] : []),
    "",
    "| 例 | 入力・状況 | 期待する結果 |",
    "|---|---|---|",
    "| R-1 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |",
    "| R-2 例1 | 数量 0 | 保存しない |",
    "| R-2 例2 | 数量 1 | 保存する |",
    ...(over.r3 === true ? ["| R-3 例1 | 数量 1000 | 確認を出さない |", "| R-3 例2 | 数量 1001 | 確認を出す |"] : []),
    "",
    "### 1-5. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|",
    "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 |",
    "",
  );
}

const OLD_TESTS = [
  '  it("R-1 例1 締めた月の受注は修正できない", () => {',
  "    expect(save(closed)).toBe(false);",
  "  });",
  '  it("R-2 例1・例2 数量が 0 以下のときは保存しない", () => {',
  "    expect(save(zero)).toBe(false);",
  "  });",
  '  it("S-1 受注を登録する", () => {',
  "    expect(save(order)).toBe(true);",
  "  });",
];
const R3_TEST = ['  it("R-3 例1・例2 数量が 1000 を超えるときは確認を出す", () => {', "    expect(needsConfirm(1001)).toBe(true);", "  });"];

function testFile(over: { imports?: string; tests?: string[]; extra?: string[] } = {}): string {
  return doc(over.imports ?? 'import { save } from "../src/order.ts";', "", 'describe("受注入力", () => {', ...(over.tests ?? OLD_TESTS), ...(over.extra ?? []), "});", "");
}
const OLD_FILE = testFile();
const OLD_NAMES = ["受注入力 > R-1 例1 締めた月の受注は修正できない", "受注入力 > R-2 例1・例2 数量が 0 以下のときは保存しない", "受注入力 > S-1 受注を登録する"];
const R3_NAME = "受注入力 > R-3 例1・例2 数量が 1000 を超えるときは確認を出す";

describe("行ごとの指紋と、テストを足しただけかの判定 (純粋)", () => {
  it("lineHashes: 1 行に 8 桁。BOM と改行コードの違いは同じとみなす", () => {
    const hashes = lineHashes("a\nb\n");
    expect(hashes).toHaveLength(3);
    expect(hashes.every((h) => /^[0-9a-f]{8}$/.test(h))).toBe(true);
    expect(lineHashes("﻿a\r\nb\r\n")).toEqual(hashes);
    expect(lineHashes("a\nc\n")[1]).not.toBe(hashes[1]);
  });

  it("addedTestsOnly: 前の行がすべて順に残り、足したまとまりごとに新しい名前の行があるか空行だけなら true", () => {
    const before = lineHashes(OLD_FILE);
    const appended = testFile({ extra: R3_TEST });
    // 足した 3 行のうち 1 行目 (R-3 の名前) が新しい名前の行
    const r3Line = appended.split("\n").indexOf(R3_TEST[0]!) + 1;
    expect(addedTestsOnly(before, lineHashes(appended), new Set([r3Line]))).toBe(true);
    // 新しい名前の行が無いまとまり (前からあるテストの中に足した行かもしれない)
    expect(addedTestsOnly(before, lineHashes(appended), new Set())).toBe(false);
    // 空行だけを足した
    expect(addedTestsOnly(before, lineHashes(OLD_FILE.replace("  });\n", "  });\n\n")), new Set())).toBe(true);
    // 前からある行を書き換えた (import に名前を足した)・消した
    const reimported = testFile({ imports: 'import { needsConfirm, save } from "../src/order.ts";', extra: R3_TEST });
    expect(addedTestsOnly(before, lineHashes(reimported), new Set([reimported.split("\n").indexOf(R3_TEST[0]!) + 1]))).toBe(false);
    expect(addedTestsOnly(before, lineHashes(OLD_FILE.replace("    expect(save(zero)).toBe(false);\n", "")), new Set())).toBe(false);
    // 同じ中身
    expect(addedTestsOnly(before, before, new Set())).toBe(true);
  });
});

describe("前からある ID を確かめ直さない (keptSinceApproval)", () => {
  const oldPremise = parsePremise(design());
  const known = (p: ReturnType<typeof parsePremise>): Set<string> => new Set(p.items.map((i) => i.id));
  const oldCoverage = buildCoverage(oldPremise, findIdReferences("tests/受注入力.test.ts", OLD_FILE), known(oldPremise));
  const previous = {
    rows: storedCoverage(oldCoverage),
    files: [{ path: "tests/受注入力.test.ts", sha256: "a".repeat(64), lines: lineHashes(OLD_FILE) }],
    items: storedItems(oldPremise),
  };

  function input(text: string, premiseText: string, prev: DesignInput["previous"] = previous): DesignInput {
    const premise = parsePremise(premiseText);
    return {
      design: "docs/design/受注入力.md",
      stage: "tests",
      premise: "c".repeat(64),
      tests: "d".repeat(64),
      premiseApproval: { by: "山田", at: "2026-11-29T05:00:00Z" },
      testsApproval: null,
      previous: prev,
      coverage: buildCoverage(premise, findIdReferences("tests/受注入力.test.ts", text), known(premise)),
      files: [{ path: "tests/受注入力.test.ts", sha256: text === OLD_FILE ? "a".repeat(64) : "b".repeat(64), lines: lineHashes(text) }],
      items: storedItems(premise),
    };
  }
  const step = (cases: TestCase[]): StepView => ({
    status: cases.some((c) => c.status === "failed") ? "failed" : "passed",
    hasResults: true,
    failed: cases.filter((c) => c.status === "failed").length,
    cases: cases.filter((c) => isRelevantCase(c, isTestPath)),
    failedNames: cases.filter((c) => c.status === "failed").map((c) => c.name),
  });
  /** 前からある ID は実装済みなので通り、足した R-3 だけが落ちる */
  const results = step([...OLD_NAMES.map((name) => ({ name, status: "passed" as const })), { name: R3_NAME, status: "failed" }]);
  const verdicts = (text: string, premiseText: string, prev?: DesignInput["previous"]): Record<string, string> =>
    Object.fromEntries(buildDesignCheck(input(text, premiseText, prev), [results]).rows.map((r) => [r.id, r.verdict]));

  it("同じファイルの末尾に R-3 のテストを足しただけなら、前からある ID は = (前に承認したテストのまま)", () => {
    expect(verdicts(testFile({ extra: R3_TEST }), design({ r3: true }))).toEqual({ "R-1": "kept", "R-2": "kept", "S-1": "kept", "R-3": "red" });
  });

  it("新しいファイルに足したときも、前からあるファイルは同じなので =", () => {
    const premise = parsePremise(design({ r3: true }));
    const r3File = doc('import { needsConfirm } from "../src/order.ts";', ...R3_TEST, "");
    const check = buildDesignCheck(
      {
        ...input(OLD_FILE, design({ r3: true })),
        coverage: buildCoverage(
          premise,
          [...findIdReferences("tests/受注入力.test.ts", OLD_FILE), ...findIdReferences("tests/受注入力.r3.test.ts", r3File)],
          known(premise),
        ),
        files: [
          { path: "tests/受注入力.r3.test.ts", sha256: "e".repeat(64), lines: lineHashes(r3File) },
          { path: "tests/受注入力.test.ts", sha256: "a".repeat(64), lines: lineHashes(OLD_FILE) },
        ],
      },
      [results],
    );
    expect(Object.fromEntries(check.rows.map((r) => [r.id, r.verdict]))).toEqual({ "R-1": "kept", "R-2": "kept", "S-1": "kept", "R-3": "red" });
  });

  it("前からある行を書き換えた・前からあるテストの中に行を足したファイルは、そのファイルの ID を確かめ直す", () => {
    const reimported = testFile({ imports: 'import { needsConfirm, save } from "../src/order.ts";', extra: R3_TEST });
    expect(verdicts(reimported, design({ r3: true }))).toEqual({ "R-1": "green", "R-2": "green", "S-1": "green", "R-3": "red" });
    const tests = [...OLD_TESTS];
    tests.splice(2, 0, "    expect(save(closedAgain)).toBe(false);");
    expect(verdicts(testFile({ tests, extra: R3_TEST }), design({ r3: true }))["R-1"]).toBe("green");
  });

  it("前提を変えた ID は、テストが前のままでも確かめる (ほかの ID は =)", () => {
    expect(verdicts(OLD_FILE, design({ r2: "数量が 0 未満のときは保存しない" }))).toEqual({ "R-1": "kept", "R-2": "green", "S-1": "kept" });
  });

  it("0.35.0 までの承認 (行ごとの指紋と前提の行が無い) は、ファイルの中身が同じときだけ =", () => {
    const old = { rows: previous.rows, files: [{ path: "tests/受注入力.test.ts", sha256: "a".repeat(64) }] };
    expect(verdicts(OLD_FILE, design({ r3: true }), old)).toMatchObject({ "R-1": "kept", "S-1": "kept" });
    expect(verdicts(testFile({ extra: R3_TEST }), design({ r3: true }), old)).toMatchObject({ "R-1": "green", "R-3": "red" });
  });

  it("<flow> に載せる前提の変更: 増えた・変わった ID だけを書かせ、前に承認したテストは変えさせない", () => {
    const lines = describePremiseSinceTests({ added: ["R-3", "R-3 例1"], changed: ["R-2"], removed: [], scope: false });
    expect(lines[0]).toBe("前にテストを承認したときからの前提の変更: 増えた R-3, R-3 例1 / 変わった R-2。");
    expect(lines[1]).toContain("それ以外の ID の、前に承認したテスト・手順は変えません");
    expect(lines[1]).toContain("新しいファイルに書くか、前からあるファイルの末尾にテストだけを足します");
    expect(describePremiseSinceTests({ added: [], changed: [], removed: [], scope: true })).toEqual([
      "前にテストを承認したときから、業務ルール・場面・例の行は変わっていません (目的・やらないことだけが変わりました)。",
    ]);
  });
});

describe("どの段でも、設計書の表だけの changes.md は当てられる (checkStage)", () => {
  const docs = { dirs: ["docs/design", "docs/spec"], handoff: "docs/HANDOFF.md", rules: "docs/RULES.md" };
  const premiseChanges = ["docs/design/受注入力.md"];
  it("記録の段: 表だけなら段の内。仕様書と一緒でも、コード・テストと混ぜたら段の外", () => {
    expect(checkStage({ stage: "record", paths: premiseChanges, docs, premiseChanges }).outside).toEqual([]);
    const withSpec = checkStage({ stage: "record", paths: [...premiseChanges, "docs/spec/受注入力.md"], docs, premiseChanges });
    expect(withSpec.outside.map((o) => o.path)).toEqual(["docs/design/受注入力.md"]);
    const mixed = checkStage({ stage: "record", paths: [...premiseChanges, "src/order.ts"], docs, premiseChanges });
    expect(mixed.outside.map((o) => o.path)).toEqual(["src/order.ts", "docs/design/受注入力.md"]);
    const report = buildStageReport({ stage: "record", design: "docs/design/受注入力.md", check: mixed });
    expect(report).toContain("- docs/design/受注入力.md (設計書の業務ルール・場面 (承認した前提)。記録の段では変えずに、仕様書へ同じ ID のまま移します (仕様を足す・変えるときは、設計書だけの changes.md にします))");
    expect(report).toContain("ユーザーが業務ルール・場面を足す・変えるよう頼んだのなら、仕様書は変えずに設計書だけの changes.md にしてください。");
  });
  it("テスト・実装・完了の段: 表だけなら段の内。コード・テストと混ぜたものは前提の混在", () => {
    for (const stage of ["tests", "implement", "done"] as const) {
      expect(checkStage({ stage, paths: premiseChanges, docs, premiseChanges }), stage).toMatchObject({ outside: [], mixedPremise: [] });
    }
    expect(checkStage({ stage: "implement", paths: [...premiseChanges, "src/order.ts"], docs, premiseChanges }).mixedPremise.map((o) => o.path)).toEqual(["src/order.ts"]);
  });
});

describe("flow.json のテストの承認の行ごとの指紋と前提の行 (非信頼入力)", () => {
  it("形が合うときだけ読む。合わなければ無かったものとして扱い、承認そのものは残す", () => {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-add-state-"));
    mkdirSync(join(root, ".tazuna"));
    const tests = (over: Record<string, unknown>) => ({
      fingerprint: "a".repeat(64),
      approvedAt: "2026-11-29T05:00:00Z",
      by: "山田",
      premise: "b".repeat(64),
      files: [{ path: "tests/a.test.ts", sha256: "c".repeat(64), lines: ["0123abcd", "deadbeef"] }],
      rows: [{ id: "R-1", refs: ["tests/a.test.ts: R-1 a"] }],
      items: [{ id: "R-1", text: "a [確かめ方: 自動]" }],
      ...over,
    });
    const write = (t: Record<string, unknown>) =>
      writeFileSync(join(root, ".tazuna", "flow.json"), JSON.stringify({ format: 1, designs: { "docs/design/a.md": { premise: null, tests: t } } }));
    write(tests({}));
    const good = readFlowState(root).state.designs["docs/design/a.md"]?.tests;
    expect(good?.files[0]?.lines).toEqual(["0123abcd", "deadbeef"]);
    expect(good?.items).toEqual([{ id: "R-1", text: "a [確かめ方: 自動]" }]);
    write(tests({ files: [{ path: "tests/a.test.ts", sha256: "c".repeat(64), lines: ["xyz", 1] }], items: [{ id: 1, text: "a" }] }));
    const bad = readFlowState(root).state.designs["docs/design/a.md"]?.tests;
    expect(bad).toMatchObject({ fingerprint: "a".repeat(64), files: [{ path: "tests/a.test.ts", sha256: "c".repeat(64) }] });
    expect(bad?.files[0]?.lines).toBeUndefined();
    expect(bad?.items).toBeUndefined();
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("記録の段で R-3 を足す → 前提 → テスト (前からある ID は =) → 実装", () => {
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
    configHome = mkdtempSync(join(tmpdir(), "tazuna-flow-add-config-"));
    process.env["XDG_CONFIG_HOME"] = configHome;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });

  function git(root: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  }

  function project(): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-add-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, flow: { strictness: "standard" } }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), design());
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "order.ts"), "export const limit = 1;\n");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nout/\n");
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }

  async function apply(root: string, summary: string, ...files: Array<[path: string, body: string, op: "create" | "rewrite"]>): Promise<number> {
    const drop = mkdtempSync(join(tmpdir(), "tazuna-flow-add-drop-"));
    const file = join(drop, "changes.md");
    const sections = files.flatMap(([path, body, op]) => [`### FILE: ${path} (${op})`, "<<<<<<< CONTENT", ...body.replace(/\n$/, "").split("\n"), ">>>>>>> END", ""]);
    writeFileSync(file, doc("## CHANGES", "", summary, "", ...sections));
    return applyCommand([file, "--root", root, "--yes"]);
  }

  /** テストの手順: JUnit を書いて、失敗があれば終了コード 1 */
  function testStep(names: readonly string[], failed: readonly string[]): void {
    const xml =
      '<testsuite name="受注入力">' +
      names.map((n) => n.replace("受注入力 > ", "")).map((n) => (failed.some((f) => f.endsWith(n)) ? `<testcase name="${n}"><failure/></testcase>` : `<testcase name="${n}"/>`)).join("") +
      "</testsuite>";
    const code = `require('fs').mkdirSync('out',{recursive:true});require('fs').writeFileSync('out/junit.xml',${JSON.stringify(xml)});process.exit(${failed.length > 0 ? 1 : 0})`;
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "out/junit.xml" }] } }),
    );
  }
  const verifyOptions = (): VerifyOptions => ({ confirm: async () => true, clip: false, writeClipboard: () => ({ ok: true }) });
  const yes = (questions: string[] = []) => ({ confirm: async (q: string) => (questions.push(q), true), now: new Date("2026-11-29T06:00:00Z") });
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };

  it("表だけの changes.md を記録の段で当て、承認し直すと R-3 だけのテストの段。R-3 は落ち、前からある ID は確かめ直さずに承認できる", async () => {
    const root = project();
    // 前提 → テスト → 実装 → 記録の段まで
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "premise" });
    expect(await apply(root, "受注入力のテストを追加", ["tests/受注入力.test.ts", OLD_FILE, "create"])).toBe(0);
    testStep(OLD_NAMES, OLD_NAMES);
    await runVerify(root, root, verifyOptions());
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "tests" });
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(await apply(root, "受注の検証を実装", ["src/order.ts", "export const limit = 2;\n", "rewrite"])).toBe(0);
    testStep(OLD_NAMES, []);
    await runVerify(root, root, verifyOptions());
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "implemented" });
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(only(root).stage).toBe("record");

    // 記録の段のチャットで「R-3 を足して」と頼まれた AI の回答: 表とコードを混ぜたものは標準なら当てない
    output = [];
    expect(
      await apply(root, "R-3 を足す\n前提の変更: 数量の上限の確認を足す", ["docs/design/受注入力.md", design({ r3: true }), "rewrite"], ["src/order.ts", "export const limit = 3;\n", "rewrite"]),
    ).not.toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toBe("export const limit = 2;\n");
    // 表だけなら当てる。前提の段に戻り、どの段の設計書でも --mode design --design で設計書を直すパックを作れる
    expect(await apply(root, "R-3 を足す\n前提の変更: 数量の上限の確認を足す", ["docs/design/受注入力.md", design({ r3: true }), "rewrite"])).toBe(0);
    expect(only(root).stage).toBe("premise");
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") throw new Error("no docs");
    expect(decideMode(lookup.docs, { explicitMode: "design", designArg: "受注入力" })).toMatchObject({ decision: { mode: "design" } });

    // 前提を承認し直す (足した行に +)
    output = [];
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "premise" });
    const shownPremise = output.join("");
    expect(shownPremise).toContain("+ R-3");
    const tests = only(root);
    expect(tests).toMatchObject({ stage: "tests", testsState: "outdated" });
    expect(tests.premiseSinceTests).toEqual({ added: ["R-3", "R-3 例1", "R-3 例2"], changed: [], removed: [], scope: false });
    const block = renderFlowBlock(lookupFlowDesigns(root), "tests", tests, null);
    expect(block).toContain("前にテストを承認したときからの前提の変更: 増えた R-3, R-3 例1, R-3 例2。");
    // 0.35.0 以前のテストの承認 (前提の行が無い) なら、表の「足りない」で見てもらう
    const legacy = renderFlowBlock([{ ...tests, premiseSinceTests: null }], "tests", tests, null);
    expect(legacy).toContain("前にテストを承認したときからの前提の変更: 記録がありません (前の版で承認したテスト)。表で足りないとある ID と例のテスト・手順だけを書いてください。");

    // テストの段: R-3 のテストを前からあるファイルの末尾に足す (前からあるテストは変えない)
    const appended = testFile({ extra: R3_TEST });
    expect(await apply(root, "R-3 のテストを追加\nID: R-3", ["tests/受注入力.test.ts", appended, "rewrite"])).toBe(0);
    testStep([...OLD_NAMES, R3_NAME], [R3_NAME]);
    await runVerify(root, root, verifyOptions());
    const judged = toDesignInput(only(root));
    expect(judged.previous?.items).toBeDefined();
    expect(judged.previous?.files[0]?.lines).toBeDefined();
    output = [];
    const questions: string[] = [];
    expect(await runFlowNext(root, undefined, yes(questions))).toMatchObject({ kind: "approved", what: "tests" });
    const shownTests = output.join("");
    expect(shownTests).toContain("前提の変更 (前回の承認から): 増えた R-3, R-3 例1, R-3 例2。ほかの ID は前に承認したテストのままのはずです (= の印)");
    expect(shownTests).not.toContain("今の振る舞いを守るテスト");
    expect(questions.join("\n")).not.toContain("今の振る舞いを守る");
    const state = readFlowState(root).state.designs["docs/design/受注入力.md"];
    expect(state?.tests?.redCheck).toMatchObject({ red: ["R-3"], green: [] });
    expect(state?.tests?.items?.map((i) => i.id)).toContain("R-3 例2");
    expect(state?.tests?.files[0]?.lines?.length).toBe(appended.split("\n").length);
    expect(only(root).stage).toBe("implement");
  });

  it("前提を変えた ID のテストを直さずに承認し直そうとすると、テストが前のままだと知らせる", async () => {
    const root = project();
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "premise" });
    expect(await apply(root, "受注入力のテストを追加", ["tests/受注入力.test.ts", OLD_FILE, "create"])).toBe(0);
    testStep(OLD_NAMES, OLD_NAMES);
    await runVerify(root, root, verifyOptions());
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "tests" });
    expect(await apply(root, "R-2 の境目を変える\n前提の変更: 0 は保存できるようにする", ["docs/design/受注入力.md", design({ r2: "数量が 0 未満のときは保存しない" }), "rewrite"])).toBe(0);
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "premise" });
    const d = only(root);
    expect(d.premiseSinceTests?.changed).toEqual(["R-2"]);
    expect(d.coverage.problems.map((p) => p.message)).toContain(
      "R-2 は前提が変わりましたが、テスト・手順が前に承認したときのままです (変えた前提に合わせて直すか、直さなくてよい理由を AI に確かめます)",
    );
  });

  function lookupFlowDesigns(root: string): FlowDesign[] {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") throw new Error("no docs");
    return lookup.designs;
  }
});
