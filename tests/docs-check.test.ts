/**
 * 開発の流れの段階 3a (v0.35.0): 文書の検査 (core/docs-check.ts の checkDocs)。
 * 必須の章・ひな型の残り・大きさ・仕様書の ID とテスト・記録の段の設計書の ID が仕様書にあるか・対象ファイル
 */
import { describe, expect, it } from "vitest";
import {
  checkDocs,
  describeDocsCounts,
  describeDocsIssues,
  issuesForDesign,
  normalizeTitle,
  NO_DOCS_CHANGE,
  readSpecIds,
  type CheckedDesign,
  type CheckedDoc,
  type DocsCheckInput,
  type DocsIssue,
} from "../src/core/docs-check.ts";
import { parsePremise } from "../src/core/flow.ts";
import { findIdReferences } from "../src/core/flow-tests.ts";
import { DOC_TEMPLATES } from "../src/pack/assets/docTemplates.ts";

const doc = (...lines: string[]): string => lines.join("\n");

const DESIGN = doc(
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
  "| R-3 | 廃止: 古いルール | 自動 |",
  "",
  "| 例 | 入力・状況 | 期待する結果 |",
  "|---|---|---|",
  "| R-2 例1 | 数量 0 | 保存しない |",
  "| R-2 例2 | 数量 1 | 保存する |",
  "",
  "### 1-5. 操作の場面",
  "",
  "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
  "|---|---|---|---|---|---|",
  "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 |",
  "",
);

/** ひな型の章をすべて埋めた仕様書 (ID の行と対象ファイルは引数で替える) */
function spec(over: { rules?: string[]; examples?: string[]; scenarios?: string[]; tests?: string[]; targets?: string[]; extra?: string[] } = {}): string {
  return doc(
    "# 受注入力 仕様書",
    "",
    "最終更新: 2026/11/29",
    "対象: 受注システム",
    "",
    "## 1. 概要",
    "",
    "- 何をするための画面・機能か: 受注を登録する",
    "- 誰が、どんなときに使うか: 営業が電話で受けたとき",
    "",
    "## 2. 用語",
    "",
    "| 用語 | 意味 |",
    "|---|---|",
    "| 締め | 月末の売上の確定 |",
    "",
    "## 3. 画面と操作",
    "",
    "### 3-4. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 |",
    "|---|---|---|---|---|",
    ...(over.scenarios ?? ["| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える |"]),
    "",
    "## 4. 機能一覧",
    "",
    "該当なし",
    "",
    "## 5. 処理フロー(機能ごと)",
    "",
    "該当なし",
    "",
    "## 6. データ",
    "",
    "| テーブル / ファイル | 読み / 書き | 主な列と意味 | 備考 |",
    "|---|---|---|---|",
    "| 受注 | 書き | 数量 | |",
    "",
    "## 7. 業務ルール・制約",
    "",
    "| ID | ルール(〜のとき、〜する) | 根拠 |",
    "|---|---|---|",
    ...(over.rules ?? ["| R-1 | 締めた月の受注は修正できない | 設計書 §1-4 |", "| R-2 | 数量が 0 以下のときは保存しない | 設計書 §1-4 |"]),
    "",
    "| 例 | 入力・状況 | 期待する結果 |",
    "|---|---|---|",
    ...(over.examples ?? ["| R-2 例1 | 数量 0 | 保存しない |", "| R-2 例2 | 数量 1 | 保存する |"]),
    "",
    "## 8. エラー時・0 件時の振る舞い",
    "",
    "該当なし",
    "",
    "## 9. 設計からの意図的な逸脱",
    "",
    "該当なし",
    "",
    "## 10. テスト",
    "",
    "| ID | 層 | テスト(ファイルとテスト名) | DB の確認・手動確認 |",
    "|---|---|---|---|",
    ...(over.tests ?? ["| R-1 | 関数 | tests/受注入力.test.ts R-1 | |", "| R-2 | 関数 | tests/受注入力.test.ts R-2 例1・例2 | |", "| S-1 | 関数 | tests/受注入力.test.ts S-1 | |"]),
    "",
    "## 11. 未実装・既知の制限",
    "",
    "- 一括登録はまだ無い",
    "",
    "## 12. 更新履歴",
    "",
    "| 日付 | 変更内容 | 対応バッチ |",
    "|---|---|---|",
    "| 2026/11/29 | 初版 | B-1 |",
    "",
    "## 13. 対象ファイル",
    "",
    "| ファイル | 役割 |",
    "|---|---|",
    ...(over.targets ?? ["| `src/order.ts` | 受注の検証 |"]),
    "",
    ...(over.extra ?? []),
  );
}

const TEST_FILE = doc('it("R-2 例1・例2 数量が 0 以下のときは保存しない", () => {});', 'it("S-1 受注を登録する", () => {});', "");
const refs = findIdReferences("tests/受注入力.test.ts", TEST_FILE);

function input(over: Partial<DocsCheckInput> & { stage?: CheckedDesign["stage"]; specText?: string } = {}): DocsCheckInput {
  const docs: CheckedDoc[] = [
    { kind: "design", path: "docs/design/受注入力.md", content: DESIGN },
    { kind: "spec", path: "docs/spec/受注入力.md", content: over.specText ?? spec() },
  ];
  return {
    docs,
    // 設計書の章はひな型 v6 の全章が要るので、ここでは見ない (設計書の章は「設計書の章は…」のテストで見る)
    templates: { spec: DOC_TEMPLATES.spec, handoff: DOC_TEMPLATES.handoff, rules: DOC_TEMPLATES.rules },
    designs: [{ path: "docs/design/受注入力.md", stage: over.stage ?? "record", premise: parsePremise(DESIGN) }],
    refs,
    exists: (p) => p === "src/order.ts",
    rulesPath: "docs/RULES.md",
    ...over,
  };
}

const codes = (issues: readonly DocsIssue[]): string[] => issues.map((i) => `${i.severity}:${i.code}`);

describe("必須の章・ひな型の残り", () => {
  it("埋めた仕様書と記録の段の設計書は指摘なし", () => {
    expect(checkDocs(input()).issues).toEqual([]);
  });

  it("ひな型のままの仕様書は、空の章・記入指示・記入例・日付の記入例を知らせる (止めない)", () => {
    const result = checkDocs(input({ specText: DOC_TEMPLATES.spec, stage: "implement" }));
    const mine = result.issues.filter((i) => i.path === "docs/spec/受注入力.md");
    expect(mine.every((i) => i.severity === "warning")).toBe(true);
    const empty = mine.filter((i) => i.code === "empty-chapter").map((i) => i.message);
    expect(empty).toHaveLength(13);
    expect(empty[0]).toBe("章「1. 概要」が空です (該当しなければ「該当なし」と書きます)");
    expect(mine.find((i) => i.code === "template-comment")?.message).toMatch(/^ひな型の記入指示 \(HTML コメント\) が残っています \(\d+・\d+・\d+ 行目 ほか \d+ か所\)/);
    expect(mine.find((i) => i.code === "placeholder")?.message).toContain("<画面名または機能名>");
    expect(mine.find((i) => i.code === "placeholder")?.message).toContain("YYYY/MM/DD");
    expect(mine.some((i) => i.code === "missing-chapter")).toBe(false);
  });

  it("章が無ければ missing-chapter。名前の番号・括弧の中は見ない。「該当なし」は中身", () => {
    const text = spec().replace("## 9. 設計からの意図的な逸脱\n\n該当なし\n", "").replace("## 5. 処理フロー(機能ごと)", "## 5. 処理の流れ");
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => i.message)).toEqual([
      "ひな型の章「5. 処理フロー(機能ごと)」がありません (該当しなければ章を残して「該当なし」と書きます)",
      "ひな型の章「9. 設計からの意図的な逸脱」がありません (該当しなければ章を残して「該当なし」と書きます)",
    ]);
    expect(normalizeTitle("## 5. 処理フロー(機能ごと)".slice(3))).toBe("処理フロー");
    expect(normalizeTitle("§10-2. テスト")).toBe("テスト");
  });

  it("「-」だけの箇条・空の表・コメントだけの章は中身とみなさない。コードブロックの中の見出しは章にしない", () => {
    const text = spec({ targets: ["| | |"] })
      .replace("該当なし\n\n## 5.", "<!-- ## 偽の章 -->\n\n## 5.")
      .replace("- 一括登録はまだ無い", "-\n```\n## 12. 更新履歴\n```")
      .replace(/## 12\. 更新履歴\n\n\| 日付[^]*?B-1 \|\n/, "");
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => [i.code, i.line, i.message])).toEqual([
      ["empty-chapter", 25, "章「4. 機能一覧」が空です (該当しなければ「該当なし」と書きます)"],
      ["missing-chapter", null, "ひな型の章「12. 更新履歴」がありません (該当しなければ章を残して「該当なし」と書きます)"],
      ["empty-chapter", 75, "章「13. 対象ファイル」が空です (該当しなければ「該当なし」と書きます)"],
    ]);
  });

  it("設計書の章は記録の段・完了の設計書だけを見る (書きかけの設計書は見ない)", () => {
    const templates = { ...DOC_TEMPLATES };
    const docs: CheckedDoc[] = [
      { kind: "design", path: "docs/design/新規.md", content: DOC_TEMPLATES.design },
      { kind: "spec", path: "docs/spec/受注入力.md", content: spec() },
    ];
    expect(checkDocs({ ...input(), templates, docs, designs: [] }).issues).toEqual([]);
    const finishing = checkDocs({ ...input(), templates, docs, designs: [{ path: "docs/design/新規.md", stage: "record", premise: parsePremise(DESIGN) }] });
    const mine = finishing.issues.filter((i) => i.path === "docs/design/新規.md");
    expect(mine.some((i) => i.code === "template-comment")).toBe(true);
    expect(mine.some((i) => i.code === "empty-chapter")).toBe(true);
    expect(mine.some((i) => i.code === "missing-chapter")).toBe(false);
  });

  it("大きすぎる文書は知らせる (分ける案内)", () => {
    const limit = DESIGN.length + 1;
    const issues = checkDocs(input({ sizeLimit: limit })).issues;
    expect(issues.map((i) => [i.code, i.path])).toEqual([["too-large", "docs/spec/受注入力.md"]]);
    expect(issues[0]?.message).toBe(
      `${spec().length.toLocaleString("en-US")} 文字あります (目安 ${limit.toLocaleString("en-US")} 文字。AI チャットの本文に貼れる大きさの 4 分の 1)。終わった話は消し (git に残ります)、仕様書は画面・機能ごとに分けてください`,
    );
  });
});

describe("仕様書の ID とテスト", () => {
  it("業務ルール・場面・例・テストの章の行・対象ファイルを章で見分けて読む (コメントとコードブロックは読まない)", () => {
    const ids = readSpecIds(
      "docs/spec/受注入力.md",
      spec({ extra: ["<!--", "| R-9 | コメントの中 | |", "-->", "```", "| R-8 | コードの中 | |", "```"] }),
    );
    expect(ids.items.map((r) => r.id)).toEqual(["S-1", "R-1", "R-2"]);
    expect(ids.examples.map((r) => r.id)).toEqual(["R-2 例1", "R-2 例2"]);
    expect(ids.tests[0]).toEqual({ id: "R-1", line: expect.any(Number) as number, retired: false, cells: ["関数", "tests/受注入力.test.ts R-1", ""], filled: true, example: false });
    expect(ids.tests.map((t) => t.id)).toEqual(["R-1", "R-2", "S-1"]);
    expect(ids.targets).toEqual([{ path: "src/order.ts", line: expect.any(Number) as number }]);
    // 対象ファイルの列: ./ と \ をそろえ、ひな型の空の行・記入例は読まない
    const targets = readSpecIds("x.md", spec({ targets: ["| .\\src\\order.ts | 検証 |", "| | |", "| <ファイル> | |", "| - | |"] })).targets;
    expect(targets.map((t) => t.path)).toEqual(["src/order.ts"]);
  });

  it("テストも確認の項目も無い ID・テストの章の中身が空の ID は知らせる。廃止は見ない", () => {
    const text = spec({
      rules: ["| R-1 | 締めた月の受注は修正できない | |", "| R-2 | 数量が 0 以下のときは保存しない | |", "| R-4 | 廃止: 古い | |"],
      tests: ["| R-1 | | | |"],
    });
    const issues = checkDocs(input({ specText: text, stage: "implement" })).issues;
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["empty-chapter", "章「10. テスト」が空です (該当しなければ「該当なし」と書きます)"],
      ["spec-untested", "R-1 を確かめるテスト・確認の項目がありません (「テスト」の章に R-1 の行を書くか、テストの名前の先頭に R-1 を付けます)"],
    ]);
  });

  it("テストの章・テストの名前が、どこにも無い ID を指していたら知らせる", () => {
    const text = spec({ tests: ["| R-1 | 関数 | x | |", "| R-2 | 関数 | x | |", "| S-1 | 関数 | x | |", "| R-7 | 関数 | tests/x.test.ts | |"] });
    const extraRefs = findIdReferences("tests/古い.test.ts", 'it("R-9 消した", () => {});\nit("R-9 もう一つ", () => {});\n');
    const issues = checkDocs(input({ specText: text, refs: [...refs, ...extraRefs] })).issues;
    expect(issues.map((i) => [i.code, i.path, i.message])).toEqual([
      ["spec-test-unknown", "docs/spec/受注入力.md", "「テスト」の章の R-7 は、業務ルール・場面の表にありません"],
      ["unknown-ref", "tests/古い.test.ts", "R-9 消した が指す R-9 は、設計書にも仕様書にもありません"],
    ]);
  });
});

describe("記録の段・完了の設計書の ID が仕様書にあるか", () => {
  it("業務ルール・場面・例が無ければ直すもの (error)。廃止の ID は要らないが、仕様書で廃止になっていなければ知らせる", () => {
    const text = spec({
      rules: ["| R-1 | 締めた月の受注は修正できない | |", "| R-3 | 古いルール | |"],
      examples: ["| R-2 例1 | 数量 0 | 保存しない |"],
      scenarios: [],
    });
    const result = checkDocs(input({ specText: text }));
    expect(codes(result.issues)).toEqual([
      // 場面の表が空 (S-1 を移していない)
      "warning:empty-chapter",
      "warning:spec-untested",
      "error:record-missing-id",
      "warning:record-retired",
      "error:record-missing-id",
      "error:record-missing-example",
    ]);
    const errors = result.issues.filter((i) => i.severity === "error");
    expect(errors.map((i) => [i.path, i.line, i.design])).toEqual([
      ["docs/design/受注入力.md", 13, "docs/design/受注入力.md"],
      ["docs/design/受注入力.md", 25, "docs/design/受注入力.md"],
      ["docs/design/受注入力.md", 19, "docs/design/受注入力.md"],
    ]);
    expect(errors[0]?.message).toBe("R-2 (数量が 0 以下のときは保存しない) が仕様書にありません。同じ ID のまま仕様書の業務ルールの表に移してください");
    expect(errors[1]?.message).toBe("S-1 (受注を登録する) が仕様書にありません。同じ ID のまま仕様書の操作の場面の表に移してください");
    expect(errors[2]?.message).toBe("R-2 例2 が仕様書にありません。同じ番号のまま仕様書の例の表に移してください");
    expect(result.issues.find((i) => i.code === "record-retired")?.message).toBe("R-3 は設計書 docs/design/受注入力.md で廃止ですが、仕様書では廃止になっていません");
  });

  it("実装の段の設計書は、仕様書に ID が無くても止めない (まだ移していないのが正しい)", () => {
    const text = spec({ rules: [], examples: [], scenarios: [], tests: [] });
    const issues = checkDocs(input({ specText: text, stage: "implement" })).issues;
    expect(issues.filter((i) => i.severity === "error" || i.code.startsWith("record-"))).toEqual([]);
    // 表の空の章は知らせる (実装の段の仕様書でも、ひな型の章は埋める)
    expect(new Set(issues.map((i) => i.code))).toEqual(new Set(["empty-chapter"]));
  });

  it("仕様書が 2 つに分かれていてもよい (どれかの仕様書にあればそろったとみなす)", () => {
    const docs: CheckedDoc[] = [
      { kind: "design", path: "docs/design/受注入力.md", content: DESIGN },
      { kind: "spec", path: "docs/spec/受注入力.md", content: spec({ scenarios: [] }) },
      { kind: "spec", path: "docs/spec/受注一覧.md", content: spec({ rules: [], examples: [], tests: [] }) },
    ];
    expect(checkDocs({ ...input(), docs }).issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("決まり (RULES.md) が無ければ、記録の段・完了の設計書があるときだけ知らせる", () => {
    expect(codes(checkDocs(input({ rulesPath: null })).issues)).toEqual(["warning:no-rules"]);
    expect(checkDocs(input({ rulesPath: null, stage: "implement" })).issues).toEqual([]);
  });
});

describe("例 (記録の段)", () => {
  it("「テスト」の章の「R-2 例1」の行はテストの行 (例の表に移したことにはしない)。例の表にあれば知らない ID にしない", () => {
    const text = spec({
      examples: ["| R-2 例1 | 数量 0 | 保存しない |"],
      tests: ["| R-1 | 関数 | x | |", "| R-2 例1 | 関数 | tests/a.test.ts R-2 例1 | |", "| R-2 例2 | 関数 | tests/a.test.ts R-2 例2 | |"],
    });
    // 例の行だけでは業務ルールの行にならない (R-2・S-1 の行が無い)
    const result = checkDocs(input({ specText: text }));
    expect(result.specs[0]?.examples.map((e) => e.id)).toEqual(["R-2 例1"]);
    expect(result.specs[0]?.tests.map((t) => [t.id, t.example])).toEqual([["R-1", false], ["R-2 例1", true], ["R-2 例2", true]]);
    expect(result.issues.map((i) => [i.code, i.message.split(" が")[0]])).toEqual([
      ["record-test-row", "仕様書の「テスト」の章に R-2 の行がありません (確かめているテストと、DB の確認・手動確認の項目を書きます)"],
      ["record-test-row", "仕様書の「テスト」の章に S-1 の行がありません (確かめているテストと、DB の確認・手動確認の項目を書きます)"],
      ["record-missing-example", "R-2 例2"],
    ]);
    const unknown = checkDocs(input({ specText: spec({ tests: ["| R-1 | 関数 | x | |", "| R-2 例9 | 関数 | x | |"] }), stage: "implement" }));
    expect(unknown.issues.map((i) => i.message)).toEqual(["「テスト」の章の R-2 例9 は、例の表にありません"]);
  });

  it("例の値・期待する結果が設計書と違えば知らせる (空白・全角半角・文末の「。」は同じとみなす)", () => {
    const same = spec({ examples: ["| R-2 例1 | 数量　0 | **保存しない。** |", "| R-2 例2 | 数量 1 | 保存する | |"] });
    expect(checkDocs(input({ specText: same })).issues).toEqual([]);
    const changed = spec({ examples: ["| R-2 例1 | 数量 0 以下 | 保存しない |", "| R-2 例2 | 数量 1 | 保存する |"] });
    const issues = checkDocs(input({ specText: changed })).issues;
    expect(issues.map((i) => [i.severity, i.code, i.path, i.design])).toEqual([
      ["warning", "record-example-changed", "docs/spec/受注入力.md", "docs/design/受注入力.md"],
    ]);
    expect(issues[0]?.message).toBe(
      "R-2 例1 の値・期待する結果が設計書 (docs/design/受注入力.md の 18 行目) と違います。例は人が承認した値なので、設計書のまま移します (変えるなら設計書の前提を直して承認し直します)",
    );
  });
});

describe("対象ファイル", () => {
  const work = (over: Partial<{ codeFiles: string[]; docsWritten: string[]; noDocsChange: boolean }> = {}) => ({
    "docs/design/受注入力.md": { codeFiles: ["src/order.ts"], docsWritten: ["docs/spec/受注入力.md"], noDocsChange: false, ...over },
  });

  it("書いたファイルが無ければ知らせる (グロブは見ない)", () => {
    const text = spec({ targets: ["| src/order.ts | 検証 |", "| src/消した.ts | |", "| src/forms/*.ts | 画面 |"] });
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["missing-target", "対象ファイルの src/消した.ts がありません (名前を変えた・消したなら、この表も直します)"],
    ]);
  });

  it("実装で変えたコードが対象ファイルに無い・載せた仕様書を更新していなければ知らせる。「docs: 変更なし」なら更新は求めない", () => {
    expect(checkDocs(input({ work: work() })).issues).toEqual([]);
    const unlisted = checkDocs(input({ work: work({ codeFiles: ["src/order.ts", "src/新しい.ts"] }) })).issues;
    expect(unlisted.map((i) => [i.code, i.path, i.message])).toEqual([
      ["target-unlisted", "docs/design/受注入力.md", "src/新しい.ts をこの設計書の実装で変えましたが、どの仕様書の対象ファイルにもありません"],
    ]);
    const stale = checkDocs(input({ work: work({ docsWritten: [] }) })).issues;
    expect(stale.map((i) => [i.code, i.path, i.design])).toEqual([["spec-not-updated", "docs/spec/受注入力.md", "docs/design/受注入力.md"]]);
    expect(stale[0]?.message).toBe("対象ファイル (src/order.ts) をこの設計書の実装で変えましたが、仕様書は更新していません");
    expect(checkDocs(input({ work: work({ docsWritten: [], noDocsChange: true }) })).issues).toEqual([]);
    // 大文字小文字は同一視する (Windows)
    expect(checkDocs(input({ work: work({ codeFiles: ["SRC/Order.ts"] }) })).issues).toEqual([]);
  });

  it("「docs: 変更なし」の行は箇条・全角のコロンでも読む", () => {
    expect(NO_DOCS_CHANGE.test("受注の保存を速くした\n\n- docs: 変更なし (振る舞いは同じ)")).toBe(true);
    expect(NO_DOCS_CHANGE.test("docs：変更なし")).toBe(true);
    expect(NO_DOCS_CHANGE.test("docs を直した")).toBe(false);
  });
});

describe("表示", () => {
  it("文書ごとにまとめ、直すもの (✗) を先に、行番号の順に並べる。件数の 1 行", () => {
    const text = spec({ rules: ["| R-1 | 締めた月の受注は修正できない | |"], scenarios: [] });
    const issues = checkDocs(input({ specText: text })).issues;
    expect(describeDocsIssues(issues)).toEqual([
      "docs/spec/受注入力.md",
      "  ! 17 行目: 章「3. 画面と操作」が空です (該当しなければ「該当なし」と書きます)",
      "docs/design/受注入力.md",
      "  ✗ 13 行目: R-2 (数量が 0 以下のときは保存しない) が仕様書にありません。同じ ID のまま仕様書の業務ルールの表に移してください",
      "  ✗ 25 行目: S-1 (受注を登録する) が仕様書にありません。同じ ID のまま仕様書の操作の場面の表に移してください",
    ]);
    expect(describeDocsCounts(issues)).toBe("直すもの 2 件、確かめるもの 1 件");
    expect(describeDocsCounts(issues.filter((i) => i.severity === "error"))).toBe("直すもの 2 件");
    expect(describeDocsCounts([])).toBe("指摘はありません");
  });

  it("設計書に関わる指摘: その設計書の ID・その ID のある仕様書・引継ぎ書と決まり (ほかの仕様書は入れない)", () => {
    const other = spec({ rules: ["| R-50 | 別の画面のルール | |"], examples: [], scenarios: [], tests: [], targets: ["| src/無い.ts | |"] });
    const docs: CheckedDoc[] = [
      { kind: "design", path: "docs/design/受注入力.md", content: DESIGN },
      { kind: "spec", path: "docs/spec/受注入力.md", content: spec({ targets: ["| src/無い.ts | |"] }) },
      { kind: "spec", path: "docs/spec/別の画面.md", content: other },
      { kind: "rules", path: "docs/RULES.md", content: DOC_TEMPLATES.rules },
    ];
    const design: CheckedDesign = { path: "docs/design/受注入力.md", stage: "record", premise: parsePremise(DESIGN) };
    const result = checkDocs({ ...input(), docs, designs: [design] });
    const paths = new Set(result.issues.map((i) => i.path));
    expect(paths).toEqual(new Set(["docs/spec/受注入力.md", "docs/spec/別の画面.md", "docs/RULES.md"]));
    const mine = new Set(issuesForDesign(result, design, docs).map((i) => i.path));
    expect(mine).toEqual(new Set(["docs/spec/受注入力.md", "docs/RULES.md"]));
  });
});
