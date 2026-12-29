import { createInterface } from "node:readline/promises";
import { currentHost } from "./host.ts";

/**
 * y/N 確認プロンプト。--yes 時は呼び出し側でスキップする。
 * details は、端末では先に表示済みのもの (VS Code 拡張の確認の画面に出すために渡す)
 */
export async function confirm(question: string, details: readonly string[] = []): Promise<boolean> {
  const host = currentHost();
  if (host !== null) return host.confirm(question, details);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}
