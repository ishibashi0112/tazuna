// 拡張から届いた画面の中身 (src/view.ts の View) を並べるだけ。文字は textContent で入れる
// (changes.md やファイル名の中の < > が HTML として働かないように)
(() => {
  const vscode = acquireVsCodeApi();
  const $ = (id) => document.getElementById(id);
  const send = (action, path) => vscode.postMessage(path === undefined ? { action } : { action, path });

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className, action, path) => {
    const node = el("button", className);
    node.type = "button";
    node.addEventListener("click", () => send(action, path));
    return node;
  };

  const HAND_X = [50, 150, 250];
  const HANDS = ["あなた", "AI チャット", "tazuna"];

  function showTurn(view) {
    const x = HAND_X[view.turn];
    $("turn").dataset.turn = String(view.turn);
    $("cord").setAttribute("d", `M -6 46 C ${x - 46} 58 ${x - 26} 11 ${x} 11 C ${x + 26} 11 ${x + 46} 58 306 46`);
    $("cord").style.setProperty("d", `path("M -6 46 C ${x - 46} 58 ${x - 26} 11 ${x} 11 C ${x + 26} 11 ${x + 46} 58 306 46")`);
    $("grip").style.setProperty("cx", `${x}px`);
    $("reins").setAttribute("aria-label", `手綱を持っているのは${HANDS[view.turn]}`);
    [...$("hands").children].forEach((hand, i) => hand.classList.toggle("now", i === view.turn));
    if ($("headline").textContent !== view.headline) $("headline").textContent = view.headline;
    $("sub").textContent = view.sub ?? "";
    $("sub").hidden = view.sub === undefined;
    const primary = $("primary");
    primary.hidden = view.primary === undefined;
    if (view.primary !== undefined) {
      primary.firstElementChild.textContent = view.primary.label;
      primary.lastElementChild.textContent = view.primary.keys ?? "";
      primary.dataset.action = view.primary.action;
    }
  }

  const BLOCKS = {
    text: (b) => el("p", "", b.text),
    fact: (b) => {
      const node = el("div", "fact");
      node.append(el("b", "", b.title));
      if (b.note !== undefined) node.append(el("span", "muted", b.note));
      return node;
    },
    steps: (b) => {
      const list = el("ol", "steps");
      for (const step of b.steps) {
        const item = el("li");
        item.append(el("b", "", step.title));
        if (step.note !== undefined) item.append(el("span", "muted", step.note));
        list.append(item);
      }
      return list;
    },
    files: (b) => {
      const list = el("div", "files");
      for (const file of b.files) {
        const row = button("file", "diffFile", file.path);
        row.title = file.path;
        row.append(el("span", "name", file.name), el("span", "muted", file.label), el("span", "count", file.count));
        list.append(row);
      }
      return list;
    },
    list: (b) => {
      const node = el("div");
      const items = el("ul", "items");
      for (const item of b.items) items.append(el("li", "", item));
      node.append(el("b", "", b.title), items);
      return node;
    },
    output: (b) => el("pre", "output", b.text),
    buttons: (b) => {
      const row = el("div", "buttons");
      for (const item of b.buttons) {
        const node = button("quiet", item.action);
        node.textContent = item.label;
        row.append(node);
      }
      return row;
    },
  };

  function render(view) {
    showTurn(view);
    $("body").replaceChildren(...view.blocks.map((b) => BLOCKS[b.type](b)));
    $("where").hidden = view.project === undefined;
    if (view.project !== undefined) {
      $("project").textContent = view.project.name;
      $("place").textContent = view.project.note;
      $("place").title = view.project.note;
    }
    $("auto").setAttribute("aria-checked", String(view.auto));
    document.body.hidden = false;
  }

  $("primary").addEventListener("click", () => send($("primary").dataset.action));
  $("switch").addEventListener("click", () => send("switchProject"));
  $("auto").addEventListener("click", () => send("toggleAuto"));
  window.addEventListener("message", (event) => {
    if (event.data?.type === "view") render(event.data.view);
  });
  vscode.postMessage({ action: "ready" });
})();
