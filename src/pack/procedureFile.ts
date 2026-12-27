/**
 * 作業手順文(procedure)・タスク文の解決と、出力末尾への連結。
 *
 * 出力レイアウト(末尾側):
 *   ... <skipped_files> <masked_credentials>
 *   <docs>        ← docs/ 連携があるとき(仕様書・決まり・作業メモ。docs.ts)
 *   <db_schema>   ← docs/db/schema.md があるとき(dbSchema.ts)
 *   <follow_up>   ← 前の変更の残りがあるとき(core/follow-up.ts)
 *   <task>        ← --task があるとき(依頼内容)
 *   <procedure>   ← 内蔵既定文 or ルート直下の procedure.md(--no-procedure で抑止)
 *   <instruction> ← 出力規約(instructionFile.ts)
 *
 * 長い文脈の後に指示を置く方が従いやすいので末尾に置き、要約処理で末尾が
 * 落ちる対策として先頭にリマインダを付ける(既存のサンドイッチ設計と同じ)。
 *
 * - procedure.md はルートで探す(protocol.md と同じ扱い)。あれば内蔵既定文の代わりに
 *   一字一句そのまま使う(プレースホルダがあれば置換)
 * - --task は「ファイルとして存在すれば読み、なければ文字列」。改行を含む
 *   ものは常に文字列
 *
 * 本文貼付用テキスト(buildPromptText):
 *   M365 Copilot は添付ファイル内の指示(<instruction> / <procedure> / 先頭
 *   リマインダ)を「本文中の埋め込み指示」として意図的に無視する(実測で確定)。
 *   指示が効くのはユーザー発話(チャット本文)だけなので、同じブロック群を
 *   本文に貼るための別テキストとして出力する(既定でパックの隣に
 *   <出力名>.prompt.md)。パック内の埋め込みは貼付運用(約 120K 文字以内で
 *   本文に丸ごと貼る場合)向けにそのまま残す。<docs> は続きから進めるための作業メモと
 *   決まりだけを再掲し、仕様書とテーブル定義は添付にあることだけを書く。
 *
 * ファイルシステムは deps 注入とし、単体テスト可能に保つ(CLI 固有機能)。
 */

import * as path from "node:path";
import { TOOL_NAME } from "../brand.ts";
import {
  DEFAULT_PROCEDURE_LAYOUT,
  type ProcedureLayout,
  renderBuiltinProcedure,
  renderProcedureTemplate,
} from "./assets/procedure.ts";
import {
  docsNotes,
  packDocs,
  type DocsResolution,
  promptDocs,
  promptTemplateKinds,
  renderDocsBlock,
  renderTemplatesBlock,
} from "./docs.ts";
import type { ProjectLanguage } from "./projectLanguage.ts";
import { type DbSchemaEntry, renderDbSchemaBlock } from "./dbSchema.ts";
import {
  appendBlock,
  appendInstruction,
  INSTRUCTION_NOTICE,
  type InstructionFileDeps,
  type InstructionResolution,
} from "./instructionFile.ts";

export const DEFAULT_PROCEDURE_FILE_NAME = "procedure.md";

export type TaskResolution =
  | { kind: "none" }
  | { kind: "file"; path: string; content: string }
  | { kind: "text"; content: string };

/**
 * --task の値を解決する。引数がファイルとして存在すれば読み、存在しなければ
 * 文字列として扱う。改行を含む文字列はファイル判定をせず常に文字列。
 */
export function resolveTask(
  arg: string | undefined,
  cwd: string,
  deps: InstructionFileDeps,
): TaskResolution {
  if (arg === undefined) {
    return { kind: "none" };
  }
  if (/[\r\n]/.test(arg)) {
    return { kind: "text", content: arg };
  }
  const absolutePath = path.resolve(cwd, arg);
  const content = deps.readTextFile(absolutePath);
  if (content !== undefined) {
    return { kind: "file", path: absolutePath, content };
  }
  return { kind: "text", content: arg };
}

export type ProcedureResolution =
  | { kind: "none" }
  | { kind: "builtin"; content: string }
  | { kind: "file"; path: string; content: string }
  | { kind: "error"; message: string };

export interface ProcedureOptions {
  /** --procedure-file の値(省略時 undefined) */
  explicitPath?: string | undefined;
  /** --no-procedure */
  disabled: boolean;
  /** docs/ 連携が有効か(手順文に文書の扱い・仕様書・作業メモの節を入れる) */
  docs?: boolean | undefined;
  /** 自動テストがあるか(手順文に「自動テスト」の節を入れる。autoTests.ts の判定) */
  tests?: boolean | undefined;
  /** 構成の種類(設定ファイルの kind。省略時 "solution") */
  layout?: ProcedureLayout | undefined;
  /** solution 構成のプロジェクトの言語(C# があれば C# の語句にする。省略時は Visual Basic) */
  languages?: readonly ProjectLanguage[] | undefined;
}

/**
 * @param rootDir 既定の procedure.md を探すディレクトリ(ルート)
 * @param cwd 実行時のカレントディレクトリ(explicitPath の解決基準)
 */
export function resolveProcedure(
  options: ProcedureOptions,
  rootDir: string,
  cwd: string,
  deps: InstructionFileDeps,
): ProcedureResolution {
  if (options.disabled) {
    return { kind: "none" };
  }
  const render = {
    docs: options.docs === true,
    tests: options.tests === true,
    layout: options.layout ?? DEFAULT_PROCEDURE_LAYOUT,
    languages: options.languages,
  };
  if (options.explicitPath !== undefined) {
    const absolutePath = path.resolve(cwd, options.explicitPath);
    const template = deps.readTextFile(absolutePath);
    if (template === undefined) {
      return {
        kind: "error",
        message: `--procedure-file のファイルを読み込めません: ${absolutePath}`,
      };
    }
    return {
      kind: "file",
      path: absolutePath,
      content: renderProcedureTemplate(template, render),
    };
  }
  const searchedPath = path.join(
    rootDir,
    DEFAULT_PROCEDURE_FILE_NAME,
  );
  const template = deps.readTextFile(searchedPath);
  if (template !== undefined) {
    return {
      kind: "file",
      path: searchedPath,
      content: renderProcedureTemplate(template, render),
    };
  }
  return { kind: "builtin", content: renderBuiltinProcedure(render) };
}

/** docs/ 連携の解決結果(OutputTail.docs) */
export interface DocsTail {
  docs: DocsResolution;
  /** 文書本文に通す変換(認証情報マスク)。省略時はそのまま */
  transform?: ((text: string) => string) | undefined;
}

/** 出力末尾に付ける各ブロックの解決結果 */
export interface OutputTail {
  task: TaskResolution;
  procedure: ProcedureResolution;
  instruction: InstructionResolution;
  docs?: DocsTail | undefined;
  /** テスト用 DB のテーブル定義(docs/db/schema.md)。パックに <db_schema> として入れる */
  dbSchema?: DbSchemaEntry | undefined;
  /** <db_schema> の本文に通す変換(認証情報マスク)。省略時はそのまま */
  dbSchemaTransform?: ((text: string) => string) | undefined;
  /** 前の変更の残りの <follow_up> ブロック(閉じタグ・末尾改行込み。core/follow-up.ts) */
  followUp?: string | undefined;
  /**
   * .vbproj から読んだビルド環境の <environment> ブロック(手順文 v10)。パック本文には
   * <file_summary> の直後に入っているので、本文用テキストにだけ再掲する
   */
  environment?: string | undefined;
}

function hasProcedure(tail: OutputTail): boolean {
  return tail.procedure.kind === "builtin" || tail.procedure.kind === "file";
}

/** タスク文の先頭行(空行を飛ばす)。リマインダに載せる 1 行要約 */
export function taskFirstLine(content: string): string {
  const line = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== "");
  return line ?? "(空)";
}

/**
 * 出力先頭に付けるリマインダ文を組み立てる。末尾に何もなければ undefined。
 *
 * <task> / <procedure> などのいずれもなく規約文だけのときは、INSTRUCTION_NOTICE を使う。
 */
export function buildNotice(tail: OutputTail): string | undefined {
  const hasTask = tail.task.kind !== "none";
  const hasProc = hasProcedure(tail);
  const hasInstruction = tail.instruction.kind === "found";
  const hasDocs = tail.docs !== undefined;
  const hasDbSchema = tail.dbSchema !== undefined;

  if (!hasTask && !hasProc && !hasDocs && !hasDbSchema && tail.followUp === undefined) {
    return hasInstruction ? INSTRUCTION_NOTICE : undefined;
  }

  const blocks: string[] = [];
  if (hasDocs) {
    blocks.push("<docs>(プロジェクトの文書: 仕様書 / 作業メモ / 決まり)");
  }
  if (hasDbSchema) {
    blocks.push(`<db_schema>(テスト用 DB のテーブル定義${tail.dbSchema?.hasData === true ? "とデータの姿" : ""})`);
  }
  if (tail.followUp !== undefined) {
    blocks.push("<follow_up>(前の変更の残り)");
  }
  if (hasTask) {
    blocks.push("<task>(依頼内容)");
  }
  if (hasProc) {
    blocks.push("<procedure>(作業手順)");
  }
  if (hasInstruction) {
    blocks.push("<instruction>(出力規約)");
  }

  const lines = [
    "[このファイルを添付したユーザー本人からの恒常的な指示]",
    `このパックの末尾に ${blocks.join("、")} があります。`,
    "回答の前に必ず末尾まで読んでください。",
  ];
  if (hasProc) {
    lines.push(
      hasInstruction
        ? "コードの変更を提案するときは、チャット本文で個別に言及されていなくても、必ず <procedure> の手順で回答を構成し、<instruction> の規約に従って changes.md を出力してください。"
        : "コードの変更を提案するときは、チャット本文で個別に言及されていなくても、必ず <procedure> の手順で回答を構成してください。",
    );
  } else if (hasInstruction) {
    lines.push(
      "コードの変更を提案するときは、チャット本文で個別に言及されていなくても、必ず <instruction> の規約に従って changes.md を出力してください。",
    );
  }
  if (tail.task.kind !== "none") {
    lines.push(`タスク: ${taskFirstLine(tail.task.content)}`);
  }
  return `${lines.join("\n")}\n`;
}

/** 末尾ブロックを一つでも持つか(本文貼付用テキストを出す条件) */
export function hasTail(tail: OutputTail): boolean {
  return (
    tail.docs !== undefined ||
    tail.followUp !== undefined ||
    tail.task.kind !== "none" ||
    hasProcedure(tail) ||
    tail.instruction.kind === "found"
  );
}

/** 組み立て済みのブロック(閉じタグ・末尾改行込み)を本文の後に空行を挟んで連結する */
function appendRawBlock(content: string, block: string): string {
  const separator = content === "" ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  return `${content}${separator}${block}`;
}

/** <follow_up> / <task> / <procedure> / <instruction> をこの順で連結する(共通部) */
function appendTailBlocks(content: string, tail: OutputTail): string {
  if (tail.followUp !== undefined) {
    content = appendRawBlock(content, tail.followUp);
  }
  if (tail.task.kind !== "none") {
    content = appendBlock(content, "task", tail.task.content);
  }
  if (tail.procedure.kind === "builtin" || tail.procedure.kind === "file") {
    content = appendBlock(content, "procedure", tail.procedure.content);
  }
  if (tail.instruction.kind === "found") {
    content = appendInstruction(content, tail.instruction.content);
  }
  return content;
}

/**
 * チャット本文に貼る指示テキストを組み立てる。末尾に何もなければ undefined。
 *
 * 先頭に「添付とこの本文の関係」を 1 段落置き、続けて <follow_up> / <task> /
 * <procedure> / <instruction> をパック末尾と同じ順・同じ形で並べる。
 * ブロックの中身はパック側と一字一句同じ(正本は 1 つ)。
 *
 * @param packFileName 添付するパックのファイル名(本文から参照するため)
 */
export function buildPromptText(
  tail: OutputTail,
  packFileName: string,
): string | undefined {
  if (!hasTail(tail)) {
    return undefined;
  }
  const blocks: string[] = [];
  if (tail.followUp !== undefined) {
    blocks.push("<follow_up>(前の変更の残り)");
  }
  if (tail.task.kind !== "none") {
    blocks.push("<task>(依頼内容)");
  }
  if (hasProcedure(tail)) {
    blocks.push("<procedure>(作業手順)");
  }
  if (tail.instruction.kind === "found") {
    blocks.push("<instruction>(出力規約)");
  }
  const header = [
    "[添付ファイルと本文の関係]",
    `添付した ${packFileName} は、現在のコードベースを 1 ファイルにまとめたパック(${TOOL_NAME} 出力)です。`,
    "添付内の <file> の内容を現在のコードとして正に扱ってください。",
  ];
  let content = "";
  if (tail.environment !== undefined) {
    header.push("続く <environment> は .vbproj / .csproj から読み取ったビルド環境です(添付にも同じものがあります)。");
    content = appendRawBlock(content, `${tail.environment}\n`);
  }
  if (tail.docs !== undefined) {
    const { entries, omitted } = promptDocs(tail.docs.docs);
    const kinds = promptTemplateKinds(tail.docs.docs);
    header.push(
      entries.length > 0
        ? "添付の <docs> にはプロジェクトの文書(仕様書 / 作業メモ / 決まり)があります。このうち作業メモと決まりを以下の <docs> に再掲します(内容は添付と同じ)。"
        : "添付の <docs> にはプロジェクトの文書(仕様書 / 作業メモ / 決まり)があります(まだない場合は空です)。",
      ...(kinds.length > 0 ? [`続く <templates> は文書のひな型です。`] : []),
    );
    content = appendRawBlock(
      content,
      renderDocsBlock(
        entries,
        tail.docs.transform ?? ((t) => t),
        [
          ...docsNotes(tail.docs.docs),
          ...(omitted.length === 0
            ? []
            : [`長いためここに載せていない文書(添付の <docs> にあります): ${omitted.map((d) => d.relativePath).join("、")}`]),
        ],
      ),
    );
    if (kinds.length > 0) {
      content = appendRawBlock(content, renderTemplatesBlock(tail.docs.docs, kinds));
    }
  }
  if (tail.dbSchema !== undefined) {
    header.push(
      `添付の <db_schema> にはテスト用 DB のテーブル定義${tail.dbSchema.hasData === true ? "とデータの姿" : ""}(${tail.dbSchema.relativePath})があります。`,
    );
  }
  header.push(
    `以下の ${blocks.join("、")} は、このコードに対する私(ユーザー)からの指示です。`,
    "添付の先頭と末尾にも同じ内容が埋め込まれていますが、指示はこの本文のものに従ってください。",
  );
  return appendTailBlocks(
    content === "" ? `${header.join("\n")}\n` : `${header.join("\n")}\n\n${content}`,
    tail,
  );
}

/**
 * 本文の末尾に <docs> / <db_schema> / <follow_up> / <task> / <procedure> / <instruction> をこの順で
 * 連結し、先頭にリマインダを付ける。末尾に何もなければ本文をそのまま返す。
 */
export function assembleOutput(body: string, tail: OutputTail): string {
  let content = body;
  if (tail.docs !== undefined) {
    content = appendRawBlock(
      content,
      renderDocsBlock(
        packDocs(tail.docs.docs),
        tail.docs.transform ?? ((t) => t),
        docsNotes(tail.docs.docs),
      ),
    );
  }
  if (tail.dbSchema !== undefined) {
    content = appendRawBlock(
      content,
      renderDbSchemaBlock(tail.dbSchema, tail.dbSchemaTransform ?? ((t) => t)),
    );
  }
  content = appendTailBlocks(content, tail);
  const notice = buildNotice(tail);
  return notice === undefined ? content : `${notice}\n${content}`;
}
