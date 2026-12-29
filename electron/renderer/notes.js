import { md } from "./render.js";
// Notes are local drafts. Reading a document doesn't add the note to a turn.
export function bindNotes({ $, drawer, draft, toast, ask, location, locate, target }) {
  const pane = $("notesPane"), editor = $("noteText"), status = $("noteState");
  const buttons = [$("tabNotes"), $("chatNotes")];
  let key, timer, restoreFocus;
  const unsaved = new Map();
  function persist() {
    clearTimeout(timer);
    if (!unsaved.has(key)) return;
    try {
      const text = unsaved.get(key);
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
      unsaved.delete(key);
      status.textContent = text ? "已保存在本机" : "";
    } catch {
      status.textContent = "未保存，请复制备份";
      toast("笔记未保存，本次使用期间暂存于内存");
    }
  }
  function close() {
    if (pane.hidden) return;
    persist();
    if (restoreFocus) drawer.show(false, false);
    pane.hidden = true;
    $("app").classList.remove("notes-open");
    for (const button of buttons) button.setAttribute("aria-expanded", "false");
  }
  function toggle() {
    if (!pane.hidden) return close();
    const ref = target();
    if (!ref) return;
    key = "komo.notes.v1." + ref.key;
    $("noteSource").textContent = ref.title;
    editor.value = read(ref.key);
    mode(false);
    status.textContent = unsaved.has(key) ? "未保存，请复制备份" : editor.value ? "已保存在本机" : "";
    restoreFocus = $("app").classList.contains("score-focus");
    drawer.show(true, false);
    pane.hidden = false;
    $("app").classList.add("notes-open");
    for (const button of buttons) button.setAttribute("aria-expanded", "true");
    editor.focus();
  }
  editor.oninput = () => {
    unsaved.set(key, editor.value);
    status.textContent = "保存中…";
    clearTimeout(timer);
    timer = setTimeout(persist, 320);
  };
  editor.onblur = persist;
  window.addEventListener("pagehide", persist);
  for (const button of buttons) button.onclick = toggle;
  $("noteClose").onclick = close;
  $("noteQuote").onclick = () => {
    const { selectionStart:a, selectionEnd:b, value } = editor;
    const text = (editor.hidden || a === b ? value : value.slice(a,b)).trim();
    if (!text) return editor.focus();
    close();
    draft("「" + $("noteSource").textContent + "」笔记\n" + text);
  };
  const preview = $("notePreview");
  function read(id) {
    const name = "komo.notes.v1." + id;
    return unsaved.get(name) ?? localStorage.getItem(name) ?? "";
  }
  function mode(show) {
    editor.hidden = show;
    preview.hidden = !show;
    $("noteMode").textContent = show ? "编辑" : "预览";
    $("noteMark").hidden = show || !location();
    if (!show) { preview.replaceChildren(); return; }
    preview.innerHTML = md(editor.value) || "还没有笔记";
    const walker = document.createTreeWalker(preview, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest("code,pre,a")) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const parts = node.data.split(/(\[[^\]\n]+\]\(komo:[0-9.,:]+\))/g);
      if (parts.length < 2) continue;
      node.replaceWith(...parts.map((part,i) => {
        if (!(i%2)) return part;
        const button = document.createElement("button");
        const [label, token] = part.slice(1,-1).split("](komo:");
        button.textContent = label;
        button.onclick = () => locate(token);
        return button;
      }));
    }
  }
  $("noteMode").onclick = () => { mode(preview.hidden); if (!editor.hidden) editor.focus(); };
  $("noteMark").onclick = () => {
    const token = location();
    if (!token) return;
    const [page,bar,track,x] = token.split(",");
    const label = token.includes(":") ? token : Number(bar) ? "音轨 "+(Number(track)+1)+" · 第 "+bar+" 小节" : "第 "+page+" 页"+(x ? "选区" : "");
    editor.setRangeText("["+label+"](komo:"+token+") ", editor.selectionStart, editor.selectionStart, "end");
    editor.oninput();
    editor.focus();
  };
  $("noteExport").onclick = async () => {
    try {
      if (await ask("saveNote", $("noteSource").textContent, editor.value)) toast("笔记已导出");
    } catch (error) { toast(error.message); }
  };
  function append(text) {
    if (pane.hidden) toggle();
    if (pane.hidden) return;
    mode(false);
    editor.value += (editor.value ? "\n\n" : "") + text;
    editor.oninput();
    persist();
    editor.focus();
    editor.scrollTop = editor.scrollHeight;
  }
  return { close, toggle, append, read };
}
