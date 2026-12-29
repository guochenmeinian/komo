import { mentions } from "./mentions.js";
import { bindNotes } from "./notes.js";
import { prepareStudy } from "./study-context.js";
import { bindCapture } from "./capture.js";
import { createReader, readable } from "./reader.js";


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
export function createWorkspace({ $, el, icon, ask, toast, draft, drawer, mount, stash, makeRoom, restoreRoom, contextChanged }) {
  let session, tabs = [], active, docs = stored(documentsKey);
  const notes = bindNotes({ $, drawer, draft, toast, ask, location, locate, target: () => active
    ? { key: "resource." + active.key, title: active.name }
    : session && { key: "chat." + session, title: $("pillThread").textContent || "对话" } });
  const pins = new Map();
  let screenshot;
  const cancelCapture = bindCapture({ $, ask, toast, accept(image) {
    notes.close();
    screenshot = { label:"窗口截图", image, text:"" };
    references();
    contextChanged();
    drawer.show(true);
    $("input").focus();
  } });
  const app = $("app");
  const reader = createReader({ $, el, ask, changed: references, focusChat: () => { notes.close(); drawer.show(true); } });
  const isDoc = () => !!active?.path;
  function save() {
    if (session) localStorage.setItem(storageKey(session), JSON.stringify(tabs));
  }
  const today = () => new Date().toLocaleDateString("sv-SE");
  const place = t => t.bar ? "第 " + t.bar + " 小节" : "第 " + (t.page || 1) + " 页" + (t.rect ? "选区" : "");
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
    const result = [];
    for (const t of tabs) {
      if (t === active || pins.has(t.key)) continue;
      const ctx = t.path ? snapshots.get(t.key) : {
        label:t.name + " · 播放位置", text:JSON.stringify({seconds:t.time || 0, speed:t.speed, bars:t.bars})
      };
      if (ctx) result.push({key:t.key, title:ctx.label, ctx});
    }
    const sources = [{key:"chat."+session, name:"本次对话"}, ...tabs.map(t => ({key:"resource."+t.key, name:t.name}))];
    for (const t of sources) {
      const key = "note:"+t.key;
      if (pins.has(key)) continue;
      const text = notes.read(t.key);
      const title = "笔记 · "+t.name;
      if (text) result.push({key, title, ctx:{label:title,text}});
    }
    return result;
  }
  const hideMentions = mentions($("input"), choices, ({key,ctx}) => {
    if (pins.size >= 3) { toast("一次最多保留三处引用"); return false; }
    pins.set(key, ctx);
    references();
    return true;
  });
  function practiceLinks() {
    const latest = docs.filter(d => d.practice).sort((a,b) => b.practice.at - a.practice.at)[0];
    const resume = $("resumeStudy");
    resume.hidden = !latest;
    if (latest) {
      resume.textContent = "接着练　" + latest.name + " · " + place(latest.practice.position);
      resume.onclick = () => {
        const tab = tabs.find(t => t.key === latest.key);
        const position = structuredClone(latest.practice.position);
        if (!tab) add({ key:latest.key, path:latest.path, name:latest.name, ...position });
        else {
          Object.assign(tab, position);
          if (active !== tab) activate(tab);
          else reader.open(tab);
        }
      };
    }
    const log = $("logStudy");
    const record = docs.find(d => d.key === active?.key)?.practice;
    log.textContent = record?.days.includes(today()) ? "已打卡 ✓" : "打卡";
    log.title = "记录当前练习位置，每天计一次" + (record ? " · 已练 " + record.days.length + " 天" : "");
  }
  $("logStudy").onclick = () => {
    if (!isDoc()) return;
    const {key, path, name, page, rect, bar, track, zoom, scroll} = active;
    const previous = docs.find(d => d.key === key)?.practice;
    const days = [...new Set([...(previous?.days || []), today()])];
    const practice = { at:Date.now(), days, position:{page, rect:rect || null, bar:bar || null, track:track || 0, zoom, scroll:scroll || 0} };
    const remember = value => {
      docs = [{key, path, name, practice:value}, ...docs.filter(d => d.key !== key)].slice(0,100);
      localStorage.setItem(documentsKey, JSON.stringify(docs));
      library();
    };
    remember(practice);
    toast("已记录 " + place(active) + " · 累计 " + days.length + " 天", {
      label:"撤销", run:() => { if (docs.find(d => d.key === key)?.practice === practice) remember(previous); }
    });
  };
  function references() {
    practiceLinks();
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
      pin.append(icon("file", 14), el("span", "", active.name), label, icon(pins.has(active.key) ? "check" : "pin", 13));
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
    hideMentions();
    notes.close();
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
    leave();
    active = undefined;
    snapshots.clear();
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
    const existing = docs.find(d => d.key === tab.key);
    docs = [{...tab, practice:existing?.practice}, ...docs.filter(d => d.key !== tab.key)].slice(0, 100);
    localStorage.setItem(documentsKey, JSON.stringify(docs));
    library();
    add({...tab}, where, focus);
  }
  function library() {
    practiceLinks();
    const q = $("search").value.trim().toLowerCase();
    $("library").hidden = !q && $("toggleLibrary").getAttribute("aria-expanded") !== "true";
    $("documents").replaceChildren(...docs.filter(d => d.name.toLowerCase().includes(q)).map(d => {
      const row = el("button", "row");
      row.append(icon("file", 14), el("span", "row-name", d.name));
      row.title = d.name + (d.practice ? " · 上次练到" + place(d.practice.position) : "");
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
  return { notes, use, add, library, documentTab, capture, prepare: (values, id, question) => prepareStudy(values, id, question, ask), sent, isDoc,
    hasScreenshot: () => !!screenshot, active: () => active, close: () => remove(active), home: () => activate(undefined),
    rename(id, name) {
      const tab = tabs.find(t => t.song === id);
      if (tab && tab.name !== name) { tab.name = name; draw(); }
    },
    prune(ids) {
      for (const tab of tabs) if (tab.song && !ids.has(tab.song)) remove(tab);
    },
  };
}
