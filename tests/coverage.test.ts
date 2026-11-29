/**
 * 開発の流れの段階 3c (v0.38.0): 変えた行がテストで動いたか。カバレッジのファイルの読み方 (実際のツールの出力:
 * node --test の lcov・vitest の lcov と Clover・coverage.py の Cobertura と lcov・coverlet の VB の Cobertura・Go の coverprofile。
 * JaCoCo は書式の説明から作った見本)、リポジトリのファイルへの結びつけ、変えた行との突き合わせ、verify の記録・印・コミットの記録
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runVerify, type VerifyOptions } from "../src/commands/verify.ts";
import { verifiedTrailerFor } from "../src/commands/verify-record.ts";
import {
  changedLineCoverage,
  coverageTotals,
  describeCoverage,
  parseCoverage,
  resolveCoverage,
  type CoverageEntry,
  type CoverageRecord,
  type ParsedCoverage,
} from "../src/core/coverage.ts";
import { buildFlowReportSection, type FlowVerifyRecord } from "../src/core/flow-results.ts";
import { parseVerifyConfig } from "../src/core/verify-config.ts";
import { uncoveredFlags } from "../src/core/verify-flags.ts";
import { buildReportMarkdown, verifiedTrailer, type VerifyRecord } from "../src/core/verify-report.ts";
import { latestVerifyRecord, validateRecord } from "../src/infra/verify.ts";

const FIXTURES = join(import.meta.dirname, "fixtures", "coverage");
const fixture = (name: string, root = "/repo"): string =>
  readFileSync(join(FIXTURES, name), "utf8").replaceAll("__ROOT__", name === "coverlet-vb.xml" ? root.slice(1) : root);
const linesOf = (name: string): string[] => readFileSync(join(FIXTURES, name), "utf8").replace(/\n$/, "").split("\n");
const entries = (p: ParsedCoverage): CoverageEntry[] => {
  if (!p.ok) throw new Error(p.message);
  return p.entries;
};
const lineMap = (e: CoverageEntry | undefined): string => [...(e?.lines ?? [])].sort((a, b) => a[0] - b[0]).map(([l, c]) => `${l}:${c}`).join(" ");
const mask = (t: string): string => t;

describe("parseCoverage (実際のツールの出力)", () => {
  it("node --test の lcov: 行ごとの DA を読む (コメントや } の行も載る)", () => {
    const p = parseCoverage(fixture("node.lcov"));
    expect(p.ok && p.format).toBe("lcov");
    const [calc, test] = entries(p);
    expect(calc?.name).toBe("src/calc.ts");
    expect(lineMap(calc)).toBe("1:1 2:1 3:1 4:0 5:0 6:1 7:1 8:1 9:1 10:1 11:1 12:0 13:0");
    expect(test?.name).toBe("test/calc.test.ts");
  });

  it("vitest の lcov と Clover: 読み込んでいないファイルも 0 で載る。Clover は絶対パス", () => {
    const lcov = entries(parseCoverage(fixture("vitest.lcov")));
    expect(lcov.map((e) => e.name)).toEqual(["src/calc.ts", "src/other.ts"]);
    expect(lineMap(lcov[0])).toBe("2:1 3:1 4:0 5:0 6:1 8:1 9:1 11:1 12:0 13:0");
    const clover = parseCoverage(fixture("vitest-clover.xml"));
    expect(clover.ok && clover.format).toBe("clover");
    expect(entries(clover).map((e) => e.name)).toEqual(["/repo/src/calc.ts", "/repo/src/other.ts"]);
    expect(lineMap(entries(clover)[0])).toBe(lineMap(lcov[0]));
  });

  it("coverage.py の Cobertura (sources からの相対) と lcov (3 つ目の欄は読み飛ばす・0 行目は無視)", () => {
    const xml = parseCoverage(fixture("coveragepy.xml"));
    expect(xml.ok && xml.format).toBe("cobertura");
    const calc = entries(xml).find((e) => e.name === "app/calc.py");
    expect(calc?.bases).toEqual(["/repo"]);
    expect(lineMap(calc)).toBe("2:1 3:1 4:0 5:1 6:1 9:1 10:0");
    const lcov = entries(parseCoverage(fixture("coveragepy.lcov")));
    expect(lineMap(lcov.find((e) => e.name === "app/calc.py"))).toBe("2:1 3:1 4:0 5:1 6:1 9:1 10:0");
    expect(lineMap(lcov.find((e) => e.name === "app/__init__.py"))).toBe("");
  });

  it("coverlet (VB の .NET) の Cobertura: BOM・sources が / で filename が先頭の / の無い絶対パス。メソッドごとの行と重ねて数えない", () => {
    const p = parseCoverage(`\uFEFF${fixture("coverlet-vb.xml")}`);
    expect(p.ok && p.format).toBe("cobertura");
    const [calc] = entries(p);
    expect(calc).toMatchObject({ name: "repo/Shop/Calc.vb", bases: ["/"] });
    expect(lineMap(calc)).toBe("3:1 4:1 5:0 6:1 7:1 8:1 9:1 11:0 12:0 13:0");
  });

  it("Go の coverprofile: ブロックを行に広げ、どれかのブロックが動いた行は動いた。名前はモジュールのパス (末尾で結びつける)", () => {
    const p = parseCoverage(fixture("go.out"));
    expect(p.ok && p.format).toBe("go");
    const [calc] = entries(p);
    expect(calc).toMatchObject({ name: "example.com/shop/calc/calc.go", suffixOnly: true });
    expect(lineMap(calc)).toBe("4:1 5:1 6:0 8:1 9:1 12:0 13:0 14:0");
  });

  it("JaCoCo: パッケージ + ファイルの名前、ci > 0 なら動いた (命令の無い行は載せない)", () => {
    const p = parseCoverage(fixture("jacoco.xml"));
    expect(p.ok && p.format).toBe("jacoco");
    const [calc] = entries(p);
    expect(calc).toMatchObject({ name: "com/example/Calc.java", suffixOnly: true });
    expect(lineMap(calc)).toBe("4:0 6:2 7:0 9:4 10:4 14:0");
  });

  it("知らない形は読めない (件数を推測しない)", () => {
    expect(parseCoverage("hello").ok).toBe(false);
    expect(parseCoverage('<testsuite name="x"/>')).toEqual({ ok: false, message: "知らない形の XML です (根の要素 <testsuite>)" });
    expect(parseCoverage("{}").ok).toBe(false);
    // 壊れた数は捨てる
    expect(lineMap(entries(parseCoverage("SF:a.ts\nDA:x,1\nDA:2,-1\nDA:3,2\nend_of_record\n"))[0])).toBe("3:2");
  });

  it("壊れた XML でも例外を投げない (範囲外の文字参照・Object の名前の実体参照は文字のまま)", () => {
    const xml = (name: string) =>
      `<coverage><sources><source>/r</source></sources><packages><package><classes><class filename="${name}"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>`;
    expect(entries(parseCoverage(xml("a&#99999999;.ts")))[0]?.name).toBe("a&#99999999;.ts");
    expect(entries(parseCoverage(xml("a&constructor;&amp;.ts")))[0]?.name).toBe("a&constructor;&.ts");
    expect(entries(parseCoverage(xml("a&#x41;.ts")))[0]?.name).toBe("aA.ts");
    // 実際の出力を切り詰め・混ぜたものでも例外を投げない
    const samples = ["node.lcov", "vitest-clover.xml", "coveragepy.xml", "coverlet-vb.xml", "go.out", "jacoco.xml"].map((n) => readFileSync(join(FIXTURES, n), "utf8"));
    let seed = 7;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 2000; i++) {
      const a = samples[rand(samples.length)] ?? "";
      const b = samples[rand(samples.length)] ?? "";
      const text = a.slice(0, rand(a.length + 1)) + "<&#;\"'>".charAt(rand(7)) + b.slice(rand(b.length + 1));
      expect(() => parseCoverage(text)).not.toThrow();
    }
  });
});

describe("resolveCoverage (リポジトリのファイルに結びつける)", () => {
  const linux = { roots: ["/repo"], platform: "linux" as const };
  const single = (text: string, cwd = ""): Array<{ entries: CoverageEntry[]; cwd: string }> => [{ entries: entries(parseCoverage(text)), cwd }];

  it("絶対パス・sources からの相対・手順の cwd からの相対・Go と JaCoCo の末尾", () => {
    expect([...resolveCoverage(single(fixture("vitest-clover.xml")), ["src/calc.ts", "src/other.ts"], linux).files.keys()]).toEqual(["src/calc.ts", "src/other.ts"]);
    expect([...resolveCoverage(single(fixture("coveragepy.xml")), ["app/calc.py"], linux).files.keys()]).toEqual(["app/calc.py"]);
    expect([...resolveCoverage(single(fixture("coverlet-vb.xml")), ["Shop/Calc.vb"], linux).files.keys()]).toEqual(["Shop/Calc.vb"]);
    // web/ で走らせたテストの lcov (src/calc.ts は web/src/calc.ts)
    expect([...resolveCoverage(single(fixture("node.lcov"), "web"), ["web/src/calc.ts"], linux).files.keys()]).toEqual(["web/src/calc.ts"]);
    expect([...resolveCoverage(single(fixture("go.out")), ["calc/calc.go"], linux).files.keys()]).toEqual(["calc/calc.go"]);
    expect([...resolveCoverage(single(fixture("jacoco.xml")), ["src/main/java/com/example/Calc.java"], linux).files.keys()]).toEqual([
      "src/main/java/com/example/Calc.java",
    ]);
    expect(resolveCoverage(single(fixture("node.lcov")), [], linux).extensions).toEqual(new Set([".ts"]));
  });

  it("Windows は区切りと大文字小文字を区別しない。ルートの外・末尾が 2 つに当たるものは結びつけない", () => {
    const win = resolveCoverage(single("SF:C:\\Work\\Shop\\src\\Calc.ts\nDA:1,1\nend_of_record\n"), ["src/calc.ts"], { roots: ["c:\\work\\shop"], platform: "win32" });
    expect([...win.files.keys()]).toEqual(["src/calc.ts"]);
    expect(resolveCoverage(single("SF:/other/src/calc.ts\nDA:1,1\nend_of_record\n"), ["src/calc.ts"], linux).files.size).toBe(0);
    expect(resolveCoverage(single("SF:../x/src/calc.ts\nDA:1,1\nend_of_record\n"), ["src/calc.ts"], linux).files.size).toBe(0);
    expect(resolveCoverage(single(fixture("go.out")), ["a/calc/calc.go", "b/calc/calc.go"], linux).files.size).toBe(0);
    // 同じファイルが 2 つのカバレッジにあれば、どちらかで動いた行は動いた
    const merged = resolveCoverage(
      [...single("SF:src/a.ts\nDA:1,0\nDA:2,1\nend_of_record\n"), ...single("SF:/repo/src/a.ts\nDA:1,3\nDA:3,0\nend_of_record\n")],
      ["src/a.ts"],
      linux,
    );
    expect([...(merged.files.get("src/a.ts") ?? [])]).toEqual([
      [1, 3],
      [2, 1],
      [3, 0],
    ]);
  });
});

describe("changedLineCoverage (変えた行と突き合わせる)", () => {
  const linux = { roots: ["/repo"], platform: "linux" as const };
  const after = linesOf("calc.ts");
  // 変更前は数量の確かめ (3〜5 行) と unused (11〜13 行) が無い
  const before = after.filter((_, i) => ![2, 3, 4, 9, 10, 11, 12].includes(i));

  it("足した行のうち、カバレッジに載っている行だけを数える (コメント・空行・} の行は数えない)", () => {
    const resolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("vitest.lcov"))), cwd: "" }], ["src/calc.ts"], linux);
    const [f] = changedLineCoverage([{ path: "src/calc.ts", before, after }], resolved, mask);
    expect(f).toMatchObject({ path: "src/calc.ts", state: "measured", changed: 4, executable: 4, covered: 2, more: 0 });
    expect(f?.uncovered).toEqual([
      { line: 4, text: 'throw new Error("qty");' },
      { line: 12, text: "return x * 2;" },
    ]);
  });

  it("node の lcov (コメントや } の行も載る) でも、コメントの行と } の行は数えない", () => {
    const resolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("node.lcov"))), cwd: "" }], ["src/calc.ts"], linux);
    // 7 行目のコメント (/* 端数は切り捨て */) も足した
    const [f] = changedLineCoverage([{ path: "src/calc.ts", before: before.filter((l) => !l.includes("端数")), after }], resolved, mask);
    expect(f).toMatchObject({ changed: 4, executable: 4, covered: 2 });
    expect(f?.uncovered.map((l) => l.line)).toEqual([4, 12]);
  });

  it("載っていないファイル: 同じ拡張子があれば「どのテストも読み込んでいない」、無ければ測っていない。字下げ・移動だけの行は数えない", () => {
    const resolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("node.lcov"))), cwd: "" }], ["src/new.ts", "Form1.vb"], linux);
    const result = changedLineCoverage(
      [
        { path: "src/new.ts", before: null, after: ["// 新しい", "export function f(): number {", "  return 1;", "}"] },
        { path: "Form1.vb", before: null, after: ["Public Class Form1", "End Class"] },
        { path: "src/moved.ts", before: ["a();", "b();"], after: ["  b();", "  a();"] },
      ],
      resolved,
      mask,
    );
    expect(result.map((f) => [f.path, f.state, f.changed, f.executable, f.covered])).toEqual([
      ["Form1.vb", "unmeasured", 2, 0, 0],
      ["src/new.ts", "not-loaded", 2, 2, 0],
    ]);
    const record: CoverageRecord = { sources: [], notes: [], files: result };
    expect(coverageTotals(record)).toEqual({ executable: 2, covered: 0, uncovered: 2, unmeasured: 1, notLoaded: 1 });
    expect(describeCoverage(record)).toBe("変えた行のうちテストで動いた行 0 / 2 (動かなかった 2 行、うち 1 ファイルはどのテストも読み込んでいません、測っていない言語のファイル 1)");
  });

  it("VB (coverlet)・Python (coverage.py)・Go: 足した関数の行がどのテストも通らなかったと分かる", () => {
    const vb = linesOf("Calc.vb");
    const vbResolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("coverlet-vb.xml"))), cwd: "" }], ["Shop/Calc.vb"], linux);
    const [v] = changedLineCoverage([{ path: "Shop/Calc.vb", before: vb.filter((_, i) => i < 9 || i > 12), after: vb }], vbResolved, mask);
    expect(v).toMatchObject({ state: "measured", executable: 3, covered: 0 });
    expect(v?.uncovered.map((l) => l.text)).toEqual(["Public Function Unused(x As Integer) As Integer", "Return x * 2", "End Function"]);

    const py = linesOf("calc.py");
    const pyResolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("coveragepy.xml"))), cwd: "" }], ["app/calc.py"], linux);
    const [p] = changedLineCoverage([{ path: "app/calc.py", before: py.filter((_, i) => i !== 2 && i !== 3), after: py }], pyResolved, mask);
    expect(p?.uncovered).toEqual([{ line: 4, text: 'raise ValueError("qty")' }]);
    expect(p).toMatchObject({ executable: 2, covered: 1 });

    const go = linesOf("calc.go");
    const goResolved = resolveCoverage([{ entries: entries(parseCoverage(fixture("go.out"))), cwd: "" }], ["calc/calc.go"], linux);
    const [g] = changedLineCoverage([{ path: "calc/calc.go", before: go.slice(0, 10), after: go }], goResolved, mask);
    expect(g?.uncovered.map((l) => l.line)).toEqual([12, 13]);
  });

  it("印はファイルごと。理由に数を入れないので、ほかの行が変わっても同じ行なら指紋は同じ", () => {
    const base = { path: "src/a.ts", state: "measured" as const, changed: 3, executable: 3, covered: 1, more: 0, uncovered: [{ line: 5, text: "x();" }] };
    const [one] = uncoveredFlags([base]);
    const [two] = uncoveredFlags([{ ...base, changed: 9, executable: 9, covered: 7 }]);
    expect(one).toMatchObject({ kind: "uncovered", path: "src/a.ts", reason: "どのテストも通りませんでした" });
    expect(one?.sha256).toBe(two?.sha256);
    expect(uncoveredFlags([{ ...base, covered: 3, uncovered: [] }])).toEqual([]);
    expect(uncoveredFlags([{ ...base, state: "unmeasured", executable: 0, covered: 0, uncovered: [] }])).toEqual([]);
  });
});

describe("記録・レポート・コミットの記録", () => {
  const coverage: CoverageRecord = {
    sources: [{ step: "単体テスト", path: "coverage/lcov.info", format: "lcov", entries: 3 }],
    notes: [],
    files: [
      { path: "src/a.ts", state: "measured", changed: 5, executable: 4, covered: 3, more: 0, uncovered: [{ line: 7, text: "return null;" }] },
      { path: "Form1.vb", state: "unmeasured", changed: 2, executable: 0, covered: 0, more: 0, uncovered: [] },
    ],
  };
  const record = (over: Partial<VerifyRecord> = {}): VerifyRecord => ({
    format: "tazuna-verify-1",
    id: "20261129-130000",
    startedAt: "2026-11-29T04:00:00.000Z",
    finishedAt: "2026-11-29T04:00:05.000Z",
    tool: "tazuna 0.38.0",
    git: { head: "abc" },
    history: null,
    files: [{ path: "src/a.ts", sha256: "1".repeat(64) }],
    lines: { added: 5, removed: 0 },
    changedDuringRun: [],
    definitions: [],
    steps: [{ name: "単体テスト", key: "test", kind: "command", command: "npm test", status: "passed", exitCode: 0, durationMs: 1000, tests: null, notes: [] }],
    outcome: "passed",
    review: { flags: [], notes: [] },
    ...over,
  });

  it("Tazuna-Verified に cov= (動いた / 実行される行) と nocov= (測っていない言語のファイル)。coverage が無ければ付けない", () => {
    const files = [{ path: "src/a.ts", sha256: "1".repeat(64) }];
    expect(verifiedTrailer({ kind: "matched", record: record({ coverage }), files, extra: 0 })).toMatch(/^Tazuna-Verified: test=ok cov=3\/4 nocov=1 files=/);
    expect(verifiedTrailer({ kind: "matched", record: record(), files, extra: 0 })).toMatch(/^Tazuna-Verified: test=ok files=/);
  });

  it("レポートに「変えた行とテスト」の節と、開発の流れの実装の段に 1 行 (coverage が無ければ未計測)", () => {
    const md = buildReportMarkdown(record({ coverage }));
    expect(md).toContain("テスト: 変えた行のうちテストで動いた行 3 / 4 (動かなかった 1 行、測っていない言語のファイル 1)");
    expect(md).toContain("## 変えた行とテスト");
    expect(md).toContain("| src/a.ts | 5 | 4 | 3 |  |");
    expect(md).toContain("| Form1.vb | 2 | - | - | 測っていない言語 |");
    expect(md).toContain("読んだカバレッジ: coverage/lcov.info (単体テスト、lcov、3 ファイル)");
    expect(buildReportMarkdown(record())).not.toContain("## 変えた行とテスト");
    const flow = {
      expectedRed: false,
      unexpected: { count: 0, names: [] },
      codeChanged: [],
      designs: [
        { design: "docs/design/受注.md", stage: "implement", premise: "p".repeat(64), tests: "t".repeat(64), premiseApproval: null, testsApproval: null, changedFiles: [], reapproval: false, rows: [] },
      ],
    } as unknown as FlowVerifyRecord;
    expect(buildFlowReportSection(flow, (s) => s).join("\n")).toContain("変えた行がテストで動いたか: 未計測 (PC ごとの設定の verify の手順に coverage がありません)");
    expect(buildFlowReportSection(flow, (s) => s, describeCoverage(coverage)).join("\n")).toContain(
      "変えた行がテストで動いたか: 変えた行のうちテストで動いた行 3 / 4 (動かなかった 1 行、測っていない言語のファイル 1) (この検証の変更全体)",
    );
  });

  it("記録の coverage の形が違えば外す (数を読む flow next とコミットの記録のため)", () => {
    const raw = JSON.parse(JSON.stringify(record({ coverage }))) as Record<string, unknown>;
    expect(validateRecord(raw, raw["id"] as string)?.coverage).toEqual(coverage);
    const broken = { ...raw, coverage: { ...coverage, files: [{ ...coverage.files[0], covered: 9 }] } };
    expect(validateRecord(broken, raw["id"] as string)?.coverage).toBeUndefined();
    const outside = { ...raw, coverage: { ...coverage, files: [{ ...coverage.files[0], path: "../x.ts" }] } };
    expect(validateRecord(outside, raw["id"] as string)?.coverage).toBeUndefined();
  });

  it("PC ごとの設定の coverage: 文字列か配列 (10 個まで)。ルートの外・msbuild の手順には書けない", () => {
    const step = (coverage: unknown, extra: object = {}) => parseVerifyConfig({ steps: [{ name: "t", command: "npm", coverage, ...extra }] });
    const one = step("coverage/lcov.info");
    expect(one.ok && one.config?.steps[0]).toMatchObject({ coverage: ["coverage/lcov.info"] });
    const many = step(["coverage/lcov.info", "TestResults/**/coverage.cobertura.xml"]);
    expect(many.ok && many.config?.steps[0]).toMatchObject({ coverage: ["coverage/lcov.info", "TestResults/**/coverage.cobertura.xml"] });
    const none = parseVerifyConfig({ steps: [{ name: "t", command: "npm" }] });
    expect(none.ok && none.config?.steps[0]).toMatchObject({ coverage: [] });
    const message = (r: ReturnType<typeof parseVerifyConfig>): string => (r.ok ? "" : r.message);
    expect(message(step("../lcov.info"))).toContain("coverage");
    expect(message(step("C:\\x\\lcov.info"))).toContain("絶対パス");
    expect(message(step([1]))).toContain("coverage はファイルのパス");
    expect(message(step(Array.from({ length: 11 }, (_, i) => `c${i}.info`)))).toContain("10 個まで");
    expect(message(parseVerifyConfig({ steps: [{ name: "b", builtin: "msbuild", coverage: "x.xml" }] }))).toContain("coverage");
    // コミットの記録の語 (cov= files= など) と同じ key には番号を足す
    const reserved = parseVerifyConfig({ steps: [{ name: "a", key: "cov", command: "npm" }, { name: "b", key: "files", command: "npm" }] });
    expect(reserved.ok && reserved.config?.steps.map((s) => s.key)).toEqual(["cov2", "files2"]);
  });
});

const hasGit = spawnSync("git", ["--version"]).status === 0;

describe.skipIf(!hasGit)("tazuna verify の変えた行とテスト", () => {
  let output: string[];
  let savedXdg: string | undefined;
  let configHome: string;
  beforeEach(() => {
    output = [];
    const capture = (chunk: unknown): boolean => {
      output.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    savedXdg = process.env["XDG_CONFIG_HOME"];
    configHome = mkdtempSync(join(tmpdir(), "tazuna-coverage-config-"));
    process.env["XDG_CONFIG_HOME"] = configHome;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });
  const text = (): string => output.join("");

  function git(root: string, ...args: string[]): string {
    const r = spawnSync("git", args, { cwd: root });
    expect(r.status, `git ${args.join(" ")}: ${r.stderr.toString()}`).toBe(0);
    return r.stdout.toString("utf8");
  }

  /** src/calc.mjs (数量の確かめと unused の無い版) をコミットし、足した版に書き換えた所 */
  function setup(): string {
    const root = mkdtempSync(join(tmpdir(), "tazuna-coverage-"));
    git(root, "init", "-q", ".");
    git(root, "config", "user.name", "tester");
    git(root, "config", "user.email", "tester@example.com");
    git(root, "config", "commit.gpgsign", "false");
    mkdirSync(join(root, ".tazuna"));
    writeFileSync(join(root, ".tazuna", "config.json"), JSON.stringify({ clipReportOnFailure: false }));
    writeFileSync(join(root, ".gitignore"), ".tazuna/\nout/\ncoverage/\nTestResults/\n");
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "test"));
    writeFileSync(join(root, "src", "calc.mjs"), "export function total(price, qty) {\n  return Math.floor(price * qty * 1.1);\n}\n");
    writeFileSync(
      join(root, "test", "calc.test.mjs"),
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { total } from "../src/calc.mjs";\ntest("total", () => assert.equal(total(100, 2), 220));\n',
    );
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "init");
    writeFileSync(
      join(root, "src", "calc.mjs"),
      "export function total(price, qty) {\n  if (qty <= 0) {\n    throw new Error(\"qty\");\n  }\n  return Math.floor(price * qty * 1.1);\n}\n\nexport function unused(x) {\n  return x * 2;\n}\n",
    );
    return root;
  }

  function writeSteps(steps: unknown[]): void {
    mkdirSync(join(configHome, "tazuna"), { recursive: true });
    writeFileSync(join(configHome, "tazuna", "config.json"), JSON.stringify({ verify: { steps } }), "utf8");
  }

  const junit = "require('fs').mkdirSync('out',{recursive:true});require('fs').writeFileSync('out/junit.xml','<testsuite><testcase name=\"t\"/></testsuite>')";
  const options = (approve = true): VerifyOptions & { questions: string[] } => {
    const questions: string[] = [];
    return {
      confirm: async (q, purpose) => {
        questions.push(q);
        return purpose === "run" || approve;
      },
      clip: false,
      questions,
    };
  };

  it("node --test の lcov を読み、どのテストも通らなかった変えた行を人の確認に出す。テストの無い変更の印の代わりになる", async () => {
    const root = setup();
    writeSteps([
      { name: "単体テスト", key: "test", command: process.execPath, args: ["-e", junit], results: "out/junit.xml" },
      {
        name: "カバレッジ",
        key: "coverage",
        command: process.execPath,
        args: ["--test", "--experimental-test-coverage", "--test-reporter=lcov", "--test-reporter-destination=coverage/lcov.info", "test/calc.test.mjs"],
        coverage: "coverage/lcov.info",
      },
    ]);
    const o = options();
    const result = await runVerify(root, root, o);
    expect(result.kind).toBe("passed");
    const rec = latestVerifyRecord(root);
    // node 22 の lcov はテストのファイルも載せ (2 件)、node 24 からはテストのファイルを既定で外す (1 件)
    expect(rec?.coverage?.sources).toEqual([{ step: "カバレッジ", path: "coverage/lcov.info", format: "lcov", entries: expect.any(Number) }]);
    expect([1, 2]).toContain(rec?.coverage?.sources[0]?.entries);
    expect(rec?.coverage?.files).toEqual([
      {
        path: "src/calc.mjs",
        state: "measured",
        changed: 4,
        executable: 4,
        covered: 2,
        more: 0,
        uncovered: [
          { line: 3, text: 'throw new Error("qty");' },
          { line: 9, text: "return x * 2;" },
        ],
      },
    ]);
    const kinds = rec?.review?.flags.map((f) => f.kind);
    expect(kinds).toEqual(["uncovered"]);
    expect(rec?.review?.notes).toContain("テストの無い変更の印は付けていません (変えた行がテストで動いたかをカバレッジで確かめたため)");
    expect(rec?.review?.flags[0]?.approval?.by).toBe("tester");
    expect(o.questions.at(-1)).toContain("上の 1 か所を確かめましたか?");
    expect(text()).toContain("変えた行とテスト: 変えた行のうちテストで動いた行 2 / 4 (動かなかった 2 行)");
    expect(text()).toContain("● テストで動かなかった変えた行: src/calc.mjs (どのテストも通りませんでした)");
    expect(text()).toContain("    3 行: throw new Error(\"qty\");");
    expect(text()).toContain("業務ルール・場面に無い振る舞いなら");
    expect(readFileSync(join(root, result.report ?? "x"), "utf8")).toContain("## 変えた行とテスト");

    expect(verifiedTrailerFor(root, ["src/calc.mjs"])?.lines).toEqual([
      expect.stringMatching(/^Tazuna-Verified: test=1\/1 coverage=ok cov=2\/4 files=[0-9a-f]{12} report=\S+$/),
      expect.stringMatching(/^Tazuna-Approved: uncovered=1 report=\S+ by=tester$/),
    ]);
    // 同じ行なら次の検証では聞き直さない
    const again = options();
    await runVerify(root, root, again);
    expect(again.questions.some((q) => q.includes("確かめましたか"))).toBe(false);
    expect(latestVerifyRecord(root)?.review?.flags[0]?.approval?.earlier).toBe(true);
  });

  it("承認しなければ未承認のまま (Tazuna-Approved: pending uncovered=1)。手順が失敗したら測らない", async () => {
    const root = setup();
    const lcov = "SF:src/calc.mjs\\nDA:1,1\\nDA:2,1\\nDA:3,0\\nDA:5,1\\nDA:8,1\\nDA:9,0\\nend_of_record\\n";
    writeSteps([
      {
        name: "単体テスト",
        key: "test",
        command: process.execPath,
        args: ["-e", `${junit};require('fs').mkdirSync('coverage',{recursive:true});require('fs').writeFileSync('coverage/lcov.info','${lcov}')`],
        results: "out/junit.xml",
        coverage: ["coverage/lcov.info"],
      },
    ]);
    await runVerify(root, root, options(false));
    expect(verifiedTrailerFor(root, ["src/calc.mjs"])?.lines[1]).toMatch(/^Tazuna-Approved: pending uncovered=1 report=/);

    writeSteps([{ name: "単体テスト", key: "test", command: process.execPath, args: ["-e", "process.exit(1)"], coverage: "coverage/lcov.info" }]);
    await runVerify(root, root, options());
    expect(latestVerifyRecord(root)?.coverage).toBeUndefined();
  });

  it("`**` の指定: この検証で書いたものだけを読む (coverlet の TestResults/<GUID>/ の前の回のものは黙って読まない)。読めないものは理由を残す", async () => {
    const root = setup();
    mkdirSync(join(root, "TestResults", "old"), { recursive: true });
    const old = join(root, "TestResults", "old", "coverage.cobertura.xml");
    writeFileSync(old, '<coverage><packages><package><classes><class filename="src/calc.mjs"><lines><line number="3" hits="5"/></lines></class></classes></package></packages></coverage>');
    utimesSync(old, new Date("2020-01-01"), new Date("2020-01-01"));
    const xml =
      '<?xml version="1.0"?><coverage><sources><source>.</source></sources><packages><package><classes><class filename="src/calc.mjs"><lines>' +
      '<line number="1" hits="1"/><line number="2" hits="1"/><line number="3" hits="0"/><line number="5" hits="1"/><line number="8" hits="0"/><line number="9" hits="0"/>' +
      "</lines></class></classes></package></packages></coverage>";
    writeSteps([
      {
        name: "単体テスト",
        key: "test",
        command: process.execPath,
        args: [
          "-e",
          `${junit};const fs=require('fs');fs.mkdirSync('TestResults/new',{recursive:true});fs.writeFileSync('TestResults/new/coverage.cobertura.xml',${JSON.stringify(xml)});fs.writeFileSync('TestResults/new/broken.cobertura.xml','x')`,
        ],
        results: "out/junit.xml",
        coverage: ["TestResults/**/coverage.cobertura.xml", "TestResults/**/broken.cobertura.xml", "missing/lcov.info"],
      },
    ]);
    await runVerify(root, root, options());
    const c = latestVerifyRecord(root)?.coverage;
    expect(c?.sources.map((s) => [s.path, s.format])).toEqual([
      ["TestResults/new/coverage.cobertura.xml", "cobertura"],
      ["TestResults/new/broken.cobertura.xml", null],
    ]);
    expect(c?.notes).toEqual([
      "単体テスト: カバレッジのファイル TestResults/new/broken.cobertura.xml を読めませんでした (lcov・Cobertura・Clover・JaCoCo・Go の coverprofile のどれでもありません)",
      "単体テスト: カバレッジのファイル missing/lcov.info がありません",
    ]);
    expect(c?.files[0]).toMatchObject({ executable: 4, covered: 1 });
    expect(c?.files[0]?.uncovered.map((l) => l.line)).toEqual([3, 8, 9]);
  });
});
