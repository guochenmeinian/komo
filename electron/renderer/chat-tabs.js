// One tab per visited conversation. Drafts and conversations outside the recent
// list may be absent from a snapshot, so only explicitly closed/deleted tabs leave.
import { collapse } from "./motion.js";
export function createChatTabs({ $, el, icon, switchTo, home, onError, materials = () => [], unused = () => false, closed = () => {} }) {
  const host = $("chatTabs"), strip = $("openTabs");
  const tabs = new Map();
  let selected, documentOpen = false, closing = false;
  /** 一段对话一个标签，当前对话的资料排在它后面，都一样宽。别的对话只留一个标签。还没聊过的对话用资料名当标签名 */
  function dress() {
    const shelf = $("resourceTabs");
    const keys = id => materials(id).map(d => d.key).sort().join("\n"), here = keys(selected);
    for (const [id, tab] of tabs) {
      const docs = materials(id), current = id === selected;
      // 同一份资料又开了一次，之前那个没聊过的标签就不留了
      if (!current && here && keys(id) === here && unused(id)) { forget(id); continue; }
      tab.wrap.classList.toggle("grouped", current && docs.length > 0);
      tab.wrap.classList.toggle("with-doc", !current && docs.length > 0);
      tab.wrap.style.setProperty("--n", current ? docs.length + 1 : 1);
      // 位置没变就不动它，免得打断正在进行的拖动
      if (current && shelf && shelf.parentElement !== tab.wrap) tab.wrap.append(shelf);
      const name = docs.length && !current && tab.title === "新对话" ? docs[0].name + (docs.length > 1 ? " +" + (docs.length - 1) : "") : tab.title;
      if (tab.label.textContent !== name) tab.label.textContent = name;
      tab.button.title = docs.length ? [tab.title, ...docs.map(d => d.name)].join("\n") : tab.title;
    }
  }
  function mark(reveal) {
    for (const [id, tab] of tabs) {
      const current = id === selected;
      tab.button.id = current ? "homeTab" : "";
      tab.button.setAttribute("aria-current", current && !documentOpen);
      if (reveal && current && !documentOpen) tab.wrap.scrollIntoView({block:"nearest",inline:"nearest"});
    }
  }
  function forget(id) {
    const shelf = $("resourceTabs");
    if (shelf && id === selected) host.append(shelf);
    if (tabs.has(id)) collapse(tabs.get(id).wrap);
    tabs.delete(id);
  }
  async function close(id = selected) {
    if (closing || !tabs.has(id)) return;
    const { title } = tabs.get(id);
    if (id !== selected) { closed(id, title); return forget(id); }
    const ids = Array.from(tabs.keys()), i = ids.indexOf(id);
    closing = true;
    try {
      await switchTo(ids[i+1] ?? ids[i-1]);
      closed(id, title);
      forget(id);
    } catch (error) { onError(error); }
    finally { closing = false; }
  }
  function append(id) {
    const wrap = el("div","chat-tab fresh"), head = el("div","resource-tab thread-tab"), button = el("button","chat-label");
    const label = el("span"), x = el("button","tab-x");
    wrap.dataset.session = id;
    wrap.draggable = true;
    button.append(icon("message",14),label);
    button.onclick = () => {
      if (id === selected) home();
      else void switchTo(id).catch(onError);
    };
    x.append(icon("x",13));
    x.onclick = () => void close(id);
    head.onauxclick = event => { if (event.button === 1) void close(id); };
    head.append(button,x);
    wrap.append(head);
    host.append(wrap);
    tabs.set(id,{wrap,button,label,x,title:"新对话"});
  }
  function update(id, summaries) {
    const changed = selected !== id;
    selected = id;
    if (!tabs.has(id)) append(id);
    if (changed) documentOpen = false;
    const byId = new Map(summaries.map(s => [s.id,s]));
    for (const [key,tab] of tabs) {
      const entry = byId.get(key);
      const title = entry?.title || tab.title;
      if (tab.title !== title || !tab.label.textContent) {
        tab.title = title;
        tab.x.setAttribute("aria-label","关闭对话标签 " + title);
      }
      tab.wrap.classList.toggle("running", entry?.status === "running");
    }
    dress();
    if (changed) mark(true);
  }
  /** 拖动后按页面上的顺序记 */
  function arrange(ids) {
    const old = new Map(tabs);
    tabs.clear();
    for (const id of [...ids, ...old.keys()]) if (old.has(id)) tabs.set(id, old.get(id));
  }
  strip.onwheel = e => {
    if (!e.ctrlKey && !e.deltaX && strip.scrollWidth > strip.clientWidth) {
      e.preventDefault();
      strip.scrollLeft += e.deltaY;
    }
  };
  return { update, forget, close, arrange, document(active) { documentOpen = active; dress(); mark(!active); } };
}
