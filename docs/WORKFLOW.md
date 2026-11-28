# tazuna + M365 Copilot Chat 運用ガイド

「次に何を打てばいいか」を迷ったときに開くページです。tazuna 0.15.0 以降を前提にしています
(以前の `npx petari` は `npx tazuna`、`npx slnmix` は `npx tazuna pack` になりました。下の「petari / slnmix から
移るとき」)。仕組みの背景は
[HANDOFF-slnmix-petari-2026-09.md](HANDOFF-slnmix-petari-2026-09.md) §18・§25 に
ありますが、日常ではこのページだけで足ります。

### petari / slnmix から移るとき

| 以前 | 今 |
|---|---|
| `npx slnmix init` / `npx petari init` | `npx tazuna init` |
| `npx slnmix` (オプションも同じ) | `npx tazuna pack` |
| `npx slnmix build` | `npx tazuna build` |
| `npx petari` / `watch` / `undo` / `show` / `list` | `npx tazuna` / `watch` / `undo` / `show` / `list` (引数は同じ) |

- `slnmix.config.json` は名前を変えなくても読まれます (新しく作るときは `tazuna.config.json`)
- 規約文は tazuna に内蔵になりました。`protocol.md` は手を加えていなければ消してかまいません
  (`npx tazuna pack` が「削除してかまいません」と案内します。消さなくても動きます)
- `docs/`・`.petari/` (適用の履歴と PC ごとの設定)・`.gitignore` の行・設計書の状態行
  (`<!-- slnmix design: ... -->`) はそのままです。`.petari/` だけがあるリポジトリでは tazuna もそれを使い続け、
  `.tazuna/` は作りません (新しく始めるリポジトリは `.tazuna/`)
- `npx petari` と `npx slnmix` もしばらくは動きます (tazuna を呼ぶだけです。実行のたびに移行を知らせる 1 行が出ます)

## 0. 30 秒版

```text
初回だけ   npx tazuna init            (リポジトリ直下で。構成の判定・docs/・.gitignore・
                                       .tazuna/ をまとめて作る)

作業の始めに npx tazuna watch         (起動したままにする。Ctrl+C で終了。pack と build も
                                       この画面で打てるので、端末は 1 つで足りる)

毎回       npx tazuna pack            → 貼るものがクリップボードに入る
                                       (watch の画面なら p を打って Enter)
           Copilot Chat: 本文に貼って送信 (パックが大きいときだけ .xml も添付。
                         どちらかは実行末尾の 1 行に出る)
           AI の changes.md をダウンロード → watch が自動で適用し、結果を
                                       ターミナルのタイトルで知らせる
                                       (watch を使わないときは npx tazuna)
           npx tazuna build           → 失敗ならエラーと周辺のコードがクリップボードに入る
                                         → チャットに貼る (watch の画面なら b を打って Enter)
           (または) npx tazuna verify → ビルドとテストをまとめて走らせて記録する (3-12。
                                         watch の画面なら v を打って Enter)
           pnpm test:all              → 失敗ならクリップボードのレポートをチャットに貼る
           手動確認は引継ぎ書の手動項目だけ → 「OK」と AI に伝える
```

自動テストが無いプロジェクト (旧 WinForms のみ等) では `pnpm test:all` の行が無く、
「ビルド・動作確認 → 結果を AI に伝える」になります (AI にもテストは求められません)。
`npx tazuna build` は MSBuild でビルドするコマンドで、Visual Studio で
ビルドしてエラー一覧をコピーする代わりに使えます。成功すれば何もコピーしません。

設計から始めるか、実装の続きか、引継ぎ書を書くかは tazuna と AI が決めます。
あなたが打つコマンドは `npx tazuna pack` と `npx tazuna` (テストがあれば `pnpm test:all`) だけです。
`npx tazuna watch` を起動しておけば、毎回の `npx tazuna` も要りません。
結果はターミナルのタイトル (タブ・タスクバー) でも知らせるので、ターミナルを開かなくても
「適用した」か「失敗レポートがクリップボードに入った」かが分かります (`--bell` を付けると音も鳴らします)。
当てなかった changes.md (失敗した・適用済みだった) は 15 秒ほど待ってから Downloads から
`.tazuna/unapplied/` へ移すので、Downloads に溜まりません。watch は起動したリポジトリだけに当てます。別のリポジトリ向けらしい changes.md
(対象のファイルがこのリポジトリに無い) は当てずに Downloads に残します。
watch は同じダウンロードフォルダに 1 つだけです (0.26.0)。別の端末やフォルダで watch を始めると、前の watch は
「別の場所で tazuna watch が始まりました」と表示して自分で終了し、新しい方に切り替わります (1 つの changes.md が
2 か所に当たらないように)。前のリポジトリに戻すときは、そこでもう一度 `npx tazuna watch` を実行します。
watch の画面では、1 文字打って Enter でパックとビルドもできます (0.27.0)。pack 用に別の端末を開かなくて済みます。

| 打つもの | すること |
|---|---|
| `p` Enter | パックを作る (その端末で `npx tazuna pack` と打つのと同じ。貼るものはクリップボードに入る) |
| `c` Enter | 前回のパックで貼るものを、もう一度クリップボードに入れる (パックが約 120K 文字以内ならパック全体、超えるなら本文用テキスト。失敗レポートなど別のものをコピーした後や、新しいチャットに貼り直すとき)。パックの後に changes.md を当てていれば、作り直すよう 1 行添える |
| `b` Enter | ビルドする (`npx tazuna build` と同じ。.sln / .vbproj / .csproj のプロジェクトだけ。失敗したらエラーと周辺のコードがクリップボードに入る) |
| `v` Enter | 検証する (`npx tazuna verify` と同じ。PC ごとの設定に書いたビルド・テストを順に走らせて記録する。3-12。0.30.0) |
| `h` Enter | 一覧を出す |

キーの一覧は watch を始めたときと結果のたびに画面に出ます。全角の `ｐ` (IME がオンのとき) や大文字でも同じです。
ビルドは `b` (検証は `v`) を打ったときだけで、適用の後に自動ではしません (差分を確かめてから動かすため)。
パックやビルドの最中に届いた changes.md は、終わってから当てます。誤って watch の画面に複数行を貼り付けても、
中の文字には反応しません。オプション付きのパック (`--task` や `--design`) は、従来どおり別の端末で打ちます。
watch はブラウザのダウンロード先とコードが同じ PC にあるときに使えます。リモート
デスクトップ越しに changes.md を受け渡す運用では、従来どおり `npx tazuna` / `npx tazuna --clip` です。
web と dotnet を分けたアプリ (webview2-bridge の雛形。`.sln` は `dotnet/` の下) でも同じです。
雛形に同梱の設定ファイル (`slnmix.config.json`。`target` と `extraRoots`) がアプリのルートにあるので、
そこで `npx tazuna pack` と打てばアプリのルート基準のパックになり、変更を当てるときのルートと一致します。
C# のプロジェクトも `.sln` / `.csproj` があれば VB.NET と同じ流れです (0.17.0。手順文と UI サマリーが C# 向けになる)。
`.sln` の無いプロジェクト (TypeScript・Python など) も、初回の `npx tazuna init` が
generic 構成の設定を作るので、あとは同じです (3-7)。

## 1. 登場するもの

| もの | 場所 | 役割 |
|---|---|---|
| パック | `repomix-output.xml` | コード全文 + docs/ の全文書。約 120K 文字以内なら丸ごと本文に**貼る** (クリップボードに入っている)。超えるときは Copilot Chat に**添付**する |
| 本文用テキスト | `repomix-output.prompt.md` | 依頼内容・今回編集する文書・ひな型・作業手順・出力規約。パックを添付するときに本文に**貼る** (このときはこちらがクリップボードに入っている) |
| 設計書 | `docs/design/<名前>.md` | 開発の進め方と判断の根拠。1 行目の状態行で draft / ready を管理 |
| 仕様書 | `docs/spec/<名前>.md` | 実装済みの振る舞いの正本 |
| 引継ぎ書 | `docs/HANDOFF.md` | チャット間の申し送りだけ (1 ファイル固定。履歴は git) |
| changes.md | Downloads | AI の回答。コードも文書も同じ形式で、tazuna が適用する |
| 規約文 | tazuna に内蔵 | changes.md の書き方の規約。パックと本文用テキストに自動で入る (ルートに `protocol.md` を置くと、その内容で上書きできる) |
| 自動テスト | `e2e/` (screen / api / host) と `*.spec.ts` / `*.test.ts` | webview2-bridge の雛形が作る。あるプロジェクトでは AI がコードと同じ changes.md でテストも返す |
| 失敗レポート | `test-results/report.md` | `pnpm test:all` が失敗したときの Markdown。クリップボードにも入るのでそのままチャットに貼る |

添付と貼付を分ける理由: Copilot Chat は添付ファイル内の指示を「埋め込み指示」として
無視します。指示が効くのは本文だけなので、AI に従わせたいものはすべて
`.prompt.md` 側に入っています。パックは検索して参照される側です。
パックが小さいときは本文に丸ごと貼れば全文がコンテキストに入り、埋め込みの指示も
効くので、`tazuna pack` はパック全体をクリップボードに入れます (添付は不要)。
以下の手順の「添付 + 貼付」は、パックが小さいときは「貼付だけ」と読み替えてください。

## 2. 全体の流れ

```mermaid
flowchart TD
    S([npx tazuna pack]) --> Q{docs/ の状態}
    Q -->|設計書なし| D1[design モード: 設計書を新規作成\n改修なら現状の仕様書も先に起こす]
    Q -->|設計書が draft| D2[design モード: 質疑応答で仕上げる]
    Q -->|設計書が ready| I1[full モード: 最初のバッチ / 引継ぎ書の続き]
    D1 --> C[Copilot Chat に添付 + 貼付]
    D2 --> C
    I1 --> C
    C --> A[AI の changes.md を npx tazuna で適用]
    A --> K{何が返ってきたか}
    K -->|設計書の更新 + 確認事項| ANS[回答して再び npx tazuna pack]
    K -->|設計確定| S
    K -->|コード変更| B[ビルド・動作確認]
    B -->|エラー| FIX[同じチャットで修正を頼む → tazuna]
    FIX --> B
    B -->|OK と伝える| H[AI が仕様書更新 + 引継ぎ書を出す → tazuna]
    H --> S
    ANS --> S
```

## 3. 場面別の手順

### 3-1. 新しい画面・機能を作り始める (設計書がない)

1. `npx tazuna pack` → 「モード: design (自動: 設計書がないため新規作成)」と出る
2. 新しいチャットにクリップボードの中身を貼り (大きいときは .xml も添付)、続けて「この画面を作りたい。
   資料は添付のとおり」と依頼と資料 (テーブル定義、既存画面のパック等) を渡す
3. AI が設計書の初版 (changes.md の create) と確認事項 (必須 / 後回し) を返す
4. `npx tazuna` で docs/design/ に保存される
5. 確認事項に答えるたびに `npx tazuna pack` → 同じ要領で送る。設計書は本文用テキストに
   全文が入るので、AI は差分だけを replace で返す
6. 必須の確認事項がゼロになった回で AI が「継続判定: 設計確定」と言い、仕様書の
   初版も同じ changes.md に含める。`npx tazuna` で保存したら設計は終わり

途中で別の画面の設計を始めたいときは `npx tazuna pack --design 画面名` で新規作成。
draft の設計書が 2 つ以上あるときは `--design <名前>` で対象を指定します。

### 3-2. 実装を進める (設計書が ready)

1. `npx tazuna pack` → 「モード: full (自動: 設計書が ready ...)」と出る。引継ぎ書があれば
   「続きから」、なければ最初のバッチから
2. 新しいチャットに添付 + 貼付。依頼文は既定で入っているので、追加で言うことは
   通常ありません
3. AI が changes.md (コードと、テストがあるプロジェクトならテストも) を返す →
   `npx tazuna` → `npx tazuna build` → `pnpm test:all`
4. ビルドエラーならクリップボードに入っているエラーと周辺のコードを、テストが失敗したら
   クリップボードに入っている失敗レポート (`test-results/report.md`) を、同じチャットに
   貼って修正を頼む (→ 3 に戻る)
5. 全件通ったら、手動確認は引継ぎ書 (設計書 §9 の「完了条件: 手動確認」) の項目だけ
   行い、「ビルド OK、テスト OK、手動確認 OK」と伝える。AI はその回答で仕様書の更新と
   引継ぎ書の書き直しを changes.md で返し、チャット移行を案内する。テストが無い
   プロジェクトでは従来どおり「ビルド OK、動作確認 OK」
6. `npx tazuna` → `npx tazuna pack` → 新しいチャットへ (→ 1 に戻る)

続けて同じチャットで次のバッチをやりたいときは「このチャットで続ける」と言えば
続きます。

### 3-3. 既存プロジェクトを乗せ替える (設計書と引継ぎ書を手動添付している)

1. `npx tazuna init` (一回だけ。リポジトリ直下で)
2. 設計書を `docs/design/<名前>.md` にコピーし、**1 行目**に状態行を足す。実装中なら
   ready。後回しの件数は未回答の確認事項を数える (分からなければ 0 で可)

   ```text
   <!-- slnmix design: status=ready blocking=0 deferred=3 -->
   ```

3. **最新の**引継ぎ書 1 通を `docs/HANDOFF.md` にコピーする。古い引継ぎ書は docs/ の
   外へ。中の規約や手順のコピーは消してよい (`tazuna pack` が毎回付ける)
4. `npx tazuna pack` → 「文書: 設計書 1 件 [ready ...] / 仕様書 0 件 / 引継ぎ書あり」
   「モード: full (自動: ... 続きから)」と出れば完了
5. 仕様書がないことは `tazuna pack` が AI に伝えるので、最初の回答で仕様書の初版が
   changes.md で返る。`npx tazuna` で保存

docs/ と設定ファイル (`tazuna.config.json`。作られていれば) は git にコミットしてください。
生成物の repomix-output.xml と .prompt.md は init が .gitignore に追記済みです。

### 3-4. 完成済みプロジェクトに仕様追加する (文書が何もない)

設計書も仕様書もない既存プロジェクトを改修するときは、3-1 と同じ操作で始められます。
違いは AI が最初に作る文書です。

1. `npx tazuna init` (一回だけ。リポジトリ直下で)
2. `npx tazuna pack` → 「モード: design (自動: 設計書がないため新規作成)」
3. 新しいチャットに添付 + 貼付し、「この画面にこういう仕様を追加したい」と依頼する
4. AI はまず**改修対象の画面・機能に限った現状の仕様書** (as-is) をコードから起こし、
   同じ changes.md で追加仕様の設計書を出す。設計書の「1-3. 改修の場合: 現状と変更点」が
   仕様書の § を参照する形になる。`npx tazuna` で両方保存
5. 以降は 3-1 と同じ (確認事項に答える → 設計確定 → 実装)。実装が進むと仕様書の
   実装状況が「未」から「実装済み」に更新されていく

プロジェクト全体の仕様書を一度に起こすことはしません (量が多すぎて品質もチャットも
持たないため)。別の画面を改修するときに、その画面の仕様書が同じ要領で増えていきます。
先に全体を文書化しておきたい場合は、画面ごとに「この画面の現状の仕様書を起こして」と
依頼して `npx tazuna` で保存していけば、後の改修が速くなります。

### 3-5. AI から「継続判定」が返ってきたとき

| 表示 | 意味 | あなたがすること |
|---|---|---|
| 継続判定: 継続 | このチャットで続ける | そのまま次の依頼や回答を送る |
| 継続判定: 引継ぎ | バッチ完了。引継ぎ書の changes.md が一緒に返っている | `npx tazuna` → `npx tazuna pack` → 新しいチャットへ。続けたければ「このチャットで続ける」 |
| 継続判定: 引継ぎ推奨 (理由) | changes.md 3 回以上 / 失敗レポート 2 回 / パック再添付 のどれか | 切り替えるなら「引継ぎ書を出して」と頼む。続けるなら続ける |
| 継続判定: 設計確定 | 必須の確認事項ゼロ (design モード) | `npx tazuna` → `npx tazuna pack` → 新しいチャットで実装開始 |

「引継ぎ」の条件である「ビルドと動作確認の成功」は、自動テストがあるプロジェクトでは
「`pnpm test:all` が全件成功し、引継ぎ書の手動項目も OK」と読み替えます。テストが
1 本でも落ちているうちは修正のラリー (継続) です。

同じエラーに 2 回以上失敗しているときは、失敗した試行が残るチャットより、
修正途中のコードを含む最新パックで始め直す方が早いことが多いです。途中で引き継ぐと
引継ぎ書に「未解決のエラーと試したこと」が残るので、次のチャットは同じ試行を
繰り返しません。

### 3-6. tazuna が失敗したとき

失敗レポートは既定でクリップボードにコピーされます。そのままチャットに貼れば AI が
修正版の changes.md を返します。watch はその修正版を自動で当てます。失敗した changes.md は
当て直さず、15 秒ほどで Downloads から `.tazuna/unapplied/` へ移します (修正版も `changes.md` の名前で保存されます)。
2 回続けて失敗したら、AI が見ているパックと手元の
コードがずれています。`npx tazuna pack` でパックを作り直し、新しいチャットで始めてください
(引継ぎ推奨が出ます)。

「この changes.md は適用済みです」と出て止まったら、ファイルの取り違えです。以前に当てた changes.md をもう一度渡しているので、最新の回答の
changes.md (`changes (1).md` などの連番付きでもそのまま使えます) を当ててください。
git で手動で戻したなど、本当に当て直したいときだけ `--force` を付けます
(`npx tazuna undo` で戻したものは付けなくても当て直せます)。

### 3-7. .sln の無いプロジェクト (TypeScript・Python など) で使う

`.sln` / `.vbproj` / `.csproj` の無いプロジェクトでも、`tazuna pack` → Copilot Chat → `tazuna` の流れは
そのまま使えます。本家 repomix で代用すると `.prompt.md` (本文に貼る手順文・規約文) が
作れず、添付末尾に埋めた規約文は Copilot に無視されるため、AI の返答が changes.md の
規約から外れてパースで落ちます。`tazuna pack` を使えばその経路を塞げます。

1. `npx tazuna init` (一回だけ。リポジトリ直下で)。`.sln` / `.vbproj` / `.csproj` が無いので、
   git が管理しているファイルの拡張子を見て、`tazuna.config.json` に `"kind": "generic"` と
   `include` (入れる種類。`**/*.py` など) と `exclude` (`vendor/**`・`*.min.js`・生成コードなど) を書く (0.18.0〜)。
   見つけた言語・入れないもの (データの `.csv`・鍵の `.pem`・`.npmrc` など)・中身の大きさの目安を表示する
2. 以降は 0 章と同じ。`npx tazuna pack` が「対象: generic 構成」と表示し、**git が管理しているファイル**
   (コミット済みのものと、`.gitignore` に一致しない未コミットのもの) のうち `include` に一致するものでパックと
   `.prompt.md` を作る。バイナリ・ロックファイル (`package-lock.json` など)・256KB を超えるファイル・
   `node_modules` / `dist` / `build` / `.env*` は除き、理由をパックの `<skipped_files>` に残す。手順文は
   VB 固有の項目を外した文面 (先頭行に `layout: generic`) になる
3. docs/ 連携・継続判定・自動テストの節も同じように使える (init が docs/ も作る)

あとから別の言語のファイルを足したときは、`tazuna.config.json` の `include` に足すまでパックに入りません
(`npx tazuna pack` が「設定で入れていないファイル: include に一致しない 1 件 (.go 1 件)」のように知らせます)。
入れたくないものは `exclude` に書きます (`.repomixignore` に書いても同じ)。
`tazuna.config.json` の `extraRoots` に `{ "path": "src", "kind": "src", "include": ["**/*.py"] }` のように
ディレクトリを書くと、git の一覧ではなく書いたディレクトリだけになります。
git のリポジトリでないフォルダでは `extraRoots` が必要です (init が `src` / `tests` などの実在するディレクトリ、
無ければ言語の分かるソースを含む直下のディレクトリを、中の拡張子から決めた `include` と一緒に書きます)。

認証情報の自動マスクは、TypeScript / JavaScript・Java・C#・Go・Python では文字列とコメントの中だけを伏せ、
`process.env.API_KEY` のようなコードは伏せません (AI がコードを読めるように)。

### 3-8. テスト用 DB の値を確かめる (ashiato)

AI に DB の値を推測させず、確認用の SELECT を書かせて手元で実行し、結果を貼ります。
DB に接続するのは ashiato だけで、実行するのは SELECT だけです (1 文でも違えば 1 文も
実行しません)。接続には SELECT だけを許可したユーザーを使い、テスト用 DB の値を
チャットに貼ってよいかは社内の決まりに従ってください。

0. 一回だけ: `npm install -g ashiato mssql oracledb` (使う DB のドライバーだけでよい) で
   ashiato を入れる。グローバルに入れておくと、アプリのルートで `npx ashiato ...` が
   そのまま動く。社内のレジストリに ashiato が無いときは、パッケージファイルから入れる
   (ashiato の docs/trial-guide.ja.md の 2-2)
1. 一回だけ: `npx ashiato schema --tables "<使うテーブル>"` でテーブル定義を
   `docs/db/schema.md` に書き出す (接続先は `--db` か環境変数 `ASHIATO_DB_URL`)。
   テーブルが変わったら打ち直す。
   `--data` を付けると (ashiato 0.3.0〜)、件数・参照・区分の値・書式・範囲などの「データの姿」も
   書き足し、AI はそれを先に使って、同じことを確かめる SQL を出さなくなる (手順文 v12)。
   区分の値や範囲などの値が入り、コミットしていなくても次の `npx tazuna pack` からチャットに渡るので、
   書き出したらすぐ schema.md を読む。
   名前から分からない個人の情報の列は `docs/db/data-rules.json` の `hide` に足して打ち直す
2. 以降の `npx tazuna pack` が「DB の確認・動作検証: あり」(`--data` なら「データの姿つき」も) と表示し、パックにテーブル定義を、
   手順文に「DB の確認」「動作検証」の節を入れる
3. AI は値の確認が要るとき、`checks/<名前>.sql` を changes.md で出し、回答の末尾に
   `npx ashiato query checks/<名前>.sql` を書く。tazuna で当ててからそのコマンドを打つと、
   結果 (文ごとの見出し・SQL・先頭 50 行) がクリップボードに入るので、チャットに貼る
4. SELECT 以外が混ざっていると「Nothing was run」で何も実行せず、理由がクリップボードに
   入る。そのままチャットに貼れば書き直してもらえる

### 3-9. 画面の操作で DB が期待どおりに変わるかを確かめる (ashiato verify)

3-8 と同じ準備 (`docs/db/schema.md`) で、手順文に「動作検証」の節も入ります。どのアプリ
(旧 WinForms・Web 画面・バッチ) でも使えます。ashiato は 0.2.0 以降が必要です。

1. AI は動作を確かめるとき、`checks/<名前>.verify.md` (手順ごとの操作と、期待する DB の
   変化) を changes.md で出し、回答の末尾に `npx ashiato verify checks/<名前>.verify.md`
   を書く。画面やバッチが DB に書き込む動きを変える依頼では、頼まなくても出し、すべて OK を
   完了の条件にする (手順文 v14、0.29.0)。tazuna で当ててからそのコマンドを打つ
2. 手順が 1 つずつ表示される。アプリで操作してから Enter を押す (画面に出たことなどを
   メモしたいときは、入力してから Enter。`s` で飛ばす、`q` で終わる)
3. 手順ごとに `✓ OK` か `✗ NG` が出る。NG のときは違いが表示され、書き込みが遅れていた
   だけなら `r` でもう一度照合できる
4. 最後に、OK / NG とメモの表・期待との違い・変わった行がクリップボードに入るので、
   チャットに貼る。AI はそこから、コードの不具合か期待の書き違いかを判断する
5. 手順ファイルの書き方が違う・ないテーブルを書いていると「Nothing was checked」で何も
   照合せず、直すべき点がクリップボードに入る。そのままチャットに貼れば書き直してもらえる

テーブルが多い DB では、すべてのテーブルを読むと時間がかかります。`--tables "A,B,C"` で
見張るテーブルを絞ってください (手順ファイルに書かれたテーブルは含めます)。Excel の証跡が
要るときは `--save-session` を付け、表示された `ashiato export ...` を打ちます。

### 3-10. changes.md 1 回ごとにコミットする (git.commitEachApply)

`.tazuna/config.json` で有効にすると、**次の changes.md を当てる直前に、前回の適用の分を
コミット**します (0.23.0)。当てた直後にはコミットしないので、git diff には常に「最後に当てた分と、
その後の手修正」だけが出て、確かめてからビルドする流れはそのままです。

```json
{ "git": { "commitEachApply": true } }
```

1. 作業用のブランチを切る (ここはご自身で。例: `git switch -c feature/受注画面`)
2. changes.md ① を当てる (watch でも `npx tazuna` でも同じ)。git diff で ① だけを確かめ、ビルドや手修正をする
3. changes.md ② が来ると、tazuna がまず ① の分 (確かめる間の手修正を含む) を ① の概要でコミットし、
   それから ② を当てる。結果の最後に「次の changes.md を当てる前に「件名」でコミットします」と、次の
   コミットの件名が出る
4. バッチの最後 (引継ぎ書の回など) を確かめたら `npx tazuna commit` で締める
5. 共有の前にまとめたければ squash してから push する (push はしません)

- コミットするのは前回の適用で tazuna が書いたファイルだけです。手で変えたほかのファイルや、
  ステージ済みの変更は入れません (それらはご自身でコミットしてください)
- メッセージは changes.md の概要から作ります (最初の 1 文が件名。末尾に `Tazuna-History: <履歴 ID>`)。
  0.24.0 の規約文 (v6) は、概要の 1 行目を「〜を追加」の形の 40 文字以内の要約にするよう AI に求めるので、
  件名を考える必要はありません。AI が「変更概要:」のような見出しを付けても件名からは外します。
  変えたいときは、次を当てる前にご自身でコミットしてください。前回の適用の後にコミットが増えている
  (ブランチを変えた) ときは、ご自身でコミットしたものとみなして tazuna はコミットしません
- コミットしたものは `npx tazuna undo` では戻せません (`git revert` を案内します)。まだコミットしていない
  最後の 1 回は今までどおり `npx tazuna undo` で戻せます
- tazuna のコミットではフック (pre-commit など) を動かしません。確かめる前の changes.md が書き換えた
  フックを動かさないためです。フックを通したいときはご自身でコミットしてください
- コミットできないとき (git の名前が未設定・別の git の操作中など) は、次の changes.md を当てずに止めます。
  git の問題を直してから当て直してください
- 設定を有効にしなくても、`npx tazuna commit` でコミットできます (次の項)
- `npx tazuna verify` を使っているリポジトリでは、コミットの末尾に検証の記録 (`Tazuna-Verified:`) も書きます (3-12)

**機能ごとに 1 コミットにしたいとき (設定なし。0.25.0)**: 設定を有効にせずに当て続け、区切り (引継ぎ書の回など) で
`npx tazuna commit` を打つと、前回のコミットの後に当てた changes.md をまとめて 1 コミットにします。実装・ビルドエラーの
修正・仕様書と引継ぎ書の更新が 1 つのコミットに入ります。

```
受注一覧に得意先コードの絞り込みを追加

- 受注一覧に得意先コードの絞り込みを追加
- ビルドエラーを修正
- 仕様書と引継ぎ書を更新
```

- 件名は最初の changes.md の要約です。替えたいときは `npx tazuna commit -m "件名"`。何が入るかは
  `npx tazuna commit --dry-run` で確かめられます
- 入れるのは、それらの回で tazuna が書いたファイルだけです (手修正を含む)。途中でご自身でコミットした・ブランチを
  変えたときは、その後に当てた分だけをまとめます
- VS Code の「変更を破棄」などで元に戻した回 (書いたファイルがどれもコミットと同じ) は、件名にも本文にも入れません。
  元に戻した後にそのファイルを手で変えたときは、その手修正は入ります
- 設定の `historyLimit` (履歴の件数の上限) を超えても、まだコミットしていない回の履歴はコミットするまで残します
- コミットするまで変更が積み重なるので、VS Code のソース管理には複数回分の変更が並びます。最後の 1 回だけを
  見るときは `npx tazuna show` を使います (3-11)
- 1 回ごとのコミット (設定あり) で作業用のブランチに細かく残し、main に入れるときに `git merge --squash` で
  まとめる使い方もできます

### 3-11. 当てた変更の差分を見る

おすすめは **VS Code の「ソース管理」**(左端の枝分かれのアイコン。Ctrl+Shift+G) です。変更したファイルが並び、
クリックすると変更の前後を左右に並べて見られます。3-10 の設定を有効にしておくと、ここに並ぶのは
**最後に当てた changes.md の分と、その後の手修正だけ**になるので、毎回どこを見ればよいかで迷いません。

適用の結果には、ファイルごとに増減の行数 (`replace src/Orders/OrderForm.vb — 2/2 ブロック (+12 -3 行)`) が
出ます (0.24.0)。行数の多いファイルから見ると、大きな変更を見落としません。

ほかの見方:

| コマンド | 見えるもの |
|---|---|
| `npx tazuna show` | tazuna が当てる前と後を VS Code で比べる (複数のファイルなら選ぶ)。手修正は含まない |
| `npx tazuna show --mine` | 当てた後に手で直した分だけ |
| `npx tazuna show --browser` | 全ファイルの前後を 1 ページに並べてブラウザで見る (VS Code が無い PC でも) |
| `git diff` | ターミナルで見る (手修正を含む) |

Windows では、VS Code を既定の場所 (ユーザーごと・システム全体のどちらでも) に入れていれば、`npx tazuna show` が
Code.exe を見つけて VS Code で開きます (0.24.0。それより前の版は設定に Code.exe の場所を書かないと
ブラウザで開いていました)。別の場所に入れたときは、`.tazuna/config.json` の `vscodeCommand` に Code.exe の
絶対パスを書いてください。

### 3-12. ビルドとテストをまとめて走らせて記録する (tazuna verify)

`npx tazuna verify` は、あなたが決めたビルド・テスト (単体テスト・E2E など) を順に走らせ、結果をレポートに残します
(0.30.0)。watch の画面では `v` を打って Enter です。「AI が書いたコードを、どの検証で確かめたか」を、毎回同じ形で
残すためのものです。

**1. 走らせるものを PC ごとの設定に書く (初回だけ)**

`%APPDATA%\tazuna\config.json` (エクスプローラーのアドレス欄に `%APPDATA%\tazuna` と打つと開けます。無ければ作る)
に書きます。リポジトリの `tazuna.config.json`・`.tazuna/config.json` には書けません (AI の changes.md で書き換えられる
場所に、走らせるコマンドを置かないため)。

```json
{
  "verify": {
    "steps": [
      { "name": "ビルド", "builtin": "msbuild" },
      { "name": "単体テスト", "key": "test", "command": "npm", "args": ["test"], "results": "test-results/junit.xml" },
      { "name": "E2E", "key": "e2e", "command": "npx", "args": ["playwright", "test"], "results": "test-results/results.json", "timeoutSec": 1200 }
    ]
  }
}
```

- `builtin: "msbuild"` は `npx tazuna build` と同じビルドです (`configuration` で Debug / Release、`msbuild` で MSBuild.exe の場所)
- `command` はコマンド名か絶対パス。`args` は 1 つずつ配列に書きます (シェルを通さないので、`&&` や `|` は使えません)。
  `.ps1` などのスクリプトは `powershell.exe` を `command` に、スクリプトを `args` に書きます
- `results` はテストの結果のファイル (JUnit XML・TRX・Playwright の JSON・CTRF・e2e の report.json) の、リポジトリからの
  パスです。書いておくと件数 (`12 / 12` など) と失敗したテストの名前をレポートに出します。テストの道具の側で、その場所に
  結果を書くよう設定してください
- `key` はコミットの記録に出る短い名前 (英小文字)。`cwd` (実行する場所)・`env` (足す環境変数)・`timeoutSec` (既定 1800 秒) も書けます
- リポジトリごとに変えるときは `"projects": [ { "root": "C:\\work\\order", "steps": [ ... ] } ]` を足します
  (ルートが一致したリポジトリではその手順を使う)
- 設定が無くても、.sln / .vbproj / .csproj のあるプロジェクトではビルドだけを行います

**2. 走らせる**

1. changes.md を当て、git diff (VS Code のソース管理) で確かめる
2. `npx tazuna verify` (watch の画面なら `v` Enter)
3. AI の変更にビルド・テストの定義 (.vbproj・package.json・テストの設定・.ps1 など) が含まれていれば、その差分を出して
   「走らせてよいか」を聞きます。PC の外へ出る・消す操作 (Process.Start・File.Delete・通信など) を足した行も、
   テストから呼ばれると走らせた時点で動くので、ここで出します。中身を確かめて `y` で走らせます (それ以外は止めます)。
   同じ中身に一度 OK すれば、次からは聞きません
4. 手順を順に走らせます。失敗したらそこで止め、**失敗の文面 (コマンド・出力の末尾。認証情報は伏せる) がクリップボードに
   入る**のでチャットに貼ります (`npx tazuna build` と同じ往復)。すべて通ったときも短い報告が入ります
5. すべて通ったら、**人が見るべき行だけ**を出します (下の表)。その行を確かめて `y` で承認します。`y` 以外なら
   「未承認」のまま記録します (後で確かめてから、もう一度 verify を走らせれば承認できます)。同じ中身を一度承認すれば、
   次からは聞きません
6. 結果は `.tazuna/reports/<日時>.md` に残ります (どの検証を・何件通って・何秒かかったか、人が確かめた行と承認した人、
   ビルド・テストの定義の変更と OK した人、検証したファイルの指紋)。上司やレビューの人にはこの .md を見せます

| 印 | 付く行 |
|---|---|
| テストを弱める変更 | テストのファイルを消した・期待値の行 (Assert・expect など) を消した / 書き換えた・skip / only / Ignore を足した・verify.md の期待を消した |
| DB への書き込み | 足した行の INSERT / UPDATE / DELETE / MERGE / CREATE TABLE など・ExecuteNonQuery・SaveChanges など |
| PC の外へ出る・消す操作 (走らせる前に出す) | Process.Start・Shell・File.Delete などの削除・HttpClient / fetch などの通信・レジストリ・接続文字列 |
| 重要箇所 | `tazuna.config.json` の `review` に書いたもの (下) |
| テスト・確認の手順の無い変更 | テストの結果のファイル (`results`) を読む手順があるのに、コードだけを変えてテストも verify.md も変えていない |

印は行の文字だけで付けます (見落とすより付け過ぎる側)。字下げを変えただけ・場所を移しただけの行や、テスト・文書の中の
SQL には付けません。金額や税の計算のように、チームで必ず見ると決めた所はリポジトリの `tazuna.config.json` に書きます
(チームで共有する規則なのでリポジトリに置きます。AI がこれを変えると、走らせる前の確認に出ます)。

```json
{ "review": { "paths": ["src/Billing/**"], "words": ["金額", "単価", "税"] } }
```

**3. コミットに残す**

`npx tazuna commit` (と 3-10 の設定) は、コミットするファイルが検証したときと同じ中身なら、メッセージの末尾に
次のような行を書きます。

```
Tazuna-Verified: build=ok test=12/12 e2e=5/5 files=3f9a0c1d2e4b report=2026-11-28_101530
```

検証の後にファイルを変えていれば `Tazuna-Verified: stale report=…`、検証していなければ `Tazuna-Verified: none` です
(`npx tazuna verify` を一度も使っていないリポジトリでは書きません)。git log で「どのコミットを検証済みで入れたか」が分かります。

人が確かめたもの (走らせる前の定義の変更・検証の後の印) があれば、次の行も足します。未承認の印があれば
`Tazuna-Approved: pending db=1 report=…` です。

```
Tazuna-Approved: defs=1 db=2 report=2026-11-28_101530 by=山田
```

**検証していないコミットを止めたいとき**: `.tazuna/config.json` に `"git": { "requireVerified": true }` (既定は false)。
`npx tazuna commit` と 3-10 の自動コミットは、検証したときと同じ中身で、すべて通り、印がすべて承認済みのときだけ
コミットします。3-10 の設定と一緒に使うと、検証していない回の次の changes.md は当てずに止めます (検証してから当て直す)。

- 自動で走らせることはしません (適用の後も、コミットの前も)。走らせるのは `verify` を打ったときだけです
- 走らせるのは AI が書いたテストとコードです (手でテストを走らせるのと同じ)
- 印は「人が見る所を絞る」ためのもので、印の無い変更が安全だと保証するものではありません。気になる回は従来どおり差分を見てください
- `npx tazuna verify --dry-run` で、走らせる手順と確かめる定義の変更だけを表示します (走らせない)

## 4. コマンド早見表

```text
npx tazuna init                    初回セットアップ (リポジトリ直下で。冪等)
npx tazuna pack                    パックと本文用テキストを作る (モード・依頼文は自動)
npx tazuna pack --task "依頼文"    依頼文を自分で指定する (既定文の代わり)
npx tazuna pack --design 画面名    その設計書を新規作成 / 継続する design モード
npx tazuna pack --mode plan        方針だけ先に出させる
npx tazuna pack --no-clip          クリップボードに入れない (既定は貼るものを自動でコピー)
npx tazuna pack --init-docs        docs/ 連携だけを設定する (init に含まれる)
npx tazuna pack --init-config      VB.NET 以外向けの tazuna.config.json だけを作る (init に含まれる)
npx tazuna build                   MSBuild でビルドし、失敗ならエラーと周辺のコードをコピー
npx tazuna verify                  PC ごとの設定のビルド・テストを順に走らせ、レポートに残す (3-12)

npx tazuna watch                   起動したままにすると、届いた changes.md を確認なしで適用し続ける
                                   (画面で p Enter: パック / c Enter: 貼るものをもう一度コピー / b Enter: ビルド /
                                    v Enter: 検証)
npx tazuna                         Downloads の changes.md を適用
npx tazuna undo                    直前の適用を巻き戻す (続けて実行すると 1 つずつ前へ)
npx tazuna show                    直前の適用の差分を表示 (3-11)
npx tazuna commit                  前回のコミットの後に当てた分を、changes.md の概要でまとめてコミット (3-10)
npx tazuna protocol                内蔵の規約文を表示する (protocol.md で上書きしたいときの元に)

npx ashiato schema --tables "A,B"   テスト用 DB のテーブル定義を docs/db/schema.md に書き出す (3-8)
npx ashiato schema --data --tables "A,B"  テーブル定義にデータの姿 (件数・区分の値・範囲など) も足す (3-8)
npx ashiato query checks/x.sql     AI が書いた SELECT を実行し、結果をコピー (3-8)
npx ashiato verify checks/x.verify.md  AI が書いた手順どおりに操作し、DB の変化の照合結果をコピー (3-9)
```

## 5. よくある迷い

- **モードが思っていたのと違う** → `npx tazuna pack` の「文書:」「モード:」の行を見る。
  設計書の状態行 (1 行目) が draft か ready かで決まる。手で直してよい
- **設計書に状態行がない** → 警告が出て ready 扱いになる。1 行目に足す
- **draft の設計書が複数ある** → `--design <名前>` で対象を指定する
- **AI が依頼に無いことを決めて changes.md を出した** → 決めたことは changes.md の概要 (コミットの本文にもなる) に
  `前提: ` で始まる行で書いてある (手順文 v13、0.28.0)。差分と一緒に読み、違っていればその行を引いて直すよう頼むか、
  `npx tazuna undo` で戻す。AI は曖昧なところがあっても質問で止まらず、最も確からしい読み方で進める
- **AI が質問だけを返した** → 変える画面が決められない・データを消す / 書き換える・テーブルや列の作りまで決めてしまう、
  などのときだけ質問で止まる。質問には 1 つずつ推奨の答えが付いているので、それでよければ「推奨どおり」と返す
- **AI が継続判定を書かない** → 「継続判定は?」と聞く。手順文は本文に貼った
  クリップボードの中身 (.prompt.md またはパック全体) にあるので、貼り忘れると出ない
- **クリップボードに入っていない** → 実行末尾の警告を見る。PowerShell が制限された
  環境などでは自動コピーできないので、従来どおり .prompt.md を開いて貼る
- **引継ぎ書が古い** → AI が出した changes.md を tazuna で当てていない。Downloads を確認
- **本文用テキストが 120K 文字を超えた** (警告が出る) → 設計書を分割するか、
  design モード以外では設計書は本文に入らないので、設計を確定させて実装に進む
- **`--mode design` でエラー** → docs/ 連携が要る。`npx tazuna init`
- **「.sln / .vbproj が見つかりません」** → 初めてなら `npx tazuna init` (VB.NET 以外も
  これで generic 構成になる。3-7)。VB.NET なら `.sln` のある場所で実行するか
  設定ファイルの `target` を書く
- **`.sln` が 2 段以上深い** → init は 1 段下までしか探さない。設定ファイル (`tazuna.config.json`) に
  `"target": "<パス>/<名前>.sln"` を書いてから `npx tazuna init` を打つ
- **差分をどこで見ればよいか分からない** → VS Code の「ソース管理」で見る。3-10 の設定を有効にすると、
  最後に当てた分と手修正だけが並ぶ (3-11)
- **コミットメッセージを考えるのが面倒** → 3-10 の設定を有効にすると、changes.md の概要の 1 行目を件名にして
  tazuna がコミットする。区切りの最後だけ `npx tazuna commit` を打つ。機能ごとに 1 コミットでよければ、設定なしで
  区切りに `npx tazuna commit` を打つ (まとめて 1 コミット)
- **実装と仕様書の更新が別のコミットになる** → 設定なしで区切りに `npx tazuna commit` を打つと 1 つにまとまる (3-10)
- **「… が両方あります」で止まる** → `tazuna.config.json` と `slnmix.config.json` の
  どちらか一方を残す (中身を 1 つにまとめる)
- **パックに入れたくないファイルが入る (VB.NET 以外)** → `tazuna.config.json` の `exclude` か、`.gitignore` /
  `.repomixignore` に書く。入ったファイルはパックの `<directory_structure>` で確かめられる
- **足したファイルがパックに入らない (VB.NET 以外)** → `tazuna.config.json` の `include` に拡張子
  (`"**/*.go"` など) を足す。`npx tazuna pack` の「設定で入れていないファイル」の行に、入らなかった拡張子が出る
- **パースが続けて失敗する (TS プロジェクトで repomix を使っている)** →
  規約文が本文に届いていない。`npx tazuna pack` に切り替えて `.prompt.md` を貼る (3-7)。
  当座は `npx tazuna protocol` の出力を本文に貼れば規約文だけは届く
