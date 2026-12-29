import { describe as group, expect, it } from "vitest";
import type { State } from "../vscode/src/session.ts";
import { ACTIONS, describe, timeLabel, type View, type ViewContext } from "../vscode/src/view.ts";

const now = new Date(2026, 11, 29, 11, 0);
const context: ViewContext = {
  now,
  project: { name: "order-app", note: "~/order-app" },
  auto: true,
  note: null,
  waitingElsewhere: null,
  packKeys: "Ctrl+Alt+P",
};
const at = new Date(2026, 11, 29, 10, 58);
const change = {
  id: "2026-12-29_1058",
  at,
  title: "受注入力に大口注文の確認を追加",
  decisions: ["大口は 100 万円以上とする"],
  files: [
    { path: "App/OrderForm.vb", op: "replace" as const, label: "", isDoc: false, added: 8, removed: 0 },
    { path: "docs/spec/受注入力.md", op: "replace" as const, label: "仕様書", isDoc: true, added: 4, removed: 2 },
    { path: "App/big.vb", op: "replace" as const, label: "", isDoc: false, added: null, removed: null },
  ],
};

const STATES: State[] = [
  { mode: "none" },
  { mode: "setup", canPack: true },
  { mode: "setup", canPack: false },
  { mode: "ready", last: null },
  { mode: "ready", last: { at, appliedSince: 2 } },
  { mode: "ready", last: { at, appliedSince: 0 } },
  { mode: "waiting", chars: 95_800, packPath: "/x/repomix-output.xml", copied: true, unsaved: ["/x/a.vb"] },
  { mode: "big", chars: 345_100, packPath: "/x/repomix-output.xml", copied: false, unsaved: [] },
  { mode: "working", what: "pack" },
  { mode: "applied", change },
  { mode: "failed", files: [{ path: "App/OrderForm.vb", count: 1 }], report: "r", copied: true },
  { mode: "failed", files: [], report: "r", copied: false },
  { mode: "arrived", path: "/dl/changes.md", title: "t", targets: ["a.vb"], reason: "earlier", unsaved: [] },
  { mode: "arrived", path: "/dl/changes.md", title: "t", targets: [], reason: "unsaved", unsaved: ["/x/a.vb"] },
  { mode: "stopped", why: "already-applied", path: "/dl/changes.md" },
  { mode: "stopped", why: "duplicate", path: "/dl/changes.md" },
  { mode: "stopped", why: "other-repo", path: "/dl/changes.md" },
  { mode: "trouble", what: "pack", message: "a\nb" },
  { mode: "trouble", what: "apply", message: "", midway: true },
  { mode: "trouble", what: "undo", message: "x" },
  { mode: "trouble", what: "config", message: "x" },
];

const buttonsOf = (view: View): string[] => [
  ...(view.primary === undefined ? [] : [view.primary.action]),
  ...view.blocks.flatMap((b) => (b.type === "buttons" ? b.buttons.map((x) => x.action) : [])),
];

group("VS Code 拡張: 画面の言葉とボタン (vscode/src/view.ts)", () => {
  it("どの状態にも見出しとステータスバーの文字があり、ボタンはパネルが受け付けるものだけ", () => {
    for (const state of STATES) {
      const view = describe(state, context);
      expect(view.headline).not.toBe("");
      expect(view.status).not.toBe("");
      for (const action of buttonsOf(view)) expect(ACTIONS).toContain(action);
    }
  });

  it("あなたの番なら、次に押すものか、次にすることの説明がある", () => {
    for (const state of STATES) {
      const view = describe(state, context);
      if (view.turn === 0) expect(buttonsOf(view).length, state.mode).toBeGreaterThan(0);
    }
  });

  it("当てた変更は、題・AI が決めたこと・ファイルごとの増減を出す", () => {
    const view = describe(STATES[9] as State, context);
    expect(view.blocks[0]).toEqual({ type: "fact", title: change.title, note: "10:58 に 3 ファイルを変更" });
    expect(view.blocks[1]).toMatchObject({
      files: [
        { name: "OrderForm.vb", label: "", count: "+8" },
        { name: "受注入力.md", label: "仕様書", count: "+4 −2" },
        { name: "big.vb", count: "" },
      ],
    });
    expect(view.blocks[3]).toEqual({ type: "list", title: "AI が決めたこと", items: ["大口は 100 万円以上とする"] });
  });

  it("コピーできていないものを、コピー済みと書かない", () => {
    for (const state of STATES) {
      if ((state.mode === "waiting" || state.mode === "big" || state.mode === "failed") && !state.copied) {
        expect(JSON.stringify(describe(state, context))).not.toContain("コピー済み");
      }
    }
  });

  it("ほかのプロジェクトを待っている間は、自動で当てると書かない", () => {
    const text = JSON.stringify(describe(STATES[6] as State, { ...context, waitingElsewhere: "stock-app" }));
    expect(text).toContain("stock-app の changes.md を待っています");
    expect(text).not.toContain("自動で当てます");
  });

  it("時刻は今日なら時刻だけ", () => {
    expect(timeLabel(at, now)).toBe("10:58");
    expect(timeLabel(new Date(2026, 11, 28, 9, 5), now)).toBe("12/28 09:05");
  });
});
