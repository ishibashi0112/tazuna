---
title: コマンド早見表
description: tazuna と tazuna-db のコマンドの一覧。
---

どれもリポジトリ (プロジェクト) のフォルダで打ちます。`npx` を付ければ、入れていなくてもその場で取得して動きます。

## 始める

| コマンド | すること |
|---|---|
| `npx tazuna init` | 初回のセットアップ (何度打っても同じ結果)。構成の判定・`docs/`・`.gitignore`・設定ファイル |
| `npx tazuna migrate` | 旧名 (slnmix / petari / ashiato) のファイルを tazuna の名前にそろえる。既定は確認だけ、`--yes` で変える |
| `npx tazuna protocol` | 内蔵の規約文を表示する (`protocol.md` で上書きしたいときの元に) |

## パックを作る

| コマンド | すること |
|---|---|
| `npx tazuna pack` | パックと本文用テキストを作る (モード・依頼文は自動)。貼るものがクリップボードに入る |
| `npx tazuna pack --task "依頼文"` | 依頼文を自分で指定する |
| `npx tazuna pack --design 画面名` | その設計書を新規作成・継続する design モード |
| `npx tazuna pack --mode design --design 画面名` | 済んだ (done) 設計書も開き直して、仕様を足す・変える design モード |
| `npx tazuna pack --mode full --task "…"` | 設計書を書かない小さな変更 |
| `npx tazuna pack --mode plan` | 方針だけを先に出させる |
| `npx tazuna pack --no-clip` | クリップボードに入れない |

## 当てる・戻す・見る

| コマンド | すること |
|---|---|
| `npx tazuna watch` | 起動したままにすると、届いた changes.md を確認なしで当て続ける。画面で `p` `c` `b` `v` `h` + Enter |
| `npx tazuna` | ダウンロードフォルダ (またはリポジトリ直下) の changes.md を当てる |
| `npx tazuna --clip` | クリップボードの changes.md を当てる |
| `npx tazuna --dry-run` | 当てずに、当てたらどうなるかだけを見る |
| `npx tazuna undo` | 直前の適用を巻き戻す (続けて打つと 1 つずつ前へ) |
| `npx tazuna show` | 直前の適用の差分を表示する (VS Code。無ければブラウザ) |
| `npx tazuna list` | 適用の履歴を見る |
| `npx tazuna commit` | 前回のコミットの後に当てた分を、changes.md の概要でまとめてコミットする (`-m "件名"` で件名を替える) |

## ビルドする・確かめる

| コマンド | すること |
|---|---|
| `npx tazuna build` | MSBuild でビルドし、失敗ならエラーと周辺のコードをクリップボードに入れる |
| `npx tazuna verify` | PC ごとの設定のビルド・テストを順に走らせ、人が見る行に印を付け、レポートに残す |
| `npx tazuna verify --dry-run` | 走らせる手順と、確かめる定義の変更だけを表示する |

## 文書

| コマンド | すること |
|---|---|
| `npx tazuna docs check` | `docs/` の文書を検査して知らせる (ひな型の章・記入指示の残り・仕様書の ID とテスト・対象ファイル・ID のコメント)。止めない |
| `npx tazuna comments` | 今あるコメントをファイルごとに数え、変更の経緯・コメントアウトしたコード・業務ルールの中身の多い順に並べる。読むだけ |
| `npx tazuna comments <ファイル>` | そのファイルの指摘の行と、コメントの整理をチャットに頼む文を出す |

0.42.0 までの `npx tazuna flow` (`flow next` / `flow back` / `flow adopt`) は 0.43.0 で無くなりました。打つと、無くなったと
1 行出すだけです ([今あるプロジェクトで使う](/flow/adopt/))。

## テスト用 DB (tazuna-db)

| コマンド | すること |
|---|---|
| `npx tazuna-db schema --tables "A,B"` | テスト用 DB のテーブル定義を `docs/db/schema.md` に書き出す |
| `npx tazuna-db schema --data --tables "A,B"` | テーブル定義にデータの姿 (件数・区分の値・範囲など) も足す |
| `npx tazuna-db query checks/x.sql` | AI が書いた SELECT を実行し、結果をクリップボードに入れる |
| `npx tazuna-db verify checks/x.verify.md` | AI が書いた手順どおりに操作し、DB の変化の照合結果をクリップボードに入れる |
