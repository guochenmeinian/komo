import { createPanes, dragTabs } from "./panes.js";
import { mentions } from "./mentions.js";
import { bindNotes } from "./notes.js";
import { createFolder } from "./folder.js";
import { prepareStudy } from "./study-context.js";
import { bindCapture } from "./capture.js";
import { createReader, readable } from "./reader.js";
import { chartSource, chartXml, readBack, revise } from "./chart-make.js";
import { sideRows } from "./side-row.js";


const storageKey = id => "komo.tabs.v1." + id;
/** 这段对话正看着哪份资料；空字符串表示人主动收起了，没有记录就默认打开第一份 */
const viewKey = id => "komo.view.v1." + id;
const documentsKey = "komo.documents.v1";
function stored(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data) ? data.filter(x => x && typeof x.name === "string" && typeof x.key === "string") : [];
  } catch { return []; }
}

// The session owns the open tabs. The library owns reusable file references.
// Switching tabs never creates a new conversation or sends a message.
export function createWorkspace({ $, el, icon, ask, toast, drawer, mount, stash, hush, now, makeRoom, restoreRoom, contextChanged, conversation }) {
  let session, tabs = [], active, latestDoc, docs = stored(documentsKey);
  const folder = createFolder({ $, el, icon, ask, toast, session: () => session,
    openNote: (path, write) => { if (innerWidth < 900) makeRoom(); void notes.openFile(path, write); }, openDoc, freshDoc,
    async release(path, full) {
      reader.hush(full);
      await notes.release(path);
      remove(tabs.find(t => t.key === full));
      forget(full);
    } });
  const notes = bindNotes({ $, icon, drawer, toast, ask, location, locate, cite, folder, opened: () => fit("notes"), target: () => active
    ? { key: "resource." + active.key, title: active.name }
    : session && { key: "chat." + session, title: $("pillThread").textContent || "对话" } });
  const pins = new Map();
  const { row, fold, sortable } = sideRows({ el, icon });
  const shelf = fold($("toggleLibrary"), $("library"), "komo.side.library");
  // 打开新资料 = 新对话；附加到输入框 = 当前对话。切换会话要等主进程推来新状态，到了再继续
  let arrival;
  const arrive = id => session === id ? Promise.resolve() : new Promise(done => { arrival = { id, done }; });
  /** 能放新资料的对话：当前这个还空着就用它，否则新开 */
  async function room(always = false) {
    if (!always && !tabs.length && !conversation.started()) return session;
    const id = await ask("newSession");
    await arrive(id);
    return id;
  }
  async function freshDoc(file) {
    try { await room(true); documentTab(file); } catch (error) { toast(error.message); }
  }
  /** 看过的资料回到原来那段对话，没看过的开新对话 */
  async function openDoc(file) {
    const open = tabs.find(t => t.key === file.path), home = docs.find(d => d.key === file.path)?.session ?? /[\\/]attachments[\\/]([a-f0-9]{8})[\\/]/.exec(file.path)?.[1];
    if (open) return activate(open);
    try {
      if (home && home !== session && conversation.exists(home)) { await ask("openSession", home); await arrive(home); }
      else if (home !== session) await room();
      documentTab(file);
    } catch (error) { toast(error.message); }
  }
  /** 换一段对话（不给编号就新开），正在看的资料、位置和笔记栏都留着 */
  async function converse(id) {
    const tab = active, beside = tab && !$("notesPane").hidden;
    if (id) { await ask("openSession", id); await arrive(id); }
    else await room(true);
    if (!tab) return;
    const old = tabs.find(t => t.key === tab.key);
    if (old) Object.assign(old, tab);
    if (tab.path) documentTab(tab);
    else add({...tab});
    if (active?.path && !old) { Object.assign(active, tab); reader.open(active); }
    if (beside && $("notesPane").hidden) await notes.toggle();
  }
  /** 把一处内容作为 @ 引用挂到输入框上，不改草稿 */
  function cite(key, ctx) {
    if (!pins.has(key) && pins.size >= 3) { toast("一次最多保留三处引用"); return false; }
    pins.set(key, ctx);
    references();
    return true;
  }
  let screenshot;
  const cancelCapture = bindCapture({ $, ask, toast, accept(image) {
    screenshot = { label:"窗口截图", image, text:"" };
    references();
    contextChanged();
    drawer.show(true);
    $("input").focus();
  } });
  const app = $("app");
  /** 回到某个标签：先切到它所在的对话 */
  const back = (tab, home = session) => async () => {
    try {
      if (home !== session) {
        // 对话已经删掉时，资料就在当前对话里打开
        const opened = await ask("openSession", home).then(() => true, error => { if (!tab.path) throw error; });
        if (!opened) return documentTab(tab);
        await arrive(home);
      }
      const open = tabs.find(t => t.key === (tab.key ?? tab.path));
      if (open) activate(open);
    } catch (error) { toast(error.message); }
  };
  const reader = createReader({ $, el, ask, now, back, changed: references, focusChat: () => drawer.show(true),
    // 直接发出去，输入框里没写完的话留着
    send: text => {
      const box = $("input"), draft = box.value, fill = value => { box.value = value; box.dispatchEvent(new Event("input")); };
      drawer.show(true);
      fill(text);
      $("composer").requestSubmit();
      if (!box.value || draft) fill(draft);
    } });
  // 资料、对话、笔记可以同时开。放不下时留下刚打开的那个
  let latest = "chat", opening;
  function fit(opened = latest) {
    latest = opened;
    if ($("notesPane").hidden || !app.classList.contains("has-song") || app.classList.contains("score-focus") || $("panes").clientWidth >= 940) return;
    if (opened === "notes") drawer.show(false, false); else notes.close();
  }
  drawer.opened = () => fit("chat");
  new ResizeObserver(() => fit()).observe($("panes"));
  const isDoc = () => !!active?.path;
  /** 按类型上色的小图标：PDF、文本谱、Guitar Pro、视频扒的谱 */
  function mark(t) {
    const kind = t.song ? "song" : /\.pdf$/i.test(t.name) ? "pdf" : /\.(txt|tab)$/i.test(t.name) ? "text" : "score";
    const box = el("span", "doc-mark " + kind);
    box.append(icon(kind === "pdf" || kind === "text" ? "file" : "music", 12));
    return box;
  }
  $("splitChat").onclick = () => {
    $("splitMenu").hidePopover();
    const open = app.classList.contains("score-focus");
    drawer.show(open, open);
  };
  $("tabNotes").addEventListener("click", () => $("splitMenu").hidePopover());
  const panes = createPanes({ $, el, app, close(name) {
    if (name === "doc") activate(undefined);
    else if (name === "chat") drawer.show(false);
    else notes.close();
  } });
  $("readerClose").onclick = () => activate(undefined);
  /** 打开这段对话的资料：刚才看的那份，没有就第一份，再没有就去选文件 */
  function showDoc() {
    const seen = tabs.find(t => t.key === latestDoc) ?? tabs[0];
    if (seen) activate(seen); else $("openStudy").click();
  }
  $("splitDoc").onclick = () => { $("splitMenu").hidePopover(); if (active) activate(undefined); else showDoc(); };
  // 关掉的标签：最近的在最前，⌘⇧T 逐个重开
  let gone = [];
  const remember = item => { gone = [item, ...gone.filter(g => g.key !== item.key)].slice(0, 20); };
  async function reopen(item = gone[0]) {
    if (!item) return toast("没有可以重开的标签");
    gone = gone.filter(g => g !== item);
    try {
      if (item.session !== session && conversation.exists(item.session)) { await ask("openSession", item.session); await arrive(item.session); }
      else if (!item.tab && item.session !== session) throw Error("这段对话已经不在了");
      if (item.tab?.path) { documentTab(item.tab); if (active?.key === item.key) { Object.assign(active, item.tab); reader.open(active); } }
      else if (item.tab) add({...item.tab});
    } catch (error) { toast(error.message); }
  }
  $("splitMenu").addEventListener("beforetoggle", event => {
    if (event.newState !== "open") return;
    const on = panes.open();
    for (const [id, name] of [["splitDoc", "doc"], ["splitChat", "chat"], ["tabNotes", "notes"]]) $(id).classList.toggle("on", on.includes(name));
    $("splitChat").disabled = on.length === 1 && on[0] === "chat";
    const line = (glyph, name, sub, run) => {
      const b = el("button", "recent");
      b.type = "button"; b.title = name;
      b.append(glyph, el("span", null, name), el("small", null, sub));
      b.onclick = () => { $("splitMenu").hidePopover(); run(); };
      return b;
    };
    const lines = gone.slice(0, 5).map(g => line(g.tab ? mark(g.tab) : icon("message", 15), g.name, "刚关掉", () => void reopen(g)));
    const skip = new Set([...tabs, ...gone].map(t => t.key));
    for (const d of docs) if (lines.length < 6 && !skip.has(d.key)) lines.push(line(mark(d), d.name, "资料库", () => documentTab(d)));
    $("recentTabs").replaceChildren(...(lines.length ? [el("h4", null, "最近"), ...lines] : []));
  });
  dragTabs({ $, strip:$("openTabs"), panes:$("panes"),
    sorted(tab, box) {
      if (tab.dataset.key) {
        const keys = [...box.children].map(n => n.dataset.key);
        tabs.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
        save();
      } else conversation.arrange([...box.children].map(n => n.dataset.session));
    },
    async dropped(tab, side) {
      const doc = tabs.find(t => t.key === tab.dataset.key);
      if (doc) { activate(doc); panes.place("doc", side); return; }
      try { if (tab.dataset.session !== session) await converse(tab.dataset.session); } catch (error) { return toast(error.message); }
      drawer.show(true);
      panes.place("chat", side);
    } });
  $("chatClose").onclick = () => drawer.show(false);
  function save() {
    if (session) localStorage.setItem(storageKey(session), JSON.stringify(tabs));
  }
  const place = t => t.bar ? "第 " + t.bar + (t.to ? "–" + t.to : "") + " 小节" : "第 " + (t.page || 1) + " 页" + (t.rect ? "选区" : "");
  function location() {
    if (!active) return;
    if (active.song) {
      const time = Math.floor($("video").currentTime);
      return Math.floor(time/60) + ":" + String(time%60).padStart(2,"0");
    }
    const {page=1, bar, track=0, rect} = active;
    return [page, bar || 0, track, ...(rect || []).map(n => n.toFixed(4))].join(",");
  }
  function locate(token) {
    if (!active) return;
    if (active.song && /^\d+:\d\d$/.test(token)) {
      const [m,s] = token.split(":").map(Number);
      $("video").currentTime = m*60+s;
    } else if (active.path) reader.locate(token);
  }
  const snapshots = new Map();
  function choices() {
    const result = [], seen = new Set();
    for (const t of tabs) {
      if (t === active || pins.has(t.key)) continue;
      const ctx = t.path ? snapshots.get(t.key) : {
        label:t.name + " · 播放位置", text:JSON.stringify({seconds:t.time || 0, speed:t.speed, bars:t.bars})
      };
      if (!ctx) continue;
      seen.add(t.key);
      result.push({ group:"资料", key:t.key, title:t.name, sub:t.path ? place(t) : "播放位置", mark:mark(t), ctx });
    }
    for (const d of docs) if (d.key !== active?.key && !seen.has(d.key)) result.push({ group:"资料", title:d.name, mark:mark(d),
      run:() => documentTab(d), aside:{ label:"用它开新对话", icon:icon("square-pen", 14), run:() => freshDoc(d) } });
    const pen = () => { const box = el("span", "note-icon"); box.append(icon("pen", 13)); return box; };
    const beside = new Map([["chat."+session, "对话笔记"], ...[...tabs,...docs].map(t => ["resource."+t.key, t.name])]);
    for (const [id, name] of beside) {
      const key = "note:"+id, text = !pins.has(key) && notes.read(id);
      if (text) result.push({ group:"笔记", key, title:name, sub:"旁边写的笔记", mark:pen(), ctx:{ label:name, kind:"note", text } });
    }
    for (const path of folder.notes()) result.push({ group:"笔记", title:folder.base(path), sub:folder.parent(path), get mark() { return folder.mark(path); },
      run:() => notes.fileContext(path).then(({ key, ctx }) => cite(key, ctx), error => toast(error.message)) });
    result.push({ group:"添加", title:"附加图片或文件…", always:true, mark:icon("paperclip", 15), run:() => $("attachBtn").click() });
    return result;
  }
  const hideMentions = mentions($("input"), choices, ({key,ctx,run}) => {
    if (run) { queueMicrotask(run); return true; }
    return cite(key, ctx);
  });
  function references() {
    const host = $("studyContext");
    host.replaceChildren();
    if (screenshot) {
      const remove = el("button", "reference shot");
      remove.type = "button";
      remove.title = "移除截图";
      remove.append(screenshot.image, "截图", icon("x", 13));
      remove.onclick = () => { screenshot = undefined; references(); contextChanged(); };
      host.append(remove);
    } else if (isDoc()) {
      const label = active.rect || active.bar ? place(active) : "";
      const pin = el("button", "reference current-source");
      pin.type = "button";
      pin.setAttribute("aria-pressed", pins.has(active.key));
      pin.title = pins.has(active.key) ? "取消固定引用" : "默认引用当前资料。点击固定当前页或选区以便跨标签比较";
      pin.append(mark(active), el("span", "", active.name), label, icon(pins.has(active.key) ? "check" : "pin", 13));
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
      const remove = el("button", "reference");
      remove.append(icon(ctx.kind === "note" ? "pen" : ctx.kind === "chart" ? "music" : "file", 13), el("span", "", ctx.label), ctx.range || "", icon("x", 13));
      remove.type = "button";
      remove.title = ctx.label + " · 点击移除\n" + ctx.text.slice(0,240);
      remove.onclick = () => { pins.delete(key); references(); };
      host.append(remove);
    }
    host.hidden = !host.childElementCount;
    save();
  }
  function capture() {
    const values = [...pins.entries()].filter(([key]) => key !== active?.key).map(([, value]) => value);
    if (screenshot) values.push(screenshot);
    else if (isDoc()) {
      const here = reader.context(true);
      if (!here) throw Error("请等当前页加载完成，或切回对话提问");
      values.push(here);
    }
    return values;
  }
  function sent(values) {
    for (const [key,ctx] of pins) if (key.startsWith("note:") && values.includes(ctx)) pins.delete(key);
    if (screenshot && values.includes(screenshot)) { screenshot = undefined; contextChanged(); }
    references();
  }
  // 整排重建时，只有新来的标签播进场动画
  let drawn = new Set();
  function draw() {
    const before = drawn;
    drawn = new Set(tabs.map(t => t.key));
    $("resourceTabs").replaceChildren(...tabs.map(tab => {
      const wrap = el("div", "resource-tab" + (before.has(tab.key) ? "" : " fresh"));
      wrap.draggable = true;
      wrap.dataset.key = tab.key;
      const open = el("button", "tab-label"), close = el("button", "tab-x");
      open.title = tab.name;
      open.append(mark(tab), el("span", null, tab.name));
      open.onclick = () => activate(tab);
      open.setAttribute("aria-current", active === tab);
      close.append(icon("x", 13));
      close.setAttribute("aria-label", "关闭 " + tab.name);
      close.onclick = () => remove(tab);
      wrap.append(open, close);
      return wrap;
    }));
    conversation.document(!!active);
    $("resourceTabs").querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest",inline:"nearest"});
    references();
  }
  function leave() {
    hideMentions();
    cancelCapture();
    screenshot = undefined;
    if (!active) return;
    if (active.path) {
      const snapshot = reader.context();
      snapshots.delete(active.key);
      if (snapshot) snapshots.set(active.key, snapshot);
      if (snapshots.size > 6) snapshots.delete(snapshots.keys().next().value);
      reader.open(null);
      $("reader").hidden = true;
      $("welcomeTitle").textContent = "今天想练什么？";
      app.classList.remove("has-song", "has-doc", "score-focus");
      restoreRoom();
    } else stash(active);
    save();
  }
  function activate(tab) {
    if (tab === active) { if (tab && innerWidth < 1200) makeRoom(); return; }
    leave();
    active = tab;
    if (tab) latestDoc = tab.key;
    if (session) localStorage.setItem(viewKey(session), tab?.key ?? "");
    mount(tab?.song || null, tab);
    if (isDoc()) {
      makeRoom();
      app.classList.add("has-song", "has-doc");
      $("reader").hidden = false;
      $("welcomeTitle").textContent = "想问哪一段？";
      drawer.show(true, false);
      opening = reader.open(tab);
    }
    draw();
    contextChanged();
    void notes.follow();
  }
  function remove(tab) {
    if (!tab) return;
    remember({ key:tab.key, name:tab.name, session, tab:{...tab} });
    if (tab === active) activate(undefined);
    if (tab.path) reader.hush(tab.path); else hush(tab.song);
    tabs = tabs.filter(t => t !== tab);
    snapshots.delete(tab.key);
    pins.delete("note:resource."+tab.key);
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
    notes.close();
    leave();
    active = undefined;
    snapshots.clear();
    pins.clear();
    session = id;
    if (arrival?.id === id) { queueMicrotask(arrival.done); arrival = undefined; }
    tabs = stored(storageKey(id)).filter(t => t.path ? readable(t.path) : library.some(s => s.id === t.song));
    if (localStorage.getItem(storageKey(id)) == null) {
      for (const s of library.filter(s => s.sessionId === id && !s.failed).slice(0, 5)) tabs.push({ key:s.id, song:s.id, name:s.title });
    }
    draw();
    const seen = tabs.find(t => t.key === (localStorage.getItem(viewKey(id)) ?? t.key));
    if (seen?.path) activate(seen);
  }
  /** 某段对话开着的资料，给对话标签起名用 */
  const peek = id => id === session ? tabs : stored(storageKey(id));
  function documentTab(file, where = session, focus = true) {
    const tab = { key:file.path, path:file.path, name:file.name || file.path.split(/[\\/]/).at(-1) };
    const existing = docs.find(d => d.key === tab.key);
    // 已经在列表里的留在原位，不打乱手动排的顺序
    if (existing) Object.assign(existing, tab, { session:where });
    else docs = [{...tab, session:where}, ...docs].slice(0, 100);
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
    add({...tab}, where, focus);
  }
  /** 对话交来的和弦做成谱：存成文件、放进资料库、在旁边打开。改谱时写回同一份，练习设置和 solo 都留着 */
  async function make({ fix, append, ...args }, where) {
    const editing = !!(append || fix?.length && !args.sections?.length), list = where === session ? tabs : stored(storageKey(where));
    const made = [where === session && active, ...[...list].reverse()].filter(t => t?.path?.endsWith(".musicxml"));
    let source = fix?.length && !editing ? revise(args, { fix }) : args, path;
    if (editing) {
      for (const t of made) {
        const old = chartSource(new Uint8Array(await ask("studyFile", t.path)));
        if (old) { source = revise(old, { ...args, fix, append }); path = t.path; break; }
      }
      if (!path) throw Error("这段对话里没有 Komo 做的和弦谱，先给 title、key 和 sections 新做一份");
    }
    if (!source.title?.trim()) throw Error("缺少曲名");
    const xml = chartXml(source), { chart, ...result } = readBack(xml);
    path = await ask("chartSave", where, source.title, xml, path);
    const name = source.title.trim(), again = active?.path === path;
    documentTab({ path, name }, where);
    if (where === session && active?.path === path) {
      if (again) opening = reader.open(active);
      await opening;
      if (args.bpm || args.style) await reader.inspect("practice", { bpm:args.bpm, style:args.style });
      draw();
    }
    return { saved:name, key:chart.key, bpm:chart.tempo || undefined, ...result };
  }
  function forget(key) {
    docs = docs.filter(doc => doc.key !== key);
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
  }
  function library() {
    const q = $("search").value.trim().toLowerCase();
    shelf.force(!!q);
    folder.search(q);
    $("documents").replaceChildren(...docs.filter(d => d.name.toLowerCase().includes(q)).map(d => row({
      mark:mark(d), name:d.name, drag:!q && d.key, run:() => openDoc(d),
      actions:[["square-pen", "用它开新对话：", () => freshDoc(d)], ["trash", "移出资料库（保留文件和对话）：", () => forget(d.key)]],
    })));
  }
  sortable($("documents"), keys => {
    docs.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
  }, library);
  $("toggleLibrary").onclick = () => shelf.set(!shelf.open);
  $("readerSide").onclick = () => $("sideToggle").click();
  $("tabFile").onclick = () => $("openStudy").click();
  window.addEventListener("pagehide", () => { if (active?.song) stash(active); save(); });
  library();
  return { peek, reopen, back, chooseFolder: folder.choose, closed: (id, name) => remember({ key:id, name, session:id }),
    /** 点对话标签：资料留在旁边，把对话露出来 */
    talk() { if (active) drawer.show(true); else $("input").focus(); },  inspect: reader.inspect, notes, room, converse, openDoc, row, sortable, mark, use, add, library, documentTab, make, chart: () => isDoc() ? reader.chart() : null, capture, prepare: (values, id, question) => prepareStudy(values, id, question, ask), sent, isDoc,
    hasScreenshot: () => !!screenshot, active: () => active, close: () => remove(active), home: () => activate(undefined),
    rename(id, name) {
      const tab = tabs.find(t => t.song === id);
      if (tab && tab.name !== name) { tab.name = name; draw(); }
    },
    prune(ids) {
      for (const tab of tabs) if (tab.song && !ids.has(tab.song)) { remove(tab); gone = gone.filter(g => g.key !== tab.key); }
    },
  };
}
