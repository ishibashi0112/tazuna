import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { undoCommand } from "../src/commands/undo.ts";
import { sjisEncode } from "../src/core/sjis.ts";
import { listHistoryIds } from "../src/infra/history.ts";

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const sjis = (s: string): Uint8Array => sjisEncode(s).bytes;
const doc = (...lines: string[]): string => lines.join("\n");

const CHANGES = doc(
  "## CHANGES",
  "",
  "テスト変更一式。",
  "",
  "### FILE: legacy.vb (replace)",
  "<<<<<<< SEARCH",
  "Dim count As Integer = 1",
  "=======",
  "Dim count As Integer = 100",
  ">>>>>>> REPLACE",
  "",
  "### FILE: sub/new.ts (create)",
  "<<<<<<< CONTENT",
  "export const x = 1;",
  ">>>>>>> END",
  "",
  "### FILE: old.txt (delete)",
);

const ORIGINAL_VB = sjis("' コメント\r\nDim count As Integer = 1\r\nEnd Module");

async function setupApplied(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "tazuna-undo-"));
  writeFileSync(join(dir, "legacy.vb"), ORIGINAL_VB);
  writeFileSync(join(dir, "old.txt"), utf8("obsolete\n"));
  writeFileSync(join(dir, "changes.md"), CHANGES, "utf8");
  const code = await applyCommand([join(dir, "changes.md"), "--root", dir, "--yes"]);
  expect(code).toBe(0);
  return dir;
}

describe("undoCommand (§4.2)", () => {
  it("直近履歴を正しく逆適用する (replace 復元 / create 削除 / delete 復元)", async () => {
    const dir = await setupApplied();
    const code = await undoCommand(["--root", dir, "--yes"]);
    expect(code).toBe(0);

    // replace → before のバイト列そのものに戻る (Shift_JIS + CRLF + 末尾改行なし)
    expect(new Uint8Array(readFileSync(join(dir, "legacy.vb")))).toEqual(ORIGINAL_VB);
    // create → 削除される
    expect(existsSync(join(dir, "sub", "new.ts"))).toBe(false);
    // delete → before から復元される
    expect(new Uint8Array(readFileSync(join(dir, "old.txt")))).toEqual(utf8("obsolete\n"));
  });

  it("ID 指定で巻き戻せる", async () => {
    const dir = await setupApplied();
    const id = listHistoryIds(dir)[0] as string;
    expect(await undoCommand([id, "--root", dir, "--yes"])).toBe(0);
    expect(new Uint8Array(readFileSync(join(dir, "legacy.vb")))).toEqual(ORIGINAL_VB);
  });

  it("存在しない ID はエラー", async () => {
    const dir = await setupApplied();
    expect(await undoCommand(["9999-01-01_0000", "--root", dir, "--yes"])).toBe(1);
  });

  it("履歴がなければエラー", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tazuna-undo-empty-"));
    expect(await undoCommand(["--root", dir, "--yes"])).toBe(1);
  });

  it("ID 省略で続けて実行すると 1 つずつ前の履歴へ戻り、巻き戻し済みの履歴は戻さない", async () => {
    const dir = await setupApplied();
    writeFileSync(join(dir, "changes2.md"), doc(
      "## CHANGES",
      "",
      "2 回目の変更。",
      "",
      "### FILE: legacy.vb (replace)",
      "<<<<<<< SEARCH",
      "Dim count As Integer = 100",
      "=======",
      "Dim count As Integer = 200",
      ">>>>>>> REPLACE",
    ), "utf8");
    expect(await applyCommand([join(dir, "changes2.md"), "--root", dir, "--yes"])).toBe(0);
    const [first, second] = listHistoryIds(dir) as [string, string];

    // 1 回目: 2 回目の適用を戻す
    expect(await undoCommand(["--root", dir, "--yes"])).toBe(0);
    expect(readFileSync(join(dir, "legacy.vb"), "latin1")).toContain("Dim count As Integer = 100");
    // 戻した後の手修正は、巻き戻し済みの履歴をもう一度戻して上書きしない
    writeFileSync(join(dir, "legacy.vb"), sjis("' コメント\r\nDim count As Integer = 150\r\nEnd Module"));
    expect(await undoCommand([second, "--root", dir, "--yes"])).toBe(1);
    expect(readFileSync(join(dir, "legacy.vb"), "latin1")).toContain("Dim count As Integer = 150");
    // 2 回目: 1 回目の適用を戻す (手修正は警告のうえ --yes で戻る)
    expect(await undoCommand(["--root", dir, "--yes"])).toBe(0);
    expect(new Uint8Array(readFileSync(join(dir, "legacy.vb")))).toEqual(ORIGINAL_VB);
    expect(existsSync(join(dir, "sub", "new.ts"))).toBe(false);
    // 3 回目: 戻せる履歴がない
    expect(await undoCommand(["--root", dir, "--yes"])).toBe(1);
    expect(await undoCommand([first, "--root", dir, "--yes"])).toBe(1);
  });

  it("手修正があっても --yes なら巻き戻す (undo 後は before の内容)", async () => {
    const dir = await setupApplied();
    writeFileSync(join(dir, "legacy.vb"), sjis("手修正した内容\r\n"));
    expect(await undoCommand(["--root", dir, "--yes"])).toBe(0);
    expect(new Uint8Array(readFileSync(join(dir, "legacy.vb")))).toEqual(ORIGINAL_VB);
  });
});
