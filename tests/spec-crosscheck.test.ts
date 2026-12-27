/** 仕様書とコードの、具体的な値の突き合わせ (core/spec-crosscheck.ts。v0.45.0)。どれも知らせるだけ */
import { describe, expect, it } from "vitest";
import { codeMessages, controlNames, crosscheckSpecs, stringLiterals, type CodeText } from "../src/core/spec-crosscheck.ts";

const doc = (...lines: string[]): string => lines.join("\n");

const FORM: CodeText = {
  path: "App/FrmOrder.vb",
  text: doc(
    "Public Class FrmOrder",
    "    Private Sub btnSave_Click(sender As Object, e As EventArgs) Handles btnSave.Click",
    "        ' 「古いメッセージです。」と出していた",
    '        If txtQty.Text = "" Then',
    '            MessageBox.Show("数量を入力してください。", "入力エラー")',
    "            Return",
    "        End If",
    "        If total > 999999D Then",
    '            If MessageBox.Show("税込 " & total.ToString("#,##0") & " 円の大口注文です。" & vbCrLf & _',
    '                               "登録しますか？", "確認") = DialogResult.No Then Return',
    "        End If",
    '        Logger.Error("保存に失敗しました。")',
    "    End Sub",
    "End Class",
  ),
};
const DESIGNER: CodeText = {
  path: "App/FrmOrder.Designer.vb",
  text: doc(
    "    Friend WithEvents txtQty As System.Windows.Forms.TextBox",
    "    Friend WithEvents btnSave As System.Windows.Forms.Button",
    "    Friend WithEvents Label1 As System.Windows.Forms.Label",
  ),
};
const REPOSITORY: CodeText = { path: "App/OrderRepository.vb", text: 'Dim sql = "INSERT INTO ORDERS (QTY, UNIT_PRICE) VALUES (:q, :p)"' };

function spec(over: { messages?: string[]; rules?: string[]; controls?: string[]; db?: string[]; flow?: string } = {}): string {
  return doc(
    "# 受注入力 仕様書",
    "## 3. 画面構成",
    "| 項目(画面に出る名前) | 種類 | コントロール名 |",
    "|---|---|---|",
    ...(over.controls ?? ["| 数量 | 入力欄 | txtQty |", "| 保存 | ボタン | btnSave |"]),
    "## 4. 操作と処理の流れ",
    over.flow ?? "### 保存ボタン(btnSave_Click)",
    "## 5. 業務ルールと例",
    "| ID | ルール(〜のとき、〜する) |",
    "|---|---|",
    ...(over.rules ?? ["| R-1 | 税込が 1,000,000 円以上のとき、確認を出す |"]),
    "## 6. DB の読み書き",
    "| テーブル | 列 | 読み / 書き |",
    "|---|---|---|",
    ...(over.db ?? ["| ORDERS(受注) | QTY、UNIT_PRICE | 書き |"]),
    "## 7. エラー時・メッセージ一覧",
    "| # | 状況 | 表示する文言(コードのまま) | その後 |",
    "|---|---|---|---|",
    ...(over.messages ?? [
      "| M-1 | 数量が空 | 数量を入力してください。(タイトル「入力エラー」) | 止める |",
      "| M-2 | 大口 | 「税込 N 円の大口注文です。登録しますか？」(題名: 確認) | いいえなら止める |",
    ]),
    "## 10. 判断の記録",
    "| 日付 | 判断 | 理由 |",
    "|---|---|---|",
    "| 2026/12/01 | txtOldQty をやめて 5,000,000 円の確認も廃止 | btnOld_Click ごと消したため |",
  );
}

const check = (content: string, code: CodeText[] = [FORM, DESIGNER, REPOSITORY]) =>
  crosscheckSpecs({ specs: [{ path: "docs/spec/受注入力.md", content, targets: code }], code }).map((i) => ({ code: i.code, line: i.line, message: i.message }));

describe("crosscheckSpecs", () => {
  it("そろっていれば何も言わない (差し込みのある文言・境目の書き方の違い・過去の章は食い違いにしない)", () => {
    expect(check(spec())).toEqual([]);
  });

  it("コードの文言を変えると、仕様書に無い文言とコードに無い文言の両方を挙げる", () => {
    const changed = { ...FORM, text: FORM.text.replace("数量を入力してください。", "数量は必須です。") };
    const found = check(spec(), [changed, DESIGNER, REPOSITORY]);
    expect(found.map((f) => f.code)).toEqual(["message-missing", "message-unknown"]);
    expect(found[0]?.message).toContain("「数量は必須です。」(5 行目)");
    expect(found[1]?.message).toContain("「数量を入力してください。」");
  });

  it("数を定数から組み立てる文言は、その数がコードにあれば食い違いにしない (0.46.0)", () => {
    const messages = ["| M-1 | 備考が長い | 備考は 200 文字以内で入力してください。 | 止める |"];
    const api = (max: number): CodeText => ({
      path: "web/src/form.ts",
      text: `const MAX = ${max};\nsetMessage(\`備考は \${MAX} 文字以内で入力してください。\`);\n`,
    });
    const unknown = (max: number) => check(spec({ messages }), [FORM, DESIGNER, REPOSITORY, api(max)]).filter((i) => i.code === "message-unknown");
    expect(unknown(200)).toEqual([]);
    // 上限を変えたら挙げる
    expect(unknown(100)).toHaveLength(1);
  });

  it("差し込みの所を {名前} や n と書いた文言は、残りの部分で照らす (0.46.0)", () => {
    const save: CodeText = { path: "SalesApp/FrmOrder.vb", text: 'MessageBox.Show("受注番号 " & orderNo.ToString() & " で登録しました。", "登録完了")\r\n' };
    const unknown = (wording: string) =>
      check(spec({ messages: [`| M-1 | 登録できた | ${wording} | 空にする |`] }), [FORM, DESIGNER, REPOSITORY, save]).filter((i) => i.code === "message-unknown");
    for (const wording of ["受注番号 {受注番号} で登録しました。", "「受注番号 n で登録しました。」", "受注番号 N で登録しました。"]) expect(unknown(wording)).toEqual([]);
    expect(unknown("受注番号 {受注番号} を登録しました。")).toHaveLength(1);
  });

  it("名前を変えたコントロール・列・処理、増えた部品、変えたしきい値を挙げる", () => {
    const code = [
      { ...FORM, text: FORM.text.replaceAll("txtQty", "txtSuryo").replace("999999D", "499999D") },
      { ...DESIGNER, text: DESIGNER.text.replaceAll("txtQty", "txtSuryo") },
      { ...REPOSITORY, text: REPOSITORY.text.replace("UNIT_PRICE", "TANKA") },
    ];
    const found = check(spec({ flow: "### 保存ボタン(btnRegister_Click)" }), code);
    expect(found.map((f) => f.code).sort()).toEqual(["control-missing", "name-unknown", "value-unknown"]);
    const all = found.map((f) => f.message).join("\n");
    for (const name of ["txtSuryo", "txtQty", "UNIT_PRICE", "btnRegister_Click", "1000000"]) expect(all).toContain(name);
    expect(all).not.toContain("txtOldQty");
    expect(all).not.toContain("Label1");
  });

  it("テーブル定義にある列・廃止にした業務ルール・説明だけの文言は言わない", () => {
    const content = spec({
      db: ["| ORDERS | QTY、BIKO | 書き |"],
      rules: ["| R-1 | 廃止(2,000,000 円以上のとき止める) |", "| R-2 | 廃止 |", "| R-3 | (廃止) 3,000,000 円を超えるとき確認を出す |"],
      messages: [
        "| M-1 | 数量が空 | 数量を入力してください。 | 止める |",
        "| M-2 | 大口 | 税込 ○○ 円の大口注文です。登録しますか？ | 止める |",
        "| M-3 | DB のエラー | エラーの内容をそのまま | 止める |",
      ],
    });
    const code = [FORM, DESIGNER, REPOSITORY];
    const found = crosscheckSpecs({ specs: [{ path: "s.md", content, targets: code }], code, schema: "| BIKO | VARCHAR2 |" });
    expect(found.filter((f) => f.code !== "value-unknown")).toEqual([]);
  });

  it("表示する文言は伏せる", () => {
    const code = [{ ...FORM, text: FORM.text.replace("数量を入力してください。", "合言葉は himitsu です。確認してください。") }, DESIGNER, REPOSITORY];
    const found = crosscheckSpecs({ specs: [{ path: "s.md", content: spec(), targets: code }], code, mask: (t) => t.replace("himitsu", "[MASKED]") });
    expect(found.map((f) => f.message).join("\n")).not.toContain("himitsu");
  });
});

describe("コードから読むもの", () => {
  it("画面に出す文言 (コメント・ログ・タイトルは除く)", () => {
    expect(codeMessages(FORM).map((m) => m.value)).toEqual(["数量を入力してください。", " 円の大口注文です。", "登録しますか？"]);
  });

  it("C# と TypeScript の文字列", () => {
    expect(codeMessages({ path: "a.cs", text: 'MessageBox.Show($"{n} 件を登録しました。"); // "コメントです。"' }).map((m) => m.value)).toEqual(["{n} 件を登録しました。"]);
    expect(stringLiterals("a.ts", "const a = 'x'; const b = `y`; // 'z'").map((l) => l.value)).toEqual(["x", "y"]);
  });

  it("操作する部品の名前 (ラベルは除く)", () => {
    expect(controlNames(DESIGNER)).toEqual(["txtQty", "btnSave"]);
    expect(controlNames({ path: "F.Designer.cs", text: "private System.Windows.Forms.TextBox txtName;\nprivate System.Windows.Forms.Label label1;" })).toEqual(["txtName"]);
  });
});
