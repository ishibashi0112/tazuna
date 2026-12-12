/**
 * watch の p で、対象の設計書が決まらないときに番号で選ぶ (0.42.0)。
 * tazuna pack は draft の設計書が 2 件以上あると「--design <名前> で対象を指定してください」で止まる。
 * watch の画面ではその候補を番号付きで出し、次に打った番号 Enter で選んだ設計書のパックを作る。
 * 0.43.0 で開発の流れ (前提の承認・n のキー) を無くしたので、候補は draft の設計書だけ。
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchCommand, type WatchOptions } from "../src/commands/watch.ts";
import { findPackChoices, type PackChoices } from "../src/commands/watch-pack.ts";
import { interpretWatchInput, pickWatchChoice, type WatchChoice } from "../src/core/watch-keys.ts";
import { DEFAULT_DOCS_CONFIG } from "../src/pack/assets/docTemplates.ts";
import { decideMode, describeDocs, type DocEntry, type DocsResolution } from "../src/pack/docs.ts";

const lines = (...xs: string[]): string => xs.join("\n");

function docsWith(entries: Array<Partial<DocEntry> & { relativePath: string }>): DocsResolution {
  return {
    config: { ...DEFAULT_DOCS_CONFIG },
    design: entries.map((e) => ({ kind: "design", absolutePath: `/x/${e.relativePath}`, content: "", ...e })),
    spec: [{ kind: "spec", relativePath: "docs/spec/a.md", absolutePath: "/x/docs/spec/a.md", content: "" }],
    templates: {
      design: { content: "", source: "builtin" },
      spec: { content: "", source: "builtin" },
      handoff: { content: "", source: "builtin" },
      rules: { content: "", source: "builtin" },
    },
    diagnostics: [],
  };
}

/** docs/ 連携のあるプロジェクト (設計書はファイル名 → 中身) */
function project(designs: Record<string, string>, downloads?: string): string {
  const root = mkdtempSync(join(tmpdir(), "tazuna-watch-choose-"));
  writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true }));
  mkdirSync(join(root, "docs", "design"), { recursive: true });
  for (const [name, content] of Object.entries(designs)) writeFileSync(join(root, "docs", "design", name), content);
  mkdirSync(join(root, ".tazuna"));
  writeFileSync(
    join(root, ".tazuna", "config.json"),
    JSON.stringify({ clipReportOnFailure: false, ...(downloads === undefined ? {} : { downloadsDir: downloads }) }),
  );
  return root;
}

describe("pickWatchChoice (候補の後に打った 1 行)", () => {
  const choices: WatchChoice[] = [
    { name: "参照登録", note: "draft" },
    { name: "累積数", note: "draft 必須 3 / 後回し 1" },
  ];
  const typed = (text: string) => interpretWatchInput([text]);

  it("番号 (全角も) か名前 (.md は省略可) で選ぶ", () => {
    expect(pickWatchChoice(choices, typed("1"))).toBe(0);
    expect(pickWatchChoice(choices, typed("２"))).toBe(1);
    expect(pickWatchChoice(choices, typed(" 2 "))).toBe(1);
    expect(pickWatchChoice(choices, typed("累積数"))).toBe(1);
    expect(pickWatchChoice(choices, typed("docs/design/参照登録.md"))).toBe(0);
  });

  it("範囲の外の番号・ほかの文字・コマンドの文字・Enter だけ・貼り付け・Ctrl+C は選ばない", () => {
    expect(pickWatchChoice(choices, typed("0"))).toBeNull();
    expect(pickWatchChoice(choices, typed("3"))).toBeNull();
    expect(pickWatchChoice(choices, typed("x"))).toBeNull();
    expect(pickWatchChoice(choices, typed("p"))).toBeNull();
    expect(pickWatchChoice(choices, typed(""))).toBeNull();
    expect(pickWatchChoice(choices, interpretWatchInput(["1", "2"]))).toBeNull();
    expect(pickWatchChoice(choices, null)).toBeNull();
  });
});

describe("decideMode の候補 (対象の設計書が決まらないとき)", () => {
  const draft = { status: "draft" as const, blocking: 3, deferred: 1 };
  const ready = { status: "ready" as const, blocking: 0, deferred: 0 };
  const done = { status: "done" as const, blocking: 0, deferred: 0 };

  it("draft の設計書が複数あれば、--design を案内する文面に候補を添える (ready・done は候補にしない)", () => {
    const result = decideMode(
      docsWith([
        { relativePath: "docs/design/参照登録.md", status: { ...draft, blocking: 0, deferred: 0 } },
        { relativePath: "docs/design/累積数.md", status: draft },
        { relativePath: "docs/design/済み.md", status: ready },
        { relativePath: "docs/design/閉じた.md", status: done },
      ]),
      {},
    );
    expect(result.kind).toBe("error");
    if (result.kind !== "error") return;
    expect(result.message).toBe(
      "draft の設計書が複数あります。--design <名前> で対象を指定してください: docs/design/参照登録.md, docs/design/累積数.md",
    );
    expect(result.choices?.what).toBe("draft の設計書");
    expect(result.choices?.designs.map((d) => d.relativePath)).toEqual(["docs/design/参照登録.md", "docs/design/累積数.md"]);
  });

  it("候補が 1 つに決まるとき・ID のある ready の設計書だけのときは決まる (承認は要らない)", () => {
    expect(decideMode(docsWith([{ relativePath: "docs/design/a.md", status: draft }]), {}).kind).toBe("decided");
    expect(
      decideMode(
        docsWith([
          { relativePath: "docs/design/a.md", status: ready },
          { relativePath: "docs/design/b.md", status: ready },
        ]),
        {},
      ),
    ).toMatchObject({ kind: "decided", decision: { mode: "full" } });
  });

  it("文書の行 (describeDocs) の表記", () => {
    expect(
      describeDocs(
        docsWith([
          { relativePath: "docs/design/参照登録.md" },
          { relativePath: "docs/design/累積数.md", status: draft },
          { relativePath: "docs/design/閉じた.md", status: done },
        ]),
      ),
    ).toBe("設計書 3 件(参照登録.md [状態行なし], 累積数.md [draft 必須 3 / 後回し 1], 閉じた.md [done]) / 仕様書 1 件 / 引継ぎ書なし");
  });
});

describe("findPackChoices (p の前の確かめ)", () => {
  it("tazuna pack が止まる設計書の組み合わせなら、名前と状態の候補を返す", async () => {
    const root = project({
      "参照登録.md": lines("<!-- slnmix design: status=draft blocking=0 deferred=0 -->", "# 参照登録"),
      "累積数.md": lines("<!-- slnmix design: status=draft blocking=3 deferred=1 -->", "# 累積数"),
      "済み.md": lines("<!-- slnmix design: status=ready blocking=0 deferred=0 -->", "# 済み"),
    });
    expect(await findPackChoices(root)).toEqual({
      what: "draft の設計書",
      choices: [
        { name: "参照登録", note: "draft" },
        { name: "累積数", note: "draft 必須 3 / 後回し 1" },
      ],
    });
  });

  it("1 つに決まる・docs/ 連携が無いなら null (そのままパックを作る)", async () => {
    expect(await findPackChoices(project({ "累積数.md": "<!-- slnmix design: status=draft blocking=3 deferred=1 -->" }))).toBeNull();
    const plain = mkdtempSync(join(tmpdir(), "tazuna-watch-choose-plain-"));
    writeFileSync(join(plain, "tazuna.config.json"), JSON.stringify({ kind: "generic" }));
    expect(await findPackChoices(plain)).toBeNull();
  });
});

describe("watch の画面で設計書を番号で選ぶ", () => {
  let output: string[];
  beforeEach(() => {
    output = [];
    const capture = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const text = (): string => output.join("");
  async function waitFor(cond: () => boolean, label: string): Promise<void> {
    const until = Date.now() + 5000;
    while (!cond()) {
      if (Date.now() > until) throw new Error(`timeout: ${label}\n${text()}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async function start(
    root: string,
    seams: Partial<WatchOptions>,
  ): Promise<{ input: PassThrough; stop: () => Promise<number> }> {
    const ac = new AbortController();
    const input = new PassThrough();
    const running = watchCommand(["--root", root], {
      signal: ac.signal,
      intervalMs: 10,
      tidyDelayMs: 0,
      lockDir: mkdtempSync(join(tmpdir(), "tazuna-watch-choose-lock-")),
      input,
      buildAvailable: false,
      verifyAvailable: false,
      writeClipboard: () => ({ ok: true }),
      ...seams,
    });
    await waitFor(() => text().includes("画面で 1 文字打って Enter"), "start");
    return {
      input,
      stop: async () => {
        ac.abort();
        return running;
      },
    };
  }

  const twoDrafts: PackChoices = {
    what: "draft の設計書",
    choices: [
      { name: "参照登録", note: "draft" },
      { name: "累積数", note: "draft 必須 3 / 後回し 1" },
    ],
  };

  it("p: 候補を番号付きで出し、打った番号の設計書を --design で渡してパックを作る", async () => {
    const root = project({}, mkdtempSync(join(tmpdir(), "tazuna-watch-choose-dl-")));
    const calls: string[][] = [];
    const w = await start(root, {
      packChoices: () => twoDrafts,
      pack: (argv) => (calls.push(argv), 0),
    });
    expect(text()).toContain("設計書が決まらなければ番号で選ぶ");
    w.input.write("p\n");
    await waitFor(() => text().includes("→ 番号を打って Enter で選びます"), "choices");
    expect(text()).toContain("draft の設計書が 2 件あります。パックを作る設計書を選んでください:");
    expect(text()).toContain("   1  参照登録  [draft]");
    expect(text()).toContain("   2  累積数  [draft 必須 3 / 後回し 1]");
    expect(calls).toEqual([]);
    // IME がオンのままの全角の数字も
    w.input.write("２\n");
    await waitFor(() => text().includes("✓ パックを作りました"), "packed");
    expect(calls).toEqual([[root, "--root", root, "--design", "累積数"]]);
    expect(text()).toContain(`パックを作ります (tazuna pack "${root}" --root "${root}" --design 累積数)`);
    expect(await w.stop()).toBe(0);
  });

  it("p: 番号以外を打てばパックを作らずに待ちに戻り、次の入力はコマンドとして受け付ける", async () => {
    const root = project({}, mkdtempSync(join(tmpdir(), "tazuna-watch-choose-dl-")));
    const calls: string[][] = [];
    const w = await start(root, {
      packChoices: () => twoDrafts,
      pack: (argv) => (calls.push(argv), 0),
    });
    w.input.write("p\n");
    await waitFor(() => text().includes("→ 番号を打って Enter で選びます"), "choices");
    w.input.write("3\n");
    await waitFor(() => text().includes("– パックを作りませんでした (設計書を選ばなかったため。tazuna pack --design <名前> でも指定できます)"), "cancelled");
    expect(calls).toEqual([]);
    w.input.write("h\n");
    await waitFor(() => text().includes("  Ctrl+C  終了"), "help");
    expect(await w.stop()).toBe(0);
  });

  it("p: 候補が無ければ (設計書が決まれば) 今までどおりそのままパックを作る", async () => {
    const root = project({}, mkdtempSync(join(tmpdir(), "tazuna-watch-choose-dl-")));
    const calls: string[][] = [];
    const w = await start(root, {
      packChoices: () => null,
      pack: (argv) => (calls.push(argv), 0),
    });
    w.input.write("p\n");
    await waitFor(() => text().includes("✓ パックを作りました"), "packed");
    expect(calls).toEqual([[root, "--root", root]]);
    expect(text()).not.toContain("番号を打って Enter");
    expect(await w.stop()).toBe(0);
  });

  it("p: 実際の設計書から候補を求める (tazuna pack と同じ決め方)", async () => {
    const root = project(
      {
        "参照登録.md": lines("<!-- slnmix design: status=draft blocking=0 deferred=0 -->", "# 参照登録"),
        "累積数.md": lines("<!-- slnmix design: status=draft blocking=3 deferred=1 -->", "# 累積数"),
      },
      mkdtempSync(join(tmpdir(), "tazuna-watch-choose-dl-")),
    );
    const calls: string[][] = [];
    const w = await start(root, { pack: (argv) => (calls.push(argv), 0) });
    w.input.write("p\n");
    await waitFor(() => text().includes("→ 番号を打って Enter で選びます"), "choices");
    expect(text()).toContain("   1  参照登録  [draft]");
    w.input.write("参照登録\n");
    await waitFor(() => text().includes("✓ パックを作りました"), "packed");
    expect(calls).toEqual([[root, "--root", root, "--design", "参照登録"]]);
    expect(await w.stop()).toBe(0);
  });

  it("n: 0.43.0 で無くなったと知らせる (承認は要らない)", async () => {
    const root = project({}, mkdtempSync(join(tmpdir(), "tazuna-watch-choose-dl-")));
    const w = await start(root, {});
    expect(text()).not.toContain("  n  ");
    w.input.write("n\n");
    await waitFor(() => text().includes("n (段の承認) は tazuna 0.43.0 で無くなりました。承認は要りません"), "removed");
    expect(await w.stop()).toBe(0);
  });
});
