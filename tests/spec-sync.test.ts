/**
 * 仕様書とコードのずれの検出 (v0.45.0): 指紋・記録 (core/spec-sync.ts) と、適用・巻き戻し・コミット・パック・docs check での動き。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import { docsCommand } from "../src/commands/docs.ts";
import { packCommand } from "../src/commands/pack.ts";
import { findSpecSyncStatus } from "../src/commands/watch-pack.ts";
import { undoCommand } from "../src/commands/undo.ts";
import { codeFingerprint, declaresDocsUnchanged, describeStaleFiles, mentionsFile, parseSpecLock, renderSpecLock, staleFiles } from "../src/core/spec-sync.ts";

const doc = (...lines: string[]): string => lines.join("\n");

describe("codeFingerprint (コメントと空白を除いた指紋)", () => {
  const vb = doc("Sub A()", "    ' 古い説明", "    x = 1 ' 行末", '    s = "it\'s"', "End Sub");

  it("コメント・空行・字下げ・改行コード・BOM の違いでは変わらない", () => {
    const tidy = doc("\uFEFFSub A()", "", "  x = 1", '  s = "it\'s"', "End Sub", "").replaceAll("\n", "\r\n");
    expect(codeFingerprint("a.vb", tidy)).toBe(codeFingerprint("a.vb", vb));
    expect(codeFingerprint("a.ts", "f(/* a */ 1); // x\n/* y\n z */\ng();")).toBe(codeFingerprint("a.ts", "f( 1);\ng();"));
    expect(codeFingerprint("a.sql", "SELECT 1 -- x\nFROM DUAL")).toBe(codeFingerprint("a.sql", "SELECT 1\nFROM DUAL"));
  });

  it("条件の式・文字列の中身が変われば変わる (文字列の中のコメントの記号は消さない)", () => {
    expect(codeFingerprint("a.vb", vb.replace("x = 1", "x = 2"))).not.toBe(codeFingerprint("a.vb", vb));
    expect(codeFingerprint("a.vb", vb.replace("it's", "it'z"))).not.toBe(codeFingerprint("a.vb", vb));
    expect(codeFingerprint("a.ts", 'f("http://a")')).not.toBe(codeFingerprint("a.ts", 'f("http://b")'));
  });

  it("字下げに意味のある Python では字下げの違いで変わる", () => {
    expect(codeFingerprint("a.py", "if a:\n  b()\nc()")).not.toBe(codeFingerprint("a.py", "if a:\n  b()\n  c()"));
  });

  it("Designer は部品の位置・大きさ・並び順では変わらず、文言・部品が変われば変わる", () => {
    const a = doc("Me.btnSave.Location = New System.Drawing.Point(1, 2)", 'Me.btnSave.Text = "保存"', "Me.btnSave.TabIndex = 3", 'Me.lblA.Text = "A"');
    const moved = doc('Me.lblA.Text = "A"', "Me.btnSave.Location = New System.Drawing.Point(9, 9)", "Me.btnSave.Size = New System.Drawing.Size(1, 1)", 'Me.btnSave.Text = "保存"');
    expect(codeFingerprint("F.Designer.vb", moved)).toBe(codeFingerprint("F.Designer.vb", a));
    expect(codeFingerprint("F.Designer.vb", a.replace("保存", "登録"))).not.toBe(codeFingerprint("F.Designer.vb", a));
  });
});

describe("記録 (.tazuna-spec.json)", () => {
  it("書いて読み戻せる。名前順・1 ファイル 1 行で、書いた順によらない", () => {
    const h = "0123456789abcdef";
    const lock = new Map([["b.md", new Map([["z.vb", h], ["a.vb", h]])], ["a.md", new Map([["x.vb", h]])]]);
    const text = renderSpecLock(lock);
    expect(text.indexOf('"a.md"')).toBeLessThan(text.indexOf('"b.md"'));
    expect(text.indexOf('"a.vb"')).toBeLessThan(text.indexOf('"z.vb"'));
    expect(renderSpecLock(parseSpecLock(text)!)).toBe(text);
  });

  it("壊れた記録・知らない形は読まない", () => {
    for (const text of ["", "<<<<<<< HEAD", "[]", '{"format":2,"specs":{}}', '{"format":1,"specs":{"a.md":{"x.vb":"zz"}}}']) expect(parseSpecLock(text)).toBeNull();
  });

  it("変わった・無くなったファイルを挙げる", () => {
    const base = new Map([["a.vb", "1"], ["b.vb", "2"], ["c.vb", "3"]]);
    const files = staleFiles(base, (p) => ({ "a.vb": "1", "b.vb": "9" })[p] ?? null);
    expect(files).toEqual([{ path: "b.vb", kind: "changed" }, { path: "c.vb", kind: "missing" }]);
    expect(describeStaleFiles(files)).toBe("b.vb、c.vb (無くなった)");
    expect(describeStaleFiles(files, 1)).toBe("b.vb ほか 1 件");
  });

  it("「docs: 変更なし」の行を読む", () => {
    expect(declaresDocsUnchanged("名前を整理\n\ndocs: 変更なし (名前の整理だけ)")).toBe(true);
    expect(declaresDocsUnchanged("- `docs: 変更なし`")).toBe(true);
    expect(declaresDocsUnchanged("docs を変更なしにはできない")).toBe(false);
  });
});

describe("適用・パック・docs check での動き", () => {
  let output: string[];
  beforeEach(() => {
    output = [];
    const write = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(write as typeof process.stdout.write);
    vi.spyOn(process.stderr, "write").mockImplementation(write as typeof process.stderr.write);
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void output.push(`${a.join(" ")}\n`));
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void output.push(`${a.join(" ")}\n`));
  });
  afterEach(() => vi.restoreAllMocks());
  const printed = (): string => {
    const text = output.join("");
    output.length = 0;
    return text;
  };

  const git = (root: string, ...args: string[]): string => {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  };

  const CODE = doc("Sub Save()", "    ' 数量を確かめる", "    If qty <= 0 Then Return", "End Sub", "");
  const SPEC = doc("# 受注入力 仕様書", "", "最終更新: 2026/12/24", "", "## 1. 概要", "", "受注を登録する", "", "## 13. 対象ファイル", "", "| ファイル | 役割 |", "|---|---|", "| src/Order.vb | 登録 |", "| src/Common.vb | 共通 |", "");
  const SPEC_PATH = "docs/spec/受注入力.md";
  const LOCK = "docs/spec/.tazuna-spec.json";

  function setup(options: { spec?: boolean } = {}): { root: string; drop: string } {
    const root = mkdtempSync(join(tmpdir(), "tazuna-specsync-"));
    const drop = mkdtempSync(join(tmpdir(), "tazuna-specsync-drop-"));
    for (const args of [["init", "-q", "."], ["config", "user.name", "tester"], ["config", "user.email", "t@example.com"], ["config", "commit.gpgsign", "false"]]) git(root, ...args);
    for (const d of [".tazuna", "src", "docs/spec", "docs/design"]) mkdirSync(join(root, d), { recursive: true });
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(
      join(root, "tazuna.config.json"),
      JSON.stringify({ kind: "generic", docs: { design: "docs/design", spec: "docs/spec", handoff: "docs/HANDOFF.md" } }),
    );
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nrepomix-output*\n");
    writeFileSync(join(root, "src/Order.vb"), CODE);
    writeFileSync(join(root, "src/Common.vb"), "Function Tax()\nEnd Function\n");
    if (options.spec === true) writeFileSync(join(root, SPEC_PATH), SPEC);
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return { root, drop };
  }

  let n = 0;
  async function apply(root: string, drop: string, summary: string, ...sections: string[]): Promise<number> {
    const p = join(drop, `c${++n}.md`);
    writeFileSync(p, doc("## CHANGES", "", summary, "", ...sections, ""), "utf8");
    return applyCommand([p, "--root", root, "--yes"]);
  }
  const create = (path: string, text: string): string => doc(`### FILE: ${path} (create)`, "<<<<<<< CONTENT", text.replace(/\n$/, ""), ">>>>>>> END", "");
  const replace = (path: string, from: string, to: string): string => doc(`### FILE: ${path} (replace)`, "<<<<<<< SEARCH", from, "=======", to, ">>>>>>> REPLACE", "");
  const stale = async (root: string): Promise<string[] | undefined> => (await findSpecSyncStatus(root))?.stale;
  const pack = (root: string, ...args: string[]): number => packCommand([root, "--no-clip", ...args]);
  const promptOf = (root: string): string => readFileSync(join(root, "repomix-output.prompt.md"), "utf8");

  it("仕様書を書いた回に記録し、コメントだけの変更は知らせず、式が変わると知らせる。書き直すと消える", async () => {
    const { root, drop } = setup();
    expect(await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC))).toBe(0);
    expect(printed()).toContain("仕様書とコードの対応を記録");
    expect([...parseSpecLock(readFileSync(join(root, LOCK), "utf8"))!.get("受注入力.md")!.keys()]).toEqual(["src/Common.vb", "src/Order.vb"]);
    expect(await stale(root)).toEqual([]);

    writeFileSync(join(root, "src/Order.vb"), CODE.replace("' 数量を確かめる", "' R-1"));
    expect(await stale(root)).toEqual([]);

    expect(await apply(root, drop, "0 も通す", replace("src/Order.vb", "    If qty <= 0 Then Return", "    If qty < 0 Then Return"))).toBe(0);
    expect(await stale(root)).toEqual(["受注入力"]);
    printed();
    expect(await docsCommand(["check", "--root", root])).toBe(0);
    expect(printed()).toContain("この仕様書の後にコードが変わっています: src/Order.vb");

    expect(await apply(root, drop, "仕様書を直す", replace(SPEC_PATH, "受注を登録する", "受注を登録する (数量 0 も)"))).toBe(0);
    expect(await stale(root)).toEqual([]);
  });

  it("記録は仕様書と一緒に巻き戻り、コミットに入る", async () => {
    const { root, drop } = setup();
    await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
    expect(await undoCommand(["--root", root, "--yes"])).toBe(0);
    expect(existsSync(join(root, LOCK))).toBe(false);
    expect(existsSync(join(root, SPEC_PATH))).toBe(false);

    await apply(root, drop, "仕様書 2", create(SPEC_PATH, SPEC));
    const before = readFileSync(join(root, LOCK), "utf8");
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "-c", "core.quotepath=false", "show", "--name-only", "--format=").trim().split("\n").sort()).toEqual([LOCK, SPEC_PATH].sort());
    expect(git(root, "status", "--porcelain")).toBe("");

    await apply(root, drop, "コード", replace("src/Order.vb", "    If qty <= 0 Then Return", "    If qty < 0 Then Return"));
    await apply(root, drop, "仕様書を直す", replace(SPEC_PATH, "受注を登録する", "受注を登録する。"));
    expect(readFileSync(join(root, LOCK), "utf8")).not.toBe(before);
    expect(await undoCommand(["--root", root, "--yes"])).toBe(0);
    expect(readFileSync(join(root, LOCK), "utf8")).toBe(before);
    expect(await stale(root)).toEqual(["受注入力"]);
  });

  it("「docs: 変更なし」の変更は、前からそろっていたファイルだけを進める", async () => {
    const { root, drop } = setup();
    await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
    await apply(root, drop, "名前の整理\n\ndocs: 変更なし (名前の整理だけ)", replace("src/Common.vb", "Function Tax()", "Function CalcTax()"));
    expect(await stale(root)).toEqual([]);
    // 手で直して仕様書とずれたファイルは、その後の「変更なし」でもずれたまま
    writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
    await apply(root, drop, "整理\n\ndocs: 変更なし (整理)", replace("src/Order.vb", "Sub Save()", "Sub SaveOrder()"));
    expect(await stale(root)).toEqual(["受注入力"]);
  });

  it("記録の無い仕様書 (0.44.0 まで) は、仕様書を最後に変えたコミットのコードと比べる", async () => {
    const { root } = setup({ spec: true });
    expect(await stale(root)).toEqual([]);
    writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
    expect(await stale(root)).toEqual(["受注入力"]);
    git(root, "commit", "-qam", "手で直す");
    expect(await stale(root)).toEqual(["受注入力"]);
    // 仕様書に未コミットの変更があれば、いつのコードから書いたか分からないので言わない
    writeFileSync(join(root, SPEC_PATH), `${SPEC}追記\n`);
    expect(await stale(root)).toEqual([]);
  });

  it("パックを作った後に手で直したファイルは AI が見ていないので、仕様書を書いてもずれとして残す", async () => {
    const { root, drop } = setup();
    expect(pack(root)).toBe(0);
    writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
    await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
    expect(await stale(root)).toEqual(["受注入力"]);
    expect(pack(root)).toBe(0);
    await apply(root, drop, "仕様書を直す", replace(SPEC_PATH, "受注を登録する", "受注を登録する。"));
    expect(await stale(root)).toEqual(["受注入力"]);
    await apply(root, drop, "仕様書を直す\n照らしたファイル: Order.vb", replace(SPEC_PATH, "受注を登録する。", "受注を登録する画面"));
    expect(await stale(root)).toEqual([]);
  });

  it("パックの前からずれていたファイルは、照らしたと書かれたものだけをそろったとみなす", async () => {
    const { root, drop } = setup();
    await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
    writeFileSync(join(root, "src/Common.vb"), "Function Tax()\n  Return 1\nEnd Function\n");
    expect(pack(root)).toBe(0);
    await apply(root, drop, "境目を変える", replace("src/Order.vb", "    If qty <= 0 Then Return", "    If qty < 0 Then Return"));
    printed();
    // このチャットで変えた Order.vb は書かれていなくてもそろい、前からずれていた Common.vb は残る (影響ファイルの一覧は数えない)
    await apply(root, drop, "仕様書を直す\n\n影響ファイル:\n- src/Common.vb", replace(SPEC_PATH, "受注を登録する", "受注を登録する。"));
    expect(printed()).toContain("仕様書のずれとして残しました: src/Common.vb");
    expect(await stale(root)).toEqual(["受注入力"]);
    await apply(root, drop, "仕様書を直す\n照らしたファイル: src/Common.vb", replace(SPEC_PATH, "受注を登録する。", "受注を登録する画面"));
    expect(printed()).not.toContain("ずれとして残しました");
    expect(await stale(root)).toEqual([]);
    // そろった後にもう一度変えた分は、同じチャットの変更として扱う
    await apply(root, drop, "税を変える", replace("src/Common.vb", "  Return 1", "  Return 2"));
    await apply(root, drop, "仕様書を直す", replace(SPEC_PATH, "受注を登録する画面", "受注を登録する"));
    expect(await stale(root)).toEqual([]);
  });

  it("ファイルの名前は、別の名前の一部では数えない", () => {
    expect(mentionsFile("照らしたファイル: Order.vb、Tax.vb", "src/Order.vb")).toBe(true);
    expect(mentionsFile("Order.vbに合わせた", "src/Order.vb")).toBe(true);
    expect(mentionsFile("MyOrder.vb と Order.vbproj", "src/Order.vb")).toBe(false);
  });

  it("壊れた記録は知らせて、git の履歴から求める", async () => {
    const { root } = setup({ spec: true });
    writeFileSync(join(root, LOCK), "<<<<<<< HEAD\n");
    writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
    await docsCommand(["check", "--root", root]);
    const text = printed();
    expect(text).toContain("対応の記録を読めません");
    expect(text).toContain("この仕様書の後にコードが変わっています");
  });

  it("docs/ 連携の無いプロジェクトでは記録を作らない", async () => {
    const { root, drop } = setup();
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic" }));
    await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
    expect(existsSync(join(root, LOCK))).toBe(false);
  });

  describe("tazuna pack", () => {
    it("ずれた仕様書を <docs> の注記と端末で知らせ、記録のファイルはパックに入れない", async () => {
      const { root, drop } = setup();
      await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC));
      expect(pack(root)).toBe(0);
      expect(promptOf(root)).not.toContain("書いた後にコードが変わっています。記述が");
      writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
      printed();
      expect(pack(root)).toBe(0);
      expect(printed()).toContain("仕様書: 書いた後にコードが変わったもの 1 件(受注入力.md: src/Order.vb)");
      expect(promptOf(root)).toContain("記述が古いことがあるので、コードの方を読んでください: docs/spec/受注入力.md(変わったファイル: src/Order.vb)");
      const xml = readFileSync(join(root, "repomix-output.xml"), "utf8");
      expect(xml).not.toContain(".tazuna-spec.json");
      expect(xml).toContain("記述が古いことがあるので");
    });

    it("--sync は変わった仕様書だけを書き直す依頼にする (コードは変えない・引継ぎ書は入れない)", async () => {
      const { root, drop } = setup();
      await apply(root, drop, "仕様書", create(SPEC_PATH, SPEC), create("docs/spec/在庫.md", SPEC.replaceAll("受注", "在庫").replace("src/Order.vb", "src/None.vb")));
      writeFileSync(join(root, "docs/HANDOFF.md"), "# 引継ぎ書\n");
      printed();
      expect(pack(root, "--sync")).toBe(0);
      expect(printed()).toContain("仕様書 2 件は、書いた後にコードが変わっていません(パックは作っていません)");
      expect(existsSync(join(root, "repomix-output.xml"))).toBe(false);

      writeFileSync(join(root, "src/Order.vb"), CODE.replace("<= 0", "< 0"));
      expect(pack(root, "--sync")).toBe(0);
      expect(printed()).toContain("タスク: 仕様書をコードに合わせる(docs/spec/受注入力.md)");
      const prompt = promptOf(root);
      expect(prompt).toContain("仕様書を今のコードに合わせる。コードは変えない");
      expect(prompt).toContain('<doc path="docs/spec/受注入力.md" kind="spec">');
      expect(prompt).not.toContain('<doc path="docs/spec/在庫.md"');
      expect(prompt).not.toContain('<doc path="docs/HANDOFF.md"');
      expect(prompt).not.toContain('<template kind="handoff">\n');

      expect(pack(root, "--sync", "--spec", "在庫")).toBe(0);
      expect(promptOf(root)).toContain("- docs/spec/在庫.md");
    });

    it("--sync は、コードが変わっていなくても前の版 (0.42.0 まで) の章立ての仕様書を今の章立てに書き直す依頼にする", async () => {
      const { root, drop } = setup();
      const old = SPEC.replace("## 13. 対象ファイル", "## 3. 画面と操作\n\n保存ボタン\n\n## 4. 機能一覧\n\n保存\n\n## 13. 対象ファイル");
      await apply(root, drop, "仕様書", create(SPEC_PATH, old), create("docs/spec/在庫.md", SPEC));
      git(root, "add", ".");
      git(root, "commit", "-q", "-m", "spec");
      expect(await findSpecSyncStatus(root)).toEqual({ stale: [], oldLayout: ["受注入力"] });
      printed();
      expect(pack(root)).toBe(0);
      expect(printed()).toContain("仕様書: 前の版の章立てのもの 1 件(受注入力.md)");

      expect(pack(root, "--sync")).toBe(0);
      expect(printed()).toContain("タスク: 仕様書をコードに合わせる(docs/spec/受注入力.md)");
      const prompt = promptOf(root);
      expect(prompt).toContain("  - 前の版のひな型の章立て。今回、今の章立てに書き直す");
      expect(prompt).toContain('<template kind="spec"> の章立てで全体を rewrite する');
      expect(prompt).not.toContain("この仕様書を書き直す回(動作確認が取れた回)に");
      expect(prompt).toContain('<template kind="spec">\n');

      // 今の章立ての仕様書だけなら、章立ての依頼は入らない
      expect(pack(root, "--sync", "--spec", "在庫")).toBe(0);
      expect(promptOf(root)).not.toContain("今回、今の章立てに書き直す");

      // プロジェクトのひな型が前の章立てなら、古いとはみなさない
      mkdirSync(join(root, "docs/templates"), { recursive: true });
      writeFileSync(join(root, "docs/templates/spec.md"), old);
      printed();
      expect(pack(root, "--sync")).toBe(0);
      expect(printed()).toContain("パックは作っていません");
    });

    it("--sync の打ち間違い", () => {
      const { root } = setup({ spec: true });
      expect(pack(root, "--sync", "--spec", "無い")).toBe(1);
      expect(printed()).toContain("--spec に一致する仕様書がありません: 無い(ある仕様書: 受注入力)");
      expect(pack(root, "--spec", "受注入力")).toBe(1);
      expect(pack(root, "--sync", "--mode", "design")).toBe(1);
      expect(printed()).toContain("--mode と一緒に使えません");
      expect(pack(setup().root, "--sync")).toBe(1);
      expect(printed()).toContain("仕様書がまだありません");
    });
  });
});
