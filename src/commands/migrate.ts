/**
 * tazuna migrate — 旧名 (slnmix / petari) で使っていたリポジトリを tazuna の名前にそろえる (0.40.0。利用者の
 * 「従来の slnmix と petari のものを tazuna の仕様にコマンド一発で置き換えたい」から)。
 *
 * 置き換えなくても tazuna は旧名のまま動く (slnmix.config.json・.petari/・旧 init の protocol.md・petari/config.json)。
 * これは名前をそろえたい人のためのもので、既定は確認だけ (何が変わるかを出す)。`--yes` のときだけ変える。
 *
 * 変えるもの:
 *   1. ルートの slnmix.config.json → tazuna.config.json (tazuna.config.json が無いときだけ。名前だけ)
 *   2. .gitignore の .petari の行の後に .tazuna の行を足す (.tazuna の行が無いときだけ。旧名の行は、まだ移していない
 *      ほかの PC の作業コピーの .petari/ のために残す。3 より先に行う: 3 だけが済むと .tazuna/ が git status に出る)
 *   3. ルートの .petari/ → .tazuna/ (.tazuna/ が無いときだけ。履歴・承認と検証の記録・PC ごとの設定ごと)
 *   4. 手を加えていない protocol.md (旧 init が書いたもの。内蔵の規約文の今の版か過去の版と同じ) を消す
 *   5. PC ごとの設定の petari/config.json → tazuna/config.json (この PC のすべてのリポジトリに効く)
 *   6. 0.42.0 までの開発の流れで完了した設計書 (状態行は ready のまま、完了は .tazuna/flow.json にだけ) の状態行を
 *      status=done にする (0.44.0。パックは flow.json から済みと見分けるのでそろえなくても動く。そろえると知らせが消え、
 *      flow.json が無くなっても済みのまま。行の単位で書き換え、ほかの行のバイト列・文字コード・改行は変えない)
 * 変えないもの: 設計書の状態行の形 `<!-- slnmix design: ... -->` (tazuna はこの形で読む)、手を加えた protocol.md、
 * procedure.md、旧コマンドの呼び出し (npx slnmix / npx petari・package.json・slnmix.config.json の名前。知らせるだけ)。
 *
 * symlink は動かさない。ルート外へは書かない (5 は PC ごとの設定の置き場で、tazuna が読む場所)。
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync, type Stats } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { FORMER_TOOL_NAME, LEGACY_STATE_DIRECTORY, STATE_DIRECTORY, TOOL_NAME } from "../brand.ts";
import { PROTOCOL_VERSION } from "../assets/protocol.ts";
import { decodeFile, encodeDocument } from "../core/encoding.ts";
import { addStateDirectoryToGitignore, findLegacyMentions, type LegacyMention } from "../core/migrate.ts";
import { globalConfigBase } from "../infra/config.ts";
import { listGitFiles } from "../infra/git.ts";
import { isInsideRoot } from "../infra/files.ts";
import { findProjectRoot } from "../infra/root.ts";
import { err, out } from "../infra/term.ts";
import { doneStatusLine, resolveDocs, statusLineIndex, type DocEntry } from "../pack/docs.ts";
import { builtinProtocolVersionOf, DEFAULT_INSTRUCTION_FILE_NAME } from "../pack/instructionFile.ts";
import { DEFAULT_PROCEDURE_FILE_NAME } from "../pack/procedureFile.ts";
import { CONFIG_FILE_NAME, LEGACY_CONFIG_FILE_NAME, loadSlnmixConfig } from "../pack/slnmixConfig.ts";
import { FS_DEPS, readSourceTextFile } from "./pack-io.ts";

const COMMAND = `${TOOL_NAME} migrate`;

const HELP = `使い方:
  ${COMMAND}          旧名 (slnmix / petari) のファイルを tazuna の名前にそろえるときに、何が変わるかを出す (何も変えない)
  ${COMMAND} --yes    実際に変える (watch を止めてから)
オプション:
  --root <dir>   プロジェクトのルート (既定はカレントから探す)
変えるもの: slnmix.config.json → tazuna.config.json、.petari/ → .tazuna/ (と .gitignore の行)、手を加えていない
protocol.md の削除、PC ごとの設定の petari/config.json → tazuna/config.json、0.42.0 までの開発の流れで完了した
設計書の状態行 (status=done に)
知らせるだけのもの: スクリプト・設定・文書の npx slnmix / npx petari / npx ashiato、package.json の依存、ashiato の import
置き換えなくても tazuna は旧名のまま動きます。.petari/ と PC ごとの設定は PC ごとのものなので、ほかの PC でも実行します`;

/** .petari/ と PC ごとの設定は作業コピー・PC ごとのもので、git では届かない */
const OTHER_PCS = `${LEGACY_STATE_DIRECTORY}/ と PC ごとの設定は PC ごとのものです。ほかの PC でも、git pull の後に ${COMMAND} --yes を実行してください`;

/** 旧コマンドの呼び出しを探すファイルの拡張子 (スクリプト・設定・文書と、旧名 ashiato の import を探す JS / TS) */
const MENTION_EXTENSIONS = /\.(?:json|md|markdown|txt|ps1|bat|cmd|sh|yml|yaml|toml|ini|code-workspace|[cm]?[jt]s|[jt]sx)$/i;
/** 旧コマンドの呼び出しを探すファイルの大きさの上限 */
const MENTION_MAX_BYTES = 256 * 1024;
/** 端末に出す旧コマンドの呼び出しの数 */
const MENTION_SHOWN = 10;

interface Step {
  text: string;
  apply: () => void;
}

function lstatOrNull(p: string): Stats | null {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function readText(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

export async function migrateCommand(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      yes: { type: "boolean", short: "y", default: false },
      root: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    out(HELP);
    return 0;
  }
  const root = findProjectRoot(process.cwd(), values.root);
  const steps: Step[] = [];
  const notes: string[] = [];

  // 1. 設定ファイル
  const legacyConfig = join(root, LEGACY_CONFIG_FILE_NAME);
  const newConfig = join(root, CONFIG_FILE_NAME);
  const legacyConfigStat = lstatOrNull(legacyConfig);
  if (legacyConfigStat !== null) {
    if (!legacyConfigStat.isFile()) {
      notes.push(`${LEGACY_CONFIG_FILE_NAME} は通常のファイルではないので変えません`);
    } else if (lstatOrNull(newConfig) !== null) {
      notes.push(
        `${LEGACY_CONFIG_FILE_NAME} と ${CONFIG_FILE_NAME} が両方あります (両方あるとパックが止まります)。中身を ${CONFIG_FILE_NAME} にまとめて、${LEGACY_CONFIG_FILE_NAME} を消してください`,
      );
    } else {
      steps.push({
        text: `設定ファイル: ${LEGACY_CONFIG_FILE_NAME} → ${CONFIG_FILE_NAME} (名前だけ。中身はそのまま)`,
        apply: () => renameSync(legacyConfig, newConfig),
      });
    }
  }

  // 2. .gitignore (状態ディレクトリを移す前に。旧名の行は残す)
  const gitignorePath = join(root, ".gitignore");
  const raw = lstatOrNull(gitignorePath)?.isFile() === true ? readText(gitignorePath) : null;
  if (raw !== null) {
    const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
    const added = addStateDirectoryToGitignore(raw.slice(bom.length));
    if (added !== null) {
      steps.push({
        text: `.gitignore: ${added.line} 行目の ${added.before} の後に ${added.added} を足す (${added.before} の行は、まだ移していないほかの PC の作業コピーのために残します)`,
        apply: () => writeFileSync(gitignorePath, bom + added.text, "utf8"),
      });
    }
  }

  // 3. 状態ディレクトリ
  const legacyDir = join(root, LEGACY_STATE_DIRECTORY);
  const newDir = join(root, STATE_DIRECTORY);
  const legacyDirStat = lstatOrNull(legacyDir);
  if (legacyDirStat !== null) {
    if (!legacyDirStat.isDirectory()) {
      notes.push(`${LEGACY_STATE_DIRECTORY} は通常のフォルダではないので変えません`);
    } else if (lstatOrNull(newDir) !== null) {
      notes.push(
        `${LEGACY_STATE_DIRECTORY}/ と ${STATE_DIRECTORY}/ が両方あります。tazuna は ${STATE_DIRECTORY}/ を使うので、${LEGACY_STATE_DIRECTORY}/ は使われていません。中身 (適用の履歴など) を確かめて、要らなければ消してください`,
      );
    } else {
      steps.push({
        text: `状態ディレクトリ: ${LEGACY_STATE_DIRECTORY}/ → ${STATE_DIRECTORY}/ (適用の履歴・承認と検証の記録・PC ごとの設定ごと)`,
        apply: () => renameSync(legacyDir, newDir),
      });
    }
  }

  // 4. 手を加えていない protocol.md
  const protocolPath = join(root, DEFAULT_INSTRUCTION_FILE_NAME);
  if (lstatOrNull(protocolPath)?.isFile() === true) {
    const content = readText(protocolPath);
    const version = content === null ? undefined : builtinProtocolVersionOf(content);
    if (version !== undefined) {
      steps.push({
        text: `${DEFAULT_INSTRUCTION_FILE_NAME}: 手を加えていない規約文 (v${version}) なので消す (内蔵の規約文 v${PROTOCOL_VERSION} が使われます)`,
        apply: () => unlinkSync(protocolPath),
      });
    } else {
      notes.push(
        `${DEFAULT_INSTRUCTION_FILE_NAME} は手を加えてあるので残します。内蔵の規約文 (v${PROTOCOL_VERSION}) の代わりに使われます。手を加えた所が要らなければ消してください`,
      );
    }
  }

  // procedure.md は旧版との見分けがつかないので知らせるだけ
  if (lstatOrNull(join(root, DEFAULT_PROCEDURE_FILE_NAME))?.isFile() === true) {
    notes.push(
      `${DEFAULT_PROCEDURE_FILE_NAME} は内蔵の手順文の代わりに使われるため、今の内蔵の手順文 (曖昧な所は先に相談する・仕様書をコードから書くなど) の指示が AI に届きません。手を加えていなければ消してください`,
    );
  }

  // 5. PC ごとの設定 (グローバル)
  const base = globalConfigBase();
  const legacyGlobal = join(base, FORMER_TOOL_NAME, "config.json");
  const newGlobal = join(base, TOOL_NAME, "config.json");
  if (lstatOrNull(legacyGlobal)?.isFile() === true) {
    if (lstatOrNull(newGlobal) !== null) {
      notes.push(`PC ごとの設定に旧名の ${legacyGlobal} も残っています (使われていません。${newGlobal} が使われます)`);
    } else {
      steps.push({
        text: `PC ごとの設定: ${legacyGlobal} → ${newGlobal} (この PC のすべてのリポジトリに効きます)`,
        apply: () => {
          mkdirSync(dirname(newGlobal), { recursive: true });
          renameSync(legacyGlobal, newGlobal);
          try {
            // 空になった旧名のフォルダだけを消す (中にほかのものがあれば残る)
            rmdirSync(dirname(legacyGlobal));
          } catch {
            // 残してよい
          }
        },
      });
    }
  }

  // 6. 0.42.0 までの開発の流れで完了した設計書の状態行 (完了は flow.json にだけ記録されていた)
  const loaded = loadSlnmixConfig(root, { readTextFile: readSourceTextFile });
  if (loaded.config.docs !== undefined) {
    const docs = resolveDocs(root, loaded.config.docs, { readTextFile: readSourceTextFile, listFileNames: FS_DEPS.listFileNames });
    for (const entry of docs.design) {
      if (entry.legacyStage === "done") {
        const step = doneStatusStep(root, entry);
        if (typeof step === "string") notes.push(step);
        else steps.push(step);
      } else if (entry.legacyStage === "implemented") {
        notes.push(
          `${entry.relativePath} は前の版の流れで実装まで済み、仕様書への記録の手前です。パックすると AI に仕様書の書き直しを頼む形になります (チャットに「動作確認 OK」と書くと、AI が仕様書を今のコードから書き直し、設計書を done にします)`,
        );
      }
    }
  }
  if (loaded.diagnostics.some((d) => d.message.includes("flow(開発の流れの厳しさ)"))) {
    notes.push(`設定ファイルの flow (開発の流れの厳しさ) は 0.43.0 から使いません (残っていても動きます)。要らなければ消してください`);
  }

  // 旧コマンドの呼び出し (知らせるだけ)
  const mentions = findMentions(root);
  if (mentions === null) {
    notes.push("git のリポジトリではないため、旧コマンド (npx slnmix / npx petari / npx ashiato) の呼び出しは探していません");
  } else {
    const all = mentions.flatMap((m) => m.found.map((f) => `${m.path} ${f.line} 行目: ${f.found} → ${f.suggestion}`));
    for (const line of all.slice(0, MENTION_SHOWN)) notes.push(`旧名が残っています: ${line}`);
    if (all.length > MENTION_SHOWN) notes.push(`旧名が残っている所が、ほかに ${all.length - MENTION_SHOWN} か所あります`);
  }

  out(`${COMMAND}: 前の版の名残 (slnmix・petari の名前、0.42.0 までの開発の流れ) をそろえます (${root})`);
  if (steps.length === 0) {
    out("");
    out(`置き換えるものはありません (${TOOL_NAME} の名前になっています)`);
    printNotes(notes);
    return 0;
  }

  if (!values.yes) {
    out("");
    out(`変えるもの (${steps.length} 件):`);
    steps.forEach((s, i) => out(`  ${i + 1}. ${s.text}`));
    printNotes(notes);
    out("");
    out("変えないもの: 設計書の状態行の形 (<!-- slnmix design: ... -->)。tazuna はこの形で読みます");
    out(OTHER_PCS);
    out("");
    out(`確認だけです (何も変えていません)。変えるときは、${TOOL_NAME} watch を止めてから ${COMMAND} --yes`);
    return 0;
  }

  out("");
  const failed = new Set<number>();
  steps.forEach((s, i) => {
    try {
      s.apply();
      out(`  ✓ ${i + 1}. ${s.text}`);
    } catch (e) {
      failed.add(i);
      err(`  ✗ ${i + 1}. ${s.text}`);
      err(`       ${e instanceof Error ? e.message : String(e)} (開いているファイル・エディタを閉じて、もう一度 ${COMMAND} --yes)`);
    }
  });
  printNotes(notes);
  out("");
  const done = steps.length - failed.size;
  out(
    failed.size === 0
      ? `置き換えました (${done} 件)。git status で確かめて、設定ファイルの名前・.gitignore・protocol.md の削除・設計書の状態行をコミットしてください。${OTHER_PCS}`
      : `${steps.length} 件のうち ${done} 件を置き換えました。残りは上の理由を直してから、もう一度 ${COMMAND} --yes`,
  );
  return failed.size === 0 ? 0 : 1;
}

/**
 * 前の版の流れで完了した設計書の状態行を status=done にする手順 (変えられなければその理由)。
 * 状態行は先頭 3 行以内の 1 行だけを書き換え (無ければ先頭に足す)、ほかの行は元のバイト列のまま書き戻す
 */
function doneStatusStep(root: string, entry: DocEntry): Step | string {
  const file = join(root, ...entry.relativePath.split("/"));
  if (lstatOrNull(file)?.isFile() !== true || !isInsideRoot(root, file)) {
    return `${entry.relativePath} は通常のファイルではないので、状態行を変えません`;
  }
  const line = doneStatusLine(entry.status);
  return {
    text: `設計書: ${entry.relativePath} の状態行を status=done に (前の版の流れで完了した設計書。flow.json にだけ記録されていた)`,
    apply: () => {
      const doc = decodeFile(readFileSync(file));
      const index = statusLineIndex(doc.lines.map((l) => l.text));
      if (index >= 0) {
        doc.lines[index] = { text: line, raw: null, eol: doc.lines[index]?.eol ?? null };
      } else {
        doc.lines.unshift({ text: line, raw: null, eol: doc.eol ?? "lf" });
      }
      writeFileSync(file, encodeDocument(doc, doc.eol ?? "lf"));
    },
  };
}

function printNotes(notes: readonly string[]): void {
  if (notes.length === 0) return;
  out("");
  out("確かめてほしいもの (変えません):");
  for (const n of notes) out(`  - ${n}`);
}

/** git の一覧のスクリプト・設定・文書から旧コマンドの呼び出しを探す。git のリポジトリでなければ null */
function findMentions(root: string): Array<{ path: string; found: LegacyMention[] }> | null {
  const listed = listGitFiles(root);
  if (!listed.ok) return null;
  const result: Array<{ path: string; found: LegacyMention[] }> = [];
  for (const path of listed.files.sort((a, b) => a.localeCompare(b))) {
    const lower = path.toLowerCase();
    if (!MENTION_EXTENSIONS.test(lower)) continue;
    if (lower.startsWith(`${STATE_DIRECTORY}/`) || lower.startsWith(`${LEGACY_STATE_DIRECTORY}/`) || lower.includes("node_modules/")) continue;
    const abs = join(root, path);
    const stat = lstatOrNull(abs);
    if (stat === null || !stat.isFile() || stat.size > MENTION_MAX_BYTES) continue;
    const text = readText(abs);
    if (text === null || text.includes("\0")) continue;
    const found = findLegacyMentions(path, text);
    if (found.length > 0) result.push({ path, found });
  }
  return result;
}
