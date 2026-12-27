/**
 * docs/ 連携(docs.ts)の単体テスト。ファイルシステムは fake を注入する。
 */

import { suite, test } from "vitest";
import * as assert from "node:assert";
import * as path from "node:path";
import { DEFAULT_DOCS_CONFIG, DOC_TEMPLATES, DOCS_README, LEGACY_DOCS_CONFIG } from "../../src/pack/assets/docTemplates.ts";
import {
  describeDocs,
  type DocsDeps,
  docsNotes,
  docsReadmePath,
  type DocsResolution,
  isBuiltinDocsReadme,
  packDocs,
  parseDesignStatus,
  parseLegacyFlowStages,
  promptDocs,
  promptTemplateKinds,
  renderDocsBlock,
  renderTemplatesBlock,
  resolveDocs,
} from "../../src/pack/docs.ts";

const ROOT = path.resolve("/work/repo");
const CONFIG = { ...DEFAULT_DOCS_CONFIG, ...LEGACY_DOCS_CONFIG };

function fakeDeps(files: Record<string, string>): DocsDeps {
  const map = new Map(Object.entries(files).map(([p, c]) => [path.resolve(ROOT, ...p.split("/")), c]));
  return {
    readTextFile: (p) => map.get(path.resolve(p)),
    listFileNames: (dir) => {
      const names = [...map.keys()].filter((k) => path.dirname(k) === path.resolve(dir)).map((k) => path.basename(k));
      return names.length === 0 ? undefined : names;
    },
  };
}

const resolve = (files: Record<string, string>, config = CONFIG): DocsResolution => resolveDocs(ROOT, config, fakeDeps(files));
const paths = (entries: readonly { relativePath: string }[]) => entries.map((e) => e.relativePath);

const DRAFT = "<!-- slnmix design: status=draft blocking=3 deferred=1 -->\n# 受注入力 設計書\n";
const READY = "<!-- slnmix design: status=ready blocking=0 deferred=2 -->\n# 締め 設計書\n";
const DONE = "<!-- slnmix design: status=done blocking=0 deferred=0 -->\n# 済んだ設計書\n";

suite("docs: resolveDocs", () => {
  test("仕様書・作業メモ・決まりを読む。ひな型は内蔵", () => {
    const docs = resolve({
      "docs/spec/締め.md": "締め\n",
      "docs/spec/受注入力.md": "受注\n",
      "docs/spec/_draft.md": "x",
      "docs/spec/.hidden.md": "x",
      "docs/spec/図.png": "x",
      "docs/MEMO.md": "# 作業メモ\n",
      "docs/RULES.md": "# 決まり\n",
    });
    assert.strictEqual(docs.spec.length, 2);
    assert.ok(docs.spec.every((d) => d.kind === "spec"));
    assert.deepStrictEqual(paths(docs.memo), ["docs/MEMO.md"]);
    assert.strictEqual(docs.memo[0]?.legacy, undefined);
    assert.strictEqual(docs.rules?.relativePath, "docs/RULES.md");
    assert.strictEqual(docs.templates.spec.source, "builtin");
    assert.deepStrictEqual(docs.diagnostics, []);
    // spec → rules → memo の順
    assert.deepStrictEqual(packDocs(docs).map((d) => d.kind), ["spec", "spec", "rules", "memo"]);
    assert.strictEqual(describeDocs(docs), "仕様書 2 件 / 作業メモあり(docs/MEMO.md。続きから進められます) / 決まりあり");
  });

  test("ディレクトリがなくてもエラーにしない(空)", () => {
    const docs = resolve({});
    assert.deepStrictEqual([docs.spec, docs.memo, docs.closed, docs.rules, docs.diagnostics], [[], [], [], undefined, []]);
    assert.strictEqual(describeDocs(docs), "仕様書 0 件 / 作業メモなし");
  });

  test("docs/templates/<kind>.md があれば内蔵ひな型を置き換える", () => {
    const docs = resolve({ "docs/templates/spec.md": "# 独自\n" });
    assert.deepStrictEqual(docs.templates.spec, { content: "# 独自\n", source: "file" });
    assert.strictEqual(docs.templates.memo.content, DOC_TEMPLATES.memo);
    assert.ok(describeDocs(docs).endsWith("ひな型の上書き: spec"));
  });

  test("設定で場所を変えられる。決まりは作業メモと同じディレクトリ", () => {
    const docs = resolve(
      { "doc/仕様/x.md": "x\n", "doc/メモ.md": "m\n", "doc/RULES.md": "r\n" },
      { ...CONFIG, spec: "doc/仕様", memo: "doc/メモ.md" } as unknown as typeof CONFIG,
    );
    assert.deepStrictEqual(paths(packDocs(docs)), ["doc/仕様/x.md", "doc/RULES.md", "doc/メモ.md"]);
    assert.ok(docsNotes(docs)[0]?.includes("仕様書 doc/仕様/<画面名または機能名>.md、作業メモ doc/メモ.md、プロジェクトの決まり doc/RULES.md"));
  });
});

suite("docs: 0.45.0 までの設計書・引継ぎ書を作業メモとして続ける", () => {
  test("parseDesignStatus: 先頭 3 行以内の状態行だけを読む。推測しない", () => {
    assert.strictEqual(parseDesignStatus(`\uFEFF${DRAFT}`), "draft");
    assert.strictEqual(parseDesignStatus(READY.replace(/\n/g, "\r\n")), "ready");
    assert.strictEqual(parseDesignStatus("# x\n\n<!-- slnmix design: status=done -->\n"), "done");
    assert.strictEqual(parseDesignStatus("# x\n\n\n<!-- slnmix design: status=done -->\n"), undefined);
    assert.strictEqual(parseDesignStatus("<!-- slnmix design: status=approved -->\n"), undefined);
    assert.strictEqual(parseDesignStatus("# 設計書\n"), undefined);
  });

  test("draft・ready・状態行なしの設計書と引継ぎ書は作業メモ、done はパックに入れない", () => {
    const docs = resolve({
      "docs/design/a.md": DRAFT,
      "docs/design/b.md": READY,
      "docs/design/c.md": "# 状態行なし\n",
      "docs/design/d.md": DONE,
      "docs/HANDOFF.md": "# 引継ぎ\n",
    });
    assert.deepStrictEqual(
      docs.memo.map((d) => [d.relativePath, d.kind, d.legacy]),
      [
        ["docs/HANDOFF.md", "memo", "handoff"],
        ["docs/design/a.md", "memo", "design"],
        ["docs/design/b.md", "memo", "design"],
        ["docs/design/c.md", "memo", "design"],
      ],
    );
    assert.deepStrictEqual(paths(docs.closed), ["docs/design/d.md"]);
    assert.ok(!paths(packDocs(docs)).includes("docs/design/d.md"));
    assert.deepStrictEqual(docs.diagnostics, []);
  });

  test("注記: 続きから引き継ぐこと・新しい作業メモを作らないこと・無くなった操作に従わないこと・閉じ方", () => {
    const notes = docsNotes(resolve({ "docs/design/b.md": READY, "docs/HANDOFF.md": "# 引継ぎ\n" })).join("\n");
    for (const phrase of [
      "設計書 docs/design/b.md と 引継ぎ書 docs/HANDOFF.md は、前の版の書き方の作業メモです",
      "残っている作業をここから引き継いで続けてください",
      "新しい作業メモは作らず",
      "--mode などの操作・「継続判定」・承認の決まりは無くなったので、従わないでください",
      "1 行目を「<!-- slnmix design: status=done -->」にしてください(ファイルは消さない)",
      "引継ぎ書は delete してください",
    ]) {
      assert.ok(notes.includes(phrase), phrase);
    }
    // 前の版の作業メモがある間は、新しい置き場を勧めない
    assert.ok(!notes.includes("作業メモ docs/MEMO.md"));
    // 引継ぎ書だけなら設計書の閉じ方は書かない
    const handoffOnly = docsNotes(resolve({ "docs/HANDOFF.md": "h\n" })).join("\n");
    assert.ok(!handoffOnly.includes("設計書") && handoffOnly.includes("引継ぎ書は delete"));
  });

  const stage = { approvedAt: "2026-12-05T00:00:00Z", by: "u" };
  const flow = (designs: Record<string, unknown>) => JSON.stringify({ format: 1, designs, session: null });
  const blank = { premise: null, implemented: null, done: null };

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

  test("0.42.0 までの流れで完了した設計書は、状態行が ready のままでも済み。draft に戻したものは続き。旧 .petari/ も読む", () => {
    const designs = {
      "docs/design/a.md": { ...blank, done: stage },
      "docs/design/b.md": { ...blank, done: stage },
      "docs/design/c.md": { ...blank, done: stage },
    };
    for (const dir of [".tazuna", ".petari"]) {
      const docs = resolve({
        "docs/design/a.md": READY,
        "docs/design/b.md": DRAFT,
        "docs/design/c.md": "# 状態行なし\n",
        [`${dir}/flow.json`]: flow(designs),
      });
      assert.deepStrictEqual(paths(docs.closed), ["docs/design/a.md", "docs/design/c.md"]);
      assert.deepStrictEqual(paths(docs.memo), ["docs/design/b.md"]);
    }
  });

  test("0.42.0 の流れで実装まで済んだ設計書は、新しく実装せずに仕様書を書いて閉じるよう書く", () => {
    const docs = resolve({
      "docs/design/締め.md": READY,
      ".tazuna/flow.json": flow({ "docs/design/締め.md": { ...blank, implemented: stage } }),
    });
    assert.strictEqual(docs.memo[0]?.implemented, true);
    assert.ok(docsNotes(docs).some((n) => n.includes("docs/design/締め.md の作業は実装まで済んでいます(新しく実装しない)")));
  });
});

suite("docs: 注記", () => {
  test("文書の置き場: まだ無いものは「まだ無い」", () => {
    assert.deepStrictEqual(docsNotes(resolve({})), [
      "文書の置き場: 仕様書 docs/spec/<画面名または機能名>.md(まだ無い)、作業メモ docs/MEMO.md(まだ無い)、プロジェクトの決まり docs/RULES.md(まだ無い)",
    ]);
  });

  test("前のひな型の章立ての仕様書は、次に直すときに今の章立てへ rewrite させる", () => {
    const old = [
      "# 受注入力 仕様書",
      "## 1. 概要", "受注を入力する。",
      "## 3. 画面と操作", "一覧と保存ボタン。",
      "## 4. 機能一覧", "| F-1 | 保存 |",
      "## 5. 処理フロー(機能ごと)", "1. 保存する",
      "## 7. 業務ルール・制約", "| R-1 | 締めた月は保存しない |",
      "",
    ].join("\n");
    const notes = docsNotes(resolve({ "docs/spec/受注入力.md": old, "docs/spec/新.md": DOC_TEMPLATES.spec }));
    const hit = notes.filter((n) => n.includes("(0.42.0 まで) のひな型の章立て"));
    assert.strictEqual(hit.length, 1);
    assert.ok(hit[0]?.includes("仕様書 docs/spec/受注入力.md は"));
    assert.ok(hit[0]?.includes('<template kind="spec"> の章立てで全体を rewrite'));
    assert.ok(hit[0]?.includes("ID と例の番号は変えず"));
  });

  test("決まりに「' R-3: 理由」の書き方が残っていれば、ID だけの書き方に従い決まりを直すよう注記する", () => {
    const legacy = docsNotes(resolve({ "docs/RULES.md": "業務ルールの理由は ' R-3: 理由 の形で書く\n" }));
    assert.ok(legacy.some((n) => n.includes("コメントは今は ID だけ")));
    assert.ok(!docsNotes(resolve({ "docs/RULES.md": "業務ルールは ' R-3 だけ\n" })).some((n) => n.includes("ID だけ")));
  });

  test("docs/README.md: init が書いたもの(どの版も 1 行目が同じ)を見分ける", () => {
    assert.ok(isBuiltinDocsReadme(DOCS_README));
    assert.ok(isBuiltinDocsReadme(`\uFEFF\n${DOCS_README}`));
    assert.ok(!isBuiltinDocsReadme("# 自分で書いた README\n"));
    assert.strictEqual(docsReadmePath(CONFIG), "docs/README.md");
    assert.strictEqual(docsReadmePath({ ...CONFIG, spec: "spec" } as unknown as typeof CONFIG), "README.md");
  });
});

suite("docs: 出力", () => {
  test("renderDocsBlock: <doc> に path / kind、変換関数を通し、notes を先頭に載せる", () => {
    const docs = resolve({ 'docs/spec/a"b.md': "pw=secret\n", "docs/MEMO.md": "メモ\r\n" });
    const block = renderDocsBlock(packDocs(docs), (t) => t.replace("secret", "[MASKED]"), ["注記 1"]);
    assert.ok(block.startsWith("<docs>\nプロジェクトの文書(docs/)。"));
    assert.ok(block.includes("\n- 注記 1\n\n<doc "));
    assert.ok(block.includes('<doc path="docs/spec/a&quot;b.md" kind="spec">\npw=[MASKED]\n</doc>'));
    assert.ok(block.endsWith('<doc path="docs/MEMO.md" kind="memo">\nメモ\n</doc>\n</docs>\n'));
    assert.ok(renderDocsBlock([]).includes("(文書はまだありません)"));
  });

  test("promptDocs: 決まりと作業メモだけ。長いものは上限までにして残りの名前を返す", () => {
    const small = promptDocs(resolve({ "docs/spec/a.md": "仕様\n", "docs/RULES.md": "r\n", "docs/MEMO.md": "m\n" }));
    assert.deepStrictEqual(paths(small.entries), ["docs/RULES.md", "docs/MEMO.md"]);
    assert.deepStrictEqual(small.omitted, []);
    const long = "あ".repeat(40_000);
    const big = promptDocs(resolve({ "docs/design/a.md": long, "docs/design/b.md": long, "docs/design/c.md": "短い\n" }));
    assert.deepStrictEqual(paths(big.entries), ["docs/design/a.md", "docs/design/c.md"]);
    assert.deepStrictEqual(paths(big.omitted), ["docs/design/b.md"]);
    // 1 つ目は上限を超えていても載せる (続きから進めるための文書なので)
    assert.strictEqual(promptDocs(resolve({ "docs/MEMO.md": "あ".repeat(70_000) })).entries.length, 1);
  });

  test("promptTemplateKinds / renderTemplatesBlock: 決まりのひな型は決まりが無いときだけ", () => {
    const docs = resolve({ "docs/RULES.md": "r\n" });
    assert.deepStrictEqual(promptTemplateKinds(docs), ["spec", "memo"]);
    assert.deepStrictEqual(promptTemplateKinds(resolve({})), ["spec", "memo", "rules"]);
    const block = renderTemplatesBlock(docs, ["memo"]);
    assert.ok(block.includes(`<template kind="memo">\n${DOC_TEMPLATES.memo.trimEnd()}\n</template>`));
  });
});
