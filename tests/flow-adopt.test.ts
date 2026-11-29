/**
 * 開発の流れの段階 4 (v0.39.0): 途中からの導入。設計書の業務ルール・場面の「区分」(新規 / 変更 / 現状) を読み、
 * 区分が現状の ID (今の振る舞いを変えずに守るもの) のテストは、テストの段でも今のコードで通るのを正しいとする。
 * pack --adopt で設計書を開発の流れに乗せ、tazuna flow adopt で今の状態と勧める順を出す
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeAdoption,
  flowCommand,
  flowTrailerLines,
  lookupFlow,
  redCheckOf,
  renderFlowBlock,
  runFlowNext,
  type AdoptionState,
  type FlowDesign,
} from "../src/commands/flow.ts";
import { runVerify, verifySucceeded, type VerifyOptions } from "../src/commands/verify.ts";
import { describeVerifyTitle } from "../src/commands/watch.ts";
import {
  buildFlowVerify,
  buildRedCheckText,
  describeFlowVerify,
  isRelevantCase,
  stageFailureNote,
  summarizeFlow,
  type DesignInput,
  type StepView,
} from "../src/core/flow-results.ts";
import { buildCoverage, findIdReferences } from "../src/core/flow-tests.ts";
import { countPremise, describeCounts, itemText, parsePremise, premiseFingerprint } from "../src/core/flow.ts";
import { isTestPath } from "../src/core/verify-flags.ts";
import type { TestCase } from "../src/core/verify-results.ts";
import { DEFAULT_DOCS_CONFIG } from "../src/pack/assets/docTemplates.ts";
import { FLOW_SECTIONS, renderBuiltinProcedure } from "../src/pack/assets/procedure.ts";
import { decideMode, resolveDocs, type DocsDeps } from "../src/pack/docs.ts";
import { readFlowState } from "../src/infra/flow.ts";

const doc = (...lines: string[]): string => lines.join("\n");

/** 改修の設計書: R-1・S-1 は今の振る舞い (現状)、R-2 はこれから作る (新規) */
function design(origins: { r1?: string; r2?: string; s1?: string } = {}): string {
  return doc(
    "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
    "# 受注入力 設計書 v0.3",
    "",
    "### 1-1. 目的",
    "",
    "1. 締めた月の受注を守る",
    "",
    "### 1-4. 業務ルール",
    "",
    "| ID | 区分 | ルール(〜のとき、〜する) | 確かめ方 |",
    "|---|---|---|---|",
    `| R-1 | ${origins.r1 ?? "現状"} | 数量が 0 以下のときは保存しない | 自動 |`,
    `| R-2 | ${origins.r2 ?? "新規"} | 締めた月の受注は修正できない | 自動 |`,
    "",
    "| 例 | 入力・状況 | 期待する結果 |",
    "|---|---|---|",
    "| R-1 例1 | 数量 0 | 保存しない |",
    "| R-2 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |",
    "",
    "### 1-5. 操作の場面",
    "",
    "| ID | 区分 | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|---|",
    `| S-1 | ${origins.s1 ?? "現状"} | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 |`,
    "",
  );
}

/** 現状の ID のテスト (今のコードで通る) と、新規の ID のテスト (今のコードで落ちる) は別のファイル */
const AS_IS_TESTS = doc(
  'describe("受注入力 (現状)", () => {',
  '  it("R-1 例1 数量が 0 以下のときは保存しない", () => {});',
  '  it("S-1 受注を登録する", () => {});',
  "});",
  "",
);
const NEW_TESTS = doc('describe("受注入力", () => {', '  it("R-2 例1 締めた月の受注は修正できない", () => {});', "});", "");

describe("区分の列 (parsePremise)", () => {
  it("現状・変更・新規 (追加) を読み、表示の先頭に付ける。区分は業務ルールの文に数えない", () => {
    const p = parsePremise(design({ r2: "変更" }));
    expect(p.items.map((i) => [i.id, i.origin])).toEqual([
      ["R-1", "as-is"],
      ["R-2", "change"],
      ["S-1", "as-is"],
    ]);
    expect(itemText(p.items[0]!)).toBe("(現状) 数量が 0 以下のときは保存しない");
    expect(itemText(p.items[2]!)).toBe("(現状) 場面: 受注を登録する / 前提: 得意先がある / 操作: 数量 3 で保存 / 期待する結果: 一覧に 1 行増える");
    expect(p.problems).toEqual([]);
    expect(parsePremise(design({ r2: "**追加**" })).items[1]?.origin).toBe("new");
    expect(describeCounts(countPremise(p))).toBe("業務ルール 2 / 場面 1 / 例 2。うち現状 (今の振る舞いを守る) 2。確かめ方: 自動 3");
  });

  it("区分を変えると前提の指紋が変わる (人が承認し直す)。読めない区分は警告して新規と同じ扱い", () => {
    expect(premiseFingerprint(parsePremise(design()))).not.toBe(premiseFingerprint(parsePremise(design({ r1: "新規" }))));
    const odd = parsePremise(design({ r1: "既存" }));
    expect(odd.items[0]?.origin).toBeNull();
    expect(odd.problems.map((x) => x.message)).toEqual([expect.stringContaining("R-1 (12 行目) の区分「既存」が読めません")]);
    const blank = parsePremise(design({ r1: "" }));
    expect(blank.items[0]?.origin).toBeNull();
    expect(blank.problems).toEqual([]);
  });

  it("区分の列の無い設計書は今までと同じ (表示に区分を付けない)", () => {
    const p = parsePremise(
      doc("| ID | ルール | 確かめ方 |", "|---|---|---|", "| R-1 | 数量が 0 以下のときは保存しない | 自動 |", ""),
    );
    expect(p.items[0]?.origin).toBeNull();
    expect(itemText(p.items[0]!)).toBe("数量が 0 以下のときは保存しない");
    expect(describeCounts(countPremise(p))).toBe("業務ルール 1 / 場面 0。確かめ方: 自動 1");
  });
});

const premise = parsePremise(design());
const coverage = buildCoverage(
  premise,
  [...findIdReferences("tests/受注入力.現状.test.ts", AS_IS_TESTS), ...findIdReferences("tests/受注入力.test.ts", NEW_TESTS)],
  new Set(["R-1", "R-2", "S-1"]),
);
const input = (stage: DesignInput["stage"]): DesignInput => ({
  design: "docs/design/受注入力.md",
  stage,
  premise: "c".repeat(64),
  tests: "d".repeat(64),
  premiseApproval: { by: "山田", at: "2026-11-29T05:00:00Z" },
  testsApproval: stage === "tests" ? null : { by: "山田", at: "2026-11-29T05:10:00Z" },
  previous: null,
  coverage,
  files: [],
});
const step = (cases: TestCase[]): StepView => ({
  status: cases.some((c) => c.status === "failed") ? "failed" : "passed",
  hasResults: true,
  failed: cases.filter((c) => c.status === "failed").length,
  cases: cases.filter((c) => isRelevantCase(c, isTestPath)),
  failedNames: cases.filter((c) => c.status === "failed").map((c) => c.name),
});
const tc = (name: string, status: TestCase["status"]): TestCase => ({ name, status });

describe("現状の ID の判定 (buildFlowVerify)", () => {
  it("テストの段: 現状の ID は通るのが正しい (pinned)。新規の ID が落ちれば正しい失敗", () => {
    const record = buildFlowVerify(
      [input("tests")],
      [step([tc("R-1 例1 数量が 0 以下のときは保存しない", "passed"), tc("S-1 受注を登録する", "passed"), tc("R-2 例1 締めた月の受注は修正できない", "failed")])],
      [],
    );
    expect(record.designs[0]?.rows.map((r) => [r.id, r.verdict, r.asIs ?? false])).toEqual([
      ["R-1", "pinned", true],
      ["R-2", "red", false],
      ["S-1", "pinned", true],
    ]);
    expect(record.expectedRed).toBe(true);
    expect(summarizeFlow(record)).toMatchObject({ mode: "tests", checked: 1, red: 1, asIs: 2, pinned: ["R-1", "S-1"], misread: [], green: [], none: [] });
    expect(buildRedCheckText(record)).toBeNull();
    expect(describeFlowVerify(record)).toContain("  ✓ R-1  今のコードで通る (1 件。区分が現状: 今の振る舞いを固定した)");
    expect(describeFlowVerify(record)[0]).toContain("区分が現状の ID のテストが通るかを確かめました");
    expect(stageFailureNote(record)).toContain("区分が現状の ID のテストは今のコードで通るのが正しい状態です");
  });

  it("テストの段: 現状の ID のテストが落ちたら読み違い (misread)。正しい失敗にせず、ID に結びつかない失敗にも数えない", () => {
    const record = buildFlowVerify(
      [input("tests")],
      [step([tc("R-1 例1 数量が 0 以下のときは保存しない", "failed"), tc("S-1 受注を登録する", "passed"), tc("R-2 例1 締めた月の受注は修正できない", "failed")])],
      [],
    );
    expect(record.designs[0]?.rows.find((r) => r.id === "R-1")?.verdict).toBe("misread");
    expect(record.expectedRed).toBe(false);
    expect(record.unexpected.count).toBe(0);
    expect(summarizeFlow(record)).toMatchObject({ misread: ["R-1"], pinned: ["S-1"], red: 1 });
    const note = stageFailureNote(record) ?? "";
    expect(note).toContain("区分が現状 (今の振る舞いを変えずに守る) の ID のテストが、今のコードで落ちています: R-1");
    expect(note).toContain("どの ID のどこが違うかを答えてください");
    expect(describeFlowVerify(record)).toContain("  ✗ R-1  今のコードで落ちる (1 件のうち 1 件。区分が現状なので通るはず: テストか前提の読み違い)");
  });

  it("結果に名前の無い現状の ID は見直しの依頼に入れる (落ちなかったとは書かない)", () => {
    const record = buildFlowVerify([input("tests")], [step([tc("S-1 受注を登録する", "passed"), tc("R-2 例1 締めた月の受注は修正できない", "failed")])], []);
    const text = buildRedCheckText(record) ?? "";
    expect(text).toContain("次の ID (区分が現状: 今の振る舞いを守るもの) のテストの結果がありません");
    expect(text).toContain("- R-1 (自動)");
    expect(text).not.toContain("今のコードで落ちませんでした");
  });

  it("実装の段: 現状の ID も今までどおり通れば ok", () => {
    const record = buildFlowVerify(
      [input("implement")],
      [step([tc("R-1 例1 数量が 0 以下のときは保存しない", "passed"), tc("S-1 受注を登録する", "passed"), tc("R-2 例1 締めた月の受注は修正できない", "passed")])],
      [],
    );
    expect(record.designs[0]?.rows.map((r) => r.verdict)).toEqual(["ok", "ok", "ok"]);
  });

  it("承認に残す結果は、今の設計書の区分で分ける (red の分母に現状を入れない)", () => {
    const record = buildFlowVerify(
      [input("tests")],
      [step([tc("R-1 例1 数量が 0 以下のときは保存しない", "passed"), tc("S-1 受注を登録する", "passed"), tc("R-2 例1 締めた月の受注は修正できない", "failed")])],
      [],
    );
    const found = { report: "r1", check: record.designs[0]! };
    expect(redCheckOf(found, ["R-1", "R-2", "S-1"], new Set(["R-1", "S-1"]))).toEqual({
      report: "r1",
      checked: ["R-2"],
      red: ["R-2"],
      green: [],
      none: [],
      blocked: [],
      asIs: ["R-1", "S-1"],
      pinned: ["R-1", "S-1"],
      misread: [],
    });
    // 区分を新規に戻した設計書では、前の記録の「通る」は今のコードで通る (要確認) として読む
    expect(redCheckOf(found, ["R-1", "R-2", "S-1"], new Set())).toMatchObject({ checked: ["R-1", "R-2", "S-1"], green: ["R-1", "S-1"], red: ["R-2"] });
  });

  it("watch の v のタイトル: 現状の ID だけなら通るのが正しい", () => {
    const base = { mode: "tests" as const, red: 0, checked: 0, green: [], none: [], expectedRed: false };
    expect(describeVerifyTitle({ kind: "passed", flow: { ...base, asIs: 3, pinned: ["R-1", "R-2", "S-1"] } })).toBe("✓ 現状のテストが今のコードで通る (n で承認) 3/3");
    expect(describeVerifyTitle({ kind: "failed", flow: { ...base, red: 1, checked: 1, expectedRed: true, asIs: 2, pinned: ["R-1", "S-1"] } })).toBe(
      "✓ テストが今のコードで落ちる (n で承認) 1/1",
    );
  });
});

describe("手順文と <flow> (pack --adopt)", () => {
  it("adopt の節は設計書だけを出させ、区分の付け方を書く。手順文の本文にも区分の説明がある", () => {
    const text = renderBuiltinProcedure("design", { docs: true, flow: "adopt" });
    expect(text).toContain("## 開発の流れ(途中から入れる)");
    expect(text).toContain(FLOW_SECTIONS.adopt.trim().split("\n")[0] ?? "x");
    expect(text).toContain("区分はすべて「現状」にします");
    expect(text).toContain("2 つの表の「区分」の列には");
    expect(renderBuiltinProcedure("tests", { docs: true })).toContain("区分が「現状」の ID のテストは、今のコードを読んで、今のコードで通るように書いてください");
  });

  it("decideMode: ID の無い設計書は開発の流れに乗せる design、無い名前は今の振る舞いを守る設計書を作る。ID のある設計書は断る", () => {
    const root = resolve("/work/repo");
    const files = new Map([
      [join(root, "docs/design/売上集計.md"), "<!-- slnmix design: status=ready blocking=0 deferred=0 -->\n# 売上集計\n"],
      [join(root, "docs/design/受注入力.md"), design()],
    ]);
    const deps: DocsDeps = {
      readTextFile: (p) => files.get(resolve(p)),
      listFileNames: (dir) => {
        const names = [...files.keys()].filter((k) => resolve(k, "..") === resolve(dir)).map((k) => k.slice(resolve(dir).length + 1));
        return names.length === 0 ? undefined : names;
      },
    };
    const docs = resolveDocs(root, { ...DEFAULT_DOCS_CONFIG }, deps);
    const existing = decideMode(docs, { explicitMode: "design", designArg: "売上集計", adopt: true });
    expect(existing).toMatchObject({ kind: "decided", decision: { mode: "design", currentDesign: { relativePath: "docs/design/売上集計.md" } } });
    expect(existing.kind === "decided" && existing.decision.defaultTask).toContain("開発の流れに乗せる");
    const fresh = decideMode(docs, { explicitMode: "design", designArg: "出荷", adopt: true });
    expect(fresh).toMatchObject({ kind: "decided", decision: { mode: "design", newDesignPath: "docs/design/出荷.md" } });
    expect(fresh.kind === "decided" && fresh.decision.defaultTask).toContain("今の振る舞いを守る設計書を作る");
    const inFlow = docs.design.find((d) => d.relativePath === "docs/design/受注入力.md");
    if (inFlow !== undefined) inFlow.stage = "tests";
    const refused = decideMode(docs, { explicitMode: "design", designArg: "受注入力", adopt: true });
    expect(refused.kind === "error" && refused.message).toContain("すでに業務ルール・場面の ID があり");
  });

  it("describeAdoption: 検証の手順が無ければ先に書くよう勧め、ID の無い設計書ごとに --adopt を示す", () => {
    const state: AdoptionState = {
      designDir: "docs/design",
      inFlow: [{ name: "受注入力.md", stage: "実装" }],
      outside: [
        { name: "売上集計.md", status: "ready" },
        { name: "メモ.md", status: null },
      ],
      specDir: "docs/spec",
      specs: [{ name: "受注入力.md", ids: 4 }],
      rules: null,
      verify: { steps: 0, tests: false, coverage: false, configPath: "/home/u/.config/tazuna/config.json", error: null },
      strictness: "record",
    };
    const lines = describeAdoption(state);
    expect(lines).toContain("  設計書 (docs/design/): 3 (業務ルール・場面の ID あり 1・なし 2)");
    expect(lines).toContain("    ID なし: 売上集計.md (ready)");
    expect(lines).toContain("  決まり: なし (記録の段で AI が作ります)");
    expect(lines.find((l) => l.startsWith("  1. "))).toContain("PC ごとの設定 (/home/u/.config/tazuna/config.json) の verify に書きます");
    expect(lines.find((l) => l.startsWith("  2. "))).toContain("2〜4 週間は厳しさ「記録」のまま");
    expect(lines).toContain("     tazuna pack --adopt 売上集計");
    expect(lines.join("\n")).not.toContain("--adopt メモ");
    const ready = describeAdoption({ ...state, verify: { ...state.verify, steps: 1, tests: true }, strictness: "standard" });
    expect(ready.find((l) => l.startsWith("  1. "))).toContain("作りかけ・改修中の設計書から");
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("区分が現状の ID と tazuna verify・flow next", () => {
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
    configHome = mkdtempSync(join(tmpdir(), "tazuna-flow-adopt-config-"));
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
  function project(designText: string, config: Record<string, unknown> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-adopt-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, ...config }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), designText);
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
  function writeTests(root: string, files: Record<string, string>): void {
    mkdirSync(join(root, "tests"), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, "tests", name), text);
  }
  function testStep(cases: Array<[string, "passed" | "failed"]>): void {
    const xml =
      '<testsuite name="受注入力">' +
      cases.map(([n, s]) => (s === "failed" ? `<testcase name="${n}"><failure/></testcase>` : `<testcase name="${n}"/>`)).join("") +
      "</testsuite>";
    const code = `require('fs').mkdirSync('out',{recursive:true});require('fs').writeFileSync('out/junit.xml',${JSON.stringify(xml)});process.exit(${cases.some(([, s]) => s === "failed") ? 1 : 0})`;
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "out/junit.xml" }] } }),
    );
  }
  function options(): VerifyOptions & { clipboard: string[] } {
    const clipboard: string[] = [];
    return {
      confirm: async () => true,
      clip: true,
      writeClipboard: (t) => {
        clipboard.push(t);
        return { ok: true };
      },
      clipboard,
    };
  }
  const approve = (questions: string[] = []) => ({
    confirm: async (q: string) => (questions.push(q), true),
    now: new Date("2026-11-29T05:30:00Z"),
  });
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };

  it("改修: 現状の ID が通り新規の ID が落ちれば正しい。承認し、コミットの行に red と pinned を分けて残す", async () => {
    const root = project(design(), { flow: { strictness: "standard" } });
    expect(await runFlowNext(root, undefined, approve())).toMatchObject({ kind: "approved", what: "premise" });
    writeTests(root, { "受注入力.現状.test.ts": AS_IS_TESTS, "受注入力.test.ts": NEW_TESTS });
    testStep([
      ["R-1 例1 数量が 0 以下のときは保存しない", "passed"],
      ["S-1 受注を登録する", "passed"],
      ["R-2 例1 締めた月の受注は修正できない", "failed"],
    ]);
    output = [];
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "failed", copied: null });
    expect(result.flow).toMatchObject({ red: 1, checked: 1, asIs: 2, pinned: ["R-1", "S-1"], expectedRed: true });
    expect(verifySucceeded(result)).toBe(true);
    expect(output.join("")).toContain("✓ テストの段: 新しいテストが今のコードで落ちることを確かめました (落ちた ID 1 / 1、区分が現状の ID が通る 2 / 2)");

    output = [];
    expect(await runFlowNext(root, undefined, approve())).toMatchObject({ kind: "approved", what: "tests" });
    const shown = output.join("");
    expect(shown).toContain("今のコードで: ✓ 今のコードで通る (1 件。区分が現状: 今の振る舞いを固定した)");
    expect(shown).toContain("✓ 新しいテストが今のコードで落ちることを確かめ済みです (落ちた ID 1 / 1、区分が現状の ID が通る 2 / 2");
    const stored = readFlowState(root).state.designs["docs/design/受注入力.md"]?.tests?.redCheck;
    expect(stored).toMatchObject({ checked: ["R-2"], red: ["R-2"], asIs: ["R-1", "S-1"], pinned: ["R-1", "S-1"], misread: [] });
    const d = only(root);
    expect(flowTrailerLines(root)).toEqual([
      `Tazuna-Flow: 受注入力 stage=implement premise=${d.fingerprint.slice(0, 12)} tests=${d.testsFingerprint.slice(0, 12)} red=1/1 pinned=2/2`,
    ]);
  });

  it("現状の ID のテストが落ちたら、失敗の文面に読み違いの見直しを足し、標準ではテストを承認しない", async () => {
    const root = project(design(), { flow: { strictness: "standard" } });
    await runFlowNext(root, undefined, approve());
    writeTests(root, { "受注入力.現状.test.ts": AS_IS_TESTS, "受注入力.test.ts": NEW_TESTS });
    testStep([
      ["R-1 例1 数量が 0 以下のときは保存しない", "failed"],
      ["S-1 受注を登録する", "passed"],
      ["R-2 例1 締めた月の受注は修正できない", "failed"],
    ]);
    output = [];
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "failed", copied: "failure" });
    expect(verifySucceeded(result)).toBe(false);
    expect(output.join("")).toContain("✗ テストの段: 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで落ちました (R-1)");
    expect(o.clipboard[0]).toContain("区分が現状 (今の振る舞いを変えずに守る) の ID のテストが、今のコードで落ちています: R-1");
    // テストの段では「期待値を今の動きに合わせず実装を直す」の依頼を出さない (現状のテストは今のコードに合わせて直すことがある)
    expect(o.clipboard[0]).toContain("テストの段です。直し方は、下の「今の段」の注意に従ってください。");
    expect(o.clipboard[0]).not.toContain("期待値を今の動きに合わせる");
    const refused = await runFlowNext(root, undefined, approve());
    expect(refused.kind === "error" && refused.message).toContain("区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで落ちています: R-1");
  });

  it("今の振る舞いを守るだけの設計書 (すべて現状): テストが通れば検証は成功し、承認してコミットに pinned だけを残す", async () => {
    const root = project(design({ r2: "現状" }));
    await runFlowNext(root, undefined, approve());
    writeTests(root, { "受注入力.現状.test.ts": doc(AS_IS_TESTS, NEW_TESTS) });
    testStep([
      ["R-1 例1 数量が 0 以下のときは保存しない", "passed"],
      ["S-1 受注を登録する", "passed"],
      ["R-2 例1 締めた月の受注は修正できない", "passed"],
    ]);
    output = [];
    const result = await runVerify(root, root, options());
    expect(result.kind).toBe("passed");
    expect(verifySucceeded(result)).toBe(true);
    expect(output.join("")).toContain("✓ テストの段: 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで通ることを確かめました (3 / 3)");
    output = [];
    const questions: string[] = [];
    expect(await runFlowNext(root, undefined, approve(questions))).toMatchObject({ kind: "approved", what: "tests" });
    expect(output.join("")).toContain("✓ 区分が現状 (今の振る舞いを守る) の ID のテストが、今のコードで通ることを確かめ済みです (3 / 3");
    expect(questions).toEqual(["受注入力.md のテストを承認して、実装に進めますか?"]);
    expect(flowTrailerLines(root)[0]).toMatch(/ pinned=3\/3$/);
    expect(flowTrailerLines(root)[0]).not.toContain("red=");
  });

  it("<flow> に区分の列と、現状の ID のテストの書き方を載せる。flow adopt は今の状態を出す", async () => {
    const root = project(design());
    await runFlowNext(root, undefined, approve());
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") throw new Error("no docs");
    const block = renderFlowBlock(lookup.designs, "tests", lookup.designs[0] ?? null);
    expect(block).toContain("| ID | 区分 | 確かめ方 | テスト・手順 |");
    expect(block).toContain("| R-1 | 現状 | 自動 |");
    expect(block).toContain("| R-1 例1 | | 数量 0 → 保存しない |");
    expect(block).toContain("区分が現状の ID (R-1, S-1) は、今の振る舞いを変えずに守るものです");

    writeFileSync(join(root, "docs", "design", "売上集計.md"), "<!-- slnmix design: status=ready blocking=0 deferred=0 -->\n# 売上集計\n");
    output = [];
    expect(await flowCommand(["adopt", "--root", root])).toBe(0);
    const shown = output.join("");
    expect(shown).toContain("途中から開発の流れに入れる (tazuna flow adopt)");
    expect(shown).toContain("ID あり: 受注入力.md (テストの段)");
    expect(shown).toContain("tazuna pack --adopt 売上集計");
  });
});
