/**
 * 1 つの窓の中の tazuna。パックを作る・changes.md を待って当てる・元に戻す、をまとめ、いま誰の番かを状態として持つ。
 *
 * - 画面に出す状態は、なるべくファイル (パックの時刻と履歴) から決める。VS Code を開き直しても、ターミナルの
 *   tazuna で当てても、同じ所から続けられるように
 * - ダウンロードフォルダはどのプロジェクトも同じなので、当てるのは「いちばん後にパックを作ったプロジェクト」だけ。
 *   tazuna watch と同じ印 (src/infra/watch-lock.ts) を使い、同じフォルダを見るものを 1 つにする
 * - vscode を import しない (テストで実物のファイルを使って確かめられるように)
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { runApply, type ApplyResult, type DetectedChanges } from "../../src/commands/apply.ts";
import { initCommand } from "../../src/commands/init.ts";
import { packCommand } from "../../src/commands/pack.ts";
import { undoCommand } from "../../src/commands/undo.ts";
import { readLastPack } from "../../src/commands/watch-pack.ts";
import { hasChangesHeading, parseChangesRecovering } from "../../src/core/parser.ts";
import { initialWatchState, observeWatch, type WatchedFile, type WatchState } from "../../src/core/watch.ts";
import { loadConfig } from "../../src/infra/config.ts";
import { findRecentChangesFiles, listChangesFiles, resolveDownloadsDir } from "../../src/infra/downloads.ts";
import { historyRoot } from "../../src/infra/history.ts";
import { moveToUnapplied } from "../../src/infra/unapplied.ts";
import {
  acquireWatchLock,
  checkWatchLock,
  peekWatchLock,
  releaseWatchLock,
  watchLockPath,
  type WatchLock,
} from "../../src/infra/watch-lock.ts";
import { PASTE_LIMIT_CHARS, planHandoff } from "../../src/pack/handoff.ts";
import { latestApplied, readApplied, summaryOf, type AppliedChange } from "./applied.ts";
import type { Bridge } from "./bridge.ts";
import {
  isConfigured,
  isInside,
  nameOf,
  packTargetOf,
  packTimeOf,
  rootOf,
  samePath,
  type Project,
} from "./project.ts";
import { isLastPacked, type KnownProject } from "./store.ts";

/** 届いた changes.md をすぐに当てなかった理由 */
export type ArrivedReason = "manual" | "unsaved" | "elsewhere" | "earlier";

export type State =
  | { mode: "none" }
  | { mode: "setup"; canPack: boolean }
  | { mode: "ready"; last: { at: Date; appliedSince: number } | null }
  | {
      /** waiting: 本文に貼るだけ / big: パックを添付して、指示文を貼る */
      mode: "waiting" | "big";
      chars: number;
      packPath: string;
      copied: boolean;
      /** パックを作ったときに保存していなかったファイル (パックには保存済みの中身が入っている) */
      unsaved: string[];
    }
  | { mode: "working"; what: "pack" | "apply" | "undo" | "setup" }
  | { mode: "applied"; change: AppliedChange }
  | { mode: "failed"; files: { path: string; count: number }[]; report: string; copied: boolean }
  | { mode: "arrived"; path: string; title: string; targets: string[]; reason: ArrivedReason; unsaved: string[] }
  | { mode: "stopped"; why: "already-applied" | "duplicate" | "other-repo"; path: string }
  /** midway: 書き込みの途中だったかもしれない */
  | { mode: "trouble"; what: "pack" | "apply" | "undo" | "setup" | "config"; message: string; midway?: boolean };

export interface SessionDeps {
  bridge: Bridge;
  /** 保存していない変更のあるファイル (絶対パス) */
  unsavedFiles(): string[];
  save(paths: readonly string[]): Promise<boolean>;
  /** ソリューションが複数あるとき、どれかを選んでもらう (やめたら undefined) */
  chooseTarget(project: Project, candidates: readonly string[]): Promise<string | undefined>;
  /** 使ったことのあるプロジェクト (ほかの窓で使ったものも) */
  knownProjects(): readonly KnownProject[];
  /** パックを作った・設定を作ったプロジェクトを覚える */
  remember(project: Project, root: string, packedAt: number | null): void;
  autoApply(): boolean;
  onChange(): void;
  now?(): Date;
  /** 印を置くフォルダ (テスト用。既定は一時フォルダ) */
  lockDir?: string;
  /** 当てなかった changes.md を unapplied/ へ移すまでの猶予 (ミリ秒) */
  tidyDelayMs?: number;
  /** ほかの窓が当てるのを待つ時間 (ミリ秒) */
  yieldMs?: number;
  /** 作業中の画面を描く間 (ミリ秒) */
  paintMs?: number;
}

/** これより前のパック・変更は、いまの作業の続きとみなさない */
const RECENT_MS = 12 * 60 * 60 * 1000;
/** tazuna watch と同じ猶予 (src/commands/watch.ts) */
const TIDY_DELAY_MS = 15_000;
const YIELD_MS = 5_000;

type Found = WatchedFile & { origin: DetectedChanges["origin"] };

interface Later {
  path: string;
  stamp: string;
  due: number;
}

const stampOf = (path: string): string | null => {
  try {
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
};

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export class Session {
  private readonly deps: SessionDeps;
  private current: Project | null = null;
  private root = "";
  private downloads: string | null = null;
  private shown: State = { mode: "none" };
  private shownNote: string | null = null;
  private working = false;
  private watch: WatchState = initialWatchState([]);
  private lock: WatchLock | null = null;
  private startedAt = new Date().toISOString();
  /** ほかの窓・ターミナルが見ているプロジェクト (この窓が見ていれば null) */
  private holderRoot: string | null = null;
  /** ほかの窓が当てるかもしれない changes.md。しばらく残っていれば、この窓で当てるか聞く */
  private yielded: Later[] = [];
  /** 当てなかった Downloads の changes.md。少し待ってから unapplied/ へ移す */
  private tidying: Later[] = [];
  /** 最後に見たファイルの様子 (ターミナルの tazuna などで変わったら、画面を作り直す) */
  private seen = "";

  constructor(deps: SessionDeps) {
    this.deps = deps;
  }

  get project(): Project | null {
    return this.current;
  }
  get projectRoot(): string {
    return this.root;
  }
  get downloadsDir(): string | null {
    return this.downloads;
  }
  get state(): State {
    return this.shown;
  }
  /** 直前の操作の結果の 1 行 (次の操作で消える) */
  get note(): string | null {
    return this.shownNote;
  }
  get busy(): boolean {
    return this.working;
  }
  /** changes.md を待っているのが、この窓ではなくほかのプロジェクトなら、その名前 */
  get waitingElsewhere(): string | null {
    return this.holderRoot === null || samePath(this.holderRoot, this.root) ? null : nameOf(this.holderRoot);
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private log(line: string): void {
    this.deps.bridge.write("stdout", `${line}\n`);
  }

  private show(state: State, note: string | null = null): void {
    this.shown = state;
    this.shownNote = note;
    this.deps.onChange();
  }

  /** 対象を決める (null は対象なし) */
  async open(project: Project | null): Promise<void> {
    this.releaseLock();
    this.current = project;
    this.root = project === null ? "" : rootOf(project);
    this.downloads = null;
    this.yielded = [];
    this.tidying = [];
    this.watch = initialWatchState([]);
    if (project === null) {
      this.show({ mode: "none" });
      return;
    }
    const root = this.root;
    try {
      const dir = await resolveDownloadsDir(loadConfig(root).downloadsDir);
      if (this.root !== root) return; // 待つ間に別のプロジェクトへ切り替わった
      this.downloads = dir;
    } catch (e) {
      if (this.root === root) this.show({ mode: "trouble", what: "config", message: messageOf(e) });
      return;
    }
    // 前からあるものは勝手に当てない (古い changes.md を黙って当てない)
    this.watch = initialWatchState(this.list());
    this.settleLock();
    this.refresh();
    this.offerEarlier();
  }

  /** いまのファイルの様子から、画面の状態を決める */
  refresh(note: string | null = null): void {
    if (this.current === null) {
      this.show({ mode: "none" }, note);
      return;
    }
    this.show(this.derive(), note);
    this.seen = this.signature();
  }

  private derive(): State {
    const now = this.now().getTime();
    const recent = (at: Date): boolean => now - at.getTime() < RECENT_MS;
    const last = readLastPack(this.root);
    const change = latestApplied(this.root);
    if (change !== null && recent(change.at) && (last === null || change.at > last.packAt)) {
      return { mode: "applied", change };
    }
    if (last !== null && recent(last.packAt) && last.appliedSince === 0) {
      const waiting = this.handedOver(last, false, []);
      if (waiting !== null) return waiting;
    }
    if (last === null && !isConfigured(this.root)) {
      return { mode: "setup", canPack: this.current !== null && packTargetOf(this.current).kind !== "error" };
    }
    return { mode: "ready", last: last === null ? null : { at: last.packAt, appliedSince: last.appliedSince } };
  }

  private handedOver(last: NonNullable<ReturnType<typeof readLastPack>>, copied: boolean, unsaved: string[]): State | null {
    const plan = planHandoff(last.pack, last.prompt, PASTE_LIMIT_CHARS);
    if (plan.kind === "none") return null;
    return {
      mode: plan.kind === "paste-pack" ? "waiting" : "big",
      chars: last.pack.length,
      packPath: join(this.root, last.packName),
      copied,
      unsaved,
    };
  }

  private signature(): string {
    const { shown } = this;
    const manifest = shown.mode === "applied" ? stampOf(join(historyRoot(this.root), shown.change.id, "manifest.json")) : null;
    return [packTimeOf(this.root), stampOf(historyRoot(this.root)), manifest].join("|");
  }

  /** 1 つの操作を、ほかの操作と重ねずに行う */
  private async run(what: "pack" | "apply" | "undo" | "setup", body: () => Promise<void>): Promise<void> {
    if (this.working || this.current === null) return;
    this.working = true;
    try {
      this.show({ mode: "working", what });
      this.deps.bridge.begin();
      // パックは終わるまで止まらないので、先に「作業中」を描かせる
      await new Promise((r) => setTimeout(r, this.deps.paintMs ?? 60));
      await body();
    } catch (e) {
      this.log(`エラー: ${messageOf(e)}`);
      this.show({ mode: "trouble", what, message: messageOf(e), midway: true });
    } finally {
      this.working = false;
      this.seen = this.signature();
      this.deps.onChange();
    }
  }

  /** パックを作り、チャットに貼るものをクリップボードに入れる */
  async pack(): Promise<void> {
    const project = this.current;
    if (project === null || this.working) return;
    if (this.downloads === null) {
      // 設定を読めなかった後の「もう一度試す」
      await this.open(project);
      if (this.downloads === null) return;
    }
    let target = packTargetOf(project);
    if (target.kind === "choose") {
      const chosen = await this.deps.chooseTarget(project, target.candidates);
      if (chosen === undefined || this.current !== project) return;
      project.target = chosen;
      target = packTargetOf(project);
    }
    await this.run("pack", async () => {
      if (target.kind !== "ok") {
        this.show({ mode: "trouble", what: "pack", message: target.kind === "error" ? target.message : "" });
        return;
      }
      const unsaved = this.unsavedInRoot();
      this.log(`\n── パックを作ります: ${this.root}`);
      if (packCommand(target.args) !== 0) {
        this.show({ mode: "trouble", what: "pack", message: this.deps.bridge.output().trim() });
        return;
      }
      const copied = await this.deps.bridge.copied();
      this.deps.remember(project, this.root, packTimeOf(this.root));
      // 返ってくる changes.md は、このパックへの返事。ここで受け取る
      this.takeLock();
      const last = readLastPack(this.root);
      this.show((last === null ? null : this.handedOver(last, copied, unsaved)) ?? { mode: "ready", last: null });
    });
  }

  async saveAndPack(): Promise<void> {
    if (await this.deps.save(this.unsavedInRoot())) await this.pack();
  }

  /** チャットに貼るものを、もう一度クリップボードへ */
  async copyAgain(): Promise<void> {
    if (this.current === null || this.working) return;
    const state = this.shown;
    if (state.mode === "failed") {
      const copied = await this.deps.bridge.copy(state.report);
      this.show({ ...state, copied }, copied ? "レポートをコピーしました" : null);
      return;
    }
    const last = readLastPack(this.root);
    const plan = last === null ? null : planHandoff(last.pack, last.prompt, PASTE_LIMIT_CHARS);
    if (last === null || plan === null || plan.kind === "none") return;
    const copied = await this.deps.bridge.copy(plan.text);
    const unsaved = state.mode === "waiting" || state.mode === "big" ? state.unsaved : [];
    const next = this.handedOver(last, copied, unsaved);
    if (next !== null) this.show(next, copied ? "コピーしました" : null);
  }

  async setup(): Promise<void> {
    await this.run("setup", async () => {
      this.log(`\n── 設定を作ります: ${this.root}`);
      if ((await initCommand(["--root", this.root])) !== 0) {
        this.show({ mode: "trouble", what: "setup", message: this.deps.bridge.output().trim() });
        return;
      }
      if (this.current !== null) this.deps.remember(this.current, this.root, null);
      this.refresh("設定を作りました");
    });
  }

  /** 画面に出している変更を元に戻す */
  async undo(): Promise<void> {
    try {
      await this.undoShown();
    } finally {
      this.deps.bridge.forgetAgreed();
    }
  }

  private async undoShown(): Promise<void> {
    const state = this.shown;
    if (state.mode !== "applied" || this.working) return;
    const { change } = state;
    // 保存していない手直しも、失われるものとして確かめてから (保存しておかないと、戻した後に古い中身で上書きされる)
    const unsaved = this.unsavedAmong(change.files.map((f) => f.path));
    if (unsaved.length > 0) {
      if (!(await this.deps.bridge.confirm("", unsaved.map((p) => relative(this.root, p))))) return;
      if (!(await this.deps.save(unsaved))) return;
    }
    await this.run("undo", async () => {
      this.log(`\n── 元に戻します: ${change.id}`);
      if ((await undoCommand(["--root", this.root, change.id])) !== 0) {
        this.show(
          this.deps.bridge.declined ? state : { mode: "trouble", what: "undo", message: this.deps.bridge.output().trim() },
        );
        return;
      }
      const next = this.derive();
      // 戻した後は、同じチャットで直してもらうか、作り直すかを選ぶところから
      const last = next.mode === "applied" ? null : readLastPack(this.root);
      this.show(
        last === null ? next : { mode: "ready", last: { at: last.packAt, appliedSince: last.appliedSince } },
        "元に戻しました",
      );
    });
  }

  /** 届いているものを当てる (パネルのボタン) */
  async applyArrived(options: { save?: boolean; force?: boolean } = {}): Promise<void> {
    const state = this.shown;
    if (state.mode !== "arrived" && state.mode !== "stopped") return;
    await this.applyFile(state.path, options);
  }

  /** 選んだファイルを当てる */
  async applyFile(path: string, options: { save?: boolean; force?: boolean } = {}): Promise<void> {
    if (this.current === null || this.working) return;
    const unsaved = this.unsavedAmong(this.targetsOf(path));
    if (unsaved.length > 0 && !(options.save === true && (await this.deps.save(unsaved)))) {
      this.showArrived(path, "unsaved", unsaved);
      return;
    }
    await this.apply(path, options.force === true);
  }

  private async apply(path: string, force: boolean): Promise<void> {
    await this.run("apply", async () => {
      this.tidying = this.tidying.filter((t) => t.path !== path);
      this.yielded = this.yielded.filter((t) => t.path !== path);
      const origin = this.originOf(path);
      const stamp = stampOf(path);
      const args = ["--root", this.root, "--yes", ...(force ? ["--force"] : [])];
      this.log(`\n── changes.md を当てます: ${path}`);
      // ダウンロードとプロジェクト直下のものは、当てたら履歴へ移る。それ以外から選んだものは動かさない
      const result =
        origin === null ? await runApply([path, ...args]) : await runApply(args, { path, origin });
      await this.showResult(path, result);
      if (
        origin === "downloads" &&
        stamp !== null &&
        (result.kind === "failed" || result.kind === "already-applied" || result.kind === "duplicate")
      ) {
        this.tidying.push({ path, stamp, due: Date.now() + (this.deps.tidyDelayMs ?? TIDY_DELAY_MS) });
      }
    });
  }

  private async showResult(path: string, result: ApplyResult): Promise<void> {
    switch (result.kind) {
      case "applied": {
        const change = result.historyId === undefined ? null : readApplied(this.root, result.historyId);
        if (change === null) this.refresh();
        else this.show({ mode: "applied", change });
        return;
      }
      case "failed":
        this.show({
          mode: "failed",
          files: result.failedFiles ?? [],
          report: result.report ?? "",
          copied: await this.deps.bridge.copied(),
        });
        return;
      case "already-applied":
      case "duplicate":
      case "other-repo":
        this.show({ mode: "stopped", why: result.kind, path });
        return;
      case "aborted":
      case "dry-run":
      case "unreadable":
        this.show({ mode: "trouble", what: "apply", message: this.deps.bridge.output().trim() });
        return;
    }
  }

  // ---- 待ち受け ----

  /** 1 秒ごとに呼ぶ */
  async tick(): Promise<void> {
    if (this.current === null || this.working || this.downloads === null) return;
    this.settleLock();
    this.tidy();
    if (this.signature() !== this.seen) this.refresh(); // ターミナルの tazuna でパックを作った・当てた・戻した
    for (const file of observeWatch(this.watch, this.list())) {
      if (!existsSync(file.path) || !this.looksLikeChanges(file.path)) continue;
      this.tidying = this.tidying.filter((t) => t.path !== file.path);
      if (this.lock === null) {
        // ほかの窓かターミナルの tazuna watch が当てるもの。残っていたら、後でここで聞く
        this.yielded.push({
          path: file.path,
          stamp: `${file.mtimeMs}:${file.size}`,
          due: Date.now() + (this.deps.yieldMs ?? YIELD_MS) + (this.holderRoot === null ? 0 : this.deps.tidyDelayMs ?? TIDY_DELAY_MS),
        });
        continue;
      }
      await this.receive(file.path);
    }
    this.checkYielded();
  }

  private showArrived(path: string, reason: ArrivedReason, unsaved: string[] = []): void {
    this.show({ mode: "arrived", path, title: this.titleOf(path), targets: this.targetsOf(path), reason, unsaved });
  }

  /** この窓に届いた changes.md */
  private async receive(path: string): Promise<void> {
    if (!this.deps.autoApply()) {
      this.showArrived(path, "manual");
      return;
    }
    await this.applyFile(path);
  }

  private checkYielded(): void {
    const now = Date.now();
    const due = this.yielded.filter((y) => y.due <= now);
    if (due.length === 0) return;
    this.yielded = this.yielded.filter((y) => y.due > now);
    const left = due.filter((y) => stampOf(y.path) === y.stamp).at(-1);
    if (left === undefined || this.working) return;
    this.showArrived(left.path, "elsewhere");
  }

  /** VS Code を閉じている間に届いたもの (直近 30 分で、パックより後のもの) は、当てるか聞く */
  private offerEarlier(): void {
    if (this.lock === null || this.downloads === null) return;
    const packAt = packTimeOf(this.root);
    if (packAt === null || this.shown.mode === "applied") return;
    const found = findRecentChangesFiles(this.downloads, this.now()).find(
      (f) => f.mtime.getTime() > packAt && this.looksLikeChanges(f.path),
    );
    if (found === undefined) return;
    this.showArrived(found.path, "earlier");
  }

  /** 印を持つのは、いちばん後にパックを作ったプロジェクトの窓だけ。ほかで動いているものからは奪わない */
  private settleLock(): void {
    if (this.downloads === null) return;
    const mine = isLastPacked(this.root, packTimeOf(this.root), this.deps.knownProjects());
    if (this.lock !== null) {
      const check = checkWatchLock(this.lock, this.me());
      if (check.state === "taken") {
        this.lock = null;
        this.log(`ほかで tazuna の待ち受けが始まりました: ${check.by.root}`);
      } else if (!mine) {
        this.releaseLock();
      }
    }
    if (this.lock !== null) return;
    const holder = peekWatchLock(this.lockPath());
    const before = this.holderRoot;
    this.holderRoot = holder?.alive === true ? holder.root : null;
    if (this.holderRoot === null && mine) this.takeLock();
    if (before !== this.holderRoot) this.deps.onChange();
  }

  private takeLock(): void {
    if (this.lock !== null) return;
    try {
      this.lock = acquireWatchLock(this.lockPath(), this.me()).lock;
      this.holderRoot = null;
    } catch (e) {
      this.log(`待ち受けの印を書けませんでした: ${messageOf(e)}`);
    }
  }

  private releaseLock(): void {
    if (this.lock !== null) releaseWatchLock(this.lock);
    this.lock = null;
  }

  private lockPath(): string {
    return watchLockPath(this.downloads ?? "", this.deps.lockDir);
  }

  private me(): { pid: number; root: string; startedAt: string } {
    return { pid: process.pid, root: this.root, startedAt: this.startedAt };
  }

  private tidy(): void {
    const now = Date.now();
    const due = this.tidying.filter((t) => t.due <= now);
    if (due.length === 0) return;
    this.tidying = this.tidying.filter((t) => t.due > now);
    for (const t of due) {
      if (stampOf(t.path) !== t.stamp) continue;
      try {
        const moved = moveToUnapplied(this.root, t.path, this.now());
        this.log(`changes.md を ${moved} へ移しました`);
        const state = this.shown;
        if (state.mode === "stopped" && state.path === t.path) this.show({ ...state, path: moved }, this.shownNote);
      } catch (e) {
        this.log(`changes.md を移せませんでした: ${messageOf(e)}`);
      }
    }
    this.seen = this.signature();
  }

  dispose(): void {
    this.releaseLock();
    this.current = null;
  }

  // ---- 細かいもの ----

  private list(): Found[] {
    const seen = new Set<string>();
    return [
      ...listChangesFiles(this.downloads ?? "").map((f) => ({ ...f, origin: "downloads" as const })),
      ...listChangesFiles(this.root).map((f) => ({ ...f, origin: "project-root" as const })),
    ].filter((f) => !seen.has(f.path) && (seen.add(f.path), true));
  }

  private originOf(path: string): DetectedChanges["origin"] | null {
    if (this.downloads !== null && samePath(dirname(path), this.downloads)) return "downloads";
    return samePath(dirname(path), this.root) ? "project-root" : null;
  }

  /** `## CHANGES` の見出しがあるか (変更履歴の CHANGES.md などを当てに行かない) */
  private looksLikeChanges(path: string): boolean {
    try {
      return hasChangesHeading(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    } catch {
      return false;
    }
  }

  private titleOf(path: string): string {
    try {
      return summaryOf(readFileSync(path, "utf8")).title || basename(path);
    } catch {
      return basename(path);
    }
  }

  private targetsOf(path: string): string[] {
    try {
      return parseChangesRecovering(readFileSync(path, "utf8").replace(/^\uFEFF/, "")).changeSet.files.map((f) => f.path);
    } catch {
      return [];
    }
  }

  private unsavedInRoot(): string[] {
    return this.deps.unsavedFiles().filter((p) => isInside(this.root, p));
  }

  private unsavedAmong(relativePaths: readonly string[]): string[] {
    const targets = relativePaths.map((p) => join(this.root, p));
    return this.deps.unsavedFiles().filter((p) => targets.some((t) => samePath(t, p)));
  }
}
