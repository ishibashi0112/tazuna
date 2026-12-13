/**
 * docs(docs/ 連携)の単体テスト。ファイルシステムは fake を注入する。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import * as path from "node:path";
import { DOC_TEMPLATES } from "../../src/pack/assets/docTemplates.ts";
import {
  allDocs,
  decideMode,
  describeDocs,
  type DocsDeps,
  docsReadmePath,
  doneStatusLine,
  isBuiltinDocsReadme,
  legacyDocNotes,
  missingDocNotes,
  packDocs,
  parseDesignStatus,
  parseLegacyFlowStages,
  promptDocs,
  promptTemplateKinds,
  renderDocsBlock,
  renderTemplatesBlock,
  resolveDocs,
  statusLineIndex,
} from "../../src/pack/docs.ts";
import { DOCS_README } from "../../src/pack/assets/docTemplates.ts";
import { DEFAULT_DOCS_CONFIG } from "../../src/pack/assets/docTemplates.ts";

const ROOT = path.resolve("/work/repo");
const CONFIG = { ...DEFAULT_DOCS_CONFIG };

function fakeDeps(files: Record<string, string>): DocsDeps {
  const map = new Map(
    Object.entries(files).map(([p, content]) => [path.resolve(ROOT, p), content]),
  );
  return {
    readTextFile: (p) => map.get(path.resolve(p)),
    listFileNames: (dir) => {
      const abs = path.resolve(dir);
      const names = [...map.keys()]
        .filter((k) => path.dirname(k) === abs)
        .map((k) => path.basename(k));
      return names.length === 0 ? undefined : names;
    },
  };
}

const DRAFT = "<!-- slnmix design: status=draft blocking=1 deferred=2 -->\n# 設計書\n";
const READY = "<!-- slnmix design: status=ready blocking=0 deferred=1 -->\n# 設計書\n";
const DONE = "<!-- slnmix design: status=done blocking=0 deferred=0 -->\n# 済んだ設計書\n";

suite("docs: parseDesignStatus", () => {
  test("1 行目の状態行を読む(BOM・空白・大文字小文字のキーを許容)", () => {
    assert.deepStrictEqual(parseDesignStatus(DRAFT), {
      status: "draft",
      blocking: 1,
      deferred: 2,
    });
    assert.deepStrictEqual(
      parseDesignStatus("﻿  <!--  slnmix design:  Status=ready   BLOCKING=0 -->  \r\n# x"),
      { status: "ready", blocking: 0, deferred: 0 },
    );
  });

  test("先頭 3 行以内なら見つける。4 行目以降は見ない", () => {
    assert.ok(parseDesignStatus(`# 見出し\n\n${DRAFT}`) !== undefined);
    assert.strictEqual(parseDesignStatus(`a\nb\nc\n${DRAFT}`), undefined);
  });

  test("status が draft / ready / done 以外、数値でない件数は undefined(推測しない)", () => {
    assert.deepStrictEqual(parseDesignStatus("<!-- slnmix design: status=done blocking=0 deferred=0 -->"), {
      status: "done",
      blocking: 0,
      deferred: 0,
    });
    assert.strictEqual(
      parseDesignStatus("<!-- slnmix design: status=closed blocking=0 -->"),
      undefined,
    );
    assert.strictEqual(
      parseDesignStatus("<!-- slnmix design: status=draft blocking=many -->"),
      undefined,
    );
    assert.strictEqual(parseDesignStatus("# 状態行なし\n"), undefined);
  });
});

suite("docs: resolveDocs", () => {
  test("design / spec の *.md を名前順に読み、handoff は 1 ファイル。ひな型は内蔵", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({
        "docs/design/b.md": READY,
        "docs/design/a.md": DRAFT,
        "docs/design/_draft.md": "無視(アンダースコア始まり)",
        "docs/design/notes.txt": "無視(md 以外)",
        "docs/spec/a.md": "# 仕様書\n",
        "docs/HANDOFF.md": "# 引継ぎ\n",
      }),
    );
    assert.deepStrictEqual(
      docs.design.map((d) => [d.relativePath, d.status?.status]),
      [
        ["docs/design/a.md", "draft"],
        ["docs/design/b.md", "ready"],
      ],
    );
    assert.strictEqual(docs.design[0]?.absolutePath, path.join(ROOT, "docs", "design", "a.md"));
    assert.deepStrictEqual(
      docs.spec.map((d) => d.relativePath),
      ["docs/spec/a.md"],
    );
    assert.strictEqual(docs.handoff?.relativePath, "docs/HANDOFF.md");
    assert.strictEqual(docs.handoff?.content, "# 引継ぎ\n");
    assert.strictEqual(docs.templates.design.source, "builtin");
    assert.strictEqual(docs.templates.design.content, DOC_TEMPLATES.design);
    assert.deepStrictEqual(docs.diagnostics, []);
    assert.strictEqual(allDocs(docs).length, 4);
  });

  test("ディレクトリがなくてもエラーにしない(空)", () => {
    const docs = resolveDocs(ROOT, CONFIG, fakeDeps({}));
    assert.deepStrictEqual(docs.design, []);
    assert.deepStrictEqual(docs.spec, []);
    assert.strictEqual(docs.handoff, undefined);
    assert.deepStrictEqual(docs.diagnostics, []);
  });

  test("状態行のない設計書は警告し、status なし(ready 扱い)で読む", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/legacy.md": "# 旧設計書\n" }),
    );
    assert.strictEqual(docs.design[0]?.status, undefined);
    assert.strictEqual(docs.diagnostics.length, 1);
    assert.ok(docs.diagnostics[0]?.message.includes("状態行がありません"));
  });

  test("docs/templates/<kind>.md があれば内蔵ひな型を置き換える", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/templates/handoff.md": "# 独自の引継ぎ書\n" }),
    );
    assert.deepStrictEqual(docs.templates.handoff, {
      content: "# 独自の引継ぎ書\n",
      source: "file",
    });
    assert.strictEqual(docs.templates.spec.source, "builtin");
    assert.ok(describeDocs(docs).includes("ひな型の上書き: handoff"));
  });

  test("設定で場所を変えられる", () => {
    const docs = resolveDocs(
      ROOT,
      { design: "doc/設計", spec: "doc/仕様", handoff: "doc/引継ぎ.md" },
      fakeDeps({ "doc/設計/x.md": READY, "doc/引継ぎ.md": "h\n" }),
    );
    assert.strictEqual(docs.design[0]?.relativePath, "doc/設計/x.md");
    assert.strictEqual(docs.handoff?.relativePath, "doc/引継ぎ.md");
  });
});

suite("docs: 0.42.0 までの流れで進めた設計書 (flow.json。0.44.0)", () => {
  const stage = { approvedAt: "2026-12-05T00:00:00Z", by: "u", premise: "a".repeat(64), tests: "a".repeat(64), report: null, ok: true, issues: 0 };
  const flow = (designs: Record<string, unknown>) => JSON.stringify({ format: 1, designs, session: null });
  const blank = { premise: null, history: [], tests: null, testsHistory: [], implemented: null, done: null };

  test("parseLegacyFlowStages: 取り消していない done / implemented だけを読む。形が違えば無視", () => {
    const stages = parseLegacyFlowStages(
      flow({
        "docs/design/a.md": { ...blank, implemented: stage, done: stage },
        "docs/design/b.md": { ...blank, implemented: stage },
        "docs/design/c.md": { ...blank, implemented: { ...stage, revokedAt: "2026-12-06T00:00:00Z" } },
        "docs/design/d.md": blank,
        "docs/design/e.md": "broken",
      }),
    );
    assert.deepStrictEqual([...stages], [
      ["docs/design/a.md", "done"],
      ["docs/design/b.md", "implemented"],
    ]);
    assert.strictEqual(parseLegacyFlowStages("{").size, 0);
    assert.strictEqual(parseLegacyFlowStages(JSON.stringify({ format: 2, designs: { "docs/design/a.md": { done: stage } } })).size, 0);
    assert.strictEqual(parseLegacyFlowStages(JSON.stringify({ format: 1, designs: [] })).size, 0);
  });

  test("完了した設計書は状態行が ready のままでも済み (done) として扱い、パックに入れない。知らせる", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({
        "docs/design/受注入力.md": READY,
        ".tazuna/flow.json": flow({ "docs/design/受注入力.md": { ...blank, implemented: stage, done: stage } }),
      }),
    );
    const entry = docs.design[0]!;
    assert.strictEqual(entry.status?.status, "done");
    assert.strictEqual(entry.legacyStage, "done");
    assert.strictEqual(packDocs(docs).length, 0);
    assert.ok(
      docs.diagnostics.some(
        (d) => d.message.includes("前の版 (0.42.0 まで) の流れで完了した設計書 1 件") && d.message.includes("このままで動きます") && d.message.includes("tazuna migrate --yes"),
      ),
    );
    const r = decideMode(docs, {});
    assert.ok(r.kind === "decided" && r.decision.mode === "full" && r.decision.defaultTask === undefined);
    assert.ok(r.kind === "decided" && r.decision.reason.includes("設計書はすべて済み"));
  });

  test("状態行の無い設計書にも当てる。draft に戻した設計書・done の状態行はそのまま。旧 .petari/ の flow.json も読む", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({
        "docs/design/a.md": "# 状態行なし\n",
        "docs/design/b.md": DRAFT,
        "docs/design/c.md": DONE,
        ".petari/flow.json": flow({
          "docs/design/a.md": { ...blank, done: stage },
          "docs/design/b.md": { ...blank, done: stage },
          "docs/design/c.md": { ...blank, done: stage },
        }),
      }),
    );
    const [a, b, c] = docs.design;
    assert.strictEqual(a?.status?.status, "done");
    assert.strictEqual(b?.status?.status, "draft");
    assert.strictEqual(b?.legacyStage, undefined);
    assert.strictEqual(c?.legacyStage, undefined);
    assert.strictEqual(docs.diagnostics.filter((d) => d.message.includes("前の版")).length, 1);
    // 前の版の記録で済みと決まったので、「状態行がありません (ready として扱います)」は出さない
    assert.ok(!docs.diagnostics.some((d) => d.message.includes("状態行がありません")));
  });

  test("完了した設計書が複数でも知らせは 1 行にまとめる", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({
        "docs/design/a.md": READY,
        "docs/design/b.md": READY,
        "docs/design/c.md": "# 状態行なし (flow.json に無い)\n",
        ".tazuna/flow.json": flow({ "docs/design/a.md": { ...blank, done: stage }, "docs/design/b.md": { ...blank, done: stage } }),
      }),
    );
    const notes = docs.diagnostics.filter((d) => d.message.includes("前の版"));
    assert.strictEqual(notes.length, 1);
    assert.ok(notes[0]?.message.includes("2 件") && notes[0].message.includes("docs/design/a.md、docs/design/b.md"));
    // flow.json に無い状態行なしの設計書は今までどおり
    assert.ok(docs.diagnostics.some((d) => d.message.includes("状態行がありません(ready として扱います): docs/design/c.md")));
  });

  test("statusLineIndex / doneStatusLine: 先頭 3 行以内の状態行の位置と、済みの状態行 (migrate が書き換える)", () => {
    assert.strictEqual(statusLineIndex(["\uFEFF<!-- slnmix design: status=ready blocking=0 deferred=1 -->", "# x"]), 0);
    assert.strictEqual(statusLineIndex(["# x", "", "<!-- slnmix design: status=ready -->"]), 2);
    assert.strictEqual(statusLineIndex(["# x", "", "", "<!-- slnmix design: status=ready -->"]), -1);
    assert.strictEqual(doneStatusLine({ status: "ready", blocking: 0, deferred: 2 }), "<!-- slnmix design: status=done blocking=0 deferred=2 -->");
    assert.strictEqual(doneStatusLine(undefined), "<!-- slnmix design: status=done blocking=0 deferred=0 -->");
  });

  test("実装まで済んだ設計書 (記録の手前) は、バッチではなく仕様書の書き直しと done を頼む。引継ぎ書より先", () => {
    const files = {
      "docs/design/締め.md": READY,
      "docs/HANDOFF.md": "h\n",
      ".tazuna/flow.json": flow({ "docs/design/締め.md": { ...blank, implemented: stage } }),
    };
    const docs = resolveDocs(ROOT, CONFIG, fakeDeps(files));
    assert.strictEqual(docs.design[0]?.legacyStage, "implemented");
    assert.strictEqual(docs.design[0]?.status?.status, "ready");
    assert.strictEqual(packDocs(docs).filter((d) => d.kind === "design").length, 1);
    assert.ok(docs.diagnostics.some((d) => d.message.includes("実装まで済み、仕様書への記録の手前だった設計書") && d.message.includes("動作確認 OK")));
    const r = decideMode(docs, {});
    assert.ok(r.kind === "decided" && r.decision.mode === "full");
    assert.ok(r.kind === "decided" && r.decision.reason.includes("前の版の流れで実装まで済んだ設計書あり"));
    assert.ok(r.kind === "decided" && r.decision.defaultTask?.includes("docs/design/締め.md は、前の版の流れで実装のバッチまで済み"));
    assert.ok(r.kind === "decided" && r.decision.defaultTask?.includes("status=done"));
    assert.ok(r.kind === "decided" && !r.decision.defaultTask?.includes("§9"));
    // flow.json が無ければ今までどおり
    const plain = decideMode(resolveDocs(ROOT, CONFIG, fakeDeps({ "docs/design/締め.md": READY })), {});
    assert.ok(plain.kind === "decided" && plain.decision.defaultTask?.includes("§9 の実装バッチ計画"));
  });
});

suite("docs: 0.42.0 までに書いた文書 (仕様書の章立て・決まり・docs/README.md。0.44.0)", () => {
  /** 0.42.0 のひな型 v8 の章立ての仕様書 */
  const LEGACY_SPEC = [
    "# 受注入力 仕様書",
    "## 1. 概要", "受注を入力する。",
    "## 3. 画面と操作", "一覧と保存ボタン。",
    "## 4. 機能一覧", "| ID | 機能 |", "|---|---|", "| F-1 | 保存 |",
    "## 5. 処理フロー(機能ごと)", "1. 保存する",
    "## 7. 業務ルール・制約", "| ID | ルール |", "|---|---|", "| R-1 | 締めた月は保存しない |",
    "## 9. 設計からの意図的な逸脱", "なし",
    "",
  ].join("\n");

  test("前のひな型の章立ての仕様書は、書き直す回に今の章立てへ rewrite するよう注記する (plan では出さない)", () => {
    const docs = resolveDocs(ROOT, CONFIG, fakeDeps({ "docs/spec/受注入力.md": LEGACY_SPEC, "docs/spec/今.md": DOC_TEMPLATES.spec }));
    const notes = legacyDocNotes(docs);
    assert.strictEqual(notes.length, 1);
    assert.ok(notes[0]?.includes("仕様書 docs/spec/受注入力.md は前の版 (0.42.0 まで) のひな型の章立て"));
    assert.ok(notes[0]?.includes('<template kind="spec"> の章立てで rewrite'));
    assert.ok(notes[0]?.includes("ID と例の番号は変えず"));
    assert.ok(missingDocNotes(docs, "full").some((n) => n.includes("前の版 (0.42.0 まで) のひな型の章立て")));
    assert.ok(missingDocNotes(docs, "design").some((n) => n.includes("前の版 (0.42.0 まで) のひな型の章立て")));
    assert.deepStrictEqual(missingDocNotes(docs, "plan"), []);
  });

  test("決まりに「' R-3: 理由」の書き方が残っていれば、ID だけの書き方に従い決まりを直すよう注記する", () => {
    const rules = (comment: string) =>
      legacyDocNotes(resolveDocs(ROOT, CONFIG, fakeDeps({ "docs/RULES.md": `# プロジェクトの決まり\n\n## 3. コメントの方針\n\n- ${comment}\n` })));
    assert.ok(rules("理由のコメントは「' R-3: 締めた月は直せない」の形")[0]?.includes("今は ID だけ(' R-3)"));
    assert.ok(rules("業務上の理由は S-2：のように書く").length === 1);
    assert.deepStrictEqual(rules("業務ルールを実装した所のコメントは ID だけ (' R-3)"), []);
    assert.deepStrictEqual(rules("HTTP-2: のような語は数えない (R-3 は文の中)"), []);
  });

  test("docs/README.md: init が書いたもの (どの版も 1 行目が同じ) を見分ける。パスは設計書ディレクトリの親", () => {
    assert.ok(isBuiltinDocsReadme(DOCS_README));
    assert.ok(isBuiltinDocsReadme(`\uFEFF\r\n${DOCS_README.replace(/\n/g, "\r\n")}`));
    assert.ok(!isBuiltinDocsReadme("# docs\n\nこのプロジェクトの文書\n"));
    assert.strictEqual(docsReadmePath(CONFIG), "docs/README.md");
    assert.strictEqual(docsReadmePath({ ...CONFIG, design: "design" }), "README.md");
    assert.strictEqual(docsReadmePath({ ...CONFIG, design: "doc\\設計" }), "doc/README.md");
  });
});

suite("docs: decideMode(自動選択)", () => {
  const decide = (files: Record<string, string>, input = {}) =>
    decideMode(resolveDocs(ROOT, CONFIG, fakeDeps(files)), input);

  test("設計書なし → full(依頼はチャットに書くので既定タスクなし。0.44.0)", () => {
    const r = decide({});
    assert.strictEqual(r.kind, "decided");
    if (r.kind !== "decided") return;
    assert.strictEqual(r.decision.mode, "full");
    assert.strictEqual(r.decision.currentDesign, undefined);
    assert.strictEqual(r.decision.defaultTask, undefined);
    assert.ok(r.decision.reason.includes("設計書なし。依頼から実装(設計書を使うときは --mode design)"));
    // 引継ぎ書があっても、設計書を使っていなければバッチを指す既定タスクは付けない (手順文が引継ぎ書の 0 を読ませる)
    const withHandoff = decide({ "docs/HANDOFF.md": "h\n" });
    assert.ok(withHandoff.kind === "decided" && withHandoff.decision.mode === "full");
    assert.ok(withHandoff.kind === "decided" && withHandoff.decision.defaultTask === undefined);
    // 明示の --mode full / plan も同じ
    const plan = decide({}, { explicitMode: "plan" });
    assert.ok(plan.kind === "decided" && plan.decision.defaultTask === undefined);
  });

  test("--mode design で新しい設計書を作る (設計書は使うときだけ。0.44.0)", () => {
    const r = decide({}, { explicitMode: "design" });
    assert.ok(r.kind === "decided" && r.decision.mode === "design");
    assert.ok(r.kind === "decided" && r.decision.reason === "指定: 新しい設計書を作成");
    assert.ok(r.kind === "decided" && r.decision.defaultTask?.includes("新しい設計書"));
  });

  test("済んだ設計書 (status=done) は数えない。すべて済めば full(依頼から)、ready があれば full(バッチ)", () => {
    const allDone = decide({ "docs/design/a.md": DONE, "docs/design/b.md": DONE });
    assert.ok(allDone.kind === "decided" && allDone.decision.mode === "full");
    assert.ok(allDone.kind === "decided" && allDone.decision.reason.includes("設計書はすべて済み"));
    assert.ok(allDone.kind === "decided" && allDone.decision.defaultTask === undefined);
    const mixed = decide({ "docs/design/a.md": DONE, "docs/design/b.md": READY });
    assert.ok(mixed.kind === "decided" && mixed.decision.mode === "full");
    assert.ok(mixed.kind === "decided" && mixed.decision.defaultTask?.includes("§9 の実装バッチ計画"));
    const withDraft = decide({ "docs/design/a.md": DONE, "docs/design/b.md": DRAFT });
    assert.ok(withDraft.kind === "decided" && withDraft.decision.currentDesign?.relativePath === "docs/design/b.md");
    // --design で済んだ設計書を開き直すことはできる (状態行を draft に戻すのは AI)
    const reopen = decide({ "docs/design/a.md": DONE }, { designArg: "a" });
    assert.ok(reopen.kind === "decided" && reopen.decision.currentDesign?.relativePath === "docs/design/a.md");
  });

  test("draft の設計書が 1 件 → design(継続)、既定タスクに未回答件数", () => {
    const r = decide({ "docs/design/a.md": DRAFT });
    assert.strictEqual(r.kind, "decided");
    if (r.kind !== "decided") return;
    assert.strictEqual(r.decision.mode, "design");
    assert.strictEqual(r.decision.currentDesign?.relativePath, "docs/design/a.md");
    assert.ok(r.decision.defaultTask?.includes("必須 1 件 / 後回し 2 件"));
  });

  test("draft が 2 件以上 → エラー(--design を促す)", () => {
    const r = decide({ "docs/design/a.md": DRAFT, "docs/design/b.md": DRAFT });
    assert.strictEqual(r.kind, "error");
    assert.ok(r.kind === "error" && r.message.includes("--design"));
  });

  test("ready(後回しが残っていても)+ 引継ぎ書なし → full(最初のバッチ)", () => {
    const r = decide({ "docs/design/a.md": READY });
    assert.strictEqual(r.kind, "decided");
    if (r.kind !== "decided") return;
    assert.strictEqual(r.decision.mode, "full");
    assert.ok(r.decision.reason.includes("最初のバッチ"));
    assert.ok(r.decision.defaultTask?.includes("後回し確認事項"));
  });

  test("ready + 引継ぎ書あり → full(続きから)、既定タスクは引継ぎ書を指す", () => {
    const r = decide({ "docs/design/a.md": READY, "docs/HANDOFF.md": "h\n" });
    assert.strictEqual(r.kind, "decided");
    if (r.kind !== "decided") return;
    assert.strictEqual(r.decision.mode, "full");
    assert.ok(r.decision.reason.includes("続きから"));
    assert.ok(r.decision.defaultTask?.includes("docs/HANDOFF.md"));
  });

  test("仕様書がなくても既定タスクの先頭で初版を作らせない(仕様書は動作確認が取れた回にコードから書く。0.43.0)", () => {
    const without = decide({ "docs/design/a.md": READY, "docs/HANDOFF.md": "h\n" });
    assert.ok(without.kind === "decided" && !without.decision.defaultTask?.includes("仕様書がまだない"));
    assert.ok(without.kind === "decided" && without.decision.defaultTask?.includes("docs/HANDOFF.md"));
  });

  test("状態行のない設計書は ready 扱い → full", () => {
    const r = decide({ "docs/design/legacy.md": "# 旧\n" });
    assert.ok(r.kind === "decided" && r.decision.mode === "full");
  });

  test("--mode 明示は自動選択より優先(design 以外)。--design との併用はエラー", () => {
    const r = decide({ "docs/design/a.md": DRAFT }, { explicitMode: "plan" });
    assert.ok(r.kind === "decided" && r.decision.mode === "plan" && r.decision.reason === "指定");
    const e = decide({}, { explicitMode: "full", designArg: "x" });
    assert.strictEqual(e.kind, "error");
  });

  test("--mode design + ready のみ → 新規作成の design", () => {
    const r = decide({ "docs/design/a.md": READY }, { explicitMode: "design" });
    assert.ok(r.kind === "decided" && r.decision.mode === "design");
    assert.ok(r.kind === "decided" && r.decision.currentDesign === undefined);
  });

  test("--design <既存名>(拡張子・ディレクトリの有無を問わない)→ その設計書を継続", () => {
    for (const arg of ["b", "b.md", "docs/design/b.md", "docs\\design\\b.md"]) {
      const r = decide({ "docs/design/a.md": DRAFT, "docs/design/b.md": READY }, { designArg: arg });
      assert.ok(r.kind === "decided", arg);
      if (r.kind !== "decided") return;
      assert.strictEqual(r.decision.mode, "design");
      assert.strictEqual(r.decision.currentDesign?.relativePath, "docs/design/b.md", arg);
    }
  });

  test("--design <新しい名前> → 新規作成先を設計ディレクトリ配下に決める", () => {
    const r = decide({ "docs/design/a.md": READY }, { designArg: "機種号機登録" });
    assert.ok(r.kind === "decided");
    if (r.kind !== "decided") return;
    assert.strictEqual(r.decision.mode, "design");
    assert.strictEqual(r.decision.newDesignPath, "docs/design/機種号機登録.md");
    assert.ok(r.decision.defaultTask?.includes("docs/design/機種号機登録.md"));
  });
});

suite("docs: 出力", () => {
  test("renderDocsBlock: <doc> に path / kind と設計書の状態属性、変換関数を通す", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/a.md": DRAFT, "docs/HANDOFF.md": 'pw = "secret"\n' }),
    );
    const block = renderDocsBlock(allDocs(docs), (t) => t.replace("secret", "[MASKED]"));
    assert.ok(block.startsWith("<docs>\n"));
    assert.ok(block.endsWith("</docs>\n"));
    assert.ok(
      block.includes(
        '<doc path="docs/design/a.md" kind="design" status="draft" blocking="1" deferred="2">\n<!-- slnmix design: status=draft blocking=1 deferred=2 -->\n# 設計書\n</doc>',
      ),
    );
    assert.ok(block.includes('<doc path="docs/HANDOFF.md" kind="handoff">\npw = "[MASKED]"\n</doc>'));
  });

  test("packDocs: 済んだ設計書 (status=done) はパックに入れない。ほかの文書はそのまま", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/a.md": DONE, "docs/design/b.md": READY, "docs/spec/a.md": "s\n", "docs/HANDOFF.md": "h\n" }),
    );
    assert.deepStrictEqual(
      packDocs(docs).map((d) => d.relativePath),
      ["docs/design/b.md", "docs/spec/a.md", "docs/HANDOFF.md"],
    );
    assert.strictEqual(allDocs(docs).length, 4);
  });

  test("renderDocsBlock: 文書がなければ注記だけ。notes は先頭ヘッダに箇条書きで載る", () => {
    assert.ok(renderDocsBlock([]).includes("(文書はまだありません)"));
    const block = renderDocsBlock([], (t) => t, ["注記 A", "注記 B"]);
    assert.ok(block.includes("\n- 注記 A\n- 注記 B\n\n(文書はまだありません)"));
  });

  test("missingDocNotes: ない仕様書・引継ぎ書・決まりを、いつ作るかと合わせて明示する", () => {
    const docs = resolveDocs(ROOT, CONFIG, fakeDeps({ "docs/design/機種号機登録.md": READY }));
    const notes = missingDocNotes(docs, "full");
    // 仕様書は動作確認が取れた回に今のコードから。決まり (RULES.md) も同じ回に
    assert.strictEqual(notes.length, 3);
    assert.ok(notes[0]?.includes("動作確認が取れた回に、変えた画面・機能の仕様書を今のコードから docs/spec/<画面名または機能名>.md"));
    assert.ok(notes[1]?.includes("続きの作業を残してチャットを切り替えるときに docs/HANDOFF.md を create"));
    assert.ok(notes[2]?.includes("動作確認が取れた回の changes.md で docs/RULES.md"));
    const designNotes = missingDocNotes(docs, "design");
    // 設計の始めには、改修対象の今の仕様書と、プロジェクトの決まり (RULES.md) も作ってもらう
    assert.strictEqual(designNotes.length, 2);
    assert.ok(designNotes[0]?.includes("改修対象の画面・機能に限った今の仕様書"));
    assert.ok(designNotes[0]?.includes("docs/spec/<画面名>.md"));
    assert.ok(designNotes[1]?.includes("docs/RULES.md を <template kind=\"rules\">"));
    const complete = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/a.md": READY, "docs/spec/a.md": "s\n", "docs/HANDOFF.md": "h\n" }),
    );
    assert.strictEqual(missingDocNotes(complete, "full").length, 1);
    assert.strictEqual(missingDocNotes(complete, "design").length, 1);
    assert.deepStrictEqual(missingDocNotes(complete, "plan"), []);
    const withRules = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/a.md": READY, "docs/spec/a.md": "s\n", "docs/HANDOFF.md": "h\n", "docs/RULES.md": "r\n" }),
    );
    assert.deepStrictEqual(missingDocNotes(withRules, "design"), []);
    assert.deepStrictEqual(missingDocNotes(withRules, "full"), []);
  });

  test("promptDocs: design モードは対象の設計書、それ以外は引継ぎ書だけ", () => {
    const docs = resolveDocs(
      ROOT,
      CONFIG,
      fakeDeps({ "docs/design/a.md": DRAFT, "docs/spec/a.md": "s\n", "docs/HANDOFF.md": "h\n" }),
    );
    const design = decideMode(docs, {});
    assert.ok(design.kind === "decided");
    if (design.kind !== "decided") return;
    assert.deepStrictEqual(
      promptDocs(docs, design.decision).map((d) => d.relativePath),
      ["docs/design/a.md"],
    );
    const full = decideMode(docs, { explicitMode: "full" });
    assert.ok(full.kind === "decided");
    if (full.kind !== "decided") return;
    assert.deepStrictEqual(
      promptDocs(docs, full.decision).map((d) => d.relativePath),
      ["docs/HANDOFF.md"],
    );
  });

  test("promptTemplateKinds / renderTemplatesBlock", () => {
    assert.deepStrictEqual(promptTemplateKinds("design"), ["design", "spec"]);
    assert.deepStrictEqual(promptTemplateKinds("full"), ["handoff", "spec"]);
    const docs = resolveDocs(ROOT, CONFIG, fakeDeps({}));
    const block = renderTemplatesBlock(docs, ["handoff"]);
    assert.ok(block.startsWith("<templates>\n"));
    assert.ok(block.includes('<template kind="handoff">\n# 引継ぎ書'));
    assert.ok(!block.includes('<template kind="spec">'));
    assert.ok(block.endsWith("</template>\n</templates>\n"));
  });
});
