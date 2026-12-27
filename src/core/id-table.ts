/**
 * 文書の表の読み方 (業務ルール R-n・操作の場面 S-n・例「R-1 例2」の ID の列)。
 *
 * 仕様書と作業メモの表の最初の列が R-1 / S-1 / R-1 例2 の形の行を ID の行として読む (docs-check.ts)。
 * 0.31〜0.42 の開発の流れ (core/flow.ts) から、表を読む部分だけを残したもの (v0.43.0)。
 * ファイル I/O はしない
 */

const ID_CELL = /^([RS])-(\d{1,4})$/;
const EXAMPLE_CELL = /^([RS])-(\d{1,4})\s*例\s*(\d{1,3})$/;

/** 「R-1 例2」(例の ID の書き方) */
export const exampleId = (itemId: string, number: number): string => `${itemId} 例${number}`;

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

/** 廃止にした ID の行か (「廃止」「(廃止) 〜」「【廃止】〜」「**廃止**」で始まる欄がある) */
export function isRetiredRow(cells: readonly string[]): boolean {
  return cells.some((cell) => /^[\s*~(（[［【]*廃止/.test(cell));
}
