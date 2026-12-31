// 对话的标签。单独看一段对话时才有；开在资料旁边的对话先不占标签，发了消息再从资料标签里分离出来。
export const chatKey = id => "chat:" + id;
export function createChatTabs({ strip, icon, switchTo, home, onError, unused = () => false, closed = () => {} }) {
  const titles = new Map();
  let selected, beside, summaries = new Map();
  function open(id, from) {
    titles.set(id, summaries.get(id)?.title || titles.get(id) || "新对话");
    strip.put(chatKey(id), { name:titles.get(id), kind:"thread-tab", mark:() => icon("message", 14),
      run:() => id === selected ? home() : switchTo(id).catch(onError), close:() => close(id) }, from);
  }
  const mark = () => strip.show(beside ?? (selected && chatKey(selected)), beside && selected && chatKey(selected));
  function forget(id) {
    titles.delete(id);
    strip.drop(chatKey(id));
  }
  let closing = false;
  async function close(id = selected) {
    if (closing || !titles.has(id)) return;
    const title = titles.get(id), next = strip.next(chatKey(id));
    if (id === selected && !beside) {
      if (!next && unused(id)) return;
      closing = true;
      try { await (next ? next.run() : switchTo()); }
      catch (error) { return onError(error); }
      finally { closing = false; }
      // 没切走就留着
      if (id === selected && !beside) return;
    }
    closed(id, title);
    forget(id);
  }
  function update(id, list) {
    selected = id;
    summaries = new Map(list.map(s => [s.id, s]));
    for (const key of titles.keys()) {
      open(key);
      strip.running(chatKey(key), summaries.get(key)?.status === "running");
    }
  }
  /** 正在看的资料标签；没有就是单独看对话 */
  function view(doc) {
    beside = doc;
    if (!doc && selected) open(selected);
    else if (doc && titles.has(selected) && unused(selected)) forget(selected);
    mark();
  }
  /** 刚在这段对话里发了消息 */
  function talked(id) {
    if (titles.has(id)) return;
    open(id, id === selected ? beside : undefined);
    mark();
  }
  return { update, view, talked, forget, close };
}
