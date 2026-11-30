/**
 * 走らせる前の確認 (tazuna verify。v0.30.0)。純粋関数。
 *
 * 検証を走らせると、変更後のビルド・テストの定義がこの PC で動く。定義を変える変更 (.vbproj の Exec・
 * package.json の scripts・テストの設定など) は、検証そのものを弱める (テストを外す・通ったことにする) こともできる。
 * そこで、定義のファイルの変更を抜き出して人に見せ、OK するまで走らせない。どのファイルを定義とみなすかは
 * ファイル名だけで決める (中身を推測しない)。少し多めに拾っても、見るのは数ファイルで済む
 */
import { diffLines } from "./diff.ts";
import { decodeShiftJis } from "./encoding.ts";

/** 定義とみなす拡張子 (小文字) */
const DEFINITION_EXTENSIONS = new Set([
  // MSBuild・Visual Studio
  ".sln",
  ".slnx",
  ".slnf",
  ".vbproj",
  ".csproj",
  ".fsproj",
  ".vcxproj",
  ".proj",
  ".props",
  ".targets",
  ".runsettings",
  ".testsettings",
  // スクリプト (手順から呼ばれ得る)
  ".ps1",
  ".psm1",
  ".bat",
  ".cmd",
  ".sh",
  ".mk",
  ".gradle",
]);

/** 定義とみなすファイル名 (小文字) */
const DEFINITION_NAMES = new Set([
  "package.json",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  "pnpm-workspace.yaml",
  "nuget.config",
  "packages.config",
  "global.json",
  "makefile",
  "gnumakefile",
  "cmakelists.txt",
  "pom.xml",
  "gradle.properties",
  "gradlew",
  "build.gradle.kts",
  "settings.gradle.kts",
  "pytest.ini",
  "pyproject.toml",
  "setup.cfg",
  "setup.py",
  "tox.ini",
  "noxfile.py",
  "conftest.py",
  "cargo.toml",
  "build.rs",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "jenkinsfile",
  // tazuna と @tazuna/db (旧 ashiato) の設定
  "tazuna.config.json",
  "slnmix.config.json",
  "data-rules.json",
]);

/** テスト・ビルド・型検査・lint の設定ファイル (vitest.config.ts・jest.config.js・tsconfig.app.json・.mocharc.yml など) */
const DEFINITION_PATTERNS = [
  /^(vitest|vite|jest|playwright|cypress|karma|e2e|webpack|rollup|babel|eslint|prettier|stryker)\.(config|workspace)\.[a-z]+$/,
  /^vitest\.workspace\.[a-z]+$/,
  /^tsconfig(\..+)?\.json$/,
  /^\.mocharc(\.[a-z]+)?$/,
  /^\.babelrc(\.[a-z]+)?$/,
  /^\.eslintrc(\.[a-z]+)?$/,
  /^directory\.(build|packages)\.[a-z]+$/,
];

/** ビルド・テストの定義を変えるファイルか (ルートからの相対・`/` 区切り) */
export function isDefinitionFile(path: string): boolean {
  const segments = path.split(/[\\/]/);
  const name = (segments[segments.length - 1] ?? "").toLowerCase();
  // CI の定義 (GitHub Actions)
  const lower = segments.map((s) => s.toLowerCase());
  const at = lower.indexOf(".github");
  if (at !== -1 && lower[at + 1] === "workflows") return true;
  // 入れたパッケージ (手順が走らせるテストの道具そのもの)。.gitignore にあるので git の差分には出ず、changes.md で
  // 書いたときにだけ見つかる
  if (lower.slice(0, -1).includes("node_modules")) return true;
  if (DEFINITION_NAMES.has(name)) return true;
  const dot = name.lastIndexOf(".");
  if (dot > 0 && DEFINITION_EXTENSIONS.has(name.slice(dot))) return true;
  return DEFINITION_PATTERNS.some((re) => re.test(name));
}

/** 表示用に文字列の行にする (UTF-8 として読めなければ Shift_JIS)。NUL を含むもの (バイナリ) は null */
export function decodeForDisplay(bytes: Uint8Array): string[] | null {
  if (bytes.includes(0)) return null;
  let body = bytes;
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) body = body.subarray(3);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    text = decodeShiftJis(body);
  }
  if (text === "") return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * 変更前と変更後の行から、統一 diff の形の行を作る (前後 3 行の文脈。@@ の見出し付き)。
 * 長いときは maxLines で打ち切り、残りの行数を最後の行に書く
 */
export function renderUnifiedDiff(before: readonly string[], after: readonly string[], maxLines = 200, context = 3): string[] {
  const ops = diffLines(before, after);
  const changed = ops.map((op) => op.kind !== "same");
  const out: string[] = [];
  let i = 0;
  while (i < ops.length) {
    if (!changed[i]) {
      i++;
      continue;
    }
    // この変更のまとまり (間の同じ行が context * 2 以下なら 1 つにつなぐ)
    const start = Math.max(0, i - context);
    let end = i;
    for (;;) {
      while (end < ops.length && changed[end]) end++;
      let next = end;
      while (next < ops.length && !changed[next]) next++;
      if (next < ops.length && next - end <= context * 2) {
        end = next;
        continue;
      }
      end = Math.min(ops.length, end + context);
      break;
    }
    // 見出しの行番号 (1 始まり)
    let aStart = 0;
    let bStart = 0;
    for (let k = 0; k < start; k++) {
      const op = ops[k];
      if (op === undefined) continue;
      if (op.kind !== "ins") aStart++;
      if (op.kind !== "del") bStart++;
    }
    const hunk: string[] = [];
    let aLen = 0;
    let bLen = 0;
    for (let k = start; k < end; k++) {
      const op = ops[k];
      if (op === undefined) continue;
      if (op.kind === "same") {
        hunk.push(` ${before[op.a] ?? ""}`);
        aLen++;
        bLen++;
      } else if (op.kind === "del") {
        hunk.push(`-${before[op.a] ?? ""}`);
        aLen++;
      } else {
        hunk.push(`+${after[op.b] ?? ""}`);
        bLen++;
      }
    }
    out.push(`@@ -${aLen === 0 ? aStart : aStart + 1},${aLen} +${bLen === 0 ? bStart : bStart + 1},${bLen} @@`, ...hunk);
    i = end;
  }
  if (out.length > maxLines) {
    const rest = out.length - maxLines;
    return [...out.slice(0, maxLines), `… (残り ${rest} 行。git diff などで確かめてください)`];
  }
  return out;
}
