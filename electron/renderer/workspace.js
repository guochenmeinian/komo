import { bookShelf } from "./books.js";
import { createPanes, dragTabs } from "./panes.js";
import { mentions } from "./mentions.js";
import { bindNotes } from "./notes.js";
import { createFolder } from "./folder.js";
import { prepareStudy } from "./study-context.js";
import { bindCapture } from "./capture.js";
import { createReader, readable } from "./reader.js";
import { chartSource, chartXml, readBack, revise } from "./chart-make.js";
import { sideRows } from "./side-row.js";


/** 每段对话聊过哪些资料 */
const storageKey = id => "komo.tabs.v1." + id;
/** 开着的资料标签、正在看的那份、每份资料最近一次是在哪段对话里聊的 */
const openKey = "komo.open.v2", viewKey = "komo.view.v2", talkKey = "komo.talk.v1";
const documentsKey = "komo.documents.v1";
function stored(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data) ? data.filter(x => x && typeof x.name === "string" && typeof x.key === "string") : [];
  } catch { return []; }
}

// 资料标签不属于某段对话。点一份资料，旁边放它最近的那段对话，没聊过就放空白对话。
export function createWorkspace({ $, el, icon, ask, toast, drawer, strip, mount, stash, hush, now, makeRoom, restoreRoom, contextChanged, conversation }) {
  let session, tabs = [], active, latestDoc, docs = stored(documentsKey);
  const talks = (() => { try { return JSON.parse(localStorage.getItem(talkKey)) || {}; } catch { return {}; } })();
  const docKey = key => "doc:" + key;
  /** 记下这份资料在哪段对话里聊过 */
  function bind(tab, id) {
    talks[tab.key] = id;
    localStorage.setItem(talkKey, JSON.stringify(talks));
    const list = stored(storageKey(id)).filter(t => t.key !== tab.key);
    localStorage.setItem(storageKey(id), JSON.stringify([...list, { key:tab.key, name:tab.name, ...(tab.path ? { path:tab.path } : { song:tab.song }) }]));
  }
  /** 这份资料最近的对话 */
  function talkOf(key, origin) {
    const known = [talks[key], docs.find(d => d.key === key)?.session, /[\\/]attachments[\\/]([a-f0-9]{8})[\\/]/.exec(key)?.[1], origin];
    return known.find(id => id && conversation.exists(id)) ?? conversation.recent().find(id => stored(storageKey(id)).some(t => t.key === key));
  }
  const folder = createFolder({ changed:(view,moved)=>inspectBook.refresh(view,moved), $, el, icon, ask, toast, session: () => session,
    openNote: (path, write) => { if (innerWidth < 900) makeRoom(); void notes.openFile(path, write); }, openDoc, freshDoc,
    importBooks: () => inspectBook.add(), outline: (name, host) => inspectBook.outline(name, host),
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
  // 切换会话要等主进程推来新状态，到了再继续
  let arrival, coming, turns = 0;
  const arrive = id => session === id ? Promise.resolve() : new Promise(done => { arrival = { id, done }; });
  /** 能放新资料的对话：当前这个还空着就用它，否则换到空白对话 */
  async function room(always = false) {
    if (!always && !conversation.started()) return session;
    const id = await ask("newSession", true);
    await arrive(id);
    return id;
  }
  /** 旁边换一段对话（不给编号就用空白的），中间不单独露出对话 */
  async function beside(id) {
    coming = id ?? "blank";
    try {
      if (id) { await ask("openSession", id); await arrive(id); }
      else await room(true);
    } finally { coming = undefined; }
  }
  function ensure(tab) {
    const old = tabs.find(t => t.key === tab.key);
    if (old) { if (tab.name) old.name = tab.name; return old; }
    tabs.push(tab);
    return tab;
  }
  /** 看一份资料。固定了引用时是在跨资料提问，留在当前对话 */
  async function show(tab, origin) {
    if (tab === active) return activate(tab);
    const turn = ++turns, asked = Date.now(), home = talkOf(tab.key, origin);
    try {
      if (!pins.size && (home ? home !== session : conversation.started())) await beside(home);
    } catch (error) { return toast(error.message); }
    if (turn !== turns || Date.now() - asked > 4000) return;
    activate(ensure(tab));
  }
  const fileTab = file => ({ key:file.path, path:file.path, name:file.name || file.path.split(/[\\/]/).at(-1) });
  async function freshDoc(file) {
    try { await beside(); documentTab(file); } catch (error) { toast(error.message); }
  }
  function openDoc(file) {
    const tab = ensure(fileTab(file));
    shelve(tab);
    return show(tab);
  }
  /** 换一段对话（不给编号就新开），正在看的资料、位置和笔记栏都留着 */
  async function converse(id) {
    const tab = active, notesOpen = tab && !$("notesPane").hidden;
    if (tab) turns++;
    await (tab ? beside(id) : id ? ask("openSession", id) : room(true));
    if (!tab) return;
    if (id) bind(tab, id);
    activate(ensure(tab));
    if (notesOpen && $("notesPane").hidden) await notes.toggle();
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
  /** 回到某份资料 */
  const back = tab => async () => {
    const open = tabs.find(t => t.key === (tab.key ?? tab.path)) ?? (tab.path && fileTab(tab));
    if (open) await show(open);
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
  const inspectBook = bookShelf({ $, el, icon, ask, row, toast, folder, openNote:path=>notes.openFile(path), async open(book,page) {
    add({key:book.path,path:book.path,name:book.name,page:page || 1});
    await opening;
    if (page && active?.path===book.path) reader.locate(page+",0,0");
  } });
  async function lookupTab({action,query,book}) {
    const where=session;
    const folder=await ask("folder");
    if (session!==where) throw Error("会话已切换");
    const candidates=new Map();
    for (const relative of folder.docs) {
      const path=folder.root+"/"+relative;
      candidates.set(path,{path,name:relative.split(/[\\/]/).at(-1),label:relative});
    }
    for (const file of docs) if (!candidates.has(file.path)) {
      candidates.set(file.path,{...file,label:file.name});
    }
    const normalize=s=>s.normalize("NFKC").toLowerCase().replace(/[\s._-]/g,"");
    const title=normalize(query?.trim() || "");
    if (!title) throw Error("请提供曲名");
    const matches=[...candidates.values()].filter(f=>/\.(gp[3-8]?|gpx|mxl|musicxml|xml)$/i.test(f.path)
      && normalize(f.name).includes(title));
    const labels=matches.map(f=>f.label);
    if (action==="find_tab") return {matches:labels.slice(0,12),more:matches.length>12 || folder.more};
    const exact=matches.filter(f=>f.label===book);
    if (exact.length!==1) throw Error("未找到唯一的同名谱，请在曲谱列表中选择");
    const file=exact[0];
    documentTab(file);
    await opening;
    if (where!==session || active?.path!==file.path) throw Error("当前谱面已切换");
    return reader.inspect("score",{detail:"overview"});
  }
  function inspect(action,args) {
    if (action==="document" && ["find_tab","open_tab"].includes(args.action)) return lookupTab(args);
    if (action==="document" && (args.action==="list" || args.action==="search_library" || args.book)) return inspectBook(args);
    return reader.inspect(action,args);
  }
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
  /** 在这段对话旁边打开资料：它最近聊过的那份，没有就刚才看的，再没有就去选文件 */
  function showDoc() {
    const seen = stored(storageKey(session)).filter(t => t.song || readable(t.path || "")).at(-1) ?? tabs.find(t => t.key === latestDoc) ?? tabs[0];
    if (seen) activate(ensure(seen)); else $("openStudy").click();
  }
  $("splitDoc").onclick = () => { $("splitMenu").hidePopover(); if (active) activate(undefined); else showDoc(); };
  // 关掉的标签：最近的在最前，⌘⇧T 逐个重开
  let gone = [];
  const remember = item => { gone = [item, ...gone.filter(g => g.key !== item.key)].slice(0, 20); };
  async function reopen(item = gone[0]) {
    if (!item) return toast("没有可以重开的标签");
    gone = gone.filter(g => g !== item);
    try {
      if (item.tab) await show(ensure({...item.tab}));
      else if (conversation.exists(item.session)) await ask("openSession", item.session);
      else throw Error("这段对话已经不在了");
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
    for (const d of docs) if (lines.length < 6 && !skip.has(d.key)) lines.push(line(mark(d), d.name, "曲谱", () => documentTab(d)));
    $("recentTabs").replaceChildren(...(lines.length ? [el("h4", null, "最近"), ...lines] : []));
  });
  dragTabs({ $, strip:$("openTabs"), panes:$("panes"),
    sorted(tab, box) {
      strip.arrange([...box.children].flatMap(n => n.dataset.tab ?? []));
      const keys = strip.order();
      tabs.sort((a, b) => keys.indexOf(docKey(a.key)) - keys.indexOf(docKey(b.key)));
      save();
    },
    async dropped(tab, side) {
      const key = tab.dataset.tab, doc = tabs.find(t => docKey(t.key) === key);
      if (doc) { await show(doc); panes.place("doc", side); return; }
      const id = key.slice(key.indexOf(":") + 1);
      try { if (id !== session) await converse(id); } catch (error) { return toast(error.message); }
      drawer.show(true);
      panes.place("chat", side);
    } });
  $("chatClose").onclick = () => drawer.show(false);
  function save() {
    if (session) localStorage.setItem(openKey, JSON.stringify(tabs));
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
      pin.title = pins.has(active.key) ? "已固定，切到别的资料也会带上。点一下取消" : "提问时会带上正在看的这份资料。点一下固定当前位置，切到别的资料也继续带上";
      const lead = el("span", "source-lead");
      lead.append(mark(active).firstChild, icon("pin", 13));
      pin.append(lead, el("span", "", active.name), label);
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
  function sent(values, id) {
    if (active && id === session) bind(active, id);
    for (const [key,ctx] of pins) if (key.startsWith("note:") && values.includes(ctx)) pins.delete(key);
    if (screenshot && values.includes(screenshot)) { screenshot = undefined; contextChanged(); }
    references();
  }
  function draw() {
    const keep = new Set(tabs.map(t => docKey(t.key)));
    for (const key of strip.order()) if (key.startsWith("doc:") && !keep.has(key)) strip.drop(key);
    for (const tab of tabs) strip.put(docKey(tab.key), { name:tab.name, mark:() => mark(tab), run:() => show(tab), close:() => remove(tab) });
    conversation.view(active && docKey(active.key));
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
    localStorage.setItem(viewKey, tab?.key ?? "");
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
  /** 关标签。关的是正在看的，就去看右边的标签，没有再看左边的，都没有就剩对话 */
  function remove(tab) {
    if (!tab) return;
    remember({ key:tab.key, name:tab.name, tab:{...tab} });
    const next = tab === active && strip.next(docKey(tab.key));
    if (tab.path) reader.hush(tab.path); else hush(tab.song);
    tabs = tabs.filter(t => t !== tab);
    snapshots.delete(tab.key);
    pins.delete("note:resource."+tab.key);
    pins.delete(tab.key);
    if (tab === active && !next) activate(undefined);
    draw();
    save();
    if (next) void next.run();
  }
  /** 放进标签栏。别的对话送来的只加标签，不打断正在看的 */
  function add(tab, where = session, focus = true) {
    if (!where) return;
    tab = ensure(tab);
    if (where !== session || conversation.started()) bind(tab, where);
    if (focus && where === session && active !== tab) activate(tab);
    else { draw(); save(); }
  }
  let restored = false;
  function use(id, library) {
    if (session === id) return;
    const quiet = coming === id || coming === "blank" && !conversation.exists(id);
    notes.close();
    leave();
    active = undefined;
    pins.clear();
    session = id;
    if (arrival?.id === id) { queueMicrotask(arrival.done); arrival = undefined; }
    let seen;
    if (!restored) {
      restored = true;
      tabs = stored(openKey).filter(t => t.path ? readable(t.path) : library.some(s => s.id === t.song));
      seen = tabs.find(t => t.path && t.key === localStorage.getItem(viewKey));
      if (seen) queueMicrotask(() => void show(seen));
    }
    // 马上要在旁边放资料时，不先闪出一个对话标签
    if (!quiet && !seen) draw();
  }
  /** 放进曲谱列表。已经在列表里的留在原位，不打乱手动排的顺序 */
  function shelve(tab) {
    const existing = docs.find(d => d.key === tab.key), { key, path, name } = tab;
    if (existing) Object.assign(existing, { key, path, name });
    else docs = [{ key, path, name }, ...docs].slice(0, 100);
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
  }
  function documentTab(file, where = session, focus = true) {
    const tab = fileTab(file);
    shelve(tab);
    add(tab, where, focus);
  }
  /** 对话交来的和弦做成谱：存成文件、放进曲谱、在旁边打开。改谱时写回同一份，练习设置和 solo 都留着 */
  async function make({ fix, append, ...args }, where) {
    const editing = !!(append || fix?.length && !args.sections?.length), list = stored(storageKey(where));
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
    const xml = chartXml(source), { chart, ...result } = await readBack(xml);
    path = await ask("chartSave", where, source.title, xml, path);
    const name = source.title.trim(), again = active?.path === path;
    documentTab({ path, name }, where);
    if (where === session && active?.path === path) {
      if (again) opening = reader.open(active);
      await opening;
      if (source.tab && session === where && active?.path === path) {
        const overview = await reader.inspect("score",{detail:"overview"});
        result.render = overview.render;
      }
      if (args.bpm || args.style) await reader.inspect("practice", { bpm:args.bpm, style:args.style });
      draw();
    }
    return { saved:name, file:path.split(/[\\/]/).at(-1), key:chart.key, bpm:chart.tempo || undefined, ...result };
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
      actions:[["square-pen", "用它开新对话：", () => freshDoc(d)], ["trash", "移出曲谱（保留文件和对话）：", () => forget(d.key)]],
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
  return { reopen, back, chooseFolder: folder.choose, closed: (id, name) => remember({ key:id, name, session:id }),
    /** 从侧栏点一首歌；origin 是当初导入它的对话 */
    visit: (tab, origin) => show(ensure(tab), origin),
    /** 点对话标签：只看对话。资料的标签还在，点它就回到并排 */
    talk() { if (active) activate(undefined); $("input").focus(); },  inspect, notes, room, converse, openDoc, row, sortable, mark, use, add, library, documentTab, make, chart: () => isDoc() ? reader.chart() : null, capture, prepare: (values, id, question) => prepareStudy(values, id, question, ask), sent, isDoc,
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
