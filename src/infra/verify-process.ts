/**
 * tazuna verify の手順のコマンドを起動する (v0.30.0)。
 *
 * - 配列の引数で起動し、シェルを通さない (CLAUDE.md の「子プロセスは常に配列引数」)
 * - 標準入力は渡さない (watch の画面のコマンドを読む標準入力と取り合わないため。テストは入力を待たない)
 * - 出力は行ごとに読み、制御文字を除いてから画面に出す (AI の書いたテストの出力でも端末を操作させない)。
 *   行は UTF-8 として読めなければ Shift_JIS (日本語の Windows のコンソールの文字コード) として読む
 * - Windows の .cmd (npm・npx・pnpm の入口) は、シェルを通さずには起動できない (Node の CVE-2024-27980 の対策で
 *   EINVAL になる) ため、node.exe で中の JS を直接起動する (resolveStepCommand)
 */
import { spawn, spawnSync } from "node:child_process";
import { win32 } from "node:path";
import { decodeShiftJis } from "../core/encoding.ts";

export interface CommandResolveDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** tazuna を動かしている node の場所 (process.execPath) */
  execPath: string;
  isFile(path: string): boolean;
  readText(path: string): string | undefined;
}

export type ResolvedCommand =
  | { ok: true; file: string; prefixArgs: string[]; via: string | null }
  | { ok: false; message: string };

/** 環境変数を大文字小文字を区別せずに読む (Windows の Path / PATH) */
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? undefined : env[key];
}

/** npm の cmd-shim が書く .cmd の中の JS のパス ("%dp0%\node_modules\pnpm\bin\pnpm.cjs") */
const SHIM_JS = /"%~?dp0%?\\([^"%*?<>|\r\n]+?\.[cm]?js)"/i;

/**
 * 手順の command を、起動するファイルと前に足す引数にする。Windows 以外はコマンド名をそのまま使う (OS が PATH から探す)
 */
export function resolveStepCommand(command: string, deps: CommandResolveDeps): ResolvedCommand {
  if (deps.platform !== "win32") {
    if (command.startsWith("/") && !deps.isFile(command)) return { ok: false, message: `${command} が見つかりません` };
    return { ok: true, file: command, prefixArgs: [], via: null };
  }
  const p = win32;
  const exts = (envValue(deps.env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith("."));
  // 拡張子が PATHEXT のどれかなら、その名前のまま (vstest.console のような名前の「.console」は拡張子とみなさない)
  const hasExt = exts.includes(p.extname(command).toLowerCase());
  const variants = (base: string): string[] => (hasExt ? [base] : exts.map((e) => base + e));
  let candidates: string[];
  if (/^[A-Za-z]:[\\/]/.test(command)) {
    candidates = variants(command);
  } else {
    const dirs = (envValue(deps.env, "PATH") ?? "").split(";").filter((d) => d.trim() !== "");
    candidates = dirs.flatMap((d) => variants(p.join(d.replace(/^"|"$/g, ""), command)));
  }
  const found = candidates.find((c) => deps.isFile(c));
  if (found === undefined) return { ok: false, message: `${command} が見つかりません (PATH を確かめるか、絶対パスで指定してください)` };
  const ext = p.extname(found).toLowerCase();
  if (ext === ".exe" || ext === ".com") return { ok: true, file: found, prefixArgs: [], via: null };
  if (ext !== ".cmd" && ext !== ".bat") {
    return { ok: false, message: `${found} は起動できない種類のファイルです (.exe か、npm の入口の .cmd を指定してください)` };
  }
  const name = p.basename(found, p.extname(found)).toLowerCase();
  // npm と npx は Node に付いてくる (.cmd は cmd-shim ではない)
  if (name === "npm" || name === "npx") {
    const js = `${name}-cli.js`;
    for (const dir of [p.dirname(deps.execPath), p.dirname(found)]) {
      const cli = p.join(dir, "node_modules", "npm", "bin", js);
      if (deps.isFile(cli)) return { ok: true, file: deps.execPath, prefixArgs: [cli], via: found };
    }
  }
  const shim = SHIM_JS.exec(deps.readText(found) ?? "");
  if (shim !== null) {
    const js = p.join(p.dirname(found), shim[1] as string);
    if (deps.isFile(js)) return { ok: true, file: deps.execPath, prefixArgs: [js], via: found };
  }
  return {
    ok: false,
    message:
      `${found} は .cmd / .bat のため、シェルを通さずには起動できません。` +
      "node.exe などの絶対パスを command に、起動するスクリプトを args の先頭に書いてください",
  };
}

/** バイト列の 1 行を文字列にする (UTF-8 として読めなければ Shift_JIS) */
export function decodeOutputLine(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return decodeShiftJis(bytes);
  }
}

/** 出力を行に分ける (チャンクの途中で切れた行は次のチャンクとつなぐ) */
export class LineSplitter {
  private pending: Buffer = Buffer.alloc(0);
  private readonly onLine: (line: string) => void;
  constructor(onLine: (line: string) => void) {
    this.onLine = onLine;
  }
  push(chunk: Buffer): void {
    let data = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    for (;;) {
      const nl = data.indexOf(0x0a);
      if (nl === -1) break;
      const end = nl > 0 && data[nl - 1] === 0x0d ? nl - 1 : nl;
      this.onLine(decodeOutputLine(data.subarray(0, end)));
      data = data.subarray(nl + 1);
    }
    // 改行の来ない長い出力 (進み具合の表示など) は 64 KiB ごとに区切る
    if (data.length > 64 * 1024) {
      this.onLine(decodeOutputLine(data));
      data = Buffer.alloc(0);
    }
    this.pending = Buffer.from(data);
  }
  flush(): void {
    if (this.pending.length > 0) this.onLine(decodeOutputLine(this.pending));
    this.pending = Buffer.alloc(0);
  }
}

export interface RunProcessOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** 1 行ごと (標準出力と標準エラーの両方) */
  onLine: (line: string) => void;
  /** 止める合図 (Ctrl+C) */
  signal?: AbortSignal;
  /** 覚えておく末尾の行数 */
  tailLines?: number;
}

export interface RunProcessResult {
  exitCode: number | null;
  /** 起動できなかったときの理由 */
  error: string | null;
  timedOut: boolean;
  /** 合図で止めた */
  aborted: boolean;
  /** 出力の末尾 */
  tail: string[];
}

/** 子プロセスとその子をまとめて止める (Windows は taskkill /T。ほかは送るシグナルだけ) */
function killTree(pid: number | undefined, hard: boolean): void {
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", ...(hard ? ["/F"] : [])], { windowsHide: true, timeout: 10_000 });
    return;
  }
  try {
    process.kill(pid, hard ? "SIGKILL" : "SIGTERM");
  } catch {
    // もう終わっている
  }
}

/** コマンドを起動し、終わるまで待つ (出力は onLine に渡す) */
export function runProcess(file: string, args: readonly string[], options: RunProcessOptions): Promise<RunProcessResult> {
  const keep = options.tailLines ?? 200;
  const tail: string[] = [];
  const onLine = (line: string): void => {
    tail.push(line);
    if (tail.length > keep) tail.shift();
    options.onLine(line);
  };
  return new Promise((resolve) => {
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;
    const finish = (r: Omit<RunProcessResult, "tail" | "timedOut" | "aborted">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardTimer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({ ...r, timedOut, aborted, tail });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, [...args], {
        cwd: options.cwd,
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (e) {
      resolve({ exitCode: null, error: e instanceof Error ? e.message : String(e), timedOut: false, aborted: false, tail });
      return;
    }
    const out = new LineSplitter(onLine);
    const errOut = new LineSplitter(onLine);
    child.stdout?.on("data", (c: Buffer) => out.push(c));
    child.stderr?.on("data", (c: Buffer) => errOut.push(c));
    const stop = (): void => {
      killTree(child.pid, false);
      hardTimer = setTimeout(() => killTree(child.pid, true), 5000);
    };
    timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, options.timeoutMs);
    const onAbort = (): void => {
      aborted = true;
      stop();
    };
    if (options.signal?.aborted === true) onAbort();
    else options.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e: NodeJS.ErrnoException) => {
      const message =
        e.code === "ENOENT" ? `${file} が見つかりません` : e.code === "EINVAL" ? `${file} を起動できません (.cmd / .bat はシェルを通さずには起動できません)` : e.message;
      finish({ exitCode: null, error: message });
    });
    child.on("close", (code) => {
      out.flush();
      errOut.flush();
      finish({ exitCode: code, error: null });
    });
  });
}
