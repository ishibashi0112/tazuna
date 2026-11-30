import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FORMER_TOOL_NAME, TOOL_NAME } from "../brand.ts";
import type { NewFileSetting } from "../core/new-file-style.ts";
import { stateDir } from "./history.ts";

/** 状態ディレクトリの config.json (.tazuna/config.json。旧版の .petari/ だけがあればそちら。§10) */
export interface LocalConfig {
  downloadsDir: string | null;
  /**
   * 新規ファイルの形式。encoding "auto" は作成先の既存ファイルから推定する (設計書 §11.2)。
   * eol / bom は省略可 (auto なら推定、それ以外は lf / BOM なし)
   */
  newFile: NewFileSetting;
  historyLimit: number | null;
  vscodeCommand: string;
  /** 失敗レポート出力時にクリップボードへ自動コピーする (§7)。--clip-report は常に有効 */
  clipReportOnFailure: boolean;
  /** create した .vb / .cs を旧スタイル .vbproj / .csproj へ自動登録する (設計書 §11.1)。--no-vbproj で一時無効化 */
  vbproj: { register: boolean };
  /**
   * 1 回の適用 = 1 コミット。true なら、次の changes.md を当てる直前に前回の適用の分 (tazuna が書いたファイル) を
   * changes.md の概要でコミットする (適用の直後にはコミットしない。git diff で確かめる流れを変えないため)。
   * requireVerified が true なら、tazuna commit と前回の分の自動コミットは、tazuna verify で検証したときと同じ中身で、
   * すべて通り、人の確認が承認済みのときだけコミットする (v0.30.0。既定は止めずに記録だけ)
   */
  git: { commitEachApply: boolean; requireVerified: boolean };
}

export const DEFAULT_CONFIG: LocalConfig = {
  downloadsDir: null,
  newFile: { encoding: "utf8", eol: "lf" },
  historyLimit: null,
  vscodeCommand: "code",
  clipReportOnFailure: true,
  vbproj: { register: true },
  git: { commitEachApply: false, requireVerified: false },
};

/** tazuna init が書く .tazuna/config.json の雛形 (PC ごとの設定。git の管理外) */
export const CONFIG_TEMPLATE = `{
  "downloadsDir": null,
  "newFile": { "encoding": "auto" },
  "historyLimit": null,
  "vscodeCommand": "code",
  "clipReportOnFailure": true,
  "vbproj": { "register": true },
  "git": { "commitEachApply": false }
}
`;

export function globalConfigBase(): string {
  if (process.platform === "win32" && process.env["APPDATA"] !== undefined) {
    return process.env["APPDATA"];
  }
  return process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config");
}

/**
 * グローバル設定のパス (§10)。Windows は %APPDATA%、他は XDG (~/.config) の tazuna/config.json。
 * それが無く旧版の petari/config.json があれば、そちらを読む
 */
export function globalConfigPath(): string {
  const base = globalConfigBase();
  const current = join(base, TOOL_NAME, "config.json");
  const legacy = join(base, FORMER_TOOL_NAME, "config.json");
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

function readConfigFile(path: string): Partial<LocalConfig> {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Partial<LocalConfig>;
  } catch (e) {
    throw new Error(
      `${path} を JSON として読めません: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** JSON 由来の値は型注釈を素通りするため、使う前に実行時検証する */
function validateConfig(c: LocalConfig): LocalConfig {
  const enc: unknown = c.newFile.encoding;
  if (enc !== "utf8" && enc !== "shift_jis" && enc !== "auto") {
    throw new Error(
      `config の newFile.encoding が不正です: ${String(enc)} ("utf8" | "shift_jis" | "auto")`,
    );
  }
  const eol: unknown = c.newFile.eol;
  if (eol !== undefined && eol !== "lf" && eol !== "crlf") {
    throw new Error(`config の newFile.eol が不正です: ${String(eol)} ("lf" | "crlf")`);
  }
  const bom: unknown = c.newFile.bom;
  if (bom !== undefined && typeof bom !== "boolean") {
    throw new Error(`config の newFile.bom が不正です: ${String(bom)} (true | false)`);
  }
  const register: unknown = c.vbproj?.register;
  if (typeof c.vbproj !== "object" || c.vbproj === null || typeof register !== "boolean") {
    throw new Error('config の vbproj が不正です ({ "register": true | false } を指定)');
  }
  const commitEachApply: unknown = c.git?.commitEachApply;
  if (typeof c.git !== "object" || c.git === null || typeof commitEachApply !== "boolean") {
    throw new Error('config の git が不正です ({ "commitEachApply": true | false } を指定)');
  }
  if (typeof c.git.requireVerified !== "boolean") {
    throw new Error('config の git.requireVerified が不正です (true | false を指定)');
  }
  const limit: unknown = c.historyLimit;
  if (limit !== null && (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)) {
    throw new Error(`config の historyLimit が不正です: ${String(limit)} (null または 1 以上の整数)`);
  }
  if (typeof c.vscodeCommand !== "string") {
    throw new Error("config の vscodeCommand が不正です (文字列を指定)");
  }
  if (c.downloadsDir !== null && typeof c.downloadsDir !== "string") {
    throw new Error("config の downloadsDir が不正です (null または文字列を指定)");
  }
  if (typeof c.clipReportOnFailure !== "boolean") {
    throw new Error("config の clipReportOnFailure が不正です (true | false)");
  }
  return c;
}

/** 既定 < グローバル < プロジェクトの順でマージする (プロジェクト優先・§10) */
export function loadConfig(root: string): LocalConfig {
  const global = readConfigFile(globalConfigPath());
  const project = readConfigFile(join(stateDir(root), "config.json"));
  return validateConfig({
    ...DEFAULT_CONFIG,
    ...global,
    ...project,
    newFile: mergeNewFile(global.newFile, project.newFile),
    vbproj: {
      ...DEFAULT_CONFIG.vbproj,
      ...(global.vbproj ?? {}),
      ...(project.vbproj ?? {}),
    },
    git: {
      ...DEFAULT_CONFIG.git,
      ...(global.git ?? {}),
      ...(project.git ?? {}),
    },
  });
}

/**
 * newFile の合成。encoding "auto" のときは既定の eol: "lf" / bom を混ぜない
 * (混ぜると eol / BOM の推定が効かなくなる)。ユーザーが明示した eol / bom は auto でも残る
 */
function mergeNewFile(
  global: Partial<NewFileSetting> | undefined,
  project: Partial<NewFileSetting> | undefined,
): NewFileSetting {
  const user = { ...(global ?? {}), ...(project ?? {}) };
  if (user.encoding === "auto") return user as NewFileSetting;
  return { ...DEFAULT_CONFIG.newFile, ...user };
}

/**
 * tazuna verify の手順 (グローバル設定の verify。v0.30.0)。手順は PC ごとの設定にだけ書ける
 * (core/verify-config.ts の冒頭)。projectHasVerify: 状態ディレクトリの config.json に verify が書かれている
 * (使わないことを知らせる)
 */
export function readGlobalVerify(root: string): { raw: unknown; path: string; projectHasVerify: boolean } {
  const path = globalConfigPath();
  const global = readConfigFile(path) as Record<string, unknown>;
  let projectHasVerify = false;
  try {
    const project = readConfigFile(join(stateDir(root), "config.json")) as Record<string, unknown>;
    projectHasVerify = typeof project === "object" && project !== null && "verify" in project;
  } catch {
    // 状態ディレクトリの設定の誤りは loadConfig が知らせる
  }
  return { raw: typeof global === "object" && global !== null ? global["verify"] : undefined, path, projectHasVerify };
}
