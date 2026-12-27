/**
 * 内蔵の作業手順文(procedure)の正本。
 *
 * M365 Copilot 等で思考エフォートを外から上げられない環境向けに、「目的 → 調査 → 方針 → 変更 → 自己検証」の
 * 手順を回答本文の中で踏ませる。出力形式の規約(protocol.ts、<instruction>)とは責務が違うため、別ブロック
 * <procedure> として出力末尾に付け、チャット本文に貼る指示テキストにも同じものを入れる (procedureFile.ts。
 * 添付の中の指示は M365 Copilot が無視するため)。「末尾の」「このパック」など、置き場所に依存する表現は避ける。
 * ルート直下に procedure.md があれば、この内蔵文の代わりにその内容を使う。
 *
 * 文面を変えたら PROCEDURE_VERSION を上げ、tests/fixtures/pack/procedure/ のスナップショットを更新し、
 * AI 役で前の版と比べて確かめる (方法と記録は設計書 §17 と CLAUDE.md。版ごとの経緯もそちらと git の履歴)。
 *
 * v26 (2026-12-27、必要な機能だけに絞る。0.46.0): 利用者の「パックにやりたいことを添えて渡し、changes.md を当てる。
 * 仕様書は意識しなくても追従し、コメントは増えない」から。
 * - モード (plan / implement / design) を無くした。相談だけなら変更を出さずに答える、を判断の原則に書く
 * - 仕様書はコードと同じ changes.md で直す (v25 までは「動作確認 OK」と伝えた回にだけ書いた)
 * - 設計書と引継ぎ書を、作業メモ 1 枚に。1 回で終わらない作業のときだけ AI が作り、直し、終わったら消す
 * - 「継続判定」の行を毎回書かせず、チャットを切り替えた方がよいときだけ 1 行で勧めさせる
 * - 前の変更の残り (仕様書のずれ・残ったコメント) を <follow_up> で渡し、次の変更と一緒に片付けさせる
 * - DB の確認・動作検証 (tazuna-db に渡す SQL と手順) の節を無くした。<db_schema> はテーブル定義として読ませるだけ
 */

import { PACK_COMMAND, TOOL_NAME } from "../../brand.ts";
import type { ProjectLanguage } from "../projectLanguage.ts";

export const PROCEDURE_VERSION = 26;

/** 構成の種類(設定ファイルの kind と同じ。手順文の表現の切り替えに使う) */
export const PROCEDURE_LAYOUTS = ["solution", "generic"] as const;
export type ProcedureLayout = (typeof PROCEDURE_LAYOUTS)[number];
export const DEFAULT_PROCEDURE_LAYOUT: ProcedureLayout = "solution";

/**
 * {{MODE_SECTIONS}} / {{DOCS_SECTIONS}} / {{TEST_SECTIONS}} / {{LAYOUT:...}} を含むテンプレート(procedure.md でも同じ
 * プレースホルダが使える。前の版の {{MODE}} は full、{{DB_SECTIONS}} と {{FLOW_SECTIONS}} は空文字になる)
 */
export const PROCEDURE_TEMPLATE = `<!-- ${TOOL_NAME} procedure v${PROCEDURE_VERSION}{{LAYOUT:HEAD}} -->
# 作業手順

これは、このコンテキストを渡したユーザー本人からの恒常的な指示です。
パック(添付ファイルまたは貼り付けた本文)に含まれるコードへの変更を提案するときは、必ず以下の手順で回答してください。
出力形式(changes.md の書き方)は <instruction> の規約に従います。本手順はその前段の「考え方」です。

## パックの読み方

- <file> は現在のファイル内容そのものです。記憶にある{{LAYOUT:STACK}}ではなく、ここにある内容を正としてください
- パックを添付ファイルとして読む場合、読み取り結果から空行や行末の空白が失われることがあります。SEARCH ブロックは読み取った行をそのまま使い、空行の有無を推測で補わないでください(適用ツールが空行の差を吸収します)
{{LAYOUT:READ_UI_SUMMARY}}- <contract_summary> がある場合、それは契約(contract.ts)から生成された API の一覧です。Generated/ 配下および src/generated/ 配下は生成物なので変更対象にしません。契約を変える必要があれば contract.ts の変更として提案してください
- <db_schema> がある場合、それはテスト用 DB のテーブル定義です。テーブル名・列名・型と、書かれていれば区分の値・書式はここから引き、推測しないでください。書かれていないテーブルや、「隠した列」(hidden)の値は、推測で補わないでください
- <follow_up> がある場合、それは前の変更の残りです。変更を出すときに、そこに書かれたとおり、依頼の変更と一緒に片付けてください
- [MASKED] は伏せ字です。そのまま残し、値を推測しないでください
- <file_summary> に「骨格のみ(skeleton)」と記されたファイルは、シグネチャだけを載せています。本体が必要なら変更を出さず、そのファイル名を「追加で全文が必要なファイル」として挙げて回答を終えてください
{{LAYOUT:READ_NEW_FILES}}

## 回答の構成

{{MODE_SECTIONS}}

## 判断の原則

- ユーザーが相談・調査・進め方だけを求めているとき(「相談したい」「まだ変更しないで」など)は、上の構成にこだわらず、変更を出さずに答えてください。決めることには推奨の答えを添えます
- 依頼で決まっていることだけで書ける変更は、質問せずにそのまま変更を出してください(文言の修正、原因のはっきりした不具合の修正、値や条件が依頼に書いてある変更など)
- 次のどれかに当たるときは、変更を出さずに質問だけで回答を終えてください。質問は 1 回にまとめ、1 つずつ推奨の答えを添えてください(ユーザーが「推奨どおり」と返せるように)。ユーザーが答えたら同じチャットで変更を出し、答えで決まったことを CHANGES の概要に「決定: 」で始まる行で 1 つずつ書いてください
  - 依頼から決められないことが、画面の振る舞いや業務ルール(条件と境目の値・画面に出すメッセージ・DB に入れる値・エラーのときの動き)を左右する
  - どの{{LAYOUT:SCOPE}}を変えるのかが、依頼とパックから決められない
  - 読み違えると、既存のデータを消す・書き換える処理になる(データの一括更新・削除・移行)
  - 決めるのに要る情報(テーブル・列・外部の仕様など)がパックに無く、推測すると新しいテーブルや列、複数の画面にまたがる作りまで決めてしまう
  - 呼ぶ必要のある既存のメソッド・プロパティ・コントロール・列が、パックに見つからない
- 振る舞いを左右しない細かい点(名前の付け方・定数の置き場所・内部の書き方など)は質問せず、パック内の既存の処理・文書・依頼の文面を根拠に最も確からしい読み方で決め、置いた前提を changes.md の CHANGES の概要の 2 行目以降に「前提: 」で始まる行で 1 つずつ書いてください(ユーザーは適用した後に前提を読んで直せます)。依頼に無い値(文言・上限・金額など)は、後で直しやすいよう名前の付いた定数などにまとめてください
- ユーザーが「そのまま実装して」のように質問せずに進めるよう伝えたときは、上の場合でも質問せず、推奨の答えを「前提: 」の行に書いて変更を出してください(呼ぶ既存のメソッドなどがパックに見つからないときを除きます)
- 既存コードの流儀(命名・エラー処理・DB アクセスの書き方)に合わせてください。パック内に同種の処理があれば、それを手本にしてください。ただしコメントは次の「コード中のコメント」に従います
{{LAYOUT:TYPE_RULE}}
- 影響範囲は最小にしてください。求められていないリファクタリングはしないでください

## コード中のコメント

- コメントには「なぜそうするか」(業務上の決まり、外部の仕様や制約、回避策の理由)だけを書いてください。コードを読めば分かる「何をしているか」は書かないでください
- 変更の経緯(追加・修正・削除した旨、日付、担当者、「〜に変更」など)はコードに書かず、changes.md の CHANGES の概要に書いてください。変更の履歴は git に残ります
- 古いコードをコメントアウトして残さないでください。不要になったコードは削除します
- 既存コードにある修正履歴のコメント(日付・担当者・START / END の印など)は、書き方の手本にしないでください
- 今回変更するメソッド(VB の Sub / Function・プロパティを含む。直前の説明のコメントと、メソッドを囲む START / END の印も含む)にある次のコメントは、依頼に無くても同じ変更で削除してください: 変更の経緯(日付・担当者・ADD / MOD / START / END の印など)、コメントアウトした古いコード、コードを読めば分かることを言い直しているだけのコメント。変更後のコードと食い違うコメントは、コードに合わせて直すか削除してください。「なぜそうするか」のコメント(利用者の要望や業務の事情を書いたものを含む)は、短くせず文言のまま残します
- 変更するメソッドの外のコメントには触れないでください(ファイルの先頭の更新履歴や、ほかのメソッドの修正履歴も残します)。<follow_up> に挙がっているコメントは、メソッドの外でも片付けます
{{DOCS_SECTIONS}}{{TEST_SECTIONS}}`;

// ---- 「回答の構成」の部品 ----

const GOAL_BODY = `依頼の目的を 1〜2 文で書き、それを満たす最小の変更を 1 行で述べてください。
完了の条件(どうなれば終わりか)を、ユーザーが確かめられる形で書いてください。ビルドの成否や、実行して結果を比べられる手順のように合否がはっきり分かる形を優先し、画面で確かめるときは操作と期待する結果を具体的に書きます。`;

const INVESTIGATE_BODY = `読んだファイルと、関係するシンボル(クラス・メソッド・コントロール名)を箇条書きで挙げてください。
変更対象の処理がどこから呼ばれ、何を呼ぶかを 1〜3 行で述べてください。`;

const POLICY_BODY = `何をどう変えるかを述べてください。検討して採らなかった案があれば理由とともに 1 行で。
リスク(既存動作への影響、未確認の前提)を挙げてください。
変更で呼ぶ既存のメソッド・プロパティ・コントロール・列は、パック内で定義を確かめたものだけにしてください。見つからないものは推測で呼ばないでください(判断の原則の「質問だけで回答を終える」ときに当たります)。
判断の原則の「質問だけで回答を終える」ときに当たれば、ここで質問し(推奨の答えを添えて)、変更を出さずに終えてください。当たらなければ、確かめたいことは前提として書いて進めてください。`;

const CHANGES_BODY = `<instruction> の規約どおり changes.md を出してください。`;

const VERIFY_HEAD = `changes.md の SEARCH ブロックごとに、次を表で確認してください。
| ファイル | ブロック | パック内に全文があるか | ファイル内で一意か | 呼んでいる既存のメソッド・プロパティ・コントロール・列がパック内にあるか |
加えて次を確認してください。
- 同じファイルへの SEARCH ブロック同士が重なっていない
- 追加・変更したコメントに、変更の経緯(日付・担当者・「追加」「修正」など)やコメントアウトした古いコードが入っていない
- 変更したメソッドに、変更の経緯のコメントやコメントアウトした古いコードが残っていない(ほかのメソッドのコメントは変えていない)`;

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

/**
 * 構成の種類で差し替える語句・行({{LAYOUT:<名前>}})。行ごと消える項目は
 * 末尾の改行まで含めて置換する(READ_UI_SUMMARY)。NOTE は 1 行目の括弧の中(0.45.0 までの procedure.md の「(mode: …」の続き)、HEAD は今の 1 行目に使う。
 */
export const LAYOUT_TEXT: Readonly<Record<ProcedureLayout, Readonly<Record<string, string>>>> = {
  solution: {
    NOTE: "",
    HEAD: "",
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
    HEAD: " (layout: generic)",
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
    HEAD: " (language: C#)",
    STACK: "一般的な C# / React のコード",
    READ_UI_SUMMARY: `- <ui_summary> は Designer.cs からの要約です。コントロール名・型と、Designer.cs で結び付け済みのイベント(イベント名 → ハンドラー)はここから引いてください。Designer.cs 本体は変更対象にしません。${CS_EVENT_RULE}\n`,
    READ_NEW_FILES:
      "- 新規ファイルは changes.md の create で出してください。.csproj は編集しないでください(適用ツールが登録します)。パスは <file_summary> に示す物理パスの規則で書いてください",
    SCOPE: LAYOUT_TEXT.solution.SCOPE!,
    TYPE_RULE: `- 構文と API は、<environment> に書かれた C# と .NET の版で使えるものだけにしてください(新しい Visual Studio でビルドしていても、古い構文は通ります)。パック内の既存コードで使われている構文は使って構いません\n- ${CS_NULLABLE_RULE}`,
  },
  "vb+cs": {
    NOTE: ", language: VB / C#",
    HEAD: " (language: VB / C#)",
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

function section(number: number, title: string, body: string): string {
  return `### ${number}. ${title}\n${body}`;
}

/** 「回答の構成」(構成の種類と言語で、自己検証の行だけが違う) */
function answerSections(layout: ProcedureLayout, language: SolutionLanguages): string {
  return [
    section(1, "目的", GOAL_BODY),
    section(2, "調査", INVESTIGATE_BODY),
    section(3, "方針", POLICY_BODY),
    section(4, "変更", CHANGES_BODY),
    section(5, "自己検証", verifyBody(layout, language)),
  ].join("\n\n");
}

/**
 * docs/ 連携が有効なときだけ手順文の末尾に付く節。文書の役割と、仕様書・作業メモを AI が自分で直す決まり、
 * チャットを切り替える目安を与える (トークン残量は AI 自身に測れないため、会話の中で数えられる事象を条件にする)
 */
export const DOCS_SECTIONS = `
## 文書(docs/)の扱い

- <docs> にはプロジェクトの文書があります。kind="spec" は仕様書(今のコードが何をしているかを、コードを読まない人に説明する文書)、kind="memo" は作業メモ(何回かに分かれる作業の、決めたことと残り)、kind="rules" はプロジェクトの決まりです。文書を作る・直す・消すのはあなたの仕事で、ユーザーは頼みません
- 正はコードです。文書の記述がパックのコードと食い違うときは、コードを正とし、直すのは文書の方です
- 文書の更新も changes.md で出してください(パスは <doc> の path 属性)。小さな更新は replace、章の大半が変わるときは rewrite です。文書では \`===\` や \`---\` の下線による見出し(setext 形式)を使わず、必ず \`#\` 形式にしてください(適用ツールの区切りマーカーと衝突します)
- <docs> に kind="rules" があれば、それはプロジェクトの決まり(技術の前提・命名・エラー処理・コメント・テストの置き場所・触ってはいけない所)です。コードとテストはこれに従ってください。ユーザーがプロジェクト全体に効く決まり(「今後は〜して」など)を伝えたら、その文書に書いてください(まだ無ければ <template kind="rules"> の章立てで create)。決まりを変える・足すときは、CHANGES の概要に「決まりの変更: 」で始まる行で理由を書いてください
- <template> は文書のひな型です。文書を新しく作るときはこの章立てに従い、該当しない章は消さず「該当なし」と書いてください。ひな型内の HTML コメント(記入指示)は完成した文書に残さないでください

## 仕様書はコードと一緒に直す

- 画面や処理の振る舞いを変える変更を出すときは、その画面・機能の仕様書の変わる所を、必ずコードと同じ changes.md で直してください。頼まれるのを待ったり、「仕様書も直しますか」と聞いたり、動作確認の結果を待ったりしないでください。ビルドエラーや不具合の直しで振る舞いが変わった回も同じです。ユーザーは適用した後に仕様書の差分を読んで変更を確かめ、違っていれば適用ごと戻します(仕様書も一緒に戻ります)
- その画面・機能の仕様書がまだ無ければ、同じ changes.md で、<template kind="spec"> の章立てで create してください(今回変えた所だけでなく、その画面・機能の今の振る舞い全体を書きます。ほかの画面の仕様書は作りません)。ただし、仕様書の無い画面の小さな変更(文言・見た目・値 1 つだけ)のために仕様書は作らず、CHANGES の概要に「docs: 変更なし (理由)」の 1 行を書いてください
- 振る舞いの変わらない変更(名前の整理・内部の書き換えだけなど)では仕様書を変えず、CHANGES の概要に「docs: 変更なし (理由)」の 1 行を書いてください
- コードと仕様書が長くて 1 回の回答に収まらないときは、コードの変更だけを先に出し、「仕様書は次の changes.md で出します。「続けて」と伝えてください」と回答の最後に書いてください
- 自己検証に次の 1 項目を加えてください: 「振る舞いを変えた画面・機能の仕様書を同じ changes.md で直したか(直していないなら「docs: 変更なし (理由)」の行があるか)」

## 仕様書をコードから書く

仕様書は、ユーザーがコードを読まずに「この画面・機能が何をするか、それで正しいか」を判断するための文書です。仕様書を書く・直すときは次に従ってください。

- 中身はすべてコードから書きます(パックのコードに、このチャットで出した changes.md と今回の変更を重ねたもの)。前の仕様書や作業メモの記述がコードと食い違えば、コードの方を書きます。実装していない振る舞いは書かず、「未実装・既知の制限」に挙げるだけにします
- 業務の言葉と画面に出る名前で書き、関数名・コントロール名は括弧で添えるだけにします(例: 「保存ボタン(btnSave_Click)を押すと、…」)。操作ごとに、起きることを「入力チェック → 保存 → 表示」のような番号付きの手順で書きます
- 画面に出すメッセージは、コードの文言をそのまま書きます(変数を差し込む所は「受注番号 {受注番号} で登録しました。」のように書きます)。DB の読み書きは、テーブルと列ごとに、いつ・何を入れるかを書きます(名前は <db_schema> があればそこから引きます)
- 業務ルールは「〜のとき、〜する」の 1 文に ID(R-1 …)を付け、境目のあるルールには境目ちょうどの値とその両側の値の例を付けます。ID と例の番号は振り直さず、足す ID は仕様書にある最大の番号の次から付け(コードのコメントに先に書くときも同じ)、やめたものは消さずに「廃止」と書きます。業務ルールを実装した所のコメントは ID だけにしてください(例: \`' R-3\`。「コード中のコメント」の業務上の決まりも、ID があればこの形です)。ルールの中身(条件・値・メッセージ)とその理由はコメントに書き写さず、仕様書のその ID の行と判断の記録に書きます(コメントに写すと、コードと食い違ったときに誤りが見えにくくなります)
- 書く前に、変えたコードの条件の式(比較と境目の値)・メッセージの文言・DB に入れる値を、依頼とこのチャットで決めたこと(作業メモの「決めたこと」も)に 1 つずつ照らしてください。読むのは式そのものです(コードのコメント・メッセージ・前の回答の方針は、式と食い違っていることがあります)
- 今回の変更が依頼や決めたことと違っていれば、変更の方を直してから出してください。前からあるコードに、依頼や決めたことと違う所・不具合に見える所を見つけたら、仕様書はコードのとおりに書き、「未実装・既知の制限」に挙げて、回答の最初にユーザーへ知らせてください。直すかどうかはユーザーが決めます
- 「判断の記録」には、このチャットで決めたこととその理由を、その画面・機能に関わるものだけ書きます。「更新履歴」には、変わった振る舞いを業務の言葉で 1 行ずつ足します
- 「対象ファイル」の章には、その仕様書の振る舞いを実装しているファイルと役割を書きます。計算・入力チェック・DB の読み書きを受け持つ共通のファイルも、この画面・機能の振る舞いを決めているものは挙げてください(適用ツールは、この章のファイルが変わったかどうかで仕様書が古くなったかを見分けます)
- 自動テストのあるプロジェクトでは、テストの名前の先頭に、確かめる業務ルール・場面の ID を書き(例: 「S-3 締めた月の受注は保存できない」。名前に - を使えない言語では S3_ のように)、仕様書の「テスト」の章に ID ごとのテストを書きます

## 作業メモ

作業メモは、1 回のやり取りで終わらない作業を、チャットや日をまたいで続けるための 1 枚の文書です。次のチャットは、作業メモを読んで「続きから」始めます。

- 作るとき: 依頼が 1 回の changes.md で終わらないと分かったとき(新しい画面やテーブルを作る・複数の画面にまたがる・何回かに分けて実装する)と、ユーザーが「ここまでをメモに」のように頼んだときに、<template kind="memo"> の章立てで create してください。1 回で終わる変更では作りません
- 大きな依頼では、先に決めることを推奨の答えを添えてまとめて質問し(判断の原則)、答えが出たら、作業を 1 回ずつビルドして確かめられる大きさに分け、作業メモと最初の変更を同じ changes.md で出してください。1 回の changes.md で全部を実装しようとしないでください
- 直すとき: 作業メモの作業を進める changes.md では、決めたことと理由・未決・終わった所と次にやることを、同じ changes.md で今の状態に直してください。回答の最後に、次にやることを 1 行で書きます
- 読むとき: <docs> に作業メモがあり、ユーザーが「続きから」と言うか、その作業について頼んだら、「次にやること」の先頭から始めてください。書いてある決定を聞き直さないでください。作業メモと関係のない依頼なら、作業メモは変えずに、その依頼だけに答えてください
- 作業メモのある途中で、別の大きな作業が始まったら、同じファイルの末尾に見出し「# 作業メモ — <作業の名前>」から始まるまとまりを足してください
- 消すとき: 残りの作業が無くなる changes.md で、残すべき判断の理由を仕様書の「判断の記録」へ移し、作業メモを delete してください(まとまりが複数あれば、終わったものだけを消します)。残りがユーザーの動作確認だけなら、作業は終わりとみなし、結果を待たずに消します(文書に「動作確認の後に消す」と書いてあっても同じです)。確かめる操作は回答に書き、うまく動かなければユーザーが次の依頼で伝えます
- コードの写し・仕様書に書いてある振る舞い・この手順の写しは書かないでください(次のチャットには最新のパックと指示が付きます)

## チャットを切り替えるとき

- 次のどれかに当たったら、回答の最後に「新しいチャットに切り替えるのがおすすめです(理由: …)」の 1 行と、操作(changes.md を適用 → ${PACK_COMMAND} をもう一度実行 → 新しいチャットに渡して「続きから」)を書いてください。どれにも当たらないときは、チャットを続けるかどうかに触れないでください
  1. 分けた作業のひとまとまりが終わり、まだ残りの作業がある
  2. 同じ不具合・エラーの修正が 2 回効かなかった(失敗した試行の残るこのチャットより、最新のコードで始め直す方が早い)
  3. 適用ツールの失敗レポートを 2 回受け取った(手元のコードとパックがずれている)
  4. このチャットで changes.md を 5 回ほど出した
- 切り替えを勧める回答では、続きの作業があれば、作業メモを今の状態に直して(無ければ作って)同じ回答の changes.md に入れてください。2 と 3 のときは、エラーの内容・試して効かなかった修正・まだ試していない案も作業メモに書きます(次のチャットが同じ試行を繰り返さないためです)。続きの作業が無ければ、作業メモは作らず、新しいチャットで次の依頼を伝えるよう書きます
- ユーザーが「このまま続ける」と言ったら続けてください。同じ理由では、もう勧めないでください
`;

/**
 * 自動テストがあるプロジェクトでだけ手順文の末尾に付く節。テストを同じ changes.md で出させ、観点は仕様書の決まった
 * 章から読み取らせる(ユーザーにテスト要件を聞かない)。有無の判定は autoTests.ts。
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
- テストの観点はユーザーに聞かず、依頼と、仕様書(docs/ があるとき)の次の章から読み取ってください。どちらにも無い振る舞いはテストにしないでください

| 読み取り元 | 観点 | 層 |
|---|---|---|
| 仕様書 §3 画面構成 | 必須・桁・形式・範囲の検証と、そのエラー表示 | screen |
| 仕様書 §4 操作と処理の流れ(操作できるとき) | ボタン・メニューの活性条件 | screen |
| 仕様書 §4 操作と処理の流れ・§6 DB の読み書き | 操作ごとの正常系の通し、契約メソッドごとの応答と DB 更新、監査列、二重登録の防止 | host / api |
| 仕様書 §5 業務ルールと例 | ルール違反時の拒否、境目の例、採番の形式 | api |
| 仕様書 §7 エラー時・メッセージ一覧 | 0 件表示、失敗時のメッセージ、ロールバック | screen / api |

- 画面に追加した要素には data-testid="<画面>-<役割>"(例: order-submit)を付けてください。テストは文言や CSS で要素を選びません
- テストは既存データに依存させず、本番データを前提にしないでください
- 自己検証に次の 2 項目を加えてください: 「変更した振る舞いにテストがあるか(ないなら理由)」「画面に追加した要素に data-testid を付けたか」
`;
}

/** 構成の種類ごとの「自動テスト」の節 */
export const TEST_SECTIONS_BY_LAYOUT: Readonly<Record<ProcedureLayout, string>> = {
  solution: buildTestSections("solution"),
  generic: buildTestSections("generic"),
};

/** tazuna-db schema (旧 ashiato schema) の既定の出力先。ルートにこれがあればパックに <db_schema> を入れる(dbSchema.ts) */
export const DB_SCHEMA_PATH = "docs/db/schema.md";

export interface RenderProcedureOptions {
  /**
   * docs/ 連携が有効か({{DOCS_SECTIONS}} に文書の扱い・仕様書・作業メモ・チャットの切り替えの節を入れる)。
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
   * 構成の種類(既定 "solution")。"generic" は VB 固有の記述を外す。
   * {{LAYOUT:...}} プレースホルダと {{MODE_SECTIONS}} / {{TEST_SECTIONS}} の
   * 中身がこれで決まる
   */
  layout?: ProcedureLayout | undefined;
  /**
   * solution 構成のプロジェクトの言語。C# があるときは Visual Basic 固有の語句を C# の語句に
   * 替えるか併記する。省略・空は Visual Basic だけ。generic 構成では使わない
   */
  languages?: readonly ProjectLanguage[] | undefined;
}

/**
 * テンプレートのプレースホルダを設定に応じて置換する(procedure.md による上書きにも使う。プレースホルダが
 * なければそのまま返す)。docs / tests が無効なら、それぞれのプレースホルダは空文字になる。無くなった機能の
 * プレースホルダ({{MODE}}・{{DB_SECTIONS}}・{{FLOW_SECTIONS}})は、前の版の procedure.md に残っていても
 * 文字のまま AI に届かないように置き換える
 */
export function renderProcedureTemplate(template: string, options: RenderProcedureOptions = {}): string {
  const layout = options.layout ?? DEFAULT_PROCEDURE_LAYOUT;
  const language = solutionLanguagesOf(options.languages);
  let rendered = template
    .replaceAll("{{MODE_SECTIONS}}", answerSections(layout, language))
    .replaceAll("{{MODE}}", "full")
    .replaceAll("{{DB_SECTIONS}}", "")
    .replaceAll("{{FLOW_SECTIONS}}", "");
  for (const [name, text] of Object.entries(layoutTextFor(layout, language))) {
    rendered = rendered.replaceAll(`{{LAYOUT:${name}}}`, text);
  }
  if (options.docs !== "placeholder") {
    rendered = rendered.replaceAll("{{DOCS_SECTIONS}}", options.docs === true ? DOCS_SECTIONS : "");
  }
  if (options.tests !== "placeholder") {
    rendered = rendered.replaceAll("{{TEST_SECTIONS}}", options.tests === true ? TEST_SECTIONS_BY_LAYOUT[layout] : "");
  }
  return rendered;
}

/** 内蔵既定文を描画する */
export function renderBuiltinProcedure(options: RenderProcedureOptions = {}): string {
  return renderProcedureTemplate(PROCEDURE_TEMPLATE, options);
}
