---
title: パック
description: tazuna pack が AI に渡すもの。入るもの・入らないもの、認証情報の伏せ方、チャットへの渡し方、モード。
---

`npx tazuna pack` (watch の画面では `p` Enter) は、プロジェクトのソースを 1 つのファイル (パック) にまとめ、
チャットに貼る本文用テキストと一緒に出します。貼るものはクリップボードに入ります。

| できるもの | 中身 |
|---|---|
| `repomix-output.xml` | パック。コードの全文と `docs/` の文書 (Repomix と同じ形) |
| `repomix-output.prompt.md` | 本文用テキスト。依頼内容・今回編集する文書・ひな型・作業手順・出力規約 |

どちらもリポジトリの直下にでき、`tazuna init` が `.gitignore` に足します。

## チャットへの渡し方

| パックの大きさ | クリップボードに入るもの | チャットでやること |
|---|---|---|
| 約 120K 文字以内 | パック全体 (手順文・規約文を含む) | 本文に貼って送る。添付は要らない |
| 約 120K 文字を超える | 本文用テキスト | `repomix-output.xml` を添付し、本文に貼って送る |

どちらになったかは、実行の最後の 1 行に出ます。分けるのは、M365 Copilot Chat が添付ファイルの中の指示を
「埋め込み指示」として無視し、本文の指示だけに従うためです。AI に従わせたいものはすべて本文用テキストに入っています。

## 入るもの

| 構成 | 集め方 |
|---|---|
| VB.NET / C# (`.sln` / `.vbproj` / `.csproj`) | `.sln` → プロジェクトを読み、ビルドの対象のファイルだけを集める (プロジェクトの外に `<Link>` で置いたソースも拾い、ビルドの対象外の残骸は拾わない)。Designer のファイルは中身の代わりに UI の要約を入れる |
| それ以外 (TypeScript・Python など) | Git が管理しているファイルのうち、`tazuna.config.json` の `include` に一致するもの |
| どちらも | `docs/` の設計書・仕様書・引継ぎ書・決まり、テスト用 DB のテーブル定義 (`docs/db/schema.md` があるとき) |

文字コードは自動で判定し (BOM / UTF-8 / Shift_JIS)、UTF-8 にそろえて入れます。

## 入らないもの

- `.gitignore` / `.repomixignore` に書いたもの、設定の `exclude` に書いたもの
- バイナリ・ロックファイル (`package-lock.json` など)・256KB を超えるファイル
- `node_modules` / `dist` / `build` / `.env*`
- tazuna と tazuna-db の状態のフォルダ (`.tazuna/`・`.tazuna-db/` など。履歴や DB の行の値が入るため)
- `tazuna init` が入れないと判断した種類 (データの `.csv`・鍵の `.pem`・`.npmrc` など)

外したものは理由と一緒にパックの `<skipped_files>` に残します (黙って捨てない)。

## 認証情報を伏せる

認証情報らしき値は、既定で `[MASKED]` に置き換えてから入れます。

- `Password=`・API キー・接続文字列、`パスワード` などの日本語の名前
- 設定ファイルの appSettings・JSON の `"password": "..."`・`DB_PASSWORD=...`・YAML の `password: ...`
- Oracle の `sqlplus scott/...@orcl`・SQL の `IDENTIFIED BY ...`・`curl -u` など
- ランダムな英数字の並び (高エントロピーの値。`--no-strict-mask` で外せる)

TypeScript / JavaScript・Java・C#・Go・Python では、文字列とコメントの中だけを伏せ、`process.env.API_KEY` のような
コードは伏せません (AI がコードを読めるように)。ビルドのエラーや失敗レポートの文面も同じ規則で伏せます。

AI が `[MASKED]` を含む行を一字も変えずに残したときだけ、tazuna は当てるときに元の値に戻して書きます。
伏せた行を書き換えた・写して足した回答は止めます (実際の値を `[MASKED]` で上書きしたり、別の場所に写したりしないため)。

伏せるのは推定です。秘密の値はソースに置かないのが前提で、機密度の高い案件ではパックの中身を確かめてから送ってください。

## モード

モードは、設計書の状態と承認から tazuna が自動で選びます。実行の「文書:」「モード:」の行に出ます。
draft や前提が未承認の設計書が 2 つ以上あると、どれを対象にするか決められないので止まります。`--design <名前>` で
指定するか、watch の画面の `p` で候補から番号で選びます。

| モード | いつ | AI が出すもの |
|---|---|---|
| `design` | 設計書が無い・draft・前提が未承認 | 設計書 (changes.md)・確認事項 |
| `tests` | 前提を承認し、テストが未承認 | ID ごとのテストと verify.md (コードは出さない) |
| `full` | 設計書が ready で承認済み、または設計書が無い小さな変更 | コード (changes.md)・自己検証 |
| `record` | 実装を済みにした | 仕様書・引継ぎ書・決まり (文書だけ) |
| `plan` / `implement` | 大きめの変更を 2 回に分けたいとき (`--mode plan` → `--mode implement --plan plan.md`) | 方針と質問 → 承認した方針での変更 |

よく使うオプション:

```sh
npx tazuna pack --task "依頼文"           # 依頼文を自分で指定する
npx tazuna pack --design 受注入力         # その設計書を新規作成・継続する design モード
npx tazuna pack --quick --task "…"        # 段を分けない小さな変更
npx tazuna pack --adopt 売上集計          # 途中から開発の流れに入れる
npx tazuna pack --no-clip                 # クリップボードに入れない
```

## もっと詳しく

UI の要約・パスの規則・ハイブリッド構成・SDK スタイルの .vbproj・できないこと (MSBuild の完全な評価はしない、など) は、
[PACK.md](https://github.com/ishibashi0112/tazuna/blob/main/docs/PACK.md) にあります。
