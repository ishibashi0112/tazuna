/**
 * 文書ひな型(assets/docTemplates)の章立てのテスト。
 * 手順文の「自動テスト」の節は、仕様書の章番号を名指しで参照する。
 * 章立てを変えるときは手順文の表(TEST_SECTIONS_BY_LAYOUT)も追従させること。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import { DOC_KINDS, DOC_TEMPLATES, DOC_TEMPLATES_VERSION, DOCS_README } from "../../src/pack/assets/docTemplates.ts";
import { DOCS_SECTIONS, TEST_SECTIONS_BY_LAYOUT } from "../../src/pack/assets/procedure.ts";

function headings(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("## "))
    .map((line) => line.slice(3));
}

suite("docTemplates: 章立て", () => {
  test("ひな型の版は 10(仕様書・作業メモ・決まりの 3 種類)。無くなった機能の言葉が残っていない", () => {
    assert.strictEqual(DOC_TEMPLATES_VERSION, 10);
    assert.deepStrictEqual([...DOC_KINDS], ["spec", "memo", "rules"]);
    for (const [kind, text] of [...Object.entries(DOC_TEMPLATES), ["readme", DOCS_README]] as const) {
      for (const phrase of ["flow next", "確かめ方", "区分", "設計書", "引継ぎ書", "--mode", "動作確認 OK", "バッチ計画"]) {
        assert.ok(!text.includes(phrase), `${kind} に「${phrase}」が残っている`);
      }
    }
  });

  test("仕様書: コードを読まない人が判断できる 13 章。中身はコードから書く", () => {
    const spec = DOC_TEMPLATES.spec;
    assert.deepStrictEqual(headings(spec), [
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
    for (const phrase of [
      "コードと食い違ったら、直すのはこの文書の方です(正はコード)。",
      "| 項目(画面に出る名前) | 種類(入力欄・一覧・ボタン など) | 入力の決まり | 初期値 | コントロール名 |",
      "- 操作できるとき: ",
      "| ID | ルール(〜のとき、〜する) | 根拠 |",
      "| 例 | 入力・状況 | 結果 |\n|---|---|---|\n| R-1 例1 | | |",
      "| テーブル | 列 | 読み / 書き | どの操作で | 入れる値・条件 |",
      "| # | 状況 | 表示する文言(コードのまま) | その後 |",
      "| ID | 場面 | 前提 | 操作 | 期待する結果 |",
      "| 日付 | 判断 | 理由 |",
      "| ID | テスト(ファイルとテスト名) | DB の確認・手動確認 |",
    ]) {
      assert.ok(spec.includes(phrase), phrase);
    }
  });

  test("作業メモ: 目的・決めたことと理由・未決・残りの 4 章だけ。終わったら消す", () => {
    const memo = DOC_TEMPLATES.memo;
    assert.deepStrictEqual(headings(memo), ["やりたいこと", "決めたことと理由", "未決", "終わった所と次にやること"]);
    assert.ok(memo.startsWith("# 作業メモ — <作業の名前>\n"));
    assert.ok(memo.includes("判断の理由を仕様書の「判断の記録」へ移し、このファイルを消す"));
    // 手順文が足すまとまりの見出しと同じ形
    assert.ok(DOCS_SECTIONS.includes("「# 作業メモ — <作業の名前>」"));
  });

  test("手順文の観点表が参照する仕様書の章番号が、ひな型の章立てと一致する", () => {
    for (const sections of Object.values(TEST_SECTIONS_BY_LAYOUT)) {
      const refs = [...sections.matchAll(/仕様書 §(\d+) ([^/|]+?)(?: \/|\s*\|)/g)];
      assert.ok(refs.length >= 5, `観点表の参照が読み取れない: ${refs.length}`);
      for (const [, number, title] of refs) {
        const line = DOC_TEMPLATES.spec.split(/\r?\n/).find((l) => l.startsWith(`## ${number}. `));
        assert.ok(line !== undefined, `仕様書 §${number} がひな型にない`);
        assert.ok(line.includes(title!.trim().split(/[・(]/)[0]!), `仕様書 §${number} の見出し「${line}」が表の「${title}」と合わない`);
      }
      assert.ok(!sections.includes("設計書"));
    }
  });
});
