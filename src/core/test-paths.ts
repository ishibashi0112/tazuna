/** テストのファイルの見分け方 (パスだけで決める)。純粋関数 */
const TEST_DIRS = new Set(["test", "tests", "__tests__", "spec", "specs", "e2e", "checks", "testing"]);
const TEST_NAME = [
  /\.(test|spec|e2e|cy)\.[a-z0-9]+$/i,
  /(^|[._-])tests?\.(vb|cs|fs|java|kt|go|py|rb|php|ts|js)$/i,
  /Tests?\d*\.(vb|cs|fs|java|kt)$/,
  /^test_.+\.py$/i,
  /_test\.(go|py|rb)$/i,
  /\.verify\.md$/i,
];

const DOC_NAME = /\.(md|markdown|txt|rst|adoc)$/i;

/** テストのファイル (テストのフォルダの中か、テストの名前の付け方。文書は verify.md だけ) */
export function isTestPath(path: string): boolean {
  const segments = path.split(/[\\/]/);
  const name = segments[segments.length - 1] ?? "";
  if (DOC_NAME.test(name) && !/\.verify\.md$/i.test(name)) return false;
  if (segments.slice(0, -1).some((s) => TEST_DIRS.has(s.toLowerCase()) || /\.tests?$/i.test(s))) return true;
  return TEST_NAME.some((re) => re.test(name));
}
