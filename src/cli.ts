#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { FLOW_COMMAND, PACK_COMMAND, TOOL_NAME } from "./brand.ts";
import { err as errLine } from "./infra/term.ts";

const SUBCOMMANDS = ["pack", "build", "verify", "flow", "docs", "comments", "undo", "show", "list", "protocol", "init", "watch", "commit", "migrate"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number] | "apply";

function version(): string {
  const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
  return (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
}

const T = TOOL_NAME;
const HELP = `${T} — AI チャットでの開発を、コードベースを渡す → 返答を当てる → ビルドする の流れで支える

Usage:
  ${T} init           プロジェクト初回セットアップ (リポジトリ直下で一回だけ。何度実行しても同じ結果)
  ${T} pack [入力]    コードベースを 1 ファイルにまとめ、チャットに貼るものをクリップボードへ
                        (${T} pack --help でオプション一覧)
  ${T} [path]         changes.md を適用 (省略時: Downloads から自動検出)
  ${T} watch          Downloads を見張り、届いた changes.md を確認なしで適用
                        (Ctrl+C で終了)。画面で p を打って Enter でパック、c で前回の
                        パックで貼るものをもう一度コピー、b でビルド、v で検証、h で一覧
  ${T} undo [ID]      履歴を巻き戻す (ID 省略時: 直近)
  ${T} show [ID]      履歴の差分を表示 (VS Code / ブラウザ)。--edit で手修正 (VS Code)
  ${T} list           履歴の一覧を表示
  ${T} commit         前回のコミットの後に当てた分 (tazuna が書いたファイルだけ) を、changes.md の概要で
                        1 つにまとめてコミット (push はしない)。-m "件名" で件名を替える。設定の
                        git.commitEachApply を有効にすると、次の適用の前に 1 回ずつ自動で行う
  ${T} build [入力]   MSBuild でビルドし、失敗したらエラーと周辺のコードをクリップボードへ
  ${T} verify         PC ごとの設定に書いた検証 (ビルド・テストなど) を順に走らせ、結果を
                        .tazuna/reports/ に記録 (コミットに Tazuna-Verified: が残る)。ビルド・
                        テストの定義の変更と外へ出る / 消す操作は、見て OK するまで走らせない。
                        通った後、テストを弱める変更・DB への書き込みなど人が見る所を出して
                        承認を聞く (Tazuna-Approved:)。--dry-run で確認だけ
  ${T} docs check     docs/ の文書を検査する (ひな型の章・記入指示の残り・大きさ・仕様書の業務ルールと
                        場面の ID とテストのつながり・対象ファイル・ID のコメント)
  ${T} comments       今あるコメントをファイルごとに数え、変更の経緯・コメントアウトしたコード・業務ルールの
                        中身の多い順に並べる。ファイルを指定すると、その行とチャットに頼む文を出す (読むだけ)
  ${T} protocol       AI への規約文を標準出力に出す (パックには内蔵の規約文が自動で入る。
                        repomix など別の道具で使うとき用)
  ${T} migrate        旧名 (slnmix / petari) のファイルを tazuna の名前にそろえる (slnmix.config.json・
                        .petari/・手を加えていない protocol.md・PC ごとの設定)。既定は確認だけで、--yes で変える

Options:
  -h, --help            ヘルプを表示
  -v, --version         バージョンを表示
`;

/** tazuna flow を打ったときの案内 (0.43.0 で開発の流れの段と承認を無くした) */
export const FLOW_REMOVED_NOTE = `${FLOW_COMMAND} (開発の流れの段と承認) は ${TOOL_NAME} 0.43.0 で無くなりました。承認は要りません。
  設計書が ready になれば ${PACK_COMMAND} で実装に進み、動作確認が取れた回に AI が仕様書をコードから書き直します。
  最後のバッチの回に AI が設計書を status=done にし、done の設計書はパックに入らなくなります。
  .tazuna/flow.json は読まなくなっただけで消していません (要らなければ消して構いません)。
  流れは docs/WORKFLOW.md を見てください。
`;

export async function main(argv: string[]): Promise<number> {
  // pnpm run は "--" をそのまま渡してくる (npm と異なり消費しない) ため先頭の区切りを除く
  if (argv[0] === "--") argv = argv.slice(1);
  // pack と migrate はそれぞれのオプション一覧を出す
  const ownHelp = argv[0] === "pack" || argv[0] === "migrate";
  if (!ownHelp && (argv.includes("-h") || argv.includes("--help"))) {
    process.stdout.write(HELP);
    return 0;
  }
  if (!ownHelp && (argv.includes("-v") || argv.includes("--version"))) {
    process.stdout.write(version() + "\n");
    return 0;
  }

  const first = argv[0];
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
    case "build": {
      const { buildCommand } = await import("./commands/build.ts");
      return buildCommand(rest);
    }
    case "apply": {
      const { applyCommand } = await import("./commands/apply.ts");
      return applyCommand(rest);
    }
    case "undo": {
      const { undoCommand } = await import("./commands/undo.ts");
      return undoCommand(rest);
    }
    case "show": {
      const { showCommand } = await import("./commands/show.ts");
      return showCommand(rest);
    }
    case "list": {
      const { listCommand } = await import("./commands/list.ts");
      return listCommand(rest);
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
    case "commit": {
      const { commitCommand } = await import("./commands/commit.ts");
      return commitCommand(rest);
    }
    case "verify": {
      const { verifyCommand } = await import("./commands/verify.ts");
      return verifyCommand(rest);
    }
    case "docs": {
      const { docsCommand } = await import("./commands/docs.ts");
      return docsCommand(rest);
    }
    case "comments": {
      const { commentsCommand } = await import("./commands/comments.ts");
      return commentsCommand(rest);
    }
    case "flow": {
      // 0.31.0〜0.42.0 の開発の流れ (段と承認)。0.43.0 で無くした。前の版の打ち方には案内だけ出す
      for (const line of FLOW_REMOVED_NOTE.trimEnd().split("\n")) errLine(line);
      return 0;
    }
    case "migrate": {
      const { migrateCommand } = await import("./commands/migrate.ts");
      return migrateCommand(rest);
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
