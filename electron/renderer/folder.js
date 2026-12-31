import { sideRows } from "./side-row.js";
// 侧栏「笔记」：Komo 自带的文件夹，或你选的一个文件夹、Obsidian 库。导入的教材一直排在前面。点笔记在右侧打开，点 PDF 和谱子开成标签。
export function createFolder({ $, el, icon, ask, toast, session, openNote, openDoc, freshDoc, changed, release, importBooks, outline }) {
  let view, current, expanded = new Set(), adding, query = "";
  const { row, tools, fold } = sideRows({ el, icon });
  const menu = $("folderMenu"), tree = $("folderTree"), toggle = $("folderToggle");
  const panel = fold(toggle, $("folderFold"), "komo.side.notes");
  const base = path => path.split("/").at(-1).replace(/\.(md|markdown)$/i, "");
  const parent = path => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const order = (a, b) => a.localeCompare(b, "zh-CN", { numeric:true });

  /** Obsidian 里设过的图标。形状来自随附的图标集，不是库里的文件 */
  function custom(path) {
    const found = view?.icons[path.normalize("NFC")];
    if (!found) return;
    const box = el("span", "note-icon", found.text);
    if (found.svg) { const shape = icon("", 14); shape.innerHTML = found.svg; box.append(shape); }
    if (found.color) box.style.color = found.color;
    return box;
  }
  function mark(path) {
    const own = custom(path);
    if (own) return own;
    const note = /\.(md|markdown)$/i.test(path), text = /\.(txt|tab)$/i.test(path), pdf = /\.pdf$/i.test(path);
    const box = el("span", note ? "note-icon" : "doc-mark " + (pdf ? "pdf" : text ? "text" : "score"));
    box.append(icon(note ? "pen" : pdf ? "book" : text ? "file" : "music", note ? 13 : 11));
    return box;
  }
  async function discard(path) {
    const root = view.root;
    try {
      await release(path, root + "/" + path);
      const id = await ask("trashFile", root, path);
      await reload();
      toast("已删除「" + base(path) + "」", { label:"撤销", run:() => ask("restoreFile", id).then(reload).catch(error => toast(error.message)) });
    } catch (error) { toast(error.message); }
  }
  function file(path) {
    const note = view.notes.includes(path), doc = { path:view.root + "/" + path, name:path.split("/").at(-1) };
    // 教材可以在原地展开章节，点一条跳到那一页
    const topics = /\.pdf$/i.test(path) && el("div", "book-topics");
    if (topics) topics.hidden = true;
    const entry = row({ mark:mark(path), name:base(path).replace(/\.pdf$/i, ""), title:path, drag:path, current:path === current,
      run:() => note ? openNote(path) : openDoc(doc),
      actions:[...(topics ? [["chevron-right", "查看章节：", () => {
        topics.hidden = !topics.hidden;
        if (!topics.hidden && !topics.childElementCount) outline(path, topics);
      }]] : []), ...(note ? [] : [["square-pen", "用它开新对话：", () => freshDoc(doc)]]), ["trash", "删除", () => discard(path)]] });
    return topics ? [entry, topics] : [entry];
  }
  async function move(path, dir) {
    const root = view.root, was = parent(path), open = path === current;
    try {
      await release(path, root + "/" + path);
      const next = await ask("moveFile", root, path, dir);
      if (dir) expanded.add(dir + "/");
      await reload();
      if (open) openNote(next);
      toast("已移到「" + (dir || view.name) + "」", { label:"撤销", run:() => ask("moveFile", root, next, was).then(reload).catch(error => toast(error.message)) });
    } catch (error) { toast(error.message); }
  }
  // 拖到文件夹上（或它展开的内容里）就移进去，拖到空白处移到最外层
  let dragged, into, hover;
  const target = node => node.closest("details") ?? tree;
  function aim(next) {
    if (into === next) return;
    into?.classList.remove("drop-into");
    clearTimeout(hover);
    into = next;
    next?.classList.add("drop-into");
    if (next && next !== tree && !next.open) hover = setTimeout(() => { next.open = true; }, 600);
  }
  tree.addEventListener("dragstart", event => {
    dragged = event.target.closest?.("[data-key]");
    if (!dragged) return;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/x-komo-row", dragged.dataset.key);
    dragged.classList.add("dragging");
  });
  tree.addEventListener("dragover", event => {
    if (!dragged) return;
    const next = target(event.target);
    if ((next.dataset.dir ?? "") === parent(dragged.dataset.key)) return aim();
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    aim(next);
  });
  tree.addEventListener("drop", event => {
    if (!dragged || !into) return;
    event.preventDefault();
    event.stopPropagation();
    void move(dragged.dataset.key, into.dataset.dir ?? "");
  });
  tree.addEventListener("dragend", () => { dragged?.classList.remove("dragging"); dragged = undefined; aim(); });
  /** 新笔记直接在要放的位置输入名字 */
  function naming(dir) {
    const line = el("div", "row naming"), input = el("input");
    input.placeholder = "笔记名，回车新建";
    input.setAttribute("aria-label", "新笔记的名字");
    input.spellcheck = false;
    const stop = () => { if (adding === undefined) return; adding = undefined; draw(); };
    input.onkeydown = async event => {
      if (event.isComposing) return;
      if (event.key === "Escape") { event.stopPropagation(); return stop(); }
      if (event.key !== "Enter" || !input.value.trim()) return;
      event.preventDefault();
      try {
        const path = await ask("createNote", input.value, dir);
        adding = undefined;
        await reload();
        openNote(path, true);
      } catch (error) { toast(error.message); input.focus(); }
    };
    input.onblur = () => { if (!input.value.trim()) stop(); };
    line.append(el("span", "note-icon"), input);
    line.firstChild.append(icon("pen", 13));
    return line;
  }
  function add(dir = "") {
    if (!view) { panel.set(true); return void draw(); }
    adding = dir;
    if (dir) { const parts = dir.split("/"); parts.forEach((_, i) => expanded.add(parts.slice(0, i + 1).join("/") + "/")); }
    panel.set(true);
    draw(true);
    tree.querySelector(".naming input")?.focus();
  }
  /** 子文件夹展开时才画里面的内容，库再大也不卡 */
  function level(prefix, files) {
    const dirs = new Map(), here = [];
    for (const path of files) {
      const rest = path.slice(prefix.length), cut = rest.indexOf("/");
      if (cut < 0) here.push(path);
      else { const name = rest.slice(0, cut); if (!dirs.has(name)) dirs.set(name, []); dirs.get(name).push(path); }
    }
    return [...(adding !== undefined && (adding ? adding + "/" : "") === prefix ? [naming(adding)] : []),
      ...[...dirs.keys()].sort(order).map(name => {
        const path = prefix + name + "/", dir = path.slice(0, -1);
        const box = el("details"), head = el("summary", "side-row"), line = el("span", "row"), body = el("div", "branch");
        const fill = () => { if (!body.childElementCount) body.append(...level(path, dirs.get(name))); };
        line.append(icon("chevron-right", 12, "twist"), custom(dir) ?? "", el("span", "row-name", name));
        head.style.setProperty("--tools", 1);
        head.append(line, tools([["plus", "在「" + name + "」里新建笔记", () => add(dir)]]));
        box.dataset.dir = dir;
        box.append(head, body);
        box.open = expanded.has(path);
        if (box.open) fill();
        box.ontoggle = () => { if (box.open) { expanded.add(path); fill(); } else expanded.delete(path); };
        return box;
      }), ...here.sort(order).flatMap(file)];
  }
  async function empty() {
    const vaults = await ask("vaults").catch(() => []);
    if (view) return;
    const start = (name, label, run) => { const b = el("button", "row start"); b.type = "button"; b.append(icon(name, 15), el("span", "row-name", label)); b.onclick = run; return b; };
    tree.replaceChildren(...vaults.map(v => start("gem", "打开 Obsidian 库「" + v.name + "」", () => pick("openVault", v.path))),
      start("folder", "选择文件夹…", () => pick("chooseFolder")));
  }
  function draw(force) {
    toggle.title = view ? view.root : "打开文件夹或 Obsidian 库";
    $("folderMore").hidden = !view;
    if (!panel.open) return;
    if (!view) return void empty();
    // 正在起名时，后台刷新不能把输入框换掉
    if (!force && adding !== undefined && tree.querySelector(".naming input")) return;
    const files = [...view.notes, ...view.docs];
    if (query) {
      const found = files.filter(path => path.toLowerCase().includes(query)).slice(0, 40);
      return tree.replaceChildren(...found.length ? found.flatMap(file) : [el("p", "side-empty", "没有找到")]);
    }
    const rows = level("", files);
    tree.replaceChildren(...rows.length ? rows : [el("p", "side-empty", "还没有内容，点 + 写笔记，或在 ⋯ 里导入 PDF")]);
    if (view.more) tree.append(el("p", "side-empty", "文件较多，只列出前 3000 个"));
  }
  function use(next) {
    const moved = next?.root !== view?.root;
    view = next || undefined;
    changed(view,moved);
    if (moved) { expanded = new Set(); current = adding = undefined; }
    draw();
  }
  // 选择框一关窗口就重新获得焦点，会触发刷新；换文件夹期间开始或结束的刷新都是旧的，不用
  let picks = 0;
  async function reload() {
    const at = picks, next = await ask("folder");
    if (at === picks) use(next);
  }
  async function pick(action, ...args) {
    menu.hidePopover();
    picks++;
    try {
      const next = await ask(action, ...args);
      if (next === false) return;
      if (next) { panel.set(true); toast(next.notes.length + next.docs.length ? "已打开「" + next.name + "」" : "已打开「" + next.name + "」，里面还没有笔记或谱子"); }
      use(next);
    } catch (error) { toast(error.message); }
    finally { picks++; }
  }
  async function show(anchor) {
    const vaults = await ask("vaults").catch(() => []);
    const button = (name, label, sub, run) => {
      const b = el("button");
      b.type = "button";
      const text = el("span", null, label);
      if (sub) text.append(el("small", null, sub));
      b.append(icon(name, 16), text);
      b.onclick = run;
      return b;
    };
    const rows = vaults.filter(v => v.path !== view?.root).map(v => button("gem", v.name, "Obsidian 库", () => pick("openVault", v.path)));
    rows.unshift(button("book", "导入 PDF 教材…", "复制一份到「笔记」", () => { menu.hidePopover(); void importBooks(); }));
    rows.push(button("folder", view && !view.local ? "换一个笔记文件夹…" : "把笔记放在别的文件夹…", "", () => pick("chooseFolder")));
    if (view) rows.push(
      button("zap", "让 Komo 在这里工作", "读写文件、运行命令从这里开始", async () => {
        menu.hidePopover();
        try { await ask("workInFolder", session()); toast("Komo 的工作目录已设为「" + view.name + "」"); } catch (error) { toast(error.message); }
      }),
      ...view.local ? [] : [button("x", "断开这个文件夹", "笔记改存在 Komo 里，不会删除文件", () => pick("closeFolder"))]);
    menu.replaceChildren(...rows);
    const r = anchor.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(r.left, innerWidth - 268)) + "px";
    menu.style.top = Math.min(r.bottom + 4, innerHeight - 60 - rows.length * 46) + "px";
    menu.showPopover();
  }
  toggle.onclick = () => { panel.set(!panel.open); draw(); };
  $("folderAdd").onclick = () => { $("folderTree").hidden=false; add(); };
  $("folderMore").onclick = () => show($("folderMore"));
  window.addEventListener("focus", () => { if (view) reload().catch(() => {}); });
  const ready = reload().catch(error => { draw(); toast(error.message); });
  return {
    ready, reload, choose: () => pick("chooseFolder"), menu: () => show(toggle), mark, base, parent,
    search(next) { if (next === query) return; query = next; panel.force(!!next && !!view); draw(true); },
    local: () => !!view?.local, root: () => view?.root, name: () => view?.name, notes: () => view?.notes ?? [], has: path => !!view?.notes.includes(path),
    /** [[双链]]：先按路径，再按文件名找 */
    find(link) {
      const want = link.split("#")[0].trim().replace(/\.md$/i, "").toLowerCase(), bare = p => p.replace(/\.(md|markdown)$/i, "").toLowerCase();
      return view?.notes.find(p => bare(p) === want) ?? view?.notes.find(p => base(p).toLowerCase() === want);
    },
    current(path) { if (current !== path) { current = path; draw(); } },
  };
}
