/**
 * tazuna migrate (0.40.0): 旧名 (slnmix / petari) のファイルを tazuna の名前にそろえる。
 * 既定は確認だけ、--yes で変える。置き換えなくても旧名のまま動くこと (tests/legacy-name.test.ts) は変えない。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_TEXT } from "../src/assets/protocol.ts";
import { migrateCommand } from "../src/commands/migrate.ts";
import { addStateDirectoryToGitignore, findLegacyMentions, suggestTazunaCommand } from "../src/core/migrate.ts";
import { loadConfig } from "../src/infra/config.ts";

const tempDir = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));
const hasGit = spawnSync("git", ["--version"]).status === 0;

describe("addStateDirectoryToGitignore", () => {
  it("旧名の状態ディレクトリの行の後に新しい名前の行を足し、旧名の行・改行コード・ほかの行は変えない", () => {
    const result = addStateDirectoryToGitignore("bin/\r\n.petari/\r\nobj/\r\n");
    expect(result).toEqual({ text: "bin/\r\n.petari/\r\n.tazuna/\r\nobj/\r\n", line: 2, before: ".petari/", added: ".tazuna/" });
  });

  it("先頭の / や **/・末尾の / の有無は旧名の行に合わせ、最後の行に改行が無ければファイルの改行コードで足す", () => {
    expect(addStateDirectoryToGitignore("/.petari")?.text).toBe("/.petari\n/.tazuna");
    expect(addStateDirectoryToGitignore("**/.petari/\n")?.text).toBe("**/.petari/\n**/.tazuna/\n");
    expect(addStateDirectoryToGitignore("a\r\n  .petari  ")?.text).toBe("a\r\n  .petari  \r\n.tazuna");
  });

  it("新しい名前の行がすでにある・旧名の行が無いなら null。似た名前・否定・コメントは旧名の行とみなさない", () => {
    expect(addStateDirectoryToGitignore(".petari/\n/.tazuna\n")).toBeNull();
    expect(addStateDirectoryToGitignore("bin/\n")).toBeNull();
    expect(addStateDirectoryToGitignore(".petari-old/\n# .petari/\n!.petari/\n.petari/history\n")).toBeNull();
    expect(addStateDirectoryToGitignore("")).toBeNull();
  });
});

describe("findLegacyMentions", () => {
  it("npx slnmix / npx petari を、互換パッケージと同じ読み替えで知らせる", () => {
    expect(suggestTazunaCommand("slnmix", undefined)).toBe("tazuna pack");
    expect(suggestTazunaCommand("slnmix", "build")).toBe("tazuna build");
    expect(suggestTazunaCommand("slnmix", "--task")).toBe("tazuna pack --task");
    expect(suggestTazunaCommand("petari", "watch")).toBe("tazuna watch");
    expect(suggestTazunaCommand("petari", undefined)).toBe("tazuna");
    expect(findLegacyMentions("docs/README.md", "まず `npx slnmix init`、次に npx -y petari watch\nnpx slnmix.config は別\n")).toEqual([
      { line: 1, found: "npx slnmix init", suggestion: "npx tazuna init" },
      { line: 1, found: "npx -y petari watch", suggestion: "npx tazuna watch" },
    ]);
  });

  it("package.json の scripts の値の中のコマンドと依存のキー (名前・説明・bin は見ない)", () => {
    const pkg = [
      "{",
      '  "name": "petari",',
      '  "description": "slnmix の後継",',
      '  "bin": { "petari": "./cli.js" },',
      '  "scripts": {',
      '    "pack": "slnmix --stdout",',
      '    "apply": "tsc && petari watch",',
      '    "both": "npx slnmix",',
      '    "test": "vitest"',
      "  },",
      '  "devDependencies": { "x": "1", "petari": "^0.14.0" },',
      '  "dependencies": {',
      '    "slnmix": "^0.22.0"',
      "  }",
      "}",
    ].join("\n");
    expect(findLegacyMentions("package.json", pkg)).toEqual([
      { line: 6, found: '"pack": "slnmix --stdout"', suggestion: "tazuna pack --stdout" },
      { line: 7, found: '"apply": "tsc && petari watch"', suggestion: "tazuna watch" },
      { line: 8, found: "npx slnmix", suggestion: "npx tazuna pack" },
      { line: 11, found: '"petari": "^0.14.0"', suggestion: '"tazuna" に替えて npm install (lockfile も更新)' },
      { line: 13, found: '"slnmix": "^0.22.0"', suggestion: '"tazuna" に替えて npm install (lockfile も更新)' },
    ]);
  });

  it("DB の道具の旧名 ashiato (@tazuna/db・コマンド tazuna-db に改名) の呼び出し・依存・import", () => {
    expect(suggestTazunaCommand("ashiato", "verify")).toBe("tazuna-db verify");
    expect(suggestTazunaCommand("ashiato", undefined)).toBe("tazuna-db");
    expect(findLegacyMentions("docs/db.md", "npx ashiato schema --data と npx -y ashiato query checks/a.sql。ashiato は旧名\n")).toEqual([
      { line: 1, found: "npx ashiato schema", suggestion: "npx tazuna-db schema" },
      { line: 1, found: "npx -y ashiato query", suggestion: "npx tazuna-db query" },
    ]);
    const pkg = ['{', '  "scripts": { "db": "ashiato verify checks/a.verify.md" },', '  "devDependencies": { "ashiato": "^0.3.0" }', "}"].join("\n");
    expect(findLegacyMentions("package.json", pkg)).toEqual([
      { line: 2, found: '"db": "ashiato verify checks/a.verify.md"', suggestion: "tazuna-db verify" },
      { line: 3, found: '"ashiato": "^0.3.0"', suggestion: '"@tazuna/db" に替えて npm install (lockfile と import も更新)' },
    ]);
    const code = [
      'import ashiato from "ashiato/vite";',
      "import { test } from 'ashiato/playwright';",
      'const { watchDb } = require("ashiato");',
      'const ashiatoName = "ashiato";',
      'import x from "ashiato-extra";',
    ].join("\n");
    expect(findLegacyMentions("vite.config.ts", code)).toEqual([
      { line: 1, found: 'from "ashiato/vite"', suggestion: '"@tazuna/db/vite"' },
      { line: 2, found: "from 'ashiato/playwright'", suggestion: "'@tazuna/db/playwright'" },
      { line: 3, found: 'require("ashiato"', suggestion: '"@tazuna/db"' },
    ]);
    // 文書の中の import の例は知らせない (コードのファイルだけ)
    expect(findLegacyMentions("README.md", 'import ashiato from "ashiato/vite";\n')).toEqual([]);
  });

  it("slnmix.config.json の名前はスクリプト・設定でだけ知らせる (文書の説明は見ない)", () => {
    expect(findLegacyMentions("tools/pack.ps1", "Copy-Item slnmix.config.json backup\n")).toEqual([
      { line: 1, found: "slnmix.config.json", suggestion: "tazuna.config.json" },
    ]);
    expect(findLegacyMentions("docs/setup.md", "slnmix.config.json は旧名です\n")).toEqual([]);
  });
});

describe("tazuna migrate", () => {
  let printed: string[] = [];
  const savedXdg = process.env["XDG_CONFIG_HOME"];
  let configHome = "";

  beforeEach(() => {
    printed = [];
    const capture = (chunk: string | Uint8Array): boolean => {
      printed.push(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, "write").mockImplementation(capture);
    vi.spyOn(process.stderr, "write").mockImplementation(capture);
    configHome = tempDir("tazuna-migrate-xdg-");
    process.env["XDG_CONFIG_HOME"] = configHome;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (savedXdg === undefined) delete process.env["XDG_CONFIG_HOME"];
    else process.env["XDG_CONFIG_HOME"] = savedXdg;
  });
  const text = (): string => printed.join("");

  /** slnmix + petari で使っていたリポジトリ (slnmix.config.json・.petari/ と履歴・.gitignore・旧 init の protocol.md) */
  const legacyRepo = (): string => {
    const dir = tempDir("tazuna-migrate-");
    if (hasGit) spawnSync("git", ["init", "-q"], { cwd: dir });
    else mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, "slnmix.config.json"), '{ "kind": "generic", "extraRoots": [] }\n');
    mkdirSync(join(dir, ".petari", "history", "2026-10-01_100000"), { recursive: true });
    writeFileSync(join(dir, ".petari", "history", "2026-10-01_100000", "manifest.json"), "{}");
    writeFileSync(join(dir, ".petari", "config.json"), JSON.stringify({ clipReportOnFailure: false, historyLimit: 7 }));
    writeFileSync(join(dir, ".gitignore"), "bin/\r\n.petari/\r\nrepomix-output.xml\r\n");
    // 旧 init が書いた v4 (1 行目だけ旧名。本文は v5 と同じ) は手を加えていなければ内蔵の過去の版
    writeFileSync(join(dir, "protocol.md"), PROTOCOL_TEXT);
    return dir;
  };

  it("既定は確認だけ: 変えるものを出し、何も変えない", async () => {
    const dir = legacyRepo();
    expect(await migrateCommand(["--root", dir])).toBe(0);
    expect(text()).toContain("変えるもの (4 件):");
    expect(text()).toContain("1. 設定ファイル: slnmix.config.json → tazuna.config.json");
    expect(text()).toContain("2. .gitignore: 2 行目の .petari/ の後に .tazuna/ を足す");
    expect(text()).toContain("3. 状態ディレクトリ: .petari/ → .tazuna/");
    expect(text()).toContain("4. protocol.md: 手を加えていない規約文 (v");
    expect(text()).toContain("ほかの PC でも、git pull の後に tazuna migrate --yes");
    expect(text()).toContain("変えないもの: 設計書の状態行の形 (<!-- slnmix design: ... -->)");
    expect(text()).toContain("tazuna migrate --yes");
    expect(existsSync(join(dir, "slnmix.config.json"))).toBe(true);
    expect(existsSync(join(dir, ".petari"))).toBe(true);
    expect(existsSync(join(dir, "protocol.md"))).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("bin/\r\n.petari/\r\nrepomix-output.xml\r\n");
  });

  it("--yes で置き換え、履歴と PC ごとの設定は新しい名前の場所から読まれる。2 回目は何もしない", async () => {
    const dir = legacyRepo();
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(text()).toContain("置き換えました (4 件)");
    expect(existsSync(join(dir, "slnmix.config.json"))).toBe(false);
    expect(readFileSync(join(dir, "tazuna.config.json"), "utf8")).toBe('{ "kind": "generic", "extraRoots": [] }\n');
    expect(existsSync(join(dir, ".petari"))).toBe(false);
    expect(readdirSync(join(dir, ".tazuna", "history"))).toEqual(["2026-10-01_100000"]);
    expect(loadConfig(dir).historyLimit).toBe(7);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("bin/\r\n.petari/\r\n.tazuna/\r\nrepomix-output.xml\r\n");
    expect(existsSync(join(dir, "protocol.md"))).toBe(false);

    printed = [];
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(text()).toContain("置き換えるものはありません");
  });

  it("手を加えた protocol.md と procedure.md は残して知らせる", async () => {
    const dir = legacyRepo();
    writeFileSync(join(dir, "protocol.md"), `${PROTOCOL_TEXT}\n独自の決まり\n`);
    writeFileSync(join(dir, "procedure.md"), "独自の手順\n");
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(existsSync(join(dir, "protocol.md"))).toBe(true);
    expect(existsSync(join(dir, "procedure.md"))).toBe(true);
    expect(text()).toContain("protocol.md は手を加えてあるので残します");
    expect(text()).toContain("procedure.md は内蔵の手順文の代わりに使われるため");
  });

  it("新旧の両方があるものは変えずに知らせる (.gitignore には新しい名前の行を足す。BOM はそのまま)", async () => {
    const dir = legacyRepo();
    writeFileSync(join(dir, "tazuna.config.json"), "{}\n");
    mkdirSync(join(dir, ".tazuna"));
    writeFileSync(join(dir, ".gitignore"), "\uFEFF.petari/\n");
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(existsSync(join(dir, "slnmix.config.json"))).toBe(true);
    expect(existsSync(join(dir, ".petari"))).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("\uFEFF.petari/\n.tazuna/\n");
    expect(text()).toContain("slnmix.config.json と tazuna.config.json が両方あります");
    expect(text()).toContain(".petari/ と .tazuna/ が両方あります");
    expect(text()).toContain("置き換えました (2 件)");
  });

  it.skipIf(process.platform === "win32")("PC ごとの設定の petari/config.json を tazuna/config.json に移す (新しい方があれば知らせるだけ)", async () => {
    const dir = legacyRepo();
    mkdirSync(join(configHome, "petari"));
    writeFileSync(join(configHome, "petari", "config.json"), '{ "verify": { "steps": [] } }\n');
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(readFileSync(join(configHome, "tazuna", "config.json"), "utf8")).toBe('{ "verify": { "steps": [] } }\n');
    expect(existsSync(join(configHome, "petari"))).toBe(false);

    mkdirSync(join(configHome, "petari"));
    writeFileSync(join(configHome, "petari", "config.json"), "{}\n");
    printed = [];
    expect(await migrateCommand(["--root", dir])).toBe(0);
    expect(text()).toContain("旧名の");
    expect(text()).toContain("使われていません");
    expect(text()).toContain("置き換えるものはありません");
  });

  it.skipIf(!hasGit)("git の一覧のスクリプト・設定・文書に残る旧コマンドを知らせる (書き換えない)", async () => {
    const dir = legacyRepo();
    mkdirSync(join(dir, "docs"));
    const readme = "# 使い方\n\n`npx slnmix --task 依頼` でパックを作る\n";
    writeFileSync(join(dir, "docs", "README.md"), readme);
    writeFileSync(join(dir, "package.json"), '{\n  "scripts": { "pack": "slnmix" }\n}\n');
    expect(await migrateCommand(["--root", dir, "--yes"])).toBe(0);
    expect(text()).toContain("旧名が残っています: docs/README.md 3 行目: npx slnmix --task → npx tazuna pack --task");
    expect(text()).toContain('旧名が残っています: package.json 2 行目: "pack": "slnmix" → tazuna pack');
    expect(readFileSync(join(dir, "docs", "README.md"), "utf8")).toBe(readme);
  });

  it("0.42.0 までの開発の流れで完了した設計書の状態行を status=done にそろえる (状態行の行だけ。Shift_JIS・CRLF はそのまま)", async () => {
    const dir = tempDir("tazuna-migrate-flow-");
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, "tazuna.config.json"), '{ "docs": true, "flow": { "strictness": "記録" } }\n');
    mkdirSync(join(dir, "docs", "design"), { recursive: true });
    const sjis = (text: string): Buffer => {
      // 「受注入力」の 4 文字と ASCII だけの Shift_JIS (テストのために手で組む)
      const table: Record<string, number[]> = { 受: [0x8e, 0xf3], 注: [0x92, 0x8d], 入: [0x93, 0xfc], 力: [0x97, 0xcd] };
      return Buffer.from([...text].flatMap((c) => table[c] ?? [...Buffer.from(c, "latin1")]));
    };
    const doneRaw = sjis("<!-- slnmix design: status=ready blocking=0 deferred=1 -->\r\n# 受注入力\r\n\r\n入力\r\n");
    writeFileSync(join(dir, "docs", "design", "a.md"), doneRaw);
    writeFileSync(join(dir, "docs", "design", "b.md"), "# 状態行なし\n\n本文\n");
    writeFileSync(join(dir, "docs", "design", "c.md"), "<!-- slnmix design: status=ready blocking=0 deferred=0 -->\n# 実装まで\n");
    writeFileSync(join(dir, "docs", "design", "d.md"), "<!-- slnmix design: status=draft blocking=1 deferred=0 -->\n# 開き直した\n");
    const stage = { approvedAt: "2026-12-05T00:00:00Z", by: "u", premise: "a".repeat(64), tests: "a".repeat(64), report: null, ok: true, issues: 0 };
    const blank = { premise: null, history: [], tests: null, testsHistory: [], implemented: null, done: null };
    mkdirSync(join(dir, ".tazuna"));
    writeFileSync(
      join(dir, ".tazuna", "flow.json"),
      JSON.stringify({
        format: 1,
        designs: {
          "docs/design/a.md": { ...blank, implemented: stage, done: stage },
          "docs/design/b.md": { ...blank, done: stage },
          "docs/design/c.md": { ...blank, implemented: stage },
          "docs/design/d.md": { ...blank, done: stage },
        },
        session: null,
      }),
    );
    expect(await migrateCommand(["--root", dir])).toBe(0);
    expect(text()).toContain("変えるもの (2 件):");
    expect(text()).toContain("設計書: docs/design/a.md の状態行を status=done に");
    expect(text()).toContain("設計書: docs/design/b.md の状態行を status=done に");
    expect(text()).toContain("docs/design/c.md は前の版の流れで実装まで済み、仕様書への記録の手前です");
    expect(text()).toContain("設定ファイルの flow (開発の流れの厳しさ) は 0.43.0 から使いません");
    expect(readFileSync(join(dir, "docs", "design", "a.md"))).toEqual(doneRaw);

    printed = [];
    const code = await migrateCommand(["--root", dir, "--yes"]);
    expect(text()).toContain("置き換えました (2 件)");
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "docs", "design", "a.md"))).toEqual(
      Buffer.concat([Buffer.from("<!-- slnmix design: status=done blocking=0 deferred=1 -->"), doneRaw.subarray(doneRaw.indexOf(0x0d))]),
    );
    expect(readFileSync(join(dir, "docs", "design", "b.md"), "utf8")).toBe(
      "<!-- slnmix design: status=done blocking=0 deferred=0 -->\n# 状態行なし\n\n本文\n",
    );
    expect(readFileSync(join(dir, "docs", "design", "c.md"), "utf8")).toContain("status=ready");
    expect(readFileSync(join(dir, "docs", "design", "d.md"), "utf8")).toContain("status=draft");
    // flow.json は消さない。そろえた後はもう変えるものが無い
    expect(existsSync(join(dir, ".tazuna", "flow.json"))).toBe(true);
    printed = [];
    expect(await migrateCommand(["--root", dir])).toBe(0);
    expect(text()).toContain("置き換えるものはありません");
  });

  it("旧名のものが何も無ければ、置き換えるものはないと出す", async () => {
    const dir = tempDir("tazuna-migrate-new-");
    mkdirSync(join(dir, ".git"));
    expect(await migrateCommand(["--root", dir])).toBe(0);
    expect(text()).toContain("置き換えるものはありません (tazuna の名前になっています)");
  });
});
