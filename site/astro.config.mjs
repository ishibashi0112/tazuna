// @ts-check
import { readFileSync } from "node:fs";
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

// 書いている時点の tazuna の版 (リポジトリ直下の package.json から読む)
const tazunaVersion = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "";
  } catch {
    return "";
  }
})();

const repo = "https://github.com/ishibashi0112/tazuna";

export default defineConfig({
  // 公開先 (Vercel)。サイトマップと正規の URL に使う
  site: "https://tazuna-khaki.vercel.app",
  // 外へ出る通信 (解析・外部フォント) は入れない。出力は静的な HTML だけ
  telemetry: false,
  vite: {
    define: { __TAZUNA_VERSION__: JSON.stringify(tazunaVersion) },
  },
  integrations: [
    starlight({
      title: "tazuna",
      description: "AI チャットで開発し、仕様書で判断する。tazuna のドキュメント",
      defaultLocale: "root",
      locales: { root: { label: "日本語", lang: "ja" } },
      social: [{ icon: "github", label: "GitHub", href: repo }],
      editLink: { baseUrl: `${repo}/edit/main/site/` },
      customCss: ["./src/styles/custom.css"],
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      sidebar: [
        {
          label: "はじめに",
          items: [
            { label: "tazuna とは", slug: "about" },
            { label: "3 者の役割", slug: "roles" },
            { label: "はじめる", slug: "getting-started" },
          ],
        },
        {
          label: "開発の流れ",
          items: [
            { label: "全体の流れ", slug: "flow/overview" },
            { label: "デモで見る", slug: "flow/demo" },
            { label: "仕様書で判断する", slug: "flow/spec" },
            { label: "途中で仕様を足す・変える", slug: "flow/change" },
            { label: "今あるプロジェクトで使う", slug: "flow/adopt" },
          ],
        },
        {
          label: "毎日の使い方",
          items: [
            { label: "1 回の往復", slug: "daily/loop" },
            { label: "確かめて残す", slug: "daily/verify" },
            { label: "うまくいかないとき", slug: "daily/trouble" },
          ],
        },
        {
          label: "道具",
          items: [
            { label: "パック", slug: "pack" },
            { label: "DB で確かめる (tazuna-db)", slug: "db" },
          ],
        },
        {
          label: "導入する",
          items: [{ label: "導入審査の方へ", slug: "security" }],
        },
        {
          label: "リファレンス",
          items: [
            { label: "コマンド早見表", slug: "reference/commands" },
            { label: "詳しい文書", slug: "reference/documents" },
          ],
        },
      ],
    }),
  ],
});
