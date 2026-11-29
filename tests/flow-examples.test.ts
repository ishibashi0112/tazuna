/**
 * 開発の流れの段階 2c (v0.34.0): 業務ルールの例 (設計書の「R-1 例2」の行)。前提として読み、人が承認する。
 * テストは例ごとに書き (名前の「R-1 例2」)、対応表で足りない例を止める
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describePremiseForApproval, describeTestsForApproval, lookupFlow, renderFlowBlock, runFlowNext, type FlowDesign } from "../src/commands/flow.ts";
import { diffPremise, exampleText, numbersIn, parsePremise, premiseFingerprint, storedItems } from "../src/core/flow.ts";
import { buildCoverage, describeCoverageRow, findIdReferences } from "../src/core/flow-tests.ts";

const doc = (...lines: string[]): string => lines.join("\n");

function design(examples: string[] | null, rules?: string[]): string {
  return doc(
    "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
    "# 受注の検証 設計書 v1.0",
    "",
    "### 1-1. 目的",
    "",
    "1. ありえない受注を受け付けない",
    "",
    "### 1-4. 業務ルール",
    "",
    "| ID | ルール(〜のとき、〜する) | 確かめ方 |",
    "|---|---|---|",
    ...(rules ?? [
      "| R-1 | 数量が 1 より小さいか 9999 より大きいとき、受け付けない | 自動 |",
      "| R-4 | 金額が 1,000,000 円を超えるとき、承認が要るとする | 自動 |",
    ]),
    "",
    ...(examples === null ? [] : ["| 例 | 入力・状況 | 期待する結果 |", "|---|---|---|", ...examples, ""]),
    "### 1-5. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|",
    "| S-1 | 正しい受注 | 得意先が有効 | 数量 5 で検証 | エラーなし | 自動 |",
    "",
  );
}

const EXAMPLES = [
  "| R-1 例1 | 数量 0 | 受け付けない |",
  "| R-1 例2 | 数量 1 | 受け付ける |",
  "| R-1 例3 | 数量 9999 | 受け付ける |",
  "| R-1 例4 | 数量 10000 | 受け付けない |",
  "| R-4 例1 | 金額 1,000,000 円 | 承認は要らない |",
  "| R-4 例2 | 金額 1,000,001 円 | 承認が要る |",
];

describe("業務ルールの例を前提として読む", () => {
  it("「R-1 例2」の行を例として読み、ルールの ID にはしない。見出しで列を名付ける", () => {
    const premise = parsePremise(design(EXAMPLES));
    expect(premise.items.map((i) => i.id)).toEqual(["R-1", "R-4", "S-1"]);
    expect(premise.examples.map((e) => [e.id, e.itemId, e.number])).toEqual([
      ["R-1 例1", "R-1", 1],
      ["R-1 例2", "R-1", 2],
      ["R-1 例3", "R-1", 3],
      ["R-1 例4", "R-1", 4],
      ["R-4 例1", "R-4", 1],
      ["R-4 例2", "R-4", 2],
    ]);
    expect(premise.examples[4]?.fields).toEqual([
      { name: "入力・状況", value: "金額 1,000,000 円" },
      { name: "期待する結果", value: "承認は要らない" },
    ]);
    expect(exampleText(premise.examples[4] as (typeof premise.examples)[number])).toBe("金額 1,000,000 円 → 承認は要らない");
    expect(premise.problems).toEqual([]);
    // 全角・空白なし・先頭の 0 もそろえる
    const loose = parsePremise(design(["| Ｒ－１例０２ | 数量 1 | 受け付ける |"]));
    expect(loose.examples[0]?.id).toBe("R-1 例2");
  });

  it("表に無い ID の例・同じ番号の例・ひな型のまま・中身の空は承認しない。例の無い自動のルールは warning", () => {
    const premise = parsePremise(
      design([
        "| R-1 例1 | 数量 0 | 受け付けない |",
        "| R-1 例1 | 数量 1 | 受け付ける |",
        "| R-9 例1 | 数量 2 | 受け付ける |",
        "| R-1 例2 | <例: 入力> | <例: 結果> |",
        "| R-1 例3 | | |",
      ]),
    );
    const errors = premise.problems.filter((p) => p.severity === "error").map((p) => p.message);
    expect(errors).toEqual([
      expect.stringContaining("R-1 例1 が 2 か所にあります"),
      expect.stringContaining("R-9 例1 (19 行目) の R-9 が業務ルール・場面の表にありません"),
      expect.stringContaining("R-1 例2 (20 行目) にひな型の記入例"),
      expect.stringContaining("R-1 例3 (21 行目) の中身が空です"),
    ]);
    const missing = premise.problems.find((p) => p.code === "missing-example");
    expect(missing?.severity).toBe("warning");
    expect(missing?.message).toContain("例の無い業務ルールがあります: R-4 (");
    // 手動だけで確かめるルールには例を求めない
    const manual = parsePremise(design(null, ["| R-1 | 承認の画面に上長の名前を出す | 手動(画面で確かめる) |"]));
    expect(manual.problems.filter((p) => p.code === "missing-example")).toEqual([]);
  });

  it("ルールにある値ちょうどの例が無ければ warning (以上か超えるかの読み違いが見えない)。万の書き方もそろえる", () => {
    const premise = parsePremise(design(["| R-1 例1 | 数量 0 | 受け付けない |", "| R-4 例1 | 金額 1,000,001 円 | 承認が要る |"]));
    const messages = premise.problems.map((p) => p.message);
    expect(messages).toContain("R-1 のルールにある値 1・9999 ちょうどの例がありません (境目ちょうどの扱い (以上か超えるか など) を例で決めると、読み違いに気づけます)");
    expect(messages.some((m) => m.startsWith("R-4 のルールにある値 1000000"))).toBe(true);
    const man = parsePremise(design(["| R-4 例1 | 金額 100 万円 | 承認は要らない |"], ["| R-4 | 金額が 1,000,000 円を超えるとき、承認が要る | 自動 |"]));
    expect(man.problems).toEqual([]);
  });

  it("数の値: 桁区切り・万を外してそろえ、英字に続く数字・日付・時刻は値とみなさない", () => {
    expect(numbersIn("金額が 1,000,000 円を超える")).toEqual(["1000000"]);
    expect(numbersIn("100 万円以上・1.5 倍・9999")).toEqual(["1000000", "1.5", "9999"]);
    expect(numbersIn("得意先 C008・2026-03-15・10:30・v2")).toEqual([]);
    expect(numbersIn("§1-4 の例2 のとおり、第 3 の 4 つの項目がすべて同じとき")).toEqual([]);
  });

  it("指紋: 例の無い設計書は 0.33.0 までと同じ。例を変えれば変わり、変わった例を名指しする", () => {
    const plain = parsePremise(design(null));
    const old = createHash("sha256")
      .update(
        JSON.stringify({
          purpose: plain.purpose,
          outOfScope: plain.outOfScope,
          items: plain.items.map((item) => [item.id, item.fields.map((f) => [f.name, f.value])]),
        }),
        "utf8",
      )
      .digest("hex");
    expect(premiseFingerprint(plain)).toBe(old);
    const before = parsePremise(design(EXAMPLES));
    const after = parsePremise(design(EXAMPLES.map((l) => l.replace("| R-4 例1 | 金額 1,000,000 円 | 承認は要らない |", "| R-4 例1 | 金額 1,000,000 円 | 承認が要る |"))));
    expect(premiseFingerprint(after)).not.toBe(premiseFingerprint(before));
    expect(premiseFingerprint(before)).not.toBe(premiseFingerprint(plain));
    const diff = diffPremise({ items: storedItems(before), purpose: before.purpose, outOfScope: before.outOfScope }, after);
    expect(diff.changed).toEqual(["R-4 例1"]);
  });
});

describe("例を指すテストと、例ごとの対応表", () => {
  it("ID の直後の「例2」「例1・例3」と、`R1_例2_`・`S3_R2_例1_` (最後の ID の例) を拾う。「例外」は例ではない", () => {
    const refs = findIdReferences(
      "tests/orderCheck.test.ts",
      doc(
        'test("R-1 例2 数量 1 は受け付ける", () => {});',
        'test("R-1 例1・例4 数量が範囲の外なら受け付けない", () => {});',
        "<Fact> Public Sub R1_例3_数量9999は受け付ける()",
        "Public Sub S3_R4_例1_例2_承認の境目()",
        'test("R-4 例外のときも落ちない", () => {});',
        'test("R-4 例 1, 2 の金額 100 件", () => {});',
      ),
    );
    expect(refs.map((r) => [r.id, r.line, r.examples])).toEqual([
      ["R-1", 1, [2]],
      ["R-1", 2, [1, 4]],
      ["R-1", 3, [3]],
      ["S-3", 4, []],
      ["R-4", 4, [1, 2]],
      ["R-4", 5, []],
      ["R-4", 6, [1, 2]],
    ]);
    const verify = findIdReferences("checks/受注.verify.md", doc("# 受注", "", "## R-4 例2 大きな受注を登録する", ""));
    expect(verify.map((r) => [r.id, r.examples])).toEqual([["R-4", [2]]]);
  });

  it("確かめ方が自動の例にテストが無ければ承認しない。設計書に無い例の番号は warning。廃止の例と手動の例は要らない", () => {
    const premise = parsePremise(
      design(
        [...EXAMPLES, "| R-1 例5 | 廃止: 数量 -1 | 受け付けない |"],
        [
          "| R-1 | 数量が 1 より小さいか 9999 より大きいとき、受け付けない | 自動 |",
          "| R-4 | 金額が 1,000,000 円を超えるとき、承認が要るとする | 自動 |",
          "| R-5 | 承認が要る受注は画面に印を出す | 手動(画面) |",
        ],
      ).replace("| R-4 例2 | 金額 1,000,001 円 | 承認が要る |", "| R-4 例2 | 金額 1,000,001 円 | 承認が要る |\n| R-5 例1 | 承認が要る受注を開く | 印が出る |"),
    );
    const refs = findIdReferences(
      "tests/orderCheck.test.ts",
      doc('test("R-1 例1・例2・例4 数量の境目", () => {});', 'test("R-4 例1・例2 承認の境目", () => {});', 'test("R-4 例7 無い例", () => {});', 'test("S-1 正しい受注", () => {});'),
    );
    const coverage = buildCoverage(premise, refs, new Set(["R-1", "R-4", "R-5", "S-1"]));
    const errors = coverage.problems.filter((p) => p.severity === "error").map((p) => p.message);
    expect(errors).toEqual([expect.stringContaining("R-1 の例を確かめるテスト・手順がありません: R-1 例3 (数量 9999 → 受け付ける) (テストの名前の R-1 の後に例の番号を書きます (例: R-1 例3。")]);
    expect(coverage.problems.some((p) => p.severity === "warning" && p.message.includes("R-4 例7 (tests/orderCheck.test.ts:3)"))).toBe(true);
    const r1 = coverage.rows.find((r) => r.item.id === "R-1");
    expect(r1?.examples.map((e) => [e.example.id, e.missing])).toEqual([
      ["R-1 例1", false],
      ["R-1 例2", false],
      ["R-1 例3", true],
      ["R-1 例4", false],
      ["R-1 例5", false],
    ]);
    expect(describeCoverageRow(r1 as NonNullable<typeof r1>)).toEqual([
      "✗ R-1  [自動]",
      "      tests/orderCheck.test.ts:1  R-1 例1・例2・例4 数量の境目",
      "      例1 ✓ 数量 0 → 受け付けない  (tests/orderCheck.test.ts:1)",
      "      例2 ✓ 数量 1 → 受け付ける  (tests/orderCheck.test.ts:1)",
      "      例3 ✗ 数量 9999 → 受け付ける  (テスト・手順なし)",
      "      例4 ✓ 数量 10000 → 受け付けない  (tests/orderCheck.test.ts:1)",
      "      例5   廃止",
    ]);
    const r5 = coverage.rows.find((r) => r.item.id === "R-5");
    expect(r5?.examples.map((e) => e.missing)).toEqual([false]);
    expect(describeCoverageRow(r5 as NonNullable<typeof r5>)).toContain("      例1   承認が要る受注を開く → 印が出る  (手動で確かめる)");
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("例の承認 (flow next) と <flow> の表", () => {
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

  function git(root: string, ...args: string[]): void {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
  }
  function project(designText: string, config: Record<string, unknown> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-examples-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, ...config }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注の検証.md"), designText);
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
  const yes = { confirm: async () => true, now: new Date("2026-11-29T06:00:00Z") };
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };

  it("前提の一覧で例をルールの下に並べる。承認し直すときは変わった例に印", async () => {
    const root = project(design(EXAMPLES));
    expect(describePremiseForApproval(only(root))).toEqual([
      "目的:",
      "  1. ありえない受注を受け付けない",
      "業務ルール:",
      "  R-1  数量が 1 より小さいか 9999 より大きいとき、受け付けない  [確かめ方: 自動]",
      "         例1  数量 0 → 受け付けない",
      "         例2  数量 1 → 受け付ける",
      "         例3  数量 9999 → 受け付ける",
      "         例4  数量 10000 → 受け付けない",
      "  R-4  金額が 1,000,000 円を超えるとき、承認が要るとする  [確かめ方: 自動]",
      "         例1  金額 1,000,000 円 → 承認は要らない",
      "         例2  金額 1,000,001 円 → 承認が要る",
      "操作の場面:",
      "  S-1  正しい受注  [確かめ方: 自動]",
      "       前提: 得意先が有効",
      "       操作: 数量 5 で検証",
      "       期待する結果: エラーなし",
    ]);
    expect(await runFlowNext(root, undefined, yes)).toMatchObject({ kind: "approved", what: "premise" });
    writeFileSync(join(root, "docs", "design", "受注の検証.md"), design(EXAMPLES.map((l) => l.replace("承認は要らない", "承認が要る"))));
    const lines = describePremiseForApproval(only(root));
    expect(lines[0]).toContain("からの変更: 変更 R-4 例1");
    expect(lines).toContain("~        例1  金額 1,000,000 円 → 承認が要る");
  });

  it("記録では例の無いルールを知らせて承認できる。標準では承認しない", async () => {
    const recorded = project(design(null));
    expect(await runFlowNext(recorded, undefined, yes)).toMatchObject({ kind: "approved", what: "premise" });
    expect(output.join("")).toContain("! 例の無い業務ルールがあります: R-1, R-4");
    output = [];
    const strict = project(design(null), { flow: { strictness: "standard" } });
    const refused = await runFlowNext(strict, undefined, yes);
    expect(refused).toMatchObject({ kind: "error" });
    expect(output.join("")).toContain("✗ 例の無い業務ルールがあります: R-1, R-4");
    // 例を足せば承認できる
    writeFileSync(join(strict, "docs", "design", "受注の検証.md"), design(EXAMPLES));
    expect(await runFlowNext(strict, undefined, yes)).toMatchObject({ kind: "approved", what: "premise" });
  });

  it("テストの一覧と <flow> の表に例ごとの行を出し、足りない例があればテストを承認しない", async () => {
    const root = project(design(EXAMPLES));
    await runFlowNext(root, undefined, yes);
    mkdirSync(join(root, "tests"));
    writeFileSync(
      join(root, "tests", "orderCheck.test.ts"),
      doc('test("R-1 例1・例2・例4 数量の境目", () => {});', 'test("R-4 例1・例2 承認の境目", () => {});', 'test("S-1 正しい受注", () => {});', ""),
    );
    const d = only(root);
    const approval = describeTestsForApproval(d);
    expect(approval).toContain("      例3 ✗ 数量 9999 → 受け付ける  (テスト・手順なし)");
    const block = renderFlowBlock([d], "tests", d);
    expect(block).toContain("| R-1 例3 | 数量 9999 → 受け付ける | (足りない: テスト・手順) |");
    expect(block).toContain("| R-4 例1 | 金額 1,000,000 円 → 承認は要らない | tests/orderCheck.test.ts: R-4 例1・例2 承認の境目 |");
    expect(await runFlowNext(root, undefined, yes)).toMatchObject({ kind: "error" });
    expect(output.join("")).toContain("✗ R-1 の例を確かめるテスト・手順がありません: R-1 例3 (数量 9999 → 受け付ける)");
    writeFileSync(
      join(root, "tests", "orderCheck.test.ts"),
      doc('test("R-1 例1・例2・例4 数量の境目", () => {});', 'test("R-1 例3 数量 9999 は受け付ける", () => {});', 'test("R-4 例1・例2 承認の境目", () => {});', 'test("S-1 正しい受注", () => {});', ""),
    );
    expect(await runFlowNext(root, undefined, yes)).toMatchObject({ kind: "approved", what: "tests" });
  });
});
