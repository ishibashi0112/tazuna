# tazuna pack — パックの詳細

`tazuna pack` は、プロジェクトの全体像を Repomix 互換フォーマットの 1 ファイル(パック)にまとめ、AI チャットに貼る
本文用テキストと一緒に出します。日々の流れは [WORKFLOW.md](WORKFLOW.md) を見てください。このページは、パックに入るものと
設定の説明です。導入の審査向けの説明は [SECURITY-REVIEW.md](SECURITY-REVIEW.md) にあります。

```console
npx tazuna init    # 初回だけ
npx tazuna pack    # 毎回(watch の画面なら p Enter)
```

## パックに入るもの

| プロジェクトの形 | 入るもの |
|---|---|
| `.sln` / `.slnx` | 書かれたプロジェクト(`.vbproj` / `.csproj`)の**ビルド対象のソース**と、参照(ProjectReference)をたどった先のプロジェクト。Link や別フォルダのファイルも論理構成どおり |
| ソリューションの無い `.vbproj` / `.csproj` | 見つけたプロジェクトすべてと、その参照先 |
| 上のどちらかに、フロントエンドなどが同居 | 上に加えて、**プロジェクトファイルに書かれていないファイル**(フロントのソース・`appsettings.json`・README・SQL など)。git が管理しているものから、種類を見て足す(0.46.0) |
| `.sln` / `.vbproj` / `.csproj` の無いプロジェクト | git が管理しているファイルのうち、設定ファイルの `include` に一致するもの(下の「VB.NET / C# 以外のプロジェクト」) |

どの形でも、次のものを一緒に入れます。

- ビルド環境の要約 `<environment>`(言語と .NET の版・Option / Nullable・参照)
- デザイナーのファイルの要約 `<ui_summary>`(原文の代わり)
- 文書 `<docs>`(仕様書・作業メモ・決まり)と、`docs/db/schema.md` があればテーブル定義 `<db_schema>`
- 前の変更の残り `<follow_up>`(コードに追いついていない仕様書・残ったコメント。無ければ出ない)
- 作業手順 `<procedure>` と、changes.md の書き方の規約 `<instruction>`

除外したファイル・読めなかったファイルは、理由を付けて `<skipped_files>` に書きます(黙って捨てない)。文字コードは
Shift_JIS なども UTF-8 にそろえます。認証情報らしき値は `[MASKED]` に伏せます(下の「認証情報の伏せ字」)。

### プロジェクトファイルに書かれていないファイル(0.46.0)

サーバー側の C# とフロントの React が同じリポジトリにあるような構成でも、設定を書かずに 1 つのパックになります。

```text
対象: C:\work\OrderApp\server\OrderApp.slnx(設定ファイルの target)
参照をたどって足したプロジェクト: Core
プロジェクトファイル以外のファイル: 12 件 / 約 4K 文字(web/ 5 件・server/ 4 件・直下 3 件。入れたくないものは tazuna.config.json の exclude に書けます)
```

入れないものは次のとおりで、件数を端末に出します。

- バイナリ・ロックファイル(`package-lock.json` など)・256KB を超えるもの・`node_modules` / `dist` / `build` / `bin` / `obj` /
  `.env*`・NuGet の `packages` フォルダ・`.gitignore` / `.repomixignore` に一致するもの
- データ(`.csv` など)・鍵や認証情報のファイル(`.pem`・`credentials.json` など)・取り込んだコード(`vendor/` など)・
  圧縮済み(`*.min.js`)・生成コード・種類の分からないもの
- **どのプロジェクトにも入っていない `.vb` / `.cs`**(ビルドされない古いコードや控えのコピー。入れると AI が取り違えるため)
- 別のソリューションのフォルダ(1 つのリポジトリに別のアプリが並んでいるとき)

`tazuna.config.json` の `exclude`(例: `["web/legacy/**"]`)で外せます。`include` を書くと、書いた種類だけになります。
プロジェクトファイルを引数で直接指定したとき(`npx tazuna pack Sub\Project.vbproj`)は、そのプロジェクトと参照先だけにします。
git のリポジトリでないフォルダでは、`extraRoots` に書いたディレクトリだけを足します。

### 対象の決め方

入力を省略すると、次の順で決めます。

1. 設定ファイルの `kind: "generic"` か `target`
2. 直下のソリューション(同じ名前の `.sln` と `.slnx` が並んでいれば `.slnx`)
3. 直下に無ければ、下のフォルダのソリューション
4. ソリューションがどこにも無ければ、見つけた `.vbproj` / `.csproj` すべて

ソリューションが複数あるときは候補を並べて止まるので、`npx tazuna pack <パス>` で選ぶか、設定ファイルの `target` に書いてください。

## UI サマリー

Designer.vb の原文は座標・サイズの羅列でトークンを浪費しますが、丸ごと捨てると
AI は `Me.btnSave` が何なのか分からなくなります。`tazuna pack` は既定で、除外した
`*.Designer.vb` からコントロール構成だけを抽出して `<ui_summary>` として
フォーム本体のコードの直後に埋め込みます。

```xml
<ui_summary path="App\Forms\OrderForm.Designer.vb" form="OrderForm">
Designer 自動生成コードからの要約(コントロール名: 型 — Text。座標・サイズ等のレイアウトは省略):
フォームタイトル: "受注入力"
- pnlHeader: Panel
  - lblCustomer: Label — Text "得意先"
  - txtCustomerName: TextBox
- btnSave: Button — Text "保存"
- mnuMain: MenuStrip
  - mnuFile: ToolStripMenuItem — Text "ファイル(&F)"
    - mnuFileExit: ToolStripMenuItem — Text "終了(&X)"
- grdItems: FarPoint.Win.Spread.FpSpread
</ui_summary>
```

0.46.0 から、Visual Studio が書く形(コントロールの宣言がファイルの最後にある形)でもラベルなどの文字と入れ子が入り、一覧
(DataGridView)の列は見出しの文字も載せます(`- colQty: DataGridViewTextBoxColumn — HeaderText "数量"`)。

原文が必要な場合は `--include-designer`(サマリーの代わりに原文を出力)、
サマリー自体が不要なら `--no-ui-summary` を指定します。
特定のフォームだけ原文が必要な場合は `--include-designer-file <名前|パターン>`
(複数指定可)で選べます。指定しなかった Designer は従来どおり除外・要約
されるため、関係ないフォームで出力が膨らむのを避けられます。

```console
npx tazuna pack MyApp.sln --include-designer-file FormMain.Designer.vb --include-designer-file "FormOrder*"
```

## ビルド環境(`<environment>`)

パックには `.vbproj` 本体が入らないため、AI からは Visual Basic の言語の版や
.NET Framework の版が見えません。Visual Studio 2013 世代(Visual Basic 12.0)のプロジェクトで
文字列補間 `$"..."`・`NameOf`・`?.` を書かれるとビルドエラーになります。そこで `tazuna pack` は
`.vbproj` から読んだビルド環境を `<environment>` として `<file_summary>` の直後に入れ、
本文用テキスト(`.prompt.md`)にも同じものを入れます(v0.16.0〜)。

```xml
<environment>
.vbproj から読み取ったビルド環境(静的に読んだ値。Condition は評価せず、構成で値が分かれるときは併記):
- SalesApp(SalesApp/SalesApp.vbproj)
  - 形式: 旧スタイル(ToolsVersion 12.0)
  - Visual Basic: 12.0 まで(LangVersion の指定なし。ToolsVersion 12.0 は Visual Studio 2013 の形式のため、Visual Studio 2013 の既定の Visual Basic 12.0 とみなす)。14.0 以降の文字列補間 $"..."・NameOf・Null 条件演算子 ?.・複数行の文字列リテラル・ReadOnly 自動実装プロパティ、15.0 以降のタプル・2 進数リテラル &B は使えない
  - .NET Framework: v4.5
  - Option: Strict Off / Explicit On / Infer On / Compare Binary(ファイル先頭の Option 文があればそちらが優先)
  - ルート名前空間: SalesApp(ファイルに Namespace を書かなくても、この名前空間に入る)
  - プロジェクト全体の Imports: Microsoft.VisualBasic, System, System.Collections.Generic, System.Data
  - 参照: System, System.Data, FarPoint.Win.Spread 8.0.4000.2010, Common(プロジェクト参照)
</environment>
```

- 載せるのは ToolsVersion・TargetFrameworkVersion(SDK スタイルは TargetFramework)・LangVersion・
  Option(Strict / Explicit / Infer / Compare)・RootNamespace・プロジェクト全体の Imports・参照の名前と版です。
  参照の HintPath(DLL の置き場所)や公開キーは載せません
- LangVersion の指定が無い旧スタイルのプロジェクトは、ToolsVersion の Visual Studio の既定の版と**みなした**
  ことを明記して上限を書きます。新しい Visual Studio でビルドしていても古い構文は通るため、低い方に
  倒して困ることはありません
- Condition は評価しません。構成(Debug / Release など)で値が分かれるときは併記し、言語の版は低い方に合わせます
- `Directory.Build.props` と `Directory.Packages.props`(.NET のターゲットや Nullable、NuGet の版をまとめて書くファイル)の値も
  足します(0.46.0。プロジェクトに書かれた値が優先)
- `kind: "generic"` の構成では出ません(`.vbproj` を読まないため)

## 初回セットアップ(`tazuna init`)

リポジトリの直下(`.git` のある場所)で一度だけ実行します。対話はなく、既存のファイルは変えないので、何度実行しても同じです。

1. **構成の判定**: 設定ファイルがあればそのまま使います。直下に `.sln` / `.slnx` / `.vbproj` / `.csproj` があれば `target` は
   書きません。下のフォルダにソリューションが 1 つだけあれば `target` に書きます。どれも無ければ `kind: "generic"` の設定を作り、
   ファイルの拡張子を見て `include` / `exclude` を書きます
2. **docs/**: `docs/spec/`・`docs/README.md` と、設定ファイルの `docs`(`{ "spec": "docs/spec", "memo": "docs/MEMO.md" }`)
3. **.gitignore**: 生成物 `repomix-output.xml` / `repomix-output.prompt.md` と `.tazuna/` を末尾に足す(除外済みなら足さない)
4. **`.tazuna/config.json`**: PC ごとの設定(Downloads の場所・新規ファイルの文字コード・履歴の上限など)の雛形
   (旧版の `.petari/` だけがあれば、`.petari/` をそのまま使います)
5. **規約文**: 内蔵なので書き出しません。以前の `protocol.md` があれば、手を加えていないか(削除してよいか)を表示します

`.git` のあるフォルダより下で実行しても、リポジトリ直下(上に設定ファイルがあればその場所)をセットアップします。
`--init-docs` / `--init-config` は `tazuna pack` のオプションとして単独でも使えます。

## 使い方

```console
npx tazuna pack                  # 対象を自動で見つける
npx tazuna pack C:\path\to\App   # 指定フォルダ内を自動検出
npx tazuna pack MyApp.sln -o for-ai.xml
npx tazuna pack Sub\Project.vbproj --stdout
npx tazuna pack --task "受注フォームに保存ボタンを追加する"   # 依頼も一緒に入れる(ファイルでもよい)
```

依頼はチャットに書けばよいので、ふだんはオプションは要りません。全部の一覧は `npx tazuna pack --help` です。

| オプション | 内容 |
|---|---|
| `-o, --output <file>` / `--stdout` | 出力先(既定: ルートの `repomix-output.xml`)/ 標準出力へ |
| `--root <dir>` | ルートを明示する |
| `--task <file\|text>` | 依頼内容を `<task>` として入れる |
| `--include-designer` / `--include-designer-file <名前\|パターン>` / `--no-ui-summary` | デザイナーの原文を全部 / 一部だけ入れる / 要約を作らない |
| `--no-mask` / `--no-strict-mask` | 伏せ字を無効にする / 高エントロピー文字列だけ伏せない |
| `--no-gitignore` | `.gitignore` / `.repomixignore` による除外をしない |
| `--include-generated` | 生成コード(`generatedDirs`)の原文も入れる |
| `--instruction-file <path>` / `--no-instruction` | 規約文を差し替える / 付けない |
| `--procedure-file <path>` / `--no-procedure` / `--print-procedure` | 手順文を差し替える / 付けない / 内蔵の手順文を表示する |
| `--prompt-output <file>` / `--no-prompt` / `--print-prompt` | 本文用テキストの出力先 / 書かない / 標準出力へ |
| `--no-clip` | クリップボードに入れない |
| `--legacy-paths` | `<file path>` を旧形式(プロジェクト名\論理パス)にする(廃止予定) |

0.45.0 までの `--mode`・`--design`・`--plan`・`--spec`・`--sync`・`--quick`・`--adopt` は 0.46.0 で無くしました。付けても止まらず、
1 行知らせてふつうのパックを作ります。

## ファイルパスの規則(物理パス化)

`<file path="...">` は**ルート**からの相対物理パスで、`/` 区切りです。AI が
changes.md に書くパスをこの `path` と一致させることで、`npx tazuna` が
パス変換なしにそのまま適用できます。

ルートは次の順で決まります。パックと変更の適用で同じ決め方です(0.15.0〜。設定ファイル・
protocol.md・procedure.md・docs/・出力先の既定もルート基準):

1. `--root <dir>` の明示指定(入力はその配下にあること)
2. 入力のディレクトリから上に向かって最初に見つかる設定ファイル(`tazuna.config.json` /
   `slnmix.config.json`)の場所(`.git` のあるディレクトリより上には行かない)
3. 上に向かって最初に見つかる `.git` の場所(リポジトリの直下)
4. どれもなければ入力(`.sln` / `.vbproj`)のあるディレクトリ

web と dotnet を分けた構成(例: webview2-bridge の雛形は `dotnet/MyApp.sln`)でも、
アプリのルートの物理パス(`dotnet/MyApp.Impl/X.vb`)になり、変更を当てるときのルートと一致します。

```xml
<file path="App/Forms/OrderForm.vb">                                   ← 物理パス = 論理パス
<file path="Shared/Util.vb" project="App" logical="Common\Util.vb">    ← Link(論理パスと異なる)
<file path="Basic/Module1.vb" project="Basic" physical="D:/Src/Basic/Module1.vb" outside_root="true">
                                                                       ← ルート外(適用ツールの範囲外)
```

- `<directory_structure>` は従来どおり Visual Studio の論理ツリー(人が読む用)。
  物理パスが異なるファイルは行末に `→ 物理パス` を併記
- ルートの外にあるファイル(別ドライブの Link など)は論理パスを `path` にし、
  `physical` 属性に物理パスを付けて `<file_summary>` に「適用ツールの範囲外」と
  明記
- `<file_summary>` に規則を明記し、新規ファイルも同じ規則で「置きたい
  プロジェクトの物理フォルダ配下」に書くよう AI に指示

## 設定ファイル(`tazuna.config.json`)

無くても動きます。`tazuna init` が `target` と `docs`(VB.NET / C# 以外なら `kind` と `include` / `exclude` も)を書きます。
旧名の `slnmix.config.json` のままでも読みます(両方あるとエラー)。

```jsonc
{
  "target": "dotnet/App.sln",            // 引数なしで使う対象(ルート相対)
  "exclude": ["web/legacy/**"],          // 入れたくないもの
  "docs": { "spec": "docs/spec", "memo": "docs/MEMO.md" }
}
```

| 項目 | 内容 |
|---|---|
| `target` | 引数を省略したときの対象。設定ファイルのある場所がルートになる |
| `kind` | `"generic"` なら `.sln` などを探さず、git が管理しているファイルでまとめる |
| `include` / `exclude` | ルート相対のグロブ(`**` / `*` / `?` / `{a,b}`。大文字小文字は区別しない)。プロジェクトファイルに載っているソースには効かない |
| `extraRoots` | 書いたディレクトリだけを走査する(下記)。git の一覧の代わりになる |
| `docs` | 文書の置き場所(下の「文書」) |
| `contractSchema` / `generatedDirs` | webview2-bridge の契約(下記) |

### extraRoots(宣言したディレクトリだけ)

0.46.0 からは、フロントなどは自動で入るので、ふだんは要りません。対象を細かく決めたいときと、git のリポジトリでないフォルダで
使います。書くと、git の一覧からは足しません。

```jsonc
{
  "target": "dotnet/App.sln",
  "extraRoots": [
    { "path": "apps/web", "kind": "web" },
    { "path": "tests", "kind": "test", "include": ["**/*.py"], "exclude": [".venv/**"] }
  ]
}
```

- `include` の既定は、`web` が `**/*.{ts,tsx,js,jsx,css,json,html}`、`contract` が `**/*.ts`、`test` が `**/*.{ts,tsx,json,md}`、
  `src` が `**/*.{ts,tsx,js,jsx,mjs,cjs,css,scss,json,html,md}`、それ以外が `**/*`
- 出力では `<directory_structure>` に `[web] apps/web/` のようにまとめ、`<file>` に `root="web"` を付けます

### webview2-bridge の契約

[webview2-bridge](https://github.com/ishibashi0112/webview2-bridge) を使うプロジェクトでは、`webview2-bridge.gen.json` があれば
`contractSchema` と `generatedDirs` を自動で見つけ、生成コードの代わりに契約の要約 `<contract_summary>`(メソッド・イベント・型の
一覧)を入れます。原文が要るときは `--include-generated` です。

## VB.NET / C# 以外のプロジェクト(`kind: "generic"`)

`.sln` / `.vbproj` / `.csproj` の無いプロジェクト(TypeScript・Python・Go など)でも、
同じパックと本文用テキスト(`.prompt.md`)が作れます。本家 repomix との違いは
**手順文・規約文をチャット本文に貼る形で出す**ことです。M365 Copilot Chat は
添付ファイル内の指示を無視するため、repomix の `instructionFilePath` で末尾に
埋めた規約文は届きません(下記「M365 Copilot Chat への渡し方」)。

```console
npx tazuna init          # 一回だけ。.sln / .vbproj が無ければ generic の設定を作る
npx tazuna pack          # repomix-output.xml と repomix-output.prompt.md ができる
```

git のリポジトリでは、対象は **git が管理しているファイル**(`git ls-files --cached --others --exclude-standard`。
コミット済みのものと、`.gitignore` に一致しない未コミットのもの)です(0.15.0〜)。一覧は
リポジトリが宣言したものなので、推測で対象を決めない方針に合います。次は除き、理由を `<skipped_files>` に残します。

- 既定の除外(`node_modules/`・`dist/`・`build/`・`.vite/`・`*.map`・`.env*`)と、`.gitignore` /
  `.repomixignore` に一致するもの(追跡中でも)
- バイナリ(拡張子と、中身に NUL を含むもの)・ロックファイル(`package-lock.json`・`pnpm-lock.yaml`・
  `poetry.lock`・`go.sum` など)・256KB を超えるもの
- `<docs>` / `<db_schema>` に入れる文書(重ねて入れない)

前回のパック(`repomix-output.xml` / `.prompt.md`、`-o` で変えた出力先)は `.gitignore` に書いていなくても入れません。

### init が拡張子を見て書く `include` / `exclude`(0.18.0〜)

`init`(と単独の `--init-config`)は、git が管理しているファイルの拡張子とファイル名を見て、
パックに入れる種類を `include` に、その中から外すものを `exclude` に書きます。決めたものは表示し、
設定ファイルに残るので、あとから書き換えられます。`include` に一致しないものはパックに入りません
(新しい種類のファイルを足したときも、足すまでは入りません。`npx tazuna pack` が
「設定で入れていないファイル: include に一致しない 2 件(.csv 1 件 / .pem 1 件)」のように件数と拡張子を出します)。

```console
$ npx tazuna init
1. 構成: generic(.sln / .vbproj / .csproj が無いため、git が管理しているファイルの拡張子を見て tazuna.config.json を作りました)
   言語: Python 8 件 / HTML 1 件 / JavaScript 1 件 / シェル 1 件
   include: **/*.py, **/*.js, **/*.html, **/*.sh, **/*.json, **/*.md, **/*.toml, **/*.txt, **/.gitignore, tazuna.config.json
   exclude: **/*.min.js(圧縮済み 1 件)
   入れないもの: .csv 1 件(データ。例: data/users.csv) / .ipynb 1 件(ノートブック(出力を含み大きい)。例: notebooks/analysis.ipynb)
   ファイルの中身: 16 件・約 1K 文字(手順文などを足しても、貼り付けの上限の目安 約 120K 文字に収まる見込み)
```

| 種類 | 扱い |
|---|---|
| 言語の分かるソース(Python・TypeScript / JavaScript・Java・Kotlin・C#・VB・Go・Rust・C / C++・Ruby・PHP・Swift・SQL・シェル・PowerShell・COBOL・Delphi・VB6 / VBA・HTML / CSS・テンプレートなど) | `include` に拡張子ごとに書く(`**/*.py` など)。拡張子の無いスクリプトは先頭の `#!` で見分けてパスで書く |
| 設定・ビルド・文書(`.json` `.yml` `.toml` `.xml` `.properties` `.gradle` `.md` `.txt` など、`Makefile` `Dockerfile` `go.mod` `.gitignore` などの名前) | `include` に書く。`**/*.md`・`**/.gitignore`・設定ファイル自身は、ファイルが無くても書く(init が続けて作るため) |
| 他から取り込んだコード(`vendor/`・`third_party/`・`bower_components/`・`Pods/` など) | `exclude` に書く(`vendor/**`。同じ名前が複数の場所にあれば `**/vendor/**`) |
| 圧縮済み(`*.min.js` / `*.min.css`) | `exclude` に書く |
| 生成コード(先頭 15 行に `@generated`・`<auto-generated`、または「generated」と「DO NOT EDIT」などの両方があるソース) | `exclude` に書く(`*.pb.go` などよくある名前はパターンで、それ以外はパス)。Django のマイグレーションのように手で直すことのあるものは外さない |
| 鍵・証明書・認証情報のファイル(`.pem` `.key` `.pfx` `.jks` `.snk` `.tfvars` `.tfstate`、`.npmrc` `.pypirc` `.netrc` `id_rsa`、`credentials.json` `secrets.yml` など) | 入れない(中身は自動で伏せますが、ファイルごと出さない)。`include` の拡張子に一致するもの(`credentials.json` など)はパスで `exclude` に書く |
| データ(`.csv` `.tsv` `.jsonl` `.log` `.ipynb` `.sqlite` など) | 入れない(個人情報を含み得る・大きい) |
| 種類の分からないもの(`.snap` `.golden` など) | 入れない(表示するので、要るものは `include` に足す) |

あわせて、ファイルの中身の大きさの目安を表示し、手順文などを足すと貼り付けの上限(約 120K 文字)を超えそうなら、
大きいものを 3 件まで示します(超えたときはパックを添付で渡します。下記「M365 Copilot Chat への渡し方」)。
ファイルがまだ無い新しいリポジトリでは `include` を書かず、`{ "kind": "generic" }` だけになります(すべてが対象)。

```jsonc
{
  "kind": "generic",
  "include": ["**/*.go", "**/*.md", "**/*.yml", "**/.gitignore", "**/go.mod", "**/Makefile", "tazuna.config.json"],
  "exclude": ["vendor/**", "**/*.pb.go"]
}
```

- `include` / `exclude` はルート相対のグロブ(`**` / `*` / `?` / `{a,b}`。大文字小文字は区別しない)。
  `exclude` は既定の除外に足すもの。空の `include` は指定なし(すべて)とみなします
- 外したものは 1 件ずつは `<skipped_files>` に載せず、件数と拡張子の内訳を `<notes>` に書きます
  (AI が「中身が必要なら共有を依頼する」ため)。バイナリ・ロックファイル・`.gitignore` に一致するものは
  従来どおり 1 件ずつ理由を載せます
- ルートは設定ファイルの場所に固定で、`--root` / `--legacy-paths` / デザイナー関連のオプションは使えません
- 手順文は VB / C# に固有の項目(`<ui_summary>`・`.vbproj`・Shift_JIS など)を外した文面になります(先頭行に `layout: generic`)
- git のリポジトリでない場所では `extraRoots` が必要です。`init` は `src` / `tests` などの実在するディレクトリ(無ければ、言語の
  分かるソースを含む直下のディレクトリ)を、中の拡張子から決めた `include` と一緒に書きます

## C# のプロジェクト(`.csproj`)

`.sln` / `.slnx` に C# のプロジェクト(`.csproj`)があれば、VB と同じく論理構成に入れます。VB と C# が混ざっていても
扱えるので、VB.NET から C# へ少しずつ置き換えている途中でもそのまま使えます。F# など他の言語のプロジェクトはスキップします。

- 旧スタイル(`ToolsVersion` 付き・`<Compile Include>` を列挙)も SDK スタイル(既定の Compile グロブ
  `**/*.cs` を展開。下記「SDK スタイル .vbproj」と同じ規則)も読みます
- `*.Designer.cs`(フォーム・Resources・Settings)は Designer 関連として除き、フォームの `Designer.cs` は
  **UI サマリー**にします。C# の WinForms はイベントの結び付け(`this.btnSave.Click += ...`)が Designer.cs にあり、
  VB の `Handles` 句のように本体のコードから見えないため、C# の UI サマリーには結び付け済みのイベントとハンドラーも
  載せます(`- btnSave: Button — Text "保存" — イベント Click → btnSave_Click`、`フォームのイベント: Load → OrderForm_Load`)。
  Visual Studio 2013 世代の `this.` 付きの書き方と、.NET 6 以降の `this.` の無い書き方の両方を読みます
- `<environment>` には C# の版を書きます。`LangVersion` があればその版、無ければ旧スタイルは `ToolsVersion` の
  Visual Studio の既定(12.0 → C# 5、14.0 → C# 6 など)、SDK スタイルはターゲット フレームワークの既定
  (`net8.0` → C# 12、`net48` → 7.3 など)と「みなす」と明記して、使えない構文を挙げます。`Nullable`・
  `ImplicitUsings`・`<Using>`(プロジェクト全体の using)も載せます
- 認証情報の自動マスクは C# の字句を読みます(文字列・コメントの中だけを伏せる)
- 手順文(`<procedure>`)は C# の語句になります(Designer.cs・`.csproj`・`Nullable`・イベントを新しく結び付けるときは
  コンストラクターの `InitializeComponent()` の後に `+=` で書き、結び付け済みのものを重ねない)。先頭行に
  `language: C#`(VB と C# の混在なら `language: VB / C#`)が付きます
- 変更を当てるときは、`create` した `.cs` を最寄りの旧スタイル `.csproj` に登録します(SDK スタイルは登録が要りません)
- SDK スタイルのプロジェクトファイル・`Directory.Build.props`・`appsettings.json` もパックに入ります(NuGet の参照の追加などを
  AI が直せるように)
- 混在の `.sln` で C# のプロジェクトをパックに入れたくないときは、`.repomixignore` にそのフォルダを書いてください

確認はサンプルのプロジェクトだけで、実際の C# のプロジェクトでの運用実績はまだありません。

## SDK スタイル .vbproj

`<Project Sdk="Microsoft.NET.Sdk">`(または `<Import Project="Sdk.props" Sdk="..." />`)
形式のプロジェクトは `Compile` を書かず、プロジェクトフォルダ配下の `**/*.vb` が
暗黙に含まれます。`tazuna pack` はこの既定グロブだけを展開します。

- 除外: `bin/**`、`obj/**`、`**/*.user`、ドットで始まるフォルダ、
  `<Compile Remove="...">`、`<DefaultItemExcludes>` の追加パターン
  (ワイルドカードは `**` / `*` / `?` のみ解釈)
- `<EnableDefaultCompileItems>false</EnableDefaultCompileItems>` なら展開しない
- 明示した `<Compile Include>` は従来どおり。`<Compile Update>` は一致する
  項目への `DependentUpon` / `SubType` 等のメタデータ付与として解釈
- `*.Designer.vb` の判定はファイル名規則で同様に行う(UI サマリーも同じ)
- 展開したことは `<file_summary>` に「MSBuild の完全評価ではない」と明記

旧スタイルと SDK スタイルが同じ `.sln` に混在していても、それぞれの形式で
扱います(WinForms + WebView2 のようなハイブリッド構成向け)。

## できないこと(仕様)

MSBuild の完全評価は行いません(静的 XML 解析のみ)。

- 旧スタイルの `$(Property)` / `@(Item)` / ワイルドカードを含む `Include` は
  展開せず、未解決として `<skipped_files>` に記載
- `Condition` は評価せず、条件付き項目としてそのまま含める
  (SDK スタイルの `EnableDefaultCompileItems` 等が `Condition` 付きなら、
  評価せず値を採用してその旨を診断に残す)
- `Import` された `.targets` / `.props` は展開しない(`Directory.Build.props` と `Directory.Packages.props` は、版などの値だけを
  ビルド環境に足す)
- SDK スタイルで `BaseOutputPath` / `BaseIntermediateOutputPath` を変更していても
  `bin` / `obj` の既定値で除外する。`Compile` 以外の既定グロブ
  (`EmbeddedResource` の `**/*.resx` 等)は展開しない(`.resx` は元々出力対象外)

推測で補完せず、解決できないものは解決できないと明記する方針です。

## 認証情報の伏せ字

パスワード・API キー・接続文字列の `Password=` などの値を、既定で `[MASKED]` に置き換えます。変数名・キー名(日本語も)と
書き方から見つけるもので、ランダムな英数字列(高エントロピー値)も伏せます。TypeScript / JavaScript・Java・C#・Go・Python は
文字列とコメントの中だけを伏せ、`process.env.API_KEY` のようなコードは伏せません。伏せる形の一覧と、まだ伏せない形は
[SECURITY-REVIEW.md](SECURITY-REVIEW.md) の §4.2 にあります。

機械的な判定なので、漏れはあります。秘密はソースに書かず `.env` などに置いてください(`.env*` はパックに入りません)。
伏せた場所の一覧は、パックの末尾の `<masked_credentials>` にあります。

変更を当てるときは、AI が `[MASKED]` を含む行をそのまま残していれば元の値に戻して書き込み、書き換えた・写して足した行があれば
書かずに止めます。

## M365 Copilot Chat への渡し方(添付 + 本文貼付)

実測(2026-09-12、設計書 §15.1)で分かった Copilot Chat の性質に合わせた推奨手順です。

| 経路 | 上限 | 指示の扱い | 本文の読まれ方 |
|---|---|---|---|
| 本文に貼る | 約 120K 文字(超えると送信ボタンが非活性) | ユーザー発話として**効く** | 全文がそのままコンテキストに入る |
| ファイル添付 | 事実上なし(800K でも可) | ファイル内の指示は「埋め込み指示」として**意図的に無視される** | 検索・部分読みで参照され、読み取り結果から**空行・行末空白が落ちる** |

パックが 120K 文字を超える(実務のソリューションではほぼ超えます)場合は、
**パックを添付し、手順文・規約文・依頼内容は本文に貼ってください。**
`tazuna pack` はそのための本文用テキストを、パックの隣に `<出力名>.prompt.md`
として既定で書き出します(`--no-prompt` で抑止、`--prompt-output <file>` で
出力先を変更、`--print-prompt` で標準出力へ)。

`.prompt.md` の中身は、パック末尾に埋め込む `<task>` / `<procedure>` /
`<instruction>` と一字一句同じです(正本は 1 つ)。先頭に「添付とこの本文の関係」を
述べる短い段落が付きます。

### クリップボードへの自動コピー

`npx tazuna pack` は実行の最後に、Copilot Chat に貼るものをクリップボードへ入れます。
`.prompt.md` を開いてコピーする手間がなくなります。

| パックの大きさ | クリップボードに入るもの | Copilot Chat でやること |
|---|---|---|
| 約 120K 文字以内 | パック全体(埋め込みの手順文・規約文を含む) | 本文に貼って送信。**添付は不要** |
| 約 120K 文字を超える | 本文用テキスト(`.prompt.md` と同じ) | `repomix-output.xml` を添付し、本文に貼って送信 |

どちらになったかは実行末尾の 1 行に出ます。小さいパックを本文に貼ると全文が
コンテキストに入り、埋め込みの指示も効くので、添付より確実です。
Windows は PowerShell の `Set-Clipboard`、macOS は `pbcopy`、Linux は `xclip`
(入っていれば)を使います。コピーできなかったときは警告を出し、従来の案内
(`.prompt.md` を開いて貼る)に戻ります。`--no-clip` で無効化、`--stdout` のときは
コピーしません。

添付経路では空行・行末空白が読み取りで失われるため、AI が出す SEARCH ブロックから
空行が抜けることがあります。変更の適用(`npx tazuna`)は空行の差を無視して照合するので、
そのまま適用できます。

## 規約文(`<instruction>`)

AI に changes.md の書き方を守らせるための規約文を、出力末尾に `<instruction>` ブロックとして付けます。
規約文は tazuna に内蔵されていて(`npx tazuna protocol` で表示)、tazuna を更新すれば最新の版になります
(以前のように `init` を打ち直す必要はありません)。規約文を付けたときは、出力の先頭にも末尾の規約へ
誘導する短いリマインダを置きます。**ただし Copilot Chat にファイル添付で渡す場合、添付内の規約文は
無視されます。** 規約文は本文用テキスト(`<出力名>.prompt.md`、上記)にも含まれるので、添付で渡すときは
そちらを本文に貼ってください。

- ルートに `protocol.md` を置くと、その内容を一字一句そのまま使います(内蔵の規約文の上書き)。
  `npx tazuna protocol > protocol.md` で書き出して編集してください。内蔵より古い版を元にした上書きは警告します
- 以前の `slnmix init` / `petari init` が書いた `protocol.md` に手を加えていなければ(過去の版と一字一句同じなら)、
  使わずに内蔵の最新版を使い、削除してかまわないと 1 行表示します
- 別の場所・別名のファイルを使う場合は `--instruction-file <path>`、規約文を付けない場合は `--no-instruction`

## 作業手順(`<procedure>`)

M365 Copilot のように思考量を外から制御できないチャットでは、**回答の中で考えさせる**方が確実です。`tazuna pack` は
「目的 → 調査 → 方針 → 変更 → 自己検証」の手順をパックと本文用テキストに入れます。規約文が changes.md の**書き方**なのに対し、
こちらは変更を考える**手順**です。主な内容は次のとおりです(全文は `npx tazuna pack --print-procedure`)。

- 依頼で決まっている変更は、質問せずに出す。画面の振る舞いや業務ルールが決まらないとき・既存のデータを消すとき・呼ぶ既存の
  メソッドなどがパックに見つからないときだけ、推奨の答えを添えて 1 回にまとめて聞く
- 決まったことは変更の概要に `決定: `、置いた前提は `前提: ` の行で書く
- コードのコメントは「なぜ」だけ。変えるメソッドの中の修正履歴・コメントアウトした古いコード・言い直しだけのコメントは、同じ変更で消す
- 仕様書はコードと同じ changes.md で直す。1 回で終わらない作業では作業メモを作り、終わったら消す
- `<environment>` の言語と .NET の版で使えない構文を書かない

### 自動テストがあるプロジェクト

パックに `e2e/` 配下または `*.spec.ts` / `*.test.ts` のファイルがあるか、`extraRoots` に `kind: "test"` があると、手順文に
「自動テスト」の節が入ります。AI は変えた振る舞いに対応するテストを同じ changes.md に含めます(webview2-bridge の雛形の仕組みは
[HANDOFF-testing-2026-09.md](HANDOFF-testing-2026-09.md))。テストが無いプロジェクトでは、AI にテストは求めません。

### テーブル定義(`docs/db/schema.md`)

ルートに `docs/db/schema.md` があると、`<db_schema>` としてパックに入れます。AI はテーブル名・列名・型をここから引きます。
ファイルは手で書いても、別のパッケージの [@tazuna/db](https://github.com/ishibashi0112/ashiato)(`npx tazuna-db schema`)で
書き出しても構いません。**tazuna は DB に接続しません。** このファイルは `.gitignore` に書いてあっても入るので、個人情報などの値を
書かないでください。

0.45.0 まであった、確認用の SQL と動作検証の手順(`checks/*.sql`・`*.verify.md`)を AI に出させる指示は無くしました。要るときは
チャットで頼めば書きます。

### 手順文のカスタマイズ(`procedure.md`)

プロジェクトの決まり(コーディング規約・禁止事項など)は、`docs/RULES.md` に書くのがおすすめです。手順文そのものを
変えたいときは、内蔵の文面を書き出して編集します。ルートに `procedure.md` があれば、内蔵の代わりに使います。

```console
npx tazuna pack --print-procedure > procedure.md
```

末尾の `{{DOCS_SECTIONS}}` と `{{TEST_SECTIONS}}` は残しておいてください(文書と自動テストの節に置き換わります)。
`procedure.md` を置くと、tazuna を更新しても新しい手順は AI に届かないので、更新のときに見直してください。

## 文書(`docs/`)

| 文書 | 場所 | 役割 | いつ書かれるか |
|---|---|---|---|
| 仕様書 | `docs/spec/<名前>.md` | 今のコードが何をしているかを、コードを読まない人に説明する(正はコード) | 振る舞いを変えるたびに、コードと同じ changes.md で |
| 作業メモ | `docs/MEMO.md` | 1 回で終わらない作業の、決めたこと・残り・次にやること | 作業が大きいときだけ。終わったら AI が消す |
| 決まり | `docs/RULES.md` | プロジェクト全体に効く決まり(技術の前提・命名・コメント・触ってはいけない所) | 決まりが増えた・変わったとき |
| ひな型の上書き(任意) | `docs/templates/<spec\|memo\|rules>.md` | 内蔵のひな型の代わり | 必要なときだけ手で置く |

どれも AI が changes.md で書き、`npx tazuna` が保存します。パックには全部の文書が `<docs>` として入り、本文用テキストには
作業メモと決まり、ひな型が入ります。設定ファイルに `docs` が無いプロジェクトでは、文書は扱いません
(`npx tazuna pack --init-docs` で始められます)。

### 仕様書とコードのずれ(`<follow_up>`)

仕様書を当てたときに、「対象ファイル」の章のコードの指紋(コメント・空行・字下げを除いた SHA-256 の先頭 16 桁)を、仕様書の
フォルダの `.tazuna-spec.json` に残します。パックのときに今のコードと比べ、仕様書の後に変わったファイル、どの仕様書にも
書いていない変更、残ったコメントがあれば、`<follow_up>` として書き添えます。AI は次の変更と一緒に片付けます。

```text
コードに追いついていない仕様書 1 件・残っているコメント 2 行 (次の変更と一緒に片付けるよう AI に伝えます)
```

記録の無い仕様書は、仕様書を最後にコミットしたときのコードと比べます。changes.md を当てたときには、その changes.md が書いた
仕様書の章の抜け・コードに無いメッセージや列の名前なども調べて知らせます(止めません)。分かること・分からないことは
[WORKFLOW.md](WORKFLOW.md) の 5 章にあります。

### 前の版の文書

0.45.0 までの設計書(`docs/design/`)と引継ぎ書(`docs/HANDOFF.md`)は、書きかけのものだけを途中の作業のメモとしてパックに入れます。
済んだ設計書(1 行目の状態行が `status=done` のもの、0.42.0 までの `.tazuna/flow.json` に完了と記録されたもの)は入れません。
設定ファイルに `docs.design` / `docs.handoff` があれば、その場所を読みます。

## 関連プロジェクト

- [@tazuna/db](https://github.com/ishibashi0112/ashiato)(コマンド `tazuna-db`、旧名 ashiato)— テスト用 DB のテーブル定義の書き出しなど
  (DB の資格情報とドライバーを扱うため、tazuna とは別のパッケージ)
- [Legacy VB.NET Workbench](https://github.com/ishibashi0112/legacy_vb_workbench)
  — VS Code 上で同じ論理ツリーを表示・ビルド・エクスポートする拡張。
  解析コアは元々共通でしたが、現在は tazuna の `src/pack/` が唯一の置き場で、拡張は
  2026-09 時点で凍結しています
