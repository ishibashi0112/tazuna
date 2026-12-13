/**
 * コード中のコメントの検査 (v0.37.0)。純粋関数。当てた結果の後に知らせるだけで、止めない (0.43.0 で厳しさ「厳格」を無くした)。
 *
 * changes.md が足した・変えた行のコメントだけを見る (すでにファイルにあった行・場所を移しただけの行は見ない)。
 * 見つけるもの:
 * - 変更の経緯 (history): 日付と「追加」「修正」などの組み合わせ、START / END・▼ などの印、「〜を追加した」の
 *   ような変更の語り、チケットの番号と「対応」。経緯は CHANGES の概要に書く (手順文 v10。概要はコミットの本文になる)
 * - コメントアウトしたコード (commented-code): コメントの中身がその言語のコードとして読めるもの (代入・End If・
 *   `;` で終わる行など)。使わなくなったコードは消す (前の中身は git に残る)
 * - Designer.vb / Designer.cs の、Windows フォーム デザイナーが読めない書き方 (designer): 条件分岐・繰り返し・
 *   ラムダ・AddHandler。デザイナーで開き直すと読めない・消える
 *
 * - 業務ルールの中身 (rule-text。docs/ 連携のあるプロジェクトだけ。0.43.0): 業務ルール・場面の ID に続けて中身を書いた
 *   コメント (「R-9: 数量が 0 以下は登録しない」)。コメントは ID だけにする (`' R-9`)。中身は仕様書のその ID の行にあり、
 *   コメントに写すとコードと食い違ったときに誤りが見えにくくなる (手順文 v22。受注入力の確かめでコメントの「0 以下」と
 *   コードの `qty < 0` が食い違った)
 *
 * 見分け方は行の文字だけで決める (意味は推測しない)。誤って知らせるより見逃す側に寄せる: 日付だけ・「変更する」のような今の決まりの説明は経緯にしない、英語の文らしいもの・日本語の
 * 文はコードにしない。ID だけのコメント (`' R-9`・`' R-10・R-11`) は指摘しない
 */
import { commentRegions, sourceLanguageOf, type SourceLanguage } from "./source-lexer.ts";
import { diffLines } from "./diff.ts";

export type CommentLanguage = SourceLanguage | "vb" | "sql";

const VB_EXTENSIONS = new Set([".vb", ".bas", ".cls", ".frm", ".ctl", ".vbs"]);

/** コメントを読める言語 (読めなければ undefined = 検査しない) */
export function commentLanguageOf(path: string): CommentLanguage | undefined {
  const ext = /\.[^./\\]+$/.exec(path)?.[0].toLowerCase();
  if (ext === undefined) return undefined;
  if (VB_EXTENSIONS.has(ext)) return "vb";
  if (ext === ".sql") return "sql";
  return sourceLanguageOf(path);
}

export interface LineComment {
  /** コメントの中身 (記号と前後の空白を除いたもの) */
  text: string;
  /** 行がコメントだけ (前にコードが無い) */
  whole: boolean;
  /** 説明用の文書コメント (/// ・''' ・/**)。コードかどうかを見ない */
  doc: boolean;
  /** コメントの始まりの位置 (行の中。複数あれば最初) */
  start: number;
}

/** 行ごとのコメント (無い行は null)。1 行に複数あればつなぐ */
export function lineComments(path: string, lines: readonly string[]): Array<LineComment | null> {
  const language = commentLanguageOf(path);
  const result: Array<LineComment | null> = lines.map(() => null);
  if (language === undefined) return result;
  if (language === "vb") {
    lines.forEach((line, i) => {
      result[i] = vbComment(line);
    });
    return result;
  }
  const text = lines.join("\n");
  const regions = language === "sql" ? sqlCommentRegions(text) : commentRegions(text, language);
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const lineAt = (index: number): number => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  for (const [start, end] of regions) {
    const first = lineAt(start);
    const last = lineAt(Math.max(start, end - 1));
    const raw = text.slice(start, end);
    const block = raw.startsWith("/*");
    const doc = raw.startsWith("///") || raw.startsWith("/**");
    for (let i = first; i <= last; i++) {
      const lineStart = starts[i] ?? 0;
      const line = lines[i] ?? "";
      const from = Math.max(start, lineStart) - lineStart;
      const to = Math.min(end, lineStart + line.length) - lineStart;
      let part = line.slice(from, to);
      if (block) {
        if (i === first) part = part.replace(/^\/\*+!?/, "");
        if (i === last) part = part.replace(/\*+\/$/, "");
        if (i !== first) part = part.replace(/^\s*\*(?!\/)/, "");
      } else {
        part = part.replace(/^(\/\/+|#+|--+)/, "");
      }
      const comment: LineComment = { text: part.trim(), whole: line.slice(0, from).trim() === "", doc, start: from };
      const previous = result[i];
      result[i] = previous === null || previous === undefined ? comment : { ...previous, text: `${previous.text} ${comment.text}`.trim() };
    }
  }
  return result;
}

/** VB の行のコメント (文字列の外の ' か、文の始まりの REM) */
function vbComment(line: string): LineComment | null {
  let inString = false;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (c === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (c === "'" || c === "‘" || c === "’") {
      const rest = line.slice(i + 1);
      return { text: rest.replace(/^['‘’]+/, "").trim(), whole: line.slice(0, i).trim() === "", doc: rest.startsWith("''"), start: i };
    }
    if ((c === "R" || c === "r") && /^rem(\s|$)/i.test(line.slice(i)) && /(^|:)\s*$/.test(line.slice(0, i))) {
      return { text: line.slice(i + 3).trim(), whole: line.slice(0, i).trim() === "", doc: false, start: i };
    }
  }
  return null;
}

/** SQL のコメントの範囲 (-- と /* *\/。文字列 '...' と識別子 "..." [...] の中は見ない) */
function sqlCommentRegions(text: string): Array<[number, number]> {
  const regions: Array<[number, number]> = [];
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === "'" || c === '"' || c === "[") {
      const close = c === "[" ? "]" : c;
      let j = i + 1;
      while (j < text.length) {
        if (text.charAt(j) === close) {
          if (close !== "]" && text.charAt(j + 1) === close) {
            j += 2;
            continue;
          }
          break;
        }
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if (c === "-" && text.charAt(i + 1) === "-") {
      const newline = text.indexOf("\n", i);
      const end = newline < 0 ? text.length : newline;
      regions.push([i, end]);
      i = end;
      continue;
    }
    if (c === "/" && text.charAt(i + 1) === "*") {
      const close = text.indexOf("*/", i + 2);
      const end = close < 0 ? text.length : close + 2;
      regions.push([i, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return regions;
}

// ---- 変更の経緯 ----

const DATE = String.raw`(?:(?:19|20)\d{2}\s*[/.\-年]\s*\d{1,2}\s*[/.\-月]\s*\d{1,2}\s*日?|(?:令和|平成|[RH])\s*\d{1,2}\s*[/.年]\s*\d{1,2}\s*[/.月]\s*\d{1,2}\s*日?|(?<!\d)20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?!\d))`;
const DATE_RE = new RegExp(DATE);
/** 変更の種類の語 (日本語と、経緯の印に使われる英語の略語・大文字の語) */
const CHANGE_JA = "追加|修正|変更|削除|改修|追記|改造|改定|新規作成|新規";
const CHANGE_MARK = `(?:${CHANGE_JA}|(?<![A-Za-z])(?:ADD|MOD|DEL|CHG|UPD|INS|FIX|Add|Mod|Del|Chg|Upd|Fix)(?![a-z]))`;
/** 日付の後ろの変更の種類 (英語の過去形も。日付と並べば経緯) */
const CHANGE_TAG = new RegExp(
  String.raw`(?:${CHANGE_JA}|(?<![A-Za-z])(?:ADD|MOD|DEL|CHG|UPD|INS|FIX|added|modified|changed|fixed|removed|deleted|updated|created)(?![A-Za-z]))(?=\s*(?:$|[\s:：)）\]】>＞」』,、。・/／\-]|した|しました|済|分|箇所|者|日|START|END|BEGIN|開始|終了|ここから|ここまで|↓|↑|▼|▲))`,
  "i",
);
const RANGE_MARK = "(?:START|END|BEGIN|Start|End|Begin|開始|終了|ここから|ここまで|↓+|↑+|▼+|▲+)";
const HISTORY_RULES: ReadonlyArray<{ re: RegExp; reason: string }> = [
  // 追加 START / ADD END / ▼修正▼ / ここから追加
  { re: new RegExp(String.raw`${CHANGE_MARK}\s*[-_=*]*\s*${RANGE_MARK}`), reason: "変更の範囲の印 (追加 START など)" },
  { re: new RegExp(String.raw`(?:START|END|BEGIN|ここから|ここまで|↓+|▼+)\s*[-_=*]*\s*${CHANGE_MARK}`), reason: "変更の範囲の印 (追加 START など)" },
  // 【追加】・<修正>・[ADD] (「[追加] ボタン」「(新規作成)」のような画面の表記・説明は指摘しない)
  {
    re: new RegExp(String.raw`【\s*${CHANGE_MARK}\s*】|[<＜《]\s*${CHANGE_MARK}\s*[>＞》]|\[\s*(?:ADD|MOD|DEL|CHG|UPD)\s*\]`),
    reason: "変更の印 (【追加】 など)",
  },
  // 文の終わりの「〜を追加した」「修正済み」(「追加した項目を保存する」のような説明は指摘しない)
  { re: /(?:追加|修正|変更|削除|改修|追記|置き換え|置換|書き換え|差し替え)(?:しました|した)\s*[。.]?\s*(?:[(（][^)）]*[)）])?\s*$/, reason: "変更の語り (〜を追加した など)" },
  { re: /(?:追加|修正|変更|削除|改修|対応)済み?\s*[。.]?\s*$/, reason: "変更の語り (修正済み など)" },
  { re: /^(?:変更|修正|改訂|更新)履歴\s*[:：]?\s*$/, reason: "変更履歴の見出し" },
  { re: /^(?:以前は|元々は|もともとは|昔は|旧(?:処理|コード|ロジック|実装)\s*(?:では|は|[:：]|$))/, reason: "変更の語り (以前は〜 など)" },
  { re: /から.+(?:に|へ)(?:変更|修正)(?:した|しました|済|。|$)/, reason: "変更の語り (〜から〜に変更 など)" },
  { re: /\b(?:was changed|changed from \S+ to|no longer used|old code|bug ?fix(?:ed)?|hot ?fix)\b/i, reason: "変更の語り (changed from など)" },
  { re: /\b(?:[Aa]dded|[Mm]odified|[Cc]hanged|[Ff]ixed|[Rr]emoved|[Uu]pdated) by [A-Z][a-z]+\b/, reason: "変更の語り (added by など)" },
  // #123 対応 / 障害 No.45 修正 / 不具合修正
  {
    re: /(?:#\d{2,}|No\.?\s?\d+|Issue\s*#?\d+|Ticket\s*#?\d+|(?<![A-Za-z])[A-Z]{2,}-\d+|(?:障害|不具合|バグ|課題|チケット)\s*(?:No\.?|番号|#)?\s*\d+)\s*(?:の)?\s*(?:対応|修正|fix)/i,
    reason: "チケット・障害の番号と対応",
  },
  { re: /^(?:不具合|バグ|障害)(?:修正|対応)\s*[。.]?\s*$/, reason: "チケット・障害の番号と対応" },
  { re: /(?<![A-Za-z])[Vv]er\.?\s?\d+(?:\.\d+)*\s*(?:で|にて)?\s*(?:追加|修正|変更|対応|削除)/, reason: "版と変更の種類" },
];

/** 日付と並んでも経緯の印にしない語 (日付を使った説明の文) */
const DATE_SENTENCE = /[はがをにでとものへやか]|から|まで|以降|以前|より|時点|現在/;

/** コメントの先頭の日付と担当者 (「2024-06-10 suzuki: クール便の追加料金」「2014/04/01 山田 税率8%対応」) */
const DATE_AUTHOR = new RegExp(
  String.raw`^[\s\-_=*#(（\[【]*${DATE}\s*[)）\]】]?\s+([A-Za-z][A-Za-z.]{1,15}|\p{Script=Han}{2,4}|[\p{Script=Katakana}ー]{2,8})(?:\s*[:：]\s*|\s+)\S`,
  "u",
);
/** 日付の後ろに来ても担当者ではない語 (「2019/10/01 以降 は」「2024-01-01 onwards the rate」) */
const NOT_AUTHOR = new Set(
  [
    "以降", "以前", "以後", "時点", "現在", "施行", "改正", "開始", "終了", "締め", "締日", "期限", "当日", "翌日", "前日", "基準", "適用",
    "予定", "時刻", "時間", "期間", "到着", "出荷", "納品", "受注", "発注", "請求", "支払", "入金",
    "to", "from", "until", "till", "through", "and", "or", "is", "was", "are", "onwards", "onward", "after", "before", "the", "at", "on",
    "in", "by", "as", "of", "for", "utc", "jst", "gmt", "am", "pm",
  ].map((w) => w.toLowerCase()),
);

/** コメントが変更の経緯なら理由、そうでなければ null */
export function historyReason(text: string): string | null {
  const t = text.trim();
  if (t === "") return null;
  const date = DATE_RE.exec(t);
  if (date !== null) {
    if (CHANGE_TAG.test(t)) return "日付と変更の種類";
    if (/(?:作成|更新|変更|修正|改訂)(?:日|者)/.test(t)) return "作成日・更新日の印";
    // 日付と短い名札だけ (「2024/01/05 山田」など)。日付を使った説明の文 (「2019/10/01 から軽減税率」) は指摘しない
    const rest = (t.slice(0, date.index) + t.slice(date.index + date[0].length)).replace(/[\s\-_=*:：()（）[\]【】<>＜＞]/g, "");
    if (rest.length <= 6 && !DATE_SENTENCE.test(rest)) return "日付の印";
    const author = DATE_AUTHOR.exec(t);
    if (author !== null && !NOT_AUTHOR.has((author[1] ?? "").toLowerCase())) return "日付と担当者";
  }
  for (const rule of HISTORY_RULES) if (rule.re.test(t)) return rule.reason;
  return null;
}

// ---- コメントアウトしたコード ----

const JAPANESE = /[぀-ヿ㐀-鿿豈-﫿ｦ-ﾟ]/;
/** 文字列リテラルを除いた中身 (日本語の文か・英語の文かを見るため) */
const withoutStrings = (text: string): string => text.replace(/"(?:[^"\\]|\\.|"")*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '""');
/** 小文字の語が 3 つ以上続く (英語の文らしい。コードではまれ) */
const PROSE = /(?:^|[\s,(])[a-z]{2,}\s+[a-z]{2,}\s+[a-z]{2,}(?:[\s,.;:)]|$)/;
/** 文書・ツール向けの印 (コードにしない) */
const DIRECTIVE = /^(?:TODO|FIXME|NOTE|XXX|HACK|BUG|eslint|@ts-|prettier|istanbul|c8\b|biome|noinspection|pylint|noqa|type:|pragma|region|endregion|#region|#endregion|<reference|-\*-|language=|@\w+|!)/i;

interface CodeRules {
  /** その言語の文の形 */
  shapes: readonly RegExp[];
  /** 英語の文らしくてもコードとみなす形 (End If・`;` で終わる・ブロックの `:` など) */
  strong: readonly RegExp[];
}

const VB_RULES: CodeRules = {
  shapes: [
    /^(?:Dim|ReDim(?:\s+Preserve)?|Const)\s+\w+(?:\s+As\s+|\s*=|\s*\(|\s*,)/i,
    /^(?:Private|Public|Protected|Friend|Shared|Overrides|Overridable)\s+(?:Shared\s+|Overrides\s+|ReadOnly\s+|WithEvents\s+)*(?:Sub|Function|Property|Const|Dim|Event|\w+\s+As)\b/i,
    /^(?:Sub|Function)\s+\w+\s*\(/i,
    /^End\s+(?:If|Sub|Function|Select|With|Try|Using|While|Property|Class|Module|SyncLock|Get|Set)\s*$/i,
    /^(?:Else|Next(?:\s+\w+)?|Loop(?:\s+(?:While|Until)\s+.+)?|Wend|Try|Finally)\s*$/i,
    /^(?:Else)?If\s+.+\s+Then(?:\s+.+)?$/i,
    /^Select\s+Case\s+\S/i,
    /^Case\s+(?:Else\s*$|["\d\w.]+(?:\s*,\s*["\d\w.]+)*\s*$)/i,
    /^For\s+(?:Each\s+)?\w+(?:\s+As\s+\w+)?\s+(?:=\s*.+\s+To\s+|In\s+)\S/i,
    /^Do\s+(?:While|Until)\s+\S/i,
    /^Catch(?:\s+\w+\s+As\s+\w[\w.]*)?\s*$/i,
    /^(?:Exit\s+(?:Sub|Function|For|Do|While|Try|Select)|Continue\s+(?:For|Do|While))\s*$/i,
    /^(?:Return|Throw)(?:\s+[\w."(].*)?$/i,
    /^Call\s+\w[\w.]*\s*\(/i,
    /^(?:Using|With|SyncLock)\s+\w[\w.]*\s*$/i,
    /^(?:AddHandler|RemoveHandler|RaiseEvent)\s+\w/i,
    /^(?:Me|MyBase|My)\.\w/i,
    /^(?:MsgBox|MessageBox\.Show|Console\.Write(?:Line)?|Debug\.Print|Debug\.WriteLine)\s*\(/i,
  ],
  strong: [
    /^End\s+\w+\s*$/i,
    /^(?:Next|Loop|Wend|Else|Try|Finally|Catch)\s*$/i,
    /\bThen\s*$/,
    /^Dim\s+\w+\s+As\s+\w/,
  ],
};
const C_RULES: CodeRules = {
  shapes: [
    /^[{}]+\s*;?$/,
    /^\}\s*(?:else|catch|finally)\b/,
    /^(?:if|for|foreach|while|switch|catch|using|lock|fixed)\s*\(.*\)\s*\{?\s*$/,
    /^(?:else|try|finally)\s*\{?\s*$/,
    /^(?:const|let|var)\s+[A-Za-z_$[{][\w$,\s\]}]*\s*(?::[^=]+)?=\s*\S/,
    /^(?:import|export)\s+(?:\{|\*|[\w$]+\s*(?:,|from)|default\s|type\s|const\s|function\s|class\s)/,
    /^(?:public|private|protected|internal|static|async|override|virtual|readonly)\s+[^]*[({;]\s*$/,
    /^(?:function|class|interface|enum|struct|func|type)\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\s*(?:\([^)]*\)[^{;]*\{?|\{|=.*|(?:extends|implements)\s.*\{)\s*;?\s*$/,
    /^(?:return|throw|await|yield|break|continue|goto)\b[^]*;\s*$/,
    /^(?:break|continue|return)\s*;?\s*$/,
  ],
  strong: [/;\s*$/, /^[{}]+;?$/, /\{\s*$/, /^\}/],
};
/** JSX の要素 (`{/* <Foo /> *\/}`。JS / TS だけ) */
const JSX_ELEMENT = /^<\/?[A-Za-z][\w.:-]*(?:\s[^>]*)?\/?>\s*$/;
const PYTHON_RULES: CodeRules = {
  shapes: [
    /^(?:def|class)\s+\w+\s*[(:]/,
    /^(?:if|elif|while|with|except)\b.*:\s*$/,
    /^for\s+[\w,\s()]+\s+in\s+\S.*:\s*$/,
    /^(?:else|try|finally)\s*:\s*$/,
    /^(?:import\s+[\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+)*|from\s+[\w.]+\s+import\s+[\w*,\s()]+)$/,
    /^(?:return|raise|yield|pass|break|continue)(?:\s+[\w."'(\[{].*)?$/,
    /^print\s*\(.*\)\s*$/,
  ],
  strong: [/^(?:def|class)\s+\w+\s*\(.*\)\s*(?:->.*)?:\s*$/, /^(?:for|while|if|elif|with)\s.+:\s*$/, /^(?:else|try|finally)\s*:\s*$/, /^(?:pass|break|continue)\s*$/],
};
const SQL_RULES: CodeRules = {
  shapes: [
    /^(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|DELETE|MERGE|FROM|WHERE|AND|OR|INNER\s+JOIN|LEFT\s+(?:OUTER\s+)?JOIN|JOIN|ORDER\s+BY|GROUP\s+BY|HAVING|SET|VALUES|EXEC|EXECUTE|DECLARE|CREATE|ALTER|DROP|TRUNCATE|UNION|BEGIN|COMMIT|ROLLBACK)\b(?:\s+\S|$)/,
    /^[A-Za-z_][\w.]*\s*,\s*$/,
  ],
  strong: [],
};
/** 代入 (左辺は英字の名前) */
const ASSIGNMENT = /^[A-Za-z_$][\w$.]*(?:\([^()]*\)|\[[^\]]*\])?\s*(?:=|\+=|-=|\*=|\/=|&=|:=|\?\?=|\|\|=)\s*[^=\s]/;
/** 文としての呼び出し (`foo(1)`・`obj.Method()`・`await foo();`) */
const CALL = /^(?:await\s+|new\s+)?[A-Za-z_$][\w$]*(?:(?:\?\.|\.)[A-Za-z_$][\w$]*)*(?:<[\w$.,\s]*>)?\(.*\)\s*;?\s*$/;
/** VB の名前のつながりだけの文 (`Me.Close`・`conn.Dispose()`) */
const VB_MEMBER_STATEMENT = /^[A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)+(?:\(.*\))?\s*$/;

/** コメントの中身がその言語のコードなら理由、そうでなければ null */
export function commentedCodeReason(text: string, language: CommentLanguage): string | null {
  const t = text.trim();
  if (t === "" || (t.length < 2 && !/^[{}]$/.test(t)) || DIRECTIVE.test(t)) return null;
  const bare = withoutStrings(t);
  const english = PROSE.test(bare);
  const japanese = JAPANESE.test(bare);
  const rules = language === "vb" ? VB_RULES : language === "python" ? PYTHON_RULES : language === "sql" ? SQL_RULES : C_RULES;
  if (language === "sql") return !english && !japanese && rules.shapes.some((re) => re.test(t)) ? "コメントアウトしたコード" : null;
  // 構文の形 (End If・if (...) { など) は日本語の名前を含んでもコード。英語の文らしければ強い形だけ
  const shaped = rules.shapes.some((re) => re.test(t)) || (language === "js" && JSX_ELEMENT.test(t));
  if (shaped && (!english || rules.strong.some((re) => re.test(t)))) return "コメントアウトしたコード";
  if (english || japanese) return null;
  if (ASSIGNMENT.test(t)) return "コメントアウトしたコード (代入)";
  if (CALL.test(t)) return "コメントアウトしたコード (呼び出し)";
  if (language === "vb" ? VB_MEMBER_STATEMENT.test(t) : /;\s*$/.test(t) && /[=().]/.test(t)) return "コメントアウトしたコード";
  return null;
}

// ---- Designer ----

const isDesignerPath = (path: string): boolean => /\.designer\.(?:vb|cs)$/i.test(path);
const DESIGNER_VB: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /^(?:If|ElseIf|For|While|Do|Try|Select\s+Case|Using)\b/i, reason: "条件分岐・繰り返し・例外処理" },
  { re: /\b(?:Function|Sub)\s*\(/i, reason: "ラムダ式" },
  { re: /^(?:AddHandler|RemoveHandler)\b/i, reason: "AddHandler" },
];
const DESIGNER_CS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /^(?:if|else|for|foreach|while|do|try|switch|using)\b/, reason: "条件分岐・繰り返し・例外処理" },
  { re: /=>|\bdelegate\s*\(/, reason: "ラムダ式" },
];

// ---- 検査 ----

export type CommentIssueKind = "history" | "commented-code" | "designer" | "rule-text";

export const COMMENT_ISSUE_LABELS: Readonly<Record<CommentIssueKind, string>> = {
  history: "変更の経緯",
  "commented-code": "コメントアウトしたコード",
  designer: "デザイナーが読めない書き方",
  "rule-text": "業務ルールの中身",
};

/** 業務ルール・場面の ID (「R-1 例2」も)。後ろに数字・「-数字」・「.」が続くものは別の番号 */
const ID_TOKEN = String.raw`[RS]-\d{1,4}(?![\d.]|-\d)(?:\s*例\d{1,3})?`;
/** コメントの先頭の ID の並び (「R-10・R-11」「R-10, R-11」「R-10 R-11」) */
const LEADING_IDS = new RegExp(`^${ID_TOKEN}(?:\\s*[、,・/／]?\\s*${ID_TOKEN})*`);

/** コメントが ID だけ (業務ルールのコメントの書き方。手順文 v22) */
export function isIdOnlyComment(text: string): boolean {
  const m = LEADING_IDS.exec(text);
  return m !== null && text.slice(m[0].length).trim() === "";
}

/**
 * 業務ルール・場面の ID に続けて中身を書いたコメントか (「R-9: 数量が…」「R-9 数量が…」)。ID だけ・ID で始まらないものは null。
 * ID の後に区切り (空白か「:」) が無いもの (「R-3abc」) は別の書き方とみなす
 */
export function ruleTextReason(text: string): string | null {
  const m = LEADING_IDS.exec(text);
  if (m === null) return null;
  const rest = text.slice(m[0].length);
  if (rest.trim() === "" || !/^(?:\s*[:：]|\s)/.test(rest)) return null;
  return "ID に続けて業務ルールの中身を書いている";
}

export interface CommentIssue {
  kind: CommentIssueKind;
  /** ルートからの相対 */
  path: string;
  /** 変更後の行番号 (1 から) */
  line: number;
  /** 変更後の行 (表示するときは伏せる) */
  text: string;
  reason: string;
}

export interface CommentFile {
  path: string;
  /** 変更前の行 (新しく作るなら null) */
  before: readonly string[] | null;
  /** 変更後の行 (消すなら null。検査しない) */
  after: readonly string[] | null;
}

/**
 * 変更後の行のうち、足した・変えた行 (0 から)。字下げを変えただけ・場所を移しただけの行 (消した行と同じ文字の行) は
 * 数えない (verify の印と同じ)
 */
export function addedLineIndexes(before: readonly string[] | null, after: readonly string[]): number[] {
  const a = before ?? [];
  const added: number[] = [];
  const removed = new Map<string, number>();
  for (const op of diffLines(a, after)) {
    if (op.kind === "ins") added.push(op.b);
    else if (op.kind === "del") {
      const key = (a[op.a] ?? "").trim();
      if (key !== "") removed.set(key, (removed.get(key) ?? 0) + 1);
    }
  }
  return added.filter((i) => {
    const key = (after[i] ?? "").trim();
    if (key === "") return false;
    const n = removed.get(key) ?? 0;
    if (n === 0) return true;
    removed.set(key, n - 1);
    return false;
  });
}

export interface CheckCommentsOptions {
  /** 業務ルールの中身のコメント (rule-text) も見る (docs/ 連携のあるプロジェクト) */
  ruleIds?: boolean;
}

/** 行のコメントの指摘 (indexes の行だけ。designer は Designer のファイルでコメントの外のコードも見る) */
function inspectLines(
  path: string,
  lines: readonly string[],
  indexes: readonly number[],
  options: CheckCommentsOptions,
  withDesigner: boolean,
): CommentIssue[] {
  const issues: CommentIssue[] = [];
  const language = commentLanguageOf(path);
  if (language === undefined || indexes.length === 0) return issues;
  const comments = lineComments(path, lines);
  const designer = withDesigner && isDesignerPath(path) ? (language === "vb" ? DESIGNER_VB : DESIGNER_CS) : null;
  for (const index of indexes) {
    const text = lines[index] ?? "";
    const comment = comments[index] ?? null;
    const push = (kind: CommentIssueKind, reason: string): void => {
      issues.push({ kind, path, line: index + 1, text, reason });
    };
    if (comment !== null) {
      const history = historyReason(comment.text);
      if (history !== null) {
        push("history", history);
        continue;
      }
      const ruleText = options.ruleIds === true ? ruleTextReason(comment.text) : null;
      if (ruleText !== null) {
        push("rule-text", ruleText);
        continue;
      }
      if (comment.whole && !comment.doc) {
        const code = commentedCodeReason(comment.text, language);
        if (code !== null) {
          push("commented-code", code);
          continue;
        }
      }
    }
    if (designer !== null) {
      const code = (comment === null ? text : text.slice(0, comment.start)).trim();
      const hit = code === "" ? undefined : designer.find((r) => r.re.test(code));
      if (hit !== undefined) push("designer", hit.reason);
    }
  }
  return issues;
}

/** 足した・変えた行のコメントの指摘 (ファイルの順・行の順) */
export function checkComments(files: readonly CommentFile[], options: CheckCommentsOptions = {}): CommentIssue[] {
  const issues: CommentIssue[] = [];
  for (const file of files) {
    if (file.after === null || commentLanguageOf(file.path) === undefined) continue;
    issues.push(...inspectLines(file.path, file.after, addedLineIndexes(file.before, file.after), options, true));
  }
  return issues;
}

// ---- 今あるコメントの一覧 (tazuna comments。0.44.0) ----

/** 一覧で数える種類 (Designer の書き方はコメントではないので数えない) */
export type ScannedCommentKind = Exclude<CommentIssueKind, "designer">;
export const SCANNED_COMMENT_KINDS: readonly ScannedCommentKind[] = ["history", "commented-code", "rule-text"];

export interface CommentScanFile {
  /** ルートからの相対 */
  path: string;
  lines: readonly string[];
}

export interface CommentScanSummary {
  path: string;
  /** 空でない行 */
  lines: number;
  /** そのうちコメントのある行 */
  comments: number;
  /** 種類ごとの指摘の行の数 */
  counts: Record<ScannedCommentKind, number>;
}

export interface CommentScan {
  /** コメントを読める言語のファイルだけ (渡した順) */
  files: CommentScanSummary[];
  /** 指摘 (ファイルの順・行の順。designer は入れない) */
  issues: CommentIssue[];
}

/**
 * 今あるコメントを、当てるときの検査と同じ見分け方で数える (純粋)。ファイルのすべての行を見る
 * (当てるときは changes.md が足した・変えた行だけ)。コードを言い直しているだけ・コードと食い違うコメントは見分けない
 */
export function scanComments(files: readonly CommentScanFile[], options: CheckCommentsOptions = {}): CommentScan {
  const summaries: CommentScanSummary[] = [];
  const issues: CommentIssue[] = [];
  for (const file of files) {
    if (commentLanguageOf(file.path) === undefined) continue;
    const indexes: number[] = [];
    file.lines.forEach((line, i) => {
      if (line.trim() !== "") indexes.push(i);
    });
    const comments = lineComments(file.path, file.lines);
    const found = inspectLines(file.path, file.lines, indexes, options, false);
    const counts: Record<ScannedCommentKind, number> = { history: 0, "commented-code": 0, "rule-text": 0 };
    for (const issue of found) {
      if (issue.kind !== "designer") counts[issue.kind] += 1;
    }
    summaries.push({
      path: file.path,
      lines: indexes.length,
      comments: indexes.filter((i) => (comments[i]?.text ?? "") !== "").length,
      counts,
    });
    issues.push(...found);
  }
  return { files: summaries, issues };
}

/** 指摘の行の合計 */
export const flaggedCount = (summary: CommentScanSummary): number =>
  SCANNED_COMMENT_KINDS.reduce((n, kind) => n + summary.counts[kind], 0);

/** 整理を頼む順 (指摘の多い順、同じならコメントの多い順、パスの順) */
export function sortForCleanup(summaries: readonly CommentScanSummary[]): CommentScanSummary[] {
  return [...summaries].sort(
    (a, b) => flaggedCount(b) - flaggedCount(a) || b.comments - a.comments || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
}

/**
 * チャットに頼む文 (コメントだけを整理し、コードは変えない)。手順文の「コード中のコメント」は変更する範囲の外のコメントに
 * 触れさせないので、ファイルを名指しして範囲にする
 */
export function buildCleanupRequest(path: string, options: CheckCommentsOptions = {}): string {
  const kinds = [
    "変更の経緯 (日付・担当者・START / END の印など) とコメントアウトしたコードは消す",
    ...(options.ruleIds === true ? ["業務ルールのコメントは ID だけにする (中身が仕様書のその ID の行に無ければ、仕様書にも書く)"] : []),
    "コードを読めば分かることを言い直しているだけのコメントは消す",
    "今のコードと食い違うコメントは、コードに合わせて直す",
    "「なぜそうするか」(業務上の決まり・外部の制約・回避策の理由) のコメントは残す",
  ];
  return [
    `${path} のコメントを、手順文の「コード中のコメント」に合わせて整理してください。このファイルのコメントすべてが今回の変更の範囲です。`,
    "コードは 1 行も変えないでください (コメントだけの行を消すのと、行末のコメントを外すのは構いません)。",
    ...kinds.map((k) => `- ${k}`),
    "仕様書を変えないときは、CHANGES の概要の 2 行目に「docs: 変更なし (コメントの整理)」と書いてください。",
  ].join("\n");
}

export interface CommentStats {
  /** 足した・変えた行 (空行を除く。コメントを読める言語のファイルだけ) */
  lines: number;
  /** そのうちコメントのある行 */
  comments: number;
  /** 変更の経緯の行 */
  history: number;
  /** コメントアウトしたコードの行 */
  commentedCode: number;
}

/** 足した行のコメントの数 (verify の報告。procedure-v10-eval の count-comments.mjs と同じ考え方) */
export function commentStats(files: readonly CommentFile[]): CommentStats {
  const stats: CommentStats = { lines: 0, comments: 0, history: 0, commentedCode: 0 };
  for (const file of files) {
    if (file.after === null) continue;
    const language = commentLanguageOf(file.path);
    if (language === undefined) continue;
    const added = addedLineIndexes(file.before, file.after);
    if (added.length === 0) continue;
    const comments = lineComments(file.path, file.after);
    for (const index of added) {
      stats.lines += 1;
      const comment = comments[index] ?? null;
      if (comment === null || comment.text === "") continue;
      stats.comments += 1;
      if (historyReason(comment.text) !== null) stats.history += 1;
      else if (comment.whole && !comment.doc && commentedCodeReason(comment.text, language) !== null) stats.commentedCode += 1;
    }
  }
  return stats;
}

/** 「12.5%」(行が無ければ「-」) */
export const commentRatio = (stats: CommentStats): string =>
  stats.lines === 0 ? "-" : `${((stats.comments / stats.lines) * 100).toFixed(1)}%`;

/** verify の報告の 1 行 */
export function describeCommentStats(stats: CommentStats): string {
  const parts = [`足した行 ${stats.lines} のうちコメント ${stats.comments} 行 (${commentRatio(stats)})`];
  if (stats.history > 0) parts.push(`変更の経緯 ${stats.history}`);
  if (stats.commentedCode > 0) parts.push(`コメントアウトしたコード ${stats.commentedCode}`);
  return parts.join("・");
}

// ---- 表示とレポート ----

const LINE_TEXT_MAX = 160;
const clip = (text: string): string => {
  const t = text.trim();
  return t.length > LINE_TEXT_MAX ? `${t.slice(0, LINE_TEXT_MAX)}…` : t;
};

/** 同じ種類・続いた行をまとめる (コメントアウトした数行のコードを 1 つにする) */
function groupIssues(issues: readonly CommentIssue[]): Array<{ first: CommentIssue; last: CommentIssue; lines: CommentIssue[] }> {
  const groups: Array<{ first: CommentIssue; last: CommentIssue; lines: CommentIssue[] }> = [];
  for (const issue of issues) {
    const g = groups[groups.length - 1];
    if (g !== undefined && g.last.path === issue.path && g.last.kind === issue.kind && issue.line === g.last.line + 1) {
      g.last = issue;
      g.lines.push(issue);
    } else {
      groups.push({ first: issue, last: issue, lines: [issue] });
    }
  }
  return groups;
}

const lineRange = (g: { first: CommentIssue; last: CommentIssue }): string =>
  g.first.line === g.last.line ? `${g.first.line} 行目` : `${g.first.line}〜${g.last.line} 行目`;

/** 直し方 (AI に頼む文と端末の案内で同じもの) */
export const COMMENT_FIXES: Readonly<Record<CommentIssueKind, string>> = {
  history: "変更の経緯 (日付・担当者・追加 / 修正の印) はコメントに書かず、CHANGES の概要に書きます (概要はコミットのメッセージになります)",
  "commented-code": "使わなくなったコードはコメントで残さず消します (前の中身は git に残ります)",
  designer:
    "Windows フォーム デザイナーが読めない書き方です (デザイナーで開き直すと読めない・消える)。イベントの処理・条件分岐はフォームのコードのファイル (Designer の付かない方) に書きます",
  "rule-text":
    "業務ルールのコメントは ID だけにします (例: ' R-9)。ルールの中身は仕様書のその ID の行に書きます (コメントに写すと、コードと食い違ったときに誤りが見えにくくなります)",
};

/** 端末の表示 (行は伏せてから渡す) */
export function describeCommentIssues(issues: readonly CommentIssue[], maskLine: (text: string) => string, max = 12): string[] {
  const groups = groupIssues(issues);
  const lines: string[] = [];
  for (const g of groups.slice(0, max)) {
    lines.push(`  ${g.first.path} ${lineRange(g)} (${COMMENT_ISSUE_LABELS[g.first.kind]}): ${clip(maskLine(g.first.text))}`);
  }
  if (groups.length > max) lines.push(`  ほか ${groups.length - max} か所`);
  return lines;
}

// ---- ID を指すコメント (tazuna docs check) ----

export interface CommentIdRef {
  id: string;
  path: string;
  line: number;
  /** コメントが ID だけ (業務ルールのコメントの書き方) か、「R-3: …」の形で始まる (0.42.0 までの書き方) */
  leading: boolean;
  text: string;
}

const COMMENT_ID = /(?<![A-Za-z0-9_-])([RS])-(\d{1,4})(?![\d.]|-\d)/g;

/** コメントの中の業務ルール・場面の ID (テストのファイルは id-refs.ts で見る) */
export function findCommentIdRefs(path: string, lines: readonly string[]): CommentIdRef[] {
  const refs: CommentIdRef[] = [];
  if (!lines.some((l) => /[RS]-\d/.test(l))) return refs;
  lineComments(path, lines).forEach((comment, i) => {
    if (comment === null) return;
    const seen = new Set<string>();
    for (const m of comment.text.matchAll(COMMENT_ID)) {
      const id = `${m[1]}-${Number.parseInt(m[2] ?? "0", 10)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const leading = isIdOnlyComment(comment.text) || ((m.index ?? 0) === 0 && /^\s*[:：]/.test(comment.text.slice(m[0].length)));
      refs.push({ id, path, line: i + 1, leading, text: comment.text });
    }
  });
  return refs;
}
