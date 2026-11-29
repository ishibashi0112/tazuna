/**
 * 開発の流れの段階 2b (v0.33.0): tazuna verify のテストの結果を業務ルール・場面の ID ごとにまとめる。
 * テストの段では新しいテストが今のコードで落ちること、実装の段では通ることを確かめ、テストの承認・コミットの行・
 * 検証レポートに残す
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import { flowTrailerLines, lookupFlow, runFlowNext, toDesignInput, type FlowDesign } from "../src/commands/flow.ts";
import { runVerify, verifySucceeded, type VerifyOptions } from "../src/commands/verify.ts";
import { describeVerifyTitle } from "../src/commands/watch.ts";
import {
  buildDesignCheck,
  buildFlowReportSection,
  buildFlowVerify,
  buildRedCheckText,
  describeFlowVerify,
  flowSuccessLines,
  isRelevantCase,
  stageFailureNote,
  summarizeFlow,
  type DesignInput,
  type StepView,
} from "../src/core/flow-results.ts";
import { buildCoverage, caseIdsInName, findIdReferences, idsInName, storedCoverage } from "../src/core/flow-tests.ts";
import { parsePremise } from "../src/core/flow.ts";
import { isTestPath } from "../src/core/verify-flags.ts";
import { parseTestResults, type TestCase } from "../src/core/verify-results.ts";
import { verifiedTrailer, matchVerifyRecord } from "../src/core/verify-report.ts";
import { readFlowState } from "../src/infra/flow.ts";
import { latestVerifyRecord } from "../src/infra/verify.ts";

const doc = (...lines: string[]): string => lines.join("\n");

function design(examples: string[] = []): string {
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
    "| R-2 | 数量が 0 以下のときは保存しない | 自動 |",
    "",
    ...(examples.length === 0 ? [] : ["| 例 | 入力・状況 | 期待する結果 |", "|---|---|---|", ...examples, ""]),
    "### 1-5. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|",
    "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 + DB(verify.md) |",
    "| S-2 | 締めた月の受注を直す | 3 月分を締めた | 数量を変えて保存 | 「締め済み」と出る | 手動(メッセージの文言) |",
    "",
  );
}

const TEST_FILE = doc(
  'import { validate } from "../src/order.ts";',
  'describe("受注入力", () => {',
  '  it("R-1 締めた月の受注は修正できない", () => {});',
  '  it("R-2 数量が 0 以下のときは保存しない", () => {});',
  '  it("S-1 受注を登録する", () => {});',
  "});",
  "",
);
const VERIFY_FILE = doc("# 受注の登録", "", "## S-1 受注を登録する", "", "```sql", "select 1;", "```", "");
/** 例のある設計書 (厳しさが標準のときは例が要る) と、例ごとのテスト */
const EXAMPLES = ["| R-1 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |", "| R-2 例1 | 数量 0 | 保存しない |", "| R-2 例2 | 数量 1 | 保存する |"];
const EXAMPLE_TEST_FILE = doc(
  'import { validate } from "../src/order.ts";',
  'describe("受注入力", () => {',
  '  it("R-1 例1 締めた月の受注は修正できない", () => {});',
  '  it("R-2 例1・例2 数量が 0 以下のときは保存しない", () => {});',
  '  it("S-1 受注を登録する", () => {});',
  "});",
  "",
);

const premise = parsePremise(design());
const coverage = buildCoverage(
  premise,
  [...findIdReferences("tests/受注入力.test.ts", TEST_FILE), ...findIdReferences("checks/受注.verify.md", VERIFY_FILE)],
  new Set(["R-1", "R-2", "S-1", "S-2"]),
);
const files = [
  { path: "checks/受注.verify.md", sha256: "a".repeat(64) },
  { path: "tests/受注入力.test.ts", sha256: "b".repeat(64) },
];

function input(stage: DesignInput["stage"], previous: DesignInput["previous"] = null): DesignInput {
  return {
    design: "docs/design/受注入力.md",
    stage,
    premise: "c".repeat(64),
    tests: "d".repeat(64),
    premiseApproval: { by: "山田", at: "2026-11-29T05:00:00Z" },
    testsApproval: stage === "tests" ? null : { by: "山田", at: "2026-11-29T05:10:00Z" },
    previous,
    coverage,
    files,
  };
}

const step = (cases: TestCase[], over: Partial<StepView> = {}): StepView => ({
  status: cases.some((c) => c.status === "failed") ? "failed" : "passed",
  hasResults: true,
  failed: cases.filter((c) => c.status === "failed").length,
  cases: cases.filter((c) => isRelevantCase(c, isTestPath)),
  failedNames: cases.filter((c) => c.status === "failed").map((c) => c.name),
  ...over,
});
const passed = (name: string): TestCase => ({ name, status: "passed" });
const failed = (name: string): TestCase => ({ name, status: "failed" });
const verdicts = (rows: ReadonlyArray<{ id: string; verdict: string }>): Record<string, string> =>
  Object.fromEntries(rows.map((r) => [r.id, r.verdict]));

describe("結果の名前から ID を拾う (idsInName)", () => {
  it("テストのファイルと同じ書き方。末尾の ID・S3_R2_ の並び・全角も拾い、定数と小数は拾わない", () => {
    expect(idsInName("受注入力 > R-1 締めた月の受注は修正できない")).toEqual(["R-1"]);
    expect(idsInName("OrderTests > S3_R2_締めた月は直せない")).toEqual(["S-3", "R-2"]);
    expect(idsInName("締めた月を守る S-3")).toEqual(["S-3"]);
    expect(idsInName("Ｓ－４ 全角")).toEqual(["S-4"]);
    expect(idsInName("S3_BUCKET を読む")).toEqual([]);
    expect(idsInName("率は S-1.5")).toEqual([]);
  });

  it("入れ子のスイートは、テストの名前に近い方の ID を使う (caseIdsInName。v0.39.0)", () => {
    // describe「S-1 〜 S-3」の中の S-2 のテストは S-2 のもの (S-1・S-3 の失敗に数えない)
    expect(caseIdsInName("S-1 〜 S-3 今の検証の場面 > S-2 削除済みの得意先と商品")).toEqual(["S-2"]);
    // テストの名前に ID が無ければ、囲むスイートの ID
    expect(caseIdsInName("R-2 上限 > 超えると落ちる")).toEqual(["R-2"]);
    expect(caseIdsInName("受注 > R-1 数量 > 例2 0 は受け付けない")).toEqual(["R-1"]);
    expect(caseIdsInName("OrderTests > S3_R2_締めた月は直せない")).toEqual(["S-3", "R-2"]);
    expect(caseIdsInName("ID のないテスト")).toEqual([]);
  });

  it("node --test の JUnit: describe の名前をつなぎ、ファイルの読み込みの失敗 (ファイルのパスの名前) も残す", () => {
    const xml = doc(
      '<?xml version="1.0" encoding="utf-8"?>',
      "<testsuites>",
      '\t<testcase name="tests/受注入力.test.ts" time="0.04" classname="test" failure="test failed"><failure type="testCodeFailure" message="test failed"/></testcase>',
      '\t<testsuite name="R-2 上限" tests="2" failures="1">',
      '\t\t<testcase name="ちょうどは通る" classname="test"/>',
      '\t\t<testcase name="超えると落ちる" classname="test"><failure message="x"/></testcase>',
      "\t</testsuite>",
      '\t<testcase name="ID のないテスト" classname="test"/>',
      "</testsuites>",
    );
    const parsed = parseTestResults(xml);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.counts.cases).toEqual([
      { name: "tests/受注入力.test.ts", status: "failed" },
      { name: "test > ID のないテスト", status: "passed" },
      { name: "R-2 上限 > test > ちょうどは通る", status: "passed" },
      { name: "R-2 上限 > test > 超えると落ちる", status: "failed" },
    ]);
    expect((parsed.counts.cases ?? []).filter((c) => isRelevantCase(c, isTestPath)).map((c) => c.name)).toEqual([
      "tests/受注入力.test.ts",
      "R-2 上限 > test > ちょうどは通る",
      "R-2 上限 > test > 超えると落ちる",
    ]);
  });
});

describe("ID ごとの判定 (buildFlowVerify)", () => {
  it("テストの段: 1 件でも落ちれば落ちる (境目の当たらない側は通ってよい)。すべて通る ID は要確認。DB・手動は判定しない", () => {
    const flow = buildFlowVerify(
      [input("tests")],
      [step([failed("受注入力 > R-1 締めた月の受注は修正できない"), passed("受注入力 > R-1 締めていない月は直せる"), passed("受注入力 > R-2 数量が 0 以下のときは保存しない"), failed("受注入力 > S-1 受注を登録する")])],
      [],
    );
    const d = flow.designs[0];
    expect(verdicts(d?.rows ?? [])).toEqual({ "R-1": "red", "R-2": "green", "S-1": "red", "S-2": "manual" });
    expect(d?.rows[0]?.auto).toMatchObject({ outcome: "failed", via: "cases", total: 2, failed: 1 });
    expect(flow.expectedRed).toBe(true);
    expect(flow.unexpected.count).toBe(0);
    expect(summarizeFlow(flow)).toMatchObject({ mode: "tests", checked: 3, red: 2, green: ["R-2"], none: [] });
    const lines = describeFlowVerify(flow).join("\n");
    expect(lines).toContain("✓ R-1  落ちる (2 件のうち 1 件が失敗)");
    expect(lines).toContain("! R-2  今のコードで通る (1 件)");
    expect(lines).toContain("- S-2  手動で確かめる");

    const text = buildRedCheckText(flow) ?? "";
    expect(text).toContain("次の ID のテストは、今のコードで落ちませんでした");
    expect(text).toContain("- R-2 (自動): 今のコードで通る (1 件)");
    expect(text).toContain("tests/受注入力.test.ts:4  R-2 数量が 0 以下のときは保存しない");
    expect(text).toContain("今の振る舞いを守るテスト (直す前から通ってよいもの) なら、changes.md を出さずに");
    expect(text).not.toContain("R-1 (");

    // テストが多い ID は 3 つまで並べ、残りの数を添える (並べていないテストを AI が探さないように)
    const many = buildRedCheckText({
      designs: [
        {
          ...d!,
          rows: [{ ...d!.rows[1]!, refs: ["t.test.ts:1  R-2 a", "t.test.ts:2  R-2 b", "t.test.ts:3  R-2 c", "t.test.ts:4  R-2 d", "t.test.ts:5  R-2 e"] }],
        },
      ],
      expectedRed: true,
      unexpected: { count: 0, names: [] },
      codeChanged: [],
    });
    expect(many).toContain("    t.test.ts:3  R-2 c\n    ほか 2 件\n");
    expect(many).not.toContain("R-2 d");
  });

  it("テストのファイルごとの失敗 (読み込み・コンパイル) は、そのファイルに名前のある ID の失敗にする。ID の無いテストの失敗は正しい失敗にしない", () => {
    const fileFail = buildFlowVerify([input("tests")], [step([failed("test > tests/受注入力.test.ts")])], []);
    expect(verdicts(fileFail.designs[0]?.rows ?? [])).toMatchObject({ "R-1": "red", "R-2": "red", "S-1": "red" });
    expect(fileFail.designs[0]?.rows[0]?.auto?.via).toBe("file");
    expect(fileFail.expectedRed).toBe(true);
    expect(buildRedCheckText(fileFail)).toBeNull();

    const broken = buildFlowVerify(
      [input("tests")],
      [step([failed("受注入力 > R-1 締めた月"), failed("受注入力 > R-2 数量"), failed("受注入力 > S-1 登録"), failed("既存 > 合計を出す")])],
      [],
    );
    expect(broken.expectedRed).toBe(false);
    expect(broken.unexpected).toEqual({ count: 1, names: ["既存 > 合計を出す"] });
    const note = stageFailureNote(broken) ?? "";
    expect(note).toContain("## 今の段: テストの段 (docs/design/受注入力.md)");
    expect(note).toContain("実装のコードは出さないでください");
    expect(note).toContain("ID の付いていないテストが 1 件失敗しています (既存 > 合計を出す)");
  });

  it("ビルドが結果を出す前に失敗したら、自動の ID は確かめられない (blocked) として正しい失敗にせず、AI にエラーの見分け方を頼む", () => {
    const flow = buildFlowVerify(
      [input("tests")],
      [
        { status: "failed", hasResults: false, failed: 0, cases: [], failedNames: [] },
        { status: "not-run", hasResults: false, failed: 0, cases: [], failedNames: [] },
      ],
      ["src/order.ts"],
    );
    expect(verdicts(flow.designs[0]?.rows ?? [])).toMatchObject({ "R-1": "blocked", "R-2": "blocked", "S-1": "blocked" });
    // 結果のファイルを書けなかった・コマンドの誤りなど、テストと関係のない失敗でも同じに見えるため、落ちたとはみなさない
    expect(flow.expectedRed).toBe(false);
    expect(summarizeFlow(flow)).toMatchObject({ checked: 3, red: 0, blocked: ["R-1", "R-2", "S-1"], green: [], none: [] });
    expect(describeFlowVerify(flow).join("\n")).toContain("? R-1  確かめられない (ビルド・テストの手順が結果を出す前に失敗)");
    expect(buildRedCheckText(flow)).toBeNull();
    expect(describeFlowVerify(flow).join("\n")).toContain("! テストの段ですが、テスト以外のコードも HEAD から変わっています: src/order.ts");
    expect(stageFailureNote(flow)).toContain("これから作る名前 (関数・クラス・画面の部品など) が今のコードに無いためのものだけなら");
    expect(stageFailureNote(flow)).toContain("テストが今のコードで落ちるかを確かめられていません");
  });

  it("前に承認したテストのままの ID は、テストの段でも落ちるかを確かめない (flow back・前提の承認し直し)", () => {
    const previous = { rows: storedCoverage(coverage), files };
    const changedFiles = [files[0]!, { path: "tests/受注入力.test.ts", sha256: "e".repeat(64) }];
    const same = buildDesignCheck({ ...input("tests", previous) }, [step([passed("受注入力 > R-1 締めた月")])]);
    expect(verdicts(same.rows)).toMatchObject({ "R-1": "kept", "R-2": "kept" });
    const changed = buildDesignCheck({ ...input("tests", previous), files: changedFiles }, [step([passed("受注入力 > R-1 締めた月")])]);
    expect(verdicts(changed.rows)).toMatchObject({ "R-1": "green", "R-2": "none" });
    expect(changed.reapproval).toBe(true);
  });

  it("実装の段: 通れば ok、落ちれば ng。結果に名前が無ければ結果なし。失敗の文面には承認したテストを変えない注意", () => {
    const ok = buildFlowVerify([input("implement")], [step([passed("受注入力 > R-1 締めた月"), passed("受注入力 > R-2 数量"), passed("受注入力 > S-1 登録")])], []);
    expect(verdicts(ok.designs[0]?.rows ?? [])).toMatchObject({ "R-1": "ok", "R-2": "ok", "S-1": "ok" });
    expect(flowSuccessLines(ok)).toEqual(["ID ごとの結果 (docs/design/受注入力.md): 自動の 3 のうち 3 が通過、DB・手動で確かめる ID 1"]);
    expect(ok.expectedRed).toBe(false);

    const ng = buildFlowVerify([input("implement")], [step([failed("受注入力 > R-1 締めた月"), passed("受注入力 > S-1 登録")])], []);
    expect(verdicts(ng.designs[0]?.rows ?? [])).toMatchObject({ "R-1": "ng", "R-2": "none", "S-1": "ok" });
    expect(summarizeFlow(ng)).toMatchObject({ mode: "implement", checked: 3, ok: 1, ng: ["R-1"], none: ["R-2"] });
    expect(ng.expectedRed).toBe(false);
    const note = stageFailureNote(ng) ?? "";
    expect(note).toContain("## 今の段: 実装の段 (docs/design/受注入力.md)");
    expect(note).toContain("承認済みのテスト・手順 (tests/受注入力.test.ts, checks/受注.verify.md) は変えられません");
    expect(note).toContain("changes.md を出さずに、どの ID のどのテストがなぜ誤っているかを答えてください");
  });

  it("検証レポートの表: ID・内容・確かめ方・テスト・結果を 1 行に並べる (伏せ字のかかった名前で)", () => {
    const secret = buildFlowVerify([input("tests")], [step([failed('受注入力 > R-1 password="Sup3rSecretValue!" のとき')])], []);
    const section = buildFlowReportSection(secret, (iso) => iso.slice(0, 16)).join("\n");
    expect(section).toContain("## 開発の流れ: docs/design/受注入力.md (テストの段)");
    expect(section).toContain("前提の承認: 山田 2026-11-29T05:00 (指紋 cccccccccccc)");
    expect(section).toContain("テストの承認: まだ");
    expect(section).toContain("| ID | 内容 | 確かめ方 | テスト・手順 | 結果 |");
    expect(section).toContain("| R-1 | 締めた月の受注は修正できない | 自動 | tests/受注入力.test.ts:3  R-1 締めた月の受注は修正できない | ✓ 落ちる (1 件のうち 1 件が失敗) |");
    expect(section).toContain("| S-1 | 場面: 受注を登録する / 前提: 得意先がある / 操作: 数量 3 で保存 / 期待する結果: 一覧に 1 行増える | 自動 + DB |");
    expect(JSON.stringify(secret)).not.toContain("Sup3rSecretValue");
  });
});

describe("watch の v のタイトル", () => {
  const flow = (over: object) => ({ mode: "tests" as const, red: 3, checked: 3, green: [], none: [], expectedRed: true, ...over });
  it("テストの段で正しく落ちたら n で承認を促し、落ちない ID があれば文面を貼るよう促す。実装の段は今までどおり", () => {
    expect(describeVerifyTitle({ kind: "failed", flow: flow({}) })).toBe("✓ テストが今のコードで落ちる (n で承認) 3/3");
    expect(describeVerifyTitle({ kind: "failed", pendingReview: 1, flow: flow({}) })).toBe("✓ テストが今のコードで落ちる (n で承認) 3/3 要確認 1");
    expect(describeVerifyTitle({ kind: "failed", flow: flow({ red: 2, green: ["R-2"] }) })).toBe("! 落ちないテストあり (文面を貼る) 2/3");
    expect(describeVerifyTitle({ kind: "passed", flow: flow({ red: 0, green: ["R-1", "R-2", "S-1"], expectedRed: false }) })).toBe("! 落ちないテストあり (文面を貼る) 0/3");
    expect(describeVerifyTitle({ kind: "failed", flow: flow({ expectedRed: false }) })).toBe("✗ 検証 NG (文面を貼る)");
    expect(describeVerifyTitle({ kind: "passed", flow: { ...flow({}), mode: "implement" } })).toBe("✓ 検証 OK");
    expect(describeVerifyTitle({ kind: "error" })).toBe("✗ 検証できず");
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("tazuna verify と flow next (テストの段・実装の段)", () => {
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
    configHome = mkdtempSync(join(tmpdir(), "tazuna-flow-results-config-"));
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

  function project(config: Record<string, unknown> = {}, local: Record<string, unknown> = {}, designText: string = design()): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-results-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, ...config }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), designText);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "order.ts"), "export const limit = 1;\n");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false, ...local }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nout/\n");
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }
  const writeTests = (root: string): void => {
    mkdirSync(join(root, "tests"), { recursive: true });
    writeFileSync(join(root, "tests", "受注入力.test.ts"), TEST_FILE);
    mkdirSync(join(root, "checks"), { recursive: true });
    writeFileSync(join(root, "checks", "受注.verify.md"), VERIFY_FILE);
  };
  /** テストと手順を changes.md で当てる (tazuna commit がコミットするのは当てたファイル) */
  const applyTests = async (root: string, testFile: string = TEST_FILE): Promise<void> => {
    const drop = mkdtempSync(join(tmpdir(), "tazuna-flow-results-drop-"));
    const file = join(drop, "changes.md");
    const section = (path: string, body: string): string[] => [`### FILE: ${path} (create)`, "<<<<<<< CONTENT", ...body.split("\n").slice(0, -1), ">>>>>>> END", ""];
    writeFileSync(file, doc("## CHANGES", "", "受注入力のテストを追加", "", ...section("tests/受注入力.test.ts", testFile), ...section("checks/受注.verify.md", VERIFY_FILE)));
    expect(await applyCommand([file, "--root", root, "--yes"])).toBe(0);
  };
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };

  /** テストの手順: JUnit を書いて、失敗があれば終了コード 1 */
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

  it("テストの段: 落ちるのは正しい結果。落ちない ID だけを AI に見直してもらい、承認で今の振る舞いを守るテストか聞く", async () => {
    const root = project();
    await runFlowNext(root, undefined, approve());
    writeTests(root);
    testStep([
      ["R-1 締めた月の受注は修正できない", "failed"],
      ["R-2 数量が 0 以下のときは保存しない", "passed"],
      ["S-1 受注を登録する", "failed"],
    ]);
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result.kind).toBe("failed");
    expect(result.copied).toBe("redcheck");
    expect(result.flow).toMatchObject({ mode: "tests", red: 2, checked: 3, green: ["R-2"], expectedRed: true });
    expect(verifySucceeded(result)).toBe(false);
    expect(o.clipboard[0]).toContain("- R-2 (自動): 今のコードで通る (1 件)");
    expect(o.clipboard[0]).not.toContain("原因を直す changes.md");
    const shown = output.join("");
    expect(shown).toContain("開発の流れ: docs/design/受注入力.md はテストの段です");
    expect(shown).toContain("! テストの段: 今のコードで落ちない ID があります (R-2)。落ちた ID 2 / 3");
    const record = latestVerifyRecord(root);
    expect(record?.flow?.expectedRed).toBe(true);
    const report = readFileSync(join(root, result.report ?? "x"), "utf8");
    expect(report).toContain("結果: ✓ テストの段: 新しいテストが今のコードで落ちることを確かめました");
    expect(report).toContain("| R-2 | 数量が 0 以下のときは保存しない | 自動 |");

    output = [];
    const questions: string[] = [];
    expect(await runFlowNext(root, undefined, approve(questions))).toMatchObject({ kind: "approved", what: "tests" });
    const approval = output.join("");
    expect(approval).toContain("今のコードで: ✓ 落ちる (1 件のうち 1 件が失敗)");
    expect(approval).toContain("今のコードで: ! 今のコードで通る (1 件)");
    expect(approval).toContain("! 今のコードで通る ID があります: R-2");
    expect(questions).toEqual(["R-2 を今の振る舞いを守るテストとして、受注入力.md のテストを承認して実装に進めますか?"]);
    const stored = readFlowState(root).state.designs["docs/design/受注入力.md"]?.tests;
    expect(stored?.redCheck).toEqual({ report: record?.id, checked: ["R-1", "R-2", "S-1"], red: ["R-1", "S-1"], green: ["R-2"], none: [], blocked: [] });
    const d = only(root);
    expect(flowTrailerLines(root)).toEqual([
      `Tazuna-Flow: 受注入力 stage=implement premise=${d.fingerprint.slice(0, 12)} tests=${d.testsFingerprint.slice(0, 12)} red=2/3`,
    ]);
  });

  it("標準: 落ちるかを確かめるまでテストを承認しない。すべて落ちれば何もコピーせず、コミットの記録は red で git.requireVerified も通す", async () => {
    const root = project({ flow: { strictness: "standard" } }, { git: { requireVerified: true } }, design(EXAMPLES));
    expect(await runFlowNext(root, undefined, approve())).toMatchObject({ kind: "approved", what: "premise" });
    await applyTests(root, EXAMPLE_TEST_FILE);
    output = [];
    const refused = await runFlowNext(root, undefined, approve());
    expect(refused).toMatchObject({ kind: "error" });
    expect(refused.kind === "error" && refused.message).toContain("新しいテストが今のコードで落ちるかを、まだ確かめていません");

    testStep([
      ["R-1 例1 締めた月の受注は修正できない", "failed"],
      ["R-2 例1・例2 数量が 0 以下のときは保存しない", "failed"],
      ["S-1 受注を登録する", "failed"],
    ]);
    output = [];
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "failed", copied: null });
    expect(verifySucceeded(result)).toBe(true);
    expect(o.clipboard).toEqual([]);
    expect(output.join("")).toContain("✓ テストの段: 新しいテストが今のコードで落ちることを確かめました (落ちた ID 3 / 3)");

    const record = latestVerifyRecord(root);
    const state = matchVerifyRecord(record, { head: record?.git?.head ?? null, files: record?.files ?? [] }, ["tests/受注入力.test.ts", "checks/受注.verify.md"], (p) => p);
    expect(verifiedTrailer(state)).toMatch(/^Tazuna-Verified: red test=ng\(0\/3\) files=[0-9a-f]{12} report=/);

    expect(await runFlowNext(root, undefined, approve())).toMatchObject({ kind: "approved", what: "tests" });
    expect(output.join("")).toContain("✓ 新しいテストが今のコードで落ちることを確かめ済みです (落ちた ID 3 / 3");
    expect(await commitCommand(["--root", root])).toBe(0);
    const body = git(root, "log", "-1", "--format=%B");
    expect(body).toMatch(/Tazuna-Verified: red test=ng\(0\/3\)/);
    expect(body).toContain("red=3/3");
  });

  it("手順が結果を出す前に失敗したら落ちたとはみなさず、失敗の文面を出す。承認では確かめられなかった ID を知らせ、コミットに blocked と残す", async () => {
    const root = project();
    await runFlowNext(root, undefined, approve());
    await applyTests(root);
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    const code = "process.stderr.write('error BC30451: validateOrder が宣言されていません\\n');process.exit(1)";
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "out/junit.xml" }] } }),
    );
    output = [];
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result).toMatchObject({ kind: "failed", copied: "failure" });
    expect(result.flow).toMatchObject({ mode: "tests", red: 0, checked: 3, blocked: ["R-1", "R-2", "S-1"], expectedRed: false });
    expect(verifySucceeded(result)).toBe(false);
    expect(output.join("")).toContain("✗ テストの段: 検証「単体テスト」が結果を出す前に失敗したため、テストが今のコードで落ちるかを確かめられませんでした (R-1, R-2, S-1)");
    expect(o.clipboard[0]).toContain("validateOrder が宣言されていません");
    expect(o.clipboard[0]).toContain("## 今の段: テストの段 (docs/design/受注入力.md)");
    expect(o.clipboard[0]).toContain("テストが今のコードで落ちるかを確かめられていません");
    const record = latestVerifyRecord(root);
    const state = matchVerifyRecord(record, { head: record?.git?.head ?? null, files: record?.files ?? [] }, ["tests/受注入力.test.ts", "checks/受注.verify.md"], (p) => p);
    expect(verifiedTrailer(state)).not.toMatch(/^Tazuna-Verified: red /);

    output = [];
    const questions: string[] = [];
    expect(await runFlowNext(root, undefined, approve(questions))).toMatchObject({ kind: "approved", what: "tests" });
    const approval = output.join("");
    expect(approval).toContain("今のコードで: ? 確かめられない (ビルド・テストの手順が結果を出す前に失敗)");
    expect(approval).toContain("! ビルド・テストの手順が結果を出す前に失敗したため、落ちるかを確かめられなかった ID があります: R-1, R-2, S-1");
    expect(questions).toEqual(["R-1, R-2, S-1 は落ちるかを確かめないまま、受注入力.md のテストを承認して実装に進めますか?"]);
    expect(readFlowState(root).state.designs["docs/design/受注入力.md"]?.tests?.redCheck).toMatchObject({ red: [], blocked: ["R-1", "R-2", "S-1"] });
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toContain("red=0/3 blocked=3");
  });

  it("結果のファイルの置き場が無ければ、手順の前に作る (node --test の junit は置き場が無いと書けずに止まる)", async () => {
    const root = project();
    await runFlowNext(root, undefined, approve());
    await applyTests(root);
    const xml = '<testsuite name="受注入力"><testcase name="R-1 締めた月の受注は修正できない"><failure/></testcase><testcase name="R-2 数量が 0 以下のときは保存しない"><failure/></testcase><testcase name="S-1 受注を登録する"><failure/></testcase></testsuite>';
    // 置き場を作らずに書く (node --test の --test-reporter-destination と同じ)
    const code = `require('fs').writeFileSync('test-results/unit/junit.xml',${JSON.stringify(xml)});process.exit(1)`;
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "test-results/unit/junit.xml" }] } }),
    );
    const result = await runVerify(root, root, options());
    expect(result.flow).toMatchObject({ mode: "tests", red: 3, checked: 3, expectedRed: true });
    expect(verifySucceeded(result)).toBe(true);
  });

  it("実装の段: すべて通れば ID ごとの結果を報告に入れ、落ちれば承認したテストを変えない注意を足す", async () => {
    const root = project();
    await runFlowNext(root, undefined, approve());
    writeTests(root);
    await runFlowNext(root, undefined, approve());
    // テストの段の分はコミット済み (実装のコミットではテストが変わらない)
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "tests");
    writeFileSync(join(root, "src", "order.ts"), "export const limit = 2;\n");

    testStep([
      ["R-1 締めた月の受注は修正できない", "failed"],
      ["R-2 数量が 0 以下のときは保存しない", "passed"],
      ["S-1 受注を登録する", "passed"],
    ]);
    const ng = options();
    const failedRun = await runVerify(root, root, ng);
    expect(failedRun).toMatchObject({ kind: "failed", copied: "failure" });
    expect(failedRun.flow).toMatchObject({ mode: "implement", ok: 2, ng: ["R-1"] });
    expect(ng.clipboard[0]).toContain("## 今の段: 実装の段 (docs/design/受注入力.md)");
    expect(ng.clipboard[0]).toContain("承認済みのテスト・手順 (tests/受注入力.test.ts, checks/受注.verify.md) は変えられません");

    testStep([
      ["R-1 締めた月の受注は修正できない", "passed"],
      ["R-2 数量が 0 以下のときは保存しない", "passed"],
      ["S-1 受注を登録する", "passed"],
    ]);
    const ok = options();
    const passedRun = await runVerify(root, root, ok);
    expect(passedRun).toMatchObject({ kind: "passed", copied: "success" });
    expect(ok.clipboard[0]).toContain("ID ごとの結果 (docs/design/受注入力.md): 自動の 3 のうち 3 が通過、DB・手動で確かめる ID 1");
    const report = readFileSync(join(root, passedRun.report ?? "x"), "utf8");
    expect(report).toContain("## 開発の流れ: docs/design/受注入力.md (実装の段)");
    expect(report).toContain("テストの承認: tester");
    expect(report).toContain("| R-1 | 締めた月の受注は修正できない | 自動 | tests/受注入力.test.ts:3  R-1 締めた月の受注は修正できない | ✓ 通る (1 件) |");
    expect(report).toContain("| S-2 | 場面: 締めた月の受注を直す");
    // テストは前の段で承認したので、実装の変更にテストの変更が無くても「テストの無い変更」にしない
    expect(report).not.toContain("テストも確認の手順 (verify.md) も変わっていません");
    expect(report).toContain("テストの無い変更の印は付けていません (開発の流れの実装の段で、承認したテストが通ったため: docs/design/受注入力.md の ID 3)");
  });

  it("前提を承認した設計書が無ければ、今までの verify のまま (開発の流れの行を出さない)", async () => {
    const root = project();
    testStep([["R-1 締めた月の受注は修正できない", "passed"]]);
    const result = await runVerify(root, root, options());
    expect(result).toMatchObject({ kind: "passed", flow: null });
    expect(latestVerifyRecord(root)?.flow).toBeUndefined();
    expect(output.join("")).not.toContain("開発の流れ");
    // テストの段の判定に使う情報は、前提を承認した設計書から作る
    expect(toDesignInput(only(root)).stage).toBe("tests");
  });
});
