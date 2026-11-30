/**
 * 開発の流れ (tazuna flow。v0.31.0、段階 1「前提を形にする」) の純粋ロジック。
 *
 * 設計書の業務ルール (R-n) と操作の場面 (S-n) の表を読み、人が承認する「前提」を形にする。
 * 前提 = 目的 (§1-1)・やらないこと (§1-2)・業務ルールと場面の行。承認したときの指紋と比べて、
 * 承認の後に中身が変わったかを見分ける (書式の違い (空白・空行・コメント) では変わらない)。
 *
 * 表は「最初の列が R-1 / S-1 の形の行」だけを読む (どの章にあってもよい。見出しの名前で列を読む)。
 * R / S の行が 1 つも無い設計書は枠組みの外 (今までどおり状態行だけで扱う)。
 *
 * 業務ルールの例 (v0.34.0、段階 2c): 最初の列が「R-1 例2」の形の行は、その業務ルールの具体的な値の例
 * (入力・状況 → 期待する結果)。人は例を読んで、ルールの読み違い (以上か超えるか など) に気づく。例も前提に入り、
 * テストは例ごとに書く (flow-tests.ts)。例の無い設計書の指紋は 0.33.0 までと同じ
 *
 * 区分 (v0.39.0、段階 4「途中からの導入」): 「区分」の列があれば、行ごとに 新規 (これから作る)・変更 (今の振る舞いを変える)・
 * 現状 (今の振る舞いを変えずに守る) を読む。現状の行のテストは、テストの段で今のコードで通るのが正しい (flow-results.ts)。
 * 列の無い設計書は今までと同じ (どの行も新規と同じ扱い)
 * ファイル I/O はしない (状態の読み書きは infra/flow.ts)
 */
import { createHash } from "node:crypto";

export type PremiseKind = "rule" | "scenario";

/** 区分の列の値。新規 = これから作る、変更 = 今の振る舞いを変える、現状 = 今の振る舞いを変えずに守る */
export type ItemOrigin = "new" | "change" | "as-is";

export const ITEM_ORIGIN_LABELS: Readonly<Record<ItemOrigin, string>> = { new: "新規", change: "変更", "as-is": "現状" };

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
  /** 区分 (列が無い・空・読めなければ null = 新規と同じ扱い) */
  origin: ItemOrigin | null;
  /** 設計書の行番号 (1 から) */
  line: number;
}

/** 今の振る舞いを変えずに守る行 (区分が現状)。テストの段では、今のコードでテストが通るのが正しい */
export const isAsIs = (item: Pick<PremiseItem, "origin" | "retired">): boolean => item.origin === "as-is" && !item.retired;

export interface PremiseProblem {
  severity: "error" | "warning";
  message: string;
  /** 例の無い業務ルール (厳しさが標準のときは承認しない) */
  code?: "missing-example";
}

/** 業務ルール (場面にも書ける) の例。「R-1 例2」の行 */
export interface PremiseExample {
  /** 「R-1 例2」(半角にそろえ、先頭の 0 を外したもの) */
  id: string;
  /** 例の付いた業務ルール・場面の ID */
  itemId: string;
  number: number;
  /** 最初の列を除いた列 (見出しの順) */
  fields: PremiseField[];
  retired: boolean;
  line: number;
}

export interface Premise {
  /** 目的の章の行 (空白をそろえたもの。章が無ければ空) */
  purpose: string[];
  /** やらないことの章の行 */
  outOfScope: string[];
  items: PremiseItem[];
  /** 業務ルールの例 (設計書の順) */
  examples: PremiseExample[];
  /** 承認の前に見せるもの。error があれば承認しない (同じ ID が 2 つ・ひな型のまま・中身が空) */
  problems: PremiseProblem[];
}

/** 確かめ方の種類 (自動テスト / DB の変化 (tazuna-db verify) / 人の手動確認) */
export type CheckKind = "auto" | "db" | "manual";

export const CHECK_KIND_LABELS: Readonly<Record<CheckKind, string>> = { auto: "自動", db: "DB", manual: "手動" };

const ID_CELL = /^([RS])-(\d{1,4})$/;
const EXAMPLE_CELL = /^([RS])-(\d{1,4})\s*例\s*(\d{1,3})$/;

/** 「R-1 例2」(例の ID の書き方) */
export const exampleId = (itemId: string, number: number): string => `${itemId} 例${number}`;
/** ひな型の残り (<業務ルール…> のように、山かっこの中に日本語がある) */
const PLACEHOLDER = /<[^<>\n]*[^\x00-\x7f][^<>\n]*>/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
/** 「### 1-1. 目的」「## 目的」(「目的と責務」は含まない) */
/** 「区分」の列 (確かめ方と同じく、業務ルールの文には数えない) */
export const isOriginField = (name: string): boolean => name.normalize("NFKC").includes("区分");

/** 区分の列の値を読む。空・廃止は null、読めない値は undefined */
function readOrigin(value: string): ItemOrigin | null | undefined {
  const text = value.replace(/\*\*/g, "").normalize("NFKC").trim();
  if (text === "" || text.startsWith("廃止")) return null;
  if (text.startsWith("現状")) return "as-is";
  if (text.startsWith("変更")) return "change";
  if (text.startsWith("新規") || text.startsWith("追加")) return "new";
  return undefined;
}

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

export const isTableLine = (line: string): boolean => line.trim().startsWith("|");
export const isSeparatorRow = (line: string): boolean => /^\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/.test(line.trim());

/** 表の最初の列の ID (「R-1」は業務ルール・場面、「R-1 例2」は例。どちらでもなければ null)。** と全角はそろえる */
export function readIdCell(cell: string): { kind: "item"; id: string } | { kind: "example"; id: string; itemId: string; number: number } | null {
  const text = cell.replace(/\*\*/g, "").normalize("NFKC").trim();
  const ex = EXAMPLE_CELL.exec(text);
  if (ex !== null) {
    const itemId = `${ex[1]}-${Number.parseInt(ex[2] as string, 10)}`;
    const number = Number.parseInt(ex[3] as string, 10);
    return { kind: "example", id: exampleId(itemId, number), itemId, number };
  }
  const m = ID_CELL.exec(text);
  return m === null ? null : { kind: "item", id: `${m[1]}-${Number.parseInt(m[2] as string, 10)}` };
}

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
  const examples: PremiseExample[] = [];
  const problems: PremiseProblem[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isTableLine(lines[i] as string) || !isSeparatorRow(lines[i + 1] ?? "")) continue;
    const header = splitTableRow(lines[i] as string);
    let j = i + 2;
    for (; j < lines.length && isTableLine(lines[j] as string); j++) {
      const cells = splitTableRow(lines[j] as string);
      const idCell = (cells[0] ?? "").replace(/\*\*/g, "").normalize("NFKC").trim();
      const fields: PremiseField[] = [];
      for (let k = 1; k < Math.max(header.length, cells.length); k++) {
        const name = header[k] ?? `列 ${k + 1}`;
        fields.push({ name: name === "" ? `列 ${k + 1}` : name, value: cells[k] ?? "" });
      }
      const ex = EXAMPLE_CELL.exec(idCell);
      if (ex !== null) {
        const itemId = `${ex[1]}-${Number.parseInt(ex[2] as string, 10)}`;
        const number = Number.parseInt(ex[3] as string, 10);
        examples.push({ id: exampleId(itemId, number), itemId, number, fields, retired: fields.some((f) => f.value.startsWith("廃止")), line: j + 1 });
        continue;
      }
      const m = ID_CELL.exec(idCell);
      if (m === null) continue;
      const id = `${m[1]}-${Number.parseInt(m[2] as string, 10)}`;
      const checkField = fields.find((f) => f.name.includes("確かめ方"));
      const originField = fields.find((f) => isOriginField(f.name));
      const origin = originField === undefined ? null : readOrigin(originField.value);
      if (origin === undefined) {
        problems.push({ severity: "warning", message: `${id} (${j + 1} 行目) の区分「${originField?.value ?? ""}」が読めません (新規 / 変更 / 現状 のどれか。読めない行は新規として扱います)` });
      }
      items.push({
        id,
        kind: m[1] === "R" ? "rule" : "scenario",
        fields,
        check: checkField === undefined ? null : checkField.value,
        retired: fields.some((f) => f.value.startsWith("廃止")),
        origin: origin ?? null,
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
    const body = item.fields.filter((f) => !f.name.includes("確かめ方") && !isOriginField(f.name));
    if (body.every((f) => f.value === "")) {
      problems.push({ severity: "error", message: `${item.id} (${item.line} 行目) の中身が空です` });
    } else if (item.fields.some((f) => PLACEHOLDER.test(f.value))) {
      problems.push({ severity: "error", message: `${item.id} (${item.line} 行目) にひな型の記入例 (<…>) が残っています` });
    } else if (!item.retired && (item.check === null || item.check === "")) {
      problems.push({ severity: "warning", message: `${item.id} (${item.line} 行目) の確かめ方が決まっていません (自動 / DB / 手動 と、何で確かめるか)` });
    }
  }
  problems.push(...exampleProblems(items, examples));
  const purpose = sectionLines(lines, (title) => PURPOSE_HEADING.test(title));
  const outOfScope = sectionLines(lines, (title) => OUT_OF_SCOPE_HEADING.test(title));
  if (items.length > 0 && [...purpose, ...outOfScope].some((line) => PLACEHOLDER.test(line))) {
    problems.push({ severity: "error", message: "目的かやらないことに、ひな型の記入例 (<…>) が残っています" });
  }
  return { purpose, outOfScope, items, examples, problems };
}

/**
 * 数の値 (「1,000,000」「9999」「100 万」「1.5」) を、桁区切りを外した文字列にする。英字に続く数字 (C008・v2)・
 * 日付・時刻の一部 (2026-03-15・10:30)・番号 (§1-4・例2・第 3)・「4 つの項目」の数は値とみなさない
 */
export function numbersIn(text: string): string[] {
  const values: string[] = [];
  const pattern = /(?<![A-Za-z0-9_.,:\/§例第-]\s?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?![\d:\/-]|\s?つ)\s*(万|億)?/g;
  for (const m of text.normalize("NFKC").matchAll(pattern)) {
    const digits = (m[1] as string).replace(/,/g, "");
    const fraction = m[2] ?? "";
    const unit = m[3];
    let value = `${digits}${fraction}`;
    if (unit !== undefined && fraction === "") value = (BigInt(digits) * (unit === "万" ? 10_000n : 100_000_000n)).toString();
    if (!values.includes(value)) values.push(value);
  }
  return values;
}

/** 例の表の確かめ (ID の無い例・重なり・ひな型のまま・例の無い業務ルール・ルールの値ちょうどの例) */
function exampleProblems(items: readonly PremiseItem[], examples: readonly PremiseExample[]): PremiseProblem[] {
  const problems: PremiseProblem[] = [];
  const ids = new Set(items.map((i) => i.id));
  const seen = new Map<string, number>();
  for (const ex of examples) {
    const first = seen.get(ex.id);
    if (first !== undefined) {
      problems.push({ severity: "error", message: `${ex.id} が 2 か所にあります (${first} 行目と ${ex.line} 行目)。例の番号はルールごとに 1 つずつ振ってください` });
      continue;
    }
    seen.set(ex.id, ex.line);
    if (!ids.has(ex.itemId)) {
      problems.push({ severity: "error", message: `${ex.id} (${ex.line} 行目) の ${ex.itemId} が業務ルール・場面の表にありません` });
    } else if (ex.fields.every((f) => f.value === "")) {
      problems.push({ severity: "error", message: `${ex.id} (${ex.line} 行目) の中身が空です` });
    } else if (ex.fields.some((f) => PLACEHOLDER.test(f.value))) {
      problems.push({ severity: "error", message: `${ex.id} (${ex.line} 行目) にひな型の記入例 (<…>) が残っています` });
    }
  }
  const live = (itemId: string): PremiseExample[] => examples.filter((e) => e.itemId === itemId && !e.retired);
  const rules = items.filter((i) => i.kind === "rule" && !i.retired);
  const without = rules.filter((r) => live(r.id).length === 0 && classifyCheck(r.check).some((k) => k !== "manual"));
  if (without.length > 0) {
    problems.push({
      severity: "warning",
      code: "missing-example",
      message: `例の無い業務ルールがあります: ${[...new Set(without.map((r) => r.id))].join(", ")} (具体的な値の例 (「${exampleId(without[0]?.id ?? "R-1", 1)}」の行) があると、ルールの読み違いに承認の前に気づけます。境目のあるルールは、境目ちょうどの値とその両側の例を書きます)`,
    });
  }
  // 「1,000,000 円を超える」のようにルールに値があるのに、その値ちょうどの例が無い (以上か超えるかの読み違いが見えない)
  for (const rule of rules) {
    const mine = live(rule.id);
    if (mine.length === 0) continue;
    const ruleText = rule.fields.filter((f) => !f.name.includes("確かめ方") && !isOriginField(f.name)).map((f) => f.value).join(" ");
    const exampleNumbers = new Set(mine.flatMap((e) => numbersIn(e.fields.map((f) => f.value).join(" "))));
    const missing = numbersIn(ruleText).filter((n) => !exampleNumbers.has(n));
    if (missing.length > 0) {
      problems.push({
        severity: "warning",
        message: `${rule.id} のルールにある値 ${missing.join("・")} ちょうどの例がありません (境目ちょうどの扱い (以上か超えるか など) を例で決めると、読み違いに気づけます)`,
      });
    }
  }
  return problems;
}

/** 例の 1 行の表示 (「数量 9999 → 受け付ける」。列が 2 つでなければ「見出し: 値」を並べる) */
export function exampleText(example: PremiseExample): string {
  const body = example.fields.filter((f) => f.value !== "");
  if (body.length === 2) return `${(body[0] as PremiseField).value} → ${(body[1] as PremiseField).value}`;
  return body.map((f) => `${f.name}: ${f.value}`).join(" / ");
}

/** 業務ルール・場面の行があるか (無ければ枠組みの外) */
export const isFlowPremise = (premise: Premise): boolean => premise.items.length > 0;

/** 指紋 (sha256)。書式 (空白・空行・コメント・行の位置) によらず、中身が同じなら同じ */
export function premiseFingerprint(premise: Premise): string {
  const canonical = JSON.stringify({
    purpose: premise.purpose,
    outOfScope: premise.outOfScope,
    items: premise.items.map((item) => [item.id, item.fields.map((f) => [f.name, f.value])]),
    // 例の無い設計書の指紋は 0.33.0 までと同じにする (承認を外さない)
    ...(premise.examples.length > 0 ? { examples: premise.examples.map((e) => [e.id, e.fields.map((f) => [f.name, f.value])]) } : {}),
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** 1 行の表示 (承認の一覧・変わった所の比較に使う)。区分があれば先頭に「(現状) 」など */
export function itemText(item: PremiseItem): string {
  const body = item.fields
    .filter((f) => f.value !== "" && !f.name.includes("確かめ方") && !isOriginField(f.name))
    .map((f, index) => (item.kind === "rule" && index === 0 ? f.value : `${f.name}: ${f.value}`))
    .join(" / ");
  return item.origin === null || item.retired ? body : `(${ITEM_ORIGIN_LABELS[item.origin]}) ${body}`;
}

/** 確かめ方の種類 (「自動 (受注のテスト) + DB」→ auto と db)。どれにも当たらなければ空 */
export function classifyCheck(check: string | null): CheckKind[] {
  if (check === null) return [];
  const text = check.normalize("NFKC");
  const kinds: CheckKind[] = [];
  if (/自動|テスト|test|e2e|playwright/i.test(text)) kinds.push("auto");
  // tazuna-db は DB に当たる。ashiato は改名 (0.4.0) の前に書いた設計書のため
  if (/DB|データベース|verify\.md|ashiato/i.test(text)) kinds.push("db");
  if (/手動|目視|人が/.test(text)) kinds.push("manual");
  return kinds;
}

export interface PremiseCounts {
  rules: number;
  scenarios: number;
  /** 例 (廃止を除く) */
  examples: number;
  retired: number;
  checks: Record<CheckKind, number>;
  /** 確かめ方が空・種類の分からないもの (廃止を除く) */
  unchecked: number;
  /** 区分が現状のもの (廃止を除く) */
  asIs: number;
}

export function countPremise(premise: Premise): PremiseCounts {
  const counts: PremiseCounts = {
    rules: 0,
    scenarios: 0,
    examples: premise.examples.filter((e) => !e.retired).length,
    retired: 0,
    checks: { auto: 0, db: 0, manual: 0 },
    unchecked: 0,
    asIs: 0,
  };
  for (const item of premise.items) {
    if (item.retired) {
      counts.retired++;
      continue;
    }
    if (item.kind === "rule") counts.rules++;
    else counts.scenarios++;
    if (isAsIs(item)) counts.asIs++;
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
  const examples = counts.examples > 0 ? ` / 例 ${counts.examples}` : "";
  const asIs = counts.asIs > 0 ? `。うち現状 (今の振る舞いを守る) ${counts.asIs}` : "";
  return `業務ルール ${counts.rules} / 場面 ${counts.scenarios}${examples}${retired}${asIs}。確かめ方: ${checks.length === 0 ? "なし" : checks.join("・")}`;
}

/** 承認したときに残す 1 項目 (後で変わった所を見せるため) */
export interface StoredItem {
  id: string;
  text: string;
}

export const storedItems = (premise: Premise): StoredItem[] => [
  ...premise.items.map((item) => ({ id: item.id, text: `${itemText(item)}${item.check === null ? "" : ` [確かめ方: ${item.check}]`}` })),
  ...premise.examples.map((e) => ({ id: e.id, text: exampleText(e) })),
];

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
