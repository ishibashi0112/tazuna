import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.ts";

describe("cli", () => {
  it("--version が 0 で終了する", async () => {
    expect(await main(["--version"])).toBe(0);
  });

  it("存在しない changes.md パスは 1 で終了する", async () => {
    expect(await main(["/no/such/changes.md"])).toBe(1);
  });

  it("先頭の -- 区切りを無視する (pnpm dev -- pack 対応)", async () => {
    // "--" が残ると "pack" が apply のパス引数と解釈されてしまう
    expect(await main(["--", "--version"])).toBe(0);
  });

  it("無くなったコマンドは、適用のパスとは取り違えずに代わりを案内して 1 で終了する", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => (lines.push(String(chunk)), true)) as typeof process.stderr.write);
    try {
      for (const name of ["build", "verify", "commit", "show", "list", "docs", "flow", "migrate"]) {
        lines.length = 0;
        expect(await main([name])).toBe(1);
        expect(lines.join("")).toContain(`tazuna ${name} は tazuna 0.46.0 で無くなりました。`);
      }
    } finally {
      spy.mockRestore();
    }
  });
});
