import { describe, expect, it } from "vitest";
import { diffLines, type DiffOp } from "../src/core/diff.ts";

/** ops を a に適用して b を再構築する (不変条件の検証用) */
const applyOps = (a: readonly string[], b: readonly string[], ops: DiffOp[]): string[] => {
  const out: string[] = [];
  for (const op of ops) {
    if (op.kind === "same") out.push(a[op.a] as string);
    else if (op.kind === "ins") out.push(b[op.b] as string);
  }
  return out;
};

/** ops が a / b の全行を順序通りちょうど 1 回ずつ消費していることの検証 */
const checkValid = (a: readonly string[], b: readonly string[], ops: DiffOp[]): void => {
  const aIdx = ops.filter((o) => o.kind !== "ins").map((o) => (o as { a: number }).a);
  const bIdx = ops.filter((o) => o.kind !== "del").map((o) => (o as { b: number }).b);
  expect(aIdx).toEqual([...a.keys()]);
  expect(bIdx).toEqual([...b.keys()]);
  for (const op of ops) {
    if (op.kind === "same") expect(a[op.a]).toBe(b[op.b]);
  }
  expect(applyOps(a, b, ops)).toEqual([...b]);
};

describe("diffLines (§4.3)", () => {
  it("空 vs 空は空の ops を返す", () => {
    expect(diffLines([], [])).toEqual([]);
  });

  it("同一入力は全行 same になる", () => {
    const a = ["x", "y", "z"];
    const ops = diffLines(a, a);
    expect(ops.every((o) => o.kind === "same")).toBe(true);
    checkValid(a, a, ops);
  });

  it("共通行なしの全置換を再現できる", () => {
    const a = ["a1", "a2"];
    const b = ["b1", "b2", "b3"];
    checkValid(a, b, diffLines(a, b));
  });

  it("挿入のみを検出する", () => {
    const a = ["1", "2", "3"];
    const b = ["1", "new", "2", "3"];
    const ops = diffLines(a, b);
    expect(ops.filter((o) => o.kind === "ins")).toEqual([{ kind: "ins", b: 1 }]);
    expect(ops.filter((o) => o.kind === "del")).toEqual([]);
    checkValid(a, b, ops);
  });

  it("削除のみを検出する", () => {
    const a = ["1", "2", "3"];
    const b = ["1", "3"];
    const ops = diffLines(a, b);
    expect(ops.filter((o) => o.kind === "del")).toEqual([{ kind: "del", a: 1 }]);
    expect(ops.filter((o) => o.kind === "ins")).toEqual([]);
    checkValid(a, b, ops);
  });

  it("前後の共通部分を same として保持する", () => {
    const a = ["h1", "h2", "old", "t1", "t2"];
    const b = ["h1", "h2", "new1", "new2", "t1", "t2"];
    const ops = diffLines(a, b);
    checkValid(a, b, ops);
    // 前置き 2 行 + 後置き 2 行は same
    expect(ops.slice(0, 2).every((o) => o.kind === "same")).toBe(true);
    expect(ops.slice(-2).every((o) => o.kind === "same")).toBe(true);
  });

  it("重複行があっても正しく再現できる", () => {
    const a = ["x", "x", "x", "y", "x"];
    const b = ["x", "y", "x", "x"];
    checkValid(a, b, diffLines(a, b));
  });

  it("空行だけのファイル同士も扱える", () => {
    const a = ["", "", ""];
    const b = ["", ""];
    checkValid(a, b, diffLines(a, b));
  });

  it("maxD 打ち切り時も b を完全再現する (品質のみ低下)", () => {
    // 中間部が大きく乖離した入力に極小の maxD を与え、フォールバック経路を通す
    const a = ["head", ...Array.from({ length: 50 }, (_, i) => `a${i}`), "tail"];
    const b = ["head", ...Array.from({ length: 50 }, (_, i) => `b${i}`), "tail"];
    const ops = diffLines(a, b, 1);
    checkValid(a, b, ops);
    // 前置き・後置き以外は全削除 + 全挿入になる
    expect(ops.filter((o) => o.kind === "same")).toHaveLength(2);
  });

  it("疑似ランダム入力でも常に b を再現する (プロパティ)", () => {
    // 再現性のため線形合同法で決定的に生成する
    let seed = 12345;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let trial = 0; trial < 30; trial++) {
      const pool = ["p", "q", "r", "s", ""];
      const a = Array.from({ length: rand(20) }, () => pool[rand(pool.length)] as string);
      const b = Array.from({ length: rand(20) }, () => pool[rand(pool.length)] as string);
      checkValid(a, b, diffLines(a, b));
    }
  });
});
