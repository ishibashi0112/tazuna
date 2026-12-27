/**
 * 仕様書とコードの、具体的な値の突き合わせ (v0.45.0) の純粋ロジック。AI も通信も使わない。
 *
 * 仕様書は「コードの文言のまま」「コントロール名」「テーブルと列」を書く決まりなので、文字の並びで照らせる。
 * - コード → 仕様書: 対象ファイルが画面に出すメッセージ・操作する部品 (ボタン・入力欄など) が仕様書にあるか
 * - 仕様書 → コード: メッセージ一覧の文言・コントロール名・テーブルと列・処理の名前 (btnSave_Click)・業務ルールの
 *   数値が、コードか docs/db/schema.md にあるか
 *
 * 照らすのは文字があるかだけで、条件の向き (< と <=) や計算が正しいかは分からない。見つからなければ「食い違い」
 * とは決めず「確かめる」ものとして知らせる (言い換え・組み立てた文言のことがあるため)。誤って知らせるより見逃す側に寄せる。
 * 前の版のひな型の章立ての仕様書・メッセージ一覧の章の無い仕様書では、見出しの合う表だけを見る。
 * ファイル I/O はしない (集めるのは commands/docs-check-run.ts)
 */
import { commentLanguageOf, lineComments } from "./comment-check.ts";
import { readSpecProse, readSpecTables, type DocsIssue, type DocsIssueCode, type SpecTableRow } from "./docs-check.ts";
import { commentRegions, literalRegions } from "./source-lexer.ts";
import { isRetiredRow } from "./id-table.ts";

export interface CodeText {
  /** ルート相対 (`/` 区切り) */
  path: string;
  text: string;
}

export interface CrosscheckSpec {
  path: string;
  content: string;
  /** 対象ファイルの章のファイルのうち、読めたもの */
  targets: readonly CodeText[];
}

export interface CrosscheckInput {
  specs: readonly CrosscheckSpec[];
  /** リポジトリのコード全体 (仕様書 → コードはここから探す。共通の部品にある文言・名前を「無い」と言わないため) */
  code: readonly CodeText[];
  /** docs/db/schema.md (あれば) */
  schema?: string | undefined;
  /** 表示する文字を伏せる */
  mask?: (text: string) => string;
}

// ---- 文字列リテラル ----

interface Literal {
  value: string;
  start: number;
  end: number;
}

/** 文字列リテラルの中身 (コメントの中のものは除く)。言語の分からないファイルは空 */
export function stringLiterals(path: string, text: string): Literal[] {
  const language = commentLanguageOf(path);
  if (language === undefined) return [];
  if (language === "vb" || language === "sql") {
    const quote = language === "vb" ? '"' : "'";
    const found: Literal[] = [];
    const lines = text.split("\n");
    const comments = lineComments(path, lines);
    let offset = 0;
    lines.forEach((line, i) => {
      const limit = comments[i]?.start ?? line.length;
      for (let at = line.indexOf(quote); at !== -1 && at < limit; ) {
        let end = at + 1;
        let value = "";
        while (end < line.length) {
          if (line[end] === quote) {
            if (line[end + 1] !== quote) break;
            end++;
          }
          value += line[end];
          end++;
        }
        found.push({ value, start: offset + at, end: offset + end + 1 });
        at = line.indexOf(quote, end + 1);
      }
      offset += line.length + 1;
    });
    return found;
  }
  // 範囲は引用符の内側。文字列のほかに数値・コメントも入るので、直前が引用符のものだけを採る
  const comments = commentRegions(text, language);
  return literalRegions(text, language)
    .regions.filter(([start]) => /["'`]/.test(text[start - 1] ?? "") && !comments.some(([a, b]) => start >= a && start < b))
    .map(([start, end]) => ({ value: text.slice(start, end).replace(/\\[nrt]/g, " ").replace(/\\(["'`\\])/g, "$1"), start, end }));
}

// ---- 照らし方 ----

/** 空白・強調・全角半角の違いを無くす */
const squash = (text: string): string =>
  text
    .normalize("NFKC")
    .replace(/<br\s*\/?>/gi, "")
    .replace(/\\\|/g, "|")
    .replace(/[\s*`\u200b]/g, "");

/** 差し込み ({0}・{name}・${x}・○○・<名前>・…・N・n・XX) で区切った部分。短い部分 (3 文字未満) は手がかりにしない */
const pieces = (text: string): string[] =>
  text
    .split(/\$?\{[^{}]*\}|%[sd]|[○〇◯●]+|<[^<>]*>|＜[^＜＞]*＞|\.{3}|…+|(?<![A-Za-z])(?:[XＸNＮ]+|[nｎ])(?![A-Za-z])/)
    .map(squash)
    .filter((p) => p.length >= 3);

const JAPANESE = /[ぁ-んァ-ヶ一-龠]/;

/** 画面に出す文らしい文字列 (日本語の文の終わり方をしている) */
const isSentence = (text: string): boolean => {
  const t = text.trim();
  return t.length >= 6 && JAPANESE.test(t) && (/[。？?！!]$/.test(t) || /(?:ください|ました|ません|ですか|ますか|できない|失敗)$/.test(t));
};

const MESSAGE_CALL = /\b(?:MsgBox|MessageBox\s*\.\s*Show|alert|confirm)\s*\(/g;
/** 画面ではなくログに出す行 */
const LOG_LINE = /\b(?:log|logger|trace|debug|console|eventlog)\w*\s*\.\s*\w+\s*\(/i;

export interface CodeMessage {
  value: string;
  line: number;
}

/** 対象ファイルが画面に出すメッセージ (日本語の文の文字列と、MsgBox / MessageBox.Show の 1 つ目の引数の日本語の文字列) */
export function codeMessages(file: CodeText): CodeMessage[] {
  const text = file.text.replace(/\r\n?/g, "\n");
  const literals = stringLiterals(file.path, text);
  const inCall = new Set<Literal>();
  for (const m of text.matchAll(MESSAGE_CALL)) {
    let depth = 0;
    let k = literals.findIndex((l) => l.end > m.index);
    for (let i = m.index + m[0].length; i < text.length; i++) {
      const literal = k === -1 ? undefined : literals[k];
      if (literal !== undefined && i >= literal.start) {
        inCall.add(literal);
        i = literal.end - 1;
        k++;
        continue;
      }
      const c = text[i] as string;
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && depth-- === 0) break;
      else if (c === "," && depth === 0) break;
    }
  }
  const found: CodeMessage[] = [];
  const lines = text.split("\n");
  let line = 0;
  let lineStart = 0;
  for (const literal of literals) {
    while (line + 1 < lines.length && lineStart + (lines[line] as string).length < literal.start) {
      lineStart += (lines[line] as string).length + 1;
      line++;
    }
    if (!(isSentence(literal.value) || (inCall.has(literal) && JAPANESE.test(literal.value)))) continue;
    if (!inCall.has(literal) && LOG_LINE.test(lines[line] as string)) continue;
    if (pieces(literal.value).length > 0) found.push({ value: literal.value, line: line + 1 });
  }
  return found;
}

/** 操作する部品 (WithEvents の宣言・フィールドの宣言。メソッドの中の Dim は見ない) */
const CONTROL_TYPES =
  "Button|TextBox|MaskedTextBox|RichTextBox|ComboBox|ListBox|CheckedListBox|CheckBox|RadioButton|DataGridView|DateTimePicker|MonthCalendar|NumericUpDown|ToolStripButton|ToolStripMenuItem|LinkLabel";
const VB_CONTROL = new RegExp(
  `^\\s*(?:Friend|Private|Public|Protected)\\s+(?:Shared\\s+|ReadOnly\\s+|WithEvents\\s+)*([\\w]+)\\s+As\\s+(?:New\\s+)?(?:[\\w.]+\\.)?(?:${CONTROL_TYPES})\\b`,
  "i",
);
const CS_CONTROL = new RegExp(
  `^\\s*(?:private|internal|public|protected)\\s+(?:static\\s+|readonly\\s+)*(?:[\\w.]+\\.)?(?:${CONTROL_TYPES})\\s+([\\w]+)\\s*(?:;|=)`,
);

/** 画面の部品の名前 (宣言の順) */
export function controlNames(file: CodeText): string[] {
  const language = commentLanguageOf(file.path);
  const pattern = language === "vb" ? VB_CONTROL : language === "csharp" ? CS_CONTROL : null;
  if (pattern === null) return [];
  return file.text.split(/\r\n|\n|\r/).flatMap((line) => {
    const name = pattern.exec(line)?.[1];
    return name === undefined ? [] : [name];
  });
}

// ---- 突き合わせ ----

/** 仕様書にあればよい章 (過去・やめたこと・これからのことを書く章は、コードに無くて当たり前) */
const isHistoryChapter = (chapter: string): boolean => /判断の記録|更新履歴|既知の制限|未実装/.test(chapter);


const column = (row: SpecTableRow, name: RegExp): string | undefined => {
  const index = row.header.findIndex((h) => name.test(h.normalize("NFKC")));
  return index === -1 ? undefined : row.cells[index];
};

/**
 * メッセージ一覧の「表示する文言」の列から文言だけを取り出す。「…」で始まればその中、そうでなければ括弧の説明
 * (「(タイトル「入力エラー」)」) の前の、最後の文の終わりまで (「失敗しました。と、次の行にエラーの内容」の後ろは説明)
 */
function messageText(cell: string): string {
  const text = cell.replace(/[`*]/g, "").trim();
  const quoted = /^「([\s\S]*?)」/.exec(text);
  if (quoted !== null) return quoted[1] as string;
  const before = text.replace(/[（(][\s\S]*$/, "");
  const end = Math.max(...["。", "？", "?", "！", "!"].map((c) => before.lastIndexOf(c)));
  // 文の終わりが無ければ、文言か説明 (「エラーの内容をそのまま」) かを見分けられない
  return end === -1 ? "" : before.slice(0, end + 1).trim();
}

/** 列の中の、コードの名前らしい語 (半角英数字と _。2 文字以上で英字を含む) */
const names = (cell: string): string[] =>
  [...cell.replace(/[（(][^）)]*[）)]/g, " ").matchAll(/(?<![\w.])[A-Za-z_][\w$#]*(?![\w.])/g)].map((m) => m[0]).filter((n) => n.length >= 2);

/** 1 つの仕様書・種類で挙げる件数の上限 (残りは件数だけ) */
const MAX_LISTED = 5;

const listed = (items: readonly string[]): string =>
  `${items.slice(0, MAX_LISTED).join("、")}${items.length > MAX_LISTED ? ` ほか ${items.length - MAX_LISTED} 件` : ""}`;

/** 仕様書とコードの具体的な値を突き合わせる。純粋関数 */
export function crosscheckSpecs(input: CrosscheckInput): DocsIssue[] {
  const mask = input.mask ?? ((t: string) => t);
  const issues: DocsIssue[] = [];
  // コードのどこかにあるか: 元の文字のままと、文字列をつないだもの (行をまたいで & でつないだ文言のため)
  const haystack = [
    ...input.code.map((f) => squash(f.text)),
    ...input.code.map((f) => squash(stringLiterals(f.path, f.text.replace(/\r\n?/g, "\n")).map((l) => l.value).join(""))),
  ].join("\n");
  const words = new Set<string>();
  const numbers = new Set<string>();
  for (const text of [...input.code.map((f) => f.text), input.schema ?? ""]) {
    for (const m of text.matchAll(/[A-Za-z_][\w$#]*/g)) words.add(m[0].toLowerCase());
    for (const m of text.normalize("NFKC").matchAll(/\d[\d,_]*(?:\.\d+)?/g)) numbers.add(m[0].replace(/[,_]/g, ""));
  }
  const allSpecs = input.specs.map((s) => squash(s.content)).join("\n");
  // 大文字小文字を区別しない (VB の名前・SQL の列名)
  const specWords = new Set([...allSpecs.matchAll(/[A-Za-z_][\w$#]*/g)].map((m) => m[0].toLowerCase()));

  for (const spec of input.specs) {
    const warn = (code: DocsIssueCode, line: number | null, message: string): void => {
      issues.push({ code, path: spec.path, line, message });
    };
    const tables = readSpecTables(spec.content);
    const chapters = new Set(readSpecProse(spec.content).map((p) => p.chapter));

    // コード → 仕様書
    if ([...chapters].some((c) => c.includes("メッセージ"))) {
      for (const file of spec.targets) {
        const seen = new Set<string>();
        const missing = codeMessages(file).filter((m) => {
          if (seen.has(m.value)) return false;
          seen.add(m.value);
          return pieces(m.value).some((p) => !allSpecs.includes(p));
        });
        if (missing.length === 0) continue;
        warn(
          "message-missing",
          null,
          `${file.path} の文言が仕様書にありません: ${listed(missing.map((m) => `「${mask(m.value.trim())}」(${m.line} 行目)`))} — 画面に出すメッセージなら、メッセージ一覧にコードの文言のまま足します`,
        );
      }
    }
    if ([...chapters].some((c) => c.includes("画面構成"))) {
      const controls = [...new Set(spec.targets.flatMap(controlNames))].filter((n) => !specWords.has(n.toLowerCase()));
      if (controls.length > 0) {
        warn("control-missing", null, `画面の部品が仕様書にありません: ${listed(controls)} — 画面構成の表に足します`);
      }
    }

    // 仕様書 → コード (探す先のコードが無ければ見ない)
    if (input.code.length === 0) continue;
    const unknownNames = new Map<string, number>();
    const addUnknown = (name: string, line: number): void => {
      if (!words.has(name.toLowerCase()) && !unknownNames.has(name)) unknownNames.set(name, line);
    };
    for (const row of tables) {
      if (isHistoryChapter(row.chapter) || isRetiredRow(row.cells)) continue;
      if (row.chapter.includes("メッセージ")) {
        const cell = column(row, /文言|メッセージ/);
        const message = cell === undefined ? "" : messageText(cell);
        const inCode = (text: string): boolean => pieces(text).every((p) => haystack.includes(p));
        // 数を定数から組み立てる文言 (「備考は {上限} 文字以内で」) は、その数がコードにあれば数を差し込みとみなす
        const withoutNumbers = message
          .normalize("NFKC")
          .replace(/\d[\d,]*(?:\.\d+)?/g, (n) => (numbers.has(n.replace(/,/g, "")) ? "{n}" : n));
        if (!inCode(message) && !inCode(withoutNumbers)) {
          warn("message-unknown", row.line, `メッセージ「${message}」は、コードに同じ文言が見つかりません`);
        }
      }
      const control = column(row, /コントロール名/);
      if (control !== undefined) for (const n of names(control)) addUnknown(n, row.line);
      const table = column(row, /^テーブル/);
      const field = column(row, /^列/);
      if (table !== undefined && field !== undefined) for (const n of [...names(table), ...names(field)]) addUnknown(n, row.line);
      if (row.chapter.includes("業務ルール") && /^\**[RS]-\d+\**$/.test((row.cells[0] ?? "").normalize("NFKC"))) {
        const rule = column(row, /ルール/);
        for (const n of rule === undefined ? [] : ruleNumbers(rule)) {
          if (!hasNumber(numbers, n)) warn("value-unknown", row.line, `業務ルールの値 ${n} は、コードに同じ数が見つかりません`);
        }
      }
    }
    // 処理の名前 (btnSave_Click のような、英小文字で始まり _ の後が大文字の名前)
    for (const { chapter, text, line } of readSpecProse(spec.content)) {
      if (isHistoryChapter(chapter)) continue;
      for (const m of text.matchAll(/(?<![\w.])[a-z]\w*_[A-Z][a-z]\w*(?![\w.])/g)) addUnknown(m[0], line);
    }
    const unknownByLine = [...unknownNames];
    if (unknownByLine.length > 0) {
      warn(
        "name-unknown",
        unknownByLine[0]?.[1] ?? null,
        `コードにもテーブル定義にも見つからない名前: ${listed(unknownByLine.map(([n, line]) => `${n} (${line} 行目)`))} — 名前を変えた・消したなら仕様書も直します`,
      );
    }
  }
  return issues;
}

/** 業務ルールの文の、しきい値らしい数 (3 桁以上。%・日付・時刻・ID の番号・M-1 などは除く) */
function ruleNumbers(rule: string): string[] {
  const text = rule.normalize("NFKC").replace(/\d{4}[/-]\d{1,2}(?:[/-]\d{1,2})?|\d{4}年|\d{1,2}:\d{2}/g, " ");
  return [
    ...new Set(
      [...text.matchAll(/(?<![\w.,-])(\d[\d,]*(?:\.\d+)?)(?!\s*[%\w]|[\d,.]*\d)/g)]
        .map((m) => (m[1] as string).replace(/,/g, ""))
        .filter((n) => n.replace(/\..*$/, "").length >= 3),
    ),
  ];
}

/** 同じ数か、境目の書き方の違い (1000000 以上 と > 999999) の数があるか。「100 万」のような単位は読まない */
function hasNumber(numbers: ReadonlySet<string>, value: string): boolean {
  if (numbers.has(value)) return true;
  if (value.includes(".")) return false;
  const n = Number(value);
  return Number.isSafeInteger(n) && (numbers.has(String(n + 1)) || numbers.has(String(n - 1)));
}

