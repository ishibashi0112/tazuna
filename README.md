# tazuna

**AI に手綱を渡さずに、AI と開発する。**
**Build with AI chat, without handing over the reins.**

チャットベース AI (M365 Copilot Chat 等) で開発するための CLI ツールです。名前は「手綱 (たづな)」から。
AI はあなたの PC に一切触れません。コードを渡すのも、返ってきた変更を当てるのも、ビルドして確かめるのも手元です。

できることは次の 5 つだけです。

1. **全体像を 1 ファイルにまとめる** (`tazuna pack`): プロジェクトのソース・設定・文書を 1 つのファイル (パック) にまとめ、
   チャットに貼るものをクリップボードへ入れる。サーバー側 (.sln) とフロント (Vite + React など) が同じリポジトリに
   あっても 1 つのパックに入る。認証情報らしき値は `[MASKED]` に伏せる
2. **やりたいことを添えて渡す**: パックを貼って、やりたいことを書いて送る。AI は、依頼で決まっている変更はそのまま出し、
   画面の振る舞いが決まらないときだけ先に聞く
3. **返ってきた変更を当てる** (`tazuna` / `tazuna watch`): AI が出した changes.md を検証してからコードに当てる。
   1 つでも合わなければ何も書かず、AI に貼り返すレポートを作る。`tazuna undo` で戻せる
4. **仕様書が自分で追従する** (`docs/`): AI がコードと同じ changes.md で仕様書も直す。頼む必要はない。人は仕様書の差分を
   読んで、意図どおりかを判断する。何回かに分かれる作業は、AI が作業メモに残りを書き、次のチャットは「続きから」で始まる
5. **ソースを正にする**: コードには「なぜ」のコメントだけを残す。AI が変えたメソッドの修正履歴・コメントアウトした
   古いコードは同じ回に消え、残ったものは次のパックに書き添えて片付けさせる

VB.NET (`.sln` / `.vbproj`、Shift_JIS、WinForms のデザイナー) を出発点に、C# (`.csproj` の旧スタイル / SDK スタイル、
`.slnx`)、TypeScript・Python・Go・Java・PHP などのプロジェクトで使えます。実行時依存はゼロで、通信もしません
(導入審査向けの説明は [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md))。

ドキュメントサイト: <https://tazuna-khaki.vercel.app/>

## インストール

```sh
npm install -g tazuna   # または npx tazuna
```

Node.js 20.19 以降が必要です。

## 使い方

```sh
npx tazuna init    # 初回だけ (リポジトリ直下で)。設定ファイル・docs/・.gitignore・.tazuna/ をまとめて準備
npx tazuna watch   # 開発の間、動かしておく
```

あとは watch の画面 1 つで回ります。

1. `p` Enter でパックを作る。貼るものがクリップボードに入る
2. チャットに貼って、やりたいことを書いて送る (パックが大きいときは `repomix-output.xml` を添付する。画面に案内が出る)
3. AI が出した changes.md をダウンロードすると、自動で当たる。差分は VS Code のソース管理などで見て、ビルドして確かめる
4. 続けて頼むときは同じチャットで。AI がチャットの切り替えを勧めたら、1 に戻って「続きから」

当てられなかったときはレポートがクリップボードに入るので、そのまま AI に貼り返します。watch を使わないときは
`npx tazuna pack` → `npx tazuna` です。

コマンドを打たずに使いたいときは、同じことをボタンでする VS Code の拡張機能があります ([vscode/](vscode/README.md)。試用版)。

くわしい流れは [docs/WORKFLOW.md](docs/WORKFLOW.md)、パックに入るもの・設定は [docs/PACK.md](docs/PACK.md) にあります。

### コマンド

| コマンド | 説明 |
|---|---|
| `tazuna init` | 初回セットアップ (構成の判定・docs/・.gitignore・`.tazuna/config.json`。対話なし・何度実行しても同じ結果) |
| `tazuna pack [入力]` | パックを作り、チャットに貼るものをクリップボードへ (オプションは `tazuna pack --help`) |
| `tazuna [path]` | changes.md を当てる。省略時は Downloads とプロジェクト直下から自動検出 (直近 30 分)。`--clip` でクリップボードから |
| `tazuna watch` | Downloads とプロジェクト直下を見張り、届いた changes*.md を確認なしで当てる (Ctrl+C で終了)。画面で `p` Enter: パック / `c` Enter: 前回のパックで貼るものをもう一度コピー / `h` Enter: 一覧 |
| `tazuna undo [ID]` | 当てた変更を戻す (仕様書も一緒に戻る)。ID を省略すると直近。続けて実行すると 1 回ずつ前へ戻る |
| `tazuna protocol` | 内蔵の規約文を標準出力に出す (repomix など別の道具でパックを作るとき用) |

当てるときの主なオプション: `--dry-run` (検証と差分プレビューのみ) / `--partial` (成功分のみ適用) / `--root <dir>` / `--yes` /
`--no-vbproj` (.vbproj / .csproj への自動登録を今回だけ止める) / `--force` (適用済みの changes.md をもう一度当てる) /
`--literal-masked` (元の値に戻せない `[MASKED]` をその文字のまま書く) / `--clip-report` (設定で自動コピーを止めているときに、失敗レポートをクリップボードへ)

0.45.0 まであった `build`・`verify`・`commit`・`show`・`list`・`docs check`・`migrate` は 0.46.0 で無くしました。
代わりのやり方は [docs/WORKFLOW.md](docs/WORKFLOW.md) の「無くなったコマンド」にあります。前の版で進めていたプロジェクトは、
何も変えずにそのまま続けられます。

## 当てるときの動き

- **all-or-nothing**: 全ブロックを先に検証し、1 つでも合わなければ何も書き込まない
- **もう一度当てても安全**: 変更が既に入っていれば「済み」として飛ばす。同じ changes.md をもう一度渡して書き込みが
  起きるときは止める (`--force` で解除)。結果は `適用 / 済み / 失敗` で表示
- **文字コードと改行を守る**: Shift_JIS / UTF-8 (BOM の有無)・CRLF / LF・末尾の改行を保つ。変えていない行は元のバイト列を
  そのまま書き戻す
- **空白・空行の差は吸収する**: 行末の空白・インデント・空行の数の違いで失敗しない
- **形の崩れに強い**: AI がマーカーの記号数や見出しのレベルを崩したり、全体をコードフェンスで包んだりしても、
  安全な範囲で補って読む (補ったことは表示する。曖昧なら当てない)
- **失敗レポート**: 実ファイルの該当箇所と、どの行がどう違うかを書いたレポートをクリップボードへ入れる。AI に貼り返すだけで直せる
- **伏せ字 `[MASKED]`**: 伏せ字を含む行を AI がそのまま残せば、書き込むときに元の値へ戻す。書き換えた・写して足した行は、
  値を取り違えないよう書かずに止める。レポートに載せる実ファイルの行も伏せる
- **新しい .vb / .cs**: 最寄りの旧スタイルの `.vbproj` / `.csproj` に `<Compile Include="...">` を足す (フォームなら
  `<SubType>Form</SubType>`、`X.Designer.vb` なら `<DependentUpon>`)。足した行のほかは変えない。SDK スタイルは登録が要らないので
  触らない。文字コードと改行は同じフォルダの既存ファイルに合わせる (`.vb` を BOM なしの UTF-8 では作らない)
- **履歴**: 適用の前後のファイルと changes.md の原本を `.tazuna/history/` に残す

同じ箇所の失敗が続くときは、AI に渡したパックが今のコードとずれています。言い換えを繰り返すより、パックを作り直して
渡し直すのが確実です。

## petari / slnmix から移るとき

petari (当てる側) と slnmix (パックを作る側) は、0.15.0 で 1 つになって tazuna に改名しました。

| 以前 | 今 |
|---|---|
| `npx slnmix init` / `npx petari init` | `npx tazuna init` |
| `npx slnmix [入力] [オプション]` | `npx tazuna pack [入力] [オプション]` |
| `npx petari [path]` / `watch` / `undo` / `protocol` | `npx tazuna [path]` / `watch` / `undo` / `protocol` |

旧名のファイル (`slnmix.config.json`・`.petari/`・`%APPDATA%\petari\config.json`) は、そのまま読みます。名前をそろえたいときは
手で変えます ([docs/WORKFLOW.md](docs/WORKFLOW.md) の「petari / slnmix から移るとき」)。`npx petari` と `npx slnmix` は
tazuna を呼ぶだけの互換パッケージです。

## セキュリティ設計

データの流れ・パックに入るもの・伏せ方・起動する外部コマンド・残るファイルの全体は
[docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md) にあります。要点は次のとおりです。

- **通信しません**。AI との通信・テレメトリ・自動更新・ポートの待ち受けはどれもありません
- **実行時依存はゼロ**で、他者のコードも同梱しません。インストール時に動くスクリプトもありません
- **起動する外部コマンド**は、クリップボード (`powershell` / `pbcopy`・`pbpaste` / `xclip`)・`git` (読み取りだけ)・
  `reg` (ダウンロードフォルダの場所) だけです。シェルを通しません。ビルドやテストは走らせません (0.46.0)
- changes.md・クリップボード・リポジトリの中の `.tazuna/` は**信頼しない入力**として扱います。書き込み先はプロジェクトの
  中だけで、絶対パス・`..`・Windows の予約名・シンボリックリンク経由でルートの外へ出るパス・`.git` と `.tazuna/` の中は拒否します
- 端末に出す文字は制御文字を取り除きます (表示の偽装を防ぐため)
- Windows ではクリップボードのために `node.exe → powershell.exe` の親子プロセスが起きるので、EDR の記録・警告の対象になる
  ことがあります
- 履歴には対象ファイルの写しが平文で残ります (`tazuna init` が `.tazuna/` を `.gitignore` に入れます)

## 開発

```sh
pnpm install
pnpm typecheck   # tsc --noEmit
pnpm test        # vitest
pnpm build       # dist/ へビルド
```

設計方針・規約は [CLAUDE.md](CLAUDE.md)、適用の仕様の正本は [requirements.md](requirements.md)、
パックと統合の設計は [docs/HANDOFF-slnmix-petari-2026-09.md](docs/HANDOFF-slnmix-petari-2026-09.md) を参照。

## License

MIT
