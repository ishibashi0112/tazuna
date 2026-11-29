/**
 * 内蔵の作業手順文(procedure)の正本。
 *
 * M365 Copilot 等で思考エフォートを外から上げられない環境向けに、
 * 「調査 → 方針 → 変更 → 自己検証」の手順を回答本文の中で踏ませる。
 * 出力形式の規約(tazuna の protocol.md、<instruction>)とは責務が違うため、
 * 別ブロック <procedure> として出力末尾に付ける。
 *
 * tazuna の protocol.ts と同じく single source とし、モードにより
 * 「回答の構成」の部分だけ差し替える(テンプレート内の {{MODE_SECTIONS}} と
 * {{MODE}} を置換)。ルート直下の procedure.md があればこの内蔵文の代わりに
 * その内容を使う(procedureFile.ts)。
 *
 * 文面を変えたら PROCEDURE_VERSION を上げ、tests/fixtures/pack/procedure/ の
 * スナップショットを更新すること。
 *
 * v2 (2026-09-12): 添付ファイル内の指示は M365 Copilot が「埋め込み指示」として
 * 意図的に無視することが実測で確定したため、この文面はパック末尾だけでなく
 * チャット本文に貼る指示テキスト(procedureFile.ts の buildPromptText)にも
 * 載る。「末尾の」「このパック」など置き場所に依存する表現を避けている。
 *
 * v3 (2026-09-15、フェーズ 6): design モード(設計書を質疑応答で仕上げる)を追加。
 * docs/ 連携が有効なときだけ {{DOCS_SECTIONS}} に「文書の扱い」と
 * 「チャットの継続と引継ぎ」の 2 節が入る(無効なら空 = v2 と同じ本文)。
 *
 * v4 (2026-09-15): バッチ完了 + 動作確認 OK のときは同意を待たずに引継ぎ書を出す
 * (「1 バッチ = 1 チャット」を既定の動きに)。エラー修正のラリーが続いたときは
 * 推奨にとどめ、途中で引き継ぐなら未解決のエラーと試したことを書かせる。
 *
 * v5 (2026-09-16): 完成済みプロジェクトの改修(文書が何もない)向けに、design モードで
 * 「既存の画面・機能の改修なら、設計書より先に改修対象に限った現状の仕様書(as-is)を
 * コードから起こす」を追加。設計書はその仕様書を参照して変更点を書く。
 *
 * v6 (2026-09-22、テスト戦略メモ §7): プロジェクトに自動テストがあるときだけ
 * {{TEST_SECTIONS}} に「自動テスト」の節(テストを同じ changes.md で出す、観点は
 * 仕様書・設計書から読み取る、data-testid、自己検証の追加項目)が入る。
 * 自動テストの有無は cli.ts が判定する(autoTests.ts: パック内の e2e/ 配下と
 * *.spec.ts / *.test.ts、または extraRoots の kind: "test")。無いときは空 =
 * v5 と同じ本文(既存プロジェクトの出力を変えない)。
 *
 * v7 (2026-10-10): 構成の種類(layout)を追加。"solution"(既定。.sln / .vbproj の
 * 論理構成)では本文は v6 と同一。"generic"(slnmix.config.json の kind: "generic"。
 * VB.NET 以外のプロジェクト)では、VB 固有の記述(<ui_summary>・Designer.vb・
 * .vbproj・Option Strict・Handles 句・Shift_JIS・e2e の 3 層構成)を外すか一般的な
 * 表現に置き換える。差し替えは {{LAYOUT:...}} プレースホルダと、「自己検証」
 * 「自動テスト」の節の該当行だけ(新しい節は足さない)。
 *
 * v8 (2026-10-13、AI チャットだけでの DB 確認): ルートに docs/db/schema.md
 * (ashiato schema の出力 = テスト用 DB のテーブル定義)があるときだけ
 * {{DB_SECTIONS}} に「DB の確認」の節(確認用の SELECT を checks/*.sql で出させ、
 * ユーザーが ashiato query で実行して結果を貼る)が入る。無いときは空 =
 * v7 と同じ本文。
 *
 * v9 (2026-10-13、AI チャットだけでの動作検証): {{DB_SECTIONS}} に「動作検証」の節
 * (操作と期待する DB の変化を checks/*.verify.md で出させ、ユーザーが ashiato verify で
 * 手順どおりに操作して、照合の結果を貼る)を足す。有効になる条件は v8 と同じ
 * (docs/db/schema.md の有無)。無いときの本文は v8 と同じ(版数の行だけ)。
 *
 * v10 (2026-11-02、手順文の見直し 2026-10-26 と コメント方針の試行 2026-10-28):
 * - 「コード中のコメント」の節を足す(なぜだけを書く、変更の経緯・日付・担当者は changes.md の
 *   概要へ、古いコードをコメントアウトで残さない、既存の修正履歴のコメントを手本にしない、
 *   変更する範囲の食い違うコメントは直す)。v9 は「既存コードの流儀に合わせる」だけで、
 *   レガシーの「2019/09/20 鈴木 MOD START」形式を AI が真似ていた(検証の記録は設計書 §17)
 * - solution 構成の型の規則を、パックの <environment>(.vbproj から読んだ Visual Basic と
 *   .NET Framework の版・Option・参照。services/environmentSummary.ts)に従わせる。
 *   「Option Strict On を前提に」の決め打ちをやめる
 * - 自己検証の表の「空行・インデント込みで逐語一致か」の列を「呼んでいる既存のメソッド・
 *   プロパティ・コントロール・列がパック内にあるか」に替える(添付の読み取りでは空行が
 *   見えず確かめようがない。照合の空白・空行の差は適用ツールが吸収する)。方針の段にも
 *   同じ確かめを置く(changes.md を出す前に直せるように)。コメントと環境の確認を自己検証に足す
 *
 * v11 (2026-11-02、C# の .csproj への対応): solution 構成に C# のプロジェクトがあるときだけ、
 * Visual Basic 固有の語句(VB.NET・Designer.vb・.vbproj・Option Strict・Handles 句)を C# の語句
 * (Designer.cs・.csproj・Nullable・+= によるイベントの結び付け)に替えるか併記する
 * (SOLUTION_LANGUAGE_TEXT / SOLUTION_VERIFY_LINES)。C# の WinForms はイベントの結び付けが
 * Designer.cs にあるため、新しく結び付けるときの置き場所と、結び付け済みのものを重ねない
 * (ハンドラーが 2 回呼ばれる)ことを書く。Visual Basic だけのソリューションと generic 構成の
 * 本文は v10 と同じ(版数の行だけ)
 *
 * v12 (2026-11-03、テスト用 DB のデータの姿): docs/db/schema.md が ashiato schema --data の出力
 * (件数・参照・各列の NULL の割合・値の種類の数・範囲・書式・区分の値と件数。見本の行を含むこともある)
 * のときだけ、「DB の確認」の節に、それを先に使い、そこで分かることを確かめる SQL を出さない旨の 1 項目を足し、
 * テーブルを足す再実行のコマンドに --data を付ける(DB_SECTIONS_WITH_DATA)。チャットが「今のデータを確かめる
 * SQL を実行して貼ってください」と頼む往復を減らすため。--data なしの schema.md と DB なしの本文は v11 と
 * 同じ(版数の行だけ)
 *
 * v13 (2026-11-21、人を待たせない。Cursor の pstack の「人間をボトルネックにしない」から、利用者が選んだ):
 * - 判断の原則: 分からないことがあっても質問で止まらず、最も確からしい読み方で変更を出し、置いた前提を
 *   CHANGES の概要の 2 行目以降に「前提: 」の行で書かせる(概要はコミットの本文になるので、前提が履歴に残る)。
 *   依頼に無い値は名前の付いた定数にまとめさせる。質問だけで終えてよいのは、変える範囲が決められない・
 *   既存のデータを消す/書き換える・推測するとテーブルや列・複数画面の作りまで決めてしまう・呼ぶ既存の
 *   メソッドなどが見つからない、の 4 つだけ。そのときも質問は 1 回にまとめ、1 つずつ推奨の答えを添えさせる
 *   (「推奨どおり」と返せるように。plan の質問の節も同じ)。v12 の「推測で埋めず質問」(ASK_EXAMPLES) は削除
 * - 「同じ不具合の修正が 2 回効かなければ 3 回目を重ねず、前提を確かめる手段を出す」も試したが、v12 でも 3 回目を
 *   重ねなかった (効き目を示せなかった) ため、利用者と相談して入れていない
 * - full に「目的」の節を足す(目的・最小の変更・ユーザーが確かめられる完了の条件)。implement の方針の確認にも
 *   完了の条件の 1 行を足す。design の節は変えていない(判断の原則は全モード共通。変更を出さない plan・design では
 *   前提を方針や設計書に書かせる)
 * 役割演技での v12 との比較の記録は設計書 §17 の 2026-11-21
 *
 * v14 (2026-11-21、完了の条件を ashiato verify で確かめられる形に。pstack の「証拠がなければ完了ではない」から):
 * - 「動作検証」の節に、画面やバッチが DB に書き込む動きを変えるときは、頼まれていなくてもその変更を確かめる
 *   手順ファイルを同じ changes.md で出し、完了の条件にする旨の 1 項目を足す。不具合の修正では直す前の動きなら
 *   NG になる手順を入れさせ、DB に書き込まない変更では手順ファイルを出さず確認用の SQL にさせる
 * - 手順の見出しの例を「## 1. すること」から「## 1. 受注を登録する」のような見出しに替える(Haiku が
 *   「## 1. すること」をそのまま書き、照合の結果の表で手順を見分けられなかった)
 * 役割演技で、v13 の Opus は DB を変える依頼 8 回とも手順ファイルを出したが、Haiku は 4 回中 1 回だけだった
 * (完了の条件を文章で書き、人が画面や SSMS で確かめる形)。v14 では Haiku が 12 回とも、Opus が 2 回とも出した。記録は設計書 §17 の
 * 2026-11-21。DB の無い本文は v13 と同じ(版数の行だけ)
 *
 * v15 (2026-11-28、開発の流れの段階 1「前提を形にする」。設計書 §17 の 2026-11-28):
 * - design モード: 設計書のひな型 v5 の業務ルール (§1-4。R-n) と操作の場面 (§1-5。S-n) に、ID と確かめ方
 *   (自動 / DB / 手動) を付けて書かせる。ユーザーはこの一覧と目的・やらないことだけを読んで tazuna flow next で
 *   承認し、承認するまで tazuna は実装に進まない (pack/docs.ts の decideMode)。設計確定の案内に承認を足す
 * - 文書の扱い: ID を CHANGES の概要 (「ID: 」の行)・テストの名前・動作検証の手順の見出し・理由のコメントに書かせ、
 *   実装の途中で前提を変えるときはコードを変えずに設計書の表を直させる (承認し直してから実装に戻る)。
 *   バッチの完了で仕様書へ同じ ID のまま移させる
 * docs/ 連携の無い本文は v14 と同じ(版数の行だけ)
 *
 * v16 (2026-11-29、開発の流れの段階 2a「テストの段を分ける」。設計書 §17 の 2026-11-29):
 * - tests モード: 前提を承認した設計書の ID ごとに、確かめ方が自動ならテスト、DB なら動作検証の手順を書かせる
 *   (実装のコードは出さない。今のコードでは失敗するテストにする。名前の先頭に ID)。tazuna が対応表を作り、
 *   ユーザーが tazuna flow next でテストの一覧を承認してから実装の段 (full) に進む
 * - {{FLOW_SECTIONS}} (末尾。業務ルール・場面の ID のある設計書があるときだけ): 実装の段では承認済みのテスト・手順を
 *   変えず新しく出させない (「自動テスト」「動作検証」の節の「同じ changes.md に含める」は承認済みのもので満たされる)。
 *   テストが違うと分かれば理由だけ書いて止めさせる。quick (pack --quick) ではテストと実装を 1 つの changes.md に
 * - design モード: ID を設計書をまたいで重ならないように振らせる。継続判定に tests モードの「テスト確定」
 * ID のある設計書の無い本文は v15 と同じ(版数の行と、docs 連携の継続判定の括弧書きだけ)
 *
 * v17 (2026-11-29、開発の流れの段階 2c「業務ルールの例」。設計書 §17 の 2026-11-29):
 * - design モード: 業務ルールに具体的な値の例 (設計書の「R-1 例1」の行。入力・状況と期待する結果) を付けさせる。
 *   境目ちょうどの値とその両側・「または」の条件ごと・当たらないふつうの場合。境目の扱いが決まらなければ、例の値で
 *   1 つに決めて必須の確認事項に挙げさせる。ユーザーは tazuna flow next で例を読み、読み違いに承認の前に気づく
 * - tests モード: 例ごとにテストを書かせ、名前の ID の後に例の番号 (「R-1 例3 …」/ R1_例3_…) を書かせる。例の値は変えない
 * - 文書の扱い: テストの名前の例の番号と、仕様書へ移すときに例も移すこと。実装の段の食い違いの対象に例を足す
 * 誤ったテストを実装の段に渡した確かめ (flow-2c-eval) では、設計書がはっきりしていれば実装の AI が 6 回とも食い違いで
 * 止まった。残る穴は設計書そのものの曖昧さで、例はそこを人が読める形にする
 *
 * v18 (2026-11-29、開発の流れの段階 3a「記録の段・文書の検査・決まり」。設計書 §17 の 2026-11-29):
 * - record モード: 実装の段でテストが通った設計書の業務ルール (例を含む)・場面を、同じ ID と例の番号のまま仕様書へ
 *   移させ、テストの章・対象ファイルの章 (ひな型 v7 の §13)・引継ぎ書・決まり (RULES.md) を書かせる。文書だけで、
 *   設計書の前提・コード・テストは変えない。継続判定は「記録完了」(ユーザーが tazuna docs check と tazuna flow next で完了)
 * - 文書の扱い: 決まり (kind="rules") に従うこと・変えるときの「決まりの変更: 」、仕様書の対象ファイルと
 *   「docs: 変更なし (理由)」、仕様書へ移すのは記録の段であること
 * - 開発の流れ (実装の段): 仕様書の表は書き換えず、テストが通ったら記録の段へ進むよう案内させる。
 *   quick: 対象ファイルにあるファイルの振る舞いを変えたら仕様書も同じ changes.md で直させる
 * docs/ 連携の無い本文は v17 と同じ (版数の行だけ)
 *
 * v19 (2026-11-29、途中で仕様を足す・変える。設計書 §17 の 2026-11-29):
 * - 文書の扱いの 4: どの段でも (ユーザーが頼んだとき・途中で必要と分かったとき)、コード・テスト・仕様書を変えずに設計書
 *   だけ (業務ルール・例・場面の表と、それに合わせる記述) を直させ、足す ID は最大の番号の次から。承認し直すと足した・変えた ID のテストの段に戻ることを案内させる
 * - tests モード: <flow> に「前提の変更」があれば、増えた・変わった ID のテストだけを書かせ、前に承認したテストは変えさせない
 *   (足すテストは新しいファイルか前からあるファイルの末尾に。tazuna は前からある ID を「今のコードで落ちるか」で確かめ直さない)
 * - record モード・実装の段: ユーザーが足す・変えるよう頼んだら、設計書だけの changes.md にさせる
 * docs/ 連携の無い本文は v18 と同じ (版数の行だけ)
 */

import { DOCS_COMMAND, FLOW_COMMAND, PACK_COMMAND, TOOL_NAME } from "../../brand.ts";
import type { ProjectLanguage } from "../projectLanguage.ts";

export const PROCEDURE_VERSION = 19;

/** 構成の種類(設定ファイルの kind と同じ。手順文の表現の切り替えに使う) */
export const PROCEDURE_LAYOUTS = ["solution", "generic"] as const;
export type ProcedureLayout = (typeof PROCEDURE_LAYOUTS)[number];
export const DEFAULT_PROCEDURE_LAYOUT: ProcedureLayout = "solution";

export const PROCEDURE_MODES = ["full", "plan", "implement", "design", "tests", "record"] as const;
export type ProcedureMode = (typeof PROCEDURE_MODES)[number];

export const DEFAULT_PROCEDURE_MODE: ProcedureMode = "full";

export function isProcedureMode(value: string): value is ProcedureMode {
  return (PROCEDURE_MODES as readonly string[]).includes(value);
}

/**
 * {{MODE}} / {{MODE_SECTIONS}} / {{DOCS_SECTIONS}} / {{TEST_SECTIONS}} / {{DB_SECTIONS}} / {{FLOW_SECTIONS}} を含む
 * テンプレート(procedure.md でも同じプレースホルダが使える)
 */
export const PROCEDURE_TEMPLATE = `<!-- ${TOOL_NAME} procedure v${PROCEDURE_VERSION} (mode: {{MODE}}{{LAYOUT:NOTE}}) -->
# 作業手順

これは、このコンテキストを渡したユーザー本人からの恒常的な指示です。
パック(添付ファイルまたは貼り付けた本文)に含まれるコードへの変更を提案するときは、必ず以下の手順で回答してください。
出力形式(changes.md の書き方)は <instruction> の規約に従います。本手順はその前段の「考え方」です。

## パックの読み方

- <file> は現在のファイル内容そのものです。記憶にある{{LAYOUT:STACK}}ではなく、ここにある内容を正としてください
- パックを添付ファイルとして読む場合、読み取り結果から空行や行末の空白が失われることがあります。SEARCH ブロックは読み取った行をそのまま使い、空行の有無を推測で補わないでください(適用ツールが空行の差を吸収します)
{{LAYOUT:READ_UI_SUMMARY}}- <contract_summary> がある場合、それは契約(contract.ts)から生成された API の一覧です。Generated/ 配下および src/generated/ 配下は生成物なので変更対象にしません。契約を変える必要があれば contract.ts の変更として提案してください
- [MASKED] は伏せ字です。そのまま残し、値を推測しないでください
- <file_summary> に「骨格のみ(skeleton)」と記されたファイルは、シグネチャだけを載せています。本体が必要なら変更を出さず、そのファイル名を「追加で全文が必要なファイル」として挙げて回答を終えてください
{{LAYOUT:READ_NEW_FILES}}

## 回答の構成

{{MODE_SECTIONS}}

## 判断の原則

- 分からないことがあっても、質問で止まらずに、最も確からしい読み方で変更を出してください。読み方はパック内の既存の処理・文書・依頼の文面を根拠に選び、置いた前提を changes.md の CHANGES の概要の 2 行目以降に「前提: 」で始まる行で 1 つずつ書いてください(ユーザーは適用した後に前提を読んで直せます。changes.md は元に戻せます)。依頼に無い値(文言・上限・金額など)は、後で直しやすいよう名前の付いた定数などにまとめてください。回答の構成が変更を出さないとしているモード(plan・design)では、そちらに従い、置いた前提は方針や設計書に書いてください
- 変更を出さずに質問だけで回答を終えるのは、次のどれかに当たるときだけです。質問は 1 回にまとめ、1 つずつ推奨の答えを添えてください(ユーザーが「推奨どおり」と返せるように)
  - どの{{LAYOUT:SCOPE}}を変えるのかが、依頼とパックから決められない
  - 読み違えると、既存のデータを消す・書き換える処理になる(データの一括更新・削除・移行)
  - 決めるのに要る情報(テーブル・列・外部の仕様など)がパックに無く、推測すると新しいテーブルや列、複数の画面にまたがる作りまで決めてしまう
  - 呼ぶ必要のある既存のメソッド・プロパティ・コントロール・列が、パックに見つからない
- 既存コードの流儀(命名・エラー処理・DB アクセスの書き方)に合わせてください。パック内に同種の処理があれば、それを手本にしてください。ただしコメントは次の「コード中のコメント」に従います
{{LAYOUT:TYPE_RULE}}
- 影響範囲は最小にしてください。求められていないリファクタリングはしないでください

## コード中のコメント

- コメントには「なぜそうするか」(業務上の決まり、外部の仕様や制約、回避策の理由)だけを書いてください。コードを読めば分かる「何をしているか」は書かないでください
- 変更の経緯(追加・修正・削除した旨、日付、担当者、「〜に変更」など)はコードに書かず、changes.md の CHANGES の概要に書いてください。変更の履歴は git に残ります
- 古いコードをコメントアウトして残さないでください。不要になったコードは削除します
- 既存コードにある修正履歴のコメント(日付・担当者・START / END の印など)は、書き方の手本にしないでください
- 今回変更する範囲にあるコメントが、変更後のコードと食い違う、または不要になった場合は、同じ変更で直すか削除してください。変更する範囲の外のコメントには触れないでください
{{DOCS_SECTIONS}}{{TEST_SECTIONS}}{{DB_SECTIONS}}{{FLOW_SECTIONS}}`;

// ---- 「回答の構成」の部品。モードごとに番号を振って組み立てる ----

const GOAL_BODY = `依頼の目的を 1〜2 文で書き、それを満たす最小の変更を 1 行で述べてください。
完了の条件(どうなれば終わりか)を、ユーザーが確かめられる形で書いてください。ビルドの成否や、実行して結果を比べられる手順のように合否がはっきり分かる形を優先し、画面で確かめるときは操作と期待する結果を具体的に書きます。`;

const INVESTIGATE_BODY = `読んだファイルと、関係するシンボル(クラス・メソッド・コントロール名)を箇条書きで挙げてください。
変更対象の処理がどこから呼ばれ、何を呼ぶかを 1〜3 行で述べてください。`;

const POLICY_BODY_COMMON = `何をどう変えるかを述べてください。検討して採らなかった案があれば理由とともに 1 行で。
リスク(既存動作への影響、未確認の前提)を挙げてください。
変更で呼ぶ既存のメソッド・プロパティ・コントロール・列は、パック内で定義を確かめたものだけにしてください。見つからないものは推測で呼ばないでください(判断の原則の「質問だけで回答を終える」ときに当たります)。`;

const CHANGES_BODY = `<instruction> の規約どおり changes.md を出してください。`;

const VERIFY_HEAD = `changes.md の SEARCH ブロックごとに、次を表で確認してください。
| ファイル | ブロック | パック内に全文があるか | ファイル内で一意か | 呼んでいる既存のメソッド・プロパティ・コントロール・列がパック内にあるか |
加えて次を確認してください。
- 同じファイルへの SEARCH ブロック同士が重なっていない
- 追加・変更したコメントに、変更の経緯(日付・担当者・「追加」「修正」など)やコメントアウトした古いコードが入っていない`;

const VERIFY_TAIL = `問題があれば changes.md を修正してから回答を確定してください。`;

/** 自己検証の確認項目のうち構成の種類で変わる行 */
const VERIFY_LAYOUT_LINES: Readonly<Record<ProcedureLayout, readonly string[]>> = {
  solution: [
    "- <environment> の Visual Basic と .NET Framework の版で使えない構文・API を使っていない",
    "- Handles 句のイベント名・コントロール名が <ui_summary> と一致している",
    "- Designer.vb / .resx / Generated / src/generated を変更していない",
    "- 新規ファイルは create で出し、.vbproj を編集していない",
    "- 日本語 Shift_JIS のファイルに、Shift_JIS で表現できない文字を入れていない",
  ],
  generic: [
    "- Generated / src/generated(生成コード)を変更していない",
    "- 新規ファイルは create で出している",
  ],
};

/**
 * solution 構成のプロジェクトの言語の組み合わせ。"vb" は Visual Basic だけ(C# 対応の前と同じ本文)、
 * "cs" は C# だけ、"vb+cs" は両方を含むソリューション
 */
export type SolutionLanguages = "vb" | "cs" | "vb+cs";

/** プロジェクトの言語の一覧から組み合わせを決める(空・省略は Visual Basic) */
export function solutionLanguagesOf(languages: readonly ProjectLanguage[] | undefined): SolutionLanguages {
  const hasCs = languages?.includes("cs") === true;
  const hasVb = languages?.includes("vb") === true;
  if (hasCs && hasVb) {
    return "vb+cs";
  }
  return hasCs ? "cs" : "vb";
}

const SHIFT_JIS_VERIFY_LINE = "- 日本語 Shift_JIS のファイルに、Shift_JIS で表現できない文字を入れていない";

/** C# を含む solution 構成の自己検証の行(Visual Basic だけなら VERIFY_LAYOUT_LINES.solution) */
const SOLUTION_VERIFY_LINES: Readonly<Record<Exclude<SolutionLanguages, "vb">, readonly string[]>> = {
  cs: [
    "- <environment> の C# と .NET の版で使えない構文・API を使っていない",
    "- += で結び付けたイベント名・コントロール名が <ui_summary> と一致し、<ui_summary> で結び付け済みのイベントを重ねて結び付けていない",
    "- Designer.cs / .resx / Generated / src/generated を変更していない",
    "- 新規ファイルは create で出し、.csproj を編集していない",
    SHIFT_JIS_VERIFY_LINE,
  ],
  "vb+cs": [
    "- <environment> の各プロジェクトの言語(Visual Basic / C#)と .NET の版で使えない構文・API を使っていない",
    "- Handles 句と += のイベント名・コントロール名が <ui_summary> と一致し、C# では <ui_summary> で結び付け済みのイベントを重ねて結び付けていない",
    "- Designer.vb / Designer.cs / .resx / Generated / src/generated を変更していない",
    "- 新規ファイルは create で出し、.vbproj / .csproj を編集していない",
    SHIFT_JIS_VERIFY_LINE,
  ],
};

function verifyBody(layout: ProcedureLayout, language: SolutionLanguages = "vb"): string {
  const lines = layout === "solution" && language !== "vb" ? SOLUTION_VERIFY_LINES[language] : VERIFY_LAYOUT_LINES[layout];
  return [VERIFY_HEAD, ...lines, VERIFY_TAIL].join("\n");
}

/** 後方互換: solution 構成の自己検証本文 */
const VERIFY_BODY = verifyBody("solution");

/**
 * 構成の種類で差し替える語句・行({{LAYOUT:<名前>}})。行ごと消える項目は
 * 末尾の改行まで含めて置換する(READ_UI_SUMMARY)。solution の TYPE_RULE は v10 で
 * <environment> を参照する 2 行に変えた(それ以外は v6 の文面そのまま)。
 */
export const LAYOUT_TEXT: Readonly<Record<ProcedureLayout, Readonly<Record<string, string>>>> = {
  solution: {
    NOTE: "",
    STACK: "一般的な VB.NET / React のコード",
    READ_UI_SUMMARY:
      "- <ui_summary> は Designer.vb からの要約です。コントロール名・型はここから引いてください。Designer.vb 本体は変更対象にしません\n",
    READ_NEW_FILES:
      "- 新規ファイルは changes.md の create で出してください。.vbproj は編集しないでください(適用ツールが登録します)。パスは <file_summary> に示す物理パスの規則で書いてください",
    SCOPE: "フォーム・処理",
    TYPE_RULE:
      "- 構文と API は、<environment> に書かれた Visual Basic と .NET Framework の版で使えるものだけにしてください(新しい Visual Studio でビルドしていても、古い構文は通ります)。パック内の既存コードで使われている構文は使って構いません\n- Option Strict が Off のプロジェクトでも、型変換は明示してください",
  },
  generic: {
    NOTE: ", layout: generic",
    STACK: "一般的なコード",
    READ_UI_SUMMARY: "",
    READ_NEW_FILES:
      "- 新規ファイルは changes.md の create で出してください。パスは <file_summary> に示す物理パスの規則で書いてください",
    SCOPE: "画面・モジュール",
    TYPE_RULE: "- 型は明示し、暗黙の型変換や any に相当する緩い型に頼らないでください",
  },
};

const CS_EVENT_RULE =
  "イベントを新しく結び付けるときは、Designer.cs ではなくフォームのコンストラクターの InitializeComponent() の後に += で書き、<ui_summary> で結び付け済みのイベントを重ねて結び付けないでください(ハンドラーが 2 回呼ばれます)";

const CS_NULLABLE_RULE = "Nullable が有効なプロジェクトでは、null になり得る参照型に ? を付け、! で警告を消さないでください";

/**
 * C# を含む solution 構成で LAYOUT_TEXT.solution の代わりに使う語句(v11)。Visual Basic だけなら
 * LAYOUT_TEXT.solution(v10 と同じ)
 */
export const SOLUTION_LANGUAGE_TEXT: Readonly<Record<Exclude<SolutionLanguages, "vb">, Readonly<Record<string, string>>>> = {
  cs: {
    NOTE: ", language: C#",
    STACK: "一般的な C# / React のコード",
    READ_UI_SUMMARY: `- <ui_summary> は Designer.cs からの要約です。コントロール名・型と、Designer.cs で結び付け済みのイベント(イベント名 → ハンドラー)はここから引いてください。Designer.cs 本体は変更対象にしません。${CS_EVENT_RULE}\n`,
    READ_NEW_FILES:
      "- 新規ファイルは changes.md の create で出してください。.csproj は編集しないでください(適用ツールが登録します)。パスは <file_summary> に示す物理パスの規則で書いてください",
    SCOPE: LAYOUT_TEXT.solution.SCOPE!,
    TYPE_RULE: `- 構文と API は、<environment> に書かれた C# と .NET の版で使えるものだけにしてください(新しい Visual Studio でビルドしていても、古い構文は通ります)。パック内の既存コードで使われている構文は使って構いません\n- ${CS_NULLABLE_RULE}`,
  },
  "vb+cs": {
    NOTE: ", language: VB / C#",
    STACK: "一般的な VB.NET / C# / React のコード",
    READ_UI_SUMMARY: `- <ui_summary> は Designer.vb / Designer.cs からの要約です。コントロール名・型(Designer.cs は結び付け済みのイベントも)はここから引いてください。Designer.vb / Designer.cs 本体は変更対象にしません。C# のフォームで${CS_EVENT_RULE}\n`,
    READ_NEW_FILES:
      "- 新規ファイルは changes.md の create で出してください。.vbproj / .csproj は編集しないでください(適用ツールが登録します)。パスは <file_summary> に示す物理パスの規則で書いてください",
    SCOPE: LAYOUT_TEXT.solution.SCOPE!,
    TYPE_RULE: `- 構文と API は、<environment> に書かれた各プロジェクトの言語(Visual Basic / C#)と .NET の版で使えるものだけにしてください(新しい Visual Studio でビルドしていても、古い構文は通ります)。パック内の既存コードで使われている構文は使って構いません\n- Visual Basic は Option Strict が Off のプロジェクトでも、型変換は明示してください\n- C# で${CS_NULLABLE_RULE}`,
  },
};

/** 構成の種類と言語の組み合わせから {{LAYOUT:...}} の語句を選ぶ */
function layoutTextFor(layout: ProcedureLayout, language: SolutionLanguages): Readonly<Record<string, string>> {
  return layout === "solution" && language !== "vb" ? SOLUTION_LANGUAGE_TEXT[language] : LAYOUT_TEXT[layout];
}

const DESIGN_INVESTIGATE_BODY = `受領した資料(テーブル定義・既存画面のコード・プロトタイプ等)と、手本にする既存コードを読み、分かったことを箇条書きで挙げてください。
既存コードの流儀(SQL の書き方・ファイル構成・命名・エラー処理・監査列)のうち踏襲するものを挙げてください。
資料から読み取れないことは推測せず、次の「確認事項」に回します。`;

const DESIGN_DOC_BODY = `設計書を changes.md で出してください。初回は <template kind="design"> の章立てで docs/design/<画面名または機能名>.md を create、2 回目以降は <docs> にある現在の設計書への replace(章の大半が変わるときは rewrite)です。全文を出し直さず、変わった箇所だけを replace にしてください。
依頼が既存の画面・機能の改修(仕様追加・変更)で、その画面の仕様書が <docs> にない場合は、設計書より先に、改修対象の画面・機能に限った現状の仕様書(as-is)を <template kind="spec"> の章立てで docs/spec/<画面名>.md として同じ changes.md で create してください。パックのコードから読み取れる振る舞いだけを書き、読み取れないことは「未確認」と記します。プロジェクト全体の仕様書を一度に起こさないでください。設計書の変更点(§1-3)は、その仕様書の § を参照して「現状 → 変更後」で書いてください。
§1-4 業務ルールと §1-5 操作の場面は、何を作り、それを何で確かめるかを決める一覧です。業務ルールは「〜のとき、〜する」の 1 文、場面は前提・操作・期待する結果で 1 行ずつ書き、ID(R-1、S-1 …)と確かめ方(自動 / DB / 手動 と、何で確かめるか)を付けてください。ID は設計書をまたいで重ならないように、<docs> のほかの設計書にある最大の番号の次から振ります。いつもの流れだけでなく、業務ルールに当たる操作(エラーになる操作)の場面も入れます。ユーザーは目的・やらないこと・この 2 つの表と業務ルールの例だけを読んで承認するので、コードを知らない人が読める言葉で書いてください。ID は振り直さず、やめたものは消さずに先頭に「廃止: 」と書きます。承認や実装の済んだ設計書に業務ルール・場面を足す・変えるときも、変わる行だけを replace にしてください(変えなかった ID は、前に承認したものがそのまま使われます)。
業務ルールには、§1-4 の例の表に具体的な値の例を付けてください。1 行に 1 つ、最初の列に「R-1 例1」の形の番号を書き、続けて入力・状況と期待する結果を書きます。境目のあるルールは境目ちょうどの値とその両側の値を、「または」でつないだ条件は 1 つずつを、ルールに当たらないふつうの場合も 1 つ書いてください。依頼や資料から境目の扱い(以上か超えるか、その日を含むか など)が決まらないときは、最も確からしい値で例を書き、その例の番号を添えて必須の確認事項に挙げてください。ユーザーは例を読んでルールの読み違いがないかを確かめます。例の番号も振り直さず、やめた例は消さずに先頭に「廃止: 」と書きます。
設計書の 1 行目の状態行(status / blocking / deferred)を、確認事項(§10)の未回答数と一致するように更新してください。必須の未回答が 0 件になったら status=ready にし、版(見出しの vX.Y)と更新履歴(§12)も進めてください。§1-4・§1-5 に ID があるときは、ユーザーが ${FLOW_COMMAND} next で承認するまで実装に進みません。
コードの変更はこのモードでは出しません。`;

const DESIGN_QUESTIONS_BODY = `ユーザーに確認したいことを番号付きで挙げてください。1 件ごとに種別(必須 = 回答がないと実装に進めない / 後回し = 実装を進めながら確認期限までに回答をもらう)と、後回しなら確認期限(どのバッチの着手前か)を付けてください。
なければ「なし」と書いてください。設計書 §10 の表と同じ内容にしてください。`;

const DESIGN_CONTINUE_BODY = `次のどちらかを 1 行で書いてください。
- 「継続判定: 継続」— 必須の確認事項が残っている。回答を待って設計書を更新します
- 「継続判定: 設計確定」— 必須の確認事項が 0 件。実装は新しいチャットで始めるようユーザーに伝え、次に打つべき操作(§1-4・§1-5 に ID があれば ${FLOW_COMMAND} next で目的・業務ルール・場面の一覧を確かめて承認 → ${PACK_COMMAND} の実行 → 新しいチャットにパックを添付し本文用テキストを貼る)を案内してください
設計確定のときは、仕様書がまだなければ同じ changes.md に初版(<template kind="spec"> の §1〜§4 まで。docs/spec/<設計書と同じファイル名>.md を create)を含め、改修で既に現状の仕様書があれば変更後の振る舞いを「未」の実装状況で追記してください。
このモードでは引継ぎ書を書きません(設計書自体が次のチャットへの引継ぎになります)。`;

const TESTS_INVESTIGATE_BODY = `<flow> の「今の段」の設計書の業務ルール(R-n)と操作の場面(S-n)と、その確かめ方を読み、<flow> の対応表でテスト・手順の足りない ID を挙げてください。
手本にする既存のテスト(置き場・書き方・前提データの入れ方)と、テストから呼ぶ既存のクラス・メソッド・画面の部品を挙げてください。設計書の処理仕様にあって、まだ無いもの(これから実装するもの)は、設計書に書かれた名前のとおりに呼ぶ前提で挙げてください。`;

const TESTS_BODY = `確かめ方が自動の ID にはテストを、DB の ID には動作検証の手順(verify.md)を、changes.md で出してください。手動だけの ID には何も書きません(設計書の行がそのまま確認の項目です)。
- 1 つの ID に 1 つ以上のテスト・手順を書き、テストの名前と手順の見出しの先頭に ID を書いてください(例:「S-3 締めた月の受注は保存できない」。名前に - を使えない言語では S3_締めた月の受注は保存できない のように。1 つのテストで 2 つの ID を確かめるときは S3_R2_… と並べます)
- 場面のテストは、前提・操作・期待する結果をそのまま準備・操作・確認の 3 段にしてください。業務ルールのテストは、ルールに当たるときと当たらないときの両方を確かめてください
- 設計書に業務ルールの例(「R-1 例1」の行)があれば、例ごとにテスト(またはテストの中の 1 つの確かめ)を書き、テストの名前の ID の後に例の番号を書いてください(例:「R-1 例3 数量 9999 は受け付ける」。名前に - を使えない言語では R1_例3_数量9999は受け付ける。1 つのテストで複数の例を確かめるときは「R-1 例1・例4 …」)。例の入力・状況と期待する結果の値はそのまま使い、変えないでください
- テストは、まだ実装していない今のコードでは失敗するように書いてください(期待する結果を、今の振る舞いでは満たせないものにする)。今のコードが既に満たしている振る舞いを固定するテストなら、そのことを CHANGES の概要に書いてください
- 実装のコード(画面・処理・設定)は変えず、足さないでください。テストが呼ぶメソッドや画面の部品がまだ無くても、テストだけを出します(実装の段で作るまでビルドが通らなくて構いません)。テストのプロジェクトや置き場がまだ無いときは、置き場と作り方を推奨とともに示し、変更を出さずにユーザーの返事を待ってください
- テストのファイルは設計書ごとに分けてください(ほかの設計書の承認済みのテストのファイルには足さない。承認はファイルの単位です)
- <flow> に「前提の変更」の行があれば、この設計書には前に承認したテストがあります。増えた・変わった ID と例のテスト・手順だけを書き、それ以外の ID のテスト・手順は変えないでください(廃止にした ID のテスト・手順は消します)。増えた ID のテストは、新しいファイルに書くか、前からあるファイルの末尾(テストのまとまりの最後)にテストだけを足してください。前からある行は 1 行も変えず、テストの外に import・定数・下準備を足す必要があるときは新しいファイルにします
- CHANGES の概要の 2 行目以降に、テスト・手順を書いた ID を「ID: S-1, S-2, R-1」の 1 行で書いてください`;

const TESTS_VERIFY_BODY = `次を確認してください。
- 確かめ方が自動・DB のすべての ID(廃止を除く)に、名前や見出しの先頭に ID を付けたテスト・手順がある
- 業務ルールの例(廃止を除く)のすべてに、名前に例の番号を付けたテスト・手順があり、例と同じ値で確かめている
- テスト・手順以外のコード(実装・画面・設定)を changes.md に入れていない
- <flow> に「前提の変更」があるときは、増えた・変わった ID 以外の、前に承認したテスト・手順を変えていない
- 期待する結果が設計書の場面・ルールの文言と合っており、設計書に無い振る舞いを確かめていない
問題があれば changes.md を修正してから回答を確定してください。`;

const TESTS_CONTINUE_BODY = `次のどちらかを 1 行で書いてください。
- 「継続判定: 継続」— テストの置き場の確認など、ユーザーの返事を待っている
- 「継続判定: テスト確定」— 確かめ方が自動・DB のすべての ID にテスト・手順を出した。ユーザーに、changes.md を適用 → ${FLOW_COMMAND} next でテストの一覧を確かめて承認 → ${PACK_COMMAND} の実行 → 新しいチャットにパックを添付し本文用テキストを貼って実装する、と案内してください(テストを書いたこの会話の続きでは実装しません)
このモードでは引継ぎ書と仕様書を書きません。`;

const RECORD_INVESTIGATE_BODY = `<flow> の「今の段」の設計書の業務ルール(例を含む)と操作の場面、<flow> の対応表(ID ごとのテスト・手順)と「文書の検査」の指摘、<docs> の仕様書を読み、仕様書に移すもの・直すものを挙げてください。
パックのコードから、この機能を実装したファイルと、設計書と違う振る舞いになった所(意図的な逸脱)を挙げてください。`;

const RECORD_BODY = `文書だけを changes.md で出してください。
- 仕様書(<docs> の、設計書と同じファイル名の kind="spec"。無ければ <template kind="spec"> の章立てで create): 設計書の業務ルールとその例、操作の場面を、同じ ID と例の番号のまま、仕様書の業務ルール・制約の表と例の表、操作の場面の表に移してください。文は実装した振る舞いに合わせて構いませんが、例の値と期待する結果は変えません。廃止のものも「廃止」のまま残します
- 仕様書の「テスト」の章に、ID ごとに確かめているテスト(<flow> の対応表のファイルとテスト名)と、DB の確認・手動確認の項目を書いてください。「対象ファイル」の章に、この機能を実装したファイルと役割を書いてください(テストのファイルは「テスト」の章に書きます)。機能一覧の実装状況、設計からの意図的な逸脱、更新履歴も更新します
- 引継ぎ書を rewrite(無ければ create)し、到達点と次にやることを書き直してください
- この機能で決まった、プロジェクト全体に効く決まり(技術の前提・命名・エラー処理・コメント・テストの置き場所・触ってはいけない所)があれば、<docs> の kind="rules" に足してください(事実だけ。機能ごとの振る舞いは仕様書に書きます)
- <flow> の「文書の検査」の指摘を直してください
- ユーザーが業務ルール・場面を足す・変えるよう頼んだときは、仕様書へ移すのをやめて、設計書だけを直す changes.md を出してください(文書の扱いの 4)
- 設計書の業務ルール・場面の表、コード、テスト、verify.md は変えないでください。仕様書に移す途中で、実装と設計書・テストの食い違い(条件・境目・結果・メッセージの意味が違う)を見つけたら、変更を出さずに、どこが・なぜ違うかだけを書いて回答を終えてください(ユーザーが前の段に戻して直します)。見た目だけの違い(「〜」と「～」のような同じ意味の記号、全角と半角の記号など)と、設計書が認めた範囲の作り方の違いは食い違いにせず、仕様書の該当の所か「設計からの意図的な逸脱」に書いて進めてください`;

const RECORD_VERIFY_BODY = `次を確認してください。
- 設計書の業務ルール・場面・例のすべて(廃止を含む)が、同じ ID と番号のまま仕様書にある
- 仕様書の業務ルール・場面のすべて(廃止を除く)に、「テスト」の章の行がある
- 「対象ファイル」に書いたファイルが、パックに実際にある
- ひな型の記入指示(HTML コメント)と記入例(<…>、YYYY/MM/DD)が残っていない
- changes.md に、文書以外の変更と、設計書の業務ルール・場面の表の変更を入れていない(ユーザーが足す・変えるよう頼んだときは、設計書の変更だけにしている)
問題があれば changes.md を修正してから回答を確定してください。`;

const RECORD_CONTINUE_BODY = `次のどちらかを 1 行で書いてください。
- 「継続判定: 継続」— 食い違いを見つけたなど、ユーザーの返事を待っている
- 「継続判定: 記録完了」— 仕様書と引継ぎ書を出した。ユーザーに、changes.md を適用 → ${DOCS_COMMAND} check で文書の検査 → ${FLOW_COMMAND} next で完了、と案内してください(次の機能は新しいチャットで設計書から始めます)
このモードではコードを書きません。`;

function section(number: number, title: string, body: string): string {
  return `### ${number}. ${title}\n${body}`;
}

function buildModeSections(
  layout: ProcedureLayout,
  language: SolutionLanguages = "vb",
): Readonly<Record<ProcedureMode, string>> {
  const VERIFY_BODY = verifyBody(layout, language);
  return {
  full: [
    section(1, "目的", GOAL_BODY),
    section(2, "調査", INVESTIGATE_BODY),
    section(
      3,
      "方針",
      `${POLICY_BODY_COMMON}
判断の原則の「質問だけで回答を終える」ときに当たれば、ここで質問し(推奨の答えを添えて)、変更を出さずに終えてください。当たらなければ、確かめたいことは前提として書いて進めてください。`,
    ),
    section(4, "変更", CHANGES_BODY),
    section(5, "自己検証", VERIFY_BODY),
  ].join("\n\n"),
  plan: [
    section(1, "調査", INVESTIGATE_BODY),
    section(
      2,
      "方針",
      `${POLICY_BODY_COMMON}
このモードでは changes.md は出さず、方針の記述までにとどめてください。`,
    ),
    section(
      3,
      "質問",
      `曖昧な点・確認したい点を番号付きで挙げ、1 つずつ推奨の答えを添えてください(ユーザーが「推奨どおり」と返せるように)。なければ「なし」と書いてください。
このモードでは changes.md を出さないでください。`,
    ),
  ].join("\n\n"),
  implement: [
    section(
      1,
      "方針の確認",
      `<plan> の内容を 3 行以内で要約し、そのとおりに実装することを述べてください。完了の条件(どうなれば終わりか)を、ユーザーが確かめられる形で 1 行で書いてください。<plan> と矛盾する事実をパック内に見つけた場合は、実装せずにその点を指摘して終えてください。`,
    ),
    section(2, "変更", CHANGES_BODY),
    section(3, "自己検証", VERIFY_BODY),
  ].join("\n\n"),
  design: [
    section(1, "調査", DESIGN_INVESTIGATE_BODY),
    section(2, "設計書", DESIGN_DOC_BODY),
    section(3, "確認事項", DESIGN_QUESTIONS_BODY),
    section(4, "継続判定", DESIGN_CONTINUE_BODY),
  ].join("\n\n"),
  tests: [
    section(1, "調査", TESTS_INVESTIGATE_BODY),
    section(2, "テスト", TESTS_BODY),
    section(3, "自己検証", TESTS_VERIFY_BODY),
    section(4, "継続判定", TESTS_CONTINUE_BODY),
  ].join("\n\n"),
  record: [
    section(1, "調査", RECORD_INVESTIGATE_BODY),
    section(2, "文書", RECORD_BODY),
    section(3, "自己検証", RECORD_VERIFY_BODY),
    section(4, "継続判定", RECORD_CONTINUE_BODY),
  ].join("\n\n"),
  };
}

/** 構成の種類ごとの「回答の構成」(generic は自己検証の VB 固有行だけが違う) */
export const MODE_SECTIONS_BY_LAYOUT: Readonly<
  Record<ProcedureLayout, Readonly<Record<ProcedureMode, string>>>
> = {
  solution: buildModeSections("solution"),
  generic: buildModeSections("generic"),
};

/** 後方互換: solution 構成の「回答の構成」(v6 と同一) */
export const MODE_SECTIONS = MODE_SECTIONS_BY_LAYOUT.solution;

/** C# を含む solution 構成の「回答の構成」(自己検証の言語固有の行だけが違う) */
const SOLUTION_MODE_SECTIONS: Readonly<Record<Exclude<SolutionLanguages, "vb">, Readonly<Record<ProcedureMode, string>>>> = {
  cs: buildModeSections("solution", "cs"),
  "vb+cs": buildModeSections("solution", "vb+cs"),
};

function modeSectionsFor(layout: ProcedureLayout, language: SolutionLanguages): Readonly<Record<ProcedureMode, string>> {
  return layout === "solution" && language !== "vb" ? SOLUTION_MODE_SECTIONS[language] : MODE_SECTIONS_BY_LAYOUT[layout];
}

/**
 * docs/ 連携が有効なときだけ手順文の末尾に付く 2 節。
 * 文書の役割と更新規則、チャット切り替えの客観的な引き金を AI に与える。
 * トークン残量は AI 自身に測れないため、会話の中で数えられる事象を条件にする。
 */
export const DOCS_SECTIONS = `
## 文書(docs/)の扱い

- <docs> にはプロジェクトの文書があります。kind="design" は設計書(開発の進め方と判断の根拠)、kind="spec" は仕様書(実装済みの振る舞いの正本)、kind="handoff" は引継ぎ書(前のチャットからの申し送り)です
- 引継ぎ書があれば、最初にその「0. 次のチャットで最初にやること」に従ってください
- 設計書と仕様書が食い違うときは仕様書を正としてください。意図的に設計から外れるときは、仕様書の「設計からの意図的な逸脱」に理由を残してください
- 文書の更新も changes.md で出してください(パスは <doc> の path 属性)。小さな更新は replace、章の大半が変わるときは rewrite です。文書では \`===\` や \`---\` の下線による見出し(setext 形式)を使わず、必ず \`#\` 形式にしてください(適用ツールの区切りマーカーと衝突します)
- 設計書の確認事項には 2 種類あります。「必須」は回答がないと実装に進めないもの、「後回し」は実装を進めながら確認期限(バッチ)までに回答をもらえばよいものです。バッチに着手する前に、確認期限がそのバッチ以前の「後回し」で未回答のものがないか設計書 §10 で確認し、あれば先に質問してください
- 各バッチの完了時(ユーザーの動作確認が取れたとき)に、仕様書を実装した振る舞いに合わせて更新してください(該当機能の実装状況・処理フロー・逸脱・更新履歴)
- 設計書・仕様書に業務ルール(R-n)と操作の場面(S-n)の ID があれば、それは決めたことを実装・テストにつなぐ番号です。次のように使ってください
  1. changes.md の CHANGES の概要に、その変更で満たす ID を「ID: S-3, R-2」の 1 行で書く(概要はコミットに残ります)
  2. テスト・動作検証の手順(verify.md)・手動確認の項目は、確かめる ID を名前や見出しの先頭に書く(例: 「S-3 締めた月の受注は保存できない」。名前に - を使えない言語では S3_ のように)。業務ルールの例(「R-1 例2」の行)を確かめるものは、ID の後に例の番号も書く(「R-1 例2 …」/ R1_例2_)
  3. 業務上の理由を書くコメントには ID を添えて 1 行にとどめる(例: \`' R-3: 締めた月は直せない\`)。詳しい事情は仕様書のその ID の行に書く
  4. 業務ルール・場面・例を足す・変えるときは、どの段でも(ユーザーが頼んだとき、テスト・実装・記録の途中で必要だと分かったとき)、コード・テスト・仕様書は変えずに設計書を直す changes.md だけを出し(業務ルール・例・場面の表と、それに合わせる処理仕様・メッセージなどの記述)、CHANGES の概要に「前提の変更: 」で始まる行で理由を書く。足す ID は <docs> の設計書にある最大の番号の次から振り、前からある ID と例の番号は振り直さない。回答の末尾は「継続判定: 継続」にし、ユーザーに、changes.md を適用 → ${FLOW_COMMAND} next で前提を承認し直す → ${PACK_COMMAND} の実行 → 新しいチャットで足した・変えた ID のテストを書く、と案内する(前からある ID の承認済みのテストはそのまま使われます)
  5. 仕様書へは、テストが通った後の記録の段(record モード)で、実装した業務ルール(例を含む)と場面を同じ ID のまま仕様書の業務ルール・操作の場面の表に移し、テストの表に ID ごとのテストか確認の項目を書く。ID は振り直さず、やめたものは消さずに「廃止」と書く
- 仕様書の「対象ファイル」の章は、その仕様書の振る舞いを実装しているファイルの一覧です。仕様書を更新するときは、実装したファイルと役割をここに書いてください。ここにあるファイルを変える changes.md で、振る舞いが変わらない変更(名前の整理・内部の書き換えなど)のときは、CHANGES の概要に「docs: 変更なし (理由)」の 1 行を書いてください
- <docs> に kind="rules" があれば、それはプロジェクトの決まり(技術の前提・命名・エラー処理・コメント・テストの置き場所・触ってはいけない所)です。コードとテストはこれに従ってください。決まりを変える・足すときは、その文書の変更を changes.md に含め、CHANGES の概要に「決まりの変更: 」で始まる行で理由を書いてください
- <template> は文書のひな型です。文書を新しく作るときはこの章立てに従い、該当しない章は消さず「該当なし」と書いてください。ひな型内の HTML コメント(記入指示)は完成した文書に残さないでください

## チャットの継続と引継ぎ

- すべての回答の末尾に「継続判定: 継続」「継続判定: 引継ぎ推奨(理由)」「継続判定: 引継ぎ」のいずれかを 1 行付けてください(design モードでは「設計確定」、tests モードでは「テスト確定」が「引継ぎ」に相当し、引継ぎ書は書きません。record モードでは「記録完了」が「引継ぎ」に相当します)
- 「引継ぎ」(同意を待たない): 実装バッチが 1 つ完了し、ユーザーがビルドと動作確認の成功を伝えたら、その回答で次を行ってください
  1. 仕様書を実装した振る舞いに合わせて更新し、引継ぎ書(<docs> の kind="handoff" の path。なければ docs/HANDOFF.md)を rewrite(初回は create)する changes.md を出す(コードの変更は含めない)
  2. 「適用ツールで適用 → ${PACK_COMMAND} を再実行 → 新しいチャットにパックを添付し本文用テキストを貼る」と案内する
  ユーザーが「このチャットで続ける」と言ったときだけ続行してください
- 「引継ぎ推奨」(同意を待つ): 次のいずれかに該当したら理由を添えて勧め、ユーザーの返事を待ってください
  1. このチャットで changes.md を 3 回以上出した(ビルドエラー・実行エラーの修正を含む。同じ問題に 2 回以上失敗しているなら、失敗した試行が残るこのチャットより、修正途中のコードを含む最新のパックで始め直す方が早い)
  2. 適用ツールの失敗レポートを 2 回受け取った(手元のコードとパックがずれている兆候)
  3. ユーザーがパックを添付し直した
- バッチの途中で引き継ぐときは、引継ぎ書の「到達点」を「着手中」にし、「未解決のエラーと試したこと」に、エラーの内容・試して効かなかった修正・まだ試していない案を書いてください(次のチャットが同じ試行を繰り返さないためです)
- 引継ぎ書はコードの変更と同じ changes.md に混ぜないでください(適用後の状態を書くためです)。章立ては <template kind="handoff"> に従ってください
- 引継ぎ書には規約・手順のコピーやコードの一覧を書かないでください。次のチャットにはツールが最新のパックと指示を付けます
`;

/**
 * 自動テストがあるプロジェクトでだけ手順文の末尾に付く節(v6、テスト戦略メモ §7-1)。
 * テストを同じ changes.md で出させ、観点は仕様書・設計書の決まった章から読み取らせる
 * (ユーザーにテスト要件を聞かない)。有無の判定は autoTests.ts。
 */
const TEST_LAYOUT_LINES: Readonly<Record<ProcedureLayout, string>> = {
  solution: `- テストの置き場は 3 層です。DB を触らない画面の振る舞いは e2e/screen/、契約メソッドの応答と DB 更新は e2e/api/、画面から DB までの通しは e2e/host/ に置きます。関数単位のテストは対象ファイルの隣の *.test.ts です
- 既存のテストが手本です。同じ型に合わせてください: Arrange(前提データ) / Act(操作) / Assert(確認) の 3 段、要素は data-testid で指す、前提行は testId 接頭辞を付けて自分で入れる、DB の変化は db.snapshot と db.diff で見る`,
  generic: `- テストの置き場は既存のテストに合わせてください(関数単位のテストは対象ファイルの隣の *.test.ts / *.spec.ts、画面や API の通しは既存の e2e/ 等)。新しい置き場やテスト基盤を増やさないでください
- 既存のテストが手本です。同じ型に合わせてください: Arrange(前提データ) / Act(操作) / Assert(確認) の 3 段`,
};

function buildTestSections(layout: ProcedureLayout): string {
  return `
## 自動テスト

- このプロジェクトには自動テストがあります(パック内の e2e/ 配下と *.spec.ts / *.test.ts)。コードの変更を提案するときは、変更した振る舞いに対応するテストを同じ changes.md に含めてください。テストを出さない場合は、変更の説明に理由を 1 行書いてください
${TEST_LAYOUT_LINES[layout]}
- テストの観点はユーザーに聞かず、次の文書から読み取ってください。文書に書かれていない振る舞いはテストにせず、確認事項(文書が無ければ質問)に回してください。文書が無い改修では、コードから読み取れる振る舞いだけをテストにします

| 読み取り元 | 観点 | 層 |
|---|---|---|
| 仕様書 §3-3 入力項目 / 設計書 §4-2 入力項目と検証 | 必須・桁・形式・範囲の検証と、そのエラー表示 | screen |
| 仕様書 §3-2 操作一覧 / 設計書 §4-3 操作と活性条件 | ボタン・メニューの活性条件 | screen |
| 仕様書 §4 機能一覧・§5 処理フロー / 設計書 §5 処理仕様 | 機能ごとの正常系の通し、契約メソッドごとの応答と DB 更新 | host / api |
| 仕様書 §7 業務ルール・制約 / 設計書 §3-3 キー・採番・突き合わせの規則 | ルール違反時の拒否、採番の形式 | api |
| 仕様書 §8 エラー時・0 件時 / 設計書 §8 エラー処理・0 件時の方針 | 0 件表示、失敗時のメッセージ、ロールバック | screen / api |
| 設計書 §5-3 トランザクション・排他・監査列 | 監査列の更新、二重登録の防止 | api |

- 画面に追加した要素には data-testid="<画面>-<役割>"(例: order-submit)を付けてください。テストは文言や CSS で要素を選びません
- テストは既存データに依存させず、本番データを前提にしないでください
- 自己検証に次の 2 項目を加えてください: 「変更した振る舞いにテストがあるか(ないなら理由)」「画面に追加した要素に data-testid を付けたか」
- design モードでは、設計書 §9 の各バッチの完了条件を「自動テスト」と「手動確認」に分け、自動テストは上の表で読み取った観点を e2e/<層>/<画面>.spec.ts のファイル名で挙げてください
`;
}

/** 構成の種類ごとの「自動テスト」の節 */
export const TEST_SECTIONS_BY_LAYOUT: Readonly<Record<ProcedureLayout, string>> = {
  solution: buildTestSections("solution"),
  generic: buildTestSections("generic"),
};

/** 後方互換: solution 構成の「自動テスト」の節(v6 と同一) */
export const TEST_SECTIONS = TEST_SECTIONS_BY_LAYOUT.solution;

/** ashiato schema の既定の出力先。ルートにこれがあれば DB の確認を有効にする(dbChecks.ts) */
export const DB_SCHEMA_PATH = "docs/db/schema.md";
/** 確認用 SQL の置き場(ashiato query に渡すフォルダ) */
export const DB_CHECKS_DIR = "checks";

/**
 * テスト用 DB のテーブル定義(<db_schema>)があるときだけ手順文の末尾に付く節。
 * 「DB の確認」(v8): DB の値は推測させず、確認用の SELECT を changes.md で出させる。
 * 実行するのはユーザー(ashiato query。SELECT 以外が 1 文でもあれば 1 文も実行しない)で、
 * 結果の Markdown がチャットに貼られる。
 * 「動作検証」(v9): 操作の手順と期待する DB の変化を checks/*.verify.md で出させる。
 * DB に書き込む動きを変えるときは、頼まれていなくても出させて完了の条件にする(v14)。
 * ユーザーが ashiato verify で手順どおりに操作し、照合の結果(OK / NG・違い・変わった行)
 * の Markdown がチャットに貼られる。書式は ashiato の verifyFile.ts が読める形に合わせる。
 * ここで教える書き方 (.sql と .verify.md) はすべて ashiato の test/tazuna-procedure.test.ts に写してあり、
 * ashiato がそのとおりに読むことをそちらで確かめている。書き方を変えたら、あちらのテストも同じに変える。
 */
function buildDbSections(data: boolean): string {
  return `
## DB の確認(テスト用 DB)

- <db_schema> はテスト用 DB のテーブル定義です(列・型・主キー・コメント)。テーブル名・列名・型はここから引き、推測しないでください。SQL の書き方は冒頭に書かれた DB の種類に合わせてください。載っていないテーブルが必要なら、<db_schema> にあるテーブルと足りないテーブルをすべてカンマ区切りで並べた「npx ashiato schema ${data ? "--data " : ""}--tables \"<テーブル名>,<テーブル名>\"」を示し、再実行をユーザーに依頼してください(書き出しは上書きのため、今あるテーブルも並べます)
${data ? `${DB_DATA_LINE}\n` : ""}- DB の値が答えを左右するとき(データの前提の確認、変更後の検証、不具合の原因の切り分け)は、推測で答えず、確認用の SQL を changes.md で ${DB_CHECKS_DIR}/<内容が分かる名前>.sql として create してください(同じ名前のファイルを直すときは rewrite)。回答の末尾に、ユーザーが実行するコマンドを「npx ashiato query ${DB_CHECKS_DIR}/<名前>.sql」の形で 1 行示してください。結果(Markdown)はユーザーがこのチャットに貼ります
- 書いてよいのは SELECT(WITH を含む)だけです。INSERT / UPDATE / DELETE / DDL / EXEC / SELECT ... INTO / FOR UPDATE が 1 文でもあると、1 文も実行されません。文の区切りは ; です
- 各文の直前に、その文で何を確かめるかと期待する結果を -- コメントで 1 行書いてください(例: -- 合計が明細の合計と一致しない受注(0 行なら OK))。このコメントが結果の見出しになります
- 結果は 1 文につき先頭 50 行までです。件数は COUNT(*) で、差異は「期待と違う行だけを返す」SELECT で確かめ、返す行を絞ってください
- 貼られた結果は DB の事実として扱い、結論はそこから述べてください。結果がエラーなら、エラー文から SQL を直して出し直してください
- ${DB_CHECKS_DIR}/ の SQL と手順ファイル(.verify.md)は確認用です。アプリのコードや本番の手順には含めないでください

## 動作検証(テスト用 DB)

- 画面やバッチの操作で DB がどう変わるべきかを確かめるとき(変更後の動作確認、不具合の再現)は、検証の手順を changes.md で ${DB_CHECKS_DIR}/<内容が分かる名前>.verify.md として create してください(同じ名前のファイルを直すときは rewrite)。回答の末尾に、ユーザーが実行するコマンドを「npx ashiato verify ${DB_CHECKS_DIR}/<名前>.verify.md」の形で 1 行示してください。ユーザーが手順どおりに操作し、照合の結果(Markdown)をこのチャットに貼ります
- 画面やバッチが DB に書き込む動きを変えるとき(機能の追加・変更・不具合の修正)は、頼まれていなくても、その変更を確かめる手順ファイルを同じ changes.md で出し、それを完了の条件にしてください(完了の条件には「npx ashiato verify ${DB_CHECKS_DIR}/<名前>.verify.md の結果がすべて OK」のように書きます)。不具合の修正では、直す前の動きなら NG になる手順を入れてください。DB に書き込まない変更(画面の表示、ファイルへの書き出しなど)では手順ファイルを出さず、DB の値で確かめるなら確認用の SQL にしてください
- 手順は、番号とすることを短く書いた「## 1. 受注を登録する」のような見出しで 1 つずつ書きます(見出しは照合の結果の表に出ます)。見出しの下に、開く画面・入力する値・押すボタンを具体的に書き、続けて「期待する DB の変化:」の 1 行と、「- 」で始まる期待の行を書きます。DB を変えない手順(画面を開くだけなど)には「期待する DB の変化:」を書きません(照合せず、変化だけが記録されます)
- 期待の行は、テーブルと変化の種類ごとに 1 行です:「- テーブル名: 追加 1 行 (列=値, 列=値)」「- テーブル名: 更新 1 行 (更新前の行を特定する列=値) → (更新後の列=値, ...)」「- テーブル名: 削除 1 行 (列=値)」「- テーブル名: 変化なし」。列の値を書くときに行数を省くと 1 行です。テーブル名・列名は <db_schema> から引いてください
- 更新の → の後には、その更新で変わる列をすべて書きます。値を決められない列(更新日時など)は 列=*、増減は 列+=数 / 列-=数 と書きます。ほかの列も変わってよいときは最後に ... を書きます
- 書いていないテーブルは変わってはいけません。操作のたびに変わるログのテーブルなどがあるときは、その手順に「- ほかのテーブル: 問わない」を書きます
- 値は NULL、数値、文字列をそのまま書き、カンマや括弧を含む値は '...' で囲みます。日付だけを書くと、その日のどの時刻でも一致します
- 貼られた結果の判定(OK / NG)、期待との違い、実際の変化、操作した人のメモを事実として扱ってください。NG なら、コードの不具合か期待の書き違いかを、実際の変化から判断して答えてください。「始めていません」と返ってきたら、書かれた問題を直した手順ファイルを rewrite で出し直してください
`;
}

/**
 * docs/db/schema.md が ashiato schema --data の出力のときだけ「DB の確認」に足す項目(v12)。
 * 「先頭 N 行から」「推定」「隠した列」は ashiato の schema.md の語(ashiato の src/chat/schema.ts の TEXT.ja。英語の出力
 * (--lang en、日本語以外のロケールの既定)の語 the first N / inferred / hidden も添える)。
 */
const DB_DATA_LINE =
  "- <db_schema> には、書き出した日のデータの姿もあります(件数、参照、各列の NULL の割合・値の種類の数・文字数・範囲・書式・区分の値と件数。見本の行があることもあります)。区分の値・書式・テーブルのつながりはここから引き、ここで分かることを確かめる SQL は出さないでください。次の項目の確認用の SQL は、特定の行の値、書き出した日より後の変化、ここに無い集計のように、ここで分からないことにだけ使ってください。件数の行に「先頭 N 行から」(英語の出力では the first N)とあるテーブルは、各列のデータが一部の行からのもので、ここに無い区分の値もあり得ます。参照のうち「推定」(inferred)と書かれたものは外部キーではなく、書き出した日の値から推定したつながりです。「隠した列」(hidden)の値は書かれていないので、推測で補わないでください。見本の行は形を知るためのもので、件数や分布の根拠にしないでください。見本の行の隠した列の値は形だけをそろえた別の値なので、SQL の条件や期待する値に使わないでください";

export const DB_SECTIONS = buildDbSections(false);

/** docs/db/schema.md が ashiato schema --data の出力のときの DB_SECTIONS(v12) */
export const DB_SECTIONS_WITH_DATA = buildDbSections(true);

/**
 * 業務ルール・場面の ID のある設計書があるときだけ手順文の末尾に付く節(v16)。実装の段 (full / plan / implement) と
 * quick (pack --quick) で中身が違う。前提の段 (design) とテストの段 (tests) はモードの「回答の構成」に書いてある
 */
export const FLOW_SECTIONS: Readonly<Record<"implement" | "quick", string>> = {
  implement: `
## 開発の流れ(実装の段)

- <flow> の設計書は、業務ルール・場面と、それを確かめるテスト・動作検証の手順をユーザーが承認済みです。承認済みのテスト・手順が通ることを完了の条件にしてください
- テストのファイルと verify.md は、この段では変えず、新しく出さないでください(「自動テスト」「動作検証」の節の「同じ changes.md に含める」は、承認済みのテスト・手順で満たされています)
- 承認済みのテストが設計書(業務ルール・その例・場面)と食い違う、またはテストが足りないと分かったら、コードの変更を出さずに、どのテストのどこが・なぜ違うかだけを書いて回答を終えてください(ユーザーが ${FLOW_COMMAND} back でテストの段に戻して直します)
- ユーザーが業務ルール・場面を足す・変えるよう頼んだら、その分のコードとテストは書かずに、設計書を直す changes.md だけを出してください(文書の扱いの 4)
- CHANGES の概要の「ID: 」の行には、その変更で通るようになるテストの ID を書いてください
- この段では仕様書の業務ルール・場面・テストの表を書き換えないでください(テストが通った後の記録の段で、同じ ID のまま移します)。バッチの完了の「引継ぎ」では引継ぎ書だけを出し、承認済みのテストがすべて通ったら、ユーザーに ${TOOL_NAME} verify で確かめて ${FLOW_COMMAND} next で記録の段に進むよう案内してください
`,
  quick: `
## 開発の流れ(小さな変更)

- ユーザーは今回を小さな変更(quick)として、前提・テスト・実装の段を分けずに進めることを選びました。変更した振る舞いを確かめるテストがあれば、同じ changes.md に含めてください
- 設計書の業務ルール・場面は変えないでください。置いた前提は CHANGES の概要の「前提: 」の行に書きます。業務ルール・場面を変える必要があるほどの変更なら、そう書いて変更を出さずに終えてください(ユーザーは ${PACK_COMMAND} --mode design --design <設計書の名前> で設計書を直すパックを作れます)
- 仕様書の「対象ファイル」にあるファイルの振る舞いを変えるなら、その仕様書の記述も同じ changes.md で直してください(業務ルール・場面の ID は変えません)。振る舞いが変わらないなら、CHANGES の概要に「docs: 変更なし (理由)」の 1 行を書いてください
`,
};

export interface RenderProcedureOptions {
  /**
   * docs/ 連携が有効か({{DOCS_SECTIONS}} に文書の扱いと引継ぎの節を入れる)。
   * "placeholder" はプレースホルダを残す(--print-procedure 用。procedure.md に
   * 残しておけば実行時に設定に応じて置換される)
   */
  docs?: boolean | "placeholder" | undefined;
  /**
   * 自動テストがあるか({{TEST_SECTIONS}} に「自動テスト」の節を入れる)。
   * "placeholder" は docs と同じくプレースホルダを残す
   */
  tests?: boolean | "placeholder" | undefined;
  /**
   * テスト用 DB のテーブル定義があるか({{DB_SECTIONS}} に「DB の確認」「動作検証」の節を入れる)。
   * "data" は ashiato schema --data の出力(データの姿つき。DB_SECTIONS_WITH_DATA)。
   * "placeholder" は docs と同じくプレースホルダを残す
   */
  db?: boolean | "data" | "placeholder" | undefined;
  /**
   * 構成の種類(既定 "solution")。"generic" は VB 固有の記述を外す。
   * {{LAYOUT:...}} プレースホルダと {{MODE_SECTIONS}} / {{TEST_SECTIONS}} の
   * 中身がこれで決まる
   */
  layout?: ProcedureLayout | undefined;
  /**
   * solution 構成のプロジェクトの言語(v11)。C# があるときは Visual Basic 固有の語句を C# の語句に
   * 替えるか併記する。省略・空は Visual Basic だけ(v10 と同じ本文)。generic 構成では使わない
   */
  languages?: readonly ProjectLanguage[] | undefined;
  /**
   * 開発の流れの段({{FLOW_SECTIONS}}。v16)。implement は実装の段、quick は pack --quick。
   * 省略は ID のある設計書が無い(空文字)。"placeholder" はプレースホルダを残す
   */
  flow?: "implement" | "quick" | "placeholder" | undefined;
}

/**
 * テンプレートの {{MODE}} / {{MODE_SECTIONS}} / {{LAYOUT:...}} / {{DOCS_SECTIONS}} /
 * {{TEST_SECTIONS}} / {{DB_SECTIONS}} / {{FLOW_SECTIONS}} をモードと設定に応じて置換する。プレースホルダが
 * なければそのまま返す(procedure.md による上書きで使う)。docs / tests / db が無効なら
 * それぞれのプレースホルダは空文字になる。
 */
export function renderProcedureTemplate(
  template: string,
  mode: ProcedureMode,
  options: RenderProcedureOptions = {},
): string {
  const layout = options.layout ?? DEFAULT_PROCEDURE_LAYOUT;
  const language = solutionLanguagesOf(options.languages);
  let rendered = template
    .replaceAll("{{MODE_SECTIONS}}", modeSectionsFor(layout, language)[mode])
    .replaceAll("{{MODE}}", mode);
  for (const [name, text] of Object.entries(layoutTextFor(layout, language))) {
    rendered = rendered.replaceAll(`{{LAYOUT:${name}}}`, text);
  }
  if (options.docs !== "placeholder") {
    rendered = rendered.replaceAll(
      "{{DOCS_SECTIONS}}",
      options.docs === true ? DOCS_SECTIONS : "",
    );
  }
  if (options.tests !== "placeholder") {
    rendered = rendered.replaceAll(
      "{{TEST_SECTIONS}}",
      options.tests === true ? TEST_SECTIONS_BY_LAYOUT[layout] : "",
    );
  }
  if (options.db !== "placeholder") {
    rendered = rendered.replaceAll(
      "{{DB_SECTIONS}}",
      options.db === "data" ? DB_SECTIONS_WITH_DATA : options.db === true ? DB_SECTIONS : "",
    );
  }
  if (options.flow !== "placeholder") {
    rendered = rendered.replaceAll("{{FLOW_SECTIONS}}", options.flow === undefined ? "" : FLOW_SECTIONS[options.flow]);
  }
  return rendered;
}

/** 内蔵既定文をモードに応じて描画する */
export function renderBuiltinProcedure(
  mode: ProcedureMode,
  options: RenderProcedureOptions = {},
): string {
  return renderProcedureTemplate(PROCEDURE_TEMPLATE, mode, options);
}
