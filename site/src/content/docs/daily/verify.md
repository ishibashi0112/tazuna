---
title: 確かめて残す
description: tazuna verify で決めたビルド・テストを順に走らせ、人が見る行に印を付け、結果をレポートとコミットに残す。
---

`npx tazuna verify` (watch の画面では `v` Enter) は、あなたが決めたビルド・テスト (単体テスト・E2E など) を順に走らせ、
結果をレポートに残します。「AI が書いたコードを、どの検証で確かめたか」を、毎回同じ形で残すためのものです。
コードを全部読まずに、見る所を絞れます。

## 1. 走らせるものを PC ごとの設定に書く (初回だけ)

Windows では `%APPDATA%\tazuna\config.json` (エクスプローラーのアドレス欄に `%APPDATA%\tazuna` と打つと開けます。無ければ
作る) に書きます。リポジトリの `tazuna.config.json`・`.tazuna/config.json` には書けません (AI の changes.md で書き換えられる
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

| 項目 | 中身 |
|---|---|
| `builtin: "msbuild"` | `npx tazuna build` と同じビルド |
| `command` / `args` | コマンド名か絶対パスと、引数の配列。シェルを通さないので `&&` やパイプは使えない |
| `results` | テストの結果のファイル (JUnit XML・TRX・Playwright の JSON・CTRF)。件数と失敗したテストの名前、業務ルール・場面の ID ごとの結果をここから読む |
| `coverage` | カバレッジのファイル (lcov・Cobertura・Clover・JaCoCo・Go)。AI が足した・変えた行のうち、どのテストも通らなかった行を人の確認に出す |
| `key` | コミットの記録に出る短い名前 |
| `projects` | リポジトリごとに手順を変えるとき (`"projects": [{ "root": "C:\\work\\order", "steps": [...] }]`) |

設定が無くても、.sln / .vbproj / .csproj のあるプロジェクトではビルドだけを行います。

## 2. 走らせる

1. changes.md を当て、VS Code のソース管理で差分を見る
2. `npx tazuna verify` (watch なら `v` Enter)
3. AI の変更にビルド・テストの定義 (.vbproj・package.json・テストの設定・.ps1 など) や、PC の外へ出る・消す操作を足した行が
   あれば、走らせる前に差分を見せて聞きます。`y` で走らせます (同じ中身なら次からは聞きません)
4. 手順を順に走らせます。失敗したらそこで止め、失敗の文面 (認証情報は伏せる) がクリップボードに入るのでチャットに貼ります
5. すべて通ったら、人が見るべき行だけを出して承認を聞きます
6. 結果は `.tazuna/reports/<日時>.md` に残ります。上司やレビューの人にはこの .md を見せます

## 人が見る行の印

| 印 | 付く行 |
|---|---|
| テストを弱める変更 | テストのファイルを消した・期待値の行を消した / 書き換えた・skip / only / Ignore を足した・verify.md の期待を消した |
| DB への書き込み | 足した行の INSERT / UPDATE / DELETE / MERGE など・ExecuteNonQuery・SaveChanges など |
| PC の外へ出る・消す操作 (走らせる前に出す) | Process.Start・Shell・File.Delete などの削除・通信・レジストリ・接続文字列 |
| 重要箇所 | `tazuna.config.json` の `review` に書いたもの |
| テスト・確認の手順の無い変更 | 結果のファイルを読む手順があるのに、コードだけを変えてテストも verify.md も変えていない |
| テストで動かなかった変えた行 | `coverage` を書いた手順があり、足した・変えた行をどのテストも通らなかった |

印は行の文字だけで付けます (見落とすより付け過ぎる側)。金額や税の計算のように、チームで必ず見ると決めた所は
リポジトリの `tazuna.config.json` に書きます。

```json
{ "review": { "paths": ["src/Billing/**"], "words": ["金額", "単価", "税"] } }
```

印は「人が見る所を絞る」ためのもので、印の無い変更が安全だと保証するものではありません。気になる回は差分を見てください。

## 3. コミットに残す

`npx tazuna commit` は、コミットするファイルが検証したときと同じ中身なら、メッセージの末尾に次の行を書きます。

```text
Tazuna-Verified: build=ok test=12/12 e2e=5/5 files=3f9a0c1d2e4b report=2026-11-28_101530
Tazuna-Approved: defs=1 db=2 report=2026-11-28_101530 by=山田
```

検証の後にファイルを変えていれば `Tazuna-Verified: stale`、検証していなければ `Tazuna-Verified: none` です。
`coverage` を書いた手順があれば、変えた行のうちテストで動いた行 (`cov=34/35`) も足します。

検証していないコミットを止めたいときは、`.tazuna/config.json` に `"git": { "requireVerified": true }` を書きます。
検証したときと同じ中身で、すべて通り、印がすべて承認済みのときだけコミットします。

## 走らせないこと

- 自動では走らせません (適用の後も、コミットの前も)。走らせるのは `verify` を打ったときだけです
- 走らせるのは AI が書いたテストとコードです (手でテストを走らせるのと同じ)。走らせる前の確認は、何を走らせるかの定義の
  変更を見せるもので、テストのコードを閉じ込めるもの (サンドボックス) ではありません
- `npx tazuna verify --dry-run` で、走らせる手順と確かめる定義の変更だけを表示します
