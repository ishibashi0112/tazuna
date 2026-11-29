import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import {
  describeApprovalHint,
  describeFlowDesign,
  flowCommand,
  flowTrailerLines,
  lookupFlow,
  runFlowNext,
} from "../src/commands/flow.ts";
import {
  classifyCheck,
  countPremise,
  describeCounts,
  diffPremise,
  flowDesignName,
  isFlowPremise,
  parsePremise,
  premiseFingerprint,
  splitTableRow,
  storedItems,
} from "../src/core/flow.ts";
import { interpretWatchInput } from "../src/core/watch-keys.ts";
import { describeWatchGuide, describeWatchKeys, watchCommand } from "../src/commands/watch.ts";
import { DOC_TEMPLATES } from "../src/pack/assets/docTemplates.ts";
import { decideMode, renderDocsBlock, type DocEntry, type DocsResolution } from "../src/pack/docs.ts";
import { DEFAULT_DOCS_CONFIG } from "../src/pack/assets/docTemplates.ts";
import { flowStatePath } from "../src/infra/flow.ts";

const doc = (...lines: string[]): string => lines.join("\n");

/** ひな型 v5 の章立てで書いた設計書 (状態行は引数) */
function design(status: string, extra: { rules?: string[]; scenarios?: string[]; purpose?: string } = {}): string {
  return doc(
    `<!-- slnmix design: ${status} -->`,
    "# 受注入力 設計書 v0.2",
    "",
    "## 1. 目的と責務",
    "",
    "### 1-1. 目的",
    "",
    `1. ${extra.purpose ?? "受注を登録し、締めた月の受注を守る"}`,
    "",
    "### 1-2. やらないこと(責務の境界)",
    "",
    "- 出荷の指示は出荷画面に任せる",
    "",
    "### 1-4. 業務ルール",
    "",
    "<!-- 記入指示のコメント。| R-9 | ここは読まない | 自動 | -->",
    "",
    "| ID | ルール(〜のとき、〜する) | 確かめ方 |",
    "|---|---|---|",
    ...(extra.rules ?? [
      "| R-1 | 締めた月の受注は修正できない | 自動(受注入力のテスト) |",
      "| R-2 | 数量が 0 以下のときは保存しない | 自動 |",
    ]),
    "",
    "### 1-5. 操作の場面",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
    "|---|---|---|---|---|---|",
    ...(extra.scenarios ?? [
      "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 + DB(verify.md) |",
      "| S-2 | 締めた月の受注を直す | 3 月分を締めた | 3 月の受注の数量を変えて保存 | 「締め済みのため修正できません」と出て、DB は変わらない | 手動(メッセージの文言) |",
    ]),
    "",
    "```text",
    "| S-9 | コードブロックの中は読まない | | | | |",
    "```",
    "",
    "## 10. 確認事項",
    "",
    "| # | 種別 | 内容 | 確認期限 | 状態 | 回答 |",
    "|---|---|---|---|---|---|",
    "| A | 必須 | 締めの単位 | 設計確定前 | 回答済み | 月 |",
    "",
  );
}

describe("parsePremise (設計書の業務ルール・場面の表)", () => {
  it("最初の列が R-n / S-n の行だけを読み、見出しで列を名付ける。コメントとコードブロックの中は読まない", () => {
    const premise = parsePremise(design("status=ready blocking=0 deferred=0"));
    expect(premise.items.map((i) => i.id)).toEqual(["R-1", "R-2", "S-1", "S-2"]);
    expect(premise.items[0]).toMatchObject({ kind: "rule", check: "自動(受注入力のテスト)", retired: false, line: 20 });
    expect(premise.items[3]?.fields.map((f) => f.name)).toEqual(["場面", "前提", "操作", "期待する結果", "確かめ方"]);
    expect(premise.purpose).toEqual(["1. 受注を登録し、締めた月の受注を守る"]);
    expect(premise.outOfScope).toEqual(["- 出荷の指示は出荷画面に任せる"]);
    // 自動で確かめるルールに例が無いことは warning (厳しさが標準のときは承認しない)
    expect(premise.problems).toEqual([expect.objectContaining({ severity: "warning", code: "missing-example" })]);
    expect(premise.problems[0]?.message).toContain("例の無い業務ルールがあります: R-1, R-2");
    expect(premise.examples).toEqual([]);
    expect(isFlowPremise(premise)).toBe(true);
  });

  it("ID の無い設計書は枠組みの外。全角の ID・強調は半角にそろえ、\\| は区切りにしない", () => {
    expect(isFlowPremise(parsePremise(doc("# 設計書", "", "| # | 内容 |", "|---|---|", "| 1 | なにか |")))).toBe(false);
    const premise = parsePremise(doc("| ID | ルール |", "|---|---|", "| **Ｒ－０１** | a \\| b のとき止める |"));
    expect(premise.items[0]).toMatchObject({ id: "R-1", check: null });
    expect(premise.items[0]?.fields[0]?.value).toBe("a | b のとき止める");
    expect(splitTableRow("| a | b \\| c |")).toEqual(["a", "b | c"]);
  });

  it("同じ ID・ひな型の記入例・空の行は承認できない (error)。確かめ方の空は warning", () => {
    const premise = parsePremise(
      design("status=ready blocking=0 deferred=0", {
        rules: ["| R-1 | 締めた月は直せない | 自動 |", "| R-1 | 二つ目 | 自動 |", "| R-2 | | |", "| R-3 | 確かめ方の無いルール | |"],
      }),
    );
    expect(premise.problems.map((p) => p.severity)).toEqual(["error", "error", "warning", "warning"]);
    expect(premise.problems[3]?.message).toContain("例の無い業務ルールがあります: R-1 (");
    expect(premise.problems[0]?.message).toContain("R-1 が 2 か所にあります");
    // 内蔵のひな型そのままは記入例が残っている
    const template = parsePremise(DOC_TEMPLATES.design);
    expect(template.items.map((i) => i.id)).toEqual(["R-1", "S-1"]);
    expect(template.problems.filter((p) => p.severity === "error").length).toBeGreaterThan(0);
  });

  it("指紋は書式 (空白・空行・コメント・状態行・確認事項) によらず、中身が変われば変わる", () => {
    const base = premiseFingerprint(parsePremise(design("status=ready blocking=0 deferred=0")));
    const reformatted = design("status=draft blocking=1 deferred=0")
      .replace("| R-2 | 数量が 0 以下のときは保存しない | 自動 |", "|  R-2  |  数量が 0 以下のときは保存しない   |自動|")
      .replace("| A | 必須 | 締めの単位 | 設計確定前 | 回答済み | 月 |", "| A | 必須 | 締めの単位 | 設計確定前 | 未 | |")
      .replace("## 10. 確認事項", "<!-- 追記したコメント -->\n\n## 10. 確認事項");
    expect(premiseFingerprint(parsePremise(reformatted))).toBe(base);
    const changed = design("status=ready blocking=0 deferred=0").replace("数量 3 で保存", "数量 5 で保存");
    expect(premiseFingerprint(parsePremise(changed))).not.toBe(base);
    expect(premiseFingerprint(parsePremise(design("status=ready blocking=0 deferred=0", { purpose: "別の目的" })))).not.toBe(base);
  });

  it("確かめ方の種類と件数、前回の承認からの変更", () => {
    expect(classifyCheck("自動 + DB(verify.md)")).toEqual(["auto", "db"]);
    expect(classifyCheck("手動(画面の文言)")).toEqual(["manual"]);
    expect(classifyCheck("あとで")).toEqual([]);
    const premise = parsePremise(
      design("status=ready blocking=0 deferred=0", {
        rules: ["| R-1 | 締めた月は直せない | 自動 |", "| R-2 | 廃止: 前の締めの規則 | 自動 |", "| R-3 | 未定のルール | あとで |"],
      }),
    );
    expect(describeCounts(countPremise(premise))).toBe("業務ルール 2 / 場面 2 (廃止 1)。確かめ方: 自動 2・DB 1・手動 1・未定 1");
    const before = { items: storedItems(premise), purpose: premise.purpose, outOfScope: premise.outOfScope };
    const after = parsePremise(
      design("status=ready blocking=0 deferred=0", {
        rules: ["| R-1 | 締めた月は直せない | 自動 + DB |", "| R-2 | 廃止: 前の締めの規則 | 自動 |", "| R-4 | 新しいルール | 自動 |"],
      }),
    );
    expect(diffPremise(before, after)).toEqual({ added: ["R-4"], changed: ["R-1"], removed: ["R-3"], scope: false });
    expect(flowDesignName("docs/design/受注 入力.md")).toBe("受注_入力");
  });
});

function docsWith(entries: Array<Partial<DocEntry> & { relativePath: string; content: string }>): DocsResolution {
  return {
    config: { ...DEFAULT_DOCS_CONFIG },
    design: entries.map((e) => ({ kind: "design", absolutePath: `/x/${e.relativePath}`, ...e })),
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

describe("decideMode (前提を承認するまで実装に進まない)", () => {
  const ready = { status: "ready" as const, blocking: 0, deferred: 0 };
  it("ID のある設計書は ready でも、未承認・承認の後の変更なら design モード。承認済みなら full", () => {
    const unapproved = decideMode(docsWith([{ relativePath: "docs/design/a.md", content: "", status: ready, premise: "unapproved" }]), {});
    expect(unapproved).toMatchObject({ kind: "decided", decision: { mode: "design", reason: "自動: docs/design/a.md の前提が未承認" } });
    if (unapproved.kind === "decided") expect(unapproved.decision.defaultTask).toContain("tazuna flow next");
    const changed = decideMode(
      docsWith([{ relativePath: "docs/design/a.md", content: "", status: ready, premise: "changed", premiseChange: "変更 R-2" }]),
      {},
    );
    expect(changed.kind === "decided" && changed.decision.defaultTask).toContain("承認の後に変わりました(変更 R-2)");
    expect(decideMode(docsWith([{ relativePath: "docs/design/a.md", content: "", status: ready, premise: "approved" }]), {})).toMatchObject({
      kind: "decided",
      decision: { mode: "full" },
    });
    // ID の無い設計書は今までどおり
    expect(decideMode(docsWith([{ relativePath: "docs/design/a.md", content: "", status: ready }]), {})).toMatchObject({
      kind: "decided",
      decision: { mode: "full" },
    });
    // --mode full の指定は今までどおり通す (コミットには未承認と残る)
    expect(
      decideMode(docsWith([{ relativePath: "docs/design/a.md", content: "", status: ready, premise: "unapproved" }]), { explicitMode: "full" }),
    ).toMatchObject({ kind: "decided", decision: { mode: "full" } });
  });

  it("draft と未承認が 1 つずつなら、どちらか指定してもらう", () => {
    const result = decideMode(
      docsWith([
        { relativePath: "docs/design/a.md", content: "", status: { status: "draft", blocking: 1, deferred: 0 } },
        { relativePath: "docs/design/b.md", content: "", status: ready, premise: "unapproved" },
      ]),
      {},
    );
    expect(result).toMatchObject({ kind: "error" });
    expect(result.kind === "error" && result.message).toContain("draft か前提が未承認の設計書が複数あります");
  });

  it("<doc> に premise 属性を付け、説明の行は ID のある設計書があるときだけ", () => {
    const withFlow = renderDocsBlock([
      { kind: "design", relativePath: "docs/design/a.md", absolutePath: "/x", content: "x", status: ready, premise: "approved" },
    ]);
    expect(withFlow).toContain('<doc path="docs/design/a.md" kind="design" status="ready" blocking="0" deferred="0" premise="approved">');
    expect(withFlow).toContain("設計書の premise は");
    const plain = renderDocsBlock([{ kind: "design", relativePath: "docs/design/a.md", absolutePath: "/x", content: "x", status: ready }]);
    expect(plain).not.toContain("premise");
  });
});

describe("watch の n (前提の承認)", () => {
  it("n Enter は flow。一覧と案内の行は docs/ 連携があるときだけ n を出す", () => {
    expect(interpretWatchInput(["n"])).toEqual({ kind: "command", command: "flow" });
    expect(interpretWatchInput(["Ｎ"])).toEqual({ kind: "command", command: "flow" });
    expect(describeWatchKeys({ build: false, flow: true }).join("\n")).toContain("n  承認して次の段に進める (tazuna flow next と同じ。前提・テストの一覧、テストの結果、仕様書への記録を見て y Enter)");
    expect(describeWatchKeys({ build: false }).join("\n")).not.toContain("前提");
    expect(describeWatchGuide({ keys: true, build: false, flow: true })).toContain("n 承認して次の段へ / ");
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("tazuna flow (承認の記録・状態・コミットの行)", () => {
  let output: string[] = [];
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

  function project(content: string, options: { docs?: boolean } = {}): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify(options.docs === false ? { kind: "generic" } : { kind: "generic", docs: true }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), content);
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    return root;
  }
  const yes = { confirm: async () => true, now: new Date("2026-11-28T05:30:00Z") };

  it("未承認の前提を見せて承認し、指紋で記録する。中身が変われば承認は外れ、変わった所を見せる", async () => {
    const root = project(design("status=ready blocking=0 deferred=0"));
    const before = lookupFlow(root);
    expect(before.kind === "found" && before.designs.map((d) => d.state)).toEqual(["unapproved"]);
    expect(describeApprovalHint(root)).toContain("受注入力.md");
    expect(flowTrailerLines(root)).toEqual(["Tazuna-Flow: 受注入力 stage=premise premise=unapproved tests=unapproved"]);

    const asked: string[] = [];
    const result = await runFlowNext(root, undefined, { ...yes, confirm: async (q) => (asked.push(q), true) });
    expect(result.kind).toBe("approved");
    expect(asked).toEqual(["受注入力.md の前提を承認して、テストの段に進めますか?"]);
    const shown = output.join("");
    expect(shown).toContain("R-1  締めた月の受注は修正できない  [確かめ方: 自動(受注入力のテスト)]");
    expect(shown).toContain("S-2  締めた月の受注を直す  [確かめ方: 手動(メッセージの文言)]\n       前提: 3 月分を締めた\n       操作: 3 月の受注の数量を変えて保存\n");
    expect(shown).toContain("目的:");
    const record = JSON.parse(readFileSync(flowStatePath(root), "utf8")) as { designs: Record<string, { premise: { by: string; fingerprint: string } }> };
    const approval = record.designs["docs/design/受注入力.md"]?.premise;
    expect(approval?.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const approved = lookupFlow(root);
    expect(approved.kind === "found" && approved.designs[0]?.state).toBe("approved");
    expect(approved.kind === "found" && approved.designs[0]?.stage).toBe("tests");
    expect(flowTrailerLines(root)).toEqual([`Tazuna-Flow: 受注入力 stage=tests premise=${approval?.fingerprint.slice(0, 12)} tests=unapproved`]);
    // テストがまだ無い (自動・DB の ID を確かめるテストがそろっていない) ので、承認を促さない
    expect(describeApprovalHint(root)).toBeNull();

    // 実装の途中で前提を変えた (changes.md で設計書の表を直した)
    writeFileSync(
      join(root, "docs", "design", "受注入力.md"),
      design("status=ready blocking=0 deferred=0", {
        rules: ["| R-1 | 締めた月の受注は修正できない | 自動(受注入力のテスト) |", "| R-2 | 数量が 0 以下か 1000 を超えるときは保存しない | 自動 |"],
      }),
    );
    const changed = lookupFlow(root);
    expect(changed.kind === "found" && changed.designs[0]?.state).toBe("changed");
    expect(changed.kind === "found" && describeFlowDesign(changed.designs[0]!).join("\n")).toContain("前提 承認の後に変更 (変更 R-2)");
    expect(flowTrailerLines(root)).toEqual(["Tazuna-Flow: 受注入力 stage=premise premise=changed tests=unapproved"]);
    output = [];
    expect((await runFlowNext(root, "受注入力", yes)).kind).toBe("approved");
    expect(output.join("")).toContain("前回の承認 (");
    expect(output.join("")).toContain("~ R-2");
    const again = JSON.parse(readFileSync(flowStatePath(root), "utf8")) as { designs: Record<string, { history: unknown[] }> };
    expect(again.designs["docs/design/受注入力.md"]?.history).toHaveLength(1);
  });

  it("断れば記録しない。ひな型のまま・同じ ID は承認を聞かない。ID の無い設計書・docs/ 連携なし", async () => {
    const root = project(design("status=ready blocking=0 deferred=0"));
    expect((await runFlowNext(root, undefined, { confirm: async () => false })).kind).toBe("declined");
    expect(lookupFlow(root).kind === "found" && (lookupFlow(root) as { designs: Array<{ state: string }> }).designs[0]?.state).toBe("unapproved");

    const template = project(DOC_TEMPLATES.design);
    let asked = false;
    const refused = await runFlowNext(template, undefined, { confirm: async () => ((asked = true), true) });
    expect(refused.kind).toBe("error");
    expect(asked).toBe(false);
    expect(output.join("")).toContain("ひな型の記入例");

    const plain = project(doc("<!-- slnmix design: status=ready blocking=0 deferred=0 -->", "# 旧い設計書", "", "本文"));
    expect((await runFlowNext(plain, undefined, yes)).kind).toBe("nothing");
    expect(flowTrailerLines(plain)).toEqual([]);
    expect((await runFlowNext(plain, "受注入力.md", yes)).kind).toBe("error");

    const noDocs = project(design("status=ready blocking=0 deferred=0"), { docs: false });
    expect(lookupFlow(noDocs).kind).toBe("no-docs");
    expect(flowTrailerLines(noDocs)).toEqual([]);
    expect(await flowCommand(["status", "--root", noDocs])).toBe(1);
  });

  it("壊れた・形の違う記録は承認なしとして扱う (__proto__ のキーでも)", async () => {
    const root = project(design("status=ready blocking=0 deferred=0"));
    writeFileSync(flowStatePath(root), "{ not json");
    const broken = lookupFlow(root);
    expect(broken.kind === "found" && broken.warnings.join("")).toContain("flow.json の形が違う");
    writeFileSync(
      flowStatePath(root),
      JSON.stringify({ format: 1, designs: { "docs/design/受注入力.md": { premise: { fingerprint: "x" } }, __proto__: { premise: null, history: [] } } }),
    );
    const odd = lookupFlow(root);
    expect(odd.kind === "found" && odd.designs[0]?.state).toBe("unapproved");
    expect(({} as Record<string, unknown>)["premise"]).toBeUndefined();
  });

  it("flow status は設計書ごとの段・件数と次にすること", async () => {
    const root = project(design("status=draft blocking=1 deferred=0"));
    writeFileSync(join(root, "docs", "design", "旧画面.md"), doc("<!-- slnmix design: status=ready blocking=0 deferred=0 -->", "# 旧画面"));
    expect(await flowCommand(["--root", root])).toBe(0);
    const text = output.join("");
    expect(text).toContain("受注入力.md  前提 未承認 (必須の確認事項 1 件が未回答) → 前提の段");
    expect(text).toContain("業務ルール 2 / 場面 2。確かめ方: 自動 3・DB 1・手動 1");
    expect(text).toContain("旧画面.md  業務ルール・場面の ID なし");
    expect(text).toContain("次にすること: 受注入力.md の確認事項に答える");
  });

  it("端末から実行されていなければ承認しない", async () => {
    const root = project(design("status=ready blocking=0 deferred=0"));
    expect(await flowCommand(["next", "--root", root])).toBe(1);
    expect(output.join("")).toContain("承認・取り消しは端末から行ってください");
    expect(lookupFlow(root).kind === "found" && (lookupFlow(root) as { designs: Array<{ state: string }> }).designs[0]?.state).toBe("unapproved");
  });

  it("watch: 前提をそろえる changes.md を当てると知らせ、n Enter → y Enter で承認する", async () => {
    const root = project(design("status=draft blocking=1 deferred=0"));
    const downloads = mkdtempSync(join(tmpdir(), "tazuna-flow-dl-"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ downloadsDir: downloads, clipReportOnFailure: false }));
    const text = (): string => output.join("");
    const waitFor = async (cond: () => boolean, label: string): Promise<void> => {
      const until = Date.now() + 5000;
      while (!cond()) {
        if (Date.now() > until) throw new Error(`timeout: ${label}\n${text()}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    const ac = new AbortController();
    const input = new PassThrough();
    const running = watchCommand(["--root", root], {
      signal: ac.signal,
      intervalMs: 10,
      tidyDelayMs: 0,
      lockDir: mkdtempSync(join(tmpdir(), "tazuna-flow-watch-lock-")),
      input,
      buildAvailable: false,
      verifyAvailable: false,
      writeClipboard: () => ({ ok: true }),
    });
    await waitFor(() => text().includes("n  承認して次の段に進める"), "keys");
    writeFileSync(
      join(downloads, "changes.md"),
      doc(
        "## CHANGES",
        "",
        "確認事項 A の回答を反映",
        "",
        "### FILE: docs/design/受注入力.md (replace)",
        "<<<<<<< SEARCH",
        "<!-- slnmix design: status=draft blocking=1 deferred=0 -->",
        "=======",
        "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
        ">>>>>>> REPLACE",
        "",
      ),
    );
    await waitFor(() => text().includes("前提がそろった設計書があります: 受注入力.md"), "hint");
    input.write("n\n");
    await waitFor(() => text().includes("受注入力.md の前提を承認して、テストの段に進めますか? → y を打って Enter で承認します"), "question");
    input.write("y\n");
    await waitFor(() => text().includes("✓ 受注入力.md の前提を承認しました"), "approved");
    ac.abort();
    expect(await running).toBe(0);
    const after = lookupFlow(root);
    expect(after.kind === "found" && after.designs[0]?.state).toBe("approved");
  });

  describe.skipIf(!hasGit)("コミットの Tazuna-Flow:", () => {
    function git(root: string, ...args: string[]): string {
      const r = spawnSync("git", args, { cwd: root });
      expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
      return r.stdout.toString("utf8");
    }

    it("ID のある設計書があれば前提の状態を 1 行ずつ足す。無いリポジトリのメッセージは変わらない", async () => {
      const root = project(design("status=ready blocking=0 deferred=0"));
      const drop = mkdtempSync(join(tmpdir(), "tazuna-flow-drop-"));
      git(root, "init", "-q", ".");
      git(root, "config", "user.name", "tester");
      git(root, "config", "user.email", "tester@example.com");
      git(root, "config", "commit.gpgsign", "false");
      writeFileSync(join(root, ".gitignore"), ".tazuna/\n");
      writeFileSync(join(root, "a.txt"), "one\n");
      git(root, "add", ".");
      git(root, "commit", "-q", "-m", "init");
      await runFlowNext(root, undefined, yes);
      const changes = doc("## CHANGES", "", "a を two にする", "ID: R-2", "", "### FILE: a.txt (replace)", "<<<<<<< SEARCH", "one", "=======", "two", ">>>>>>> REPLACE", "");
      writeFileSync(join(drop, "c1.md"), changes);
      expect(await applyCommand([join(drop, "c1.md"), "--root", root, "--yes"])).toBe(0);
      expect(await commitCommand(["--root", root])).toBe(0);
      const body = git(root, "log", "-1", "--format=%B");
      const fingerprint = (lookupFlow(root) as { designs: Array<{ fingerprint: string }> }).designs[0]?.fingerprint.slice(0, 12);
      expect(body).toContain(`ID: R-2`);
      // 前提を承認するとテストの段。a.txt はテストではないので、段の外の変更として残す (厳しさが既定の記録)
      expect(body.trimEnd().split("\n").at(-1)).toBe(`Tazuna-Flow: 受注入力 stage=tests premise=${fingerprint} tests=unapproved outside=1`);
      expect(output.join("")).toContain("開発の流れ: 受注入力 テストの段 (段の外の変更 1 ファイル)");
    });
  });
});
