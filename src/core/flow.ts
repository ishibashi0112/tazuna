/**
 * 開発の流れ (tazuna flow。v0.31.0、段階 1「前提を形にする」) の純粋ロジック。
 *
 * 設計書の業務ルール (R-n) と操作の場面 (S-n) の表を読み、人が承認する「前提」を形にする。
 * 前提 = 目的 (§1-1)・やらないこと (§1-2)・業務ルールと場面の行。承認したときの指紋と比べて、
 * 承認の後に中身が変わったかを見分ける (書式の違い (空白・空行・コメント) では変わらない)。
 *
 * 表は「最初の列が R-1 / S-1 の形の行」だけを読む (どの章にあってもよい。見出しの名前で列を読む)。
 * R / S の行が 1 つも無い設計書は枠組みの外 (今までどおり状態行だけで扱う)。
 * ファイル I/O はしない (状態の読み書きは infra/flow.ts)
 */
import { createHash } from "node:crypto";

export type PremiseKind = "rule" | "scenario";

export interface PremiseField {
  /** 表の見出し (例: 期待する結果) */
  name: string;
  value: string;
}

export interface PremiseItem {
  /** R-1 / S-1 (半角にそろえたもの) */
  id: string;
  kind: PremiseKind;
  /** ID の列を除いた列 (見出しの順) */
  fields: PremiseField[];
  /** 「確かめ方」の列の値 (列が無ければ null、空なら "") */
  check: string | null;
  /** やめたもの (どれかの列が「廃止」で始まる) */
  retired: boolean;
  /** 設計書の行番号 (1 から) */
  line: number;
}

export interface PremiseProblem {
  severity: "error" | "warning";
  message: string;
}

export interface Premise {
  /** 目的の章の行 (空白をそろえたもの。章が無ければ空) */
  purpose: string[];
  /** やらないことの章の行 */
  outOfScope: string[];
  items: PremiseItem[];
  /** 承認の前に見せるもの。error があれば承認しない (同じ ID が 2 つ・ひな型のまま・中身が空) */
  problems: PremiseProblem[];
}

/** 確かめ方の種類 (自動テスト / DB の変化 (ashiato verify) / 人の手動確認) */
export type CheckKind = "auto" | "db" | "manual";

export const CHECK_KIND_LABELS: Readonly<Record<CheckKind, string>> = { auto: "自動", db: "DB", manual: "手動" };

const ID_CELL = /^([RS])-(\d{1,4})$/;
/** ひな型の残り (<業務ルール…> のように、山かっこの中に日本語がある) */
const PLACEHOLDER = /<[^<>\n]*[^\x00-\x7f][^<>\n]*>/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
/** 「### 1-1. 目的」「## 目的」(「目的と責務」は含まない) */
const PURPOSE_HEADING = /^(?:\d+(?:-\d+)*\.?\s*)?目的\s*$/;
const OUT_OF_SCOPE_HEADING = /^(?:\d+(?:-\d+)*\.?\s*)?やらないこと/;

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/** 表の 1 行をセルに分ける (`\|` は区切りにしない。前後の | は外す) */
export function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (ch === "\\" && text[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "|") {
      cells.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current);
  return cells.map((c) => collapse(c));
}

const isTableLine = (line: string): boolean => line.trim().startsWith("|");
const isSeparatorRow = (line: string): boolean => /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line.trim());

/** HTML コメントとコードブロックを空行に置き換えた行 (行番号は保つ) */
function visibleLines(content: string): string[] {
  const lines = content.replace(/^﻿/, "").split(/\r?\n/);
  const result: string[] = [];
  let inComment = false;
  let fence: string | null = null;
  for (const raw of lines) {
    if (fence !== null) {
      if (raw.trim().startsWith(fence)) fence = null;
      result.push("");
      continue;
    }
    if (!inComment) {
      const m = /^\s*(```+|~~~+)/.exec(raw);
      if (m !== null) {
        fence = (m[1] as string).slice(0, 3);
        result.push("");
        continue;
      }
    }
    let line = "";
    let rest = raw;
    while (rest !== "") {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end === -1) {
          rest = "";
        } else {
          rest = rest.slice(end + 3);
          inComment = false;
        }
      } else {
        const start = rest.indexOf("<!--");
        if (start === -1) {
          line += rest;
          rest = "";
        } else {
          line += rest.slice(0, start);
          rest = rest.slice(start + 4);
          inComment = true;
        }
      }
    }
    result.push(line);
  }
  return result;
}

/** 見出しの章の本文 (次の同じか上の階層の見出しまで。空行を除き空白をそろえる) */
function sectionLines(lines: readonly string[], matches: (title: string) => boolean): string[] {
  for (let i = 0; i < lines.length; i++) {
    const m = HEADING.exec(lines[i] as string);
    if (m === null || !matches((m[2] as string).normalize("NFKC"))) continue;
    const level = (m[1] as string).length;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = HEADING.exec(lines[j] as string);
      if (next !== null && (next[1] as string).length <= level) break;
      const text = collapse(lines[j] as string);
      if (text !== "" && text !== "---") body.push(text);
    }
    return body;
  }
  return [];
}

/** 設計書から前提を読む */
export function parsePremise(content: string): Premise {
  const lines = visibleLines(content);
  const items: PremiseItem[] = [];
  const problems: PremiseProblem[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isTableLine(lines[i] as string) || !isSeparatorRow(lines[i + 1] ?? "")) continue;
    const header = splitTableRow(lines[i] as string);
    let j = i + 2;
    for (; j < lines.length && isTableLine(lines[j] as string); j++) {
      const cells = splitTableRow(lines[j] as string);
      const idCell = (cells[0] ?? "").replace(/\*\*/g, "").normalize("NFKC").trim();
      const m = ID_CELL.exec(idCell);
      if (m === null) continue;
      const id = `${m[1]}-${Number.parseInt(m[2] as string, 10)}`;
      const fields: PremiseField[] = [];
      for (let k = 1; k < Math.max(header.length, cells.length); k++) {
        const name = header[k] ?? `列 ${k + 1}`;
        fields.push({ name: name === "" ? `列 ${k + 1}` : name, value: cells[k] ?? "" });
      }
      const checkField = fields.find((f) => f.name.includes("確かめ方"));
      items.push({
        id,
        kind: m[1] === "R" ? "rule" : "scenario",
        fields,
        check: checkField === undefined ? null : checkField.value,
        retired: fields.some((f) => f.value.startsWith("廃止")),
        line: j + 1,
      });
    }
    i = j - 1;
  }
  const seen = new Map<string, number>();
  for (const item of items) {
    const first = seen.get(item.id);
    if (first !== undefined) {
      problems.push({ severity: "error", message: `${item.id} が 2 か所にあります (${first} 行目と ${item.line} 行目)。ID は 1 つのルール・場面に 1 つだけ振ってください` });
    } else {
      seen.set(item.id, item.line);
    }
    const body = item.fields.filter((f) => !f.name.includes("確かめ方"));
    if (body.every((f) => f.value === "")) {
      problems.push({ severity: "error", message: `${item.id} (${item.line} 行目) の中身が空です` });
    } else if (item.fields.some((f) => PLACEHOLDER.test(f.value))) {
      problems.push({ severity: "error", message: `${item.id} (${item.line} 行目) にひな型の記入例 (<…>) が残っています` });
    } else if (!item.retired && (item.check === null || item.check === "")) {
      problems.push({ severity: "warning", message: `${item.id} (${item.line} 行目) の確かめ方が決まっていません (自動 / DB / 手動 と、何で確かめるか)` });
    }
  }
  const purpose = sectionLines(lines, (title) => PURPOSE_HEADING.test(title));
  const outOfScope = sectionLines(lines, (title) => OUT_OF_SCOPE_HEADING.test(title));
  if (items.length > 0 && [...purpose, ...outOfScope].some((line) => PLACEHOLDER.test(line))) {
    problems.push({ severity: "error", message: "目的かやらないことに、ひな型の記入例 (<…>) が残っています" });
  }
  return { purpose, outOfScope, items, problems };
}

/** 業務ルール・場面の行があるか (無ければ枠組みの外) */
export const isFlowPremise = (premise: Premise): boolean => premise.items.length > 0;

/** 指紋 (sha256)。書式 (空白・空行・コメント・行の位置) によらず、中身が同じなら同じ */
export function premiseFingerprint(premise: Premise): string {
  const canonical = JSON.stringify({
    purpose: premise.purpose,
    outOfScope: premise.outOfScope,
    items: premise.items.map((item) => [item.id, item.fields.map((f) => [f.name, f.value])]),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** 1 行の表示 (承認の一覧・変わった所の比較に使う) */
export function itemText(item: PremiseItem): string {
  return item.fields
    .filter((f) => f.value !== "" && !f.name.includes("確かめ方"))
    .map((f, index) => (item.kind === "rule" && index === 0 ? f.value : `${f.name}: ${f.value}`))
    .join(" / ");
}

/** 確かめ方の種類 (「自動 (受注のテスト) + DB」→ auto と db)。どれにも当たらなければ空 */
export function classifyCheck(check: string | null): CheckKind[] {
  if (check === null) return [];
  const text = check.normalize("NFKC");
  const kinds: CheckKind[] = [];
  if (/自動|テスト|test|e2e|playwright/i.test(text)) kinds.push("auto");
  if (/DB|データベース|verify\.md|ashiato/i.test(text)) kinds.push("db");
  if (/手動|目視|人が/.test(text)) kinds.push("manual");
  return kinds;
}

export interface PremiseCounts {
  rules: number;
  scenarios: number;
  retired: number;
  checks: Record<CheckKind, number>;
  /** 確かめ方が空・種類の分からないもの (廃止を除く) */
  unchecked: number;
}

export function countPremise(premise: Premise): PremiseCounts {
  const counts: PremiseCounts = { rules: 0, scenarios: 0, retired: 0, checks: { auto: 0, db: 0, manual: 0 }, unchecked: 0 };
  for (const item of premise.items) {
    if (item.retired) {
      counts.retired++;
      continue;
    }
    if (item.kind === "rule") counts.rules++;
    else counts.scenarios++;
    const kinds = classifyCheck(item.check);
    if (kinds.length === 0) counts.unchecked++;
    for (const kind of kinds) counts.checks[kind]++;
  }
  return counts;
}

/** 件数の 1 行 (「業務ルール 4 / 場面 6 (廃止 1)。確かめ方: 自動 5・DB 3・手動 2」) */
export function describeCounts(counts: PremiseCounts): string {
  const retired = counts.retired > 0 ? ` (廃止 ${counts.retired})` : "";
  const checks = (Object.keys(CHECK_KIND_LABELS) as CheckKind[])
    .filter((kind) => counts.checks[kind] > 0)
    .map((kind) => `${CHECK_KIND_LABELS[kind]} ${counts.checks[kind]}`);
  if (counts.unchecked > 0) checks.push(`未定 ${counts.unchecked}`);
  return `業務ルール ${counts.rules} / 場面 ${counts.scenarios}${retired}。確かめ方: ${checks.length === 0 ? "なし" : checks.join("・")}`;
}

/** 承認したときに残す 1 項目 (後で変わった所を見せるため) */
export interface StoredItem {
  id: string;
  text: string;
}

export const storedItems = (premise: Premise): StoredItem[] =>
  premise.items.map((item) => ({ id: item.id, text: `${itemText(item)}${item.check === null ? "" : ` [確かめ方: ${item.check}]`}` }));

export interface PremiseDiff {
  added: string[];
  changed: string[];
  removed: string[];
  /** 目的・やらないことが変わった */
  scope: boolean;
}

/** 前回の承認からの変更 */
export function diffPremise(
  before: { items: readonly StoredItem[]; purpose: readonly string[]; outOfScope: readonly string[] },
  after: Premise,
): PremiseDiff {
  const old = new Map(before.items.map((i) => [i.id, i.text]));
  const now = storedItems(after);
  const nowIds = new Set(now.map((i) => i.id));
  return {
    added: now.filter((i) => !old.has(i.id)).map((i) => i.id),
    changed: now.filter((i) => old.has(i.id) && old.get(i.id) !== i.text).map((i) => i.id),
    removed: before.items.filter((i) => !nowIds.has(i.id)).map((i) => i.id),
    scope:
      JSON.stringify(before.purpose) !== JSON.stringify(after.purpose) ||
      JSON.stringify(before.outOfScope) !== JSON.stringify(after.outOfScope),
  };
}

export function describeDiff(diff: PremiseDiff): string {
  const parts = [
    ...(diff.scope ? ["目的・やらないこと"] : []),
    ...(diff.changed.length > 0 ? [`変更 ${diff.changed.join(", ")}`] : []),
    ...(diff.added.length > 0 ? [`追加 ${diff.added.join(", ")}`] : []),
    ...(diff.removed.length > 0 ? [`削除 ${diff.removed.join(", ")}`] : []),
  ];
  return parts.length === 0 ? "表の書き方だけ" : parts.join(" / ");
}

/** 前提の段の状態 */
export type PremiseStateKind = "approved" | "unapproved" | "changed";

export const PREMISE_STATE_LABELS: Readonly<Record<PremiseStateKind, string>> = {
  approved: "承認済み",
  unapproved: "未承認",
  changed: "承認の後に変更",
};

/** コミットのトレーラーの名前 (設計書のファイル名から。空白は _ に) */
export function flowDesignName(relativePath: string): string {
  const base = relativePath.split("/").pop() ?? relativePath;
  return base.replace(/\.md$/i, "").replace(/\s+/g, "_");
}
