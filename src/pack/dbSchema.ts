/**
 * テスト用 DB のテーブル定義。
 *
 * ルート直下の docs/db/schema.md(tazuna-db schema の出力。0.3.0 までの名前は ashiato。行の値は含まない。--data 付きなら
 * 件数・区分の値などのデータの姿も)があるときだけ、パックに <db_schema> として入れる。AI がテーブル名・列名・型を
 * 推測しないようにするためで、tazuna 自身は DB に接続しない。
 *
 * 本文用テキストには入れない(テーブルが多いと貼付の上限を超えるため。添付の中のデータは検索で参照される)。
 * ファイルシステムは deps 注入。
 */

import * as path from "node:path";
import { DB_COMMAND } from "../brand.ts";
import { DB_SCHEMA_PATH } from "./assets/procedure.ts";

export interface DbSchemaEntry {
  /** ルート相対・`/` 区切り */
  relativePath: string;
  content: string;
  /** tazuna-db schema --data の出力(件数・区分の値・範囲などのデータの姿を含む)か */
  hasData?: boolean;
}

/**
 * tazuna-db schema --data が書く説明の行(@tazuna/db の src/chat/schema.ts の TEXT.ja / en の dataIntro)の書き出し。
 * --data なしの出力には無い。ashiato 0.3.0 の出力も同じ書き出し
 */
const DATA_INTRO = /^(?:`--data` で |With `--data`, )/m;

/** schema.md がデータの姿つき(tazuna-db schema --data の出力)か */
export function schemaHasData(content: string): boolean {
  return DATA_INTRO.test(content);
}

export interface DbSchemaDeps {
  readTextFile(absolutePath: string): string | undefined;
}

/** ルートの docs/db/schema.md を読む。なければ undefined */
export function resolveDbSchema(rootDir: string, deps: DbSchemaDeps): DbSchemaEntry | undefined {
  const content = deps.readTextFile(path.resolve(rootDir, ...DB_SCHEMA_PATH.split("/")));
  if (content === undefined) return undefined;
  return schemaHasData(content)
    ? { relativePath: DB_SCHEMA_PATH, content, hasData: true }
    : { relativePath: DB_SCHEMA_PATH, content };
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/**
 * <db_schema> ブロック(閉じタグ・末尾改行込み)。
 * @param transform 認証情報マスク等(文書と同じ変換を通す)
 */
export function renderDbSchemaBlock(
  schema: DbSchemaEntry,
  transform: (text: string) => string = (t) => t,
): string {
  const body = transform(schema.content).replace(/\r?\n$/, "");
  const intro =
    schema.hasData === true
      ? `テスト用 DB のテーブル定義と、書き出した日のデータの姿(${DB_COMMAND} schema --data の出力。区分の値・範囲・見本の行などの値を含み、隠した列の値は含まない)。`
      : `テスト用 DB のテーブル定義(${DB_COMMAND} schema の出力。行の値は含まない)。`;
  return `<db_schema path="${escapeAttribute(schema.relativePath)}">\n${intro}\n\n${body}\n</db_schema>\n`;
}

/** CLI の 1 行表示用 */
export function describeDbSchema(schema: DbSchemaEntry | undefined): string {
  return schema === undefined
    ? `なし(${DB_SCHEMA_PATH} がありません)`
    : `あり(${schema.relativePath}、${schema.content.length.toLocaleString("en-US")} 文字${schema.hasData === true ? "、データの姿つき" : ""})`;
}
