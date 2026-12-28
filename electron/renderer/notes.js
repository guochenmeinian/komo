// Notes are local drafts. Reading a document doesn't add the note to a turn.
export function bindNotes({ $, drawer, draft, toast, target }) {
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
    editor.value = unsaved.get(key) ?? localStorage.getItem(key) ?? "";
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
    const text = (a === b ? value : value.slice(a,b)).trim();
    if (!text) return editor.focus();
    close();
    draft("「" + $("noteSource").textContent + "」笔记\n" + text);
  };
  return { close, toggle };
}
