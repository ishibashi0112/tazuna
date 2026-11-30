/**
 * tazuna migrate の純粋な部分 (0.40.0)。旧名 (slnmix / petari) で使っていたリポジトリを tazuna の名前にそろえるときの、
 * .gitignore への行の追加と、旧コマンドの呼び出しが残っている行の見つけ方。ファイル I/O はしない。
 *
 * - .gitignore: 旧名の状態ディレクトリ (.petari) の行の後に .tazuna の行を足す。旧名の行は消さない (.gitignore は git で
 *   ほかの PC の作業コピーにも届くが、.petari/ は作業コピーごとのもので、まだ移していない PC で履歴 (コードの写し) が
 *   git status に出てコミットされ得るため)。.tazuna を指す行がすでにあれば何もしない。ほかの行と改行コードは変えない
 * - 旧コマンド: `npx slnmix` / `npx petari`、package.json の scripts の値の中のコマンドの先頭の slnmix / petari と依存の
 *   キー、スクリプトや設定の中の slnmix.config.json の名前。どれも知らせるだけで、書き換えない (文書の文脈と依存の
 *   lockfile は人が確かめる)
 */
import { FORMER_TOOL_NAME, LEGACY_STATE_DIRECTORY, STATE_DIRECTORY, TOOL_NAME } from "../brand.ts";

/** パックの旧名 (slnmix 0.22.2 まで) */
export const FORMER_PACK_TOOL_NAME = "slnmix";

/** 旧名の状態ディレクトリを指す行 (`.petari` / `.petari/` / `/.petari/` / `**\/.petari/`。前後の空白は許す) */
const LEGACY_STATE_LINE = new RegExp(`^(\\s*(?:/|\\*\\*/)?)${escapeRegExp(LEGACY_STATE_DIRECTORY)}(/?)\\s*$`);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** .gitignore の行が指すものを比べる形 (前後の空白・先頭の / と **\/・末尾の / を外す) */
function ignoreKey(line: string): string {
  return line.trim().replace(/^(?:\/|\*\*\/)/, "").replace(/\/$/, "");
}

/**
 * .gitignore の旧名の状態ディレクトリの行の後に、新しい名前の行を足す。旧名の行が無い・新しい名前の行がすでに
 * あるなら null。line は旧名の行の行番号 (1 始まり)、added は足した行
 */
export function addStateDirectoryToGitignore(text: string): { text: string; line: number; before: string; added: string } | null {
  const lines: Array<{ body: string; eol: string }> = [];
  const re = /([^\r\n]*)(\r\n|\n|\r|$)/g;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const body = m[1] as string;
    const eol = m[2] as string;
    if (body === "" && eol === "") break;
    lines.push({ body, eol });
  }
  if (lines.some((l) => ignoreKey(l.body) === STATE_DIRECTORY)) return null;
  const index = lines.findIndex((l) => LEGACY_STATE_LINE.test(l.body));
  if (index < 0) return null;
  const legacy = lines[index] as { body: string; eol: string };
  const m = LEGACY_STATE_LINE.exec(legacy.body) as RegExpExecArray;
  const added = `${(m[1] as string).trimStart()}${STATE_DIRECTORY}${m[2] as string}`;
  const eol = legacy.eol !== "" ? legacy.eol : (lines.find((l) => l.eol !== "")?.eol ?? "\n");
  const out = lines.map((l, i) => (i === index ? `${l.body}${eol}${added}${l.eol}` : l.body + l.eol));
  return { text: out.join(""), line: index + 1, before: legacy.body.trim(), added };
}

export interface LegacyMention {
  /** 1 始まり */
  line: number;
  /** 見つけた文字 (`npx slnmix build` など) */
  found: string;
  /** 替えるもの */
  suggestion: string;
}

/**
 * 旧コマンドを tazuna のコマンドに読み替えた文字 (旧 slnmix / petari の互換パッケージと同じ読み替え)。next は旧コマンドの
 * 次の語 (サブコマンドかオプション)。petari は名前だけ、slnmix は build / init 以外を pack に
 */
export function suggestTazunaCommand(tool: string, next: string | undefined): string {
  const rest = next === undefined ? "" : ` ${next}`;
  if (tool === FORMER_TOOL_NAME || next === "build" || next === "init") return `${TOOL_NAME}${rest}`;
  return `${TOOL_NAME} pack${rest}`;
}

const NPX_LEGACY = new RegExp(`\\bnpx\\s+(?:(?:-y|--yes)\\s+)?(${FORMER_PACK_TOOL_NAME}|${FORMER_TOOL_NAME})(?![\\w.@-])(?:\\s+([\\w-]+))?`, "g");
/** package.json の scripts の値の中のコマンドの先頭の旧コマンド (`slnmix --task x`・`tsc && petari`) */
const SCRIPT_LEGACY = new RegExp(`(?:^|&&|\\|\\||;|\\|)\\s*(${FORMER_PACK_TOOL_NAME}|${FORMER_TOOL_NAME})(?![\\w.@-])(?:\\s+([\\w-]+))?`, "g");
/** package.json の依存の欄 */
const DEPENDENCY_SECTIONS = new Set(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);
const LEGACY_CONFIG_NAME = `${FORMER_PACK_TOOL_NAME}.config.json`;
/** 知らせる文字の長さの上限 (scripts の長い値) */
const FOUND_MAX_CHARS = 80;

interface JsonMember {
  /** トップレベルのキー (scripts・dependencies など) */
  section: string;
  key: string;
  value: string;
  /** キーの行 (1 始まり) */
  line: number;
}

/**
 * package.json のトップレベルの各オブジェクト (scripts・dependencies など) の、値が文字列のメンバー。JSON として壊れて
 * いても、読めた所まで返す (行の位置を保つため JSON.parse は使わない)
 */
function packageJsonMembers(text: string): JsonMember[] {
  const members: JsonMember[] = [];
  const stack: Array<{ key: string | null; object: boolean }> = [];
  let line = 1;
  let pendingKey: string | null = null;
  let keyLine = 1;
  let expectKey = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === "\n") {
      line++;
      i++;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let value = "";
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") {
        if (text[j] === "\\" && j + 1 < text.length) {
          value += text[j + 1];
          j += 2;
          continue;
        }
        value += text[j];
        j++;
      }
      i = j + 1;
      if (stack.at(-1)?.object === true && expectKey) {
        pendingKey = value;
        keyLine = line;
        expectKey = false;
        continue;
      }
      const section = stack.length === 2 ? stack[1]?.key : null;
      if (section !== null && section !== undefined && pendingKey !== null) members.push({ section, key: pendingKey, value, line: keyLine });
      pendingKey = null;
      continue;
    }
    if (c === "{" || c === "[") {
      stack.push({ key: pendingKey, object: c === "{" });
      pendingKey = null;
      expectKey = c === "{";
    } else if (c === "}" || c === "]") {
      stack.pop();
      pendingKey = null;
      expectKey = false;
    } else if (c === ",") {
      pendingKey = null;
      expectKey = stack.at(-1)?.object === true;
    }
    i++;
  }
  return members;
}

function shorten(s: string): string {
  return s.length <= FOUND_MAX_CHARS ? s : `${s.slice(0, FOUND_MAX_CHARS - 1)}…`;
}

/**
 * 1 ファイルの中の旧コマンドの呼び出し。path はルート相対 (`/` 区切り)。Markdown では `npx slnmix` などの
 * コマンドだけを見る (設定ファイルの名前は文書の説明であり得るため)。行の順
 */
export function findLegacyMentions(path: string, text: string): LegacyMention[] {
  const isPackageJson = /(?:^|\/)package\.json$/i.test(path);
  const isMarkdown = /\.(?:md|markdown)$/i.test(path);
  const found: LegacyMention[] = [];
  text.split(/\r\n|\n|\r/).forEach((line, i) => {
    for (const m of line.matchAll(NPX_LEGACY)) {
      found.push({ line: i + 1, found: m[0].trim(), suggestion: `npx ${suggestTazunaCommand(m[1] as string, m[2])}` });
    }
    if (!isMarkdown && line.includes(LEGACY_CONFIG_NAME)) {
      found.push({ line: i + 1, found: LEGACY_CONFIG_NAME, suggestion: `${TOOL_NAME}.config.json` });
    }
  });
  if (isPackageJson) {
    for (const member of packageJsonMembers(text)) {
      const shown = shorten(`"${member.key}": "${member.value}"`);
      if (DEPENDENCY_SECTIONS.has(member.section) && (member.key === FORMER_PACK_TOOL_NAME || member.key === FORMER_TOOL_NAME)) {
        found.push({ line: member.line, found: shown, suggestion: `"${TOOL_NAME}" に替えて npm install (lockfile も更新)` });
      } else if (member.section === "scripts") {
        for (const m of member.value.matchAll(SCRIPT_LEGACY)) {
          found.push({ line: member.line, found: shown, suggestion: suggestTazunaCommand(m[1] as string, m[2]) });
        }
      }
    }
  }
  return found.sort((a, b) => a.line - b.line);
}
