import { createReader, readable } from "./reader.js";

export const CONTEXT = "\n\n[komo selection]\n";
const storageKey = id => "komo.tabs.v1." + id;
const documentsKey = "komo.documents.v1";
function stored(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data) ? data.filter(x => x && typeof x.name === "string" && typeof x.key === "string") : [];
  } catch { return []; }
}

// The session owns the open tabs. The library owns reusable file references.
// Switching tabs never creates a new conversation or sends a message.
export function createWorkspace({ $, el, icon, ask, toast, drawer, mount, stash, makeRoom, restoreRoom, contextChanged }) {
  let session, tabs = [], active, docs = stored(documentsKey);
  const pins = new Map();
  const app = $("app");
  const reader = createReader({ $, el, ask, changed: references, focusChat: () => drawer.show(true) });
  const isDoc = () => !!active?.path;
  function save() {
    if (session) localStorage.setItem(storageKey(session), JSON.stringify(tabs));
  }
  function references() {
    const host = $("studyContext");
    host.replaceChildren();
    if (isDoc()) {
      const label = active.bar ? "第 " + active.bar + " 小节" : "第 " + (active.page || 1) + " 页" + (active.rect ? "选区" : "");
      const pin = el("button", "reference", active.name + " · " + label + (pins.has(active.key) ? " ✓" : " ＋"));
      pin.type = "button";
      pin.title = pins.has(active.key) ? "取消跨标签引用" : "保留此处，切换标签后一起提问";
      pin.onclick = () => {
        if (pins.has(active.key)) pins.delete(active.key);
        else {
          const ctx = reader.context();
          if (!ctx) return toast("资料还在读取中");
          if (pins.size >= 3) return toast("一次最多保留三处引用");
          pins.set(active.key, ctx);
        }
        references();
      };
      host.append(pin);
    }
    for (const [key, ctx] of pins) {
      if (key === active?.key) continue;
      const remove = el("button", "reference", ctx.label + " ×");
      remove.type = "button";
      remove.onclick = () => { pins.delete(key); references(); };
      host.append(remove);
    }
    host.hidden = !host.childElementCount;
    save();
  }
  function capture() {
    const values = [...pins.entries()].filter(([key]) => key !== active?.key).map(([, value]) => value);
    if (isDoc()) {
      const here = reader.context();
      if (!here) throw Error("请等当前页加载完成，或切回对话提问");
      values.push(here);
    }
    return values;
  }
  async function prepare(values, id) {
    const files = [], excerpts = [];
    for (const value of values) {
      if (value.image) {
        const blob = await new Promise(resolve => value.image.toBlob(resolve, "image/png"));
        files.push(await ask("studyClip", id, new Uint8Array(await blob.arrayBuffer())));
      }
      excerpts.push({ source: value.label, excerpt: value.text, image: value.image ? files.length : undefined });
    }
    return { files, suffix: excerpts.length ? CONTEXT + JSON.stringify(excerpts) : "" };
  }
  function draw() {
    $("workspaceTabs").hidden = !tabs.length;
    $("homeTab").setAttribute("aria-current", !active);
    $("openTabs").replaceChildren(...tabs.map(tab => {
      const wrap = el("div", "resource-tab");
      const open = el("button", "tab-label"), close = el("button", "tab-x");
      open.title = tab.name;
      open.append(icon(tab.path ? "file" : "music", 14), el("span", null, tab.name));
      open.onclick = () => activate(tab);
      open.setAttribute("aria-current", active === tab);
      close.append(icon("x", 13));
      close.setAttribute("aria-label", "关闭 " + tab.name);
      close.onclick = () => remove(tab);
      wrap.append(open, close);
      return wrap;
    }));
    $("openTabs").querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
    references();
  }
  function leave() {
    if (!active) return;
    if (active.path) {
      reader.open(null);
      $("reader").hidden = true;
      $("welcomeTitle").textContent = "今天想聊点什么？";
      app.classList.remove("has-song", "has-doc", "score-focus");
      restoreRoom();
    } else stash(active);
    save();
  }
  function activate(tab) {
    if (tab === active) { if (tab && innerWidth < 1200) makeRoom(); return; }
    leave();
    active = tab;
    mount(tab?.song || null, tab);
    if (isDoc()) {
      makeRoom();
      app.classList.add("has-song", "has-doc");
      $("reader").hidden = false;
      $("welcomeTitle").textContent = "想问哪一段？";
      drawer.show(true, false);
      reader.open(tab);
    }
    draw();
    contextChanged();
  }
  function remove(tab) {
    if (!tab) return;
    if (tab === active) activate(undefined);
    tabs = tabs.filter(t => t !== tab);
    pins.delete(tab.key);
    draw();
  }
  function add(tab, where = session, focus = true) {
    if (!where) return;
    const list = where === session ? tabs : stored(storageKey(where));
    const old = list.find(t => t.key === tab.key);
    if (old) old.name = tab.name;
    else list.push(tab);
    if (where !== session) return localStorage.setItem(storageKey(where), JSON.stringify(list));
    if (focus && active !== (old || tab)) activate(old || tab);
    else draw();
  }
  function use(id, library) {
    if (session === id) return;
    leave();
    active = undefined;
    pins.clear();
    session = id;
    tabs = stored(storageKey(id)).filter(t => t.path ? readable(t.path) : library.some(s => s.id === t.song));
    if (localStorage.getItem(storageKey(id)) == null) {
      for (const s of library.filter(s => s.sessionId === id && !s.failed).slice(0, 5)) tabs.push({ key:s.id, song:s.id, name:s.title });
    }
    draw();
  }
  function documentTab(file, where = session, focus = true) {
    const tab = { key:file.path, path:file.path, name:file.name || file.path.split(/[\\/]/).at(-1) };
    docs = [tab, ...docs.filter(d => d.key !== tab.key)].slice(0, 100);
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
    add({...tab}, where, focus);
  }
  function library() {
    const q = $("search").value.trim().toLowerCase();
    $("library").hidden = !q && $("toggleLibrary").getAttribute("aria-expanded") !== "true";
    $("documents").replaceChildren(...docs.filter(d => d.name.toLowerCase().includes(q)).map(d => {
      const row = el("button", "row");
      row.append(icon("file", 14), el("span", "row-name", d.name));
      row.title = d.name;
      row.onclick = () => documentTab(d);
      const entry = el("div", "session-entry"), forget = el("button", "session-trash");
      forget.title = "从资料库移除，保留文件和对话";
      forget.setAttribute("aria-label", "移除 " + d.name);
      forget.append(icon("x", 14));
      forget.onclick = () => {
        docs = docs.filter(doc => doc.key !== d.key);
        localStorage.setItem(documentsKey, JSON.stringify(docs));
        library();
      };
      entry.append(row, forget);
      return entry;
    }));
  }
  $("toggleLibrary").onclick = () => {
    $("toggleLibrary").setAttribute("aria-expanded", $("toggleLibrary").getAttribute("aria-expanded") !== "true");
    library();
  };
  $("readerSide").onclick = () => $("sideToggle").click();
  $("homeTab").onclick = () => activate(undefined);
  $("tabAdd").onclick = () => $("openStudy").click();
  window.addEventListener("pagehide", () => { if (active?.song) stash(active); save(); });
  library();
  return { use, add, library, documentTab, capture, prepare, isDoc,
    active: () => active, close: () => remove(active), home: () => activate(undefined),
    rename(id, name) {
      const tab = tabs.find(t => t.song === id);
      if (tab && tab.name !== name) { tab.name = name; draw(); }
    },
    prune(ids) {
      for (const tab of tabs) if (tab.song && !ids.has(tab.song)) remove(tab);
    },
  };
}
