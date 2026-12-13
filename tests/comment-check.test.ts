/**
 * コードのコメントの検査 (v0.37.0。変更の経緯・コメントアウトしたコード・Designer の手書き)、ID のコメント
 * (docs check)、verify の足したコメントの数。0.43.0 で厳しさ「厳格」を無くし、当てた後に知らせるだけにした
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commentsCommand } from "../src/commands/comments.ts";
import { docsCommand } from "../src/commands/docs.ts";
import {
  addedLineIndexes,
  buildCleanupRequest,
  checkComments,
  commentedCodeReason,
  commentStats,
  describeCommentStats,
  findCommentIdRefs,
  historyReason,
  isIdOnlyComment,
  lineComments,
  ruleTextReason,
  scanComments,
  sortForCleanup,
  type CommentLanguage,
} from "../src/core/comment-check.ts";
import { checkDocs } from "../src/core/docs-check.ts";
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

describe("業務ルールのコメントは ID だけ (手順文 v22)", () => {
  it("ID だけのコメントを見分け、ID に続けて中身を書いたものを挙げる", () => {
    for (const text of ["R-9", "R-10・R-11", "R-10, R-11", "R-1 例2", "S-3"]) {
      expect([text, isIdOnlyComment(text), ruleTextReason(text)]).toEqual([text, true, null]);
    }
    for (const text of ["R-9: 数量が 0 以下の受注は登録しない", "R-9 数量", "R-9：締め", "R-10・R-11: 得意先と商品"]) {
      expect([text, ruleTextReason(text)]).toEqual([text, expect.stringContaining("業務ルールの中身")]);
    }
    // ID で始まらない・別の番号 (版数・長い番号・区切りの無いもの) は挙げない
    for (const text of ["数量のチェック (R-9)", "S-1.5 版", "R-9-1 x", "R-12345 x", "R-3abc"]) {
      expect([text, ruleTextReason(text)]).toEqual([text, null]);
    }
  });

  it("docs/ 連携のあるときだけ (ruleIds) 知らせ、ID だけのコメントはコメントアウトしたコードとみなさない", () => {
    const after = ["Sub A()", "  ' R-9", "  If qty < 1 Then ' R-9: 数量が 0 以下", "  ' R-10・R-11", "End Sub"];
    expect(checkComments([{ path: "a.vb", before: null, after }])).toEqual([]);
    const issues = checkComments([{ path: "a.vb", before: null, after }], { ruleIds: true });
    expect(issues.map((i) => [i.kind, i.line])).toEqual([["rule-text", 3]]);
  });

  it("経緯が入っていれば経緯として挙げる (1 行 1 つ)", () => {
    const issues = checkComments([{ path: "a.vb", before: null, after: ["' R-9: 2026/12/13 追加"] }], { ruleIds: true });
    expect(issues.map((i) => i.kind)).toEqual(["history"]);
  });
});

describe("ID のコメント (findCommentIdRefs と docs check)", () => {
  it("コメントの中の R-n / S-n だけ。ID だけのコメントと「R-3: 」で始まる書き方を見分ける", () => {
    const refs = findCommentIdRefs("a.vb", ['s = "R-1"', "x = 1 ' R-3: 締めた月は直せない", "' S-2 の画面から呼ぶ (R-10.5 は版数)", "x = 2 ' R-4", "' R-5・R-6"]);
    expect(refs.map((r) => [r.id, r.line, r.leading])).toEqual([
      ["R-3", 2, true],
      ["S-2", 3, false],
      ["R-4", 4, true],
      ["R-5", 5, true],
      ["R-6", 5, true],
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
    const result = checkDocs({ docs: [{ kind: "spec", path: "docs/spec/a.md", content: SPEC }], templates: {}, refs: [], exists: () => true, comments });
    const found = result.issues.filter((i) => i.code.startsWith("comment-")).map((i) => [i.code, i.path, i.line]);
    expect(found).toEqual([
      ["comment-retired", "src/a.vb", 2],
      ["comment-unknown", "src/a.vb", 3],
    ]);
  });

  it("ID を使っていないリポジトリでは見ない (別の決まりの R-1 かもしれない)", () => {
    const comments = findCommentIdRefs("src/a.vb", ["' R-9: 要件番号"]);
    const result = checkDocs({ docs: [], templates: {}, refs: [], exists: () => true, comments });
    expect(result.issues).toEqual([]);
  });

  it("設計書の廃止も見る", () => {
    const design = doc("| ID | ルール |", "|---|---|", "| R-1 | 廃止 (締めた月) |", "| R-2 | 上限 |");
    const comments = findCommentIdRefs("src/a.ts", ["// R-1: 締めた月"]);
    const result = checkDocs({ docs: [{ kind: "design", path: "docs/design/a.md", content: design }], templates: {}, refs: [], exists: () => true, comments });
    expect(result.issues.filter((i) => i.code === "comment-retired").map((i) => i.message)).toEqual([
      expect.stringContaining("(docs/design/a.md)"),
    ]);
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

describe("今あるコメントの一覧 (scanComments。tazuna comments)", () => {
  const vb = [
    "Public Class Form1",
    "    ' 2014/04/01 山田 税率8%対応",
    "    Private Sub Save()",
    "        ' R-9: 数量が 0 以下は登録しない",
    "        If qty <= 0 Then Return ' R-9",
    "        'Dim old As Integer = 1",
    "        ' 締めた月は直せないため",
    "",
    "    End Sub",
    "End Class",
  ];

  it("ファイルのすべての行を当てるときと同じ見分け方で数える (空行は行数に入れない)", () => {
    const scan = scanComments([{ path: "src/Form1.vb", lines: vb }], { ruleIds: true });
    expect(scan.files).toEqual([
      { path: "src/Form1.vb", lines: 9, comments: 5, counts: { history: 1, "commented-code": 1, "rule-text": 1 } },
    ]);
    expect(scan.issues.map((i) => [i.line, i.kind])).toEqual([
      [2, "history"],
      [4, "rule-text"],
      [6, "commented-code"],
    ]);
  });

  it("業務ルールの中身は docs/ 連携のあるときだけ数える。ID だけ・なぜのコメントは数えない", () => {
    const scan = scanComments([{ path: "src/Form1.vb", lines: vb }]);
    expect(scan.files[0]?.counts).toEqual({ history: 1, "commented-code": 1, "rule-text": 0 });
    expect(scan.issues.some((i) => i.line === 5 || i.line === 7)).toBe(false);
  });

  it("コメントを読めないファイルは入れない。Designer の書き方は数えない (コメントではない)", () => {
    const designer = ["Partial Class Form1", "    Private Sub InitializeComponent()", "        If x Then y()", "    End Sub", "End Class"];
    const scan = scanComments([
      { path: "README.md", lines: ["# 2014/04/01 追加"] },
      { path: "src/Form1.Designer.vb", lines: designer },
    ]);
    expect(scan.files.map((f) => f.path)).toEqual(["src/Form1.Designer.vb"]);
    expect(scan.issues).toEqual([]);
  });

  it("指摘の多い順、同じならコメントの多い順、パスの順に並べる", () => {
    const scan = scanComments([
      { path: "b.ts", lines: ["// a", "// b", "const x = 1;"] },
      { path: "a.ts", lines: ["// c", "const y = 1;"] },
      { path: "c.ts", lines: ["// 2020/01/01 追加", "const z = 1;"] },
    ]);
    expect(sortForCleanup(scan.files).map((f) => f.path)).toEqual(["c.ts", "b.ts", "a.ts"]);
  });

  it("頼む文はファイルを名指しして範囲にし、コードを変えさせない (業務ルールの行は docs/ 連携のときだけ)", () => {
    const plain = buildCleanupRequest("src/Form1.vb");
    expect(plain).toContain("src/Form1.vb のコメントを、手順文の「コード中のコメント」に合わせて整理してください。このファイルのコメントすべてが今回の変更の範囲です。");
    expect(plain).toContain("コードは 1 行も変えないでください");
    expect(plain).toContain("docs: 変更なし (コメントの整理)");
    expect(plain).not.toContain("ID だけ");
    expect(buildCleanupRequest("src/Form1.vb", { ruleIds: true })).toContain("業務ルールのコメントは ID だけにする");
  });
});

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

  it("当てて、コメントの指摘を行番号つきで知らせる (止めない)", async () => {
    const root = project({});
    expect(await applyCommand([changes(historyChange()), "--root", root, "--yes"])).toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toContain("q + 500");
    const shown = output.join("");
    expect(shown).toContain("コメントの検査 (changes.md が足した・変えた行):");
    expect(shown).toContain("src/order.ts 2 行目 (変更の経緯): // 2026/11/29 tanaka: 送料を追加");
    expect(shown).toContain("src/order.ts 3 行目 (コメントアウトしたコード): // return q;");
    expect(shown).not.toContain("strictness");
  });

  it("書いたコードのコメントが無い ID を指せば、当てた後に知らせる (ID だけのコメントも)", async () => {
    const spec = doc("# 受注 仕様書", "", "| ID | ルール | 根拠 |", "|---|---|---|", "| R-1 | 送料は 1 件ごと | 設計書 |", "");
    const root = project({ docs: true }, { "docs/spec/受注.md": spec });
    const file = changes(["### FILE: src/order.ts (replace)", "<<<<<<< SEARCH", "  return q;", "=======", "  // R-9", "  return q + 500;", ">>>>>>> REPLACE", ""]);
    expect(await applyCommand([file, "--root", root, "--yes"])).toBe(0);
    const shown = output.join("");
    expect(shown).toContain("コメントが指す R-9 は、設計書にも仕様書にもありません");
    expect(shown).not.toContain("業務ルールの中身");
  });

  it("docs/ 連携があれば、ID に続けて業務ルールの中身を書いたコメントを知らせる (止めない)", async () => {
    const spec = doc("# 受注 仕様書", "", "| ID | ルール | 根拠 |", "|---|---|---|", "| R-1 | 送料は 1 件ごと | 設計書 |", "");
    const change = ["### FILE: src/order.ts (replace)", "<<<<<<< SEARCH", "  return q;", "=======", "  // R-1: 送料は 1 件ごとに 500 円", "  return q + 500;", ">>>>>>> REPLACE", ""];
    const linked = project({ docs: true }, { "docs/spec/受注.md": spec });
    expect(await applyCommand([changes(change), "--root", linked, "--yes"])).toBe(0);
    const shown = output.join("");
    expect(shown).toContain("src/order.ts 2 行目 (業務ルールの中身): // R-1: 送料は 1 件ごとに 500 円");
    expect(shown).toContain("業務ルールのコメントは ID だけにします");
    output = [];
    const plain = project({});
    expect(await applyCommand([changes(change), "--root", plain, "--yes"])).toBe(0);
    expect(output.join("")).not.toContain("業務ルールの中身");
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

  async function runComments(root: string, args: string[]): Promise<{ code: number; shown: string }> {
    output = [];
    process.chdir(root);
    try {
      const code = await commentsCommand(args);
      return { code, shown: output.join("") };
    } finally {
      process.chdir(tmpdir());
    }
  }

  it.skipIf(!hasGit)("comments: git の一覧のコードを数え、指摘の多い順に並べる (読むだけ。Shift_JIS も読む)", async () => {
    const root = project({ docs: true }, {
      "src/ship.ts": "// 2020/01/01 tanaka: 追加\n// const old = 1;\nexport const a = 1;\n",
      "src/clean.ts": "// 送料は外部の仕様で決まるため\nexport const b = 1;\n",
    });
    // 「' 2014/04/01 山田 対応」を Shift_JIS で
    writeFileSync(
      join(root, "src", "Form1.vb"),
      Buffer.concat([Buffer.from("' 2014/04/01 "), Buffer.from([0x8e, 0x52, 0x93, 0x63, 0x20, 0x91, 0xce, 0x89, 0x9e]), Buffer.from("\r\nPublic Class Form1\r\nEnd Class\r\n")]),
    );
    expect(spawnSync("git", ["init", "-q", "."], { cwd: root }).status).toBe(0);
    const before = readFileSync(join(root, "src", "ship.ts"), "utf8");
    const { code, shown } = await runComments(root, []);
    expect(code).toBe(0);
    expect(shown).toContain("経緯  コード  ルール");
    expect(shown.indexOf("src/ship.ts")).toBeGreaterThan(-1);
    expect(shown.indexOf("src/ship.ts")).toBeLessThan(shown.indexOf("src/Form1.vb"));
    expect(shown).not.toContain("src/clean.ts");
    expect(shown).toContain("合計: 変更の経緯 2 行・コメントアウトしたコード 1 行・業務ルールの中身 0 行 (2 ファイル)");
    expect(shown).toContain("tazuna comments src/ship.ts");
    expect(readFileSync(join(root, "src", "ship.ts"), "utf8")).toBe(before);
    const all = await runComments(root, ["--all"]);
    expect(all.shown).toContain("src/clean.ts");
  });

  it("comments <ファイル>: 指摘の行 (伏せる) と頼む文を出す。ルートの外は断る", async () => {
    const root = project({}, {
      "src/conf.ts": "// 2020/01/01 追加 password = \"Abcdefgh12345678XyzQwerty\"\nexport const c = 1;\n",
    });
    const { code, shown } = await runComments(root, ["src/conf.ts"]);
    expect(code).toBe(0);
    expect(shown).toContain("src/conf.ts 1 行目 (変更の経緯)");
    expect(shown).toContain("[MASKED]");
    expect(shown).not.toContain("Abcdefgh12345678XyzQwerty");
    expect(shown).toContain("チャットに頼む文");
    expect(shown).toContain("src/conf.ts のコメントを、手順文の「コード中のコメント」に合わせて整理してください。");
    const outside = await runComments(root, ["../x.ts"]);
    expect(outside.code).toBe(1);
    expect(outside.shown).toContain("プロジェクトのルート");
    const missing = await runComments(root, ["src/none.ts"]);
    expect(missing.code).toBe(1);
  });
});

