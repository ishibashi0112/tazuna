# tazuna pack — パックの詳細

`tazuna pack` は、プロジェクトのソースを Repomix 互換フォーマットの 1 ファイル(パック)にまとめ、
AI チャットに貼る本文用テキストと一緒に出します。レガシー Visual Studio(`.sln` / `.vbproj` / `.csproj`)は
**ビルド対象の論理構成**で、それ以外の言語は git が管理しているファイルでまとめます。

0.15.0 より前は slnmix という別のパッケージでした(変更を当てる側の petari と 1 つにして tazuna に改名。
`npx slnmix` → `npx tazuna pack`、
`npx slnmix build` → `npx tazuna build`、`npx slnmix init` → `npx tazuna init`。オプションは同じ名前)。
日々の操作の流れは [WORKFLOW.md](WORKFLOW.md) を見てください。このページは機能ごとの説明です。

## 本家 repomix との違い

[repomix](https://github.com/yamadashy/repomix) はディレクトリを走査してファイルを集めます。
レガシー Visual Studio(VB.NET / VS2013 世代)のプロジェクトでは、それだと困ることがあります。

- `<Link>` でプロジェクト外・別ドライブに置かれたソースを**拾えない**
- ビルド対象外のファイル(過去の残骸・バックアップ)を**拾ってしまう**
- `Designer.vb` / `.resx` などの自動生成ファイルがノイズになる

`tazuna pack` は `.sln` → `.vbproj` を静的解析し、**ビルド対象の論理構成**(Link・
DependentUpon 解決済み)に基づいてエクスポートします。

主な特徴:

- 文字コードを自動判定(BOM / UTF-8 / Shift_JIS(CP932))して UTF-8 に統一
- 認証情報らしき値(`Password=` / APIキー等)を既定で `[MASKED]` に自動置換
  (`パスワード` / `ﾊﾟｽﾜｰﾄﾞ` 等の日本語変数名・キー名、メソッド引数
  `Login("...", "...")`、UI サマリー生成前の Designer ソースにも適用)。
  設定ファイルの appSettings(`<add key="DbPassword" value="..." />`)・My.Settings・
  JSON の `"password": "..."`・`DB_PASSWORD=...` の値も伏せる。0.19.0 から YAML などの引用符のない
  `password: ...`・Oracle の `sqlplus scott/...@orcl` / `CONNECT scott/...`・SQL の `IDENTIFIED BY ...`・
  PHP の `'password' => '...'` / `define('DB_PASSWORD', '...')` も伏せる。0.20.0 から setter・builder
  (`ds.setPassword("...")`)・環境変数が無いときの既定値(`process.env.DB_PASSWORD || "..."`)・比較・
  `new NetworkCredential("user", "...")` などの定番の関数・`curl -u`・`ConvertTo-SecureString -AsPlainText`・
  Gradle の `password '...'`・`<param name="password" value="..."/>` も伏せる(一覧は `docs/SECURITY-REVIEW.md` §4.2)。
  TypeScript / JavaScript・Java・C#・Go・Python は
  文字列とコメントの中だけを伏せ、`process.env.API_KEY` のようなコードは伏せない
- 既定で厳格モード: ランダムな英数字列(高エントロピー値)も機械的にマスク
  (`--no-strict-mask` で無効化)。出力ヘッダーには AI 向けに
  「[MASKED] は伏せ字」であることと取り扱いの指示を明記。`tazuna build` のエラーの
  文面も同じ規則で伏せる。変更を当てるときは、回答で `[MASKED]` を含む行を
  一字も変えずに残した場合だけ元の値に戻して書き込み、書き換えた・足した場合は止める
- `.gitignore` / `.repomixignore` を尊重(本家 repomix と同じ挙動)
- Designer 関連・`.resx` は既定で除外(オプションで含められる)
- 除外した `*.Designer.vb` は **UI サマリー**として要約を自動埋め込み(下記)
- 除外・未解決のファイルは `<skipped_files>` に明記(黙って捨てない)
- SDK スタイル `.vbproj`(`<Project Sdk="...">`)は既定の Compile グロブ
  `**/*.vb` を展開して扱い、展開したことを出力に明記(下記)
- `<file path>` は**ルート相対の物理パス・`/` 区切り**(changes.md のパスとして
  そのまま使える形。Link は `logical` 属性で論理パスを併記。下記)
- 設定ファイル `tazuna.config.json`(旧名の `slnmix.config.json` も読む)の `extraRoots` で `.vbproj` に乗らない web / 契約
  ディレクトリを同じパックに入れられる(WinForms + WebView2 + React の
  ハイブリッド構成向け。生成コードは除外して `<contract_summary>` で代替。下記)
- `.sln` と同じフォルダに `.sln` から参照されていない `.vbproj` があれば警告
  (`.sln` だけが古い場合のエクスポート漏れに気付ける)
- changes.md の書き方の規約文(内蔵)を出力末尾に `<instruction>` として連結(下記)
- 「調査 → 方針 → 変更 → 自己検証」の**作業手順**を出力末尾に `<procedure>` として
  同梱し、`--task` で依頼内容も一緒に渡せる(下記)
- **プロジェクト文書の連携**(`docs/`): 設計書・仕様書・引継ぎ書をパックの `<docs>` と
  本文用テキストに自動で載せ、文書の状態から作業モード(ふだんの変更 / 設計 / 実装 / 続き)を
  自動で決める。文書の更新は AI が changes.md で出し `npx tazuna` が保存する(下記)
- C# の `.csproj` も同じ論理構成で扱う(0.17.0。旧スタイル / SDK スタイル・Designer.cs の UI サマリー・
  C# の版の `<environment>`。下記「C# のプロジェクト」)
- `.sln` の無いプロジェクト(TypeScript・Python・Go など)は、git が管理しているファイルを既定でまとめる(下記)
- 出力は BOM 付き UTF-8(Windows 系ツールの誤判定防止)

## 導入の審査(情報システム部門向け)

[SECURITY-REVIEW.md](SECURITY-REVIEW.md) に、データの流れ・通信の有無・
依存パッケージ・起動する外部コマンド・残るリスクをまとめています。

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
- `kind: "generic"` の構成では出ません(`.vbproj` を読まないため)

## 初回セットアップ(`tazuna init`)

リポジトリの直下(`.git` のある場所)で一度だけ実行します。

```console
npx tazuna init
```

次をまとめて行います。対話はなく、既存のファイルは変えないので、何度実行しても同じです。

1. **構成の判定**: 設定ファイルがあればそのまま使います。無ければ、直下に `.sln` / `.vbproj` があれば
   設定は作りません。直下に無く、1 段下のフォルダ(例: `dotnet/`)に `.sln` が 1 つだけあれば
   `tazuna.config.json` の `target` に書きます。どちらも無ければ VB.NET 以外のプロジェクトとして
   `kind: "generic"` の設定を作り、git が管理しているファイルの拡張子を見て `include` / `exclude` を書きます
   (下記。`--init-config` と同じ)
2. **docs/ 連携**: `docs/design/` `docs/spec/` `docs/README.md` と `docs` 設定(`--init-docs` と同じ)
3. **.gitignore**: 生成物 `repomix-output.xml` / `repomix-output.prompt.md` と `.tazuna/` を追記
   (既存の規則で除外済みなら足しません。既存の行は書き換えず末尾に足します)
4. **`.tazuna/config.json`**: PC ごとの設定(Downloads の場所・VS Code のパス・履歴の上限など)の雛形
   (旧版の petari が作った `.petari/` だけがあれば、`.tazuna/` を作らずに `.petari/` をそのまま使います)
5. **規約文**: 内蔵なので書き出しません。以前の `slnmix init` / `petari init` が書いた `protocol.md` があれば、
   手を加えていないか(削除してよいか)を表示します

`.git` のあるフォルダより下で実行しても、リポジトリ直下(上に設定ファイルがあればその場所)を
セットアップします。changes.md のパスとパックの `<file path>` の基準をそこに揃えるためです。
`.sln` が 1 段下に複数あるときや、2 段以上深いときは、`tazuna.config.json` に
`"target": "<フォルダ>/<名前>.sln"` を書いてから実行してください。

`--init-docs` / `--init-config` は `tazuna pack` のオプションとして単独でも使えます。

## 使い方

```console
npx tazuna pack                  # カレントディレクトリの .sln を自動検出
npx tazuna pack C:\path\to\App   # 指定フォルダ内を自動検出
npx tazuna pack MyApp.sln -o for-ai.xml
npx tazuna pack Sub\Project.vbproj --stdout
```

入力を省略すると、カレントディレクトリ(ディレクトリ指定ならその直下)の
`*.sln` を自動検出します(なければ `*.vbproj`)。複数見つかった場合は
候補を表示して終了するので、対象を明示してください。設定ファイルに `target` があればそれを、
`kind: "generic"` があれば `.sln` / `.vbproj` を探さずに generic 構成でまとめます。

```text
オプション:
  -o, --output <file>     出力先(既定: ルートの repomix-output.xml)
      --root <dir>        ルートを明示する(入力はその配下にあること)
      --stdout            ファイルではなく標準出力へ書く(BOM なし)
      --include-designer  Designer 関連ファイル(*.Designer.vb 等)を原文のまま含める
      --include-designer-file <名前|パターン>
                          指定した Designer 関連ファイルだけ原文のまま含める
                          (複数指定可。* をワイルドカードに使える。ファイル名
                          または論理パスに全体一致)
      --no-ui-summary     Designer.vb からの UI サマリー生成を無効化
      --no-mask           認証情報の自動マスクを無効化
      --no-strict-mask    高エントロピー文字列の機械的マスクを無効化
      --no-gitignore      .gitignore / .repomixignore による除外を無効化
      --legacy-paths      <file path> を旧形式(プロジェクト名\論理パス)にする(廃止予定)
      --include-generated 生成コード(generatedDirs)の原文を含める
      --instruction-file <path>
                          出力末尾に連結する規約文ファイルを明示指定
                          (既定: 内蔵の規約文。ルートに protocol.md を置くとそれを使う)
      --no-instruction    規約文(<instruction>)を出さない
      --task <file|text>  依頼内容を出力末尾に <task> として同梱
                          (ファイルが存在すれば読み込み、なければ文字列)
      --mode <full|plan|implement|design>
                          作業手順のモード(既定: full。docs 連携時は文書の
                          状態から自動選択)
      --design <名前|file> design モードで対象の設計書を指定(なければ新規作成。
                          済み (done) の設計書も指定すれば開き直せる。
                          --mode design だけなら新しい設計書を作る)
      --sync              仕様書をコードに合わせるだけのパックを作る(仕様書を書いた後に
                          コードが変わったものと、0.42.0 までの章立てのものが対象。0.45.0)
      --spec <名前>       --sync で書き直す仕様書を指定する(複数指定可)
      --init-docs         docs/ 連携だけを設定する(tazuna init に含まれる)
      --init-config       VB.NET 以外のプロジェクト向けの tazuna.config.json
                          (kind: "generic"。拡張子を見て include / exclude を
                          書く)だけを作る(既にあれば変えない。tazuna init に
                          含まれる)
      --plan <file>       implement モードで承認済みの方針を <plan> として同梱
      --procedure-file <path>
                          作業手順文を明示指定(既定: ルートの procedure.md。
                          なければ内蔵既定文)
      --no-procedure      <procedure> を出さない(従来出力)
      --print-procedure   内蔵の作業手順文を標準出力に書いて終了
      --prompt-output <file>
                          本文用テキストの出力先(既定: パックと同じ場所の
                          <出力名>.prompt.md)
      --no-prompt         本文用テキストを書かない
      --print-prompt      本文用テキストを標準出力に書いて終了
      --no-clip           貼るもの(パック全体か本文用テキスト)をクリップボードに
                          入れない(下記「クリップボードへの自動コピー」)
```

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
以前の slnmix は設定ファイルが無いと `.sln` のある場所をルートにしていたため、設定ファイルの無いプロジェクトで
`.sln` がリポジトリ直下より下にあると、`<file path>` の先頭にフォルダ名が付くようになります。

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
- v0.12.0 で既定を変更しました(後方互換を破る変更)。旧形式
  `プロジェクト名\論理パス` が必要な場合は `--legacy-paths` を指定してください
  (1〜2 バージョン残して廃止予定)

## ハイブリッド構成(`tazuna.config.json`)

WinForms + WebView2 + React([webview2-bridge](https://github.com/ishibashi0112/webview2-bridge))
のように `.vbproj` に乗らない web 側・契約側のディレクトリがある場合、ルート直下に
`tazuna.config.json`(旧名の `slnmix.config.json` のままでも読みます。両方あるとエラー)を置くと
同じパックに入ります。**なくても動きます**
(`tazuna init` は `target` と `docs` までを書きます。`extraRoots` は手で足してください。
`.sln` の無いプロジェクトは下記「VB.NET 以外のプロジェクト」)。

```jsonc
{
  // 引数なしの npx tazuna pack が使う入力(ルート相対)。.sln がサブディレクトリにあるときに書く
  "target": "dotnet/App.sln",
  "extraRoots": [
    { "path": "apps/web", "kind": "web" },
    { "path": "contract", "kind": "contract", "include": ["contract.ts", "package.json"] }
  ],
  // 以下は同じ場所に webview2-bridge.gen.json があれば自動検出(明示すれば上書き)
  "contractSchema": "contract/contract.schema.json",
  "generatedDirs": ["dotnet/App.Contract/Generated", "apps/web/src/generated"]
}
```

- `target`: 引数を省略した `npx tazuna pack`(またはディレクトリ指定)が使う入力。
  ルート相対で `.sln` / `.vbproj` を指す。設定ファイルのある場所がルートになるので、
  アプリのルートで `npx tazuna pack` と打つだけで済みます
- `extraRoots[].path`: ルート相対。**宣言されたディレクトリだけ**走査します
  (ディレクトリ走査をしない原則の、明示的でスコープの狭い例外)
- `include` の既定: `kind: web` は `**/*.{ts,tsx,js,jsx,css,json,html}`、
  `kind: contract` は `**/*.ts`、`kind: test` は `**/*.{ts,tsx,json,md}`、
  `kind: src` は `**/*.{ts,tsx,js,jsx,mjs,cjs,css,scss,json,html,md}`、
  それ以外は `**/*`。`exclude` で追加除外
- `kind: test`(例: `{ "path": "e2e", "kind": "test" }`)があるか、パックに
  `e2e/` 配下または `*.spec.ts` / `*.test.ts` のファイルが含まれると、手順文に
  「自動テスト」の節が入り、AI にテストの同梱を求めます(下記「作業手順の自動付与」)
- `include` に関わらず常に除外: `node_modules/`、`dist/`、`build/`、`.vite/`、
  `*.map`、`.env*`、`.gitignore` / `.repomixignore` に一致するもの、バイナリ拡張子
- 出力では `<directory_structure>` に `[web] apps/web/` のようにグループ表示し、
  `<file path="apps/web/src/App.tsx" root="web">` の `root` 属性で区別します
- **認証情報マスクは web 側にも同じように効きます**(厳格モードでは API キー
  らしき高エントロピー値も `[MASKED]`。`.ts` / `.js` などは文字列とコメントの中だけを伏せる)。`.env*` は既定で除外。VB 側で守っている
  安全性が web を足した瞬間に落ちないようにしています。ただし機械判定なので
  共有前の目視確認は引き続き推奨します
- `generatedDirs` 配下(webview2-bridge の生成コード)は既定で除外し、
  `contractSchema`(`contract.schema.json`)から生成した **`<contract_summary>`**
  (メソッド・イベント・DTO の一覧)で代替します。原文が必要なら
  `--include-generated`。スキーマの形式が未知(`contractVersion` が対応外)なら
  要約せず `<skipped_files>` に理由を書き、原文の `contract.ts` だけを出します

```xml
<contract_summary path="contract/contract.schema.json">
契約から生成された API の要約(生成コード dotnet/App.Contract/Generated/、apps/web/src/generated/ は除外。契約の正本は contract/contract.ts):
methods:
- parts.search(input: { keyword: string; limit?: integer }) -> { items: Part[] }
events:
- progress(payload: { percent: number; message?: string })
types:
- Part { partNo: string; name: string; qty: integer; updatedAt: string(ISO 8601) }
</contract_summary>
```

## VB.NET 以外のプロジェクト(`kind: "generic"`)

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
0.17.0 までの `init` が書いた `{ "kind": "generic" }` もそのまま動きます(`include` が無ければ従来どおりすべてが対象)。

```jsonc
{
  "kind": "generic",
  "include": ["**/*.go", "**/*.md", "**/*.yml", "**/.gitignore", "**/go.mod", "**/Makefile", "tazuna.config.json"],
  "exclude": ["vendor/**", "**/*.pb.go"]
}
```

- `include` / `exclude` はルート相対のグロブ(`**` / `*` / `?` / `{a,b}`。大文字小文字は区別しない)。
  `exclude` は既定の除外に足すもの。空の `include` は指定なし(すべて)とみなします
- 使うのは `extraRoots` が無いとき(git が管理しているファイルを対象にするとき)だけです。`extraRoots` では
  各要素の `include` / `exclude` に書きます
- 外したものは 1 件ずつは `<skipped_files>` に載せず、件数と拡張子の内訳を `<notes>` に書きます
  (AI が「中身が必要なら共有を依頼する」ため)。バイナリ・ロックファイル・`.gitignore` に一致するものは
  従来どおり 1 件ずつ理由を載せます

### extraRoots(宣言したディレクトリだけ)

対象を絞りたいときは、`include` / `exclude` を書き換えるか、`.repomixignore` に除外を書くか、`extraRoots` に
ディレクトリを書きます。`extraRoots` を書くと git の一覧は使わず、宣言したディレクトリだけを走査します(以前の slnmix と同じ)。
git のリポジトリでない場所では `extraRoots` が必要で、`init` は実在するディレクトリだけを書きます
(`src` / `app` / `lib` / `apps` / `packages` → `kind: "src"`、
`tests` / `test` / `e2e` / `__tests__` → `kind: "test"`)。0.18.0 から、候補の名前のディレクトリが無ければ、
直下のディレクトリのうち言語の分かるソースを含むもの(Python のパッケージのディレクトリなど。`docs/` と仮想環境は見ない)を
`kind: "src"` として書きます。それぞれの `include` も中のファイルの拡張子から書き、中にある仮想環境
(`pyvenv.cfg` のあるディレクトリ)・ドットで始まるディレクトリ・ビルドの出力(`bin/` `obj/` `target/`)は `exclude` に書きます。
直下のファイル(`pyproject.toml` など)は入りません。どれも無ければ推測で書かずに設定例を表示して終わります。
既に設定ファイルがあれば変えません。

```jsonc
{
  "kind": "generic",
  "extraRoots": [
    { "path": "src", "kind": "src", "include": ["**/*.py"], "exclude": [".venv/**"] },
    { "path": "tests", "kind": "test", "include": ["**/*.py"] }
  ]
}
```

- `kind: "generic"` のときは引数なしの `npx tazuna pack` が `.sln` / `.vbproj` を探しません。
  ルートは設定ファイルの場所に固定で、`--root` / `--legacy-paths` / Designer 関連オプションは使えません
- `kind: "src"` の `include` 既定は `**/*.{ts,tsx,js,jsx,mjs,cjs,css,scss,json,html,md}`。
  他の言語で `extraRoots` を手で書くなら `include` を明示してください(0.18.0 から `init` は書きます)
- 認証情報の自動マスクは、TypeScript / JavaScript・Java・C#・Go・Python では言語の字句を読み、
  文字列・コメント・数値の中だけを伏せます(`const apiKey = process.env.API_KEY;` は伏せない)。
  1 行で閉じるはずの文字列が閉じていない行は、読み違えを避けるため行全体を文字列とみなします。
  それ以外の言語・設定ファイルは言語を区別せずに伏せます
- 出力ヘッダーから Visual Studio / Designer / `.resx` の記述が消え、手順文
  (`<procedure>`)も VB 固有の項目(`<ui_summary>`・`.vbproj`・`Option Strict`・
  `Handles` 句・Shift_JIS)を外した文面になります(先頭行に `layout: generic`)。
  VB.NET プロジェクトの出力は従来と同一です
- docs/ 連携(`--init-docs`)、`--task` / `--mode`、自動テストの節、変更の適用は
  そのまま使えます
- `.sln` / `.vbproj` を引数で明示したときは設定の `kind` に関わらず従来どおり
  論理構成で出力します(警告を表示)

## C# のプロジェクト(`.csproj`。0.17.0〜)

`.sln` に C# のプロジェクト(`.csproj`)があれば、VB と同じく論理構成に入れます(0.16.x までは `.vbproj` 以外を
スキップしていました)。VB と C# が混ざった `.sln` もそのまま扱えます。`.csproj` を直接指定する・`.sln` の無い
フォルダで `.csproj` を自動検出することもできます。F# など他の言語のプロジェクトは従来どおりスキップします。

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
  `language: C#`(VB と C# の混在なら `language: VB / C#`)が付きます。VB だけの `.sln` の手順文は
  0.16.x と同じです(版数の行だけ)
- 変更を当てるときは、`create` した `.cs` を最寄りの旧スタイル `.csproj` に登録します(README の「新規 .vb / .cs
  ファイルの作成」)
- 混在の `.sln` で C# のプロジェクトをパックに入れたくないときは、`.repomixignore` にそのフォルダを書いてください

C# のサンプル(`tests/fixtures/pack/csharp-legacy/`・`csharp-sdk/`・`mixed/`)での確認のみで、実際の C# の
プロジェクトでの運用実績はまだありません(Visual Studio / dotnet でのビルドも未確認)。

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
- `Import` された `.targets` / `.props` は展開しない
- SDK スタイルで `BaseOutputPath` / `BaseIntermediateOutputPath` を変更していても
  `bin` / `obj` の既定値で除外する。`Compile` 以外の既定グロブ
  (`EmbeddedResource` の `**/*.resx` 等)は展開しない(`.resx` は元々出力対象外)

推測で補完せず、解決できないものは解決できないと明記する方針です。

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

```console
npx tazuna pack --task task.md              # repomix-output.xml と repomix-output.prompt.md ができる
                                            # → 貼るものはクリップボードに入っている
```

`.prompt.md` の中身は、パック末尾に埋め込む `<task>` / `<plan>` / `<procedure>` /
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

## ビルドエラーの受け渡し(`tazuna build`)

```console
npx tazuna build                    # 対象の .sln / .vbproj を MSBuild でビルド
npx tazuna build --configuration Release
npx tazuna build --msbuild "C:\path\to\MSBuild.exe"
```

失敗すると、エラーごとに**今の実ファイルの周辺行**を付けた文面をクリップボードに入れます
(`--no-clip` なら標準出力)。Copilot Chat の本文に貼れば、AI は最新の内容から修正の
changes.md を書けます(パックを作った後に変更の適用で書き換わった行でも、SEARCH が
食い違いません)。成功したときは何も入れません。

- 対象の決め方とルートは `npx tazuna pack` と同じ(設定ファイルの `target` も使う)。
  `kind: "generic"` の構成では使えません
- MSBuild は vswhere(VS 2017 以降・Build Tools)> VS 2015 / 2013 の MSBuild >
  .NET Framework 4 の MSBuild の順に探します。Windows 以外では `--msbuild` が必要です
- エラーは MSBuild のファイルロガー(エラーのみ・UTF-8)から取り出すので、コンソールの
  文字コードに左右されません。載せるのは先頭 20 件までです
- 抜粋・エラーの本文・ログの末尾は、パックと同じ規則で認証情報を `[MASKED]` に伏せます
  (`--no-mask` / `--no-strict-mask` はパックと同じ)。`.gitignore` /
  `.repomixignore` でパックから除外しているファイルは、抜粋を載せません(`--no-gitignore` で載せる)
- `build` という名前のフォルダを入力にするときは `./build` と書いてください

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

## 作業手順の自動付与(`<procedure>` / `--task` / `--mode`)

M365 Copilot のように思考量を外から制御できないチャットでは、
**回答の中で考えさせる**方が確実です。`tazuna pack` は既定で、出力末尾に
「目的 → 調査 → 方針 → 変更 → 自己検証」の手順を `<procedure>` ブロックとして同梱します。
先頭にはタスクの 1 行要約と末尾ブロックへの誘導(リマインダ)を置きます。

規約文(`<instruction>`)が「changes.md の**書き方**」の規約なのに対し、
`<procedure>` は「変更を考える**手順**」です。責務が違うので別ブロックにしています。
`<procedure>` は既定で付きます(`--no-procedure` で
従来どおりの出力に戻ります)。添付で渡す場合は本文用テキスト(上記)側の
`<procedure>` が効きます。

```console
npx tazuna pack --task "受注フォームに保存ボタンを追加する"   # 依頼内容を <task> に同梱
npx tazuna pack --task task.md                                # ファイルなら読み込む
```

手順文には「コード中のコメント」の決まりも入っています(手順文 v10、v0.16.0〜)。コメントには
「なぜそうするか」だけを書き、変更の経緯(日付・担当者・「追加」「修正」・MOD START / END の印など)は
コードに書かず changes.md の概要に書く、古いコードをコメントアウトして残さない、という内容です。
既存コードの修正履歴のコメントは手本にしません。手順文 v23(v0.44.0〜)からは、AI が今回変える
メソッド(VB の Sub / Function・プロパティ)の中にある修正履歴・コメントアウトした古いコード・
コードを言い直しているだけのコメントを、頼まなくても同じ変更で消し、食い違うコメントは直します。
「なぜ」のコメントは文言のまま残し、変えないメソッドとファイルの先頭の更新履歴には触れません。
よく変える処理から少しずつ整っていきます。
社内の規約で修正履歴のコメントが必須のプロジェクトでは、下記の `procedure.md` で
この節を書き換えてください。

依頼に曖昧なところがあっても、AI は質問で止まらず、最も確からしい読み方で changes.md を出します
(手順文 v13、v0.28.0〜。それまでは質問して止まりました)。置いた前提は changes.md の概要に
`前提: ` で始まる行で 1 つずつ書かれ、依頼に無い値(文言・上限・金額など)は名前の付いた定数に
まとめられます。概要はコミットの本文になるので、前提も履歴に残ります。前提が違っていれば、
適用した後に直すよう頼むか、`tazuna undo` で戻してください。
質問だけで終えるのは、変える画面や処理が決められない・既存のデータを消したり書き換えたりする・
推測するとテーブルや列、複数の画面にまたがる作りまで決めてしまう・呼ぶ既存のメソッドなどが
パックに見つからない、のどれかのときだけです。そのときも質問は 1 回にまとまり、1 つずつ推奨の答えが
付くので、「推奨どおり」と返せば進みます。回答の最初の「目的」には、完了の条件(ビルドの成否や、
画面での操作と期待する結果)が書かれます。

### モード(`--mode`)

| モード | 用途 | AI に要求する回答の構成 |
|---|---|---|
| `full`(既定) | 小〜中規模の変更を 1 ターンで | 目的 / 調査 / 方針 / 変更(changes.md)/ 自己検証 |
| `plan` | 方針を先に固める | 調査 / 方針 / 質問(推奨の答えつき。changes.md は出させない) |
| `implement` | 承認済みの方針で実装 | 方針の確認(完了の条件を含む)/ 変更(changes.md)/ 自己検証 |
| `design` | 設計書を質疑応答で仕上げる(docs 連携が必要) | 調査 / 設計書(changes.md)/ 確認事項 / 継続判定 |

大きめの変更は `plan` → `implement` の 2 ターンに分けると、回答の出力上限で
changes.md が途中で切れるのを避けられます。`plan` の回答を手直しして
ファイルに保存し、`implement` で `--plan` に渡してください(`implement` では
`--plan` が必須です)。

```console
npx tazuna pack --task task.md --mode plan                    # → 方針と質問だけが返る
npx tazuna pack --task task.md --mode implement --plan plan.md   # 承認した方針を <plan> として同梱
```

### 自動テストがあるプロジェクト

パックに `e2e/` 配下または `*.spec.ts` / `*.test.ts` のファイルがあるか、
設定ファイルの `extraRoots` に `kind: "test"` があると、手順文の末尾に
「自動テスト」の節が入ります(標準エラーに「自動テスト: あり(理由)」と出ます)。
AI は変更した振る舞いに対応するテストを同じ changes.md に含め、観点は仕様書・設計書の
決まった章(入力項目・操作一覧・処理フロー・業務ルール・エラー時)から読み取り、
画面に足した要素には `data-testid` を付けます。テストの置き場は `e2e/screen/`(DB なし)・
`e2e/api/`(契約メソッドと DB)・`e2e/host/`(画面から DB まで)の 3 層です
(仕組みは [HANDOFF-testing-2026-09.md](HANDOFF-testing-2026-09.md))。
**テストが無いプロジェクトでは手順文は従来と同一**で、AI にテストは求めません。

### テスト用 DB の値と動作を確かめる

ルートに `docs/db/schema.md`(テスト用 DB のテーブル定義)があると、パックに
`<db_schema>` として入れ、手順文の末尾に「DB の確認」の節を入れます(標準エラーに
「DB の確認・動作検証: あり」と出ます)。AI は DB の値が答えを左右するとき、推測せずに確認用の
SELECT を `checks/<名前>.sql` として changes.md で出し、回答の末尾に実行コマンドを書きます。
**tazuna は DB に接続しません。** テーブル定義の書き出しと SELECT の実行は別のパッケージの
[@tazuna/db](https://github.com/ishibashi0112/ashiato)(コマンド `tazuna-db`。0.3.0 までの名前は ashiato)が行います。

```console
npx tazuna-db schema --tables "受注*,顧客"   # 一回だけ: docs/db/schema.md を書く(行の値は含まない)
npx tazuna-db query checks/受注合計.sql      # AI が書いた SELECT を実行し、結果をクリップボードへ
```

tazuna-db は `npm install -g @tazuna/db mssql oracledb` のように、使う DB のドライバーと一緒に
グローバルに入れておきます(アプリのルートで `npx tazuna-db` がそのまま動きます)。
`tazuna-db query` が実行するのは SELECT / WITH だけで、書き込みやロックの語が 1 文でもあると
1 文も実行しません。接続には SELECT だけを許可したユーザーを使い、結果(DB の値)を
チャットに貼ってよいかは社内の決まりに従ってください(流れは
[WORKFLOW.md](WORKFLOW.md) の 3-8)。

`--data` を付けて書き出すと(0.3.0〜)、各テーブルの定義に書き出した日の「データの姿」が
入ります(件数・参照の行と、列の表の「データ」の列)。件数・参照(外部キーと、値から推定したつながり)と、列ごとの NULL の割合・値の種類の数・
書式(`C999` など)・区分の値と件数・範囲で、`--samples 3` を付けると見本の行も入ります。
このときは手順文の「DB の確認」に、これを先に使い、ここで分かることを確かめる SQL は出さない旨の
1 項目が入ります(手順文 v12。標準エラーは「あり(…、データの姿つき)」)。チャットが
「今のデータを確かめる SQL を実行して貼ってください」と頼む往復が減ります。

```console
npx tazuna-db schema --data --tables "受注*,顧客" # データの姿つき(区分の値・範囲などの値を含む)
```

氏名・電話・住所・備考のように、列名かコメントから個人の情報・秘密・自由記述に見える列は値を書きません
(見本の行では同じ形の別の値に置き換えます)。名前から分からない列は `docs/db/data-rules.json` の
`{ "hide": ["顧客.*名*"] }` のように足してください。値を含む schema.md はパックに入ってチャットに
渡ります。書き出したファイルはコミットしていなくても(`.gitignore` に書いても)次の `tazuna pack` から
入るので、書き出したらすぐ中身を確かめてください。

同じ条件で、手順文に「動作検証」の節も入ります。AI は画面やバッチの操作で
DB がどう変わるべきかを確かめるとき、操作の手順と期待する変化を `checks/<名前>.verify.md`
として出します。画面やバッチが DB に書き込む動きを変える依頼では、頼まなくても同じ changes.md で
出し、その結果がすべて OK になることを完了の条件にします。不具合の修正では、直す前の動きなら
NG になる手順が入ります(手順文 v14、v0.29.0〜。DB に書き込まない変更では出さず、確認用の SQL に
します)。`npx tazuna-db verify checks/<名前>.verify.md` を打つと、
手順が 1 つずつ表示され、アプリで操作して Enter を押すたびに DB の変化を期待と照合します。
最後に OK / NG・違い・変わった行がクリップボードに入るので、チャットに貼ります
(流れは [WORKFLOW.md](WORKFLOW.md) の 3-9)。

```markdown
## 1. 受注を登録する
受注画面で得意先 C001・品目 A001・数量 3 を入れて「登録」を押す

期待する DB の変化:
- 受注: 追加 1 行 (得意先コード=C001, 状態=10)
- 在庫: 更新 1 行 (品目コード=A001) → (在庫数-=3, 更新日時=*)
```

### 手順文のカスタマイズ(`procedure.md`)

ルートに `procedure.md` があれば、内蔵既定文の代わりにその内容を
一字一句そのまま使います(`{{MODE}}` / `{{MODE_SECTIONS}}` があればモードに
応じて置換)。生成コマンドはありません。内蔵既定文を書き出して編集してください。

```console
npx tazuna pack --print-procedure > procedure.md         # 内蔵既定文を書き出す
npx tazuna pack --print-procedure --mode plan            # モード別の文面を確認
```

プロジェクト固有のルール(コーディング規約・禁止事項など)は
`procedure.md` の末尾に追記する運用を想定しています。別ファイルは増やしません。
書き出した文面の末尾にある `{{DOCS_SECTIONS}}` は残しておくと、docs 連携(下記)が
有効なときに「文書の扱い」「チャットの継続と引継ぎ」の 2 節に置換されます。同じく
`{{TEST_SECTIONS}}` は自動テストがあるとき(上記)に「自動テスト」の節に、
`{{DB_SECTIONS}}` は `docs/db/schema.md` があるとき(上記)に「DB の確認」の節に置換されます
(データの姿つきならそれに合わせた節)。
`kind: "generic"` の場所で `--print-procedure` を実行すると、VB 固有の項目を外した
generic 向けの文面が書き出されます(`{{LAYOUT:...}}` は置換済み)。

## プロジェクト文書の連携(`docs/` — 設計書・仕様書・引継ぎ書)

日々の手順(新規開発の始め方・実装の続け方・既存プロジェクトの乗せ替え・
継続判定への対応・コマンド早見表)は
[WORKFLOW.md](WORKFLOW.md) にまとめています。迷ったらそちらを開いてください。

設計書や引継ぎ書を毎回チャットに添付する代わりに、プロジェクトの `docs/` に置いて
`tazuna pack` に読ませます。文書の状態から作業モードが自動で決まり、文書の作成・更新も
AI が changes.md で出して `npx tazuna` が保存するので、日常のコマンドは
`npx tazuna pack` と `npx tazuna` の 2 つだけになります。

```console
npx tazuna init           # 一回だけ: docs/design/ docs/spec/ docs/README.md を作り
                          #           設定ファイルに "docs" を追記する
                          #           (docs だけなら npx tazuna pack --init-docs)
npx tazuna pack           # 以後はこれだけ。モードとタスクは文書の状態から自動
npx tazuna                # AI の changes.md(コードも文書も)を適用する
                          # (npx tazuna watch を起動しておくと、届くたびに自動で適用)
```

| 文書 | 場所 | 役割 | 更新のタイミング |
|---|---|---|---|
| 設計書 | `docs/design/<名前>.md` | 大きな変更のときだけ使う(0.44.0)。今回の変更 1 回分の依頼と判断のメモ(既存の画面なら §1-3 に仕様書の変わる所)。1 行目の状態行で draft / ready / done | 設計の質疑応答ごと(AI が replace)。必須の確認事項がゼロで ready、最後のバッチの回に done |
| 仕様書 | `docs/spec/<名前>.md` | 今のコードが何をしているかを、コードを読まない人に説明する文書(正はコード。0.43.0) | 動作確認が取れた回に、AI が今のコードから書き直す(無ければ create。設計書が無くても) |
| 引継ぎ書 | `docs/HANDOFF.md` | チャット間の申し送りだけ(1 ファイル固定。履歴は git) | 続きの作業を残してチャットを切り替えるとき(AI が rewrite) |
| 決まり | `docs/RULES.md`(引継ぎ書と同じディレクトリ。0.35.0) | 機能によらずプロジェクト全体に効く決まり(技術の前提・命名・エラー処理・コメント・テストの置き場所・触ってはいけない所)。どのモードのパックにも入り、AI のコードとテストが従う | 無ければ設計確定か動作確認が取れた回に AI が create。決まりが増えたとき(CHANGES の概要に「決まりの変更: 」) |

### ふだんの変更(設計書なし。0.44.0)

作業中の設計書が無ければ、`npx tazuna pack` は `full` のパックを作り、依頼文は入れません。チャットにパックを貼って、
やりたいことを書きます。AI は依頼で決まっている変更(文言の修正・原因のはっきりした不具合・値や条件が依頼にある変更)は
そのまま changes.md で出し、画面の振る舞いや業務ルールを左右することが依頼から決められないときだけ、変更を出す前に
推奨の答えを添えて聞きます。答えで決まったことは CHANGES の概要に「決定: 」の行、細かい前提は「前提: 」の行で書きます
(「そのまま実装して」と書けば聞かずに推奨の答えで進めます)。新しい画面やテーブル・複数の画面にまたがるような大きな
依頼だと分かれば、AI は変更を出さずに設計書で進めることを勧めます(`--mode design --design <名前>` でパックを作り直す)。
動作確認が取れた回は、設計書が無くても変えた画面の仕様書をコードから書き直します。

### 設計書を使うとき(モードの自動選択)

| `docs/` の状態 | モード | 本文用テキストに載る文書 | 既定の依頼内容(`--task` 省略時) |
|---|---|---|---|
| 設計書なし・すべて済み (done) | `full` | なし | なし(やりたいことはチャットに書く。0.44.0) |
| `--mode design`(`--design` なし) | `design`(新規) | なし | 新しい設計書を作成する |
| 設計書が draft | `design`(継続) | その設計書 | 質疑応答で仕上げる(必須 N / 後回し M が未回答) |
| 設計書が ready、引継ぎ書なし | `full` | なし | 最初の未完了バッチを実装 |
| 設計書が ready、引継ぎ書あり | `full` | 引継ぎ書 | 引継ぎ書の「次にやること」を進める |

設計書の状態は 1 行目の状態行で管理します(AI が確認事項の件数と一致するように保ちます)。

```
<!-- slnmix design: status=draft blocking=2 deferred=3 -->
```

確認事項は 2 種類です。**必須**(`blocking`)は回答がないと実装に進めないもの、
**後回し**(`deferred`)は実装を進めながら確認期限(どのバッチの着手前か)までに
回答すればよいもの。必須がゼロになれば後回しが残っていても `ready` になり実装に
進めます。実装中は、バッチ着手前に期限の来た後回しがないかを AI が確認します。
状態行のない設計書(旧形式)は警告のうえ ready 扱いです。

**正はコードです**(0.43.0)。承認の手続きはありません。設計書が ready なら、業務ルール(R-1 …)・操作の場面(S-1 …)の
表があってもそのまま `full` で実装に進みます。バッチの動作確認が取れた回(「ビルド OK、動作確認 OK」と伝えた回)に、AI は
変えた画面・機能の仕様書を**今のコードから書き直し**、引継ぎ書と一緒に changes.md で出します(振る舞いの変わらない変更なら
仕様書は変えず、CHANGES の概要に `docs: 変更なし (理由)`)。あなたは仕様書の差分を読んで意図どおりかを判断します。
コードが設計と違う・不具合に見えるときも、AI は仕様書をコードのとおりに書き、「未実装・既知の制限」の章に挙げて確かめます。
最後のバッチの回に、AI は判断の理由を仕様書の「判断の記録」へ移し、設計書の状態行を `status=done` にします。
**済んだ (done) 設計書はパックに入らず**、モードの自動選択にも数えません(すべて済んでいれば設計書なしの `full`)。済んだ設計書をもう一度開くときは `--mode design --design <名前>` です
(詳しくは [WORKFLOW.md](WORKFLOW.md) の 3-13)。

0.31.0〜0.42.0 にあった開発の流れ(前提 → テスト → 実装 → 記録の段、`tazuna flow next` の承認、`tests` / `record` モード、
`<flow>`、`--adopt`、当てる前の段の検査)は 0.43.0 で無くしました。`--quick`・`--mode tests`・`--mode record` は `--mode full` と
同じに扱い、注記だけを出します(0.44.0。前の版の打ち方でも止めない)。`--adopt` はエラーになります。設定ファイルの `flow`(厳しさ)は
警告を出して無視します。0.42.0 以前に `--print-procedure` で作った手順文の上書き(`procedure.md`)に残る `{{FLOW_SECTIONS}}` は空になります。

0.42.0 までの流れで進めていたプロジェクトは、そのまま再開できます(0.44.0)。0.42.0 では、完了した設計書も状態行は `ready` のままで、
完了と記録の段は `.tazuna/flow.json` にだけ記録されていました。そこでパックは `.tazuna/flow.json`(旧 `.petari/flow.json`)を読み
(書きません)、状態行が `ready` か無い設計書のうち、完了したものは済み(done)として扱い、実装を済みにして記録の段だったものは
「動作確認 OK なら仕様書を今のコードから書き直して done に」という既定タスクにします。`npx tazuna migrate --yes` で、完了した設計書の
状態行をまとめて `status=done` にそろえられます(その行だけを書き換え、文字コードと改行はそのまま)。前のひな型の章立ての仕様書は、
次に書き直す回に今の章立てへ移すよう `<docs>` に注記を入れ、決まり(`RULES.md`)に「`' R-3: 理由`」のコメントの書き方が残っていれば
ID だけに従うよう注記します。`tazuna init` が書いた `docs/README.md`(人向けの説明。前の版のものには承認の流れが書いてある)は
パックに入れません。

- 仕様書や引継ぎ書がまだなければ、パックと本文用テキストの `<docs>` にその旨と
  「最初の回答で初版を create する」指示が入り、既定の依頼文にも先頭に足されます
  (設計書が済んで実装途中の既存プロジェクトを、設計書と引継ぎ書を置くだけで
  乗せ替えられます)。文書が何もない完成済みプロジェクトの改修では、AI が先に
  改修対象の画面・機能に限った現状の仕様書をコードから起こし、それを参照する
  設計書を書きます
- draft の設計書が複数あるときは `--design <名前>` で対象を指定します。存在しない
  名前なら `docs/design/<名前>.md` を新規作成する design モードになります
- `--mode full|plan|implement|design` を明示すれば自動選択より優先します
- パックの `<docs>` には済んだ設計書を除く全文書が入り(添付側。検索で参照)、本文用テキストには
  「今編集される文書」だけが入ります(design モードは設計書、他は引継ぎ書)。
  設計書 64K 文字でも本文用テキストは約 80K で貼付上限内です
- 本文用テキストには文書の**ひな型** `<templates>` も載ります(設計書 / 仕様書 /
  引継ぎ書 / 決まり。Mermaid のフロー・状態遷移・ER を章立てに含む)。差し替えたい場合は
  `docs/templates/<design|spec|handoff|rules>.md` を置きます。`tazuna docs check` は
  このひな型の章(`## ` の見出し)がそろっているかも見ます

### 仕様書とコードのずれ(0.45.0)

仕様書を当てたときに、「対象ファイル」の章のコードの指紋(コメント・空行・字下げを除いた SHA-256 の先頭 16 桁)を
仕様書のフォルダの `.tazuna-spec.json` に残します。パックのときに今のコードと比べ、仕様書の後に変わったファイルがあれば、
端末と `<docs>` の注記で知らせます。AI は次に仕様書を書く回にその分も書き直し、照らしたファイルの名前を CHANGES の概要に書きます
(書かれていないファイルはずれのまま残ります)。記録の無い仕様書は、仕様書を最後にコミットしたときのコードと比べます。
`.tazuna-spec.json` はパックに入れません。

`npx tazuna pack --sync` は、ずれた仕様書と、0.42.0 までの章立ての仕様書を、今のコードと今の章立てに合わせる依頼のパックを作ります(`full` モード。コードは変えない。
`--mode`・`--design`・`--plan`・`--task`・`--quick` とは一緒に使えません)。ずれが無ければパックを作らずに終わります。
使い方と、分かること・分からないことは [WORKFLOW.md](WORKFLOW.md) の 3-14 にあります。

### チャットの切り替え(引継ぎ)

AI は自分のコンテキスト残量を測れないので、手順文は会話の中で数えられる引き金で
判断させます。毎回の回答末尾に「継続判定」が付きます。

- **引継ぎ(自動)**: 実装バッチが完了し、あなたがビルドと動作確認の成功を伝えると、
  AI は同意を待たずにその回答で仕様書の書き直し(今のコードから)と `docs/HANDOFF.md` の書き直し
  (コード変更とは別の changes.md)を出し、「`npx tazuna` → `npx tazuna pack` → 新しい
  チャットへ」と案内します。「1 バッチ = 1 チャット」が既定の動きです。
  続けたいときは「このチャットで続ける」と伝えます
- **引継ぎ推奨(同意待ち)**: ①changes.md を 3 回以上出した(エラー修正のやり直しを
  含む)②tazuna の失敗レポートを 2 回受けた ③パックを添付し直した、のいずれかで
  理由を添えて勧め、返事を待ちます。同じエラーに 2 回以上失敗しているときは、失敗した
  試行が残るチャットより、修正途中のコードを含む最新のパックで始め直す方が早いためです
- バッチの途中で引き継ぐときは、引継ぎ書に「着手中」「未解決のエラー」「試して効かな
  かった修正」「まだ試していない案」が入り、次のチャットが同じ試行を繰り返しません

## 関連プロジェクト

- [@tazuna/db](https://github.com/ishibashi0112/ashiato)(コマンド `tazuna-db`、旧名 ashiato)— テスト用 DB のテーブル定義の書き出し・確認用の
  SELECT の実行・操作の前後の DB の変化の照合(DB の資格情報とドライバーを扱うため、tazuna とは別のパッケージ)
- [Legacy VB.NET Workbench](https://github.com/ishibashi0112/legacy_vb_workbench)
  — VS Code 上で同じ論理ツリーを表示・ビルド・エクスポートする拡張。
  解析コアは元々共通でしたが、現在は tazuna の `src/pack/` が唯一の置き場で、拡張は
  2026-09 時点で凍結しています
