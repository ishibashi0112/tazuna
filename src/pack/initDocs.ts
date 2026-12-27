/**
 * docs/ 連携の一回きりのセットアップ(tazuna init に含まれる。pack --init-docs で単独でも)。
 *
 * - 仕様書のディレクトリ(docs/spec/)を作る(空)
 * - docs/README.md(文書の役割と日常の流れ)を書く
 * - 設定ファイルに "docs" を追記する(既存キーは保持。docs が既に
 *   あれば変えない。壊れた JSON は上書きせずエラー)
 *
 * 仕様書・作業メモ・決まりのファイル自体は作らない(AI が changes.md の create で出し、適用が親ディレクトリごと作る)。
 *
 * ファイルシステムは deps 注入(単体テスト可能)。
 */

import * as path from "node:path";
import { DEFAULT_DOCS_CONFIG, DOCS_README } from "./assets/docTemplates.ts";
import { CONFIG_FILE_NAME, CONFIG_FILE_NAMES } from "./slnmixConfig.ts";

export interface InitDocsDeps {
  exists(absolutePath: string): boolean;
  readTextFile(absolutePath: string): string | undefined;
  writeTextFile(absolutePath: string, content: string): void;
  makeDirectory(absolutePath: string): void;
}

export interface InitDocsResult {
  /** 作成したもの(ルート相対) */
  created: string[];
  /** 既にあって変えなかったもの(ルート相対) */
  kept: string[];
  errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param rootDir ルート(.sln / .vbproj のあるディレクトリ)の絶対パス
 */
export function initDocs(rootDir: string, deps: InitDocsDeps): InitDocsResult {
  const result: InitDocsResult = { created: [], kept: [], errors: [] };
  const abs = (relative: string): string => path.resolve(rootDir, ...relative.split("/"));

  // 1. 設定ファイル(先に。ここで失敗したらディレクトリを作らない)。旧名(slnmix.config.json)が
  // あればそちらに追記する(名前は変えない)
  const configName = CONFIG_FILE_NAMES.find((name) => deps.exists(abs(name))) ?? CONFIG_FILE_NAME;
  const configPath = abs(configName);
  const existing = deps.readTextFile(configPath);
  let parsed: Record<string, unknown> = {};
  if (existing !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(existing.replace(/^﻿/, ""));
    } catch (error) {
      result.errors.push(
        `${configName} を JSON として読めません(上書きしません): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return result;
    }
    if (!isRecord(value)) {
      result.errors.push(`${configName} のトップレベルはオブジェクトである必要があります(上書きしません)`);
      return result;
    }
    parsed = value;
  }
  if (parsed["docs"] !== undefined && parsed["docs"] !== false && parsed["docs"] !== null) {
    result.kept.push(`${configName} (docs 設定済み)`);
  } else {
    const next = { ...parsed, docs: { ...DEFAULT_DOCS_CONFIG } };
    deps.writeTextFile(configPath, `${JSON.stringify(next, null, 2)}\n`);
    result.created.push(
      existing === undefined ? configName : `${configName} (docs 設定を追記)`,
    );
  }

  // 2. 仕様書のディレクトリ(既存の設定があればその配置に従う)
  const configured = isRecord(parsed["docs"]) ? parsed["docs"]["spec"] : undefined;
  const specDir = (typeof configured === "string" ? configured : DEFAULT_DOCS_CONFIG.spec).replace(/\\/g, "/").replace(/\/+$/, "");
  if (deps.exists(abs(specDir))) {
    result.kept.push(`${specDir}/`);
  } else {
    deps.makeDirectory(abs(specDir));
    result.created.push(`${specDir}/`);
  }

  // 3. docs/README.md(仕様書のディレクトリの親に置く)
  const docsRoot = path.posix.dirname(specDir);
  const readmeRelative = docsRoot === "." ? "README.md" : `${docsRoot}/README.md`;
  if (deps.exists(abs(readmeRelative))) {
    result.kept.push(readmeRelative);
  } else {
    // 親ディレクトリは仕様書のディレクトリの作成(再帰)で存在している
    deps.writeTextFile(abs(readmeRelative), DOCS_README);
    result.created.push(readmeRelative);
  }

  return result;
}
