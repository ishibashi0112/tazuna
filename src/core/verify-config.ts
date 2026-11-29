/**
 * tazuna verify の手順の設定 (v0.30.0)。純粋関数。
 *
 * 手順は PC ごとの設定 (グローバル設定。Windows は %APPDATA%\tazuna\config.json) の `verify` にだけ書ける。
 * リポジトリの設定 (tazuna.config.json) と状態ディレクトリの config.json (.tazuna/config.json) からは読まない。
 * changes.md で書き換えられるファイルや、リポジトリに同梱され得るファイルに、tazuna が走らせるコマンドを
 * 置かせないため (導入審査の説明 docs/SECURITY-REVIEW.md の「起動する外部コマンド」)。
 *
 * ```json
 * { "verify": {
 *     "steps": [
 *       { "name": "ビルド", "builtin": "msbuild" },
 *       { "name": "単体テスト", "key": "test", "command": "npm", "args": ["test"], "results": "test-results/junit.xml",
 *         "coverage": "coverage/lcov.info" }
 *     ],
 *     "projects": [ { "root": "C:\\work\\order", "steps": [ ... ] } ] } }
 * ```
 * projects の root がこのリポジトリのルートと同じなら、その steps を使う (無ければ steps)
 */
import { invalidPathReason } from "./applier.ts";

/** 1 つの手順の時間の上限の既定 (秒) */
export const DEFAULT_STEP_TIMEOUT_SEC = 1800;
/** 手順の数の上限 */
const MAX_STEPS = 20;
/** 1 つの手順のカバレッジのファイルの指定の数の上限 */
const MAX_COVERAGE = 10;

interface StepBase {
  /** 画面とレポートに出す名前 */
  name: string;
  /** コミットの記録 (Tazuna-Verified:) に使う短い名前 (英小文字・数字・- _) */
  key: string;
  timeoutSec: number;
}

export type VerifyStep =
  | (StepBase & {
      kind: "msbuild";
      /** /p:Configuration (null ならソリューションの既定) */
      configuration: string | null;
      /** MSBuild.exe の絶対パス (null なら tazuna build と同じ探し方) */
      msbuild: string | null;
    })
  | (StepBase & {
      kind: "command";
      /** コマンド名 (PATH から探す) か絶対パス */
      command: string;
      args: string[];
      /** 実行する場所 (ルートからの相対。既定は ".") */
      cwd: string;
      /** テストの結果のファイル (ルートからの相対。JUnit XML・TRX・Playwright の JSON・CTRF・e2e の report.json) */
      results: string | null;
      /**
       * カバレッジのファイル (ルートからの相対。lcov・Cobertura・Clover・JaCoCo・Go の coverprofile。`*` `**` を使える。v0.38.0)。
       * 無ければ空
       */
      coverage: string[];
      /** 足す環境変数 */
      env: Record<string, string>;
    });

export interface VerifyConfig {
  steps: VerifyStep[];
  projects: Array<{ root: string; steps: VerifyStep[] }>;
}

export type VerifyConfigResult = { ok: true; config: VerifyConfig | null } | { ok: false; message: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Windows (C:\ / C:/) か POSIX (/) の絶対パス。UNC (\\server・//server) は含めない */
export function isAbsoluteCommandPath(p: string): boolean {
  if (p.startsWith("\\\\") || p.startsWith("//")) return false;
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("/");
}

/**
 * command の形式の制限 (vscodeCommand と同じ考え)。PATH 上のコマンド名か絶対パスだけ。
 * 相対パス (./run.bat・tools\check.exe) は、リポジトリの中のファイル (changes.md で書き換えられる) を
 * コマンドとして指せるため拒否する。ネットワーク上の場所 (UNC) も拒否する
 */
export function invalidCommandReason(command: string): string | null {
  if (command.trim() === "") return "command が空です";
  if (command !== command.trim()) return "command の前後に空白があります";
  if (command.startsWith("\\\\") || command.startsWith("//")) return "command に UNC パス (ネットワーク上の場所) は使えません";
  if ((command.includes("/") || command.includes("\\")) && !isAbsoluteCommandPath(command)) {
    return "command に相対パスは使えません (コマンド名か絶対パスを指定してください)";
  }
  if (/\.(ps1|psm1|vbs|js|cjs|mjs|py)$/i.test(command)) {
    return "command にスクリプトのファイルは指定できません (node・powershell などのコマンドを command に、スクリプトを args に書いてください)";
  }
  return null;
}

/** 名前に使えない制御文字・双方向制御文字 */
const UNSAFE_NAME = /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;
const KEY_PATTERN = /^[a-z][a-z0-9_-]{0,15}$/;
/** Tazuna-Verified: で手順の key と並ぶ語 (core/verify-report.ts の verifiedTrailer) */
const RESERVED_KEYS: readonly string[] = ["cov", "nocov", "files", "extra", "report"];

function parseStep(raw: unknown, where: string, index: number): VerifyStep | string {
  if (!isObject(raw)) return `${where} がオブジェクトではありません`;
  const allowed = new Set(["name", "key", "builtin", "command", "args", "cwd", "results", "coverage", "env", "timeoutSec", "configuration", "msbuild"]);
  for (const k of Object.keys(raw)) if (!allowed.has(k)) return `${where} に知らない項目 "${k}" があります`;
  const name = raw["name"];
  if (typeof name !== "string" || name.trim() === "") return `${where}.name を文字列で指定してください`;
  if (UNSAFE_NAME.test(name) || [...name].length > 40) return `${where}.name は制御文字を含まない 40 文字以内にしてください`;
  const keyRaw = raw["key"];
  if (keyRaw !== undefined && (typeof keyRaw !== "string" || !KEY_PATTERN.test(keyRaw))) {
    return `${where}.key は英小文字で始まる 16 文字以内の英小文字・数字・- _ にしてください (例 "test")`;
  }
  const timeout = raw["timeoutSec"] ?? DEFAULT_STEP_TIMEOUT_SEC;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > 86_400) {
    return `${where}.timeoutSec は 1〜86400 の整数 (秒) にしてください`;
  }
  const builtin = raw["builtin"];
  const command = raw["command"];
  if ((builtin === undefined) === (command === undefined)) {
    return `${where} には builtin と command のどちらか一方を書いてください`;
  }
  if (builtin !== undefined) {
    if (builtin !== "msbuild") return `${where}.builtin は "msbuild" だけです`;
    for (const k of ["args", "cwd", "results", "coverage", "env"]) {
      if (raw[k] !== undefined) return `${where}: builtin の手順には ${k} を書けません`;
    }
    const configuration = raw["configuration"] ?? null;
    if (configuration !== null && (typeof configuration !== "string" || configuration.trim() === "" || UNSAFE_NAME.test(configuration))) {
      return `${where}.configuration を文字列で指定してください (例 "Debug")`;
    }
    const msbuild = raw["msbuild"] ?? null;
    if (msbuild !== null && (typeof msbuild !== "string" || !isAbsoluteCommandPath(msbuild))) {
      return `${where}.msbuild は MSBuild.exe の絶対パスで指定してください`;
    }
    return {
      kind: "msbuild",
      name: name.trim(),
      key: typeof keyRaw === "string" ? keyRaw : "build",
      timeoutSec: timeout,
      configuration,
      msbuild,
    };
  }
  if (typeof command !== "string") return `${where}.command を文字列で指定してください`;
  const commandReason = invalidCommandReason(command);
  if (commandReason !== null) return `${where}: ${commandReason}`;
  for (const k of ["configuration", "msbuild"]) {
    if (raw[k] !== undefined) return `${where}: ${k} は builtin の手順にだけ書けます`;
  }
  const args = raw["args"] ?? [];
  if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) return `${where}.args は文字列の配列にしてください`;
  const cwd = raw["cwd"] ?? ".";
  if (typeof cwd !== "string") return `${where}.cwd を文字列で指定してください`;
  if (cwd !== ".") {
    const reason = invalidPathReason(cwd);
    if (reason !== null) return `${where}.cwd: ${reason}`;
  }
  const results = raw["results"] ?? null;
  if (results !== null) {
    if (typeof results !== "string") return `${where}.results を文字列で指定してください`;
    const reason = invalidPathReason(results);
    if (reason !== null) return `${where}.results: ${reason}`;
  }
  const coverageRaw = raw["coverage"] ?? [];
  const coverage = typeof coverageRaw === "string" ? [coverageRaw] : coverageRaw;
  if (!Array.isArray(coverage) || !coverage.every((c) => typeof c === "string") || coverage.length > MAX_COVERAGE) {
    return `${where}.coverage はファイルのパス (文字列) か、その配列 (${MAX_COVERAGE} 個まで) にしてください`;
  }
  for (const c of coverage as string[]) {
    const reason = invalidPathReason(c);
    if (reason !== null) return `${where}.coverage: ${reason}`;
  }
  const env = raw["env"] ?? {};
  if (!isObject(env) || !Object.values(env).every((v) => typeof v === "string")) {
    return `${where}.env は { "名前": "値" } (値は文字列) にしてください`;
  }
  for (const k of Object.keys(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) return `${where}.env の名前 "${k}" は英数字と _ にしてください`;
  }
  return {
    kind: "command",
    name: name.trim(),
    key: typeof keyRaw === "string" ? keyRaw : `step${index + 1}`,
    timeoutSec: timeout,
    command,
    args: args as string[],
    cwd,
    results,
    coverage: coverage as string[],
    env: env as Record<string, string>,
  };
}

function parseSteps(raw: unknown, where: string): VerifyStep[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return `${where} は手順の配列 (1 つ以上) にしてください`;
  if (raw.length > MAX_STEPS) return `${where} の手順は ${MAX_STEPS} 個までです`;
  const steps: VerifyStep[] = [];
  for (const [i, s] of raw.entries()) {
    const step = parseStep(s, `${where}[${i}]`, i);
    if (typeof step === "string") return step;
    steps.push(step);
  }
  // key は 1 つの手順の並びの中で重ねない (後のものに番号を足す)。コミットの記録の語 (cov= files= など) とも重ねない
  const used = new Set<string>(RESERVED_KEYS);
  for (const step of steps) {
    let key = step.key;
    for (let n = 2; used.has(key); n++) key = `${step.key.slice(0, 14)}${n}`;
    used.add(key);
    step.key = key;
  }
  return steps;
}

/**
 * グローバル設定の `verify` を読む。書いていなければ config: null。
 * @param raw グローバル設定の JSON の verify の値
 */
export function parseVerifyConfig(raw: unknown): VerifyConfigResult {
  if (raw === undefined || raw === null) return { ok: true, config: null };
  const fail = (message: string): VerifyConfigResult => ({ ok: false, message: `PC ごとの設定の verify が不正です: ${message}` });
  if (!isObject(raw)) return fail("オブジェクトで指定してください");
  for (const k of Object.keys(raw)) if (k !== "steps" && k !== "projects") return fail(`知らない項目 "${k}" があります`);
  let steps: VerifyStep[] = [];
  if (raw["steps"] !== undefined) {
    const parsed = parseSteps(raw["steps"], "verify.steps");
    if (typeof parsed === "string") return fail(parsed);
    steps = parsed;
  }
  const projects: VerifyConfig["projects"] = [];
  if (raw["projects"] !== undefined) {
    if (!Array.isArray(raw["projects"])) return fail("verify.projects は配列にしてください");
    for (const [i, p] of raw["projects"].entries()) {
      const where = `verify.projects[${i}]`;
      if (!isObject(p)) return fail(`${where} がオブジェクトではありません`);
      const root = p["root"];
      if (typeof root !== "string" || !isAbsoluteCommandPath(root)) return fail(`${where}.root はリポジトリのフォルダの絶対パスにしてください`);
      const parsed = parseSteps(p["steps"], `${where}.steps`);
      if (typeof parsed === "string") return fail(parsed);
      projects.push({ root, steps: parsed });
    }
  }
  if (steps.length === 0 && projects.length === 0) return fail("steps か projects を書いてください");
  return { ok: true, config: { steps, projects } };
}

/** フォルダのパスを比べられる形にする (区切りを / に、末尾の / を外す。Windows・macOS は大文字小文字を区別しない) */
export function normalizeRootPath(p: string, platform: NodeJS.Platform): string {
  let s = p.replace(/\\/g, "/");
  while (s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s)) s = s.slice(0, -1);
  return platform === "win32" || platform === "darwin" ? s.toLowerCase() : s;
}

/** このリポジトリで使う手順 (projects に同じルートがあればそれ、無ければ steps)。どちらも無ければ空 */
export function selectSteps(
  config: VerifyConfig,
  roots: readonly string[],
  platform: NodeJS.Platform,
): { steps: VerifyStep[]; project: string | null } {
  const wanted = new Set(roots.map((r) => normalizeRootPath(r, platform)));
  const project = config.projects.find((p) => wanted.has(normalizeRootPath(p.root, platform)));
  return project === undefined ? { steps: config.steps, project: null } : { steps: project.steps, project: project.root };
}

/** 画面とレポートに出すコマンドの行 (引数に空白があれば引用符で囲む) */
export function describeStepCommand(step: VerifyStep): string {
  if (step.kind === "msbuild") {
    return `MSBuild${step.configuration !== null ? ` /p:Configuration=${step.configuration}` : ""}`;
  }
  const quote = (s: string): string => (s === "" || /[\s"]/.test(s) ? `"${s.replace(/"/g, '\\"')}"` : s);
  return [step.command, ...step.args].map(quote).join(" ");
}
