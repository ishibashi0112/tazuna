/**
 * 行単位の diff (適用の結果の増減の行数と、足した・変えた行の検査に使う)。
 *
 * 不変条件: どんな入力でも「ops を a に適用すると b が完全再現される」。
 * Myers の探索を maxD で打ち切った場合は中間部を全削除+全挿入として返す
 * (表示が粗くなるだけで内容は欠けない)。
 */

export type DiffOp =
  | { kind: "same"; a: number; b: number }
  | { kind: "del"; a: number }
  | { kind: "ins"; b: number };

const DEFAULT_MAX_D = 2000;

/**
 * 行配列 a → b で足した行と消した行の数 (適用の結果の表示用)。
 * 差が大きく diffLines が全削除 + 全挿入に打ち切ったときは null (全行の入れ替えと見せない。行の内容ごとの数の差でも
 * 並べ替えを 0 と数えてしまうため、数えない)
 */
export function countLineChanges(
  a: readonly string[],
  b: readonly string[],
): { added: number; removed: number } | null {
  let added = 0;
  let removed = 0;
  for (const op of diffLines(a, b)) {
    if (op.kind === "ins") added++;
    else if (op.kind === "del") removed++;
  }
  return added + removed <= DEFAULT_MAX_D ? { added, removed } : null;
}

/** 行配列 a → b の差分を返す。インデックスはともに 0-based */
export function diffLines(
  a: readonly string[],
  b: readonly string[],
  maxD: number = DEFAULT_MAX_D,
): DiffOp[] {
  // 共通の前置き・後置きを先に確定する (パッチ適用前後の比較では大半が共通)
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) {
    suf++;
  }

  const ops: DiffOp[] = [];
  for (let i = 0; i < pre; i++) ops.push({ kind: "same", a: i, b: i });
  for (const op of diffMiddle(a.slice(pre, a.length - suf), b.slice(pre, b.length - suf), maxD)) {
    if (op.kind === "same") ops.push({ kind: "same", a: op.a + pre, b: op.b + pre });
    else if (op.kind === "del") ops.push({ kind: "del", a: op.a + pre });
    else ops.push({ kind: "ins", b: op.b + pre });
  }
  for (let i = 0; i < suf; i++) {
    ops.push({ kind: "same", a: a.length - suf + i, b: b.length - suf + i });
  }
  return ops;
}

/** 全削除 + 全挿入 (共通行の探索なし)。maxD 打ち切り時のフォールバック */
function fallbackAll(n: number, m: number): DiffOp[] {
  const ops: DiffOp[] = [];
  for (let i = 0; i < n; i++) ops.push({ kind: "del", a: i });
  for (let j = 0; j < m; j++) ops.push({ kind: "ins", b: j });
  return ops;
}

/** Myers O(ND) 貪欲法。a と b は共通の前置き・後置きを持たない前提 */
function diffMiddle(a: readonly string[], b: readonly string[], maxD: number): DiffOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return fallbackAll(n, m);

  // |k| <= d <= cap なので V 配列は 2*cap+1 で足りる (スナップショット総量の上限も抑える)
  const cap = Math.min(n + m, maxD);
  const offset = cap;
  const v = new Int32Array(2 * cap + 1);
  const trace: Int32Array[] = [];
  let found = -1;

  outer: for (let d = 0; d <= cap; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[offset + k - 1] as number) < (v[offset + k + 1] as number))) {
        x = v[offset + k + 1] as number;
      } else {
        x = (v[offset + k - 1] as number) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break outer;
      }
    }
  }
  if (found === -1) return fallbackAll(n, m);

  // バックトラック (trace[d] は深さ d-1 終了時点の V)
  const rev: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vp = trace[d] as Int32Array;
    const k = x - y;
    const down =
      k === -d || (k !== d && (vp[offset + k - 1] as number) < (vp[offset + k + 1] as number));
    const prevK = down ? k + 1 : k - 1;
    const prevX = vp[offset + prevK] as number;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      rev.push({ kind: "same", a: x - 1, b: y - 1 });
      x--;
      y--;
    }
    rev.push(down ? { kind: "ins", b: prevY } : { kind: "del", a: prevX });
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    rev.push({ kind: "same", a: x - 1, b: y - 1 });
    x--;
    y--;
  }
  return rev.reverse();
}
