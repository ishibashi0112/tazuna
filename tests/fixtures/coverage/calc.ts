// 税込みの計算
export function total(price: number, qty: number): number {
  if (qty <= 0) {
    throw new Error("qty");
  }
  const sum = price * qty;
  /* 端数は切り捨て */
  return Math.floor(sum * 1.1);
}

export function unused(x: number): number {
  return x * 2;
}
