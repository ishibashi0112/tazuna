/**
 * 文書の検査 (core/docs-check.ts の checkDocs。v0.35.0、0.43.0 でコードを正にする形へ)。
 * 必須の章・ひな型の残り・大きさ・仕様書の ID とテスト・対象ファイル。どれも知らせるだけ (warning)
 */
import { describe, expect, it } from "vitest";
import {
  checkDocs,
  describeDocsCounts,
  describeDocsIssues,
  isLegacySpecLayout,
  LEGACY_SPEC_MESSAGE,
  normalizeTitle,
  readSpecIds,
  type CheckedDoc,
  type DocsCheckInput,
  type DocsIssue,
} from "../src/core/docs-check.ts";
import { findIdReferences } from "../src/core/id-refs.ts";
import { DOC_TEMPLATES } from "../src/pack/assets/docTemplates.ts";

const doc = (...lines: string[]): string => lines.join("\n");

const DESIGN = doc(
  "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
  "# 受注入力 設計書 v0.2",
  "",
  "### 1-4. 業務ルール",
  "",
  "| ID | ルール(〜のとき、〜する) |",
  "|---|---|",
  "| R-5 | 数量が 999 を超えるときは確認を出す |",
  "",
);

/** ひな型の章をすべて埋めた仕様書 (ID の行と対象ファイルは引数で替える) */
function spec(over: { rules?: string[]; examples?: string[]; scenarios?: string[]; tests?: string[]; targets?: string[]; extra?: string[] } = {}): string {
  return doc(
    "# 受注入力 仕様書",
    "",
    "最終更新: 2026/12/12",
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
    "## 3. 画面構成",
    "",
    "| 項目(画面に出る名前) | 種類(入力欄・一覧・ボタン など) | 入力の決まり | 初期値 | コントロール名 |",
    "|---|---|---|---|---|",
    "| 数量 | 入力欄 | 必須・1〜999 | 空 | txtQty |",
    "",
    "## 4. 操作と処理の流れ",
    "",
    "### 保存ボタン(btnSave_Click)",
    "",
    "- 操作できるとき: 得意先を選んだとき",
    "",
    "1. 数量をチェックする(R-2)。合わなければ M-1 を出して止める",
    "2. 受注を保存する(§6)",
    "",
    "## 5. 業務ルールと例",
    "",
    "| ID | ルール(〜のとき、〜する) | 根拠 |",
    "|---|---|---|",
    ...(over.rules ?? ["| R-1 | 締めた月の受注は修正できない | 判断の記録 |", "| R-2 | 数量が 0 以下のときは保存しない | 判断の記録 |"]),
    "",
    "| 例 | 入力・状況 | 結果 |",
    "|---|---|---|",
    ...(over.examples ?? ["| R-2 例1 | 数量 0 | 保存しない |", "| R-2 例2 | 数量 1 | 保存する |"]),
    "",
    "## 6. DB の読み書き",
    "",
    "| テーブル | 列 | 読み / 書き | どの操作で | 入れる値・条件 |",
    "|---|---|---|---|---|",
    "| 受注 | 数量 | 書き | 保存 | 画面の数量 |",
    "",
    "## 7. エラー時・メッセージ一覧",
    "",
    "| # | 状況 | 表示する文言(コードのまま) | その後 |",
    "|---|---|---|---|",
    "| M-1 | 数量が 0 以下 | 数量を入力してください | 止める |",
    "",
    "## 8. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 |",
    "|---|---|---|---|---|",
    ...(over.scenarios ?? ["| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える |"]),
    "",
    "## 9. 未実装・既知の制限",
    "",
    "- 一括登録はまだ無い",
    "",
    "## 10. 判断の記録",
    "",
    "| 日付 | 判断 | 理由 |",
    "|---|---|---|",
    "| 2026/12/12 | 締めた月は直せない | 経理の確定後に数が変わるため |",
    "",
    "## 11. テスト",
    "",
    "| ID | テスト(ファイルとテスト名) | DB の確認・手動確認 |",
    "|---|---|---|",
    ...(over.tests ?? ["| R-1 | tests/受注入力.test.ts R-1 | |", "| R-2 | tests/受注入力.test.ts R-2 例1・例2 | |", "| S-1 | tests/受注入力.test.ts S-1 | |"]),
    "",
    "## 12. 更新履歴",
    "",
    "| 日付 | 変わったこと |",
    "|---|---|",
    "| 2026/12/12 | 初版 |",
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

function input(over: Partial<DocsCheckInput> & { specText?: string } = {}): DocsCheckInput {
  const { specText, ...rest } = over;
  const docs: CheckedDoc[] = [
    { kind: "design", path: "docs/design/受注入力.md", content: DESIGN },
    { kind: "spec", path: "docs/spec/受注入力.md", content: specText ?? spec() },
  ];
  return {
    docs,
    templates: { spec: DOC_TEMPLATES.spec, handoff: DOC_TEMPLATES.handoff, rules: DOC_TEMPLATES.rules },
    refs,
    exists: (p) => p === "src/order.ts",
    ...rest,
  };
}

describe("必須の章・ひな型の残り", () => {
  it("埋めた仕様書は指摘なし (設計書の章は見ない)", () => {
    expect(checkDocs(input()).issues).toEqual([]);
    const templateDesign: CheckedDoc = { kind: "design", path: "docs/design/新規.md", content: DOC_TEMPLATES.design };
    expect(checkDocs({ ...input(), docs: [templateDesign, ...input().docs] }).issues).toEqual([]);
  });

  it("ひな型のままの仕様書は、空の章・記入指示・記入例・日付の記入例を知らせる (止めない)", () => {
    const result = checkDocs(input({ specText: DOC_TEMPLATES.spec }));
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
    const text = spec()
      .replace("## 9. 未実装・既知の制限\n\n- 一括登録はまだ無い\n", "")
      .replace("## 7. エラー時・メッセージ一覧", "## 7. エラーのとき")
      .replace("| 2026/12/12 | 締めた月は直せない | 経理の確定後に数が変わるため |", "該当なし");
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => i.message)).toEqual([
      "ひな型の章「7. エラー時・メッセージ一覧」がありません (該当しなければ章を残して「該当なし」と書きます)",
      "ひな型の章「9. 未実装・既知の制限」がありません (該当しなければ章を残して「該当なし」と書きます)",
    ]);
    expect(normalizeTitle("## 4. 操作と処理の流れ(機能ごと)".slice(3))).toBe("操作と処理の流れ");
    expect(normalizeTitle("§11-2. テスト")).toBe("テスト");
  });

  it("前の版 (0.42.0 まで) のひな型の章立ての仕様書は、足りない章を並べず 1 つの知らせにまとめる (0.44.0)", () => {
    const legacy = doc(
      "# 受注入力 仕様書",
      "## 1. 概要", "受注を入力する。",
      "## 2. 用語", "該当なし",
      "## 3. 画面と操作", "### 3-1. 画面構成", "一覧と保存ボタン。",
      "## 4. 機能一覧", "| ID | 機能 |", "|---|---|", "| F-1 | 保存 |",
      "## 5. 処理フロー(機能ごと)", "1. 保存する",
      "## 6. データ", "該当なし",
      "## 7. 業務ルール・制約", "| ID | ルール |", "|---|---|", "| R-1 | 締めた月は保存しない |",
      "## 8. エラー時・0 件時の振る舞い", "該当なし",
      "## 9. 設計からの意図的な逸脱", "なし",
      "## 10. テスト", "該当なし",
      "## 11. 未実装・既知の制限", "なし",
      "## 12. 更新履歴", "- 初版",
      "## 13. 対象ファイル", "| ファイル | 役割 |", "|---|---|", "| src/order.ts | 画面 |",
      "",
    );
    expect(isLegacySpecLayout(legacy)).toBe(true);
    expect(isLegacySpecLayout(spec())).toBe(false);
    expect(isLegacySpecLayout(DOC_TEMPLATES.spec)).toBe(false);
    const issues = checkDocs(input({ specText: legacy })).issues.filter((i) => i.path === "docs/spec/受注入力.md");
    expect(issues.map((i) => [i.code, i.message])).toEqual([["legacy-layout", LEGACY_SPEC_MESSAGE]]);
    // ひな型を前の章立てで上書きしているプロジェクトでは、足りない章が無いので今までどおり (指摘なし)
    const legacyTemplate = legacy
      .split("\n")
      .filter((line) => line.startsWith("## "))
      .join("\n\n");
    const own = checkDocs({ ...input({ specText: legacy }), templates: { spec: legacyTemplate, handoff: DOC_TEMPLATES.handoff, rules: DOC_TEMPLATES.rules } });
    expect(own.issues.filter((i) => i.path === "docs/spec/受注入力.md")).toEqual([]);
    // 前の章が 1 つだけ (今の章立てで名前を変えただけ) なら、今までどおり章ごとに知らせる
    const renamed = spec().replace("## 3. 画面構成", "## 3. 画面と操作");
    expect(checkDocs(input({ specText: renamed })).issues.map((i) => i.code)).toEqual(["missing-chapter"]);
  });

  it("「-」だけの箇条・ひな型と同じ行・コメントだけの章は中身とみなさない。コードブロックの中の見出しは章にしない", () => {
    const text = spec({ targets: ["| | |"] })
      .replace("- 一括登録はまだ無い", "-\n<!-- ## 偽の章 -->")
      .replace("| 締め | 月末の売上の確定 |", "| 締め | 月末の売上の確定 |\n\n```\n## 12. 更新履歴\n```")
      .replace(/## 12\. 更新履歴\n\n\| 日付[^]*?初版 \|\n/, "")
      .replace("| 受注 | 数量 | 書き | 保存 | 画面の数量 |", "| | | | | |");
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["empty-chapter", "章「6. DB の読み書き」が空です (該当しなければ「該当なし」と書きます)"],
      ["empty-chapter", "章「9. 未実装・既知の制限」が空です (該当しなければ「該当なし」と書きます)"],
      ["missing-chapter", "ひな型の章「12. 更新履歴」がありません (該当しなければ章を残して「該当なし」と書きます)"],
      ["empty-chapter", "章「13. 対象ファイル」が空です (該当しなければ「該当なし」と書きます)"],
    ]);
  });

  it("大きすぎる文書は知らせる (分ける案内)。済んだ設計書 (status=done) はパックに入れないので見ない", () => {
    const limit = DESIGN.length + 1;
    const issues = checkDocs(input({ sizeLimit: limit })).issues;
    expect(issues.map((i) => [i.code, i.path])).toEqual([["too-large", "docs/spec/受注入力.md"]]);
    expect(issues[0]?.message).toBe(
      `${spec().length.toLocaleString("en-US")} 文字あります (目安 ${limit.toLocaleString("en-US")} 文字。AI チャットの本文に貼れる大きさの 4 分の 1)。終わった話は消し (git に残ります)、仕様書は画面・機能ごとに分けてください`,
    );
    const big: CheckedDoc = { kind: "design", path: "docs/design/古い.md", content: "x".repeat(200), closed: true };
    expect(checkDocs({ ...input(), docs: [big], refs: [], sizeLimit: 100 }).issues).toEqual([]);
    expect(checkDocs({ ...input(), docs: [{ ...big, closed: false }], refs: [], sizeLimit: 100 }).issues.map((i) => i.code)).toEqual(["too-large"]);
  });
});

describe("仕様書の ID とテスト", () => {
  it("業務ルール・場面・例・テストの章の行・対象ファイルを章で見分けて読む (コメントとコードブロック・メッセージの M-1 は読まない)", () => {
    const ids = readSpecIds(
      "docs/spec/受注入力.md",
      spec({ extra: ["<!--", "| R-9 | コメントの中 | |", "-->", "```", "| R-8 | コードの中 | |", "```"] }),
    );
    expect(ids.items.map((r) => r.id)).toEqual(["R-1", "R-2", "S-1"]);
    expect(ids.examples.map((r) => r.id)).toEqual(["R-2 例1", "R-2 例2"]);
    expect(ids.tests[0]).toEqual({ id: "R-1", line: expect.any(Number) as number, retired: false, cells: ["tests/受注入力.test.ts R-1", ""], filled: true, example: false });
    expect(ids.tests.map((t) => t.id)).toEqual(["R-1", "R-2", "S-1"]);
    expect(ids.hasTestChapter).toBe(true);
    expect(ids.targets).toEqual([{ path: "src/order.ts", line: expect.any(Number) as number }]);
    // 対象ファイルの列: ./ と \ をそろえ、ひな型の空の行・記入例は読まない
    const targets = readSpecIds("x.md", spec({ targets: ["| .\\src\\order.ts | 検証 |", "| | |", "| <ファイル> | |", "| - | |"] })).targets;
    expect(targets.map((t) => t.path)).toEqual(["src/order.ts"]);
  });

  it("テストも確認の項目も無い ID・テストの章の中身が空の ID は知らせる。廃止は見ない", () => {
    const text = spec({
      rules: ["| R-1 | 締めた月の受注は修正できない | |", "| R-2 | 数量が 0 以下のときは保存しない | |", "| R-4 | 廃止: 古い | |"],
      tests: ["| R-1 | | |"],
    });
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["empty-chapter", "章「11. テスト」が空です (該当しなければ「該当なし」と書きます)"],
      ["spec-untested", "R-1 を確かめるテスト・確認の項目がありません (「テスト」の章に R-1 の行を書くか、テストの名前の先頭に R-1 を付けます)"],
    ]);
  });

  it("テストの無いプロジェクト (「テスト」の章が該当なし・ID を指すテストも無い) では、ID ごとのテストを求めない", () => {
    const text = spec({ tests: ["該当なし"] });
    expect(checkDocs(input({ specText: text, refs: [] })).issues).toEqual([]);
  });

  it("DB の確認 (verify.md) と手動確認だけのプロジェクトでも、ID ごとのテストを求めない (変更ごとの手順で、前からある ID には無い)", () => {
    const verify = findIdReferences("checks/受注入力.verify.md", "# 受注入力\n\n## 1. S-1 受注を登録する\n");
    const text = spec({ tests: ["| S-1 | 該当なし | checks/受注入力.verify.md の手順 1 |", "| R-2 | - | 手動 |"] });
    expect(checkDocs(input({ specText: text, refs: verify })).issues).toEqual([]);
    // 自動テストの行が 1 つでもあれば、ほかの ID も求める
    const withTest = spec({ tests: ["| S-1 | 該当なし | checks/受注入力.verify.md の手順 1 |", "| R-2 | tests/受注入力.test.ts R-2 | |"] });
    expect(checkDocs(input({ specText: withTest, refs: verify })).issues.map((i) => [i.code, i.message])).toEqual([
      ["spec-untested", "R-1 を確かめるテスト・確認の項目がありません (「テスト」の章に R-1 の行を書くか、テストの名前の先頭に R-1 を付けます)"],
    ]);
  });

  it("テストの章・テストの名前が、どこにも無い ID を指していたら知らせる。設計書で話し合い中の ID は知っている ID", () => {
    const text = spec({ tests: ["| R-1 | x | |", "| R-2 | x | |", "| S-1 | x | |", "| R-5 | tests/x.test.ts | |", "| R-7 | tests/x.test.ts | |"] });
    const extraRefs = findIdReferences("tests/古い.test.ts", 'it("R-9 消した", () => {});\nit("R-9 もう一つ", () => {});\n');
    const issues = checkDocs(input({ specText: text, refs: [...refs, ...extraRefs] })).issues;
    expect(issues.map((i) => [i.code, i.path, i.message])).toEqual([
      ["spec-test-unknown", "docs/spec/受注入力.md", "「テスト」の章の R-7 は、業務ルール・場面の表にありません"],
      ["unknown-ref", "tests/古い.test.ts", "R-9 消した が指す R-9 は、設計書にも仕様書にもありません"],
    ]);
  });
});

describe("対象ファイル", () => {
  it("書いたファイルが無ければ知らせる (グロブは見ない)", () => {
    const text = spec({ targets: ["| src/order.ts | 検証 |", "| src/消した.ts | |", "| src/forms/*.ts | 画面 |"] });
    const issues = checkDocs(input({ specText: text })).issues;
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["missing-target", "対象ファイルの src/消した.ts がありません (名前を変えた・消したなら、この表も直します)"],
    ]);
  });
});

describe("表示", () => {
  it("文書ごとにまとめ、行番号の順に並べる。件数の 1 行", () => {
    const text = spec({ scenarios: [], targets: ["| src/無い.ts | |"] });
    const issues = checkDocs(input({ specText: text })).issues;
    const shown = describeDocsIssues(issues).map((l) => l.replace(/\d+ 行目/, "N 行目"));
    expect(shown).toEqual([
      "docs/spec/受注入力.md",
      "  ! N 行目: 章「8. 操作の場面」が空です (該当しなければ「該当なし」と書きます)",
      "  ! N 行目: 「テスト」の章の S-1 は、業務ルール・場面の表にありません",
      "  ! N 行目: 対象ファイルの src/無い.ts がありません (名前を変えた・消したなら、この表も直します)",
      "tests/受注入力.test.ts",
      "  ! N 行目: S-1 受注を登録する が指す S-1 は、設計書にも仕様書にもありません",
    ]);
    expect(describeDocsCounts(issues)).toBe("確かめるもの 4 件");
    expect(describeDocsCounts([])).toBe("指摘はありません");
    const error: DocsIssue = { severity: "error", code: "missing-target", path: "a.md", line: 1, message: "x" };
    expect(describeDocsCounts([error])).toBe("直すもの 1 件");
  });
});
