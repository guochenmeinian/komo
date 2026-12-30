import { md } from "./render.js";
import { createEditor } from "./editor.js";
// 笔记有两种：跟着资料或对话走、存在本机的，和工作区文件夹（Obsidian 库）里的 .md 原文件。
// 打开笔记本身不会把内容交给模型，主动引用才发送正文。
export function bindNotes({ $, icon, drawer, toast, ask, location, locate, target, cite, folder, opened }) {
  const pane = $("notesPane"), preview = $("notePreview"), status = $("noteState");
  const buttons = [$("tabNotes"), $("chatNotes")];
  const unsaved = new Map(), latest = new Map(), bases = new Map();
  const editor = createEditor($("noteText"), edited);
  let note, timer, writing = Promise.resolve(), opening = 0;

  const bookmark = $("noteGlyph").firstElementChild;
  const fileLink = key => "komo.noteFile.v2." + JSON.stringify([folder.root(), key]);
  const local = ref => ({ origin:folder.root(), id:"note:" + ref.key, key:"komo.notes.v1." + ref.key, title:ref.title, link:fileLink(ref.key) });
  const fileNote = (path, root = folder.root()) => ({ id:"note:file:" + root + "/" + path, path, root, title:path.split("/").at(-1).replace(/\.(md|markdown)$/i, "") });
  /** 上次在这份资料旁打开的是哪篇文件笔记 */
  const linkKey = () => { const t = target(); return t && fileLink(t.key); };

  // 旁注存进笔记库后换了编号，之前 @ 过的引用照样找得到
  const moved = new Map();
  const stamp = () => new Date().toLocaleString("sv-SE").slice(0, 16).replace(":", ".");
  /** 打开了笔记库时，新写的旁注直接成为库里的 .md；本机那份等文件写成了才清掉 */
  async function adopt(current, allowEmpty = false) {
    if (current.path || !current.origin) return;
    const root = current.origin, text = unsaved.get(current.id) ?? localStorage.getItem(current.key) ?? "";
    if (!text.trim() && !allowEmpty) return;
    try {
      const title = !current.title || current.title === "新对话" ? "笔记 " + stamp() : current.title.replace(/\.(pdf|musicxml|mxl|xml|txt|tab)$/i, "");
      const path = await ask("createNote", title, "", root).catch(error => { if (/同名/.test(error.message)) return ask("createNote", title + " " + stamp(), "", root); throw error; });
      await ask("writeNote", root, path, text, "");
      const old = current.id, rest = unsaved.get(old), next = fileNote(path, root);
      moved.set(old, next.id);
      localStorage.setItem(current.link, path);
      localStorage.removeItem(current.key);
      unsaved.delete(old);
      if (rest !== undefined && rest !== text) unsaved.set(next.id, rest);
      latest.set(next.id, rest ?? text);
      bases.set(next.id, text);
      Object.assign(current, next, { base:text, side:true });
      await folder.reload();
      if (note === current) { head(); folder.current(path); say("已存进「" + folder.name() + "」"); if (unsaved.has(next.id)) persist(); }
    } catch (error) { if (note === current) say("已保存在本机"); toast("没能存进笔记库：" + error.message); }
  }
  function head() {
    $("noteSource").textContent = note.title;
    $("noteGlyph").replaceChildren(note.path ? folder.mark(note.path) : bookmark);
    $("noteSource").title = note.path || (folder.root() ? "写下内容后存进「" + folder.name() + "」" : "只保存在这台电脑");
    $("noteExport").hidden = !!note.path;
  }
  /** 资料或对话旁边的笔记：已经有文件就开文件，没有就开一篇新的 */
  async function beside(ref) {
    const linked = localStorage.getItem(fileLink(ref.key)) ?? (!folder.local() && localStorage.getItem("komo.noteFile.v1." + ref.key));
    if (linked && folder.has(linked) && await show({ ...fileNote(linked), side:true })) return true;
    const side = local(ref);
    const shown = await show(side);
    if (shown && note === side && editor.value.trim() && folder.root()) {
      writing = writing.then(() => adopt(side));
      await writing;
    }
    return shown;
  }
  function say(text) { status.textContent = text; }
  function edited() {
    if (!note) return;
    unsaved.set(note.id, editor.value);
    latest.set(note.id, editor.value);
    say("保存中…");
    clearTimeout(timer);
    timer = setTimeout(persist, note.path || folder.root() ? 700 : 320);
  }
  function persist() {
    clearTimeout(timer);
    const current = note, text = current && unsaved.get(current.id);
    if (text === undefined) return writing;
    if (current.path) {
      // 排队写，后一次以前一次写成的内容为准
      writing = writing.then(async () => {
        if (!unsaved.has(current.id)) return;
        const now = unsaved.get(current.id);
        try {
          await ask("writeNote", current.root, current.path, now, current.base);
          current.base = now;
          bases.set(current.id, now);
          if (unsaved.get(current.id) === now) unsaved.delete(current.id);
          if (note === current) say("已保存到文件");
        } catch (error) {
          if (note === current) say("未保存");
          toast(error.message, { label:"存成副本", run:() => copy(current) });
        }
      });
      return writing;
    }
    try {
      if (text) localStorage.setItem(current.key, text);
      else localStorage.removeItem(current.key);
      unsaved.delete(current.id);
      say(text ? "已保存在本机" : "");
      if (text.trim() && folder.root()) writing = writing.then(() => adopt(current));
    } catch {
      say("未保存，请复制备份");
      toast("笔记未保存，本次使用期间暂存于内存");
    }
    return writing;
  }
  async function copy(old) {
    const text = unsaved.get(old.id);
    if (text === undefined) return;
    try {
      const path = await ask("createNote", old.title + " 副本 " + new Date().toLocaleString("sv-SE").replace(/:/g, "."));
      await ask("writeNote", folder.root(), path, text, "");
      unsaved.delete(old.id);
      latest.delete(old.id);
      await folder.reload();
      await openFile(path);
    } catch (error) { toast(error.message); }
  }
  function close() {
    ++opening;
    if (pane.hidden) return;
    persist();
    pane.hidden = true;
    $("app").classList.remove("notes-open");
    for (const button of buttons) button.setAttribute("aria-expanded", "false");
  }
  /** 删除文件前先存完并离开它，免得自动保存又写回去 */
  async function release(path) {
    const id = "note:file:" + folder.root() + "/" + path;
    if (note?.id === id) await persist();
    if (unsaved.has(id)) throw Error("这篇笔记还有没保存的内容，先处理再删除");
    if (note?.id === id) close();
  }
  function read(id) {
    return unsaved.get("note:" + id) ?? localStorage.getItem("komo.notes.v1." + id) ?? "";
  }
  async function show(next) {
    const turn = ++opening;
    persist();
    let text;
    if (next.path) {
      await writing;
      // 还有没存进去的改动时，仍以当时读到的原文为准，不能拿新内容当底稿盖过去
      if (unsaved.has(next.id)) next.base = bases.get(next.id);
      else {
        try { next.base = await ask("readNote", next.root, next.path); }
        catch (error) { toast(error.message); return false; }
        bases.set(next.id, next.base);
      }
      if (turn !== opening) return false;
      text = unsaved.get(next.id) ?? next.base;
    } else text = unsaved.get(next.id) ?? localStorage.getItem(next.key) ?? "";
    note = next;
    latest.set(note.id, text);
    head();
    editor.value = text;
    mode(false);
    $("noteText").scrollTop = 0;
    say(unsaved.has(note.id) ? "未保存，请复制备份" : note.path ? "文件 · " + folder.name() : text ? "已保存在本机" : "");
    if (pane.hidden) {
      pane.hidden = false;
      $("app").classList.add("notes-open");
      for (const button of buttons) button.setAttribute("aria-expanded", "true");
      opened();
    }
    folder.current(note.path);
    return true;
  }
  /** 切换标签时笔记栏不关：文件笔记留着，旁注换成新资料的 */
  async function follow() {
    if (pane.hidden) return;
    const ref = target();
    if ((note?.path && !note.side) || !ref) { $("noteMark").hidden = !preview.hidden || !location(); return; }
    await beside(ref);
  }
  async function openFile(path, write) {
    if (!await show(fileNote(path))) return;
    if (write) editor.focus();
    const link = linkKey();
    if (link) localStorage.setItem(link, path);
  }
  async function toggle() {
    if (!pane.hidden) return close();
    const ref = target();
    if (!ref) return;
    await folder.ready;
    await beside(ref);
    if (!pane.hidden) editor.focus();
  }
  window.addEventListener("pagehide", persist);
  // 从 Obsidian 切回来、或 Komo 改过文件后，没有未保存的改动就换成磁盘上的新内容
  async function sync() {
    const current = note;
    if (pane.hidden || !current?.path || unsaved.has(current.id)) return;
    const text = await ask("readNote", current.root, current.path).catch(() => undefined);
    if (text === undefined || note !== current || unsaved.has(current.id) || text === current.base) return;
    current.base = text;
    bases.set(current.id, text);
    latest.set(current.id, text);
    editor.value = text;
    if (!preview.hidden) mode(true);
    say("已载入文件里的新内容");
  }
  window.addEventListener("focus", sync);
  $("noteText").addEventListener("blur", persist);
  for (const button of buttons) button.onclick = toggle;
  $("noteClose").onclick = close;
  $("noteQuote").onclick = () => {
    const picked = (editor.selected() || (preview.contains(getSelection().anchorNode) ? getSelection().toString() : "")).trim();
    if (!editor.value.trim()) return editor.focus();
    const { id, title } = note;
    if (cite(id, { kind:"note", label:title, range:picked ? "节选" : undefined, path:note.path && note.root + "/" + note.path, get text() { return picked || latest.get(moved.get(id) ?? id); } })) drawer.show(true);
    $("input").focus();
  };

  function mode(show) {
    $("noteText").hidden = show;
    preview.hidden = !show;
    $("noteEdit").setAttribute("aria-pressed", !show);
    $("noteView").setAttribute("aria-pressed", show);
    $("noteMark").hidden = show || !location();
    if (!show) { preview.replaceChildren(); return; }
    preview.innerHTML = md(editor.value.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "")) || "还没有笔记";
    const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest("code,pre,a")) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const box = node.parentElement.tagName === "LI" && node === node.parentElement.firstChild && /^\[([ xX])\]\s/.exec(node.data);
      if (box) { node.parentElement.classList.add("task", box[1] === " " ? "todo" : "done"); node.data = node.data.slice(box[0].length); }
      const parts = node.data.split(/(!?\[\[[^\]\n]+\]\]|\[[^\]\n]+\]\(komo:[0-9.,:]+\)|:Li[A-Z][A-Za-z0-9]*:)/g);
      if (parts.length < 2) continue;
      node.replaceWith(...parts.map((part,i) => {
        if (!(i%2)) return part;
        if (part.startsWith(":Li")) {
          const glyph = document.createElement("span");
          glyph.className = "inline-icon"; glyph.dataset.icon = part.slice(1,-1); glyph.textContent = part;
          return glyph;
        }
        const button = document.createElement("button");
        if (part.includes("](komo:")) {
          const [label, token] = part.slice(1,-1).split("](komo:");
          button.textContent = label;
          button.onclick = () => locate(token);
        } else {
          const [to, label] = part.replace(/^!?\[\[|\]\]$/g, "").split("|");
          button.textContent = label || to;
          button.onclick = () => { const path = folder.find(to); if (path) void openFile(path); else toast("工作区里没有「" + to + "」"); };
        }
        return button;
      }));
    }
    void glyphs();
  }
  /** Obsidian 正文里的 :LiMusic:，认不出的保留原文 */
  async function glyphs() {
    const spans = [...preview.querySelectorAll(".inline-icon")];
    if (!spans.length) return;
    const shapes = await ask("noteIcons", [...new Set(spans.map(s => s.dataset.icon))]).catch(() => ({}));
    for (const span of spans) if (shapes[span.dataset.icon]) {
      const shape = icon("", 16);
      shape.innerHTML = shapes[span.dataset.icon];
      span.replaceChildren(shape);
    }
  }
  $("noteEdit").onclick = () => { mode(false); editor.focus(); };
  $("noteView").onclick = () => { persist(); mode(true); };
  $("noteMark").onclick = () => {
    const token = location();
    if (!token) return;
    const [page,bar,track,x] = token.split(",");
    const label = token.includes(":") ? token : Number(bar) ? "音轨 "+(Number(track)+1)+" · 第 "+bar+" 小节" : "第 "+page+" 页"+(x ? "选区" : "");
    editor.insert("["+label+"](komo:"+token+") ");
  };
  $("noteExport").onclick = async () => {
    try {
      if (await ask("saveNote", $("noteSource").textContent, editor.value)) toast("笔记已导出");
    } catch (error) { toast(error.message); }
  };

  // 标题就是切换入口：搜索工作区里的笔记，或按搜索词新建
  const picker = $("notePicker"), search = $("noteSearch"), results = $("noteResults");
  function item(label, sub, run) {
    const button = document.createElement("button"), name = document.createElement("span"), small = document.createElement("small");
    button.type = "button";
    name.textContent = label; small.textContent = sub;
    button.append(name, small);
    button.onclick = () => { picker.hidePopover(); void run(); };
    return button;
  }
  function list() {
    const q = search.value.trim().toLowerCase(), rows = [], ref = target();
    if (ref && !q) rows.push(item(ref.title, "这份资料的笔记", () => beside(ref)));
    const all = folder.notes().filter(p => p.toLowerCase().includes(q));
    for (const path of all.slice(0, 60)) {
      const cut = path.lastIndexOf("/");
      rows.push(item(path.slice(cut + 1).replace(/\.(md|markdown)$/i, ""), cut < 0 ? "" : path.slice(0, cut), () => openFile(path)));
    }
    if (folder.root() && q) rows.push(item("新建「" + search.value.trim() + "」", "存到 " + folder.name(), async () => {
      try { const path = await ask("createNote", search.value); await folder.reload(); await openFile(path); editor.focus(); }
      catch (error) { toast(error.message); }
    }));
    if (!folder.root()) rows.push(item("打开文件夹或 Obsidian 库…", "", () => folder.menu()));
    results.replaceChildren(...rows);
  }
  search.oninput = list;
  search.onkeydown = e => {
    if (e.isComposing) return;
    if (e.key === "Enter") { e.preventDefault(); results.querySelector("button")?.click(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); results.querySelector("button")?.focus(); }
  };
  picker.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") return;
    const r = $("notePick").getBoundingClientRect();
    picker.style.left = Math.max(8, Math.min(r.left, innerWidth - 328)) + "px";
    picker.style.top = r.bottom + 6 + "px";
    search.value = "";
    list();
  });
  picker.addEventListener("toggle", e => { if (e.newState === "open") search.focus(); });

  /** @ 菜单里选中一篇文件笔记 */
  async function fileContext(path) {
    const next = fileNote(path);
    if (!latest.has(next.id) || note?.id !== next.id) latest.set(next.id, await ask("readNote", next.root, path));
    return { key:next.id, ctx:{ kind:"note", label:next.title, path:next.root + "/" + path, get text() { return latest.get(next.id); } } };
  }
  async function activeFile() {
    if (pane.hidden || !note) return;
    const current = note;
    await persist();
    if (note !== current || pane.hidden) return;
    if (unsaved.has(current.id)) throw Error("笔记尚未保存，请先处理保存冲突");
    if (!current.path && folder.root()) {
      writing = writing.then(() => adopt(current, true));
      await writing;
      if (!current.path) throw Error("笔记文件未能保存");
    }
    if (note === current && current.path && !pane.hidden)
      return { kind:"note", label:current.title, path:current.root + "/" + current.path, active:true };
  }
  return { activeFile, sync: () => { if (folder.root()) folder.reload().catch(() => {}); return sync(); }, close, follow, release, toggle, read, openFile, fileContext, flush: persist };
}
