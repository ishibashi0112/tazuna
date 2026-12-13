/**
 * 文書ひな型(assets/docTemplates)の章立てのテスト。
 * 手順文の「自動テスト」の節は、仕様書・設計書の章番号を名指しで参照する
 * (v9 の仕様書 §3 / §4 / §5 / §6 / §7、設計書 §1-4 / §3-3 / §4-2 / §4-3 / §5 / §5-3 / §8)。
 * 章立てを変えるときは手順文の表(TEST_SECTIONS)も追従させること。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import { DOC_TEMPLATES, DOC_TEMPLATES_VERSION, DOCS_README } from "../../src/pack/assets/docTemplates.ts";
import { TEST_SECTIONS } from "../../src/pack/assets/procedure.ts";

function headings(text: string, level: "##" | "###"): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith(`${level} `))
    .map((line) => line.slice(level.length + 1));
}

suite("docTemplates: 章立て", () => {
  test("ひな型の版は 9(コードを正にする: 仕様書はコードから書き、人が読む章立て。設計書は変更 1 回分のメモ)", () => {
    assert.strictEqual(DOC_TEMPLATES_VERSION, 9);
    // 設計書の §1-4 と仕様書の §5 に例の表 (最初の列が「R-1 例1」)
    assert.match(DOC_TEMPLATES.design, /\| 例 \| 入力・状況 \| 期待する結果 \|\n\|---\|---\|---\|\n\| R-1 例1 \|/);
    assert.match(DOC_TEMPLATES.spec, /\| 例 \| 入力・状況 \| 結果 \|\n\|---\|---\|---\|\n\| R-1 例1 \| \| \|/);
    for (const [kind, text] of [...Object.entries(DOC_TEMPLATES), ["readme", DOCS_README]] as const) {
      assert.ok(!text.includes("flow next"), `${kind} に flow next が残っている`);
      assert.ok(!text.includes("確かめ方"), `${kind} に確かめ方の列が残っている`);
      assert.ok(!text.includes("区分"), `${kind} に区分の列が残っている`);
    }
  });

  test("仕様書 (v9): コードを読まない人が判断できる章立て。中身はコードから書く", () => {
    assert.deepStrictEqual(headings(DOC_TEMPLATES.spec, "##"), [
      "1. 概要",
      "2. 用語",
      "3. 画面構成",
      "4. 操作と処理の流れ",
      "5. 業務ルールと例",
      "6. DB の読み書き",
      "7. エラー時・メッセージ一覧",
      "8. 操作の場面",
      "9. 未実装・既知の制限",
      "10. 判断の記録",
      "11. テスト",
      "12. 更新履歴",
      "13. 対象ファイル",
    ]);
    const spec = DOC_TEMPLATES.spec;
    assert.ok(spec.includes("中身はすべてコードから書きます。コードと食い違ったら、直すのはこの文書の方です(正はコード)。"));
    assert.ok(spec.includes("| 項目(画面に出る名前) | 種類(入力欄・一覧・ボタン など) | 入力の決まり | 初期値 | コントロール名 |"));
    assert.ok(spec.includes("- 操作できるとき: "));
    assert.ok(spec.includes("| ID | ルール(〜のとき、〜する) | 根拠 |"));
    assert.ok(spec.includes("| テーブル | 列 | 読み / 書き | どの操作で | 入れる値・条件 |"));
    assert.ok(spec.includes("| # | 状況 | 表示する文言(コードのまま) | その後 |"));
    assert.ok(spec.includes("| ID | 場面 | 前提 | 操作 | 期待する結果 |"));
    assert.ok(spec.includes("| 日付 | 判断 | 理由 |"));
    const testChapter = spec.slice(spec.indexOf("## 11. テスト"), spec.indexOf("## 12. "));
    assert.ok(testChapter.includes("| ID | テスト(ファイルとテスト名) | DB の確認・手動確認 |"));
    assert.ok(testChapter.includes("テスト名は ID で始める"));
    assert.ok(testChapter.includes("「該当なし」"));
  });

  test("設計書 (v9): 変更 1 回分のメモ。§1-3 は仕様書の変わる所、§1-4・§1-5 に ID の議論用の表、§9 は完了条件を自動テストと手動確認に分ける", () => {
    const design = DOC_TEMPLATES.design;
    assert.deepStrictEqual(headings(design, "###").slice(0, 7), [
      "0-1. 受領資料と反映状況",
      "1-1. 目的",
      "1-2. やらないこと(責務の境界)",
      "1-3. 改修の場合: 仕様書の変わる所",
      "1-4. 業務ルール",
      "1-5. 操作の場面",
      "3-1. ER(本機能が扱う範囲)",
    ]);
    assert.ok(design.includes("| # | 仕様書の章 | 今 | 変更後 |"));
    assert.ok(design.includes("| ID | ルール(〜のとき、〜する) |"));
    assert.ok(design.includes("| ID | 場面 | 前提 | 操作 | 期待する結果 |"));
    assert.ok(design.includes("状態は draft / ready / done のどれか"));
    assert.ok(
      design.includes("| バッチ | 内容 | 完了条件: 自動テスト(ファイル名) | 完了条件: 手動確認(項目) | 着手前に回答が要る確認事項 | 状態 |"),
    );
    for (const heading of [
      "## 9. 実装バッチ計画",
      "## 10. 確認事項",
      "## 12. 更新履歴",
      "### 3-3. キー・採番・突き合わせの規則",
      "### 4-2. 入力項目と検証",
      "### 4-3. 操作(ボタン・メニュー)と活性条件",
      "## 5. 処理仕様",
      "### 5-3. トランザクション・排他・監査列",
      "## 8. エラー処理・0 件時の方針",
    ]) {
      assert.ok(design.includes(`\n${heading}\n`), `設計書に ${heading} がない`);
    }
  });

  test("引継ぎ書: §7 動作確認の記録を自動テストと手動確認に分ける", () => {
    const handoff = DOC_TEMPLATES.handoff;
    assert.ok(handoff.includes("## 7. 動作確認の記録\n\n- 自動テスト: "));
    assert.ok(handoff.includes("\n- 手動確認: "));
    assert.ok(handoff.includes("失敗 0 件"));
  });

  test("手順文の観点表が参照する章番号が、ひな型の章立てと一致する", () => {
    const table = TEST_SECTIONS.split("\n").filter((line) => line.startsWith("| "));
    const refs = table.flatMap((line) => [...line.matchAll(/(仕様書|設計書) §([\d-]+) ([^/|]+?)(?: \/|\s*\|)/g)]);
    // 6 行 × 2 参照 − 最終行(設計書のみ)= 11
    assert.ok(refs.length >= 11, `観点表の参照が読み取れない: ${refs.length}`);
    for (const ref of refs) {
      const [, doc, number, title] = ref;
      const source = doc === "仕様書" ? DOC_TEMPLATES.spec : DOC_TEMPLATES.design;
      const marker = number!.includes("-") ? `### ${number}. ` : `## ${number}. `;
      const line = source.split(/\r?\n/).find((l) => l.startsWith(marker));
      assert.ok(line !== undefined, `${doc} §${number} がひな型にない`);
      // 表では短縮した見出し(例: 「エラー時・0 件時」、「操作と活性条件」)を使うので、
      // ひな型側の括弧書きを除いたうえで先頭一致で照合
      const stripped = line.replace(/[(（][^)）]*[)）]/g, ""); // 括弧書き(半角・全角とも)を除く
      const head = title!.trim().split(/[・(]/)[0]!;
      assert.ok(
        stripped.includes(head) || stripped.includes(title!.trim()),
        `${doc} §${number} の見出し「${line}」が表の「${title}」と合わない`,
      );
    }
  });
});
