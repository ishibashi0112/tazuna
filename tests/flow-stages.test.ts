/**
 * 開発の流れの段階 2a (v0.32.0): テストの段・テストの承認・当てる前の段の検査・quick・コミットの行。
 * 前提の承認 (段階 1) は tests/flow.test.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import { chooseStage, describeFlowDesign, flowTrailerLines, lookupFlow, renderFlowBlock, runFlowBack, runFlowNext, type FlowDesign } from "../src/commands/flow.ts";
import { parsePremise } from "../src/core/flow.ts";
import {
  buildFlowSettingsReport,
  buildStageReport,
  checkStage,
  classifyStagePath,
  describeStageCheck,
  flowSettingsChanged,
  isStageClean,
  parseFlowSettings,
  readApplyFlowRecord,
} from "../src/core/flow-gate.ts";
import {
  buildCoverage,
  describeCoverageCounts,
  describeCoverageRow,
  diffTests,
  findIdReferences,
  storedCoverage,
  testsFingerprint,
} from "../src/core/flow-tests.ts";
import { flowStatePath, readFlowState, recordFlowSession } from "../src/infra/flow.ts";

const doc = (...lines: string[]): string => lines.join("\n");

/** ひな型 v5 の章立てで書いた設計書 */
function design(extra: { rules?: string[]; scenarios?: string[]; examples?: string[] } = {}): string {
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
    ...(extra.rules ?? ["| R-1 | 締めた月の受注は修正できない | 自動 |", "| R-2 | 数量が 0 以下のときは保存しない | 自動 |"]),
    "",
    ...(extra.examples === undefined ? [] : ["| 例 | 入力・状況 | 期待する結果 |", "|---|---|---|", ...extra.examples, ""]),
    "### 1-5. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|",
    ...(extra.scenarios ?? [
      "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 + DB(verify.md) |",
      "| S-2 | 締めた月の受注を直す | 3 月分を締めた | 数量を変えて保存 | 「締め済み」と出る | 手動(メッセージの文言) |",
    ]),
    "",
  );
}

const TEST_FILE = doc(
  'describe("受注入力", () => {',
  '  it("R-1 締めた月の受注は修正できない", () => {});',
  '  it("R-2 数量が 0 以下のときは保存しない", () => {});',
  '  it("S-1 受注を登録する", () => {});',
  "});",
  "",
);
const VERIFY_FILE = doc("# 受注の登録", "", "## S-1 受注を登録する", "", "```sql", "-- S-2 これは見出しではない", "select 1;", "```", "");
const STAGE_EXAMPLES = ["| R-1 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |", "| R-2 例1 | 数量 0 | 保存しない |"];

describe("findIdReferences (テストの名前・手順の見出しから ID を拾う)", () => {
  it("テストのファイルは S-3 / S3_ の形をどの行でも拾い、引用符の中を名前にする", () => {
    const refs = findIdReferences(
      "tests/受注入力.test.ts",
      doc(
        'it("S-3 締めた月の受注は保存できない", () => {',
        "  expect(code).toBe(\"S-1\");",
        "  const S3_BUCKET = 'x';",
        "  const rate = S-1.5;",
        "});",
        "<Fact> Public Sub S4_R02_数量は 1 以上()",
        "// Ｒ－５ 全角でも拾う",
      ),
    );
    expect(refs.map((r) => [r.id, r.line, r.label])).toEqual([
      ["S-3", 1, "S-3 締めた月の受注は保存できない"],
      ["S-4", 6, "S4_R02_数量は"],
      ["R-2", 6, "S4_R02_数量は"],
      ["R-5", 7, "R-5 全角でも拾う"],
    ]);
    expect(refs.every((r) => r.kind === "test")).toBe(true);
  });

  it("verify.md は見出しの行だけを拾い、コードブロックの中のコメントは見出しにしない", () => {
    const refs = findIdReferences("checks/受注.verify.md", VERIFY_FILE + "S-3 は本文なので拾わない\n");
    expect(refs).toEqual([{ id: "S-1", path: "checks/受注.verify.md", line: 3, kind: "verify", label: "S-1 受注を登録する", examples: [] }]);
  });
});

describe("buildCoverage (ID ごとの対応表)", () => {
  const premise = parsePremise(
    design({ rules: ["| R-1 | 締めた月の受注は修正できない | 自動 |", "| R-2 | 数量が 0 以下のときは保存しない | 自動 |", "| R-3 | 廃止: 古いルール | 自動 |"] }),
  );
  const known = new Set(["R-1", "R-2", "R-3", "S-1", "S-2", "S-7"]);

  it("自動にはテスト、DB には手順が要り、手動は設計書の行で足りる。無い ID・廃止の ID を指す名前は警告", () => {
    const refs = [
      ...findIdReferences("tests/受注入力.test.ts", doc('it("R-1 締めた月", () => {});', 'it("S-1 登録", () => {});', 'it("R-3 古い", () => {});', 'it("S-9 どこにもない", () => {});', 'it("S-7 別の設計書", () => {});')),
    ];
    const coverage = buildCoverage(premise, refs, known);
    const byId = new Map(coverage.rows.map((r) => [r.item.id, r]));
    expect(byId.get("R-1")?.missing).toEqual([]);
    expect(byId.get("R-2")?.missing).toEqual(["auto"]);
    expect(byId.get("S-1")?.missing).toEqual(["db"]);
    expect(byId.get("S-2")?.missing).toEqual([]);
    expect(byId.get("R-3")?.missing).toEqual([]);
    const errors = coverage.problems.filter((p) => p.severity === "error").map((p) => p.message);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("R-2 (確かめ方: 自動) を確かめるテストがありません (テストの名前の先頭に R-2 か R2_ を付けます)");
    expect(errors[1]).toContain("S-1 (確かめ方: 自動 + DB(verify.md)) の動作検証の手順がありません");
    const warnings = coverage.problems.filter((p) => p.severity === "warning").map((p) => p.message).join("\n");
    expect(warnings).toContain("R-3 は廃止ですが、指すテスト・手順が残っています");
    expect(warnings).toContain("設計書に無い ID を指す名前があります: S-9");
    expect(warnings).not.toContain("S-7");
    expect(coverage.files).toEqual(["tests/受注入力.test.ts"]);
    expect(describeCoverageRow(byId.get("R-2")!)).toEqual(["✗ R-2  [自動]  テスト・手順なし"]);
    expect(describeCoverageRow(byId.get("S-2")!)).toEqual(["✓ S-2  [手動]  手動で確かめる (設計書の行が確認の項目)"]);
    expect(describeCoverageCounts(coverage)).toBe("ID 4 のうち 2 の確かめ方がそろっています (手動だけ 1)。テスト・手順のファイル 1");
  });

  it("確かめ方の決まっていない行は承認できない (error)", () => {
    const blank = parsePremise(design({ rules: ["| R-1 | 締めた月の受注は修正できない | 確認する |"], scenarios: [] }));
    const coverage = buildCoverage(blank, [], new Set(["R-1"]));
    expect(coverage.problems.map((p) => [p.severity, p.message])).toEqual([
      ["error", expect.stringContaining("R-1 の確かめ方が決まっていません") as unknown as string],
    ]);
  });

  it("テストの指紋はファイルの順によらず、1 バイトでも変われば変わる。前回からの変更を見せる", () => {
    const a = { path: "tests/a.test.ts", sha256: "a".repeat(64) };
    const b = { path: "tests/b.test.ts", sha256: "b".repeat(64) };
    expect(testsFingerprint([a, b])).toBe(testsFingerprint([b, a]));
    expect(testsFingerprint([a, b])).not.toBe(testsFingerprint([a, { ...b, sha256: "c".repeat(64) }]));
    const before = { rows: [{ id: "R-1", refs: ["tests/a.test.ts: R-1 x"] }, { id: "R-2", refs: [] }], files: [a, b] };
    const diff = diffTests(before, [{ id: "R-1", refs: ["tests/a.test.ts: R-1 x"] }, { id: "R-2", refs: ["tests/c.test.ts: R-2 y"] }], [a, { path: "tests/c.test.ts", sha256: "d".repeat(64) }]);
    expect(diff).toEqual({ ids: ["R-2"], changedFiles: [], addedFiles: ["tests/c.test.ts"], removedFiles: ["tests/b.test.ts"] });
    expect(storedCoverage(buildCoverage(parsePremise(design()), [], new Set())).map((r) => r.id)).toEqual(["R-1", "R-2", "S-1", "S-2"]);
  });
});

describe("段の検査 (core/flow-gate.ts)", () => {
  const docs = { dirs: ["docs/design", "docs/spec"], handoff: "docs/HANDOFF.md" };

  it("ファイルの種類: 文書・テスト (verify.md を含む)・確認用の SQL・コード", () => {
    expect(classifyStagePath("docs/design/受注入力.md", docs)).toBe("docs");
    expect(classifyStagePath("README.md", docs)).toBe("code");
    expect(classifyStagePath("checks/受注.verify.md", docs)).toBe("test");
    expect(classifyStagePath("checks/受注.sql", docs)).toBe("check");
    expect(classifyStagePath("tests/受注入力.test.ts", docs)).toBe("test");
    expect(classifyStagePath("src/OrderTests/OrderTests.vb", docs)).toBe("test");
    expect(classifyStagePath("src/受注入力.ts", docs)).toBe("code");
  });

  it("前提の段は文書だけ、テストの段はテストと文書、実装の段はテスト以外、quick は何でも", () => {
    const paths = ["docs/design/受注入力.md", "tests/受注入力.test.ts", "src/受注入力.ts", "checks/受注.sql"];
    expect(checkStage({ stage: "premise", paths, docs }).outside.map((o) => o.path)).toEqual(["tests/受注入力.test.ts", "src/受注入力.ts"]);
    expect(checkStage({ stage: "tests", paths, docs }).outside.map((o) => o.path)).toEqual(["src/受注入力.ts"]);
    expect(checkStage({ stage: "implement", paths, docs }).outside.map((o) => o.path)).toEqual(["tests/受注入力.test.ts"]);
    expect(isStageClean(checkStage({ stage: "quick", paths, docs, premiseChanges: ["docs/design/受注入力.md"] }))).toBe(true);
    // 前提の変更は設計書だけで (実装の段でコードと一緒に変えさせない)
    const mixed = checkStage({ stage: "implement", paths: ["docs/design/受注入力.md", "src/受注入力.ts"], docs, premiseChanges: ["docs/design/受注入力.md"] });
    expect(mixed).toEqual({ outside: [], mixedPremise: [{ path: "src/受注入力.ts", category: "code" }] });
    expect(isStageClean(checkStage({ stage: "implement", paths: ["docs/design/受注入力.md"], docs, premiseChanges: ["docs/design/受注入力.md"] }))).toBe(true);
  });

  it("止めたときのレポートは段・外れたファイルと理由・出し直しの依頼。端末の行は記録なら当てると書く", () => {
    const check = checkStage({ stage: "tests", paths: ["tests/a.test.ts", "src/a.ts"], docs });
    const report = buildStageReport({ stage: "tests", design: "docs/design/受注入力.md", check });
    expect(report).toContain("今は「テスト」の段です (設計書 docs/design/受注入力.md)");
    expect(report).toContain("- src/a.ts (テスト以外のコード。テストをユーザーが承認した後の、実装の段で出します)");
    expect(report).toContain("テスト・手順だけの changes.md を出し直してください");
    const recorded = describeStageCheck({ stage: "tests", design: null, strictness: "record", check }).join("\n");
    expect(recorded).toContain("段の外の変更 1 件");
    expect(recorded).toContain("厳しさが「記録」のため当てて");
    expect(describeStageCheck({ stage: "tests", design: null, strictness: "standard", check }).join("\n")).not.toContain("記録");
    const mixedReport = buildStageReport({
      stage: "implement",
      design: null,
      check: checkStage({ stage: "implement", paths: ["docs/design/a.md", "src/a.ts"], docs, premiseChanges: ["docs/design/a.md"] }),
    });
    expect(mixedReport).toContain("## 前提の変更と、ほかの変更が混ざっています");
    expect(mixedReport).toContain("前提の変更だけの changes.md を出し直してください");
    expect(buildFlowSettingsReport("tazuna.config.json")).toContain("flow の設定はユーザーが直接編集するものです");
  });

  it("設定の flow: 記録が既定、日本語でも書ける。知らない項目・値は既定と注記", () => {
    expect(parseFlowSettings(undefined)).toEqual({ settings: { strictness: "record" }, message: null });
    expect(parseFlowSettings({ strictness: "標準" })).toEqual({ settings: { strictness: "standard" }, message: null });
    expect(parseFlowSettings({ strictness: "strictest" }).message).toContain('flow.strictness は "record"');
    expect(parseFlowSettings({ strict: true }).message).toContain('知らない項目 "strict"');
    expect(parseFlowSettings("standard").settings.strictness).toBe("record");
  });

  it("changes.md が flow を変えるか: ほかの項目は自由、壊した JSON は flow があれば変えるとみなす", () => {
    const before = JSON.stringify({ kind: "generic", flow: { strictness: "standard" } });
    expect(flowSettingsChanged(before, JSON.stringify({ kind: "generic", include: ["**/*.ts"], flow: { strictness: "standard" } }))).toBe(false);
    expect(flowSettingsChanged(before, JSON.stringify({ kind: "generic" }))).toBe(true);
    expect(flowSettingsChanged(before, "{ broken")).toBe(true);
    expect(flowSettingsChanged(JSON.stringify({ kind: "generic" }), "{ broken")).toBe(false);
    expect(flowSettingsChanged(null, JSON.stringify({ flow: { strictness: "record" } }))).toBe(true);
    expect(flowSettingsChanged(before, null)).toBe(true);
  });

  it("履歴の段の記録は非信頼入力として形を確かめる", () => {
    expect(readApplyFlowRecord({ stage: "tests", design: "docs/design/a.md", outside: ["src/a.ts"] })).toEqual({
      stage: "tests",
      design: "docs/design/a.md",
      outside: ["src/a.ts"],
    });
    expect(readApplyFlowRecord({ stage: "deploy", design: null, outside: [] })).toBeNull();
    expect(readApplyFlowRecord({ stage: "quick", design: null, outside: [1] })).toBeNull();
    expect(readApplyFlowRecord(null)).toBeNull();
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("テストの段 (承認・取り消し・当てる前の検査・コミットの行)", () => {
  let output: string[] = [];
  beforeEach(() => {
    output = [];
    const capture = (chunk: string | Uint8Array): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
  });
  afterEach(() => vi.restoreAllMocks());

  function git(root: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  }

  function project(config: Record<string, unknown> = {}, designText: string = design()): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-stages-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, ...config }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), designText);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "order.ts"), "export const limit = 1;\n");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\n");
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }
  const yes = { confirm: async () => true, now: new Date("2026-11-29T05:30:00Z") };
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };
  const writeTests = (root: string, testFile = TEST_FILE): void => {
    mkdirSync(join(root, "tests"), { recursive: true });
    writeFileSync(join(root, "tests", "受注入力.test.ts"), testFile);
    mkdirSync(join(root, "checks"), { recursive: true });
    writeFileSync(join(root, "checks", "受注.verify.md"), VERIFY_FILE);
  };
  const drop = mkdtempSync(join(tmpdir(), "tazuna-stages-drop-"));
  let dropCount = 0;
  const changesFile = (...lines: string[]): string => {
    const file = join(drop, `c${++dropCount}.md`);
    writeFileSync(file, doc("## CHANGES", "", ...lines, ""));
    return file;
  };
  const codeChange = (from: string, to: string): string[] => [
    "上限を変える",
    "",
    "### FILE: src/order.ts (replace)",
    "<<<<<<< SEARCH",
    `export const limit = ${from};`,
    "=======",
    `export const limit = ${to};`,
    ">>>>>>> REPLACE",
  ];

  it("前提 → テスト → 実装。テストがそろうまで承認を聞かず、テストが変われば・前提を承認し直せばテストの段に戻る", async () => {
    const root = project();
    expect(only(root).stage).toBe("premise");
    expect((await runFlowNext(root, undefined, yes)).kind).toBe("approved");
    expect(only(root).stage).toBe("tests");

    // テストがまだ無い: 足りない ID を見せて承認を聞かない
    output = [];
    let asked = false;
    const missing = await runFlowNext(root, undefined, { confirm: async () => ((asked = true), true) });
    expect(missing.kind).toBe("error");
    expect(asked).toBe(false);
    expect(output.join("")).toContain("R-1 (確かめ方: 自動) を確かめるテストがありません");

    writeTests(root);
    const ready = only(root);
    expect(ready.coverage.problems).toEqual([]);
    expect(ready.testsState).toBe("unapproved");
    const questions: string[] = [];
    output = [];
    const approved = await runFlowNext(root, undefined, { ...yes, confirm: async (q) => (questions.push(q), true) });
    expect(approved).toMatchObject({ kind: "approved", what: "tests" });
    expect(questions).toEqual(["受注入力.md のテストを承認して、実装に進めますか?"]);
    const shown = output.join("");
    expect(shown).toContain("tests/受注入力.test.ts:2  R-1 締めた月の受注は修正できない");
    expect(shown).toContain("checks/受注.verify.md:3  S-1 受注を登録する");
    // 記録 (既定) では、今のコードで落ちるかを確かめずに承認できる (コミットに red=unchecked と残る)
    expect(shown).toContain("! 新しいテストが今のコードで落ちるかを、まだ確かめていません");
    const implement = only(root);
    expect(implement.stage).toBe("implement");
    expect(flowTrailerLines(root)).toEqual([
      `Tazuna-Flow: 受注入力 stage=implement premise=${implement.fingerprint.slice(0, 12)} tests=${implement.testsFingerprint.slice(0, 12)} red=unchecked`,
    ]);
    const stored = readFlowState(root).state.designs["docs/design/受注入力.md"]?.tests;
    expect(stored?.files.map((f) => f.path)).toEqual(["checks/受注.verify.md", "tests/受注入力.test.ts"]);
    expect(stored?.premise).toBe(implement.fingerprint);

    // 承認したテストを変えた: テストの段に戻り、変わった所を見せて承認し直す
    writeTests(root, TEST_FILE.replace("0 以下", "0 以下か 1000 を超える"));
    const changed = only(root);
    expect(changed).toMatchObject({ stage: "tests", testsState: "changed" });
    expect(describeFlowDesign(changed).join("\n")).toContain("変わったファイル tests/受注入力.test.ts");
    expect(flowTrailerLines(root)[0]).toContain("stage=tests");
    expect(flowTrailerLines(root)[0]).toContain("tests=changed");
    expect((await runFlowNext(root, undefined, yes)).kind).toBe("approved");
    expect(only(root).stage).toBe("implement");

    // 前提を変えて承認し直した: テストは古い前提に対するもの (outdated)
    writeFileSync(
      join(root, "docs", "design", "受注入力.md"),
      design({ rules: ["| R-1 | 締めた月の受注は修正できない | 自動 |", "| R-2 | 数量が 0 以下か 1000 を超えるときは保存しない | 自動 |"] }),
    );
    expect(only(root).stage).toBe("premise");
    expect((await runFlowNext(root, undefined, yes)).kind).toBe("approved");
    expect(only(root)).toMatchObject({ stage: "tests", testsState: "outdated" });
    expect(flowTrailerLines(root)[0]).toContain("tests=outdated");
  });

  it("flow back: 実装 → テスト (テストの承認を取り消す)、テスト → 前提 (前提とテストの承認を取り消す)", async () => {
    const root = project();
    await runFlowNext(root, undefined, yes);
    writeTests(root);
    await runFlowNext(root, undefined, yes);
    expect(only(root).stage).toBe("implement");
    expect(await runFlowBack(root, undefined, yes)).toMatchObject({ kind: "back", to: "tests" });
    expect(only(root)).toMatchObject({ stage: "tests", testsState: "unapproved" });
    expect(await runFlowBack(root, undefined, { confirm: async () => false })).toMatchObject({ kind: "declined" });
    expect(await runFlowBack(root, "受注入力", yes)).toMatchObject({ kind: "back", to: "premise" });
    expect(only(root)).toMatchObject({ stage: "premise", state: "unapproved" });
    expect(await runFlowBack(root, undefined, yes)).toMatchObject({ kind: "nothing" });
    // 取り消した承認は残し、承認し直すときに変わった所を見せるのに使う
    const record = readFlowState(root).state.designs["docs/design/受注入力.md"];
    expect(record?.premise?.revokedAt).toBe("2026-11-29T05:30:00.000Z");
    expect(record?.tests?.revokedAt).toBe("2026-11-29T05:30:00.000Z");
  });

  it("手動だけの設計書はテストの段を飛ばし、前提の承認で実装に進む", async () => {
    const root = project();
    writeFileSync(
      join(root, "docs", "design", "受注入力.md"),
      design({ rules: ["| R-1 | 締めた月の受注は修正できない | 手動(画面で確かめる) |"], scenarios: [] }),
    );
    const questions: string[] = [];
    await runFlowNext(root, undefined, { ...yes, confirm: async (q) => (questions.push(q), true) });
    expect(questions).toEqual(["受注入力.md の前提を承認して、実装に進めますか?"]);
    expect(only(root).stage).toBe("implement");
  });

  it("設計書をまたいで同じ ID があれば、前提を承認しない", async () => {
    const root = project();
    writeFileSync(join(root, "docs", "design", "出荷.md"), design({ rules: ["| R-1 | 出荷済みは取り消せない | 自動 |"], scenarios: [] }));
    const lookup = lookupFlow(root);
    expect(lookup.kind === "found" && lookup.designs.flatMap((d) => d.premise.problems.map((p) => p.message)).join("\n")).toContain("R-1");
    expect((await runFlowNext(root, "受注入力", yes)).kind).toBe("error");
  });

  it("記録 (既定): 段の外の変更も当て、履歴とコミットに残す", async () => {
    const root = project();
    await runFlowNext(root, undefined, yes);
    expect(await applyCommand([changesFile(...codeChange("1", "2")), "--root", root, "--yes"])).toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("limit = 2");
    expect(output.join("")).toContain("開発の流れ: テストの段 (docs/design/受注入力.md)。段の外の変更 1 件");
    expect(await commitCommand(["--root", root])).toBe(0);
    const body = git(root, "log", "-1", "--format=%B");
    expect(body.trimEnd().split("\n").at(-1)).toBe(`Tazuna-Flow: 受注入力 stage=tests premise=${only(root).fingerprint.slice(0, 12)} tests=unapproved outside=1`);
    expect(output.join("")).toContain("開発の流れ: 受注入力 テストの段 (段の外の変更 1 ファイル)");
  });

  it("標準: 段の外の変更があれば何も当てず、出し直しを頼むレポートを出す。テストだけなら当てる", async () => {
    // 標準では、自動で確かめる業務ルールに例が無いと前提を承認しない
    const root = project({ flow: { strictness: "standard" } }, design({ examples: STAGE_EXAMPLES }));
    expect(await runFlowNext(root, undefined, yes)).toMatchObject({ kind: "approved", what: "premise" });
    output = [];
    const mixed = changesFile(
      ...codeChange("1", "2"),
      "",
      "### FILE: tests/受注入力.test.ts (create)",
      "<<<<<<< CONTENT",
      ...TEST_FILE.split("\n").slice(0, -1),
      ">>>>>>> END",
    );
    expect(await applyCommand([mixed, "--root", root, "--yes"])).toBe(1);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("limit = 1");
    expect(existsSync(join(root, "tests", "受注入力.test.ts"))).toBe(false);
    const report = output.join("");
    expect(report).toContain("## この段で変えられないファイル");
    expect(report).toContain("- src/order.ts (テスト以外のコード。");

    const testsOnly = changesFile("R-1 のテスト", "", "### FILE: tests/受注入力.test.ts (create)", "<<<<<<< CONTENT", ...TEST_FILE.split("\n").slice(0, -1), ">>>>>>> END");
    expect(await applyCommand([testsOnly, "--root", root, "--yes"])).toBe(0);
    expect(existsSync(join(root, "tests", "受注入力.test.ts"))).toBe(true);
  });

  it("標準の実装の段: 前提の変更とコードを混ぜた changes.md は当てない。quick のパックの後は段を分けない", async () => {
    // 標準ではテストが今のコードで落ちるかを確かめるまでテストを承認しないので、記録で承認してから標準にする
    const root = project();
    await runFlowNext(root, undefined, yes);
    writeTests(root);
    await runFlowNext(root, undefined, yes);
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, flow: { strictness: "standard" } }));
    output = [];
    const mixed = changesFile(
      ...codeChange("1", "1000"),
      "",
      "### FILE: docs/design/受注入力.md (replace)",
      "<<<<<<< SEARCH",
      "| R-2 | 数量が 0 以下のときは保存しない | 自動 |",
      "=======",
      "| R-2 | 数量が 0 以下か 1000 を超えるときは保存しない | 自動 |",
      ">>>>>>> REPLACE",
    );
    expect(await applyCommand([mixed, "--root", root, "--yes"])).toBe(1);
    expect(output.join("")).toContain("## 前提の変更と、ほかの変更が混ざっています");
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("limit = 1;");

    // pack --quick の後 (小さな変更): テストとコードを 1 つの changes.md で当てる
    recordFlowSession(root, { stage: "quick", design: null, packedAt: new Date().toISOString() });
    const quick = changesFile(
      ...codeChange("1", "3"),
      "",
      "### FILE: tests/order.test.ts (create)",
      "<<<<<<< CONTENT",
      'it("limit は 3", () => {});',
      ">>>>>>> END",
    );
    expect(await applyCommand([quick, "--root", root, "--yes"])).toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("limit = 3");
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toContain("Tazuna-Flow: 受注入力 stage=quick");
  });

  it("changes.md で設定の flow (厳しさ) は変えられない (記録でも)。ほかの項目は変えられる", async () => {
    const root = project();
    const config = readFileSync(join(root, "tazuna.config.json"), "utf8");
    const toStandard = changesFile(
      "厳しさを変える",
      "",
      "### FILE: tazuna.config.json (rewrite)",
      "<<<<<<< CONTENT",
      JSON.stringify({ kind: "generic", docs: true, flow: { strictness: "record" }, include: ["**/*.ts"] }),
      ">>>>>>> END",
    );
    output = [];
    expect(await applyCommand([toStandard, "--root", root, "--yes"])).toBe(1);
    expect(readFileSync(join(root, "tazuna.config.json"), "utf8")).toBe(config);
    expect(output.join("")).toContain("flow (開発の流れの厳しさ) を変えています");
    const include = changesFile(
      "include を足す",
      "",
      "### FILE: tazuna.config.json (rewrite)",
      "<<<<<<< CONTENT",
      JSON.stringify({ kind: "generic", docs: true, include: ["**/*.ts"] }),
      ">>>>>>> END",
    );
    expect(await applyCommand([include, "--root", root, "--yes"])).toBe(0);
  });

  it("chooseStage: パックを作った設計書の段、無ければ前提の段・テストの段を先に。<flow> に段と ID ごとのテストを書く", async () => {
    const root = project();
    await runFlowNext(root, undefined, yes);
    writeTests(root);
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") throw new Error("no flow");
    expect(chooseStage(lookup.designs, null, false)).toMatchObject({ stage: "tests" });
    expect(chooseStage(lookup.designs, null, true)).toEqual({ stage: "quick", design: null });
    const block = renderFlowBlock(lookup.designs, "tests", lookup.designs[0]!);
    expect(block).toContain("今の段: テスト (設計書 docs/design/受注入力.md)");
    expect(block).toContain("R-1");
    expect(block).toContain("tests/受注入力.test.ts");
    await runFlowNext(root, undefined, yes);
    const implement = lookupFlow(root);
    if (implement.kind !== "found") throw new Error("no flow");
    const done = renderFlowBlock(implement.designs, "implement", implement.designs[0]!);
    expect(done).toContain("今の段: 実装");
    expect(readFileSync(flowStatePath(root), "utf8")).toContain('"tests"');
  });
});
