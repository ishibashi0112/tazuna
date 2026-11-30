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
| `npx tazuna pack --mode design --design 画面名` | どの段の設計書でも、業務ルール・場面を足す・変える design モード |
| `npx tazuna pack --quick --task "…"` | 段を分けない小さな変更 (テストとコードを 1 つの changes.md で) |
| `npx tazuna pack --adopt 画面名` | すでにある設計書・画面を開発の流れに入れる (区分つき) |
| `npx tazuna pack --mode plan` | 方針だけを先に出させる |
| `npx tazuna pack --no-clip` | クリップボードに入れない |

## 当てる・戻す・見る

| コマンド | すること |
|---|---|
| `npx tazuna watch` | 起動したままにすると、届いた changes.md を確認なしで当て続ける。画面で `p` `c` `b` `v` `n` `h` + Enter |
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

## 開発の流れ

| コマンド | すること |
|---|---|
| `npx tazuna flow` | 設計書ごとの段 (前提 / テスト / 実装 / 記録 / 完了)・承認の状態・ID ごとのテストを見る |
| `npx tazuna flow next` | 前提・テストの対応表・テストの結果・仕様書への記録を見て承認し、次の段に進める |
| `npx tazuna flow back` | 承認を取り消して 1 つ前の段に戻す (完了 → 記録 → 実装 → テスト → 前提) |
| `npx tazuna flow adopt` | 途中から入れるときの、今の状態と勧める順 |
| `npx tazuna docs check` | `docs/` の文書を検査する (ひな型の章・記入指示の残り・仕様書の ID とテスト・対象ファイル) |

## テスト用 DB (tazuna-db)

| コマンド | すること |
|---|---|
| `npx tazuna-db schema --tables "A,B"` | テスト用 DB のテーブル定義を `docs/db/schema.md` に書き出す |
| `npx tazuna-db schema --data --tables "A,B"` | テーブル定義にデータの姿 (件数・区分の値・範囲など) も足す |
| `npx tazuna-db query checks/x.sql` | AI が書いた SELECT を実行し、結果をクリップボードに入れる |
| `npx tazuna-db verify checks/x.verify.md` | AI が書いた手順どおりに操作し、DB の変化の照合結果をクリップボードに入れる |
