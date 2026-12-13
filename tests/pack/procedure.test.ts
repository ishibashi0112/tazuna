/**
 * 内蔵作業手順文(assets/procedure)の単体テスト。
 * 4 モードの出力は tests/fixtures/pack/procedure/<mode>.md(docs 連携なし)、
 * <mode>.docs.md(docs 連携あり)、<mode>.tests.md(自動テストあり)、
 * <mode>.docs.tests.md(両方)のスナップショットで固定する。
 * 文面を意図的に変えたときは PROCEDURE_VERSION を上げ、スナップショットを更新する。
 * テストの無いプロジェクト向けの本文(<mode>.md / <mode>.docs.md)は v5 と
 * 同一に保つ(テスト戦略メモ §8。版数の行だけが変わる)。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DB_SECTIONS,
  DB_SECTIONS_WITH_DATA,
  DOCS_SECTIONS,
  isProcedureMode,
  LAYOUT_TEXT,
  MODE_SECTIONS,
  MODE_SECTIONS_BY_LAYOUT,
  PROCEDURE_MODES,
  PROCEDURE_TEMPLATE,
  PROCEDURE_VERSION,
  renderBuiltinProcedure,
  renderProcedureTemplate,
  TEST_SECTIONS,
  TEST_SECTIONS_BY_LAYOUT,
} from "../../src/pack/assets/procedure.ts";

const FIXTURES_ROOT = path.resolve(import.meta.dirname, "..", "fixtures", "pack");

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES_ROOT, "procedure", name), "utf8");
}

suite("procedure: スナップショット", () => {
  for (const mode of PROCEDURE_MODES) {
    test(`${mode} モード(generic 構成)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { layout: "generic" }),
        fixture(`${mode}.generic.md`),
      );
    });
    test(`${mode} モード(generic 構成 + docs + 自動テスト)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { layout: "generic", docs: true, tests: true }),
        fixture(`${mode}.generic.docs.tests.md`),
      );
    });
    test(`${mode} モード: layout 省略は "solution" と同じ`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { layout: "solution" }),
        renderBuiltinProcedure(mode),
      );
    });
    test(`${mode} モードの内蔵既定文がスナップショットと一致する`, () => {
      assert.strictEqual(renderBuiltinProcedure(mode), fixture(`${mode}.md`));
    });
    test(`${mode} モード(docs 連携あり)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { docs: true }),
        fixture(`${mode}.docs.md`),
      );
    });
    test(`${mode} モード(自動テストあり)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { tests: true }),
        fixture(`${mode}.tests.md`),
      );
    });
    test(`${mode} モード(docs 連携 + 自動テストあり)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { docs: true, tests: true }),
        fixture(`${mode}.docs.tests.md`),
      );
    });
  }

  for (const mode of PROCEDURE_MODES) {
    test(`${mode} モード(C# のプロジェクトだけ)がスナップショットと一致する`, () => {
      assert.strictEqual(renderBuiltinProcedure(mode, { languages: ["cs"] }), fixture(`${mode}.cs.md`));
    });
    test(`${mode} モード(VB と C# の混在 + docs + 自動テスト)がスナップショットと一致する`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { languages: ["vb", "cs"], docs: true, tests: true }),
        fixture(`${mode}.vb-cs.md`),
      );
    });
    test(`${mode} モード: Visual Basic だけ・言語の省略・空は C# 対応の前と同じ本文`, () => {
      const plain = renderBuiltinProcedure(mode);
      assert.strictEqual(renderBuiltinProcedure(mode, { languages: ["vb"] }), plain);
      assert.strictEqual(renderBuiltinProcedure(mode, { languages: ["vb", "vb"] }), plain);
      assert.strictEqual(renderBuiltinProcedure(mode, { languages: [] }), plain);
      assert.ok(!plain.includes("C#"));
      assert.ok(!plain.includes(".csproj"));
    });
    test(`${mode} モード: generic 構成は言語を見ない`, () => {
      assert.strictEqual(
        renderBuiltinProcedure(mode, { layout: "generic", languages: ["cs"] }),
        renderBuiltinProcedure(mode, { layout: "generic" }),
      );
    });
  }

  test("C# の本文: Visual Basic 固有の語句が残らず、イベントの結び付けの置き場所を書く", () => {
    for (const mode of PROCEDURE_MODES) {
      const cs = renderBuiltinProcedure(mode, { languages: ["cs"] });
      for (const phrase of ["VB.NET", "Visual Basic", "Designer.vb", ".vbproj", "Option Strict", "Handles"]) {
        assert.ok(!cs.includes(phrase), `${mode}: C# の本文に「${phrase}」がある`);
      }
      assert.ok(cs.includes("InitializeComponent() の後に += で書き"));
      assert.ok(cs.includes("結び付け済みのイベントを重ねて結び付けないでください"));
      assert.ok(cs.startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION} (mode: ${mode}, language: C#) -->`));
    }
  });

  test("VB と C# の混在: 両方の語句を併記する", () => {
    const mixed = renderBuiltinProcedure("full", { languages: ["cs", "vb"] });
    for (const phrase of [
      "VB.NET / C#",
      "Designer.vb / Designer.cs",
      ".vbproj / .csproj",
      "Option Strict",
      "Nullable",
      "Handles 句と +=",
      "(mode: full, language: VB / C#)",
    ]) {
      assert.ok(mixed.includes(phrase), `混在の本文に「${phrase}」がない`);
    }
  });

  test("docs 連携なしの本文は docs あり本文の先頭部分と一致し、末尾に 2 節だけ足される", () => {
    for (const mode of PROCEDURE_MODES) {
      const plain = renderBuiltinProcedure(mode);
      const withDocs = renderBuiltinProcedure(mode, { docs: true });
      assert.strictEqual(withDocs, plain + DOCS_SECTIONS);
      assert.ok(!plain.includes("## 文書(docs/)の扱い"));
      assert.ok(withDocs.includes("## 文書(docs/)の扱い"));
      assert.ok(withDocs.includes("## チャットの継続と引継ぎ"));
    }
  });

  test("自動テストありは末尾に「自動テスト」の 1 節だけ足され、docs の節の後に来る", () => {
    for (const mode of PROCEDURE_MODES) {
      const plain = renderBuiltinProcedure(mode);
      const withTests = renderBuiltinProcedure(mode, { tests: true });
      const withBoth = renderBuiltinProcedure(mode, { docs: true, tests: true });
      assert.strictEqual(withTests, plain + TEST_SECTIONS);
      assert.strictEqual(withBoth, plain + DOCS_SECTIONS + TEST_SECTIONS);
      assert.ok(!plain.includes("## 自動テスト"));
      assert.ok(!renderBuiltinProcedure(mode, { docs: true }).includes("## 自動テスト"));
      assert.ok(withTests.includes("## 自動テスト"));
      assert.strictEqual(withTests.split("## 自動テスト").length, 2);
    }
  });

  test("テストなしの本文は v5 と同一(版数の行を除く)", () => {
    // v5 のスナップショットはこの版数置換だけで v6 に更新した。v6 で足したものは
    // すべて {{TEST_SECTIONS}} の中にあり、テストなしでは空文字になる。
    // v7(layout)も solution 構成では版数の行だけが変わる。
    for (const mode of PROCEDURE_MODES) {
      const plain = renderBuiltinProcedure(mode);
      assert.ok(plain.startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION} (mode: `));
      assert.ok(!plain.includes("テスト"), `${mode}: テストなしの本文にテストの記述がある`);
      assert.ok(!plain.includes("data-testid"));
    }
  });

  test("自動テストの節: 3 層の置き場、観点表、data-testid、自己検証の 2 項目、design の完了条件", () => {
    assert.ok(TEST_SECTIONS.startsWith("\n## 自動テスト\n\n- "));
    assert.ok(TEST_SECTIONS.endsWith("\n"));
    for (const phrase of [
      "e2e/screen/",
      "e2e/api/",
      "e2e/host/",
      "*.test.ts",
      "| 読み取り元 | 観点 | 層 |",
      "Arrange(前提データ) / Act(操作) / Assert(確認)",
      "testId 接頭辞",
      'data-testid="<画面>-<役割>"',
      "変更した振る舞いにテストがあるか(ないなら理由)",
      "画面に追加した要素に data-testid を付けたか",
      "設計書 §9 の各バッチの完了条件を「自動テスト」と「手動確認」に分け",
      "e2e/<層>/<画面>.spec.ts",
    ]) {
      assert.ok(TEST_SECTIONS.includes(phrase), `自動テストの節に「${phrase}」がない`);
    }
    assert.strictEqual(
      TEST_SECTIONS.split("\n").filter((line) => line.startsWith("|")).length,
      8,
      "観点表はヘッダ + 区切り + 6 行",
    );
  });
});

suite("procedure: DB の確認(v8)・動作検証(v9)", () => {
  test("full モード(DB の確認あり)がスナップショットと一致する", () => {
    assert.strictEqual(renderBuiltinProcedure("full", { db: true }), fixture("full.db.md"));
  });

  test("DB の確認ありは末尾に「DB の確認」の 1 節だけ足され、docs・テストの節の後に来る(どの構成・モードでも)", () => {
    for (const layout of ["solution", "generic"] as const) {
      for (const mode of PROCEDURE_MODES) {
        const plain = renderBuiltinProcedure(mode, { layout });
        const all = renderBuiltinProcedure(mode, { layout, docs: true, tests: true });
        assert.strictEqual(renderBuiltinProcedure(mode, { layout, db: true }), plain + DB_SECTIONS);
        assert.strictEqual(renderBuiltinProcedure(mode, { layout, docs: true, tests: true, db: true }), all + DB_SECTIONS);
        assert.ok(!all.includes("## DB の確認"));
      }
    }
  });

  test("データの姿つき(v12): full モードがスナップショットと一致し、どの構成・モードでも末尾の節だけが替わる", () => {
    assert.strictEqual(renderBuiltinProcedure("full", { db: "data" }), fixture("full.db-data.md"));
    for (const layout of ["solution", "generic"] as const) {
      for (const mode of PROCEDURE_MODES) {
        const plain = renderBuiltinProcedure(mode, { layout });
        assert.strictEqual(renderBuiltinProcedure(mode, { layout, db: "data" }), plain + DB_SECTIONS_WITH_DATA);
      }
    }
  });

  test("データの姿つき(v12): DB_SECTIONS との違いは再実行のコマンドの --data と、足した 1 項目だけ", () => {
    const plain = DB_SECTIONS.split("\n");
    const data = DB_SECTIONS_WITH_DATA.split("\n");
    const added = data.filter((line) => !plain.includes(line));
    assert.strictEqual(data.length, plain.length + 1);
    assert.strictEqual(added.length, 2);
    assert.ok(added[0]?.includes("「npx tazuna-db schema --data --tables \"<テーブル名>,<テーブル名>\"」"));
    assert.strictEqual(added[0]?.replace("--data ", ""), plain.find((line) => line.includes("npx tazuna-db schema")));
    const line = added[1] ?? "";
    assert.ok(line.startsWith("- <db_schema> には、書き出した日のデータの姿もあります"));
    // ここで分かることは SQL を出させない・SQL で確かめるもの・推定のつながり・見本・隠した列
    for (const phrase of [
      "ここで分かることを確かめる SQL は出さないでください",
      "次の項目の確認用の SQL は、特定の行の値、書き出した日より後の変化、ここに無い集計のように、ここで分からないことにだけ",
      // 100 万行を超えるテーブルは先頭の行から集計される(tazuna-db の件数の行の語)
      "「先頭 N 行から」(英語の出力では the first N)とあるテーブルは、各列のデータが一部の行から",
      "「推定」(inferred)と書かれたものは外部キーではなく",
      "「隠した列」(hidden)の値は書かれていないので、推測で補わないでください",
      "見本の行は形を知るためのもの",
      // 見本の行の隠した列は置き換えた値(tazuna-db の standIn)
      "見本の行の隠した列の値は形だけをそろえた別の値なので、SQL の条件や期待する値に使わないでください",
    ]) {
      assert.ok(line.includes(phrase), phrase);
    }
    // 足した項目は最初の項目の直後(SQL を出す指示より前)
    assert.strictEqual(data.indexOf(line), data.findIndex((l) => l.includes("npx tazuna-db schema")) + 1);
  });

  test("DB の確認の節: SELECT だけ、checks/*.sql を create、実行コマンド、見出しになるコメント、行数の上限", () => {
    assert.ok(DB_SECTIONS.startsWith("\n## DB の確認(テスト用 DB)\n\n- "));
    assert.ok(DB_SECTIONS.endsWith("\n"));
    for (const phrase of [
      "<db_schema>",
      "推測しないでください",
      "npx tazuna-db schema --tables",
      "checks/<内容が分かる名前>.sql として create",
      "npx tazuna-db query checks/<名前>.sql",
      "書いてよいのは SELECT(WITH を含む)だけです",
      "1 文も実行されません",
      "-- コメントで 1 行",
      "先頭 50 行まで",
      "DB の事実として扱い",
    ]) {
      assert.ok(DB_SECTIONS.includes(phrase), `DB の確認の節に「${phrase}」がない`);
    }
  });

  test("動作検証の節(v9): checks/*.verify.md を create、実行コマンド、tazuna-db verify が読める書式", () => {
    const verify = DB_SECTIONS.slice(DB_SECTIONS.indexOf("\n## 動作検証(テスト用 DB)\n\n- "));
    assert.ok(verify.length < DB_SECTIONS.length, "動作検証の節がない");
    for (const phrase of [
      "checks/<内容が分かる名前>.verify.md として create",
      "npx tazuna-db verify checks/<名前>.verify.md",
      "「## 1. 受注を登録する」のような見出し",
      "「期待する DB の変化:」の 1 行",
      "「- テーブル名: 追加 1 行 (列=値, 列=値)」",
      "→ (更新後の列=値, ...)",
      "「- テーブル名: 変化なし」",
      "列=*",
      "列+=数 / 列-=数",
      "「- ほかのテーブル: 問わない」",
      "'...' で囲みます",
      "rewrite で出し直してください",
    ]) {
      assert.ok(verify.includes(phrase), `動作検証の節に「${phrase}」がない`);
    }
  });
});

suite("procedure: 描画", () => {
  test("プレースホルダが残らず、先頭コメントにバージョンとモードが入る", () => {
    for (const mode of PROCEDURE_MODES) {
      const rendered = renderBuiltinProcedure(mode);
      assert.ok(!rendered.includes("{{"), `${mode}: プレースホルダが残っている`);
      assert.ok(
        rendered.startsWith(
          `<!-- tazuna procedure v${PROCEDURE_VERSION} (mode: ${mode}) -->\n`,
        ),
      );
      assert.ok(rendered.endsWith("\n"));
    }
  });

  test("テンプレートには {{MODE}} / {{MODE_SECTIONS}} / {{DOCS_SECTIONS}} / {{TEST_SECTIONS}} / {{DB_SECTIONS}} が 1 回ずつあり、docs → テスト → DB の順で末尾", () => {
    assert.strictEqual(PROCEDURE_TEMPLATE.split("{{MODE}}").length, 2);
    assert.strictEqual(PROCEDURE_TEMPLATE.split("{{MODE_SECTIONS}}").length, 2);
    assert.strictEqual(PROCEDURE_TEMPLATE.split("{{DOCS_SECTIONS}}").length, 2);
    assert.strictEqual(PROCEDURE_TEMPLATE.split("{{TEST_SECTIONS}}").length, 2);
    assert.strictEqual(PROCEDURE_TEMPLATE.split("{{DB_SECTIONS}}").length, 2);
    assert.ok(!PROCEDURE_TEMPLATE.includes("{{FLOW_SECTIONS}}"));
    assert.ok(PROCEDURE_TEMPLATE.endsWith("{{DOCS_SECTIONS}}{{TEST_SECTIONS}}{{DB_SECTIONS}}"));
  });

  test("v22: 仕様書はコードから書く (正はコード・業務の言葉・メッセージはコードのまま・不具合に見えても既知の制限・docs: 変更なし)", () => {
    for (const phrase of [
      "正はコードです。",
      "済んだ設計書(status=done)はパックに入りません",
      "## 仕様書をコードから書く",
      "ユーザーは仕様書の差分を読んで変更を確かめます",
      "中身はすべてコードから書きます",
      "関数名・コントロール名は括弧で添えるだけ",
      "コードの文言をそのまま書きます",
      "コードが依頼・決めたこと・設計書と違う、または不具合に見えるときも、仕様書はコードのとおりに書き",
      "読むのは式そのものです(コードのコメント・メッセージ・前の回答の方針は、式と食い違っていることがあります)",
      "業務ルールを実装した所のコメントは ID だけにしてください(例: `' R-3`。",
      "ルールの中身(条件・値・メッセージ)とその理由はコメントに書き写さず",
      "docs: 変更なし (理由)",
      "仕様書の「判断の記録」へ移し、設計書の状態行を status=done にします",
    ]) {
      assert.ok(DOCS_SECTIONS.includes(phrase), `docs の節に「${phrase}」がない`);
    }
    const design = renderBuiltinProcedure("design", { docs: true });
    assert.ok(design.includes("設計書は、今回の変更 1 回分の依頼と判断のメモです"));
    assert.ok(design.includes("§1-3「仕様書の変わる所」"));
    assert.ok(design.includes("まだ実装していない振る舞いを仕様書に書かないでください"));
  });

  test("0.43.0 で開発の流れを無くした: tests / record モードは無く、前の版の procedure.md の {{FLOW_SECTIONS}} は空にする", () => {
    assert.deepStrictEqual([...PROCEDURE_MODES], ["full", "plan", "implement", "design"]);
    assert.ok(!isProcedureMode("tests"));
    assert.ok(!isProcedureMode("record"));
    for (const mode of PROCEDURE_MODES) {
      const body = renderBuiltinProcedure(mode, { docs: true, tests: true, db: true });
      for (const phrase of ["flow next", "flow back", "<flow>", "承認済みのテスト", "テストの段", "記録の段"]) {
        assert.ok(!body.includes(phrase), `${mode}: 「${phrase}」が残っている`);
      }
    }
    // 0.31.0〜0.42.0 の --print-procedure が書いた procedure.md は末尾に {{FLOW_SECTIONS}} がある
    const older = renderBuiltinProcedure("full", { docs: "placeholder", tests: "placeholder", db: "placeholder" }) + "{{FLOW_SECTIONS}}";
    assert.strictEqual(renderProcedureTemplate(older, "full", { docs: true }), renderBuiltinProcedure("full", { docs: true }));
  });

  test("db: \"placeholder\" は {{DB_SECTIONS}} を残し、実行時に設定に応じて置換される", () => {
    const printed = renderBuiltinProcedure("full", { docs: "placeholder", tests: "placeholder", db: "placeholder" });
    assert.ok(printed.endsWith("{{DOCS_SECTIONS}}{{TEST_SECTIONS}}{{DB_SECTIONS}}"));
    assert.strictEqual(renderProcedureTemplate(printed, "full", { db: true }), renderBuiltinProcedure("full", { db: true }));
    assert.strictEqual(renderProcedureTemplate(printed, "full", { db: "data" }), renderBuiltinProcedure("full", { db: "data" }));
    assert.strictEqual(renderProcedureTemplate(printed, "full"), renderBuiltinProcedure("full"));
  });

  test("docs / tests: \"placeholder\" は {{DOCS_SECTIONS}} / {{TEST_SECTIONS}} を残す(--print-procedure 用)", () => {
    const printed = renderBuiltinProcedure("full", { docs: "placeholder", tests: "placeholder" });
    assert.ok(printed.endsWith("{{DOCS_SECTIONS}}{{TEST_SECTIONS}}"));
    assert.ok(!printed.includes("{{MODE"));
    // 残したプレースホルダは実行時に設定に応じて置換される(procedure.md の運用)
    assert.strictEqual(renderProcedureTemplate(printed, "full", { docs: true }), renderBuiltinProcedure("full", { docs: true }));
    assert.strictEqual(renderProcedureTemplate(printed, "full", { tests: true }), renderBuiltinProcedure("full", { tests: true }));
    assert.strictEqual(renderProcedureTemplate(printed, "full", { docs: true, tests: true }), renderBuiltinProcedure("full", { docs: true, tests: true }));
    assert.strictEqual(renderProcedureTemplate(printed, "full"), renderBuiltinProcedure("full"));
    // 片方だけ placeholder にもできる
    const docsOnly = renderBuiltinProcedure("full", { docs: "placeholder" });
    assert.ok(docsOnly.endsWith("{{DOCS_SECTIONS}}"));
    assert.ok(!docsOnly.includes("{{TEST_SECTIONS}}"));
  });

  test("design: 調査 / 設計書 / 確認事項 / 継続判定の 4 節でコード変更を出させない", () => {
    const headings = MODE_SECTIONS.design.match(/^### .+$/gm);
    assert.deepStrictEqual(headings, [
      "### 1. 調査",
      "### 2. 設計書",
      "### 3. 確認事項",
      "### 4. 継続判定",
    ]);
    assert.ok(MODE_SECTIONS.design.includes("コードの変更はこのモードでは出しません"));
    assert.ok(MODE_SECTIONS.design.includes("status=ready"));
    assert.ok(MODE_SECTIONS.design.includes("必須"));
    assert.ok(MODE_SECTIONS.design.includes("後回し"));
  });

  test("full: 目的 / 調査 / 方針 / 変更 / 自己検証の 5 節(v13 で目的を足した)", () => {
    const headings = MODE_SECTIONS.full.match(/^### .+$/gm);
    assert.deepStrictEqual(headings, [
      "### 1. 目的",
      "### 2. 調査",
      "### 3. 方針",
      "### 4. 変更",
      "### 5. 自己検証",
    ]);
    assert.ok(MODE_SECTIONS.full.includes("完了の条件"));
  });

  test("plan: 調査 / 方針 / 質問の 3 節で changes.md を出させない", () => {
    const headings = MODE_SECTIONS.plan.match(/^### .+$/gm);
    assert.deepStrictEqual(headings, ["### 1. 調査", "### 2. 方針", "### 3. 質問"]);
    assert.ok(MODE_SECTIONS.plan.includes("changes.md を出さないでください"));
    assert.ok(!MODE_SECTIONS.plan.includes("changes.md を出してください"));
  });

  test("implement: 方針の確認 / 変更 / 自己検証の 3 節で調査を省く", () => {
    const headings = MODE_SECTIONS.implement.match(/^### .+$/gm);
    assert.deepStrictEqual(headings, [
      "### 1. 方針の確認",
      "### 2. 変更",
      "### 3. 自己検証",
    ]);
    assert.ok(MODE_SECTIONS.implement.includes("<plan>"));
    assert.ok(!MODE_SECTIONS.implement.includes("### 1. 調査"));
  });

  test("full と implement の自己検証は同じ文面", () => {
    const verify = (text: string) => text.slice(text.indexOf("自己検証"));
    assert.strictEqual(
      verify(MODE_SECTIONS.full),
      verify(MODE_SECTIONS.implement),
    );
  });

  test("renderProcedureTemplate: プレースホルダのないテンプレートはそのまま", () => {
    const custom = "# 独自の手順\n\n好きに書く\n";
    assert.strictEqual(renderProcedureTemplate(custom, "plan"), custom);
  });

  test("renderProcedureTemplate: 複数回のプレースホルダもすべて置換する", () => {
    const custom = "mode={{MODE}}\n{{MODE_SECTIONS}}\nagain {{MODE}}\n";
    const rendered = renderProcedureTemplate(custom, "implement");
    assert.strictEqual(
      rendered,
      `mode=implement\n${MODE_SECTIONS.implement}\nagain implement\n`,
    );
  });

  test("isProcedureMode", () => {
    assert.ok(isProcedureMode("full"));
    assert.ok(isProcedureMode("plan"));
    assert.ok(isProcedureMode("implement"));
    assert.ok(isProcedureMode("design"));
    assert.ok(!isProcedureMode("Full"));
    assert.ok(!isProcedureMode(""));
  });
});

suite("procedure: 構成の種類(layout、v7)", () => {
  test("solution のプレースホルダ置換後の文面は v6 と同じ語句を保つ(型の規則は v10 で <environment> を見る形に変えた)", () => {
    const text = renderBuiltinProcedure("full", { tests: true });
    for (const phrase of [
      "一般的な VB.NET / React のコード",
      "<ui_summary> は Designer.vb からの要約です",
      ".vbproj は編集しないでください",
      "どのフォーム・処理を変えるのか",
      "Option Strict が Off のプロジェクトでも、型変換は明示してください",
      "<environment> に書かれた Visual Basic と .NET Framework の版",
      "Handles 句",
      "Shift_JIS",
      "e2e/screen/",
    ]) {
      assert.ok(text.includes(phrase), `${phrase} がありません`);
    }
    assert.ok(!text.includes("{{LAYOUT:"), "プレースホルダが残っています");
  });

  test("generic の文面に VB.NET / WinForms 固有の記述が残らない", () => {
    for (const mode of PROCEDURE_MODES) {
      const text = renderBuiltinProcedure(mode, { layout: "generic", docs: true, tests: true });
      for (const phrase of [
        "VB.NET",
        "Designer",
        ".vbproj",
        "フォームか",
        "Option Strict",
        "<environment>",
        "Handles",
        "Shift_JIS",
        "e2e/screen/",
        "db.snapshot",
        "{{LAYOUT:",
      ]) {
        assert.ok(!text.includes(phrase), `${mode}: ${phrase} が残っています`);
      }
      assert.ok(text.startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION} (mode: ${mode}, layout: generic) -->\n`));
    }
  });

  test("generic でも共通の節(パックの読み方 / 回答の構成 / 判断の原則)と新規ファイルの規則は残る", () => {
    const text = renderBuiltinProcedure("full", { layout: "generic" });
    for (const phrase of [
      "## パックの読み方",
      "## 回答の構成",
      "## 判断の原則",
      "### 5. 自己検証",
      "新規ファイルは changes.md の create で出してください。パスは <file_summary> に示す物理パスの規則で書いてください",
      "<contract_summary> がある場合",
      "[MASKED] は伏せ字です",
      "骨格のみ(skeleton)",
    ]) {
      assert.ok(text.includes(phrase), `${phrase} がありません`);
    }
  });

  test("テンプレートの {{LAYOUT:...}} は LAYOUT_TEXT の両構成に同じキーで定義されている", () => {
    const names = [...PROCEDURE_TEMPLATE.matchAll(/\{\{LAYOUT:([A-Z_]+)\}\}/g)].map((m) => m[1]);
    assert.ok(names.length > 0);
    for (const name of names) {
      assert.ok(name !== undefined && name in LAYOUT_TEXT.solution, `solution に ${name} がありません`);
      assert.ok(name !== undefined && name in LAYOUT_TEXT.generic, `generic に ${name} がありません`);
    }
    assert.deepStrictEqual(Object.keys(LAYOUT_TEXT.solution).sort(), Object.keys(LAYOUT_TEXT.generic).sort());
  });

  test("MODE_SECTIONS / TEST_SECTIONS は solution 構成のもの(後方互換)。generic との差は自己検証とテストの置き場の行だけ", () => {
    assert.strictEqual(MODE_SECTIONS, MODE_SECTIONS_BY_LAYOUT.solution);
    assert.strictEqual(TEST_SECTIONS, TEST_SECTIONS_BY_LAYOUT.solution);
    // plan / design は自己検証を持たないので構成で変わらない
    assert.strictEqual(MODE_SECTIONS_BY_LAYOUT.generic.plan, MODE_SECTIONS_BY_LAYOUT.solution.plan);
    assert.strictEqual(MODE_SECTIONS_BY_LAYOUT.generic.design, MODE_SECTIONS_BY_LAYOUT.solution.design);
    assert.notStrictEqual(MODE_SECTIONS_BY_LAYOUT.generic.full, MODE_SECTIONS_BY_LAYOUT.solution.full);
    assert.notStrictEqual(MODE_SECTIONS_BY_LAYOUT.generic.implement, MODE_SECTIONS_BY_LAYOUT.solution.implement);
    assert.ok(MODE_SECTIONS_BY_LAYOUT.generic.full.includes("- 新規ファイルは create で出している"));
  });

  test("procedure.md(カスタム文)にプレースホルダが無ければ layout は影響しない", () => {
    const custom = "# 自前の手順\n{{MODE}} で動く\n";
    assert.strictEqual(
      renderProcedureTemplate(custom, "full", { layout: "generic" }),
      renderProcedureTemplate(custom, "full"),
    );
  });
});

suite("procedure: v10(コメント方針・<environment>・自己検証の表)", () => {
  const COMMENT_HEADING = "\n## コード中のコメント\n\n- ";

  test("どの構成・モードでも「コード中のコメント」の節が「判断の原則」の直後に 1 回だけある", () => {
    for (const layout of ["solution", "generic"] as const) {
      for (const mode of PROCEDURE_MODES) {
        const text = renderBuiltinProcedure(mode, { layout, docs: true, tests: true, db: true });
        assert.strictEqual(text.split(COMMENT_HEADING).length, 2, `${layout}/${mode}`);
        const principles = text.indexOf("\n## 判断の原則\n");
        const comments = text.indexOf(COMMENT_HEADING);
        assert.ok(principles >= 0 && principles < comments, `${layout}/${mode}: 判断の原則の後にない`);
        const between = text.slice(principles + 1, comments);
        assert.ok(!between.slice(3).includes("\n## "), `${layout}/${mode}: 間に別の節がある`);
        const docs = text.indexOf("\n## 文書(docs/)の扱い");
        assert.ok(comments < docs, `${layout}/${mode}: docs の節より前にない`);
      }
    }
  });

  test("コメントの節: なぜだけ・経緯は changes.md へ・コメントアウトで残さない・修正履歴を手本にしない・範囲内の食い違いは直す", () => {
    const text = renderBuiltinProcedure("full");
    const section = text.slice(text.indexOf(COMMENT_HEADING));
    for (const phrase of [
      "「なぜそうするか」",
      "「何をしているか」は書かないでください",
      "changes.md の CHANGES の概要に書いてください",
      "古いコードをコメントアウトして残さないでください",
      "既存コードにある修正履歴のコメント(日付・担当者・START / END の印など)は、書き方の手本にしないでください",
      "変更するメソッドの外のコメントには触れないでください",
    ]) {
      assert.ok(section.includes(phrase), `コメントの節に「${phrase}」がない`);
    }
    assert.ok(text.includes("ただしコメントは次の「コード中のコメント」に従います"));
  });

  test("v23: 変えるメソッドの経緯・コメントアウト・言い直しは依頼に無くても消し、メソッドの外には触れない", () => {
    assert.strictEqual(PROCEDURE_VERSION >= 23, true);
    for (const layout of ["solution", "generic"] as const) {
      for (const mode of PROCEDURE_MODES) {
        const text = renderBuiltinProcedure(mode, { layout });
        const section = text.slice(text.indexOf(COMMENT_HEADING));
        for (const phrase of [
          "今回変更するメソッド(VB の Sub / Function・プロパティを含む。直前の説明のコメントと、メソッドを囲む START / END の印も含む)",
          "依頼に無くても同じ変更で削除してください",
          "コードを読めば分かることを言い直しているだけのコメント",
          "コードに合わせて直すか削除してください",
          "「なぜそうするか」のコメント(利用者の要望や業務の事情を書いたものを含む)は、短くせず文言のまま残します",
          "ファイルの先頭の更新履歴や、ほかのメソッドの修正履歴も残します",
        ]) {
          assert.ok(section.includes(phrase), `${layout}/${mode}: コメントの節に「${phrase}」がない`);
        }
        assert.ok(!section.includes("変更する範囲の外のコメントには触れないでください"), `${layout}/${mode}`);
      }
      for (const mode of ["full", "implement"] as const) {
        assert.ok(
          MODE_SECTIONS_BY_LAYOUT[layout][mode].includes(
            "変更したメソッドに、変更の経緯のコメントやコメントアウトした古いコードが残っていない(ほかのメソッドのコメントは変えていない)",
          ),
          `${layout}/${mode}: 自己検証`,
        );
      }
    }
  });

  test("v24: 設計書は使うときだけ。動作確認 OK の回は設計書が無くても仕様書を書き直し、引継ぎ書は続きがあるときだけ", () => {
    assert.strictEqual(PROCEDURE_VERSION >= 24, true);
    for (const layout of ["solution", "generic"] as const) {
      const text = renderBuiltinProcedure("full", { layout, docs: true });
      for (const phrase of [
        "設計書は、ユーザーが使うときだけのものです。design モードのとき以外で、<docs> に作業中の設計書(status が draft か ready)が無ければ、設計書を作らずに、依頼とこのチャットでの相談から直接変更を出してください",
        "相談で決めたことは、動作確認が取れた回に仕様書の業務ルール・例と「判断の記録」に書きます",
        "設計書が無いまま依頼が大きいと分かったとき(新しい画面やテーブルを作る・複数の画面にまたがる・何回かの changes.md に分けて実装する・決めることが多い)は、変更を出さずに、設計書で進めることを勧めてください",
        "tazuna pack --mode design --design <名前> でパックを作り直し",
        "ユーザーがこのまま進めると言えば、設計書なしで進めます",
        "依頼とこのチャットで決めたこと(設計書があればその業務ルールと例)に 1 つずつ照らしてください",
        "仕様書の更新(同意を待たない): ユーザーがビルドと動作確認の成功を伝えたら、その回答で、変更した画面・機能の仕様書を",
        "設計書のバッチを実装しているときはバッチが 1 つ完了したときで",
        "仕様書を更新するときに続きの作業が残っていれば(設計書のバッチが残っている・依頼の一部がまだ)、同じ changes.md で引継ぎ書",
        "続きの作業が残っていなければ、引継ぎ書は新しく作りません",
        "次の依頼はこのチャットで続けられます",
        "仕様書・引継ぎ書だけの changes.md は数えない",
      ]) {
        assert.ok(text.includes(phrase), `${layout}: 「${phrase}」がない`);
      }
      // 0.43.0 までの「実装バッチが 1 つ完了し…」を引き金にした毎回の引継ぎは無い
      assert.ok(!text.includes("「引継ぎ」(同意を待たない): 実装バッチが 1 つ完了し"), layout);
    }
    // docs/ 連携の無い本文には設計書の話を入れない
    assert.ok(!renderBuiltinProcedure("full").includes("設計書は、ユーザーが使うときだけのものです"));
  });

  test("自己検証の表から「空行・インデント込みで逐語一致か」を外し、呼んでいるものの実在を確かめる列にした", () => {
    for (const layout of ["solution", "generic"] as const) {
      for (const mode of ["full", "implement"] as const) {
        const text = MODE_SECTIONS_BY_LAYOUT[layout][mode];
        assert.ok(!text.includes("空行・インデント込みで逐語一致か"), `${layout}/${mode}`);
        assert.ok(
          text.includes(
            "| ファイル | ブロック | パック内に全文があるか | ファイル内で一意か | 呼んでいる既存のメソッド・プロパティ・コントロール・列がパック内にあるか |",
          ),
          `${layout}/${mode}`,
        );
        assert.ok(text.includes("コメントアウトした古いコードが入っていない"), `${layout}/${mode}`);
      }
    }
  });

  test("方針の段(full / plan)で、呼ぶ既存のものをパック内で確かめさせる", () => {
    for (const mode of ["full", "plan"] as const) {
      assert.ok(
        MODE_SECTIONS[mode].includes("変更で呼ぶ既存のメソッド・プロパティ・コントロール・列は、パック内で定義を確かめたものだけにしてください"),
        mode,
      );
    }
  });

  test("solution の自己検証にだけ <environment> の版の確認がある", () => {
    const line = "- <environment> の Visual Basic と .NET Framework の版で使えない構文・API を使っていない";
    assert.ok(MODE_SECTIONS_BY_LAYOUT.solution.full.includes(line));
    assert.ok(MODE_SECTIONS_BY_LAYOUT.solution.implement.includes(line));
    assert.ok(!MODE_SECTIONS_BY_LAYOUT.generic.full.includes("<environment>"));
  });
});

suite("procedure: v13 / v24(前提を書く・曖昧なら先に聞く・推奨の答え・目的と完了の条件)", () => {
  function principles(text: string): string {
    const start = text.indexOf("\n## 判断の原則\n");
    return text.slice(start, text.indexOf("\n## コード中のコメント\n"));
  }

  test("判断の原則: 細かい点は質問せず、前提を CHANGES の概要に「前提: 」の行で書く (v24 から振る舞いの曖昧さは先に聞く)", () => {
    for (const layout of ["solution", "generic"] as const) {
      const text = principles(renderBuiltinProcedure("full", { layout }));
      for (const phrase of [
        "依頼で決まっていることだけで書ける変更は、質問せずにそのまま変更を出してください",
        "振る舞いを左右しない細かい点(名前の付け方・定数の置き場所・内部の書き方など)は質問せず",
        "CHANGES の概要の 2 行目以降に「前提: 」で始まる行で 1 つずつ書いてください",
        "名前の付いた定数などにまとめてください",
        "1 つずつ推奨の答えを添えてください",
      ]) {
        assert.ok(text.includes(phrase), `${layout}: 「${phrase}」がない`);
      }
      assert.ok(!text.includes("推測で埋めず、質問してください"), `${layout}: v12 の文が残っている`);
      assert.ok(!text.includes("質問で止まらずに"), `${layout}: v13 の「質問で止まらず」が残っている`);
      assert.ok(!text.includes("{{"), `${layout}: プレースホルダが残っている`);
    }
  });

  test("質問だけで終えるのは振る舞いの曖昧さと 4 つの場合 (変える範囲は構成ごとの語句。v24)", () => {
    const stops = (text: string) => principles(text).match(/^  - .+$/gm);
    const solution = stops(renderBuiltinProcedure("full"));
    assert.strictEqual(solution?.length, 5);
    assert.ok(solution?.[0]?.includes("画面の振る舞いや業務ルール(条件と境目の値・画面に出すメッセージ・DB に入れる値・エラーのときの動き)を左右する"));
    assert.ok(solution?.[1]?.includes("どのフォーム・処理を変えるのか"));
    const generic = stops(renderBuiltinProcedure("full", { layout: "generic" }));
    assert.strictEqual(generic?.length, 5);
    assert.ok(generic?.[1]?.includes("どの画面・モジュールを変えるのか"));
    const cs = stops(renderBuiltinProcedure("full", { languages: ["cs"] }));
    assert.deepStrictEqual(cs, solution);
  });

  test("v24: 答えで決まったことは「決定: 」の行、「そのまま実装して」なら聞かずに推奨の答えを前提にする", () => {
    for (const layout of ["solution", "generic"] as const) {
      const text = principles(renderBuiltinProcedure("full", { layout }));
      assert.ok(text.includes("ユーザーが答えたら同じチャットで変更を出し、答えで決まったことを CHANGES の概要に「決定: 」で始まる行で 1 つずつ書いてください"));
      assert.ok(text.includes("ユーザーが「そのまま実装して」のように質問せずに進めるよう伝えたときは、上の場合でも質問せず、推奨の答えを「前提: 」の行に書いて変更を出してください"));
      assert.ok(text.includes("回答の構成が変更を出さないとしているモード(plan・design)では、そちらに従い"));
    }
  });

  test("full の方針は、質問だけで終えるときに当たらなければ前提として書いて進める", () => {
    assert.ok(MODE_SECTIONS.full.includes("当たらなければ、確かめたいことは前提として書いて進めてください"));
    assert.ok(!MODE_SECTIONS.full.includes("確認したいことがあれば、ここで質問し、変更を出さずに終えてください"));
  });

  test("plan の質問に推奨の答えを添えさせ、implement に完了の条件を書かせる。design は変えない", () => {
    assert.ok(MODE_SECTIONS.plan.includes("1 つずつ推奨の答えを添えてください"));
    assert.ok(MODE_SECTIONS.implement.includes("完了の条件(どうなれば終わりか)"));
    assert.ok(!MODE_SECTIONS.design.includes("完了の条件"));
  });
});

suite("procedure: v14(DB に書き込む変更では手順ファイルを完了の条件にする)", () => {
  function verifySection(sections: string): string {
    return sections.slice(sections.indexOf("\n## 動作検証(テスト用 DB)\n"));
  }

  test("動作検証の節: 頼まれていなくても同じ changes.md で手順ファイルを出し、完了の条件にする", () => {
    for (const sections of [DB_SECTIONS, DB_SECTIONS_WITH_DATA]) {
      const verify = verifySection(sections);
      for (const phrase of [
        "画面やバッチが DB に書き込む動きを変えるとき(機能の追加・変更・不具合の修正)は、頼まれていなくても",
        "同じ changes.md で出し、それを完了の条件にしてください",
        "「npx tazuna-db verify checks/<名前>.verify.md の結果がすべて OK」",
        "直す前の動きなら NG になる手順",
        "DB に書き込まない変更(画面の表示、ファイルへの書き出しなど)では手順ファイルを出さず",
      ]) {
        assert.ok(verify.includes(phrase), `動作検証の節に「${phrase}」がない`);
      }
    }
  });

  test("足した項目は、手順ファイルを出す指示の直後で、書式の説明より前", () => {
    const lines = verifySection(DB_SECTIONS).split("\n");
    const create = lines.findIndex((line) => line.includes(".verify.md として create"));
    const added = lines.findIndex((line) => line.includes("頼まれていなくても"));
    const format = lines.findIndex((line) => line.startsWith("- 手順は、"));
    assert.ok(create >= 0 && added === create + 1 && format === added + 1);
  });

  test("見出しの例は手順の中身を書いたもの(「## 1. すること」をそのまま書かせない)", () => {
    assert.ok(!DB_SECTIONS.includes("「## 1. すること」"));
    assert.ok(DB_SECTIONS.includes("見出しは照合の結果の表に出ます"));
  });

  test("DB の無い本文には足さない", () => {
    for (const mode of PROCEDURE_MODES) {
      assert.ok(!renderBuiltinProcedure(mode).includes("頼まれていなくても"));
    }
  });
});
