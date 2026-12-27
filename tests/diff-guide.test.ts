import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand, lineChangeLabel } from "../src/commands/apply.ts";
import { countLineChanges } from "../src/core/diff.ts";

const doc = (...lines: string[]): string => lines.join("\n");
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("適用の結果に添える増減の行数", () => {
  it("足した行と消した行を数える", () => {
    expect(countLineChanges(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual({ added: 2, removed: 1 });
    expect(countLineChanges([], ["a", "b"])).toEqual({ added: 2, removed: 0 });
    expect(countLineChanges(["a"], [])).toEqual({ added: 0, removed: 1 });
  });

  it("差が大きく差分の計算を打ち切ったときは数えない (全行の入れ替え・並べ替えを 0 とは見せない)", () => {
    const a = Array.from({ length: 30_000 }, (_, i) => `line ${i}`);
    const b = a.map((l, i) => (i % 15 === 0 ? `${l} changed` : l));
    expect(countLineChanges(a, b)).toBeNull();
    expect(countLineChanges(a.slice(0, 3000), a.slice(0, 3000).reverse())).toBeNull();
    expect(lineChangeLabel(bytes(a.join("\n")), bytes(b.join("\n")))).toBe("");
    // 打ち切らない範囲 (差が 2000 行まで) は数える
    const c = a.map((l, i) => (i % 30 === 0 ? `${l} changed` : l));
    expect(countLineChanges(a, c)).toEqual({ added: 1000, removed: 1000 });
  });

  it("作成・削除・変更のどれでも表示し、読めないファイル (UTF-16) では付けない", () => {
    expect(lineChangeLabel(null, bytes("a\nb\n"))).toBe(" (+2 -0 行)");
    expect(lineChangeLabel(bytes("a\nb\n"), null)).toBe(" (+0 -2 行)");
    expect(lineChangeLabel(bytes("a\r\nb\r\n"), bytes("a\r\nc\r\nd\r\n"))).toBe(" (+2 -1 行)");
    expect(lineChangeLabel(Uint8Array.of(0xff, 0xfe, 0x61, 0x00), bytes("a\n"))).toBe("");
  });

  describe("tazuna の出力", () => {
    let output: string[];
    beforeEach(() => {
      output = [];
      const capture = (chunk: string | Uint8Array): boolean => {
        output.push(String(chunk));
        return true;
      };
      vi.spyOn(process.stdout, "write").mockImplementation(capture);
      vi.spyOn(process.stderr, "write").mockImplementation(capture);
    });
    afterEach(() => vi.restoreAllMocks());

    it("ファイルごとに増減の行数を出し、差分の見方を案内する", async () => {
      const root = mkdtempSync(join(tmpdir(), "tazuna-guide-"));
      const drop = mkdtempSync(join(tmpdir(), "tazuna-guide-drop-"));
      writeFileSync(join(root, "tazuna.config.json"), "{}");
      writeFileSync(join(root, "a.txt"), "one\ntwo\nthree\n");
      const changes = join(drop, "changes.md");
      writeFileSync(
        changes,
        doc(
          "## CHANGES",
          "",
          "a.txt を直して b.txt を追加",
          "",
          "### FILE: a.txt (replace)",
          "<<<<<<< SEARCH",
          "two",
          "=======",
          "2",
          "2.5",
          ">>>>>>> REPLACE",
          "",
          "### FILE: b.txt (create)",
          "<<<<<<< CONTENT",
          "x",
          "y",
          "z",
          ">>>>>>> END",
          "",
        ),
      );
      expect(await applyCommand([changes, "--root", root, "--yes"])).toBe(0);
      const text = output.join("");
      expect(text).toContain("replace a.txt — 1/1 ブロック (+2 -1 行)");
      expect(text).toContain("create  b.txt (+3 -0 行)");
      expect(text).toContain("差分は VS Code のソース管理 (git diff) で確かめられます。戻すときは `tazuna undo` です。");
    });
  });
});
