/**
 * 内蔵作業手順文(assets/procedure)の単体テスト。
 * 出力は tests/fixtures/pack/procedure/<名前>.md のスナップショットで固定する。
 * 文面を意図的に変えたときは PROCEDURE_VERSION を上げ、UPDATE_PROCEDURE=1 を付けて
 * このテストを動かすとスナップショットを書き直せる(差分を読んでからコミットする)。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DOCS_SECTIONS,
  LAYOUT_TEXT,
  PROCEDURE_LAYOUTS,
  PROCEDURE_TEMPLATE,
  PROCEDURE_VERSION,
  type RenderProcedureOptions,
  renderBuiltinProcedure,
  renderProcedureTemplate,
  TEST_SECTIONS_BY_LAYOUT,
} from "../../src/pack/assets/procedure.ts";

const FIXTURES = path.resolve(import.meta.dirname, "..", "fixtures", "pack", "procedure");

/** スナップショットの名前と、その描画の設定 */
const SNAPSHOTS: Readonly<Record<string, RenderProcedureOptions>> = {
  solution: {},
  "solution.docs": { docs: true },
  "solution.docs.tests": { docs: true, tests: true },
  "solution.cs": { languages: ["cs"] },
  "solution.vb-cs.docs.tests": { languages: ["vb", "cs"], docs: true, tests: true },
  generic: { layout: "generic" },
  "generic.docs.tests": { layout: "generic", docs: true, tests: true },
};

suite("procedure: スナップショット", () => {
  for (const [name, options] of Object.entries(SNAPSHOTS)) {
    test(`${name}.md と一致する`, () => {
      const file = path.join(FIXTURES, `${name}.md`);
      const rendered = renderBuiltinProcedure(options);
      if (process.env["UPDATE_PROCEDURE"] === "1") fs.writeFileSync(file, rendered);
      assert.strictEqual(rendered, fs.readFileSync(file, "utf8"));
    });
  }

  test("プレースホルダが残らず、1 行目に版が入る", () => {
    for (const options of Object.values(SNAPSHOTS)) {
      const text = renderBuiltinProcedure(options);
      assert.ok(!text.includes("{{"), JSON.stringify(options));
      assert.ok(text.startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION}`));
      assert.ok(text.endsWith("\n"));
    }
    assert.ok(renderBuiltinProcedure({ languages: ["cs"] }).startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION} (language: C#) -->\n`));
    assert.ok(renderBuiltinProcedure({ layout: "generic" }).startsWith(`<!-- tazuna procedure v${PROCEDURE_VERSION} (layout: generic) -->\n`));
  });

  test("0.46.0 で無くしたもの(モード・設計書・引継ぎ書・継続判定・DB の確認と動作検証)の指示が残っていない", () => {
    for (const options of Object.values(SNAPSHOTS)) {
      const text = renderBuiltinProcedure(options);
      for (const phrase of [
        "モード",
        "--mode",
        "設計書",
        "引継ぎ書",
        "継続判定",
        "<plan>",
        "tazuna-db",
        "verify",
        "checks/",
        "動作確認 OK",
        "tazuna build",
        "tazuna commit",
        "flow next",
      ]) {
        assert.ok(!text.includes(phrase), `${JSON.stringify(options)}: 「${phrase}」が残っている`);
      }
    }
  });
});

suite("procedure: 描画", () => {
  test("docs → テストの順に末尾へ足すだけで、共通の本文は変わらない", () => {
    for (const layout of PROCEDURE_LAYOUTS) {
      const plain = renderBuiltinProcedure({ layout });
      const tests = TEST_SECTIONS_BY_LAYOUT[layout];
      assert.strictEqual(renderBuiltinProcedure({ layout, docs: true }), plain + DOCS_SECTIONS);
      assert.strictEqual(renderBuiltinProcedure({ layout, tests: true }), plain + tests);
      assert.strictEqual(renderBuiltinProcedure({ layout, docs: true, tests: true }), plain + DOCS_SECTIONS + tests);
      assert.ok(!plain.includes("テスト用の"));
      assert.ok(!plain.includes("data-testid"));
    }
  });

  test('"placeholder" は {{DOCS_SECTIONS}} / {{TEST_SECTIONS}} を残し、実行時に設定に応じて置換される(--print-procedure 用)', () => {
    const printed = renderBuiltinProcedure({ docs: "placeholder", tests: "placeholder" });
    assert.ok(printed.endsWith("{{DOCS_SECTIONS}}{{TEST_SECTIONS}}"));
    assert.strictEqual(renderProcedureTemplate(printed, { docs: true, tests: true }), renderBuiltinProcedure({ docs: true, tests: true }));
    assert.strictEqual(renderProcedureTemplate(printed), renderBuiltinProcedure());
  });

  test("前の版の --print-procedure が書いた procedure.md のプレースホルダも、文字のまま残さない", () => {
    const older = "モード {{MODE}}\n{{MODE_SECTIONS}}\n{{DOCS_SECTIONS}}{{TEST_SECTIONS}}{{DB_SECTIONS}}{{FLOW_SECTIONS}}";
    for (const layout of PROCEDURE_LAYOUTS) {
      const text = renderProcedureTemplate(older, { layout, docs: true });
      assert.ok(!text.includes("{{"));
      assert.ok(text.startsWith("モード full\n### 1. 目的\n"));
      assert.ok(text.endsWith(DOCS_SECTIONS));
    }
  });

  test("プレースホルダのない procedure.md はそのまま", () => {
    const custom = "# 独自の手順\n\n好きに書く\n";
    assert.strictEqual(renderProcedureTemplate(custom, { layout: "generic", docs: true, tests: true }), custom);
  });

  test("テンプレートの {{LAYOUT:...}} は LAYOUT_TEXT の両構成に同じキーで定義されている", () => {
    const names = [...PROCEDURE_TEMPLATE.matchAll(/\{\{LAYOUT:([A-Z_]+)\}\}/g)].map((m) => m[1]!);
    assert.ok(names.length > 0);
    for (const name of names) {
      assert.ok(name in LAYOUT_TEXT.solution && name in LAYOUT_TEXT.generic, name);
    }
    assert.deepStrictEqual(Object.keys(LAYOUT_TEXT.solution).sort(), Object.keys(LAYOUT_TEXT.generic).sort());
  });
});

suite("procedure: 構成と言語", () => {
  test("Visual Basic だけ・言語の省略・空は同じ本文で、C# の語句が入らない", () => {
    const plain = renderBuiltinProcedure();
    for (const languages of [["vb"], ["vb", "vb"], []] as const) {
      assert.strictEqual(renderBuiltinProcedure({ languages }), plain);
    }
    for (const phrase of ["C#", ".csproj", "Designer.cs"]) assert.ok(!plain.includes(phrase), phrase);
    for (const phrase of [
      "一般的な VB.NET / React のコード",
      "<ui_summary> は Designer.vb からの要約です",
      ".vbproj は編集しないでください",
      "<environment> に書かれた Visual Basic と .NET Framework の版",
      "Handles 句",
      "Shift_JIS",
    ]) {
      assert.ok(plain.includes(phrase), phrase);
    }
  });

  test("C#: Visual Basic 固有の語句が残らず、イベントの結び付けの置き場所を書く", () => {
    const cs = renderBuiltinProcedure({ languages: ["cs"] });
    for (const phrase of ["VB.NET", "Visual Basic", "Designer.vb", ".vbproj", "Option Strict", "Handles"]) {
      assert.ok(!cs.includes(phrase), phrase);
    }
    assert.ok(cs.includes("InitializeComponent() の後に += で書き"));
    assert.ok(cs.includes("結び付け済みのイベントを重ねて結び付けないでください"));
  });

  test("VB と C# の混在: 両方の語句を併記する", () => {
    const mixed = renderBuiltinProcedure({ languages: ["cs", "vb"] });
    for (const phrase of ["VB.NET / C#", "Designer.vb / Designer.cs", ".vbproj / .csproj", "Option Strict", "Nullable", "Handles 句と +="]) {
      assert.ok(mixed.includes(phrase), phrase);
    }
  });

  test("generic: VB.NET / WinForms 固有の記述が残らず、言語も見ない", () => {
    const text = renderBuiltinProcedure({ layout: "generic", docs: true, tests: true });
    for (const phrase of ["VB.NET", "Designer", ".vbproj", "フォームか", "Option Strict", "<environment>", "Handles", "Shift_JIS", "e2e/screen/", "db.snapshot"]) {
      assert.ok(!text.includes(phrase), phrase);
    }
    assert.strictEqual(renderBuiltinProcedure({ layout: "generic", languages: ["cs"] }), renderBuiltinProcedure({ layout: "generic" }));
    assert.ok(text.includes("新規ファイルは changes.md の create で出してください。パスは <file_summary> に示す物理パスの規則で書いてください"));
  });
});

/** 節(見出しから次の同じ深さの見出しまで) */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${heading} がない`);
  const level = `\n${heading.slice(0, heading.indexOf(" "))} `;
  const end = text.indexOf(level, start + heading.length + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

function assertPhrases(text: string, phrases: readonly string[]): void {
  for (const phrase of phrases) assert.ok(text.includes(phrase), `「${phrase}」がない`);
}

suite("procedure: 中身", () => {
  test("回答の構成は 目的 / 調査 / 方針 / 変更 / 自己検証 の 5 節", () => {
    for (const layout of PROCEDURE_LAYOUTS) {
      const text = renderBuiltinProcedure({ layout });
      assert.deepStrictEqual(text.match(/^### .+$/gm), ["### 1. 目的", "### 2. 調査", "### 3. 方針", "### 4. 変更", "### 5. 自己検証"]);
      assertPhrases(text, [
        "完了の条件(どうなれば終わりか)",
        "変更で呼ぶ既存のメソッド・プロパティ・コントロール・列は、パック内で定義を確かめたものだけにしてください",
        "当たらなければ、確かめたいことは前提として書いて進めてください",
        "| ファイル | ブロック | パック内に全文があるか | ファイル内で一意か | 呼んでいる既存のメソッド・プロパティ・コントロール・列がパック内にあるか |",
        "変更したメソッドに、変更の経緯のコメントやコメントアウトした古いコードが残っていない(ほかのメソッドのコメントは変えていない)",
      ]);
    }
    const line = "- <environment> の Visual Basic と .NET Framework の版で使えない構文・API を使っていない";
    assert.ok(renderBuiltinProcedure().includes(line));
    assert.ok(!renderBuiltinProcedure({ layout: "generic" }).includes("<environment>"));
  });

  test("判断の原則: 相談なら変更を出さない・決まっていれば出す・曖昧なら推奨つきで先に聞く・細かい点は前提", () => {
    for (const layout of PROCEDURE_LAYOUTS) {
      const text = section(renderBuiltinProcedure({ layout }), "## 判断の原則");
      assertPhrases(text, [
        "ユーザーが相談・調査・進め方だけを求めているとき",
        "依頼で決まっていることだけで書ける変更は、質問せずにそのまま変更を出してください",
        "質問は 1 回にまとめ、1 つずつ推奨の答えを添えてください",
        "「決定: 」で始まる行で 1 つずつ書いてください",
        "振る舞いを左右しない細かい点(名前の付け方・定数の置き場所・内部の書き方など)は質問せず",
        "CHANGES の概要の 2 行目以降に「前提: 」で始まる行で 1 つずつ書いてください",
        "ユーザーが「そのまま実装して」のように質問せずに進めるよう伝えたときは",
      ]);
      assert.strictEqual(text.match(/^ {2}- .+$/gm)?.length, 5);
    }
  });

  test("コメント: なぜだけ・経緯は書かない・変えるメソッドの不要なコメントは消す・外には触れない(<follow_up> を除く)", () => {
    for (const layout of PROCEDURE_LAYOUTS) {
      const text = renderBuiltinProcedure({ layout, docs: true, tests: true });
      assert.strictEqual(text.split("\n## コード中のコメント\n").length, 2);
      assertPhrases(section(text, "## コード中のコメント"), [
        "「なぜそうするか」",
        "「何をしているか」は書かないでください",
        "changes.md の CHANGES の概要に書いてください",
        "古いコードをコメントアウトして残さないでください",
        "書き方の手本にしないでください",
        "今回変更するメソッド(VB の Sub / Function・プロパティを含む。直前の説明のコメントと、メソッドを囲む START / END の印も含む)",
        "依頼に無くても同じ変更で削除してください",
        "短くせず文言のまま残します",
        "変更するメソッドの外のコメントには触れないでください",
        "<follow_up> に挙がっているコメントは、メソッドの外でも片付けます",
      ]);
    }
  });

  test("仕様書: 頼まれなくてもコードと同じ changes.md で直す。無ければ作る。変わらなければ「docs: 変更なし」", () => {
    assertPhrases(section(DOCS_SECTIONS, "## 仕様書はコードと一緒に直す"), [
      "必ずコードと同じ changes.md で直してください",
      "頼まれるのを待ったり、「仕様書も直しますか」と聞いたり、動作確認の結果を待ったりしないでください",
      '<template kind="spec"> の章立てで create してください',
      "仕様書の無い画面の小さな変更",
      "「docs: 変更なし (理由)」の 1 行",
      "仕様書は次の changes.md で出します",
    ]);
    assertPhrases(section(DOCS_SECTIONS, "## 仕様書をコードから書く"), [
      "中身はすべてコードから書きます",
      "コードの文言をそのまま書きます",
      "業務ルールを実装した所のコメントは ID だけにしてください(例: `' R-3`。",
      "読むのは式そのものです(コードのコメント・メッセージ・前の回答の方針は、式と食い違っていることがあります)",
      "仕様書はコードのとおりに書き、「未実装・既知の制限」に挙げて、回答の最初にユーザーへ知らせてください",
      "足す ID は仕様書にある最大の番号の次から付け",
      "計算・入力チェック・DB の読み書きを受け持つ共通のファイルも",
    ]);
  });

  test("文書: 作る・直す・消すのは AI。プロジェクト全体の決まりは決まりの文書へ", () => {
    assertPhrases(section(DOCS_SECTIONS, "## 文書(docs/)の扱い"), [
      "文書を作る・直す・消すのはあなたの仕事で、ユーザーは頼みません",
      "正はコードです。",
      "(「今後は〜して」など)",
      "「決まりの変更: 」で始まる行",
    ]);
  });

  test("作業メモ: 1 回で終わらないときだけ作り、毎回直し、「続きから」で始め、終わったら判断を仕様書へ移して消す", () => {
    assertPhrases(section(DOCS_SECTIONS, "## 作業メモ"), [
      "依頼が 1 回の changes.md で終わらないと分かったとき",
      "1 回で終わる変更では作りません",
      "作業メモと最初の変更を同じ changes.md で出してください",
      "「続きから」と言うか",
      "書いてある決定を聞き直さないでください",
      "作業メモと関係のない依頼なら、作業メモは変えずに",
      "仕様書の「判断の記録」へ移し、作業メモを delete してください",
    ]);
  });

  test("チャットの切り替え: 勧めるときだけ言う。4 つの条件・「このまま続ける」", () => {
    const text = section(DOCS_SECTIONS, "## チャットを切り替えるとき");
    assertPhrases(text, [
      "どれにも当たらないときは、チャットを続けるかどうかに触れないでください",
      "2 回効かなかった",
      "失敗レポートを 2 回受け取った",
      "changes.md を 5 回ほど出した",
      "このまま続ける",
    ]);
    assert.strictEqual(text.match(/^ {2}\d\. .+$/gm)?.length, 4);
  });

  test("自動テストの節: 3 層の置き場、観点表、data-testid、自己検証の 2 項目", () => {
    const text = TEST_SECTIONS_BY_LAYOUT.solution;
    assert.ok(text.startsWith("\n## 自動テスト\n\n- ") && text.endsWith("\n"));
    assertPhrases(text, [
      "e2e/screen/",
      "e2e/api/",
      "e2e/host/",
      "*.test.ts",
      "| 読み取り元 | 観点 | 層 |",
      "Arrange(前提データ) / Act(操作) / Assert(確認)",
      'data-testid="<画面>-<役割>"',
      "変更した振る舞いにテストがあるか(ないなら理由)",
      "画面に追加した要素に data-testid を付けたか",
    ]);
  });
});
