#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { PACK_COMMAND, TOOL_NAME } from "./brand.ts";
import { err as errLine } from "./infra/term.ts";

const SUBCOMMANDS = ["init", "pack", "watch", "undo", "protocol"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number] | "apply";

/** 0.46.0 までに無くしたコマンドと、代わりの方法 (前の版の打ち方を changes.md のファイル名と取り違えずに知らせる) */
const REMOVED_COMMANDS: Readonly<Record<string, string>> = {
  build: "Visual Studio でビルドし、エラーの一覧をチャットに貼ってください",
  verify: "ビルドやテストは、使っているツールでそのまま走らせてください",
  commit: "VS Code のソース管理か git commit を使ってください",
  show: "差分は VS Code のソース管理 (git diff) で見られます",
  list: `適用の履歴は .${TOOL_NAME}/history/ にあります。直前の適用は ${TOOL_NAME} undo で戻せます`,
  docs: "文書の検査は、changes.md を当てたときに自動で行います",
  flow: `承認は要りません。${PACK_COMMAND} で作ったパックを渡し、やりたいことを伝えてください`,
  migrate: "旧名 (slnmix / petari) のファイルは、名前を変えずにそのまま使えます",
};

function version(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
}

const T = TOOL_NAME;
const HELP = `${T} — AI チャットに、プロジェクトの全体像を 1 ファイルで渡し、返ってきた changes.md をコードに当てる

使い方:
  1. ${T} pack でパックを作り、AI チャットに貼って、やりたいことを書く
  2. AI が出した changes.md をダウンロードし、${T} で当てる (${T} watch を動かしておけば自動)

Usage:
  ${T} init           プロジェクト初回セットアップ (リポジトリ直下で一回だけ。何度実行しても同じ結果)
  ${T} pack [入力]    コードベースを 1 ファイルにまとめ、チャットに貼るものをクリップボードへ
                        (${T} pack --help でオプション一覧)
  ${T} [path]         changes.md を適用 (省略時: Downloads から自動検出)
  ${T} watch          Downloads を見張り、届いた changes.md を確認なしで適用
                        (Ctrl+C で終了)。画面で p を打って Enter でパック、c で前回の
                        パックで貼るものをもう一度コピー、h で一覧
  ${T} undo [ID]      適用を戻す (ID 省略時: 直近。続けて実行すると 1 回ずつ前へ戻る)
  ${T} protocol       AI への規約文を標準出力に出す (パックには内蔵の規約文が自動で入る。
                        repomix など別の道具で使うとき用)

changes.md を当てるときのオプション:
  --clip                クリップボードの changes.md を当てる
  --dry-run             検証と差分の表示だけ (書き込まない)
  --force               適用済みの changes.md をもう一度当てる
  --partial             当てられた所だけを書く (既定は、1 つでも合わなければ何も書かない)
  --root <dir>          プロジェクトのルートを指定する
  -y, --yes             確認を省く

Options:
  -h, --help            ヘルプを表示
  -v, --version         バージョンを表示
`;

export async function main(argv: string[]): Promise<number> {
  // pnpm run は "--" をそのまま渡してくる (npm と異なり消費しない) ため先頭の区切りを除く
  if (argv[0] === "--") argv = argv.slice(1);
  // pack は自分のオプション一覧を出す
  const ownHelp = argv[0] === "pack";
  if (!ownHelp && (argv.includes("-h") || argv.includes("--help"))) {
    process.stdout.write(HELP);
    return 0;
  }
  if (!ownHelp && (argv.includes("-v") || argv.includes("--version"))) {
    process.stdout.write(version() + "\n");
    return 0;
  }

  const first = argv[0];
  // 同じ名前のファイルを当てたいときは ./build のように書ける
  if (first !== undefined && Object.hasOwn(REMOVED_COMMANDS, first)) {
    errLine(`${T} ${first} は ${T} 0.46.0 で無くなりました。${REMOVED_COMMANDS[first] ?? ""}`);
    return 1;
  }
  const sub: Subcommand =
    first !== undefined && (SUBCOMMANDS as readonly string[]).includes(first)
      ? (first as Subcommand)
      : "apply";
  const rest = sub === "apply" ? argv : argv.slice(1);

  switch (sub) {
    case "pack": {
      const { packCommand } = await import("./commands/pack.ts");
      return packCommand(rest);
    }
    case "apply": {
      const { applyCommand } = await import("./commands/apply.ts");
      return applyCommand(rest);
    }
    case "undo": {
      const { undoCommand } = await import("./commands/undo.ts");
      return undoCommand(rest);
    }
    case "protocol": {
      const { protocolCommand } = await import("./commands/protocol.ts");
      return protocolCommand(rest);
    }
    case "init": {
      const { initCommand } = await import("./commands/init.ts");
      return initCommand(rest);
    }
    case "watch": {
      const { watchCommand } = await import("./commands/watch.ts");
      return watchCommand(rest, { input: process.stdin });
    }
    default:
      process.stderr.write(`${TOOL_NAME}: "${sub}" は未実装です\n`);
      return 1;
  }
}

// npx や npm の global インストールは macOS / Linux では node_modules/.bin の symlink 経由で
// 起動するため、argv[1] (symlink のパス) を実体に解決してから自分自身と比べる
function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly() || process.argv[1]?.endsWith("cli.js") || process.argv[1]?.endsWith("cli.ts")) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      // エラーメッセージには changes.md 由来の文字が混入し得るためサニタイズして出力
      errLine(`${TOOL_NAME}: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
