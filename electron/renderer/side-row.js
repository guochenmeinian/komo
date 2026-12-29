// 侧栏里资料库和笔记库共用的行和折叠，两边的排版、动画、悬停按钮保持一样。
export function sideRows({ el, icon }) {
  /** actions: [图标, 说明, 动作] */
  function tools(actions) {
    const box = el("span", "row-tools");
    for (const [name, label, run] of actions) {
      const button = el("button");
      button.type = "button";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.append(icon(name, 14));
      button.onclick = event => { event.preventDefault(); event.stopPropagation(); run(); };
      box.append(button);
    }
    return box;
  }
  function row({ mark, name, title = name, drag, current, end, run, actions = [] }) {
    const entry = el("div", "side-row"), button = el("button", "row");
    button.type = "button";
    button.title = title;
    if (current) button.setAttribute("aria-current", "true");
    button.append(mark, el("span", "row-name", name));
    if (end) button.append(end);
    button.onclick = run;
    entry.style.setProperty("--tools", actions.length);
    if (drag) { entry.draggable = true; entry.dataset.key = drag; }
    entry.append(button, tools(actions.map(([name, label, act]) => [name, label + " " + title, act])));
    return entry;
  }
  /** 拖动或 Alt+↑↓ 调整顺序，松手后把新顺序交给 moved；中途取消就用 redraw 还原 */
  function sortable(box, moved, redraw) {
    const keys = () => [...box.querySelectorAll(":scope > [data-key]")].map(entry => entry.dataset.key);
    let from, dropped;
    box.addEventListener("dragstart", event => {
      from = event.target.closest?.("[data-key]");
      if (!from) return;
      dropped = false;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/x-komo-row", from.dataset.key);
      from.classList.add("dragging");
    });
    box.addEventListener("dragover", event => {
      if (!from) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const over = event.target.closest("[data-key]");
      if (!over || over === from || over.parentElement !== box) return;
      const r = over.getBoundingClientRect();
      over[event.clientY > r.top + r.height / 2 ? "after" : "before"](from);
    });
    box.addEventListener("drop", event => { if (!from) return; event.preventDefault(); event.stopPropagation(); dropped = true; });
    box.addEventListener("dragend", () => {
      if (!from) return;
      from.classList.remove("dragging");
      from = undefined;
      if (dropped) moved(keys()); else redraw();
    });
    box.addEventListener("keydown", event => {
      const entry = event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key) && event.target.closest("[data-key]");
      if (!entry) return;
      event.preventDefault();
      const next = event.key === "ArrowUp" ? entry.previousElementSibling : entry.nextElementSibling;
      if (!next?.dataset.key) return;
      const { key } = entry.dataset;
      next[event.key === "ArrowUp" ? "before" : "after"](entry);
      moved(keys());
      [...box.children].find(node => node.dataset.key === key)?.querySelector(".row")?.focus();
    });
  }
  /** 收起时内容仍在页面里，用 inert 挡住键盘和读屏 */
  function fold(head, box, key) {
    let open = localStorage.getItem(key) === "1", forced = false;
    const apply = () => {
      const on = open || forced;
      head.setAttribute("aria-expanded", on);
      box.classList.toggle("open", on);
      box.inert = !on;
    };
    apply();
    return {
      get open() { return open || forced; },
      set(next) { open = next; localStorage.setItem(key, next ? "1" : "0"); apply(); },
      /** 搜索时临时展开，不改记住的状态 */
      force(next) { forced = next; apply(); },
    };
  }
  return { row, tools, fold, sortable };
}
