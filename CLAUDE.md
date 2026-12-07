# tazuna — 開発ガイド (旧 petari + slnmix)

チャットベース AI で開発するための CLI。コードベースを 1 ファイルにまとめて渡し (`tazuna pack`。旧 slnmix)、
AI の返答 (changes.md) をローカルへ安全に適用し (`tazuna`)、MSBuild のエラーを渡す (`tazuna build`。旧 slnmix build)。
適用の仕様の正本は [requirements.md](requirements.md)。パックと統合の設計正本は
[docs/HANDOFF-slnmix-petari-2026-09.md](docs/HANDOFF-slnmix-petari-2026-09.md) (決めたことは同書 §17 決定ログに追記)。
本ファイルは実装時に決定した方針・規約を記録する。

- 利用者向けの運用手順 (場面別のコマンドと流れ) は `docs/WORKFLOW.md`。運用に関わる挙動 (モード自動選択・
  継続判定・ひな型・init) を変えたら同書も更新する
- パックの機能説明は `docs/PACK.md` (旧 slnmix の README)
- ドキュメントサイトは `site/` (Astro Starlight。2026-11-30)。独立した pnpm のプロジェクト (`site/pnpm-workspace.yaml`) で、
  tazuna の依存・lockfile・tsconfig・テスト・npm のパッケージには入らない。`cd site && pnpm install && pnpm build` で
  `site/dist/` に静的な HTML。Vercel は Root Directory を `site` にして取り込んだ (2026-11-30。公開先は
  https://tazuna-khaki.vercel.app/ 。main への push のたびに作り直される)。docs/ の文書の要点をページに分けたもので、
  正本は docs/ のまま。利用者に見える挙動 (コマンド・キー・段・承認・印・トレーラー) を変えたら、該当のページも直す。
  外部のフォント・解析・通信は入れない (導入審査の説明と同じ線引き)。依存の版は固定し、`minimumReleaseAge` を守る
- 導入審査向けの説明 (通信・依存・外部コマンド・残るファイル) は `docs/SECURITY-REVIEW.md`。依存・起動する外部
  コマンド・通信・書き込むファイル・パックに入るもの・伏せ方を変えたら同書の表と対象バージョンを更新する
- ツール名は `src/brand.ts` の定数 1 か所 (tazuna。2026-11-01 に petari から改名。設計書 §25.8-1)。案内・出力の
  文面はこの定数から作る。利用者のリポジトリに書かれている名前 (設計書の状態行 `<!-- slnmix design: ... -->`・
  `slnmix.config.json`・`.petari/`) は変えない (下記「改名」)

## コマンド

- `pnpm typecheck` — tsc --noEmit
- `pnpm test` — vitest run
- `pnpm dev -- <args>` — CLI を直接実行 (Node 24 のネイティブ TS 実行)
- `pnpm build` — dist/ へ tsc ビルド
- `node src/cli.ts pack tests/fixtures/pack/solution/Sample.sln --stdout --no-clip` — パックの動作確認

各実装ステップの完了条件: typecheck と test が全パスすること。

## 確定した設計方針

### 実行時依存はゼロ (サプライチェーン対策・ユーザー承認済み)

- CLI 引数解析: `node:util` の `parseArgs` + 自前ディスパッチ。commander 不使用
- Shift_JIS デコード: Node 組み込み `TextDecoder("shift_jis")` (full-ICU 前提。起動時チェックで明確にエラー)
- Shift_JIS エンコード: **ビルド時に TextDecoder 自身から逆引きテーブルを生成しコミット** (scripts/ に生成スクリプト)。iconv-lite 不使用。変換不能文字 = 逆引きテーブル欠落として検証エラー (§8)
- クリップボード: OS コマンド呼び出し (macOS: pbpaste/pbcopy, Windows: PowerShell Get-/Set-Clipboard)
- Windows Downloads: `reg query` で Known Folder GUID `{374DE290-123F-4565-9164-39C4925E467B}` を取得 (OneDrive リダイレクト対応)
- 出力の色付け: ANSI 直書きの小ユーティリティ
- 開発依存も最小: typescript / vitest / @types/node のみ。
  tsx 不使用 (Node 24 ネイティブ TS 実行)
- **同梱サードパーティなし**: 2026-08-12 に `show --edit` のブラウザ編集用として同梱した
  monaco-editor は v0.13.0 (2026-10-28 ユーザー承認) で削除。パッケージの 99%
  (展開後 24.8MB 中 24.5MB) を占め、slnmix の依存経由で `npx slnmix` にも載っていた。
  slnmix init が git リポジトリを前提にしたため差分確認は git で足りる。ブラウザ編集
  (127.0.0.1 の一時サーバー) も同時に廃止し、`show --edit` は VS Code 専用。
  他者のコードを同梱する機能は、導入審査の説明 (同梱物・待ち受け) が増えるため安易に戻さない
- pnpm-workspace.yaml の `minimumReleaseAge: 10080` (7日) で新規公開バージョンを遅延取得

### レイヤ構成

- `src/core/` — **純粋ロジックのみ。ファイル I/O 禁止** (文字列/Buffer in → 結果 out)。parser / matcher / encoding / report / diff / diff-html / vbproj / new-file-style / watch。テスト最厚領域 (§6, §8)
- `src/infra/` — I/O 層。history / config / root / downloads / clipboard / git / browser / vbproj (最寄り .vbproj 探索) / new-file-style (手本収集)
- `src/commands/` — コマンド層。薄く保ち、core と infra の結線のみ (apply の .vbproj 登録結線は vbproj-register.ts に分離)
- `src/assets/protocol.ts` — 規約文の同梱原本 (single source)
- `src/pack/` — パックとビルド (旧 slnmix の src をそのままの構成で移したもの。下記「パック」)。
  core の I/O 禁止の決まりは `src/core/` にだけ効かせ、`src/pack/` は slnmix の deps 注入の書き方を続ける。
  実際のファイルシステムをつなぐのは `src/commands/pack-io.ts`
- `src/brand.ts` — ツール名とコマンド名の定数

### エンコーディング保全 (§8) の実装方式

- ファイルは **行単位ドキュメント** (`FileDocument`) として扱う。各行に元バイト列 (`raw`) と
  実際の改行コードを保持し、**変更していない行は raw をそのまま書き戻す**。
  再エンコードは変更行のみ。Shift_JIS の重複マッピング (NEC 選定 IBM 拡張 0xED- と
  IBM 拡張 0xFA- 等) があっても無変更行のバイト列は原理的に変わらない
- 検出順: UTF-16 BOM → 非対応エラー / UTF-8 BOM / 厳密 UTF-8 / Shift_JIS / エラー
- エンコード時の重複解決は Windows 慣習に合わせ NEC 選定 IBM 拡張 (0xED-0xEF) を回避
  (WHATWG エンコーダのポインタ除外 8272-8835 と同じ)。¥(U+00A5)→0x5C、‾(U+203E)→0x7E
- 既知の限界 (許容済み): ASCII のみの Shift_JIS ファイルは UTF-8 判定になる
  (新規追加した日本語が UTF-8 で書かれる)。半角カナのみの Shift_JIS が UTF-8 として
  有効なバイト列になる稀ケースも UTF-8 優先
- `src/core/sjis-table.ts` は自動生成 (`pnpm gen:sjis`)。手編集禁止
- JIS と CP932 で対応表の違う 7 文字 (`〜` U+301C → `～` U+FF5E など。`sjis.ts` の `CP932_EQUIVALENTS`) は、
  Shift_JIS のファイルに当てるときだけ CP932 の側にそろえる (applier.ts の foldLinesToCp932。SEARCH / REPLACE /
  CONTENT とも。v0.16.1)。デコードで現れるのは CP932 の側だけなので、そろえても前に通っていたものの結果は変わらない。
  `sjisEncode` 自体は変換しない (.vbproj の Include のように、実際の名前と違う文字にしてはいけない所があるため)。
  置き換えた文字は `sjisFolded` に記録し、`buildSjisFoldNote` で結果の末尾に注記する。0x815F (U+005C / U+FF3C) は
  ASCII のバックスラッシュのため対象外。en dash (U+2013) など対応の無い文字は推測で置き換えず unencodable のまま
  (エラーの文にコードポイントを添える)

### パック (tazuna pack / build / init。旧 slnmix、2026-11-01 統合、v0.15.0)

slnmix 0.22.2 の `src/` を `src/pack/`、テストを `tests/pack/`、test-fixtures を `tests/fixtures/pack/` へ移した
(ESM・vitest・厳しい型設定。ロジックは変えない)。統合の段の完了条件は「ツール名の行を除いて slnmix 0.22.2 と
出力が同じ」(設計書 §25.10)。統合後に入れた言語汎用化 (git の一覧・言語ごとの伏せ方) は下記。

- 実行時依存ゼロのまま置き換えたもの: iconv-lite → `TextDecoder` (`core/encoding.ts` の `decodeShiftJis`。ICU が
  入れ替える 0x1A / 0x1C / 0x7F は元の制御文字に戻す。適用の decodeFile も同じ)、ignore →
  `pack/services/gitignoreMatcher.ts` (git の規則の自前実装)、fast-xml-parser → `pack/xmlReader.ts`
  (vbprojParser が受け取る形は同じ: 属性は `@_` 接頭辞、名前空間の接頭辞を外す、値は文字列、前後の空白を落とす)
- 静的 XML 解析のみ。MSBuild 式・Condition・ワイルドカードは評価せず「未解決」として明記する。推測で補完しない。
  例外は SDK スタイル .vbproj の既定 Compile グロブ (`**/*.vb`) の展開で、展開したことを診断と出力ヘッダーに明記
  (`globMatcher.ts` は `**` / `*` / `?` / `{a,b}` のみ解釈)
- ディレクトリ走査はしない。例外は設定の `extraRoots` で明示したディレクトリと、generic 構成で extraRoots が無い
  ときの git の一覧 (`git ls-files --cached --others --exclude-standard`。リポジトリが宣言したもの。設計書 §25.7)。
  `tazuna init` の「1 段下のフォルダの .sln」探しは初回セットアップだけの例外で、見つけたものは設定の `target` に書く
- 壊れた入力でもクラッシュせず、取れた分だけ出す。`<file path>` はルート相対の物理パス・`/` 区切りが既定
  (`--legacy-paths` で旧形式)。Windows パス前提だが相対パス解決は実行環境の区切りへ変換
- ルート (`pack/rootResolver.ts` の `findRoot`。適用の `infra/root.ts` も同じもの) = `--root` > 入力 (適用は
  カレント) から上に向かって最初の設定ファイル (`tazuna.config.json` / `slnmix.config.json`。`.git` より上には
  行かない) > 最初の `.git` > 起点。物理パス・設定ファイル・protocol.md / procedure.md・.gitignore・docs/・
  出力先の基準はすべてここ。パックの `<file path>` と changes.md のパスの基準が必ず一致する
- 設定ファイル (`pack/slnmixConfig.ts`): `tazuna.config.json`。旧名の `slnmix.config.json` も読み、同じ場所に
  両方あればエラー (`readConfigFile` の conflict)。新しく書くもの (init / --init-config / --init-docs) は、旧名が
  あれば旧名に書く (名前を勝手に変えない)。PC ごとの設定は状態ディレクトリの config.json (下記「改名」)
- 規約文 (`pack/instructionFile.ts`): 内蔵 (`assets/protocol.ts`) を `<instruction>` に入れる。ルートの
  `protocol.md` は置いたときだけ使う上書き。旧 init が書いたまま手を加えていないもの (BOM・改行コード・末尾の改行を
  そろえた SHA-256 が今の版か PAST_PROTOCOL_SHA256 と一致) は使わず、削除してよいと案内する。古い版に手を加えた
  上書きは警告。`--instruction-file` / `--no-instruction`
- generic 構成で extraRoots が無いとき (`commands/pack.ts` → `pack-io.ts` の `listGitFiles` →
  `services/extraRootsCollector.ts` の `collectGitFiles`): 既定の除外 (extraRoots と同じ)・バイナリ (拡張子と NUL)・
  ロックファイル・256KB 超・.gitignore / .repomixignore (追跡中でも)・`<docs>` / `<db_schema>` に入るものを除き、
  理由を `<skipped_files>` に残す。パック自身の出力 (既定名・`-o` / `--prompt-output` の先) は黙って除く。
  git のリポジトリでなければ extraRoots を書くよう案内して止める。設定のトップレベルの `include` / `exclude`
  (extraRoots が無いときだけ。v0.18.0)で絞り、外したものは件数と拡張子の内訳だけを `<notes>` と端末に出す
  (1 件ずつは `<skipped_files>` に載せない。バイナリ・ロックファイル・ignore は従来どおり先に理由を残す)
- init の拡張子の判定 (`pack/includePlanner.ts`。v0.18.0): `tazuna init` / `--init-config` は、git のリポジトリでは
  git の一覧 (pack-io.ts の `listPackableGitFiles`。パックと同じ既定の除外の後) を種類に分け、言語の分かるソース・設定・
  文書を `include` (許可する一覧) に、その中の vendor/ など・`*.min.js`・生成コード (先頭 15 行の強い印だけ。
  `looksGenerated`) を `exclude` に書く。鍵・認証情報のファイルとデータは中身を読まずに入れない
  (`include` の拡張子に一致するもの (credentials.json) はパスで exclude)。外したものにしか無い拡張子は include に
  書かない。`**/*.md`・`**/.gitignore`・設定ファイル自身は常に書く (`ALWAYS_INCLUDE`)。ファイルが無ければ
  `{ "kind": "generic" }` だけ。git の外では候補名のディレクトリ (無ければ言語の分かるソースを含む直下の
  ディレクトリ) ごとに include を決め、仮想環境・ドットで始まるディレクトリ・bin / obj / target を exclude に書く
  (`listDirectoryFilesForInit`)。拡張子の表を足すときは、データ・鍵に当たるものを include 側に入れないこと
- 言語ごとの伏せ方 (`core/source-lexer.ts` + `core/mask.ts` の `maskLanguageSource`): .ts / .js / .java / .cs /
  .go / .py などは、汎用テキストとして伏せた範囲のうちリテラル (文字列・コメント・数値) の中の部分だけを伏せ、
  コードの部分 (`process.env.API_KEY` など) は戻す。読み違えの恐れのある行 (1 行で閉じるはずの文字列が閉じない)
  は行全体をリテラルとみなし、範囲を対応づけられなければ汎用テキストの結果のまま (安全側)。部分が伏せ字で区切られた
  ときは、両側を引用符で囲まれているか、単独で汎用テキストとして伏せられる部分だけを伏せたままにする。
  パックでは .vb 以外の言語の分かるファイルに使う (generic 構成の .vb は汎用テキスト)。失敗レポート・build の
  抜粋 (maskLinesForDisplay) は汎用テキストの範囲も合わせた上位集合、照合用の表示 (maskedViews) は両方の伏せ方の分を作る
  (旧 slnmix のパックから写した SEARCH も照合できるように)。tests/mask-language.test.ts にランダムに組んだソースで
  「汎用テキストとして伏せる値は言語ごとの伏せ方でも伏せる」ことの確認がある。字句解析を変えたらこれを通すこと
- モジュール (`src/pack/`。それぞれ旧 slnmix の CLAUDE.md の説明がそのまま当てはまる。設計書の該当節も参照):
  `targetResolver.ts` (入力の自動検出。kind: "generic" なら探さない。§19) /
  `initProject.ts` (`tazuna init`。構成の判定 > docs/ > .gitignore (生成物と `.tazuna/`) > `.tazuna/config.json` >
  規約文の案内。対話なし・冪等。§20・§25) / `handoff.ts` (Copilot Chat への受け渡し。`PASTE_LIMIT_CHARS` 以内なら
  パック全体、超えるなら本文用テキストをクリップボードへ。§21) / `buildErrors.ts` + `msbuildRunner.ts`
  (`tazuna build`。エラーの抜粋・本文・ログの末尾をパックと同じ規則で伏せる。MSBuild の場所は --msbuild > vswhere >
  MSBuild 14.0 / 12.0 > .NET Framework 4。起動自体は自動テストなし。§22) / `dbChecks.ts` (`docs/db/schema.md` が
  あるときだけ `<db_schema>` と手順文の `{{DB_SECTIONS}}`。§23・§24。`tazuna-db schema --data` (旧 ashiato) の出力 (説明の行で見分ける
  `schemaHasData`) なら手順文 v12 の `DB_SECTIONS_WITH_DATA`。見分ける行の文面は @tazuna/db の schema.ts の dataIntro) / `initConfig.ts` (`--init-config`) /
  `designerFileFilter.ts` / `procedureFile.ts` + `assets/procedure.ts` (手順文。内蔵文を変えたら `PROCEDURE_VERSION`
  を上げ `tests/fixtures/pack/procedure/` のスナップショットを更新する。v7 の layout、v6 の `{{TEST_SECTIONS}}`
  (`autoTests.ts`) は無いときの本文を前の版と同一に保つ) / `docs.ts` + `initDocs.ts` + `assets/docTemplates.ts`
  (docs/ 連携。設計書 1 行目の状態行 `<!-- slnmix design: status=... -->` だけを読む。§18) /
  `services/designerSummary.ts` (UI サマリー。実データで取りこぼしが見つかったらパターンを拡充する。完全な VB 構文解析は
  しない) / `services/contractSummary.ts` (`<contract_summary>`) / `services/repomixExporter.ts` (出力の組み立て)
- ビルド環境 `<environment>` (手順文 v10、v0.16.0): `vbprojParser.ts` の `readEnvironment` が .vbproj から ToolsVersion・
  TargetFrameworkVersion / TargetFramework(s)・LangVersion・Option 4 種・RootNamespace・ItemGroup の Import・参照
  (名前と版。HintPath・公開キーは載せない) を静的に読み (Condition は評価せず値を出現順に併記)、
  `services/environmentSummary.ts` が `<file_summary>` の直後のブロックにする (solution 構成のみ。本文用テキストにも入れる)。
  LangVersion の無い旧スタイルは ToolsVersion の Visual Studio の既定の Visual Basic の版と「みなす」と明記して上限を書く
  (推測したことを宣言する)。手順文 solution の型の規則はこのブロックの版に従わせる (「Option Strict On を前提に」の決め打ちは廃止)
- C# の .csproj (v0.17.0、手順文 v11。設計書 §17 の 2026-11-02): `pack/projectLanguage.ts` が言語 (vb / cs) ごとの
  拡張子・既定の Compile グロブ・Designer の接尾辞を持ち、slnParser / vbprojParser / targetResolver は .csproj も読む
  (VbprojParseResult.language)。名前は vbproj のままのモジュール・型・設定 (`vbproj.register`・`--no-vbproj`・manifest の
  `op: "vbproj"`) が .csproj も扱う。表記は含まれる言語から作り (projectFilesLabel)、**VB だけのときの出力は C# 対応の前と
  1 バイトも変えない** (手順文は版数の行だけ。フィクスチャ 9 種で旧版と比べて確認)。readEnvironment は C# では `<Import>` を
  読まず `<Using>` (Static / Alias) を imports に、Nullable / ImplicitUsings を足す。environmentSummary の C# は ToolsVersion →
  Visual Studio の既定の C# (12.0 → 5 など)、SDK スタイルは TFM の既定 (net5 → 9 … net10 → 14、netcoreapp3 / netstandard2.1 → 8、
  .NET Framework・netstandard2.0 → 7.3) と「みなす」。designerSummary の `parseDesignerCs` は this. の有無・行をまたぐ
  AddRange・逐語的文字列を読み、C# だけイベント (+=) とハンドラーを要約に載せる (VB の Handles 句と違い本体から見えないため)。
  手順文は `languages` (RenderProcedureOptions) で C# の語句 (SOLUTION_LANGUAGE_TEXT / SOLUTION_VERIFY_LINES) に替える。
  適用は create した .cs を最寄りの旧スタイル .csproj に登録 (infra/vbproj.ts は最寄りのプロジェクトファイルのある
  ディレクトリで止まり、別の言語なら other-language)。新規 .cs の手本なしは UTF-8 (BOM あり) / CRLF (BOM の強制は .vb だけ)。
  dotnet SDK を入れられない環境のため C# のビルドは未確認 (サンプルは tests/fixtures/pack/csharp-legacy・csharp-sdk・mixed)
- 手順文 v10 の「コード中のコメント」(なぜだけ・経緯は changes.md の概要へ・コメントアウトで残さない・既存の修正履歴を
  手本にしない・変更範囲の食い違うコメントは直す) は、AI 役での v9 / v10 比較 (設計書 §17 の 2026-11-02) を根拠に入れた。
  修正履歴のコメントが社内規約で必須のプロジェクトは procedure.md で書き換える (PACK.md に案内)
- 手順文 v13 (v0.28.0、2026-11-21。Cursor の pstack の「人間をボトルネックにしない」から利用者が選んだ): 質問で止めず、
  最も確からしい読み方で変更を出させ、置いた前提を CHANGES の概要に `前提: ` の行で書かせる (概要はコミットの本文になる)。
  質問だけで終えてよいのは判断の原則の 4 つの場合だけで、そのときも 1 つずつ推奨の答えを添えさせる。full に「目的」
  (完了の条件) の節。AI 役での v12 / v13 比較は設計書 §17 の
  2026-11-21 (曖昧な依頼で v12 は 5 回とも質問で止まり、v13 は 5 回とも適用・ビルドの通る changes.md を出した。「2 回直らなければ 3 回目を重ねず前提を
  確かめる」は v12 でも 3 回目を重ねず効き目を示せなかったので、利用者と相談して外した)。変える場合も同じ方法 (/mnt/project-files/procedure-v13-eval/ のスクリプト) で比べる
- 手順文 v14 (v0.29.0、2026-11-21。利用者の「pstack の要素には ashiato が相性が良いのでは」から、役割演技で測ってから決めた):
  動作検証の節 (docs/db/schema.md があるときだけ) に、DB に書き込む動きを変えるときは頼まれていなくても verify.md を
  同じ changes.md で出して完了の条件にする (不具合の修正では直す前なら NG になる手順。DB に書き込まない変更は SQL)
  を足し、見出しの例を「## 1. 受注を登録する」に替えた。v13 でも Opus は 8 回とも出したが Haiku は 4 回中 1 回で、
  v14 で 12 回とも出した (設計書 §17 の 2026-11-21)。verify.md の書き方は変えていない (ashiato の
  test/tazuna-procedure.test.ts の写しはそのまま)。比べ方は /mnt/project-files/procedure-v14-eval/ (出た verify.md を
  SQLite の試験 DB で、AI のコードの動きと元のコードの動きの SQL を流して ashiato verify に通す)
- M365 Copilot Chat の実測 (2026-09-12、設計書 §15.1): 添付ファイル内の指示は「埋め込み指示」として無視され、
  添付の読み取りでは空行・行末空白が落ちる。貼付は約 120K 文字が上限。よって手順文・規約文は本文用テキスト
  (`<出力名>.prompt.md`) で渡す前提 (パック内の埋め込みは貼付運用向けに残す)

### 改名 (petari → tazuna、2026-11-01、v0.15.0)

利用者が選んだ (設計書 §25.8-1・§17)。「ぺたり」が貼り付けのサービスに聞こえるため、統合を機に変えた。
npm の tazuna は 2026-11-01 時点で空き。

- `src/brand.ts`: `TOOL_NAME` / `FORMER_TOOL_NAME` (petari) / `STATE_DIRECTORY` (.tazuna) / `LEGACY_STATE_DIRECTORY`
  (.petari) / `stateDirectoryName`。状態ディレクトリは `.tazuna/` が無く `.petari/` だけがあれば `.petari/` を使い続ける
  (履歴・PC ごとの設定を引き継ぐ。`.tazuna/` は作らない。infra/history.ts の stateDir、init の .gitignore も同じ)。
  グローバル設定も `tazuna/config.json` が無ければ旧名の `petari/config.json` を読む
- 設定ファイルは `tazuna.config.json` (petari.config.json は未公開だったので読まない) と旧名 `slnmix.config.json`
- 規約文 v5 は 1 行目のツール名だけを変えた版 (本文は v4 と同じ)。v4 のハッシュを PAST_PROTOCOL_SHA256 に足し、
  1 行目の版は新旧どちらの名前でも読む。手順文は 1 行目がツール名から作られるだけなので版は上げていない
- パックの git の一覧からは `.tazuna/`・`.petari/` を黙って除く (.gitignore に無くても。履歴は前後のファイルの写し)
- 一時ファイルの接頭辞は tazuna-。差分レポートの掃除は旧版の petari-report-* も対象
- `compat/petari/`: npm の petari 0.15.0 (tazuna を呼ぶだけ。引数はそのまま、`-v` は自分の版と呼び先の版を答える。
  依存は tazuna だけ。ビルドなしの JS。テストは tests/compat-petari.test.ts)。tazuna の tarball には入らない
- 文書のファイル名 (docs/HANDOFF-slnmix-petari-2026-09.md) は他のリポジトリからのリンクを切らないため変えない
- DB の道具の改名 (v0.41.0 / 2026-11-30、利用者が選んだ): ashiato は @tazuna/db (コマンド `tazuna-db`) に改名した
  (別のパッケージのまま。DB のドライバー・接続・ブラウザを扱うので tazuna の依存にしない。設計は ashiato リポジトリの
  docs/security-review.ja.md §10)。brand.ts の `DB_COMMAND` / `DB_PACKAGE` / `FORMER_DB_TOOL_NAME` / `DB_STATE_DIRECTORIES`。
  手順文 v21 はチャットに示すコマンドを `npx tazuna-db` に (ほかの文は同じ。@tazuna/db の packages/db/test/tazuna-procedure.test.ts
  の写しと合わせる)。パックの git の一覧からは `.tazuna-db/`・`.ashiato/` (記録は DB の行の値、保存したログインは cookie) を
  どの階層でも黙って除く (pack-io.ts の withoutOwnFiles)。`tazuna migrate` は ashiato の `npx`・scripts・依存のキー・JS / TS の
  `import ... from "ashiato/vite"` なども知らせる (書き換えない)。設計書の確かめ方の「ashiato」は DB の確かめ方として読み続ける
- `tazuna migrate` (v0.40.0 / 2026-11-30、利用者の「slnmix と petari のものをコマンド一発で置き換えたい」から): 旧名のままでも
  動くことは変えず、そろえたい人が使う。既定は確認だけ (変えるものを並べる)、`--yes` で変える。commands/migrate.ts が
  ①`slnmix.config.json` → `tazuna.config.json` ②`.gitignore` の旧名の行の後に `.tazuna/` の行 (core/migrate.ts の
  addStateDirectoryToGitignore。改行コード・BOM はそのまま。**旧名の行は消さない**: .gitignore は git でほかの PC に届くが
  `.petari/` は作業コピーごとなので、まだ移していない PC で履歴 (コードの写し) が git status に出る。③より先に行う)
  ③`.petari/` → `.tazuna/` ④手を加えていない
  `protocol.md` の削除 (builtinProtocolVersionOf) ⑤PC 全体の設定 (infra/config.ts の globalConfigBase) の `petari/config.json` →
  `tazuna/config.json` を順に行う。新旧の両方があるもの・通常のファイル (ディレクトリ) でないもの (symlink) は変えずに知らせる。
  `procedure.md` (slnmix の頃に利用者が `--print-procedure` で作ったもの) と、git の一覧のスクリプト・設定・文書に残る
  `npx slnmix` など (findLegacyMentions。読み替えは互換パッケージと同じ) は知らせるだけで書き換えない。設計書の状態行
  `<!-- slnmix design: ... -->` は変えない (tazuna がこの形で読む)。テストは tests/migrate.test.ts

### TypeScript 規約

- ESM / NodeNext。相対 import は **`.ts` 拡張子付き** (`rewriteRelativeImportExtensions` で emit 時に .js へ書き換え)
- strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes` + `verbatimModuleSyntax`
- テストは `tests/**/*.test.ts`。バイナリ前提のフィクスチャ (Shift_JIS 等) は `tests/fixtures/`

### §13 未確定事項の決定 (ユーザー承認済み)

1. `init` は独立コマンド。apply 時は状態ディレクトリ (`.tazuna/`・旧 `.petari/`) 不在なら 1 行案内のみ (処理は止めない)
2. `--clip-report` は実装する
3. `historyLimit` の既定は `null` (無制限)。`tazuna list` に合計サイズを表示
4. `show --changes` で保存済み changes.md の CHANGES セクションを表示 (ステップ 5 で最小実装)

## 実装ステップ (§14 準拠) — 全ステップ完了 (2026-08-08)

0. 足場 → 1. パーサ (§3) → 2. マッチング (§6) → 3. エンコーディング保全 (§8) →
4. apply 本体 + history + 失敗レポート → 5. undo/show/list → 6. protocol → 7. Downloads/クリップボード → 8. init/config

実装中に確定した細部:

- パーサ: `## CHANGES` より前の行は無視 (チャットの前置き混入対策)。同一パスの FILE セクション重複はエラー。
  マーカー行の行末空白は許容。開いたブロック内では FILE 行もマーカー以外はすべて本文 (verbatim)
- 寛容パース (§3.5, 2026-08-22 実運用の規約違反対策):
  strict 失敗時のみ `parseChangesRecovering` が lenient 再パースし、**issues ゼロの場合に限り採用**
  (1 件でも残れば strict のエラーへフォールバック = 曖昧解釈で適用に進まない)。
  許容: マーカー記号 5〜16 個・スペース欠落 / 見出しレベルずれ / ブロック外のフェンス行。
  **ブロック本文 (SEARCH/REPLACE/CONTENT) は一切加工しない** (Markdown ファイル対象でも安全)。
  補正内容は適用前に全件表示。FILE 行の操作種別欠落は推定せずエラーのまま。
  あわせて buildParseErrorReport に「規約フォーマットの要点 (再掲)」を同梱
  (チャット側で規約文が要約落ちしていてもレポート単体で再出力依頼できる)。
  規約文 v3: 「出力前の自己チェック」節を追加 (PROTOCOL_VERSION=3、利用者は init 再実行)
- 失敗レポートの自動コピー (2026-08-22 ユーザー承認): config `clipReportOnFailure` 既定 true。
  emitReport 経由の全失敗レポートが対象 (--clip-report は設定によらず常に有効)。
  テストは実行機のクリップボードを汚さないよう各フィクスチャの config で false を明示
- 失敗レポートの診断拡充 (§7, 2026-08-25 実運用事例起点 — M365 Copilot が失敗原因を
  空白/Shift_JIS のバイト差と誤診し、SEARCH の空白調整・純 ASCII 化に 4 往復を浪費して
  未解決のままチャット移行に至ったログを解析して追加):
  ①照合仕様の明記 (空白・エンコ差は吸収済み = 失敗は文字内容の差) ②全ブロック成否一覧
  (別ファイルでは同じ SEARCH が通る、という対比が切り分けの鍵だった) ③all-or-nothing の
  未書き込みをレポート本文にも明記 (端末表示はチャットに貼られない) ④block-not-found に
  実ファイル近傍抜粋 (core/nearest.ts。スコア: trim 一致 3 > 空白圧縮 2 > 不可視文字畳み込み 1。
  抜粋行は AI がそのままコピーする前提で verbatim 厳守・説明は note に分離。全角スペース・
  波ダッシュ/全角チルダ等はコードポイント注記) ⑤ambiguous にマッチ位置の行番号。
  どの行も一致しない場合は「推測で書き換えず最新コードの共有を依頼」と AI に指示する
  (スナップショット陳腐化・チャット添付の要約チャンク欠落への出口)
- 空行欠落の診断 (2026-08-25 実運用フィードバック起点 — スナップショット (repomix 等) の
  変換で空行が落ち、SEARCH に空行 1 本が不足しただけで 2 連続失敗。旧診断文言
  「空白の問題ではない」が誤誘導になった):
  ①nearest.ts を固定幅ウィンドウのスライド照合からギャップ許容アラインメント
  (fit alignment: SEARCH 全行を消費、実ファイル側の開始位置は自由。スコア: trim 一致 6 >
  空白圧縮 4 > 不可視文字畳み込み 2 > 置換 -2、gap -3。置換 > gap×2 で不一致行も「!」の
  まま同じ行に並べる。DP セル数上限 20M で SEARCH 側を切り詰め) へ変更 — 1 行の過不足で
  位置合わせ全体がずれ別の類似箇所 (End Sub 等) を抜粋する問題の根治
  ②実ファイル側にだけある行は「+」印で抜粋に含め、空行なら専用注記。SEARCH 側の余分な
  空行は unmatchedSearch として報告 (空行は lineHits 対象外のためここが唯一の出口)
  ③near-miss 自動サジェスト: SEARCH 全行が順序どおり存在し differ ゼロなら「+ の行も含めて
  抜粋をコピーすれば一致」と機械的に提示 (全部空行なら空行欠落を名指し)
  ④照合仕様の文言を修正: 「空行は内容のある 1 行として数える」を明記し、「行の文字内容
  そのものが異なる」を「文字内容か行の構成 (空行を含む行の過不足)」へ
  ⑤検証結果一覧の末尾に「残る N ブロックの修正で全体が適用可能」の構造化サマリ
  ⑥SEARCH が全滅 (window null) のときは REPLACE 側でも近傍推定 (matchCount>=1 のみ採用)
  し「REPLACE 側の内容に近い実ファイル領域」として提示 (適用済み・スナップショット陳腐化の
  切り分け材料)。抜粋の前後コンテキストは 2 行 → 4 行へ拡大。
  発生源の調査結果: slnmix はファイル内容を verbatim 埋め込みで空行を落とさない
  (修正不要。デコード decodeSourceBuffer・資格情報マスキングにも行操作なしを確認済み)。
  本家 repomix は output.removeEmptyLines: true 設定で空行が落ちるため init で検知していた (v0.15.0 の init は repomix の設定を扱わないため廃止。空行の差は blank-insensitive で吸収される) が、
  当該プロジェクトにはこの設定が無かった (2026-08-25 利用者確認)。よって真因は
  チャットサービス側 (M365 Copilot) の添付・長文処理での空行喪失が最有力 —
  「規約文が要約チャンク化で落ちる」既知問題 (2026-08-10) と同じ経路。発生源での防止は
  不可能なため、レポート側の + 印 + 修正ヒント (1 往復で自己解決) が防衛線になる。
  2026-08-30: 診断での 1 往復すら手間なため、4 段目 blank-insensitive で往復なしに
  吸収する方針へ (下記「マッチング」参照)。nearest の診断が空行差を報告するのは
  「空行以外にも差がある」ケースだけになったため、空行ヒントの文言を「空行の差は
  自動吸収されるため原因は他の行」に修正 (旧文言のままだと誤誘導になる)
- マッチング: 段階ごとに一意性判定 (exact で 1 件なら trim 段階の曖昧さは不問)。
  trim-all の再インデントは「非空行の最長共通空白プレフィックス」を基準に置換 (相対インデント維持)
- 空行差無視マッチ (blank-insensitive, 2026-08-30 上記の空行欠落事例の恒久対策):
  SEARCH マッチングを exact → trim-end → trim-all → blank-insensitive の 4 段構成に。
  4 段目は SEARCH と実ファイルの双方から空行 (trim で空) を除いた行列を trim-all 比較で
  連続一致探索し、一致数 1 のときのみ成功 (2 件以上は ambiguous、positions は元行番号)。
  マッチ範囲は最初と最後の非空行で囲まれた元ファイル範囲 (内部の空行は含む、外側の空行は
  含まない = SEARCH の先頭/末尾の空行は照合範囲外)。SEARCH が空行のみなら試行しない。
  REPLACE は trim-all と同じ reindent を適用し、REPLACE 側の空行はそのまま挿入する
  (勝手に削ると意図的な空行挿入まで潰れるため)。既存 3 段の挙動は不変 (段階順フォールバック)。
  blank-insensitive での適用が 1 件でもあれば dry-run / 適用サマリの末尾に注記 1 行
  (report.ts の buildBlankInsensitiveNote。git diff での空行並び確認を促す)。
  fuzzy マッチ (編集距離・類似度) 不採用の方針は維持 — 空行無視は決定論的で
  コードの意味を変えない差だけを許容する線引き。
  未対応 (意図的スコープ外): 適用済み判定 (findContentStage / contentEqualsStage) への
  空行無視比較の追加。blank-insensitive で適用された REPLACE は verbatim で挿入されるため
  再実行時は既存段階の存在チェックでほぼ拾える
- 適用済み検出・冪等性 (§6.1, v0.3.0 / 2026-08-11 実運用フィードバック起点):
  SEARCH 不一致時に REPLACE ブロック全体の存在を追加チェックし、あれば「済み」として成功扱い。
  比較は既存 3 段 + ws-collapse (行内連続空白の圧縮。スキップ判定専用で SEARCH マッチには不使用)。
  空・空行のみの REPLACE は判定対象外。rewrite/create は全文一致、delete は対象なしで「済み」。
  failed が 1 件でもあれば書かない all-or-nothing は維持。全件済みなら履歴を作らず exit 0。
  真の不一致には「基準スナップショットずれの可能性」ヒントを付す。
  (旧・既知の限界だった REPLACE ⊇ SEARCH の追記型ブロックの重複適用は v0.10.0 で対処 — 下記)
- 二重適用の防止 (v0.10.0 / 2026-09-29 実運用事例起点 — RDP 越しに changes.md を受け渡す
  運用で、適用済みの changes.md を取り違えてもう一度当て、追記型ブロックの Sub が重複して
  ビルドエラーになった):
  ①**追記型ブロックの適用済み判定** (matcher.ts の findInsertionPresenceStage):
  SEARCH が一意に一致しても、挿入しようとしている行が一致範囲を内側に含む形で既にあれば
  「済み」(AlreadyAppliedBlock.insertion)。一致範囲の外に内容のある行を足すものだけが対象
  (書き換え・空行追加のみは対象外)。比較は空行を除いた行列 × exact / trim-end のみ —
  インデント違いを同一視すると入れ子の End If 補完を外側の End If で「済み」と誤判定するため。
  候補は reindent 済み置換行と REPLACE 原文の両方 (前回 trim-all 補正で入った場合と
  原文のまま入った場合)。ambiguous 時の判定は入れない (失敗のままで安全側。R が別の場所に
  あるだけで「済み」にすると正当な修正を黙って落とし得る)
  ②**指紋による再適用防止** (core/fingerprint.ts + history.ts の findAppliedHistory):
  パース後の変更内容の SHA-256 を manifest の changesFingerprint に記録し、同じ指紋の
  未 undo 履歴があって**なお書き込みが発生する**ときだけ止める (exit 1、--force で解除、
  --dry-run は警告のみ)。全件済みで書き込みなしの再実行は従来どおり exit 0 (既存の冪等性
  テストの挙動を維持)。undo は manifest に undoneAt を追記して対象外にする。旧形式の
  manifest は保存済み changes.md を再パースして算出 (過去分にも効く)。指紋は前置き・概要・
  改行コード・寛容パースの補正に依存しない。ファイル名の `(1)` 等は自動検出の
  `changes*.md` がもともと許容している
- 引数なし実行の自動検出は Downloads + プロジェクトルート直下の changes*.md (直近 30 分・最新優先)。
  自動検出由来は適用成功後に削除 (原本は履歴に保存済み)。全件済みで履歴を作らなかった場合は残す
- 履歴: before 保存 → 書き換え → after+manifest の 2 段階 (`beginHistory`/`finishHistory`)。
  manifest に `applied` フラグ (undo が --partial 適用を正しく巻き戻すため)
- undo も all-or-nothing (before 欠損を全件検証してから書き込み)
- Downloads 由来の適用成功後は元ファイルを削除 (原本は history に保存済み)
- 失敗レポートは SEARCH と REPLACE の両方を引用 (単体で AI に貼り返せるように)
- `tazuna watch` (v0.12.0 / 2026-10-11、往復の手作業削減): 新着検出は core/watch.ts の
  純粋な状態機械 (開始時の一覧は対象外 / 同じ mtime・size を 2 回観測で確定 / 0 バイトは待つ /
  渡したものは印が変わるまで再度渡さない / 消えたら忘れる)。I/O は 1 秒間隔のポーリング
  (fs.watch はプラットフォーム差があり、ネットワークドライブ上の Downloads では通知が来ない
  ことがあるため不採用。ディレクトリ 2 つの readdir + stat なので負荷は無視できる)。適用は
  applyCommand の第 2 引数 `detected` (自動検出と同じ source 種別 = 成功後に履歴へ移動) に
  `--yes` で渡すだけで、検証・レポート・指紋の二重適用防止は apply と共通。`## CHANGES`
  見出しの無いファイル (直下の変更履歴 CHANGES.md 等) は当てない (hasChangesHeading)。
  `--partial` / `--force` は受け付けない (確認なしの部分適用・再適用をしない)。
  SIGINT は once で受けて現在の適用の完了後に抜ける (2 回目の Ctrl+C は即終了)
- watch の往復を楽にする (v0.22.0 / 2026-11-04、利用者が全体の改善案から選んだ):
  ①**結果の知らせ**: apply の本体を `runApply` (結果の種類 ApplyOutcomeKind・書いたファイル数・レポートを
  コピーしたか を返す) にし、`applyCommand` はその終了コードを返すだけ。watch は結果ごとにターミナルのタイトル
  (term.ts の setTerminalTitle。Windows は process.title = コンソールのタイトル、ほかは OSC 0 + XTWINOPS 22/23 で
  退避・復元。非 TTY では何もしない)・ベル (ringBell。`--bell` のときだけ。既定で鳴らすのは利用者が要らないと判断)・強調表示の結果の行 (describeWatchResult。純粋関数)
  を出す。通知の外部コマンド (トースト) は使わない (審査の説明が増えるのと、実機で確かめられないため)
  ②**当てなかった changes.md の片付け** (infra/unapplied.ts): Downloads 由来で failed / already-applied / duplicate の
  ものを状態ディレクトリの unapplied/ へ `YYYY-MM-DD_HHmmss_<元の名前>` で移す (rename、別ドライブなら写して元を消す。
  消せなければ写しを消して残す)。プロジェクト直下のものは動かさない (手で直しながら保存のたびに当て直す使い方を残す)。
  --dry-run では動かさない。移すのは結果を出してから 15 秒後 (WatchOptions.tidyDelayMs。テストは 0)、同じ時刻・サイズで
  残っているときだけ (別のリポジトリの watch が同じファイルを当てる分を待つ。0.26.0 からは watch は 1 つだけなので、手で実行する
  tazuna と前の版の watch のため。同じ名前のファイルがあると ③ で見分けられず、
  すぐ移すと向こうが当てられなかった。別視点のレビューで再現)。置き場は `isInsideRoot(root, join(dir, "x"))` で置き場自身の
  symlink も確かめる。二重適用で止めたときの「--force を付けて再実行」は watch では出さず、移したときに移した先のパスで
  コマンドを示す (describeTidy)。--root 付きで始めた watch は案内するコマンドにも --root を付ける。runApply の例外は
  kind "error" (読めなかったとは書かず git diff を促す) ③**別のリポジトリ向けらしい changes.md** (core/other-repo.ts の looksLikeOtherRepository): 検証の
  失敗が target-missing だけ、replace / rewrite が 1 つ以上、挙げたファイルがルートに 1 つも無く、replace / rewrite の
  対象と同じ名前のファイルが git の一覧 (infra/git.ts の listGitFiles。pack-io.ts から移した。前の条件を満たしたときだけ求める) に無いときだけ。watch は
  当てずレポートも出さず (クリップボードを上書きしない) Downloads に残す (kind "other-repo")。手で実行した tazuna は
  注記してから従来どおりレポートする。同じ名前があればフォルダの書き違いとみなす。create だけのものは見分けない
- 1 回の適用 = 1 コミット (v0.23.0 / 2026-11-05、利用者が「次の適用の前にコミット」を選んだ): `tazuna commit` と config の
  `git.commitEachApply` (既定 false)。**当てた直後ではなく、次の changes.md を当てる直前に前回の分をコミットする**
  (直後にコミットすると git diff が空になり「git diff で確かめてからビルド」の流れが崩れるため)。最後の回は tazuna commit で締める。
  メッセージは core/commit-message.ts の buildCommitMessage (概要の最初の 1 文が件名、残りが本文、末尾に
  `Tazuna-History: <id>`。プロンプトは変えていない)。コミットの本体は infra/git.ts の commitPaths (ls-files で追跡中 +
  ignore されない新規に絞る → 新規だけ git add → status で変更が無ければ nothing → `commit --only --no-verify -F -`)。
  **フックは動かさない** (`-c core.hooksPath=<存在しない一時ディレクトリ>` + `--no-verify`。確かめる前の changes.md が
  .husky/ などを書き換えていても動かさない)、`GIT_LITERAL_PATHSPECS=1`、メッセージは標準入力。結線は
  commands/commit-apply.ts (lookupPendingCommit / commitPending)。manifest に適用時の `gitHead` (rev-parse。毎回記録、
  コミットが無ければ null) と `committed` を足し、自動のコミットは HEAD が動いていれば (利用者が自分でコミットした・
  ブランチを変えた) 見送る。manifest のパスは invalidPathReason で検証する。コミットできなければ次を当てない
  (ApplyOutcomeKind "commit-failed"。watch は Downloads に残す)。コミット済みの履歴は undo しない (git revert を案内)。
  push・stash・ブランチ操作はしない (エージェントの領域に踏み込まない線引き)。テストは tests/commit.test.ts
- 件名と差分の案内 (v0.24.0 / 2026-11-06、watch で開発を始めた利用者の「コミットメッセージを考えるのと、差分の見方で
  迷う」から): ①規約文 v6 で概要の 1 行目を 40 文字以内の変更の要約 (「〜を追加」) にさせ、buildCommitMessage は
  「**変更概要**」「変更概要: 」などの見出し (SUMMARY_LABEL) を件名から外す ②適用の結果の一覧にファイルごとの
  増減の行数 (lineChangeLabel。core/diff.ts の countLineChanges) を出し、案内を「VS Code のソース管理、または tazuna show」に
  ③Windows で vscodeCommand が既定の "code" なら show が既定のインストール先の Code.exe を探す (findWindowsVscode。
  環境変数はドライブからの絶対パスだけ)。Code.exe は VS Code が開いていないと本体として動き続けるため、切り離して起動する
  (launchDetached。待つと show が VS Code を閉じるまで終わらない)。Windows の実機では未確認。テストは tests/diff-guide.test.ts
- watch は同じダウンロードフォルダに 1 つだけ (v0.26.0 / 2026-11-14、同じプロジェクトの 2 か所で watch を起動して
  1 つの changes.md が両方に当たった利用者の事例から): infra/watch-lock.ts。watch は始めるときに一時フォルダの
  `tazuna-watch-<sha256(uid + Downloads の realpath (win32 / darwin は小文字))の 16 桁>.json` へ印 (token・pid・root・startedAt)
  を書き、前の印を置き換える (別名に wx で書いて rename。Windows で相手が読んでいる瞬間の EPERM / EBUSY は再試行)。
  前の watch は毎回の観測と各 changes.md の直前に checkWatchLock で印を読み、token が違えば当てずに終了する
  (describeTakeover。exit 0)。**後から始めた方に切り替える**のは、閉じ忘れた端末を探さずに済み、残った印で始められなく
  なることもないため (始めさせない案・両方動かして先着 1 か所の案と並べて利用者が選んだ)。印は開始時の一覧より先に
  書く (前からあるものは新しい方が当てず、後に届いたものは前の方が当てる前に気づく)。前の watch が動いているか
  (describeHandover で切り替えたと表示するか) は PID の存在 + 印の更新時刻 60 秒以内 (自分の印なら 10 秒ごとに utimes)。
  印が消えていれば wx で書き直し、壊れた・自分のもの (uid) でない印は unknown として読み飛ばす。終了時は自分の token の
  ときだけ消す。0.25.0 以前の watch とは見分けられない。片付けの 15 秒の猶予は、手で実行する tazuna と前の版のために残す。
  テストは tests/watch-lock.test.ts と tests/watch.test.ts (同じ Downloads の 2 つの watch)
- watch の画面のコマンド (v0.27.0 / 2026-11-21、利用者の「pack を打つタブと watch のタブの 2 つが面倒」から):
  watch の画面で 1 文字打って Enter で `p` パック (packCommand。その端末で `tazuna pack` と打つのと同じ。--root 付きの watch は
  `[root, "--root", root]`)・`c` 前回のパックで貼るものをもう一度コピー (commands/watch-pack.ts。ルートの repomix-output.xml と
  .prompt.md を読み、planHandoff で pack と同じものを決める。本文用テキストはパックの更新時刻 - 2 秒より古ければ前の回のものとして
  使わない。パックの後に当てた回数 (countAppliesSince。manifest は非信頼入力として形を確かめる) があれば作り直しを促す)・
  `b` ビルド (buildCommand。案内は findTargetQuietly で .sln / .vbproj / .csproj が見つかるときだけ。利用者が選んだ。**適用の後に
  自動でビルドはしない**)・`h` 一覧。キーの一覧は開始時と、結果のたびに 1 行 (describeWatchGuide) で出す (利用者の希望)。
  **raw モードにしない** (core/watch-keys.ts の冒頭): Ctrl+C がキー入力になってパック・クリップボード・MSBuild の同期処理の
  途中で止められなくなる・Git Bash (mintty) で読めない・誤って画面に貼り付けた文章の中の 1 文字に反応するため。readline を
  terminal: false で使い (infra/watch-keys.ts)、50 ミリ秒以内にまとめて届いた行を 1 回の入力とみなして、内容のある行が 2 行以上なら
  貼り付けとして何もしない。NFKC で全角 (IME がオンのときの ｐ)・大文字をそろえる。コマンドは観測の間に順に行い (適用の最中に
  打ったものはその後。同じものは 1 回にまとめる)、打つと観測の待ちを切り上げる。標準入力は cli が `input: process.stdin` で渡し、
  指定がなければ読まない (テストで実行機の標準入力を読まないように。pack / build / writeClipboard / buildAvailable もテスト用に
  差し替えられる)。Windows の実機では未確認 (コンソールの行入力・IME・Ctrl+C)。テストは tests/watch-keys.test.ts
- watch の p・n で設計書を番号で選ぶ (v0.42.0 / 2026-12-07、利用者の「途中段階の design があるとパック化できない。watch の p でも
  選べると助かる」から): 引数なしの tazuna pack は draft か前提が未承認の設計書 (テスト・記録の段の設計書) が 2 件以上あると
  `--design <名前>` を求めて止まる。docs.ts の decideMode はそのエラーに候補 (choices: what + designs。ambiguous) を添え (文面は同じ)、
  p は先に commands/watch-pack.ts の findPackChoices (lookupFlow + decideMode。pack と同じ決め方) で確かめ、候補があれば番号付きで出して
  次に打った 1 行 (core/watch-keys.ts の pickWatchChoice: 番号 (全角も)・名前。ほかは選ばずにやめる) で選んだ設計書を `--design <名前>` で
  packCommand に渡す (packCommand は同期のままにするため、パックの途中で聞かずに前に確かめる。設計書の読み直しは 1 回増える)。
  n は runFlowNext の NextOptions.choose (承認を待つ設計書、無ければ実装の段の設計書が複数のとき) で同じく選ぶ。CLI の pack / flow next は
  今までどおり名前の指定を案内する。watch の「次の 1 行」の答え (pendingAnswer) は WatchInput を受け取る形にした (nextLine)。
  テストは tests/watch-choose.test.ts (設計書の並びは localeCompare なので、ja のロケールでは漢字の順が変わる。番号を決め打ちしない)
- まとめてコミット (v0.25.0 / 2026-11-06、利用者が「実装と docs の整理が別の changes.md・別のコミットになる」点から選んだ):
  infra/history.ts の findUncommittedApplies が、直近の適用から遡って同じ gitHead の未コミットの履歴を集める (コミット済み・
  HEAD が違う・HEAD の記録がない履歴の手前で止める。記録のない古い履歴まで遡ると、とうにコミットしたファイルの関係のない
  手修正を入れるため)。commit-apply.ts の PendingCommit は ids / label を持ち、buildBatchCommitMessage (件名は最初の回、本文は
  各回の件名の箇条書き、トレーラーは各回) でまとめる。`tazuna commit -m` は withSubject で件名だけを替える。自動のコミット
  (commitEachApply) も同じ探し方 (設定ありなら前の回はコミット済みなので 1 回分になる)。
  公開前の別視点のレビューで直したもの: 書いたファイルがどれも HEAD と同じ回 (VS Code の「変更を破棄」で戻した) は
  2 回以上のときに外す (infra/git.ts の changedPaths。外さないと取り消した回の件名がコミットの件名になり、設定ありでは
  "nothing" の回が次の回とまとまった。`--untracked-files=all` で利用者の status.showUntrackedFiles によらず作ったファイルも見る。
  git status はリポジトリの最上位からのパスなので `rev-parse --show-prefix` の分を外す)。commitPaths は git の一覧を manifest の
  パスと名前の一致で絞る (onlyNamed。manifest に `.` を書くと未追跡のファイルまで git add した。0.23.0 から)。manifest のパスは
  posix.normalize で git の返す形にそろえ (`./a.txt`)、大文字小文字は core.ignorecase のときだけ同一視する。
  pruneHistory はまだコミットしていない回を消さない。countLineChanges は diffLines が打ち切ったとき null (行数を出さない)
- `tazuna verify` (v0.30.0 / 2026-11-28、利用者の「人がコードを全部読まずに品質を上司に示したい」から。設計は
  Claude Docs の「検証レポートの設計」の段 1。ashiato verify の組み込みは未着手 (ashiato verify は人が画面を操作する対話型で、
  watch の入力との取り合いと結果の読み方を決めてから):
  PC ごとの設定 (globalConfigPath の `verify`。infra/config.ts の readGlobalVerify) に書いた手順 (core/verify-config.ts。
  `builtin: "msbuild"` か command + args。projects の root で切り替え) を順に走らせ、`.tazuna/reports/<日時>.json` と `.md` に記録する
  (infra/verify.ts)。**手順はリポジトリの設定・状態ディレクトリの config.json からは読まない** (changes.md で書き換えられる場所に
  走らせるコマンドを置かない。プロジェクトの設定に verify があれば案内だけ出す)。設定が無ければ .sln / .vbproj / .csproj が
  見つかる所でビルドだけ。command はコマンド名か絶対パス (相対・UNC・.ps1 / .js / .py などを拒否)。Windows の .cmd / .bat は
  npm / npx (node の隣の npm-cli.js) と cmd-shim の入口 (中の JS を同じ node で) だけ起動し、ほかは拒否 (シェルを通さない。
  infra/verify-process.ts の resolveStepCommand。拡張子は PATHEXT にあるものだけを拡張子とみなす)。標準入力は ignore、出力は行ごとに
  UTF-8 → Shift_JIS で読み term.ts で表示。時間の上限 (既定 1800 秒) と Ctrl+C は子プロセスごと止める (Windows は taskkill /T、
  5 秒後に /F)。失敗したら後の手順は not-run。
  ①**走らせる前の確認** (core/verify-gate.ts の isDefinitionFile。ファイル名だけで決める: MSBuild の定義・package.json・テストの設定・
  スクリプト・CI・`node_modules/` の中 (.gitignore で git の差分に出ないため、適用が書いたときだけ見つかる)) + 手順の引数・コマンドが
  指すルートの中のファイル。比べる元は HEAD (git status + cat-file blob) と、前回の検証の記録より後の適用が書いたもの (履歴の before。
  commitEachApply で定義の変更が先にコミットされても見落とさない)。差分 (renderUnifiedDiff) を見せて y で OK、OK は
  approvals.json に パス + sha256 + 人 (git の user.name か OS のユーザー名) で残し、同じ中身は聞き直さない。標準入力が端末でなければ
  確かめるものがあるとき走らせない。watch の `v` は次の入力行で答える (y / yes だけ OK)
  ②**結果** (core/verify-results.ts。core から pack/xmlReader.ts を import する唯一の所。純粋): JUnit XML・TRX・Playwright の JSON・CTRF・
  e2e の report.json。結果のファイルは root の中の通常のファイル・64MB 以下・手順の開始 - 2 秒より新しいものだけ。exit 0 でも
  失敗があれば failed、0 件は注記
  ③**AI に渡す文面**: 失敗の文面 (buildStepFailureText) は**全体を** maskCredentials (strict) で伏せる (コマンドラインに秘密が
  入り得るため。記録の command も伏せる)。msbuild の失敗は build と同じ composeBuildErrorReport。通ったときも短い報告をコピー
  ④**コミットへの記録**: 走らせる前に HEAD との差分のファイルの sha256 を取り (takeSnapshot。.tazuna/・.petari/ は除く)、
  lookupPendingCommit が verifiedTrailerFor でコミットするファイルと突き合わせて `Tazuna-Verified:` を足す (matched: 手順ごとの
  `key=ok|通過/件数|ng(...)|-|stopped` + files=<12 桁> + report=<id>。通らなかった回は先頭に failed / stopped。中身が違えば stale、
  記録が無ければ none)。**このリポジトリに記録が 1 つも無ければ書かない** (従来のコミットのテストと出力を変えない)。
  検証の最中にファイルが変わったら changedDuringRun に残す。記録は改ざんを防がない (PC の利用者は書き換えられる。
  SECURITY-REVIEW §10)。
  ⑤**人が確かめる印** (core/verify-flags.ts の findReviewFlags。HEAD との差の行だけを見る。字下げ・移動だけの行は数えない):
  tests (テストのファイルの削除・Assert / expect などの行やテストの宣言の削除・書き換え・skip / only / Ignore の追加・verify.md の
  期待の削除)・db (足した行の SQL の書き込み。複数語の形は大小を問わず、1 語は大文字だけ (VB の文字列の連結で行が分かれても拾う)・
  ExecuteNonQuery など)・ops (Process.Start・Shell・削除・通信・レジストリ・接続文字列)・review (tazuna.config.json の
  `review.paths` / `review.words`。チームで共有する規則なのでリポジトリの設定に置く。変えると定義の変更として走らせる前に見せる)・
  untested (results のある手順があるのに、コードだけ変えてテストも verify.md も変えていない)。db / ops はテストと文書を見ない。
  **ops だけは走らせる前に** 定義の変更と一緒に見せて y を待つ (テストから呼ばれると走らせた時点で動くため)。ほかは通った後に
  見せて承認を聞き、断れば未承認のまま記録する。承認は approvals.json に kind "review" + 印の指紋 (種類・パス・理由・行の中身。
  行番号は入れない) で残し、同じ中身は聞き直さない。表示・記録の行は maskCredentials で伏せる (レポートを上司に渡すため)。
  コミットには `Tazuna-Approved: defs=N db=N … report=<id> by=名前` (未承認があれば `pending <未承認の数> report=<id>`)。
  ⑥`git.requireVerified` (.tazuna/config.json。既定 false): lookupPendingCommit が unverifiedReason (none / stale / 通っていない /
  未承認) なら kind "unverified" を返し、tazuna commit は exit 1、自動コミットは commit-failed で次を当てない。
  Windows の実機では未確認 (.cmd の解決・taskkill・MSBuild の出力の cp932)。テストは tests/verify.test.ts
- 開発の流れ・前提の承認 (v0.31.0 / 2026-11-28、利用者の「AI に 前提 → テスト → 実装 → 判定 → 記録 の流れを守らせたい」から。
  設計は Claude Docs の開発の流れの設計 (https://claude.ai/artifact/HopCMqiTYJ3b3VfgNEaXEV) の段階 1 (前提を形にする)。段階 2a (テストの段・適用の関所) は v0.32.0、段階 2b (今のコードで落ちるかの確かめ・ID ごとの結果) は v0.33.0、段階 2c (業務ルールの例) は v0.34.0、段階 3a (記録の段・文書の検査) は v0.35.0、段階 3b (コメントの検査・厳格) は v0.37.0、段階 3c (変えた行がテストで動いたか) は v0.38.0、段階 4 (途中からの導入・区分) は v0.39.0 (下記)): 設計書のひな型 v5 に §1-4 業務ルール (`| ID | ルール(〜のとき、〜する) | 確かめ方 |`) と §1-5 操作の場面
  (`| ID | 場面 | 前提 | 操作 | 期待する結果 | 確かめ方 |`) を足し、仕様書の §3-4・§7・§10 にも ID の列を置いた。
  core/flow.ts の parsePremise は**最初の列が R-n / S-n の表の行だけ**を読み (どの章でもよい。見出しで列を読む。HTML コメントと
  コードブロックの中は読まない)、前提 = 目的 (§1-1)・やらないこと (§1-2)・その行。指紋 (premiseFingerprint) は空白・空行・表の
  書式に依存しない。同じ ID が 2 つ・ひな型のまま (山かっこの中に日本語)・中身が空は承認しない (error)、確かめ方の無い行は警告。
  **R / S の行が 1 つも無い設計書は枠組みの外** (今までどおり状態行だけで決まる。既存の設計書の挙動は変えない)。
  承認は `tazuna flow next [<設計書>]` (watch の `n`) が前提を見せて y を待ち、状態ディレクトリの flow.json (infra/flow.ts。
  非信頼入力として形を確かめ、キーは Object.create(null)) に 指紋・人 (git の user.name か OS のユーザー名)・行の中身を残す。
  端末でなければ承認しない (verify と同じ)。changes.md は状態ディレクトリを書けない (0.22.1) ので AI が承認を書くことはない。
  承認し直すときは前回からの変更 (diffPremise) を見せる。docs.ts の isPendingDesign: ID のある設計書は承認済み (指紋が一致) でなければ
  ready でも design モードのまま (承認の後に変われば戻る)。`--mode full` の明示は通す (トレーラーに unapproved と残る)。
  コミットには ID のある設計書ごとに `Tazuna-Flow: <設計書名> premise=<指紋 12 桁|unapproved|changed>` (ID のある設計書が無ければ
  書かない = 従来のコミットと同じ)。`tazuna flow` / `flow status` は各設計書の状態と次にすることを出す。
  手順文 v15 は docs 連携の節にだけ ID の扱い (design で ID を振る・振り直さない・廃止・承認まで実装しない・CHANGES の概要の
  「ID: 」の行・テスト / verify.md / 手動確認の名前の先頭・理由のコメント・前提の変更は表だけの changes.md) を足した
  (docs 連携の無い本文は版数の行だけ)。AI 役での v14 / v15 比較は設計書 §17 の 2026-11-28 (design で 5 件とも R / S を確かめ方つきで書き、
  必須の確認事項は増えず、実装で「ID: 」の行・verify.md の見出し・理由のコメントに ID が付いた)。変える場合も同じ方法
  (/mnt/project-files/procedure-v15-eval/ のスクリプト) で比べる。テストは tests/flow.test.ts
- 開発の流れ・テストの段 (v0.32.0 / 2026-11-29、設計の段階 2a。利用者の「md で確実に管理できなければ SQLite でも」には、正本を md と
  テストのコードに置き、対応表を毎回ファイルから作る方針で答えた (DB を持つと正本が 2 つになり、AI の書いたものと食い違う)):
  ID のある設計書は 前提 → テスト → 実装 の段を進む (commands/flow.ts の FlowDesign.stage)。前提の段 = 前提が未承認か承認の後に変わった。
  テストの段 = 前提は承認済みで、テストが未承認・承認の後に変わった (changed)・前提を承認し直して古い (outdated。承認したときの前提の指紋と違う)。
  確かめ方が手動だけの設計書はテストの段を飛ばす (前提の承認と同時にテストも承認として記録)。
  **ID を指すテスト** (core/flow-tests.ts の findIdReferences): git の一覧 (infra/git.ts の listGitFiles) のうち isTestPath と `*.verify.md`
  (`.tazuna/`・`.petari/`・`checks/*.sql`・1MB 超・NUL・symlink は読まない)。テストのファイルはどの行でも `S-3` (後ろが空白・区切りの記号・
  日本語のときだけ。`"S-1"` のテストのデータや `S-1.5` は拾わない) と `S3_` / `S3_R2_` (小文字も日本語も無い名前 `S3_BUCKET` は定数として除く)、
  verify.md は見出しの行だけ (コードブロックの SQL のコメントは見ない)。対応表 (buildCoverage): 自動にはテスト、DB には verify.md が要り、
  手動は設計書の行が確認の項目。足りない・確かめ方が決まっていない行は error でテストを承認しない。無い ID・廃止の ID を指すものは警告。
  テストの指紋 (testsFingerprint) は ID を指すファイルの パス + sha256 の並び (ファイルの単位。2 つの設計書のテストが 1 つのファイルにあると
  両方の承認が外れるため、手順文で設計書ごとに分けさせる)。ID は設計書をまたいで重ならないようにする (重なれば前提を承認しない)。
  承認 (`flow next` の 2 回目) は flow.json の tests に指紋・ファイルごとの sha256・ID ごとの名前・前提の指紋を残し、承認し直すときに
  diffTests で変わった所を見せる。`tazuna flow back` は 実装 → テスト (テストの承認を取り消す)、テスト → 前提 (両方)。取り消した承認は
  revokedAt を付けて残す (変わった所を見せるのにだけ使う)。
  **パック**: docs.ts の decideMode はテストの段の設計書があれば tests モード (`--mode tests` / `--design` でも)。手順文 v16 の tests モードは
  ID ごとのテスト・verify.md だけを出させ (今のコードでは失敗するように・実装のコードは足さない・テストのファイルは設計書ごと・
  「継続判定: テスト確定」)、テンプレートの末尾の `{{FLOW_SECTIONS}}` に実装の段 (承認済みのテストを変えない・食い違いは変更を出さずに
  知らせる) と quick の節。`<flow>` (renderFlowBlock。伏せる) に今の段・ID ごとの確かめ方とテスト・変えてはいけないファイル。
  `--quick` (--task 必須。design / tests / --design と併用不可) は段を分けない小さな変更。どの段のパックを作ったかを flow.json の
  session に書く (--print-prompt では書かない)。
  **当てる前の段の検査** (core/flow-gate.ts の checkStage。apply.ts の計画の前と後): 種類は docs (`docs/`・設計書 / 仕様書のディレクトリ・
  引継ぎ書)・test (isTestPath と .verify.md)・check (`checks/*.sql`。いつでも可)・code。前提 = docs、テスト = docs + test、
  実装 = docs + code、quick = 全部。段は chooseStage (session の設計書の今の段 > 前提の段 > テストの段 > 実装)。
  前提 (表) を変える設計書の変更と code / test を混ぜたものは mixedPremise。厳しさは tazuna.config.json の `flow.strictness`
  (`record` = 記録。既定、当てて履歴の manifest.flow と Tazuna-Flow の outside に残す / `standard` = 標準、buildStageReport を出して
  何も当てない。日本語の 記録 / 標準 も可)。**changes.md が設定の flow を変えるものは厳しさによらず当てない** (flowSettingsChanged。
  壊した JSON も flow があれば変えるとみなす)。コミット (commit-apply.ts) は使った回の manifest.flow (readApplyFlowRecord で形を確かめる) から
  `Tazuna-Flow: <設計書名> stage=<当てたときの段> premise=<…> tests=<指紋 12 桁|unapproved|changed|outdated>[ outside=N]`。
  手順文 v16 の AI 役の確かめ (/mnt/project-files/procedure-v16-eval/) は設計書 §17 の 2026-11-29。テストは tests/flow-stages.test.ts
- 開発の流れ・判定 (v0.33.0 / 2026-11-29、設計の段階 2b。設計書の「機械が判定する」(テストが今のコードで落ちる・実装の後に通る)
  と「ID ごとの対応表」): verify の結果のファイルのテストを 1 件ずつ読み (core/verify-results.ts の TestCounts.cases。名前は入れ子の
  スイートの名前を「 > 」でつなぐ。JUnit は testsuites 直下の testcase (node --test のファイルの読み込みの失敗) も読む)、記録には
  ID の付いたものとテストのファイルのパスの名前で失敗したものだけを残す (core/flow-results.ts の isRelevantCase)。ID は
  flow-tests.ts の idsInName (テストのファイルと同じ書き方)。判定 (buildFlowVerify。純粋): 前提を承認した設計書ごとに
  (commands/flow.ts の flowVerifyInputs / toDesignInput)、確かめ方が自動の ID の結果を judgeAuto (1 件でも落ちれば failed。
  名前に ID の無い失敗はファイルのパスがその ID のテストのファイルなら file。結果を出す前に手順が失敗したら blocked) で出し、
  段で読む。テストの段 (テストが未承認・outdated) は failed / blocked が red (正しい)、すべて通れば green (要確認)、
  前回のテストの承認 (取り消し・古くなったものも) と名前とファイルの中身が同じ ID は kept (確かめない。flow back・前提の承認し直しで
  実装済みの分が通るのは正しいため)。実装の段 (approved) と changed は ok / ng。**ID ごとに見る**のは、境目の「当たらない側」の
  テストが今のコードでも通るため (2a の評価で AI が自分から書いた)。結果を出す前に手順が失敗した ID はテストの段では blocked (確かめられない。red にしない: 2b の評価で、
  node --test の junit が結果の置き場のフォルダが無いと止まり、それがすべて「落ちる」に数えられたため。ビルドの要る言語で新しい名前を
  呼ぶテストはこの形で、承認ではそれを知らせ、Tazuna-Flow に ` blocked=N`)。expectedRed = テストの段の設計書があり、失敗がすべてテストの段の
  red の ID のもの (ID の無いテストの失敗・起動できない・時間切れ・blocked が無い) で red が 1 つ以上。そのときの記録は verifiedTrailer の先頭が
  `red`、unverifiedReason も通す (git.requireVerified でテストのコミットを止めない)、人の確認 (reviewAfterRun) も見る。
  文面: テストの段では実装を頼む失敗の文面をコピーしない。落ちない ID (green / none) があれば buildRedCheckText (直すか、今の振る舞いを
  守るテストかを答えさせる)、ID の無いテストの失敗・ビルドの失敗 (blocked) は失敗の文面 + stageFailureNote (実装のコードは出さない・
  これから作る名前が無いだけのビルドエラーならそのままでよい)。実装の段の失敗の文面にも stageFailureNote (承認済みのテストは変えない・
  テストの誤りなら changes.md を出さずに答える)。成功の報告に flowSuccessLines、レポートに buildFlowReportSection (ID・内容・確かめ方・
  テスト・結果の表と承認した人)。verifySucceeded: テストの段は red だけなら終了コード 0。watch の v のタイトルは describeVerifyTitle。
  テストの承認 (approveTests): 直近 30 件の検証の記録から、同じテストの指紋でテストの段の結果を探し (findRedCheck)、対応表に
  「今のコードで: ✓ 落ちる / ! 通る」を添え、通る ID は「今の振る舞いを守るテストとして」と聞く。標準では確かめる前は承認しない
  (記録では警告)。flow.json のテストの承認に redCheck (report・checked・red・green・none。確かめずに承認したら null)、
  Tazuna-Flow に ` red=<落ちた数>/<確かめた数>` (null は `red=unchecked`、0.32.0 の承認には付けない)。flow status にも出す。
  実装の段で承認したテストが通ったら (passedApprovedTests)、
  verify の「テストの無い変更」(untested) の印を外す (テストは前の段で承認したので、実装のコミットで変わらないのが正しい)。
  verify は結果のファイルの置き場のフォルダが無ければ手順の前に作る (ensureResultsDirectory。ルートの中だけ)。
  テストを故意に壊して見つかるか (ミューテーション) は verify の設計の段階 3 で扱う。AI 役での確かめ (今の振る舞いを守るテストへの答え・
  名前だけ合ったテストの直し) は /mnt/project-files/flow-2b-eval/ (設計書 §17 の 2026-11-29)。テストは tests/flow-results.test.ts
- 開発の流れ・業務ルールの例 (v0.34.0 / 2026-11-29、段階 2c。利用者の「テストを書くのは AI。テスト自体が間違っていない担保は」から、
  段階 3 より先にやると利用者が選んだ): 誤ったテストを承認した後の実装の段の AI は、設計書がはっきりしていれば 6 回とも食い違いで止まった
  (/mnt/project-files/flow-2c-eval/ の X)。残る穴は設計書そのものの曖昧さ (テストと実装が同じ設計書に合うので食い違いが出ない) なので、
  人が読む前提を具体的な値にする。設計書のひな型 v6 の §1-4 に例の表 (`| 例 | 入力・状況 | 期待する結果 |`。最初の列が `R-1 例2`)。
  core/flow.ts の parsePremise は最初の列が `R-n 例m` の行を Premise.examples に読み (EXAMPLE_CELL。ルールの ID にはしない)、
  表に無い ID・同じ番号・ひな型のまま・空を error、自動・DB で確かめる業務ルールに例が無ければ warning (code "missing-example"。
  厳しさが標準なら approvePremise が承認しない)、ルールの文の値 (numbersIn。桁区切り・万をそろえ、英字に続く数字・日付・時刻は除く)
  ちょうどの例が無ければ warning (以上か超えるかの読み違いが見えない)。指紋は例があるときだけ examples を足す (**例の無い設計書の指紋は
  0.33.0 と同じ** = 承認を外さない)。storedItems に例の行も入れ、diffPremise が変わった例を名指しする。承認の一覧は例をルールの下に出す。
  core/flow-tests.ts は ID の直後の `例2`・`例1・例3`・`R1_例2_`・`S3_R2_例1_` (最後の ID の例) を IdReference.examples に読み
  (「例外」は例ではない)、buildCoverage が例ごとに確かめ方 (自動 → テスト、DB → verify.md) に見合う名前があるかを出す
  (足りない例は error でテストを承認しない。手動だけのルールの例と廃止の例は要らない。設計書に無い例の番号は warning)。
  `<flow>` の表に例ごとの行。verify の判定は ID ごとのまま (例ごとにはしない)。手順文 v17: design で例を書かせ (境目ちょうどとその両側・
  「または」の条件ごと・当たらないふつうの場合。境目が決まらなければ例の値で決めて必須の確認事項に)、tests で例ごとのテストと名前の
  例の番号 (値は変えない)、文書の扱いで仕様書へ例も移す、実装の段の食い違いの対象に例。AI 役での確かめ (曖昧な依頼 5 件の設計の段を
  v15 と比べる・例ごとのテスト) は /mnt/project-files/flow-2c-eval/ (設計書 §17 の 2026-11-29)。テストは tests/flow-examples.test.ts
- 開発の流れ・記録の段と文書の検査 (v0.35.0 / 2026-11-29、段階 3a。設計 (https://claude.ai/artifact/HopCMqiTYJ3b3VfgNEaXEV) の段階 3 の
  前半。後半のコメントの検査・厳しさ「厳格」は 3b、変えた行のテストの網羅は 3c。段階 4 (途中からの導入) は未着手): FlowStage に record / done。
  flow.json の設計書ごとに `implemented` / `done` (StageApproval: 日時・人・前提とテストの指紋・確かめた検証の記録・ok・指摘の数。
  infra/flow.ts の readStageApproval で形を確かめる)。前提かテストの指紋が変われば外れる (commands/flow.ts の current)。
  **実装を済みにする** (`flow next` の 3 回目。approveImplemented): implementReady (最後の verify の記録で、同じ前提・テストの指紋の
  実装の段の結果が、確かめ方が自動の ID すべて ok。自動の ID が無ければ常に ready) を見せ、DB・手動の項目を並べる。ready でなければ
  標準は進めず、記録は `impl=unchecked`。**記録の段**: decideMode が record モード (手順文 v18 の RECORD_*。`--mode record` も)。
  `<flow>` に docs check の指摘 (docsIssuesForDesign)。本文用テキストの文書は spec + handoff (+ rules のひな型)。段の検査 (core/flow-gate.ts)
  は docs + check だけで、設計書の前提を変えるもの (premiseChanges) も外す。完了の段は docs + code + check。**完了にする** (`flow next` の
  4 回目。approveDone): docs check の error が残れば標準は完了しない、記録は `docs=missing`。`flow back` は 完了 → 記録 → 実装 → …。
  Tazuna-Flow に ` impl=ok|unchecked` ` docs=ok|missing` (finishToken)。
  **`tazuna docs check`** (commands/docs.ts → docs-check-run.ts の runDocsCheck → core/docs-check.ts の checkDocs。純粋): 仕様書・引継ぎ書・
  決まり、記録・完了の設計書を見る。章はひな型の `## ` の見出し (missing-chapter / empty-chapter)、記入指示 (template-comment)・記入例
  (placeholder)、大きさ (too-large。30,000 文字)。仕様書の ID (readSpecIds。「テスト」の章の行は tests、それ以外の `R-1 例2` は examples、
  R-n / S-n は items。SpecRow は cells を持つ) ごとにテストの行か ID を指すテスト (spec-untested)、テストの行・テストが無い ID を指す
  (spec-test-unknown / unknown-ref)。記録・完了の設計書の業務ルール・場面・例が仕様書に無ければ error (record-missing-id /
  record-missing-example。廃止は record-retired)、仕様書の項目に「テスト」の章の行が無い (record-test-row)、例の値・期待する結果が設計書と
  違う (record-example-changed。sameCells は NFKC・`**`・空白・末尾の「。」・末尾の空の列をそろえる)。**業務ルールの文は比べない**
  (記録で実装の詳細を書き足すのが正しいため。AI 役では TypeScript の 3 回が業務ルールの文すべてに書き足した)。対象ファイル (§13) は existsInRoot (lstat だけ。invalidPathReason と
  isInsideRoot) で無いもの (missing-target)、設計書ごとの作業 (collectDesignWork: その設計書の段で当てた、巻き戻していない履歴の manifest の
  code のファイル。**isDefinitionFile は数えない** (.vbproj への登録・package.json)) で対象ファイルに無いもの (target-unlisted)。適用の後
  (noteAppliedDocs) はその changes.md が書いた文書の指摘と、quick で対象ファイルを変えて仕様書を直していないもの (spec-not-updated。
  CHANGES の概要の `docs: 変更なし (理由)` = NO_DOCS_CHANGE で外す) を知らせるだけ。直すものがあれば終了コード 1。
  **決まり** (docs.ts の rulesPath: 引継ぎ書と同じディレクトリの RULES.md、ひな型 v7 の rules): どのモードでもパックと本文用テキストに入れ、
  無ければ design / record で create を指示する。前提の承認 (describeRulesForApproval) で前回からの差分を出し、承認に sha256 と行を残す。
  手順文 v18 は record モードの節と、文書の扱いに決まり・対象ファイル・`docs: 変更なし` を足した。AI 役での確かめ (Opus 5 回・Haiku 5 回で
  10 回中 9 回が指摘 0、止まった 1 回は「〜」と「～」の見た目だけの違い → 手順文に例外を足して Haiku 3 回とも通過・過去の AI の文書 41 件・
  記録の回答に誤りを 10 通り入れて 9 通りを検出) は /mnt/project-files/flow-3a-eval/ (設計書 §17 の 2026-11-29)。テストは
  tests/docs-check.test.ts と tests/flow-record.test.ts
- 途中で仕様を足す・変える (v0.36.0 / 2026-11-29、利用者の「途中で仕様が追加されることもあるが、そのフローは考慮されているか」から、
  段階 3b より先に直すと利用者が選んだ): ①**段の検査** (core/flow-gate.ts の checkStage): changes.md のファイルがすべて前提を変える設計書
  (premiseChanges) なら記録の段でも通す (premiseOnly。表とほかの文書・コードを混ぜたものは今までどおり段の外)。テスト・実装・完了の段は
  もともと docs を通し、コード・テストと混ぜたものは mixedPremise。設計書を直すパックは `pack --mode design --design <名前>` でどの段でも作れる
  (decideMode。`--design` だけではテスト・記録の段の設計書はその段のパック) ②**前からある ID を確かめ直さない** (core/flow-results.ts の
  keptSinceApproval): テストの承認 (TestsApproval) に `items` (承認したときの storedItems) と files[].lines (core/flow-tests.ts の lineHashes:
  行ごとの sha256 の先頭 8 桁。2 万行を超えるファイルは持たない) を残し、前提を承認し直した後のテストの段で、ID の前提の行 (itemLinesOf:
  その ID と「ID 例n」の行) とテストの名前が同じで、ファイルが同じか addedTestsOnly (前の行がすべて順に残り、足したまとまりごとに前回の承認に
  無かった名前の行があるか空行だけ) なら kept。前提を変えた ID はテストが同じでも確かめ、テストも前のままなら flow next に警告。
  0.35.0 以前の承認 (items / lines なし) はファイルの中身が同じときだけ ③**`<flow>`** (commands/flow.ts の premiseSinceTests /
  describePremiseSinceTests): テストの段で、前にテストを承認したときからの増えた・変わった・消えた ID と、その ID のテストだけを書かせる文。
  テストの承認の画面にも同じ変更を出す ④**手順文 v19**: 文書の扱いの 4 をどの段・ユーザーが頼んだときにも広げ (設計書だけを直す。足す ID は
  最大の番号の次から。継続判定は継続で、承認し直してから新しいチャットでテスト)、tests で「前提の変更」があれば増えた・変わった ID のテストだけ・
  前からある行は変えず新しいファイルか末尾に (import・定数・下準備が要れば新しいファイル)、record と実装の段でユーザーが頼んだら設計書だけ。
  AI 役での確かめは /mnt/project-files/flow-spec-add-eval/ (設計書 §17 の 2026-11-29。実装・記録の段で足すよう頼んだ 7 回とも設計書だけ・
  R-5 / S-6 と例を最大の番号の次から・前からある ID は不変。テストの段 4 回とも新しいファイルに書き、前からある 9 ID が `=`。v18 の手順文では
  2 回とも前からあるファイルの先頭に定数を足し、9 ID が「今のコードで通る」になった)。テストは tests/flow-spec-add.test.ts
- 開発の流れ・コメントの検査と厳格 (v0.37.0 / 2026-11-29、設計の段階 3b。変えた行がテストで動いたかの計測は 3c、途中からの導入は段階 4):
  ①**コメントの検査** (core/comment-check.ts。純粋): 言語 (commentLanguageOf: source-lexer の言語 + VB (.vb .bas .cls .frm .ctl .vbs) + SQL) ごとに
  行のコメント (lineComments。VB は文字列の外の `'`・‘’・文頭の REM、`'''` は説明。SQL は `--` と `/* */`。ほかは source-lexer の
  commentRegions (Lexer が字句解析の途中で記録したコメントの範囲)) を読み、changes.md が足した・変えた行 (addedLineIndexes: diffLines の
  ins から、空行と、消した行と同じ文字の行 (字下げ・移動だけ) を除く) だけを見る。historyReason = 日付 + 変更の種類 / 作成日・更新日の印 /
  日付 + 短い残り (文の助詞が無い) / 先頭の日付 + 担当者らしい語 (「2014/04/01 山田 税率8%対応」。「以降」「onwards」などは除く) / ADD・MOD などの英字の印 (大文字小文字を区別) / 範囲の印 (START・END・▼▲・ここから) / 括弧の印 / 変更履歴の
  見出し / 文末の「〜しました・〜した」/ 「済み」で終わる / 文頭の「以前は・旧処理」/ 「から…に変更」/ 英語の was changed・bug fix など /
  チケット番号 + 対応。**文の中の「変更する」「追加料金」「変更前の」は数えない** (説明のコメントと見分けられないため。「端数処理を四捨五入に
  変更」のような文末の体言止めも数えない)。commentedCodeReason = 言語ごとの形 (代入・呼び出し・制御構文・`;` で終わる文・`{` / `}`・Python の
  `for … in …:`・SQL の大文字のキーワード) で、英語の 3 語以上の文・日本語は強い形 (End If など) のときだけ、TODO / eslint / @ などの指示は除く。
  説明のコメント (`'''`・`/**`・`///`) と行末のコメントはコメントアウトとみなさない。Designer.vb / .cs (isDesignerPath) は、コメントの外の
  コードの部分が制御構文・ラムダ・AddHandler などなら designer。検査の順は経緯 → コメントアウト → designer で 1 行 1 つ。
  過去の AI の回答 137 件で、手順文 v10 より前 (v9) の 5 + 2 件だけが当たり (すべて正しい)、v10 以降は 0 件。tazuna 自身の 4,536 コメントで
  経緯 13 (どれも本物の変更履歴か自分の文の引用)・コード 0、英語の node_modules の 10,282 コメントで経緯 0・コード 17 (本物のコメントアウトかコードの書き方の例)
  ②**適用** (commands/apply.ts): 書くファイル (commentFilesOf: 消すもの・読めないもの・1 MiB 超は見ない) を検査し、記録・標準は当てた結果の後に
  行番号つきで知らせる (止めない。ID の設計書が無いプロジェクトでも)。**厳しさ「厳格」**(core/flow-gate.ts の Strictness に strict。`"strict"` /
  `"厳格"`。blocksOutside は標準と厳格) なら、コメントの指摘か、その changes.md が書く文書の検査の指摘 (commands/docs.ts の findAppliedDocs に
  書き込む前の中身 (FileOverlay = パス → 変更後のバイト列 / null。docs-check-run.ts) を渡す。lookupFlow・resolveDocs (overlayDocsDeps)・
  scanIdReferences・runDocsCheck の exists が overlay を読む。blocksStrict は too-large 以外) があれば何も当てず、buildCheckReport (コメントの指摘と
  直し方・文書の指摘。ID の設計書があるときだけ「' R-3: 」の書き方を添える) を返す。dry-run は「実際の適用では止まります」とだけ出す。行は
  maskCredentials (strict) で伏せる (書き込む前の行は伏せ字を戻した後のものであり得るため)
  ③**厳格の承認** (commands/flow.ts): 前提は警告 (確かめ方の無い行・例の無いルール・値ちょうどの例が無い) と draft / 必須の確認事項が残る
  設計書を承認しない。テストは対応表の警告と結果の無い ID (none) で承認しない (今のコードで通る ID (green)・確かめられない ID (blocked) は
  人が判断するので止めない)。完了は文書の確かめるもの (blocksStrict) で止める。標準でしていた「確かめていない」での停止は厳格でもする
  ④**理由のコメントの ID** (findCommentIdRefs + core/docs-check.ts の comment-retired / comment-unknown。警告): docs-check-run.ts の
  scanCommentIds が git の一覧のコードのファイル (コメントを読める言語・テストのファイルと状態ディレクトリを除く・1 MiB 以下・NUL なし) の
  コメントの R-n / S-n を読み、どこかで廃止 (セルが「廃止」で始まる) の ID と、設計書にも仕様書にも無い ID で始まる理由のコメント (「R-3: 」の
  形だけ) を挙げる。**設計書にも仕様書にも ID が無いリポジトリでは見ない** (別の決まりの番号かもしれない)。適用の後の知らせ (noteAppliedDocs)
  と厳格の検査では書いたファイルだけ (commentPaths)
  ⑤**verify** (commands/verify.ts の findFlags): 印と同じ HEAD との差 (ReviewInput は CommentFile と同じ形) から commentStats を求め、
  VerifyRecord.comments (行が無ければ付けない。validateRecord は形が違えば外す) とレポートの「コメント: 足した行 N のうちコメント M 行 (x%)」・端末の 1 行。
  手順文は変えていない (版数も)。AI 役での確かめ (v9 の回答で止めたレポートを貼り、コメントだけを直した changes.md が返るか) は
  /mnt/project-files/flow-3b-eval/ (設計書 §17 の 2026-11-29)。テストは tests/comment-check.test.ts
- 開発の流れ・変えた行とテスト (v0.38.0 / 2026-11-29、設計の段階 3c。途中からの導入は段階 4): verify の手順 (PC ごとの設定。
  core/verify-config.ts) に `coverage` (文字列か配列、10 個まで。invalidPathReason で確かめ、msbuild の手順には書けない。手順の key は
  RESERVED_KEYS (cov・nocov・files・extra・report) を避けて振り直す) を書くと、手順が通った後にカバレッジのファイルを読み
  (commands/verify.ts の readCoverageFiles。結果のファイルと同じ条件: ルートの中の通常のファイル・手順の開始 - 2 秒より新しい・64MB 以下。
  グロブ (`*` `?` `{`) は最初のグロブの前のディレクトリから symlink をたどらず 8 階層・5,000 件・20 ファイルまで。グロブでないものは
  手順の前に置き場を作り (ensureResultsDirectory)、無い・古いは notes に残す)、**core/coverage.ts** (純粋) で突き合わせる。
  ①**読む** (parseCoverage): lcov (`SF:` / `DA:`)・Cobertura (`<sources><source>` + `<class filename>` の `<line number hits>`)・
  Clover (`<coverage clover>` か `<project>` の `<file path|name>` の `<line num count>`)・JaCoCo (`<package name>` + `<sourcefile name>` の
  `<line nr ci>`)・Go (`mode:` の後の `file:sl.sc,el.ec stmts count`。行は区間のどれかが動けば動いた)。XML は木を作らないタグの
  走査 (xmlTags。コメント・PI・DOCTYPE・CDATA を飛ばし、名前空間の接頭辞を外す)。形は根の要素と先頭の行で決める
  ②**ファイルを決める** (resolveCoverage): 絶対パスはルート (と realpath。win32 / darwin は大文字小文字を同一視) からの相対、Cobertura は
  source + filename、相対はカバレッジのファイルの cwd → ルートの順。Go の import パス (suffixOnly) だけは後ろの一致で、一意のときだけ。
  同じファイルの重複は回数の大きい方。カバレッジに出た拡張子の集合 (extensions) を持つ
  ③**突き合わせ** (changedLineCoverage): 印と同じ HEAD との差 (ReviewInput = CommentFile) から addedLineIndexes の行のうち、コメントだけの行
  (lineComments の whole) と文字・数字の無い行 (`}` など) を除いたものを数える。measured = カバレッジに載った行だけが「実行される行」、
  not-loaded (拡張子は測っているのにファイルが無い) = 数えた行すべてが動かなかった行、unmeasured (拡張子を測っていない) = 数えない。
  動かなかった行は 1 ファイル 50 行 (UNCOVERED_LINES_MAX) まで伏せて (maskCredentials strict) 記録する
  ④**印** (core/verify-flags.ts の uncoveredFlags): ReviewKind "uncovered" (「テストで動かなかった変えた行」)。ファイルごとに 1 つ、理由に数を
  入れない (指紋を保つ。行が同じなら承認を聞き直さない)。手順が通ったときだけ。coverage.files があり unmeasured が無ければ "untested" を外して
  notes に残す (カバレッジで確かめたため)。reviewAfterRun は uncovered を聞くときに、業務ルール・場面に無い振る舞いなら AI に消してもらうか
  業務ルール・場面を足す、エラー処理なら承認、の 1 行を出す
  ⑤**記録** (VerifyRecord.coverage = CoverageRecord。infra/verify.ts の validCoverageRecord で形を確かめ、違えば外す): Tazuna-Verified: に
  `cov=<動いた>/<実行される行>` (実行される行が 0 なら書かない)・`nocov=<測っていない言語のファイル数>`。レポートに「テスト: …」の行と
  「## 変えた行とテスト」の表。成功の報告にも「テスト: …」。buildFlowReportSection の実装の段以降に「変えた行がテストで動いたか」(無ければ未計測)
  ⑥**flow next の実装を済みにする** (commands/flow.ts の findImplementCheck): 確かめた検証の記録の coverage と未承認の印 (pendingFlags) を出し、
  未承認が残れば厳格は進めない (記録・標準は「! 」で知らせる)。
  限り: 行単位なので、すでに動く行に足した条件・動くが結果を確かめていない行・データの行は見つけない。確かめ (過去の AI の実装 5 件で挙げた行 0、
  テストの通る余計な振る舞いを別の行に足した 8 通りはすべて挙げ、見つけない形 4 通り) は /mnt/project-files/flow-3c-eval/ (設計書 §17 の 2026-11-29)。
  ツールの実際の出力 (node・vitest の lcov / Clover・coverage.py の Cobertura / lcov・coverlet の VB.NET・Go) は tests/fixtures/coverage/。
  JaCoCo は書式の説明から作ったもの。.NET Framework の VB (OpenCover / AltCover) は未確認。手順文は変えていない。テストは tests/coverage.test.ts
- 開発の流れ・途中からの導入 (v0.39.0 / 2026-11-29、設計の段階 4): ①**区分** (core/flow.ts の ItemOrigin。ひな型 v8 の §1-4・§1-5 の
  「区分」の列。見出しに「区分」を含む列を NFKC で読み、値の先頭が 現状 → as-is・変更 → change・新規 / 追加 → new、空・廃止 → null、
  ほかは警告して null)。PremiseItem.origin、isAsIs (現状で廃止でない)。区分の列は業務ルールの文に数えない (isOriginField。docs-check の
  shortText・承認の画面の場面の行・例の値の確かめも)。itemText は区分があれば先頭に「(現状) 」など (**列の無い設計書の表示・指紋は
  0.38.0 と同じ**。列があれば区分も指紋に入る = 区分を変えれば承認し直す)。describeCounts に「うち現状 N」
  ②**判定** (core/flow-results.ts): テストの段の現状の ID は、通れば pinned (正しい: 今の振る舞いを固定した)、落ちれば misread
  (テストか前提の読み違い。ファイルごとの失敗も misread で、落ちるはずのテストと別のファイルに分けさせる)、結果なし・blocked は今までどおり。
  CheckRow.asIs。misread は ID に結びつかない失敗に数えず (attributable)、expectedRed にもしない。summarizeFlow の checked は現状を除き、
  asIs・pinned・misread を足す。stageFailureNote は現状があれば「現状の ID は通るのが正しい」、misread があれば 3 つの直し方
  (今のコードに合わせてテストだけ / 別のファイルへ / 前提が違えば答えるだけ)。buildRedCheckText は現状の結果なしだけを入れる
  (pinned は入れない)。実装の段は区分によらず ok / ng
  ③**承認と記録** (commands/flow.ts): redCheckOf(found, targets, asIsIds) は**今の設計書の区分で**分ける (同じテストのまま区分だけを
  変えた設計書で、前の記録の「通る」を読み違えない)。RedCheck に asIs / pinned / misread (現状の ID があるときだけ。infra/flow.ts は
  形が違えば外す)。misread が残れば標準・厳格はテストを承認しない (記録は警告して問いに「現状なのに今のコードで落ちる …を含めて」)。
  Tazuna-Flow の ` red=R/N` の分母は現状を除き、` pinned=P/M` を足す (すべて現状なら pinned だけ)。verify の端末 (misread の ✗・すべて現状が
  通った ✓)・watch の v のタイトル (tests-pinned)・flow status / 承認の画面の 1 行 (describeRedCheck)。`<flow>` は区分のある設計書だけ
  区分の列と、テスト・実装の段の「区分が現状の ID は…」の 1 行
  ④**pack --adopt <名前>** (pack.ts + docs.ts の decideMode の adopt): design モード。ID の無い設計書なら currentDesign (adoptTask:
  区分つきの §1-4・§1-5 を足す)、無い名前なら newDesignPath (今の振る舞いを守る設計書。区分はすべて現状)、ID のある設計書は断る
  (--mode design --design を案内)。--quick・--design・design 以外の --mode とは使えない。`<flow>` の段は前提 (ほかの設計書の段で検査しない)。
  手順文の {{FLOW_SECTIONS}} に adopt の節 (設計書だけ。仕様書・引継ぎ書も作らない。実装済みかはパックのコードで確かめ、確かめられなければ新規 +
  確認事項。不具合に見えても現状のまま書いて確認事項に)
  ⑤**手順文 v20**: design の本文に区分の付け方 (改修では、変更が触れる・壊してはいけない今の振る舞いを現状の行で。値も今のコードでそうなるもの)、
  tests に現状の ID のテスト (今のコードで通るように・新規・変更と別のファイル・既存のテストは中身を変えずに名前に ID)、record に「区分の列は仕様書に
  移さない」。docs/ 連携の無い本文は版数の行だけ
  ⑥**tazuna flow adopt** (describeAdoption は純粋): 設計書 (ID あり / なし)・仕様書の ID・決まり・PC ごとの設定の verify (手順の数・results・coverage。
  readGlobalVerify + parseVerifyConfig + selectSteps。commands/verify.ts は flow.ts を import するので使わない)・厳しさを出し、勧める順 (検証の手順を書く →
  2〜4 週間は記録 → ID の無い設計書ごとに --adopt → 設計書の無い画面は変えるときに --adopt)。flow status の ID の無い設計書の行も --adopt を案内。
  ⑦**AI 役の確かめで直したもの**: 結果の名前の ID は、入れ子のスイートの名前のうちテストの名前に近い方から ID のある最初の部分だけ
  (core/flow-tests.ts の caseIdsInName。describe「S-4 〜 S-6」の中の S-5 の失敗が S-4・S-6 にも数えられ、今のコードで通る S-6 を「落ちる」と出した。
  0.33.0 から)。テストの段の失敗の文面は末尾の依頼 (verify-report.ts の FAILURE_REQUEST「期待値を今の動きに合わせず実装を直す」) を
  TESTS_STAGE_FAILURE_REQUEST に替える (現状のテストは今のコードに合わせて直すのが正しく、段の注意と食い違う)。flow status・テストの承認の
  「今のコードで落ちるか」は、すべて現状なら「通るか」(redCheckSubject)。AI 役での確かめ (改修の設計で v19 は 2 回とも現状の行を書かず、v20 は 3 回とも
  書いた・--adopt 5 回は設計書だけ・テストの段 5 回で現状の ID がすべて今のコードで通り新規は落ちた・読み違いの 2 通目 4 回はテストの誤りならテストだけ、
  設計書の誤りなら changes.md なしで食い違いを名指し) は /mnt/project-files/flow-4-eval/ (設計書 §17 の 2026-11-29)。
  テストは tests/flow-adopt.test.ts

### 伏せ字 [MASKED] の扱い (2026-10-31, v0.14.0)

slnmix のマスク機能の確認 (2026-10-31) で、AI の SEARCH に `[MASKED]` が入ると必ず不一致になり、
失敗レポートの近傍抜粋 (AI に貼る前提で自動コピー) に**実際の値がそのまま出る**こと、
rewrite / REPLACE が `[MASKED]` をそのまま書いて実際の値を消すことを再現した (ユーザー承認の上で修正)。

- core/mask.ts の maskCredentials は、v0.14.0 では slnmix の credentialMasker.ts の写しだった。v0.15.0 の統合で
  1 本に戻し、パック・build・適用で同じものを使う (旧 slnmix のテストは tests/pack/credentialMasker.test.ts)
- 伏せた表示は**行の数と位置を保つ**。行ごとに伏せる・全体の行数だけ揃える方式は、複数行にまたがる値
  (行継続の代入・複数行の属性値) の漏れと、秘密鍵の BEGIN / END 行の書き換え・行のずれを起こした
  (2026-10-31 の別視点レビューで再現)。そこで maskCredentials を**ファイル全体**にかけ、結果を [MASKED] で
  区切った各部分を元の文字列から順に探して「伏せた範囲」を元の位置で求め (maskedSpans。秘密鍵ブロックの
  「改行 + 伏せ字 + 改行」だけは伏せ字 1 つに戻してから)、行ごとに当てはめる。伏せ字のない行は元の行と
  必ず同じ。複数行にまたがる範囲は各行の該当部分を伏せ (行頭・行末の空白は残す)、その行は wrapped
- 伏せ方は slnmix が使い得るもの全部: .vb は VB として / 汎用テキストとして (generic 構成の追加
  ディレクトリ) × strict の有無。失敗レポートの抜粋 (maskLinesForDisplay。SEARCH / REPLACE の近傍とも) は
  全部の伏せ方の範囲を合わせて伏せる。範囲を対応づけられない伏せ方があれば空行以外をすべて伏せる (安全側)
- strict のエントロピー判定がトークンの一部だけを伏せると、伏せ方を合わせた表示で残りの部分が見える
  (2 回目のレビューで JWT / Bearer の残りの漏れを再現)。そこで部分的に伏せた JWT・Bearer トークンは
  残りも伏せる (PARTIAL_JWT / PARTIAL_BEARER。slnmix のパックでもトークン全体が 1 つの [MASKED] になる)。
  前の 2 つが伏せ字で残りが 20 文字未満の並び (`[MASKED].[MASKED].database.windows.net` のような高エントロピーの
  サブドメインを持つホスト名) は除く (isShortTail。7・8 回目のレビューで、ホスト名を伏せすぎるのと、「.」が続くかで
  判定すると URL の末尾の拡張子に続く JWT の署名が残るのを再現)。JWT の署名は 43 文字以上なので、伏せ損ねて残る
  署名は長い並びになる (20 文字未満の残りは実際の署名ではないため、見えても main と同じ)。文字列の連結 (`" & _` / `" +`)
  や伏せ字が続くときは署名が途中で切れているので伏せる (9 回目のレビュー)
- SEARCH に `[MASKED]` があり実ファイルで不一致のときだけ、伏せた表示 (maskedViews) で照合し直す
  (既存 4 段の挙動は不変)。表示は伏せ方ごとのものに加えて、抜粋と同じ合わせ方のもの (失敗レポートの抜粋を
  写した SEARCH 用。.vb では `pwd = [MASKED]` のように汎用テキストの伏せ方も混ざる)。実ファイルで一意に
  一致しても、伏せた表示で別の位置に一致・複数一致するなら ambiguous (実ファイルの `[MASKED]` という文字の行と、
  伏せると同じに見える実際の値の行を取り違えない)。
- 伏せた表示は**元のファイルにだけ**作り (ファイルごとに 1 回)、ブロックを適用したあとは各行が元のファイルの
  どの行と同じ内容か (provenance) で引き継ぐ。伏せるかどうかは前後の行に依存する (行継続の代入・`password:= _`
  など) ため、今の行配列から作り直すと、先のブロックが前の行を変えただけで次のブロックの抜粋に値が出た
  (3 回目のレビューで再現)。元の値に戻した行は戻す元の行、SEARCH の範囲の行を (インデント以外) そのまま
  残した行はその行を引き継ぎ、それ以外の書いた行は AI の書いた行そのもの (伏せ字なし) として扱う。
  作り直しがなくなったため、3 万行のファイルに伏せ字のブロックが 40 個あっても 3 秒程度で終わる。wrapped の行を含む一致は
  採らない (パックではその行が 1 行にまとめて見えるため、AI が写した行とは本来一致しない)。適用済み判定も
  REPLACE に伏せ字があれば同じ照合で行い、**一意のとき**、かつ REPLACE の伏せ字の行と同じ表示の行の値が
  ファイル内で 1 通りのときだけ「済み」にする (伏せると同じに見える別の値の箇所 (本番用と試験用の
  パスワードなど) を取り違えて、必要な変更を黙って飛ばさない)。空行の差だけを吸収した一致 (blank-insensitive)
  も「済み」にしない (伏せ字のない REPLACE の findContentStage と同じ)
- 複数行にまたがる値を伏せた行 (wrapped) を含む一致は採らないため、抜粋を写した SEARCH が同じ失敗を
  繰り返さないよう、失敗の理由でその行番号を名指しし、照合仕様の伏せ字の項にも「SEARCH に含めない」を書く。
  抜粋ではその行に専用の注記を付け、「+ の行も含めてコピー」の注記・修正のヒントは出さず、依頼にも例外を書く
  (6 回目のレビューで、ヒントどおりに写すと同じ失敗を繰り返すのを再現)。字下げした秘密鍵では END の行の字下げも
  伏せた範囲に入る (パックでは END の行が字下げなしで見える)。伏せ字のない SEARCH は実ファイルで照合するので、
  その行を含んでも一致する。そこで印は 2 種類 (WindowLine.wrapped。抜粋に伏せ字があるときだけ付ける):
  "always" = 伏せ字を含むその行 (含めると必ず一致しない)、"with-mask" = 伏せ字を含まないその行 (END の行など。
  [MASKED] を含む行と同じ SEARCH に入れたときだけ一致しない =「[MASKED] を含む行と一緒に使えない行」として
  注記し、伏せ字のない範囲の目印には使える。見分けにくい文字などの注記はそのまま残す)。照合仕様・依頼の説明も
  抜粋にある種類の分だけ載せる。修正のヒントは、SEARCH に対応づけた行に "always" があるか、"with-mask" と伏せ字の行が
  両方あるときだけ出さず、前後の文脈の行だけに印があるなら「記号の付いた行だけを写す」と明記して出す
  (7〜10 回目のレビューで、ヒントの落としすぎ・文脈の鍵の本文の行を写して同じ失敗を繰り返すこと・一意に特定するのに
  使える END の行まで名指しすること・逆に文脈の伏せ字の行と一緒に写すと一致しない END の行を名指ししないことを再現)
- 書き込む行の `[MASKED]` は restoreMaskedLines で元の値に戻す。戻すのは、伏せた表示の**同じ文字列の行**
  (前後の空白を除いて一致。replace は SEARCH の一致範囲、rewrite はファイル全体) があり、値が 1 通りに
  決まる行だけ。ただし、実際の値を伏せた行を元の範囲より多く書くなら、写して足した行があり別のキー・別の場所
  (`<value>[MASKED]</value>` のキーは前の行、INI のセクションや If の分岐の中の `pwd = [MASKED]`) に同じ値を書き得るため
  戻さない (reason "copied"。12 回目のレビューで My.Settings の設定を写して足した回答が元の値を新しい設定に入れるのを、
  13・14 回目でキーの判定 (その行だけで伏せられるか) では高エントロピーの値や INI のセクション・分岐を防げないのを再現し、
  行の種類によらず数で判定する方式にした。並べ替え・字下げ・まわりの行の編集・ファイル全体の書き直しでは数は増えない)。
  数えるのは表示ではなく戻した行ごと (伏せ方の違う 2 つの表示 (strict の有無など) から同じ行を 2 回書く回答を 15 回目の
  レビューで再現したため)。止める理由の一覧は同じ行・同じ理由を 1 つにまとめて数を添える。
  戻せない形の候補 (値を分けられない・複数行の値の一部) は、同じ行が別の伏せ方で戻せるなら候補から除く (汎用テキストの
  伏せ方だけが複数行の値とみなす行で、同じ行の候補が 2 つになって曖昧で止まったため。適用済み判定の valueSetsOf も同じ)。
  候補が戻せない形だけなら reason "unseparable" (その行を含まない範囲で変更するよう案内する)。伏せ字を含む行の書き換え・追加・コメントへの [MASKED] は戻さない (一時期あった「伏せ字の数が
  同じ行から位置で埋める」方式は、キーの入れ替えで値が入れ替わる・新しい行に別の秘密が入る・コメントに
  値を書き出すことをレビューで再現したため廃止)。create は戻す元がない。戻せなければ FailureKind
  "masked-value" で止める (all-or-nothing に乗る)。失敗の理由には戻せない行をすべて載せる (先頭 5 行 + 残りの数)。
  戻した数は restoredMasks に記録し buildMaskRestoreNote で注記
- 実ファイルにもともとある `[MASKED]` という文字は、範囲の対応づけで「値が [MASKED] の伏せ字」になるため、
  その行を残せばその文字のまま書く (数えない)。[MASKED] という文字を新しく書く変更は `--literal-masked`
  (PlanOptions.literalMasked) のときだけ書く。ただし変更する範囲 (replace は SEARCH の一致範囲、rewrite は
  ファイル全体) に実際の値を伏せた行があれば、指定があっても使わない (literalRefused。伏せ字の行を書き換えた
  回答で実際の値を [MASKED] の文字で上書きしたのを 2 回目のレビューで再現)。さらに、変更する既存ファイル
  (replace / rewrite / delete) と作るファイルの全体で、伏せていた実際の値のどれかが変更の後に数を減らすなら
  使わない (planChangeSet で指定なしに計画し直し、masked-value に literalRefused を付ける。ファイルの移動
  (delete + create) や行の移動で、実際の値が [MASKED] の文字に置き換わるのを 3 回目のレビューで再現)。
  数えるのは変更の前後それぞれを抜粋と同じ伏せ方で伏せた値 (maskedValueCounts。複数行にまたがる秘密鍵の
  本文なども行ごとに数える。4 回目のレビューで、行ごとの値だけを数えて秘密鍵の移動を見逃したのを再現)。
  比べるのはファイルごと (元の値に戻すのは同じファイルの行からだけなので、別のファイルで同じ値の行を
  増やしても埋め合わせにしない)。読めないファイル (UTF-16 など) があれば減るものとして扱う (5 回目のレビュー)。
  この計画で書いた行の [MASKED] は、伏せた表示では [MASKED] という文字そのもの (値が [MASKED] の伏せ字) として
  扱う (次のブロックがその行を残したときに空の値で埋めない)。この指定の案内は端末にだけ出し、
  AI に貼るレポートには書かない (実際の値を伏せた行にまで指定を勧めさせないため)。案内は指定すれば書ける
  とき (literalAllowed で、指定ありで計画し直しても masked-value が残らない) だけ、使わなかったときは
  その理由を出す。tazuna watch (applyCommand に detected を渡す経路) では案内しない。書いた数は literalMasks に記録して注記する。
  watch では受け付けない
- 伏せ字を含む行を書く変更のどれかが書かれないとき (masked-value の失敗・当てられない (block-not-found /
  target-missing / target-exists など)・適用済みと判定した。hasUnwrittenMaskedLine) は、伏せていた実際の値が
  ファイルの文字列から (数を) 減らす他の変更を書かない (FileOutcome.withheld + 専用の masked-value の失敗。
  --partial でも書かない。withholdMaskedLosses)。伏せ字の行を別のブロック・別のファイルへ移す回答で移動先が
  書かれないと、--partial (適用済みの判定では --partial なしでも) が移動元の削除だけを書いて値が作業ツリーから消え、
  同じ回答を出し直しても戻す元がもうない (16・17 回目のレビューで再現。App.config への移動は移動先の SEARCH を
  推測しがちで当たらないことが多い)。比べるのは伏せた値の文字列がファイルに現れる数 (伏せ方が変わっても値が残る
  変更は止めない。値の端が英数字なら語の途中に現れたものは数えない)。値が非常に多い大きなファイルは伏せた値の数で
  比べ、読めないファイル (UTF-16) は消すものとして扱う (安全側)。no-source の理由には (create 以外で)
  「同じファイルの中で移すなら元と新しい位置を 1 つのブロックに」を添える
- tests/mask.test.ts にレビューで再現した各ケース (値の取り違え 4 種・秘密鍵の行の破壊・行のずれ・行継続の
  漏れ・generic の .vb・同じに見える別の値の「済み」) を回帰テストとして置く。2026-10-31 には
  ランダムに組んだファイルで、伏せた表示の行の復元・抜粋の漏れ・値の作り出し・[MASKED] の書き込みが
  起きないことも確かめた (各 2〜6 万回。--literal-masked のときに実際の値を上書きしない・値が消えないことも)
- 失敗レポートの照合仕様の節に「[MASKED] を含む行は一字も変えずに写す・書き換えや追加はできない」を、レポートに
  [MASKED] が出るときだけ載せる (規約文は変えない。
  slnmix の手順文 (初版から) に「[MASKED] はそのまま残し、値を推測しない」が既にある)
- 書き方の追加 (v0.19.0、2026-11-02。洗い出しは設計書 §17 の 2026-11-02): 高エントロピーの判定は 20 文字以上なので、
  人が決めた短い値はキーの名前と書き方を読めたときだけ伏せる。足した書き方: YAML などの引用符で囲まない `キー: 値`
  (maskColonPairs。`|` / `>` の値は続く行を 1 つの伏せ字に)・Oracle のログオン (CLI_ARGS の sqlplus / exp / imp など・
  ORACLE_CONNECT)・SQL の IDENTIFIED BY / PASSWORD (maskSqlCredentials。VB のソースでも動く)・KEY_LITERAL の `=>`・
  SUBSCRIPT_LITERAL・NAMED_ARG_LITERAL。`キー: 値` はコードのファイル (isCodePath。字句解析のない言語の .php / .rb / .rs /
  .vue など) では読まない (`password: hashedPassword` のようなフィールドを伏せないため)。そのため MaskOptions と MaskMode に
  `path` を持たせ、パック (repomixExporter) と適用側 (maskModes) で同じ判定にする。言語ごとの伏せ方の内部の汎用テキストの
  伏せ方は path なし (読む。コードの部分は後で戻る)。テストは tests/mask-formats.test.ts (漏れていた形・伏せすぎない形・
  適用側の往復)。伏せ方を変えたら公開リポジトリで伏せ字の増減を比べる (/mnt/project-files/plans/mask-gaps/ の
  スクリプト。2026-11-02 は 12 リポジトリ 3,242 ファイルで +41、伏せすぎ 3 種を直した)
- コードの形の追加 (v0.20.0、2026-11-03。設計書 §17 の 2026-11-03): VB は maskVbSource が代入・比較・秘密の名前の関数の引数を
  読むが、ほかの言語は「名前 = 値」の規則だけで、`ds.setPassword("...")`・`process.env.X || "..."`・C# の
  `new NetworkCredential("u", "...")` が漏れていた。maskGenericText の maskCodeShapes に汎用テキストの規則として足す (言語の
  分かるソースは maskLanguageSource が文字列の中の部分だけを残す): SECRET_SETTER (set / with + 秘密系の名前か、名前そのものが
  秘密系の語。引数が文字列 1 つだけ。validatePassword / getPassword / t.pass は除く)・DEFAULT_LITERAL (`||` / `??` / ` ?:` /
  `or` の後の文字列。operandStart で演算子の前の値を後ろから読み、最後の名前・括弧の中のキーの形の文字列・代入の先
  (DEFAULT_TARGET) のどれかが isSecretPair なら)・COMPARE_LITERAL / EQUALS_LITERAL (`.Text` / `.value` を除いた名前)・
  POSITIONAL_SECRET_CALLS (定番の関数のパスワードの位置。引数の数で位置を決める。callArguments は文字列と括弧を数える)・
  COMMAND_CALL_LITERAL (Gradle の `password '...'`)・NAMED_VALUE_TAG (`<param|property|entry name|key value>`)・
  DEFAULT_SETTING_LITERAL (C# の Settings.Designer.cs)。KEY_VALUE に差し込みの無いテンプレート文字列を足した (接頭辞は
  LITERAL_PREFIX)。VB は vbCallPositionKind (`If(式, "既定値")` と `.Authenticate("u", "...")`)。コマンドは CLI_ARGS に curl
  (`-u ユーザー:パスワード`)・Invoke-Sqlcmd (`-Password`)・sqlcmd の `/P`、CLI_COMMAND に `net.exe use`、maskSecureStrings
  (ConvertTo-SecureString -AsPlainText)。見本 95 通りの漏れは 17 → 7 (残りは C / Rust / Makefile / R / YAML のフロー形式 /
  secret_key_base で、見かけることが少ないため後回し)。伏せすぎは 17 リポジトリ 11,308 ファイルで +39 / -0 (どれもサンプル・
  テストのパスワードとトークン)。最悪の入力 (全行が当たる 6MB) でも 2 秒以内

### slnmix 設計書 §11 の実装 (2026-09-12, v0.9.0)

設計正本は slnmix リポジトリの `docs/HANDOFF-slnmix-petari-2026-09.md` §11 (petari の改修)。
決定事項は同書 §17 決定ログに追記済み。実装した範囲: §11.1 (P1-a) / §11.2 (P1-b) / §11.4。
§11.3 (P2 目録警告) は slnmix フェーズ 4 (`--manifest`) 後の任意項目のため未着手。

- **P1-a: create した .vb の旧スタイル .vbproj 自動登録** (v0.17.0 から .cs の .csproj も。core/vbproj.ts + infra/vbproj.ts +
  commands/vbproj-register.ts)。XML パーサは入れず行単位の正規表現処理。純粋関数は
  「行配列 in → 挿入位置 + 挿入行 out」(設計書のテキスト in/out から変更: 挿入行だけを
  DocLine (raw: null) として差し込めば §8 の行単位保全がそのまま効くため)。
  判定順: SDK スタイル → 登録済み (区切り・大文字小文字を同一視、XML エスケープ解除) →
  形式検査 (1 行複数要素 / CDATA / 入れ子 / 閉じタグ欠落 / </Project> なしは unsupported) →
  挿入位置。対象は Compile を含む最初の **Condition なし** ItemGroup の末尾 (Condition 付きに
  入れると条件付きコンパイルになるため除外)。新 ItemGroup は最後の ItemGroup の直後
  (皆無なら </Project> 直前)、インデントは最後の ItemGroup に合わせ子は +2 (既存の複数行
  Compile から増分を推定、なければ 2 スペース = VS 既定の 4 スペース)。
  SubType は `Inherits [System.][Windows.Forms.](Form|UserControl)` を内容から検出。
  Designer.vb には SubType を付けない (VS の生成物と同じ)。DependentUpon は親 X.vb が同じ
  changes.md で create されるか **既にディスクにある** とき (設計書は前者のみだが後者も
  VS の意味論どおりで推測ではない)。登録順は X.vb → X.Designer.vb (安定ソート)。
  同じ changes.md が .vbproj 自体を変更する場合は変更後の内容に登録を重ね、manifest は
  AI 側の op のまま `registered` を付ける (エントリは 1 つ)。純登録は `op: "vbproj"`
  (ManifestOp = Operation | "vbproj"。undo は replace と同じ before 復元)。
  Include の Shift_JIS 変換不能文字 / symlink / ルート外 / decode 不能は未登録として理由表示。
  登録の失敗は create の成否に影響しない (plan.ok 不変)。無効化は config `vbproj.register`
  と `--no-vbproj`
- **P1-b: newFile.encoding "auto"** (core/new-file-style.ts + infra/new-file-style.ts)。
  作成先ディレクトリの手本 (同拡張子優先 → 任意のテキスト → 上位へ 1 段ずつ) の多数決。
  手本の条件: 通常ファイル・非ドットファイル・空でない・NUL を含まない・decodeFile 可能・
  1 MiB 以下・1 ディレクトリ 100 件まで。同点は utf8 / BOM あり / crlf 側。
  手本なしは .vb → utf8+BOM+crlf、他 → utf8/lf。.vb で utf8 かつ BOM なしなら BOM 付与
  (ユーザーが bom を明示していれば付けない)。planChangeSet の第 3 引数は
  `NewFileConfig | (change) => NewFileConfig` (auto の解決は commands 層。core は I/O なし)。
  config の合成: encoding "auto" のときは既定の eol: "lf" を混ぜない (mergeNewFile)。
  従来形式 (eol のみ指定等) は従来どおり既定とマージ。init の雛形は `{ "encoding": "auto" }`
  + `"vbproj": { "register": true }`。ルート直下の changes.md も手本に数えられる
  (テストでは changes.md をルートの外に置く)
- **§11.4 規約文 v4**: 厳守事項 3 に「一意に特定できる範囲のうち最小 (目安 3〜8 行)」を追記
  (PROTOCOL_VERSION=4、利用者は init 再実行)

### セキュリティ設計 (2026-08-08 レビューで確定)

- 信頼境界: changes.md (AI/クリップボード由来) と、リポジトリ同梱され得る
  `.tazuna/` (旧 `.petari/`。config.json / manifest.json) は**非信頼入力**として扱う
- パス検証 (`invalidPathReason`) は apply だけでなく **undo / show でも manifest のパスに適用**する
- 書き込み系は `isInsideRoot` (最も近い実在祖先ディレクトリの realpath がルート配下か) で
  **symlink ディレクトリ経由のルート外書き込みを拒否**。undo は対象が symlink 化されていても拒否
- パス規則: 絶対パス・UNC・ドライブレター・`..`・`~`・`:` (ADS)・Windows 予約デバイス名を拒否
- `.git` と状態ディレクトリ (`.tazuna` / `.petari`) の中への変更も拒否 (どの階層でも。大文字小文字・末尾のドットと
  空白・HFS+ が無視する文字・8.3 の短い名前 `GIT~1` を同一視。manifest の `\` 区切りも区切りとして見る。v0.22.1)。2026-11-04 に、changes.md で `.git/config` に
  `core.fsmonitor` を書くと次の適用の `git status` がそのコマンドを実行すること、`.git` の中の変更は git diff に出ないことを
  再現した (watch は確認なし)。git は `-c core.fsmonitor=false` + `GIT_OPTIONAL_LOCKS=0` で呼ぶ (infra/git.ts。
  `--no-optional-locks` は git 2.15 未満で使えないため環境変数)。git の子プロセスを足すときも同じ指定を使う。
  git に書き込むのは tazuna commit / git.commitEachApply のコミットだけ (フックを止める。上記「1 回の適用 = 1 コミット」)
- `vscodeCommand` はコマンド名か絶対パスのみ (相対パス拒否 — リポジトリ内スクリプトの実行防止)
- 端末出力は `src/infra/term.ts` の `out`/`err` を必ず使う (C0/C1 制御文字を除去。
  ANSI エスケープ注入対策)。`process.stdout.write` 直書きは protocol (信頼済み同梱テキスト) のみ可。
  強調表示は同ファイルの `outEmphasis` (本文サニタイズ後に term.ts 内のリテラル定数の
  装飾コードだけを付与。非 TTY / NO_COLOR では装飾なし) — 注入対策は保たれる。
  ターミナルのタイトル (`setTerminalTitle`) とベル (`ringBell`) も同じ方式 (シーケンスはリテラル定数、本文はサニタイズ後)
- 子プロセスは常に execFile/spawn の配列引数 (シェル非経由)。PowerShell へ渡すパスは
  単一引用符 + `''` エスケープ
- 再監査 (2 回目) での追加: vscodeCommand の UNC 拒否 / 予約名判定は末尾ドット・空白を
  除去してから照合 / サニタイズに双方向制御文字 (Trojan Source) を追加 /
  config 値の実行時検証 (`validateConfig`)
- 許容済みの残リスク: 検証と書き込みの間の TOCTOU (単独利用 CLI のため)、
  vscodeCommand の絶対パス指定 (正規ユースのため許可。攻撃には事前のローカル侵害が必要)

### ブラウザ差分レポートのセキュリティ設計 (2026-08-12、v0.13.0 で閲覧専用に縮小)

- VS Code が無いときの `show` は自己完結 HTML (core/diff-html.ts) を一時ファイルに書いて
  既定ブラウザで開くだけ。JS ゼロ・外部リソースゼロ・インライン CSS のみで、meta CSP は
  `default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'`。
  未変更範囲の折りたたみも <details> (JS 不要)。補間はすべて escapeHtml、表示テキストは
  双方向制御文字 (Trojan Source) を除去
- v0.4.0〜v0.12.0 にあったブラウザ編集 (127.0.0.1 の編集サーバー + 同梱 Monaco Editor) は
  v0.13.0 で削除 (上記「同梱サードパーティなし」)。実装の経緯 (トークン照合・CSP・
  Monaco 0.56 の日本語 NLS ハング・textarea の加工禁止など) は v0.12.0 以前の
  CLAUDE.md / git 履歴を参照
- VS Code 不在判定は ENOENT に加え **EINVAL** (CVE-2024-27980 対応後の Node は
  .cmd/.bat をシェル非経由で spawn できない)。それ以外の起動失敗は従来通り exit 1。
  `--edit` は VS Code 不在でもブラウザへ落とさず exit 1 (git の差分とエディタで直す案内)
- 静的レポートの一時 HTML (tmpdir の tazuna-report-*。旧版の petari-report-* も掃除する) はコード平文を含むため、
  次回 show 実行時に 1 時間より古いものを自動削除 (閲覧中かもしれない直近分は残す。
  対象は接頭辞一致のディレクトリのみ、symlink は Dirent 判定で除外)
- infra/browser.ts (open / xdg-open / Start-Process) は自動テストなし
  (clipboard.ts と同じく実機確認)

## メモ

- npm へ publish 済み (v0.1.0: 2026-08-08 / v0.2.0: 2026-08-11 規約文 v2 / v0.3.0: 2026-08-11 冪等性対応 /
  v0.4.0: 2026-08-12 ブラウザ差分ビュー — Monaco 同梱で tarball 5.7MB に増加 /
  v0.4.1: 2026-08-12 一時レポートの自動掃除 /
  v0.5.0: 2026-08-22 寛容パース + 規約文 v3 + 失敗レポート自動コピー /
  v0.6.0: 2026-08-25 失敗レポートの診断拡充 /
  v0.7.0: 2026-08-25 空行診断 — ギャップ許容アラインメント + 修正ヒント + init の removeEmptyLines 検知 /
  v0.8.0: 2026-08-30 空行差無視マッチ — SEARCH マッチング 4 段目 blank-insensitive + 結果表示の注記 + レポート文言の追従 /
  v0.9.0: 2026-09-12 slnmix 設計書 §11 — create した .vb の .vbproj 自動登録 + newFile.encoding "auto" + 規約文 v4。
  **ただし v0.9.0 の tarball は dist/ が v0.8.0 のままの不良パッケージ** (下記) /
  v0.9.1: 2026-09-14 v0.9.0 の再公開 + prepublishOnly 追加 /
  v0.10.0: 2026-09-29 二重適用の防止 / v0.11.0: 2026-10-11 init --no-repomix (slnmix init 用) /
  v0.12.0: 2026-10-11 petari watch /
  v0.13.0: 2026-10-28 ブラウザ編集 (Monaco 同梱) を削除 — パッケージ展開後 24.8MB → 約 0.3MB。
  あわせて macOS / Linux で npx petari が何もせず終わる不具合 (bin の symlink 起動) を修正。
  **ただし v0.13.0 の tarball には削除したソースの古いビルド (dist/infra/diff-server.js 等 3 件) が
  残っている** (下記。どこからも import されないため動作には影響なし) /
  v0.13.1: 2026-10-29 build が dist/ を消してから tsc するよう修正した再公開 /
  v0.14.0: 2026-10-31 伏せ字 [MASKED] の扱い — 失敗レポートの抜粋を伏せる + 伏せ字の行の照合と元の値への復元 /
  v0.15.0: 2026-11-01 slnmix の統合 (pack / build / init の一本化・規約文の内蔵・設定ファイル名とルートの統一) +
  言語汎用化 (git の一覧・言語ごとの伏せ方) + **tazuna への改名** (npm のパッケージ名も tazuna。petari 0.15.0 は
  `compat/petari/` の互換パッケージ)。2026-11-02 公開 (tazuna 0.15.0 → petari 0.15.0 → slnmix 0.23.0 の順。petari と slnmix は同日に `npm deprecate`) /
  v0.16.0: 2026-11-02 手順文 v10 (コード中のコメントの方針・自己検証の表の列の差し替え) + パックの `<environment>`
  (.vbproj のビルド環境)。2026-11-02 公開 /
  v0.16.1: 2026-11-02 Shift_JIS のファイルへの「〜」(U+301C) などの JIS と CP932 で対応表の違う 7 文字を
  CP932 の側にそろえて照合・書き込み (以前は変換できないエラーで止まった)。公開せず 0.17.0 に含めた /
  v0.17.0: 2026-11-02 C# の .csproj (パックの論理構成・Designer.cs の UI サマリーとイベント・C# の `<environment>`・
  手順文 v11・旧スタイル .csproj への登録) + 0.16.1 の修正。2026-11-02 公開 /
  v0.18.0: 2026-11-02 init が実際にあるファイルの拡張子を見て generic 構成の `include` / `exclude` を書く
  (vendor・圧縮済み・生成コード・鍵・データを入れない) + git の外の Python などの extraRoots。2026-11-02 公開 /
  v0.19.0: 2026-11-02 人が決めた短いパスワードの伏せ方 (YAML の `キー: 値`・Oracle のログオン・SQL の IDENTIFIED BY・
  PHP / Ruby の `=>` など)。2026-11-02 公開 /
  v0.20.0: 2026-11-03 VB 以外のコードの形 (setter・既定値・比較・定番の関数の位置の引数) とコマンド (curl・
  ConvertTo-SecureString・Invoke-Sqlcmd・sqlcmd /P・net.exe use)・Gradle・<param>・Settings.Designer.cs の伏せ方。
  2026-11-03 公開 /
  v0.21.0: 2026-11-03 手順文 v12 (docs/db/schema.md が ashiato schema --data の出力なら、データの姿を先に使わせ、
  同じことを確かめる SQL を出させない。ashiato 0.3.0 と組む)。2026-11-03 公開 /
  v0.22.0: 2026-11-04 watch の往復を楽にする (結果をタイトルと結果の行で知らせる (ベルは --bell)、当てなかった Downloads の
  changes.md を unapplied/ へ片付ける、別のリポジトリ向けらしいものを当てない)。2026-11-04 公開 /
  v0.22.1: 2026-11-04 changes.md で .git と状態ディレクトリを変更させない + git を読み取りだけで呼ぶ (セキュリティ修正)。
  2026-11-04 公開 /
  v0.23.0: 2026-11-05 1 回の適用 = 1 コミット (`tazuna commit` + `git.commitEachApply`。次の適用の直前に前回の分をコミット)。
  2026-11-05 公開 /
  v0.24.0: 2026-11-06 規約文 v6 (概要の 1 行目をコミットの件名に) + 適用の結果に増減の行数 + Windows の show が Code.exe を探す。
  v0.25.0: 2026-11-06 tazuna commit が前回のコミットの後の適用をまとめて 1 コミットに + `-m` で件名を替える。
  v0.26.0: 2026-11-14 watch は同じダウンロードフォルダに 1 つだけ (後から始めた watch に切り替わり、前の watch は終了する)。
  v0.27.0: 2026-11-21 watch の画面で p Enter でパック、c Enter で前回のパックで貼るものをもう一度コピー、b Enter でビルド。
  v0.28.0: 2026-11-21 手順文 v13 (質問で止めず前提を書く・質問には推奨の答え・目的と完了の条件)。
  v0.29.0: 2026-11-21 手順文 v14 (DB に書き込む変更では、頼まれていなくても verify.md を出して完了の条件にする)。
  v0.30.0: 2026-11-28 tazuna verify (PC ごとの設定のビルド・テストを走らせて記録し、人が確かめる所に印を付けて承認を聞き、
  コミットに Tazuna-Verified: / Tazuna-Approved: を書く。watch の v。git.requireVerified)。
  v0.31.0: 2026-11-28 開発の流れの段階 1 (設計書の業務ルール R-n・操作の場面 S-n と確かめ方、`tazuna flow next` で前提を承認するまで
  実装に進まない、手順文 v15・ひな型 v5、コミットに Tazuna-Flow:)。
  v0.32.0: 2026-11-29 開発の流れの段階 2a (テストの段: AI が ID ごとのテストを書き、人が対応表を承認してから実装、`tazuna flow back`、
  当てる前の段の検査 (記録 / 標準)、`pack --quick`、手順文 v16、Tazuna-Flow に stage / tests / outside)。
  v0.33.0: 2026-11-29 開発の流れの段階 2b (verify がテストの結果を業務ルール・場面の ID ごとにまとめ、テストの段では今のコードで
  落ちること、実装の段では通ることを確かめる。テストの承認に結果を出し、Tazuna-Flow に red、レポートに ID ごとの結果の表)。
  v0.34.0: 2026-11-29 開発の流れの段階 2c (設計書の業務ルールに具体的な値の例 (「R-1 例2」の行) を書かせて人が承認し、テストは例ごと。
  手順文 v17・ひな型 v6。厳しさが標準なら例の無いルールの前提を承認しない)。
  v0.35.0: 2026-11-29 開発の流れの段階 3a (実装を済みにした設計書は記録の段: AI が業務ルール・場面・例を同じ ID のまま仕様書へ移し、
  テストと対象ファイルの章・引継ぎ書・決まり (RULES.md) を書く。`tazuna docs check` で文書を検査し、`flow next` で完了。手順文 v18・ひな型 v7)。
  v0.36.0: 2026-11-29 途中で業務ルール・場面を足す・変える (どの段からでも設計書だけの changes.md を当て、承認し直すと足した・変えた ID の
  テストだけを書く。前からある ID の承認済みのテストは確かめ直さない。手順文 v19)。
  v0.37.0: 2026-11-29 開発の流れの段階 3b (当てるときに足した行のコメント (変更の経緯・コメントアウトしたコード・Designer の手書き) を検査して
  知らせ、厳しさ「厳格」なら文書の検査の指摘とあわせて当てずにレポートを返す。厳格の flow next は確かめるもの (!) が残れば進めない。docs check が
  廃止・無い ID を指すコメントを挙げ、verify の報告に足したコメントの割合)。
  v0.38.0: 2026-11-29 開発の流れの段階 3c (verify の手順に coverage を書くと、AI が足した・変えた行のうちどのテストも通らなかった行を人の確認に出す。
  lcov・Cobertura・Clover・JaCoCo・Go。コミットに cov= / nocov=、厳格の flow next は未承認の人の確認が残れば実装を済みにしない)。
  v0.39.0: 2026-11-29 開発の流れの段階 4 (設計書の業務ルール・場面に区分 (新規・変更・現状)。現状の ID のテストはテストの段でも今のコードで通るのが正しい。
  `pack --adopt <名前>` で途中から入れる、`tazuna flow adopt` で今の状態と勧める順。手順文 v20・ひな型 v8。コミットに pinned=)。
  v0.40.0: 2026-11-30 `tazuna migrate` (旧名の slnmix.config.json・.petari/・.gitignore の行・手を加えていない protocol.md・
  PC 全体の設定を tazuna の名前にそろえる。既定は確認だけ、--yes で変える)。
  v0.41.0: 2026-11-30 ashiato の改名 (@tazuna/db・コマンド tazuna-db) に合わせる (手順文 v21 のコマンド、パックから .tazuna-db/・
  .ashiato/ を除く、migrate が ashiato の名残も知らせる)。@tazuna/db 0.4.0 を公開してから公開する。
  v0.42.0: 2026-12-07 watch の p で、対象の設計書が決まらない (draft や前提が未承認の設計書が複数ある) ときに候補を番号付きで出し、
  番号 Enter で選んだ設計書のパックを作る。n も承認を待つ設計書が複数なら番号で選ぶ。
  リポジトリ: https://github.com/ishibashi0112/tazuna (旧 https://github.com/ishibashi0112/petari。GitHub が転送する)
  リリース手順: version を上げて `pnpm publish` (`prepublishOnly` が typecheck → test → build を実行。認証はユーザー)
- **publish 事故と再発防止 (2026-09-14)**: v0.9.0 は `package.json` の version だけ 0.9.0 で、
  同梱 dist/ が v0.8.0 のビルド (PROTOCOL_VERSION=3、vbproj / new-file-style 系のファイルが欠落)
  だった。原因は petari に `prepublishOnly` がなく、`pnpm publish` が**ディスク上の dist/ を
  そのまま**固めたこと (slnmix には元からあり無事だった)。対策として
  `"prepublishOnly": "pnpm typecheck && pnpm test && pnpm build"` を追加。
  npm は同一バージョンの上書きを許さないため v0.9.1 として再公開し、v0.9.0 は
  `npm deprecate` で使わないよう案内する。**publish 後は必ず
  `npm pack <name>@<version>` で中身 (版数・新規ファイルの有無) を検証すること**
- **削除したソースの古いビルドの混入 (2026-10-29)**: v0.13.0 の tarball に、v0.13.0 で消した
  diff-server / editor-html / edit の古い .js が入っていた (43 件。正しくは 40 件)。tsc は
  ソースを消しても出力済みの .js を消さず、`files: ["dist"]` がそれを拾うため。動作には
  影響しないが、待ち受けサーバーのコードが tarball に残ると導入審査の説明 (待ち受けなし) と
  食い違う。対策として `build` の先頭で dist/ を消す (依存を増やさないよう `node -e` の
  fs.rmSync)。ソースを消すリリースでは、publish 後の `npm pack` でファイル数も確かめる
- 大きい変更の後は fallow (`npx -y fallow security` / `npx -y fallow`) で確認を取る運用
  (2026-08-08 初回実行: 実害指摘ゼロ。clipboard.ts の spawn 指摘は誤検知と検証済み。
  2026-08-12 ブラウザ差分ビュー追加後: diff-server.ts の writeHead 指摘 (CWE-113) は
  ヘッダ値がリテラル定数・自前生成乱数 (hex/base64 で CR/LF を含み得ない)・検証済み整数
  のみのため誤検知と検証済み。JS 解禁後の再実行でも同族のみ。
  2026-08-25 失敗レポート診断拡充後の再実行: 既知の誤検知 2 族 (clipboard spawn /
  diff-server writeHead) のみで、新規コード (nearest/report/applier) への指摘なし。
  同日の空行診断 (アラインメント化) + init の removeEmptyLines 検知追加後の再実行も同結果。
  2026-08-30 blank-insensitive マッチ追加後の再実行も既知の誤検知 2 族のみで同結果。
  2026-09-12 .vbproj 自動登録 + newFile auto 追加後の再実行: diff-server writeHead の既知
  誤検知のみで、新規コード (vbproj / new-file-style / vbproj-register) への指摘なし。
  2026-10-28 v0.13.0 (ブラウザ編集の削除) 後の再実行: diff-server.ts の削除で writeHead の
  誤検知族は消え、clipboard spawn の既知誤検知のみ。2026-10-31 v0.14.0 (伏せ字の扱い) 後の再実行も
  clipboard spawn の既知誤検知のみで、新規コード (mask / applier の変更) への指摘なし)
- クリップボード実装 (pbcopy/pbpaste, PowerShell) とブラウザ起動 (infra/browser.ts) は
  自動テストなし (実機確認のみ)。Windows 実機での Get-Clipboard / reg query /
  Known Folder / Start-Process の動作確認が未了
- 規約文はパックの末尾に `<instruction>` タグで囲んで連結する (旧 slnmix v0.7.0〜。v0.15.0 から内蔵の
  規約文を直接使う)。このため
  **規約文に `<instruction>` という文字列を含めない** (protocol.ts の docstring にも明記)。
  規約文の変更時は PROTOCOL_VERSION を上げ、上げる前の版のハッシュを PAST_PROTOCOL_SHA256 に足す
  (v0.15.0 から利用者の作業は要らない。旧 init が書いた protocol.md を見分けるため)
- 埋め込み規約文だけでは AI チャットに無視されることがある (実運用で確認、2026-08-10)。
  チャットサービスが長文貼り付けを要約・検索で処理すると末尾の規約文がモデルに
  届かないため、埋め込みで確実に認識させる方法はない。対策としてチャット本文に
  1 行添える運用を README 連携節に明記し、規約文 v2 で書き出しを自己宣言型
  (「ユーザー本人からの恒常的な指示」) に強化した
- Bun 移行は検討の上で不採用 (2026-08-08)。run-once CLI のため速度差は知覚不能、
  npm 配布 (Node 前提) と情シス審査向けの保守的構成を優先。テストが遅くなったら
  `bun test` のみの部分採用を再検討
