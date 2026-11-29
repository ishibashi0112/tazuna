/**
 * 開発の流れの段階 3b (v0.37.0): コードのコメントの検査 (変更の経緯・コメントアウトしたコード・Designer の手書き)、
 * 厳しさ「厳格」(当てる前のコメントと文書の検査・段を進める承認)、理由のコメントの ID (docs check)、verify の
 * 足したコメントの数
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { docsCommand } from "../src/commands/docs.ts";
import { runFlowNext } from "../src/commands/flow.ts";
import {
  addedLineIndexes,
  buildCheckReport,
  checkComments,
  commentedCodeReason,
  commentStats,
  describeCommentStats,
  findCommentIdRefs,
  historyReason,
  lineComments,
  type CommentLanguage,
} from "../src/core/comment-check.ts";
import { checkDocs } from "../src/core/docs-check.ts";
import { parseFlowSettings } from "../src/core/flow-gate.ts";
import { parsePremise } from "../src/core/flow.ts";
import { buildReportMarkdown, RECORD_FORMAT, type VerifyRecord } from "../src/core/verify-report.ts";
import { validateRecord } from "../src/infra/verify.ts";

const doc = (...lines: string[]): string => lines.join("\n");

describe("変更の経緯のコメント (historyReason)", () => {
  it.each([
    "2024/01/05 追加 START",
    "2024/01/05 山田",
    "2024-01-05 yamada",
    "2024-06-10 suzuki: クール便の追加料金",
    "2014/04/01 山田 税率8%対応",
    "20240105 追加",
    "R6.1.5 修正",
    "作成日: 2026/11/02 作成者: 山田",
    "ADD START",
    "MOD END 2023.4.1",
    "▼修正▼",
    "↓↓↓ 追加 ↓↓↓",
    "ここから追加",
    "【修正】",
    "[ADD]",
    "更新履歴:",
    "合計の計算を修正した",
    "単価のチェックを追加しました。",
    "修正済み",
    "以前は Integer だった",
    "Integer から Long に変更",
    "#1234 対応",
    "障害No.45 対応",
    "不具合修正",
    "Ver1.2 で追加",
    "Changed by Tanaka",
    "bug fix for null",
  ])("経緯とみなす: %s", (text) => {
    expect(historyReason(text)).not.toBeNull();
  });

  it.each([
    "R-3: 締めた月は直せない (経理の決まり)",
    "2019/10/01 から軽減税率",
    "2024/03/31 は締め済み",
    "2019/10/01 以降 は 10%",
    "2024-01-01 onwards the rate is 10%",
    "2026/04/01 改正 の税率を使う",
    "追加した項目を保存する",
    "変更前の金額を保持する",
    "税率を変更する",
    "締め日の前は修正できる",
    "全角に対応した比較",
    "0 のときは 1 に変更する",
    "変更した行だけを数える",
    "ステータスを受付から確定に変更する",
    "追加料金を足す",
    "税率変更前の受注",
    "TODO: 後で直す",
    "削除フラグが立った行は除く",
    "previously selected row",
    "fixed values used for tests",
    "updated start time",
    "legacy code path for old clients",
  ])("経緯とみなさない: %s", (text) => {
    expect(historyReason(text)).toBeNull();
  });
});

describe("コメントアウトしたコード (commentedCodeReason)", () => {
  it.each<[string, CommentLanguage]>([
    ["Dim total As Integer = 0", "vb"],
    ["If total > 0 Then", "vb"],
    ["End If", "vb"],
    ["total = total + 1", "vb"],
    ['MsgBox("保存しました")', "vb"],
    ["Me.Close()", "vb"],
    ["Return total", "vb"],
    ["If 金額 > 0 Then", "vb"],
    ["const x = foo();", "js"],
    ["if (x > 0) {", "js"],
    ["}", "js"],
    ["console.log(total);", "js"],
    ["return total;", "js"],
    ["total += item.price", "js"],
    ["await save(order)", "js"],
    ['import { a } from "b";', "js"],
    ["for item in items:", "python"],
    ["x = compute()", "python"],
    ["print(x)", "python"],
    ["SELECT * FROM orders", "sql"],
    ["AND status = 1", "sql"],
  ])("コードとみなす: %s (%s)", (text, language) => {
    expect(commentedCodeReason(text, language)).not.toBeNull();
  });

  it.each<[string, CommentLanguage]>([
    ["Return value is the total", "vb"],
    ["If the order is closed then skip", "vb"],
    ["合計 = 単価 * 数量", "vb"],
    ["End", "vb"],
    ["Case A: when the user cancels", "vb"],
    ["R-3: 締めた月は直せない", "vb"],
    ["return early when empty", "js"],
    ["public API", "js"],
    ["see foo() for details", "js"],
    ["https://example.com/a?b=c", "js"],
    ["getTotal() を呼ぶ", "js"],
    ["e.g. orders", "js"],
    ["Note: x = 1", "js"],
    ["=============", "js"],
    ["for each row in the table", "python"],
    ["SELECT は使わない", "sql"],
    ["and then return", "sql"],
  ])("コードとみなさない: %s (%s)", (text, language) => {
    expect(commentedCodeReason(text, language)).toBeNull();
  });
});

describe("コメントの読み方 (lineComments)", () => {
  it("VB: 文字列の中の ' は読まない。REM と ''' (説明) と、行末のコメント", () => {
    const comments = lineComments("a.vb", ['s = "It\'s"', "REM 古い処理", "''' <summary>合計</summary>", "x = 1 ' 理由", "y = 2"]);
    expect(comments[0]).toBeNull();
    expect(comments[1]).toMatchObject({ text: "古い処理", whole: true, doc: false });
    expect(comments[2]).toMatchObject({ doc: true });
    expect(comments[3]).toMatchObject({ text: "理由", whole: false, start: 6 });
    expect(comments[4]).toBeNull();
  });

  it("TS: ブロックコメントの各行と、文字列の中の //", () => {
    const comments = lineComments("a.ts", ['const url = "http://x";', "/*", " * const old = 1;", " */", "f(); // 理由"]);
    expect(comments[0]).toBeNull();
    expect(comments[2]).toMatchObject({ text: "const old = 1;", whole: true });
    expect(comments[4]).toMatchObject({ text: "理由", whole: false });
  });

  it("SQL: -- と /* */。文字列の中は読まない", () => {
    const comments = lineComments("a.sql", ["SELECT '--x' FROM t -- 理由", "/* 説明 */"]);
    expect(comments[0]).toMatchObject({ text: "理由", whole: false });
    expect(comments[1]).toMatchObject({ text: "説明", whole: true });
  });

  it("コメントを読めない拡張子は見ない", () => {
    expect(lineComments("a.md", ["# 2024/01/05 追加"])).toEqual([null]);
    expect(checkComments([{ path: "a.md", before: null, after: ["<!-- 2024/01/05 追加 -->"] }])).toEqual([]);
  });
});

describe("足した・変えた行だけを見る (checkComments)", () => {
  it("前からある経緯のコメントは対象外。足した行の経緯・コメントアウトしたコードを行番号つきで挙げる", () => {
    const issues = checkComments([
      {
        path: "a.vb",
        before: ["Sub A()", "  ' 2020/01/01 追加 START 古い", "  x = 1", "End Sub"],
        after: ["Sub A()", "  ' 2020/01/01 追加 START 古い", "  x = 1", "  ' y = 2", "  ' 2024/01/05 修正", "  y = 3 ' R-3: 締めた月", "End Sub"],
      },
    ]);
    expect(issues.map((i) => [i.kind, i.line])).toEqual([
      ["commented-code", 4],
      ["history", 5],
    ]);
  });

  it("字下げを変えただけ・場所を移しただけの行は数えない", () => {
    const before = ["' 2020/01/01 山田 修正", "x = 1", "y = 2"];
    const after = ["y = 2", "    ' 2020/01/01 山田 修正", "x = 1"];
    expect(addedLineIndexes(before, after)).toEqual([]);
    expect(checkComments([{ path: "a.vb", before, after }])).toEqual([]);
  });

  it("説明のコメント (/** */・@param・行末の経緯でないもの) は止めない。行末の経緯は挙げる", () => {
    const issues = checkComments([
      {
        path: "b.ts",
        before: null,
        after: ["/**", " * 合計を求める", " * @param x 数量", " */", "export function f(x: number) {", "  // return x * 2;", "  return x; // 2024/01/05 修正", "}"],
      },
    ]);
    expect(issues.map((i) => [i.kind, i.line])).toEqual([
      ["commented-code", 6],
      ["history", 7],
    ]);
  });

  it("Designer.vb: デザイナーの書くコメントと代入は通し、条件分岐・AddHandler を挙げる", () => {
    const issues = checkComments([
      {
        path: "Form1.Designer.vb",
        before: ["Private Sub InitializeComponent()", "End Sub"],
        after: [
          "Private Sub InitializeComponent()",
          "'",
          "'Button1",
          "'",
          'Me.Button1.Text = "OK"',
          "AddHandler Me.Button1.Click, AddressOf Foo",
          "If x Then",
          "End Sub",
        ],
      },
    ]);
    expect(issues.map((i) => [i.kind, i.line])).toEqual([
      ["designer", 6],
      ["designer", 7],
    ]);
  });

  it("足したコメントの数 (verify の報告)", () => {
    const stats = commentStats([
      { path: "a.ts", before: ["x();"], after: ["x();", "// 理由", "y(); // 2024/01/05 修正", "// z();", "z2();", "w();"] },
      { path: "a.md", before: null, after: ["# 見出し"] },
    ]);
    expect(stats).toEqual({ lines: 5, comments: 3, history: 1, commentedCode: 1 });
    expect(describeCommentStats(stats)).toBe("足した行 5 のうちコメント 3 行 (60.0%)・変更の経緯 1・コメントアウトしたコード 1");
  });
});

describe("厳格のレポート (buildCheckReport)", () => {
  it("コメントの指摘・直し方・文書の指摘。行は伏せて載せる", () => {
    const issues = checkComments([{ path: "a.ts", before: null, after: ['// const password = "Zx9!kQ2#mLp7"; 2024/01/05 修正'] }]);
    const mask = (t: string): string => t.replace(/"[^"]*"/g, '"[MASKED]"');
    const report = buildCheckReport({ comments: issues, docs: ['- docs/spec/a.md: "秘密" の行'] }, mask);
    expect(report).toContain("## tazuna の適用結果: コメントと文書の検査で止めました (何も書き込んでいません)");
    expect(report).toContain("- a.ts 1 行目 (変更の経緯。");
    expect(report).toContain('// const password = "[MASKED]"; 2024/01/05 修正');
    expect(report).not.toContain("Zx9!kQ2#mLp7");
    expect(report).toContain("変更の経緯 (日付・担当者・追加 / 修正の印) はコメントに書かず、CHANGES の概要に書きます");
    expect(report).toContain('- docs/spec/a.md: "[MASKED]" の行');
    expect(buildCheckReport({ comments: [], docs: ["- x"] }, mask)).toContain("文書の検査で止めました");
  });
});

describe("理由のコメントの ID (findCommentIdRefs と docs check)", () => {
  it("コメントの中の R-n / S-n だけ。「R-3: 」で始まる書き方を見分ける", () => {
    const refs = findCommentIdRefs("a.vb", ['s = "R-1"', "x = 1 ' R-3: 締めた月は直せない", "' S-2 の画面から呼ぶ (R-10.5 は版数)"]);
    expect(refs.map((r) => [r.id, r.line, r.leading])).toEqual([
      ["R-3", 2, true],
      ["S-2", 3, false],
    ]);
  });

  const SPEC = doc(
    "# 仕様書",
    "",
    "## 7. 業務ルール・制約",
    "",
    "| ID | ルール | 根拠 |",
    "|---|---|---|",
    "| R-1 | 締めた月は直せない | 設計書 |",
    "| R-2 | 廃止 (数量の上限) | 設計書 |",
    "",
  );

  it("廃止の ID を指すコメントと、どこにも無い ID で始まる理由のコメントを挙げる", () => {
    const comments = [
      ...findCommentIdRefs("src/a.vb", ["' R-1: 締めた月は直せない", "' R-2: 上限は 99", "' R-9: 書き違い", "' S-5 の続き"]),
    ];
    const result = checkDocs({ docs: [{ kind: "spec", path: "docs/spec/a.md", content: SPEC }], templates: {}, designs: [], refs: [], exists: () => true, comments });
    const found = result.issues.filter((i) => i.code.startsWith("comment-")).map((i) => [i.code, i.path, i.line]);
    expect(found).toEqual([
      ["comment-retired", "src/a.vb", 2],
      ["comment-unknown", "src/a.vb", 3],
    ]);
  });

  it("ID を使っていないリポジトリでは見ない (別の決まりの R-1 かもしれない)", () => {
    const comments = findCommentIdRefs("src/a.vb", ["' R-9: 要件番号"]);
    const result = checkDocs({ docs: [], templates: {}, designs: [], refs: [], exists: () => true, comments });
    expect(result.issues).toEqual([]);
  });

  it("設計書の廃止も見る", () => {
    const design = parsePremise(doc("| ID | ルール | 確かめ方 |", "|---|---|---|", "| R-1 | 廃止 (締めた月) | 自動 |", "| R-2 | 上限 | 自動 |"));
    const comments = findCommentIdRefs("src/a.ts", ["// R-1: 締めた月"]);
    const result = checkDocs({ docs: [], templates: {}, designs: [{ path: "docs/design/a.md", stage: "implement", premise: design }], refs: [], exists: () => true, comments });
    expect(result.issues.filter((i) => i.code === "comment-retired").map((i) => i.design)).toEqual(["docs/design/a.md"]);
  });
});

describe("厳しさの設定", () => {
  it("strict / 厳格 を読む", () => {
    expect(parseFlowSettings({ strictness: "strict" })).toEqual({ settings: { strictness: "strict" }, message: null });
    expect(parseFlowSettings({ strictness: "厳格" }).settings.strictness).toBe("strict");
  });
});

describe("verify の記録の足したコメント", () => {
  const record = (comments: unknown): Record<string, unknown> => ({
    format: RECORD_FORMAT,
    id: "r1",
    startedAt: "2026-11-29T00:00:00.000Z",
    finishedAt: "2026-11-29T00:00:01.000Z",
    tool: "tazuna 0.37.0",
    git: null,
    history: null,
    files: [],
    lines: null,
    changedDuringRun: [],
    definitions: [],
    steps: [],
    outcome: "passed",
    review: null,
    ...(comments === undefined ? {} : { comments }),
  });
  it("レポートの変更の行の下に出す。形の違う記録は外す", () => {
    const stats = { lines: 40, comments: 4, history: 0, commentedCode: 0 };
    expect(buildReportMarkdown(record(stats) as unknown as VerifyRecord)).toContain("コメント: 足した行 40 のうちコメント 4 行 (10.0%)");
    expect(buildReportMarkdown(record(undefined) as unknown as VerifyRecord)).not.toContain("コメント:");
    expect(validateRecord(record(stats), "r1")?.comments).toEqual(stats);
    expect(validateRecord(record({ lines: "x" }), "r1")).not.toBeNull();
    expect(validateRecord(record({ lines: "x" }), "r1")?.comments).toBeUndefined();
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("当てるときの検査", () => {
  let output: string[];
  let savedXdg: string | undefined;
  beforeEach(() => {
    output = [];
    const capture = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    savedXdg = process.env["XDG_CONFIG_HOME"];
    process.env["XDG_CONFIG_HOME"] = mkdtempSync(join(tmpdir(), "tazuna-comment-config-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });

  function project(config: Record<string, unknown>, files: Record<string, string> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-comment-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", ...config }));
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "order.ts"), "export function total(q: number): number {\n  return q;\n}\n");
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return root;
  }

  function changes(...sections: string[][]): string {
    const drop = mkdtempSync(join(tmpdir(), "tazuna-comment-drop-"));
    const file = join(drop, "changes.md");
    writeFileSync(file, doc("## CHANGES", "", "合計に送料を足す", "", ...sections.flat()));
    return file;
  }

  const historyChange = (): string[] => [
    "### FILE: src/order.ts (replace)",
    "<<<<<<< SEARCH",
    "  return q;",
    "=======",
    "  // 2026/11/29 tanaka: 送料を追加",
    "  // return q;",
    "  return q + 500;",
    ">>>>>>> REPLACE",
    "",
  ];

  it("記録 (既定): 当てて、コメントの指摘を行番号つきで知らせる", async () => {
    const root = project({});
    expect(await applyCommand([changes(historyChange()), "--root", root, "--yes"])).toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("q + 500");
    const shown = output.join("");
    expect(shown).toContain("コメントの検査 (changes.md が足した・変えた行):");
    expect(shown).toContain("src/order.ts 2 行目 (変更の経緯): // 2026/11/29 tanaka: 送料を追加");
    expect(shown).toContain("src/order.ts 3 行目 (コメントアウトしたコード): // return q;");
    expect(shown).toContain('flow.strictness を "strict" (厳格) にします');
  });

  it("厳格: 当てずに、コメントだけ直して出し直す依頼のレポートを返す。dry-run は止まることを知らせる", async () => {
    const root = project({ flow: { strictness: "strict" } });
    const file = changes(historyChange());
    expect(await applyCommand([file, "--root", root, "--yes", "--dry-run"])).toBe(0);
    expect(output.join("")).toContain("コメントの検査に指摘があるため、厳しさが「厳格」の実際の適用では止まります");
    output = [];
    expect(await applyCommand([file, "--root", root, "--yes"])).toBe(1);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).not.toContain("500");
    const shown = output.join("");
    expect(shown).toContain("コメントの検査に指摘があります (厳しさ: 厳格)。何も書き込んでいません");
    expect(shown).toContain("## tazuna の適用結果: コメントの検査で止めました (何も書き込んでいません)");
    expect(shown).toContain("コメントだけを直して、同じ変更の changes.md を最初から出し直してください");
    expect(existsSync(join(root, ".tazuna", "history"))).toBe(false);

    // コメントを直した changes.md は当たる
    output = [];
    const fixed = changes(["### FILE: src/order.ts (replace)", "<<<<<<< SEARCH", "  return q;", "=======", "  // R-1: 送料は 1 件ごとに足す", "  return q + 500;", ">>>>>>> REPLACE", ""]);
    expect(await applyCommand([fixed, "--root", root, "--yes"])).toBe(0);
    expect(output.join("")).not.toContain("コメントの検査");
  });

  it("厳格: 書く前の中身で文書を検査する (作る仕様書の章の不足・無い ID で始まる理由のコメント)", async () => {
    const spec = doc("# 受注 仕様書", "", "## 7. 業務ルール・制約", "", "| ID | ルール | 根拠 |", "|---|---|---|", "| R-1 | 送料は 1 件ごと | 設計書 |", "");
    const root = project({ docs: true, flow: { strictness: "strict" } });
    const file = changes(
      ["### FILE: docs/spec/受注.md (create)", "<<<<<<< CONTENT", ...spec.split("\n"), ">>>>>>> END", ""],
      ["### FILE: src/order.ts (replace)", "<<<<<<< SEARCH", "  return q;", "=======", "  // R-9: 送料は 1 件ごと", "  return q + 500;", ">>>>>>> REPLACE", ""],
    );
    expect(await applyCommand([file, "--root", root, "--yes"])).toBe(1);
    const shown = output.join("");
    expect(shown).toContain("## tazuna の適用結果: 文書の検査で止めました");
    expect(shown).toMatch(/- docs\/spec\/受注\.md: .*(章|見出し)/);
    expect(shown).toContain("- src/order.ts 2 行目: コメントが指す R-9 は、設計書にも仕様書にもありません");
    expect(existsSync(join(root, "docs", "spec", "受注.md"))).toBe(false);
  });

  it("標準・記録: 書いたコードのコメントが無い ID を指せば、当てた後に知らせる", async () => {
    const spec = doc("# 受注 仕様書", "", "| ID | ルール | 根拠 |", "|---|---|---|", "| R-1 | 送料は 1 件ごと | 設計書 |", "");
    const root = project({ docs: true }, { "docs/spec/受注.md": spec });
    const file = changes(["### FILE: src/order.ts (replace)", "<<<<<<< SEARCH", "  return q;", "=======", "  // R-9: 送料", "  return q + 500;", ">>>>>>> REPLACE", ""]);
    expect(await applyCommand([file, "--root", root, "--yes"])).toBe(0);
    expect(output.join("")).toContain("コメントが指す R-9 は、設計書にも仕様書にもありません");
  });

  it.skipIf(!hasGit)("docs check: 廃止の ID を指すコメントを挙げる (git の一覧のコード。テストのファイルは見ない)", async () => {
    const spec = doc("# 受注 仕様書", "", "| ID | ルール | 根拠 |", "|---|---|---|", "| R-1 | 廃止 (送料は 1 件ごと) | 設計書 |", "");
    const root = project({ docs: true }, {
      "docs/spec/受注.md": spec,
      "src/ship.ts": "// R-1: 送料は 1 件ごと\nexport const a = 1;\n",
      "tests/ship.test.ts": "// R-1: 送料\n",
    });
    expect(spawnSync("git", ["init", "-q", "."], { cwd: root }).status).toBe(0);
    output = [];
    process.chdir(root);
    try {
      await docsCommand(["check", "--root", root]);
    } finally {
      process.chdir(tmpdir());
    }
    const shown = output.join("");
    expect(shown).toContain("src/ship.ts");
    expect(shown).toContain("コメントが指す R-1 は廃止です");
    expect(shown).not.toContain("tests/ship.test.ts");
  });
});

describe.skipIf(!hasGit)("厳格の承認 (flow next)", () => {
  let savedXdg: string | undefined;
  beforeEach(() => {
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    savedXdg = process.env["XDG_CONFIG_HOME"];
    process.env["XDG_CONFIG_HOME"] = mkdtempSync(join(tmpdir(), "tazuna-comment-config-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });

  function project(strictness: string, status = "ready blocking=0"): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-comment-flow-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, flow: { strictness } }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(
      join(root, "docs", "design", "受注.md"),
      doc(
        `<!-- slnmix design: status=${status} deferred=0 -->`,
        "# 受注 設計書",
        "",
        "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
        "|---|---|---|---|---|---|",
        "| S-1 | 受注を登録する | 得意先がある | 保存 | 一覧に出る | 手動 |",
        "| S-2 | 受注を消す | 受注がある | 削除 | 一覧から消える | |",
        "",
      ),
    );
    mkdirSync(join(root, ".tazuna"));
    spawnSync("git", ["init", "-q", "."], { cwd: root });
    return root;
  }
  const yes = { confirm: async () => true, now: new Date("2026-11-29T06:00:00Z") };

  it("確かめ方の決まっていない行 (!) は、記録・標準なら承認でき、厳格なら承認しない", async () => {
    expect(await runFlowNext(project("record"), undefined, yes)).toMatchObject({ kind: "approved", what: "premise" });
    expect(await runFlowNext(project("strict"), undefined, yes)).toMatchObject({ kind: "error" });
  });

  it("厳格: 必須の確認事項が残る draft の設計書は承認しない", async () => {
    const root = project("strict", "draft blocking=1");
    expect(await runFlowNext(root, undefined, yes)).toMatchObject({ kind: "error" });
  });
});
