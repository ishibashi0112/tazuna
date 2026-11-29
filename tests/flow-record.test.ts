/**
 * 開発の流れの段階 3a (v0.35.0): 実装の段 → 記録の段 → 完了、tazuna docs check、適用の後の文書の知らせ、
 * プロジェクトの決まり (RULES.md)。文書の検査の純粋ロジックは tests/docs-check.test.ts
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyCommand } from "../src/commands/apply.ts";
import { commitCommand } from "../src/commands/commit.ts";
import { docsCommand } from "../src/commands/docs.ts";
import {
  chooseStage,
  describeApprovalHint,
  describeFlowDesign,
  describeRulesForApproval,
  docsIssuesForDesign,
  flowTrailerLines,
  implementReady,
  lookupFlow,
  renderFlowBlock,
  runFlowBack,
  runFlowNext,
  type FlowDesign,
} from "../src/commands/flow.ts";
import { runVerify, type VerifyOptions } from "../src/commands/verify.ts";
import { checkStage } from "../src/core/flow-gate.ts";
import { DOC_TEMPLATES } from "../src/pack/assets/docTemplates.ts";
import { decideMode, missingDocNotes, promptDocs, promptTemplateKinds } from "../src/pack/docs.ts";
import { readFlowState } from "../src/infra/flow.ts";

const doc = (...lines: string[]): string => lines.join("\n");

const DESIGN = doc(
  "<!-- slnmix design: status=ready blocking=0 deferred=0 -->",
  "# 受注入力 設計書 v0.2",
  "",
  "### 1-1. 目的",
  "",
  "1. 受注を登録し、締めた月の受注を守る",
  "",
  "### 1-4. 業務ルール",
  "",
  "| ID | ルール(〜のとき、〜する) | 確かめ方 |",
  "|---|---|---|",
  "| R-1 | 締めた月の受注は修正できない | 自動 |",
  "| R-2 | 数量が 0 以下のときは保存しない | 自動 |",
  "",
  "| 例 | 入力・状況 | 期待する結果 |",
  "|---|---|---|",
  "| R-1 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |",
  "| R-2 例1 | 数量 0 | 保存しない |",
  "| R-2 例2 | 数量 1 | 保存する |",
  "",
  "### 1-5. 操作の場面",
  "",
  "| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |",
  "|---|---|---|---|---|---|",
  "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える | 自動 |",
  "| S-2 | 締めた月の受注を直す | 3 月分を締めた | 数量を変えて保存 | 「締め済み」と出る | 手動(メッセージの文言) |",
  "",
);

const TEST_FILE = doc(
  'describe("受注入力", () => {',
  '  it("R-1 例1 締めた月の受注は修正できない", () => {});',
  '  it("R-2 例1・例2 数量が 0 以下のときは保存しない", () => {});',
  '  it("S-1 受注を登録する", () => {});',
  "});",
  "",
);
const CASES = ["R-1 例1 締めた月の受注は修正できない", "R-2 例1・例2 数量が 0 以下のときは保存しない", "S-1 受注を登録する"];

/** 記録の段の AI が書く仕様書 (scenarios / rules を替えて、移し忘れを作る) */
function spec(over: { rules?: string[]; scenarios?: string[]; extra?: string[] } = {}): string {
  return doc(
    "# 受注入力 仕様書",
    "",
    "最終更新: 2026/11/29",
    "対象: 受注システム",
    "",
    "## 1. 概要",
    "",
    ...(over.extra ?? []),
    "- 何をするための画面・機能か: 受注を登録する",
    "",
    "## 2. 用語",
    "",
    "該当なし",
    "",
    "## 3. 画面と操作",
    "",
    "| ID | 場面 | 前提 | 操作 | 期待する結果 |",
    "|---|---|---|---|---|",
    ...(over.scenarios ?? [
      "| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える |",
      "| S-2 | 締めた月の受注を直す | 3 月分を締めた | 数量を変えて保存 | 「締め済み」と出る |",
    ]),
    "",
    "## 4. 機能一覧",
    "",
    "該当なし",
    "",
    "## 5. 処理フロー",
    "",
    "該当なし",
    "",
    "## 6. データ",
    "",
    "該当なし",
    "",
    "## 7. 業務ルール・制約",
    "",
    "| ID | ルール(〜のとき、〜する) | 根拠 |",
    "|---|---|---|",
    ...(over.rules ?? ["| R-1 | 締めた月の受注は修正できない | 設計書 |", "| R-2 | 数量が 0 以下のときは保存しない | 設計書 |"]),
    "",
    "| 例 | 入力・状況 | 期待する結果 |",
    "|---|---|---|",
    "| R-1 例1 | 3 月を締めた後に 3 月の受注を直す | 直せない |",
    "| R-2 例1 | 数量 0 | 保存しない |",
    "| R-2 例2 | 数量 1 | 保存する |",
    "",
    "## 8. エラー時・0 件時の振る舞い",
    "",
    "該当なし",
    "",
    "## 9. 設計からの意図的な逸脱",
    "",
    "該当なし",
    "",
    "## 10. テスト",
    "",
    "| ID | 層 | テスト(ファイルとテスト名) | DB の確認・手動確認 |",
    "|---|---|---|---|",
    "| S-2 | 該当なし | 該当なし | 手動: 「締め済み」の文言 |",
    "",
    "## 11. 未実装・既知の制限",
    "",
    "該当なし",
    "",
    "## 12. 更新履歴",
    "",
    "| 日付 | 変更内容 | 対応バッチ |",
    "|---|---|---|",
    "| 2026/11/29 | 初版 | B-1 |",
    "",
    "## 13. 対象ファイル",
    "",
    "| ファイル | 役割 |",
    "|---|---|",
    "| src/order.ts | 受注の検証 |",
    "",
  );
}

const RULES = doc(
  "# プロジェクトの決まり",
  "",
  "最終更新: 2026/11/29",
  "",
  "## 1. 技術の前提",
  "",
  "- TypeScript (Node 24)",
  "",
  "## 2. 命名・エラー処理",
  "",
  "- 該当なし",
  "",
  "## 3. コメントの方針",
  "",
  "- コメントは「なぜ」だけ",
  "",
  "## 4. テストの置き場所",
  "",
  "- tests/<画面名>.test.ts。テスト名は ID で始める",
  "",
  "## 5. 触ってはいけない所",
  "",
  "- 該当なし",
  "",
);

/** changes.md の 1 ファイル分 */
function section(path: string, body: string, op: "create" | "rewrite" = "create"): string[] {
  return [`### FILE: ${path} (${op})`, "<<<<<<< CONTENT", ...body.replace(/\n$/, "").split("\n"), ">>>>>>> END", ""];
}

describe("記録の段の選び方とパック (純粋)", () => {
  function docsWith(stages: Array<"premise" | "tests" | "implement" | "record" | "done" | undefined>, files: { spec?: boolean; handoff?: boolean; rules?: boolean } = {}) {
    const entry = (i: number, stage: (typeof stages)[number]) => ({
      kind: "design" as const,
      relativePath: `docs/design/d${i}.md`,
      absolutePath: `/x/docs/design/d${i}.md`,
      content: "",
      status: { status: "ready" as const, blocking: 0, deferred: 0 },
      ...(stage === undefined ? {} : { stage, premise: stage === "premise" ? ("unapproved" as const) : ("approved" as const) }),
    });
    const file = (kind: "spec" | "handoff" | "rules", relativePath: string) => ({ kind, relativePath, absolutePath: `/x/${relativePath}`, content: "x" });
    return {
      config: { design: "docs/design", spec: "docs/spec", handoff: "docs/HANDOFF.md" },
      design: stages.map((s, i) => entry(i, s)),
      spec: files.spec === false ? [] : [file("spec", "docs/spec/d0.md")],
      ...(files.handoff === false ? {} : { handoff: file("handoff", "docs/HANDOFF.md") }),
      ...(files.rules === true ? { rules: file("rules", "docs/RULES.md") } : {}),
      templates: {
        design: { content: "", source: "builtin" as const },
        spec: { content: "", source: "builtin" as const },
        handoff: { content: "", source: "builtin" as const },
        rules: { content: "", source: "builtin" as const },
      },
      diagnostics: [],
    };
  }

  it("記録の段の設計書があれば record モード。仕様書・引継ぎ書・決まりと、同じ名前の仕様書を本文に入れる", () => {
    const docs = docsWith(["record"]);
    const result = decideMode(docs, {});
    expect(result).toMatchObject({ kind: "decided", decision: { mode: "record", reason: "自動: docs/design/d0.md が記録の段" } });
    if (result.kind !== "decided") return;
    expect(result.decision.defaultTask).toContain("同じ ID と例の番号のまま仕様書(docs/spec/d0.md)へ移し");
    expect(result.decision.defaultTask).toContain("文書だけを変え、コードとテストは変えない");
    expect(promptDocs(docs, result.decision).map((d) => d.relativePath)).toEqual(["docs/design/d0.md", "docs/spec/d0.md", "docs/HANDOFF.md"]);
    expect(promptTemplateKinds("record", docs)).toEqual(["spec", "handoff", "rules"]);
    const withRules = docsWith(["record"], { rules: true });
    expect(promptDocs(withRules, result.decision).map((d) => d.relativePath)[0]).toBe("docs/RULES.md");
    expect(promptTemplateKinds("record", withRules)).toEqual(["spec", "handoff"]);
    // 決まりが無いときだけ、design / record モードで作ってもらう (いつもの実装には混ぜない)
    expect(missingDocNotes(docs, "record").join("\n")).toContain("docs/RULES.md を <template kind=\"rules\"> の章立てで create");
    expect(missingDocNotes(docs, "full").join("\n")).not.toContain("RULES");
    expect(missingDocNotes(docsWith(["record"], { spec: false, handoff: false }), "record")).toHaveLength(3);
  });

  it("テストの段が先。記録の段が 2 つなら指定してもらう。--mode record は記録の段の設計書だけ", () => {
    expect(decideMode(docsWith(["record", "tests"]), {})).toMatchObject({ decision: { mode: "tests" } });
    const two = decideMode(docsWith(["record", "record"]), {});
    expect(two.kind === "error" && two.message).toContain("記録の段の設計書が複数あります");
    expect(decideMode(docsWith(["record", "record"]), { designArg: "d1" })).toMatchObject({ decision: { mode: "record", currentDesign: { relativePath: "docs/design/d1.md" } } });
    const wrong = decideMode(docsWith(["implement"]), { explicitMode: "record" });
    expect(wrong.kind === "error" && wrong.message).toContain("記録の段の設計書がありません");
  });

  it("すべて完了したら新しい設計書の design モード。完了していない設計書があれば今までどおり", () => {
    expect(decideMode(docsWith(["done", "done"]), {})).toMatchObject({
      decision: { mode: "design", reason: "自動: 設計書がすべて完了したため新規作成(小さな修正は --quick)" },
    });
    expect(decideMode(docsWith(["done", "implement"]), {})).toMatchObject({ decision: { mode: "full" } });
    expect(decideMode(docsWith(["done", undefined]), {})).toMatchObject({ decision: { mode: "full" } });
  });

  it("当てる前の段の検査: 記録の段は文書と確認用の SQL だけ。前提の変更も段の外 (記録の段では前提を変えない)", () => {
    const docs = { dirs: ["docs/design", "docs/spec"], handoff: "docs/HANDOFF.md", rules: "docs/RULES.md" };
    const check = checkStage({
      stage: "record",
      paths: ["docs/spec/受注入力.md", "docs/RULES.md", "checks/a.sql", "src/order.ts", "tests/a.test.ts", "docs/design/受注入力.md"],
      docs,
      premiseChanges: ["docs/design/受注入力.md"],
    });
    expect(check.outside.map((o) => [o.path, o.category])).toEqual([
      ["src/order.ts", "code"],
      ["tests/a.test.ts", "test"],
      ["docs/design/受注入力.md", "docs"],
    ]);
    expect(check.mixedPremise).toEqual([]);
    expect(checkStage({ stage: "done", paths: ["src/order.ts", "docs/spec/a.md"], docs }).outside).toEqual([]);
    expect(checkStage({ stage: "done", paths: ["tests/a.test.ts"], docs }).outside.map((o) => o.path)).toEqual(["tests/a.test.ts"]);
  });

  it("決まり (RULES.md) は前提の承認で見せ、承認し直すときは前回からの差分を見せる", () => {
    const rules = { path: "docs/RULES.md", content: RULES };
    expect(describeRulesForApproval(undefined, null)).toEqual([]);
    expect(describeRulesForApproval(rules, null)[0]).toBe("プロジェクトの決まり (docs/RULES.md、24 行): AI がコードとテストを書くときに従う決まりです。承認の前に目を通してください");
    const previous = { sha256: createHash("sha256").update(RULES).digest("hex"), lines: RULES.split("\n") };
    expect(describeRulesForApproval(rules, previous)).toEqual(["プロジェクトの決まり (docs/RULES.md): 前回の承認から変わっていません"]);
    const changed = describeRulesForApproval({ ...rules, content: RULES.replace("- TypeScript (Node 24)", "- TypeScript (Node 22)") }, previous);
    expect(changed[0]).toBe("プロジェクトの決まり (docs/RULES.md) が前回の承認から変わりました:");
    expect(changed).toContain("  -- TypeScript (Node 24)");
    expect(changed).toContain("  +- TypeScript (Node 22)");
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("実装の段 → 記録の段 → 完了", () => {
  let output: string[];
  let savedXdg: string | undefined;
  let configHome: string;
  let savedCwd: string;
  beforeEach(() => {
    output = [];
    const capture = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    savedXdg = process.env["XDG_CONFIG_HOME"];
    configHome = mkdtempSync(join(tmpdir(), "tazuna-flow-record-config-"));
    process.env["XDG_CONFIG_HOME"] = configHome;
    savedCwd = process.cwd();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(savedCwd);
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });

  function git(root: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  }

  function project(config: Record<string, unknown> = {}): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-flow-record-"));
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, ...config }));
    mkdirSync(join(root, "docs", "design"), { recursive: true });
    writeFileSync(join(root, "docs", "design", "受注入力.md"), DESIGN);
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "order.ts"), "export const limit = 1;\n");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nout/\n");
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    return root;
  }

  async function apply(root: string, summary: string, ...sections: string[][]): Promise<number> {
    const drop = mkdtempSync(join(tmpdir(), "tazuna-flow-record-drop-"));
    const file = join(drop, "changes.md");
    writeFileSync(file, doc("## CHANGES", "", summary, "", ...sections.flat()));
    return applyCommand([file, "--root", root, "--yes"]);
  }

  /** テストの手順: JUnit を書いて、失敗があれば終了コード 1 */
  function testStep(failed: readonly string[]): void {
    const xml =
      '<testsuite name="受注入力">' +
      CASES.map((n) => (failed.includes(n) ? `<testcase name="${n}"><failure/></testcase>` : `<testcase name="${n}"/>`)).join("") +
      "</testsuite>";
    const code = `require('fs').mkdirSync('out',{recursive:true});require('fs').writeFileSync('out/junit.xml',${JSON.stringify(xml)});process.exit(${failed.length > 0 ? 1 : 0})`;
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "out/junit.xml" }] } }),
    );
  }
  const verifyOptions = (): VerifyOptions => ({ confirm: async () => true, clip: false, writeClipboard: () => ({ ok: true }) });
  const yes = (questions: string[] = []) => ({ confirm: async (q: string) => (questions.push(q), true), now: new Date("2026-11-29T06:00:00Z") });
  const only = (root: string): FlowDesign => {
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found" || lookup.designs[0] === undefined) throw new Error("設計書がない");
    return lookup.designs[0];
  };

  /** 前提とテストを承認し、実装を changes.md で当てた所まで進める (テストはまだ確かめていない) */
  async function toImplement(config: Record<string, unknown> = {}): Promise<string> {
    const root = project(config);
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "premise" });
    expect(await apply(root, "受注入力のテストを追加", section("tests/受注入力.test.ts", TEST_FILE))).toBe(0);
    testStep(CASES);
    await runVerify(root, root, verifyOptions());
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "tests" });
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(await apply(root, "受注の検証を実装", section("src/order.ts", "export const limit = 2;\n", "rewrite"))).toBe(0);
    expect(only(root).stage).toBe("implement");
    return root;
  }

  it("実装の段: 変えた行がテストで動いたかを見せる。厳格では、検証の人の確認 (テストで動かなかった変えた行) が未承認なら進めない (v0.38.0)", async () => {
    const root = await toImplement({ flow: { strictness: "standard" } });
    const xml = '<testsuite name="受注入力">' + CASES.map((n) => `<testcase name="${n}"/>`).join("") + "</testsuite>";
    const code =
      `const fs=require('fs');fs.mkdirSync('out',{recursive:true});fs.writeFileSync('out/junit.xml',${JSON.stringify(xml)});` +
      `fs.mkdirSync('coverage',{recursive:true});fs.writeFileSync('coverage/lcov.info','SF:src/order.ts\\nDA:1,0\\nend_of_record\\n')`;
    writeFileSync(
      join(configHome, "tazuna", "config.json"),
      JSON.stringify({ verify: { steps: [{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", code], results: "out/junit.xml", coverage: "coverage/lcov.info" }] } }),
    );
    // 人の確認を承認しない
    await runVerify(root, root, { confirm: async (_q, purpose) => purpose === "run", clip: false, writeClipboard: () => ({ ok: true }) });
    expect(implementReady(root, only(root)).ready).toBe(true);
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, flow: { strictness: "strict" } }));
    output = [];
    const strict = await runFlowNext(root, undefined, yes());
    expect(strict.kind === "error" && strict.message).toBe(
      "検証の人の確認が 1 か所、未承認です。tazuna verify (watch の画面では v) で確かめて承認してください (厳しさ: 厳格)",
    );
    const shown = output.join("");
    expect(shown).toContain("変えた行がテストで動いたか: 変えた行のうちテストで動いた行 0 / 1 (動かなかった 1 行)");
    expect(shown).toContain("人の確認が 1 か所、未承認です (テストで動かなかった変えた行)");
    // 標準では知らせて進められる
    writeFileSync(join(root, "tazuna.config.json"), JSON.stringify({ kind: "generic", docs: true, flow: { strictness: "standard" } }));
    output = [];
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "implemented" });
    expect(output.join("")).toContain("! 検証の人の確認が 1 か所、未承認です");
  });

  it("実装の段: coverage の無い検証なら「未計測」と見せる", async () => {
    const root = await toImplement({ flow: { strictness: "standard" } });
    testStep([]);
    await runVerify(root, root, verifyOptions());
    output = [];
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "implemented" });
    expect(output.join("")).toContain("変えた行がテストで動いたか: 未計測 (PC ごとの設定の verify の手順に coverage がありません)");
  });

  it("実装の段: 承認したテストがすべて通ったのを見て記録の段へ。通る前は標準なら進めない", async () => {
    const root = await toImplement({ flow: { strictness: "standard" } });
    expect(implementReady(root, only(root))).toMatchObject({ ready: false, found: null, failing: ["R-1", "R-2", "S-1"] });
    output = [];
    const early = await runFlowNext(root, undefined, yes());
    expect(early).toMatchObject({ kind: "error" });
    expect(early.kind === "error" && early.message).toBe("承認したテストが通るかを、まだ確かめていません (tazuna verify)。通ってから記録の段に進めてください (厳しさ: 標準)");

    testStep(["R-1 例1 締めた月の受注は修正できない"]);
    await runVerify(root, root, verifyOptions());
    expect(implementReady(root, only(root))).toMatchObject({ ready: false, failing: ["R-1"] });
    expect(describeApprovalHint(root)).toBeNull();

    testStep([]);
    await runVerify(root, root, verifyOptions());
    expect(implementReady(root, only(root)).ready).toBe(true);
    expect(describeApprovalHint(root)).toContain("承認したテストがすべて通った設計書があります: 受注入力.md");
    output = [];
    const questions: string[] = [];
    expect(await runFlowNext(root, undefined, yes(questions))).toMatchObject({ kind: "approved", what: "implemented" });
    const shown = output.join("");
    expect(shown).toContain("━━ 受注入力.md の実装 (承認したテストの結果)");
    expect(shown).toContain("✓ R-1");
    expect(shown).toContain("- S-2 (手動)  場面: 締めた月の受注を直す");
    expect(questions).toEqual(["人が確かめる項目も確かめたうえで、受注入力.md の実装を済みにして記録の段に進めますか?"]);
    const d = only(root);
    expect(d.stage).toBe("record");
    expect(readFlowState(root).state.designs["docs/design/受注入力.md"]?.implemented).toMatchObject({ by: "tester", ok: true, premise: d.fingerprint, tests: d.testsFingerprint });
    expect(flowTrailerLines(root)[0]).toMatch(/ impl=ok$/);
    expect(describeFlowDesign(d).join("\n")).toContain("記録");
    expect(chooseStage([d], null, false)).toMatchObject({ stage: "record" });
  });

  it("記録の段: 文書だけを当てる。仕様書に移し忘れた ID は docs check と完了の承認で直すものとして出し、標準なら完了にしない", async () => {
    const root = await toImplement({ flow: { strictness: "standard" } });
    testStep([]);
    await runVerify(root, root, verifyOptions());
    await runFlowNext(root, undefined, yes());
    expect(await commitCommand(["--root", root])).toBe(0);

    // コードは記録の段の外 (標準なら当てない)
    output = [];
    expect(await apply(root, "ついでに直す", section("src/order.ts", "export const limit = 3;\n", "rewrite"))).not.toBe(0);
    expect(readFileSync(join(root, "src", "order.ts"), "utf8")).toBe("export const limit = 2;\n");
    expect(output.join("")).toContain("記録");

    // パックの <flow> に文書の検査 (まだ仕様書が無い)
    const lookup = lookupFlow(root);
    if (lookup.kind !== "found") throw new Error("no docs");
    const d = only(root);
    const issues = docsIssuesForDesign(root, lookup, d);
    expect(issues.filter((i) => i.severity === "error").map((i) => i.message.split(" ")[0])).toEqual(["R-1", "R-2", "S-1", "S-2", "R-1", "R-2", "R-2"]);
    const block = renderFlowBlock(lookup.designs, "record", d, issues);
    expect(block).toContain("今の段: 記録 (設計書 docs/design/受注入力.md)");
    expect(block).toContain("## 文書の検査 (tazuna docs check。docs/design/受注入力.md に関わるもの)");
    expect(block).toContain("承認済みのテスト・手順 (変えない): tests/受注入力.test.ts");

    // S-2 を移し忘れ、記入指示を残した仕様書
    output = [];
    const partial = spec({
      scenarios: ["| S-1 | 受注を登録する | 得意先がある | 数量 3 で保存 | 一覧に 1 行増える |"],
      extra: ["<!-- 専門用語を使わず 1〜3 文で。初めて読む人がこの章だけで「何をする画面か」を掴めるように -->", ""],
    });
    expect(
      await apply(root, "受注入力の仕様書を書く", section("docs/spec/受注入力.md", partial), section("docs/RULES.md", RULES), section("docs/HANDOFF.md", "# 引継ぎ書\n")),
    ).toBe(0);
    const applied = output.join("");
    expect(applied).toContain("文書の検査 (tazuna docs check。この changes.md が書いた文書):");
    expect(applied).toContain("ひな型の記入指示 (HTML コメント) が残っています");

    output = [];
    process.chdir(root);
    expect(await docsCommand(["check"])).toBe(1);
    const checked = output.join("");
    expect(checked).toContain("✗ 26 行目: S-2 (締めた月の受注を直す) が仕様書にありません。同じ ID のまま仕様書の操作の場面の表に移してください");
    expect(checked).toContain("記録の段: docs/design/受注入力.md の業務ルール・場面 4 のうち 3 が仕様書にあります");
    expect(checked).toContain("直したら tazuna flow next で完了にします");

    output = [];
    const refused = await runFlowNext(root, undefined, yes());
    expect(refused.kind === "error" && refused.message).toBe(
      "仕様書にまだ移していない業務ルール・場面・例が 1 件あります。tazuna pack で記録の段のパックを作り、AI に直してもらってから完了にしてください (厳しさ: 標準)",
    );

    // 直した仕様書: 完了。次のパックは新しい設計書から
    expect(await apply(root, "S-2 を仕様書に移す", section("docs/spec/受注入力.md", spec(), "rewrite"))).toBe(0);
    output = [];
    expect(await docsCommand(["check", "--root", root])).toBe(0);
    // 残るのは確かめるもの (この設計書と引継ぎ書はひな型の章立てではない) だけ
    expect(output.join("")).not.toContain("✗");
    expect(output.join("")).toContain("tazuna flow next で完了にできます");
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "done" });
    const done = only(root);
    expect(done.stage).toBe("done");
    expect(flowTrailerLines(root)[0]).toMatch(/ impl=ok docs=ok$/);
    const after = lookupFlow(root);
    if (after.kind !== "found") throw new Error("no docs");
    expect(decideMode(after.docs, {})).toMatchObject({ decision: { mode: "design" } });
    expect(await runFlowNext(root, undefined, yes())).toEqual({ kind: "nothing" });
    // 完了したら当てる前の段の検査はコードも文書も通す (テストは承認済みのまま)
    expect(await apply(root, "表示を直す", section("src/order.ts", "export const limit = 3;\n", "rewrite"))).toBe(0);
    expect(existsSync(join(root, "docs", "RULES.md"))).toBe(true);
  });

  it("厳しさが記録なら、通る前・移し忘れのままでも進められ、コミットに impl=unchecked / docs=missing と残る", async () => {
    const root = await toImplement();
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "implemented" });
    expect(output.join("")).toContain("このまま進めると、コミットに impl=unchecked と残ります");
    expect(await apply(root, "仕様書", section("docs/spec/受注入力.md", spec({ rules: ["| R-1 | 締めた月の受注は修正できない | 設計書 |"] })), section("docs/RULES.md", RULES))).toBe(0);
    output = [];
    expect(await runFlowNext(root, undefined, yes())).toMatchObject({ kind: "approved", what: "done" });
    expect(output.join("")).toContain("このまま完了にすると、コミットに docs=missing と残ります");
    expect(await commitCommand(["--root", root])).toBe(0);
    expect(git(root, "log", "-1", "--format=%B")).toMatch(/Tazuna-Flow: 受注入力 stage=implement,record premise=[0-9a-f]{12} tests=[0-9a-f]{12} red=3\/3 impl=unchecked docs=missing$/m);
  });

  it("flow back: 完了 → 記録 → 実装。完了した設計書は名前で指定したときだけ戻す。前提が変われば完了の記録は効かない", async () => {
    const root = await toImplement();
    await runFlowNext(root, undefined, yes());
    await runFlowNext(root, undefined, yes());
    expect(only(root).stage).toBe("done");
    output = [];
    expect(await runFlowBack(root, undefined, yes())).toEqual({ kind: "nothing" });
    expect(output.join("")).toContain("完了した設計書を戻すときは tazuna flow back <設計書> で指定します");
    expect(await runFlowBack(root, "受注入力", yes())).toMatchObject({ kind: "back", to: "record" });
    expect(only(root).stage).toBe("record");
    expect(await runFlowBack(root, undefined, yes())).toMatchObject({ kind: "back", to: "implement" });
    expect(only(root).stage).toBe("implement");
    const state = readFlowState(root).state.designs["docs/design/受注入力.md"];
    expect(state?.implemented?.revokedAt).toBeDefined();
    expect(state?.done?.revokedAt).toBeDefined();

    // 進め直してから前提を変えると、前提の段に戻る (完了の記録は前提とテストの指紋に結び付く)
    await runFlowNext(root, undefined, yes());
    await runFlowNext(root, undefined, yes());
    expect(only(root).stage).toBe("done");
    writeFileSync(join(root, "docs", "design", "受注入力.md"), DESIGN.replace("数量が 0 以下", "数量が 0 未満"));
    expect(only(root).stage).toBe("premise");
  });
});

describe("ひな型 v7", () => {
  it("決まりのひな型と、仕様書の対象ファイルの章", () => {
    expect(DOC_TEMPLATES.rules.split("\n")[0]).toBe("# プロジェクトの決まり");
    expect(DOC_TEMPLATES.rules).toContain("## 4. テストの置き場所");
    expect(DOC_TEMPLATES.spec).toContain("## 13. 対象ファイル");
  });
});
