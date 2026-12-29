import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runApply } from "../src/commands/apply.ts";
import { setHost } from "../src/infra/host.ts";
import { acquireWatchLock, peekWatchLock, releaseWatchLock, watchLockPath } from "../src/infra/watch-lock.ts";
import { Bridge } from "../vscode/src/bridge.ts";
import { Session, type SessionDeps, type State } from "../vscode/src/session.ts";
import { isLastPacked, ProjectStore } from "../vscode/src/store.ts";

const CODE = "Module Program\n    Sub Main()\n        Dim count As Integer = 1\n    End Sub\nEnd Module\n";

const changes = (from: string, to: string, title = "カウンタの初期値を変更"): string =>
  [
    "## CHANGES",
    "",
    title,
    "前提: 初期値はほかの画面で使っていない",
    "",
    "### FILE: Program.vb (replace)",
    "<<<<<<< SEARCH",
    `        Dim count As Integer = ${from}`,
    "=======",
    `        Dim count As Integer = ${to}`,
    ">>>>>>> REPLACE",
    "",
  ].join("\n");

const temp = (name: string): string => mkdtempSync(join(tmpdir(), `tazuna-vscode-${name}-`));

/** ダウンロードフォルダと、そこを見るプロジェクト */
function makeProject(downloads: string, files: Record<string, string> = {}): string {
  const dir = temp("app");
  mkdirSync(join(dir, ".git")); // ルートの境界
  mkdirSync(join(dir, ".tazuna"));
  writeFileSync(join(dir, ".tazuna", "config.json"), JSON.stringify({ downloadsDir: downloads }));
  const all = {
    "App.vbproj": '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
    "Program.vb": CODE,
    ...files,
  };
  for (const [path, content] of Object.entries(all)) writeFileSync(join(dir, path), content);
  return dir;
}

describe("VS Code 拡張: 1 つの窓の動き (vscode/src/session.ts)", () => {
  let downloads: string;
  let lockDir: string;
  let store: ProjectStore;
  let copied: string[];
  let logged: string;
  const sessions: Session[] = [];

  beforeEach(() => {
    downloads = temp("dl");
    lockDir = temp("lock");
    store = new ProjectStore(join(temp("store"), "projects.json"));
    copied = [];
    logged = "";
  });
  afterEach(() => {
    for (const s of sessions.splice(0)) s.dispose();
    setHost(null);
  });

  function newSession(over: Partial<SessionDeps> = {}, confirmLoss = async (): Promise<boolean> => true): Session {
    const bridge = new Bridge({
      log: (text) => void (logged += text),
      copy: async (text) => void copied.push(text),
      confirmLoss,
    });
    setHost(bridge);
    const session = new Session({
      bridge,
      unsavedFiles: () => [],
      save: async () => true,
      chooseTarget: async () => undefined,
      knownProjects: () => store.list(),
      remember: (project, root, packedAt) => store.remember(project, root, packedAt),
      autoApply: () => true,
      onChange: () => {},
      lockDir,
      tidyDelayMs: 0,
      yieldMs: 0,
      paintMs: 0,
      ...over,
    });
    sessions.push(session);
    return session;
  }

  const expectMode = <M extends State["mode"]>(session: Session, mode: M): State & { mode: M } => {
    expect(session.state.mode, JSON.stringify(session.state) + logged).toBe(mode);
    return session.state as State & { mode: M };
  };

  /** ダウンロードが届いてから当てるまで (同じ様子を 2 回見てから渡す) */
  const settle = async (session: Session): Promise<void> => {
    await session.tick();
    await session.tick();
  };

  /** パックを作った時刻を前へずらす (同じ秒に作ったものの前後をはっきりさせる) */
  const ageBy = (path: string, ms: number): void => {
    const at = new Date(statSync(path).mtimeMs - ms);
    utimesSync(path, at, at);
  };

  it("パックを作る → 届いたら当てる → 元に戻す", async () => {
    const dir = makeProject(downloads);
    const session = newSession();
    await session.open({ folder: dir });
    expect(expectMode(session, "ready").last).toBeNull();

    await session.pack();
    const waiting = expectMode(session, "waiting");
    expect(waiting.copied).toBe(true);
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain("Dim count As Integer = 1");
    expect(store.list().map((k) => k.folder)).toEqual([dir]);

    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    const { change } = expectMode(session, "applied");
    expect(change.title).toBe("カウンタの初期値を変更");
    expect(change.decisions).toEqual(["初期値はほかの画面で使っていない"]);
    expect(change.files).toEqual([{ path: "Program.vb", op: "replace", label: "", isDoc: false, added: 1, removed: 1 }]);
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toContain("= 100");
    expect(readdirSync(downloads)).toEqual([]);

    await session.undo();
    expectMode(session, "ready");
    expect(session.note).toBe("元に戻しました");
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
  });

  it("当てられなければレポートをコピーし、直した changes.md をそのまま当てる", async () => {
    const dir = makeProject(downloads);
    const session = newSession();
    await session.open({ folder: dir });
    await session.pack();
    writeFileSync(join(downloads, "changes.md"), changes("7", "100"));
    await settle(session);
    const failed = expectMode(session, "failed");
    expect(failed.files).toEqual([{ path: "Program.vb", count: 1 }]);
    expect(failed.copied).toBe(true);
    expect(copied.at(-1)).toBe(failed.report);
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);

    await session.copyAgain();
    expect(copied.at(-1)).toBe(failed.report);
    expectMode(session, "failed");

    // 当てなかったものはダウンロードフォルダから移る
    await session.tick();
    expect(readdirSync(downloads)).toEqual([]);
    expect(readdirSync(join(dir, ".tazuna", "unapplied"))).toHaveLength(1);

    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    expectMode(session, "applied");
  });

  it("クリップボードに入れられなかったら、コピー済みとは出さない", async () => {
    const dir = makeProject(downloads);
    const bridge = new Bridge({
      log: () => {},
      copy: async () => Promise.reject(new Error("使えません")),
      confirmLoss: async () => true,
    });
    const session = newSession({ bridge });
    setHost(bridge);
    await session.open({ folder: dir });
    await session.pack();
    expect(expectMode(session, "waiting").copied).toBe(false);
  });

  it("「届いたら自動で当てる」がオフなら、ボタンを押すまで当てない", async () => {
    const dir = makeProject(downloads);
    const session = newSession({ autoApply: () => false });
    await session.open({ folder: dir });
    await session.pack();
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    const arrived = expectMode(session, "arrived");
    expect(arrived).toMatchObject({ reason: "manual", title: "カウンタの初期値を変更", targets: ["Program.vb"] });
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
    await session.applyArrived();
    expectMode(session, "applied");
  });

  it("保存していない変更のあるファイルは、保存してから当てる", async () => {
    const dir = makeProject(downloads);
    let dirty = [join(dir, "Program.vb")];
    const saved: string[] = [];
    const session = newSession({
      unsavedFiles: () => dirty,
      save: async (paths) => {
        saved.push(...paths);
        dirty = [];
        return true;
      },
    });
    await session.open({ folder: dir });
    await session.pack();
    expect(expectMode(session, "waiting").unsaved).toEqual([join(dir, "Program.vb")]);
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    expect(expectMode(session, "arrived").reason).toBe("unsaved");
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
    await session.applyArrived({ save: true });
    expect(saved).toEqual([join(dir, "Program.vb")]);
    expectMode(session, "applied");
  });

  it("前からあった changes.md は当てず、直近のものだけ当てるか聞く", async () => {
    const dir = makeProject(downloads);
    const first = newSession();
    await first.open({ folder: dir });
    await first.pack();
    first.dispose();
    ageBy(join(dir, "repomix-output.xml"), 60_000);
    ageBy(join(dir, "repomix-output.prompt.md"), 60_000);
    store.remember({ folder: dir }, dir, statSync(join(dir, "repomix-output.xml")).mtimeMs);
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));

    // VS Code を開き直した
    const second = newSession();
    await second.open({ folder: dir });
    expect(expectMode(second, "arrived").reason).toBe("earlier");
    await settle(second);
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
    await second.applyArrived();
    expectMode(second, "applied");

    // もう一度開き直しても、当てた変更の続きから
    second.dispose();
    const third = newSession();
    await third.open({ folder: dir });
    expect(expectMode(third, "applied").change.title).toBe("カウンタの初期値を変更");
  });

  it("2 つの窓では、後からパックを作った方だけが当てる", async () => {
    const a = makeProject(downloads);
    const b = makeProject(downloads);
    const inA = newSession({ yieldMs: 60_000 });
    await inA.open({ folder: a });
    await inA.pack();
    ageBy(join(a, "repomix-output.xml"), 5_000);
    store.remember({ folder: a }, a, statSync(join(a, "repomix-output.xml")).mtimeMs);
    const inB = newSession();
    await inB.open({ folder: b });
    await inB.pack();
    await inA.tick();
    expect(inA.waitingElsewhere).toBe(b.split("/").at(-1));

    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await inA.tick();
    await inB.tick();
    await inA.tick();
    await inB.tick();
    expectMode(inB, "applied");
    expect(readFileSync(join(a, "Program.vb"), "utf8")).toBe(CODE);
    expect(readFileSync(join(b, "Program.vb"), "utf8")).toContain("= 100");
    await inA.tick();
    expectMode(inA, "waiting");
  });

  it("最後にパックを作ったプロジェクトの窓が無いとき、ほかの窓は当てずに聞く", async () => {
    const a = makeProject(downloads);
    const b = makeProject(downloads);
    const inA = newSession();
    await inA.open({ folder: a });
    await inA.pack();
    ageBy(join(a, "repomix-output.xml"), 5_000);
    store.remember({ folder: a }, a, statSync(join(a, "repomix-output.xml")).mtimeMs);
    const inB = newSession();
    await inB.open({ folder: b });
    await inB.pack();
    inB.dispose(); // B の窓を閉じた

    await inA.tick();
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(inA);
    await inA.tick();
    expect(expectMode(inA, "arrived").reason).toBe("elsewhere");
    expect(readFileSync(join(a, "Program.vb"), "utf8")).toBe(CODE);
  });

  it("ターミナルの tazuna watch が動いていれば任せ、パックを作ったら引き取る", async () => {
    const dir = makeProject(downloads);
    const session = newSession({ yieldMs: 60_000 });
    const lockPath = watchLockPath(downloads, lockDir);
    const terminal = acquireWatchLock(lockPath, { pid: process.ppid, root: dir, startedAt: new Date().toISOString() }).lock;
    await session.open({ folder: dir });
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
    unlinkSync(join(downloads, "changes.md"));

    await session.pack();
    expect(peekWatchLock(lockPath)?.pid).toBe(process.pid);
    releaseWatchLock(terminal); // 合言葉が違うので消さない
    expect(peekWatchLock(lockPath)?.pid).toBe(process.pid);
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    expectMode(session, "applied");
    session.dispose();
    expect(existsSync(lockPath)).toBe(false);
  });

  it("ターミナルの tazuna で当てた変更も、画面に出る", async () => {
    const dir = makeProject(downloads);
    const session = newSession();
    await session.open({ folder: dir });
    await session.pack();
    const file = join(temp("other"), "x.md");
    writeFileSync(file, changes("1", "100"));
    await runApply([file, "--root", dir, "--yes"]);
    await session.tick();
    expectMode(session, "applied");
  });

  it("同じ changes.md は止め、押したときだけもう一度当てる", async () => {
    const dir = makeProject(downloads);
    const session = newSession({ tidyDelayMs: 60_000 });
    await session.open({ folder: dir });
    await session.pack();
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    writeFileSync(join(dir, "Program.vb"), CODE); // git で戻した
    writeFileSync(join(downloads, "changes (1).md"), changes("1", "100"));
    await settle(session);
    expect(expectMode(session, "stopped").why).toBe("duplicate");
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
    await session.applyArrived({ force: true });
    expectMode(session, "applied");
  });

  it("別のプロジェクトの changes.md は当てずに残す", async () => {
    const dir = makeProject(downloads);
    rmSync(join(dir, ".git"), { recursive: true });
    execFileSync("git", ["init", "-q", dir]);
    const session = newSession();
    await session.open({ folder: dir });
    await session.pack();
    writeFileSync(join(downloads, "changes.md"), changes("1", "2").replace("Program.vb", "Other/Form9.vb"));
    await settle(session);
    expect(expectMode(session, "stopped").why).toBe("other-repo");
    expect(existsSync(join(downloads, "changes.md"))).toBe(true);
    expect(copied).toHaveLength(1); // パックの分だけ。レポートで上書きしない
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
  });

  it("手直しのあるファイルを戻すときだけ確かめ、やめたら何も変えない", async () => {
    const dir = makeProject(downloads);
    const asked: (readonly string[])[] = [];
    let answer = false;
    const session = newSession();
    const bridge = new Bridge({
      log: () => {},
      copy: async () => {},
      confirmLoss: async (files) => {
        asked.push(files);
        return answer;
      },
    });
    const own = newSession({ bridge });
    setHost(bridge);
    session.dispose();
    await own.open({ folder: dir });
    await own.pack();
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(own);
    const edited = `${readFileSync(join(dir, "Program.vb"), "utf8")}' 手直し\n`;
    writeFileSync(join(dir, "Program.vb"), edited);
    await own.undo();
    expect(asked).toEqual([["Program.vb"]]);
    expectMode(own, "applied");
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(edited);
    answer = true;
    await own.undo();
    expectMode(own, "ready");
    expect(readFileSync(join(dir, "Program.vb"), "utf8")).toBe(CODE);
  });

  it("保存していない手直しのあるファイルを戻すとき、確かめるのは 1 回だけ", async () => {
    const dir = makeProject(downloads);
    const file = join(dir, "Program.vb");
    const asked: (readonly string[])[] = [];
    const bridge = new Bridge({
      log: () => {},
      copy: async () => {},
      confirmLoss: async (files) => {
        asked.push(files);
        return true;
      },
    });
    let dirty: string[] = [];
    const session = newSession({
      bridge,
      unsavedFiles: () => dirty,
      save: async () => {
        writeFileSync(file, `${readFileSync(file, "utf8")}' 手直し\n`);
        dirty = [];
        return true;
      },
    });
    setHost(bridge);
    await session.open({ folder: dir });
    await session.pack();
    writeFileSync(join(downloads, "changes.md"), changes("1", "100"));
    await settle(session);
    dirty = [file];
    await session.undo();
    expect(asked).toEqual([["Program.vb"]]);
    expect(readFileSync(file, "utf8")).toBe(CODE);
  });

  it("ソリューションが複数あれば選んでもらい、次からは聞かない", async () => {
    const sln = "Microsoft Visual Studio Solution File, Format Version 12.00\n" +
      'Project("{F184B08F-C81C-45F6-A57F-5ABD9991F28F}") = "App", "App.vbproj", "{A1111111-1111-1111-1111-111111111111}"\nEndProject\n';
    const dir = makeProject(downloads, { "A.sln": sln, "B.sln": sln });
    const asked: string[][] = [];
    const session = newSession({
      chooseTarget: async (_project, candidates) => {
        asked.push([...candidates]);
        return candidates[1];
      },
    });
    await session.open({ folder: dir });
    await session.pack();
    expectMode(session, "waiting");
    expect(asked).toEqual([[join(dir, "A.sln"), join(dir, "B.sln")]]);
    expect(store.list()[0]?.target).toBe(join(dir, "B.sln"));
    await session.pack();
    expect(asked).toHaveLength(1);
  });

  it("はじめてのフォルダーでは設定を作るところから", async () => {
    const dir = makeProject(downloads);
    const plain = temp("plain");
    for (const name of ["App.vbproj", "Program.vb"]) writeFileSync(join(plain, name), readFileSync(join(dir, name)));
    mkdirSync(join(plain, ".git"));
    const session = newSession();
    await session.open({ folder: plain });
    expect(expectMode(session, "setup").canPack).toBe(true);
    await session.setup();
    expectMode(session, "ready");
    expect(existsSync(join(plain, "tazuna.config.json"))).toBe(true);
  });

  it("設定を読めなければ理由を出し、直した後に続けられる", async () => {
    const dir = makeProject(downloads);
    const config = join(dir, ".tazuna", "config.json");
    const good = readFileSync(config, "utf8");
    writeFileSync(config, "{ こわれている");
    const session = newSession();
    await session.open({ folder: dir });
    expect(expectMode(session, "trouble").what).toBe("config");
    await session.tick();
    writeFileSync(config, good);
    await session.pack();
    expectMode(session, "waiting");
  });
});

describe("使ったことのあるプロジェクト (vscode/src/store.ts)", () => {
  it("新しく使ったものを先にして覚え、壊れたファイルは無いものとして扱う", () => {
    const path = join(temp("store"), "deep", "projects.json");
    const store = new ProjectStore(path);
    expect(store.list()).toEqual([]);
    store.remember({ folder: "/a" }, "/a", 10);
    store.remember({ folder: "/b", target: "/b/B.sln" }, "/b", 20);
    store.remember({ folder: "/a" }, "/a", null);
    expect(store.list()).toEqual([
      { folder: "/a", root: "/a", packedAt: 10 },
      { folder: "/b", target: "/b/B.sln", root: "/b", packedAt: 20 },
    ]);
    store.forget("/a");
    expect(store.list().map((k) => k.folder)).toEqual(["/b"]);
    writeFileSync(path, '[{"folder": 1}, null, 3]');
    expect(store.list()).toEqual([]);
  });

  it("いちばん後にパックを作ったプロジェクトを決める", () => {
    const known = [
      { folder: "/a", root: "/a", packedAt: 10 },
      { folder: "/b", root: "/b", packedAt: 20 },
      { folder: "/c", root: "/c", packedAt: null },
    ];
    expect(isLastPacked("/b", 20, known)).toBe(true);
    expect(isLastPacked("/a", 10, known)).toBe(false);
    expect(isLastPacked("/a", 30, known)).toBe(true); // ターミナルで作り直した
    expect(isLastPacked("/c", null, known)).toBe(false);
  });
});
