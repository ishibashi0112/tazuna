/**
 * 状態を、画面に出す言葉とボタンにする (純粋関数)。パネルは、ここで決めたものを並べるだけ
 */
import { basename } from "node:path";
import type { ArrivedReason, State } from "./session.ts";

/** 手綱を持っている人。0: あなた / 1: AI チャット / 2: tazuna */
export type Turn = 0 | 1 | 2;

/** パネルから届く操作。これ以外は受け付けない */
export const ACTIONS = [
  "pack",
  "saveAndPack",
  "copy",
  "reveal",
  "setup",
  "diff",
  "diffFile",
  "undo",
  "apply",
  "saveAndApply",
  "applyAgain",
  "switchProject",
  "toggleAuto",
  "log",
] as const;
export type Action = (typeof ACTIONS)[number];

export interface Button {
  label: string;
  action: Action;
}

export type Block =
  | { type: "text"; text: string }
  /** 見出しの 1 行と、薄い補足 */
  | { type: "fact"; title: string; note?: string }
  | { type: "steps"; steps: { title: string; note?: string }[] }
  | { type: "files"; files: { path: string; name: string; label: string; count: string }[] }
  | { type: "list"; title: string; items: string[] }
  | { type: "output"; text: string }
  | { type: "buttons"; buttons: Button[] };

export interface View {
  turn: Turn;
  headline: string;
  sub?: string;
  primary?: Button & { keys?: string };
  blocks: Block[];
  /** 対象のプロジェクト (無ければ出さない) */
  project?: { name: string; note: string };
  auto: boolean;
  /** ステータスバーの文字 */
  status: string;
}

export interface ViewContext {
  now: Date;
  project: { name: string; note: string } | null;
  auto: boolean;
  /** 直前の操作の結果の 1 行 */
  note: string | null;
  /** changes.md を待っているのがほかのプロジェクトなら、その名前 */
  waitingElsewhere: string | null;
  /** パックのショートカットキーの表示 */
  packKeys: string;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** 今日なら時刻だけ、違えば日付も */
export function timeLabel(at: Date, now: Date): string {
  const hm = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  return at.toDateString() === now.toDateString() ? hm : `${at.getMonth() + 1}/${at.getDate()} ${hm}`;
}

const charsLabel = (chars: number): string => `約 ${(Math.max(1, Math.round(chars / 1000)) * 1000).toLocaleString("en-US")} 文字`;

const text = (value: string): Block => ({ type: "text", text: value });
const buttons = (...list: (Button | null)[]): Block[] => {
  const shown = list.filter((b): b is Button => b !== null);
  return shown.length === 0 ? [] : [{ type: "buttons", buttons: shown }];
};

/** ファイル名を 3 つまで並べる */
function fileNames(paths: readonly string[]): string {
  const names = paths.slice(0, 3).map((p) => basename(p));
  return paths.length > 3 ? `${names.join("、")} など ${paths.length} 件` : names.join("、");
}

export function describe(state: State, context: ViewContext): View {
  const view = compose(state, context);
  return {
    ...view,
    blocks: context.note === null ? view.blocks : [{ type: "fact", title: context.note }, ...view.blocks],
    ...(context.project === null ? {} : { project: context.project }),
    auto: context.auto,
  };
}

type Body = Omit<View, "auto" | "project">;

function compose(state: State, context: ViewContext): Body {
  const { now } = context;
  const pack: Button = { label: "パックを作ってコピー", action: "pack" };
  switch (state.mode) {
    case "none":
      return {
        turn: 0,
        headline: "使うフォルダーを選ぶ",
        primary: { label: "フォルダーを選ぶ", action: "switchProject" },
        blocks: [text("ソリューション (.sln) やコードのあるフォルダーを選びます。次に開いたときは、前回のものから始めます。")],
        status: "フォルダーを選んでください",
      };
    case "setup":
      return {
        turn: 0,
        headline: "はじめに設定を作る",
        primary: { label: "設定を作る", action: "setup" },
        blocks: [
          text(
            "このフォルダーでは、まだ tazuna を使っていません。設定ファイルと仕様書の置き場 (docs/spec) を作り、.gitignore に書き足します。すでにあるファイルの中身は変えません。",
          ),
          ...buttons(state.canPack ? { label: "作らずにパックだけ試す", action: "pack" } : null),
        ],
        status: "設定を作れます",
      };
    case "ready":
      return {
        turn: 0,
        headline: "パックを作って、チャットに貼る",
        primary: { ...pack, keys: context.packKeys },
        blocks:
          state.last === null
            ? [text("コードと仕様書を 1 つにまとめて、クリップボードに入れます。")]
            : [
                text(
                  `前回のパックは ${timeLabel(state.last.at, now)} です。` +
                    (state.last.appliedSince > 0
                      ? `そのあと ${state.last.appliedSince} 回当てたので、作り直すと今のコードが入ります。`
                      : "作り直すと、今のコードが入ります。"),
                ),
                ...buttons({ label: "前回のパックをコピー", action: "copy" }),
              ],
        status: "パックを作れます",
      };
    case "waiting":
    case "big":
      return handedOver(state, context);
    case "working":
      return working(state.what);
    case "applied":
      return applied(state, context, pack);
    case "failed":
      return failed(state);
    case "arrived":
      return arrived(state, context);
    case "stopped":
      return stopped(state, context);
    case "trouble":
      return trouble(state);
  }
}

function handedOver(state: State & { mode: "waiting" | "big" }, context: ViewContext): Body {
  const big = state.mode === "big";
  const next =
    context.waitingElsewhere !== null
      ? `いまは ${context.waitingElsewhere} の changes.md を待っています。ここで待つには、パックを作り直します。`
      : context.auto
        ? "返ってきた changes.md をダウンロードすると、自動で当てます。ここで押すものはありません。"
        : "返ってきた changes.md をダウンロードすると、ここに「当てる」ボタンが出ます。";
  const unsaved: Block[] =
    state.unsaved.length === 0
      ? []
      : [
          text(`${fileNames(state.unsaved)} は保存していなかったので、保存済みの中身が入っています。`),
          ...buttons({ label: "保存して作り直す", action: "saveAndPack" }),
        ];
  const again: Block[] = buttons(
    { label: big ? "指示文をコピー" : state.copied ? "もう一度コピー" : "コピーする", action: "copy" },
    { label: "作り直す", action: "pack" },
  );
  if (big) {
    return {
      turn: 1,
      headline: "ファイルを添付して、本文に貼る",
      primary: { label: "添付するファイルを表示", action: "reveal" },
      blocks: [
        {
          type: "steps",
          steps: [
            { title: `${basename(state.packPath)} を添付する`, note: `${charsLabel(state.chars)}。本文には入りきりません` },
            { title: "本文に貼り付ける", note: state.copied ? "指示文はコピー済みです" : "指示文は下のボタンでコピーできます" },
            { title: "続けて、やりたいことを書いて送る" },
          ],
        },
        text(next),
        ...unsaved,
        ...again,
      ],
      status: "changes.md を待っています",
    };
  }
  return {
    turn: 1,
    headline: "チャットに貼って、やりたいことを書く",
    blocks: [
      state.copied
        ? { type: "fact", title: "パックをコピー済み", note: `${charsLabel(state.chars)}。添付は要りません` }
        : { type: "fact", title: "パックはできています", note: `${charsLabel(state.chars)}。コピーして貼ります` },
      text(next),
      ...unsaved,
      ...again,
    ],
    status: "changes.md を待っています",
  };
}

function working(what: "pack" | "apply" | "undo" | "setup"): Body {
  const [headline, note] = {
    pack: ["パックを作っています", "コードと仕様書を 1 つにまとめています"],
    apply: ["変更を当てています", "changes.md を今のコードと照らしています"],
    undo: ["元に戻しています", "当てる前の中身を書き戻しています"],
    setup: ["設定を作っています", "プロジェクトの形を調べています"],
  }[what] as [string, string];
  return { turn: 2, headline, blocks: [text(note)], status: "作業中" };
}

function countLabel(added: number | null, removed: number | null): string {
  if (added === null || removed === null) return "";
  return [added > 0 ? `+${added}` : "", removed > 0 ? `−${removed}` : ""].filter((s) => s !== "").join(" ");
}

function applied(state: State & { mode: "applied" }, context: ViewContext, pack: Button): Body {
  const { change } = state;
  return {
    turn: 0,
    headline: "差分を見て、動かして確かめる",
    primary: { label: "差分を開く", action: "diff" },
    blocks: [
      {
        type: "fact",
        title: change.title || "変更を当てました",
        note: `${timeLabel(change.at, context.now)} に ${change.files.length} ファイルを変更`,
      },
      {
        type: "files",
        files: change.files.map((f) => ({
          path: f.path,
          name: basename(f.path),
          label: f.label,
          count: countLabel(f.added, f.removed),
        })),
      },
      ...buttons({ label: "この変更を元に戻す", action: "undo" }),
      ...(change.decisions.length === 0
        ? []
        : [{ type: "list", title: "AI が決めたこと", items: change.decisions } satisfies Block]),
      text("続きは、同じチャットに書くだけです。別の作業に移るときは、パックを作り直して新しいチャットに貼ります。"),
      ...buttons(pack),
    ],
    status: `${change.files.length} ファイルに当てました`,
  };
}

function failed(state: State & { mode: "failed" }): Body {
  const [first] = state.files;
  const total = state.files.reduce((sum, f) => sum + f.count, 0);
  const title =
    first === undefined
      ? "changes.md の書き方が決まりと違います"
      : state.files.length === 1
        ? `${basename(first.path)} の ${total} か所が合いません`
        : `${basename(first.path)} など ${state.files.length} ファイルの ${total} か所が合いません`;
  return {
    turn: 0,
    headline: "レポートをチャットに貼る",
    sub: "当てられませんでした。コードは変わっていません。",
    primary: { label: state.copied ? "もう一度コピー" : "レポートをコピー", action: "copy" },
    blocks: [
      { type: "fact", title, note: state.copied ? "レポートはコピー済みです" : "レポートはまだコピーしていません" },
      text("同じチャットに貼ると、AI が直した changes.md を出します。2 回続けて合わないときは、パックを作り直して新しいチャットに貼ります。"),
      ...buttons({ label: "パックを作り直す", action: "pack" }),
    ],
    status: "当てられませんでした",
  };
}

function arrived(state: State & { mode: "arrived" }, context: ViewContext): Body {
  const name = basename(state.path);
  const why: Record<ArrivedReason, string> = {
    manual: `${name} が届いています。`,
    earlier: `${name} は、VS Code を閉じている間に届いたものです。`,
    elsewhere: `${name} は、このプロジェクトのパックへの返事ではないかもしれないため、まだ当てていません。中身を確かめてから当ててください。`,
    unsaved: `${fileNames(state.unsaved)} に保存していない変更があるため、まだ当てていません。`,
  };
  const save = state.reason === "unsaved";
  return {
    turn: 0,
    headline: "届いた変更を当てる",
    primary: save
      ? { label: "保存して当てる", action: "saveAndApply" }
      : { label: context.project === null ? "当てる" : `${context.project.name} に当てる`, action: "apply" },
    blocks: [
      { type: "fact", title: state.title },
      text(why[state.reason]),
      ...(state.targets.length === 0
        ? []
        : [{ type: "list", title: "変えるファイル", items: state.targets } satisfies Block]),
    ],
    status: "changes.md が届いています",
  };
}

function stopped(state: State & { mode: "stopped" }, context: ViewContext): Body {
  const name = basename(state.path);
  const where = context.project?.name ?? "このフォルダー";
  switch (state.why) {
    case "already-applied":
      return {
        turn: 0,
        headline: "この変更は、もう入っています",
        blocks: [
          text(`${name} の変更は、すべて今のコードに入っていました。何も書き込んでいません。`),
          text("続きは、同じチャットに書くだけです。"),
          ...buttons({ label: "パックを作り直す", action: "pack" }),
        ],
        status: "もう入っています",
      };
    case "duplicate":
      return {
        turn: 0,
        headline: "新しい changes.md をダウンロードする",
        sub: "前に当てたものと同じだったので、止めました。",
        blocks: [
          text(`${name} は、前にダウンロードしたものを取り違えていないか確かめてください。最新の回答のものをダウンロードすると、そのまま当てます。`),
          text("git などで戻したため、もう一度当てたいときだけ押します。"),
          ...buttons({ label: "もう一度当てる", action: "applyAgain" }),
        ],
        status: "同じ changes.md なので止めました",
      };
    case "other-repo":
      return {
        turn: 0,
        headline: "別のプロジェクトの変更のようです",
        sub: "当てていません。コードは変わっていません。",
        primary: { label: "プロジェクトを切り替える", action: "switchProject" },
        blocks: [text(`${name} が変えようとしているファイルは、${where} に 1 つもありません。ファイルはダウンロードフォルダーに残しています。`)],
        status: "別のプロジェクトの変更のようです",
      };
  }
}

/** 記録の終わりの方だけを出す (くわしくは記録を開く) */
function tail(message: string): string {
  const lines = message.split("\n").filter((l) => l.trim() !== "");
  return lines.slice(-12).join("\n");
}

function trouble(state: State & { mode: "trouble" }): Body {
  const message = tail(state.message);
  const output: Block[] = message === "" ? [] : [{ type: "output", text: message }];
  const log: Button = { label: "記録を開く", action: "log" };
  const headline = {
    pack: "パックを作れませんでした",
    setup: "設定を作れませんでした",
    undo: "元に戻せませんでした",
    apply: "当てられませんでした",
    config: "設定ファイルを直す",
  }[state.what];
  const writes = state.what === "apply" || state.what === "undo";
  const lead = writes
    ? state.midway === true
      ? "途中で止まりました。書きかけのファイルがないか、ソース管理の差分で確かめてください。"
      : "ファイルは、いまの中身のままです。"
    : state.what === "config"
      ? "設定を読めないため、changes.md を待っていません。"
      : "";
  return {
    turn: 0,
    headline,
    ...(lead === "" ? {} : { sub: lead }),
    blocks: [
      ...output,
      ...buttons(
        state.what === "pack" || state.what === "config" ? { label: "もう一度試す", action: "pack" } : null,
        log,
      ),
    ],
    status: headline,
  };
}
