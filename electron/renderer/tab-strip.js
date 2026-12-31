// 顶部的一排标签：对话和资料各自独立，按打开的先后排，新的总在最右边。
import { collapse, move } from "./motion.js";
export function createTabStrip({ $, el, icon }) {
  const host = $("openTabs"), items = new Map();
  const name = (item, text) => {
    if (item.label.textContent === text) return;
    item.label.textContent = text;
    item.button.title = text;
    item.x.setAttribute("aria-label", "关闭标签 " + text);
  };
  /** 没有就加在最右边；from 是另一个标签时，新标签从它那里分离出来 */
  function put(key, { name:text, mark, kind = "", run, close }, from) {
    let item = items.get(key);
    if (item) { Object.assign(item, { run, close }); name(item, text); return; }
    const source = items.get(from)?.node;
    const node = el("div", "resource-tab " + kind + (source ? "" : " fresh")), button = el("button", "tab-label"), label = el("span"), x = el("button", "tab-x");
    item = { node, button, label, x, run, close };
    node.dataset.tab = key;
    node.draggable = true;
    button.append(mark(), label);
    button.onclick = () => item.run();
    x.append(icon("x", 13));
    x.onclick = () => item.close();
    node.onauxclick = event => { if (event.button === 1) item.close(); };
    node.append(button, x);
    host.append(node);
    items.set(key, item);
    name(item, text);
    if (!source) return;
    node.scrollIntoView({ block:"nearest", inline:"nearest" });
    const gap = source.getBoundingClientRect().left - node.getBoundingClientRect().left;
    // 路上会经过别的标签，飞的时候用实底盖住
    const flight = move(node, [{ transform:`translateX(${gap}px) scale(.94)` }, { transform:"none" }], 480);
    if (!flight) return;
    node.classList.add("splitting");
    flight.onfinish = flight.oncancel = () => node.classList.remove("splitting");
  }
  function drop(key) {
    const item = items.get(key);
    if (!item) return;
    items.delete(key);
    collapse(item.node);
  }
  /** current 是正在看的标签；beside 是开在它旁边的对话，只亮图标 */
  function show(current, beside) {
    for (const [key, item] of items) {
      const on = key === current, was = item.on;
      item.on = on;
      item.button.setAttribute("aria-current", on);
      item.node.classList.toggle("beside", key === beside);
      if (on && !was) item.node.scrollIntoView({ block:"nearest", inline:"nearest" });
    }
  }
  /** 关掉它以后该看哪个：右边的，没有就左边的 */
  function next(key) {
    const keys = [...items.keys()], i = keys.indexOf(key);
    return items.get(keys[i + 1] ?? keys[i - 1]);
  }
  /** 拖动后按页面上的顺序记 */
  function arrange(keys) {
    const old = new Map(items);
    items.clear();
    for (const key of [...keys, ...old.keys()]) if (old.has(key)) items.set(key, old.get(key));
  }
  host.onwheel = e => {
    if (!e.ctrlKey && !e.deltaX && host.scrollWidth > host.clientWidth) {
      e.preventDefault();
      host.scrollLeft += e.deltaY;
    }
  };
  return { put, drop, show, next, arrange, order:() => [...items.keys()], has:key => items.has(key),
    running:(key, on) => items.get(key)?.node.classList.toggle("running", on) };
}
