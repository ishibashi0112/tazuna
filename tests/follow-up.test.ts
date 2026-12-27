/**
 * 前の変更の残り (v0.46.0): 仕様書の更新もれと、消すはずのコメントを、次のパックの <follow_up> で AI に伝える。
 * 純粋なロジックは core/follow-up.ts、適用・巻き戻し・パックでの動きは commands/follow-up.ts
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { packCommand } from "../src/commands/pack.ts";
import { undoCommand } from "../src/commands/undo.ts";
import {
  COMMENT_ROUNDS,
  describeFollowUp,
  dropPaths,
  EMPTY_FOLLOW_UP,
  markPacked,
  MAX_COMMENTS,
  MAX_UNSPECCED,
  mergeFollowUp,
  parseFollowUp,
  pruneFollowUp,
  renderFollowUp,
  renderFollowUpBlock,
  type FollowUp,
} from "../src/core/follow-up.ts";

const doc = (...lines: string[]): string => lines.join("\n");

const history = (path: string, text: string) => ({ path, kind: "history" as const, text });

describe("core/follow-up", () => {
  it("書いて読むと同じ。壊れている・形の違う記録は空", () => {
    const followUp: FollowUp = { comments: [{ ...history("src/A.vb", "' 旧処理"), packed: true, rounds: 1 }], unspecced: ["src/B.vb"] };
    expect(parseFollowUp(renderFollowUp(followUp))).toEqual(followUp);
    for (const broken of ["", "[]", "null", '{"format":2,"comments":[],"unspecced":["a"]}']) expect(parseFollowUp(broken)).toEqual(EMPTY_FOLLOW_UP);
    // 知らない種類・文字列でない項目は読み飛ばす (状態ディレクトリは信用しない)
    expect(
      parseFollowUp('{"format":1,"comments":[{"path":"a","kind":"__proto__","text":"x"},{"path":1,"kind":"history","text":"x"},5],"unspecced":[1,"","b.cs"]}'),
    ).toEqual({ comments: [], unspecced: ["b.cs"] });
  });

  it("適用の分を重ねる。同じものは 1 つにし、数の上限は新しい方を残す", () => {
    const first = mergeFollowUp(EMPTY_FOLLOW_UP, { comments: [history("src/A.vb", "' x")], unspecced: ["src/A.vb"] });
    const again = mergeFollowUp(first, { comments: [history("SRC\\a.vb", "' x"), history("src/A.vb", "' y")], unspecced: ["src\\A.vb", "src/B.vb"] });
    expect(again.comments.map((c) => c.text)).toEqual(["' x", "' y"]);
    expect(again.unspecced).toEqual(["src/A.vb", "src/B.vb"]);
    const many = mergeFollowUp(EMPTY_FOLLOW_UP, {
      comments: Array.from({ length: MAX_COMMENTS + 5 }, (_, i) => history("a.vb", `' ${i}`)),
      unspecced: Array.from({ length: MAX_UNSPECCED + 5 }, (_, i) => `${i}.vb`),
    });
    expect(many.comments).toHaveLength(MAX_COMMENTS);
    expect(many.comments.at(-1)?.text).toBe(`' ${MAX_COMMENTS + 4}`);
    expect(many.unspecced.at(-1)).toBe(`${MAX_UNSPECCED + 4}.vb`);
  });

  it("AI に伝えても残り続けるコメントは、残すと決めたものとみなして外す", () => {
    let current: FollowUp = { comments: [history("a.vb", "' x")], unspecced: [] };
    // まだ伝えていない間の適用では数えない
    current = mergeFollowUp(current, EMPTY_FOLLOW_UP);
    expect(current.comments[0]?.rounds).toBeUndefined();
    for (let i = 1; i < COMMENT_ROUNDS; i++) {
      current = mergeFollowUp(markPacked(current), EMPTY_FOLLOW_UP);
      expect(current.comments[0]?.rounds).toBe(i);
    }
    expect(mergeFollowUp(markPacked(current), EMPTY_FOLLOW_UP).comments).toEqual([]);
  });

  it("消えたコメント・消えたファイル・仕様書に書かれたファイルを外す", () => {
    const followUp: FollowUp = {
      comments: [history("a.vb", "' 残っている"), history("a.vb", "' 消した"), history("gone.vb", "' x")],
      unspecced: ["a.vb", "specced.vb", "gone.vb"],
    };
    const lines = (path: string): string[] | null => (path === "gone.vb" ? null : ["  ' 残っている  "]);
    expect(pruneFollowUp(followUp, { lines, specced: (p) => p === "specced.vb" })).toEqual({ comments: [history("a.vb", "' 残っている")], unspecced: ["a.vb"] });
    expect(dropPaths(followUp, ["A.vb"])).toEqual({ comments: [history("gone.vb", "' x")], unspecced: ["specced.vb", "gone.vb"] });
  });

  it("ブロックは残りのある節だけ。行の中身は変換 (伏せ字) を通す", () => {
    expect(renderFollowUpBlock({ stale: [], followUp: EMPTY_FOLLOW_UP })).toBeUndefined();
    expect(describeFollowUp(0, EMPTY_FOLLOW_UP)).toBeUndefined();
    const block = renderFollowUpBlock({
      stale: [],
      followUp: { comments: [history("a.vb", "' pwd = abc"), history("a.vb", "' y")], unspecced: [] },
      transform: (t) => t.replace("abc", "[MASKED]"),
    });
    expect(block).toMatch(/^<follow_up>\n[\s\S]*\n<\/follow_up>\n$/);
    expect(block).toContain("- a.vb\n  - 変更の経緯: ' pwd = [MASKED]\n  - 変更の経緯: ' y");
    expect(block).not.toContain("## まだ仕様書に書いていない変更");
    expect(block).not.toContain("## コードに追いついていない仕様書");
  });
});

describe("適用 → パック → 次の適用", () => {
  let output: string[] = [];
  beforeEach(() => {
    output = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation(((chunk: unknown) => (output.push(String(chunk)), true)) as typeof stream.write);
    }
  });
  afterEach(() => vi.restoreAllMocks());
  const printed = (): string => {
    const text = output.join("");
    output = [];
    return text;
  };

  const CODE = doc("Public Class Order", "    Sub Save()", "        If qty <= 0 Then Return", "    End Sub", "End Class", "");

  function setup(docs: boolean): { root: string; drop: string } {
    const root = mkdtempSync(join(tmpdir(), "tazuna-followup-"));
    const drop = mkdtempSync(join(tmpdir(), "tazuna-followup-drop-"));
    for (const d of [".tazuna", "src"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", extraRoots: [{ path: "src", include: ["**/*.vb"] }], docs }));
    writeFileSync(join(root, "src/Order.vb"), CODE);
    return { root, drop };
  }

  let n = 0;
  async function apply(root: string, drop: string, summary: string, ...sections: string[]): Promise<number> {
    const p = join(drop, `c${++n}.md`);
    writeFileSync(p, doc("## CHANGES", "", summary, "", ...sections, ""), "utf8");
    return applyCommand([p, "--root", root, "--yes"]);
  }
  const create = (path: string, text: string): string => doc(`### FILE: ${path} (create)`, "<<<<<<< CONTENT", text, ">>>>>>> END", "");
  const replace = (path: string, from: string, to: string): string => doc(`### FILE: ${path} (replace)`, "<<<<<<< SEARCH", from, "=======", to, ">>>>>>> REPLACE", "");
  const SPEC = doc("# 受注入力 仕様書", "", "## 13. 対象ファイル", "", "| ファイル | 役割 |", "|---|---|", "| src/Order.vb | 登録 |");
  const FILE = ".tazuna/followup.json";
  const blockOf = (root: string): string => {
    expect(packCommand([root, "--no-clip"])).toBe(0);
    return /^<follow_up>\n[\s\S]*?^<\/follow_up>$/m.exec(readFileSync(join(root, "repomix-output.prompt.md"), "utf8"))?.[0] ?? "";
  };

  it("仕様書の無い変更を知らせ、次のパックで伝え、仕様書ができたら消える", async () => {
    const { root, drop } = setup(true);
    expect(await apply(root, drop, "0 も通す", replace("src/Order.vb", "        If qty <= 0 Then Return", "        If qty < 0 Then Return"))).toBe(0);
    expect(printed()).toContain("! 仕様書の更新が入っていません (変えたコード: src/Order.vb)。次のパックで AI に伝えます");
    expect(blockOf(root)).toContain("## まだ仕様書に書いていない変更");
    expect(blockOf(root)).toContain("- src/Order.vb");
    expect(printed()).toContain("前の変更の残り: 仕様書に書いていないコード 1 件");
    expect(await apply(root, drop, "仕様書", create("docs/spec/受注入力.md", SPEC))).toBe(0);
    expect(printed()).not.toContain("仕様書の更新が入っていません");
    expect(blockOf(root)).toBe("");
    expect(existsSync(join(root, FILE))).toBe(false);
  });

  it("コードと仕様書が同じ changes.md なら何も言わない。デザイナー・設定のファイルだけの変更も言わない", async () => {
    const { root, drop } = setup(true);
    await apply(root, drop, "0 も通す", replace("src/Order.vb", "        If qty <= 0 Then Return", "        If qty < 0 Then Return"), create("docs/spec/受注入力.md", SPEC));
    await apply(root, drop, "配置", create("src/Order.Designer.vb", "Partial Class Order\nEnd Class"), create("vite.config.ts", "export default {}"));
    expect(printed()).not.toContain("仕様書の更新が入っていません");
    expect(blockOf(root)).toBe("");
  });

  it("「docs: 変更なし」で挙げたファイルは外す。挙げていないものは残る", async () => {
    const { root, drop } = setup(true);
    await apply(root, drop, "足す", create("src/A.vb", "Class A\nEnd Class"), create("src/B.vb", "Class B\nEnd Class"));
    await apply(root, drop, "整理\n\ndocs: 変更なし (A.vb は定数だけ)", replace("src/A.vb", "Class A", "Class A2"));
    const block = blockOf(root);
    expect(block).toContain("- src/B.vb");
    expect(block).not.toContain("- src/A.vb");
  });

  it("残ったコメントを次のパックに書き添える。消せば外れ、docs/ 連携が無くても働く", async () => {
    const { root, drop } = setup(false);
    await apply(root, drop, "足す", replace("src/Order.vb", "        If qty <= 0 Then Return", "        ' 2026/12/27 修正 0 件を通す\n        ' pwd = \"hunter2hunter2\"\n        If qty < 0 Then Return"));
    expect(printed()).toContain("コメント");
    const block = blockOf(root);
    expect(block).toContain("## 残っているコメント");
    expect(block).toContain("  - 変更の経緯: ' 2026/12/27 修正 0 件を通す");
    expect(block).not.toContain("hunter2");
    expect(block).not.toContain("## まだ仕様書に書いていない変更");
    await apply(root, drop, "消す", replace("src/Order.vb", "        ' 2026/12/27 修正 0 件を通す\n", ""));
    expect(blockOf(root)).not.toContain("0 件を通す");
  });

  it("巻き戻したら、その変更の残りも消える", async () => {
    const { root, drop } = setup(true);
    await apply(root, drop, "足す", replace("src/Order.vb", "        If qty <= 0 Then Return", "        ' 2026/12/27 修正 0 件を通す\n        If qty < 0 Then Return"));
    expect(existsSync(join(root, FILE))).toBe(true);
    expect(await undoCommand(["--root", root, "--yes"])).toBe(0);
    expect(existsSync(join(root, FILE))).toBe(false);
    expect(blockOf(root)).toBe("");
  });
});
