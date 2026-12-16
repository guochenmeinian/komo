// 桌面和网页共用。展开、滚动和焦点都留在当前会话内。
export function renderSessionTools({ box, state, el, save, mark }) {
  const { catalog, follow, locked, listed } = state.sessionTools;
  const id = state.session.id;
  const same = box.dataset.session === id;
  const top = same ? box.scrollTop : 0;
  const focus = same && box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const expanded = new Set(same ? [...box.querySelectorAll("details[open]")].map((d) => d.dataset.source) : []);
  box.dataset.session = id;
  const content = document.createDocumentFragment();
  const groups = new Map();
  for (const tool of catalog) {
    if (!groups.has(tool.source)) groups.set(tool.source, []);
    groups.get(tool.source).push(tool);
  }
  const apply = (change) => save(change, id).catch(() => {
    if (box.dataset.session === id) renderSessionTools({ box, state, el, save, mark });
  });
  const checkbox = (label, key, checked, change) => {
    const input = el("input");
    input.type = "checkbox";
    input.dataset.key = key;
    input.setAttribute("aria-label", label);
    input.checked = checked;
    input.disabled = locked;
    input.onchange = () => apply({ ...change, enabled: input.checked });
    return input;
  };
  const header = el("div", "scope-head");
  header.append(el("strong", null, "这段对话的应用"));
  for (const [key, label] of [["follow", "跟随全局"], ["none", "全部关闭"]]) {
    const btn = el("button", "chip", label);
    btn.type = "button";
    btn.dataset.key = key;
    btn.disabled = locked || (key === "follow" && follow);
    btn.onclick = () => apply(key);
    header.append(btn);
  }
  content.append(header, el("p", "scope-note", locked ? "等这段对话回复完，就能调整工具。" :
    follow ? "已连接的应用都会在这里可用。展开应用，可以单独选工具。" : "只用勾选的工具。其他对话的设置不受影响。"));
  for (const [source, tools] of groups) {
    const app = source.slice(4);
    const title = app === "github" ? "GitHub" : app === "notion" ? "Notion" : app;
    const n = tools.filter((t) => t.enabled).length;
    const d = el("details", "scope-group");
    d.dataset.source = source;
    d.open = expanded.has(source);
    const summary = el("summary");
    const all = checkbox(title, source, n === tools.length, { source });
    all.indeterminate = n > 0 && n < tools.length;
    const logo = mark?.(app, 16);
    if (logo) summary.append(logo);
    summary.append(el("span", "scope-title", title), el("small", null, n + " / " + tools.length), all);
    d.append(summary);
    for (const { name, enabled, description } of tools) {
      const row = el("label");
      const text = el("span", "scope-title", name.startsWith(app + "__") ? name.slice(app.length + 2) : name);
      if (description) text.append(el("small", null, description.split("\n")[0]));
      row.title = description || name;
      row.append(text, checkbox(name, source + "/" + name, enabled, { source, name }));
      d.append(row);
    }
    content.append(d);
  }
  if (!groups.size) content.append(el("p", "scope-note", "当前没有已连接的应用工具。"));
  else if (listed.includes("find_tool")) content.append(el("p", "scope-note", "工具较多，模型会先用 find_tool 查找，再用 use_tool 调用。"));
  const base = state.tools.filter((t) => !t.source.startsWith("mcp:"));
  content.append(el("div", "scope-head", "内置工具 · " + base.length));
  for (const t of base) {
    const row = el("div", "item");
    const g = el("div", "grow");
    g.append(el("div", "name", t.name), el("div", "sub", (t.description || "").split("\n")[0].slice(0, 140)));
    row.append(el("span", "tag", t.source), g);
    content.append(row);
  }
  box.replaceChildren(content);
  box.scrollTop = top;
  if (focus) [...box.querySelectorAll("[data-key]")].find((e) => e.dataset.key === focus)?.focus({ preventScroll: true });
}
