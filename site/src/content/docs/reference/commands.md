---
title: コマンド早見表
description: tazuna のコマンドの一覧。
---

どれもリポジトリ (プロジェクト) のフォルダで打ちます。`npx` を付ければ、入れていなくてもその場で取得して動きます。
ふだん使うのは `init` (初回だけ) と `watch` の 2 つです。ボタンで使うときは [VS Code で使う](/daily/vscode/) を見てください。

| コマンド | すること |
|---|---|
| `npx tazuna init` | 初回のセットアップ (何度打っても同じ結果)。プロジェクトの形の判定・`docs/`・`.gitignore`・設定ファイル |
| `npx tazuna watch` | 起動したままにすると、届いた changes.md を確認なしで当て続ける。画面で `p` (パック)・`c` (もう一度コピー)・`h` (一覧) + Enter |
| `npx tazuna pack` | パックと本文用テキストを作る。貼るものがクリップボードに入る |
| `npx tazuna` | ダウンロードフォルダ (またはリポジトリ直下) の changes.md を当てる |
| `npx tazuna undo` | 直前の適用を巻き戻す (続けて打つと 1 つずつ前へ) |
| `npx tazuna protocol` | changes.md の書き方の規約を表示する (パックには自動で入る。別の道具で使うとき用) |

## よく使うオプション

| コマンド | すること |
|---|---|
| `npx tazuna pack <パス>` | ソリューションやプロジェクトファイルを指定する (複数あって決められないとき) |
| `npx tazuna pack --task "依頼文"` | やりたいことをパックに書き込む (ふつうはチャットに書けばよい) |
| `npx tazuna pack --no-clip` | クリップボードに入れない |
| `npx tazuna <パス>` | changes.md の場所を指定して当てる |
| `npx tazuna --clip` | クリップボードの changes.md を当てる |
| `npx tazuna --dry-run` | 当てずに、当てたらどうなるかだけを見る |
| `npx tazuna --force` | 適用済みの changes.md を、もう一度当てる |
| `npx tazuna watch --bell` | 結果を音でも知らせる |

ほかのオプションは `npx tazuna --help` と `npx tazuna pack --help` に出ます。0.45.0 までにあったコマンド
(`build`・`verify`・`commit`・`show`・`list` など) の代わりは、[前の版から続ける](/flow/adopt/#無くなったコマンド)の表にあります。
