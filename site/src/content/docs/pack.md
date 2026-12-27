---
title: パック
description: tazuna pack が AI に渡すもの。入るもの・入らないもの、サーバー側とフロントが同居する構成、認証情報の伏せ方、チャットへの渡し方。
---

`npx tazuna pack` (watch の画面では `p` Enter) は、プロジェクトの全体像を 1 つのファイル (パック) にまとめ、
チャットに貼る本文用テキストと一緒に出します。貼るものはクリップボードに入ります。

| できるもの | 中身 |
|---|---|
| `repomix-output.xml` | パック。コードと `docs/` の文書 (Repomix と同じ形) |
| `repomix-output.prompt.md` | 本文用テキスト。作業手順・出力規約・AI に伝える文書 |

どちらもリポジトリの直下にでき、`tazuna init` が `.gitignore` に足します。

## チャットへの渡し方

| パックの大きさ | クリップボードに入るもの | チャットでやること |
|---|---|---|
| 約 120K 文字以内 | パック全体 (作業手順・出力規約を含む) | 本文に貼り、やりたいことを書いて送る。添付は要らない |
| 約 120K 文字を超える | 本文用テキスト | `repomix-output.xml` を添付し、本文に貼って、やりたいことを書いて送る |

どちらになったかは、実行の最後の 1 行に出ます。分けるのは、M365 Copilot Chat が添付ファイルの中の指示を
無視し、本文の指示だけに従うためです。

## 入るもの

| プロジェクトの形 | 入るもの |
|---|---|
| VB.NET / C# のソリューション (`.sln` / `.slnx`) | 書かれたプロジェクトのビルド対象のソースと、参照先のプロジェクト。デザイナーのファイルは、画面の項目の要約になる |
| ソリューションの無い `.vbproj` / `.csproj` (.NET SDK 形式も) | 見つけたプロジェクトすべてと、その参照先 |
| サーバー側 + フロント (WebView2 + Vite + React など) | 上に加えて、プロジェクトファイルに書かれていないもの (フロントのソース・`appsettings.json`・README・SQL など) |
| TypeScript・Python・Go・Java・PHP など | Git が管理しているファイルのうち、`tazuna.config.json` の `include` に一致するもの |

どの形でも、`docs/` の仕様書・作業メモ・決まりと、`docs/db/schema.md` があればテスト用 DB のテーブル定義が入ります。
VB.NET / C# では、言語と .NET の版・参照などのビルド環境の要約も入ります (使えない構文を AI が書かないように)。

ソリューションがリポジトリの直下に無くても (`server/OrderApp.slnx` など)、下のフォルダから探します。フォルダが分かれていても、
リポジトリの直下で打てば全体が 1 つのパックに入ります。文字コードは自動で判定し (Shift_JIS も)、UTF-8 にそろえます。

```text
対象: C:\work\OrderApp\server\OrderApp.slnx(設定ファイルの target)
参照をたどって足したプロジェクト: Core
プロジェクトファイル以外のファイル: 12 件 / 約 4K 文字(web/ 5 件・server/ 4 件・直下 3 件。…)
```

## 入らないもの

- `.gitignore` / `.repomixignore` に書いたもの、設定の `exclude` に書いたもの
- バイナリ・ロックファイル (`package-lock.json` など)・256KB を超えるファイル
- `node_modules` / `dist` / `build` / `bin` / `obj` / `.env*`
- データ (`.csv` など)・鍵や認証情報のファイル (`.pem`・`.npmrc` など)・取り込んだコード (`vendor/` など)・生成コード
- どのプロジェクトにも入っていない `.vb` / `.cs` (ビルドされない古いコードや控え。AI が取り違えるため)
- tazuna の状態のフォルダ (`.tazuna/`。適用の履歴が入るため)

入れたくないものは、`tazuna.config.json` の `exclude` に足します。

```json
{ "exclude": ["web/legacy/**"] }
```

外したものは、件数か理由を端末とパックに出します (黙って捨てない)。

## 認証情報を伏せる

認証情報らしき値は、既定で `[MASKED]` に置き換えてから入れます。

- `Password=`・API キー・接続文字列、`パスワード` などの日本語の名前
- 設定ファイルの appSettings・JSON の `"password": "..."`・`DB_PASSWORD=...`・YAML の `password: ...`
- Oracle の `sqlplus scott/...@orcl`・SQL の `IDENTIFIED BY ...`・`curl -u` など
- ランダムな英数字の並び (高エントロピーの値。`--no-strict-mask` で外せる)

TypeScript / JavaScript・Java・C#・Go・Python では、文字列とコメントの中だけを伏せ、`process.env.API_KEY` のような
コードは伏せません (AI がコードを読めるように)。失敗レポートの文面も同じ規則で伏せます。

AI が `[MASKED]` を含む行を一字も変えずに残したときだけ、tazuna は当てるときに元の値に戻して書きます。
伏せた行を書き換えた・写して足した回答は止めます (実際の値を `[MASKED]` で上書きしたり、別の場所に写したりしないため)。

伏せるのは推定です。秘密の値はソースに置かず `.env` などに置き、機密度の高い案件ではパックの中身を確かめてから送ってください。

## もっと詳しく

UI の要約・パスの規則・設定ファイルの全項目・できないこと (MSBuild の完全な評価はしない、など) は、
[PACK.md](https://github.com/ishibashi0112/tazuna/blob/main/docs/PACK.md) にあります。
