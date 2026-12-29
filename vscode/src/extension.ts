/**
 * tazuna の VS Code 拡張。画面・通知・コマンドを VS Code につなぐ。
 * 中身 (パックを作る・当てる・戻す) は session.ts から tazuna のコードをそのまま呼ぶ
 */
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import * as vscode from "vscode";
import { setHost } from "../../src/infra/host.ts";
import { Bridge } from "./bridge.ts";
import { BeforeContent, openAllDiffs, openFileDiff } from "./diff.ts";
import { Panels, VIEW_ID, WINDOW_TYPE } from "./panel.ts";
import { isFolder, nameOf, samePath, type Project } from "./project.ts";
import { Session, type State } from "./session.ts";
import { ProjectStore } from "./store.ts";
import { describe, timeLabel, type Action } from "./view.ts";

const AUTO_SETTING = "applyAutomatically";
const TICK_MS = 1000;
/** この窓で選んだプロジェクト */
const CHOSEN_KEY = "tazuna.chosen";

const settings = (): vscode.WorkspaceConfiguration => vscode.workspace.getConfiguration("tazuna");
const autoApply = (): boolean => settings().get<boolean>(AUTO_SETTING, true);

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel("tazuna");
  const store = new ProjectStore(vscode.Uri.joinPath(context.globalStorageUri, "projects.json").fsPath);
  const status = vscode.window.createStatusBarItem("tazuna.status", vscode.StatusBarAlignment.Left, 0);
  status.name = "tazuna";
  status.command = "tazuna.show";
  status.show();

  const bridge = new Bridge({
    log: (text) => log.append(text),
    copy: async (text) => vscode.env.clipboard.writeText(text),
    confirmLoss: async (files) => {
      const yes = "手直しを消して戻す";
      const picked = await vscode.window.showWarningMessage(
        "当てた後に手で直したファイルがあります。元に戻すと、その手直しは消えます。",
        { modal: true, detail: files.join("\n") },
        yes,
      );
      return picked === yes;
    },
  });
  setHost(bridge);

  const session: Session = new Session({
    bridge,
    unsavedFiles: () =>
      vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === "file").map((d) => d.uri.fsPath),
    save: async (paths) => {
      const targets = vscode.workspace.textDocuments.filter(
        (d) => d.isDirty && d.uri.scheme === "file" && paths.some((p) => samePath(p, d.uri.fsPath)),
      );
      // 違う文字コードで開いたまま保存すると、読めなかった文字が元に戻らなくなる
      const garbled = targets.find((d) => d.getText().includes("\uFFFD"));
      if (garbled !== undefined) {
        void vscode.window.showErrorMessage(
          `${basename(garbled.uri.fsPath)} は文字化けしているため、保存していません。画面右下の文字コード (UTF-8 など) を押し、「エンコード付きで再度開く」から Shift JIS で開き直してください。`,
        );
        return false;
      }
      const saved = await Promise.all(targets.map((d) => d.save()));
      return saved.every(Boolean);
    },
    chooseTarget: async (project, candidates) => {
      const picked = await vscode.window.showQuickPick(
        candidates.map((path) => ({ label: relative(project.folder, path) || path, path })),
        { title: "どのソリューションのパックを作りますか", placeHolder: "次からは同じものを使います" },
      );
      return picked?.path;
    },
    knownProjects: () => store.list(),
    remember: (project, root, packedAt) => store.remember(project, root, packedAt),
    autoApply,
    onChange: () => refresh(),
  });

  const panels = new Panels(context.extensionUri, (action, path) => void act(action, path));

  /** 対象の場所の説明 (フォルダーを開いているか、前に使ったものか) */
  const placeOf = (project: Project): string => {
    const home = homedir();
    const inHome = relative(home, project.folder);
    return inHome !== "" && !inHome.startsWith("..") && !/^[A-Za-z]:/.test(inHome) ? join("~", inHome) : project.folder;
  };

  let announced: State | null = null;
  let opening = false;
  /** 対象を開く。前からある状態 (前に当てた変更など) は通知しない。閉じている間に届いたものだけ知らせる */
  async function open(project: Project | null): Promise<void> {
    opening = true;
    try {
      await session.open(project);
    } finally {
      opening = false;
    }
    if (session.state.mode !== "arrived") announced = session.state;
    refresh();
  }

  function refresh(): void {
    const { project, state } = session;
    const view = describe(state, {
      now: new Date(),
      project: project === null ? null : { name: nameOf(project.folder), note: placeOf(project) },
      auto: autoApply(),
      note: session.note,
      waitingElsewhere: session.waitingElsewhere,
      packKeys: process.platform === "darwin" ? "⌃⌥P" : "Ctrl+Alt+P",
    });
    panels.update(view);
    status.text = `${state.mode === "working" ? "$(sync~spin) " : ""}tazuna: ${view.status}`;
    status.tooltip = project === null ? "tazuna" : `tazuna: ${nameOf(project.folder)}`;
    status.backgroundColor =
      state.mode === "failed" || state.mode === "trouble" ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    if (state !== announced && !opening) {
      announced = state;
      if (!panels.visible) void announce(state);
    }
  }

  /** パネルが見えていないときだけ、届いた結果を通知で出す */
  async function announce(state: State): Promise<void> {
    if (state.mode === "applied") {
      const diff = "差分を開く";
      const undo = "元に戻す";
      const picked = await vscode.window.showInformationMessage(
        `${state.change.files.length} ファイルに当てました: ${state.change.title}`,
        diff,
        undo,
      );
      if (session.state !== state) return;
      if (picked === diff) await act("diff");
      if (picked === undo) await act("undo");
      return;
    }
    const line: Partial<Record<State["mode"], string>> = {
      failed: "当てられませんでした。コードは変わっていません。レポートをチャットに貼ってください",
      arrived: "changes.md が届いています",
      stopped: "changes.md を当てずに止めました",
      trouble: "tazuna が途中で止まりました",
    };
    const message = line[state.mode];
    if (message === undefined) return;
    const open = "くわしく";
    if ((await vscode.window.showWarningMessage(message, open)) === open) await showPanel();
  }

  const showPanel = async (): Promise<void> => {
    if (panels.openWindow !== null) panels.openWindow.reveal();
    else await vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  };

  async function act(action: Action, path?: string): Promise<void> {
    try {
      switch (action) {
        case "pack":
          return await session.pack();
        case "saveAndPack":
          return await session.saveAndPack();
        case "copy":
          return await session.copyAgain();
        case "reveal": {
          const { state } = session;
          if (state.mode === "big") {
            await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(state.packPath));
          }
          return;
        }
        case "setup":
          return await session.setup();
        case "diff":
        case "diffFile": {
          const { state } = session;
          if (state.mode !== "applied") return;
          const file = state.change.files.find((f) => f.path === path);
          if (action === "diff") return await openAllDiffs(session.projectRoot, state.change);
          if (file !== undefined) await openFileDiff(session.projectRoot, state.change, file);
          return;
        }
        case "undo":
          return await session.undo();
        case "apply":
          return await session.applyArrived();
        case "saveAndApply":
          return await session.applyArrived({ save: true });
        case "applyAgain":
          return await session.applyArrived({ force: true });
        case "switchProject":
          return await switchProject();
        case "toggleAuto":
          return await settings().update(AUTO_SETTING, !autoApply(), vscode.ConfigurationTarget.Global);
        case "log":
          return log.show();
      }
    } catch (e) {
      log.appendLine(e instanceof Error ? (e.stack ?? e.message) : String(e));
      void vscode.window.showErrorMessage(`tazuna: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** この窓で開いているフォルダー */
  const openFolders = (): string[] =>
    (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath);

  /** 覚えているもの (選んだソリューションも) */
  const projectAt = (folder: string): Project => {
    const known = store.list().find((k) => samePath(k.folder, folder));
    return known?.target === undefined ? { folder } : { folder, target: known.target };
  };

  /**
   * 最初の対象: この窓で選んだもの > 開いているフォルダー (複数なら前に使ったもの) > 前回使ったもの。
   * Visual Studio で開発していて VS Code では何も開いていないときも、前回のプロジェクトで始まる
   */
  const initialProject = (): Project | null => {
    const chosen = context.workspaceState.get<string>(CHOSEN_KEY);
    if (chosen !== undefined && isFolder(chosen)) return projectAt(chosen);
    const folders = openFolders();
    const known = store.list();
    const used = folders.length > 1 ? known.find((k) => folders.some((f) => samePath(f, k.folder))) : undefined;
    const first = used?.folder ?? folders[0] ?? known.find((k) => isFolder(k.folder))?.folder;
    return first === undefined ? null : projectAt(first);
  };

  async function switchProject(): Promise<void> {
    interface Item extends vscode.QuickPickItem {
      folder?: string;
    }
    const known = store.list();
    const folders = openFolders();
    const items: Item[] = [
      ...folders.map((folder) => ({ label: nameOf(folder), description: "いま開いているフォルダー", detail: folder, folder })),
      ...known
        .filter((k) => !folders.some((f) => samePath(f, k.folder)))
        .map((k) => ({
          label: nameOf(k.folder),
          description: k.packedAt === null ? "" : `前回のパック ${timeLabel(new Date(k.packedAt), new Date())}`,
          detail: k.folder,
          folder: k.folder,
        })),
      { label: "$(folder-opened) ほかのフォルダーを選ぶ…" },
    ];
    const picked = items.length === 1 ? items[0] : await vscode.window.showQuickPick(items, { title: "tazuna で使うプロジェクト" });
    if (picked === undefined) return;
    let folder = picked.folder;
    if (folder === undefined) {
      const chosen = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        openLabel: "このフォルダーを使う",
      });
      folder = chosen?.[0]?.fsPath;
    }
    if (folder === undefined) return;
    if (!isFolder(folder)) {
      store.forget(folder);
      void vscode.window.showWarningMessage(`フォルダーが見つかりません: ${folder}`);
      return;
    }
    await context.workspaceState.update(CHOSEN_KEY, folder);
    await open(projectAt(folder));
  }

  async function applyChosenFile(): Promise<void> {
    if (session.project === null) return showPanel();
    const chosen = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: "当てる",
      filters: { "changes.md": ["md"] },
      ...(session.downloadsDir === null ? {} : { defaultUri: vscode.Uri.file(session.downloadsDir) }),
    });
    const path = chosen?.[0]?.fsPath;
    if (path !== undefined) await session.applyFile(path);
  }

  /** 小さい窓に出して、ほかの窓より手前に置く (Visual Studio の上でも見えるように) */
  async function openWindow(): Promise<void> {
    if (panels.openWindow !== null) {
      panels.openWindow.reveal();
      return;
    }
    panels.createWindow();
    await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
    await vscode.commands.executeCommand("workbench.action.enableCompactAuxiliaryWindow");
    await vscode.commands.executeCommand("workbench.action.enableWindowAlwaysOnTop");
  }

  const command = (id: string, run: () => unknown): vscode.Disposable => vscode.commands.registerCommand(id, run);
  context.subscriptions.push(
    log,
    status,
    BeforeContent.register(),
    vscode.window.registerWebviewViewProvider(VIEW_ID, panels),
    vscode.window.registerWebviewPanelSerializer(WINDOW_TYPE, panels),
    command("tazuna.show", showPanel),
    command("tazuna.pack", () => act("pack")),
    command("tazuna.copy", () => act("copy")),
    command("tazuna.undo", () => act("undo")),
    command("tazuna.applyFile", applyChosenFile),
    command("tazuna.setup", () => act("setup")),
    command("tazuna.switchProject", switchProject),
    command("tazuna.openWindow", openWindow),
    command("tazuna.showLog", () => act("log")),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("tazuna")) refresh();
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (session.project === null) void open(initialProject());
    }),
  );

  await open(initialProject());

  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const loop = async (): Promise<void> => {
    try {
      await session.tick();
    } catch (e) {
      log.appendLine(e instanceof Error ? (e.stack ?? e.message) : String(e));
    }
    if (!stopped) timer = setTimeout(() => void loop(), TICK_MS);
  };
  timer = setTimeout(() => void loop(), TICK_MS);
  context.subscriptions.push({
    dispose: () => {
      stopped = true;
      clearTimeout(timer);
      session.dispose();
      setHost(null);
    },
  });
}
